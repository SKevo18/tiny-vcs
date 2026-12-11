//! Backend services for the Tiny VSC editor.
//!
//! The frontend talks to [`Core`] through a single JSON-RPC style entry point, [`Core::call`],
//! with methods namespaced as `<service>.<method>` (for example `fs.readDir` or `git.status`).
//! Long-running services (file watching, search, terminals, language servers) push data back
//! through an [`EventSink`]. The same core powers the Tauri desktop app and the browser bridge
//! used for development.

use std::sync::{Arc, LazyLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

pub mod dap;
pub mod env;
pub mod extensions;
pub mod exthost;
mod framed;
pub mod fs;
pub mod git;
pub mod github;
pub mod history;
pub mod index;
pub mod lsp;
pub mod paths;
pub mod proc;
pub mod pty;
pub mod rpc;
pub mod search;
mod shell_integration;
pub mod store;
pub mod watch;
pub mod webview;

pub use paths::AppPaths;
pub use rpc::{RpcError, RpcResult};

/// Receives events the core pushes to the frontend.
pub trait EventSink: Send + Sync + 'static {
    /// Delivers `payload` on `topic` to every connected frontend.
    fn emit(&self, topic: &str, payload: Value);
}

/// The backend. It owns every long-lived service and dispatches RPC calls to them.
#[derive(Clone)]
pub struct Core {
    pub(crate) inner: Arc<Inner>,
}

pub(crate) struct Inner {
    pub(crate) sink: Arc<dyn EventSink>,
    pub(crate) paths: AppPaths,
    pub(crate) watchers: watch::Watchers,
    pub(crate) indexes: index::Indexes,
    pub(crate) searches: search::Searches,
    pub(crate) ptys: pty::Ptys,
    pub(crate) servers: framed::Channels,
    pub(crate) store: store::Store,
    pub(crate) debuggers: framed::Channels,
    pub(crate) ext_hosts: framed::Channels,
    pub(crate) github: github::GitHub,
    pub(crate) webviews: webview::Webviews,
}

/// Static facts about the running app, returned by `app.info`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    platform: &'static str,
    arch: &'static str,
    home: Option<String>,
    config_dir: String,
    data_dir: String,
    path_separator: char,
    /// Identifies this run of the core. Backups of untitled files from earlier runs belong to no open window.
    run_id: &'static str,
}

static RUN_ID: LazyLock<String> = LazyLock::new(|| {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_nanos());
    format!("{}-{nanos}", std::process::id())
});

impl Core {
    /// Creates the core and starts resolving the login shell environment.
    #[must_use]
    pub fn new(sink: Arc<dyn EventSink>, paths: AppPaths) -> Self {
        env::init_in_background();
        let store = store::Store::load(&paths);
        Self {
            inner: Arc::new(Inner {
                sink,
                watchers: watch::Watchers::default(),
                indexes: index::Indexes::default(),
                searches: search::Searches::default(),
                ptys: pty::Ptys::default(),
                servers: framed::Channels::new("language server"),
                debuggers: framed::Channels::new("debug adapter"),
                ext_hosts: framed::Channels::new("extension host"),
                github: github::GitHub::default(),
                webviews: webview::Webviews::default(),
                store,
                paths,
            }),
        }
    }

    /// Emits an event to the frontend. Serialization failures are logged and dropped.
    pub fn emit<T: Serialize + ?Sized>(&self, topic: &str, payload: &T) {
        match serde_json::to_value(payload) {
            Ok(value) => self.inner.sink.emit(topic, value),
            Err(err) => {
                // Events are fire-and-forget, so a payload that cannot serialize only gets logged.
                tracing::error!("cannot serialize {topic} event: {err}");
            }
        }
    }

    /// A value of the UI state the frontend persists, like the recent folders it keeps under `recentWorkspaces`.
    #[must_use]
    pub fn state(&self, key: &str) -> Option<Value> {
        self.inner.store.get(key)
    }

    /// Dispatches one RPC call.
    ///
    /// # Errors
    ///
    /// Returns `unknownMethod` for unknown methods, `invalidParams` for malformed parameters, or
    /// the service's own error.
    pub async fn call(&self, method: &str, params: Value) -> RpcResult {
        let Some((namespace, name)) = method.split_once('.') else {
            return Err(RpcError::unknown_method(method));
        };
        match namespace {
            "app" => self.app(name),
            "fs" => fs::dispatch(self, name, params).await,
            "workspace" => watch::dispatch(self, name, params).await,
            "index" => index::dispatch(self, name, params).await,
            "search" => search::dispatch(self, name, params).await,
            "git" => git::dispatch(self, name, params).await,
            "github" => github::dispatch(self, name, params).await,
            "dap" => dap::dispatch(self, name, params).await,
            "lsp" => lsp::dispatch(self, name, params).await,
            "pty" => pty::dispatch(self, name, params).await,
            "proc" => proc::dispatch(self, name, params).await,
            "store" => store::dispatch(self, name, params).await,
            "history" => history::dispatch(self, name, params).await,
            "extensions" => extensions::dispatch(self, name, params).await,
            "exthost" => exthost::dispatch(self, name, params).await,
            "webview" => webview::dispatch(self, name, params).await,
            _ => Err(RpcError::unknown_method(method)),
        }
    }

    fn app(&self, name: &str) -> RpcResult {
        match name {
            "info" => rpc::reply(AppInfo {
                version: env!("CARGO_PKG_VERSION"),
                platform: if cfg!(target_os = "macos") {
                    "macos"
                } else if cfg!(windows) {
                    "windows"
                } else {
                    "linux"
                },
                arch: std::env::consts::ARCH,
                home: dirs::home_dir().map(|p| p.to_string_lossy().into_owned()),
                config_dir: self.inner.paths.config_dir.to_string_lossy().into_owned(),
                data_dir: self.inner.paths.data_dir.to_string_lossy().into_owned(),
                path_separator: std::path::MAIN_SEPARATOR,
                run_id: RUN_ID.as_str(),
            }),
            _ => Err(RpcError::unknown_method(name)),
        }
    }

    /// Stops terminals and language servers. Call before the process exits.
    pub fn shutdown(&self) {
        self.inner.ptys.kill_all();
        self.inner.debuggers.stop_all();
        self.inner.servers.stop_all();
        self.inner.ext_hosts.stop_all();
        self.inner.store.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<Core>();
    }
}
