#![recursion_limit = "256"]

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use keyring::{Entry, Error as KeyringError};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::env;
#[cfg(target_os = "macos")]
use std::ffi::{CStr, CString};
use std::fs;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
#[cfg(target_os = "macos")]
use std::os::raw::c_char;
#[cfg(target_os = "linux")]
use std::os::unix::net::{UnixListener, UnixStream};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::image::Image;
#[cfg(target_os = "macos")]
use tauri::menu::HELP_SUBMENU_ID;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use time::OffsetDateTime;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

mod audio;
mod attachment_installer;
mod autostart;
mod config;
mod data_folder;
mod data_folder_target;
mod data_folder_window;
mod email_capture;
mod external_link;
mod file_sync_attachment_publication;
mod gmail_capture;
mod install;
mod link_title;
mod system_fonts;
#[cfg(target_os = "linux")]
mod linux_deep_link;
mod linux_calendar;
mod linux_notification;
#[cfg(target_os = "linux")]
mod portal_secrets;
mod local_api;
mod mcp_server;
mod mcp_tools;
mod local_query;
mod logging;
mod macos_widget;
mod obsidian_paths;
mod obsidian_watcher;
mod obsidian_writer;
mod os_version;
mod platform;
mod quick_add_placement;
mod stale_task_merge;
mod storage;
mod storage_layout;
mod sync;
mod sync_crypto;
mod sync_encryption;
mod ui;
mod update_download;
mod window_state;
mod windows_widget;
#[cfg(target_os = "windows")]
mod windows_widget_bindings;
mod windows_widget_card;
#[cfg(target_os = "windows")]
mod windows_widget_provider;
mod workspaces;

use audio::{
    download_parakeet_model, download_whisper_model, start_audio_recording, stop_audio_recording,
    transcribe_parakeet, transcribe_whisper, AudioRecorderState,
};
use attachment_installer::install_attachment_download;
use autostart::{get_launch_at_startup_enabled, set_launch_at_startup_enabled};
use config::{
    check_obsidian_vault_marker, expand_obsidian_vault_scope, get_ai_key, get_ai_key_strict,
    get_cloud_config, get_external_calendars, get_obsidian_config, get_sync_backend,
    get_sync_cloud_provider, get_sync_cloud_provider_state, get_sync_configuration_snapshot,
    get_webdav_config, get_webdav_password, list_obsidian_vaults, read_external_calendar_file,
    set_ai_key, set_ai_key_strict, set_cloud_config, set_external_calendars, set_network_proxy,
    set_obsidian_config, set_sync_backend, set_sync_cloud_provider, set_webdav_config,
};
use email_capture::{
    email_capture_commit, email_capture_poll, get_email_capture_config, set_email_capture_config,
};
use gmail_capture::{
    gmail_capture_cancel, gmail_capture_commit, gmail_capture_configure, gmail_capture_connect,
    gmail_capture_disconnect, gmail_capture_labels, gmail_capture_poll, gmail_capture_status,
    gmail_capture_validate,
};
use install::{
    check_microsoft_store_update, diagnostics_enabled, get_install_source, get_linux_distro,
    is_flatpak, is_niri_session,
};
use system_fonts::list_system_fonts;
use linux_calendar::{
    create_linux_calendar_event, delete_linux_calendar_event, ensure_linux_mindwtr_calendar,
    get_linux_calendar_events, get_linux_calendar_permission_status, get_linux_writable_calendars,
    request_linux_calendar_permission, update_linux_calendar_event,
};
use linux_notification::LinuxNotificationState;
use local_api::{
    get_local_api_server_status, set_local_api_server_config, start_configured_local_api_server,
    LocalApiServerState,
};
use mcp_server::{
    get_mcp_server_status, set_mcp_server_config, start_configured_mcp_server, stop_mcp_server,
    McpServerState,
};
use logging::{append_log_line, append_native_log_line, clear_log_file, get_log_file_path};
use macos_widget::write_macos_widget_payload;
use obsidian_paths::default_obsidian_inbox_file;
use obsidian_watcher::{start_obsidian_watcher, stop_obsidian_watcher, ObsidianWatcherState};
use obsidian_writer::{
    obsidian_create_task, obsidian_create_tasknotes, obsidian_toggle_task,
    obsidian_toggle_tasknotes,
};
use platform::{
    cloudkit_account_status, cloudkit_consume_pending_remote_change, cloudkit_delete_records,
    cloudkit_ensure_subscription, cloudkit_ensure_zone, cloudkit_fetch_all_records,
    cloudkit_fetch_attachment_asset, cloudkit_fetch_changes, cloudkit_register_for_notifications,
    cloudkit_save_attachment_asset, cloudkit_save_records, create_macos_calendar_event,
    delete_macos_calendar_event, ensure_macos_mindwtr_calendar, get_device_managed_data_dir,
    get_macos_calendar_events, get_macos_calendar_permission_status, get_macos_writable_calendars,
    get_managed_data_dir, import_attachment_file, migrate_portable_attachments, open_path,
    remember_link_folder_access, request_macos_calendar_permission, set_macos_activation_policy,
    update_macos_calendar_event,
};
use storage::{
    create_data_snapshot, delete_calendar_sync_entry, get_all_calendar_sync_entries,
    get_calendar_sync_entry, get_data, get_data_path_cmd, get_db_path_cmd,
    get_device_config_path_for_startup, get_sqlite_data_version, list_data_snapshots, query_tasks,
    read_data_json, read_data_snapshot, read_sync_encryption_trusted_local,
    remove_unreferenced_managed_attachment, save_data, save_task, search_fts,
    upsert_calendar_sync_entry,
};
use sync::{
    acquire_file_sync_lease, clear_sync_path, cloud_get_json, cloud_put_json, connect_dropbox,
    discard_staged_dropbox_credentials, disconnect_dropbox, finalize_staged_dropbox_credentials,
    get_dropbox_access_token, get_dropbox_redirect_uri, get_sync_path, is_dropbox_connected,
    promote_staged_dropbox_credentials, read_sync_file, read_sync_file_versioned,
    recover_dropbox_credentials_before_sync_configuration, recover_dropbox_credentials_on_startup,
    release_file_sync_lease, release_file_sync_leases_for_page_load,
    release_file_sync_leases_for_window, rollback_staged_dropbox_credentials, set_sync_path,
    sync_fs_abandon_attachment_generation, sync_fs_create_dir, sync_fs_exists,
    sync_fs_publish_attachment_generation, sync_fs_remove_file, sync_fs_rename,
    sync_fs_reserve_attachment_generation, sync_fs_stat, test_network_proxy, test_sync_path,
    webdav_get_json, webdav_put_json, write_sync_file, DropboxStagedCredentialState,
    DropboxStartupRecoveryOutcome, FileSyncLeaseState,
};
use sync::{
    change_sync_encryption_passphrase, disable_sync_encryption, enable_sync_encryption,
    file_sync_encryption_artifact, provide_sync_encryption_passphrase,
};
use sync_encryption::{
    clear_sync_encryption_key_material, derive_sync_encryption_key,
    get_sync_encryption_key_material, get_sync_encryption_status,
    mark_sync_encryption_remote_discovered, mark_sync_encryption_remote_plaintext,
    restore_sync_encryption_verified_remote,
    mark_sync_encryption_transition_incomplete, set_sync_encryption_key_material,
};
use ui::{
    acknowledge_close_request, acknowledge_quit_request, apply_global_quick_add_shortcut,
    build_tray_menu, consume_quick_add_pending, create_quick_add_window, fit_quick_add_window,
    get_system_theme_preference, hide_quick_add_window, hide_quick_add_window_for_app,
    notify_ui_ready, quit_app, request_quit, reveal_main_window_after_timeout,
    set_global_quick_add_shortcut, set_tray_labels, set_tray_tooltip, set_tray_visible,
    set_window_decorations, show_macos_widget_quick_add_window, show_main, show_main_window,
    show_quick_add_window, MainWindowReveal, QuitRequests,
};

mod agent_file_attachment;
mod app_lock;

#[cfg(any(target_os = "windows", target_os = "linux", test))]
use config::read_config_toml;
pub(crate) use config::{
    emit_keyring_fallback_warning, lock_config_read_modify_write, parse_toml_string_value,
    read_bound_credential, read_config, read_config_without_password_store,
    update_bound_credential, write_config_files, CredentialSecretUpdate, CredentialService,
};
#[cfg(test)]
use install::parse_flatpak_install_channel;
pub(crate) use storage::{ensure_data_file, get_config_path, get_data_dir, get_secrets_path};
pub(crate) use sync::expand_tauri_fs_scope;
#[cfg(target_os = "macos")]
use sync::resolve_sync_path_bookmark;

const APP_NAME: &str = "mindwtr";
const CONFIG_FILE_NAME: &str = "config.toml";
const SECRETS_FILE_NAME: &str = "secrets.toml";
const SYNC_BACKEND_STATE_FILE_NAME: &str = "sync-backend-state.json";

const LEGACY_SYNC_BACKEND_STATE_FILE_NAME: &str = "dropbox-credential-state.json";
const DROPBOX_CREDENTIAL_STATE_VERSION: u8 = 1;
const DATA_FILE_NAME: &str = "data.json";
const DB_FILE_NAME: &str = "mindwtr.db";
const KEYRING_WEB_DAV_PASSWORD: &str = "webdav_password";
const KEYRING_CLOUD_TOKEN: &str = "cloud_token";
const KEYRING_DROPBOX_TOKENS: &str = "dropbox_tokens";
const KEYRING_AI_OPENAI: &str = "ai_key_openai";
const KEYRING_AI_OPENAI_COMPATIBLE: &str = "ai_key_openai_compatible";
const KEYRING_AI_ANTHROPIC: &str = "ai_key_anthropic";
const KEYRING_AI_GEMINI: &str = "ai_key_gemini";
const KEYRING_EMAIL_CAPTURE_PASSWORD: &str = "email_capture_password";
const KEYRING_CREDENTIAL_BINDING_HMAC: &str = "credential_binding_hmac_v1";
const DROPBOX_AUTH_ENDPOINT: &str = "https://www.dropbox.com/oauth2/authorize";
const DROPBOX_TOKEN_ENDPOINT: &str = "https://api.dropboxapi.com/oauth2/token";
const DROPBOX_REVOKE_ENDPOINT: &str = "https://api.dropboxapi.com/2/auth/token/revoke";
const DROPBOX_REDIRECT_HOST: &str = "127.0.0.1";
const DROPBOX_REDIRECT_PORT: u16 = 53682;
const DROPBOX_REDIRECT_PATH: &str = "/oauth/dropbox/callback";
const DROPBOX_SCOPES: &str = "files.content.read files.content.write files.metadata.read";
const DROPBOX_OAUTH_TIMEOUT_SECS: u64 = 180;
const DROPBOX_TOKEN_REFRESH_SKEW_MS: i64 = 60_000;
const DROPBOX_DEFAULT_TOKEN_LIFETIME_SECS: i64 = 4 * 60 * 60;
const QUICK_ADD_CLI_FLAG: &str = "--quick-add";
const WIDGET_QUICK_ADD_CLI_FLAG: &str = "--widget-quick-add";
pub(crate) const QUICK_CAPTURE_URL: &str = "mindwtr://capture";

const STARTUP_LAUNCH_CLI_FLAG: &str = "--startup";
#[cfg(target_os = "linux")]
const FLATPAK_INSTANCE_REQUEST_SHOW: &str = "show\n";
#[cfg(target_os = "linux")]
const FLATPAK_INSTANCE_REQUEST_QUICK_ADD: &str = "quick-add\n";
#[cfg(target_os = "linux")]
const FLATPAK_INSTANCE_SOCKET_FILE_NAME: &str = "instance.sock";
#[cfg(target_os = "linux")]
const TRAY_ICON_DIR_NAME: &str = "tray-icon";
const QUICK_ADD_WINDOW_LABEL: &str = "quick-add";

#[cfg(target_os = "macos")]
static RENDERER_RECOVERY_APP: OnceLock<tauri::AppHandle> = OnceLock::new();
const QUICK_ADD_WINDOW_URL: &str = "index.html?quickAddWindow=1";
const QUICK_ADD_TARGET_MAIN: &str = "main";
const QUICK_ADD_TARGET_WINDOW: &str = "quick-add-window";
const GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT: &str = "Control+Alt+M";
const GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N: &str = "Control+Alt+N";
const GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q: &str = "Control+Alt+Q";
const GLOBAL_QUICK_ADD_SHORTCUT_LEGACY: &str = "CommandOrControl+Shift+A";
const GLOBAL_QUICK_ADD_SHORTCUT_DISABLED: &str = "disabled";
#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS_ENV: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_DISABLE_GPU_ARG: &str = "--disable-gpu";
#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_PHONE_HOME_ARGS: [&str; 3] = [
    "--disable-component-update",
    "--disable-domain-reliability",
    "--no-pings",
];
#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_DISABLE_FEATURES_PREFIX: &str = "--disable-features=";

#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_WRY_DEFAULT_DISABLED_FEATURES: [&str; 3] =
    ["msWebOOUI", "msPdfOOUI", "msSmartScreenProtection"];
