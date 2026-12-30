/**
 * Proven 2026 Flowseal winws2.exe DPI desync strategies for Russian ISPs.
 * All file arguments use relative ASCII paths resolved inside binDir (-WorkingDirectory).
 */
const LUA_INIT = [
    "--lua-init=@lua/blobs.lua",
    "--lua-init=@lua/zapret-lib.lua",
    "--lua-init=@lua/zapret-antidpi.lua"
];

export const ZAPRET_STRATEGIES = [
    {
        id: "flowseal_general",
        name: "Рекомендуемая: Flowseal General (Чат + Голос + Media)",
        managesTcp: true,
        buildArgs: () => [
            "--wf-tcp-out=80,443,2053,2083,2087,2096,8443",
            "--wf-udp-out=443,3478,19294-19344,50000-65535",
            ...LUA_INIT,
            "--filter-udp=443",
            "--hostlist=discord-domains.txt",
            "--payload=quic_initial",
            "--lua-desync=fake:blob=quic_google:repeats=6",
            "--new",
            "--filter-udp=3478,19294-19344,50000-65535",
            "--filter-l7=discord,stun",
            "--payload=discord_ip_discovery,stun",
            "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
            "--new",
            "--filter-tcp=2053,2083,2087,2096,8443",
            "--hostlist-domains=discord.media",
            "--payload=tls_client_hello",
            "--lua-desync=multisplit:pos=1:seqovl=681:seqovl_pattern=tls_google",
            "--new",
            "--filter-tcp=80,443",
            "--hostlist=discord-domains.txt",
            "--payload=tls_client_hello,http_req",
            "--lua-desync=multisplit:pos=1:seqovl=568:seqovl_pattern=tls_4pda"
        ]
    },
    {
        id: "flowseal_alt",
        name: "ALT (Ростелеком / Дом.ру / МТС — FakedSplit)",
        managesTcp: true,
        buildArgs: () => [
            "--wf-tcp-out=80,443,2053,2083,2087,2096,8443",
            "--wf-udp-out=443,3478,19294-19344,50000-65535",
            ...LUA_INIT,
            "--filter-udp=443",
            "--hostlist=discord-domains.txt",
            "--payload=quic_initial",
            "--lua-desync=fake:blob=quic_google2:repeats=4",
            "--lua-desync=fake:blob=quic_google3:repeats=1",
            "--lua-desync=send:repeats=1:dir=out",
            "--new",
            "--filter-udp=3478,19294-19344,50000-65535",
            "--filter-l7=discord,stun",
            "--payload=discord_ip_discovery,stun",
            "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
            "--lua-desync=fake:blob=quic_google2:repeats=3",
            "--new",
            "--filter-tcp=2053,2083,2087,2096,8443",
            "--hostlist-domains=discord.media",
            "--payload=tls_client_hello",
            "--lua-desync=fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_ts=-600000:ip_id=zero:repeats=5",
            "--lua-desync=fakedsplit:pos=1,sld+1,midsld+1:tcp_ts=-600000:nofake4:ip_id=zero:repeats=5",
            "--new",
            "--filter-tcp=80,443",
            "--hostlist=discord-domains.txt",
            "--payload=tls_client_hello",
            "--lua-desync=fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_ts=-600000:ip_id=zero:repeats=6",
            "--lua-desync=fakedsplit:pos=1,sld+1,midsld+1:tcp_ts=-600000:nofake4:ip_id=zero:repeats=6"
        ]
    },
    {
        id: "flowseal_fake_tls",
        name: "FAKE TLS AUTO (Билайн / МГТС / жёсткий ТСПУ)",
        managesTcp: true,
        buildArgs: () => [
            "--wf-tcp-out=80,443,2053,2083,2087,2096,8443",
            "--wf-udp-out=443,3478,19294-19344,50000-65535",
            "--blob=zero4:0x00000000",
            ...LUA_INIT,
            "--filter-udp=443",
            "--hostlist=discord-domains.txt",
            "--payload=quic_initial",
            "--lua-desync=fake:blob=quic_google2:repeats=2",
            "--lua-desync=fake:blob=quic_google3:repeats=1",
            "--new",
            "--filter-udp=3478,19294-19344,50000-65535",
            "--filter-l7=discord,stun",
            "--payload=discord_ip_discovery,stun",
            "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
            "--lua-desync=fake:blob=quic_google2:repeats=3",
            "--new",
            "--filter-tcp=2053,2083,2087,2096,8443",
            "--hostlist-domains=discord.media",
            "--payload=tls_client_hello",
            "--lua-desync=fake:blob=zero4:tcp_seq=-10000:tcp_ack=-66000:repeats=11",
            "--lua-desync=fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_seq=-10000:tcp_ack=-66000:repeats=11",
            "--lua-desync=multidisorder:pos=1,midsld",
            "--new",
            "--filter-tcp=80,443",
            "--hostlist=discord-domains.txt",
            "--payload=tls_client_hello",
            "--lua-desync=fake:blob=zero4:tcp_seq=-10000:tcp_ack=-66000:repeats=11",
            "--lua-desync=fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_seq=-10000:tcp_ack=-66000:repeats=11",
            "--lua-desync=multidisorder:pos=1,midsld"
        ]
    },
    {
        id: "flowseal_udp_only",
        name: "Только голос UDP + TLS-Split прокси (лёгкий)",
        managesTcp: false,
        buildArgs: () => [
            "--wf-udp-out=443,3478,19294-19344,50000-65535",
            ...LUA_INIT,
            "--filter-udp=443",
            "--hostlist=discord-domains.txt",
            "--payload=quic_initial",
            "--lua-desync=fake:blob=quic_google:repeats=6",
            "--new",
            "--filter-udp=3478,19294-19344,50000-65535",
            "--filter-l7=discord,stun",
            "--payload=discord_ip_discovery,stun",
            "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6",
            "--new",
            "--filter-udp=50000-65535",
            "--out-range=-n4",
            "--payload=unknown",
            "--lua-desync=fake:blob=ACTIVE_DISCORD:repeats=6:payload=all"
        ]
    }
];

