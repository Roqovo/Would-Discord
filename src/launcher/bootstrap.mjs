import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    getCleanLinuxEnv,
    getLinuxNfqwsArch,
    ZAPRET2_TARBALL_URL,
    ZAPRET2_VERSION
} from "../network/linux-nfqws.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");

function resolveAppDataDir() {
    if (process.platform === "win32") {
        return path.join(process.env.LOCALAPPDATA || path.join(ROOT, ".cache"), "WouldDiscord");
    }
    const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    return path.join(xdgData, "WouldDiscord");
}

export const APP_DATA_DIR = resolveAppDataDir();
export const MANAGED_BIN_DIR = path.join(APP_DATA_DIR, "bin");
export const LOCAL_BIN_DIR = path.join(ROOT, "bin");
export const USER_SETTINGS_PATH = path.join(APP_DATA_DIR, "settings.json");

const DISCORD_INSTALLER_URL =
    "https://discord.com/api/downloads/distributions/app/installers/latest?channel=stable&platform=win&arch=x64";
const DISCORD_LINUX_TARBALL_URL =
    "https://discord.com/api/downloads/distributions/app/installers/latest?channel=stable&platform=linux&arch=x64&format=tar.gz";
const FLOWSEAL_RAW_BASE =
    "https://raw.githubusercontent.com/Flowseal/zapret-discord-youtube/main";

const ZAPRET_CORE_FILES = ["winws2.exe", "WinDivert.dll", "WinDivert64.sys", "cygwin1.dll"];
const ZAPRET_LUA_FILES = ["blobs.lua", "zapret-lib.lua", "zapret-antidpi.lua"];
const ZAPRET_FAKE_FILES = [
    "ACTIVE_DISCORD_UDP.bin",
    "ACTIVE_GAME_UDP.bin",
    "quic_initial_4pda_to.bin",
    "quic_initial_5ka_ru.bin",
    "quic_initial_lemana_pro.bin",
    "quic_initial_rutube_ru.bin",
    "quic_initial_steam_chat_com.bin",
    "quic_initial_steamcommunity_com.bin",
    "quic_initial_steamstatic_com.bin",
    "quic_initial_tencent_com.bin",
    "quic_initial_www_google_com.bin",
    "quic_initial_www_google_com_2.bin",
    "quic_initial_www_google_com_3.bin",
    "stun.bin",
    "stun2.bin",
    "tls_clienthello_4pda_to.bin",
    "tls_clienthello_5ka_ru.bin",
    "tls_clienthello_awswaf_com.bin",
    "tls_clienthello_max_ru.bin",
    "tls_clienthello_sochi_park.bin",
    "tls_clienthello_steam_chat_com.bin",
    "tls_clienthello_steamstatic_com.bin",
    "tls_clienthello_teamspeak_com.bin",
    "tls_clienthello_www_google_com.bin",
    "tls_clienthello_www_google_com_2.bin",
    "tls_clienthello_www_google_com_3.bin",
    "tls_clienthello_www_sferum_ru.bin"
];

const FORBIDDEN_SETTINGS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Atomically writes text content to a file using a sibling temporary file + rename
 * so sudden crashes or power loss cannot leave a truncated/corrupted JSON file.
 * @param {string} filePath
 * @param {string} content
 */
export function writeFileAtomicSync(filePath, content) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    try {
        fs.writeFileSync(tmpPath, content, "utf8");
        fs.renameSync(tmpPath, filePath);
    } catch (err) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        throw err;
    }
}

