//! Pure-Rust media analysis routines.
//!
//! The functions in this module operate on decoded PCM samples and RGB frames.
//! They are deliberately independent from FFmpeg so they can be unit tested
//! with synthetic signals.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeatAnalysis {
    pub beats: Vec<f64>,
    pub bpm: f64,
    pub confidence: f64,
}

/// Detect musical beats from mono PCM samples.
///
/// The algorithm computes a low-band + broadband onset envelope from a
/// one-pole split, estimates the tempo by autocorrelation (70-180 BPM), then
/// picks local novelty peaks with a tempo-aware refractory period.
pub fn detect_beats(samples: &[f32], sample_rate: u32, sensitivity: f32) -> BeatAnalysis {
    let empty = BeatAnalysis {
        beats: Vec::new(),
        bpm: 0.0,
        confidence: 0.0,
    };
    if samples.is_empty() || sample_rate == 0 {
        return empty;
    }

    // Decode length limit keeps very long files responsive.
    let samples = if samples.len() > sample_rate as usize * 600 {
        &samples[..sample_rate as usize * 600]
    } else {
        samples
    };

    let hop: usize = 512;
    let win: usize = 1024;
    let frame_rate = sample_rate as f64 / hop as f64;

    // Split into low band (<~170 Hz, where kick drums and bass live) and rest.
    let alpha = 1.0 - (-2.0 * std::f32::consts::PI * 170.0 / sample_rate as f32).exp();
    let mut low = Vec::with_capacity(samples.len());
    let mut high = Vec::with_capacity(samples.len());
    let mut lp = 0.0f32;
    for &x in samples {
        lp += alpha * (x - lp);
        low.push(lp);
        high.push(x - lp);
    }

    let n_frames = if samples.len() > win {
        (samples.len() - win) / hop + 1
    } else {
        1
    };

    let mut low_e = vec![0.0f32; n_frames];
    let mut high_e = vec![0.0f32; n_frames];
    for f in 0..n_frames {
        let start = f * hop;
        let end = (start + win).min(samples.len());
        let mut sum_lo = 0.0f32;
        let mut sum_hi = 0.0f32;
        for i in start..end {
            sum_lo += low[i] * low[i];
            sum_hi += high[i] * high[i];
        }
        let inv = 1.0 / (end - start).max(1) as f32;
        low_e[f] = (1.0 + 80.0 * sum_lo * inv).ln();
        high_e[f] = (1.0 + 35.0 * sum_hi * inv).ln();
    }

    // Positive energy flux creates a sharp onset envelope.
    let mut novelty = vec![0.0f32; n_frames];
    for f in 1..n_frames {
        let dl = (low_e[f] - low_e[f - 1]).max(0.0);
        let dh = (high_e[f] - high_e[f - 1]).max(0.0);
        novelty[f] = dl + 0.32 * dh;
    }

    // Light smoothing keeps neighboring frames stable without smearing timing.
    let mut env = vec![0.0f32; n_frames];
    for f in 0..n_frames {
        let a = novelty[f.saturating_sub(1)];
        let b = novelty[f];
        let c = novelty[(f + 1).min(n_frames - 1)];
        env[f] = 0.25 * a + 0.5 * b + 0.25 * c;
    }

    let mean = env.iter().sum::<f32>() / env.len() as f32;
    let var = env.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / env.len() as f32;
    let std = var.sqrt();
    if std < 1e-6 {
        return empty;
    }
    let peak = env.iter().cloned().fold(0.0f32, f32::max);
    if peak <= 1e-5 {
        return empty;
    }
    let norm: Vec<f32> = env.iter().map(|v| v / peak).collect();
    let n_mean = norm.iter().sum::<f32>() / norm.len() as f32;
    let n_std = (norm
        .iter()
        .map(|v| (v - n_mean).powi(2))
        .sum::<f32>()
        / norm.len() as f32)
        .sqrt();

    // Tempo estimation via normalized autocorrelation over 70-180 BPM.
    let min_lag = ((60.0 / 180.0) * frame_rate).floor().max(1.0) as usize;
    let max_lag = ((60.0 / 70.0) * frame_rate).ceil() as usize;
    let centered: Vec<f32> = norm.iter().map(|v| v - n_mean).collect();
    let mut acf = vec![0.0f32; max_lag + 2];
    for lag in min_lag..=max_lag.min(n_frames.saturating_sub(1)) {
        if lag >= n_frames {
            break;
        }
        let mut num = 0.0f32;
        let mut d1 = 0.0f32;
        let mut d2 = 0.0f32;
        for i in 0..(n_frames - lag) {
            let a = centered[i];
            let b = centered[i + lag];
            num += a * b;
            d1 += a * a;
            d2 += b * b;
        }
        let denom = (d1 * d2).sqrt();
        acf[lag] = if denom > 1e-9 { num / denom } else { 0.0 };
    }
    let mut best_lag = 0usize;
    let mut best_score = f32::MIN;
    for lag in min_lag..=max_lag.min(n_frames.saturating_sub(1)) {
        if acf[lag] > best_score {
            best_score = acf[lag];
            best_lag = lag;
        }
    }
    // Prefer a faster subdivision when its correlation is nearly as strong
    // (avoids locking to half-time).
    if best_lag > 0 {
        let half = (best_lag as f32 / 2.0).round() as usize;
        if half >= min_lag && half < best_lag && acf[half] >= best_score * 0.86 {
            best_lag = half;
            best_score = acf[half];
        }
    }
    let mut bpm = if best_lag > 0 {
        60.0 * frame_rate / best_lag as f64
    } else {
        0.0
    };
    if !(35.0..=220.0).contains(&bpm) {
        bpm = 0.0;
    }

    // Peak picking with a tempo-aware minimum spacing.
    let threshold = n_mean + (1.15 - 0.30 * sensitivity.clamp(0.0, 2.0)) * n_std.max(0.04);
    let min_gap_frames = if bpm > 0.0 {
        ((60.0 / bpm) * 0.60 * frame_rate).max(4.0)
    } else {
        (0.22 * frame_rate).max(4.0)
    };
    let mut peaks: Vec<usize> = Vec::new();
    for f in 1..n_frames.saturating_sub(1) {
        let v = norm[f];
        if v < threshold {
            continue;
        }
        let mut is_max = true;
        for d in 1..=2usize {
            if f >= d && norm[f - d] > v {
                is_max = false;
                break;
            }
            if f + d < n_frames && norm[f + d] > v {
                is_max = false;
                break;
            }
        }
        if !is_max {
            continue;
        }
        if let Some(&last) = peaks.last() {
            if ((f - last) as f64) < min_gap_frames {
                if v > norm[last] {
                    if let Some(l) = peaks.last_mut() {
                        *l = f;
                    }
                }
                continue;
            }
        }
        peaks.push(f);
    }

    let mut beats: Vec<f64> = peaks
        .iter()
        .map(|&f| {
            // The window spans `win` samples; its onset sits near the start.
            let t = ((f * hop) as f64 + (win as f64 * 0.20)) / sample_rate as f64;
            (t * 1000.0).round() / 1000.0
        })
        .collect();

    // Refine BPM from median inter-beat interval when enough peaks exist.
    if peaks.len() >= 4 {
        let mut intervals: Vec<f64> = peaks
            .windows(2)
            .map(|w| (w[1] - w[0]) as f64 * hop as f64 / sample_rate as f64)
            .filter(|d| (0.25..=1.2).contains(d))
            .collect();
        if intervals.len() >= 3 {
            intervals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let med = intervals[intervals.len() / 2];
            if med > 0.0 {
                let candidate = 60.0 / med;
                if candidate >= 55.0 && candidate <= 190.0 {
                    // Keep autocorrelation if interval estimate is wildly different.
                    if bpm == 0.0 || (candidate - bpm).abs() / bpm < 0.12 {
                        bpm = candidate;
                    }
                }
            }
        }
    }

    // If peak picking was too strict, retry with the mean threshold.
    if beats.len() < 2 && best_score > 0.25 {
        let relaxed = n_mean + 0.25 * n_std;
        peaks.clear();
        for f in 2..n_frames.saturating_sub(2) {
            let v = norm[f];
            if v >= relaxed
                && v >= norm[f - 1]
                && v >= norm[f - 2]
                && v >= norm[f + 1]
                && v >= norm[f + 2]
            {
                if let Some(&last) = peaks.last() {
                    if ((f - last) as f64) < min_gap_frames * 0.85 && v <= norm[last] {
                        continue;
                    }
                }
                peaks.push(f);
            }
        }
        beats = peaks
            .iter()
            .map(|&f| {
                (((f * hop) as f64 + win as f64 * 0.20) / sample_rate as f64 * 1000.0).round()
                    / 1000.0
            })
            .collect();
    }

    beats.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    beats.dedup_by(|a, b| (*a - *b).abs() < 0.06);

    BeatAnalysis {
        beats,
        bpm: (bpm * 10.0).round() / 10.0,
        confidence: best_score.clamp(0.0, 1.0) as f64,
    }
}

