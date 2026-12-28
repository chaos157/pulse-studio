use std::sync::Arc;

use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::state::AppState;
use crate::{downloader, export, libraries, media, web};

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/", get(web::index))
        .route("/favicon.ico", get(|| async { axum::response::Redirect::to("/static/favicon.svg") }))
        .route("/static/{*path}", get(web::static_root))
        .route("/api/health", get(media::health))
        .route("/api/bootstrap", get(bootstrap))
        .route("/api/media", get(media::list_media))
        .route("/api/media/import", post(media::import_paths))
        .route("/api/media/pick", post(media::pick_media))
        .route("/api/media/upload", post(media::upload_media))
        .route("/api/media/import-folder", post(media::import_media_folder))
        .route("/api/media/assign-folder", post(media::assign_folder))
        .route("/api/media/file/{id}", get(media::get_file))
        .route("/api/media/thumb/{id}", get(media::get_thumb))
        .route("/api/media/waveform/{id}", get(media::get_waveform))
        .route("/api/media/{id}", delete(media::delete_media))
        .route("/api/stock/{name}", get(media::stock_image))
        .route("/api/analyze/beats", post(media::analyze_beats))
        .route("/api/analyze/scenes", post(media::analyze_scenes))
        .route("/api/presets", get(libraries::list_presets).post(libraries::save_preset))
        .route("/api/presets/export", post(libraries::export_presets))
        .route("/api/presets/import", post(libraries::import_presets))
        .route("/api/presets/{id}", delete(libraries::delete_preset))
        .route("/api/graphs", get(libraries::list_graphs).post(libraries::save_graph))
        .route("/api/graphs/export", post(libraries::export_graphs))
        .route("/api/graphs/import", post(libraries::import_graphs))
        .route("/api/graphs/{id}", delete(libraries::delete_graph))
        .route("/api/shortcuts", get(libraries::get_shortcuts).post(libraries::save_shortcuts))
        .route("/api/project", get(libraries::get_project).post(libraries::save_project))
        .route("/api/settings", get(libraries::get_settings).post(libraries::save_settings))
        .route("/api/projects/recent", get(libraries::list_recent_projects))
        .route("/api/projects/save", post(libraries::save_project_file))
        .route("/api/projects/open", post(libraries::open_project_file))
        .route("/api/system/open-folder", post(media::open_folder))
        .route("/api/downloader/info", post(downloader::info))
        .route("/api/downloader/start", post(downloader::start_download))
        .route("/api/downloader/status/{id}", get(downloader::download_status))
        .route("/api/export/video", post(export::start_export))
        .route("/api/export/status/{id}", get(export::export_status))
        .route("/api/export/reveal", post(export::reveal_export))
        .route("/api/export/prerender/begin", post(export::prerender_begin))
        .route("/api/export/prerender/frame/{token}/{key}/{index}", post(export::prerender_frame))
        .route("/api/export/prerender/finish", post(export::prerender_finish))
        .route("/api/export/prerender/abort", post(export::prerender_abort))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024 * 1024))
        .with_state(state)
}

async fn bootstrap(axum::extract::State(state): axum::extract::State<Arc<AppState>>) -> Json<Value> {
    let media = state.media.lock().map(|m| m.clone()).unwrap_or_default();
    let presets = libraries::load_items(&state.presets_dir());
    let graphs = libraries::load_items(&state.graphs_dir());
    let shortcuts = std::fs::read(state.data_dir.join("shortcuts.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .unwrap_or(Value::Null);
    let settings = std::fs::read(state.data_dir.join("settings.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .unwrap_or_else(|| json!({}));
    let recents = libraries::recent_projects(&state);
    let saved = std::fs::read(state.projects_dir().join("current.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .unwrap_or(Value::Null);
    Json(json!({
        "media": media,
        "presets": presets,
        "graphs": graphs,
        "shortcuts": shortcuts,
        "settings": settings,
        "recents": recents,
        "savedProject": saved,
        "dataDir": state.data_dir.to_string_lossy(),
        "stock": ["mountain", "neon", "desert", "ocean", "forest"],
        "version": env!("CARGO_PKG_VERSION")
    }))
}
