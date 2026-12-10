pub(crate) const WIDGETS_BOARD_PROVIDER_FLAG: &str = "--widgets-board-provider";
#[cfg(any(target_os = "windows", test))]
pub(crate) const WIDGETS_BOARD_PROVIDER_CLSID: &str = "9B2FB7C3-A790-4194-94BE-B90AC7D03C39";
#[cfg(target_os = "windows")]
const WINDOWS_WIDGET_PAYLOAD_FILE_NAME: &str = "windows-widget-payload.json";

#[cfg(target_os = "windows")]
fn windows_widget_payload_path() -> std::path::PathBuf {
    crate::storage::device_dirs_for_startup()
        .1
        .join(WINDOWS_WIDGET_PAYLOAD_FILE_NAME)
}

pub(crate) fn launch_requests_widgets_board_provider<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| arg.as_ref() == WIDGETS_BOARD_PROVIDER_FLAG)
}

#[cfg(target_os = "windows")]
static UNREADABLE_APP_LOCK_CONFIG_RECORDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "windows")]
fn append_provider_log_line(message: &str) {
    crate::logging::append_native_log_line_to_dir(
        &crate::storage::device_dirs_for_startup().1.join("logs"),
        message,
    )
}

#[cfg(target_os = "windows")]
pub(crate) fn serve_widgets_board_provider() {
    let host = crate::windows_widget_provider::WidgetsBoardProviderHost {
        payload_path: windows_widget_payload_path(),
        is_app_lock_enabled: || {
            crate::app_lock::device_app_lock_enabled(
                &crate::get_device_config_path_for_startup(),
                |message| {
                    if !UNREADABLE_APP_LOCK_CONFIG_RECORDED
                        .swap(true, std::sync::atomic::Ordering::Relaxed)
                    {
                        append_provider_log_line(message);
                    }
                },
            )
        },
        record_release_check: append_provider_log_line,
    };
    let _ = crate::windows_widget_provider::serve_widgets_board_provider(host);
}

#[cfg(target_os = "windows")]
fn publish_windows_widget_payload(
    app: &tauri::AppHandle,
    payload_json: &str,
) -> Result<bool, String> {
    if !crate::install::is_windows_store_install() {
        return Ok(false);
    }
    crate::config::write_atomic_text(&windows_widget_payload_path(), payload_json, false)?;
    match crate::windows_widget_provider::update_pinned_widgets(payload_json) {
        Ok(0) => {}
        Ok(widgets) => {
            if !APP_DELIVERY_RECORDED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                let diagnostic = format!(
                    "Windows Widgets Board card delivered \
                     extra.releaseCheck=v1.4.0/windows-widgets-board source=app widgets={widgets}"
                );
                crate::append_native_log_line(app, &diagnostic);
            }
        }
        Err(error) => {
            if !UPDATE_FAILURE_RECORDED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                log::warn!("Windows Widgets Board update failed: {error}");
            }
        }
    }
    Ok(true)
}

pub(crate) fn redact_windows_widget_for_app_lock(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        let payload = crate::windows_widget_card::locked_desktop_widget_payload_json();
        let _ = publish_windows_widget_payload(app, &payload);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
}

#[cfg(target_os = "windows")]
static APP_DELIVERY_RECORDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "windows")]
static UPDATE_FAILURE_RECORDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[tauri::command(async)]
pub(crate) fn write_windows_widget_payload(
    app: tauri::AppHandle,
    payload_json: String,
) -> Result<bool, String> {
    let effective = crate::windows_widget_card::effective_widget_payload_json(
        &payload_json,
        crate::app_lock::is_enabled() || crate::app_lock::is_locked(),
    );
    #[cfg(target_os = "windows")]
    {
        publish_windows_widget_payload(&app, &effective)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, effective);
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_launch_matches_only_the_exact_flag() {
        assert!(launch_requests_widgets_board_provider([
            "mindwtr.exe",
            "--widgets-board-provider",
            "-Embedding",
        ]));
        assert!(!launch_requests_widgets_board_provider(["mindwtr.exe"]));
        assert!(!launch_requests_widgets_board_provider([
            "mindwtr.exe",
            "--widgets-board-provider=1",
        ]));
        assert!(!launch_requests_widgets_board_provider([
            "mindwtr.exe",
            "mindwtr://open?task=--widgets-board-provider",
        ]));
    }

    #[test]
    fn msix_manifest_registers_the_provider_that_this_binary_serves() {
        let script = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../scripts/ci/build-msstore-package.ps1"),
        )
        .expect("read the MSIX build script");
        assert!(script.contains(&format!("Arguments=\"{WIDGETS_BOARD_PROVIDER_FLAG}\"")));
        assert_eq!(
            script.matches(WIDGETS_BOARD_PROVIDER_CLSID).count(),
            2,
            "ComServer Class Id and CreateInstance ClassId"
        );
    }
}
