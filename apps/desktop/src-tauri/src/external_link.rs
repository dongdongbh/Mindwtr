use serde::Deserialize;
use std::collections::{BTreeSet, HashMap};
#[cfg(target_os = "macos")]
use std::ffi::CString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const QUESTION_TEXTS: &str =
    include_str!("../../../../packages/core/src/external-link-question-texts.json");
const ALWAYS_OPEN_FILE_NAME: &str = "always-open-link-types.json";
const MAX_ASKED_LINK_LENGTH: usize = 2048;
const MAX_ASKED_LINK_TYPE_LENGTH: usize = 40;
#[cfg(any(test, not(target_os = "macos")))]
const LINK_LINE_LENGTH: usize = 72;
#[cfg(target_os = "linux")]
const LINK_AREA_MAX_HEIGHT: i32 = 300;

const KNOWN_LINK_STARTS: [&str; 11] = [
    "http://",
    "https://",
    "obsidian://",
    "upnote://",
    "joplin://",
    "message://",
    "x-devonthink-item://",
    "ms-windows-store://",
    "mailto:",
    "tel:",
    "mid:",
];

const OWN_LINK_TYPES: [&str; 4] = [
    "mindwtr",
    "mindwtr-native-dev",
    "mindwtr-native-bench",
    "mindwtr-upgradetest",
];

const NEVER_OPENED_LINK_TYPES: [&str; 51] = [
    "javascript",
    "vbscript",
    "jscript",
    "data",
    "blob",
    "filesystem",
    "about",
    "view-source",
    "jar",
    "file",
    "content",
    "intent",
    "android-app",
    "android.resource",
    "package",
    "prefs",
    "app-prefs",
    "x-apple.systempreferences",
    "itms-services",
    "search",
    "search-ms",
    "shell",
    "ldap",
    "ldaps",
    "microsoft-edge",
    "windowsdefender",
    "hcp",
    "its",
    "mk",
    "res",
    "help",
    "smb",
    "cifs",
    "afp",
    "nfs",
    "dav",
    "davs",
    "webdav",
    "webdavs",
    "sftp",
    "ssh",
    "telnet",
    "rlogin",
    "tn3270",
    "x-man-page",
    "applescript",
    "apt",
    "snap",
    "appstream",
    "jnlp",
    "jnlps",
];

#[derive(Debug, PartialEq)]
enum LinkDecision {
    Open,
    Own,
    Refuse,
    NoLink,
    Ask { link_type: String, href: String },
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum LinkAnswer {
    Open,
    Always,
    Cancel,
}

#[derive(Clone, Deserialize)]
struct QuestionTexts {
    title: String,
    open: String,
    always: String,
    cancel: String,
}

fn is_hidden_character(character: char) -> bool {
    character.is_control()
        || matches!(
            character as u32,
            0xAD | 0x600..=0x605
                | 0x61C
                | 0x6DD
                | 0x70F
                | 0x890..=0x891
                | 0x8E2
                | 0x180E
                | 0x200B..=0x200F
                | 0x2028..=0x202E
                | 0x2060..=0x2064
                | 0x2066..=0x206F
                | 0xFEFF
                | 0xFFF9..=0xFFFB
                | 0x110BD
                | 0x110CD
                | 0x13430..=0x1343F
                | 0x1BCA0..=0x1BCA3
                | 0x1D173..=0x1D17A
                | 0xE0001
                | 0xE0020..=0xE007F
        )
}

fn is_trimmed(character: char) -> bool {
    character == '\u{FEFF}' || (character.is_whitespace() && character != '\u{85}')
}

fn link_type(href: &str) -> Option<String> {
    let (name, _) = href.split_once(':')?;
    let mut characters = name.chars();
    let starts_with_letter = characters.next()?.is_ascii_alphabetic();
    let rest = characters.as_str();
    let allowed = rest
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "+.-".contains(character));
    (starts_with_letter && !rest.is_empty() && allowed).then(|| name.to_ascii_lowercase())
}

