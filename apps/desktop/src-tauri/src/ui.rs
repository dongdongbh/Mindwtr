use crate::*;
use std::sync::atomic::AtomicU64;

#[cfg(target_os = "windows")]
use windows_sys::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow},
};

const QUIT_WATCHDOG_SECONDS: u64 = 5;
const QUICK_ADD_WINDOW_WIDTH: f64 = 620.0;
const QUICK_ADD_WINDOW_HEIGHT: f64 = 353.0;
const GNOME_INTERFACE_SCHEMA: &str = "org.gnome.desktop.interface";
const GNOME_COLOR_SCHEME_KEY: &str = "color-scheme";
const GNOME_GTK_THEME_KEY: &str = "gtk-theme";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum QuickAddFocusPolicy {
    RestoreWindowsForegroundWindow,
    None,
}

fn quick_add_focus_policy_for_os(os: &str) -> QuickAddFocusPolicy {
    match os {
        "windows" => QuickAddFocusPolicy::RestoreWindowsForegroundWindow,
        _ => QuickAddFocusPolicy::None,
    }
}

fn current_quick_add_focus_policy() -> QuickAddFocusPolicy {
    quick_add_focus_policy_for_os(std::env::consts::OS)
}

#[cfg(target_os = "windows")]
fn webview_window_hwnd(window: &tauri::WebviewWindow) -> Option<isize> {
    window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
}

#[cfg(target_os = "windows")]
fn capture_windows_previous_foreground_hwnd(window: &tauri::WebviewWindow) -> Option<isize> {
    let foreground = unsafe { GetForegroundWindow() } as isize;
    if foreground == 0 || Some(foreground) == webview_window_hwnd(window) {
        return None;
    }
    Some(foreground)
}

#[cfg(not(target_os = "windows"))]
fn capture_windows_previous_foreground_hwnd(_window: &tauri::WebviewWindow) -> Option<isize> {
    None
}

fn capture_quick_add_focus_snapshot(window: &tauri::WebviewWindow) -> QuickAddFocusSnapshot {
    match current_quick_add_focus_policy() {
        QuickAddFocusPolicy::RestoreWindowsForegroundWindow => QuickAddFocusSnapshot {
            windows_hwnd: capture_windows_previous_foreground_hwnd(window),
        },
        QuickAddFocusPolicy::None => QuickAddFocusSnapshot::default(),
    }
}

fn should_capture_quick_add_focus(is_visible: bool, is_focused: bool) -> bool {
    !(is_visible && is_focused)
}

fn remember_quick_add_focus(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    let is_visible = window.is_visible().unwrap_or(false);
    let is_focused = window.is_focused().unwrap_or(false);
    if !should_capture_quick_add_focus(is_visible, is_focused) {
        return;
    }
    let snapshot = capture_quick_add_focus_snapshot(window);
    let state = app.state::<QuickAddFocusState>();
    if let Ok(mut guard) = state.0.lock() {
        *guard = snapshot;
    };
}

fn take_quick_add_focus_snapshot(app: &tauri::AppHandle) -> QuickAddFocusSnapshot {
    let state = app.state::<QuickAddFocusState>();
    let Ok(mut guard) = state.0.lock() else {
        return QuickAddFocusSnapshot::default();
    };
    let snapshot = *guard;
    *guard = QuickAddFocusSnapshot::default();
    snapshot
}

#[cfg(target_os = "windows")]
fn restore_windows_foreground_window(hwnd: isize) {
    if hwnd != 0 {
        unsafe {
            let _ = SetForegroundWindow(hwnd as HWND);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn restore_windows_foreground_window(_hwnd: isize) {}

fn restore_quick_add_focus(snapshot: QuickAddFocusSnapshot) {
    match current_quick_add_focus_policy() {
        QuickAddFocusPolicy::RestoreWindowsForegroundWindow => {
            if let Some(hwnd) = snapshot.windows_hwnd {
                restore_windows_foreground_window(hwnd);
            }
        }
        QuickAddFocusPolicy::None => {}
    }
}

fn normalize_gsettings_output(value: &str) -> String {
    value
        .trim()
        .trim_matches('\'')
        .trim_matches('"')
        .trim()
        .to_ascii_lowercase()
}

fn parse_gnome_color_scheme(value: &str) -> Option<&'static str> {
    match normalize_gsettings_output(value).as_str() {
        "prefer-dark" => Some("dark"),
        "default" | "prefer-light" => Some("light"),
        _ => None,
    }
}

fn parse_gnome_gtk_theme(value: &str) -> Option<&'static str> {
    let normalized = normalize_gsettings_output(value);
    if normalized.contains("dark") {
        Some("dark")
    } else if normalized.is_empty() {
        None
    } else {
        Some("light")
    }
}

fn resolve_gnome_system_theme_preference(
    color_scheme: Option<&str>,
    gtk_theme: Option<&str>,
) -> Option<&'static str> {
    color_scheme
        .and_then(parse_gnome_color_scheme)
        .or_else(|| gtk_theme.and_then(parse_gnome_gtk_theme))
}

#[cfg(target_os = "linux")]
fn read_gsettings_value(schema: &str, key: &str) -> Option<String> {
    let output = Command::new("gsettings")
        .args(["get", schema, key])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(not(target_os = "linux"))]
fn read_gsettings_value(_schema: &str, _key: &str) -> Option<String> {
    None
}

fn is_kde_desktop_value(value: &str) -> bool {
    value
        .to_ascii_lowercase()
        .split(':')
        .any(|part| part == "kde" || part == "plasma")
}

fn is_kde_desktop() -> bool {
    ["XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP"]
        .iter()
        .any(|var| std::env::var(var).is_ok_and(|value| is_kde_desktop_value(&value)))
}

fn parse_portal_color_scheme(output: &str) -> Option<&'static str> {
    let rest = output.split("uint32").nth(1)?;
    let digits: String = rest
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    match digits.parse::<u32>().ok()? {
        1 => Some("dark"),
        2 => Some("light"),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn read_portal_color_scheme() -> Option<&'static str> {
    for method in ["ReadOne", "Read"] {
        let output = Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.freedesktop.portal.Desktop",
                "--object-path",
                "/org/freedesktop/portal/desktop",
                "--method",
                &format!("org.freedesktop.portal.Settings.{method}"),
                "org.freedesktop.appearance",
                "color-scheme",
            ])
            .output();
        let Ok(output) = output else { return None };
        if !output.status.success() {
            continue;
        }
        if let Some(preference) = std::str::from_utf8(&output.stdout)
            .ok()
            .and_then(parse_portal_color_scheme)
        {
            return Some(preference);
        }
    }
    None
}

