//! File system access for the explorer and editors.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

const MAX_TEXT_FILE: u64 = 64 * 1024 * 1024;
const MAX_BINARY_FILE: u64 = 64 * 1024 * 1024;

/// Kind of a directory entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Regular file.
    File,
    /// Directory.
    Dir,
    /// Anything else, such as sockets or broken links.
    Other,
}

/// One entry returned by `fs.readDir`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    name: String,
    kind: Kind,
    symlink: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    symlink_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    links: Option<u64>,
    readonly: bool,
}

/// Metadata returned by `fs.stat`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    kind: Kind,
    size: u64,
    mtime: f64,
    symlink: bool,
    readonly: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    symlink_target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    links: Option<u64>,
}

/// Decoded file content returned by `fs.readFile`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    content: String,
    encoding: &'static str,
    bom: bool,
    binary: bool,
    size: u64,
    mtime: f64,
    readonly: bool,
}

#[derive(Deserialize)]
struct PathParams {
    path: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteParams {
    path: PathBuf,
    content: String,
    #[serde(default)]
    encoding: Option<String>,
    #[serde(default)]
    bom: bool,
}

#[derive(Deserialize)]
struct AppendParams {
    path: PathBuf,
    content: String,
}

#[derive(Deserialize)]
struct MoveParams {
    from: PathBuf,
    to: PathBuf,
    /// Replace an existing target, file or folder, instead of failing with `exists`.
    #[serde(default)]
    overwrite: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteParams {
    path: PathBuf,
    #[serde(default = "yes")]
    use_trash: bool,
}

#[derive(Deserialize)]
struct OpenParams {
    target: String,
}

const fn yes() -> bool {
    true
}

pub(crate) async fn dispatch(_core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "readDir" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || read_dir(&path)).await?)
        }
        "stat" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || Ok(stat(&path))).await?)
        }
        "readFile" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || read_file(&path)).await?)
        }
        "readBinary" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || read_binary(&path)).await?)
        }
        "writeFile" => {
            let w: WriteParams = params(p)?;
            reply(blocking(move || write_file(&w.path, &w.content, w.encoding.as_deref(), w.bom)).await?)
        }
        "appendFile" => {
            let a: AppendParams = params(p)?;
            reply(blocking(move || append_file(&a.path, &a.content)).await?)
        }
        "createFile" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || create_file(&path)).await?)
        }
        "createDir" => {
            let PathParams { path } = params(p)?;
            reply(blocking(move || Ok(std::fs::create_dir_all(&path)?)).await?)
        }
        "rename" => {
            let m: MoveParams = params(p)?;
            reply(blocking(move || rename(&m.from, &m.to, m.overwrite)).await?)
        }
        "copy" => {
            let m: MoveParams = params(p)?;
            reply(blocking(move || copy(&m.from, &m.to, m.overwrite)).await?)
        }
        "delete" => {
            let d: DeleteParams = params(p)?;
            reply(blocking(move || delete(&d.path, d.use_trash)).await?)
        }
        "reveal" => {
            let PathParams { path } = params(p)?;
            reply(reveal(&path)?)
        }
        "openExternal" => {
            let OpenParams { target } = params(p)?;
            reply(open_external(&target)?)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

fn mtime_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

fn kind_of(file_type: std::fs::FileType) -> Kind {
    if file_type.is_dir() {
        Kind::Dir
    } else if file_type.is_file() {
        Kind::File
    } else {
        Kind::Other
    }
}

/// Lists a directory. Symlinks are resolved so a link to a directory shows as a directory.
///
/// # Errors
///
/// Fails when the directory cannot be read.
pub fn read_dir(path: &Path) -> Result<Vec<DirEntry>, RpcError> {
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(path)? {
        let Ok(entry) = entry else { continue };
        let Ok(file_type) = entry.file_type() else { continue };
        let symlink = file_type.is_symlink();
        let path = entry.path();
        let meta = std::fs::metadata(&path).ok();
        let kind = meta.as_ref().map_or(Kind::Other, |m| kind_of(m.file_type()));
        let kind = if symlink { kind } else { kind_of(file_type) };
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind,
            symlink,
            symlink_target: if symlink { link_target(&path) } else { None },
            links: if symlink { None } else { meta.as_ref().and_then(hard_links) },
            readonly: meta.as_ref().is_some_and(|m| m.permissions().readonly()),
        });
    }
    Ok(entries)
}

