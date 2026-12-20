mod proxy;

use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

struct DesktopState {
    proxy_port: u16,
}

#[tauri::command]
fn get_proxy_url(state: tauri::State<'_, DesktopState>) -> String {
    format!("http://127.0.0.1:{}", state.proxy_port)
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
            let proxy_port = tauri::async_runtime::block_on(proxy::start(config_dir))
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(DesktopState { proxy_port });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_proxy_url, save_text_file])
        .run(tauri::generate_context!())
        .expect("error while running Ink2Web Lite");
}
