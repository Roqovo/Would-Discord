//! CLI wrapper around `would_net::proxy` for Electron/Tauri launchers on Windows & Linux.

use std::io::{self, BufRead, Write};
use std::net::IpAddr;
use std::path::Path;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use would_net::{
    is_discord_host, is_private_or_reserved_ip, load_domains_from_file, parse_split_mode,
    split_client_hello_multi, split_client_hello_record, start_proxy, version,
    ExternalResolverFn, ProxyConfig, ResolveBridge, SplitMode, DEFAULT_DISCORD_DOMAINS,
};

fn parse_listen(raw: &str) -> Option<(String, u16)> {
    let trimmed = raw.trim();
    if let Some((host, port_s)) = trimmed.rsplit_once(':') {
        let port = port_s.parse::<u16>().ok()?;
        let host = host.trim_start_matches('[').trim_end_matches(']');
        if host.is_empty() {
            return None;
        }
        Some((host.to_string(), port))
    } else {
        None
    }
}

fn run_bench() {
    fn build_hello() -> Vec<u8> {
        let name = b"gateway.discord.gg";
        let sni_list_len = 1 + 2 + name.len();
        let sni_ext_len = 2 + sni_list_len;
        let mut exts = Vec::new();
        exts.extend_from_slice(&[0x00, 0x00]);
        exts.extend_from_slice(&(sni_ext_len as u16).to_be_bytes());
        exts.extend_from_slice(&(sni_list_len as u16).to_be_bytes());
        exts.push(0x00);
        exts.extend_from_slice(&(name.len() as u16).to_be_bytes());
        exts.extend_from_slice(name);
        let mut body = Vec::new();
        body.extend_from_slice(&[0x03, 0x03]);
        body.extend_from_slice(&[0xAA; 32]);
        body.push(0x00);
        body.extend_from_slice(&[0x00, 0x02, 0x13, 0x01, 0x01, 0x00]);
        body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
        body.extend_from_slice(&exts);
        let mut hs = Vec::new();
        hs.push(0x01);
        hs.push(((body.len() >> 16) & 0xff) as u8);
        hs.push(((body.len() >> 8) & 0xff) as u8);
        hs.push((body.len() & 0xff) as u8);
        hs.extend_from_slice(&body);
        let mut rec = Vec::new();
        rec.extend_from_slice(&[0x16, 0x03, 0x01]);
        rec.extend_from_slice(&(hs.len() as u16).to_be_bytes());
        rec.extend_from_slice(&hs);
        rec
    }

    fn bench<F: FnMut(usize)>(name: &str, iters: usize, mut f: F) {
        for i in 0..2000 {
            f(i);
        }
        let t0 = Instant::now();
        for i in 0..iters {
            f(i);
        }
        let ms = t0.elapsed().as_secs_f64() * 1000.0;
        let ns_per_op = (ms * 1_000_000.0) / (iters as f64);
        println!(
            "{{\"engine\":\"rust-would-net\",\"name\":\"{name}\",\"iters\":{iters},\"totalMs\":{ms:.2},\"nsPerOp\":{ns_per_op:.1}}}"
        );
    }

    let ips = [
        "162.159.137.232",
        "127.0.0.1",
        "10.0.0.1",
        "fe80::1%eth0",
        "64:ff9b::127.0.0.1",
        "2606:4700:4700::1111",
    ];
    let hosts = ["discord.com", "gateway.discord.gg", "cdn.discordapp.com", "example.com"];
    let domains: Vec<String> = DEFAULT_DISCORD_DOMAINS.iter().map(|s| s.to_string()).collect();
    let rec = build_hello();

    let mut sink: usize = 0;
    bench("ip_guard", 200_000, |i| {
        sink ^= usize::from(is_private_or_reserved_ip(std::hint::black_box(ips[i % ips.len()])));
    });
    bench("is_discord_host", 200_000, |i| {
        sink ^= usize::from(is_discord_host(std::hint::black_box(hosts[i % hosts.len()]), &domains));
    });
    bench("tls_split_sni", 100_000, |_| {
        if let Some((a, b, _)) = split_client_hello_record(std::hint::black_box(&rec)) {
            sink ^= a.len() + b.len();
        }
    });
    bench("tls_split_multi", 100_000, |_| {
        if let Some((parts, _)) = split_client_hello_multi(std::hint::black_box(&rec), 96) {
            sink ^= parts.len();
        }
    });
    std::hint::black_box(sink);
}

