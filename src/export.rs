use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
#[cfg(not(target_os = "windows"))]
use std::process::Command;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path as AxPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::media::{api_error, ffmpeg_bin, quiet_command};
use crate::state::{AppState, ExportJob};

fn even(v: f64) -> u32 {
    let n = v.round().max(2.0) as u32;
    if n % 2 == 0 { n } else { n + 1 }
}

fn output_dimensions(project: &Value, resolution: &str) -> (u32, u32) {
    let pw = project
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(1920) as f64;
    let ph = project
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(1080) as f64;
    let aspect = (pw / ph.max(1.0)).clamp(0.2, 5.0);
    let long_edge = match resolution.trim().to_ascii_lowercase().as_str() {
        "2160p" | "4k" | "uhd" => 3840.0,
        "1440p" | "2k" | "qhd" => 2560.0,
        "1080p" | "full" => 1920.0,
        "480p" => 854.0,
        "360p" => 640.0,
        _ => 1280.0,
    };
    if pw >= ph {
        let w = even(long_edge);
        let h = even(long_edge / aspect);
        (w, h)
    } else {
        let h = even(long_edge);
        let w = even(long_edge * aspect);
        (w, h)
    }
}

/// Export quality choices sent by the export dialog. Every value is whitelisted
/// so a request can never inject arbitrary FFmpeg arguments.
#[derive(Debug, Clone)]
struct ExportOptions {
    resolution: String,
    fps: u32,
    codec: String, // "h264" | "hevc"
    preset: String,
    crf: u32,
    audio_bitrate: String,
    prerender: Option<PrerenderSpec>,
}

/// Frames rendered in the browser for this export (kinetic text, compound
/// clips, Motion Tile and preview-only effects). `clips` maps a clip id to its
/// folder key inside `<data>/prerender/<token>`.
#[derive(Debug, Clone, Default)]
struct PrerenderSpec {
    token: String,
    clips: HashMap<String, String>,
}

fn valid_prerender_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= 96 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl ExportOptions {
    fn from_json(options: &Value) -> Self {
        let res_raw = s(options, "resolution").trim().to_ascii_lowercase();
        let resolution = match res_raw.as_str() {
            "360p" | "480p" | "720p" | "1080p" | "1440p" | "2k" | "qhd" | "2160p" | "4k" | "uhd" => res_raw,
            _ => "720p".to_string(),
        };
        let fps = options
            .get("fps")
            .and_then(|v| v.as_u64())
            .unwrap_or(30)
            .clamp(12, 60) as u32;
        let codec = match s(options, "codec").trim().to_ascii_lowercase().as_str() {
            "hevc" | "h265" | "h.265" => "hevc".to_string(),
            _ => "h264".to_string(),
        };
        let speed_preset = match s(options, "speed").trim().to_ascii_lowercase().as_str() {
            "balanced" | "medium" => "medium",
            "compact" | "small" | "slow" => "slow",
            _ => "veryfast",
        };
        let raw_preset = s(options, "preset").trim().to_ascii_lowercase();
        let preset = if [
            "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow",
        ]
        .contains(&raw_preset.as_str())
        {
            raw_preset
        } else {
            speed_preset.to_string()
        };
        let quality = s(options, "quality").trim().to_ascii_lowercase();
        let mut crf = match quality.as_str() {
            "tiny" => 32u32,
            "draft" => 28,
            "low" => 26,
            "standard" => 23,
            "good" => 21,
            "veryhigh" | "very-high" => 16,
            "master" => 14,
            "max" | "maximum" => 10,
            "custom" => 18,
            _ => 18,
        };
        if let Some(c) = options.get("crf").and_then(|v| v.as_u64()) {
            crf = c.min(51) as u32;
        }
        let bitrate_raw = s(options, "audioBitrate").trim().to_ascii_lowercase();
        let audio_bitrate = match bitrate_raw.as_str() {
            "96k" | "128k" | "160k" | "192k" | "256k" | "320k" => bitrate_raw,
            _ => "192k".to_string(),
        };
        let prerender = options.get("prerender").and_then(|p| {
            let token = s(p, "token");
            if token.len() < 8 || token.len() > 64 || !valid_prerender_key(&token) {
                return None;
            }
            let mut clips = HashMap::new();
            if let Some(map) = p.get("clips").and_then(|c| c.as_object()) {
                for (clip_id, key) in map {
                    let key = key.as_str().unwrap_or("");
                    if !clip_id.is_empty() && valid_prerender_key(key) {
                        clips.insert(clip_id.clone(), key.to_string());
                    }
                }
            }
            Some(PrerenderSpec { token: token.to_string(), clips })
        });
        Self { resolution, fps, codec, preset, crf, audio_bitrate, prerender }
    }
}

/// Extra seconds a visual layer keeps showing its last frame after its media
/// runs out. Preview holds the last decoded frame at the end of a clip, so the
/// export must hold it too: without this tail an FFmpeg layer reaches EOF early
/// (source shorter than the clip, or the clip end falls between output frames),
/// `overlay` passes the dark canvas through, and the file flashes black before
/// the next back-to-back clip starts.
fn layer_tail_hold(dur: f64, source_left: f64, fps: u32) -> f64 {
    let shortage = (dur - source_left).max(0.0);
    (shortage + 1.0 + 2.0 / fps.max(1) as f64).min(120.0)
}

/// Pitch-preserving speed change for audio (the preview video element keeps
/// pitch when its playback rate changes).
fn atempo_chain(speed: f64) -> String {
    let mut v = speed.clamp(0.25, 4.0);
    if (v - 1.0).abs() <= 0.01 {
        return String::new();
    }
    let mut out = String::new();
    while v > 2.0 {
        out.push_str("atempo=2.0,");
        v /= 2.0;
    }
    while v < 0.5 {
        out.push_str("atempo=0.5,");
        v /= 0.5;
    }
    out.push_str(&format!("atempo={v:.4},"));
    out
}

fn num(v: &Value, key: &str, default: f64) -> f64 {
    v.get(key).and_then(|x| x.as_f64()).unwrap_or(default)
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

fn flag(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(default)
}

fn sanitize_color(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .trim_start_matches('#')
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .take(6)
        .collect();
    if cleaned.len() == 6 {
        cleaned
    } else {
        fallback.to_string()
    }
}

/// Escape a filesystem path for use inside an ffmpeg filter option.
fn filter_escape_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::new();
    for ch in raw.chars() {
        match ch {
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("\\'"),
            '[' => out.push_str("\\["),
            ']' => out.push_str("\\]"),
            ',' => out.push_str("\\,"),
            ';' => out.push_str("\\;"),
            _ => out.push(ch),
        }
    }
    out
}

fn sniff_image_format(path: &Path) -> Option<&'static str> {
    use std::io::Read;
    let mut file = File::open(path).ok()?;
    let mut buf = [0u8; 12];
    let n = file.read(&mut buf).ok()?;
    let b = &buf[..n];
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpeg");
    }
    if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("webp");
    }
    if b.starts_with(b"GIF8") {
        return Some("gif");
    }
    if b.starts_with(b"BM") {
        return Some("bmp");
    }
    None
}

fn image_extension_matches(path: &Path, fmt: &str) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match fmt {
        "jpeg" => matches!(ext.as_str(), "jpg" | "jpeg" | "jpe" | "jfif"),
        "png" => ext == "png",
        "webp" => ext == "webp",
        "gif" => ext == "gif",
        "bmp" => ext == "bmp",
        _ => true,
    }
}

/// FFmpeg picks the image decoder from the file extension. When the real format
/// differs from the extension (for example PNG data named `.jpg`), convert the
/// image to a temporary PNG with the matching pipe demuxer first.
fn prepare_image_path(path: &Path, work_dir: &Path, temp_counter: &mut usize) -> Result<PathBuf, String> {
    let Some(fmt) = sniff_image_format(path) else {
        return Ok(path.to_path_buf());
    };
    if image_extension_matches(path, fmt) {
        return Ok(path.to_path_buf());
    }
    let pipe = match fmt {
        "jpeg" => "jpeg_pipe",
        "png" => "png_pipe",
        "webp" => "webp_pipe",
        "gif" => "gif",
        "bmp" => "bmp_pipe",
        _ => return Ok(path.to_path_buf()),
    };
    let fixed = work_dir.join(format!("image_{}.png", *temp_counter));
    *temp_counter += 1;
    let status = quiet_command(&ffmpeg_bin())
        .args(["-y", "-v", "error", "-f", pipe, "-i"])
        .arg(path)
        .args(["-frames:v", "1"])
        .arg(&fixed)
        .status()
        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
    if !status.success() || !fixed.exists() {
        return Err("Could not prepare the image for export.".to_string());
    }
    Ok(fixed)
}

fn system_font() -> String {
    let candidates = [
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/segoeuib.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ];
    for c in candidates {
        let p = Path::new(c);
        if p.exists() {
            return format!("fontfile='{}'", filter_escape_path(p));
        }
    }
    "font='Arial'".to_string()
}

struct ShakeProfile {
    impact: bool,
    amp_key: &'static str,
    amp_def: f64,
    speed_def: f64,
    hz_base: f64,
    hz_range: f64,
    x_factor: f64,
    y_factor: f64,
    rot_key: &'static str,
    rot_def: f64,
    rot_max: f64,
    zoom_def: f64,
}

fn shake_profile(id: &str) -> Option<ShakeProfile> {
    match id {
        "shake" => Some(ShakeProfile {
            impact: false, amp_key: "amplitude", amp_def: 38.0, speed_def: 42.0,
            hz_base: 2.2, hz_range: 9.0, x_factor: 0.05, y_factor: 0.05,
            rot_key: "rotation", rot_def: 1.5, rot_max: 6.0, zoom_def: 4.0,
        }),
        "handheld-wobble" => Some(ShakeProfile {
            impact: false, amp_key: "amount", amp_def: 45.0, speed_def: 22.0,
            hz_base: 0.45, hz_range: 1.95, x_factor: 0.035, y_factor: 0.028,
            rot_key: "rotation", rot_def: 1.0, rot_max: 4.0, zoom_def: 3.0,
        }),
        "earthquake" => Some(ShakeProfile {
            impact: false, amp_key: "magnitude", amp_def: 50.0, speed_def: 30.0,
            hz_base: 1.15, hz_range: 5.0, x_factor: 0.042, y_factor: 0.062,
            rot_key: "rotation", rot_def: 2.2, rot_max: 6.0, zoom_def: 5.0,
        }),
        "impact-shake" => Some(ShakeProfile {
            impact: true, amp_key: "strength", amp_def: 55.0, speed_def: 0.0,
            hz_base: 0.0, hz_range: 0.0, x_factor: 0.055, y_factor: 0.065,
            rot_key: "rotation", rot_def: 3.0, rot_max: 6.0, zoom_def: 4.0,
        }),
        "vertigo-roll" => Some(ShakeProfile {
            impact: false, amp_key: "wobble", amp_def: 25.0, speed_def: 28.0,
            hz_base: 0.55, hz_range: 1.6, x_factor: 0.016, y_factor: 0.012,
            rot_key: "roll", rot_def: 3.5, rot_max: 10.0, zoom_def: 7.0,
        }),
        _ => None,
    }
}

/// S_Shake (Sapphire-inspired) uses percent-based amplitude/speed/vertical/rotation
/// controls in the canvas preview, so it gets its own export motion model instead
/// of the degrees-based Shake profile.
fn apply_s_shake_export(params: &Value, w: u32, h: u32) -> Option<Vec<String>> {
    let p = |k: &str, d: f64| params.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    // Baked slices pass their offset so the shake stays continuous across slices.
    let t0 = p("__t0", 0.0);
    let ts = if t0.abs() > 1e-6 { format!("(t+{t0:.4})") } else { "t".to_string() };
    let amp = p("amplitude", 42.0).clamp(0.0, 100.0) / 100.0;
    let vert = p("vertical", 85.0).clamp(0.0, 100.0) / 100.0;
    let rot = p("rotation", 28.0).clamp(0.0, 100.0) / 100.0;
    let speed = p("speed", 11.0).clamp(1.0, 40.0);
    if amp <= 0.0005 {
        return None;
    }
    let wf = w as f64;
    let hf = h as f64;
    // Preview offsets are pixels on the 854×480 preview canvas; scale them to
    // the export frame so the exported move matches what the editor shows.
    let x_amp = amp * 34.0 * (wf / 854.0);
    let y_amp = amp * vert * 28.0 * (hf / 480.0);
    let rot_deg = rot * 0.02 * 180.0 / std::f64::consts::PI;
    let x_peak = x_amp * 1.70;
    let y_peak = y_amp * 1.45;
    let rot_rad = rot_deg.to_radians();
    let sin_r = rot_rad.sin().abs();
    let cos_r = 1.0 - rot_rad.cos();
    let need_x = (2.0 * x_peak + sin_r * hf + cos_r * wf) / wf.max(1.0);
    let need_y = (2.0 * y_peak + sin_r * wf + cos_r * hf) / hf.max(1.0);
    let zoom_cover = 0.012 * amp;
    let mag = 1.0 + need_x.max(need_y) + zoom_cover + 0.012;
    let sw = even(wf * mag).max(w);
    let sh = even(hf * mag).max(h);
    let ph = format!("({:.6}*{ts})", speed * 2.3);
    let env = format!("(0.62+0.38*sin(2.15*{ts}+0.7))");
    let sx = format!("(sin({ph})+0.48*sin(2.17*{ph}+1.2)+0.22*sin(3.71*{ph}+0.4))");
    let sy = format!("(cos(1.31*{ph})+0.45*sin(1.73*{ph}+0.5))");
    let mut out = vec![format!("scale={sw}:{sh}:flags=bicubic")];
    if rot_deg > 0.0001 {
        let sr = format!("(sin(0.77*{ph}+0.6))");
        out.push(format!(
            "rotate=a='({rot_deg:.4})*({sr})*({env})*PI/180':ow=iw:oh=ih:c=black"
        ));
    }
    out.push(format!(
        "crop=w={w}:h={h}:x='(iw-{w})/2-({x_amp:.4})*({sx})*({env})':y='(ih-{h})/2-({y_amp:.4})*({sy})*({env})'"
    ));
    Some(out)
}

/// FFmpeg version of the Camera & Shake effects: overscan, time-driven roll,
/// then a moving crop that reproduces the sway in preview.
fn apply_shake_export(id: &str, params: &Value, w: u32, h: u32) -> Option<Vec<String>> {
    if id == "s-shake" || id == "s_shake" {
        return apply_s_shake_export(params, w, h);
    }
    let prof = shake_profile(id)?;
    let p = |k: &str, d: f64| params.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    // Baked slices pass their offset so the shake stays continuous across slices.
    let t0 = p("__t0", 0.0);
    let ts = if t0.abs() > 1e-6 { format!("(t+{t0:.4})") } else { "t".to_string() };
    let amp = p(prof.amp_key, prof.amp_def).clamp(0.0, 100.0) / 100.0;
    let rot_max = p(prof.rot_key, prof.rot_def).clamp(0.0, prof.rot_max);
    let zoom_frac = p("zoom", prof.zoom_def).clamp(0.0, 25.0) / 100.0;
    if amp <= 0.0001 && rot_max <= 0.0001 && zoom_frac <= 0.0001 {
        return None;
    }
    let wf = w as f64;
    let hf = h as f64;
    let x_amp = amp * prof.x_factor * wf;
    let y_amp = amp * prof.y_factor * hf;
    let tri_at = |w0: f64, a: f64, b: f64, c: f64| {
        format!(
            "(0.55*sin({w0:.6}*{ts}+{a:.3})+0.30*sin({w0:.6}*2.17*{ts}+{b:.3})+0.15*sin({w0:.6}*3.63*{ts}+{c:.3}))"
        )
    };
    let (sx, sy, sr) = if prof.impact {
        let interval = p("interval", 1.0).clamp(0.25, 4.0);
        let shift = interval * 0.38;
        let freq = p("frequency", 9.0).clamp(2.0, 18.0);
        let decay = 1.0 + p("decay", 55.0).clamp(10.0, 100.0) / 100.0 * 3.4;
        let phase = format!("mod({ts}+{shift:.5},{interval:.5})");
        let env = format!("exp(-({phase})*{decay:.5})");
        let w0 = std::f64::consts::TAU * freq;
        let tri_phase = |a: f64, b: f64, c: f64| {
            format!(
                "(0.55*sin({w0:.6}*({phase})+{a:.3})+0.30*sin({w0:.6}*2.17*({phase})+{b:.3})+0.15*sin({w0:.6}*3.63*({phase})+{c:.3}))"
            )
        };
        (
            format!("({env})*{}", tri_phase(0.4, 1.9, 4.2)),
            format!("({env})*{}", tri_phase(2.1, 5.3, 0.7)),
            format!("({env})*{}", tri_phase(3.4, 1.1, 5.6)),
        )
    } else {
        let speed = p("speed", prof.speed_def).clamp(0.0, 100.0) / 100.0;
        let hz = prof.hz_base + speed * prof.hz_range;
        let w0 = std::f64::consts::TAU * hz;
        if id == "vertigo-roll" {
            (
                format!("(0.6*sin({w0:.6}*0.63*{ts}+2.4)+0.4*sin({w0:.6}*1.71*{ts}+0.2))"),
                format!("(0.5*sin({w0:.6}*0.49*{ts}+1.3)+0.25*sin({w0:.6}*1.3*{ts}+4.1))"),
                format!("(sin({w0:.6}*0.8*{ts}+0.6)*(0.75+0.25*sin({w0:.6}*0.37*{ts}+1.9)))"),
            )
        } else {
            (
                tri_at(w0, 0.4, 1.9, 4.2),
                tri_at(w0, 2.1, 5.3, 0.7),
                tri_at(w0, 3.4, 1.1, 5.6),
            )
        }
    };
    let rot_rad = rot_max.to_radians();
    let sin_r = rot_rad.sin().abs();
    let cos_r = 1.0 - rot_rad.cos();
    let need_x = (2.0 * x_amp + sin_r * hf + cos_r * wf) / wf.max(1.0);
    let need_y = (2.0 * y_amp + sin_r * wf + cos_r * hf) / hf.max(1.0);
    let moving = amp > 0.001 || rot_max > 0.001;
    let cover = if moving { need_x.max(need_y) + 0.012 } else { 0.0 };
    let zoom_use = zoom_frac * 1.35;
    let mag = 1.0 + zoom_use + cover + 0.012;
    let sw = even(wf * mag).max(w);
    let sh = even(hf * mag).max(h);
    let mut out = vec![format!("scale={sw}:{sh}:flags=bicubic")];
    if rot_max > 0.0001 {
        out.push(format!("rotate=a='({rot_max:.4})*({sr})*PI/180':ow=iw:oh=ih:c=black"));
    }
    let dx_expr = format!("({x_amp:.4})*({sx})");
    let dy_expr = format!("({y_amp:.4})*({sy})");
    // Moving the crop window left/up shifts the visible picture right/down,
    // matching the canvas translate used by the live preview.
    out.push(format!(
        "crop=w={w}:h={h}:x='(iw-{w})/2-{dx_expr}':y='(ih-{h})/2-{dy_expr}'"
    ));
    Some(out)
}

