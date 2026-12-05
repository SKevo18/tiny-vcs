//! Node extension host processes.
//!
//! The frontend writes the host runtime to disk and asks the core to run it with the user's `node`,
//! found on the login shell `PATH`. Messages are `Content-Length` framed JSON on stdio, passed through
//! as raw strings like language server messages.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Core;
use crate::framed::serve_stdio;
use crate::rpc::{RpcError, RpcResult, params, reply};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartParams {
    script: PathBuf,
    cwd: PathBuf,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    session: Option<String>,
    /// A `node` binary to use instead of the one on `PATH`.
    #[serde(default)]
    node: Option<String>,
}

#[derive(Deserialize)]
struct SessionParams {
    session: String,
}

#[derive(Deserialize)]
struct WriteBinaryParams {
    path: PathBuf,
    base64: String,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "start" => {
            let StartParams { script, cwd, env, session, node } = params(p)?;
            reply(json!({ "id": start(core, node.as_deref().unwrap_or("node"), &script, &cwd, &env, session)? }))
        }
        "stopSession" => {
            let SessionParams { session } = params(p)?;
            reply(core.inner.ext_hosts.stop_session(&session))
        }
        "which" => reply(crate::env::which("node").map(|p| p.to_string_lossy().into_owned())),
        "writeBinary" => {
            let WriteBinaryParams { path, base64 } = params(p)?;
            write_binary(&path, &base64)?;
            reply(())
        }
        _ => core.inner.ext_hosts.dispatch(name, p),
    }
}

fn write_binary(path: &Path, data: &str) -> Result<(), RpcError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|err| RpcError::new("invalidParams", format!("invalid base64: {err}")))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, bytes)?;
    Ok(())
}

fn start(
    core: &Core,
    node: &str,
    script: &Path,
    cwd: &Path,
    env: &HashMap<String, String>,
    session: Option<String>,
) -> Result<u32, RpcError> {
    if crate::env::which(node).is_none() {
        return Err(RpcError::new(
            "notInstalled",
            format!("{node} was not found on PATH. Install Node.js to run extensions that have no web entry point."),
        ));
    }
    let child = crate::env::command(node)
        .arg(script)
        .current_dir(cwd)
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    serve_stdio(core, |inner| &inner.ext_hosts, "exthost", child, session)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_binary_files_and_parents() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("nested").join("blob.bin");
        write_binary(&path, "AAEC/w==").expect("write");
        assert_eq!(std::fs::read(&path).expect("read"), vec![0, 1, 2, 255]);
    }

    #[test]
    fn rejects_invalid_base64() {
        let dir = tempfile::tempdir().expect("temp dir");
        let err = write_binary(&dir.path().join("x"), "not base64!").expect_err("invalid input");
        assert!(err.to_string().contains("invalid base64"));
    }
}
