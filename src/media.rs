use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock};

use axum::body::Body;
use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::analysis;
use crate::state::{AppState, MediaAsset, STOCK_IMAGES};

pub const MEDIA_EXTS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "m4v", "avi", "jpg", "jpeg", "png", "webp", "gif", "bmp", "mp3",
    "wav", "m4a", "aac", "ogg", "opus", "flac",
];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const AUDIO_EXTS: &[&str] = &["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac"];

/// Build a command for a console helper program (FFmpeg, FFprobe) without a
/// console window on Windows. The editor is a GUI app, so spawning these
/// directly would open and close a black console window for every call.
pub fn quiet_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

static TOOL_DIR: OnceLock<PathBuf> = OnceLock::new();

// Release builds embed FFmpeg and FFprobe. Windows uses the .exe files in
// assets/tools/; Linux and macOS use extensionless binaries placed there by
// scripts/build-unix.sh or the GitHub Actions workflow.
#[cfg(all(feature = "bundled-tools", target_os = "windows"))]
static BUNDLED_FFMPEG: &[u8] = include_bytes!("../assets/tools/ffmpeg.exe");
#[cfg(all(feature = "bundled-tools", target_os = "windows"))]
static BUNDLED_FFPROBE: &[u8] = include_bytes!("../assets/tools/ffprobe.exe");
#[cfg(all(feature = "bundled-tools", not(target_os = "windows")))]
static BUNDLED_FFMPEG: &[u8] = include_bytes!("../assets/tools/ffmpeg");
#[cfg(all(feature = "bundled-tools", not(target_os = "windows")))]
static BUNDLED_FFPROBE: &[u8] = include_bytes!("../assets/tools/ffprobe");

fn resolve_tool(env_key: &str, stem: &str) -> String {
    if let Ok(custom) = std::env::var(env_key) {
        if !custom.trim().is_empty() {
            return custom;
        }
    }
    let file = format!("{stem}{}", std::env::consts::EXE_SUFFIX);
    // Tools extracted from the single-file portable build.
    if let Some(dir) = TOOL_DIR.get() {
        let path = dir.join(&file);
        if path.is_file() {
            return path.to_string_lossy().to_string();
        }
    }
    // Portable layouts: tools next to the executable or in a bin/ subfolder.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for path in [dir.join(&file), dir.join("bin").join(&file)] {
                if path.is_file() {
                    return path.to_string_lossy().to_string();
                }
            }
        }
    }
    // Linux and macOS: GUI apps started from a launcher often get a minimal
    // PATH, so also look in the usual system and Homebrew folders.
    #[cfg(not(target_os = "windows"))]
    {
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/local/opt/ffmpeg/bin",
            "/usr/bin",
            "/bin",
        ] {
            let path = Path::new(dir).join(&file);
            if path.is_file() {
                return path.to_string_lossy().to_string();
            }
        }
    }
    stem.to_string()
}

pub fn ffmpeg_bin() -> String {
    resolve_tool("FFMPEG_PATH", "ffmpeg")
}
pub fn ffprobe_bin() -> String {
    resolve_tool("FFPROBE_PATH", "ffprobe")
}

/// For the `bundled-tools` build: unpack the embedded FFmpeg and FFprobe into
/// `<data_dir>/tools` once, then point the app at them.
pub fn ensure_bundled_tools(data_dir: &Path) -> anyhow::Result<()> {
    #[cfg(feature = "bundled-tools")]
    {
        let dir = data_dir.join("tools");
        std::fs::create_dir_all(&dir)
            .map_err(|e| anyhow::anyhow!("create tool folder {}: {e}", dir.display()))?;
        let suffix = std::env::consts::EXE_SUFFIX;
        for (stem, bytes) in [("ffmpeg", BUNDLED_FFMPEG), ("ffprobe", BUNDLED_FFPROBE)] {
            let name = format!("{stem}{suffix}");
            let path = dir.join(&name);
            let up_to_date = std::fs::metadata(&path)
                .map(|m| m.len() as usize == bytes.len())
                .unwrap_or(false);
            if !up_to_date {
                let tmp = dir.join(format!("{name}.tmp"));
                std::fs::write(&tmp, bytes)
                    .map_err(|e| anyhow::anyhow!("extract bundled {name}: {e}"))?;
                if path.exists() {
                    let _ = std::fs::remove_file(&path);
                }
                std::fs::rename(&tmp, &path)
                    .map_err(|e| anyhow::anyhow!("install bundled {name}: {e}"))?;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
                    .map_err(|e| anyhow::anyhow!("make bundled {name} executable: {e}"))?;
            }
        }
        let _ = TOOL_DIR.set(dir);
    }
    #[cfg(not(feature = "bundled-tools"))]
    {
        let _ = data_dir;
    }
    Ok(())
}

