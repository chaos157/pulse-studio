use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::media::api_error;
use crate::state::{now_ms, AppState, MediaAsset};

#[derive(Debug, Clone, Copy)]
struct LibrarySpec {
    prefix: &'static str,
    format: &'static str,
    key: &'static str,
    label: &'static str,
}

const PRESETS: LibrarySpec = LibrarySpec {
    prefix: "preset",
    format: "cutflow.preset-library",
    key: "presets",
    label: "preset",
};

const GRAPHS: LibrarySpec = LibrarySpec {
    prefix: "graph",
    format: "cutflow.graph-library",
    key: "graphs",
    label: "graph preset",
};

fn clean_id(raw: &str, prefix: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(80)
        .collect();
    if cleaned.is_empty() {
        format!("{}-{}", prefix, Uuid::new_v4().simple())
    } else {
        cleaned
    }
}

fn new_id(prefix: &str) -> String {
    format!("{}-{}", prefix, Uuid::new_v4().simple())
}

pub fn load_items(dir: &Path) -> Vec<Value> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return items;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
            if value.is_object() {
                items.push(value);
            }
        }
    }
    items.sort_by(|a, b| {
        let ta = a.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });
    items
}

fn write_item(dir: &Path, prefix: &str, mut item: Value) -> Result<Value, String> {
    let Some(obj) = item.as_object_mut() else {
        return Err("Item must be a JSON object.".to_string());
    };
    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return Err("A name is required.".to_string());
    }
    obj.insert("name".to_string(), Value::String(name));
    let raw_id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let id = clean_id(&raw_id, prefix);
    let now = now_ms();
    let existing_path = dir.join(format!("{id}.json"));
    let created = if existing_path.exists() {
        fs::read(&existing_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.get("createdAt").and_then(|c| c.as_u64()))
            .unwrap_or(now)
    } else {
        now
    };
    if let Some(obj) = item.as_object_mut() {
        obj.insert("id".to_string(), Value::String(id.clone()));
        obj.insert("createdAt".to_string(), json!(created));
        obj.insert("updatedAt".to_string(), json!(now));
    }
    let bytes = serde_json::to_vec_pretty(&item).map_err(|e| e.to_string())?;
    fs::write(&existing_path, bytes).map_err(|e| format!("Could not save {}: {e}", prefix))?;
    Ok(item)
}

fn remove_item(dir: &Path, raw_id: &str) -> Result<bool, String> {
    if raw_id.is_empty()
        || raw_id.contains('/')
        || raw_id.contains('\\')
        || raw_id.contains("..")
    {
        return Err("Invalid id.".to_string());
    }
    let path = dir.join(format!("{raw_id}.json"));
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("Could not delete: {e}"))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    ids: Option<Vec<String>>,
    all: Option<bool>,
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImportRequest {
    path: Option<String>,
}

fn do_export(dir: &Path, spec: LibrarySpec, req: ExportRequest) -> Result<Value, String> {
    let all_items = load_items(dir);
    let items: Vec<Value> = if req.all.unwrap_or(false) || req.ids.is_none() {
        all_items
    } else {
        let ids: HashSet<String> = req.ids.unwrap_or_default().into_iter().collect();
        all_items
            .into_iter()
            .filter(|item| {
                item.get("id")
                    .and_then(|v| v.as_str())
                    .map(|id| ids.contains(id))
                    .unwrap_or(false)
            })
            .collect()
    };
    if items.is_empty() {
        return Err(format!("No {}s to export yet.", spec.label));
    }
    let path: PathBuf = match req.path.filter(|p| !p.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let dialog = rfd::FileDialog::new()
                .set_title(format!("Export {} library", spec.label))
                .set_file_name(format!("pulse-{}-library.json", spec.prefix))
                .add_filter("Pulse Studio library", &["json"]);
            dialog.save_file().ok_or_else(|| "Export canceled.".to_string())?
        }
    };
    let path = if path.extension().is_none() {
        path.with_extension("json")
    } else {
        path
    };
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Could not create export folder: {e}"))?;
        }
    }
    let envelope = json!({
        "format": spec.format,
        "version": 1,
        "app": "Pulse Studio",
        "exportedAt": now_ms(),
        spec.key: items
    });
    let bytes = serde_json::to_vec_pretty(&envelope).map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(|e| format!("Could not write export: {e}"))?;
    let count = envelope
        .get(spec.key)
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    Ok(json!({ "path": path.to_string_lossy(), "count": count }))
}

