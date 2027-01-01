//! RFC-compliant TLS ClientHello record splitter (SNI split & multi-record split).

/// TLS ClientHello fragmentation mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SplitMode {
    Off,
    SniRecord,
    MultiRecord,
}

impl SplitMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            SplitMode::Off => "off",
            SplitMode::SniRecord => "sni_record",
            SplitMode::MultiRecord => "multi_record",
        }
    }
}

pub fn parse_split_mode(raw: &str) -> SplitMode {
    match raw.trim().to_ascii_lowercase().as_str() {
        "off" | "none" => SplitMode::Off,
        "multi_record" | "multi" => SplitMode::MultiRecord,
        _ => SplitMode::SniRecord,
    }
}

/// Finds a safe byte offset inside a TLS ClientHello handshake payload
/// right in the middle of the SNI extension (so DPI cannot read the full SNI).
pub fn find_sni_split_offset(payload: &[u8]) -> usize {
    if payload.len() < 44 || payload[0] != 0x01 {
        return payload.len().checked_div(2).unwrap_or(1).clamp(1, 4);
    }
    let mut pos: usize = 4 + 2 + 32; // type(1) + len(3) + version(2) + random(32)
    if pos >= payload.len() {
        return 4;
    }
    let sid_len = payload[pos] as usize;
    pos = match pos.checked_add(1 + sid_len) {
        Some(p) if p + 2 <= payload.len() => p,
        _ => return 4,
    };
    let cs_len = u16::from_be_bytes([payload[pos], payload[pos + 1]]) as usize;
    pos = match pos.checked_add(2 + cs_len) {
        Some(p) if p + 1 <= payload.len() => p,
        _ => return 4,
    };
    let cm_len = payload[pos] as usize;
    pos = match pos.checked_add(1 + cm_len) {
        Some(p) if p + 2 <= payload.len() => p,
        _ => return 4,
    };
    let ext_total_len = u16::from_be_bytes([payload[pos], payload[pos + 1]]) as usize;
    pos += 2;
    let ext_end = pos.saturating_add(ext_total_len).min(payload.len());

    while pos + 4 <= ext_end {
        let ext_type = u16::from_be_bytes([payload[pos], payload[pos + 1]]);
        let ext_len = u16::from_be_bytes([payload[pos + 2], payload[pos + 3]]) as usize;
        if ext_type == 0x0000 && ext_len > 5 && pos.saturating_add(4 + ext_len) <= ext_end {
            return pos + 4 + (ext_len / 2);
        }
        pos = match pos.checked_add(4 + ext_len) {
            Some(next) => next,
            None => break,
        };
    }

    payload.len().checked_div(2).unwrap_or(1).clamp(1, 4)
}

/// Splits a single TLS ClientHello record into two RFC-compliant TLS Handshake records.
/// Returns `(part1, part2, trailing_rest)`.
pub fn split_client_hello_record(record: &[u8]) -> Option<(Vec<u8>, Vec<u8>, Vec<u8>)> {
    if record.len() < 12 || record[0] != 0x16 || record[1] != 0x03 {
        return None;
    }
    let record_len = u16::from_be_bytes([record[3], record[4]]) as usize;
    if record_len < 8 || record.len() < 5 + record_len {
        return None;
    }
    let payload = &record[5..5 + record_len];
    if payload[0] != 0x01 {
        return None;
    }
    let split_at = find_sni_split_offset(payload);
    if split_at == 0 || split_at >= payload.len() {
        return None;
    }
    let ver_major = record[1];
    let ver_minor = record[2];
    let slice1 = &payload[..split_at];
    let slice2 = &payload[split_at..];

    let mut part1 = Vec::with_capacity(5 + slice1.len());
    part1.extend_from_slice(&[0x16, ver_major, ver_minor, (slice1.len() >> 8) as u8, (slice1.len() & 0xff) as u8]);
    part1.extend_from_slice(slice1);

    let mut part2 = Vec::with_capacity(5 + slice2.len());
    part2.extend_from_slice(&[0x16, ver_major, ver_minor, (slice2.len() >> 8) as u8, (slice2.len() & 0xff) as u8]);
    part2.extend_from_slice(slice2);

    let rest = record[5 + record_len..].to_vec();
    Some((part1, part2, rest))
}