fn is_host_with_port(href: &str, link_type: &str) -> bool {
    let port_follows = href.as_bytes()[link_type.len() + 1..]
        .first()
        .is_some_and(u8::is_ascii_digit);
    let is_host = link_type == "localhost"
        || (link_type.contains('.')
            && !link_type.contains('+')
            && link_type.split('.').all(|part| !part.is_empty()));
    port_follows && is_host
}

fn encode_for_question(href: &str) -> Option<String> {
    let mut encoded = String::with_capacity(href.len());
    for character in href.chars() {
        if is_hidden_character(character) {
            return None;
        }
        if character.is_ascii_alphanumeric() || "-._~:/?#[]@!$&'()*+,;=%".contains(character) {
            encoded.push(character);
        } else {
            let mut bytes = [0; 4];
            for byte in character.encode_utf8(&mut bytes).bytes() {
                encoded.push_str(&format!("%{byte:02X}"));
            }
        }
        if encoded.len() > MAX_ASKED_LINK_LENGTH {
            return None;
        }
    }
    Some(encoded)
}

fn classify_external_link(raw: &str) -> LinkDecision {
    let href = raw.trim_matches(is_trimmed);
    let Some(link_type) = link_type(href) else {
        return LinkDecision::NoLink;
    };
    if is_host_with_port(href, &link_type) {
        return LinkDecision::NoLink;
    }
    let is_known = KNOWN_LINK_STARTS.iter().any(|start| {
        href.get(..start.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(start))
    });
    if is_known {
        return LinkDecision::Open;
    }
    if OWN_LINK_TYPES.contains(&link_type.as_str()) {
        return LinkDecision::Own;
    }
    if link_type.starts_with("ms-")
        || NEVER_OPENED_LINK_TYPES.contains(&link_type.as_str())
        || link_type.len() > MAX_ASKED_LINK_TYPE_LENGTH
    {
        return LinkDecision::Refuse;
    }
    match encode_for_question(href) {
        Some(href) => LinkDecision::Ask { link_type, href },
        None => LinkDecision::Refuse,
    }
}

fn question_texts(language: &str, link_type: &str) -> Result<QuestionTexts, String> {
    let mut texts: HashMap<String, QuestionTexts> =
        serde_json::from_str(QUESTION_TEXTS).map_err(|_| "failed".to_string())?;
    let mut chosen = texts
        .remove(language)
        .or_else(|| texts.remove("en"))
        .ok_or_else(|| "failed".to_string())?;
    chosen.always = chosen.always.replace("{{type}}", link_type);
    Ok(chosen)
}

#[cfg(any(test, not(target_os = "macos")))]
fn link_in_lines(href: &str) -> String {
    href.as_bytes()
        .chunks(LINK_LINE_LENGTH)
        .map(String::from_utf8_lossy)
        .collect::<Vec<_>>()
        .join("\n")
}

fn always_open_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(not(target_os = "linux"))]
    if !crate::storage::is_portable_mode() {
        use tauri::Manager;
        #[cfg(target_os = "windows")]
        let folder = app.path().app_local_data_dir();
        #[cfg(target_os = "macos")]
        let folder = app
            .path()
            .home_dir()
            .map(|home| home.join("Library/Preferences/tech.dongdongbh.mindwtr"));
        return folder
            .map(|folder| folder.join(ALWAYS_OPEN_FILE_NAME))
            .map_err(|_| "failed".to_string());
    }
    Ok(crate::storage::get_device_config_dir(app).join(ALWAYS_OPEN_FILE_NAME))
}

fn read_always_open(path: &Path) -> BTreeSet<String> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default()
}

fn add_always_open(path: &Path, link_type: &str) -> Result<(), String> {
    let mut types = read_always_open(path);
    types.insert(link_type.to_string());
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.kind().to_string())?;
    }
    let content = serde_json::to_string(&types).map_err(|error| error.to_string())?;
    crate::config::write_atomic_text(path, &content, true)
}

