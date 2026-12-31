use crate::obsidian_paths::{matches_configured_vault_path, normalize_obsidian_inbox_file};
use crate::*;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

const KEYRING_FALLBACK_WARNING_EVENT: &str = "keyring-fallback-warning";
#[cfg(any(target_os = "linux", test))]
const PASSWORD_STORE_SILENT: &str =
    "The system password store did not answer. Nothing was saved. Unlock it and try again.";
#[cfg(target_os = "linux")]
const KEYRING_SAVE_CHECK: &str = "save_check";
const CONFIG_CREDENTIAL_STATE_FILE_NAME: &str = "config-credential-state.json";
const CONFIG_CREDENTIAL_STATE_VERSION: u8 = 1;
const CREDENTIAL_BINDING_HMAC_PREFIX: &str = "hmac-sha256:";
pub(crate) const ENCRYPTED_CREDENTIALS_LOCKED: &str = "Cannot unlock encrypted credentials";

fn keyring_enabled() -> bool {
    !crate::storage::is_portable_mode()
}

#[cfg(target_os = "linux")]
fn uses_secret_portal() -> bool {
    crate::install::is_flatpak() || crate::install::is_snap()
}

pub(crate) fn emit_keyring_fallback_warning(app: &tauri::AppHandle, secret_name: &str) {
    let message =
        format!("{secret_name} stored in plaintext because the system keyring is unavailable.");
    if let Err(error) = app.emit(KEYRING_FALLBACK_WARNING_EVENT, message) {
        log::warn!("Failed to emit keyring fallback warning: {error}");
    }
}

fn calendar_file_url_to_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if !trimmed
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file://"))
    {
        return None;
    }

    let path = &trimmed[7..];
    #[cfg(target_os = "windows")]
    let path = {
        let mut path = path;
        let bytes = path.as_bytes();
        if bytes.len() >= 3 && bytes[0] == b'/' && bytes[2] == b':' {
            path = &path[1..];
        }
        path
    };
    let candidate = PathBuf::from(percent_decode_file_path(path)?);
    if !candidate.is_absolute() {
        return None;
    }
    let has_ics_extension = candidate
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ics"));
    if !has_ics_extension {
        return None;
    }
    Some(candidate)
}

fn percent_decode_file_path(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hi = bytes.get(index + 1).and_then(|value| hex_value(*value))?;
            let lo = bytes.get(index + 2).and_then(|value| hex_value(*value))?;
            decoded.push((hi << 4) | lo);
            index += 3;
            continue;
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(decoded).ok()
}

fn hex_value(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn is_valid_calendar_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("webcal://")
        || calendar_file_url_to_path(trimmed).is_some()
}

fn configured_calendar_file_path(raw: Option<&str>, url: &str) -> Option<PathBuf> {
    let trimmed = url.trim();
    let calendars = serde_json::from_str::<Vec<ExternalCalendarSubscription>>(raw?).ok()?;
    if !calendars
        .iter()
        .any(|calendar| calendar.url.trim() == trimmed)
    {
        return None;
    }
    calendar_file_url_to_path(trimmed)
}

pub(crate) fn parse_toml_string_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(stripped) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        return Some(stripped.replace("\\\"", "\"").replace("\\\\", "\\"));
    }
    if let Some(stripped) = trimmed
        .strip_prefix('\'')
        .and_then(|s| s.strip_suffix('\''))
    {
        return Some(stripped.to_string());
    }
    None
}

pub(crate) fn read_config_toml(path: &Path) -> AppConfigToml {
    let Ok(content) = fs::read_to_string(path) else {
        return AppConfigToml::default();
    };

    toml::from_str(&content).unwrap_or_default()
}

#[cfg(test)]
fn write_config_toml(path: &Path, config: &AppConfigToml) -> Result<(), String> {
    write_config_toml_with_header(path, config, "# Mindwtr desktop config")
}

#[cfg(test)]
fn write_secrets_toml(path: &Path, config: &AppConfigToml) -> Result<(), String> {
    write_secrets_toml_with_restrict(path, config, restrict_to_owner)
}

#[cfg(unix)]
pub(crate) fn restrict_to_owner(path: &Path, mode: u32) -> Result<(), String> {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())
}

#[cfg(not(unix))]
pub(crate) fn restrict_to_owner(_path: &Path, _mode: u32) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
fn write_secrets_toml_with_restrict<F>(
    path: &Path,
    config: &AppConfigToml,
    restrict: F,
) -> Result<(), String>
where
    F: FnMut(&Path, u32) -> Result<(), String>,
{
    write_secrets_toml_with_hooks(path, config, restrict, |temp_file, destination| {
        temp_file
            .persist(destination)
            .map(|_| ())
            .map_err(|error| error.error.to_string())
    })
}

#[cfg(unix)]
fn sync_config_parent_directory(parent: &Path) -> Result<(), String> {
    fs::File::open(parent)
        .and_then(|directory| directory.sync_all())
        .map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn sync_config_parent_directory(_parent: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(windows)]
fn windows_path_wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn windows_move_file_write_through(source: &Path, destination: &Path) -> Result<(), String> {
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source = windows_path_wide(source);
    let destination = windows_path_wide(destination);

    if unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().to_string());
    }
    Ok(())
}

#[cfg(windows)]
fn publish_atomic_temp_file(
    temp_file: tempfile::NamedTempFile,
    destination: &Path,
) -> Result<(), String> {
    use windows_sys::Win32::Storage::FileSystem::{
        SetFileAttributesW, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_TEMPORARY,
    };

    let source_path = temp_file.path().to_path_buf();
    let source = windows_path_wide(&source_path);

    if unsafe { SetFileAttributesW(source.as_ptr(), FILE_ATTRIBUTE_NORMAL) } == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    if let Err(error) = windows_move_file_write_through(&source_path, destination) {
        let _ = unsafe { SetFileAttributesW(source.as_ptr(), FILE_ATTRIBUTE_TEMPORARY) };
        return Err(error);
    }
    drop(temp_file);
    Ok(())
}

#[cfg(not(windows))]
fn publish_atomic_temp_file(
    temp_file: tempfile::NamedTempFile,
    destination: &Path,
) -> Result<(), String> {
    temp_file
        .persist(destination)
        .map(|_| ())
        .map_err(|error| error.error.to_string())
}

fn sync_backend_state_path_from_secrets_path(secrets_path: &Path) -> PathBuf {
    sync_backend_state_path_in(secrets_path.parent().unwrap_or_else(|| Path::new(".")))
}

fn sync_backend_state_path_in(dir: &Path) -> PathBuf {
    let path = dir.join(SYNC_BACKEND_STATE_FILE_NAME);
    let legacy = dir.join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME);
    if legacy.exists() {
        migrate_legacy_sync_backend_state(&legacy, &path);
    }
    path
}

