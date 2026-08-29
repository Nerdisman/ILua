/* ============================================================
   ILua — utils.js
   DOM helpers, toast, modal, command palette, context menu,
   menubar, icons. Classic script (window.Utils).
   ============================================================ */
(function (global) {
  'use strict';

  /* ===== DOM helpers ===== */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'dataset') Object.assign(node.dataset, attrs[k]);
        else if (k.startsWith('on') && typeof attrs[k] === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        } else if (attrs[k] != null) node.setAttribute(k, attrs[k]);
      }
    }
    appendChildren(node, children);
    return node;
  }
  function appendChildren(node, children) {
    if (children == null) return;
    if (Array.isArray(children)) {
      children.forEach(c => {
        if (c == null || c === false) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    } else if (typeof children === 'string') {
      node.textContent = children;
    } else {
      node.appendChild(children);
    }
  }

  function uid(prefix) {
    const d = Date.now().toString(36);
    const r = Math.random().toString(36).slice(2, 8);
    return `${prefix || 'id'}_${d}_${r}`;
  }

  function debounce(fn, ms) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function basename(p) {
    const parts = String(p).replace(/\\/g, '/').split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  }
  function dirname(p) {
    const parts = String(p).replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length <= 1) return '';
    parts.pop();
    return parts.join('/');
  }
  function joinPath(base, name) {
    if (!base) return name;
    return base.replace(/[\\/]+$/, '') + '/' + name;
  }

  /* ===== Icons (Lucide-style linear stroke, currentColor) ===== */
  const ICONS = {
    file: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    folder: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    folderOpen: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.5A2 2 0 0 1 9.2 10.4H20a1 1 0 0 1 1 1.2l-1.1 5A2 2 0 0 1 18 18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/></svg>',
    chevron: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    close: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
    play: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l14 8-14 8z"/></svg>',
    save: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/></svg>',
    plus: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
    trash: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>',
    rename: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    search: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>',
    copy: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    download: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
    command: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l6-6-6-6M12 19h8"/></svg>',
    folderPlus: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6M9 14h6"/></svg>',
    fileNew: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    saveAs: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/></svg>',
    closeAll: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 9l6 6M15 9l-6 6"/></svg>',
    format: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M3 12h12M3 18h18"/></svg>',
    comment: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8"/></svg>',
    gotoLine: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h13M3 6h13M3 18h13M19 8l5 4-5 4"/></svg>',
    deleteLine: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 4h4M6 7l1 13h10l1-13"/></svg>',
    duplicate: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    moveUp: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    moveDown: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
    definition: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
    references: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
    eye: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    terminal: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l6-6-6-6M12 19h8"/></svg>',
    snippets: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.1 2.1-2-2z"/></svg>',
    book: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
    activity: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7.3l8.7 5 8.7-5M12 22V12"/></svg>',
    gitBranch: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 9v6M18 9a4 4 0 0 1-4 4H9"/></svg>',
    code: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/></svg>',
    palette: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a1 1 0 0 1 0-2h2a2.5 2.5 0 0 0 0-5H9.5a1 1 0 0 1 0-2H12a9 9 0 0 1 0 2"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="10.5" r="1"/></svg>',
    help: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>',
    keyboard: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6"/></svg>',
    info: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="16" y2="12"/><line x1="12" x2="12.01" y1="8" y2="8"/></svg>',
    reset: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
    searchGlobe: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6M11 8v6"/></svg>',
    pattern: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/><path d="M8 11h6M11 8v6"/></svg>',
    stats: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>',
    demo: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 4v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V7z"/></svg>',
    settings: '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };
  function icon(name) { return ICONS[name] || ICONS.file; }

  /* ===== Toast ===== */
  function toast(msg, type, ms) {
    const container = $('#toast-container');
    if (!container) return;
    const t = el('div', { class: `toast ${type || 'info'}`, text: msg });
    container.appendChild(t);
    setTimeout(() => {
      t.style.transition = 'opacity 220ms, transform 220ms';
      t.style.opacity = '0';
      t.style.transform = 'translateX(20px)';
      setTimeout(() => t.remove(), 240);
    }, ms || 2600);
  }

  /* ===== Modal =====
     opts: { title, size, body(node|string), fields:[{key,label,placeholder,value,type}],
             okText, cancelText, onOk(async)->bool|undefined, onCancel } */
  let currentModal = null;
  function showModal(opts) {
    closeModal();
    const overlay = el('div', { class: 'modal-overlay' });
    const modal = el('div', { class: `modal ${opts.size || 'modal-md'}` });
    const header = el('div', { class: 'modal-header' }, [
      el('h3', { text: opts.title || '' }),
      el('button', { class: 'modal-close', html: '&times;', onclick: () => close(false) }),
    ]);
    const body = el('div', { class: 'modal-body' });
    if (opts.body) {
      if (typeof opts.body === 'string') body.innerHTML = opts.body;
      else body.appendChild(opts.body);
    }
    if (opts.fields) {
      opts.fields.forEach(f => {
        const field = el('div', { class: 'modal-field' }, [
          el('label', { text: f.label }),
        ]);
        let input;
        if (f.type === 'textarea') {
          input = el('textarea', { class: 'form-control', placeholder: f.placeholder || '' });
          input.value = f.value || '';
        } else if (f.type === 'select') {
          input = el('select', { class: 'form-control' });
          (f.options || []).forEach(o => {
            const opt = el('option', { value: o.value, text: o.label });
            if (o.value === f.value) opt.selected = true;
            input.appendChild(opt);
          });
        } else if (f.type === 'checkbox') {
          // Wrap the checkbox + its text in a single label so clicking the
          // text toggles it. The input must NOT be appended again below.
          field.classList.add('inline');
          field.appendChild(el('label', { class: 'modal-check', dataset: { key: f.key } }, [
            el('input', { type: 'checkbox' }),
            el('span', { text: f.placeholder || f.label || '' }),
          ]));
          field.querySelector('input').checked = !!f.value;
          f._checkbox = true;
          input = field.querySelector('input');
        } else {
          input = el('input', { class: 'form-control', type: f.type || 'text', placeholder: f.placeholder || '' });
          input.value = f.value || '';
        }
        if (!f._checkbox) field.appendChild(input);
        body.appendChild(field);
      });
    }
    const footer = el('div', { class: 'modal-footer' });
    const cancelBtn = el('button', { class: 'btn', text: opts.cancelText || '取消', onclick: () => close(false) });
    const okBtn = el('button', { class: 'btn btn-primary', text: opts.okText || '确定', onclick: submit });
    footer.appendChild(cancelBtn);
    footer.appendChild(okBtn);
    modal.appendChild(header);
    modal.appendChild(body);
    modal.appendChild(footer);
    overlay.appendChild(modal);
    $('#modal-root').appendChild(overlay);
    currentModal = { overlay, modal, inFlight: false };

    // focus first input
    setTimeout(() => {
      const first = body.querySelector('input, textarea, select');
      if (first) { first.focus(); first.select && first.select(); }
    }, 30);

    overlay.addEventListener('mousedown', e => {
      if (e.target === overlay) close(false);
    });

    function getValues() {
      const vals = {};
      if (opts.fields) {
        opts.fields.forEach((f, i) => {
          const inputs = body.querySelectorAll('.modal-field input, .modal-field textarea, .modal-field select');
          const input = inputs[i];
          if (!input) return;
          if (f.type === 'checkbox') vals[f.key] = input.checked;
          else vals[f.key] = input.value;
        });
      }
      return vals;
    }
    async function submit() {
      if (currentModal && currentModal.inFlight) return;
      currentModal.inFlight = true;
      okBtn.disabled = true;
      try {
        const res = opts.onOk ? await opts.onOk(getValues()) : true;
        if (res !== false) close(true);
      } catch (e) {
        console.error(e);
        toast('操作失败：' + (e && e.message ? e.message : e), 'error');
      } finally {
        if (currentModal) currentModal.inFlight = false;
        okBtn.disabled = false;
      }
    }
    function close(confirmed) {
      if (!currentModal || currentModal.overlay !== overlay) return;
      if (currentModal.inFlight && !confirmed) return; // ignore dismiss during async
      currentModal = null;
      overlay.remove();
      if (!confirmed && opts.onCancel) opts.onCancel();
    }
    // Enter to submit on single-text inputs
    modal.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
        e.preventDefault(); submit();
      } else if (e.key === 'Escape') {
        e.preventDefault(); close(false);
      }
    });
    return { overlay, modal, close };
  }
  function closeModal() {
    if (currentModal) {
      currentModal.overlay.remove();
      currentModal = null;
    }
  }
  // Prompt helper
  function promptDialog({ title, label, placeholder, value, okText }) {
    return new Promise(resolve => {
      showModal({
        title, size: 'modal-sm', okText: okText || '确定',
        fields: [{ key: 'val', label: label || '', placeholder, value }],
        onOk: v => { resolve(v.val); },
        onCancel: () => resolve(null),
      });
    });
  }
  function confirmDialog({ title, message, okText, danger }) {
    return new Promise(resolve => {
      const m = showModal({
        title, size: 'modal-sm',
        body: el('div', { text: message || '' }),
        okText: okText || '确定',
        onOk: () => { resolve(true); },
        onCancel: () => resolve(false),
      });
      if (danger) m.modal.querySelector('.btn-primary').classList.replace('btn-primary', 'btn-danger');
    });
  }

  /* ===== Command Palette =====
     Commands: [{ id, label, category, icon, kbd, run }]
     state: { items, selected, filter } */
  let paletteState = null;
  function initPalette(commandsFn) {
    const overlay = $('#palette-overlay');
    const input = $('#palette-input');
    const list = $('#palette-list');
    const hint = $('#palette-hint');

    function open(filter) {
      const items = commandsFn().filter(c => !c.hidden);
      paletteState = { items, selected: 0, filter: '' };
      overlay.classList.add('open');
      input.value = filter || '';
      render();
      setTimeout(() => input.focus(), 20);
    }
    function close() {
      overlay.classList.remove('open');
      paletteState = null;
    }
    function render() {
      if (!paletteState) return;
      const q = input.value.trim().toLowerCase();
      paletteState.filter = q;
      let matched = paletteState.items;
      if (q) {
        matched = paletteState.items.filter(c =>
          c.label.toLowerCase().includes(q) || (c.category && c.category.toLowerCase().includes(q)));
      }
      if (paletteState.selected >= matched.length) paletteState.selected = matched.length - 1;
      if (paletteState.selected < 0) paletteState.selected = 0;
      list.innerHTML = '';
      if (!matched.length) {
        list.appendChild(el('div', { class: 'palette-empty', text: '没有匹配的命令' }));
        hint.textContent = '';
        return;
      }
      matched.forEach((c, i) => {
        const item = el('div', { class: 'palette-item' + (i === paletteState.selected ? ' selected' : '') }, [
          el('span', { class: 'pi-icon', html: c.icon || icon('command') }),
          el('span', { class: 'pi-label', text: c.label }),
          c.category ? el('span', { class: 'pi-cat', text: c.category }) : null,
          c.kbd ? el('span', { class: 'pi-kbd', html: c.kbd }) : null,
        ]);
        item.addEventListener('mouseenter', () => { paletteState.selected = i; markSelected(); });
        item.addEventListener('mousedown', e => { e.preventDefault(); runIndex(i); });
        list.appendChild(item);
      });
      hint.textContent = `${matched.length} 项`;
      const sel = list.querySelector('.selected');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
    }
    function markSelected() {
      $$('.palette-item', list).forEach((n, i) => n.classList.toggle('selected', i === paletteState.selected));
    }
    function runIndex(i) {
      const q = input.value.trim().toLowerCase();
      const matched = !q ? paletteState.items : paletteState.items.filter(c =>
        c.label.toLowerCase().includes(q) || (c.category && c.category.toLowerCase().includes(q)));
      const cmd = matched[i];
      close();
      if (cmd && cmd.run) cmd.run(q);
    }

    input.addEventListener('input', render);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); paletteState.selected++; render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); paletteState.selected--; render(); }
      else if (e.key === 'Enter') { e.preventDefault(); runIndex(paletteState.selected); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });

    return { open, close };
  }

  /* ===== Context Menu =====
     items: [{ label, icon, kbd, run, danger }] ; null = separator */
  let ctxState = null;
  function showContextMenu(x, y, items) {
    const menu = $('#context-menu');
    menu.innerHTML = '';
    items.forEach(it => {
      if (!it) { menu.appendChild(el('div', { class: 'ctx-sep' })); return; }
      const node = el('div', { class: 'ctx-item' + (it.danger ? ' danger' : '') }, [
        it.icon ? el('span', { html: it.icon }) : el('span'),
        el('span', { text: it.label }),
        it.kbd ? el('span', { class: 'ctx-kbd', text: it.kbd }) : null,
      ]);
      node.addEventListener('click', () => { hideContextMenu(); it.run && it.run(); });
      menu.appendChild(node);
    });
    menu.classList.add('open');
    const rect = menu.getBoundingClientRect();
    const px = Math.min(x, window.innerWidth - rect.width - 8);
    const py = Math.min(y, window.innerHeight - rect.height - 8);
    menu.style.left = px + 'px';
    menu.style.top = py + 'px';
    ctxState = true;
  }
  function hideContextMenu() {
    const menu = $('#context-menu');
    menu.classList.remove('open');
    ctxState = false;
  }

  /* ===== Menubar =====
     menus: [{ label, items:[{ label, kbd, run }] ; null=sep }] */
  function initMenubar(menus) {
    const bar = $('#tb-menubar');
    bar.innerHTML = '';
    menus.forEach(menu => {
      const item = el('div', { class: 'tb-menu-item' }, [
        el('div', { class: 'tb-menu-label', text: menu.label }),
      ]);
      const dd = el('div', { class: 'tb-dropdown' });
      menu.items.forEach(mi => {
        if (!mi) { dd.appendChild(el('div', { class: 'tb-dropdown-sep' })); return; }
        const node = el('button', { class: 'tb-dropdown-item' }, [
          el('span', { text: mi.label }),
          mi.kbd ? el('span', { class: 'tb-dd-kbd', text: mi.kbd }) : el('span'),
        ]);
        node.addEventListener('click', () => { closeMenus(); mi.run && mi.run(); });
        dd.appendChild(node);
      });
      item.appendChild(dd);
      item.addEventListener('click', e => {
        e.stopPropagation();
        const wasOpen = item.classList.contains('open');
        closeMenus();
        if (!wasOpen) item.classList.add('open');
      });
      item.addEventListener('mouseenter', () => {
        // switch menus if one already open
        if (bar.querySelector('.tb-menu-item.open')) { closeMenus(); item.classList.add('open'); }
      });
      bar.appendChild(item);
    });
    function closeMenus() { $$('.tb-menu-item', bar).forEach(n => n.classList.remove('open')); }
    document.addEventListener('click', closeMenus);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
  }

  /* ===== Keyboard shortcut parser ===== */
  function matchesShortcut(e, combo) {
    // combo like "Ctrl+Shift+F", "F5", "Alt+S"
    const parts = combo.split('+').map(p => p.trim());
    const key = parts[parts.length - 1];
    const needCtrl = parts.includes('Ctrl');
    const needShift = parts.includes('Shift');
    const needAlt = parts.includes('Alt');
    const needMeta = parts.includes('Meta');
    const eKey = e.key;
    const keyMatch = eKey.length === 1 ? eKey.toLowerCase() === key.toLowerCase() : eKey === key;
    return keyMatch &&
      e.ctrlKey === needCtrl &&
      e.shiftKey === needShift &&
      e.altKey === needAlt &&
      e.metaKey === needMeta;
  }

  /* ===== 轻量 Lua 语法高亮（用于片段 / 文档示例等静态代码） ===== */
  const LUA_HL_RE =
    /(--\[\[[\s\S]*?\]\]|--[^\n]*|\[\[[\s\S]*?\]\]|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(local|function|end|if|then|else|elseif|for|while|do|return|break|repeat|until|in|and|or|not|true|false|nil|goto)\b|\b(self)\b|\b(string|table|math|os|io|coroutine|debug|utf8|package|require|print|type|tonumber|tostring|pairs|ipairs|next|select|error|assert|pcall|xpcall|setmetatable|getmetatable|rawget|rawset|rawequal|rawlen|collectgarbage|load|loadfile|dofile|unpack|arg)\b)/g;
  function highlightLua(code) {
    let out = '';
    let last = 0;
    let m;
    LUA_HL_RE.lastIndex = 0;
    while ((m = LUA_HL_RE.exec(code))) {
      out += escapeHtml(code.slice(last, m.index));
      const t = m[0];
      let cls;
      if (t.startsWith('--') || t.startsWith('[[')) cls = 'tok-comment';
      else if (t[0] === '"' || t[0] === "'") cls = 'tok-string';
      else if (/^(0x|\d)/.test(t)) cls = 'tok-number';
      else if (m[1]) cls = 'tok-keyword';
      else if (m[2]) cls = 'tok-variable';
      else cls = 'tok-builtin';
      out += '<span class="' + cls + '">' + escapeHtml(t) + '</span>';
      last = m.index + t.length;
    }
    out += escapeHtml(code.slice(last));
    return out;
  }

  global.Utils = {
    $, $$, el, appendChildren, uid, debounce, escapeHtml, escapeRegExp,
    basename, dirname, joinPath,
    icon, ICONS, toast, showModal, closeModal, promptDialog, confirmDialog,
    initPalette, showContextMenu, hideContextMenu, initMenubar, matchesShortcut,
    highlightLua,
  };
})(window);