pub fn api_error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn allowed_ext(ext: &str) -> bool {
    MEDIA_EXTS.contains(&ext)
}

#[derive(Debug, Clone)]
pub struct ProbeInfo {
    pub kind: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
}

/// Inspect a media file with ffprobe. Pure blocking helper used from
/// `spawn_blocking` contexts.
pub fn probe_file(path: &Path) -> Result<ProbeInfo, String> {
    let ext = ext_of(path);
    let output = quiet_command(&ffprobe_bin())
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .map_err(|e| format!("ffprobe could not start: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffprobe failed: {}", err.trim()));
    }
    let value: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("bad ffprobe output: {e}"))?;

    let streams = value
        .get("streams")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    let mut width = 0u32;
    let mut height = 0u32;
    let mut has_video = false;
    let mut has_audio = false;
    let mut stream_duration: Option<f64> = None;
    for stream in &streams {
        let codec_type = stream
            .get("codec_type")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if codec_type == "video" && !has_video {
            has_video = true;
            width = stream.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            height = stream.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            stream_duration = stream
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok());
        } else if codec_type == "audio" {
            has_audio = true;
            if stream_duration.is_none() {
                stream_duration = stream
                    .get("duration")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<f64>().ok());
            }
        }
    }
    let format_duration = value
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok());

    let is_image_ext = IMAGE_EXTS.contains(&ext.as_str());
    let kind = if is_image_ext {
        "image".to_string()
    } else if has_video {
        "video".to_string()
    } else if has_audio || AUDIO_EXTS.contains(&ext.as_str()) {
        "audio".to_string()
    } else {
        return Err("No video, image, or audio stream was found.".to_string());
    };

    let mut duration = format_duration.or(stream_duration).unwrap_or(0.0);
    if kind == "image" || !duration.is_finite() || duration <= 0.0 {
        if kind == "image" {
            duration = 5.0;
        } else if duration <= 0.0 {
            duration = 5.0;
        }
    }
    if kind == "audio" || kind == "video" {
        duration = (duration * 1000.0).round() / 1000.0;
    }

    Ok(ProbeInfo {
        kind,
        duration,
        width,
        height,
        has_audio,
    })
}

fn register_asset(state: &AppState, mut asset: MediaAsset) -> Result<MediaAsset, String> {
    {
        let mut list = state.media.lock().map_err(|_| "media lock".to_string())?;
        list.retain(|m| m.id != asset.id);
        list.push(asset.clone());
    }
    state
        .save_media_index()
        .map_err(|e| format!("Could not save media index: {e}"))?;
    asset.size = std::fs::metadata(&asset.path).map(|m| m.len()).unwrap_or(asset.size);
    Ok(asset)
}

/// Normalize a media folder path. Returns an empty string for the root pool.
pub fn clean_folder(raw: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for seg in raw.replace('\\', "/").split('/') {
        let seg = seg.trim();
        if seg.is_empty() || seg == "." || seg == ".." {
            continue;
        }
        let clean: String = seg
            .chars()
            .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
            .take(48)
            .collect();
        let clean = clean.trim().to_string();
        if !clean.is_empty() {
            parts.push(clean);
        }
        if parts.len() >= 6 {
            break;
        }
    }
    parts.join("/")
}

fn import_one_blocking(state: &AppState, src: &Path, folder: Option<&str>) -> Result<MediaAsset, String> {
    let name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported media")
        .to_string();
    import_media_file(state, src, &name, folder)
}

