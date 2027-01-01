import { app, BrowserWindow, ipcMain, nativeImage, session, shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    APP_DATA_DIR,
    ensureZapretInstalled,
    findZapretBinDir,
    loadUserSettings,
    saveUserSettings,
    writeFileAtomicSync
} from "../launcher/bootstrap.mjs";
import { isZapretAlive, startZapretWatcher } from "../launcher/launcher.mjs";
import { clearDohCache, getDohProvider, isDiscordHost, resolveHost, setDohProvider } from "../network/doh-resolver.mjs";
import { isPrivateOrReservedIp } from "../network/ip-guard.mjs";
import { getLinuxDiagnostics, readLogTail } from "../network/linux-nfqws.mjs";
import { probeDiscordConnectivity } from "../network/prober.mjs";
import { startRustProxyIfAvailable } from "../network/rust-proxy.mjs";
import { startTlsSplitProxy } from "../network/tls-split-proxy.mjs";
import { getZapretStrategy, ZAPRET_STRATEGIES } from "../network/zapret-strategies.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const PRELOAD_PATH = path.join(__dirname, "preload.cjs");
const FALLBACK_HTML_PATH = path.join(__dirname, "fallback.html");
const DESKTOP_LOG_FILE = path.join(APP_DATA_DIR, "desktop.log");
const THEMES_DIR = path.join(ROOT, "src", "themes");
const PLUGINS_DIR = path.join(ROOT, "src", "plugins");
const ICONS_DIR = path.join(ROOT, "assets", "icons");
const APP_ICON_DEFS = [
    { id: "would-red",     label: "Красная классика" },
    { id: "obsidian",      label: "Тёмный обсидиан" },
    { id: "crimson-gold",  label: "Кровавое золото" },
    { id: "cyber-neon",    label: "Неон Кибер" },
    { id: "minimal-light", label: "Светлая минимал" }
];
const USER_PLUGINS_FILE = path.join(APP_DATA_DIR, "user-plugins.json");
const MESSAGE_LOG_FILE = path.join(APP_DATA_DIR, "message-logger.json");
const PROFILE_STYLE_FILE = path.join(APP_DATA_DIR, "profile-style.json");
const MAX_MESSAGE_LOG_BYTES = 2 * 1024 * 1024;
const MAX_PROFILE_STYLE_BYTES = 256 * 1024;

const VOICE_ENGINE_NAME = process.platform === "linux" ? "nfqws2" : "winws2";
const VOICE_ENGINE_LABEL = process.platform === "linux" ? "nfqws2 + nftables/iptables" : "Flowseal winws2";
const VOICE_ELEVATE_HINT = process.platform === "linux" ? "отмена pkexec" : "отмена UAC";

function resolveAppIconPath(iconId) {
    const clean = APP_ICON_DEFS.some((x) => x.id === iconId) ? iconId : "would-red";
    const pngPath = path.join(ICONS_DIR, `${clean}.png`);
    if (fs.existsSync(pngPath)) return pngPath;
    const fallbackName = process.platform === "win32" ? "icon.ico" : "icon.png";
    const fallbackPath = path.join(ROOT, "assets", fallbackName);
    return fs.existsSync(fallbackPath) ? fallbackPath : null;
}

let mainWindow = null;
let proxyServer = null;
let voiceEngine = null;
let voiceStarting = false;
let appClosing = false;
let lastVoiceError = null;
let retryLoadTimer = null;
let loadWatchdogTimer = null;
let emptyMountTimer = null;
let ownerUnlockedSession = false;
let failedPinAttempts = 0;
let pinLockoutUntil = 0;
let gpuCrashCount = 0;
let lastLoadErrorText = "";
let fallbackViewState = {
    mode: "loading",
    title: "Подключение к Discord...",
    detail: "Запускаем встроенный DoH + TLS-Split прокси.",
    errorText: ""
};
const recentDesktopLogs = [];
const MAX_DESKTOP_LOG_BYTES = 64 * 1024;

function appendDesktopLog(msg) {
    const line = `[${new Date().toISOString()}] ${String(msg || "").slice(0, 600)}`;
    recentDesktopLogs.push(line);
    if (recentDesktopLogs.length > 40) recentDesktopLogs.shift();
    try {
        fs.mkdirSync(APP_DATA_DIR, { recursive: true });
        if (fs.existsSync(DESKTOP_LOG_FILE) && fs.statSync(DESKTOP_LOG_FILE).size > MAX_DESKTOP_LOG_BYTES) {
            const tail = readLogTail(DESKTOP_LOG_FILE, 24 * 1024);
            fs.writeFileSync(DESKTOP_LOG_FILE, tail + "\n", "utf8");
        }
        fs.appendFileSync(DESKTOP_LOG_FILE, line + "\n", "utf8");
    } catch {
        // ignore log write errors
    }
}

function isLocalFallbackUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || ""));
        if (u.protocol !== "file:") return false;
        const resolved = path.resolve(fileURLToPath(u));
        return resolved === path.resolve(FALLBACK_HTML_PATH);
    } catch {
        return false;
    }
}

function assertLocalFallbackSender(ev) {
    if (!mainWindow || mainWindow.isDestroyed()) {
        throw new Error("Главное окно недоступно");
    }
    const senderFrame = ev?.senderFrame;
    const expectedFrame = mainWindow.webContents.mainFrame;
    if (!senderFrame || !expectedFrame || senderFrame.routingId !== expectedFrame.routingId || senderFrame.processId !== expectedFrame.processId) {
        throw new Error("IPC запрещён вне главного фрейма");
    }
    if (!isLocalFallbackUrl(senderFrame.url)) {
        throw new Error("Recovery IPC доступен только на локальном экране восстановления");
    }
}

function handleRecovery(channel, handler) {
    ipcMain.handle(channel, async (ev, ...args) => {
        assertLocalFallbackSender(ev);
        return handler(ev, ...args);
    });
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_USER_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_REMOTE_REGISTRY_BYTES = 512 * 1024;
const MAX_USER_PLUGINS = 64;
const MAX_USER_PLUGIN_BYTES = 256 * 1024;

function isTrustedDiscordUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || ""));
        return u.protocol === "https:" && isDiscordHost(u.hostname);
    } catch {
        return false;
    }
}

function parseExternalHttpUrl(rawUrl, allowHttp = true) {
    try {
        const u = new URL(String(rawUrl || "").trim());
        if (u.username || u.password) return null;
        if (u.protocol === "https:") return u.toString();
        if (allowHttp && u.protocol === "http:") return u.toString();
        return null;
    } catch {
        return null;
    }
}

function assertTrustedIpcSender(ev) {
    if (!mainWindow || mainWindow.isDestroyed()) {
        throw new Error("Главное окно недоступно");
    }
    const senderFrame = ev?.senderFrame;
    const expectedFrame = mainWindow.webContents.mainFrame;
    if (!senderFrame || !expectedFrame || senderFrame.routingId !== expectedFrame.routingId || senderFrame.processId !== expectedFrame.processId) {
        throw new Error("IPC запрещён вне главного фрейма");
    }
    if (!isTrustedDiscordUrl(senderFrame.url)) {
        throw new Error("IPC запрещён для недоверенного источника");
    }
}

function handleTrusted(channel, handler) {
    ipcMain.handle(channel, async (ev, ...args) => {
        assertTrustedIpcSender(ev);
        return handler(ev, ...args);
    });
}

const OWNER_FILE = path.join(APP_DATA_DIR, "owner.json");
const INSTALL_META_FILE = path.join(APP_DATA_DIR, "install-meta.json");
const BUNDLED_BADGES_FILE = path.join(ROOT, "src", "shared", "badges.json");
const LOCAL_BADGES_OVERRIDE_FILE = path.join(APP_DATA_DIR, "badges-override.json");
const REMOTE_BADGES_CACHE_FILE = path.join(APP_DATA_DIR, "badges-cache.json");
// End of January 2027 (2027-01-31 23:59:59 UTC+3 ~ 2027-02-01 00:00:00 UTC)
const EARLY_ADOPTER_DEADLINE_MS = Date.UTC(2027, 1, 1, 0, 0, 0);

function ensureInstallMeta() {
    try {
        if (fs.existsSync(INSTALL_META_FILE)) {
            return JSON.parse(fs.readFileSync(INSTALL_META_FILE, "utf8"));
        }
    } catch {
        // Recreate below if corrupted
    }
    const now = Date.now();
    const meta = {
        firstSeenAt: new Date(now).toISOString(),
        earlyAdopter: now < EARLY_ADOPTER_DEADLINE_MS,
        deadline: "2027-01-31"
    };
    writeFileAtomicSync(INSTALL_META_FILE, JSON.stringify(meta, null, 2));
    return meta;
}

