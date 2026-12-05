//! Serves the Tiny VSC core to a regular browser for development and UI testing.
//!
//! The browser opens one WebSocket at `/socket`. It sends calls as `{id, method, params}` and gets
//! `{id, ok}` or `{id, err}` back in whatever order they finish, mixed with core events as
//! `{topic, payload}`. One socket carries every call, so slow calls never hold up others behind the
//! browser's limit of six connections per host. The socket needs the token printed at startup and
//! the dev server's origin, so other web pages cannot drive the core.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::Arc;

use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use tiny_vsc_core::{AppPaths, Core, EventSink};
use tokio::sync::{broadcast, mpsc};

struct BroadcastSink(broadcast::Sender<String>);

impl EventSink for BroadcastSink {
    fn emit(&self, topic: &str, payload: Value) {
        // A send error only means no browser is connected right now.
        self.0.send(json!({ "topic": topic, "payload": payload }).to_string()).ok();
    }
}

#[derive(Clone)]
struct AppState {
    core: Core,
    events: broadcast::Sender<String>,
    token: Arc<str>,
    origin: Arc<str>,
}

#[derive(Deserialize)]
struct SocketCall {
    id: u64,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
struct TokenQuery {
    token: String,
}

fn random_token() -> String {
    // RandomState is seeded from the OS random source, which is enough for a local dev token.
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let part = || {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u128(nanos);
        hasher.finish()
    };
    format!("{:016x}{:016x}", part(), part())
}

async fn open_socket(State(state): State<AppState>, headers: HeaderMap, Query(query): Query<TokenQuery>, ws: WebSocketUpgrade) -> Response {
    let from_dev_server = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) == Some(&*state.origin);
    if query.token != *state.token || !from_dev_server {
        return (StatusCode::UNAUTHORIZED, "missing or wrong token, or a foreign origin").into_response();
    }
    ws.on_upgrade(move |socket| serve(socket, state))
}

/// Serves webview HTML and files at `/webview/<token>/<id>/...`. The path stays encoded, so the core decodes
/// it once and checks it against the webview's roots.
async fn webview(State(state): State<AppState>, uri: Uri) -> Response {
    let rest = uri.path().strip_prefix("/webview/").unwrap_or_default();
    let Some((token, path)) = rest.split_once('/') else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if token != &*state.token {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let core = state.core.clone();
    let path = path.to_owned();
    let Ok(response) = tokio::task::spawn_blocking(move || core.webview_response(&path)).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let status = StatusCode::from_u16(response.status).unwrap_or(StatusCode::NOT_FOUND);
    let headers = [(header::CONTENT_TYPE, response.mime), (header::CACHE_CONTROL, "no-cache"), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")];
    (status, headers, response.body).into_response()
}

/// Runs calls as they arrive and sends their replies and every core event until the browser leaves.
async fn serve(mut socket: WebSocket, state: AppState) {
    let mut events = state.events.subscribe();
    let (reply_tx, mut replies) = mpsc::unbounded_channel::<String>();
    loop {
        let outgoing = tokio::select! {
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    spawn_call(&state.core, text.as_str(), reply_tx.clone());
                    continue;
                }
                Some(Ok(_)) => continue,
                Some(Err(_)) | None => break,
            },
            Some(reply) = replies.recv() => reply,
            event = events.recv() => match event {
                Ok(message) => message,
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!("browser fell behind, {skipped} events dropped");
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
        };
        if socket.send(Message::Text(outgoing.into())).await.is_err() {
            break;
        }
    }
}

fn spawn_call(core: &Core, text: &str, replies: mpsc::UnboundedSender<String>) {
    let call: SocketCall = match serde_json::from_str(text) {
        Ok(call) => call,
        Err(err) => {
            tracing::warn!("ignoring a malformed call: {err}");
            return;
        }
    };
    let core = core.clone();
    tokio::spawn(async move {
        let reply = match core.call(&call.method, call.params).await {
            Ok(result) => json!({ "id": call.id, "ok": result }),
            Err(err) => json!({ "id": call.id, "err": err }),
        };
        // Sending fails only once the socket closed, when nobody waits for the reply anymore.
        replies.send(reply.to_string()).ok();
    });
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();
    let addr = std::env::var("TINY_VSC_WEB_ADDR").unwrap_or_else(|_| "127.0.0.1:7071".to_owned());
    let origin = std::env::var("TINY_VSC_WEB_ORIGIN").unwrap_or_else(|_| "http://localhost:1420".to_owned());
    let token: Arc<str> = std::env::var("TINY_VSC_WEB_TOKEN").unwrap_or_else(|_| random_token()).into();
    let (events, _) = broadcast::channel(8192);
    let core = Core::new(Arc::new(BroadcastSink(events.clone())), AppPaths::standard());
    let app = Router::new().route("/socket", get(open_socket)).route("/webview/{*rest}", get(webview)).with_state(AppState {
        core: core.clone(),
        events,
        token: token.clone(),
        origin: origin.clone().into(),
    });
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    println!("Tiny VSC web bridge on http://{addr}");
    println!("Open {origin}/?bridge=http://{addr}&token={token}");
    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await?;
    core.shutdown();
    Ok(())
}

async fn shutdown_signal() {
    if let Err(err) = tokio::signal::ctrl_c().await {
        // Without a Ctrl-C handler the server runs until it is killed, which is still usable.
        tracing::warn!("cannot listen for Ctrl-C: {err}");
        std::future::pending::<()>().await;
    }
}
