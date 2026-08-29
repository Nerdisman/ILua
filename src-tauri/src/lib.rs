// ILua — Tauri backend: real filesystem commands + window controls.
// All file CRUD goes through std::fs here (no tauri-plugin-fs dependency),
// mirroring the Iwrite pattern so we fully control paths and errors.
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::FilePath;

// ============ Settings file (app data dir) ============
fn settings_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("ilua-settings.json")
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Option<String> {
    std::fs::read_to_string(settings_file(&app)).ok()
}

#[tauri::command]
fn save_settings(app: AppHandle, content: String) -> Result<(), String> {
    let p = settings_file(&app);
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(&p, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn app_data_dir_path(app: AppHandle) -> String {
    settings_file(&app)
        .parent()
        .map(|d| d.to_string_lossy().to_string())
        .unwrap_or_default()
}

// ============ Filesystem tree ============
#[derive(Serialize)]
#[serde(tag = "type")]
enum FsNode {
    file { name: String, path: String, size: u64 },
    dir { name: String, path: String, children: Vec<FsNode> },
}

fn build_tree(path: &Path, depth: u32, max_depth: u32) -> FsNode {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());
    let pstr = path.to_string_lossy().to_string();
    if path.is_dir() {
        let mut children: Vec<FsNode> = Vec::new();
        if depth < max_depth {
            if let Ok(entries) = std::fs::read_dir(path) {
                let mut items: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
                items.sort_by(|a, b| {
                    // directories first, then alphabetic (case-insensitive)
                    let ad = a.is_dir();
                    let bd = b.is_dir();
                    match (ad, bd) {
                        (true, false) => std::cmp::Ordering::Less,
                        (false, true) => std::cmp::Ordering::Greater,
                        _ => a.file_name().cmp(&b.file_name()),
                    }
                });
                for child in items {
                    // skip hidden and common ignore dirs
                    if let Some(fname) = child.file_name().and_then(|n| n.to_str()) {
                        if fname.starts_with('.') || fname == "node_modules" || fname == "target" {
                            continue;
                        }
                    }
                    children.push(build_tree(&child, depth + 1, max_depth));
                }
            }
        }
        FsNode::dir { name, path: pstr, children }
    } else {
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        FsNode::file { name, path: pstr, size }
    }
}

#[tauri::command]
fn read_dir_tree(path: String) -> Result<FsNode, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("路径不存在: {}", path));
    }
    Ok(build_tree(&p, 0, 8))
}

// ============ File read / write ============
#[tauri::command]
fn read_file_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("读取失败 {}: {}", path, e))
}

#[tauri::command]
fn write_file_text(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, content).map_err(|e| format!("写入失败 {}: {}", path, e))
}

