//! Installed VS Code extensions.
//!
//! Each extension lives unpacked in `<dataDir>/extensions/<publisher>.<name>-<version>/`, the
//! `extension/` folder of its `.vsix`. Extensions come from a `.vsix` file, a folder (such as one
//! of VS Code's own installed extensions) or Open VSX. Manifests are returned with their
//! `%placeholder%` strings resolved from `package.nls.json`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::Semaphore;

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

const OPEN_VSX: &str = "https://open-vsx.org";

/// VS Code's list of malicious and deprecated extensions, the one its own update check reads.
const CONTROL_LIST_URL: &str = "https://main.vscode-cdn.net/extensions/marketplace.json";

/// How long a fetched control list is reused.
const CONTROL_LIST_TTL: Duration = Duration::from_hours(4);

/// Open VSX requests that run at once during an update check.
const PARALLEL_REQUESTS: usize = 8;

static CONTROL_LIST: Mutex<Option<(Instant, ControlList)>> = Mutex::new(None);

/// Publisher VS Code assigns to manifests without one.
const NO_PUBLISHER: &str = "undefined_publisher";

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("tiny-vsc/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_mins(5))
        .build()
        .unwrap_or_default()
});

/// An extension folder with its parsed manifest.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    /// `publisher.name` in lowercase.
    pub id: String,
    /// Absolute folder holding `package.json`.
    pub path: String,
    /// `package.json` with placeholders resolved.
    pub manifest: Value,
}

#[derive(Deserialize)]
struct PathParams {
    path: PathBuf,
}

#[derive(Deserialize)]
struct IdParams {
    id: String,
}

#[derive(Deserialize)]
struct SearchParams {
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: u32,
    #[serde(default = "default_size")]
    size: u32,
}

fn default_size() -> u32 {
    30
}

#[derive(Deserialize)]
struct OpenVsxParams {
    namespace: String,
    name: String,
    #[serde(default)]
    version: Option<String>,
}

#[derive(Deserialize)]
struct IdsParams {
    ids: Vec<String>,
}

/// Where a deprecated extension's users should go instead.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Replacement {
    /// Lowercase `publisher.name` of the replacement, when it is an extension.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// The newest release of an extension on Open VSX.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenVsxLatest {
    pub namespace: String,
    pub name: String,
    pub version: String,
    pub pre_release: bool,
    pub deprecated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replacement: Option<Replacement>,
}

/// An entry of the control list's `deprecated` map.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deprecation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replacement: Option<Replacement>,
    /// Settings of the editor that took over the extension's job.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<String>,
    /// Markdown explaining what to use instead.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub additional_info: Option<String>,
}

/// Malicious and deprecated extensions by lowercase id.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ControlList {
    pub malicious: Vec<String>,
    pub deprecated: BTreeMap<String, Deprecation>,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    let dir = core.inner.paths.data_dir.join("extensions");
    match name {
        "list" => reply(blocking(move || Ok(list_dir(&dir, &HashSet::new()))).await?),
        "installVsix" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || install_zip(File::open(&path)?, &dir)).await?)
        }
        "installFromFolder" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || install_folder(&path, &dir)).await?)
        }
        "uninstall" => {
            let IdParams { id } = params(p)?;
            reply(blocking(move || uninstall(&dir, &id)).await?)
        }
        "openVsxSearch" => reply(open_vsx_search(params(p)?).await?),
        "openVsxDetails" => reply(open_vsx_details(params(p)?).await?),
        "openVsxInstall" => {
            let path = open_vsx_download(params(p)?, &dir).await?;
            reply(blocking(move || install_download(&path, &dir)).await?)
        }
        "vscodeInstalled" => reply(blocking(|| Ok(vscode_installed())).await?),
        "openVsxLatest" => {
            let IdsParams { ids } = params(p)?;
            reply(open_vsx_latest(ids).await?)
        }
        "controlList" => reply(control_list().await?),
        _ => Err(RpcError::unknown_method(name)),
    }
}