fn apply_effect_filter(effect: &Value, chain: &mut Vec<String>, w: u32, h: u32) {
    if !flag(effect, "enabled", true) {
        return;
    }
    let id = s(effect, "effectId");
    let params = effect.get("params").cloned().unwrap_or_else(|| json!({}));
    let p = |k: &str, d: f64| params.get(k).and_then(|v| v.as_f64()).unwrap_or(d);
    if let Some(filters) = apply_shake_export(id, &params, w, h) {
        chain.extend(filters);
        return;
    }
    match id {
        "chroma-key" | "bg-remove-manual" => {
            let key = params
                .get("keyColor")
                .and_then(|v| v.as_str())
                .unwrap_or("#00ff00")
                .trim_start_matches('#');
            let key = if key.len() == 6 && key.chars().all(|c| c.is_ascii_hexdigit()) {
                key.to_ascii_uppercase()
            } else {
                "00FF00".to_string()
            };
            let similarity = (p("tolerance", 35.0) / 100.0 * 0.65).clamp(0.01, 0.8);
            let blend = (p("softness", 20.0) / 100.0 * 0.4).clamp(0.0, 0.5);
            if p("enable", 100.0) > 0.5 {
                chain.push(format!(
                    "format=rgba,colorkey=0x{key}:{similarity:.3}:{blend:.3}"
                ));
            }
        }
        "ae-photo-filter" => {
            let temp = p("temperature", 42.0).clamp(-100.0, 100.0) / 100.0;
            let density = p("density", 55.0).clamp(0.0, 100.0) / 100.0;
            let preserve = p("luminosity", 80.0).clamp(0.0, 100.0) / 100.0;
            if density > 0.01 && temp.abs() > 0.01 {
                let kelvin = (6500.0 - temp * 3000.0 * density).clamp(2200.0, 11000.0);
                let mix = (density * 0.85).clamp(0.05, 0.95);
                chain.push(format!(
                    "colortemperature=temperature={kelvin:.0}:mix={mix:.3}:pl={preserve:.3}"
                ));
            }
        }
        "gaussian-blur" | "lens-blur" | "soft-focus" | "dream-glow" | "frosted-glass" => {
            let sigma = (p("blur", p("amount", 25.0)) * 0.22).clamp(0.2, 24.0);
            chain.push(format!("gblur=sigma={sigma:.3}"));
        }
        "sharpen" | "clarity" | "unsharp-mask" => {
            let amt = (p("sharpen", p("amount", 60.0)) / 70.0).clamp(0.1, 3.0);
            chain.push(format!("unsharp=5:5:{amt:.3}:5:5:0"));
        }
        "noir" | "black-and-white" | "mono" | "infrared" => {
            chain.push("hue=s=0".to_string());
        }
        "sepia" | "vintage-film" | "old-film" => {
            if id == "sepia" {
                chain.push("colorchannelmixer=rr=0.393:rg=0.769:rb=0.189:gr=0.349:gg=0.686:gb=0.168:br=0.272:bg=0.534:bb=0.131".to_string());
            } else {
                chain.push("hue=s=0.75,eq=contrast=1.08:brightness=-0.02".to_string());
            }
        }
        "invert" | "negative" => chain.push("negate".to_string()),
        "vignette" | "heavy-vignette" => chain.push("vignette=PI/4".to_string()),
        "film-grain" | "noise" | "vhs-noise" | "static-noise" => {
            let strength = (p("grain", p("amount", 30.0)) * 0.45).clamp(2.0, 40.0);
            chain.push(format!("noise=alls={strength:.0}:allf=t+u"));
        }
        "rgb-split" | "chromatic" | "chromatic-aberration" | "glitch" | "glitch-slice" => {
            let amt = (p("amount", 8.0) * 0.6).clamp(0.5, 20.0);
            chain.push(format!("rgbashift=rh={amt:.1}:bh=-{amt:.1}"));
        }
        "mirror" | "flip-horizontal" => chain.push("hflip".to_string()),
        "flip-vertical" => chain.push("vflip".to_string()),
        // pixelate/mosaic is resolved by push_pixelate with the output size.
        "pixelate" | "mosaic" => {}
        "posterize" | "comic" | "cartoon" | "oil-paint" => {
            chain.push("eq=contrast=1.22:saturation=1.2".to_string());
        }
        "glow" | "bloom" | "neon-glow" => {
            chain.push("eq=brightness=0.04:saturation=1.15".to_string());
        }
        "scanlines" | "crt" | "bad-tv" => {
            chain.push("eq=contrast=1.08:saturation=1.1".to_string());
        }
        "warm-tone" | "golden-hour" => chain.push("colorbalance=rs=.08:gs=.03:bs=-.06".to_string()),
        "cool-tone" | "blue-hour" => chain.push("colorbalance=rs=-.05:gs=.01:bs=.09".to_string()),
        "teal-orange" => chain.push("colorbalance=rs=.07:bs=.07:gm=.02".to_string()),
        // ---- Sapphire / Resolve / plugin-inspired effects: FFmpeg approximations ----
        "s-blurmocurves" => {
            let len = p("length", 26.0).clamp(0.0, 100.0);
            if len > 0.5 {
                let sigma = (len * 0.09).clamp(0.2, 9.0);
                chain.push(format!("gblur=sigma={sigma:.3}"));
                let split = (p("wobble", 0.0) * 0.04 + len * 0.03).clamp(0.0, 4.0);
                if split > 0.2 { chain.push(format!("rgbashift=rh={split:.2}:bh=-{split:.2}")); }
            }
        }
        "dr-prism-blur" => {
            let blur = p("blur", 18.0).clamp(0.0, 100.0);
            let split = p("split", 32.0).clamp(0.0, 100.0);
            if blur > 0.2 { chain.push(format!("gblur=sigma={:.3}", (blur * 0.06).clamp(0.1, 6.0))); }
            if split > 0.2 { chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", split * 0.045, split * 0.045)); }
            if p("glow", 24.0) > 0.5 { chain.push("eq=brightness=0.025:saturation=1.08".to_string()); }
        }
        "dr-soft-glow" => {
            let c = 1.0 + p("contrast", 8.0) / 100.0 * 0.35;
            let sat = 1.0 + p("saturation", 4.0) / 100.0 * 0.5;
            let warm = p("warmth", 20.0).clamp(0.0, 100.0) / 100.0;
            let glow = p("intensity", 48.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={c:.3}:saturation={sat:.3}:brightness={:.3}", 0.02 + glow * 0.045));
            if warm > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.07, warm * 0.06)); }
        }
        "dr-halation" => {
            let amt = p("amount", 46.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.005 {
                let red = p("red", 78.0).clamp(0.0, 100.0) / 100.0;
                chain.push(format!("eq=brightness={:.3}:saturation=1.06", 0.015 + amt * 0.03));
                chain.push(format!("colorbalance=rs={:.3}:gs={:.3}:bs=-{:.3}", amt * red * 0.14, amt * 0.03, amt * 0.05));
            }
        }
        "dr-film-look" => {
            let c = 1.0 + p("contrast", 18.0) / 100.0 * 0.6;
            let sat = 1.0 + p("saturation", -6.0) / 100.0 * 0.6;
            let fade = p("fade", 14.0).clamp(0.0, 100.0) / 100.0;
            let temp = p("temperature", 14.0).clamp(-100.0, 100.0) / 100.0;
            let teal = p("tealShadows", 16.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={c:.3}:saturation={sat:.3}:brightness={:.3}", 0.015 + fade * 0.06));
            chain.push(format!("colorbalance=rs={:.3}:gs={:.3}:bs={:.3}", temp * 0.09 - teal * 0.03, teal * 0.025, teal * 0.07 - temp * 0.07));
            let grain = p("grain", 16.0).clamp(0.0, 100.0);
            if grain > 0.5 { chain.push(format!("noise=alls={:.0}:allf=t", (grain * 0.3).clamp(1.0, 30.0))); }
        }
        "dr-mist" => {
            let lift = p("lift", 22.0).clamp(0.0, 100.0) / 100.0;
            let mist = p("intensity", 44.0).clamp(0.0, 100.0) / 100.0;
            let tint = p("tint", 28.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={:.3}:brightness={:.3}:saturation=0.94", 1.0 - lift * 0.22, 0.02 + lift * 0.12 + mist * 0.03));
            chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", tint * 0.05, tint * 0.03));
        }
        "dr-chromatic-aberration" => {
            let amt = p("amount", 36.0).clamp(0.0, 100.0) / 100.0;
            let soft = p("softness", 12.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.002 { chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 10.0, amt * 10.0)); }
            if soft > 0.002 { chain.push(format!("gblur=sigma={:.3}", (soft * 1.8).clamp(0.1, 4.0))); }
            if p("glow", 0.0) > 0.5 { chain.push("eq=brightness=0.03:saturation=1.08".to_string()); }
        }
        "dr-light-rays" | "s-edge-rays" => {
            let rays = p("intensity", 50.0).clamp(0.0, 100.0) / 100.0;
            if rays > 0.005 {
                chain.push(format!("eq=brightness={:.3}:saturation=1.08", 0.02 + rays * 0.07));
                chain.push(format!("colorbalance=rs={:.3}:gs={:.3}:bs=-{:.3}", rays * 0.08, rays * 0.03, rays * 0.05));
            }
        }
        "dr-dreamy-blur" => {
            let blur = p("blur", 22.0).clamp(0.0, 100.0) / 100.0;
            let bloom = p("bloom", 46.0).clamp(0.0, 100.0) / 100.0;
            let sat = 1.0 + p("saturation", 8.0) / 100.0 * 0.55;
            if blur > 0.002 { chain.push(format!("gblur=sigma={:.3}", (blur * 4.2).clamp(0.15, 8.0))); }
            chain.push(format!("eq=brightness={:.3}:saturation={sat:.3}", 0.02 + bloom * 0.055));
            if p("vignette", 18.0) > 1.0 { chain.push("vignette=PI/5".to_string()); }
        }
        "dr-color-warper" => {
            let mix = p("amount", 100.0).clamp(0.0, 100.0) / 100.0;
            if mix > 0.002 {
                let hue_shift = p("hueShift", 0.0).clamp(-180.0, 180.0) * mix;
                let sat = (1.0 + p("saturation", 20.0) / 100.0 * mix).clamp(0.0, 4.0);
                let warm = p("warmth", 12.0).clamp(-100.0, 100.0) / 100.0 * mix;
                let mut f = format!("eq=saturation={sat:.3}");
                if hue_shift.abs() > 0.2 { f = format!("hue=h={hue_shift:.2}:s={sat:.3}"); }
                chain.push(f);
                if warm.abs() > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.08, warm * 0.08)); }
            }
        }
        "s-glow" | "deep-glow" => {
            let glow = p("intensity", 55.0).clamp(0.0, 100.0) / 100.0;
            if glow > 0.005 {
                let warm = p("warmth", p("tint", 25.0)).clamp(0.0, 100.0) / 100.0;
                chain.push(format!("eq=brightness={:.3}:saturation={:.3}", 0.02 + glow * 0.06, 1.05 + glow * 0.12));
                if warm > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.05, warm * 0.04)); }
            }
        }
        "s-rainbow" => {
            let amt = p("amount", 42.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.002 {
                chain.push(format!("eq=brightness={:.3}:saturation={:.3}", 0.01 + amt * 0.035, 1.0 + amt * 0.35));
            }
        }
        "s-distortchroma" => {
            let amt = p("amount", 30.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.002 { chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 7.0, amt * 7.0)); }
        }
        "s-timeslice" => {
            let chroma = p("chroma", 18.0).clamp(0.0, 100.0) / 100.0;
            if chroma > 0.002 { chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", chroma * 6.0, chroma * 6.0)); }
        }
        "glitchify" => {
            let amt = p("intensity", 48.0).clamp(0.0, 100.0) / 100.0;
            let rgb = p("rgb", 55.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.002 {
                chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", rgb * amt * 9.0, rgb * amt * 9.0));
                chain.push(format!("noise=alls={:.0}:allf=t", (amt * 18.0).clamp(1.0, 18.0)));
                if p("scanlines", 30.0) > 0.5 { chain.push(format!("eq=contrast={:.3}:saturation=1.08", 1.0 + amt * 0.12)); }
            }
        }
        "magic-bullet-look" => {
            let c = 1.0 + p("contrast", 26.0) / 100.0 * 0.5;
            let sat = 1.0 + p("saturation", 14.0) / 100.0 * 0.6;
            let warm = p("warmth", 24.0).clamp(-100.0, 100.0) / 100.0;
            let teal = p("teal", 34.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={c:.3}:saturation={sat:.3}:brightness=0.02"));
            chain.push(format!("colorbalance=rs={:.3}:gs={:.3}:bs={:.3}", warm * 0.09 - teal * 0.04, warm * 0.02 + teal * 0.03, teal * 0.09 - warm * 0.07));
            if p("vignette", 28.0) > 1.0 { chain.push("vignette=PI/4.5".to_string()); }
        }
        "s-filmeffect" => {
            let c = 1.0 + p("contrast", 45.0) / 100.0 * 0.5;
            let sat = (1.0 + p("saturation", -12.0) / 100.0).clamp(0.0, 3.0);
            let fade = p("fade", 8.0).clamp(0.0, 100.0) / 100.0;
            let warm = p("warmth", 18.0).clamp(-100.0, 100.0) / 100.0;
            chain.push(format!(
                "eq=contrast={c:.3}:saturation={sat:.3}:brightness={:.3}",
                fade * 0.06
            ));
            if warm.abs() > 0.02 {
                chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.08, warm * 0.08));
            }
            let grain = p("grain", 22.0).clamp(0.0, 100.0);
            if grain > 0.5 {
                chain.push(format!("noise=alls={:.0}:allf=t", (grain * 0.32).clamp(1.0, 30.0)));
            }
            if p("vignette", 35.0) > 1.0 {
                chain.push("vignette=PI/4.5".to_string());
            }
        }
        "s-vignette" => {
            let amt = p("amount", 55.0).clamp(0.0, 100.0) / 100.0;
            let size = p("size", 55.0).clamp(10.0, 100.0) / 100.0;
            if amt > 0.01 {
                let angle = (0.22 + amt * (0.42 + (1.0 - size) * 0.45)).clamp(0.12, 1.45);
                chain.push(format!("vignette=angle={angle:.4}"));
            }
        }
        "ae-levels" => {
            let amt = p("amount", 100.0).clamp(0.0, 100.0) / 100.0;
            let ib = p("inputBlack", 0.0).clamp(0.0, 99.0) / 100.0;
            let iw = p("inputWhite", 100.0).clamp(1.0, 100.0) / 100.0;
            let ob = p("outputBlack", 0.0).clamp(0.0, 100.0) / 100.0;
            let ow = p("outputWhite", 100.0).clamp(0.0, 100.0) / 100.0;
            let gamma = p("gamma", 1.0).clamp(0.1, 3.0);
            if amt > 0.005 {
                let mix = |a: f64, b: f64| a + (b - a) * amt;
                let ib2 = mix(0.0, ib);
                let iw2 = mix(1.0, iw.max(ib + 0.01));
                let ob2 = mix(0.0, ob);
                let ow2 = mix(1.0, ow);
                // Preview LUT: clamp((v - inBlack) / (inWhite - inBlack)) ^ (1 / gamma),
                // then stretched to output levels. FFmpeg eq `gamma` uses the same
                // pow(x, 1/gamma) curve, so pass the slider value (mixed with 1).
                let g2 = 1.0 + (gamma - 1.0) * amt;
                if ib2 > 0.001 || (iw2 - 1.0).abs() > 0.001 {
                    chain.push(format!(
                        "colorlevels=rimin={ib2:.4}:gimin={ib2:.4}:bimin={ib2:.4}:rimax={iw2:.4}:gimax={iw2:.4}:bimax={iw2:.4}"
                    ));
                }
                if (g2 - 1.0).abs() > 0.005 {
                    chain.push(format!("eq=gamma={g2:.4}"));
                }
                if ob2 > 0.001 || (ow2 - 1.0).abs() > 0.001 {
                    chain.push(format!(
                        "colorlevels=romin={ob2:.4}:gomin={ob2:.4}:bomin={ob2:.4}:romax={ow2:.4}:gomax={ow2:.4}:bomax={ow2:.4}"
                    ));
                }
            }
        }
        "ae-black-white" => {
            let amt = p("amount", 100.0).clamp(0.0, 100.0) / 100.0;
            if amt > 0.005 {
                let wr = (p("reds", 40.0) + p("yellows", 60.0) + p("magentas", 80.0)).clamp(0.0, 600.0) / 100.0;
                let wg = (p("yellows", 60.0) + p("greens", 40.0) + p("cyans", 60.0)).clamp(0.0, 600.0) / 100.0;
                let wb = (p("cyans", 60.0) + p("blues", 20.0) + p("magentas", 80.0)).clamp(0.0, 600.0) / 100.0;
                let kr = 0.2126 * wr / 1.5;
                let kg = 0.7152 * wg / 1.5;
                let kb = 0.0722 * wb / 1.5;
                let (rr, rg, rb) = (kr + (0.2126 - kr) * (1.0 - amt), kg + (0.7152 - kg) * (1.0 - amt), kb + (0.0722 - kb) * (1.0 - amt));
                chain.push(format!(
                    "colorchannelmixer=rr={rr:.4}:rg={rg:.4}:rb={rb:.4}:gr={rr:.4}:gg={rg:.4}:gb={rb:.4}:br={rr:.4}:bg={rg:.4}:bb={rb:.4}"
                ));
            }
        }
        // ---- Extra AE / Sapphire / CapCut-style pack (v2): FFmpeg approximations ----
        "ae2-light-sweep" => {
            let k = p("intensity", 62.0).clamp(0.0, 100.0) / 100.0;
            let warm = p("warmth", 42.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=brightness={:.3}:saturation=1.08", 0.02 + k * 0.05));
            if warm > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.06, warm * 0.04)); }
        }
        "ae2-vignette-pulse" => {
            let amt = p("amount", 60.0).clamp(0.0, 100.0) / 100.0;
            let size = p("size", 58.0).clamp(0.0, 100.0) / 100.0;
            let angle = (0.22 + amt * (0.42 + (1.0 - size) * 0.45)).clamp(0.12, 1.45);
            chain.push(format!("vignette=angle={angle:.4}"));
        }
        "ae2-chromatic-zoom" => {
            let amt = p("amount", 46.0).clamp(0.0, 100.0) / 100.0;
            let sh = amt * 9.0;
            if sh > 0.2 { chain.push(format!("rgbashift=rh={sh:.2}:bh=-{sh:.2}")); }
            chain.push(format!("eq=saturation={:.3}", 1.0 + amt * 0.12));
        }
        "ae2-film-burn" => {
            let amt = p("amount", 48.0).clamp(0.0, 100.0) / 100.0;
            let warm = p("warmth", 80.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=brightness={:.3}:contrast={:.3}:saturation=1.1", 0.01 + amt * 0.04, 1.0 + amt * 0.15));
            chain.push(format!("colorbalance=rs={:.3}:gs={:.3}:bs=-{:.3}", amt * warm * 0.18, amt * warm * 0.05, amt * 0.05));
            chain.push(format!("noise=alls={:.0}:allf=t", (amt * 18.0).clamp(1.0, 20.0)));
        }
        "ae2-mirror-prism" => {
            chain.push("hflip".to_string());
            chain.push(format!("eq=saturation={:.3}", 1.0 + p("tint", 22.0) / 100.0 * 0.25));
        }
        "ae2-scan-bars" => {
            let op = p("opacity", 38.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={:.3}:saturation=1.05", 1.0 + op * 0.15));
            chain.push(format!("noise=alls={:.0}:allf=t", 2.0 + op * 6.0));
        }
        "ae2-edge-glow" => {
            let amt = p("amount", 58.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("unsharp=5:5:{:.3}:5:5:0", 0.3 + amt * 1.1));
            chain.push(format!("eq=brightness={:.3}:saturation=1.08", amt * 0.03));
        }
        "ae2-posterize-map" => {
            let amt = p("amount", 82.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={:.3}:saturation={:.3}", 1.0 + amt * 0.25, 1.0 + amt * 0.2));
        }
        "ae2-water-ripple" => {
            let amt = p("amount", 42.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("gblur=sigma={:.3}", (amt * 0.9).clamp(0.15, 2.5)));
            chain.push("eq=saturation=1.06".to_string());
        }
        "ae2-star-burst" => {
            let amt = p("amount", 58.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=brightness={:.3}:saturation=1.12", 0.015 + amt * 0.045));
        }
        "s2-prism" => {
            let amt = p("amount", 48.0).clamp(0.0, 100.0) / 100.0;
            let sh = (amt * 8.0).max(0.3);
            chain.push(format!("rgbashift=rh={sh:.2}:bh=-{sh:.2}"));
            chain.push(format!("eq=saturation={:.3}", 1.0 + p("saturation", 46.0) / 100.0 * 0.3));
        }
        "s2-halftone-grid" => {
            let amt = p("amount", 78.0).clamp(0.0, 100.0) / 100.0;
            let c = p("contrast", 58.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast={:.3}:saturation={:.3}", 1.0 + amt * c * 0.35, 0.9 + amt * 0.2));
        }
        "s2-kaleido" => {
            chain.push("hflip,vflip".to_string());
            chain.push("eq=saturation=1.15".to_string());
        }
        "s2-directional-smear" => {
            let len = p("length", 42.0).clamp(0.0, 100.0) / 100.0;
            let mix = p("mix", 84.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("tmix=frames={}:weights='1'", if len > 0.35 { 4 } else { 2 }));
            if mix > 0.02 { chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", len * 2.2 * mix, len * 2.2 * mix)); }
        }
        "s2-neon-glow" => {
            let amt = p("amount", 58.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 3.0, amt * 3.0));
            chain.push(format!("eq=brightness={:.3}:saturation={:.3}", amt * 0.04, 1.0 + amt * 0.35));
        }
        "s2-comb" => {
            let amt = p("amount", 44.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 6.0, amt * 2.0));
            chain.push("noise=alls=6:allf=t".to_string());
        }
        "s2-frosted-glass" => {
            let amt = p("amount", 48.0).clamp(0.0, 100.0) / 100.0;
            let haze = p("haze", 38.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("gblur=sigma={:.3}", (amt * 5.0).clamp(0.2, 8.0)));
            chain.push(format!("eq=brightness={:.3}:saturation=0.95", 0.02 + haze * 0.06));
        }
        "s2-grain-print" => {
            let grain = p("grain", 38.0).clamp(0.0, 100.0) / 100.0;
            let c = 1.0 + p("contrast", 44.0) / 100.0 * 0.3;
            let warm = p("warmth", 34.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("noise=alls={:.0}:allf=t", (grain * 30.0).clamp(2.0, 35.0)));
            chain.push(format!("eq=contrast={c:.3}:saturation=0.92"));
            chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.07, warm * 0.05));
        }
        "s2-polar-swirl" => {
            chain.push(format!("gblur=sigma={:.3}", (p("twist", 38.0) / 100.0 * 1.6).clamp(0.15, 2.5)));
            chain.push("eq=saturation=1.12".to_string());
        }
        "s2-diffuse-glow" => {
            let amt = p("amount", 52.0).clamp(0.0, 100.0) / 100.0;
            let warm = p("warmth", 46.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("gblur=sigma={:.3}", (amt * 1.8).clamp(0.2, 3.5)));
            chain.push(format!("eq=brightness={:.3}:saturation=1.06", 0.02 + amt * 0.05));
            if warm > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.08, warm * 0.05)); }
        }
        "cc-beat-pulse" => {
            let sat = 1.0 + p("saturation", 20.0) / 100.0 * 0.5;
            let flash = p("flash", 28.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("eq=contrast=1.08:brightness={:.3}:saturation={sat:.3}", 0.01 + flash * 0.05));
        }
        "cc-3d-zoom" => {
            let blur = p("blur", 16.0).clamp(0.0, 100.0);
            if blur > 1.0 { chain.push(format!("gblur=sigma={:.3}", (blur * 0.045).clamp(0.15, 3.5))); }
            chain.push("eq=contrast=1.06:saturation=1.08".to_string());
        }
        "cc-whip-blur" => {
            let amt = p("amount", 62.0).clamp(0.0, 100.0) / 100.0;
            let bright = p("brightness", 14.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("tmix=frames={}:weights='1'", if amt > 0.4 { 4 } else { 2 }));
            chain.push(format!("gblur=sigma={:.3}", (amt * 2.5).clamp(0.2, 4.0)));
            chain.push(format!("eq=brightness={:.3}", bright * 0.08));
        }
        "cc-glow-pop" => {
            let glow = p("glow", 46.0).clamp(0.0, 100.0) / 100.0;
            let rad = p("radius", 16.0).clamp(0.0, 100.0);
            chain.push(format!("gblur=sigma={:.3}", (rad * 0.09).clamp(0.15, 4.0)));
            chain.push(format!("eq=brightness={:.3}:saturation={:.3}", 0.02 + glow * 0.07, 1.0 + glow * 0.3));
        }
        "cc-rgb-split" => {
            let amt = p("amount", 38.0).clamp(0.0, 100.0) / 100.0;
            let sh = (amt * 10.0).max(0.3);
            chain.push(format!("rgbashift=rh={sh:.2}:bh=-{sh:.2}"));
            if p("scan", 18.0) > 0.5 { chain.push("eq=contrast=1.1".to_string()); }
        }
        "cc-mirror-split" => {
            chain.push("hflip".to_string());
            chain.push(format!("eq=saturation={:.3}", 1.0 + p("tint", 188.0) / 360.0 * 0.25));
        }
        "cc-vhs-cam" => {
            let n = p("noise", 36.0).clamp(0.0, 100.0) / 100.0;
            let bleed = p("bleed", 42.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("noise=alls={:.0}:allf=t", (n * 28.0).clamp(2.0, 30.0)));
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", bleed * 2.2, bleed * 1.4));
            chain.push(format!("eq=saturation={:.3}:contrast=1.05", 1.0 + bleed * 0.15));
        }
        "cc-soft-skin" => {
            let sm = p("smooth", 44.0).clamp(0.0, 100.0) / 100.0;
            let gl = p("glow", 34.0).clamp(0.0, 100.0) / 100.0;
            let warm = p("warm", 10.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("gblur=sigma={:.3}", (sm * 1.4).clamp(0.15, 2.2)));
            chain.push(format!("eq=brightness={:.3}:saturation=1.04", 0.015 + gl * 0.045));
            if warm > 0.02 { chain.push(format!("colorbalance=rs={:.3}:bs=-{:.3}", warm * 0.06, warm * 0.04)); }
        }
        "cc-cinema-bars" => {
            let size = p("size", 11.0).clamp(0.0, 45.0) / 100.0;
            if size > 0.002 {
                chain.push(format!("drawbox=x=0:y=0:w=iw:h=ih*{size:.4}:color=black:t=fill"));
                chain.push(format!("drawbox=x=0:y=ih*(1-{size:.4}):w=iw:h=ih*{size:.4}:color=black:t=fill"));
            }
        }
        "cc-comic-pop" => {
            let c = 1.0 + p("contrast", 58.0) / 100.0 * 0.35;
            let sat = 1.0 + p("saturation", 66.0) / 100.0 * 0.5;
            chain.push(format!("eq=contrast={c:.3}:saturation={sat:.3}"));
            chain.push(format!("unsharp=5:5:{:.3}:5:5:0", 0.4 + p("outline", 62.0) / 100.0 * 1.1));
        }
        "cc-snowfall" => {
            let d = p("density", 58.0).clamp(0.0, 100.0) / 100.0;
            let haze = p("haze", 24.0).clamp(0.0, 100.0) / 100.0;
            chain.push("noise=alls=8:allf=t".to_string());
            chain.push(format!("eq=brightness={:.3}:saturation=0.92", 0.01 + d * 0.03 + haze * 0.04));
        }
        "cc-clone-echo" => {
            let amt = p("amount", 52.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("tmix=frames={}:weights='1'", 2 + (amt * 3.0).round() as u32));
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 3.0, amt * 1.5));
        }
        "cc-underwater" => {
            let blue = p("blue", 58.0).clamp(0.0, 100.0) / 100.0;
            let blur = p("blur", 12.0).clamp(0.0, 100.0);
            chain.push(format!("colorbalance=rs=-{:.3}:gs={:.3}:bs={:.3}", blue * 0.08, blue * 0.02, blue * 0.14));
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", blue * 1.6, blue * 1.6));
            if blur > 0.5 { chain.push(format!("gblur=sigma={:.3}", (blur * 0.08).clamp(0.15, 3.0))); }
        }
        "cc-neon-edge" => {
            let amt = p("amount", 62.0).clamp(0.0, 100.0) / 100.0;
            let gain = p("gain", 46.0).clamp(0.0, 100.0) / 100.0;
            chain.push(format!("unsharp=5:5:{:.3}:5:5:0", 0.5 + amt * 1.0));
            chain.push(format!("rgbashift=rh={:.2}:bh=-{:.2}", amt * 4.0, amt * 4.0));
            chain.push(format!("eq=brightness={:.3}:saturation={:.3}", gain * 0.03, 1.0 + amt * 0.4));
        }
        _ => {}
    }
}

fn push_pixelate(chain: &mut Vec<String>, id: &str, params: &Value, w: u32, h: u32) {
    if id == "pixelate" || id == "mosaic" {
        let px = params.get("size").and_then(|v| v.as_f64()).unwrap_or(16.0).clamp(2.0, 80.0);
        let sw = even(w as f64 / px);
        let sh = even(h as f64 / px);
        chain.push(format!(
            "scale={sw}:{sh}:flags=neighbor,scale={w}:{h}:flags=neighbor"
        ));
    }
}

fn kf_points(clip: &Value, path: &str) -> Vec<(f64, f64)> {
    let raw = kf_raw(clip, path);
    if raw.is_empty() {
        return Vec::new();
    }
    let segs = raw.len().saturating_sub(1);
    // Keep the sampled ramp compact: every point becomes one term in the
    // FFmpeg expression, and FFmpeg rejects expressions near 100 terms.
    let budget = 48usize.saturating_sub(raw.len());
    let samples = if segs == 0 { 0 } else { (budget / segs).clamp(1, 14) };
    let mut out: Vec<(f64, f64)> = Vec::with_capacity(raw.len() + segs * samples);
    out.push((raw[0].0, raw[0].1));
    for i in 0..segs {
        let (t0, v0, c) = raw[i];
        let (t1, v1) = (raw[i + 1].0, raw[i + 1].1);
        if t1 - t0 <= 1e-9 {
            out.push((t1, v1));
            continue;
        }
        let linear = (c[0] - c[1]).abs() < 1e-6 && (c[2] - c[3]).abs() < 1e-6;
        if linear || samples < 2 {
            out.push((t1, v1));
            continue;
        }
        // Bake the ease curve into dense samples so the FFmpeg piecewise-linear
        // expression follows the same cubic-bezier curve as the preview.
        for s in 1..samples {
            let p = s as f64 / samples as f64;
            let e = cubic_bezier(c, p);
            let t = t0 + (t1 - t0) * p;
            let v = v0 + (v1 - v0) * e;
            if (v - (v0 + (v1 - v0) * p)).abs() < 1e-9 {
                continue;
            }
            out.push((t, v));
        }
        out.push((t1, v1));
    }
    out
}

/// Piecewise-linear FFmpeg expression in the given time variable (clip-local
/// seconds) for a keyframed clip property. `map` converts stored values into
/// filter units. Most filters use `t`; geq uses `T`.
///
/// The ramp is written as a flat sum of clamped segments
/// (`v0 + Σ Δv * clip((var-t0)/dt, 0, 1)`) instead of nested `if()` terms.
/// FFmpeg's expression parser rejects deep nesting, and face tracking writes
/// one key per frame (100+ keys), which made an `if()` chain fail with
/// "Missing ')' or too many args".
fn kf_expr_t<F: Fn(f64) -> f64>(clip: &Value, path: &str, map: F, var: &str) -> Option<String> {
    let pts = kf_points(clip, path);
    if pts.is_empty() {
        return None;
    }
    let f = |v: f64| format!("{:.5}", v);
    let mut expr = f(map(pts[0].1));
    for i in 0..pts.len().saturating_sub(1) {
        let (t0, v0) = pts[i];
        let (t1, v1) = pts[i + 1];
        let dt = t1 - t0;
        let (m0, m1) = (map(v0), map(v1));
        if dt <= 1e-6 || (m1 - m0).abs() < 1e-9 {
            continue;
        }
        expr.push_str(&format!(
            "+({})*clip(({var}-{})/{},0,1)",
            f(m1 - m0),
            f(t0),
            f(dt)
        ));
    }
    Some(expr)
}

fn kf_expr<F: Fn(f64) -> f64>(clip: &Value, path: &str, map: F) -> Option<String> {
    kf_expr_t(clip, path, map, "t")
}

