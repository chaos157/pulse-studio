#!/usr/bin/env bash
# Build Pulse Studio on Linux or macOS and package it into dist/.
#
#   Linux : dist/Pulse-Studio-Linux-x64.tar.gz  (one binary with static FFmpeg
#           and FFprobe embedded; needs GTK 3 and WebKit2GTK 4.1 on the system)
#   macOS : dist/Pulse-Studio-macOS-<arch>.zip  (Pulse Studio.app; uses FFmpeg
#           from Homebrew, /usr/local/bin or FFMPEG_PATH)
#
# Linux build libraries (Debian/Ubuntu):
#   sudo apt-get install build-essential pkg-config libgtk-3-dev \
#     libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
#     libxdo-dev libssl-dev curl xz-utils
#
# Usage: bash scripts/build-unix.sh
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
OS=$(uname -s)
ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64|x64) ARCHNAME="x64" ;;
  aarch64|arm64) ARCHNAME="arm64" ;;
  *) ARCHNAME="$ARCH" ;;
esac
mkdir -p dist

# Linux release builds embed static FFmpeg and FFprobe. Fetch them once from
# the BtbN FFmpeg builds on GitHub when assets/tools/ does not have them yet.
fetch_linux_ffmpeg() {
  if [ -x assets/tools/ffmpeg ] && [ -x assets/tools/ffprobe ]; then return 0; fi
  local asset="ffmpeg-master-latest-linux64-gpl.tar.xz"
  if [ "$ARCHNAME" = "arm64" ]; then asset="ffmpeg-master-latest-linuxarm64-gpl.tar.xz"; fi
  local url="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/$asset"
  echo "Downloading static FFmpeg ($asset)…"
  mkdir -p assets/tools
  local tmp
  tmp=$(mktemp -d)
  curl -fsSL "$url" -o "$tmp/ffmpeg.tar.xz"
  tar -xJf "$tmp/ffmpeg.tar.xz" -C "$tmp"
  cp "$(find "$tmp" -type f -name ffmpeg | head -1)" assets/tools/ffmpeg
  cp "$(find "$tmp" -type f -name ffprobe | head -1)" assets/tools/ffprobe
  chmod +x assets/tools/ffmpeg assets/tools/ffprobe
  rm -rf "$tmp"
}

write_linux_readme() {
  cat > "$1/README.txt" <<EOF
Pulse Studio $VERSION (Beta) for Linux ($ARCHNAME)
==================================================

Run the app:
  chmod +x pulse-studio
  ./pulse-studio

Keep pulse-studio anywhere you like. Projects and media are saved in
~/Videos/Pulse Studio by default; set PULSE_DATA_DIR to use another folder.

System packages (Debian/Ubuntu):
  sudo apt-get install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1

On Fedora: webkit2gtk4.1 and gtk3. On Arch: webkit2gtk-4.1 and gtk3.

FFmpeg and FFprobe are built into this file; nothing else is needed for
preview, editing, AI tools or export. The media downloader fetches yt-dlp
itself on first use.

The optional pulse-studio.desktop file adds Pulse Studio to your app menu;
edit the Exec= line to the full path of pulse-studio, then copy it to
~/.local/share/applications/.

Website: https://chaos157.github.io/pulse-studio/
Source and issues: https://github.com/chaos157/pulse-studio
EOF
}

case "$OS" in
  Linux)
    fetch_linux_ffmpeg
    cargo build --release --features bundled-tools --bin pulse-studio
    PKG="Pulse-Studio"
    rm -rf "dist/$PKG"
    mkdir -p "dist/$PKG"
    cp target/release/pulse-studio "dist/$PKG/pulse-studio"
    write_linux_readme "dist/$PKG"
    cat > "dist/$PKG/pulse-studio.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Pulse Studio
Comment=Local video editor
Exec=pulse-studio
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
EOF
    OUT="dist/Pulse-Studio-Linux-$ARCHNAME.tar.gz"
    tar -C dist -czf "$OUT" "$PKG"
    rm -rf "dist/$PKG"
    echo "Built $OUT"
    ;;
  Darwin)
    # macOS builds use the FFmpeg installed on the system (brew install ffmpeg)
    # or the file named by FFMPEG_PATH.
    cargo build --release --bin pulse-studio
    APP="dist/Pulse Studio.app"
    rm -rf "$APP"
    mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
    cp target/release/pulse-studio "$APP/Contents/MacOS/pulse-studio"
    # App icon: convert the 128x128 RGBA mark to .icns when the macOS tools exist.
    if command -v ffmpeg >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1 && command -v sips >/dev/null 2>&1; then
      tmp=$(mktemp -d)
      if ffmpeg -loglevel error -y -f rawvideo -pix_fmt rgba -s 128x128 -i assets/app-icon-128.rgba "$tmp/icon-128.png"; then
        mkdir -p "$tmp/AppIcon.iconset"
        for s in 16 32 128 256 512; do
          sips -z "$s" "$s" "$tmp/icon-128.png" --out "$tmp/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
        done
        iconutil -c icns "$tmp/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns" || true
      fi
      rm -rf "$tmp"
    fi
    cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Pulse Studio</string>
  <key>CFBundleDisplayName</key><string>Pulse Studio</string>
  <key>CFBundleIdentifier</key><string>io.github.chaos157.pulse-studio</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleExecutable</key><string>pulse-studio</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
EOF
    OUT="dist/Pulse-Studio-macOS-$ARCHNAME.zip"
    rm -f "$OUT"
    ditto -c -k --keepParent "$APP" "$OUT"
    rm -rf "$APP"
    echo "Built $OUT"
    ;;
  *)
    echo "Unsupported OS: $OS (on Windows use scripts/build-setup.sh)" >&2
    exit 1
    ;;
esac