/// Returns metadata, or `None` when the path does not exist.
#[must_use]
pub fn stat(path: &Path) -> Option<Stat> {
    let link = std::fs::symlink_metadata(path).ok()?;
    let meta = std::fs::metadata(path).unwrap_or_else(|_| link.clone());
    Some(Stat {
        kind: kind_of(meta.file_type()),
        size: meta.len(),
        mtime: mtime_ms(&meta),
        symlink: link.file_type().is_symlink(),
        readonly: meta.permissions().readonly(),
        symlink_target: if link.file_type().is_symlink() { link_target(path) } else { None },
        links: if link.file_type().is_symlink() { None } else { hard_links(&meta) },
    })
}

fn link_target(path: &Path) -> Option<String> {
    std::fs::read_link(path).ok().map(|t| t.to_string_lossy().into_owned())
}

/// Hard link count of a regular file, `None` for directories and on platforms without it.
#[cfg(unix)]
fn hard_links(meta: &std::fs::Metadata) -> Option<u64> {
    use std::os::unix::fs::MetadataExt as _;
    meta.is_file().then(|| meta.nlink())
}

#[cfg(not(unix))]
fn hard_links(_meta: &std::fs::Metadata) -> Option<u64> {
    None
}

/// Reads and decodes a text file. Binary files come back with `binary: true` and no content.
///
/// # Errors
///
/// Fails when the file cannot be read or is larger than 64 MiB.
pub fn read_file(path: &Path) -> Result<FileContent, RpcError> {
    let meta = std::fs::metadata(path)?;
    if meta.is_dir() {
        return Err(RpcError::new("isDirectory", format!("{} is a directory", path.display())));
    }
    if meta.len() > MAX_TEXT_FILE {
        return Err(RpcError::new("tooLarge", format!("{} is larger than 64 MiB", path.display())));
    }
    let bytes = std::fs::read(path)?;
    let (content, encoding, bom, binary) = decode(&bytes);
    Ok(FileContent { content, encoding, bom, binary, size: meta.len(), mtime: mtime_ms(&meta), readonly: meta.permissions().readonly() })
}

/// Decodes bytes into text, detecting BOMs, UTF-8 and binary content.
///
/// Returns the text, the encoding label, whether a BOM was present and whether the data is binary.
#[must_use]
pub fn decode(bytes: &[u8]) -> (String, &'static str, bool, bool) {
    if let Some((encoding, bom_len)) = encoding_rs::Encoding::for_bom(bytes) {
        let (text, _) = encoding.decode_without_bom_handling(&bytes[bom_len..]);
        let label = if encoding == encoding_rs::UTF_8 {
            "utf-8"
        } else if encoding == encoding_rs::UTF_16LE {
            "utf-16le"
        } else {
            "utf-16be"
        };
        return (text.into_owned(), label, true, false);
    }
    let sniff = &bytes[..bytes.len().min(8192)];
    if sniff.contains(&0) {
        return (String::new(), "binary", false, true);
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_owned(), "utf-8", false, false),
        Err(_) => {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            (text.into_owned(), "windows-1252", false, false)
        }
    }
}

