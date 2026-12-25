#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Pulse Studio setup wizard.
//!
//! GUI:     pulse-studio-setup.exe
//! Silent:  pulse-studio-setup.exe --silent [--install-dir <dir>]
//!          [--no-desktop-shortcut] [--no-start-menu] [--no-launch]
//!
//! The built app (target/release/pulse-studio.exe) and the uninstaller
//! (target/release/pulse-studio-uninstall.exe) are embedded, so the setup exe
//! is a single self-contained file. Build with scripts/build-setup.sh.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;

use pulse_setup::ui::{self, UiMessage};
use pulse_setup::*;
use tao::event_loop::EventLoopProxy;

const WIZARD_HTML: &str = include_str!("wizard.html");
const APP_ICON_RGBA: &[u8] = include_bytes!("../../assets/app-icon-128.rgba");
const APP_ICON_SIZE: u32 = 128;
const APP_PAYLOAD: &[u8] =
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../target/release/pulse-studio.exe"));
const UNINSTALLER: &[u8] =
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../target/release/pulse-studio-uninstall.exe"));

struct Cli {
    silent: bool,
    install_dir: Option<PathBuf>,
    desktop: bool,
    start_menu: bool,
    launch: bool,
    help: bool,
}

fn parse_cli() -> Cli {
    let mut cli = Cli {
        silent: false,
        install_dir: None,
        desktop: true,
        start_menu: true,
        launch: true,
        help: false,
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--silent" | "--quiet" => cli.silent = true,
            "--install-dir" => {
                if let Some(v) = args.get(i + 1) {
                    cli.install_dir = Some(PathBuf::from(v));
                    i += 1;
                }
            }
            "--no-desktop-shortcut" => cli.desktop = false,
            "--no-start-menu" => cli.start_menu = false,
            "--no-launch" => cli.launch = false,
            "--help" | "-h" => cli.help = true,
            _ => {}
        }
        i += 1;
    }
    cli
}

fn usage() -> String {
    format!(
        "Pulse Studio {} Setup\n\n\
         Opens the setup wizard. Without a window, use --silent:\n\n\
         USAGE:\n  pulse-studio-setup [--silent] [--install-dir <folder>] [--no-desktop-shortcut]\n                      [--no-start-menu] [--no-launch]\n\n\
         OPTIONS:\n  --silent                Install without the wizard window\n  --install-dir <folder>  Install folder (default: %LOCALAPPDATA%\\Programs\\Pulse Studio)\n  --no-desktop-shortcut   Do not create a Desktop shortcut\n  --no-start-menu         Do not add a Start menu shortcut\n  --no-launch             Do not start Pulse Studio after setup\n  -h, --help              Show this help\n\nThe last four options also pre-fill the wizard window.",
        APP_VERSION
    )
}

fn payload_mb() -> u64 {
    ((APP_PAYLOAD.len() + UNINSTALLER.len()) as u64 + 1_048_575) / 1_048_576
}

fn run_silent(cli: &Cli) -> i32 {
    let dir = cli.install_dir.clone().unwrap_or_else(default_install_dir);
    let opts = InstallOptions {
        dir,
        desktop_shortcut: cli.desktop,
        start_menu_shortcut: cli.start_menu,
    };
    match install(APP_PAYLOAD, UNINSTALLER, &opts, &mut |_p| {}) {
        Ok(sum) => {
            if cli.launch {
                if let Err(e) = launch_app(&sum.app_path) {
                    eprintln!("{e}");
                    return 1;
                }
            }
            println!("Installed Pulse Studio {} to {}", APP_VERSION, sum.dir.display());
            0
        }
        Err(e) => {
            eprintln!("Setup failed: {e}");
            1
        }
    }
}

