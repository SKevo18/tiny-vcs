//! Desktop shell. Creates windows, the native menu, and forwards RPC calls to the core.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, Wry};
use tiny_vsc_core::{AppPaths, Core, EventSink, RpcError};

static WINDOWS: AtomicU32 = AtomicU32::new(0);
/// Set while a quit asks every window to close. A window whose user cancels clears it again.
static QUITTING: AtomicBool = AtomicBool::new(false);

struct TauriSink(AppHandle);

impl EventSink for TauriSink {
    fn emit(&self, topic: &str, payload: Value) {
        // Tauri event names allow no dots, so `fs.changed` travels as `fs:changed`.
        if let Err(err) = self.0.emit(&topic.replace('.', ":"), payload) {
            // Emitting only fails while the app is shutting down.
            tracing::debug!("cannot emit {topic}: {err}");
        }
    }
}

#[tauri::command]
async fn rpc(core: tauri::State<'_, Core>, method: String, params: Value) -> Result<Value, RpcError> {
    core.call(&method, params).await
}

#[tauri::command]
fn open_window(app: AppHandle, folder: Option<String>) -> Result<(), String> {
    create_window(&app, folder).map_err(|e| e.to_string())
}

/// One entry of the native Open Recent submenu.
#[derive(Debug, Clone, Deserialize)]
struct RecentEntry {
    path: String,
    label: String,
}

/// Recent folders and files shown in the native File > Open Recent submenu.
#[derive(Debug, Default)]
struct RecentMenu {
    folders: Vec<RecentEntry>,
    files: Vec<RecentEntry>,
}

/// Rebuilds the native menu with a new Open Recent list. Only macOS has a native menu.
#[tauri::command]
fn set_recent_menu(app: AppHandle, folders: Vec<RecentEntry>, files: Vec<RecentEntry>) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let state = app.state::<Mutex<RecentMenu>>();
    let mut recent = state.lock().map_err(|e| e.to_string())?;
    recent.folders = folders;
    recent.files = files;
    let menu = build_menu(&app, &recent).map_err(|e| e.to_string())?;
    drop(recent);
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

/// Parses `#rgb`, `#rrggbb` or `#rrggbbaa` into an opaque window color.
fn parse_color(text: &str) -> Option<Color> {
    let hex = text.trim().strip_prefix('#')?;
    let channel =
        |i: usize, len: usize| u8::from_str_radix(hex.get(i * len..(i + 1) * len)?, 16).ok().map(|v| if len == 1 { v * 17 } else { v });
    match hex.len() {
        3 => Some(Color(channel(0, 1)?, channel(1, 1)?, channel(2, 1)?, 255)),
        6 | 8 => Some(Color(channel(0, 2)?, channel(1, 2)?, channel(2, 2)?, 255)),
        _ => None,
    }
}

fn background_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("window-background"))
}

/// The editor background of the last theme, so new windows open in it instead of white.
fn saved_background(app: &AppHandle) -> Color {
    background_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| parse_color(&text))
        .unwrap_or(Color(0x1e, 0x1e, 0x1e, 255))
}

/// Paints every window in the theme's editor background and remembers it for the next launch.
#[tauri::command]
fn set_window_background(app: AppHandle, color: String) -> Result<(), String> {
    let parsed = parse_color(&color).ok_or_else(|| format!("invalid color {color}"))?;
    for window in app.webview_windows().values() {
        window.set_background_color(Some(parsed)).map_err(|e| e.to_string())?;
    }
    let file = background_file(&app).ok_or("no config directory")?;
    if std::fs::read_to_string(&file).ok().as_deref() != Some(color.as_str()) {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&file, &color).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    request_quit(&app);
}

#[tauri::command]
fn cancel_quit() {
    QUITTING.store(false, Ordering::SeqCst);
}

/// Whether the closing window ends the app session. Hot exit keeps untitled files only then,
/// which is on quit, or when the last window closes on Windows and Linux.
#[tauri::command]
fn close_ends_session(app: AppHandle) -> bool {
    QUITTING.load(Ordering::SeqCst) || (!cfg!(target_os = "macos") && app.webview_windows().len() <= 1)
}

/// Closes every window so each can save or keep its unsaved documents. The app exits after the last one.
fn request_quit(app: &AppHandle) {
    let windows = app.webview_windows();
    if windows.is_empty() {
        app.exit(0);
        return;
    }
    QUITTING.store(true, Ordering::SeqCst);
    for window in windows.values() {
        if let Err(err) = window.close() {
            // A window that is already closing needs no request.
            tracing::debug!("cannot close {}: {err}", window.label());
        }
    }
}