#[cfg(not(target_os = "linux"))]
fn read_portal_color_scheme() -> Option<&'static str> {
    None
}

fn parse_kde_color_scheme(contents: &str) -> Option<String> {
    let mut in_general = false;
    for line in contents.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_general = line == "[General]";
            continue;
        }
        if !in_general {
            continue;
        }
        if let Some(value) = line.strip_prefix("ColorScheme=") {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn kde_dark_hint_from_scheme(scheme: Option<&str>) -> Option<&'static str> {
    scheme
        .filter(|value| value.to_ascii_lowercase().contains("dark"))
        .map(|_| "dark")
}

#[cfg(target_os = "linux")]
fn read_kde_color_scheme_preference() -> Option<&'static str> {
    let config_dir = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|value| !value.is_empty())
                .map(|home| std::path::PathBuf::from(home).join(".config"))
        })?;
    let contents = std::fs::read_to_string(config_dir.join("kdeglobals")).ok()?;
    kde_dark_hint_from_scheme(parse_kde_color_scheme(&contents).as_deref())
}

#[cfg(not(target_os = "linux"))]
fn read_kde_color_scheme_preference() -> Option<&'static str> {
    None
}

#[tauri::command(async)]
pub(crate) fn get_windows_regional_date() -> Option<(String, String)> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Globalization::{GetLocaleInfoEx, LOCALE_SNAME, LOCALE_SSHORTDATE};
        let read = |field| {
            let mut buffer = [0u16; 128];
            let length = unsafe {
                GetLocaleInfoEx(
                    std::ptr::null(),
                    field,
                    buffer.as_mut_ptr(),
                    buffer.len() as i32,
                )
            };
            (length > 1).then(|| String::from_utf16_lossy(&buffer[..length as usize - 1]))
        };
        Some((read(LOCALE_SNAME)?, read(LOCALE_SSHORTDATE)?))
    }
    #[cfg(not(windows))]
    None
}

#[tauri::command(async)]
pub(crate) fn get_system_theme_preference() -> Option<String> {
    if let Some(preference) = read_portal_color_scheme() {
        return Some(preference.to_string());
    }
    if is_kde_desktop() {
        return read_kde_color_scheme_preference().map(str::to_string);
    }
    let color_scheme = read_gsettings_value(GNOME_INTERFACE_SCHEMA, GNOME_COLOR_SCHEME_KEY);
    let gtk_theme = read_gsettings_value(GNOME_INTERFACE_SCHEMA, GNOME_GTK_THEME_KEY);
    resolve_gnome_system_theme_preference(color_scheme.as_deref(), gtk_theme.as_deref())
        .map(str::to_string)
}

#[cfg(target_os = "windows")]
fn read_system_accent_hex() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\DWM",
            "/v",
            "AccentColor",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let raw = stdout
        .split_whitespace()
        .find(|token| token.starts_with("0x") || token.starts_with("0X"))?;
    let abgr = u32::from_str_radix(&raw[2..], 16).ok()?;
    let r = (abgr & 0xff) as u8;
    let g = ((abgr >> 8) & 0xff) as u8;
    let b = ((abgr >> 16) & 0xff) as u8;
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

#[cfg(target_os = "macos")]
fn read_system_accent_hex() -> Option<String> {
    let output = Command::new("defaults")
        .args(["read", "-g", "AppleAccentColor"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let hex = match value.as_str() {
        "-1" => "#8e8e93",
        "0" => "#ff3b30",
        "1" => "#ff9500",
        "2" => "#ffcc00",
        "3" => "#34c759",
        "4" => "#007aff",
        "5" => "#af52de",
        "6" => "#ff2d55",
        _ => return None,
    };
    Some(hex.to_string())
}

#[cfg(target_os = "linux")]
fn read_system_accent_hex() -> Option<String> {
    let raw = read_gsettings_value(GNOME_INTERFACE_SCHEMA, "accent-color")?;
    let hex = match normalize_gsettings_output(&raw).as_str() {
        "blue" => "#3584e4",
        "teal" => "#2190a4",
        "green" => "#3a944a",
        "yellow" => "#c88800",
        "orange" => "#ed5b00",
        "red" => "#e62d42",
        "pink" => "#d56199",
        "purple" => "#9141ac",
        "slate" => "#6f8396",
        _ => return None,
    };
    Some(hex.to_string())
}

#[tauri::command(async)]
pub(crate) fn get_system_accent_color() -> Option<String> {
    read_system_accent_hex()
}

#[cfg(target_os = "linux")]
pub(crate) fn start_portal_theme_watcher(app: tauri::AppHandle) {
    let result = std::thread::Builder::new()
        .name("portal-theme-watcher".into())
        .spawn(move || {
            let portal_result = (|| -> zbus::Result<()> {
                let connection = zbus::blocking::Connection::session()?;
                let proxy = zbus::blocking::Proxy::new(
                    &connection,
                    "org.freedesktop.portal.Desktop",
                    "/org/freedesktop/portal/desktop",
                    "org.freedesktop.portal.Settings",
                )?;
                let signals = proxy.receive_signal_with_args(
                    "SettingChanged",
                    &[(0, "org.freedesktop.appearance"), (1, "color-scheme")],
                )?;
                for _ in signals {
                    if let Some(theme) = get_system_theme_preference() {
                        log::info!(
                            "Linux portal theme change resolved theme={theme}"
                        );
                        let _ = app.emit("system-theme-portal-changed", theme);
                    }
                }
                Ok(())
            })();
            if let Err(error) = portal_result {
                log::warn!("Linux portal theme watcher stopped: {error}");
            }

            if is_kde_desktop() {
                let mut last = read_kde_color_scheme_preference();
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    let next = read_kde_color_scheme_preference();
                    if next != last {
                        last = next;
                        if let Some(theme) = get_system_theme_preference() {
                            let _ = app.emit("system-theme-portal-changed", theme);
                        }
                    }
                }
            }
        });
    if let Err(error) = result {
        log::warn!("Linux portal theme watcher could not start: {error}");
    }
}

#[tauri::command]
pub(crate) fn consume_quick_add_pending(
    state: tauri::State<'_, QuickAddPending>,
    target: Option<String>,
) -> bool {
    let requested_target = target.as_deref();
    let Ok(mut pending_target) = state.0.lock() else {
        return false;
    };
    let Some(current_target) = pending_target.as_deref() else {
        return false;
    };
    if requested_target.is_some_and(|target| target != current_target) {
        return false;
    }
    *pending_target = None;
    true
}

#[tauri::command]
pub(crate) fn acknowledge_close_request(
    app: tauri::AppHandle,
    state: tauri::State<'_, CloseRequestHandled>,
) {
    crate::logging::append_native_log_line(
        &app,
        "Close trace: acknowledge_close_request command invoked",
    );
    state.0.store(true, Ordering::SeqCst);
}

const QUIT_ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub(crate) struct QuitRequests {
    latest: AtomicU64,
    answered: AtomicU64,
}

impl QuitRequests {
    fn begin(&self) -> u64 {
        self.latest.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn answer(&self, id: u64) {
        self.answered.fetch_max(id, Ordering::SeqCst);
    }

    fn is_answered(&self, id: u64) -> bool {
        self.answered.load(Ordering::SeqCst) >= id
    }
}

pub(crate) fn request_quit<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let id = app.state::<QuitRequests>().begin();
    if let Err(error) = app.emit_to("main", "quit-requested", id) {
        log::warn!("Could not ask the page before quitting: {error}");
        app.exit(0);
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_ANSWER_TIMEOUT);
        if handle.state::<QuitRequests>().is_answered(id) {
            return;
        }
        log::info!(
            "Quit request not answered by the page, exiting \
             extra.releaseCheck=v1.4.1/desktop-quit-asks-page"
        );
        handle.exit(0);
    });
}

