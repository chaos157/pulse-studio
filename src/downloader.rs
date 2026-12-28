//! Media downloader: fetches YouTube and TikTok links into the media pool.
//!
//! The heavy lifting is done by yt-dlp (bundled on first use into
//! `<data_dir>/tools`, or found on PATH) with FFmpeg for merging and format
//! conversion. The app only accepts YouTube and TikTok hosts.
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path as AxPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::media::{api_error, ffmpeg_bin, import_media_file, quiet_command};
use crate::state::{AppState, DownloadJob};

/// Video containers offered in the downloader.
pub const VIDEO_FORMATS: &[&str] = &["mp4", "mkv", "webm", "mov"];
/// Audio formats offered in the downloader (all formats yt-dlp can convert to).
pub const AUDIO_FORMATS: &[&str] = &["mp3", "m4a", "aac", "alac", "flac", "wav", "opus", "vorbis"];

/// Links are limited to these sites and their subdomains.
const ALLOWED_SITES: &[&str] = &["youtube.com", "youtu.be", "tiktok.com"];

pub fn is_audio_format(format: &str) -> bool {
    AUDIO_FORMATS.contains(&format)
}

pub fn is_video_format(format: &str) -> bool {
    VIDEO_FORMATS.contains(&format)
}

/// File extension yt-dlp writes for a chosen format.
pub fn output_ext(format: &str) -> &str {
    match format {
        "aac" | "alac" => "m4a",
        "vorbis" => "ogg",
        other => other,
    }
}

fn allowed_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    ALLOWED_SITES
        .iter()
        .any(|site| h == *site || h.ends_with(&format!(".{site}")))
}

/// Accept only http(s) links on YouTube or TikTok hosts.
pub fn validate_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    if url.is_empty() {
        return Err("Paste a YouTube or TikTok link first.".to_string());
    }
    if url.len() > 2048 {
        return Err("That link is too long.".to_string());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("The link contains spaces or control characters.".to_string());
    }
    let Some((scheme, rest)) = url.split_once("://") else {
        return Err("The link must start with https://".to_string());
    };
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("Only http and https links work.".to_string());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("").to_ascii_lowercase();
    if host.is_empty() || !allowed_host(&host) {
        return Err("Only YouTube and TikTok links are supported.".to_string());
    }
    Ok(url.to_string())
}

pub fn site_name(url: &str) -> &'static str {
    if url.to_ascii_lowercase().contains("tiktok") {
        "TikTok"
    } else {
        "YouTube"
    }
}

