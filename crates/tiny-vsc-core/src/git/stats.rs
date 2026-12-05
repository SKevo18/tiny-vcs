//! Repository statistics for the insights page.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use chrono::{Datelike, Duration, NaiveDate};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::run;
use crate::rpc::{RpcResult, blocking, params, reply};

const TOP_AUTHORS_WITH_SERIES: usize = 12;
const MAX_AUTHORS: usize = 200;
const MAX_HOTSPOTS: usize = 60;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatsParams {
    repo: PathBuf,
    #[serde(default)]
    rev: Option<String>,
    #[serde(default)]
    since: Option<String>,
    #[serde(default = "default_max")]
    max_commits: usize,
}

const fn default_max() -> usize {
    50_000
}

#[derive(Deserialize)]
struct RepoParams {
    repo: PathBuf,
}

/// Totals over the analyzed range.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    commits: u32,
    additions: u64,
    deletions: u64,
    authors: u32,
    files_touched: u32,
    first_time: i64,
    last_time: i64,
}

/// Activity in one ISO week, starting on Monday.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Week {
    start: String,
    commits: u32,
    additions: u64,
    deletions: u64,
    authors: u32,
}

/// Per-author totals. `index` is the contribution index (shares of commits, changed lines, active
/// days and touched files, weighted and summing to 100 over all authors).
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Author {
    name: String,
    email: String,
    commits: u32,
    additions: u64,
    deletions: u64,
    files: u32,
    active_days: u32,
    first: i64,
    last: i64,
    index: f64,
    /// Commits per week, aligned with [`Stats::weeks`]. Only filled for the top authors.
    weekly: Vec<u32>,
}

/// A frequently changed file that still exists.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hotspot {
    path: String,
    commits: u32,
    additions: u64,
    deletions: u64,
    authors: u32,
}

/// Result of `git.stats`.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    totals: Totals,
    days: Vec<(String, u32)>,
    weeks: Vec<Week>,
    /// `punchcard[weekday][hour]`, Monday first, in each author's local time.
    punchcard: Vec<Vec<u32>>,
    authors: Vec<Author>,
    hotspots: Vec<Hotspot>,
    truncated: bool,
}

/// Lines and files per extension in the current tree.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Language {
    ext: String,
    files: u32,
    lines: u64,
    bytes: u64,
}

struct CommitRecord {
    name: String,
    email: String,
    time: i64,
    date: NaiveDate,
    hour: usize,
    files: Vec<(u64, u64, String)>,
}