/// Encodes text for writing in the given encoding.
#[must_use]
pub fn encode(content: &str, encoding: Option<&str>, bom: bool) -> Vec<u8> {
    match encoding.unwrap_or("utf-8") {
        "utf-16le" => {
            let mut out = vec![0xFF, 0xFE];
            out.extend(content.encode_utf16().flat_map(u16::to_le_bytes));
            out
        }
        "utf-16be" => {
            let mut out = vec![0xFE, 0xFF];
            out.extend(content.encode_utf16().flat_map(u16::to_be_bytes));
            out
        }
        "windows-1252" => encoding_rs::WINDOWS_1252.encode(content).0.into_owned(),
        _ => {
            let mut out = Vec::with_capacity(content.len() + 3);
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend_from_slice(content.as_bytes());
            out
        }
    }
}

fn write_file(path: &Path, content: &str, encoding: Option<&str>, bom: bool) -> Result<Option<Stat>, RpcError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, encode(content, encoding, bom))?;
    Ok(stat(path))
}

/// Appends UTF-8 text to a file, creating it and its folders first, for logs written one line at a time.
fn append_file(path: &Path, content: &str) -> Result<(), RpcError> {
    use std::io::Write as _;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(content.as_bytes())?;
    Ok(())
}

fn read_binary(path: &Path) -> Result<String, RpcError> {
    let meta = std::fs::metadata(path)?;
    if meta.len() > MAX_BINARY_FILE {
        return Err(RpcError::new("tooLarge", format!("{} is larger than 64 MiB", path.display())));
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(std::fs::read(path)?))
}

fn create_file(path: &Path) -> Result<(), RpcError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    Ok(())
}