fn forget_always_open(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.kind().to_string()),
        _ => Ok(()),
    }
}

struct OpenQuestion;

static QUESTION_IS_OPEN: AtomicBool = AtomicBool::new(false);

impl OpenQuestion {
    fn start() -> Option<Self> {
        (!QUESTION_IS_OPEN.swap(true, Ordering::AcqRel)).then_some(Self)
    }
}

impl Drop for OpenQuestion {
    fn drop(&mut self) {
        QUESTION_IS_OPEN.store(false, Ordering::Release);
    }
}

#[cfg(target_os = "linux")]
async fn ask(window: &tauri::WebviewWindow, texts: QuestionTexts, href: String) -> LinkAnswer {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let shown = window.with_webview(move |webview| {
        use gtk::prelude::*;

        let parent = webview
            .inner()
            .toplevel()
            .and_then(|toplevel| toplevel.downcast::<gtk::Window>().ok());
        let dialog = gtk::MessageDialog::new(
            parent.as_ref(),
            gtk::DialogFlags::MODAL,
            gtk::MessageType::Question,
            gtk::ButtonsType::None,
            &texts.title,
        );
        let link = gtk::Label::new(Some(&link_in_lines(&href)));
        let fixed_width = gtk::pango::AttrList::new();
        fixed_width.insert(gtk::pango::AttrString::new_family("Monospace"));
        link.set_attributes(Some(&fixed_width));
        let link_area = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
        link_area.set_policy(gtk::PolicyType::Automatic, gtk::PolicyType::Automatic);
        link_area.set_overlay_scrolling(false);
        link_area.set_propagate_natural_width(true);
        link_area.set_propagate_natural_height(true);
        link_area.set_max_content_height(LINK_AREA_MAX_HEIGHT);
        link_area.add(&link);
        link_area.show_all();
        let Ok(message_area) = dialog.message_area().downcast::<gtk::Box>() else {
            unsafe { dialog.destroy() };
            return;
        };
        message_area.pack_start(&link_area, true, true, 0);
        let cancel = dialog.add_button(&texts.cancel, gtk::ResponseType::Cancel);
        dialog.add_button(&texts.always, gtk::ResponseType::Yes);
        dialog.add_button(&texts.open, gtk::ResponseType::Accept);
        dialog.set_default_response(gtk::ResponseType::Cancel);
        cancel.grab_focus();
        let sender = std::cell::Cell::new(Some(sender));
        dialog.connect_response(move |dialog, response| {
            unsafe { dialog.destroy() };
            if let Some(sender) = sender.take() {
                let _ = sender.send(match response {
                    gtk::ResponseType::Accept => LinkAnswer::Open,
                    gtk::ResponseType::Yes => LinkAnswer::Always,
                    _ => LinkAnswer::Cancel,
                });
            }
        });
        dialog.show();
    });
    if shown.is_err() {
        return LinkAnswer::Cancel;
    }
    receiver.await.unwrap_or(LinkAnswer::Cancel)
}

#[cfg(target_os = "macos")]
extern "C" {
    fn mindwtr_macos_ask_link(
        ns_window: *mut std::ffi::c_void,
        title: *const std::ffi::c_char,
        link: *const std::ffi::c_char,
        cancel: *const std::ffi::c_char,
        open: *const std::ffi::c_char,
        always: *const std::ffi::c_char,
        answered: extern "C" fn(*mut std::ffi::c_void, std::ffi::c_int),
        context: *mut std::ffi::c_void,
    );
}

#[cfg(target_os = "macos")]
type AnswerSender = tokio::sync::oneshot::Sender<LinkAnswer>;

#[cfg(target_os = "macos")]
extern "C" fn send_macos_answer(context: *mut std::ffi::c_void, answer: std::ffi::c_int) {
    let sender = unsafe { Box::from_raw(context.cast::<AnswerSender>()) };
    let _ = sender.send(match answer {
        1 => LinkAnswer::Open,
        2 => LinkAnswer::Always,
        _ => LinkAnswer::Cancel,
    });
}