export function loadUserSettings() {
    const defaults = {
        mode: "auto", // "auto" | "builtin_tls" | "zapret"
        zapretStrategy: "flowseal_general",
        dohProvider: "cloudflare",
        discordChannel: "auto",
        autoLaunch: false
    };
    try {
        if (fs.existsSync(USER_SETTINGS_PATH)) {
            const parsed = JSON.parse(fs.readFileSync(USER_SETTINGS_PATH, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                const out = { ...defaults };
                for (const [k, v] of Object.entries(parsed)) {
                    if (!FORBIDDEN_SETTINGS_KEYS.has(k)) out[k] = v;
                }
                return out;
            }
        }
    } catch {
        // Ignore corrupt settings and fall back to defaults
    }
    return defaults;
}

export function saveUserSettings(patch) {
    const merged = { ...loadUserSettings() };
    if (patch && typeof patch === "object" && !Array.isArray(patch)) {
        for (const [k, v] of Object.entries(patch)) {
            if (!FORBIDDEN_SETTINGS_KEYS.has(k)) merged[k] = v;
        }
    }
    writeFileAtomicSync(USER_SETTINGS_PATH, JSON.stringify(merged, null, 2));
    return merged;
}

function isExecutableFile(filePath) {
    try {
        if (!fs.statSync(filePath).isFile()) return false;
        fs.accessSync(filePath, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function findFlatpakBinary(pathDirs) {
    for (const candidate of ["/usr/bin/flatpak", ...pathDirs.map((d) => path.join(d, "flatpak"))]) {
        if (isExecutableFile(candidate)) return candidate;
    }
    return null;
}

function findLinuxDiscordInstall(preferredChannel = "auto") {
    const channelDefs = [
        { channel: "Discord", bins: ["discord", "Discord"], flatpakId: "com.discordapp.Discord", dirs: [path.join(APP_DATA_DIR, "discord", "Discord"), "/opt/discord/Discord", "/usr/share/discord/Discord"] },
        { channel: "DiscordPTB", bins: ["discord-ptb", "DiscordPTB"], flatpakId: "com.discordapp.DiscordPTB", dirs: ["/opt/discord-ptb/DiscordPTB", "/usr/share/discord-ptb/DiscordPTB"] },
        { channel: "DiscordCanary", bins: ["discord-canary", "DiscordCanary"], flatpakId: "com.discordapp.DiscordCanary", dirs: ["/opt/discord-canary/DiscordCanary", "/usr/share/discord-canary/DiscordCanary"] }
    ];
    const filtered = preferredChannel === "auto"
        ? channelDefs
        : channelDefs.filter((c) => c.channel === preferredChannel);

    const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    for (const def of filtered) {
        for (const p of def.dirs) {
            if (isExecutableFile(p)) {
                return { channel: def.channel, exePath: p, baseDir: path.dirname(p), appDir: "linux" };
            }
        }
        for (const dir of pathDirs) {
            for (const binName of def.bins) {
                const candidate = path.join(dir, binName);
                if (isExecutableFile(candidate)) {
                    return { channel: def.channel, exePath: candidate, baseDir: dir, appDir: "system" };
                }
            }
        }
        if (def.channel === "Discord" && isExecutableFile("/snap/bin/discord")) {
            return { channel: "Discord", exePath: "/snap/bin/discord", baseDir: "/snap/bin", appDir: "snap" };
        }
        const flatpakBin = findFlatpakBinary(pathDirs);
        if (flatpakBin && def.flatpakId) {
            const flatpakRoots = [
                path.join(os.homedir(), ".local", "share", "flatpak", "app", def.flatpakId),
                path.join("/var/lib/flatpak/app", def.flatpakId)
            ];
            if (flatpakRoots.some((root) => fs.existsSync(root))) {
                return {
                    channel: def.channel,
                    exePath: flatpakBin,
                    launchPrefix: ["run", def.flatpakId],
                    flatpakId: def.flatpakId,
                    baseDir: path.dirname(flatpakBin),
                    appDir: "flatpak"
                };
            }
        }
    }
    return null;
}

export function findDiscordInstall(preferredChannel = "auto") {
    if (process.platform === "linux") {
        return findLinuxDiscordInstall(preferredChannel);
    }
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;

    const channels =
        preferredChannel === "auto"
            ? ["Discord", "DiscordPTB", "DiscordCanary"]
            : [preferredChannel];

    for (const channel of channels) {
        const baseDir = path.join(localAppData, channel);
        if (!fs.existsSync(baseDir)) continue;

        const appDirs = fs
            .readdirSync(baseDir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && d.name.startsWith("app-"))
            .map((d) => d.name)
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

        for (const appDir of appDirs) {
            const exePath = path.join(baseDir, appDir, `${channel}.exe`);
            if (fs.existsSync(exePath)) {
                return { channel, exePath, baseDir, appDir };
            }
        }
    }
    return null;
}

function isNonEmptyFile(filePath) {
    try {
        const st = fs.statSync(filePath);
        return st.isFile() && st.size > 0;
    } catch {
        return false;
    }
}

export function findZapretBinDir() {
    const coreFiles = process.platform === "linux" ? ["nfqws2"] : ZAPRET_CORE_FILES;
    const requiredBin = [...coreFiles, ...ZAPRET_FAKE_FILES];
    for (const dir of [LOCAL_BIN_DIR, MANAGED_BIN_DIR]) {
        const binOk = requiredBin.every((name) => isNonEmptyFile(path.join(dir, name)));
        const luaOk = ZAPRET_LUA_FILES.every((name) => isNonEmptyFile(path.join(dir, "lua", name)));
        if (binOk && luaOk) {
            if (process.platform === "linux") {
                const nfqPath = path.join(dir, "nfqws2");
                try {
                    fs.accessSync(nfqPath, fs.constants.X_OK);
                } catch {
                    try { fs.chmodSync(nfqPath, 0o755); } catch { return null; }
                }
            }
            return dir;
        }
    }
    return null;
}

export function listInstalledPluginsAndThemes() {
    const pluginsDir = path.join(ROOT, "src", "plugins");
    const themesDir = path.join(ROOT, "src", "themes");
    const plugins = fs.existsSync(pluginsDir)
        ? fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
        : [];
    const themes = fs.existsSync(themesDir)
        ? fs.readdirSync(themesDir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith(".css")).map((d) => d.name)
        : [];
    return { plugins, themes };
}

function runPowerShell(script, timeoutMs = 20_000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const proc = spawn(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
            { windowsHide: true }
        );
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { proc.kill(); } catch {}
            reject(new Error(`PowerShell timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        let stdout = "";
        let stderr = "";
        proc.stdout.on("data", (d) => (stdout += d.toString()));
        proc.stderr.on("data", (d) => (stderr += d.toString()));
        proc.once("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        });
        proc.once("exit", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) resolve(stdout.trim());
            else reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
        });
    });
}

async function downloadFile(url, destPath, onLog, timeoutMs = 15_000, maxBytes = 25 * 1024 * 1024) {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
        throw new Error(`Загрузка разрешена только по HTTPS: ${url}`);
    }
    onLog?.(`Скачивание: ${url}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const tmpPath = `${destPath}.part`;
    try {
        const res = await fetch(url, {
            headers: { "user-agent": "WouldDiscord/1.0" },
            redirect: "follow",
            signal: controller.signal
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} при скачивании ${url}`);
        }
        const finalUrl = res.url ? new URL(res.url) : parsed;
        if (finalUrl.protocol !== "https:") {
            throw new Error(`Небезопасный редирект при скачивании: ${res.url}`);
        }
        const contentLen = Number(res.headers?.get?.("content-length") || 0);
        if (contentLen > maxBytes) {
            try { await res.body?.cancel(); } catch {}
            throw new Error(`Файл превышает допустимый размер (${maxBytes} Б)`);
        }
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        let received = 0;
        let fd;
        try {
            fd = fs.openSync(tmpPath, "w");
            if (res.body && typeof res.body.getReader === "function") {
                const reader = res.body.getReader();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const chunk = Buffer.from(value);
                    received += chunk.length;
                    if (received > maxBytes) {
                        try { await reader.cancel(); } catch {}
                        throw new Error(`Скачанный файл превышает допустимый размер (${maxBytes} Б)`);
                    }
                    let offset = 0;
                    while (offset < chunk.length) {
                        offset += fs.writeSync(fd, chunk, offset, chunk.length - offset);
                    }
                }
            } else {
                const rawBuf = Buffer.from(await res.arrayBuffer());
                if (rawBuf.length > maxBytes) {
                    throw new Error(`Скачанный файл превышает допустимый размер (${maxBytes} Б)`);
                }
                let offset = 0;
                while (offset < rawBuf.length) {
                    offset += fs.writeSync(fd, rawBuf, offset, rawBuf.length - offset);
                }
            }
        } finally {
            if (fd !== undefined) {
                try { fs.closeSync(fd); } catch {}
            }
        }
        fs.renameSync(tmpPath, destPath);
    } finally {
        clearTimeout(timer);
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    }
}

async function runWithConcurrency(items, limit, worker) {
    let idx = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (idx < items.length) {
            const current = items[idx++];
            await worker(current);
        }
    });
    await Promise.all(runners);
}

function extractTarEntryBuffer(tarballPath, entryPath, maxBytes = 10 * 1024 * 1024, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
        const proc = spawn("tar", ["-xzf", path.basename(tarballPath), "-O", entryPath], {
            cwd: path.dirname(tarballPath),
            stdio: ["ignore", "pipe", "pipe"],
            env: process.platform === "linux" ? getCleanLinuxEnv() : process.env
        });
        const chunks = [];
        let total = 0;
        let stderr = "";
        let settled = false;
        const timer = setTimeout(() => {
            fail(new Error(`tar timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        const fail = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { proc.kill(); } catch {}
            reject(err);
        };
        proc.stdout.on("data", (d) => {
            total += d.length;
            if (total > maxBytes) {
                fail(new Error(`Распакованный файл превышает лимит (${maxBytes} Б)`));
                return;
            }
            chunks.push(d);
        });
        proc.stderr.on("data", (d) => {
            if (stderr.length < 4096) stderr += d.toString();
        });
        proc.once("error", fail);
        proc.once("exit", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) resolve(Buffer.concat(chunks, total));
            else reject(new Error(stderr.trim() || `tar завершился с кодом ${code}`));
        });
    });
}

function runCommandSimple(cmd, args, timeoutMs = 60_000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const proc = spawn(cmd, args, {
            stdio: ["ignore", "ignore", "pipe"],
            env: process.platform === "linux" ? getCleanLinuxEnv() : process.env
        });
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { proc.kill(); } catch {}
            reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        let stderr = "";
        proc.stderr.on("data", (d) => {
            if (stderr.length < 4096) stderr += d.toString();
        });
        proc.once("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        });
        proc.once("exit", (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new Error(stderr.trim() || `${cmd} exited with code ${code}`));
        });
    });
}

async function ensureLinuxNfqwsInstalled(onLog) {
    const archInfo = getLinuxNfqwsArch(process.arch);
    if (!archInfo) {
        throw new Error(`Архитектура Linux "${process.arch}" пока не поддерживается для автозагрузки nfqws2`);
    }

    onLog?.(`Скачивание движка голоса для Linux (zapret2 ${ZAPRET2_VERSION} / ${archInfo.dir})...`);
    fs.mkdirSync(path.join(MANAGED_BIN_DIR, "lua"), { recursive: true });
    fs.mkdirSync(path.join(APP_DATA_DIR, "tmp"), { recursive: true });

    const tarballPath = path.join(APP_DATA_DIR, "tmp", `zapret2-${ZAPRET2_VERSION}.tar.gz`);
    const entryPath = `zapret2-${ZAPRET2_VERSION}/binaries/${archInfo.dir}/nfqws2`;
    const nfqDest = path.join(MANAGED_BIN_DIR, "nfqws2");
    const nfqTmp = `${nfqDest}.part`;
    const needCore = !isNonEmptyFile(nfqDest) ||
        !isNonEmptyFile(path.join(MANAGED_BIN_DIR, "lua", "zapret-lib.lua")) ||
        !isNonEmptyFile(path.join(MANAGED_BIN_DIR, "lua", "zapret-antidpi.lua"));

    if (needCore) {
        try {
            await downloadFile(ZAPRET2_TARBALL_URL, tarballPath, onLog, 60_000, 40 * 1024 * 1024);
            onLog?.("Извлечение и проверка SHA-256 бинарника nfqws2...");
            const nfqBuf = await extractTarEntryBuffer(tarballPath, entryPath);
            const actualSha = crypto.createHash("sha256").update(nfqBuf).digest("hex");
            if (actualSha !== archInfo.sha256) {
                throw new Error(`Не совпала SHA-256 контрольная сумма nfqws2 (ожидалась ${archInfo.sha256.slice(0, 12)}…, получена ${actualSha.slice(0, 12)}…)`);
            }
            fs.writeFileSync(nfqTmp, nfqBuf, { mode: 0o755 });
            fs.renameSync(nfqTmp, nfqDest);
            fs.chmodSync(nfqDest, 0o755);

            // Extract core Lua libraries straight from the verified zapret2 tarball atomically
            for (const luaName of ["zapret-lib.lua", "zapret-antidpi.lua"]) {
                const luaEntry = `zapret2-${ZAPRET2_VERSION}/lua/${luaName}`;
                const luaBuf = await extractTarEntryBuffer(tarballPath, luaEntry, 2 * 1024 * 1024);
                const luaDest = path.join(MANAGED_BIN_DIR, "lua", luaName);
                const luaTmp = `${luaDest}.part`;
                fs.writeFileSync(luaTmp, luaBuf, { mode: 0o644 });
                fs.renameSync(luaTmp, luaDest);
            }
        } finally {
            try { if (fs.existsSync(tarballPath)) fs.unlinkSync(tarballPath); } catch {}
            try { if (fs.existsSync(nfqTmp)) fs.unlinkSync(nfqTmp); } catch {}
        }
    }

    onLog?.("Скачивание blobs.lua и шаблонов пакетов...");
    const allAssets = [
        ...ZAPRET_FAKE_FILES.map((name) => ({
            url: `${FLOWSEAL_RAW_BASE}/bin/${name}`,
            dest: path.join(MANAGED_BIN_DIR, name)
        })),
        {
            url: `${FLOWSEAL_RAW_BASE}/lua/blobs.lua`,
            dest: path.join(MANAGED_BIN_DIR, "lua", "blobs.lua")
        }
    ];
    const downloads = allAssets.filter((item) => !isNonEmptyFile(item.dest));
    if (downloads.length > 0) {
        await runWithConcurrency(downloads, 6, (item) => downloadFile(item.url, item.dest, onLog, 15_000));
    }

    const verified = findZapretBinDir();
    if (!verified) {
        throw new Error("Не удалось проверить nfqws2 / lua после скачивания");
    }
    onLog?.("Движок голоса nfqws2 успешно установлен!");
    return verified;
}

/**
 * Automatically downloads and extracts official zapret2 binaries:
 * - Windows: winws2.exe + WinDivert + Lua/fake blobs from Flowseal
 * - Linux: nfqws2 (SHA-256 verified from bol-van/zapret2) + Lua/fake blobs from Flowseal
 */
export async function ensureZapretInstalled(onLog) {
    const existing = findZapretBinDir();
    if (existing) {
        onLog?.(`Движок полного обхода (чат + голос) уже установлен: ${existing}`);
        return existing;
    }

    if (process.platform === "linux") {
        return ensureLinuxNfqwsInstalled(onLog);
    }

    onLog?.("Скачивание движка голоса (winws2.exe + WinDivert + Lua-профили)...");
    fs.mkdirSync(path.join(MANAGED_BIN_DIR, "lua"), { recursive: true });
    const downloads = [
        ...ZAPRET_CORE_FILES.map((name) => ({
            url: `${FLOWSEAL_RAW_BASE}/bin/${name}`,
            dest: path.join(MANAGED_BIN_DIR, name)
        })),
        ...ZAPRET_FAKE_FILES.map((name) => ({
            url: `${FLOWSEAL_RAW_BASE}/bin/${name}`,
            dest: path.join(MANAGED_BIN_DIR, name)
        })),
        ...ZAPRET_LUA_FILES.map((name) => ({
            url: `${FLOWSEAL_RAW_BASE}/lua/${name}`,
            dest: path.join(MANAGED_BIN_DIR, "lua", name)
        }))
    ];
    await runWithConcurrency(downloads, 6, (item) => downloadFile(item.url, item.dest, onLog, 15_000));

    const verified = findZapretBinDir();
    if (!verified) {
        throw new Error("Не удалось проверить winws2.exe / lua после скачивания");
    }
    onLog?.("Движок голоса успешно установлен!");
    return verified;
}

/**
 * Downloads official Discord installer (Windows .exe or Linux .tar.gz) if Discord is missing.
 */
export async function downloadAndInstallDiscord(onLog) {
    const existing = findDiscordInstall("auto");
    if (existing) {
        onLog?.(`Discord уже установлен: ${existing.exePath}`);
        return existing;
    }
    if (process.platform === "linux") {
        const tarPath = path.join(APP_DATA_DIR, "tmp", "discord-linux.tar.gz");
        const destDir = path.join(APP_DATA_DIR, "discord");
        fs.mkdirSync(path.dirname(tarPath), { recursive: true });
        await downloadFile(DISCORD_LINUX_TARBALL_URL, tarPath, onLog, 120_000, 250 * 1024 * 1024);
        // Verify gzip magic header (0x1f 0x8b) before invoking tar
        const gzMagic = Buffer.alloc(2);
        const gzFd = fs.openSync(tarPath, "r");
        try {
            fs.readSync(gzFd, gzMagic, 0, 2, 0);
        } finally {
            fs.closeSync(gzFd);
        }
        if (gzMagic[0] !== 0x1f || gzMagic[1] !== 0x8b) {
            try { fs.unlinkSync(tarPath); } catch {}
            throw new Error("Загруженный архив Discord не является корректным gzip/tar.gz файлом");
        }
        onLog?.("Распаковка Discord для Linux...");
        try {
            fs.mkdirSync(destDir, { recursive: true });
            await runCommandSimple("tar", ["--no-same-owner", "-xzf", tarPath, "-C", destDir, "--strip-components=1"], 60_000);
            const discordBin = path.join(destDir, "Discord");
            if (fs.existsSync(discordBin)) {
                try { fs.chmodSync(discordBin, 0o755); } catch {}
            }
        } finally {
            try { if (fs.existsSync(tarPath)) fs.unlinkSync(tarPath); } catch {}
        }
        const installed = findDiscordInstall("auto");
        if (!installed) {
            throw new Error("Распаковка завершилась, но Discord не найден в " + destDir);
        }
        return installed;
    }
    const installerPath = path.join(APP_DATA_DIR, "tmp", "DiscordSetup.exe");
    await downloadFile(DISCORD_INSTALLER_URL, installerPath, onLog, 120_000, 250 * 1024 * 1024);
    const fd = fs.openSync(installerPath, "r");
    const magic = Buffer.alloc(2);
    try {
        fs.readSync(fd, magic, 0, 2, 0);
    } finally {
        fs.closeSync(fd);
    }
    if (magic[0] !== 0x4d || magic[1] !== 0x5a) {
        try { fs.unlinkSync(installerPath); } catch {}
        throw new Error("Загруженный установщик Discord не является корректным PE-файлом");
    }
    if (process.platform === "win32") {
        const sigOut = await runPowerShell(
            `$s = Get-AuthenticodeSignature -LiteralPath '${installerPath.replace(/'/g, "''")}'; if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match 'Discord') { 'OK' } else { throw ('Bad signature: ' + $s.Status) }`
        );
        if (sigOut !== "OK") {
            try { fs.unlinkSync(installerPath); } catch {}
            throw new Error("Подпись установщика Discord не прошла проверку");
        }
    }
    onLog?.("Запуск установщика Discord...");
    try {
        await new Promise((resolve, reject) => {
            let settled = false;
            const proc = spawn(installerPath, [], { stdio: "ignore", detached: false });
            proc.once("exit", (code) => {
                if (settled) return;
                settled = true;
                if (code === 0) resolve();
                else reject(new Error(`DiscordSetup завершился с кодом ${code}`));
            });
            proc.once("error", (err) => {
                if (settled) return;
                settled = true;
                reject(err);
            });
        });
    } finally {
        try { if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath); } catch {}
    }
    const installed = findDiscordInstall("auto");
    if (!installed) {
        throw new Error("Установка завершилась, но Discord не найден в %LOCALAPPDATA%");
    }
    return installed;
}

