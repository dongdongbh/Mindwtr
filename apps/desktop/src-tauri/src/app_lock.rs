use crate::*;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicU8};

const RELOCK_DELAY_OPTIONS: [u8; 4] = [0, 1, 5, 15];

#[cfg_attr(target_os = "linux", allow(dead_code))]
const NEUTRAL_TRAY_TOOLTIP: &str = "Mindwtr";

static ENABLED: AtomicBool = AtomicBool::new(false);
static LOCKED: AtomicBool = AtomicBool::new(false);
static RELOCK_DELAY: AtomicU8 = AtomicU8::new(0);
static AWAY: AwayLock = AwayLock::new();

const AWAY_GRACE: Duration = Duration::from_millis(400);

pub(crate) struct AwayLock {
    generation: AtomicU64,
    any_focused: AtomicBool,
    dialogs_open: AtomicU32,
}

impl AwayLock {
    const fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            any_focused: AtomicBool::new(true),
            dialogs_open: AtomicU32::new(0),
        }
    }

    fn cancel(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn away_now(&self) -> bool {
        !self.any_focused.load(Ordering::SeqCst) && self.dialogs_open.load(Ordering::SeqCst) == 0
    }

    fn focus_changed(&self, any_focused: bool) -> Option<u64> {
        self.any_focused.store(any_focused, Ordering::SeqCst);
        let generation = self.cancel();
        self.away_now().then_some(generation)
    }

    fn dialog_opened(&self) {
        self.dialogs_open.fetch_add(1, Ordering::SeqCst);
        self.cancel();
    }

    fn dialog_closed(&self) -> Option<u64> {
        let _ = self
            .dialogs_open
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |open| {
                Some(open.saturating_sub(1))
            });
        let generation = self.cancel();
        self.away_now().then_some(generation)
    }

    fn unlocked(&self) {
        self.any_focused.store(true, Ordering::SeqCst);
        self.cancel();
    }

    fn should_fire(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation && self.away_now()
    }
}

fn away_delay(relock_delay_minutes: u8) -> Duration {
    if relock_delay_minutes == 0 {
        AWAY_GRACE
    } else {
        Duration::from_secs(u64::from(relock_delay_minutes) * 60)
    }
}

fn spawn_away_timer(
    lock: &'static AwayLock,
    generation: u64,
    delay: Duration,
    fire: impl FnOnce() + Send + 'static,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        if lock.should_fire(generation) {
            fire();
        }
    });
}

fn relock_delay() -> Duration {
    away_delay(RELOCK_DELAY.load(Ordering::SeqCst))
}

pub(crate) fn lock_after_time_away() -> Option<Duration> {
    is_enabled().then(relock_delay)
}