/// Raw keyframes for a path: (time, value, ease points). Missing ease points
/// fall back to the preview's default Ease In Out curve.
fn kf_raw(clip: &Value, path: &str) -> Vec<(f64, f64, [f64; 4])> {
    let mut pts: Vec<(f64, f64, [f64; 4])> = clip
        .get("keyframes")
        .and_then(|k| k.get(path))
        .and_then(|a| a.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|k| {
                    let t = k.get("t")?.as_f64()?;
                    let v = k.get("value")?.as_f64()?;
                    let mut c = [0.45, 0.0, 0.55, 1.0];
                    if let Some(p) = k.get("points").and_then(|p| p.as_array()) {
                        if p.len() == 4 {
                            let vals: Vec<f64> = p.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect();
                            c = [vals[0].clamp(0.0, 1.0), vals[1], vals[2].clamp(0.0, 1.0), vals[3]];
                        }
                    }
                    Some((t, v, c))
                })
                .collect()
        })
        .unwrap_or_default();
    pts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    // Keep negative and beyond-duration keyframe times: keyframes may be
    // dragged outside the clip on the timeline and still shape its easing.
    let mut out: Vec<(f64, f64, [f64; 4])> = Vec::new();
    for (t, v, c) in pts {
        if let Some(last) = out.last_mut() {
            if (last.0 - t).abs() < 1e-6 {
                last.1 = v;
                last.2 = c;
                continue;
            }
        }
        out.push((t, v, c));
    }
    out
}

/// Solve the preview's cubic-bezier easing (same binary search as renderer.js).
fn cubic_bezier(points: [f64; 4], x: f64) -> f64 {
    let [x1, y1, x2, y2] = points;
    let x1 = x1.clamp(0.0, 1.0);
    let x2 = x2.clamp(0.0, 1.0);
    if (x1 - y1).abs() < 1e-6 && (x2 - y2).abs() < 1e-6 {
        return x.clamp(0.0, 1.0);
    }
    let target = x.clamp(0.0, 1.0);
    let cx = 3.0 * x1;
    let bx = 3.0 * (x2 - x1) - cx;
    let ax = 1.0 - cx - bx;
    let (mut lo, mut hi, mut t) = (0.0f64, 1.0f64, target);
    for _ in 0..26 {
        let xt = ((ax * t + bx) * t + cx) * t;
        if (xt - target).abs() < 1e-5 {
            break;
        }
        if xt < target {
            lo = t;
        } else {
            hi = t;
        }
        t = (lo + hi) / 2.0;
    }
    let u = 1.0 - t;
    3.0 * u * u * t * y1 + 3.0 * u * t * t * y2 + t * t * t
}

/// Value of a keyframed path at clip-local time `t`, eased like the preview.
fn eval_kf_at(clip: &Value, path: &str, t: f64) -> Option<f64> {
    let raw = kf_raw(clip, path);
    if raw.is_empty() {
        return None;
    }
    if t <= raw[0].0 {
        return Some(raw[0].1);
    }
    let last = raw[raw.len() - 1];
    if t >= last.0 {
        return Some(last.1);
    }
    for pair in raw.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if t >= a.0 && t <= b.0 {
            let span = b.0 - a.0;
            if span <= 1e-9 {
                return Some(b.1);
            }
            let e = cubic_bezier(a.2, (t - a.0) / span);
            return Some(a.1 + (b.1 - a.1) * e);
        }
    }
    Some(last.1)
}

/// Combine additive terms: keyframed terms become one FFmpeg expression and
/// static terms are summed. A keyed result always comes with constant 0, a
/// static result with the summed constant and no expression.
fn merge_sum(terms: Vec<(Option<String>, f64)>) -> (Option<String>, f64) {
    let mut exprs: Vec<String> = Vec::new();
    let mut c = 0.0;
    for (e, v) in terms {
        match e {
            Some(e) => exprs.push(e),
            None => c += v,
        }
    }
    if exprs.is_empty() {
        return (None, c);
    }
    if exprs.len() > 1 {
        let joined = exprs.join("+");
        exprs = vec![format!("({joined})")];
    }
    let mut s = exprs.remove(0);
    if c.abs() > 1e-9 {
        s = format!("({s}+{c:.5})");
    }
    (Some(s), 0.0)
}

/// Combine multiplicative terms (scale, opacity): keyframed terms become one
/// FFmpeg expression, static terms are multiplied into the returned constant.
fn merge_mul(terms: Vec<(Option<String>, f64)>) -> (Option<String>, f64) {
    let mut exprs: Vec<String> = Vec::new();
    let mut c = 1.0;
    for (e, v) in terms {
        match e {
            Some(e) => exprs.push(e),
            None => c *= v,
        }
    }
    if exprs.is_empty() {
        return (None, c);
    }
    if exprs.len() > 1 {
        let joined = exprs.join("*");
        exprs = vec![format!("({joined})")];
    }
    let mut s = exprs.remove(0);
    if (c - 1.0).abs() > 1e-9 {
        s = format!("({s}*{c:.5})");
    }
    (Some(s), 1.0)
}

fn fx_kf(clip: &Value, fx_id: &str, key: &str, var: &str, map: impl Fn(f64) -> f64) -> Option<String> {
    if fx_id.is_empty() {
        return None;
    }
    kf_expr_t(clip, &format!("fx.{fx_id}.{key}"), map, var)
}

const TRANSFORM_FX_ID: &str = "transform";

/// Enabled plain Transform effects on a clip (their sliders add to the clip transform).
fn enabled_transform_fxs(clip: &Value) -> Vec<&Value> {
    clip.get("effects")
        .and_then(|e| e.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|f| s(f, "effectId") == TRANSFORM_FX_ID && flag(f, "enabled", true))
                .collect()
        })
        .unwrap_or_default()
}

/// Keyframe paths the FFmpeg planner evaluates per frame as expressions. All
/// other keyframed paths (effect settings, extra colour settings, blur) are
/// baked into short time slices so the exported video animates like preview.
fn kf_is_expression(clip: &Value, path: &str) -> bool {
    if matches!(
        path,
        "props.volume" | "props.x" | "props.y" | "props.scale" | "props.rotation" | "props.opacity"
    ) {
        // Adjustment strength is an alpha overlay in FFmpeg, not an expression;
        // let the slice baker freeze it per slice.
        if path == "props.opacity" && s(clip, "kind") == "adjustment" {
            return false;
        }
        return true;
    }
    if matches!(path, "color.exposure" | "color.contrast" | "color.saturation" | "color.hue") {
        return true;
    }
    if let Some(rest) = path.strip_prefix("fx.") {
        for fx in enabled_transform_fxs(clip) {
            let id = s(fx, "id");
            if !id.is_empty() {
                if let Some(key) = rest.strip_prefix(&format!("{id}.")) {
                    return matches!(key, "x" | "y" | "scale" | "rotation" | "opacity");
                }
            }
        }
    }
    false
}

/// FFmpeg's expression parser rejects long keyframe ramps (around 100 terms:
/// "Missing ')' or too many args"). Expression keyframe tracks that sample to
/// more than this many points are baked into slices with frozen values.
const KF_EXPR_MAX_POINTS: usize = 56;

fn kf_is_dense(clip: &Value, path: &str) -> bool {
    let nonempty = clip
        .get("keyframes")
        .and_then(|k| k.get(path))
        .and_then(|a| a.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    nonempty && kf_points(clip, path).len() > KF_EXPR_MAX_POINTS
}

fn clip_needs_kf_bake(clip: &Value) -> bool {
    let Some(kfs) = clip.get("keyframes").and_then(|k| k.as_object()) else {
        return false;
    };
    kfs.iter().any(|(path, arr)| {
        arr.as_array().map(|a| !a.is_empty()).unwrap_or(false)
            && (!kf_is_expression(clip, path) || kf_is_dense(clip, path))
    })
}

/// Split a clip with keyframed effect/colour settings into short slices
/// (~0.1 s). Each slice freezes the keyframed effect parameters at its
/// midpoint, while base transform/colour keyframes stay expressions and are
/// shifted so clip-local time keeps matching the preview. `fades` carries the
/// clip's (fade-in, fade-out, full duration) when it touches a transition so
/// the slices ramp the fade in clip-local time.
fn bake_animated_clip(clip: &Value, fps: f64, fades: Option<(f64, f64, f64)>) -> Vec<Value> {
    let start = num(clip, "start", 0.0).max(0.0);
    let dur = num(clip, "duration", 0.0).max(0.05);
    let kind = s(clip, "kind");
    let speed_raw = num(clip, "speed", 1.0);
    let speed = if speed_raw.is_finite() && speed_raw > 0.05 { speed_raw } else { 1.0 };
    let freeze = flag(clip, "freeze", false);
    let in_point = num(clip, "inPoint", 0.0).max(0.0);
    let frames = (dur * fps).round().max(1.0) as usize;
    let mut per = ((fps * 0.1).round() as usize).max(1);
    // One slice per frame up to ~4 s keeps face-tracked motion at full frame
    // rate; longer clips step slices so the layer count stays bounded.
    while frames.div_ceil(per) > 120 {
        per += 1;
    }
    let clip_kfs = clip.get("keyframes").and_then(|k| k.as_object());
    let mut out = Vec::new();
    let mut k0 = 0usize;
    while k0 < frames {
        let k1 = (k0 + per).min(frames);
        let s0 = k0 as f64 / fps;
        let s1 = k1 as f64 / fps;
        let mid = (s0 + s1) / 2.0;
        let mut sub = clip.clone();
        sub["start"] = json!(start + s0);
        sub["duration"] = json!(s1 - s0);
        if let Some((fi, fo, full_d)) = fades {
            // The transitionOut marker only stays on the last slice (restored
            // below) so the following clip still detects its fade-in; each
            // slice carries the clip-local fade window for build_plan.
            sub["transitionOut"] = Value::Null;
            sub["_fadeAt"] = json!(s0);
            sub["_fadeD"] = json!(full_d);
            sub["_fadeIn"] = json!(fi);
            sub["_fadeOut"] = json!(fo);
        }
        if kind == "video" && !freeze {
            sub["inPoint"] = json!(in_point + s0 * speed);
        }
        if let Some(kfs) = clip_kfs {
            let mut shifted = serde_json::Map::new();
            for (path, arr) in kfs {
                let Some(list) = arr.as_array() else { continue; };
                // Dense expression tracks are frozen below instead of shifted;
                // an FFmpeg expression cannot hold them.
                if list.is_empty() || !kf_is_expression(clip, path) || kf_is_dense(clip, path) {
                    continue;
                }
                let mapped: Vec<Value> = list
                    .iter()
                    .filter_map(|k| {
                        let mut k2 = k.clone();
                        let t = k.get("t")?.as_f64()? - s0;
                        k2["t"] = json!(t);
                        Some(k2)
                    })
                    .collect();
                if !mapped.is_empty() {
                    shifted.insert(path.clone(), Value::Array(mapped));
                }
            }
            sub["keyframes"] = Value::Object(shifted);
        }
        // Freeze colour sliders and clip blur that preview keyframes but FFmpeg
        // cannot express as per-frame filter expressions.
        if let Some(kfs) = clip_kfs {
            let freeze_color = |path: &str| -> bool {
                // Dense expression colour tracks (face-track-length key lists)
                // are frozen per slice like non-expression colour settings.
                !kf_is_expression(clip, path) || kf_is_dense(clip, path)
            };
            if let Some(color) = sub.get_mut("color").and_then(|c| c.as_object_mut()) {
                for (path, arr) in kfs {
                    if let Some(key) = path.strip_prefix("color.") {
                        if freeze_color(path) && arr.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
                            if let Some(v) = eval_kf_at(clip, path, mid) {
                                color.insert(key.to_string(), json!(v));
                            }
                        }
                    }
                }
            }
            if kfs.contains_key("props.blur") && !kf_is_expression(clip, "props.blur") {
                if let Some(v) = eval_kf_at(clip, "props.blur", mid) {
                    if let Some(props) = sub.get_mut("props").and_then(|p| p.as_object_mut()) {
                        props.insert("blur".to_string(), json!(v));
                    }
                }
            }
            // Freeze every other non-expression prop (adjustment opacity,
            // text size/tile settings, dense per-frame transform tracks, …) so
            // slices see the animated value.
            for path in kfs.keys() {
                if !path.starts_with("props.")
                    || (kf_is_expression(clip, path) && !kf_is_dense(clip, path))
                {
                    continue;
                }
                let Some(key) = path.strip_prefix("props.") else { continue };
                if let Some(v) = eval_kf_at(clip, path, mid) {
                    if let Some(props) = sub.get_mut("props").and_then(|p| p.as_object_mut()) {
                        props.insert(key.to_string(), json!(v));
                    }
                }
            }
        }
        // Freeze every keyframed effect setting at the slice midpoint.
        if let Some(effects) = sub.get_mut("effects").and_then(|e| e.as_array_mut()) {
            for eff in effects.iter_mut() {
                let fx_id = s(eff, "id").to_string();
                if let Some(params) = eff.get_mut("params").and_then(|p| p.as_object_mut()) {
                    if !fx_id.is_empty() {
                        let keys: Vec<String> = params
                            .iter()
                            .filter(|(_, v)| v.is_number())
                            .map(|(k, _)| k.clone())
                            .collect();
                        for key in keys {
                            let path = format!("fx.{fx_id}.{key}");
                            let keyed = clip_kfs
                                .and_then(|k| k.get(&path))
                                .and_then(|a| a.as_array())
                                .map(|a| !a.is_empty())
                                .unwrap_or(false);
                            if keyed {
                                if let Some(v) = eval_kf_at(clip, &path, mid) {
                                    params.insert(key, json!(v));
                                }
                            }
                        }
                    }
                    // Shake-style effects evaluate time expressions on `t`;
                    // remember the slice offset so their motion stays continuous.
                    if s0 > 1e-6 {
                        params.insert("__t0".to_string(), json!(s0));
                    }
                }
            }
        }
        out.push(sub);
        k0 = k1;
    }
    if fades.is_some() {
        if let Some(tr) = clip.get("transitionOut").filter(|t| t.is_object()) {
            if let Some(last) = out.last_mut() {
                last["transitionOut"] = tr.clone();
            }
        }
    }
    if out.is_empty() {
        out.push(clip.clone());
    }
    out
}

/// Cap dense expression keyframe tracks on clips that cannot be sliced
/// (reversed or time-remapped video). Samples the evaluated curve at most
/// `max_points` times and stores linear keys, so the FFmpeg expression stays
/// short instead of failing the export.
fn thin_dense_keyframes(clip: &Value, max_points: usize) -> Value {
    let mut out = clip.clone();
    let Some(kfs) = clip.get("keyframes").and_then(|k| k.as_object()) else {
        return out;
    };
    let mut new_kfs = serde_json::Map::new();
    for (path, arr) in kfs {
        let nonempty = arr.as_array().map(|a| !a.is_empty()).unwrap_or(false);
        if !nonempty || !kf_is_expression(clip, path) || !kf_is_dense(clip, path) {
            new_kfs.insert(path.clone(), arr.clone());
            continue;
        }
        let pts = kf_points(clip, path);
        let n = pts.len();
        let limit = max_points.max(2);
        let mut picked: Vec<(f64, f64)> = Vec::new();
        for i in 0..limit {
            let idx = i * (n - 1) / (limit - 1);
            let (t, v) = pts[idx];
            if picked.last().map(|p| (p.0 - t).abs() < 1e-6).unwrap_or(false) {
                continue;
            }
            picked.push((t, v));
        }
        let list: Vec<Value> = picked
            .iter()
            .map(|(t, v)| json!({"t": t, "value": v, "points": [0.0, 0.0, 1.0, 1.0]}))
            .collect();
        new_kfs.insert(path.clone(), Value::Array(list));
    }
    out["keyframes"] = Value::Object(new_kfs);
    out
}

/// Replace visual clips that animate settings FFmpeg cannot express per frame
/// with short baked slices. Reverse and time-remapped video keep their single
/// source layer; dense transform tracks on them are thinned instead. Text
/// clips keep their single-layer export unless baking is needed. Transition
/// fades are carried per slice.
#[allow(dead_code)]
fn bake_animated_effects(tracks: &[Value], fps: u32) -> Vec<Value> {
    bake_animated_effects_skip(tracks, fps, &HashSet::new())
}

/// Keyframe slicing for FFmpeg expressions. Clips rendered in the browser
/// (`prerendered` ids) are kept whole: their prerendered frames already contain
/// every animated property.
fn bake_animated_effects_skip(tracks: &[Value], fps: u32, prerendered: &HashSet<String>) -> Vec<Value> {
    let fps = fps.clamp(12, 60);
    let mut out = Vec::with_capacity(tracks.len());
    for track in tracks {
        let kind = s(track, "kind");
        if kind == "audio" {
            out.push(track.clone());
            continue;
        }
        let Some(clips) = track.get("clips").and_then(|c| c.as_array()) else {
            out.push(track.clone());
            continue;
        };
        let mut new_clips = Vec::new();
        for (i, clip) in clips.iter().enumerate() {
            let skip = prerendered.contains(s(clip, "id"));
            let ck = s(clip, "kind");
            let remap_on = clip
                .get("timeRemap")
                .map(|t| {
                    flag(t, "enabled", false)
                        && t.get("keys").and_then(|k| k.as_array()).map(|a| a.len() >= 2).unwrap_or(false)
                })
                .unwrap_or(false);
            // Adjustment and text layers animate effects, colour, opacity and
            // typography through the same slice baker. Their fades do not exist
            // (adjustment/text never join the clip-transition chain).
            let timed_source = ck == "video" && (flag(clip, "reverse", false) || remap_on);
            let can_bake = !skip
                && matches!(ck, "video" | "image" | "solid" | "adjustment" | "text")
                && !timed_source
                && clip_needs_kf_bake(clip);
            if can_bake {
                // Same transition fade windows build_plan derives from the
                // neighbours, computed on the unsliced clip list.
                let start = num(clip, "start", 0.0);
                let dur = num(clip, "duration", 0.0).max(0.05);
                let mut fi = 0.0;
                if i > 0 {
                    let prev = &clips[i - 1];
                    let prev_end = num(prev, "start", 0.0) + num(prev, "duration", 0.0);
                    if (prev_end - start).abs() < 0.35 {
                        if let Some(tr) = prev.get("transitionOut").filter(|t| t.is_object()) {
                            fi = num(tr, "duration", 0.8).clamp(0.05, dur * 0.9);
                        }
                    }
                }
                let mut fo = 0.0;
                if i + 1 < clips.len() {
                    let next = &clips[i + 1];
                    if (num(next, "start", 0.0) - (start + dur)).abs() < 0.35 {
                        if let Some(tr) = clip.get("transitionOut").filter(|t| t.is_object()) {
                            fo = num(tr, "duration", 0.8).clamp(0.05, dur * 0.9);
                        }
                    }
                }
                let touches_transition = ck != "adjustment"
                    && ck != "text"
                    && (fi > 0.01
                        || fo > 0.01
                        || clip.get("transitionOut").map(|t| t.is_object()).unwrap_or(false));
                let fades = if touches_transition { Some((fi, fo, dur)) } else { None };
                new_clips.extend(bake_animated_clip(clip, fps as f64, fades));
            } else if timed_source && clip_needs_kf_bake(clip) && !skip {
                new_clips.push(thin_dense_keyframes(clip, KF_EXPR_MAX_POINTS));
            } else {
                new_clips.push(clip.clone());
            }
        }
        let mut nt = track.clone();
        nt["clips"] = Value::Array(new_clips);
        out.push(nt);
    }
    out
}

/// Color, detail, temperature and effect chain shared by layer clips and
/// adjustment layers. Keyframed exposure/contrast/saturation/hue are baked
/// into per-frame filter expressions.
fn color_filters(clip: &Value, w: u32, h: u32, allow_kf: bool) -> Vec<String> {
    let mut chain: Vec<String> = Vec::new();
    let color = clip.get("color").cloned().unwrap_or_else(|| json!({}));
    let map_b = |v: f64| (v / 100.0 * 0.45).clamp(-1.0, 1.0);
    let map_c = |v: f64| (1.0 + v / 100.0).clamp(0.1, 4.0);
    let map_s = |v: f64| (1.0 + v / 100.0).clamp(0.0, 4.0);
    let exposure = num(&color, "exposure", 0.0).clamp(-200.0, 200.0);
    let contrast = map_c(num(&color, "contrast", 0.0));
    let saturation = map_s(num(&color, "saturation", 0.0));
    let brightness = map_b(exposure);
    let (eb, ec, es) = if allow_kf {
        (
            kf_expr(clip, "color.exposure", map_b),
            kf_expr(clip, "color.contrast", map_c),
            kf_expr(clip, "color.saturation", map_s),
        )
    } else {
        (None, None, None)
    };
    if eb.is_some() || ec.is_some() || es.is_some() {
        let b = eb.unwrap_or_else(|| format!("{brightness:.4}"));
        let c = ec.unwrap_or_else(|| format!("{contrast:.4}"));
        let s = es.unwrap_or_else(|| format!("{saturation:.4}"));
        chain.push(format!(
            "eq=brightness='{b}':contrast='{c}':saturation='{s}':eval=frame"
        ));
    } else if exposure.abs() > 0.01 || (contrast - 1.0).abs() > 0.01 || (saturation - 1.0).abs() > 0.01 {
        chain.push(format!(
            "eq=brightness={brightness:.4}:contrast={contrast:.4}:saturation={saturation:.4}"
        ));
    }
    let hue = num(&color, "hue", 0.0);
    let hue_kf = if allow_kf { kf_expr(clip, "color.hue", |v| v) } else { None };
    if let Some(expr) = hue_kf {
        chain.push(format!("hue=h='{expr}'"));
    } else if hue.abs() > 0.2 {
        chain.push(format!("hue=h={hue:.2}"));
    }
    let vib = num(&color, "vibrance", 0.0);
    if vib.abs() > 0.3 {
        chain.push(format!("vibrance=intensity={:.3}", (vib / 100.0 * 0.8).clamp(-2.0, 2.0)));
    }
    let detail = (num(&color, "sharpen", 0.0) * 1.15 + num(&color, "clarity", 0.0) * 0.55) / 70.0;
    if detail > 0.05 {
        chain.push(format!("unsharp=5:5:{:.3}:5:5:0", detail.clamp(0.05, 2.5)));
    }
    let temp = num(&color, "temperature", 0.0);
    if temp.abs() > 0.5 {
        let kelvin = (6500.0 - temp * 32.0).clamp(1200.0, 12000.0);
        chain.push(format!("colortemperature=temperature={kelvin:.0}:mix=0.85"));
    }
    let tint = num(&color, "tint", 0.0);
    if tint.abs() > 0.5 {
        let gm = (-tint / 100.0 * 0.22).clamp(-0.6, 0.6);
        chain.push(format!("colorbalance=gm={gm:.3}"));
    }
    let fade = num(&color, "fade", 0.0);
    if fade > 0.5 {
        let lift = (fade / 100.0).clamp(0.0, 1.0) * 0.32;
        chain.push(format!(
            "colorlevels=romin={:.3}:romax=1:gomin={:.3}:gomax=1:bomin={:.3}:bomax=1",
            lift * 0.135,
            lift * 0.14,
            lift * 0.16
        ));
    }
    let grain = num(&color, "grain", 0.0);
    if grain > 0.5 {
        chain.push(format!("noise=alls={:.0}:allf=t+u", (grain * 0.38).clamp(2.0, 45.0)));
    }
    if num(&color, "vignette", 0.0) > 1.0 {
        chain.push("vignette=PI/4".to_string());
    }
    if let Some(effects) = clip.get("effects").and_then(|e| e.as_array()) {
        for eff in effects {
            let id = s(eff, "effectId");
            let params = eff.get("params").cloned().unwrap_or_else(|| json!({}));
            apply_effect_filter(eff, &mut chain, w, h);
            push_pixelate(&mut chain, id, &params, w, h);
        }
    }
    chain
}

fn overlay_filters(
    id: &str,
    params: &Value,
    w: u32,
    h: u32,
    opacity: f64,
    rotation: f64,
    fade_in: f64,
    fade_out: f64,
    dur: f64,
    base: &str,
    layer_label: &str,
    next_base: &str,
) -> Vec<String> {
    let _ = (id, params);
    let mut filters = Vec::new();
    if fade_in > 0.01 {
        let d = fade_in.min(dur * 0.9);
        filters.push(format!(
            "[{layer_label}]format=rgba,fade=t=in:st=0:d={d:.3}:alpha=1[layerfade]"
        ));
        filters.push(format!(
            "[{base}][layerfade]overlay=0:0:eof_action=pass[{next_base}]"
        ));
    } else if fade_out > 0.01 {
        let d = fade_out.min(dur * 0.9);
        filters.push(format!(
            "[{layer_label}]fade=t=out:st={:.3}:d={d:.3}:alpha=1[layerfade]",
            (dur - d).max(0.0)
        ));
        filters.push(format!(
            "[{base}][layerfade]overlay=0:0:eof_action=pass[{next_base}]"
        ));
    } else {
        filters.push(format!(
            "[{base}][{layer_label}]overlay=0:0:eof_action=pass[{next_base}]"
        ));
    }
    let _ = (w, h, opacity, rotation);
    filters
}

struct Plan {
    args: Vec<String>,
    duration: f64,
}

struct Layer {
    start: f64,
    end: f64,
    dur: f64,
    track_order: usize,
    clip_order: usize,
    filter: String, // complete chain producing [layerN]
    fade_in: f64,
    fade_out: f64,
}

/// An adjustment-layer clip: its filter chain is applied to the composite
/// during [start, end], affecting every layer below its track.
struct AdjustOp {
    track_order: usize,
    start: f64,
    end: f64,
    filter: String,
}

/// Flatten compound clips into ordinary tracks/clips so the FFmpeg planner can
/// export their nested layers. The compound clip's own transform/effects are
/// not applied in export (documented in the inspector).
#[allow(dead_code)]
fn expand_compound_tracks(tracks: &[Value]) -> Vec<Value> {
    expand_compound_tracks_skip(tracks, &HashSet::new())
}