fn migrate_legacy_sync_backend_state(legacy: &Path, path: &Path) {
    let legacy_state = read_dropbox_credential_state_file(legacy).ok().flatten();
    let current_state = read_dropbox_credential_state_file(path).ok().flatten();
    let outcome = match (&legacy_state, &current_state) {
        (Some(legacy_state), Some(current_state))
            if legacy_state.generation <= current_state.generation =>
        {
            remove_file_durably(legacy)
        }
        (Some(_), _) => fs::rename(legacy, path).map_err(|error| error.to_string()),
        (None, Some(_)) => remove_file_durably(legacy),

        (None, None) => return,
    };
    if let Err(error) = outcome {
        if legacy.exists() {
            log::warn!(
                "Failed to migrate {} to {}: {error}",
                legacy.display(),
                path.display()
            );
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfigPublicationPending {
    generation: u64,
    config_fingerprint: Option<String>,
    secrets_fingerprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CredentialBinding {
    generation: u64,
    endpoint_fingerprint: String,
    credential_fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CredentialBindingPending {
    service: String,
    generation: u64,
    endpoint_fingerprint: String,
    credential_fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConfigCredentialStateFile {
    version: u8,
    config_generation: u64,
    config_fingerprint: Option<String>,
    secrets_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_config: Option<ConfigPublicationPending>,
    #[serde(default)]
    credential_generation: u64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    bindings: BTreeMap<String, CredentialBinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_credential: Option<CredentialBindingPending>,
}

impl ConfigCredentialStateFile {
    fn from_current_files(config_path: &Path, secrets_path: &Path) -> Result<Self, String> {
        Ok(Self {
            version: CONFIG_CREDENTIAL_STATE_VERSION,
            config_generation: 0,
            config_fingerprint: fingerprint_optional_file(config_path)?,
            secrets_fingerprint: fingerprint_optional_file(secrets_path)?,
            pending_config: None,
            credential_generation: 0,
            bindings: BTreeMap::new(),
            pending_credential: None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConfigPublicationStage {
    PendingState,
    PublicConfig,
    SecretConfig,
    ReadBack,
    CommittedState,
}

impl ConfigPublicationStage {
    #[cfg(test)]
    const ALL: [Self; 5] = [
        Self::PendingState,
        Self::PublicConfig,
        Self::SecretConfig,
        Self::ReadBack,
        Self::CommittedState,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CredentialService {
    Webdav,
    Cloud,
    Email,
}

impl CredentialService {
    fn from_state_key(value: &str) -> Option<Self> {
        match value {
            "webdav" => Some(Self::Webdav),
            "cloud" => Some(Self::Cloud),
            "email" => Some(Self::Email),
            _ => None,
        }
    }

    fn state_key(self) -> &'static str {
        match self {
            Self::Webdav => "webdav",
            Self::Cloud => "cloud",
            Self::Email => "email",
        }
    }

    fn keyring_key(self) -> &'static str {
        match self {
            Self::Webdav => KEYRING_WEB_DAV_PASSWORD,
            Self::Cloud => KEYRING_CLOUD_TOKEN,
            Self::Email => KEYRING_EMAIL_CAPTURE_PASSWORD,
        }
    }

    fn fallback<'a>(self, config: &'a AppConfigToml) -> Option<&'a str> {
        match self {
            Self::Webdav => config.webdav_password.as_deref(),
            Self::Cloud => config.cloud_token.as_deref(),
            Self::Email => config.email_capture_password.as_deref(),
        }
    }

    fn set_fallback(self, config: &mut AppConfigToml, value: Option<String>) {
        match self {
            Self::Webdav => config.webdav_password = value,
            Self::Cloud => config.cloud_token = value,
            Self::Email => config.email_capture_password = value,
        }
    }

    fn endpoint_identity(self, config: &AppConfigToml) -> Value {
        match self {
            Self::Webdav => serde_json::json!({
                "url": config.webdav_url.as_deref().unwrap_or("").trim(),
                "username": config.webdav_username.as_deref().unwrap_or("").trim(),
                "allowInsecureHttp": config.webdav_allow_insecure_http.as_deref() == Some("true"),
                "allowWeakFingerprint": config.webdav_allow_weak_fingerprint.as_deref() != Some("false"),
            }),
            Self::Cloud => serde_json::json!({
                "url": config.cloud_url.as_deref().unwrap_or("").trim(),
                "allowInsecureHttp": config.cloud_allow_insecure_http.as_deref() == Some("true"),
            }),
            Self::Email => serde_json::json!({
                "config": config
                    .email_capture_config
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    .unwrap_or(Value::Null),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CredentialSecretUpdate {
    Keep,
    Replace(Option<String>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CredentialPublicationStage {
    PendingState,
    SecretStore,
    ConfigPair,
    ReadBack,
    CommittedState,
}

impl CredentialPublicationStage {
    #[cfg(test)]
    const ALL: [Self; 5] = [
        Self::PendingState,
        Self::SecretStore,
        Self::ConfigPair,
        Self::ReadBack,
        Self::CommittedState,
    ];
}

fn config_credential_state_path_from_secrets_path(secrets_path: &Path) -> PathBuf {
    secrets_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(CONFIG_CREDENTIAL_STATE_FILE_NAME)
}

fn config_rollback_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("config");
    path.parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!(".{name}.mindwtr-rollback"))
}

fn fingerprint_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn fingerprint_optional_file(path: &Path) -> Result<Option<String>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(fingerprint_bytes(&bytes))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Failed to fingerprint {}: {error}", path.display())),
    }
}

pub(crate) fn get_sync_backend_state_path(app: &tauri::AppHandle) -> PathBuf {
    sync_backend_state_path_in(&crate::storage::get_config_dir(app))
}

fn write_owner_only_atomic_text(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve private state directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    restrict_to_owner(parent, 0o700)?;
    if path.exists() {
        restrict_to_owner(path, 0o600)?;
    }
    write_atomic_text_with_hooks(
        path,
        content,
        true,
        publish_atomic_temp_file,
        sync_config_parent_directory,
    )
}

pub(crate) fn write_atomic_text(
    path: &Path,
    content: &str,
    owner_only: bool,
) -> Result<(), String> {
    write_atomic_text_with_hooks(
        path,
        content,
        owner_only,
        publish_atomic_temp_file,
        sync_config_parent_directory,
    )
}

fn write_atomic_text_with_hooks<Publish, SyncParent>(
    path: &Path,
    content: &str,
    owner_only: bool,
    publish: Publish,
    sync_parent: SyncParent,
) -> Result<(), String>
where
    Publish: FnOnce(tempfile::NamedTempFile, &Path) -> Result<(), String>,
    SyncParent: FnOnce(&Path) -> Result<(), String>,
{
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve config directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp_file = tempfile::Builder::new()
        .prefix(".mindwtr-config-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?;
    if owner_only {
        restrict_to_owner(temp_file.path(), 0o600)?;
    }
    temp_file
        .write_all(content.as_bytes())
        .and_then(|_| temp_file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    publish(temp_file, path)?;
    if owner_only {
        restrict_to_owner(path, 0o600)?;
    }
    sync_parent(parent)
}

#[cfg(windows)]
fn config_deletion_tombstone_path(path: &Path) -> Result<PathBuf, String> {
    use std::ffi::OsString;

    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve config directory".to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "Failed to resolve config file name".to_string())?;
    let mut tombstone_name = OsString::from(".");
    tombstone_name.push(file_name);
    tombstone_name.push(".mindwtr-delete");
    Ok(parent.join(tombstone_name))
}

#[cfg(windows)]
fn securely_clear_windows_deletion_tombstone(path: &Path) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve config directory".to_string())?;
    let empty_file = tempfile::Builder::new()
        .prefix(".mindwtr-delete-empty-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|error| error.to_string())?;
    empty_file
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;

    publish_atomic_temp_file(empty_file, path)?;
    fs::remove_file(path).map_err(|error| error.to_string())
}

#[cfg(windows)]
fn remove_config_file_for_platform(path: &Path) -> Result<bool, String> {
    let tombstone_path = config_deletion_tombstone_path(path)?;
    if !path.try_exists().map_err(|error| error.to_string())? {
        if tombstone_path
            .try_exists()
            .map_err(|error| error.to_string())?
        {
            securely_clear_windows_deletion_tombstone(&tombstone_path)?;
        }
        return Ok(false);
    }

    windows_move_file_write_through(path, &tombstone_path)?;
    securely_clear_windows_deletion_tombstone(&tombstone_path)?;
    Ok(true)
}

#[cfg(not(windows))]
fn remove_config_file_for_platform(path: &Path) -> Result<bool, String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

fn remove_file_durably(path: &Path) -> Result<(), String> {
    remove_file_durably_with_hooks(
        path,
        remove_config_file_for_platform,
        sync_config_parent_directory,
    )
}

fn remove_file_durably_with_hooks<Remove, SyncParent>(
    path: &Path,
    remove: Remove,
    sync_parent: SyncParent,
) -> Result<(), String>
where
    Remove: FnOnce(&Path) -> Result<bool, String>,
    SyncParent: FnOnce(&Path) -> Result<(), String>,
{
    if !remove(path)? {
        return Ok(());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve config directory".to_string())?;
    sync_parent(parent)
}

fn read_config_credential_state_file(
    path: &Path,
) -> Result<Option<ConfigCredentialStateFile>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Failed to inspect config credential state".to_string()),
    };
    let state: ConfigCredentialStateFile =
        serde_json::from_str(&raw).map_err(|_| "Config credential state is invalid".to_string())?;
    if state.version != CONFIG_CREDENTIAL_STATE_VERSION {
        return Err("Config credential state has an unsupported version".to_string());
    }
    Ok(Some(state))
}

fn write_config_credential_state_file(
    path: &Path,
    state: &ConfigCredentialStateFile,
) -> Result<(), String> {
    if state.version != CONFIG_CREDENTIAL_STATE_VERSION {
        return Err("Config credential state has an unsupported version".to_string());
    }
    let payload = serde_json::to_string(state)
        .map_err(|_| "Failed to serialize config credential state".to_string())?;
    write_owner_only_atomic_text(path, &payload)?;
    let persisted = read_config_credential_state_file(path)?
        .ok_or_else(|| "Config credential state is missing after write".to_string())?;
    if persisted != *state {
        return Err("Config credential state failed durable read-back verification".to_string());
    }
    Ok(())
}

fn read_optional_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Failed to read {}: {error}", path.display())),
    }
}

fn restore_optional_file(
    path: &Path,
    bytes: Option<&[u8]>,
    owner_only: bool,
) -> Result<(), String> {
    match bytes {
        Some(bytes) => {
            let content = std::str::from_utf8(bytes)
                .map_err(|_| format!("Failed to restore {}", path.display()))?;
            write_atomic_text(path, content, owner_only)
        }
        None => remove_file_durably(path),
    }
}

fn cleanup_config_rollback_files(config_path: &Path, secrets_path: &Path) {
    let _ = remove_file_durably(&config_rollback_path(config_path));
    let _ = remove_file_durably(&config_rollback_path(secrets_path));
}

fn read_dropbox_credential_state_file(
    path: &Path,
) -> Result<Option<DropboxCredentialStateFile>, String> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Failed to inspect the Dropbox credential state".to_string()),
    };
    let state: DropboxCredentialStateFile = serde_json::from_str(&raw)
        .map_err(|_| "Dropbox credential state is invalid".to_string())?;
    validate_dropbox_credential_state(&state)?;
    Ok(Some(state))
}

fn validate_dropbox_credential_state(state: &DropboxCredentialStateFile) -> Result<(), String> {
    if state.version != DROPBOX_CREDENTIAL_STATE_VERSION {
        return Err("Dropbox credential state has an unsupported version".to_string());
    }
    if normalize_backend(state.sync_backend_marker.trim()).is_none() {
        return Err("Dropbox credential state has an invalid backend marker".to_string());
    }
    if !matches!(state.cloud_provider.trim(), "selfhosted" | "dropbox") {
        return Err("Dropbox credential state has an invalid cloud provider".to_string());
    }
    if !matches!(
        state.cloud_provider_authority.trim(),
        "uninitialized" | "native"
    ) {
        return Err("Dropbox credential state has an invalid provider authority".to_string());
    }
    if state.resolved_credential_handles.iter().any(|handle| {
        handle.handle_fingerprint.trim().is_empty()
            || handle.client_id.trim().is_empty()
            || handle.candidate_fingerprint.trim().is_empty()
            || handle.resolved_at_ms < 0
    }) {
        return Err("Dropbox credential state has an invalid resolved handle".to_string());
    }
    Ok(())
}

fn write_dropbox_credential_state_file(
    path: &Path,
    state: &DropboxCredentialStateFile,
) -> Result<(), String> {
    validate_dropbox_credential_state(state)?;
    let payload = serde_json::to_string(state)
        .map_err(|_| "Failed to serialize the Dropbox credential state".to_string())?;
    write_owner_only_atomic_text(path, &payload)?;
    let persisted = read_dropbox_credential_state_file(path)?
        .ok_or_else(|| "Dropbox credential state is missing after write".to_string())?;
    if persisted != *state {
        return Err("Dropbox credential state failed durable read-back verification".to_string());
    }
    Ok(())
}

#[cfg(test)]
fn write_secrets_toml_with_hooks<F, P>(
    path: &Path,
    config: &AppConfigToml,
    mut restrict: F,
    publish: P,
) -> Result<(), String>
where
    F: FnMut(&Path, u32) -> Result<(), String>,
    P: FnOnce(tempfile::NamedTempFile, &Path) -> Result<(), String>,
{
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve secrets directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    restrict(parent, 0o700)?;
    if path.exists() {
        restrict(path, 0o600)?;
    }
    let content = serialize_config_toml_with_header(path, config, "# Mindwtr desktop secrets")?;
    let mut temp_file = tempfile::Builder::new()
        .prefix(".mindwtr-secrets-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?;

    restrict(temp_file.path(), 0o600)?;
    temp_file
        .write_all(content.as_bytes())
        .and_then(|_| temp_file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    publish(temp_file, path)?;
    restrict(path, 0o600)?;
    sync_config_parent_directory(parent)
}

fn preflight_existing_config_toml(path: &Path) -> Result<(), String> {
    match fs::read_to_string(path) {
        Ok(existing) => {
            if !existing.trim().is_empty() && toml::from_str::<AppConfigToml>(&existing).is_err() {
                return Err(format!(
                    "Refusing to overwrite {}: its current contents could not be parsed. \
                     Fix or remove the file by hand, then retry.",
                    path.display()
                ));
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Refusing to overwrite {} because it could not be read: {error}",
                path.display()
            ));
        }
    }
    Ok(())
}

fn serialize_config_toml_with_header(
    path: &Path,
    config: &AppConfigToml,
    header: &str,
) -> Result<String, String> {
    preflight_existing_config_toml(path)?;
    let body = toml::to_string(config).map_err(|e| e.to_string())?;
    Ok(format!("{header}\n{body}"))
}

#[cfg(test)]
fn write_config_toml_with_header(
    path: &Path,
    config: &AppConfigToml,
    header: &str,
) -> Result<(), String> {
    let content = serialize_config_toml_with_header(path, config, header)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, content).map_err(|e| e.to_string())
}

fn config_as_object(config: &AppConfigToml) -> Map<String, Value> {
    match serde_json::to_value(config).expect("AppConfigToml serializes infallibly") {
        Value::Object(map) => map,
        _ => unreachable!("AppConfigToml always serializes to a JSON object"),
    }
}

fn object_as_config(map: Map<String, Value>) -> AppConfigToml {
    serde_json::from_value(Value::Object(map))
        .expect("a subset of AppConfigToml's own fields always deserializes")
}

fn merge_config(base: &mut AppConfigToml, overrides: AppConfigToml) {
    let mut merged = config_as_object(base);
    for (key, value) in config_as_object(&overrides) {
        if !value.is_null() {
            merged.insert(key, value);
        }
    }
    *base = object_as_config(merged);
}

pub(crate) fn read_config_before_legacy_secret_migration(
    app: &tauri::AppHandle,
) -> Result<AppConfigToml, String> {
    let config_path = get_config_path(app);
    let secrets_path = get_secrets_path(app);
    let mut config = read_config_files_verified(&config_path, &secrets_path)?;
    if get_sync_backend_state_path(app).exists() {
        config.dropbox_tokens = None;
        config.dropbox_promotion_journal = None;
    }
    Ok(config)
}

pub(crate) fn read_config_verified(app: &tauri::AppHandle) -> Result<AppConfigToml, String> {
    let mut config = read_config_before_legacy_secret_migration(app)?;
    migrate_legacy_secrets(app, &mut config)?;
    Ok(config)
}

pub(crate) fn read_config_without_password_store(app: &tauri::AppHandle) -> AppConfigToml {
    read_config_before_legacy_secret_migration(app).unwrap_or_else(|error| {
        log::error!("Config generation verification failed: {error}");
        AppConfigToml::default()
    })
}

fn migrate_legacy_secrets_or_warn(app: &tauri::AppHandle, config: &mut AppConfigToml) {
    if let Err(error) = migrate_legacy_secrets(app, config) {
        log::warn!("Failed to clear migrated plaintext secrets from config.toml: {error}");
        emit_keyring_fallback_warning(app, "Migrated secrets");
    }
}

pub(crate) fn read_config(app: &tauri::AppHandle) -> AppConfigToml {
    let mut config = read_config_without_password_store(app);
    migrate_legacy_secrets_or_warn(app, &mut config);
    config
}

fn advice_for_unreadable_config(config_path: &Path, secrets_path: &Path, error: String) -> String {
    preflight_existing_config_toml(config_path)
        .and_then(|_| preflight_existing_config_toml(secrets_path))
        .err()
        .unwrap_or(error)
}

pub(crate) fn read_config_for_update_without_password_store(
    app: &tauri::AppHandle,
) -> Result<AppConfigToml, String> {
    read_config_before_legacy_secret_migration(app).map_err(|error| {
        let error =
            advice_for_unreadable_config(&get_config_path(app), &get_secrets_path(app), error);
        log::warn!(
            "Setting not saved because the config could not be read extra.releaseCheck=v1.4.2/config-write-needs-read: {error}"
        );
        error
    })
}

pub(crate) fn read_config_for_update(app: &tauri::AppHandle) -> Result<AppConfigToml, String> {
    let mut config = read_config_for_update_without_password_store(app)?;
    migrate_legacy_secrets_or_warn(app, &mut config);
    Ok(config)
}

const SECRET_FIELDS: &[&str] = &[
    "webdav_password",
    "cloud_token",
    "dropbox_tokens",
    "dropbox_promotion_journal",
    "external_calendars",
    "ai_key_openai",
    "ai_key_openai_compatible",
    "ai_key_anthropic",
    "ai_key_gemini",
    "email_capture_password",
    "local_api_token",
    "mcp_token",
];

fn split_config_for_secrets(config: &AppConfigToml) -> (AppConfigToml, AppConfigToml) {
    let mut public_map = config_as_object(config);
    let mut secrets_map = Map::new();
    for &field in SECRET_FIELDS {
        if let Some(value) = public_map.remove(field).filter(|value| !value.is_null()) {
            secrets_map.insert(field.to_string(), value);
        }
    }
    (object_as_config(public_map), object_as_config(secrets_map))
}

fn config_has_values(config: &AppConfigToml) -> bool {
    *config != AppConfigToml::default()
}

fn config_pair_matches_state(
    config_path: &Path,
    secrets_path: &Path,
    config_fingerprint: &Option<String>,
    secrets_fingerprint: &Option<String>,
) -> Result<bool, String> {
    Ok(
        fingerprint_optional_file(config_path)? == *config_fingerprint
            && fingerprint_optional_file(secrets_path)? == *secrets_fingerprint,
    )
}

fn recover_config_publication_unlocked(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<Option<ConfigCredentialStateFile>, String> {
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    let Some(mut state) = read_config_credential_state_file(&state_path)? else {
        return Ok(None);
    };

    if let Some(pending) = state.pending_config.clone() {
        let committed_matches = config_pair_matches_state(
            config_path,
            secrets_path,
            &state.config_fingerprint,
            &state.secrets_fingerprint,
        )?;
        let target_matches = config_pair_matches_state(
            config_path,
            secrets_path,
            &pending.config_fingerprint,
            &pending.secrets_fingerprint,
        )?;
        if target_matches {
            state.config_generation = pending.generation;
            state.config_fingerprint = pending.config_fingerprint;
            state.secrets_fingerprint = pending.secrets_fingerprint;
        } else if !committed_matches {
            let config_backup = read_optional_bytes(&config_rollback_path(config_path))?;
            let secrets_backup = read_optional_bytes(&config_rollback_path(secrets_path))?;
            if state.config_fingerprint.is_some() && config_backup.is_none() {
                return Err("Config transaction rollback file is missing".to_string());
            }
            if state.secrets_fingerprint.is_some() && secrets_backup.is_none() {
                return Err("Secrets transaction rollback file is missing".to_string());
            }
            restore_optional_file(config_path, config_backup.as_deref(), false)?;
            restore_optional_file(secrets_path, secrets_backup.as_deref(), true)?;
            if !config_pair_matches_state(
                config_path,
                secrets_path,
                &state.config_fingerprint,
                &state.secrets_fingerprint,
            )? {
                return Err("Config transaction rollback verification failed".to_string());
            }
        }
        state.pending_config = None;
        write_config_credential_state_file(&state_path, &state)?;
        cleanup_config_rollback_files(config_path, secrets_path);
    }

    if !config_pair_matches_state(
        config_path,
        secrets_path,
        &state.config_fingerprint,
        &state.secrets_fingerprint,
    )? {
        read_config_toml_optional_strict(config_path).map_err(|error| {
            format!(
                "Config file {} was modified outside the app and no longer reads: {error}",
                config_path.display()
            )
        })?;
        read_config_toml_optional_strict(secrets_path).map_err(|error| {
            format!(
                "Secrets file {} was modified outside the app and no longer reads: {error}",
                secrets_path.display()
            )
        })?;
        state.config_generation += 1;
        state.config_fingerprint = fingerprint_optional_file(config_path)?;
        state.secrets_fingerprint = fingerprint_optional_file(secrets_path)?;
        write_config_credential_state_file(&state_path, &state)?;
    }
    cleanup_config_rollback_files(config_path, secrets_path);
    Ok(Some(state))
}

fn read_config_files_verified_unlocked(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<AppConfigToml, String> {
    recover_config_publication_unlocked(config_path, secrets_path)?;
    read_config_files_unlocked(config_path, secrets_path)
}

pub(crate) fn read_config_files_verified(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<AppConfigToml, String> {
    let _credential_guard = lock_dropbox_credential_state()?;
    read_config_files_verified_unlocked(config_path, secrets_path)
}

fn rollback_config_publication(
    config_path: &Path,
    secrets_path: &Path,
    previous_config: Option<&[u8]>,
    previous_secrets: Option<&[u8]>,
    state_path: &Path,
) -> Result<(), String> {
    restore_optional_file(config_path, previous_config, false)?;
    restore_optional_file(secrets_path, previous_secrets, true)?;
    let mut state = read_config_credential_state_file(state_path)?
        .ok_or_else(|| "Config credential state is missing during rollback".to_string())?;
    state.config_generation = state
        .config_generation
        .checked_add(1)
        .ok_or_else(|| "Config generation overflowed".to_string())?;
    state.config_fingerprint = previous_config.map(fingerprint_bytes);
    state.secrets_fingerprint = previous_secrets.map(fingerprint_bytes);
    state.pending_config = None;
    write_config_credential_state_file(state_path, &state)?;
    if !config_pair_matches_state(
        config_path,
        secrets_path,
        &state.config_fingerprint,
        &state.secrets_fingerprint,
    )? {
        return Err("Config rollback read-back verification failed".to_string());
    }
    cleanup_config_rollback_files(config_path, secrets_path);
    Ok(())
}

fn publish_config_pair_unlocked<AfterStage>(
    config_path: &Path,
    secrets_path: &Path,
    public_content: &str,
    secrets_content: Option<&str>,
    mut after_stage: AfterStage,
) -> Result<(), String>
where
    AfterStage: FnMut(ConfigPublicationStage) -> Result<(), String>,
{
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    let recovered_state = recover_config_publication_unlocked(config_path, secrets_path)?;
    let previous_config = read_optional_bytes(config_path)?;
    let previous_secrets = read_optional_bytes(secrets_path)?;
    restore_optional_file(
        &config_rollback_path(config_path),
        previous_config.as_deref(),
        true,
    )?;
    restore_optional_file(
        &config_rollback_path(secrets_path),
        previous_secrets.as_deref(),
        true,
    )?;

    let mut state = recovered_state.unwrap_or(ConfigCredentialStateFile::from_current_files(
        config_path,
        secrets_path,
    )?);
    let next_generation = state
        .config_generation
        .checked_add(1)
        .ok_or_else(|| "Config generation overflowed".to_string())?;
    state.pending_config = Some(ConfigPublicationPending {
        generation: next_generation,
        config_fingerprint: Some(fingerprint_bytes(public_content.as_bytes())),
        secrets_fingerprint: secrets_content.map(|content| fingerprint_bytes(content.as_bytes())),
    });
    write_config_credential_state_file(&state_path, &state)?;

    let publication = (|| -> Result<(), String> {
        after_stage(ConfigPublicationStage::PendingState)?;
        write_atomic_text(config_path, public_content, false)?;
        after_stage(ConfigPublicationStage::PublicConfig)?;
        if let Some(content) = secrets_content {
            write_atomic_text(secrets_path, content, true)?;
        } else {
            remove_file_durably(secrets_path)?;
        }
        after_stage(ConfigPublicationStage::SecretConfig)?;

        let pending = state
            .pending_config
            .as_ref()
            .expect("pending config publication exists");
        if !config_pair_matches_state(
            config_path,
            secrets_path,
            &pending.config_fingerprint,
            &pending.secrets_fingerprint,
        )? {
            return Err("Config publication failed durable read-back verification".to_string());
        }
        after_stage(ConfigPublicationStage::ReadBack)?;
        state.config_generation = pending.generation;
        state.config_fingerprint = pending.config_fingerprint.clone();
        state.secrets_fingerprint = pending.secrets_fingerprint.clone();
        state.pending_config = None;
        write_config_credential_state_file(&state_path, &state)?;
        after_stage(ConfigPublicationStage::CommittedState)?;
        cleanup_config_rollback_files(config_path, secrets_path);
        Ok(())
    })();

    if let Err(error) = publication {
        if let Err(rollback_error) = rollback_config_publication(
            config_path,
            secrets_path,
            previous_config.as_deref(),
            previous_secrets.as_deref(),
            &state_path,
        ) {
            return Err(format!(
                "{error}; rollback failed and credentials remain fail-closed: {rollback_error}"
            ));
        }
        return Err(error);
    }
    Ok(())
}

fn lock_dropbox_credential_state() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    Ok(DROPBOX_CREDENTIAL_STATE_MUTEX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()))
}

fn config_read_modify_write_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

pub(crate) fn lock_config_read_modify_write() -> Result<std::sync::MutexGuard<'static, ()>, String>
{
    Ok(config_read_modify_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()))
}

pub(crate) fn write_config_files(
    config_path: &Path,
    secrets_path: &Path,
    config: &AppConfigToml,
) -> Result<(), String> {
    let _credential_guard = lock_dropbox_credential_state()?;
    write_config_files_unlocked(config_path, secrets_path, config)
}

#[cfg(test)]
fn write_config_files_with_stage_hook<AfterStage>(
    config_path: &Path,
    secrets_path: &Path,
    config: &AppConfigToml,
    after_stage: AfterStage,
) -> Result<(), String>
where
    AfterStage: FnMut(ConfigPublicationStage) -> Result<(), String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    write_config_files_with_backend_authority_unlocked_with_hook(
        config_path,
        secrets_path,
        config,
        true,
        after_stage,
    )
}

fn write_config_files_unlocked(
    config_path: &Path,
    secrets_path: &Path,
    config: &AppConfigToml,
) -> Result<(), String> {
    write_config_files_with_backend_authority_unlocked(config_path, secrets_path, config, true)
}

fn write_config_files_with_backend_authority_unlocked(
    config_path: &Path,
    secrets_path: &Path,
    config: &AppConfigToml,
    preserve_dedicated_backend: bool,
) -> Result<(), String> {
    write_config_files_with_backend_authority_unlocked_with_hook(
        config_path,
        secrets_path,
        config,
        preserve_dedicated_backend,
        |_| Ok(()),
    )
}

fn write_config_files_with_backend_authority_unlocked_with_hook<AfterStage>(
    config_path: &Path,
    secrets_path: &Path,
    config: &AppConfigToml,
    preserve_dedicated_backend: bool,
    after_stage: AfterStage,
) -> Result<(), String>
where
    AfterStage: FnMut(ConfigPublicationStage) -> Result<(), String>,
{
    preflight_existing_config_toml(config_path)?;
    preflight_existing_config_toml(secrets_path)?;
    let mut sanitized = config.clone();
    let device_pair = device_config_pair_for(config_path);
    if device_pair.is_some() {
        copy_device_config_keys(&mut sanitized, &AppConfigToml::default(), true);
    }
    let state_path = sync_backend_state_path_from_secrets_path(secrets_path);
    if let Some(state) = read_dropbox_credential_state_file(&state_path)? {
        sanitized.dropbox_tokens = None;
        sanitized.dropbox_promotion_journal = None;
        if preserve_dedicated_backend {
            let marker = normalize_backend(state.sync_backend_marker.trim())
                .expect("validated Dropbox backend marker");
            sanitized.sync_backend = Some(marker.to_string());
        }
    }
    let (public_config, secrets_config) = split_config_for_secrets(&sanitized);
    let public_content =
        serialize_config_toml_with_header(config_path, &public_config, "# Mindwtr desktop config")?;
    let secrets_content = if config_has_values(&secrets_config) {
        Some(serialize_config_toml_with_header(
            secrets_path,
            &secrets_config,
            "# Mindwtr desktop secrets",
        )?)
    } else {
        None
    };
    publish_config_pair_unlocked(
        config_path,
        secrets_path,
        &public_content,
        secrets_content.as_deref(),
        after_stage,
    )?;
    if let Some((device_config, device_secrets)) = device_pair {
        publish_device_config_keys(&device_config, &device_secrets, config);
    }
    Ok(())
}

fn publish_device_config_keys(device_config: &Path, device_secrets: &Path, config: &AppConfigToml) {
    let result = read_config_files_verified_unlocked(device_config, device_secrets).and_then(
        |mut device| {
            if copy_device_config_keys(&mut device, config, false) {
                write_config_files_with_backend_authority_unlocked(
                    device_config,
                    device_secrets,
                    &device,
                    true,
                )?;
            }
            Ok(())
        },
    );
    if let Err(error) = result {
        log::warn!("Failed to save device-level settings to the default workspace: {error}");
    }
}

fn endpoint_fingerprint(service: CredentialService, config: &AppConfigToml) -> String {
    let encoded = serde_json::to_vec(&service.endpoint_identity(config))
        .expect("credential endpoint identity serializes infallibly");
    fingerprint_bytes(&encoded)
}

fn legacy_credential_fingerprint(secret: Option<&str>) -> String {
    let mut digest = Sha256::new();
    match secret {
        Some(secret) => {
            digest.update(b"mindwtr-credential-present\0");
            digest.update(secret.as_bytes());
        }
        None => digest.update(b"mindwtr-credential-absent\0"),
    }
    format!("{:x}", digest.finalize())
}

struct CredentialBindingKey<'a> {
    loaded: std::cell::OnceCell<Option<String>>,
    load: &'a dyn Fn() -> Option<String>,
}

impl<'a> CredentialBindingKey<'a> {
    fn new(load: &'a dyn Fn() -> Option<String>) -> Self {
        Self {
            loaded: std::cell::OnceCell::new(),
            load,
        }
    }

    fn get(&self) -> Option<&str> {
        self.loaded.get_or_init(self.load).as_deref()
    }
}

fn load_credential_binding_key_with(
    read: impl Fn() -> Result<Option<String>, String>,
    write: impl FnOnce(String) -> Result<(), String>,
) -> Option<String> {
    match read() {
        Ok(Some(stored)) => return Some(stored),
        Ok(None) => {}
        Err(_) => return None,
    }
    let minted: String = rand::random::<[u8; 32]>()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    write(minted).ok()?;
    read().ok().flatten()
}

fn load_credential_binding_key(app: &tauri::AppHandle) -> Option<String> {
    load_credential_binding_key_with(
        || get_keyring_secret(app, KEYRING_CREDENTIAL_BINDING_HMAC),
        |minted| set_keyring_secret(app, KEYRING_CREDENTIAL_BINDING_HMAC, Some(minted)),
    )
}

fn credential_binding_key_id(binding_key: &str) -> String {
    let mut id =
        fingerprint_bytes(format!("mindwtr-credential-binding-id\0{binding_key}").as_bytes());
    id.truncate(16);
    id
}

fn credential_fingerprint(secret: Option<&str>, binding_key: &CredentialBindingKey) -> String {
    match secret {
        Some(secret) => match binding_key.get() {
            Some(binding_key) => hmac_credential_fingerprint(secret, binding_key),
            None => legacy_credential_fingerprint(Some(secret)),
        },
        None => legacy_credential_fingerprint(None),
    }
}

fn hmac_credential_fingerprint(secret: &str, binding_key: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(binding_key.as_bytes())
        .expect("HMAC accepts keys of any length");
    mac.update(b"mindwtr-credential-present\0");
    mac.update(secret.as_bytes());
    format!(
        "{CREDENTIAL_BINDING_HMAC_PREFIX}{}:{:x}",
        credential_binding_key_id(binding_key),
        mac.finalize().into_bytes()
    )
}

fn credential_binding_key_id_of(fingerprint: &str) -> Option<&str> {
    fingerprint
        .strip_prefix(CREDENTIAL_BINDING_HMAC_PREFIX)
        .and_then(|rest| rest.split_once(':'))
        .map(|(id, _)| id)
}

fn credential_matches(expected: &str, secret: &str, binding_key: &CredentialBindingKey) -> bool {
    if credential_binding_key_id_of(expected).is_none() {
        return legacy_credential_fingerprint(Some(secret)) == expected;
    }
    binding_key
        .get()
        .is_some_and(|binding_key| hmac_credential_fingerprint(secret, binding_key) == expected)
}

fn credential_binding_key_lost(expected: &str, binding_key: &CredentialBindingKey) -> bool {
    credential_binding_key_id_of(expected).is_some_and(|stored_id| {
        binding_key
            .get()
            .is_some_and(|binding_key| credential_binding_key_id(binding_key) != stored_id)
    })
}

fn credential_binding_kind(expected: &str, binding_key: &CredentialBindingKey) -> &'static str {
    if credential_binding_key_id_of(expected).is_none() {
        "legacy"
    } else if binding_key.get().is_some() {
        "hmac"
    } else {
        "hmac-unverifiable"
    }
}

fn rehash_legacy_credential_binding(
    state_path: &Path,
    state: &mut ConfigCredentialStateFile,
    service: CredentialService,
    secret: Option<&str>,
    binding_key: &CredentialBindingKey,
) {
    let service_key = service.state_key();
    let Some(binding) = state.bindings.get_mut(service_key) else {
        return;
    };
    if credential_binding_key_id_of(&binding.credential_fingerprint).is_some() {
        return;
    }
    let Some(secret) = secret else {
        return;
    };
    let Some(key) = binding_key.get() else {
        return;
    };
    binding.credential_fingerprint = hmac_credential_fingerprint(secret, key);
    let outcome = match write_config_credential_state_file(state_path, state) {
        Ok(()) => "migrated",
        Err(_) => "kept-legacy",
    };
    log::info!("Credential binding moved to HMAC extra.releaseCheck=v1.4.1/credential-binding-hmac service={service_key} outcome={outcome}");
}

fn load_config_credential_state_unlocked(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<ConfigCredentialStateFile, String> {
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    if let Some(state) = recover_config_publication_unlocked(config_path, secrets_path)? {
        return Ok(state);
    }
    let state = ConfigCredentialStateFile::from_current_files(config_path, secrets_path)?;
    write_config_credential_state_file(&state_path, &state)?;
    Ok(state)
}

fn select_secret_for_fingerprint(
    expected_fingerprint: &str,
    keyring: Result<Option<String>, String>,
    fallback: Option<String>,
    secrets_path: &Path,
    binding_key: &CredentialBindingKey,
) -> Result<Option<String>, String> {
    if expected_fingerprint == legacy_credential_fingerprint(None) {
        return Ok(None);
    }
    if let Ok(Some(secret)) = &keyring {
        if credential_matches(expected_fingerprint, secret, binding_key) {
            return Ok(Some(secret.clone()));
        }
    }
    if let Some(secret) = &fallback {
        if credential_matches(expected_fingerprint, secret, binding_key) {
            return Ok(fallback);
        }
    }
    log_unmatched_credential_sources(
        &keyring,
        fallback.is_some(),
        secrets_path.exists(),
        credential_binding_kind(expected_fingerprint, binding_key),
    );
    Err("Credential binding does not match any available secret authority".to_string())
}

fn log_unmatched_credential_sources(
    keyring: &Result<Option<String>, String>,
    fallback_present: bool,
    secrets_file_present: bool,
    binding: &str,
) -> String {
    let store = match keyring {
        Ok(Some(_)) => "other-value",
        Ok(None) => "no-entry",
        Err(error) if error == ENCRYPTED_CREDENTIALS_LOCKED => "cannot-unlock",
        Err(error) if error.starts_with("Secret portal") => "portal-unavailable",
        Err(_) => "unavailable",
    };
    let fallback = match (fallback_present, secrets_file_present) {
        (true, _) => "other-value",
        (false, true) => "no-entry",
        (false, false) => "file-missing",
    };
    let line = format!("Credential binding matched no source extra.releaseCheck=v1.4.1/credential-binding-sources store={store} fallback={fallback} binding={binding}");
    log::warn!("{line}");
    line
}

fn select_exact_secret_for_fingerprint(
    expected_fingerprint: &str,
    keyring: &Result<Option<String>, String>,
    fallback: Option<String>,
    binding_key: &CredentialBindingKey,
) -> Result<Option<String>, String> {
    if expected_fingerprint == legacy_credential_fingerprint(None) {
        return match (keyring, fallback) {
            (Ok(None), None) => Ok(None),
            _ => Err("Pending credential authorities do not prove absence".to_string()),
        };
    }

    let mut matched: Option<String> = None;
    if let Ok(Some(secret)) = keyring {
        if !credential_matches(expected_fingerprint, secret, binding_key) {
            return Err("Pending keyring credential does not match its target".to_string());
        }
        matched = Some(secret.clone());
    }
    if let Some(secret) = fallback {
        if !credential_matches(expected_fingerprint, &secret, binding_key) {
            return Err("Pending fallback credential does not match its target".to_string());
        }
        matched = Some(secret);
    }
    matched
        .map(Some)
        .ok_or_else(|| "Pending credential target has no exact available authority".to_string())
}

enum PendingCredentialResolution {
    NotApplicable,
    Resolved(Option<String>),
}

fn next_credential_generation_for_service(
    state: &ConfigCredentialStateFile,
    service: CredentialService,
) -> Result<u64, String> {
    state
        .bindings
        .get(service.state_key())
        .map(|binding| binding.generation)
        .unwrap_or(0)
        .checked_add(1)
        .ok_or_else(|| format!("{} credential generation overflowed", service.state_key()))
}

fn reconcile_pending_credential_unlocked(
    state_path: &Path,
    state: &mut ConfigCredentialStateFile,
    config: &AppConfigToml,
    service: CredentialService,
    keyring: &Result<Option<String>, String>,
    binding_key: &CredentialBindingKey,
) -> Result<PendingCredentialResolution, String> {
    let Some(pending) = state.pending_credential.clone() else {
        return Ok(PendingCredentialResolution::NotApplicable);
    };
    if pending.service != service.state_key() {
        return Ok(PendingCredentialResolution::NotApplicable);
    }
    CredentialService::from_state_key(&pending.service)
        .ok_or_else(|| "Credential pending marker names an invalid service".to_string())?;

    let service_key = service.state_key();
    let binding = state
        .bindings
        .get(service_key)
        .cloned()
        .ok_or_else(|| format!("{service_key} pending credential has no committed binding"))?;
    let current_endpoint_fingerprint = endpoint_fingerprint(service, config);
    let fallback = service.fallback(config).map(str::to_string);

    if binding.endpoint_fingerprint == current_endpoint_fingerprint {
        if let Ok(secret) = select_exact_secret_for_fingerprint(
            &binding.credential_fingerprint,
            keyring,
            fallback.clone(),
            binding_key,
        ) {
            state.pending_credential = None;
            write_config_credential_state_file(state_path, state)?;
            return Ok(PendingCredentialResolution::Resolved(secret));
        }
    }

    let expected_generation = next_credential_generation_for_service(state, service)?;
    if pending.generation == expected_generation
        && pending.endpoint_fingerprint == current_endpoint_fingerprint
    {
        if let Ok(secret) = select_exact_secret_for_fingerprint(
            &pending.credential_fingerprint,
            keyring,
            fallback,
            binding_key,
        ) {
            state.credential_generation = pending.generation;
            state.bindings.insert(
                service_key.to_string(),
                CredentialBinding {
                    generation: pending.generation,
                    endpoint_fingerprint: pending.endpoint_fingerprint,
                    credential_fingerprint: pending.credential_fingerprint,
                },
            );
            state.pending_credential = None;
            write_config_credential_state_file(state_path, state)?;
            return Ok(PendingCredentialResolution::Resolved(secret));
        }
    }

    Err(format!(
        "{service_key} credential update was interrupted and remains fail-closed"
    ))
}

fn resolve_bound_credential_unlocked(
    config_path: &Path,
    secrets_path: &Path,
    binding_key: &CredentialBindingKey,
    config: &AppConfigToml,
    service: CredentialService,
    keyring: Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    let mut state = load_config_credential_state_unlocked(config_path, secrets_path)?;
    if let PendingCredentialResolution::Resolved(secret) = reconcile_pending_credential_unlocked(
        &state_path,
        &mut state,
        config,
        service,
        &keyring,
        binding_key,
    )? {
        return Ok(secret);
    }
    let service_key = service.state_key();
    let current_endpoint_fingerprint = endpoint_fingerprint(service, config);
    if let Some(binding) = state.bindings.get(service_key).cloned() {
        if binding.endpoint_fingerprint != current_endpoint_fingerprint {
            return Err(format!(
                "{} endpoint does not match its committed credential binding",
                service_key
            ));
        }
        if !credential_binding_key_lost(&binding.credential_fingerprint, binding_key) {
            let secret = select_secret_for_fingerprint(
                &binding.credential_fingerprint,
                keyring,
                service.fallback(config).map(str::to_string),
                secrets_path,
                binding_key,
            )?;
            rehash_legacy_credential_binding(
                &state_path,
                &mut state,
                service,
                secret.as_deref(),
                binding_key,
            );
            return Ok(secret);
        }
        log::warn!("Credential binding rebound to a new HMAC secret extra.releaseCheck=v1.4.1/credential-binding-hmac service={service_key} outcome=rebound");
    }

    let fallback = service.fallback(config).map(str::to_string);
    let effective = match keyring {
        Ok(Some(secret)) => Some(secret),
        Ok(None) => fallback,
        Err(_) if fallback.is_some() => fallback,
        Err(_) => {
            return Err(format!(
                "{} credential authority is unavailable",
                service_key
            ))
        }
    };
    let service_generation = next_credential_generation_for_service(&state, service)?;
    state.credential_generation = state.credential_generation.max(service_generation);
    state.bindings.insert(
        service_key.to_string(),
        CredentialBinding {
            generation: service_generation,
            endpoint_fingerprint: current_endpoint_fingerprint,
            credential_fingerprint: credential_fingerprint(effective.as_deref(), binding_key),
        },
    );
    write_config_credential_state_file(&state_path, &state)?;
    Ok(effective)
}

fn resolve_sync_snapshot_secret_unlocked(
    config_path: &Path,
    secrets_path: &Path,
    load_binding_key: &dyn Fn() -> Option<String>,
    config: &AppConfigToml,
    service: CredentialService,
    keyring: Result<Option<String>, String>,
    required: bool,
) -> Result<SyncSnapshotSecret, String> {
    match resolve_bound_credential_unlocked(
        config_path,
        secrets_path,
        &CredentialBindingKey::new(load_binding_key),
        config,
        service,
        keyring,
    ) {
        Ok(secret) => Ok(SyncSnapshotSecret::Known(secret.unwrap_or_default())),
        Err(error)
            if error
                == format!(
                    "{} credential authority is unavailable",
                    service.state_key()
                )
                || error == "Credential binding does not match any available secret authority" =>
        {
            Ok(SyncSnapshotSecret::Opaque)
        }
        Err(error)
            if !required
                && error
                    == format!(
                        "{} endpoint does not match its committed credential binding",
                        service.state_key()
                    ) =>
        {
            log::info!(
                "Inactive sync credential remains opaque extra.releaseCheck=v1.3.5/inactive-sync-credential service={} outcome=opaque",
                service.state_key()
            );
            Ok(SyncSnapshotSecret::Opaque)
        }
        Err(error) => Err(error),
    }
}

fn sync_snapshot_credential_required(
    config: &AppConfigToml,
    cloud_provider: &str,
    service: CredentialService,
    explicitly_required: bool,
) -> bool {
    let backend = config
        .sync_backend
        .as_deref()
        .and_then(|value| normalize_backend(value.trim()));
    explicitly_required
        || match service {
            CredentialService::Webdav => backend == Some("webdav"),
            CredentialService::Cloud => backend == Some("cloud") && cloud_provider == "selfhosted",
            CredentialService::Email => false,
        }
}

fn read_bound_credential_paths_with<ReadSecret>(
    config_path: &Path,
    secrets_path: &Path,
    load_binding_key: &dyn Fn() -> Option<String>,
    service: CredentialService,
    mut read_secret: ReadSecret,
) -> Result<(AppConfigToml, Option<String>), String>
where
    ReadSecret: FnMut() -> Result<Option<String>, String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    let config = read_config_files_verified_unlocked(config_path, secrets_path)?;
    let secret = resolve_bound_credential_unlocked(
        config_path,
        secrets_path,
        &CredentialBindingKey::new(load_binding_key),
        &config,
        service,
        read_secret(),
    )?;
    Ok((config, secret))
}

fn restore_credential_transaction<WriteSecret>(
    config_path: &Path,
    secrets_path: &Path,
    previous_config: &AppConfigToml,
    previous_keyring: &Result<Option<String>, String>,
    secret_store_changed: bool,
    previous_credential_generation: u64,
    previous_bindings: &BTreeMap<String, CredentialBinding>,
    write_secret: &mut WriteSecret,
) -> Result<(), String>
where
    WriteSecret: FnMut(Option<String>) -> Result<(), String>,
{
    if secret_store_changed {
        let previous = previous_keyring.as_ref().map_err(|_| {
            "Previous keyring value was opaque, so rollback cannot be verified".to_string()
        })?;
        write_secret(previous.clone())?;
    }
    write_config_files_unlocked(config_path, secrets_path, previous_config)?;
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    let mut state = load_config_credential_state_unlocked(config_path, secrets_path)?;
    state.credential_generation = previous_credential_generation;
    state.bindings = previous_bindings.clone();
    state.pending_credential = None;
    write_config_credential_state_file(&state_path, &state)
}

fn update_bound_credential_paths_with<MutateConfig, ReadSecret, WriteSecret, AfterStage>(
    config_path: &Path,
    secrets_path: &Path,
    load_binding_key: &dyn Fn() -> Option<String>,
    service: CredentialService,
    secret_update: CredentialSecretUpdate,
    mutate_config: MutateConfig,
    mut read_secret: ReadSecret,
    mut write_secret: WriteSecret,
    mut after_stage: AfterStage,
) -> Result<AppConfigToml, String>
where
    MutateConfig: FnOnce(&mut AppConfigToml),
    ReadSecret: FnMut() -> Result<Option<String>, String>,
    WriteSecret: FnMut(Option<String>) -> Result<(), String>,
    AfterStage: FnMut(CredentialPublicationStage) -> Result<(), String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    let previous_config = read_config_files_verified_unlocked(config_path, secrets_path)?;
    let previous_keyring = read_secret();
    let binding_key = CredentialBindingKey::new(load_binding_key);
    let previous_effective_result = resolve_bound_credential_unlocked(
        config_path,
        secrets_path,
        &binding_key,
        &previous_config,
        service,
        previous_keyring.clone(),
    );
    let previous_effective = match previous_effective_result {
        Ok(secret) => secret,
        Err(_) if matches!(&secret_update, CredentialSecretUpdate::Replace(_)) => None,
        Err(error) => return Err(error),
    };
    let previous_state = load_config_credential_state_unlocked(config_path, secrets_path)?;
    if let Some(pending) = &previous_state.pending_credential {
        if pending.service != service.state_key() {
            return Err(format!(
                "{} credential update is still pending",
                pending.service
            ));
        }
    }
    let mut next_config = previous_config.clone();
    mutate_config(&mut next_config);
    let next_secret = match &secret_update {
        CredentialSecretUpdate::Keep => previous_effective,
        CredentialSecretUpdate::Replace(secret) => secret.clone(),
    };
    let target_endpoint_fingerprint = endpoint_fingerprint(service, &next_config);
    let target_credential_fingerprint =
        credential_fingerprint(next_secret.as_deref(), &binding_key);
    let state_path = config_credential_state_path_from_secrets_path(secrets_path);
    let mut state = previous_state.clone();
    let next_generation = next_credential_generation_for_service(&state, service)?;
    state.pending_credential = Some(CredentialBindingPending {
        service: service.state_key().to_string(),
        generation: next_generation,
        endpoint_fingerprint: target_endpoint_fingerprint.clone(),
        credential_fingerprint: target_credential_fingerprint.clone(),
    });
    write_config_credential_state_file(&state_path, &state)?;

    let mut secret_store_changed = false;
    let transaction = (|| -> Result<AppConfigToml, String> {
        after_stage(CredentialPublicationStage::PendingState)?;
        if matches!(&secret_update, CredentialSecretUpdate::Replace(_)) {
            match write_secret(next_secret.clone()) {
                Ok(()) => {
                    secret_store_changed = true;
                    service.set_fallback(&mut next_config, None);
                }
                Err(_) => service.set_fallback(&mut next_config, next_secret.clone()),
            }
        }
        after_stage(CredentialPublicationStage::SecretStore)?;
        write_config_files_unlocked(config_path, secrets_path, &next_config)?;
        after_stage(CredentialPublicationStage::ConfigPair)?;

        let readback_config = read_config_files_verified_unlocked(config_path, secrets_path)?;
        if endpoint_fingerprint(service, &readback_config) != target_endpoint_fingerprint {
            return Err("Credential endpoint failed durable read-back verification".to_string());
        }
        select_secret_for_fingerprint(
            &target_credential_fingerprint,
            read_secret(),
            service.fallback(&readback_config).map(str::to_string),
            secrets_path,
            &binding_key,
        )?;
        after_stage(CredentialPublicationStage::ReadBack)?;

        let mut committed_state = load_config_credential_state_unlocked(config_path, secrets_path)?;
        let pending = committed_state
            .pending_credential
            .as_ref()
            .ok_or_else(|| "Credential pending marker disappeared before commit".to_string())?;
        if pending.service != service.state_key()
            || pending.generation != next_generation
            || pending.endpoint_fingerprint != target_endpoint_fingerprint
            || pending.credential_fingerprint != target_credential_fingerprint
        {
            return Err("Credential pending marker changed before commit".to_string());
        }
        committed_state.credential_generation =
            committed_state.credential_generation.max(next_generation);
        committed_state.bindings.insert(
            service.state_key().to_string(),
            CredentialBinding {
                generation: next_generation,
                endpoint_fingerprint: target_endpoint_fingerprint,
                credential_fingerprint: target_credential_fingerprint,
            },
        );
        committed_state.pending_credential = None;
        write_config_credential_state_file(&state_path, &committed_state)?;
        after_stage(CredentialPublicationStage::CommittedState)?;
        Ok(readback_config)
    })();

    match transaction {
        Ok(config) => Ok(config),
        Err(error) => {
            if let Err(rollback_error) = restore_credential_transaction(
                config_path,
                secrets_path,
                &previous_config,
                &previous_keyring,
                secret_store_changed,
                previous_state.credential_generation,
                &previous_state.bindings,
                &mut write_secret,
            ) {
                return Err(format!(
                    "{error}; rollback failed and credentials remain fail-closed: {rollback_error}"
                ));
            }
            Err(error)
        }
    }
}

pub(crate) fn read_bound_credential(
    app: &tauri::AppHandle,
    service: CredentialService,
) -> Result<(AppConfigToml, Option<String>), String> {
    read_bound_credential_paths_with(
        &get_config_path(app),
        &get_secrets_path(app),
        &|| load_credential_binding_key(app),
        service,
        || get_keyring_secret(app, service.keyring_key()),
    )
}

pub(crate) fn update_bound_credential<MutateConfig>(
    app: &tauri::AppHandle,
    service: CredentialService,
    secret_update: CredentialSecretUpdate,
    mutate_config: MutateConfig,
) -> Result<AppConfigToml, String>
where
    MutateConfig: FnOnce(&mut AppConfigToml),
{
    update_bound_credential_paths_with(
        &get_config_path(app),
        &get_secrets_path(app),
        &|| load_credential_binding_key(app),
        service,
        secret_update,
        mutate_config,
        || get_keyring_secret(app, service.keyring_key()),
        |secret| set_keyring_secret(app, service.keyring_key(), secret),
        |_| Ok(()),
    )
}

pub(crate) fn read_config_toml_optional_strict(path: &Path) -> Result<AppConfigToml, String> {
    match fs::read_to_string(path) {
        Ok(raw) => {
            if raw.trim().is_empty() {
                Ok(AppConfigToml::default())
            } else {
                toml::from_str(&raw).map_err(|_| {
                    format!(
                        "Failed to inspect {} while migrating Dropbox credential state",
                        path.display()
                    )
                })
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(AppConfigToml::default()),
        Err(_) => Err(format!(
            "Failed to inspect {} while migrating Dropbox credential state",
            path.display()
        )),
    }
}

fn read_config_files_unlocked(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<AppConfigToml, String> {
    let mut config = read_config_toml_optional_strict(config_path)?;
    let secrets = read_config_toml_optional_strict(secrets_path)?;
    merge_config(&mut config, secrets);
    if sync_backend_state_path_from_secrets_path(secrets_path).exists() {
        config.dropbox_tokens = None;
        config.dropbox_promotion_journal = None;
    }
    if let Some((device_config, device_secrets)) = device_config_pair_for(config_path) {
        match read_config_files_verified_unlocked(&device_config, &device_secrets) {
            Ok(device) => {
                copy_device_config_keys(&mut config, &device, true);
            }
            Err(error) => log::warn!("Failed to read device-level settings: {error}"),
        }
    }
    Ok(config)
}

pub(crate) fn is_device_config_key(key: &str) -> bool {
    matches!(
        key,
        "disable_hardware_acceleration" | "autostart_startup_flag_migrated"
    ) || key.starts_with("app_lock_")
}

fn device_config_pair_for(config_path: &Path) -> Option<(PathBuf, PathBuf)> {
    let device_dir = crate::workspaces::device_dir_of_workspace_dir(config_path.parent()?)?;
    Some((
        device_dir.join(CONFIG_FILE_NAME),
        device_dir.join(SECRETS_FILE_NAME),
    ))
}

fn copy_device_config_keys(
    target: &mut AppConfigToml,
    source: &AppConfigToml,
    include_absent: bool,
) -> bool {
    let source = config_as_object(source);
    let mut map = config_as_object(target);
    let keys: Vec<String> = map
        .keys()
        .chain(source.keys())
        .filter(|key| is_device_config_key(key))
        .cloned()
        .collect();
    let mut changed = false;
    for key in keys {
        let value = source.get(&key).filter(|value| !value.is_null()).cloned();
        if value.is_none() && !include_absent {
            continue;
        }
        if map.get(&key).filter(|value| !value.is_null()) != value.as_ref() {
            changed = true;
            match value {
                Some(value) => map.insert(key, value),
                None => map.remove(&key),
            };
        }
    }
    if changed {
        *target = object_as_config(map);
    }
    changed
}

fn load_or_migrate_dropbox_credential_state_unlocked(
    app: &tauri::AppHandle,
) -> Result<DropboxCredentialStateFile, String> {
    let state_path = get_sync_backend_state_path(app);
    load_or_migrate_dropbox_credential_state_paths_unlocked(
        &get_config_path(app),
        &get_secrets_path(app),
        &state_path,
    )
}

pub(crate) fn load_or_migrate_dropbox_credential_state_paths_unlocked(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
) -> Result<DropboxCredentialStateFile, String> {
    recover_config_publication_unlocked(config_path, secrets_path)?;
    if let Some(state) = read_dropbox_credential_state_file(state_path)? {
        return Ok(state);
    }

    let mut config = read_config_toml_optional_strict(config_path)?;
    let secrets = read_config_toml_optional_strict(secrets_path)?;
    merge_config(&mut config, secrets);

    let backend = config
        .sync_backend
        .as_deref()
        .map(str::trim)
        .and_then(normalize_backend)
        .unwrap_or("off")
        .to_string();
    let state = DropboxCredentialStateFile {
        token_fallback: config.dropbox_tokens.take(),
        promotion_journal: config.dropbox_promotion_journal.take(),
        sync_backend_marker: backend,
        ..DropboxCredentialStateFile::default()
    };

    write_dropbox_credential_state_file(state_path, &state)?;
    write_config_files_unlocked(config_path, secrets_path, &config)?;
    Ok(state)
}

pub(crate) fn dropbox_credential_state_path_records_no_journal(
    state_path: &Path,
) -> Result<bool, String> {
    let _credential_guard = lock_dropbox_credential_state()?;
    Ok(read_dropbox_credential_state_file(state_path)?
        .is_some_and(|state| state.promotion_journal.is_none()))
}

pub(crate) fn dropbox_credential_state_records_no_journal(
    app: &tauri::AppHandle,
) -> Result<bool, String> {
    dropbox_credential_state_path_records_no_journal(&get_sync_backend_state_path(app))
}

pub(crate) fn read_dropbox_credential_state(
    app: &tauri::AppHandle,
) -> Result<DropboxCredentialStateFile, String> {
    let _credential_guard = lock_dropbox_credential_state()?;
    load_or_migrate_dropbox_credential_state_unlocked(app)
}

fn update_dropbox_credential_state_paths_unlocked<F>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    update: F,
) -> Result<DropboxCredentialStateFile, String>
where
    F: FnOnce(&mut DropboxCredentialStateFile) -> Result<(), String>,
{
    let mut state = load_or_migrate_dropbox_credential_state_paths_unlocked(
        config_path,
        secrets_path,
        state_path,
    )?;
    update(&mut state)?;
    state.generation = state
        .generation
        .checked_add(1)
        .ok_or_else(|| "Dropbox credential state generation overflowed".to_string())?;
    write_dropbox_credential_state_file(state_path, &state)?;
    Ok(state)
}

fn update_dropbox_credential_state_unlocked<F>(
    app: &tauri::AppHandle,
    update: F,
) -> Result<DropboxCredentialStateFile, String>
where
    F: FnOnce(&mut DropboxCredentialStateFile) -> Result<(), String>,
{
    update_dropbox_credential_state_paths_unlocked(
        &get_config_path(app),
        &get_secrets_path(app),
        &get_sync_backend_state_path(app),
        update,
    )
}

pub(crate) fn update_dropbox_credential_state<F>(
    app: &tauri::AppHandle,
    update: F,
) -> Result<DropboxCredentialStateFile, String>
where
    F: FnOnce(&mut DropboxCredentialStateFile) -> Result<(), String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    update_dropbox_credential_state_unlocked(app, update)
}

fn legacy_secrets(config: &mut AppConfigToml) -> [(&'static str, &mut Option<String>); 8] {
    [
        (KEYRING_WEB_DAV_PASSWORD, &mut config.webdav_password),
        (KEYRING_CLOUD_TOKEN, &mut config.cloud_token),
        (KEYRING_DROPBOX_TOKENS, &mut config.dropbox_tokens),
        (KEYRING_AI_OPENAI, &mut config.ai_key_openai),
        (
            KEYRING_AI_OPENAI_COMPATIBLE,
            &mut config.ai_key_openai_compatible,
        ),
        (KEYRING_AI_ANTHROPIC, &mut config.ai_key_anthropic),
        (KEYRING_AI_GEMINI, &mut config.ai_key_gemini),
        (
            KEYRING_EMAIL_CAPTURE_PASSWORD,
            &mut config.email_capture_password,
        ),
    ]
}

fn move_legacy_secrets_with(
    config: &mut AppConfigToml,
    mut store: impl FnMut(&str, String) -> Result<(), String>,
) -> Vec<(&'static str, String)> {
    let mut stored = Vec::new();
    for (key, slot) in legacy_secrets(config) {
        let Some(value) = slot.clone() else { continue };
        if store(key, value.clone()).is_ok() {
            *slot = None;
            stored.push((key, value));
        }
    }
    stored
}

fn forget_stored_legacy_secrets(config: &mut AppConfigToml, stored: &[(&'static str, String)]) {
    for (key, slot) in legacy_secrets(config) {
        if stored
            .iter()
            .any(|(stored_key, value)| *stored_key == key && slot.as_ref() == Some(value))
        {
            *slot = None;
        }
    }
}

pub(crate) fn migrate_legacy_secrets(
    app: &tauri::AppHandle,
    config: &mut AppConfigToml,
) -> Result<(), String> {
    if !keyring_enabled() {
        return Ok(());
    }
    let stored = move_legacy_secrets_with(config, |key, value| {
        set_keyring_secret(app, key, Some(value))
    });
    if stored.is_empty() {
        return Ok(());
    }
    let mut current = read_config_before_legacy_secret_migration(app)?;
    forget_stored_legacy_secrets(&mut current, &stored);
    write_config_files(&get_config_path(app), &get_secrets_path(app), &current)
}

fn keyring_service(app: &tauri::AppHandle) -> String {
    keyring_service_name(
        &app.config().identifier,
        crate::workspaces::active_workspace_id(),
    )
}

pub(crate) fn keyring_service_name(identifier: &str, workspace: Option<&str>) -> String {
    match workspace {
        Some(id) => format!("{identifier}:secrets:{id}"),
        None => format!("{identifier}:secrets"),
    }
}

const WORKSPACE_KEYRING_KEYS: &[&str] = &[
    KEYRING_WEB_DAV_PASSWORD,
    KEYRING_CLOUD_TOKEN,
    KEYRING_DROPBOX_TOKENS,
    KEYRING_AI_OPENAI,
    KEYRING_AI_OPENAI_COMPATIBLE,
    KEYRING_AI_ANTHROPIC,
    KEYRING_AI_GEMINI,
    KEYRING_EMAIL_CAPTURE_PASSWORD,
    KEYRING_CREDENTIAL_BINDING_HMAC,
    crate::sync::KEYRING_DROPBOX_PROMOTION_JOURNAL,
    crate::sync_encryption::KEYRING_SYNC_ENCRYPTION_KEY,
];

pub(crate) fn delete_workspace_keyring_entries(app: &tauri::AppHandle, workspace: &str) {
    if !keyring_enabled() {
        return;
    }
    #[cfg(target_os = "linux")]
    if uses_secret_portal() {
        return;
    }
    let identifier = &app.config().identifier;
    let service = keyring_service_name(identifier, Some(workspace));
    let config_path = crate::workspaces::workspace_dir(
        &crate::storage::get_device_config_dir(app),
        Some(workspace),
    )
    .join(CONFIG_FILE_NAME);
    let keys: Vec<String> = WORKSPACE_KEYRING_KEYS
        .iter()
        .map(|key| key.to_string())
        .chain([crate::gmail_capture::vault_name(identifier, &config_path)])
        .collect();
    let delete_all = move || {
        for key in keys {
            if let Ok(entry) = Entry::new(&service, &key) {
                let _ = entry.delete_password();
            }
        }
        Ok::<(), String>(())
    };
    #[cfg(target_os = "linux")]
    let deleted = PASSWORD_STORE_PATIENCE.read(delete_all);
    #[cfg(not(target_os = "linux"))]
    let deleted = delete_all();
    if let Err(error) = deleted {
        log::warn!("Passwords of a deleted workspace may remain: {error}");
    }
}

fn keyring_entry(app: &tauri::AppHandle, key: &str) -> Result<Entry, String> {
    Entry::new(&keyring_service(app), key).map_err(|e| e.to_string())
}

#[cfg(any(target_os = "linux", test))]
struct PasswordStorePatience {
    limit: std::time::Duration,
    late_answers: std::sync::atomic::AtomicUsize,
    turn: std::sync::Mutex<()>,
    save_check_answered_at: std::sync::Mutex<Option<std::time::Instant>>,
}

#[cfg(any(target_os = "linux", test))]
impl PasswordStorePatience {
    const fn new(limit: std::time::Duration) -> Self {
        Self {
            limit,
            late_answers: std::sync::atomic::AtomicUsize::new(0),
            turn: std::sync::Mutex::new(()),
            save_check_answered_at: std::sync::Mutex::new(None),
        }
    }

    fn refuse_while_unanswered(&self) -> Result<(), String> {
        if self.late_answers.load(std::sync::atomic::Ordering::SeqCst) == 0 {
            Ok(())
        } else {
            Err(PASSWORD_STORE_SILENT.to_string())
        }
    }

    fn require_answer_before_save(
        &'static self,
        check: impl FnOnce() -> Result<(), String> + Send + 'static,
    ) -> Result<(), String> {
        self.refuse_while_unanswered()?;
        let mut answered_at = self
            .save_check_answered_at
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if answered_at.is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(60)) {
            return Ok(());
        }
        let _ = self.read(check);
        self.refuse_while_unanswered()?;
        *answered_at = Some(std::time::Instant::now());
        Ok(())
    }

    fn read<Value: Send + 'static>(
        &'static self,
        read: impl FnOnce() -> Result<Value, String> + Send + 'static,
    ) -> Result<Value, String> {
        self.ask(move || (read(), || ()))
    }

    fn write(
        &'static self,
        read_current: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
        write: impl Fn(Option<String>) -> Result<(), String> + Send + 'static,
        value: Option<String>,
    ) -> Result<(), String> {
        self.ask(move || {
            let mut replaced = None;
            let written = read_current().and_then(|current| {
                write(value)?;
                replaced = Some(current);
                Ok(())
            });
            let restore_replaced = move || {
                if let Some(Err(error)) = replaced.map(write) {
                    log::warn!("A late password store write could not be undone: {error}");
                }
            };
            (written, restore_replaced)
        })
    }

    fn ask<Value: Send + 'static, Undo: FnOnce()>(
        &'static self,
        work: impl FnOnce() -> (Result<Value, String>, Undo) + Send + 'static,
    ) -> Result<Value, String> {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        self.refuse_while_unanswered()?;
        let settled = std::sync::Arc::new(AtomicBool::new(false));
        let settled_by_worker = settled.clone();
        let (answer, answered) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _turn = self
                .turn
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let (value, undo) = work();
            let _ = answer.send(value);
            if settled_by_worker.swap(true, SeqCst) {
                undo();
                self.late_answers.fetch_sub(1, SeqCst);
            }
        });
        if let Ok(value) = answered.recv_timeout(self.limit) {
            return value;
        }
        self.late_answers.fetch_add(1, SeqCst);
        if settled.swap(true, SeqCst) {
            self.late_answers.fetch_sub(1, SeqCst);
            return answered
                .try_recv()
                .unwrap_or_else(|_| Err("The system password store failed".to_string()));
        }
        log::warn!(
            "System password store did not answer in time extra.releaseCheck=v1.4.2/password-store-timeout outcome=unavailable"
        );
        Err(PASSWORD_STORE_SILENT.to_string())
    }
}

#[cfg(target_os = "linux")]
static PASSWORD_STORE_PATIENCE: PasswordStorePatience =
    PasswordStorePatience::new(std::time::Duration::from_secs(20));

pub(crate) fn get_keyring_secret(
    app: &tauri::AppHandle,
    key: &str,
) -> Result<Option<String>, String> {
    if !keyring_enabled() {
        return Ok(None);
    }
    #[cfg(target_os = "linux")]
    {
        let app = app.clone();
        let key = key.to_string();
        return PASSWORD_STORE_PATIENCE.read(move || read_keyring_secret(&app, &key));
    }
    #[cfg(not(target_os = "linux"))]
    read_keyring_secret(app, key)
}

fn read_keyring_secret(app: &tauri::AppHandle, key: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    if uses_secret_portal() {
        return crate::portal_secrets::get(
            &get_secrets_path(app).with_file_name("portal-secrets.keyring"),
            &keyring_service(app),
            key,
        );
    }
    let entry = keyring_entry(app, key)?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn set_keyring_secret(
    app: &tauri::AppHandle,
    key: &str,
    value: Option<String>,
) -> Result<(), String> {
    if !keyring_enabled() {
        return Err("Portable mode stores secrets in secrets.toml".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let stores_credential = value
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());
        let (reading_app, reading_key) = (app.clone(), key.to_string());
        let (writing_app, writing_key) = (app.clone(), key.to_string());
        PASSWORD_STORE_PATIENCE.write(
            move || read_keyring_secret(&reading_app, &reading_key),
            move |value| write_keyring_secret(&writing_app, &writing_key, value),
            value,
        )?;
        if stores_credential && crate::install::is_snap() {
            let diagnostic = format!(
                "Snap encrypted credential write verified extra.releaseCheck=v1.3.10/snap-secret-portal"
            );
            crate::logging::append_native_log_line(app, &diagnostic);
        }
        return Ok(());
    }
    #[cfg(not(target_os = "linux"))]
    write_keyring_secret(app, key, value)
}

#[cfg(target_os = "linux")]
pub(crate) fn require_answering_password_store(app: &tauri::AppHandle) -> Result<(), String> {
    if !keyring_enabled() {
        return Ok(());
    }
    let checked_app = app.clone();
    PASSWORD_STORE_PATIENCE
        .require_answer_before_save(move || {
            write_keyring_secret(&checked_app, KEYRING_SAVE_CHECK, Some("ready".to_string()))?;
            write_keyring_secret(&checked_app, KEYRING_SAVE_CHECK, None)
        })
        .inspect_err(|message| {
            if let Err(error) = app.emit(KEYRING_FALLBACK_WARNING_EVENT, message.as_str()) {
                log::warn!("Failed to emit password store warning: {error}");
            }
        })
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn require_answering_password_store(_app: &tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

fn write_keyring_secret(
    app: &tauri::AppHandle,
    key: &str,
    value: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if uses_secret_portal() {
        return crate::portal_secrets::set(
            &get_secrets_path(app).with_file_name("portal-secrets.keyring"),
            &keyring_service(app),
            key,
            value,
        );
    }
    let entry = keyring_entry(app, key)?;
    match value {
        Some(value) if !value.trim().is_empty() => {
            entry.set_password(value.trim()).map_err(|e| e.to_string())
        }
        _ => match entry.delete_password() {
            Ok(_) => Ok(()),
            Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        },
    }
}

#[tauri::command(async)]
pub(crate) fn get_ai_key(app: tauri::AppHandle, provider: String) -> Option<String> {
    let _config_guard = lock_config_read_modify_write().ok()?;
    let mut config = read_config(&app);
    let (key_name, legacy_value) = match provider.as_str() {
        "openai" => (KEYRING_AI_OPENAI, config.ai_key_openai.clone()),
        "openai-compatible" => (
            KEYRING_AI_OPENAI_COMPATIBLE,
            config.ai_key_openai_compatible.clone(),
        ),
        "anthropic" => (KEYRING_AI_ANTHROPIC, config.ai_key_anthropic.clone()),
        "gemini" => (KEYRING_AI_GEMINI, config.ai_key_gemini.clone()),
        _ => return None,
    };
    if let Ok(Some(value)) = get_keyring_secret(&app, key_name) {
        return Some(value);
    }
    if let Some(legacy) = legacy_value {
        if set_keyring_secret(&app, key_name, Some(legacy.clone())).is_ok() {
            match provider.as_str() {
                "openai" => config.ai_key_openai = None,
                "openai-compatible" => config.ai_key_openai_compatible = None,
                "anthropic" => config.ai_key_anthropic = None,
                "gemini" => config.ai_key_gemini = None,
                _ => {}
            }

            if let Err(error) =
                write_config_files(&get_config_path(&app), &get_secrets_path(&app), &config)
            {
                log::warn!("Failed to clear the migrated plaintext AI key: {error}");
                emit_keyring_fallback_warning(&app, ai_key_label(&provider));
            }
        }
        return Some(legacy);
    }
    None
}

fn ai_key_label(provider: &str) -> &'static str {
    match provider {
        "openai" => "OpenAI API key",
        "openai-compatible" => "OpenAI-compatible API key",
        "anthropic" => "Anthropic API key",
        "gemini" => "Gemini API key",
        _ => "Secret",
    }
}

#[tauri::command(async)]
pub(crate) fn set_ai_key(
    app: tauri::AppHandle,
    provider: String,
    value: Option<String>,
) -> Result<(), String> {
    require_answering_password_store(&app)?;
    let _config_guard = lock_config_read_modify_write()?;
    let next_value = value.and_then(|v| {
        let trimmed = v.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    let key_name = match provider.as_str() {
        "openai" => KEYRING_AI_OPENAI,
        "openai-compatible" => KEYRING_AI_OPENAI_COMPATIBLE,
        "anthropic" => KEYRING_AI_ANTHROPIC,
        "gemini" => KEYRING_AI_GEMINI,
        _ => return Ok(()),
    };
    let mut config = read_config_for_update(&app)?;
    match set_keyring_secret(&app, key_name, next_value.clone()) {
        Ok(_) => {
            match provider.as_str() {
                "openai" => config.ai_key_openai = None,
                "openai-compatible" => config.ai_key_openai_compatible = None,
                "anthropic" => config.ai_key_anthropic = None,
                "gemini" => config.ai_key_gemini = None,
                _ => {}
            }

            write_config_files(&get_config_path(&app), &get_secrets_path(&app), &config)
        }
        Err(_) => {
            let should_emit_warning = next_value.is_some();
            match provider.as_str() {
                "openai" => config.ai_key_openai = next_value,
                "openai-compatible" => config.ai_key_openai_compatible = next_value,
                "anthropic" => config.ai_key_anthropic = next_value,
                "gemini" => config.ai_key_gemini = next_value,
                _ => {}
            }
            if should_emit_warning {
                emit_keyring_fallback_warning(&app, ai_key_label(&provider));
            }
            write_config_files(&get_config_path(&app), &get_secrets_path(&app), &config)
        }
    }
}

fn ai_key_storage<'a>(
    config: &'a mut AppConfigToml,
    provider: &str,
) -> Result<(&'static str, &'a mut Option<String>), String> {
    match provider {
        "openai" => Ok((KEYRING_AI_OPENAI, &mut config.ai_key_openai)),
        "openai-compatible" => Ok((
            KEYRING_AI_OPENAI_COMPATIBLE,
            &mut config.ai_key_openai_compatible,
        )),
        "anthropic" => Ok((KEYRING_AI_ANTHROPIC, &mut config.ai_key_anthropic)),
        "gemini" => Ok((KEYRING_AI_GEMINI, &mut config.ai_key_gemini)),
        _ => Err("Unknown AI key provider".to_string()),
    }
}

fn read_ai_key_strict_paths_with<ReadSecret>(
    config_path: &Path,
    secrets_path: &Path,
    provider: &str,
    read_secret: ReadSecret,
) -> Result<String, String>
where
    ReadSecret: FnOnce(&str) -> Result<Option<String>, String>,
{
    let mut config = read_config_files_verified(config_path, secrets_path)?;
    let paired_slot_in_plaintext = paired_openai_slot_in_plaintext(&config, provider);
    let (key_name, plaintext) = ai_key_storage(&mut config, provider)?;
    match read_secret(key_name) {
        Ok(Some(value)) => Ok(value),
        Ok(None) => Ok(plaintext.clone().unwrap_or_default()),
        Err(error) => match plaintext.clone().filter(|value| !value.is_empty()) {
            Some(value) => Ok(value),
            None if paired_slot_in_plaintext => Ok(String::new()),
            None => Err(error),
        },
    }
}

fn holds_plaintext_key(value: &Option<String>) -> bool {
    value.as_deref().is_some_and(|value| !value.is_empty())
}

fn paired_openai_slot_in_plaintext(config: &AppConfigToml, provider: &str) -> bool {
    match provider {
        "openai" => holds_plaintext_key(&config.ai_key_openai_compatible),
        "openai-compatible" => holds_plaintext_key(&config.ai_key_openai),
        _ => false,
    }
}

fn write_ai_key_strict_paths_with<ReadSecret, WriteSecret>(
    config_path: &Path,
    secrets_path: &Path,
    provider: &str,
    value: Option<String>,
    keyring_available: bool,
    read_secret: ReadSecret,
    write_secret: WriteSecret,
) -> Result<bool, String>
where
    ReadSecret: FnOnce(&str) -> Result<Option<String>, String>,
    WriteSecret: FnOnce(&str, Option<String>) -> Result<(), String>,
{
    let value = value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let mut config = read_config_files_verified(config_path, secrets_path)?;
    let (key_name, plaintext) = ai_key_storage(&mut config, provider)?;
    let slot_in_plaintext = holds_plaintext_key(plaintext);
    let keyring_write = keyring_available
        .then(|| read_secret(key_name).and_then(|_| write_secret(key_name, value.clone())));
    let stored_in_keyring = matches!(keyring_write, Some(Ok(())));
    let clearing = value.is_none();
    let plaintext_fallback = keyring_available && !stored_in_keyring && !clearing;
    *plaintext = if stored_in_keyring { None } else { value };
    write_config_files(config_path, secrets_path, &config)?;
    match keyring_write {
        Some(Err(error)) if clearing && !slot_in_plaintext => Err(error),
        _ => Ok(plaintext_fallback),
    }
}

#[tauri::command(async)]
pub(crate) fn get_ai_key_strict(app: tauri::AppHandle, provider: String) -> Result<String, String> {
    let _config_guard = lock_config_read_modify_write()?;
    read_ai_key_strict_paths_with(
        &get_config_path(&app),
        &get_secrets_path(&app),
        &provider,
        |key| get_keyring_secret(&app, key),
    )
}

#[tauri::command(async)]
pub(crate) fn set_ai_key_strict(
    app: tauri::AppHandle,
    provider: String,
    value: Option<String>,
) -> Result<(), String> {
    require_answering_password_store(&app)?;
    let _config_guard = lock_config_read_modify_write()?;
    let plaintext_fallback = write_ai_key_strict_paths_with(
        &get_config_path(&app),
        &get_secrets_path(&app),
        &provider,
        value,
        keyring_enabled(),
        |key| get_keyring_secret(&app, key),
        |key, secret| set_keyring_secret(&app, key, secret),
    )?;
    if plaintext_fallback {
        emit_keyring_fallback_warning(&app, ai_key_label(&provider));
    }
    Ok(())
}

fn normalize_backend(value: &str) -> Option<&str> {
    match value {
        "off" | "file" | "webdav" | "cloud" | "cloudkit" => Some(value),
        _ => None,
    }
}

fn normalize_sync_cloud_provider(value: &str) -> Option<&str> {
    match value {
        "selfhosted" | "dropbox" => Some(value),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)]
enum SyncSnapshotSecret {
    Known(String),
    Opaque,
}

impl SyncSnapshotSecret {
    fn value(&self) -> Option<&str> {
        match self {
            Self::Known(value) => Some(value),
            Self::Opaque => None,
        }
    }

    fn authority(&self) -> &'static str {
        match self {
            Self::Known(_) => "known",
            Self::Opaque => "opaque",
        }
    }
}

fn sync_configuration_snapshot_value(
    config: &AppConfigToml,
    webdav_password: SyncSnapshotSecret,
    cloud_token: SyncSnapshotSecret,
    cloud_provider: &str,
    cloud_provider_authority: &str,
) -> Value {
    serde_json::json!({
        "backend": config
            .sync_backend
            .as_deref()
            .and_then(|value| normalize_backend(value.trim()))
            .unwrap_or("off"),


        "syncPath": config.sync_path.clone().unwrap_or_default(),
        "webdav": {
            "url": config.webdav_url.clone().unwrap_or_default(),
            "username": config.webdav_username.clone().unwrap_or_default(),
            "password": webdav_password.value(),
            "passwordAuthority": webdav_password.authority(),
            "hasPassword": webdav_password.value().map(|value| !value.is_empty()),
            "allowInsecureHttp": config.webdav_allow_insecure_http.as_deref() == Some("true"),
            "allowWeakFingerprint": config.webdav_allow_weak_fingerprint.as_deref() != Some("false"),
        },
        "cloudProvider": cloud_provider,
        "cloudProviderAuthority": cloud_provider_authority,
        "cloud": {
            "url": config.cloud_url.clone().unwrap_or_default(),
            "token": cloud_token.value(),
            "tokenAuthority": cloud_token.authority(),
            "allowInsecureHttp": config.cloud_allow_insecure_http.as_deref() == Some("true"),
            "rememberToken": false,
        },
    })
}

#[cfg(test)]
fn sync_snapshot_secret_with(
    keyring: Result<Option<String>, String>,
    fallback: Result<Option<String>, String>,
) -> SyncSnapshotSecret {
    match (keyring, fallback) {
        (Ok(Some(secret)), _) | (Ok(None), Ok(Some(secret))) | (Err(_), Ok(Some(secret))) => {
            SyncSnapshotSecret::Known(secret)
        }
        (Ok(None), Ok(None)) => SyncSnapshotSecret::Known(String::new()),
        (Ok(None), Err(_)) | (Err(_), Ok(None)) | (Err(_), Err(_)) => SyncSnapshotSecret::Opaque,
    }
}

#[cfg(test)]
fn read_snapshot_config_paths(
    config_path: &Path,
    secrets_path: &Path,
) -> Result<
    (
        AppConfigToml,
        Result<Option<String>, String>,
        Result<Option<String>, String>,
    ),
    String,
> {
    let mut config = read_config_toml_optional_strict(config_path)?;
    let public_webdav_password = config.webdav_password.clone();
    let public_cloud_token = config.cloud_token.clone();
    let secrets = read_config_toml_optional_strict(secrets_path);
    match secrets {
        Ok(secrets) => {
            let webdav_password = Ok(secrets.webdav_password.clone().or(public_webdav_password));
            let cloud_token = Ok(secrets.cloud_token.clone().or(public_cloud_token));
            merge_config(&mut config, secrets);
            Ok((config, webdav_password, cloud_token))
        }
        Err(error) => Ok((config, Err(error.clone()), Err(error))),
    }
}

#[cfg(test)]
fn read_sync_configuration_pair_paths_with<AfterStateRead>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    after_state_read: AfterStateRead,
) -> Result<
    (
        (
            AppConfigToml,
            Result<Option<String>, String>,
            Result<Option<String>, String>,
        ),
        DropboxCredentialStateFile,
    ),
    String,
>
where
    AfterStateRead: FnOnce(),
{
    let _credential_guard = lock_dropbox_credential_state()?;
    let (_, state) = read_sync_backend_publication_state_paths_unlocked_with(
        config_path,
        secrets_path,
        state_path,
        after_state_read,
    )?;
    let (mut config, webdav_fallback, cloud_fallback) =
        read_snapshot_config_paths(config_path, secrets_path)?;

    config.sync_backend = Some(
        normalize_backend(state.sync_backend_marker.trim())
            .expect("validated Dropbox backend marker")
            .to_string(),
    );
    let configs = (config, webdav_fallback, cloud_fallback);
    Ok((configs, state))
}

fn read_sync_configuration_pair(
    app: &tauri::AppHandle,
    require_webdav_password: bool,
    require_cloud_token: bool,
) -> Result<
    (
        AppConfigToml,
        SyncSnapshotSecret,
        SyncSnapshotSecret,
        DropboxCredentialStateFile,
    ),
    String,
> {
    let config_path = get_config_path(app);
    let secrets_path = get_secrets_path(app);
    let state_path = get_sync_backend_state_path(app);
    let _credential_guard = lock_dropbox_credential_state()?;
    let (_, provider_state) = read_sync_backend_publication_state_paths_unlocked_with(
        &config_path,
        &secrets_path,
        &state_path,
        || {},
    )?;
    let mut config = read_config_files_verified_unlocked(&config_path, &secrets_path)?;
    config.sync_backend = Some(
        normalize_backend(provider_state.sync_backend_marker.trim())
            .expect("validated Dropbox backend marker")
            .to_string(),
    );
    let webdav_password = resolve_sync_snapshot_secret_unlocked(
        &config_path,
        &secrets_path,
        &|| load_credential_binding_key(app),
        &config,
        CredentialService::Webdav,
        get_keyring_secret(app, KEYRING_WEB_DAV_PASSWORD),
        sync_snapshot_credential_required(
            &config,
            &provider_state.cloud_provider,
            CredentialService::Webdav,
            require_webdav_password,
        ),
    )?;
    let cloud_token = resolve_sync_snapshot_secret_unlocked(
        &config_path,
        &secrets_path,
        &|| load_credential_binding_key(app),
        &config,
        CredentialService::Cloud,
        get_keyring_secret(app, KEYRING_CLOUD_TOKEN),
        sync_snapshot_credential_required(
            &config,
            &provider_state.cloud_provider,
            CredentialService::Cloud,
            require_cloud_token,
        ),
    )?;
    Ok((config, webdav_password, cloud_token, provider_state))
}

fn read_raw_sync_backend_path_unlocked(config_path: &Path) -> Result<String, String> {
    Ok(read_config_toml_optional_strict(config_path)?
        .sync_backend
        .unwrap_or_else(|| "off".to_string()))
}

fn read_sync_backend_publication_state_paths_unlocked_with<AfterRawRead>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    after_raw_read: AfterRawRead,
) -> Result<(String, DropboxCredentialStateFile), String>
where
    AfterRawRead: FnOnce(),
{
    let state = load_or_migrate_dropbox_credential_state_paths_unlocked(
        config_path,
        secrets_path,
        state_path,
    )?;
    let mut raw_backend = read_raw_sync_backend_path_unlocked(config_path)?;
    after_raw_read();
    let marker = normalize_backend(state.sync_backend_marker.trim())
        .expect("validated Dropbox backend marker");
    if raw_backend.trim() != marker {
        let mut config = read_config_files_verified_unlocked(config_path, secrets_path)?;
        config.sync_backend = Some(marker.to_string());
        write_config_files_with_backend_authority_unlocked(
            config_path,
            secrets_path,
            &config,
            false,
        )?;
        raw_backend = read_raw_sync_backend_path_unlocked(config_path)?;
        if raw_backend.trim() != marker {
            return Err(
                "Sync backend failed torn-publication reconciliation read-back verification"
                    .to_string(),
            );
        }
    }
    Ok((raw_backend, state))
}

pub(crate) fn read_sync_backend_publication_state_paths_with<AfterRawRead>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    after_raw_read: AfterRawRead,
) -> Result<(String, DropboxCredentialStateFile), String>
where
    AfterRawRead: FnOnce(),
{
    let _credential_guard = lock_dropbox_credential_state()?;
    read_sync_backend_publication_state_paths_unlocked_with(
        config_path,
        secrets_path,
        state_path,
        after_raw_read,
    )
}

pub(crate) fn read_sync_backend_publication_state(
    app: &tauri::AppHandle,
) -> Result<(String, DropboxCredentialStateFile), String> {
    read_sync_backend_publication_state_paths_with(
        &get_config_path(app),
        &get_secrets_path(app),
        &get_sync_backend_state_path(app),
        || {},
    )
}

fn publish_sync_backend_paths_unlocked_with<AfterRawReadback>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    backend: &str,
    after_raw_readback: AfterRawReadback,
) -> Result<(), String>
where
    AfterRawReadback: FnOnce() -> Result<(), String>,
{
    let normalized =
        normalize_backend(backend.trim()).ok_or_else(|| "Invalid sync backend".to_string())?;

    load_or_migrate_dropbox_credential_state_paths_unlocked(config_path, secrets_path, state_path)?;
    let mut config = read_config_files_verified_unlocked(config_path, secrets_path)?;
    config.sync_backend = Some(normalized.to_string());
    write_config_files_with_backend_authority_unlocked(config_path, secrets_path, &config, false)?;
    if read_raw_sync_backend_path_unlocked(config_path)?.trim() != normalized {
        return Err("Sync backend failed durable config read-back verification".to_string());
    }
    after_raw_readback()?;

    update_dropbox_credential_state_paths_unlocked(
        config_path,
        secrets_path,
        state_path,
        |state| {
            state.sync_backend_marker = normalized.to_string();
            Ok(())
        },
    )?;
    let marker_readback = read_dropbox_credential_state_file(state_path)?
        .ok_or_else(|| "Sync backend marker disappeared after publication".to_string())?;
    if marker_readback.sync_backend_marker.trim() != normalized {
        return Err("Sync backend failed durable marker read-back verification".to_string());
    }

    let (final_raw, final_state) = read_sync_backend_publication_state_paths_unlocked_with(
        config_path,
        secrets_path,
        state_path,
        || {},
    )?;
    if final_raw.trim() != normalized || final_state.sync_backend_marker.trim() != normalized {
        return Err("Sync backend failed final durable pair verification".to_string());
    }
    Ok(())
}

fn publish_sync_backend_paths_with<AfterRawReadback>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    backend: &str,
    after_raw_readback: AfterRawReadback,
) -> Result<(), String>
where
    AfterRawReadback: FnOnce() -> Result<(), String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    publish_sync_backend_paths_unlocked_with(
        config_path,
        secrets_path,
        state_path,
        backend,
        after_raw_readback,
    )
}