function readJsonSafe(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, "utf8"));
        }
    } catch {
        // ignore invalid JSON
    }
    return null;
}

function sanitizeUserStyleRecord(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        if (typeof v === "string") {
            out[k] = v.slice(0, 512);
        } else if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) {
            out[k] = v;
        }
    }
    return Object.keys(out).length ? out : null;
}

function sanitizeUserStylesMap(raw) {
    const clean = Object.create(null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {};
    }
    for (const [rawKey, rawVal] of Object.entries(raw)) {
        if (FORBIDDEN_KEYS.has(rawKey) || !SAFE_USER_KEY_RE.test(rawKey)) continue;
        const entry = sanitizeUserStyleRecord(rawVal);
        if (entry) clean[rawKey] = entry;
    }
    return { ...clean };
}

function sanitizeBadgeEntry(b) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return null;
    const id = typeof b.id === "string" ? b.id.trim().slice(0, 64) : "";
    if (!id || FORBIDDEN_KEYS.has(id)) return null;
    const users = Array.isArray(b.users)
        ? Array.from(new Set(
            b.users
                .map((u) => String(u || "").trim().slice(0, 64))
                .filter((u) => u && !FORBIDDEN_KEYS.has(u))
        ))
        : [];
    const rawTitle = typeof b.title === "string" ? b.title : (typeof b.label === "string" ? b.label : "");
    return {
        id,
        icon: typeof b.icon === "string" ? b.icon.slice(0, 512) : "",
        title: rawTitle.slice(0, 64),
        description: typeof b.description === "string" ? b.description.slice(0, 160) : "",
        users
    };
}

function sanitizeBadgeRegistry(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { remoteUrl: "", supportUrl: "", badges: [], userStyles: {} };
    }
    const remoteUrl = parseExternalHttpUrl(raw.remoteUrl, false) || "";
    const supportUrl = parseExternalHttpUrl(raw.supportUrl, false) || "";
    const badges = Array.isArray(raw.badges)
        ? raw.badges.map(sanitizeBadgeEntry).filter(Boolean).slice(0, 64)
        : [];
    return {
        remoteUrl,
        supportUrl,
        badges,
        userStyles: sanitizeUserStylesMap(raw.userStyles)
    };
}

function mergeRegistries(base, overlay) {
    const cleanBase = sanitizeBadgeRegistry(base);
    if (!overlay || typeof overlay !== "object") return cleanBase;
    const cleanOverlay = sanitizeBadgeRegistry(overlay);
    const badgeMap = new Map();
    for (const b of cleanBase.badges) {
        badgeMap.set(b.id, { ...b, users: [...b.users] });
    }
    for (const b of cleanOverlay.badges) {
        const prev = badgeMap.get(b.id);
        const users = Array.from(new Set([...(prev?.users || []), ...b.users]));
        badgeMap.set(b.id, { ...(prev || {}), ...b, users });
    }
    return {
        remoteUrl: overlay.remoteUrl !== undefined ? cleanOverlay.remoteUrl : cleanBase.remoteUrl,
        supportUrl: overlay.supportUrl !== undefined ? cleanOverlay.supportUrl : cleanBase.supportUrl,
        badges: Array.from(badgeMap.values()),
        userStyles: { ...cleanBase.userStyles, ...cleanOverlay.userStyles }
    };
}

function getLocalBadgeRegistry() {
    const bundled = readJsonSafe(BUNDLED_BADGES_FILE) || { remoteUrl: "", supportUrl: "", badges: [], userStyles: {} };
    const cachedRemote = readJsonSafe(REMOTE_BADGES_CACHE_FILE);
    const localOverride = readJsonSafe(LOCAL_BADGES_OVERRIDE_FILE);
    let merged = mergeRegistries(bundled, cachedRemote);
    merged = mergeRegistries(merged, localOverride);
    return merged;
}

async function resolveSafePublicHttpsUrl(rawUrl) {
    const parsedStr = parseExternalHttpUrl(rawUrl, false);
    if (!parsedStr) return null;
    const u = new URL(parsedStr);
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
        return null;
    }
    if (net.isIP(host)) {
        return isPrivateOrReservedIp(host) ? null : u.toString();
    }
    try {
        const { ip } = await resolveHost(host);
        if (!ip || isPrivateOrReservedIp(ip)) return null;
        return u.toString();
    } catch {
        return null;
    }
}

async function readResponseTextBounded(res, maxBytes) {
    const contentLen = Number(res.headers.get("content-length") || 0);
    if (contentLen > maxBytes) {
        try { await res.body?.cancel(); } catch {}
        return null;
    }
    const chunks = [];
    let received = 0;
    if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            received += chunk.length;
            if (received > maxBytes) {
                try { await reader.cancel(); } catch {}
                return null;
            }
            chunks.push(chunk);
        }
        return Buffer.concat(chunks, received).toString("utf8");
    }
    const text = await res.text();
    return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
}

async function refreshRemoteBadgeRegistry() {
    const current = getLocalBadgeRegistry();
    const safeUrl = await resolveSafePublicHttpsUrl(current.remoteUrl);
    if (!safeUrl) {
        return current;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetch(safeUrl, {
            headers: { "user-agent": "WouldDiscord/1.0" },
            redirect: "error",
            signal: controller.signal
        });
        if (!res.ok) return current;
        const text = await readResponseTextBounded(res, MAX_REMOTE_REGISTRY_BYTES);
        if (!text) return current;
        const remote = sanitizeBadgeRegistry(JSON.parse(text));
        if (remote.badges.length > 0 || Object.keys(remote.userStyles).length > 0) {
            writeFileAtomicSync(REMOTE_BADGES_CACHE_FILE, JSON.stringify(remote, null, 2));
        }
    } catch {
        // Keep cached/local registry if offline or invalid response
    } finally {
        clearTimeout(timer);
    }
    return getLocalBadgeRegistry();
}

function hashPin(pin, salt) {
    return crypto.scryptSync(String(pin), salt, 32).toString("hex");
}

function readOwnerFile() {
    try {
        if (fs.existsSync(OWNER_FILE)) {
            return JSON.parse(fs.readFileSync(OWNER_FILE, "utf8"));
        }
    } catch {
        // ignore corrupt owner file
    }
    return null;
}

function getOwnerState(currentDiscordId) {
    const data = readOwnerFile();
    if (!data) {
        return { configured: false, unlocked: false, ownerId: null, idMatches: false };
    }
    const idMatches = Boolean(data.ownerId && currentDiscordId && String(data.ownerId) === String(currentDiscordId));
    return {
        configured: true,
        unlocked: ownerUnlockedSession,
        ownerId: ownerUnlockedSession ? (data.ownerId || null) : null,
        ghConfigured: ownerUnlockedSession ? Boolean(data.ghToken) : false,
        idMatches
    };
}

function parseGitHubRawTarget(rawUrl) {
    try {
        const u = new URL(String(rawUrl || "").trim());
        if (u.protocol !== "https:" || u.hostname !== "raw.githubusercontent.com") return null;
        const parts = u.pathname.replace(/^\/+/, "").split("/");
        if (parts.length < 4) return null;
        const [owner, repo, branch, ...rest] = parts;
        const filePath = rest.join("/");
        if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo) || !/^[A-Za-z0-9_./-]+$/.test(branch) || !filePath) {
            return null;
        }
        return { owner, repo, branch, filePath };
    } catch {
        return null;
    }
}

const DEFAULT_BADGES_REMOTE_URL = "https://raw.githubusercontent.com/Roqovo/Would-Discord/main/src/shared/badges.json";

function explainGitHubHttpError(op, status) {
    if (status === 401) return `GitHub ${op} HTTP 401 — токен неверный или истёк. Создай новый PAT.`;
    if (status === 403) return `GitHub ${op} HTTP 403 — у токена нет права Contents: Read and write для репозитория.`;
    if (status === 404) return `GitHub ${op} HTTP 404 — репозиторий или файл не найден (проверь remoteUrl и доступ токена).`;
    if (status === 409) return `GitHub ${op} HTTP 409 — файл успели изменить, нажми «Выложить» ещё раз.`;
    return `GitHub ${op} HTTP ${status}`;
}

