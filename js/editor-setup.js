/* ============================================================
   ILua — editor-setup.js (ES module entry)
   Assembles CodeMirror 6 (via CDN import map) with a custom Lua
   language mode (StreamLanguage tokenizer), a token-tag highlight
   style bound to CSS variables, Lua autocomplete, and Vim support.
   Exposes window.CodeMirror for the classic app scripts.
   ============================================================ */
import { EditorState, Compartment, Prec } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, placeholder,
  hoverTooltip,
} from '@codemirror/view';
import {
  bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit,
  StreamLanguage, syntaxHighlighting, defaultHighlightStyle, HighlightStyle,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import {
  autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap,
  completeFromList, completeAnyWord, CompletionContext,
} from '@codemirror/autocomplete';
import { vim } from '@replit/codemirror-vim';

/* ============================================================
   Vim 编辑模式
   ============================================================ */
// status: true 启用编辑器底部的 --NORMAL-- / --INSERT-- 模式指示条
const vimExtension = vim({ status: true });

/* ============================================================
   Lua language — custom StreamParser
   Token names map to standard legacy tags via StreamLanguage:
     keyword / atom / number / string / comment / variable /
     def (function name) / builtin / operator / bracket / punctuation
   ============================================================ */
const KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'for', 'function',
  'goto', 'if', 'in', 'local', 'not', 'or', 'repeat', 'return', 'then',
  'until', 'while',
]);
const ATOMS = new Set(['nil', 'true', 'false']);
const BUILTINS = new Set([
  'print', 'type', 'tonumber', 'tostring', 'pairs', 'ipairs', 'next',
  'select', 'error', 'assert', 'pcall', 'xpcall', 'setmetatable',
  'getmetatable', 'rawget', 'rawset', 'rawequal', 'rawlen', 'require',
  'load', 'loadstring', 'loadfile', 'dofile', 'unpack', 'collectgarbage',
  'getfenv', 'setfenv', 'arg', '_G', '_VERSION', 'self',
]);
const LIBS = new Set([
  'string', 'table', 'math', 'io', 'os', 'coroutine', 'package', 'debug', 'utf8',
]);