fn normalize_obsidian_scan_folders(scan_folders: Vec<String>) -> Vec<String> {
    let mut normalized: Vec<String> = Vec::new();
    for raw in scan_folders {
        let trimmed = raw.trim().replace('\\', "/");
        let value = if trimmed.is_empty() || trimmed == "/" {
            "/".to_string()
        } else {
            trimmed
                .trim_start_matches('/')
                .trim_end_matches('/')
                .to_string()
        };
        if value.is_empty() || normalized.iter().any(|existing| existing == &value) {
            continue;
        }
        normalized.push(value);
    }
    if normalized.is_empty() {
        default_obsidian_scan_folders()
    } else {
        normalized
    }
}

fn normalize_obsidian_new_task_format(value: String) -> String {
    match value.trim() {
        "inline" => "inline".to_string(),
        "tasknotes" => "tasknotes".to_string(),
        _ => "auto".to_string(),
    }
}

fn normalize_obsidian_config_payload(payload: ObsidianConfigPayload) -> ObsidianConfigPayload {
    let vault_path = payload.vault_path.and_then(|value| {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    let vault_name = if !payload.vault_name.trim().is_empty() {
        payload.vault_name.trim().to_string()
    } else if let Some(path) = vault_path.as_ref() {
        Path::new(path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        String::new()
    };
    let last_scanned_at = payload.last_scanned_at.and_then(|value| {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });

    ObsidianConfigPayload {
        enabled: payload.enabled && vault_path.is_some(),
        vault_path,
        vault_name,
        scan_folders: normalize_obsidian_scan_folders(payload.scan_folders),
        inbox_file: normalize_obsidian_inbox_file(&payload.inbox_file),
        task_notes_include_archived: payload.task_notes_include_archived,
        required_inline_tag: payload.required_inline_tag.trim().to_string(),
        dataview_metadata_enabled: payload.dataview_metadata_enabled,
        new_task_format: normalize_obsidian_new_task_format(payload.new_task_format),
        last_scanned_at,
    }
}

fn read_obsidian_config_payload(config: &AppConfigToml) -> ObsidianConfigPayload {
    let Some(raw) = config.obsidian_config.as_ref() else {
        return ObsidianConfigPayload::default();
    };
    serde_json::from_str::<ObsidianConfigPayload>(raw)
        .map(normalize_obsidian_config_payload)
        .unwrap_or_default()
}

pub(crate) fn assert_configured_obsidian_vault(
    app: &tauri::AppHandle,
    vault_path: &str,
) -> Result<(), String> {
    let configured = read_obsidian_config_payload(&read_config(app)).vault_path;
    if matches_configured_vault_path(configured.as_deref(), vault_path) {
        Ok(())
    } else {
        Err("Obsidian access is limited to the configured vault.".to_string())
    }
}

fn expand_obsidian_payload_scope(app: &tauri::AppHandle, payload: &ObsidianConfigPayload) {
    let Some(vault_path) = payload.vault_path.as_ref() else {
        return;
    };
    expand_tauri_fs_scope(app, &PathBuf::from(vault_path));
}

#[tauri::command(async)]
pub(crate) fn get_sync_backend(app: tauri::AppHandle) -> Result<String, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let (raw, state) = read_sync_backend_publication_state(&app)?;
    let marker = normalize_backend(state.sync_backend_marker.trim())
        .expect("validated Dropbox backend marker");
    if raw.trim() != marker {
        return Err("Sync backend reconciliation returned an inconsistent pair".to_string());
    }
    Ok(marker.to_string())
}

#[tauri::command(async)]
pub(crate) fn get_sync_cloud_provider(app: tauri::AppHandle) -> Result<String, String> {
    let _config_guard = lock_config_read_modify_write()?;
    Ok(read_dropbox_credential_state(&app)?.cloud_provider)
}

#[tauri::command(async)]
pub(crate) fn get_sync_cloud_provider_state(app: tauri::AppHandle) -> Result<Value, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let state = read_dropbox_credential_state(&app)?;
    Ok(serde_json::json!({
        "provider": state.cloud_provider,
        "authority": state.cloud_provider_authority,
    }))
}

#[tauri::command(async)]
pub(crate) fn get_sync_configuration_snapshot(
    app: tauri::AppHandle,
    require_webdav_password: Option<bool>,
    require_cloud_token: Option<bool>,
) -> Result<Value, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let (config, webdav_password, cloud_token, provider_state) = read_sync_configuration_pair(
        &app,
        require_webdav_password.unwrap_or(false),
        require_cloud_token.unwrap_or(false),
    )?;
    if require_webdav_password.unwrap_or(false)
        && matches!(webdav_password, SyncSnapshotSecret::Opaque)
    {
        return Err("WebDAV password authority is unavailable".to_string());
    }
    if require_cloud_token.unwrap_or(false) && matches!(cloud_token, SyncSnapshotSecret::Opaque) {
        return Err("Self-hosted cloud token authority is unavailable".to_string());
    }
    Ok(sync_configuration_snapshot_value(
        &config,
        webdav_password,
        cloud_token,
        &provider_state.cloud_provider,
        &provider_state.cloud_provider_authority,
    ))
}

