use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::extract::Path as AxPath;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};

const INDEX_HTML: &str = include_str!("../web/index.html");
const FAVICON: &str = include_str!("../web/favicon.svg");

const CSS_FILES: &[(&str, &str)] = &[
    ("css/app.css", include_str!("../web/css/app.css")),
    ("css/library.css", include_str!("../web/css/library.css")),
    ("css/inspector.css", include_str!("../web/css/inspector.css")),
    ("css/timeline.css", include_str!("../web/css/timeline.css")),
    ("css/modals.css", include_str!("../web/css/modals.css")),
    ("css/features.css", include_str!("../web/css/features.css")),
    ("css/guide.css", include_str!("../web/css/guide.css")),
    ("css/downloader.css", include_str!("../web/css/downloader.css")),
];

const JS_FILES: &[(&str, &str)] = &[
    ("js/util.js", include_str!("../web/js/util.js")),
    ("js/context-menu.js", include_str!("../web/js/context-menu.js")),
    ("js/theme.js", include_str!("../web/js/theme.js")),
    ("js/launcher.js", include_str!("../web/js/launcher.js")),
    ("js/guide.js", include_str!("../web/js/guide.js")),
    ("js/fx-core.js", include_str!("../web/js/fx-core.js")),
    ("js/effects-color.js", include_str!("../web/js/effects-color.js")),
    ("js/effects-light.js", include_str!("../web/js/effects-light.js")),
    ("js/effects-distort.js", include_str!("../web/js/effects-distort.js")),
    ("js/effects-retro.js", include_str!("../web/js/effects-retro.js")),
    ("js/effects-stylize.js", include_str!("../web/js/effects-stylize.js")),
    ("js/effects-overlay.js", include_str!("../web/js/effects-overlay.js")),
    ("js/effects-ae.js", include_str!("../web/js/effects-ae.js")),
    ("js/effects-motion.js", include_str!("../web/js/effects-motion.js")),
    ("js/effects-sapphire.js", include_str!("../web/js/effects-sapphire.js")),
    ("js/effects-resolve.js", include_str!("../web/js/effects-resolve.js")),
    ("js/effects-plugins.js", include_str!("../web/js/effects-plugins.js")),
    ("js/effects-bg.js", include_str!("../web/js/effects-bg.js")),
    ("js/effects-extra.js", include_str!("../web/js/effects-extra.js")),
    ("js/masks.js", include_str!("../web/js/masks.js")),
    ("js/effects.js", include_str!("../web/js/effects.js")),
    ("js/transitions.js", include_str!("../web/js/transitions.js")),
    ("js/animations.js", include_str!("../web/js/animations.js")),
    ("js/renderer.js", include_str!("../web/js/renderer.js")),
    ("js/ai-segment.js", include_str!("../web/js/ai-segment.js")),
    ("js/state.js", include_str!("../web/js/state.js")),
    ("js/preview.js", include_str!("../web/js/preview.js")),
    ("js/preview-gizmo.js", include_str!("../web/js/preview-gizmo.js")),
    ("js/mask-editor.js", include_str!("../web/js/mask-editor.js")),
    ("js/face-track.js", include_str!("../web/js/face-track.js")),
    ("js/face-studio.js", include_str!("../web/js/face-studio.js")),
    ("js/ai-features.js", include_str!("../web/js/ai-features.js")),
    ("js/controls.js", include_str!("../web/js/controls.js")),
    ("js/keyframes.js", include_str!("../web/js/keyframes.js")),
    ("js/graph-editor.js", include_str!("../web/js/graph-editor.js")),
    ("js/library.js", include_str!("../web/js/library.js")),
    ("js/inspector.js", include_str!("../web/js/inspector.js")),
    ("js/timeline.js", include_str!("../web/js/timeline.js")),
    ("js/shortcuts.js", include_str!("../web/js/shortcuts.js")),
    ("js/modals.js", include_str!("../web/js/modals.js")),
    ("js/prerender.js", include_str!("../web/js/prerender.js")),
    ("js/export-modal.js", include_str!("../web/js/export-modal.js")),
    ("js/downloader.js", include_str!("../web/js/downloader.js")),
    ("js/app.js", include_str!("../web/js/app.js")),
];

// Vendored local AI runtime and model for the AI Background Remover.
// Served from disk in debug builds and from the binary in release builds.
const BINARY_FILES: &[(&str, &str, &[u8])] = &[
    ("vendor/ort.min.js", "text/javascript; charset=utf-8", include_bytes!("../web/vendor/ort.min.js")),
    ("vendor/ort-wasm-simd.wasm", "application/wasm", include_bytes!("../web/vendor/ort-wasm-simd.wasm")),
    ("vendor/u2netp.onnx", "application/octet-stream", include_bytes!("../web/vendor/u2netp.onnx")),
    ("vendor/face_detection_yunet_2023mar.onnx", "application/octet-stream", include_bytes!("../web/vendor/face_detection_yunet_2023mar.onnx")),
];

fn embedded_asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    match path {
        "index.html" => Some(("text/html; charset=utf-8", INDEX_HTML.as_bytes())),
        "favicon.svg" => Some(("image/svg+xml", FAVICON.as_bytes())),
        _ => {
            if let Some((_, mime, body)) = BINARY_FILES.iter().find(|(p, _, _)| *p == path) {
                return Some((mime, body));
            }
            if let Some((_, body)) = CSS_FILES.iter().find(|(p, _)| *p == path) {
                return Some(("text/css; charset=utf-8", body.as_bytes()));
            }
            JS_FILES
                .iter()
                .find(|(p, _)| *p == path)
                .map(|(_, body)| ("text/javascript; charset=utf-8", body.as_bytes()))
        }
    }
}

fn safe_relative(path: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for comp in Path::new(path).components() {
        match comp {
            Component::Normal(part) => out.push(part),
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

async fn serve(path: &str) -> Response {
    // Debug builds read web/ from disk so visual iteration does not need a Rust rebuild.
    if cfg!(debug_assertions) {
        if let Some(rel) = safe_relative(path) {
            let disk = Path::new(env!("CARGO_MANIFEST_DIR")).join("web").join(&rel);
            if let Ok(bytes) = tokio::fs::read(&disk).await {
                let mime = mime_guess::from_path(&disk)
                    .first_or_octet_stream()
                    .to_string();
                return build_response(&mime, bytes);
            }
        }
    }
    match embedded_asset(path) {
        Some((mime, bytes)) => build_response(mime, bytes.to_vec()),
        None => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}

fn build_response(mime: &str, bytes: Vec<u8>) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub async fn index() -> Response {
    serve("index.html").await
}

pub async fn static_root(AxPath(path): AxPath<String>) -> Response {
    serve(&path).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn every_web_js_and_css_file_is_embedded_for_release_builds() {
        // Release builds serve web files only from this table; a file missing
        // here returns 404 (and breaks imports) in the portable exe.
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("web");
        let mut missing = Vec::new();
        for sub in ["js", "css"] {
            for entry in std::fs::read_dir(root.join(sub)).expect("web dir").flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let rel = format!("{sub}/{name}");
                if super::embedded_asset(&rel).is_none() {
                    missing.push(rel);
                }
            }
        }
        assert!(missing.is_empty(), "web files missing from src/web.rs: {missing:?}");
    }
}
