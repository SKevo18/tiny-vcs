//! Request/response plumbing shared by every service module.

use std::fmt;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Error returned to the frontend when an RPC call fails.
#[derive(Debug, Clone, Serialize)]
pub struct RpcError {
    /// Stable, machine readable error code (`notFound`, `exists`, `invalidParams`, ...).
    pub code: &'static str,
    /// Human readable description.
    pub message: String,
}

impl RpcError {
    /// Creates an error with an explicit code.
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    /// The method name does not exist in the namespace.
    #[must_use]
    pub fn unknown_method(method: &str) -> Self {
        Self::new("unknownMethod", format!("unknown method {method}"))
    }

    /// The parameters could not be deserialized.
    pub fn invalid_params(err: impl fmt::Display) -> Self {
        Self::new("invalidParams", err.to_string())
    }

    /// A generic failure with a message.
    pub fn failed(message: impl Into<String>) -> Self {
        Self::new("failed", message)
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for RpcError {}

impl From<std::io::Error> for RpcError {
    fn from(err: std::io::Error) -> Self {
        use std::io::ErrorKind;
        let code = match err.kind() {
            ErrorKind::NotFound => "notFound",
            ErrorKind::PermissionDenied => "permissionDenied",
            ErrorKind::AlreadyExists => "exists",
            ErrorKind::InvalidData => "invalidData",
            ErrorKind::TimedOut => "timeout",
            _ => "io",
        };
        Self::new(code, err.to_string())
    }
}

impl From<anyhow::Error> for RpcError {
    fn from(err: anyhow::Error) -> Self {
        if let Some(rpc) = err.downcast_ref::<RpcError>() {
            return rpc.clone();
        }
        if let Some(io) = err.downcast_ref::<std::io::Error>() {
            let mapped = Self::from(std::io::Error::new(io.kind(), format!("{err:#}")));
            return mapped;
        }
        Self::new("failed", format!("{err:#}"))
    }
}

impl From<serde_json::Error> for RpcError {
    fn from(err: serde_json::Error) -> Self {
        Self::new("json", err.to_string())
    }
}

/// Result of a dispatched RPC call.
pub type RpcResult = Result<Value, RpcError>;

/// Deserializes call parameters.
///
/// # Errors
///
/// Returns `invalidParams` when `value` does not match `T`.
pub fn params<T: DeserializeOwned>(value: Value) -> Result<T, RpcError> {
    serde_json::from_value(value).map_err(RpcError::invalid_params)
}

/// Serializes a successful reply.
///
/// # Errors
///
/// Returns a `json` error when `value` cannot be serialized.
pub fn reply<T: Serialize>(value: T) -> RpcResult {
    Ok(serde_json::to_value(value)?)
}

/// Runs blocking work on the blocking thread pool.
///
/// # Errors
///
/// Propagates the closure's error, or a `join` error when the task panicked.
pub async fn blocking<T, F>(f: F) -> Result<T, RpcError>
where
    F: FnOnce() -> Result<T, RpcError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|e| RpcError::new("join", e.to_string()))?
}
