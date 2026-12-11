//! Workspace lifecycle and file watching.
//!
//! `workspace.open` starts a recursive watcher and the file index for a folder. Changes are
//! debounced and pushed as `fs.changed`. Changes to git metadata (`HEAD`, refs, the index) are
//! reported separately as `git.changed` so the frontend refreshes repository state.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{EventKind, RecursiveMode};
use notify_debouncer_full::{Config, DebounceEventResult, DebouncedEvent, Debouncer, NoCache, new_debouncer_opt};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::index::{self, IndexOptions};
use crate::rpc::{RpcError, RpcResult, params, reply};
use crate::{Core, Inner};

const MAX_CHANGES: usize = 2000;

struct WatchEntry {
    refs: usize,
    _debouncer: Debouncer<notify::RecommendedWatcher, NoCache>,
}

/// Active watchers, keyed by canonical workspace root, and the watched files.
#[derive(Default)]
pub(crate) struct Watchers {
    map: Mutex<HashMap<PathBuf, WatchEntry>>,
    files: FileWatches,
}

/// Files followed with `workspace.watchFile`, like documents open in editors, wherever they live and through
/// symlinks. One non-recursive watcher on the folders that hold them reports their changes as `fs.fileChanged`,
/// under the paths the frontend gave.
#[derive(Default)]
struct FileWatches {
    /// Also serializes `watchFile` and `unwatchFile`. The event handler only takes `files`.
    debouncer: Mutex<Option<Debouncer<notify::RecommendedWatcher, NoCache>>>,
    files: Arc<Mutex<WatchedFiles>>,
}