async function publishBadgesToGitHub(registryObj, ghToken) {
    const effectiveUrl = registryObj.remoteUrl || DEFAULT_BADGES_REMOTE_URL;
    const target = parseGitHubRawTarget(effectiveUrl);
    if (!target) {
        return { status: "local", message: "Укажите remoteUrl на raw.githubusercontent.com для автопубликации" };
    }
    const payloadObj = registryObj.remoteUrl ? registryObj : { ...registryObj, remoteUrl: effectiveUrl };
    const apiBase = `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${target.filePath.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
        Authorization: `Bearer ${ghToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "WouldDiscord/1.0",
        "X-GitHub-Api-Version": "2022-11-28"
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
        let sha = null;
        const getRes = await fetch(`${apiBase}?ref=${encodeURIComponent(target.branch)}`, {
            headers,
            signal: controller.signal
        });
        if (getRes.ok) {
            const existing = await getRes.json();
            if (existing && typeof existing.sha === "string") sha = existing.sha;
        } else if (getRes.status !== 404) {
            return { status: "error", message: explainGitHubHttpError("GET", getRes.status) };
        }
        const contentB64 = Buffer.from(JSON.stringify(payloadObj, null, 2) + "\n", "utf8").toString("base64");
        const body = {
            message: "chore(badges): update badge registry",
            content: contentB64,
            branch: target.branch,
            ...(sha ? { sha } : {})
        };
        const putRes = await fetch(apiBase, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal
        });
        if (!putRes.ok) {
            return { status: "error", message: explainGitHubHttpError("PUT", putRes.status) };
        }
        writeFileAtomicSync(REMOTE_BADGES_CACHE_FILE, JSON.stringify(payloadObj, null, 2));
        return { status: "published", message: "Опубликовано на GitHub — скоро обновится у всех!" };
    } catch (err) {
        return { status: "error", message: `Ошибка публикации: ${err?.message || "сеть"}` };
    } finally {
        clearTimeout(timer);
    }
}

// Enable DoH (and PipeWire WebRTC screen capture on Linux Wayland) in Chromium network stack
const bootSettings = loadUserSettings();
const disableGpuBoot = Boolean(bootSettings.disableGpu || process.argv.includes("--wd-disable-gpu"));
if (disableGpuBoot) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch("disable-gpu-compositing");
    appendDesktopLog("Hardware acceleration disabled (safe GPU mode).");
}
const DOH_TEMPLATES = {
    cloudflare: "https://1.1.1.1/dns-query{?dns}",
    google: "https://8.8.8.8/dns-query{?dns}",
    quad9: "https://9.9.9.9/dns-query{?dns}"
};
const initialDohProvider = bootSettings.dohProvider || "cloudflare";
setDohProvider(initialDohProvider);
const chromiumFeatures = [];
if (initialDohProvider !== "off") {
    chromiumFeatures.push("DnsOverHttps");
    const template = DOH_TEMPLATES[initialDohProvider] || DOH_TEMPLATES.cloudflare;
    app.commandLine.appendSwitch("dns-over-https-templates", template);
}
if (process.platform === "linux") {
    chromiumFeatures.push("WebRTCPipeWireCapturer");
}
if (chromiumFeatures.length > 0) {
    app.commandLine.appendSwitch("enable-features", chromiumFeatures.join(","));
}

const PLUGIN_LOAD_PRIORITY = ["profileStyle", "messageLogger", "modSettings", "mobileLayout", "pluginManager"];

