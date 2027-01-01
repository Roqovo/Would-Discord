import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildNfqws2Args, getZapretStrategy } from "./zapret-strategies.mjs";

export const ZAPRET2_VERSION = "v1.0.9";
export const ZAPRET2_TARBALL_URL = `https://github.com/bol-van/zapret2/releases/download/${ZAPRET2_VERSION}/zapret2-${ZAPRET2_VERSION}.tar.gz`;
export const DEFAULT_NFQWS_QNUM = 200;
export const DEFAULT_NFQWS_FWMARK = "0x40000000";
export const NFT_TABLE_NAME = "woulddiscord";
export const IPT_CHAIN_NAME = "WOULD_DISCORD_OUT";

// Verified SHA-256 checksums from bol-van/zapret2 v1.0.9 sha256sum.txt
export const LINUX_NFQWS2_ARCH_MAP = {
    x64: {
        dir: "linux-x86_64",
        sha256: "4b2e7811b1f69968792702dc69a9b899055d42ac3195738fe2476cade6811936"
    },
    arm64: {
        dir: "linux-arm64",
        sha256: "adfab62bed1d16c8994968413efbfabef399eca09f6f542466d44857eb2f0484"
    },
    arm: {
        dir: "linux-arm",
        sha256: "49d66699d61683b96de13aa48c0bf78291c4cb9e7455d758c58cb82aa309774f"
    },
    ia32: {
        dir: "linux-x86",
        sha256: "69d15a4547f85b36557a552a1128bd89d16c20ba3f8701e21285359ae7906f26"
    },
    riscv64: {
        dir: "linux-riscv64",
        sha256: "99cfdb108a5ce730800f57af1d0c87d06a1113080453e040235229d2a9b141c2"
    }
};

const PORT_SPEC_RE = /^\d{1,5}(?:-\d{1,5})?(?:,\d{1,5}(?:-\d{1,5})?)*$/;
const SAFE_IDENT_RE = /^[A-Za-z0-9_]+$/;
const SAFE_FWMARK_RE = /^(?:0x[0-9a-fA-F]{1,8}|\d{1,10})$/;

export function getLinuxNfqwsArch(nodeArch = process.arch) {
    return LINUX_NFQWS2_ARCH_MAP[nodeArch] || null;
}

const LINUX_FULL_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * Returns a clean environment for spawning system binaries on Linux
 * (strips AppImage LD_LIBRARY_PATH/LD_PRELOAD and adds /sbin + /usr/sbin).
 */
export function getCleanLinuxEnv(baseEnv = process.env) {
    const env = { ...baseEnv };
    env.PATH = baseEnv.PATH ? `${LINUX_FULL_PATH}:${baseEnv.PATH}` : LINUX_FULL_PATH;
    if (baseEnv.APPIMAGE) {
        delete env.LD_LIBRARY_PATH;
        delete env.LD_PRELOAD;
        delete env.PYTHONHOME;
    }
    return env;
}

/**
 * Safely quotes a string for POSIX /bin/sh using single quotes.
 * @param {string} value
 * @returns {string}
 */
