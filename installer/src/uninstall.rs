#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Pulse Studio uninstaller. Setup copies this exe into the install folder as
//! `Uninstall.exe` and registers it in Windows Settings > Apps.
//!
//! GUI:     Uninstall.exe
//! Silent:  Uninstall.exe --silent
//! Cleanup helper (started by the uninstaller itself from %TEMP%):
//!          Uninstall.exe --cleanup <install folder>

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

use pulse_setup::ui::{self, UiMessage};
use pulse_setup::*;
use tao::event_loop::EventLoopProxy;

const WIZARD_HTML: &str = include_str!("wizard.html");
const APP_ICON_RGBA: &[u8] = include_bytes!("../../assets/app-icon-128.rgba");
const APP_ICON_SIZE: u32 = 128;

/// The folder this exe lives in (the install folder).
fn own_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(default_install_dir)
}

fn run_silent(dir: &Path) -> i32 {
    match uninstall_cleanup(dir, &mut |_p| {}) {
        Ok(()) => {
            let _ = spawn_cleanup(&normalize_dir(dir));
            println!("Removed Pulse Studio from this PC.");
            0
        }
        Err(e) => {
            eprintln!("Uninstall failed: {e}");
            1
        }
    }
}

fn run_wizard(install_dir: PathBuf) -> ! {
    let boot = serde_json::json!({
        "mode": "uninstall",
        "version": APP_VERSION,
        "installDir": install_dir.to_string_lossy(),
        "allowLaunch": false,
        "appMb": 0,
        "installStages": INSTALL_STAGES,
        "uninstallStages": UNINSTALL_STAGES,
    });
    let init = format!("window.__WIZARD_BOOT__ = {boot};");
    let started = Arc::new(AtomicBool::new(false));
    let busy = Arc::new(AtomicBool::new(false));

    ui::run(
        "Pulse Studio Uninstall",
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
                "uninstall" => {
                    if busy.swap(true, Ordering::SeqCst) {
                        return;
                    }
                    started.store(true, Ordering::SeqCst);
                    ui::eval_event(proxy, &serde_json::json!({ "type": "started" }));
                    let proxy = proxy.clone();
                    let dir = install_dir.clone();
                    let busy = busy.clone();
                    thread::spawn(move || {
                        let p = proxy.clone();
                        let mut progress = |ev: ProgressEvent| {
                            ui::eval_event(
                                &p,
                                &serde_json::json!({ "type": "progress", "step": ev.step, "done": ev.done, "total": ev.total }),
                            );
                        };
                        match uninstall_cleanup(&dir, &mut progress) {
                            Ok(()) => ui::eval_event(&proxy, &serde_json::json!({ "type": "done", "summary": {} })),
                            Err(message) => {
                                ui::eval_event(&proxy, &serde_json::json!({ "type": "error", "message": message }))
                            }
                        }
                        busy.store(false, Ordering::SeqCst);
                    });
                }
                "close" | "window-close" => {
                    // Do not interrupt removal half-way; the window closes on the
                    // finish page, after an error, or before removal has started.
                    if busy.load(Ordering::SeqCst) {
                        return;
                    }
                    // Once removal has started, hand the last step (deleting this
                    // running exe and the folder) to the cleanup helper, which
                    // runs from %TEMP% after this process exits.
                    if started.load(Ordering::SeqCst) {
                        let _ = spawn_cleanup(&install_dir);
                    }
                    let _ = proxy.send_event(UiMessage::Exit);
                }
                _ => {}
            }
        },
    )
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(pos) = args.iter().position(|a| a == "--cleanup") {
        if let Some(dir) = args.get(pos + 1) {
            run_cleanup(Path::new(dir));
        }
        return;
    }
    let mut dir = own_dir();
    if let Some(pos) = args.iter().position(|a| a == "--install-dir") {
        if let Some(v) = args.get(pos + 1) {
            dir = PathBuf::from(v);
        }
    }
    if args.iter().any(|a| a == "--silent" || a == "--quiet") {
        std::process::exit(run_silent(&dir));
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!(
            "Pulse Studio {} Uninstall\n\nUSAGE:\n  Uninstall.exe            Open the uninstall wizard\n  Uninstall.exe --silent   Remove Pulse Studio without a window\n\nThe uninstaller removes the app files, shortcuts and the Windows entry.\nProjects, media and presets are kept.",
            APP_VERSION
        );
        return;
    }
    run_wizard(dir);
}