fn create_window(app: &AppHandle, folder: Option<String>) -> tauri::Result<()> {
    let n = WINDOWS.fetch_add(1, Ordering::SeqCst);
    let label = if n == 0 { "main".to_owned() } else { format!("window-{n}") };
    let init = json!({ "folder": folder });
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Tiny VSC")
        .inner_size(1440.0, 900.0)
        .min_inner_size(640.0, 400.0)
        .background_color(saved_background(app))
        .disable_drag_drop_handler()
        .initialization_script(format!("window.__TINY_VSC_INIT__ = {init};"));
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    // Windows and Linux get the custom title bar with its own menu and window controls, like VS Code.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    builder.build()?;
    Ok(())
}

/// One native menu entry. `Cmd` items carry the id of the frontend command they run.
enum Entry {
    Cmd(&'static str, &'static str),
    Sep,
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Cut,
    Copy,
    Paste,
    Fullscreen,
    Minimize,
    Maximize,
    CloseWindow,
    Recent,
}

use Entry::{Cmd, Sep};

const MENUS: &[(&str, &[Entry])] = &[
    (
        "Tiny VSC",
        &[
            Entry::About,
            Sep,
            Cmd("workbench.action.openSettings", "Settings..."),
            Cmd("workbench.action.openGlobalKeybindings", "Keyboard Shortcuts"),
            Sep,
            Entry::Services,
            Sep,
            Entry::Hide,
            Entry::HideOthers,
            Entry::ShowAll,
            Sep,
            Entry::Quit,
        ],
    ),
    (
        "File",
        &[
            Cmd("workbench.action.files.newUntitledFile", "New Text File"),
            Cmd("workbench.action.newWindow", "New Window"),
            Sep,
            Cmd("workbench.action.files.openFolder", "Open Folder..."),
            Entry::Recent,
            Sep,
            Cmd("workbench.action.files.save", "Save"),
            Cmd("workbench.action.files.saveAs", "Save As..."),
            Cmd("workbench.action.files.saveAll", "Save All"),
            Sep,
            Cmd("workbench.action.closeActiveEditor", "Close Editor"),
            Cmd("workbench.action.closeFolder", "Close Folder"),
            Cmd("workbench.action.closeWindow", "Close Window"),
        ],
    ),
    (
        "Edit",
        &[
            Cmd("undo", "Undo"),
            Cmd("redo", "Redo"),
            Sep,
            Entry::Cut,
            Entry::Copy,
            Entry::Paste,
            Cmd("editor.action.selectAll", "Select All"),
            Sep,
            Cmd("actions.find", "Find"),
            Cmd("editor.action.startFindReplaceAction", "Replace"),
            Sep,
            Cmd("workbench.action.findInFiles", "Find in Files"),
            Cmd("workbench.action.replaceInFiles", "Replace in Files"),
        ],
    ),
    (
        "View",
        &[
            Cmd("workbench.action.showCommands", "Command Palette..."),
            Cmd("workbench.action.searchEverywhere", "Search Everywhere..."),
            Sep,
            Cmd("workbench.view.explorer", "Explorer"),
            Cmd("workbench.view.search", "Search"),
            Cmd("workbench.view.scm", "Source Control"),
            Cmd("workbench.view.git", "Git Repository"),
            Cmd("workbench.view.github", "GitHub"),
            Sep,
            Cmd("workbench.actions.view.problems", "Problems"),
            Cmd("workbench.action.terminal.toggleTerminal", "Terminal"),
            Sep,
            Cmd("workbench.action.toggleSidebarVisibility", "Toggle Primary Side Bar"),
            Cmd("workbench.action.togglePanel", "Toggle Panel"),
            Cmd("workbench.action.toggleZenMode", "Zen Mode"),
            Sep,
            Cmd("workbench.action.zoomIn", "Zoom In"),
            Cmd("workbench.action.zoomOut", "Zoom Out"),
            Cmd("workbench.action.zoomReset", "Reset Zoom"),
            Sep,
            Entry::Fullscreen,
        ],
    ),
    (
        "Go",
        &[
            Cmd("workbench.action.navigateBack", "Back"),
            Cmd("workbench.action.navigateForward", "Forward"),
            Sep,
            Cmd("workbench.action.quickOpen", "Go to File..."),
            Cmd("workbench.action.gotoSymbol", "Go to Symbol in Editor..."),
            Cmd("workbench.action.showAllSymbols", "Go to Symbol in Workspace..."),
            Cmd("workbench.action.gotoLine", "Go to Line..."),
            Sep,
            Cmd("editor.action.revealDefinition", "Go to Definition"),
            Cmd("editor.action.goToReferences", "Go to References"),
        ],
    ),
    (
        "Git",
        &[
            Cmd("git.commit", "Commit"),
            Cmd("git.push", "Push"),
            Cmd("git.pull", "Pull"),
            Cmd("git.sync", "Sync"),
            Cmd("git.fetch", "Fetch"),
            Sep,
            Cmd("git.checkout", "Checkout Branch..."),
            Cmd("git.branch", "Create Branch..."),
            Cmd("git.merge", "Merge Branch..."),
            Cmd("git.stash", "Stash Changes"),
            Sep,
            Cmd("git.showGraph", "Commit Graph"),
            Cmd("git.showInsights", "Repository Insights"),
            Cmd("github.createPullRequest", "Create Pull Request..."),
        ],
    ),
    (
        "Terminal",
        &[
            Cmd("workbench.action.terminal.new", "New Terminal"),
            Cmd("workbench.action.terminal.split", "Split Terminal"),
            Sep,
            Cmd("workbench.action.tasks.runTask", "Run Task..."),
        ],
    ),
    ("Window", &[Entry::Minimize, Entry::Maximize, Sep, Entry::CloseWindow]),
    ("Help", &[Cmd("workbench.action.showWelcome", "Welcome"), Cmd("workbench.action.openRepository", "Tiny VSC on GitHub")]),
];