fn run_wizard(cli: &Cli) -> ! {
    // --install-dir pre-fills the folder; then only that folder counts as an existing install.
    let default_dir = cli.install_dir.clone().unwrap_or_else(default_install_dir);
    let existing = if cli.install_dir.is_some() {
        default_dir.join(APP_EXE_NAME).is_file().then(|| default_dir.clone())
    } else {
        existing_install()
    };
    let existing_json = match &existing {
        Some(dir) => serde_json::json!({
            "dir": dir.to_string_lossy(),
            "version": registered_version(),
        }),
        None => serde_json::Value::Null,
    };
    let boot = serde_json::json!({
        "mode": "install",
        "version": APP_VERSION,
        "defaultDir": default_dir.to_string_lossy(),
        "existing": existing_json,
        "desktop": cli.desktop,
        "startMenu": cli.start_menu,
        "allowLaunch": cli.launch,
        "appMb": payload_mb(),
        "installStages": INSTALL_STAGES,
        "uninstallStages": UNINSTALL_STAGES,
    });
    let init = format!("window.__WIZARD_BOOT__ = {boot};");
    let busy = Arc::new(std::sync::atomic::AtomicBool::new(false));

    ui::run(
        "Pulse Studio Setup",
        WIZARD_HTML,
        init,
        APP_ICON_RGBA,
        APP_ICON_SIZE,
        780.0,
        560.0,
        move |body, proxy: &EventLoopProxy<UiMessage>| {
            let msg: serde_json::Value = match serde_json::from_str(body) {
                Ok(v) => v,
                Err(_) => return,
            };
            let cmd = msg.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
            match cmd {
                "browse" => {
                    let start = msg.get("dir").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let proxy = proxy.clone();
                    thread::spawn(move || {
                        let mut dlg = rfd::FileDialog::new().set_title("Choose the install folder");
                        if !start.is_empty() && Path::new(&start).is_dir() {
                            dlg = dlg.set_directory(&start);
                        }
                        let picked = dlg.pick_folder();
                        ui::eval_event(
                            &proxy,
                            &serde_json::json!({
                                "type": "browsed",
                                "dir": picked.map(|p| p.to_string_lossy().to_string()),
                            }),
                        );
                    });
                }
                "install" => {
                    let dir = PathBuf::from(msg.get("dir").and_then(|v| v.as_str()).unwrap_or("").trim());
                    let desktop = msg.get("desktop").and_then(|v| v.as_bool()).unwrap_or(true);
                    let start_menu = msg.get("startMenu").and_then(|v| v.as_bool()).unwrap_or(true);
                    if let Err(message) = validate_install_dir(&dir) {
                        ui::eval_event(proxy, &serde_json::json!({ "type": "invalid", "message": message }));
                        return;
                    }
                    if busy.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    ui::eval_event(proxy, &serde_json::json!({ "type": "started" }));
                    let proxy = proxy.clone();
                    let busy = busy.clone();
                    thread::spawn(move || {
                        let opts = InstallOptions { dir, desktop_shortcut: desktop, start_menu_shortcut: start_menu };
                        let p = proxy.clone();
                        let mut progress = |ev: ProgressEvent| {
                            ui::eval_event(
                                &p,
                                &serde_json::json!({ "type": "progress", "step": ev.step, "done": ev.done, "total": ev.total }),
                            );
                        };
                        match install(APP_PAYLOAD, UNINSTALLER, &opts, &mut progress) {
                            Ok(sum) => ui::eval_event(
                                &proxy,
                                &serde_json::json!({
                                    "type": "done",
                                    "summary": {
                                        "dir": sum.dir.to_string_lossy(),
                                        "app_path": sum.app_path.to_string_lossy(),
                                        "desktop_lnk": sum.desktop_lnk.as_ref().map(|p| p.to_string_lossy().to_string()),
                                        "start_lnk": sum.start_lnk.as_ref().map(|p| p.to_string_lossy().to_string()),
                                        "size_mb": sum.size_mb,
                                    },
                                }),
                            ),
                            Err(message) => {
                                ui::eval_event(&proxy, &serde_json::json!({ "type": "error", "message": message }))
                            }
                        }
                        busy.store(false, std::sync::atomic::Ordering::SeqCst);
                    });
                }
                "finish" => {
                    let launch = msg.get("launch").and_then(|v| v.as_bool()).unwrap_or(false);
                    let dir = PathBuf::from(msg.get("dir").and_then(|v| v.as_str()).unwrap_or(""));
                    if launch && !dir.as_os_str().is_empty() {
                        let _ = launch_app(&dir.join(APP_EXE_NAME));
                    }
                    let _ = proxy.send_event(UiMessage::Exit);
                }
                "close" | "window-close" => {
                    // Let a running install finish; closing now would leave a half-installed app.
                    if busy.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    let _ = proxy.send_event(UiMessage::Exit);
                }
                _ => {}
            }
        },
    )
}

fn main() {
    let cli = parse_cli();
    if cli.help {
        println!("{}", usage());
        std::process::exit(0);
    }
    if cli.silent {
        std::process::exit(run_silent(&cli));
    }
    run_wizard(&cli);
}
