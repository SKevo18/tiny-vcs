//! Pseudo terminals for the integrated terminal.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use parking_lot::Mutex;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Core;
use crate::rpc::{RpcError, RpcResult, params, reply};

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

/// Open terminals by id.
#[derive(Default)]
pub(crate) struct Ptys {
    map: Mutex<HashMap<u32, Pty>>,
    next: AtomicU32,
}

impl Ptys {
    pub(crate) fn kill_all(&self) {
        for (_, mut pty) in self.map.lock().drain() {
            if let Err(err) = pty.killer.kill() {
                // The shell has usually exited on its own by now.
                tracing::debug!("terminal kill failed: {err}");
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpawnParams {
    #[serde(default)]
    cwd: Option<PathBuf>,
    cols: u16,
    rows: u16,
    #[serde(default)]
    shell: Option<String>,
    #[serde(default)]
    args: Option<Vec<String>>,
    #[serde(default)]
    env: HashMap<String, String>,
    /// Starts zsh and bash with the startup files that mark prompts and exit codes.
    #[serde(default)]
    shell_integration: bool,
}

#[derive(Deserialize)]
struct WriteParams {
    id: u32,
    data: String,
}

#[derive(Deserialize)]
struct ResizeParams {
    id: u32,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
struct IdParams {
    id: u32,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "spawn" => {
            let spawn_params: SpawnParams = params(p)?;
            reply(json!({ "id": spawn(core, spawn_params)? }))
        }
        "write" => {
            let WriteParams { id, data } = params(p)?;
            let mut map = core.inner.ptys.map.lock();
            let pty = map.get_mut(&id).ok_or_else(|| RpcError::new("notRunning", "terminal has exited"))?;
            pty.writer.write_all(data.as_bytes())?;
            pty.writer.flush()?;
            reply(())
        }
        "resize" => {
            let ResizeParams { id, cols, rows } = params(p)?;
            if let Some(pty) = core.inner.ptys.map.lock().get(&id) {
                pty.master
                    .resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
                    .map_err(|e| RpcError::failed(e.to_string()))?;
            }
            reply(())
        }
        "kill" => {
            let IdParams { id } = params(p)?;
            if let Some(mut pty) = core.inner.ptys.map.lock().remove(&id) {
                pty.killer.kill()?;
            }
            reply(())
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

fn spawn(core: &Core, p: SpawnParams) -> Result<u32, RpcError> {
    let env = crate::env::shell_env();
    let pair = native_pty_system()
        .openpty(PtySize { rows: p.rows.max(1), cols: p.cols.max(1), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| RpcError::failed(format!("cannot open a terminal: {e}")))?;
    let shell = p
        .shell
        .filter(|s| !s.is_empty())
        .or_else(|| if cfg!(windows) { None } else { env.get("SHELL").cloned() })
        .unwrap_or_else(|| crate::env::default_shell().to_owned());
    let args = p.args.unwrap_or_else(|| if cfg!(target_os = "macos") { vec!["-l".to_owned()] } else { Vec::new() });
    let injection = if p.shell_integration {
        let user_zdotdir = p.env.get("ZDOTDIR").or_else(|| env.get("ZDOTDIR")).map(String::as_str);
        crate::shell_integration::inject(&core.inner.paths.data_dir.join("shell-integration"), &shell, &args, user_zdotdir)
    } else {
        None
    };
    let mut cmd = CommandBuilder::new(&shell);
    cmd.args(injection.as_ref().map_or(&args, |injection| &injection.args));
    let cwd = p.cwd.filter(|c| c.is_dir()).or_else(dirs::home_dir);
    if let Some(cwd) = cwd {
        cmd.cwd(cwd);
    }
    for (key, value) in env {
        cmd.env(key, value);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "tiny-vsc");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    if !env.contains_key("LANG") && !cfg!(windows) {
        cmd.env("LANG", "en_US.UTF-8");
    }
    for (key, value) in &p.env {
        cmd.env(key, value);
    }
    // Last, since the integration hands the user's own ZDOTDIR on to zsh itself.
    for (key, value) in injection.into_iter().flat_map(|injection| injection.env) {
        cmd.env(key, value);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| RpcError::failed(format!("cannot start {shell}: {e}")))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| RpcError::failed(e.to_string()))?;
    let writer = pair.master.take_writer().map_err(|e| RpcError::failed(e.to_string()))?;
    let killer = child.clone_killer();
    let id = core.inner.ptys.next.fetch_add(1, Ordering::SeqCst) + 1;
    core.inner.ptys.map.lock().insert(id, Pty { master: pair.master, writer, killer });

    let core = core.clone();
    std::thread::Builder::new()
        .name(format!("pty-{id}"))
        .spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            let mut pending: Vec<u8> = Vec::new();
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                pending.extend_from_slice(&buf[..n]);
                let ready = complete_utf8_prefix(&pending);
                if ready == 0 {
                    continue;
                }
                let text = String::from_utf8_lossy(&pending[..ready]).into_owned();
                pending.drain(..ready);
                core.emit("pty.data", &json!({ "id": id, "data": text }));
            }
            let code = child.wait().ok().map(|s| s.exit_code());
            core.inner.ptys.map.lock().remove(&id);
            core.emit("pty.exit", &json!({ "id": id, "code": code }));
        })
        .map_err(|e| RpcError::failed(e.to_string()))?;
    Ok(id)
}

/// Length of the longest prefix that does not end inside a multi-byte UTF-8 character.
fn complete_utf8_prefix(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(err) if err.error_len().is_none() => err.valid_up_to(),
        Err(_) => bytes.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_back_split_characters() {
        let text = "héllo".as_bytes();
        assert_eq!(complete_utf8_prefix(&text[..2]), 1);
        assert_eq!(complete_utf8_prefix(text), text.len());
        assert_eq!(complete_utf8_prefix(b"\xff\xfeabc"), 5);
    }
}
