/* ============================================================
   ILua — git.js
   Git visualization panel. Talks to the Rust backend (system git CLI)
   on desktop. In browser mode (no __TAURI__) the panel shows a hint.
   Exposes window.Git with refresh/init/open.
   Depends on Utils, Storage, App.
   ============================================================ */
(function (global) {
  'use strict';
  const { $, el, toast, confirmDialog } = Utils;

  const isDesktop = () => !!(global.__TAURI__ && global.__TAURI__.core);
  const invoke = (cmd, args) => global.__TAURI__.core.invoke(cmd, args || {});

  let repo = null;   // current repo root path
  let status = null; // last GitStatus
  let commits = [];  // last GitLogEntry[]
  let diffPath = null;
  let diffStaged = false;

  // ---- repo root resolution: prefer the root containing the active file ----
  function resolveRepo() {
    const roots = Storage.getRoots();
    if (!roots.length) return null;
    const active = (App.state && App.state.activePath) || '';
    const norm = p => String(p).replace(/\\/g, '/');
    const a = norm(active);
    let pick = roots.find(r => a.startsWith(norm(r.path) + '/')) || roots.find(r => a === norm(r.path));
    return (pick || roots[0]).path;
  }

  let refreshTimer = null;

  async function refresh() {
    const panel = $('#git-body');
    if (!panel) return;
    if (!isDesktop()) {
      panel.innerHTML = '';
      panel.appendChild(el('div', { class: 'git-empty', text: 'Git 面板需要桌面端（Tauri）环境，浏览器预览暂不支持。' }));
      return;
    }
    // 防抖：合并打开/关闭期间的连续刷新
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshNow(panel); }, 40);
  }

  async function refreshNow(panel) {
    repo = resolveRepo();
    const repoLabel = $('#git-repo-label');
    if (repoLabel) repoLabel.textContent = repo ? repo.split(/[\\/]/).filter(Boolean).pop() : '未打开项目';

    if (!repo) {
      renderEmpty('打开一个文件夹后，可在此查看与提交 Git 变更。');
      updateBranchUI(null);
      return;
    }
    try {
      status = await invoke('git_status', { repo });
      if (!status.is_repo) {
        renderEmpty('当前文件夹还不是 Git 仓库。');
        renderInitBar();
        updateBranchUI(null);
        $('#git-commits').innerHTML = '';
        return;
      }
      renderStatus();
      updateBranchUI(status);
      // 提交历史延迟加载，避免面板打开时被 git log 阻塞
      setTimeout(() => loadCommits(), 120);
    } catch (e) {
      renderEmpty('Git 调用失败：' + (e && e.message || e));
    }
  }

  async function loadCommits() {
    if (!repo) return;
    try {
      commits = await invoke('git_log', { repo, count: 20 });
      renderCommits();
    } catch (_) {
      commits = [];
      renderCommits();
    }
  }

  function updateBranchUI(s) {
    const b1 = $('#git-branch');
    if (b1) b1.textContent = s ? s.branch : '—';
    const b2 = $('#git-branch-sub');
    if (b2) {
      if (!s) { b2.textContent = ''; return; }
      const parts = [];
      if (s.ahead > 0) parts.push(`↑${s.ahead}`);
      if (s.behind > 0) parts.push(`↓${s.behind}`);
      b2.textContent = parts.join(' ');
    }
  }

  function renderEmpty(msg) {
    const panel = $('#git-body');
    panel.innerHTML = '';
    panel.appendChild(el('div', { class: 'git-empty', text: msg }));
    const initBar = $('#git-init-wrap');
    if (initBar) initBar.innerHTML = '';
  }

  function renderInitBar() {
    const wrap = $('#git-init-wrap');
    if (!wrap) return;
    wrap.innerHTML = '';
    wrap.appendChild(el('button', { class: 'btn btn-sm btn-primary', text: '在此初始化 Git 仓库', onclick: initRepo }));
  }

  async function initRepo() {
    if (!repo) return;
    try {
      await invoke('git_init_repo', { repo });
      toast('已初始化 Git 仓库', 'success');
      refresh();
    } catch (e) { toast('初始化失败：' + (e && e.message || e), 'error'); }
  }

  // status letters -> human label + sort priority
  const STAGE_LABELS = { M: 'M 修改', A: 'A 新增', D: 'D 删除', R: 'R 重命名', C: 'C 复制', T: 'T 类型' };
  function statusLabel(item) {
    const ch = item.index !== ' ' ? item.index : item.worktree;
    return STAGE_LABELS[ch] || (ch === '?' ? 'U 未跟踪' : 'M 修改');
  }

  function renderStatus() {
    const panel = $('#git-body');
    panel.innerHTML = '';
    if (!status) return;

    // --- staged ---
    panel.appendChild(sectionTitle('已暂存', status.staged.length, 'green'));
    if (!status.staged.length) panel.appendChild(el('div', { class: 'git-none', text: '无' }));
    status.staged.forEach(item => panel.appendChild(fileRow(item, 'staged')));

    // --- unstaged ---
    panel.appendChild(sectionTitle('未暂存', status.unstaged.length, 'amber'));
    if (!status.unstaged.length) panel.appendChild(el('div', { class: 'git-none', text: '无' }));
    status.unstaged.forEach(item => panel.appendChild(fileRow(item, 'unstaged')));

    // --- untracked ---
    panel.appendChild(sectionTitle('未跟踪', status.untracked.length, 'blue'));
    if (!status.untracked.length) panel.appendChild(el('div', { class: 'git-none', text: '无' }));
    status.untracked.forEach(item => panel.appendChild(fileRow(item, 'untracked')));

    // --- commit area ---
    const commitWrap = el('div', { class: 'git-commit-area' }, [
      el('textarea', { class: 'form-control git-commit-input', id: 'git-commit-input', rows: 2, placeholder: '提交信息（message）' }),
      el('div', { class: 'git-commit-row' }, [
        el('button', { class: 'btn btn-sm btn-primary', text: '提交' + (status.staged.length ? ` ${status.staged.length} 个文件` : ''), onclick: doCommit }),
        el('span', { class: 'git-commit-hint', text: '先暂存文件，再填写信息提交' }),
      ]),
    ]);
    panel.appendChild(commitWrap);
  }

  function sectionTitle(text, count, cls) {
    return el('div', { class: 'git-section' }, [
      el('span', { class: 'git-section-label', text }),
      el('span', { class: 'git-section-count ' + cls, text: String(count) }),
    ]);
  }

  function fileRow(item, kind) {
    const row = el('div', { class: 'git-file ' + kind }, [
      el('span', { class: 'git-file-status', text: statusLabel(item) }),
      el('span', { class: 'git-file-path', text: item.orig ? item.orig + ' → ' + item.path : item.path, title: item.path }),
      el('span', { class: 'git-file-actions' }, [
        kind === 'staged'
          ? el('button', { class: 'btn btn-xs', text: '取消暂存', onclick: e => { e.stopPropagation(); unstage(item.path); } })
          : kind === 'unstaged'
            ? el('button', { class: 'btn btn-xs', text: '暂存', onclick: e => { e.stopPropagation(); stage(item.path); } })
            : el('button', { class: 'btn btn-xs', text: '暂存', onclick: e => { e.stopPropagation(); stage(item.path); } }),
        (kind === 'unstaged' || kind === 'untracked')
          ? el('button', { class: 'btn btn-xs btn-danger-ghost', text: '放弃', onclick: e => { e.stopPropagation(); discard(item.path); } })
          : null,
      ]),
    ]);
    row.addEventListener('click', () => showDiff(item.path, kind === 'staged'));
    return row;
  }

  async function stage(path) { try { await invoke('git_add', { repo, paths: [path] }); toast('已暂存 ' + path, 'success'); refresh(); } catch (e) { toast(e && e.message || e, 'error'); } }
  async function unstage(path) { try { await invoke('git_reset', { repo, paths: [path] }); toast('已取消暂存 ' + path, 'success'); refresh(); } catch (e) { toast(e && e.message || e, 'error'); } }
  async function discard(path) {
    const ok = await confirmDialog({ title: '放弃修改', message: `确定放弃 ${path} 的修改？此操作不可撤销。`, okText: '放弃', danger: true });
    if (!ok) return;
    try { await invoke('git_discard', { repo, paths: [path] }); toast('已放弃修改', 'success'); refresh(); } catch (e) { toast(e && e.message || e, 'error'); }
  }

  async function doCommit() {
    const input = $('#git-commit-input');
    const msg = input ? input.value.trim() : '';
    if (!msg) { toast('请填写提交信息', 'warning'); return; }
    try {
      const out = await invoke('git_commit', { repo, message: msg });
      toast('提交成功', 'success');
      if (input) input.value = '';
      refresh();
      return out;
    } catch (e) { toast(e && e.message || e, 'error'); }
  }

  async function showDiff(path, staged) {
    diffPath = path; diffStaged = staged;
    const view = $('#git-diff-view');
    const panel = $('#git-diff');
    if (!view || !panel) return;
    panel.style.display = 'flex';
    const head = $('#git-diff-title');
    if (head) head.textContent = (staged ? '[已暂存] ' : '') + path;
    view.textContent = '加载差异...';
    try {
      const d = await invoke('git_diff', { repo, path, staged });
      if (!d) { view.textContent = '（无差异内容）'; return; }
      view.innerHTML = renderDiff(d);
    } catch (e) { view.textContent = '加载差异失败：' + (e && e.message || e); }
  }
  function closeDiff() {
    const panel = $('#git-diff');
    if (panel) panel.style.display = 'none';
    diffPath = null;
  }
  // naive diff -> colorized HTML lines
  function renderDiff(diffText) {
    const lines = diffText.split('\n');
    const out = lines.map(line => {
      let cls = '';
      if (line.startsWith('+') && !line.startsWith('+++')) cls = 'add';
      else if (line.startsWith('-') && !line.startsWith('---')) cls = 'del';
      else if (line.startsWith('@@')) cls = 'hunk';
      else if (line.startsWith('diff ') || line.startsWith('index ')) cls = 'meta';
      return `<div class="gd-line ${cls}"><span class="gd-text">${Utils.escapeHtml(line)}</span></div>`;
    }).join('');
    return out;
  }

  function renderCommits() {
    const list = $('#git-commits');
    list.innerHTML = '';
    if (!commits.length) {
      list.appendChild(el('div', { class: 'git-none', text: '暂无提交' }));
      return;
    }
    commits.forEach(c => {
      list.appendChild(el('div', { class: 'git-commit' }, [
        el('span', { class: 'git-commit-hash', text: c.hash }),
        el('span', { class: 'git-commit-msg', text: c.message, title: c.message }),
        el('span', { class: 'git-commit-meta', text: `${c.author} · ${c.date}` }),
      ]));
    });
  }

  function open() {
    const panel = $('#float-git');
    if (panel) UI.togglePanel('git', true);
    refresh();
  }

  function init() {
    const openBtn = $('#act-git');
    if (isDesktop()) {
      // wire panel header refresh button
      document.addEventListener('click', e => {
        const rp = e.target.closest('[data-refresh-git]');
        if (rp) refresh();
        const cd = e.target.closest('[data-git-close-diff]');
        if (cd) closeDiff();
      });
    }
  }

  global.Git = { init, refresh, initRepo, open, closeDiff };
})(window);