/// Flatten compound clips into ordinary tracks/clips. Compounds rendered in the
/// browser (`prerendered` ids) stay whole: their frames already contain every
/// nested layer, transform and effect.
fn expand_compound_tracks_skip(tracks: &[Value], prerendered: &HashSet<String>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for track in tracks {
        let kind = s(track, "kind");
        let clips = track
            .get("clips")
            .and_then(|c| c.as_array())
            .cloned()
            .unwrap_or_default();
        let has_compound = kind != "audio"
            && clips
                .iter()
                .any(|c| s(c, "kind") == "compound" && !prerendered.contains(s(c, "id")));
        if !has_compound {
            out.push(track.clone());
            continue;
        }
        let mut base_clips: Vec<Value> = Vec::new();
        let mut expanded_tracks: Vec<Value> = Vec::new();
        for clip in clips {
            if s(&clip, "kind") != "compound" || prerendered.contains(s(&clip, "id")) {
                base_clips.push(clip);
                continue;
            }
            let Some(inner) = clip.get("compound").and_then(|c| c.get("project")) else {
                continue;
            };
            let cstart = num(&clip, "start", 0.0).max(0.0);
            let cdur = num(&clip, "duration", 0.0).max(0.05);
            let inner_tracks = inner
                .get("tracks")
                .and_then(|t| t.as_array())
                .cloned()
                .unwrap_or_default();
            for it in inner_tracks {
                if s(&it, "kind") == "audio" {
                    continue;
                }
                let mut nt = it.clone();
                nt["kind"] = json!("overlay");
                let mut nc: Vec<Value> = Vec::new();
                if let Some(ics) = it.get("clips").and_then(|c| c.as_array()) {
                    for c in ics {
                        let cs = num(c, "start", 0.0);
                        let ce = cs + num(c, "duration", 0.0);
                        if cs >= cdur - 0.001 || ce <= 0.0 {
                            continue;
                        }
                        let d = ce.min(cdur) - cs.max(0.0);
                        if d <= 0.02 {
                            continue;
                        }
                        let mut cc = c.clone();
                        cc["start"] = json!(cstart + cs.max(0.0));
                        cc["duration"] = json!(d);
                        nc.push(cc);
                    }
                }
                if !nc.is_empty() {
                    nt["clips"] = Value::Array(nc);
                    expanded_tracks.push(nt);
                }
            }
        }
        let expanded_tracks = expand_compound_tracks_skip(&expanded_tracks, prerendered);
        if !base_clips.is_empty() {
            let mut bt = track.clone();
            bt["clips"] = Value::Array(base_clips);
            out.push(bt);
        }
        out.extend(expanded_tracks);
    }
    out
}

/// Collect 3D Camera clips from camera tracks in track order. The preview
/// uses the first non-hidden camera clip that covers the current time.
fn camera_clips(tracks: &[Value]) -> Vec<(f64, f64, Value)> {
    let mut out = Vec::new();
    for track in tracks {
        if s(track, "kind") != "camera" || flag(track, "hidden", false) {
            continue;
        }
        let Some(clips) = track.get("clips").and_then(|c| c.as_array()) else {
            continue;
        };
        for clip in clips {
            if s(clip, "kind") != "camera" {
                continue;
            }
            let empty = json!({});
            let props = clip.get("props").unwrap_or(&empty);
            if !flag(props, "camEnabled", true) {
                continue;
            }
            let start = num(clip, "start", 0.0).max(0.0);
            let end = start + num(clip, "duration", 0.0).max(0.05);
            out.push((start, end, clip.clone()));
        }
    }
    out
}

/// Camera parameter expression in layer-local time `t`. Camera keyframes use
/// camera-local time, so a key at `tk` moves to `t = tk - shift` with
/// `shift = clip_start - cam_start`. Returns `(expr, Some(value))` for a
/// static parameter and `(expr, None)` when it is keyframed.
fn cam_prop_expr(cam: &Value, key: &str, shift: f64) -> (String, Option<f64>) {
    let pts = kf_points(cam, &format!("props.{key}"));
    if pts.is_empty() {
        let empty = json!({});
        let props = cam.get("props").unwrap_or(&empty);
        let def = if key == "camZoom" { 100.0 } else { 0.0 };
        let v = num(props, key, def);
        return (format!("{v:.5}"), Some(v));
    }
    let f = |v: f64| format!("{v:.5}");
    // Flat clamped sum (see kf_expr_t): camera keyframes can also be dense, and
    // a nested if() chain would hit FFmpeg's expression nesting limit.
    let mut expr = f(pts[0].1);
    for i in 0..pts.len().saturating_sub(1) {
        let (t0, v0) = pts[i];
        let (t1, v1) = pts[i + 1];
        let dt = t1 - t0;
        if dt <= 1e-6 || (v1 - v0).abs() < 1e-9 {
            continue;
        }
        expr.push_str(&format!(
            "+({})*clip((t-{})/{},0,1)",
            f(v1 - v0),
            f(t0 - shift),
            f(dt)
        ));
    }
    (expr, None)
}

/// Camera transform for one 3D layer clip as FFmpeg expressions in
/// layer-local time `t`. This mirrors the preview `cameraLayerTransform`: an
/// orbit camera around the z = 0 pivot. `x_pct_expr` / `y_pct_expr` are the
/// layer's transform position (percent, before the camera). The camera orbits
/// by yaw (Orbit) and pitch (Tilt), trucks with pan, dollies with camZ and
/// zooms with camZoom; the layer centre is projected through the same pinhole
/// model as the preview and the layer plane is foreshortened by cos(yaw) /
/// cos(pitch).
struct CamExport {
    x_expr: String,
    y_expr: String,
    scale_x_expr: String,
    scale_y_expr: String,
    rot: Option<String>,
    rot_bound: f64,
}

fn camera_export_layer(
    cams: &[(f64, f64, Value)],
    props: &Value,
    clip_start: f64,
    dur: f64,
    x_pct_expr: &str,
    y_pct_expr: &str,
) -> Option<CamExport> {
    if !flag(props, "is3D", false) {
        return None;
    }
    // (layer-local start, layer-local end, camera, keyframe shift, covers clip)
    let mut active: Vec<(f64, f64, &Value, f64, bool)> = Vec::new();
    for (cs, ce, cam) in cams {
        let ls = cs - clip_start;
        let le = ce - clip_start;
        if le <= 0.001 || ls >= dur - 0.001 {
            continue;
        }
        let full = ls <= 0.001 && le >= dur - 0.001;
        active.push((ls, le, cam, clip_start - cs, full));
    }
    if active.is_empty() {
        return None;
    }
    // Spans after the first one that covers the whole clip can never win.
    if let Some(full_idx) = active.iter().position(|a| a.4) {
        active.truncate(full_idx + 1);
    }
    let keys = [
        "camX", "camY", "camZ", "camZoom", "camRotX", "camRotY", "camRotZ",
    ];
    let mut any_effect = false;
    for (_, _, cam, shift, _) in &active {
        for key in keys {
            let (_, st) = cam_prop_expr(cam, key, *shift);
            let def = if key == "camZoom" { 100.0 } else { 0.0 };
            match st {
                None => any_effect = true,
                Some(v) => {
                    if (v - def).abs() > 1e-6 {
                        any_effect = true;
                    }
                }
            }
        }
    }
    if !any_effect {
        return None;
    }
    // Early camera spans win over later overlapping ones, like the preview.
    let gate = |key: &str, neutral: &str| -> String {
        let mut expr = neutral.to_string();
        for (ls, le, cam, shift, full) in active.iter().rev() {
            let (e, _) = cam_prop_expr(cam, key, *shift);
            if *full {
                expr = e;
            } else {
                expr = format!("if(between(t,{ls:.4},{le:.4}),{e},{expr})");
            }
        }
        expr
    };
    let cam_x = gate("camX", "0");
    let cam_y = gate("camY", "0");
    let cam_z = gate("camZ", "0");
    let cam_zoom = gate("camZoom", "100");
    let cam_rx = gate("camRotX", "0");
    let cam_ry = gate("camRotY", "0");
    let cam_rz = gate("camRotZ", "0");
    let z_units = num(props, "z", 0.0).clamp(-100.0, 100.0) * 4.0;
    // Reference-frame geometry (960x540), matching the preview. x0/y0 are the
    // layer centre relative to the camera pivot in reference pixels; the pan
    // subtraction happens in camera space (truck along camera right/up).
    let yaw = format!("(clip(({cam_ry}),-80,80)*PI/180)");
    let pitch = format!("(clip(({cam_rx}),-80,80)*PI/180)");
    let dist = format!("max(140,1000-clip(({cam_z}),-100,100)*4)");
    let zoom = format!("(clip(({cam_zoom}),10,400)/100)");
    let x0 = format!("(({x_pct_expr})*9.6)");
    let y0 = format!("(({y_pct_expr})*5.4)");
    let z = format!("{z_units:.4}");
    let xc = format!("((({x0})*cos({yaw})-({z})*sin({yaw}))-(({cam_x})*9.6))");
    let yc = format!(
        "((((({x0})*sin({yaw})+({z})*cos({yaw}))*sin({pitch}))+({y0})*cos({pitch}))-(({cam_y})*5.4))"
    );
    let zc = format!(
        "(({dist})-({x0})*sin({yaw})*cos({pitch})+({y0})*sin({pitch})-({z})*cos({yaw})*cos({pitch}))"
    );
    let depth = format!("(1000*{zoom}/max(140,{zc}))");
    let x_expr = format!("(({xc})*({depth})/9.6)");
    let y_expr = format!("(({yc})*({depth})/5.4)");
    let scale_x_expr = format!("({depth})*max(0.15,cos({yaw}))");
    let scale_y_expr = format!("({depth})*max(0.15,cos({pitch}))");
    // Roll stays None when no active camera has roll, so plain dolly/pan
    // layers do not pay for a rotated padded frame.
    let mut rot_bound = 0.0f64;
    let mut roll_keyed = false;
    for (_, _, cam, _, _) in &active {
        let pts = kf_points(cam, "props.camRotZ");
        if pts.is_empty() {
            let empty = json!({});
            let v = num(cam.get("props").unwrap_or(&empty), "camRotZ", 0.0);
            rot_bound = rot_bound.max(v.abs());
        } else {
            roll_keyed = true;
            rot_bound = rot_bound.max(pts.iter().map(|(_, v)| v.abs()).fold(0.0, f64::max));
        }
    }
    let rot = if roll_keyed || rot_bound > 1e-6 { Some(cam_rz) } else { None };
    Some(CamExport {
        x_expr,
        y_expr,
        scale_x_expr,
        scale_y_expr,
        rot,
        rot_bound: rot_bound.max(0.0),
    })
}