#[cfg(any(target_os = "windows", test))]
const WEBVIEW2_AUTOPLAY_ARG: &str = "--autoplay-policy=no-user-gesture-required";
#[cfg(any(target_os = "linux", test))]
const WEBKIT_DISABLE_DMABUF_RENDERER_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
#[cfg(any(target_os = "linux", test))]
const WEBKIT_DISABLE_DMABUF_RENDERER_VALUE: &str = "1";
#[cfg(any(target_os = "linux", test))]
const WEBKIT_DISABLE_COMPOSITING_MODE_ENV: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
#[cfg(any(target_os = "linux", test))]
const WEBKIT_DISABLE_COMPOSITING_MODE_VALUE: &str = "1";
#[cfg(any(target_os = "linux", test))]
const MINDWTR_WEBKIT_ENABLE_DMABUF_ENV: &str = "MINDWTR_WEBKIT_ENABLE_DMABUF";
#[cfg(target_os = "linux")]
const NVIDIA_DRM_MODESET_PATH: &str = "/sys/module/nvidia_drm/parameters/modeset";
#[cfg(target_os = "linux")]
const NVIDIA_DRIVER_VERSION_PATH: &str = "/sys/module/nvidia/version";
#[cfg(any(target_os = "linux", test))]
const MIN_NVIDIA_DMABUF_DRIVER_MAJOR: u32 = 565;

#[cfg(target_os = "linux")]
fn flatpak_notification_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    let random = rand::thread_rng().next_u32();
    format!("mindwtr-{millis}-{random}")
}

#[cfg(target_os = "linux")]
fn flatpak_notification_id_for(tag: Option<&str>) -> String {
    tag.map(str::trim)
        .filter(|tag| !tag.is_empty())
        .map(str::to_string)
        .unwrap_or_else(flatpak_notification_id)
}

#[cfg(target_os = "linux")]
#[tauri::command]
async fn send_flatpak_notification(
    title: String,
    body: Option<String>,
    tag: Option<String>,
) -> Result<(), String> {
    if !is_flatpak() {
        return Err("unsupported_install".to_string());
    }

    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err("invalid_title".to_string());
    }

    let mut notification = ashpd::desktop::notification::Notification::new(trimmed_title)
        .priority(ashpd::desktop::notification::Priority::Normal);
    if let Some(body) = body
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        notification = notification.body(body);
    }

    tokio::time::timeout(Duration::from_secs(5), async move {
        let proxy = ashpd::desktop::notification::NotificationProxy::new()
            .await
            .map_err(|_| "portal_unavailable".to_string())?;
        proxy
            .add_notification(&flatpak_notification_id_for(tag.as_deref()), notification)
            .await
            .map_err(|_| "portal_rejected".to_string())?;
        log::info!("Flatpak notification acknowledged tagged={} extra.releaseCheck=v1.3.5/linux-notification-replacement", tag.as_deref().is_some_and(|tag| !tag.trim().is_empty()));
        Ok(())
    })
    .await
    .map_err(|_| "delivery_timeout".to_string())?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
async fn send_flatpak_notification(
    _title: String,
    _body: Option<String>,
    _tag: Option<String>,
) -> Result<(), String> {
    Err("unsupported_platform".to_string())
}

#[tauri::command]
async fn send_linux_notification(
    state: tauri::State<'_, LinuxNotificationState>,
    title: String,
    body: Option<String>,
    tag: Option<String>,
    stays: bool,
) -> Result<(), String> {
    linux_notification::send_notification(state.inner(), title, body, tag, stays).await
}

#[cfg(any(target_os = "windows", test))]
const WINDOWS_TOAST_GROUP: &str = "mindwtr";

#[cfg(any(target_os = "windows", test))]
fn windows_toast_tag(tag: &str) -> String {
    const MAX_TAG_CHARS: usize = 64;
    if tag.encode_utf16().count() <= MAX_TAG_CHARS {
        return tag.to_string();
    }

    let hash = tag.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("mindwtr-{hash:016x}")
}

#[cfg(target_os = "windows")]
fn windows_toast_error(context: &str, error: windows::core::Error) -> String {
    format!(
        "{context}: {} (HRESULT 0x{:08X})",
        error.message(),
        error.code().0
    )
}

#[cfg(target_os = "windows")]
fn keep_windows_toast_until_closed(
    xml: &windows::Data::Xml::Dom::XmlDocument,
) -> windows::core::Result<()> {
    use windows::core::HSTRING;

    let toast = xml.DocumentElement()?;
    toast.SetAttribute(&HSTRING::from("scenario"), &HSTRING::from("reminder"))?;
    let dismiss = xml.CreateElement(&HSTRING::from("action"))?;
    for (name, value) in [
        ("activationType", "system"),
        ("arguments", "dismiss"),
        ("content", ""),
    ] {
        dismiss.SetAttribute(&HSTRING::from(name), &HSTRING::from(value))?;
    }
    let actions = xml.CreateElement(&HSTRING::from("actions"))?;
    actions.AppendChild(&dismiss)?;
    toast.AppendChild(&actions)?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn windows_toast_xml(
    title: &str,
    body: &str,
    stays: bool,
) -> Result<windows::Data::Xml::Dom::XmlDocument, String> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::{ToastNotificationManager, ToastTemplateType};

    let xml = ToastNotificationManager::GetTemplateContent(ToastTemplateType::ToastText02)
        .map_err(|error| windows_toast_error("Failed to load the toast template", error))?;
    let text_nodes = xml
        .GetElementsByTagName(&HSTRING::from("text"))
        .map_err(|error| {
            windows_toast_error("Failed to read the toast template text nodes", error)
        })?;

    for (index, value) in [title, body].iter().enumerate() {
        if value.is_empty() {
            continue;
        }
        let node = text_nodes
            .GetAt(index as u32)
            .map_err(|error| windows_toast_error("Failed to address a toast text node", error))?;
        let text = xml
            .CreateTextNode(&HSTRING::from(*value))
            .map_err(|error| windows_toast_error("Failed to create a toast text node", error))?;
        node.AppendChild(&text)
            .map_err(|error| windows_toast_error("Failed to fill a toast text node", error))?;
    }
    if stays {
        keep_windows_toast_until_closed(&xml).map_err(|error| {
            windows_toast_error("Failed to keep the toast on the screen", error)
        })?;
    }
    Ok(xml)
}

#[cfg(target_os = "windows")]
fn remove_windows_toast(app_id: &str, tag: &str) -> windows::core::Result<()> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    let history = ToastNotificationManager::History()?;
    let tag = HSTRING::from(windows_toast_tag(tag.trim()));
    let group = HSTRING::from(WINDOWS_TOAST_GROUP);
    if install::current_package_family_name().is_some() {
        history.RemoveGroupedTag(&tag, &group)
    } else {
        history.RemoveGroupedTagWithId(&tag, &group, &HSTRING::from(app_id))
    }
}

