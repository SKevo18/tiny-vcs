//! Workspace text search (ripgrep's engine) and replace.
//!
//! `search.start` returns at once. Matches stream to the frontend in `search.results` batches and
//! the run ends with `search.done`. Searches run side by side, so the Search view, the TODO panel and
//! other windows do not stop each other. Each caller cancels its own previous search with `search.cancel`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use grep_matcher::Matcher as _;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use parking_lot::Mutex;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::Core;
use crate::index::{relative, walker};
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

const PREVIEW_MAX: usize = 300;
const PER_FILE_MAX: usize = 1000;

/// Running searches and their cancel flags.
#[derive(Default)]
pub(crate) struct Searches {
    active: Mutex<HashMap<u64, Arc<AtomicBool>>>,
}

/// What to look for.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextQuery {
    /// Literal text or a regular expression.
    pub pattern: String,
    /// Treat `pattern` as a regular expression.
    #[serde(default)]
    pub is_regex: bool,
    /// Match case exactly.
    #[serde(default)]
    pub case_sensitive: bool,
    /// Only match whole words.
    #[serde(default)]
    pub whole_word: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartParams {
    search_id: u64,
    root: PathBuf,
    query: TextQuery,
    #[serde(default)]
    includes: Vec<String>,
    #[serde(default)]
    excludes: Vec<String>,
    #[serde(default = "yes")]
    use_ignore_files: bool,
    #[serde(default = "default_max")]
    max_results: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelParams {
    search_id: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceParams {
    root: PathBuf,
    query: TextQuery,
    replacement: String,
    paths: Vec<String>,
}

const fn yes() -> bool {
    true
}

const fn default_max() -> usize {
    20_000
}

/// A matching line. `ranges` are UTF-16 offsets into `preview`, and `preview_offset` is the
/// UTF-16 column where the preview starts in the real line.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineMatch {
    line: u64,
    preview: String,
    preview_offset: u32,
    ranges: Vec<[u32; 2]>,
}

/// All matches in one file.
#[derive(Debug, Serialize)]
pub struct FileMatches {
    path: String,
    matches: Vec<LineMatch>,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "start" => {
            let StartParams { search_id, root, query, includes, excludes, use_ignore_files, max_results } = params(p)?;
            let matcher = build_matcher(&query)?;
            let builder = walker(&root, use_ignore_files, &includes, &excludes)?;
            let cancel = Arc::new(AtomicBool::new(false));
            core.inner.searches.active.lock().insert(search_id, cancel.clone());
            let core = core.clone();
            std::thread::spawn(move || run_search(&core, search_id, &root, &matcher, builder, &cancel, max_results));
            reply(json!({ "searchId": search_id }))
        }
        "cancel" => {
            let CancelParams { search_id } = params(p)?;
            if let Some(flag) = core.inner.searches.active.lock().remove(&search_id) {
                flag.store(true, Ordering::SeqCst);
            }
            reply(())
        }
        "replace" => {
            let ReplaceParams { root, query, replacement, paths } = params(p)?;
            reply(blocking(move || replace(&root, &query, &replacement, &paths)).await?)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

fn build_matcher(query: &TextQuery) -> Result<RegexMatcher, RpcError> {
    RegexMatcherBuilder::new()
        .case_insensitive(!query.case_sensitive)
        .word(query.whole_word)
        .fixed_strings(!query.is_regex)
        .line_terminator(Some(b'\n'))
        .build(&query.pattern)
        .map_err(|e| RpcError::new("invalidPattern", e.to_string()))
}

fn run_search(
    core: &Core,
    search_id: u64,
    root: &Path,
    matcher: &RegexMatcher,
    builder: ignore::WalkBuilder,
    cancel: &AtomicBool,
    max_results: usize,
) {
    let started = Instant::now();
    let total = AtomicUsize::new(0);
    let files = AtomicUsize::new(0);
    let (tx, rx) = std::sync::mpsc::channel::<FileMatches>();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let mut batch = Vec::new();
            let mut last = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(60)) {
                    Ok(file) => batch.push(file),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if !batch.is_empty() && (batch.len() >= 200 || last.elapsed() >= Duration::from_millis(60)) {
                    core.emit("search.results", &json!({ "searchId": search_id, "files": std::mem::take(&mut batch) }));
                    last = Instant::now();
                }
            }
            if !batch.is_empty() && !cancel.load(Ordering::SeqCst) {
                core.emit("search.results", &json!({ "searchId": search_id, "files": batch }));
            }
        });
        builder.build_parallel().run(|| {
            let tx = tx.clone();
            let mut searcher = SearcherBuilder::new().line_number(true).binary_detection(BinaryDetection::quit(0)).build();
            let total = &total;
            let files = &files;
            Box::new(move |result| {
                if cancel.load(Ordering::SeqCst) || total.load(Ordering::Relaxed) >= max_results {
                    return ignore::WalkState::Quit;
                }
                let Ok(entry) = result else { return ignore::WalkState::Continue };
                if !entry.file_type().is_some_and(|t| t.is_file()) {
                    return ignore::WalkState::Continue;
                }
                let mut sink = MatchSink { matcher, matches: Vec::new() };
                if searcher.search_path(matcher, entry.path(), &mut sink).is_err() || sink.matches.is_empty() {
                    return ignore::WalkState::Continue;
                }
                let Some(path) = relative(root, entry.path()) else { return ignore::WalkState::Continue };
                total.fetch_add(sink.matches.len(), Ordering::Relaxed);
                files.fetch_add(1, Ordering::Relaxed);
                if tx.send(FileMatches { path, matches: sink.matches }).is_err() {
                    return ignore::WalkState::Quit;
                }
                ignore::WalkState::Continue
            })
        });
        drop(tx);
    });
    let cancelled = cancel.load(Ordering::SeqCst);
    core.inner.searches.active.lock().remove(&search_id);
    let matches = total.load(Ordering::SeqCst);
    core.emit(
        "search.done",
        &json!({
            "searchId": search_id,
            "matchCount": matches,
            "fileCount": files.load(Ordering::SeqCst),
            "limitHit": matches >= max_results,
            "cancelled": cancelled,
            "elapsedMs": started.elapsed().as_millis() as u64,
        }),
    );
}

