#[cfg(any(target_os = "windows", test))]
use crate::QUICK_CAPTURE_URL;
#[cfg(any(target_os = "windows", test))]
use serde::Deserialize;
use serde_json::json;

#[cfg(any(target_os = "windows", test))]
pub(crate) const WIDGETS_BOARD_CARD_TEMPLATE: &str = include_str!("windows_widget_card.json");
#[cfg(any(target_os = "windows", test))]
const OPEN_TASK_VERB: &str = "openTask";
#[cfg(any(target_os = "windows", test))]
const QUICK_CAPTURE_VERB: &str = "quickCapture";

#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WidgetsBoardSize {
    Small,
    Medium,
    Large,
}

#[cfg(any(target_os = "windows", test))]
impl WidgetsBoardSize {
    #[cfg(target_os = "windows")]
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }

    fn task_cap(self) -> usize {
        match self {
            Self::Small => 2,
            Self::Medium => 3,
            Self::Large => 9,
        }
    }
}

#[cfg(any(target_os = "windows", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopWidgetPayload {
    header_title: String,
    subtitle: String,
    items: Vec<DesktopWidgetTaskItem>,
    empty_message: String,
    capture_label: String,
}

#[cfg(any(target_os = "windows", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopWidgetTaskItem {
    id: String,
    title: String,
}

#[cfg(any(target_os = "windows", test))]
impl DesktopWidgetPayload {
    fn before_first_save() -> Self {
        Self {
            header_title: "Mindwtr".to_string(),
            subtitle: String::new(),
            items: Vec::new(),
            empty_message: "Open Mindwtr to show your focus list.".to_string(),
            capture_label: "Quick capture".to_string(),
        }
    }
}

pub(crate) fn locked_desktop_widget_payload_json() -> String {
    json!({
        "headerTitle": "Mindwtr",
        "subtitle": "",
        "focusedCount": 0,
        "items": [],
        "emptyMessage": "Unlock Mindwtr to view your focus list.",
        "captureLabel": "Quick capture",
        "themeMode": "system",
        "palette": {
            "background": "#F8FAFC",
            "card": "#FFFFFF",
            "border": "#CBD5E1",
            "text": "#0F172A",
            "mutedText": "#475569",
            "accent": "#2563EB",
            "onAccent": "#FFFFFF"
        }
    })
    .to_string()
}

pub(crate) fn effective_widget_payload_json(payload_json: &str, app_lock_active: bool) -> String {
    if app_lock_active {
        locked_desktop_widget_payload_json()
    } else {
        payload_json.to_string()
    }
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn widgets_board_card_data(
    payload_json: Option<&str>,
    size: WidgetsBoardSize,
) -> String {
    widgets_board_card_data_for_lock_state(payload_json, size, false)
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn widgets_board_card_data_for_lock_state(
    payload_json: Option<&str>,
    size: WidgetsBoardSize,
    app_lock_active: bool,
) -> String {
    let locked_payload = app_lock_active.then(locked_desktop_widget_payload_json);
    let effective_json = if app_lock_active {
        locked_payload.as_deref()
    } else {
        payload_json
    };
    let payload = effective_json
        .and_then(|json| serde_json::from_str::<DesktopWidgetPayload>(json).ok())
        .unwrap_or_else(DesktopWidgetPayload::before_first_save);
    let items: Vec<_> = payload
        .items
        .iter()
        .take(size.task_cap())
        .map(|item| json!({ "title": item.title, "taskId": item.id }))
        .collect();
    json!({
        "headerTitle": payload.header_title,
        "subtitle": payload.subtitle,
        "showEmptyMessage": items.is_empty(),
        "emptyMessage": payload.empty_message,
        "items": items,
        "captureLabel": payload.capture_label,
    })
    .to_string()
}

#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WidgetsBoardAction {
    OpenTask,
    QuickCapture,
}

#[cfg(any(target_os = "windows", test))]
impl WidgetsBoardAction {
    #[cfg(target_os = "windows")]
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::OpenTask => "task",
            Self::QuickCapture => "capture",
        }
    }
}

#[cfg(any(target_os = "windows", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenTaskActionData {
    task_id: String,
}

