/* ============================================================
   ILua — app.js
   Core: disk-backed editor, multi-root workspace, file ops,
   run via Fengari, floating panels, keyboard shortcuts.
   Depends on Utils, FS, Storage (classic scripts). Waits for
   'ilua-editor-ready' (CodeMirror module) before init.
   ============================================================ */
(function (global) {
  'use strict';

  const { $, $$, el, debounce, escapeHtml, escapeRegExp, toast,
    promptDialog, confirmDialog, matchesShortcut, basename, dirname, joinPath } = Utils;

  const CM = () => window.CodeMirror;

  const state = {
    editorReady: false,
    view: null,
    editors: new Map(),    // path -> { view }
    trees: new Map(),      // rootPath -> tree node
    activePath: null,
    settings: null,
    luaReady: false,
    dirty: new Set(),
    lastRun: null,    // 最近一次运行统计（供「运行监视」面板）
    runHistory: [],   // 最近 20 次运行记录
    replState: null,  // 持久化 REPL Lua 状态（跨求值保持变量）
    recentlyClosed: [], // 最近关闭的文件路径（用于重新打开）
  };

  /* ===== Theme ===== */
  function applyTheme(theme) {
    if (theme === 'dark') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
  }
  // 固定字体体系：界面 = 更纱黑体（Sarasa Gothic SC），编辑区 = FiraCode Nerd Font Mono Semibold
  const MONO_FONTS = '"FiraCode Nerd Font Mono", "FiraCode Nerd Font", "JetBrains Mono", Consolas, monospace';
  const SANS_FONTS = '"Sarasa Gothic SC", "Sarasa UI SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  // Push editor metrics to CSS variables so the whole app reflects them instantly.
  function applyEditorMetrics() {
    const s = state.settings || {};
    const root = document.documentElement;
    root.style.setProperty('--editor-font-size', (s.fontSize || 18) + 'px');
    root.style.setProperty('--editor-line-height', String(s.lineHeight || 1.6));
    root.style.setProperty('--font-mono', MONO_FONTS);
    root.style.setProperty('--font-sans', SANS_FONTS);
  }

  /* ===== Editor extensions ===== */
  function buildExtensions() {
    const M = CM();
    const s = state.settings;
    state.conf = {
      tabSize: new M.Compartment(),
      lineNumbers: new M.Compartment(),
      activeLine: new M.Compartment(),
      wrap: new M.Compartment(),
      vim: new M.Compartment(),
    };
    const tabChar = s.useTabs ? '\t' : ' '.repeat(s.tabSize);
    return [
      M.history(),
      M.drawSelection(),
      M.dropCursor(),
      M.bracketMatching(),
      M.closeBrackets(),
      M.indentOnInput(),
      M.indentUnit.of(tabChar),
      M.EditorState.tabSize.of(s.tabSize),
      M.highlightSpecialChars(),
      M.highlightSelectionMatches(),
      M.luaLanguage,
      M.syntaxHighlighting(M.luaHighlightStyle),
      M.luaCompletion,
      M.luaHover,
      M.foldGutter({ openText: '▾', closedText: '▸' }),
      state.conf.lineNumbers.of(s.showLineNumbers ? M.lineNumbers() : []),
      state.conf.activeLine.of(s.highlightActiveLine ? M.highlightActiveLine() : []),
      state.conf.wrap.of(s.wordWrap ? M.EditorView.lineWrapping : []),
      state.conf.vim.of(s.vimMode && M.vimExtension ? M.vimExtension : []),
      M.keymap.of([
        ...M.defaultKeymap, ...M.historyKeymap, ...M.searchKeymap,
        ...M.completionKeymap, ...M.foldKeymap, ...M.closeBracketsKeymap, M.indentWithTab,
      ]),
      M.EditorView.theme({
        '&': { height: '100%', backgroundColor: 'var(--bg-primary)' },
        '.cm-content': { fontFamily: 'var(--font-mono)' },
        '.cm-gutters': { backgroundColor: 'var(--bg-primary)' },
      }, { dark: true }),
      M.placeholder('在此编写 Lua 代码...'),
      M.EditorView.updateListener.of(onUpdate),
    ];
  }

  function onUpdate(update) {
    if (update.docChanged) {
      const path = state.activePath;
      if (path) {
        state.dirty.add(path);
        setSaveStatus(false);
        scheduleAutosave(path);
        UI.scheduleOutline();
        scheduleDiagnostics();
      }
    }
    if (update.selectionSet || update.docChanged) updateCursor(update.state);
  }

  function updateCursor(edState) {
    const sel = edState.selection.main;
    const line = edState.doc.lineAt(sel.head);
    const sb = $('#sb-cursor');
    if (sb) sb.textContent = `行 ${line.number}, 列 ${sel.head - line.from + 1}`;
    const sl = $('#sb-lines');
    if (sl) sl.textContent = `${edState.doc.lines} 行`;
  }

  /* ===== Lightweight Lua structural diagnostics ===== */
  function diagnoseLua(text) {
    const lines = text.split('\n');
    const errors = [];
    let openStack = [];
    let bracketDepth = 0;
    for (let i = 0; i < lines.length; i++) {
      let code = lines[i].replace(/--.*$/, '').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/\[(=*)\[[\s\S]*?\]\1\]/g, '""');
      // bracket balance
      for (const ch of code) {
        if (ch === '(') bracketDepth++;
        else if (ch === ')') { bracketDepth--; if (bracketDepth < 0) { errors.push({ line: i + 1, msg: '多余的 )' }); bracketDepth = 0; } }
      }
      // block keyword balance (best-effort)
      const words = code.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
      for (const w of words) {
        if (w === 'function' || w === 'if' || w === 'repeat') {
          openStack.push({ w, line: i + 1 });
        } else if (w === 'for' || w === 'while') {
          // 'for ... do' / 'while ... do' open a single block; the trailing
          // 'do' below is absorbed so it isn't counted twice.
          openStack.push({ w, line: i + 1 });
        } else if (w === 'do') {
          const top = openStack[openStack.length - 1];
          if (top && (top.w === 'for' || top.w === 'while')) continue; // absorbed
          openStack.push({ w, line: i + 1 });
        } else if (w === 'end') {
          const top = openStack.pop();
          if (!top) errors.push({ line: i + 1, msg: '多余的 end' });
        } else if (w === 'until') {
          // until closes a repeat at top of stack
          const top = openStack.pop();
          if (!top || top.w !== 'repeat') errors.push({ line: i + 1, msg: 'until 位置不正确' });
        }
      }
    }
    if (bracketDepth > 0) errors.push({ line: lines.length, msg: `缺少 ${bracketDepth} 个 )` });
    if (openStack.length) errors.push({ line: openStack[0].line, msg: `缺少 end（未闭合的 ${openStack[0].w}）`, count: openStack.length });
    // 语义级：未使用的局部变量（尽力而为，大文件跳过）
    if (global.Semantics && lines.length <= 2000) {
      Semantics.unusedLocals(text).forEach(w => errors.push({ line: w.line, msg: w.msg }));
    }
    return errors;
  }
  function updateDiagnostics() {
    const sb = $('#sb-diag');
    if (!sb) return;
    const view = state.view;
    if (!view) { sb.textContent = '结构正常'; sb.style.color = 'var(--success)'; sb.title = ''; return; }
    const errors = diagnoseLua(view.state.doc.toString());
    if (!errors.length) { sb.textContent = '结构正常'; sb.style.color = 'var(--success)'; sb.title = ''; }
    else { sb.textContent = `${errors.length} 处问题`; sb.style.color = 'var(--warning)'; sb.title = errors.slice(0,8).map(e => `第${e.line}行 ${e.msg}`).join('\n'); }
  }
  // Debounced so heavy re-parsing of large files doesn't run on every keystroke.
  let diagTimer = null;
  function scheduleDiagnostics() {
    clearTimeout(diagTimer);
    diagTimer = setTimeout(updateDiagnostics, 400);
  }

  /* ===== File open / save (disk-backed) ===== */
  async function openFile(path) {
    if (!path) return;
    // already open? just switch
    if (state.editors.has(path)) {
      switchTo(path);
      Storage.openTab(path);
      UI.renderTabs();
      return;
    }
    let content = '';
    try { content = await FS.readFile(path); }
    catch (e) { toast('读取失败：' + e, 'error'); return; }
    const M = CM();
    const host = $('#editor-host');
    const edState = M.EditorState.create({ doc: content, extensions: buildExtensions() });
    const view = new M.EditorView({ state: edState, parent: host });
    view.dom.dataset.path = path;
    view.dom.style.display = 'none';
    state.editors.set(path, { view });
    Storage.openTab(path);
    switchTo(path);
    UI.renderTabs();
    UI.renderBreadcrumb(path);
    UI.renderOutline(view.state);
    setSaveStatus(true);
  }

  // Open a file whose content is already known (e.g. dropped in from the OS),
  // without another disk read. Used by drag-and-drop in any mode.
  function openTransient(path, content) {
    if (!path) return;
    if (state.editors.has(path)) { switchTo(path); Storage.openTab(path); UI.renderTabs(); return; }
    const M = CM();
    const host = $('#editor-host');
    const edState = M.EditorState.create({ doc: content, extensions: buildExtensions() });
    const view = new M.EditorView({ state: edState, parent: host });
    view.dom.dataset.path = path;
    view.dom.style.display = 'none';
    state.editors.set(path, { view });
    Storage.openTab(path);
    switchTo(path);
    UI.renderTabs();
    UI.renderBreadcrumb(path);
    UI.renderOutline(view.state);
    setSaveStatus(!state.dirty.has(path));
  }

  function switchTo(path) {
    const host = $('#editor-host');
    $$('.cm-editor', host).forEach(n => { n.style.display = 'none'; });
    const entry = state.editors.get(path);
    if (entry) {
      entry.view.dom.style.display = '';
      entry.view.focus();
      requestAnimationFrame(() => entry.view.dispatch({}));
      state.view = entry.view;
      state.activePath = path;
      updateCursor(entry.view.state);
      setSaveStatus(!state.dirty.has(path));
      scheduleDiagnostics();
      // Keep the persisted active tab + tab-bar highlight in sync so switching
      // tabs by click doesn't leave a stale highlight.
      Storage.setActiveTab(path);
      UI.renderTabs();
    }
    $('#editor-placeholder').style.display = 'none';
    host.style.display = 'block';
  }

  function closeFile(path, force) {
    if (state.dirty.has(path) && !force) {
      confirmDialog({
        title: '关闭未保存的文件',
        message: `「${basename(path)}」有未保存的修改，是否保存？`, okText: '保存',
      }).then(async ok => {
        // Only close when the user confirms; cancelling keeps the file open
        // so unsaved changes are never silently lost.
        if (!ok) return;
        const saved = await saveFile(path);
        if (saved === false) return; // save failed, keep open
        doClose(path);
      });
      return;
    }
    doClose(path);
  }
  function doClose(path) {
    const entry = state.editors.get(path);
    if (entry) { entry.view.destroy(); state.editors.delete(path); }
    state.dirty.delete(path);
    state.recentlyClosed.push(path);
    if (state.recentlyClosed.length > 20) state.recentlyClosed.shift();
    Storage.closeTab(path);
    const tabs = Storage.getOpenTabs();
    if (state.activePath === path) {
      const next = tabs[tabs.length - 1] || null;
      if (next && state.editors.has(next)) switchTo(next);
      else clearEditor();
    }
    UI.renderTabs();
  }
  function clearEditor() {
    $$('.cm-editor', $('#editor-host')).forEach(n => n.style.display = 'none');
    $('#editor-placeholder').style.display = '';
    $('#editor-host').style.display = 'none';
    state.activePath = null;
    state.view = null;
    UI.renderBreadcrumb(null);
    UI.renderOutline(null);
    const sb = $('#sb-cursor'); if (sb) sb.textContent = '行 1, 列 1';
    const sl = $('#sb-lines'); if (sl) sl.textContent = '0 行';
    const sd = $('#sb-diag'); if (sd) { sd.textContent = '结构正常'; sd.style.color = 'var(--success)'; sd.title = ''; }
    setSaveStatus(true);
  }

  async function saveFile(path) {
    const p = path || state.activePath;
    if (!p) { toast('没有可保存的文件', 'warning'); return false; }
    const entry = state.editors.get(p);
    if (!entry) return false;
    const content = entry.view.state.doc.toString();
    try { await FS.writeFile(p, content); }
    catch (e) { toast('保存失败：' + e, 'error'); return false; }
    state.dirty.delete(p);
    clearAutosave(p);
    setSaveStatus(true);
    UI.renderTabs();
    toast('已保存 ' + basename(p), 'success', 1400);
    return true;
  }

  async function saveAs() {
    const p = state.activePath;
    if (!p) { toast('没有可保存的文件', 'warning'); return; }
    const entry = state.editors.get(p);
    const content = entry ? entry.view.state.doc.toString() : '';
    const chosen = await FS.saveFileAs(basename(p), content);
    if (chosen) {
      toast('已另存为 ' + basename(chosen), 'success');
      // If a new path, open the saved file fresh
      if (chosen !== p && FS.isDesktop()) {
        // open the saved file in a new tab
        await openFile(chosen);
        UI.refreshTreeFor(chosen);
      }
    }
  }

  function setSaveStatus(saved) {
    const chip = $('#save-status');
    if (!chip) return;
    if (saved) {
      chip.textContent = '✓ 已保存'; chip.style.color = 'var(--success)';
    } else {
      chip.textContent = '● 未保存'; chip.style.color = 'var(--warning)';
    }
  }

  /* ===== Autosave =====
     Debounced flush of dirty editors to disk when the "自动保存" setting is on.
     Respects saveFile's real write path so memory/virtual roots work too. */
  const autosavePending = new Set(); // paths scheduled for autosave
  let autosaveTimer = null;
  function scheduleAutosave(path) {
    if (!state.settings || !state.settings.autosave) return;
    autosavePending.add(path);
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(flushAutosave, 1200);
  }
  async function flushAutosave() {
    autosaveTimer = null;
    const batch = Array.from(autosavePending);
    autosavePending.clear();
    for (const p of batch) {
      const entry = state.editors.get(p);
      if (!entry) continue;
      try {
        await FS.writeFile(p, entry.view.state.doc.toString());
        state.dirty.delete(p);
      } catch (e) {
        // keep dirty so the change isn't silently lost
        autosavePending.add(p);
      }
    }
    if (state.dirty.size === 0) setSaveStatus(true);
    UI.renderTabs();
  }
  function clearAutosave(path) {
    autosavePending.delete(path);
    if (autosaveTimer && autosavePending.size === 0) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  }

  /* ===== Open folder / file ===== */
  async function openFolder() {
    try {
      const r = await FS.pickDirectory();
      if (!r) return;
      if (Storage.addRoot(r.path, r.name)) {
        state.trees.set(r.path, r.tree);
        Storage.addRecentRoot(r.path, r.name);
        UI.renderFileTree();
        toast('已打开文件夹 ' + r.name, 'success');
      } else {
        toast('该文件夹已打开', 'info');
      }
    } catch (e) { toast('打开文件夹失败：' + e, 'error'); }
  }

  async function demoWorkspace() {
    const r = FS.seedDemo();
    Storage.addRoot(r.path, r.name);
    Storage.addRecentRoot(r.path, r.name);
    Storage.setExpanded(r.path, true);
    state.trees.set(r.path, r.tree);
    UI.renderFileTree();
    await openFile(joinPath(r.path, 'main.lua'));
    toast('已加载演示项目', 'success');
  }

  async function openFilePicker() {
    try {
      const r = await FS.pickFile();
      if (!r) return;
      // For desktop: ensure the file's folder is a root so the tree shows it.
      if (FS.isDesktop()) {
        const dir = FS.dirname ? FS.dirname(r.path) : Utils.dirname(r.path);
        // add parent as root so tree + siblings visible
        if (dir && !Storage.getRoots().find(x => r.path.startsWith(x.path))) {
          Storage.addRoot(dir, basename(dir));
          await refreshTree(dir);
        }
      }
      await openFile(r.path);
      UI.renderFileTree();
    } catch (e) { toast('打开文件失败：' + e, 'error'); }
  }

  async function refreshTree(rootPath) {
    try {
      const tree = await FS.readTree(rootPath);
      state.trees.set(rootPath, tree);
      UI.renderFileTree();
    } catch (e) { console.warn('refresh tree failed', e); }
  }
  async function refreshTreeFor(path) {
    // find which root owns this path
    const roots = Storage.getRoots();
    const root = roots.find(r => path.startsWith(r.path));
    if (root) await refreshTree(root.path);
  }

  /* ===== New file / folder / rename / delete (real FS) ===== */
  async function newFile(parentDir) {
    const dir = parentDir || pickDefaultDir();
    if (!dir) { toast('请先打开一个文件夹', 'warning'); return; }
    const name = await promptDialog({ title: '新建文件', label: '文件名', value: 'untitled.lua', okText: '创建' });
    if (!name) return;
    const full = joinPath(dir, name);
    try {
      await FS.createFile(full);
      await refreshTreeFor(full);
      await openFile(full);
      toast('已创建 ' + name, 'success');
    } catch (e) { toast('创建失败：' + e, 'error'); }
  }
  async function newFolder(parentDir) {
    const dir = parentDir || pickDefaultDir();
    if (!dir) { toast('请先打开一个文件夹', 'warning'); return; }
    const name = await promptDialog({ title: '新建文件夹', label: '名称', value: '新文件夹', okText: '创建' });
    if (!name) return;
    const full = joinPath(dir, name);
    try {
      await FS.createDir(full);
      Storage.setExpanded(dir, true);
      await refreshTreeFor(full);
      toast('已创建文件夹 ' + name, 'success');
    } catch (e) { toast('创建失败：' + e, 'error'); }
  }
  function pickDefaultDir() {
    const roots = Storage.getRoots();
    if (!roots.length) return null;
    // prefer an expanded root, else first root
    return roots[roots.length - 1].path;
  }
  async function renameNode(path) {
    const name = await promptDialog({ title: '重命名', label: '名称', value: basename(path), okText: '重命名' });
    if (!name) return;
    const full = joinPath(dirname(path), name);
    try {
      await FS.rename(path, full);
      // update editor + tabs if open
      if (state.editors.has(path)) {
        const entry = state.editors.get(path);
        state.editors.delete(path);
        state.editors.set(full, entry);
        entry.view.dom.dataset.path = full;
        if (state.activePath === path) state.activePath = full;
      }
      Storage.retabPath(path, full);
      await refreshTreeFor(full);
      UI.renderTabs();
      UI.renderBreadcrumb(state.activePath);
      toast('已重命名', 'success');
    } catch (e) { toast('重命名失败：' + e, 'error'); }
  }
  async function deleteNode(path) {
    const ok = await confirmDialog({
      title: '删除', message: `确定删除「${basename(path)}」？此操作无法撤销。`, okText: '删除', danger: true,
    });
    if (!ok) return;
    try {
      await FS.delete(path);
      if (state.editors.has(path)) doClose(path, true);
      await refreshTreeFor(path);
      toast('已删除', 'success');
    } catch (e) { toast('删除失败：' + e, 'error'); }
  }
  // Re-open a project from the "最近打开" list (by stored path).
  async function reopenRoot(path, name) {
    if (!path) return;
    // The in-memory demo root is re-created on demand.
    if (path === FS.DEMO_ROOT) { demoWorkspace(); return; }
    try {
      const tree = await FS.readTree(path);
      if (Storage.addRoot(path, name || basename(path))) {
        state.trees.set(path, tree);
        Storage.addRecentRoot(path, name || basename(path));
        Storage.setExpanded(path, true);
        UI.renderFileTree();
        toast('已打开 ' + basename(path), 'success');
      } else {
        toast('该项目已在工作区中', 'info');
        Storage.setExpanded(path, true);
        UI.renderFileTree();
      }
    } catch (e) { toast('无法打开：' + e, 'error'); }
  }

  async function removeRoot(path) {
    const ok = await confirmDialog({
      title: '移除项目', message: `从资源管理器移除「${basename(path)}」？（不会删除磁盘文件）`, okText: '移除',
    });
    if (!ok) return;
    Storage.removeRoot(path);
    state.trees.delete(path);
    // close tabs under this root
    Storage.getOpenTabs().slice().forEach(p => {
      if (p.startsWith(path) && state.editors.has(p)) doClose(p, true);
      else if (p.startsWith(path)) Storage.closeTab(p);
    });
    UI.renderFileTree();
    UI.renderTabs();
    toast('已移除项目', 'success');
  }

  /* ===== Run via Fengari ===== */
  function ensureLua() {
    if (state.luaReady) return true;
    if (global.fengari) {
      try {
        const f = global.fengari;
        state.lua = f.lua || {};
        state.lauxlib = f.lauxlib;
        state.lualib = f.lualib;
        if (!state.lua.to_luastring && f.to_luastring) state.lua.to_luastring = f.to_luastring;
        if (!state.lua.to_jsstring && f.to_jsstring) state.lua.to_jsstring = f.to_jsstring;
        state.luaReady = !!(state.lauxlib && state.lualib && state.lua.to_luastring && state.lua.to_jsstring);
        return state.luaReady;
      } catch (e) { console.error('Fengari init failed', e); return false; }
    }
    return false;
  }
  function runCurrent() {
    UI.togglePanel('console', true);
    const p = state.activePath;
    if (!p) { UI.consoleLog('请先打开一个文件', 'err'); return; }
    const entry = state.editors.get(p);
    const code = entry ? entry.view.state.doc.toString() : '';
    runLua(code, basename(p));
  }
  // Run only the selected text (or whole file if no selection) via Fengari.
  function runSelection() {
    const view = state.view;
    if (!view) { toast('请先打开一个文件', 'warning'); return; }
    const sel = view.state.selection.main;
    if (sel.empty) { runCurrent(); return; }
    const code = view.state.doc.sliceString(sel.from, sel.to);
    UI.togglePanel('console', true);
    runLua(code, '选中片段');
  }
  function runLua(code, name) {
    if (!ensureLua()) {
      UI.consoleLog('Lua 运行时（Fengari）未加载。运行功能需要联网首次加载运行时。', 'err');
      return;
    }
    UI.consoleLog(`▶ 运行 ${name || 'chunk'}`, 'sys');
    const t0 = performance.now();
    let L = null, ok = false, err = null, stats = null;
    try {
      L = state.lauxlib.luaL_newstate();
      if (!L) { UI.consoleLog('无法创建 Lua 状态', 'err'); return; }
      state.lualib.luaL_openlibs(L);
      installPrint(L);
      const r = state.lauxlib.luaL_loadstring(L, state.lua.to_luastring(code));
      if (r !== state.lua.LUA_OK) err = state.lua.to_jsstring(state.lua.lua_tostring(L, -1));
      else {
        const pr = state.lua.lua_pcall(L, 0, state.lua.LUA_MULTRET, 0);
        if (pr !== state.lua.LUA_OK) err = state.lua.to_jsstring(state.lua.lua_tostring(L, -1));
        else { ok = true; stats = collectStats(L, code); }
      }
    } catch (e) { err = String(e && e.message || e); }
    if (err) UI.consoleLog(err, 'err');
    else if (ok) UI.consoleLog('✓ 运行结束', 'sys');
    if (L) { try { state.lua.lua_close(L); } catch (_) {} }
    updateErrorCount();
    finishRun(name, ok, err, t0, code, stats);
  }
  // 记录一次运行：更新最近运行 + 历史，通知运行监视面板
  function finishRun(name, ok, err, t0, code, stats) {
    const mem = (typeof performance !== 'undefined' && performance.memory)
      ? (performance.memory.usedJSHeapSize / 1048576) : null;
    const run = Object.assign({}, stats || {}, {
      name: name || 'chunk',
      ok,
      err,
      durationMs: performance.now() - t0,
      srcLines: (code || '').split('\n').length,
      jsHeap: mem,
      ts: Date.now(),
    });
    state.lastRun = run;
    state.runHistory.unshift({ name: run.name, ok, durationMs: run.durationMs, ts: run.ts });
    if (state.runHistory.length > 20) state.runHistory.length = 20;
    if (global.UI && UI.renderRuntime) UI.renderRuntime(run);
  }
  // 运行结束后在同一 Lua 状态上采集 chunk / VM / 模块统计（lua_close 之前）。
  // 注：fengari 未实现 lua_gc 与 lua_dump，故用 string.dump 重新编译来估算字节码。
  function collectStats(L, code) {
    const lua = state.lua, laux = state.lauxlib;
    // 使用 string.dump 的长字符串语法避免注入风险
    const script = [
      'local info = {}',
      'local f = load(...)',
      'if not f then return info end',
      'local ok, s = pcall(string.dump, f, true)',
      'if ok then',
      '  info.chunk = #s',
      '  info.instructions = math.floor((#s - 20) / 4)',
      'end',
      'local n = 0',
      'for _ in pairs(_G) do n = n + 1 end',
      'info.globals = n',
      'local mods = {}',
      'for k, v in pairs(package.loaded) do',
      '  if type(v) ~= "boolean" and type(k) == "string" then mods[#mods + 1] = k end',
      'end',
      'info.mods = mods',
      'return info',
    ].join('\n');
    const out = { version: 'Lua 5.3' };
    try {
      const r = laux.luaL_loadstring(L, lua.to_luastring(script));
      if (r !== lua.LUA_OK) return out;
      // 将源码作为参数传入 load(...)
      lua.lua_pushstring(L, lua.to_luastring(code || ''));
      const pr = lua.lua_pcall(L, 1, 1, 0);
      if (pr !== lua.LUA_OK) return out;
      out.chunkBytes = readNum(L, 'chunk');
      out.instructions = readNum(L, 'instructions');
      out.globals = readNum(L, 'globals');
      out.mods = readStringArray(L, 'mods');
      lua.lua_pop(L, 1); // 结果表
    } catch (e) { /* 统计失败不打断运行 */ }
    return out;
  }
  function readNum(L, key) {
    const lua = state.lua;
    lua.lua_getfield(L, -1, lua.to_luastring(key));
    const v = lua.lua_tonumber(L, -1);
    lua.lua_pop(L, 1);
    return v;
  }
  function readStringArray(L, key) {
    const lua = state.lua;
    const out = [];
    lua.lua_getfield(L, -1, lua.to_luastring(key));
    if (lua.lua_istable(L, -1)) {
      const n = lua.lua_rawlen(L, -1);
      for (let i = 1; i <= n; i++) {
        lua.lua_rawgeti(L, -1, i);
        if (lua.lua_isstring(L, -1)) out.push(lua.to_jsstring(lua.lua_tostring(L, -1)));
        lua.lua_pop(L, 1);
      }
    }
    lua.lua_pop(L, 1);
    return out;
  }
  function installPrint(L) {
    const lua = state.lua;
    const printFn = function (L) {
      const n = lua.lua_gettop(L); const parts = [];
      for (let i = 1; i <= n; i++) {
        if (lua.lua_isstring(L, i)) parts.push(lua.to_jsstring(lua.lua_tostring(L, i)));
        else if (lua.lua_isnumber(L, i)) parts.push(String(lua.lua_tonumber(L, i)));
        else if (lua.lua_isboolean(L, i)) parts.push(lua.lua_toboolean(L, i) ? 'true' : 'false');
        else if (lua.lua_isnil(L, i)) parts.push('nil');
        else parts.push(lua.to_jsstring(state.lauxlib.luaL_tolstring(L, i, null)) || '[' + state.lauxlib.luaL_typename(L, i) + ']');
      }
      UI.consoleLog(parts.join('\t'), 'out'); return 0;
    };
    lua.lua_pushjsfunction(L, printFn);
    lua.lua_setglobal(L, lua.to_luastring('print'));
    const ioWrite = function (L) {
      const s = lua.to_jsstring(state.lauxlib.luaL_checkstring(L, 1));
      UI.consoleLog(s, 'out'); return 0;
    };
    lua.lua_getglobal(L, lua.to_luastring('io'));
    if (lua.lua_istable(L, -1)) {
      lua.lua_pushjsfunction(L, ioWrite);
      lua.lua_setfield(L, -2, lua.to_luastring('write'));
    }
    lua.lua_pop(L, 1);
  }
  /* ===== Persistent REPL State ===== */
  function getOrCreateReplState() {
    if (!ensureLua()) { UI.consoleLog('Lua 运行时未加载', 'err'); return null; }
    if (state.replState) return state.replState;
    const L = state.lauxlib.luaL_newstate();
    state.lualib.luaL_openlibs(L);
    installPrint(L);
    state.replState = L;
    return L;
  }
  function resetReplState() {
    if (state.replState) {
      try { state.lua.lua_close(state.replState); } catch (_) {}
      state.replState = null;
    }
    UI.consoleLog('✓ REPL 状态已重置（所有变量已清除）', 'sys');
  }
  function evalConsoleLine(expr) {
    if (!expr.trim()) return;
    UI.consoleLog('> ' + expr, 'info');
    const L = getOrCreateReplState();
    if (!L) return;
    // 先尝试作为表达式求值，失败则作为语句执行
    runLuaOnState(L, 'local __ok, __v = pcall(function() return (' + expr + ') end); if __ok then return __v else return load("' + expr.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '")() end', expr);
  }
  function runLuaOnState(L, code, name) {
    const lua = state.lua, laux = state.lauxlib;
    const t0 = performance.now();
    let ok = false, err = null, stats = null;
    try {
      const r = laux.luaL_loadstring(L, lua.to_luastring(code));
      if (r !== lua.LUA_OK) { err = lua.to_jsstring(lua.lua_tostring(L, -1)); }
      else {
        const pr = lua.lua_pcall(L, 0, lua.LUA_MULTRET, 0);
        if (pr !== lua.LUA_OK) { err = lua.to_jsstring(lua.lua_tostring(L, -1)); }
        else {
          ok = true;
          const n = lua.lua_gettop(L);
          if (n > 0) {
            const parts = [];
            for (let i = 1; i <= n; i++) parts.push(valueToString(L, i));
            UI.consoleLog(parts.join('\t'), 'out');
          }
          stats = collectStats(L, code);
        }
      }
    } catch (e) { err = String(e && e.message || e); }
    finishRun('控制台', ok, err, t0, code, stats);
  }
  function runLuaSilent(code) {
    if (!ensureLua()) { UI.consoleLog('Lua 运行时未加载', 'err'); return; }
    const t0 = performance.now();
    let ok = false, err = null, stats = null;
    const L = state.lauxlib.luaL_newstate();
    state.lualib.luaL_openlibs(L);
    installPrint(L);
    try {
      const r = state.lauxlib.luaL_loadstring(L, state.lua.to_luastring(code));
      if (r !== state.lua.LUA_OK) { err = state.lua.to_jsstring(state.lua.lua_tostring(L, -1)); }
      else {
        const pr = state.lua.lua_pcall(L, 0, state.lua.LUA_MULTRET, 0);
        if (pr !== state.lua.LUA_OK) { err = state.lua.to_jsstring(state.lua.lua_tostring(L, -1)); }
        else {
          ok = true;
          const n = state.lua.lua_gettop(L);
          if (n > 0) {
            const parts = [];
            for (let i = 1; i <= n; i++) parts.push(valueToString(L, i));
            UI.consoleLog(parts.join('\t'), 'out');
          }
          stats = collectStats(L, code);
        }
      }
    } catch (e) { err = String(e && e.message || e); }
    state.lua.lua_close(L);
    finishRun('控制台', ok, err, t0, code, stats);
  }
  function valueToString(L, i) {
    const lua = state.lua;
    if (lua.lua_isnil(L, i)) return 'nil';
    if (lua.lua_isboolean(L, i)) return lua.lua_toboolean(L, i) ? 'true' : 'false';
    if (lua.lua_isstring(L, i)) return lua.to_jsstring(lua.lua_tostring(L, i));
    if (lua.lua_isnumber(L, i)) return String(lua.lua_tonumber(L, i));
    return lua.to_jsstring(state.lauxlib.luaL_tolstring(L, i, null)) || lua.to_jsstring(state.lauxlib.luaL_typename(L, i));
  }
  function updateErrorCount() {
    const sb = $('#sb-errors');
    if (sb) {
      const n = UI.getErrorCount();
      sb.textContent = `${n} 错误`;
      sb.style.color = n > 0 ? 'var(--danger)' : '';
    }
  }

  /* ===== Format / Comment ===== */
  function formatCurrent() {
    const view = state.view;
    if (!view) return;
    const text = view.state.doc.toString();
    const indent = state.settings.useTabs ? '\t' : ' '.repeat(state.settings.tabSize);
    const formatted = formatLua(text, indent);
    if (formatted === text) { toast('代码已整洁', 'info', 1200); return; }
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted } });
    toast('已格式化', 'success', 1200);
  }
  function formatLua(src, indent) {
    const lines = src.split('\n');
    const out = [];
    let depth = 0;
    // Strip comments + string literals so keywords/brackets inside them don't
    // skew the indentation calculation.
    const strip = s => s.replace(/--.*$/, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\t/g, indent);
      const trimmed = line.trim();
      const code = strip(trimmed);
      const isElse = /^\s*(else|elseif)\b/.test(trimmed);
      const isClose = /^\s*(end|until)\b/.test(trimmed);
      const isBracketClose = /^\s*[\)\}\]]/.test(trimmed);
      // Dedent before emitting closers (end/until/else/elseif/]) so they sit
      // at the parent level rather than inside the block they close.
      if (isClose || isElse || isBracketClose) depth = Math.max(0, depth - 1);
      out.push(indent.repeat(depth) + trimmed);
      const opens = (code.match(/[\(\{\[]/g) || []).length;
      const closes = (code.match(/[\)\}\]]/g) || []).length;
      let d = opens - closes;
      if (isElse) d += 1; // else/elseif reopen a block at the parent level
      else if (/\b(then|do|repeat|function)\b/.test(code) && !/\bend\b/.test(code)) d += 1;
      depth = Math.max(0, depth + d);
    }
    return out.join('\n');
  }
  function toggleComment() {
    const view = state.view;
    if (!view) return;
    const doc = view.state.doc;
    const ranges = view.state.selection.ranges;
    const changes = [];
    let allCommented = true;
    for (const r of ranges) {
      const startLine = doc.lineAt(r.from).number;
      const endLine = doc.lineAt(r.to).number;
      for (let n = startLine; n <= endLine; n++) {
        const line = doc.line(n);
        if (line.text.trim() && !line.text.trim().startsWith('--')) { allCommented = false; break; }
      }
      if (!allCommented) break;
    }
    for (const r of ranges) {
      const startLine = doc.lineAt(r.from).number;
      const endLine = doc.lineAt(r.to).number;
      for (let n = startLine; n <= endLine; n++) {
        const line = doc.line(n);
        if (!line.text.trim()) continue;
        if (allCommented) {
          const m = line.text.match(/^(\s*)--\s?/);
          if (m) changes.push({ from: line.from, to: line.from + m[0].length, insert: m[1] });
        } else changes.push({ from: line.from, insert: '-- ' });
      }
    }
    if (changes.length) view.dispatch({ changes });
  }

  /* ===== Line editing commands ===== */
  async function goToLine() {
    if (!state.view) { toast('请先打开一个文件', 'warning'); return; }
    const total = state.view.state.doc.lines;
    const v = await promptDialog({ title: '跳转到行', label: `行号（1–${total}）`, value: '1', okText: '跳转' });
    if (v == null) return;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 1) { toast('请输入有效行号', 'warning'); return; }
    UI.gotoLine(n);
  }
  function deleteLine() {
    const view = state.view;
    if (!view) return;
    const doc = view.state.doc;
    const line = doc.lineAt(view.state.selection.main.head);
    let from = line.from, to = line.to;
    if (to < doc.length) to += 1;      // also remove the trailing newline
    else if (from > 0) from -= 1;      // last line: remove the preceding newline
    view.dispatch({ changes: { from, to, insert: '' } });
    view.focus();
  }
  function duplicateLine() {
    const view = state.view;
    if (!view) return;
    const doc = view.state.doc;
    const line = doc.lineAt(view.state.selection.main.head);
    const text = doc.sliceString(line.from, line.to);
    const hasNl = line.to < doc.length;
    const pos = hasNl ? line.to + 1 : line.to;      // after the line's newline
    const insert = hasNl ? text + '\n' : '\n' + text;
    view.dispatch({ changes: { from: pos, insert } });
    view.focus();
  }
  function moveLine(dir) {
    const view = state.view;
    if (!view) return;
    const doc = view.state.doc;
    const line = doc.lineAt(view.state.selection.main.head);
    const targetNo = line.number + dir;
    if (targetNo < 1 || targetNo > doc.lines) return;
    const other = doc.line(targetNo);
    const a = doc.sliceString(line.from, line.to);
    const b = doc.sliceString(other.from, other.to);
    // Swap the two lines' text; the cursor follows the moved line.
    view.dispatch({ changes: [
      { from: other.from, to: other.to, insert: a },
      { from: line.from, to: line.to, insert: b },
    ] });
    const moved = doc.line(targetNo);
    view.dispatch({ selection: { anchor: moved.from } });
    view.focus();
  }

  /* ===== Search across workspace ===== */
  async function searchAll(query) {
    const results = [];
    if (!query) return results;
    const lower = query.toLowerCase();
    const files = [];
    for (const [, tree] of state.trees) walkTreeFiles(tree).forEach(f => files.push(f.path));
    for (const p of files) {
      let content = '';
      const entry = state.editors.get(p);
      if (entry) content = entry.view.state.doc.toString();
      else { try { content = await FS.readFile(p); } catch (_) { continue; } }
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        if (line.toLowerCase().includes(lower)) {
          results.push({ path: p, name: basename(p), line: idx + 1, text: line });
        }
      });
    }
    return results;
  }
  function walkTreeFiles(node) {
    const out = [];
    if (node.type === 'file') out.push(node);
    else if (node.children) node.children.forEach(c => out.push(...walkTreeFiles(c)));
    return out;
  }

  /* ===== Snippets ===== */
  function insertSnippet(code) {
    const view = state.view;
    if (!view) { toast('请先打开一个文件', 'warning'); return; }
    const sel = view.state.selection.main;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: code }, selection: { anchor: sel.from + code.length } });
    view.focus();
    toast('已插入片段', 'success', 1200);
  }

  /* ===== Settings ===== */
  function openSettings() { UI.openSettings(); }
  function applySettings() {
    state.settings = Storage.getSettings();
    applyTheme(state.settings.theme);
    applyEditorMetrics();
    const sb = $('#sb-indent');
    if (sb) sb.textContent = state.settings.useTabs ? '制表符' : `空格: ${state.settings.tabSize}`;
    const M = CM();
    state.editors.forEach((entry, path) => {
      const v = entry.view; const s = state.settings;
      v.dispatch({
        effects: [
          state.conf.lineNumbers.reconfigure(s.showLineNumbers ? M.lineNumbers() : []),
          state.conf.activeLine.reconfigure(s.highlightActiveLine ? M.highlightActiveLine() : []),
          state.conf.wrap.reconfigure(s.wordWrap ? M.EditorView.lineWrapping : []),
          state.conf.vim.reconfigure(s.vimMode && M.vimExtension ? M.vimExtension : []),
        ],
      });
    });
  }

  /* ===== Panel / sidebar switching ===== */
  function toggleExplorer() {
    const node = $('#sidebar-primary');
    node.classList.toggle('collapsed');
  }
  function activateActivity(id) {
    if (id === 'explorer') {
      $('#sidebar-primary').classList.remove('collapsed');
      setActiveActivity('explorer', true);
    } else if (id === 'search') {
      UI.toggleSearch(true);
    } else if (id === 'outline' || id === 'console' || id === 'shell' || id === 'snippets' || id === 'docs' || id === 'codemap' || id === 'git' || id === 'patterntest' || id === 'codestats') {
      // togglePanel already syncs the activity-bar highlight.
      UI.togglePanel(id, true);
    } else if (id === 'palette') {
      palette.open();
    } else if (id === 'settings') {
      openSettings();
    }
  }
  function setActiveActivity(id, active) {
    // set (not toggle) the active state so callers control the final value.
    const btn = $('#act-' + id);
    if (btn) btn.classList.toggle('active', active);
  }

  /* ===== Editor enhancements ===== */
  async function saveAll() {
    let saved = 0;
    for (const [path] of state.dirty) {
      const ok = await saveFile(path);
      if (ok !== false) saved++;
    }
    toast(`已保存 ${saved} 个文件`, 'success', 1400);
  }
  function closeAllTabs() {
    const tabs = Storage.getOpenTabs().slice();
    tabs.forEach(p => doClose(p));
    clearEditor();
  }
  function closeOtherTabs() {
    if (!state.activePath) return;
    const keep = state.activePath;
    const tabs = Storage.getOpenTabs().filter(p => p !== keep);
    tabs.forEach(p => doClose(p));
  }
  function reopenClosed() {
    if (!state.recentlyClosed.length) { toast('没有已关闭的文件', 'info'); return; }
    const last = state.recentlyClosed.pop();
    openFile(last);
  }

  /* ===== Code Statistics ===== */
  function calculateCodeStats(text) {
    const lines = text.split('\n');
    const totalLines = lines.length;
    let blankLines = 0, commentLines = 0, codeLines = 0;
    let funcCount = 0, localFuncCount = 0;
    let totalLen = 0, maxLen = 0;
    let complexity = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      const len = line.length;
      totalLen += len;
      if (len > maxLen) maxLen = len;
      if (!trimmed) { blankLines++; continue; }
      if (trimmed.startsWith('--')) { commentLines++; continue; }
      codeLines++;
      const code = trimmed.replace(/--.*$/, '').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");
      if (/^\s*(?:local\s+)?function\b/.test(code)) {
        funcCount++;
        if (/^\s*local\s+function\b/.test(code)) localFuncCount++;
      }
      // 复杂度：if/elseif/for/while/repeat
      const ctrlWords = code.match(/\b(if|elseif|for|while|repeat)\b/g);
      if (ctrlWords) complexity += ctrlWords.length;
    }
    return {
      totalLines, blankLines, commentLines, codeLines,
      funcCount, localFuncCount,
      avgLineLength: totalLines ? (totalLen / totalLines).toFixed(1) : 0,
      maxLineLength: maxLen,
      complexity,
    };
  }
  function renderCodeStats() {
    const body = $('#codestats-body');
    if (!body) return;
    body.innerHTML = '';
    const view = state.view;
    if (!view) {
      body.appendChild(el('div', { class: 'cm-empty', text: '打开 .lua 文件后，此处显示代码统计数据' }));
      return;
    }
    const text = view.state.doc.toString();
    const s = calculateCodeStats(text);
    const fname = basename(state.activePath || '未知文件');
    // 总览卡片
    body.appendChild(el('div', { class: 'cs-summary' }, [
      el('div', { class: 'cs-summary-name', title: fname, text: fname }),
      el('div', { class: 'cs-summary-meta' }, [
        el('span', { html: `<b>${s.totalLines}</b> 行` }),
        el('span', { html: `<b>${s.codeLines}</b> 代码` }),
        el('span', { html: `<b>${s.commentLines}</b> 注释` }),
        el('span', { html: `<b>${s.blankLines}</b> 空行` }),
      ]),
    ]));
    // 统计卡片网格
    const grid = el('div', { class: 'runtime-grid cs-grid' });
    grid.appendChild(el('div', { class: 'cs-card' }, [
      el('div', { class: 'cs-card-title', text: '代码行' }),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '总行数' }), el('span', { class: 'cs-row-v', text: String(s.totalLines) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '代码行' }), el('span', { class: 'cs-row-v', text: String(s.codeLines) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '注释行' }), el('span', { class: 'cs-row-v', text: String(s.commentLines) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '空行' }), el('span', { class: 'cs-row-v', text: String(s.blankLines) })]),
    ]));
    grid.appendChild(el('div', { class: 'cs-card' }, [
      el('div', { class: 'cs-card-title', text: '函数' }),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '总函数数' }), el('span', { class: 'cs-row-v', text: String(s.funcCount) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: 'local 函数' }), el('span', { class: 'cs-row-v', text: String(s.localFuncCount) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '全局函数' }), el('span', { class: 'cs-row-v', text: String(s.funcCount - s.localFuncCount) })]),
    ]));
    grid.appendChild(el('div', { class: 'cs-card' }, [
      el('div', { class: 'cs-card-title', text: '复杂度' }),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '圈复杂度' }), el('span', { class: 'cs-row-v', text: String(s.complexity) })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '平均行长' }), el('span', { class: 'cs-row-v', text: s.avgLineLength + ' 字符' })]),
      el('div', { class: 'cs-row' }, [el('span', { class: 'cs-row-k', text: '最长行' }), el('span', { class: 'cs-row-v', text: s.maxLineLength + ' 字符' })]),
    ]));
    body.appendChild(grid);
    // 代码质量指标（进度条）
    const commentRate = s.codeLines > 0 ? parseFloat(((s.commentLines / s.codeLines) * 100).toFixed(1)) : 0;
    const codeDensity = s.totalLines > 0 ? parseFloat(((s.codeLines / s.totalLines) * 100).toFixed(1)) : 0;
    const commentCls = commentRate >= 20 ? 'ok' : commentRate >= 10 ? 'warn' : 'bad';
    const commentColor = commentRate >= 20 ? 'var(--success)' : commentRate >= 10 ? 'var(--warning)' : 'var(--danger)';
    body.appendChild(el('div', { class: 'cs-quality' }, [
      el('div', { class: 'cs-quality-title', text: '代码质量指标' }),
      el('div', { class: 'cs-quality-row' }, [
        el('div', { class: 'cs-quality-head' }, [
          el('span', { class: 'cs-quality-label', text: '注释率' }),
          el('span', { class: 'cs-quality-value', style: `color:${commentColor}`, text: commentRate + '%' }),
        ]),
        el('div', { class: 'cs-quality-bar' }, [el('div', { class: 'cs-quality-fill ' + commentCls, style: `width:${Math.min(commentRate, 100)}%` })]),
      ]),
      el('div', { class: 'cs-quality-row' }, [
        el('div', { class: 'cs-quality-head' }, [
          el('span', { class: 'cs-quality-label', text: '代码密度' }),
          el('span', { class: 'cs-quality-value', style: 'color:var(--accent)', text: codeDensity + '%' }),
        ]),
        el('div', { class: 'cs-quality-bar' }, [el('div', { class: 'cs-quality-fill accent', style: `width:${Math.min(codeDensity, 100)}%` })]),
      ]),
    ]));
  }

  /* ===== Command registry ===== */
  function commands() {
    return [
      { id: 'file.openFolder', label: '打开文件夹', category: '文件', icon: icon('folderPlus'), kbd: 'Ctrl+O', run: openFolder },
      { id: 'file.openFile', label: '打开文件', category: '文件', icon: icon('fileNew'), run: openFilePicker },
      { id: 'file.demo', label: '加载演示项目', category: '文件', icon: icon('demo'), run: demoWorkspace },
      { id: 'file.new', label: '新建文件', category: '文件', icon: icon('fileNew'), kbd: 'Ctrl+N', run: () => newFile() },
      { id: 'file.newFolder', label: '新建文件夹', category: '文件', icon: icon('folderPlus'), run: () => newFolder() },
      { id: 'file.save', label: '保存文件', category: '文件', icon: icon('save'), kbd: 'Ctrl+S', run: () => saveFile() },
      { id: 'file.saveAll', label: '保存所有文件', category: '文件', icon: icon('saveAs'), kbd: 'Ctrl+Shift+Alt+S', run: saveAll },
      { id: 'file.saveAs', label: '另存为', category: '文件', icon: icon('saveAs'), kbd: 'Ctrl+Shift+S', run: saveAs },
      { id: 'file.close', label: '关闭当前标签', category: '文件', icon: icon('close'), kbd: 'Ctrl+W', run: () => state.activePath && closeFile(state.activePath) },
      { id: 'file.closeAll', label: '关闭所有标签', category: '文件', icon: icon('closeAll'), run: closeAllTabs },
      { id: 'file.closeOthers', label: '关闭其他标签', category: '文件', icon: icon('close'), run: closeOtherTabs },
      { id: 'file.reopenClosed', label: '重新打开已关闭的文件', category: '文件', icon: icon('reset'), kbd: 'Ctrl+Shift+T', run: reopenClosed },
      { id: 'run.run', label: '运行当前文件', category: '运行', icon: icon('play'), kbd: 'F5', run: runCurrent },
      { id: 'run.selection', label: '运行选中片段', category: '运行', icon: icon('command'), kbd: 'Ctrl+Enter', run: runSelection },
      { id: 'run.clear', label: '清空控制台', category: '运行', icon: icon('trash'), run: () => UI.clearConsole() },
      { id: 'run.resetRepl', label: '重置 REPL 状态', category: '运行', icon: icon('reset'), run: () => resetReplState() },
      { id: 'edit.format', label: '格式化代码', category: '编辑', icon: icon('format'), kbd: 'Ctrl+Shift+I', run: formatCurrent },
      { id: 'edit.comment', label: '注释 / 取消注释', category: '编辑', icon: icon('comment'), kbd: 'Ctrl+/', run: toggleComment },
      { id: 'edit.gotoLine', label: '跳转到行', category: '编辑', icon: icon('gotoLine'), kbd: 'Ctrl+G', run: goToLine },
      { id: 'edit.deleteLine', label: '删除当前行', category: '编辑', icon: icon('deleteLine'), kbd: 'Ctrl+Shift+K', run: deleteLine },
      { id: 'edit.duplicateLine', label: '复制当前行', category: '编辑', icon: icon('duplicate'), kbd: 'Ctrl+Shift+D', run: duplicateLine },
      { id: 'edit.moveLineUp', label: '上移当前行', category: '编辑', icon: icon('moveUp'), kbd: 'Shift+Alt+↑', run: () => moveLine(-1) },
      { id: 'edit.moveLineDown', label: '下移当前行', category: '编辑', icon: icon('moveDown'), kbd: 'Shift+Alt+↓', run: () => moveLine(1) },
      { id: 'edit.gotoDefinition', label: '跳转到定义', category: '编辑', icon: icon('definition'), kbd: 'F12', run: () => global.Semantics && Semantics.gotoDefinition() },
      { id: 'edit.findReferences', label: '查找引用', category: '编辑', icon: icon('references'), kbd: 'Shift+F12', run: () => global.Semantics && Semantics.findReferences() },
      { id: 'view.explorer', label: '资源管理器', category: '视图', icon: icon('folder'), kbd: 'Alt+E', run: () => activateActivity('explorer') },
      { id: 'view.search', label: '搜索', category: '视图', icon: icon('search'), kbd: 'Ctrl+Shift+F', run: () => activateActivity('search') },
      { id: 'view.outline', label: '大纲面板', category: '视图', icon: icon('activity'), run: () => activateActivity('outline') },
      { id: 'view.console', label: '控制台面板', category: '视图', icon: icon('command'), kbd: 'Alt+R', run: () => activateActivity('console') },
      { id: 'view.snippets', label: '代码片段面板', category: '视图', icon: icon('snippets'), run: () => activateActivity('snippets') },
      { id: 'view.docs', label: 'Lua 文档面板', category: '视图', icon: icon('book'), run: () => activateActivity('docs') },
      { id: 'view.codemap', label: '运行监视面板', category: '视图', icon: icon('activity'), run: () => activateActivity('codemap') },
      { id: 'view.shell', label: 'Shell 终端面板', category: '视图', icon: icon('terminal'), run: () => activateActivity('shell') },
      { id: 'view.git', label: 'Git 版本控制面板', category: '视图', icon: icon('gitBranch'), kbd: 'Alt+G', run: () => activateActivity('git') },
      { id: 'view.patterntest', label: 'Lua 模式测试面板', category: '视图', icon: icon('pattern'), run: () => activateActivity('patterntest') },
      { id: 'view.codestats', label: '代码统计面板', category: '视图', icon: icon('stats'), run: () => activateActivity('codestats') },
      { id: 'view.toggleExplorer', label: '切换资源管理器', category: '视图', icon: icon('eye'), run: toggleExplorer },
      { id: 'view.floatExplorer', label: '资源管理器浮窗切换', category: '视图', icon: icon('eye'), run: () => UI.toggleExplorerFloat() },
      { id: 'view.palette', label: '命令面板', category: '视图', icon: icon('palette'), kbd: 'Ctrl+K', run: () => palette.open() },
      { id: 'settings', label: '设置', category: '首选项', icon: icon('settings'), kbd: 'Alt+S', run: openSettings },
      { id: 'help.shortcuts', label: '快捷键大全', category: '帮助', icon: icon('keyboard'), kbd: 'F1', run: () => UI.showShortcuts() },
      { id: 'help.about', label: '关于 ILua', category: '帮助', icon: icon('info'), run: () => UI.showAbout() },
    ];
  }
  let palette = null;

  /* ===== Keyboard shortcuts ===== */
  function onKeydown(e) {
    const tag = e.target && e.target.tagName;
    const inEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
    if (matchesShortcut(e, 'Ctrl+K')) { e.preventDefault(); palette.open(); return; }
    if (matchesShortcut(e, 'Ctrl+Shift+F')) { e.preventDefault(); activateActivity('search'); return; }
    if (matchesShortcut(e, 'F1')) { e.preventDefault(); UI.showShortcuts(); return; }
    if (matchesShortcut(e, 'Alt+S')) { e.preventDefault(); openSettings(); return; }
    if (matchesShortcut(e, 'Alt+E')) { e.preventDefault(); activateActivity('explorer'); return; }
    if (matchesShortcut(e, 'Alt+R')) { e.preventDefault(); activateActivity('console'); return; }
    if (matchesShortcut(e, 'Alt+G')) { e.preventDefault(); activateActivity('git'); return; }
    if (matchesShortcut(e, 'Ctrl+O') && !inEditable) { e.preventDefault(); openFolder(); return; }
    if (!inEditable || (state.view && state.view.hasFocus)) {
      if (matchesShortcut(e, 'Ctrl+S')) { e.preventDefault(); saveFile(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+S')) { e.preventDefault(); saveAs(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+Alt+S')) { e.preventDefault(); saveAll(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+T')) { e.preventDefault(); reopenClosed(); return; }
      if (matchesShortcut(e, 'F5')) { e.preventDefault(); runCurrent(); return; }
      if (matchesShortcut(e, 'Ctrl+Enter')) { e.preventDefault(); runSelection(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+I')) { e.preventDefault(); formatCurrent(); return; }
      if (matchesShortcut(e, 'Ctrl+/')) { e.preventDefault(); toggleComment(); return; }
      if (matchesShortcut(e, 'Ctrl+N')) { e.preventDefault(); newFile(); return; }
      if (matchesShortcut(e, 'Ctrl+W')) { e.preventDefault(); if (state.activePath) closeFile(state.activePath); return; }
      if (matchesShortcut(e, 'Ctrl+G')) { e.preventDefault(); goToLine(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+K')) { e.preventDefault(); deleteLine(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+D')) { e.preventDefault(); duplicateLine(); return; }
      if (matchesShortcut(e, 'Shift+Alt+ArrowUp')) { e.preventDefault(); moveLine(-1); return; }
      if (matchesShortcut(e, 'Shift+Alt+ArrowDown')) { e.preventDefault(); moveLine(1); return; }
      if (matchesShortcut(e, 'F12')) { e.preventDefault(); if (global.Semantics) Semantics.gotoDefinition(); return; }
      if (matchesShortcut(e, 'Shift+F12')) { e.preventDefault(); if (global.Semantics) Semantics.findReferences(); return; }
      if (matchesShortcut(e, 'Ctrl+Shift+P')) { e.preventDefault(); palette.open('>'); return; }
    }
  }

  /* ===== Menubar ===== */
  function buildMenus() {
    return [
      { label: '文件', items: [
        { label: '打开文件夹', kbd: 'Ctrl+O', run: openFolder },
        { label: '打开文件', run: openFilePicker },
        null,
        { label: '新建文件', kbd: 'Ctrl+N', run: () => newFile() },
        { label: '新建文件夹', run: () => newFolder() },
        null,
        { label: '保存', kbd: 'Ctrl+S', run: () => saveFile() },
        { label: '另存为', kbd: 'Ctrl+Shift+S', run: saveAs },
        { label: '关闭标签', kbd: 'Ctrl+W', run: () => state.activePath && closeFile(state.activePath) },
      ]},
      { label: '编辑', items: [
        { label: '格式化代码', kbd: 'Ctrl+Shift+I', run: formatCurrent },
        { label: '注释 / 取消注释', kbd: 'Ctrl+/', run: toggleComment },
        null,
        { label: '跳转到行', kbd: 'Ctrl+G', run: goToLine },
        { label: '删除当前行', kbd: 'Ctrl+Shift+K', run: deleteLine },
        { label: '复制当前行', kbd: 'Ctrl+Shift+D', run: duplicateLine },
        { label: '上移当前行', kbd: 'Shift+Alt+↑', run: () => moveLine(-1) },
         { label: '下移当前行', kbd: 'Shift+Alt+↓', run: () => moveLine(1) },
         null,
         { label: '跳转到定义', kbd: 'F12', run: () => global.Semantics && Semantics.gotoDefinition() },
         { label: '查找引用', kbd: 'Shift+F12', run: () => global.Semantics && Semantics.findReferences() },
       ]},
      { label: '运行', items: [
        { label: '运行当前文件', kbd: 'F5', run: runCurrent },
        { label: '运行选中片段', kbd: 'Ctrl+Enter', run: runSelection },
        { label: '清空控制台', run: () => UI.clearConsole() },
      ]},
      { label: '视图', items: [
        { label: '资源管理器', kbd: 'Alt+E', run: () => activateActivity('explorer') },
        { label: '搜索', kbd: 'Ctrl+Shift+F', run: () => activateActivity('search') },
        { label: '大纲', run: () => activateActivity('outline') },
        { label: '控制台', kbd: 'Alt+R', run: () => activateActivity('console') },
        { label: '代码片段', run: () => activateActivity('snippets') },
        { label: 'Lua 文档', run: () => activateActivity('docs') },
        { label: '运行监视', run: () => activateActivity('codemap') },
        { label: 'Git 版本控制', kbd: 'Alt+G', run: () => activateActivity('git') },
        { label: 'Lua 模式测试', run: () => activateActivity('patterntest') },
        null,
        { label: '命令面板', kbd: 'Ctrl+K', run: () => palette.open() },
      ]},
      { label: '帮助', items: [
        { label: '快捷键大全', kbd: 'F1', run: () => UI.showShortcuts() },
        { label: '关于 ILua', run: () => UI.showAbout() },
      ]},
    ];
  }

  /* ===== Init ===== */
  async function init() {
    await Storage.load();
    state.settings = Storage.getSettings();
    applyTheme(state.settings.theme);
    applyEditorMetrics();

    // wire buttons
    $('#btn-open-folder').onclick = openFolder;
    $('#btn-new-file').onclick = () => newFile();
    $('#btn-collapse-primary').onclick = toggleExplorer;
    $('#btn-run').onclick = runCurrent;
    $('#btn-format').onclick = formatCurrent;
    $('#placeholder-open-folder').onclick = openFolder;
    $('#placeholder-open-file').onclick = openFilePicker;
    $('#placeholder-demo').onclick = demoWorkspace;
    $('#placeholder-command').onclick = () => palette.open();
    $('#sb-shortcuts').onclick = () => UI.showShortcuts();
    $('#search-close').onclick = () => UI.toggleSearch(false);

    // activity bar
    ['explorer', 'search', 'outline', 'console', 'shell', 'snippets', 'docs', 'codemap', 'git', 'patterntest', 'codestats', 'palette', 'settings'].forEach(id => {
      const b = $('#act-' + id);
      if (b) b.onclick = () => activateActivity(id);
    });

    Utils.initMenubar(buildMenus());
    palette = Utils.initPalette(commands);

    // 托盘菜单「打开命令面板」事件
    if (global.__TAURI__ && global.__TAURI__.event) {
      global.__TAURI__.event.listen('open-palette', () => { activateActivity('palette'); }).catch(() => {});
    }

    // floating panels (inspector)
    UI.initFloatingPanels();

    // git panel
    if (global.Git) global.Git.init();

    // console input (Lua REPL with command history)
    const consoleHistory = [];
    let consoleHistIdx = -1;
    const consoleInput = $('#console-input');
    consoleInput.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const v = e.target.value;
        if (v.trim()) {
          consoleHistory.push(v);
          consoleHistIdx = consoleHistory.length;
          evalConsoleLine(v);
        }
        e.target.value = '';
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (consoleHistory.length) {
          consoleHistIdx = Math.max(0, consoleHistIdx - 1);
          e.target.value = consoleHistory[consoleHistIdx];
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (consoleHistIdx < consoleHistory.length - 1) {
          consoleHistIdx++;
          e.target.value = consoleHistory[consoleHistIdx];
        } else {
          consoleHistIdx = consoleHistory.length;
          e.target.value = '';
        }
      }
    });
    // panel header buttons (close / clear / refresh)
    document.addEventListener('click', e => {
      const cp = e.target.closest('[data-close-panel]');
      if (cp) UI.togglePanel(cp.dataset.closePanel, false);
      const cc = e.target.closest('[data-clear-console]');
      if (cc) UI.clearConsole();
      const rp = e.target.closest('[data-refresh]');
      if (rp) {
        if (rp.dataset.refresh === 'outline') UI.renderOutline(state.view ? state.view.state : null);
        if (rp.dataset.refresh === 'codemap') UI.renderRuntime(state.lastRun);
        if (rp.dataset.refresh === 'codestats') renderCodeStats();
      }
    });

    // file search filter
    $('#file-search').addEventListener('input', debounce(() => UI.renderFileTree(), 120));

    // global keys
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', () => Utils.hideContextMenu());
    document.addEventListener('contextmenu', e => {
      const row = e.target.closest('[data-node-path]');
      if (row) { e.preventDefault(); UI.showTreeContextMenu(e.clientX, e.clientY, row.dataset.nodePath); }
      const rootHead = e.target.closest('[data-root-path]');
      if (rootHead) { e.preventDefault(); UI.showRootContextMenu(e.clientX, e.clientY, rootHead.dataset.rootPath); }
    });

    initDragDrop();

    // beforeunload flush
    window.addEventListener('beforeunload', () => {
      // Save settings/workspace state; flush any pending autosaved documents.
      if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
      if (autosavePending.size) flushAutosave();
      Storage.saveNow();
    });

    // render UI
    UI.initSnippets();
    UI.initDocs();
    UI.initSearch(searchAll);
    initPatternTester();
    UI.renderFileTree();
    UI.renderTabs();

    // restore previously opened roots' trees (desktop: re-read from disk; browser-fs: re-pick needed)
    const roots = Storage.getRoots();
    for (const r of roots) {
      try {
        const tree = await FS.readTree(r.path);
        state.trees.set(r.path, tree);
      } catch (e) {
        // The in-memory demo root isn't persisted; re-seed it on reload so
        // the demo project stays available after restarting the app.
        if (r.path === FS.DEMO_ROOT) {
          const demo = FS.seedDemo();
          state.trees.set(demo.path, demo.tree);
        } else {
          console.warn('restore root failed', r.path, e);
        }
      }
    }
    UI.renderFileTree();

    // restore tabs
    const tabs = Storage.getOpenTabs();
    const active = Storage.getActiveTab();
    for (const t of tabs) {
      try { await openFile(t); } catch (e) { console.warn('restore tab failed', t, e); }
    }
    if (active && state.editors.has(active)) switchTo(active);
    else if (tabs.length && state.editors.has(tabs[tabs.length - 1])) switchTo(tabs[tabs.length - 1]);
    else clearEditor();

    const sbIndent = $('#sb-indent'); if (sbIndent) sbIndent.textContent = state.settings.useTabs ? '制表符' : `空格: ${state.settings.tabSize}`;

    toast('ILua 已就绪 — 按 F1 查看快捷键', 'success', 2000);
  }

  function initDragDrop() {
    const overlay = $('#drop-overlay');
    let dragCounter = 0;
    window.addEventListener('dragenter', e => { e.preventDefault(); dragCounter++; overlay.classList.add('show'); });
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('dragleave', () => { dragCounter--; if (dragCounter <= 0) { dragCounter = 0; overlay.classList.remove('show'); } });
    window.addEventListener('drop', async e => {
      e.preventDefault(); dragCounter = 0; overlay.classList.remove('show');
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      for (const f of Array.from(e.dataTransfer.files)) {
        try {
          const text = await f.text();
          // Desktop exposes a real path; browser uses a stable pseudo path so
          // the transient tab can still be saved/edited in-memory.
          const path = FS.isDesktop() && f.path ? f.path : joinPath('_drop', f.name);
          openTransient(path, text);
        } catch (err) { toast('读取文件失败：' + f.name, 'error'); }
      }
    });
  }

  /* ===== Pattern Tester ===== */
  function initPatternTester() {
    const funcGroup = $('#pt-func-group');
    const patternInput = $('#pt-pattern');
    const inputEl = $('#pt-input');
    const resultEl = $('#pt-result');
    const refsEl = $('#pt-refs');
    let currentFunc = 'find';

    // 函数按钮组切换
    if (funcGroup) {
      funcGroup.addEventListener('click', e => {
        const btn = e.target.closest('.pt-func-btn');
        if (!btn) return;
        funcGroup.querySelectorAll('.pt-func-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentFunc = btn.dataset.func;
        update();
      });
    }

    // Render common pattern references
    const refs = [
      ['%d', '数字'], ['%a', '字母'], ['%w', '字母数字'],
      ['%s', '空白'], ['%p', '标点'], ['%l', '小写'],
      ['%u', '大写'], ['%x', '十六进制'], ['%z', '空字符'],
      ['.', '任意字符'], ['%+', '一个或多个'], ['%*', '零个或多个'],
      ['%?', '零个或一个'], ['%^', '行首'], ['%$', '行尾'],
      ['()', '捕获组'], ['[ab]', '字符集'], ['[^ab]', '取反集'],
    ];
    if (refsEl) {
      refsEl.innerHTML = refs.map(([p, d]) =>
        `<span class="pt-ref-chip"><code>${p}</code><span>${d}</span></span>`
      ).join('');
    }

    // 实用示例：点击后自动填入模式与测试字符串
    const examples = [
      { label: '提取邮箱用户名', pat: '([%w_.]+)@', input: '联系 john_doe@example.com 或 mary@test.cn' },
      { label: '匹配所有整数', pat: '%d+', input: '数量: 12 个, 价格 99 元, 库存 3' },
      { label: 'HTML 标签名', pat: '<([%w]+)>', input: '<div><span>text</span></div>' },
      { label: 'IPv4 地址', pat: '%d+%.%d+%.%d+%.%d+', input: '服务器 192.168.1.10 已上线' },
      { label: '驼峰转下划线', pat: '(%l)(%u)', input: 'helloWorld LuaTest isNice' },
      { label: '11 位手机号', pat: '1%d%d%d%d%d%d%d%d%d%d', input: '联系 13812345678 或 13998765432' },
    ];
    const examplesEl = $('#pt-examples');
    if (examplesEl) {
      examplesEl.innerHTML = '';
      examples.forEach(ex => {
        const chip = el('button', { type: 'button', class: 'pt-example-chip', title: ex.pat }, [
          el('span', { class: 'pt-example-label', text: ex.label }),
          el('code', { text: ex.pat }),
        ]);
        chip.addEventListener('click', () => {
          patternInput.value = ex.pat;
          inputEl.value = ex.input;
          update();
        });
        examplesEl.appendChild(chip);
      });
    }

    const update = debounce(() => {
      const func = currentFunc;
      const pattern = patternInput.value;
      const input = inputEl.value;
      if (!pattern || !input) { resultEl.className = 'pt-result-card empty'; resultEl.textContent = '在上方输入 Lua 模式与测试字符串，结果会实时显示在这里'; return; }
      resultEl.className = 'pt-result-card';
      try {
        if (!ensureLua()) {
          resultEl.innerHTML = '<div class="pt-result-line"><span class="pt-err">Lua 运行时未加载，无法测试模式</span></div>';
          return;
        }
        // 通过 Fengari Lua 运行时执行 Lua 模式匹配（保证与真实 Lua 行为一致）
        const L = state.lauxlib.luaL_newstate();
        state.lualib.luaL_openlibs(L);
        // 构造 Lua 测试脚本
        const patLit = pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const inputLit = input.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        let script = '';
        let parseScript = '';
        if (func === 'find') {
          script = [
            'local s = "' + inputLit + '"',
            'local pat = "' + patLit + '"',
            'local results = {}',
            'local pos = 1',
            'while pos <= #s do',
            '  local i, j, c1, c2, c3, c4 = string.find(s, pat, pos)',
            '  if not i then break end',
            '  local caps = {}',
            '  if c1 ~= nil then caps[#caps+1] = tostring(c1) end',
            '  if c2 ~= nil then caps[#caps+1] = tostring(c2) end',
            '  if c3 ~= nil then caps[#caps+1] = tostring(c3) end',
            '  if c4 ~= nil then caps[#caps+1] = tostring(c4) end',
            '  results[#results+1] = {pos=i, end_=j, caps=caps}',
            '  pos = j + 1',
            '  if #results > 50 then break end',
            'end',
            'return #results',
          ].join('\n');
          parseScript = 'return results';
        } else if (func === 'match') {
          script = [
            'local s = "' + inputLit + '"',
            'local pat = "' + patLit + '"',
            'local results = {}',
            'local pos = 1',
            'while pos <= #s do',
            '  local i, j, c1, c2, c3, c4 = string.find(s, pat, pos)',
            '  if not i then break end',
            '  local matched = s:sub(i, j)',
            '  local caps = {}',
            '  if c1 ~= nil then caps[#caps+1] = tostring(c1) end',
            '  if c2 ~= nil then caps[#caps+1] = tostring(c2) end',
            '  if c3 ~= nil then caps[#caps+1] = tostring(c3) end',
            '  if c4 ~= nil then caps[#caps+1] = tostring(c4) end',
            '  results[#results+1] = {matched=matched, pos=i, caps=caps}',
            '  pos = j + 1',
            '  if #results > 50 then break end',
            'end',
            'return #results',
          ].join('\n');
          parseScript = 'return results';
        } else if (func === 'gmatch') {
          script = [
            'local s = "' + inputLit + '"',
            'local pat = "' + patLit + '"',
            'local results = {}',
            'for m in string.gmatch(s, pat) do',
            '  results[#results+1] = tostring(m)',
            '  if #results > 50 then break end',
            'end',
            'return #results',
          ].join('\n');
          parseScript = 'return results';
        } else if (func === 'gsub') {
          script = [
            'local s = "' + inputLit + '"',
            'local pat = "' + patLit + '"',
            'local r, n = string.gsub(s, pat, "***")',
            '_gsub_result = r',
            '_gsub_count = n',
            'return n',
          ].join('\n');
          parseScript = 'return _gsub_result, _gsub_count';
        }
        const lua = state.lua, laux = state.lauxlib;
        const r = laux.luaL_loadstring(L, lua.to_luastring(script));
        if (r !== lua.LUA_OK) {
          const err = lua.to_jsstring(lua.lua_tostring(L, -1));
          resultEl.innerHTML = `<div class="pt-result-line"><span class="pt-err">模式错误: ${escapeHtml(err)}</span></div>`;
          lua.lua_close(L); return;
        }
        const pr = lua.lua_pcall(L, 0, 1, 0);
        if (pr !== lua.LUA_OK) {
          const err = lua.to_jsstring(lua.lua_tostring(L, -1));
          resultEl.innerHTML = `<div class="pt-result-line"><span class="pt-err">执行错误: ${escapeHtml(err)}</span></div>`;
          lua.lua_close(L); return;
        }
        // 读取结果表
        const r2 = laux.luaL_loadstring(L, lua.to_luastring(parseScript));
        if (r2 !== lua.LUA_OK) { lua.lua_close(L); return; }
        const pr2 = lua.lua_pcall(L, 0, 1, 0);
        if (pr2 !== lua.LUA_OK) { lua.lua_close(L); return; }
        // 渲染结果
        if (func === 'gsub') {
          const result = lua.lua_isstring(L, -2) ? lua.to_jsstring(lua.lua_tostring(L, -2)) : '';
          const count = lua.lua_tonumber(L, -1);
          resultEl.innerHTML =
            `<div class="pt-result-line"><span class="pt-ml">替换次数</span><span class="pt-mv" style="color:var(--accent);">${count}</span></div>` +
            `<div class="pt-result-line"><span class="pt-ml">结果</span><span class="pt-mv">${escapeHtml(result)}</span></div>`;
        } else if (func === 'gmatch') {
          lua.lua_pop(L, 1);
          const r3 = laux.luaL_loadstring(L, lua.to_luastring(parseScript));
          if (r3 === lua.LUA_OK && lua.lua_pcall(L, 0, 1, 0) === lua.LUA_OK && lua.lua_istable(L, -1)) {
            const n = lua.lua_rawlen(L, -1);
            const matches = [];
            for (let i = 1; i <= n; i++) {
              lua.lua_rawgeti(L, -1, i);
              if (lua.lua_isstring(L, -1)) matches.push(lua.to_jsstring(lua.lua_tostring(L, -1)));
              lua.lua_pop(L, 1);
            }
            if (!matches.length) { resultEl.innerHTML = '<div class="pt-result-line"><span class="pt-ml">无匹配</span></div>'; }
            else {
              resultEl.innerHTML = `<div class="pt-result-line"><span class="pt-ml">找到 ${matches.length} 个匹配</span></div>` +
                matches.map(m => `<div class="pt-result-line"><span class="pt-mv">"${escapeHtml(m)}"</span></div>`).join('');
            }
          }
        } else {
          // find / match: 读取结果表
          lua.lua_pop(L, 1);
          const r3 = laux.luaL_loadstring(L, lua.to_luastring(parseScript));
          if (r3 === lua.LUA_OK && lua.lua_pcall(L, 0, 1, 0) === lua.LUA_OK && lua.lua_istable(L, -1)) {
            const n = lua.lua_rawlen(L, -1);
            const items = [];
            for (let i = 1; i <= n; i++) {
              lua.lua_rawgeti(L, -1, i);
              if (lua.lua_istable(L, -1)) {
                const item = {};
                lua.lua_getfield(L, -1, lua.to_luastring('pos'));
                if (lua.lua_isnumber(L, -1)) item.pos = lua.lua_tonumber(L, -1);
                lua.lua_pop(L, 1);
                lua.lua_getfield(L, -1, lua.to_luastring('end_'));
                if (lua.lua_isnumber(L, -1)) item.end_ = lua.lua_tonumber(L, -1);
                lua.lua_pop(L, 1);
                if (func === 'match') {
                  lua.lua_getfield(L, -1, lua.to_luastring('matched'));
                  if (lua.lua_isstring(L, -1)) item.matched = lua.to_jsstring(lua.lua_tostring(L, -1));
                  lua.lua_pop(L, 1);
                }
                lua.lua_getfield(L, -1, lua.to_luastring('caps'));
                item.caps = [];
                if (lua.lua_istable(L, -1)) {
                  const cn = lua.lua_rawlen(L, -1);
                  for (let j = 1; j <= cn; j++) {
                    lua.lua_rawgeti(L, -1, j);
                    if (lua.lua_isstring(L, -1)) item.caps.push(lua.to_jsstring(lua.lua_tostring(L, -1)));
                    lua.lua_pop(L, 1);
                  }
                }
                lua.lua_pop(L, 1);
                items.push(item);
              }
              lua.lua_pop(L, 1);
            }
            if (!items.length) { resultEl.innerHTML = '<div class="pt-result-line"><span class="pt-ml">无匹配</span></div>'; }
            else if (func === 'find') {
              resultEl.innerHTML = items.map((r, i) => {
                let line = `<div class="pt-result-line"><span class="pt-ml">匹配 ${i+1}</span><span class="pt-mv">起始=${r.pos}, 结束=${r.end_}</span>`;
                if (r.caps && r.caps.length) line += `<span class="pt-mcap">捕获=[${r.caps.map(c => '"' + escapeHtml(c) + '"').join(', ')}]</span>`;
                return line + '</div>';
              }).join('');
            } else {
              resultEl.innerHTML = items.map((r, i) => {
                let line = `<div class="pt-result-line"><span class="pt-mv">"${escapeHtml(r.matched || '')}"</span><span class="pt-mpos">位置 ${r.pos}</span>`;
                if (r.caps && r.caps.length) line += `<span class="pt-mcap">捕获=[${r.caps.map(c => '"' + escapeHtml(c) + '"').join(', ')}]</span>`;
                return line + '</div>';
              }).join('');
            }
          }
        }
        lua.lua_close(L);
      } catch (e) {
        resultEl.innerHTML = `<div class="pt-result-line"><span class="pt-err">错误: ${escapeHtml(String(e))}</span></div>`;
      }
    }, 200);

    if (patternInput) patternInput.addEventListener('input', update);
    if (inputEl) inputEl.addEventListener('input', update);
  }

  /* ===== Public API ===== */
  global.App = {
    state, init,
    openFile, closeFile, saveFile, saveAs, openFolder, openFilePicker, demoWorkspace,
    newFile, newFolder, renameNode, deleteNode, removeRoot, refreshTreeFor, reopenRoot,
    runCurrent, runLua, evalConsoleLine, runSelection, formatCurrent, toggleComment,
    goToLine, deleteLine, duplicateLine, moveLine,
    searchAll, insertSnippet, applySettings, activateActivity, toggleExplorer,
    clearEditor, commands, switchTo, openTransient,
    resetReplState, renderCodeStats,
    saveAll, closeAllTabs, closeOtherTabs, reopenClosed,
  };

  function boot() {
    if (window.CodeMirror) {
      state.editorReady = true;
      try { init(); } catch (e) { console.error('ILua init error:', e); toast('初始化失败：' + (e.message || e), 'error'); }
    } else {
      toast('正在加载编辑器运行时…', 'info', 3000);
    }
  }
  window.addEventListener('ilua-editor-ready', boot);
  window.addEventListener('ilua-editor-error', () => {
    toast('编辑器运行时加载失败（请检查网络）。', 'error', 6000);
    state.editorReady = false;
    window.CodeMirror = makeStubCM();
    init();
  });
  if (window.CodeMirror) boot();

  function makeStubCM() {
    const noop = () => {};
    return {
      EditorState: { create: () => ({}), tabSize: { of: noop } },
      Compartment: function () { return { of: noop, reconfigure: noop }; },
      EditorView: function () { return { dom: document.createElement('div'), dispatch: noop, focus: noop, hasFocus: false, state: { doc: { toString: () => '', length: 0 }, selection: { main: { head: 0 } } }, destroy: noop }; },
      keymap: { of: noop }, lineNumbers: noop, highlightActiveLine: noop,
      syntaxHighlighting: noop, luaHighlightStyle: {}, luaLanguage: {}, luaCompletion: {}, luaHover: noop,
      indentUnit: { of: noop }, history: noop, drawSelection: noop, dropCursor: noop,
      bracketMatching: noop, closeBrackets: noop, indentOnInput: noop, highlightSpecialChars: noop,
      highlightSelectionMatches: noop, foldGutter: () => noop, placeholder: noop,
      defaultKeymap: [], historyKeymap: [], searchKeymap: [], completionKeymap: [], foldKeymap: [], closeBracketsKeymap: [],
      indentWithTab: { key: 'Tab', run: noop },
    };
  }
})(window);