#[tauri::command]
pub(crate) fn acknowledge_quit_request(state: tauri::State<'_, QuitRequests>, id: u64) {
    state.answer(id);
}

#[tauri::command]
pub(crate) fn show_main_window(app: tauri::AppHandle) {
    show_main(&app);
}

fn is_function_key_code(code: tauri_plugin_global_shortcut::Code) -> bool {
    use tauri_plugin_global_shortcut::Code;
    matches!(
        code,
        Code::F1
            | Code::F2
            | Code::F3
            | Code::F4
            | Code::F5
            | Code::F6
            | Code::F7
            | Code::F8
            | Code::F9
            | Code::F10
            | Code::F11
            | Code::F12
            | Code::F13
            | Code::F14
            | Code::F15
            | Code::F16
            | Code::F17
            | Code::F18
            | Code::F19
            | Code::F20
            | Code::F21
            | Code::F22
            | Code::F23
            | Code::F24
    )
}

fn normalize_global_quick_add_shortcut(shortcut: Option<&str>) -> Result<Option<String>, String> {
    let trimmed = shortcut.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return Ok(Some(default_global_quick_add_shortcut().to_string()));
    }

    if trimmed.eq_ignore_ascii_case(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return Ok(None);
    }

    if is_preset_global_quick_add_shortcut(trimmed) {
        return Ok(Some(trimmed.to_string()));
    }

    let parsed = trimmed
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .map_err(|_| "Unsupported quick add shortcut".to_string())?;
    let has_primary_modifier = parsed.mods.intersects(
        tauri_plugin_global_shortcut::Modifiers::CONTROL
            | tauri_plugin_global_shortcut::Modifiers::ALT
            | tauri_plugin_global_shortcut::Modifiers::SUPER
            | tauri_plugin_global_shortcut::Modifiers::META,
    );
    if !has_primary_modifier && !is_function_key_code(parsed.key) {
        return Err("Unsupported quick add shortcut".to_string());
    }

    Ok(Some(trimmed.to_string()))
}

fn should_trigger_global_quick_add(state: tauri_plugin_global_shortcut::ShortcutState) -> bool {
    state == tauri_plugin_global_shortcut::ShortcutState::Pressed
}

pub(crate) fn apply_global_quick_add_shortcut(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, GlobalQuickAddShortcutState>,
    shortcut: Option<&str>,
) -> Result<String, String> {
    let normalized = normalize_global_quick_add_shortcut(shortcut)?;
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Shortcut state lock poisoned".to_string())?;

    replace_registered_shortcut(
        &mut guard,
        normalized,
        |next_shortcut| {
            app.global_shortcut()
                .on_shortcut(next_shortcut, move |app, _shortcut, event| {
                    if should_trigger_global_quick_add(event.state()) {
                        show_quick_add_window(app);
                    }
                })
                .map_err(|error| format!("Failed to register global quick add shortcut: {error}"))
        },
        |existing| {
            if let Err(error) = app.global_shortcut().unregister(existing) {
                log::warn!("Failed to unregister existing quick add shortcut: {error}");
            }
        },
    )?;
    Ok(guard
        .clone()
        .unwrap_or_else(|| GLOBAL_QUICK_ADD_SHORTCUT_DISABLED.to_string()))
}

fn is_preset_global_quick_add_shortcut(shortcut: &str) -> bool {
    [
        GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
        GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
        GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
        GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
    ]
    .contains(&shortcut)
}

fn custom_shortcut_shape(shortcut: &str) -> Option<(usize, &'static str)> {
    use tauri_plugin_global_shortcut::{Code, Modifiers};
    let trimmed = shortcut.trim();
    if is_preset_global_quick_add_shortcut(trimmed) {
        return None;
    }
    let parsed = trimmed
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .ok()?;
    let modifiers = [
        Modifiers::CONTROL,
        Modifiers::ALT,
        Modifiers::SHIFT,
        Modifiers::SUPER | Modifiers::META,
    ]
    .iter()
    .filter(|modifier| parsed.mods.intersects(**modifier))
    .count();
    let code_name = parsed.key.to_string();
    let class = if code_name.starts_with("Key") {
        "letter"
    } else if code_name.starts_with("Digit") {
        "digit"
    } else if is_function_key_code(parsed.key) {
        "function"
    } else if matches!(
        parsed.key,
        Code::Minus
            | Code::Equal
            | Code::BracketLeft
            | Code::BracketRight
            | Code::Backslash
            | Code::Semicolon
            | Code::Quote
            | Code::Backquote
            | Code::Comma
            | Code::Period
            | Code::Slash
    ) {
        "punctuation"
    } else {
        "named"
    };
    Some((modifiers, class))
}

fn kept_shortcut_kind(shortcut: &str) -> &'static str {
    if shortcut.eq_ignore_ascii_case(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        "disabled"
    } else if is_preset_global_quick_add_shortcut(shortcut) {
        "preset"
    } else {
        "custom"
    }
}

