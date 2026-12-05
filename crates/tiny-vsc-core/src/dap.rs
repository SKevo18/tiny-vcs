//! Debug adapter transports.
//!
//! Debug adapters speak the Debug Adapter Protocol, which frames JSON messages with the same
//! `Content-Length` headers as LSP. The core only spawns adapters (or connects to them over TCP,
//! a Unix domain socket or a Windows named pipe) and moves raw JSON strings. The frontend
//! implements the protocol.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader};
use tokio::net::TcpStream;
use tokio::process::Child;

use crate::Core;
use crate::framed::{Opened, read_message, write_queue};
use crate::rpc::{RpcError, RpcResult, params, reply};

/// How long `dap.connect` keeps retrying while an adapter starts listening.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpawnParams {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    cwd: PathBuf,
    #[serde(default)]
    env: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectParams {
    #[serde(default = "localhost")]
    host: String,
    port: u16,
    /// Adapter process to start before connecting, like `dlv dap --listen=127.0.0.1:<port>`.
    #[serde(default)]
    spawn: Option<SpawnParams>,
}

#[derive(Deserialize)]
struct PipeParams {
    /// A Unix domain socket path, or a `\\.\pipe\name` path on Windows.
    path: String,
}

fn localhost() -> String {
    "127.0.0.1".to_owned()
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "start" => {
            let spawn_params: SpawnParams = params(p)?;
            reply(json!({ "id": start(core, &spawn_params)? }))
        }
        "connect" => {
            let connect_params: ConnectParams = params(p)?;
            reply(json!({ "id": connect(core, connect_params).await? }))
        }
        "connectPipe" => {
            let pipe_params: PipeParams = params(p)?;
            reply(json!({ "id": connect_pipe(core, &pipe_params.path).await? }))
        }
        "freePort" => reply(free_port()?),
        _ => core.inner.debuggers.dispatch(name, p),
    }
}

fn free_port() -> Result<u16, RpcError> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}

fn spawn_child(spawn: &SpawnParams, stdin: Stdio, stdout: Stdio) -> Result<Child, RpcError> {
    if crate::env::which(&spawn.command).is_none() {
        return Err(RpcError::new("notInstalled", format!("{} was not found", spawn.command)));
    }
    let mut command = crate::env::command(&spawn.command);
    command.args(&spawn.args).current_dir(&spawn.cwd).envs(&spawn.env).stdin(stdin).stdout(stdout).stderr(Stdio::piped());
    // A process group of its own lets stop() also end helpers the adapter started, like dlv's debugserver.
    #[cfg(unix)]
    command.process_group(0);
    Ok(command.spawn()?)
}

/// Kills the adapter and, on Unix, every process in its group.
async fn kill_tree(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // kill fails only when the group is already gone, which is the goal anyway.
        tokio::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).status().await.ok();
    }
    // kill() fails only when the child already exited, which is the goal anyway.
    child.kill().await.ok();
}

/// Starts an adapter that talks over stdin and stdout.
fn start(core: &Core, spawn: &SpawnParams) -> Result<u32, RpcError> {
    let mut child = spawn_child(spawn, Stdio::piped(), Stdio::piped())?;
    let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        return Err(RpcError::failed("debug adapter stdio was not captured"));
    };
    let id = core.inner.debuggers.reserve();
    forward_lines(core, id, stderr);
    run(core, id, stdout, stdin, Some(child));
    Ok(id)
}

