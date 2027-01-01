//! CLI wrapper around `would_net::proxy` for Electron/Tauri launchers on Windows & Linux.

use std::io::{self, BufRead, Write};
use std::net::IpAddr;
use std::path::Path;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use would_net::{
    is_private_or_reserved_ip, load_domains_from_file, parse_split_mode, start_proxy,
    version, ExternalResolverFn, ProxyConfig, ResolveBridge, SplitMode, DEFAULT_DISCORD_DOMAINS,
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
                bridge_fn.complete(id, None);
                return None;
            }
            if let Ok(mut out) = out_fn.lock() {
                if writeln!(out, "{{\"event\":\"resolve\",\"id\":{id},\"host\":\"{safe_host}\"}}").is_err() {
                    bridge_fn.complete(id, None);
                    return None;
                }
                let _ = out.flush();
            } else {
                bridge_fn.complete(id, None);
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
