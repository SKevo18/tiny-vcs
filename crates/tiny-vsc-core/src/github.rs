//! Authenticated GitHub REST access.
//!
//! The token comes from the `github.token` setting, the `GH_TOKEN`/`GITHUB_TOKEN` environment
//! variables, or the GitHub CLI (`gh auth token`), in that order. The frontend sends REST calls
//! through `github.api`. Only `github.token` hands the token out, for the `github`
//! authentication provider that VS Code extensions sign in with. It is never written to disk.

use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::Core;
use crate::rpc::{RpcError, RpcResult, params, reply};

const API: &str = "https://api.github.com";

/// Cached token and HTTP client.
#[derive(Default)]
pub(crate) struct GitHub {
    token: Mutex<Option<(String, &'static str)>>,
    client: Mutex<Option<reqwest::Client>>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AuthParams {
    token: Option<String>,
    refresh: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiParams {
    #[serde(default = "get")]
    method: String,
    path: String,
    #[serde(default)]
    body: Option<Value>,
    #[serde(default)]
    accept: Option<String>,
}

fn get() -> String {
    "GET".to_owned()
}

/// Response of `github.api`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiResponse {
    status: u16,
    link: Option<String>,
    body: Value,
}

pub(crate) async fn dispatch(core: &Core, name: &str, p: Value) -> RpcResult {
    let github = &core.inner.github;
    match name {
        "auth" => {
            let AuthParams { token, refresh } = if p.is_null() { AuthParams::default() } else { params(p)? };
            if refresh || token.is_some() {
                *github.token.lock() = None;
            }
            let Some((token, source)) = github.resolve_token(token).await else {
                return reply(json!({ "authenticated": false }));
            };
            let user = github.request("GET", "/user", None, None, &token).await?;
            if user.status != 200 {
                *github.token.lock() = None;
                return reply(json!({ "authenticated": false, "source": source, "error": user.body }));
            }
            reply(json!({
                "authenticated": true,
                "source": source,
                "login": user.body["login"],
                "name": user.body["name"],
                "avatarUrl": user.body["avatar_url"],
            }))
        }
        "api" => {
            let ApiParams { method, path, body, accept } = params(p)?;
            let Some((token, _)) = github.resolve_token(None).await else {
                return Err(RpcError::new("unauthenticated", "sign in with `gh auth login` or set github.token"));
            };
            reply(github.request(&method, &path, body, accept.as_deref(), &token).await?)
        }
        "token" => {
            let AuthParams { token, refresh } = if p.is_null() { AuthParams::default() } else { params(p)? };
            if refresh {
                *github.token.lock() = None;
            }
            match github.resolve_token(token).await {
                Some((token, source)) => reply(json!({ "token": token, "source": source })),
                None => reply(Value::Null),
            }
        }
        "logout" => {
            *github.token.lock() = None;
            reply(())
        }
        _ => Err(RpcError::unknown_method(name)),
    }
}

impl GitHub {
    async fn resolve_token(&self, explicit: Option<String>) -> Option<(String, &'static str)> {
        if let Some(token) = explicit.filter(|t| !t.trim().is_empty()) {
            let resolved = (token.trim().to_owned(), "settings");
            *self.token.lock() = Some(resolved.clone());
            return Some(resolved);
        }
        if let Some(cached) = self.token.lock().clone() {
            return Some(cached);
        }
        let env = crate::env::shell_env();
        let resolved = if let Some(token) = env.get("GH_TOKEN").or_else(|| env.get("GITHUB_TOKEN")).filter(|t| !t.is_empty()) {
            Some((token.clone(), "environment"))
        } else {
            gh_cli_token().await.map(|t| (t, "gh"))
        };
        resolved.clone_into(&mut self.token.lock());
        resolved
    }

    fn client(&self) -> Result<reqwest::Client, RpcError> {
        let mut slot = self.client.lock();
        if let Some(client) = slot.as_ref() {
            return Ok(client.clone());
        }
        let client = reqwest::Client::builder()
            .user_agent(concat!("tiny-vsc/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| RpcError::new("network", e.to_string()))?;
        *slot = Some(client.clone());
        Ok(client)
    }

    async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        accept: Option<&str>,
        token: &str,
    ) -> Result<ApiResponse, RpcError> {
        let url = if path.starts_with(API) {
            path.to_owned()
        } else if path.starts_with('/') {
            format!("{API}{path}")
        } else {
            return Err(RpcError::invalid_params("path must start with / or https://api.github.com"));
        };
        let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(RpcError::invalid_params)?;
        let mut request = self
            .client()?
            .request(method, url)
            .bearer_auth(token)
            .header("Accept", accept.unwrap_or("application/vnd.github+json"))
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|e| RpcError::new("network", e.to_string()))?;
        let status = response.status().as_u16();
        let link = response.headers().get("link").and_then(|v| v.to_str().ok()).map(str::to_owned);
        let is_json = response.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|ct| ct.contains("json"));
        let text = response.text().await.map_err(|e| RpcError::new("network", e.to_string()))?;
        let body =
            if is_json && !text.is_empty() { serde_json::from_str(&text).unwrap_or(Value::String(text)) } else { Value::String(text) };
        Ok(ApiResponse { status, link, body })
    }
}

async fn gh_cli_token() -> Option<String> {
    crate::env::which("gh")?;
    let output = crate::env::command("gh").args(["auth", "token"]).output().await.ok()?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && !token.is_empty()).then_some(token)
}
