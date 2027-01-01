//! Lightweight pure-Rust HTTP CONNECT proxy with SSRF IP guards and TLS SNI splitting.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::domains::is_discord_host;
use crate::ip_guard::is_private_or_reserved_addr;
use crate::tls_split::{split_client_hello_multi, split_client_hello_record, SplitMode};

const MAX_ACTIVE_CONNS: usize = 512;
const MAX_CONNECT_HEADER_BYTES: usize = 8192;
const MAX_CLIENT_HELLO_BYTES: usize = 16 * 1024;
const MAX_DNS_CACHE_ENTRIES: usize = 512;
const DNS_CACHE_TTL: Duration = Duration::from_secs(60);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const IO_TIMEOUT: Duration = Duration::from_secs(120);
const SPLIT_DELAY: Duration = Duration::from_millis(2);

/// Bounded TTL cache for resolved public IP addresses (avoids redundant DoH IPC roundtrips).
#[derive(Default)]
pub struct DnsCache {
    inner: Mutex<HashMap<String, (IpAddr, Instant)>>,
}

impl DnsCache {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn get(&self, host: &str) -> Option<IpAddr> {
        let key = host.trim().to_ascii_lowercase();
        let now = Instant::now();
        let mut map = self.inner.lock().ok()?;
        if let Some(&(ip, exp)) = map.get(&key) {
            if exp > now {
                return Some(ip);
            }
            map.remove(&key);
        }
        None
    }

    pub fn insert(&self, host: &str, ip: IpAddr, ttl: Duration) {
        if is_private_or_reserved_addr(ip) {
            return;
        }
        let key = host.trim().to_ascii_lowercase();
        if key.is_empty() {
            return;
        }
        let exp = Instant::now() + ttl;
        if let Ok(mut map) = self.inner.lock() {
            if map.len() >= MAX_DNS_CACHE_ENTRIES && !map.contains_key(&key) {
                let now = Instant::now();
                map.retain(|_, &mut (_, e)| e > now);
                if map.len() >= MAX_DNS_CACHE_ENTRIES {
                    if let Some(evict_key) = map.keys().next().cloned() {
                        map.remove(&evict_key);
                    }
                }
            }
            map.insert(key, (ip, exp));
        }
    }

    pub fn clear(&self) -> usize {
        if let Ok(mut map) = self.inner.lock() {
            let n = map.len();
            map.clear();
            return n;
        }
        0
    }
}

/// Callback-based DNS resolver (e.g. DoH RPC over stdout/stdin to parent process).
pub type ExternalResolverFn = Arc<dyn Fn(&str) -> Option<IpAddr> + Send + Sync + 'static>;

/// Pending-request table for stdout/stdin DoH RPC (`resolve` / `resolved <id> <ip|->`).
#[derive(Default)]
pub struct ResolveBridge {
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, Option<Option<IpAddr>>>>,
    cv: Condvar,
    closed: AtomicBool,
}

impl ResolveBridge {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Registers a new request id and returns it.
    pub fn begin(&self) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut map) = self.pending.lock() {
            map.insert(id, None);
        }
        id
    }

    /// Cancels and removes a pending request (e.g. when sending the RPC fails).
    pub fn cancel(&self, id: u64) {
        if let Ok(mut map) = self.pending.lock() {
            map.remove(&id);
        }
    }

    /// Completes a pending request with `Some(ip)` or `None` on failure.
    pub fn complete(&self, id: u64, ip: Option<IpAddr>) {
        if let Ok(mut map) = self.pending.lock() {
            if let Some(slot) = map.get_mut(&id) {
                *slot = Some(ip);
                self.cv.notify_all();
            }
        }
    }

    /// Waits up to `timeout` for `id` to be completed.
    pub fn wait(&self, id: u64, timeout: Duration) -> Option<IpAddr> {
        let deadline = Instant::now() + timeout;
        let mut map = self.pending.lock().ok()?;
        loop {
            if let Some(Some(result)) = map.get(&id).copied() {
                map.remove(&id);
                return result;
            }
            if self.closed.load(Ordering::Relaxed) {
                map.remove(&id);
                return None;
            }
            let now = Instant::now();
            if now >= deadline {
                map.remove(&id);
                return None;
            }
            let (next_map, _) = self.cv.wait_timeout(map, deadline - now).ok()?;
            map = next_map;
        }
    }

    /// Marks the bridge closed and wakes all waiting threads.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.cv.notify_all();
    }
}

/// Configuration for `start_proxy`.
#[derive(Clone)]
pub struct ProxyConfig {
    pub listen_host: String,
    pub listen_port: u16,
    pub split_mode: SplitMode,
    pub split_all_https: bool,
    pub domains: Vec<String>,
    /// Optional external resolver (used for DoH over IPC when `--external-dns` is enabled).
    pub external_resolver: Option<ExternalResolverFn>,
}

