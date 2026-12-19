use rdown_core::model::{DaemonRuntimeInfo, HealthResponse};
use rdown_core::store::{read_runtime_info, runtime_info_path};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Checks if an existing `rdown` daemon is alive and responds on `/api/health`.
pub async fn check_running_daemon() -> Option<(DaemonRuntimeInfo, HealthResponse)> {
    let info = read_runtime_info(&runtime_info_path())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(500))
        .build()
        .ok()?;
    let url = format!("http://127.0.0.1:{}/api/health", info.port);
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let health = resp.json::<HealthResponse>().await.ok()?;
    if health.ok {
        Some((info, health))
    } else {
        None
    }
}

/// Ensures the background `rdown daemon` is running, starting it detached if needed.
pub async fn ensure_daemon_running(preferred_port: Option<u16>) -> Result<DaemonRuntimeInfo, String> {
    if let Some((info, _)) = check_running_daemon().await {
        return Ok(info);
    }

    let exe = std::env::current_exe()
        .map_err(|e| format!("failed to locate current rdown executable: {e}"))?;

    let mut cmd = Command::new(exe);
    cmd.arg("daemon");
    if let Some(port) = preferred_port {
        cmd.arg("--port").arg(port.to_string());
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Detach into a new session so closing the invoking shell does not kill the daemon.
        unsafe {
            cmd.pre_exec(|| {
                let _ = libc_setsid();
                Ok(())
            });
        }
    }

    cmd.spawn()
        .map_err(|e| format!("failed to spawn rdown daemon: {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(6);
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(120)).await;
        if let Some((info, _)) = check_running_daemon().await {
            return Ok(info);
        }
    }

    Err("timed out waiting for rdown daemon to become healthy".to_string())
}

#[cfg(unix)]
fn libc_setsid() -> i32 {
    extern "C" {
        fn setsid() -> i32;
    }
    unsafe { setsid() }
}

/// Launches the thin native desktop window pointing to `url`.
/// Returns `Ok(true)` if a window launcher was spawned, `Ok(false)` if `window_mode == "none"`.
pub fn open_window(url: &str, window_mode: &str) -> Result<bool, String> {
    let mode = window_mode.trim().to_ascii_lowercase();
    if mode == "none" {
        return Ok(false);
    }

    if mode == "wry" {
        spawn_detached("rdown-window", &[url])?;
        return Ok(true);
    }

    let is_wsl = std::env::var("WSL_DISTRO_NAME")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

    if is_wsl {
        return launch_wsl_windows_app(url, &mode);
    }

    #[cfg(target_os = "macos")]
    {
        return launch_macos_window(url, &mode);
    }

    #[cfg(not(target_os = "macos"))]
    {
        launch_linux_window(url, &mode)
    }
}

fn launch_wsl_windows_app(url: &str, mode: &str) -> Result<bool, String> {
    if mode == "browser" {
        spawn_detached("cmd.exe", &["/C", "start", "", url])?;
        return Ok(true);
    }

    let browser_path = match mode {
        "chrome" => find_wsl_chrome().or_else(find_wsl_edge),
        "edge" => find_wsl_edge().or_else(find_wsl_chrome),
        _ => find_wsl_edge().or_else(find_wsl_chrome),
    };

    if let Some(browser) = browser_path {
        let profile_dir = resolve_windows_local_appdata()
            .map(|base| format!("{base}\\rdown-window"))
            .unwrap_or_else(|| "C:\\Users\\Public\\rdown-window".to_string());

        let is_edge = browser
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains("msedge");

        if is_edge {
            disable_wsl_edge_mini_menu(&profile_dir);
        }

        let app_arg = format!("--app={url}");
        let profile_arg = format!("--user-data-dir={profile_dir}");
        let size_arg = "--window-size=960,1040";
        let mut args: Vec<&str> = vec![&app_arg, &profile_arg, size_arg];
        if is_edge {
            args.push("--disable-features=msEdgeMiniMenu,msEdgeMiniMenuOnSelection");
        }

        spawn_detached(&browser.to_string_lossy(), &args)?;
        return Ok(true);
    }

    // Fallback: open via Windows default browser
    spawn_detached("cmd.exe", &["/C", "start", "", url])?;
    Ok(true)
}