#[tauri::command]
fn create_file(path: String) -> Result<(), String> {
    if Path::new(&path).exists() {
        return Err(format!("已存在: {}", path));
    }
    if let Some(parent) = Path::new(&path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, "").map_err(|e| e.to_string())
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(p).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn rename_path(old: String, new: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&new).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::rename(&old, &new).map_err(|e| e.to_string())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
fn path_basename(path: String) -> String {
    Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn path_dirname(path: String) -> String {
    Path::new(&path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn path_join(base: String, name: String) -> String {
    Path::new(&base).join(&name).to_string_lossy().to_string()
}

// ============ Native dialogs ============
#[derive(Serialize)]
struct PickedPath {
    path: String,
    name: String,
}

#[tauri::command]
fn pick_directory(app: AppHandle) -> Result<Option<PickedPath>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("选择要打开的文件夹")
        .blocking_pick_folder();
    match picked {
        Some(FilePath::Path(p)) => {
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| p.to_string_lossy().to_string());
            Ok(Some(PickedPath {
                path: p.to_string_lossy().to_string(),
                name,
            }))
        }
        Some(other) => Ok(Some(PickedPath {
            path: other.to_string(),
            name: other.to_string(),
        })),
        None => Ok(None),
    }
}

#[tauri::command]
fn pick_file(app: AppHandle) -> Result<Option<PickedPath>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("选择要打开的文件")
        .add_filter("Lua", &["lua"])
        .add_filter("文本", &["txt", "md"])
        .add_filter("所有文件", &["*"])
        .blocking_pick_file();
    match picked {
        Some(FilePath::Path(p)) => Ok(Some(PickedPath {
            path: p.to_string_lossy().to_string(),
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default(),
        })),
        Some(other) => Ok(Some(PickedPath {
            path: other.to_string(),
            name: other.to_string(),
        })),
        None => Ok(None),
    }
}

#[tauri::command]
fn save_file_as(app: AppHandle, default_name: String, content: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("保存文件")
        .set_file_name(&default_name)
        .add_filter("Lua", &["lua"])
        .add_filter("文本", &["txt"])
        .add_filter("所有文件", &["*"])
        .blocking_save_file();
    match picked {
        Some(FilePath::Path(p)) => {
            let path = p.to_string_lossy().to_string();
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::write(&p, content).map_err(|e| e.to_string())?;
            Ok(Some(path))
        }
        Some(other) => {
            let s = other.to_string();
            std::fs::write(&s, content).map_err(|e| e.to_string())?;
            Ok(Some(s))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    app.shell().open(url, None).map_err(|e| e.to_string())
}

// ============ Git (via system `git` CLI) ============
// We shell out to the user's installed `git` so the panel works with any repo
// and avoids a heavy native git2 dependency. Browser mode has no git access;
// the front-end shows a hint instead.
fn run_git(repo: &str, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output();
    match out {
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stdout).trim_end().to_string();
            if o.status.success() {
                Ok(text)
            } else {
                let err = String::from_utf8_lossy(&o.stderr).trim_end().to_string();
                Err(if err.is_empty() { text } else { err })
            }
        }
        Err(e) => Err(format!("无法执行 git：{}（请确认已安装 git 并加入 PATH）", e)),
    }
}

#[tauri::command]
fn git_is_repo(repo: String) -> bool {
    std::process::Command::new("git")
        .arg("-C")
        .arg(&repo)
        .arg("rev-parse")
        .arg("--is-inside-work-tree")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tauri::command]
fn git_init_repo(repo: String) -> Result<(), String> {
    run_git(&repo, &["init"]).map(|_| ())
}

#[derive(Serialize, Clone)]
struct GitStreamItem {
    // two-letter porcelain status: index + worktree
    index: String,
    worktree: String,
    path: String,
    orig: Option<String>, // rename/copy source
}

fn parse_status_line(line: &str) -> Option<GitStreamItem> {
    let bytes = line.as_bytes();
    if bytes.len() < 3 {
        return None;
    }
    let index = &line[0..1];
    let worktree = &line[1..2];
    let rest = &line[3..];
    let (path, orig) = if let Some(idx) = rest.find(" -> ") {
        (rest[idx + 4..].to_string(), Some(rest[..idx].to_string()))
    } else {
        (rest.to_string(), None)
    };
    Some(GitStreamItem {
        index: index.to_string(),
        worktree: worktree.to_string(),
        path,
        orig,
    })
}

#[derive(Serialize)]
struct GitStatus {
    is_repo: bool,
    branch: String,
    ahead: i64, // commits ahead of upstream
    behind: i64,
    staged: Vec<GitStreamItem>,
    unstaged: Vec<GitStreamItem>,
    untracked: Vec<GitStreamItem>,
}

#[tauri::command]
fn git_status(repo: String) -> GitStatus {
    let is_repo = git_is_repo(repo.clone());
    if !is_repo {
        return GitStatus {
            is_repo: false,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            staged: Vec::new(),
            unstaged: Vec::new(),
            untracked: Vec::new(),
        };
    }
    let branch = run_git(&repo, &["branch", "--show-current"]).unwrap_or_default();
    // ahead/behind via @{upstream}
    let (ahead, behind) = run_git(&repo, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])
        .ok()
        .and_then(|s| {
            let mut it = s.split_whitespace();
            Some((it.next().unwrap_or("0").parse().unwrap_or(0), it.next().unwrap_or("0").parse().unwrap_or(0)))
        })
        .unwrap_or((0, 0));

    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut untracked = Vec::new();
    if let Ok(out) = run_git(&repo, &["status", "--porcelain=v1"]) {
        for line in out.lines() {
            if let Some(item) = parse_status_line(line) {
                let ix = item.index.as_str();
                let wt = item.worktree.as_str();
                if ix != " " && ix != "?" && ix != "!" {
                    staged.push(item.clone());
                } else if ix == "?" {
                    untracked.push(item.clone());
                }
                if wt != " " && wt != "?" && wt != "!" {
                    // worktree modification (may overlap with staged for MM entries)
                    unstaged.push(item);
                }
            }
        }
    }
    GitStatus { is_repo, branch, ahead, behind, staged, unstaged, untracked }
}

