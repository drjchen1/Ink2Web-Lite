use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};

use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use tokio::net::TcpListener;

const MAX_REQUEST_BODY: usize = 128 * 1024 * 1024;

const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "https://tauri.localhost",
    "http://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
];

#[derive(Clone)]
pub struct ProxyHandle {
    pub port: u16,
    pub ollama_host: String,
    pub genai_url: String,
    pub genai_api_key: Arc<RwLock<String>>,
    pub config_path: Option<PathBuf>,
}

#[derive(Clone)]
struct ProxyState {
    ollama_host: String,
    genai_url: String,
    genai_api_key: Arc<RwLock<String>>,
    client: reqwest::Client,
}

/// Writes, updates, or removes a single `KEY=VALUE` entry in a `.env.local` file.
pub fn upsert_dotenv_var(path: &Path, key: &str, value: &str) -> Result<(), String> {
    if value.contains('\n') || value.contains('\r') {
        return Err("API key must be a single line.".to_string());
    }
    let trimmed = value.trim();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create config folder: {e}"))?;
        }
    }

    let existing = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Could not read config file: {e}")),
    };

    let mut out: Vec<String> = Vec::new();
    let mut replaced = false;

    for raw in existing.lines() {
        let line = raw.trim();
        let matches_key = if !line.is_empty() && !line.starts_with('#') {
            line.split_once('=')
                .map(|(k, _)| k.trim() == key)
                .unwrap_or(false)
        } else {
            false
        };

        if matches_key {
            if !trimmed.is_empty() && !replaced {
                out.push(format!("{key}={trimmed}"));
                replaced = true;
            }
        } else {
            out.push(raw.to_string());
        }
    }

    if !trimmed.is_empty() && !replaced {
        out.push(format!("{key}={trimmed}"));
    }

    let content = if out.is_empty() {
        String::new()
    } else {
        format!("{}\n", out.join("\n"))
    };

    std::fs::write(path, content.as_bytes())
        .map_err(|e| format!("Could not save config file: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o600);
        let _ = std::fs::set_permissions(path, perms);
    }

    Ok(())
}

fn read_dotenv_file(path: &Path, out: &mut HashMap<String, String>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        let val = v.trim();
        let unquoted = if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
            || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
        {
            &val[1..val.len() - 1]
        } else {
            val
        };
        out.insert(key.to_string(), unquoted.to_string());
    }
}

fn load_env_fallbacks(config_dir: Option<&Path>) -> HashMap<String, String> {
    let mut vars = HashMap::new();
    // Lowest precedence first, highest precedence last.
    read_dotenv_file(Path::new("../.env.local"), &mut vars);
    read_dotenv_file(Path::new(".env.local"), &mut vars);
    if let Some(dir) = config_dir {
        read_dotenv_file(&dir.join(".env.local"), &mut vars);
    }
    vars
}

fn env_or_fallback(name: &str, fallbacks: &HashMap<String, String>, default: &str) -> String {
    if let Ok(v) = std::env::var(name) {
        if !v.trim().is_empty() {
            return v.trim().to_string();
        }
    }
    if let Some(v) = fallbacks.get(name) {
        if !v.trim().is_empty() {
            return v.trim().to_string();
        }
    }
    default.to_string()
}

fn allowed_origin(headers: &HeaderMap) -> Result<Option<String>, StatusCode> {
    let Some(val) = headers.get("origin") else {
        return Ok(None);
    };
    let Ok(s) = val.to_str() else {
        return Err(StatusCode::FORBIDDEN);
    };
    if ALLOWED_ORIGINS.contains(&s) {
        Ok(Some(s.to_string()))
    } else {
        Err(StatusCode::FORBIDDEN)
    }
}

