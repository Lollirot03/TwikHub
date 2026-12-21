use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn open_script_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Scripts y Ejecutables (*.bat, *.cmd, *.ps1, *.exe)", &["bat", "cmd", "ps1", "exe", "vbs", "sh"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Seleccionar script posterior a la descarga")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn open_image_file_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Imágenes (*.png, *.jpg, *.jpeg, *.webp)", &["png", "jpg", "jpeg", "webp"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Seleccionar imagen o logo")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn open_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Seleccionar archivo")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SubtitleFilePayload {
    path: String,
    name: String,
    content: String,
}

#[tauri::command]
pub async fn open_subtitle_file_dialog_and_read() -> Result<Option<SubtitleFilePayload>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Subtítulos (DaVinci / SRT / VTT / ASS)", &["srt", "vtt", "ass", "ssa", "txt"])
        .add_filter("Todos los archivos (*.*)", &["*"])
        .set_title("Importar subtítulos exportados (DaVinci Resolve / SRT / VTT / ASS)")
        .pick_file()
        .await;

    let Some(file) = file else {
        return Ok(None);
    };

    let path = file.path().to_path_buf();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "subtitulos.srt".to_string());
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo de subtítulos: {}", e))?;

    let content = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).to_string(),
    };

    Ok(Some(SubtitleFilePayload {
        path: path.to_string_lossy().to_string(),
        name,
        content,
    }))
}

#[tauri::command]
pub async fn open_video_file_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Vídeos", &["mp4", "ts", "mkv", "mov", "avi", "webm", "m4v"])
        .set_title("Seleccionar archivo de vídeo")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn open_multiple_videos_dialog(app_handle: AppHandle) -> Result<Vec<String>, String> {
    let files = rfd::AsyncFileDialog::new()
        .add_filter("Vídeos", &["mp4", "ts", "mkv", "mov", "avi", "webm", "m4v", "flv"])
        .set_title("Seleccionar vídeo(s) para convertir / reparar")
        .pick_files()
        .await;
    let list = files.unwrap_or_default();
    for f in &list {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(list
        .into_iter()
        .map(|f| f.path().to_string_lossy().to_string())
        .collect())
}

#[tauri::command]
pub async fn open_folder_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let folder = rfd::AsyncFileDialog::new()
        .set_title("Seleccionar carpeta de descarga")
        .pick_folder()
        .await;
    if let Some(ref f) = folder {
        let _ = app_handle.asset_protocol_scope().allow_directory(f.path(), true);
    }
    Ok(folder.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn open_subtitle_path_dialog(app_handle: AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Subtítulos (*.srt, *.ass, *.ssa, *.vtt)", &["srt", "ass", "ssa", "vtt"])
        .set_title("Seleccionar archivo de subtítulos")
        .pick_file()
        .await;
    if let Some(ref f) = file {
        let _ = app_handle.asset_protocol_scope().allow_file(f.path());
    }
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn open_cookie_file_dialog() -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Cookies", &["txt"])
        .set_title("Seleccionar archivo cookies.txt")
        .pick_file()
        .await;
    Ok(file.map(|f| f.path().to_string_lossy().to_string()))
}

