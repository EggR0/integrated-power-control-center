#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CANONICAL_BROKER_PORT: &str = "37241";
const AI_OPS_ACTIONS: [&str; 7] = ["status", "register", "start", "pause", "resume", "remove", "configure"];

struct BrokerProcess(Mutex<Option<Child>>);
struct PositionFile(PathBuf);

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![manage_ai_ops, restart_broker, check_for_update, install_update])
        .manage(BrokerProcess(Mutex::new(None)))
        .setup(|app| {
            let _ = spawn_broker_process(&app.handle());

            let position_file = position_file(&app.handle());
            let _ = fs::create_dir_all(position_file.parent().unwrap_or_else(|| Path::new(".")));
            app.manage(PositionFile(position_file.clone()));
            if let Some(window) = app.get_webview_window("main") {
                show_and_restore_window(app.handle(), &window);
            }

            let toggle = MenuItem::with_id(app, "toggle", "관제 센터 열기 / 숨기기", true, None::<&str>)?;
            let open_browser = MenuItem::with_id(app, "open_browser", "브라우저로 열기 (127.0.0.1:37241)", true, None::<&str>)?;
            let check_update = MenuItem::with_id(app, "check_update", "업데이트 확인", true, None::<&str>)?;
            let exit = MenuItem::with_id(app, "exit", "종료", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &open_browser, &check_update, &exit])?;
            let tooltip = format!("Integrated Power Control Center v{}", app.package_info().version);
            TrayIconBuilder::with_id("ipcc-tray")
                .menu(&menu)
                .tooltip(tooltip)
                .icon(
                    app.default_window_icon()
                        .cloned()
                        .expect("window icon is required"),
                )
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle_window(app),
                    "open_browser" => open_control_center_in_browser(),
                    "check_update" => {
                        if let Some(window) = app.get_webview_window("main") {
                            show_and_restore_window(app, &window);
                        }
                        let _ = app.emit("ipcc-open-settings-update", "");
                    }
                    "exit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_window(&tray.app_handle());
                    }
                })
                .build(app)?;

            let bg_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(8));
                let _ = tauri::async_runtime::block_on(async move {
                    if let Ok(updater) = bg_handle.updater() {
                        if let Ok(Some(update)) = updater.check().await {
                            if let Some(tray) = bg_handle.tray_by_id("ipcc-tray") {
                                let _ = tray.set_tooltip(Some(format!(
                                    "Integrated Power (새 버전 v{} 사용 가능)",
                                    update.version
                                )));
                            }
                            let _ = bg_handle.emit("ipcc-update-available", update.version);
                        }
                    }
                });
            });
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Moved(position) => {
                if let Some(file) = window.app_handle().try_state::<PositionFile>() {
                    let _ = fs::write(
                        &file.0,
                        format!("{{\"x\":{},\"y\":{}}}", position.x, position.y),
                    );
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Integrated Power control center");
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn open_control_center_in_browser() {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", "http://127.0.0.1:37241"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg("http://127.0.0.1:37241").spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg("http://127.0.0.1:37241").spawn();
    }
}

#[tauri::command]
async fn check_for_update(app: AppHandle) -> Result<String, String> {
    let current = app.package_info().version.to_string();
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await.map_err(|e| e.to_string())? {
        Some(update) => {
            let date = update.date.as_ref().map(|d| d.to_string()).unwrap_or_default();
            let body = update.body.unwrap_or_default();
            Ok(format!(
                "{{\"available\":true,\"currentVersion\":\"{}\",\"version\":\"{}\",\"date\":\"{}\",\"body\":\"{}\"}}",
                json_escape(&current),
                json_escape(&update.version),
                json_escape(&date),
                json_escape(&body)
            ))
        }
        None => Ok(format!(
            "{{\"available\":false,\"currentVersion\":\"{}\"}}",
            json_escape(&current)
        )),
    }
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<String, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    if let Some(update) = updater.check().await.map_err(|e| e.to_string())? {
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?;
        app.restart();
    }
    Ok("{\"updated\":false}".to_string())
}

#[tauri::command]
fn restart_broker(app: AppHandle) -> Result<String, String> {
    if let Ok(mut process) = app.state::<BrokerProcess>().0.lock() {
        if let Some(mut child) = process.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    spawn_broker_process(&app)?;
    Ok("Broker process spawned".to_string())
}

fn spawn_broker_process<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let launcher = broker_launcher(app).ok_or_else(|| "broker-server.js launcher not found".to_string())?;
    let node = std::env::var("INTEGRATED_POWER_NODE")
        .ok()
        .or_else(|| bundled_node(app))
        .unwrap_or_else(|| "node".to_string());
    let mut command = Command::new(node);
    command.arg(&launcher);
    command.env("INTEGRATED_POWER_BROKER_PORT", CANONICAL_BROKER_PORT);
    if let Some(module) = launcher
        .parent()
        .map(|parent| parent.join("broker-out").join("broker"))
    {
        if module.exists() {
            command.env("INTEGRATED_POWER_BROKER_MODULE", &module);
            let asset_root = module.join("resources");
            if asset_root.is_dir() {
                command.env("INTEGRATED_POWER_BROKER_ASSET_ROOT", &asset_root);
                let local_scripts = asset_root
                    .join("assets")
                    .join("ip-orchestrator-plugin")
                    .join("skills")
                    .join("ip-orchestrator")
                    .join("scripts");
                if local_scripts.is_dir() {
                    command.env("INTEGRATED_POWER_LOCAL_SCRIPTS", local_scripts);
                }
            }
        }
    }

    let log_dir = state_root(app);
    let _ = fs::create_dir_all(&log_dir);
    command.env("INTEGRATED_POWER_STATE_ROOT", &log_dir);
    let log_path = log_dir.join("broker.log");
    if let Ok(out_file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
    {
        if let Ok(err_file) = out_file.try_clone() {
            command.stdout(std::process::Stdio::from(out_file));
            command.stderr(std::process::Stdio::from(err_file));
        } else {
            command.stdout(std::process::Stdio::from(out_file));
        }
    }

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let child = command.spawn().map_err(|e| format!("Failed to spawn broker: {e}"))?;
    if let Ok(mut process) = app.state::<BrokerProcess>().0.lock() {
        *process = Some(child);
    }
    Ok(())
}

#[tauri::command]
fn manage_ai_ops(app: AppHandle, action: String, endpoint: Option<String>, obsidian_models: Option<String>, obsidian_knowledge: Option<String>, result_idle_seconds: Option<u32>) -> Result<String, String> {
    if !AI_OPS_ACTIONS.contains(&action.as_str()) {
        return Err("Unsupported AI Ops action.".to_string());
    }
    #[cfg(not(windows))]
    return Err("AI Ops task management is available on Windows only.".to_string());
    #[cfg(windows)]
    {
        let resource = app.path().resource_dir().map_err(|e| e.to_string())?;
        let script = resource.join("resources").join("broker-out").join("broker").join("resources").join("assets").join("ai-ops").join("manage.ps1");
        if !script.is_file() { return Err("Packaged AI Ops manager is unavailable.".to_string()); }
        let mut command = Command::new("powershell.exe");
        if action == "register" {
            // Registration is the only action that may trigger UAC. This fixed
            // elevated call is reachable only from the explicit UI button.
            command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-Command"]);
            command.arg("$callerSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $argLine='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"'+$env:AI_OPS_MANAGER_SCRIPT+'\" -Action register -InstallUserSid '+$callerSid; $p=Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $argLine; @{ok=($p.ExitCode -eq 0);taskState='registered';message='Registered for the next user logon.'} | ConvertTo-Json -Compress; exit $p.ExitCode");
            command.env("AI_OPS_MANAGER_SCRIPT", &script);
        } else {
            command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File"]);
            command.arg(&script).args(["-Action", action.as_str()]);
            if action == "configure" {
                command.args(["-Endpoint", endpoint.as_deref().unwrap_or("")]);
                if let Some(value) = obsidian_models.as_deref() { command.args(["-ObsidianModels", value]); }
                if let Some(value) = obsidian_knowledge.as_deref() { command.args(["-ObsidianKnowledge", value]); }
                if let Some(value) = result_idle_seconds { command.args(["-ResultIdleSeconds", &value.to_string()]); }
            }
        }
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        let output = command.output().map_err(|e| format!("Unable to run AI Ops manager: {e}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).chars().take(500).collect());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
}

fn show_and_restore_window<R: tauri::Runtime>(_app: &AppHandle<R>, window: &WebviewWindow<R>) {
    let _ = window.center();
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

fn toggle_window<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_and_restore_window(app, &window);
        }
    }
}

fn restore_or_place<R: tauri::Runtime>(window: &WebviewWindow<R>, file: &Path) {
    if let Ok(text) = fs::read_to_string(file) {
        if let (Some(x), Some(y)) = (json_number(&text, "x"), json_number(&text, "y")) {
            if window
                .available_monitors()
                .map(|monitors| {
                    monitors.iter().any(|monitor| {
                        point_inside_monitor(x, y, *monitor.position(), *monitor.size())
                    })
                })
                .unwrap_or(false)
            {
                let _ = window.set_position(PhysicalPosition::new(x, y));
                return;
            }
        }
    }
    if let (Ok(Some(monitor)), Ok(size)) = (window.current_monitor(), window.outer_size()) {
        let work = monitor.position();
        let area = monitor.size();
        let x = work.x + area.width as i32 - size.width as i32 - 16;
        let y = work.y + area.height as i32 - size.height as i32 - 16;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

fn point_inside_monitor(
    x: i32,
    y: i32,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> bool {
    x >= position.x
        && y >= position.y
        && x < position.x + size.width as i32
        && y < position.y + size.height as i32
}

fn json_number(text: &str, key: &str) -> Option<i32> {
    let marker = format!("\"{}\":", key);
    let value = text.split(&marker).nth(1)?.split([',', '}']).next()?.trim();
    value.parse().ok()
}

fn state_root<R: tauri::Runtime>(app: &AppHandle<R>) -> PathBuf {
    if let Ok(root) = std::env::var("INTEGRATED_POWER_STATE_ROOT") {
        return PathBuf::from(root);
    }
    #[cfg(windows)]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local_app_data).join("IntegratedPower").join("state");
    }
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("IntegratedPower")
        .join("state")
}

fn position_file<R: tauri::Runtime>(app: &AppHandle<R>) -> PathBuf {
    state_root(app).join("control-center-window.json")
}

fn broker_launcher<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    if let Ok(value) = std::env::var("INTEGRATED_POWER_BROKER_LAUNCHER") {
        let path = PathBuf::from(value);
        if path.exists() {
            return Some(path);
        }
    }
    let mut candidates = Vec::new();
    if let Ok(resource) = app.path().resource_dir() {
        candidates.push(resource.join("resources").join("broker-server.js"));
        candidates.push(resource.join("broker-server.js"));
    }
    if let Ok(current) = std::env::current_dir() {
        candidates.push(current.join("broker-server.js"));
        candidates.push(current.join("..\\broker-server.js"));
    }
    candidates.into_iter().find(|path| path.exists())
}

fn bundled_node<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.path()
        .resource_dir()
        .ok()
        .map(|resource| resource.join("resources").join("node-runtime.exe"))
        .filter(|path| path.exists())
        .map(|path| path.to_string_lossy().to_string())
}