fn extract_import_items(value: &Value, key: &str) -> Result<Vec<Value>, String> {
    match value {
        Value::Array(arr) => Ok(arr.clone()),
        Value::Object(obj) => {
            if let Some(Value::Array(arr)) = obj.get(key) {
                return Ok(arr.clone());
            }
            for alt in ["presets", "graphs", "items"] {
                if let Some(Value::Array(arr)) = obj.get(alt) {
                    return Ok(arr.clone());
                }
            }
            if obj.get("name").is_some() {
                return Ok(vec![value.clone()]);
            }
            Err("This file is not a Pulse Studio library (no items array found).".to_string())
        }
        _ => Err("This file is not a valid Pulse Studio library.".to_string()),
    }
}

fn do_import(dir: &Path, spec: LibrarySpec, req: ImportRequest) -> Result<Value, String> {
    let path: PathBuf = match req.path.filter(|p| !p.trim().is_empty()) {
        Some(p) => PathBuf::from(p),
        None => rfd::FileDialog::new()
            .set_title(format!("Import {} library", spec.label))
            .add_filter("Pulse Studio library", &["json"])
            .pick_file()
            .ok_or_else(|| "Import canceled.".to_string())?,
    };
    let bytes = fs::read(&path).map_err(|e| format!("Could not read file: {e}"))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid JSON library: {e}"))?;
    let incoming = extract_import_items(&value, spec.key)?;
    if incoming.is_empty() {
        return Err("The library file is empty.".to_string());
    }
    let existing_ids: HashSet<String> = load_items(dir)
        .iter()
        .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .collect();
    let mut used = existing_ids;
    let mut imported_count = 0usize;
    for mut item in incoming {
        let Some(obj) = item.as_object_mut() else { continue };
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let incoming_id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| clean_id(s, spec.prefix))
            .unwrap_or_default();
        let id = if incoming_id.is_empty() || used.contains(&incoming_id) {
            let mut fresh = new_id(spec.prefix);
            while used.contains(&fresh) {
                fresh = new_id(spec.prefix);
            }
            fresh
        } else {
            incoming_id
        };
        used.insert(id.clone());
        obj.insert("id".to_string(), Value::String(id));
        obj.insert("imported".to_string(), Value::Bool(true));
        let now = now_ms();
        obj.insert("createdAt".to_string(), json!(now));
        obj.insert("updatedAt".to_string(), json!(now));
        item = Value::Object(obj.clone());
        if write_item(dir, spec.prefix, item).is_ok() {
            imported_count += 1;
        }
    }
    if imported_count == 0 {
        return Err("No valid items were found in that library.".to_string());
    }
    Ok(json!({ "imported": imported_count, "items": load_items(dir) }))
}

// ---------------- Preset handlers ----------------

pub async fn list_presets(State(state): State<Arc<AppState>>) -> Response {
    Json(json!({ "presets": load_items(&state.presets_dir()) })).into_response()
}