/// Colour histogram with 64 bins (top two bits of R, G and B).
fn scene_colours(frame: &[u8]) -> [f32; 64] {
    let mut hist = [0.0f32; 64];
    let n = frame.len() / 3;
    if n == 0 {
        return hist;
    }
    for px in frame.chunks_exact(3) {
        let bin = (((px[0] >> 6) as usize) << 4) | (((px[1] >> 6) as usize) << 2) | ((px[2] >> 6) as usize);
        hist[bin] += 1.0;
    }
    let inv = 1.0 / n as f32;
    for h in hist.iter_mut() {
        *h *= inv;
    }
    hist
}

/// Scene-change score between two frames, ported from the Luma Suite plugin:
/// 65% of pixels that changed strongly plus 35% colour-histogram movement.
fn scene_delta(prev: &[u8], data: &[u8], prev_colours: &[f32; 64], colours: &[f32; 64]) -> f32 {
    let cells = (data.len() / 3).max(1);
    let mut changed = 0usize;
    for i in 0..cells {
        let p = i * 3;
        let d = (data[p] as i32 - prev[p] as i32).abs()
            + (data[p + 1] as i32 - prev[p + 1] as i32).abs()
            + (data[p + 2] as i32 - prev[p + 2] as i32).abs();
        if d > 84 {
            changed += 1;
        }
    }
    let mut diff = 0.0f32;
    for k in 0..64 {
        diff += (colours[k] - prev_colours[k]).abs();
    }
    (changed as f32 / cells as f32) * 0.65 + (diff * 0.5) * 0.35
}