/// Running proxy handle with dynamic mode switching and graceful shutdown.
pub struct ProxyHandle {
    host: String,
    port: u16,
    shutdown: Arc<AtomicBool>,
    mode: Arc<AtomicU8>,
    dns_cache: Arc<DnsCache>,
    thread: Option<JoinHandle<()>>,
}

impl ProxyHandle {
    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn split_mode(&self) -> SplitMode {
        mode_from_u8(self.mode.load(Ordering::Relaxed))
    }

    pub fn set_split_mode(&self, mode: SplitMode) {
        self.mode.store(mode_to_u8(mode), Ordering::Relaxed);
    }

    /// Clears all cached DNS entries inside the Rust proxy.
    pub fn clear_dns_cache(&self) -> usize {
        self.dns_cache.clear()
    }

    pub fn stop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        // Unblock the accept loop immediately.
        let _ = TcpStream::connect_timeout(
            &SocketAddr::new(
                self.host.parse::<IpAddr>().unwrap_or(IpAddr::from([127, 0, 0, 1])),
                self.port,
            ),
            Duration::from_millis(200),
        );
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for ProxyHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

fn mode_to_u8(mode: SplitMode) -> u8 {
    match mode {
        SplitMode::Off => 0,
        SplitMode::SniRecord => 1,
        SplitMode::MultiRecord => 2,
    }
}

fn mode_from_u8(v: u8) -> SplitMode {
    match v {
        0 => SplitMode::Off,
        2 => SplitMode::MultiRecord,
        _ => SplitMode::SniRecord,
    }
}

fn is_local_hostname(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    lower.is_empty() || lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local")
}

/// Parses `host:port` or `[ipv6]:port` from an HTTP CONNECT authority.
pub fn parse_connect_target(raw: &str) -> Option<(String, u16)> {
    let authority = raw.trim();
    if authority.is_empty() {
        return None;
    }
    let (host, port_str) = if authority.starts_with('[') {
        let end = authority.find(']')?;
        let h = authority[1..end].trim();
        let rest = &authority[end + 1..];
        let p = if rest.is_empty() {
            "443"
        } else {
            rest.strip_prefix(':')?
        };
        (h, p)
    } else if let Some(idx) = authority.rfind(':') {
        (authority[..idx].trim(), authority[idx + 1..].trim())
    } else {
        (authority, "443")
    };
    if host.is_empty() || host.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return None;
    }
    if port_str.is_empty() || port_str.len() > 5 || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    Some((host.to_string(), port))
}

fn read_connect_request(stream: &mut TcpStream) -> io::Result<(String, Vec<u8>)> {
    let mut buf = Vec::with_capacity(512);
    let mut tmp = [0u8; 1024];
    loop {
        let n = stream.read(&mut tmp)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "empty request"));
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head_bytes = &buf[..pos];
            let leftover = buf[pos + 4..].to_vec();
            let head = String::from_utf8_lossy(head_bytes).to_string();
            return Ok((head, leftover));
        }
        if buf.len() > MAX_CONNECT_HEADER_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "header too large"));
        }
    }
}

fn write_http_response(stream: &mut TcpStream, status: &str) {
    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\n\r\n").as_bytes());
    let _ = stream.flush();
}

fn resolve_public_addr(
    host: &str,
    port: u16,
    external_resolver: Option<&ExternalResolverFn>,
    dns_cache: Option<&DnsCache>,
) -> Option<SocketAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return if is_private_or_reserved_addr(ip) {
            None
        } else {
            Some(SocketAddr::new(ip, port))
        };
    }
    if let Some(cache) = dns_cache {
        if let Some(cached_ip) = cache.get(host) {
            if !is_private_or_reserved_addr(cached_ip) {
                return Some(SocketAddr::new(cached_ip, port));
            }
        }
    }
    if let Some(resolver) = external_resolver {
        let ip = resolver(host)?;
        return if is_private_or_reserved_addr(ip) {
            None
        } else {
            if let Some(cache) = dns_cache {
                cache.insert(host, ip, DNS_CACHE_TTL);
            }
            Some(SocketAddr::new(ip, port))
        };
    }
    let addrs = (host, port).to_socket_addrs().ok()?;
    for addr in addrs {
        if !is_private_or_reserved_addr(addr.ip()) {
            if let Some(cache) = dns_cache {
                cache.insert(host, addr.ip(), DNS_CACHE_TTL);
            }
            return Some(addr);
        }
    }
    None
}

