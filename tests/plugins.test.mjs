import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { writeFileAtomicSync } from "../src/launcher/bootstrap.mjs";
import { startTlsSplitProxy } from "../src/network/tls-split-proxy.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function createFakeElement(tag, attrs = {}) {
    const styleMap = new Map();
    const classSet = new Set(String(attrs.className || "").split(/\s+/).filter(Boolean));
    const el = {
        tagName: tag.toUpperCase(),
        id: attrs.id || "",
        get className() { return Array.from(classSet).join(" "); },
        set className(v) {
            classSet.clear();
            String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
        },
        classList: {
            add: (...cs) => cs.forEach((c) => classSet.add(c)),
            remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
            toggle: (c, force) => {
                const next = force === undefined ? !classSet.has(c) : Boolean(force);
                if (next) classSet.add(c); else classSet.delete(c);
                return next;
            },
            contains: (c) => classSet.has(c)
        },
        addEventListener() {},
        removeEventListener() {},
        textContent: attrs.textContent || "",
        title: "",
        dataset: {},
        attrs: {},
        children: [],
        parentElement: null,
        style: {
            setProperty: (k, v) => styleMap.set(k, String(v)),
            getPropertyValue: (k) => styleMap.get(k) || "",
            removeProperty: (k) => styleMap.delete(k)
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        removeAttribute(k) { delete this.attrs[k]; },
        appendChild(ch) { ch.parentElement = this; this.children.push(ch); return ch; },
        insertAdjacentElement(_pos, ch) {
            if (this.parentElement) {
                ch.parentElement = this.parentElement;
                this.parentElement.children.push(ch);
            }
        },
        remove() {
            if (this.parentElement) {
                this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
            }
        },
        querySelector(sel) {
            for (const c of this.children) {
                if (sel.startsWith(".") && c.classList.contains(sel.slice(1))) return c;
                if (sel.includes("username_") && c.className.includes("username_")) return c;
                if (sel.includes("messageContent_") && c.className.includes("messageContent_")) return c;
                if (sel.includes("contents_") && c.className.includes("contents_")) return c;
                const nested = c.querySelector(sel);
                if (nested) return nested;
            }
            return null;
        },
        querySelectorAll(sel) {
            const out = [];
            for (const c of this.children) {
                if (sel.includes(".wd-ml-del-badge") && c.classList.contains("wd-ml-del-badge")) out.push(c);
                if (sel.includes(".wd-ml-edit-note") && c.classList.contains("wd-ml-edit-note")) out.push(c);
                if (sel.includes("[data-wd-deleted]") && c.attrs["data-wd-deleted"]) out.push(c);
                if (sel.includes("[data-wd-edited]") && c.attrs["data-wd-edited"]) out.push(c);
                out.push(...c.querySelectorAll(sel));
            }
            return out;
        },
        cloneNode() {
            const clone = createFakeElement(this.tagName, { id: this.id, className: this.className, textContent: this.textContent });
            clone.children = this.children.map((ch) => ch.cloneNode());
            return clone;
        },
        closest(sel) {
            let cur = this;
            while (cur) {
                if (sel.includes("chat-messages-") && cur.id.startsWith("chat-messages-")) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
    };
    return el;
}

async function testMessageLogger() {
    const src = fs.readFileSync(path.join(ROOT, "src/plugins/messageLogger/index.js"), "utf8");
    const rowEl = createFakeElement("li", { id: "chat-messages-100000000000000001-200000000000000002" });
    rowEl.appendChild(createFakeElement("span", { className: "username_a", textContent: "Alice" }));
    const contentEl = createFakeElement("div", { id: "message-content-200000000000000002", className: "messageContent_a", textContent: "привет" });
    rowEl.appendChild(contentEl);

    const head = createFakeElement("head");
    const body = createFakeElement("body");
    body.appendChild(rowEl);

    const storeDeleted = [];
    const subDeleted = [];
    const loadedBatches = [];
    const fakeDispatcher = {
        _interceptors: [() => false],
        _subscriptions: {},
        _actionHandlers: {},
        _currentDispatchActionType: null,
        addInterceptor(fn) { this._interceptors.push(fn); },
        subscribe(type, fn) {
            if (!this._subscriptions[type]) this._subscriptions[type] = new Set();
            this._subscriptions[type].add(fn);
        },
        unsubscribe(type, fn) { this._subscriptions[type]?.delete(fn); },
        dispatch(action) {
            for (const fn of this._interceptors) {
                if (fn(action)) return Promise.resolve();
            }
            if (action.type === "MESSAGE_DELETE") storeDeleted.push(action.id);
            if (action.type === "MESSAGE_DELETE_BULK") storeDeleted.push(...action.ids);
            if (action.type === "LOAD_MESSAGES_SUCCESS") loadedBatches.push(action.messages.map((m) => m.id));
            this._subscriptions[action.type]?.forEach((fn) => fn(action));
            return Promise.resolve();
        }
    };

    const decoyDispatcher = {
        _subscriptions: {},
        dispatch() {},
        subscribe() {},
        unsubscribe() {}
    };

    const realReqCache = {
        "10001": {
            exports: Object.defineProperty({}, "default", {
                enumerable: true,
                get() { throw new ReferenceError("TDZ getter"); }
            })
        },
        "10002": { exports: { default: decoyDispatcher } },
        "73153": { exports: { A: {}, h: fakeDispatcher } }
    };
    const tinyLibdiscoreCache = { "999": { exports: {} } };

    // Simulate Discord chaining multiple runtimes where libdiscore is invoked LAST
    const fakeChunk = {
        push(entry) {
            if (entry && entry[2]) {
                entry[2]({ c: realReqCache });
                entry[2]({ c: tinyLibdiscoreCache });
            }
        }
    };

    let diskLog = null;
    const sandbox = {
        window: null,
        document: {
            head,
            body,
            documentElement: body,
            createElement: (tag) => createFakeElement(tag),
            getElementById: (id) => (id === rowEl.id ? rowEl : id === contentEl.id ? contentEl : null),
            querySelector: (sel) => (sel.includes("200000000000000002") ? rowEl : null),
            querySelectorAll: (sel) => (sel.includes('li[id^="chat-messages-"]') ? [rowEl] : body.querySelectorAll(sel)),
            addEventListener: () => {}
        },
        // Simulate discord.com deleting localStorage!
        localStorage: undefined,
        WouldDiscord: {
            getMessageLog: async () => diskLog,
            saveMessageLog: async (data) => { diskLog = JSON.parse(JSON.stringify(data)); return { ok: true }; }
        },
        MutationObserver: class { observe() {} disconnect() {} },
        setTimeout, clearTimeout, setInterval, clearInterval,
        BigInt, Symbol, Map, Set, Promise, Date, Object, Array, String, Boolean, RegExp, JSON, Number, URL, console
    };
    sandbox.window = sandbox;
    sandbox.webpackChunkdiscord_app = fakeChunk;

    vm.runInNewContext(src, sandbox);
    const ml = sandbox.__wdMessageLogger;
    assert.equal(ml.isHooked(), true, "Must hook real FluxDispatcher across multi-runtime chunk");
    assert.equal(ml.getStatus().mode, "interceptor", "Must skip decoy dispatcher and select interceptor mode");
    assert.equal(fakeDispatcher._interceptors.length, 2, "Must prepend interceptor at index 0");

    fakeDispatcher.subscribe("MESSAGE_DELETE", (a) => subDeleted.push(a.id));
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000001",
        message: {
            id: "200000000000000002",
            channel_id: "100000000000000001",
            content: "привет",
            timestamp: "2026-12-30T10:00:00.000Z",
            author: { id: "300000000000000003", username: "alice", global_name: "Alice" },
            attachments: [
                { id: "500000000000000001", filename: "photo.png", size: 1234, url: "https://cdn.discordapp.com/attachments/1/2/photo.png", content_type: "image/png" },
                { id: "500000000000000002", filename: "evil.html", size: 10, url: "javascript:alert(1)" }
            ]
        }
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_DELETE",
        channelId: "100000000000000001",
        id: "200000000000000002"
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_DELETE_BULK",
        channelId: "100000000000000001",
        ids: ["200000000000000003", "200000000000000004"]
    });
    assert.equal(storeDeleted.length, 0);
    assert.equal(subDeleted.length, 0);
    assert.equal(rowEl.getAttribute("data-wd-deleted"), "1");
    const savedAlice = ml.getDeleted().find((r) => r.messageId === "200000000000000002");
    assert.ok(savedAlice && Array.isArray(savedAlice.attachments) && savedAlice.attachments.length === 1, "Must keep HTTPS attachment and strip javascript: URL");
    assert.equal(savedAlice.attachments[0].filename, "photo.png");
    ml.setMarker("⚠");
    assert.equal(rowEl.querySelector(".wd-ml-del-badge").textContent, "⚠");
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(diskLog && diskLog.deleted.length === 3 && diskLog.deletedMarker === "⚠", "Must persist deleted messages & marker via IPC");

    // Simulate reload with localStorage still undefined
    ml.stop();
    assert.equal(fakeDispatcher._interceptors.length, 1, "stop() must remove only our interceptor");

    vm.runInNewContext(src, sandbox);
    const ml2 = sandbox.__wdMessageLogger;
    // Change marker before async disk load finishes -> must NOT be overwritten
    ml2.setMarker("⊘");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ml2.getMarker(), "⊘", "User marker change during boot must win over async disk value");
    assert.equal(ml2.getDeleted().length, 3, "Disk records must hydrate after restart without localStorage");

    // Descending reload reinjection
    fakeDispatcher.dispatch({
        type: "LOAD_MESSAGES_SUCCESS",
        channelId: "100000000000000001",
        isBefore: false,
        isAfter: false,
        messages: [
            { id: "200000000000000009", channel_id: "100000000000000001", content: "new" },
            { id: "200000000000000001", channel_id: "100000000000000001", content: "old" }
        ]
    });
    assert.deepEqual(loadedBatches[0], ["200000000000000009", "200000000000000004", "200000000000000003", "200000000000000002", "200000000000000001"]);

    // Ascending reload reinjection
    fakeDispatcher.dispatch({
        type: "LOAD_MESSAGES_SUCCESS",
        channelId: "100000000000000001",
        isBefore: false,
        isAfter: false,
        messages: [
            { id: "200000000000000001", channel_id: "100000000000000001", content: "old" },
            { id: "200000000000000009", channel_id: "100000000000000001", content: "new" }
        ]
    });
    assert.deepEqual(loadedBatches[1], ["200000000000000001", "200000000000000002", "200000000000000003", "200000000000000004", "200000000000000009"]);

    // Stickers, embeds, and ignoredChannels
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000001",
        message: {
            id: "200000000000000020",
            channel_id: "100000000000000001",
            content: "",
            sticker_items: [{ name: "WaveCat" }],
            author: { id: "300000000000000003", username: "bob" }
        }
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000001",
        message: {
            id: "200000000000000021",
            channel_id: "100000000000000001",
            content: "",
            embeds: [{ title: "Release Note" }],
            author: { id: "300000000000000003", username: "bob" }
        }
    });
    fakeDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId: "100000000000000001", id: "200000000000000020" });
    fakeDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId: "100000000000000001", id: "200000000000000021" });
    assert.equal(ml2.getDeleted().find((r) => r.messageId === "200000000000000020").content, "[стикер: WaveCat]");
    assert.equal(ml2.getDeleted().find((r) => r.messageId === "200000000000000020").raw.content, "[стикер: WaveCat]", "Reinjected sticker snapshot must preserve sticker label");
    assert.equal(ml2.getDeleted().find((r) => r.messageId === "200000000000000021").content, "[эмбед: Release Note]");
    assert.equal(ml2.getDeleted().find((r) => r.messageId === "200000000000000021").raw.content, "[эмбед: Release Note]", "Reinjected embed snapshot must preserve embed title");

    // Partial MESSAGE_UPDATE (no author / attachments) must preserve original raw author & attachments on delete
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000001",
        message: {
            id: "200000000000000022",
            channel_id: "100000000000000001",
            content: "before edit",
            author: { id: "300000000000000004", username: "carol" },
            attachments: [{ id: "400000000000000001", filename: "shot.png", url: "https://cdn.discordapp.com/attachments/1/2/shot.png", size: 1234 }]
        }
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        channelId: "100000000000000001",
        message: {
            id: "200000000000000022",
            channel_id: "100000000000000001",
            content: "after edit"
        }
    });
    fakeDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId: "100000000000000001", id: "200000000000000022" });
    const editedThenDel = ml2.getDeleted().find((r) => r.messageId === "200000000000000022");
    assert.equal(editedThenDel.content, "after edit");
    assert.equal(editedThenDel.raw.author.id, "300000000000000004", "Partial MESSAGE_UPDATE must preserve author.id");
    assert.equal(editedThenDel.raw.author.username, "carol", "Partial MESSAGE_UPDATE must preserve author.username");
    assert.equal(editedThenDel.raw.attachments.length, 1, "Partial MESSAGE_UPDATE must preserve attachments");

    assert.equal(ml2.removeDeleted("not-a-snowflake"), false, "removeDeleted must reject non-snowflake selector input");
    assert.equal(ml2.removeEdit("bad'selector", 0), false, "removeEdit must reject non-snowflake selector input");

    ml2.setIgnoredChannels("100000000000000099, invalid");
    assert.deepEqual(ml2.getIgnoredChannels(), ["100000000000000099"]);
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000099",
        message: {
            id: "200000000000000098",
            channel_id: "100000000000000099",
            content: "secret ignored",
            author: { id: "300000000000000003", username: "bob" }
        }
    });
    const prevDelLen = ml2.getDeleted().length;
    fakeDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId: "100000000000000099", id: "200000000000000099" });
    fakeDispatcher.dispatch({ type: "MESSAGE_DELETE", id: "200000000000000098" });
    assert.equal(ml2.getDeleted().length, prevDelLen, "Ignored channel deletes (even without channelId) must not be logged");

    // Per-entry removal for deleted and edit records
    assert.equal(ml2.removeDeleted("200000000000000021"), true, "removeDeleted must delete matching entry");
    assert.equal(ml2.getDeleted().some((r) => r.messageId === "200000000000000021"), false);
    fakeDispatcher.dispatch({
        type: "MESSAGE_CREATE",
        channelId: "100000000000000001",
        message: { id: "200000000000000050", channel_id: "100000000000000001", content: "v1", author: { id: "300000000000000003", username: "bob" } }
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        channelId: "100000000000000001",
        message: { id: "200000000000000050", channel_id: "100000000000000001", content: "v2", author: { id: "300000000000000003", username: "bob" } }
    });
    fakeDispatcher.dispatch({
        type: "MESSAGE_UPDATE",
        channelId: "100000000000000001",
        message: { id: "200000000000000050", channel_id: "100000000000000001", content: "v3", author: { id: "300000000000000003", username: "bob" } }
    });
    const editEntries = ml2.getEdits().filter((r) => r.messageId === "200000000000000050");
    assert.equal(editEntries.length, 2, "Multiple edits must retain full edit chain");
    assert.equal(ml2.removeEdit("200000000000000050", editEntries[0].editedAtMs), true, "removeEdit must delete only targeted version");
    assert.equal(ml2.getEdits().filter((r) => r.messageId === "200000000000000050").length, 1);

    ml2.stop();

    // clearAll() called before async disk load finishes must NOT resurrect deleted entries
    let resolveDelayed = null;
    const raceSandbox = {
        ...sandbox,
        window: null,
        WouldDiscord: {
            getMessageLog: () => new Promise((r) => { resolveDelayed = r; }),
            saveMessageLog: async () => ({ ok: true })
        }
    };
    raceSandbox.window = raceSandbox;
    vm.runInNewContext(src, raceSandbox);
    raceSandbox.__wdMessageLogger.clearAll();
    resolveDelayed({
        enabled: true,
        deletedMarker: "✕",
        deletedIds: ["200000000000000001"],
        deleted: [{ channelId: "100000000000000001", messageId: "200000000000000001", authorName: "A", content: "ghost", deletedAtMs: Date.now() }],
        edits: []
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(raceSandbox.__wdMessageLogger.getDeleted().length, 0, "clearAll() during boot must win over delayed disk load");
    raceSandbox.__wdMessageLogger.stop();
    console.log("[PASS] messageLogger (multi-runtime, decoy skip, IPC without localStorage, reinject asc/desc, clearAll race)");
}

async function testProfileStyle() {
    const src = fs.readFileSync(path.join(ROOT, "src/plugins/profileStyle/index.js"), "utf8");
    const docEl = createFakeElement("html");
    const head = createFakeElement("head");
    const body = createFakeElement("body");
    let diskCfg = {
        enabled: true,
        theme: "viceCity",
        accentColor: "#19e3ff",
        showRegDate: true,
        users: { "@me": { frame: "gold", shape: "diamond" } }
    };
    let resetCalled = false;

    const fakeUserStore = {
        getCurrentUser: () => ({ id: "444444444444444444" }),
        getUser: () => null
    };
    const fakeChunk = {
        push(entry) {
            if (entry && entry[2]) {
                entry[2]({ c: { "1": { exports: { default: fakeUserStore } } } });
                entry[2]({ c: {} });
            }
        }
    };

    const obsStats = { observes: 0, disconnects: 0 };
    const sandbox = {
        window: null,
        location: { pathname: "/channels/@me" },
        document: {
            head,
            body,
            documentElement: docEl,
            createElement: (tag) => createFakeElement(tag),
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            removeEventListener: () => {}
        },
        localStorage: undefined,
        WouldDiscord: {
            getProfileStyle: async () => diskCfg,
            saveProfileStyle: async (c) => { diskCfg = JSON.parse(JSON.stringify(c)); return { ok: true }; },
            resetProfileStyle: async () => { resetCalled = true; diskCfg = null; return { ok: true }; },
            getInstallMeta: async () => ({ earlyAdopter: true, firstSeenAt: "2026-12-01T00:00:00Z", deadline: "2027-01-31" }),
            getBadgeRegistry: async () => ({ remoteUrl: "", badges: [], userStyles: {} })
        },
        MutationObserver: class {
            observe() { obsStats.observes++; }
            disconnect() { obsStats.disconnects++; }
        },
        requestAnimationFrame: (fn) => fn(),
        setTimeout, clearTimeout, setInterval, clearInterval,
        BigInt, Symbol, Map, Set, Promise, Date, Object, Array, String, Boolean, RegExp, JSON, Number, URL, console
    };
    sandbox.window = sandbox;
    sandbox.webpackChunkdiscord_app = fakeChunk;

    vm.runInNewContext(src, sandbox);
    await new Promise((r) => setTimeout(r, 30));
    const ps = sandbox.__wdProfileStyle;
    assert.equal(docEl.dataset.wdTheme, "viceCity", "Must hydrate theme from IPC disk storage without localStorage");
    assert.equal(docEl.style.getPropertyValue("--wd-accent"), "#19e3ff", "Must hydrate accent color from IPC");
    assert.equal(ps.getMyId(), "444444444444444444", "Must detect current Discord user ID from webpack UserStore");

    ps.setTheme("liquidGlass");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(diskCfg.theme, "liquidGlass", "setTheme must persist to IPC disk storage");

    const obsBefore = { observes: obsStats.observes, disconnects: obsStats.disconnects };
    ps.setConfig({
        theme: "amoled",
        accentColor: "#f23044",
        noBlur: true,
        noAnim: true,
        compactMode: true,
        fontScale: 110,
        blurStrength: 12,
        customCss: ".demo-wd { opacity: 1; }",
        users: { "444444444444444444": null, "@me": { frame: "gold" } }
    });
    assert.equal(obsStats.disconnects, obsBefore.disconnects, "setConfig must redraw in-place without tearing down MutationObserver");
    assert.equal(obsStats.observes, obsBefore.observes, "setConfig must not recreate MutationObserver");
    assert.equal(docEl.dataset.wdTheme, "amoled", "AMOLED theme must apply");
    assert.equal(docEl.dataset.wdNoBlur, "1", "noBlur must set data-wd-no-blur=1");
    assert.equal(docEl.dataset.wdNoAnim, "1", "noAnim must set data-wd-no-anim=1");
    assert.equal(docEl.dataset.wdCompact, "1", "compactMode must set data-wd-compact=1");
    assert.equal(docEl.style.fontSize, "110%", "fontScale must apply root fontSize");
    assert.equal(docEl.style.getPropertyValue("--wd-blur"), "12px", "blurStrength must set --wd-blur");
    assert.equal(docEl.style.getPropertyValue("--wd-accent"), "#f23044");

    ps.setConfig({
        theme: "catppuccinMocha",
        borderRadius: 16,
        chatDensity: "cozy",
        compactMode: false,
        hideNitro: true,
        thinScrollbars: true
    });
    assert.equal(docEl.dataset.wdTheme, "catppuccinMocha", "catppuccinMocha theme must apply");
    assert.equal(docEl.dataset.wdRadius, "1", "borderRadius must set data-wd-radius=1");
    assert.equal(docEl.style.getPropertyValue("--wd-user-radius"), "16px", "borderRadius must set --wd-user-radius");
    assert.equal(docEl.dataset.wdDensity, "cozy", "chatDensity=cozy must set data-wd-density=cozy");
    assert.equal(docEl.dataset.wdCompact, undefined, "chatDensity=cozy must clear data-wd-compact");
    assert.equal(docEl.dataset.wdHideNitro, "1", "hideNitro must set data-wd-hide-nitro=1");
    assert.equal(docEl.dataset.wdThinScroll, "1", "thinScrollbars must set data-wd-thin-scroll=1");

    ps.setTheme("nord");
    assert.equal(docEl.dataset.wdTheme, "nord", "nord theme must apply");

    ps.resetConfig();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(resetCalled, true, "resetConfig must call resetProfileStyle IPC");
    assert.equal(docEl.dataset.wdTheme, "material3", "resetConfig must restore material3 theme");
    ps.stop();
    console.log("[PASS] profileStyle (IPC without localStorage, UserStore ID, setTheme, resetConfig)");
}

async function testPluginManager() {
    const src = fs.readFileSync(path.join(ROOT, "src/plugins/pluginManager/index.js"), "utf8");
    const body = createFakeElement("body");
    let diskPlugins = [{ id: "usr_1", name: "Demo", enabled: true, code: "return { stop() {} };" }];
    const sandbox = {
        window: null,
        document: { body, addEventListener: () => {} },
        localStorage: undefined,
        WouldDiscord: {
            getUserPlugins: async () => diskPlugins,
            saveUserPlugins: async (list) => { diskPlugins = list; return list; }
        },
        TextEncoder,
        Object, Array, String, Boolean, JSON, Date, Math, Promise, console
    };
    sandbox.window = sandbox;

    vm.runInNewContext(src, sandbox);
    await new Promise((r) => setTimeout(r, 20));
    const pm = sandbox.__wdPluginManager;
    assert.equal(pm.list().length, 1, "Must load plugins from IPC when localStorage is undefined");
    const updated = pm.update("usr_1", { name: "Demo Edited", code: "return { stop() {} };" });
    assert.equal(updated.name, "Demo Edited", "pluginManager.update must rename plugin cleanly");
    assert.equal(pm.list()[0].name, "Demo Edited");
    pm.remove("usr_1");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(diskPlugins.length, 0, "Removing last plugin must persist empty array to disk");

    // Re-init with empty disk list should stay empty
    vm.runInNewContext(src, sandbox);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sandbox.__wdPluginManager.list().length, 0, "Empty disk list must clear plugins cleanly");
    console.log("[PASS] pluginManager (IPC without localStorage, empty-list sync)");
}

