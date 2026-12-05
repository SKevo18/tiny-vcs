//! One-shot processes for formatters, task discovery and other tools.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncWriteExt;

use crate::Core;
use crate::rpc::{RpcError, RpcResult, params, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunParams {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    cwd: Option<PathBuf>,
    #[serde(default)]
    stdin: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default = "default_timeout")]
    timeout_ms: u64,
}

const fn default_timeout() -> u64 {
    30_000
}

#[derive(Deserialize)]
struct WhichParams {
    command: String,
}

/// Output of `proc.run`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

pub(crate) async fn dispatch(_core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "run" => reply(run(params(p)?).await?),
        "which" => {
            let WhichParams { command } = params(p)?;
            reply(crate::env::which(&command).map(|p| p.to_string_lossy().into_owned()))
        }
        "env" => reply(crate::env::shell_env()),
        _ => Err(RpcError::unknown_method(name)),
    }
}

async fn run(p: RunParams) -> Result<RunOutput, RpcError> {
    if crate::env::which(&p.command).is_none() {
        return Err(RpcError::new("notInstalled", format!("{} was not found on PATH", p.command)));
    }
    let mut cmd = crate::env::command(&p.command);
    cmd.args(&p.args)
        .envs(&p.env)
        .stdin(if p.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(cwd) = &p.cwd {
        cmd.current_dir(cwd);
    }
    let mut child = cmd.spawn()?;
    if let Some(input) = p.stdin
        && let Some(mut pipe) = child.stdin.take()
    {
        tokio::spawn(async move {
            if let Err(err) = pipe.write_all(input.as_bytes()).await {
                // The tool exited before reading its input, and its exit status explains why.
                tracing::debug!("stdin write failed: {err}");
            }
        });
    }
    match tokio::time::timeout(Duration::from_millis(p.timeout_ms), child.wait_with_output()).await {
        Ok(output) => {
            let output = output?;
            Ok(RunOutput {
                code: output.status.code(),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
                timed_out: false,
            })
        }
        Err(_) => Ok(RunOutput { code: None, stdout: String::new(), stderr: format!("{} timed out", p.command), timed_out: true }),
    }
}