function readEnabledPluginsJs() {
    if (!fs.existsSync(PLUGINS_DIR)) return "";
    const dirs = fs
        .readdirSync(PLUGINS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .sort((a, b) => {
            const ia = PLUGIN_LOAD_PRIORITY.indexOf(a.name);
            const ib = PLUGIN_LOAD_PRIORITY.indexOf(b.name);
            if (ia !== -1 || ib !== -1) {
                return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
            }
            return a.name.localeCompare(b.name);
        });
    const chunks = [];
    for (const dir of dirs) {
        const entry = path.join(PLUGINS_DIR, dir.name, "index.js");
        if (fs.existsSync(entry)) {
            const safeName = JSON.stringify(dir.name);
            chunks.push(`/* plugin: ${dir.name} */\n;(() => {\n  try {\n${fs.readFileSync(entry, "utf8")}\n  } catch (err) {\n    console.error("[Would Discord] Plugin error (" + ${safeName} + "):", err);\n  }\n})();`);
        }
    }
    return chunks.join("\n\n");
}

function readEnabledThemesCss() {
    if (!fs.existsSync(THEMES_DIR)) return "";
    const files = fs
        .readdirSync(THEMES_DIR)
        .filter((f) => f.endsWith(".css"))
        .sort((a, b) => (a === "core.css" ? -1 : b === "core.css" ? 1 : a.localeCompare(b)));
    return files
        .map((f) => `/* ${f} */\n` + fs.readFileSync(path.join(THEMES_DIR, f), "utf8"))
        .join("\n\n");
}

function listModAssets() {
    const themes = fs.existsSync(THEMES_DIR)
        ? fs.readdirSync(THEMES_DIR).filter((f) => f.endsWith(".css"))
        : [];
    const plugins = fs.existsSync(PLUGINS_DIR)
        ? fs.readdirSync(PLUGINS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
        : [];
    return { themes, plugins };
}

async function applySessionProxy(directMode) {
    if (directMode) {
        await session.defaultSession.setProxy({ mode: "direct" });
        return;
    }
    if (!proxyServer) return;
    const proxyUrl = `127.0.0.1:${proxyServer.port}`;
    await session.defaultSession.setProxy({
        proxyRules: `http=${proxyUrl};https=${proxyUrl}`,
        proxyBypassRules: "localhost,127.0.0.1"
    });
}

function escapeHtmlBasic(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function clearLoadTimers() {
    if (retryLoadTimer) {
        clearTimeout(retryLoadTimer);
        retryLoadTimer = null;
    }
    if (loadWatchdogTimer) {
        clearTimeout(loadWatchdogTimer);
        loadWatchdogTimer = null;
    }
    if (emptyMountTimer) {
        clearTimeout(emptyMountTimer);
        emptyMountTimer = null;
    }
}

const ALLOWED_RECOVERY_THEMES = new Set([
    "catppuccinMocha",
    "nord",
    "amoled",
    "liquidGlass",
    "viceCity",
    "fluent",
    "material3",
    "off"
]);

function readRecoveryAppearance(settings) {
    let uiTheme = "off";
    let accentColor = "";
    let borderRadius = 16;
    try {
        if (fs.existsSync(PROFILE_STYLE_FILE) && fs.statSync(PROFILE_STYLE_FILE).size <= MAX_PROFILE_STYLE_BYTES) {
            const parsed = JSON.parse(fs.readFileSync(PROFILE_STYLE_FILE, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                if (typeof parsed.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(parsed.accentColor.trim())) {
                    accentColor = parsed.accentColor.trim().toLowerCase();
                }
                if (typeof parsed.theme === "string" && ALLOWED_RECOVERY_THEMES.has(parsed.theme)) {
                    uiTheme = parsed.theme;
                }
                if (parsed.borderRadius !== null && parsed.borderRadius !== undefined && parsed.borderRadius !== "") {
                    const br = Number(parsed.borderRadius);
                    if (Number.isFinite(br)) {
                        borderRadius = Math.min(24, Math.max(0, Math.round(br)));
                    }
                }
            }
        }
    } catch {
        // ignore unreadable profile-style.json on boot
    }
    if (uiTheme === "off" && Array.isArray(settings?.enabledThemes)) {
        for (const raw of settings.enabledThemes) {
            const name = String(raw || "").replace(/\.css$/i, "");
            if (ALLOWED_RECOVERY_THEMES.has(name) && name !== "off") {
                uiTheme = name;
                break;
            }
        }
    }
    return { uiTheme, accentColor, borderRadius };
}

async function buildRecoveryStatePayload() {
    const settings = loadUserSettings();
    const alive = await isZapretAlive().catch(() => false);
    const appearance = readRecoveryAppearance(settings);
    return {
        ...fallbackViewState,
        version: APP_VERSION_DESKTOP,
        platformOs: process.platform,
        engineName: VOICE_ENGINE_NAME,
        voiceActive: alive,
        dohProvider: getDohProvider(),
        proxyEngine: proxyServer?.engine || "js-tls-split",
        tlsSplitMode: proxyServer?.getTlsSplitMode?.() || settings.tlsSplitMode || "sni_record",
        proxyPort: proxyServer?.port && proxyServer?.isTlsSplitEnabled?.() ? proxyServer.port : null,
        disableGpu: disableGpuBoot || Boolean(settings.disableGpu),
        lastVoiceError: lastVoiceError || "",
        uiTheme: appearance.uiTheme,
        accentColor: appearance.accentColor,
        borderRadius: appearance.borderRadius
    };
}

let APP_VERSION_DESKTOP = "0.7.14";
try {
    APP_VERSION_DESKTOP = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || APP_VERSION_DESKTOP;
} catch {}

function showStatusPage(title, detail, options = {}) {
    fallbackViewState = {
        mode: options.mode || "loading",
        title: String(title || "Подключение к Discord..."),
        detail: String(detail || ""),
        errorText: String(options.errorText || "")
    };
    if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve();
    const curUrl = mainWindow.webContents.getURL() || "";
    if (isLocalFallbackUrl(curUrl)) {
        buildRecoveryStatePayload()
            .then((payload) => {
                if (mainWindow && !mainWindow.isDestroyed() && isLocalFallbackUrl(mainWindow.webContents.getURL())) {
                    mainWindow.webContents.send("would:recovery-update", payload);
                }
            })
            .catch(() => {});
        return Promise.resolve();
    }
    return mainWindow.loadFile(FALLBACK_HTML_PATH).catch(() => {});
}

function explainNetError(code, desc) {
    const hints = {
        [-7]: "Таймаут соединения — провайдер режет трафик или недоступен DoH. Попробуй Multi-Record или включи системный обход.",
        [-100]: "Соединение закрыто сервером или ТСПУ (ERR_CONNECTION_CLOSED). Попробуй Multi-Record или системный обход.",
        [-101]: "Соединение сброшено (ERR_CONNECTION_RESET) — классическая блокировка DPI. Включи Multi-Record или системный обход.",
        [-102]: "Соединение отклонено (ERR_CONNECTION_REFUSED).",
        [-105]: "Не удалось разрешить домен (ERR_NAME_NOT_RESOLVED). Попробуй сменить DoH (Cloudflare / Google / Quad9).",
        [-106]: "Нет подключения к интернету (ERR_INTERNET_DISCONNECTED).",
        [-118]: "Таймаут ответа от Discord (ERR_CONNECTION_TIMED_OUT). Включи системный обход или смени стратегию.",
        [-130]: "Ошибка локального прокси (ERR_PROXY_CONNECTION_FAILED)."
    };
    const extra = hints[code] || "Проверь интернет, смени DoH / TLS-Split или включи системный обход.";
    return `Код ${code}${desc ? ` (${desc})` : ""}. ${extra}`;
}

function startDiscordLoadWithWatchdog() {
    if (appClosing || !mainWindow || mainWindow.isDestroyed()) return;
    if (loadWatchdogTimer) {
        clearTimeout(loadWatchdogTimer);
        loadWatchdogTimer = null;
    }
    if (emptyMountTimer) {
        clearTimeout(emptyMountTimer);
        emptyMountTimer = null;
    }
    loadWatchdogTimer = setTimeout(() => {
        loadWatchdogTimer = null;
        if (appClosing || !mainWindow || mainWindow.isDestroyed()) return;
        const cur = mainWindow.webContents.getURL() || "";
        if (!isTrustedDiscordUrl(cur) && !voiceStarting) {
            appendDesktopLog(`Load watchdog fired (url=${cur || "empty"})`);
            showStatusPage(
                "Не удалось открыть Discord",
                "Подключение зависло (возможно, провайдер режет TLS или DoH). Переключи TLS-Split на Multi-Record или включи системный обход ниже.",
                { mode: "error", errorText: lastLoadErrorText || "Таймаут загрузки https://discord.com/app (12 с)." }
            );
        }
    }, 12_000);
    mainWindow.loadURL("https://discord.com/app").catch((err) => {
        appendDesktopLog(`loadURL rejected: ${err?.message || err}`);
    });
}

function scheduleEmptyMountCheck(attempt = 1) {
    if (appClosing || !mainWindow || mainWindow.isDestroyed()) return;
    if (emptyMountTimer) clearTimeout(emptyMountTimer);
    const delayMs = attempt === 1 ? 9000 : 8000;
    emptyMountTimer = setTimeout(async () => {
        emptyMountTimer = null;
        if (appClosing || !mainWindow || mainWindow.isDestroyed()) return;
        const cur = mainWindow.webContents.getURL() || "";
        if (!isTrustedDiscordUrl(cur)) return;
        try {
            const hasContent = await mainWindow.webContents.executeJavaScript(
                "Boolean(document.body && ((document.getElementById('app-mount') && document.getElementById('app-mount').childElementCount > 0) || (document.body.innerText && document.body.innerText.trim().length > 20)))",
                false
            );
            if (!hasContent) {
                if (attempt < 2) {
                    scheduleEmptyMountCheck(2);
                    return;
                }
                appendDesktopLog(`Empty #app-mount detected on ${cur}`);
                showStatusPage(
                    "Discord загрузился пустым (тёмный экран)",
                    "HTML открылся, но скрипты или CDN Discord не прогрузились. Переключись на Multi-Record, смени DoH или включи системный обход.",
                    { mode: "error", errorText: "Пустой интерфейс Discord (#app-mount пуст через 17 с)." }
                );
            }
        } catch (err) {
            appendDesktopLog(`Empty mount check failed: ${err?.message || err}`);
        }
    }, delayMs);
}

function scheduleDiscordRetry(delayMs = 3500) {
    if (appClosing || retryLoadTimer) return;
    retryLoadTimer = setTimeout(() => {
        retryLoadTimer = null;
        if (!appClosing && mainWindow && !mainWindow.isDestroyed() && !isTrustedDiscordUrl(mainWindow.webContents.getURL())) {
            startDiscordLoadWithWatchdog();
        }
    }, delayMs);
}

async function createMainWindow() {
    const initialSettings = loadUserSettings();
    const smokeTest = process.argv.includes("--smoke-test");
    const smokeTestFallback = process.argv.includes("--smoke-test-fallback");
    const zapretAlreadyAlive = smokeTest ? await isZapretAlive() : false;
    appendDesktopLog(`Startup: platform=${process.platform} arch=${process.arch} electron=${process.versions.electron} version=${APP_VERSION_DESKTOP} disableGpu=${disableGpuBoot}`);
    const proxyOpts = {
        splitAllHttps: false,
        tlsSplitEnabled: !zapretAlreadyAlive,
        tlsSplitMode: initialSettings.tlsSplitMode === "multi_record" ? "multi_record" : "sni_record"
    };
    proxyServer = await startRustProxyIfAvailable(proxyOpts);
    if (!proxyServer) {
        proxyServer = await startTlsSplitProxy(proxyOpts);
    }
    const proxyEngine = proxyServer.engine || "js-tls-split";
    appendDesktopLog(`Proxy listening on 127.0.0.1:${proxyServer.port} (engine=${proxyEngine}, tlsSplit=${proxyServer.isTlsSplitEnabled()}, mode=${proxyServer.getTlsSplitMode()})`);
    await applySessionProxy(zapretAlreadyAlive);

    const allowedPermissions = new Set(["media", "mediaKeySystem", "notifications", "clipboard-sanitized-write", "fullscreen"]);
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        const reqUrl = details?.requestingUrl || wc?.getURL?.() || "";
        callback(allowedPermissions.has(permission) && isTrustedDiscordUrl(reqUrl));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
        const checkUrl = requestingOrigin || wc?.getURL?.() || "";
        return allowedPermissions.has(permission) && isTrustedDiscordUrl(checkUrl);
    });

    const userSettings = loadUserSettings();
    const iconPath = resolveAppIconPath(userSettings.appIcon);
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 940,
        minHeight: 600,
        show: !(smokeTest || smokeTestFallback),
        title: "Would Discord",
        icon: iconPath ? nativeImage.createFromPath(iconPath) : undefined,
        backgroundColor: "#141218",
        autoHideMenuBar: true,
        webPreferences: {
            preload: PRELOAD_PATH,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });

    mainWindow.webContents.on("console-message", (ev, legacyLevel, legacyMessage) => {
        const isObj = ev && typeof ev === "object" && "level" in ev;
        const level = isObj ? ev.level : legacyLevel;
        const message = isObj ? ev.message : legacyMessage;
        if (level === "error" || (typeof level === "number" && level >= 3)) {
            appendDesktopLog(`Renderer console error: ${String(message || "").slice(0, 300)}`);
        }
    });

    mainWindow.webContents.on("will-attach-webview", (ev) => {
        ev.preventDefault();
    });

    // Ensure Chromium WebRTC sends UDP directly instead of restricting to HTTP proxy
    try {
        mainWindow.webContents.setWebRTCIPHandlingPolicy("default_public_and_private_interfaces");
    } catch {
        // Ignore if unsupported
    }

    // Spoof standard desktop User-Agent so Discord serves full desktop web app cleanly
    const ua = mainWindow.webContents.getUserAgent().replace(/Electron\/[^\s]+\s?/g, "");
    mainWindow.webContents.setUserAgent(ua);

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        const safeExternal = parseExternalHttpUrl(url, true);
        if (safeExternal) {
            shell.openExternal(safeExternal).catch(() => {});
        }
        return { action: "deny" };
    });

    mainWindow.webContents.on("will-navigate", (ev, navUrl) => {
        if (ev.frame && ev.frame !== mainWindow.webContents.mainFrame) return;
        if (isLocalFallbackUrl(navUrl)) return;
        if (!isTrustedDiscordUrl(navUrl)) {
            ev.preventDefault();
            const safeExternal = parseExternalHttpUrl(navUrl, false);
            if (safeExternal) shell.openExternal(safeExternal).catch(() => {});
        }
    });

    mainWindow.webContents.on("render-process-gone", (_ev, details) => {
        if (appClosing || mainWindow.isDestroyed()) return;
        appendDesktopLog(`Renderer gone: ${details?.reason} exit=${details?.exitCode}`);
        console.error("[Would Discord] Renderer gone:", details?.reason);
        showStatusPage(
            "Перезапуск интерфейса...",
            "Окно Discord неожиданно закрылось (" + String(details?.reason || "сбой") + "). Попробуй «Безопасный режим GPU», если ошибка повторяется.",
            { mode: "error", errorText: `Renderer gone: ${details?.reason || "unknown"} (code=${details?.exitCode ?? "?"})` }
        );
    });

    mainWindow.webContents.on("will-redirect", (ev, navUrl) => {
        if (ev.frame && ev.frame !== mainWindow.webContents.mainFrame) return;
        if (!isTrustedDiscordUrl(navUrl)) {
            ev.preventDefault();
        }
    });

    mainWindow.webContents.on("did-finish-load", async () => {
        const loadedUrl = mainWindow.webContents.getURL();
        appendDesktopLog(`did-finish-load: ${loadedUrl}`);
        if (isTrustedDiscordUrl(loadedUrl)) {
            lastLoadErrorText = "";
            if (retryLoadTimer) {
                clearTimeout(retryLoadTimer);
                retryLoadTimer = null;
            }
            if (loadWatchdogTimer) {
                clearTimeout(loadWatchdogTimer);
                loadWatchdogTimer = null;
            }
            const css = readEnabledThemesCss();
            if (css) {
                await mainWindow.webContents.insertCSS(css).catch(() => {});
            }
            const js = readEnabledPluginsJs();
            if (js) {
                await mainWindow.webContents.executeJavaScript(js, true).catch((err) => {
                    console.error("[Would Discord] Plugin inject error:", err?.message || err);
                    appendDesktopLog(`Plugin inject error: ${err?.message || err}`);
                });
            }
            if (!smokeTest && !smokeTestFallback) {
                scheduleEmptyMountCheck(1);
            }
        }
        if (smokeTestFallback && isLocalFallbackUrl(loadedUrl)) {
            const ok = await mainWindow.webContents.executeJavaScript(
                "Boolean(window.WouldRecovery && document.getElementById('retryBtn') && document.getElementById('voiceBtn'))",
                false
            );
            if (!ok) {
                console.error("[Would Discord] Fallback smoke test FAIL: bridge or DOM missing");
                app.exit(1);
                return;
            }
            const st = await mainWindow.webContents.executeJavaScript("window.WouldRecovery.getState()", false);
            console.log("[Would Discord] Fallback smoke test OK:", JSON.stringify({ engine: st.engineName, platform: st.platformOs, proxyPort: st.proxyPort }));
            app.quit();
            return;
        }
        if (smokeTest) {
            console.log("[Would Discord] Smoke test OK:", loadedUrl, "| title:", mainWindow.getTitle());
            app.quit();
        }
    });

    if (smokeTestFallback) {
        await showStatusPage(
            "Подключение к Discord...",
            "Проверка локального экрана восстановления.",
            { mode: "loading" }
        );
    } else if (smokeTest) {
        mainWindow.webContents.on("did-fail-load", (_ev, code, desc, url) => {
            console.error("[Would Discord] Smoke test FAIL:", code, desc, url);
            app.exit(1);
        });
        await mainWindow.loadURL("https://discord.com/app").catch((err) => {
            console.error("[Would Discord] Smoke test load error:", err?.message || err);
            app.exit(1);
        });
    } else {
        mainWindow.webContents.on("did-fail-load", (_ev, code, desc, url, isMainFrame) => {
            if (!isMainFrame || code === -3) return;
            if (isLocalFallbackUrl(url)) return;
            const text = explainNetError(code, desc);
            lastLoadErrorText = text;
            appendDesktopLog(`did-fail-load: ${code} ${desc} ${url}`);
            console.error("[Would Discord] Load failed:", code, desc, url);
            if (loadWatchdogTimer) {
                clearTimeout(loadWatchdogTimer);
                loadWatchdogTimer = null;
            }
            const title = voiceStarting ? "Запускаем системный обход..." : "Не удалось подключиться к Discord";
            const detail = voiceStarting
                ? `Поднимаю ${VOICE_ENGINE_NAME}, после запуска Discord откроется автоматически.`
                : "Выбери Multi-Record, смени DoH или включи системный обход голоса + TCP прямо здесь.";
            showStatusPage(title, detail, { mode: voiceStarting ? "loading" : "error", errorText: text });
        });

        if (userSettings.voiceBypassEnabled) {
            await showStatusPage(
                "Запуск обхода Would Discord...",
                `Поднимаю движок голоса и TCP (${VOICE_ENGINE_NAME}), затем автоматически открою Discord.`,
                { mode: "loading" }
            );
        } else {
            // Paint an instant loading card so Linux/Windows never shows a blank dark screen while Discord connects
            await showStatusPage(
                "Подключение к Discord...",
                "Запускаем встроенный DoH + TLS-Split прокси. Если загрузка затянется — здесь появятся кнопки обхода и диагностики.",
                { mode: "loading" }
            );
            setTimeout(() => startDiscordLoadWithWatchdog(), 120);
        }
    }
}

