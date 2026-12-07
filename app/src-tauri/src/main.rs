use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, PhysicalPosition, Wry};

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
/// `quiet`: a theme sound already played, so skip the system "Glass" sound.
#[tauri::command]
fn notify(title: String, body: String, quiet: Option<bool>) -> Result<(), String> {
    let clip = |s: String| s.chars().take(160).collect::<String>();
    let script = if quiet.unwrap_or(false) {
        "display notification (item 2 of argv) with title (item 1 of argv)"
    } else {
        "display notification (item 2 of argv) with title (item 1 of argv) sound name \"Glass\""
    };
    std::process::Command::new("/usr/bin/osascript")
        .args([
            "-e", "on run argv",
            "-e", script,
            "-e", "end run",
            &clip(title), &clip(body),
        ])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- themes

static TRAY_THEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

fn theme_dir(name: &str) -> Option<std::path::PathBuf> {
    if !safe_id(name) { return None; }
    let home = std::env::var("HOME").ok().filter(|h| !h.is_empty())?;
    Some(Path::new(&home).join(".claude/agentwatch/themes").join(name))
}

/// The user's local overrides for a theme (theme.json), if any. Capped at 64 KB.
#[tauri::command]
fn load_theme(name: String) -> Option<String> {
    let p = theme_dir(&name)?.join("theme.json");
    let meta = std::fs::metadata(&p).ok()?;
    if meta.len() > 64 * 1024 { return None; }
    std::fs::read_to_string(p).ok()
}

/// Play themes/<theme>/sounds/<event>.<ext> with afplay. Returns whether a file was found.
#[tauri::command]
fn play_sound(theme: String, event: String) -> bool {
    if !safe_id(&event) { return false; }
    let Some(dir) = theme_dir(&theme) else { return false };
    for ext in ["mp3", "m4a", "wav", "aiff", "aif", "caf"] {
        let f = dir.join("sounds").join(format!("{event}.{ext}"));
        if f.is_file() {
            return std::process::Command::new("/usr/bin/afplay").arg(&f).spawn().is_ok();
        }
    }
    false
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// A character image for a theme slot: themes/<theme>/images/<slot>.<png|gif|jpg|webp>,
/// returned as a data: URL (max 3 MB). Your own files; never part of the repo.
#[tauri::command]
fn load_image(theme: String, slot: String) -> Option<String> {
    if !safe_id(&slot) { return None; }
    let dir = theme_dir(&theme)?.join("images");
    for (ext, mime) in [("gif", "image/gif"), ("png", "image/png"), ("webp", "image/webp"), ("jpg", "image/jpeg"), ("jpeg", "image/jpeg")] {
        let f = dir.join(format!("{slot}.{ext}"));
        if let Ok(meta) = std::fs::metadata(&f) {
            if !meta.is_file() || meta.len() > 3 * 1024 * 1024 { return None; }
            let bytes = std::fs::read(&f).ok()?;
            return Some(format!("data:{mime};base64,{}", base64(&bytes)));
        }
    }
    None
}

fn data_url(f: &std::path::Path) -> Option<String> {
    let ext = f.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() { "gif" => "image/gif", "png" => "image/png", "webp" => "image/webp", "jpg" | "jpeg" => "image/jpeg", _ => return None };
    let meta = std::fs::metadata(f).ok()?;
    if !meta.is_file() || meta.len() > 3 * 1024 * 1024 { return None; }
    Some(format!("data:{mime};base64,{}", base64(&std::fs::read(f).ok()?)))
}

/// The arena playlist from themes/<theme>/images/arena/ (sorted, max 16 entries):
/// an image file is a whole fight scene; a folder with left.* and right.* is a duel
/// (two fighters placed face to face). Your own files only.
#[tauri::command]
fn arena_scenes(theme: String) -> Vec<serde_json::Value> {
    let Some(dir) = theme_dir(&theme).map(|d| d.join("images").join("arena")) else { return vec![] };
    let Ok(rd) = std::fs::read_dir(&dir) else { return vec![] };
    let mut paths: Vec<std::path::PathBuf> = rd.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();
    let pick = |d: &std::path::Path, stem: &str| -> Option<String> {
        ["gif", "png", "webp", "jpg", "jpeg"].iter().find_map(|e| data_url(&d.join(format!("{stem}.{e}"))))
    };
    let mut out = vec![];
    for p in paths {
        if p.is_dir() {
            if let (Some(l), Some(r)) = (pick(&p, "left"), pick(&p, "right")) {
                // optional duel.json: {"zoomLeft": 1.6, "zoomRight": 0.9} to match sprite scales
                let cfg: serde_json::Value = std::fs::read_to_string(p.join("duel.json")).ok()
                    .and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(serde_json::json!({}));
                let z = |k: &str| cfg[k].as_f64().filter(|v| *v > 0.2 && *v < 4.0);
                out.push(serde_json::json!({ "kind": "duel", "left": l, "right": r,
                    "zoomLeft": z("zoomLeft"), "zoomRight": z("zoomRight") }));
            }
        } else if let Some(u) = data_url(&p) {
            out.push(serde_json::json!({ "kind": "scene", "url": u }));
        }
        if out.len() >= 16 { break; }
    }
    out
}

#[tauri::command]
fn set_tray_theme(name: String) {
    if safe_id(&name) {
        if let Ok(mut t) = TRAY_THEME.lock() { *t = name; }
    }
}

// ---------------------------------------------------------------- arena

fn arena_flag() -> Option<std::path::PathBuf> {
    let home = std::env::var("HOME").ok().filter(|h| !h.is_empty())?;
    Some(Path::new(&home).join(".claude/agentwatch/arena_on"))
}

fn arena_enabled() -> bool { arena_flag().map(|p| p.exists()).unwrap_or(false) }

/// The battle strip: a transparent, click-through window along the bottom edge of the
/// screen (above the Dock), on every Space, above other windows.
fn ensure_arena(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(w) = app.get_webview_window("arena") { return Some(w); }
    let main = app.get_webview_window("main")?;
    let mon = main.current_monitor().ok().flatten().or_else(|| main.primary_monitor().ok().flatten())?;
    let wa = mon.work_area();
    let scale = mon.scale_factor();
    let h = (250.0 * scale) as u32;
    let w = tauri::WebviewWindowBuilder::new(app, "arena", tauri::WebviewUrl::App("arena.html".into()))
        .title("AgentWatch Arena")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .ok()?;
    let _ = w.set_size(tauri::PhysicalSize::new(wa.size.width, h));
    let _ = w.set_position(PhysicalPosition::new(wa.position.x, wa.position.y + wa.size.height as i32 - h as i32));
    let _ = w.set_ignore_cursor_events(true);
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = w.ns_window() {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as B};
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        ns.setCollectionBehavior(B::CanJoinAllSpaces | B::Stationary | B::FullScreenAuxiliary | B::IgnoresCycle);
        ns.setLevel(25);
        ns.setHasShadow(false);
    }
    Some(w)
}

fn set_arena(app: &AppHandle, on: bool) {
    if let Some(p) = arena_flag() {
        if on { let _ = std::fs::write(&p, b"1"); } else { let _ = std::fs::remove_file(&p); }
    }
    if on {
        if let Some(w) = ensure_arena(app) { let _ = w.show(); }
    } else if let Some(w) = app.get_webview_window("arena") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn toggle_arena(app: AppHandle) -> bool {
    let on = !arena_enabled();
    set_arena(&app, on);
    on
}

fn naruto() -> bool {
    TRAY_THEME.lock().map(|t| t.as_str() == "naruto").unwrap_or(false)
}

// ---------------------------------------------------------------- menu bar

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_window(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(w) if w.is_visible().unwrap_or(false) => { let _ = w.hide(); }
        Some(_) => show_window(app),
        None => {}
    }
}

fn clip(s: &str, n: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= n { s.to_string() } else { format!("{}…", s.chars().take(n - 1).collect::<String>()) }
}

fn fmt_left(secs: i64) -> String {
    if secs <= 0 { return "now".into(); }
    let (d, h, m) = (secs / 86400, secs % 86400 / 3600, secs % 3600 / 60);
    if d > 0 { format!("{d}d {h}h") } else if h > 0 { format!("{h}h {m}m") } else { format!("{m}m") }
}

/// One line per agent for the menu: glyph, name, what it's doing.
fn agent_line(x: &serde_json::Value, name: &str, indent: &str) -> String {
    let st = x["status"].as_str().unwrap_or("");
    let bad = x["health"]["level"].as_str() == Some("bad");
    let glyph = match st {
        "waiting" => "◐",
        "running" if bad => "⚠",
        "running" => "●",
        "stopping" => "■",
        "error" => "✗",
        "done" => "✓",
        _ => "○",
    };
    let doing = match st {
        "waiting" => format!("{}: {}", if naruto() { "awaiting orders" } else { "needs you" }, x["waiting"].as_str().unwrap_or("")),
        "running" | "stopping" => {
            let base = format!("{} {}", x["verb"].as_str().unwrap_or(""), x["target"].as_str().unwrap_or(""));
            match x["health"]["label"].as_str() { Some(l) if !l.is_empty() => format!("{l} · {base}"), _ => base }
        }
        "" => String::new(),
        other => other.to_string(),
    };
    format!("{indent}{glyph}  {}  —  {}", clip(name, 28), clip(&doing, 48))
}

struct Snap { title: String, lines: Vec<String>, limits: Vec<String> }

fn snapshot() -> Snap {
    let v: serde_json::Value = match daemon("GET", "/state", "").ok().and_then(|b| serde_json::from_str(&b).ok()) {
        Some(v) => v,
        None => return Snap { title: "–".into(), lines: vec!["Daemon not running".into()], limits: vec![] },
    };
    let n = |k: &str| v[k].as_u64().unwrap_or(0);
    // Naruto mode: 📜 orders waiting · 🌀 caught in genjutsu · 🍥 on missions
    let (gw, gb, gr) = if naruto() { ("📜", "🌀", "🍥") } else { ("◐", "⚠", "●") };
    let mut t = vec![];
    if n("waiting") > 0 { t.push(format!("{gw}{}", n("waiting"))); }
    if n("unhealthy") > 0 { t.push(format!("{gb}{}", n("unhealthy"))); }
    if n("running") > 0 { t.push(format!("{gr}{}", n("running"))); }

    let mut lines = vec![];
    for s in v["sessions"].as_array().into_iter().flatten() {
        let name = s["alias"].as_str().filter(|a| !a.is_empty()).or(s["project"].as_str()).unwrap_or("session");
        lines.push(agent_line(s, name, ""));
        for a in s["agents"].as_array().into_iter().flatten() {
            if matches!(a["status"].as_str(), Some("running" | "waiting" | "stopping")) {
                let an = a["alias"].as_str().filter(|x| !x.is_empty()).or(a["type"].as_str()).unwrap_or("agent");
                lines.push(agent_line(a, an, "      "));
            }
        }
    }
    if lines.is_empty() { lines.push(if naruto() { "No ninja on duty" } else { "No Claude Code sessions" }.into()); }

    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut limits = vec![];
    let nm = naruto();
    let names = if nm { [("five_hour", "Chakra (5 h)"), ("seven_day", "Chakra reserve (week)")] }
                else { [("five_hour", "5-hour limit"), ("seven_day", "Weekly limit")] };
    for (key, label) in names {
        let l = &v["limits"][key];
        if let Some(p) = l["pct"].as_f64() {
            let verb = if nm { "restores" } else { "resets" };
            let reset = l["resets_at"].as_i64().map(|r| format!(" · {verb} in {}", fmt_left(r - now))).unwrap_or_default();
            limits.push(format!("{label}: {p:.0}%{reset}"));
        }
    }
    Snap { title: t.join(" "), lines, limits }
}

fn build_menu(app: &AppHandle, snap: &Snap, visible: bool) -> tauri::Result<Menu<Wry>> {
    let mut items: Vec<Box<dyn IsMenuItem<Wry>>> = vec![];
    items.push(Box::new(MenuItem::with_id(app, "toggle", if visible { "Hide Window" } else { "Show Window" }, true, None::<&str>)?));
    items.push(Box::new(MenuItem::with_id(app, "arena", if arena_enabled() { "Hide Arena" } else { "Show Arena (battle strip)" }, true, None::<&str>)?));
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    for (i, l) in snap.lines.iter().take(20).enumerate() {
        items.push(Box::new(MenuItem::with_id(app, format!("agent-{i}"), l, true, None::<&str>)?));
    }
    if !snap.limits.is_empty() {
        items.push(Box::new(PredefinedMenuItem::separator(app)?));
        for (i, l) in snap.limits.iter().enumerate() {
            items.push(Box::new(MenuItem::with_id(app, format!("limit-{i}"), l, false, None::<&str>)?));
        }
    }
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    items.push(Box::new(PredefinedMenuItem::quit(app, Some("Quit AgentWatch"))?));
    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs)
}