export function shQuote(value) {
    return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function validatePortSpec(portsStr) {
    const clean = String(portsStr || "").trim();
    if (!clean) return "";
    if (!PORT_SPEC_RE.test(clean)) {
        throw new Error(`Invalid port specification: ${clean}`);
    }
    for (const part of clean.split(",")) {
        const bounds = part.split("-").map(Number);
        if (bounds.some((n) => !Number.isInteger(n) || n < 1 || n > 65535)) {
            throw new Error(`Port out of range in specification: ${clean}`);
        }
        if (bounds.length === 2 && bounds[0] > bounds[1]) {
            throw new Error(`Invalid port range in specification: ${clean}`);
        }
    }
    return clean;
}

export function portsToNftSet(portsStr) {
    const valid = validatePortSpec(portsStr);
    if (!valid) return "";
    return valid.split(",").join(", ");
}

export function portsToIptablesMultiport(portsStr) {
    const valid = validatePortSpec(portsStr);
    if (!valid) return "";
    return valid.replace(/-/g, ":");
}

function normalizeQueueAndMark(qnum, fwmark, name, fallbackName) {
    const q = Number(qnum ?? DEFAULT_NFQWS_QNUM);
    if (!Number.isInteger(q) || q < 1 || q > 65535) {
        throw new Error(`Invalid NFQUEUE number: ${qnum}`);
    }
    const m = String(fwmark ?? DEFAULT_NFQWS_FWMARK).trim();
    if (!SAFE_FWMARK_RE.test(m)) {
        throw new Error(`Invalid fwmark value: ${fwmark}`);
    }
    const ident = String(name || fallbackName).trim();
    if (!SAFE_IDENT_RE.test(ident)) {
        throw new Error(`Invalid firewall identifier: ${name}`);
    }
    return { q, m, ident };
}

/**
 * Builds an nftables ruleset following bol-van/zapret2 v1.0.9 guidance:
 * - predefrag (output -401): marks raw-injected fwmark packets as notrack so
 *   conntrack/NAT never drops fakedsplit/fake packets with shifted seq/ack/ts
 * - postnat (postrouting srcnat+1): queues initial outgoing packets + FIN/RST
 * - pre (prerouting filter): queues incoming SYN-ACK, FIN/RST and initial replies
 *   for conntrack accuracy and cleanup
 */
export function buildNftablesRuleset({
    tcpPorts = "",
    udpPorts = "",
    qnum = DEFAULT_NFQWS_QNUM,
    fwmark = DEFAULT_NFQWS_FWMARK,
    tableName = NFT_TABLE_NAME
} = {}) {
    const { q, m, ident } = normalizeQueueAndMark(qnum, fwmark, tableName, NFT_TABLE_NAME);
    const nftTcp = portsToNftSet(tcpPorts);
    const nftUdp = portsToNftSet(udpPorts);

    if (!nftTcp && !nftUdp) {
        throw new Error("At least one of tcpPorts or udpPorts must be provided");
    }

    const ipv4Reserved = "0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4";
    const ipv6Reserved = "::1, fc00::/7, fe80::/10, ff00::/8";

    const lines = [
        `table inet ${ident} {`,
        `    chain predefrag {`,
        `        type filter hook output priority -401; policy accept;`,
        `        meta mark and ${m} != 0 notrack`,
        `    }`,
        `    chain postnat {`,
        `        type filter hook postrouting priority srcnat + 1; policy accept;`,
        `        oifname "lo" return`,
        `        meta mark and ${m} != 0 return`,
        `        ip daddr { ${ipv4Reserved} } return`,
        `        ip6 daddr { ${ipv6Reserved} } return`
    ];
    if (nftTcp) {
        lines.push(`        tcp dport { ${nftTcp} } ct original packets 1-12 queue num ${q} bypass`);
        lines.push(`        tcp dport { ${nftTcp} } tcp flags & (fin | rst) != 0 queue num ${q} bypass`);
    }
    if (nftUdp) {
        lines.push(`        udp dport { ${nftUdp} } ct original packets 1-16 queue num ${q} bypass`);
    }
    lines.push(`    }`);
    lines.push(`    chain pre {`);
    lines.push(`        type filter hook prerouting priority filter; policy accept;`);
    lines.push(`        iifname "lo" return`);
    lines.push(`        ip saddr { ${ipv4Reserved} } return`);
    lines.push(`        ip6 saddr { ${ipv6Reserved} } return`);
    if (nftTcp) {
        lines.push(`        tcp sport { ${nftTcp} } ct reply packets 1-6 queue num ${q} bypass`);
        lines.push(`        tcp sport { ${nftTcp} } tcp flags & (syn | ack) == (syn | ack) queue num ${q} bypass`);
        lines.push(`        tcp sport { ${nftTcp} } tcp flags & (fin | rst) != 0 queue num ${q} bypass`);
    }
    if (nftUdp) {
        lines.push(`        udp sport { ${nftUdp} } ct reply packets 1-6 queue num ${q} bypass`);
    }
    lines.push(`    }`);
    lines.push(`}`);
    return lines.join("\n") + "\n";
}

/**
 * Generates an iptables/ip6tables fallback rule descriptor for older Linux systems without nftables.
 */
export function buildIptablesSpec({
    tcpPorts = "",
    udpPorts = "",
    qnum = DEFAULT_NFQWS_QNUM,
    fwmark = DEFAULT_NFQWS_FWMARK,
    chainName = IPT_CHAIN_NAME
} = {}) {
    const { q, m, ident } = normalizeQueueAndMark(qnum, fwmark, chainName, IPT_CHAIN_NAME);
    const iptTcp = portsToIptablesMultiport(tcpPorts);
    const iptUdp = portsToIptablesMultiport(udpPorts);
    if (!iptTcp && !iptUdp) {
        throw new Error("At least one of tcpPorts or udpPorts must be provided");
    }
    return {
        chainName: ident,
        qnum: q,
        fwmark: m,
        tcpMultiport: iptTcp,
        udpMultiport: iptUdp
    };
}

/**
 * Generates a self-cleaning POSIX /bin/sh guard script that:
 * 1. Copies nfqws2 + Lua/blob assets to a root-only ASCII runtime dir (/run/woulddiscord.XXXXXX)
 * 2. Sets up nftables (with automatic iptables/ip6tables fallback) with fwmark loop protection
 * 3. Starts nfqws2 and monitors runFile; removes firewall rules and temp dir on exit/crash/stop
 */
export function buildLinuxGuardScript({
    strategyId,
    sourceBinDir,
    domainsPath,
    runFile,
    deadFile,
    guardPidFile = "",
    outLog,
    errLog,
    qnum = DEFAULT_NFQWS_QNUM,
    fwmark = DEFAULT_NFQWS_FWMARK,
    tableName = NFT_TABLE_NAME,
    chainName = IPT_CHAIN_NAME
}) {
    const spec = buildNfqws2Args(strategyId, { qnum, fwmark });
    const nftRules = buildNftablesRuleset({
        tcpPorts: spec.tcpPorts,
        udpPorts: spec.udpPorts,
        qnum: spec.qnum,
        fwmark: spec.fwmark,
        tableName
    });
    const iptSpec = buildIptablesSpec({
        tcpPorts: spec.tcpPorts,
        udpPorts: spec.udpPorts,
        qnum: spec.qnum,
        fwmark: spec.fwmark,
        chainName
    });
    const quotedNfqArgs = spec.args.map(shQuote).join(" ");

    return `#!/bin/sh
set -u
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

SRC_BIN_DIR=${shQuote(sourceBinDir)}
DOMAINS_SRC=${shQuote(domainsPath)}
RUN_FILE=${shQuote(runFile)}
DEAD_FILE=${shQuote(deadFile)}
GUARD_PID_FILE=${shQuote(guardPidFile)}
OUT_LOG=${shQuote(outLog)}
ERR_LOG=${shQuote(errLog)}
NFT_TABLE=${shQuote(tableName)}
IPT_CHAIN=${shQuote(iptSpec.chainName)}
IPT_RAW_CHAIN="${iptSpec.chainName}_RAW"
IPT_IN_CHAIN="${iptSpec.chainName}_IN"
NFQ_QNUM=${shQuote(String(iptSpec.qnum))}
NFQ_MARK=${shQuote(iptSpec.fwmark)}
TCP_PORTS=${shQuote(iptSpec.tcpMultiport)}
UDP_PORTS=${shQuote(iptSpec.udpMultiport)}

FW_MODE=""
WORK=""
NFQ_PID=""

write_dead() {
    printf '%s\\n' "$1" > "$DEAD_FILE" 2>/dev/null || true
    chmod 0644 "$DEAD_FILE" 2>/dev/null || true
}

apply_ipt_family() {
    IPT="$1"
    IS_V6="$2"
    "$IPT" -t raw -D OUTPUT -j "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t raw -F "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t raw -X "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D POSTROUTING -j "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D OUTPUT -j "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -F "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -X "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D PREROUTING -j "$IPT_IN_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -F "$IPT_IN_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -X "$IPT_IN_CHAIN" 2>/dev/null || true

    # NOTRACK raw-injected fwmark packets so conntrack/NAT won't drop fake seq/ack/ts packets
    if "$IPT" -t raw -N "$IPT_RAW_CHAIN" 2>/dev/null; then
        "$IPT" -t raw -A "$IPT_RAW_CHAIN" -m mark --mark "$NFQ_MARK/$NFQ_MARK" -j NOTRACK 2>/dev/null || true
        "$IPT" -t raw -I OUTPUT 1 -j "$IPT_RAW_CHAIN" 2>/dev/null || true
    fi

    "$IPT" -t mangle -N "$IPT_CHAIN" || return 1
    "$IPT" -t mangle -A "$IPT_CHAIN" -o lo -j RETURN || return 1
    "$IPT" -t mangle -A "$IPT_CHAIN" -m mark --mark "$NFQ_MARK/$NFQ_MARK" -j RETURN || return 1
    "$IPT" -t mangle -N "$IPT_IN_CHAIN" || return 1
    "$IPT" -t mangle -A "$IPT_IN_CHAIN" -i lo -j RETURN || return 1
    if [ "$IS_V6" = "1" ]; then
        for NET in ::1/128 fc00::/7 fe80::/10 ff00::/8; do
            "$IPT" -t mangle -A "$IPT_CHAIN" -d "$NET" -j RETURN || return 1
            "$IPT" -t mangle -A "$IPT_IN_CHAIN" -s "$NET" -j RETURN || return 1
        done
    else
        for NET in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4; do
            "$IPT" -t mangle -A "$IPT_CHAIN" -d "$NET" -j RETURN || return 1
            "$IPT" -t mangle -A "$IPT_IN_CHAIN" -s "$NET" -j RETURN || return 1
        done
    fi
    if [ -n "$TCP_PORTS" ]; then
        if ! "$IPT" -t mangle -A "$IPT_CHAIN" -p tcp -m multiport --dports "$TCP_PORTS" -m connbytes --connbytes 1:12 --connbytes-dir original --connbytes-mode packets -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null; then
            "$IPT" -t mangle -A "$IPT_CHAIN" -p tcp -m multiport --dports "$TCP_PORTS" -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass || return 1
        fi
        "$IPT" -t mangle -A "$IPT_CHAIN" -p tcp -m multiport --dports "$TCP_PORTS" --tcp-flags FIN,RST FIN -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
        "$IPT" -t mangle -A "$IPT_CHAIN" -p tcp -m multiport --dports "$TCP_PORTS" --tcp-flags RST RST -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
        "$IPT" -t mangle -A "$IPT_IN_CHAIN" -p tcp -m multiport --sports "$TCP_PORTS" -m connbytes --connbytes 1:6 --connbytes-dir reply --connbytes-mode packets -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
        "$IPT" -t mangle -A "$IPT_IN_CHAIN" -p tcp -m multiport --sports "$TCP_PORTS" --tcp-flags SYN,ACK SYN,ACK -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
        "$IPT" -t mangle -A "$IPT_IN_CHAIN" -p tcp -m multiport --sports "$TCP_PORTS" --tcp-flags FIN FIN -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
        "$IPT" -t mangle -A "$IPT_IN_CHAIN" -p tcp -m multiport --sports "$TCP_PORTS" --tcp-flags RST RST -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
    fi
    if [ -n "$UDP_PORTS" ]; then
        if ! "$IPT" -t mangle -A "$IPT_CHAIN" -p udp -m multiport --dports "$UDP_PORTS" -m connbytes --connbytes 1:16 --connbytes-dir original --connbytes-mode packets -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null; then
            "$IPT" -t mangle -A "$IPT_CHAIN" -p udp -m multiport --dports "$UDP_PORTS" -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass || return 1
        fi
        "$IPT" -t mangle -A "$IPT_IN_CHAIN" -p udp -m multiport --sports "$UDP_PORTS" -m connbytes --connbytes 1:6 --connbytes-dir reply --connbytes-mode packets -j NFQUEUE --queue-num "$NFQ_QNUM" --queue-bypass 2>/dev/null || true
    fi
    "$IPT" -t mangle -I POSTROUTING 1 -j "$IPT_CHAIN" || return 1
    "$IPT" -t mangle -I PREROUTING 1 -j "$IPT_IN_CHAIN" || return 1
    return 0
}

remove_ipt_family() {
    IPT="$1"
    command -v "$IPT" >/dev/null 2>&1 || return 0
    "$IPT" -t raw -D OUTPUT -j "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t raw -F "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t raw -X "$IPT_RAW_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D POSTROUTING -j "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D OUTPUT -j "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -F "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -X "$IPT_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -D PREROUTING -j "$IPT_IN_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -F "$IPT_IN_CHAIN" 2>/dev/null || true
    "$IPT" -t mangle -X "$IPT_IN_CHAIN" 2>/dev/null || true
}

cleanup() {
    if [ -n "$NFQ_PID" ] && kill -0 "$NFQ_PID" 2>/dev/null; then
        kill "$NFQ_PID" 2>/dev/null || true
        i=0
        while [ "$i" -lt 8 ] && kill -0 "$NFQ_PID" 2>/dev/null; do
            sleep 0.15 2>/dev/null || sleep 1
            i=$((i + 1))
        done
        kill -9 "$NFQ_PID" 2>/dev/null || true
        wait "$NFQ_PID" 2>/dev/null || true
        NFQ_PID=""
    fi
    if [ "$FW_MODE" = "nft" ]; then
        nft delete table inet "$NFT_TABLE" 2>/dev/null || true
    elif [ "$FW_MODE" = "iptables" ]; then
        remove_ipt_family iptables
        remove_ipt_family ip6tables
    fi
    if [ -n "$WORK" ] && [ -d "$WORK" ]; then
        rm -rf "$WORK" 2>/dev/null || true
    fi
    if [ -n "$GUARD_PID_FILE" ] && [ -f "$GUARD_PID_FILE" ]; then
        CUR_PID="$(cat "$GUARD_PID_FILE" 2>/dev/null || true)"
        if [ "$CUR_PID" = "$$" ]; then
            rm -f "$GUARD_PID_FILE" 2>/dev/null || true
        fi
    fi
}

trap '' HUP
trap cleanup EXIT INT TERM

# Gracefully terminate any previous guard instance and wait for its cleanup
# so it cannot delete our freshly installed nftables/iptables rules later.
if [ -n "$GUARD_PID_FILE" ] && [ -f "$GUARD_PID_FILE" ]; then
    OLD_GUARD_PID="$(cat "$GUARD_PID_FILE" 2>/dev/null || true)"
    case "$OLD_GUARD_PID" in
        ''|*[!0-9]*) OLD_GUARD_PID="" ;;
    esac
    if [ -n "$OLD_GUARD_PID" ] && [ "$OLD_GUARD_PID" != "$$" ] && kill -0 "$OLD_GUARD_PID" 2>/dev/null; then
        if [ -r "/proc/$OLD_GUARD_PID/cmdline" ] && tr '\\0' ' ' < "/proc/$OLD_GUARD_PID/cmdline" 2>/dev/null | grep -q 'nfqws-guard\\.sh'; then
            kill -TERM "$OLD_GUARD_PID" 2>/dev/null || true
            j=0
            while [ "$j" -lt 25 ] && kill -0 "$OLD_GUARD_PID" 2>/dev/null; do
                sleep 0.15 2>/dev/null || sleep 1
                j=$((j + 1))
            done
        fi
    fi
fi

if [ -n "$GUARD_PID_FILE" ]; then
    printf '%s\\n' "$$" > "$GUARD_PID_FILE" 2>/dev/null || true
    chmod 0644 "$GUARD_PID_FILE" 2>/dev/null || true
fi

rm -f "$DEAD_FILE" "$OUT_LOG" "$ERR_LOG" 2>/dev/null || true
: > "$OUT_LOG" 2>/dev/null || true
: > "$ERR_LOG" 2>/dev/null || true
chmod 0644 "$OUT_LOG" "$ERR_LOG" 2>/dev/null || true

# Stop any stale instance before installing rules (works even if procps/pkill is missing)
if command -v pkill >/dev/null 2>&1; then
    pkill -x nfqws2 2>/dev/null || true
else
    for PDIR in /proc/[0-9]*; do
        if [ -r "$PDIR/comm" ] && [ "$(cat "$PDIR/comm" 2>/dev/null)" = "nfqws2" ]; then
            kill -TERM "\${PDIR#/proc/}" 2>/dev/null || true
        fi
    done
fi
sleep 0.25 2>/dev/null || sleep 1

# Best-effort load of netfilter/NFQUEUE kernel modules (safe no-op if built-in)
if command -v modprobe >/dev/null 2>&1; then
    modprobe nfnetlink_queue 2>/dev/null || true
    modprobe nft_queue 2>/dev/null || true
    modprobe nf_conntrack 2>/dev/null || true
    modprobe xt_NFQUEUE 2>/dev/null || true
fi

if [ ! -f "$SRC_BIN_DIR/nfqws2" ]; then
    write_dead "GUARD_ERR:nfqws2 binary missing"
    exit 1
fi

# Stage into root-owned ASCII runtime directory (prevents TOCTOU & non-ASCII path issues).
# Pick the first writable dir that is NOT mounted noexec (/run, /tmp, /var/tmp).
# Must be 0755/0644 (still root-owned, non-writable by users) because nfqws2 drops
# privileges to UID=2147483647 after opening NFQUEUE and re-reads hostlist/assets.
WORK=""
for BASE_RUN in /run /tmp /var/tmp; do
    if [ -d "$BASE_RUN" ] && [ -w "$BASE_RUN" ]; then
        CAND_WORK="$(mktemp -d "$BASE_RUN/woulddiscord.XXXXXX" 2>/dev/null || true)"
        if [ -n "$CAND_WORK" ]; then
            chmod 0755 "$CAND_WORK"
            if cp -f "$SRC_BIN_DIR/nfqws2" "$CAND_WORK/nfqws2" 2>/dev/null; then
                chmod 0755 "$CAND_WORK/nfqws2"
                if "$CAND_WORK/nfqws2" --version >/dev/null 2>&1; then
                    WORK="$CAND_WORK"
                    break
                fi
            fi
            rm -rf "$CAND_WORK" 2>/dev/null || true
        fi
    fi
done

if [ -z "$WORK" ]; then
    write_dead "GUARD_ERR:no executable staging dir (/run, /tmp, /var/tmp)"
    exit 1
fi

cp -f "$SRC_BIN_DIR"/*.bin "$WORK/" 2>/dev/null || true
chmod 0644 "$WORK"/*.bin 2>/dev/null || true
mkdir -p "$WORK/lua"
chmod 0755 "$WORK/lua"
cp -f "$SRC_BIN_DIR/lua/"*.lua "$WORK/lua/" || { write_dead "GUARD_ERR:copy lua failed"; exit 1; }
chmod 0644 "$WORK/lua/"*.lua 2>/dev/null || true
if [ ! -f "$DOMAINS_SRC" ]; then
    write_dead "GUARD_ERR:discord-domains.txt missing"
    exit 1
fi
cp -f "$DOMAINS_SRC" "$WORK/discord-domains.txt" || { write_dead "GUARD_ERR:copy domains failed"; exit 1; }
chmod 0644 "$WORK/discord-domains.txt"

# Apply nftables (preferred) or fall back to iptables/ip6tables
if command -v nft >/dev/null 2>&1; then
    nft delete table inet "$NFT_TABLE" 2>/dev/null || true
    if nft -f - <<'WD_NFT_EOF' 2>>"$ERR_LOG"
${nftRules}WD_NFT_EOF
    then
        FW_MODE="nft"
    else
        nft delete table inet "$NFT_TABLE" 2>/dev/null || true
    fi
fi

if [ -z "$FW_MODE" ] && command -v iptables >/dev/null 2>&1; then
    if apply_ipt_family iptables 0 2>>"$ERR_LOG"; then
        FW_MODE="iptables"
        if command -v ip6tables >/dev/null 2>&1; then
            apply_ipt_family ip6tables 1 2>/dev/null || true
        fi
    else
        remove_ipt_family iptables
    fi
fi

if [ -z "$FW_MODE" ]; then
    write_dead "GUARD_ERR:neither nftables nor iptables NFQUEUE could be configured"
    exit 1
fi

cd "$WORK" || { write_dead "GUARD_ERR:cd workdir failed"; exit 1; }
EXEDIR="$WORK" "$WORK/nfqws2" ${quotedNfqArgs} >"$OUT_LOG" 2>>"$ERR_LOG" &
NFQ_PID=$!

while [ -f "$RUN_FILE" ] && kill -0 "$NFQ_PID" 2>/dev/null; do
    sleep 0.35 2>/dev/null || sleep 1
done

if ! kill -0 "$NFQ_PID" 2>/dev/null; then
    wait "$NFQ_PID" 2>/dev/null
    EXIT_CODE=$?
    NFQ_PID=""
    write_dead "EXIT:$EXIT_CODE"
    exit "$EXIT_CODE"
fi
exit 0
`;
}

function commandExists(cmd) {
    const standardDirs = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];
    if (process.platform === "linux") {
        for (const dir of standardDirs) {
            try {
                fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
                return Promise.resolve(true);
            } catch {
                // keep checking
            }
        }
    }
    return new Promise((resolve) => {
        const proc = spawn("sh", ["-c", `command -v ${shQuote(cmd)} >/dev/null 2>&1`], {
            stdio: "ignore",
            env: getCleanLinuxEnv()
        });
        proc.on("error", () => resolve(false));
        proc.on("exit", (code) => resolve(code === 0));
    });
}

