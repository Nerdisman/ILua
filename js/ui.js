/* ============================================================
   ILua — ui.js
   Rendering: multi-root file tree, tabs, outline, console,
   snippets, docs, floating panels (explorer + 4 inspector),
   settings, search, context menus.
   Depends on Utils, FS, Storage, App.
   ============================================================ */
(function (global) {
  'use strict';

  const { $, $$, el, escapeHtml, escapeRegExp, icon, toast,
    showModal, confirmDialog, promptDialog, showContextMenu,
    basename, dirname, joinPath, debounce } = Utils;

  let errorCount = 0;
  let floatZTop = 3000;

  function bringToFront(el) { if (!el) return; floatZTop += 1; el.style.zIndex = String(floatZTop); }

  /* ===== File tree (multi-root workspace) ===== */
  function renderFileTree() {
    const tree = $('#file-tree');
    if (!tree) return;
    tree.innerHTML = '';
    const filter = ($('#file-search').value || '').trim().toLowerCase();
    const roots = Storage.getRoots();
    if (!roots.length) {
      tree.appendChild(el('div', { class: 'tree-empty' }, [
        el('div', { class: 'tree-empty-title', text: '未打开任何项目' }),
        el('div', { text: '点击「打开文件夹」按钮添加项目，可同时打开多个' }),
        el('div', { class: 'tree-empty-actions' }, [
          el('button', { class: 'btn btn-sm btn-primary', text: '打开文件夹', onclick: () => App.openFolder() }),
        ]),
      ]));
      const recents = Storage.getRecentRoots();
      if (recents.length) tree.appendChild(renderRecentBlock(recents));
      return;
    }
    // "最近打开" quick access (projects not currently in the workspace).
    const recents = Storage.getRecentRoots().filter(r => !Storage.getRoots().find(x => x.path === r.path));
    if (recents.length) tree.appendChild(renderRecentBlock(recents));
    roots.forEach(root => {
      const rootEl = el('div', { class: 'workspace-root' });
      const treeData = App.state.trees.get(root.path);
      const expanded = Storage.isExpanded(root.path);
      const head = el('div', { class: 'workspace-root-head', dataset: { rootPath: root.path } }, [
        el('span', { class: 'wr-chevron' + (expanded ? ' open' : ''), html: icon('chevron') }),
        el('span', { class: 'wr-name', text: root.name, title: root.path }),
        el('span', { class: 'wr-stats', text: treeData ? `${countStats(treeData).files} 文件` : '' }),
        el('span', { class: 'wr-actions' }, [
          el('button', { title: '新建文件', html: icon('plus'), onclick: e => { e.stopPropagation(); App.newFile(root.path); } }),
          el('button', { title: '刷新', html: icon('search'), onclick: e => { e.stopPropagation(); App.refreshTreeFor(root.path); } }),
          el('button', { title: '移除项目', html: icon('trash'), onclick: e => { e.stopPropagation(); App.removeRoot(root.path); } }),
        ]),
      ]);
      head.addEventListener('click', () => { Storage.toggleFolder(root.path); renderFileTree(); });
      head.addEventListener('contextmenu', e => { e.preventDefault(); showRootContextMenu(e.clientX, e.clientY, root.path); });
      rootEl.appendChild(head);
      if (expanded && treeData) {
        const childWrap = el('div', { class: 'workspace-children' });
        if (filter) {
          // flat filtered list under this root
          const matched = walkFiles(treeData).filter(f => f.name.toLowerCase().includes(filter));
          if (!matched.length) childWrap.appendChild(el('div', { class: 'tree-empty', text: '无匹配文件' }));
          else matched.forEach(f => childWrap.appendChild(fileRow(f, 1)));
        } else {
          const children = treeData.children || [];
          children.sort(sortNodes).forEach(c => childWrap.appendChild(treeNode(c, 1)));
        }
        rootEl.appendChild(childWrap);
      } else if (!treeData) {
        rootEl.appendChild(el('div', { class: 'tree-empty', text: '（无法读取，点击刷新）' }));
      }
      tree.appendChild(rootEl);
    });
  }
  function sortNodes(a, b) {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh');
  }
  // Count files + total bytes in a tree node (cheap, no disk reads).
  function countStats(node) {
    let files = 0, bytes = 0, dirs = 0;
    (function walk(n) {
      if (!n) return;
      if (n.type === 'file') { files++; bytes += n.size || 0; }
      else { dirs++; (n.children || []).forEach(walk); }
    })(node);
    return { files, bytes, dirs };
  }
  function fmtBytes(b) {
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
    return b + ' B';
  }
  function renderRecentBlock(recents) {
    const block = el('div', { class: 'recent-block' });
    const head = el('div', { class: 'recent-head' }, [
      el('span', { class: 'recent-title', text: '最近打开' }),
      el('span', { style: 'flex:1' }),
      el('button', { class: 'recent-clear', title: '清空最近打开', text: '清空', onclick: e => { e.stopPropagation(); Storage.clearRecentRoots(); renderFileTree(); } }),
    ]);
    block.appendChild(head);
    recents.forEach(r => {
      const row = el('div', { class: 'recent-item', dataset: { recentPath: r.path } }, [
        el('span', { class: 'recent-ic', html: icon('folder') }),
        el('span', { class: 'recent-label', text: r.name, title: r.path }),
        el('span', { class: 'recent-x', html: icon('close'), onclick: e => { e.stopPropagation(); Storage.removeRecentRoot(r.path); renderFileTree(); } }),
      ]);
      row.addEventListener('click', () => App.reopenRoot(r.path, r.name));
      block.appendChild(row);
    });
    return block;
  }
  function walkFiles(node) {
    const out = [];
    if (node.type === 'file') out.push(node);
    else if (node.children) node.children.forEach(c => out.push(...walkFiles(c)));
    return out;
  }
  function treeNode(node, depth) {
    const wrap = el('div', { class: 'tree-node' });
    wrap.appendChild(nodeRow(node, depth));
    if (node.type === 'dir' && Storage.isExpanded(node.path)) {
      const childWrap = el('div', { class: 'tree-children' });
      (node.children || []).sort(sortNodes).forEach(c => childWrap.appendChild(treeNode(c, depth + 1)));
      wrap.appendChild(childWrap);
    }
    return wrap;
  }
  function nodeRow(node, depth) {
    const isActive = Storage.getActiveTab() === node.path;
    const isDirty = App.state.dirty.has(node.path);
    const row = el('div', {
      class: 'tree-row' + (isActive ? ' active' : ''),
      style: `padding-left:${4 + depth * 14}px`,
      dataset: { nodePath: node.path },
    });
    if (node.type === 'dir') {
      const expanded = Storage.isExpanded(node.path);
      row.appendChild(el('span', { class: 'tree-chevron' + (expanded ? ' open' : ''), html: icon('chevron') }));
      row.appendChild(el('span', { class: 'tree-icon folder', html: expanded ? icon('folderOpen') : icon('folder') }));
      row.appendChild(el('span', { class: 'tree-label', text: node.name, title: node.path }));
      row.addEventListener('click', () => { Storage.toggleFolder(node.path); renderFileTree(); });
    } else {
      row.appendChild(el('span', { class: 'tree-chevron empty' }));
      row.appendChild(el('span', { class: 'tree-icon', html: fileIcon(node.name) }));
      row.appendChild(el('span', { class: 'tree-label', text: node.name, title: node.path }));
      if (isDirty) row.appendChild(el('span', { class: 'tree-modified', title: '未保存' }));
      row.addEventListener('click', () => App.openFile(node.path));
    }
    row.addEventListener('dblclick', e => {
      if (node.type !== 'file') return;
      e.stopPropagation();
      startRename(row, node);
    });
    return row;
  }
  function fileRow(node, depth) {
    const isActive = Storage.getActiveTab() === node.path;
    const isDirty = App.state.dirty.has(node.path);
    const row = el('div', {
      class: 'tree-row' + (isActive ? ' active' : ''),
      style: `padding-left:${4 + depth * 14}px`,
      dataset: { nodePath: node.path },
    });
    row.appendChild(el('span', { class: 'tree-chevron empty' }));
    row.appendChild(el('span', { class: 'tree-icon', html: fileIcon(node.name) }));
    row.appendChild(el('span', { class: 'tree-label', text: node.name, title: node.path }));
    if (isDirty) row.appendChild(el('span', { class: 'tree-modified', title: '未保存' }));
    row.addEventListener('click', () => App.openFile(node.path));
    return row;
  }
  function fileIcon(name) {
    if (/\.lua$/i.test(name)) {
      return '<svg class="ui-icon tok-lua-file" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M10 12l-2 2 2 2M14 16h3"/></svg>';
    }
    if (/\.(md|markdown)$/i.test(name)) {
      return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 15h.01M12 15h.01M8 18h.01M12 18h.01M16 18h.01"/></svg>';
    }
    if (/\.(json|toml|yaml|yml|ini|cfg|conf)$/i.test(name)) {
      return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 14l2 2-2 2M13 18h2"/></svg>';
    }
    if (/\.(html?|css|js|ts|jsx|tsx)$/i.test(name)) {
      return '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 12l-2 2 2 2M13 16h3"/></svg>';
    }
    return icon('file');
  }
  function startRename(row, node) {
    const label = row.querySelector('.tree-label');
    if (!label) return;
    const input = el('input', { class: 'tree-rename', value: node.name });
    label.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const commit = async () => {
      if (done) return; done = true;
      const v = input.value.trim();
      if (v && v !== node.name) {
        try {
          const full = Utils.joinPath(Utils.dirname(node.path), v);
          await FS.rename(node.path, full);
          if (App.state.editors.has(node.path)) {
            const entry = App.state.editors.get(node.path);
            App.state.editors.delete(node.path);
            App.state.editors.set(full, entry);
            entry.view.dom.dataset.path = full;
            if (App.state.activePath === node.path) App.state.activePath = full;
          }
          Storage.retabPath(node.path, full);
          await App.refreshTreeFor(full);
          renderTabs();
          renderBreadcrumb(App.state.activePath);
          Utils.toast('已重命名为 ' + v, 'success');
        } catch (e) { Utils.toast('重命名失败：' + e, 'error'); }
      }
      renderFileTree();
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { done = true; renderFileTree(); }
    });
  }

  function showTreeContextMenu(x, y, path) {
    // determine if dir or file from cached tree
    const node = findNode(path);
    const isDir = node && node.type === 'dir';
    const items = [
      { label: '新建文件', icon: icon('plus'), run: () => App.newFile(isDir ? path : dirname(path)) },
      { label: '新建文件夹', icon: icon('folder'), run: () => App.newFolder(isDir ? path : dirname(path)) },
      null,
      { label: '重命名', icon: icon('rename'), kbd: 'F2', run: () => App.renameNode(path) },
      null,
      { label: '删除', icon: icon('trash'), danger: true, run: () => App.deleteNode(path) },
    ];
    showContextMenu(x, y, items);
  }
  function showRootContextMenu(x, y, rootPath) {
    const items = [
      { label: '新建文件', icon: icon('plus'), run: () => App.newFile(rootPath) },
      { label: '新建文件夹', icon: icon('folder'), run: () => App.newFolder(rootPath) },
      { label: '刷新', icon: icon('search'), run: () => App.refreshTreeFor(rootPath) },
      null,
      { label: '移除项目', icon: icon('trash'), danger: true, run: () => App.removeRoot(rootPath) },
    ];
    showContextMenu(x, y, items);
  }
  function findNode(path) {
    for (const [, tree] of App.state.trees) {
      const found = searchNode(tree, path);
      if (found) return found;
    }
    return null;
  }
  function searchNode(node, path) {
    if (node.path === path) return node;
    if (node.children) for (const c of node.children) { const f = searchNode(c, path); if (f) return f; }
    return null;
  }

  /* ===== Tabs ===== */
  function renderTabs() {
    const bar = $('#tab-bar');
    if (!bar) return;
    bar.innerHTML = '';
    const tabs = Storage.getOpenTabs();
    const active = Storage.getActiveTab();
    tabs.forEach(p => {
      const isDirty = App.state.dirty.has(p);
      const tab = el('div', { class: 'tab' + (p === active ? ' active' : ''), dataset: { tabPath: p } }, [
        el('span', { class: 'tab-icon', html: fileIcon(basename(p)) }),
        el('span', { class: 'tab-label', text: basename(p), title: p }),
        el('span', { class: 'tab-close', html: isDirty ? '<span class="tab-dot"></span>' : icon('close') }),
      ]);
      tab.addEventListener('click', e => {
        if (e.target.closest('.tab-close')) { e.stopPropagation(); App.closeFile(p); }
        else App.switchTo(p);
      });
      tab.addEventListener('mousedown', e => { if (e.button === 1) { e.preventDefault(); App.closeFile(p); } });
      bar.appendChild(tab);
    });
  }

  function renderBreadcrumb(path) {
    const bc = $('#breadcrumb');
    if (!bc) return;
    if (!path) { bc.textContent = '未打开文件'; return; }
    bc.textContent = path;
  }

  /* ===== Outline ===== */
  let outlineTimer = null;
  function scheduleOutline() {
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(() => {
      if (App.state.view) renderOutline(App.state.view.state);
    }, 250);
  }
  function renderOutline(edState) {
    const list = $('#outline-list');
    const empty = $('#outline-empty');
    if (!list) return;
    list.innerHTML = '';
    if (!edState) { if (empty) empty.style.display = ''; return; }
    const text = edState.doc.toString();
    const items = parseLuaOutline(text);
    if (!items.length) { if (empty) empty.style.display = ''; return; }
    if (empty) empty.style.display = 'none';
    items.forEach(it => {
      const node = el('div', { class: 'outline-item ' + it.kind, dataset: { line: it.line } }, [
        el('span', { class: 'oi-kind ' + it.kind, text: it.kind === 'func' ? 'ƒ' : '•' }),
        el('span', { class: 'oi-name', text: it.name }),
        el('span', { class: 'oi-line', text: 'L' + it.line }),
      ]);
      node.title = (it.kind === 'func' ? '函数' : '局部变量') + ' · 第 ' + it.line + ' 行（点击跳转）';
      node.addEventListener('click', () => gotoLine(it.line));
      list.appendChild(node);
    });
  }
  function gotoLine(line) {
    const ed = App.state.view;
    if (!ed) return;
    const docLine = ed.state.doc.line(Math.max(1, line));
    ed.dispatch({ selection: { anchor: docLine.from }, scrollIntoView: true });
    ed.focus();
  }
  function parseLuaOutline(src) {
    const items = [];
    const lines = src.split('\n');
    const funcRe = /^\s*(?:local\s+)?function\s+([A-Za-z_][A-Za-z0-9_.:]*)\s*\(/;
    const localRe = /^\s*local\s+([A-Za-z_][A-Za-z0-9_,\s]*)\s*(?:=)/;
    for (let i = 0; i < lines.length; i++) {
      const code = lines[i].replace(/--.*$/, '').replace(/".*?"/g, '""').replace(/'.*?'/g, "''");
      let m = code.match(funcRe);
      if (m) { items.push({ kind: 'func', name: m[1].split('.').pop().split(':').pop(), line: i + 1 }); continue; }
      m = code.match(localRe);
      if (m) m[1].split(',').map(s => s.trim()).filter(Boolean).forEach(n => { if (n !== 'self') items.push({ kind: 'local', name: n, line: i + 1 }); });
    }
    return items;
  }

  /* ===== 运行监视：chunk / 虚拟机 / 内存 / 模块 ===== */
  function renderRuntime(run) {
    const summary = $('#runtime-summary');
    const grid = $('#runtime-grid');
    const modsEl = $('#runtime-modules');
    const histEl = $('#runtime-history');
    if (!summary) return;
    summary.innerHTML = '';
    if (grid) grid.innerHTML = '';
    if (modsEl) modsEl.innerHTML = '';
    if (histEl) histEl.innerHTML = '';
    if (!run) {
      summary.appendChild(el('div', { class: 'cm-empty', text: '按 F5 运行代码后，此处展示 chunk、虚拟机、内存与模块信息' }));
      return;
    }
    // 最近运行总览
    summary.appendChild(el('div', { class: 'runtime-run ' + (run.ok ? 'ok' : 'fail') }, [
      el('div', { class: 'runtime-run-status', text: run.ok ? '✓ 运行成功' : '✗ 运行失败' }),
      el('div', { class: 'runtime-run-meta' }, [
        el('span', { text: run.name }),
        el('span', { text: run.durationMs.toFixed(1) + ' ms' }),
        el('span', { text: new Date(run.ts).toLocaleTimeString() }),
      ]),
      run.err ? el('div', { class: 'runtime-run-err', text: String(run.err).slice(0, 220) }) : null,
    ]));
    // 统计卡片：Chunk / 虚拟机 / 内存
    if (grid) {
      grid.appendChild(runtimeCard('Chunk', [
        ['字节码', fmtBytes(run.chunkBytes || 0)],
        ['指令数', (run.instructions || 0) + ' 条'],
        ['源码行', (run.srcLines || 0) + ' 行'],
      ]));
      grid.appendChild(runtimeCard('虚拟机', [
        ['版本', run.version || 'Lua 5.3'],
        ['全局符号', (run.globals || 0) + ' 个'],
        ['已加载模块', (run.mods || []).length + ' 个'],
      ]));
      grid.appendChild(runtimeCard('内存', [
        ['JS 堆占用', run.jsHeap != null ? run.jsHeap.toFixed(1) + ' MB' : '—'],
        ['运行时长', run.durationMs.toFixed(1) + ' ms'],
        ['状态', run.ok ? '正常' : '出错'],
      ]));
    }
    // 模块列表
    if (modsEl) {
      if (run.mods && run.mods.length) {
        modsEl.appendChild(el('div', { class: 'runtime-mod-title', text: `已加载模块（${run.mods.length}）` }));
        const wrap = el('div', { class: 'runtime-mod-list' });
        run.mods.forEach(m => {
          wrap.appendChild(el('span', {
            class: 'runtime-mod-chip',
            text: m,
            title: '点击插入 require("' + m + '")',
            onclick: () => App.insertSnippet('require("' + m + '")'),
          }));
        });
        modsEl.appendChild(wrap);
      } else {
        modsEl.appendChild(el('div', { class: 'cm-empty', text: '未检测到已加载模块' }));
      }
    }
    // 运行历史
    if (histEl) {
      const hist = (App.state && App.state.runHistory) || [];
      if (hist.length) {
        histEl.appendChild(el('div', { class: 'runtime-mod-title', text: '运行历史' }));
        const list = el('div', { class: 'runtime-hist-list' });
        hist.forEach(h => {
          list.appendChild(el('div', { class: 'runtime-hist-item' }, [
            el('span', { class: 'runtime-hist-dot ' + (h.ok ? 'ok' : 'fail') }),
            el('span', { class: 'runtime-hist-name', text: h.name }),
            el('span', { class: 'runtime-hist-meta', text: h.durationMs.toFixed(1) + ' ms · ' + new Date(h.ts).toLocaleTimeString() }),
          ]));
        });
        histEl.appendChild(list);
      }
    }
  }
  function runtimeCard(title, rows) {
    return el('div', { class: 'runtime-card' }, [
      el('div', { class: 'runtime-card-title', text: title }),
      el('div', { class: 'runtime-card-rows' }, rows.map(([k, v]) => el('div', { class: 'runtime-row' }, [
        el('span', { class: 'runtime-row-k', text: k }),
        el('span', { class: 'runtime-row-v', text: v }),
      ]))),
    ]);
  }

  function consoleLog(msg, type, onClick) {
    const body = $('#console-body');
    if (!body) return;
    if (type === 'err') errorCount++;
    const tag = type === 'err' ? 'ERR' : type === 'out' ? 'OUT' : type === 'sys' ? 'SYS' : type === 'ok' ? 'OK' : 'INFO';
    const line = el('div', { class: 'console-line ' + (type || 'info') + (onClick ? ' clickable' : '') }, [
      el('span', { class: 'cl-tag ' + (type || 'info'), text: tag }),
      el('span', { class: 'cl-msg', text: String(msg) }),
    ]);
    if (onClick) line.addEventListener('click', onClick);
    body.appendChild(line);
    body.scrollTop = body.scrollHeight;
    updateErrorStatus();
  }
  function clearConsole() {
    const body = $('#console-body');
    if (body) body.innerHTML = '';
    errorCount = 0;
    updateErrorStatus();
  }
  function getErrorCount() { return errorCount; }
  function updateErrorStatus() {
    const sb = $('#sb-errors');
    if (sb) { sb.textContent = `${errorCount} 错误`; sb.style.color = errorCount > 0 ? 'var(--danger)' : ''; }
  }

  /* ===== Floating panels ===== */
  const PANEL_IDS = ['outline', 'console', 'shell', 'snippets', 'docs', 'codemap', 'git', 'patterntest', 'codestats'];
  function initFloatingPanels() {
    // 1) Explorer (sidebar-primary) float toggle
    initExplorerFloat();
    // 2) Each inspector panel: drag + resize + restore geometry
    PANEL_IDS.forEach(id => initFloatWin($('#float-' + id), id));
  }
  function initExplorerFloat() {
    const aside = $('#sidebar-primary');
    const btn = $('#btn-float-explorer');
    if (!aside || !btn) return;
    // add resize grip if missing
    if (!aside.querySelector('.float-resize-grip')) {
      const grip = el('div', { class: 'float-resize-grip' });
      aside.appendChild(grip);
      setupResize(aside, grip, 'explorer');
    }
    // restore
    const cfg = Storage.getFloat('explorer');
    if (cfg && cfg.floating) { aside.classList.add('floating'); btn.classList.add('active'); applyGeom(aside, cfg); }
    btn.onclick = () => toggleExplorerFloat();
    setupDrag(aside, aside.querySelector('.sidebar-header'), 'explorer');
  }
  function toggleExplorerFloat() {
    const aside = $('#sidebar-primary');
    const btn = $('#btn-float-explorer');
    const on = aside.classList.toggle('floating');
    btn.classList.toggle('active', on);
    if (on) {
      const cfg = Storage.getFloat('explorer') || {};
      applyGeom(aside, { x: 120, y: 90, w: 300, h: 460, ...cfg });
    } else {
      ['left', 'top', 'width', 'height', 'right', 'bottom'].forEach(p => aside.style.removeProperty(p));
    }
    Storage.setFloat('explorer', { ...(Storage.getFloat('explorer') || {}), floating: on });
  }
  function initFloatWin(win, id) {
    if (!win) return;
    const head = win.querySelector('.float-panel-head');
    setupDrag(win, head, id);
    const grip = win.querySelector('.float-resize-grip');
    if (grip) setupResize(win, grip, id);
    // restore geometry if previously open (visibility handled by togglePanel via activity bar)
    const cfg = Storage.getFloat(id);
    if (cfg) applyGeom(win, cfg);
  }
  function applyGeom(el, cfg) {
    if (cfg.x != null) el.style.left = cfg.x + 'px';
    if (cfg.y != null) el.style.top = cfg.y + 'px';
    if (cfg.w != null) el.style.width = cfg.w + 'px';
    if (cfg.h != null) el.style.height = cfg.h + 'px';
  }
  function setupDrag(win, head, id) {
    if (!head) return;
    head.addEventListener('mousedown', e => {
      if (e.target.closest('button, input, select')) return;
      bringToFront(win);
      const drag = { sx: e.clientX, sy: e.clientY, ox: win.offsetLeft, oy: win.offsetTop };
      document.body.classList.add('dragging-panel');
      const move = ev => {
        win.style.left = Math.max(-win.offsetWidth + 80, Math.min(innerWidth - 60, drag.ox + ev.clientX - drag.sx)) + 'px';
        win.style.top = Math.max(0, Math.min(innerHeight - 40, drag.oy + ev.clientY - drag.sy)) + 'px';
      };
      const up = () => {
        if (win.offsetLeft !== undefined) persistGeom(win, id);
        document.body.classList.remove('dragging-panel');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }
  function setupResize(win, grip, id) {
    if (!grip) return;
    grip.addEventListener('mousedown', e => {
      e.preventDefault(); e.stopPropagation();
      bringToFront(win);
      const rz = { sx: e.clientX, sy: e.clientY, ow: win.offsetWidth, oh: win.offsetHeight };
      document.body.classList.add('resizing-float');
      const move = ev => {
        win.style.width = Math.max(260, rz.ow + ev.clientX - rz.sx) + 'px';
        win.style.height = Math.max(220, rz.oh + ev.clientY - rz.sy) + 'px';
      };
      const up = () => {
        persistGeom(win, id);
        document.body.classList.remove('resizing-float');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }
  function persistGeom(win, id) {
    const prev = Storage.getFloat(id) || {};
    Storage.setFloat(id, { ...prev, x: win.offsetLeft, y: win.offsetTop, w: win.offsetWidth, h: win.offsetHeight });
  }
  function togglePanel(id, show) {
    const win = $('#float-' + id);
    if (!win) return;
    const willShow = show === undefined ? win.style.display === 'none' : show;
    if (willShow) {
      win.style.display = 'flex';
      // default position if not set
      if (!win.style.left) {
        const idx = PANEL_IDS.indexOf(id);
        const cfg = Storage.getFloat(id) || {};
        win.style.left = (cfg.x != null ? cfg.x : Math.max(24, 120 + idx * 36)) + 'px';
        win.style.top = (cfg.y != null ? cfg.y : Math.max(24, 96 + idx * 30)) + 'px';
      }
      bringToFront(win);
      if (id === 'outline' && App.state.view) renderOutline(App.state.view.state);
      if (id === 'codemap') renderRuntime(App.state.lastRun);
      if (id === 'shell' && global.Shell) global.Shell.onPanelOpen();
      if (id === 'git' && global.Git) global.Git.refresh();
      if (id === 'codestats' && global.App && App.renderCodeStats) App.renderCodeStats();
    } else {
      win.style.display = 'none';
    }
    // sync activity bar active state
    const btn = $('#act-' + id);
    if (btn) btn.classList.toggle('active', willShow);
  }

  /* ===== Search ===== */
  let searchFn = null;
  function initSearch(fn) { searchFn = fn; }
  function toggleSearch(open) {
    const panel = $('#search-panel');
    if (open === undefined) open = panel.style.display === 'none';
    panel.style.display = open ? 'flex' : 'none';
    if (open) { $('#search-input').focus(); runSearch(); }
  }
  async function runSearch() {
    const input = $('#search-input');
    const results = $('#search-results');
    const q = input.value.trim();
    results.innerHTML = '';
    if (!q || !searchFn) { results.appendChild(el('div', { class: 'search-empty', text: '输入关键词搜索所有已打开项目' })); return; }
    results.appendChild(el('div', { class: 'search-empty', text: '搜索中...' }));
    try {
      const found = await searchFn(q);
      results.innerHTML = '';
      if (!found.length) { results.appendChild(el('div', { class: 'search-empty', text: '无匹配结果' })); return; }
      let lastPath = null;
      found.forEach(r => {
        if (r.path !== lastPath) { results.appendChild(el('div', { class: 'search-result-file', text: r.name, title: r.path })); lastPath = r.path; }
        const re = new RegExp(escapeRegExp(q), 'gi');
        const html = escapeHtml(r.text).replace(re, m => `<mark>${m}</mark>`);
        const node = el('div', { class: 'search-result-line', html: `<span class="srl-no">${r.line}</span><span>${html}</span>` });
        node.addEventListener('click', async () => {
          await App.openFile(r.path);
          setTimeout(() => gotoLine(r.line), 100);
          toggleSearch(false);
        });
        results.appendChild(node);
      });
    } catch (e) { results.innerHTML = ''; results.appendChild(el('div', { class: 'search-empty', text: '搜索失败：' + e })); }
  }
  function initSearchEvents() {
    $('#search-input').addEventListener('input', debounce(runSearch, 200));
    $('#search-input').addEventListener('keydown', e => { if (e.key === 'Escape') toggleSearch(false); });
  }

  /* ===== Snippets ===== */
  const SNIPPETS = [
    { title: '函数定义', desc: 'local function', code: 'local function name(...)\n  \nend' },
    { title: '方法（OOP）', desc: '表 + __index 元方法', code: 'local Class = {}\nClass.__index = Class\n\nfunction Class.new(...)\n  local self = setmetatable({}, Class)\n  return self\nend\n\nfunction Class:method()\nend' },
    { title: 'for 循环', desc: '数值循环', code: 'for i = 1, 10 do\n  \nend' },
    { title: 'for in pairs', desc: '遍历表', code: 'for k, v in pairs(t) do\n  \nend' },
    { title: 'while 循环', desc: '条件循环', code: 'while condition do\n  \nend' },
    { title: 'pcall 保护调用', desc: '错误捕获', code: 'local ok, err = pcall(function()\n  \nend)\nif not ok then print(err) end' },
    { title: '协程', desc: 'coroutine.create', code: 'local co = coroutine.create(function()\n  \nend)\ncoroutine.resume(co)' },
    { title: '字符串格式化', desc: 'string.format', code: "string.format('%s = %d', name, value)" },
    { title: '表复制', desc: '浅拷贝', code: 'local function copy(t)\n  local c = {}\n  for k, v in pairs(t) do c[k] = v end\n  return c\nend' },
    { title: '类继承', desc: '单继承', code: 'local function extends(base)\n  local cls = {}\n  cls.__index = cls\n  setmetatable(cls, { __index = base })\n  return cls\nend' },
    { title: '模块模式', desc: '返回局部表 M', code: 'local M = {}\n\nfunction M.func()\n  -- body\nend\n\nreturn M' },
    { title: '__tostring 元方法', desc: '自定义 print 输出', code: 'function MyClass:__tostring()\n  return string.format("MyClass(%s)", tostring(self.name))\nend' },
    { title: 'pcall 错误处理', desc: '安全调用 + 回退', code: 'local ok, result = pcall(function()\n  -- 可能失败的操作\n  return some_risky_call()\nend)\nif ok then\n  print("成功:", result)\nelse\n  print("错误:", result)\nend' },
    { title: '闭包迭代器', desc: '自定义 pairs 风格', code: 'function mypairs(t)\n  local k = nil\n  return function()\n    k = next(t, k)\n    return k, t[k]\n  end\nend' },
    { title: '字符串分割', desc: '按分隔符拆分', code: 'function split(s, sep)\n  local result = {}\n  for part in string.gmatch(s, "([^" .. sep .. "]+)") do\n    result[#result + 1] = part\n  end\n  return result\nend' },
  ];
  function initSnippets() {
    renderSnippets('');
    const search = $('#snippet-search');
    if (search) search.addEventListener('input', debounce(() => renderSnippets(search.value), 120));
  }
  function renderSnippets(filter) {
    const list = $('#snippet-list');
    if (!list) return;
    list.innerHTML = '';
    const f = (filter || '').toLowerCase();
    const matched = SNIPPETS.filter(s => !f || s.title.toLowerCase().includes(f) || s.desc.toLowerCase().includes(f));
    matched.forEach(s => {
      const item = el('div', { class: 'snippet-item' }, [
        el('div', { class: 'snippet-title' }, [
          el('span', { text: s.title }),
          el('button', { class: 'snippet-insert', title: '插入到编辑器', onclick: (e) => { e.stopPropagation(); App.insertSnippet(s.code); } }, [el('span', { text: '插入' })]),
        ]),
        el('div', { class: 'snippet-desc', text: s.desc }),
        el('pre', { class: 'snippet-code' }, [el('code', { html: Utils.highlightLua(s.code) })]),
      ]);
      item.addEventListener('click', () => App.insertSnippet(s.code));
      list.appendChild(item);
    });
    if (!matched.length) list.appendChild(el('div', { class: 'search-empty', text: '无匹配片段' }));
  }

  /* ===== Docs（完整 Lua 5.3 标准库：用法 + 示例） ===== */
  const DOCS = [
    { group: '基础函数', entries: [
      { name: 'print', sig: '(...)', desc: '将各参数以 tab 分隔输出到标准输出，先调用 tostring。',
        usage: 'print 是调试最常用的函数。多个参数之间以制表符分隔，输出后自动换行。',
        example: 'print("hello", 42, {1,2})  --> hello 42 table: 0x...' },
      { name: 'type', sig: '(v) -> string', desc: '返回值的类型名称。',
        usage: '返回 "nil"、"number"、"string"、"boolean"、"table"、"function"、"thread"、"userdata"。',
        example: 'print(type(1), type("a"), type({}), type(nil))  --> number string table nil' },
      { name: 'tonumber', sig: '(e [, base]) -> number|nil', desc: '将字符串/数字转为数字，失败返回 nil。',
        usage: '不传 base 时接受十进制、十六进制(0x)和科学计数法；传 base（2~36）时按该进制解析。',
        example: 'print(tonumber("10"), tonumber("ff", 16), tonumber("3.5"))  --> 10 255 3.5' },
      { name: 'tostring', sig: '(v) -> string', desc: '将值转为字符串。',
        usage: '数字与布尔直接转；表/函数转为形如 "table: 0x..." 的地址表示；可用 __tostring 元方法自定义。',
        example: 'print(tostring(10), tostring(true))  --> 10 true' },
      { name: 'pairs', sig: '(t) -> iterator', desc: '遍历表中所有键值对（无固定顺序）。',
        usage: '返回 next、表自身、nil 三个值供 for-in 使用。遍历顺序取决于表内部哈希，不要依赖顺序。',
        example: 'local t = {a=1, b=2}\nfor k, v in pairs(t) do print(k, v) end' },
      { name: 'ipairs', sig: '(t) -> iterator', desc: '按整数键 1..n 顺序遍历到第一个空洞为止。',
        usage: '只遍历连续整数下标部分，适合数组风格的序列。',
        example: 'for i, v in ipairs({"a", "b", "c"}) do print(i, v) end' },
      { name: 'next', sig: '(t [, k]) -> k, v', desc: '返回表中给定键的下一个键值对。',
        usage: 'pairs 的底层实现；k 为 nil 时返回第一个键。遍历中不要修改表。',
        example: 'local k, v = next({x=1, y=2})\nprint(k, v)' },
      { name: 'select', sig: '(n, ...) -> ...', desc: '当 n 为数字时返回第 n 个及之后的参数；n 为 "#" 时返回参数个数。',
        usage: '常用于转发或统计可变参数。',
        example: 'print(select("#", "a", "b", "c"))  --> 3\nprint(select(2, "a", "b", "c"))  --> b c' },
      { name: 'error', sig: '(msg [, level])', desc: '抛出错误，终止当前执行。',
        usage: 'level=1（默认）在报错信息中附加调用 error 所在行号；level=2 则指向调用者那一行。',
        example: 'local function check(x)\n  if not x then error("x 不能为空", 2) end\nend\ncheck(nil)' },
      { name: 'assert', sig: '(v [, msg]) -> v', desc: 'v 为真则返回 v 和全部参数，为假则抛出错误。',
        usage: '常用于参数校验，失败时以 "断言失败！" 为前缀报错。',
        example: 'local t = assert(loadfile("config.lua"), "配置文件加载失败")' },
      { name: 'pcall', sig: '(f, ...) -> ok, ...', desc: '保护调用：捕获 f 抛出的错误，返回 ok 与返回值/错误信息。',
        usage: '不会破坏调用栈（错误发生在 f 内部）。',
        example: 'local ok, err = pcall(function() error("boom") end)\nprint(ok, err)  --> false boom' },
      { name: 'xpcall', sig: '(f, msgh, ...) -> ok, ...', desc: '带错误处理器的保护调用，可拿到带栈回溯的错误信息。',
        usage: 'msgh 接收原始错误并返回新的错误信息，常配合 debug.traceback。',
        example: 'xpcall(function() error("boom") end, debug.traceback)' },
      { name: 'setmetatable', sig: '(t, mt) -> t', desc: '设置表的元表（必须为表或 nil）。',
        usage: '每个表只有一个元表；元表通过 __index、__newindex 等字段实现继承与行为扩展。',
        example: 'local t = {}\nsetmetatable(t, {__index = {x = 10}})\nprint(t.x)  --> 10' },
      { name: 'getmetatable', sig: '(t) -> mt', desc: '获取元表；若设置了 __metatable 字段则返回该字段。',
        usage: '可用于保护元表不被外部读取。',
        example: 'local mt = {__metatable = "locked"}\nsetmetatable({}, mt)\nprint(getmetatable({}))' },
      { name: 'rawget / rawset', sig: 'rawget(t, k) / rawset(t, k, v)', desc: '绕过 __index / __newindex 元方法直接读写表字段。',
        usage: '在实现元方法时避免无限递归的关键手段。',
        example: 'local t = {}\nrawset(t, "k", 1)\nprint(rawget(t, "k"))  --> 1' },
      { name: 'rawlen', sig: '(v) -> int', desc: '不触发 __len 元方法，直接返回长度。',
        usage: '对表返回整数键部分长度，对字符串返回字节数。',
        example: 'print(rawlen({1,2,3,4}))  --> 4' },
      { name: 'rawequal', sig: '(a, b) -> bool', desc: '不触发 __eq 元方法的严格相等比较。',
        usage: '用于元方法内部做精确比较。',
        example: 'print(rawequal(1, 1))  --> true' },
      { name: 'require', sig: '(modname) -> module', desc: '加载并缓存模块，返回模块值。',
        usage: '查找 package.path（Lua 文件）与 package.cpath（C 库）；已加载模块缓存在 package.loaded 中。',
        example: 'local json = require("json")\nlocal t = json.decode("{\\"a\\":1}")' },
      { name: 'collectgarbage', sig: '([opt [, arg]])', desc: '控制垃圾回收器。',
        usage: '常用 "collect"（全量回收）与 "count"（返回当前内存 KB 数）。',
        example: 'collectgarbage("collect")\nprint(collectgarbage("count"))  --> 内存 KB 数' },
      { name: 'load', sig: '(chunk [, chunkname [, mode [, env]]]) -> func|nil, err', desc: '把字符串/函数编译为 Lua 函数。',
        usage: 'mode 可为 "b"（仅二进制）、"t"（仅文本）、"bt"（默认）。',
        example: 'local f = load("return 1 + 2")\nprint(f())  --> 3' },
      { name: 'loadfile', sig: '([filename [, mode [, env]]])', desc: '从文件编译为函数，不执行。',
        usage: '与 require 不同，每次调用都会重新编译且不缓存。',
        example: 'local f, err = loadfile("main.lua")\nif f then f() else print(err) end' },
      { name: 'dofile', sig: '([filename]) -> ...', desc: '加载并立即执行文件，返回文件返回值。',
        usage: '不缓存、无搜索路径，多用于一次性脚本。',
        example: 'dofile("init.lua")' },
    ]},
    { group: 'string', entries: [
      { name: 'string.len', sig: '(s) -> int', desc: '返回字符串的字节长度。',
        usage: '注意：中文等多字节字符按字节数计算，与 # 运算符等价。',
        example: 'print(string.len("hello"))  --> 5\nprint(#"你好")  --> 6（UTF-8 每个汉字 3 字节）' },
      { name: 'string.sub', sig: '(s, i [, j]) -> string', desc: '截取子串，索引从 1 开始，支持负索引。',
        usage: 'i/j 为负时从末尾倒数；j 省略则到末尾。',
        example: 'print(string.sub("hello world", 1, 5))  --> hello\nprint(string.sub("hello", -3))  --> llo' },
      { name: 'string.upper / lower', sig: '(s) -> string', desc: '转大写 / 小写。',
        usage: '仅对 ASCII 字母生效，不影响中文字符。',
        example: 'print(string.upper("abc"), string.lower("ABC"))  --> ABC abc' },
      { name: 'string.rep', sig: '(s, n [, sep]) -> string', desc: '将字符串重复 n 次。',
        usage: 'n 为 0 返回空串；可指定分隔符。',
        example: 'print(string.rep("ab", 3, "-"))  --> ab-ab-ab' },
      { name: 'string.reverse', sig: '(s) -> string', desc: '按字节反转字符串。',
        usage: '中文等多字节字符会反转字节导致乱码。',
        example: 'print(string.reverse("abc"))  --> cba' },
      { name: 'string.byte', sig: '(s [, i [, j]]) -> int...', desc: '返回字符的字节码（可一次返回多个）。',
        usage: '返回 s[i..j] 各字节的 ASCII 码。',
        example: 'print(string.byte("ABC"))  --> 65\nprint(string.byte("ABC", 2, 3))  --> 66 67' },
      { name: 'string.char', sig: '(...) -> string', desc: '将字节码转为字符串。',
        usage: '与 string.byte 互逆。',
        example: 'print(string.char(72, 105))  --> Hi' },
      { name: 'string.format', sig: '(fmt, ...) -> string', desc: '类 printf 格式化输出。',
        usage: '支持 %d %f %s %x %q（%q 安全引用字符串）、%a（浮点十六进制）及 -、0、宽度、精度修饰符。',
        example: 'print(string.format("%d-%02d-%02d", 2024, 5, 3))  --> 2024-05-03\nprint(string.format("%.2f%%", 3.14159))  --> 3.14%' },
      { name: 'string.find', sig: '(s, pat [, init [, plain]]) -> i, j, ...', desc: '在 s 中查找模式，返回起止下标；无匹配返回 nil。',
        usage: 'plain=true 时模式按普通文本处理（禁用魔法字符）。带捕获时可返回捕获内容。',
        example: 'print(string.find("hello 123", "%d+"))  --> 7 9\nlocal i, j = string.find("abc", "b", 1, true)  --> 2 2' },
      { name: 'string.match', sig: '(s, pat [, init]) -> ...', desc: '返回第一个匹配的子串（或捕获内容），不返回位置。',
        usage: '有捕获时返回捕获值，无捕获时返回整个匹配。',
        example: 'print(string.match("2024-05-03", "(%d+)-(%d+)-(%d+)"))  --> 2024 05 03' },
      { name: 'string.gmatch', sig: '(s, pat) -> iterator', desc: '返回迭代器，每次迭代返回下一个匹配（含捕获）。',
        usage: '适合 for-in 循环遍历所有匹配。',
        example: 'for w in string.gmatch("a b c", "%a") do print(w) end  --> a b c' },
      { name: 'string.gsub', sig: '(s, pat, repl [, n]) -> string, count', desc: '全局替换，返回替换后的字符串和替换次数。',
        usage: 'repl 可为字符串（%1 引用捕获）、表（键为捕获值）或函数（参数为捕获值）。',
        example: 'local s, n = string.gsub("hello world", "%w+", "X")\nprint(s, n)  --> X X 2\nprint(string.gsub("a1b2", "%d", function(d) return d .. d end))  --> a11b22 2' },
      { name: 'string.pack', sig: '(fmt, ...) -> string', desc: '按二进制格式打包数据。',
        usage: '格式符含 b B h H l L i I f d 等，支持 < > = 字节序与偏移量。',
        example: 'local s = string.pack("<i4", 42)\nprint(#s)  --> 4' },
      { name: 'string.unpack', sig: '(fmt, s [, pos]) -> ..., nextpos', desc: '从字符串解包二进制数据。',
        usage: '返回解出的值与下一个读取位置。',
        example: 'local n, pos = string.unpack("<i4", string.pack("<i4", 42))\nprint(n)  --> 42' },
      { name: 'string.packsize', sig: '(fmt) -> int', desc: '返回按 fmt 打包需要的字节数。',
        usage: '用于预分配缓冲区。',
        example: 'print(string.packsize("<i4i4"))  --> 8' },
    ]},
    { group: 'table', entries: [
      { name: 'table.insert', sig: '(t [, pos], v)', desc: '在指定位置插入元素。',
        usage: '省略 pos 时追加到末尾；插入中间位置时后续元素后移。',
        example: 'local t = {1, 2}\ntable.insert(t, 3)       -- 末尾追加\ntable.insert(t, 1, 0)   -- 头部插入\nprint(table.concat(t, ","))  --> 0,1,2,3' },
      { name: 'table.remove', sig: '(t [, pos]) -> v', desc: '移除并返回指定位置元素。',
        usage: '省略 pos 时移除末尾；中间移除后后续元素前移。',
        example: 'local t = {10, 20, 30}\nprint(table.remove(t, 2))  --> 20\nprint(table.concat(t, ","))  --> 10,30' },
      { name: 'table.concat', sig: '(t [, sep [, i [, j]]]) -> string', desc: '将序列元素连接为字符串。',
        usage: '元素须为字符串或数字，是构建大字符串的高效方式。',
        example: 'print(table.concat({"a", "b", "c"}, "-"))  --> a-b-c' },
      { name: 'table.sort', sig: '(t [, comp])', desc: '原地排序，默认升序（< 比较）。',
        usage: 'comp(a, b) 返回 true 表示 a 排在 b 前；注意对键值表需自定义 comp 用 t[a] 比较。',
        example: 'local t = {3, 1, 2}\ntable.sort(t)\nprint(table.concat(t, ","))  --> 1,2,3\ntable.sort(t, function(a,b) return a > b end)  --> 3,2,1' },
      { name: 'table.unpack', sig: '(t [, i [, j]]) -> ...', desc: '将序列元素展开为多返回值。',
        usage: '与 select 配合可解构；Lua 5.3 中直接作为全局函数。',
        example: 'local a, b, c = table.unpack({10, 20, 30})\nprint(a, b, c)  --> 10 20 30' },
      { name: 'table.pack', sig: '(...) -> table', desc: '将可变参数打包为表，n 字段记录参数个数。',
        usage: '保留 nil 空洞（区别于 { ... } 字面量）。',
        example: 'local t = table.pack("a", nil, "c")\nprint(t.n)  --> 3\nprint(t[1], t[3])  --> a c' },
      { name: 'table.move', sig: '(a1, f, e, t [, a2]) -> a2', desc: '在表间/表内移动元素区间 [f, e] 到目标位置 t。',
        usage: '从后向前移动以避免覆盖冲突。',
        example: 'local a = {1, 2, 3, 4, 5}\ntable.move(a, 1, 3, 2)\nprint(table.concat(a, ","))  --> 1,1,2,3,5' },
    ]},
    { group: 'math', entries: [
      { name: 'math.floor / ceil', sig: '(x) -> int', desc: '向下 / 向上取整。',
        usage: 'floor(-2.3) = -3，ceil(-2.3) = -2。',
        example: 'print(math.floor(2.7), math.floor(-2.7))  --> 2 -3\nprint(math.ceil(2.3), math.ceil(-2.3))  --> 3 -2' },
      { name: 'math.abs', sig: '(x) -> number', desc: '绝对值。',
        usage: '注意 math.abs(math.mininteger) 可能溢出，Lua 5.3 返回 -9223372036854775808。',
        example: 'print(math.abs(-5))  --> 5' },
      { name: 'math.max / min', sig: '(x, ...) -> number', desc: '返回最大 / 最小值。',
        usage: '参数至少一个，全部为数字。',
        example: 'print(math.max(3, 9, 4), math.min(3, 9, 4))  --> 9 3' },
      { name: 'math.random', sig: '([m [, n]]) -> number', desc: '生成伪随机数。',
        usage: '无参数返回 [0,1) 浮点；单参数 m 返回 [1,m] 整数；两参数返回 [m,n] 整数。',
        example: 'math.randomseed(os.time())\nprint(math.random(1, 100))  --> 1~100 的整数' },
      { name: 'math.randomseed', sig: '(x [, y])', desc: '设置随机数种子。',
        usage: '同一种子产生同一序列；常用 os.time() 做种子。',
        example: 'math.randomseed(os.time())' },
      { name: 'math.sqrt', sig: '(x) -> number', desc: '平方根。',
        usage: 'x 为负数时返回 NaN（math.huge 无效）。',
        example: 'print(math.sqrt(16))  --> 4.0' },
      { name: 'math.pow / ^', sig: '(x, y) -> number', desc: 'x 的 y 次幂。',
        usage: '等价于 x^y 运算符。',
        example: 'print(math.pow(2, 10), 2^10)  --> 1024.0 1024' },
      { name: 'math.exp / log / log10', sig: '(x) -> number', desc: '指数 / 自然对数 / 常用对数。',
        usage: 'math.log(x, base) 可指定底数（Lua 5.3 支持第二参数）。',
        example: 'print(math.exp(1), math.log(math.exp(1)))  --> 2.718281828459 1\nprint(math.log(8, 2))  --> 3' },
      { name: 'math.fmod / %', sig: '(x, y) -> number', desc: '取模（结果符号与 x 一致）。',
        usage: '与 % 运算符一致，按浮点计算。',
        example: 'print(math.fmod(7, 3), -7 % 3)  --> 1 2' },
      { name: 'math.modf', sig: '(x) -> int, frac', desc: '拆分为整数部分与小数部分。',
        usage: 'modf(3.7) 返回 3, 0.7。',
        example: 'local i, f = math.modf(3.7)\nprint(i, f)  --> 3 0.7' },
      { name: 'math.sin / cos / tan', sig: '(x) -> number', desc: '三角函数（弧度）。',
        usage: '角度需先转弧度：rad = deg * math.pi / 180。',
        example: 'print(math.sin(math.pi / 2))  --> 1.0' },
      { name: 'math.asin / acos / atan', sig: '(x) -> number', desc: '反三角函数（弧度）。',
        usage: 'atan(y, x) 形式可得到 [-π, π] 范围的角度。',
        example: 'print(math.atan(1))  --> 0.78539816339745\nprint(math.deg(math.atan(1)))  --> 45.0' },
      { name: 'math.deg / rad', sig: '(x) -> number', desc: '弧度 ↔ 角度转换。',
        usage: 'deg(π)=180，rad(180)=π。',
        example: 'print(math.deg(math.pi))  --> 180.0' },
      { name: 'math.huge / pi', sig: '常量', desc: '正无穷与圆周率常量。',
        usage: 'math.huge 常用来初始化最小值比较；math.pi 为双精度 π。',
        example: 'local min = math.huge\nfor _, v in ipairs({3, 9, 1}) do min = math.min(min, v) end\nprint(min)  --> 1' },
      { name: 'math.maxinteger / mininteger', sig: '常量', desc: '64 位整数最大 / 最小值。',
        usage: 'Lua 5.3 整数边界常量。',
        example: 'print(math.maxinteger)  --> 9223372036854775807' },
      { name: 'math.tointeger', sig: '(x) -> int|nil', desc: '将可精确表示的值转为整数，否则返回 nil。',
        usage: '3.0 可转，3.5 不可转。',
        example: 'print(math.tointeger(3.0), math.tointeger(3.5))  --> 3 nil' },
      { name: 'math.type', sig: '(x) -> string|nil', desc: '判断数字是整数还是浮点。',
        usage: '返回 "integer" / "float"，非数字返回 nil。',
        example: 'print(math.type(1), math.type(1.0))  --> integer float' },
      { name: 'math.ult', sig: '(m, n) -> bool', desc: '无符号比较（m < n 视为无符号整数）。',
        usage: '用于处理超范围整数比较。',
        example: 'print(math.ult(-1, 1))  --> true（-1 视为无符号大数）' },
    ]},
    { group: 'io', entries: [
      { name: 'io.open', sig: '(filename [, mode]) -> file|nil, err', desc: '打开文件，返回文件句柄。',
        usage: 'mode：r（读）w（写清空）a（追加）r+ w+ a+（读写）；附加 b 为二进制。',
        example: 'local f, err = io.open("data.txt", "r")\nif not f then print(err) return end\nlocal content = f:read("*a")\nf:close()' },
      { name: 'io.read', sig: '([fmt...]) -> ...', desc: '从标准输入读取。',
        usage: '格式：*l（一行，默认）*a（全部）*n（数字）n（n 字节）。',
        example: 'print("输入姓名:")\nlocal name = io.read()\nprint("你好, " .. name)' },
      { name: 'io.write', sig: '(...)', desc: '向标准输出写入（不自动换行）。',
        usage: '与 print 不同，不会加换行也不强制 tostring。',
        example: 'io.write("进度: ", 50, "%\\n")' },
      { name: 'io.lines', sig: '([filename [, fmt]]) -> iterator', desc: '逐行迭代文件内容。',
        usage: '不带文件名时迭代标准输入；循环结束后自动关闭文件。',
        example: 'for line in io.lines("config.txt") do print(line) end' },
      { name: 'io.input / output', sig: '([file]) -> file', desc: '获取 / 设置默认输入输出文件。',
        usage: 'io.input(f) 后可直接 io.read() 读取该文件。',
        example: 'io.output("out.txt")\nio.write("写入内容\\n")\nio.close()' },
      { name: 'io.close', sig: '([file])', desc: '关闭文件（默认关闭标准输出）。',
        usage: '关闭后文件句柄失效，应尽早关闭释放资源。',
        example: 'local f = io.open("a.txt", "w")\nf:write("data")\nf:close()' },
      { name: 'io.flush', sig: '()', desc: '刷新输出缓冲。',
        usage: '保证缓冲区内容写入磁盘/终端。',
        example: 'io.write("请稍候...")\nio.flush()' },
      { name: 'io.tmpfile', sig: '() -> file', desc: '创建临时文件（程序退出后自动删除）。',
        usage: '以读写模式打开临时文件。',
        example: 'local f = io.tmpfile()\nf:write("temp")\nf:seek("set", 0)\nprint(f:read("*a"))' },
      { name: 'file:read', sig: '(fmt...) -> ...', desc: '按格式读取文件内容。',
        usage: '文件句柄方法，支持 "*l" "*a" "*n" 或字节数。',
        example: 'local f = io.open("log.txt")\nlocal all = f:read("*a")\nf:close()' },
      { name: 'file:write', sig: '(...)', desc: '向文件写入内容。',
        usage: '参数自动转字符串，成功返回文件句柄。',
        example: 'local f = io.open("out.txt", "w")\nf:write("line1\\n", "line2\\n")\nf:close()' },
      { name: 'file:seek', sig: '([whence [, offset]]) -> pos', desc: '移动文件指针并返回新位置。',
        usage: 'whence：set（开头，默认）cur（当前位置）end（末尾）。',
        example: 'local f = io.open("a.txt", "r")\nf:seek("end")         -- 跳到末尾\nprint(f:seek())        -- 打印文件大小\nf:close()' },
      { name: 'file:lines', sig: '([fmt]) -> iterator', desc: '逐行读取文件内容。',
        usage: '与 io.lines 类似但作用于句柄，可显式关闭。',
        example: 'local f = io.open("data.txt")\nfor line in f:lines() do print(line) end\nf:close()' },
      { name: 'file:flush', sig: '()', desc: '刷新该文件的输出缓冲。',
        usage: '写入后调用确保落盘。',
        example: 'local f = io.open("log.txt", "a")\nf:write("event\\n")\nf:flush()' },
      { name: 'file:setvbuf', sig: '(mode [, size])', desc: '设置缓冲模式。',
        usage: 'mode：no（无缓冲）full（全缓冲）line（行缓冲）。',
        example: 'local f = io.open("a.txt", "w")\nf:setvbuf("line")' },
    ]},
    { group: 'os', entries: [
      { name: 'os.time', sig: '([t]) -> int', desc: '返回当前或指定时间的 Unix 时间戳（秒）。',
        usage: 't 为包含 year month day hour min sec 的表；无参返回当前时间。',
        example: 'print(os.time())  --> 当前时间戳\nprint(os.time({year=2000, month=1, day=1}))' },
      { name: 'os.date', sig: '([fmt [, t]]) -> string|table', desc: '格式化时间。',
        usage: 'fmt 为 "*t" 时返回表；否则按 %Y-%m-%d %H:%M:%S 等格式化；无参返回当前时间字符串。',
        example: 'print(os.date("%Y-%m-%d %H:%M:%S"))  --> 2026-08-13 12:00:00\nlocal t = os.date("*t")\nprint(t.year, t.month, t.day)' },
      { name: 'os.clock', sig: '() -> number', desc: '程序占用 CPU 时间（秒）。',
        usage: '常用来测性能：start = os.clock() ... elapsed = os.clock() - start。',
        example: 'local start = os.clock()\n-- 计算...\nprint(string.format("%.4fs", os.clock() - start))' },
      { name: 'os.difftime', sig: '(t2, t1) -> number', desc: '返回 t2 - t1 的秒数差。',
        usage: '用于计算两个时间戳的间隔。',
        example: 'local t1 = os.time()\nos.execute("ping -n 1 127.0.0.1 >nul")\nprint(os.difftime(os.time(), t1))' },
      { name: 'os.execute', sig: '([cmd]) -> status', desc: '执行系统命令。',
        usage: '带 cmd 时返回成功布尔值（Windows 上返回系统退出码兼容值）。',
        example: 'os.execute("mkdir backup")  -- Windows 下也可用 os.execute("mkdir backup")' },
      { name: 'os.exit', sig: '([code [, close]])', desc: '终止进程并返回退出码。',
        usage: 'code 可为数字（0 正常）或 true/false。',
        example: 'if not ok then os.exit(1) end' },
      { name: 'os.getenv', sig: '(varname) -> string|nil', desc: '读取环境变量。',
        usage: 'Windows 不区分大小写（环境变量名统一为大写）。',
        example: 'print(os.getenv("PATH") or "未设置")' },
      { name: 'os.remove', sig: '(filename) -> bool, err', desc: '删除文件。',
        usage: '删除目录需用 os.remove 仅限空目录或使用系统命令。',
        example: 'local ok, err = os.remove("old.txt")\nif not ok then print(err) end' },
      { name: 'os.rename', sig: '(oldname, newname)', desc: '重命名 / 移动文件。',
        usage: '跨目录移动时目标目录需存在。',
        example: 'os.rename("a.txt", "docs/b.txt")' },
      { name: 'os.tmpname', sig: '() -> string', desc: '返回临时文件名（不创建文件）。',
        usage: '在 tmp 目录生成唯一名称，需自行打开与清理。',
        example: 'local name = os.tmpname()\nlocal f = assert(io.open(name, "w"))\nf:close()' },
    ]},
    { group: 'coroutine', entries: [
      { name: 'coroutine.create', sig: '(f) -> thread', desc: '创建协程。',
        usage: '返回协程对象，不立即执行；需 resume 启动。',
        example: 'local co = coroutine.create(function() print("run") end)\nprint(coroutine.status(co))  --> suspended\ncoroutine.resume(co)' },
      { name: 'coroutine.resume', sig: '(co, ...) -> ok, ...', desc: '启动 / 恢复协程执行。',
        usage: '返回 ok 与协程返回值；yield 时返回 yield 传入的值。',
        example: 'local co = coroutine.create(function(a) print("got", a) end)\ncoroutine.resume(co, 42)  --> got 42' },
      { name: 'coroutine.yield', sig: '(...) -> ...', desc: '挂起协程，返回控制权给 resume 调用处。',
        usage: 'yield 的参数成为 resume 的返回值；下次 resume 的参数成为 yield 的返回值。',
        example: 'local co = coroutine.create(function()\n  local x = coroutine.yield(10)\n  print("received", x)\nend)\nprint(coroutine.resume(co))  --> true 10\ncoroutine.resume(co, 99)     --> received 99' },
      { name: 'coroutine.status', sig: '(co) -> string', desc: '查询协程状态。',
        usage: '返回 suspended / running / normal / dead。',
        example: 'print(coroutine.status(coroutine.create(function() end)))  --> suspended' },
      { name: 'coroutine.wrap', sig: '(f) -> function', desc: '创建可调用包装器。',
        usage: '返回函数，调用即 resume；错误直接抛出（区别于 resume 返回错误码）。',
        example: 'local gen = coroutine.wrap(function()\n  for i = 1, 3 do coroutine.yield(i) end\nend)\nprint(gen(), gen(), gen())  --> 1 2 3' },
      { name: 'coroutine.running', sig: '() -> thread|nil', desc: '返回当前运行的协程。',
        usage: '主线程返回 nil；协程内返回自身。',
        example: 'local co = coroutine.create(function() print(coroutine.running() ~= nil) end)\ncoroutine.resume(co)  --> true' },
      { name: 'coroutine.isyieldable', sig: '() -> bool', desc: '当前线程是否可挂起。',
        usage: '主线程不可 yield，C 调用边界也不可。',
        example: 'print(coroutine.isyieldable())  --> false（主线程）' },
    ]},
    { group: 'debug', entries: [
      { name: 'debug.getinfo', sig: '([f [, what]]) -> table|nil', desc: '获取函数 / 调用栈信息。',
        usage: 'f 可为函数、线程、调用栈层级数字；what 指定字段（n S l f u 等）。',
        example: 'local info = debug.getinfo(1, "S")\nprint(info.short_src, info.currentline)' },
      { name: 'debug.traceback', sig: '([msg [, level]]) -> string', desc: '生成调用栈回溯字符串。',
        usage: '常作为 xpcall 的错误处理器，展示完整栈。',
        example: 'xpcall(function() error("oops") end, function(err) print(debug.traceback(err)) end)' },
      { name: 'debug.getlocal / setlocal', sig: '(level, local) -> name|value', desc: '读写调用栈层级的局部变量。',
        usage: 'level 为栈层级，local 为序号（从 1 开始，. 号参数也可读取）。',
        example: 'local x = 10\nlocal name, val = debug.getlocal(1, 1)\nprint(name, val)' },
      { name: 'debug.getupvalue / setupvalue', sig: '(f, up) -> name|value', desc: '读写闭包上值。',
        usage: 'up 为上值序号（1 开始）。',
        example: 'local a = 5\nlocal function f() return a end\nprint(debug.getupvalue(f, 1))  --> a' },
      { name: 'debug.gethook / sethook', sig: 'sethook([thread,] hook, mask [, count])', desc: '设置调试钩子。',
        usage: 'mask 为 "c"（调用）"r"（返回）"l"（行），可组合；count 为每 N 条指令触发。',
        example: 'debug.sethook(function() print("line") end, "l")' },
      { name: 'debug.getregistry', sig: '() -> table', desc: '返回全局注册表。',
        usage: '注册表可存放跨协程共享的弱引用等。',
        example: 'local reg = debug.getregistry()\nprint(reg._LOADED == package.loaded)  --> true' },
      { name: 'debug.getmetatable / setmetatable', sig: '(v) / (v, mt)', desc: '绕过 __metatable 保护读写元表。',
        usage: '与全局 setmetatable 不同，不检查 __metatable 字段。',
        example: 'local t = setmetatable({}, {__metatable="secret"})\nprint(debug.getmetatable(t))  --> 真实元表' },
      { name: 'debug.getuservalue / setuservalue', sig: '(ud)', desc: '读写 userdata 关联的用户值。',
        usage: '用于自定义数据关联。',
        example: 'local ud = newproxy(true)\ndebug.setuservalue(ud, {tag = "x"})\nprint(debug.getuservalue(ud).tag)' },
    ]},
    { group: 'utf8', entries: [
      { name: 'utf8.len', sig: '(s [, i [, j]]) -> int|nil', desc: '返回 UTF-8 字符数。',
        usage: '非法序列时返回 nil 和错误位置（第三返回值）。',
        example: 'print(utf8.len("你好世界"))  --> 4\nprint(utf8.len("你好", 1, 3))  --> 1' },
      { name: 'utf8.char', sig: '(...) -> string', desc: '将 Unicode 码点转为 UTF-8 字符串。',
        usage: '码点须在有效范围内（0 ~ 0x7FFFFFFF）。',
        example: 'print(utf8.char(20320, 22909))  --> 你好' },
      { name: 'utf8.codepoint', sig: '(s [, i [, j]]) -> int...', desc: '将字符转为 Unicode 码点。',
        usage: 'i/j 为字节位置，可一次返回多个码点。',
        example: 'print(utf8.codepoint("你好"))  --> 20320 22909' },
      { name: 'utf8.codes', sig: '(s) -> iterator', desc: '迭代码点（p, c：字节位置与码点）。',
        usage: '配合字节位置可精确切分多字节字符。',
        example: 'for p, c in utf8.codes("你好") do print(p, c) end  --> 1 20320, 4 22909' },
      { name: 'utf8.offset', sig: '(s, n [, i]) -> int', desc: '返回第 n 个字符的起始字节位置。',
        usage: 'n 为负时从末尾倒数。',
        example: 'local s = "你好世界"\nprint(utf8.offset(s, 2))  --> 4（第二个字符从第 4 字节开始）' },
      { name: 'utf8.charpattern', sig: '常量', desc: '匹配单个 UTF-8 字符的模式串。',
        usage: '可直接用于 string.gmatch 按字符遍历。',
        example: 'for ch in string.gmatch("你好", utf8.charpattern) do print(ch) end' },
    ]},
    { group: 'package', entries: [
      { name: 'require', sig: '(modname)', desc: '加载模块（见基础函数）。',
        usage: '搜索顺序：package.preload → package.loaded → package.path（.lua）→ package.cpath（.dll/.so）。',
        example: 'local socket = require("socket")\nlocal mod = require("mymod")' },
      { name: 'package.path', sig: '字段', desc: 'Lua 模块搜索路径模板。',
        usage: '分号分隔，? 会被替换为模块名；默认含 ./?.lua 等。',
        example: 'package.path = package.path .. ";C:/my_libs/?.lua"\nlocal mylib = require("mylib")' },
      { name: 'package.cpath', sig: '字段', desc: 'C 模块搜索路径模板。',
        usage: 'Windows 默认搜 ?.dll。',
        example: 'package.cpath = package.cpath .. ";C:/libs/?.dll"' },
      { name: 'package.loaded', sig: '字段', desc: '已加载模块缓存表。',
        usage: 'require 先查此表，命中直接返回；置 nil 可强制重新加载。',
        example: 'package.loaded.mymod = nil  -- 强制重新加载\nlocal m = require("mymod")' },
      { name: 'package.preload', sig: '字段', desc: '加载器注册表。',
        usage: '放入函数后 require 会直接调用该函数得到模块。',
        example: 'package.preload["virtual"] = function() return {version = 1} end\nlocal v = require("virtual")' },
      { name: 'package.loadlib', sig: '(libname, funcname) -> func|nil, err', desc: '从 C 库加载导出函数。',
        usage: '加载 DLL/so 中的指定导出符号。',
        example: 'local f, err = package.loadlib("mylib.dll", "luaopen_mylib")' },
      { name: 'package.searchpath', sig: '(name, path [, sep [, rep]]) -> path|nil, err', desc: '按路径模板搜索模块文件。',
        usage: '返回实际文件路径，方便自行加载。',
        example: 'local p = package.searchpath("socket", package.path)\nprint(p)' },
      { name: 'package.config', sig: '字段', desc: '包配置字符串。',
        usage: '含目录分隔符、路径分隔符、替换符等元信息。',
        example: 'print(package.config)  --> /\\n;\\n?\\n!\\n-\\n' },
    ]},
  ];
  function initDocs() {
    renderDocs('');
    const search = $('#docs-search');
    if (search) search.addEventListener('input', debounce(() => renderDocs(search.value), 120));
  }
  function renderDocs(filter) {
    const list = $('#docs-list');
    if (!list) return;
    list.innerHTML = '';
    const f = (filter || '').toLowerCase();
    let count = 0;
    DOCS.forEach(g => {
      const matched = g.entries.filter(e => !f || e.name.toLowerCase().includes(f) || e.desc.toLowerCase().includes(f) || (e.usage || '').toLowerCase().includes(f));
      if (!matched.length) return;
      list.appendChild(el('div', { class: 'docs-group' }, [el('div', { class: 'docs-group-title', text: g.group })]));
      matched.forEach(e => {
        count++;
        const node = el('div', { class: 'docs-entry' });
        const row = el('div', { class: 'docs-entry-row' }, [
          el('span', { class: 'docs-name', text: e.name }),
          el('span', { class: 'docs-sig', text: e.sig }),
          el('span', { class: 'docs-caret', text: '▸' }),
        ]);
        const detail = el('div', { class: 'docs-detail', style: 'display:none;' }, [
          el('div', { class: 'docs-desc', text: e.desc }),
          e.usage ? el('div', { class: 'docs-usage' }, [
            el('div', { class: 'docs-sub-label', text: '用法说明' }),
            el('div', { class: 'docs-usage-text', text: e.usage }),
          ]) : null,
          e.example ? el('div', { class: 'docs-usage' }, [
            el('div', { class: 'docs-sub-label', text: '示例（点击插入）' }),
            el('pre', { class: 'docs-example' }, [el('code', { html: Utils.highlightLua(e.example) })]),
          ]) : null,
          el('div', { class: 'docs-actions' }, [
            el('button', { class: 'btn btn-sm btn-primary docs-insert', text: '插入到编辑器' }),
          ]),
        ]);
        row.addEventListener('click', () => {
          const isOpen = detail.style.display !== 'none';
          detail.style.display = isOpen ? 'none' : 'block';
          row.classList.toggle('open', !isOpen);
        });
        const insertBtn = detail.querySelector('.docs-insert');
        if (insertBtn) insertBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          App.insertSnippet(e.example ? e.example : e.name + '()');
          toast('已插入：' + e.name, 'success', 1200);
        });
        const examplePre = detail.querySelector('.docs-example');
        if (examplePre) examplePre.addEventListener('click', () => App.insertSnippet(e.example));
        node.appendChild(row);
        node.appendChild(detail);
        list.appendChild(node);
      });
    });
    if (!count) list.appendChild(el('div', { class: 'search-empty', text: '无匹配条目' }));
  }

  /* ===== Settings ===== */
  function openSettings() {
    const s = Storage.getSettings();
    const body = el('div', {});
    body.appendChild(settingRow('主题', themeField('theme', s.theme)));
    body.appendChild(settingRow('编辑区字号', rangeField('fontSize', 11, 30, 1, s.fontSize)));
    body.appendChild(settingRow('编辑区行距', rangeField('lineHeight', 1.2, 2.4, 0.1, s.lineHeight)));
    body.appendChild(settingRow('缩进宽度', rangeField('tabSize', 1, 8, 1, s.tabSize)));
    body.appendChild(settingRow('使用制表符', switchField('useTabs', s.useTabs)));
    body.appendChild(settingRow('自动换行', switchField('wordWrap', s.wordWrap)));
    body.appendChild(settingRow('显示行号', switchField('showLineNumbers', s.showLineNumbers)));
    body.appendChild(settingRow('高亮当前行', switchField('highlightActiveLine', s.highlightActiveLine)));
    body.appendChild(settingRow('自动保存', switchField('autosave', s.autosave)));
    body.appendChild(settingRow('Vim 编辑模式', switchField('vimMode', s.vimMode)));
    body.appendChild(el('div', { class: 'form-group', style: 'margin-top:14px;' }, [
      el('button', { class: 'btn btn-danger', text: '清空工作区状态', onclick: () => clearWorkspace() }),
      el('span', { text: '  清除已打开项目/标签/浮窗位置（不影响磁盘文件）', style: 'font-size:11px;color:var(--text-muted);' }),
    ]));
    showModal({
      title: '设置', size: 'modal-md', body, okText: '应用', cancelText: '关闭',
      onOk: () => {
        const vals = readFields(body);
        Object.keys(vals).forEach(k => Storage.setSetting(k, vals[k]));
        App.applySettings();
        toast('设置已应用', 'success', 1400);
      },
    });
  }
  function settingRow(label, control) { return el('div', { class: 'modal-row' }, [el('label', { text: label }), control]); }
  // 自定义主题下拉框（带色板预览）
  const THEMES = [
    { value: 'dark', label: '暗色（默认）', color: '#12121c' },
    { value: 'light', label: '浅色', color: '#edeef4' },
    { value: 'dracula', label: 'Dracula', color: '#282a36' },
    { value: 'nord', label: 'Nord', color: '#2e3440' },
    { value: 'monokai', label: 'Monokai', color: '#272822' },
    { value: 'solarized-dark', label: 'Solarized Dark', color: '#00212b' },
    { value: 'gruvbox', label: 'Gruvbox', color: '#282828' },
  ];
  function themeField(key, value) {
    const wrap = el('div', { class: 'cs-select' });
    const cur = THEMES.find(t => t.value === value) || THEMES[0];
    const btn = el('button', { type: 'button', class: 'cs-select-btn' }, [
      el('span', { class: 'cs-dot', style: 'background:' + cur.color }),
      el('span', { class: 'cs-label', text: cur.label }),
      el('span', { class: 'cs-arrow', text: '▾' }),
    ]);
    const pop = el('div', { class: 'cs-pop' });
    THEMES.forEach(t => {
      const opt = el('div', { class: 'cs-opt' + (t.value === value ? ' active' : '') }, [
        el('span', { class: 'cs-dot', style: 'background:' + t.color }),
        el('span', { class: 'cs-opt-label', text: t.label }),
      ]);
      opt.addEventListener('click', () => {
        wrap.dataset.value = t.value;
        btn.querySelector('.cs-dot').style.background = t.color;
        btn.querySelector('.cs-label').textContent = t.label;
        pop.querySelectorAll('.cs-opt').forEach(o => o.classList.toggle('active', o === opt));
        hide();
      });
      pop.appendChild(opt);
    });
    function show() { pop.classList.add('open'); wrap.classList.add('open'); }
    function hide() { pop.classList.remove('open'); wrap.classList.remove('open'); }
    btn.addEventListener('click', (e) => { e.stopPropagation(); pop.classList.contains('open') ? hide() : show(); });
    document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) hide(); });
    wrap.dataset.key = key;
    wrap.dataset.value = value;
    wrap.appendChild(btn);
    wrap.appendChild(pop);
    return wrap;
  }
  function rangeField(key, min, max, step, value) {
    const wrap = el('span', { style: 'display:inline-flex;align-items:center;gap:8px;' });
    const r = el('input', { type: 'range', min, max, step, value }); r.dataset.key = key;
    const lbl = el('span', { text: String(value), style: 'font-family:var(--font-mono);font-size:11px;color:var(--text-muted);min-width:28px;text-align:right;' });
    r.addEventListener('input', () => { lbl.textContent = r.value; });
    wrap.appendChild(r); wrap.appendChild(lbl); return wrap;
  }
  function switchField(key, value) {
    const sw = el('label', { class: 'switch' }, [el('input', { type: 'checkbox' }), el('span', { class: 'slider' })]);
    sw.querySelector('input').checked = !!value; sw.querySelector('input').dataset.key = key; return sw;
  }
  function readFields(body) {
    const vals = {};
    body.querySelectorAll('[data-key]').forEach(node => {
      const k = node.dataset.key;
      if (node.dataset.value !== undefined) vals[k] = node.dataset.value; // 自定义下拉组件
      else vals[k] = node.type === 'checkbox' ? node.checked : node.value;
    });
    vals.fontSize = parseInt(vals.fontSize, 10) || 18;
    vals.lineHeight = parseFloat(vals.lineHeight) || 1.6;
    vals.tabSize = parseInt(vals.tabSize, 10) || 2;
    return vals;
  }
  function clearWorkspace() {
    confirmDialog({ title: '清空工作区状态', message: '将清除已打开项目、标签与浮窗位置（不影响磁盘文件），确定？', okText: '清空', danger: true }).then(ok => {
      if (!ok) return;
      Storage.clearAll();
      location.reload();
    });
  }

  /* ===== Shortcuts & About ===== */
  function showShortcuts() {
    const rows = [
      ['文件', ''], ['Ctrl+O', '打开文件夹'], ['Ctrl+N', '新建文件'], ['Ctrl+S', '保存'], ['Ctrl+Shift+S', '另存为'], ['Ctrl+W', '关闭标签'],
      ['编辑', ''], ['Ctrl+/', '注释 / 取消注释'], ['Ctrl+Shift+I', '格式化代码'], ['Ctrl+G', '跳转到行'], ['Ctrl+Shift+K', '删除当前行'], ['Ctrl+Shift+D', '复制当前行'], ['Shift+Alt+↑ / ↓', '上移 / 下移当前行'], ['F12', '跳转到定义'], ['Shift+F12', '查找引用'], ['Ctrl+点击', '跳转到定义'],
      ['运行', ''], ['F5', '运行当前文件'],
      ['视图', ''], ['Ctrl+K', '命令面板'], ['Ctrl+Shift+F', '跨文件搜索'], ['Alt+E', '资源管理器'], ['Alt+R', '控制台'], ['Alt+S', '设置'], ['F1', '快捷键大全'],
      ['Vim 模式', ''], ['Esc', '进入普通模式（Normal）'], ['i / a / o', '进入插入模式（Insert）'], ['h / j / k / l', '左 / 下 / 上 / 右移动光标'], ['w / b / e', '按词移动（前 / 后 / 词尾）'], ['0 / $ / ^', '行首 / 行尾 / 首个非空字符'], ['x / dd / dw', '删除字符 / 删除行 / 删除词'], ['yy / p / P', '复制行 / 粘贴（后 / 前）'], ['u / Ctrl+R', '撤销 / 重做'], ['gg / G', '跳到文件首 / 文件尾'], ['/ 或 ?', '搜索（n / N 下一个 / 上一个）'], ['v / V', '字符选择 / 行选择'], ['y / d / c', '复制 / 删除 / 修改选中区域'], [':w / :q / :wq', '保存 / 退出 / 保存并退出'],
      ['资源管理器', ''], ['右键', '上下文菜单'], ['双击文件名', '重命名'], ['中键点击标签', '关闭标签'],
    ];
    const body = el('div', {});
    rows.forEach(([k, v]) => {
      if (!v) { body.appendChild(el('div', { class: 'shortcut-section', text: k })); return; }
      body.appendChild(el('div', { style: 'display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);' }, [
        el('span', { text: v }), el('span', { html: '<kbd>' + escapeHtml(k) + '</kbd>' }),
      ]));
    });
    showModal({ title: '快捷键大全', size: 'modal-sm', body, okText: '知道了', onOk: () => true });
  }
  function showAbout() {
    const body = el('div', { style: 'text-align:center;padding:8px 0;' }, [
      el('div', { style: 'font-family:var(--font-display);font-size:24px;font-weight:700;color:var(--accent);margin-bottom:6px;', text: 'ILua' }),
      el('div', { style: 'color:var(--text-secondary);margin-bottom:14px;', text: 'ILua · v0.1.0' }),
      el('div', { style: 'color:var(--text-muted);font-size:12px;line-height:1.7;', text: '桌面端 Lua IDE：多项目资源管理、语法高亮、代码大纲、片段库、标准库文档，并由 Fengari 提供浏览器内 Lua 5.3 运行时。' }),
      el('div', { style: 'color:var(--text-muted);font-size:11px;margin-top:14px;', text: 'UI 风格致敬 Iwrite · Tauri 桌面打包 · 文件直接读写磁盘' }),
    ]);
    showModal({ title: '关于', size: 'modal-sm', body, okText: '关闭', onOk: () => true });
  }

  global.UI = {
    renderFileTree, renderTabs, renderBreadcrumb, renderOutline, scheduleOutline,
    consoleLog, clearConsole, getErrorCount, gotoLine,
    initFloatingPanels, togglePanel, toggleExplorerFloat,
    initSearch, toggleSearch, initSearchEvents,
    initSnippets, initDocs,
    renderRuntime,
    openSettings, showShortcuts, showAbout,
    showTreeContextMenu, showRootContextMenu,
  };
  document.addEventListener('DOMContentLoaded', initSearchEvents);
})(window);