/// Replaces every string value that is exactly `%key%` with the key's text from `nls`.
fn resolve_placeholders(value: &mut Value, nls: &Map<String, Value>) {
    match value {
        Value::String(text) => {
            let Some(key) = text.strip_prefix('%').and_then(|rest| rest.strip_suffix('%')) else {
                return;
            };
            let message = match nls.get(key) {
                Some(Value::String(message)) => Some(message.clone()),
                Some(Value::Object(entry)) => entry.get("message").and_then(Value::as_str).map(str::to_owned),
                _ => None,
            };
            if let Some(message) = message {
                *text = message;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| resolve_placeholders(item, nls)),
        Value::Object(map) => map.values_mut().for_each(|item| resolve_placeholders(item, nls)),
        _ => {}
    }
}

/// Lowercase `publisher.name` and the version of a manifest, filling in VS Code's defaults.
fn identity(manifest: &mut Value) -> Option<(String, String)> {
    let object = manifest.as_object_mut()?;
    let name = object.get("name")?.as_str()?.to_owned();
    let publisher = object.entry("publisher").or_insert_with(|| json!(NO_PUBLISHER)).as_str().unwrap_or(NO_PUBLISHER).to_owned();
    let version = object.entry("version").or_insert_with(|| json!("0.0.0")).as_str().unwrap_or("0.0.0").to_owned();
    Some((format!("{publisher}.{name}").to_lowercase(), version))
}

fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// Reads the extension in `folder`, or `None` when it has no valid `package.json`.
fn read_extension(folder: &Path) -> Option<Installed> {
    let mut manifest = read_json(&folder.join("package.json"))?;
    let (id, _) = identity(&mut manifest)?;
    if let Some(Value::Object(nls)) = read_json(&folder.join("package.nls.json")) {
        resolve_placeholders(&mut manifest, &nls);
    }
    Some(Installed { id, path: folder.to_string_lossy().into_owned(), manifest })
}

/// Orders versions like `1.10.0` after `1.9.2`, comparing numeric parts as numbers.
fn version_key(version: &str) -> Vec<(u64, String)> {
    version.split(['.', '-', '+']).map(|part| (part.parse().unwrap_or(0), part.to_owned())).collect()
}

/// Lists the extension folders in `dir`, skipping hidden and `skip`ped names and keeping the newest version of each id.
fn list_dir(dir: &Path, skip: &HashSet<String>) -> Vec<Installed> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<Installed> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || skip.contains(&name) || !entry.path().is_dir() {
            continue;
        }
        let Some(extension) = read_extension(&entry.path()) else { continue };
        let version = |e: &Installed| version_key(e.manifest["version"].as_str().unwrap_or_default());
        match found.iter_mut().find(|e| e.id == extension.id) {
            Some(existing) if version(existing) < version(&extension) => *existing = extension,
            Some(_) => {}
            None => found.push(extension),
        }
    }
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

/// VS Code's installed extensions, without the ones it marked obsolete.
fn vscode_installed() -> Vec<Installed> {
    let Some(dir) = dirs::home_dir().map(|home| home.join(".vscode").join("extensions")) else {
        return Vec::new();
    };
    let obsolete = match read_json(&dir.join(".obsolete")) {
        Some(Value::Object(map)) => map.into_iter().filter(|(_, v)| v.as_bool().unwrap_or(false)).map(|(k, _)| k).collect(),
        _ => HashSet::new(),
    };
    list_dir(&dir, &obsolete)
}