fn main() -> ExitCode {
    let mut listen_host = String::from("127.0.0.1");
    let mut listen_port: u16 = 0;
    let mut split_mode = SplitMode::SniRecord;
    let mut split_all_https = false;
    let mut external_dns = false;
    let mut domains_file: Option<String> = None;

    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--version" | "-V" => {
                println!("would-net {}", version());
                return ExitCode::SUCCESS;
            }
            "--bench" => {
                run_bench();
                return ExitCode::SUCCESS;
            }
            "--check-ip" => {
                if let Some(ip) = args.get(i + 1) {
                    let blocked = is_private_or_reserved_ip(ip);
                    println!("{{\"ip\":\"{}\",\"privateOrReserved\":{}}}", ip.replace('"', ""), blocked);
                    return ExitCode::SUCCESS;
                }
                eprintln!("missing IP for --check-ip");
                return ExitCode::from(2);
            }
            "--listen" => {
                if let Some(val) = args.get(i + 1) {
                    match parse_listen(val) {
                        Some((h, p)) => {
                            listen_host = h;
                            listen_port = p;
                        }
                        None => {
                            eprintln!("invalid --listen value: {val}");
                            return ExitCode::from(2);
                        }
                    }
                    i += 1;
                }
            }
            "--split-mode" => {
                if let Some(val) = args.get(i + 1) {
                    split_mode = parse_split_mode(val);
                    i += 1;
                }
            }
            "--split-all-https" => {
                split_all_https = true;
            }
            "--external-dns" => {
                external_dns = true;
            }
            "--domains-file" => {
                if let Some(val) = args.get(i + 1) {
                    domains_file = Some(val.clone());
                    i += 1;
                }
            }
            other => {
                eprintln!("unknown argument: {other}");
                return ExitCode::from(2);
            }
        }
        i += 1;
    }

    let domains = match domains_file {
        Some(p) => load_domains_from_file(Path::new(&p)),
        None => DEFAULT_DISCORD_DOMAINS.iter().map(|s| s.to_string()).collect(),
    };

    let stdout_lock = Arc::new(Mutex::new(io::stdout()));
    let write_line = |line: &str| {
        if let Ok(mut out) = stdout_lock.lock() {
            let _ = writeln!(out, "{line}");
            let _ = out.flush();
        }
    };

    let resolve_bridge = ResolveBridge::new();
    let external_resolver: Option<ExternalResolverFn> = if external_dns {
        let bridge_fn = Arc::clone(&resolve_bridge);
        let out_fn = Arc::clone(&stdout_lock);
        Some(Arc::new(move |host: &str| -> Option<IpAddr> {
            let id = bridge_fn.begin();
            let safe_host: String = host
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
                .collect();
            if safe_host.is_empty() {
                bridge_fn.cancel(id);
                return None;
            }
            if let Ok(mut out) = out_fn.lock() {
                if writeln!(out, "{{\"event\":\"resolve\",\"id\":{id},\"host\":\"{safe_host}\"}}").is_err() {
                    bridge_fn.cancel(id);
                    return None;
                }
                let _ = out.flush();
            } else {
                bridge_fn.cancel(id);
                return None;
            }
            bridge_fn.wait(id, Duration::from_secs(5))
        }))
    } else {
        None
    };

    let mut handle = match start_proxy(ProxyConfig {
        listen_host,
        listen_port,
        split_mode,
        split_all_https,
        domains,
        external_resolver,
    }) {
        Ok(h) => h,
        Err(err) => {
            eprintln!("failed to start would-net proxy: {err}");
            return ExitCode::from(1);
        }
    };

    write_line(&format!(
        "{{\"event\":\"ready\",\"engine\":\"rust-would-net\",\"version\":\"{}\",\"host\":\"{}\",\"port\":{},\"splitMode\":\"{}\",\"externalDns\":{}}}",
        version(),
        handle.host(),
        handle.port(),
        handle.split_mode().as_str(),
        external_dns
    ));

    // Control loop on stdin so the parent Electron/Tauri process can answer
    // DoH resolve RPCs, switch split mode live, or stop cleanly via EOF / "quit".
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(cmd) = line else { break };
        let cmd = cmd.trim();
        if cmd.eq_ignore_ascii_case("quit") || cmd.eq_ignore_ascii_case("stop") {
            break;
        }
        if let Some(rest) = cmd.strip_prefix("resolved ") {
            let mut parts = rest.split_whitespace();
            if let (Some(id_str), Some(ip_str)) = (parts.next(), parts.next()) {
                if let Ok(id) = id_str.parse::<u64>() {
                    let parsed_ip = if ip_str == "-" {
                        None
                    } else {
                        ip_str.parse::<IpAddr>().ok()
                    };
                    resolve_bridge.complete(id, parsed_ip);
                }
            }
            continue;
        }
        if cmd.eq_ignore_ascii_case("flush-dns") || cmd.eq_ignore_ascii_case("clear-dns") {
            let cleared = handle.clear_dns_cache();
            write_line(&format!("{{\"event\":\"dns-flushed\",\"cleared\":{cleared}}}"));
            continue;
        }
        if let Some(mode_raw) = cmd.strip_prefix("mode ") {
            let next = parse_split_mode(mode_raw);
            handle.set_split_mode(next);
            write_line(&format!("{{\"event\":\"mode\",\"splitMode\":\"{}\"}}", next.as_str()));
        }
    }

    resolve_bridge.close();
    handle.stop();
    ExitCode::SUCCESS
}