fn build_plan(
    state: &AppState,
    project: &Value,
    opts: &ExportOptions,
    work_dir: &Path,
) -> Result<Plan, String> {
    let (w, h) = output_dimensions(project, &opts.resolution);
    let fps = opts.fps.clamp(12, 60);
    let raw_tracks = project
        .get("tracks")
        .and_then(|t| t.as_array())
        .cloned()
        .unwrap_or_default();
    // Clips rendered by the browser (options.prerender) keep their whole clip
    // and are handled as PNG sequences below.
    let prerender_ids: HashSet<String> = opts
        .prerender
        .as_ref()
        .map(|p| p.clips.keys().cloned().collect())
        .unwrap_or_default();
    let tracks = expand_compound_tracks_skip(&raw_tracks, &prerender_ids);
    // Keyframed effect / colour settings are baked into short slices so the
    // exported video animates the same way as the live preview.
    let tracks = bake_animated_effects_skip(&tracks, fps, &prerender_ids);
    let cams = camera_clips(&tracks);
    let mut duration = 0.0f64;
    for track in &tracks {
        if let Some(clips) = track.get("clips").and_then(|c| c.as_array()) {
            for clip in clips {
                // Camera layers drive 3D layers; they never extend the timeline.
                if s(clip, "kind") == "camera" {
                    continue;
                }
                let end = num(clip, "start", 0.0) + num(clip, "duration", 0.0);
                if end > duration {
                    duration = end;
                }
            }
        }
    }
    if duration <= 0.05 {
        return Err("Add at least one clip to the timeline before exporting.".to_string());
    }
    if duration > 3600.0 {
        return Err("Export is limited to timelines under 60 minutes.".to_string());
    }

    let mut inputs: Vec<String> = Vec::new();
    let mut filters: Vec<String> = Vec::new();
    let mut layers: Vec<Layer> = Vec::new();
    let mut adjustments: Vec<AdjustOp> = Vec::new();
    let mut audio_labels: Vec<String> = Vec::new();
    let mut temp_counter = 0usize;

    // Track order in the project is top-to-bottom. Reverse it for compositing.
    let mut track_indices: Vec<usize> = (0..tracks.len()).collect();
    track_indices.reverse();

    for (order, &ti) in track_indices.iter().enumerate() {
        let track = &tracks[ti];
        let track_kind = s(track, "kind");
        if track_kind == "audio" {
            continue;
        }
        if flag(track, "hidden", false) {
            continue;
        }
        let mut clips: Vec<&Value> = track
            .get("clips")
            .and_then(|c| c.as_array())
            .map(|a| a.iter().collect())
            .unwrap_or_default();
        clips.sort_by(|a, b| {
            num(a, "start", 0.0)
                .partial_cmp(&num(b, "start", 0.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for (ci, clip) in clips.iter().enumerate() {
            let kind = s(clip, "kind");
            if kind == "adjustment" {
                let adj_start = num(clip, "start", 0.0).max(0.0);
                let adj_dur = num(clip, "duration", 0.0).max(0.05);
                let adj_props = clip.get("props").cloned().unwrap_or_else(|| json!({}));
                let adj_opacity = (num(&adj_props, "opacity", 100.0) / 100.0).clamp(0.0, 1.0);
                let mut chain = color_filters(clip, w, h, true);
                if adj_opacity < 0.999 {
                    if adj_opacity <= 0.001 {
                        chain.clear();
                    } else {
                        chain.push(format!("colorchannelmixer=aa={adj_opacity:.4}"));
                    }
                }
                if !chain.is_empty() {
                    adjustments.push(AdjustOp {
                        track_order: order,
                        start: adj_start,
                        end: adj_start + adj_dur,
                        filter: chain.join(","),
                    });
                }
                continue;
            }
            if kind == "audio" {
                continue;
            }
            let start = num(clip, "start", 0.0).max(0.0);
            let dur = num(clip, "duration", 0.0).max(0.05);
            let props = clip.get("props").cloned().unwrap_or_else(|| json!({}));
            let opacity_base = (num(&props, "opacity", 100.0) / 100.0).clamp(0.0, 1.0);
            let rotation_base = num(&props, "rotation", 0.0);
            // Plain Transform effects: every enabled one adds to the clip
            // transform like the preview — position, rotation, blur and skew
            // are summed, scale and opacity are multiplied, and the skew
            // direction comes from the last effect that has skew. Each slider
            // can be keyframed on its own, so keyed terms stay expressions.
            let tfxs = enabled_transform_fxs(clip);
            let mut tfx_skew = 0.0;
            let mut tfx_skew_dir = 0.0;
            let mut tfx_blur = 0.0;
            let scale_base = (num(&props, "scale", 100.0) / 100.0).clamp(0.02, 8.0);
            let mut x_terms: Vec<(Option<String>, f64)> =
                vec![(kf_expr(clip, "props.x", |v| v), num(&props, "x", 0.0))];
            let mut y_terms: Vec<(Option<String>, f64)> =
                vec![(kf_expr(clip, "props.y", |v| v), num(&props, "y", 0.0))];
            let mut scale_terms: Vec<(Option<String>, f64)> = vec![(
                kf_expr(clip, "props.scale", |v| (v / 100.0).clamp(0.02, 8.0)),
                scale_base,
            )];
            let mut rot_terms: Vec<(Option<String>, f64)> =
                vec![(kf_expr(clip, "props.rotation", |v| v), rotation_base)];
            let op_map = |v: f64| (v / 100.0).clamp(0.0, 1.0);
            let mut op_terms: Vec<(Option<String>, f64)> =
                vec![(kf_expr_t(clip, "props.opacity", op_map, "t"), opacity_base)];
            let mut op_terms_disp: Vec<(Option<String>, f64)> =
                vec![(kf_expr_t(clip, "props.opacity", op_map, "T"), opacity_base)];
            for fx in &tfxs {
                let id = s(fx, "id");
                let empty = json!({});
                let p = fx.get("params").unwrap_or(&empty);
                let x = num(p, "x", 0.0);
                let y = num(p, "y", 0.0);
                let sc = (num(p, "scale", 100.0) / 100.0).clamp(0.02, 8.0);
                let rot = num(p, "rotation", 0.0);
                let op = (num(p, "opacity", 100.0) / 100.0).clamp(0.0, 1.0);
                tfx_blur += num(p, "blur", 0.0).max(0.0);
                let sk = num(p, "skew", 0.0);
                if sk.abs() > 0.01 {
                    tfx_skew += sk;
                    tfx_skew_dir = num(p, "skewDirection", 0.0);
                }
                x_terms.push((fx_kf(clip, id, "x", "t", |v| v), x));
                y_terms.push((fx_kf(clip, id, "y", "t", |v| v), y));
                scale_terms.push((fx_kf(clip, id, "scale", "t", |v| (v / 100.0).clamp(0.02, 8.0)), sc));
                rot_terms.push((fx_kf(clip, id, "rotation", "t", |v| v), rot));
                op_terms.push((fx_kf(clip, id, "opacity", "t", op_map), op));
                op_terms_disp.push((fx_kf(clip, id, "opacity", "T", op_map), op));
            }
            let (mut x_kf, x_pct) = merge_sum(x_terms);
            let (mut y_kf, y_pct) = merge_sum(y_terms);
            let (mut scale_kf, scale_f) = merge_mul(scale_terms);
            let (mut rot_kf, rotation_deg) = merge_sum(rot_terms);
            let (op_kf, opacity) = merge_mul(op_terms);
            let (op_kf_disp, _) = merge_mul(op_terms_disp);
            // Build the pre-camera transform expressions, then wrap them in the
            // 3D camera model (3D layers only; text uses its own drawtext
            // transform and is handled by the browser prerender path).
            let xe_raw = x_kf.clone().unwrap_or_else(|| format!("{x_pct:.5}"));
            let ye_raw = y_kf.clone().unwrap_or_else(|| format!("{y_pct:.5}"));
            let se_raw = scale_kf.clone().unwrap_or_else(|| format!("{scale_f:.5}"));
            let cam_fx = if kind != "text" && flag(&props, "is3D", false) && !cams.is_empty() {
                camera_export_layer(&cams, &props, start, dur, &xe_raw, &ye_raw)
            } else {
                None
            };
            let mut scale_x_kf: Option<String> = None;
            let mut scale_y_kf: Option<String> = None;
            if let Some(cm) = &cam_fx {
                x_kf = Some(cm.x_expr.clone());
                y_kf = Some(cm.y_expr.clone());
                scale_x_kf = Some(format!("(({se_raw})*({}))", cm.scale_x_expr));
                scale_y_kf = Some(format!("(({se_raw})*({}))", cm.scale_y_expr));
                scale_kf = scale_x_kf.clone();
                if let Some(roll) = &cm.rot {
                    rot_kf = Some(match &rot_kf {
                        Some(base) => format!("(({base})+({roll}))"),
                        None => format!("(({roll})+{rotation_deg:.5})"),
                    });
                }
            }
            let blur_pct = num(&props, "blur", 0.0).max(0.0) + tfx_blur;
            // Preview blurs the transformed clip with CSS blur(), whose length is
            // the Gaussian standard deviation, scaled to the frame like the canvas:
            // blur * 0.055 * (width / 640). Blur is applied after the transform.
            let blur_sigma = if blur_pct > 0.2 { (blur_pct * 0.055 * (w as f64 / 640.0)).clamp(0.2, 60.0) } else { 0.0 };
            let blur_pad = if blur_sigma > 0.0 { (blur_sigma * 3.0).ceil() as u32 + 2 } else { 0 };
            let blur_m = blur_pad as f64;
            // Skew. The preview applies R(dir) * Shx(k) * R(-dir) in canvas
            // space. FFmpeg's shear maps X' = X - shx*Y, Y' = Y - shy*X, so an
            // axis-aligned direction (0/90/180/270 degrees) is one shear, while
            // other directions use rotate(-dir) -> shear(shx=-k) -> rotate(dir),
            // whose product is exactly the preview matrix for every direction.
            let sk_k = (tfx_skew / 100.0).clamp(-1.0, 1.0);
            let mut sk_a = tfx_skew_dir.to_radians();
            // The matrix repeats every 180 degrees; keep the intermediate
            // rotations within (-90, 90] degrees to limit their bounding box.
            let tau = std::f64::consts::PI;
            while sk_a > tau / 2.0 {
                sk_a -= tau;
            }
            while sk_a <= -tau / 2.0 {
                sk_a += tau;
            }
            let (sk_sa, sk_ca) = sk_a.sin_cos();
            let shx = (-sk_k * sk_ca * sk_ca).clamp(-2.0, 2.0);
            let shy = (sk_k * sk_sa * sk_sa).clamp(-2.0, 2.0);
            let sk_oblique = tfx_skew.abs() > 0.05 && (sk_sa * sk_ca).abs() > 0.002;
            let tfx_shear_active =
                tfx_skew.abs() > 0.05 && (sk_oblique || shx.abs() > 1e-4 || shy.abs() > 1e-4);
            let rot_kf_on = rot_kf.is_some();
            let rot_active = rot_kf_on || rotation_deg.abs() > 0.05;
            let transformed = x_kf.is_some()
                || y_kf.is_some()
                || scale_kf.is_some()
                || x_pct.abs() > 0.05
                || y_pct.abs() > 0.05
                || (scale_f - 1.0).abs() > 0.002;
            // Scaled or moved clips with rotation/skew need a padded transparent
            // frame so the layer is not clipped before it is placed on canvas.
            // Oblique skew runs its three-stage chain on a padded frame too.
            let geom_pad = (transformed && (tfx_shear_active || rot_active)) || sk_oblique;
            let mut rot_max = rotation_deg.abs();
            if rot_kf_on {
                // Upper bound for the padded rotation frame: each keyed rotation
                // source contributes its largest |keyframe value|; static parts
                // are added directly.
                let mut bound = rotation_base.abs();
                let prop_kfs = kf_raw(clip, "props.rotation");
                if !prop_kfs.is_empty() {
                    bound += prop_kfs.iter().map(|(_, v, _)| v.abs()).fold(0.0, f64::max);
                }
                for fx in &tfxs {
                    let id = s(fx, "id");
                    if id.is_empty() {
                        continue;
                    }
                    let kfs = kf_raw(clip, &format!("fx.{id}.rotation"));
                    if kfs.is_empty() {
                        let empty = json!({});
                        let p = fx.get("params").unwrap_or(&empty);
                        bound += num(p, "rotation", 0.0).abs();
                    } else {
                        bound += kfs.iter().map(|(_, v, _)| v.abs()).fold(0.0, f64::max);
                    }
                }
                rot_max = rot_max.max(bound);
            }
            let rot_max = match &cam_fx {
                Some(cm) if cm.rot.is_some() => rot_max.max(cm.rot_bound),
                _ => rot_max,
            };
            let rot_max = rot_max.min(360.0);
            let half_w = w as f64 / 2.0;
            let half_h = h as f64 / 2.0;
            // Content half-extents after the skew about the frame centre.
            let (hx, hy) = if sk_oblique {
                let rx = (w as f64 * sk_ca.abs() + h as f64 * sk_sa.abs()) / 2.0;
                let ry = (w as f64 * sk_sa.abs() + h as f64 * sk_ca.abs()) / 2.0;
                (rx + sk_k.abs() * ry + blur_m, ry + blur_m)
            } else {
                (half_w + shx.abs() * half_h + blur_m, half_h + shy.abs() * half_w + blur_m)
            };
            let d_side = even((hx * 2.0).max(hy * 2.0).max(w.max(h) as f64));
            let rot_c = rot_max.to_radians();
            let mut rw_b = 0.0f64;
            let mut rh_b = 0.0f64;
            for i in 0..=24 {
                let th = rot_c * i as f64 / 24.0;
                let (s, c) = th.sin_cos();
                rw_b = rw_b.max(2.0 * (hx * c + hy * s));
                rh_b = rh_b.max(2.0 * (hx * s + hy * c));
            }
            let (frame_w, frame_h): (u32, u32) = if geom_pad {
                if rot_active {
                    (even(rw_b).max(2), even(rh_b).max(2))
                } else {
                    (d_side, d_side)
                }
            } else {
                (w, h)
            };

            // Transition fades: previous clip's outgoing transition gives fade-in;
            // this clip's outgoing transition gives fade-out when a next clip exists.
            // Baked transition slices carry their own fade window in clip-local
            // time (`_fadeAt` / `_fadeD` / `_fadeIn` / `_fadeOut`) instead.
            let mut fade_in = 0.0;
            let mut fade_out = 0.0;
            let slice_fades = clip.get("_fadeAt").and_then(|v| v.as_f64()).map(|at| {
                (
                    at,
                    num(clip, "_fadeD", dur).max(dur),
                    num(clip, "_fadeIn", 0.0),
                    num(clip, "_fadeOut", 0.0),
                )
            });
            if let Some((_, _, fi, fo)) = slice_fades {
                fade_in = fi;
                fade_out = fo;
            } else {
                if ci > 0 {
                    let prev = clips[ci - 1];
                    let prev_end = num(prev, "start", 0.0) + num(prev, "duration", 0.0);
                    if (prev_end - start).abs() < 0.35 {
                        if let Some(tr) = prev.get("transitionOut").filter(|t| t.is_object()) {
                            fade_in = num(tr, "duration", 0.8).clamp(0.05, dur * 0.9);
                        }
                    }
                }
                if ci + 1 < clips.len() {
                    let next = clips[ci + 1];
                    let end = start + dur;
                    let next_start = num(next, "start", 0.0);
                    if (next_start - end).abs() < 0.35 {
                        if let Some(tr) = clip.get("transitionOut").filter(|t| t.is_object()) {
                            fade_out = num(tr, "duration", 0.8).clamp(0.05, dur * 0.9);
                        }
                    }
                }
            }

            let layer_idx = layers.len();
            let layer_label = format!("layer{layer_idx}");

            // Browser-prerendered clip: the frontend rendered every frame of
            // this clip at the export size (kinetic text, compound clips,
            // Motion Tile, preview-only effects). The PNG sequence is a
            // complete RGBA layer; FFmpeg only applies opacity and fades.
            if let Some(key) = opts.prerender.as_ref().and_then(|p| p.clips.get(s(clip, "id"))) {
                let pre = opts.prerender.as_ref().expect("prerender checked above");
                let pdir = state.prerender_dir().join(&pre.token).join(key);
                if !pdir.join("000000.png").exists() {
                    return Err(
                        "The browser-rendered frames for this clip are missing. Run the export again."
                            .to_string(),
                    );
                }
                // Frontend frame rule (web/js/prerender.js): PNG k holds output
                // frame n0 + k rendered at clip-local time (n0 + k)/fps - start,
                // with n0 = ceil(start*fps - 1e-6). The layer is placed on the
                // output frame grid at n0/fps, so the overlay framesync picks
                // PNG k for frame n0 + k. Opacity keys and fades run in
                // clip-local time: the sequence PTS is first shifted by
                // (n0/fps - start), trimmed to the clip window, then moved to
                // the output grid.
                let fps_f = fps as f64;
                let n0 = ((start * fps_f) - 1e-6).ceil().max(0.0);
                let n1 = (((start + dur) * fps_f) - 1e-6).ceil().max(n0 + 1.0);
                let p0 = n0 / fps_f;
                let p1 = n1 / fps_f;
                let delta = p0 - start;
                let idx = inputs_count(&inputs);
                inputs.push("-framerate".into());
                inputs.push(fps.to_string());
                inputs.push("-start_number".into());
                inputs.push("0".into());
                inputs.push("-i".into());
                inputs.push(pdir.join("%06d.png").to_string_lossy().to_string());
                let mut chain: Vec<String> = vec![
                    "format=rgba".to_string(),
                    "settb=expr=1/1000000".to_string(),
                    format!("setpts=PTS-STARTPTS+{delta:.6}/TB"),
                ];
                if let Some(op_expr) = &op_kf_disp {
                    chain.push(format!(
                        "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({op_expr})'"
                    ));
                } else {
                    chain.push(format!("colorchannelmixer=aa={opacity:.4}"));
                }
                if fade_in > 0.01 {
                    let d = fade_in.min(dur * 0.9);
                    chain.push(format!("fade=t=in:st=0:d={d:.3}:alpha=1"));
                }
                if fade_out > 0.01 {
                    let d = fade_out.min(dur * 0.9);
                    chain.push(format!(
                        "fade=t=out:st={:.3}:d={d:.3}:alpha=1",
                        (dur - d).max(0.0)
                    ));
                }
                chain.push(format!("trim=start=-0.001:end={dur:.4}"));
                // `settb=1/fps` turns PTS into output frame ticks; `N` is the
                // frame index (PNG k), so N + n0 is the exact output frame.
                chain.push(format!("settb=expr=1/{fps}"));
                chain.push(format!("setpts=N+{n0}"));
                filters.push(format!(
                    "[{idx}:v]fps={fps},{}[{layer_label}]",
                    chain.join(",")
                ));
                layers.push(Layer {
                    start: p0,
                    end: p1,
                    dur,
                    track_order: order,
                    clip_order: ci,
                    filter: String::new(),
                    fade_in: 0.0,
                    fade_out: 0.0,
                });
                continue;
            }

            if kind == "text" {
                let text = s(&props, "text").to_string();
                let text_file = work_dir.join(format!("text_{temp_counter}.txt"));
                temp_counter += 1;
                fs::write(&text_file, text.as_bytes()).map_err(|e| format!("Text file write failed: {e}"))?;
                let color = sanitize_color(s(&props, "color"), "ffffff");
                let weight_bold = props.get("bold").and_then(|b| b.as_bool()).unwrap_or(true);
                let fontsize = (num(&props, "fontSize", 64.0) * h as f64 / 1080.0 * scale_f).max(12.0);
                let _ = weight_bold;
                let x_expr = match &x_kf {
                    Some(e) => format!("(w-text_w)/2+({e})*{w}/100"),
                    None => format!("(w-text_w)/2+{x_pct:.4}*{w}/100"),
                };
                let y_expr = match &y_kf {
                    Some(e) => format!("(h-text_h)/2+({e})*{h}/100"),
                    None => format!("(h-text_h)/2+{y_pct:.4}*{h}/100"),
                };
                let alpha_opt = match &op_kf {
                    Some(e) => format!("'({e})'"),
                    None => format!("{opacity:.3}"),
                };
                let box_opt = if flag(&props, "box", false) {
                    ":box=1:boxcolor=0x00000088:boxborderw=14"
                } else {
                    ""
                };
                // Camera & Shake effects also work on titles: animate the text
                // layer with the same overscan/roll/moving-crop chain as clips.
                let mut text_fx: Vec<String> = Vec::new();
                if let Some(effects) = clip.get("effects").and_then(|e| e.as_array()) {
                    for eff in effects {
                        if !flag(eff, "enabled", true) {
                            continue;
                        }
                        let params = eff.get("params").cloned().unwrap_or_else(|| json!({}));
                        if let Some(filters) = apply_shake_export(s(eff, "effectId"), &params, w, h) {
                            text_fx.extend(filters);
                        }
                    }
                }
                let fx_suffix = if text_fx.is_empty() {
                    String::new()
                } else {
                    format!(",{}", text_fx.join(","))
                };
                let chain = format!(
                    "color=c=black@0.0:s={w}x{h}:r={fps}:d={dur:.4},format=rgba,drawtext=textfile='{}':{}:fontcolor=0x{}:fontsize={fontsize:.1}:x='{x_expr}':y='{y_expr}':alpha={alpha_opt}{box_opt}{fx_suffix},tpad=stop_mode=clone:stop_duration=1.2,setpts=PTS-STARTPTS+{start:.4}/TB[{}]",
                    filter_escape_path(&text_file),
                    system_font(),
                    color,
                    layer_label
                );
                filters.push(chain);
                layers.push(Layer {
                    start,
                    end: start + dur,
                    dur,
                    track_order: order,
                    clip_order: ci,
                    filter: String::new(),
                    fade_in,
                    fade_out,
                });
                continue;
            }

            let asset_id = s(clip, "assetId");
            let solid_clip = kind == "solid";
            let asset_opt = state.asset(asset_id);
            if !solid_clip {
                let Some(a) = asset_opt.as_ref() else {
                    continue;
                };
                if a.kind == "audio" {
                    continue;
                }
            }
            let has_speed = num(clip, "speed", 1.0);
            let speed = if has_speed.is_finite() && has_speed > 0.05 { has_speed } else { 1.0 };
            let freeze = flag(clip, "freeze", false);
            let in_point = num(clip, "inPoint", 0.0).max(0.0);
            let reversed = flag(clip, "reverse", false);
            let remap_keys: Vec<(f64, f64)> = clip
                .get("timeRemap")
                .filter(|t| flag(t, "enabled", false))
                .and_then(|t| t.get("keys").and_then(|k| k.as_array()))
                .map(|arr| {
                    let mut ks: Vec<(f64, f64)> = arr
                        .iter()
                        .map(|k| (num(k, "t", 0.0).max(0.0), num(k, "value", 0.0).max(0.0)))
                        .collect();
                    ks.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                    ks
                })
                .unwrap_or_default();

            let mut input_args: Vec<String> = Vec::new();
            let mut source_filter: String;
            let idx = inputs_count(&inputs);

            if solid_clip {
                // Solid colour layer: generate a flat clip source the size of the output.
                let color = sanitize_color(s(&props, "solidColor"), "ff5b5b");
                input_args = vec![
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    format!("color=c=0x{color}:s={w}x{h}:r={fps}:d={dur:.4}"),
                ];
                source_filter = format!("[{idx}:v]fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS");
            } else {
                let asset = asset_opt.as_ref().expect("asset checked above");
                if !freeze && kind == "video" && remap_keys.len() >= 2 {
                    // Piecewise-linear time remap: one trimmed/retimed source
                    // segment per consecutive key pair, then concatenate.
                    let eval_at = |t: f64| -> f64 {
                        if t <= remap_keys[0].0 {
                            return remap_keys[0].1;
                        }
                        let last = remap_keys[remap_keys.len() - 1];
                        if t >= last.0 {
                            return last.1;
                        }
                        for pair in remap_keys.windows(2) {
                            let (t0, v0) = pair[0];
                            let (t1, v1) = pair[1];
                            if t >= t0 && t <= t1 {
                                if (t1 - t0).abs() < 1e-6 {
                                    return v1;
                                }
                                return v0 + (v1 - v0) * ((t - t0) / (t1 - t0));
                            }
                        }
                        last.1
                    };
                    let mut pts: Vec<(f64, f64)> = vec![(0.0, eval_at(0.0))];
                    for &(kt, _kv) in &remap_keys {
                        if kt > 0.005 && kt < dur - 0.005 {
                            let v = eval_at(kt);
                            let duplicate = pts.last().map(|p| (kt - p.0).abs() < 0.005).unwrap_or(false);
                            if duplicate {
                                if let Some(prev) = pts.last_mut() {
                                    prev.1 = v;
                                }
                            } else {
                                pts.push((kt, v));
                            }
                        }
                    }
                    let end_v = eval_at(dur);
                    let replace_end = pts.last().map(|p| (dur - p.0).abs() < 0.005).unwrap_or(false);
                    if replace_end {
                        if let Some(prev) = pts.last_mut() {
                            prev.1 = end_v;
                        }
                    } else {
                        pts.push((dur, end_v));
                    }
                    // Preview clamps every remapped source time to the media
                    // length (holding the last frame) before rewinding. Insert
                    // breakpoints where the raw curve crosses 0 or the media
                    // end and clamp each sub-segment so export matches preview.
                    // Keep the clamp this far before EOF so FFmpeg's -ss still
                    // has a decodable frame at the upper bound (preview uses the
                    // video element's last frame, which is the same picture).
                    let max_src = if asset.duration.is_finite() && asset.duration > 0.12 {
                        asset.duration - 0.06
                    } else {
                        f64::MAX
                    };
                    let clamp_src = |v: f64| -> f64 { v.clamp(0.0, max_src) };
                    let mut seg_specs: Vec<(f64, f64, f64, f64)> = Vec::new();
                    for pair in pts.windows(2) {
                        let (t0, r0) = pair[0];
                        let (t1, r1) = pair[1];
                        if t1 - t0 <= 1e-6 {
                            continue;
                        }
                        let mut cuts: Vec<f64> = vec![t0];
                        let dv = r1 - r0;
                        if dv.abs() > 1e-9 {
                            for bound in [0.0_f64, max_src] {
                                if bound.is_finite() {
                                    let tc = t0 + (bound - r0) / dv * (t1 - t0);
                                    if tc > t0 + 0.004 && tc < t1 - 0.008 {
                                        cuts.push(tc);
                                    }
                                }
                            }
                        }
                        cuts.push(t1);
                        cuts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                        cuts.dedup_by(|a, b| (*a - *b).abs() < 0.002);
                        for w in cuts.windows(2) {
                            let (a, b) = (w[0], w[1]);
                            if b - a < 1e-4 {
                                continue;
                            }
                            seg_specs.push((a, clamp_src(eval_at(a)), b, clamp_src(eval_at(b))));
                        }
                    }
                    if seg_specs.is_empty() {
                        let v = clamp_src(eval_at(0.0));
                        seg_specs.push((0.0, v, dur.max(0.02), v));
                    }
                    let mut seg_labels: Vec<String> = Vec::new();
                    for (si, &(t0, v0, t1, v1)) in seg_specs.iter().enumerate() {
                        let seg_dur = (t1 - t0).max(0.005);
                        let span = (v1 - v0).abs();
                        let seg_idx = inputs_count(&inputs);
                        let src_start = v0.min(v1).max(0.0);
                        let read_dur = span.max(0.06);
                        inputs.extend([
                            "-ss".into(),
                            format!("{src_start:.4}"),
                            "-t".into(),
                            format!("{read_dur:.4}"),
                            "-i".into(),
                            asset.path.clone(),
                        ]);
                        let lbl = format!("rs{layer_idx}_{si}");
                        if span < 0.02 {
                            // Held frame: clone one frame for the whole key span.
                            filters.push(format!(
                                "[{seg_idx}:v]setpts=PTS-STARTPTS,fps={fps},trim=end_frame=1,tpad=stop_mode=clone:stop_duration={:.4},trim=duration={seg_dur:.4},setpts=PTS-STARTPTS[{lbl}]",
                                seg_dur + 0.5
                            ));
                        } else {
                            let rev = if v1 < v0 { "reverse," } else { "" };
                            filters.push(format!(
                                "[{seg_idx}:v]setpts=PTS-STARTPTS,{rev}fps={fps},setpts=(PTS-STARTPTS)*{:.6},trim=duration={seg_dur:.4},setpts=PTS-STARTPTS[{lbl}]",
                                seg_dur / span
                            ));
                        }
                        seg_labels.push(format!("[{lbl}]"));
                    }
                    let remap_lbl = format!("remap{layer_idx}");
                    filters.push(format!(
                        "{}concat=n={}:v=1:a=0[{}]",
                        seg_labels.join(""),
                        seg_labels.len(),
                        remap_lbl
                    ));
                    source_filter = format!("[{remap_lbl}]fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS");
                } else if freeze {
                    let frame_path = work_dir.join(format!("freeze_{temp_counter}.png"));
                    temp_counter += 1;
                    let freeze_source = if asset.kind == "image" {
                        prepare_image_path(Path::new(&asset.path), work_dir, &mut temp_counter)?
                    } else {
                        PathBuf::from(&asset.path)
                    };
                    let status = quiet_command(&ffmpeg_bin())
                        .args(["-y", "-v", "error", "-ss", &format!("{in_point:.3}"), "-i"])
                        .arg(&freeze_source)
                        .args(["-frames:v", "1"])
                        .arg(&frame_path)
                        .status()
                        .map_err(|e| format!("ffmpeg could not start: {e}"))?;
                    if !status.success() || !frame_path.exists() {
                        return Err("Could not extract the freeze frame for export.".to_string());
                    }
                    input_args = vec![
                        "-loop".into(),
                        "1".into(),
                        "-framerate".into(),
                        fps.to_string(),
                        "-t".into(),
                        format!("{dur:.4}"),
                        "-i".into(),
                        frame_path.to_string_lossy().to_string(),
                    ];
                    source_filter = format!("[{idx}:v]fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS");
                } else if asset.kind == "image" {
                    let prepared = prepare_image_path(Path::new(&asset.path), work_dir, &mut temp_counter)?;
                    input_args = vec![
                        "-loop".into(),
                        "1".into(),
                        "-framerate".into(),
                        fps.to_string(),
                        "-t".into(),
                        format!("{dur:.4}"),
                        "-i".into(),
                        prepared.to_string_lossy().to_string(),
                    ];
                    source_filter = format!("[{idx}:v]fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS");
                } else {
                    let read_dur = dur * speed;
                    input_args = vec![
                        "-ss".into(),
                        format!("{in_point:.3}"),
                        "-t".into(),
                        format!("{read_dur:.4}"),
                        "-i".into(),
                        asset.path.clone(),
                    ];
                    if reversed {
                        if (speed - 1.0).abs() > 0.02 {
                            source_filter = format!(
                                "[{idx}:v]setpts=PTS-STARTPTS,reverse,fps={fps},setpts=(PTS-STARTPTS)/{speed:.4},trim=duration={dur:.4},setpts=PTS-STARTPTS"
                            );
                        } else {
                            source_filter = format!(
                                "[{idx}:v]setpts=PTS-STARTPTS,reverse,fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS"
                            );
                        }
                    } else if (speed - 1.0).abs() > 0.02 {
                        source_filter = format!(
                            "[{idx}:v]setpts=(PTS-STARTPTS)/{speed:.4},fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS"
                        );
                    } else {
                        source_filter = format!("[{idx}:v]fps={fps},trim=duration={dur:.4},setpts=PTS-STARTPTS");
                    }
                }
            }
            // Hold the final frame past the end of the media so back-to-back
            // clips never expose the dark canvas between layers.
            let uses_remap = !freeze && kind == "video" && remap_keys.len() >= 2;
            let source_left = if solid_clip || freeze || uses_remap {
                f64::INFINITY
            } else {
                match asset_opt.as_ref() {
                    Some(a) if a.kind == "video" => ((a.duration - in_point).max(0.0)) / speed,
                    _ => f64::INFINITY,
                }
            };
            let tail_hold = layer_tail_hold(dur, source_left, fps);
            source_filter.push_str(&format!(
                ",tpad=stop_mode=clone:stop_duration={tail_hold:.4}"
            ));
            inputs.extend(input_args.drain(..));

            // Base look. Fit modes match the canvas renderer: cover fills the
            // frame, contain letterboxes, width/height fit one dimension.
            let fit_mode = s(&props, "fit");
            let mut chain: Vec<String> = Vec::new();
            match fit_mode {
                "contain" => chain.push(format!(
                    "scale={w}:{h}:force_original_aspect_ratio=decrease,format=rgba,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,setsar=1"
                )),
                "width" => chain.push(format!(
                    "scale={w}:-2:flags=bicubic,format=rgba,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,setsar=1"
                )),
                "height" => chain.push(format!(
                    "scale=-2:{h}:flags=bicubic,format=rgba,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black@0.0,setsar=1"
                )),
                _ => chain.push(format!(
                    "scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},setsar=1"
                )),
            }
            chain.extend(color_filters(clip, w, h, true));
            if flag(&props, "invert", false) {
                chain.push("negate".to_string());
            }
            if flag(&props, "flipH", false) {
                chain.push("hflip".to_string());
            }
            if flag(&props, "flipV", false) {
                chain.push("vflip".to_string());
            }
            if let Some(op_expr) = &op_kf_disp {
                chain.push("format=rgba".to_string());
                chain.push(format!(
                    "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({op_expr})'"
                ));
            } else {
                chain.push(format!("format=rgba,colorchannelmixer=aa={opacity:.4}"));
            }
            // Skew and rotation for clips without scale/position: the layer is
            // already canvas-sized, so the canvas crop is the only crop needed.
            // (Oblique skew uses the padded branch below.)
            if !transformed && !sk_oblique {
                if tfx_shear_active {
                    chain.push(format!(
                        "shear=shx={shx:.5}:shy={shy:.5}:fillcolor=black@0.0:interp=bilinear"
                    ));
                }
                if let Some(rot_expr) = &rot_kf {
                    chain.push(format!(
                        "rotate=a='({rot_expr})*PI/180':ow={w}:oh={h}:c=none"
                    ));
                } else if rotation_deg.abs() > 0.05 {
                    let rad = rotation_deg.to_radians();
                    chain.push(format!(
                        "rotate={rad:.6}:ow={w}:oh={h}:c=none"
                    ));
                }
                // Blur the transformed clip on the canvas-sized frame (clipped
                // at the frame edge, like the preview canvas).
                if blur_sigma > 0.0 {
                    chain.push(format!("gblur=sigma={blur_sigma:.3}"));
                }
            }
            if let Some((at, full_d, fi, fo)) = slice_fades {
                // A slice only covers [at, at + dur] of the clip: shift PTS into
                // clip-local time for the fades, then back so keyframe
                // expressions downstream still run on slice-local time.
                let mut fades: Vec<String> = Vec::new();
                if fi > 0.01 && at < fi - 0.005 {
                    fades.push(format!("fade=t=in:st=0:d={fi:.4}:alpha=1"));
                }
                if fo > 0.01 {
                    let fo_start = full_d - fo;
                    if at + dur > fo_start + 0.005 {
                        fades.push(format!("fade=t=out:st={fo_start:.4}:d={fo:.4}:alpha=1"));
                    }
                }
                if !fades.is_empty() {
                    chain.push(format!(
                        "setpts=PTS+{at:.4}/TB,{},setpts=PTS-STARTPTS",
                        fades.join(",")
                    ));
                }
            } else {
                if fade_in > 0.01 {
                    let d = fade_in.min(dur * 0.9);
                    chain.push(format!("fade=t=in:st=0:d={d:.3}:alpha=1"));
                }
                if fade_out > 0.01 {
                    let d = fade_out.min(dur * 0.9);
                    chain.push(format!("fade=t=out:st={:.3}:d={d:.3}:alpha=1", (dur - d).max(0.0)));
                }
            }
            // Position and scale (static or keyframed): render the clip onto a
            // transparent canvas the size of the output so overlays, picture-in-picture
            // and motion animations composite like the preview.
            if transformed || sk_oblique {
                let pre_label = format!("pre{layer_idx}");
                let sc_label = format!("sc{layer_idx}");
                let cv_label = format!("cv{layer_idx}");
                let ov_label = format!("ov{layer_idx}");
                let src_part = format!(
                    "{}[{}];[{}]{}[{}]",
                    source_filter,
                    format!("src{layer_idx}"),
                    format!("src{layer_idx}"),
                    chain.join(","),
                    pre_label
                );
                let mut parts = vec![src_part];
                // Skew / rotation happen before scaling on a padded transparent
                // frame whose centre is the clip centre, like the canvas preview.
                let scaled_from = if geom_pad {
                    let mut cur = pre_label.clone();
                    if d_side != w || d_side != h {
                        let pg = format!("pg{layer_idx}");
                        parts.push(format!(
                            "[{cur}]pad={d_side}:{d_side}:(ow-iw)/2:(oh-ih)/2:color=black@0.0[{pg}]"
                        ));
                        cur = pg;
                    }
                    if tfx_shear_active {
                        let sh = format!("sh{layer_idx}");
                        if sk_oblique {
                            // rotate(-dir) -> shear(shx=-k) -> rotate(dir) equals
                            // the preview skew matrix R(dir) * Shx(k) * R(-dir).
                            let r1 = format!("sr{layer_idx}");
                            let r2 = format!("sl{layer_idx}");
                            parts.push(format!(
                                "[{cur}]rotate={:.6}:ow={d_side}:oh={d_side}:c=none[{r1}]",
                                -sk_a
                            ));
                            parts.push(format!(
                                "[{r1}]shear=shx={:.5}:shy=0:fillcolor=black@0.0:interp=bilinear[{sh}]",
                                -sk_k
                            ));
                            parts.push(format!(
                                "[{sh}]rotate={sk_a:.6}:ow={d_side}:oh={d_side}:c=none[{r2}]"
                            ));
                            cur = r2;
                        } else {
                            parts.push(format!(
                                "[{cur}]shear=shx={shx:.5}:shy={shy:.5}:fillcolor=black@0.0:interp=bilinear[{sh}]"
                            ));
                            cur = sh;
                        }
                    }
                    if rot_active {
                        let rt = format!("rt{layer_idx}");
                        match &rot_kf {
                            Some(rot_expr) => parts.push(format!(
                                "[{cur}]rotate=a='({rot_expr})*PI/180':ow={frame_w}:oh={frame_h}:c=none[{rt}]"
                            )),
                            None => {
                                let rad = rotation_deg.to_radians();
                                parts.push(format!(
                                    "[{cur}]rotate={rad:.6}:ow={frame_w}:oh={frame_h}:c=none[{rt}]"
                                ));
                            }
                        }
                        cur = rt;
                    }
                    cur
                } else {
                    pre_label.clone()
                };
                if let Some(se) = &scale_x_kf {
                    let se_y = scale_y_kf.as_ref().unwrap_or(se);
                    parts.push(format!(
                        "[{scaled_from}]scale=w='max(2,trunc(iw*({se})/2)*2)':h='max(2,trunc(ih*({se_y})/2)*2)':eval=frame[{sc_label}]"
                    ));
                } else if let Some(se) = &scale_kf {
                    parts.push(format!(
                        "[{scaled_from}]scale=w='max(2,trunc(iw*({se})/2)*2)':h=-2:eval=frame[{sc_label}]"
                    ));
                } else if (scale_f - 1.0).abs() > 0.002 {
                    let sw = even(frame_w as f64 * scale_f);
                    let sh = even(frame_h as f64 * scale_f);
                    parts.push(format!("[{scaled_from}]scale={sw}:{sh}[{sc_label}]"));
                } else {
                    parts.push(format!("[{scaled_from}]null[{sc_label}]"));
                }
                // Blur in output space on a transparently padded layer so the
                // soft edge around a scaled clip is not cut off.
                let layer_src = if blur_sigma > 0.0 {
                    let bp = format!("bp{layer_idx}");
                    let bg = format!("bg{layer_idx}");
                    let p2 = blur_pad * 2;
                    parts.push(format!(
                        "[{sc_label}]pad=iw+{p2}:ih+{p2}:(ow-iw)/2:(oh-ih)/2:color=black@0.0[{bp}]"
                    ));
                    parts.push(format!("[{bp}]gblur=sigma={blur_sigma:.3}:steps=2[{bg}]"));
                    bg
                } else {
                    sc_label.clone()
                };
                let xe = x_kf.clone().unwrap_or_else(|| format!("{x_pct:.4}"));
                let ye = y_kf.clone().unwrap_or_else(|| format!("{y_pct:.4}"));
                parts.push(format!(
                    "color=c=black@0.0:s={w}x{h}:r={fps}:d={dur:.4}[{cv_label}]"
                ));
                parts.push(format!(
                    "[{cv_label}][{layer_src}]overlay=x='(W-w)/2+({xe})*W/100':y='(H-h)/2+({ye})*H/100':eof_action=pass:eval=frame:shortest=1[{ov_label}]"
                ));
                parts.push(format!(
                    "[{ov_label}]setpts=PTS-STARTPTS+{start:.4}/TB[{layer_label}]"
                ));
                filters.push(parts.join(";"));
            } else {
                chain.push(format!("setpts=PTS-STARTPTS+{start:.4}/TB"));
                let full = format!("{}[{}];[{}]{}[{}]", source_filter, format!("src{layer_idx}"), format!("src{layer_idx}"), chain.join(","), layer_label);
                filters.push(full);
            }
            layers.push(Layer {
                start,
                end: start + dur,
                dur,
                track_order: order,
                clip_order: ci,
                filter: String::new(),
                fade_in: 0.0,
                fade_out: 0.0,
            });
        }
    }

    if layers.is_empty() {
        return Err("Add a video, image, or text clip before exporting.".to_string());
    }

    // Composite all layers onto the base canvas.
    filters.push(format!(
        "color=c=0x0a0c11:s={w}x{h}:r={fps}:d={duration:.4}[base0]"
    ));
    let mut base = "base0".to_string();
    let mut step = 0usize;
    let mut adj_idx = 0usize;
    for (i, layer) in layers.iter().enumerate() {
        // Adjustment layers apply after all tracks below them are composited
        // and before tracks above them are added.
        while adj_idx < adjustments.len() && adjustments[adj_idx].track_order < layer.track_order {
            let adj = &adjustments[adj_idx];
            base = apply_adjustment(&mut filters, &base, step, adj, duration);
            step += 1;
            adj_idx += 1;
        }
        let next = format!("base{}", step + 1);
        // Half-open window: the next clip owns the boundary frame, and the
        // padded layer tail covers every frame before `end`.
        filters.push(format!(
            "[{base}][layer{i}]overlay=0:0:eof_action=pass:enable='gte(t,{:.4})*lt(t,{:.4})'[{next}]",
            layer.start, layer.end
        ));
        base = next;
        step += 1;
    }
    while adj_idx < adjustments.len() {
        let adj = &adjustments[adj_idx];
        base = apply_adjustment(&mut filters, &base, step, adj, duration);
        step += 1;
        adj_idx += 1;
    }
    // Renumber output frames on a constant grid: trim/concat and overlay
    // framesync can leave tiny timestamp drift that makes the fps filter drop
    // frames near slice boundaries.
    filters.push(format!("[{base}]setpts=N/({fps}*TB),format=yuv420p[vout]"));

    // Audio tracks.
    for track in &tracks {
        if s(track, "kind") != "audio" || flag(track, "muted", false) || flag(track, "hidden", false) {
            continue;
        }
        if let Some(clips) = track.get("clips").and_then(|c| c.as_array()) {
            for clip in clips {
                if s(clip, "kind") != "audio" {
                    continue;
                }
                let Some(asset) = state.asset(s(clip, "assetId")) else {
                    continue;
                };
                let start = num(clip, "start", 0.0).max(0.0);
                let dur = num(clip, "duration", 0.0).max(0.05);
                let speed = num(clip, "speed", 1.0).clamp(0.25, 4.0);
                let in_point = num(clip, "inPoint", 0.0).max(0.0);
                let props = clip.get("props").cloned().unwrap_or_else(|| json!({}));
                let vol = (num(&props, "volume", 100.0) / 100.0).clamp(0.0, 4.0);
                let vol_expr = kf_expr(clip, "props.volume", |v| (v / 100.0).clamp(0.0, 4.0));
                if vol_expr.is_none() && vol <= 0.001 {
                    continue;
                }
                let idx = inputs_count(&inputs);
                // Read audio from the start of the file and trim in the filter
                // graph: an input -ss seek leaves the first audio frame without a
                // PTS, which breaks adelay (clip audio would start at 0 instead of
                // its timeline position).
                inputs.push("-t".into());
                inputs.push(format!("{:.4}", in_point + dur * speed + 0.25));
                inputs.push("-i".into());
                inputs.push(asset.path.clone());
                let label = format!("a{}", audio_labels.len());
                let delay = (start * 1000.0).round() as u64;
                let vol_filter = match vol_expr {
                    Some(expr) => format!("volume=volume='({expr})':eval=frame"),
                    None => format!("volume={vol:.4}"),
                };
                // AI voice tools use the same stereo centre/side matrix as preview.
                let voice_filter = match s(clip, "voiceAi") {
                    "isolate" => "aformat=channel_layouts=stereo,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,".to_string(),
                    "remove" => "aformat=channel_layouts=stereo,pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0,".to_string(),
                    _ => String::new(),
                };
                // adelay emits its leading silence without usable timestamps,
                // and a later atrim=duration silently drops those frames (audio
                // would jump to t=0). Rebuild PTS from the sample count after
                // adelay so the delay survives apad/atrim and amix.
                filters.push(format!(
                    "[{idx}:a]asetpts=PTS-STARTPTS,atrim=start={in_point:.4}:duration={:.4},asetpts=N/SR/TB,aresample=async=1:first_pts=0,{}atrim=duration={dur:.4},asetpts=PTS-STARTPTS,{voice_filter}{vol_filter},adelay={delay}|{delay},asetpts=N/SR/TB[{label}]",
                    dur * speed,
                    atempo_chain(speed)
                ));
                audio_labels.push(label);
            }
        }
    }
    // Audio embedded in video clips. Preview plays it through the clip's video
    // element, so the export mixes it in too (clips that preview keeps silent:
    // freeze, reverse, time-remapped, detached audio, muted tracks, are skipped).
    for track in &tracks {
        let track_kind = s(track, "kind");
        if track_kind == "audio" || flag(track, "muted", false) || flag(track, "hidden", false) {
            continue;
        }
        if let Some(clips) = track.get("clips").and_then(|c| c.as_array()) {
            for clip in clips {
                if s(clip, "kind") != "video"
                    || flag(clip, "freeze", false)
                    || flag(clip, "reverse", false)
                    || flag(clip, "audioDetached", false)
                {
                    continue;
                }
                let remap_on = clip
                    .get("timeRemap")
                    .map(|t| {
                        flag(t, "enabled", false)
                            && t.get("keys").and_then(|k| k.as_array()).map(|a| a.len() >= 2).unwrap_or(false)
                    })
                    .unwrap_or(false);
                if remap_on {
                    continue;
                }
                let Some(asset) = state.asset(s(clip, "assetId")) else {
                    continue;
                };
                if !asset.has_audio {
                    continue;
                }
                let start = num(clip, "start", 0.0).max(0.0);
                let dur = num(clip, "duration", 0.0).max(0.05);
                let raw_speed = num(clip, "speed", 1.0);
                let speed = if raw_speed.is_finite() && raw_speed > 0.05 { raw_speed.clamp(0.25, 4.0) } else { 1.0 };
                let in_point = num(clip, "inPoint", 0.0).max(0.0);
                let props = clip.get("props").cloned().unwrap_or_else(|| json!({}));
                let vol = (num(&props, "volume", 100.0) / 100.0).clamp(0.0, 4.0);
                let vol_expr = kf_expr(clip, "props.volume", |v| (v / 100.0).clamp(0.0, 4.0));
                if vol_expr.is_none() && vol <= 0.001 {
                    continue;
                }
                let idx = inputs_count(&inputs);
                // Read audio from the start of the file and trim in the filter
                // graph: an input -ss seek leaves the first audio frame without a
                // PTS, which breaks adelay (clip audio would start at 0 instead of
                // its timeline position).
                inputs.push("-t".into());
                inputs.push(format!("{:.4}", in_point + dur * speed + 0.25));
                inputs.push("-i".into());
                inputs.push(asset.path.clone());
                let label = format!("a{}", audio_labels.len());
                let delay = (start * 1000.0).round() as u64;
                let vol_filter = match vol_expr {
                    Some(expr) => format!("volume=volume='({expr})':eval=frame"),
                    None => format!("volume={vol:.4}"),
                };
                let voice_filter = match s(clip, "voiceAi") {
                    "isolate" => "aformat=channel_layouts=stereo,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,".to_string(),
                    "remove" => "aformat=channel_layouts=stereo,pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0,".to_string(),
                    _ => String::new(),
                };
                // adelay emits its leading silence without usable timestamps,
                // and a later atrim=duration silently drops those frames (audio
                // would jump to t=0). Rebuild PTS from the sample count after
                // adelay so the delay survives apad/atrim and amix.
                filters.push(format!(
                    "[{idx}:a]asetpts=PTS-STARTPTS,atrim=start={in_point:.4}:duration={:.4},asetpts=N/SR/TB,aresample=async=1:first_pts=0,{}atrim=duration={dur:.4},asetpts=PTS-STARTPTS,{voice_filter}{vol_filter},adelay={delay}|{delay},asetpts=N/SR/TB[{label}]",
                    dur * speed,
                    atempo_chain(speed)
                ));
                audio_labels.push(label);
            }
        }
    }
    let mut has_audio = false;
    if audio_labels.len() == 1 {
        filters.push(format!(
            "[{}]apad=whole_dur={duration:.4},atrim=duration={duration:.4}[aout]",
            audio_labels[0]
        ));
        has_audio = true;
    } else if audio_labels.len() > 1 {
        let joined: String = audio_labels.iter().map(|l| format!("[{l}]")).collect();
        filters.push(format!(
            "{joined}amix=inputs={}:normalize=0:duration=longest,apad=whole_dur={duration:.4},atrim=duration={duration:.4}[aout]",
            audio_labels.len()
        ));
        has_audio = true;
    }

    let script_path = work_dir.join("filter_complex.txt");
    fs::write(&script_path, filters.join(";\n")).map_err(|e| format!("Filter script write failed: {e}"))?;

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-v".into(),
        "error".into(),
        "-xerror".into(),
        "-nostats".into(),
        "-progress".into(),
        "pipe:1".into(),
    ];
    args.extend(inputs);
    args.push("-filter_complex_script".into());
    args.push(script_path.to_string_lossy().to_string());
    args.extend(["-map".into(), "[vout]".into()]);
    if has_audio {
        args.extend(["-map".into(), "[aout]".into()]);
    }
    let vcodec = if opts.codec == "hevc" { "libx265" } else { "libx264" };
    args.extend([
        "-c:v".to_string(),
        vcodec.to_string(),
        "-preset".to_string(),
        opts.preset.clone(),
        "-crf".to_string(),
        opts.crf.to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-r".to_string(),
        fps.to_string(),
    ]);
    if opts.codec == "hevc" {
        // hvc1 tag keeps HEVC files playable in QuickTime and most browsers.
        args.extend([
            "-tag:v".to_string(),
            "hvc1".to_string(),
            "-x265-params".to_string(),
            "log-level=error".to_string(),
        ]);
    }
    if has_audio {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            opts.audio_bitrate.clone(),
            "-ar".to_string(),
            "44100".to_string(),
        ]);
    }
    args.extend(["-t".to_string(), format!("{duration:.4}"), "-movflags".to_string(), "+faststart".to_string()]);

    Ok(Plan { args, duration })
}

fn inputs_count(inputs: &[String]) -> usize {
    inputs.iter().filter(|a| a.as_str() == "-i").count()
}

/// Apply an adjustment-layer chain for its active time range. The timeline is
/// split into the part before the range, the range itself and the part after;
/// the filter chain runs only on trimmed frames of the active range (rebased
/// to local time 0), then the three parts are concatenated back in order.
/// This avoids chained overlay stages and per-filter `enable=` (unsupported by
/// filters such as scale), so many baked keyframe slices stay fast to export.
fn apply_adjustment(filters: &mut Vec<String>, base: &str, step: usize, adj: &AdjustOp, duration: f64) -> String {
    let next = format!("base{}", step + 1);
    let has_pre = adj.start > 0.0001;
    let has_post = adj.end < duration - 0.0001;
    if !has_pre && !has_post {
        filters.push(format!(
            "[{base}]{},format=rgba,setsar=1[{next}]",
            adj.filter
        ));
        return next;
    }
    let pre_raw = format!("adjpre{}", step);
    let mid_raw = format!("adjmid{}", step);
    let post_raw = format!("adjpost{}", step);
    let pre_out = format!("adjpreo{}", step);
    let mid_out = format!("adjmido{}", step);
    let post_out = format!("adjposto{}", step);
    let mut raw_labels = String::new();
    let mut out_labels = String::new();
    if has_pre {
        raw_labels.push_str(&format!("[{pre_raw}]"));
        out_labels.push_str(&format!("[{pre_out}]"));
    }
    raw_labels.push_str(&format!("[{mid_raw}]"));
    out_labels.push_str(&format!("[{mid_out}]"));
    if has_post {
        raw_labels.push_str(&format!("[{post_raw}]"));
        out_labels.push_str(&format!("[{post_out}]"));
    }
    let count = 1 + usize::from(has_pre) + usize::from(has_post);
    filters.push(format!("[{base}]split={count}{raw_labels}"));
    // Half-open trim ranges: every frame belongs to exactly one part.
    filters.push(format!(
        "[{mid_raw}]trim=start={:.4}:end={:.4},setpts=PTS-STARTPTS,{},format=rgba,setsar=1[{mid_out}]",
        adj.start, adj.end, adj.filter
    ));
    if has_pre {
        filters.push(format!(
            "[{pre_raw}]trim=start=0:end={:.4},setpts=PTS-STARTPTS,format=rgba,setsar=1[{pre_out}]",
            adj.start
        ));
    }
    if has_post {
        filters.push(format!(
            "[{post_raw}]trim=start={:.4},setpts=PTS-STARTPTS,format=rgba,setsar=1[{post_out}]",
            adj.end
        ));
    }
    filters.push(format!(
        "{out_labels}concat=n={count}:v=1:a=0[{next}]"
    ));
    next
}

fn run_export_job(state: Arc<AppState>, job_id: String, project: Value, opts: ExportOptions, output: PathBuf) {
    let work_dir = state.exports_dir().join(format!("work-{job_id}"));
    let _ = fs::create_dir_all(&work_dir);
    let result = (|| -> Result<(PathBuf, f64), String> {
        let plan = build_plan(&state, &project, &opts, &work_dir)?;
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Could not create export folder: {e}"))?;
        }
        let log_path = work_dir.join("ffmpeg.log");
        let log_file = File::create(&log_path).map_err(|e| format!("Log create failed: {e}"))?;
        let log_err = log_file.try_clone().map_err(|e| format!("Log clone failed: {e}"))?;
        let mut cmd = quiet_command(&ffmpeg_bin());
        cmd.args(&plan.args);
        cmd.arg(&output);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::from(log_err));
        let mut child = cmd.spawn().map_err(|e| format!("ffmpeg could not start: {e}"))?;
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            let mut last_progress = 0.0f64;
            let mut last_fps = 0.0f64;
            let mut last_speed = 0.0f64;
            for line in reader.lines().map_while(Result::ok) {
                if let Some(rest) = line.strip_prefix("fps=") {
                    last_fps = rest.trim().parse::<f64>().unwrap_or(0.0);
                } else if let Some(rest) = line.strip_prefix("speed=") {
                    last_speed = rest.trim().trim_end_matches('x').trim().parse::<f64>().unwrap_or(0.0);
                } else if let Some(rest) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = rest.trim().parse::<f64>() {
                        last_progress = (us / 1_000_000.0 / plan.duration).clamp(0.0, 0.99);
                    }
                } else if line.starts_with("progress=") {
                    // Each -progress block ends with progress=continue. Report the
                    // encoder speed so long exports show live throughput.
                    if let Ok(mut jobs) = state.jobs.lock() {
                        if let Some(job) = jobs.get_mut(&job_id) {
                            job.progress = last_progress;
                            if last_fps > 0.0 && last_speed > 0.0 {
                                job.message = format!("Rendering… {:.0} fps · {:.2}× realtime", last_fps, last_speed);
                            } else if last_speed > 0.0 {
                                job.message = format!("Rendering… {:.2}× realtime", last_speed);
                            }
                        }
                    }
                }
            }
        }
        let status = child.wait().map_err(|e| format!("ffmpeg wait failed: {e}"))?;
        let log = fs::read_to_string(&log_path).unwrap_or_default();
        drop(log_file);
        if !status.success() {
            let tail: String = log.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
            return Err(if tail.trim().is_empty() {
                format!("ffmpeg exited with {status}")
            } else {
                tail
            });
        }
        Ok((output.clone(), plan.duration))
    })();
    let _ = fs::remove_dir_all(&work_dir);
    if let Some(pre) = &opts.prerender {
        // Browser-rendered frames are only needed for this one export.
        let _ = fs::remove_dir_all(state.prerender_dir().join(&pre.token));
    }
    if let Ok(mut jobs) = state.jobs.lock() {
        if let Some(job) = jobs.get_mut(&job_id) {
            match result {
                Ok((path, _dur)) => {
                    job.state = "done".to_string();
                    job.progress = 1.0;
                    job.output = Some(path.to_string_lossy().to_string());
                    job.message = "Export complete".to_string();
                }
                Err(e) => {
                    job.state = "error".to_string();
                    job.error = Some(e.clone());
                    job.message = e;
                }
            }
        }
    }
}

