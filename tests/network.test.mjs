import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startAppServer } from "../src/launcher/app.mjs";
import { clearDohCache, getDohProvider, isDiscordHost, resolveHost, setDohProvider } from "../src/network/doh-resolver.mjs";
import { isPrivateOrReservedIp } from "../src/network/ip-guard.mjs";
import {
    buildIptablesSpec,
    buildLinuxGuardScript,
    buildNftablesRuleset,
    clearLinuxDetectionCache,
    detectLinuxPolkitAgent,
    getCleanLinuxEnv,
    getLinuxNfqwsArch,
    parsePywalAccentColor,
    portsToIptablesMultiport,
    portsToNftSet,
    readLogTail,
    shQuote
} from "../src/network/linux-nfqws.mjs";
import { probeDiscordConnectivity } from "../src/network/prober.mjs";
import {
    findSniSplitOffset,
    splitTlsClientHelloMulti,
    splitTlsClientHelloRecord,
    startTlsSplitProxy
} from "../src/network/tls-split-proxy.mjs";
import { buildNfqws2Args, extractStrategyPorts, ZAPRET_STRATEGIES } from "../src/network/zapret-strategies.mjs";

function sendRawConnect(port, target) {
    return new Promise((resolve, reject) => {
        const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
            sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
        });
        let data = "";
        sock.on("data", (chunk) => {
            data += chunk.toString("utf8");
            if (data.includes("\r\n\r\n")) {
                sock.destroy();
                resolve(data.split("\r\n")[0]);
            }
        });
        sock.on("end", () => resolve(data.split("\r\n")[0]));
        sock.on("error", reject);
    });
}

function sendHttpRequest(port, path, method, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode));
        });
        req.on("error", reject);
        req.end();
    });
}

function buildSyntheticClientHello(hostname) {
    const nameBytes = Buffer.from(hostname, "ascii");
    const serverNameEntry = Buffer.concat([
        Buffer.from([0x00]), // host_name type
        Buffer.from([(nameBytes.length >> 8) & 0xff, nameBytes.length & 0xff]),
        nameBytes
    ]);
    const sniList = Buffer.concat([
        Buffer.from([(serverNameEntry.length >> 8) & 0xff, serverNameEntry.length & 0xff]),
        serverNameEntry
    ]);
    const sniExtension = Buffer.concat([
        Buffer.from([0x00, 0x00]), // SNI extension type
        Buffer.from([(sniList.length >> 8) & 0xff, sniList.length & 0xff]),
        sniList
    ]);
    const extensionsBlock = Buffer.concat([
        Buffer.from([(sniExtension.length >> 8) & 0xff, sniExtension.length & 0xff]),
        sniExtension
    ]);

    const body = Buffer.concat([
        Buffer.from([0x03, 0x03]), // TLS 1.2 legacy version
        Buffer.alloc(32, 0xaa), // random
        Buffer.from([0x00]), // session id len = 0
        Buffer.from([0x00, 0x02, 0x13, 0x01]), // cipher suites
        Buffer.from([0x01, 0x00]), // compression methods
        extensionsBlock
    ]);
    const handshake = Buffer.concat([
        Buffer.from([0x01, 0x00, (body.length >> 8) & 0xff, body.length & 0xff]),
        body
    ]);
    return Buffer.concat([
        Buffer.from([0x16, 0x03, 0x01, (handshake.length >> 8) & 0xff, handshake.length & 0xff]),
        handshake
    ]);
}

