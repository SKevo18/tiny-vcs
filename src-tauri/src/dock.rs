//! The Dock icon on macOS. Its menu opens recent folders in new windows, like VS Code's, and its badge counts the
//! terminals that rang the bell while their window was in the background, like Terminal's.

use std::cell::OnceCell;
use std::path::Path;
use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, NSObjectProtocol, Sel};
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{NSApp, NSMenu, NSMenuItem};
use objc2_foundation::{NSObject, NSString};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tiny_vsc_core::Core;

/// Recent folders in the menu, as many as VS Code's Dock menu lists.
const MENU_FOLDERS: usize = 7;

/// The app the menu entries open windows in. AppKit calls the menu without a way to pass it along.
static APP: OnceLock<AppHandle> = OnceLock::new();

thread_local! {
    /// Menu items hold their target weakly, so the one target lives here for as long as the app.
    static TARGET: OnceCell<Retained<DockMenuTarget>> = const { OnceCell::new() };
}

define_class!(
    /// Runs the entries of the Dock menu. The entry of a recent folder carries the folder as its represented object.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "TinyVscDockMenuTarget"]
    struct DockMenuTarget;

    // SAFETY: NSObject already conforms to NSObjectProtocol, and the class adds nothing that breaks it.
    unsafe impl NSObjectProtocol for DockMenuTarget {}

    impl DockMenuTarget {
        #[unsafe(method(openRecentFolder:))]
        fn open_recent_folder(&self, item: &NSMenuItem) {
            let folder = item.representedObject().and_then(|object| object.downcast::<NSString>().ok());
            if let (Some(app), Some(folder)) = (APP.get(), folder) {
                crate::open_folder_or_log(app, folder.to_string());
            }
        }

        #[unsafe(method(newWindow:))]
        fn new_window(&self, _item: &NSMenuItem) {
            if let Some(app) = APP.get() {
                crate::open_or_log(app);
            }
        }
    }
);

impl DockMenuTarget {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        // SAFETY: `init` is NSObject's initializer, and the class has no fields of its own to set up.
        unsafe { msg_send![Self::alloc(mtm), init] }
    }
}

/// Gives the Dock icon its menu. Tao's application delegate has no `applicationDockMenu:`, so its class gets one.
pub fn install(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    if APP.set(app.clone()).is_err() {
        return;
    }
    let ns_app = NSApp(mtm);
    let Some(delegate) = ns_app.delegate() else {
        tracing::warn!("the app has no delegate to ask for a Dock menu");
        return;
    };
    let class = AsRef::<AnyObject>::as_ref(&*delegate).class();
    let selector = sel!(applicationDockMenu:);
    if class.responds_to(selector) {
        tracing::warn!("the app delegate already makes a Dock menu");
        return;
    }
    // SAFETY: `dock_menu` takes and returns what `applicationDockMenu:` does, which the type encoding spells out, and
    // the class has no such method, so nothing gets replaced.
    let added = unsafe {
        let imp = std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut NSMenu, Imp>(dock_menu);
        objc2::ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), selector, imp, c"@@:@".as_ptr())
    };
    if !added.as_bool() {
        tracing::warn!("cannot give the app delegate a Dock menu");
        return;
    }
    // AppKit may note which optional methods a delegate has when it is set, so setting it again shows it the new one.
    ns_app.setDelegate(Some(&delegate));
}

/// `applicationDockMenu:`, which AppKit calls on the main thread each time the Dock shows the menu.
unsafe extern "C-unwind" fn dock_menu(_delegate: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> *mut NSMenu {
    match (MainThreadMarker::new(), APP.get()) {
        (Some(mtm), Some(app)) => Retained::autorelease_return(menu(mtm, app)),
        _ => std::ptr::null_mut(),
    }
}

/// The recent folders, then New Window. AppKit adds the open windows and its own entries around them.
fn menu(mtm: MainThreadMarker, app: &AppHandle) -> Retained<NSMenu> {
    let target = TARGET.with(|target| target.get_or_init(|| DockMenuTarget::new(mtm)).clone());
    let menu = NSMenu::new(mtm);
    let home = app.path().home_dir().ok();
    let folders = recent_folders(app);
    for folder in &folders {
        let item = entry(mtm, &target, &tildify(folder, home.as_deref()), sel!(openRecentFolder:));
        // SAFETY: The item retains the string, and `openRecentFolder:` reads it back as one.
        unsafe { item.setRepresentedObject(Some(&NSString::from_str(folder))) };
        menu.addItem(&item);
    }
    if !folders.is_empty() {
        menu.addItem(&NSMenuItem::separatorItem(mtm));
    }
    menu.addItem(&entry(mtm, &target, "New Window", sel!(newWindow:)));
    menu
}

fn entry(mtm: MainThreadMarker, target: &DockMenuTarget, title: &str, action: Sel) -> Retained<NSMenuItem> {
    // SAFETY: The target has a method for `action` that takes the item, and TARGET keeps the target alive.
    unsafe {
        let item =
            NSMenuItem::initWithTitle_action_keyEquivalent(mtm.alloc(), &NSString::from_str(title), Some(action), &NSString::from_str(""));
        item.setTarget(Some(target.as_ref()));
        item
    }
}

/// The folders the frontend keeps under `recentWorkspaces`, newest first, that still exist.
fn recent_folders(app: &AppHandle) -> Vec<String> {
    let Some(Value::Array(folders)) = app.state::<Core>().state("recentWorkspaces") else { return Vec::new() };
    folders.iter().filter_map(Value::as_str).filter(|folder| Path::new(folder).is_dir()).take(MENU_FOLDERS).map(str::to_owned).collect()
}

/// Writes a path under the home folder with `~`, like File > Open Recent does.
fn tildify(path: &str, home: Option<&Path>) -> String {
    match home.and_then(|home| Path::new(path).strip_prefix(home).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_owned(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.to_owned(),
    }
}

/// Shows `count` on the Dock icon, or nothing for zero.
pub fn set_badge(app: &AppHandle, count: usize) {
    let shown = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let label = (count > 0).then(|| NSString::from_str(&count.to_string()));
        NSApp(mtm).dockTile().setBadgeLabel(label.as_deref());
    });
    if let Err(err) = shown {
        // Only a quitting app has no main thread to run on, and its icon leaves the Dock anyway.
        tracing::debug!("cannot badge the Dock icon: {err}");
    }
}
