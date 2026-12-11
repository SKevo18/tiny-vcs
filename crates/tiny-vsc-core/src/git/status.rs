//! `git status --porcelain=v2` parsing.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::run;
use crate::rpc::{RpcResult, params, reply};

const MAX_FILES: usize = 20_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusParams {
    repo: PathBuf,
    #[serde(default)]
    ignored: bool,
}

/// Branch section of the status.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    head: Option<String>,
    oid: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    detached: bool,
}

/// One changed path. `index` and `worktree` hold git's XY status letters (`.` means unchanged).
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    path: String,
    orig_path: Option<String>,
    index: char,
    worktree: char,
    conflict: bool,
    untracked: bool,
    ignored: bool,
    submodule: bool,
}

/// Result of `git.status`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    branch: Branch,
    files: Vec<FileStatus>,
    truncated: bool,
    stash_count: u32,
    state: Option<&'static str>,
    git_dir: String,
}

pub(super) async fn dispatch(p: Value) -> RpcResult {
    let StatusParams { repo, ignored } = params(p)?;
    let mut args = vec!["status", "--porcelain=v2", "-z", "--branch", "--show-stash", "--untracked-files=all"];
    if ignored {
        args.push("--ignored=matching");
    }
    let (status, git_dir) = tokio::join!(run(&repo, &args), run(&repo, &["rev-parse", "--absolute-git-dir"]));
    let status = status?;
    let git_dir = PathBuf::from(String::from_utf8_lossy(&git_dir?).trim());
    let (branch, files, stash_count, truncated) = parse(&status);
    reply(Status { branch, files, truncated, stash_count, state: repo_state(&git_dir), git_dir: git_dir.to_string_lossy().into_owned() })
}

fn repo_state(git_dir: &Path) -> Option<&'static str> {
    let has = |name: &str| git_dir.join(name).exists();
    if has("rebase-merge") || has("rebase-apply") {
        Some("rebasing")
    } else if has("MERGE_HEAD") {
        Some("merging")
    } else if has("CHERRY_PICK_HEAD") {
        Some("cherryPicking")
    } else if has("REVERT_HEAD") {
        Some("reverting")
    } else if has("BISECT_LOG") {
        Some("bisecting")
    } else {
        None
    }
}

fn xy(field: &str) -> (char, char) {
    let mut chars = field.chars();
    (chars.next().unwrap_or('.'), chars.next().unwrap_or('.'))
}

/// Parses NUL-separated porcelain v2 output into the branch, files, stash count and truncation flag.
fn parse(out: &[u8]) -> (Branch, Vec<FileStatus>, u32, bool) {
    let text = String::from_utf8_lossy(out);
    let mut branch = Branch::default();
    let mut files = Vec::new();
    let mut stash = 0;
    let mut truncated = false;
    let mut records = text.split('\0');
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        if let Some(header) = record.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => branch.oid = Some(value.to_owned()),
                "branch.head" => {
                    branch.detached = value == "(detached)";
                    if !branch.detached {
                        branch.head = Some(value.to_owned());
                    }
                }
                "branch.upstream" => branch.upstream = Some(value.to_owned()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            branch.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            branch.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                "stash" => stash = value.parse().unwrap_or(0),
                _ => {}
            }
            continue;
        }
        if files.len() >= MAX_FILES {
            truncated = true;
            continue;
        }
        let entry = match record.as_bytes()[0] {
            b'1' => {
                let fields: Vec<&str> = record.splitn(9, ' ').collect();
                (fields.len() == 9).then(|| changed(fields[1], fields[2], fields[8], None))
            }
            b'2' => {
                let fields: Vec<&str> = record.splitn(10, ' ').collect();
                let orig = records.next().map(str::to_owned);
                (fields.len() == 10).then(|| changed(fields[1], fields[2], fields[9], orig))
            }
            b'u' => {
                let fields: Vec<&str> = record.splitn(11, ' ').collect();
                (fields.len() == 11).then(|| {
                    let mut file = changed(fields[1], fields[2], fields[10], None);
                    file.conflict = true;
                    file
                })
            }
            b'?' | b'!' => {
                let untracked = record.starts_with('?');
                let mark = if untracked { '?' } else { '!' };
                Some(FileStatus {
                    path: record[2..].to_owned(),
                    orig_path: None,
                    index: mark,
                    worktree: mark,
                    conflict: false,
                    untracked,
                    ignored: !untracked,
                    submodule: false,
                })
            }
            _ => None,
        };
        files.extend(entry);
    }
    (branch, files, stash, truncated)
}

fn changed(xy_field: &str, sub: &str, path: &str, orig_path: Option<String>) -> FileStatus {
    let (index, worktree) = xy(xy_field);
    FileStatus {
        path: path.to_owned(),
        orig_path,
        index,
        worktree,
        conflict: false,
        untracked: false,
        ignored: false,
        submodule: sub.starts_with('S'),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::test_support::{git, init_repo};

    #[test]
    fn parses_porcelain_v2() {
        let out = b"# branch.oid 1234\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0# stash 3\0\
1 .M N... 100644 100644 100644 aaa bbb src/a b.rs\0\
2 R. N... 100644 100644 100644 aaa bbb R100 new.rs\0old.rs\0\
u UU N... 100644 100644 100644 100644 a b c conflict.txt\0\
? untracked.txt\0";
        let (branch, files, stash, truncated) = parse(out);
        assert_eq!(branch.head.as_deref(), Some("main"));
        assert_eq!((branch.ahead, branch.behind), (2, 1));
        assert_eq!(stash, 3);
        assert!(!truncated);
        assert_eq!(files.len(), 4);
        assert_eq!(files[0].path, "src/a b.rs");
        assert_eq!((files[0].index, files[0].worktree), ('.', 'M'));
        assert_eq!(files[1].orig_path.as_deref(), Some("old.rs"));
        assert!(files[2].conflict);
        assert!(files[3].untracked);
    }

    #[tokio::test]
    async fn reads_a_real_repository() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        init_repo(dir.path())?;
        std::fs::write(dir.path().join("a.txt"), "one")?;
        git(dir.path(), &["add", "a.txt"])?;
        git(dir.path(), &["commit", "-qm", "first"])?;
        std::fs::write(dir.path().join("a.txt"), "two")?;
        std::fs::write(dir.path().join("b.txt"), "new")?;
        let value = dispatch(serde_json::json!({ "repo": dir.path() })).await?;
        assert_eq!(value["branch"]["head"], "main");
        assert_eq!(value["files"].as_array().map(Vec::len), Some(2));
        assert_eq!(value["state"], Value::Null);
        Ok(())
    }
}