#[cfg(target_os = "macos")]
async fn ask(window: &tauri::WebviewWindow, texts: QuestionTexts, href: String) -> LinkAnswer {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let parent = window.clone();
    let shown = window.run_on_main_thread(move || {
        let (Ok(ns_window), Ok(title), Ok(link), Ok(cancel), Ok(open), Ok(always)) = (
            parent.ns_window(),
            CString::new(texts.title),
            CString::new(href),
            CString::new(texts.cancel),
            CString::new(texts.open),
            CString::new(texts.always),
        ) else {
            return;
        };
        unsafe {
            mindwtr_macos_ask_link(
                ns_window,
                title.as_ptr(),
                link.as_ptr(),
                cancel.as_ptr(),
                open.as_ptr(),
                always.as_ptr(),
                send_macos_answer,
                Box::into_raw(Box::new(sender)).cast(),
            );
        }
    });
    if shown.is_err() {
        return LinkAnswer::Cancel;
    }
    receiver.await.unwrap_or(LinkAnswer::Cancel)
}

#[cfg(target_os = "windows")]
fn windows_answer(result: rfd::MessageDialogResult, texts: &QuestionTexts) -> LinkAnswer {
    match result {
        rfd::MessageDialogResult::Custom(text) if text == texts.open => LinkAnswer::Open,
        rfd::MessageDialogResult::Custom(text) if text == texts.always => LinkAnswer::Always,
        _ => LinkAnswer::Cancel,
    }
}

#[cfg(target_os = "windows")]
async fn ask(window: &tauri::WebviewWindow, texts: QuestionTexts, href: String) -> LinkAnswer {
    let answer = rfd::AsyncMessageDialog::new()
        .set_title("Mindwtr")
        .set_description(format!("{}\n\n{}", texts.title, link_in_lines(&href)))
        .set_buttons(rfd::MessageButtons::YesNoCancelCustom(
            texts.cancel.clone(),
            texts.open.clone(),
            texts.always.clone(),
        ))
        .set_parent(window)
        .show();
    windows_answer(answer.await, &texts)
}

#[cfg(target_os = "linux")]
fn no_app_opens(link_type: &str) -> bool {
    !crate::install::is_flatpak()
        && !crate::install::is_snap()
        && gtk::gio::AppInfo::default_for_uri_scheme(link_type).is_none()
}

#[cfg(not(target_os = "linux"))]
fn no_app_opens(_link_type: &str) -> bool {
    false
}

#[cfg(target_os = "macos")]
async fn hand_over(href: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || open::that(href).is_ok())
        .await
        .unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
async fn hand_over(href: String) -> bool {
    open::that_detached(href).is_ok()
}

#[tauri::command]
pub(crate) async fn open_external_link_after_question(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    link: String,
    language: String,
) -> Result<&'static str, String> {
    let LinkDecision::Ask { link_type, href } = classify_external_link(&link) else {
        return Err("refused".to_string());
    };
    let path = always_open_path(&app)?;
    let mut outcome = "opened-always";
    if !read_always_open(&path).contains(&link_type) {
        let Some(_question) = OpenQuestion::start() else {
            return Ok("busy");
        };
        let texts = question_texts(&language, &link_type)?;
        let _app_lock_waits = crate::app_lock::DialogOpen::begin(&app);
        match ask(&window, texts, href.clone()).await {
            LinkAnswer::Cancel => return Ok("cancelled"),
            LinkAnswer::Open => {}
            LinkAnswer::Always => {
                if add_always_open(&path, &link_type).is_err() {
                    log::warn!("Always open link type was not saved");
                }
            }
        }
        outcome = "opened";
    }
    if no_app_opens(&link_type) || !hand_over(href).await {
        return Err("failed".to_string());
    }
    Ok(outcome)
}

#[tauri::command]
pub(crate) fn list_always_open_link_types(
    app: tauri::AppHandle,
) -> Result<BTreeSet<String>, String> {
    Ok(read_always_open(&always_open_path(&app)?))
}