pub(super) async fn dispatch_stats(p: Value) -> RpcResult {
    let StatsParams { repo, rev, since, max_commits } = params(p)?;
    let rev = rev.unwrap_or_else(|| "HEAD".to_owned());
    let mut args = vec![
        "log".to_owned(),
        rev.clone(),
        "--no-merges".to_owned(),
        "--no-renames".to_owned(),
        "--numstat".to_owned(),
        "--format=%x1e%aN%x1f%aE%x1f%at%x1f%ai".to_owned(),
        format!("--max-count={max_commits}"),
    ];
    if let Some(since) = since.filter(|s| !s.is_empty()) {
        args.push(format!("--since={since}"));
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let tree_args = ["ls-tree", "-r", "-z", "--name-only", rev.as_str()];
    let (log, tree) = tokio::join!(run(&repo, &arg_refs), run(&repo, &tree_args));
    let log = match log {
        Ok(out) => out,
        Err(err) if err.message.contains("does not have any commits") || err.message.contains("unknown revision") => {
            return reply(Stats::default());
        }
        Err(err) => return Err(err),
    };
    let tree = tree.unwrap_or_default();
    reply(
        blocking(move || {
            let records = parse(&String::from_utf8_lossy(&log));
            let existing: HashSet<String> =
                String::from_utf8_lossy(&tree).split('\0').filter(|s| !s.is_empty()).map(str::to_owned).collect();
            let truncated = records.len() >= max_commits;
            let mut stats = aggregate(&records, &existing);
            stats.truncated = truncated;
            Ok(stats)
        })
        .await?,
    )
}

fn parse(text: &str) -> Vec<CommitRecord> {
    text.split('\x1e')
        .filter_map(|chunk| {
            let mut lines = chunk.lines();
            let header = lines.next()?;
            let f: Vec<&str> = header.splitn(4, '\x1f').collect();
            if f.len() < 4 || f[3].len() < 13 {
                return None;
            }
            let date = NaiveDate::parse_from_str(&f[3][..10], "%Y-%m-%d").ok()?;
            let hour = f[3][11..13].parse::<usize>().ok()?.min(23);
            let files = lines
                .filter_map(|line| {
                    let mut parts = line.splitn(3, '\t');
                    let adds = parts.next()?;
                    let dels = parts.next()?;
                    let path = parts.next()?;
                    Some((adds.parse().unwrap_or(0), dels.parse().unwrap_or(0), path.to_owned()))
                })
                .collect();
            Some(CommitRecord { name: f[0].to_owned(), email: f[1].to_owned(), time: f[2].parse().unwrap_or(0), date, hour, files })
        })
        .collect()
}

fn monday(date: NaiveDate) -> NaiveDate {
    date - Duration::days(i64::from(date.weekday().num_days_from_monday()))
}

#[derive(Default)]
struct AuthorAgg {
    name: String,
    email: String,
    commits: u32,
    additions: u64,
    deletions: u64,
    files: HashSet<String>,
    days: HashSet<NaiveDate>,
    first: i64,
    last: i64,
    weekly: HashMap<NaiveDate, u32>,
}

#[derive(Default)]
struct WeekAgg {
    commits: u32,
    additions: u64,
    deletions: u64,
    authors: HashSet<String>,
}

#[derive(Default)]
struct FileAgg {
    commits: u32,
    additions: u64,
    deletions: u64,
    authors: HashSet<String>,
}

fn aggregate(records: &[CommitRecord], existing: &HashSet<String>) -> Stats {
    let mut days: BTreeMap<NaiveDate, u32> = BTreeMap::new();
    let mut weeks: BTreeMap<NaiveDate, WeekAgg> = BTreeMap::new();
    let mut punchcard = vec![vec![0u32; 24]; 7];
    let mut authors: HashMap<String, AuthorAgg> = HashMap::new();
    let mut files: HashMap<&str, FileAgg> = HashMap::new();
    let mut totals = Totals { first_time: i64::MAX, ..Totals::default() };

    for record in records {
        let key = record.email.to_lowercase();
        let (adds, dels) = record.files.iter().fold((0, 0), |(a, d), f| (a + f.0, d + f.1));
        totals.commits += 1;
        totals.additions += adds;
        totals.deletions += dels;
        totals.first_time = totals.first_time.min(record.time);
        totals.last_time = totals.last_time.max(record.time);
        *days.entry(record.date).or_default() += 1;
        punchcard[record.date.weekday().num_days_from_monday() as usize][record.hour] += 1;

        let week_start = monday(record.date);
        let week = weeks.entry(week_start).or_default();
        week.commits += 1;
        week.additions += adds;
        week.deletions += dels;
        week.authors.insert(key.clone());

        let author = authors.entry(key.clone()).or_insert_with(|| AuthorAgg {
            name: record.name.clone(),
            email: record.email.clone(),
            first: record.time,
            last: record.time,
            ..AuthorAgg::default()
        });
        author.commits += 1;
        author.additions += adds;
        author.deletions += dels;
        author.days.insert(record.date);
        author.first = author.first.min(record.time);
        author.last = author.last.max(record.time);
        *author.weekly.entry(week_start).or_default() += 1;

        for (a, d, path) in &record.files {
            author.files.insert(path.clone());
            let file = files.entry(path.as_str()).or_default();
            file.commits += 1;
            file.additions += a;
            file.deletions += d;
            file.authors.insert(key.clone());
        }
    }
    if totals.commits == 0 {
        totals.first_time = 0;
    }
    totals.authors = authors.len() as u32;
    totals.files_touched = files.len() as u32;

    let week_starts = contiguous_weeks(&weeks);
    let weeks_out = week_starts
        .iter()
        .map(|start| {
            let agg = weeks.get(start);
            Week {
                start: start.to_string(),
                commits: agg.map_or(0, |w| w.commits),
                additions: agg.map_or(0, |w| w.additions),
                deletions: agg.map_or(0, |w| w.deletions),
                authors: agg.map_or(0, |w| w.authors.len() as u32),
            }
        })
        .collect();

    Stats {
        authors: rank_authors(authors, &week_starts),
        hotspots: hotspots(files, existing),
        days: days.into_iter().map(|(d, n)| (d.to_string(), n)).collect(),
        weeks: weeks_out,
        punchcard,
        totals,
        truncated: false,
    }
}

fn contiguous_weeks(weeks: &BTreeMap<NaiveDate, WeekAgg>) -> Vec<NaiveDate> {
    let (Some(first), Some(last)) = (weeks.keys().next(), weeks.keys().next_back()) else { return Vec::new() };
    let mut out = Vec::new();
    let mut current = *first;
    while current <= *last {
        out.push(current);
        current += Duration::days(7);
    }
    out
}

fn rank_authors(authors: HashMap<String, AuthorAgg>, week_starts: &[NaiveDate]) -> Vec<Author> {
    let sum = |f: &dyn Fn(&AuthorAgg) -> f64| authors.values().map(f).sum::<f64>().max(1.0);
    let total_commits = sum(&|a| f64::from(a.commits));
    let total_lines = sum(&|a| (a.additions + a.deletions) as f64);
    let total_days = sum(&|a| a.days.len() as f64);
    let total_files = sum(&|a| a.files.len() as f64);
    let mut out: Vec<(Author, HashMap<NaiveDate, u32>)> = authors
        .into_values()
        .map(|a| {
            let index = 100.0
                * (0.35 * f64::from(a.commits) / total_commits
                    + 0.35 * (a.additions + a.deletions) as f64 / total_lines
                    + 0.15 * a.days.len() as f64 / total_days
                    + 0.15 * a.files.len() as f64 / total_files);
            (
                Author {
                    name: a.name,
                    email: a.email,
                    commits: a.commits,
                    additions: a.additions,
                    deletions: a.deletions,
                    files: a.files.len() as u32,
                    active_days: a.days.len() as u32,
                    first: a.first,
                    last: a.last,
                    index,
                    weekly: Vec::new(),
                },
                a.weekly,
            )
        })
        .collect();
    out.sort_by(|a, b| b.0.index.total_cmp(&a.0.index).then_with(|| b.0.commits.cmp(&a.0.commits)));
    out.truncate(MAX_AUTHORS);
    out.into_iter()
        .enumerate()
        .map(|(rank, (mut author, weekly))| {
            if rank < TOP_AUTHORS_WITH_SERIES {
                author.weekly = week_starts.iter().map(|w| weekly.get(w).copied().unwrap_or(0)).collect();
            }
            author
        })
        .collect()
}

fn hotspots(files: HashMap<&str, FileAgg>, existing: &HashSet<String>) -> Vec<Hotspot> {
    let mut out: Vec<Hotspot> = files
        .into_iter()
        .filter(|(path, _)| existing.is_empty() || existing.contains(*path))
        .map(|(path, f)| Hotspot {
            path: path.to_owned(),
            commits: f.commits,
            additions: f.additions,
            deletions: f.deletions,
            authors: f.authors.len() as u32,
        })
        .collect();
    out.sort_by(|a, b| b.commits.cmp(&a.commits).then_with(|| (b.additions + b.deletions).cmp(&(a.additions + a.deletions))));
    out.truncate(MAX_HOTSPOTS);
    out
}

pub(super) async fn dispatch_languages(p: Value) -> RpcResult {
    let RepoParams { repo } = params(p)?;
    let listing = run(&repo, &["ls-files", "-z"]).await?;
    reply(blocking(move || Ok(languages(&repo, &String::from_utf8_lossy(&listing)))).await?)
}

fn extension_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => ext.to_lowercase(),
        _ => name.to_owned(),
    }
}

