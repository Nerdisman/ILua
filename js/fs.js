/* ============================================================
   ILua — fs.js
   Unified filesystem abstraction.
   - Desktop (Tauri): real FS via window.__TAURI__.core.invoke commands.
   - Browser (Chromium): File System Access API with a virtual path
     scheme + handle registry.
   - Browser fallback (no FS Access API): in-memory virtual FS so the
     app still runs for testing; persisted to localStorage.
   Exposes window.FS (async API).
   ============================================================ */
(function (global) {
  'use strict';

  const isDesktop = () => !!(global.__TAURI__ && global.__TAURI__.core);
  const invoke = (cmd, args) => global.__TAURI__.core.invoke(cmd, args || {});
  const hasBrowserFS = () => !!(global.showDirectoryPicker || global.showOpenFilePicker);

  // ---- Browser FS Access API: handle registry keyed by virtual path ----
  // rootHandles: Map<rootPath, FileSystemDirectoryHandle>
  // pathHandles: Map<virtualPath, FileSystemHandle>
  const rootHandles = new Map();
  const pathHandles = new Map();

  function joinPath(base, name) {
    if (!base) return name;
    return base.replace(/\/+$/, '') + '/' + name;
  }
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

  // Walk a directory handle recursively, building a tree + registering handles.
  async function walkDirHandle(dirHandle, virtualPath, depth, maxDepth) {
    const children = [];
    if (depth >= maxDepth) {
      return { type: 'dir', name: dirHandle.name, path: virtualPath, children };
    }
    for await (const entry of dirHandle.values()) {
      if (entry.name.startsWith('.')) continue;
      const childPath = joinPath(virtualPath, entry.name);
      pathHandles.set(childPath, entry);
      if (entry.kind === 'directory') {
        const sub = await walkDirHandle(entry, childPath, depth + 1, maxDepth);
        children.push(sub);
      } else {
        let size = 0;
        try { const f = await entry.getFile(); size = f.size; } catch (_) {}
        children.push({ type: 'file', name: entry.name, path: childPath, size });
      }
    }
    children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh');
    });
    return { type: 'dir', name: dirHandle.name, path: virtualPath, children };
  }

  // Resolve the parent directory handle + child name for a virtual path.
  async function resolveParent(virtualPath) {
    const parent = dirname(virtualPath);
    const name = basename(virtualPath);
    let parentHandle;
    if (parent === '' || !parent) {
      // root child: find the matching root handle
      for (const [rp, h] of rootHandles) {
        if (virtualPath === rp || virtualPath.startsWith(rp + '/')) {
          if (virtualPath === rp) return { parentHandle: null, name: null, isRoot: true, rootPath: rp };
          parentHandle = h;
          return { parentHandle: h, name, isRoot: false };
        }
      }
      throw new Error('无法定位根目录: ' + virtualPath);
    }
    parentHandle = pathHandles.get(parent);
    if (!parentHandle || parentHandle.kind !== 'directory') {
      // try walking from root to parent
      parentHandle = await ensurePathHandle(parent);
    }
    return { parentHandle, name, isRoot: false };
  }
  // Walk from a root to ensure a directory handle exists in the registry.
  async function ensurePathHandle(virtualPath) {
    if (pathHandles.has(virtualPath)) return pathHandles.get(virtualPath);
    // find root
    let rootPath = null, rootH = null;
    for (const [rp, h] of rootHandles) {
      if (virtualPath === rp) return h;
      if (virtualPath.startsWith(rp + '/')) { rootPath = rp; rootH = h; break; }
    }
    if (!rootH) throw new Error('路径不在已打开的工作区中: ' + virtualPath);
    const rel = virtualPath.slice(rootPath.length + 1).split('/').filter(Boolean);
    let cur = rootH;
    let curPath = rootPath;
    for (const seg of rel) {
      cur = await cur.getDirectoryHandle(seg);
      curPath = joinPath(curPath, seg);
      pathHandles.set(curPath, cur);
    }
    return cur;
  }

  async function verifyPermission(handle, write) {
    if (!handle || !handle.queryPermission) return true;
    const opts = { mode: write ? 'readwrite' : 'read' };
    let perm = await handle.queryPermission(opts);
    if (perm === 'granted') return true;
    perm = await handle.requestPermission(opts);
    return perm === 'granted';
  }

  /* ============ Public API ============ */
  const FS = {
    isDesktop,
    hasBrowserFS: hasBrowserFS,
    mode: () => isDesktop() ? 'desktop' : (hasBrowserFS() ? 'browser-fs' : 'memory'),

    basename,
    dirname,
    join: joinPath,

    // Open folder: returns { path, name, tree }
    async pickDirectory() {
      if (isDesktop()) {
        const r = await invoke('pick_directory');
        if (!r) return null;
        const tree = await invoke('read_dir_tree', { path: r.path });
        return { path: r.path, name: r.name, tree };
      }
      if (hasBrowserFS()) {
        const handle = await global.showDirectoryPicker();
        // request readwrite permission
        const ok = await verifyPermission(handle, true);
        if (!ok) throw new Error('未授予文件夹读写权限');
        const rootPath = handle.name;
        rootHandles.set(rootPath, handle);
        pathHandles.set(rootPath, handle);
        const tree = await walkDirHandle(handle, rootPath, 0, 8);
        return { path: rootPath, name: handle.name, tree };
      }
      // memory fallback: no real folder picker; create a virtual root
      return null;
    },

    // Open single file: returns { path, name, content } (path may be virtual)
    async pickFile() {
      if (isDesktop()) {
        const r = await invoke('pick_file');
        if (!r) return null;
        const content = await invoke('read_file_text', { path: r.path });
        return { path: r.path, name: r.name, content };
      }
      if (hasBrowserFS()) {
        const [handle] = await global.showOpenFilePicker({
          types: [{ description: 'Lua / 文本', accept: { 'text/plain': ['.lua', '.txt', '.md'] } }],
        });
        const file = await handle.getFile();
        const content = await file.text();
        const vpath = joinPath(handle.name, file.name); // pseudo path under its own root
        // register as a single-file root
        rootHandles.set(handle.name, null); // marker
        pathHandles.set(vpath, handle);
        return { path: vpath, name: file.name, content, single: true };
      }
      return null;
    },

    // Save-as dialog: returns chosen path or null
    async saveFileAs(defaultName, content) {
      if (isDesktop()) {
        return await invoke('save_file_as', { defaultName, content });
      }
      if (hasBrowserFS()) {
        const handle = await global.showSaveFilePicker({
          suggestedName: defaultName,
          types: [{ description: 'Lua', accept: { 'text/plain': ['.lua', '.txt'] } }],
        });
        const w = await handle.createWritable();
        await w.write(content);
        await w.close();
        return handle.name; // no real path in browser
      }
      // memory fallback: download
      const blob = new Blob([content], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = defaultName;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return defaultName;
    },

    // Re-read a subtree (after create/delete/rename) for a given root path.
    async readTree(path) {
      if (isDesktop()) {
        return await invoke('read_dir_tree', { path });
      }
      if (hasBrowserFS()) {
        // find root handle for this path
        let h = pathHandles.get(path) || rootHandles.get(path);
        if (!h) {
          // path may be a sub-dir; walk from root
          h = await ensurePathHandle(path);
        }
        if (!h || h.kind !== 'directory') throw new Error('不是目录: ' + path);
        await verifyPermission(h, false);
        return await walkDirHandle(h, path, 0, 8);
      }
      return null;
    },

    async readFile(path) {
      if (isDesktop()) {
        return await invoke('read_file_text', { path });
      }
      if (hasBrowserFS()) {
        let h = pathHandles.get(path);
        if (!h) {
          // try resolving via parent
          const { parentHandle, name } = await resolveParent(path);
          if (parentHandle) h = await parentHandle.getFileHandle(name);
        }
        if (!h || h.kind !== 'file') throw new Error('文件不存在: ' + path);
        const file = await h.getFile();
        return await file.text();
      }
      // memory
      return memoryStore.files[path] || '';
    },

    async writeFile(path, content) {
      if (isDesktop()) {
        await invoke('write_file_text', { path, content });
        return;
      }
      if (hasBrowserFS()) {
        const { parentHandle, name, isRoot } = await resolveParent(path);
        if (isRoot || !parentHandle) throw new Error('无法写入根路径: ' + path);
        const fh = await parentHandle.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(content);
        await w.close();
        pathHandles.set(path, fh);
        return;
      }
      memoryStore.files[path] = content;
    },

    async createFile(path) {
      if (isDesktop()) {
        await invoke('create_file', { path });
        return;
      }
      if (hasBrowserFS()) {
        const { parentHandle, name } = await resolveParent(path);
        if (!parentHandle) throw new Error('无法在根创建: ' + path);
        const fh = await parentHandle.getFileHandle(name, { create: true });
        pathHandles.set(path, fh);
        return;
      }
      memoryStore.files[path] = '';
    },

    async createDir(path) {
      if (isDesktop()) {
        await invoke('create_dir', { path });
        return;
      }
      if (hasBrowserFS()) {
        const { parentHandle, name } = await resolveParent(path);
        if (!parentHandle) throw new Error('无法在根创建: ' + path);
        const dh = await parentHandle.getDirectoryHandle(name, { create: true });
        pathHandles.set(path, dh);
        return;
      }
      // memory: nothing
    },

    async delete(path) {
      if (isDesktop()) {
        await invoke('delete_path', { path });
        return;
      }
      if (hasBrowserFS()) {
        const { parentHandle, name, isRoot } = await resolveParent(path);
        if (isRoot || !parentHandle) throw new Error('无法删除根: ' + path);
        await parentHandle.removeEntry(name, { recursive: true });
        pathHandles.delete(path);
        return;
      }
      delete memoryStore.files[path];
    },

    async rename(oldPath, newPath) {
      if (isDesktop()) {
        await invoke('rename_path', { old: oldPath, new: newPath });
        return;
      }
      if (hasBrowserFS()) {
        const h = pathHandles.get(oldPath);
        if (h && h.move) {
          // File System Access API supports move(name) or move(toDir, name)
          const newName = basename(newPath);
          await h.move(newName);
          pathHandles.delete(oldPath);
          pathHandles.set(newPath, h);
          return;
        }
        throw new Error('当前浏览器不支持 rename，请手动操作');
      }
      memoryStore.files[newPath] = memoryStore.files[oldPath] || '';
      delete memoryStore.files[oldPath];
    },

    async exists(path) {
      if (isDesktop()) return await invoke('path_exists', { path });
      if (hasBrowserFS()) return pathHandles.has(path);
      return Object.prototype.hasOwnProperty.call(memoryStore.files, path);
    },

    // For browser-fs mode, register a picked directory handle so its
    // virtual root path is known to the workspace.
    registerRoot(path, handle) {
      if (handle) { rootHandles.set(path, handle); pathHandles.set(path, handle); }
    },
    // Persist & restore browser FS handles across reloads (best-effort via IndexedDB)
    // Kept minimal: callers re-pick on expiry.
  };

  // ---- Memory fallback store (persisted to localStorage) ----
  const memoryStore = {
    files: {},
    load() {
      try { this.files = JSON.parse(localStorage.getItem('ilua-memfs') || '{}'); }
      catch (_) { this.files = {}; }
    },
    save() {
      try { localStorage.setItem('ilua-memfs', JSON.stringify(this.files)); } catch (_) {}
    },
  };
  memoryStore.load();

  // ---- In-memory virtual workspace overlay (mode-agnostic) ----
  // Allows a demo/scratch project to exist in any mode (desktop/browser/memory),
  // useful when the native folder picker cannot be used (e.g. automation).
  const virtualRoots = new Map(); // path -> { tree, files: Map<path,string> }

  function buildVirtualTree(rootPath, filesMap) {
    const tree = { type: 'dir', name: basename(rootPath), path: rootPath, children: [] };
    const dirMap = new Map(); // dirPath -> node
    dirMap.set(rootPath, tree);
    const sorted = Array.from(filesMap.keys()).sort();
    for (const fp of sorted) {
      const rel = fp.slice(rootPath.length + 1).split('/');
      let curPath = rootPath;
      let curNode = tree;
      for (let i = 0; i < rel.length; i++) {
        const seg = rel[i];
        const isLast = i === rel.length - 1;
        curPath = joinPath(curPath, seg);
        if (isLast) {
          curNode.children.push({ type: 'file', name: seg, path: curPath, size: (filesMap.get(fp) || '').length });
        } else {
          let child = curNode.children.find(c => c.type === 'dir' && c.name === seg);
          if (!child) {
            child = { type: 'dir', name: seg, path: curPath, children: [] };
            curNode.children.push(child);
            dirMap.set(curPath, child);
          }
          curNode = child;
        }
      }
    }
    return tree;
  }

  FS.mountVirtual = function (rootPath, filesObj) {
    const filesMap = new Map(Object.entries(filesObj));
    const tree = buildVirtualTree(rootPath, filesMap);
    virtualRoots.set(rootPath, { tree, files: filesMap });
    return tree;
  };
  FS.isVirtual = function (path) {
    for (const [rp] of virtualRoots) {
      if (path === rp || path.startsWith(rp + '/')) return rp;
    }
    return null;
  };
  // overlay the core ops so virtual roots work in any mode
  const _readFile = FS.readFile;
  FS.readFile = async function (path) {
    const vr = FS.isVirtual(path);
    if (vr) return virtualRoots.get(vr).files.get(path) || '';
    return _readFile(path);
  };
  const _writeFile = FS.writeFile;
  FS.writeFile = async function (path, content) {
    const vr = FS.isVirtual(path);
    if (vr) { virtualRoots.get(vr).files.set(path, content); return; }
    return _writeFile(path, content);
  };
  const _createFile = FS.createFile;
  FS.createFile = async function (path) {
    const vr = FS.isVirtual(path);
    if (vr) { virtualRoots.get(vr).files.set(path, ''); refreshVirtualTree(vr); return; }
    return _createFile(path);
  };
  const _delete = FS.delete;
  FS.delete = async function (path) {
    const vr = FS.isVirtual(path);
    if (vr) { virtualRoots.get(vr).files.delete(path); refreshVirtualTree(vr); return; }
    return _delete(path);
  };
  const _rename = FS.rename;
  FS.rename = async function (oldPath, newPath) {
    const vr = FS.isVirtual(oldPath);
    if (vr) {
      const store = virtualRoots.get(vr).files;
      const content = store.get(oldPath) || '';
      store.delete(oldPath); store.set(newPath, content);
      refreshVirtualTree(vr);
      return;
    }
    return _rename(oldPath, newPath);
  };
  const _readTree = FS.readTree;
  FS.readTree = async function (path) {
    if (virtualRoots.has(path)) return virtualRoots.get(path).tree;
    return _readTree(path);
  };
  function refreshVirtualTree(rootPath) {
    const vr = virtualRoots.get(rootPath);
    if (vr) vr.tree = buildVirtualTree(rootPath, vr.files);
  }

  // Seed a demo workspace (used by the empty-state "演示项目" button).
  const DEMO_ROOT = 'ILua演示';
  FS.DEMO_ROOT = DEMO_ROOT;
  FS.seedDemo = function () {
    const root = DEMO_ROOT;
    const main = `-- ILua 演示项目
local function factorial(n)
  if n <= 1 then return 1 end
  return n * factorial(n - 1)
end

for i = 1, 6 do
  print("factorial(" .. i .. ") = " .. factorial(i))
end

local Greeter = {}
Greeter.__index = Greeter
function Greeter.new(name)
  return setmetatable({ name = name }, Greeter)
end
function Greeter:greet()
  print("Hello from " .. self.name)
end

Greeter.new("ILua"):greet()
`;
    const utils = `-- 工具函数模块
local M = {}

function M.map(t, fn)
  local r = {}
  for k, v in pairs(t) do r[k] = fn(v) end
  return r
end

return M
`;
    const tree = FS.mountVirtual(root, {
      [joinPath(root, 'main.lua')]: main,
      [joinPath(joinPath(root, 'lib'), 'utils.lua')]: utils,
    });
    return { path: root, name: root, tree };
  };

  global.FS = FS;
  global.__ILuaMemStore = memoryStore;
})(window);