/// Turn a video title into a safe file name stem for every platform.
pub fn safe_stem(title: &str) -> String {
    let mut out = String::new();
    for c in title.chars() {
        if c.is_control() {
            continue;
        }
        if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push(' ');
        } else {
            out.push(c);
        }
    }
    let cleaned = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c == ' ');
    let stem: String = trimmed.chars().take(80).collect();
    if stem.trim().is_empty() {
        "Download".to_string()
    } else {
        stem.trim().to_string()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoQuality {
    pub height: u32,
    pub fps: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioQuality {
    pub abr: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub url: String,
    pub site: String,
    pub title: String,
    pub uploader: String,
    pub duration: f64,
    pub thumbnail: Option<String>,
    pub video_qualities: Vec<VideoQuality>,
    pub audio_qualities: Vec<AudioQuality>,
}

/// Reduce a yt-dlp `-J` document to the title and the qualities it offers.
pub fn summarize_info(url: &str, value: &Value) -> Result<MediaInfo, String> {
    if value.get("title").and_then(|v| v.as_str()).is_none()
        && value.get("formats").and_then(|v| v.as_array()).is_none()
    {
        return Err("yt-dlp did not return any media information for this link.".to_string());
    }
    let title = value
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled".to_string());
    let uploader = value
        .get("uploader")
        .or_else(|| value.get("channel"))
        .or_else(|| value.get("creator"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let duration = value.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let thumbnail = value
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut heights: HashMap<u32, u32> = HashMap::new();
    let mut abrs: Vec<u32> = Vec::new();
    for f in value
        .get("formats")
        .and_then(|v| v.as_array())
        .map(|v| v.as_slice())
        .unwrap_or(&[])
    {
        if let Some(protocol) = f.get("protocol").and_then(|v| v.as_str()) {
            if protocol.starts_with("mhtml") {
                continue;
            }
        }
        let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
        let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
        let has_video = !vcodec.is_empty() && vcodec != "none";
        let has_audio = !acodec.is_empty() && acodec != "none";
        if has_video {
            if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                if h >= 144 {
                    let h = h as u32;
                    let fps = f.get("fps").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as u32;
                    heights
                        .entry(h)
                        .and_modify(|best| {
                            if fps > *best {
                                *best = fps;
                            }
                        })
                        .or_insert(fps);
                }
            }
        } else if has_audio {
            if let Some(a) = f.get("abr").and_then(|v| v.as_f64()) {
                if a > 0.0 {
                    abrs.push(a.round() as u32);
                }
            }
        }
    }
    let mut video_qualities: Vec<VideoQuality> = heights
        .into_iter()
        .map(|(height, fps)| VideoQuality {
            height,
            fps: if fps > 0 { Some(fps) } else { None },
        })
        .collect();
    video_qualities.sort_by(|a, b| b.height.cmp(&a.height));

    abrs.sort_unstable_by(|a, b| b.cmp(a));
    abrs.dedup();
    // Nearby bitrates (for example 130 and 129 kbps) are the same quality tier.
    let mut audio_qualities: Vec<AudioQuality> = Vec::new();
    let mut last = 0u32;
    for abr in abrs {
        if last == 0 || last - abr >= 8 {
            audio_qualities.push(AudioQuality { abr });
            last = abr;
        }
    }

    Ok(MediaInfo {
        url: url.to_string(),
        site: site_name(url).to_string(),
        title,
        uploader,
        duration,
        thumbnail,
        video_qualities,
        audio_qualities,
    })
}

/// What the user picked: a format (mp4, mp3, ...) and an optional quality cap
/// (a height in pixels for video, kbps for audio, or "best").
#[derive(Debug, Clone, Deserialize)]
pub struct DownloadSpec {
    pub url: String,
    pub format: String,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub title: Option<String>,
}

/// Build the yt-dlp command line (without the program name) for a download.
pub fn build_download_args(spec: &DownloadSpec, out_path: &Path, ffmpeg_dir: Option<&Path>) -> Result<Vec<String>, String> {
    let format = spec.format.trim().to_ascii_lowercase();
    if !is_video_format(&format) && !is_audio_format(&format) {
        return Err(format!("Unknown format: {}", spec.format));
    }
    let url = validate_url(&spec.url)?;
    let quality = spec.quality.trim().to_ascii_lowercase();
    let limit: Option<u32> = if quality.is_empty() || quality == "best" {
        None
    } else {
        Some(
            quality
                .parse::<u32>()
                .map_err(|_| "Unknown quality option.".to_string())?,
        )
    };

    let mut args: Vec<String> = [
        "--no-playlist",
        "--newline",
        "--no-warnings",
        "--progress",
        "--socket-timeout",
        "20",
        "--retries",
        "3",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if let Some(dir) = ffmpeg_dir {
        args.push("--ffmpeg-location".to_string());
        args.push(dir.to_string_lossy().to_string());
    }
    args.push("-o".to_string());
    args.push(out_path.to_string_lossy().to_string());

    if is_audio_format(&format) {
        let selector = match limit {
            None => "ba/b".to_string(),
            // TikTok has no audio-only streams: fall back to the capped
            // combined stream before the uncapped one, so the cap still counts.
            Some(kbps) => format!("ba[abr<={kbps}]/b[abr<={kbps}]/ba/b"),
        };
        // Lossy targets honour the chosen bitrate cap; lossless targets keep
        // the best quality and the cap only picks the source stream.
        let lossy = matches!(format.as_str(), "mp3" | "m4a" | "aac" | "opus" | "vorbis");
        let audio_quality = match (limit, lossy) {
            (Some(kbps), true) => format!("{kbps}K"),
            _ => "0".to_string(),
        };
        args.extend(
            [
                "-f",
                &selector,
                "-x",
                "--audio-format",
                &format,
                "--audio-quality",
                &audio_quality,
            ]
            .iter()
            .map(|s| s.to_string()),
        );
    } else {
        let cap = match limit {
            None => String::new(),
            Some(h) => format!("[height<={h}]"),
        };
        let selector = match format.as_str() {
            "mp4" => format!("bv*[ext=mp4]{cap}+ba[ext=m4a]/bv*{cap}+ba/b{cap}/b{cap}"),
            // The MOV muxer rejects AV1 and VP9 streams, so prefer H.264.
            "mov" => format!(
                "bv*[ext=mp4][vcodec^=avc1]{cap}+ba[ext=m4a]/bv*[vcodec^=avc1]{cap}+ba/b{cap}/b{cap}"
            ),
            "webm" => format!("bv*[ext=webm]{cap}+ba[ext=webm]/bv*{cap}+ba/b{cap}/b{cap}"),
            _ => format!("bv*{cap}+ba/b{cap}/b{cap}"),
        };
        args.extend(["-f".to_string(), selector]);
        if format == "webm" {
            // Prefer WebM streams directly; only re-encode other sources (for
            // example TikTok MP4 files) when the target container needs it.
            args.extend(["--recode-video".to_string(), "webm".to_string()]);
        } else {
            args.extend([
                "--merge-output-format".to_string(),
                format.clone(),
                "--remux-video".to_string(),
                format.clone(),
            ]);
        }
    }
    args.push(url);
    Ok(args)
}

/// Read a yt-dlp progress percentage from a stdout line.
pub fn parse_progress(line: &str) -> Option<f64> {
    let idx = line.find('%')?;
    let before = &line[..idx];
    let start = before
        .rfind(|c: char| !(c.is_ascii_digit() || c == '.'))
        .map(|i| i + 1)
        .unwrap_or(0);
    before[start..].trim().parse::<f64>().ok()
}

/// Human stage text for the post-processing lines yt-dlp prints.
pub fn line_stage(line: &str) -> Option<&'static str> {
    let l = line.trim_start();
    if l.starts_with("[Merger]") {
        Some("Merging video and audio…")
    } else if l.starts_with("[ExtractAudio]") {
        Some("Converting audio…")
    } else if l.starts_with("[VideoRemuxer]") || l.starts_with("[VideoConvertor]") {
        Some("Converting format…")
    } else if l.starts_with("[download] Destination:") {
        Some("Downloading…")
    } else {
        None
    }
}

/// Extract the most useful error line from yt-dlp output.
pub fn pick_error(stdout_lines: &[String], stderr_lines: &[String]) -> Option<String> {
    for line in stdout_lines.iter().chain(stderr_lines.iter()) {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("ERROR:") {
            let msg = rest.trim();
            if !msg.is_empty() {
                return Some(msg.chars().take(400).collect());
            }
        }
    }
    stderr_lines
        .iter()
        .rev()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(400).collect())
}

/// Download URL for the yt-dlp single-file build for this platform.
pub fn ytdlp_download_url() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    }
    #[cfg(target_os = "macos")]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64"
    }
    #[cfg(all(target_os = "linux", not(target_arch = "aarch64")))]
    {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    }
}