/**
 * Creates a clean Desktop shortcut ("Would Discord.lnk" on Windows or .desktop on Linux).
 */
function resolveLinuxDesktopDir() {
    try {
        const userDirs = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "user-dirs.dirs");
        if (fs.existsSync(userDirs)) {
            const txt = fs.readFileSync(userDirs, "utf8");
            const m = txt.match(/^XDG_DESKTOP_DIR="([^"]+)"/m);
            if (m && m[1]) {
                const resolved = m[1].replace(/^\$HOME(?=\/|$)/, os.homedir());
                if (fs.existsSync(resolved)) return resolved;
            }
        }
    } catch {
        // fallback below
    }
    const fallback = path.join(os.homedir(), "Desktop");
    return fs.existsSync(fallback) ? fallback : null;
}

function escapeDesktopExecArg(arg) {
    return String(arg)
        .replace(/[\r\n]/g, "")
        .replace(/%/g, "%%")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\$/g, "\\$")
        .replace(/`/g, "\\`");
}

function sanitizeDesktopValue(value) {
    return String(value).replace(/[\r\n]/g, "");
}

export async function createDesktopShortcut() {
    if (process.platform === "linux") {
        const targetSh = path.join(ROOT, "WouldDiscord.sh");
        if (!fs.existsSync(targetSh)) {
            throw new Error(`Не найден файл запуска: ${targetSh}`);
        }
        try { fs.chmodSync(targetSh, 0o755); } catch {}
        const allowedIcons = new Set(["would-red", "obsidian", "crimson-gold", "cyber-neon", "minimal-light"]);
        const activeIcon = loadUserSettings().appIcon;
        const themedIconPath = allowedIcons.has(activeIcon)
            ? path.join(ROOT, "assets", "icons", `${activeIcon}.png`)
            : "";
        const iconPath = (themedIconPath && fs.existsSync(themedIconPath))
            ? themedIconPath
            : path.join(ROOT, "assets", "icon.png");
        const desktopEntry = [
            "[Desktop Entry]",
            "Type=Application",
            "Name=Would Discord",
            "Comment=Запуск Discord без VPN",
            `Exec="${escapeDesktopExecArg(targetSh)}"`,
            `Path=${sanitizeDesktopValue(ROOT)}`,
            ...(fs.existsSync(iconPath) ? [`Icon=${sanitizeDesktopValue(iconPath)}`] : []),
            "StartupWMClass=would-discord",
            "Terminal=false",
            "Categories=Network;InstantMessaging;",
            ""
        ].join("\n");
        const appsDir = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "applications");
        fs.mkdirSync(appsDir, { recursive: true });
        const appFile = path.join(appsDir, "would-discord.desktop");
        fs.writeFileSync(appFile, desktopEntry, { encoding: "utf8", mode: 0o755 });
        const desktopDir = resolveLinuxDesktopDir();
        if (desktopDir) {
            const deskFile = path.join(desktopDir, "Would Discord.desktop");
            fs.writeFileSync(deskFile, desktopEntry, { encoding: "utf8", mode: 0o755 });
            return deskFile;
        }
        return appFile;
    }
    const targetCmd = path.join(ROOT, "WouldDiscord.cmd");
    if (!fs.existsSync(targetCmd)) {
        throw new Error(`Не найден файл запуска: ${targetCmd}`);
    }
    const discord = findDiscordInstall("auto");
    const iconPath = discord?.exePath || "";
    const ps = `
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Would Discord.lnk'
$lnk = $ws.CreateShortcut($lnkPath)
$lnk.TargetPath = '${targetCmd.replace(/'/g, "''")}'
$lnk.WorkingDirectory = '${ROOT.replace(/'/g, "''")}'
$lnk.Description = 'Would Discord — запуск Discord без VPN'
${iconPath ? `$lnk.IconLocation = '${iconPath.replace(/'/g, "''")},0'` : ""}
$lnk.Save()
Write-Output $lnkPath
`;
    const createdPath = await runPowerShell(ps);
    return createdPath || path.join(process.env.USERPROFILE || "", "Desktop", "Would Discord.lnk");
}
