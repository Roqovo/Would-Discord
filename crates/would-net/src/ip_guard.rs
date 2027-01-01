//! Strict SSRF / DNS-poisoning IP validator for IPv4 and IPv6 addresses.
//! Blocks loopback, RFC1918, CGNAT, link-local, metadata, discard-only,
//! local-use NAT64, Teredo, 6to4/NAT64/IPv4-mapped wrapping private IPv4,
//! documentation ranges, ULA, and multicast addresses.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

fn strip_brackets_and_zone(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if s.starts_with('[') && s.ends_with(']') && s.len() >= 2 {
        s = s[1..s.len() - 1].to_string();
    }
    if let Some(idx) = s.find('%') {
        s.truncate(idx);
    }
    s
}

/// Returns `true` if `ip` is private, loopback, link-local, multicast,
/// reserved, or otherwise non-publicly-routable.
pub fn is_private_or_reserved_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _d] = ip.octets();
    if a == 0 { return true; }                              // 0.0.0.0/8 ("this" network)
    if a == 10 { return true; }                             // 10.0.0.0/8 (RFC1918)
    if a == 100 && (64..=127).contains(&b) { return true; } // 100.64.0.0/10 (CGNAT)
    if a == 127 { return true; }                            // 127.0.0.0/8 (loopback)
    if a == 169 && b == 254 { return true; }                // 169.254.0.0/16 (link-local / metadata)
    if a == 172 && (16..=31).contains(&b) { return true; }  // 172.16.0.0/12 (RFC1918)
    if a == 192 && b == 0 && (c == 0 || c == 2) { return true; } // IETF protocol / TEST-NET-1
    if a == 192 && b == 168 { return true; }                // 192.168.0.0/16 (RFC1918)
    if a == 198 && (b == 18 || b == 19) { return true; }    // 198.18.0.0/15 (benchmarking)
    if a == 198 && b == 51 && c == 100 { return true; }     // TEST-NET-2
    if a == 203 && b == 0 && c == 113 { return true; }      // TEST-NET-3
    if a >= 224 { return true; }                            // Multicast / reserved / broadcast
    false
}

/// Returns `true` if `ip` is private, loopback, link-local, multicast,
/// reserved, or embeds a private/reserved IPv4 address.
pub fn is_private_or_reserved_ipv6(ip: Ipv6Addr) -> bool {
    let seg = ip.segments();
    // :: (unspecified) and ::1 (loopback)
    if seg[..7].iter().all(|&x| x == 0) && (seg[7] == 0 || seg[7] == 1) {
        return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped) and ::/96 (deprecated IPv4-compatible)
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0
        && (seg[5] == 0xffff || seg[5] == 0)
    {
        let embedded = Ipv4Addr::new(
            (seg[6] >> 8) as u8,
            (seg[6] & 0xff) as u8,
            (seg[7] >> 8) as u8,
            (seg[7] & 0xff) as u8,
        );
        return is_private_or_reserved_ipv4(embedded);
    }
    // 64:ff9b::/96 (NAT64 well-known prefix wrapping IPv4)
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6].iter().all(|&x| x == 0) {
        let embedded = Ipv4Addr::new(
            (seg[6] >> 8) as u8,
            (seg[6] & 0xff) as u8,
            (seg[7] >> 8) as u8,
            (seg[7] & 0xff) as u8,
        );
        return is_private_or_reserved_ipv4(embedded);
    }
    // 2002::/16 (6to4 prefix encoding IPv4 in segments 1..=2)
    if seg[0] == 0x2002 {
        let embedded = Ipv4Addr::new(
            (seg[1] >> 8) as u8,
            (seg[1] & 0xff) as u8,
            (seg[2] >> 8) as u8,
            (seg[2] & 0xff) as u8,
        );
        return is_private_or_reserved_ipv4(embedded);
    }
    let first = seg[0];
    if (first & 0xfe00) == 0xfc00 { return true; } // fc00::/7 Unique Local Address
    if (first & 0xffc0) == 0xfe80 { return true; } // fe80::/10 Link-Local
    if (first & 0xff00) == 0xff00 { return true; } // ff00::/8 Multicast
    if first == 0x0100 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 { return true; } // 100::/64 Discard-Only
    if first == 0x0064 && seg[1] == 0xff9b && seg[2] == 1 { return true; } // 64:ff9b:1::/48 Local-Use NAT64
    if first == 0x2001 && seg[1] == 0x0000 { return true; } // 2001::/32 Teredo
    if first == 0x2001 && seg[1] == 0x0db8 { return true; } // 2001:db8::/32 Documentation
    false
}

/// Returns `true` if `addr` is private/reserved/non-public.
pub fn is_private_or_reserved_addr(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(v4) => is_private_or_reserved_ipv4(v4),
        IpAddr::V6(v6) => is_private_or_reserved_ipv6(v6),
    }
}

/// Parses an IP string (stripping optional `[...]` brackets and `%zone`)
/// and returns `true` if it is invalid, private, or reserved.
pub fn is_private_or_reserved_ip(raw: &str) -> bool {
    let cleaned = strip_brackets_and_zone(raw);
    if cleaned.is_empty() {
        return true;
    }
    match cleaned.parse::<IpAddr>() {
        Ok(addr) => is_private_or_reserved_addr(addr),
        Err(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_reserved_v4() {
        for ip in [
            "0.0.0.0",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.5.4",
            "192.168.1.1",
            "198.18.0.1",
            "203.0.113.5",
            "224.0.0.1",
            "255.255.255.255",
        ] {
            assert!(is_private_or_reserved_ip(ip), "expected blocked: {ip}");
        }
    }

    #[test]
    fn blocks_private_and_special_v6() {
        for ip in [
            "::",
            "::1",
            "[::1]",
            "fe80::1%eth0",
            "fc00::1",
            "fd12::34",
            "ff02::1",
            "100::1",
            "64:ff9b:1::1",
            "64:ff9b::127.0.0.1",
            "::ffff:127.0.0.1",
            "2001:0000::1",
            "2001:db8::1",
            "2002:7f00:0001::1",
        ] {
            assert!(is_private_or_reserved_ip(ip), "expected blocked: {ip}");
        }
    }

    #[test]
    fn allows_public_ips() {
        for ip in [
            "1.1.1.1",
            "8.8.8.8",
            "162.159.137.232",
            "2606:4700:4700::1111",
            "64:ff9b::162.159.137.232",
            "::ffff:1.1.1.1",
        ] {
            assert!(!is_private_or_reserved_ip(ip), "expected allowed: {ip}");
        }
    }

    #[test]
    fn blocks_invalid_strings() {
        assert!(is_private_or_reserved_ip(""));
        assert!(is_private_or_reserved_ip("not-an-ip"));
    }
}
