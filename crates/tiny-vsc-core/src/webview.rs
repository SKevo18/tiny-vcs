//! Content of the webviews extensions show. The window registers each webview's HTML and the folders it
//! may load files from. The shells serve the HTML at `<root>/<id>/` and files at `<root>/<id>/<absolute path>`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::Value;

use crate::Core;
use crate::rpc::{RpcError, RpcResult, blocking, params, reply};

#[derive(Default)]
pub(crate) struct Webviews {
    entries: Mutex<HashMap<String, Entry>>,
}

#[derive(Default)]
struct Entry {
    html: String,
    roots: Vec<PathBuf>,
}

#[derive(Deserialize)]
struct UpdateParams {
    id: String,
    html: Option<String>,
    roots: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct IdParams {
    id: String,
}

/// What a shell answers a webview iframe's request with.
#[derive(Debug)]
pub struct WebviewResponse {
    /// HTTP status, 200, 403 or 404.
    pub status: u16,
    /// The `Content-Type` header.
    pub mime: &'static str,
    pub body: Vec<u8>,
}

impl WebviewResponse {
    fn error(status: u16) -> Self {
        Self { status, mime: "text/plain; charset=utf-8", body: Vec::new() }
    }
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    match name {
        "update" => {
            let UpdateParams { id, html, roots } = params(p)?;
            // Roots are compared with canonical file paths, and folders that do not exist allow nothing.
            let roots = match roots {
                Some(roots) => Some(blocking(move || Ok(roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).collect())).await?),
                None => None,
            };
            let mut entries = core.inner.webviews.entries.lock();
            let entry = entries.entry(id).or_default();
            if let Some(html) = html {
                entry.html = html;
            }
            if let Some(roots) = roots {
                entry.roots = roots;
            }
            reply(Value::Null)
        }
        "forget" => {
            let IdParams { id } = params(p)?;
            core.inner.webviews.entries.lock().remove(&id);
            reply(Value::Null)
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

impl Core {
    /// Answers a webview iframe. `path` is the URL path below the webview root, still percent-encoded.
    /// `<id>/` is the webview's HTML and `<id>/<absolute path>` a file under one of its roots. Reads the file
    /// synchronously, so async callers run it on a blocking thread.
    #[must_use]
    pub fn webview_response(&self, path: &str) -> WebviewResponse {
        let path = path.trim_start_matches('/');
        let (id, rest) = path.split_once('/').unwrap_or((path, ""));
        let entries = self.inner.webviews.entries.lock();
        let Some(entry) = entries.get(id) else {
            return WebviewResponse::error(404);
        };
        if rest.is_empty() {
            return WebviewResponse { status: 200, mime: "text/html; charset=utf-8", body: entry.html.clone().into_bytes() };
        }
        let roots = entry.roots.clone();
        drop(entries);
        file_response(&roots, rest)
    }
}

/// A file under one of `roots`. The canonical path is checked, so `..` and symlinks cannot leave the roots.
fn file_response(roots: &[PathBuf], encoded: &str) -> WebviewResponse {
    let Some(file) = file_path(encoded).and_then(|p| std::fs::canonicalize(p).ok()) else {
        return WebviewResponse::error(404);
    };
    if !roots.iter().any(|root| file.starts_with(root)) {
        return WebviewResponse::error(403);
    }
    match std::fs::read(&file) {
        Ok(body) => WebviewResponse { status: 200, mime: mime_type(&file), body },
        Err(_) => WebviewResponse::error(404),
    }
}

/// The file an encoded URL path names. Windows paths arrive as `C:/dir/file` or `c%3A/dir/file`.
fn file_path(encoded: &str) -> Option<PathBuf> {
    let decoded = percent_decode(encoded)?;
    if cfg!(windows) && decoded.as_bytes().get(1) == Some(&b':') {
        return Some(PathBuf::from(decoded));
    }
    Some(PathBuf::from(format!("/{decoded}")))
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime_type(path: &Path) -> &'static str {
    let extension = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The URL form of `path`, like the window builds it. Windows canonical paths drop their `\\?\` prefix and use `/`.
    fn encoded(path: &Path) -> String {
        let text = path.to_string_lossy();
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text).replace('\\', "/");
        text.trim_start_matches('/').replace(' ', "%20")
    }

    #[test]
    fn decodes_paths() {
        assert_eq!(file_path("Users/me/my%20ext/a.css"), Some(PathBuf::from("/Users/me/my ext/a.css")));
        assert_eq!(percent_decode("bad%2"), None);
    }

    #[test]
    fn serves_only_files_under_roots() {
        let dir = tempfile::tempdir().expect("temp dir");
        let base = std::fs::canonicalize(dir.path()).expect("canonical");
        let root = base.join("my ext");
        std::fs::create_dir_all(&root).expect("root");
        std::fs::write(root.join("style.css"), "body{}").expect("file");
        std::fs::write(base.join("secret.txt"), "no").expect("file");
        let roots = [root.clone()];
        let css = file_response(&roots, &encoded(&root.join("style.css")));
        assert_eq!((css.status, css.mime, css.body.as_slice()), (200, "text/css; charset=utf-8", b"body{}".as_slice()));
        assert_eq!(file_response(&roots, &encoded(&root.join("../secret.txt"))).status, 403);
        assert_eq!(file_response(&roots, &format!("{}/..%2Fsecret.txt", encoded(&root))).status, 403);
        assert_eq!(file_response(&roots, &encoded(&root.join("missing.css"))).status, 404);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("secret.txt"), root.join("link.txt")).expect("symlink");
            assert_eq!(file_response(&roots, &encoded(&root.join("link.txt"))).status, 403);
        }
    }
}
