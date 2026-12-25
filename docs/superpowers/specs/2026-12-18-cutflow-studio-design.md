# CutFlow Studio — Design Record

> Historical note: this early design record uses the original working name CutFlow Studio. The app was later renamed Pulse Studio. Some legacy paths and environment variables keep the CutFlow name so existing libraries still work.

Date: 2026-12-18
Status: Approved by the author for implementation (the request arrived as a complete specification; defaults below are recorded so they can be corrected later).

## Intent

Build a fast, clean desktop video editor in Rust that feels familiar to CapCut users and exposes pro-grade controls (keyframes, easing graphs, effect stacks, adjustment layers, presets) with the clarity of a simple tool. The app must be immediately usable: it opens with demo media and a small starter edit, and every advertised control must do real work.

## Goals

- Native Rust executable for Windows that opens its own desktop window.
- CapCut-like dark three-column workspace with a bottom multi-track timeline.
- Real-time, interactive preview compositor with keyframed properties, color, effects, transitions, animations, text, and adjustment layers.
- Rich original libraries: 70+ effects, 40+ transitions, 40+ animations, with live random-stock-image previews.
- Complete keyframe workflow: add at playhead, reveal with `U`, drag/change in an extra keyframe timeline tab, ease with a draggable Bezier graph, presets, custom graph library with export/import.
- Presets stored as files in a visible folder, searchable in the effect browser, exportable/importable, with effect-only, keyframes-only, and video-look modes.
- Timeline tools: split, freeze frame (ripple + keep original), auto beat marks, scene-cut splitting, replace media, zoom, snap, undo/redo.
- Shortcuts manager with rebindable built-ins and custom macro actions.
- Rust-side beat detection, scene detection, waveform extraction, media analysis, and FFmpeg export.

## Non-goals

- Copying proprietary CapCut/Adobe code, brand assets, or exact proprietary effect algorithms; libraries are original implementations grouped in familiar families.
- Cloud collaboration, accounts, mobile builds, or multi-user editing.
- Frame-accurate parity between the real-time preview and the simplified FFmpeg video export for every exotic effect. Export covers cuts, media, transforms, color, text, audio mix, transitions (basic), and selected filter effects; complex pixel effects are preview-first.

## Anti-goals

- Blank-canvas onboarding with no playable content.
- Fake buttons or static placeholder effect cards.
- A UI that requires Node/npm or an online connection.

## Constraints

- Rust 1.100, FFmpeg + FFprobe on PATH, WebView2 runtime present, no Node.
- Offline operation; no external web fonts or CDNs.
- Loopback-only HTTP server; media access is indexed by asset ID.
- User files live in `%USERPROFILE%/Videos/CutFlow Studio` (override: `CUTFLOW_DATA_DIR`).

## Approaches Considered

1. **Pure egui native UI** — easiest single binary, but pixel-heavy timeline/graph interactions and polished cards are slow to build and less flexible for rich typography. Rejected.
2. **Rust + embedded WebView2 + Canvas 2D compositor (chosen)** — Rust owns files, media, analysis, export, libraries and window; HTML/CSS/JS provides a polished, accessible layout and a fast 2D compositor. Works offline, no Node. Trade-off: effect implementations exist in JS for preview and simplified subset in Rust/FFmpeg for export.
3. **Rust rendering server + external browser** — same backend, but loses the native window and feels less like an app. Rejected.

## Architecture

- **Binary** `cutflow`: parses `--server-only`, `--port`, `--data-dir`; creates the data directory; seeds demo assets and stock images; starts Axum on `127.0.0.1`; opens a Wry window unless `--server-only`.
- **Rust modules**: `main.rs` (CLI, server, window), `state.rs` (paths, media index, persistence), `media.rs` (probe/import/thumb/waveform/stream), `analysis.rs` (beat + scene detection, unit-tested), `libraries.rs` (presets/graphs/shortcuts/projects/import-export), `export.rs` (FFmpeg filter graph + job state), `web.rs` (embedded static assets).
- **Frontend modules** under `web/js/`: `util.js`, `effects.js` (effect library + engine), `transitions.js`, `animations.js`, `renderer.js`, `state.js`, `timeline.js`, `preview.js`, `library.js` (panels + card previews), `inspector.js`, `keyframes.js`, `shortcuts.js`, `modals.js`, `app.js`.
- **Data model**:
  - `project { name, width, height, fps, aspect, tracks[], markers[], selection..., ui? }`
  - fixed top-to-bottom tracks: Text, Adjustment, Overlays, Main, Audio 1, Audio 2. Render order is bottom-to-top; an adjustment layer processes the composite of all tracks below it.
  - `clip { id, kind, assetId, name, start, duration, inPoint, speed, props, color, effects[], keyframes{}, animations[], transitionOut, freeze, ... }`
  - `keyframes[path] = [{ id, t (clip-local seconds), value, points:[x1,y1,x2,y2], easeName, animId? }]`.
  - Easing is stored on the outgoing keyframe and solved as cubic-bezier(x1,y1,x2,y2) with x clamped 0..1 and y allowed to overshoot.