fn recent_submenu(app: &AppHandle, recent: &RecentMenu) -> tauri::Result<tauri::menu::Submenu<Wry>> {
    let mut sub = SubmenuBuilder::new(app, "Open Recent");
    for (i, entry) in recent.folders.iter().enumerate() {
        sub = sub.item(&MenuItemBuilder::with_id(format!("recent-folder:{i}"), &entry.label).build(app)?);
    }
    if !recent.folders.is_empty() && !recent.files.is_empty() {
        sub = sub.separator();
    }
    for (i, entry) in recent.files.iter().enumerate() {
        sub = sub.item(&MenuItemBuilder::with_id(format!("recent-file:{i}"), &entry.label).build(app)?);
    }
    if !recent.folders.is_empty() || !recent.files.is_empty() {
        sub = sub.separator();
    }
    sub.item(&MenuItemBuilder::with_id("cmd:workbench.action.openRecent", "More...").build(app)?)
        .item(&MenuItemBuilder::with_id("cmd:workbench.action.clearRecentFiles", "Clear Recently Opened").build(app)?)
        .build()
}

fn build_menu(app: &AppHandle, recent: &RecentMenu) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    for (title, entries) in MENUS {
        let mut sub = SubmenuBuilder::new(app, *title);
        for entry in *entries {
            sub = match entry {
                Cmd(command, label) => sub.item(&MenuItemBuilder::with_id(format!("cmd:{command}"), *label).build(app)?),
                Sep => sub.separator(),
                Entry::About => sub.about(None),
                Entry::Services => sub.services(),
                Entry::Hide => sub.hide(),
                Entry::HideOthers => sub.hide_others(),
                Entry::ShowAll => sub.show_all(),
                Entry::Quit => sub.item(&MenuItemBuilder::with_id("quit", "Quit Tiny VSC").accelerator("CmdOrCtrl+Q").build(app)?),
                Entry::Cut => sub.cut(),
                Entry::Copy => sub.copy(),
                Entry::Paste => sub.paste(),
                Entry::Fullscreen => sub.fullscreen(),
                Entry::Minimize => sub.minimize(),
                Entry::Maximize => sub.maximize(),
                Entry::CloseWindow => sub.close_window(),
                Entry::Recent => sub.item(&recent_submenu(app, recent)?),
            };
        }
        menu = menu.item(&sub.build()?);
    }
    menu.build()
}

fn on_menu(app: &AppHandle, id: &str) {
    if id == "quit" {
        request_quit(app);
        return;
    }
    if let Some(recent) = recent_entry(app, id) {
        open_recent(app, recent);
        return;
    }
    let Some(command) = id.strip_prefix("cmd:") else { return };
    match focused_window(app) {
        Some(window) => {
            if let Err(err) = window.emit_to(window.label(), "menu", command) {
                // The window is closing, so the command has no target any more.
                tracing::warn!("cannot deliver menu command {command}: {err}");
            }
        }
        None if matches!(command, "workbench.action.newWindow" | "workbench.action.files.openFolder" | "workbench.action.openRecent") => {
            open_or_log(app);
        }
        None => {}
    }
}