fn find_wsl_edge() -> Option<PathBuf> {
    find_executable_or_paths(
        "msedge.exe",
        &[
            "/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
            "/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe",
        ],
    )
}

fn find_wsl_chrome() -> Option<PathBuf> {
    find_executable_or_paths(
        "chrome.exe",
        &[
            "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
            "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe",
        ],
    )
}

fn resolve_windows_local_appdata() -> Option<String> {
    let out = Command::new("cmd.exe")
        .args(["/C", "echo %LOCALAPPDATA%"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if val.is_empty() || val.contains("%LOCALAPPDATA%") {
        None
    } else {
        Some(val)
    }
}

/// Disables Microsoft Edge's native text-selection Mini Menu inside rdown's isolated
/// `rdown-window` profile so it never collides with rdown's own Read Selection controls
/// or opens `edge://settings/appearance#MiniMenu`.
fn disable_wsl_edge_mini_menu(windows_profile_dir: &str) {
    let Some(wsl_profile_dir) = windows_path_to_wsl(windows_profile_dir) else {
        return;
    };
    let default_dir = wsl_profile_dir.join("Default");
    if std::fs::create_dir_all(&default_dir).is_err() {
        return;
    }
    let prefs_path = default_dir.join("Preferences");
    let mut root: serde_json::Value = std::fs::read_to_string(&prefs_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    if let Some(obj) = root.as_object_mut() {
        let edge = obj
            .entry("edge")
            .or_insert_with(|| serde_json::json!({}));
        if let Some(edge_obj) = edge.as_object_mut() {
            let mini_menu = edge_obj
                .entry("mini_menu")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(mm_obj) = mini_menu.as_object_mut() {
                mm_obj.insert("enabled".to_string(), serde_json::Value::Bool(false));
            }
        }
    }

    if let Ok(serialized) = serde_json::to_string(&root) {
        let _ = std::fs::write(&prefs_path, serialized);
    }
}

fn windows_path_to_wsl(win_path: &str) -> Option<PathBuf> {
    let bytes = win_path.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = win_path[2..].trim_start_matches(['\\', '/']).replace('\\', "/");
        return Some(PathBuf::from(format!("/mnt/{drive}/{rest}")));
    }
    None
}

#[cfg(target_os = "macos")]
fn launch_macos_window(url: &str, mode: &str) -> Result<bool, String> {
    if mode != "browser" {
        let app_arg = format!("--app={url}");
        for candidate in [
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ] {
            if Path::new(candidate).is_file() {
                spawn_detached(candidate, &[&app_arg, "--window-size=960,1040"])?;
                return Ok(true);
            }
        }
    }
    spawn_detached("open", &[url])?;
    Ok(true)
}

#[cfg(not(target_os = "macos"))]
fn launch_linux_window(url: &str, mode: &str) -> Result<bool, String> {
    if mode != "browser" {
        let candidates = match mode {
            "chrome" => vec!["google-chrome", "chromium", "chromium-browser", "brave-browser"],
            "edge" => vec!["microsoft-edge", "microsoft-edge-stable", "google-chrome", "chromium"],
            _ => vec![
                "microsoft-edge",
                "google-chrome",
                "chromium",
                "chromium-browser",
                "brave-browser",
            ],
        };
        let app_arg = format!("--app={url}");
        for bin in candidates {
            if find_in_path(bin).is_some() {
                spawn_detached(bin, &[&app_arg, "--window-size=960,1040"])?;
                return Ok(true);
            }
        }
    }
    spawn_detached("xdg-open", &[url])?;
    Ok(true)
}

fn find_executable_or_paths(bin_name: &str, fallback_paths: &[&str]) -> Option<PathBuf> {
    if let Some(found) = find_in_path(bin_name) {
        return Some(found);
    }
    for candidate in fallback_paths {
        let path = Path::new(candidate);
        if path.is_file() {
            return Some(path.to_path_buf());
        }
    }
    None
}

fn find_in_path(bin_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(bin_name);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn spawn_detached(program: &str, args: &[&str]) -> Result<(), String> {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to launch `{program}`: {e}"))?;
    Ok(())
}