/// `<data_dir>/tools/yt-dlp[.exe]`
pub fn ytdlp_file(state: &AppState) -> PathBuf {
    state
        .tools_dir()
        .join(format!("yt-dlp{}", std::env::consts::EXE_SUFFIX))
}

fn tool_works(path: &Path) -> bool {
    quiet_command(&path.to_string_lossy())
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn download_file(url: &str, dest: &Path) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .build();
    let resp = agent
        .get(url)
        .set("User-Agent", "Pulse-Studio")
        .call()
        .map_err(|e| format!("Could not download yt-dlp: {e}"))?;
    let expected = resp
        .header("Content-Length")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let mut reader = resp.into_reader();
    let mut file = std::fs::File::create(dest)
        .map_err(|e| format!("Could not save yt-dlp to {}: {e}", dest.display()))?;
    let copied = std::io::copy(&mut reader, &mut file)
        .map_err(|e| format!("Could not save yt-dlp: {e}"))?;
    if copied < 1024 || (expected > 0 && copied != expected) {
        let _ = std::fs::remove_file(dest);
        return Err("The yt-dlp download was incomplete. Check your internet connection and try again.".to_string());
    }
    Ok(())
}

/// Find yt-dlp: `YTDLP_PATH`, then the app tools folder, then PATH. When none
/// is found, download the official single-file build once into the tools
/// folder so YouTube and TikTok downloads work without extra setup.
pub fn ensure_ytdlp(state: &AppState) -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("YTDLP_PATH") {
        let custom = custom.trim();
        if !custom.is_empty() {
            return Ok(PathBuf::from(custom));
        }
    }
    let local = ytdlp_file(state);
    if tool_works(&local) {
        return Ok(local);
    }
    if tool_works(Path::new("yt-dlp")) {
        return Ok(PathBuf::from("yt-dlp"));
    }
    let dir = state.tools_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create the tools folder {}: {e}", dir.display()))?;
    let tmp = dir.join(format!("yt-dlp.download-{}", std::process::id()));
    download_file(ytdlp_download_url(), &tmp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    if !tool_works(&tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err("The downloaded yt-dlp tool could not start on this system.".to_string());
    }
    if local.exists() {
        let _ = std::fs::remove_file(&local);
    }
    std::fs::rename(&tmp, &local).map_err(|e| format!("Could not install yt-dlp: {e}"))?;
    Ok(local)
}

