/* Would Discord — messageLogger (Anti-Delete + Anti-Edit)
   1) Перехватывает MESSAGE_DELETE / MESSAGE_DELETE_BULK через FluxDispatcher.addInterceptor
      (с запасом через обёртку dispatch): удалённые сообщения ОСТАЮТСЯ В ЧАТЕ
      и подсвечиваются красной полосой + выбранным знаком (по умолчанию ✕).
   2) Сохраняет компактный снимок удалённых сообщений и возвращает их в чат после
      перезагрузки/переключения канала (LOAD_MESSAGES_SUCCESS).
   3) Перехватывает MESSAGE_UPDATE: сохраняет историю правок («Было» -> «Стало»).
   4) Все данные хранятся СТРОГО локально на диске (%LOCALAPPDATA%\\WouldDiscord\\message-logger.json) через доверенный IPC. */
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
  var SNOWFLAKE_RE = /^\d{15,22}$/;

  var styleEl = null;
  var hookTimer = null;
  var hookAttempts = 0;
  var domObserver = null;
  var domTimer = null;
  var dispatcher = null;
  var hookMode = '';
  var interceptorFn = null;
  var origDispatch = null;
  var wrappedDispatch = null;
  var subscribed = false;
  var running = false;
  var markerChangedByUser = false;
  var enabledChangedByUser = false;
  var clearedByUser = false;
  var listeners = new Set();

  var msgCache = new Map();       // messageId -> { channelId, authorName, content, raw }
  var deletedIdSet = new Set();   // messageId
  var latestEditById = new Map(); // messageId -> { oldContent, newContent, editedAtMs }

  var state = {
    enabled: true,
    deletedMarker: DEFAULT_MARKER,
    ignoredChannels: [],
    deletedIds: [],
    deleted: [],
    edits: []
  };

  function clampStr(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max);
  }

  function safeGet(obj, key) {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
    try {
      return obj[key];
    } catch (e) {
      return undefined;
    }
  }

  function parseSnowflake(id) {
    var s = String(id || '').trim();
    if (!SNOWFLAKE_RE.test(s)) return null;
    try {
      return BigInt(s);
    } catch (e) {
      return null;
    }
  }

  function sanitizeAuthorObj(a) {
    if (!a || typeof a !== 'object') return null;
    var id = String(a.id || '').trim();
    var username = clampStr(a.username || a.global_name || a.globalName || 'Пользователь', MAX_AUTHOR_LEN) || 'Пользователь';
    var globalName = clampStr(a.global_name || a.globalName || '', MAX_AUTHOR_LEN);
    var out = {
      id: SNOWFLAKE_RE.test(id) ? id : '0',
      username: username,
      discriminator: clampStr(a.discriminator || '0', 8) || '0',
      avatar: typeof a.avatar === 'string' ? a.avatar.slice(0, 128) : null,
      bot: Boolean(a.bot)
    };
    if (globalName) out.global_name = globalName;
    return out;
  }

  function sanitizeSafeHttpsUrl(raw) {
    var s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.length > 512) return '';
    try {
      var u = new URL(s);
      if (u.protocol === 'https:' && !u.username && !u.password) return u.toString();
    } catch (e) {}
    return '';
  }

  function sanitizeAttachments(list) {
    if (!Array.isArray(list) || !list.length) return [];
    var out = [];
    for (var i = 0; i < list.length && out.length < 6; i++) {
      var a = list[i];
      if (!a || typeof a !== 'object') continue;
      var url = sanitizeSafeHttpsUrl(a.url || a.proxy_url);
      if (!url) continue;
      var att = {
        id: SNOWFLAKE_RE.test(String(a.id || '')) ? String(a.id) : String(i + 1),
        filename: clampStr(a.filename || 'file', 120) || 'file',
        size: Number.isFinite(Number(a.size)) && Number(a.size) >= 0 ? Math.min(Number(a.size), 2147483647) : 0,
        url: url,
        proxy_url: sanitizeSafeHttpsUrl(a.proxy_url) || url
      };
      if (typeof a.content_type === 'string' && a.content_type.length <= 64) {
        att.content_type = a.content_type;
      }
      if (Number.isFinite(Number(a.width)) && Number(a.width) > 0) att.width = Math.min(Number(a.width), 16384);
      if (Number.isFinite(Number(a.height)) && Number(a.height) > 0) att.height = Math.min(Number(a.height), 16384);
      out.push(att);
    }
    return out;
  }

  function sanitizeRawMessage(msg, fallbackCid) {
    if (!msg || typeof msg !== 'object') return null;
    var mid = String(msg.id || '').trim();
    var cid = String(msg.channel_id || fallbackCid || '').trim();
    if (!SNOWFLAKE_RE.test(mid) || !SNOWFLAKE_RE.test(cid)) return null;
    var rawText = typeof msg.content === 'string' ? msg.content.slice(0, MAX_CONTENT_LEN) : '';
    var ts = typeof msg.timestamp === 'string' && msg.timestamp.length <= 64
      ? msg.timestamp
      : new Date().toISOString();
    var author = sanitizeAuthorObj(msg.author) || {
      id: '0',
      username: 'Пользователь',
      discriminator: '0',
      avatar: null,
      bot: false
    };
    var cleanAtts = sanitizeAttachments(msg.attachments);
    var snapshotText = rawText.trim() ? rawText : extractContent(msg);
    return {
      id: mid,
      channel_id: cid,
      type: 0,
      content: snapshotText,
      timestamp: ts,
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: cleanAtts,
      embeds: [],
      pinned: false,
      author: author
    };
  }

  var ignoredSet = new Set();
  var ignoredChangedByUser = false;

  function normalizeChannelIdList(list) {
    var arr = Array.isArray(list) ? list : String(list || '').split(/[\s,;]+/);
    var seen = new Set();
    var out = [];
    for (var i = 0; i < arr.length && out.length < 100; i++) {
      var id = String(arr[i] || '').trim();
      if (SNOWFLAKE_RE.test(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  function applyLoadedState(raw, mergeOnly) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (!enabledChangedByUser) {
      state.enabled = raw.enabled !== false;
    }
    if (!markerChangedByUser) {
      state.deletedMarker = clampStr(raw.deletedMarker || DEFAULT_MARKER, 12) || DEFAULT_MARKER;
    }
    if (!ignoredChangedByUser && Array.isArray(raw.ignoredChannels)) {
      state.ignoredChannels = normalizeChannelIdList(raw.ignoredChannels);
      ignoredSet = new Set(state.ignoredChannels);
    }
    var loadedIds = Array.isArray(raw.deletedIds)
      ? raw.deletedIds.map(function (id) { return String(id || '').trim(); }).filter(function (id) { return SNOWFLAKE_RE.test(id); })
      : [];
    var loadedDeleted = Array.isArray(raw.deleted) ? raw.deleted.slice(0, MAX_LOGS) : [];
    var loadedEdits = Array.isArray(raw.edits) ? raw.edits.slice(0, MAX_EDITS) : [];

    if (mergeOnly && (state.deleted.length || state.edits.length)) {
      var seenDel = new Set(state.deleted.map(function (r) { return r && r.messageId; }));
      loadedDeleted.forEach(function (r) {
        if (r && r.messageId && !seenDel.has(r.messageId)) {
          state.deleted.push(r);
          seenDel.add(r.messageId);
        }
      });
      state.deleted = state.deleted.slice(0, MAX_LOGS);
      var seenEd = new Set(state.edits.map(function (r) { return r && (r.messageId + ':' + r.editedAtMs); }));
      loadedEdits.forEach(function (r) {
        var key = r && (r.messageId + ':' + r.editedAtMs);
        if (key && !seenEd.has(key)) {
          state.edits.push(r);
          seenEd.add(key);
        }
      });
      state.edits = state.edits.slice(0, MAX_EDITS);
      loadedIds.forEach(function (id) { deletedIdSet.add(id); });
      state.deletedIds = Array.from(deletedIdSet).slice(-MAX_IDS);
    } else {
      state.deletedIds = loadedIds.slice(-MAX_IDS);
      state.deleted = loadedDeleted;
      state.edits = loadedEdits;
      deletedIdSet = new Set(state.deletedIds);
    }
    state.deleted.forEach(function (r) {
      if (r && r.messageId && SNOWFLAKE_RE.test(String(r.messageId))) {
        deletedIdSet.add(String(r.messageId));
      }
    });
    latestEditById.clear();
    for (var i = state.edits.length - 1; i >= 0; i--) {
      var ed = state.edits[i];
      if (ed && ed.messageId) latestEditById.set(String(ed.messageId), ed);
    }
    scheduleDomScan();
    listeners.forEach(function (fn) { try { fn(); } catch (e) {} });
  }

  function loadState() {
    try {
      if (typeof window.localStorage !== 'undefined' && window.localStorage) {
        var raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
        if (raw) applyLoadedState(raw, false);
      }
    } catch (e) {}
    try {
      var wd = window.WouldDiscord;
      if (wd && typeof wd.getMessageLog === 'function') {
        var hadLocal = state.deleted.length > 0 || state.edits.length > 0;
        Promise.resolve(wd.getMessageLog()).then(function (diskRaw) {
          if (!diskRaw || !running || clearedByUser) return;
          applyLoadedState(diskRaw, hadLocal);
        }).catch(function () {});
      }
    } catch (e) {}
  }

  function persistState() {
    state.deletedIds = Array.from(deletedIdSet).slice(-MAX_IDS);
    state.ignoredChannels = Array.from(ignoredSet).slice(0, 100);
    var payload = {
      enabled: state.enabled,
      deletedMarker: state.deletedMarker,
      ignoredChannels: state.ignoredChannels,
      deletedIds: state.deletedIds,
      deleted: state.deleted,
      edits: state.edits
    };
    try {
      if (typeof window.localStorage !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      }
    } catch (e) {}
    try {
      var wd = window.WouldDiscord;
      if (wd && typeof wd.saveMessageLog === 'function') {
        Promise.resolve(wd.saveMessageLog(payload)).catch(function () {});
      }
    } catch (e) {}
    listeners.forEach(function (fn) {
      try { fn(); } catch (e) {}
    });
  }

  function cacheSet(msgId, entry) {
    if (!msgId || !SNOWFLAKE_RE.test(msgId)) return;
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
    if (!text && Array.isArray(msg.sticker_items) && msg.sticker_items.length) {
      var sn = clampStr(msg.sticker_items[0] && msg.sticker_items[0].name, 64);
      text = sn ? ('[стикер: ' + sn + ']') : '[стикер]';
    }
    if (!text && Array.isArray(msg.embeds) && msg.embeds.length) {
      var emb = msg.embeds[0] || {};
      var embTxt = clampStr(emb.title || emb.description || '', 120);
      text = embTxt ? ('[эмбед: ' + embTxt + ']') : '[эмбед]';
    }
    if (!text && Array.isArray(msg.attachments) && msg.attachments.length) {
      var firstFn = clampStr(msg.attachments[0] && msg.attachments[0].filename, 64);
      text = msg.attachments.length === 1 && firstFn
        ? ('[вложение: ' + firstFn + ']')
        : ('[вложение: ' + msg.attachments.length + ']');
    }
    return clampStr(text, MAX_CONTENT_LEN);
  }

  function readCleanDomText(el) {
    if (!el) return '';
    try {
      var clone = el.cloneNode(true);
      clone.querySelectorAll('.wd-ml-del-badge, .wd-ml-edit-note').forEach(function (n) { n.remove(); });
      return clampStr(clone.textContent || '', MAX_CONTENT_LEN);
    } catch (e) {
      return clampStr(el.textContent || '', MAX_CONTENT_LEN);
    }
  }

  function snapshotFromDom(channelId, messageId) {
    var contentEl = document.getElementById('message-content-' + messageId);
    var content = contentEl ? readCleanDomText(contentEl) : '';
    var row = document.getElementById('chat-messages-' + channelId + '-' + messageId)
      || (contentEl && typeof contentEl.closest === 'function' && contentEl.closest('li[id^="chat-messages-"]'));
    var authorName = '';
    if (row) {
      var userEl = row.querySelector('[class*="username_"]');
      if (userEl) authorName = clampStr(userEl.textContent || '', MAX_AUTHOR_LEN);
    }
    return { channelId: String(channelId || ''), authorName: authorName, content: content, raw: null };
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
      var contentNode = document.getElementById('message-content-' + messageId)
        || row.querySelector('[class*="messageContent_"]')
        || row.querySelector('[class*="contents_"]')
        || row;
      var existingBadge = row.querySelector('.wd-ml-del-badge');
      var markerText = state.deletedMarker || DEFAULT_MARKER;
      var delRec = state.deleted.find(function (r) { return r && r.messageId === messageId; });
      var delTip = 'Сообщение было удалено';
      if (delRec && delRec.deletedAtMs) {
        try { delTip = 'Удалено в ' + new Date(delRec.deletedAtMs).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); } catch (e) {}
      }
      if (existingBadge) {
        if (existingBadge.textContent !== markerText) existingBadge.textContent = markerText;
        if (existingBadge.title !== delTip) existingBadge.title = delTip;
      } else if (contentNode) {
        var tag = document.createElement('span');
        tag.className = 'wd-ml-del-badge';
        tag.textContent = markerText;
        tag.title = delTip;
        contentNode.appendChild(tag);
      }
      return;
    }
    var ed = latestEditById.get(messageId);
    if (ed && ed.oldContent) {
      row.setAttribute('data-wd-edited', '1');
      var oldNote = row.querySelector('.wd-ml-edit-note');
      var noteText = 'Было: ' + ed.oldContent;
      var edTip = 'Отредактировано';
      if (ed.editedAtMs) {
        try { edTip = 'Изменено в ' + new Date(ed.editedAtMs).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); } catch (e) {}
      }
      if (!oldNote) {
        var contentHost = document.getElementById('message-content-' + messageId) || row.querySelector('[class*="messageContent_"]');
        if (contentHost && contentHost.parentElement) {
          oldNote = document.createElement('div');
          oldNote.className = 'wd-ml-edit-note';
          oldNote.textContent = noteText;
          oldNote.title = edTip;
          contentHost.insertAdjacentElement('afterend', oldNote);
        }
      } else {
        if (oldNote.textContent !== noteText) oldNote.textContent = noteText;
        if (oldNote.title !== edTip) oldNote.title = edTip;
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
      if (!SNOWFLAKE_RE.test(mid)) return;

      if (!msgCache.has(mid)) {
        var contentEl = document.getElementById('message-content-' + mid);
        var userEl = row.querySelector('[class*="username_"]');
        var text = readCleanDomText(contentEl);
        if (text) {
          cacheSet(mid, {
            channelId: idAttr.slice('chat-messages-'.length, lastDash),
            authorName: userEl ? clampStr(userEl.textContent || '', MAX_AUTHOR_LEN) : '',
            content: text,
            raw: null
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
    if (!SNOWFLAKE_RE.test(mid) || deletedIdSet.has(mid)) return;
    if (cid && ignoredSet.has(cid)) return;

    var cached = msgCache.get(mid) || null;
    var domSnap = (!cached || (!cached.content && !cached.authorName)) ? snapshotFromDom(cid, mid) : null;
    var finalCid = cid || (cached && cached.channelId) || (domSnap && domSnap.channelId) || '';
    if (finalCid && ignoredSet.has(finalCid)) return;
    var authorName = clampStr((cached && cached.authorName) || (domSnap && domSnap.authorName) || 'Пользователь', MAX_AUTHOR_LEN) || 'Пользователь';
    var content = clampStr((cached && cached.content) || (domSnap && domSnap.content) || '[текст не был загружен]', MAX_CONTENT_LEN);

    var rawSnap = (cached && cached.raw) ? cached.raw : null;
    if (!rawSnap && SNOWFLAKE_RE.test(finalCid)) {
      rawSnap = sanitizeRawMessage({
        id: mid,
        channel_id: finalCid,
        content: content,
        timestamp: new Date().toISOString(),
        author: { id: '0', username: authorName, global_name: authorName }
      }, finalCid);
    }

    deletedIdSet.add(mid);
    if (deletedIdSet.size > MAX_IDS) {
      var firstId = deletedIdSet.values().next().value;
      if (firstId !== undefined) deletedIdSet.delete(firstId);
    }

    var record = {
      channelId: finalCid,
      messageId: mid,
      authorName: authorName,
      content: content,
      deletedAtMs: Date.now()
    };
    if (rawSnap) {
      record.raw = rawSnap;
      if (Array.isArray(rawSnap.attachments) && rawSnap.attachments.length) {
        record.attachments = rawSnap.attachments.map(function (a) {
          return { filename: a.filename, url: a.url };
        });
      }
    }
    state.deleted.unshift(record);
    if (state.deleted.length > MAX_LOGS) state.deleted.length = MAX_LOGS;
    var row = findRowByMsgId(finalCid, mid);
    if (row) decorateRow(row, mid);
    persistState();
  }

  function reinjectDeletedIntoChunk(action) {
    if (!state.enabled || !state.deleted.length || !Array.isArray(action.messages)) return;
    var cid = String(action.channelId || '').trim();
    if (!SNOWFLAKE_RE.test(cid)) return;

    var existing = action.messages;
    var existingIds = new Set();
    var minId = null;
    var maxId = null;
    var firstId = null;
    var lastId = null;

    for (var i = 0; i < existing.length; i++) {
      var em = existing[i];
      if (!em || !em.id) continue;
      var eid = String(em.id);
      existingIds.add(eid);
      var bi = parseSnowflake(eid);
      if (bi === null) continue;
      if (firstId === null) firstId = bi;
      lastId = bi;
      if (minId === null || bi < minId) minId = bi;
      if (maxId === null || bi > maxId) maxId = bi;
    }

    var toInsert = [];
    for (var j = 0; j < state.deleted.length; j++) {
      var rec = state.deleted[j];
      if (!rec || rec.channelId !== cid || !rec.raw || !SNOWFLAKE_RE.test(String(rec.messageId || ''))) continue;
      if (existingIds.has(rec.messageId)) continue;
      var recId = parseSnowflake(rec.messageId);
      if (recId === null) continue;
      var fits = false;
      if (existing.length === 0) {
        fits = !action.isBefore && !action.isAfter;
      } else if (!action.isBefore && minId !== null) {
        fits = recId >= minId;
      } else if (minId !== null && maxId !== null) {
        fits = recId >= minId && recId <= maxId;
      }
      if (fits) {
        var cloned = sanitizeRawMessage(rec.raw, cid);
        if (cloned) toInsert.push(cloned);
      }
    }
    if (!toInsert.length) return;

    var descending = (firstId !== null && lastId !== null) ? (firstId >= lastId) : true;
    var merged = existing.concat(toInsert);
    merged.sort(function (a, b) {
      var ba = parseSnowflake(a && a.id);
      var bb = parseSnowflake(b && b.id);
      if (ba === null || bb === null) return 0;
      if (ba === bb) return 0;
      return descending ? (ba > bb ? -1 : 1) : (ba < bb ? -1 : 1);
    });
    action.messages = merged;
  }

  function handleActionIntercept(action) {
    if (!action || typeof action !== 'object') return false;
    var type = action.type;

    if (type === 'MESSAGE_CREATE' && action.message && action.message.id) {
      var cm = action.message;
      var ccid = String(cm.channel_id || action.channelId || '');
      cacheSet(String(cm.id), {
        channelId: ccid,
        authorName: extractAuthor(cm),
        content: extractContent(cm),
        raw: sanitizeRawMessage(cm, ccid)
      });
      return false;
    }

    if (type === 'LOAD_MESSAGES_SUCCESS' && Array.isArray(action.messages)) {
      for (var i = 0; i < action.messages.length; i++) {
        var m = action.messages[i];
        if (!m || !m.id) continue;
        var mcid = String(m.channel_id || action.channelId || '');
        cacheSet(String(m.id), {
          channelId: mcid,
          authorName: extractAuthor(m),
          content: extractContent(m),
          raw: sanitizeRawMessage(m, mcid)
        });
      }
      try { reinjectDeletedIntoChunk(action); } catch (e) {}
      scheduleDomScan();
      return false;
    }

    if (type === 'MESSAGE_UPDATE' && action.message && action.message.id) {
      var msg = action.message;
      var mid = String(msg.id);
      var cid = String(msg.channel_id || action.channelId || '');
      var prev = msgCache.get(mid) || snapshotFromDom(cid, mid);
      var effUpdCid = cid || (prev && prev.channelId) || '';
      if (effUpdCid && ignoredSet.has(effUpdCid)) return false;
      var newAuthor = extractAuthor(msg) || (prev && prev.authorName) || 'Пользователь';
      var hasContentField = Object.prototype.hasOwnProperty.call(msg, 'content');
      var newContent = hasContentField ? extractContent(msg) : ((prev && prev.content) || '');

      if (state.enabled && hasContentField && prev && prev.content && newContent && prev.content !== newContent) {
        var editRec = {
          channelId: effUpdCid,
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
      var mergedMsg = (prev && prev.raw)
        ? Object.assign({}, prev.raw, msg, {
          channel_id: effUpdCid || prev.raw.channel_id,
          content: hasContentField ? msg.content : prev.raw.content,
          author: msg.author || prev.raw.author,
          attachments: Array.isArray(msg.attachments) ? msg.attachments : prev.raw.attachments,
          timestamp: (typeof msg.timestamp === 'string' && msg.timestamp) ? msg.timestamp : prev.raw.timestamp
        })
        : msg;
      var nextRaw = sanitizeRawMessage(mergedMsg, effUpdCid) || (prev && prev.raw ? Object.assign({}, prev.raw, { content: newContent }) : null);
      cacheSet(mid, { channelId: effUpdCid, authorName: newAuthor, content: newContent, raw: nextRaw });
      return false;
    }

    if (state.enabled && type === 'MESSAGE_DELETE') {
      var delId = action.id || action.messageId;
      var delCid = String(action.channelId || action.channel_id || '').trim();
      var cachedDel = delId ? msgCache.get(String(delId)) : null;
      var effDelCid = delCid || (cachedDel && cachedDel.channelId) || '';
      if (delId && (!effDelCid || !ignoredSet.has(effDelCid))) {
        recordDeleted(effDelCid, delId);
        scheduleDomScan();
        // Return true to BLOCK Discord's stores from removing the message!
        return true;
      }
    }

    if (state.enabled && type === 'MESSAGE_DELETE_BULK' && Array.isArray(action.ids)) {
      var bulkCid = String(action.channelId || action.channel_id || '').trim();
      if (!bulkCid || !ignoredSet.has(bulkCid)) {
        action.ids.forEach(function (id) {
          recordDeleted(bulkCid, id);
        });
        scheduleDomScan();
        return true;
      }
    }

    return false;
  }

  function isFluxDispatcherObj(obj, strict) {
    if (!obj || typeof obj !== 'object') return false;
    try {
      var hasCore = typeof safeGet(obj, 'dispatch') === 'function' &&
        typeof safeGet(obj, 'subscribe') === 'function' &&
        typeof safeGet(obj, 'unsubscribe') === 'function';
      if (!hasCore) return false;
      var hasInterceptorApi = typeof safeGet(obj, 'addInterceptor') === 'function' &&
        Array.isArray(safeGet(obj, '_interceptors'));
      var hasInternals = Boolean(safeGet(obj, '_actionHandlers')) && Boolean(safeGet(obj, '_subscriptions'));
      if (strict) {
        return hasInterceptorApi && Boolean(safeGet(obj, '_actionHandlers') || safeGet(obj, '_subscriptions') || safeGet(obj, '_currentDispatchActionType') !== undefined);
      }
      return hasInterceptorApi || hasInternals;
    } catch (e) {
      return false;
    }
  }

  function scanReqsForDispatcher(reqs, strict) {
    var candidateKeys = ['h', 'default', 'A', 'Z', 'ZP'];
    for (var ri = 0; ri < reqs.length; ri++) {
      var modules = reqs[ri].c;
      if (!modules || typeof modules !== 'object') continue;
      var keys = Object.keys(modules);
      for (var k = 0; k < keys.length; k++) {
        var mod = modules[keys[k]];
        var exp = safeGet(mod, 'exports');
        if (!exp || (typeof exp !== 'object' && typeof exp !== 'function')) continue;
        if (isFluxDispatcherObj(exp, strict)) return exp;
        for (var ci = 0; ci < candidateKeys.length; ci++) {
          var cv = safeGet(exp, candidateKeys[ci]);
          if (isFluxDispatcherObj(cv, strict)) return cv;
        }
        var expKeys = [];
        try { expKeys = Object.keys(exp); } catch (e) { expKeys = []; }
        if (expKeys.length <= 30) {
          for (var j = 0; j < expKeys.length; j++) {
            var v = safeGet(exp, expKeys[j]);
            if (isFluxDispatcherObj(v, strict)) return v;
          }
        }
      }
    }
    return null;
  }

  function findFluxDispatcher() {
    try {
      var chunk = window.webpackChunkdiscord_app;
      if (!chunk || typeof chunk.push !== 'function') return null;
      var reqs = [];
      chunk.push([[Symbol('wd_ml_find')], {}, function (r) {
        if (r && r.c) reqs.push(r);
      }]);
      if (!reqs.length) return null;
      // Discord chains multiple webpack runtimes onto webpackChunkdiscord_app.push;
      // the last callback is libdiscore (tiny cache), while web.*.js has thousands of modules.
      reqs.sort(function (a, b) {
        return Object.keys(b.c).length - Object.keys(a.c).length;
      });
      // Pass 1: strictly match real FluxDispatcher with addInterceptor + _interceptors
      var real = scanReqsForDispatcher(reqs, true);
      if (real) return real;
      // Pass 2: fallback requiring both _actionHandlers and _subscriptions
      return scanReqsForDispatcher(reqs, false);
    } catch (e) {}
    return null;
  }

  function hookDispatcher() {
    if (subscribed || !running) return subscribed;
    var disp = findFluxDispatcher();
    if (!disp) return false;
    try {
      dispatcher = disp;
      if (typeof safeGet(disp, 'addInterceptor') === 'function' && Array.isArray(safeGet(disp, '_interceptors'))) {
        interceptorFn = function (action) {
          try {
            return Boolean(handleActionIntercept(action));
          } catch (err) {
            return false;
          }
        };
        // Put our interceptor first so no other interceptor swallows MESSAGE_DELETE before us
        disp._interceptors.unshift(interceptorFn);
        hookMode = 'interceptor';
      } else {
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
        hookMode = 'dispatch';
      }
      subscribed = true;
      if (hookTimer) {
        clearTimeout(hookTimer);
        hookTimer = null;
      }
      listeners.forEach(function (fn) { try { fn(); } catch (e) {} });
      return true;
    } catch (e) {
      dispatcher = null;
      interceptorFn = null;
      origDispatch = null;
      wrappedDispatch = null;
      hookMode = '';
      return false;
    }
  }

  function unhookDispatcher() {
    if (dispatcher && interceptorFn && Array.isArray(safeGet(dispatcher, '_interceptors'))) {
      var idx = dispatcher._interceptors.indexOf(interceptorFn);
      if (idx !== -1) dispatcher._interceptors.splice(idx, 1);
    }
    if (dispatcher && origDispatch && dispatcher.dispatch === wrappedDispatch) {
      try { dispatcher.dispatch = origDispatch; } catch (e) {}
    }
    subscribed = false;
    hookMode = '';
    dispatcher = null;
    interceptorFn = null;
    origDispatch = null;
    wrappedDispatch = null;
  }

  function scheduleHookRetry() {
    if (!running || subscribed || hookTimer) return;
    var delay = hookAttempts < 30 ? 1000 : 2500;
    hookTimer = setTimeout(function () {
      hookTimer = null;
      if (!running || subscribed) return;
      hookAttempts += 1;
      if (!hookDispatcher()) {
        scheduleHookRetry();
      }
    }, delay);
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
      hookAttempts = 0;
      scheduleHookRetry();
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
    if (hookTimer) { clearTimeout(hookTimer); hookTimer = null; }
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
      enabledChangedByUser = true;
      state.enabled = Boolean(val);
      persistState();
    },
    markers: DELETED_MARKERS.slice(),
    getMarker: function () { return state.deletedMarker || DEFAULT_MARKER; },
    setMarker: function (val) {
      markerChangedByUser = true;
      state.deletedMarker = clampStr(val || DEFAULT_MARKER, 12) || DEFAULT_MARKER;
      document.querySelectorAll('.wd-ml-del-badge').forEach(function (el) {
        el.textContent = state.deletedMarker;
      });
      persistState();
    },
    isHooked: function () { return subscribed; },
    getStatus: function () {
      return {
        running: running,
        hooked: subscribed,
        mode: hookMode,
        attempts: hookAttempts,
        deletedCount: state.deleted.length,
        editCount: state.edits.length
      };
    },
    getIgnoredChannels: function () { return state.ignoredChannels.slice(); },
    setIgnoredChannels: function (list) {
      ignoredChangedByUser = true;
      state.ignoredChannels = normalizeChannelIdList(list);
      ignoredSet = new Set(state.ignoredChannels);
      persistState();
      return state.ignoredChannels.slice();
    },
    getDeleted: function () { return state.deleted.slice(); },
    getEdits: function () { return state.edits.slice(); },
    removeDeleted: function (messageId) {
      var mid = String(messageId || '').trim();
      if (!SNOWFLAKE_RE.test(mid)) return false;
      var before = state.deleted.length;
      state.deleted = state.deleted.filter(function (r) { return r && r.messageId !== mid; });
      var changed = state.deleted.length !== before || deletedIdSet.has(mid);
      deletedIdSet.delete(mid);
      var row = document.querySelector('li[id$="-' + mid + '"]');
      if (row) {
        row.removeAttribute('data-wd-deleted');
        var badge = row.querySelector('.wd-ml-del-badge');
        if (badge) badge.remove();
      }
      if (changed) persistState();
      return changed;
    },
    removeEdit: function (messageId, editedAtMs) {
      var mid = String(messageId || '').trim();
      var ts = Number(editedAtMs);
      if (!SNOWFLAKE_RE.test(mid)) return false;
      var before = state.edits.length;
      var removedOne = false;
      state.edits = state.edits.filter(function (r) {
        if (removedOne || !r || r.messageId !== mid) return true;
        if (Number.isFinite(ts) && r.editedAtMs !== ts) return true;
        removedOne = true;
        return false;
      });
      if (state.edits.length === before) return false;
      var nextLatest = null;
      for (var i = 0; i < state.edits.length; i++) {
        if (state.edits[i] && state.edits[i].messageId === mid) {
          nextLatest = state.edits[i];
          break;
        }
      }
      if (nextLatest) latestEditById.set(mid, nextLatest);
      else {
        latestEditById.delete(mid);
        var row = document.querySelector('li[id$="-' + mid + '"]');
        if (row) {
          row.removeAttribute('data-wd-edited');
          var note = row.querySelector('.wd-ml-edit-note');
          if (note) note.remove();
        }
      }
      persistState();
      return true;
    },
    clearAll: function () {
      clearedByUser = true;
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
