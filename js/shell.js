/* ============================================================
   ILua — shell.js
   Shell 终端面板：xterm.js 渲染 + 后台 ConPTY PowerShell（pwsh）。
   - 桌面端：Tauri invoke 启动持久 pwsh（portable-pty，无窗口跳出），
     stdout 以 "shell-output" 事件流式回传（含 ANSI/oh-my-posh 序列），
     xterm.js 负责渲染，按键实时写入 stdin。
   - 浏览器端：无系统进程权限，显示降级提示。
   ============================================================ */
(function () {
  const global = window;
  const isDesktop = () => !!(global.__TAURI__ && global.__TAURI__.core);

  let started = false;
  let term = null;
  let fitAddon = null;
  let resizeObserver = null;
  const unlisten = [];

  function setStatus(text, ok) {
    const el = document.querySelector('#shell-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = ok === false ? 'var(--danger,#ff6b6b)' : ok === true ? 'var(--accent,#7aa5f5)' : '';
  }

  function getCs(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function ensureTerm() {
    if (term) return true;
    if (!(global.Terminal && global.FitAddon)) {
      console.warn('[shell] xterm.js 未加载');
      return false;
    }
    const wrap = document.querySelector('#shell-term');
    if (!wrap) return false;
    try {
      fitAddon = new global.FitAddon();
      term = new global.Terminal({
        fontFamily: getCs('--font-mono', 'monospace'),
        fontSize: 14,
        fontWeight: 500,
        lineHeight: 1.35,
        cursorBlink: true,
        cursorStyle: 'block',
        allowProposedApi: true,
        scrollback: 8000,
        theme: {
          background: getCs('--bg-primary', '#12121c'),
          foreground: getCs('--text-primary', '#e8e9f2'),
          cursor: getCs('--accent', '#7aa5f5'),
          selectionBackground: getCs('--selection', 'rgba(122,165,245,0.22)'),
          black: '#1c1c2a', red: '#f87171', green: '#4ade80', yellow: '#fbbf24',
          blue: '#7aa5f5', magenta: '#bb9af7', cyan: '#7dcfff', white: '#e8e9f2',
          brightBlack: '#6b6f8a', brightRed: '#fca5a5', brightGreen: '#86efac',
          brightYellow: '#fcd34d', brightBlue: '#a5c3ff', brightMagenta: '#d0b8ff',
          brightCyan: '#9adcff', brightWhite: '#ffffff',
        },
      });
      term.open(wrap);
      term.loadAddon(fitAddon);
      term.onData((data) => sendRaw(data));
      term.onResize(({ cols, rows }) => {
        if (isDesktop()) global.__TAURI__.core.invoke('shell_resize', { rows, cols }).catch(() => {});
      });
      // 面板容器尺寸变化时自动重排
      resizeObserver = new ResizeObserver(() => {
        if (term && fitAddon) { try { fitAddon.fit(); } catch (_) {} }
      });
      resizeObserver.observe(wrap);
      // 首次布局（面板此时已可见）
      setTimeout(() => { if (term && fitAddon) { try { fitAddon.fit(); } catch (_) {} } }, 0);
      return true;
    } catch (e) {
      console.warn('[shell] xterm 初始化失败', e);
      term = null;
      return false;
    }
  }

  function pickCwd() {
    const st = global.App && global.App.state;
    if (!st) return null;
    if (st.activePath) {
      try {
        const d = global.FS.dirname(st.activePath);
        if (d && d !== '.') return d;
      } catch (_) {}
    }
    const roots = global.Storage ? global.Storage.getRoots() : [];
    if (roots.length) return roots[0].path;
    return null;
  }

  async function start() {
    if (!isDesktop()) {
      if (ensureTerm()) term.writeln('\x1b[33m[ILua] 当前为浏览器模式，无法接入系统 PowerShell。请使用桌面端（tauri build）体验 Shell 终端。\x1b[0m');
      setStatus('浏览器模式 · 不可用', false);
      return;
    }
    if (!ensureTerm()) {
      setStatus('终端组件未加载', false);
      return;
    }
    const { invoke } = global.__TAURI__.core;
    try {
      setStatus('正在启动 PowerShell…');
      await invoke('shell_start', { cwd: pickCwd() });
      started = true;
      setStatus('PowerShell · 已连接', true);
    } catch (e) {
      started = false;
      setStatus('连接失败', false);
      term.writeln('\x1b[31m[ILua] 启动失败：' + String(e || '未知错误') + '\x1b[0m');
      term.writeln('\x1b[33m[ILua] 提示：请确认已安装 PowerShell 7（pwsh）并加入 PATH。\x1b[0m');
    }
  }

  async function stop() {
    if (!isDesktop() || !started) return;
    try {
      await global.__TAURI__.core.invoke('shell_stop');
    } catch (_) {}
    started = false;
    setStatus('PowerShell · 已停止');
  }

  function sendRaw(data) {
    if (!isDesktop()) return;
    if (!started) {
      start().then(() => {
        if (started) global.__TAURI__.core.invoke('shell_send', { input: data }).catch(() => {});
      });
      return;
    }
    global.__TAURI__.core.invoke('shell_send', { input: data }).catch((e) => {
      term.writeln('\x1b[31m[ILua] 发送失败：' + String(e || '') + '\x1b[0m');
    });
  }

  function onPanelOpen() {
    if (!started) start();
    // 面板变为可见后重排终端
    setTimeout(() => { if (term && fitAddon) { try { fitAddon.fit(); } catch (_) {} } }, 60);
  }

  function clear() {
    if (term) term.clear();
  }

  function initEvents() {
    if (!isDesktop()) return;
    const { event } = global.__TAURI__;
    unlisten.push(event.listen('shell-output', (evt) => {
      const p = evt.payload || {};
      if (term) term.write(p.text || '');
    }).catch(() => {}));
    unlisten.push(event.listen('shell-exit', () => {
      started = false;
      setStatus('PowerShell · 进程已退出', false);
      if (term) term.writeln('\x1b[33m[ILua] 进程已退出，可点击「重启进程」重新连接。\x1b[0m');
    }).catch(() => {}));
  }

  function init() {
    const restartBtn = document.querySelector('#shell-restart');
    if (restartBtn) restartBtn.onclick = () => { stop().then(() => start()); };
    const clearBtn = document.querySelector('#shell-clear');
    if (clearBtn) clearBtn.onclick = clear;
    // xterm 惰性初始化：面板首次打开（可见）时才创建，避免隐藏容器初始化问题
    initEvents();
  }

  global.Shell = { init, start, stop, sendRaw, onPanelOpen, clear, isStarted: () => started };

  document.addEventListener('DOMContentLoaded', init);
})(window);