fn staging_dir(dir: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let staging = dir.join(format!(".installing-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&staging)?;
    Ok(staging)
}

/// Moves a fully written `staging` folder into place, replacing every installed version of the same extension.
fn finish_install(staging: &Path, dir: &Path) -> Result<Installed, RpcError> {
    let Some(mut manifest) = read_json(&staging.join("package.json")) else {
        return Err(RpcError::new("invalidData", "the extension has no valid package.json"));
    };
    let Some((id, version)) = identity(&mut manifest) else {
        return Err(RpcError::new("invalidData", "package.json needs a name"));
    };
    uninstall(dir, &id)?;
    let target = dir.join(format!("{id}-{version}"));
    if target.exists() {
        std::fs::remove_dir_all(&target)?;
    }
    std::fs::rename(staging, &target)?;
    read_extension(&target).ok_or_else(|| RpcError::new("invalidData", "cannot read the installed extension"))
}

fn unpack<R: Read + Seek>(reader: R, staging: &Path) -> Result<(), RpcError> {
    let mut archive = zip::ZipArchive::new(reader).map_err(|err| RpcError::new("invalidData", format!("not a .vsix file: {err}")))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|err| RpcError::new("invalidData", err.to_string()))?;
        // Entries outside `extension/` or escaping it with `..` are skipped.
        let Some(relative) = entry.enclosed_name().and_then(|path| path.strip_prefix("extension").ok().map(Path::to_path_buf)) else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            continue;
        }
        let target = staging.join(&relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::io::copy(&mut entry, &mut File::create(&target)?)?;
        // Like VS Code, executables in the archive stay executable, so bundled language servers can start.
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode().filter(|mode| mode & 0o111 != 0) {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(mode & 0o777))?;
        }
    }
    Ok(())
}

/// Installs a `.vsix` archive, unpacking its `extension/` folder.
fn install_zip<R: Read + Seek>(reader: R, dir: &Path) -> Result<Installed, RpcError> {
    let staging = staging_dir(dir)?;
    let result = unpack(reader, &staging).and_then(|()| finish_install(&staging, dir));
    if result.is_err() {
        // A failed install leaves nothing behind, and the original error matters more than cleanup.
        let _ = std::fs::remove_dir_all(&staging);
    }
    result
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == ".git" {
            continue;
        }
        let source = entry.path();
        if source.is_dir() {
            copy_tree(&source, &to.join(&name))?;
        } else {
            std::fs::copy(&source, to.join(&name))?;
        }
    }
    Ok(())
}

/// Installs an unpacked extension folder by copying it.
fn install_folder(source: &Path, dir: &Path) -> Result<Installed, RpcError> {
    if !source.join("package.json").is_file() {
        return Err(RpcError::new("invalidData", format!("{} has no package.json", source.display())));
    }
    let staging = staging_dir(dir)?;
    let result = copy_tree(source, &staging).map_err(RpcError::from).and_then(|()| finish_install(&staging, dir));
    if result.is_err() {
        // A failed install leaves nothing behind, and the original error matters more than cleanup.
        let _ = std::fs::remove_dir_all(&staging);
    }
    result
}

/// Removes every installed version of `id`. Returns how many folders were removed.
fn uninstall(dir: &Path, id: &str) -> Result<usize, RpcError> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(0) };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        if !hidden && path.is_dir() && read_extension(&path).is_some_and(|e| e.id.eq_ignore_ascii_case(id)) {
            std::fs::remove_dir_all(&path)?;
            removed += 1;
        }
    }
    Ok(removed)
}

fn http_error(err: &reqwest::Error) -> RpcError {
    RpcError::new("network", err.to_string())
}

async fn get_json(url: reqwest::Url) -> Result<Value, RpcError> {
    let response = CLIENT.get(url).send().await.map_err(|e| http_error(&e))?;
    let status = response.status();
    let body: Value = response.json().await.map_err(|e| http_error(&e))?;
    if !status.is_success() {
        let message = body["error"].as_str().map_or_else(|| format!("Open VSX answered {status}"), str::to_owned);
        return Err(RpcError::new(if status.as_u16() == 404 { "notFound" } else { "failed" }, message));
    }
    Ok(body)
}

async fn open_vsx_search(p: SearchParams) -> Result<Value, RpcError> {
    let (offset, size) = (p.offset.to_string(), p.size.min(100).to_string());
    let query = [("query", p.query.as_str()), ("offset", &offset), ("size", &size), ("sortBy", "relevance"), ("sortOrder", "desc")];
    let url = reqwest::Url::parse_with_params(&format!("{OPEN_VSX}/api/-/search"), query).map_err(RpcError::invalid_params)?;
    get_json(url).await
}

fn metadata_url(p: &OpenVsxParams) -> Result<reqwest::Url, RpcError> {
    let valid = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && part != "..";
    let mut parts = vec![p.namespace.as_str(), p.name.as_str()];
    parts.extend(p.version.as_deref());
    if !parts.iter().copied().all(valid) {
        return Err(RpcError::invalid_params("invalid Open VSX extension id"));
    }
    reqwest::Url::parse(&format!("{OPEN_VSX}/api/{}", parts.join("/"))).map_err(RpcError::invalid_params)
}

