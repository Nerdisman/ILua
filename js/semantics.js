/* ============================================================
   ILua — semantics.js
   轻量级 Lua 语义分析（规则式、尽力而为，无真实语法树）：
   · 符号表：函数 / 模块方法 / 局部变量 + 块作用域范围
   · 跳转到定义：Ctrl+Click · F12 · 编辑器右键菜单
   · 查找引用：Shift+F12（控制台输出，点击行可跳转）
   · 悬停信息：标准库签名 / 符号定义位置（供编辑器 tooltip）
   · 未使用局部变量诊断（供 app.js 诊断管线）
   · 补全增强：作用域内符号（供 editor-setup 补全）
   依赖 Utils / App / UI；需在 app.js、ui.js 之后加载。
   ============================================================ */
(function (global) {
  'use strict';

  const { toast, escapeRegExp } = Utils;

  const WORDS_RE = /[A-Za-z_][A-Za-z0-9_]*/g;

  const stripLine = s => s
    .replace(/--.*$/, '')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/\[(=*)\[[\s\S]*?\]\1\]/g, '""');

  /* ===== 符号分析（带缓存） ===== */
  let cacheText = null, cacheResult = null;
  function analyzeCached(text) {
    if (text === cacheText && cacheResult) return cacheResult;
    cacheText = text;
    cacheResult = analyze(text);
    return cacheResult;
  }

  function analyze(text) {
    const lines = text.split('\n');
    const symbols = [];
    let depth = 0;

    const openersOf = code => {
      const words = code.match(WORDS_RE) || [];
      let n = 0, sawLoop = false;
      for (const w of words) {
        if (w === 'for' || w === 'while') { n++; sawLoop = true; }
        else if (w === 'function' || w === 'if' || w === 'repeat') n++;
        else if (w === 'do') { if (!sawLoop) n++; }
      }
      return n;
    };
    const closersOf = code =>
      (code.match(/\bend\b/g) || []).length + (/\buntil\b/.test(code) ? 1 : 0);
    const closeBlock = line => {
      // 关闭当前深度的一个块：声明于该深度、尚未闭合的符号作用域结束于此
      for (const s of symbols) if (s.scopeEnd == null && s.depth === depth) s.scopeEnd = line;
      depth = Math.max(0, depth - 1);
    };

    const funcRe = /^(?:local\s+)?function\s+([A-Za-z_][A-Za-z0-9_.]*(?::[A-Za-z_][A-Za-z0-9_]*)?)\s*\(/;
    const assignFuncRe = /^\s*([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(?:local\s+)?function\b/;
    const localRe = /^\s*local\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)(?:\s*=|\s*$)/;

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const trimmed = stripLine(lines[i]).trim();
      // 1) 先闭合（end / until）
      const closes = closersOf(trimmed);
      for (let c = 0; c < closes; c++) closeBlock(lineNo);
      // 2) 声明符号
      let m = funcRe.exec(trimmed);
      if (m) {
        const full = m[1];
        symbols.push({ name: full.split(/[.:]/).pop(), full, kind: 'func', line: lineNo, depth, scopeEnd: null });
      } else if ((m = assignFuncRe.exec(trimmed))) {
        const full = m[1];
        symbols.push({ name: full.split(/[.:]/).pop(), full, kind: 'field', line: lineNo, depth, scopeEnd: null });
      } else if (!/^\s*local\s+function\b/.test(trimmed) && (m = localRe.exec(trimmed))) {
        m[1].split(',').map(s => s.trim()).filter(Boolean).forEach(name => {
          if (name !== 'self') symbols.push({ name, full: name, kind: 'local', line: lineNo, depth, scopeEnd: null });
        });
      }
      // 3) 再开块
      depth += openersOf(trimmed);
    }
    return { symbols, lines };
  }

  /* ===== 标识符定位（支持 a.b / obj:m 链） ===== */
  function chainAt(doc, pos) {
    const line = doc.lineAt(pos);
    const text = line.text;
    let start = pos - line.from, end = pos - line.from;
    while (start > 0 && /[A-Za-z0-9_.:]/.test(text[start - 1])) start--;
    while (end < text.length && /[A-Za-z0-9_.:]/.test(text[end])) end++;
    const word = text.slice(start, end);
    if (!word || !/[A-Za-z_]/.test(word[0])) return null;
    return { from: line.from + start, to: line.from + end, word };
  }

  function findSymbol(text, word, posLine) {
    const { symbols } = analyzeCached(text);
    const inScope = s => s.line <= posLine && (s.scopeEnd == null || posLine <= s.scopeEnd);
    let sym = symbols.find(s => s.full === word && inScope(s));
    if (!sym) {
      const cands = symbols.filter(s => s.name === word && inScope(s));
      sym = cands.sort((a, b) => b.line - a.line)[0] || null;
    }
    return sym;
  }

  /* ===== 悬停信息 ===== */
  function hoverInfo(view, chain) {
    const doc = view.state.doc;
    const posLine = doc.lineAt(chain.to).number;
    const sym = findSymbol(doc.toString(), chain.word, posLine);
    if (sym) {
      const kindLabel = sym.kind === 'func' ? '函数' : sym.kind === 'field' ? '模块方法' : '局部变量';
      return {
        title: `${kindLabel} ${sym.full}`,
        body: `定义于第 ${sym.line} 行${sym.scopeEnd ? '（作用域至第 ' + sym.scopeEnd + ' 行）' : ''}`,
      };
    }
    const std = (global.CodeMirrorLuaDoc || {})[chain.word];
    if (std) return { title: '标准库 ' + chain.word, body: std };
    return null;
  }

  /* ===== 跳转到定义 ===== */
  function gotoDefinition() {
    const view = App.state && App.state.view;
    if (!view) { toast('请先打开一个文件', 'warning'); return; }
    const pos = view.state.selection.main.head;
    const chain = chainAt(view.state.doc, pos);
    if (!chain) { toast('光标处没有可跳转的标识符', 'info'); return; }
    const posLine = view.state.doc.lineAt(chain.to).number;
    const sym = findSymbol(view.state.doc.toString(), chain.word, posLine);
    if (!sym) {
      const std = (global.CodeMirrorLuaDoc || {})[chain.word];
      if (std) { toast('标准库 · ' + std, 'info', 2600); return; }
      toast('未找到「' + chain.word + '」的定义', 'info');
      return;
    }
    UI.gotoLine(sym.line);
  }

  /* ===== 查找引用 ===== */
  function findReferences() {
    const view = App.state && App.state.view;
    if (!view) { toast('请先打开一个文件', 'warning'); return; }
    const pos = view.state.selection.main.head;
    const chain = chainAt(view.state.doc, pos);
    if (!chain) { toast('光标处没有可检索的标识符', 'info'); return; }
    const doc = view.state.doc;
    const re = new RegExp('\\b' + escapeRegExp(chain.word) + '\\b', 'g');
    const hits = [];
    let m;
    while ((m = re.exec(doc.toString()))) {
      const ln = doc.lineAt(m.index);
      hits.push({ line: ln.number, text: ln.text.trim() });
    }
    if (!hits.length) { toast('未找到引用', 'info'); return; }
    UI.consoleLog(`◉ 引用 ${chain.word}：${hits.length} 处`, 'sys');
    hits.forEach(h => {
      UI.consoleLog(`第 ${h.line} 行  ${h.text.slice(0, 90)}`, 'out', () => UI.gotoLine(h.line));
    });
  }

  /* ===== 未使用局部变量（尽力而为） ===== */
  function unusedLocals(text) {
    const lines = text.split('\n');
    const decls = [];
    const localRe = /^\s*local\s+([A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)(?:\s*=|\s*$)/;
    for (let i = 0; i < lines.length; i++) {
      const code = stripLine(lines[i]);
      if (/^\s*local\s+function\b/.test(code)) continue;
      const m = localRe.exec(code.trim());
      if (m) m[1].split(',').map(s => s.trim()).filter(Boolean).forEach(name => decls.push({ name, line: i + 1 }));
    }
    const out = [];
    for (const d of decls) {
      const re = new RegExp('\\b' + escapeRegExp(d.name) + '\\b', 'g');
      let count = 0;
      for (let i = 0; i < lines.length && count === 0; i++) {
        if (i + 1 === d.line) continue;
        re.lastIndex = 0;
        let mm;
        while ((mm = re.exec(stripLine(lines[i])))) count++;
      }
      if (count === 0) out.push({ line: d.line, msg: '未使用的局部变量 ' + d.name });
    }
    return out;
  }

  /* ===== 补全增强：作用域内符号 ===== */
  function completionFor(text, pos) {
    const posLine = text.slice(0, pos).split('\n').length;
    const { symbols } = analyzeCached(text);
    const out = [];
    const seen = new Set();
    symbols.forEach(s => {
      if (s.line <= posLine && (s.scopeEnd == null || posLine <= s.scopeEnd)) {
        if (seen.has(s.name)) return;
        seen.add(s.name);
        out.push({
          label: s.name,
          type: s.kind === 'func' ? 'function' : s.kind === 'field' ? 'property' : 'variable',
          detail: `第 ${s.line} 行`,
        });
      }
    });
    return out;
  }

  /* ===== 事件接线 ===== */
  function init() {
    // Ctrl / ⌘ + 点击跳转定义
    document.addEventListener('mousedown', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target.closest && e.target.closest('.cm-content');
      const view = App.state && App.state.view;
      if (!target || !view) return;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return;
      const chain = chainAt(view.state.doc, pos);
      if (!chain) return;
      const posLine = view.state.doc.lineAt(chain.to).number;
      const sym = findSymbol(view.state.doc.toString(), chain.word, posLine);
      if (sym) {
        e.preventDefault();
        UI.gotoLine(sym.line);
      }
    });
  }

  global.Semantics = {
    init, analyze, analyzeCached, chainAt, findSymbol, hoverInfo,
    gotoDefinition, findReferences, unusedLocals, completionFor,
  };
})(window);
