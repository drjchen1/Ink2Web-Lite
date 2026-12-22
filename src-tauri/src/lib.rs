mod proxy;

use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

struct DesktopState {
    proxy: proxy::ProxyHandle,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopConfig {
    has_genai_key: bool,
    genai_url: String,
    ollama_host: String,
    config_path: String,
}

fn is_allowed_external_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed != url
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    const ALLOWED_PREFIXES: &[&str] = &[
        "https://ollama.com",
        "https://genai.rcac.purdue.edu",
    ];
    ALLOWED_PREFIXES.iter().any(|prefix| {
        trimmed == *prefix
            || trimmed
                .strip_prefix(prefix)
                .map(|rest| rest.starts_with('/'))
                .unwrap_or(false)
    })
}

#[tauri::command]
fn get_proxy_url(state: tauri::State<'_, DesktopState>) -> String {
    format!("http://127.0.0.1:{}", state.proxy.port)
}

#[tauri::command]
fn get_desktop_config(state: tauri::State<'_, DesktopState>) -> DesktopConfig {
    let has_genai_key = state
        .proxy
        .genai_api_key
        .read()
        .map(|k| !k.trim().is_empty())
        .unwrap_or(false);
    let config_path = state
        .proxy
        .config_path
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    DesktopConfig {
        has_genai_key,
        genai_url: state.proxy.genai_url.clone(),
        ollama_host: state.proxy.ollama_host.clone(),
        config_path,
    }
}

#[tauri::command]
fn set_genai_api_key(
    state: tauri::State<'_, DesktopState>,
    api_key: String,
) -> Result<bool, String> {
    let trimmed = api_key.trim().to_string();
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("API key must be a single line.".to_string());
    }
    if let Some(path) = state.proxy.config_path.as_deref() {
        proxy::upsert_dotenv_var(path, "GENAI_API_KEY", &trimmed)?;
    }
    let mut guard = state
        .proxy
        .genai_api_key
        .write()
        .map_err(|_| "Could not update API key in memory.".to_string())?;
    *guard = trimmed.clone();
    Ok(!trimmed.is_empty())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_external_url(&url) {
        return Err("Unsupported external URL.".to_string());
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", &url]);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open browser: {e}"))
}

#[tauri::command]
async fn save_text_file(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<bool, String> {
    let picked = app
        .dialog()
        .file()
        .set_file_name(&filename)
        .blocking_save_file();

    let Some(file_path) = picked else {
        return Ok(false);
    };

    let path = file_path
        .as_path()
        .ok_or_else(|| "Selected destination is not a local filesystem path.".to_string())?;

    std::fs::write(path, content.as_bytes()).map_err(|e| format!("Could not write file: {e}"))?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir().ok();
            let proxy = tauri::async_runtime::block_on(proxy::start(config_dir))
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(DesktopState { proxy });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_proxy_url,
            save_text_file,
            get_desktop_config,
            set_genai_api_key,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Ink2Web Lite");
}

#[cfg(test)]
mod tests {
    use super::is_allowed_external_url;

    #[test]
    fn external_url_allowlist() {
        assert!(is_allowed_external_url("https://ollama.com"));
        assert!(is_allowed_external_url("https://ollama.com/download"));
        assert!(is_allowed_external_url("https://genai.rcac.purdue.edu"));
        assert!(is_allowed_external_url("https://genai.rcac.purdue.edu/auth"));

        assert!(!is_allowed_external_url("http://ollama.com/download"));
        assert!(!is_allowed_external_url("https://ollama.com.evil.example/"));
        assert!(!is_allowed_external_url("https://example.com"));
        assert!(!is_allowed_external_url("file:///etc/passwd"));
        assert!(!is_allowed_external_url("https://ollama.com/download\n"));
        assert!(!is_allowed_external_url(" https://ollama.com/download"));
    }
}
