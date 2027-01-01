/* Would Discord — modSettings & Owner Panel
   - Меню настроек мода: Настройки Discord -> Would Discord, кнопка "Would Mod" или Ctrl+Shift+M
   - Отдельная Панель владельца (защита по PIN + Discord ID в LocalAppData): кнопка замка или Ctrl+Shift+A */

(function () {
  'use strict';

  if (window.__wdModSettings && window.__wdModSettings.running) {
    window.__wdModSettings.stop();
  }

  var THEMES = [
    { id: 'material3', label: 'Material 3 Expressive' },
    { id: 'catppuccinMocha', label: 'Catppuccin Mocha' },
    { id: 'nord', label: 'Nord' },
    { id: 'liquidGlass', label: 'Liquid Glass' },
    { id: 'fluent', label: 'Windows 11 Fluent' },
    { id: 'viceCity', label: 'Vice City' },
    { id: 'amoled', label: 'AMOLED Obsidian' },
    { id: 'off', label: 'Стандартная Discord' }
  ];

  var THEME_BUNDLES = [
    {
      id: 'hyprland_night',
      label: 'Hyprland Night',
      patch: { theme: 'catppuccinMocha', accentColor: '#cba6f7', borderRadius: 12, blurStrength: 18, noBlur: false, noAnim: false, chatDensity: 'compact', compactMode: true, hideNitro: true, thinScrollbars: true }
    },
    {
      id: 'pure_amoled',
      label: 'Pure AMOLED',
      patch: { theme: 'amoled', accentColor: '#f23044', borderRadius: 8, blurStrength: 0, noBlur: true, noAnim: false, chatDensity: 'compact', compactMode: true, hideNitro: true, thinScrollbars: true }
    },
    {
      id: 'cyber_glass',
      label: 'Cyber Glass',
      patch: { theme: 'liquidGlass', accentColor: '#19e3ff', borderRadius: 18, blurStrength: 24, noBlur: false, noAnim: false, chatDensity: 'normal', compactMode: false, hideNitro: false, thinScrollbars: true }
    },
    {
      id: 'minimal_work',
      label: 'Minimal Work',
      patch: { theme: 'nord', accentColor: '#88c0d0', borderRadius: 6, blurStrength: 0, noBlur: true, noAnim: true, chatDensity: 'cozy', compactMode: false, hideNitro: true, thinScrollbars: true }
    }
  ];

  var SHAPES = [
    { id: 'circle', label: 'Круг' },
    { id: 'squircle', label: 'Скруглённый (Squircle)' },
    { id: 'flower', label: 'Цветок (Material 3)' },
    { id: 'square', label: 'Квадрат' },
    { id: 'hexagon', label: 'Шестиугольник' },
    { id: 'diamond', label: 'Ромб' }
  ];

  var FRAMES = [
    { id: 'none', label: 'Без рамки' },
    { id: 'neon', label: 'Неон' },
    { id: 'gold', label: 'Золото' },
    { id: 'ember', label: 'Огонь (Ember)' },
    { id: 'glass', label: 'Стекло (Glass)' },
    { id: 'rainbow', label: 'Радуга (анимация)' }
  ];

  var FONTS = [
    { id: '', label: 'По умолчанию' },
    { id: "'JetBrains Mono', 'Fira Code', monospace", label: 'Mono' },
    { id: "'Impact', 'Anton', sans-serif", label: 'Poster' },
    { id: "'Lilita One', cursive", label: 'Lilita' },
    { id: "'Press Start 2P', monospace", label: 'Minecraft' },
    { id: "'Lobster', cursive", label: 'Lobster' },
    { id: "'Russo One', sans-serif", label: 'Russo One' },
    { id: "'Caveat', cursive", label: 'Handwritten' }
  ];

  var styleEl = null;
  var modalEl = null;
  var inlineWrap = null;
  var inlinePanel = null;
  var observer = null;
  var colorTimer = null;
  var mlUnsub = null;
  var scrollSpyTarget = null;
  var scrollSpyHandler = null;

  function clearScrollSpy() {
    if (scrollSpyTarget && scrollSpyHandler) {
      try { scrollSpyTarget.removeEventListener('scroll', scrollSpyHandler); } catch (e) {}
    }
    scrollSpyTarget = null;
    scrollSpyHandler = null;
  }

  function clearMlUnsub() {
    if (typeof mlUnsub === 'function') {
      try { mlUnsub(); } catch (e) {}
      mlUnsub = null;
    }
  }

  var CSS = [
    '.wd-ms-nav-block{margin:4px 0 10px 0;padding:0 4px 10px 4px;border-bottom:1px solid rgba(255,255,255,.08)}',
    '.wd-ms-nav-hdr{font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted,#949ba4);padding:4px 8px 6px}',
    '.wd-ms-nav-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;margin:2px 0;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;color:var(--interactive-hover,#f5ecee);background:color-mix(in srgb,var(--wd-user-accent,#f23044) 10%,transparent);border:1px solid color-mix(in srgb,var(--wd-user-accent,#f23044) 28%,transparent);transition:background .12s,border-color .12s,color .12s}',
    '.wd-ms-nav-item:hover,.wd-ms-nav-item:focus-visible{background:color-mix(in srgb,var(--wd-user-accent,#f23044) 18%,transparent);border-color:var(--wd-user-accent,#f23044);color:#fff;outline:none}',
    '.wd-ms-nav-item.wd-active{background:color-mix(in srgb,var(--wd-user-accent,#f23044) 26%,transparent);border-color:var(--wd-user-accent,#f23044);color:#fff}',
    '.wd-ms-inline-wrap{color-scheme:dark;padding:18px 20px 44px;max-width:740px;width:100%;box-sizing:border-box;color:var(--text-normal,#f5ecee);font-family:var(--font-primary,"Segoe UI",sans-serif)}',
    'html[data-wd-platform="android"] .wd-ms-inline-wrap{padding:12px 12px 36px}',
    '.wd-ms-native-hidden{display:none!important}',
    '.wd-ms-tabs{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:5px;padding:10px 0 10px;margin:0 0 12px 0;background:var(--background-primary,var(--background-secondary,#181214));border-bottom:1px solid rgba(255,255,255,.08)}',
    '.wd-ms-modal .wd-ms-tabs{top:-18px;margin:-4px -20px 12px;padding:12px 20px 10px;background:var(--background-secondary,#181214)}',
    'html[data-wd-platform="android"] .wd-ms-tabs{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}',
    'html[data-wd-platform="android"] .wd-ms-tabs::-webkit-scrollbar{display:none}',
    '.wd-ms-tab{all:unset;box-sizing:border-box;flex:0 0 auto;padding:5px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);color:var(--text-muted,#b5bac1);font-size:12px;font-weight:600;cursor:pointer;transition:background .12s,color .12s,border-color .12s}',
    '.wd-ms-tab:hover,.wd-ms-tab.wd-active,.wd-ms-pill:hover,.wd-ms-pill.wd-active{background:var(--wd-user-accent,#f23044);color:var(--wd-on-accent,#ffffff);border-color:var(--wd-user-accent,#f23044)}',
    '.wd-ms-pill{all:unset;box-sizing:border-box;flex:0 0 auto;padding:4px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);color:var(--text-muted,#b5bac1);font-size:11px;font-weight:600;cursor:pointer;transition:background .12s,color .12s,border-color .12s}',
    '.wd-ms-sec{scroll-margin-top:92px;margin-bottom:14px;padding:12px 14px;border-radius:12px;background:rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.07);transition:border-color .2s}',
    '.wd-ms-sec.wd-sec-focus{border-color:var(--wd-user-accent,#f23044)}',
    '.wd-ms-backdrop{position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.68);display:flex;align-items:center;justify-content:center;padding:20px}',
    'html[data-wd-platform="android"] .wd-ms-backdrop{padding:8px;align-items:flex-end}',
    '.wd-ms-modal{color-scheme:dark;width:100%;max-width:632px;max-height:86vh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent;background:var(--background-secondary,#181214);color:var(--text-normal,#f5ecee);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:18px 20px;font-family:var(--font-primary,"Segoe UI",sans-serif)}',
    '.wd-ms-modal::-webkit-scrollbar,.wd-ms-list::-webkit-scrollbar{width:6px;height:6px}',
    '.wd-ms-modal::-webkit-scrollbar-track,.wd-ms-list::-webkit-scrollbar-track{background:transparent}',
    '.wd-ms-modal::-webkit-scrollbar-thumb,.wd-ms-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.2);border-radius:999px}',
    '.wd-ms-modal input[type=checkbox],.wd-ms-inline-wrap input[type=checkbox]{accent-color:var(--wd-user-accent,#f23044);width:16px;height:16px;cursor:pointer}',
    'html[data-wd-platform="android"] .wd-ms-modal{max-width:100%;max-height:90dvh;border-radius:16px;padding:14px}',
    '.wd-ms-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,.08)}',
    '.wd-ms-title{margin:0;font-size:17px;font-weight:700}',
    '.wd-ms-close{background:rgba(255,255,255,.08);color:inherit;border:none;border-radius:8px;width:30px;height:30px;cursor:pointer;font-size:15px}',
    '.wd-ms-close:hover,.wd-ms-close:focus-visible{background:rgba(255,255,255,.16);outline:2px solid var(--wd-user-accent,#f23044)}',
    '.wd-ms-sec h3{margin:0 0 10px 0;font-size:13px;font-weight:600;color:color-mix(in srgb,var(--wd-user-accent,#f23044) 75%,#ffffff)}',
    '.wd-ms-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:8px 0;font-size:13px}',
    '.wd-ms-row select,.wd-ms-row input[type=text],.wd-ms-row input[type=password],.wd-ms-input{background:#140f11;color:#f5ecee;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:6px 9px;font-size:13px}',
    '.wd-ms-row input[type=color]{background:#140f11;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:2px;width:42px;height:30px;cursor:pointer}',
    '.wd-ms-badges{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}',
    '.wd-ms-badge-chk{display:flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;background:rgba(255,255,255,.06);font-size:12px;cursor:pointer;user-select:none}',
    '.wd-ms-del{all:unset;cursor:pointer;margin-left:4px;color:#ff8a95;font-weight:700;font-size:12px;padding:0 3px}',
    '.wd-ms-grid{display:grid;grid-template-columns:64px 1fr 1fr auto;gap:6px;margin-top:8px;align-items:center}',
    '.wd-ms-list{display:flex;flex-direction:column;gap:6px;margin-top:8px}',
    '.wd-ms-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;background:rgba(255,255,255,.04);font-size:12px}',
    '.wd-ms-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.08);font-size:12px;color:var(--text-muted,#b8a9ac)}',
    '.wd-ms-btn{padding:7px 12px;border-radius:8px;border:none;font-weight:600;font-size:13px;cursor:pointer}',
    '.wd-ms-btn:focus-visible{outline:2px solid var(--wd-user-accent,#f23044);outline-offset:2px}',
    '.wd-ms-btn-sec{background:rgba(255,255,255,.09);color:inherit}',
    '.wd-ms-btn-pri{background:var(--wd-user-accent,#f23044);color:var(--wd-on-accent,#ffffff)}',
    '.wd-ms-btn-sm{padding:5px 9px;font-size:12px}',
    '.wd-supporter-card{margin-bottom:14px;padding:14px 16px;border-radius:14px;background:linear-gradient(135deg,color-mix(in srgb,var(--wd-user-accent,#f23044) 22%,#1a1114) 0%,rgba(24,18,20,.96) 100%);border:1px solid color-mix(in srgb,var(--wd-user-accent,#f23044) 48%,transparent)}',
    '.wd-supporter-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}',
    '.wd-supporter-title{font-size:14px;font-weight:700;color:#fff;display:flex;align-items:center;gap:6px}',
    '.wd-supporter-pill{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:color-mix(in srgb,var(--wd-user-accent,#f23044) 26%,transparent);color:#ffd54a;border:1px solid rgba(255,213,74,.35)}',
    '.wd-supporter-desc{font-size:12px;line-height:1.45;color:#e5d8dc;margin-bottom:10px}',
    '.wd-swatches{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
    '.wd-swatch{width:22px;height:22px;border-radius:999px;border:2px solid rgba(255,255,255,.22);cursor:pointer;padding:0;transition:transform .12s,border-color .12s}',
    '.wd-swatch:hover{transform:scale(1.12)}',
    '.wd-swatch.wd-swatch-act{border-color:#fff;box-shadow:0 0 0 2px var(--wd-user-accent,#f23044)}',
    '.wd-icon-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(98px,1fr));gap:8px;margin-top:8px}',
    '.wd-icon-card{all:unset;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 6px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.09);cursor:pointer;font-size:11px;text-align:center;color:#e6dce0;transition:border-color .12s,background .12s}',
    '.wd-icon-card:hover{background:rgba(255,255,255,.08)}',
    '.wd-icon-card.wd-icon-act{border-color:var(--wd-user-accent,#f23044);background:color-mix(in srgb,var(--wd-user-accent,#f23044) 16%,transparent);color:#fff;font-weight:600}',
    '.wd-icon-card img{width:40px;height:40px;border-radius:10px;object-fit:contain}',
    '.wd-plugin-area{width:100%;min-height:84px;box-sizing:border-box;background:#140f11;color:#f5ecee;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:12px;resize:vertical;margin-top:6px}'
  ].join('\n');

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getPS() { return window.__wdProfileStyle || null; }
  function currentTheme() { return document.documentElement.dataset.wdTheme || 'off'; }

  function closeModal() {
    clearScrollSpy();
    clearMlUnsub();
    if (colorTimer) { clearTimeout(colorTimer); colorTimer = null; }
    if (modalEl) {
      modalEl.remove();
      modalEl = null;
    }
  }

  function closeInlineSettings() {
    clearScrollSpy();
    clearMlUnsub();
    if (colorTimer) { clearTimeout(colorTimer); colorTimer = null; }
    if (inlineWrap) {
      inlineWrap.remove();
      inlineWrap = null;
    }
    if (inlinePanel) {
      Array.prototype.slice.call(inlinePanel.children).forEach(function (ch) {
        ch.classList.remove('wd-ms-native-hidden');
      });
      inlinePanel = null;
    }
    document.querySelectorAll('[data-wd-settings-btn]').forEach(function (el) {
      el.classList.remove('wd-active');
    });
  }

  async function renderSettingsBox(box, opts) {
    opts = opts || {};
    var isInline = Boolean(opts.inline);
    var ps = getPS();
    var cfg = ps ? ps.getConfig() : { enabled: true, showRegDate: true, badgeDefs: [], users: {} };
    var myId = ps && typeof ps.getMyId === 'function' ? ps.getMyId() : null;
    var me = (myId && cfg.users && cfg.users[myId])
      ? JSON.parse(JSON.stringify(cfg.users[myId]))
      : ((cfg.users && cfg.users['@me']) ? JSON.parse(JSON.stringify(cfg.users['@me'])) : {});
    if (!Array.isArray(me.badges)) me.badges = [];
    if (!me.nick) me.nick = { gradient: ['#ff3c9e', '#19e3ff'], angle: 90, animate: true, font: '' };
    if (!Array.isArray(me.nick.gradient) || me.nick.gradient.length < 2) me.nick.gradient = ['#ff3c9e', '#19e3ff'];
    if (!me.banner) me.banner = { mode: 'gradient', color1: '#f23044', color2: '#1b0c10', imageUrl: '' };
    if (!me.profileTheme) me.profileTheme = { enabled: true, primary: '#210a0f', accent: '#f23044' };

    var proxyPort = null;
    var voiceStatus = null;
    var ownerState = null;
    var appIconsData = null;
    var wd = window.WouldDiscord;
    try {
      if (wd) {
        if (typeof wd.getProxyPort === 'function') proxyPort = await wd.getProxyPort();
        if (typeof wd.getVoiceStatus === 'function') voiceStatus = await wd.getVoiceStatus();
        if (typeof wd.getOwnerState === 'function') ownerState = await wd.getOwnerState(myId);
        if (typeof wd.getAppIcons === 'function') appIconsData = await wd.getAppIcons();
      }
    } catch (e) {}

    var themeOptions = THEMES.map(function (t) {
      return '<option value="' + t.id + '"' + (currentTheme() === t.id ? ' selected' : '') + '>' + escHtml(t.label) + '</option>';
    }).join('');
    var shapeOptions = SHAPES.map(function (s) {
      return '<option value="' + s.id + '"' + ((me.shape || 'circle') === s.id ? ' selected' : '') + '>' + escHtml(s.label) + '</option>';
    }).join('');
    var frameOptions = FRAMES.map(function (f) {
      return '<option value="' + f.id + '"' + ((me.frame || 'none') === f.id ? ' selected' : '') + '>' + escHtml(f.label) + '</option>';
    }).join('');
    var fontOptions = FONTS.map(function (f) {
      return '<option value="' + escHtml(f.id) + '"' + ((me.nick.font || '') === f.id ? ' selected' : '') + '>' + escHtml(f.label) + '</option>';
    }).join('');

    var installMeta = ps && typeof ps.getInstallMeta === 'function' ? ps.getInstallMeta() : null;
    var earnedDefs = (myId && ps && typeof ps.getMyBadges === 'function') ? ps.getMyBadges() : [];

    var badgesHtml = !myId
      ? '<span style="font-size:12px;color:var(--text-muted,#b8a9ac)">Войди в аккаунт Discord, чтобы увидеть свои значки.</span>'
      : (earnedDefs.length
          ? earnedDefs.map(function (b) {
              return '<span class="wd-ms-badge-chk" title="' + escHtml(b.description || '') + '">' + escHtml(b.icon) + ' ' + escHtml(b.title) + '</span>';
            }).join('')
          : '<span style="font-size:12px;color:var(--text-muted,#b8a9ac)">Пока нет выданных значков.</span>');

    var veteranToggleHtml = (myId && installMeta && installMeta.earlyAdopter)
      ? '<div class="wd-ms-row"><span>Показывать значок «Старожил» (до 31.01.2027)</span><input id="wdVeteranShow" type="checkbox"' + (!me.hideVeteran ? ' checked' : '') + '></div>'
      : '';

    var voiceSecHtml = '';
    if (voiceStatus) {
      var stratOpts = (voiceStatus.strategies || []).map(function (st) {
        return '<option value="' + escHtml(st.id) + '"' + (voiceStatus.strategyId === st.id ? ' selected' : '') + '>' + escHtml(st.name) + '</option>';
      }).join('');
      var engineLabel = voiceStatus.engineLabel || 'Flowseal winws2';
      var statusText = voiceStatus.starting
        ? 'Запускается...'
        : voiceStatus.active
          ? 'Активен (' + engineLabel + ')'
          : voiceStatus.lastError
            ? 'Ошибка: ' + voiceStatus.lastError
            : 'Выключен (только чат)';
      var statusColor = voiceStatus.active ? '#ff6b7a' : voiceStatus.lastError ? '#f08080' : '#f4c974';

      var curTlsMode = voiceStatus.tlsSplitMode === 'multi_record' ? 'multi_record' : 'sni_record';
      var curDoh = voiceStatus.dohProvider || 'cloudflare';
      var isRustProxy = voiceStatus.proxyEngine === 'rust-would-net';
      var proxyEngineLabel = isRustProxy ? 'Rust (would-net)' : 'JS fallback (tls-split)';
      var proxyEngineColor = isRustProxy ? '#8dd1b0' : '#f4c974';
      voiceSecHtml =
        '<div class="wd-ms-sec" data-wd-sec="voice">' +
          '<h3>Голосовые каналы и сеть (без VPN)</h3>' +
          '<div class="wd-ms-row"><span>Сетевое ядро (прокси)</span><strong style="color:' + proxyEngineColor + '">' + escHtml(proxyEngineLabel) + '</strong></div>' +
          '<div class="wd-ms-row"><span>Статус обхода UDP</span><strong id="wdVoiceState" style="color:' + statusColor + '">' + escHtml(statusText) + '</strong></div>' +
          '<div class="wd-ms-row"><span>Стратегия</span><select id="wdVoiceStrat">' + stratOpts + '</select></div>' +
          '<div class="wd-ms-row"><span>DNS-over-HTTPS (DoH)</span><select id="wdDohSel">' +
            '<option value="cloudflare"' + (curDoh === 'cloudflare' ? ' selected' : '') + '>Cloudflare (1.1.1.1)</option>' +
            '<option value="google"' + (curDoh === 'google' ? ' selected' : '') + '>Google (8.8.8.8)</option>' +
            '<option value="quad9"' + (curDoh === 'quad9' ? ' selected' : '') + '>Quad9 (9.9.9.9)</option>' +
            '<option value="off"' + (curDoh === 'off' ? ' selected' : '') + '>Системный DNS</option>' +
          '</select></div>' +
          '<div class="wd-ms-row"><span>Фрагментация TLS (чат)</span><select id="wdTlsModeSel">' +
            '<option value="sni_record"' + (curTlsMode === 'sni_record' ? ' selected' : '') + '>SNI Record Split (быстрый, 2 мс)</option>' +
            '<option value="multi_record"' + (curTlsMode === 'multi_record' ? ' selected' : '') + '>Multi-Record Split (~96 байт, альтернативный)</option>' +
          '</select></div>' +
          '<div class="wd-ms-row" style="justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:10px">' +
            (wd && typeof wd.clearDohCache === 'function' ? '<button id="wdClearDnsBtn" type="button" class="wd-ms-btn wd-ms-btn-sec">Сбросить DNS</button>' : '') +
            '<button id="wdCopyDiagBtn" type="button" class="wd-ms-btn wd-ms-btn-sec">Диагностика</button>' +
            '<button id="wdProbeNetBtn" type="button" class="wd-ms-btn wd-ms-btn-sec">Проверить связь</button>' +
            (voiceStatus.active
              ? '<button id="wdVoiceToggleBtn" class="wd-ms-btn wd-ms-btn-sec">Выключить голос</button>'
              : '<button id="wdVoiceToggleBtn" class="wd-ms-btn wd-ms-btn-pri">Включить голос (1 клик)</button>') +
          '</div>' +
          '<div id="wdProbeNetOut" style="font-size:11px;color:var(--text-muted,#b8a9ac);margin-top:6px"></div>' +
        '</div>';
    }

    var hasDesktopOwner = Boolean(wd && typeof wd.setupOwner === 'function');
    var ownerBtnLabel = ownerState && ownerState.unlocked ? 'Панель владельца' : '🔒';
    var ownerBtnTitle = ownerState && ownerState.unlocked ? 'Открыть панель владельца (Ctrl+Shift+A)' : 'Панель владельца (Ctrl+Shift+A)';
    var ownerBtnHtml = hasDesktopOwner
      ? '<button id="wdOwnerBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" title="' + ownerBtnTitle + '">' + ownerBtnLabel + '</button>'
      : '';

    var hasSupporter = Boolean(ps && typeof ps.hasSupporter === 'function' && ps.hasSupporter());
    var supportUrl = (ps && typeof ps.getSupportUrl === 'function' && ps.getSupportUrl()) || 'https://t.me/Would_support';
    var supporterSecHtml =
      '<div class="wd-supporter-card" data-wd-sec="supporter">' +
        '<div class="wd-supporter-head">' +
          '<div class="wd-supporter-title">💎 Значок за поддержку Would Discord</div>' +
          '<span class="wd-supporter-pill">' + (hasSupporter ? 'АКТИВЕН' : 'От 200 ₽ или 250 ⭐') + '</span>' +
        '</div>' +
        '<div class="wd-supporter-desc">' +
          (hasSupporter
            ? 'Спасибо за поддержку! Тебе открыты эксклюзивный значок профиля <strong>💎 Поддержавший</strong> (виден всем) и фирменный переливающийся градиент на ник.'
            : 'Поддержи разработку от <strong>200 ₽</strong> или <strong>250 ⭐ Telegram Stars</strong> в чате <strong>@Would_support</strong> — получи эксклюзивный значок профиля <strong>💎 Поддержавший</strong> (виден всем пользователям) и особый переливающийся градиент на ник.') +
        '</div>' +
        (hasSupporter
          ? '<div class="wd-ms-row" style="margin:0"><span>Включить градиент поддержавшего (💎)</span><input id="wdSupporterGrad" type="checkbox"' + (me.supporterGradient ? ' checked' : '') + '></div>'
          : '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
              '<button id="wdSupportBtn" type="button" class="wd-ms-btn wd-ms-btn-pri wd-ms-btn-sm">Поддержать в @Would_support</button>' +
              (myId ? '<button id="wdCopyMyIdSupport" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Скопировать мой ID</button>' : '') +
              '<span id="wdSupportMsg" style="font-size:12px;color:#ffd54a"></span>' +
            '</div>') +
      '</div>';

    var ACCENT_PRESETS = [
      { hex: '',        title: 'По теме',     bg: 'linear-gradient(135deg,#f23044,#2b2930)' },
      { hex: '#f23044', title: 'Would Red',   bg: '#f23044' },
      { hex: '#ff6a3d', title: 'Оранж',       bg: '#ff6a3d' },
      { hex: '#ffd54a', title: 'Золото',      bg: '#ffd54a' },
      { hex: '#19e3ff', title: 'Неон Циан',   bg: '#19e3ff' },
      { hex: '#a855f7', title: 'Аметист',     bg: '#a855f7' },
      { hex: '#ff3c9e', title: 'Маджента',    bg: '#ff3c9e' }
    ];
    var curAccent = cfg.accentColor || '';
    var accentSwatchesHtml = ACCENT_PRESETS.map(function (sw) {
      var act = curAccent.toLowerCase() === sw.hex.toLowerCase() ? ' wd-swatch-act' : '';
      return '<button type="button" class="wd-swatch' + act + '" data-wd-swatch="' + escHtml(sw.hex) + '" title="' + escHtml(sw.title) + '" style="background:' + escHtml(sw.bg) + '"></button>';
    }).join('');

    var appIconsHtml = '';
    if (appIconsData && Array.isArray(appIconsData.icons) && appIconsData.icons.length) {
      appIconsHtml =
        '<div style="margin-top:10px">' +
          '<div style="font-size:12px;color:var(--text-muted,#b8a9ac);margin-bottom:4px">Иконка приложения (окно и панель задач)</div>' +
          '<div class="wd-icon-grid">' +
            appIconsData.icons.map(function (ic) {
              var act = appIconsData.active === ic.id ? ' wd-icon-act' : '';
              var safeIconUrl = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(ic.dataUrl || '')) ? ic.dataUrl : '';
              return '<button type="button" class="wd-icon-card' + act + '" data-wd-icon-id="' + escHtml(ic.id) + '">' +
                (safeIconUrl ? '<img src="' + escHtml(safeIconUrl) + '" alt="">' : '<span>🟥</span>') +
                '<span>' + escHtml(ic.label) + '</span>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>';
    }

    var pm = window.__wdPluginManager || null;
    var userPluginList = pm && typeof pm.list === 'function' ? pm.list() : [];
    var pluginsListHtml = userPluginList.length
      ? userPluginList.map(function (up) {
          return '<div class="wd-ms-item">' +
            '<div style="min-width:0;flex:1">' +
              '<strong>' + escHtml(up.name) + '</strong>' +
              (up.error ? ' <span style="color:#ff8a95">(' + escHtml(up.error) + ')</span>' : ' <span style="color:var(--text-muted,#b8a9ac)">(' + (up.enabled ? 'включён' : 'выключен') + ')</span>') +
            '</div>' +
            '<div style="display:flex;gap:6px;align-items:center">' +
              (pm && typeof pm.update === 'function' ? '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-plug-edit="' + escHtml(up.id) + '">Изм.</button>' : '') +
              '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-plug-toggle="' + escHtml(up.id) + '">' + (up.enabled ? 'Выкл' : 'Вкл') + '</button>' +
              '<button type="button" class="wd-ms-del" data-wd-plug-del="' + escHtml(up.id) + '" title="Удалить">×</button>' +
            '</div>' +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--text-muted,#b8a9ac);margin-top:6px">Пользовательских плагинов пока нет. Вставь JS-код или загрузи `.js` файл.</div>';

    var ml = window.__wdMessageLogger || null;
    var mlEnabled = ml && typeof ml.isEnabled === 'function' ? ml.isEnabled() : false;
    var mlDeleted = ml && typeof ml.getDeleted === 'function' ? ml.getDeleted() : [];
    var mlEdits = ml && typeof ml.getEdits === 'function' ? ml.getEdits() : [];
    var fmtLogTime = function (ms) {
      try { return ms ? new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : ''; } catch (e) { return ''; }
    };
    var deletedListHtml = mlDeleted.length
      ? mlDeleted.slice(0, 50).map(function (r) {
          var searchTxt = (String(r.authorName || '') + ' ' + String(r.content || '')).toLowerCase();
          var attHtml = Array.isArray(r.attachments) && r.attachments.length
            ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:2px">' + r.attachments.map(function (att) {
                var safeAttUrl = att && typeof att.url === 'string' && /^https:\/\//i.test(att.url) ? att.url : '';
                if (!safeAttUrl) return '';
                return '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-open-url="' + escHtml(safeAttUrl) + '" style="padding:2px 7px;font-size:10px;color:#ffd54a">📎 ' + escHtml(att.filename || 'файл') + '</button>';
              }).join('') + '</div>'
            : '';
          return '<div class="wd-ms-item" data-wd-log-item="1" data-wd-log-kind="del" data-wd-log-has-att="' + (Array.isArray(r.attachments) && r.attachments.length ? '1' : '0') + '" data-wd-log-q="' + escHtml(searchTxt) + '" style="flex-direction:column;align-items:flex-start;gap:4px">' +
            '<div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px">' +
              '<span style="font-size:11px;color:#ff8a95"><strong>' + escHtml(r.authorName) + '</strong> · ' + escHtml(fmtLogTime(r.deletedAtMs)) + '</span>' +
              '<div style="display:flex;align-items:center;gap:4px">' +
                '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-copy-text="' + escHtml(r.content || '') + '" style="padding:2px 8px;font-size:10px">Копировать</button>' +
                (typeof ml.removeDeleted === 'function' ? '<button type="button" class="wd-ms-del" data-wd-log-rm-del="' + escHtml(r.messageId || '') + '" title="Удалить запись">×</button>' : '') +
              '</div>' +
            '</div>' +
            '<div style="font-size:12px;word-break:break-word;white-space:pre-wrap">' + escHtml(r.content || '[пусто]') + '</div>' +
            attHtml +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--text-muted,#b8a9ac)">Удалённых сообщений пока нет.</div>';
    var editCountByMid = Object.create(null);
    mlEdits.forEach(function (er) {
      if (er && er.messageId) editCountByMid[er.messageId] = (editCountByMid[er.messageId] || 0) + 1;
    });
    var editedListHtml = mlEdits.length
      ? mlEdits.slice(0, 50).map(function (r) {
          var searchTxt = (String(r.authorName || '') + ' ' + String(r.oldContent || '') + ' ' + String(r.newContent || '')).toLowerCase();
          var chainCount = (r && r.messageId && editCountByMid[r.messageId]) || 1;
          var chainPill = chainCount > 1 ? ' <span style="padding:1px 5px;border-radius:999px;background:rgba(255,213,74,.18);font-size:10px;color:#ffd54a">×' + chainCount + '</span>' : '';
          return '<div class="wd-ms-item" data-wd-log-item="1" data-wd-log-kind="edit" data-wd-log-has-att="0" data-wd-log-q="' + escHtml(searchTxt) + '" style="flex-direction:column;align-items:flex-start;gap:4px">' +
            '<div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px">' +
              '<span style="font-size:11px;color:#ffd54a"><strong>' + escHtml(r.authorName) + '</strong> · ' + escHtml(fmtLogTime(r.editedAtMs)) + chainPill + '</span>' +
              '<div style="display:flex;align-items:center;gap:4px">' +
                '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-copy-text="' + escHtml(r.oldContent || '') + '" style="padding:2px 8px;font-size:10px">Копир. «Было»</button>' +
                (typeof ml.removeEdit === 'function' ? '<button type="button" class="wd-ms-del" data-wd-log-rm-edit="' + escHtml(r.messageId || '') + '" data-wd-log-rm-ts="' + escHtml(r.editedAtMs || '') + '" title="Удалить запись">×</button>' : '') +
              '</div>' +
            '</div>' +
            '<div style="font-size:11px;color:#ff8a95;word-break:break-word">Было: ' + escHtml(r.oldContent) + '</div>' +
            '<div style="font-size:12px;word-break:break-word">Стало: ' + escHtml(r.newContent) + '</div>' +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--text-muted,#b8a9ac)">Истории правок пока нет.</div>';
    var mlHooked = ml && typeof ml.isHooked === 'function' ? ml.isHooked() : false;
    var mlStatus = ml && typeof ml.getStatus === 'function' ? ml.getStatus() : null;
    var mlModeLabel = mlStatus && mlStatus.mode ? ' (' + mlStatus.mode + ')' : '';
    var mlMarker = ml && typeof ml.getMarker === 'function' ? ml.getMarker() : '✕';
    var mlMarkerOpts = [
      { id: '✕', label: '✕ Крестик' },
      { id: '🗑', label: '🗑 Корзина' },
      { id: '⚠', label: '⚠ Внимание' },
      { id: '⊘', label: '⊘ Запрет' },
      { id: 'удалено', label: 'Текст «удалено»' }
    ].map(function (m) {
      return '<option value="' + escHtml(m.id) + '"' + (mlMarker === m.id ? ' selected' : '') + '>' + escHtml(m.label) + '</option>';
    }).join('');
    var mlIgnored = ml && typeof ml.getIgnoredChannels === 'function' ? ml.getIgnoredChannels().join(', ') : '';
    var msgLogSecHtml = ml
      ? '<div class="wd-ms-sec" data-wd-sec="logs">' +
          '<h3>Логи сообщений (Anti-Delete + Anti-Edit)</h3>' +
          '<div class="wd-ms-row"><span>Сохранять удалённые и изменённые сообщения</span><input id="wdMsgLogEn" type="checkbox"' + (mlEnabled ? ' checked' : '') + '></div>' +
          '<div class="wd-ms-row"><span>Знак удалённого сообщения в чате</span><select id="wdMsgLogMarker">' + mlMarkerOpts + '</select></div>' +
          '<div class="wd-ms-row" style="flex-direction:column;align-items:stretch;gap:4px"><span style="font-size:12px;color:var(--text-muted,#b8a9ac)">Игнорировать каналы (ID через запятую)</span><input id="wdMsgLogIgnore" type="text" placeholder="123456789012345678, ..." value="' + escHtml(mlIgnored) + '"><span id="wdMsgLogIgnoreHint" style="font-size:11px;color:var(--text-muted,#b8a9ac)"></span></div>' +
          '<div class="wd-ms-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:8px">' +
            '<span id="wdMsgLogStatus" style="font-size:11px;color:' + (mlHooked ? '#8dd1b0' : '#f4c974') + '">' + (mlHooked ? 'Перехват активен' + escHtml(mlModeLabel) + ' · удалённые остаются в чате' : 'Ожидание подключения к Discord...') + '</span>' +
            '<div style="display:flex;gap:6px">' +
              '<button id="wdMsgLogExport" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Экспорт JSON</button>' +
              '<button id="wdMsgLogClear" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Очистить логи</button>' +
            '</div>' +
          '</div>' +
          '<div class="wd-ms-row"><input id="wdMsgLogSearch" type="text" placeholder="Поиск по автору или тексту..." style="width:100%"></div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0">' +
            '<button type="button" class="wd-ms-pill wd-active" data-wd-log-filter="all">Все</button>' +
            '<button type="button" class="wd-ms-pill" data-wd-log-filter="del">Только удаления</button>' +
            '<button type="button" class="wd-ms-pill" data-wd-log-filter="edit">Только правки</button>' +
            '<button type="button" class="wd-ms-pill" data-wd-log-filter="att">С вложениями</button>' +
          '</div>' +
          '<div id="wdMsgLogDelCount" style="font-size:12px;font-weight:600;margin:10px 0 4px;color:#ff8a95">Удалённые (' + mlDeleted.length + ')</div>' +
          '<div id="wdMsgLogDelList" class="wd-ms-list" style="max-height:190px;overflow-y:auto">' + deletedListHtml + '</div>' +
          '<div id="wdMsgLogEditCount" style="font-size:12px;font-weight:600;margin:10px 0 4px;color:#ffd54a">Изменённые (' + mlEdits.length + ')</div>' +
          '<div id="wdMsgLogEditList" class="wd-ms-list" style="max-height:190px;overflow-y:auto">' + editedListHtml + '</div>' +
        '</div>'
      : '';

    var tabsHtml =
      '<div class="wd-ms-tabs" role="tablist">' +
        '<button type="button" class="wd-ms-tab wd-active" data-wd-tab="all">Всё</button>' +
        (voiceStatus ? '<button type="button" class="wd-ms-tab" data-wd-tab="voice">Голос и сеть</button>' : '') +
        '<button type="button" class="wd-ms-tab" data-wd-tab="theme">Оформление</button>' +
        '<button type="button" class="wd-ms-tab" data-wd-tab="profile">Профиль</button>' +
        '<button type="button" class="wd-ms-tab" data-wd-tab="nick">Никнейм</button>' +
        '<button type="button" class="wd-ms-tab" data-wd-tab="badges">Значки</button>' +
        (ml ? '<button type="button" class="wd-ms-tab" data-wd-tab="logs">Логи</button>' : '') +
        '<button type="button" class="wd-ms-tab" data-wd-tab="plugins">Плагины</button>' +
      '</div>';

    var headActionHtml = isInline
      ? '<button class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm wd-ms-close" title="Назад к Discord">Назад</button>'
      : '<button class="wd-ms-close" title="Закрыть">✕</button>';

    box.innerHTML =
      '<div class="wd-ms-head">' +
        '<h2 class="wd-ms-title">Would Discord</h2>' +
        headActionHtml +
      '</div>' +
      tabsHtml +
      supporterSecHtml +
      voiceSecHtml +
      '<div class="wd-ms-sec" data-wd-sec="theme">' +
        '<h3>Оформление и иконка</h3>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">' +
          THEME_BUNDLES.map(function (b) {
            return '<button type="button" class="wd-ms-pill" data-wd-bundle="' + escHtml(b.id) + '">' + escHtml(b.label) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="wd-ms-row"><span>Тема интерфейса</span><select id="wdThemeSel">' + themeOptions + '</select></div>' +
        '<div class="wd-ms-row"><span>Акцентный цвет</span><div class="wd-swatches">' + accentSwatchesHtml + '<input id="wdAccentColor" type="color" value="' + escHtml(curAccent || '#f23044') + '" title="Свой цвет"></div></div>' +
        '<div class="wd-ms-row"><span>Плотность чата</span><select id="wdChatDensity">' +
          '<option value="compact"' + ((cfg.chatDensity === 'compact' || (!cfg.chatDensity && cfg.compactMode)) ? ' selected' : '') + '>Компактный</option>' +
          '<option value="normal"' + ((cfg.chatDensity === 'normal' || (!cfg.chatDensity && !cfg.compactMode)) ? ' selected' : '') + '>Обычный</option>' +
          '<option value="cozy"' + (cfg.chatDensity === 'cozy' ? ' selected' : '') + '>Просторный (cozy+)</option>' +
        '</select></div>' +
        '<div class="wd-ms-row"><span>Скругление углов (<strong id="wdRadiusVal">' + escHtml(cfg.borderRadius === null || cfg.borderRadius === undefined ? 'тема' : Math.round(Number(cfg.borderRadius)) + 'px') + '</strong>)</span><input id="wdBorderRadius" type="range" min="0" max="24" step="2" value="' + escHtml(cfg.borderRadius === null || cfg.borderRadius === undefined ? 12 : Math.min(24, Math.max(0, Math.round(Number(cfg.borderRadius))))) + '" style="width:140px;accent-color:var(--wd-user-accent,#f23044)"></div>' +
        '<div class="wd-ms-row"><span>Убрать шум (баннеры Nitro / Shop / подарки)</span><input id="wdHideNitro" type="checkbox"' + (cfg.hideNitro ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Тонкие скроллбары (6px)</span><input id="wdThinScrollbars" type="checkbox"' + (cfg.thinScrollbars ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Режим экономии GPU (убрать размытие)</span><input id="wdNoBlur" type="checkbox"' + (cfg.noBlur ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Меньше анимаций (макс. плавность)</span><input id="wdNoAnim" type="checkbox"' + (cfg.noAnim ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Масштаб шрифта (<strong id="wdFontScaleVal">' + escHtml(Number.isFinite(Number(cfg.fontScale)) ? Math.round(Number(cfg.fontScale)) : 100) + '%</strong>)</span><input id="wdFontScale" type="range" min="85" max="120" step="5" value="' + escHtml(Number.isFinite(Number(cfg.fontScale)) ? Math.round(Number(cfg.fontScale)) : 100) + '" style="width:140px;accent-color:var(--wd-user-accent,#f23044)"></div>' +
        '<div class="wd-ms-row"><span>Сила размытия стекла (<strong id="wdBlurVal">' + escHtml(Number.isFinite(Number(cfg.blurStrength)) ? Math.round(Number(cfg.blurStrength)) : 22) + 'px</strong>)</span><input id="wdBlurStrength" type="range" min="0" max="32" step="2" value="' + escHtml(Number.isFinite(Number(cfg.blurStrength)) ? Math.round(Number(cfg.blurStrength)) : 22) + '" style="width:140px;accent-color:var(--wd-user-accent,#f23044)"></div>' +
        '<div style="margin-top:8px">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span style="font-size:12px;color:var(--text-muted,#b8a9ac)">Свой CSS (до 32 КБ)</span><button id="wdCustomCssApply" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Применить CSS</button></div>' +
          '<textarea id="wdCustomCss" class="wd-plugin-area" style="min-height:58px" placeholder="/* Например: [class*=&quot;channelTextArea_&quot;] { opacity: .95; } */">' + escHtml(cfg.customCss || '') + '</textarea>' +
        '</div>' +
        '<div class="wd-ms-row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap">' +
          '<button id="wdCfgExportBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Экспорт JSON</button>' +
          '<button id="wdCfgCopyBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Копир. стиль</button>' +
          '<label class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" style="cursor:pointer">Импорт файла<input id="wdCfgImportFile" type="file" accept=".json" style="display:none"></label>' +
          '<button id="wdCfgResetVisualBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Сброс визуала</button>' +
          '<span id="wdCfgMsg" style="font-size:11px;color:#8dd1b0"></span>' +
        '</div>' +
        appIconsHtml +
      '</div>' +
      '<div class="wd-ms-sec" data-wd-sec="profile">' +
        '<h3>Профиль, аватар и баннер (бесплатный Nitro-стиль)</h3>' +
        '<div class="wd-ms-row"><span>Включить стилизацию профиля</span><input id="wdProfEnabled" type="checkbox"' + (cfg.enabled !== false ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Дата регистрации (Snowflake ID)</span><input id="wdRegDate" type="checkbox"' + (cfg.showRegDate !== false ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Кнопка копирования ID в профиле</span><input id="wdShowUserId" type="checkbox"' + (cfg.showUserId ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row"><span>Форма аватара</span><select id="wdShapeSel">' + shapeOptions + '</select></div>' +
        '<div class="wd-ms-row"><span>Рамка аватара</span><select id="wdFrameSel">' + frameOptions + '</select></div>' +
        '<div class="wd-ms-row"><span>Баннер профиля</span><select id="wdBannerMode">' +
          '<option value="off"' + ((me.banner.mode || 'gradient') === 'off' ? ' selected' : '') + '>Стандартный Discord</option>' +
          '<option value="gradient"' + ((me.banner.mode || 'gradient') === 'gradient' ? ' selected' : '') + '>Градиент (бесплатно)</option>' +
          '<option value="image"' + ((me.banner.mode || 'gradient') === 'image' ? ' selected' : '') + '>Своя картинка / GIF (URL)</option>' +
        '</select></div>' +
        '<div class="wd-ms-row"><span>Цвета градиента баннера</span><div style="display:flex;gap:8px;align-items:center"><input id="wdBannerC1" type="color" value="' + escHtml(me.banner.color1 || '#f23044') + '"><input id="wdBannerC2" type="color" value="' + escHtml(me.banner.color2 || '#1b0c10') + '"></div></div>' +
        '<div class="wd-ms-row"><span>URL баннера (PNG/JPG/GIF)</span><input id="wdBannerUrl" type="text" placeholder="https://..." style="width:220px" value="' + escHtml(me.banner.imageUrl || '') + '"></div>' +
        '<div class="wd-ms-row"><span>Цветная карточка профиля</span><div style="display:flex;gap:8px;align-items:center"><input id="wdCardPrimary" type="color" value="' + escHtml(me.profileTheme.primary || '#210a0f') + '" title="Фон карточки"><input id="wdCardAccent" type="color" value="' + escHtml(me.profileTheme.accent || '#f23044') + '" title="Акцент рамки"><input id="wdCardThemeEn" type="checkbox"' + (me.profileTheme.enabled !== false ? ' checked' : '') + '></div></div>' +
      '</div>' +
      '<div class="wd-ms-sec" data-wd-sec="nick">' +
        '<h3>Никнейм</h3>' +
        '<div class="wd-ms-row"><span>Шрифт ника</span><select id="wdFontSel">' + fontOptions + '</select></div>' +
        (hasSupporter
          ? ''
          : '<div style="font-size:11px;color:#ffd54a;margin:4px 0 6px">💎 Градиент ника доступен только пользователям со значком «Поддержавший» (@Would_support).</div>') +
        '<div class="wd-ms-row"' + (hasSupporter ? '' : ' style="opacity:.55"') + '><span>Градиент (цвет 1 / цвет 2)</span><div style="display:flex;gap:8px;align-items:center"><input id="wdGrad1" type="color" value="' + escHtml(me.nick.gradient[0]) + '"' + (hasSupporter ? '' : ' disabled') + '><input id="wdGrad2" type="color" value="' + escHtml(me.nick.gradient[1]) + '"' + (hasSupporter ? '' : ' disabled') + '></div></div>' +
        '<div class="wd-ms-row"' + (hasSupporter ? '' : ' style="opacity:.55"') + '><span>Угол градиента</span><select id="wdGradAngle"' + (hasSupporter ? '' : ' disabled') + '>' +
          [0, 45, 90, 135, 180].map(function (ang) {
            var curAng = Number.isFinite(Number(me.nick.angle)) ? Number(me.nick.angle) : 90;
            return '<option value="' + ang + '"' + (curAng === ang ? ' selected' : '') + '>' + ang + '°</option>';
          }).join('') +
        '</select></div>' +
        '<div class="wd-ms-row"' + (hasSupporter ? '' : ' style="opacity:.55"') + '><span>Анимация перелива градиента</span><input id="wdGradAnim" type="checkbox"' + (me.nick.animate ? ' checked' : '') + (hasSupporter ? '' : ' disabled') + '></div>' +
      '</div>' +
      '<div class="wd-ms-sec" data-wd-sec="badges">' +
        '<h3>Значки профиля</h3>' +
        veteranToggleHtml +
        '<div class="wd-ms-badges">' + badgesHtml + '</div>' +
      '</div>' +
      msgLogSecHtml +
      '<div class="wd-ms-sec" data-wd-sec="plugins">' +
        '<h3>Плагины (свои JS-расширения)</h3>' +
        '<div class="wd-ms-row">' +
          '<input id="wdPlugName" type="text" placeholder="Название плагина" style="flex:1">' +
          '<label class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" style="cursor:pointer">Загрузить .js<input id="wdPlugFile" type="file" accept=".js,.txt" style="display:none"></label>' +
          '<button id="wdPlugCancelBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" style="display:none">Отмена</button>' +
          '<button id="wdPlugAddBtn" type="button" class="wd-ms-btn wd-ms-btn-pri wd-ms-btn-sm">Добавить</button>' +
        '</div>' +
        '<textarea id="wdPlugCode" class="wd-plugin-area" placeholder="// Вставь JS-код плагина или загрузи файл .js выше"></textarea>' +
        '<div id="wdPlugErr" style="font-size:12px;color:#ff8a95;margin-top:4px"></div>' +
        '<div class="wd-ms-list">' + pluginsListHtml + '</div>' +
      '</div>' +
      '<div class="wd-ms-foot">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
          '<span>' + (wd && wd.version ? 'v' + escHtml(wd.version) + ' · ' : '') + (proxyPort ? 'TLS+DoH порт ' + proxyPort : (wd && wd.platform === 'android' ? 'Android Мод' : 'Хоткей: Ctrl+Shift+M')) + '</span>' +
          (wd && typeof wd.checkUpdate === 'function' ? '<button id="wdCheckUpdBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" style="padding:3px 8px;font-size:11px">Обновления</button><span id="wdUpdMsg" style="font-size:11px"></span>' : '') +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center">' +
          ownerBtnHtml +
          '<button id="wdResetBtn" type="button" class="wd-ms-btn wd-ms-btn-sec">Сбросить</button>' +
          (isInline ? '' : '<button id="wdDoneBtn" type="button" class="wd-ms-btn wd-ms-btn-pri">Готово</button>') +
        '</div>' +
      '</div>';

    var refreshView = opts.onRefresh || openModal;
    var doneAction = opts.onClose || closeModal;

    var customAccentInput = null;
    function applyChanges() {
      var p = getPS();
      if (!p) return;
      var nextTheme = box.querySelector('#wdThemeSel').value;
      p.setTheme(nextTheme);

      var vetEl = box.querySelector('#wdVeteranShow');
      var hideVeteran = vetEl ? !vetEl.checked : Boolean(me.hideVeteran);
      var supGradEl = box.querySelector('#wdSupporterGrad');
      var supporterGradient = supGradEl ? supGradEl.checked : Boolean(me.supporterGradient);

      var updated = p.getConfig();
      updated.enabled = box.querySelector('#wdProfEnabled').checked;
      updated.showRegDate = box.querySelector('#wdRegDate').checked;
      var showIdEl = box.querySelector('#wdShowUserId');
      if (showIdEl) updated.showUserId = showIdEl.checked;
      var densityEl = box.querySelector('#wdChatDensity');
      if (densityEl) {
        var dVal = ['compact', 'normal', 'cozy'].indexOf(densityEl.value) !== -1 ? densityEl.value : 'normal';
        updated.chatDensity = dVal;
        updated.compactMode = dVal === 'compact';
      }
      var hideNitroEl = box.querySelector('#wdHideNitro');
      if (hideNitroEl) updated.hideNitro = hideNitroEl.checked;
      var thinScrollEl = box.querySelector('#wdThinScrollbars');
      if (thinScrollEl) updated.thinScrollbars = thinScrollEl.checked;
      var radRangeEl = box.querySelector('#wdBorderRadius');
      if (radRangeEl && radRangeEl.dataset.wdTouched === '1') {
        updated.borderRadius = Math.min(24, Math.max(0, Math.round(Number(radRangeEl.value) || 0)));
      }
      var noBlurEl = box.querySelector('#wdNoBlur');
      if (noBlurEl) updated.noBlur = noBlurEl.checked;
      var noAnimEl = box.querySelector('#wdNoAnim');
      if (noAnimEl) updated.noAnim = noAnimEl.checked;
      var fontScaleEl = box.querySelector('#wdFontScale');
      if (fontScaleEl) updated.fontScale = Math.min(120, Math.max(85, Math.round(Number(fontScaleEl.value) || 100)));
      var blurEl = box.querySelector('#wdBlurStrength');
      if (blurEl) updated.blurStrength = Math.min(32, Math.max(0, Math.round(Number(blurEl.value) || 0)));
      var customCssEl = box.querySelector('#wdCustomCss');
      if (customCssEl) updated.customCss = String(customCssEl.value || '').slice(0, 32768);
      updated.theme = nextTheme;
      if (customAccentInput !== null) updated.accentColor = customAccentInput;
      updated.users = updated.users || {};
      var gradAngEl = box.querySelector('#wdGradAngle');
      var gradAngVal = gradAngEl ? Number(gradAngEl.value) : 90;
      if (!Number.isFinite(gradAngVal)) gradAngVal = 90;
      updated.users['@me'] = Object.assign({}, updated.users['@me'] || {}, {
        hideVeteran: hideVeteran,
        supporterGradient: supporterGradient,
        shape: box.querySelector('#wdShapeSel').value,
        frame: box.querySelector('#wdFrameSel').value,
        banner: {
          mode: box.querySelector('#wdBannerMode').value,
          color1: box.querySelector('#wdBannerC1').value,
          color2: box.querySelector('#wdBannerC2').value,
          imageUrl: (box.querySelector('#wdBannerUrl').value || '').trim()
        },
        profileTheme: {
          enabled: box.querySelector('#wdCardThemeEn').checked,
          primary: box.querySelector('#wdCardPrimary').value,
          accent: box.querySelector('#wdCardAccent').value
        },
        nick: {
          font: box.querySelector('#wdFontSel').value,
          gradient: [box.querySelector('#wdGrad1').value, box.querySelector('#wdGrad2').value],
          angle: gradAngVal,
          animate: box.querySelector('#wdGradAnim').checked
        }
      });
      if (myId && updated.users[myId]) {
        updated.users[myId] = Object.assign({}, updated.users[myId], {
          hideVeteran: hideVeteran,
          supporterGradient: supporterGradient,
          shape: updated.users['@me'].shape,
          frame: updated.users['@me'].frame,
          banner: updated.users['@me'].banner,
          profileTheme: updated.users['@me'].profileTheme,
          nick: updated.users['@me'].nick
        });
      }
      p.setConfig(updated);
    }

    box.querySelectorAll('[data-wd-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        var key = tab.getAttribute('data-wd-tab');
        box.querySelectorAll('[data-wd-tab]').forEach(function (t) { t.classList.remove('wd-active'); });
        tab.classList.add('wd-active');
        box.querySelectorAll('.wd-ms-sec').forEach(function (s) { s.classList.remove('wd-sec-focus'); });
        if (key === 'all') {
          var first = box.querySelector('.wd-ms-tabs');
          if (first) first.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        var targetSec = box.querySelector('[data-wd-sec="' + key + '"]');
        if (targetSec) {
          targetSec.classList.add('wd-sec-focus');
          targetSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    clearScrollSpy();
    var scroller = isInline ? (inlinePanel || box) : box;
    if (scroller && typeof scroller.addEventListener === 'function') {
      var spyRaf = false;
      scrollSpyTarget = scroller;
      scrollSpyHandler = function () {
        if (spyRaf) return;
        spyRaf = true;
        requestAnimationFrame(function () {
          spyRaf = false;
          var secs = box.querySelectorAll('[data-wd-sec]');
          if (!secs.length) return;
          var rootTop = scroller.getBoundingClientRect().top + 96;
          var activeKey = 'all';
          if (scroller.scrollTop > 40) {
            for (var si = 0; si < secs.length; si++) {
              var rect = secs[si].getBoundingClientRect();
              if (rect.top <= rootTop + 20) activeKey = secs[si].getAttribute('data-wd-sec') || activeKey;
            }
          }
          box.querySelectorAll('[data-wd-tab]').forEach(function (t) {
            t.classList.toggle('wd-active', t.getAttribute('data-wd-tab') === activeKey);
          });
        });
      };
      scroller.addEventListener('scroll', scrollSpyHandler, { passive: true });
    }

    box.querySelector('.wd-ms-close').addEventListener('click', doneAction);
    var doneBtn = box.querySelector('#wdDoneBtn');
    if (doneBtn) doneBtn.addEventListener('click', doneAction);
    var ownerBtn = box.querySelector('#wdOwnerBtn');
    if (ownerBtn) ownerBtn.addEventListener('click', openOwnerPanel);
    box.querySelector('#wdResetBtn').addEventListener('click', function () {
      try {
        if (typeof window.localStorage !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem('wd.profileStyle.config');
          window.localStorage.removeItem('wd.theme');
        }
      } catch (e) {}
      var p = getPS();
      if (p && typeof p.resetConfig === 'function') {
        p.resetConfig();
      } else if (p) {
        p.setTheme('material3');
        p.stop();
        p.start();
      }
      refreshView();
    });

    box.querySelectorAll('select:not(#wdVoiceStrat):not(#wdTlsModeSel):not(#wdDohSel):not(#wdMsgLogMarker), input[type=checkbox]:not(#wdMsgLogEn)').forEach(function (el) {
      el.addEventListener('change', applyChanges);
    });
    var dohSel = box.querySelector('#wdDohSel');
    if (dohSel && wd && typeof wd.setDohProvider === 'function') {
      dohSel.addEventListener('change', function () {
        var out = box.querySelector('#wdProbeNetOut');
        wd.setDohProvider(dohSel.value).then(function () {
          if (out) out.textContent = 'DoH обновлён: ' + dohSel.value + ' (для Chromium DoH применится после перезапуска).';
        }).catch(function () {});
      });
    }
    var clearDnsBtn = box.querySelector('#wdClearDnsBtn');
    if (clearDnsBtn && wd && typeof wd.clearDohCache === 'function') {
      clearDnsBtn.addEventListener('click', function () {
        var out = box.querySelector('#wdProbeNetOut');
        clearDnsBtn.disabled = true;
        wd.clearDohCache().then(function (res) {
          if (out) {
            out.style.color = '#8dd1b0';
            out.textContent = 'DNS-кэш очищен (удалено записей: ' + (res && typeof res.cleared === 'number' ? res.cleared : 0) + ').';
          }
        }).catch(function () {
          if (out) { out.style.color = '#ff8a95'; out.textContent = 'Не удалось очистить DNS-кэш.'; }
        }).finally(function () {
          clearDnsBtn.disabled = false;
        });
      });
    }
    var copyDiagBtn = box.querySelector('#wdCopyDiagBtn');
    if (copyDiagBtn) {
      copyDiagBtn.addEventListener('click', async function () {
        var out = box.querySelector('#wdProbeNetOut');
        copyDiagBtn.disabled = true;
        try {
          var vs = (wd && typeof wd.getVoiceStatus === 'function') ? await wd.getVoiceStatus() : voiceStatus;
          var lines = [
            'Would Discord ' + (wd && wd.version ? 'v' + wd.version : ''),
            'Platform: ' + ((vs && vs.platformOs) || (wd && wd.platform) || 'unknown'),
            'Proxy engine: ' + ((vs && vs.proxyEngine) || 'unknown'),
            'Engine: ' + ((vs && vs.engineLabel) || 'none'),
            'Voice active: ' + (vs && vs.active ? 'yes' : 'no'),
            'Strategy: ' + ((vs && vs.strategyId) || 'n/a'),
            'DoH: ' + ((vs && vs.dohProvider) || 'n/a'),
            'TLS split: ' + ((vs && vs.tlsSplitMode) || 'n/a'),
            'Proxy port: ' + (proxyPort || 'direct'),
            'Theme: ' + currentTheme()
          ];
          if (vs && vs.lastError) lines.push('Last error: ' + String(vs.lastError).slice(0, 160));
          var diagText = lines.join('\n');
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(diagText);
          }
          if (out) { out.style.color = '#8dd1b0'; out.textContent = 'Диагностика скопирована (без токенов и личных данных).'; }
        } catch (e) {
          if (out) { out.style.color = '#ff8a95'; out.textContent = 'Не удалось скопировать диагностику.'; }
        } finally {
          copyDiagBtn.disabled = false;
        }
      });
    }
    var customCssApply = box.querySelector('#wdCustomCssApply');
    if (customCssApply) {
      customCssApply.addEventListener('click', function () {
        applyChanges();
        var msg = box.querySelector('#wdCfgMsg');
        if (msg) { msg.style.color = '#8dd1b0'; msg.textContent = 'CSS применён!'; }
      });
    }
    var fontScaleRange = box.querySelector('#wdFontScale');
    if (fontScaleRange) {
      fontScaleRange.addEventListener('input', function () {
        var lbl = box.querySelector('#wdFontScaleVal');
        if (lbl) lbl.textContent = fontScaleRange.value + '%';
        applyChanges();
      });
    }
    var blurRange = box.querySelector('#wdBlurStrength');
    if (blurRange) {
      blurRange.addEventListener('input', function () {
        var lbl = box.querySelector('#wdBlurVal');
        if (lbl) lbl.textContent = blurRange.value + 'px';
        applyChanges();
      });
    }
    var probeNetBtn = box.querySelector('#wdProbeNetBtn');
    if (probeNetBtn && wd && typeof wd.probeNetwork === 'function') {
      probeNetBtn.addEventListener('click', async function () {
        var out = box.querySelector('#wdProbeNetOut');
        probeNetBtn.disabled = true;
        if (out) out.textContent = 'Проверяю API, Gateway и CDN...';
        try {
          var res = await wd.probeNetwork();
          if (out && res && Array.isArray(res.results)) {
            out.innerHTML = res.results.map(function (r) {
              var col = r.ok ? '#8dd1b0' : '#ff8a95';
              var lbl = r.ok ? (r.latencyMs + ' мс') : ('ошибка' + (r.error ? ': ' + r.error : ''));
              return '<span style="margin-right:10px;color:' + col + '">● ' + escHtml(r.label) + ': ' + escHtml(lbl) + '</span>';
            }).join('');
          }
        } catch (err) {
          if (out) out.textContent = 'Ошибка проверки: ' + (err && err.message ? err.message : 'сеть');
        } finally {
          probeNetBtn.disabled = false;
        }
      });
    }
    var checkUpdBtn = box.querySelector('#wdCheckUpdBtn');
    if (checkUpdBtn && wd && typeof wd.checkUpdate === 'function') {
      checkUpdBtn.addEventListener('click', async function () {
        var msgEl = box.querySelector('#wdUpdMsg');
        checkUpdBtn.disabled = true;
        if (msgEl) { msgEl.style.color = '#b8a9ac'; msgEl.textContent = 'Проверка...'; }
        try {
          var info = await wd.checkUpdate();
          if (!msgEl) return;
          if (!info || !info.ok) {
            msgEl.style.color = '#f4c974';
            msgEl.textContent = 'Не удалось проверить';
          } else if (info.hasUpdate) {
            msgEl.style.color = '#8dd1b0';
            msgEl.innerHTML = 'Доступна <button type="button" class="wd-ms-btn wd-ms-btn-pri wd-ms-btn-sm" data-wd-open-url="' + escHtml(info.url || '') + '" style="padding:2px 7px;font-size:10px;margin-left:4px">' + escHtml(info.latestTag) + '</button>';
            var openBtn = msgEl.querySelector('[data-wd-open-url]');
            if (openBtn) {
              openBtn.addEventListener('click', function () {
                var u = openBtn.getAttribute('data-wd-open-url') || '';
                if (/^https:\/\//i.test(u) && wd && typeof wd.openExternal === 'function') wd.openExternal(u);
              });
            }
          } else {
            msgEl.style.color = '#8dd1b0';
            msgEl.textContent = 'Актуально (v' + info.currentVersion + ')';
          }
        } catch (e) {
          if (msgEl) { msgEl.style.color = '#f4c974'; msgEl.textContent = 'Ошибка проверки'; }
        } finally {
          checkUpdBtn.disabled = false;
        }
      });
    }
    var radiusRange = box.querySelector('#wdBorderRadius');
    if (radiusRange) {
      radiusRange.addEventListener('input', function () {
        radiusRange.dataset.wdTouched = '1';
        var lbl = box.querySelector('#wdRadiusVal');
        if (lbl) lbl.textContent = radiusRange.value + 'px';
        applyChanges();
      });
    }
    box.querySelectorAll('[data-wd-bundle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-wd-bundle');
        var found = THEME_BUNDLES.find(function (b) { return b.id === id; });
        var p = getPS();
        if (!found || !p) return;
        p.setConfig(Object.assign({}, found.patch));
        p.setTheme(found.patch.theme);
        refreshView();
      });
    });
    var cfgResetVisualBtn = box.querySelector('#wdCfgResetVisualBtn');
    if (cfgResetVisualBtn) {
      cfgResetVisualBtn.addEventListener('click', function () {
        var p = getPS();
        if (!p) return;
        p.setConfig({
          theme: 'material3',
          accentColor: '',
          noBlur: false,
          noAnim: false,
          compactMode: false,
          chatDensity: 'normal',
          borderRadius: null,
          hideNitro: false,
          thinScrollbars: false,
          fontScale: 100,
          blurStrength: 22,
          customCss: ''
        });
        p.setTheme('material3');
        refreshView();
      });
    }
    function buildVisualExport(raw) {
      raw = raw || {};
      var out = {
        theme: ['material3', 'catppuccinMocha', 'nord', 'liquidGlass', 'fluent', 'viceCity', 'amoled', 'off'].indexOf(raw.theme) !== -1 ? raw.theme : 'material3',
        accentColor: typeof raw.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accentColor) ? raw.accentColor.toLowerCase() : '',
        chatDensity: ['compact', 'normal', 'cozy'].indexOf(raw.chatDensity) !== -1 ? raw.chatDensity : (raw.compactMode ? 'compact' : 'normal'),
        compactMode: Boolean(raw.compactMode || raw.chatDensity === 'compact'),
        borderRadius: Number.isFinite(Number(raw.borderRadius)) ? Math.min(24, Math.max(0, Math.round(Number(raw.borderRadius)))) : null,
        hideNitro: Boolean(raw.hideNitro),
        thinScrollbars: Boolean(raw.thinScrollbars),
        noBlur: Boolean(raw.noBlur),
        noAnim: Boolean(raw.noAnim),
        fontScale: Number.isFinite(Number(raw.fontScale)) ? Math.min(120, Math.max(85, Math.round(Number(raw.fontScale)))) : 100,
        blurStrength: Number.isFinite(Number(raw.blurStrength)) ? Math.min(32, Math.max(0, Math.round(Number(raw.blurStrength)))) : 22,
        customCss: typeof raw.customCss === 'string' ? raw.customCss.slice(0, 32768) : ''
      };
      return out;
    }
    var cfgCopyBtn = box.querySelector('#wdCfgCopyBtn');
    if (cfgCopyBtn) {
      cfgCopyBtn.addEventListener('click', function () {
        var p = getPS();
        if (!p) return;
        var msg = box.querySelector('#wdCfgMsg');
        try {
          var txt = JSON.stringify(buildVisualExport(p.getConfig()), null, 2);
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(txt);
          }
          if (msg) { msg.style.color = '#8dd1b0'; msg.textContent = 'Стиль скопирован!'; }
        } catch (e) {
          if (msg) { msg.style.color = '#ff8a95'; msg.textContent = 'Ошибка копирования'; }
        }
      });
    }
    var cfgExportBtn = box.querySelector('#wdCfgExportBtn');
    if (cfgExportBtn) {
      cfgExportBtn.addEventListener('click', function () {
        var p = getPS();
        if (!p) return;
        try {
          var dump = buildVisualExport(p.getConfig());
          var blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
          var url = URL.createObjectURL(blob);
          var link = document.createElement('a');
          link.href = url;
          link.download = 'would-discord-style.json';
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
          var msg = box.querySelector('#wdCfgMsg');
          if (msg) { msg.style.color = '#8dd1b0'; msg.textContent = 'Стиль экспортирован!'; }
        } catch (e) {}
      });
    }
    var cfgImportFile = box.querySelector('#wdCfgImportFile');
    if (cfgImportFile) {
      cfgImportFile.addEventListener('change', function () {
        var f = cfgImportFile.files && cfgImportFile.files[0];
        var msg = box.querySelector('#wdCfgMsg');
        if (!f) return;
        if (f.size > 128 * 1024) {
          if (msg) { msg.style.color = '#ff8a95'; msg.textContent = 'Файл слишком большой (макс. 128 КБ).'; }
          cfgImportFile.value = '';
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var parsed = JSON.parse(String(reader.result || 'null'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('Некорректный JSON');
            }
            var p = getPS();
            if (!p) return;
            var safePatch = {};
            if (typeof parsed.enabled === 'boolean') safePatch.enabled = parsed.enabled;
            if (typeof parsed.showRegDate === 'boolean') safePatch.showRegDate = parsed.showRegDate;
            if (typeof parsed.showUserId === 'boolean') safePatch.showUserId = parsed.showUserId;
            if (typeof parsed.noBlur === 'boolean') safePatch.noBlur = parsed.noBlur;
            if (typeof parsed.noAnim === 'boolean') safePatch.noAnim = parsed.noAnim;
            else if (typeof parsed.reduceMotion === 'boolean') safePatch.noAnim = parsed.reduceMotion;
            if (typeof parsed.chatDensity === 'string' && ['compact', 'normal', 'cozy'].indexOf(parsed.chatDensity) !== -1) {
              safePatch.chatDensity = parsed.chatDensity;
              safePatch.compactMode = parsed.chatDensity === 'compact';
            } else if (typeof parsed.compactMode === 'boolean') {
              safePatch.compactMode = parsed.compactMode;
              safePatch.chatDensity = parsed.compactMode ? 'compact' : 'normal';
            } else if (typeof parsed.messageDensity === 'string' && ['compact', 'normal', 'cozy'].indexOf(parsed.messageDensity) !== -1) {
              safePatch.chatDensity = parsed.messageDensity;
              safePatch.compactMode = parsed.messageDensity === 'compact';
            }
            if (parsed.borderRadius === null) safePatch.borderRadius = null;
            else if (parsed.borderRadius !== undefined && parsed.borderRadius !== '' && Number.isFinite(Number(parsed.borderRadius))) {
              safePatch.borderRadius = Math.min(24, Math.max(0, Math.round(Number(parsed.borderRadius))));
            }
            if (typeof parsed.hideNitro === 'boolean') safePatch.hideNitro = parsed.hideNitro;
            if (typeof parsed.thinScrollbars === 'boolean') safePatch.thinScrollbars = parsed.thinScrollbars;
            if (Number.isFinite(Number(parsed.fontScale))) safePatch.fontScale = Math.min(120, Math.max(85, Math.round(Number(parsed.fontScale))));
            if (Number.isFinite(Number(parsed.blurStrength))) safePatch.blurStrength = Math.min(32, Math.max(0, Math.round(Number(parsed.blurStrength))));
            if (typeof parsed.customCss === 'string') safePatch.customCss = parsed.customCss.slice(0, 32768);
            if (typeof parsed.theme === 'string' && ['material3', 'catppuccinMocha', 'nord', 'liquidGlass', 'fluent', 'viceCity', 'amoled', 'off'].indexOf(parsed.theme) !== -1) {
              safePatch.theme = parsed.theme;
            }
            if (typeof parsed.accentColor === 'string' && (parsed.accentColor === '' || /^#[0-9a-f]{6}$/i.test(parsed.accentColor))) {
              safePatch.accentColor = parsed.accentColor;
            }
            if (!Object.keys(safePatch).length) throw new Error('Нет подходящих полей');
            p.setConfig(safePatch);
            if (typeof safePatch.theme === 'string') p.setTheme(safePatch.theme);
            refreshView();
          } catch (err) {
            if (msg) { msg.style.color = '#ff8a95'; msg.textContent = 'Ошибка импорта JSON'; }
          }
        };
        reader.readAsText(f);
      });
    }
    var msgLogMarkerSel = box.querySelector('#wdMsgLogMarker');
    if (msgLogMarkerSel && ml && typeof ml.setMarker === 'function') {
      msgLogMarkerSel.addEventListener('change', function () {
        ml.setMarker(msgLogMarkerSel.value);
      });
    }
    var tlsModeSel = box.querySelector('#wdTlsModeSel');
    if (tlsModeSel && wd && typeof wd.setTlsSplitMode === 'function') {
      tlsModeSel.addEventListener('change', function () {
        wd.setTlsSplitMode(tlsModeSel.value).catch(function () {});
      });
    }
    var msgLogEn = box.querySelector('#wdMsgLogEn');
    if (msgLogEn && ml) {
      msgLogEn.addEventListener('change', function () {
        ml.setEnabled(msgLogEn.checked);
      });
    }
    var msgLogIgnore = box.querySelector('#wdMsgLogIgnore');
    if (msgLogIgnore && ml && typeof ml.setIgnoredChannels === 'function') {
      msgLogIgnore.addEventListener('change', function () {
        var rawTokens = String(msgLogIgnore.value || '').split(/[\s,;]+/).filter(Boolean);
        var next = ml.setIgnoredChannels(msgLogIgnore.value);
        msgLogIgnore.value = next.join(', ');
        var hint = box.querySelector('#wdMsgLogIgnoreHint');
        if (hint) {
          var dropped = rawTokens.length > next.length;
          hint.style.color = dropped ? '#f4c974' : '#8dd1b0';
          hint.textContent = dropped
            ? ('Сохранено ID: ' + next.length + ' (некорректные значения пропущены)')
            : (next.length ? ('Игнорируется каналов: ' + next.length) : 'Игнор-список очищен');
        }
      });
    }
    var msgLogClear = box.querySelector('#wdMsgLogClear');
    if (msgLogClear && ml) {
      msgLogClear.addEventListener('click', function () {
        ml.clearAll();
        refreshView();
      });
    }
    var msgLogExport = box.querySelector('#wdMsgLogExport');
    if (msgLogExport && ml) {
      msgLogExport.addEventListener('click', function () {
        try {
          var dump = {
            exportedAt: new Date().toISOString(),
            deleted: typeof ml.getDeleted === 'function' ? ml.getDeleted() : [],
            edits: typeof ml.getEdits === 'function' ? ml.getEdits() : []
          };
          var blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
          var url = URL.createObjectURL(blob);
          var link = document.createElement('a');
          link.href = url;
          link.download = 'would-discord-logs.json';
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
        } catch (e) {}
      });
    }
    var msgLogSearch = box.querySelector('#wdMsgLogSearch');
    var activeLogFilter = 'all';
    function applyLogFilters() {
      var q = msgLogSearch ? (msgLogSearch.value || '').trim().toLowerCase() : '';
      var countMatches = function (sel) {
        var host = box.querySelector(sel);
        if (!host) return { shown: 0, total: 0 };
        var items = host.querySelectorAll('[data-wd-log-item]');
        var shown = 0;
        items.forEach(function (item) {
          var hay = item.getAttribute('data-wd-log-q') || '';
          var kind = item.getAttribute('data-wd-log-kind') || '';
          var hasAtt = item.getAttribute('data-wd-log-has-att') === '1';
          var matchQ = !q || hay.indexOf(q) !== -1;
          var matchF = activeLogFilter === 'all'
            || (activeLogFilter === 'del' && kind === 'del')
            || (activeLogFilter === 'edit' && kind === 'edit')
            || (activeLogFilter === 'att' && hasAtt);
          var match = matchQ && matchF;
          item.style.display = match ? '' : 'none';
          if (match) shown++;
        });
        return { shown: shown, total: items.length };
      };
      var delM = countMatches('#wdMsgLogDelList');
      var edM = countMatches('#wdMsgLogEditList');
      var delCnt = box.querySelector('#wdMsgLogDelCount');
      var edCnt = box.querySelector('#wdMsgLogEditCount');
      var delAll = (ml && typeof ml.getDeleted === 'function') ? ml.getDeleted().length : delM.total;
      var edAll = (ml && typeof ml.getEdits === 'function') ? ml.getEdits().length : edM.total;
      var filtered = Boolean(q || activeLogFilter !== 'all');
      if (delCnt) delCnt.textContent = filtered ? ('Удалённые (' + delM.shown + '/' + delAll + ')') : ('Удалённые (' + delAll + ')');
      if (edCnt) edCnt.textContent = filtered ? ('Изменённые (' + edM.shown + '/' + edAll + ')') : ('Изменённые (' + edAll + ')');
    }
    if (msgLogSearch) {
      msgLogSearch.addEventListener('input', applyLogFilters);
    }
    box.querySelectorAll('[data-wd-log-filter]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeLogFilter = btn.getAttribute('data-wd-log-filter') || 'all';
        box.querySelectorAll('[data-wd-log-filter]').forEach(function (b) {
          b.classList.toggle('wd-active', b === btn);
        });
        applyLogFilters();
      });
    });
    box.querySelectorAll('[data-wd-copy-text]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var text = btn.getAttribute('data-wd-copy-text') || '';
        try {
          navigator.clipboard.writeText(text);
          var orig = btn.textContent;
          btn.textContent = 'Скопировано!';
          setTimeout(function () { btn.textContent = orig; }, 1200);
        } catch (e) {}
      });
    });
    box.querySelectorAll('[data-wd-log-rm-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!ml || typeof ml.removeDeleted !== 'function') return;
        ml.removeDeleted(btn.getAttribute('data-wd-log-rm-del') || '');
        refreshView();
      });
    });
    box.querySelectorAll('[data-wd-log-rm-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!ml || typeof ml.removeEdit !== 'function') return;
        ml.removeEdit(btn.getAttribute('data-wd-log-rm-edit') || '', btn.getAttribute('data-wd-log-rm-ts') || '');
        refreshView();
      });
    });
    box.querySelectorAll('[data-wd-open-url]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var url = btn.getAttribute('data-wd-open-url') || '';
        if (!/^https:\/\//i.test(url)) return;
        if (wd && typeof wd.openExternal === 'function') wd.openExternal(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
      });
    });
    clearMlUnsub();
    if (ml && typeof ml.onChange === 'function') {
      mlUnsub = ml.onChange(function () {
        var statusEl = box.querySelector('#wdMsgLogStatus');
        var delCnt = box.querySelector('#wdMsgLogDelCount');
        var editCnt = box.querySelector('#wdMsgLogEditCount');
        var hookedNow = typeof ml.isHooked === 'function' && ml.isHooked();
        var st = typeof ml.getStatus === 'function' ? ml.getStatus() : null;
        if (statusEl) {
          statusEl.style.color = hookedNow ? '#8dd1b0' : '#f4c974';
          statusEl.textContent = hookedNow
            ? ('Перехват активен' + (st && st.mode ? ' (' + st.mode + ')' : '') + ' · удалённые остаются в чате')
            : 'Ожидание подключения к Discord...';
        }
        if (delCnt && typeof ml.getDeleted === 'function') {
          delCnt.textContent = 'Удалённые (' + ml.getDeleted().length + ')';
        }
        if (editCnt && typeof ml.getEdits === 'function') {
          editCnt.textContent = 'Изменённые (' + ml.getEdits().length + ')';
        }
      });
    }
    var bannerUrlInput = box.querySelector('#wdBannerUrl');
    if (bannerUrlInput) {
      bannerUrlInput.addEventListener('change', applyChanges);
    }
    var accentInput = box.querySelector('#wdAccentColor');
    if (accentInput) {
      accentInput.addEventListener('input', function () {
        customAccentInput = accentInput.value;
        if (colorTimer) clearTimeout(colorTimer);
        colorTimer = setTimeout(applyChanges, 120);
      });
      accentInput.addEventListener('change', function () {
        customAccentInput = accentInput.value;
        applyChanges();
        box.querySelectorAll('[data-wd-swatch]').forEach(function (sw) { sw.classList.remove('wd-swatch-act'); });
      });
    }
    box.querySelectorAll('[data-wd-swatch]').forEach(function (sw) {
      sw.addEventListener('click', function () {
        customAccentInput = sw.getAttribute('data-wd-swatch') || '';
        if (accentInput && customAccentInput) accentInput.value = customAccentInput;
        box.querySelectorAll('[data-wd-swatch]').forEach(function (b) { b.classList.remove('wd-swatch-act'); });
        sw.classList.add('wd-swatch-act');
        applyChanges();
      });
    });
    box.querySelectorAll('input[type=color]:not(#wdAccentColor)').forEach(function (el) {
      el.addEventListener('change', applyChanges);
      el.addEventListener('input', function () {
        if (colorTimer) clearTimeout(colorTimer);
        colorTimer = setTimeout(applyChanges, 120);
      });
    });
    box.querySelectorAll('[data-wd-icon-id]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!wd || typeof wd.setAppIcon !== 'function') return;
        var nextIcon = btn.getAttribute('data-wd-icon-id');
        await wd.setAppIcon(nextIcon);
        box.querySelectorAll('[data-wd-icon-id]').forEach(function (c) { c.classList.remove('wd-icon-act'); });
        btn.classList.add('wd-icon-act');
      });
    });

    var supBtn = box.querySelector('#wdSupportBtn');
    if (supBtn) {
      supBtn.addEventListener('click', function () {
        var msg = box.querySelector('#wdSupportMsg');
        if (supportUrl && /^https:\/\//i.test(supportUrl) && wd && typeof wd.openExternal === 'function') {
          wd.openExternal(supportUrl);
          if (msg) msg.textContent = 'Открыта страница поддержки! После доната отправь свой Discord ID.';
        } else if (supportUrl && /^https:\/\//i.test(supportUrl)) {
          window.open(supportUrl, '_blank', 'noopener,noreferrer');
        } else {
          if (msg) msg.textContent = 'Переведи от 200 ₽ или 250 ⭐ и отправь свой Discord ID разработчику.';
        }
      });
    }
    var copyIdSup = box.querySelector('#wdCopyMyIdSupport');
    if (copyIdSup) {
      copyIdSup.addEventListener('click', function () {
        var msg = box.querySelector('#wdSupportMsg');
        try { navigator.clipboard.writeText(String(myId)); } catch (e) {}
        if (msg) msg.textContent = 'ID скопирован: ' + myId;
      });
    }

    var plugFile = box.querySelector('#wdPlugFile');
    if (plugFile) {
      plugFile.addEventListener('change', function () {
        var f = plugFile.files && plugFile.files[0];
        if (!f) return;
        var errEl = box.querySelector('#wdPlugErr');
        if (f.size > 256 * 1024) {
          if (errEl) errEl.textContent = 'Файл плагина слишком большой (макс. 256 КБ).';
          plugFile.value = '';
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          var nameEl = box.querySelector('#wdPlugName');
          var codeEl = box.querySelector('#wdPlugCode');
          if (nameEl && !nameEl.value.trim()) nameEl.value = f.name.replace(/\.(js|txt)$/i, '');
          if (codeEl) codeEl.value = String(reader.result || '');
        };
        reader.readAsText(f);
      });
    }
    var editingPluginId = null;
    var plugAddBtn = box.querySelector('#wdPlugAddBtn');
    var plugCancelBtn = box.querySelector('#wdPlugCancelBtn');
    var plugNameEl = box.querySelector('#wdPlugName');
    var plugCodeEl = box.querySelector('#wdPlugCode');
    var resetPlugEditor = function () {
      editingPluginId = null;
      if (plugNameEl) plugNameEl.value = '';
      if (plugCodeEl) plugCodeEl.value = '';
      if (plugAddBtn) plugAddBtn.textContent = 'Добавить';
      if (plugCancelBtn) plugCancelBtn.style.display = 'none';
      var errEl = box.querySelector('#wdPlugErr');
      if (errEl) { errEl.style.color = '#ff8a95'; errEl.textContent = ''; }
    };
    if (plugCancelBtn) plugCancelBtn.addEventListener('click', resetPlugEditor);
    if (plugAddBtn && pm) {
      plugAddBtn.addEventListener('click', function () {
        var errEl = box.querySelector('#wdPlugErr');
        try {
          var pName = (plugNameEl.value || '').trim();
          var pCode = (plugCodeEl.value || '').trim();
          if (editingPluginId && typeof pm.update === 'function') {
            pm.update(editingPluginId, { name: pName, code: pCode });
            editingPluginId = null;
          } else {
            pm.add({ name: pName, code: pCode, enabled: true });
          }
          refreshView();
        } catch (err) {
          if (errEl) {
            errEl.style.color = '#ff8a95';
            errEl.textContent = err && err.message ? err.message : 'Ошибка сохранения';
          }
        }
      });
    }
    box.querySelectorAll('[data-wd-plug-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!pm || !plugNameEl || !plugCodeEl || !plugAddBtn) return;
        var targetId = btn.getAttribute('data-wd-plug-edit');
        var found = (pm.list() || []).filter(function (x) { return x.id === targetId; })[0];
        if (!found) return;
        editingPluginId = found.id;
        plugNameEl.value = found.name || '';
        plugCodeEl.value = found.code || '';
        plugAddBtn.textContent = 'Сохранить';
        if (plugCancelBtn) plugCancelBtn.style.display = '';
        var errEl = box.querySelector('#wdPlugErr');
        if (errEl) {
          errEl.style.color = '#8dd1b0';
          errEl.textContent = 'Редактирование «' + found.name + '» — нажми «Сохранить» или «Отмена».';
        }
        plugCodeEl.focus();
      });
    });
    box.querySelectorAll('[data-wd-plug-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!pm) return;
        pm.toggle(btn.getAttribute('data-wd-plug-toggle'));
        refreshView();
      });
    });
    box.querySelectorAll('[data-wd-plug-del]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!pm) return;
        pm.remove(btn.getAttribute('data-wd-plug-del'));
        refreshView();
      });
    });

    var voiceStratSel = box.querySelector('#wdVoiceStrat');
    if (voiceStratSel && window.WouldDiscord) {
      voiceStratSel.addEventListener('change', async function () {
        if (!voiceStatus || !voiceStatus.active) return;
        var stateEl = box.querySelector('#wdVoiceState');
        if (stateEl) stateEl.textContent = 'Переключаю стратегию...';
        try {
          await window.WouldDiscord.enableVoice(voiceStratSel.value);
          refreshView();
        } catch (err) {
          if (stateEl) {
            stateEl.style.color = '#f08080';
            stateEl.textContent = 'Ошибка: ' + (err && err.message ? err.message : (voiceStatus && voiceStatus.elevateHint) || 'отмена прав доступа');
          }
        }
      });
    }

    var voiceBtn = box.querySelector('#wdVoiceToggleBtn');
    if (voiceBtn && window.WouldDiscord) {
      voiceBtn.addEventListener('click', async function () {
        var stateEl = box.querySelector('#wdVoiceState');
        var stratSel = box.querySelector('#wdVoiceStrat');
        voiceBtn.disabled = true;
        try {
          if (voiceStatus && voiceStatus.active) {
            if (stateEl) stateEl.textContent = 'Выключаю...';
            await window.WouldDiscord.disableVoice();
          } else {
            if (stateEl) stateEl.textContent = 'Запуск ' + ((voiceStatus && voiceStatus.engineName) || 'winws2') + '...';
            await window.WouldDiscord.enableVoice(stratSel ? stratSel.value : undefined);
          }
          refreshView();
        } catch (err) {
          if (stateEl) {
            stateEl.style.color = '#f08080';
            stateEl.textContent = 'Ошибка: ' + (err && err.message ? err.message : (voiceStatus && voiceStatus.elevateHint) || 'отмена прав доступа');
          }
          voiceBtn.disabled = false;
        }
      });
    }
  }

  async function openModal() {
    closeModal();
    closeInlineSettings();
    modalEl = document.createElement('div');
    modalEl.className = 'wd-ms-backdrop';
    modalEl.addEventListener('click', function (e) {
      if (e.target === modalEl) closeModal();
    });
    var box = document.createElement('div');
    box.className = 'wd-ms-modal';
    modalEl.appendChild(box);
    document.body.appendChild(modalEl);
    await renderSettingsBox(box, { inline: false, onRefresh: openModal, onClose: closeModal });
  }

  function findSettingsPanelContainer(settingsRoot) {
    var anchor = settingsRoot.querySelector('[data-nav-anchor-key], [class*="contentColumn_"], [class*="contentRegion_"]');
    if (!anchor) return null;
    var cur = anchor;
    var best = null;
    while (cur && cur !== settingsRoot && cur !== document.body) {
      if (cur.querySelector('[data-settings-sidebar-item], [data-wd-settings-block]')) break;
      var ov = getComputedStyle(cur).overflowY;
      if (ov === 'auto' || ov === 'scroll') {
        best = cur;
        break;
      }
      best = cur;
      cur = cur.parentElement;
    }
    return best || anchor.parentElement;
  }

  async function openInlineSettings(settingsRoot) {
    closeModal();
    var root = settingsRoot || document.querySelector('[role="dialog"]:has([data-settings-sidebar-item]), [class*="standardSidebarView_"]') || document.body;
    var panel = findSettingsPanelContainer(root);
    if (!panel) {
      return openModal();
    }
    closeInlineSettings();
    inlinePanel = panel;
    Array.prototype.slice.call(panel.children).forEach(function (ch) {
      if (!ch.classList.contains('wd-ms-inline-wrap')) ch.classList.add('wd-ms-native-hidden');
    });
    inlineWrap = document.createElement('div');
    inlineWrap.className = 'wd-ms-inline-wrap';
    panel.insertBefore(inlineWrap, panel.firstChild);
    panel.scrollTop = 0;
    document.querySelectorAll('[data-wd-settings-btn]').forEach(function (el) {
      el.classList.add('wd-active');
    });
    await renderSettingsBox(inlineWrap, {
      inline: true,
      onRefresh: function () { openInlineSettings(root); },
      onClose: closeInlineSettings
    });
  }

  var lastOwnerSyncMsg = '';
  /* ---------- Отдельная Панель владельца (только для тебя) ---------- */
  async function openOwnerPanel() {
    closeModal();
    var ps = getPS();
    var wd = window.WouldDiscord || null;
    var myId = ps && typeof ps.getMyId === 'function' ? ps.getMyId() : null;
    var state = wd && typeof wd.getOwnerState === 'function'
      ? await wd.getOwnerState(myId)
      : { configured: false, unlocked: false };

    modalEl = document.createElement('div');
    modalEl.className = 'wd-ms-backdrop';
    modalEl.addEventListener('click', function (e) {
      if (e.target === modalEl) closeModal();
    });

    var box = document.createElement('div');
    box.className = 'wd-ms-modal';

    if (!state.unlocked) {
      var isFirstSetup = !state.configured;
      box.innerHTML =
        '<div class="wd-ms-head">' +
          '<h2 class="wd-ms-title">' + (isFirstSetup ? 'Настройка владельца' : 'Панель владельца') + '</h2>' +
          '<button class="wd-ms-close" title="Закрыть">✕</button>' +
        '</div>' +
        '<div class="wd-ms-sec">' +
          '<h3>' + (isFirstSetup ? 'Привязка к этому ПК и твоему Discord ID' : 'Требуется PIN-код владельца') + '</h3>' +
          '<div style="font-size:12px;color:var(--text-muted,#b8a9ac);margin-bottom:10px">' +
            (isFirstSetup
              ? 'Задай PIN-код (от 4 символов). Доступ сохранится только в твоём AppData (не попадает в сборку для других) и привяжется к ID: ' + escHtml(myId || 'не определён') + '.'
              : 'Введи PIN-код владельца, чтобы открыть управление значками и скрытые настройки.') +
          '</div>' +
          '<div class="wd-ms-row">' +
            '<input id="wdPinInput" type="password" placeholder="PIN-код (мин. 4 символа)" style="flex:1">' +
            '<button id="wdPinSubmit" class="wd-ms-btn wd-ms-btn-pri">' + (isFirstSetup ? 'Привязать и открыть' : 'Войти') + '</button>' +
          '</div>' +
          '<div id="wdPinErr" style="color:#f08080;font-size:12px;margin-top:6px"></div>' +
        '</div>' +
        '<div class="wd-ms-foot">' +
          '<span>Хоткей: Ctrl+Shift+A</span>' +
          '<button id="wdBackBtn" class="wd-ms-btn wd-ms-btn-sec">Назад</button>' +
        '</div>';

      modalEl.appendChild(box);
      document.body.appendChild(modalEl);

      box.querySelector('.wd-ms-close').addEventListener('click', closeModal);
      box.querySelector('#wdBackBtn').addEventListener('click', openModal);
      var submitPin = async function () {
        var pin = box.querySelector('#wdPinInput').value;
        var errEl = box.querySelector('#wdPinErr');
        try {
          if (!wd) throw new Error('Доступно только в десктоп-клиенте');
          if (isFirstSetup) await wd.setupOwner({ pin: pin, discordId: myId });
          else await wd.unlockOwner({ pin: pin, discordId: myId });
          openOwnerPanel();
        } catch (err) {
          errEl.textContent = err && err.message ? err.message : 'Ошибка проверки';
        }
      };
      box.querySelector('#wdPinSubmit').addEventListener('click', submitPin);
      box.querySelector('#wdPinInput').addEventListener('keydown', function (e) {
        if (e.key === 'Enter') submitPin();
      });
      setTimeout(function () { box.querySelector('#wdPinInput').focus(); }, 20);
      return;
    }

    // Разблокированный режим владельца
    var cfg = ps ? ps.getConfig() : { badgeDefs: [], users: {}, showUserId: false };
    var reg = wd && typeof wd.getBadgeRegistry === 'function'
      ? await wd.getBadgeRegistry()
      : { remoteUrl: '', badges: [], userStyles: {} };
    var installMeta = ps && typeof ps.getInstallMeta === 'function' ? ps.getInstallMeta() : null;
    var allBadgeList = ps && typeof ps.getAllBadgeDefs === 'function' ? ps.getAllBadgeDefs() : (reg.badges || cfg.badgeDefs || []);

    var allBadgeOpts = allBadgeList.map(function (b) {
      return '<label class="wd-ms-badge-chk"><input type="checkbox" data-own-badge="' + escHtml(b.id) + '"> ' + escHtml(b.icon) + ' ' + escHtml(b.title) + '</label>';
    }).join('');
    var frameOpts = FRAMES.map(function (f) { return '<option value="' + f.id + '">' + escHtml(f.label) + '</option>'; }).join('');
    var shapeOpts = SHAPES.map(function (s) { return '<option value="' + s.id + '">' + escHtml(s.label) + '</option>'; }).join('');

    // Сводка всех выданных пользователей из реестра + локального конфига
    var BAD_KEYS = { __proto__: 1, constructor: 1, prototype: 1 };
    var userSummaryMap = {};
    Object.keys(cfg.users || {}).forEach(function (uid) {
      if (!BAD_KEYS[uid]) userSummaryMap[uid] = Object.assign({}, cfg.users[uid]);
    });
    Object.keys(reg.userStyles || {}).forEach(function (uid) {
      if (!BAD_KEYS[uid]) userSummaryMap[uid] = Object.assign({}, userSummaryMap[uid] || {}, reg.userStyles[uid]);
    });
    (reg.badges || []).forEach(function (b) {
      (b.users || []).forEach(function (uid) {
        if (!uid || BAD_KEYS[uid]) return;
        userSummaryMap[uid] = userSummaryMap[uid] || { badges: [] };
        userSummaryMap[uid].badges = Array.from(new Set((userSummaryMap[uid].badges || []).concat([b.id])));
      });
    });

    var assignedHtml = Object.keys(userSummaryMap).map(function (uid) {
      var u = userSummaryMap[uid] || {};
      var bNames = (u.badges || []).join(', ') || 'нет';
      return '<div class="wd-ms-item">' +
        '<span><strong>' + escHtml(uid) + '</strong> · значки: ' + escHtml(bNames) + ' · рамка: ' + escHtml(u.frame || 'нет') + '</span>' +
        '<div style="display:flex;gap:6px">' +
          '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-edit-uid="' + escHtml(uid) + '">Изм.</button>' +
          (uid !== '@me' ? '<button type="button" class="wd-ms-del" data-del-uid="' + escHtml(uid) + '">×</button>' : '') +
        '</div>' +
      '</div>';
    }).join('');

    var badgeMgmtHtml = allBadgeList.map(function (b) {
      return '<div class="wd-ms-item">' +
        '<span>' + escHtml(b.icon) + ' <strong>' + escHtml(b.title) + '</strong> (' + escHtml(b.id) + ') — ' + escHtml(b.description || '') + '</span>' +
        '<button type="button" class="wd-ms-del" data-own-del-badge="' + escHtml(b.id) + '" title="Удалить">×</button>' +
      '</div>';
    }).join('');

    // Статистика выданных бейджей по общему реестру badges.json
    var regById = {};
    (reg.badges || []).forEach(function (rb) {
      if (rb && rb.id && !BAD_KEYS[rb.id]) regById[rb.id] = rb;
    });
    var statsSeen = {};
    var uniqueStatUsers = {};
    var totalAssignments = 0;
    var statsBadgeList = [];
    allBadgeList.concat(reg.badges || []).forEach(function (b) {
      if (!b || !b.id || BAD_KEYS[b.id] || statsSeen[b.id]) return;
      statsSeen[b.id] = true;
      var regEntry = regById[b.id];
      var users = (regEntry && Array.isArray(regEntry.users))
        ? Array.from(new Set(regEntry.users.map(function (u) { return String(u || '').trim(); }).filter(function (u) { return u && !BAD_KEYS[u]; })))
        : [];
      users.forEach(function (u) { uniqueStatUsers[u] = true; });
      totalAssignments += users.length;
      statsBadgeList.push({
        id: b.id,
        icon: b.icon || '⭐',
        title: b.title || b.id,
        users: users
      });
    });
    statsBadgeList.sort(function (a, b) { return b.users.length - a.users.length; });
    var uniqueStatCount = Object.keys(uniqueStatUsers).length;
    var badgeStatsRowsHtml = statsBadgeList.map(function (sb) {
      var listText = sb.users.length ? sb.users.join(', ') : 'пока никому не выдан в реестре';
      var copyBtn = sb.users.length
        ? '<button type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm" data-wd-copy-badge-uids="' + escHtml(sb.users.join('\n')) + '" style="padding:2px 8px;font-size:10px">Копир. ID</button>'
        : '';
      return '<details style="background:rgba(255,255,255,.04);border-radius:8px;padding:7px 10px;border:1px solid rgba(255,255,255,.06)">' +
        '<summary style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;list-style:none">' +
          '<span>' + escHtml(sb.icon) + ' <strong>' + escHtml(sb.title) + '</strong> <span style="color:var(--text-muted,#b8a9ac)">(' + escHtml(sb.id) + ')</span></span>' +
          '<span style="display:flex;align-items:center;gap:6px">' +
            copyBtn +
            '<strong style="padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--wd-user-accent,#f23044) 22%,transparent);color:#ffd54a;font-size:11px">' + sb.users.length + ' чел.</strong>' +
          '</span>' +
        '</summary>' +
        '<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.07);font-size:11px;color:var(--text-muted,#b8a9ac);word-break:break-all">' + escHtml(listText) + '</div>' +
      '</details>';
    }).join('');
    var badgeStatsSecHtml =
      '<div class="wd-ms-sec">' +
        '<h3>Статистика бейджей (реестр badges.json)</h3>' +
        '<div class="wd-ms-row" style="font-size:12px;margin:0 0 8px"><span>Уникальных людей в реестре: <strong style="color:#8dd1b0">' + uniqueStatCount + '</strong></span><span>Всего выдач: <strong style="color:#ffd54a">' + totalAssignments + '</strong></span></div>' +
        '<div class="wd-ms-list">' + badgeStatsRowsHtml + '</div>' +
        '<div style="font-size:11px;color:var(--text-muted,#b8a9ac);margin-top:6px">Автоматический локальный «Старожил» (install-meta.json) не отправляется на сервер — здесь показаны пользователи, записанные в общий реестр badges.json.</div>' +
      '</div>';

    box.innerHTML =
      '<div class="wd-ms-head">' +
        '<h2 class="wd-ms-title">Панель владельца</h2>' +
        '<button class="wd-ms-close" title="Закрыть">✕</button>' +
      '</div>' +
      '<div class="wd-ms-sec">' +
        '<h3>Выдача значков и стиля любому человеку (по Discord User ID)</h3>' +
        '<div class="wd-ms-row">' +
          '<input id="wdTargetUid" type="text" placeholder="Discord User ID (например 123456789012345678)" style="flex:1" value="' + escHtml(myId || '@me') + '">' +
          '<button id="wdFillMyId" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Мой ID</button>' +
        '</div>' +
        '<div class="wd-ms-row"><span>Форма</span><select id="wdTargetShape">' + shapeOpts + '</select><span>Рамка</span><select id="wdTargetFrame">' + frameOpts + '</select></div>' +
        '<div class="wd-ms-badges">' + allBadgeOpts + '</div>' +
        '<div class="wd-ms-row" style="justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:10px">' +
          '<button id="wdPublishAllBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Выложить всем на GitHub</button>' +
          '<button id="wdSaveUidBtn" type="button" class="wd-ms-btn wd-ms-btn-pri wd-ms-btn-sm">Выдать и выложить</button>' +
        '</div>' +
        '<div id="wdOwnTopMsg" style="font-size:12px;margin-top:6px;color:' + (lastOwnerSyncMsg.indexOf('Опубликовано') !== -1 ? '#8dd1b0' : (lastOwnerSyncMsg.indexOf('Ошибка') !== -1 || lastOwnerSyncMsg.indexOf('GitHub ') !== -1 ? '#ff8a95' : '#f4c974')) + '">' + escHtml(lastOwnerSyncMsg) + '</div>' +
        '<div class="wd-ms-list">' + assignedHtml + '</div>' +
      '</div>' +
      badgeStatsSecHtml +
      '<div class="wd-ms-sec">' +
        '<h3>Конструктор значков (иконка или URL картинки)</h3>' +
        '<div class="wd-ms-grid">' +
          '<input id="wdOwnIcon" class="wd-ms-input" type="text" placeholder="🔥 или URL">' +
          '<input id="wdOwnTitle" class="wd-ms-input" type="text" placeholder="Название">' +
          '<input id="wdOwnDesc" class="wd-ms-input" type="text" placeholder="Описание">' +
          '<button id="wdOwnAddBadge" type="button" class="wd-ms-btn wd-ms-btn-pri wd-ms-btn-sm">Создать</button>' +
        '</div>' +
        '<div class="wd-ms-list">' + badgeMgmtHtml + '</div>' +
      '</div>' +
      '<div class="wd-ms-sec">' +
        '<h3>Раздача бейджей всем пользователям + Старожил (до 31.01.2027)</h3>' +
        '<div style="font-size:12px;color:var(--text-muted,#b8a9ac);margin-bottom:8px">Статус старожила на этом ПК: <strong style="color:#ff6b7a">' + (installMeta && installMeta.earlyAdopter ? 'АКТИВЕН' : 'истёк') + '</strong> (первый запуск: ' + escHtml((installMeta && installMeta.firstSeenAt || '').slice(0, 10)) + ', дедлайн: 2027-01-31)</div>' +
        '<div class="wd-ms-row">' +
          '<input id="wdRemoteUrlInput" type="text" placeholder="URL удалённого badges.json (GitHub raw / Gist — для всех юзеров)" style="flex:1" value="' + escHtml(reg.remoteUrl || '') + '">' +
          '<button id="wdSaveRemoteBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Сохранить URL</button>' +
        '</div>' +
        '<div class="wd-ms-row">' +
          '<input id="wdSupportUrlInput" type="text" placeholder="Ссылка поддержки (Telegram / Tribute / Boosty — для кнопки 💎)" style="flex:1" value="' + escHtml(reg.supportUrl || '') + '">' +
        '</div>' +
        '<div class="wd-ms-row" style="flex-wrap:wrap">' +
          '<input id="wdGhTokInput" type="password" placeholder="' + (state.ghConfigured ? 'GitHub токен сохранён (введи новый чтобы заменить)' : 'GitHub токен (PAT) для авто-публикации всем в 1 клик') + '" style="flex:1;min-width:220px">' +
          '<button id="wdGhTokSaveBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Сохранить токен</button>' +
          (state.ghConfigured ? '<button id="wdGhTokClearBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Убрать</button>' : '') +
        '</div>' +
        '<div style="font-size:11px;color:var(--text-muted,#b8a9ac);margin:-4px 0 6px">' +
          (state.ghConfigured
            ? 'Авто-публикация: <strong style="color:#8dd1b0">ВКЛ</strong> (токен только в твоём LocalAppData, не попадает в сборку).'
            : 'Без токена изменения сохраняются только на этом ПК.') +
        '</div>' +
        '<div class="wd-ms-row"><span>Показывать ID пользователей в профилях (для копирования)</span><input id="wdShowUidChk" type="checkbox"' + (cfg.showUserId ? ' checked' : '') + '></div>' +
        '<div class="wd-ms-row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap">' +
          '<button id="wdDevToolsBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Открыть DevTools</button>' +
          '<button id="wdExportJsonBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Копировать badges.json</button>' +
          '<button id="wdRefreshRegBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Обновить с сервера</button>' +
          '<button id="wdLockBtn" type="button" class="wd-ms-btn wd-ms-btn-sec wd-ms-btn-sm">Заблокировать</button>' +
        '</div>' +
        '<div id="wdOwnMsg" style="font-size:12px;color:#ff6b7a;margin-top:6px">' + escHtml(lastOwnerSyncMsg) + '</div>' +
      '</div>' +
      '<div class="wd-ms-foot">' +
        '<span>Владелец ID: ' + escHtml(state.ownerId || myId || 'локальный') + '</span>' +
        '<button id="wdBackModBtn" type="button" class="wd-ms-btn wd-ms-btn-sec">Обычные настройки</button>' +
      '</div>';

    modalEl.appendChild(box);
    document.body.appendChild(modalEl);

    async function persistRegistry(nextReg) {
      if (wd && typeof wd.saveBadgeRegistry === 'function') {
        var saved = await wd.saveBadgeRegistry(nextReg);
        lastOwnerSyncMsg = saved && saved._sync && saved._sync.message ? saved._sync.message : 'Сохранено.';
        reg = saved || nextReg;
      }
      if (ps && typeof ps.refreshRegistry === 'function') {
        await ps.refreshRegistry();
      }
    }

    var publishAllBtn = box.querySelector('#wdPublishAllBtn');
    if (publishAllBtn && wd && typeof wd.saveBadgeRegistry === 'function') {
      publishAllBtn.addEventListener('click', async function () {
        publishAllBtn.disabled = true;
        var topMsg = box.querySelector('#wdOwnTopMsg');
        var botMsg = box.querySelector('#wdOwnMsg');
        if (topMsg) { topMsg.style.color = '#f4c974'; topMsg.textContent = 'Публикую badges.json на GitHub...'; }
        if (botMsg) { botMsg.style.color = '#f4c974'; botMsg.textContent = 'Публикую badges.json на GitHub...'; }
        try {
          var nextReg = Object.assign({}, reg, {
            remoteUrl: (reg && reg.remoteUrl) || 'https://raw.githubusercontent.com/Roqovo/Would-Discord/main/src/shared/badges.json'
          });
          await persistRegistry(nextReg);
          openOwnerPanel();
        } catch (err) {
          var em = err && err.message ? err.message : 'Ошибка публикации';
          lastOwnerSyncMsg = em;
          if (topMsg) { topMsg.style.color = '#ff8a95'; topMsg.textContent = em; }
          if (botMsg) { botMsg.style.color = '#ff8a95'; botMsg.textContent = em; }
        } finally {
          publishAllBtn.disabled = false;
        }
      });
    }
    var ghSaveBtn = box.querySelector('#wdGhTokSaveBtn');
    box.querySelectorAll('[data-wd-copy-badge-uids]').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var txt = btn.getAttribute('data-wd-copy-badge-uids') || '';
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(txt);
          }
          var old = btn.textContent;
          btn.textContent = 'Скопировано!';
          setTimeout(function () { btn.textContent = old; }, 1200);
        } catch (e) {}
      });
    });
    if (ghSaveBtn && wd && typeof wd.setOwnerGhToken === 'function') {
      ghSaveBtn.addEventListener('click', async function () {
        var tok = (box.querySelector('#wdGhTokInput').value || '').trim();
        try {
          await wd.setOwnerGhToken(tok);
          lastOwnerSyncMsg = tok ? 'GitHub токен сохранён локально — авто-публикация включена!' : 'GitHub токен удалён.';
          openOwnerPanel();
        } catch (err) {
          box.querySelector('#wdOwnMsg').textContent = err && err.message ? err.message : 'Ошибка сохранения токена';
        }
      });
    }
    var ghClearBtn = box.querySelector('#wdGhTokClearBtn');
    if (ghClearBtn && wd && typeof wd.setOwnerGhToken === 'function') {
      ghClearBtn.addEventListener('click', async function () {
        await wd.setOwnerGhToken('');
        lastOwnerSyncMsg = 'GitHub токен удалён.';
        openOwnerPanel();
      });
    }

    function ensureRegistryBadges() {
      var map = {};
      var list = [];
      (reg.badges || []).concat(allBadgeList).forEach(function (b) {
        if (!b || !b.id || map[b.id]) return;
        map[b.id] = { id: b.id, icon: b.icon, title: b.title, description: b.description || '', users: Array.isArray(b.users) ? b.users.slice() : [] };
        list.push(map[b.id]);
      });
      reg.badges = list;
      reg.userStyles = reg.userStyles || {};
      return reg;
    }

    function loadTargetIntoForm(uid) {
      var u = userSummaryMap[uid] || (uid === myId && userSummaryMap['@me']) || {};
      box.querySelector('#wdTargetUid').value = uid;
      if (u.shape) box.querySelector('#wdTargetShape').value = u.shape;
      if (u.frame) box.querySelector('#wdTargetFrame').value = u.frame;
      box.querySelectorAll('[data-own-badge]').forEach(function (chk) {
        chk.checked = Array.isArray(u.badges) && u.badges.indexOf(chk.getAttribute('data-own-badge')) !== -1;
      });
    }

    loadTargetIntoForm(myId || '@me');

    box.querySelector('.wd-ms-close').addEventListener('click', closeModal);
    box.querySelector('#wdBackModBtn').addEventListener('click', openModal);
    box.querySelector('#wdFillMyId').addEventListener('click', function () {
      loadTargetIntoForm(myId || '@me');
    });

    box.querySelector('#wdSaveUidBtn').addEventListener('click', async function () {
      if (!ps) return;
      var uid = (box.querySelector('#wdTargetUid').value || '').trim();
      if (!uid || /^(?:__proto__|constructor|prototype)$/.test(uid)) return;
      var badges = Array.from(box.querySelectorAll('[data-own-badge]:checked')).map(function (el) {
        return el.getAttribute('data-own-badge');
      });
      var updated = ps.getConfig();
      updated.users = updated.users || {};
      updated.users[uid] = Object.assign({}, updated.users[uid] || {}, {
        badges: badges,
        shape: box.querySelector('#wdTargetShape').value,
        frame: box.querySelector('#wdTargetFrame').value
      });
      ps.setConfig(updated);

      if (uid !== '@me') {
        ensureRegistryBadges();
        reg.badges.forEach(function (b) {
          b.users = (b.users || []).filter(function (x) { return x !== uid; });
          if (badges.indexOf(b.id) !== -1) b.users.push(uid);
        });
        reg.userStyles[uid] = Object.assign({}, reg.userStyles[uid] || {}, {
          shape: box.querySelector('#wdTargetShape').value,
          frame: box.querySelector('#wdTargetFrame').value
        });
        await persistRegistry(reg);
      }
      openOwnerPanel();
    });

    box.querySelectorAll('[data-edit-uid]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        loadTargetIntoForm(btn.getAttribute('data-edit-uid'));
      });
    });

    box.querySelectorAll('[data-del-uid]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!ps) return;
        var uid = btn.getAttribute('data-del-uid');
        if (!uid || BAD_KEYS[uid]) return;
        var updated = ps.getConfig();
        if (updated.users) delete updated.users[uid];
        ps.setConfig(updated);

        ensureRegistryBadges();
        reg.badges.forEach(function (b) {
          b.users = (b.users || []).filter(function (x) { return x !== uid; });
        });
        if (reg.userStyles) delete reg.userStyles[uid];
        await persistRegistry(reg);
        openOwnerPanel();
      });
    });

    box.querySelector('#wdOwnAddBadge').addEventListener('click', async function () {
      if (!ps) return;
      var icon = (box.querySelector('#wdOwnIcon').value || '⭐').trim();
      var title = (box.querySelector('#wdOwnTitle').value || '').trim();
      var desc = (box.querySelector('#wdOwnDesc').value || '').trim();
      if (!title) { box.querySelector('#wdOwnTitle').focus(); return; }
      var id = 'badge_' + Date.now();
      var newDef = { id: id, icon: icon, title: title, description: desc, users: [] };
      var updated = ps.getConfig();
      updated.badgeDefs = updated.badgeDefs || [];
      updated.badgeDefs.push(newDef);
      ps.setConfig(updated);

      ensureRegistryBadges();
      reg.badges.push(newDef);
      await persistRegistry(reg);
      openOwnerPanel();
    });

    box.querySelectorAll('[data-own-del-badge]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!ps) return;
        var delId = btn.getAttribute('data-own-del-badge');
        var updated = ps.getConfig();
        updated.badgeDefs = (updated.badgeDefs || []).filter(function (b) { return b.id !== delId; });
        Object.keys(updated.users || {}).forEach(function (uid) {
          if (Array.isArray(updated.users[uid].badges)) {
            updated.users[uid].badges = updated.users[uid].badges.filter(function (id) { return id !== delId; });
          }
        });
        ps.setConfig(updated);

        ensureRegistryBadges();
        reg.badges = reg.badges.filter(function (b) { return b.id !== delId; });
        await persistRegistry(reg);
        openOwnerPanel();
      });
    });

    box.querySelector('#wdSaveRemoteBtn').addEventListener('click', async function () {
      ensureRegistryBadges();
      reg.remoteUrl = (box.querySelector('#wdRemoteUrlInput').value || '').trim();
      var supInput = box.querySelector('#wdSupportUrlInput');
      if (supInput) reg.supportUrl = (supInput.value || '').trim();
      await persistRegistry(reg);
      box.querySelector('#wdOwnMsg').textContent = 'URL реестра и поддержки сохранены.';
    });

    box.querySelector('#wdRefreshRegBtn').addEventListener('click', async function () {
      if (ps && typeof ps.refreshRegistry === 'function') {
        await ps.refreshRegistry();
        openOwnerPanel();
      }
    });

    box.querySelector('#wdShowUidChk').addEventListener('change', function (e) {
      if (!ps) return;
      var updated = ps.getConfig();
      updated.showUserId = e.target.checked;
      ps.setConfig(updated);
    });

    box.querySelector('#wdDevToolsBtn').addEventListener('click', function () {
      if (wd && typeof wd.openDevTools === 'function') wd.openDevTools();
    });

    box.querySelector('#wdExportJsonBtn').addEventListener('click', function () {
      ensureRegistryBadges();
      var json = JSON.stringify(reg, null, 2);
      try {
        navigator.clipboard.writeText(json);
        box.querySelector('#wdOwnMsg').textContent = 'badges.json скопирован в буфер (также обновлён локальный файл).';
      } catch (e) {
        box.querySelector('#wdOwnMsg').textContent = 'Не удалось скопировать в буфер.';
      }
    });

    box.querySelector('#wdLockBtn').addEventListener('click', async function () {
      if (wd && typeof wd.lockOwner === 'function') await wd.lockOwner();
      openModal();
    });
  }

  function makeSettingsBlock(settingsRoot) {
    var wrap = document.createElement('div');
    wrap.className = 'wd-ms-nav-block';
    wrap.setAttribute('data-wd-settings-block', '1');

    var hdr = document.createElement('div');
    hdr.className = 'wd-ms-nav-hdr';
    hdr.textContent = 'Would Discord';
    wrap.appendChild(hdr);

    var item = document.createElement('div');
    item.className = 'wd-ms-nav-item';
    item.setAttribute('role', 'button');
    item.setAttribute('tabindex', '0');
    item.setAttribute('data-wd-settings-btn', '1');
    item.innerHTML = '<span>⚙ Меню мода</span>';
    var onActivate = function (e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      openInlineSettings(settingsRoot);
    };
    item.addEventListener('click', onActivate);
    item.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') onActivate(e);
    });
    wrap.appendChild(item);
    return wrap;
  }

  function injectIntoSettingsSidebar() {
    // 1. Актуальная модалка настроек Discord 2026 ([data-settings-sidebar-item])
    var firstItem = document.querySelector('[data-settings-sidebar-item]');
    if (firstItem) {
      var dialog = firstItem.closest('[role="dialog"], [class*="layer_"], [class*="standardSidebarView_"]') || document.body;
      if (!dialog.querySelector('[data-wd-settings-block]')) {
        var cur = firstItem.parentElement;
        var sideScroller = null;
        while (cur && cur !== dialog && cur !== document.body) {
          if (cur.querySelector('[data-nav-anchor-key]')) break;
          var ov = getComputedStyle(cur).overflowY;
          if (ov === 'auto' || ov === 'scroll') { sideScroller = cur; break; }
          sideScroller = cur;
          cur = cur.parentElement;
        }
        var targetList = sideScroller || firstItem.parentElement;
        if (targetList) {
          var firstChild = targetList.firstElementChild;
          var afterSearch = (firstChild && firstChild.querySelector('input')) ? firstChild.nextSibling : firstChild;
          targetList.insertBefore(makeSettingsBlock(dialog), afterSearch);
        }
      }
      if (!dialog.dataset.wdNavListener) {
        dialog.dataset.wdNavListener = '1';
        dialog.addEventListener('click', function (e) {
          if (e.target && typeof e.target.closest === 'function' && e.target.closest('[data-settings-sidebar-item]')) {
            closeInlineSettings();
          }
        }, true);
      }
    }

    // 2. Запасной вариант для классического таб-листа настроек
    var sidebars = document.querySelectorAll('[class*="standardSidebarView_"] [role="tablist"], nav[aria-label*="Settings" i] [role="tablist"]');
    sidebars.forEach(function (tablist) {
      if (tablist.querySelector('[data-wd-settings-block]') || tablist.closest('[data-wd-settings-block]')) return;
      var root = tablist.closest('[class*="standardSidebarView_"], [role="dialog"]') || document.body;
      tablist.insertBefore(makeSettingsBlock(root), tablist.firstChild);
    });
  }

  function onKeyDown(e) {
    if (e.ctrlKey && e.shiftKey && (e.key === 'M' || e.key === 'm' || e.code === 'KeyM')) {
      e.preventDefault();
      e.stopPropagation();
      if (modalEl) closeModal();
      else if (inlineWrap) closeInlineSettings();
      else if (document.querySelector('[data-settings-sidebar-item]')) openInlineSettings();
      else openModal();
    } else if (e.ctrlKey && e.shiftKey && (e.key === 'A' || e.key === 'a' || e.code === 'KeyA')) {
      e.preventDefault();
      e.stopPropagation();
      openOwnerPanel();
    } else if (e.key === 'Escape' && modalEl) {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    } else if (e.key === 'Escape' && inlineWrap) {
      e.preventDefault();
      e.stopPropagation();
      closeInlineSettings();
    }
  }

  var injectTimer = null;
  function scheduleInject() {
    if (injectTimer) return;
    injectTimer = setTimeout(function () {
      injectTimer = null;
      injectIntoSettingsSidebar();
    }, 150);
  }

  function start() {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'wd-mod-settings-css';
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
    }
    injectIntoSettingsSidebar();
    observer = new MutationObserver(scheduleInject);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('keydown', onKeyDown, true);
  }

  function stop() {
    clearMlUnsub();
    closeModal();
    closeInlineSettings();
    if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
    if (observer) { observer.disconnect(); observer = null; }
    if (styleEl) { styleEl.remove(); styleEl = null; }
    document.querySelectorAll('[data-wd-settings-block], [data-wd-settings-btn]').forEach(function (el) { el.remove(); });
    window.removeEventListener('keydown', onKeyDown, true);
  }

  window.__wdModSettings = {
    running: true,
    start: start,
    stop: stop,
    open: function () {
      if (document.querySelector('[data-settings-sidebar-item]')) return openInlineSettings();
      return openModal();
    },
    openOwner: openOwnerPanel
  };

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