/// Connects to an adapter over TCP, optionally starting its process first.
async fn connect(core: &Core, p: ConnectParams) -> Result<u32, RpcError> {
    let id = core.inner.debuggers.reserve();
    let mut child = match &p.spawn {
        Some(spawn) => {
            let mut child = spawn_child(spawn, Stdio::null(), Stdio::piped())?;
            if let Some(stdout) = child.stdout.take() {
                forward_lines(core, id, stdout);
            }
            if let Some(stderr) = child.stderr.take() {
                forward_lines(core, id, stderr);
            }
            Some(child)
        }
        None => None,
    };
    let stream = match connect_with_retry(&p.host, p.port, child.as_mut()).await {
        Ok(stream) => stream,
        Err(err) => {
            if let Some(child) = child.as_mut() {
                // The adapter never accepted a connection, so it is useless and must not linger.
                kill_tree(child).await;
            }
            return Err(err);
        }
    };
    // Without Nagle's delay small DAP requests go out at once. Failing to set it only costs latency.
    stream.set_nodelay(true).ok();
    let (reader, writer) = stream.into_split();
    run(core, id, reader, writer, child);
    Ok(id)
}

/// Connects to an adapter that listens on a Unix domain socket, like VS Code's `DebugAdapterNamedPipeServer`.
#[cfg(unix)]
async fn connect_pipe(core: &Core, path: &str) -> Result<u32, RpcError> {
    let stream = tokio::net::UnixStream::connect(path)
        .await
        .map_err(|err| RpcError::failed(format!("cannot connect to debug adapter at {path}: {err}")))?;
    let id = core.inner.debuggers.reserve();
    let (reader, writer) = stream.into_split();
    run(core, id, reader, writer, None);
    Ok(id)
}

/// Connects to an adapter that listens on a Windows named pipe, like VS Code's `DebugAdapterNamedPipeServer`.
#[cfg(windows)]
async fn connect_pipe(core: &Core, path: &str) -> Result<u32, RpcError> {
    let client = tokio::net::windows::named_pipe::ClientOptions::new()
        .open(path)
        .map_err(|err| RpcError::failed(format!("cannot connect to debug adapter at {path}: {err}")))?;
    let id = core.inner.debuggers.reserve();
    let (reader, writer) = tokio::io::split(client);
    run(core, id, reader, writer, None);
    Ok(id)
}

async fn connect_with_retry(host: &str, port: u16, mut child: Option<&mut Child>) -> Result<TcpStream, RpcError> {
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    loop {
        match TcpStream::connect((host, port)).await {
            Ok(stream) => return Ok(stream),
            Err(err) => {
                if let Some(child) = child.as_deref_mut()
                    && let Ok(Some(status)) = child.try_wait()
                {
                    return Err(RpcError::failed(format!("debug adapter exited with {status} before accepting a connection")));
                }
                if Instant::now() >= deadline {
                    return Err(RpcError::new("timeout", format!("cannot connect to debug adapter at {host}:{port}: {err}")));
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

fn forward_lines<R: AsyncRead + Unpin + Send + 'static>(core: &Core, id: u32, stream: R) {
    let core = core.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            core.emit("dap.log", &json!({ "id": id, "line": line }));
        }
    });
}

/// Pumps messages both ways until the adapter closes the stream or the session is stopped.
fn run<R, W>(core: &Core, id: u32, reader: R, writer: W, child: Option<Child>)
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let Opened { queue, mut killed } = core.inner.debuggers.open(id, None);
    tokio::spawn(write_queue(writer, queue));

    let core = core.clone();
    tokio::spawn(async move {
        let read = async {
            let mut reader = BufReader::new(reader);
            while let Some(message) = read_message(&mut reader).await {
                core.emit("dap.message", &json!({ "id": id, "json": message }));
            }
        };
        let stopped = tokio::select! {
            () = read => false,
            _ = &mut killed => true,
        };
        let code = match child {
            Some(child) => finish(child, stopped).await,
            None => None,
        };
        core.inner.debuggers.remove(id);
        core.emit("dap.exit", &json!({ "id": id, "code": code }));
    });
}

/// Waits briefly for an adapter that closed its stream to exit, and kills it otherwise.
async fn finish(mut child: Child, stopped: bool) -> Option<i32> {
    if !stopped && let Ok(Ok(status)) = tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
        return status.code();
    }
    kill_tree(&mut child).await;
    None
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_port_is_bindable() {
        let port = free_port().expect("free port");
        assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_ok());
    }
}