fn replace_registered_shortcut(
    current: &mut Option<String>,
    next: Option<String>,
    mut register: impl FnMut(&str) -> Result<(), String>,
    mut unregister: impl FnMut(&str),
) -> Result<(), String> {
    if *current == next {
        return Ok(());
    }
    if let Some(existing) = current.as_deref() {
        unregister(existing);
    }
    if let Some(next_shortcut) = next.as_deref() {
        if let Err(error) = register(next_shortcut) {
            *current = current.take().filter(|previous| register(previous).is_ok());
            return Err(error);
        }
    }
    *current = next;
    Ok(())
}

#[tauri::command]
pub(crate) fn set_global_quick_add_shortcut(
    app: tauri::AppHandle,
    state: tauri::State<'_, GlobalQuickAddShortcutState>,
    shortcut: Option<String>,
) -> Result<GlobalQuickAddShortcutApplyResult, String> {
    #[cfg(target_os = "linux")]
    if is_flatpak() {
        let disabled = apply_global_quick_add_shortcut(
            &app,
            &state,
            Some(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED),
        )?;
        let requested_shortcut = shortcut.as_deref().unwrap_or("");
        let warning = if requested_shortcut.is_empty()
            || requested_shortcut.eq_ignore_ascii_case(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED)
        {
            None
        } else {
            Some(
                "Flatpak/Wayland requires a desktop custom shortcut. Use: flatpak run tech.dongdongbh.mindwtr --quick-add"
                    .to_string(),
            )
        };
        return Ok(GlobalQuickAddShortcutApplyResult {
            shortcut: disabled,
            warning,
        });
    }

    let applied = apply_global_quick_add_shortcut(&app, &state, shortcut.as_deref());
    if let Some((modifiers, class)) = shortcut.as_deref().and_then(custom_shortcut_shape) {
        let outcome = if applied.is_ok() {
            "registered"
        } else {
            "refused"
        };
        let os = std::env::consts::OS;
        log::info!("Custom global quick add shortcut applied extra.releaseCheck=v1.4.0/global-shortcut-custom outcome={outcome} os={os} modifiers={modifiers} class={class}");
    }
    match applied {
        Ok(applied) => Ok(GlobalQuickAddShortcutApplyResult {
            shortcut: applied,
            warning: None,
        }),
        Err(_) => {
            let kept = state
                .0
                .lock()
                .map_err(|_| "Shortcut state lock poisoned".to_string())?
                .clone()
                .unwrap_or_else(|| GLOBAL_QUICK_ADD_SHORTCUT_DISABLED.to_string());
            let kept_kind = kept_shortcut_kind(&kept);
            log::warn!("Global quick add shortcut kept the previous one extra.releaseCheck=v1.4.0/global-shortcut-keep-previous kept={kept_kind}");
            Ok(GlobalQuickAddShortcutApplyResult {
                shortcut: kept,
                warning: Some(
                    "Mindwtr could not use that shortcut. The system or another app may already use it."
                        .to_string(),
                ),
            })
        }
    }
}

#[tauri::command]
pub(crate) fn quit_app(app: tauri::AppHandle) {
    crate::logging::append_native_log_line(
        &app,
        "Close trace: quit_app command invoked, calling app.exit(0)",
    );
    app.exit(0);

    let watchdog_app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(QUIT_WATCHDOG_SECONDS));
        crate::logging::append_native_log_line(
            &watchdog_app,
            "Close trace: still running after app.exit(0); the exit did not terminate the process",
        );
    });
}

pub(crate) fn build_tray_menu(
    app: &tauri::AppHandle,
    quick_add: &str,
    show: &str,
    lock: Option<&str>,
    quit: &str,
) -> tauri::Result<Menu<tauri::Wry>> {
    let quick_add_item = MenuItem::with_id(app, "quick_add", quick_add, true, None::<&str>)?;
    let show_item = MenuItem::with_id(app, "show", show, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
    match lock {
        Some(lock) => {
            let lock_item = MenuItem::with_id(app, "lock", lock, true, None::<&str>)?;
            Menu::with_items(app, &[&quick_add_item, &show_item, &lock_item, &quit_item])
        }
        None => Menu::with_items(app, &[&quick_add_item, &show_item, &quit_item]),
    }
}

#[tauri::command]
pub(crate) fn set_tray_labels(
    app: tauri::AppHandle,
    quick_add: String,
    show: String,
    lock: Option<String>,
    quit: String,
) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("main") else {
        return Ok(());
    };
    let lock = lock.filter(|_| crate::app_lock::is_enabled());
    let menu = build_tray_menu(&app, &quick_add, &show, lock.as_deref(), &quit)
        .map_err(|e| e.to_string())?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn set_tray_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_visible(visible).map_err(|e| e.to_string())
    } else {
        log::warn!("set_tray_visible called but no tray icon exists");
        Ok(())
    }
}

#[tauri::command]
pub(crate) fn set_tray_tooltip(
    app: tauri::AppHandle,
    tooltip: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let _ = (&app, &tooltip);
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let Some(tray) = app.tray_by_id("main") else {
            return Ok(());
        };
        let tooltip = crate::app_lock::tray_tooltip(tooltip);
        tray.set_tooltip(tooltip.as_deref())
            .map_err(|e| e.to_string())
    }
}

const MAIN_WINDOW_REVEAL_TIMEOUT_SECONDS: u64 = 4;

#[derive(Default)]
pub(crate) struct MainWindowReveal {
    suppressed: AtomicBool,
    shown: AtomicBool,
}

impl MainWindowReveal {
    pub(crate) fn suppress(&self) {
        self.suppressed.store(true, Ordering::SeqCst);
    }
}

pub(crate) fn reveal_main_window(app: &tauri::AppHandle) {
    let state = app.state::<MainWindowReveal>();
    if state.suppressed.load(Ordering::SeqCst) {
        return;
    }
    if state.shown.swap(true, Ordering::SeqCst) {
        return;
    }
    show_main(app);
}

#[tauri::command]
pub(crate) fn notify_ui_ready(app: tauri::AppHandle) {
    reveal_main_window(&app);
}

pub(crate) fn reveal_main_window_after_timeout(app: &tauri::AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(MAIN_WINDOW_REVEAL_TIMEOUT_SECONDS));
        let _ = handle
            .clone()
            .run_on_main_thread(move || reveal_main_window(&handle));
    });
}