/// Removes an existing `to` so a move or copy with `overwrite` can take its place.
fn clear_target(to: &Path) -> std::io::Result<()> {
    match std::fs::symlink_metadata(to) {
        Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(to),
        Ok(_) => std::fs::remove_file(to),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

fn rename(from: &Path, to: &Path, overwrite: bool) -> Result<(), RpcError> {
    let case_only = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
    if from == to {
        return Ok(());
    }
    if to.exists() && !case_only {
        if !overwrite {
            return Err(RpcError::new("exists", format!("{} already exists", to.display())));
        }
        if from.starts_with(to) {
            return Err(RpcError::failed("cannot replace a folder with its own content"));
        }
        clear_target(to)?;
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if case_only {
        // Case-insensitive file systems treat both names as the same entry, so hop through a temp name.
        let temp = from.with_file_name(format!(".tiny-vsc-rename-{}", std::process::id()));
        std::fs::rename(from, &temp)?;
        std::fs::rename(&temp, to)?;
    } else {
        std::fs::rename(from, to)?;
    }
    Ok(())
}

fn copy(from: &Path, to: &Path, overwrite: bool) -> Result<(), RpcError> {
    if to.starts_with(from) {
        return Err(RpcError::failed("cannot copy a folder into itself"));
    }
    if to.exists() {
        if !overwrite {
            return Err(RpcError::new("exists", format!("{} already exists", to.display())));
        }
        if from.starts_with(to) {
            return Err(RpcError::failed("cannot replace a folder with its own content"));
        }
        clear_target(to)?;
    }
    copy_recursive(from, to)?;
    Ok(())
}

fn copy_recursive(from: &Path, to: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(from)?.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else {
        std::fs::copy(from, to)?;
    }
    Ok(())
}

/// Moves files to the trash. On macOS this uses `NSFileManager`, because the default Finder method scripts
/// Finder through `osascript` and blocks on an Automation permission prompt.
fn trash_context() -> trash::TrashContext {
    #[cfg_attr(not(target_os = "macos"), expect(unused_mut, reason = "only macOS configures the context"))]
    let mut context = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        context.set_delete_method(DeleteMethod::NsFileManager);
    }
    context
}

fn delete(path: &Path, use_trash: bool) -> Result<(), RpcError> {
    if use_trash {
        match trash_context().delete(path) {
            Ok(()) => return Ok(()),
            // Some Linux setups have no trash. Fall through to a permanent delete there.
            Err(err) => tracing::warn!("trash failed for {}: {err}", path.display()),
        }
    }
    if std::fs::symlink_metadata(path)?.is_dir() {
        std::fs::remove_dir_all(path)?;
    } else {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

fn reveal(path: &Path) -> Result<(), RpcError> {
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = crate::env::std_command("open");
        c.arg("-R").arg(path);
        c
    } else if cfg!(windows) {
        let mut c = crate::env::std_command("explorer");
        c.arg(format!("/select,{}", path.display()));
        c
    } else {
        let mut c = crate::env::std_command("xdg-open");
        c.arg(if path.is_dir() { path } else { path.parent().unwrap_or(path) });
        c
    };
    cmd.spawn()?;
    Ok(())
}

fn open_external(target: &str) -> Result<(), RpcError> {
    let mut cmd = if cfg!(target_os = "macos") {
        crate::env::std_command("open")
    } else if cfg!(windows) {
        let mut c = crate::env::std_command("cmd");
        c.args(["/C", "start", ""]);
        c
    } else {
        crate::env::std_command("xdg-open")
    };
    cmd.arg(target).spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_detects_bom_and_binary() {
        assert_eq!(decode(b"\xEF\xBB\xBFhi"), ("hi".to_owned(), "utf-8", true, false));
        assert!(decode(b"PNG\0\0data").3);
        assert_eq!(decode(b"caf\xE9").1, "windows-1252");
        let utf16 = encode("hé", Some("utf-16le"), true);
        assert_eq!(decode(&utf16).0, "hé");
    }

    #[test]
    fn rename_refuses_to_overwrite() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("a.txt");
        let b = dir.path().join("b.txt");
        std::fs::write(&a, "a")?;
        std::fs::write(&b, "b")?;
        assert!(rename(&a, &b, false).is_err());
        rename(&a, &dir.path().join("A.txt"), false)?;
        assert!(dir.path().join("A.txt").exists());
        Ok(())
    }

    #[test]
    fn rename_and_copy_replace_an_existing_target_with_overwrite() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("pythonrc.py");
        let target = dir.path().join("storage").join("pythonrc.py");
        std::fs::write(&source, "new")?;
        std::fs::create_dir_all(target.parent().ok_or("no parent")?)?;
        std::fs::write(&target, "old")?;
        assert!(copy(&source, &target, false).is_err());
        copy(&source, &target, true)?;
        assert_eq!(std::fs::read_to_string(&target)?, "new");
        let folder = dir.path().join("folder");
        std::fs::create_dir_all(folder.join("stale"))?;
        copy(&source, &folder, true)?;
        assert_eq!(std::fs::read_to_string(&folder)?, "new");
        let moved = dir.path().join("moved");
        std::fs::create_dir_all(moved.join("nested"))?;
        rename(&target, &moved, true)?;
        assert_eq!(std::fs::read_to_string(&moved)?, "new");
        assert!(!target.exists());
        assert!(copy(&dir.path().join("storage"), dir.path(), true).is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn reports_symlink_targets_and_hard_links() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "a")?;
        std::fs::hard_link(&file, dir.path().join("b.txt"))?;
        std::os::unix::fs::symlink("a.txt", dir.path().join("link"))?;
        std::os::unix::fs::symlink("missing", dir.path().join("broken"))?;
        let entries = read_dir(dir.path())?;
        let find = |name: &str| entries.iter().find(|e| e.name == name).ok_or("missing entry");
        assert_eq!(find("a.txt")?.links, Some(2));
        assert_eq!(find("link")?.symlink_target.as_deref(), Some("a.txt"));
        assert_eq!(find("link")?.kind, Kind::File);
        assert_eq!(find("broken")?.kind, Kind::Other);
        assert_eq!(find("broken")?.symlink_target.as_deref(), Some("missing"));
        let s = stat(&dir.path().join("link")).ok_or("no stat")?;
        assert_eq!(s.symlink_target.as_deref(), Some("a.txt"));
        assert_eq!(s.links, None);
        assert_eq!(find("link")?.links, None);
        Ok(())
    }
}
