//! `would-net`: Pure-Rust cross-platform networking core for Would Discord
//! (Windows, Linux, and Android via JNI).

pub mod domains;
pub mod ip_guard;
pub mod proxy;
pub mod tls_split;

pub use domains::{is_discord_host, load_domains_from_file, DEFAULT_DISCORD_DOMAINS};
pub use ip_guard::{is_private_or_reserved_addr, is_private_or_reserved_ip, is_private_or_reserved_ipv4, is_private_or_reserved_ipv6};
pub use proxy::{parse_connect_target, start_proxy, DnsCache, ExternalResolverFn, ProxyConfig, ProxyHandle, ResolveBridge};
pub use tls_split::{find_sni_split_offset, parse_split_mode, split_client_hello_multi, split_client_hello_record, SplitMode};

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