let cachedFwBackend = undefined;
let cachedElevator = undefined;

export function clearLinuxDetectionCache() {
    cachedFwBackend = undefined;
    cachedElevator = undefined;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const MAX_PYWAL_BYTES = 64 * 1024;

/**
 * Safely parses a hex accent color (#RRGGBB) from Pywal's ~/.cache/wal/colors.json text.
 * Prefers `special.accent`, then `colors.color4` / `colors.color1` / `colors.color5`.
 * @param {string} rawText
 * @returns {string | null}
 */
export function parsePywalAccentColor(rawText) {
    if (typeof rawText !== "string" || !rawText || rawText.length > MAX_PYWAL_BYTES) return null;
    try {
        const data = JSON.parse(rawText);
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        const candidates = [
            data.special?.accent,
            data.colors?.color4,
            data.colors?.color5,
            data.colors?.color1,
            data.colors?.color2
        ];
        for (const val of candidates) {
            if (typeof val === "string") {
                const clean = val.trim().toLowerCase();
                if (HEX_COLOR_RE.test(clean)) return clean;
            }
        }
    } catch {
        // invalid JSON
    }
    return null;
}

/**
 * Reads the current Pywal accent color on Linux without spawning any subprocess.
 */
export function readPywalAccentColor() {
    if (process.platform !== "linux") return null;
    const xdgCache = process.env.XDG_CACHE_HOME || path.join(process.env.HOME || "", ".cache");
    if (!xdgCache) return null;
    const walPath = path.join(xdgCache, "wal", "colors.json");
    try {
        if (!fs.existsSync(walPath)) return null;
        const st = fs.statSync(walPath);
        if (!st.isFile() || st.size === 0 || st.size > MAX_PYWAL_BYTES) return null;
        return parsePywalAccentColor(fs.readFileSync(walPath, "utf8"));
    } catch {
        return null;
    }
}

export async function detectLinuxFirewallBackend(options = {}) {
    if (process.platform !== "linux") return null;
    if (!options.forceRefresh && cachedFwBackend !== undefined) return cachedFwBackend;
    let detected = null;
    if (await commandExists("nft")) detected = "nftables";
    else if (await commandExists("iptables")) detected = "iptables";
    cachedFwBackend = detected;
    return detected;
}

export async function detectLinuxElevator(options = {}) {
    if (process.platform !== "linux") return null;
    if (!options.forceRefresh && cachedElevator !== undefined) return cachedElevator;
    let detected = null;
    if (typeof process.getuid === "function" && process.getuid() === 0) detected = "root";
    else if (await commandExists("pkexec")) detected = "pkexec";
    else if (await commandExists("sudo")) detected = "sudo";
    cachedElevator = detected;
    return detected;
}

/**
 * Detects a running polkit authentication agent via /proc/<pid>/comm (zero subprocesses).
 * Note: desktop shells like GNOME Shell / KDE Plasma may integrate their own agent.
 */
export function detectLinuxPolkitAgent() {
    if (process.platform !== "linux") return null;
    const polkitRe = /polkit|lxqt-policykit|hyprpolkit/i;
    try {
        for (const entry of fs.readdirSync("/proc")) {
            if (!/^\d+$/.test(entry)) continue;
            try {
                const comm = fs.readFileSync(`/proc/${entry}/comm`, "utf8").trim();
                if (polkitRe.test(comm)) return comm;
            } catch {
                // process exited or unreadable
            }
        }
    } catch {
        // /proc unavailable
    }
    return null;
}

/**
 * Collects a redacted, fast Linux environment snapshot for UI/CLI diagnostics.
 */
export async function getLinuxDiagnostics() {
    if (process.platform !== "linux") return null;
    const [firewall, elevator, nfqwsAlive] = await Promise.all([
        detectLinuxFirewallBackend(),
        detectLinuxElevator(),
        isNfqwsAlive()
    ]);
    const archInfo = getLinuxNfqwsArch(process.arch);
    let distro = "Linux";
    try {
        const osRelease = fs.readFileSync("/etc/os-release", "utf8");
        const m = osRelease.match(/^PRETTY_NAME="?([^"\r\n]+)"?/m);
        if (m && m[1]) distro = m[1].slice(0, 80);
    } catch {
        // ignore missing os-release
    }
    const desktop = String(process.env.XDG_CURRENT_DESKTOP || "").slice(0, 64) || null;
    const sessionType = String(process.env.XDG_SESSION_TYPE || "").slice(0, 32) || null;
    const polkitAgent = detectLinuxPolkitAgent();
    const isTilingWithoutAgent = Boolean(
        !polkitAgent &&
        desktop &&
        /hyprland|sway|i3|bspwm|awesome|river|niri|dwm/i.test(desktop)
    );
    return {
        distro,
        arch: process.arch,
        nfqwsArch: archInfo?.dir || null,
        sessionType,
        desktop,
        firewall,
        elevator,
        polkitAgent,
        polkitWarning: isTilingWithoutAgent,
        nfqwsAlive,
        isAppImage: Boolean(process.env.APPIMAGE)
    };
}

