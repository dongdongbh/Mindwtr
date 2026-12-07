use crate::*;

fn write_log_line(app: &tauri::AppHandle, line: &str) -> Result<String, String> {
    write_log_line_to_dir(&crate::storage::get_device_data_dir(app).join("logs"), line)
}

fn write_log_line_to_dir(log_dir: &Path, line: &str) -> Result<String, String> {
    if let Err(err) = std::fs::create_dir_all(log_dir) {
        return Err(err.to_string());
    }
    let log_path = log_dir.join("mindwtr.log");
    let rotated_path = log_dir.join("mindwtr.log.1");
    let max_bytes: u64 = 5 * 1024 * 1024;

    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() >= max_bytes {
            let _ = std::fs::remove_file(&rotated_path);
            let _ = std::fs::rename(&log_path, &rotated_path);
        }
    }

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| e.to_string())?;
    if let Err(err) = file.write_all(line.as_bytes()) {
        return Err(err.to_string());
    }
    if let Err(err) = file.flush() {
        return Err(err.to_string());
    }

    Ok(log_path.to_string_lossy().to_string())
}

const NATIVE_LOG_TARGET: &str = "mindwtr::native_log";
const RELEASE_CHECK_MARKER: &str = "releaseCheck=";
const RELEASE_CHECK_LINES_PER_SLUG: u32 = 20;

fn native_log_level_name(level: log::Level) -> &'static str {
    match level {
        log::Level::Error => "error",
        log::Level::Warn => "warn",
        _ => "info",
    }
}

fn native_log_line(level: log::Level, message: &str) -> String {
    let timestamp = OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| OffsetDateTime::now_utc().unix_timestamp().to_string());
    format!(
        "{}\n",
        serde_json::json!({
            "ts": timestamp,
            "level": native_log_level_name(level),
            "scope": "app",
            "message": message,
            "context": { "source": "native" },
        })
    )
}