fn arm_away_timer(app: &tauri::AppHandle, generation: Option<u64>) {
    let Some(generation) = generation else {
        return;
    };
    if !is_enabled() || is_locked() {
        return;
    }
    let app = app.clone();
    spawn_away_timer(&AWAY, generation, relock_delay(), move || {
        lock_when_away(&app)
    });
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(crate) enum AppLockOutcome {
    Success,
    Cancelled,
    Failed,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppLockState {
    enabled: bool,
    relock_delay_minutes: u8,
    locked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppLockAvailability {
    supported: bool,

    available: bool,
}

const SUPPORTED: bool = cfg!(any(target_os = "windows", target_os = "macos"));

fn normalize_relock_delay(value: Option<u8>) -> u8 {
    value
        .filter(|minutes| RELOCK_DELAY_OPTIONS.contains(minutes))
        .unwrap_or(0)
}

fn stored_app_lock_config(config: &AppConfigToml) -> (bool, u8) {
    (
        config.app_lock_enabled == Some(true),
        normalize_relock_delay(config.app_lock_relock_delay_minutes),
    )
}

fn app_lock_config_from(config: &AppConfigToml) -> (bool, u8) {
    let (enabled, delay) = stored_app_lock_config(config);
    (SUPPORTED && enabled, delay)
}

fn app_lock_enabled_in_raw_config(raw: &str) -> bool {
    raw.lines()
        .map(|line| line.split('#').next().unwrap_or_default().trim())
        .take_while(|line| !line.starts_with('['))
        .filter_map(|line| line.split_once('='))
        .any(|(key, value)| key.trim() == "app_lock_enabled" && value.trim() == "true")
}

fn app_lock_enabled_in_config_read(read: io::Result<String>) -> bool {
    match read {
        Ok(raw) => app_lock_enabled_in_raw_config(&raw),
        Err(error) => error.kind() != io::ErrorKind::NotFound,
    }
}

fn raw_config_enables_app_lock(path: &Path) -> bool {
    app_lock_enabled_in_config_read(fs::read_to_string(path))
}

fn config_file_parses(path: &Path) -> bool {
    match fs::read_to_string(path) {
        Ok(raw) => toml::from_str::<AppConfigToml>(&raw).is_ok(),
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

fn stored_app_lock_config_at(
    config_path: &Path,
    secrets_path: &Path,
    device_config_path: &Path,
) -> (bool, u8) {
    if config_file_parses(device_config_path) {
        if let Ok(config) = crate::config::read_config_files_verified(config_path, secrets_path) {
            let (enabled, delay) = stored_app_lock_config(&config);
            if enabled || !raw_config_enables_app_lock(device_config_path) {
                return (enabled, delay);
            }
        }
    }
    let enabled = [config_path, device_config_path]
        .iter()
        .any(|path| raw_config_enables_app_lock(path));
    let outcome = if enabled { "locked" } else { "off" };
    log::warn!("App lock read an unreadable config extra.releaseCheck=v1.4.0/desktop-app-lock-unreadable-config outcome={outcome}");
    (enabled, 0)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn device_app_lock_enabled(
    device_config_path: &Path,
    report_unreadable: impl FnOnce(&str),
) -> bool {
    let read = fs::read_to_string(device_config_path);
    match &read {
        Ok(raw) => {
            if let Ok(config) = toml::from_str::<AppConfigToml>(raw) {
                return config.app_lock_enabled == Some(true);
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return false,
        Err(_) => {}
    }
    let enabled = app_lock_enabled_in_config_read(read);
    let outcome = if enabled { "locked" } else { "off" };
    let message = format!("Widget App Lock read an unreadable device config extra.releaseCheck=v1.4.0/desktop-widget-app-lock-unreadable-config outcome={outcome}");
    log::warn!("{message}");
    report_unreadable(&message);
    enabled
}

fn read_app_lock_config(app: &tauri::AppHandle) -> (bool, u8) {
    let (enabled, delay) = stored_app_lock_config_at(
        &get_config_path(app),
        &get_secrets_path(app),
        &crate::storage::get_device_config_path_for_startup(),
    );
    (SUPPORTED && enabled, delay)
}

#[derive(Debug, PartialEq, Eq)]
enum AppLockConfigWriteError {
    Unreadable(String),
    SecretsNotMigrated(String),
    Failed(String),
}

impl From<AppLockConfigWriteError> for String {
    fn from(error: AppLockConfigWriteError) -> Self {
        match error {
            AppLockConfigWriteError::Unreadable(message)
            | AppLockConfigWriteError::SecretsNotMigrated(message)
            | AppLockConfigWriteError::Failed(message) => message,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnavailableTurnOff {
    Disabled,
    SessionUnlockUnreadableConfig,
    SessionUnlockSecretsNotMigrated,
}

fn unavailable_turn_off(
    write: Result<(bool, u8), AppLockConfigWriteError>,
) -> Result<UnavailableTurnOff, String> {
    match write {
        Ok(_) => Ok(UnavailableTurnOff::Disabled),
        Err(AppLockConfigWriteError::Unreadable(_)) => {
            Ok(UnavailableTurnOff::SessionUnlockUnreadableConfig)
        }
        Err(AppLockConfigWriteError::SecretsNotMigrated(_)) => {
            Ok(UnavailableTurnOff::SessionUnlockSecretsNotMigrated)
        }
        Err(AppLockConfigWriteError::Failed(error)) => Err(error),
    }
}

fn settle_unavailable_turn_off(turn_off: UnavailableTurnOff) -> &'static str {
    if turn_off != UnavailableTurnOff::Disabled {
        ENABLED.store(false, Ordering::SeqCst);
    }
    LOCKED.store(false, Ordering::SeqCst);
    AWAY.unlocked();
    match turn_off {
        UnavailableTurnOff::Disabled => "App lock turned off extra.releaseCheck=v1.3.8/desktop-app-lock outcome=disabled-unavailable",
        UnavailableTurnOff::SessionUnlockUnreadableConfig => "App lock unlocked for this session; the config could not be read extra.releaseCheck=v1.4.0/desktop-app-lock-unreadable-config outcome=session-unlock",
        UnavailableTurnOff::SessionUnlockSecretsNotMigrated => "App lock unlocked for this session; saved secrets could not be moved out of the config extra.releaseCheck=v1.4.0/desktop-app-lock-unreadable-config outcome=session-unlock cause=secrets-not-migrated",
    }
}

fn write_app_lock_config(
    app: &tauri::AppHandle,
    enabled: Option<bool>,
    relock_delay_minutes: Option<u8>,
) -> Result<(bool, u8), AppLockConfigWriteError> {
    let _config_guard = lock_config_read_modify_write().map_err(AppLockConfigWriteError::Failed)?;
    write_app_lock_config_with(
        enabled,
        relock_delay_minutes,
        || crate::config::read_config_before_legacy_secret_migration(app),
        |config| crate::config::migrate_legacy_secrets(app, config),
        |config| write_config_files(&get_config_path(app), &get_secrets_path(app), config),
    )
}

fn write_app_lock_config_with(
    enabled: Option<bool>,
    relock_delay_minutes: Option<u8>,
    read: impl FnOnce() -> Result<AppConfigToml, String>,
    migrate_secrets: impl FnOnce(&mut AppConfigToml) -> Result<(), String>,
    write: impl FnOnce(&AppConfigToml) -> Result<(), String>,
) -> Result<(bool, u8), AppLockConfigWriteError> {
    let mut config = read().map_err(AppLockConfigWriteError::Unreadable)?;
    migrate_secrets(&mut config).map_err(AppLockConfigWriteError::SecretsNotMigrated)?;
    if let Some(enabled) = enabled {
        config.app_lock_enabled = Some(enabled);
    }
    if let Some(minutes) = relock_delay_minutes {
        config.app_lock_relock_delay_minutes = Some(normalize_relock_delay(Some(minutes)));
    }
    write(&config).map_err(AppLockConfigWriteError::Failed)?;
    let (enabled, delay) = app_lock_config_from(&config);
    ENABLED.store(enabled, Ordering::SeqCst);
    RELOCK_DELAY.store(delay, Ordering::SeqCst);
    Ok((enabled, delay))
}

pub(crate) fn init(app: &tauri::AppHandle) {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let (enabled, delay) = read_app_lock_config(app);
        ENABLED.store(enabled, Ordering::SeqCst);
        RELOCK_DELAY.store(delay, Ordering::SeqCst);
        LOCKED.store(enabled, Ordering::SeqCst);
    });
}

pub(crate) fn is_locked() -> bool {
    LOCKED.load(Ordering::SeqCst)
}

pub(crate) fn is_enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

fn current_state() -> AppLockState {
    AppLockState {
        enabled: is_enabled(),
        relock_delay_minutes: RELOCK_DELAY.load(Ordering::SeqCst),
        locked: is_locked(),
    }
}

fn engage(app: &tauri::AppHandle) -> bool {
    if !is_enabled() {
        return false;
    }
    LOCKED.store(true, Ordering::SeqCst);
    crate::external_link::close_open_question();
    let quick_add_open = app
        .get_webview_window(QUICK_ADD_WINDOW_LABEL)
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    if quick_add_open {
        let _ = crate::ui::hide_quick_add_window_for_app(app);
    }
    #[cfg(not(target_os = "linux"))]
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(NEUTRAL_TRAY_TOOLTIP));
    }
    crate::windows_widget::redact_windows_widget_for_app_lock(app);
    crate::macos_widget::redact_macos_widget_for_app_lock();
    true
}

fn log_lock_line(app: &tauri::AppHandle, message: String) {
    crate::logging::append_native_log_line(app, &message);
}

fn engage_and_notify(app: &tauri::AppHandle, trigger: &'static str) {
    if engage(app) {
        let message = format!(
            "App lock engaged extra.releaseCheck=v1.3.8/desktop-app-lock trigger={trigger}"
        );
        log_lock_line(app, message);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit("app-lock-engaged", trigger);
        }
    }
}

pub(crate) fn lock_when_away(app: &tauri::AppHandle) {
    if is_enabled() && !is_locked() {
        engage_and_notify(app, "away");
    }
}

pub(crate) fn engage_from_tray(app: &tauri::AppHandle) {
    engage_and_notify(app, "manual");
}

pub(crate) fn focus_changed(app: &tauri::AppHandle) {
    let any_focused = app
        .webview_windows()
        .values()
        .any(|window| window.is_focused().unwrap_or(false));
    arm_away_timer(app, AWAY.focus_changed(any_focused));
}

pub(crate) struct DialogOpen(tauri::AppHandle);

impl DialogOpen {
    pub(crate) fn begin(app: &tauri::AppHandle) -> Self {
        AWAY.dialog_opened();
        Self(app.clone())
    }
}

impl Drop for DialogOpen {
    fn drop(&mut self) {
        arm_away_timer(&self.0, AWAY.dialog_closed());
    }
}

#[tauri::command]
pub(crate) async fn app_lock_dialog_begin() {
    AWAY.dialog_opened();
}

#[tauri::command]
pub(crate) async fn app_lock_dialog_end(app: tauri::AppHandle) {
    arm_away_timer(&app, AWAY.dialog_closed());
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(crate) fn tray_tooltip(requested: Option<String>) -> Option<String> {
    if is_locked() {
        Some(NEUTRAL_TRAY_TOOLTIP.to_string())
    } else {
        requested
    }
}

#[tauri::command]
pub(crate) async fn get_app_lock_state(app: tauri::AppHandle) -> AppLockState {
    init(&app);
    current_state()
}

#[tauri::command]
pub(crate) async fn app_lock_engage(app: tauri::AppHandle) -> AppLockState {
    engage(&app);
    current_state()
}

#[tauri::command]
pub(crate) async fn app_lock_availability() -> AppLockAvailability {
    let available = tauri::async_runtime::spawn_blocking(platform::availability)
        .await
        .unwrap_or(false);
    AppLockAvailability {
        supported: SUPPORTED,
        available,
    }
}

async fn run_check(app: &tauri::AppHandle, reason: String) -> AppLockOutcome {
    let hwnd = main_window_handle(app);
    let _prompt_open = DialogOpen::begin(app);
    tauri::async_runtime::spawn_blocking(move || platform::authenticate(hwnd, &reason))
        .await
        .unwrap_or(AppLockOutcome::Failed)
}

#[tauri::command]
pub(crate) async fn app_lock_authenticate(app: tauri::AppHandle, reason: String) -> AppLockOutcome {
    let outcome = run_check(&app, reason).await;
    if outcome == AppLockOutcome::Success {
        LOCKED.store(false, Ordering::SeqCst);
        AWAY.unlocked();
    }
    outcome
}

fn may_turn_off_from_lock_screen(enabled: bool, available: bool) -> bool {
    !enabled || !available
}

#[tauri::command]
pub(crate) async fn app_lock_disable_unavailable(
    app: tauri::AppHandle,
) -> Result<AppLockOutcome, String> {
    let available = tauri::async_runtime::spawn_blocking(platform::availability)
        .await
        .unwrap_or(false);
    if !may_turn_off_from_lock_screen(is_enabled(), available) {
        log_lock_line(
            &app,
            "App lock turn-off refused extra.releaseCheck=v1.3.8/desktop-app-lock outcome=refused-available".to_string(),
        );
        return Ok(AppLockOutcome::Failed);
    }
    let mut turn_off = UnavailableTurnOff::Disabled;
    if is_enabled() {
        let handle = app.clone();
        turn_off = tauri::async_runtime::spawn_blocking(move || {
            unavailable_turn_off(write_app_lock_config(&handle, Some(false), None))
        })
        .await
        .map_err(|error| error.to_string())??;
    }
    let message = settle_unavailable_turn_off(turn_off);
    log_lock_line(&app, message.to_string());
    Ok(AppLockOutcome::Success)
}

#[tauri::command]
pub(crate) async fn set_app_lock_enabled(
    app: tauri::AppHandle,
    enabled: bool,
    reason: String,
) -> Result<AppLockOutcome, String> {
    if enabled && !is_enabled() {
        let outcome = run_check(&app, reason).await;
        if outcome != AppLockOutcome::Success {
            return Ok(outcome);
        }
    }
    if !enabled && is_locked() {
        return Ok(AppLockOutcome::Failed);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        write_app_lock_config(&handle, Some(enabled), None)
    })
    .await
    .map_err(|error| error.to_string())??;
    if !enabled {
        LOCKED.store(false, Ordering::SeqCst);
    } else {
        crate::windows_widget::redact_windows_widget_for_app_lock(&app);
        crate::macos_widget::redact_macos_widget_for_app_lock();
    }
    Ok(AppLockOutcome::Success)
}

#[tauri::command]
pub(crate) async fn set_app_lock_relock_delay(
    app: tauri::AppHandle,
    minutes: u8,
) -> Result<AppLockState, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        write_app_lock_config(&handle, None, Some(minutes))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(current_state())
}

#[cfg(target_os = "windows")]
fn main_window_handle(app: &tauri::AppHandle) -> Option<isize> {
    app.get_webview_window("main")
        .and_then(|window| window.hwnd().ok())
        .map(|hwnd| hwnd.0 as isize)
}

#[cfg(not(target_os = "windows"))]
fn main_window_handle(_app: &tauri::AppHandle) -> Option<isize> {
    None
}

#[cfg(target_os = "windows")]
mod platform {
    use super::AppLockOutcome;
    use windows::core::{factory, HSTRING};
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows_future::IAsyncOperation;

    pub(super) fn availability() -> bool {
        UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|operation| operation.get())
            .map(|value| value == UserConsentVerifierAvailability::Available)
            .unwrap_or(false)
    }

    pub(super) fn authenticate(hwnd: Option<isize>, reason: &str) -> AppLockOutcome {
        let Some(hwnd) = hwnd else {
            return AppLockOutcome::Failed;
        };
        let result = (|| -> windows::core::Result<UserConsentVerificationResult> {
            let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
            let operation: IAsyncOperation<UserConsentVerificationResult> = unsafe {
                interop.RequestVerificationForWindowAsync(
                    HWND(hwnd as *mut core::ffi::c_void),
                    &HSTRING::from(reason),
                )
            }?;
            operation.get()
        })();
        match result {
            Ok(UserConsentVerificationResult::Verified) => AppLockOutcome::Success,
            Ok(UserConsentVerificationResult::Canceled) => AppLockOutcome::Cancelled,
            Ok(UserConsentVerificationResult::DeviceNotPresent)
            | Ok(UserConsentVerificationResult::NotConfiguredForUser)
            | Ok(UserConsentVerificationResult::DisabledByPolicy) => AppLockOutcome::Unavailable,
            Ok(_) => AppLockOutcome::Failed,
            Err(error) => {
                log::warn!("Windows Hello check failed: {error}");
                AppLockOutcome::Failed
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::AppLockOutcome;
    use std::ffi::CString;
    use std::os::raw::c_char;

    unsafe extern "C" {
        fn mindwtr_app_lock_available() -> bool;
        fn mindwtr_app_lock_authenticate(reason: *const c_char) -> i32;
    }

    pub(super) fn availability() -> bool {
        unsafe { mindwtr_app_lock_available() }
    }

    pub(super) fn authenticate(_hwnd: Option<isize>, reason: &str) -> AppLockOutcome {
        let reason = CString::new(reason.replace('\0', "")).unwrap_or_default();
        match unsafe { mindwtr_app_lock_authenticate(reason.as_ptr()) } {
            0 => AppLockOutcome::Success,
            1 => AppLockOutcome::Cancelled,
            3 => AppLockOutcome::Unavailable,
            _ => AppLockOutcome::Failed,
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use super::AppLockOutcome;

    pub(super) fn availability() -> bool {
        false
    }

    pub(super) fn authenticate(_hwnd: Option<isize>, _reason: &str) -> AppLockOutcome {
        AppLockOutcome::Unavailable
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relock_delay_keeps_known_choices_and_reads_others_as_zero() {
        for minutes in RELOCK_DELAY_OPTIONS {
            assert_eq!(normalize_relock_delay(Some(minutes)), minutes);
        }
        assert_eq!(normalize_relock_delay(Some(7)), 0);
        assert_eq!(normalize_relock_delay(None), 0);
    }

    #[test]
    fn lock_config_reads_enabled_only_where_the_os_check_exists() {
        let config = AppConfigToml {
            app_lock_enabled: Some(true),
            app_lock_relock_delay_minutes: Some(5),
            ..AppConfigToml::default()
        };
        assert_eq!(app_lock_config_from(&config), (SUPPORTED, 5));
        assert_eq!(app_lock_config_from(&AppConfigToml::default()), (false, 0));
    }

    #[test]
    fn app_lock_stays_on_when_the_config_does_not_parse() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        fs::write(
            &config_path,
            "app_lock_enabled = true\napp_lock_relock_delay_minutes = 15\nbroken = [\n",
        )
        .expect("write config");
        assert_eq!(
            stored_app_lock_config_at(&config_path, &secrets_path, &config_path),
            (true, 0)
        );
    }

    #[test]
    fn app_lock_stays_on_when_the_device_config_does_not_parse() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let device_config_path = dir.path().join("device-config.toml");
        fs::write(&config_path, "app_lock_relock_delay_minutes = 5\n").expect("write config");
        fs::write(&device_config_path, "app_lock_enabled = true\nbroken = [\n")
            .expect("write device config");
        assert_eq!(
            stored_app_lock_config_at(&config_path, &secrets_path, &device_config_path),
            (true, 0)
        );
    }

    #[test]
    fn app_lock_stays_on_when_the_device_settings_were_not_merged() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let device_config_path = dir.path().join("device-config.toml");
        fs::write(&config_path, "app_lock_relock_delay_minutes = 5\n").expect("write config");
        fs::write(&device_config_path, "app_lock_enabled = true\n").expect("write device config");
        assert_eq!(
            stored_app_lock_config_at(&config_path, &secrets_path, &device_config_path),
            (true, 0)
        );
    }

    #[test]
    fn app_lock_reads_the_parsed_config_when_every_file_parses() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        fs::write(
            &config_path,
            "app_lock_enabled = true\napp_lock_relock_delay_minutes = 5\n",
        )
        .expect("write config");
        assert_eq!(
            stored_app_lock_config_at(&config_path, &secrets_path, &dir.path().join("absent.toml")),
            (true, 5)
        );
    }

    #[test]
    fn app_lock_stays_on_when_a_config_exists_but_cannot_be_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        fs::write(&config_path, "app_lock_relock_delay_minutes = 5\n").expect("write config");
        assert_eq!(
            stored_app_lock_config_at(&config_path, &secrets_path, dir.path()),
            (true, 0)
        );
        assert_eq!(
            stored_app_lock_config_at(dir.path(), &secrets_path, &dir.path().join("absent.toml")),
            (true, 0)
        );
    }

    #[test]
    fn turning_off_without_verification_unlocks_the_session_when_the_config_cannot_be_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let read =
            crate::config::read_config_files_verified(dir.path(), &dir.path().join("secrets.toml"))
                .expect_err("a directory as the config cannot be read");
        assert_eq!(
            unavailable_turn_off(Err(AppLockConfigWriteError::Unreadable(read))),
            Ok(UnavailableTurnOff::SessionUnlockUnreadableConfig)
        );
        assert_eq!(
            unavailable_turn_off(Err(AppLockConfigWriteError::SecretsNotMigrated(
                "keyring locked".to_string()
            ))),
            Ok(UnavailableTurnOff::SessionUnlockSecretsNotMigrated)
        );
        assert_eq!(
            unavailable_turn_off(Err(AppLockConfigWriteError::Failed(
                "disk full".to_string()
            ))),
            Err("disk full".to_string())
        );
        assert_eq!(
            unavailable_turn_off(Ok((false, 0))),
            Ok(UnavailableTurnOff::Disabled)
        );
    }

    #[test]
    fn app_lock_is_off_when_no_config_exists() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(
            stored_app_lock_config_at(
                &dir.path().join("config.toml"),
                &dir.path().join("secrets.toml"),
                &dir.path().join("device-config.toml"),
            ),
            (false, 0)
        );
    }

    #[test]
    fn widget_app_lock_read_stays_on_when_the_device_config_does_not_parse() {
        let dir = tempfile::tempdir().expect("tempdir");
        let device_config_path = dir.path().join("device-config.toml");
        fs::write(&device_config_path, "app_lock_enabled = true\nbroken = [\n")
            .expect("write device config");
        let mut reported = String::new();
        assert!(device_app_lock_enabled(&device_config_path, |line| {
            reported = line.to_string()
        }));
        assert!(reported.contains(
            "releaseCheck=v1.4.0/desktop-widget-app-lock-unreadable-config outcome=locked"
        ));
    }

    #[test]
    fn widget_app_lock_read_is_off_for_a_clean_unlocked_or_missing_device_config() {
        let dir = tempfile::tempdir().expect("tempdir");
        let device_config_path = dir.path().join("device-config.toml");
        let unexpected = |line: &str| panic!("unexpected fallback: {line}");
        assert!(!device_app_lock_enabled(&device_config_path, unexpected));
        fs::write(&device_config_path, "app_lock_enabled = false\n").expect("write device config");
        assert!(!device_app_lock_enabled(&device_config_path, unexpected));
        fs::write(&device_config_path, "app_lock_enabled = true\n").expect("write device config");
        assert!(device_app_lock_enabled(&device_config_path, unexpected));
    }

    #[test]
    fn widget_app_lock_read_stays_on_when_the_device_config_cannot_be_read() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut reported = String::new();
        assert!(device_app_lock_enabled(dir.path(), |line| {
            reported = line.to_string()
        }));
        assert!(reported.contains(
            "releaseCheck=v1.4.0/desktop-widget-app-lock-unreadable-config outcome=locked"
        ));
    }

    #[test]
    fn raw_app_lock_scan_reads_only_a_top_level_true() {
        assert!(app_lock_enabled_in_raw_config(
            "theme = \"dark\"\n  app_lock_enabled  =  true  # on\nbroken = [\n"
        ));
        assert!(!app_lock_enabled_in_raw_config(
            "app_lock_enabled = false\n"
        ));
        assert!(!app_lock_enabled_in_raw_config("theme = \"dark\"\n"));
        assert!(!app_lock_enabled_in_raw_config(
            "# app_lock_enabled = true\n"
        ));
        assert!(!app_lock_enabled_in_raw_config(
            "[section]\napp_lock_enabled = true\n"
        ));
        assert!(!app_lock_enabled_in_raw_config(
            "app_lock_enabled_x = true\n"
        ));
    }

    #[test]
    fn away_lock_fires_only_while_no_window_is_focused_and_no_dialog_is_open() {
        let lock = AwayLock::new();
        let lost = lock
            .focus_changed(false)
            .expect("focus lost starts a timer");
        assert!(lock.should_fire(lost));

        lock.focus_changed(false);
        let lost = lock.focus_changed(false).unwrap();
        lock.focus_changed(true);
        assert!(!lock.should_fire(lost));

        let lost = lock.focus_changed(false).unwrap();
        lock.dialog_opened();
        assert!(!lock.should_fire(lost));
        assert_eq!(lock.focus_changed(false), None);
        let closed = lock.dialog_closed().expect("dialog closed while away");
        assert!(lock.should_fire(closed));

        lock.focus_changed(true);
        lock.dialog_opened();
        assert_eq!(lock.dialog_closed(), None);
    }

    #[test]
    fn an_unlock_is_not_followed_by_an_away_relock_from_stale_focus() {
        let lock = AwayLock::new();
        lock.focus_changed(false);

        lock.dialog_opened();
        let after_prompt = lock.dialog_closed().unwrap();
        lock.unlocked();
        assert!(!lock.should_fire(after_prompt));
        assert!(!lock.away_now());
    }

    #[test]
    fn away_delay_uses_the_grace_for_zero() {
        assert_eq!(away_delay(0), AWAY_GRACE);
        assert_eq!(away_delay(5), Duration::from_secs(300));
    }

    #[test]
    fn away_timer_fires_after_the_delay_unless_cancelled() {
        let lock: &'static AwayLock = Box::leak(Box::new(AwayLock::new()));
        let (sender, receiver) = std::sync::mpsc::channel();

        let generation = lock.focus_changed(false).unwrap();
        let first = sender.clone();
        spawn_away_timer(lock, generation, Duration::from_millis(20), move || {
            let _ = first.send("first");
        });
        assert_eq!(receiver.recv_timeout(Duration::from_secs(5)), Ok("first"));

        let generation = lock.focus_changed(false).unwrap();
        spawn_away_timer(lock, generation, Duration::from_millis(50), move || {
            let _ = sender.send("second");
        });
        lock.focus_changed(true);
        assert!(receiver.recv_timeout(Duration::from_millis(400)).is_err());
    }

    #[test]
    fn the_lock_screen_may_turn_the_lock_off_only_when_no_check_is_possible() {
        assert!(may_turn_off_from_lock_screen(true, false));
        assert!(!may_turn_off_from_lock_screen(true, true));
        assert!(may_turn_off_from_lock_screen(false, true));
    }

    static LOCK_STATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn hold_lock_state() -> std::sync::MutexGuard<'static, ()> {
        LOCK_STATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn lock_config(enabled: bool, delay: u8) -> AppConfigToml {
        AppConfigToml {
            app_lock_enabled: Some(enabled),
            app_lock_relock_delay_minutes: Some(delay),
            ..AppConfigToml::default()
        }
    }

    #[test]
    fn writing_the_lock_config_names_the_step_that_failed_and_keeps_the_running_state() {
        let _state = hold_lock_state();
        ENABLED.store(true, Ordering::SeqCst);
        RELOCK_DELAY.store(5, Ordering::SeqCst);
        let unread = write_app_lock_config_with(
            Some(false),
            None,
            || Err("config unreadable".to_string()),
            |_| panic!("no migration without a config"),
            |_| panic!("no write without a config"),
        );
        assert_eq!(
            unread,
            Err(AppLockConfigWriteError::Unreadable(
                "config unreadable".to_string()
            ))
        );
        let unmigrated = write_app_lock_config_with(
            Some(false),
            None,
            || Ok(lock_config(true, 5)),
            |_| Err("keyring locked".to_string()),
            |_| panic!("no write with secrets still in the config"),
        );
        assert_eq!(
            unmigrated,
            Err(AppLockConfigWriteError::SecretsNotMigrated(
                "keyring locked".to_string()
            ))
        );
        let unwritten = write_app_lock_config_with(
            Some(false),
            None,
            || Ok(lock_config(true, 5)),
            |_| Ok(()),
            |_| Err("disk full".to_string()),
        );
        assert_eq!(
            unwritten,
            Err(AppLockConfigWriteError::Failed("disk full".to_string()))
        );
        assert!(ENABLED.load(Ordering::SeqCst));
        assert_eq!(RELOCK_DELAY.load(Ordering::SeqCst), 5);
    }

    #[test]
    fn writing_the_lock_config_applies_the_written_values_to_the_running_state() {
        let _state = hold_lock_state();
        ENABLED.store(true, Ordering::SeqCst);
        RELOCK_DELAY.store(5, Ordering::SeqCst);
        let mut written = None;
        let result = write_app_lock_config_with(
            Some(false),
            Some(15),
            || Ok(lock_config(true, 5)),
            |_| Ok(()),
            |config| {
                written = Some((
                    config.app_lock_enabled,
                    config.app_lock_relock_delay_minutes,
                ));
                Ok(())
            },
        );
        assert_eq!(result, Ok((false, 15)));
        assert_eq!(written, Some((Some(false), Some(15))));
        assert!(!ENABLED.load(Ordering::SeqCst));
        assert_eq!(RELOCK_DELAY.load(Ordering::SeqCst), 15);
    }

    #[test]
    fn turning_off_from_the_lock_screen_unlocks_and_ends_the_lock_for_a_session_unlock() {
        let _state = hold_lock_state();
        for turn_off in [
            UnavailableTurnOff::SessionUnlockUnreadableConfig,
            UnavailableTurnOff::SessionUnlockSecretsNotMigrated,
        ] {
            ENABLED.store(true, Ordering::SeqCst);
            LOCKED.store(true, Ordering::SeqCst);
            let message = settle_unavailable_turn_off(turn_off);
            assert!(!ENABLED.load(Ordering::SeqCst), "{message}");
            assert!(!LOCKED.load(Ordering::SeqCst), "{message}");
            assert!(message.contains("outcome=session-unlock"), "{message}");
        }
        LOCKED.store(true, Ordering::SeqCst);
        let message = settle_unavailable_turn_off(UnavailableTurnOff::Disabled);
        assert!(!LOCKED.load(Ordering::SeqCst));
        assert!(
            message.contains("outcome=disabled-unavailable"),
            "{message}"
        );
    }

    #[test]
    fn the_session_unlock_log_names_why_the_config_was_not_written() {
        let _state = hold_lock_state();
        let unreadable =
            settle_unavailable_turn_off(UnavailableTurnOff::SessionUnlockUnreadableConfig);
        let unmigrated =
            settle_unavailable_turn_off(UnavailableTurnOff::SessionUnlockSecretsNotMigrated);
        assert!(unreadable.contains("the config could not be read"));
        assert!(!unmigrated.contains("could not be read"), "{unmigrated}");
        assert!(
            unmigrated.contains("cause=secrets-not-migrated"),
            "{unmigrated}"
        );
    }

    #[test]
    fn locked_tray_tooltip_carries_no_task_text() {
        let _state = hold_lock_state();
        LOCKED.store(true, Ordering::SeqCst);
        assert_eq!(
            tray_tooltip(Some("Today's Focus: Call the bank".to_string())).as_deref(),
            Some(NEUTRAL_TRAY_TOOLTIP)
        );
        LOCKED.store(false, Ordering::SeqCst);
        assert_eq!(
            tray_tooltip(Some("Today's Focus: Call the bank".to_string())).as_deref(),
            Some("Today's Focus: Call the bank")
        );
    }
}