#[cfg(target_os = "windows")]
fn show_windows_toast(
    notifier: windows::core::Result<windows::UI::Notifications::ToastNotifier>,
    app_id: &str,
    title: &str,
    body: Option<&str>,
    tag: Option<&str>,
    stays: bool,
) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotification;

    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err("Notification title is required".to_string());
    }
    let xml = windows_toast_xml(trimmed_title, body.map(str::trim).unwrap_or(""), stays)?;

    let toast = ToastNotification::CreateToastNotification(&xml)
        .map_err(|error| windows_toast_error("Failed to create the toast", error))?;
    if let Some(tag) = tag.map(str::trim).filter(|tag| !tag.is_empty()) {
        toast
            .SetTag(&HSTRING::from(windows_toast_tag(tag)))
            .map_err(|error| windows_toast_error("Failed to tag the toast", error))?;
        toast
            .SetGroup(&HSTRING::from(WINDOWS_TOAST_GROUP))
            .map_err(|error| windows_toast_error("Failed to group the toast", error))?;
    }
    let notifier = notifier
        .map_err(|error| windows_toast_error("Failed to create the toast notifier", error))?;
    if let Some(tag) = tag.filter(|_| stays) {
        if let Err(error) = remove_windows_toast(app_id, tag) {
            log::warn!(
                "{}",
                windows_toast_error("Failed to remove the previous toast", error)
            );
        }
    }
    notifier
        .Show(&toast)
        .map_err(|error| windows_toast_error("Failed to show the toast", error))?;
    if tag.is_some_and(|tag| !tag.trim().is_empty()) {
        log::info!("Windows replacing reminder accepted extra.releaseCheck=v1.3.5/windows-reminder-replacement");
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn send_windows_packaged_notification(
    app: tauri::AppHandle,
    title: String,
    body: Option<String>,
    tag: Option<String>,
    stays: bool,
) -> Result<(), String> {
    use windows::UI::Notifications::ToastNotificationManager;

    if install::current_package_family_name().is_none() {
        return Err("Windows package identity is unavailable".to_string());
    }
    show_windows_toast(
        ToastNotificationManager::CreateToastNotifier(),
        &app.config().identifier,
        &title,
        body.as_deref(),
        tag.as_deref(),
        stays,
    )
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn send_windows_packaged_notification(
    _title: String,
    _body: Option<String>,
    _tag: Option<String>,
    _stays: bool,
) -> Result<(), String> {
    Err("Windows packaged notifications are only available on Windows".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn send_replacing_notification(
    app: tauri::AppHandle,
    title: String,
    body: Option<String>,
    tag: String,
    stays: bool,
) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let exe_dir = exe
        .parent()
        .map(|dir| dir.display().to_string())
        .unwrap_or_default();
    let separator = std::path::MAIN_SEPARATOR;
    if exe_dir.ends_with(&format!("{separator}target{separator}debug"))
        || exe_dir.ends_with(&format!("{separator}target{separator}release"))
    {
        return Err("Replacing toasts need an installed app".to_string());
    }
    let app_id = HSTRING::from(app.config().identifier.as_str());
    show_windows_toast(
        ToastNotificationManager::CreateToastNotifierWithId(&app_id),
        &app.config().identifier,
        &title,
        body.as_deref(),
        Some(&tag),
        stays,
    )
}

#[cfg(target_os = "macos")]
#[tauri::command]
async fn send_replacing_notification(
    title: String,
    body: Option<String>,
    tag: String,
) -> Result<(), String> {
    let trimmed_title = title.trim();
    let trimmed_tag = tag.trim();
    if trimmed_title.is_empty() || trimmed_tag.is_empty() {
        return Err("A title and a tag are required".to_string());
    }
    let to_c =
        |value: &str| CString::new(value).map_err(|_| "Notification text holds a NUL".to_string());
    let title_c = to_c(trimmed_title)?;
    let tag_c = to_c(trimmed_tag)?;
    let body_c = body
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(to_c)
        .transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let error = unsafe {
            mindwtr_macos_send_replacing_notification(
                title_c.as_ptr(),
                body_c
                    .as_ref()
                    .map_or(std::ptr::null(), |body| body.as_ptr()),
                tag_c.as_ptr(),
            )
        };
        if error.is_null() {
            log::info!("macOS replacing reminder accepted extra.releaseCheck=v1.3.5/macos-replacing-reminder");
            Ok(())
        } else {
            let message = unsafe { CStr::from_ptr(error).to_string_lossy().into_owned() };
            unsafe { libc::free(error.cast()) };
            Err(message)
        }
    })
    .await
    .map_err(|_| "Notification worker failed".to_string())?
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
#[tauri::command]
async fn send_replacing_notification(
    _title: String,
    _body: Option<String>,
    _tag: String,
) -> Result<(), String> {
    Err("unsupported_platform".to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn close_reminder_notification(
    state: tauri::State<'_, LinuxNotificationState>,
    tag: String,
) -> Result<(), String> {
    linux_notification::close_notification(state.inner(), &tag).await
}

#[cfg(target_os = "windows")]
#[tauri::command]
async fn close_reminder_notification(app: tauri::AppHandle, tag: String) -> Result<(), String> {
    remove_windows_toast(&app.config().identifier, &tag)
        .map_err(|error| windows_toast_error("Failed to close the toast", error))
}

#[cfg(target_os = "macos")]
const MENU_SETTINGS_ID: &str = "app_settings";
#[cfg(target_os = "macos")]
const MENU_QUIT_ID: &str = "app_quit";
#[cfg(target_os = "macos")]
const MENU_HELP_DOCS_ID: &str = "help_docs";
#[cfg(target_os = "macos")]
const MENU_HELP_ISSUES_ID: &str = "help_report_issue";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Serialize, Deserialize, Default)]
struct LegacyAppConfigJson {
    data_file_path: Option<String>,
    sync_path: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
struct AppConfigToml {
    #[serde(skip_serializing_if = "Option::is_none")]
    sync_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sync_path_bookmark: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sync_backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webdav_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webdav_username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webdav_password: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webdav_allow_insecure_http: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    webdav_allow_weak_fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cloud_allow_insecure_http: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    proxy_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dropbox_tokens: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    obsidian_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    external_calendars: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_key_openai: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_key_openai_compatible: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_key_anthropic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ai_key_gemini: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    email_capture_config: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    email_capture_password: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_api_enabled: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_api_port: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_api_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disable_hardware_acceleration: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    autostart_startup_flag_migrated: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dropbox_promotion_journal: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sync_cloud_provider: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    link_folder_bookmarks: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_enabled: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_allow_write: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_allow_archive: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_allow_delete: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_allow_attach_files: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_port: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_token: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    app_lock_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_lock_relock_delay_minutes: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DropboxCredentialStateFile {
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token_fallback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    promotion_journal: Option<String>,
    #[serde(default = "default_sync_backend_marker")]
    sync_backend_marker: String,
    #[serde(default = "default_sync_cloud_provider")]
    cloud_provider: String,
    #[serde(default = "default_sync_cloud_provider_authority")]
    cloud_provider_authority: String,
    #[serde(default)]
    generation: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    resolved_credential_handles: Vec<DropboxResolvedCredentialHandle>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DropboxResolvedCredentialHandle {
    handle_fingerprint: String,
    client_id: String,
    candidate_fingerprint: String,
    resolved_at_ms: i64,
}

fn default_sync_backend_marker() -> String {
    "off".to_string()
}

fn default_sync_cloud_provider() -> String {
    "selfhosted".to_string()
}

fn default_sync_cloud_provider_authority() -> String {
    "uninitialized".to_string()
}

impl Default for DropboxCredentialStateFile {
    fn default() -> Self {
        Self {
            version: DROPBOX_CREDENTIAL_STATE_VERSION,
            token_fallback: None,
            promotion_journal: None,
            sync_backend_marker: default_sync_backend_marker(),
            cloud_provider: default_sync_cloud_provider(),
            cloud_provider_authority: default_sync_cloud_provider_authority(),
            generation: 0,
            resolved_credential_handles: Vec::new(),
        }
    }
}

static DROPBOX_CREDENTIAL_STATE_MUTEX: Mutex<()> = Mutex::new(());

fn default_obsidian_scan_folders() -> Vec<String> {
    vec!["/".to_string()]
}

fn default_obsidian_new_task_format() -> String {
    "auto".to_string()
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ObsidianConfigPayload {
    vault_path: Option<String>,
    vault_name: String,
    #[serde(default = "default_obsidian_scan_folders")]
    scan_folders: Vec<String>,
    #[serde(default = "default_obsidian_inbox_file")]
    inbox_file: String,
    #[serde(default)]
    task_notes_include_archived: bool,
    #[serde(default)]
    required_inline_tag: String,
    #[serde(default)]
    dataview_metadata_enabled: bool,
    #[serde(default = "default_obsidian_new_task_format")]
    new_task_format: String,
    last_scanned_at: Option<String>,
    enabled: bool,
}

impl Default for ObsidianConfigPayload {
    fn default() -> Self {
        Self {
            vault_path: None,
            vault_name: String::new(),
            scan_folders: default_obsidian_scan_folders(),
            inbox_file: default_obsidian_inbox_file(),
            task_notes_include_archived: false,
            required_inline_tag: String::new(),
            dataview_metadata_enabled: false,
            new_task_format: default_obsidian_new_task_format(),
            last_scanned_at: None,
            enabled: false,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
struct ExternalCalendarSubscription {
    id: String,
    name: String,
    url: String,
    enabled: bool,
    color: Option<String>,
    #[serde(rename = "areaIds", skip_serializing_if = "Option::is_none")]
    area_ids: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExternalCalendarEventRecord {
    id: String,
    source_id: String,
    title: String,
    start: String,
    end: String,
    all_day: bool,
    description: Option<String>,
    location: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MacOsCalendarReadResult {
    permission: String,
    calendars: Vec<ExternalCalendarSubscription>,
    events: Vec<ExternalCalendarEventRecord>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MacOsCalendarPushTarget {
    id: String,
    name: String,
    source_name: Option<String>,
    color: Option<String>,
    is_mindwtr_dedicated: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MacOsCalendarEventPayload {
    calendar_id: String,
    title: String,
    start: String,
    end: String,
    start_date: Option<String>,
    end_date: Option<String>,
    all_day: bool,
    notes: Option<String>,
    location: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct MacOsCalendarEventWriteResult {
    #[serde(default)]
    ok: bool,
    event_id: Option<String>,
    error: Option<String>,
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn mindwtr_macos_calendar_permission_status_json() -> *mut c_char;
    fn mindwtr_macos_calendar_request_permission_json() -> *mut c_char;
    fn mindwtr_macos_calendar_events_json(
        range_start: *const c_char,
        range_end: *const c_char,
    ) -> *mut c_char;
    fn mindwtr_macos_writable_calendars_json() -> *mut c_char;
    fn mindwtr_macos_ensure_mindwtr_calendar_json(stored_calendar_id: *const c_char)
        -> *mut c_char;
    fn mindwtr_macos_create_calendar_event_json(event_json: *const c_char) -> *mut c_char;
    fn mindwtr_macos_update_calendar_event_json(
        event_id: *const c_char,
        event_json: *const c_char,
    ) -> *mut c_char;
    fn mindwtr_macos_delete_calendar_event_json(event_id: *const c_char) -> *mut c_char;
    fn mindwtr_macos_calendar_free_string(value: *mut c_char);
    fn mindwtr_macos_create_security_bookmark(path_cstr: *const c_char) -> *mut c_char;
    fn mindwtr_macos_resolve_security_bookmark(base64_cstr: *const c_char) -> *mut c_char;
    fn mindwtr_macos_free_bookmark_string(ptr: *mut c_char);
    fn mindwtr_macos_open_security_bookmark(
        base64_cstr: *const c_char,
        expected_path_cstr: *const c_char,
    ) -> i32;
    fn mindwtr_macos_make_quick_add_panel(ns_window: *mut std::ffi::c_void) -> bool;
    fn mindwtr_macos_present_quick_add_panel(ns_window: *mut std::ffi::c_void) -> bool;
    fn mindwtr_macos_set_title_bar_contents_hidden(
        ns_window: *mut std::ffi::c_void,
        hidden: bool,
    ) -> bool;
    fn mindwtr_macos_send_replacing_notification(
        title: *const c_char,
        body: *const c_char,
        identifier: *const c_char,
    ) -> *mut c_char;

    fn mindwtr_cloudkit_account_status() -> *mut c_char;
    fn mindwtr_cloudkit_ensure_zone() -> *mut c_char;
    fn mindwtr_cloudkit_ensure_subscription() -> *mut c_char;
    fn mindwtr_cloudkit_fetch_all_records(record_type: *const c_char) -> *mut c_char;
    fn mindwtr_cloudkit_fetch_changes(change_token_base64: *const c_char) -> *mut c_char;
    fn mindwtr_cloudkit_save_records(
        record_type: *const c_char,
        records_json: *const c_char,
        assume_new: bool,
    ) -> *mut c_char;
    fn mindwtr_cloudkit_save_attachment_asset(
        record_name: *const c_char,
        file_path: *const c_char,
        metadata_json: *const c_char,
    ) -> *mut c_char;
    fn mindwtr_cloudkit_fetch_attachment_asset(
        record_name: *const c_char,
        target_path: *const c_char,
    ) -> *mut c_char;
    fn mindwtr_cloudkit_delete_records(
        record_type: *const c_char,
        record_ids_json: *const c_char,
    ) -> *mut c_char;
    fn mindwtr_cloudkit_register_for_remote_notifications();
    fn mindwtr_cloudkit_consume_pending_remote_change() -> i32;
    fn mindwtr_cloudkit_free_string(ptr: *mut c_char);
}

#[derive(Debug, Serialize, Deserialize)]
struct LinuxDistroInfo {
    id: Option<String>,
    id_like: Vec<String>,
    arch: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
struct DropboxTokenBundle {
    client_id: String,
    access_token: String,
    refresh_token: String,
    expires_at: i64,
}

#[derive(Debug, Deserialize)]
struct DropboxTokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    error_description: Option<String>,
    error_summary: Option<String>,
}

struct QuickAddPending(Mutex<Option<String>>);
struct CloseRequestHandled(AtomicBool);
struct GlobalQuickAddShortcutState(Mutex<Option<String>>);

#[derive(Clone, Copy, Debug, Default)]
struct QuickAddFocusSnapshot {
    windows_hwnd: Option<isize>,
}

#[derive(Default)]
struct QuickAddFocusState(Mutex<QuickAddFocusSnapshot>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GlobalQuickAddShortcutApplyResult {
    shortcut: String,
    warning: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct QuickAddEventPayload {
    target: String,
}

fn default_global_quick_add_shortcut() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
    }
    #[cfg(not(target_os = "windows"))]
    {
        GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT
    }
}

fn is_quick_capture_link(arg: &str) -> bool {
    let arg = arg.trim();
    arg.strip_suffix('/')
        .unwrap_or(arg)
        .eq_ignore_ascii_case(QUICK_CAPTURE_URL)
}

fn record_quick_capture_link_opened(app: &tauri::AppHandle, launch: &str) {
    let diagnostic = format!(
        "Quick capture link opened Quick Add \
         extra.releaseCheck=v1.4.0/windows-widgets-board source=link launch={launch}"
    );
    append_native_log_line(app, &diagnostic);
}

fn launch_requests_quick_add<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| {
        arg.as_ref().eq_ignore_ascii_case(QUICK_ADD_CLI_FLAG) || is_quick_capture_link(arg.as_ref())
    })
}

#[derive(Debug, PartialEq, Eq)]
enum SecondInstanceRequest {
    WidgetQuickAdd,
    QuickAdd,
    QuickCaptureLink,
    Main,
}

fn second_instance_request(args: &[String]) -> SecondInstanceRequest {
    if launch_requests_widget_quick_add(args) {
        SecondInstanceRequest::WidgetQuickAdd
    } else if args.iter().any(|arg| is_quick_capture_link(arg)) {
        SecondInstanceRequest::QuickCaptureLink
    } else if launch_requests_quick_add(args) {
        SecondInstanceRequest::QuickAdd
    } else {
        SecondInstanceRequest::Main
    }
}

fn launch_requests_widget_quick_add<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| arg.as_ref().eq_ignore_ascii_case(WIDGET_QUICK_ADD_CLI_FLAG))
}

fn launch_requests_startup<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| arg.as_ref().eq_ignore_ascii_case(STARTUP_LAUNCH_CLI_FLAG))
}

fn should_suppress_initial_main_reveal(
    start_hidden: bool,
    initial_launch_requests_quick_add: bool,
) -> bool {
    start_hidden || initial_launch_requests_quick_add
}

#[cfg(any(target_os = "windows", test))]
fn with_windows_webview2_arguments(
    existing: Option<&str>,
    disable_hardware_acceleration: bool,
) -> String {
    let existing = existing.unwrap_or_default().trim();
    let mut passthrough: Vec<&str> = Vec::new();
    let mut disabled_features: Vec<&str> = Vec::new();
    for argument in existing.split_whitespace() {
        if let Some(values) = argument.strip_prefix(WEBVIEW2_DISABLE_FEATURES_PREFIX) {
            for value in values.split(',').map(str::trim).filter(|v| !v.is_empty()) {
                if !disabled_features.contains(&value) {
                    disabled_features.push(value);
                }
            }
            continue;
        }
        passthrough.push(argument);
    }
    for value in WEBVIEW2_WRY_DEFAULT_DISABLED_FEATURES {
        if !disabled_features.contains(&value) {
            disabled_features.push(value);
        }
    }

    let mut arguments: Vec<String> = vec![format!(
        "{WEBVIEW2_DISABLE_FEATURES_PREFIX}{}",
        disabled_features.join(",")
    )];
    arguments.extend(passthrough.iter().map(|value| (*value).to_string()));
    let mut appended = vec![WEBVIEW2_AUTOPLAY_ARG];
    appended.extend(WEBVIEW2_PHONE_HOME_ARGS);
    if disable_hardware_acceleration {
        appended.push(WEBVIEW2_DISABLE_GPU_ARG);
    }
    for argument in appended {
        if !passthrough.contains(&argument) {
            arguments.push(argument.to_string());
        }
    }

    arguments.join(" ")
}

fn bool_setting_enabled(value: Option<&str>) -> bool {
    value
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false)
}

fn hardware_acceleration_disabled(config: &AppConfigToml) -> bool {
    bool_setting_enabled(config.disable_hardware_acceleration.as_deref())
}

fn should_start_hidden(launched_via_startup: bool, tray_icon_available: bool) -> bool {
    launched_via_startup && tray_icon_available
}

fn resolve_tray_icon(handle: &tauri::AppHandle) -> Option<Image<'_>> {
    #[cfg(target_os = "macos")]
    let bytes = include_bytes!("../icons/tray-template.png").as_slice();
    #[cfg(not(target_os = "macos"))]
    let bytes = include_bytes!("../icons/tray.png").as_slice();
    Image::from_bytes(bytes)
        .ok()
        .or_else(|| handle.default_window_icon().cloned())
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn read_startup_disable_hardware_acceleration() -> bool {
    let config = read_config_toml(&get_device_config_path_for_startup());
    hardware_acceleration_disabled(&config)
}

#[cfg(target_os = "windows")]
fn configure_windows_webview2_browser_arguments(disable_hardware_acceleration: bool) {
    let existing = env::var(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS_ENV).ok();
    let arguments =
        with_windows_webview2_arguments(existing.as_deref(), disable_hardware_acceleration);
    env::set_var(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS_ENV, arguments);
}

#[cfg(any(target_os = "linux", test))]
fn is_nvidia_vendor_id(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("0x10de")
}

#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LinuxNvidiaGpuState {
    NotPrimaryProprietaryNvidia,
    NvidiaModernKmsReady {
        major_version: u32,
    },
    NvidiaNeedsDmabufFallback {
        modeset_enabled: bool,
        major_version: Option<u32>,
    },
}

#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LinuxWebkitDmabufDecision {
    set_disable_dmabuf: bool,
    outcome: &'static str,
    reason: &'static str,
    modeset: bool,
    nvidia_major: u32,
}

#[cfg(any(target_os = "linux", test))]
fn parse_nvidia_modeset_enabled(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.eq_ignore_ascii_case("y") || trimmed == "1"
}

#[cfg(any(target_os = "linux", test))]
fn parse_nvidia_driver_major(raw: &str) -> Option<u32> {
    raw.trim().split('.').next()?.trim().parse::<u32>().ok()
}

#[cfg(any(target_os = "linux", test))]
fn is_open_source_nvidia_kernel_driver(driver_name: &str) -> bool {
    driver_name.eq_ignore_ascii_case("nouveau")
        || driver_name.eq_ignore_ascii_case("nova")
        || driver_name.eq_ignore_ascii_case("nova_core")
}

#[cfg(any(target_os = "linux", test))]
fn linux_sysfs_has_proprietary_nvidia_gpu(root: &Path) -> bool {
    let Ok(entries) = fs::read_dir(root) else {
        return false;
    };
    let mut any_nvidia = false;
    let mut saw_primary_marker = false;
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let file_name = file_name.to_string_lossy();
        if !file_name.starts_with("card") || file_name.contains('-') {
            continue;
        }
        let device_dir = entry.path().join("device");
        let vendor = fs::read_to_string(device_dir.join("vendor")).unwrap_or_default();
        let open_source_driver = fs::read_link(device_dir.join("driver"))
            .ok()
            .and_then(|target| {
                target
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
            })
            .is_some_and(|name| is_open_source_nvidia_kernel_driver(&name));
        let is_nvidia = is_nvidia_vendor_id(&vendor) && !open_source_driver;
        any_nvidia |= is_nvidia;
        let boot_vga = fs::read_to_string(device_dir.join("boot_vga")).unwrap_or_default();
        let is_primary = boot_vga.trim() == "1";
        saw_primary_marker |= !boot_vga.trim().is_empty();
        if is_primary && is_nvidia {
            return true;
        }
    }
    !saw_primary_marker && any_nvidia
}

#[cfg(any(target_os = "linux", test))]
fn linux_sysfs_nvidia_gpu_state(
    drm_root: &Path,
    modeset_path: &Path,
    version_path: &Path,
) -> LinuxNvidiaGpuState {
    if !linux_sysfs_has_proprietary_nvidia_gpu(drm_root) {
        return LinuxNvidiaGpuState::NotPrimaryProprietaryNvidia;
    }
    let modeset_enabled = fs::read_to_string(modeset_path)
        .map(|value| parse_nvidia_modeset_enabled(&value))
        .unwrap_or(false);
    let major_version = fs::read_to_string(version_path)
        .ok()
        .and_then(|value| parse_nvidia_driver_major(&value));
    if modeset_enabled && major_version.is_some_and(|major| major >= MIN_NVIDIA_DMABUF_DRIVER_MAJOR)
    {
        return LinuxNvidiaGpuState::NvidiaModernKmsReady {
            major_version: major_version.unwrap_or(0),
        };
    }
    LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
        modeset_enabled,
        major_version,
    }
}

#[cfg(target_os = "linux")]
fn linux_nvidia_gpu_state() -> LinuxNvidiaGpuState {
    linux_sysfs_nvidia_gpu_state(
        Path::new("/sys/class/drm"),
        Path::new(NVIDIA_DRM_MODESET_PATH),
        Path::new(NVIDIA_DRIVER_VERSION_PATH),
    )
}

#[cfg(any(target_os = "linux", test))]
fn decide_linux_webkit_dmabuf(
    existing_disable_dmabuf: Option<&str>,
    enable_dmabuf_override: Option<&str>,
    disable_hardware_acceleration: bool,
    gpu_state: LinuxNvidiaGpuState,
) -> LinuxWebkitDmabufDecision {
    let (modeset, nvidia_major) = match gpu_state {
        LinuxNvidiaGpuState::NotPrimaryProprietaryNvidia => (false, 0),
        LinuxNvidiaGpuState::NvidiaModernKmsReady { major_version } => (true, major_version),
        LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
            modeset_enabled,
            major_version,
        } => (modeset_enabled, major_version.unwrap_or(0)),
    };
    if let Some(existing) = existing_disable_dmabuf {
        return LinuxWebkitDmabufDecision {
            set_disable_dmabuf: false,
            outcome: if bool_setting_enabled(Some(existing)) {
                "dmabuf-disabled"
            } else {
                "dmabuf-enabled"
            },
            reason: "webkit-env",
            modeset,
            nvidia_major,
        };
    }
    if disable_hardware_acceleration {
        return LinuxWebkitDmabufDecision {
            set_disable_dmabuf: true,
            outcome: "dmabuf-disabled",
            reason: "software-rendering",
            modeset,
            nvidia_major,
        };
    }
    if bool_setting_enabled(enable_dmabuf_override) {
        return LinuxWebkitDmabufDecision {
            set_disable_dmabuf: false,
            outcome: "dmabuf-enabled",
            reason: "mindwtr-env",
            modeset,
            nvidia_major,
        };
    }
    match gpu_state {
        LinuxNvidiaGpuState::NotPrimaryProprietaryNvidia => LinuxWebkitDmabufDecision {
            set_disable_dmabuf: false,
            outcome: "dmabuf-enabled",
            reason: "non-nvidia",
            modeset,
            nvidia_major,
        },
        LinuxNvidiaGpuState::NvidiaModernKmsReady { .. } => LinuxWebkitDmabufDecision {
            set_disable_dmabuf: false,
            outcome: "dmabuf-enabled",
            reason: "nvidia-kms-ready",
            modeset,
            nvidia_major,
        },
        LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
            modeset_enabled, ..
        } => LinuxWebkitDmabufDecision {
            set_disable_dmabuf: true,
            outcome: "dmabuf-disabled",
            reason: if !modeset_enabled {
                "nvidia-no-kms"
            } else {
                "nvidia-legacy-driver"
            },
            modeset,
            nvidia_major,
        },
    }
}

#[cfg(target_os = "linux")]
fn configure_linux_webkit_renderer(
    disable_hardware_acceleration: bool,
) -> LinuxWebkitDmabufDecision {
    let existing_disable_dmabuf = env::var(WEBKIT_DISABLE_DMABUF_RENDERER_ENV).ok();
    let enable_dmabuf_override = env::var(MINDWTR_WEBKIT_ENABLE_DMABUF_ENV).ok();
    let decision = decide_linux_webkit_dmabuf(
        existing_disable_dmabuf.as_deref(),
        enable_dmabuf_override.as_deref(),
        disable_hardware_acceleration,
        linux_nvidia_gpu_state(),
    );
    if decision.set_disable_dmabuf {
        env::set_var(
            WEBKIT_DISABLE_DMABUF_RENDERER_ENV,
            WEBKIT_DISABLE_DMABUF_RENDERER_VALUE,
        );
    }
    if disable_hardware_acceleration && env::var(WEBKIT_DISABLE_COMPOSITING_MODE_ENV).is_err() {
        env::set_var(
            WEBKIT_DISABLE_COMPOSITING_MODE_ENV,
            WEBKIT_DISABLE_COMPOSITING_MODE_VALUE,
        );
    }
    decision
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopRenderingConfig {
    disable_hardware_acceleration: bool,
}

fn desktop_rendering_config_from(config: &AppConfigToml) -> DesktopRenderingConfig {
    DesktopRenderingConfig {
        disable_hardware_acceleration: hardware_acceleration_disabled(config),
    }
}

#[tauri::command(async)]
fn get_desktop_rendering_config(app: tauri::AppHandle) -> DesktopRenderingConfig {
    desktop_rendering_config_from(&read_config(&app))
}

#[tauri::command(async)]
fn set_desktop_rendering_config(
    app: tauri::AppHandle,
    disable_hardware_acceleration: bool,
) -> Result<DesktopRenderingConfig, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let mut config = crate::config::read_config_for_update(&app)?;
    config.disable_hardware_acceleration = Some(
        if disable_hardware_acceleration {
            "true"
        } else {
            "false"
        }
        .to_string(),
    );
    let config_path = get_config_path(&app);
    let secrets_path = get_secrets_path(&app);
    write_config_files(&config_path, &secrets_path, &config)?;
    Ok(desktop_rendering_config_from(&config))
}

#[cfg(target_os = "linux")]
struct FlatpakInstanceListener {
    listener: UnixListener,
    socket_path: PathBuf,
}

#[cfg(target_os = "linux")]
struct FlatpakInstanceSocketCleanup(PathBuf);

#[cfg(target_os = "linux")]
impl Drop for FlatpakInstanceSocketCleanup {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(target_os = "linux")]
fn flatpak_runtime_dir() -> PathBuf {
    env::var_os("XDG_RUNTIME_DIR")
        .and_then(|value| {
            if value.as_os_str().is_empty() {
                None
            } else {
                Some(PathBuf::from(value))
            }
        })
        .unwrap_or_else(env::temp_dir)
}

#[cfg(target_os = "linux")]
fn flatpak_app_runtime_dir(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(APP_NAME)
}

#[cfg(target_os = "linux")]
fn flatpak_instance_socket_path(runtime_dir: &Path) -> PathBuf {
    flatpak_app_runtime_dir(runtime_dir).join(FLATPAK_INSTANCE_SOCKET_FILE_NAME)
}

#[cfg(target_os = "linux")]
fn tray_icon_temp_dir(app_cache_dir: &Path) -> PathBuf {
    app_cache_dir.join(TRAY_ICON_DIR_NAME)
}

#[cfg(target_os = "linux")]
fn flatpak_instance_request<I, S>(args: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let args: Vec<String> = args
        .into_iter()
        .map(|arg| arg.as_ref().to_owned())
        .collect();
    if args.len() == 2 && args[1].len() <= 4096 {
        if let Ok(url) = reqwest::Url::parse(&args[1]) {
            if url.scheme() == "mindwtr" {
                return args[1].clone();
            }
        }
    }
    if launch_requests_quick_add(args.iter()) {
        FLATPAK_INSTANCE_REQUEST_QUICK_ADD.to_owned()
    } else {
        FLATPAK_INSTANCE_REQUEST_SHOW.to_owned()
    }
}

#[cfg(target_os = "linux")]
fn notify_existing_flatpak_instance(socket_path: &Path, args: &[String]) -> io::Result<()> {
    let mut stream = UnixStream::connect(socket_path)?;
    stream.write_all(flatpak_instance_request(args.iter()).as_bytes())?;
    stream.flush()
}

#[cfg(target_os = "linux")]
fn bind_flatpak_instance_listener(args: &[String]) -> io::Result<FlatpakInstanceListener> {
    let runtime_dir = flatpak_runtime_dir();
    let socket_path = flatpak_instance_socket_path(&runtime_dir);
    if let Some(parent) = socket_path.parent() {
        fs::create_dir_all(parent)?;
    }

    if socket_path.exists() {
        match notify_existing_flatpak_instance(&socket_path, args) {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                log::warn!("Removing stale Flatpak instance socket after notify failed: {error}");
                let _ = fs::remove_file(&socket_path);
            }
        }
    }

    match UnixListener::bind(&socket_path) {
        Ok(listener) => Ok(FlatpakInstanceListener {
            listener,
            socket_path,
        }),
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
            if notify_existing_flatpak_instance(&socket_path, args).is_ok() {
                std::process::exit(0);
            }
            Err(error)
        }
        Err(error) => Err(error),
    }
}

