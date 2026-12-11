//! Persistent UI state and user configuration files.

use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::rpc::{RpcError, RpcResult, blocking, params, reply};
use crate::{AppPaths, Core};

/// Key-value state persisted as JSON in the data directory.
pub(crate) struct Store {
    path: PathBuf,
    config_dir: PathBuf,
    data: Mutex<Map<String, Value>>,
    write_lock: std::sync::Arc<Mutex<()>>,
}

#[derive(Deserialize)]
struct KeyParams {
    key: String,
}

#[derive(Deserialize)]
struct SetParams {
    key: String,
    value: Value,
}

#[derive(Deserialize)]
struct NameParams {
    name: String,
}

#[derive(Deserialize)]
struct WriteParams {
    name: String,
    content: String,
}

impl Store {
    pub(crate) fn load(paths: &AppPaths) -> Self {
        let path = paths.data_dir.join("state.json");
        let data =
            std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Map<String, Value>>(&bytes).ok()).unwrap_or_default();
        Self { path, config_dir: paths.config_dir.clone(), data: Mutex::new(data), write_lock: std::sync::Arc::default() }
    }

    pub(crate) fn get(&self, key: &str) -> Option<Value> {
        self.data.lock().get(key).cloned()
    }

    fn snapshot(&self) -> Vec<u8> {
        serde_json::to_vec_pretty(&*self.data.lock()).unwrap_or_default()
    }

    pub(crate) fn flush(&self) {
        let _guard = self.write_lock.lock();
        if let Err(err) = write_atomic(&self.path, &self.snapshot()) {
            // Shutdown cannot report errors anywhere else.
            tracing::error!("cannot save state: {err}");
        }
    }

    fn config_path(&self, name: &str) -> Result<PathBuf, RpcError> {
        let valid =
            !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) && !name.starts_with('.');
        if valid { Ok(self.config_dir.join(name)) } else { Err(RpcError::invalid_params(format!("invalid config name {name}"))) }
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temp = path.with_extension("tmp");
    std::fs::write(&temp, bytes)?;
    std::fs::rename(&temp, path)
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    let store = &core.inner.store;
    match name {
        "get" => {
            let KeyParams { key } = params(p)?;
            reply(store.get(&key).unwrap_or(Value::Null))
        }
        "set" | "delete" => {
            if name == "set" {
                let SetParams { key, value } = params(p)?;
                store.data.lock().insert(key, value);
            } else {
                let KeyParams { key } = params(p)?;
                store.data.lock().remove(&key);
            }
            let bytes = store.snapshot();
            let path = store.path.clone();
            let lock = store.write_lock.clone();
            blocking(move || {
                let _guard = lock.lock();
                Ok(write_atomic(&path, &bytes)?)
            })
            .await?;
            reply(())
        }
        "readConfig" => {
            let NameParams { name } = params(p)?;
            let path = store.config_path(&name)?;
            let content = match std::fs::read_to_string(&path) {
                Ok(text) => Some(text),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
                Err(err) => return Err(err.into()),
            };
            reply(json!({ "path": path, "content": content }))
        }
        "writeConfig" => {
            let WriteParams { name, content } = params(p)?;
            let path = store.config_path(&name)?;
            std::fs::write(&path, content)?;
            reply(json!({ "path": path }))
        }
        "configPath" => {
            let NameParams { name } = params(p)?;
            reply(json!({ "path": store.config_path(&name)? }))
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}