/// Copy a media file into the pool, probe it and register it under `name`.
/// Shared by the file picker and the media downloader.
pub fn import_media_file(state: &AppState, src: &Path, name: &str, folder: Option<&str>) -> Result<MediaAsset, String> {
    let src = std::fs::canonicalize(src).map_err(|e| format!("File not found: {e}"))?;
    let ext = ext_of(&src);
    if !allowed_ext(&ext) {
        return Err(format!(
            "Unsupported file type .{} (supported: video, image, audio)",
            if ext.is_empty() { "?" } else { &ext }
        ));
    }
    let uuid = Uuid::new_v4().simple().to_string();
    let id = format!("asset-{uuid}");
    let dest = state.media_dir().join(format!("{id}.{ext}"));
    std::fs::copy(&src, &dest).map_err(|e| format!("Could not copy media: {e}"))?;
    let info = match probe_file(&dest) {
        Ok(i) => i,
        Err(e) => {
            let _ = std::fs::remove_file(&dest);
            return Err(e);
        }
    };
    let asset = MediaAsset {
        id,
        name: name.to_string(),
        path: dest.to_string_lossy().to_string(),
        kind: info.kind,
        duration: info.duration,
        width: info.width,
        height: info.height,
        has_audio: info.has_audio,
        size: std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0),
        ext,
        demo: false,
        folder: folder.map(clean_folder).filter(|f| !f.is_empty()),
    };
    register_asset(state, asset)
}

#[derive(Debug, Deserialize)]
pub struct ImportBody {
    pub paths: Vec<String>,
    #[serde(default)]
    pub folder: Option<String>,
}

pub async fn import_paths(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ImportBody>,
) -> Response {
    let paths = body.paths;
    let folder = body.folder.unwrap_or_default();
    if paths.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "No file paths given.");
    }
    let result = tokio::task::spawn_blocking(move || {
        let mut assets = Vec::new();
        let mut errors = Vec::new();
        let folder = clean_folder(&folder);
        for p in paths {
            match import_one_blocking(&state, Path::new(&p), if folder.is_empty() { None } else { Some(folder.as_str()) }) {
                Ok(a) => assets.push(a),
                Err(e) => errors.push(format!("{}: {}", p, e)),
            }
        }
        (assets, errors)
    })
    .await;
    match result {
        Ok((assets, errors)) => Json(json!({ "assets": assets, "errors": errors })).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import failed: {e}")),
    }
}

pub async fn pick_media(State(state): State<Arc<AppState>>) -> Response {
    let picked = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Import media")
            .add_filter(
                "Video, image & audio",
                &[
                    "mp4", "mov", "mkv", "webm", "m4v", "avi", "jpg", "jpeg", "png", "webp", "gif",
                    "mp3", "wav", "m4a", "aac", "ogg", "opus", "flac",
                ],
            )
            .pick_files()
    })
    .await;
    let files = match picked {
        Ok(Some(f)) if !f.is_empty() => f,
        Ok(_) => return Json(json!({ "assets": [], "errors": [], "canceled": true })).into_response(),
        Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Dialog failed: {e}")),
    };
    let result = tokio::task::spawn_blocking(move || {
        let mut assets = Vec::new();
        let mut errors = Vec::new();
        for p in files {
            match import_one_blocking(&state, &p, None) {
                Ok(a) => assets.push(a),
                Err(e) => errors.push(format!("{}: {}", p.display(), e)),
            }
        }
        (assets, errors)
    })
    .await;
    match result {
        Ok((assets, errors)) => Json(json!({ "assets": assets, "errors": errors })).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import failed: {e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct UploadQuery {
    pub name: Option<String>,
}

pub async fn upload_media(
    State(state): State<Arc<AppState>>,
    Query(query): Query<UploadQuery>,
    body: Body,
) -> Response {
    let name = query.name.unwrap_or_else(|| "Upload".to_string());
    let ext = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !allowed_ext(&ext) {
        return api_error(
            StatusCode::BAD_REQUEST,
            format!("Unsupported file type .{}", if ext.is_empty() { "?" } else { &ext }),
        );
    }
    let id = format!("asset-{}", Uuid::new_v4().simple());
    let dest = state.media_dir().join(format!("{id}.{ext}"));
    let tmp = state.media_dir().join(format!("{id}.upload"));
    let mut file = match tokio::fs::File::create(&tmp).await {
        Ok(f) => f,
        Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save upload: {e}")),
    };
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                if let Err(e) = file.write_all(&bytes).await {
                    let _ = tokio::fs::remove_file(&tmp).await;
                    return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Write failed: {e}"));
                }
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return api_error(StatusCode::BAD_REQUEST, format!("Upload interrupted: {e}"));
            }
        }
    }
    if let Err(e) = file.flush().await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Flush failed: {e}"));
    }
    drop(file);
    if let Err(e) = tokio::fs::rename(&tmp, &dest).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not finalize upload: {e}"));
    }
    let state2 = state.clone();
    let dest2 = dest.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<MediaAsset, String> {
        let info = match probe_file(&dest2) {
            Ok(i) => i,
            Err(e) => {
                let _ = std::fs::remove_file(&dest2);
                return Err(e);
            }
        };
        let asset = MediaAsset {
            id: id.clone(),
            name: name.clone(),
            path: dest2.to_string_lossy().to_string(),
            kind: info.kind,
            duration: info.duration,
            width: info.width,
            height: info.height,
            has_audio: info.has_audio,
            size: std::fs::metadata(&dest2).map(|m| m.len()).unwrap_or(0),
            ext: ext.clone(),
            demo: false,
            folder: None,
        };
        register_asset(&state2, asset)
    })
    .await;
    match result {
        Ok(Ok(asset)) => Json(json!({ "asset": asset })).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import failed: {e}")),
    }
}

