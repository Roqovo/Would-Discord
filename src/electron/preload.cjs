const { contextBridge, ipcRenderer } = require("electron");

/**
 * Exposes safe mod bridge to renderer for themes, plugins,
 * voice UDP bypass controls, badge registry, and local Owner Panel authentication.
 */
contextBridge.exposeInMainWorld("WouldDiscord", {
    version: "0.7.19",
    platform: "desktop",
    getMods: () => ipcRenderer.invoke("would:get-mods"),
    getProxyPort: () => ipcRenderer.invoke("would:get-proxy-port"),
    setTlsSplitMode: (mode) => ipcRenderer.invoke("would:set-tls-split-mode", mode),
    setDohProvider: (provider) => ipcRenderer.invoke("would:set-doh-provider", provider),
    clearDohCache: () => ipcRenderer.invoke("would:clear-doh-cache"),
    probeNetwork: () => ipcRenderer.invoke("would:probe-network"),
    checkUpdate: () => ipcRenderer.invoke("would:check-update"),
    getVoiceStatus: () => ipcRenderer.invoke("would:get-voice-status"),
    enableVoice: (strategyId) => ipcRenderer.invoke("would:enable-voice", strategyId),
    disableVoice: () => ipcRenderer.invoke("would:disable-voice"),
    getOwnerState: (discordId) => ipcRenderer.invoke("would:get-owner-state", discordId),
    setupOwner: (payload) => ipcRenderer.invoke("would:setup-owner", payload),
    unlockOwner: (payload) => ipcRenderer.invoke("would:unlock-owner", payload),
    lockOwner: () => ipcRenderer.invoke("would:lock-owner"),
    setOwnerGhToken: (token) => ipcRenderer.invoke("would:set-owner-gh-token", token),
    openDevTools: () => ipcRenderer.invoke("would:open-devtools"),
    getInstallMeta: () => ipcRenderer.invoke("would:get-install-meta"),
    getBadgeRegistry: () => ipcRenderer.invoke("would:get-badge-registry"),
    refreshBadgeRegistry: () => ipcRenderer.invoke("would:refresh-badge-registry"),
    saveBadgeRegistry: (registry) => ipcRenderer.invoke("would:save-badge-registry", registry),
    getAppIcons: () => ipcRenderer.invoke("would:get-app-icons"),
    setAppIcon: (iconId) => ipcRenderer.invoke("would:set-app-icon", iconId),
    getUserPlugins: () => ipcRenderer.invoke("would:get-user-plugins"),
    saveUserPlugins: (list) => ipcRenderer.invoke("would:save-user-plugins", list),
    getMessageLog: () => ipcRenderer.invoke("would:get-message-log"),
    saveMessageLog: (data) => ipcRenderer.invoke("would:save-message-log", data),
    getProfileStyle: () => ipcRenderer.invoke("would:get-profile-style"),
    saveProfileStyle: (cfg) => ipcRenderer.invoke("would:save-profile-style", cfg),
    resetProfileStyle: () => ipcRenderer.invoke("would:reset-profile-style"),
    openExternal: (url) => ipcRenderer.invoke("would:open-external", url)
});

window.addEventListener("DOMContentLoaded", () => {
    document.documentElement.dataset.wouldDiscord = "1";
});

// Safe minimal recovery bridge exposed ONLY on the local file:// fallback page.
// The main process strictly enforces exact FALLBACK_HTML_PATH match on every channel.
if (typeof location !== "undefined" && location.protocol === "file:") {
    contextBridge.exposeInMainWorld("WouldRecovery", {
        getState: () => ipcRenderer.invoke("would:recovery-state"),
        retryLoad: () => ipcRenderer.invoke("would:recovery-retry"),
        setDohProvider: (provider) => ipcRenderer.invoke("would:recovery-set-doh", provider),
        setTlsSplitMode: (mode) => ipcRenderer.invoke("would:recovery-set-tls-mode", mode),
        enableVoice: () => ipcRenderer.invoke("would:recovery-enable-voice"),
        disableVoice: () => ipcRenderer.invoke("would:recovery-disable-voice"),
        probeNetwork: () => ipcRenderer.invoke("would:recovery-probe"),
        getDiagnosticsText: () => ipcRenderer.invoke("would:recovery-diagnostics"),
        toggleGpuAndRestart: () => ipcRenderer.invoke("would:recovery-toggle-gpu"),
        openDevTools: () => ipcRenderer.invoke("would:recovery-open-devtools"),
        onUpdate: (cb) => {
            if (typeof cb !== "function") return () => {};
            const handler = (_ev, data) => cb(data);
            ipcRenderer.on("would:recovery-update", handler);
            return () => ipcRenderer.removeListener("would:recovery-update", handler);
        }
    });
}
