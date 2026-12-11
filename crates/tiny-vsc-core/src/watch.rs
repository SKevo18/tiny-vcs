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

/// Active watchers, keyed by canonical workspace root.
#[derive(Default)]
pub(crate) struct Watchers {
    map: Mutex<HashMap<PathBuf, WatchEntry>>,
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