#[cfg(any(target_os = "windows", test))]
fn encode_link_component(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => (byte as char).to_string(),
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn widgets_board_action_link(
    verb: &str,
    data_json: &str,
) -> Option<(WidgetsBoardAction, String)> {
    match verb {
        QUICK_CAPTURE_VERB => Some((
            WidgetsBoardAction::QuickCapture,
            QUICK_CAPTURE_URL.to_string(),
        )),
        OPEN_TASK_VERB => {
            let data = serde_json::from_str::<OpenTaskActionData>(data_json).ok()?;
            if data.task_id.is_empty() {
                return None;
            }
            Some((
                WidgetsBoardAction::OpenTask,
                format!(
                    "mindwtr://open?task={}",
                    encode_link_component(&data.task_id)
                ),
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn payload_with_tasks(count: usize) -> String {
        let items: Vec<_> = (0..count)
            .map(|index| {
                json!({
                    "id": format!("task-{index}"),
                    "title": format!("Task {index}"),
                    "statusLabel": "Next",
                })
            })
            .collect();
        json!({
            "headerTitle": "Today's Focus",
            "subtitle": "Inbox: 4",
            "focusedCount": 1,
            "items": items,
            "emptyMessage": "All clear",
            "captureLabel": "Quick capture",
            "themeMode": "system",
            "palette": {},
        })
        .to_string()
    }

    fn card_data(payload_json: Option<&str>, size: WidgetsBoardSize) -> Value {
        serde_json::from_str(&widgets_board_card_data(payload_json, size)).unwrap()
    }

    #[test]
    fn caps_tasks_per_size_like_the_macos_widget() {
        let payload = payload_with_tasks(12);
        for (size, cap) in [
            (WidgetsBoardSize::Small, 2),
            (WidgetsBoardSize::Medium, 3),
            (WidgetsBoardSize::Large, 9),
        ] {
            let data = card_data(Some(&payload), size);
            assert_eq!(data["items"].as_array().unwrap().len(), cap, "{size:?}");
            assert_eq!(data["showEmptyMessage"], false);
        }
    }

    #[test]
    fn passes_titles_task_links_and_labels_through() {
        let data = card_data(Some(&payload_with_tasks(1)), WidgetsBoardSize::Medium);
        assert_eq!(data["headerTitle"], "Today's Focus");
        assert_eq!(data["subtitle"], "Inbox: 4");
        assert_eq!(data["captureLabel"], "Quick capture");
        assert_eq!(
            data["items"][0],
            json!({ "title": "Task 0", "taskId": "task-0" })
        );
    }

    #[test]
    fn shows_the_empty_message_without_tasks() {
        let data = card_data(Some(&payload_with_tasks(0)), WidgetsBoardSize::Large);
        assert_eq!(data["showEmptyMessage"], true);
        assert_eq!(data["emptyMessage"], "All clear");
    }

    #[test]
    fn missing_or_unreadable_payload_asks_to_open_the_app() {
        for payload in [None, Some("{"), Some("{}")] {
            let data = card_data(payload, WidgetsBoardSize::Small);
            assert_eq!(data["showEmptyMessage"], true);
            assert_eq!(data["items"], json!([]));
            assert_eq!(data["captureLabel"], "Quick capture");
        }
    }

    #[test]
    fn template_binds_every_card_data_field() {
        let template: Value = serde_json::from_str(WIDGETS_BOARD_CARD_TEMPLATE).unwrap();
        assert_eq!(template["type"], "AdaptiveCard");
        assert_eq!(template["version"], "1.5");
        let data = card_data(Some(&payload_with_tasks(1)), WidgetsBoardSize::Medium);
        for field in data.as_object().unwrap().keys() {
            assert!(
                WIDGETS_BOARD_CARD_TEMPLATE.contains(&format!("${{{field}}}")),
                "template does not bind {field}"
            );
        }
        for field in data["items"][0].as_object().unwrap().keys() {
            assert!(
                WIDGETS_BOARD_CARD_TEMPLATE.contains(&format!("${{{field}}}")),
                "template does not bind item {field}"
            );
        }
        assert!(!WIDGETS_BOARD_CARD_TEMPLATE.contains("Action.OpenUrl"));
        for verb in [OPEN_TASK_VERB, QUICK_CAPTURE_VERB] {
            assert!(WIDGETS_BOARD_CARD_TEMPLATE.contains(&format!("\"verb\": \"{verb}\"")));
        }
    }

    #[test]
    fn task_tap_opens_the_task_link() {
        assert_eq!(
            widgets_board_action_link(OPEN_TASK_VERB, r#"{"taskId":"task-1"}"#),
            Some((
                WidgetsBoardAction::OpenTask,
                "mindwtr://open?task=task-1".to_string()
            ))
        );
    }

    #[test]
    fn task_link_encodes_the_id_like_the_app_link_builder() {
        let (_, link) =
            widgets_board_action_link(OPEN_TASK_VERB, r#"{"taskId":"a b&c/d?é"}"#).unwrap();
        assert_eq!(link, "mindwtr://open?task=a%20b%26c%2Fd%3F%C3%A9");
    }

    #[test]
    fn quick_capture_opens_the_capture_link() {
        assert_eq!(
            widgets_board_action_link(QUICK_CAPTURE_VERB, ""),
            Some((
                WidgetsBoardAction::QuickCapture,
                QUICK_CAPTURE_URL.to_string()
            ))
        );
    }

    #[test]
    fn unknown_or_incomplete_actions_open_nothing() {
        assert_eq!(
            widgets_board_action_link("deleteTask", r#"{"taskId":"a"}"#),
            None
        );
        for data in ["", "{", "{}", r#"{"taskId":""}"#, r#"{"taskId":7}"#] {
            assert_eq!(
                widgets_board_action_link(OPEN_TASK_VERB, data),
                None,
                "{data}"
            );
        }
    }

    #[test]
    fn app_lock_redacts_desktop_widget_payload_and_board_card_data() {
        let secret = json!({
            "headerTitle": "Today",
            "subtitle": "Inbox: 2",
            "focusedCount": 1,
            "items": [{"id": "task-1", "title": "Confidential brief", "statusLabel": "Next"}],
            "emptyMessage": "All clear",
            "captureLabel": "Quick capture"
        })
        .to_string();
        let redacted_json = effective_widget_payload_json(&secret, true);
        let redacted: serde_json::Value = serde_json::from_str(&redacted_json).unwrap();
        assert_eq!(redacted["items"], json!([]));
        assert_eq!(redacted["focusedCount"], json!(0));
        assert_eq!(redacted["subtitle"], json!(""));
        assert!(!redacted_json.contains("Confidential brief"));
        assert_eq!(effective_widget_payload_json(&secret, false), secret);

        let card_json =
            widgets_board_card_data_for_lock_state(Some(&secret), WidgetsBoardSize::Large, true);
        let card: serde_json::Value = serde_json::from_str(&card_json).unwrap();
        assert_eq!(card["items"], json!([]));
        assert_eq!(card["showEmptyMessage"], json!(true));
        assert!(!card_json.contains("Confidential brief"));
    }
}