pub async fn save_preset(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    match write_item(&state.presets_dir(), PRESETS.prefix, body) {
        Ok(item) => Json(json!({ "preset": item, "presets": load_items(&state.presets_dir()) })).into_response(),
        Err(e) => api_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn delete_preset(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Response {
    match remove_item(&state.presets_dir(), &id) {
        Ok(true) => Json(json!({ "ok": true, "presets": load_items(&state.presets_dir()) })).into_response(),
        Ok(false) => api_error(StatusCode::NOT_FOUND, "Preset not found."),
        Err(e) => api_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn export_presets(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ExportRequest>,
) -> Response {
    let dir = state.presets_dir();
    let result = tokio::task::spawn_blocking(move || do_export(&dir, PRESETS, req)).await;
    match result {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Export failed: {e}")),
    }
}

pub async fn import_presets(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ImportRequest>,
) -> Response {
    let dir = state.presets_dir();
    let result = tokio::task::spawn_blocking(move || do_import(&dir, PRESETS, req)).await;
    match result {
        Ok(Ok(v)) => {
            let mut v = v;
            if let Some(obj) = v.as_object_mut() {
                obj.insert("presets".to_string(), json!(load_items(&state.presets_dir())));
            }
            Json(v).into_response()
        }
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import failed: {e}")),
    }
}

// ---------------- Graph handler wrappers ----------------

pub async fn list_graphs(State(state): State<Arc<AppState>>) -> Response {
    Json(json!({ "graphs": load_items(&state.graphs_dir()) })).into_response()
}

pub async fn save_graph(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    if body.get("points").and_then(|p| p.as_array()).map(|a| a.len()) != Some(4) {
        return api_error(
            StatusCode::BAD_REQUEST,
            "A graph preset needs four Bezier points [x1, y1, x2, y2].",
        );
    }
    match write_item(&state.graphs_dir(), GRAPHS.prefix, body) {
        Ok(item) => Json(json!({ "graph": item, "graphs": load_items(&state.graphs_dir()) })).into_response(),
        Err(e) => api_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn delete_graph(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Response {
    match remove_item(&state.graphs_dir(), &id) {
        Ok(true) => Json(json!({ "ok": true, "graphs": load_items(&state.graphs_dir()) })).into_response(),
        Ok(false) => api_error(StatusCode::NOT_FOUND, "Graph preset not found."),
        Err(e) => api_error(StatusCode::BAD_REQUEST, e),
    }
}

pub async fn export_graphs(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ExportRequest>,
) -> Response {
    let dir = state.graphs_dir();
    let result = tokio::task::spawn_blocking(move || do_export(&dir, GRAPHS, req)).await;
    match result {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Export failed: {e}")),
    }
}

pub async fn import_graphs(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ImportRequest>,
) -> Response {
    let dir = state.graphs_dir();
    let result = tokio::task::spawn_blocking(move || do_import(&dir, GRAPHS, req)).await;
    match result {
        Ok(Ok(mut v)) => {
            if let Some(obj) = v.as_object_mut() {
                obj.insert("graphs".to_string(), json!(load_items(&state.graphs_dir())));
            }
            Json(v).into_response()
        }
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import failed: {e}")),
    }
}

// ---------------- Shortcuts & project ----------------

pub async fn get_shortcuts(State(state): State<Arc<AppState>>) -> Response {
    let path = state.data_dir.join("shortcuts.json");
    match fs::read(&path) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(v) => Json(v).into_response(),
            Err(_) => Json(Value::Null).into_response(),
        },
        Err(_) => Json(Value::Null).into_response(),
    }
}

pub async fn save_shortcuts(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    if !body.is_object() {
        return api_error(StatusCode::BAD_REQUEST, "Shortcuts must be a JSON object.");
    }
    let path = state.data_dir.join("shortcuts.json");
    match serde_json::to_vec_pretty(&body)
        .map_err(|e| e.to_string())
        .and_then(|b| fs::write(&path, b).map_err(|e| e.to_string()))
    {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save shortcuts: {e}")),
    }
}

pub async fn get_project(State(state): State<Arc<AppState>>) -> Response {
    let path = state.projects_dir().join("current.json");
    match fs::read(&path) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(v) => Json(v).into_response(),
            Err(_) => Json(Value::Null).into_response(),
        },
        Err(_) => Json(Value::Null).into_response(),
    }
}

pub async fn save_project(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    if !body.is_object() || body.get("tracks").and_then(|t| t.as_array()).is_none() {
        return api_error(StatusCode::BAD_REQUEST, "Project data needs a tracks array.");
    }
    let now = now_ms();
    // Autosave carries the last saved .cpjf path so the working snapshot can
    // restore the project file association on the next launch. It must not be
    // written into the project data itself.
    let mut project = body;
    let cpjf_path = project
        .as_object_mut()
        .and_then(|o| o.remove("_cpjfPath"))
        .and_then(|v| v.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty());
    let envelope = match cpjf_path {
        Some(p) => json!({ "savedAt": now, "project": project, "path": p }),
        None => json!({ "savedAt": now, "project": project }),
    };
    let path = state.projects_dir().join("current.json");
    match serde_json::to_vec_pretty(&envelope)
        .map_err(|e| e.to_string())
        .and_then(|b| fs::write(&path, b).map_err(|e| e.to_string()))
    {
        Ok(_) => Json(json!({ "ok": true, "savedAt": now })).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save project: {e}")),
    }
}

// ---------------- App settings ----------------

pub async fn get_settings(State(state): State<Arc<AppState>>) -> Response {
    let path = state.data_dir.join("settings.json");
    let value = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));
    Json(value).into_response()
}

pub async fn save_settings(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let Some(incoming) = body.as_object() else {
        return api_error(StatusCode::BAD_REQUEST, "Settings must be a JSON object.");
    };
    let path = state.data_dir.join("settings.json");
    let mut merged = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    for (k, v) in incoming {
        merged.insert(k.clone(), v.clone());
    }
    let value = Value::Object(merged);
    match serde_json::to_vec_pretty(&value)
        .map_err(|e| e.to_string())
        .and_then(|b| fs::write(&path, b).map_err(|e| e.to_string()))
    {
        Ok(_) => Json(json!({ "ok": true, "settings": value })).into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Could not save settings: {e}")),
    }
}

// ---------------- .cpjf project files & recents ----------------

fn valid_project(project: &Value) -> bool {
    project.is_object() && project.get("tracks").and_then(|t| t.as_array()).is_some()
}

fn safe_project_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let trimmed = cleaned.trim().trim_matches('-').trim();
    let out: String = trimmed.chars().take(56).collect();
    if out.is_empty() { "Untitled-Project".to_string() } else { out }
}

fn ensure_cpjf_extension(path: PathBuf) -> PathBuf {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "cpjf" {
        path
    } else {
        let mut base = path;
        base.set_extension("cpjf");
        base
    }
}

fn clip_count(project: &Value) -> usize {
    project
        .get("tracks")
        .and_then(|t| t.as_array())
        .map(|tracks| {
            tracks
                .iter()
                .map(|t| t.get("clips").and_then(|c| c.as_array()).map(|a| a.len()).unwrap_or(0))
                .sum()
        })
        .unwrap_or(0)
}

fn recent_entry(project: &Value, path: &Path, saved_at: u64, opened_at: u64) -> Value {
    let fallback = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Project");
    let name = project
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback);
    json!({
        "path": path.to_string_lossy(),
        "name": name,
        "savedAt": saved_at,
        "openedAt": opened_at,
        "width": project.get("width").and_then(|v| v.as_u64()).unwrap_or(1920),
        "height": project.get("height").and_then(|v| v.as_u64()).unwrap_or(1080),
        "fps": project.get("fps").and_then(|v| v.as_u64()).unwrap_or(30),
        "aspect": project.get("aspect").and_then(|v| v.as_str()).unwrap_or("16:9"),
        "background": project.get("background").and_then(|v| v.as_str()).unwrap_or("#07090d"),
        "clipCount": clip_count(project),
    })
}

