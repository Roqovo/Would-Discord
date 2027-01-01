import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");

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
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                return candidate;
            }
        } catch {
            // ignore inaccessible path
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

    const domainsFile = path.join(ROOT, "src", "network", "discord-domains.txt");
    const args = [
        "--listen", `${listenHost}:${listenPort}`,
        "--split-mode", effectiveMode()
    ];
    if (splitAllHttps) args.push("--split-all-https");
    if (fs.existsSync(domainsFile)) args.push("--domains-file", domainsFile);

    let child;
    try {
        child = spawn(binPath, args, {
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true
        });
    } catch {
        return null;
    }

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

        const rl = readline.createInterface({ input: child.stdout });
        rl.on("line", (line) => {
            try {
                const msg = JSON.parse(line);
                if (msg && msg.event === "ready" && Number.isInteger(msg.port) && msg.port > 0) {
                    finish(msg);
                }
            } catch {
                // ignore non-JSON lines
            }
        });
        child.once("error", () => finish(null));
        child.once("exit", () => finish(null));
    });

    if (!ready) {
        try { child.kill(); } catch {}
        return null;
    }

    const sendMode = () => {
        if (child.killed || !child.stdin.writable) return;
        try {
            child.stdin.write(`mode ${effectiveMode()}\n`);
        } catch {
            // ignore broken pipe
        }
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
