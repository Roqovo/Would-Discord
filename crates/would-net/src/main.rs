//! CLI wrapper around `would_net::proxy` for Electron/Tauri launchers on Windows & Linux.

use std::io::{self, BufRead, Write};
use std::path::Path;
use std::process::ExitCode;

use would_net::{
    is_private_or_reserved_ip, load_domains_from_file, parse_split_mode, start_proxy,
    version, ProxyConfig, SplitMode, DEFAULT_DISCORD_DOMAINS,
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

    let mut handle = match start_proxy(ProxyConfig {
        listen_host,
        listen_port,
        split_mode,
        split_all_https,
        domains,
    }) {
        Ok(h) => h,
        Err(err) => {
            eprintln!("failed to start would-net proxy: {err}");
            return ExitCode::from(1);
        }
    };

    println!(
        "{{\"event\":\"ready\",\"engine\":\"rust-would-net\",\"version\":\"{}\",\"host\":\"{}\",\"port\":{},\"splitMode\":\"{}\"}}",
        version(),
        handle.host(),
        handle.port(),
        handle.split_mode().as_str()
    );
    let _ = io::stdout().flush();

    // Control loop on stdin so the parent Electron/Tauri process can switch
    // split mode live or trigger a clean shutdown with EOF / "quit".
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(cmd) = line else { break };
        let cmd = cmd.trim();
        if cmd.eq_ignore_ascii_case("quit") || cmd.eq_ignore_ascii_case("stop") {
            break;
        }
        if let Some(mode_raw) = cmd.strip_prefix("mode ") {
            let next = parse_split_mode(mode_raw);
            handle.set_split_mode(next);
            println!("{{\"event\":\"mode\",\"splitMode\":\"{}\"}}", next.as_str());
            let _ = io::stdout().flush();
        }
    }

    handle.stop();
    ExitCode::SUCCESS
}