#[cfg(target_os = "linux")]
pub(crate) fn nudge_wayland_csd_after_show(window: &tauri::WebviewWindow) {
    if std::env::var("WAYLAND_DISPLAY").is_err() {
        return;
    }
    if window.is_maximized().unwrap_or(false) {
        return;
    }
    let _ = window.set_resizable(false);
    let _ = window.set_resizable(true);
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn nudge_wayland_csd_after_show(_window: &tauri::WebviewWindow) {}

pub(crate) fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = crate::platform::apply_macos_activation_policy(app, false);
        let _ = window.set_skip_taskbar(false);
        let _ = window.unminimize();
        let _ = window.show();
        nudge_wayland_csd_after_show(&window);
        let _ = window.set_focus();
    }
}

pub(crate) fn show_main_and_emit(app: &tauri::AppHandle) {
    show_main(app);
    if let Ok(mut pending_target) = app.state::<QuickAddPending>().0.lock() {
        *pending_target = Some(QUICK_ADD_TARGET_MAIN.to_string());
    }
    let payload = QuickAddEventPayload {
        target: QUICK_ADD_TARGET_MAIN.to_string(),
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit("quick-add", payload);
    } else {
        let _ = app.emit("quick-add", payload);
    }
}

#[cfg(target_os = "macos")]
fn convert_quick_add_window_to_panel(window: &tauri::WebviewWindow) {
    let converted = window
        .ns_window()
        .ok()
        .is_some_and(|ns_window| unsafe { mindwtr_macos_make_quick_add_panel(ns_window) });
    if !converted {
        log::warn!(
            "Quick add window could not become a non-activating panel; \
             falling back to the activating focus path."
        );
    }
}

#[cfg(not(target_os = "macos"))]
fn convert_quick_add_window_to_panel(_window: &tauri::WebviewWindow) {}

#[cfg(target_os = "macos")]
fn present_quick_add_panel(window: &tauri::WebviewWindow) -> bool {
    window
        .ns_window()
        .ok()
        .is_some_and(|ns_window| unsafe { mindwtr_macos_present_quick_add_panel(ns_window) })
}

#[cfg(not(target_os = "macos"))]
fn present_quick_add_panel(_window: &tauri::WebviewWindow) -> bool {
    false
}

fn quick_add_show_needs_focus_call(os: &str, panel_presented: bool) -> bool {
    !(os == "macos" && panel_presented)
}

#[cfg(target_os = "linux")]
fn present_x11_quick_add_window(window: &gtk::ApplicationWindow) -> bool {
    use gtk::prelude::*;

    window.set_accept_focus(true);
    window.show();
    let Some(native) = window
        .window()
        .and_then(|native| native.downcast::<gdkx11::X11Window>().ok())
    else {
        return false;
    };

    let gdk_window = native.upcast_ref::<gtk::gdk::Window>();
    gdk_window.set_events(gdk_window.events() | gtk::gdk::EventMask::PROPERTY_CHANGE_MASK);
    let timestamp = gdkx11::functions::x11_get_server_time(&native);
    window.present_with_time(timestamp);
    true
}

#[cfg(target_os = "linux")]
fn log_quick_add_focus(app: &tauri::AppHandle, backend: &str, outcome: &str) {
    let message = format!(
        "Quick add focus extra.releaseCheck=v1.3.5/linux-quick-add-focus backend={backend} outcome={outcome}"
    );
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::logging::append_native_log_line(&app, &message);
    });
}

#[cfg(target_os = "linux")]
fn focus_quick_add_window(window: &tauri::WebviewWindow) {
    let target = window.clone();
    if window
        .run_on_main_thread(move || {
            if target
                .gtk_window()
                .ok()
                .is_some_and(|native| present_x11_quick_add_window(&native))
            {
                log_quick_add_focus(target.app_handle(), "x11", "requested");
            } else {
                let outcome = if target.set_focus().is_ok() {
                    "requested"
                } else {
                    "request-failed"
                };
                log_quick_add_focus(target.app_handle(), "fallback", outcome);
            }
        })
        .is_err()
    {
        let _ = window.set_focus();
        log_quick_add_focus(window.app_handle(), "fallback", "dispatch-failed");
    }
}

#[cfg(not(target_os = "linux"))]
fn focus_quick_add_window(window: &tauri::WebviewWindow) {
    let _ = window.set_focus();
}

#[derive(Debug, PartialEq, Eq)]
struct WindowChrome {
    decorations: bool,
    title_bar_contents_hidden: bool,
}

fn window_chrome_for(os: &str, decorations_enabled: bool) -> WindowChrome {
    if os == "macos" {
        return WindowChrome {
            decorations: true,
            title_bar_contents_hidden: !decorations_enabled,
        };
    }
    WindowChrome {
        decorations: decorations_enabled,
        title_bar_contents_hidden: false,
    }
}

#[cfg(target_os = "macos")]
fn set_title_bar_contents_hidden(window: &tauri::WebviewWindow, hidden: bool) {
    let applied = window.ns_window().ok().is_some_and(|ns_window| unsafe {
        mindwtr_macos_set_title_bar_contents_hidden(ns_window, hidden)
    });
    if !applied {
        log::warn!("Could not change the macOS title bar buttons");
    }
}

#[cfg(not(target_os = "macos"))]
fn set_title_bar_contents_hidden(_window: &tauri::WebviewWindow, _hidden: bool) {}

#[tauri::command]
pub(crate) fn set_window_decorations(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<(), String> {
    let chrome = window_chrome_for(std::env::consts::OS, enabled);
    window
        .set_decorations(chrome.decorations)
        .map_err(|error| format!("Failed to set window decorations: {error}"))?;
    set_title_bar_contents_hidden(&window, chrome.title_bar_contents_hidden);
    Ok(())
}

pub(crate) fn create_quick_add_window(app: &tauri::AppHandle) -> Result<(), String> {
    if app.get_webview_window(QUICK_ADD_WINDOW_LABEL).is_some() {
        return Ok(());
    }

    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        QUICK_ADD_WINDOW_LABEL,
        tauri::WebviewUrl::App(QUICK_ADD_WINDOW_URL.into()),
    );

    if let Some(webview_dir) = crate::storage::portable_webview_data_dir() {
        let _ = std::fs::create_dir_all(&webview_dir);
        builder = builder.data_directory(webview_dir);
    }
    builder
        .title("Quick Add")
        .inner_size(QUICK_ADD_WINDOW_WIDTH, QUICK_ADD_WINDOW_HEIGHT)
        .resizable(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map(|window| {
            crate::allow_webview_clipboard_read(&window);
            crate::install_renderer_recovery(&window);
            convert_quick_add_window_to_panel(&window);
            #[cfg(target_os = "linux")]
            {
                let app = app.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::Focused(focused) = event {
                        let outcome = if *focused { "focused" } else { "blurred" };
                        log_quick_add_focus(&app, "native", outcome);
                    }
                });
            }
        })
        .map_err(|error| format!("Failed to create quick add window: {error}"))
}

