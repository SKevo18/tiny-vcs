//! Language server processes.
//!
//! The core only spawns servers and frames JSON-RPC messages over stdio. The frontend implements
//! the protocol. Messages pass through as raw JSON strings so they are parsed once, in the UI.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::Core;
use crate::framed::serve_stdio;
use crate::rpc::{RpcError, RpcResult, params, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartParams {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    cwd: PathBuf,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    session: Option<String>,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "start" => {
            let StartParams { command, args, cwd, env, session } = params(p)?;
            reply(json!({ "id": start(core, &command, &args, cwd, &env, session)? }))
        }
        "stopSession" => {
            #[derive(Deserialize)]
            struct SessionParams {
                session: String,
            }
            let SessionParams { session } = params(p)?;
            reply(core.inner.servers.stop_session(&session))
        }
        "which" => {
            #[derive(Deserialize)]
            struct WhichParams {
                command: String,
            }
            let WhichParams { command } = params(p)?;
            reply(crate::env::which(&command).map(|p| p.to_string_lossy().into_owned()))
        }
        _ => core.inner.servers.dispatch(name, p),
    }
}

fn start(
    core: &Core,
    command: &str,
    args: &[String],
    cwd: PathBuf,
    env: &HashMap<String, String>,
    session: Option<String>,
) -> Result<u32, RpcError> {
    if crate::env::which(command).is_none() {
        return Err(RpcError::new("notInstalled", format!("{command} was not found on PATH")));
    }
    let child = crate::env::command(command)
        .args(args)
        .current_dir(cwd)
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    serve_stdio(core, |inner| &inner.servers, "lsp", child, session)
}
