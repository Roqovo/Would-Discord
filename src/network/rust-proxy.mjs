import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { APP_DATA_DIR } from "../launcher/bootstrap.mjs";
import { resolveHost } from "./doh-resolver.mjs";
import { isPrivateOrReservedIp } from "./ip-guard.mjs";
import { getCleanLinuxEnv } from "./linux-nfqws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");

function resolveDomainsFileForNative(explicitPath) {
    if (explicitPath && !String(explicitPath).includes(".asar") && fs.existsSync(explicitPath)) {
        return explicitPath;
    }
    const bundled = path.join(ROOT, "src", "network", "discord-domains.txt");
    if (!fs.existsSync(bundled)) return null;
    if (!bundled.includes(".asar")) return bundled;
    // Native OS binaries cannot read inside Electron's app.asar archive.
    try {
        const content = fs.readFileSync(bundled, "utf8");
        fs.mkdirSync(APP_DATA_DIR, { recursive: true });
        const synced = path.join(APP_DATA_DIR, "discord-domains.txt");
        if (!fs.existsSync(synced) || fs.readFileSync(synced, "utf8") !== content) {
            fs.writeFileSync(synced, content, "utf8");
        }
        return synced;
    } catch {
        return null;
    }
}

function getCandidateBinaryPaths() {
    const exeName = process.platform === "win32" ? "would-net.exe" : "would-net";
    const candidates = [];
    if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, "bin", exeName));
        candidates.push(path.join(process.resourcesPath, exeName));
    }
    candidates.push(path.join(ROOT, "target", "release", exeName));
    candidates.push(path.join(ROOT, "bin", exeName));
    return candidates;
}

/**
 * Returns the path to a compiled `would-net` Rust binary if present on disk.
 * @returns {string | null}
 */
export function findRustProxyBinary() {
    for (const candidate of getCandidateBinaryPaths()) {
        try {
            if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
            if (process.platform !== "win32") {
                fs.accessSync(candidate, fs.constants.X_OK);
            }
            return candidate;
        } catch {
            // ignore inaccessible or non-executable path
        }
    }
    return null;
}

/**
 * Starts the native Rust `would-net` HTTP CONNECT proxy if available.
 * Returns `null` when no compiled binary is present or startup fails so callers
 * can transparently fall back to the JS `startTlsSplitProxy`.
 */
export async function startRustProxyIfAvailable(options = {}) {
    const binPath = findRustProxyBinary();
    if (!binPath) return null;

    const listenHost = options.host || "127.0.0.1";
    const listenPort = options.port ?? 0;
    const splitAllHttps = Boolean(options.splitAllHttps);
    let tlsSplitEnabled = options.tlsSplitEnabled ?? true;
    let tlsSplitMode = options.tlsSplitMode === "multi_record" ? "multi_record" : "sni_record";
    const effectiveMode = () => (tlsSplitEnabled ? tlsSplitMode : "off");

    const domainsFile = resolveDomainsFileForNative(options.domainsFile);
    const args = [
        "--listen", `${listenHost}:${listenPort}`,
        "--split-mode", effectiveMode(),
        "--external-dns"
    ];
    if (splitAllHttps) args.push("--split-all-https");
    if (domainsFile) args.push("--domains-file", domainsFile);

    let child;
    try {
        child = spawn(binPath, args, {
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
            env: process.platform === "linux" ? getCleanLinuxEnv() : process.env
        });
    } catch {
        return null;
    }

    const writeStdin = (line) => {
        if (child.killed || child.exitCode !== null || !child.stdin?.writable) return;
        try {
            child.stdin.write(line);
        } catch {
            // ignore broken pipe
        }
    };

    const handleResolveRpc = async (id, host) => {
        let outIp = "-";
        try {
            const res = await resolveHost(host);
            const candidate = String(res?.ip || "").trim();
            if (candidate && net.isIP(candidate) && !isPrivateOrReservedIp(candidate)) {
                outIp = candidate;
            }
        } catch {
            outIp = "-";
        }
        writeStdin(`resolved ${id} ${outIp}\n`);
    };

    const rl = readline.createInterface({ input: child.stdout });
    child.once("exit", () => {
        try { rl.close(); } catch {}
    });

    const ready = await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(val);
        };
        const timer = setTimeout(() => {
            try { child.kill(); } catch {}
            finish(null);
        }, 3000);

        rl.on("line", (line) => {
            let msg;
            try {
                msg = JSON.parse(line);
            } catch {
                return;
            }
            if (!msg || typeof msg !== "object") return;
            if (msg.event === "ready" && Number.isInteger(msg.port) && msg.port > 0) {
                finish(msg.externalDns === true ? msg : null);
                return;
            }
            if (msg.event === "resolve" && Number.isSafeInteger(msg.id) && msg.id > 0 && typeof msg.host === "string") {
                handleResolveRpc(msg.id, msg.host).catch(() => {});
            }
        });
        child.once("error", () => finish(null));
        child.once("exit", () => finish(null));
    });

    if (!ready) {
        try { rl.close(); } catch {}
        try { child.kill(); } catch {}
        return null;
    }

    const sendMode = () => {
        writeStdin(`mode ${effectiveMode()}\n`);
    };

    return {
        host: ready.host || listenHost,
        port: ready.port,
        engine: "rust-would-net",
        setTlsSplitEnabled(enabled) {
            tlsSplitEnabled = Boolean(enabled);
            sendMode();
        },
        isTlsSplitEnabled() {
            return tlsSplitEnabled;
        },
        setTlsSplitMode(mode) {
            tlsSplitMode = mode === "multi_record" ? "multi_record" : "sni_record";
            sendMode();
        },
        getTlsSplitMode() {
            return tlsSplitMode;
        },
        flushDnsCache() {
            writeStdin("flush-dns\n");
        },
        async close() {
            if (child.killed || child.exitCode !== null) return;
            await new Promise((resolve) => {
                const timer = setTimeout(() => {
                    try { child.kill(); } catch {}
                    resolve();
                }, 1500);
                child.once("exit", () => {
                    clearTimeout(timer);
                    resolve();
                });
                try {
                    if (child.stdin.writable) {
                        child.stdin.write("quit\n");
                        child.stdin.end();
                    } else {
                        child.kill();
                    }
                } catch {
                    try { child.kill(); } catch {}
                    clearTimeout(timer);
                    resolve();
                }
            });
        }
    };
}
