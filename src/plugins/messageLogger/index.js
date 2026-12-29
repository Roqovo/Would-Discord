/* Would Discord — messageLogger (Anti-Delete + Anti-Edit)
   1) Перехватывает MESSAGE_DELETE / MESSAGE_DELETE_BULK прямо в FluxDispatcher.dispatch:
      удалённые сообщения ОСТАЮТСЯ В ЧАТЕ и подсвечиваются красной полосой + меткой «удалено».
   2) Перехватывает MESSAGE_UPDATE:
      сохраняет историю правок («Было» -> «Стало»), подсвечивает сообщение бирюзовой полосой
      и показывает предыдущий текст прямо под сообщением и в меню настроек «Логи».
   3) Все данные хранятся СТРОГО локально в localStorage["wd.messageLogger"]. */
(function () {
  'use strict';

  if (window.__wdMessageLogger && window.__wdMessageLogger.running) {
    window.__wdMessageLogger.stop();
  }

  var STORAGE_KEY = 'wd.messageLogger';
  var DELETED_MARKERS = ['✕', '🗑', '⚠', '⊘', 'удалено'];
  var DEFAULT_MARKER = '✕';
  var MAX_IDS = 2000;
  var MAX_LOGS = 200;
  var MAX_EDITS = 200;
  var MAX_CACHE = 3000;
  var MAX_AUTHOR_LEN = 64;
  var MAX_CONTENT_LEN = 500;

  var styleEl = null;
  var hookTimer = null;
  var domObserver = null;
  var domTimer = null;
  var dispatcher = null;
  var origDispatch = null;
  var wrappedDispatch = null;
  var subscribed = false;
  var running = false;
  var listeners = new Set();

  var msgCache = new Map();       // messageId -> { channelId, authorName, content }
  var deletedIdSet = new Set();   // messageId
  var latestEditById = new Map(); // messageId -> { oldContent, newContent, editedAtMs }

  var state = {
    enabled: true,
    deletedMarker: DEFAULT_MARKER,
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
      state.deletedMarker = clampStr(raw.deletedMarker || DEFAULT_MARKER, 12) || DEFAULT_MARKER;
      state.deletedIds = Array.isArray(raw.deletedIds)
        ? raw.deletedIds.map(function (id) { return String(id || '').trim(); }).filter(function (id) { return /^\d{15,22}$/.test(id); }).slice(-MAX_IDS)
        : [];
      state.deleted = Array.isArray(raw.deleted) ? raw.deleted.slice(0, MAX_LOGS) : [];
      state.edits = Array.isArray(raw.edits) ? raw.edits.slice(0, MAX_EDITS) : [];
      deletedIdSet = new Set(state.deletedIds);
      latestEditById.clear();
      for (var i = state.edits.length - 1; i >= 0; i--) {
        var ed = state.edits[i];
        if (ed && ed.messageId) latestEditById.set(String(ed.messageId), ed);
      }
    } catch (e) {}
  }

  function persistState() {
    try {
      state.deletedIds = Array.from(deletedIdSet).slice(-MAX_IDS);
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        enabled: state.enabled,
        deletedMarker: state.deletedMarker,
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
    var row = document.getElementById('chat-messages-' + channelId + '-' + messageId)
      || (contentEl && contentEl.closest('li[id^="chat-messages-"]'));
    var authorName = '';
    if (row) {
      var userEl = row.querySelector('[class*="username_"]');
      if (userEl) authorName = clampStr(userEl.textContent || '', MAX_AUTHOR_LEN);
    }
    return { channelId: String(channelId || ''), authorName: authorName, content: content };
  }

  function findRowByMsgId(channelId, messageId) {
    if (channelId) {
      var direct = document.getElementById('chat-messages-' + channelId + '-' + messageId);
      if (direct) return direct;
    }
    var contentEl = document.getElementById('message-content-' + messageId);
    if (contentEl && typeof contentEl.closest === 'function') {
      return contentEl.closest('li[id^="chat-messages-"]');
    }
    return document.querySelector('li[id$="-' + messageId + '"]');
  }

  function decorateRow(row, messageId) {
    if (!row || !messageId) return;
    if (deletedIdSet.has(messageId)) {
      row.setAttribute('data-wd-deleted', '1');
      row.removeAttribute('data-wd-edited');
      var contentNode = document.getElementById('message-content-' + messageId) || row.querySelector('[class*="messageContent_"]');
      var existingBadge = row.querySelector('.wd-ml-del-badge');
      var markerText = state.deletedMarker || DEFAULT_MARKER;
      if (existingBadge) {
        if (existingBadge.textContent !== markerText) existingBadge.textContent = markerText;
      } else if (contentNode) {
        var tag = document.createElement('span');
        tag.className = 'wd-ml-del-badge';
        tag.textContent = markerText;
        tag.title = 'Сообщение было удалено';
        contentNode.appendChild(tag);
      }
      return;
    }
    var ed = latestEditById.get(messageId);
    if (ed && ed.oldContent) {
      row.setAttribute('data-wd-edited', '1');
      var oldNote = row.querySelector('.wd-ml-edit-note');
      var noteText = 'Было: ' + ed.oldContent;
      if (!oldNote) {
        var contentHost = document.getElementById('message-content-' + messageId) || row.querySelector('[class*="messageContent_"]');
        if (contentHost && contentHost.parentElement) {
          oldNote = document.createElement('div');
          oldNote.className = 'wd-ml-edit-note';
          oldNote.textContent = noteText;
          contentHost.insertAdjacentElement('afterend', oldNote);
        }
      } else if (oldNote.textContent !== noteText) {
        oldNote.textContent = noteText;
      }
    }
  }

  function scanVisibleRows() {
    if (!state.enabled && !deletedIdSet.size && !latestEditById.size) return;
    document.querySelectorAll('li[id^="chat-messages-"]').forEach(function (row) {
      var idAttr = row.id || '';
      var lastDash = idAttr.lastIndexOf('-');
      if (lastDash === -1) return;
      var mid = idAttr.slice(lastDash + 1);
      if (!/^\d{15,22}$/.test(mid)) return;

      // Keep cache warm from visible DOM too (helps if MESSAGE_CREATE happened before reload)
      if (!msgCache.has(mid)) {
        var contentEl = document.getElementById('message-content-' + mid);
        var userEl = row.querySelector('[class*="username_"]');
        if (contentEl && (contentEl.textContent || '').trim()) {
          cacheSet(mid, {
            channelId: idAttr.slice('chat-messages-'.length, lastDash),
            authorName: userEl ? clampStr(userEl.textContent || '', MAX_AUTHOR_LEN) : '',
            content: clampStr(contentEl.textContent || '', MAX_CONTENT_LEN)
          });
        }
      }
      if (deletedIdSet.has(mid) || latestEditById.has(mid)) {
        decorateRow(row, mid);
      }
    });
  }

  function scheduleDomScan() {
    if (domTimer) return;
    domTimer = setTimeout(function () {
      domTimer = null;
      scanVisibleRows();
    }, 120);
  }

  function recordDeleted(channelId, messageId) {
    var mid = String(messageId || '').trim();
    var cid = String(channelId || '').trim();
    if (!/^\d{15,22}$/.test(mid) || deletedIdSet.has(mid)) return;

    var cached = msgCache.get(mid) || null;
    var domSnap = (!cached || (!cached.content && !cached.authorName)) ? snapshotFromDom(cid, mid) : null;
    var authorName = clampStr((cached && cached.authorName) || (domSnap && domSnap.authorName) || 'Пользователь', MAX_AUTHOR_LEN) || 'Пользователь';
    var content = clampStr((cached && cached.content) || (domSnap && domSnap.content) || '[текст не был загружен]', MAX_CONTENT_LEN);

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
    var row = findRowByMsgId(cid, mid);
    if (row) decorateRow(row, mid);
    persistState();
  }

  function handleActionIntercept(action) {
    if (!action || typeof action !== 'object') return false;
    var type = action.type;

    if (type === 'MESSAGE_CREATE' && action.message && action.message.id) {
      cacheSet(String(action.message.id), {
        channelId: String(action.message.channel_id || action.channelId || ''),
        authorName: extractAuthor(action.message),
        content: extractContent(action.message)
      });
      return false;
    }

    if (type === 'LOAD_MESSAGES_SUCCESS' && Array.isArray(action.messages)) {
      for (var i = 0; i < action.messages.length; i++) {
        var m = action.messages[i];
        if (!m || !m.id) continue;
        cacheSet(String(m.id), {
          channelId: String(m.channel_id || action.channelId || ''),
          authorName: extractAuthor(m),
          content: extractContent(m)
        });
      }
      scheduleDomScan();
      return false;
    }

    if (type === 'MESSAGE_UPDATE' && action.message && action.message.id) {
      var msg = action.message;
      var mid = String(msg.id);
      var cid = String(msg.channel_id || action.channelId || '');
      var prev = msgCache.get(mid) || snapshotFromDom(cid, mid);
      var newAuthor = extractAuthor(msg) || (prev && prev.authorName) || 'Пользователь';
      var hasContentField = Object.prototype.hasOwnProperty.call(msg, 'content');
      var newContent = hasContentField ? extractContent(msg) : ((prev && prev.content) || '');

      if (state.enabled && hasContentField && prev && prev.content && newContent && prev.content !== newContent) {
        var editRec = {
          channelId: cid,
          messageId: mid,
          authorName: clampStr(newAuthor, MAX_AUTHOR_LEN) || 'Пользователь',
          oldContent: clampStr(prev.content, MAX_CONTENT_LEN),
          newContent: clampStr(newContent, MAX_CONTENT_LEN),
          editedAtMs: Date.now()
        };
        state.edits.unshift(editRec);
        if (state.edits.length > MAX_EDITS) state.edits.length = MAX_EDITS;
        latestEditById.set(mid, editRec);
        persistState();
        scheduleDomScan();
      }
      cacheSet(mid, { channelId: cid, authorName: newAuthor, content: newContent });
      return false;
    }

    if (state.enabled && type === 'MESSAGE_DELETE' && action.id) {
      recordDeleted(action.channelId, action.id);
      scheduleDomScan();
      // Return true to BLOCK Discord's MessageStore from removing the message!
      return true;
    }

    if (state.enabled && type === 'MESSAGE_DELETE_BULK' && Array.isArray(action.ids)) {
      action.ids.forEach(function (id) {
        recordDeleted(action.channelId, id);
      });
      scheduleDomScan();
      return true;
    }

    return false;
  }

  function isFluxDispatcherObj(obj) {
    return Boolean(
      obj &&
      typeof obj === 'object' &&
      typeof obj.dispatch === 'function' &&
      typeof obj.subscribe === 'function' &&
      typeof obj.unsubscribe === 'function' &&
      (obj._subscriptions || obj._actionHandlers || obj._orderedActionHandlers || obj._currentDispatchActionType !== undefined)
    );
  }

  function findFluxDispatcher() {
    try {
      var chunk = window.webpackChunkdiscord_app;
      if (!chunk || typeof chunk.push !== 'function') return null;
      var req = null;
      chunk.push([[Symbol('wd_ml_find')], {}, function (r) { req = r; }]);
      if (!req || !req.c) return null;
      var modules = req.c;
      var keys = Object.keys(modules);
      for (var k = 0; k < keys.length; k++) {
        var mod = modules[keys[k]];
        var exp = mod && mod.exports;
        if (!exp || (typeof exp !== 'object' && typeof exp !== 'function')) continue;
        if (isFluxDispatcherObj(exp)) return exp;
        if (isFluxDispatcherObj(exp.default)) return exp.default;
        if (isFluxDispatcherObj(exp.h)) return exp.h;
        if (isFluxDispatcherObj(exp.Z)) return exp.Z;
        if (isFluxDispatcherObj(exp.ZP)) return exp.ZP;
        var expKeys = Object.keys(exp);
        if (expKeys.length <= 12) {
          for (var j = 0; j < expKeys.length; j++) {
            var v = null;
            try { v = exp[expKeys[j]]; } catch (e) {}
            if (isFluxDispatcherObj(v)) return v;
          }
        }
      }
    } catch (e) {}
    return null;
  }

  function hookDispatcher() {
    if (subscribed || !running) return subscribed;
    var disp = findFluxDispatcher();
    if (!disp) return false;
    try {
      dispatcher = disp;
      origDispatch = disp.dispatch;
      wrappedDispatch = function (action) {
        try {
          if (handleActionIntercept(action)) {
            return Promise.resolve();
          }
        } catch (err) {}
        return origDispatch.apply(this, arguments);
      };
      dispatcher.dispatch = wrappedDispatch;
      subscribed = true;
      listeners.forEach(function (fn) { try { fn(); } catch (e) {} });
      return true;
    } catch (e) {
      dispatcher = null;
      origDispatch = null;
      wrappedDispatch = null;
      return false;
    }
  }

  function unhookDispatcher() {
    if (dispatcher && origDispatch && dispatcher.dispatch === wrappedDispatch) {
      try { dispatcher.dispatch = origDispatch; } catch (e) {}
    }
    subscribed = false;
    dispatcher = null;
    origDispatch = null;
    wrappedDispatch = null;
  }

  var CSS = [
    'li[data-wd-deleted="1"]{background:rgba(242,48,68,.11)!important;border-left:3px solid #f23044!important;border-radius:4px!important}',
    'li[data-wd-deleted="1"] [class*="messageContent_"]{opacity:.8!important}',
    '.wd-ml-del-badge{display:inline-block;margin-left:8px;padding:1px 6px;border-radius:6px;font-size:10px;font-weight:700;vertical-align:middle;color:#ff8a95;background:rgba(242,48,68,.22);border:1px solid rgba(242,48,68,.38)}',
    'li[data-wd-edited="1"]{background:rgba(25,227,255,.07)!important;border-left:3px solid #19e3ff!important;border-radius:4px!important}',
    '.wd-ml-edit-note{margin-top:3px;font-size:11px;line-height:1.35;color:#7deaff;opacity:.92;white-space:pre-wrap;word-break:break-word}'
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
    if (!hookDispatcher()) {
      var attempts = 0;
      hookTimer = setInterval(function () {
        attempts += 1;
        if (hookDispatcher() || attempts >= 40 || !running) {
          clearInterval(hookTimer);
          hookTimer = null;
        }
      }, 1000);
    }
    if (!domObserver && document.body) {
      domObserver = new MutationObserver(scheduleDomScan);
      domObserver.observe(document.body, { childList: true, subtree: true });
    }
    scanVisibleRows();
  }

  function stop() {
    running = false;
    api.running = false;
    if (hookTimer) { clearInterval(hookTimer); hookTimer = null; }
    if (domTimer) { clearTimeout(domTimer); domTimer = null; }
    if (domObserver) { domObserver.disconnect(); domObserver = null; }
    unhookDispatcher();
    if (styleEl) { styleEl.remove(); styleEl = null; }
    document.querySelectorAll('.wd-ml-del-badge, .wd-ml-edit-note').forEach(function (el) { el.remove(); });
    document.querySelectorAll('[data-wd-deleted], [data-wd-edited]').forEach(function (el) {
      el.removeAttribute('data-wd-deleted');
      el.removeAttribute('data-wd-edited');
    });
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
    markers: DELETED_MARKERS.slice(),
    getMarker: function () { return state.deletedMarker || DEFAULT_MARKER; },
    setMarker: function (val) {
      state.deletedMarker = clampStr(val || DEFAULT_MARKER, 12) || DEFAULT_MARKER;
      document.querySelectorAll('.wd-ml-del-badge').forEach(function (el) {
        el.textContent = state.deletedMarker;
      });
      persistState();
    },
    isHooked: function () { return subscribed; },
    getDeleted: function () { return state.deleted.slice(); },
    getEdits: function () { return state.edits.slice(); },
    clearAll: function () {
      deletedIdSet.clear();
      latestEditById.clear();
      state.deletedIds = [];
      state.deleted = [];
      state.edits = [];
      document.querySelectorAll('.wd-ml-del-badge, .wd-ml-edit-note').forEach(function (el) { el.remove(); });
      document.querySelectorAll('[data-wd-deleted], [data-wd-edited]').forEach(function (el) {
        el.removeAttribute('data-wd-deleted');
        el.removeAttribute('data-wd-edited');
      });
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
