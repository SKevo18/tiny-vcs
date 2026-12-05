//! `git blame --porcelain` parsing for inline blame and the blame gutter.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::run_stdin;
use crate::rpc::{RpcResult, params, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlameParams {
    repo: PathBuf,
    path: String,
    /// Current editor content. Blaming it keeps line numbers right for unsaved edits.
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    rev: Option<String>,
}

/// A commit referenced by blamed lines.
#[derive(Debug, Default, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    hash: String,
    author: String,
    email: String,
    time: i64,
    summary: String,
    uncommitted: bool,
}

/// Blame of a file. `lines[i]` indexes into `commits` for line `i + 1`.
#[derive(Debug, Serialize)]
pub struct Blame {
    commits: Vec<BlameCommit>,
    lines: Vec<u32>,
}

pub(super) async fn dispatch(p: Value) -> RpcResult {
    let BlameParams { repo, path, content, rev } = params(p)?;
    let mut args = vec!["blame", "--porcelain"];
    if content.is_some() {
        args.extend(["--contents", "-"]);
    } else if let Some(rev) = rev.as_deref() {
        args.push(rev);
    }
    args.extend(["--", &path]);
    let out = run_stdin(&repo, &args, content.map(String::into_bytes)).await?;
    reply(parse(&String::from_utf8_lossy(&out)))
}

fn parse(text: &str) -> Blame {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut by_hash: HashMap<String, u32> = HashMap::new();
    let mut lines: Vec<u32> = Vec::new();
    let mut current: Option<(u32, usize)> = None;
    for line in text.lines() {
        if line.starts_with('\t') {
            if let Some((idx, final_line)) = current.take() {
                if lines.len() < final_line {
                    lines.resize(final_line, 0);
                }
                lines[final_line - 1] = idx;
            }
            continue;
        }
        if current.is_none() {
            let mut parts = line.split(' ');
            let (Some(hash), Some(_orig), Some(final_line)) = (parts.next(), parts.next(), parts.next()) else { continue };
            if hash.len() < 40 {
                continue;
            }
            let idx = *by_hash.entry(hash.to_owned()).or_insert_with(|| {
                commits.push(BlameCommit { hash: hash.to_owned(), uncommitted: hash.bytes().all(|b| b == b'0'), ..BlameCommit::default() });
                (commits.len() - 1) as u32
            });
            current = Some((idx, final_line.parse().unwrap_or(1).max(1)));
            continue;
        }
        let Some((idx, _)) = current else { continue };
        let commit = &mut commits[idx as usize];
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        match key {
            "author" => commit.author = value.to_owned(),
            "author-mail" => commit.email = value.trim_start_matches('<').trim_end_matches('>').to_owned(),
            "author-time" => commit.time = value.parse().unwrap_or(0),
            "summary" => commit.summary = value.to_owned(),
            _ => {}
        }
    }
    Blame { commits, lines }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_blame() {
        let a = "a".repeat(40);
        let z = "0".repeat(40);
        let text = format!(
            "{a} 1 1 2\nauthor Ann\nauthor-mail <ann@x.io>\nauthor-time 1700000000\nsummary First\nfilename f.txt\n\tline one\n\
{a} 2 2\n\tline two\n\
{z} 3 3 1\nauthor Not Committed Yet\nauthor-mail <not.committed.yet>\nauthor-time 1700000100\nsummary Version of f.txt from f.txt\nfilename f.txt\n\tline three\n"
        );
        let blame = parse(&text);
        assert_eq!(blame.lines, vec![0, 0, 1]);
        assert_eq!(blame.commits[0].author, "Ann");
        assert_eq!(blame.commits[0].email, "ann@x.io");
        assert!(blame.commits[1].uncommitted);
    }
}
