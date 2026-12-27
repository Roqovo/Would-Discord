/* Would Discord — messageLogger (Anti-Delete + Anti-Edit)
   Локальное сохранение удалённых сообщений и истории редактирования на ПК.
   - Хранит данные исключительно локально в localStorage["wd.messageLogger"].
   - Никогда не отправляет сообщения за пределы устройства.
   - API: window.__wdMessageLogger */
(function () {
  'use strict';

  if (window.__wdMessageLogger && window.__wdMessageLogger.running) {
    window.__wdMessageLogger.stop();
  }

  var STORAGE_KEY = 'wd.messageLogger';
  var MAX_IDS = 2000;
  var MAX_LOGS = 200;
  var MAX_EDITS = 200;
  var MAX_CACHE = 2000;
  var MAX_AUTHOR_LEN = 64;
  var MAX_CONTENT_LEN = 500;

  var styleEl = null;
  var hookTimer = null;
  var dispatcher = null;
  var subscribed = false;
  var running = false;
  var listeners = new Set();

  // Bounded cache of latest known message snapshots: messageId -> { channelId, authorName, content }
  var msgCache = new Map();
  var deletedIdSet = new Set();

  var state = {
    enabled: true,
    deletedIds: [],
    deleted: [],
    edits: []
  };

  function clampStr(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max);
  }

  function loadState() {
    try {
      var raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      state.enabled = raw.enabled !== false;
      state.deletedIds = Array.isArray(raw.deletedIds)
        ? raw.deletedIds.map(function (id) { return String(id || '').trim(); }).filter(function (id) { return /^\d{15,22}$/.test(id); }).slice(-MAX_IDS)
        : [];
      state.deleted = Array.isArray(raw.deleted) ? raw.deleted.slice(0, MAX_LOGS) : [];
      state.edits = Array.isArray(raw.edits) ? raw.edits.slice(0, MAX_EDITS) : [];
      deletedIdSet = new Set(state.deletedIds);
    } catch (e) {}
  }

  function persistState() {
    try {
      state.deletedIds = Array.from(deletedIdSet).slice(-MAX_IDS);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        enabled: state.enabled,
        deletedIds: state.deletedIds,
        deleted: state.deleted,
        edits: state.edits
      }));
    } catch (e) {}
    listeners.forEach(function (fn) {
      try { fn(); } catch (e) {}
    });
  }

  function cacheSet(msgId, entry) {
    if (!msgId || !/^\d{15,22}$/.test(msgId)) return;
    if (msgCache.size >= MAX_CACHE && !msgCache.has(msgId)) {
      var oldest = msgCache.keys().next().value;
      if (oldest !== undefined) msgCache.delete(oldest);
    }
    msgCache.set(msgId, entry);
  }

  function extractAuthor(msg) {
    if (!msg) return '';
    var a = msg.author;
    if (a && typeof a === 'object') {
      return clampStr(a.global_name || a.globalName || a.username || '', MAX_AUTHOR_LEN);
    }
    return '';
  }

  function extractContent(msg) {
    if (!msg) return '';
    var text = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!text && Array.isArray(msg.attachments) && msg.attachments.length) {
      text = '[вложение: ' + msg.attachments.length + ']';
    }
    return clampStr(text, MAX_CONTENT_LEN);
  }

  function snapshotFromDom(channelId, messageId) {
    var contentEl = document.getElementById('message-content-' + messageId);
    var content = contentEl ? clampStr(contentEl.textContent || '', MAX_CONTENT_LEN) : '';
    var row = document.getElementById('chat-messages-' + channelId + '-' + messageId);
    var authorName = '';
    if (row) {
      var userEl = row.querySelector('[class*="username_"]');
      if (userEl) authorName = clampStr(userEl.textContent || '', MAX_AUTHOR_LEN);
    }
    return {
      channelId: String(channelId || ''),
      authorName: authorName,
      content: content
    };
  }

  function markDomDeleted(channelId, messageId) {
    var row = document.getElementById('chat-messages-' + channelId + '-' + messageId);
    if (!row) return;
    row.setAttribute('data-wd-deleted', '1');
  }

  function recordDeleted(channelId, messageId, fallbackAuthor, fallbackContent) {
    if (!state.enabled) return;
    var mid = String(messageId || '').trim();
    var cid = String(channelId || '').trim();
    if (!/^\d{15,22}$/.test(mid) || deletedIdSet.has(mid)) return;

    var cached = msgCache.get(mid) || null;
    var domSnap = (!cached || (!cached.content && !cached.authorName)) ? snapshotFromDom(cid, mid) : null;
    var authorName = clampStr(fallbackAuthor || (cached && cached.authorName) || (domSnap && domSnap.authorName) || 'Пользователь', MAX_AUTHOR_LEN) || 'Пользователь';
    var content = clampStr(fallbackContent || (cached && cached.content) || (domSnap && domSnap.content) || '[текст не был загружен]', MAX_CONTENT_LEN);

    deletedIdSet.add(mid);
    if (deletedIdSet.size > MAX_IDS) {
      var firstId = deletedIdSet.values().next().value;
      if (firstId !== undefined) deletedIdSet.delete(firstId);
    }

    state.deleted.unshift({
      channelId: cid,
      messageId: mid,
      authorName: authorName,
      content: content,
      deletedAtMs: Date.now()
    });
    if (state.deleted.length > MAX_LOGS) state.deleted.length = MAX_LOGS;
    markDomDeleted(cid, mid);
    persistState();
  }

  function onMessageCreate(ev) {
    var msg = ev && ev.message;
    if (!msg || !msg.id) return;
    cacheSet(String(msg.id), {
      channelId: String(msg.channel_id || ev.channelId || ''),
      authorName: extractAuthor(msg),
      content: extractContent(msg)
    });
  }

  function onLoadMessages(ev) {
    var list = ev && Array.isArray(ev.messages) ? ev.messages : [];
    for (var i = 0; i < list.length; i++) {
      var msg = list[i];
      if (!msg || !msg.id) continue;
      cacheSet(String(msg.id), {
        channelId: String(msg.channel_id || ev.channelId || ''),
        authorName: extractAuthor(msg),
        content: extractContent(msg)
      });
    }
  }

  function onMessageUpdate(ev) {
    var msg = ev && ev.message;
    if (!msg || !msg.id) return;
    var mid = String(msg.id);
    var cid = String(msg.channel_id || ev.channelId || '');
    var prev = msgCache.get(mid) || snapshotFromDom(cid, mid);
    var newAuthor = extractAuthor(msg) || (prev && prev.authorName) || 'Пользователь';
    var hasContentField = Object.prototype.hasOwnProperty.call(msg, 'content');
    var newContent = hasContentField ? extractContent(msg) : (prev && prev.content) || '';

    if (state.enabled && hasContentField && prev && prev.content && newContent && prev.content !== newContent) {
      state.edits.unshift({
        channelId: cid,
        messageId: mid,
        authorName: clampStr(newAuthor, MAX_AUTHOR_LEN) || 'Пользователь',
        oldContent: clampStr(prev.content, MAX_CONTENT_LEN),
        newContent: clampStr(newContent, MAX_CONTENT_LEN),
        editedAtMs: Date.now()
      });
      if (state.edits.length > MAX_EDITS) state.edits.length = MAX_EDITS;
      persistState();
    }

    cacheSet(mid, {
      channelId: cid,
      authorName: newAuthor,
      content: newContent
    });
  }

  function onMessageDelete(ev) {
    if (!ev || !ev.id) return;
    recordDeleted(ev.channelId, ev.id, '', '');
  }

  function onMessageDeleteBulk(ev) {
    if (!ev || !Array.isArray(ev.ids)) return;
    ev.ids.forEach(function (id) {
      recordDeleted(ev.channelId, id, '', '');
    });
  }

  function findFluxDispatcher() {
    try {
      var chunk = window.webpackChunkdiscord_app;
      if (!chunk || typeof chunk.push !== 'function') return null;
      var req = null;
      chunk.push([[Symbol('wd_msg_logger')], {}, function (r) { req = r; }]);
      if (!req || !req.c) return null;
      var modules = req.c;
      for (var id in modules) {
        if (!Object.prototype.hasOwnProperty.call(modules, id)) continue;
        var mod = modules[id];
        var exp = mod && mod.exports;
        if (!exp) continue;
        var candidates = [exp, exp.default, exp.Z, exp.ZP];
        for (var i = 0; i < candidates.length; i++) {
          var c = candidates[i];
          if (c && typeof c.subscribe === 'function' && typeof c.unsubscribe === 'function' && typeof c.dispatch === 'function' && c._subscriptions) {
            return c;
          }
        }
      }
    } catch (e) {}
    return null;
  }

  function subscribeDispatcher() {
    if (subscribed || !running) return true;
    var disp = findFluxDispatcher();
    if (!disp) return false;
    dispatcher = disp;
    try {
      dispatcher.subscribe('MESSAGE_CREATE', onMessageCreate);
      dispatcher.subscribe('LOAD_MESSAGES_SUCCESS', onLoadMessages);
      dispatcher.subscribe('MESSAGE_UPDATE', onMessageUpdate);
      dispatcher.subscribe('MESSAGE_DELETE', onMessageDelete);
      dispatcher.subscribe('MESSAGE_DELETE_BULK', onMessageDeleteBulk);
      subscribed = true;
      return true;
    } catch (e) {
      dispatcher = null;
      return false;
    }
  }

  function unsubscribeDispatcher() {
    if (!dispatcher || !subscribed) return;
    try {
      dispatcher.unsubscribe('MESSAGE_CREATE', onMessageCreate);
      dispatcher.unsubscribe('LOAD_MESSAGES_SUCCESS', onLoadMessages);
      dispatcher.unsubscribe('MESSAGE_UPDATE', onMessageUpdate);
      dispatcher.unsubscribe('MESSAGE_DELETE', onMessageDelete);
      dispatcher.unsubscribe('MESSAGE_DELETE_BULK', onMessageDeleteBulk);
    } catch (e) {}
    subscribed = false;
    dispatcher = null;
  }

  var CSS = [
    '[data-wd-deleted="1"]{opacity:.78;border-left:3px solid #f23044!important;background:rgba(242,48,68,.08)!important}',
    '[data-wd-deleted="1"]::after{content:"удалено";display:inline-block;margin-left:8px;padding:1px 6px;border-radius:6px;font-size:10px;font-weight:700;color:#ff8a95;background:rgba(242,48,68,.18)}'
  ].join('\n');

  function start() {
    if (running) return;
    running = true;
    api.running = true;
    loadState();
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'wd-message-logger-css';
      styleEl.textContent = CSS;
      (document.head || document.documentElement).appendChild(styleEl);
    }
    if (!subscribeDispatcher()) {
      var attempts = 0;
      hookTimer = setInterval(function () {
        attempts += 1;
        if (subscribeDispatcher() || attempts >= 20 || !running) {
          clearInterval(hookTimer);
          hookTimer = null;
        }
      }, 1500);
    }
  }

  function stop() {
    running = false;
    api.running = false;
    if (hookTimer) { clearInterval(hookTimer); hookTimer = null; }
    unsubscribeDispatcher();
    if (styleEl) { styleEl.remove(); styleEl = null; }
  }

  var api = {
    running: false,
    start: start,
    stop: stop,
    isEnabled: function () { return Boolean(state.enabled); },
    setEnabled: function (val) {
      state.enabled = Boolean(val);
      persistState();
    },
    isHooked: function () { return subscribed; },
    getDeleted: function () { return state.deleted.slice(); },
    getEdits: function () { return state.edits.slice(); },
    clearAll: function () {
      deletedIdSet.clear();
      state.deletedIds = [];
      state.deleted = [];
      state.edits = [];
      persistState();
    },
    onChange: function (fn) {
      if (typeof fn === 'function') listeners.add(fn);
      return function () { listeners.delete(fn); };
    }
  };

  window.__wdMessageLogger = api;
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