fn quick_add_window_logical_height(window: &tauri::WebviewWindow) -> f64 {
    let scale = window
        .scale_factor()
        .ok()
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(1.0);
    window
        .inner_size()
        .ok()
        .map(|size| size.to_logical::<f64>(scale).height)
        .filter(|height| {
            height.is_finite() && *height >= crate::quick_add_placement::QUICK_ADD_MIN_HEIGHT
        })
        .unwrap_or(QUICK_ADD_WINDOW_HEIGHT)
}

fn place_quick_add_window(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    let available = app.available_monitors().unwrap_or_default();
    let monitors: Vec<crate::quick_add_placement::MonitorReading> = app
        .primary_monitor()
        .ok()
        .flatten()
        .iter()
        .chain(available.iter())
        .map(Into::into)
        .collect();
    let window_height = quick_add_window_logical_height(window);
    let Some(placement) = crate::quick_add_placement::quick_add_placement(
        crate::quick_add_placement::MonitorGeometry::current(),
        &monitors,
        app.cursor_position().ok(),
        (QUICK_ADD_WINDOW_WIDTH, window_height),
    ) else {
        if let Err(error) = window.center() {
            log::warn!("Failed to center quick add window: {error}");
        }
        return;
    };
    log::info!(
        "Quick add placed extra.releaseCheck=v1.4.1/quick-add-cursor-display display={} displays={} cursor={}",
        if placement.monitor_index == 0 { "primary" } else { "other" },
        available.len(),
        placement.cursor.as_str()
    );
    if let Err(error) = window.set_position(placement.position) {
        log::warn!("Failed to position quick add window: {error}");
    }
}

#[tauri::command]
pub(crate) fn fit_quick_add_window(app: tauri::AppHandle, height: f64) -> Result<(), String> {
    let Some(window) = app.get_webview_window(QUICK_ADD_WINDOW_LABEL) else {
        return Ok(());
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|m| crate::quick_add_placement::MonitorReading::from(&m));
    let scale_factor = window
        .scale_factor()
        .ok()
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(1.0);
    let outer_position = window.outer_position().ok();
    let Some(fit) = crate::quick_add_placement::quick_add_window_fit(
        crate::quick_add_placement::MonitorGeometry::current(),
        monitor.as_ref(),
        outer_position,
        scale_factor,
        height,
    ) else {
        return Ok(());
    };
    if let Err(error) = window.set_size(tauri::LogicalSize::new(
        QUICK_ADD_WINDOW_WIDTH,
        fit.logical_height,
    )) {
        log::debug!("Could not resize quick add window: {error}");
        return Ok(());
    }
    if let Some(position) = fit.position {
        if let Err(error) = window.set_position(position) {
            log::debug!("Could not reposition quick add window after resize: {error}");
        }
    }
    Ok(())
}

pub(crate) fn hide_quick_add_window_for_app(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(QUICK_ADD_WINDOW_LABEL) {
        window
            .hide()
            .map_err(|error| format!("Failed to hide quick add window: {error}"))?;
    }
    let snapshot = take_quick_add_focus_snapshot(app);
    restore_quick_add_focus(snapshot);
    Ok(())
}