pub(crate) fn append_native_log_line(app: &tauri::AppHandle, message: &str) {
    log::info!(target: NATIVE_LOG_TARGET, "{message}");
    let line = native_log_line(log::Level::Info, message);
    if let Err(error) = write_log_line(app, &line) {
        log::warn!("Failed to append native app log: {error}");
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn append_native_log_line_to_dir(log_dir: &Path, message: &str) {
    let _ = write_log_line_to_dir(log_dir, &native_log_line(log::Level::Info, message));
}

struct ReleaseCheckForwarder {
    log_dir: PathBuf,
    inner: Option<Box<dyn log::Log>>,
    lines_per_slug: std::sync::Mutex<std::collections::HashMap<String, u32>>,
}

impl ReleaseCheckForwarder {
    fn new(log_dir: PathBuf, inner: Option<Box<dyn log::Log>>) -> Self {
        Self {
            log_dir,
            inner,
            lines_per_slug: Default::default(),
        }
    }

    fn take_slug_allowance(&self, slug: &str) -> bool {
        let mut lines_per_slug = self
            .lines_per_slug
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let written = lines_per_slug.entry(slug.to_string()).or_insert(0);
        if *written >= RELEASE_CHECK_LINES_PER_SLUG {
            return false;
        }
        *written += 1;
        true
    }
}

impl log::Log for ReleaseCheckForwarder {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
            || self
                .inner
                .as_ref()
                .is_some_and(|inner| inner.enabled(metadata))
    }

    fn log(&self, record: &log::Record) {
        if let Some(inner) = &self.inner {
            inner.log(record);
        }
        if record.level() > log::Level::Info || record.target() == NATIVE_LOG_TARGET {
            return;
        }
        let message = record.args().to_string();
        let Some((_, after_marker)) = message.split_once(RELEASE_CHECK_MARKER) else {
            return;
        };
        let slug = after_marker.split(' ').next().unwrap_or_default();
        if self.take_slug_allowance(slug) {
            let _ =
                write_log_line_to_dir(&self.log_dir, &native_log_line(record.level(), &message));
        }
    }

    fn flush(&self) {
        if let Some(inner) = &self.inner {
            inner.flush();
        }
    }
}

pub(crate) fn install_release_check_forwarder(
    app: &tauri::AppHandle,
    inner: Option<Box<dyn log::Log>>,
) {
    let forwarder =
        ReleaseCheckForwarder::new(crate::storage::get_device_data_dir(app).join("logs"), inner);
    let _ = tauri_plugin_log::attach_logger(log::LevelFilter::Info, Box::new(forwarder));
}

#[tauri::command(async)]
pub(crate) fn append_log_line(app: tauri::AppHandle, line: String) -> Result<String, String> {
    write_log_line(&app, &line)
}

#[tauri::command(async)]
pub(crate) fn get_log_file_path(app: tauri::AppHandle) -> String {
    let log_path = crate::storage::get_device_data_dir(&app)
        .join("logs")
        .join("mindwtr.log");
    crate::install::windows_store_display_path(&log_path)
        .unwrap_or(log_path)
        .to_string_lossy()
        .to_string()
}

#[tauri::command(async)]
pub(crate) fn clear_log_file(app: tauri::AppHandle) -> Result<String, String> {
    clear_log_files(&crate::storage::get_device_data_dir(&app).join("logs"))
}

fn clear_log_files(log_dir: &Path) -> Result<String, String> {
    let log_path = log_dir.join("mindwtr.log");
    for path in [&log_path, &log_dir.join("mindwtr.log.1")] {
        if path.exists() {
            if let Err(err) = std::fs::remove_file(path) {
                return Err(err.to_string());
            }
        }
    }
    Ok(log_path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::{clear_log_files, native_log_line, ReleaseCheckForwarder};
    use log::Log;

    #[test]
    fn clearing_the_log_removes_the_rotated_history_too() {
        let temp = tempfile::tempdir().expect("should create temp log dir");
        let log_path = temp.path().join("mindwtr.log");
        let rotated_path = temp.path().join("mindwtr.log.1");
        std::fs::write(&log_path, "live\n").expect("should write live log");
        std::fs::write(&rotated_path, "rotated\n").expect("should write rotated log");

        let cleared = clear_log_files(temp.path()).expect("should clear the log");

        assert_eq!(cleared, log_path.to_string_lossy());
        assert!(!log_path.exists());
        assert!(!rotated_path.exists());
    }

    #[test]
    fn clearing_an_already_empty_log_directory_succeeds() {
        let temp = tempfile::tempdir().expect("should create temp log dir");
        clear_log_files(temp.path()).expect("should clear nothing without erroring");
    }

    #[test]
    fn native_log_line_is_valid_jsonl() {
        let line = native_log_line(log::Level::Info, "Close trace: quoted \"message\"");

        assert!(line.ends_with('\n'));
        let entry: serde_json::Value =
            serde_json::from_str(line.trim_end()).expect("native log line should be JSON");
        assert_eq!(entry["level"], "info");
        assert_eq!(entry["scope"], "app");
        assert_eq!(entry["message"], "Close trace: quoted \"message\"");
        assert_eq!(entry["context"]["source"], "native");
        assert!(entry["ts"].as_str().is_some_and(|value| !value.is_empty()));
    }

    fn forward(forwarder: &ReleaseCheckForwarder, level: log::Level, target: &str, message: &str) {
        forwarder.log(
            &log::Record::builder()
                .level(level)
                .target(target)
                .args(format_args!("{message}"))
                .build(),
        );
    }

    fn logged_entries(log_dir: &std::path::Path) -> Vec<serde_json::Value> {
        std::fs::read_to_string(log_dir.join("mindwtr.log"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).expect("forwarded line should be JSON"))
            .collect()
    }

    #[test]
    fn release_check_records_reach_the_shared_log_without_an_inner_logger() {
        let temp = tempfile::tempdir().expect("should create temp log dir");
        let forwarder = ReleaseCheckForwarder::new(temp.path().join("logs"), None);

        forward(
            &forwarder,
            log::Level::Info,
            "app_lib::storage_layout",
            "Layout migrated extra.releaseCheck=v1.0.0/layout outcome=moved",
        );
        forward(
            &forwarder,
            log::Level::Warn,
            "app_lib::ui",
            "Shortcut kept extra.releaseCheck=v1.0.0/shortcut kept=default",
        );
        forward(
            &forwarder,
            log::Level::Info,
            "app_lib::sync",
            "Sync finished without a marker",
        );
        forward(
            &forwarder,
            log::Level::Debug,
            "app_lib::sync",
            "Debug detail releaseCheck=v1.0.0/debug",
        );
        forward(
            &forwarder,
            log::Level::Info,
            super::NATIVE_LOG_TARGET,
            "Already written extra.releaseCheck=v1.0.0/native",
        );

        let entries = logged_entries(&temp.path().join("logs"));
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["level"], "info");
        assert_eq!(entries[0]["scope"], "app");
        assert_eq!(entries[0]["context"]["source"], "native");
        assert_eq!(
            entries[0]["message"],
            "Layout migrated extra.releaseCheck=v1.0.0/layout outcome=moved"
        );
        assert_eq!(entries[1]["level"], "warn");
        assert_eq!(
            entries[1]["message"],
            "Shortcut kept extra.releaseCheck=v1.0.0/shortcut kept=default"
        );
    }

    #[test]
    fn each_release_check_slug_writes_at_most_twenty_lines_per_run() {
        let temp = tempfile::tempdir().expect("should create temp log dir");
        let forwarder = ReleaseCheckForwarder::new(temp.path().join("logs"), None);

        for request in 1..=21 {
            forward(
                &forwarder,
                log::Level::Info,
                "app_lib::local_api",
                &format!("Polled extra.releaseCheck=v1.0.0/polling request={request}"),
            );
        }
        forward(
            &forwarder,
            log::Level::Info,
            "app_lib::mcp_server",
            "MCP ready extra.releaseCheck=v1.0.0/mcp",
        );

        let messages: Vec<String> = logged_entries(&temp.path().join("logs"))
            .iter()
            .map(|entry| entry["message"].as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(messages.len(), 21);
        assert_eq!(
            messages[19],
            "Polled extra.releaseCheck=v1.0.0/polling request=20"
        );
        assert_eq!(messages[20], "MCP ready extra.releaseCheck=v1.0.0/mcp");
    }

    #[test]
    fn native_log_line_maps_error_records_to_the_error_level() {
        let entry: serde_json::Value =
            serde_json::from_str(native_log_line(log::Level::Error, "failed").trim_end())
                .expect("native log line should be JSON");
        assert_eq!(entry["level"], "error");
    }
}
