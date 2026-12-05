//! Local history (IntelliJ style). Every save keeps a copy of the file so earlier versions can be
//! compared and restored even without git.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

const MAX_ENTRIES: usize = 64;
const MAX_SIZE: usize = 4 * 1024 * 1024;

/// One saved version.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    id: String,
    time: u64,
    size: usize,
    source: String,
    hash: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct HistoryIndex {
    path: String,
    entries: Vec<HistoryEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddParams {
    path: String,
    content: String,
    #[serde(default = "save")]
    source: String,
}

fn save() -> String {
    "save".to_owned()
}

#[derive(Deserialize)]
struct PathParams {
    path: String,
}

#[derive(Deserialize)]
struct ReadParams {
    path: String,
    id: String,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    let base = core.inner.paths.data_dir.join("history");
    match name {
        "add" => {
            let AddParams { path, content, source } = params(p)?;
            reply(blocking(move || add(&base, &path, &content, &source)).await?)
        }
        "list" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || Ok(load_index(&dir_for(&base, &path)).entries)).await?)
        }
        "read" => {
            let ReadParams { path, id } = params(p)?;
            if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Err(RpcError::invalid_params("invalid history id"));
            }
            reply(blocking(move || Ok(std::fs::read_to_string(dir_for(&base, &path).join(format!("{id}.txt")))?)).await?)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn dir_for(base: &Path, path: &str) -> PathBuf {
    base.join(&hex(&Sha256::digest(path.as_bytes()))[..24])
}

fn load_index(dir: &Path) -> HistoryIndex {
    std::fs::read(dir.join("index.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn add(base: &Path, path: &str, content: &str, source: &str) -> Result<Option<HistoryEntry>, RpcError> {
    if content.len() > MAX_SIZE {
        return Ok(None);
    }
    let dir = dir_for(base, path);
    std::fs::create_dir_all(&dir)?;
    let mut index = load_index(&dir);
    let hash = hex(&Sha256::digest(content.as_bytes()));
    if index.entries.last().is_some_and(|e| e.hash == hash) {
        return Ok(None);
    }
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let id = format!("{time}-{}", &hash[..8]);
    std::fs::write(dir.join(format!("{id}.txt")), content)?;
    let entry = HistoryEntry { id, time, size: content.len(), source: source.to_owned(), hash };
    index.path = path.to_owned();
    index.entries.push(entry.clone());
    while index.entries.len() > MAX_ENTRIES {
        let old = index.entries.remove(0);
        if let Err(err) = std::fs::remove_file(dir.join(format!("{}.txt", old.id))) {
            // A missing old snapshot only costs disk space and the index still drops it.
            tracing::debug!("cannot prune history entry {}: {err}", old.id);
        }
    }
    std::fs::write(dir.join("index.json"), serde_json::to_vec(&index)?)?;
    Ok(Some(entry))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_distinct_versions_only() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        assert!(add(dir.path(), "/a.txt", "one", "save")?.is_some());
        assert!(add(dir.path(), "/a.txt", "one", "save")?.is_none());
        assert!(add(dir.path(), "/a.txt", "two", "save")?.is_some());
        let index = load_index(&dir_for(dir.path(), "/a.txt"));
        assert_eq!(index.entries.len(), 2);
        Ok(())
    }
}