fn forward_with_tls_split(
    mut client: TcpStream,
    mut upstream: TcpStream,
    initial: Vec<u8>,
    mode: SplitMode,
) {
    let _ = client.set_nodelay(true);
    let _ = upstream.set_nodelay(true);
    let _ = client.set_read_timeout(Some(Duration::from_secs(10)));

    let mut buffer = initial;
    let mut tmp = [0u8; 2048];
    let mut should_try_split = mode != SplitMode::Off;

    while should_try_split {
        if buffer.len() >= 2 && (buffer[0] != 0x16 || buffer[1] != 0x03) {
            should_try_split = false;
            break;
        }
        if buffer.len() >= 5 {
            let expected = 5 + u16::from_be_bytes([buffer[3], buffer[4]]) as usize;
            if expected > MAX_CLIENT_HELLO_BYTES {
                should_try_split = false;
                break;
            }
            if buffer.len() >= expected {
                break;
            }
        }
        match client.read(&mut tmp) {
            Ok(0) | Err(_) => {
                should_try_split = false;
                break;
            }
            Ok(n) => buffer.extend_from_slice(&tmp[..n]),
        }
    }

    let _ = client.set_read_timeout(Some(IO_TIMEOUT));
    let _ = client.set_write_timeout(Some(IO_TIMEOUT));
    let _ = upstream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = upstream.set_write_timeout(Some(IO_TIMEOUT));

    if should_try_split {
        let mut wrote_split = false;
        if mode == SplitMode::MultiRecord {
            if let Some((parts, rest)) = split_client_hello_multi(&buffer, 96) {
                wrote_split = true;
                for (i, part) in parts.iter().enumerate() {
                    if upstream.write_all(part).is_err() {
                        return;
                    }
                    if i + 1 < parts.len() {
                        thread::sleep(SPLIT_DELAY);
                    }
                }
                if !rest.is_empty() && upstream.write_all(&rest).is_err() {
                    return;
                }
            }
        } else if let Some((part1, part2, rest)) = split_client_hello_record(&buffer) {
            wrote_split = true;
            if upstream.write_all(&part1).is_err() {
                return;
            }
            thread::sleep(SPLIT_DELAY);
            if upstream.write_all(&part2).is_err() {
                return;
            }
            if !rest.is_empty() && upstream.write_all(&rest).is_err() {
                return;
            }
        }
        if !wrote_split && !buffer.is_empty() && upstream.write_all(&buffer).is_err() {
            return;
        }
    } else if !buffer.is_empty() && upstream.write_all(&buffer).is_err() {
        return;
    }

    if let (Ok(mut c_read), Ok(mut u_write)) = (client.try_clone(), upstream.try_clone()) {
        let c2u = thread::spawn(move || {
            let _ = io::copy(&mut c_read, &mut u_write);
            let _ = u_write.shutdown(Shutdown::Write);
        });
        let _ = io::copy(&mut upstream, &mut client);
        let _ = client.shutdown(Shutdown::Write);
        let _ = c2u.join();
    }
}

fn handle_client(
    mut client: TcpStream,
    mode: Arc<AtomicU8>,
    split_all_https: bool,
    domains: Arc<Vec<String>>,
    external_resolver: Option<ExternalResolverFn>,
    dns_cache: Arc<DnsCache>,
) {
    let _ = client.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = client.set_write_timeout(Some(CONNECT_TIMEOUT));

    let (head, leftover) = match read_connect_request(&mut client) {
        Ok(v) => v,
        Err(_) => {
            write_http_response(&mut client, "400 Bad Request");
            return;
        }
    };
    let first_line = head.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if !method.eq_ignore_ascii_case("CONNECT") {
        write_http_response(&mut client, "405 Method Not Allowed");
        return;
    }
    let Some((host, port)) = parse_connect_target(target) else {
        write_http_response(&mut client, "400 Bad Request");
        return;
    };
    if is_local_hostname(&host) {
        write_http_response(&mut client, "403 Forbidden");
        return;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_reserved_addr(ip) {
            write_http_response(&mut client, "403 Forbidden");
            return;
        }
    }
    let Some(upstream_addr) = resolve_public_addr(&host, port, external_resolver.as_ref(), Some(dns_cache.as_ref())) else {
        write_http_response(&mut client, "502 Bad Gateway");
        return;
    };
    let upstream = match TcpStream::connect_timeout(&upstream_addr, CONNECT_TIMEOUT) {
        Ok(s) => s,
        Err(_) => {
            write_http_response(&mut client, "502 Bad Gateway");
            return;
        }
    };

    write_http_response(&mut client, "200 Connection Established");
    let use_split = split_all_https || is_discord_host(&host, &domains);
    let cur_mode = if use_split {
        mode_from_u8(mode.load(Ordering::Relaxed))
    } else {
        SplitMode::Off
    };
    forward_with_tls_split(client, upstream, leftover, cur_mode);
}