async function enableVoiceBypass(strategyId) {
    if (voiceStarting) {
        throw new Error("Обход голоса уже запускается, подождите...");
    }
    const settings = loadUserSettings();
    const chosenStrategy = getZapretStrategy(strategyId || settings.zapretStrategy).id;
    voiceStarting = true;
    lastVoiceError = null;
    try {
        if (voiceEngine) {
            await voiceEngine.stop().catch(() => {});
            voiceEngine = null;
            await new Promise((r) => setTimeout(r, 600));
        }
        const binDir = await ensureZapretInstalled();
        const started = await startZapretWatcher(binDir, chosenStrategy);
        if (appClosing) {
            await started.stop().catch(() => {});
            return getVoiceStatus();
        }
        voiceEngine = started;
        proxyServer?.setTlsSplitEnabled(!voiceEngine.managesTcp);
        // When winws2 handles TCP+UDP at kernel driver level, switch Electron to direct mode
        // so WebRTC ICE/UDP/TURN does not route through the local HTTP proxy.
        await applySessionProxy(Boolean(voiceEngine.managesTcp));
        saveUserSettings({ voiceBypassEnabled: true, zapretStrategy: chosenStrategy });
        if (mainWindow && !mainWindow.isDestroyed() && !isTrustedDiscordUrl(mainWindow.webContents.getURL())) {
            startDiscordLoadWithWatchdog();
        }
        return getVoiceStatus();
    } catch (err) {
        lastVoiceError = err?.message || String(err);
        proxyServer?.setTlsSplitEnabled(true);
        await applySessionProxy(false).catch(() => {});
        throw err;
    } finally {
        voiceStarting = false;
    }
}

async function disableVoiceBypass() {
    lastVoiceError = null;
    if (voiceEngine) {
        await voiceEngine.stop().catch(() => {});
        voiceEngine = null;
        await new Promise((r) => setTimeout(r, 600));
    }
    proxyServer?.setTlsSplitEnabled(true);
    await applySessionProxy(false).catch(() => {});
    saveUserSettings({ voiceBypassEnabled: false });
    return getVoiceStatus();
}

function compareSemver(a, b) {
    const pa = String(a || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
        const va = pa[i] || 0;
        const vb = pb[i] || 0;
        if (va !== vb) return va > vb ? 1 : -1;
    }
    return 0;
}

async function getVoiceStatus() {
    const settings = loadUserSettings();
    const strategy = getZapretStrategy(settings.zapretStrategy);
    const alive = await isZapretAlive();
    return {
        active: alive,
        starting: voiceStarting,
        lastError: lastVoiceError,
        enabledOnBoot: Boolean(settings.voiceBypassEnabled),
        installed: Boolean(findZapretBinDir()),
        strategyId: strategy.id,
        engineName: VOICE_ENGINE_NAME,
        engineLabel: VOICE_ENGINE_LABEL,
        elevateHint: VOICE_ELEVATE_HINT,
        platformOs: process.platform,
        dohProvider: getDohProvider(),
        proxyEngine: proxyServer?.engine || "js-tls-split",
        tlsSplitMode: proxyServer?.getTlsSplitMode?.() || settings.tlsSplitMode || "sni_record",
        strategies: ZAPRET_STRATEGIES.map((s) => ({ id: s.id, name: s.name }))
    };
}

