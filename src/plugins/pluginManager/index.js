/* Would Discord — pluginManager
   Менеджер пользовательских JS-плагинов (добавление, вкл/выкл, удаление).
   Запуск изолирован с перехватом ошибок, чтобы сторонний скрипт не ронял клиент. */
(function () {
  'use strict';

  var STORAGE_KEY = 'wd.userPlugins';
  var plugins = [];
  var runtimes = {}; // id -> { stop?: fn, error?: string }
  var userModified = false;

  function bridge() { return window.WouldDiscord || null; }
  function hasLocalStorage() {
    try { return typeof window.localStorage !== 'undefined' && Boolean(window.localStorage); } catch (e) { return false; }
  }

  function readLocal() {
    if (!hasLocalStorage()) return [];
    try {
      var raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) {
      return [];
    }
  }

  function writeLocal(list) {
    if (!hasLocalStorage()) return;
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
  }

  function persist(list) {
    userModified = true;
    plugins = Array.isArray(list) ? list : [];
    writeLocal(plugins);
    var b = bridge();
    if (b && typeof b.saveUserPlugins === 'function') {
      Promise.resolve(b.saveUserPlugins(plugins)).catch(function () {});
    }
  }

  function stopRuntime(id) {
    var rt = runtimes[id];
    if (!rt) return;
    if (typeof rt.stop === 'function') {
      try { rt.stop(); } catch (e) {}
    }
    delete runtimes[id];
  }

  function startRuntime(p) {
    stopRuntime(p.id);
    if (!p || !p.enabled || !p.code) return;
    try {
      var fn = new Function('ctx', '"use strict";\n' + p.code);
      var res = fn({
        pluginId: p.id,
        pluginName: p.name,
        profileStyle: window.__wdProfileStyle || null,
        modSettings: window.__wdModSettings || null
      });
      runtimes[p.id] = {
        stop: res && typeof res.stop === 'function' ? res.stop : null,
        error: ''
      };
    } catch (err) {
      runtimes[p.id] = {
        stop: null,
        error: err && err.message ? String(err.message) : String(err)
      };
    }
  }

  function syncAll() {
    plugins.forEach(function (p) {
      if (p.enabled) startRuntime(p);
      else stopRuntime(p.id);
    });
  }

  function init() {
    plugins = readLocal();
    syncAll();
    var b = bridge();
    if (b && typeof b.getUserPlugins === 'function') {
      Promise.resolve(b.getUserPlugins()).then(function (diskList) {
        if (!Array.isArray(diskList) || userModified) return;
        if (JSON.stringify(diskList) !== JSON.stringify(plugins)) {
          Object.keys(runtimes).forEach(stopRuntime);
          plugins = diskList;
          writeLocal(plugins);
          syncAll();
        }
      }).catch(function () {});
    }
  }

  window.__wdPluginManager = {
    list: function () {
      return plugins.map(function (p) {
        var rt = runtimes[p.id];
        return {
          id: p.id,
          name: p.name,
          enabled: Boolean(p.enabled),
          code: p.code,
          createdAt: p.createdAt,
          error: rt && rt.error ? rt.error : ''
        };
      });
    },
    add: function (item) {
      var MAX_PLUGINS = 64;
      var MAX_CODE_BYTES = 256 * 1024;
      if (plugins.length >= MAX_PLUGINS) throw new Error('Достигнут лимит плагинов (' + MAX_PLUGINS + ')');
      var name = (String(item && item.name || '').trim() || ('Плагин ' + (plugins.length + 1))).slice(0, 64);
      var code = String(item && item.code || '').trim();
      if (!code) throw new Error('Код плагина пуст');
      if (new TextEncoder().encode(code).length > MAX_CODE_BYTES) throw new Error('Код плагина превышает 256 КБ');
      var entry = {
        id: 'usr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        name: name,
        enabled: item && item.enabled !== false,
        code: code,
        createdAt: new Date().toISOString()
      };
      var next = plugins.concat([entry]);
      persist(next);
      if (entry.enabled) startRuntime(entry);
      return entry;
    },
    update: function (id, patch) {
      var MAX_CODE_BYTES = 256 * 1024;
      var target = null;
      var next = plugins.map(function (p) {
        if (p.id !== id) return p;
        var name = patch && patch.name !== undefined
          ? (String(patch.name || '').trim() || p.name).slice(0, 64)
          : p.name;
        var code = patch && patch.code !== undefined
          ? String(patch.code || '').trim()
          : p.code;
        if (!code) throw new Error('Код плагина пуст');
        if (new TextEncoder().encode(code).length > MAX_CODE_BYTES) throw new Error('Код плагина превышает 256 КБ');
        target = Object.assign({}, p, { name: name, code: code });
        return target;
      });
      if (!target) return null;
      persist(next);
      if (target.enabled) startRuntime(target);
      else stopRuntime(target.id);
      return target;
    },
    toggle: function (id) {
      var target = null;
      var next = plugins.map(function (p) {
        if (p.id !== id) return p;
        target = Object.assign({}, p, { enabled: !p.enabled });
        return target;
      });
      if (!target) return null;
      persist(next);
      if (target.enabled) startRuntime(target);
      else stopRuntime(target.id);
      return target;
    },
    remove: function (id) {
      stopRuntime(id);
      var next = plugins.filter(function (p) { return p.id !== id; });
      persist(next);
      return next;
    }
  };

  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
