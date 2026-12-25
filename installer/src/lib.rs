//! Core install / uninstall logic for the Pulse Studio setup wizard.
//!
//! Everything here is plain std + the Windows tools that ship with every PC
//! (`reg.exe` for the Apps & Features entry and `powershell.exe` for the two
//! `.lnk` shortcuts). No administrator rights are needed for the default
//! per-user location.
//!
//! A few environment variables exist so the setup can be tested without
//! touching the real Desktop, Start menu or registry:
//!   PULSE_SETUP_DESKTOP_DIR   folder used instead of the Desktop
//!   PULSE_SETUP_PROGRAMS_DIR  folder used instead of the Start menu Programs folder
//!   PULSE_SETUP_REG_KEY       Uninstall registry key used instead of the default

pub mod ui;

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const APP_NAME: &str = "Pulse Studio";
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const APP_EXE_NAME: &str = "Pulse Studio.exe";
pub const UNINSTALL_EXE_NAME: &str = "Uninstall.exe";
pub const DEFAULT_UNINSTALL_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Pulse Studio";

const CHUNK: usize = 4 * 1024 * 1024;

/// One progress update sent to the wizard.
#[derive(Clone, Debug)]
pub struct ProgressEvent {
    /// 0-based stage index (see `INSTALL_STAGES` / `UNINSTALL_STAGES`).
    pub step: u8,
    pub done: u64,
    pub total: u64,
}

pub const INSTALL_STAGES: [&str; 4] = [
    "Preparing install folder",
    "Copying Pulse Studio",
    "Creating shortcuts",
    "Registering with Windows",
];

pub const UNINSTALL_STAGES: [&str; 3] = [
    "Removing shortcuts",
    "Updating Windows",
    "Removing app files",
];

#[derive(Clone, Debug)]
pub struct InstallOptions {
    pub dir: PathBuf,
    pub desktop_shortcut: bool,
    pub start_menu_shortcut: bool,
}

#[derive(Clone, Debug)]
pub struct InstallSummary {
    pub dir: PathBuf,
    pub app_path: PathBuf,
    pub desktop_lnk: Option<PathBuf>,
    pub start_lnk: Option<PathBuf>,
    pub size_mb: u64,
}

#[cfg(windows)]
fn quiet(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: the helper consoles (reg / powershell / cmd) never flash on screen.
    cmd.creation_flags(0x0800_0000)
}

#[cfg(not(windows))]
fn quiet(cmd: &mut Command) -> &mut Command {
    cmd
}

pub fn uninstall_key() -> String {
    std::env::var("PULSE_SETUP_REG_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_UNINSTALL_KEY.to_string())
}

/// Default per-user install folder: %LOCALAPPDATA%\Programs\Pulse Studio.
pub fn default_install_dir() -> PathBuf {
    for key in ["LOCALAPPDATA", "USERPROFILE"] {
        if let Ok(v) = std::env::var(key) {
            if !v.trim().is_empty() {
                return PathBuf::from(v).join("Programs").join(APP_NAME);
            }
        }
    }
    std::env::temp_dir().join(APP_NAME)
}

/// Store the install folder with Windows backslashes whatever mix of `/` and
/// `\` the user typed, so shortcuts, the registry entry and the summary all
/// show the same clean path.
pub fn normalize_dir(dir: &Path) -> PathBuf {
    let s = dir.to_string_lossy().replace('/', "\\");
    let trimmed = s.trim_end_matches('\\');
    let clean = if trimmed.ends_with(':') { s.as_str() } else { trimmed };
    PathBuf::from(clean)
}

/// Check the install folder before anything is copied.
pub fn validate_install_dir(dir: &Path) -> Result<(), String> {
    let s = dir.to_string_lossy();
    let s = s.trim();
    if s.is_empty() {
        return Err("Choose an install folder.".to_string());
    }
    let p = Path::new(s);
    if !p.is_absolute() {
        return Err(
            "The install folder must be a full path, for example C:\\Users\\You\\AppData\\Local\\Programs\\Pulse Studio."
                .to_string(),
        );
    }
    if p.parent().is_none() {
        return Err("Pick a folder for the app, not the root of a drive.".to_string());
    }
    if p.exists() && !p.is_dir() {
        return Err("That path is a file. Pick a folder for the install.".to_string());
    }
    Ok(())
}

/// Copy `bytes` to `dest` through a `.tmp` file so a half-written file never
/// replaces a good one, reporting byte progress.
fn write_with_progress(
    bytes: &[u8],
    dest: &Path,
    done: &mut u64,
    total: u64,
    step: u8,
    progress: &mut dyn FnMut(ProgressEvent),
) -> Result<(), String> {
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let tmp = dest.with_extension("tmp");
    let mut file = File::create(&tmp)
        .map_err(|e| format!("Could not write to {}: {e}", tmp.display()))?;
    for chunk in bytes.chunks(CHUNK) {
        file.write_all(chunk)
            .map_err(|e| format!("Could not write {name}: {e}"))?;
        *done += chunk.len() as u64;
        progress(ProgressEvent { step, done: *done, total });
    }
    file.sync_all().ok();
    drop(file);
    if let Err(e) = fs::rename(&tmp, dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "Could not replace {name} in the install folder. Close {APP_NAME} if it is running, then try again. ({e})"
        ));
    }
    Ok(())
}

