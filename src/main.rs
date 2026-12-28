#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::net::SocketAddr;
use std::path::PathBuf;

use pulse_studio::media::{ensure_bundled_tools, ffmpeg_bin, ffprobe_bin};
use pulse_studio::routes::build_router;
use pulse_studio::state::{default_data_dir, AppState};

// 128x128 RGBA app icon (the Pulse Studio mark) for the window and taskbar.
const APP_ICON_RGBA: &[u8] = include_bytes!("../assets/app-icon-128.rgba");
const APP_ICON_SIZE: u32 = 128;

struct Cli {
    server_only: bool,
    port: u16,
    data_dir: PathBuf,
}

fn parse_cli() -> Cli {
    let mut cli = Cli {
        server_only: false,
        port: 0,
        data_dir: default_data_dir(),
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--server-only" | "--no-window" | "--headless" => cli.server_only = true,
            "--port" => {
                if let Some(v) = args.get(i + 1) {
                    if let Ok(p) = v.parse::<u16>() {
                        cli.port = p;
                    }
                    i += 1;
                }
            }
            "--data-dir" => {
                if let Some(v) = args.get(i + 1) {
                    cli.data_dir = PathBuf::from(v);
                    i += 1;
                }
            }
            "--help" | "-h" => {
                println!("Pulse Studio — native Rust video editor\n\nUSAGE:\n  pulse-studio [--server-only] [--port <port>] [--data-dir <folder>]\n\nOPTIONS:\n  --server-only      Run only the local web server (for browser preview/testing)\n  --port <port>      Fixed loopback port (default: ephemeral)\n  --data-dir <dir>   Library/project data folder (default: Videos/Pulse Studio; an\n                     existing Videos/CutFlow Studio library is reused if present)\n  -h, --help         Show this help");
                std::process::exit(0);
            }
            _ => {}
        }
        i += 1;
    }
    cli
}

fn open_window(url: &str) -> anyhow::Result<()> {
    use tao::dpi::LogicalSize;
    use tao::event::{Event, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoop};
    use tao::window::WindowBuilder;
    use wry::WebViewBuilder;

    let event_loop = EventLoop::new();
    let mut window_builder = WindowBuilder::new()
        .with_title("Pulse Studio")
        .with_inner_size(LogicalSize::new(1480.0, 920.0))
        .with_min_inner_size(LogicalSize::new(1024.0, 680.0));
    if let Ok(icon) = tao::window::Icon::from_rgba(APP_ICON_RGBA.to_vec(), APP_ICON_SIZE, APP_ICON_SIZE) {
        window_builder = window_builder.with_window_icon(Some(icon));
    }
    let window = window_builder.build(&event_loop)?;

    let _webview = WebViewBuilder::new()
        .with_url(url)
        .with_hotkeys_zoom(false)
        .build(&window)?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}

fn main() -> anyhow::Result<()> {
    let cli = parse_cli();
    let state = AppState::new(cli.data_dir)?;
    ensure_bundled_tools(&state.data_dir)?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;

    let addr = SocketAddr::from(([127, 0, 0, 1], cli.port));
    let listener = runtime.block_on(async { tokio::net::TcpListener::bind(addr).await })?;
    let local_addr = listener.local_addr()?;
    let app = build_router(state.clone());
    runtime.spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("Pulse Studio server error: {e}");
        }
    });

    let url = format!("http://127.0.0.1:{}/", local_addr.port());
    println!("Pulse Studio {} — data: {}", env!("CARGO_PKG_VERSION"), state.data_dir.display());
    println!("FFmpeg: {} · FFprobe: {}", ffmpeg_bin(), ffprobe_bin());
    println!("Server: {url}");

    if cli.server_only {
        println!("Running in server-only mode. Press Ctrl+C to stop.");
        loop {
            std::thread::sleep(std::time::Duration::from_secs(3600));
        }
    }

    open_window(&url)?;
    Ok(())
}
