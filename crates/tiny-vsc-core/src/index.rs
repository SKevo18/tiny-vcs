//! In-memory index of workspace files with fuzzy matching for quick open.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use parking_lot::{Mutex, RwLock};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

const MAX_FILES: usize = 1_000_000;

/// What the index includes.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IndexOptions {
    /// Gitignore-style globs to leave out (`files.exclude` and `search.exclude`).
    pub excludes: Vec<String>,
    /// Honor `.gitignore`, `.ignore` and the global git excludes.
    pub use_ignore_files: bool,
}

impl Default for IndexOptions {
    fn default() -> Self {
        Self { excludes: Vec::new(), use_ignore_files: true }
    }
}

#[derive(Default)]
struct Entry {
    files: RwLock<Arc<Vec<Box<str>>>>,
    options: Mutex<IndexOptions>,
    generation: AtomicU64,
    ready: AtomicBool,
    rebuild_scheduled: AtomicBool,
}

/// All workspace indexes, keyed by workspace root.
#[derive(Default)]
pub(crate) struct Indexes {
    map: Mutex<HashMap<PathBuf, Arc<Entry>>>,
}

impl Indexes {
    fn entry(&self, root: &Path) -> Arc<Entry> {
        self.map.lock().entry(root.to_path_buf()).or_default().clone()
    }

    pub(crate) fn remove(&self, root: &Path) {
        self.map.lock().remove(root);
    }
}

/// One quick-open result. `positions` are UTF-16 offsets of matched characters.
#[derive(Debug, Serialize)]
pub struct FileMatch {
    path: String,
    score: u32,
    positions: Vec<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildParams {
    root: PathBuf,
    #[serde(default)]
    options: Option<IndexOptions>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FindParams {
    root: PathBuf,
    query: String,
    #[serde(default = "default_limit")]
    limit: usize,
}

#[derive(Deserialize)]
struct RootParams {
    root: PathBuf,
}

const fn default_limit() -> usize {
    100
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "build" => {
            let BuildParams { root, options } = params(p)?;
            build(core, &root, options);
            reply(())
        }
        "find" => {
            let FindParams { root, query, limit } = params(p)?;
            let files = core.inner.indexes.entry(&root).files.read().clone();
            reply(blocking(move || Ok(find(&files, &query, limit))).await?)
        }
        "status" => {
            let RootParams { root } = params(p)?;
            let entry = core.inner.indexes.entry(&root);
            let count = entry.files.read().len();
            reply(json!({ "ready": entry.ready.load(Ordering::SeqCst), "count": count }))
        }
        "list" => {
            let RootParams { root } = params(p)?;
            let files = core.inner.indexes.entry(&root).files.read().clone();
            reply(&*files)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

/// Starts (re)building the index of `root` in the background and emits `index.ready` when done.
pub(crate) fn build(core: &Core, root: &Path, options: Option<IndexOptions>) {
    let entry = core.inner.indexes.entry(root);
    if let Some(options) = options {
        *entry.options.lock() = options;
    }
    let generation = entry.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let options = entry.options.lock().clone();
    let core = core.clone();
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        let started = Instant::now();
        let files = walk(&root, &options);
        if entry.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        let count = files.len();
        *entry.files.write() = Arc::new(files);
        entry.ready.store(true, Ordering::SeqCst);
        core.emit("index.ready", &json!({ "root": root, "count": count, "elapsedMs": started.elapsed().as_millis() as u64 }));
    });
}

/// Rebuilds the index shortly after files were created or removed. Bursts collapse into one walk.
pub(crate) fn schedule_rebuild(core: &Core, root: &Path) {
    let entry = core.inner.indexes.entry(root);
    if entry.rebuild_scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    let core = core.clone();
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        entry.rebuild_scheduled.store(false, Ordering::SeqCst);
        build(&core, &root, None);
    });
}

/// Builds the walker shared by the index and text search.
pub(crate) fn walker(root: &Path, use_ignore_files: bool, includes: &[String], excludes: &[String]) -> Result<WalkBuilder, RpcError> {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .parents(use_ignore_files)
        .ignore(use_ignore_files)
        .git_ignore(use_ignore_files)
        .git_global(use_ignore_files)
        .git_exclude(use_ignore_files)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git");
    let mut overrides = OverrideBuilder::new(root);
    for glob in includes.iter().filter(|g| !g.trim().is_empty()) {
        for variant in normalize_glob(glob) {
            overrides.add(&variant).map_err(RpcError::invalid_params)?;
        }
    }
    for glob in excludes.iter().filter(|g| !g.trim().is_empty()) {
        for variant in normalize_glob(glob) {
            overrides.add(&format!("!{variant}")).map_err(RpcError::invalid_params)?;
        }
    }
    builder.overrides(overrides.build().map_err(RpcError::invalid_params)?);
    Ok(builder)
}

/// Turns VS Code style globs into gitignore globs. `*.ts` matches at any depth and a bare folder
/// name also matches everything below it.
fn normalize_glob(glob: &str) -> Vec<String> {
    let glob = glob.trim().trim_start_matches("./").replace('\\', "/");
    let glob = glob.trim_end_matches('/');
    let anchored = if glob.contains('/') || glob.starts_with("**") { glob.to_owned() } else { format!("**/{glob}") };
    let names_files = anchored.contains('*') && anchored.rsplit('/').next().is_some_and(|last| last.contains('.'));
    if anchored.ends_with("/**") || names_files { vec![anchored] } else { vec![anchored.clone(), format!("{anchored}/**")] }
}

/// Converts an absolute path below `root` into a `/`-separated relative path.
pub(crate) fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let text = rel.to_string_lossy();
    Some(if cfg!(windows) { text.replace('\\', "/") } else { text.into_owned() })
}