#[derive(Default)]
struct WatchedFiles {
    /// Each path the frontend watches, with its canonical file and how many times it watches it.
    paths: HashMap<String, (PathBuf, usize)>,
    /// Watched folders, with how many watched paths live in each.
    dirs: HashMap<PathBuf, usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenParams {
    root: PathBuf,
    #[serde(default)]
    index: Option<IndexOptions>,
}

#[derive(Deserialize)]
struct RootParams {
    root: PathBuf,
}

#[derive(Deserialize)]
struct FileParams {
    path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ChangeKind {
    Create,
    Modify,
    Remove,
    Rename,
}

#[derive(Debug, Serialize)]
struct Change {
    path: String,
    kind: ChangeKind,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "open" => {
            let OpenParams { root, index } = params(p)?;
            let root = dunce_canonicalize(&root)?;
            open(core, &root)?;
            index::build(core, &root, index);
            reply(json!({ "root": root }))
        }
        "close" => {
            let RootParams { root } = params(p)?;
            close(core, &root);
            reply(())
        }
        "watchFile" => {
            let FileParams { path } = params(p)?;
            watch_file(core, path)?;
            reply(())
        }
        "unwatchFile" => {
            let FileParams { path } = params(p)?;
            unwatch_file(core, &path);
            reply(())
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

/// Canonicalizes without the `\\?\` prefix Windows adds, which other tools do not understand.
fn dunce_canonicalize(path: &Path) -> Result<PathBuf, RpcError> {
    let canonical = std::fs::canonicalize(path)?;
    if cfg!(windows) {
        let text = canonical.to_string_lossy();
        if let Some(stripped) = text.strip_prefix(r"\\?\")
            && !stripped.starts_with("UNC\\")
        {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canonical)
}

fn open(core: &Core, root: &Path) -> Result<(), RpcError> {
    let mut map = core.inner.watchers.map.lock();
    if let Some(entry) = map.get_mut(root) {
        entry.refs += 1;
        return Ok(());
    }
    let weak: Weak<Inner> = Arc::downgrade(&core.inner);
    let watched_root = root.to_path_buf();
    // The platform's recommended file id cache walks the whole tree before the watch starts, seconds
    // for a large repository, and only joins the two halves of a rename. The frontend handles each
    // changed path on its own, so it needs no such join.
    let config = Config::default().with_timeout(Duration::from_millis(150));
    let mut debouncer = new_debouncer_opt::<_, notify::RecommendedWatcher, NoCache>(
        config,
        move |result: DebounceEventResult| {
            let Some(inner) = weak.upgrade() else { return };
            let core = Core { inner };
            match result {
                Ok(events) => handle_events(&core, &watched_root, events),
                Err(errors) => {
                    // The watcher keeps running after transient errors such as a vanished directory.
                    for err in errors {
                        tracing::warn!("watch error in {}: {err}", watched_root.display());
                    }
                }
            }
        },
        NoCache,
    )
    .map_err(|e| RpcError::failed(format!("cannot watch {}: {e}", root.display())))?;
    debouncer.watch(root, RecursiveMode::Recursive).map_err(|e| RpcError::failed(format!("cannot watch {}: {e}", root.display())))?;
    map.insert(root.to_path_buf(), WatchEntry { refs: 1, _debouncer: debouncer });
    Ok(())
}

fn close(core: &Core, root: &Path) {
    let mut map = core.inner.watchers.map.lock();
    let Some(entry) = map.get_mut(root) else { return };
    entry.refs = entry.refs.saturating_sub(1);
    if entry.refs == 0 {
        map.remove(root);
        core.inner.indexes.remove(root);
    }
}

/// The real path of a file, through symlinks. A missing file resolves through its folder, so its
/// watch notices when the file comes back.
fn canonical_file(path: &Path) -> Result<PathBuf, RpcError> {
    if let Ok(real) = dunce_canonicalize(path) {
        return Ok(real);
    }
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(RpcError::failed(format!("cannot watch {}", path.display())));
    };
    Ok(dunce_canonicalize(parent)?.join(name))
}

fn file_debouncer(core: &Core, files: &Arc<Mutex<WatchedFiles>>) -> Result<Debouncer<notify::RecommendedWatcher, NoCache>, RpcError> {
    let weak: Weak<Inner> = Arc::downgrade(&core.inner);
    let files = Arc::clone(files);
    let config = Config::default().with_timeout(Duration::from_millis(150));
    new_debouncer_opt::<_, notify::RecommendedWatcher, NoCache>(
        config,
        move |result: DebounceEventResult| {
            let Some(inner) = weak.upgrade() else { return };
            match result {
                Ok(events) => {
                    let paths = changed_files(&files.lock(), &events);
                    if !paths.is_empty() {
                        Core { inner }.emit("fs.fileChanged", &json!({ "paths": paths }));
                    }
                }
                Err(errors) => {
                    // The watcher keeps running after transient errors such as a vanished folder.
                    for err in errors {
                        tracing::warn!("file watch error: {err}");
                    }
                }
            }
        },
        NoCache,
    )
    .map_err(|e| RpcError::failed(format!("cannot watch files: {e}")))
}

/// The watched paths that `events` touch. A rescan, after the system dropped events, reports all of them.
fn changed_files(files: &WatchedFiles, events: &[DebouncedEvent]) -> Vec<String> {
    let rescan = events.iter().any(|e| e.event.need_rescan());
    let touches = |file: &Path| events.iter().any(|e| change_kind(e.event.kind).is_some() && e.event.paths.iter().any(|path| path == file));
    files.paths.iter().filter(|(_, (file, _))| rescan || touches(file)).map(|(path, _)| path.clone()).collect()
}

/// Forgets one watched path in `dir`. Returns whether no watched path is left there.
fn release_dir(files: &mut WatchedFiles, dir: &Path) -> bool {
    let Some(count) = files.dirs.get_mut(dir) else { return false };
    *count = count.saturating_sub(1);
    if *count > 0 {
        return false;
    }
    files.dirs.remove(dir);
    true
}

fn watch_file(core: &Core, path: String) -> Result<(), RpcError> {
    let watches = &core.inner.watchers.files;
    let mut debouncer = watches.debouncer.lock();
    if let Some((_, count)) = watches.files.lock().paths.get_mut(&path) {
        *count += 1;
        return Ok(());
    }
    let file = canonical_file(Path::new(&path))?;
    let Some(dir) = file.parent().map(Path::to_path_buf) else {
        return Err(RpcError::failed(format!("cannot watch {path}")));
    };
    let first_in_dir = {
        let mut files = watches.files.lock();
        let count = files.dirs.entry(dir.clone()).or_default();
        *count += 1;
        *count == 1
    };
    if first_in_dir {
        if debouncer.is_none() {
            *debouncer = Some(file_debouncer(core, &watches.files)?);
        }
        if let Some(debouncer) = debouncer.as_mut()
            && let Err(err) = debouncer.watch(&dir, RecursiveMode::NonRecursive)
        {
            release_dir(&mut watches.files.lock(), &dir);
            return Err(RpcError::failed(format!("cannot watch {}: {err}", dir.display())));
        }
    }
    watches.files.lock().paths.insert(path, (file, 1));
    Ok(())
}

fn unwatch_file(core: &Core, path: &str) {
    let watches = &core.inner.watchers.files;
    let mut debouncer = watches.debouncer.lock();
    let unused_dir = {
        let mut files = watches.files.lock();
        let Some((_, count)) = files.paths.get_mut(path) else { return };
        *count -= 1;
        if *count > 0 {
            return;
        }
        let Some((file, _)) = files.paths.remove(path) else { return };
        file.parent().filter(|dir| release_dir(&mut files, dir)).map(Path::to_path_buf)
    };
    if let Some(dir) = unused_dir
        && let Some(debouncer) = debouncer.as_mut()
        && let Err(err) = debouncer.unwatch(&dir)
    {
        // The folder may be gone already, which ended its watch anyway.
        tracing::debug!("cannot unwatch {}: {err}", dir.display());
    }
}

fn change_kind(kind: EventKind) -> Option<ChangeKind> {
    match kind {
        EventKind::Create(_) => Some(ChangeKind::Create),
        EventKind::Remove(_) => Some(ChangeKind::Remove),
        EventKind::Modify(ModifyKind::Name(_)) => Some(ChangeKind::Rename),
        EventKind::Modify(ModifyKind::Metadata(_)) | EventKind::Access(_) => None,
        EventKind::Modify(_) | EventKind::Any | EventKind::Other => Some(ChangeKind::Modify),
    }
}

/// Splits a path at its `.git` component. Returns the part inside the git directory, if any.
fn git_internal(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    while let Some(component) = components.next() {
        if component == Component::Normal(".git".as_ref()) {
            return Some(components.as_path().to_path_buf());
        }
    }
    None
}

/// Whether a change inside `.git` affects what the UI shows (branches, HEAD, staged files).
fn is_relevant_git_change(inner: &Path) -> bool {
    let text = inner.to_string_lossy().replace('\\', "/");
    if text.ends_with(".lock") || text.starts_with("objects") || text.starts_with("logs") {
        return false;
    }
    text == "HEAD"
        || text == "index"
        || text == "packed-refs"
        || text == "FETCH_HEAD"
        || text == "ORIG_HEAD"
        || text.ends_with("_HEAD")
        || text.starts_with("refs")
        || text.starts_with("rebase-merge")
        || text.starts_with("rebase-apply")
}

/// The changes of one debounced batch, one per path.
#[derive(Default)]
struct Batch {
    changes: Vec<Change>,
    git_changed: bool,
    structural: bool,
}

/// Folds events into one change per path. FSEvents reports every flag a path collected in one
/// event, so a file that was written and then moved to the Trash arrives as a rename followed by a
/// modify. A modify never replaces an earlier kind, because listeners such as the explorer only
/// reload a folder for creates, removes and renames.
fn collect_changes(events: Vec<DebouncedEvent>) -> Batch {
    let mut batch = Batch::default();
    let mut seen: HashMap<PathBuf, usize> = HashMap::new();
    for event in events {
        let Some(kind) = change_kind(event.event.kind) else { continue };
        for path in &event.event.paths {
            if let Some(inner) = git_internal(path) {
                batch.git_changed |= is_relevant_git_change(&inner);
                continue;
            }
            batch.structural |= kind != ChangeKind::Modify;
            if let Some(&i) = seen.get(path) {
                if kind != ChangeKind::Modify {
                    batch.changes[i].kind = kind;
                }
            } else if batch.changes.len() < MAX_CHANGES {
                seen.insert(path.clone(), batch.changes.len());
                batch.changes.push(Change { path: path.to_string_lossy().into_owned(), kind });
            }
        }
    }
    batch
}

fn handle_events(core: &Core, root: &Path, events: Vec<DebouncedEvent>) {
    let Batch { changes, git_changed, structural } = collect_changes(events);
    if !changes.is_empty() {
        let overflow = changes.len() >= MAX_CHANGES;
        core.emit("fs.changed", &json!({ "root": root, "changes": changes, "overflow": overflow }));
    }
    if git_changed {
        core.emit("git.changed", &json!({ "root": root }));
    }
    if structural {
        index::schedule_rebuild(core, root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{DataChange, RenameMode};
    use std::time::Instant;

    #[test]
    fn classifies_git_paths() {
        let inner = git_internal(Path::new("/repo/.git/refs/heads/main"));
        assert_eq!(inner.as_deref(), Some(Path::new("refs/heads/main")));
        assert!(is_relevant_git_change(Path::new("refs/heads/main")));
        assert!(is_relevant_git_change(Path::new("HEAD")));
        assert!(!is_relevant_git_change(Path::new("index.lock")));
        assert!(!is_relevant_git_change(Path::new("objects/ab/cdef")));
        assert!(git_internal(Path::new("/repo/src/git.rs")).is_none());
    }

    #[test]
    fn reports_watched_files_under_each_watched_path() {
        let file = PathBuf::from("/real/notes.txt");
        let mut files = WatchedFiles::default();
        files.paths.insert("/real/notes.txt".to_owned(), (file.clone(), 1));
        files.paths.insert("/link/notes.txt".to_owned(), (file.clone(), 1));
        files.paths.insert("/real/other.txt".to_owned(), (PathBuf::from("/real/other.txt"), 1));
        let modify = DebouncedEvent::new(
            notify::Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content))).add_path(file),
            Instant::now(),
        );
        let mut changed = changed_files(&files, &[modify]);
        changed.sort();
        assert_eq!(changed, ["/link/notes.txt", "/real/notes.txt"]);

        let rescan = DebouncedEvent::new(
            notify::Event::new(EventKind::Other).set_flag(notify::event::Flag::Rescan).add_path(PathBuf::from("/")),
            Instant::now(),
        );
        assert_eq!(changed_files(&files, &[rescan]).len(), 3);
    }

    #[test]
    fn modify_keeps_an_earlier_rename() {
        let path = PathBuf::from("/repo/notes.txt");
        let event = |kind| DebouncedEvent::new(notify::Event::new(kind).add_path(path.clone()), Instant::now());
        let batch = collect_changes(vec![
            event(EventKind::Modify(ModifyKind::Name(RenameMode::Any))),
            event(EventKind::Modify(ModifyKind::Data(DataChange::Content))),
        ]);
        assert_eq!(batch.changes.len(), 1);
        assert_eq!(batch.changes[0].kind, ChangeKind::Rename);
        assert!(batch.structural);
    }
}