fn recents_path(state: &AppState) -> PathBuf {
    state.data_dir.join("recents.json")
}

fn read_recents(state: &AppState) -> Vec<Value> {
    fs::read(recents_path(state))
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok())
        .map(|list| list.into_iter().filter(|v| v.is_object()).collect())
        .unwrap_or_default()
}

fn write_recents(state: &AppState, list: &[Value]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    fs::write(recents_path(state), bytes).map_err(|e| format!("Could not save recent projects: {e}"))
}

fn record_recent(state: &AppState, entry: Value) -> Vec<Value> {
    let path_key = entry
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut list = read_recents(state);
    list.retain(|item| {
        item.get("path")
            .and_then(|v| v.as_str())
            .map(|p| p.to_ascii_lowercase() != path_key)
            .unwrap_or(false)
    });
    list.insert(0, entry);
    list.sort_by(|a, b| {
        let ta = a.get("openedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let tb = b.get("openedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        tb.cmp(&ta)
    });
    list.truncate(10);
    let _ = write_recents(state, &list);
    list
}

/// Return up to 10 recent `.cpjf` files that still exist on disk.
pub fn recent_projects(state: &AppState) -> Vec<Value> {
    let mut list = read_recents(state);
    let before = list.len();
    list.retain(|item| {
        item.get("path")
            .and_then(|v| v.as_str())
            .map(|p| Path::new(p).is_file())
            .unwrap_or(false)
    });
    list.truncate(10);
    if list.len() != before {
        let _ = write_recents(state, &list);
    }
    list
}

pub async fn list_recent_projects(State(state): State<Arc<AppState>>) -> Response {
    Json(json!({ "recents": recent_projects(&state) })).into_response()
}

fn write_cpjf(state: &AppState, project: &Value, path: &Path, media: Option<&Value>) -> Result<u64, String> {
    if !valid_project(project) {
        return Err("Project data needs a tracks array.".to_string());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Could not create project folder: {e}"))?;
        }
    }
    let saved_at = now_ms();
    let mut envelope = serde_json::Map::new();
    envelope.insert("format".into(), Value::String("cutflow.project".into()));
    envelope.insert("version".into(), json!(1));
    envelope.insert("app".into(), Value::String("Pulse Studio".into()));
    envelope.insert("savedAt".into(), json!(saved_at));
    envelope.insert("project".into(), project.clone());
    if let Some(Value::Array(items)) = media {
        envelope.insert("media".into(), Value::Array(items.clone()));
    }
    let bytes = serde_json::to_vec_pretty(&Value::Object(envelope)).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("cpjf.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("Could not save project: {e}"))?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("Could not replace project file: {e}"))?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save project: {e}")
    })?;
    let current = json!({ "savedAt": saved_at, "project": project, "path": path.to_string_lossy() });
    if let Ok(current_bytes) = serde_json::to_vec_pretty(&current) {
        let _ = fs::write(state.projects_dir().join("current.json"), current_bytes);
    }
    Ok(saved_at)
}