pub async fn start_export(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let project = body.get("project").cloned().unwrap_or(Value::Null);
    let options = body.get("options").cloned().unwrap_or_else(|| json!({}));
    if project.is_null() {
        return api_error(StatusCode::BAD_REQUEST, "Missing project data.");
    }
    let opts = ExportOptions::from_json(&options);
    if let Some(pre) = &opts.prerender {
        if let Err(msg) = validate_prerender(&state, pre) {
            return api_error(StatusCode::BAD_REQUEST, &msg);
        }
    }
    let output = match options.get("path").and_then(|v| v.as_str()).filter(|p| !p.trim().is_empty()) {
        Some(p) => {
            let mut pb = PathBuf::from(p);
            if pb.extension().is_none() {
                pb.set_extension("mp4");
            }
            pb
        }
        None => {
            let secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            state.exports_dir().join(format!("Pulse_{secs}.mp4"))
        }
    };
    let job_id = format!("job-{}", Uuid::new_v4().simple());
    {
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.insert(
                job_id.clone(),
                ExportJob {
                    id: job_id.clone(),
                    state: "running".to_string(),
                    progress: 0.0,
                    output: Some(output.to_string_lossy().to_string()),
                    error: None,
                    message: "Preparing export…".to_string(),
                },
            );
        }
    }
    let state2 = state.clone();
    let job_id2 = job_id.clone();
    tokio::task::spawn_blocking(move || {
        run_export_job(state2, job_id2, project, opts, output);
    });
    Json(json!({ "jobId": job_id })).into_response()
}

pub async fn export_status(
    State(state): State<Arc<AppState>>,
    AxPath(job_id): AxPath<String>,
) -> Response {
    let job = state
        .jobs
        .lock()
        .ok()
        .and_then(|jobs| jobs.get(&job_id).cloned());
    match job {
        Some(j) => {
            let mut val = serde_json::to_value(&j).unwrap_or_else(|_| json!({}));
            if j.state == "done" {
                if let Some(len) = j.output.as_ref().and_then(|p| fs::metadata(p).ok()).map(|m| m.len()) {
                    val["size"] = json!(len);
                }
            }
            Json(val).into_response()
        }
        None => api_error(StatusCode::NOT_FOUND, "Export job not found."),
    }
}

pub async fn reveal_export(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<HashMap<String, String>>,
) -> Response {
    let Some(path) = body.get("path") else {
        return api_error(StatusCode::BAD_REQUEST, "Missing path.");
    };
    let path = PathBuf::from(path);
    if !path.exists() {
        return api_error(StatusCode::NOT_FOUND, "Export file not found.");
    }
    let path2 = path.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            quiet_command("explorer.exe")
                .args(["/select,", &path2.to_string_lossy()])
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .args(["-R", &path2.to_string_lossy()])
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            Ok(())
        }
    })
    .await;
    match result {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Reveal failed: {e}")),
    }
}

/* ---------------- Browser prerender frames ---------------- */

/// Remove prerender folders left behind by cancelled exports (older than 6 h).
fn sweep_prerender(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let old = fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs() > 6 * 3600)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

/// Check that the manifest exists and every frame of every requested clip key
/// was uploaded.
fn validate_prerender(state: &AppState, pre: &PrerenderSpec) -> Result<(), String> {
    if pre.clips.is_empty() {
        return Ok(());
    }
    let root = state.prerender_dir().join(&pre.token);
    let manifest = fs::read(root.join("manifest.json"))
        .map_err(|_| "Rendered clip frames were not found. Run the export again.".to_string())?;
    let parsed: Value = serde_json::from_slice(&manifest)
        .map_err(|_| "Rendered clip frames are damaged. Run the export again.".to_string())?;
    let entries = parsed
        .get("clips")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();
    for key in pre.clips.values() {
        let Some(entry) = entries.iter().find(|e| s(e, "key") == *key) else {
            return Err("Rendered clip frames are missing for a clip. Run the export again.".to_string());
        };
        let count = entry.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        if count == 0 || count > 200_000 {
            return Err("Rendered clip frame count is invalid. Run the export again.".to_string());
        }
        for i in 0..count {
            if !root.join(key).join(format!("{i:06}.png")).exists() {
                return Err(
                    "Rendered clip frames are incomplete. Run the export again.".to_string(),
                );
            }
        }
    }
    Ok(())
}

/// Start a prerender upload session: creates `<data>/prerender/<token>/<key>/`
/// folders and stores the manifest with the expected frame count per clip.
pub async fn prerender_begin(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let token = s(&body, "token");
    if token.len() < 8 || token.len() > 64 || !valid_prerender_key(&token) {
        return api_error(StatusCode::BAD_REQUEST, "Invalid prerender token.");
    }
    let Some(clips) = body.get("clips").and_then(|c| c.as_array()) else {
        return api_error(StatusCode::BAD_REQUEST, "Missing prerender clip list.");
    };
    let root = state.prerender_dir();
    if let Err(e) = fs::create_dir_all(&root) {
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not create prerender folder: {e}"),
        );
    }
    sweep_prerender(&root);
    let dir = root.join(&token);
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    let mut manifest = Vec::new();
    for c in clips {
        let key = s(c, "key");
        let clip_id = s(c, "clipId");
        let count = c.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        if !valid_prerender_key(&key) || count == 0 || count > 200_000 {
            let _ = fs::remove_dir_all(&dir);
            return api_error(StatusCode::BAD_REQUEST, "Invalid prerender clip entry.");
        }
        if let Err(e) = fs::create_dir_all(dir.join(&key)) {
            let _ = fs::remove_dir_all(&dir);
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Could not create prerender clip folder: {e}"),
            );
        }
        manifest.push(json!({ "key": key, "clipId": clip_id, "count": count }));
    }
    if let Err(e) = fs::write(
        dir.join("manifest.json"),
        serde_json::to_vec(&json!({ "clips": manifest })).unwrap_or_default(),
    ) {
        let _ = fs::remove_dir_all(&dir);
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not write prerender manifest: {e}"),
        );
    }
    Json(json!({ "ok": true })).into_response()
}

/// Store one RGBA PNG frame: `/api/export/prerender/frame/{token}/{key}/{index}`.
pub async fn prerender_frame(
    State(state): State<Arc<AppState>>,
    AxPath((token, key, index)): AxPath<(String, String, String)>,
    body: Bytes,
) -> Response {
    if token.len() < 8 || token.len() > 64 || !valid_prerender_key(&token) || !valid_prerender_key(&key) {
        return api_error(StatusCode::BAD_REQUEST, "Invalid prerender frame path.");
    }
    let Ok(idx) = index.parse::<u32>() else {
        return api_error(StatusCode::BAD_REQUEST, "Invalid prerender frame index.");
    };
    if idx >= 200_000 {
        return api_error(StatusCode::BAD_REQUEST, "Invalid prerender frame index.");
    }
    if body.len() < 64 || body.len() > 48 * 1024 * 1024 || &body[..8] != b"\x89PNG\r\n\x1a\n" {
        return api_error(StatusCode::BAD_REQUEST, "Prerender frame must be a PNG image.");
    }
    let dir = state.prerender_dir().join(&token).join(&key);
    if !dir.is_dir() {
        return api_error(StatusCode::NOT_FOUND, "Prerender job not found. Start the export again.");
    }
    if let Err(e) = fs::write(dir.join(format!("{idx:06}.png")), &body) {
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not store prerender frame: {e}"),
        );
    }
    Json(json!({ "ok": true })).into_response()
}

/// Verify all declared frames arrived before the export job starts.
pub async fn prerender_finish(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let token = s(&body, "token");
    if token.len() < 8 || token.len() > 64 || !valid_prerender_key(&token) {
        return api_error(StatusCode::BAD_REQUEST, "Invalid prerender token.");
    }
    let dir = state.prerender_dir().join(&token);
    let Ok(manifest) = fs::read(dir.join("manifest.json")) else {
        return api_error(StatusCode::NOT_FOUND, "Prerender job not found.");
    };
    let Ok(parsed) = serde_json::from_slice::<Value>(&manifest) else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "Prerender manifest is damaged.");
    };
    let entries = parsed
        .get("clips")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();
    for e in &entries {
        let key = s(e, "key");
        let count = e.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        if !valid_prerender_key(key) || count == 0 || count > 200_000 {
            return api_error(StatusCode::BAD_REQUEST, "Prerender manifest entry is invalid.");
        }
        for i in 0..count {
            if !dir.join(key).join(format!("{i:06}.png")).exists() {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    format!("Rendered frames are incomplete (clip {key}: frame {i} of {count} is missing)."),
                );
            }
        }
    }
    Json(json!({ "ok": true, "clips": entries.len() })).into_response()
}