fn walk(root: &Path, options: &IndexOptions) -> Vec<Box<str>> {
    let builder = match walker(root, options.use_ignore_files, &[], &options.excludes) {
        Ok(b) => b,
        Err(err) => {
            // A bad exclude glob in the settings should not leave quick open empty.
            tracing::warn!("ignoring invalid excludes for {}: {err}", root.display());
            match walker(root, options.use_ignore_files, &[], &[]) {
                Ok(b) => b,
                Err(_) => return Vec::new(),
            }
        }
    };
    let (tx, rx) = std::sync::mpsc::channel::<Box<str>>();
    let root_buf = root.to_path_buf();
    builder.build_parallel().run(|| {
        let tx = tx.clone();
        let root = root_buf.clone();
        Box::new(move |result| {
            let Ok(entry) = result else { return ignore::WalkState::Continue };
            if entry.file_type().is_some_and(|t| !t.is_dir())
                && let Some(rel) = relative(&root, entry.path())
                && tx.send(rel.into_boxed_str()).is_err()
            {
                return ignore::WalkState::Quit;
            }
            ignore::WalkState::Continue
        })
    });
    drop(tx);
    let mut files: Vec<Box<str>> = rx.into_iter().take(MAX_FILES).collect();
    files.sort_unstable();
    files
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Fuzzy-matches `query` against `files` and returns the best `limit` results, best first.
#[must_use]
pub fn find(files: &[Box<str>], query: &str, limit: usize) -> Vec<FileMatch> {
    let query = query.trim().replace('\\', "/");
    if query.is_empty() {
        return files.iter().take(limit).map(|p| FileMatch { path: p.to_string(), score: 0, positions: Vec::new() }).collect();
    }
    let pattern = Pattern::parse(&query, CaseMatching::Smart, Normalization::Smart);
    let match_names = !query.contains('/');
    let mut scored: Vec<(u32, usize)> = files
        .par_iter()
        .enumerate()
        .map_init(
            || (Matcher::new(Config::DEFAULT.match_paths()), Vec::new()),
            |(matcher, buf), (i, path)| {
                let score = pattern.score(Utf32Str::new(path, buf), matcher)?;
                let bonus = if match_names { pattern.score(Utf32Str::new(basename(path), buf), matcher).unwrap_or(0) } else { 0 };
                Some((score + bonus, i))
            },
        )
        .flatten()
        .collect();
    let order = |a: &(u32, usize), b: &(u32, usize)| b.0.cmp(&a.0).then_with(|| files[a.1].len().cmp(&files[b.1].len()));
    if scored.len() > limit {
        scored.select_nth_unstable_by(limit, order);
        scored.truncate(limit);
    }
    scored.sort_unstable_by(order);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let mut buf = Vec::new();
    scored
        .into_iter()
        .map(|(score, i)| {
            let path = &files[i];
            let mut indices = Vec::new();
            pattern.indices(Utf32Str::new(path, &mut buf), &mut matcher, &mut indices);
            indices.sort_unstable();
            indices.dedup();
            FileMatch { path: path.to_string(), score, positions: char_to_utf16(path, &indices) }
        })
        .collect()
}

fn char_to_utf16(text: &str, char_indices: &[u32]) -> Vec<u32> {
    if text.is_ascii() {
        return char_indices.to_vec();
    }
    let mut offsets = Vec::with_capacity(text.len());
    let mut utf16 = 0u32;
    for ch in text.chars() {
        offsets.push(utf16);
        utf16 += ch.len_utf16() as u32;
    }
    char_indices.iter().filter_map(|&i| offsets.get(i as usize).copied()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(paths: &[&str]) -> Vec<Box<str>> {
        paths.iter().map(|p| (*p).into()).collect()
    }

    #[test]
    fn prefers_file_name_matches() {
        let index = files(&["src/components/button.tsx", "src/lib/main.rs", "docs/maintenance.md", "src/main.ts"]);
        let results = find(&index, "main", 10);
        let paths: Vec<_> = results.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths[0], "src/main.ts");
        assert!(paths.contains(&"src/lib/main.rs"));
        assert!(!paths.contains(&"src/components/button.tsx"));
    }

    #[test]
    fn limits_and_reports_positions() {
        let index = files(&["a/foo.rs", "b/foo.rs", "c/foo.rs"]);
        let results = find(&index, "foo", 2);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].positions, vec![2, 3, 4]);
    }

    #[test]
    fn globs_normalize_like_vscode() {
        assert_eq!(normalize_glob("*.ts"), vec!["**/*.ts".to_owned()]);
        assert_eq!(normalize_glob("node_modules"), vec!["**/node_modules".to_owned(), "**/node_modules/**".to_owned()]);
        assert_eq!(normalize_glob("src/**"), vec!["src/**".to_owned()]);
    }

    #[test]
    fn walk_respects_gitignore_and_excludes() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        std::fs::create_dir_all(dir.path().join("src"))?;
        std::fs::create_dir_all(dir.path().join("target"))?;
        std::fs::create_dir_all(dir.path().join(".git"))?;
        std::fs::write(dir.path().join(".gitignore"), "target/\n")?;
        std::fs::write(dir.path().join("src/a.rs"), "")?;
        std::fs::write(dir.path().join("src/b.pyc"), "")?;
        std::fs::write(dir.path().join("target/out"), "")?;
        std::fs::write(dir.path().join(".git/HEAD"), "")?;
        let options = IndexOptions { excludes: vec!["**/*.pyc".into()], use_ignore_files: true };
        let found = walk(dir.path(), &options);
        assert_eq!(found, files(&[".gitignore", "src/a.rs"]));
        Ok(())
    }
}