async function runTests() {
    // 1. Domain matching
    assert.equal(isDiscordHost("discord.com"), true);
    assert.equal(isDiscordHost("gateway.discord.gg"), true);
    assert.equal(isDiscordHost("us-east1.discord.media"), true);
    assert.equal(isDiscordHost("example.com"), false);
    console.log("[PASS] Domain matching");

    // 2. TLS ClientHello SNI offset and lossless record split
    const record = buildSyntheticClientHello("gateway.discord.gg");
    const origPayload = record.subarray(5);
    const splitOffset = findSniSplitOffset(origPayload);
    assert.ok(splitOffset > 40 && splitOffset < origPayload.length, `Unexpected split offset: ${splitOffset}`);

    const split = splitTlsClientHelloRecord(record);
    assert.ok(split, "Expected ClientHello to split");
    assert.equal(split.part1[0], 0x16);
    assert.equal(split.part2[0], 0x16);
    const reassembled = Buffer.concat([split.part1.subarray(5), split.part2.subarray(5)]);
    assert.deepEqual(reassembled, origPayload, "Reassembled handshake payload must match original");

    const withRest = Buffer.concat([record, Buffer.from("TAIL")]);
    const multi = splitTlsClientHelloMulti(withRest, 32);
    assert.ok(multi && multi.parts.length >= 2, "Expected ClientHello to split into multiple records");
    for (const part of multi.parts) {
        assert.equal(part[0], 0x16);
        assert.equal(part.readUInt16BE(3), part.length - 5);
    }
    const multiReassembled = Buffer.concat(multi.parts.map((p) => p.subarray(5)));
    assert.deepEqual(multiReassembled, origPayload, "Multi-record reassembled payload must match original");
    assert.deepEqual(multi.rest, Buffer.from("TAIL"));
    console.log("[PASS] TLS ClientHello SNI & multi-record splits are lossless and RFC-compliant");

    // 3. IP-based DoH resolution
    const doh = await resolveHost("discord.com");
    assert.ok(doh.ip && doh.ip.includes("."), `Invalid IP returned: ${JSON.stringify(doh)}`);
    console.log(`[PASS] DoH resolution for discord.com -> ${doh.ip} (${doh.source})`);

    // 4. Live TLS-Split proxy + Discord connectivity probe + toggle check
    const proxy = await startTlsSplitProxy({ splitAllHttps: false });
    try {
        assert.equal(proxy.isTlsSplitEnabled(), true);
        proxy.setTlsSplitEnabled(false);
        assert.equal(proxy.isTlsSplitEnabled(), false);
        proxy.setTlsSplitEnabled(true);
        assert.equal(proxy.getTlsSplitMode(), "sni_record");
        proxy.setTlsSplitMode("multi_record");
        assert.equal(proxy.getTlsSplitMode(), "multi_record");
        proxy.setTlsSplitMode("sni_record");
        const probe = await probeDiscordConnectivity({ proxyPort: proxy.port });
        assert.equal(probe.allOk, true, `Probe failed: ${JSON.stringify(probe)}`);
        const gw = probe.results.find((r) => r.id === "gateway");
        assert.equal(gw.statusCode, 101, `Expected WebSocket 101 Switching Protocols, got ${gw.statusCode}`);
        console.log("[PASS] Live TLS-Split proxy connected to API (200), Gateway (101 WS), CDN (200)");
    } finally {
        await proxy.close();
    }

    // 4b. Zapret strategy argument hygiene (no spaces or non-ASCII paths, full Discord UDP range)
    for (const s of ZAPRET_STRATEGIES) {
        const args = s.buildArgs();
        assert.ok(args.some((a) => a.includes("50000-65535")), `${s.id} must cover 50000-65535`);
        assert.ok(args.some((a) => a.includes("3478")), `${s.id} must cover STUN port 3478`);
        for (const a of args) {
            assert.equal(/[^\x20-\x7e]/.test(a), false, `Non-ASCII arg in ${s.id}: ${a}`);
            assert.equal(/\s/.test(a), false, `Whitespace in arg in ${s.id}: ${a}`);
        }
    }
    console.log("[PASS] Zapret strategies cover UDP 50000-65535 with safe ASCII args");

    // 4c. Linux nfqws2 strategy translation, nftables/iptables rules, and guard script safety
    assert.match(getLinuxNfqwsArch("x64")?.sha256 || "", /^[0-9a-f]{64}$/);
    assert.match(getLinuxNfqwsArch("arm64")?.sha256 || "", /^[0-9a-f]{64}$/);
    assert.equal(getLinuxNfqwsArch("unknown_arch"), null);

    for (const s of ZAPRET_STRATEGIES) {
        const spec = buildNfqws2Args(s.id, { qnum: 200, fwmark: "0x40000000" });
        assert.equal(spec.args[0], "--qnum=200");
        assert.equal(spec.args[1], "--fwmark=0x40000000");
        assert.equal(spec.args.some((a) => a.startsWith("--wf-")), false, `${s.id} nfqws2 args must strip WinDivert --wf-* flags`);
        assert.ok(spec.args.some((a) => a.includes("50000-65535")), `${s.id} nfqws2 args must cover 50000-65535`);
        assert.ok(spec.args.some((a) => a.includes("3478")), `${s.id} nfqws2 args must cover STUN 3478`);
        for (const a of spec.args) {
            assert.equal(/[^\x20-\x7e]/.test(a), false, `Non-ASCII nfqws2 arg in ${s.id}: ${a}`);
            assert.equal(/\s/.test(a), false, `Whitespace in nfqws2 arg in ${s.id}: ${a}`);
        }
        const nft = buildNftablesRuleset({
            tcpPorts: spec.tcpPorts,
            udpPorts: spec.udpPorts,
            qnum: spec.qnum,
            fwmark: spec.fwmark
        });
        assert.match(nft, /table inet woulddiscord/);
        assert.match(nft, /chain predefrag/);
        assert.match(nft, /type filter hook output priority -401; policy accept;/);
        assert.match(nft, /meta mark and 0x40000000 != 0 notrack/);
        assert.match(nft, /type filter hook postrouting priority srcnat \+ 1; policy accept;/);
        assert.match(nft, /meta mark and 0x40000000 != 0 return/);
        assert.match(nft, /oifname "lo" return/);
        assert.match(nft, /iifname "lo" return/);
        assert.match(nft, /queue num 200 bypass/);
        assert.match(nft, /udp sport \{/);
        if (s.managesTcp) {
            assert.match(nft, /tcp dport \{/);
            assert.match(nft, /tcp sport \{/);
            assert.match(nft, /syn \| ack/);
            assert.match(nft, /fin \| rst/);
        } else {
            assert.doesNotMatch(nft, /tcp dport \{/);
            assert.doesNotMatch(nft, /tcp sport \{/);
        }
        const ipt = buildIptablesSpec({ tcpPorts: spec.tcpPorts, udpPorts: spec.udpPorts });
        assert.ok(ipt.udpMultiport.includes("19294:19344"), "iptables multiport must convert '-' ranges to ':'");
        assert.ok(ipt.udpMultiport.includes("50000:65535"));
    }

    const udpOnlyPorts = extractStrategyPorts("flowseal_udp_only");
    assert.equal(udpOnlyPorts.managesTcp, false);
    assert.equal(udpOnlyPorts.tcpPorts, "");

    assert.equal(portsToNftSet("80,443,19294-19344"), "80, 443, 19294-19344");
    assert.equal(portsToIptablesMultiport("443,19294-19344"), "443,19294:19344");
    assert.throws(() => portsToNftSet("443; rm -rf /"));
    assert.throws(() => portsToNftSet("99999"));
    assert.throws(() => portsToNftSet("500-100"));
    assert.throws(() => buildNftablesRuleset({ tcpPorts: "", udpPorts: "" }));
    assert.throws(() => buildNftablesRuleset({ tcpPorts: "443", tableName: "bad;name" }));

    const trickyPath = "/home/Ярослав/My App's $(id) `x`/bin";
    assert.equal(shQuote(trickyPath), "'/home/Ярослав/My App'\\''s $(id) `x`/bin'");
    const guard = buildLinuxGuardScript({
        strategyId: "flowseal_general",
        sourceBinDir: trickyPath,
        domainsPath: "/home/Ярослав/My App/discord-domains.txt",
        runFile: "/home/Ярослав/nfqws.run",
        deadFile: "/home/Ярослав/nfqws.dead",
        guardPidFile: "/home/Ярослав/nfqws-guard.pid",
        outLog: "/home/Ярослав/nfqws.out.log",
        errLog: "/home/Ярослав/nfqws.err.log"
    });
    assert.equal(guard.startsWith("#!/bin/sh\n"), true);
    assert.equal(guard.includes("\r"), false, "Linux guard script must use LF line endings only");
    assert.match(guard, /trap '' HUP/);
    assert.match(guard, /trap cleanup EXIT INT TERM/);
    assert.match(guard, /OLD_GUARD_PID=/);
    assert.match(guard, /CUR_PID=/);
    assert.ok(guard.includes('for PDIR in /proc/[0-9]*; do'), "guard must fall back to /proc when pkill is missing");
    assert.match(guard, /modprobe nfnetlink_queue/);
    assert.match(guard, /for BASE_RUN in \/run \/tmp \/var\/tmp;/);
    assert.match(guard, /chmod 0755 "\$CAND_WORK"/);
    assert.match(guard, /GUARD_ERR:discord-domains\.txt missing/);
    assert.match(guard, /chmod 0644 "\$WORK\/discord-domains\.txt"/);
    assert.match(guard, /GUARD_PID_FILE=/);
    assert.match(guard, /IPT_RAW_CHAIN=/);
    assert.match(guard, /-j NOTRACK/);
    assert.match(guard, /EXEDIR="\$WORK"/);
    assert.match(guard, /nft -f - <<'WD_NFT_EOF'/);
    assert.match(guard, /apply_ipt_family iptables 0/);
    assert.ok(guard.includes(`SRC_BIN_DIR=${shQuote(trickyPath)}`));
    const cleanEnv = getCleanLinuxEnv({
        PATH: "/usr/bin:/bin",
        APPIMAGE: "/home/user/Would.AppImage",
        LD_LIBRARY_PATH: "/tmp/.mount_Would/usr/lib",
        LD_PRELOAD: "/tmp/.mount_Would/lib.so",
        PYTHONHOME: "/tmp/.mount_Would"
    });
    assert.ok(cleanEnv.PATH.includes("/usr/sbin"), "Linux env PATH must include /usr/sbin for Debian nft/iptables");
    assert.equal(cleanEnv.LD_LIBRARY_PATH, undefined, "AppImage LD_LIBRARY_PATH must be stripped for system binaries");
    assert.equal(cleanEnv.LD_PRELOAD, undefined, "AppImage LD_PRELOAD must be stripped for system binaries");
    assert.equal(cleanEnv.PYTHONHOME, undefined, "AppImage PYTHONHOME must be stripped for system binaries");
    clearLinuxDetectionCache();
    if (process.platform !== "linux") {
        assert.equal(detectLinuxPolkitAgent(), null);
    }
    const tailTmp = path.join(os.tmpdir(), `wd-tail-test-${process.pid}.log`);
    try {
        fs.writeFileSync(tailTmp, "A".repeat(100_000) + "TAIL_MARKER_END", "utf8");
        const tail = readLogTail(tailTmp, 64);
        assert.equal(tail.length, 64);
        assert.equal(tail.endsWith("TAIL_MARKER_END"), true);
        assert.equal(readLogTail(tailTmp + ".missing"), "");
    } finally {
        try { fs.unlinkSync(tailTmp); } catch {}
    }
    assert.equal(parsePywalAccentColor(JSON.stringify({ special: { accent: "#CBA6F7" }, colors: { color4: "#89b4fa" } })), "#cba6f7");
    assert.equal(parsePywalAccentColor(JSON.stringify({ colors: { color4: "#88c0d0" } })), "#88c0d0");
    assert.equal(parsePywalAccentColor(JSON.stringify({ special: { accent: "red; background:url(x)" }, colors: { color1: "#ff6fa5" } })), "#ff6fa5");
    assert.equal(parsePywalAccentColor("not-json"), null);
    assert.equal(parsePywalAccentColor("[]"), null);
    assert.equal(parsePywalAccentColor(" ".repeat(70_000)), null);
    console.log("[PASS] Linux nfqws2 args, nftables/iptables rules, SHA-256 map, tail reader, Pywal parser & guard script safety passed");

    // 5. Desktop App HTTP server + API endpoints
    const app = await startAppServer({ noUi: true });
    try {
        const htmlRes = await fetch(`${app.appUrl}/`);
        assert.equal(htmlRes.status, 200);
        const stateRes = await fetch(`${app.appUrl}/api/state`);
        assert.equal(stateRes.status, 200);
        const stateJson = await stateRes.json();
        assert.ok(typeof stateJson.version === "string" && /^\d+\.\d+\.\d+/.test(stateJson.version), "API state must expose semver version");
        assert.equal(typeof stateJson.platform, "string");
        assert.ok(stateJson.engineName === "nfqws2" || stateJson.engineName === "winws2");
        assert.equal(typeof stateJson.rustProxyReady, "boolean");
        assert.ok(Array.isArray(stateJson.strategies) && stateJson.strategies.length >= 3);

        const diagRes = await fetch(`${app.appUrl}/api/diagnostics`);
        assert.equal(diagRes.status, 200);
        const diagJson = await diagRes.json();
        assert.equal(diagJson.app, "Would Discord");
        assert.equal(diagJson.version, stateJson.version);
        assert.equal(diagJson.engine, stateJson.engineName);
        assert.equal(typeof diagJson.rustProxyReady, "boolean");
        assert.equal("token" in diagJson, false);
        assert.equal("ghToken" in diagJson, false);

        const pywalRes = await fetch(`${app.appUrl}/api/linux/pywal`);
        assert.equal(pywalRes.status, 200);
        const pywalJson = await pywalRes.json();
        assert.equal(typeof pywalJson.ok, "boolean");

        const probeRes = await fetch(`${app.appUrl}/api/probe`, { method: "POST" });
        assert.equal(probeRes.status, 200);
        const probeJson = await probeRes.json();
        assert.ok(probeJson.direct || probeJson.viaTlsSplit);

        // 5b. Launcher HTTP CSRF / DNS rebinding / payload DoS protections
        const csrfOriginRes = await fetch(`${app.appUrl}/api/settings`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: "https://evil.example" },
            body: JSON.stringify({ proxyMode: "auto" })
        });
        assert.equal(csrfOriginRes.status, 403);

        const csrfFetchSiteRes = await fetch(`${app.appUrl}/api/settings`, {
            method: "POST",
            headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
            body: JSON.stringify({ proxyMode: "auto" })
        });
        assert.equal(csrfFetchSiteRes.status, 403);

        const appPort = Number(new URL(app.appUrl).port);
        const rebindStatus = await sendHttpRequest(appPort, "/api/state", "GET", { Host: "evil.example:9999" });
        assert.equal(rebindStatus, 403);

        const badRefererStatus = await sendHttpRequest(appPort, "/api/state", "GET", { Referer: "https://evil.example/page" });
        assert.equal(badRefererStatus, 403);

        const badUrlStatus = await sendHttpRequest(appPort, "http://[invalid", "GET");
        assert.ok(badUrlStatus === 400 || badUrlStatus === 403, `Expected 400/403 on malformed URL, got ${badUrlStatus}`);

        // Oversized JSON body must fail cleanly without crashing the server
        let bigBodyRejected = false;
        try {
            const bigRes = await fetch(`${app.appUrl}/api/settings`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ pad: "x".repeat(70 * 1024) })
            });
            bigBodyRejected = bigRes.status >= 400;
        } catch {
            bigBodyRejected = true; // req.destroy() closes socket cleanly
        }
        assert.equal(bigBodyRejected, true);

        // 5c. Settings round-trip preserves "mode" (and restores original mode)
        const prevMode = stateJson.settings.mode || "auto";
        const targetMode = prevMode === "builtin_tls" ? "auto" : "builtin_tls";
        try {
            const setRes = await fetch(`${app.appUrl}/api/settings`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ mode: targetMode })
            });
            assert.equal(setRes.status, 200);
            const setJson = await setRes.json();
            assert.equal(setJson.settings.mode, targetMode);

            // Invalid enum values must be ignored
            const badSetRes = await fetch(`${app.appUrl}/api/settings`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ mode: "invalid_mode", dohProvider: "evil_dns" })
            });
            assert.equal(badSetRes.status, 200);
            const badSetJson = await badSetRes.json();
            assert.equal(badSetJson.settings.mode, targetMode);
            assert.notEqual(badSetJson.settings.dohProvider, "evil_dns");
        } finally {
            await fetch(`${app.appUrl}/api/settings`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ mode: prevMode })
            });
        }

        console.log("[PASS] Launcher UI server, API routes & CSRF/DNS-rebinding guards responded cleanly");
    } finally {
        await app.close();
    }

    // 6. IP guard & CONNECT proxy SSRF protections
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("10.12.34.56"), true);
    assert.equal(isPrivateOrReservedIp("172.16.0.1"), true);
    assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:7f00:1"), true);
    assert.equal(isPrivateOrReservedIp("::7f00:1"), true);
    assert.equal(isPrivateOrReservedIp("64:ff9b::7f00:1"), true);
    assert.equal(isPrivateOrReservedIp("64:ff9b::a9fe:a9fe"), true);
    assert.equal(isPrivateOrReservedIp("2002:7f00:0001::"), true);
    assert.equal(isPrivateOrReservedIp("2002:c0a8:0101::"), true);
    assert.equal(isPrivateOrReservedIp("64:ff9b::101:101"), false);
    assert.equal(isPrivateOrReservedIp("64:ff9b:1::1"), true);
    assert.equal(isPrivateOrReservedIp("2001:0000:4136:e378:8000:63bf:3fff:fdd2"), true);
    assert.equal(isPrivateOrReservedIp("100::1"), true);
    assert.equal(isPrivateOrReservedIp("fe80::1"), true);
    assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
    assert.equal(isPrivateOrReservedIp("162.159.136.232"), false);

    const secProxy = await startTlsSplitProxy({ splitAllHttps: false });
    try {
        const s1 = await sendRawConnect(secProxy.port, "127.0.0.1:80");
        assert.match(s1, /^HTTP\/1\.1 403 Forbidden/);
        const s2 = await sendRawConnect(secProxy.port, "169.254.169.254:80");
        assert.match(s2, /^HTTP\/1\.1 403 Forbidden/);
        const s3 = await sendRawConnect(secProxy.port, "[::1]:443");
        assert.match(s3, /^HTTP\/1\.1 403 Forbidden/);
        const s4 = await sendRawConnect(secProxy.port, "localhost:8080");
        assert.match(s4, /^HTTP\/1\.1 403 Forbidden/);
        const s5 = await sendRawConnect(secProxy.port, "discord.com:99999");
        assert.match(s5, /^HTTP\/1\.1 400 Bad Request/);
        const s6 = await sendRawConnect(secProxy.port, "0.0.0.0:443");
        assert.match(s6, /^HTTP\/1\.1 403 Forbidden/);
        const s7 = await sendRawConnect(secProxy.port, "[::ffff:127.0.0.1]:443");
        assert.match(s7, /^HTTP\/1\.1 403 Forbidden/);
        // Stress test: 25 concurrent blocked CONNECT requests must all fail cleanly with 403/400
        const burst = await Promise.all(
            Array.from({ length: 25 }, (_, i) => sendRawConnect(secProxy.port, i % 2 === 0 ? "127.0.0.1:443" : "64:ff9b::7f00:1"))
        );
        assert.ok(burst.every((status) => /^HTTP\/1\.1 (400|403)/.test(status)), "All burst SSRF probes must be rejected");
        assert.equal(splitTlsClientHelloRecord(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x02, 0x01])), null);

        // Configurable DoH provider switch & cache reset
        assert.equal(setDohProvider("quad9"), "quad9");
        assert.equal(getDohProvider(), "quad9");
        assert.equal(setDohProvider("invalid_value"), "cloudflare");
        assert.equal(setDohProvider("cloudflare"), "cloudflare");
        await resolveHost("discord.com");
        assert.ok(clearDohCache() >= 1, "clearDohCache must evict cached entries");
        assert.equal(clearDohCache(), 0, "second clearDohCache must report 0");

        // Early client reset mid-CONNECT must not crash proxy
        await new Promise((resolve) => {
            const abortSock = net.createConnection({ host: "127.0.0.1", port: secProxy.port }, () => {
                abortSock.write("CONNECT discord.com:443 HTTP/1.1\r\nHost: discord.com:443\r\n\r\n");
                abortSock.resetAndDestroy();
                setTimeout(resolve, 60);
            });
            abortSock.on("error", () => resolve());
        });
        assert.match(await sendRawConnect(secProxy.port, "127.0.0.1:443"), /^HTTP\/1\.1 403 Forbidden/);

        // Poisoned private IP answer from DoH must be ignored
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => ({
            ok: true,
            text: async () => JSON.stringify({ Answer: [{ type: 1, data: "127.0.0.1", TTL: 60 }, { type: 1, data: "162.159.136.232", TTL: 60 }] })
        });
        try {
            clearDohCache();
            const safeAns = await resolveHost("discord.example.test");
            assert.equal(safeAns.ip, "162.159.136.232", "DoH resolver must skip poisoned loopback answer");
            clearDohCache();
        } finally {
            globalThis.fetch = origFetch;
        }
        console.log("[PASS] IP guard, DoH provider switch, cache reset, poison skip, early reset & burst stress passed");
    } finally {
        await secProxy.close();
    }
}

runTests().catch((err) => {
    console.error("[FAIL]", err);
    process.exit(1);
});