fn save_project_to_path(
    state: &AppState,
    project: &Value,
    path: &Path,
    media: Option<&Value>,
) -> Result<Value, String> {
    let path = ensure_cpjf_extension(path.to_path_buf());
    let saved_at = write_cpjf(state, project, &path, media)?;
    let entry = recent_entry(project, &path, saved_at, saved_at);
    let recents = record_recent(state, entry);
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "savedAt": saved_at,
        "recents": recents,
    }))
}

fn open_project_from_path(state: &AppState, path: &Path) -> Result<Value, String> {
    if !path.is_file() {
        return Err("Project file not found.".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("Could not read project file: {e}"))?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("This is not a valid Pulse Studio .cpjf project file: {e}"))?;
    let envelope = value.as_object();
    let project = envelope
        .and_then(|o| o.get("project"))
        .cloned()
        .unwrap_or_else(|| value.clone());
    if !valid_project(&project) {
        return Err("This .cpjf file does not contain a valid Pulse Studio project.".to_string());
    }
    let saved_at = envelope
        .and_then(|o| o.get("savedAt"))
        .and_then(|v| v.as_u64())
        .or_else(|| {
            fs::metadata(path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
        })
        .unwrap_or_else(now_ms);
    // Merge valid media referenced by the project file so a .cpjf opened on
    // another machine/data folder can still find its media pool items.
    if let Some(Value::Array(items)) = envelope.and_then(|o| o.get("media")) {
        let mut added = false;
        if let Ok(mut list) = state.media.lock() {
            for item in items {
                let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
                let Some(asset_path) = item.get("path").and_then(|v| v.as_str()) else { continue };
                if !Path::new(asset_path).is_file() || list.iter().any(|m| m.id == id) {
                    continue;
                }
                if let Ok(asset) = serde_json::from_value::<MediaAsset>(item.clone()) {
                    list.push(asset);
                    added = true;
                }
            }
        }
        if added {
            let _ = state.save_media_index();
        }
    }
    let opened_at = now_ms();
    let entry = recent_entry(&project, path, saved_at, opened_at);
    let recents = record_recent(state, entry);
    let current = json!({ "savedAt": saved_at, "project": project, "path": path.to_string_lossy() });
    if let Ok(current_bytes) = serde_json::to_vec_pretty(&current) {
        let _ = fs::write(state.projects_dir().join("current.json"), current_bytes);
    }
    let assets = state.media.lock().map(|m| m.clone()).unwrap_or_default();
    Ok(json!({
        "ok": true,
        "project": project,
        "path": path.to_string_lossy(),
        "savedAt": saved_at,
        "recents": recents,
        "assets": assets,
    }))
}

pub async fn save_project_file(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let Some(project) = body.get("project").cloned() else {
        return api_error(StatusCode::BAD_REQUEST, "Project data is missing.");
    };
    if !valid_project(&project) {
        return api_error(StatusCode::BAD_REQUEST, "Project data needs a tracks array.");
    }
    let save_as = body.get("saveAs").and_then(|v| v.as_bool()).unwrap_or(false);
    let media = body.get("media").cloned();
    let existing = body
        .get("path")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let suggested = body
        .get("suggestedName")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| project.get("name").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "Untitled Project".to_string());
    let path: PathBuf = if !save_as && existing.is_some() {
        PathBuf::from(existing.unwrap())
    } else {
        let existing2 = existing.clone();
        let file_name = format!("{}.cpjf", safe_project_stem(&suggested));
        let picked = tokio::task::spawn_blocking(move || {
            let mut dialog = rfd::FileDialog::new()
                .set_title("Save Pulse Studio project")
                .set_file_name(&file_name)
                .add_filter("Pulse Studio Project", &["cpjf"]);
            if let Some(dir) = existing2.as_ref().and_then(|p| Path::new(p).parent()) {
                if dir.is_dir() {
                    dialog = dialog.set_directory(dir);
                }
            }
            dialog.save_file()
        })
        .await;
        match picked {
            Ok(Some(p)) => ensure_cpjf_extension(p),
            Ok(None) => return api_error(StatusCode::BAD_REQUEST, "Save canceled."),
            Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Save dialog failed: {e}")),
        }
    };
    let state2 = state.clone();
    let result = tokio::task::spawn_blocking(move || {
        save_project_to_path(&state2, &project, &path, media.as_ref())
    })
    .await;
    match result {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Save failed: {e}")),
    }
}