#[cfg(target_os = "linux")]
fn prepare_flatpak_instance_listener(args: &[String]) -> Option<FlatpakInstanceListener> {
    if !is_flatpak() {
        return None;
    }

    match bind_flatpak_instance_listener(args) {
        Ok(listener) => Some(listener),
        Err(error) => {
            log::warn!("Failed to prepare Flatpak single-instance fallback: {error}");
            None
        }
    }
}

#[cfg(target_os = "linux")]
fn handle_flatpak_instance_request(app: &tauri::AppHandle, request: &str) {
    if request.trim().eq_ignore_ascii_case("quick-add") {
        show_quick_add_window(app);
    } else {
        app.deep_link()
            .handle_cli_arguments(["mindwtr", request].into_iter());
        show_main(app);
    }
}

#[cfg(target_os = "linux")]
fn run_flatpak_instance_listener(app: tauri::AppHandle, listener: UnixListener) {
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let mut request = String::new();
                if let Err(error) = stream.take(4097).read_to_string(&mut request) {
                    log::warn!("Failed to read Flatpak instance request: {error}");
                    continue;
                }
                if request.len() <= 4096 {
                    handle_flatpak_instance_request(&app, &request);
                }
            }
            Err(error) => {
                log::warn!("Flatpak instance listener stopped: {error}");
                break;
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn start_flatpak_instance_listener(
    app: &tauri::AppHandle,
    flatpak_instance_listener: FlatpakInstanceListener,
) {
    let FlatpakInstanceListener {
        listener,
        socket_path,
    } = flatpak_instance_listener;
    let app_for_thread = app.clone();
    let cleanup_path = socket_path.clone();

    match std::thread::Builder::new()
        .name("flatpak-instance-listener".to_string())
        .spawn(move || run_flatpak_instance_listener(app_for_thread, listener))
    {
        Ok(_) => {
            let _ = app.manage(FlatpakInstanceSocketCleanup(cleanup_path));
        }
        Err(error) => {
            log::warn!("Failed to start Flatpak instance listener: {error}");
            let _ = fs::remove_file(cleanup_path);
        }
    }
}

#[cfg(target_os = "linux")]
fn normalize_spellcheck_language(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_codeset = trimmed.split('.').next().unwrap_or(trimmed);
    let without_modifier = without_codeset
        .split('@')
        .next()
        .unwrap_or(without_codeset)
        .trim()
        .replace('-', "_");
    if without_modifier.is_empty()
        || without_modifier.eq_ignore_ascii_case("c")
        || without_modifier.eq_ignore_ascii_case("posix")
    {
        return None;
    }
    Some(without_modifier)
}

#[cfg(target_os = "linux")]
fn push_spellcheck_language(languages: &mut Vec<String>, language: String) {
    if !languages.iter().any(|existing| existing == &language) {
        languages.push(language);
    }
}

#[cfg(target_os = "linux")]
fn collect_spellcheck_languages(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut languages = Vec::new();
    for value in values {
        for raw_language in value.split(':') {
            let Some(language) = normalize_spellcheck_language(raw_language) else {
                continue;
            };
            push_spellcheck_language(&mut languages, language.clone());
            if let Some((base_language, _region)) = language.split_once('_') {
                push_spellcheck_language(&mut languages, base_language.to_string());
            }
        }
    }
    if languages.is_empty() {
        languages.push("en_US".to_string());
        languages.push("en".to_string());
    }
    languages
}

#[cfg(target_os = "linux")]
fn linux_spellcheck_languages() -> Vec<String> {
    collect_spellcheck_languages(
        ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"]
            .into_iter()
            .filter_map(|key| env::var(key).ok()),
    )
}

#[cfg(target_os = "linux")]
fn enable_desktop_spellcheck(window: &tauri::WebviewWindow) {
    let languages = linux_spellcheck_languages();
    if let Err(error) = window.with_webview(move |webview| {
        use webkit2gtk::{WebContextExt, WebViewExt};

        let Some(context) = webview.inner().context() else {
            return;
        };
        let language_refs = languages.iter().map(String::as_str).collect::<Vec<_>>();
        context.set_spell_checking_languages(&language_refs);
        context.set_spell_checking_enabled(true);
    }) {
        log::warn!("Failed to enable WebKit spell checking: {error}");
    }
}

#[cfg(not(target_os = "linux"))]
fn enable_desktop_spellcheck(_window: &tauri::WebviewWindow) {}

#[cfg(target_os = "linux")]
pub(crate) fn allow_webview_clipboard_read(window: &tauri::WebviewWindow) {
    if let Err(error) = window.with_webview(|webview| {
        use webkit2gtk::glib::prelude::ObjectExt;
        use webkit2gtk::{PermissionRequestExt, WebViewExt};

        webview
            .inner()
            .connect_permission_request(|_view, request| {
                if request.type_().name() == "WebKitClipboardPermissionRequest" {
                    request.allow();
                    return true;
                }
                false
            });
    }) {
        log::warn!("Failed to install WebKit clipboard permission handler: {error}");
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn allow_webview_clipboard_read(_window: &tauri::WebviewWindow) {}

#[cfg(target_os = "macos")]
extern "C" {
    fn mindwtr_macos_install_renderer_recovery(
        webview: *mut std::ffi::c_void,
        window_kind: i32,
        callback: extern "C" fn(i32, i32),
    ) -> bool;
}

#[cfg(target_os = "macos")]
extern "C" fn renderer_recovery_event(window_kind: i32, event: i32) {
    let window = match window_kind {
        0 => "main",
        1 => "quick-add",
        _ => return,
    };
    let outcome = match event {
        0 => "installed",
        1 => "auto-reload-started",
        2 => "reload-finished",
        3 => "reload-unavailable",
        4 => "manual-reload-required",
        5 => "manual-reload-started",
        6 => "fallback-dismissed",
        7 => "reload-failed",
        8 => "fallback-unavailable",
        9 => "install-unavailable",
        _ => return,
    };
    let Some(app) = RENDERER_RECOVERY_APP.get() else {
        return;
    };
    let line = serde_json::json!({
        "ts": OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap_or_default(),
        "level": if event == 2 || event == 0 { "info" } else { "warn" },
        "scope": "webkit",
        "message": "WebKit renderer recovery",
        "context": {
            "source": "native",
            "releaseCheck": "v1.3.4/webkit-renderer-recovery",
            "window": window,
            "outcome": outcome,
        },
    });
    if let Err(error) = append_log_line(app.clone(), format!("{line}\n")) {
        log::warn!("WebKit renderer recovery diagnostic write failed: {error}");
    }
    if event == 0 || event == 2 {
        log::info!(
            "WebKit renderer recovery window={window} outcome={outcome} extra.releaseCheck=v1.3.4/webkit-renderer-recovery"
        );
    } else {
        log::warn!(
            "WebKit renderer recovery window={window} outcome={outcome} extra.releaseCheck=v1.3.4/webkit-renderer-recovery"
        );
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn install_renderer_recovery(window: &tauri::WebviewWindow) {
    let window_kind = if window.label() == QUICK_ADD_WINDOW_LABEL {
        1
    } else {
        0
    };
    if window
        .with_webview(move |webview| {
            if !unsafe {
                mindwtr_macos_install_renderer_recovery(
                    webview.inner(),
                    window_kind,
                    renderer_recovery_event,
                )
            } {
                renderer_recovery_event(window_kind, 9);
            }
        })
        .is_err()
    {
        renderer_recovery_event(window_kind, 9);
    }
}

#[cfg(any(target_os = "linux", test))]
const RENDERER_CRASH_LOOP_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

#[cfg(any(target_os = "linux", test))]
fn should_reload_renderer_automatically(since_last_crash: Option<std::time::Duration>) -> bool {
    since_last_crash.map_or(true, |elapsed| elapsed >= RENDERER_CRASH_LOOP_WINDOW)
}

#[cfg(target_os = "linux")]
fn ask_to_reload_renderer(view: &webkit2gtk::WebView, on_answer: impl Fn(bool) + 'static) {
    use gtk::prelude::*;

    let parent = view
        .toplevel()
        .and_then(|toplevel| toplevel.downcast::<gtk::Window>().ok());
    let dialog = gtk::MessageDialog::new(
        parent.as_ref(),
        gtk::DialogFlags::MODAL,
        gtk::MessageType::Warning,
        gtk::ButtonsType::None,
        "Mindwtr's display stopped unexpectedly",
    );
    dialog.set_secondary_text(Some("Saved data is retained. Edits not saved before the interruption may be lost. Reload this window to try again; an interrupted File Sync may need an app restart."));
    dialog.add_button("Later", gtk::ResponseType::Cancel);
    dialog.add_button("Reload Window", gtk::ResponseType::Accept);
    dialog.set_default_response(gtk::ResponseType::Accept);
    dialog.connect_response(move |dialog, response| {
        unsafe { dialog.destroy() };
        on_answer(response == gtk::ResponseType::Accept);
    });
    dialog.show();
}

#[cfg(target_os = "linux")]
pub(crate) fn install_renderer_recovery(window: &tauri::WebviewWindow) {
    use std::{cell::Cell, rc::Rc, time::Instant};

    let window_name = if window.label() == QUICK_ADD_WINDOW_LABEL {
        "quick-add"
    } else {
        "main"
    };
    if let Err(error) = window.with_webview(move |webview| {
        use gtk::prelude::WidgetExt;
        use webkit2gtk::WebViewExt;

        let record = move |outcome: &str| {
            log::warn!(
                "WebKit renderer recovery window={window_name} outcome={outcome} extra.releaseCheck=v1.4.2/linux-renderer-recovery"
            );
        };
        let view = webview.inner();
        let reloading = Rc::new(Cell::new(false));

        let finished_reload = reloading.clone();
        view.connect_load_changed(move |_view, event| {
            if event == webkit2gtk::LoadEvent::Finished && finished_reload.replace(false) {
                record("reload-finished");
            }
        });

        let last_crash = Cell::new(None::<Instant>);
        view.connect_web_process_terminated(move |view, _reason| {
            let since_last_crash = last_crash
                .replace(Some(Instant::now()))
                .map(|crash| crash.elapsed());
            let view_to_reload = view.clone();
            let started_reload = reloading.clone();
            let reload = move |outcome: &str| {
                record(outcome);
                started_reload.set(true);
                view_to_reload.reload();
            };
            if should_reload_renderer_automatically(since_last_crash) {
                reload("auto-reload-started");
                return;
            }
            if !view.toplevel().is_some_and(|toplevel| toplevel.is_visible()) {
                record("hidden-reload-delayed");
                gtk::glib::timeout_add_local_once(RENDERER_CRASH_LOOP_WINDOW, move || {
                    reload("auto-reload-started");
                });
                return;
            }
            record("manual-reload-required");
            ask_to_reload_renderer(view, move |accepted| {
                if accepted {
                    reload("manual-reload-started");
                } else {
                    record("fallback-dismissed");
                }
            });
        });
    }) {
        log::warn!("Failed to install WebKit renderer recovery: {error}");
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn install_renderer_recovery(_window: &tauri::WebviewWindow) {}

pub(crate) fn app_context() -> tauri::Context {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if windows_widget::launch_requests_widgets_board_provider(env::args()) {
        #[cfg(target_os = "windows")]
        windows_widget::serve_widgets_board_provider();
        return;
    }
    workspaces::remember_launch_environment();
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let disable_hardware_acceleration = read_startup_disable_hardware_acceleration();
    #[cfg(target_os = "windows")]
    configure_windows_webview2_browser_arguments(disable_hardware_acceleration);
    #[cfg(target_os = "linux")]
    let linux_webkit_decision = configure_linux_webkit_renderer(disable_hardware_acceleration);

    let launch_args = env::args().collect::<Vec<_>>();
    if data_folder_window::run_if_needed(launch_requests_startup(launch_args.iter())) {
        return;
    }
    let initial_launch_requests_widget_quick_add =
        launch_requests_widget_quick_add(launch_args.iter());
    let initial_launch_requests_quick_add =
        initial_launch_requests_widget_quick_add || launch_requests_quick_add(launch_args.iter());
    let initial_launch_opens_quick_capture_link =
        launch_args.iter().any(|arg| is_quick_capture_link(arg));
    let initial_launch_requests_startup = launch_requests_startup(launch_args.iter());
    #[cfg(target_os = "linux")]
    let flatpak_instance_listener = prepare_flatpak_instance_listener(&launch_args);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(
            |app, args, _cwd| match second_instance_request(&args) {
                SecondInstanceRequest::WidgetQuickAdd => show_macos_widget_quick_add_window(app),
                SecondInstanceRequest::QuickAdd => show_quick_add_window(app),
                SecondInstanceRequest::QuickCaptureLink => {}
                SecondInstanceRequest::Main => show_main(app),
            },
        ))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(workspaces::init_script_plugin())
        .manage(QuickAddPending(Mutex::new(None)))
        .manage(CloseRequestHandled(AtomicBool::new(false)))
        .manage(QuitRequests::default())
        .manage(GlobalQuickAddShortcutState(Mutex::new(None)))
        .manage(QuickAddFocusState::default())
        .manage(MainWindowReveal::default())
        .manage(LocalApiServerState::default())
        .manage(McpServerState::default())
        .manage(DropboxStagedCredentialState::default())
        .manage(FileSyncLeaseState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Mindwtr")
                .args([STARTUP_LAUNCH_CLI_FLAG])
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|handle| {
            let menu = Menu::default(handle)?;
            if let Some(app_submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                let settings_item =
                    MenuItem::with_id(handle, MENU_SETTINGS_ID, "Settings…", true, Some("Cmd+,"))?;
                app_submenu.insert(&settings_item, 2)?;
                if let Some(system_quit_item) = app_submenu.items()?.last() {
                    app_submenu.remove(system_quit_item)?;
                }
                app_submenu.append(&MenuItem::with_id(
                    handle,
                    MENU_QUIT_ID,
                    "Quit Mindwtr",
                    true,
                    Some("Cmd+Q"),
                )?)?;
            }
            if let Some(help_submenu) = menu
                .get(HELP_SUBMENU_ID)
                .and_then(|item| item.as_submenu().cloned())
            {
                let docs_item = MenuItem::with_id(
                    handle,
                    MENU_HELP_DOCS_ID,
                    "Mindwtr Help",
                    true,
                    None::<&str>,
                )?;
                let issues_item = MenuItem::with_id(
                    handle,
                    MENU_HELP_ISSUES_ID,
                    "Report an Issue",
                    true,
                    None::<&str>,
                )?;
                help_submenu.append_items(&[&docs_item, &issues_item])?;
                let _ = help_submenu.set_as_help_menu_for_nsapp();
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SETTINGS_ID => {
                show_main(app);
                let _ = app.emit_to("main", "open-settings", ());
            }
            MENU_QUIT_ID => request_quit(app),
            MENU_HELP_DOCS_ID => {
                let _ = open::that_detached("https://github.com/dongdongbh/Mindwtr#readme");
            }
            MENU_HELP_ISSUES_ID => {
                let _ = open::that_detached("https://github.com/dongdongbh/Mindwtr/issues");
            }
            _ => {}
        });
    builder
        .on_page_load(|webview, payload| {
            let lease_state = webview.app_handle().state::<FileSyncLeaseState>();
            if let Err(error) = release_file_sync_leases_for_page_load(
                &lease_state,
                webview.label(),
                payload.event(),
            ) {
                log::warn!(
                    "Failed to release File Sync leases for reloaded page {}: {error}",
                    webview.label()
                );
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(_)) {
                app_lock::focus_changed(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let lease_state = window.app_handle().state::<FileSyncLeaseState>();
                if let Err(error) =
                    release_file_sync_leases_for_window(&lease_state, window.label())
                {
                    log::warn!(
                        "Failed to release File Sync leases for destroyed window {}: {error}",
                        window.label()
                    );
                }
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() == QUICK_ADD_WINDOW_LABEL {
                    let _ = hide_quick_add_window_for_app(window.app_handle());
                    return;
                }
                append_native_log_line(
                    window.app_handle(),
                    "Close trace: native main-window close request received",
                );


                crate::window_state::save(window.app_handle());
                window
                    .app_handle()
                    .state::<CloseRequestHandled>()
                    .0
                    .store(false, Ordering::SeqCst);
                let emit_ok = window.emit("close-requested", ()).is_ok();
                append_native_log_line(
                    window.app_handle(),
                    if emit_ok {
                        "Close trace: native close-requested event emitted"
                    } else {
                        "Close trace: native close-requested event emission failed"
                    },
                );
                if !emit_ok {
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                } else {
                    let handle = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_secs(5));
                        if handle
                            .state::<CloseRequestHandled>()
                            .0
                            .load(Ordering::SeqCst)
                        {
                            return;
                        }
                        append_native_log_line(
                            &handle,
                            "Close trace: native close fallback timed out waiting for acknowledgement",
                        );


                        let reveal = handle.clone();
                        let _ = handle.run_on_main_thread(move || {
                            if let Some(w) = reveal.get_webview_window("main") {
                                if !w.is_visible().unwrap_or(true) {


                                    show_main(&reveal);
                                }
                                let _ = w.set_focus();
                            }
                        });
                    });
                }
            }
        })
        .setup(move |app| {
            let diagnostics_enabled = diagnostics_enabled();
            let plugin_logger = if cfg!(debug_assertions) || diagnostics_enabled {
                let (plugin, _, logger) = tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .split(app.handle())?;
                app.handle().plugin(plugin)?;
                Some(logger)
            } else {
                None
            };
            crate::logging::install_release_check_forwarder(app.handle(), plugin_logger);

            #[cfg(target_os = "linux")]
            log::info!(
                "Linux WebKit renderer configured extra.releaseCheck=v1.4.0/linux-webkit-dmabuf outcome={} reason={} modeset={} nvidiaMajor={}",
                linux_webkit_decision.outcome,
                linux_webkit_decision.reason,
                linux_webkit_decision.modeset,
                linux_webkit_decision.nvidia_major
            );


            #[cfg(target_os = "linux")]
            let package_registers_links = std::env::var_os("MINDWTR_SKIP_LINK_REGISTRATION")
                .is_some_and(|value| !value.is_empty() && value != "0");
            #[cfg(target_os = "windows")]
            let package_registers_links = false;
            #[cfg(target_os = "linux")]
            if package_registers_links && !is_flatpak() {
                let diagnostic = format!(
                    "Linux task link handler left to the package extra.releaseCheck=v1.3.8/linux-link-registration-opt-out outcome=skipped"
                );
                append_native_log_line(app.handle(), &diagnostic);
            }
            #[cfg(any(target_os = "linux", target_os = "windows"))]
            if !is_flatpak() && !package_registers_links {
                let registered = app.deep_link().register_all();
                #[cfg(target_os = "linux")]
                let corrected = linux_deep_link::correct_registered_handler(app);
                #[cfg(target_os = "windows")]
                let corrected: Result<(), std::io::Error> = Ok(());
                if registered.is_err() || corrected.is_err() {
                    log::warn!("Task link protocol registration unavailable");
                }
                #[cfg(target_os = "linux")]
                {
                    let outcome = if registered.is_ok() && corrected.is_ok() {
                        "registered"
                    } else {
                        "unavailable"
                    };
                    let diagnostic = format!(
                        "Linux task link handler checked extra.releaseCheck=v1.3.7/linux-task-link-launcher outcome={outcome}"
                    );


                    append_native_log_line(app.handle(), &diagnostic);
                }
            }
            let link_app = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                if event
                    .urls()
                    .iter()
                    .any(|url| is_quick_capture_link(url.as_str()))
                {
                    record_quick_capture_link_opened(&link_app, "running");
                    show_quick_add_window(&link_app);
                } else {
                    show_main(&link_app);
                }
            });
            #[cfg(target_os = "macos")]
            let _ = RENDERER_RECOVERY_APP.set(app.handle().clone());
            data_folder_window::after_start(app.handle());
            ensure_data_file(&app.handle()).ok();


            #[cfg(target_os = "windows")]
            if let Ok(arguments) = env::var(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS_ENV) {
                append_native_log_line(
                    &app.handle(),
                    &format!("WebView2 merged browser arguments: {arguments}"),
                );
            }

            match recover_dropbox_credentials_on_startup(&app.handle()) {
                Ok(DropboxStartupRecoveryOutcome::Ready) => {}
                Ok(DropboxStartupRecoveryOutcome::SyncDisabled { warning }) => {
                    log::error!(
                        "Dropbox credential recovery required fail-closed containment: {warning}"
                    );
                    append_native_log_line(
                        &app.handle(),
                        &format!(
                            "Dropbox credential recovery required fail-closed containment: {warning}"
                        ),
                    );
                }
                Err(error) => {


                    log::error!("Dropbox credential recovery could not be contained: {error}");
                    append_native_log_line(
                        &app.handle(),
                        &format!(
                            "Startup aborted: Dropbox credential recovery could not be contained: {error}"
                        ),
                    );
                    return Err(std::io::Error::new(std::io::ErrorKind::Other, error).into());
                }
            }

            #[cfg(target_os = "windows")]
            install::configure_store_attachment_access(app.handle());

            let config = read_config_without_password_store(app.handle());


            autostart::migrate_autostart_entry_if_pending(&app.handle());


            let tray_icon_available = resolve_tray_icon(&app.handle()).is_some();
            let start_hidden =
                should_start_hidden(initial_launch_requests_startup, tray_icon_available);
            if should_suppress_initial_main_reveal(
                start_hidden,
                initial_launch_requests_quick_add,
            ) {


                app.state::<MainWindowReveal>().suppress();
            }
            if start_hidden {


                let _ = crate::platform::apply_macos_activation_policy(&app.handle(), true);
            }


            let handle = app.handle();
            let shortcut_state = app.state::<GlobalQuickAddShortcutState>();
            let default_shortcut = if cfg!(target_os = "linux") && is_flatpak() {
                GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
            } else {
                default_global_quick_add_shortcut()
            };
            if let Err(error) =
                apply_global_quick_add_shortcut(&handle, &shortcut_state, Some(default_shortcut))
            {
                log::warn!("Failed to register global quick add shortcut: {error}");
            }


            {
                let main_window_config = app
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|window| window.label == "main")
                    .cloned()
                    .ok_or("main window config missing")?;


                let mut main_window_builder =
                    tauri::WebviewWindowBuilder::from_config(app.handle(), &main_window_config)?
                        .enable_clipboard_access();
                if let Some(webview_dir) = crate::storage::portable_webview_data_dir() {
                    let _ = std::fs::create_dir_all(&webview_dir);
                    main_window_builder = main_window_builder.data_directory(webview_dir);
                }


                main_window_builder = main_window_builder.visible(false);
                if let Some(title) = workspaces::window_title() {
                    main_window_builder = main_window_builder.title(title);
                }
                let main_window = main_window_builder.build()?;
                install_renderer_recovery(&main_window);
                crate::window_state::restore(&main_window);
                reveal_main_window_after_timeout(&app.handle());
            }


            crate::external_link::keep_always_open_list_from_page(&app.handle());

            if crate::storage::is_portable_mode() {


                expand_tauri_fs_scope(
                    &app.handle(),
                    &crate::storage::get_device_data_dir(&app.handle()),
                );
            }

            {
                #[cfg(target_os = "macos")]
                if let Some(ref bookmark) = config.sync_path_bookmark {
                    if let Some(resolved) = resolve_sync_path_bookmark(bookmark) {
                        expand_tauri_fs_scope(&app.handle(), &resolved);
                    }
                }

                if let Some(ref sp) = config.sync_path {
                    let p = PathBuf::from(sp);
                    if p.exists() {
                        expand_tauri_fs_scope(&app.handle(), &p);
                    }
                }


                if let Some(ref raw_obsidian) = config.obsidian_config {
                    #[derive(serde::Deserialize, Default)]
                    struct VaultPathOnly {
                        vault_path: Option<String>,
                    }
                    if let Ok(parsed) = serde_json::from_str::<VaultPathOnly>(raw_obsidian) {
                        if let Some(vp) = parsed.vault_path {
                            let p = PathBuf::from(vp.trim());
                            if p.exists() {
                                expand_tauri_fs_scope(&app.handle(), &p);
                            }
                        }
                    }
                }
            }

            let is_flatpak_install = cfg!(target_os = "linux") && is_flatpak();
            if let Some(window) = app.get_webview_window("main") {
                enable_desktop_spellcheck(&window);
                allow_webview_clipboard_read(&window);


                #[cfg(target_os = "linux")]
                if let Ok(icon) = Image::from_bytes(include_bytes!("../icons/128x128.png")) {
                    let _ = window.set_icon(icon);
                }
                if cfg!(target_os = "linux") && is_niri_session() {
                    let _ = window.set_decorations(false);
                }
                if diagnostics_enabled {
                    let _ = window.eval("window.__MINDWTR_DIAGNOSTICS__ = true;");
                    #[cfg(any(debug_assertions, feature = "diagnostics"))]
                    {
                        let _ = window.open_devtools();
                    }
                }
                if is_flatpak_install {
                    let _ = window.eval("window.__MINDWTR_FLATPAK__ = true;");
                } else if cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some() {
                    let _ = window.eval("window.__MINDWTR_WAYLAND__ = true;");
                }
            }

            let handle = app.handle();
            #[cfg(target_os = "linux")]
            if let Some(listener) = flatpak_instance_listener {
                start_flatpak_instance_listener(&handle, listener);
            }
            app_lock::init(&handle);
            if let Err(error) = create_quick_add_window(&handle) {
                log::warn!("{error}");
            }
            macos_widget::install_macos_widget_capture_listener(&handle);
            let tray_init_result: tauri::Result<()> = (|| {
                let tray_menu =
                    build_tray_menu(handle, "Quick Add", "Show Mindwtr", None, "Quit")?;

                let tray_icon = resolve_tray_icon(handle);

                if let Some(tray_icon) = tray_icon {
                    let mut tray_builder = TrayIconBuilder::with_id("main")
                        .icon(tray_icon)
                        .menu(&tray_menu)
                        .show_menu_on_left_click(false);

                    #[cfg(target_os = "macos")]
                    {
                        tray_builder = tray_builder.icon_as_template(true);
                    }


                    #[cfg(target_os = "linux")]
                    {
                        match handle.path().app_cache_dir() {
                            Ok(app_cache_dir) => {
                                let tray_icon_temp_dir = tray_icon_temp_dir(&app_cache_dir);
                                if let Err(error) = fs::create_dir_all(&tray_icon_temp_dir) {
                                    log::warn!(
                                        "Failed to prepare tray icon directory: {error}"
                                    );
                                } else {
                                    tray_builder = tray_builder.temp_dir_path(tray_icon_temp_dir);
                                }
                            }
                            Err(error) => {
                                log::warn!(
                                    "Failed to resolve tray icon cache directory: {error}"
                                );
                            }
                        }
                    }
                    let _ = tray_builder
                        .on_menu_event(move |app, event| match event.id().as_ref() {
                            "quick_add" => {
                                show_quick_add_window(app);
                            }
                            "show" => {
                                show_main(app);
                            }
                            "lock" => {
                                app_lock::engage_from_tray(app);
                            }
                            "quit" => {
                                request_quit(app);
                            }
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button,
                                button_state,
                                ..
                            } = event
                            {
                                if button == MouseButton::Left
                                    && button_state == MouseButtonState::Up
                                {
                                    show_main(tray.app_handle());
                                }
                            }
                        })
                        .build(handle)?;
                } else {
                    log::warn!("No tray icon available; skipping tray initialization.");
                }

                Ok(())
            })();

            if let Err(error) = tray_init_result {
                log::warn!("Failed to initialize tray support: {error}");
                if start_hidden {


                    show_main(&handle);
                }
            }

            if initial_launch_requests_quick_add {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                }
                if initial_launch_requests_widget_quick_add {
                    show_macos_widget_quick_add_window(&handle);
                } else {
                    if initial_launch_opens_quick_capture_link {
                        record_quick_capture_link_opened(&handle, "cold");
                    }
                    show_quick_add_window(&handle);
                }
            }

            {
                let local_api_state = app.state::<LocalApiServerState>();
                start_configured_local_api_server(&handle, &local_api_state);
            }

            #[cfg(target_os = "linux")]
            ui::start_portal_theme_watcher(app.handle().clone());
            #[cfg(target_os = "macos")]
            log::info!(
                "macOS native startup reached after runtime loading extra.releaseCheck=v1.3.0/macos-swift-runtime"
            );


            crate::storage_layout::log_layout_migration();
            crate::workspaces::log_workspace_opened(&handle);


            let mcp_app = handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = mcp_app.state::<McpServerState>();
                let local_api = mcp_app.state::<LocalApiServerState>();
                start_configured_mcp_server(&mcp_app, &state, &local_api);
            });
            Ok(())
        })
        .manage(AudioRecorderState::default())
        .manage(LinuxNotificationState::default())
        .manage(ObsidianWatcherState::default())
        .invoke_handler(tauri::generate_handler![
            notify_ui_ready,
            crate::external_link::open_external_link_after_question,
            crate::external_link::list_always_open_link_types,
            crate::external_link::reset_always_open_link_types,
            set_window_decorations,
            list_system_fonts,
            check_microsoft_store_update,
            get_data,
            crate::storage::is_database_damaged,
            read_sync_encryption_trusted_local,
            remove_unreferenced_managed_attachment,
            read_data_json,
            save_data,
            save_task,
            create_data_snapshot,
            list_data_snapshots,
            read_data_snapshot,
            query_tasks,
            search_fts,
            get_data_path_cmd,
            get_db_path_cmd,
            get_sqlite_data_version,
            acknowledge_close_request,
            acknowledge_quit_request,
            show_main_window,
            get_ai_key,
            set_ai_key,
            get_ai_key_strict,
            set_ai_key_strict,
            get_sync_path,
            clear_sync_path,
            set_sync_path,
            test_sync_path,
            get_sync_backend,
            get_sync_cloud_provider,
            get_sync_cloud_provider_state,
            get_sync_configuration_snapshot,
            set_sync_backend,
            set_sync_cloud_provider,
            get_obsidian_config,
            set_obsidian_config,
            expand_obsidian_vault_scope,
            check_obsidian_vault_marker,
            list_obsidian_vaults,
            start_obsidian_watcher,
            stop_obsidian_watcher,
            obsidian_toggle_task,
            obsidian_toggle_tasknotes,
            obsidian_create_task,
            obsidian_create_tasknotes,
            get_webdav_config,
            get_webdav_password,
            set_webdav_config,
            sync::local_webdav::local_webdav_prepare,
            sync::local_webdav::local_webdav_send,
            sync::local_webdav::local_webdav_close,
            webdav_get_json,
            webdav_put_json,
            get_cloud_config,
            set_cloud_config,
            set_network_proxy,
            test_network_proxy,
            cloud_get_json,
            cloud_put_json,
            get_dropbox_redirect_uri,
            is_dropbox_connected,
            connect_dropbox,
            get_dropbox_access_token,
            promote_staged_dropbox_credentials,
            recover_dropbox_credentials_before_sync_configuration,
            rollback_staged_dropbox_credentials,
            finalize_staged_dropbox_credentials,
            discard_staged_dropbox_credentials,
            disconnect_dropbox,
            get_sync_encryption_status,
            get_sync_encryption_key_material,
            set_sync_encryption_key_material,
            clear_sync_encryption_key_material,
            derive_sync_encryption_key,
            mark_sync_encryption_remote_discovered,
            mark_sync_encryption_remote_plaintext,
            restore_sync_encryption_verified_remote,
            mark_sync_encryption_transition_incomplete,
            enable_sync_encryption,
            file_sync_encryption_artifact,
            disable_sync_encryption,
            change_sync_encryption_passphrase,
            provide_sync_encryption_passphrase,
            get_external_calendars,
            set_external_calendars,
            read_external_calendar_file,
            get_macos_calendar_permission_status,
            request_macos_calendar_permission,
            get_macos_calendar_events,
            get_macos_writable_calendars,
            ensure_macos_mindwtr_calendar,
            create_macos_calendar_event,
            update_macos_calendar_event,
            delete_macos_calendar_event,
            get_linux_calendar_permission_status,
            request_linux_calendar_permission,
            get_linux_calendar_events,
            get_linux_writable_calendars,
            ensure_linux_mindwtr_calendar,
            create_linux_calendar_event,
            update_linux_calendar_event,
            delete_linux_calendar_event,
            get_calendar_sync_entry,
            upsert_calendar_sync_entry,
            delete_calendar_sync_entry,
            get_all_calendar_sync_entries,
            cloudkit_account_status,
            cloudkit_ensure_zone,
            cloudkit_ensure_subscription,
            cloudkit_fetch_all_records,
            cloudkit_fetch_changes,
            cloudkit_fetch_attachment_asset,
            cloudkit_save_attachment_asset,
            cloudkit_save_records,
            cloudkit_delete_records,
            cloudkit_consume_pending_remote_change,
            cloudkit_register_for_notifications,
            get_managed_data_dir,
            get_device_managed_data_dir,
            import_attachment_file,
            migrate_portable_attachments,
            open_path,
            remember_link_folder_access,
            read_sync_file,
            read_sync_file_versioned,
            write_sync_file,
            acquire_file_sync_lease,
            release_file_sync_lease,
            sync_fs_exists,
            sync_fs_create_dir,
            sync_fs_remove_file,
            sync_fs_rename,
            sync_fs_stat,
            sync_fs_reserve_attachment_generation,
            sync_fs_publish_attachment_generation,
            sync_fs_abandon_attachment_generation,
            install_attachment_download,
            set_tray_visible,
            set_tray_tooltip,
            app_lock::get_app_lock_state,
            app_lock::app_lock_engage,
            app_lock::app_lock_availability,
            app_lock::app_lock_authenticate,
            app_lock::set_app_lock_enabled,
            app_lock::set_app_lock_relock_delay,
            app_lock::app_lock_dialog_begin,
            app_lock::app_lock_dialog_end,
            app_lock::app_lock_disable_unavailable,
            set_tray_labels,
            set_macos_activation_policy,
            get_linux_distro,
            start_audio_recording,
            stop_audio_recording,
            transcribe_whisper,
            transcribe_parakeet,
            download_parakeet_model,
            download_whisper_model,
            update_download::download_checked_update,
            append_log_line,
            clear_log_file,
            get_log_file_path,
            consume_quick_add_pending,
            get_system_theme_preference,
            ui::get_windows_regional_date,
            os_version::get_os_major,
            set_global_quick_add_shortcut,
            fit_quick_add_window,
            hide_quick_add_window,
            get_install_source,
            get_launch_at_startup_enabled,
            set_launch_at_startup_enabled,
            send_flatpak_notification,
            send_linux_notification,
            send_windows_packaged_notification,
            send_replacing_notification,
            close_reminder_notification,
            get_local_api_server_status,
            set_local_api_server_config,
            get_mcp_server_status,
            set_mcp_server_config,
            get_email_capture_config,
            set_email_capture_config,
            email_capture_poll,
            email_capture_commit,
            gmail_capture_status,
            gmail_capture_connect,
            gmail_capture_cancel,
            gmail_capture_labels,
            gmail_capture_configure,
            gmail_capture_disconnect,
            gmail_capture_poll,
            gmail_capture_validate,
            gmail_capture_commit,
            link_title::load_public_link_html,
            get_desktop_rendering_config,
            set_desktop_rendering_config,
            write_macos_widget_payload,
            windows_widget::write_windows_widget_payload,
            workspaces::list_workspaces,
            workspaces::create_workspace,
            workspaces::update_workspace,
            workspaces::delete_workspace,
            workspaces::switch_workspace,
            data_folder_window::data_folder_delete_copy,
            data_folder_window::data_folder_forget_copy,
            data_folder_window::data_folder_info,
            data_folder_window::data_folder_library_change,
            data_folder_window::data_folder_move,
            data_folder_window::data_folder_offer,
            data_folder_window::data_folder_preview,
            data_folder_window::remember_data_folder_look,
            quit_app
        ])
        .build(app_context())
        .expect("error while running tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                show_main(app);
                log::info!("macOS Dock reopen handled extra.releaseCheck=v1.3.5/macos-dock-reopen");
            }
            if matches!(event, tauri::RunEvent::Exit) {


                #[cfg(target_os = "linux")]
                if let Some(socket) = app.try_state::<FlatpakInstanceSocketCleanup>() {
                    let _ = fs::remove_file(&socket.0);
                }
                stop_mcp_server(&app.state::<McpServerState>());
                crate::window_state::save(app);


                crate::storage::cleanup_portable_os_config_dir(app);
                crate::workspaces::relaunch_if_switching(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock should be after unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!("mindwtr-{name}-{}-{nanos}", std::process::id()))
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn only_a_staying_toast_is_a_reminder_with_a_dismiss_button() {
        let staying = windows_toast_xml("Call <the> bank", "Due now", true)
            .and_then(|xml| xml.GetXml().map_err(|error| error.message()))
            .expect("staying toast")
            .to_string();
        assert!(staying.contains(r#"scenario="reminder""#), "{staying}");
        assert!(
            staying.contains(r#"<actions><action activationType="system" arguments="dismiss" content=""/></actions></toast>"#),
            "{staying}"
        );
        assert!(staying.contains("Call &lt;the&gt; bank"), "{staying}");

        let short = windows_toast_xml("Call the bank", "", false)
            .and_then(|xml| xml.GetXml().map_err(|error| error.message()))
            .expect("short toast")
            .to_string();
        assert!(
            !short.contains("scenario") && !short.contains("actions"),
            "{short}"
        );
    }

    #[test]
    fn windows_toast_tag_keeps_a_task_tag_and_shortens_an_overlong_one_stably() {
        let task_tag = "mindwtr-reminder:task:0b9a3a3e-6a2f-4c51-9d1c-0f3c9a1d2e4b";
        assert_eq!(windows_toast_tag(task_tag), task_tag);

        let long_tag = format!("mindwtr-reminder:task:{}", "x".repeat(80));
        let shortened = windows_toast_tag(&long_tag);
        assert!(shortened.encode_utf16().count() <= 64);
        assert_eq!(shortened, windows_toast_tag(&long_tag));
        assert_ne!(shortened, windows_toast_tag(&format!("{long_tag}y")));
        assert_eq!(WINDOWS_TOAST_GROUP, "mindwtr");
    }

    #[test]
    fn write_config_files_stores_dropbox_tokens_in_secrets_file() {
        let dir = unique_test_dir("dropbox-tokens");
        fs::create_dir_all(&dir).expect("should create temp config dir");

        let config_path = dir.join("config.toml");
        let secrets_path = dir.join("secrets.toml");
        let tokens = DropboxTokenBundle {
            client_id: "client-id".to_string(),
            access_token: "access-token".to_string(),
            refresh_token: "refresh-token".to_string(),
            expires_at: 1_763_683_200,
        };
        let payload = serde_json::to_string(&tokens).expect("should serialize Dropbox tokens");
        let config = AppConfigToml {
            sync_backend: Some("dropbox".to_string()),
            dropbox_tokens: Some(payload.clone()),
            ..AppConfigToml::default()
        };

        write_config_files(&config_path, &secrets_path, &config)
            .expect("should write config and secrets files");

        let public_config = read_config_toml(&config_path);
        let secrets_config = read_config_toml(&secrets_path);

        assert_eq!(public_config.sync_backend.as_deref(), Some("dropbox"));
        assert_eq!(public_config.dropbox_tokens, None);
        assert_eq!(secrets_config.dropbox_tokens, Some(payload));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sync_configuration_transaction_commands_are_registered() {
        let source = include_str!("lib.rs");
        let handler = source
            .split_once("tauri::generate_handler![")
            .and_then(|(_, rest)| rest.split_once("])").map(|(commands, _)| commands))
            .expect("Tauri command handler should be present");

        assert!(handler.contains("get_sync_configuration_snapshot,"));
        assert!(handler.contains("get_sync_cloud_provider,"));
        assert!(handler.contains("get_sync_cloud_provider_state,"));
        assert!(handler.contains("set_sync_cloud_provider,"));
        assert!(handler.contains("clear_sync_path,"));
        assert!(handler.contains("promote_staged_dropbox_credentials,"));
        assert!(handler.contains("recover_dropbox_credentials_before_sync_configuration,"));
        assert!(handler.contains("rollback_staged_dropbox_credentials,"));
        assert!(handler.contains("finalize_staged_dropbox_credentials,"));
        assert!(handler.contains("discard_staged_dropbox_credentials,"));
        assert!(source.contains(".manage(DropboxStagedCredentialState::default())"));
    }

    #[test]
    fn hardware_acceleration_setting_round_trips_in_public_config() {
        let dir = unique_test_dir("hardware-acceleration");
        fs::create_dir_all(&dir).expect("should create temp config dir");

        let config_path = dir.join("config.toml");
        let secrets_path = dir.join("secrets.toml");
        let config = AppConfigToml {
            disable_hardware_acceleration: Some("true".to_string()),
            ..AppConfigToml::default()
        };

        write_config_files(&config_path, &secrets_path, &config)
            .expect("should write config files");

        let public_config = read_config_toml(&config_path);
        assert_eq!(
            public_config.disable_hardware_acceleration.as_deref(),
            Some("true")
        );
        assert!(hardware_acceleration_disabled(&public_config));
        assert!(!secrets_path.exists());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn launch_requests_startup_matches_flag() {
        assert!(launch_requests_startup(["mindwtr", "--startup"]));
        assert!(launch_requests_startup(["mindwtr", "--STARTUP"]));
        assert!(!launch_requests_startup(["mindwtr"]));
        assert!(!launch_requests_startup(["mindwtr", "--quick-add"]));

        assert!(launch_requests_startup(["mindwtr", "--foo", "--startup"]));
    }

    #[test]
    fn should_start_hidden_requires_both_conditions() {
        assert!(should_start_hidden(true, true));
        assert!(!should_start_hidden(false, true));
        assert!(!should_start_hidden(true, false));
        assert!(!should_start_hidden(false, false));
    }

    #[test]
    fn flatpak_install_channel_reads_branch_from_instance_section() {
        let contents = r#"
[Application]
name=tech.dongdongbh.mindwtr

[Instance]
instance-id=123456
branch=stable
arch=x86_64
"#;

        assert_eq!(
            parse_flatpak_install_channel(contents).as_deref(),
            Some("stable")
        );
    }

    #[test]
    fn launch_requests_quick_add_matches_flag() {
        assert!(launch_requests_quick_add(["mindwtr", "--quick-add"]));
        assert!(launch_requests_quick_add(["mindwtr", "--QUICK-ADD"]));
        assert!(!launch_requests_quick_add(["mindwtr"]));
        assert!(!launch_requests_quick_add(["mindwtr", "--foo"]));
    }

    #[test]
    fn quick_capture_link_requests_quick_add() {
        assert!(launch_requests_quick_add(["mindwtr", "mindwtr://capture"]));
        assert!(launch_requests_quick_add(["mindwtr", "mindwtr://capture/"]));
        assert!(launch_requests_quick_add(["mindwtr", "MINDWTR://Capture"]));
        assert!(!launch_requests_quick_add([
            "mindwtr",
            "mindwtr://capture?title=Milk"
        ]));
        assert!(!launch_requests_quick_add([
            "mindwtr",
            "mindwtr://open?task=capture"
        ]));
    }

    #[test]
    fn second_instance_leaves_the_quick_capture_link_to_the_deep_link_handler() {
        let request = |args: &[&str]| {
            second_instance_request(&args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>())
        };
        assert_eq!(
            request(&["mindwtr", "mindwtr://capture"]),
            SecondInstanceRequest::QuickCaptureLink
        );
        assert_eq!(
            request(&["mindwtr", "--quick-add"]),
            SecondInstanceRequest::QuickAdd
        );
        assert_eq!(
            request(&["mindwtr", "--quick-add", "--widget-quick-add"]),
            SecondInstanceRequest::WidgetQuickAdd
        );
        assert_eq!(
            request(&["mindwtr", "mindwtr://open?task=a"]),
            SecondInstanceRequest::Main
        );
    }

    #[test]
    fn launch_requests_widget_quick_add_matches_only_the_widget_marker() {
        assert!(launch_requests_widget_quick_add([
            "mindwtr",
            "--quick-add",
            "--widget-quick-add"
        ]));
        assert!(launch_requests_widget_quick_add([
            "mindwtr",
            "--WIDGET-QUICK-ADD"
        ]));
        assert!(!launch_requests_widget_quick_add([
            "mindwtr",
            "--quick-add"
        ]));
    }

    #[test]
    fn widget_quick_add_launch_suppresses_the_initial_main_window() {
        let args = ["mindwtr", "--quick-add", "--widget-quick-add"];
        let widget_requested = launch_requests_widget_quick_add(args);
        let quick_add_requested = widget_requested || launch_requests_quick_add(args);
        assert!(widget_requested);
        assert!(quick_add_requested);
        assert!(should_suppress_initial_main_reveal(
            false,
            quick_add_requested
        ));
        assert!(!should_suppress_initial_main_reveal(false, false));
    }

    #[test]
    fn webview2_browser_arguments_carry_wry_defaults_and_preserve_existing_values() {
        const DEFAULTS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--autoplay-policy=no-user-gesture-required --disable-component-update \
--disable-domain-reliability --no-pings";

        assert_eq!(with_windows_webview2_arguments(None, false), DEFAULTS);
        assert_eq!(
            with_windows_webview2_arguments(Some("--foo=bar"), false),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --foo=bar \
--autoplay-policy=no-user-gesture-required --disable-component-update \
--disable-domain-reliability --no-pings",
        );

        assert_eq!(
            with_windows_webview2_arguments(Some("--disable-component-update"), true),
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--disable-component-update --autoplay-policy=no-user-gesture-required \
--disable-domain-reliability --no-pings --disable-gpu",
        );

        assert_eq!(
            with_windows_webview2_arguments(Some("--disable-features=Translate"), false),
            "--disable-features=Translate,msWebOOUI,msPdfOOUI,msSmartScreenProtection \
--autoplay-policy=no-user-gesture-required --disable-component-update \
--disable-domain-reliability --no-pings",
        );

        assert_eq!(
            with_windows_webview2_arguments(Some(DEFAULTS), false),
            DEFAULTS
        );
    }

    #[test]
    fn renderer_reloads_by_itself_unless_it_crashed_again_within_a_minute() {
        let seconds = std::time::Duration::from_secs;
        assert!(should_reload_renderer_automatically(None));
        assert!(!should_reload_renderer_automatically(Some(seconds(5))));
        assert!(!should_reload_renderer_automatically(Some(seconds(59))));
        assert!(should_reload_renderer_automatically(Some(seconds(60))));
        assert!(should_reload_renderer_automatically(Some(seconds(13 * 60))));
    }

    #[test]
    fn linux_webkit_dmabuf_renderer_is_scoped_to_legacy_nvidia_no_kms_or_local_setting() {
        let non_nvidia = decide_linux_webkit_dmabuf(
            None,
            None,
            false,
            LinuxNvidiaGpuState::NotPrimaryProprietaryNvidia,
        );
        assert!(!non_nvidia.set_disable_dmabuf);
        assert_eq!(non_nvidia.outcome, "dmabuf-enabled");
        assert_eq!(non_nvidia.reason, "non-nvidia");

        let modern_kms = decide_linux_webkit_dmabuf(
            None,
            None,
            false,
            LinuxNvidiaGpuState::NvidiaModernKmsReady { major_version: 620 },
        );
        assert!(!modern_kms.set_disable_dmabuf);
        assert_eq!(modern_kms.outcome, "dmabuf-enabled");
        assert_eq!(modern_kms.reason, "nvidia-kms-ready");
        assert!(modern_kms.modeset);
        assert_eq!(modern_kms.nvidia_major, 620);

        let no_kms = decide_linux_webkit_dmabuf(
            None,
            None,
            false,
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: false,
                major_version: Some(550),
            },
        );
        assert!(no_kms.set_disable_dmabuf);
        assert_eq!(no_kms.outcome, "dmabuf-disabled");
        assert_eq!(no_kms.reason, "nvidia-no-kms");

        let legacy_driver = decide_linux_webkit_dmabuf(
            None,
            None,
            false,
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: true,
                major_version: Some(550),
            },
        );
        assert!(legacy_driver.set_disable_dmabuf);
        assert_eq!(legacy_driver.outcome, "dmabuf-disabled");
        assert_eq!(legacy_driver.reason, "nvidia-legacy-driver");

        let mindwtr_override = decide_linux_webkit_dmabuf(
            None,
            Some("1"),
            false,
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: false,
                major_version: Some(550),
            },
        );
        assert!(!mindwtr_override.set_disable_dmabuf);
        assert_eq!(mindwtr_override.reason, "mindwtr-env");

        let software_setting = decide_linux_webkit_dmabuf(
            None,
            Some("1"),
            true,
            LinuxNvidiaGpuState::NvidiaModernKmsReady { major_version: 620 },
        );
        assert!(software_setting.set_disable_dmabuf);
        assert_eq!(software_setting.reason, "software-rendering");

        let webkit_env_override = decide_linux_webkit_dmabuf(
            Some("0"),
            None,
            true,
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: false,
                major_version: Some(550),
            },
        );
        assert!(!webkit_env_override.set_disable_dmabuf);
        assert_eq!(webkit_env_override.outcome, "dmabuf-enabled");
        assert_eq!(webkit_env_override.reason, "webkit-env");
    }

    #[test]
    fn linux_sysfs_nvidia_gpu_state_distinguishes_modern_kms_legacy_and_nouveau() {
        let dir = tempfile::tempdir().expect("tempdir");
        let drm = dir.path().join("drm");
        let card0 = drm.join("card0").join("device");
        fs::create_dir_all(&card0).expect("card0 dir");
        fs::write(card0.join("vendor"), "0x10de\n").expect("vendor");
        fs::write(card0.join("boot_vga"), "1\n").expect("boot_vga");

        let modeset_path = dir.path().join("modeset");
        let version_path = dir.path().join("version");

        fs::write(&modeset_path, "N\n").expect("modeset N");
        fs::write(&version_path, "550.163.01\n").expect("version 550");
        assert_eq!(
            linux_sysfs_nvidia_gpu_state(&drm, &modeset_path, &version_path),
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: false,
                major_version: Some(550),
            }
        );

        fs::write(&modeset_path, "Y\n").expect("modeset Y");
        fs::write(&version_path, "620.85.02\n").expect("version 620");
        assert_eq!(
            linux_sysfs_nvidia_gpu_state(&drm, &modeset_path, &version_path),
            LinuxNvidiaGpuState::NvidiaModernKmsReady { major_version: 620 }
        );

        fs::write(&modeset_path, "N\n").expect("modeset N modern");
        assert_eq!(
            linux_sysfs_nvidia_gpu_state(&drm, &modeset_path, &version_path),
            LinuxNvidiaGpuState::NvidiaNeedsDmabufFallback {
                modeset_enabled: false,
                major_version: Some(620),
            }
        );

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/sys/bus/pci/drivers/nouveau", card0.join("driver"))
                .expect("nouveau driver symlink");
            assert_eq!(
                linux_sysfs_nvidia_gpu_state(&drm, &modeset_path, &version_path),
                LinuxNvidiaGpuState::NotPrimaryProprietaryNvidia
            );
        }
    }

    #[test]
    fn nvidia_vendor_id_matches_sysfs_value() {
        assert!(is_nvidia_vendor_id("0x10de\n"));
        assert!(is_nvidia_vendor_id("0X10DE"));
        assert!(!is_nvidia_vendor_id("0x8086"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn flatpak_instance_request_preserves_quick_add_launches() {
        assert_eq!(
            flatpak_instance_request(["mindwtr", "--quick-add"]),
            FLATPAK_INSTANCE_REQUEST_QUICK_ADD
        );
        assert_eq!(
            flatpak_instance_request(["mindwtr"]),
            FLATPAK_INSTANCE_REQUEST_SHOW
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn flatpak_instance_request_preserves_bounded_task_links() {
        let link = "mindwtr://open?task=task%20%2F%3F%26";
        assert_eq!(flatpak_instance_request(["mindwtr", link]), link);
        assert_eq!(
            flatpak_instance_request(["mindwtr", "https://example.com"]),
            FLATPAK_INSTANCE_REQUEST_SHOW
        );
        assert_eq!(
            flatpak_instance_request(["mindwtr", link, "extra"]),
            FLATPAK_INSTANCE_REQUEST_SHOW
        );
        let oversized = format!("mindwtr://open?task={}", "a".repeat(4096));
        assert_eq!(
            flatpak_instance_request(["mindwtr", oversized.as_str()]),
            FLATPAK_INSTANCE_REQUEST_SHOW
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn flatpak_runtime_paths_are_app_scoped() {
        let runtime_dir = Path::new("/run/user/1000");

        assert_eq!(
            flatpak_instance_socket_path(runtime_dir),
            PathBuf::from("/run/user/1000/mindwtr/instance.sock")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn tray_icon_path_uses_app_cache_dir() {
        let app_cache_dir = Path::new("/home/user/.var/app/tech.dongdongbh.mindwtr/cache");

        assert_eq!(
            tray_icon_temp_dir(app_cache_dir),
            PathBuf::from("/home/user/.var/app/tech.dongdongbh.mindwtr/cache/tray-icon")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn collect_spellcheck_languages_normalizes_locale_values() {
        assert_eq!(
            collect_spellcheck_languages([
                "en_US.UTF-8".to_string(),
                "de-DE:fr_CA@euro".to_string(),
                "C".to_string(),
            ]),
            vec!["en_US", "en", "de_DE", "de", "fr_CA", "fr"]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn collect_spellcheck_languages_falls_back_to_english() {
        assert_eq!(
            collect_spellcheck_languages(["C.UTF-8".to_string(), "POSIX".to_string()]),
            vec!["en_US", "en"]
        );
    }
}