function isProcessCommAliveViaProc(targetName) {
    try {
        for (const entry of fs.readdirSync("/proc")) {
            if (!/^\d+$/.test(entry)) continue;
            try {
                const comm = fs.readFileSync(`/proc/${entry}/comm`, "utf8").trim();
                if (comm === targetName) return true;
            } catch {
                // process exited or unreadable
            }
        }
    } catch {
        // /proc unavailable
    }
    return false;
}

export function isNfqwsAlive() {
    return new Promise((resolve) => {
        if (process.platform !== "linux") return resolve(false);
        const proc = spawn("pgrep", ["-x", "nfqws2"], { stdio: "ignore", env: getCleanLinuxEnv() });
        proc.on("exit", (code) => resolve(code === 0));
        proc.on("error", () => resolve(isProcessCommAliveViaProc("nfqws2")));
    });
}

const MAX_LOG_TAIL_BYTES = 16 * 1024;

/**
 * Reads at most the trailing maxBytes of a log file without loading the entire file into RAM.
 */
export function readLogTail(filePath, maxBytes = MAX_LOG_TAIL_BYTES) {
    let fd;
    try {
        if (!fs.existsSync(filePath)) return "";
        const st = fs.statSync(filePath);
        if (!st.isFile() || st.size === 0) return "";
        const readLen = Math.min(st.size, Math.max(1, maxBytes));
        const startPos = Math.max(0, st.size - readLen);
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, startPos);
        return buf.subarray(0, bytesRead).toString("utf8").trim();
    } catch {
        return "";
    } finally {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function readLogs(errLog, outLog) {
    const parts = [];
    for (const file of [errLog, outLog]) {
        const txt = readLogTail(file);
        if (txt) parts.push(txt);
    }
    return parts.join(" | ");
}

async function waitForNfqwsAlive(timeoutMs, deadFile, errLog, outLog) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (fs.existsSync(deadFile)) {
            const codeText = fs.readFileSync(deadFile, "utf8").trim();
            const logs = readLogs(errLog, outLog);
            throw new Error(`nfqws2 завершился сразу (${codeText})${logs ? ": " + logs : ""}`);
        }
        if (await isNfqwsAlive()) {
            await new Promise((r) => setTimeout(r, 600));
            if (fs.existsSync(deadFile)) {
                const codeText = fs.readFileSync(deadFile, "utf8").trim();
                const logs = readLogs(errLog, outLog);
                throw new Error(`nfqws2 упал при запуске (${codeText})${logs ? ": " + logs : ""}`);
            }
            if (await isNfqwsAlive()) {
                return true;
            }
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

/**
 * Starts the Linux nfqws2 + nftables/iptables DPI desync engine via pkexec (or sudo/root).
 * Mirrors startZapretWatcher() on Windows with zero-password stop via runFile removal.
 */
export async function startLinuxNfqwsWatcher({
    binDir,
    workDir,
    domainsPath,
    strategyId,
    onLog
}) {
    const strategy = getZapretStrategy(strategyId);
    const nfqwsSpec = buildNfqws2Args(strategy.id);

    fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(workDir, 0o700); } catch {}

    const runFile = path.join(workDir, "nfqws.run");
    const deadFile = path.join(workDir, "nfqws.dead");
    const guardPidFile = path.join(workDir, "nfqws-guard.pid");
    const outLog = path.join(workDir, "nfqws.out.log");
    const errLog = path.join(workDir, "nfqws.err.log");
    const guardPath = path.join(workDir, "nfqws-guard.sh");

    for (const f of [deadFile, guardPidFile, outLog, errLog]) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    }
    fs.writeFileSync(runFile, String(Date.now()), { encoding: "utf8", mode: 0o644 });

    const script = buildLinuxGuardScript({
        strategyId: strategy.id,
        sourceBinDir: binDir,
        domainsPath,
        runFile,
        deadFile,
        guardPidFile,
        outLog,
        errLog,
        qnum: nfqwsSpec.qnum,
        fwmark: nfqwsSpec.fwmark
    });
    fs.writeFileSync(guardPath, script, { encoding: "utf8", mode: 0o700 });

    const elevator = await detectLinuxElevator({ forceRefresh: true });
    if (!elevator) {
        throw new Error("Не найден pkexec или sudo для настройки nftables/iptables");
    }
    const fwBackend = await detectLinuxFirewallBackend({ forceRefresh: true });
    if (!fwBackend) {
        throw new Error("Не найден nft (nftables) или iptables — установи пакет nftables");
    }

    onLog?.(`Запуск обхода голоса на Linux (${strategy.name}, nfqws2 + ${fwBackend})...`);

    const detachCmd = `if command -v setsid >/dev/null 2>&1; then setsid /bin/sh ${shQuote(guardPath)} </dev/null >/dev/null 2>&1 & else nohup /bin/sh ${shQuote(guardPath)} </dev/null >/dev/null 2>&1 & fi`;
    const launchCmd = elevator === "root"
        ? { cmd: "/bin/sh", args: ["-c", detachCmd] }
        : elevator === "pkexec"
            ? { cmd: "pkexec", args: ["/bin/sh", "-c", detachCmd] }
            : { cmd: "sudo", args: ["-n", "/bin/sh", "-c", detachCmd] };

    try {
        await new Promise((resolve, reject) => {
            let settled = false;
            const done = (fn, val) => {
                if (settled) return;
                settled = true;
                fn(val);
            };
            const proc = spawn(launchCmd.cmd, launchCmd.args, {
                stdio: ["ignore", "pipe", "pipe"],
                env: getCleanLinuxEnv()
            });
            let stderr = "";
            proc.stderr.on("data", (d) => (stderr += d.toString()));
            proc.once("error", (err) => done(reject, err));
            proc.once("exit", (code) => {
                if (code === 0) done(resolve);
                else {
                    const rawErr = stderr.trim();
                    const hint = elevator === "pkexec"
                        ? (code === 126
                            ? "Запрос прав pkexec отменён пользователем"
                            : "Не удалось получить права через pkexec — проверь, что запущен polkit-агент (на Hyprland/Sway/i3: polkit-gnome / polkit-kde-agent / lxpolkit)")
                        : elevator === "sudo"
                            ? "Требуется pkexec или passwordless sudo для запуска nfqws2"
                            : `Код завершения: ${code}`;
                    done(reject, new Error(rawErr ? `${rawErr} (${hint})` : hint));
                }
            });
        });

        const alive = await waitForNfqwsAlive(8000, deadFile, errLog, outLog);
        if (!alive) {
            const logs = readLogs(errLog, outLog);
            throw new Error(`nfqws2 не запустился${logs ? ": " + logs : " (проверь права pkexec/nftables и модуль ядра nfnetlink_queue)"}`);
        }
    } catch (err) {
        try { if (fs.existsSync(runFile)) fs.unlinkSync(runFile); } catch {}
        throw err;
    }

    return {
        mode: "zapret",
        engine: "nfqws2",
        firewall: fwBackend,
        strategyId: strategy.id,
        managesTcp: nfqwsSpec.managesTcp,
        async stop() {
            try {
                if (fs.existsSync(runFile)) fs.unlinkSync(runFile);
            } catch {
                // ignore
            }
            const deadline = Date.now() + 4500;
            while (Date.now() < deadline && ((await isNfqwsAlive()) || fs.existsSync(guardPidFile))) {
                await new Promise((r) => setTimeout(r, 150));
            }
            await new Promise((r) => setTimeout(r, 150));
        }
    };
}