#[tauri::command]
fn git_add(repo: String, paths: Vec<String>) -> Result<(), String> {
    let mut args = vec!["add", "--"];
    args.extend(paths.iter().map(|p| p.as_str()));
    run_git(&repo, &args).map(|_| ())
}

#[tauri::command]
fn git_reset(repo: String, paths: Vec<String>) -> Result<(), String> {
    let mut args = vec!["reset", "--"];
    args.extend(paths.iter().map(|p| p.as_str()));
    run_git(&repo, &args).map(|_| ())
}

#[tauri::command]
fn git_discard(repo: String, paths: Vec<String>) -> Result<(), String> {
    let mut args = vec!["checkout", "--"];
    args.extend(paths.iter().map(|p| p.as_str()));
    run_git(&repo, &args).map(|_| ())
}

#[tauri::command]
fn git_commit(repo: String, message: String) -> Result<(), String> {
    let name = run_git(&repo, &["config", "user.name"]).unwrap_or_default();
    if name.is_empty() {
        return Err("尚未配置 git 身份：请先运行 git config --global user.name / user.email".to_string());
    }
    run_git(&repo, &["commit", "-m", &message]).map(|_| ())
}

// diff for a single file; staged=true uses --cached (index vs HEAD)
#[tauri::command]
fn git_diff(repo: String, path: String, staged: bool) -> Result<String, String> {
    if staged {
        run_git(&repo, &["diff", "--cached", "--", &path])
    } else {
        run_git(&repo, &["diff", "--", &path])
    }
}

#[derive(Serialize)]
struct GitLogEntry {
    hash: String,
    author: String,
    date: String,
    message: String,
}

#[tauri::command]
fn git_log(repo: String, count: usize) -> Result<Vec<GitLogEntry>, String> {
    let n = count.max(1).min(100).to_string();
    let out = run_git(
        &repo,
        &["log", &format!("-{}", n), "--pretty=format:%h|%an|%ad|%s", "--date=format:%Y-%m-%d %H:%M"],
    )?;
    let mut list = Vec::new();
    for line in out.lines() {
        let parts: Vec<&str> = line.splitn(4, '|').collect();
        if parts.len() == 4 {
            list.push(GitLogEntry {
                hash: parts[0].to_string(),
                author: parts[1].to_string(),
                date: parts[2].to_string(),
                message: parts[3].to_string(),
            });
        }
    }
    Ok(list)
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ============ Shell terminal (persistent pwsh via ConPTY) ============
// Uses portable-pty (ConPTY on Windows) so the shell runs fully in the
// background — no console window pops up. The user's PowerShell profile
// (with oh-my-posh) is loaded, so the terminal renders a real interactive
// prompt just like VSCode's integrated terminal. Output bytes are streamed
// verbatim to the front-end, which renders them with xterm.js.

#[derive(Serialize, Clone)]
struct ShellLine {
    kind: String, // "out"
    text: String,
}

struct ShellProc {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    pty: Box<dyn portable_pty::MasterPty + Send>,
    writer: Box<dyn std::io::Write + Send>,
}

#[derive(Default)]
struct ShellState(Mutex<Option<ShellProc>>);

fn spawn_shell_reader<R: std::io::Read + Send + 'static>(app: AppHandle, mut reader: R) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break, // EOF / error: process closed
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    if !text.is_empty() {
                        let _ = app.emit("shell-output", ShellLine { kind: "out".into(), text });
                    }
                }
            }
        }
        let _ = app.emit("shell-exit", ());
    });
}