fn collect_folder_files(root: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 || out.len() >= 600 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= 600 {
            break;
        }
        if path.is_dir() {
            collect_folder_files(root, &path, depth + 1, out);
        } else if path.is_file() && allowed_ext(&ext_of(&path)) {
            out.push(path);
        }
    }
    let _ = root;
}

pub async fn import_media_folder(
    State(state): State<Arc<AppState>>,
    Json(body): Json<HashMap<String, String>>,
) -> Response {
    let requested = body.get("path").cloned().filter(|p| !p.trim().is_empty());
    let folder_override = body.get("folder").cloned().unwrap_or_default();
    let result = tokio::task::spawn_blocking(move || {
        let root = match requested {
            Some(p) => PathBuf::from(p),
            None => {
                let Some(p) = rfd::FileDialog::new()
                    .set_title("Import media folder")
                    .pick_folder()
                else {
                    return (Vec::new(), Vec::new(), String::new(), true);
                };
                p
            }
        };
        if !root.is_dir() {
            return (Vec::new(), vec!["Folder not found.".to_string()], String::new(), false);
        }
        let root_name = root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Imported Folder")
            .to_string();
        let override_clean = clean_folder(&folder_override);
        let base = if override_clean.is_empty() { clean_folder(&root_name) } else { override_clean };
        if base.is_empty() {
            return (Vec::new(), vec!["Choose a valid folder name.".to_string()], String::new(), false);
        }
        let mut files = Vec::new();
        collect_folder_files(&root, &root, 0, &mut files);
        if files.is_empty() {
            return (Vec::new(), vec!["No supported media files were found in that folder.".to_string()], base, false);
        }
        let mut assets = Vec::new();
        let mut errors = Vec::new();
        for file in files {
            let rel = file.strip_prefix(&root).ok().and_then(|p| p.parent()).unwrap_or_else(|| Path::new(""));
            let rel_folder = clean_folder(&rel.to_string_lossy());
            let folder = if rel_folder.is_empty() { base.clone() } else { format!("{base}/{rel_folder}") };
            match import_one_blocking(&state, &file, Some(&folder)) {
                Ok(a) => assets.push(a),
                Err(e) => errors.push(format!("{}: {}", file.display(), e)),
            }
        }
        (assets, errors, base, false)
    })
    .await;
    match result {
        Ok((assets, errors, folder, canceled)) => Json(json!({
            "assets": assets, "errors": errors, "folder": folder, "canceled": canceled
        }))
        .into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Folder import failed: {e}")),
    }
}

pub async fn assign_folder(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let ids: Vec<String> = body
        .get("ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let folder = clean_folder(body.get("folder").and_then(|v| v.as_str()).unwrap_or(""));
    if ids.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "Choose at least one media item.");
    }
    let updated = {
        let mut list = match state.media.lock() {
            Ok(l) => l,
            Err(_) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, "Media index unavailable."),
        };
        let mut updated = Vec::new();
        for asset in list.iter_mut() {
            if ids.iter().any(|id| id == &asset.id) {
                asset.folder = if folder.is_empty() { None } else { Some(folder.clone()) };
                updated.push(asset.clone());
            }
        }
        updated
    };
    if let Err(e) = state.save_media_index() {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save media index: {e}"));
    }
    Json(json!({ "assets": updated, "folder": folder })).into_response()
}