const SHORTCUT_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$mode = $env:PULSE_SHORTCUT_MODE
$desktopDir = if ($env:PULSE_SETUP_DESKTOP_DIR) { $env:PULSE_SETUP_DESKTOP_DIR } else { [Environment]::GetFolderPath('Desktop') }
$programsDir = if ($env:PULSE_SETUP_PROGRAMS_DIR) { $env:PULSE_SETUP_PROGRAMS_DIR } else { [Environment]::GetFolderPath('Programs') }
$desktopLnk = if ($desktopDir) { Join-Path $desktopDir 'Pulse Studio.lnk' } else { '' }
$startLnk = if ($programsDir) { Join-Path $programsDir 'Pulse Studio.lnk' } else { '' }
$ws = New-Object -ComObject WScript.Shell
if ($mode -eq 'remove') {
  foreach ($p in @($desktopLnk, $startLnk)) {
    if ($p -and (Test-Path -LiteralPath $p)) {
      try {
        $sc = $ws.CreateShortcut($p)
        if ($sc.TargetPath -like '*Pulse Studio.exe') { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
      } catch { }
    }
  }
  exit 0
}
$target = $env:PULSE_SHORTCUT_TARGET
$work = $env:PULSE_SHORTCUT_WORKDIR
if ($env:PULSE_SHORTCUT_DESKTOP -eq '1' -and $desktopLnk) {
  $s = $ws.CreateShortcut($desktopLnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = $work
  $s.IconLocation = "$target,0"
  $s.Description = 'Pulse Studio'
  $s.Save()
  Write-Output "DESKTOP=$desktopLnk"
}
if ($env:PULSE_SHORTCUT_PROGRAMS -eq '1' -and $startLnk) {
  $s = $ws.CreateShortcut($startLnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = $work
  $s.IconLocation = "$target,0"
  $s.Description = 'Pulse Studio'
  $s.Save()
  Write-Output "PROGRAMS=$startLnk"
}
"#;

/// Create (mode "install") or remove (mode "remove") the shortcuts.
/// Returns the shortcut paths that were created.
fn shortcuts_run(
    mode: &str,
    target_dir: &Path,
    desktop: bool,
    programs: bool,
) -> Result<(Option<PathBuf>, Option<PathBuf>), String> {
    let target = target_dir.join(APP_EXE_NAME);
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        SHORTCUT_SCRIPT,
    ])
    .env("PULSE_SHORTCUT_MODE", mode)
    .env("PULSE_SHORTCUT_TARGET", &target)
    .env("PULSE_SHORTCUT_WORKDIR", target_dir)
    .env("PULSE_SHORTCUT_DESKTOP", if desktop { "1" } else { "0" })
    .env("PULSE_SHORTCUT_PROGRAMS", if programs { "1" } else { "0" })
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    quiet(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Could not start PowerShell to manage shortcuts: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("unknown error");
        return Err(format!("Could not update the shortcuts: {first}"));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut desktop_lnk = None;
    let mut start_lnk = None;
    for line in text.lines() {
        let line = line.trim();
        if let Some(p) = line.strip_prefix("DESKTOP=") {
            desktop_lnk = Some(PathBuf::from(p.trim()));
        } else if let Some(p) = line.strip_prefix("PROGRAMS=") {
            start_lnk = Some(PathBuf::from(p.trim()));
        }
    }
    Ok((desktop_lnk, start_lnk))
}

fn reg(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("reg.exe");
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    quiet(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Could not run reg.exe: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "Could not update the Windows uninstall list: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Add (or update) the Apps & Features entry under HKCU.
pub fn register_install(dir: &Path, size_mb: u64) -> Result<(), String> {
    let key = uninstall_key();
    let app = dir.join(APP_EXE_NAME).to_string_lossy().to_string();
    let uninst = dir.join(UNINSTALL_EXE_NAME).to_string_lossy().to_string();
    let uninst_q = format!("\"{uninst}\"");
    let uninst_quiet = format!("\"{uninst}\" --silent");
    let dir_s = dir.to_string_lossy().to_string();
    let size_s = size_mb.to_string();
    let entries: [(&str, &str, &str); 11] = [
        ("DisplayName", "REG_SZ", APP_NAME),
        ("DisplayVersion", "REG_SZ", APP_VERSION),
        ("Publisher", "REG_SZ", APP_NAME),
        ("InstallLocation", "REG_SZ", &dir_s),
        ("DisplayIcon", "REG_SZ", &app),
        ("UninstallString", "REG_SZ", &uninst_q),
        ("QuietUninstallString", "REG_SZ", &uninst_quiet),
        ("NoModify", "REG_DWORD", "1"),
        ("NoRepair", "REG_DWORD", "1"),
        ("EstimatedSize", "REG_DWORD", &size_s),
        ("Comments", "REG_SZ", "Pulse Studio video editor"),
    ];
    for (name, ty, val) in entries {
        reg(&["add", &key, "/v", name, "/t", ty, "/d", val, "/f"])?;
    }
    Ok(())
}

pub fn unregister_uninstall() {
    let key = uninstall_key();
    let _ = reg(&["delete", &key, "/f"]);
}

/// Read a REG_SZ value from `reg query` output.
fn parse_reg_query_value(output: &str, name: &str) -> Option<String> {
    for line in output.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix(name) {
            let rest = rest.trim_start();
            if let Some(v) = rest.strip_prefix("REG_SZ") {
                let v = v.trim();
                if !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
    }
    None
}

/// Find an existing installation (registry entry first, then the default folder).
pub fn existing_install() -> Option<PathBuf> {
    let key = uninstall_key();
    if let Ok(out) = reg(&["query", &key, "/v", "InstallLocation"]) {
        if let Some(dir) = parse_reg_query_value(&out, "InstallLocation") {
            let p = PathBuf::from(dir);
            if p.join(APP_EXE_NAME).is_file() {
                return Some(p);
            }
        }
    }
    let def = default_install_dir();
    if def.join(APP_EXE_NAME).is_file() {
        return Some(def);
    }
    None
}

/// Version of the installed app from the uninstall registry entry, if present.
pub fn registered_version() -> Option<String> {
    let key = uninstall_key();
    let out = reg(&["query", &key, "/v", "DisplayVersion"]).ok()?;
    parse_reg_query_value(&out, "DisplayVersion")
}

/// Install the app: copy the embedded program and uninstaller, create the
/// shortcuts and register the uninstall entry.
pub fn install(
    payload: &[u8],
    uninstaller: &[u8],
    opts: &InstallOptions,
    progress: &mut dyn FnMut(ProgressEvent),
) -> Result<InstallSummary, String> {
    validate_install_dir(&opts.dir)?;
    let dir = normalize_dir(&opts.dir);
    let total = (payload.len() + uninstaller.len()) as u64;
    let total = total.max(1);

    // Stage 0: prepare the folder and make sure it is writable.
    progress(ProgressEvent { step: 0, done: 0, total });
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create the install folder {}: {e}", dir.display()))?;
    let probe = dir.join(".pulse-setup-check.tmp");
    fs::write(&probe, b"ok").map_err(|e| {
        format!(
            "This folder cannot be written to ({}). Pick another folder. ({e})",
            dir.display()
        )
    })?;
    let _ = fs::remove_file(&probe);

    // Stage 1: copy the app and the uninstaller.
    progress(ProgressEvent { step: 1, done: 0, total });
    let mut done = 0u64;
    let app_path = dir.join(APP_EXE_NAME);
    write_with_progress(payload, &app_path, &mut done, total, 1, progress)?;
    write_with_progress(uninstaller, &dir.join(UNINSTALL_EXE_NAME), &mut done, total, 1, progress)?;

    // Stage 2: shortcuts.
    progress(ProgressEvent { step: 2, done: total, total });
    let (desktop_lnk, start_lnk) =
        shortcuts_run("install", &dir, opts.desktop_shortcut, opts.start_menu_shortcut)?;

    // Stage 3: registry.
    progress(ProgressEvent { step: 3, done: total, total });
    let size_mb = (total + 1_048_575) / 1_048_576;
    register_install(&dir, size_mb)?;

    Ok(InstallSummary { dir, app_path, desktop_lnk, start_lnk, size_mb })
}

/// WebView2 keeps its browser cache in `<exe>.WebView2` next to the exe. The
/// installed app creates one inside the install folder, so uninstall removes it.
fn webview_cache_dirs(install_dir: &Path) -> [PathBuf; 2] {
    [
        install_dir.join(format!("{APP_EXE_NAME}.WebView2")),
        install_dir.join(format!("{UNINSTALL_EXE_NAME}.WebView2")),
    ]
}

/// Remove a folder tree, retrying briefly because WebView2 browser processes
/// can hold the cache for a moment after their window closes.
fn remove_dir_with_retry(dir: &Path, tries: u32) -> bool {
    for i in 0..tries {
        if fs::remove_dir_all(dir).is_ok() || !dir.exists() {
            return true;
        }
        if i + 1 < tries {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    }
    !dir.exists()
}

/// Remove shortcuts, the registry entry and the app files. The running
/// `Uninstall.exe` and the folder itself are removed afterwards by
/// `spawn_cleanup` once this process has exited.
pub fn uninstall_cleanup(
    install_dir: &Path,
    progress: &mut dyn FnMut(ProgressEvent),
) -> Result<(), String> {
    let install_dir = normalize_dir(install_dir);
    let install_dir = install_dir.as_path();
    let total = 100u64;
    // Stage 0: shortcuts.
    progress(ProgressEvent { step: 0, done: 0, total });
    let _ = shortcuts_run("remove", install_dir, true, true);

    // Stage 1: registry entry.
    progress(ProgressEvent { step: 1, done: 34, total });
    unregister_uninstall();

    // Stage 2: app files and the app's WebView2 cache (never touch unknown files or user data).
    progress(ProgressEvent { step: 2, done: 67, total });
    let mut errors = Vec::new();
    for name in [APP_EXE_NAME, "Pulse Studio.tmp", "Uninstall.tmp", ".pulse-setup-check.tmp"] {
        let p = install_dir.join(name);
        if p.exists() {
            if let Err(e) = fs::remove_file(&p) {
                errors.push(format!("{}: {e}", p.display()));
            }
        }
    }
    // The uninstaller's own cache (if one exists from an older version) is
    // removed by the cleanup helper once this exe has exited.
    let app_cache = &webview_cache_dirs(install_dir)[0];
    if app_cache.exists() && !remove_dir_with_retry(app_cache, 4) {
        errors.push(format!("{}: could not remove the WebView2 cache", app_cache.display()));
    }
    // Succeeds when the folder is now empty (i.e. only the running Uninstall.exe is left and gone later).
    let _ = fs::remove_dir(install_dir);
    progress(ProgressEvent { step: 2, done: total, total });
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Some app files could not be removed. Close Pulse Studio and delete the folder by hand if needed.\n{}",
            errors.join("\n")
        ))
    }
}

/// Start the small cleanup helper. It runs from %TEMP%, waits for this
/// process to exit, then removes `Uninstall.exe`, the app files and the
/// install folder, and finally deletes itself.
pub fn spawn_cleanup(install_dir: &Path) -> Result<(), String> {
    let me = std::env::current_exe().map_err(|e| format!("Could not find the uninstaller: {e}"))?;
    let temp = std::env::temp_dir().join(format!("PulseStudio-Cleanup-{}.exe", std::process::id()));
    fs::copy(&me, &temp).map_err(|e| format!("Could not prepare the cleanup helper: {e}"))?;
    let mut cmd = Command::new(&temp);
    cmd.arg("--cleanup")
        .arg(install_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    quiet(&mut cmd);
    cmd.spawn().map_err(|e| format!("Could not start the cleanup helper: {e}"))?;
    Ok(())
}

/// Entry point of the cleanup helper (`Uninstall.exe --cleanup <dir>`).
pub fn run_cleanup(install_dir: &Path) {
    let uninstaller = install_dir.join(UNINSTALL_EXE_NAME);
    // Wait until the main uninstaller process has exited and released its exe file.
    for _ in 0..160 {
        if !uninstaller.exists() || fs::remove_file(&uninstaller).is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    for name in [APP_EXE_NAME, "Pulse Studio.tmp", "Uninstall.tmp"] {
        let _ = fs::remove_file(install_dir.join(name));
    }
    for cache in webview_cache_dirs(install_dir) {
        if cache.exists() {
            remove_dir_with_retry(&cache, 12);
        }
    }
    let _ = fs::remove_dir(install_dir);
    schedule_self_delete();
}

/// Delete this helper exe shortly after it exits. The path travels in an
/// environment variable so spaces or special characters cannot break quoting.
fn schedule_self_delete() {
    let Ok(me) = std::env::current_exe() else { return };
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Start-Sleep -Milliseconds 1100; Remove-Item -LiteralPath $env:PULSE_CLEANUP_SELF -Force -ErrorAction SilentlyContinue",
    ])
    .env("PULSE_CLEANUP_SELF", &me)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    quiet(&mut cmd);
    let _ = cmd.spawn();
}

/// Start the installed app after setup. The child gets its own hidden-inherit
/// stdio so it keeps running when setup closes.
pub fn launch_app(app_path: &Path) -> Result<(), String> {
    let dir = app_path.parent().unwrap_or_else(|| Path::new("."));
    let mut cmd = Command::new(app_path);
    cmd.current_dir(dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| format!("Could not start {}: {e}", app_path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_install_dir_rejects_empty_relative_and_drive_root() {
        assert!(validate_install_dir(Path::new("")).is_err());
        assert!(validate_install_dir(Path::new("   ")).is_err());
        assert!(validate_install_dir(Path::new("Programs\\Pulse Studio")).is_err());
        #[cfg(windows)]
        assert!(validate_install_dir(Path::new("C:\\")).is_err());
    }

    #[test]
    fn validate_install_dir_accepts_a_normal_full_path() {
        let base = std::env::temp_dir().join(format!("pulse-setup-test-{}", std::process::id()));
        assert!(validate_install_dir(&base.join("Programs").join("Pulse Studio")).is_ok());
        // A file where the folder should be is rejected.
        let _ = fs::create_dir_all(&base);
        let file = base.join("not-a-folder.txt");
        fs::write(&file, "x").unwrap();
        assert!(validate_install_dir(&file).is_err());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reg_query_parser_reads_the_install_location() {
        let out = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Pulse Studio\r\n    InstallLocation    REG_SZ    C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Pulse Studio\r\n\r\n";
        assert_eq!(
            parse_reg_query_value(out, "InstallLocation").as_deref(),
            Some("C:\\Users\\Ada Lovelace\\AppData\\Local\\Programs\\Pulse Studio")
        );
        assert_eq!(parse_reg_query_value(out, "DisplayIcon"), None);
    }

    #[test]
    fn normalize_dir_uses_windows_backslashes() {
        assert_eq!(normalize_dir(Path::new("C:/Users/Ada/AppData/Local/Programs/Pulse Studio")), PathBuf::from("C:\\Users\\Ada\\AppData\\Local\\Programs\\Pulse Studio"));
        assert_eq!(normalize_dir(Path::new("C:\\Apps\\Pulse Studio\\")), PathBuf::from("C:\\Apps\\Pulse Studio"));
        #[cfg(windows)]
        assert_eq!(normalize_dir(Path::new("C:\\")), PathBuf::from("C:\\"));
    }

    #[test]
    fn stages_cover_the_work() {
        assert_eq!(INSTALL_STAGES.len(), 4);
        assert_eq!(UNINSTALL_STAGES.len(), 3);
        assert!(INSTALL_STAGES.iter().chain(UNINSTALL_STAGES.iter()).all(|s| !s.trim().is_empty()));
    }

    #[test]
    fn remove_dir_with_retry_deletes_a_webview_cache_tree() {
        let base = std::env::temp_dir().join(format!("pulse-cache-test-{}", std::process::id()));
        let cache = base.join("Pulse Studio.exe.WebView2");
        fs::create_dir_all(cache.join("EBWebView").join("Default")).unwrap();
        fs::write(cache.join("EBWebView").join("Default").join("data.bin"), b"x").unwrap();
        assert!(remove_dir_with_retry(&cache, 2));
        assert!(!cache.exists());
        let _ = fs::remove_dir_all(&base);
    }
}
