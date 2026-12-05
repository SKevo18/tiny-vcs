//! Process environment for spawned tools.
//!
//! GUI apps on macOS do not inherit the login shell's `PATH`, so language servers, formatters and
//! `git` helpers installed through Homebrew or version managers would be invisible. Like VS Code we
//! resolve the environment of an interactive login shell once, in the background, and use it for
//! every child process.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

static SHELL_ENV: LazyLock<HashMap<String, String>> = LazyLock::new(resolve);

/// Starts resolving the login shell environment on a background thread.
pub fn init_in_background() {
    std::thread::spawn(|| LazyLock::force(&SHELL_ENV));
}

/// The environment child processes should run with.
pub fn shell_env() -> &'static HashMap<String, String> {
    &SHELL_ENV
}

fn resolve() -> HashMap<String, String> {
    let mut env: HashMap<String, String> = std::env::vars().collect();
    #[cfg(unix)]
    if let Some(login) = login_shell_env() {
        env.extend(login);
    }
    env
}

#[cfg(unix)]
fn login_shell_env() -> Option<HashMap<String, String>> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    if std::env::var_os("TINY_VSC_SKIP_SHELL_ENV").is_some() {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| default_shell().to_owned());
    let marker = "__TINY_VSC_ENV_7f3a__";
    let script = format!("printf '{marker}'; env -0; printf '{marker}'");
    let mut child = Command::new(&shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("TINY_VSC_RESOLVING_ENVIRONMENT", "1")
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        stdout.read_to_end(&mut buf).map(|_| buf)
    });
    let deadline = Instant::now() + Duration::from_secs(6);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                tracing::warn!("timed out resolving the login shell environment");
                // myoo-ignore: swallowed-exception -- the shell may already have exited; the reader below handles both cases
                let _ = child.kill();
                // myoo-ignore: swallowed-exception -- only reaps the killed child
                let _ = child.wait();
                break;
            }
        }
    }
    let output = reader.join().ok()?.ok()?;
    let text = String::from_utf8_lossy(&output);
    let start = text.find(marker)? + marker.len();
    let end = text[start..].find(marker)? + start;
    let vars = text[start..end]
        .split('\0')
        .filter_map(|entry| entry.split_once('='))
        .filter(|(key, _)| !key.is_empty() && !matches!(*key, "PWD" | "OLDPWD" | "SHLVL" | "_" | "TINY_VSC_RESOLVING_ENVIRONMENT"))
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect::<HashMap<_, _>>();
    (!vars.is_empty()).then_some(vars)
}

/// The fallback shell when `$SHELL` is not set.
#[must_use]
pub fn default_shell() -> &'static str {
    if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else if cfg!(windows) {
        "powershell.exe"
    } else {
        "/bin/bash"
    }
}

/// Resolves an executable name against the shell `PATH` (and `PATHEXT` on Windows).
#[must_use]
pub fn which(name: &str) -> Option<PathBuf> {
    let candidate = Path::new(name);
    if candidate.components().count() > 1 {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }
    let env = shell_env();
    let path = env.get("PATH").or_else(|| env.get("Path"))?;
    let exts: Vec<String> = if cfg!(windows) {
        env.get("PATHEXT").map_or(".EXE;.CMD;.BAT;.COM", String::as_str).split(';').map(str::to_ascii_lowercase).collect()
    } else {
        Vec::new()
    };
    for dir in std::env::split_paths(OsStr::new(path)) {
        let full = dir.join(name);
        if is_executable(&full) {
            return Some(full);
        }
        for ext in &exts {
            let with_ext = dir.join(format!("{name}{ext}"));
            if with_ext.is_file() {
                return Some(with_ext);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// A blocking command preconfigured with the shell environment, resolved through `PATH`.
pub fn std_command(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(which(program).unwrap_or_else(|| PathBuf::from(program)));
    cmd.envs(shell_env());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// An async command preconfigured with the shell environment, resolved through `PATH`.
pub fn command(program: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::from(std_command(program));
    cmd.kill_on_drop(true);
    cmd
}
