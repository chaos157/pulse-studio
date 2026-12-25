#!/usr/bin/env bash
# Build the Pulse Studio app, then the uninstaller, then the setup wizard.
# The setup exe embeds the two release exes below, so the order matters.
# Outputs (in target/release):
#   pulse-studio.exe            the app
#   pulse-studio-uninstall.exe  copied into the install folder as Uninstall.exe
#   pulse-studio-setup.exe      the setup wizard (copy it to dist/Pulse-Studio-Setup.exe)
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --release --features bundled-tools --bin pulse-studio
cargo build --release -p pulse-studio-setup --bin pulse-studio-uninstall
cargo build --release -p pulse-studio-setup --bin pulse-studio-setup