// 探测可用的 PowerShell 7（pwsh）：优先常见安装路径，兜底依赖 PATH
fn find_pwsh() -> String {
    const CANDIDATES: &[&str] = &[
        r"C:\Program Files\PowerShell\7\pwsh.exe",
        r"C:\Program Files\PowerShell\7-preview\pwsh.exe",
        r"C:\Program Files\PowerShell\7.4\pwsh.exe",
        r"C:\Program Files\PowerShell\7.5\pwsh.exe",
    ];
    for p in CANDIDATES {
        if Path::new(p).is_file() {
            return p.to_string();
        }
    }
    "pwsh".to_string() // 回退到 PATH 查找
}

#[tauri::command]
fn shell_start(app: AppHandle, cwd: Option<String>) -> Result<(), String> {
    // stop any previous instance first
    {
        let state = app.state::<ShellState>();
        let mut guard = state.0.lock().unwrap();
        if let Some(mut p) = guard.take() {
            let _ = p.child.kill();
            let _ = p.child.wait();
        }
    }

    let pty_system = portable_pty::native_pty_system();
    let pair = pty_system
        .openpty(portable_pty::PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| format!("无法创建终端（ConPTY）：{}", e))?;

    let pwsh = find_pwsh();
    let mut cmd = portable_pty::CommandBuilder::new(&pwsh);
    cmd.arg("-NoLogo"); // keep profile (oh-my-posh) loaded
    cmd.arg("-NoExit");
    cmd.arg("-Command");
    cmd.arg("-");
    if let Some(c) = cwd {
        let c = c.trim();
        if !c.is_empty() && Path::new(c).is_dir() {
            cmd.cwd(c);
        }
    }

    // 官方顺序：先取 master 读写句柄，再 spawn
    let writer = pair.master.take_writer().map_err(|e| format!("无法获取终端输出：{}", e))?;
    let reader = pair.master.try_clone_reader().map_err(|e| format!("无法读取终端输出：{}", e))?;
    let pty = pair.master; // Box<dyn MasterPty + Send>

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("无法启动 PowerShell（{}）：{}。请确认已安装 PowerShell 7（pwsh）", pwsh, e))?;
    drop(pair.slave); // close slave in parent; child holds its own handle

    spawn_shell_reader(app.clone(), reader);

    let state = app.state::<ShellState>();
    *state.0.lock().unwrap() = Some(ShellProc { child, pty, writer });
    Ok(())
}

#[tauri::command]
fn shell_send(app: AppHandle, input: String) -> Result<(), String> {
    use std::io::Write;
    let state = app.state::<ShellState>();
    let mut guard = state.0.lock().unwrap();
    let proc = guard.as_mut().ok_or("Shell 未启动，请先重启终端")?;
    proc.writer.write_all(input.as_bytes()).map_err(|e| e.to_string())?;
    proc.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
fn shell_resize(app: AppHandle, rows: u16, cols: u16) -> Result<(), String> {
    let state = app.state::<ShellState>();
    let mut guard = state.0.lock().unwrap();
    if let Some(proc) = guard.as_mut() {
        let _ = proc.pty.resize(portable_pty::PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
    }
    Ok(())
}

#[tauri::command]
fn shell_stop(app: AppHandle) -> Result<(), String> {
    let state = app.state::<ShellState>();
    let mut guard = state.0.lock().unwrap();
    if let Some(mut p) = guard.take() {
        let _ = p.child.kill();
        let _ = p.child.wait();
        Ok(())
    } else {
        Err("Shell 未启动".to_string())
    }
}

// ============ System tray ============
fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show_i = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let palette_i = MenuItem::with_id(app, "palette", "打开命令面板", true, None::<&str>)?;
    let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_i, &palette_i, &quit_i])?;

    TrayIconBuilder::with_id("ilua-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("ILua")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "palette" => {
                let _ = app.emit("open-palette", ());
                show_main(app);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(&tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            setup_tray(app)?;
            Ok(())
        })
        .manage(ShellState::default())
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            app_version,
            app_data_dir_path,
            read_dir_tree,
            read_file_text,
            write_file_text,
            create_file,
            create_dir,
            delete_path,
            rename_path,
            path_exists,
            path_basename,
            path_dirname,
            path_join,
            pick_directory,
            pick_file,
            save_file_as,
            open_external,
            git_is_repo,
            git_init_repo,
            git_status,
            git_add,
            git_reset,
            git_discard,
            git_commit,
            git_diff,
            git_log,
            shell_start,
            shell_send,
            shell_resize,
            shell_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ILua application");
}