fn languages(repo: &Path, listing: &str) -> Vec<Language> {
    let counted: Vec<(String, u64, u64)> = listing
        .split('\0')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .par_iter()
        .filter_map(|rel| {
            let path = repo.join(rel);
            let meta = std::fs::metadata(&path).ok()?;
            if !meta.is_file() || meta.len() > 2 * 1024 * 1024 {
                return None;
            }
            let bytes = std::fs::read(&path).ok()?;
            if bytes[..bytes.len().min(8192)].contains(&0) {
                return None;
            }
            let lines = bytes.iter().filter(|&&b| b == b'\n').count() as u64 + u64::from(!bytes.is_empty() && bytes.last() != Some(&b'\n'));
            Some((extension_of(rel), lines, meta.len()))
        })
        .collect();
    let mut by_ext: HashMap<String, Language> = HashMap::new();
    for (ext, lines, bytes) in counted {
        let entry = by_ext.entry(ext.clone()).or_insert_with(|| Language { ext, ..Language::default() });
        entry.files += 1;
        entry.lines += lines;
        entry.bytes += bytes;
    }
    let mut out: Vec<Language> = by_ext.into_values().collect();
    out.sort_by_key(|language| std::cmp::Reverse(language.lines));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregates_authors_weeks_and_hotspots() {
        let text = "\x1eAnn\x1fann@x.io\x1f1772442000\x1f2026-03-02 10:00:00 +0100\n\n10\t2\tsrc/a.rs\n3\t0\tREADME.md\n\
\x1eBob\x1fbob@x.io\x1f1773046800\x1f2026-03-09 10:00:00 +0100\n\n1\t1\tsrc/a.rs\n\
\x1eAnn\x1fANN@x.io\x1f1773651600\x1f2026-03-16 22:30:00 +0100\n\n5\t5\tgone.rs\n";
        let records = parse(text);
        assert_eq!(records.len(), 3);
        let existing: HashSet<String> = ["src/a.rs", "README.md"].iter().map(|s| (*s).to_owned()).collect();
        let stats = aggregate(&records, &existing);
        assert_eq!(stats.totals.commits, 3);
        assert_eq!(stats.totals.authors, 2);
        assert_eq!(stats.weeks.len(), 3);
        assert_eq!(stats.punchcard[0][10], 2);
        assert_eq!(stats.punchcard[0][22], 1);
        assert_eq!(stats.authors[0].name, "Ann");
        assert_eq!(stats.authors[0].weekly, vec![1, 0, 1]);
        let index_sum: f64 = stats.authors.iter().map(|a| a.index).sum();
        assert!((index_sum - 100.0).abs() < 1e-6);
        assert_eq!(stats.hotspots[0].path, "src/a.rs");
        assert!(stats.hotspots.iter().all(|h| h.path != "gone.rs"));
    }

    #[test]
    fn extensions() {
        assert_eq!(extension_of("src/main.RS"), "rs");
        assert_eq!(extension_of("Makefile"), "Makefile");
        assert_eq!(extension_of(".gitignore"), ".gitignore");
    }
}