async fn get_text(url: &str) -> Option<String> {
    let response = CLIENT.get(url).send().await.ok()?.error_for_status().ok()?;
    response.text().await.ok()
}

/// Metadata of an Open VSX extension with its README and changelog.
async fn open_vsx_details(p: OpenVsxParams) -> Result<Value, RpcError> {
    let metadata = get_json(metadata_url(&p)?).await?;
    let file = |key: &str| metadata["files"][key].as_str().map(str::to_owned);
    let fetch = |key: &str| {
        let url = file(key);
        async move { if let Some(url) = url { get_text(&url).await } else { None } }
    };
    let (readme, changelog) = tokio::join!(fetch("readme"), fetch("changelog"));
    Ok(json!({ "metadata": metadata, "readme": readme, "changelog": changelog }))
}

/// The Open VSX target platform of this build, like `darwin-arm64`, as VS Code names it.
fn target_platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" if cfg!(target_env = "musl") => "alpine",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        "arm" => "armhf",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

/// The `.vsix` for this platform. Open VSX's `files.download` is an arbitrary target of a platform-specific
/// extension, so the `downloads` map is read first, and an extension without a build for this platform fails.
fn download_url(metadata: &Value, target: Option<&str>) -> Option<String> {
    let downloads = metadata["downloads"].as_object().filter(|map| !map.is_empty());
    let Some(downloads) = downloads else {
        return metadata["files"]["download"].as_str().map(str::to_owned);
    };
    target.and_then(|t| downloads.get(t)).or_else(|| downloads.get("universal")).and_then(Value::as_str).map(str::to_owned)
}

/// How long a `.vsix` download may go without receiving data. Large extensions take longer than the
/// client's total timeout, so downloads only fail when the connection stalls.
const DOWNLOAD_IDLE: Duration = Duration::from_secs(60);

static DOWNLOAD_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("tiny-vsc/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(DOWNLOAD_IDLE)
        .build()
        .unwrap_or_default()
});