export function getZapretStrategy(id) {
    return ZAPRET_STRATEGIES.find((s) => s.id === id) || ZAPRET_STRATEGIES[0];
}

const WINDIVERT_ONLY_PREFIXES = [
    "--wf-tcp-out=",
    "--wf-udp-out=",
    "--wf-tcp-in=",
    "--wf-udp-in=",
    "--wf-raw=",
    "--wf-raw-part=",
    "--wf-raw-filter=",
    "--wf-save=",
    "--wf-iface=",
    "--wf-l3=",
    "--wf-filter-lan",
    "--wf-tcp-empty"
];

/**
 * Extracts TCP and UDP port specs from a strategy's WinDivert filter args
 * so Linux nftables/iptables rules always mirror the exact strategy ports.
 */
export function extractStrategyPorts(id) {
    const strategy = getZapretStrategy(id);
    const args = strategy.buildArgs();
    let tcpPorts = "";
    let udpPorts = "";
    for (const arg of args) {
        if (arg.startsWith("--wf-tcp-out=")) tcpPorts = arg.slice("--wf-tcp-out=".length);
        else if (arg.startsWith("--wf-udp-out=")) udpPorts = arg.slice("--wf-udp-out=".length);
    }
    return { tcpPorts, udpPorts, managesTcp: Boolean(strategy.managesTcp && tcpPorts) };
}

/**
 * Translates a Flowseal zapret2 strategy into Linux nfqws2 CLI arguments
 * (replacing WinDivert port filters with --qnum and --fwmark).
 */
export function buildNfqws2Args(id, options = {}) {
    const strategy = getZapretStrategy(id);
    const qnumRaw = Number(options.qnum ?? 200);
    const qnum = Number.isInteger(qnumRaw) && qnumRaw >= 1 && qnumRaw <= 65535 ? qnumRaw : 200;
    const fwmarkRaw = String(options.fwmark ?? "0x40000000").trim();
    const fwmark = /^(?:0x[0-9a-fA-F]+|\d+)$/.test(fwmarkRaw) ? fwmarkRaw : "0x40000000";

    const rawArgs = strategy.buildArgs();
    const { tcpPorts, udpPorts, managesTcp } = extractStrategyPorts(strategy.id);
    const filtered = rawArgs.filter((arg) => !WINDIVERT_ONLY_PREFIXES.some((prefix) => arg.startsWith(prefix)));

    return {
        strategyId: strategy.id,
        qnum,
        fwmark,
        tcpPorts,
        udpPorts,
        managesTcp,
        args: [`--qnum=${qnum}`, `--fwmark=${fwmark}`, ...filtered]
    };
}
