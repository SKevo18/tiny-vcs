//! `Content-Length` framed JSON channels, shared by language servers (LSP), debug adapters (DAP)
//! and the Node extension host.
//!
//! The protocols frame messages with the same headers. The core moves raw JSON strings and the
//! frontend parses them, so every message is parsed once.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::Child;
use tokio::sync::{mpsc, oneshot};

use crate::rpc::{RpcError, RpcResult, params, reply};
use crate::{Core, Inner};

#[derive(Deserialize)]
struct SendParams {
    id: u32,
    json: String,
}

#[derive(Deserialize)]
struct IdParams {
    id: u32,
}

struct Channel {
    outgoing: mpsc::UnboundedSender<String>,
    kill: Option<oneshot::Sender<()>>,
    /// Window session that started the peer. A reloaded window stops the peers of its previous load.
    session: Option<String>,
}

impl Channel {
    fn stop(mut self) {
        if let Some(kill) = self.kill.take() {
            // The peer may have exited already, in which case there is nothing to stop.
            kill.send(()).ok();
        }
    }
}

/// The two ends a transport task needs, the messages to write and the signal that stops the peer.
pub(crate) struct Opened {
    pub(crate) queue: mpsc::UnboundedReceiver<String>,
    pub(crate) killed: oneshot::Receiver<()>,
}

/// Running peers by id.
pub(crate) struct Channels {
    map: Mutex<HashMap<u32, Channel>>,
    next: AtomicU32,
    /// Names a peer in errors, like "language server".
    what: &'static str,
}

impl Channels {
    pub(crate) fn new(what: &'static str) -> Self {
        Self { map: Mutex::new(HashMap::new()), next: AtomicU32::new(0), what }
    }

    /// Hands out the id for a peer that is about to start.
    pub(crate) fn reserve(&self) -> u32 {
        self.next.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Registers a started peer under `id`.
    pub(crate) fn open(&self, id: u32, session: Option<String>) -> Opened {
        let (outgoing, queue) = mpsc::unbounded_channel();
        let (kill, killed) = oneshot::channel();
        self.map.lock().insert(id, Channel { outgoing, kill: Some(kill), session });
        Opened { queue, killed }
    }

    /// Handles the `send` and `stop` methods both protocols share.
    pub(crate) fn dispatch(&self, name: &str, p: Value) -> RpcResult {
        match name {
            "send" => {
                let SendParams { id, json } = params(p)?;
                self.send(id, json)?;
                reply(())
            }
            "stop" => {
                let IdParams { id } = params(p)?;
                self.stop(id);
                reply(())
            }
            _ => Err(RpcError::unknown_method(name)),
        }
    }

    pub(crate) fn send(&self, id: u32, json: String) -> Result<(), RpcError> {
        let map = self.map.lock();
        let channel = map.get(&id).ok_or_else(|| RpcError::new("notRunning", format!("{} {id} is not running", self.what)))?;
        channel.outgoing.send(json).map_err(|_| RpcError::new("notRunning", format!("{} stopped", self.what)))
    }

    pub(crate) fn stop(&self, id: u32) {
        if let Some(channel) = self.map.lock().remove(&id) {
            channel.stop();
        }
    }

    /// Forgets a peer that exited on its own.
    pub(crate) fn remove(&self, id: u32) {
        self.map.lock().remove(&id);
    }

    pub(crate) fn stop_all(&self) {
        for (_, channel) in self.map.lock().drain() {
            channel.stop();
        }
    }

    /// Stops every peer a window session started. Returns how many were stopped.
    pub(crate) fn stop_session(&self, session: &str) -> usize {
        let mut map = self.map.lock();
        let ids: Vec<u32> = map.iter().filter(|(_, c)| c.session.as_deref() == Some(session)).map(|(id, _)| *id).collect();
        for id in &ids {
            if let Some(channel) = map.remove(id) {
                channel.stop();
            }
        }
        ids.len()
    }
}

/// Adds the `Content-Length` header. The length counts bytes, not characters.
pub(crate) fn frame(message: &str) -> Vec<u8> {
    let mut out = format!("Content-Length: {}\r\n\r\n", message.len()).into_bytes();
    out.extend_from_slice(message.as_bytes());
    out
}

/// Writes queued messages until the queue closes or the peer stops reading.
pub(crate) async fn write_queue<W: AsyncWrite + Unpin>(mut writer: W, mut queue: mpsc::UnboundedReceiver<String>) {
    while let Some(message) = queue.recv().await {
        if writer.write_all(&frame(&message)).await.is_err() || writer.flush().await.is_err() {
            break;
        }
    }
}

/// Reads one framed message. Returns `None` at end of stream.
pub(crate) async fn read_message<R: AsyncBufRead + Unpin>(reader: &mut R) -> Option<String> {
    let mut length: Option<usize> = None;
    let mut header = String::new();
    loop {
        header.clear();
        if reader.read_line(&mut header).await.ok()? == 0 {
            return None;
        }
        let line = header.trim_end();
        if line.is_empty() {
            if length.is_some() {
                break;
            }
            continue;
        }
        if let Some((key, value)) = line.split_once(':')
            && key.eq_ignore_ascii_case("content-length")
        {
            length = value.trim().parse().ok();
        }
    }
    let mut body = vec![0; length?];
    reader.read_exact(&mut body).await.ok()?;
    Some(String::from_utf8_lossy(&body).into_owned())
}

/// Picks the channel set of one kind of peer out of the core, like `|inner| &inner.servers`.
pub(crate) type ChannelsOf = fn(&Inner) -> &Channels;

/// Connects a spawned child that speaks framed JSON on stdio and returns its channel id. Queued
/// messages go to its stdin. It reports `<topic>.message` for each message on stdout, `<topic>.log`
/// for each line on stderr and `<topic>.exit` when it ends.
pub(crate) fn serve_stdio(
    core: &Core,
    channels: ChannelsOf,
    topic: &'static str,
    mut child: Child,
    session: Option<String>,
) -> Result<u32, RpcError> {
    let peers = channels(&core.inner);
    let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        return Err(RpcError::failed(format!("{} stdio was not captured", peers.what)));
    };
    let id = peers.reserve();
    let Opened { queue, killed } = peers.open(id, session);
    tokio::spawn(write_queue(stdin, queue));

