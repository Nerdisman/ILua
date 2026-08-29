# ILua

**ILua** 是一款离线优先的本地 Lua IDE，基于 Tauri 2 打包为 Windows 桌面应用。它把资源管理器、CodeMirror 6 编辑器、Lua 运行时、终端和 Git 面板整合进一个轻量的单窗口界面，安装后无需联网即可使用绝大部分功能。

## 功能特性

- **多项目管理**：侧边栏资源管理器浏览、新建、重命名、删除文件与文件夹，支持拖拽打开
- **代码编辑**：CodeMirror 6 + Lua 语法高亮、代码大纲（Outline）、代码地图（Code Map）、代码统计，可选 Vim 模式
- **代码运行**：内置 Fengari（Lua 5.3）运行时，在浏览器沙箱中直接运行当前脚本，配交互式控制台
- **集成终端**：基于 xterm.js + PTY 的真实 Shell 终端
- **Git 集成**：初始化仓库、暂存/丢弃更改、提交、查看历史与差异
- **离线文档**：内置 Lua API 参考文档与速查搜索
- **辅助工具**：Lua 模式（pattern）测试器、代码片段库、命令面板、全局文件搜索
- **浮动面板**：资源管理器与各检视面板均可切换为浮动窗口布局
- **桌面体验**：自绘标题栏、深色主题、窗口状态记忆、单实例运行

## 快速开始

### 方式一：下载安装包

前往 [Releases](https://github.com/Nerdisman/ILua/releases) 页面下载：

- `ILua_x.y.0_x64-setup.exe` — NSIS 安装程序（当前用户安装）
- `ILua_x.y.0_x64_portable.zip` — 便携版，解压即用

> 运行时依赖系统中已安装的 WebView2（Windows 10/11 通常已内置）。

### 方式二：从源码构建

前置要求：

- [Node.js](https://nodejs.org/) ≥ 18
- [Rust](https://www.rust-lang.org/tools/install)（stable，含 `rustup`）
- Tauri 2 在 Windows 上所需的 [系统依赖](https://tauri.app/start/prerequisites/)（Visual Studio C++ Build Tools 与 WebView2）

```bash
# 安装依赖
npm install

# 桌面端开发模式（自动启动本地静态服务 + Tauri 窗口）
npm run desktop:dev

# 打包 Windows 安装程序与可执行文件
npm run desktop:build
```

构建产物位于 `src-tauri/target/release/bundle/` 下。

仅预览前端（浏览器模式，需联网加载 CDN 上的 CodeMirror / Fengari）：

```bash
npm run dev:web   # 打开 http://localhost:8091
```

## 项目结构

```
ILua/
├── index.html          # 前端入口（importmap + 内嵌字体 + UI 骨架）
├── css/                # 样式
├── js/                 # 前端逻辑（纯 ES Module，无框架）
│   ├── app.js          # 应用装配与启动
│   ├── ui.js           # 面板 / 浮动窗口 / 命令面板
│   ├── editor-setup.js # CodeMirror 编辑器配置
│   ├── semantics.js    # Lua 语义分析（大纲 / 代码地图）
│   ├── fs.js           # 文件系统封装（调用 Tauri 命令）
│   ├── git.js          # Git 面板逻辑
│   ├── shell.js        # PTY 终端
│   ├── storage.js      # 设置持久化
│   └── ...
├── lib/                # 本地打包的第三方资源（xterm.js、字体）
├── scripts/
│   └── copy-dist.mjs   # 构建前把前端资源复制到 dist/
└── src-tauri/          # Tauri / Rust 后端
    ├── tauri.conf.json # Tauri 配置（窗口、打包）
    └── src/lib.rs      # 文件系统、Git、Shell、设置等命令
```

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面框架 | Tauri 2（Rust） |
| 编辑器 | CodeMirror 6 + `@lezer/lua` + vim 模式 |
| Lua 运行时 | Fengari（Lua 5.3，WebAssembly/JS 实现） |
| 终端 | xterm.js + `portable-pty` |
| 前端 | 原生 ES Module，无构建框架 |

前端通过 `importmap` 从 esm.sh 加载 CodeMirror 相关包；桌面打包后由本地 `dist/` 提供，配合本地打包的 xterm.js 与子集化字体，实现离线可用。

## License

[MIT](./LICENSE)