pub async fn list_media(State(state): State<Arc<AppState>>) -> Response {
    let list = state.media.lock().map(|l| l.clone()).unwrap_or_default();
    Json(json!({ "assets": list })).into_response()
}

pub async fn delete_media(State(state): State<Arc<AppState>>, AxPath(id): AxPath<String>) -> Response {
    let removed = {
        let mut list = match state.media.lock() {
            Ok(l) => l,
            Err(_) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, "Media index unavailable."),
        };
        let pos = list.iter().position(|m| m.id == id);
        pos.map(|p| list.remove(p))
    };
    let Some(asset) = removed else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    let path = PathBuf::from(&asset.path);
    let media_dir = state.media_dir();
    if path.starts_with(&media_dir) {
        let _ = std::fs::remove_file(&path);
    }
    let _ = std::fs::remove_file(state.thumbs_dir().join(format!("{}.jpg", asset.id)));
    let _ = std::fs::remove_file(state.thumbs_dir().join(format!("{}.wave.json", asset.id)));
    let _ = state.save_media_index();
    Json(json!({ "ok": true })).into_response()
}

pub async fn get_file(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
    headers: HeaderMap,
) -> Response {
    let Some(asset) = state.asset(&id) else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    let path = PathBuf::from(&asset.path);
    let mime = mime_guess::from_path(&path)
        .first_or_octet_stream()
        .to_string();
    stream_file(&path, &mime, &headers).await
}

async fn stream_file(path: &Path, mime: &str, headers: &HeaderMap) -> Response {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(e) => return api_error(StatusCode::NOT_FOUND, format!("File unavailable: {e}")),
    };
    let len = match file.metadata().await {
        Ok(m) => m.len(),
        Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Metadata failed: {e}")),
    };
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let mut status = StatusCode::OK;
    let mut start = 0u64;
    let mut end = len.saturating_sub(1);
    let mut content_range = None;
    if let Some(spec) = range {
        match parse_range(&spec, len) {
            Some((s, e)) => {
                status = StatusCode::PARTIAL_CONTENT;
                start = s;
                end = e;
                content_range = Some(format!("bytes {}-{}/{}", s, e, len));
            }
            None => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
            }
        }
    }
    let count = if len == 0 { 0 } else { end.saturating_sub(start) + 1 };
    if count > 0 {
        if let Err(e) = file.seek(std::io::SeekFrom::Start(start)).await {
            return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Seek failed: {e}"));
        }
    }
    let reader = file.take(count);
    let stream = ReaderStream::with_capacity(reader, 128 * 1024);
    let body = Body::from_stream(stream);
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, count.to_string())
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(cr) = content_range {
        builder = builder.header(header::CONTENT_RANGE, cr);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Could not build response."))
}

fn parse_range(spec: &str, len: u64) -> Option<(u64, u64)> {
    if len == 0 {
        return None;
    }
    let first = spec.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;
    if a.is_empty() {
        let suffix: u64 = b.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = len.saturating_sub(suffix);
        Some((start, len - 1))
    } else {
        let start: u64 = a.trim().parse().ok()?;
        if start >= len {
            return None;
        }
        let end = if b.trim().is_empty() {
            len - 1
        } else {
            b.trim().parse::<u64>().ok()?.min(len - 1)
        };
        if end < start {
            return None;
        }
        Some((start, end))
    }
}

