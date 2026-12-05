//! Git integration through the `git` CLI.
//!
//! Using the CLI keeps behavior identical to the terminal (credential helpers, hooks, signing,
//! `includeIf`). Output-heavy commands (`status`, `log`, `blame`, statistics) are parsed here.
//! Everything else goes through `git.exec` and is parsed by the frontend.

mod blame;
mod log;
mod stats;
mod status;

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncWriteExt;

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

/// Raw result of a git invocation.
#[derive(Debug, Serialize)]
pub struct GitOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecParams {
    repo: PathBuf,
    args: Vec<String>,
    #[serde(default)]
    stdin: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowParams {
    repo: PathBuf,
    rev: String,
    path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShowResult {
    exists: bool,
    binary: bool,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReposParams {
    root: PathBuf,
    #[serde(default = "default_depth")]
    depth: usize,
}

const fn default_depth() -> usize {
    3
}

pub(crate) async fn dispatch(_core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "exec" => {
            let ExecParams { repo, args, stdin, env } = params(p)?;
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let out = run_raw(&repo, &args, stdin.map(String::into_bytes), &env, false).await?;
            reply(GitOutput {
                code: out.0,
                stdout: String::from_utf8_lossy(&out.1).into_owned(),
                stderr: String::from_utf8_lossy(&out.2).into_owned(),
            })
        }
        "status" => status::dispatch(p).await,
        "log" => log::dispatch(p).await,
        "blame" => blame::dispatch(p).await,
        "stats" => stats::dispatch_stats(p).await,
        "languages" => stats::dispatch_languages(p).await,
        "show" => {
            let ShowParams { repo, rev, path } = params(p)?;
            reply(show(&repo, &rev, &path).await?)
        }
        "showBytes" => {
            let ShowParams { repo, rev, path } = params(p)?;
            reply(show_bytes(&repo, &rev, &path).await?)
        }
        "repos" => {
            let ReposParams { root, depth } = params(p)?;
            reply(repos(&root, depth).await)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

/// Runs git and returns `(exit code, stdout, stderr)` without failing on a non-zero exit.
pub(crate) async fn run_raw(
    repo: &Path,
    args: &[&str],
    stdin: Option<Vec<u8>>,
    env: &HashMap<String, String>,
    read_only: bool,
) -> Result<(i32, Vec<u8>, Vec<u8>), RpcError> {
    let mut cmd = crate::env::command("git");
    cmd.current_dir(repo)
        .args(["-c", "core.quotepath=false", "-c", "color.ui=false"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(env)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if read_only {
        // Read-only commands must not refresh the index. The index write would trigger the
        // watcher, which triggers another status, forever.
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            RpcError::new("gitNotFound", "git is not installed or not on PATH")
        } else {
            RpcError::from(e)
        }
    })?;
    if let Some(input) = stdin
        && let Some(mut pipe) = child.stdin.take()
    {
        tokio::spawn(async move {
            if let Err(err) = pipe.write_all(&input).await {
                // git closes stdin early when it fails, and its exit code reports the real problem.
                tracing::debug!("git stdin write failed: {err}");
            }
        });
    }
    let output = child.wait_with_output().await?;
    Ok((output.status.code().unwrap_or(-1), output.stdout, output.stderr))
}

/// Runs a read-only git command and fails with git's message on a non-zero exit.
pub(crate) async fn run(repo: &Path, args: &[&str]) -> Result<Vec<u8>, RpcError> {
    run_stdin(repo, args, None).await
}

/// Like [`run`], feeding `stdin` to git.
pub(crate) async fn run_stdin(repo: &Path, args: &[&str], stdin: Option<Vec<u8>>) -> Result<Vec<u8>, RpcError> {
    let (code, stdout, stderr) = run_raw(repo, args, stdin, &HashMap::new(), true).await?;
    if code == 0 {
        Ok(stdout)
    } else {
        let message = String::from_utf8_lossy(&stderr).trim().to_owned();
        Err(RpcError::new("git", if message.is_empty() { format!("git {} failed", args.join(" ")) } else { message }))
    }
}

async fn show(repo: &Path, rev: &str, path: &str) -> Result<ShowResult, RpcError> {
    let spec = format!("{rev}:{path}");
    let (code, stdout, _) = run_raw(repo, &["show", &spec], None, &HashMap::new(), true).await?;
    if code != 0 {
        return Ok(ShowResult { exists: false, binary: false, content: String::new() });
    }
    let (content, _, _, binary) = crate::fs::decode(&stdout);
    Ok(ShowResult { exists: true, binary, content })
}

/// The raw bytes of `rev:path`, base64-encoded, or null when git has no such object. Binary-safe, unlike `show`.
async fn show_bytes(repo: &Path, rev: &str, path: &str) -> Result<Option<String>, RpcError> {
    use base64::Engine as _;
    let spec = format!("{rev}:{path}");
    let (code, stdout, _) = run_raw(repo, &["show", &spec], None, &HashMap::new(), true).await?;
    Ok((code == 0).then(|| base64::engine::general_purpose::STANDARD.encode(stdout)))
}

/// Finds repositories at or below `root`, plus the repository containing `root`.
async fn repos(root: &Path, depth: usize) -> Vec<String> {
    let mut found = BTreeSet::new();
    if let Ok(top) = run(root, &["rev-parse", "--show-toplevel"]).await {
        let top = String::from_utf8_lossy(&top).trim().to_owned();
        if !top.is_empty() {
            found.insert(normalize(&top));
        }
    }
    let root = root.to_path_buf();
    let nested = blocking(move || {
        let mut out = Vec::new();
        let walker = ignore::WalkBuilder::new(&root)
            .standard_filters(false)
            .max_depth(Some(depth + 1))
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                !matches!(name.as_ref(), "node_modules" | "target" | "vendor" | ".venv" | "venv" | "dist" | "build")
            })
            .build();
        for entry in walker.flatten() {
            if entry.file_name() == ".git"
                && let Some(parent) = entry.path().parent()
            {
                out.push(normalize(&parent.to_string_lossy()));
            }
        }
        Ok(out)
    })
    .await
    .unwrap_or_default();
    found.extend(nested);
    found.into_iter().collect()
}

fn normalize(path: &str) -> String {
    if cfg!(windows) { path.replace('/', "\\") } else { path.to_owned() }
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;
    use std::process::Command;

    /// Creates a repository with a fixed identity so tests do not depend on the user's config.
    pub(crate) fn init_repo(dir: &Path) -> std::io::Result<()> {
        git(dir, &["init", "-q", "-b", "main"])?;
        git(dir, &["config", "user.name", "Test User"])?;
        git(dir, &["config", "user.email", "test@example.com"])?;
        git(dir, &["config", "commit.gpgsign", "false"])?;
        Ok(())
    }

    pub(crate) fn git(dir: &Path, args: &[&str]) -> std::io::Result<()> {
        let status = Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_AUTHOR_DATE", "2026-03-02T10:00:00+01:00")
            .env("GIT_COMMITTER_DATE", "2026-03-02T10:00:00+01:00")
            .status()?;
        if status.success() { Ok(()) } else { Err(std::io::Error::other(format!("git {args:?} failed"))) }
    }
}