function matchLongOpen(stream) {
  // matches [[ , [=[ , [==[ ... returns level (count of '=') or -1
  const m = stream.match(/^\[(=*)\[/, true);
  return m ? m[1].length : -1;
}
function makeClose(level) { return ']' + '='.repeat(level) + ']'; }

function readLong(stream, state) {
  const kind = state.inLong.kind;
  const close = state.inLong.close;
  if (stream.skipTo(close)) {
    stream.match(close, true);
    state.inLong = null;
  } else {
    stream.skipToEnd();
  }
  return kind;
}

const luaParser = {
  name: 'lua',
  startState() {
    return { inLong: null, expectFunc: false, indent: 0, lastTok: null };
  },
  copyState(s) {
    return {
      inLong: s.inLong ? { close: s.inLong.close, kind: s.inLong.kind } : null,
      expectFunc: s.expectFunc,
      indent: s.indent,
      lastTok: s.lastTok,
    };
  },
  token(stream, state) {
    if (state.inLong) return readLong(stream, state);
    if (stream.eatSpace()) return null;

    const ch = stream.next();

    // Comments (-- line, --[[ block ])
    if (ch === '-' && stream.peek() === '-') {
      stream.next();
      if (stream.peek() === '[') {
        const level = matchLongOpen(stream);
        if (level >= 0) {
          state.inLong = { close: makeClose(level), kind: 'comment' };
          stream.eat('\n');
          return readLong(stream, state);
        }
      }
      stream.skipToEnd();
      state.lastTok = 'comment';
      return 'comment';
    }

    // Long strings ([[ ... ]], [=[ ... ]=])
    if (ch === '[') {
      stream.backUp(1);
      const level = matchLongOpen(stream);
      if (level >= 0) {
        state.inLong = { close: makeClose(level), kind: 'string' };
        stream.eat('\n');
        return readLong(stream, state);
      }
      stream.next(); // consume the '[' (array index)
      state.lastTok = 'bracket';
      state.indent++;
      return 'bracket';
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let escaped = false;
      while (!stream.eol()) {
        const c = stream.next();
        if (escaped) { escaped = false; continue; }
        if (c === '\\') { escaped = true; continue; }
        if (c === quote) break;
      }
      state.lastTok = 'string';
      return 'string';
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(stream.peek() || ''))) {
      if (ch === '0' && /[xX]/.test(stream.peek() || '')) {
        stream.next();
        stream.eatWhile(/[0-9a-fA-F]/);
        if (stream.peek() === '.') { stream.next(); stream.eatWhile(/[0-9a-fA-F]/); }
        if (/[pP]/.test(stream.peek() || '')) {
          stream.next();
          if (/[+-]/.test(stream.peek() || '')) stream.next();
          stream.eatWhile(/[0-9]/);
        }
      } else {
        stream.eatWhile(/[0-9]/);
        if (stream.peek() === '.') { stream.next(); stream.eatWhile(/[0-9]/); }
        if (/[eE]/.test(stream.peek() || '')) {
          stream.next();
          if (/[+-]/.test(stream.peek() || '')) stream.next();
          stream.eatWhile(/[0-9]/);
        }
      }
      state.lastTok = 'number';
      return 'number';
    }

    // Identifiers / keywords
    if (/[A-Za-z_]/.test(ch)) {
      stream.eatWhile(/[A-Za-z0-9_]/);
      const word = stream.current();
      if (KEYWORDS.has(word)) {
        if (word === 'function') state.expectFunc = true;
        state.lastTok = 'keyword';
        // block openers increase indent
        if (word === 'then' || word === 'do' || word === 'function' || word === 'repeat') state.indent++;
        return 'keyword';
      }
      if (ATOMS.has(word)) { state.lastTok = 'atom'; return 'atom'; }
      if (BUILTINS.has(word)) { state.lastTok = 'builtin'; return 'builtin'; }
      if (LIBS.has(word)) { state.lastTok = 'builtin'; return 'builtin'; }
      if (state.expectFunc) {
        state.expectFunc = false;
        state.lastTok = 'def';
        return 'def';
      }
      state.lastTok = 'variable';
      return 'variable';
    }

    // Brackets
    if ('()[]{}'.includes(ch)) {
      if ('([{'.includes(ch)) state.indent++;
      else state.indent = Math.max(0, state.indent - 1);
      state.lastTok = 'bracket';
      return 'bracket';
    }

    // Punctuation
    if (';:,'.includes(ch)) {
      if (ch === ':' && stream.peek() === ':') stream.next(); // :: label ::
      state.lastTok = 'punctuation';
      return 'punctuation';
    }

    // Operators (multi-char)
    if ('+-*/%^#=<>~.'.includes(ch)) {
      const p = stream.peek();
      if (ch === '.' && p === '.') { stream.next(); if (stream.peek() === '.') stream.next(); }
      else if (ch === '=' && p === '=') stream.next();
      else if (ch === '~' && p === '=') stream.next();
      else if (ch === '<' && p === '=') stream.next();
      else if (ch === '>' && p === '=') stream.next();
      else if (ch === '/' && p === '/') stream.next();
      state.lastTok = 'operator';
      return 'operator';
    }

    // Unknown
    state.lastTok = null;
    return null;
  },
  blankLine(state) { /* keep inLong across blank lines */ },
  indent(state, textAfter, cx) {
    let level = state.indent || 0;
    if (/^\s*(end|until)\b/.test(textAfter)) level = Math.max(0, level - 1);
    else if (/^\s*(else|elseif)\b/.test(textAfter)) level = Math.max(0, level - 1);
    // dedent closers for brackets are handled by indentation context
    return level * (cx.unit || 2);
  },
  languageData: {
    commentTokens: { line: '--', block: { open: '--[[', close: ']]' } },
    indentOnInput: /^\s*(end|else|elseif|until|\)|\}|\])\b/,
    wordChars: /[A-Za-z0-9_]/,
  },
};

const luaLanguage = StreamLanguage.define(luaParser);

/* ============================================================
   Highlight style — bind legacy tags to tok-* CSS classes
   (colours driven by CSS variables, theme-aware)
   ============================================================ */
const luaHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, class: 'tok-keyword' },
  { tag: [tags.atom, tags.bool, tags.null], class: 'tok-builtin' },
  { tag: tags.number, class: 'tok-number' },
  { tag: [tags.string, tags.special(tags.string)], class: 'tok-string' },
  { tag: tags.comment, class: 'tok-comment' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.variableName)], class: 'tok-function' },
  { tag: tags.standard(tags.variableName), class: 'tok-builtin' },
  { tag: tags.variableName, class: 'tok-variable' },
  { tag: tags.propertyName, class: 'tok-variable' },
  { tag: tags.constant(tags.variableName), class: 'tok-constant' },
  { tag: tags.local(tags.variableName), class: 'tok-variable' },
  { tag: tags.operator, class: 'tok-operator' },
  { tag: tags.punctuation, class: 'tok-bracket' },
  { tag: tags.bracket, class: 'tok-bracket' },
  { tag: tags.meta, class: 'tok-comment' },
]);