handleTrusted("would:get-mods", () => listModAssets());
handleTrusted("would:get-proxy-port", () => proxyServer?.port ?? null);
handleTrusted("would:set-tls-split-mode", (_ev, mode) => {
    const cleanMode = mode === "multi_record" ? "multi_record" : "sni_record";
    proxyServer?.setTlsSplitMode?.(cleanMode);
    saveUserSettings({ tlsSplitMode: cleanMode });
    return { ok: true, tlsSplitMode: cleanMode };
});
handleTrusted("would:set-doh-provider", (_ev, provider) => {
    const clean = setDohProvider(String(provider || "cloudflare"));
    proxyServer?.flushDnsCache?.();
    saveUserSettings({ dohProvider: clean });
    return { ok: true, dohProvider: clean };
});
handleTrusted("would:clear-doh-cache", () => {
    const cleared = clearDohCache();
    proxyServer?.flushDnsCache?.();
    return { ok: true, cleared };
});
handleTrusted("would:probe-network", async () => {
    const useProxy = Boolean(proxyServer?.port && proxyServer?.isTlsSplitEnabled?.());
    return probeDiscordConnectivity({
        proxyPort: useProxy ? proxyServer.port : null,
        timeoutMs: 4500
    });
});
handleTrusted("would:check-update", async () => {
    const pkg = readJsonSafe(path.join(ROOT, "package.json"));
    const currentVersion = String(pkg?.version || app.getVersion() || "0.0.0").replace(/^v/i, "");
    const releaseUrl = "https://api.github.com/repos/Roqovo/Would-Discord/releases/latest";
    const safeUrl = await resolveSafePublicHttpsUrl(releaseUrl);
    if (!safeUrl) {
        return { ok: false, currentVersion, error: "Не удалось проверить адрес обновлений" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const res = await fetch(safeUrl, {
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "WouldDiscord/1.0"
            },
            redirect: "error",
            signal: controller.signal
        });
        if (!res.ok) {
            return { ok: false, currentVersion, error: `GitHub HTTP ${res.status}` };
        }
        const rawJson = await readResponseTextBounded(res, 256 * 1024);
        if (!rawJson) {
            return { ok: false, currentVersion, error: "Ответ слишком большой" };
        }
        const json = JSON.parse(rawJson);
        const latestTag = typeof json?.tag_name === "string" ? json.tag_name.trim().slice(0, 32) : "";
        const htmlUrl = parseExternalHttpUrl(json?.html_url, false) || "https://github.com/Roqovo/Would-Discord/releases";
        if (!latestTag) {
            return { ok: false, currentVersion, error: "Релиз не найден" };
        }
        return {
            ok: true,
            currentVersion,
            latestVersion: latestTag.replace(/^v/i, ""),
            latestTag,
            hasUpdate: compareSemver(latestTag, currentVersion) > 0,
            url: htmlUrl
        };
    } catch (err) {
        return { ok: false, currentVersion, error: err?.message || "Сеть недоступна" };
    } finally {
        clearTimeout(timer);
    }
});
handleTrusted("would:get-voice-status", async () => getVoiceStatus());
handleTrusted("would:enable-voice", async (_ev, strategyId) => enableVoiceBypass(strategyId));
handleTrusted("would:disable-voice", async () => disableVoiceBypass());
handleTrusted("would:get-owner-state", (_ev, currentDiscordId) => getOwnerState(currentDiscordId));
handleTrusted("would:setup-owner", (_ev, payload) => {
    const existing = readOwnerFile();
    if (existing && !ownerUnlockedSession) {
        throw new Error("Владелец уже настроен. Сначала разблокируйте текущий PIN.");
    }
    const cleanPin = String(payload?.pin || "").trim();
    if (cleanPin.length < 4 || cleanPin.length > 64) {
        throw new Error("PIN должен быть от 4 до 64 символов");
    }
    const discordId = payload?.discordId ? String(payload.discordId).trim().slice(0, 64) : null;
    const salt = crypto.randomBytes(16).toString("hex");
    const record = {
        ownerId: discordId || null,
        salt,
        pinHash: hashPin(cleanPin, salt),
        ...(existing?.ghToken ? { ghToken: existing.ghToken } : {}),
        createdAt: new Date().toISOString()
    };
    writeFileAtomicSync(OWNER_FILE, JSON.stringify(record, null, 2));
    ownerUnlockedSession = true;
    failedPinAttempts = 0;
    pinLockoutUntil = 0;
    return getOwnerState(discordId);
});
handleTrusted("would:unlock-owner", (_ev, payload) => {
    const data = readOwnerFile();
    if (!data) throw new Error("Владелец ещё не настроен");
    const now = Date.now();
    if (now < pinLockoutUntil) {
        const waitSec = Math.ceil((pinLockoutUntil - now) / 1000);
        throw new Error(`Слишком много неверных попыток. Повторите через ${waitSec} с.`);
    }
    const candidate = hashPin(String(payload?.pin || "").trim(), data.salt);
    const candidateBuf = Buffer.from(candidate, "hex");
    const expectedBuf = Buffer.from(String(data.pinHash || ""), "hex");
    const ok = candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf);
    if (!ok) {
        failedPinAttempts += 1;
        if (failedPinAttempts >= 5) {
            pinLockoutUntil = Date.now() + 15_000;
            failedPinAttempts = 0;
        }
        throw new Error("Неверный PIN-код");
    }
    failedPinAttempts = 0;
    pinLockoutUntil = 0;
    ownerUnlockedSession = true;
    return getOwnerState(payload?.discordId);
});
handleTrusted("would:lock-owner", () => {
    ownerUnlockedSession = false;
    return { unlocked: false };
});
handleTrusted("would:open-devtools", () => {
    if (!ownerUnlockedSession) return false;
    mainWindow?.webContents.openDevTools({ mode: "detach" });
    return true;
});
handleTrusted("would:get-install-meta", () => ensureInstallMeta());
handleTrusted("would:get-badge-registry", () => getLocalBadgeRegistry());
handleTrusted("would:refresh-badge-registry", async () => refreshRemoteBadgeRegistry());
handleTrusted("would:set-owner-gh-token", (_ev, rawToken) => {
    if (!ownerUnlockedSession) {
        throw new Error("Требуется разблокировка Панели владельца");
    }
    const existing = readOwnerFile();
    if (!existing) throw new Error("Владелец ещё не настроен");
    const cleanToken = String(rawToken || "").trim();
    if (cleanToken && !/^(?:ghp_|github_pat_)[A-Za-z0-9_]{16,255}$/.test(cleanToken)) {
        throw new Error("Неверный формат токена GitHub (ожидается ghp_... или github_pat_...)");
    }
    const next = { ...existing };
    if (cleanToken) next.ghToken = cleanToken;
    else delete next.ghToken;
    writeFileAtomicSync(OWNER_FILE, JSON.stringify(next, null, 2));
    return getOwnerState(existing.ownerId);
});
handleTrusted("would:save-badge-registry", async (_ev, nextRegistry) => {
    if (!ownerUnlockedSession) {
        throw new Error("Требуется разблокировка Панели владельца");
    }
    const clean = sanitizeBadgeRegistry(nextRegistry);
    writeFileAtomicSync(LOCAL_BADGES_OVERRIDE_FILE, JSON.stringify(clean, null, 2));
    let syncResult = { status: "local", message: "Сохранено локально" };
    const owner = readOwnerFile();
    if (owner?.ghToken) {
        syncResult = await publishBadgesToGitHub(clean, owner.ghToken);
    }
    return { ...getLocalBadgeRegistry(), _sync: syncResult };
});

handleTrusted("would:get-app-icons", () => {
    const active = loadUserSettings().appIcon || "would-red";
    const icons = APP_ICON_DEFS.map((item) => {
        const p = path.join(ICONS_DIR, `${item.id}.png`);
        let dataUrl = "";
        try {
            if (fs.existsSync(p)) {
                dataUrl = `data:image/png;base64,${fs.readFileSync(p).toString("base64")}`;
            }
        } catch {
            // ignore missing icon
        }
        return { id: item.id, label: item.label, dataUrl };
    });
    return { active, icons };
});

handleTrusted("would:set-app-icon", (_ev, iconId) => {
    const valid = APP_ICON_DEFS.some((x) => x.id === iconId) ? iconId : "would-red";
    const iconPath = resolveAppIconPath(valid);
    if (iconPath && mainWindow) {
        try {
            mainWindow.setIcon(nativeImage.createFromPath(iconPath));
        } catch {
            // ignore platform icon quirks
        }
    }
    const cur = loadUserSettings();
    saveUserSettings({ ...cur, appIcon: valid });
    return { ok: true, active: valid };
});

handleTrusted("would:get-user-plugins", () => {
    const list = readJsonSafe(USER_PLUGINS_FILE);
    return Array.isArray(list) ? list : [];
});