    let reader_core = core.clone();
    tokio::spawn(async move {
        let message_topic = format!("{topic}.message");
        let mut reader = BufReader::new(stdout);
        while let Some(message) = read_message(&mut reader).await {
            reader_core.emit(&message_topic, &json!({ "id": id, "json": message }));
        }
    });

    let log_core = core.clone();
    tokio::spawn(async move {
        let log_topic = format!("{topic}.log");
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            log_core.emit(&log_topic, &json!({ "id": id, "line": line }));
        }
    });

    let exit_core = core.clone();
    tokio::spawn(async move {
        let status = tokio::select! {
            status = child.wait() => status.ok(),
            _ = killed => {
                // kill() fails only when the child already exited, which is the goal anyway.
                child.kill().await.ok();
                None
            }
        };
        channels(&exit_core.inner).remove(id);
        exit_core.emit(&format!("{topic}.exit"), &json!({ "id": id, "code": status.and_then(|s| s.code()) }));
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use tokio::io::BufReader;

    use super::*;

    #[tokio::test]
    async fn frames_round_trip_with_multibyte_text() {
        let first = r#"{"seq":1,"type":"event","event":"output","body":{"output":"héllo wörld ünïcode\n"}}"#;
        let second = "{}";
        let mut data = frame(first);
        data.extend(frame(second));
        let mut reader = BufReader::new(&data[..]);
        assert_eq!(read_message(&mut reader).await.as_deref(), Some(first));
        assert_eq!(read_message(&mut reader).await.as_deref(), Some(second));
        assert_eq!(read_message(&mut reader).await, None);
    }

    #[tokio::test]
    async fn reads_extra_headers_and_split_body() {
        let data = b"Content-Type: application/json\r\ncontent-length: 7\r\n\r\n{\"a\":1}Content-Length: 10\r\n\r\n{\"a\"";
        let mut reader = BufReader::new(&data[..]);
        assert_eq!(read_message(&mut reader).await.as_deref(), Some("{\"a\":1}"));
        assert_eq!(read_message(&mut reader).await, None, "a truncated body is the end of the stream");
    }

    #[test]
    fn frame_counts_bytes() {
        assert_eq!(frame("é"), b"Content-Length: 2\r\n\r\n\xc3\xa9");
    }

    #[test]
    fn stops_only_the_given_session() {
        let channels = Channels::new("test peer");
        let opened: Vec<Opened> = [Some("a"), Some("b"), None]
            .into_iter()
            .map(|session| {
                let id = channels.reserve();
                channels.open(id, session.map(str::to_owned))
            })
            .collect();
        assert_eq!(channels.stop_session("a"), 1);
        let mut remaining: Vec<u32> = channels.map.lock().keys().copied().collect();
        remaining.sort_unstable();
        assert_eq!(remaining, vec![2, 3]);
        let [mut first, mut second, _] = <[Opened; 3]>::try_from(opened).ok().expect("three peers");
        assert!(first.killed.try_recv().is_ok());
        assert!(second.killed.try_recv().is_err());
    }

    #[test]
    fn send_reports_missing_peers() {
        let channels = Channels::new("debug adapter");
        let err = channels.send(7, "{}".to_owned()).expect_err("no peer 7");
        assert!(err.to_string().contains("debug adapter 7 is not running"));
    }
}