fn attach_cors(headers: &mut HeaderMap, origin: Option<&str>) {
    if let Some(orig) = origin {
        if let Ok(val) = HeaderValue::from_str(orig) {
            headers.insert("access-control-allow-origin", val);
            headers.insert("vary", HeaderValue::from_static("Origin"));
        }
    }
    headers.insert(
        "access-control-expose-headers",
        HeaderValue::from_static("Retry-After"),
    );
}

fn json_error(status: StatusCode, message: &str, origin: Option<&str>) -> Response {
    let body = serde_json::json!({ "error": message }).to_string();
    let mut res = (status, body).into_response();
    res.headers_mut().insert(
        "content-type",
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    attach_cors(res.headers_mut(), origin);
    res
}

fn strip_prefix_path<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    if path == prefix {
        Some("/")
    } else if let Some(rest) = path.strip_prefix(prefix) {
        if rest.starts_with('/') {
            Some(rest)
        } else {
            None
        }
    } else {
        None
    }
}

async fn proxy_handler(State(state): State<ProxyState>, req: Request) -> Response {
    let origin = match allowed_origin(req.headers()) {
        Ok(o) => o,
        Err(status) => return (status, "Forbidden origin").into_response(),
    };

    if req.method() == Method::OPTIONS {
        let mut res = StatusCode::NO_CONTENT.into_response();
        attach_cors(res.headers_mut(), origin.as_deref());
        res.headers_mut().insert(
            "access-control-allow-methods",
            HeaderValue::from_static("GET, POST, PUT, DELETE, PATCH, OPTIONS"),
        );
        res.headers_mut().insert(
            "access-control-allow-headers",
            HeaderValue::from_static("Content-Type, Authorization"),
        );
        res.headers_mut().insert(
            "access-control-max-age",
            HeaderValue::from_static("600"),
        );
        return res;
    }

    let path = req.uri().path();
    let query = req
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();

    enum Target {
        Ollama,
        GenAi,
    }

    let (target, stripped_path) = if let Some(rest) = strip_prefix_path(path, "/ollama") {
        (Target::Ollama, rest)
    } else if let Some(rest) = strip_prefix_path(path, "/genai") {
        (Target::GenAi, rest)
    } else {
        return json_error(StatusCode::NOT_FOUND, "Unknown proxy route.", origin.as_deref());
    };

    let base = match target {
        Target::Ollama => &state.ollama_host,
        Target::GenAi => &state.genai_url,
    };
    let target_url = format!("{base}{stripped_path}{query}");

    let method = match reqwest::Method::from_bytes(req.method().as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            return json_error(
                StatusCode::METHOD_NOT_ALLOWED,
                "Unsupported HTTP method.",
                origin.as_deref(),
            )
        }
    };

    let incoming_ct = req
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let incoming_auth = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let body_bytes = match to_bytes(req.into_body(), MAX_REQUEST_BODY).await {
        Ok(b) => b,
        Err(e) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                &format!("Failed to read request body: {e}"),
                origin.as_deref(),
            )
        }
    };

    let mut builder = state.client.request(method, &target_url);
    if let Some(ct) = incoming_ct {
        builder = builder.header("content-type", ct);
    }

    match target {
        Target::Ollama => {
            if let Some(auth) = incoming_auth {
                builder = builder.header("authorization", auth);
            }
        }
        Target::GenAi => {
            if let Some(auth) = incoming_auth {
                builder = builder.header("authorization", auth);
            } else {
                let key = state
                    .genai_api_key
                    .read()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                if !key.is_empty() {
                    builder = builder.header("authorization", format!("Bearer {key}"));
                }
            }
        }
    }

    if !body_bytes.is_empty() {
        builder = builder.body(body_bytes.to_vec());
    }

    let upstream = match builder.send().await {
        Ok(res) => res,
        Err(e) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                &format!("Proxy failed reaching {target_url}: {e}"),
                origin.as_deref(),
            )
        }
    };

    let status = StatusCode::from_u16(upstream.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let mut out_headers = HeaderMap::new();
    for name in ["content-type", "retry-after"] {
        if let Some(val) = upstream.headers().get(name).and_then(|v| v.to_str().ok()) {
            if let Ok(hv) = HeaderValue::from_str(val) {
                out_headers.insert(name, hv);
            }
        }
    }
    attach_cors(&mut out_headers, origin.as_deref());

    let stream = upstream.bytes_stream();
    let body = Body::from_stream(stream);
    (status, out_headers, body).into_response()
}