/* ============================================================
   Lua autocomplete
   ============================================================ */
const LUA_COMPLETIONS = [
  ...[...KEYWORDS].map(w => ({ label: w, type: 'keyword' })),
  ...[...ATOMS].map(w => ({ label: w, type: 'constant', detail: 'atom' })),
  ...[...BUILTINS].map(w => ({ label: w, type: 'function', detail: 'builtin' })),
  ...[...LIBS].map(w => ({ label: w, type: 'namespace', detail: 'standard library' })),
];

const LUA_DOC = {
  print: 'print(...)',
  type: 'type(v)',
  pairs: 'pairs(t)',
  ipairs: 'ipairs(t)',
  tostring: 'tostring(v)',
  tonumber: 'tonumber(e, base)',
  setmetatable: 'setmetatable(t, mt)',
  getmetatable: 'getmetatable(t)',
  pcall: 'pcall(f, ...)',
  xpcall: 'xpcall(f, handler, ...)',
  require: 'require(modname)',
  error: 'error(msg, level)',
  assert: 'assert(v, msg)',
  select: 'select(n, ...)',
  string: 'string.* (string library)',
  table: 'table.* (table library)',
  math: 'math.* (math library)',
  io: 'io.* (I/O library)',
  os: 'os.* (OS library)',
  coroutine: 'coroutine.* (coroutine library)',
};
LUA_COMPLETIONS.forEach(c => {
  if (LUA_DOC[c.label]) c.info = LUA_DOC[c.label];
});

function luaCompletionSource(context) {
  const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_.:]*/);
  if (!word && !context.explicit) return null;
  const from = word ? word.from : context.pos;
  const options = LUA_COMPLETIONS.slice();
  // 语义补全：当前作用域内声明的函数 / 局部变量 / 模块方法
  if (window.Semantics && context.state.doc.length > 0) {
    const extra = window.Semantics.completionFor(context.state.doc.toString(), context.pos);
    const seen = new Set(options.map(o => o.label));
    extra.forEach(o => {
      if (!seen.has(o.label)) { options.push(o); seen.add(o.label); }
    });
  }
  return {
    from,
    options,
    validFor: /^[A-Za-z_][A-Za-z0-9_.:]*$/,
  };
}

const luaCompletion = autocompletion({
  override: [luaCompletionSource, completeAnyWord],
  defaultKeymap: true,
  closeOnBlur: true,
  activateOnTyping: true,
});

/* ============================================================
   悬停提示 — 标准库签名 / 符号定义信息（语义级）
   ============================================================ */
const luaHover = hoverTooltip((view, pos) => {
  if (!window.Semantics) return null;
  const chain = window.Semantics.chainAt(view.state.doc, pos);
  if (!chain) return null;
  const info = window.Semantics.hoverInfo(view, chain);
  if (!info) return null;
  return {
    pos: chain.from,
    end: chain.to,
    above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-hover-doc';
      const t = document.createElement('div');
      t.className = 'cm-hover-title';
      t.textContent = info.title;
      dom.appendChild(t);
      if (info.body) {
        const b = document.createElement('pre');
        b.className = 'cm-hover-body';
        b.textContent = info.body;
        dom.appendChild(b);
      }
      return { dom };
    },
  };
});

/* ============================================================
   Expose to classic scripts
   ============================================================ */
try {
  window.CodeMirror = {
    EditorState, Compartment, Prec,
    EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
    highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, placeholder,
    bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit,
    StreamLanguage, syntaxHighlighting, defaultHighlightStyle, HighlightStyle,
    defaultKeymap, history, historyKeymap, indentWithTab,
    searchKeymap, highlightSelectionMatches,
    autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap,
    completeFromList, completeAnyWord, CompletionContext,
    luaLanguage, luaHighlightStyle, luaCompletion, luaHover,
    hoverTooltip,
    vimExtension,
    tags,
  };
  // 标准库签名表：供悬停提示 / 跳转定义兜底使用
  window.CodeMirrorLuaDoc = LUA_DOC;
  // Vim support is optional; loaded only if a compatible @replit/codemirror-vim
  // is present on window.CodeMirrorVim (not bundled by default to avoid
  // version-mismatch with @codemirror/view).
  window.CodeMirrorVim = window.CodeMirrorVim || null;
  window.dispatchEvent(new CustomEvent('ilua-editor-ready'));
} catch (e) {
  console.error('ILua editor setup failed:', e);
  window.dispatchEvent(new CustomEvent('ilua-editor-error', { detail: String(e && e.message || e) }));
}