pub async fn open_project_file(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Response {
    let requested = body
        .get("path")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let path: PathBuf = match requested {
        Some(p) => PathBuf::from(p),
        None => {
            let picked = tokio::task::spawn_blocking(|| {
                rfd::FileDialog::new()
                    .set_title("Open Pulse Studio project")
                    .add_filter("Pulse Studio Project", &["cpjf"])
                    .pick_file()
            })
            .await;
            match picked {
                Ok(Some(p)) => p,
                Ok(None) => return api_error(StatusCode::BAD_REQUEST, "Open canceled."),
                Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Open dialog failed: {e}")),
            }
        }
    };
    let state2 = state.clone();
    let result = tokio::task::spawn_blocking(move || open_project_from_path(&state2, &path)).await;
    match result {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Open failed: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn library_roundtrip_and_import_renames_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let presets_dir = dir.path().join("presets");
        fs::create_dir_all(&presets_dir).unwrap();

        let saved = write_item(
            &presets_dir,
            "preset",
            json!({
                "id": "preset-abc",
                "name": "Dreamy Glow",
                "kind": "effect",
                "payload": { "effectId": "glow" }
            }),
        )
        .unwrap();
        assert_eq!(saved["id"], "preset-abc");
        assert_eq!(load_items(&presets_dir).len(), 1);

        let export_path = dir.path().join("export.json");
        let res = do_export(
            &presets_dir,
            PRESETS,
            ExportRequest {
                ids: None,
                all: Some(true),
                path: Some(export_path.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        assert_eq!(res["count"], 1);
        let text: Value = serde_json::from_slice(&fs::read(&export_path).unwrap()).unwrap();
        assert_eq!(text["format"], "cutflow.preset-library");

        // Importing the same file into the same folder must produce fresh ids, not overwrite.
        let imported = do_import(
            &presets_dir,
            PRESETS,
            ImportRequest {
                path: Some(export_path.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        assert_eq!(imported["imported"], 1);
        let items = load_items(&presets_dir);
        assert_eq!(items.len(), 2);
        let ids: HashSet<String> = items
            .iter()
            .map(|i| i["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids.len(), 2);
        assert!(items.iter().any(|i| i["imported"] == true));
    }

    #[test]
    fn import_rejects_non_library_files() {
        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join("bad.json");
        fs::write(&bad, br#"{"hello":"world"}"#).unwrap();
        let res = do_import(
            dir.path(),
            GRAPHS,
            ImportRequest {
                path: Some(bad.to_string_lossy().to_string()),
            },
        );
        assert!(res.is_err());
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let dir = tempfile::tempdir().unwrap();
        assert!(remove_item(dir.path(), "../secret").is_err());
    }

    #[test]
    fn cpjf_extension_is_always_applied() {
        assert_eq!(ensure_cpjf_extension(PathBuf::from("a/b/cpjf")), PathBuf::from("a/b/cpjf.cpjf"));
        assert_eq!(ensure_cpjf_extension(PathBuf::from("a/b.cpjf")), PathBuf::from("a/b.cpjf"));
        assert_eq!(ensure_cpjf_extension(PathBuf::from("a/b.json")), PathBuf::from("a/b.cpjf"));
        assert_eq!(safe_project_stem("  My: Project?  "), "My- Project");
        assert_eq!(safe_project_stem("   ???   "), "Untitled-Project");
    }

    #[test]
    fn cpjf_roundtrip_updates_recents_and_current_project() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(dir.path().join("data")).unwrap();
        let project = json!({
            "name": "Roundtrip Film",
            "width": 1280,
            "height": 720,
            "fps": 24,
            "tracks": [{ "id": "track-main", "kind": "main", "clips": [] }]
        });
        let out = dir.path().join("nested").join("roundtrip");
        let saved = save_project_to_path(&state, &project, &out, None).unwrap();
        let saved_path = PathBuf::from(saved["path"].as_str().unwrap());
        assert_eq!(saved_path.extension().and_then(|s| s.to_str()), Some("cpjf"));
        assert!(saved_path.is_file());
        let envelope: Value = serde_json::from_slice(&fs::read(&saved_path).unwrap()).unwrap();
        assert_eq!(envelope["format"], "cutflow.project");
        assert_eq!(envelope["project"]["name"], "Roundtrip Film");

        let opened = open_project_from_path(&state, &saved_path).unwrap();
        assert_eq!(opened["project"]["fps"], 24);
        assert_eq!(opened["recents"].as_array().unwrap().len(), 1);
        assert!(state.projects_dir().join("current.json").is_file());

        // Invalid files are rejected.
        let bad = dir.path().join("bad.cpjf");
        fs::write(&bad, br#"{"hello":"world"}"#).unwrap();
        assert!(open_project_from_path(&state, &bad).is_err());
    }

    #[test]
    fn recents_are_capped_at_ten_and_move_to_front() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(dir.path().join("data")).unwrap();
        for i in 0..12 {
            let project = json!({ "name": format!("Film {i}"), "tracks": [] });
            let path = dir.path().join(format!("film-{i}.cpjf"));
            fs::write(&path, b"{}").unwrap();
            let entry = recent_entry(&project, &path, i as u64 + 1, i as u64 + 1);
            record_recent(&state, entry);
        }
        let list = recent_projects(&state);
        assert_eq!(list.len(), 10);
        assert_eq!(list[0]["name"], "Film 11");
        assert_eq!(list[9]["name"], "Film 2");
        // Re-opening an older file moves it to the top without creating a duplicate.
        let project = json!({ "name": "Film 2", "tracks": [] });
        let path = dir.path().join("film-2.cpjf");
        let entry = recent_entry(&project, &path, 99, 99);
        let list = record_recent(&state, entry);
        assert_eq!(list[0]["name"], "Film 2");
        assert_eq!(list.iter().filter(|v| v["name"] == "Film 2").count(), 1);
    }
}