/// Score every RGB24 frame against the previous frame. The first frame scores 0.
pub fn scene_scores(frames: &[u8], width: usize, height: usize) -> Vec<f32> {
    let frame_len = width * height * 3;
    if frame_len == 0 || frames.len() < frame_len {
        return Vec::new();
    }
    let n = frames.len() / frame_len;
    let mut out = Vec::with_capacity(n);
    let mut prev: Option<&[u8]> = None;
    let mut prev_colours = [0.0f32; 64];
    for i in 0..n {
        let data = &frames[i * frame_len..(i + 1) * frame_len];
        let colours = scene_colours(data);
        let score = match prev {
            Some(p) => scene_delta(p, data, &prev_colours, &colours),
            None => 0.0,
        };
        out.push(score);
        prev = Some(data);
        prev_colours = colours;
    }
    out
}

/// Pick cuts from per-frame scene scores using the Luma Suite rules:
/// - the score must pass the user threshold and stand out from the clip median;
/// - the frames just before the cut must be calm (1.5x jump) and the cut must
///   be a local peak across +/- 2 samples;
/// - the next sample must stay inside the new shot (below 0.65x the cut), so
///   flashes and bumps in the middle of a shot are skipped;
/// - cuts are at least `min_gap` seconds apart.
///
/// `threshold_percent` is in percent (18 = 18%).
pub fn find_scene_cuts(scores: &[f32], fps: f64, threshold_percent: f32, min_gap: f64) -> Vec<f64> {
    if scores.len() < 3 || fps <= 0.0 {
        return Vec::new();
    }
    let threshold = (threshold_percent / 100.0).clamp(0.02, 1.0);
    let min_gap = min_gap.max(0.03);
    let mut sorted = scores.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sorted[sorted.len() / 2];
    let mut cuts: Vec<f64> = Vec::new();
    for i in 1..scores.len() - 1 {
        let cut = scores[i];
        if cut < threshold {
            continue;
        }
        if cut < median * 1.2 {
            continue;
        }
        let before = scores[i - 1].max(if i > 1 { scores[i - 2] } else { 0.0 });
        if cut < before * 1.5 {
            continue;
        }
        let mut peak = true;
        let lo = 1.max(i.saturating_sub(2));
        let hi = (scores.len() - 1).min(i + 2);
        for j in lo..=hi {
            if j != i && scores[j] > cut {
                peak = false;
                break;
            }
        }
        if !peak {
            continue;
        }
        if i + 1 < scores.len() && scores[i + 1] > cut * 0.65 {
            continue;
        }
        let t = i as f64 / fps;
        if let Some(&last) = cuts.last() {
            if t - last < min_gap {
                continue;
            }
        }
        cuts.push((t * 1000.0).round() / 1000.0);
    }
    cuts
}