## Feature Design

### Workspace

Top bar: brand, project title, aspect ratio, preview quality badge, undo/redo, shortcuts, export. Left library: Media, Audio, Text, Effects, Transitions, Animations, Color. Center: preview toolbar (zoom, fit, resolution, FPS), stage, transport, timecode. Right dock: Properties + dynamically opened effect tabs. Bottom: timeline toolbar, ruler, beat lane, six tracks, playhead; a Keyframes tab opens under the tracks on `U`.

### Preview

Canvas backing resolution follows `previewQuality` (Full/1080, 720, 480, 360, 240) multiplied by aspect. CSS scales the canvas; preview zoom 25–200% with fit and pan. Render loop uses `requestAnimationFrame`; media videos are pooled per clip and drawn by `drawImage`. Color uses CSS filters + one LUT-style pixel pass and overlays. Effects expose declarative `filter`, `post`, `overlay`, and `special` hooks evaluated with keyframed parameters. Adjustment layers copy the current composite, apply color/effects, and composite the result back. Transition windows are centered on the cut; outgoing/incoming frames are clamped at clip edges.

### Effects, transitions, animations

- Effect definitions carry id, name, category, description, params (min/max/step/default/unit) and implementation hooks. Cards render the actual effect on a random stock image (static at 0.7s, animated on hover).
- Transitions render two random pictures through the real transition function at p≈0.55 (animated on hover) and attach to the selected clip's outgoing edge; duration is editable in Properties.
- Animations generate keyframes for transform/opacity/blur-ish params across in, out, or full clip duration. Cards render the animation mid-state. Removing an animation removes the keyframes it created.
- Applying an effect opens its settings as a new tab beside Properties in the right dock.

### Keyframes and graph

- Every property/effect/color slider and number box has a diamond button. With keyframes on a path, edits at the playhead create/update a keyframe; otherwise they edit the base value. With no keyframes, clicking the diamond creates one at the playhead.
- `U` toggles the Keyframes tab. It lists one row per animated path for the selected clip, aligned to the timeline scale, with diamonds. Diamonds drag horizontally (snapped); double-click adds on a lane; selected keyframes show a detail bar (time, value, delete).
- "Ease Graph" opens the Bezier editor for selected keyframes. Built-in curve presets plus custom presets saved to the graph library. Library export/import uses envelope JSON.

### Presets

- Save from an effect tab: "Effect + keyframes" (whole effect auto-selects its parameters, keyframes and graphs) or "Just effect settings". Save from the Keyframes tab: "Selected keyframes + graphs". Save from Properties: "Video look preset" (transform, color, effects, keyframes, graphs).
- Saved via Rust into `<data>/presets/*.json`, reloaded, shown under "My Presets" in Effects/Animations/Transitions search, applicable from search or card. Export/import supports single preset or whole library.

### Color tab

Sliders + numeric boxes with keyframe buttons: exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, saturation, vibrance, sharpen, clarity, fade, grain, vignette, gradient strength/angle/color, hue. Auto-enhance and reset; apply to selected visual clip, adjustment layer, or text where relevant.

### Timeline tools

- Split at playhead (`/` or button), delete, duplicate.
- Freeze frame: split selected clip at playhead, insert a 2s freeze clip that references the current frame, keep both halves, and ripple later clips by 2s.
- Auto Beat Marks: Rust onset/tempo analysis of the selected audio clip (or first audio clip), markers added to the ruler and beat lane; optional shortcut. Beat markers snap clips.
- Scene Cut: Rust histogram/luma change detection over the selected video clip's source; split at in-range cuts with copied effects.
- Replace media: from Properties, context menu, or by dragging a media-pool card onto a clip.
- Zoom: slider, +/- buttons, Fit, Ctrl+wheel around cursor. Snap toggle.

### Shortcuts

Registry of named actions with default bindings. Global capture and recording UI. Custom actions bind a name and a command (or sequence) to a new key combination. Saved to `<data>/shortcuts.json`; reset supported.

### Rust services

- Media: import/pick/upload, ffprobe metadata, thumbnail extraction, waveform peaks, HTTP Range streaming, delete.
- Analysis: beats (mono PCM via ffmpeg; low-band energy envelope, autocorrelation tempo, adaptive peak picking) and scenes (8 fps 48x27 RGB frames; histogram + luma difference peaks).
- Libraries: presets and graphs as individual JSON files; export/import envelopes accept an optional explicit path (for automation) or open a native dialog; project autosave; shortcuts.
- Export: FFmpeg job with filter_complex for media clips, transforms, color, text, audio mix, fades and basic transitions; job progress polled by the UI.

## Builder Notes / Defaults

- Brand name: CutFlow Studio.
- Sample content generated locally with FFmpeg and bundled stock images so the first launch has a playable timeline.
- A rule that limits complexity: no frontend framework; small modules and event delegation keep the app dependency-free.
- Keyboard shortcuts never fire while typing in inputs, textareas, selects, or contenteditable elements.
