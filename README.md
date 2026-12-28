# Pulse Studio

Pulse Studio is a fast, local video editor for Windows, Linux and macOS. It pairs a native Rust service with a real-time Canvas 2D editor inside a WebView window. Edit on a multi-track timeline, stack effects, shape motion with Bezier keyframes, grade with 18 color controls, use on-device AI helpers, save YouTube and TikTok links straight into the media pool, and export MP4 up to 4K with local FFmpeg.

[Website](https://chaos157.github.io/pulse-studio/) · [Download v0.1.3](https://github.com/chaos157/pulse-studio/releases/tag/v0.1.3) · [Features](https://chaos157.github.io/pulse-studio/features.html) · [Source guide](https://chaos157.github.io/pulse-studio/source.html) · [Additional information](https://chaos157.github.io/pulse-studio/info.html)

![Pulse Studio editor showing a forest preview, multi-track timeline and keyframe lanes](site/assets/screenshots/editor.jpg)

## Download

Version **Beta 0.1.3** is available for 64-bit Windows 10 and Windows 11, Linux (x64 and arm64) and macOS 11 or newer (Apple Silicon and Intel). This beta update adds a media downloader that saves YouTube and TikTok videos and audio straight into the media pool, and brings the app to Linux and macOS.

| Build | File | Notes |
| --- | --- | --- |
| Windows installer | [`Pulse-Studio-Setup.exe`](https://github.com/chaos157/pulse-studio/releases/download/v0.1.3/Pulse-Studio-Setup.exe) | Per-user install, optional Desktop and Start menu shortcuts, entry in Windows Settings › Apps, uninstaller. FFmpeg and FFprobe included. |
| Windows portable | [`Pulse-Studio-Portable.exe`](https://github.com/chaos157/pulse-studio/releases/download/v0.1.3/Pulse-Studio-Portable.exe) | One self-contained EXE. FFmpeg and FFprobe included. |
| Linux | [`Pulse-Studio-Linux-x64.tar.gz`](https://github.com/chaos157/pulse-studio/releases/download/v0.1.3/Pulse-Studio-Linux-x64.tar.gz) (also `-arm64`) | Unpack, then run `./pulse-studio`. FFmpeg and FFprobe included. Needs GTK 3 and WebKit2GTK 4.1. Built by GitHub Actions. |
| macOS | [`Pulse-Studio-macOS-arm64.zip`](https://github.com/chaos157/pulse-studio/releases/download/v0.1.3/Pulse-Studio-macOS-arm64.zip) (also `-x64`) | `Pulse Studio.app`, unsigned. Needs FFmpeg (for example `brew install ffmpeg`). Built by GitHub Actions. |

SHA-256 checksums for the Windows files, setup steps, requirements and verification commands are on the [download page](https://chaos157.github.io/pulse-studio/download.html). Linux and macOS checksums are on the release page.

## What is inside

- **Timeline** — six core tracks (Text, Adjustment, Overlays, Main Video, Audio 1, Audio 2), an always-on main-track magnet that keeps the main video packed with no gaps (drag sideways to reorder, trim to ripple, add or delete to close gaps), split, trim, snap, freeze frames, copy/paste, link/group, compound clips, 3D camera, time remap, auto beat marks, scene cuts and a launcher with 10 recent projects.
- **Media downloader** — a Download button in the top bar opens a dropdown panel. Paste a YouTube or TikTok link, click Check link to read its title and every quality it offers, pick a format and quality, and download. Video formats: MP4, MKV, WebM, MOV. Audio formats: MP3, M4A, AAC, ALAC, FLAC, WAV, OPUS and OGG Vorbis. The file is saved straight into the Media Pool and the Media tab opens. yt-dlp is downloaded once into the data folder on first use, and FFmpeg handles merging and conversion. Download only media you have the right to save.
- **Beginner's guide** — a guided tour built into the app. It spotlights each part of the editor in turn: the media pool, preview, timeline, clip settings, effects and export. Open it from the launcher, the Guide button in the top bar, or the project menu.
- **Masks** — premade shapes (rectangle, rounded, ellipse, triangle, diamond, star, heart, hexagon) or a click-to-draw pen outline. Masks are resizable and rotatable with on-preview handles, and have feather, invert, position, size and rotation controls. They apply to the live preview and to exports.
- **Effects and transitions** — 271 effects in 14 families and 56 transitions in 7 families, all original implementations with live preview cards, settings tabs and shareable presets. The Sapphire Inspired (43) and AE Classics (69) packs were expanded in Beta 0.1.1.
- **Motion** — 77 animations (16 In, 12 Out, 12 Loop, 10 Combo, 27 Text), keyframes on properties, effect parameters and color, a draggable Bezier graph editor, 12 built-in curves and a custom curve library.
- **Color and audio** — 18 grading controls in four groups, adjustment layers, volume and keyframes for audio and video clips, fades, waveforms, beat detection and five built-in themes with custom theme import/export.
- **Local AI tools** — U²-Netp background removal, YuNet Face Tracker Studio, AI Auto Center, Scene Cutter and stereo Voice Tools. Models and ONNX Runtime Web are bundled; nothing is uploaded.
- **Export and workflow** — 360p to 4K MP4, H.264 or H.265, 24–60 fps, 10 quality levels plus custom CRF, AAC 128–320 kbps, browser frame prerendering for complex clips, autosave, `.cpjf` projects, 36 rebindable shortcuts and custom macros.

## Website

The public website lives in [`site/`](site/) and is served with GitHub Pages at <https://chaos157.github.io/pulse-studio/>.

- `index.html` — homepage with the hero, a live download-button counter, a pinned scroll-driven feature story, a six-category explorer and a "before you download" facts section.
- `features.html` — complete feature reference grouped by category with real app screenshots.
- `download.html` — the Windows installer download, Linux and macOS cards, live site and GitHub download totals, hashes, steps, requirements, verification, an older versions list and download FAQ.
- `source.html` — architecture, repository map, build instructions, data layout and engineering notes.
- `info.html` — privacy, FAQ, known limitations, credits and licenses.

The download page keeps every earlier release in its **Older versions** section (`#older-versions`), newest first. When a new version is published, move the previous newest release to the top of that list with its installer and portable files, sizes and SHA-256 hashes, so all old versions stay downloadable.

The site uses plain HTML, CSS and JavaScript with no frameworks or CDNs. It makes two kinds of outside request for live counts: the [Abacus](https://abacus.jasoncameron.dev) counter API (read the total on pages that show it, and add 1 when a direct download button is pressed; key `chaos157.github.io/pulse-studio-downloads`) and the public GitHub releases API (download totals summed across all releases on the download page, cached in the browser for 10 minutes). Both totals are kept across app versions: the counter key is fixed and the GitHub total is not tied to one release tag. The site sets no cookies and has no ads or analytics. Counts are best-effort public snapshots, not unique downloads. The desktop app itself has no telemetry.

To preview the site locally, serve the `site/` folder from any static server (the counters need internet access):

```bash
# Example: Python is optional; any static file server works.
python -m http.server 4190 --directory site --bind 127.0.0.1
# Then open http://127.0.0.1:4190/
```

The site uses a warm paper-and-ember visual style with gradient accents and a pinned scroll-driven story on desktop. A toggle in the header switches between the light and dark themes; the choice is saved in the browser, and the first visit follows the system setting.

## Build from source

Requirements: Windows, Linux or macOS, Rust 1.92 or newer and Git. On Windows, the WebView2 Runtime is needed. On Linux, install the GTK 3 and WebKit2GTK 4.1 development packages first:

```bash
sudo apt-get install build-essential pkg-config libgtk-3-dev \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libxdo-dev libssl-dev
```

FFmpeg and FFprobe are needed on `PATH` for a standard build.

```bash
git clone https://github.com/chaos157/pulse-studio.git
cd pulse-studio
cargo test --lib
cargo build --release --bin pulse-studio
```

The app is written to `target/release/pulse-studio.exe` on Windows and `target/release/pulse-studio` on Linux and macOS. For a development server that serves the UI from disk:

```bash
cargo run -- --server-only --port 4188
```

CLI options: `--server-only`, `--port <port>`, `--data-dir <folder>`, `--help`.

### Windows: bundled build and installer

Release builds embed FFmpeg and FFprobe, so those binaries must exist in `assets/tools/` before you use the `bundled-tools` feature. They are not committed to Git because each is about 97 MB.

```bash
# 1. Put ffmpeg.exe and ffprobe.exe in assets/tools/
cargo build --release --features bundled-tools --bin pulse-studio

# 2. Build the app, uninstaller and setup wizard (Git Bash or WSL)
bash scripts/build-setup.sh
```

Outputs are written to `target/release/`: `pulse-studio.exe`, `pulse-studio-uninstall.exe` and `pulse-studio-setup.exe`. Copy the setup EXE to `dist/Pulse-Studio-Setup.exe` for a release upload.

### Linux and macOS: packages and GitHub Actions

The same codebase builds on Linux and macOS. The window layer uses each system's own WebView (WebKitGTK on Linux, WKWebView on macOS), and the file dialogs, folder reveal and data folder use the platform defaults.

```bash
# Linux: fetches static FFmpeg/FFprobe into assets/tools/, builds with
# bundled-tools and writes dist/Pulse-Studio-Linux-x64.tar.gz (or -arm64).
bash scripts/build-unix.sh

# macOS: builds Pulse Studio.app and writes
# dist/Pulse-Studio-macOS-arm64.zip (or -x64). Needs FFmpeg (brew install ffmpeg).
bash scripts/build-unix.sh
```

- **Linux package**: one `pulse-studio` binary in `Pulse-Studio/` with a README, a `.desktop` file and FFmpeg/FFprobe embedded. It needs GTK 3 and WebKit2GTK 4.1 at runtime (`libgtk-3-0`, `libwebkit2gtk-4.1-0`, `libayatana-appindicator3-1` on Debian/Ubuntu).
- **macOS package**: `Pulse Studio.app` (unsigned). It looks for `ffmpeg`/`ffprobe` on `PATH`, in `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/local/opt/ffmpeg/bin`, `/usr/bin` and `/bin`, or at `FFMPEG_PATH`/`FFPROBE_PATH`.
- **GitHub Actions**: `.github/workflows/unix-builds.yml` builds both packages on Ubuntu and macOS runners. Run it from the Actions tab or with `gh workflow run unix-builds.yml`. Pass `-f tag=v0.1.2 -f upload_release=true` to build an older release instead of the default branch and attach the packages to that release. Older tags without `scripts/build-unix.sh` are packaged as plain files that need system FFmpeg.

Rust tests for v0.1.3: **61 passed, 0 failed** (`cargo test --lib`), plus 6 setup wizard tests (`cargo test -p pulse-studio-setup --lib`).

## Repository layout

| Path | Contents |
| --- | --- |
| `src/` | Rust app: local Axum server, media indexing, media downloader, beat and scene analysis, JSON libraries, FFmpeg export, embedded web assets. |
| `web/` | Editor frontend: HTML, CSS, Canvas 2D renderer, 44 JavaScript modules, a beginner's guide, a media downloader, effects, timeline, inspector and local AI helpers. |
| `installer/` | Windows per-user setup wizard and uninstaller. |
| `assets/` | App icon, stock images, demo media and (locally) the bundled FFmpeg tools. |
| `scripts/` | `build-setup.sh` (Windows installer), `build-unix.sh` (Linux and macOS packages) and `make_demo_media.sh`. |
| `.github/` | GitHub Actions workflow that builds and packages Linux and macOS versions. |
| `site/` | This website. Published to the `gh-pages` branch. |
| `docs/` | Historical design record. The project was first specified as CutFlow Studio and later renamed Pulse Studio. |

## Data and privacy

- Default data folder: `%USERPROFILE%\Videos\Pulse Studio` on Windows, `~/Videos/Pulse Studio` on Linux and macOS. Override it with `PULSE_DATA_DIR` (or the legacy `CUTFLOW_DATA_DIR`).
- The local server binds to `127.0.0.1` on an ephemeral port. There is no telemetry, account system or cloud sync.
- Projects, presets, graph curves, shortcuts and settings are plain JSON. Finished exports go to `exports/` by default.
- AI models and ONNX Runtime Web are bundled locally; no API keys or uploads are used.
- The media downloader connects only to the YouTube or TikTok link you paste. On first use it downloads yt-dlp from the official yt-dlp GitHub releases into `<data folder>/tools`; temporary files stay in `<data folder>/downloads` and are removed after import. Nothing else leaves your PC.

## Known limits in Beta 0.1.3

- AI Background Remover is preview-first; its matte is not applied to MP4 export yet. Use Chroma Key for export.
- AI Voice Tools use classic stereo centre/side separation, not a neural speech model.
- Preview (Canvas 2D) and export (FFmpeg) are separate engines, so some complex effects can differ slightly from preview. Frame-rendered clips take extra time. Exports are limited to timelines under 60 minutes.
- The media downloader takes YouTube and TikTok links only, one video at a time (no playlists or batches). It needs an internet connection, downloads yt-dlp once on first use, and converts WebM from non-WebM sources with a slow re-encode. Download only media you have the right to save.
- Windows and Linux are supported on x64; macOS and Linux are also supported on arm64. There are no mobile apps.
- Linux packages need GTK 3 and WebKit2GTK 4.1. macOS builds are unsigned and need FFmpeg installed (for example `brew install ffmpeg`). Linux and macOS packages are built by the GitHub Actions workflow.
- The Windows release is not code-signed, so SmartScreen may warn on first run. Verify the SHA-256 before running it.
- There is no cloud sync, collaboration or mobile companion app.

See the [additional information page](https://chaos157.github.io/pulse-studio/info.html) for the full list.

## License

Project code is released under the [MIT License](LICENSE). Bundled third-party components keep their own licenses and terms: FFmpeg and FFprobe, yt-dlp (downloaded on first use, Unlicense), ONNX Runtime Web, the U²-Netp and YuNet models, and the Rust crates listed in `Cargo.lock`. See the [credits](https://chaos157.github.io/pulse-studio/info.html#credits) for links.