fn run_info(tool: &Path, url: &str) -> Result<Value, String> {
    let output = quiet_command(&tool.to_string_lossy())
        .args(["-J", "--no-playlist", "--no-warnings", "--socket-timeout", "15"])
        .arg(url)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start yt-dlp: {e}"))?;
    if !output.status.success() {
        let stdout: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(|l| l.to_string())
            .collect();
        let stderr: Vec<String> = String::from_utf8_lossy(&output.stderr)
            .lines()
            .map(|l| l.to_string())
            .collect();
        let msg = pick_error(&stdout, &stderr).unwrap_or_else(|| "The link could not be read.".to_string());
        return Err(format!("The link could not be read: {msg}"));
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Bad yt-dlp output: {e}"))
}

fn run_title(tool: &Path, url: &str) -> Option<String> {
    let output = quiet_command(&tool.to_string_lossy())
        .args([
            "--skip-download",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "--print",
            "%(title)s",
        ])
        .arg(url)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let title = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

fn update_job(state: &AppState, id: &str, f: impl FnOnce(&mut DownloadJob)) {
    if let Ok(mut map) = state.downloads.lock() {
        if let Some(job) = map.get_mut(id) {
            f(job);
        }
    }
}

fn fail_job(state: &AppState, id: &str, message: String) {
    update_job(state, id, |job| {
        job.state = "error".to_string();
        job.error = Some(message.clone());
        job.message = message;
    });
}

fn ffmpeg_dir() -> Option<PathBuf> {
    let bin = ffmpeg_bin();
    let path = PathBuf::from(&bin);
    if path.is_file() {
        path.parent().map(|p| p.to_path_buf())
    } else {
        None
    }
}

/// Remove every temporary file a job wrote into the downloads folder.
fn clean_job_files(dir: &Path, job_id: &str) {
    let prefix = format!("{job_id}.");
    if let Ok(rd) = std::fs::read_dir(dir) {
        for entry in rd.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// Run one download job to the end: yt-dlp, then import into the media pool.
/// Called from `spawn_blocking`, so plain blocking calls are fine here.
fn execute_download(state: &Arc<AppState>, job_id: &str, spec: DownloadSpec) {
    let tool = match ensure_ytdlp(state) {
        Ok(t) => t,
        Err(e) => {
            fail_job(state, job_id, e);
            return;
        }
    };
    update_job(state, job_id, |job| job.stage = "Downloading…".to_string());

    let format = spec.format.trim().to_ascii_lowercase();
    let ext = output_ext(&format).to_string();
    let out_path = state.downloads_dir().join(format!("{job_id}.{ext}"));
    let ffdir = ffmpeg_dir();
    let args = match build_download_args(&spec, &out_path, ffdir.as_deref()) {
        Ok(a) => a,
        Err(e) => {
            fail_job(state, job_id, e);
            return;
        }
    };

    let mut child = match quiet_command(&tool.to_string_lossy())
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            fail_job(state, job_id, format!("Could not start yt-dlp: {e}"));
            return;
        }
    };

    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || {
            let mut lines: Vec<String> = Vec::new();
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let line = line.trim_end().to_string();
                if line.is_empty() {
                    continue;
                }
                lines.push(line);
                if lines.len() > 60 {
                    lines.remove(0);
                }
            }
            lines
        })
    });

    let mut stdout_lines: Vec<String> = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(stage) = line_stage(&line) {
                update_job(state, job_id, |job| job.stage = stage.to_string());
            }
            if let Some(pct) = parse_progress(&line) {
                let pct = pct.clamp(0.0, 100.0);
                update_job(state, job_id, |job| {
                    job.progress = pct;
                    job.stage = "Downloading…".to_string();
                    job.message = format!("Downloading… {pct:.0}%");
                });
            }
            if line.trim_start().starts_with("ERROR:") {
                stdout_lines.push(line);
            }
        }
    }
    let stderr_lines = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let status = match child.wait() {
        Ok(s) => s,
        Err(e) => {
            clean_job_files(&state.downloads_dir(), job_id);
            fail_job(state, job_id, format!("Could not wait for yt-dlp: {e}"));
            return;
        }
    };
    if !status.success() {
        let msg = pick_error(&stdout_lines, &stderr_lines)
            .unwrap_or_else(|| format!("yt-dlp exited with {status}"));
        clean_job_files(&state.downloads_dir(), job_id);
        fail_job(state, job_id, format!("Download failed: {msg}"));
        return;
    }

    // yt-dlp can pick a different container for a few formats; if the exact
    // file is missing, accept the single file matching the job id.
    let mut produced = out_path.clone();
    if !produced.is_file() {
        let prefix = format!("{job_id}.");
        let found = std::fs::read_dir(state.downloads_dir()).ok().and_then(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .find(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.starts_with(&prefix) && !n.ends_with(".part"))
                        .unwrap_or(false)
                })
        });
        match found {
            Some(p) => produced = p,
            None => {
                clean_job_files(&state.downloads_dir(), job_id);
                fail_job(
                    state,
                    job_id,
                    "Download failed: yt-dlp finished but did not create a file.".to_string(),
                );
                return;
            }
        }
    }

    let title = spec
        .title
        .as_deref()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .or_else(|| run_title(&tool, &spec.url))
        .unwrap_or_else(|| "Download".to_string());
    update_job(state, job_id, |job| {
        job.stage = "Adding to Media Pool…".to_string();
        job.title = Some(title.clone());
        job.message = "Adding to Media Pool…".to_string();
    });

    let file_ext = produced
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or(&ext)
        .to_string();
    let asset_name = format!("{}.{file_ext}", safe_stem(&title));
    let imported = import_media_file(state, &produced, &asset_name, None);
    clean_job_files(&state.downloads_dir(), job_id);
    match imported {
        Ok(asset) => update_job(state, job_id, |job| {
            job.state = "done".to_string();
            job.progress = 100.0;
            job.stage = "Done".to_string();
            job.message = format!("Added “{}” to the Media Pool.", asset.name);
            job.title = Some(title.clone());
            job.asset = Some(asset);
        }),
        Err(e) => fail_job(state, job_id, format!("The file downloaded but could not be added: {e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct InfoBody {
    pub url: String,
}

pub async fn info(
    State(state): State<Arc<AppState>>,
    Json(body): Json<InfoBody>,
) -> Response {
    let url = match validate_url(&body.url) {
        Ok(u) => u,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let state2 = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<MediaInfo, String> {
        let tool = ensure_ytdlp(&state2)?;
        let value = run_info(&tool, &url)?;
        summarize_info(&url, &value)
    })
    .await;
    match result {
        Ok(Ok(info)) => Json(json!({ "info": info })).into_response(),
        Ok(Err(e)) => api_error(StatusCode::BAD_REQUEST, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Reading the link failed: {e}")),
    }
}

pub async fn start_download(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DownloadSpec>,
) -> Response {
    let url = match validate_url(&body.url) {
        Ok(u) => u,
        Err(e) => return api_error(StatusCode::BAD_REQUEST, e),
    };
    let format = body.format.trim().to_ascii_lowercase();
    if !is_video_format(&format) && !is_audio_format(&format) {
        return api_error(StatusCode::BAD_REQUEST, format!("Unknown format: {}", body.format));
    }
    let spec = DownloadSpec {
        url: url.clone(),
        format,
        quality: body.quality.trim().to_string(),
        title: body.title.clone(),
    };
    if let Err(e) = build_download_args(&spec, Path::new("out"), None) {
        return api_error(StatusCode::BAD_REQUEST, e);
    }
    let job_id = Uuid::new_v4().simple().to_string();
    {
        let Ok(mut map) = state.downloads.lock() else {
            return api_error(StatusCode::INTERNAL_SERVER_ERROR, "Download list unavailable.");
        };
        map.insert(
            job_id.clone(),
            DownloadJob {
                id: job_id.clone(),
                state: "running".to_string(),
                stage: "Preparing downloader…".to_string(),
                progress: 0.0,
                message: "Preparing downloader…".to_string(),
                title: spec.title.clone().filter(|t| !t.trim().is_empty()),
                error: None,
                asset: None,
            },
        );
        // Keep the list small: drop finished jobs beyond the newest 40.
        if map.len() > 60 {
            let mut finished: Vec<String> = map
                .iter()
                .filter(|(_, j)| j.state != "running")
                .map(|(k, _)| k.clone())
                .collect();
            finished.sort();
            for key in finished.into_iter().take(map.len().saturating_sub(40)) {
                map.remove(&key);
            }
        }
    }
    let state2 = state.clone();
    let job2 = job_id.clone();
    tokio::task::spawn_blocking(move || execute_download(&state2, &job2, spec));
    Json(json!({ "jobId": job_id })).into_response()
}

pub async fn download_status(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Response {
    let job = state
        .downloads
        .lock()
        .ok()
        .and_then(|map| map.get(&id).cloned());
    match job {
        Some(job) => Json(json!({ "job": job })).into_response(),
        None => api_error(StatusCode::NOT_FOUND, "Download job not found."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_validation_accepts_youtube_and_tiktok_and_rejects_other_sites() {
        for ok in [
            "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "https://youtu.be/jNQXAC9IVRw",
            "https://m.youtube.com/shorts/abc123",
            "https://music.youtube.com/watch?v=abc",
            "https://www.tiktok.com/@tiktok/video/7106594312292453675",
            "https://vm.tiktok.com/ZMabcdef/",
            "  https://www.youtube.com/watch?v=abc  ",
        ] {
            assert!(validate_url(ok).is_ok(), "should accept {ok}");
        }
        for bad in [
            "",
            "youtube.com/watch?v=abc",
            "ftp://youtube.com/watch?v=abc",
            "https://vimeo.com/12345",
            "https://youtube.com.evil.example/watch?v=abc",
            "https://www.youtube.com@evil.example/watch?v=abc",
            "https://evil.example/?u=https://youtube.com/",
            "https://www.youtube.com/watch?v=a b",
        ] {
            assert!(validate_url(bad).is_err(), "should reject {bad}");
        }
    }

    #[test]
    fn format_lists_cover_video_and_audio_and_map_output_extensions() {
        for f in ["mp4", "mkv", "webm", "mov"] {
            assert!(is_video_format(f), "{f} is video");
            assert!(!is_audio_format(f), "{f} is not audio");
        }
        for f in ["mp3", "m4a", "aac", "alac", "flac", "wav", "opus", "vorbis"] {
            assert!(is_audio_format(f), "{f} is audio");
            assert!(!is_video_format(f), "{f} is not video");
        }
        assert_eq!(output_ext("mp3"), "mp3");
        assert_eq!(output_ext("opus"), "opus");
        assert_eq!(output_ext("vorbis"), "ogg");
        assert_eq!(output_ext("alac"), "m4a");
        assert_eq!(output_ext("webm"), "webm");
    }

    #[test]
    fn summarize_info_lists_every_height_and_bitrate_once() {
        let raw: Value = serde_json::from_str(
            r#"{
              "title": "  Big Buck Bunny  ",
              "uploader": "Blender",
              "duration": 635.0,
              "thumbnail": "https://i.ytimg.com/vi/x/hq.jpg",
              "formats": [
                {"vcodec": "avc1", "acodec": "none", "height": 1080, "fps": 30, "abr": null, "protocol": "https"},
                {"vcodec": "vp9", "acodec": "none", "height": 1080, "fps": 60, "protocol": "https"},
                {"vcodec": "avc1", "acodec": "none", "height": 720, "fps": 30, "protocol": "https"},
                {"vcodec": "avc1", "acodec": "none", "height": 144, "protocol": "https"},
                {"vcodec": "none", "acodec": "opus", "abr": 129.48, "protocol": "https"},
                {"vcodec": "none", "acodec": "mp4a", "abr": 129.43, "protocol": "https"},
                {"vcodec": "none", "acodec": "opus", "abr": 65.81, "protocol": "https"},
                {"vcodec": "none", "acodec": "mp4a", "abr": 49.87, "protocol": "https"},
                {"vcodec": "none", "acodec": "none", "protocol": "mhtml"},
                {"vcodec": "avc1", "acodec": "mp4a", "height": 480, "fps": 29.97, "protocol": "https"}
              ]
            }"#,
        )
        .unwrap();
        let info = summarize_info("https://www.youtube.com/watch?v=abc", &raw).unwrap();
        assert_eq!(info.title, "Big Buck Bunny");
        assert_eq!(info.uploader, "Blender");
        assert_eq!(info.site, "YouTube");
        assert_eq!(info.duration, 635.0);
        let heights: Vec<(u32, Option<u32>)> = info
            .video_qualities
            .iter()
            .map(|q| (q.height, q.fps))
            .collect();
        assert_eq!(
            heights,
            vec![(1080, Some(60)), (720, Some(30)), (480, Some(30)), (144, None)]
        );
        let abrs: Vec<u32> = info.audio_qualities.iter().map(|q| q.abr).collect();
        assert_eq!(abrs, vec![129, 66, 50]);
        assert_eq!(info.thumbnail.as_deref(), Some("https://i.ytimg.com/vi/x/hq.jpg"));
    }

    #[test]
    fn summarize_info_reports_tiktok_site() {
        let raw: Value = serde_json::from_str(r#"{"title":"Clip","formats":[{"vcodec":"h264","acodec":"aac","height":720,"fps":30}]}"#).unwrap();
        let info = summarize_info("https://www.tiktok.com/@x/video/1", &raw).unwrap();
        assert_eq!(info.site, "TikTok");
        assert_eq!(info.video_qualities.len(), 1);
        assert!(info.audio_qualities.is_empty());
        assert!(summarize_info("https://youtu.be/x", &json!({})).is_err());
    }

    fn spec(url: &str, format: &str, quality: &str) -> DownloadSpec {
        DownloadSpec {
            url: url.to_string(),
            format: format.to_string(),
            quality: quality.to_string(),
            title: None,
        }
    }

    fn has_pair(args: &[String], a: &str, b: &str) -> bool {
        args.windows(2).any(|w| w[0] == a && w[1] == b)
    }

    #[test]
    fn video_args_merge_and_remux_into_the_chosen_container() {
        let args = build_download_args(
            &spec("https://youtu.be/abc", "mp4", "1080"),
            Path::new("/tmp/job.mp4"),
            Some(Path::new("/tmp/tools")),
        )
        .unwrap();
        assert!(has_pair(&args, "-o", "/tmp/job.mp4"));
        assert!(has_pair(&args, "--ffmpeg-location", "/tmp/tools"));
        let f = &args[args.iter().position(|a| a == "-f").unwrap() + 1];
        assert!(f.contains("bv*[ext=mp4][height<=1080]+ba[ext=m4a]"), "selector: {f}");
        assert!(f.contains("/b[height<=1080]"), "fallback: {f}");
        assert!(has_pair(&args, "--merge-output-format", "mp4"));
        assert!(has_pair(&args, "--remux-video", "mp4"));
        assert!(!args.iter().any(|a| a == "-x"));
        assert_eq!(args.last().unwrap(), "https://youtu.be/abc");
    }

    #[test]
    fn best_quality_has_no_height_cap_and_webm_prefers_webm_streams() {
        let args = build_download_args(
            &spec("https://www.youtube.com/watch?v=abc", "webm", "best"),
            Path::new("out.webm"),
            None,
        )
        .unwrap();
        let f = &args[args.iter().position(|a| a == "-f").unwrap() + 1];
        assert!(f.starts_with("bv*[ext=webm]+ba[ext=webm]"), "selector: {f}");
        assert!(!f.contains("height<="), "selector: {f}");
        assert!(has_pair(&args, "--recode-video", "webm"));
        assert!(!args.iter().any(|a| a == "--merge-output-format"));
        assert!(!args.iter().any(|a| a == "--ffmpeg-location"));
    }

    #[test]
    fn audio_args_extract_and_select_a_bitrate_cap() {
        let args = build_download_args(
            &spec("https://www.tiktok.com/@x/video/1", "mp3", "192"),
            Path::new("out.mp3"),
            None,
        )
        .unwrap();
        assert!(has_pair(&args, "-f", "ba[abr<=192]/b[abr<=192]/ba/b"));
        assert!(has_pair(&args, "--audio-quality", "192K"));
        assert!(args.iter().any(|a| a == "-x"));
        assert!(has_pair(&args, "--audio-format", "mp3"));
        assert!(args.iter().any(|a| a == "--no-playlist"));
        let best = build_download_args(
            &spec("https://youtu.be/abc", "opus", "best"),
            Path::new("out.opus"),
            None,
        )
        .unwrap();
        assert!(has_pair(&best, "-f", "ba/b"));
        assert!(has_pair(&best, "--audio-format", "opus"));
        assert!(has_pair(&best, "--audio-quality", "0"));
    }

    #[test]
    fn mov_prefers_h264_lossless_keeps_best_and_aac_saves_m4a() {
        let args = build_download_args(
            &spec("https://youtu.be/abc", "mov", "best"),
            Path::new("out.mov"),
            None,
        )
        .unwrap();
        let f = &args[args.iter().position(|a| a == "-f").unwrap() + 1];
        assert!(f.starts_with("bv*[ext=mp4][vcodec^=avc1]"), "selector: {f}");
        assert!(has_pair(&args, "--merge-output-format", "mov"));
        assert_eq!(output_ext("aac"), "m4a");
        assert_eq!(output_ext("alac"), "m4a");
        assert_eq!(output_ext("vorbis"), "ogg");
        let flac = build_download_args(
            &spec("https://youtu.be/abc", "flac", "64"),
            Path::new("out.flac"),
            None,
        )
        .unwrap();
        assert!(has_pair(&flac, "-f", "ba[abr<=64]/b[abr<=64]/ba/b"));
        assert!(has_pair(&flac, "--audio-quality", "0"));
    }

    #[test]
    fn failed_jobs_clean_their_temporary_files_only() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["job1.mp4", "job1.f140.m4a", "job1.temp.mov", "job2.mp4"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        clean_job_files(dir.path(), "job1");
        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        left.sort();
        assert_eq!(left, vec!["job2.mp4".to_string()]);
    }

    #[test]
    fn unknown_formats_and_bad_links_are_rejected() {
        assert!(build_download_args(&spec("https://youtu.be/abc", "exe", "best"), Path::new("o"), None).is_err());
        assert!(build_download_args(&spec("https://vimeo.com/1", "mp4", "best"), Path::new("o"), None).is_err());
        assert!(build_download_args(&spec("https://youtu.be/abc", "mp4", "ultra"), Path::new("o"), None).is_err());
    }

    #[test]
    fn progress_and_stage_lines_are_parsed() {
        assert_eq!(parse_progress("[download]  12.3% of 1.00MiB at 1.0MiB/s ETA 00:01"), Some(12.3));
        assert_eq!(parse_progress("[download] 100% of 5.00MiB in 00:03"), Some(100.0));
        assert_eq!(parse_progress("[Merger] Merging formats into \"out.mp4\""), None);
        assert_eq!(line_stage("[Merger] Merging formats into \"out.mp4\""), Some("Merging video and audio…"));
        assert_eq!(line_stage("[ExtractAudio] Destination: out.mp3"), Some("Converting audio…"));
        assert_eq!(line_stage("[VideoRemuxer] Remuxing video from webm to mp4"), Some("Converting format…"));
        assert_eq!(line_stage("[download] Destination: out.mp4"), Some("Downloading…"));
        assert_eq!(line_stage("[download]  12.3% of 1.00MiB"), None);
    }

    #[test]
    fn title_errors_are_cleaned_and_file_names_are_safe() {
        let err = pick_error(
            &["ERROR: [youtube] xyz: Video unavailable".to_string()],
            &[],
        );
        assert_eq!(err.as_deref(), Some("[youtube] xyz: Video unavailable"));
        let err2 = pick_error(&[], &["WARNING: something".to_string(), "ERROR: Private video".to_string()]);
        assert_eq!(err2.as_deref(), Some("Private video"));
        assert_eq!(safe_stem("A/B: \"C\" *D?  ."), "A B C D");
        assert_eq!(safe_stem("   "), "Download");
        assert_eq!(safe_stem("Frogs 🐸 clip").chars().count(), 12);
        assert_eq!(safe_stem(&"x".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn ytdlp_download_url_points_at_the_official_release() {
        let url = ytdlp_download_url();
        assert!(url.starts_with("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"), "{url}");
    }
}