/// Detect hard cuts in a sequence of RGB24 frames with the Luma Suite algorithm.
/// Timestamps are seconds from the start of the frame sequence.
pub fn detect_scenes(
    frames: &[u8],
    width: usize,
    height: usize,
    fps: f64,
    threshold_percent: f32,
    min_gap: f64,
) -> Vec<f64> {
    let scores = scene_scores(frames, width, height);
    find_scene_cuts(&scores, fps, threshold_percent, min_gap)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn click_track(bpm: f64, seconds: f64, sr: u32) -> Vec<f32> {
        let mut samples = vec![0.0f32; (seconds * sr as f64) as usize];
        let period = 60.0 / bpm;
        let mut t = 0.0;
        while t < seconds {
            let start = (t * sr as f64) as usize;
            let len = (0.09 * sr as f64) as usize;
            for i in 0..len {
                if start + i >= samples.len() {
                    break;
                }
                let local = i as f32 / sr as f32;
                let tone = (2.0 * std::f32::consts::PI * 62.0 * local).sin();
                let env = (-local * 34.0).exp();
                samples[start + i] += 0.85 * tone * env;
            }
            t += period;
        }
        samples
    }

    #[test]
    fn detects_120_bpm_click_track() {
        let sr = 22050;
        let samples = click_track(120.0, 12.0, sr);
        let res = detect_beats(&samples, sr, 1.0);
        assert!(res.beats.len() >= 18, "beats: {:?}", res.beats);
        assert!((res.bpm - 120.0).abs() < 4.0, "bpm: {}", res.bpm);
        // Inter-beat spacing should be close to 0.5 seconds.
        let gaps: Vec<f64> = res.beats.windows(2).map(|w| w[1] - w[0]).collect();
        let avg = gaps.iter().sum::<f64>() / gaps.len() as f64;
        assert!((avg - 0.5).abs() < 0.08, "avg gap: {}", avg);
    }

    #[test]
    fn handles_silence_and_tiny_input() {
        assert!(detect_beats(&[], 22050, 1.0).beats.is_empty());
        assert!(detect_beats(&[0.0; 4000], 22050, 1.0).beats.is_empty());
    }

    fn solid_frame(rgb: [u8; 3], w: usize, h: usize) -> Vec<u8> {
        let mut f = Vec::with_capacity(w * h * 3);
        for _ in 0..w * h {
            f.extend_from_slice(&rgb);
        }
        f
    }

    #[test]
    fn detects_hard_scene_cuts() {
        let (w, h, fps) = (32, 18, 8.0);
        let mut frames = Vec::new();
        for _ in 0..10 {
            frames.extend(solid_frame([220, 30, 30], w, h));
        }
        for _ in 0..10 {
            frames.extend(solid_frame([30, 60, 220], w, h));
        }
        for _ in 0..10 {
            frames.extend(solid_frame([40, 200, 80], w, h));
        }
        let cuts = detect_scenes(&frames, w, h, fps, 18.0, 0.4);
        assert_eq!(cuts.len(), 2, "cuts: {:?}", cuts);
        assert!((cuts[0] - 1.25).abs() < 1e-6);
        assert!((cuts[1] - 2.5).abs() < 1e-6);
    }

    #[test]
    fn ignores_slow_lighting_changes() {
        let (w, h, fps) = (24, 14, 8.0);
        let mut frames = Vec::new();
        for i in 0..20u8 {
            let v = 80 + i * 2;
            frames.extend(solid_frame([v, v / 2, 40], w, h));
        }
        let cuts = detect_scenes(&frames, w, h, fps, 18.0, 0.4);
        assert!(cuts.is_empty(), "cuts: {:?}", cuts);
    }

    #[test]
    fn skips_flashes_and_requires_gap() {
        let (w, h, fps) = (24, 14, 8.0);
        let mut frames = Vec::new();
        for _ in 0..8 { frames.extend(solid_frame([20, 20, 20], w, h)); }
        frames.extend(solid_frame([240, 240, 240], w, h)); // one-frame flash
        for _ in 0..8 { frames.extend(solid_frame([20, 20, 20], w, h)); }
        for _ in 0..8 { frames.extend(solid_frame([30, 200, 60], w, h)); }
        for _ in 0..8 { frames.extend(solid_frame([30, 200, 60], w, h)); }
        for _ in 0..8 { frames.extend(solid_frame([200, 40, 210], w, h)); }
        let cuts = detect_scenes(&frames, w, h, fps, 18.0, 0.4);
        assert_eq!(cuts.len(), 2, "cuts: {:?}", cuts);
        assert!((cuts[0] - 17.0 / fps).abs() < 1e-3, "first cut: {:?}", cuts);
        assert!((cuts[1] - 33.0 / fps).abs() < 1e-3, "second cut: {:?}", cuts);
    }

    #[test]
    fn scores_are_zero_for_static_frames() {
        let (w, h) = (16, 9);
        let mut frames = Vec::new();
        for _ in 0..5 { frames.extend(solid_frame([10, 120, 220], w, h)); }
        let scores = scene_scores(&frames, w, h);
        assert_eq!(scores.len(), 5);
        assert!(scores.iter().all(|&s| s < 1e-6));
    }
}