/// Downloads the `.vsix` for this platform into a hidden file in `dir`, chunk by chunk, and returns its path.
async fn open_vsx_download(p: OpenVsxParams, dir: &Path) -> Result<PathBuf, RpcError> {
    use tokio::io::AsyncWriteExt as _;
    let metadata = get_json(metadata_url(&p)?).await?;
    let target = target_platform();
    let Some(download) = download_url(&metadata, target.as_deref()) else {
        let platform = target.unwrap_or_else(|| "this platform".to_owned());
        return Err(RpcError::new("notFound", format!("{}.{} has no download for {platform}", p.namespace, p.name)));
    };
    let mut response =
        DOWNLOAD_CLIENT.get(&download).send().await.map_err(|e| http_error(&e))?.error_for_status().map_err(|e| http_error(&e))?;
    tokio::fs::create_dir_all(dir).await?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let path = dir.join(format!(".download-{}-{nanos}.vsix", std::process::id()));
    let written = async {
        let mut file = tokio::fs::File::create(&path).await?;
        while let Some(chunk) = response.chunk().await.map_err(|e| http_error(&e))? {
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        Ok::<(), RpcError>(())
    }
    .await;
    if let Err(err) = written {
        // A partial download is useless, and the download error matters more than cleanup.
        let _ = tokio::fs::remove_file(&path).await;
        return Err(err);
    }
    Ok(path)
}

/// Installs a downloaded `.vsix` and removes the download, whether or not the install worked.
fn install_download(path: &Path, dir: &Path) -> Result<Installed, RpcError> {
    let result = File::open(path).map_err(RpcError::from).and_then(|file| install_zip(std::io::BufReader::new(file), dir));
    // The download is a temporary file, and the install result matters more than its cleanup.
    let _ = std::fs::remove_file(path);
    result
}

/// The replacement in an Open VSX `replacement` object, whose `url` points at the replacement's Open VSX page.
fn open_vsx_replacement(value: &Value) -> Option<Replacement> {
    let url = value["url"].as_str().map(str::to_owned);
    let display_name = value["displayName"].as_str().map(str::to_owned);
    if url.is_none() && display_name.is_none() {
        return None;
    }
    let id = url.as_deref().and_then(|url| url.strip_prefix(OPEN_VSX)?.strip_prefix("/extension/")).and_then(|path| {
        let mut parts = path.trim_end_matches('/').split('/');
        match (parts.next(), parts.next(), parts.next()) {
            (Some(namespace), Some(name), None) if !namespace.is_empty() && !name.is_empty() => {
                Some(format!("{namespace}.{name}").to_lowercase())
            }
            _ => None,
        }
    });
    Some(Replacement { id, display_name, url })
}

/// Reads the latest release from the metadata Open VSX returns for `/api/{namespace}/{name}`.
fn parse_open_vsx_latest(metadata: &Value) -> Option<OpenVsxLatest> {
    let text = |key: &str| metadata[key].as_str().map(str::to_owned);
    Some(OpenVsxLatest {
        namespace: text("namespace")?,
        name: text("name")?,
        version: text("version")?,
        pre_release: metadata["preRelease"].as_bool().unwrap_or(false),
        deprecated: metadata["deprecated"].as_bool().unwrap_or(false),
        replacement: open_vsx_replacement(&metadata["replacement"]),
    })
}

/// The latest Open VSX release of each `publisher.name` in `ids`. Extensions Open VSX does not have are left out.
async fn open_vsx_latest(ids: Vec<String>) -> Result<HashMap<String, OpenVsxLatest>, RpcError> {
    let permits = Arc::new(Semaphore::new(PARALLEL_REQUESTS));
    let mut tasks = tokio::task::JoinSet::new();
    for id in ids {
        let Some((namespace, name)) = id.split_once('.') else { continue };
        let request = OpenVsxParams { namespace: namespace.to_owned(), name: name.to_owned(), version: None };
        let Ok(url) = metadata_url(&request) else { continue };
        let permits = permits.clone();
        tasks.spawn(async move {
            let _permit = permits.acquire_owned().await;
            (id.to_lowercase(), get_json(url).await)
        });
    }
    let (mut found, mut network_error, mut answered) = (HashMap::new(), None, false);
    while let Some(joined) = tasks.join_next().await {
        let Ok((id, result)) = joined else { continue };
        match result {
            Ok(metadata) => {
                answered = true;
                if let Some(latest) = parse_open_vsx_latest(&metadata) {
                    found.insert(id, latest);
                }
            }
            Err(err) if err.code == "network" => network_error = Some(err),
            Err(_) => answered = true,
        }
    }
    // Only a check where Open VSX never answered is an error. An extension it does not have just has no update.
    match network_error {
        Some(err) if !answered => Err(err),
        _ => Ok(found),
    }
}

fn parse_deprecation(value: &Value) -> Deprecation {
    let extension = &value["extension"];
    let replacement = extension["id"].as_str().map(|id| Replacement {
        id: Some(id.to_lowercase()),
        display_name: extension["displayName"].as_str().map(str::to_owned),
        url: None,
    });
    let settings =
        value["settings"].as_array().map(|list| list.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default();
    Deprecation { replacement, settings, additional_info: value["additionalInfo"].as_str().map(str::to_owned) }
}

/// Reads `marketplace.json`. A `deprecated` entry is `true` or an object with the replacement extension, settings or a note.
fn parse_control_list(value: &Value) -> ControlList {
    let malicious = value["malicious"]
        .as_array()
        .map(|list| list.iter().filter_map(Value::as_str).map(str::to_lowercase).collect())
        .unwrap_or_default();
    let deprecated = value["deprecated"]
        .as_object()
        .map(|map| {
            map.iter()
                .filter(|(_, entry)| entry.is_object() || entry.as_bool() == Some(true))
                .map(|(id, entry)| (id.to_lowercase(), parse_deprecation(entry)))
                .collect()
        })
        .unwrap_or_default();
    ControlList { malicious, deprecated }
}

/// VS Code's control list, fetched at most every few hours.
async fn control_list() -> Result<ControlList, RpcError> {
    if let Some((fetched, list)) = CONTROL_LIST.lock().as_ref()
        && fetched.elapsed() < CONTROL_LIST_TTL
    {
        return Ok(list.clone());
    }
    let url = reqwest::Url::parse(CONTROL_LIST_URL).map_err(RpcError::invalid_params)?;
    let list = parse_control_list(&get_json(url).await?);
    *CONTROL_LIST.lock() = Some((Instant::now(), list.clone()));
    Ok(list)
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};

    use zip::write::SimpleFileOptions;

    use super::*;

    fn vsix(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in entries {
            writer.start_file(*name, SimpleFileOptions::default()).expect("start entry");
            writer.write_all(content.as_bytes()).expect("write entry");
        }
        writer.finish().expect("finish zip").into_inner()
    }

    const MANIFEST: &str = r#"{"name":"demo","publisher":"Acme","version":"1.2.0","displayName":"%displayName%","contributes":{"commands":[{"command":"demo.run","title":"%run.title%"}]}}"#;

    #[test]
    fn picks_the_download_for_this_platform() {
        let specific = json!({
            "files": { "download": "alpine" },
            "downloads": { "alpine-arm64": "alpine", "darwin-arm64": "mac", "linux-x64": "linux" },
        });
        assert_eq!(download_url(&specific, Some("darwin-arm64")).as_deref(), Some("mac"));
        assert_eq!(download_url(&specific, Some("win32-x64")), None);
        let with_universal = json!({ "files": { "download": "alpine" }, "downloads": { "alpine-arm64": "alpine", "universal": "any" } });
        assert_eq!(download_url(&with_universal, Some("darwin-arm64")).as_deref(), Some("any"));
        let universal_only = json!({ "files": { "download": "any" } });
        assert_eq!(download_url(&universal_only, Some("darwin-arm64")).as_deref(), Some("any"));
    }

    #[test]
    fn installs_vsix_and_skips_entries_outside_extension_folder() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bytes = vsix(&[
            ("extension.vsixmanifest", "<xml/>"),
            ("extension/package.json", MANIFEST),
            ("extension/syntaxes/demo.tmLanguage.json", "{}"),
            ("extension/../evil.txt", "nope"),
        ]);
        let installed = install_zip(Cursor::new(bytes), dir.path()).expect("install");
        let folder = dir.path().join("acme.demo-1.2.0");
        assert_eq!(installed.id, "acme.demo");
        assert_eq!(PathBuf::from(&installed.path), folder);
        assert!(folder.join("syntaxes/demo.tmLanguage.json").is_file());
        assert!(!folder.join("extension.vsixmanifest").exists());
        assert!(!dir.path().join("evil.txt").exists());
        assert_eq!(list_dir(dir.path(), &HashSet::new()).len(), 1);
    }

    #[test]
    fn reinstall_replaces_older_version_and_uninstall_removes_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        install_zip(Cursor::new(vsix(&[("extension/package.json", MANIFEST)])), dir.path()).expect("first install");
        let newer = MANIFEST.replace("1.2.0", "1.10.0");
        install_zip(Cursor::new(vsix(&[("extension/package.json", &newer)])), dir.path()).expect("second install");
        let list = list_dir(dir.path(), &HashSet::new());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].manifest["version"], "1.10.0");
        assert!(!dir.path().join("acme.demo-1.2.0").exists());
        assert_eq!(uninstall(dir.path(), "Acme.Demo").expect("uninstall"), 1);
        assert!(list_dir(dir.path(), &HashSet::new()).is_empty());
    }

    #[test]
    fn rejects_archives_without_manifest() {
        let dir = tempfile::tempdir().expect("tempdir");
        let result = install_zip(Cursor::new(vsix(&[("extension/readme.md", "hi")])), dir.path());
        assert!(result.is_err());
        assert_eq!(std::fs::read_dir(dir.path()).expect("read dir").count(), 0);
    }

    #[test]
    fn resolves_placeholders_from_nls_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("package.json"), MANIFEST).expect("write manifest");
        let nls = r#"{"displayName":"Demo Tools","run.title":{"message":"Run Demo","comment":["shown in the palette"]}}"#;
        std::fs::write(dir.path().join("package.nls.json"), nls).expect("write nls");
        let extension = read_extension(dir.path()).expect("read extension");
        assert_eq!(extension.manifest["displayName"], "Demo Tools");
        assert_eq!(extension.manifest["contributes"]["commands"][0]["title"], "Run Demo");
        assert_eq!(extension.manifest["contributes"]["commands"][0]["command"], "demo.run");
    }

    #[test]
    fn missing_publisher_gets_vscode_default() {
        let mut manifest = json!({ "name": "sigs", "version": "0.0.2" });
        assert_eq!(identity(&mut manifest), Some(("undefined_publisher.sigs".to_owned(), "0.0.2".to_owned())));
    }

    #[test]
    fn skips_obsolete_and_keeps_newest_duplicate() {
        let dir = tempfile::tempdir().expect("tempdir");
        for (folder, version) in [("acme.demo-1.0.0", "1.0.0"), ("acme.demo-2.0.0", "2.0.0"), ("acme.demo-3.0.0", "3.0.0")] {
            std::fs::create_dir(dir.path().join(folder)).expect("mkdir");
            std::fs::write(dir.path().join(folder).join("package.json"), MANIFEST.replace("1.2.0", version)).expect("write");
        }
        let skip = HashSet::from(["acme.demo-3.0.0".to_owned()]);
        let list = list_dir(dir.path(), &skip);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].manifest["version"], "2.0.0");
    }

    #[test]
    fn parses_latest_open_vsx_release_with_replacement() {
        let metadata = json!({
            "namespace": "silvenon", "name": "mdx", "version": "0.1.1", "preRelease": false, "deprecated": true,
            "replacement": { "displayName": "MDX", "url": "https://open-vsx.org/extension/unifiedjs/vscode-mdx" },
        });
        let latest = parse_open_vsx_latest(&metadata).expect("latest");
        assert_eq!(latest.version, "0.1.1");
        assert!(latest.deprecated && !latest.pre_release);
        let replacement = latest.replacement.expect("replacement");
        assert_eq!(replacement.id.as_deref(), Some("unifiedjs.vscode-mdx"));
        assert_eq!(replacement.display_name.as_deref(), Some("MDX"));
    }

    #[test]
    fn current_open_vsx_release_has_no_replacement() {
        let metadata = json!({ "namespace": "redhat", "name": "java", "version": "1.59.0", "preRelease": true, "deprecated": false, "replacement": null });
        let latest = parse_open_vsx_latest(&metadata).expect("latest");
        assert!(latest.pre_release && !latest.deprecated);
        assert_eq!(latest.replacement, None);
        assert_eq!(parse_open_vsx_latest(&json!({ "error": "Extension not found" })), None);
        let elsewhere = open_vsx_replacement(&json!({ "url": "https://example.com/tool" })).expect("replacement");
        assert_eq!(elsewhere.id, None);
    }

    #[test]
    fn parses_control_list_entries() {
        let list = parse_control_list(&json!({
            "malicious": ["Evil.Stealer", 3],
            "deprecated": {
                "Old.Plain": true,
                "Old.Ignored": false,
                "Old.Moved": { "disallowInstall": true, "extension": { "id": "New.Thing", "displayName": "New Thing" } },
                "Old.Builtin": { "settings": ["editor.bracketPairColorization.enabled"] },
                "Old.Sync": { "disallowInstall": true, "additionalInfo": "Use the built-in Settings Sync." },
            },
        }));
        assert_eq!(list.malicious, ["evil.stealer"]);
        assert_eq!(list.deprecated.len(), 4);
        assert_eq!(list.deprecated["old.plain"], Deprecation::default());
        let moved = list.deprecated["old.moved"].replacement.clone().expect("replacement");
        assert_eq!((moved.id.as_deref(), moved.display_name.as_deref()), (Some("new.thing"), Some("New Thing")));
        assert_eq!(list.deprecated["old.builtin"].settings, ["editor.bracketPairColorization.enabled"]);
        assert_eq!(list.deprecated["old.sync"].additional_info.as_deref(), Some("Use the built-in Settings Sync."));
        assert_eq!(parse_control_list(&json!({})), ControlList::default());
    }
}