struct MatchSink<'a> {
    matcher: &'a RegexMatcher,
    matches: Vec<LineMatch>,
}

impl Sink for MatchSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _searcher: &Searcher, found: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        let mut line = found.bytes();
        while let [rest @ .., b'\n' | b'\r'] = line {
            line = rest;
        }
        let mut ranges = Vec::new();
        self.matcher
            .find_iter(line, |m| {
                ranges.push((m.start(), m.end()));
                ranges.len() < 100
            })
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        if ranges.is_empty() {
            return Ok(true);
        }
        self.matches.push(preview(line, found.line_number().unwrap_or(0), &ranges));
        Ok(self.matches.len() < PER_FILE_MAX)
    }
}

/// Cuts a long line around its first match and converts byte ranges to UTF-16 offsets.
fn preview(line: &[u8], line_number: u64, ranges: &[(usize, usize)]) -> LineMatch {
    let first = ranges[0].0;
    let mut start = if line.len() > PREVIEW_MAX { first.saturating_sub(40) } else { 0 };
    while start > 0 && (line[start] & 0xC0) == 0x80 {
        start -= 1;
    }
    let mut end = line.len().min(start + PREVIEW_MAX.max(ranges[0].1 - start));
    while end < line.len() && (line[end] & 0xC0) == 0x80 {
        end += 1;
    }
    let text = String::from_utf8_lossy(&line[start..end]);
    let utf16 = |bytes: &[u8]| String::from_utf8_lossy(bytes).encode_utf16().count() as u32;
    let preview_offset = utf16(&line[..start]);
    let ranges = ranges
        .iter()
        .filter(|(s, _)| *s >= start && *s < end)
        .map(|&(s, e)| [utf16(&line[start..s]), utf16(&line[start..e.min(end)])])
        .collect();
    LineMatch { line: line_number, preview: text.into_owned(), preview_offset, ranges }
}

fn replace(root: &Path, query: &TextQuery, replacement: &str, paths: &[String]) -> Result<Value, RpcError> {
    let mut pattern = if query.is_regex { query.pattern.clone() } else { regex::escape(&query.pattern) };
    if query.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    let regex = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!query.case_sensitive)
        .multi_line(true)
        .build()
        .map_err(|e| RpcError::new("invalidPattern", e.to_string()))?;
    let results: Vec<Result<usize, RpcError>> = paths
        .par_iter()
        .map(|rel| {
            let path = root.join(rel);
            let bytes = std::fs::read(&path)?;
            let (content, encoding, bom, binary) = crate::fs::decode(&bytes);
            if binary {
                return Ok(0);
            }
            let count = regex.find_iter(&content).count();
            if count == 0 {
                return Ok(0);
            }
            let replaced = if query.is_regex {
                regex.replace_all(&content, replacement)
            } else {
                regex.replace_all(&content, regex::NoExpand(replacement))
            };
            std::fs::write(&path, crate::fs::encode(&replaced, Some(encoding), bom))?;
            Ok(count)
        })
        .collect();
    let mut replacements = 0;
    let mut files = 0;
    let mut errors = Vec::new();
    for (rel, result) in paths.iter().zip(results) {
        match result {
            Ok(0) => {}
            Ok(n) => {
                replacements += n;
                files += 1;
            }
            Err(err) => errors.push(format!("{rel}: {}", err.message)),
        }
    }
    Ok(json!({ "replacements": replacements, "files": files, "errors": errors }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_reports_utf16_ranges() {
        let line = "let café = find(café);".as_bytes();
        let start = line.windows(5).position(|w| w == "find(".as_bytes()).unwrap_or_default();
        let m = preview(line, 3, &[(start, start + 4)]);
        assert_eq!(m.line, 3);
        assert_eq!(m.ranges, vec![[11, 15]]);
        assert_eq!(&m.preview.encode_utf16().collect::<Vec<_>>()[11..15], "find".encode_utf16().collect::<Vec<_>>());
    }

    #[test]
    fn preview_trims_long_lines() {
        let line = format!("{}needle{}", "x".repeat(1000), "y".repeat(1000));
        let m = preview(line.as_bytes(), 1, &[(1000, 1006)]);
        assert!(m.preview.len() <= PREVIEW_MAX + 10);
        assert_eq!(m.preview_offset, 960);
        assert_eq!(m.ranges, vec![[40, 46]]);
    }

    #[test]
    fn replace_literal_and_regex() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        std::fs::write(dir.path().join("a.txt"), "foo foo.bar foobar")?;
        let literal = TextQuery { pattern: "foo.bar".into(), is_regex: false, case_sensitive: true, whole_word: false };
        replace(dir.path(), &literal, "$1", &["a.txt".into()])?;
        assert_eq!(std::fs::read_to_string(dir.path().join("a.txt"))?, "foo $1 foobar");
        let regex = TextQuery { pattern: r"(f)oo".into(), is_regex: true, case_sensitive: true, whole_word: true };
        replace(dir.path(), &regex, "${1}x", &["a.txt".into()])?;
        assert_eq!(std::fs::read_to_string(dir.path().join("a.txt"))?, "fx $1 foobar");
        Ok(())
    }
}
