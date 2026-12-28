use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Context;
use serde::{Deserialize, Serialize};

pub const STOCK_NAMES: [&str; 5] = ["mountain", "neon", "desert", "ocean", "forest"];

pub const STOCK_IMAGES: [(&str, &[u8]); 5] = [
    ("mountain.jpg", include_bytes!("../assets/stock/mountain.jpg")),
    ("neon.jpg", include_bytes!("../assets/stock/neon.jpg")),
    ("desert.jpg", include_bytes!("../assets/stock/desert.jpg")),
    ("ocean.jpg", include_bytes!("../assets/stock/ocean.jpg")),
    ("forest.jpg", include_bytes!("../assets/stock/forest.jpg")),
];

pub const DEMO_OCEAN: &[u8] = include_bytes!("../assets/demo/ocean_escape.mp4");
pub const DEMO_FOREST: &[u8] = include_bytes!("../assets/demo/forest_dream.mp4");
pub const DEMO_PULSE: &[u8] = include_bytes!("../assets/demo/pulse_120.m4a");
pub const DEMO_NIGHT: &[u8] = include_bytes!("../assets/demo/night_drive.m4a");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: String, // "video" | "audio" | "image"
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub size: u64,
    pub ext: String,
    #[serde(default)]
    pub demo: bool,
    #[serde(default)]
    pub folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJob {
    pub id: String,
    pub state: String, // "queued" | "running" | "done" | "error"
    pub progress: f64,
    pub output: Option<String>,
    pub error: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    pub state: String, // "running" | "done" | "error"
    pub stage: String,
    pub progress: f64, // 0..100
    pub message: String,
    pub title: Option<String>,
    pub error: Option<String>,
    pub asset: Option<MediaAsset>,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub media: Mutex<Vec<MediaAsset>>,
    pub jobs: Mutex<HashMap<String, ExportJob>>,
    pub downloads: Mutex<HashMap<String, DownloadJob>>,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> anyhow::Result<std::sync::Arc<Self>> {
        let data_dir = if data_dir.is_absolute() {
            data_dir
        } else {
            std::env::current_dir()
                .context("resolve current directory")?
                .join(data_dir)
        };
        for sub in [
            "media", "thumbs", "demo", "presets", "graphs", "projects", "exports", "prerender", "downloads",
        ] {
            fs::create_dir_all(data_dir.join(sub))
                .with_context(|| format!("create data folder {sub}"))?;
        }

        let mut media = Self::load_media_index(&data_dir);
        media.retain(|m| Path::new(&m.path).exists());

        let state = std::sync::Arc::new(Self {
            data_dir,
            media: Mutex::new(media),
            jobs: Mutex::new(HashMap::new()),
            downloads: Mutex::new(HashMap::new()),
        });
        state.seed_demo_assets()?;
        state.save_media_index()?;
        Ok(state)
    }

    pub fn media_dir(&self) -> PathBuf {
        self.data_dir.join("media")
    }
    pub fn thumbs_dir(&self) -> PathBuf {
        self.data_dir.join("thumbs")
    }
    pub fn presets_dir(&self) -> PathBuf {
        self.data_dir.join("presets")
    }
    pub fn graphs_dir(&self) -> PathBuf {
        self.data_dir.join("graphs")
    }
    pub fn projects_dir(&self) -> PathBuf {
        self.data_dir.join("projects")
    }
    pub fn exports_dir(&self) -> PathBuf {
        self.data_dir.join("exports")
    }
    pub fn prerender_dir(&self) -> PathBuf {
        self.data_dir.join("prerender")
    }
    pub fn downloads_dir(&self) -> PathBuf {
        self.data_dir.join("downloads")
    }
    pub fn tools_dir(&self) -> PathBuf {
        self.data_dir.join("tools")
    }

    pub fn asset(&self, id: &str) -> Option<MediaAsset> {
        self.media
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|m| m.id == id).cloned())
    }

    pub fn save_media_index(&self) -> anyhow::Result<()> {
        let list = self.media.lock().map_err(|_| anyhow::anyhow!("media lock"))?;
        let data = serde_json::to_vec_pretty(&*list)?;
        fs::write(self.data_dir.join("media.json"), data)?;
        Ok(())
    }

    fn load_media_index(data_dir: &Path) -> Vec<MediaAsset> {
        let path = data_dir.join("media.json");
        let Ok(bytes) = fs::read(&path) else {
            return Vec::new();
        };
        serde_json::from_slice::<Vec<MediaAsset>>(&bytes).unwrap_or_default()
    }

    fn seed_demo_assets(&self) -> anyhow::Result<()> {
        let demo_dir = self.data_dir.join("demo");
        let mut defs: Vec<(MediaAsset, &[u8], &str)> = Vec::new();

        let stock_meta = [
            ("stock-mountain", "Mountain Sunrise.jpg", "mountain.jpg", STOCK_IMAGES[0].1),
            ("stock-neon", "Neon Alley.jpg", "neon.jpg", STOCK_IMAGES[1].1),
            ("stock-desert", "Desert Dunes.jpg", "desert.jpg", STOCK_IMAGES[2].1),
            ("stock-ocean", "Ocean Cliffs.jpg", "ocean.jpg", STOCK_IMAGES[3].1),
            ("stock-forest", "Autumn Road.jpg", "forest.jpg", STOCK_IMAGES[4].1),
        ];
        for (id, name, file, bytes) in stock_meta {
            defs.push((
                MediaAsset {
                    id: id.to_string(),
                    name: name.to_string(),
                    path: String::new(),
                    kind: "image".to_string(),
                    duration: 5.0,
                    width: 1392,
                    height: 752,
                    has_audio: false,
                    size: bytes.len() as u64,
                    ext: "jpg".to_string(),
                    demo: true,
                    folder: None,
                },
                bytes,
                file,
            ));
        }

        defs.push((
            MediaAsset {
                id: "demo-ocean-escape".to_string(),
                name: "Ocean Escape.mp4".to_string(),
                path: String::new(),
                kind: "video".to_string(),
                duration: 12.0,
                width: 1280,
                height: 720,
                has_audio: false,
                size: DEMO_OCEAN.len() as u64,
                ext: "mp4".to_string(),
                demo: true,
                folder: None,
            },
            DEMO_OCEAN,
            "ocean_escape.mp4",
        ));
        defs.push((
            MediaAsset {
                id: "demo-forest-dream".to_string(),
                name: "Forest Dream.mp4".to_string(),
                path: String::new(),
                kind: "video".to_string(),
                duration: 8.0,
                width: 1280,
                height: 720,
                has_audio: false,
                size: DEMO_FOREST.len() as u64,
                ext: "mp4".to_string(),
                demo: true,
                folder: None,
            },
            DEMO_FOREST,
            "forest_dream.mp4",
        ));
        defs.push((
            MediaAsset {
                id: "demo-pulse-120".to_string(),
                name: "Pulse 120.m4a".to_string(),
                path: String::new(),
                kind: "audio".to_string(),
                duration: 16.0,
                width: 0,
                height: 0,
                has_audio: true,
                size: DEMO_PULSE.len() as u64,
                ext: "m4a".to_string(),
                demo: true,
                folder: None,
            },
            DEMO_PULSE,
            "pulse_120.m4a",
        ));
        defs.push((
            MediaAsset {
                id: "demo-night-drive".to_string(),
                name: "Night Drive.m4a".to_string(),
                path: String::new(),
                kind: "audio".to_string(),
                duration: 18.0,
                width: 0,
                height: 0,
                has_audio: true,
                size: DEMO_NIGHT.len() as u64,
                ext: "m4a".to_string(),
                demo: true,
                folder: None,
            },
            DEMO_NIGHT,
            "night_drive.m4a",
        ));

        let mut list = self.media.lock().map_err(|_| anyhow::anyhow!("media lock"))?;
        for (mut asset, bytes, file) in defs {
            let file_path = demo_dir.join(file);
            // Built-in stock images are always refreshed so existing data folders
            // pick up corrected files; demo videos/audio are written once.
            let is_stock = asset.id.starts_with("stock-");
            if is_stock || !file_path.exists() {
                fs::write(&file_path, bytes).with_context(|| format!("write demo asset {file}"))?;
            }
            asset.path = fs::canonicalize(&file_path)
                .unwrap_or(file_path)
                .to_string_lossy()
                .to_string();
            asset.size = fs::metadata(&asset.path).map(|m| m.len()).unwrap_or(asset.size);
            if !list.iter().any(|m| m.id == asset.id) {
                list.push(asset);
            }
        }
        Ok(())
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// True when `dir` holds (or has started to hold) a Pulse Studio library.
fn is_library_dir(dir: &Path) -> bool {
    ["media.json", "settings.json", "recents.json", "projects", "media", "exports"]
        .iter()
        .any(|name| dir.join(name).exists())
}

/// Pick the default library folder: the new `Pulse Studio` folder for fresh
/// installs, but keep using an existing legacy `CutFlow Studio` folder (from
/// versions before the rename) so projects and media stay available.
fn pick_data_dir(base: &Path) -> PathBuf {
    let fresh = base.join("Pulse Studio");
    let legacy = base.join("CutFlow Studio");
    if !is_library_dir(&fresh) && is_library_dir(&legacy) {
        legacy
    } else {
        fresh
    }
}

pub fn default_data_dir() -> PathBuf {
    // PULSE_DATA_DIR is the current override; CUTFLOW_DATA_DIR is kept for
    // existing scripts and shortcuts.
    for key in ["PULSE_DATA_DIR", "CUTFLOW_DATA_DIR"] {
        if let Ok(custom) = std::env::var(key) {
            if !custom.trim().is_empty() {
                return PathBuf::from(custom);
            }
        }
    }
    if let Some(dirs) = directories::UserDirs::new() {
        let base = dirs
            .video_dir()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| dirs.home_dir().to_path_buf());
        return pick_data_dir(&base);
    }
    PathBuf::from(".pulse-data")
}

#[cfg(test)]
mod tests {
    use super::pick_data_dir;

    #[test]
    fn default_data_folder_uses_new_name_and_reuses_existing_legacy_library() {
        let base = std::env::temp_dir().join(format!("pulse-data-dir-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).expect("temp base");
        // Fresh install: new folder name.
        assert_eq!(pick_data_dir(&base), base.join("Pulse Studio"));
        // Legacy library present: keep using it so existing projects stay visible.
        std::fs::create_dir_all(base.join("CutFlow Studio").join("projects")).expect("legacy dir");
        assert_eq!(pick_data_dir(&base), base.join("CutFlow Studio"));
        // An empty Pulse Studio folder does not hide the legacy library.
        std::fs::create_dir_all(base.join("Pulse Studio")).expect("empty new dir");
        assert_eq!(pick_data_dir(&base), base.join("CutFlow Studio"));
        // Once the new folder holds a library, it wins over the legacy folder.
        std::fs::write(base.join("Pulse Studio").join("media.json"), "[]").expect("new media index");
        assert_eq!(pick_data_dir(&base), base.join("Pulse Studio"));
        let _ = std::fs::remove_dir_all(&base);
    }
}