/// Menu-bar item: eye glyph + counts (◐ needs you, ⚠ stuck, ● running); menu lists every agent.
fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let snap = snapshot();
    let tray = TrayIconBuilder::with_id("agentwatch")
        .icon_templated(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .title(&snap.title)
        .tooltip("AgentWatch")
        .menu(&build_menu(app, &snap, true)?)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, ev| {
            let id = ev.id().as_ref();
            if id == "toggle" { toggle_window(app) }
            else if id == "arena" { set_arena(app, !arena_enabled()) }
            else if id.starts_with("agent-") { show_window(app) }
        })
        .build(app)?;

    let handle = app.clone();
    std::thread::spawn(move || {
        let mut last = String::new();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let snap = snapshot();
            let visible = handle.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
            let sig = format!("{}|{}|{}|{visible}|{}|{}", snap.title, snap.lines.join("\n"), snap.limits.join("\n"), naruto(), arena_enabled());
            if sig == last { continue; }
            last = sig;
            let (h, tray) = (handle.clone(), tray.clone());
            let _ = handle.run_on_main_thread(move || {
                let _ = tray.set_title(Some(&snap.title));
                if let Ok(m) = build_menu(&h, &snap, visible) { let _ = tray.set_menu(Some(m)); }
            });
        }
    });
    Ok(())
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
            setup_tray(app.handle())?;
            if arena_enabled() { set_arena(app.handle(), true); }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_state, reveal, stop_agent, notify, rename, load_theme, play_sound, set_tray_theme, load_image, toggle_arena, arena_scenes])
        .build(tauri::generate_context!())
        .expect("error while building AgentWatch")
        .run(|app, event| {
            // Clicking the Dock icon brings the window back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_window(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