#[tauri::command]
pub(crate) fn reset_always_open_link_types(app: tauri::AppHandle) -> Result<(), String> {
    forget_always_open(&always_open_path(&app)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct FixtureRow {
        link: String,
        desktop: String,
        href: Option<String>,
    }

    #[test]
    fn decides_every_link_of_the_shared_table_as_the_page_does() {
        let rows: Vec<FixtureRow> = serde_json::from_str(include_str!(
            "../../../../packages/core/src/external-link-policy.fixture.json"
        ))
        .expect("shared link table");
        assert!(rows.len() > 100);
        for row in rows {
            let (action, href) = match classify_external_link(&row.link) {
                LinkDecision::Open => ("open", None),
                LinkDecision::Own => ("own", None),
                LinkDecision::Refuse => ("refuse", None),
                LinkDecision::NoLink => ("none", None),
                LinkDecision::Ask { href, .. } => ("ask", Some(href)),
            };
            assert_eq!(action, row.desktop, "{:?}", row.link);
            if let (Some(shown), Some(expected)) = (href, row.href) {
                assert_eq!(shown, expected, "{:?}", row.link);
            }
        }
    }

    #[test]
    fn has_different_button_texts_in_every_language() {
        let texts: HashMap<String, QuestionTexts> =
            serde_json::from_str(QUESTION_TEXTS).expect("question texts");
        for language in texts.keys() {
            let shown = question_texts(language, "things").expect("texts");
            assert!(shown.always.contains("things"), "{language}");
            let buttons = BTreeSet::from([shown.open, shown.always, shown.cancel]);
            assert_eq!(buttons.len(), 3, "{language}");
        }
        assert_eq!(
            question_texts("xx", "things").expect("fallback").open,
            "Open"
        );
    }

    #[test]
    fn keeps_the_whole_link_when_it_is_split_into_lines() {
        let href = format!("things:///{}", "a%20".repeat(500));
        let lines = link_in_lines(&href);
        assert!(lines.lines().all(|line| line.len() <= LINK_LINE_LENGTH));
        assert_eq!(lines.replace('\n', ""), href);
    }

    #[test]
    fn keeps_always_open_types_and_ignores_a_damaged_file() {
        let folder = tempfile::tempdir().expect("folder");
        let path = folder.path().join("new").join(ALWAYS_OPEN_FILE_NAME);
        assert!(read_always_open(&path).is_empty());
        add_always_open(&path, "things").expect("first type");
        add_always_open(&path, "zotero").expect("second type");
        assert_eq!(
            read_always_open(&path),
            BTreeSet::from(["things".to_string(), "zotero".to_string()])
        );
        std::fs::write(&path, "{broken").expect("damage");
        assert!(read_always_open(&path).is_empty());
        forget_always_open(&path).expect("reset");
        forget_always_open(&path).expect("reset without a file");
        assert!(!path.exists());
    }

    #[test]
    fn shows_one_question_at_a_time() {
        let first = OpenQuestion::start();
        assert!(first.is_some());
        assert!(OpenQuestion::start().is_none());
        drop(first);
        assert!(OpenQuestion::start().is_some());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn opens_nothing_unless_a_windows_open_button_was_pressed() {
        let texts = question_texts("en", "things").expect("texts");
        let answer = |result| windows_answer(result, &texts);
        let button = |text: &String| rfd::MessageDialogResult::Custom(text.clone());
        assert!(matches!(answer(button(&texts.open)), LinkAnswer::Open));
        assert!(matches!(answer(button(&texts.always)), LinkAnswer::Always));
        for result in [
            button(&texts.cancel),
            rfd::MessageDialogResult::Cancel,
            rfd::MessageDialogResult::Yes,
            rfd::MessageDialogResult::No,
            rfd::MessageDialogResult::Ok,
        ] {
            assert!(matches!(answer(result), LinkAnswer::Cancel));
        }
    }
}