async function testAtomicWriteAndProxyHardening() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wd-atomic-"));
    try {
        const target = path.join(tmpDir, "state.json");
        writeFileAtomicSync(target, JSON.stringify({ ok: 1 }));
        writeFileAtomicSync(target, JSON.stringify({ ok: 2 }));
        assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { ok: 2 });
        const leftovers = fs.readdirSync(tmpDir).filter((n) => n.includes(".tmp."));
        assert.equal(leftovers.length, 0, "Atomic write must leave no temp files");
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const proxy = await startTlsSplitProxy({ splitAllHttps: false });
    try {
        const badRes = await new Promise((resolve, reject) => {
            const sock = net.createConnection({ host: "127.0.0.1", port: proxy.port }, () => {
                sock.write("CONNECT bad host:443 HTTP/1.1\r\nHost: bad\r\n\r\n");
            });
            let data = "";
            sock.on("data", (c) => { data += c.toString("utf8"); });
            sock.on("end", () => resolve(data.split("\r\n")[0]));
            sock.on("error", reject);
        });
        assert.match(badRes, /^HTTP\/1\.1 400/, `Expected 400 for malformed CONNECT host, got: ${badRes}`);
    } finally {
        await proxy.close();
    }
    console.log("[PASS] atomic write helper & TLS proxy CONNECT validation");
}