fn ensure_thumb_blocking(state: &AppState, asset: &MediaAsset) -> Result<PathBuf, String> {
    if asset.kind == "audio" {
        return Err("Audio assets do not have thumbnails.".to_string());
    }
    let out = state.thumbs_dir().join(format!("{}.jpg", asset.id));
    if out.exists() {
        return Ok(out);
    }
    let mut cmd = quiet_command(&ffmpeg_bin());
    cmd.args(["-y", "-v", "error"]);
    if asset.kind == "video" {
        let seek = (asset.duration * 0.25).clamp(0.1, 2.0);
        cmd.args(["-ss", &format!("{seek:.3}")]);
    }
    cmd.arg("-i").arg(&asset.path);
    cmd.args([
        "-frames:v",
        "1",
        "-vf",
        "scale=420:236:force_original_aspect_ratio=decrease,pad=420:236:(ow-iw)/2:(oh-ih)/2:color=0x15171c",
        "-q:v",
        "5",
    ]);
    cmd.arg(&out);
    let output = cmd.output().map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if !output.status.success() || !out.exists() {
        let _ = std::fs::remove_file(&out);
        return Err(format!(
            "Thumbnail failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(out)
}

pub async fn get_thumb(State(state): State<Arc<AppState>>, AxPath(id): AxPath<String>) -> Response {
    let Some(asset) = state.asset(&id) else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    if asset.kind == "audio" {
        return api_error(StatusCode::NO_CONTENT, "Audio assets do not have thumbnails.");
    }
    let state2 = state.clone();
    let result = tokio::task::spawn_blocking(move || ensure_thumb_blocking(&state2, &asset)).await;
    match result {
        Ok(Ok(path)) => match tokio::fs::read(&path).await {
            Ok(bytes) => Response::builder()
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
            Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Thumbnail read failed: {e}")),
        },
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Thumbnail task failed: {e}")),
    }
}

pub fn decode_pcm_blocking(path: &Path) -> Result<Vec<f32>, String> {
    let output = quiet_command(&ffmpeg_bin())
        .args([
            "-v", "error", "-i",
        ])
        .arg(path)
        .args([
            "-vn", "-t", "600", "-ac", "1", "-ar", "22050", "-f", "f32le", "pipe:1",
        ])
        .output()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "Audio decode failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let bytes = output.stdout;
    let mut samples = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(samples)
}

pub fn decode_frames_blocking(
    path: &Path,
    fps: f64,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let vf = format!("fps={fps},scale={width}:{height}");
    let output = quiet_command(&ffmpeg_bin())
        .args(["-v", "error", "-t", "900", "-i"])
        .arg(path)
        .args([
            "-an",
            "-vf",
            &vf,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .output()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "Video decode failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

fn waveform_peaks(samples: &[f32], buckets: usize) -> Vec<f32> {
    if samples.is_empty() {
        return vec![0.0; buckets];
    }
    let mut peaks = Vec::with_capacity(buckets);
    let size = (samples.len() as f64 / buckets as f64).ceil().max(1.0) as usize;
    for b in 0..buckets {
        let start = b * size;
        if start >= samples.len() {
            peaks.push(0.0);
            continue;
        }
        let end = (start + size).min(samples.len());
        let mut m = 0.0f32;
        for &s in &samples[start..end] {
            let a = s.abs();
            if a > m {
                m = a;
            }
        }
        peaks.push(m);
    }
    let max = peaks.iter().cloned().fold(0.0f32, f32::max).max(1e-6);
    peaks
        .into_iter()
        .map(|p| ((p / max) * 0.94 + 0.06).clamp(0.0, 1.0))
        .collect()
}

pub async fn get_waveform(State(state): State<Arc<AppState>>, AxPath(id): AxPath<String>) -> Response {
    let Some(asset) = state.asset(&id) else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    let cache = state.thumbs_dir().join(format!("{}.wave.json", asset.id));
    if let Ok(bytes) = tokio::fs::read(&cache).await {
        if let Ok(peaks) = serde_json::from_slice::<Vec<f32>>(&bytes) {
            return Json(json!({ "peaks": peaks })).into_response();
        }
    }
    let state2 = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<Vec<f32>, String> {
        let samples = decode_pcm_blocking(Path::new(&asset.path))?;
        let peaks = waveform_peaks(&samples, 160);
        let _ = std::fs::write(
            state2.thumbs_dir().join(format!("{}.wave.json", asset.id)),
            serde_json::to_vec(&peaks).unwrap_or_default(),
        );
        Ok(peaks)
    })
    .await;
    match result {
        Ok(Ok(peaks)) => Json(json!({ "peaks": peaks })).into_response(),
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Waveform task failed: {e}")),
    }
}

pub async fn stock_image(AxPath(name): AxPath<String>) -> Response {
    let clean = name.trim_start_matches("stock/");
    for (file, bytes) in STOCK_IMAGES {
        if file == clean {
            return Response::builder()
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::CACHE_CONTROL, "public, max-age=86400")
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    }
    api_error(StatusCode::NOT_FOUND, "Stock image not found.")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatRequest {
    pub asset_id: String,
    pub sensitivity: Option<f32>,
}

pub async fn analyze_beats(
    State(state): State<Arc<AppState>>,
    Json(body): Json<BeatRequest>,
) -> Response {
    let Some(asset) = state.asset(&body.asset_id) else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    if asset.kind == "image" || (asset.kind == "video" && !asset.has_audio) {
        return api_error(StatusCode::BAD_REQUEST, "This asset has no audio to analyze.");
    }
    let sensitivity = body.sensitivity.unwrap_or(1.0);
    let result = tokio::task::spawn_blocking(move || -> Result<analysis::BeatAnalysis, String> {
        let samples = decode_pcm_blocking(Path::new(&asset.path))?;
        Ok(analysis::detect_beats(&samples, 22050, sensitivity))
    })
    .await;
    match result {
        Ok(Ok(res)) => Json(json!({
            "beats": res.beats,
            "bpm": res.bpm,
            "confidence": res.confidence
        }))
        .into_response(),
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Beat analysis failed: {e}")),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneRequest {
    pub asset_id: String,
    /// Detection threshold in percent (Luma Suite default: 18).
    pub threshold: Option<f32>,
    /// Minimum seconds between two cuts (default 0.4).
    pub min_gap: Option<f64>,
    /// Sampling step in seconds (default 0.25).
    pub sample: Option<f64>,
    /// Snap cuts to the exact source frame around the sampled estimate.
    pub refine: Option<bool>,
}

/// Read the average frame rate of the first video stream with ffprobe.
fn probe_video_fps(path: &Path) -> Option<f64> {
    let output = quiet_command(&ffprobe_bin())
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=avg_frame_rate,r_frame_rate",
            "-of",
            "default=nw=1:nk=1",
        ])
        .arg(path)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let line = line.trim();
        let mut parts = line.split('/');
        let n: f64 = parts.next().unwrap_or("0").parse().unwrap_or(0.0);
        let d: f64 = parts.next().unwrap_or("1").parse().unwrap_or(1.0);
        if n > 0.0 && d > 0.0 {
            let fps = n / d;
            if (1.0..=240.0).contains(&fps) {
                return Some(fps);
            }
        }
    }
    None
}

/// Decode a short RGB24 frame window starting at `from` seconds.
fn decode_frames_window(
    path: &Path,
    from: f64,
    dur: f64,
    fps: f64,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let vf = format!("fps={fps},scale={width}:{height}");
    let output = quiet_command(&ffmpeg_bin())
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{:.4}", from.max(0.0)),
            "-t",
            &format!("{:.4}", dur.max(0.02)),
            "-i",
        ])
        .arg(path)
        .args([
            "-an",
            "-vf",
            &vf,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .output()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "Video decode failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

pub async fn analyze_scenes(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SceneRequest>,
) -> Response {
    let Some(asset) = state.asset(&body.asset_id) else {
        return api_error(StatusCode::NOT_FOUND, "Media asset not found.");
    };
    if asset.kind != "video" {
        return api_error(StatusCode::BAD_REQUEST, "Scene detection needs a video asset.");
    }
    let threshold = body.threshold.unwrap_or(18.0).clamp(2.0, 100.0);
    let min_gap = body.min_gap.unwrap_or(0.4).clamp(0.03, 10.0);
    let sample = body.sample.unwrap_or(0.25).clamp(0.05, 2.0);
    let refine = body.refine.unwrap_or(true);
    type SceneResult = (Vec<f64>, Vec<f64>, f64, f64, usize);
    let result = tokio::task::spawn_blocking(move || -> Result<SceneResult, String> {
        let sample_fps = 1.0 / sample;
        let (w, h) = (40u32, 24u32);
        let frame_len = (w * h * 3) as usize;
        let frames = decode_frames_blocking(Path::new(&asset.path), sample_fps, w, h)?;
        let count = frames.len() / frame_len;
        let sampled = analysis::detect_scenes(&frames, w as usize, h as usize, sample_fps, threshold, min_gap);
        let source_fps = probe_video_fps(Path::new(&asset.path)).unwrap_or(25.0).clamp(12.0, 120.0);
        let mut cuts = sampled.clone();
        if refine && !sampled.is_empty() {
            let mut refined = Vec::with_capacity(sampled.len());
            for (idx, &t) in sampled.iter().enumerate() {
                if idx >= 40 {
                    refined.push(t);
                    continue;
                }
                // The sampled grid only brackets a cut. Look at the source
                // frames around it and snap to the strongest change so no
                // frames of the old shot stay at the head of the new piece.
                let step = 1.0 / source_fps;
                let from = (t - 3.0 * step).max(0.0);
                let dur = 8.0 * step;
                match decode_frames_window(Path::new(&asset.path), from, dur, source_fps, w, h) {
                    Ok(win) if win.len() >= frame_len * 2 => {
                        let scores = analysis::scene_scores(&win, w as usize, h as usize);
                        let mut best = 0.0f32;
                        let mut at = t;
                        for (r, &score) in scores.iter().enumerate().skip(1) {
                            if score > best {
                                best = score;
                                at = from + r as f64 / source_fps;
                            }
                        }
                        refined.push(if best > 0.08 {
                            ((at * 1000.0).round()) / 1000.0
                        } else {
                            t
                        });
                    }
                    _ => refined.push(t),
                }
            }
            cuts = refined;
        }
        // Keep cuts inside the asset and strictly ordered after refinement.
        let max_t = if asset.duration > 0.0 { asset.duration - 0.02 } else { f64::MAX };
        let mut clean: Vec<f64> = Vec::new();
        for t in cuts {
            if t <= 0.02 || t >= max_t {
                continue;
            }
            if clean.last().is_some_and(|&last| t - last < 0.05) {
                continue;
            }
            clean.push(((t * 1000.0).round()) / 1000.0);
        }
        Ok((clean, sampled, sample_fps, source_fps, count))
    })
    .await;
    match result {
        Ok(Ok((cuts, sampled, sample_fps, source_fps, count))) => Json(json!({
            "cuts": cuts,
            "sampledCuts": sampled,
            "fps": sample_fps,
            "sourceFps": source_fps,
            "frames": count
        }))
        .into_response(),
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Scene analysis failed: {e}")),
    }
}

pub async fn open_folder(
    State(state): State<Arc<AppState>>,
    Json(body): Json<HashMap<String, String>>,
) -> Response {
    let kind = body.get("kind").map(|s| s.as_str()).unwrap_or("data");
    let path = match kind {
        "presets" => state.presets_dir(),
        "graphs" => state.graphs_dir(),
        "exports" => state.exports_dir(),
        _ => state.data_dir.clone(),
    };
    let _ = std::fs::create_dir_all(&path);
    let path_for_cmd = path.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            quiet_command("explorer.exe")
                .arg(&path_for_cmd)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("Could not open folder: {e}"))
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .arg(&path_for_cmd)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("Could not open folder: {e}"))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            Command::new("xdg-open")
                .arg(&path_for_cmd)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("Could not open folder: {e}"))
        }
    })
    .await;
    match result {
        Ok(Ok(_)) => Json(json!({ "ok": true, "path": path.to_string_lossy() })).into_response(),
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Open folder failed: {e}")),
    }
}

pub async fn health(State(state): State<Arc<AppState>>) -> Response {
    let ffmpeg_ok = quiet_command(&ffmpeg_bin())
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let ffprobe_ok = quiet_command(&ffprobe_bin())
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "ffmpeg": ffmpeg_ok,
        "ffprobe": ffprobe_ok,
        "dataDir": state.data_dir.to_string_lossy(),
        "mediaCount": state.media.lock().map(|m| m.len()).unwrap_or(0)
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=0-5000", 1000), Some((0, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("nonsense", 1000), None);
    }

    #[test]
    fn waveform_is_normalized() {
        let samples: Vec<f32> = (0..1000).map(|i| ((i as f32) * 0.1).sin()).collect();
        let peaks = waveform_peaks(&samples, 32);
        assert_eq!(peaks.len(), 32);
        assert!(peaks.iter().all(|p| *p >= 0.0 && *p <= 1.0));
        assert!(peaks.iter().cloned().fold(0.0, f32::max) > 0.9);
    }
}