handleTrusted("would:save-user-plugins", (_ev, list) => {
    const clean = Array.isArray(list)
        ? list
            .slice(0, MAX_USER_PLUGINS)
            .filter((p) => (
                p && typeof p === "object" && !Array.isArray(p) &&
                typeof p.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p.id.trim()) && !FORBIDDEN_KEYS.has(p.id) &&
                typeof p.name === "string" &&
                typeof p.code === "string" &&
                Buffer.byteLength(p.code, "utf8") <= MAX_USER_PLUGIN_BYTES
            ))
            .map((p) => ({
                id: p.id.trim().slice(0, 64),
                name: p.name.trim().slice(0, 64) || "Plugin",
                description: typeof p.description === "string" ? p.description.slice(0, 200) : "",
                enabled: Boolean(p.enabled),
                code: p.code,
                ...(typeof p.createdAt === "string" && p.createdAt.length <= 64 ? { createdAt: p.createdAt } : {})
            }))
        : [];
    writeFileAtomicSync(USER_PLUGINS_FILE, JSON.stringify(clean, null, 2));
    return clean;
});

function sanitizePlainObj(raw, depth = 0) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || depth > 4) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        if (typeof v === "string") out[k] = v.slice(0, 1024);
        else if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[k] = v;
        else if (v === null) out[k] = null;
        else if (Array.isArray(v)) {
            out[k] = v.slice(0, 64).map((item) => {
                if (typeof item === "string") return item.slice(0, 256);
                if (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) return item;
                if (item && typeof item === "object" && !Array.isArray(item)) return sanitizePlainObj(item, depth + 1);
                return null;
            }).filter((item) => item !== undefined);
        } else if (typeof v === "object") {
            out[k] = sanitizePlainObj(v, depth + 1);
        }
    }
    return out;
}

function sanitizeMessageLogAuthor(a) {
    if (!a || typeof a !== "object" || Array.isArray(a)) return null;
    const id = String(a.id || "").trim();
    const out = {
        id: /^\d{15,22}$/.test(id) ? id : "0",
        username: String(a.username || "Пользователь").trim().slice(0, 64) || "Пользователь",
        discriminator: String(a.discriminator || "0").trim().slice(0, 8) || "0",
        avatar: typeof a.avatar === "string" ? a.avatar.slice(0, 128) : null,
        bot: Boolean(a.bot)
    };
    if (typeof a.global_name === "string" && a.global_name.trim()) {
        out.global_name = a.global_name.trim().slice(0, 64);
    }
    return out;
}

function sanitizeMessageLogAttachments(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length && out.length < 6; i++) {
        const a = list[i];
        if (!a || typeof a !== "object" || Array.isArray(a)) continue;
        const url = parseExternalHttpUrl(a.url || a.proxy_url, false);
        if (!url || url.length > 512) continue;
        out.push({
            id: /^\d{15,22}$/.test(String(a.id || "")) ? String(a.id) : String(i + 1),
            filename: String(a.filename || "file").trim().slice(0, 120) || "file",
            size: Number.isFinite(Number(a.size)) && Number(a.size) >= 0 ? Math.min(Number(a.size), 2147483647) : 0,
            url,
            proxy_url: parseExternalHttpUrl(a.proxy_url, false) || url,
            ...(typeof a.content_type === "string" && a.content_type.length <= 64 ? { content_type: a.content_type } : {})
        });
    }
    return out;
}

function sanitizeMessageLogEntry(rec, kind) {
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
    const messageId = String(rec.messageId || "").trim();
    if (!/^\d{15,22}$/.test(messageId)) return null;
    const channelId = String(rec.channelId || "").trim();
    const authorName = String(rec.authorName || "Пользователь").trim().slice(0, 64) || "Пользователь";
    if (kind === "deleted") {
        const out = {
            channelId: /^\d{15,22}$/.test(channelId) ? channelId : "",
            messageId,
            authorName,
            content: String(rec.content || "").slice(0, 500),
            deletedAtMs: Number.isFinite(Number(rec.deletedAtMs)) ? Number(rec.deletedAtMs) : Date.now()
        };
        const cleanAtts = sanitizeMessageLogAttachments(rec.attachments);
        if (cleanAtts.length) {
            out.attachments = cleanAtts.map((a) => ({ filename: a.filename, url: a.url }));
        }
        if (rec.raw && typeof rec.raw === "object" && !Array.isArray(rec.raw)) {
            const rawCid = String(rec.raw.channel_id || out.channelId || "").trim();
            if (/^\d{15,22}$/.test(rawCid)) {
                out.raw = {
                    id: messageId,
                    channel_id: rawCid,
                    type: 0,
                    content: String(rec.raw.content || out.content || "").slice(0, 500),
                    timestamp: typeof rec.raw.timestamp === "string" ? rec.raw.timestamp.slice(0, 64) : new Date(out.deletedAtMs).toISOString(),
                    edited_timestamp: null,
                    tts: false,
                    mention_everyone: false,
                    mentions: [],
                    mention_roles: [],
                    attachments: sanitizeMessageLogAttachments(rec.raw.attachments),
                    embeds: [],
                    pinned: false,
                    author: sanitizeMessageLogAuthor(rec.raw.author) || {
                        id: "0",
                        username: authorName,
                        discriminator: "0",
                        avatar: null,
                        bot: false
                    }
                };
            }
        }
        return out;
    }
    return {
        channelId: /^\d{15,22}$/.test(channelId) ? channelId : "",
        messageId,
        authorName,
        oldContent: String(rec.oldContent || "").slice(0, 500),
        newContent: String(rec.newContent || "").slice(0, 500),
        editedAtMs: Number.isFinite(Number(rec.editedAtMs)) ? Number(rec.editedAtMs) : Date.now()
    };
}

function sanitizeProfileStyleConfig(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const validThemes = new Set(["material3", "liquidGlass", "fluent", "viceCity", "amoled", "catppuccinMocha", "nord", "off"]);
    const theme = typeof raw.theme === "string" && validThemes.has(raw.theme) ? raw.theme : "material3";
    const accentColor = typeof raw.accentColor === "string" && /^#[0-9a-f]{6}$/i.test(raw.accentColor.trim())
        ? raw.accentColor.trim().toLowerCase()
        : "";
    const customCss = typeof raw.customCss === "string" ? raw.customCss.slice(0, 32 * 1024) : "";
    const fontScaleRaw = Number(raw.fontScale);
    const fontScale = Number.isFinite(fontScaleRaw) ? Math.min(120, Math.max(85, Math.round(fontScaleRaw))) : 100;
    const blurRaw = Number(raw.blurStrength);
    const blurStrength = Number.isFinite(blurRaw) ? Math.min(32, Math.max(0, Math.round(blurRaw))) : 22;
    const radiusRaw = raw.borderRadius === null || raw.borderRadius === undefined || raw.borderRadius === "" ? NaN : Number(raw.borderRadius);
    const borderRadius = Number.isFinite(radiusRaw) ? Math.min(24, Math.max(0, Math.round(radiusRaw))) : null;
    const validDensities = new Set(["compact", "normal", "cozy"]);
    const chatDensity = typeof raw.chatDensity === "string" && validDensities.has(raw.chatDensity)
        ? raw.chatDensity
        : (raw.compactMode ? "compact" : "normal");
    const out = {
        enabled: raw.enabled !== false,
        showRegDate: raw.showRegDate !== false,
        showUserId: Boolean(raw.showUserId),
        noBlur: Boolean(raw.noBlur),
        noAnim: Boolean(raw.noAnim),
        compactMode: chatDensity === "compact",
        chatDensity,
        borderRadius,
        hideNitro: Boolean(raw.hideNitro),
        thinScrollbars: Boolean(raw.thinScrollbars),
        fontScale,
        blurStrength,
        customCss,
        theme,
        accentColor,
        everyone: sanitizePlainObj(raw.everyone),
        users: {},
        badgeDefs: Array.isArray(raw.badgeDefs)
            ? raw.badgeDefs.map(sanitizeBadgeEntry).filter(Boolean).slice(0, 64)
            : []
    };
    if (raw.users && typeof raw.users === "object" && !Array.isArray(raw.users)) {
        let count = 0;
        for (const [uid, val] of Object.entries(raw.users)) {
            if (count >= 128) break;
            if (FORBIDDEN_KEYS.has(uid) || (!SAFE_USER_KEY_RE.test(uid) && uid !== "@me")) continue;
            if (val && typeof val === "object" && !Array.isArray(val)) {
                out.users[uid] = sanitizePlainObj(val);
                count += 1;
            }
        }
    }
    return out;
}

handleTrusted("would:get-message-log", () => {
    const data = readJsonSafe(MESSAGE_LOG_FILE);
    return (data && typeof data === "object" && !Array.isArray(data)) ? data : null;
});