#[tauri::command(async)]
pub(crate) fn set_sync_backend(app: tauri::AppHandle, backend: String) -> Result<bool, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let Some(normalized) = normalize_backend(backend.trim()) else {
        return Err("Invalid sync backend".to_string());
    };

    if normalized == "cloudkit" && crate::workspaces::active_workspace_id().is_some() {
        return Err("iCloud sync is available only in the default workspace".to_string());
    }
    publish_sync_backend_paths_with(
        &get_config_path(&app),
        &get_secrets_path(&app),
        &get_sync_backend_state_path(&app),
        normalized,
        || Ok(()),
    )?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn set_sync_cloud_provider(
    app: tauri::AppHandle,
    provider: String,
) -> Result<bool, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let Some(normalized) = normalize_sync_cloud_provider(provider.trim()) else {
        return Err("Invalid cloud sync provider".to_string());
    };

    update_dropbox_credential_state(&app, |state| {
        state.cloud_provider = normalized.to_string();
        state.cloud_provider_authority = "native".to_string();
        Ok(())
    })?;
    let persisted = read_dropbox_credential_state(&app)?;
    if persisted.cloud_provider != normalized || persisted.cloud_provider_authority != "native" {
        return Err("Cloud sync provider failed durable marker read-back verification".to_string());
    }

    let mut config = read_config_for_update(&app)?;
    config.sync_cloud_provider = Some(normalized.to_string());
    write_config_files(&get_config_path(&app), &get_secrets_path(&app), &config)?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn get_obsidian_config(app: tauri::AppHandle) -> Result<Value, String> {
    let config = read_config(&app);
    serde_json::to_value(read_obsidian_config_payload(&config)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub(crate) fn set_obsidian_config(app: tauri::AppHandle, config: Value) -> Result<Value, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let payload = serde_json::from_value::<ObsidianConfigPayload>(config)
        .map(normalize_obsidian_config_payload)
        .map_err(|e| format!("Invalid Obsidian config: {e}"))?;
    let config_path = get_config_path(&app);
    let mut current = read_config_for_update(&app)?;
    current.obsidian_config = Some(
        serde_json::to_string(&payload)
            .map_err(|e| format!("Failed to encode Obsidian config: {e}"))?,
    );
    write_config_files(&config_path, &get_secrets_path(&app), &current)?;
    expand_obsidian_payload_scope(&app, &payload);
    serde_json::to_value(payload).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub(crate) fn expand_obsidian_vault_scope(
    app: tauri::AppHandle,
    vault_path: String,
) -> Result<bool, String> {
    let trimmed = vault_path.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    assert_configured_obsidian_vault(&app, trimmed)?;
    expand_tauri_fs_scope(&app, &PathBuf::from(trimmed));
    Ok(true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DetectedObsidianVault {
    name: String,
    path: String,
}

fn obsidian_registry_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();

    if let Some(config_dir) = dirs::config_dir() {
        paths.push(config_dir.join("obsidian").join("obsidian.json"));
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = dirs::home_dir() {
            paths.push(home.join(".var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json"));
        }
    }
    paths
}

pub(crate) fn parse_obsidian_vault_registry(contents: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<Value>(contents) else {
        return Vec::new();
    };
    let Some(vaults) = value.get("vaults").and_then(|entry| entry.as_object()) else {
        return Vec::new();
    };
    let mut paths: Vec<String> = vaults
        .values()
        .filter_map(|vault| vault.get("path").and_then(|path| path.as_str()))
        .map(str::to_string)
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

#[tauri::command(async)]
pub(crate) fn list_obsidian_vaults() -> Vec<DetectedObsidianVault> {
    let mut vaults = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for registry in obsidian_registry_paths() {
        let Ok(contents) = fs::read_to_string(&registry) else {
            continue;
        };
        for path in parse_obsidian_vault_registry(&contents) {
            if !seen.insert(path.clone()) {
                continue;
            }

            if !Path::new(&path).is_dir() {
                continue;
            }
            let name = Path::new(&path)
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or(path.as_str())
                .to_string();
            vaults.push(DetectedObsidianVault { name, path });
        }
    }
    vaults
}

#[tauri::command(async)]
pub(crate) fn check_obsidian_vault_marker(vault_path: String) -> Result<bool, String> {
    let trimmed = vault_path.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }

    let marker_path = Path::new(trimmed).join(".obsidian");
    match fs::metadata(marker_path) {
        Ok(metadata) => Ok(metadata.is_dir()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command(async)]
pub(crate) fn get_webdav_config(app: tauri::AppHandle) -> Result<Value, String> {
    let (config, password) = read_bound_credential(&app, CredentialService::Webdav)?;
    Ok(serde_json::json!({
        "url": config.webdav_url.unwrap_or_default(),
        "username": config.webdav_username.unwrap_or_default(),
        "hasPassword": password.is_some(),
        "allowInsecureHttp": config.webdav_allow_insecure_http.as_deref() == Some("true"),
        "allowWeakFingerprint": config.webdav_allow_weak_fingerprint.as_deref() != Some("false")
    }))
}

fn validate_webdav_config_url(url: &str, allow_insecure_http: bool) -> Result<(), String> {
    if url.trim().is_empty() {
        return Ok(());
    }
    crate::sync::assert_webdav_url_allowed(url, allow_insecure_http)
}

fn clear_webdav_config_fields(config: &mut AppConfigToml) {
    config.webdav_url = None;
    config.webdav_username = None;
    config.webdav_allow_insecure_http = None;
    config.webdav_allow_weak_fingerprint = None;
}

fn disable_webdav_before_clear_paths_with<AfterRawReadback>(
    config_path: &Path,
    secrets_path: &Path,
    state_path: &Path,
    after_raw_readback: AfterRawReadback,
) -> Result<(), String>
where
    AfterRawReadback: FnOnce() -> Result<(), String>,
{
    let _credential_guard = lock_dropbox_credential_state()?;
    let (backend, _) = read_sync_backend_publication_state_paths_unlocked_with(
        config_path,
        secrets_path,
        state_path,
        || {},
    )?;
    if backend.trim() == "webdav" {
        publish_sync_backend_paths_unlocked_with(
            config_path,
            secrets_path,
            state_path,
            "off",
            after_raw_readback,
        )?;
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn set_webdav_config(
    app: tauri::AppHandle,
    url: String,
    username: String,
    password: String,
    allow_insecure_http: Option<bool>,
    allow_weak_fingerprint: Option<bool>,
    replace_password: Option<bool>,
) -> Result<bool, String> {
    if !password.trim().is_empty() {
        require_answering_password_store(&app)?;
    }
    let _config_guard = lock_config_read_modify_write()?;
    let url = url.trim().to_string();
    let allow_insecure_http = allow_insecure_http.unwrap_or(false);
    validate_webdav_config_url(&url, allow_insecure_http)?;
    let should_replace_password = replace_password.unwrap_or(false) || !password.trim().is_empty();
    let next_password = if password.trim().is_empty() {
        None
    } else {
        Some(password.trim().to_string())
    };
    let secret_update = if url.is_empty() {
        CredentialSecretUpdate::Replace(None)
    } else if should_replace_password {
        CredentialSecretUpdate::Replace(next_password.clone())
    } else {
        CredentialSecretUpdate::Keep
    };
    if url.is_empty() {
        disable_webdav_before_clear_paths_with(
            &get_config_path(&app),
            &get_secrets_path(&app),
            &get_sync_backend_state_path(&app),
            || Ok(()),
        )?;
    }
    let username = username.trim().to_string();
    let persisted =
        update_bound_credential(&app, CredentialService::Webdav, secret_update, |config| {
            if url.is_empty() {
                clear_webdav_config_fields(config);
                return;
            }
            config.webdav_url = Some(url);
            config.webdav_username = Some(username);
            config.webdav_allow_insecure_http = Some(if allow_insecure_http {
                "true".to_string()
            } else {
                "false".to_string()
            });
            if let Some(allow_weak_fingerprint) = allow_weak_fingerprint {
                config.webdav_allow_weak_fingerprint = Some(if allow_weak_fingerprint {
                    "true".to_string()
                } else {
                    "false".to_string()
                });
            }
        })?;
    if persisted.webdav_password.is_some() && next_password.is_some() {
        emit_keyring_fallback_warning(&app, "WebDAV password");
    }
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn get_webdav_password(app: tauri::AppHandle) -> Result<String, String> {
    let (_, password) = read_bound_credential(&app, CredentialService::Webdav)?;
    Ok(password.unwrap_or_default())
}

#[tauri::command(async)]
pub(crate) fn get_cloud_config(app: tauri::AppHandle) -> Result<Value, String> {
    let (config, token) = read_bound_credential(&app, CredentialService::Cloud)?;
    Ok(serde_json::json!({
        "url": config.cloud_url.unwrap_or_default(),
        "token": token.unwrap_or_default(),
        "allowInsecureHttp": config.cloud_allow_insecure_http.as_deref() == Some("true")
    }))
}

#[tauri::command(async)]
pub(crate) fn set_cloud_config(
    app: tauri::AppHandle,
    url: String,
    token: String,
    allow_insecure_http: Option<bool>,
) -> Result<bool, String> {
    if !token.trim().is_empty() {
        require_answering_password_store(&app)?;
    }
    let _config_guard = lock_config_read_modify_write()?;
    let url = url.trim().to_string();
    let next_token = {
        let trimmed = token.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    };

    let allow_insecure_http = allow_insecure_http.unwrap_or(false);
    let persisted = update_bound_credential(
        &app,
        CredentialService::Cloud,
        CredentialSecretUpdate::Replace(if url.is_empty() {
            None
        } else {
            next_token.clone()
        }),
        |config| {
            if url.is_empty() {
                config.cloud_url = None;
                config.cloud_allow_insecure_http = None;
            } else {
                config.cloud_url = Some(url);
                config.cloud_allow_insecure_http = Some(if allow_insecure_http {
                    "true".to_string()
                } else {
                    "false".to_string()
                });
            }
        },
    )?;
    if persisted.cloud_token.is_some() && next_token.is_some() {
        emit_keyring_fallback_warning(&app, "Cloud token");
    }
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn set_network_proxy(app: tauri::AppHandle, proxy_url: String) -> Result<bool, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let trimmed = proxy_url.trim().to_string();
    if !trimmed.is_empty() {
        let parsed =
            reqwest::Url::parse(&trimmed).map_err(|error| format!("Invalid proxy URL: {error}"))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err("Proxy URL must use http:// or https://".to_string());
        }
    }
    let next = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    };
    let config_path = get_config_path(&app);
    let mut config = read_config_for_update(&app)?;
    if config.proxy_url == next {
        return Ok(true);
    }
    config.proxy_url = next;
    write_config_files(&config_path, &get_secrets_path(&app), &config)?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn get_external_calendars(
    app: tauri::AppHandle,
) -> Result<Vec<ExternalCalendarSubscription>, String> {
    let config = read_config(&app);
    let raw = config
        .external_calendars
        .unwrap_or_else(|| "[]".to_string());
    let parsed: Vec<ExternalCalendarSubscription> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(parsed
        .into_iter()
        .filter(|c| !c.url.trim().is_empty())
        .map(|mut c| {
            c.url = c.url.trim().to_string();
            c.name = c.name.trim().to_string();
            if c.name.is_empty() {
                c.name = "Calendar".to_string();
            }
            c
        })
        .collect())
}

#[tauri::command(async)]
pub(crate) fn set_external_calendars(
    app: tauri::AppHandle,
    calendars: Vec<ExternalCalendarSubscription>,
) -> Result<bool, String> {
    let _config_guard = lock_config_read_modify_write()?;
    let config_path = get_config_path(&app);
    let mut config = read_config_for_update(&app)?;
    let sanitized: Vec<ExternalCalendarSubscription> = calendars
        .into_iter()
        .filter(|c| is_valid_calendar_url(&c.url))
        .map(|mut c| {
            c.url = c.url.trim().to_string();
            c.name = c.name.trim().to_string();
            if c.name.is_empty() {
                c.name = "Calendar".to_string();
            }
            c
        })
        .collect();

    config.external_calendars = Some(serde_json::to_string(&sanitized).map_err(|e| e.to_string())?);
    write_config_files(&config_path, &get_secrets_path(&app), &config)?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn read_external_calendar_file(
    app: tauri::AppHandle,
    url: String,
) -> Result<String, String> {
    let config = read_config(&app);
    let path = configured_calendar_file_path(config.external_calendars.as_deref(), &url)
        .ok_or_else(|| format!("Not a subscribed calendar file: {}", url.trim()))?;
    fs::read_to_string(&path).map_err(|error| format!("Failed to read {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patient_for(limit_ms: u64) -> &'static PasswordStorePatience {
        Box::leak(Box::new(PasswordStorePatience::new(
            std::time::Duration::from_millis(limit_ms),
        )))
    }

    #[test]
    fn a_password_store_that_answers_gives_its_value_and_its_error() {
        let store = patient_for(5_000);
        assert_eq!(store.read(|| Ok(Some("value"))), Ok(Some("value")));
        assert_eq!(
            store.read(|| Err::<(), _>("locked".to_string())),
            Err("locked".to_string())
        );
        assert_eq!(store.refuse_while_unanswered(), Ok(()));
    }

    #[test]
    fn a_silent_password_store_is_unavailable_until_its_late_answer_arrives() {
        let store = patient_for(50);
        let (unlock, unlocked) = std::sync::mpsc::channel::<()>();
        let first = store.read(move || {
            unlocked.recv().map_err(|error| error.to_string())?;
            Ok(Some("late"))
        });
        assert!(first.is_err());

        let asked_again = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let asked = asked_again.clone();
        let second = store.read(move || {
            asked.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(None::<&str>)
        });
        assert!(second.is_err());
        assert!(!asked_again.load(std::sync::atomic::Ordering::SeqCst));
        assert!(store.refuse_while_unanswered().is_err());

        unlock.send(()).unwrap();
        while store.refuse_while_unanswered().is_err() {
            std::thread::yield_now();
        }
        assert_eq!(store.read(|| Ok(Some("now"))), Ok(Some("now")));
    }

    #[test]
    fn a_save_is_refused_only_while_the_password_store_is_silent() {
        let missing = patient_for(5_000);
        assert_eq!(
            missing.require_answer_before_save(|| Err("no password store".to_string())),
            Ok(())
        );
        assert_eq!(
            missing.require_answer_before_save(|| panic!("checked again within a minute")),
            Ok(())
        );

        let silent = patient_for(50);
        let (unlock, unlocked) = std::sync::mpsc::channel::<()>();
        let refused = silent
            .require_answer_before_save(move || unlocked.recv().map_err(|error| error.to_string()));
        assert_eq!(refused, Err(PASSWORD_STORE_SILENT.to_string()));

        unlock.send(()).unwrap();
        while silent.refuse_while_unanswered().is_err() {
            std::thread::yield_now();
        }
        assert_eq!(silent.require_answer_before_save(|| Ok(())), Ok(()));
    }

    type FakeStoreValue = std::sync::Arc<std::sync::Mutex<Option<String>>>;

    fn write_within_seconds(
        store: &'static PasswordStorePatience,
        held: &FakeStoreValue,
        silence: Option<std::sync::mpsc::Receiver<()>>,
        value: Option<&str>,
    ) -> Result<(), String> {
        let (current, target) = (held.clone(), held.clone());
        let silence = std::sync::Mutex::new(silence);
        let value = value.map(str::to_string);
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = done.send(store.write(
                move || Ok(current.lock().unwrap().clone()),
                move |value| {
                    if let Some(silence) = silence.lock().unwrap().take() {
                        let _ = silence.recv();
                    }
                    *target.lock().unwrap() = value;
                    Ok(())
                },
                value,
            ));
        });
        finished
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the write waited without a limit")
    }

    #[test]
    fn a_password_store_that_answers_keeps_what_is_written() {
        let store = patient_for(5_000);
        let held = FakeStoreValue::default();
        assert_eq!(
            write_within_seconds(store, &held, None, Some("new")),
            Ok(())
        );
        assert_eq!(held.lock().unwrap().as_deref(), Some("new"));
        assert_eq!(write_within_seconds(store, &held, None, None), Ok(()));
        assert_eq!(*held.lock().unwrap(), None);
    }

    #[test]
    fn a_write_or_delete_that_was_given_up_leaves_the_password_store_as_it_was() {
        for (before, given_up) in [
            (None, Some("late")),
            (Some("old"), Some("late")),
            (Some("old"), None),
        ] {
            let store = patient_for(50);
            let held = FakeStoreValue::default();
            *held.lock().unwrap() = before.map(str::to_string);
            let (unlock, silence) = std::sync::mpsc::channel();

            assert_eq!(
                write_within_seconds(store, &held, Some(silence), given_up),
                Err(PASSWORD_STORE_SILENT.to_string())
            );
            assert_eq!(
                write_within_seconds(store, &held, None, Some("refused at once")),
                Err(PASSWORD_STORE_SILENT.to_string())
            );

            unlock.send(()).unwrap();
            while store.refuse_while_unanswered().is_err() {
                std::thread::yield_now();
            }
            assert_eq!(held.lock().unwrap().as_deref(), before);
            assert_eq!(
                write_within_seconds(store, &held, None, Some("newer")),
                Ok(())
            );
            assert_eq!(held.lock().unwrap().as_deref(), Some("newer"));
        }
    }

    #[test]
    fn a_write_that_waits_behind_a_given_up_one_is_not_undone_by_it() {
        let store = patient_for(1_000);
        let held = FakeStoreValue::default();
        let (unlock, silence) = std::sync::mpsc::channel();
        let first_held = held.clone();
        let first = std::thread::spawn(move || {
            write_within_seconds(store, &first_held, Some(silence), Some("first"))
        });
        std::thread::sleep(std::time::Duration::from_millis(600));
        let second_held = held.clone();
        let second = std::thread::spawn(move || {
            write_within_seconds(store, &second_held, None, Some("second"))
        });
        assert!(first.join().unwrap().is_err());
        unlock.send(()).unwrap();

        assert_eq!(second.join().unwrap(), Ok(()));
        assert_eq!(held.lock().unwrap().as_deref(), Some("second"));
    }

    #[test]
    fn passwords_in_the_local_file_stay_there_while_the_password_store_is_silent() {
        let store = patient_for(50);
        let (unlock, silence) = std::sync::mpsc::channel();
        let silence = std::cell::RefCell::new(Some(silence));
        let held = FakeStoreValue::default();
        let secrets = AppConfigToml {
            webdav_password: Some("made-up password".to_string()),
            cloud_token: Some("made-up token".to_string()),
            ..AppConfigToml::default()
        };
        let mut config = secrets.clone();

        let stored = move_legacy_secrets_with(&mut config, |_, value| {
            write_within_seconds(store, &held, silence.borrow_mut().take(), Some(&value))
        });

        assert!(stored.is_empty());
        assert!(config == secrets);
        drop(unlock);
    }

    #[test]
    fn a_stored_password_leaves_the_local_file_unless_a_newer_one_was_saved_meanwhile() {
        let mut config = AppConfigToml {
            webdav_password: Some("made-up password".to_string()),
            cloud_token: Some("made-up token".to_string()),
            ai_key_gemini: Some("refused".to_string()),
            ..AppConfigToml::default()
        };
        let mut current = config.clone();
        current.cloud_token = Some("newer token".to_string());
        current.webdav_url = Some("https://dav.example/changed-meanwhile".to_string());

        let stored = move_legacy_secrets_with(&mut config, |_, value| {
            if value == "refused" {
                Err("no password store".to_string())
            } else {
                Ok(())
            }
        });
        forget_stored_legacy_secrets(&mut current, &stored);

        assert_eq!(config.webdav_password, None);
        assert_eq!(config.ai_key_gemini.as_deref(), Some("refused"));
        assert_eq!(current.webdav_password, None);
        assert_eq!(current.cloud_token.as_deref(), Some("newer token"));
        assert_eq!(current.ai_key_gemini.as_deref(), Some("refused"));
        assert_eq!(
            current.webdav_url.as_deref(),
            Some("https://dav.example/changed-meanwhile")
        );
    }

    fn test_binding_key() -> Option<String> {
        Some("throwaway-binding-key-a".to_string())
    }

    fn other_install_binding_key() -> Option<String> {
        Some("throwaway-binding-key-b".to_string())
    }

    fn no_binding_key() -> Option<String> {
        None
    }

    fn commit_webdav_binding(
        config_path: &Path,
        secrets_path: &Path,
        load_binding_key: &dyn Fn() -> Option<String>,
        keyring: &std::cell::RefCell<Option<String>>,
        secret: &str,
    ) {
        update_bound_credential_paths_with(
            config_path,
            secrets_path,
            load_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(Some(secret.to_string())),
            |config| config.webdav_url = Some("https://dav.example/mindwtr".to_string()),
            || Ok(keyring.borrow().clone()),
            |next| {
                *keyring.borrow_mut() = next;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("commit WebDAV binding");
    }

    fn webdav_binding_fingerprint(secrets_path: &Path) -> String {
        read_config_credential_state_file(&config_credential_state_path_from_secrets_path(
            secrets_path,
        ))
        .unwrap()
        .expect("state exists")
        .bindings[CredentialService::Webdav.state_key()]
        .credential_fingerprint
        .clone()
    }

    fn seeded_credential_dir() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        (dir, config_path, secrets_path)
    }

    #[test]
    fn a_new_credential_binding_stores_an_hmac_and_no_unsalted_hash() {
        let (_dir, config_path, secrets_path) = seeded_credential_dir();
        let keyring = std::cell::RefCell::new(None::<String>);
        let secret = "throwaway-dav-secret";
        commit_webdav_binding(
            &config_path,
            &secrets_path,
            &test_binding_key,
            &keyring,
            secret,
        );

        let fingerprint = webdav_binding_fingerprint(&secrets_path);
        assert!(fingerprint.starts_with(CREDENTIAL_BINDING_HMAC_PREFIX));
        let raw = fs::read_to_string(config_credential_state_path_from_secrets_path(
            &secrets_path,
        ))
        .expect("read state");
        assert!(!raw.contains(&legacy_credential_fingerprint(Some(secret))));
        assert!(!raw.contains(secret));
        assert!(!raw.contains("throwaway-binding-key-a"));
    }

    #[test]
    fn a_legacy_binding_verifies_once_and_is_rewritten_as_hmac() {
        let (_dir, config_path, secrets_path) = seeded_credential_dir();
        let keyring = std::cell::RefCell::new(None::<String>);
        let secret = "throwaway-legacy-secret";
        commit_webdav_binding(
            &config_path,
            &secrets_path,
            &no_binding_key,
            &keyring,
            secret,
        );
        assert_eq!(
            webdav_binding_fingerprint(&secrets_path),
            legacy_credential_fingerprint(Some(secret))
        );

        for _ in 0..2 {
            let (_, resolved) = read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                || Ok(keyring.borrow().clone()),
            )
            .expect("legacy binding resolves");
            assert_eq!(resolved.as_deref(), Some(secret));
            assert_eq!(
                webdav_binding_fingerprint(&secrets_path),
                hmac_credential_fingerprint(secret, "throwaway-binding-key-a")
            );
        }
    }

    #[test]
    fn a_legacy_binding_stays_legacy_while_the_secret_store_cannot_hold_a_binding_key() {
        let (_dir, config_path, secrets_path) = seeded_credential_dir();
        let keyring = std::cell::RefCell::new(None::<String>);
        let secret = "throwaway-portable-secret";
        commit_webdav_binding(
            &config_path,
            &secrets_path,
            &no_binding_key,
            &keyring,
            secret,
        );

        let (_, resolved) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &no_binding_key,
            CredentialService::Webdav,
            || Ok(keyring.borrow().clone()),
        )
        .expect("legacy binding resolves without a binding key");
        assert_eq!(resolved.as_deref(), Some(secret));
        assert_eq!(
            webdav_binding_fingerprint(&secrets_path),
            legacy_credential_fingerprint(Some(secret))
        );
    }

    #[test]
    fn a_fallback_credential_resolves_while_the_secret_store_is_down() {
        let (_dir, config_path, secrets_path) = seeded_credential_dir();
        let dead_keyring = || Err("keyring unavailable".to_string());
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &no_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(Some("throwaway-fallback-secret".to_string())),
            |config| config.webdav_url = Some("https://dav.example/mindwtr".to_string()),
            dead_keyring,
            |_| Err("keyring unavailable".to_string()),
            |_| Ok(()),
        )
        .expect("a dead secret store keeps the credential in secrets.toml");

        let (_, resolved) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &no_binding_key,
            CredentialService::Webdav,
            dead_keyring,
        )
        .expect("the secrets.toml credential still resolves");
        assert_eq!(resolved.as_deref(), Some("throwaway-fallback-secret"));
    }

    #[test]
    fn a_wrong_secret_fails_against_hmac_and_legacy_bindings() {
        for load_binding_key in [
            &test_binding_key as &dyn Fn() -> Option<String>,
            &no_binding_key,
        ] {
            let (_dir, config_path, secrets_path) = seeded_credential_dir();
            let keyring = std::cell::RefCell::new(None::<String>);
            commit_webdav_binding(
                &config_path,
                &secrets_path,
                load_binding_key,
                &keyring,
                "throwaway-right-secret",
            );
            let committed = webdav_binding_fingerprint(&secrets_path);
            *keyring.borrow_mut() = Some("throwaway-wrong-secret".to_string());

            let error = read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                || Ok(keyring.borrow().clone()),
            )
            .expect_err("a different secret must not resolve");
            assert_eq!(
                error,
                "Credential binding does not match any available secret authority"
            );
            assert_eq!(webdav_binding_fingerprint(&secrets_path), committed);
        }
    }

    #[test]
    fn a_lost_binding_key_keeps_the_stored_credential() {
        let (_dir, config_path, secrets_path) = seeded_credential_dir();
        let keyring = std::cell::RefCell::new(None::<String>);
        let secret = "throwaway-kept-secret";
        commit_webdav_binding(
            &config_path,
            &secrets_path,
            &test_binding_key,
            &keyring,
            secret,
        );
        let committed = webdav_binding_fingerprint(&secrets_path);

        let config = read_config_files_verified(&config_path, &secrets_path).expect("read config");
        assert_eq!(
            resolve_sync_snapshot_secret_unlocked(
                &config_path,
                &secrets_path,
                &no_binding_key,
                &config,
                CredentialService::Webdav,
                Ok(keyring.borrow().clone()),
                true,
            )
            .expect("an unavailable binding key stays opaque"),
            SyncSnapshotSecret::Opaque,
        );
        assert_eq!(webdav_binding_fingerprint(&secrets_path), committed);
        assert_eq!(keyring.borrow().as_deref(), Some(secret));

        let (_, resolved) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &other_install_binding_key,
            CredentialService::Webdav,
            || Ok(keyring.borrow().clone()),
        )
        .expect("a replaced binding key rebinds the stored credential");
        assert_eq!(resolved.as_deref(), Some(secret));
        assert_eq!(keyring.borrow().as_deref(), Some(secret));
        assert_eq!(
            webdav_binding_fingerprint(&secrets_path),
            hmac_credential_fingerprint(secret, "throwaway-binding-key-b")
        );
    }

    #[test]
    fn two_installs_bind_the_same_secret_to_different_fingerprints() {
        let mint = || {
            let store = std::cell::RefCell::new(None::<String>);
            let minted = load_credential_binding_key_with(
                || Ok(store.borrow().clone()),
                |value| {
                    *store.borrow_mut() = Some(value);
                    Ok(())
                },
            )
            .expect("a working secret store holds a minted binding key");
            assert_eq!(store.borrow().as_deref(), Some(minted.as_str()));
            minted
        };
        let first = mint();
        let second = mint();
        assert_eq!(first.len(), 64);
        assert_ne!(first, second);
        let secret = "throwaway-shared-secret";
        assert_ne!(
            hmac_credential_fingerprint(secret, &first),
            hmac_credential_fingerprint(secret, &second)
        );
    }

    #[test]
    fn a_binding_key_is_minted_only_when_the_store_reports_no_entry() {
        let writes = std::cell::Cell::new(0);
        let count_write = |_: String| {
            writes.set(writes.get() + 1);
            Ok(())
        };
        assert_eq!(
            load_credential_binding_key_with(
                || Ok(Some("throwaway-stored".to_string())),
                count_write
            ),
            Some("throwaway-stored".to_string())
        );
        assert_eq!(
            load_credential_binding_key_with(
                || Err(ENCRYPTED_CREDENTIALS_LOCKED.to_string()),
                count_write
            ),
            None
        );
        assert_eq!(writes.get(), 0);
        assert_eq!(
            load_credential_binding_key_with(
                || Ok(None),
                |_| Err("Portable mode stores secrets in secrets.toml".to_string())
            ),
            None
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn secret_portal_routes_by_snap_package_name() {
        const CHILD: &str = "MINDWTR_TEST_SNAP_SECRET_PORTAL_CHILD";
        if let Ok(expected) = env::var(CHILD) {
            let expected_snap = expected == "snap";
            assert_eq!(crate::install::is_snap(), expected_snap);
            assert_eq!(
                uses_secret_portal(),
                expected_snap || crate::install::is_flatpak()
            );
            return;
        }
        for (name, expected) in [("mindwtr", "snap"), ("code", "other")] {
            let output = std::process::Command::new(env::current_exe().unwrap())
                .args([
                    "--exact",
                    "config::tests::secret_portal_routes_by_snap_package_name",
                ])
                .env_remove("FLATPAK_ID")
                .env_remove("FLATPAK_SANDBOX_DIR")
                .env("SNAP", format!("/snap/{name}/1"))
                .env("SNAP_NAME", name)
                .env(CHILD, expected)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "Snap launch with {name} failed: {}",
                String::from_utf8_lossy(&output.stdout)
            );
            assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
        }
    }

    #[test]
    fn keyring_service_differs_per_workspace_and_the_default_is_unchanged() {
        let id = "tech.dongdongbh.mindwtr";
        assert_eq!(
            keyring_service_name(id, None),
            "tech.dongdongbh.mindwtr:secrets"
        );
        let work = keyring_service_name(id, Some("0123456789abcdef"));
        let other = keyring_service_name(id, Some("fedcba9876543210"));
        assert_eq!(work, "tech.dongdongbh.mindwtr:secrets:0123456789abcdef");
        assert_ne!(work, other);
        assert_ne!(work, keyring_service_name(id, None));
    }

    #[test]
    fn device_keys_live_in_the_default_root_while_another_workspace_is_open() {
        let root = tempfile::tempdir().expect("should create temp dir");
        let device_config = root.path().join(CONFIG_FILE_NAME);
        let device_secrets = root.path().join(SECRETS_FILE_NAME);
        let workspace = crate::workspaces::workspace_dir(root.path(), Some("0123456789abcdef"));
        let work_config = workspace.join(CONFIG_FILE_NAME);
        let work_secrets = workspace.join(SECRETS_FILE_NAME);
        fs::create_dir_all(&workspace).expect("workspace dir");

        let personal = AppConfigToml {
            cloud_url: Some("https://personal.example".into()),
            local_api_token: Some("personal-token".into()),
            disable_hardware_acceleration: Some("false".into()),
            ..AppConfigToml::default()
        };
        write_config_files(&device_config, &device_secrets, &personal).expect("personal");
        let work = AppConfigToml {
            cloud_url: Some("https://work.example".into()),
            ..AppConfigToml::default()
        };
        write_config_files(&work_config, &work_secrets, &work).expect("work");

        assert_eq!(
            read_config_toml(&device_config)
                .disable_hardware_acceleration
                .as_deref(),
            Some("false")
        );

        let mut config = read_config_files_verified(&work_config, &work_secrets).expect("read");
        assert_eq!(
            config.disable_hardware_acceleration.as_deref(),
            Some("false")
        );
        assert_eq!(config.cloud_url.as_deref(), Some("https://work.example"));
        assert_eq!(config.local_api_token, None);

        config.disable_hardware_acceleration = Some("true".into());
        config.autostart_startup_flag_migrated = Some("true".into());
        config.local_api_token = Some("work-token".into());
        write_config_files(&work_config, &work_secrets, &config).expect("write work");

        let default_side =
            read_config_files_verified(&device_config, &device_secrets).expect("default");
        assert_eq!(
            default_side.disable_hardware_acceleration.as_deref(),
            Some("true")
        );
        assert_eq!(
            default_side.autostart_startup_flag_migrated.as_deref(),
            Some("true")
        );
        assert_eq!(
            default_side.cloud_url.as_deref(),
            Some("https://personal.example")
        );
        assert_eq!(
            default_side.local_api_token.as_deref(),
            Some("personal-token")
        );

        let work_public = read_config_toml(&work_config);
        assert_eq!(work_public.disable_hardware_acceleration, None);
        assert_eq!(work_public.autostart_startup_flag_migrated, None);
        assert_eq!(
            work_public.cloud_url.as_deref(),
            Some("https://work.example")
        );
        assert_eq!(
            read_config_toml(&work_secrets).local_api_token.as_deref(),
            Some("work-token")
        );

        assert!(is_device_config_key("app_lock_enabled"));
        assert!(!is_device_config_key("local_api_enabled"));
        assert!(!is_device_config_key("cloud_url"));
    }

    #[test]
    fn obsidian_required_inline_tag_survives_native_round_trip() {
        let old: ObsidianConfigPayload = serde_json::from_str(r#"{"vaultPath":"/Vault","vaultName":"Vault","lastScannedAt":null,"enabled":true}"#).unwrap();
        assert_eq!(old.required_inline_tag, "");
        let payload = normalize_obsidian_config_payload(ObsidianConfigPayload {
            required_inline_tag: " #task/work ".into(), ..old
        });
        let restored: ObsidianConfigPayload = serde_json::from_str(&serde_json::to_string(&payload).unwrap()).unwrap();
        assert_eq!(restored.required_inline_tag, "#task/work");
    }

    #[test]
    fn accepts_network_calendar_urls() {
        assert!(is_valid_calendar_url("https://calendar.example/work.ics"));
        assert!(is_valid_calendar_url("http://calendar.example/work.ics"));
        assert!(is_valid_calendar_url("webcal://calendar.example/work.ics"));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn accepts_absolute_file_calendar_urls() {
        let path = calendar_file_url_to_path("file:///tmp/My%20Calendar.ICS").unwrap();
        assert!(path.is_absolute());
        assert_eq!(
            path.file_name().and_then(|name| name.to_str()),
            Some("My Calendar.ICS")
        );
        assert!(is_valid_calendar_url("file:///tmp/My%20Calendar.ICS"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn accepts_absolute_windows_file_calendar_urls() {
        let path = calendar_file_url_to_path("file:///C:/Users/demo/My%20Calendar.ICS").unwrap();
        assert!(path.is_absolute());
        assert_eq!(
            path.file_name().and_then(|name| name.to_str()),
            Some("My Calendar.ICS")
        );
        assert!(is_valid_calendar_url(
            "file:///C:/Users/demo/My%20Calendar.ICS"
        ));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn reads_only_subscribed_calendar_files() {
        let raw = r#"[{"id":"a","name":"Work","url":"file:///tmp/agenda.ics","enabled":true,"color":null}]"#;
        assert_eq!(
            configured_calendar_file_path(Some(raw), " file:///tmp/agenda.ics "),
            Some(PathBuf::from("/tmp/agenda.ics"))
        );
        assert_eq!(
            configured_calendar_file_path(Some(raw), "file:///etc/shadow.ics"),
            None
        );
        assert_eq!(
            configured_calendar_file_path(None, "file:///tmp/agenda.ics"),
            None
        );
    }

    #[test]
    fn rejects_invalid_file_calendar_urls() {
        assert!(!is_valid_calendar_url("file://agenda.ics"));
        assert!(!is_valid_calendar_url("file:///tmp/agenda.txt"));
        assert!(!is_valid_calendar_url("file:///tmp/bad%ZZ.ics"));
    }

    #[test]
    fn webdav_config_save_requires_https_for_public_urls_without_override() {
        assert!(validate_webdav_config_url("https://dav.example.com/mindwtr", false).is_ok());
        assert!(validate_webdav_config_url("http://nas.local:8080/mindwtr", false).is_ok());
        assert!(validate_webdav_config_url("http://dav.example.com/mindwtr", false).is_err());
        assert!(validate_webdav_config_url("http://dav.example.com/mindwtr", true).is_ok());
    }

    #[test]
    fn parses_obsidian_vault_registry_paths() {
        let registry = r#"{
            "vaults": {
                "a1b2": { "path": "/home/user/Vaults/Notes", "ts": 1, "open": true },
                "c3d4": { "path": "/home/user/Vaults/Work", "ts": 2 },
                "dupe": { "path": "/home/user/Vaults/Notes", "ts": 3 }
            }
        }"#;
        assert_eq!(
            super::parse_obsidian_vault_registry(registry),
            vec![
                "/home/user/Vaults/Notes".to_string(),
                "/home/user/Vaults/Work".to_string(),
            ]
        );
        assert!(super::parse_obsidian_vault_registry("not json").is_empty());
        assert!(super::parse_obsidian_vault_registry("{}").is_empty());
    }

    fn fully_populated_config() -> AppConfigToml {
        AppConfigToml {
            sync_path: Some("/home/user/Sync".to_string()),
            sync_path_bookmark: Some("bookmark-data".to_string()),
            sync_backend: Some("webdav".to_string()),
            webdav_url: Some("https://dav.example.com/mindwtr".to_string()),
            webdav_username: Some("demo".to_string()),

            webdav_password: Some("s3cr3t \"pass\" with \\backslash".to_string()),
            webdav_allow_insecure_http: Some("false".to_string()),
            webdav_allow_weak_fingerprint: Some("true".to_string()),
            cloud_url: Some("https://cloud.example.com".to_string()),
            cloud_token: Some("cloud-token-value".to_string()),
            cloud_allow_insecure_http: Some("false".to_string()),
            proxy_url: Some("http://proxy.example.com:8080".to_string()),
            dropbox_tokens: Some("{\"access_token\":\"abc\"}".to_string()),
            obsidian_config: Some("{\"vaultPath\":\"/vault\"}".to_string()),
            external_calendars: Some("[{\"url\":\"https://cal.example.com/a.ics\"}]".to_string()),
            ai_key_openai: Some("sk-openai".to_string()),
            ai_key_openai_compatible: Some("sk-openai-compatible".to_string()),
            ai_key_anthropic: Some("sk-anthropic".to_string()),
            ai_key_gemini: Some("sk-gemini".to_string()),
            email_capture_config: Some("{\"host\":\"imap.example.com\"}".to_string()),
            email_capture_password: Some("email-secret".to_string()),
            local_api_enabled: Some("true".to_string()),
            local_api_port: Some("3456".to_string()),
            local_api_token: Some("local-api-token-value".to_string()),
            disable_hardware_acceleration: Some("true".to_string()),
            autostart_startup_flag_migrated: Some("true".to_string()),
            dropbox_promotion_journal: Some("dropbox-journal-secret".to_string()),
            sync_cloud_provider: Some("dropbox".to_string()),
            link_folder_bookmarks: Some("{\"a1\":\"Ym9va21hcms=\"}".to_string()),
            mcp_enabled: Some("true".to_string()),
            mcp_allow_write: Some("false".to_string()),
            mcp_allow_archive: Some("true".to_string()),
            mcp_allow_delete: Some("false".to_string()),
            mcp_allow_attach_files: Some("true".to_string()),
            mcp_port: Some("9123".to_string()),
            mcp_token: Some("managed-mcp-token-value".to_string()),
            app_lock_enabled: Some(true),
            app_lock_relock_delay_minutes: Some(5),
        }
    }

    #[test]
    fn config_toml_write_then_read_is_identity_for_every_field() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let path = dir.path().join("config.toml");
        let original = fully_populated_config();

        write_config_toml(&path, &original).expect("should write config.toml");
        let read_back = read_config_toml(&path);

        assert_eq!(read_back, original);
    }

    #[test]
    fn config_toml_written_by_a_shipped_version_still_parses() {
        let legacy_config = concat!(
            "# Mindwtr desktop config\n",
            "sync_path = \"/home/user/Sync\"\n",
            "sync_backend = \"webdav\"\n",
            "webdav_url = \"https://dav.example.com/mindwtr\"\n",
            "webdav_allow_insecure_http = \"false\"\n",
            "local_api_port = \"3456\"\n",
            "disable_hardware_acceleration = \"true\"\n",
        );
        let dir = tempfile::tempdir().expect("should create temp dir");
        let path = dir.path().join("config.toml");
        fs::write(&path, legacy_config).expect("should write legacy config.toml");

        let config = read_config_toml(&path);

        assert_eq!(config.sync_path.as_deref(), Some("/home/user/Sync"));
        assert_eq!(config.sync_backend.as_deref(), Some("webdav"));
        assert_eq!(
            config.webdav_url.as_deref(),
            Some("https://dav.example.com/mindwtr")
        );
        assert_eq!(config.webdav_allow_insecure_http.as_deref(), Some("false"));
        assert_eq!(config.local_api_port.as_deref(), Some("3456"));
        assert_eq!(
            config.disable_hardware_acceleration.as_deref(),
            Some("true")
        );

        assert_eq!(config.cloud_url, None);
        assert_eq!(config.local_api_token, None);
    }

    #[test]
    fn write_config_files_never_leaks_a_secret_field_into_the_public_config() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let original = fully_populated_config();

        write_config_files(&config_path, &secrets_path, &original)
            .expect("should write config and secrets files");

        let public_config = read_config_toml(&config_path);
        let secrets_config = read_config_toml(&secrets_path);
        let public_raw = fs::read_to_string(&config_path).expect("should read public config");

        for &field in SECRET_FIELDS {
            let secret_value = config_as_object(&original)
                .remove(field)
                .and_then(|value| value.as_str().map(str::to_string))
                .expect("fully populated config sets every secret field");

            assert!(
                config_as_object(&public_config).get(field).is_none(),
                "{field} must not be present in the public config"
            );

            assert!(
                !public_raw.contains(&secret_value),
                "{field}'s value leaked into the public config.toml text"
            );

            assert_eq!(
                config_as_object(&secrets_config)
                    .get(field)
                    .and_then(Value::as_str),
                Some(secret_value.as_str()),
                "{field} should have moved to secrets.toml"
            );
        }

        assert_eq!(public_config.sync_backend, original.sync_backend);
        assert_eq!(public_config.local_api_port, original.local_api_port);
    }

    #[test]
    fn sync_configuration_snapshot_keeps_empty_and_dormant_transport_values() {
        let mut config = AppConfigToml::default();
        config.sync_backend = Some("cloud".to_string());
        config.sync_path = None;
        config.webdav_url = Some("https://dormant-dav.example.com".to_string());
        config.webdav_username = Some("alice".to_string());
        config.webdav_allow_insecure_http = Some("false".to_string());
        config.webdav_allow_weak_fingerprint = Some("false".to_string());
        config.cloud_url = Some("https://active-cloud.example.com".to_string());
        config.cloud_allow_insecure_http = Some("true".to_string());

        let snapshot = sync_configuration_snapshot_value(
            &config,
            SyncSnapshotSecret::Known("webdav-secret".to_string()),
            SyncSnapshotSecret::Known("cloud-secret".to_string()),
            "selfhosted",
            "native",
        );

        assert_eq!(snapshot["backend"], "cloud");
        assert_eq!(snapshot["syncPath"], "");
        assert_eq!(snapshot["webdav"]["url"], "https://dormant-dav.example.com");
        assert_eq!(snapshot["webdav"]["password"], "webdav-secret");
        assert_eq!(snapshot["webdav"]["passwordAuthority"], "known");
        assert_eq!(snapshot["webdav"]["hasPassword"], true);
        assert_eq!(snapshot["webdav"]["allowWeakFingerprint"], false);
        assert_eq!(snapshot["cloud"]["url"], "https://active-cloud.example.com");
        assert_eq!(snapshot["cloud"]["token"], "cloud-secret");
        assert_eq!(snapshot["cloud"]["tokenAuthority"], "known");
        assert_eq!(snapshot["cloudProvider"], "selfhosted");
        assert_eq!(snapshot["cloudProviderAuthority"], "native");
        assert_eq!(snapshot["cloud"]["allowInsecureHttp"], true);
    }

    #[test]
    fn sync_snapshot_distinguishes_known_empty_from_opaque_secrets() {
        assert_eq!(
            sync_snapshot_secret_with(Ok(None), Ok(None)),
            SyncSnapshotSecret::Known(String::new())
        );
        assert_eq!(
            sync_snapshot_secret_with(
                Err("keyring unavailable".to_string()),
                Ok(Some("fallback-secret".to_string())),
            ),
            SyncSnapshotSecret::Known("fallback-secret".to_string())
        );
        assert_eq!(
            sync_snapshot_secret_with(Err("keyring unavailable".to_string()), Ok(None)),
            SyncSnapshotSecret::Opaque
        );
        assert_eq!(
            sync_snapshot_secret_with(Ok(None), Err("corrupt fallback".to_string())),
            SyncSnapshotSecret::Opaque
        );

        let snapshot = sync_configuration_snapshot_value(
            &AppConfigToml::default(),
            SyncSnapshotSecret::Opaque,
            SyncSnapshotSecret::Opaque,
            "dropbox",
            "native",
        );
        assert!(snapshot["webdav"]["password"].is_null());
        assert!(snapshot["webdav"]["hasPassword"].is_null());
        assert_eq!(snapshot["webdav"]["passwordAuthority"], "opaque");
        assert!(snapshot["cloud"]["token"].is_null());
        assert_eq!(snapshot["cloud"]["tokenAuthority"], "opaque");
        assert_eq!(snapshot["cloudProvider"], "dropbox");
    }

    #[test]
    fn out_of_band_config_edit_is_adopted_instead_of_bricking_startup() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        read_config_files_verified(&config_path, &secrets_path).expect("read committed config");

        let mut secrets = fs::read_to_string(&secrets_path).unwrap_or_default();
        secrets.push_str("\n# hand-edited outside the app\n");
        fs::write(&secrets_path, secrets).expect("hand-edit secrets");

        read_config_files_verified(&config_path, &secrets_path)
            .expect("adopt the out-of-band edit");

        read_config_files_verified(&config_path, &secrets_path)
            .expect("second read after adoption");

        fs::write(&secrets_path, "not = [valid").expect("corrupt secrets");
        let error = read_config_files_verified(&config_path, &secrets_path)
            .expect_err("unparseable secrets must fail");
        assert!(
            error.contains("secrets.toml"),
            "error should name the file: {error}"
        );
    }

    #[test]
    fn sync_snapshot_tolerates_unavailable_authorities_but_not_endpoint_mismatches() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        let initial =
            read_config_files_verified(&config_path, &secrets_path).expect("read initial config");

        assert_eq!(
            resolve_sync_snapshot_secret_unlocked(
                &config_path,
                &secrets_path,
                &test_binding_key,
                &initial,
                CredentialService::Cloud,
                Err("keyring unavailable".to_string()),
                true,
            )
            .expect("an unrelated unavailable authority stays opaque"),
            SyncSnapshotSecret::Opaque,
        );

        let keyring = std::cell::RefCell::new(None::<String>);
        let committed = update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("cloud-token".to_string())),
            |config| config.cloud_url = Some("https://trusted.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("commit bound cloud credential");
        assert_eq!(
            resolve_sync_snapshot_secret_unlocked(
                &config_path,
                &secrets_path,
                &test_binding_key,
                &committed,
                CredentialService::Cloud,
                Err("keyring unavailable".to_string()),
                true,
            )
            .expect("a matching but unavailable bound authority stays opaque"),
            SyncSnapshotSecret::Opaque,
        );

        let mut changed_endpoint = committed;
        changed_endpoint.cloud_url = Some("https://wrong.example".to_string());
        write_config_files(&config_path, &secrets_path, &changed_endpoint)
            .expect("publish changed endpoint");
        let error = resolve_sync_snapshot_secret_unlocked(
            &config_path,
            &secrets_path,
            &test_binding_key,
            &changed_endpoint,
            CredentialService::Cloud,
            Err("keyring unavailable".to_string()),
            true,
        )
        .expect_err("an endpoint mismatch must remain fail-closed");
        assert!(error.contains("endpoint does not match"));
    }

    #[test]
    fn sync_snapshot_requires_only_selected_or_explicitly_requested_transport() {
        for backend in ["off", "file", "webdav", "cloud"] {
            for provider in ["selfhosted", "dropbox"] {
                let config = AppConfigToml {
                    sync_backend: Some(backend.to_string()),
                    ..Default::default()
                };
                for service in [CredentialService::Webdav, CredentialService::Cloud] {
                    let expected = match service {
                        CredentialService::Webdav => backend == "webdav",
                        CredentialService::Cloud => backend == "cloud" && provider == "selfhosted",
                        CredentialService::Email => unreachable!(),
                    };
                    assert_eq!(
                        sync_snapshot_credential_required(&config, provider, service, false),
                        expected
                    );
                    assert!(sync_snapshot_credential_required(
                        &config, provider, service, true
                    ));
                }
            }
        }
    }

    #[test]
    fn inactive_endpoint_mismatch_stays_opaque_without_rebinding_or_weakening_transport() {
        for service in [CredentialService::Webdav, CredentialService::Cloud] {
            let dir = tempfile::tempdir().expect("tempdir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let active_backend = match service {
                CredentialService::Webdav => "cloud",
                CredentialService::Cloud => "webdav",
                CredentialService::Email => unreachable!(),
            };
            write_config_files(
                &config_path,
                &secrets_path,
                &AppConfigToml {
                    sync_backend: Some(active_backend.to_string()),
                    ..Default::default()
                },
            )
            .expect("seed config");
            let mut config = update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                service,
                CredentialSecretUpdate::Replace(Some("dormant-secret".to_string())),
                |config| match service {
                    CredentialService::Webdav => {
                        config.webdav_url = Some("https://trusted.example/dav".to_string());
                        config.webdav_username = Some("account".to_string());
                    }
                    CredentialService::Cloud => {
                        config.cloud_url = Some("https://trusted.example/cloud".to_string());
                    }
                    CredentialService::Email => unreachable!(),
                },
                || Err("keyring unavailable".to_string()),
                |_| Err("keyring unavailable".to_string()),
                |_| Ok(()),
            )
            .expect("commit dormant credential");
            match service {
                CredentialService::Webdav => {
                    config.webdav_url = None;
                    config.webdav_username = None;
                }
                CredentialService::Cloud => config.cloud_url = None,
                CredentialService::Email => unreachable!(),
            }
            write_config_files(&config_path, &secrets_path, &config).expect("manual endpoint edit");
            let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
            let bindings = read_config_credential_state_file(&state_path)
                .unwrap()
                .unwrap()
                .bindings;
            let required = sync_snapshot_credential_required(&config, "selfhosted", service, false);
            assert!(!required);
            assert_eq!(
                resolve_sync_snapshot_secret_unlocked(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    &config,
                    service,
                    Err("keyring unavailable".to_string()),
                    required,
                )
                .expect("inactive mismatch must not block snapshot"),
                SyncSnapshotSecret::Opaque
            );
            assert_eq!(
                read_config_credential_state_file(&state_path)
                    .unwrap()
                    .unwrap()
                    .bindings,
                bindings,
                "snapshot must not authorize the old secret for the edited endpoint"
            );
            assert!(read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                service,
                || Err("keyring unavailable".to_string()),
            )
            .unwrap_err()
            .contains("endpoint does not match"));
            for explicitly_required in [false, true] {
                let mut demanded_config = config.clone();
                if !explicitly_required {
                    demanded_config.sync_backend = Some(service.state_key().to_string());
                }
                let required = sync_snapshot_credential_required(
                    &demanded_config,
                    "selfhosted",
                    service,
                    explicitly_required,
                );
                assert!(required);
                assert!(resolve_sync_snapshot_secret_unlocked(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    &demanded_config,
                    service,
                    Err("keyring unavailable".to_string()),
                    required,
                )
                .unwrap_err()
                .contains("endpoint does not match"));
            }
            fs::write(&state_path, "{").expect("corrupt credential state");
            assert_eq!(
                resolve_sync_snapshot_secret_unlocked(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    &config,
                    service,
                    Err("keyring unavailable".to_string()),
                    false,
                )
                .unwrap_err(),
                "Config credential state is invalid"
            );
        }
    }

    #[test]
    fn sync_snapshot_preserves_legacy_public_secrets_but_prefers_private_split() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let public = AppConfigToml {
            webdav_password: Some("legacy-public-webdav".to_string()),
            cloud_token: Some("legacy-public-cloud".to_string()),
            ..AppConfigToml::default()
        };
        write_config_toml(&config_path, &public).expect("write legacy public secrets");

        let (_, webdav, cloud) =
            read_snapshot_config_paths(&config_path, &secrets_path).expect("read legacy snapshot");
        assert_eq!(webdav, Ok(Some("legacy-public-webdav".to_string())));
        assert_eq!(cloud, Ok(Some("legacy-public-cloud".to_string())));

        let private = AppConfigToml {
            webdav_password: Some("private-webdav".to_string()),
            cloud_token: Some("private-cloud".to_string()),
            ..AppConfigToml::default()
        };
        write_secrets_toml(&secrets_path, &private).expect("write private split");
        let (_, webdav, cloud) =
            read_snapshot_config_paths(&config_path, &secrets_path).expect("read split snapshot");
        assert_eq!(webdav, Ok(Some("private-webdav".to_string())));
        assert_eq!(cloud, Ok(Some("private-cloud".to_string())));

        fs::write(&secrets_path, "cloud_token = truncated-token\n").expect("corrupt private split");
        let (_, webdav, cloud) = read_snapshot_config_paths(&config_path, &secrets_path)
            .expect("corrupt private split yields opaque secret authority");
        assert!(webdav.is_err());
        assert!(cloud.is_err());
    }

    #[test]
    fn secrets_publication_failure_preserves_the_existing_file() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let secrets_path = dir.path().join("secrets.toml");
        let original = b"# Mindwtr desktop secrets\nlocal_api_token = \"old-token\"\n";
        fs::write(&secrets_path, original).expect("write existing secrets");
        let mut replacement = AppConfigToml::default();
        replacement.local_api_token = Some("new-token".to_string());

        let result = write_secrets_toml_with_hooks(
            &secrets_path,
            &replacement,
            restrict_to_owner,
            |temp_file, _destination| {
                drop(temp_file);
                Err("injected secrets publication failure".to_string())
            },
        );

        assert_eq!(
            result.expect_err("publication must fail"),
            "injected secrets publication failure"
        );
        assert_eq!(
            fs::read(&secrets_path).expect("existing secrets remain"),
            original,
            "atomic publication failure must not truncate credentials"
        );
        assert_eq!(
            fs::read_dir(dir.path())
                .expect("read secrets directory")
                .count(),
            1,
            "the failed temporary file is cleaned up"
        );
    }

    #[cfg(unix)]
    #[test]
    fn secrets_toml_is_owner_only() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let secrets_path = dir.path().join("secrets.toml");

        write_config_files(
            &dir.path().join("config.toml"),
            &secrets_path,
            &fully_populated_config(),
        )
        .expect("should write config and secrets files");

        let mode = fs::metadata(&secrets_path)
            .expect("secrets.toml should exist")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            mode, 0o600,
            "secrets.toml must not be readable by other users"
        );
    }

    #[cfg(unix)]
    #[test]
    fn secrets_toml_stays_owner_only_on_overwrite() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let config = fully_populated_config();

        write_config_files(&config_path, &secrets_path, &config).expect("should write first time");

        fs::set_permissions(&secrets_path, fs::Permissions::from_mode(0o644))
            .expect("should loosen secrets.toml");
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755))
            .expect("should loosen the containing dir");

        write_config_files(&config_path, &secrets_path, &config).expect("should write second time");

        let file_mode = fs::metadata(&secrets_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            file_mode, 0o600,
            "an overwrite must restore owner-only access on secrets.toml"
        );
        let dir_mode = fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            dir_mode, 0o700,
            "the directory holding secrets.toml must not be traversable by other users"
        );
    }

    #[cfg(unix)]
    #[test]
    fn secrets_toml_is_restricted_before_plaintext_is_written() {
        let dir = tempfile::tempdir().expect("tempdir");
        let secrets_path = dir.path().join("secrets.toml");
        let mut saw_empty_secret_file = false;

        write_secrets_toml_with_restrict(&secrets_path, &fully_populated_config(), |path, mode| {
            if path.is_file() && path != secrets_path {
                assert_eq!(mode, 0o600);
                assert_eq!(fs::metadata(path).expect("temp metadata").len(), 0);
                saw_empty_secret_file = true;
            }
            restrict_to_owner(path, mode)
        })
        .expect("secure write");

        assert!(
            saw_empty_secret_file,
            "the empty file is protected before content is written"
        );
        assert!(
            fs::read_to_string(&secrets_path)
                .expect("secrets content")
                .contains("local-api-token-value"),
            "the protected file receives the serialized secrets"
        );
    }

    #[cfg(unix)]
    #[test]
    fn secrets_toml_prewrite_permission_failure_leaves_no_plaintext_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let secrets_path = dir.path().join("secrets.toml");

        let result = write_secrets_toml_with_restrict(
            &secrets_path,
            &fully_populated_config(),
            |path, mode| {
                if path.is_file() {
                    assert_eq!(mode, 0o600);
                    assert_eq!(fs::metadata(path).expect("temp metadata").len(), 0);
                    return Err("injected chmod failure".to_string());
                }
                restrict_to_owner(path, mode)
            },
        );

        assert_eq!(
            result.expect_err("write must fail"),
            "injected chmod failure"
        );
        assert!(!secrets_path.exists(), "no destination file is published");
        assert_eq!(
            fs::read_dir(dir.path())
                .expect("read secrets directory")
                .count(),
            0,
            "the empty temporary file is cleaned up"
        );
    }

    #[test]
    fn no_function_writes_the_config_after_a_read_that_hides_its_error() {
        const WRITES_ONLY_A_VALUE_IT_READ: &str = "get_ai_key";
        let sources = [
            ("autostart.rs", include_str!("autostart.rs")),
            ("config.rs", include_str!("config.rs")),
            ("lib.rs", include_str!("lib.rs")),
            ("local_api.rs", include_str!("local_api.rs")),
            ("platform.rs", include_str!("platform.rs")),
            ("storage.rs", include_str!("storage.rs")),
            ("sync.rs", include_str!("sync.rs")),
        ];
        let mut hiding_writers = Vec::new();
        for (file, source) in sources {
            let source = source.replace("\r\n", "\n");
            let product_code = source.split("\nmod tests {").next().unwrap_or(&source);
            for body in product_code.split("\n}\n") {
                let hides_error = body.contains(" read_config(")
                    || body.contains(" read_config_without_password_store(");
                let name = body
                    .split_once("fn ")
                    .and_then(|(_, rest)| rest.split('(').next())
                    .unwrap_or_default();
                if hides_error
                    && body.contains("write_config_files(")
                    && name != WRITES_ONLY_A_VALUE_IT_READ
                {
                    hiding_writers.push(format!("{file}: {name}"));
                }
            }
        }
        assert_eq!(hiding_writers, Vec::<String>::new());
    }

    #[test]
    fn a_setting_not_saved_because_of_a_damaged_file_names_the_file_and_what_to_do() {
        for damaged in ["config.toml", "secrets.toml"] {
            let dir = tempfile::tempdir().expect("should create temp dir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            fs::write(dir.path().join(damaged), "sync_backend = webdav\n").expect("write damaged");

            let error = read_config_files_verified(&config_path, &secrets_path)
                .map(|_| ())
                .expect_err("a damaged file must not read as empty settings");
            let shown = advice_for_unreadable_config(&config_path, &secrets_path, error);

            assert_eq!(
                shown,
                format!(
                    "Refusing to overwrite {}: its current contents could not be parsed. \
                     Fix or remove the file by hand, then retry.",
                    dir.path().join(damaged).display()
                )
            );
        }
    }

    #[test]
    fn a_setting_not_saved_for_another_reason_keeps_that_reason() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let shown = advice_for_unreadable_config(
            &dir.path().join("config.toml"),
            &dir.path().join("secrets.toml"),
            "another reason".to_string(),
        );

        assert_eq!(shown, "another reason");
    }

    #[test]
    fn write_config_files_refuses_to_overwrite_an_unparseable_config_toml() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");

        let corrupt = "# Mindwtr desktop config\nsync_backend = webdav\n";
        fs::write(&config_path, corrupt).expect("should write corrupt config.toml");

        let mut config = read_config_toml(&config_path);
        assert_eq!(config.sync_backend, None, "corrupt file reads as empty");
        config.local_api_port = Some("3456".to_string());

        let result = write_config_files(&config_path, &secrets_path, &config);

        assert!(result.is_err(), "write must refuse, not silently succeed");
        let on_disk = fs::read_to_string(&config_path).expect("config.toml should still exist");
        assert_eq!(
            on_disk, corrupt,
            "the original corrupt file must survive completely untouched"
        );
    }

    #[test]
    fn public_setting_write_preserves_both_files_when_secrets_are_unparseable() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let public = b"# Mindwtr desktop config\nsync_backend = \"off\"\n";
        let corrupt_secrets = b"# Mindwtr desktop secrets\nlocal_api_token = truncated-token\n";
        fs::write(&config_path, public).expect("write public config");
        fs::write(&secrets_path, corrupt_secrets).expect("write corrupt secrets");

        let mut config = read_config_toml(&config_path);
        merge_config(&mut config, read_config_toml(&secrets_path));
        config.local_api_port = Some("3456".to_string());

        let result = write_config_files(&config_path, &secrets_path, &config);

        assert!(
            result.is_err(),
            "the two-file write must fail before mutation"
        );
        assert_eq!(
            fs::read(&config_path).expect("public config remains"),
            public,
            "config.toml must remain byte-identical"
        );
        assert_eq!(
            fs::read(&secrets_path).expect("secrets remain"),
            corrupt_secrets,
            "recoverable secret bytes must never be removed"
        );
    }

    #[test]
    fn atomic_config_publication_does_not_acknowledge_a_namespace_barrier_failure() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");

        let error = write_atomic_text_with_hooks(
            &config_path,
            "sync_backend = \"off\"\n",
            false,
            |temp_file, destination| {
                temp_file
                    .persist(destination)
                    .map(|_| ())
                    .map_err(|error| error.error.to_string())
            },
            |parent| {
                assert_eq!(parent, dir.path());
                Err("injected namespace durability failure".to_string())
            },
        )
        .expect_err("a failed namespace barrier must not acknowledge publication");

        assert_eq!(error, "injected namespace durability failure");
        assert_eq!(
            fs::read_to_string(&config_path).expect("rename completed before the barrier"),
            "sync_backend = \"off\"\n"
        );
    }

    #[test]
    fn config_deletion_does_not_acknowledge_a_namespace_barrier_failure() {
        let dir = tempfile::tempdir().expect("tempdir");
        let secrets_path = dir.path().join("secrets.toml");
        fs::write(&secrets_path, "local_api_token = \"secret\"\n").expect("seed secret");

        let error = remove_file_durably_with_hooks(
            &secrets_path,
            |path| match fs::remove_file(path) {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(error.to_string()),
            },
            |parent| {
                assert_eq!(parent, dir.path());
                Err("injected deletion durability failure".to_string())
            },
        )
        .expect_err("a failed namespace barrier must not acknowledge deletion");

        assert_eq!(error, "injected deletion durability failure");
        assert!(
            !secrets_path.exists(),
            "delete completed before the barrier"
        );
    }

    #[test]
    fn config_pair_publication_rolls_back_every_failed_stage() {
        for failed_stage in ConfigPublicationStage::ALL {
            let dir = tempfile::tempdir().expect("tempdir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let previous = AppConfigToml {
                local_api_port: Some("1111".to_string()),
                local_api_token: Some("old-secret".to_string()),
                ..AppConfigToml::default()
            };
            write_config_files(&config_path, &secrets_path, &previous).expect("seed config");
            let replacement = AppConfigToml {
                local_api_port: Some("2222".to_string()),
                local_api_token: Some("new-secret".to_string()),
                ..AppConfigToml::default()
            };

            let result = write_config_files_with_stage_hook(
                &config_path,
                &secrets_path,
                &replacement,
                |stage| {
                    if stage == failed_stage {
                        Err(format!("injected {stage:?} failure"))
                    } else {
                        Ok(())
                    }
                },
            );

            assert!(
                result.is_err(),
                "{failed_stage:?} must not acknowledge success"
            );
            let recovered = read_config_files_verified(&config_path, &secrets_path)
                .expect("ordinary publication failure rolls back or recovers");
            assert_eq!(recovered, previous, "{failed_stage:?} exposed a torn pair");
        }
    }

    #[test]
    fn config_pair_reader_recovers_a_crash_between_file_publications() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let previous = AppConfigToml {
            local_api_port: Some("1111".to_string()),
            local_api_token: Some("old-secret".to_string()),
            ..AppConfigToml::default()
        };
        write_config_files(&config_path, &secrets_path, &previous).expect("seed config");
        let replacement = AppConfigToml {
            local_api_port: Some("2222".to_string()),
            local_api_token: Some("new-secret".to_string()),
            ..AppConfigToml::default()
        };
        let (public, private) = split_config_for_secrets(&replacement);
        let public_content =
            serialize_config_toml_with_header(&config_path, &public, "# Mindwtr desktop config")
                .expect("serialize public");
        let private_content =
            serialize_config_toml_with_header(&secrets_path, &private, "# Mindwtr desktop secrets")
                .expect("serialize private");
        restore_optional_file(
            &config_rollback_path(&config_path),
            read_optional_bytes(&config_path).unwrap().as_deref(),
            true,
        )
        .unwrap();
        restore_optional_file(
            &config_rollback_path(&secrets_path),
            read_optional_bytes(&secrets_path).unwrap().as_deref(),
            true,
        )
        .unwrap();
        let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
        let mut state = read_config_credential_state_file(&state_path)
            .unwrap()
            .expect("state exists");
        state.pending_config = Some(ConfigPublicationPending {
            generation: state.config_generation + 1,
            config_fingerprint: Some(fingerprint_bytes(public_content.as_bytes())),
            secrets_fingerprint: Some(fingerprint_bytes(private_content.as_bytes())),
        });
        write_config_credential_state_file(&state_path, &state).unwrap();
        write_atomic_text(&config_path, &public_content, false).unwrap();

        let recovered = read_config_files_verified(&config_path, &secrets_path)
            .expect("partial generation recovers from durable backups");
        assert_eq!(recovered, previous);
    }

    #[test]
    fn sync_backend_reader_recovers_config_pair_before_reconciling_marker() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let dropbox_state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let previous = AppConfigToml {
            sync_backend: Some("off".to_string()),
            local_api_port: Some("1111".to_string()),
            local_api_token: Some("old-secret".to_string()),
            ..AppConfigToml::default()
        };
        write_config_files(&config_path, &secrets_path, &previous).expect("seed config");
        write_dropbox_credential_state_file(
            &dropbox_state_path,
            &DropboxCredentialStateFile::default(),
        )
        .expect("seed backend marker");

        let replacement = AppConfigToml {
            sync_backend: Some("cloud".to_string()),
            local_api_port: Some("2222".to_string()),
            local_api_token: Some("new-secret".to_string()),
            ..AppConfigToml::default()
        };
        let (public, private) = split_config_for_secrets(&replacement);
        let public_content =
            serialize_config_toml_with_header(&config_path, &public, "# Mindwtr desktop config")
                .expect("serialize public");
        let private_content =
            serialize_config_toml_with_header(&secrets_path, &private, "# Mindwtr desktop secrets")
                .expect("serialize private");
        restore_optional_file(
            &config_rollback_path(&config_path),
            read_optional_bytes(&config_path).unwrap().as_deref(),
            true,
        )
        .unwrap();
        restore_optional_file(
            &config_rollback_path(&secrets_path),
            read_optional_bytes(&secrets_path).unwrap().as_deref(),
            true,
        )
        .unwrap();
        let config_state_path = config_credential_state_path_from_secrets_path(&secrets_path);
        let mut config_state = read_config_credential_state_file(&config_state_path)
            .unwrap()
            .expect("state exists");
        config_state.pending_config = Some(ConfigPublicationPending {
            generation: config_state.config_generation + 1,
            config_fingerprint: Some(fingerprint_bytes(public_content.as_bytes())),
            secrets_fingerprint: Some(fingerprint_bytes(private_content.as_bytes())),
        });
        write_config_credential_state_file(&config_state_path, &config_state).unwrap();
        write_atomic_text(&config_path, &public_content, false).unwrap();

        let (raw_backend, _) = read_sync_backend_publication_state_paths_with(
            &config_path,
            &secrets_path,
            &dropbox_state_path,
            || {},
        )
        .expect("backend reader recovers config transaction first");
        let recovered = read_config_files_verified(&config_path, &secrets_path)
            .expect("recovered config remains readable");

        assert_eq!(raw_backend, "off");
        assert_eq!(recovered, previous);
    }

    #[test]
    fn bound_credential_update_never_exposes_a_mixed_endpoint_and_secret() {
        for failed_stage in CredentialPublicationStage::ALL {
            let dir = tempfile::tempdir().expect("tempdir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let keyring = std::cell::RefCell::new(None::<String>);
            write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
                .expect("seed config");
            update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(Some("old-password".to_string())),
                |config| {
                    config.webdav_url = Some("https://old.example/dav".to_string());
                    config.webdav_username = Some("alice".to_string());
                },
                || Ok(keyring.borrow().clone()),
                |secret| {
                    *keyring.borrow_mut() = secret;
                    Ok(())
                },
                |_| Ok(()),
            )
            .expect("seed bound credential");

            let result = update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(Some("new-password".to_string())),
                |config| {
                    config.webdav_url = Some("https://new.example/dav".to_string());
                    config.webdav_username = Some("bob".to_string());
                },
                || Ok(keyring.borrow().clone()),
                |secret| {
                    *keyring.borrow_mut() = secret;
                    Ok(())
                },
                |stage| {
                    if stage == failed_stage {
                        Err(format!("injected {stage:?} failure"))
                    } else {
                        Ok(())
                    }
                },
            );
            assert!(
                result.is_err(),
                "{failed_stage:?} must not acknowledge success"
            );

            if let Ok((config, password)) = read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                || Ok(keyring.borrow().clone()),
            ) {
                assert_eq!(
                    config.webdav_url.as_deref(),
                    Some("https://old.example/dav")
                );
                assert_eq!(config.webdav_username.as_deref(), Some("alice"));
                assert_eq!(password.as_deref(), Some("old-password"));
            }
        }
    }

    #[test]
    fn bound_credential_uses_private_fallback_when_keyring_is_unavailable() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");

        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("fallback-token".to_string())),
            |config| config.cloud_url = Some("https://cloud.example".to_string()),
            || Err("keyring unavailable".to_string()),
            |_| Err("keyring unavailable".to_string()),
            |_| Ok(()),
        )
        .expect("plaintext fallback remains a supported transaction");

        let (config, token) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            || Err("keyring unavailable".to_string()),
        )
        .expect("committed fallback binding is readable");
        assert_eq!(config.cloud_url.as_deref(), Some("https://cloud.example"));
        assert_eq!(token.as_deref(), Some("fallback-token"));
        assert!(read_config_toml(&config_path).cloud_token.is_none());
        assert_eq!(
            read_config_toml(&secrets_path).cloud_token.as_deref(),
            Some("fallback-token")
        );
    }

    #[test]
    fn bound_credential_keeps_then_clears_without_trusting_a_stale_keyring_value() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(Some("kept-password".to_string())),
            |config| config.webdav_url = Some("https://old.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("seed binding");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Keep,
            |config| config.webdav_url = Some("https://new.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("rebind kept password to new endpoint");
        let (kept_config, kept_password) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            || Ok(keyring.borrow().clone()),
        )
        .expect("kept binding reads");
        assert_eq!(
            kept_config.webdav_url.as_deref(),
            Some("https://new.example")
        );
        assert_eq!(kept_password.as_deref(), Some("kept-password"));

        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(None),
            |config| config.webdav_url = None,
            || Ok(keyring.borrow().clone()),
            |secret| {
                if secret.is_none() {
                    return Err("injected keyring delete failure".to_string());
                }
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("clear commits an absent credential binding");
        assert_eq!(
            keyring.borrow().as_deref(),
            Some("kept-password"),
            "the test keeps a stale keyring value to prove it is non-authoritative"
        );
        let (cleared_config, cleared_password) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            || Ok(keyring.borrow().clone()),
        )
        .expect("cleared binding reads");
        assert!(cleared_config.webdav_url.is_none());
        assert!(cleared_password.is_none());
    }

    #[test]
    fn clearing_webdav_disables_its_backend_before_credentials_and_preserves_other_backends() {
        for backend in ["webdav", "cloud", "file", "off"] {
            let dir = tempfile::tempdir().expect("tempdir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let state_path = sync_backend_state_path_from_secrets_path(&secrets_path);
            write_config_files(
                &config_path,
                &secrets_path,
                &AppConfigToml {
                    sync_backend: Some(backend.to_string()),
                    cloud_url: Some("https://cloud.example".to_string()),
                    cloud_token: Some("cloud-token".to_string()),
                    ..Default::default()
                },
            )
            .expect("seed config");
            update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(Some("dav-password".to_string())),
                |config| config.webdav_url = Some("https://dav.example".to_string()),
                || Err("keyring unavailable".to_string()),
                |_| Err("keyring unavailable".to_string()),
                |_| Ok(()),
            )
            .expect("seed WebDAV credential");
            if backend == "webdav" {
                assert!(disable_webdav_before_clear_paths_with(
                    &config_path,
                    &secrets_path,
                    &state_path,
                    || Err("injected backend publication failure".to_string()),
                )
                .is_err());
                assert_eq!(
                    read_sync_backend_publication_state_paths_with(
                        &config_path,
                        &secrets_path,
                        &state_path,
                        || {},
                    )
                    .unwrap()
                    .0,
                    "webdav"
                );
                assert_eq!(
                    read_bound_credential_paths_with(
                        &config_path,
                        &secrets_path,
                        &test_binding_key,
                        CredentialService::Webdav,
                        || Err("keyring unavailable".to_string()),
                    )
                    .unwrap()
                    .1
                    .as_deref(),
                    Some("dav-password")
                );
            }
            disable_webdav_before_clear_paths_with(
                &config_path,
                &secrets_path,
                &state_path,
                || Ok(()),
            )
            .expect("disable active WebDAV before clear");
            let expected_backend = if backend == "webdav" { "off" } else { backend };
            assert!(update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(None),
                clear_webdav_config_fields,
                || Err("keyring unavailable".to_string()),
                |_| Err("keyring unavailable".to_string()),
                |stage| if stage == CredentialPublicationStage::ConfigPair {
                    Err("injected credential publication failure".to_string())
                } else {
                    Ok(())
                },
            )
            .is_err());
            let (config, password) = read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                || Err("keyring unavailable".to_string()),
            )
            .expect("failed clear preserves credential");
            assert_eq!(config.sync_backend.as_deref(), Some(expected_backend));
            assert_eq!(password.as_deref(), Some("dav-password"));
            let cleared = update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(None),
                clear_webdav_config_fields,
                || Err("keyring unavailable".to_string()),
                |_| Err("keyring unavailable".to_string()),
                |_| Ok(()),
            )
            .expect("retry commits clear");
            assert!(cleared.webdav_url.is_none());
            assert!(cleared.webdav_username.is_none());
            assert!(cleared.webdav_password.is_none());
            assert_eq!(cleared.cloud_url.as_deref(), Some("https://cloud.example"));
            assert_eq!(cleared.cloud_token.as_deref(), Some("cloud-token"));
            assert_eq!(
                read_sync_backend_publication_state_paths_with(
                    &config_path,
                    &secrets_path,
                    &state_path,
                    || {},
                )
                .unwrap()
                .0,
                expected_backend
            );
            assert!(read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                || Ok(Some("stale-keyring-password".to_string())),
            )
            .unwrap()
            .1
            .is_none());
        }
    }

    #[test]
    fn rmw_holder_gap_loses_a_cred_only_writers_update_without_the_outer_rmw_lock() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");

        let (read_done_tx, read_done_rx) = std::sync::mpsc::channel::<()>();
        let (proceed_tx, proceed_rx) = std::sync::mpsc::channel::<()>();
        let (rmw_config_path, rmw_secrets_path) = (config_path.clone(), secrets_path.clone());
        let rmw_writer = std::thread::spawn(move || {
            let _guard = lock_config_read_modify_write().expect("rmw lock");
            let mut config =
                read_config_files_verified(&rmw_config_path, &rmw_secrets_path).expect("read");
            read_done_tx.send(()).expect("signal read done");
            proceed_rx
                .recv()
                .expect("wait for the cred-only writer to finish");
            config.proxy_url = Some("https://rmw-writer.example".to_string());
            write_config_files(&rmw_config_path, &rmw_secrets_path, &config).expect("write");
        });

        read_done_rx.recv().expect("wait for the rmw writer's read");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(None),
            |config| config.webdav_url = Some("https://cred-writer.example".to_string()),
            || Ok(None),
            |_| Ok(()),
            |_| Ok(()),
        )
        .expect("cred-only writer completes");
        proceed_tx.send(()).expect("let the rmw writer proceed");

        rmw_writer.join().expect("rmw writer thread");

        let final_config = read_config_toml(&config_path);
        assert_eq!(
            final_config.proxy_url.as_deref(),
            Some("https://rmw-writer.example")
        );
        assert_eq!(
            final_config.webdav_url, None,
            "demonstrates the bug: the CRED-only writer's change is gone, \
             reverted by the RMW holder's stale-snapshot write"
        );
    }

    #[test]
    fn outer_rmw_lock_on_both_sides_prevents_the_lost_update() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");

        let (rmw_config_path, rmw_secrets_path) = (config_path.clone(), secrets_path.clone());
        let rmw_writer = std::thread::spawn(move || {
            let _guard = lock_config_read_modify_write().expect("rmw lock");
            let mut config =
                read_config_files_verified(&rmw_config_path, &rmw_secrets_path).expect("read");
            config.proxy_url = Some("https://rmw-writer.example".to_string());
            write_config_files(&rmw_config_path, &rmw_secrets_path, &config).expect("write");
        });

        let (cred_config_path, cred_secrets_path) = (config_path.clone(), secrets_path.clone());
        let cred_writer = std::thread::spawn(move || {
            let _guard = lock_config_read_modify_write().expect("rmw lock");
            update_bound_credential_paths_with(
                &cred_config_path,
                &cred_secrets_path,
                &test_binding_key,
                CredentialService::Webdav,
                CredentialSecretUpdate::Replace(None),
                |config| config.webdav_url = Some("https://cred-writer.example".to_string()),
                || Ok(None),
                |_| Ok(()),
                |_| Ok(()),
            )
        });

        rmw_writer.join().expect("rmw writer thread");
        cred_writer
            .join()
            .expect("cred writer thread")
            .expect("cred-only writer completes");

        let final_config = read_config_toml(&config_path);
        assert_eq!(
            final_config.proxy_url.as_deref(),
            Some("https://rmw-writer.example")
        );
        assert_eq!(
            final_config.webdav_url.as_deref(),
            Some("https://cred-writer.example"),
            "both writers' changes must survive once both take the outer RMW lock"
        );
    }

    #[cfg(unix)]
    #[test]
    fn credential_binding_state_is_owner_only_and_contains_no_endpoint_or_secret_bytes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("never-persist-this-token".to_string())),
            |config| config.cloud_url = Some("https://private-endpoint.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("commit binding");

        let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
        let raw = fs::read_to_string(&state_path).expect("read state");
        assert!(!raw.contains("never-persist-this-token"));
        assert!(!raw.contains("private-endpoint.example"));
        assert_eq!(
            fs::metadata(&state_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    #[test]
    fn bound_credential_reader_fails_closed_after_endpoint_only_change() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        let mut committed = update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("cloud-token".to_string())),
            |config| config.cloud_url = Some("https://trusted.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("commit binding");
        committed.cloud_url = Some("https://wrong.example".to_string());
        write_config_files(&config_path, &secrets_path, &committed)
            .expect("publish unrelated whole-config snapshot");

        let result = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            || Ok(keyring.borrow().clone()),
        );
        assert!(
            result.is_err(),
            "a stale token must never reach the changed endpoint"
        );
    }

    #[test]
    fn bound_credential_reader_rejects_an_interrupted_pending_generation() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        let committed = update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("old-token".to_string())),
            |config| config.cloud_url = Some("https://old.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("commit binding");
        let mut interrupted = committed;
        interrupted.cloud_url = Some("https://new.example".to_string());
        let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
        let mut state = read_config_credential_state_file(&state_path)
            .unwrap()
            .expect("state exists");
        state.pending_credential = Some(CredentialBindingPending {
            service: CredentialService::Cloud.state_key().to_string(),
            generation: state.credential_generation + 1,
            endpoint_fingerprint: endpoint_fingerprint(CredentialService::Cloud, &interrupted),
            credential_fingerprint: credential_fingerprint(
                Some("new-token"),
                &CredentialBindingKey::new(&test_binding_key),
            ),
        });
        write_config_credential_state_file(&state_path, &state).unwrap();
        *keyring.borrow_mut() = Some("new-token".to_string());

        assert!(read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            || Ok(keyring.borrow().clone()),
        )
        .is_err());
    }

    #[test]
    fn bound_credential_reader_reconciles_exact_crash_stages() {
        for old_password in [Some("old-password"), None] {
            for crash_stage in CredentialPublicationStage::ALL {
                let dir = tempfile::tempdir().expect("tempdir");
                let config_path = dir.path().join("config.toml");
                let secrets_path = dir.path().join("secrets.toml");
                let keyring = std::cell::RefCell::new(None::<String>);
                write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
                    .expect("seed config");
                let committed = update_bound_credential_paths_with(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    CredentialService::Webdav,
                    CredentialSecretUpdate::Replace(old_password.map(str::to_string)),
                    |config| config.webdav_url = Some("https://old.example/dav".to_string()),
                    || Ok(keyring.borrow().clone()),
                    |secret| {
                        *keyring.borrow_mut() = secret;
                        Ok(())
                    },
                    |_| Ok(()),
                )
                .expect("seed committed binding");
                let mut target = committed;
                target.webdav_url = Some("https://new.example/dav".to_string());
                let target_endpoint = endpoint_fingerprint(CredentialService::Webdav, &target);
                let target_credential = credential_fingerprint(
                    Some("new-password"),
                    &CredentialBindingKey::new(&test_binding_key),
                );
                let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
                let mut state = read_config_credential_state_file(&state_path)
                    .unwrap()
                    .expect("state exists");
                let target_generation = state.credential_generation + 1;
                state.pending_credential = Some(CredentialBindingPending {
                    service: CredentialService::Webdav.state_key().to_string(),
                    generation: target_generation,
                    endpoint_fingerprint: target_endpoint.clone(),
                    credential_fingerprint: target_credential.clone(),
                });
                write_config_credential_state_file(&state_path, &state).unwrap();

                if crash_stage != CredentialPublicationStage::PendingState {
                    *keyring.borrow_mut() = Some("new-password".to_string());
                }
                if matches!(
                    crash_stage,
                    CredentialPublicationStage::ConfigPair
                        | CredentialPublicationStage::ReadBack
                        | CredentialPublicationStage::CommittedState
                ) {
                    write_config_files(&config_path, &secrets_path, &target)
                        .expect("publish target config pair");
                }
                if crash_stage == CredentialPublicationStage::CommittedState {
                    let mut state = read_config_credential_state_file(&state_path)
                        .unwrap()
                        .expect("state exists");
                    state.credential_generation = target_generation;
                    state.bindings.insert(
                        CredentialService::Webdav.state_key().to_string(),
                        CredentialBinding {
                            generation: target_generation,
                            endpoint_fingerprint: target_endpoint,
                            credential_fingerprint: target_credential,
                        },
                    );
                    state.pending_credential = None;
                    write_config_credential_state_file(&state_path, &state).unwrap();
                }

                let result = read_bound_credential_paths_with(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    CredentialService::Webdav,
                    || Ok(keyring.borrow().clone()),
                );
                if crash_stage == CredentialPublicationStage::SecretStore {
                    assert!(result.is_err(), "{crash_stage:?} must remain fail-closed");
                } else {
                    let (config, password) = result.expect("exact generation reconciles");
                    let expected_endpoint =
                        if crash_stage == CredentialPublicationStage::PendingState {
                            "https://old.example/dav"
                        } else {
                            "https://new.example/dav"
                        };
                    let expected_password =
                        if crash_stage == CredentialPublicationStage::PendingState {
                            old_password
                        } else {
                            Some("new-password")
                        };
                    assert_eq!(config.webdav_url.as_deref(), Some(expected_endpoint));
                    assert_eq!(password.as_deref(), expected_password);
                }

                let recovered_state = read_config_credential_state_file(&state_path)
                    .unwrap()
                    .expect("state exists");
                assert_eq!(
                    recovered_state.pending_credential.is_some(),
                    crash_stage == CredentialPublicationStage::SecretStore,
                    "{crash_stage:?} pending state"
                );
            }
        }
    }

    #[test]
    fn pending_email_and_webdav_updates_do_not_block_committed_cloud_transport() {
        for pending_service in [CredentialService::Email, CredentialService::Webdav] {
            let dir = tempfile::tempdir().expect("tempdir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let cloud_keyring = std::cell::RefCell::new(None::<String>);
            let pending_keyring = std::cell::RefCell::new(None::<String>);
            write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
                .expect("seed config");
            update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Cloud,
                CredentialSecretUpdate::Replace(Some("cloud-token".to_string())),
                |config| config.cloud_url = Some("https://cloud.example".to_string()),
                || Ok(cloud_keyring.borrow().clone()),
                |secret| {
                    *cloud_keyring.borrow_mut() = secret;
                    Ok(())
                },
                |_| Ok(()),
            )
            .expect("seed cloud binding");
            let committed = update_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                pending_service,
                CredentialSecretUpdate::Replace(Some("old-service-secret".to_string())),
                |config| match pending_service {
                    CredentialService::Email => {
                        config.email_capture_config =
                            Some(r#"{"enabled":true,"email":"old@example.com"}"#.to_string())
                    }
                    CredentialService::Webdav => {
                        config.webdav_url = Some("https://old.example/dav".to_string())
                    }
                    CredentialService::Cloud => unreachable!(),
                },
                || Ok(pending_keyring.borrow().clone()),
                |secret| {
                    *pending_keyring.borrow_mut() = secret;
                    Ok(())
                },
                |_| Ok(()),
            )
            .expect("seed service binding");
            let mut target = committed;
            match pending_service {
                CredentialService::Email => {
                    target.email_capture_config =
                        Some(r#"{"enabled":true,"email":"new@example.com"}"#.to_string())
                }
                CredentialService::Webdav => {
                    target.webdav_url = Some("https://new.example/dav".to_string())
                }
                CredentialService::Cloud => unreachable!(),
            }
            let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
            let mut state = read_config_credential_state_file(&state_path)
                .unwrap()
                .expect("state exists");
            state.pending_credential = Some(CredentialBindingPending {
                service: pending_service.state_key().to_string(),
                generation: state.credential_generation + 1,
                endpoint_fingerprint: endpoint_fingerprint(pending_service, &target),
                credential_fingerprint: credential_fingerprint(
                    Some("new-service-secret"),
                    &CredentialBindingKey::new(&test_binding_key),
                ),
            });
            write_config_credential_state_file(&state_path, &state).unwrap();
            *pending_keyring.borrow_mut() = Some("new-service-secret".to_string());

            assert!(read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                pending_service,
                || Ok(pending_keyring.borrow().clone()),
            )
            .is_err());
            let (cloud_config, cloud_token) = read_bound_credential_paths_with(
                &config_path,
                &secrets_path,
                &test_binding_key,
                CredentialService::Cloud,
                || Ok(cloud_keyring.borrow().clone()),
            )
            .expect("unrelated committed cloud binding stays readable");
            assert_eq!(
                cloud_config.cloud_url.as_deref(),
                Some("https://cloud.example")
            );
            assert_eq!(cloud_token.as_deref(), Some("cloud-token"));
            assert_eq!(
                read_config_credential_state_file(&state_path)
                    .unwrap()
                    .expect("state exists")
                    .pending_credential
                    .as_ref()
                    .map(|pending| pending.service.as_str()),
                Some(pending_service.state_key())
            );
        }
    }

    #[test]
    fn unbound_cloud_read_does_not_invalidate_exact_pending_email_recovery() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let email_keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        let committed = update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Email,
            CredentialSecretUpdate::Replace(Some("old-email-secret".to_string())),
            |config| {
                config.email_capture_config =
                    Some(r#"{"enabled":true,"email":"old@example.com"}"#.to_string())
            },
            || Ok(email_keyring.borrow().clone()),
            |secret| {
                *email_keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("seed email binding");

        let mut target = committed;
        target.email_capture_config =
            Some(r#"{"enabled":true,"email":"new@example.com"}"#.to_string());
        let state_path = config_credential_state_path_from_secrets_path(&secrets_path);
        let mut state = read_config_credential_state_file(&state_path)
            .unwrap()
            .expect("state exists");
        let pending_generation = state.credential_generation + 1;
        state.pending_credential = Some(CredentialBindingPending {
            service: CredentialService::Email.state_key().to_string(),
            generation: pending_generation,
            endpoint_fingerprint: endpoint_fingerprint(CredentialService::Email, &target),
            credential_fingerprint: credential_fingerprint(
                Some("new-email-secret"),
                &CredentialBindingKey::new(&test_binding_key),
            ),
        });
        write_config_credential_state_file(&state_path, &state).unwrap();
        *email_keyring.borrow_mut() = Some("new-email-secret".to_string());
        write_config_files(&config_path, &secrets_path, &target)
            .expect("publish exact pending email target");

        let (_, cloud_token) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            || Ok(None),
        )
        .expect("unbound cloud transport remains readable");
        assert_eq!(cloud_token, None);
        let interleaved_state = read_config_credential_state_file(&state_path)
            .unwrap()
            .expect("state exists");
        assert_eq!(
            interleaved_state.credential_generation,
            state.credential_generation
        );
        assert_eq!(
            interleaved_state
                .pending_credential
                .as_ref()
                .map(|pending| pending.generation),
            Some(pending_generation)
        );

        let (recovered_config, recovered_secret) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Email,
            || Ok(email_keyring.borrow().clone()),
        )
        .expect("exact pending email target recovers after unrelated cloud read");
        assert_eq!(
            recovered_config.email_capture_config,
            target.email_capture_config
        );
        assert_eq!(recovered_secret.as_deref(), Some("new-email-secret"));

        let recovered_state = read_config_credential_state_file(&state_path)
            .unwrap()
            .expect("state exists");
        assert!(recovered_state.pending_credential.is_none());
        assert_eq!(
            recovered_state
                .bindings
                .get(CredentialService::Email.state_key())
                .map(|binding| binding.generation),
            Some(pending_generation)
        );
        assert!(recovered_state
            .bindings
            .contains_key(CredentialService::Cloud.state_key()));
    }

    #[test]
    fn legacy_dropbox_fields_migrate_to_dedicated_state_before_they_are_scrubbed() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let public_config = AppConfigToml {
            sync_backend: Some("cloud".to_string()),
            sync_cloud_provider: Some("dropbox".to_string()),
            local_api_port: Some("3456".to_string()),
            ..AppConfigToml::default()
        };
        let legacy_secrets = AppConfigToml {
            dropbox_tokens: Some("legacy-dropbox-token-bundle".to_string()),
            dropbox_promotion_journal: Some("legacy-promotion-journal".to_string()),
            local_api_token: Some("unrelated-local-api-token".to_string()),
            ..AppConfigToml::default()
        };
        write_config_toml(&config_path, &public_config).expect("write legacy public config");
        write_secrets_toml(&secrets_path, &legacy_secrets).expect("write legacy secrets");

        let migrated = load_or_migrate_dropbox_credential_state_paths_unlocked(
            &config_path,
            &secrets_path,
            &state_path,
        )
        .expect("migrate dedicated Dropbox authority");

        assert_eq!(
            migrated.token_fallback.as_deref(),
            Some("legacy-dropbox-token-bundle")
        );
        assert_eq!(
            migrated.promotion_journal.as_deref(),
            Some("legacy-promotion-journal")
        );
        assert_eq!(migrated.sync_backend_marker, "cloud");
        assert_eq!(migrated.cloud_provider, "selfhosted");
        assert_eq!(migrated.cloud_provider_authority, "uninitialized");
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read dedicated state")
                .expect("dedicated state exists"),
            migrated
        );

        let scrubbed_public = read_config_toml(&config_path);
        let scrubbed_secrets = read_config_toml(&secrets_path);
        assert_eq!(scrubbed_public.dropbox_tokens, None);
        assert_eq!(scrubbed_public.dropbox_promotion_journal, None);
        assert_eq!(scrubbed_secrets.dropbox_tokens, None);
        assert_eq!(scrubbed_secrets.dropbox_promotion_journal, None);
        assert_eq!(
            scrubbed_secrets.local_api_token.as_deref(),
            Some("unrelated-local-api-token")
        );
        assert_eq!(scrubbed_public.local_api_port.as_deref(), Some("3456"));
    }

    fn sync_backend_state_with_generation(
        generation: u64,
        token_fallback: &str,
    ) -> DropboxCredentialStateFile {
        DropboxCredentialStateFile {
            token_fallback: Some(token_fallback.to_string()),
            sync_backend_marker: "cloud".to_string(),
            generation,
            ..DropboxCredentialStateFile::default()
        }
    }

    #[test]
    fn legacy_sync_backend_state_file_name_migrates_on_first_path_resolution() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let legacy_path = dir.path().join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME);
        let legacy = sync_backend_state_with_generation(4, "legacy-token-bundle");
        write_dropbox_credential_state_file(&legacy_path, &legacy).expect("write legacy state");

        let resolved = sync_backend_state_path_in(dir.path());

        assert_eq!(resolved, dir.path().join(SYNC_BACKEND_STATE_FILE_NAME));
        assert!(
            !legacy_path.exists(),
            "the legacy name must not survive its own migration"
        );
        assert_eq!(
            read_dropbox_credential_state_file(&resolved)
                .expect("read migrated state")
                .expect("migrated state exists"),
            legacy,
            "migration must move the bytes, not re-derive them"
        );
    }

    #[test]
    fn both_sync_backend_state_file_names_resolve_to_the_newest_valid_generation() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let legacy_path = dir.path().join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME);
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let newer_legacy = sync_backend_state_with_generation(9, "downgrade-token-bundle");
        write_dropbox_credential_state_file(&legacy_path, &newer_legacy)
            .expect("write legacy state");
        write_dropbox_credential_state_file(
            &state_path,
            &sync_backend_state_with_generation(3, "stale-token-bundle"),
        )
        .expect("write current state");

        sync_backend_state_path_in(dir.path());

        assert!(!legacy_path.exists());
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read resolved state")
                .expect("resolved state exists"),
            newer_legacy
        );

        let dir = tempfile::tempdir().expect("should create temp dir");
        let legacy_path = dir.path().join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME);
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let current = sync_backend_state_with_generation(9, "current-token-bundle");
        write_dropbox_credential_state_file(
            &legacy_path,
            &sync_backend_state_with_generation(3, "stale-token-bundle"),
        )
        .expect("write legacy state");
        write_dropbox_credential_state_file(&state_path, &current).expect("write current state");

        sync_backend_state_path_in(dir.path());

        assert!(!legacy_path.exists());
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read resolved state")
                .expect("resolved state exists"),
            current
        );

        let dir = tempfile::tempdir().expect("should create temp dir");
        let legacy_path = dir.path().join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME);
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let valid_legacy = sync_backend_state_with_generation(1, "valid-token-bundle");
        write_dropbox_credential_state_file(&legacy_path, &valid_legacy)
            .expect("write legacy state");
        fs::write(&state_path, b"{ not json").expect("write corrupt current state");

        sync_backend_state_path_in(dir.path());

        assert!(!legacy_path.exists());
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read resolved state")
                .expect("resolved state exists"),
            valid_legacy
        );
    }

    #[test]
    fn sync_backend_state_path_creates_nothing_when_no_state_file_exists() {
        let dir = tempfile::tempdir().expect("should create temp dir");

        let resolved = sync_backend_state_path_in(dir.path());

        assert_eq!(resolved, dir.path().join(SYNC_BACKEND_STATE_FILE_NAME));
        assert!(!resolved.exists());
        assert!(!dir
            .path()
            .join(LEGACY_SYNC_BACKEND_STATE_FILE_NAME)
            .exists());
        assert_eq!(
            fs::read_dir(dir.path()).expect("read profile dir").count(),
            0,
            "resolving the path on a fresh profile must not write anything"
        );
    }

    #[test]
    fn stale_whole_config_write_cannot_resurrect_dedicated_dropbox_authority() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let dedicated = DropboxCredentialStateFile {
            token_fallback: Some("current-candidate-token-bundle".to_string()),
            promotion_journal: Some("current-promotion-journal".to_string()),
            sync_backend_marker: "cloud".to_string(),
            cloud_provider: "dropbox".to_string(),
            cloud_provider_authority: "native".to_string(),
            generation: 7,
            ..DropboxCredentialStateFile::default()
        };
        write_dropbox_credential_state_file(&state_path, &dedicated)
            .expect("publish dedicated authority");

        let stale_snapshot = AppConfigToml {
            sync_backend: Some("off".to_string()),
            dropbox_tokens: Some("stale-previous-token-bundle".to_string()),
            dropbox_promotion_journal: Some("stale-promotion-journal".to_string()),
            local_api_port: Some("4567".to_string()),
            local_api_token: Some("unrelated-local-api-token".to_string()),
            ..AppConfigToml::default()
        };
        write_config_files(&config_path, &secrets_path, &stale_snapshot)
            .expect("persist unrelated stale-snapshot change");

        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read dedicated state")
                .expect("dedicated state remains"),
            dedicated,
            "a generic config write must not overwrite the transaction authority"
        );
        let public = read_config_toml(&config_path);
        let secrets = read_config_toml(&secrets_path);
        assert_eq!(public.local_api_port.as_deref(), Some("4567"));
        assert_eq!(
            secrets.local_api_token.as_deref(),
            Some("unrelated-local-api-token")
        );
        assert_eq!(secrets.dropbox_tokens, None);
        assert_eq!(secrets.dropbox_promotion_journal, None);
        let raw_secrets = fs::read_to_string(&secrets_path).expect("read scrubbed secrets");
        assert!(!raw_secrets.contains("stale-previous-token-bundle"));
        assert!(!raw_secrets.contains("stale-promotion-journal"));
    }

    #[test]
    fn backend_publication_excludes_stale_whole_config_writes_from_the_raw_marker_gap() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let initial = AppConfigToml {
            sync_backend: Some("off".to_string()),
            local_api_port: Some("3456".to_string()),
            ..AppConfigToml::default()
        };
        write_config_toml(&config_path, &initial).expect("write initial config");
        write_dropbox_credential_state_file(&state_path, &DropboxCredentialStateFile::default())
            .expect("write initial marker");

        let (raw_ready_tx, raw_ready_rx) = std::sync::mpsc::channel();
        let (finish_publication_tx, finish_publication_rx) = std::sync::mpsc::channel();
        let publication_config_path = config_path.clone();
        let publication_secrets_path = secrets_path.clone();
        let publication_state_path = state_path.clone();
        let publisher = std::thread::spawn(move || {
            publish_sync_backend_paths_with(
                &publication_config_path,
                &publication_secrets_path,
                &publication_state_path,
                "cloud",
                || {
                    raw_ready_tx.send(()).expect("signal raw publication");
                    finish_publication_rx
                        .recv()
                        .expect("resume marker publication");
                    Ok(())
                },
            )
        });

        raw_ready_rx.recv().expect("raw backend reached disk");
        assert_eq!(
            read_config_toml_optional_strict(&config_path)
                .expect("read raw config")
                .sync_backend
                .as_deref(),
            Some("cloud")
        );
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read marker")
                .expect("marker exists")
                .sync_backend_marker,
            "off",
            "the hook pauses in the former raw/marker gap"
        );
        assert!(matches!(
            DROPBOX_CREDENTIAL_STATE_MUTEX.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ));

        let stale_config_path = config_path.clone();
        let stale_secrets_path = secrets_path.clone();
        let stale_writer = std::thread::spawn(move || {
            let stale = AppConfigToml {
                sync_backend: Some("off".to_string()),
                local_api_port: Some("4567".to_string()),
                ..AppConfigToml::default()
            };
            write_config_files(&stale_config_path, &stale_secrets_path, &stale)
        });

        finish_publication_tx
            .send(())
            .expect("finish backend publication");
        publisher
            .join()
            .expect("publisher thread should not panic")
            .expect("backend publication should succeed");
        stale_writer
            .join()
            .expect("stale writer thread should not panic")
            .expect("stale whole-config write should succeed after publication");

        let persisted = read_config_toml_optional_strict(&config_path).expect("read final config");
        let marker = read_dropbox_credential_state_file(&state_path)
            .expect("read final marker")
            .expect("final marker exists");
        assert_eq!(persisted.sync_backend.as_deref(), Some("cloud"));
        assert_eq!(marker.sync_backend_marker, "cloud");
        assert_eq!(persisted.local_api_port.as_deref(), Some("4567"));
    }

    #[test]
    fn torn_backend_publication_reconciles_to_the_committed_marker() {
        for (committed, attempted, has_journal) in [
            ("off", "cloud", false),
            ("off", "cloud", true),
            ("cloud", "off", false),
            ("cloud", "off", true),
        ] {
            let dir = tempfile::tempdir().expect("should create temp dir");
            let config_path = dir.path().join("config.toml");
            let secrets_path = dir.path().join("secrets.toml");
            let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
            write_config_toml(
                &config_path,
                &AppConfigToml {
                    sync_backend: Some(committed.to_string()),
                    local_api_port: Some("3456".to_string()),
                    ..AppConfigToml::default()
                },
            )
            .expect("write committed config");
            let committed_state = DropboxCredentialStateFile {
                promotion_journal: has_journal.then(|| "pending-journal".to_string()),
                sync_backend_marker: committed.to_string(),
                cloud_provider: if committed == "cloud" {
                    "dropbox".to_string()
                } else {
                    "selfhosted".to_string()
                },
                cloud_provider_authority: "native".to_string(),
                ..DropboxCredentialStateFile::default()
            };
            write_dropbox_credential_state_file(&state_path, &committed_state)
                .expect("write committed marker");

            let error = publish_sync_backend_paths_with(
                &config_path,
                &secrets_path,
                &state_path,
                attempted,
                || Err("injected process stop after raw read-back".to_string()),
            )
            .expect_err("injected stop prevents marker publication");
            assert!(error.contains("injected process stop"));
            assert_eq!(
                read_raw_sync_backend_path_unlocked(&config_path)
                    .expect("raw attempted backend remains after stop"),
                attempted
            );
            assert_eq!(
                read_dropbox_credential_state_file(&state_path)
                    .expect("read committed marker")
                    .expect("committed marker exists")
                    .sync_backend_marker,
                committed
            );

            let (raw, reconciled_state) = read_sync_backend_publication_state_paths_with(
                &config_path,
                &secrets_path,
                &state_path,
                || {},
            )
            .expect("the next backend read reconciles the torn publication");
            assert_eq!(raw, committed);
            assert_eq!(reconciled_state.sync_backend_marker, committed);
            assert_eq!(
                reconciled_state.promotion_journal.is_some(),
                has_journal,
                "reconciliation must not consume credential recovery state"
            );

            let ((snapshot, _, _), snapshot_state) = read_sync_configuration_pair_paths_with(
                &config_path,
                &secrets_path,
                &state_path,
                || {},
            )
            .expect("snapshot observes the stable committed pair");
            assert_eq!(snapshot.sync_backend.as_deref(), Some(committed));
            assert_eq!(snapshot_state.sync_backend_marker, committed);
            assert_eq!(
                snapshot.local_api_port.as_deref(),
                Some("3456"),
                "field-level reconciliation preserves unrelated config"
            );
        }
    }

    #[test]
    fn sync_configuration_snapshot_reads_one_atomic_raw_marker_pair() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        write_config_toml(
            &config_path,
            &AppConfigToml {
                sync_backend: Some("off".to_string()),
                ..AppConfigToml::default()
            },
        )
        .expect("write initial config");
        write_dropbox_credential_state_file(&state_path, &DropboxCredentialStateFile::default())
            .expect("write initial marker");

        let (marker_read_tx, marker_read_rx) = std::sync::mpsc::channel();
        let (finish_snapshot_tx, finish_snapshot_rx) = std::sync::mpsc::channel();
        let snapshot_config_path = config_path.clone();
        let snapshot_secrets_path = secrets_path.clone();
        let snapshot_state_path = state_path.clone();
        let reader = std::thread::spawn(move || {
            read_sync_configuration_pair_paths_with(
                &snapshot_config_path,
                &snapshot_secrets_path,
                &snapshot_state_path,
                || {
                    marker_read_tx.send(()).expect("signal marker read");
                    finish_snapshot_rx.recv().expect("resume snapshot read");
                },
            )
        });

        marker_read_rx.recv().expect("snapshot read marker");
        let writer_config_path = config_path.clone();
        let writer_secrets_path = secrets_path.clone();
        let writer_state_path = state_path.clone();
        let writer = std::thread::spawn(move || {
            publish_sync_backend_paths_with(
                &writer_config_path,
                &writer_secrets_path,
                &writer_state_path,
                "cloud",
                || Ok(()),
            )
        });
        assert!(matches!(
            DROPBOX_CREDENTIAL_STATE_MUTEX.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ));
        finish_snapshot_tx.send(()).expect("finish snapshot read");

        let ((config, _, _), state) = reader
            .join()
            .expect("reader thread should not panic")
            .expect("snapshot pair should read");
        writer
            .join()
            .expect("writer thread should not panic")
            .expect("backend publication should finish");
        assert_eq!(config.sync_backend.as_deref(), Some("off"));
        assert_eq!(state.sync_backend_marker, "off");
    }

    #[test]
    fn dropbox_commit_state_reads_one_atomic_raw_marker_pair() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        write_config_toml(
            &config_path,
            &AppConfigToml {
                sync_backend: Some("off".to_string()),
                ..AppConfigToml::default()
            },
        )
        .expect("write initial config");
        write_dropbox_credential_state_file(&state_path, &DropboxCredentialStateFile::default())
            .expect("write initial marker");

        let (raw_read_tx, raw_read_rx) = std::sync::mpsc::channel();
        let (finish_commit_read_tx, finish_commit_read_rx) = std::sync::mpsc::channel();
        let read_config_path = config_path.clone();
        let read_secrets_path = secrets_path.clone();
        let read_state_path = state_path.clone();
        let reader = std::thread::spawn(move || {
            read_sync_backend_publication_state_paths_with(
                &read_config_path,
                &read_secrets_path,
                &read_state_path,
                || {
                    raw_read_tx.send(()).expect("signal raw read");
                    finish_commit_read_rx
                        .recv()
                        .expect("resume commit-state read");
                },
            )
        });

        raw_read_rx.recv().expect("commit state read raw backend");
        let writer_config_path = config_path.clone();
        let writer_secrets_path = secrets_path.clone();
        let writer_state_path = state_path.clone();
        let writer = std::thread::spawn(move || {
            publish_sync_backend_paths_with(
                &writer_config_path,
                &writer_secrets_path,
                &writer_state_path,
                "cloud",
                || Ok(()),
            )
        });
        assert!(matches!(
            DROPBOX_CREDENTIAL_STATE_MUTEX.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ));
        finish_commit_read_tx
            .send(())
            .expect("finish commit-state read");

        let (raw_backend, state) = reader
            .join()
            .expect("reader thread should not panic")
            .expect("commit-state pair should read");
        writer
            .join()
            .expect("writer thread should not panic")
            .expect("backend publication should finish");
        assert_eq!(raw_backend, "off");
        assert_eq!(state.sync_backend_marker, "off");
    }

    #[cfg(unix)]
    #[test]
    fn dedicated_dropbox_state_is_owner_only_on_create_and_overwrite() {
        let dir = tempfile::tempdir().expect("should create temp dir");
        let state_path = dir.path().join(SYNC_BACKEND_STATE_FILE_NAME);
        let mut state = DropboxCredentialStateFile {
            token_fallback: Some("private-token-bundle".to_string()),
            ..DropboxCredentialStateFile::default()
        };

        write_dropbox_credential_state_file(&state_path, &state).expect("write dedicated state");
        fs::set_permissions(&state_path, fs::Permissions::from_mode(0o644))
            .expect("loosen state file to simulate an older build");
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755))
            .expect("loosen state directory to simulate an older build");
        state.generation = 1;
        write_dropbox_credential_state_file(&state_path, &state)
            .expect("overwrite dedicated state securely");

        let file_mode = fs::metadata(&state_path)
            .expect("state metadata")
            .permissions()
            .mode()
            & 0o777;
        let directory_mode = fs::metadata(dir.path())
            .expect("state directory metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(file_mode, 0o600);
        assert_eq!(directory_mode, 0o700);
        assert_eq!(
            read_dropbox_credential_state_file(&state_path)
                .expect("read state")
                .expect("state exists"),
            state
        );
    }

    #[test]
    fn keyring_less_first_setup_commits_and_resolves_through_the_secrets_fallback() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let dropbox_state_path = sync_backend_state_path_from_secrets_path(&secrets_path);
        let keyring_read = || Err("keyring unavailable".to_string());
        let keyring_write = |_: Option<String>| Err("keyring unavailable".to_string());

        for service in [CredentialService::Webdav, CredentialService::Cloud] {
            let config =
                read_config_files_verified(&config_path, &secrets_path).unwrap_or_default();
            assert_eq!(
                resolve_sync_snapshot_secret_unlocked(
                    &config_path,
                    &secrets_path,
                    &test_binding_key,
                    &config,
                    service,
                    keyring_read(),
                    true,
                )
                .expect("an unconfigured service must not fail the snapshot"),
                SyncSnapshotSecret::Opaque,
            );
        }

        publish_sync_backend_paths_with(
            &config_path,
            &secrets_path,
            &dropbox_state_path,
            "off",
            || Ok(()),
        )
        .expect("disable sync before mutating credentials");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            CredentialSecretUpdate::Replace(Some("dav-password".to_string())),
            |config| {
                config.webdav_url = Some("https://dav.example/mindwtr".to_string());
                config.webdav_username = Some("dav-user".to_string());
                config.webdav_allow_insecure_http = Some("false".to_string());
            },
            keyring_read,
            keyring_write,
            |_| Ok(()),
        )
        .expect("first save must commit through the fallback");
        let committed =
            read_config_files_verified(&config_path, &secrets_path).expect("read committed config");
        assert_eq!(
            resolve_sync_snapshot_secret_unlocked(
                &config_path,
                &secrets_path,
                &test_binding_key,
                &committed,
                CredentialService::Webdav,
                keyring_read(),
                true,
            )
            .expect("verification snapshot"),
            SyncSnapshotSecret::Known("dav-password".to_string()),
        );
        publish_sync_backend_paths_with(
            &config_path,
            &secrets_path,
            &dropbox_state_path,
            "webdav",
            || Ok(()),
        )
        .expect("activate the proven backend");

        let (config, password) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Webdav,
            keyring_read,
        )
        .expect("native sync must resolve the committed credential");
        assert_eq!(
            config.webdav_url.as_deref(),
            Some("https://dav.example/mindwtr")
        );
        assert_eq!(password.as_deref(), Some("dav-password"));
        assert_eq!(
            read_config_toml(&secrets_path).webdav_password.as_deref(),
            Some("dav-password"),
        );
    }

    #[test]
    fn an_unmatched_binding_logs_each_source_state_without_the_secret() {
        let secret = "hunter2-binding-secret";
        let fingerprint =
            credential_fingerprint(Some(secret), &CredentialBindingKey::new(&test_binding_key));
        for (store, fallback_present, file_present, expected) in [
            (
                Ok(Some(secret.to_string())),
                true,
                true,
                "store=other-value fallback=other-value",
            ),
            (Ok(None), false, true, "store=no-entry fallback=no-entry"),
            (
                Err(ENCRYPTED_CREDENTIALS_LOCKED.to_string()),
                false,
                false,
                "store=cannot-unlock fallback=file-missing",
            ),
            (
                Err("Secret portal timed out".to_string()),
                false,
                true,
                "store=portal-unavailable fallback=no-entry",
            ),
            (
                Err("Platform secure storage failure".to_string()),
                false,
                true,
                "store=unavailable fallback=no-entry",
            ),
        ] {
            let line =
                log_unmatched_credential_sources(&store, fallback_present, file_present, "hmac");
            assert!(line.contains("extra.releaseCheck=v1.4.1/credential-binding-sources"));
            assert!(
                line.ends_with(&format!("{expected} binding=hmac")),
                "{line}"
            );
            assert!(!line.contains(secret));
            assert!(!line.contains(&fingerprint[..16]));
        }
    }

    #[test]
    fn reentered_secret_recommits_a_binding_whose_authority_disappeared() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        let keyring = std::cell::RefCell::new(None::<String>);
        write_config_files(&config_path, &secrets_path, &AppConfigToml::default())
            .expect("seed config");
        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("first-token".to_string())),
            |config| config.cloud_url = Some("https://cloud.example".to_string()),
            || Ok(keyring.borrow().clone()),
            |secret| {
                *keyring.borrow_mut() = secret;
                Ok(())
            },
            |_| Ok(()),
        )
        .expect("seed a keyring-backed binding");
        assert!(read_config_toml(&secrets_path).cloud_token.is_none());

        let dead_keyring = || Err("keyring unavailable".to_string());
        let config = read_config_files_verified(&config_path, &secrets_path).expect("read config");
        assert_eq!(
            resolve_sync_snapshot_secret_unlocked(
                &config_path,
                &secrets_path,
                &test_binding_key,
                &config,
                CredentialService::Cloud,
                dead_keyring(),
                true,
            )
            .expect("an unreadable authority stays opaque"),
            SyncSnapshotSecret::Opaque,
        );
        assert!(read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            dead_keyring,
        )
        .is_err());

        update_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            CredentialSecretUpdate::Replace(Some("re-entered-token".to_string())),
            |config| config.cloud_url = Some("https://cloud.example".to_string()),
            dead_keyring,
            |_| Err("keyring unavailable".to_string()),
            |_| Ok(()),
        )
        .expect("a re-entered secret replaces an unreadable binding");

        let (config, token) = read_bound_credential_paths_with(
            &config_path,
            &secrets_path,
            &test_binding_key,
            CredentialService::Cloud,
            dead_keyring,
        )
        .expect("the re-entered credential resolves");
        assert_eq!(config.cloud_url.as_deref(), Some("https://cloud.example"));
        assert_eq!(token.as_deref(), Some("re-entered-token"));
    }

    fn seeded_ai_key_paths(seed: AppConfigToml) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let config_path = dir.path().join("config.toml");
        let secrets_path = dir.path().join("secrets.toml");
        write_config_files(&config_path, &secrets_path, &seed).expect("seed config");
        (dir, config_path, secrets_path)
    }

    #[test]
    fn strict_ai_key_read_on_a_plaintext_device_reads_each_slot_when_the_keyring_fails() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai: Some("sk-plaintext".to_string()),
            ..AppConfigToml::default()
        });

        let stored = read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai", |_| {
            Err("no secret service".to_string())
        });
        let empty =
            read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai-compatible", |_| {
                Err("no secret service".to_string())
            });

        assert_eq!(stored, Ok("sk-plaintext".to_string()));
        assert_eq!(empty, Ok(String::new()));
    }

    #[test]
    fn strict_ai_key_move_on_a_plaintext_device_sees_what_the_core_step_expects() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai: Some("sk-official".to_string()),
            ..AppConfigToml::default()
        });
        let failing =
            |_: &str| -> Result<Option<String>, String> { Err("no secret service".to_string()) };
        let read = |provider: &str| {
            read_ai_key_strict_paths_with(&config_path, &secrets_path, provider, failing)
        };
        let write = |provider: &str, value: Option<String>| {
            write_ai_key_strict_paths_with(
                &config_path,
                &secrets_path,
                provider,
                value,
                true,
                failing,
                |_, _| panic!("an unreadable keyring item is never touched"),
            )
        };

        assert_eq!(read("openai"), Ok("sk-official".to_string()));
        assert_eq!(read("openai-compatible"), Ok(String::new()));
        assert_eq!(
            write("openai-compatible", Some("sk-official".to_string())),
            Ok(true)
        );
        assert_eq!(read("openai-compatible"), Ok("sk-official".to_string()));
        assert_eq!(write("openai", None), Ok(false));
        assert_eq!(read("openai"), Ok(String::new()));
    }

    #[test]
    fn strict_ai_key_mixed_storage_device_fails_while_the_keyring_is_locked() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_gemini: Some("gemini-plaintext".to_string()),
            ..AppConfigToml::default()
        });
        let locked =
            |_: &str| -> Result<Option<String>, String> { Err("keyring locked".to_string()) };

        let official = read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai", locked);
        let compatible =
            read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai-compatible", locked);
        let cleared = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai",
            None,
            true,
            locked,
            |_, _| panic!("an unreadable keyring item is never deleted"),
        );

        assert_eq!(official, Err("keyring locked".to_string()));
        assert_eq!(compatible, Err("keyring locked".to_string()));
        assert_eq!(cleared, Err("keyring locked".to_string()));
    }

    #[test]
    fn strict_ai_key_read_fails_when_the_keyring_fails_and_no_key_is_in_plain_text() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml::default());

        let locked =
            read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai-compatible", |_| {
                Err("keyring locked".to_string())
            });

        assert_eq!(locked, Err("keyring locked".to_string()));
    }

    #[test]
    fn strict_ai_key_read_separates_an_empty_slot_from_a_stored_key() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai_compatible: Some("sk-plaintext".to_string()),
            ..AppConfigToml::default()
        });
        let mut asked = Vec::new();

        let empty = read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai", |key| {
            asked.push(key.to_string());
            Ok(None)
        });
        let plaintext = read_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai-compatible",
            |key| {
                asked.push(key.to_string());
                Ok(None)
            },
        );
        let keyring =
            read_ai_key_strict_paths_with(&config_path, &secrets_path, "openai-compatible", |_| {
                Ok(Some("sk-keyring".to_string()))
            });

        assert_eq!(empty, Ok(String::new()));
        assert_eq!(plaintext, Ok("sk-plaintext".to_string()));
        assert_eq!(keyring, Ok("sk-keyring".to_string()));
        assert_eq!(asked, vec![KEYRING_AI_OPENAI, KEYRING_AI_OPENAI_COMPATIBLE]);
    }

    #[test]
    fn strict_ai_key_write_stores_openai_compatible_in_its_own_slot() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai: Some("sk-official-plaintext".to_string()),
            ai_key_openai_compatible: Some("sk-stale".to_string()),
            ..AppConfigToml::default()
        });
        let mut written = Vec::new();

        write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai-compatible",
            Some(" sk-local ".to_string()),
            true,
            |_| Ok(None),
            |key, value| {
                written.push((key.to_string(), value));
                Ok(())
            },
        )
        .expect("keyring write succeeds");

        assert_eq!(
            written,
            vec![(
                KEYRING_AI_OPENAI_COMPATIBLE.to_string(),
                Some("sk-local".to_string())
            )]
        );
        let config = read_config_files_verified(&config_path, &secrets_path).expect("read");
        assert!(config.ai_key_openai_compatible.is_none());
        assert_eq!(
            config.ai_key_openai.as_deref(),
            Some("sk-official-plaintext")
        );
    }

    #[test]
    fn strict_ai_key_write_on_a_plaintext_device_never_touches_a_keyring_it_cannot_read() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai: Some("sk-official".to_string()),
            ..AppConfigToml::default()
        });

        let copied = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai-compatible",
            Some("sk-official".to_string()),
            true,
            |_| Err("no secret service".to_string()),
            |_, _| panic!("an unreadable keyring item is never overwritten"),
        );
        let cleared = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai",
            None,
            true,
            |_| Err("no secret service".to_string()),
            |_, _| panic!("an unreadable keyring item is never deleted"),
        );

        assert_eq!(copied, Ok(true));
        assert_eq!(cleared, Ok(false));
        let config = read_config_files_verified(&config_path, &secrets_path).expect("read");
        assert_eq!(
            config.ai_key_openai_compatible.as_deref(),
            Some("sk-official")
        );
        assert!(config.ai_key_openai.is_none());
    }

    #[test]
    fn strict_ai_key_write_falls_back_to_plaintext_when_a_readable_keyring_refuses_it() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml::default());

        let written = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai-compatible",
            Some("sk-local".to_string()),
            true,
            |_| Ok(None),
            |_, _| Err("keyring refused".to_string()),
        );

        assert_eq!(written, Ok(true));
        let config = read_config_files_verified(&config_path, &secrets_path).expect("read");
        assert_eq!(config.ai_key_openai_compatible.as_deref(), Some("sk-local"));
    }

    #[test]
    fn strict_ai_key_clear_fails_when_the_keyring_fails_and_no_key_is_in_plain_text() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml::default());

        let unreadable = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai",
            None,
            true,
            |_| Err("keyring locked".to_string()),
            |_, _| panic!("an unreadable keyring item is never deleted"),
        );
        let refused = write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai",
            None,
            true,
            |_| Ok(Some("sk-official".to_string())),
            |_, _| Err("keyring refused".to_string()),
        );

        assert_eq!(unreadable, Err("keyring locked".to_string()));
        assert_eq!(refused, Err("keyring refused".to_string()));
    }

    #[test]
    fn strict_ai_key_write_uses_secrets_toml_in_portable_mode() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml {
            ai_key_openai: Some("sk-official".to_string()),
            ..AppConfigToml::default()
        });

        write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai-compatible",
            Some("sk-official".to_string()),
            false,
            |_| panic!("portable mode never touches the keyring"),
            |_, _| panic!("portable mode never touches the keyring"),
        )
        .expect("copy");
        write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "openai",
            None,
            false,
            |_| panic!("portable mode never touches the keyring"),
            |_, _| panic!("portable mode never touches the keyring"),
        )
        .expect("clear");

        let config = read_config_files_verified(&config_path, &secrets_path).expect("read");
        assert!(config.ai_key_openai.is_none());
        assert_eq!(
            config.ai_key_openai_compatible.as_deref(),
            Some("sk-official")
        );
        assert!(read_config_toml(&config_path)
            .ai_key_openai_compatible
            .is_none());
    }

    #[test]
    fn strict_ai_key_ports_reject_an_unknown_provider() {
        let (_dir, config_path, secrets_path) = seeded_ai_key_paths(AppConfigToml::default());

        assert!(
            read_ai_key_strict_paths_with(&config_path, &secrets_path, "mystery", |_| Ok(None))
                .is_err()
        );
        assert!(write_ai_key_strict_paths_with(
            &config_path,
            &secrets_path,
            "mystery",
            None,
            true,
            |_| Ok(None),
            |_, _| Ok(()),
        )
        .is_err());
    }
}