#[tauri::command]
pub(crate) fn hide_quick_add_window(app: tauri::AppHandle) -> Result<(), String> {
    hide_quick_add_window_for_app(&app)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QuickAddRequestSource {
    Standard,
    MacosWidget,
}

fn quick_add_unavailable_reveals_main(source: QuickAddRequestSource) -> bool {
    source == QuickAddRequestSource::Standard
}

fn quick_add_requires_nonactivating_panel(source: QuickAddRequestSource, os: &str) -> bool {
    source == QuickAddRequestSource::MacosWidget && os == "macos"
}

fn show_quick_add_window_for_source(app: &tauri::AppHandle, source: QuickAddRequestSource) {
    if crate::app_lock::is_locked() {
        let diagnostic = "App lock refused Quick Add \
             extra.releaseCheck=v1.4.0/app-lock-guard target=quick-add";
        crate::logging::append_native_log_line(app, diagnostic);
        show_main(app);
        return;
    }
    if let Ok(mut pending_target) = app.state::<QuickAddPending>().0.lock() {
        *pending_target = Some(QUICK_ADD_TARGET_WINDOW.to_string());
    }

    if let Some(window) = app.get_webview_window(QUICK_ADD_WINDOW_LABEL) {
        remember_quick_add_focus(app, &window);
        let _ = window.set_skip_taskbar(true);
        let _ = window.unminimize();
        place_quick_add_window(app, &window);
        let _ = window.show();
        let panel_presented = present_quick_add_panel(&window);
        if quick_add_requires_nonactivating_panel(source, std::env::consts::OS) && !panel_presented
        {
            let _ = window.hide();
            log::warn!(
                "macOS widget capture could not present the non-activating quick add panel; \
                 keeping the main window hidden"
            );
            return;
        }
        if quick_add_show_needs_focus_call(std::env::consts::OS, panel_presented) {
            focus_quick_add_window(&window);
        }
        let payload = QuickAddEventPayload {
            target: QUICK_ADD_TARGET_WINDOW.to_string(),
        };
        let _ = window.emit("quick-add", payload);
        return;
    }

    if quick_add_unavailable_reveals_main(source) {
        log::warn!("Quick add window unavailable; falling back to the main window.");
        show_main_and_emit(app);
    } else {
        log::warn!(
            "macOS widget capture could not find the quick add panel; keeping the main window hidden"
        );
    }
}

pub(crate) fn show_quick_add_window(app: &tauri::AppHandle) {
    show_quick_add_window_for_source(app, QuickAddRequestSource::Standard);
}

pub(crate) fn show_macos_widget_quick_add_window(app: &tauri::AppHandle) {
    show_quick_add_window_for_source(app, QuickAddRequestSource::MacosWidget);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quit_request_counts_as_answered_only_by_its_own_or_a_later_answer() {
        let requests = QuitRequests::default();
        let first = requests.begin();
        assert!(!requests.is_answered(first));
        requests.answer(first);

        let second = requests.begin();
        assert!(requests.is_answered(first));
        assert!(!requests.is_answered(second));

        requests.answer(second);
        assert!(requests.is_answered(first) && requests.is_answered(second));
    }

    #[cfg(unix)]
    #[test]
    fn a_quit_request_asks_the_page_and_does_not_exit_first() {
        use tauri::Listener;

        let app = tauri::test::mock_builder()
            .manage(QuitRequests::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let (asked, received) = std::sync::mpsc::channel();
        let page = app.handle().clone();
        app.listen_any("quit-requested", move |event| {
            let id: u64 = serde_json::from_str(event.payload()).expect("request id");
            page.state::<QuitRequests>().answer(id);
            asked.send(id).expect("record request");
        });

        request_quit(app.handle());

        assert_eq!(received.try_recv(), Ok(1));
        assert!(app.state::<QuitRequests>().is_answered(1));
    }

    #[test]
    fn macos_hides_title_bar_contents_instead_of_removing_decorations() {
        assert_eq!(
            window_chrome_for("macos", false),
            WindowChrome {
                decorations: true,
                title_bar_contents_hidden: true,
            }
        );
        assert_eq!(
            window_chrome_for("macos", true),
            WindowChrome {
                decorations: true,
                title_bar_contents_hidden: false,
            }
        );
    }

    #[test]
    fn linux_and_windows_toggle_real_decorations() {
        for os in ["linux", "windows"] {
            for enabled in [true, false] {
                assert_eq!(
                    window_chrome_for(os, enabled),
                    WindowChrome {
                        decorations: enabled,
                        title_bar_contents_hidden: false,
                    }
                );
            }
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires an isolated X11 display; never opens a window in ordinary test runs"]
    fn x11_quick_add_restores_accept_focus_and_preserves_event_mask() {
        use gtk::prelude::*;

        gtk::init().expect("test requires an X11 display");
        let window = gtk::ApplicationWindow::builder()
            .title("Mindwtr Quick Add activation test")
            .accept_focus(false)
            .build();
        window.realize();
        let native = window.window().expect("realized test window");
        let original_events = native.events();
        assert!(!window.accepts_focus());
        assert!(present_x11_quick_add_window(&window));
        assert!(window.accepts_focus());
        assert!(native.events().contains(original_events));
        assert!(native
            .events()
            .contains(gtk::gdk::EventMask::PROPERTY_CHANGE_MASK));
        window.close();
    }

    #[test]
    fn parses_gnome_color_scheme_values() {
        assert_eq!(parse_gnome_color_scheme("'prefer-dark'"), Some("dark"));
        assert_eq!(parse_gnome_color_scheme("'prefer-light'"), Some("light"));
        assert_eq!(parse_gnome_color_scheme("'default'"), Some("light"));
        assert_eq!(parse_gnome_color_scheme("'unknown'"), None);
    }

    #[test]
    fn falls_back_to_gtk_theme_when_color_scheme_is_missing() {
        assert_eq!(
            resolve_gnome_system_theme_preference(None, Some("'Adwaita-dark'")),
            Some("dark")
        );
        assert_eq!(
            resolve_gnome_system_theme_preference(None, Some("'Adwaita'")),
            Some("light")
        );
    }

    #[test]
    fn prefers_color_scheme_over_gtk_theme() {
        assert_eq!(
            resolve_gnome_system_theme_preference(Some("'prefer-dark'"), Some("'Adwaita'")),
            Some("dark")
        );
    }

    #[test]
    fn detects_kde_desktop_values() {
        assert!(is_kde_desktop_value("KDE"));
        assert!(is_kde_desktop_value("plasma"));
        assert!(is_kde_desktop_value("ubuntu:KDE"));
        assert!(!is_kde_desktop_value("GNOME"));
        assert!(!is_kde_desktop_value("niri"));
        assert!(!is_kde_desktop_value("kde-something"));
        assert!(!is_kde_desktop_value(""));
    }

    #[test]
    fn parses_portal_color_scheme_replies() {
        assert_eq!(parse_portal_color_scheme("(<uint32 1>,)"), Some("dark"));
        assert_eq!(parse_portal_color_scheme("(<<uint32 1>>,)"), Some("dark"));
        assert_eq!(parse_portal_color_scheme("(<uint32 2>,)"), Some("light"));
        assert_eq!(parse_portal_color_scheme("(<uint32 0>,)"), None);
        assert_eq!(parse_portal_color_scheme("(<uint32 7>,)"), None);
        assert_eq!(parse_portal_color_scheme(""), None);
        assert_eq!(parse_portal_color_scheme("uint32"), None);
    }

    #[test]
    fn parses_kde_color_scheme_from_kdeglobals() {
        let contents = "[Icons]\nTheme=breeze\n\n[General]\nColorScheme=BreezeDark\nName=x\n";
        assert_eq!(
            parse_kde_color_scheme(contents).as_deref(),
            Some("BreezeDark")
        );

        let misplaced = "[KDE]\nColorScheme=BreezeDark\n[General]\nName=x\n";
        assert_eq!(parse_kde_color_scheme(misplaced), None);
        assert_eq!(parse_kde_color_scheme(""), None);
    }

    #[test]
    fn kde_scheme_names_only_ever_report_dark() {
        assert_eq!(kde_dark_hint_from_scheme(Some("BreezeDark")), Some("dark"));
        assert_eq!(kde_dark_hint_from_scheme(Some("Fedora Dark")), Some("dark"));

        assert_eq!(kde_dark_hint_from_scheme(Some("Breeze")), None);
        assert_eq!(kde_dark_hint_from_scheme(None), None);
    }

    #[test]
    fn quick_add_focus_policy_is_platform_specific() {
        assert_eq!(
            quick_add_focus_policy_for_os("macos"),
            QuickAddFocusPolicy::None
        );
        assert_eq!(
            quick_add_focus_policy_for_os("windows"),
            QuickAddFocusPolicy::RestoreWindowsForegroundWindow
        );
        assert_eq!(
            quick_add_focus_policy_for_os("linux"),
            QuickAddFocusPolicy::None
        );
        assert_eq!(
            quick_add_focus_policy_for_os("freebsd"),
            QuickAddFocusPolicy::None
        );
    }

    #[test]
    fn macos_panel_show_skips_the_activating_focus_call() {
        assert!(!quick_add_show_needs_focus_call("macos", true));

        assert!(quick_add_show_needs_focus_call("macos", false));
    }

    #[test]
    fn macos_widget_capture_requires_panel_and_never_reveals_main() {
        assert!(quick_add_requires_nonactivating_panel(
            QuickAddRequestSource::MacosWidget,
            "macos"
        ));
        assert!(!quick_add_unavailable_reveals_main(
            QuickAddRequestSource::MacosWidget
        ));
        assert!(quick_add_unavailable_reveals_main(
            QuickAddRequestSource::Standard
        ));
    }

    #[test]
    fn other_platforms_always_keep_the_focus_call() {
        for os in ["windows", "linux", "freebsd"] {
            assert!(quick_add_show_needs_focus_call(os, false));
            assert!(quick_add_show_needs_focus_call(os, true));
        }
    }

    #[test]
    fn custom_shortcut_shape_reports_only_modifier_count_and_key_class() {
        assert_eq!(custom_shortcut_shape("Shift+Super+K"), Some((2, "letter")));
        assert_eq!(
            custom_shortcut_shape("Control+Alt+Shift+7"),
            Some((3, "digit"))
        );
        assert_eq!(custom_shortcut_shape("F13"), Some((0, "function")));
        assert_eq!(custom_shortcut_shape("Alt+Space"), Some((1, "named")));
        assert_eq!(
            custom_shortcut_shape("Control+Alt+Minus"),
            Some((2, "punctuation"))
        );
        assert_eq!(custom_shortcut_shape("Control+Alt+M"), None);
        assert_eq!(custom_shortcut_shape("CommandOrControl+Shift+A"), None);
        assert_eq!(custom_shortcut_shape("disabled"), None);
        assert_eq!(custom_shortcut_shape(""), None);
    }

    #[test]
    fn kept_shortcut_kind_hides_custom_combinations() {
        assert_eq!(kept_shortcut_kind("disabled"), "disabled");
        assert_eq!(kept_shortcut_kind("Control+Alt+N"), "preset");
        assert_eq!(kept_shortcut_kind("Shift+Super+K"), "custom");
    }

    #[test]
    fn failed_shortcut_registration_keeps_the_previous_shortcut_registered() {
        let mut current = Some("Control+Alt+M".to_string());
        let mut registered = vec!["Control+Alt+M".to_string()];
        let result = {
            let registered = std::cell::RefCell::new(&mut registered);
            replace_registered_shortcut(
                &mut current,
                Some("Super+Space".to_string()),
                |shortcut| {
                    if shortcut == "Super+Space" {
                        return Err("taken".to_string());
                    }
                    registered.borrow_mut().push(shortcut.to_string());
                    Ok(())
                },
                |shortcut| registered.borrow_mut().retain(|value| value != shortcut),
            )
        };
        assert!(result.is_err());
        assert_eq!(current.as_deref(), Some("Control+Alt+M"));
        assert_eq!(registered, vec!["Control+Alt+M".to_string()]);
    }

    #[test]
    fn failed_shortcut_restore_leaves_no_stale_shortcut_state() {
        let mut current = Some("Control+Alt+M".to_string());
        let result = replace_registered_shortcut(
            &mut current,
            Some("Super+Space".to_string()),
            |_| Err("taken".to_string()),
            |_| {},
        );
        assert!(result.is_err());
        assert_eq!(current, None);
    }

    #[test]
    fn shortcut_replacement_swaps_the_registered_shortcut() {
        let mut current = Some("Control+Alt+M".to_string());
        let mut calls = Vec::new();
        let result = {
            let calls = std::cell::RefCell::new(&mut calls);
            replace_registered_shortcut(
                &mut current,
                Some("Super+Space".to_string()),
                |shortcut| {
                    calls.borrow_mut().push(format!("register {shortcut}"));
                    Ok(())
                },
                |shortcut| calls.borrow_mut().push(format!("unregister {shortcut}")),
            )
        };
        assert!(result.is_ok());
        assert_eq!(current.as_deref(), Some("Super+Space"));
        assert_eq!(
            calls,
            vec![
                "unregister Control+Alt+M".to_string(),
                "register Super+Space".to_string()
            ]
        );
    }

    #[test]
    fn normalizes_preset_and_custom_global_quick_add_shortcuts() {
        assert_eq!(
            normalize_global_quick_add_shortcut(Some("disabled")).unwrap(),
            None
        );
        assert_eq!(
            normalize_global_quick_add_shortcut(Some("Control+Alt+M")).unwrap(),
            Some("Control+Alt+M".to_string())
        );
        assert_eq!(
            normalize_global_quick_add_shortcut(Some("Super+Shift+Space")).unwrap(),
            Some("Super+Shift+Space".to_string())
        );
        assert_eq!(
            normalize_global_quick_add_shortcut(Some("Alt+Space")).unwrap(),
            Some("Alt+Space".to_string())
        );
        assert_eq!(
            normalize_global_quick_add_shortcut(Some("F13")).unwrap(),
            Some("F13".to_string())
        );
        assert!(normalize_global_quick_add_shortcut(Some("A")).is_err());
        assert!(normalize_global_quick_add_shortcut(Some("Shift+A")).is_err());
        assert!(normalize_global_quick_add_shortcut(Some("bad-value")).is_err());
    }

    #[test]
    fn global_quick_add_triggers_only_on_press_and_preserves_focus_while_open() {
        assert!(should_trigger_global_quick_add(
            tauri_plugin_global_shortcut::ShortcutState::Pressed
        ));
        assert!(!should_trigger_global_quick_add(
            tauri_plugin_global_shortcut::ShortcutState::Released
        ));
        assert!(should_capture_quick_add_focus(false, false));
        assert!(should_capture_quick_add_focus(true, false));
        assert!(!should_capture_quick_add_focus(true, true));
    }

    #[test]
    fn quick_add_initial_height_matches_collapsed_bounds() {
        assert_eq!(QUICK_ADD_WINDOW_WIDTH, 620.0);
        assert_eq!(QUICK_ADD_WINDOW_HEIGHT, 353.0);
        assert!(QUICK_ADD_WINDOW_HEIGHT >= crate::quick_add_placement::QUICK_ADD_MIN_HEIGHT);
        assert!(QUICK_ADD_WINDOW_HEIGHT <= crate::quick_add_placement::QUICK_ADD_MAX_HEIGHT);
    }
}