/// Splits a single TLS ClientHello record into multiple small RFC-compliant TLS Handshake records.
/// Returns `(parts, trailing_rest)`.
pub fn split_client_hello_multi(record: &[u8], chunk_size: usize) -> Option<(Vec<Vec<u8>>, Vec<u8>)> {
    if record.len() < 12 || record[0] != 0x16 || record[1] != 0x03 {
        return None;
    }
    let record_len = u16::from_be_bytes([record[3], record[4]]) as usize;
    if record_len < 8 || record.len() < 5 + record_len {
        return None;
    }
    let payload = &record[5..5 + record_len];
    if payload[0] != 0x01 {
        return None;
    }
    let ver_major = record[1];
    let ver_minor = record[2];
    let size = chunk_size.clamp(16, 1024);

    let mut parts = Vec::new();
    for slice in payload.chunks(size) {
        let mut part = Vec::with_capacity(5 + slice.len());
        part.extend_from_slice(&[0x16, ver_major, ver_minor, (slice.len() >> 8) as u8, (slice.len() & 0xff) as u8]);
        part.extend_from_slice(slice);
        parts.push(part);
    }

    let rest = record[5 + record_len..].to_vec();
    Some((parts, rest))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_fake_client_hello(host: &str) -> Vec<u8> {
        let name = host.as_bytes();
        let sni_list_len = 1 + 2 + name.len();
        let sni_ext_len = 2 + sni_list_len;
        let mut exts = Vec::new();
        exts.extend_from_slice(&[0x00, 0x00]); // server_name
        exts.extend_from_slice(&(sni_ext_len as u16).to_be_bytes());
        exts.extend_from_slice(&(sni_list_len as u16).to_be_bytes());
        exts.push(0x00); // host_name
        exts.extend_from_slice(&(name.len() as u16).to_be_bytes());
        exts.extend_from_slice(name);

        let mut body = Vec::new();
        body.extend_from_slice(&[0x03, 0x03]); // TLS 1.2 legacy version
        body.extend_from_slice(&[0xAA; 32]);   // random
        body.push(0x00);                       // session id len
        body.extend_from_slice(&[0x00, 0x02, 0x13, 0x01]); // cipher suites
        body.extend_from_slice(&[0x01, 0x00]); // compression methods
        body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
        body.extend_from_slice(&exts);

        let mut handshake = Vec::new();
        handshake.push(0x01); // ClientHello
        handshake.push(((body.len() >> 16) & 0xff) as u8);
        handshake.push(((body.len() >> 8) & 0xff) as u8);
        handshake.push((body.len() & 0xff) as u8);
        handshake.extend_from_slice(&body);

        let mut record = Vec::new();
        record.extend_from_slice(&[0x16, 0x03, 0x01]);
        record.extend_from_slice(&(handshake.len() as u16).to_be_bytes());
        record.extend_from_slice(&handshake);
        record
    }

    #[test]
    fn single_split_is_lossless() {
        let rec = build_fake_client_hello("discord.com");
        let (p1, p2, rest) = split_client_hello_record(&rec).expect("must split");
        assert!(rest.is_empty());
        assert_eq!(p1[0], 0x16);
        assert_eq!(p2[0], 0x16);
        let mut rebuilt = Vec::new();
        rebuilt.extend_from_slice(&p1[5..]);
        rebuilt.extend_from_slice(&p2[5..]);
        assert_eq!(rebuilt, &rec[5..]);
    }

    #[test]
    fn multi_split_is_lossless() {
        let rec = build_fake_client_hello("gateway.discord.gg");
        let (parts, rest) = split_client_hello_multi(&rec, 24).expect("must split multi");
        assert!(rest.is_empty());
        assert!(parts.len() > 2);
        let mut rebuilt = Vec::new();
        for part in parts {
            assert_eq!(part[0], 0x16);
            rebuilt.extend_from_slice(&part[5..]);
        }
        assert_eq!(rebuilt, &rec[5..]);
    }
}