handleTrusted("would:save-message-log", (_ev, raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false };
    }
    const clean = {
        enabled: raw.enabled !== false,
        deletedMarker: typeof raw.deletedMarker === "string" ? raw.deletedMarker.trim().slice(0, 12) || "✕" : "✕",
        ignoredChannels: Array.isArray(raw.ignoredChannels)
            ? Array.from(new Set(raw.ignoredChannels.map((id) => String(id || "").trim()).filter((id) => /^\d{15,22}$/.test(id)))).slice(0, 100)
            : [],
        deletedIds: Array.isArray(raw.deletedIds)
            ? Array.from(new Set(raw.deletedIds.map((id) => String(id || "").trim()).filter((id) => /^\d{15,22}$/.test(id)))).slice(-2000)
            : [],
        deleted: Array.isArray(raw.deleted)
            ? raw.deleted.map((r) => sanitizeMessageLogEntry(r, "deleted")).filter(Boolean).slice(0, 200)
            : [],
        edits: Array.isArray(raw.edits)
            ? raw.edits.map((r) => sanitizeMessageLogEntry(r, "edit")).filter(Boolean).slice(0, 200)
            : []
    };
    let json = JSON.stringify(clean);
    if (Buffer.byteLength(json, "utf8") > MAX_MESSAGE_LOG_BYTES) {
        clean.deleted = clean.deleted.slice(0, 100);
        clean.edits = clean.edits.slice(0, 100);
        json = JSON.stringify(clean);
    }
    writeFileAtomicSync(MESSAGE_LOG_FILE, json);
    return { ok: true };
});

handleTrusted("would:get-profile-style", () => {
    const data = readJsonSafe(PROFILE_STYLE_FILE);
    return sanitizeProfileStyleConfig(data);
});

handleTrusted("would:save-profile-style", (_ev, raw) => {
    const clean = sanitizeProfileStyleConfig(raw);
    if (!clean) return { ok: false };
    const json = JSON.stringify(clean, null, 2);
    if (Buffer.byteLength(json, "utf8") > MAX_PROFILE_STYLE_BYTES) {
        throw new Error("Настройки профиля превышают допустимый размер");
    }
    writeFileAtomicSync(PROFILE_STYLE_FILE, json);
    return { ok: true };
});

handleTrusted("would:reset-profile-style", () => {
    try {
        if (fs.existsSync(PROFILE_STYLE_FILE)) fs.unlinkSync(PROFILE_STYLE_FILE);
    } catch {
        // ignore missing file
    }
    return { ok: true };
});

handleTrusted("would:open-external", (_ev, rawUrl) => {
    const safeExternal = parseExternalHttpUrl(rawUrl, true);
    if (safeExternal) {
        shell.openExternal(safeExternal).catch(() => {});
        return true;
    }
    return false;
});

// Safe recovery IPC channels (strictly restricted to local fallback.html only)
handleRecovery("would:recovery-state", async () => buildRecoveryStatePayload());
handleRecovery("would:recovery-retry", () => {
    startDiscordLoadWithWatchdog();
    return { ok: true };
});
handleRecovery("would:recovery-set-doh", (_ev, provider) => {
    const clean = setDohProvider(String(provider || "cloudflare"));
    proxyServer?.flushDnsCache?.();
    saveUserSettings({ dohProvider: clean });
    return { ok: true, dohProvider: clean };
});
handleRecovery("would:recovery-set-tls-mode", (_ev, mode) => {
    const cleanMode = mode === "multi_record" ? "multi_record" : "sni_record";
    proxyServer?.setTlsSplitMode?.(cleanMode);
    saveUserSettings({ tlsSplitMode: cleanMode });
    return { ok: true, tlsSplitMode: cleanMode };
});
handleRecovery("would:recovery-enable-voice", async () => enableVoiceBypass());
handleRecovery("would:recovery-disable-voice", async () => disableVoiceBypass());
handleRecovery("would:recovery-probe", async () => {
    const useProxy = Boolean(proxyServer?.port && proxyServer?.isTlsSplitEnabled?.());
    return probeDiscordConnectivity({
        proxyPort: useProxy ? proxyServer.port : null,
        timeoutMs: 4500
    });
});
handleRecovery("would:recovery-diagnostics", async () => {
    const settings = loadUserSettings();
    const linuxDiag = process.platform === "linux" ? await getLinuxDiagnostics().catch(() => null) : null;
    const payload = {
        app: "Would Discord",
        version: APP_VERSION_DESKTOP,
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        engine: VOICE_ENGINE_NAME,
        dohProvider: getDohProvider(),
        proxyEngine: proxyServer?.engine || "js-tls-split",
        tlsSplitMode: proxyServer?.getTlsSplitMode?.() || settings.tlsSplitMode || "sni_record",
        disableGpu: disableGpuBoot || Boolean(settings.disableGpu),
        lastLoadError: lastLoadErrorText || null,
        lastVoiceError: lastVoiceError || null,
        desktopLogPath: DESKTOP_LOG_FILE,
        recentLogs: recentDesktopLogs.slice(-15),
        ...(linuxDiag ? { linux: linuxDiag } : {})
    };
    return JSON.stringify(payload, null, 2);
});
handleRecovery("would:recovery-toggle-gpu", () => {
    const next = !(disableGpuBoot || Boolean(loadUserSettings().disableGpu));
    saveUserSettings({ disableGpu: next });
    const relaunchArgs = process.argv.slice(1).filter((a) => a !== "--wd-disable-gpu" && a !== "--wd-gpu-relaunch");
    if (next) relaunchArgs.push("--wd-disable-gpu");
    app.relaunch({ args: relaunchArgs });
    app.exit(0);
    return { ok: true, disableGpu: next };
});
handleRecovery("would:recovery-open-devtools", () => {
    mainWindow?.webContents.openDevTools({ mode: "detach" });
    return true;
});

const isSmokeTestMode = process.argv.includes("--smoke-test") || process.argv.includes("--smoke-test-fallback");
if (isSmokeTestMode) {
    app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "wd-smoke-")));
}
const hasSingleInstanceLock = isSmokeTestMode ? true : app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
    app.quit();
} else {
    app.on("second-instance", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.on("web-contents-created", (_ev, wc) => {
        wc.on("will-attach-webview", (e) => e.preventDefault());
    });

    app.on("child-process-gone", (_ev, details) => {
        if (details?.type === "GPU" && details.reason !== "clean-exit") {
            gpuCrashCount += 1;
            appendDesktopLog(`GPU process gone: reason=${details.reason} exit=${details.exitCode} count=${gpuCrashCount}`);
            if (
                process.platform === "linux" &&
                gpuCrashCount >= 2 &&
                !disableGpuBoot &&
                !process.argv.includes("--wd-gpu-relaunch") &&
                !isSmokeTestMode
            ) {
                saveUserSettings({ disableGpu: true });
                appendDesktopLog("Auto-relaunching with --wd-disable-gpu after repeated Linux GPU crashes.");
                app.relaunch({ args: [...process.argv.slice(1), "--wd-gpu-relaunch", "--wd-disable-gpu"] });
                app.exit(0);
            }
        }
    });

    app.whenReady().then(async () => {
        ensureInstallMeta();
        const settings = loadUserSettings();
        await createMainWindow();
        refreshRemoteBadgeRegistry().catch(() => {});
        if (settings.voiceBypassEnabled && !isSmokeTestMode) {
            enableVoiceBypass(settings.zapretStrategy)
                .catch((err) => {
                    const errMsg = err?.message || String(err);
                    console.error("[Would Discord] Voice bypass failed on boot:", errMsg);
                    appendDesktopLog(`Voice bypass failed on boot: ${errMsg}`);
                    proxyServer?.setTlsSplitEnabled(true);
                    if (mainWindow && !mainWindow.isDestroyed() && !isTrustedDiscordUrl(mainWindow.webContents.getURL())) {
                        showStatusPage(
                            `Не удалось запустить ${VOICE_ENGINE_NAME}`,
                            "Можно открыть Discord через встроенный DoH + TLS-Split или попробовать запустить системный обход снова.",
                            { mode: "error", errorText: errMsg }
                        );
                    }
                });
        }

        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createMainWindow().catch(console.error);
            }
        });
    });

    const gracefulShutdown = async () => {
        if (appClosing) return;
        appClosing = true;
        clearLoadTimers();
        if (voiceEngine) {
            await voiceEngine.stop().catch(() => {});
            voiceEngine = null;
        }
        if (proxyServer) {
            await proxyServer.close().catch(() => {});
            proxyServer = null;
        }
        if (process.platform !== "darwin") {
            app.quit();
        }
    };

    app.on("window-all-closed", gracefulShutdown);
    if (process.platform === "linux") {
        process.once("SIGINT", () => { gracefulShutdown().finally(() => process.exit(0)); });
        process.once("SIGTERM", () => { gracefulShutdown().finally(() => process.exit(0)); });
    }
}