/// Drop a prerender session when the export was cancelled or failed in the browser.
pub async fn prerender_abort(State(state): State<Arc<AppState>>, Json(body): Json<Value>) -> Response {
    let token = s(&body, "token");
    if token.len() >= 8 && token.len() <= 64 && valid_prerender_key(&token) {
        let _ = fs::remove_dir_all(state.prerender_dir().join(&token));
    }
    Json(json!({ "ok": true })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_even_dimensions_for_landscape_and_portrait() {
        let landscape = json!({"width": 1920, "height": 1080});
        assert_eq!(output_dimensions(&landscape, "720p"), (1280, 720));
        assert_eq!(output_dimensions(&landscape, "1080p"), (1920, 1080));
        let portrait = json!({"width": 1080, "height": 1920});
        assert_eq!(output_dimensions(&portrait, "720p"), (720, 1280));
        let square = json!({"width": 1080, "height": 1080});
        assert_eq!(output_dimensions(&square, "2160p"), (3840, 3840));
        assert_eq!(output_dimensions(&square, "1440p"), (2560, 2560));
        assert_eq!(output_dimensions(&square, "360p"), (640, 640));
        assert_eq!(output_dimensions(&landscape, "1080p"), (1920, 1080));
    }

    #[test]
    fn export_options_whitelist_quality_choices() {
        let defaults = ExportOptions::from_json(&json!({}));
        assert_eq!(defaults.resolution, "720p");
        assert_eq!(defaults.fps, 30);
        assert_eq!(defaults.codec, "h264");
        assert_eq!(defaults.preset, "veryfast");
        assert_eq!(defaults.crf, 18);
        assert_eq!(defaults.audio_bitrate, "192k");

        let hevc = ExportOptions::from_json(&json!({
            "resolution": "2160p", "fps": 60, "codec": "hevc", "quality": "master",
            "speed": "compact", "audioBitrate": "320k"
        }));
        assert_eq!(hevc.resolution, "2160p");
        assert_eq!(hevc.fps, 60);
        assert_eq!(hevc.codec, "hevc");
        assert_eq!(hevc.preset, "slow");
        assert_eq!(hevc.crf, 14);
        assert_eq!(hevc.audio_bitrate, "320k");

        // Unknown values fall back to safe defaults instead of reaching FFmpeg.
        let hostile = ExportOptions::from_json(&json!({
            "resolution": "8k; rm -rf", "fps": 9999, "codec": "x", "quality": "best",
            "speed": "warp", "preset": "-c:a pcm", "audioBitrate": "999k"
        }));
        assert_eq!(hostile.resolution, "720p");
        assert_eq!(hostile.fps, 60);
        assert_eq!(hostile.codec, "h264");
        assert_eq!(hostile.preset, "veryfast");
        assert_eq!(hostile.crf, 18);
        assert_eq!(hostile.audio_bitrate, "192k");
    }

    #[test]
    fn quality_choices_map_to_their_crf_values_and_custom_crf_wins() {
        let crf_of = |q: &str| ExportOptions::from_json(&json!({"quality": q})).crf;
        assert_eq!(crf_of("tiny"), 32);
        assert_eq!(crf_of("draft"), 28);
        assert_eq!(crf_of("low"), 26);
        assert_eq!(crf_of("standard"), 23);
        assert_eq!(crf_of("good"), 21);
        assert_eq!(crf_of("high"), 18);
        assert_eq!(crf_of("veryhigh"), 16);
        assert_eq!(crf_of("master"), 14);
        assert_eq!(crf_of("max"), 10);
        assert_eq!(crf_of("custom"), 18);
        assert_eq!(ExportOptions::from_json(&json!({"quality": "custom", "crf": 30})).crf, 30);
        assert_eq!(ExportOptions::from_json(&json!({"quality": "high", "crf": 0})).crf, 0);
        assert_eq!(ExportOptions::from_json(&json!({"quality": "high", "crf": 99})).crf, 51);
    }

    #[test]
    fn layer_tail_hold_covers_source_shortage_and_frame_rounding() {
        // Source longer than clip: small hold for frame rounding + A/V tail mismatch.
        let normal = layer_tail_hold(1.668, 10.0, 60);
        assert!(normal >= 1.0 && normal < 1.2, "{normal}");
        // Metadata says the source covers the clip, but the real stream is 0.035 s
        // shorter (the reported early-export case).
        assert!(normal > 0.05);
        // Source explicitly shorter than the clip: hold covers the full shortage.
        let short = layer_tail_hold(4.0, 1.5, 30);
        assert!(short >= 2.5 + 1.0, "{short}");
    }

    #[test]
    fn build_plan_pads_back_to_back_layers_and_mixes_video_audio() {
        let dir = std::env::temp_dir().join(format!("cutflow-plan-test-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("temp dir");
        let state = AppState::new(dir.clone()).expect("app state");
        // Demo videos carry no audio, so register a synthetic video-with-audio asset.
        {
            let mut media = state.media.lock().expect("media lock");
            media.push(crate::state::MediaAsset {
                id: "test-av".to_string(),
                name: "av.mp4".to_string(),
                path: dir.join("av.mp4").to_string_lossy().to_string(),
                kind: "video".to_string(),
                duration: 1.634,
                width: 2160,
                height: 2160,
                has_audio: true,
                size: 1,
                ext: "mp4".to_string(),
                demo: false,
                folder: None,
            });
        }
        let project = json!({
            "name": "Back to back", "width": 1080, "height": 1080, "fps": 30, "aspect": "1:1",
            "tracks": [
                {"id": "track-main", "kind": "main", "name": "Main", "clips": [
                    {"id": "c1", "kind": "video", "assetId": "test-av", "start": 0.0, "duration": 1.668, "inPoint": 0.0, "speed": 1.0, "props": {}},
                    {"id": "c2", "kind": "video", "assetId": "test-av", "start": 1.668, "duration": 2.252, "inPoint": 0.0, "speed": 1.0, "props": {}}
                ]},
                {"id": "track-audio-1", "kind": "audio", "name": "Audio", "clips": []}
            ]
        });
        let opts = ExportOptions::from_json(&json!({"resolution": "1080p", "fps": 60, "quality": "high", "speed": "fast", "codec": "h264"}));
        let plan = build_plan(&state, &project, &opts, &dir).expect("plan");
        let script = fs::read_to_string(dir.join("filter_complex.txt")).expect("filter script");
        // Each of the two clips holds its last frame past the media end.
        assert!(script.matches("tpad=stop_mode=clone").count() >= 2, "{script}");
        // Half-open layer windows: [0, 1.668) and [1.668, 3.92).
        assert!(script.contains("gte(t,0.0000)*lt(t,1.6680)"), "{script}");
        assert!(script.contains("gte(t,1.6680)*lt(t,3.9200)"), "{script}");
        assert!(!script.contains("between(t,"), "{script}");
        // Video clip audio is mixed and delayed to each clip's start.
        assert_eq!(script.matches("adelay=").count(), 2, "{script}");
        assert!(script.contains("adelay=1668|1668"), "{script}");
        let joined = plan.args.join(" ");
        assert!(joined.contains("-c:v libx264 -preset veryfast -crf 18"), "{joined}");
        assert!(joined.contains("-c:a aac -b:a 192k"), "{joined}");
        assert!(joined.contains("-r 60"), "{joined}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prerender_clips_become_png_sequence_layers_without_drawtext_or_flattening() {
        let dir = std::env::temp_dir().join(format!("cutflow-pre-test-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("temp dir");
        let state = AppState::new(dir.clone()).expect("app state");
        let token = "tok1234567890abcdef";
        for key in ["c0", "c1", "c2", "c3"] {
            let kd = state.prerender_dir().join(token).join(key);
            fs::create_dir_all(&kd).expect("key dir");
            fs::write(kd.join("000000.png"), b"\x89PNG\r\n\x1a\nframe").expect("frame");
        }
        fs::write(
            state.prerender_dir().join(token).join("manifest.json"),
            serde_json::to_vec(&json!({"clips": [
                {"key": "c0", "clipId": "t1", "count": 1},
                {"key": "c1", "clipId": "cmp1", "count": 1},
                {"key": "c2", "clipId": "t2", "count": 1},
                {"key": "c3", "clipId": "t3", "count": 1}
            ]}))
            .unwrap(),
        )
        .expect("manifest");
        let inner = json!({
            "tracks": [{"id": "it", "kind": "overlay", "name": "Inner", "clips": [
                {"id": "inner1", "kind": "text", "start": 0.0, "duration": 2.0, "props": {"text": "INNER", "opacity": 100}}
            ]}]
        });
        let project = json!({
            "name": "Prerender", "width": 1920, "height": 1080, "fps": 30, "aspect": "16:9",
            "tracks": [
                {"id": "ov", "kind": "overlay", "name": "Overlay", "clips": [
                    {"id": "cmp1", "kind": "compound", "start": 0.5, "duration": 1.5, "props": {"opacity": 100}, "compound": {"project": inner}}
                ]},
                {"id": "main", "kind": "main", "name": "Main", "clips": [
                    {"id": "t1", "kind": "text", "start": 0.0, "duration": 2.0, "props": {"text": "ONE", "opacity": 100},
                     "keyframes": {"props.opacity": [{"t": 0.0, "value": 100}, {"t": 2.0, "value": 50}]},
                     "transitionOut": {"id": "fade", "duration": 0.4}},
                    {"id": "t2", "kind": "text", "start": 1.8, "duration": 2.2, "props": {"text": "TWO", "opacity": 100}}
                ]},
                {"id": "ov2", "kind": "overlay", "name": "Overlay 2", "clips": [
                    {"id": "t3", "kind": "text", "start": 0.31, "duration": 1.0, "props": {"text": "THREE", "opacity": 100}}
                ]}
            ]
        });
        let opts = ExportOptions::from_json(&json!({
            "resolution": "720p", "fps": 30, "quality": "high", "speed": "fast", "codec": "h264",
            "prerender": {"token": token, "clips": {"t1": "c0", "cmp1": "c1", "t2": "c2", "t3": "c3"}}
        }));
        let plan = build_plan(&state, &project, &opts, &dir).expect("plan");
        let script = fs::read_to_string(dir.join("filter_complex.txt")).expect("filter script");
        // Every prerendered clip is one full PNG-sequence layer; nothing falls
        // back to drawtext and the prerendered compound is not flattened.
        assert_eq!(plan.args.iter().filter(|a| a.as_str() == "-framerate").count(), 4, "{script}");
        assert!(!script.contains("drawtext"), "{script}");
        assert_eq!(script.matches("overlay=0:0:eof_action=pass:enable='gte(t,").count(), 4, "{script}");
        // Opacity and fades run in clip-local time (PTS shifted before geq/fade,
        // then trimmed and moved to the output frame grid).
        assert!(script.contains("format=rgba,settb=expr=1/1000000,setpts=PTS-STARTPTS+0.000000/TB,colorchannelmixer=aa=1.0000"), "{script}");
        assert!(script.contains("trim=start=-0.001:end=2.0000,settb=expr=1/30,setpts=N+0"), "{script}");
        // A clip that starts between output frames is placed on the first frame
        // at or after its start and stays aligned with the preview (no one-frame shift).
        assert!(script.contains("setpts=PTS-STARTPTS+0.023333/TB"), "{script}");
        assert!(script.contains("gte(t,0.3333)*lt(t,1.3333)"), "{script}");
        assert!(script.contains("trim=start=-0.001:end=1.0000,settb=expr=1/30,setpts=N+10"), "{script}");
        assert!(script.contains("trim=start=-0.001:end=2.2000,settb=expr=1/30,setpts=N+54"), "{script}");
        // Keyed opacity uses the geq alpha expression, static opacity the mixer.
        assert_eq!(script.matches("geq=r='r(X,Y)'").count(), 1, "{script}");
        assert_eq!(script.matches("colorchannelmixer=aa=1.0000").count(), 3, "{script}");
        // Transition fades still wrap the prerendered layers.
        assert!(script.contains("fade=t=out:st=1.600:d=0.400:alpha=1"), "{script}");
        assert!(script.contains("fade=t=in:st=0:d=0.400:alpha=1"), "{script}");
        // Half-open layer windows for the prerendered clips.
        assert!(script.contains("gte(t,0.0000)*lt(t,2.0000)"), "{script}");
        assert!(script.contains("gte(t,0.5000)*lt(t,2.0000)"), "{script}");
        assert!(script.contains("gte(t,1.8000)*lt(t,4.0000)"), "{script}");
        // The prerender paths are real input files ending in the frame pattern.
        let joined = plan.args.join("\n");
        assert!(joined.contains("c1%06d.png") || joined.contains("c1\\%06d.png") || joined.contains("c1/%06d.png"), "{joined}");
        // Validation catches missing frames and missing manifests.
        assert!(validate_prerender(&state, opts.prerender.as_ref().unwrap()).is_ok());
        fs::remove_file(state.prerender_dir().join(token).join("c1").join("000000.png")).expect("remove frame");
        assert!(validate_prerender(&state, opts.prerender.as_ref().unwrap()).is_err());
        let missing = ExportOptions::from_json(&json!({"prerender": {"token": "tok9999999999abcdef", "clips": {"t1": "c0"}}}));
        assert!(validate_prerender(&state, missing.prerender.as_ref().unwrap()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prerender_options_reject_unsafe_tokens_and_keys() {
        let evil = ExportOptions::from_json(&json!({"prerender": {"token": "../evil", "clips": {"a": "c0"}}}));
        assert!(evil.prerender.is_none());
        let mixed = ExportOptions::from_json(&json!({"prerender": {"token": "tok1234567890abcdef", "clips": {"a": "../c0", "b": "c1"}}}));
        let pre = mixed.prerender.expect("valid token");
        assert_eq!(pre.clips.len(), 1);
        assert_eq!(pre.clips.get("b").map(String::as_str), Some("c1"));
        assert!(validate_prerender(&AppState::new(std::env::temp_dir().join(format!("cutflow-pre-none-{}", Uuid::new_v4().simple()))).unwrap(), &pre).is_err());
    }

    #[test]
    fn sanitizes_colors() {
        assert_eq!(sanitize_color("#ff00aa", "ffffff"), "ff00aa");
        assert_eq!(sanitize_color("red", "ffffff"), "ffffff");
    }

    #[test]
    fn builds_shake_export_filters_with_overscan() {
        let eff = json!({"effectId": "shake", "enabled": true, "params": {"amplitude": 38, "speed": 42, "rotation": 1.5, "zoom": 4}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 640, 360);
        assert_eq!(chain.len(), 3, "{chain:?}");
        let sw: u32 = chain[0].trim_start_matches("scale=").split(':').next().unwrap().parse().unwrap();
        let sh: u32 = chain[0].trim_start_matches("scale=").split(':').nth(1).unwrap().parse().unwrap();
        assert!(sw > 640 && sh > 360, "overscan must enlarge the frame: {chain:?}");
        assert!(chain[1].contains("rotate=a='") && chain[1].contains("PI/180"), "{chain:?}");
        assert!(chain[2].starts_with("crop=w=640:h=360"), "{chain:?}");
        assert!(chain[2].contains("sin(") && chain[2].contains("t+"), "{chain:?}");
    }

    #[test]
    fn impact_shake_export_uses_interval_and_decay() {
        let eff = json!({"effectId": "impact-shake", "enabled": true, "params": {}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 1280, 720);
        let joined = chain.join("|");
        assert!(joined.contains("mod(t+"), "{joined}");
        assert!(joined.contains("exp(-"), "{joined}");
        assert!(joined.contains("crop=w=1280:h=720"), "{joined}");
    }

    #[test]
    fn zero_shake_params_leave_chain_untouched() {
        let eff = json!({"effectId": "shake", "enabled": true, "params": {"amplitude": 0, "rotation": 0, "zoom": 0}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 640, 360);
        assert!(chain.is_empty(), "{chain:?}");
    }

    #[test]
    fn sapphire_shake_export_uses_its_own_percent_model() {
        let eff = json!({"effectId": "s-shake", "enabled": true, "params": {"amplitude": 42, "speed": 11, "vertical": 85, "rotation": 28}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 1280, 720);
        assert_eq!(chain.len(), 3, "{chain:?}");
        assert!(chain[0].starts_with("scale="), "{chain:?}");
        assert!(chain[1].contains("rotate=a='") && chain[1].contains("PI/180"), "{chain:?}");
        assert!(chain[2].starts_with("crop=w=1280:h=720"), "{chain:?}");
        assert!(chain[2].contains("0.62+0.38*sin"), "{chain:?}");
        let zero = json!({"effectId": "s-shake", "enabled": true, "params": {"amplitude": 0}});
        let mut empty = Vec::new();
        apply_effect_filter(&zero, &mut empty, 1280, 720);
        assert!(empty.is_empty(), "{empty:?}");
    }

    #[test]
    fn inspired_effects_emit_export_filters() {
        for (id, expect) in [
            ("dr-film-look", "eq="),
            ("dr-prism-blur", "rgbashift="),
            ("dr-chromatic-aberration", "rgbashift="),
            ("deep-glow", "eq="),
            ("glitchify", "noise="),
            ("magic-bullet-look", "colorbalance="),
            ("s-glow", "eq="),
            ("s-timeslice", "rgbashift="),
            ("s-filmeffect", "eq="),
            ("s-vignette", "vignette="),
            ("ae-levels", "colorlevels="),
            ("ae-black-white", "colorchannelmixer="),
        ] {
            let params = if id == "ae-levels" {
                json!({"inputBlack": 8, "inputWhite": 96, "gamma": 1.2})
            } else {
                json!({})
            };
            let eff = json!({"effectId": id, "enabled": true, "params": params});
            let mut chain = Vec::new();
            apply_effect_filter(&eff, &mut chain, 1280, 720);
            let joined = chain.join("|");
            assert!(joined.contains(expect), "{id}: {joined}");
        }
    }

    #[test]
    fn extra_effect_pack_all_ids_emit_export_filters() {
        for id in [
            "ae2-light-sweep", "ae2-vignette-pulse", "ae2-chromatic-zoom", "ae2-film-burn", "ae2-mirror-prism",
            "ae2-scan-bars", "ae2-edge-glow", "ae2-posterize-map", "ae2-water-ripple", "ae2-star-burst",
            "s2-prism", "s2-halftone-grid", "s2-kaleido", "s2-directional-smear", "s2-neon-glow", "s2-comb",
            "s2-frosted-glass", "s2-grain-print", "s2-polar-swirl", "s2-diffuse-glow",
            "cc-beat-pulse", "cc-3d-zoom", "cc-whip-blur", "cc-glow-pop", "cc-rgb-split", "cc-mirror-split",
            "cc-vhs-cam", "cc-soft-skin", "cc-cinema-bars", "cc-comic-pop", "cc-snowfall", "cc-clone-echo",
            "cc-underwater", "cc-neon-edge",
        ] {
            let eff = json!({"effectId": id, "enabled": true, "params": {}});
            let mut chain = Vec::new();
            apply_effect_filter(&eff, &mut chain, 1280, 720);
            assert!(!chain.is_empty(), "{id} produced no export filter");
        }
    }

    #[test]
    fn levels_export_matches_preview_gamma_and_stage_order() {
        // Preview LUT: ((v - in) / (inW - in)) ^ (1 / gamma), then output levels.
        // eq=gamma uses pow(x, 1/gamma) too, so a higher slider value must give a
        // higher eq gamma (gamma 2 brightens, gamma 0.5 darkens).
        for (gamma, amount, expect) in [(2.0, 100.0, "eq=gamma=2.0000"), (0.5, 100.0, "eq=gamma=0.5000"), (3.0, 50.0, "eq=gamma=2.0000")] {
            let eff = json!({"effectId": "ae-levels", "enabled": true, "params": {"gamma": gamma, "amount": amount}});
            let mut chain = Vec::new();
            apply_effect_filter(&eff, &mut chain, 640, 360);
            assert_eq!(chain, vec![expect.to_string()], "gamma {gamma} at {amount}%");
        }
        // Defaults are an identity grade, so nothing is emitted.
        let neutral = json!({"effectId": "ae-levels", "enabled": true, "params": {}});
        let mut chain = Vec::new();
        apply_effect_filter(&neutral, &mut chain, 640, 360);
        assert!(chain.is_empty(), "{chain:?}");
        // Input levels -> gamma -> output levels, matching the preview LUT order.
        let full = json!({"effectId": "ae-levels", "enabled": true, "params": {"inputBlack": 10, "inputWhite": 90, "outputBlack": 5, "outputWhite": 95, "gamma": 1.5}});
        let mut chain = Vec::new();
        apply_effect_filter(&full, &mut chain, 640, 360);
        assert_eq!(chain.len(), 3, "{chain:?}");
        assert!(
            chain[0].starts_with("colorlevels=rimin=0.1000") && chain[0].contains("rimax=0.9000") && !chain[0].contains("romin"),
            "{chain:?}"
        );
        assert_eq!(chain[1], "eq=gamma=1.5000");
        assert!(
            chain[2].starts_with("colorlevels=romin=0.0500") && chain[2].contains("romax=0.9500") && !chain[2].contains("rimin"),
            "{chain:?}"
        );
    }

    #[test]
    fn black_white_export_uses_preview_channel_weights() {
        fn value(filter: &str, key: &str) -> f64 {
            let pat = format!("{key}=");
            let start = filter.find(&pat).unwrap_or_else(|| panic!("{key} missing in {filter}")) + pat.len();
            filter[start..]
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect::<String>()
                .parse()
                .unwrap()
        }
        // Defaults: reds 40, yellows 60, greens 40, cyans 60, blues 20, magentas 80.
        // Preview weights: kr = 0.2126 * (reds + yellows + magentas) / 150, etc.
        let kr = 0.2126 * 1.8 / 1.5;
        let kg = 0.7152 * 1.6 / 1.5;
        let kb = 0.0722 * 1.6 / 1.5;
        let eff = json!({"effectId": "ae-black-white", "enabled": true, "params": {}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 640, 360);
        assert_eq!(chain.len(), 1, "{chain:?}");
        let f = &chain[0];
        assert!(f.starts_with("colorchannelmixer="), "{f}");
        assert!((value(f, "rr") - kr).abs() < 1e-3, "{f}");
        assert!((value(f, "gg") - kg).abs() < 1e-3, "{f}");
        assert!((value(f, "bb") - kb).abs() < 1e-3, "{f}");
        // Every output channel gets the same [kr, kg, kb] row, as in the preview.
        for key in ["rg", "gg", "bg"] {
            assert!((value(f, key) - kg).abs() < 1e-3, "{key}: {f}");
        }
        for key in ["rb", "gb", "bb"] {
            assert!((value(f, key) - kb).abs() < 1e-3, "{key}: {f}");
        }
        for key in ["gr", "br"] {
            assert!((value(f, key) - kr).abs() < 1e-3, "{key}: {f}");
        }
        // Amount 50 mixes the monochrome weights halfway to the luma identity row.
        let half = json!({"effectId": "ae-black-white", "enabled": true, "params": {"amount": 50}});
        let mut chain = Vec::new();
        apply_effect_filter(&half, &mut chain, 640, 360);
        let rr = value(&chain[0], "rr");
        assert!((rr - (kr + (0.2126 - kr) * 0.5)).abs() < 1e-3, "{}", chain[0]);
    }
    #[test]
    fn photo_filter_maps_to_colortemperature_with_luminosity() {
        let eff = json!({"effectId": "ae-photo-filter", "enabled": true, "params": {"temperature": 60, "density": 55, "luminosity": 65}});
        let mut chain = Vec::new();
        apply_effect_filter(&eff, &mut chain, 640, 360);
        assert!(chain.len() == 1, "{chain:?}");
        assert!(chain[0].starts_with("colortemperature=temperature="), "{chain:?}");
        assert!(chain[0].contains(":pl=0.650"), "{chain:?}");
    }

    #[test]
    fn every_motion_effect_builds_export_filters() {
        for id in ["shake", "handheld-wobble", "earthquake", "impact-shake", "vertigo-roll"] {
            let eff = json!({"effectId": id, "enabled": true, "params": {}});
            let mut chain = Vec::new();
            apply_effect_filter(&eff, &mut chain, 1280, 720);
            let joined = chain.join("|");
            assert!(chain.iter().any(|f| f.starts_with("scale=")), "{id}: {joined}");
            assert!(chain.iter().any(|f| f.contains("rotate=a='")), "{id}: {joined}");
            assert!(chain.iter().any(|f| f.starts_with("crop=w=1280:h=720")), "{id}: {joined}");
            assert!(chain.iter().all(|f| !f.contains("enable=")), "{id}: {joined}");
        }
    }

    #[test]
    fn adjustment_chain_uses_split_and_timed_overlay() {
        let adj = AdjustOp {
            track_order: 0,
            start: 1.0,
            end: 3.5,
            filter: "scale=800:450:flags=bicubic,rotate=a='0.1':ow=iw:oh=ih:c=black,crop=w=640:h=360".to_string(),
        };
        let mut filters = Vec::new();
        let next = apply_adjustment(&mut filters, "base0", 0, &adj, 4.0);
        assert_eq!(next, "base1");
        assert_eq!(filters.len(), 5, "{filters:?}");
        assert_eq!(filters[0], "[base0]split=3[adjpre0][adjmid0][adjpost0]");
        assert!(filters[1].starts_with("[adjmid0]trim=start=1.0000:end=3.5000,setpts=PTS-STARTPTS,scale=800:450"), "{}", filters[1]);
        assert!(filters[1].ends_with(",format=rgba,setsar=1[adjmido0]"), "{}", filters[1]);
        assert_eq!(filters[2], "[adjpre0]trim=start=0:end=1.0000,setpts=PTS-STARTPTS,format=rgba,setsar=1[adjpreo0]");
        assert_eq!(filters[3], "[adjpost0]trim=start=3.5000,setpts=PTS-STARTPTS,format=rgba,setsar=1[adjposto0]");
        assert_eq!(filters[4], "[adjpreo0][adjmido0][adjposto0]concat=n=3:v=1:a=0[base1]");
        assert!(filters.iter().all(|f| !f.contains("enable=")), "{filters:?}");
    }

    #[test]
    fn adjustment_covering_whole_timeline_runs_directly() {
        let adj = AdjustOp {
            track_order: 0,
            start: 0.0,
            end: 4.0,
            filter: "eq=brightness=0.1".to_string(),
        };
        let mut filters = Vec::new();
        let next = apply_adjustment(&mut filters, "base0", 2, &adj, 4.0);
        assert_eq!(next, "base3");
        assert_eq!(filters, vec!["[base0]eq=brightness=0.1,format=rgba,setsar=1[base3]".to_string()]);
    }

    #[test]
    fn camera_moves_only_3d_layers_and_never_extends_duration() {
        let dir = std::env::temp_dir().join(format!("cutflow-plan-test-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("temp dir");
        let state = AppState::new(dir.clone()).expect("app state");
        let project = json!({
            "name": "Camera", "width": 960, "height": 540, "fps": 30, "aspect": "16:9",
            "tracks": [
                {"id": "track-cam", "kind": "camera", "name": "3D Camera", "clips": [
                    {"id": "cam", "kind": "camera", "start": 0.0, "duration": 6.0, "props": {
                        "camX": 20.0, "camY": 0.0, "camZ": 60.0, "camZoom": 110.0,
                        "camRotX": 0.0, "camRotY": 35.0, "camRotZ": 15.0, "camEnabled": true}}
                ]},
                {"id": "track-overlay", "kind": "overlay", "name": "Overlay", "clips": [
                    {"id": "d3", "kind": "solid", "start": 0.0, "duration": 4.0, "props": {"solidColor": "#ffffff", "is3D": true, "z": 45.0}},
                    {"id": "d2", "kind": "solid", "start": 0.0, "duration": 4.0, "props": {"solidColor": "#ff0000"}}
                ]},
                {"id": "track-main", "kind": "main", "name": "Main", "clips": [
                    {"id": "bg", "kind": "solid", "start": 0.0, "duration": 4.0, "props": {"solidColor": "#000000"}}
                ]}
            ]
        });
        let opts = ExportOptions::from_json(&json!({"resolution": "540p", "fps": 30, "quality": "draft", "speed": "fast", "codec": "h264"}));
        let plan = build_plan(&state, &project, &opts, &dir).expect("plan");
        let script = fs::read_to_string(dir.join("filter_complex.txt")).expect("filter script");
        // The 6 s camera clip must not stretch the 4 s timeline.
        assert!((plan.duration - 4.0).abs() < 0.01, "duration={}", plan.duration);
        // 540p is not a named preset, so the plan uses 1280x720.
        // Orbit-camera depth 1000*zoom / (dist - ...) appears once in each of the
        // 3D layer's x, y, scale-x and scale-y expressions (4 terms).
        assert_eq!(script.matches("1000*(clip((110.00000),10,400)/100)/max(140,").count(), 4, "{script}");
        assert!(script.contains("max(140,1000-clip((60.00000),-100,100)*4)"), "{script}");
        // Orbit (yaw) and Tilt (pitch) feed the camera-space projection.
        assert!(script.contains("cos((clip((35.00000),-80,80)*PI/180))"), "{script}");
        assert!(script.contains("sin((clip((0.00000),-80,80)*PI/180))"), "{script}");
        // Camera pan is subtracted in camera space in reference pixels.
        assert!(script.contains("-((20.00000)*9.6)"), "{script}");
        // The layer plane is foreshortened by cos(yaw) and cos(pitch).
        assert!(script.contains("max(0.15,cos((clip((35.00000),-80,80)*PI/180)))"), "{script}");
        assert!(script.contains("max(0.15,cos((clip((0.00000),-80,80)*PI/180)))"), "{script}");
        // Separate scale X/Y expressions keep the plane foreshortening.
        assert!(script.contains("scale=w='max(2,trunc(iw*("), "{script}");
        assert!(script.contains(":h='max(2,trunc(ih*("), "{script}");
        assert_eq!(script.matches("[cv").count(), 2, "only the 3D layer gets a camera canvas");
        // Camera roll rotates the padded layer frame with the 15 degree angle.
        assert!(script.contains("pad=1280:1280:(ow-iw)/2:(oh-ih)/2:color=black@0.0[pg1];[pg1]rotate=a='(((15.00000)+0.00000))*PI/180':ow=1424:oh=1028"), "{script}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keyframed_camera_is_gated_and_time_shifted_per_layer() {
        let cam = json!({
            "id": "cam", "kind": "camera", "start": 1.0, "duration": 2.0,
            "props": {"camZ": 0.0, "camRotZ": 0.0, "camEnabled": true},
            "keyframes": {"props.camZ": [
                {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                {"t": 2.0, "value": 80.0, "points": [0.0, 0.0, 1.0, 1.0]}
            ]}
        });
        let cams = vec![(1.0, 3.0, cam)];
        let props = json!({"is3D": true, "z": 0.0});
        let cm = camera_export_layer(&cams, &props, 0.0, 4.0, "0.00000", "0.00000").expect("camera export");
        // The camera covers 1..3 s of this layer clip, so it is gated in layer time.
        assert!(cm.y_expr.contains("if(between(t,1.0000,3.0000),"), "{}", cm.y_expr);
        // Camera keys are camera-local (0..2 s); in layer time they land at 1..3 s.
        assert!(cm.y_expr.contains("0.00000+(80.00000)*clip((t-1.00000)/2.00000,0,1),0)"), "{}", cm.y_expr);
        assert!(!cm.y_expr.contains("if(lt("), "{}", cm.y_expr);
        assert!(cm.rot.is_none(), "zero roll must not force a rotated padded frame");
        // A 2D layer gets no camera export transform.
        let flat = json!({"is3D": false});
        assert!(camera_export_layer(&cams, &flat, 0.0, 4.0, "0.00000", "0.00000").is_none());
        // A neutral camera is skipped entirely.
        let idle = vec![(0.0, 4.0, json!({"kind": "camera", "props": {"camEnabled": true}}))];
        assert!(camera_export_layer(&idle, &props, 0.0, 4.0, "0.00000", "0.00000").is_none());
    }

    #[test]
    fn normal_eased_transform_tracks_stay_on_the_smooth_expression_path() {
        // Five default-eased keys used to sample to 53 points and get baked into
        // 3-frame slices (10 Hz stepping). The ramp budget keeps them smooth.
        let keys: Vec<Value> = (0..5).map(|i| json!({"t": i as f64 * 0.5, "value": i as f64 * 25.0})).collect();
        let clip = json!({"id": "c1", "kind": "solid", "start": 0.0, "duration": 2.0, "props": {"solidColor": "#fff"}, "keyframes": {"props.x": keys}});
        let pts = kf_points(&clip, "props.x");
        assert!(pts.len() > 20 && pts.len() <= 48, "points {}", pts.len());
        assert!(!kf_is_dense(&clip, "props.x"));
        assert!(!clip_needs_kf_bake(&clip), "eased transform must stay an expression");
        let expr = kf_expr(&clip, "props.x", |v| v).expect("expr");
        assert!(expr.matches("clip((t-").count() <= KF_EXPR_MAX_POINTS, "{expr}");
    }

    #[test]
    fn dense_colour_keyframes_are_frozen_per_slice() {
        let keys: Vec<Value> = (0..120)
            .map(|i| json!({"t": i as f64 / 30.0, "value": 100.0 - i as f64 * 0.5, "points": [0.0, 0.0, 1.0, 1.0]}))
            .collect();
        let clip = json!({
            "id": "c1", "kind": "solid", "start": 0.0, "duration": 4.0,
            "props": {"solidColor": "#808080"}, "color": {},
            "keyframes": {"color.exposure": keys}
        });
        assert!(kf_is_dense(&clip, "color.exposure"));
        assert!(clip_needs_kf_bake(&clip));
        let track = json!({"kind": "main", "clips": [clip]});
        let baked = bake_animated_effects(&[track], 30);
        let clips = baked[0]["clips"].as_array().unwrap();
        assert!(clips.len() > 2 && clips.len() <= 120, "slices {}", clips.len());
        let first = clips[0]["color"]["exposure"].as_f64().expect("first exposure");
        let last = clips[clips.len() - 1]["color"]["exposure"].as_f64().expect("last exposure");
        assert!(first > 99.0 && first < 100.0, "first {first}");
        assert!(last > 40.0 && last < 42.0, "last {last}");
        assert!(clips[0]["keyframes"].get("color.exposure").is_none());
        // The frozen exposure reaches the FFmpeg colour chain of each slice.
        let chain = color_filters(&clips[0], 640, 360, true).join(",");
        assert!(!chain.is_empty(), "colour filters must use the frozen exposure");
    }

    #[test]
    fn reversed_video_with_dense_keys_thins_the_expression() {
        let keys: Vec<Value> = (0..120)
            .map(|i| json!({"t": i as f64 / 30.0, "value": i as f64 * 0.25, "points": [0.0, 0.0, 1.0, 1.0]}))
            .collect();
        let clip = json!({
            "id": "c1", "kind": "video", "assetId": "a1", "start": 0.0, "duration": 4.0,
            "reverse": true, "props": {}, "keyframes": {"props.x": keys}
        });
        let track = json!({"kind": "main", "clips": [clip]});
        let baked = bake_animated_effects(&[track], 30);
        let clips = baked[0]["clips"].as_array().unwrap();
        assert_eq!(clips.len(), 1, "reversed video stays a single source layer");
        let thinned = &clips[0];
        assert!(kf_is_dense(thinned, "props.x") == false);
        let list = thinned["keyframes"]["props.x"].as_array().expect("thinned keys");
        assert!(list.len() <= KF_EXPR_MAX_POINTS, "keys {}", list.len());
        assert!((list[0]["value"].as_f64().unwrap() - 0.0).abs() < 1e-6);
        assert!((list[list.len() - 1]["value"].as_f64().unwrap() - 29.75).abs() < 0.6);
        let expr = kf_expr(thinned, "props.x", |v| v).expect("expr");
        assert!(expr.matches("clip((t-").count() <= KF_EXPR_MAX_POINTS, "{expr}");
    }

    #[test]
    fn keeps_keyframes_outside_clip_duration() {
        let clip = json!({
            "keyframes": {
                "props.x": [
                    {"t": 8.0, "value": 100.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": -1.5, "value": 10.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": 4.2, "value": 50.0, "points": [0.0, 0.0, 1.0, 1.0]}
                ]
            }
        });
        let pts = kf_points(&clip, "props.x");
        assert_eq!(pts, vec![(-1.5, 10.0), (4.2, 50.0), (8.0, 100.0)]);
        let expr = kf_expr(&clip, "props.x", |v| v).expect("keyframe expression");
        assert!(expr.contains("clip((t--1.50000)/5.70000,0,1)"), "{expr}");
        assert!(expr.contains("clip((t-4.20000)/3.80000,0,1)"), "{expr}");
        // The ramp is a flat sum, not nested if() terms (FFmpeg nesting limit).
        assert!(!expr.contains("if("), "{expr}");
    }

    #[test]
    fn dense_per_frame_keyframes_bake_into_slices_instead_of_expressions() {
        // Face tracking writes one key per video frame. FFmpeg's expression
        // parser rejects ramps near 100 terms ("Missing ')' or too many
        // args"), so dense tracks must be baked into slices with frozen values.
        let scan: Vec<Value> = (0..120)
            .map(|i| {
                json!({"t": i as f64 / 30.0, "value": 100.0 - i as f64 * 0.2, "points": [0.0, 0.0, 1.0, 1.0]})
            })
            .collect();
        let clip = json!({
            "id": "c1", "kind": "solid", "start": 0.0, "duration": 4.0,
            "props": {"solidColor": "#ffffff", "scale": 100.0},
            "keyframes": {
                "props.scale": scan,
                "props.x": [
                    {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": 2.0, "value": 50.0, "points": [0.0, 0.0, 1.0, 1.0]}
                ]
            }
        });
        assert!(kf_is_dense(&clip, "props.scale"));
        assert!(!kf_is_dense(&clip, "props.x"));
        assert!(clip_needs_kf_bake(&clip));
        let track = json!({"kind": "main", "clips": [clip]});
        let baked = bake_animated_effects(&[track], 30);
        let clips = baked[0]["clips"].as_array().unwrap();
        assert!(clips.len() > 2 && clips.len() <= 120, "slices {}", clips.len());
        // Dense scale track is frozen per slice and removed from the slice keyframes.
        assert!(clips[0]["keyframes"].get("props.scale").is_none());
        let first = clips[0]["props"]["scale"].as_f64().unwrap();
        let last = clips[clips.len() - 1]["props"]["scale"].as_f64().unwrap();
        assert!(first < 100.0 && first > 95.0, "first {first}");
        assert!(last > 75.0 && last < 79.0, "last {last}");
        // The sparse x track stays an expression, shifted to slice-local time.
        assert!(clips[1]["keyframes"].get("props.x").is_some());
        // Every slice's transform expression stays short enough for FFmpeg.
        for c in clips {
            for path in ["props.x", "props.y", "props.scale", "props.rotation"] {
                if let Some(e) = kf_expr(c, path, |v| v) {
                    assert!(e.matches("clip((").count() <= KF_EXPR_MAX_POINTS, "{path}: {e}");
                }
            }
        }
    }

    #[test]
    fn eased_keyframes_follow_the_preview_curve() {
        // Default ease (Ease In Out) starts slow: at 25% time the value is below
        // the linear 25% mark, and the midpoint stays at 50%.
        let ease = json!({
            "keyframes": {"props.x": [{"t": 0.0, "value": 0.0}, {"t": 1.0, "value": 100.0}]}
        });
        let quarter = eval_kf_at(&ease, "props.x", 0.25).unwrap();
        assert!(quarter > 5.0 && quarter < 18.0, "quarter={quarter}");
        let mid = eval_kf_at(&ease, "props.x", 0.5).unwrap();
        assert!((mid - 50.0).abs() < 0.5, "mid={mid}");
        // Eased export samples more than the two keyframes, inside the span.
        let pts = kf_points(&ease, "props.x");
        assert!(pts.len() > 2, "{pts:?}");
        assert!(pts.iter().all(|(t, _)| *t >= 0.0 && *t <= 1.0));
        assert!(pts.windows(2).all(|w| w[1].0 > w[0].0 && w[1].1 >= w[0].1));
        // Linear keyframes stay a plain piecewise segment.
        let linear = json!({
            "keyframes": {"props.x": [
                {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                {"t": 1.0, "value": 100.0, "points": [0.0, 0.0, 1.0, 1.0]}
            ]}
        });
        assert_eq!(kf_points(&linear, "props.x"), vec![(0.0, 0.0), (1.0, 100.0)]);
        let held = eval_kf_at(&linear, "props.x", 3.0).unwrap();
        assert_eq!(held, 100.0);
    }

    #[test]
    fn bakes_keyframed_effect_params_into_slices() {
        let clip = json!({
            "kind": "video",
            "assetId": "a",
            "start": 2.0,
            "duration": 1.0,
            "inPoint": 0.5,
            "speed": 1.0,
            "props": {"x": 0.0},
            "effects": [
                {"id": "e1", "effectId": "s-vignette", "enabled": true, "params": {"amount": 0, "size": 55}}
            ],
            "keyframes": {
                "fx.e1.amount": [
                    {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": 1.0, "value": 100.0, "points": [0.0, 0.0, 1.0, 1.0]}
                ],
                "props.x": [
                    {"t": 0.0, "value": 0.0},
                    {"t": 1.0, "value": 50.0}
                ]
            }
        });
        let track = json!({"kind": "video", "clips": [clip]});
        let baked = bake_animated_effects(&[track], 24);
        let clips = baked[0]["clips"].as_array().unwrap();
        assert_eq!(clips.len(), 12, "24 fps clip of 1 s in ~0.1 s slices");
        let first = &clips[0];
        let second = &clips[1];
        let last = &clips[clips.len() - 1];
        assert_eq!(num(first, "start", -1.0), 2.0);
        assert!((num(first, "duration", 0.0) - 2.0 / 24.0).abs() < 1e-6);
        assert_eq!(num(first, "inPoint", -1.0), 0.5);
        assert!((num(second, "inPoint", 0.0) - (0.5 + 2.0 / 24.0)).abs() < 1e-6);
        let total: f64 = clips.iter().map(|c| num(c, "duration", 0.0)).sum();
        assert!((total - 1.0).abs() < 1e-6, "total={total}");
        // Effect parameter frozen at the slice midpoint (2% of the way in, linear).
        let a_first = num(&first["effects"][0]["params"], "amount", -1.0);
        let a_second = num(&second["effects"][0]["params"], "amount", -1.0);
        let a_last = num(&last["effects"][0]["params"], "amount", -1.0);
        assert!((a_first - 4.1667).abs() < 0.05, "a_first={a_first}");
        assert!((a_second - 12.5).abs() < 0.05, "a_second={a_second}");
        assert!((a_last - 95.8333).abs() < 0.05, "a_last={a_last}");
        assert!(second["effects"][0]["params"].get("__t0").is_some());
        // Baked effect keyframes are dropped; base transform keyframes stay but shift.
        assert!(first["keyframes"].get("fx.e1.amount").is_none());
        let x_second = second["keyframes"]["props.x"].as_array().unwrap();
        assert!((x_second[0]["t"].as_f64().unwrap() + 2.0 / 24.0).abs() < 1e-6);
    }

    #[test]
    fn transition_clips_bake_with_per_slice_fade_windows() {
        let tr = json!({"id": "zoom-blur", "duration": 0.8});
        let clip_a = json!({
            "kind": "solid",
            "start": 0.0,
            "duration": 1.0,
            "props": {"solidColor": "#00ff00"},
            "effects": [{"id": "e1", "effectId": "s-vignette", "enabled": true, "params": {"amount": 0}}],
            "transitionOut": tr,
            "keyframes": {"fx.e1.amount": [
                {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                {"t": 1.0, "value": 100.0, "points": [0.0, 0.0, 1.0, 1.0]}
            ]}
        });
        let clip_b = json!({
            "kind": "solid",
            "start": 1.0,
            "duration": 1.0,
            "props": {"solidColor": "#0000ff"},
            "effects": [{"id": "e2", "effectId": "s-vignette", "enabled": true, "params": {"amount": 0}}],
            "keyframes": {"fx.e2.amount": [
                {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                {"t": 1.0, "value": 100.0, "points": [0.0, 0.0, 1.0, 1.0]}
            ]}
        });
        let track = json!({"kind": "video", "clips": [clip_a, clip_b]});
        let baked = bake_animated_effects(&[track], 24);
        let clips = baked[0]["clips"].as_array().unwrap();
        let a_slices = clips.iter().filter(|c| num(c, "start", 9.0) < 1.0).collect::<Vec<_>>();
        assert_eq!(a_slices.len(), 12, "clip A sliced at 24 fps");
        // Every slice carries the clip-local fade window; the outgoing
        // transitionOut marker stays only on the last slice.
        for (i, s) in a_slices.iter().enumerate() {
            assert_eq!(num(s, "_fadeIn", -1.0), 0.0);
            assert!((num(s, "_fadeOut", -1.0) - 0.8).abs() < 1e-6);
            assert_eq!(num(s, "_fadeD", 0.0), 1.0);
            assert!((num(s, "_fadeAt", -1.0) - i as f64 * 2.0 / 24.0).abs() < 1e-6);
            let has_tr = s.get("transitionOut").map(|t| t.is_object()).unwrap_or(false);
            assert_eq!(has_tr, i == a_slices.len() - 1, "slice {i}");
        }
        // Clip B follows clip A's transition: its slices fade in over 0.72 s.
        let b_slices = clips.iter().filter(|c| num(c, "start", 0.0) >= 1.0).collect::<Vec<_>>();
        assert_eq!(b_slices.len(), 12);
        for s in &b_slices {
            assert!((num(s, "_fadeIn", -1.0) - 0.8).abs() < 1e-6);
            assert_eq!(num(s, "_fadeOut", -1.0), 0.0);
        }
        // Non-transition clips are baked without fade markers.
        let solo = json!({"kind": "solid", "start": 0.0, "duration": 0.5, "effects": [{"id": "e1", "effectId": "s-vignette", "enabled": true, "params": {"amount": 0}}], "keyframes": {"fx.e1.amount": [{"t": 0.0, "value": 0.0}, {"t": 0.5, "value": 50.0}]}});
        let baked_solo = bake_animated_effects(&[json!({"kind": "video", "clips": [solo]})], 24);
        let first = &baked_solo[0]["clips"][0];
        assert!(first.get("_fadeAt").is_none() && first.get("transitionOut").is_none());
    }

    #[test]
    fn adjustment_layers_bake_keyframed_effects_and_opacity() {
        let adj = json!({
            "kind": "adjustment",
            "start": 1.0,
            "duration": 1.0,
            "props": {"opacity": 100.0},
            "color": {},
            "effects": [{"id": "e1", "effectId": "s-shake", "enabled": true, "params": {"amplitude": 42.0, "speed": 11.0}}],
            "keyframes": {
                "fx.e1.amplitude": [
                    {"t": 0.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": 0.5, "value": 42.0, "points": [0.0, 0.0, 1.0, 1.0]},
                    {"t": 1.0, "value": 0.0, "points": [0.0, 0.0, 1.0, 1.0]}
                ],
                "props.opacity": [
                    {"t": 0.0, "value": 100.0},
                    {"t": 1.0, "value": 20.0}
                ]
            }
        });
        let track = json!({"kind": "adjustment", "clips": [adj]});
        let baked = bake_animated_effects(&[track], 24);
        let clips = baked[0]["clips"].as_array().unwrap();
        assert!(clips.len() > 2, "adjustment layer must be sliced");
        let total: f64 = clips.iter().map(|c| num(c, "duration", 0.0)).sum();
        assert!((total - 1.0).abs() < 1e-6, "total={total}");
        let start_mid = clips[0]["keyframes"]["fx"].is_null();
        assert!(start_mid);
        let peak = clips[clips.len() / 2]["effects"][0]["params"]["amplitude"].as_f64().unwrap();
        assert!(peak > 30.0, "mid slice amplitude should be near 42, got {peak}");
        let first_amp = clips[0]["effects"][0]["params"]["amplitude"].as_f64().unwrap();
        assert!(first_amp < 8.0, "first slice amplitude should be small, got {first_amp}");
        let last_amp = clips[clips.len() - 1]["effects"][0]["params"]["amplitude"].as_f64().unwrap();
        assert!(last_amp < 8.0, "last slice amplitude should be small, got {last_amp}");
        assert!(clips[1]["effects"][0]["params"].get("__t0").is_some());
        // Opacity is frozen per slice (first near 100, last near 20).
        let first_op = clips[0]["props"]["opacity"].as_f64().unwrap();
        let last_op = clips[clips.len() - 1]["props"]["opacity"].as_f64().unwrap();
        assert!(first_op > 94.0 && last_op < 25.0, "opacity slices {first_op} .. {last_op}");
        assert!(clips[0]["keyframes"].get("props.opacity").is_none());
        // Adjustment layers must not receive transition fade markers.
        assert!(clips[0].get("_fadeAt").is_none());
    }

    #[test]
    fn transform_effect_keyframes_and_merges_are_classified() {
        let clip = json!({
            "kind": "video",
            "effects": [
                {"id": "t1", "effectId": "transform", "enabled": true, "params": {"x": 10.0}},
                {"id": "e1", "effectId": "s-vignette", "enabled": true, "params": {"amount": 40.0}}
            ]
        });
        assert_eq!(enabled_transform_fxs(&clip).len(), 1);
        for path in ["fx.t1.x", "fx.t1.y", "fx.t1.scale", "fx.t1.rotation", "fx.t1.opacity"] {
            assert!(kf_is_expression(&clip, path), "{path}");
        }
        for path in ["fx.t1.skew", "fx.t1.skewDirection", "fx.t1.blur", "fx.e1.amount", "color.vignette", "props.blur"] {
            assert!(!kf_is_expression(&clip, path), "{path}");
        }
        for path in ["props.x", "props.scale", "color.exposure", "color.hue", "props.volume"] {
            assert!(kf_is_expression(&clip, path), "{path}");
        }
        assert!(!clip_needs_kf_bake(&json!({"keyframes": {"props.x": [{"t": 0.0, "value": 5.0}]}})));
        assert!(clip_needs_kf_bake(&json!({"keyframes": {"fx.e1.amount": [{"t": 0.0, "value": 5.0}]}})));
        // Every enabled transform effect keeps its own keyed expressions.
        let two = json!({
            "effects": [
                {"id": "ta", "effectId": "transform", "enabled": true, "params": {"x": 10}},
                {"id": "tb", "effectId": "transform", "enabled": true, "params": {"x": 10}},
                {"id": "tc", "effectId": "transform", "enabled": false, "params": {"x": 10}}
            ]
        });
        assert_eq!(enabled_transform_fxs(&two).len(), 2);
        assert!(kf_is_expression(&two, "fx.ta.rotation") && kf_is_expression(&two, "fx.tb.opacity"));
        assert!(!kf_is_expression(&two, "fx.tc.x") && !kf_is_expression(&two, "fx.ta.skew"));
        assert_eq!(merge_sum(vec![(Some("t".into()), 0.0)]), (Some("t".into()), 0.0));
        assert_eq!(merge_sum(vec![(Some("t".into()), 0.0), (None, 12.0)]), (Some("(t+12.00000)".into()), 0.0));
        assert_eq!(merge_sum(vec![(None, 5.0), (Some("f".into()), 0.0)]), (Some("(f+5.00000)".into()), 0.0));
        assert_eq!(merge_sum(vec![(Some("e".into()), 0.0), (Some("f".into()), 0.0)]), (Some("(e+f)".into()), 0.0));
        assert_eq!(merge_sum(vec![(None, 3.0), (None, 4.5)]), (None, 7.5));
        assert_eq!(merge_mul(vec![(Some("e".into()), 1.0), (None, 0.5)]), (Some("(e*0.50000)".into()), 1.0));
        assert_eq!(merge_mul(vec![(None, 0.5), (Some("f".into()), 1.0)]), (Some("(f*0.50000)".into()), 1.0));
        assert_eq!(merge_mul(vec![(Some("e".into()), 1.0), (Some("f".into()), 1.0)]), (Some("(e*f)".into()), 1.0));
        assert_eq!(merge_mul(vec![(None, 0.6), (None, 0.5)]), (None, 0.3));
        // Disabled transform effects do not merge into the export.
        let off = json!({"effects": [{"id": "t1", "effectId": "transform", "enabled": false}]});
        assert!(enabled_transform_fxs(&off).is_empty());
        assert!(!kf_is_expression(&off, "fx.t1.x"));
    }
}
