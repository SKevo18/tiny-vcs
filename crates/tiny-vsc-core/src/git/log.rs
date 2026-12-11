//! Commit listing for the commit graph and file history.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::run;
use crate::rpc::{RpcResult, params, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogParams {
    repo: PathBuf,
    /// Revisions to start from. Empty means `HEAD`.
    #[serde(default)]
    revs: Vec<String>,
    /// Every branch and tag, plus `HEAD`.
    #[serde(default)]
    all: bool,
    #[serde(default)]
    stash: bool,
    #[serde(default)]
    skip: usize,
    #[serde(default = "default_limit")]
    limit: usize,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    follow: bool,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    grep: Option<String>,
    #[serde(default)]
    first_parent: bool,
}

const fn default_limit() -> usize {
    500
}

/// A ref decoration attached to a commit.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RefName {
    kind: &'static str,
    name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    current: bool,
}

/// One commit in a log listing.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    hash: String,
    parents: Vec<String>,
    author: String,
    email: String,
    time: i64,
    committer: String,
    commit_time: i64,
    refs: Vec<RefName>,
    subject: String,
}

const FORMAT: &str = "--format=%H%x1f%P%x1f%aN%x1f%aE%x1f%at%x1f%cN%x1f%ct%x1f%D%x1f%s%x1e";

pub(super) async fn dispatch(p: Value) -> RpcResult {
    let log: LogParams = params(p)?;
    let add_head = if log.all { head_exists(&log.repo).await } else { log.revs.is_empty() };
    let args = build_args(&log, add_head);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    match run(&log.repo, &refs).await {
        Ok(out) => reply(parse(&String::from_utf8_lossy(&out))),
        // A repository without commits has no HEAD yet, which is an empty history.
        Err(err) if err.message.contains("does not have any commits") || err.message.contains("unknown revision") => {
            reply(Vec::<Commit>::new())
        }
        Err(err) => Err(err),
    }
}

fn build_args(log: &LogParams, add_head: bool) -> Vec<String> {
    let mut args: Vec<String> = vec!["log".into(), FORMAT.into(), "--decorate=full".into(), "--date-order".into()];
    args.push(format!("--max-count={}", log.limit));
    if log.skip > 0 {
        args.push(format!("--skip={}", log.skip));
    }
    if let Some(author) = log.author.as_deref().filter(|a| !a.is_empty()) {
        args.push(format!("--author={author}"));
    }
    if let Some(grep) = log.grep.as_deref().filter(|g| !g.is_empty()) {
        args.extend(["--regexp-ignore-case".into(), format!("--grep={grep}")]);
    }
    if log.first_parent {
        args.push("--first-parent".into());
    }
    if log.all {
        args.extend(["--branches".into(), "--remotes".into(), "--tags".into()]);
        if log.stash {
            args.push("--glob=refs/stash".into());
        }
    }
    args.extend(log.revs.iter().cloned());
    if add_head {
        args.push("HEAD".into());
    }
    if let Some(path) = &log.path {
        if log.follow {
            args.push("--follow".into());
        }
        args.extend(["--".into(), path.clone()]);
    }
    args
}

async fn head_exists(repo: &std::path::Path) -> bool {
    run(repo, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.is_ok()
}

fn parse(text: &str) -> Vec<Commit> {
    text.split('\x1e')
        .filter_map(|record| {
            let record = record.trim_start_matches('\n');
            if record.is_empty() {
                return None;
            }
            let f: Vec<&str> = record.splitn(9, '\x1f').collect();
            if f.len() < 9 {
                return None;
            }
            Some(Commit {
                hash: f[0].to_owned(),
                parents: f[1].split_whitespace().map(str::to_owned).collect(),
                author: f[2].to_owned(),
                email: f[3].to_owned(),
                time: f[4].parse().unwrap_or(0),
                committer: f[5].to_owned(),
                commit_time: f[6].parse().unwrap_or(0),
                refs: parse_refs(f[7]),
                subject: f[8].to_owned(),
            })
        })
        .collect()
}

/// Parses `%D` output produced with `--decorate=full`.
fn parse_refs(decoration: &str) -> Vec<RefName> {
    let mut refs = Vec::new();
    for item in decoration.split(", ").filter(|s| !s.is_empty()) {
        if let Some(target) = item.strip_prefix("HEAD -> ") {
            refs.push(RefName { kind: "head", name: "HEAD".into(), current: true });
            if let Some(mut r) = classify(target) {
                r.current = true;
                refs.push(r);
            }
        } else if item == "HEAD" {
            refs.push(RefName { kind: "head", name: "HEAD".into(), current: false });
        } else if let Some(tag) = item.strip_prefix("tag: ") {
            refs.extend(classify(tag));
        } else {
            refs.extend(classify(item));
        }
    }
    refs
}

fn classify(full: &str) -> Option<RefName> {
    let (kind, name) = if let Some(name) = full.strip_prefix("refs/heads/") {
        ("branch", name)
    } else if let Some(name) = full.strip_prefix("refs/remotes/") {
        if name.ends_with("/HEAD") {
            return None;
        }
        ("remote", name)
    } else if let Some(name) = full.strip_prefix("refs/tags/") {
        ("tag", name)
    } else if full == "refs/stash" {
        ("stash", "stash")
    } else {
        return None;
    };
    Some(RefName { kind, name: name.to_owned(), current: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_decorations() {
        let refs = parse_refs("HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0");
        let names: Vec<_> = refs.iter().map(|r| (r.kind, r.name.as_str(), r.current)).collect();
        assert_eq!(names, vec![("head", "HEAD", true), ("branch", "main", true), ("remote", "origin/main", false), ("tag", "v1.0", false)]);
    }

    #[test]
    fn parses_records() {
        let text = "aaa\x1fbbb ccc\x1fAnn\x1fann@x.io\x1f100\x1fBob\x1f200\x1f\x1fMerge it\x1e\nbbb\x1f\x1fAnn\x1fann@x.io\x1f50\x1fAnn\x1f50\x1fHEAD\x1fRoot\x1e\n";
        let commits = parse(text);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].parents, vec!["bbb", "ccc"]);
        assert_eq!(commits[1].parents, Vec::<String>::new());
        assert_eq!(commits[1].refs[0].kind, "head");
        assert_eq!(commits[0].subject, "Merge it");
    }
}
