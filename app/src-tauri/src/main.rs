use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;
use tauri::{Manager, PhysicalPosition};

/// Minimal HTTP/1.0 request to agentwatchd over a plain socket (no CORS, no extra crates).
fn daemon(method: &str, path: &str, body: &str) -> Result<String, String> {
    let addr: SocketAddr = "127.0.0.1:7777".parse().unwrap();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(400)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok();
    let req = format!(
        "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf = String::new();
    s.read_to_string(&mut buf).map_err(|e| e.to_string())?;
    buf.split_once("\r\n\r\n")
        .map(|(_, b)| b.to_string())
        .ok_or_else(|| "bad response".to_string())
}

#[tauri::command]
fn get_state() -> Result<String, String> {
    daemon("GET", "/state", "")
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Ask agentwatchd to stop (or, with cancel, un-stop) a session or one of its subagents.
/// The stop takes effect at the agent's next tool call.
#[tauri::command]
fn stop_agent(session_id: String, agent_id: Option<String>, cancel: bool) -> Result<String, String> {
    if !safe_id(&session_id) || agent_id.as_deref().map_or(false, |a| !safe_id(a)) {
        return Err("bad id".into());
    }
    let body = match agent_id {
        Some(a) => format!("{{\"session_id\":\"{session_id}\",\"agent_id\":\"{a}\"}}"),
        None => format!("{{\"session_id\":\"{session_id}\"}}"),
    };
    daemon("POST", if cancel { "/unstop" } else { "/stop" }, &body)
}

/// Open a session's folder in Terminal, or its transcript in the text editor.
/// Only paths inside $HOME that exist and have the right shape are accepted.
#[tauri::command]
fn reveal(kind: String, path: String) -> Result<(), String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let p = Path::new(&path);
    if home.is_empty() || !p.is_absolute() || !path.starts_with(&home) || path.contains("..") || !p.exists() {
        return Err("refused".into());
    }
    let mut cmd = std::process::Command::new("/usr/bin/open");
    match kind.as_str() {
        "terminal" if p.is_dir() => cmd.args(["-a", "Terminal", &path]),
        "transcript" if p.is_file() && path.ends_with(".jsonl") => cmd.args(["-t", &path]),
        _ => return Err("refused".into()),
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn json_str(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// Give a session or subagent a display name (empty name = back to default).
#[tauri::command]
fn rename(session_id: String, agent_id: Option<String>, name: String) -> Result<String, String> {
    if !safe_id(&session_id) || agent_id.as_deref().map_or(false, |a| !safe_id(a)) {
        return Err("bad id".into());
    }
    let name: String = name.trim().chars().take(60).collect();
    let body = match agent_id {
        Some(a) => format!("{{\"session_id\":\"{session_id}\",\"agent_id\":\"{a}\",\"name\":{}}}", json_str(&name)),
        None => format!("{{\"session_id\":\"{session_id}\",\"name\":{}}}", json_str(&name)),
    };
    daemon("POST", "/rename", &body)
}

/// macOS banner via osascript. Text goes in as argv, never spliced into the script.
#[tauri::command]
fn notify(title: String, body: String) -> Result<(), String> {
    let clip = |s: String| s.chars().take(160).collect::<String>();
    std::process::Command::new("/usr/bin/osascript")
        .args([
            "-e", "on run argv",
            "-e", "display notification (item 2 of argv) with title (item 1 of argv) sound name \"Glass\"",
            "-e", "end run",
            &clip(title), &clip(body),
        ])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // Regular app: Dock icon + Cmd-Tab entry.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);

            // Show on every Space (desktop), including full-screen apps; stay out of Cmd-Tab;
            // sit above normal and floating windows.
            #[cfg(target_os = "macos")]
            if let Some(w) = app.get_webview_window("main") {
                use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as B};
                if let Ok(ptr) = w.ns_window() {
                    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
                    ns.setCollectionBehavior(
                        B::CanJoinAllSpaces | B::Stationary | B::FullScreenAuxiliary | B::IgnoresCycle,
                    );
                    ns.setLevel(25); // NSStatusWindowLevel
                }
            }

            // Dock to the top-right corner of the current screen (the page restores a saved spot).
            if let Some(w) = app.get_webview_window("main") {
                if let (Ok(Some(m)), Ok(ws)) = (w.current_monitor(), w.outer_size()) {
                    let scale = m.scale_factor();
                    let x = m.position().x + m.size().width as i32 - ws.width as i32 - (16.0 * scale) as i32;
                    let y = m.position().y + (38.0 * scale) as i32;
                    let _ = w.set_position(PhysicalPosition::new(x, y));
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_state, reveal, stop_agent, notify, rename])
        .build(tauri::generate_context!())
        .expect("error while building AgentWatch")
        .run(|app, event| {
            // Clicking the Dock icon brings the window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