fn focused_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    windows.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.values().next()).cloned()
}

/// Looks up the folder or file behind a `recent-folder:<i>` or `recent-file:<i>` menu id.
fn recent_entry(app: &AppHandle, id: &str) -> Option<(&'static str, String)> {
    let (kind, index) = id.split_once(':')?;
    let index: usize = index.parse().ok()?;
    let state = app.state::<Mutex<RecentMenu>>();
    let recent = state.lock().ok()?;
    match kind {
        "recent-folder" => Some(("folder", recent.folders.get(index)?.path.clone())),
        "recent-file" => Some(("file", recent.files.get(index)?.path.clone())),
        _ => None,
    }
}

/// Opens a recent folder in the focused window, like VS Code, or in a new window when none is open.
fn open_recent(app: &AppHandle, (kind, path): (&'static str, String)) {
    match focused_window(app) {
        Some(window) => {
            if let Err(err) = window.emit_to(window.label(), "menu:recent", json!({ "kind": kind, "path": path })) {
                // The window is closing, so the entry has no target any more.
                tracing::warn!("cannot deliver recent entry {path}: {err}");
            }
        }
        None if kind == "folder" => {
            if let Err(err) = create_window(app, Some(path)) {
                // There is no window to show an error in, so the log is the only place for it.
                tracing::error!("cannot open a window: {err}");
            }
        }
        None => {}
    }
}

fn open_or_log(app: &AppHandle) {
    if let Err(err) = create_window(app, None) {
        // There is no window to show an error in, so the log is the only place for it.
        tracing::error!("cannot open a window: {err}");
    }
}

/// Serves webview HTML and files at `tiny-vsc-webview://localhost/<id>/...`, or `http://tiny-vsc-webview.localhost/<id>/...`
/// on Windows. The core checks each file against the webview's roots.
fn webview_protocol(ctx: tauri::UriSchemeContext<'_, Wry>, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    let core = ctx.app_handle().state::<Core>().inner().clone();
    let path = request.uri().path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let response = core.webview_response(&path);
        let built = tauri::http::Response::builder()
            .status(response.status)
            .header("Content-Type", response.mime)
            .header("Cache-Control", "no-cache")
            .header("Access-Control-Allow-Origin", "*")
            .body(response.body);
        match built {
            Ok(built) => responder.respond(built),
            // The status and headers are constants, so building only fails on a bug, and the iframe then gets nothing.
            Err(err) => tracing::error!("cannot build a webview response: {err}"),
        }
    });
}

/// Bundle identifier before the app was renamed. Tauri keeps the window positions and background under it.
const PREVIOUS_IDENTIFIER: &str = "dev.thicket.editor";

/// Starts the desktop app.
///
/// # Panics
///
/// Panics when the Tauri runtime cannot start, for example without a display.
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "tiny_vsc_app=info,tiny_vsc_core=info".into()),
        )
        .init();
    let initial_folder = std::env::args().nth(1).filter(|a| !a.starts_with('-'));
    let context = tauri::generate_context!();
    // Before the window state plugin reads its file from the folder.
    tiny_vsc_core::paths::adopt_previous_config_dir(&context.config().identifier, &[PREVIOUS_IDENTIFIER]);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .register_asynchronous_uri_scheme_protocol("tiny-vsc-webview", webview_protocol)
        .invoke_handler(tauri::generate_handler![
            rpc,
            open_window,
            quit_app,
            cancel_quit,
            close_ends_session,
            set_recent_menu,
            set_window_background
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let core = Core::new(Arc::new(TauriSink(handle.clone())), AppPaths::standard());
            app.manage(core);
            app.manage(Mutex::new(RecentMenu::default()));
            if cfg!(target_os = "macos") {
                app.set_menu(build_menu(&handle, &RecentMenu::default())?)?;
                app.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
            }
            create_window(&handle, initial_folder.clone())?;
            Ok(())
        })
        .build(context)
        .expect("failed to build the Tauri application");
    app.run(|app, event| match event {
        // macOS apps stay alive without windows, like VS Code, unless the last window closed because of a quit.
        RunEvent::ExitRequested { api, code: None, .. } if cfg!(target_os = "macos") && !QUITTING.load(Ordering::SeqCst) => {
            api.prevent_exit();
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: false, .. } => open_or_log(app),
        RunEvent::Exit => app.state::<Core>().shutdown(),
        _ => {}
    });
}
