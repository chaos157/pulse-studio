//! Small WebView2 wizard window shared by the setup and uninstall binaries.
//! The page is local HTML (no server, no network). JS talks to Rust with
//! `window.ipc.postMessage(json)`; Rust pushes updates back with
//! `window.__wizard.event(json)`.

use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Icon, Theme, WindowBuilder};
use wry::http::Request;
use wry::{WebContext, WebViewBuilder};

pub enum UiMessage {
    Ipc(String),
    Eval(String),
    Exit,
}

/// Queue a wizard event (`window.__wizard.event(...)`) on the UI thread.
pub fn eval_event(proxy: &EventLoopProxy<UiMessage>, ev: &serde_json::Value) {
    let js = format!("window.__wizard && window.__wizard.event({ev})");
    let _ = proxy.send_event(UiMessage::Eval(js));
}

/// Show a native error dialog and stop. Used when the window or the WebView2
/// runtime cannot start, so the failure is not silent in a GUI-subsystem exe.
fn fatal(title: &str, message: &str) -> ! {
    rfd::MessageDialog::new()
        .set_title(title)
        .set_description(message)
        .set_level(rfd::MessageLevel::Error)
        .show();
    std::process::exit(1);
}

/// Show the wizard window and run its event loop. `on_message` receives each
/// IPC JSON string plus the proxy used to evaluate script / exit the loop.
/// A native window close arrives as `{"cmd":"window-close"}`.
pub fn run<F>(
    title: &str,
    html: &'static str,
    init_script: String,
    icon_rgba: &'static [u8],
    icon_size: u32,
    width: f64,
    height: f64,
    mut on_message: F,
) -> !
where
    F: FnMut(&str, &EventLoopProxy<UiMessage>) + 'static,
{
    let event_loop = EventLoopBuilder::<UiMessage>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let proxy_ipc = proxy.clone();

    let mut window_builder = WindowBuilder::new()
        .with_title(title)
        .with_inner_size(LogicalSize::new(width, height))
        .with_resizable(false)
        .with_maximizable(false)
        .with_theme(Some(Theme::Dark));
    if let Ok(icon) = Icon::from_rgba(icon_rgba.to_vec(), icon_size, icon_size) {
        window_builder = window_builder.with_window_icon(Some(icon));
    }
    let window = match window_builder.build(&event_loop) {
        Ok(w) => w,
        Err(e) => fatal(title, &format!("Could not open the window for Pulse Studio. ({e})")),
    };

    // Keep the WebView2 browser cache in %TEMP% instead of next to the exe, so
    // the wizard never writes into the folder it was started from (read-only
    // media, USB sticks) and leaves no cache folders behind in the install dir.
    let stem = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "wizard".to_string());
    let cache_dir = std::env::temp_dir().join(format!("PulseStudio-Wizard-{stem}"));
    let mut web_context = WebContext::new(Some(cache_dir));

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_html(html)
        .with_initialization_script(&init_script)
        .with_ipc_handler(move |req: Request<String>| {
            let _ = proxy_ipc.send_event(UiMessage::Ipc(req.body().clone()));
        })
        .with_background_color((10, 10, 11, 255))
        .with_devtools(false)
        .build(&window);
    let webview = match webview {
        Ok(w) => w,
        Err(e) => fatal(
            title,
            &format!(
                "Pulse Studio needs the Microsoft Edge WebView2 Runtime to show its window.\n\nInstall the runtime from https://developer.microsoft.com/microsoft-edge/webview2/ and try again.\n\nDetails: {e}"
            ),
        ),
    };

    // `web_context` stays on this stack frame for as long as the event loop runs.
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UiMessage::Ipc(body)) => on_message(&body, &proxy),
            Event::UserEvent(UiMessage::Eval(js)) => {
                let _ = webview.evaluate_script(&js);
            }
            Event::UserEvent(UiMessage::Exit) => *control_flow = ControlFlow::Exit,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => on_message(r#"{"cmd":"window-close"}"#, &proxy),
            _ => {}
        }
    })
}
