/* ============================================================
   ILua — desktop.js
   Tauri desktop bridge: window controls (min/max/close), titlebar
   drag (startDragging), menu bar, global keys, external links.
   In browser (no __TAURI__), this file no-ops; the app shell's
   #titlebar still renders but window-control buttons stay hidden
   via CSS (.tb-controls button:not(#tb-close) { display:none }).
   ============================================================ */
(function () {
  const T = window.__TAURI__;
  if (!T || !T.core) return; // browser mode: nothing to do

  const { invoke } = T.core;
  const getWin = () => T.window.getCurrentWindow();

  document.documentElement.classList.add('tauri');

  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.from(document.querySelectorAll(sel)); }

  // ---- Window controls ----
  function setupWindowControls() {
    const win = getWin();
    const minBtn = $('#tb-min');
    const maxBtn = $('#tb-max');
    const closeBtn = $('#tb-close');
    const drag = $('#tb-drag');
    if (minBtn) minBtn.onclick = () => win.minimize();
    if (maxBtn) maxBtn.onclick = () => win.toggleMaximize();
    if (closeBtn) closeBtn.onclick = () => {
      try { if (window.Storage) Storage.saveNow(); } catch (_) {}
      win.close();
    };
    // Drag the native window by the titlebar drag region (improvement over Iwrite:
    // Iwrite only bound dblclick; we add startDragging for real window move).
    if (drag) {
      drag.addEventListener('mousedown', () => { try { win.startDragging(); } catch (_) {} });
      drag.addEventListener('dblclick', () => win.toggleMaximize());
    }
    // Sync maximize icon
    const syncMax = async () => {
      let m = false;
      try { m = await win.isMaximized(); } catch (_) {}
      if (!maxBtn) return;
      const icMax = maxBtn.querySelector('.ic-max');
      const icRes = maxBtn.querySelector('.ic-restore');
      if (icMax) icMax.style.display = m ? 'none' : '';
      if (icRes) icRes.style.display = m ? '' : 'none';
      maxBtn.title = m ? '还原' : '最大化';
    };
    T.event.listen('tauri://resize', syncMax).catch(() => {});
    T.event.listen('tauri://focus', syncMax).catch(() => {});
    window.addEventListener('resize', () => setTimeout(syncMax, 60));
    syncMax();
  }

  // ---- Global keys ----
  function setupKeys() {
    const win = getWin();
    document.addEventListener('keydown', (e) => {
      // Ctrl+Q quit
      if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'q' || e.key === 'Q')) {
        e.preventDefault();
        try { if (window.Storage) Storage.saveNow(); } catch (_) {}
        win.close();
      }
      // F11 native fullscreen
      if (e.key === 'F11' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        win.setFullscreen(!(_fullscreen)).catch(() => {});
      }
    });
    let _fullscreen = false;
    T.event.listen('tauri://resize', async () => {
      try { _fullscreen = await win.isFullscreen(); } catch (_) {}
    }).catch(() => {});
  }

  // ---- External links open in system browser ----
  function setupExternal() {
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) && (a.target === '_blank' || !a.dataset.internal)) {
        e.preventDefault();
        invoke('open_external', { url: href }).catch(() => {});
      }
    });
    window.open = function (url) {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        invoke('open_external', { url }).catch(() => {});
      }
      return null;
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    setupWindowControls();
    setupKeys();
    setupExternal();
  });
})();
