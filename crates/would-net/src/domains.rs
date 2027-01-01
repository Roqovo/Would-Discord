//! Discord domain suffix matching with optional file loader.

use std::fs;
use std::path::Path;

pub const DEFAULT_DISCORD_DOMAINS: &[&str] = &[
    "discord.com",
    "discord.gg",
    "discordapp.com",
    "discordapp.net",
    "discord.media",
    "discordcdn.com",
    "discordstatus.com",
];

/// Loads non-empty, non-comment lowercase domain suffixes from a text file.
/// Falls back to `DEFAULT_DISCORD_DOMAINS` if the file cannot be read or is empty.
pub fn load_domains_from_file(path: &Path) -> Vec<String> {
    let content = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(_) => return DEFAULT_DISCORD_DOMAINS.iter().map(|s| s.to_string()).collect(),
    };
    let domains: Vec<String> = content
        .lines()
        .map(|line| line.trim().to_ascii_lowercase())
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    if domains.is_empty() {
        DEFAULT_DISCORD_DOMAINS.iter().map(|s| s.to_string()).collect()
    } else {
        domains
    }
}

/// Checks whether `hostname` matches or is a subdomain of any suffix in `domains`.
pub fn is_discord_host(hostname: &str, domains: &[String]) -> bool {
    let clean = hostname.trim().to_ascii_lowercase();
    let clean = clean.strip_suffix('.').unwrap_or(&clean);
    if clean.is_empty() {
        return false;
    }
    domains.iter().any(|suffix| {
        let s = suffix.as_str();
        clean == s || (clean.len() > s.len() && clean.ends_with(s) && clean.as_bytes()[clean.len() - s.len() - 1] == b'.')
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_exact_and_subdomains() {
        let list: Vec<String> = DEFAULT_DISCORD_DOMAINS.iter().map(|s| s.to_string()).collect();
        assert!(is_discord_host("discord.com", &list));
        assert!(is_discord_host("gateway.discord.gg.", &list));
        assert!(is_discord_host("CDN.DISCORDAPP.COM", &list));
        assert!(!is_discord_host("notdiscord.com", &list));
        assert!(!is_discord_host("evil-discord.com", &list));
        assert!(!is_discord_host("", &list));
    }
}
