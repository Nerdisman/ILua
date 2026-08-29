/* ============================================================
   ILua — storage.js
   Settings + workspace state persistence.
   - File CONTENT is disk-backed (see fs.js); storage only holds:
       settings, workspace roots, open tabs, active tab, expanded
       folders, floating-panel geometry.
   - Desktop (Tauri): persisted to app_data_dir/ilua-settings.json
     via invoke('load_settings'/'save_settings').
   - Browser: persisted to localStorage.
   ============================================================ */
(function (global) {
  'use strict';

  const LS_KEY = 'ilua-settings-v1';

  const DEFAULT_SETTINGS = {
    theme: 'dark',
    fontSize: 18,          // editor font size (px)
    lineHeight: 1.6,
    tabSize: 2,
    useTabs: false,
    wordWrap: false,
    showLineNumbers: true,
    highlightActiveLine: true,
    autosave: true,
    vimMode: true,         // CodeMirror Vim 编辑模式
  };

  // Workspace state (everything except settings, saved together)
  const DEFAULT_WS = {
    roots: [],          // [{ path, name }] opened workspace folders
    openTabs: [],       // [filePath]
    activeTab: null,    // filePath
    expandedFolders: [],// [dirPath]
    floatPanels: {},    // { 'explorer': {floating,x,y,w,h}, 'panel-outline': {...}, ... }
    recentRoots: [],    // [{ path, name, ts }] recently opened projects (max 10)
  };

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let ws = JSON.parse(JSON.stringify(DEFAULT_WS));
  let loaded = false;

  const isDesktop = () => !!(global.__TAURI__ && global.__TAURI__.core);
  const invoke = (cmd, args) => global.__TAURI__.core.invoke(cmd, args || {});

  function snapshot() {
    return { version: 1, settings, ws };
  }

  async function load() {
    if (loaded) return;
    loaded = true;
    let raw = null;
    if (isDesktop()) {
      try { raw = await invoke('load_settings'); } catch (e) { console.warn('settings load failed', e); }
    } else {
      raw = localStorage.getItem(LS_KEY);
    }
    if (raw) {
      try {
        const data = JSON.parse(raw);
        if (data && data.settings) settings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
        if (data && data.ws) ws = Object.assign(JSON.parse(JSON.stringify(DEFAULT_WS)), data.ws);
        // defensive guards (Array.isArray prevents white-screen on corruption)
        if (!Array.isArray(ws.roots)) ws.roots = [];
        if (!Array.isArray(ws.openTabs)) ws.openTabs = [];
        if (!Array.isArray(ws.expandedFolders)) ws.expandedFolders = [];
        if (!Array.isArray(ws.recentRoots)) ws.recentRoots = [];
        if (!ws.floatPanels || typeof ws.floatPanels !== 'object') ws.floatPanels = {};
      } catch (e) { console.error('settings parse failed', e); }
    }
  }

  let saveTimer = null;
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(doSave, 250);
  }
  async function doSave() {
    const content = JSON.stringify(snapshot());
    if (isDesktop()) {
      try { await invoke('save_settings', { content }); }
      catch (e) { console.warn('settings save failed', e); }
    } else {
      try { localStorage.setItem(LS_KEY, content); } catch (e) { console.warn(e); }
    }
  }
  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    return doSave();
  }

  /* ===== Settings ===== */
  function getSettings() { return settings; }
  function setSetting(key, value) { settings[key] = value; scheduleSave(); }
  function setSettings(obj) { settings = Object.assign({}, settings, obj); scheduleSave(); }
  // Reset both settings and workspace state to defaults (persisted), without
  // touching any files on disk.
  function clearAll() {
    settings = Object.assign({}, DEFAULT_SETTINGS);
    ws = JSON.parse(JSON.stringify(DEFAULT_WS));
    scheduleSave();
  }

  /* ===== Workspace roots (multi-project) ===== */
  function getRoots() { return ws.roots; }
  function addRoot(path, name) {
    if (ws.roots.find(r => r.path === path)) return false;
    ws.roots.push({ path, name: name || Utils.basename(path) });
    scheduleSave();
    return true;
  }
  function removeRoot(path) {
    const idx = ws.roots.findIndex(r => r.path === path);
    if (idx < 0) return;
    ws.roots.splice(idx, 1);
    // close tabs under this root
    ws.openTabs = ws.openTabs.filter(p => !p.startsWith(path));
    if (ws.activeTab && !ws.openTabs.includes(ws.activeTab)) ws.activeTab = ws.openTabs[ws.openTabs.length - 1] || null;
    ws.expandedFolders = ws.expandedFolders.filter(p => !p.startsWith(path));
    scheduleSave();
  }

  /* ===== Tabs ===== */
  function getOpenTabs() { return ws.openTabs; }
  function getActiveTab() { return ws.activeTab; }
  function openTab(path) {
    if (!ws.openTabs.includes(path)) ws.openTabs.push(path);
    ws.activeTab = path;
    scheduleSave();
  }
  function closeTab(path) {
    const idx = ws.openTabs.indexOf(path);
    if (idx < 0) return;
    ws.openTabs.splice(idx, 1);
    if (ws.activeTab === path) {
      ws.activeTab = ws.openTabs[idx] || ws.openTabs[idx - 1] || null;
    }
    scheduleSave();
  }
  function setActiveTab(path) { ws.activeTab = path; scheduleSave(); }
  // rename/move a tab path (when file renamed)
  function retabPath(oldPath, newPath) {
    ws.openTabs = ws.openTabs.map(p => p === oldPath ? newPath : p);
    if (ws.activeTab === oldPath) ws.activeTab = newPath;
    ws.expandedFolders = ws.expandedFolders.map(p => p === oldPath ? newPath : p);
    scheduleSave();
  }

  /* ===== Expanded folders ===== */
  function isExpanded(path) { return ws.expandedFolders.includes(path); }
  function toggleFolder(path) {
    const idx = ws.expandedFolders.indexOf(path);
    if (idx < 0) ws.expandedFolders.push(path);
    else ws.expandedFolders.splice(idx, 1);
    scheduleSave();
  }
  function setExpanded(path, open) {
    const idx = ws.expandedFolders.indexOf(path);
    if (open && idx < 0) ws.expandedFolders.push(path);
    if (!open && idx >= 0) ws.expandedFolders.splice(idx, 1);
    scheduleSave();
  }

  /* ===== Recent roots (recently opened projects) ===== */
  function getRecentRoots() { return ws.recentRoots; }
  function addRecentRoot(path, name) {
    if (!path) return;
    ws.recentRoots = ws.recentRoots.filter(r => r.path !== path);
    ws.recentRoots.unshift({ path, name: name || Utils.basename(path), ts: Date.now() });
    if (ws.recentRoots.length > 10) ws.recentRoots.length = 10;
    scheduleSave();
  }
  function removeRecentRoot(path) {
    ws.recentRoots = ws.recentRoots.filter(r => r.path !== path);
    scheduleSave();
  }
  function clearRecentRoots() { ws.recentRoots = []; scheduleSave(); }

  /* ===== Floating panel geometry ===== */
  function getFloat(id) { return ws.floatPanels[id] || null; }
  function setFloat(id, geom) { ws.floatPanels[id] = geom; scheduleSave(); }
  function getFloats() { return ws.floatPanels; }

  global.Storage = {
    DEFAULT_SETTINGS, load, saveNow, snapshot,
    getSettings, setSetting, setSettings, clearAll,
    getRoots, addRoot, removeRoot,
    getRecentRoots, addRecentRoot, removeRecentRoot, clearRecentRoots,
    getOpenTabs, getActiveTab, openTab, closeTab, setActiveTab, retabPath,
    isExpanded, toggleFolder, setExpanded,
    getFloat, setFloat, getFloats,
  };
})(window);