/// Starts the local HTTP CONNECT proxy on a background thread.
pub fn start_proxy(config: ProxyConfig) -> io::Result<ProxyHandle> {
    let bind_addr = format!("{}:{}", config.listen_host, config.listen_port);
    let listener = TcpListener::bind(&bind_addr)?;
    let local_addr = listener.local_addr()?;
    let port = local_addr.port();
    let host = local_addr.ip().to_string();

    let shutdown = Arc::new(AtomicBool::new(false));
    let mode = Arc::new(AtomicU8::new(mode_to_u8(config.split_mode)));
    let domains = Arc::new(config.domains);
    let active = Arc::new(AtomicUsize::new(0));
    let dns_cache = DnsCache::new();

    let shutdown_bg = Arc::clone(&shutdown);
    let mode_bg = Arc::clone(&mode);
    let domains_bg = Arc::clone(&domains);
    let active_bg = Arc::clone(&active);
    let dns_cache_bg = Arc::clone(&dns_cache);
    let external_resolver_bg = config.external_resolver;
    let split_all_https = config.split_all_https;

    let thread = thread::spawn(move || {
        for incoming in listener.incoming() {
            if shutdown_bg.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut client) = incoming else {
                continue;
            };
            if active_bg.load(Ordering::Relaxed) >= MAX_ACTIVE_CONNS {
                write_http_response(&mut client, "503 Service Unavailable");
                continue;
            }
            let active_conn = Arc::clone(&active_bg);
            let mode_conn = Arc::clone(&mode_bg);
            let domains_conn = Arc::clone(&domains_bg);
            let cache_conn = Arc::clone(&dns_cache_bg);
            let resolver_conn = external_resolver_bg.clone();
            active_conn.fetch_add(1, Ordering::Relaxed);
            thread::spawn(move || {
                handle_client(client, mode_conn, split_all_https, domains_conn, resolver_conn, cache_conn);
                active_conn.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });

    Ok(ProxyHandle {
        host,
        port,
        shutdown,
        mode,
        dns_cache,
        thread: Some(thread),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_connect_targets() {
        assert_eq!(parse_connect_target("discord.com:443"), Some(("discord.com".into(), 443)));
        assert_eq!(parse_connect_target("[::1]:8443"), Some(("::1".into(), 8443)));
        assert_eq!(parse_connect_target("discord.com"), Some(("discord.com".into(), 443)));
        assert_eq!(parse_connect_target("bad host:443"), None);
        assert_eq!(parse_connect_target("discord.com:0"), None);
        assert_eq!(parse_connect_target("discord.com:99999"), None);
    }

    #[test]
    fn rejects_private_connect_target() {
        let mut handle = start_proxy(ProxyConfig {
            listen_host: "127.0.0.1".into(),
            listen_port: 0,
            split_mode: SplitMode::SniRecord,
            split_all_https: false,
            domains: vec!["discord.com".into()],
            external_resolver: None,
        })
        .expect("proxy must bind");

        let mut sock = TcpStream::connect(("127.0.0.1", handle.port())).expect("connect");
        sock.write_all(b"CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n")
            .expect("write");
        let mut resp = String::new();
        sock.read_to_string(&mut resp).expect("read");
        assert!(resp.starts_with("HTTP/1.1 403"), "unexpected: {resp}");
        handle.stop();
    }

    #[test]
    fn external_resolver_rejects_poisoned_private_ip() {
        let bad_ip: IpAddr = "127.0.0.1".parse().unwrap();
        let ext: ExternalResolverFn = Arc::new(move |_| Some(bad_ip));
        let cache = DnsCache::new();
        assert_eq!(resolve_public_addr("discord.com", 443, Some(&ext), Some(&cache)), None);
        assert_eq!(cache.get("discord.com"), None);

        let good_ip: IpAddr = "162.159.137.232".parse().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_fn = Arc::clone(&calls);
        let ext_ok: ExternalResolverFn = Arc::new(move |_| {
            calls_fn.fetch_add(1, Ordering::Relaxed);
            Some(good_ip)
        });
        assert_eq!(
            resolve_public_addr("discord.com", 443, Some(&ext_ok), Some(&cache)),
            Some(SocketAddr::new(good_ip, 443))
        );
        // Second lookup must hit the in-process Rust DnsCache (no second RPC call)
        assert_eq!(
            resolve_public_addr("discord.com", 443, Some(&ext_ok), Some(&cache)),
            Some(SocketAddr::new(good_ip, 443))
        );
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert_eq!(cache.clear(), 1);
        assert_eq!(cache.get("discord.com"), None);
    }

    #[test]
    fn resolve_bridge_roundtrip() {
        let bridge = ResolveBridge::new();
        let id = bridge.begin();
        let b2 = Arc::clone(&bridge);
        let t = thread::spawn(move || {
            b2.complete(id, "162.159.138.232".parse().ok());
        });
        assert_eq!(bridge.wait(id, Duration::from_secs(5)), "162.159.138.232".parse().ok());
        t.join().unwrap();
    }
}