async function testMobileLayout() {
    const src = fs.readFileSync(path.join(ROOT, "src/plugins/mobileLayout/index.js"), "utf8");
    const docEl = createFakeElement("html");
    docEl.dataset.wdPlatform = "android";
    const head = createFakeElement("head");
    const body = createFakeElement("body");
    const winListeners = {};
    const docListeners = {};
    const pageEl = createFakeElement("div");

    const sandbox = {
        window: null,
        location: { pathname: "/channels/@me" },
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: {
            height: 844,
            addEventListener: () => {},
            removeEventListener: () => {}
        },
        document: {
            head,
            body,
            activeElement: null,
            documentElement: docEl,
            createElement: (tag) => createFakeElement(tag),
            querySelector: (sel) => (String(sel).includes("base_") ? pageEl : null),
            querySelectorAll: () => [],
            addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
            removeEventListener: (ev, fn) => {
                if (docListeners[ev]) docListeners[ev] = docListeners[ev].filter((f) => f !== fn);
            }
        },
        MutationObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: (fn) => fn(),
        setTimeout, clearTimeout, setInterval, clearInterval,
        Object, Array, String, Boolean, Math, console
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
    sandbox.removeEventListener = (ev, fn) => {
        if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    };

    vm.runInNewContext(src, sandbox);
    assert.equal(docEl.dataset.wdMobBar, "1", "Bottom nav bar must show in portrait mode");

    // Simulate portrait -> landscape rotation (height shrinks from 844 -> 390, width grows 390 -> 844)
    sandbox.innerWidth = 844;
    sandbox.innerHeight = 390;
    sandbox.visualViewport.height = 390;
    (winListeners.resize || []).forEach((fn) => fn());
    assert.equal(docEl.dataset.wdMobBar, "1", "Bottom nav bar must stay visible after rotating to landscape");

    // Simulate software keyboard opening in landscape
    sandbox.visualViewport.height = 180;
    (winListeners.resize || []).forEach((fn) => fn());
    assert.equal(docEl.dataset.wdMobBar, undefined, "Bottom nav bar must hide when keyboard shrinks viewport");

    sandbox.__wdMobileLayout.stop();
    assert.equal((winListeners.resize || []).length, 0, "stop() must remove resize listener");
    assert.equal((winListeners.orientationchange || []).length, 0, "stop() must remove orientationchange listener");
    assert.equal(sandbox.__wdMobileLayout.running, false);
    console.log("[PASS] mobileLayout (landscape rotation baseScreenH update, keyboard hide, clean stop)");
}

await testMessageLogger();
await testProfileStyle();
await testPluginManager();
await testMobileLayout();
await testAtomicWriteAndProxyHardening();
console.log("[PASS] All plugin & persistence tests passed!");