pub async fn start(config_dir: Option<PathBuf>) -> Result<ProxyHandle, String> {
    let config_path = config_dir.as_ref().map(|d| d.join(".env.local"));
    let fallbacks = load_env_fallbacks(config_dir.as_deref());
    let ollama_host = env_or_fallback("OLLAMA_HOST", &fallbacks, "http://127.0.0.1:11434")
        .trim_end_matches('/')
        .to_string();
    let genai_url = env_or_fallback("GENAI_URL", &fallbacks, "https://genai.rcac.purdue.edu")
        .trim_end_matches('/')
        .to_string();
    let genai_api_key = Arc::new(RwLock::new(env_or_fallback("GENAI_API_KEY", &fallbacks, "")));

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to build HTTP proxy client: {e}"))?;

    let state = ProxyState {
        ollama_host: ollama_host.clone(),
        genai_url: genai_url.clone(),
        genai_api_key: Arc::clone(&genai_api_key),
        client,
    };

    let app = Router::new().fallback(proxy_handler).with_state(state);
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind local proxy port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect local proxy address: {e}"))?
        .port();

    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(ProxyHandle {
        port,
        ollama_host,
        genai_url,
        genai_api_key,
        config_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_env_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir()
            .join(format!("ink2web_proxy_test_{name}_{nanos}"))
            .join(".env.local")
    }

    #[test]
    fn upsert_creates_updates_and_removes_preserving_other_lines() {
        let path = temp_env_path("crud");
        let dir = path.parent().unwrap().to_path_buf();

        // Create directory and file with a comment + OLLAMA_HOST
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&path, "# Local settings\nOLLAMA_HOST=http://127.0.0.1:11434\n").unwrap();

        // Insert new key
        upsert_dotenv_var(&path, "GENAI_API_KEY", " sk-first ").unwrap();
        let after_insert = std::fs::read_to_string(&path).unwrap();
        assert!(after_insert.contains("# Local settings\n"));
        assert!(after_insert.contains("OLLAMA_HOST=http://127.0.0.1:11434\n"));
        assert!(after_insert.contains("GENAI_API_KEY=sk-first\n"));

        // Update existing key
        upsert_dotenv_var(&path, "GENAI_API_KEY", "sk-second").unwrap();
        let after_update = std::fs::read_to_string(&path).unwrap();
        assert!(!after_update.contains("sk-first"));
        assert!(after_update.contains("GENAI_API_KEY=sk-second\n"));
        assert!(after_update.contains("OLLAMA_HOST=http://127.0.0.1:11434\n"));

        // Remove when empty
        upsert_dotenv_var(&path, "GENAI_API_KEY", "   ").unwrap();
        let after_remove = std::fs::read_to_string(&path).unwrap();
        assert!(!after_remove.contains("GENAI_API_KEY"));
        assert!(after_remove.contains("# Local settings\n"));
        assert!(after_remove.contains("OLLAMA_HOST=http://127.0.0.1:11434\n"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_creates_missing_parent_dir_and_rejects_newlines() {
        let path = temp_env_path("mkdir");
        let dir = path.parent().unwrap().to_path_buf();

        assert!(upsert_dotenv_var(&path, "GENAI_API_KEY", "sk-bad\nline").is_err());
        assert!(upsert_dotenv_var(&path, "GENAI_API_KEY", "sk-bad\rline").is_err());
        assert!(!path.exists());

        upsert_dotenv_var(&path, "GENAI_API_KEY", "sk-created").unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "GENAI_API_KEY=sk-created\n"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
