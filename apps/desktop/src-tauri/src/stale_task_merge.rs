use serde_json::{Map, Value};
use std::collections::BTreeSet;

use crate::merged_row::{revision_writer, settle_merged_row};

const REVISION_FIELDS: [&str; 4] = ["id", "rev", "revBy", "updatedAt"];
const MAX_CORE_REVISION: i64 = 2_147_483_647;
const STATUS_FIELDS: [&str; 3] = ["status", "waitingSince", "completedAt"];
const ATTACHMENT_CONTENT_FIELDS: [&str; 11] = [
    "uri",
    "cloudKey",
    "fileHash",
    "contentRev",
    "contentMtimeMs",
    "contentSize",
    "size",
    "mimeType",
    "pendingContentUpload",
    "staleContentHash",
    "localStatus",
];

struct StaleTaskMerge {
    task: Value,
    merged_fields: usize,
    same_field_conflicts: usize,
}

fn moved_since(baseline: &Value, task: &Value) -> bool {
    revision(task) != revision(baseline)
        || task.get("updatedAt").and_then(Value::as_str)
            != baseline.get("updatedAt").and_then(Value::as_str)
}

fn is_live(task: &Value) -> bool {
    is_absent(task.get("deletedAt")) && is_absent(task.get("purgedAt"))
}

pub(crate) fn is_edit_of_an_outdated_row(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
) -> bool {
    moved_since(baseline, current) && revision(incoming) > revision(baseline)
}

pub(crate) fn is_sync_edit_racing_an_outside_edit(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
) -> bool {
    let status_changed = |task: &Value| {
        STATUS_FIELDS
            .iter()
            .any(|field| !values_equal(task.get(*field), baseline.get(*field)))
    };
    moved_since(baseline, current)
        && moved_since(baseline, incoming)
        && [baseline, current, incoming].into_iter().all(is_live)
        && !(status_changed(current) && status_changed(incoming))
}

#[derive(Default)]
pub(crate) struct SyncFieldMergeTally {
    tasks: usize,
    merged_fields: usize,
    same_field_conflicts: usize,
    sync_wins: usize,
}

impl SyncFieldMergeTally {
    pub(crate) fn log(&self) {
        if self.tasks == 0 {
            return;
        }
        log::info!(
            "Sync save merged tasks changed outside the sync extra.releaseCheck=v1.4.1/sync-task-field-merge mergedTasks={} mergedFields={} sameFieldConflicts={} syncWins={} storedWins={}",
            self.tasks,
            self.merged_fields,
            self.same_field_conflicts,
            self.sync_wins,
            self.tasks - self.sync_wins
        );
    }
}

pub(crate) fn merge_sync_edit_with_outside_edit(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
    incoming_wins: bool,
    merge_now: i128,
    tally: &mut SyncFieldMergeTally,
) -> Value {
    let (winner, other) = if incoming_wins {
        (incoming, current)
    } else {
        (current, incoming)
    };
    let merge = merge_task_onto_newer_row(baseline, other, winner);
    if values_equal(
        Some(&without_revision_stamp(&merge.task)),
        Some(&without_revision_stamp(winner)),
    ) {
        return settle_merged_row(winner, other, false, merge_now);
    }
    tally.tasks += 1;
    tally.merged_fields += merge.merged_fields;
    tally.same_field_conflicts += merge.same_field_conflicts;
    tally.sync_wins += usize::from(incoming_wins);
    merge.task
}

fn without_revision_stamp(task: &Value) -> Value {
    let mut task = task.as_object().cloned().unwrap_or_default();
    for field in ["rev", "revBy", "updatedAt"] {
        task.remove(field);
    }
    Value::Object(task)
}

pub(crate) fn merge_outdated_task_edit(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
) -> Value {
    let merge = merge_task_onto_newer_row(baseline, current, incoming);
    log::info!(
        "Task save merged onto a newer stored row extra.releaseCheck=v1.4.0/editor-stale-save-merge mergedFields={} sameFieldConflicts={}",
        merge.merged_fields,
        merge.same_field_conflicts
    );
    merge.task
}

fn merge_task_onto_newer_row(
    baseline: &Value,
    current: &Value,
    incoming: &Value,
) -> StaleTaskMerge {
    let empty = Map::new();
    let base = baseline.as_object().unwrap_or(&empty);
    let latest = current.as_object().unwrap_or(&empty);
    let draft = incoming.as_object().unwrap_or(&empty);
    let mut merged = latest.clone();
    let mut merged_fields = 0;
    let mut same_field_conflicts = 0;
    let fields: BTreeSet<&String> = base
        .keys()
        .chain(latest.keys())
        .chain(draft.keys())
        .filter(|field| !REVISION_FIELDS.contains(&field.as_str()))
        .collect();
    let carries_relative_start_offset = !is_absent(draft.get("relativeStartOffset"))
        && ["startTime", "dueDate"]
            .iter()
            .any(|field| !values_equal(draft.get(*field), base.get(*field)));

    for field in fields {
        let (before, stored, edited) = (base.get(field), latest.get(field), draft.get(field));
        let stored_changed = !values_equal(stored, before);
        let editor_changed = !values_equal(edited, before)
            || (carries_relative_start_offset && field == "relativeStartOffset");
        if !editor_changed {
            if stored_changed {
                merged_fields += 1;
            }
            continue;
        }
        let value = if !stored_changed {
            edited.cloned()
        } else {
            if !values_equal(stored, edited) {
                same_field_conflicts += 1;
            }
            let list = |value: Option<&Value>| {
                value.and_then(Value::as_array).cloned().unwrap_or_default()
            };
            match field.as_str() {
                "tags" | "contexts" => Some(Value::Array(merge_token_list(
                    &list(before),
                    &list(edited),
                    &list(stored),
                ))),
                "checklist" => Some(Value::Array(merge_checklist(
                    &list(before),
                    &list(edited),
                    &list(stored),
                ))),
                "attachments" => Some(Value::Array(merge_attachments(
                    &list(stored),
                    &list(before),
                    &list(edited),
                ))),
                _ => edited.cloned(),
            }
        };
        match value {
            Some(value) => merged.insert(field.clone(), value),
            None => merged.remove(field),
        };
    }

    let next_revision = revision(incoming)
        .max(revision(current))
        .saturating_add(1)
        .min(MAX_CORE_REVISION);
    merged.insert("rev".to_string(), Value::from(next_revision));
    for field in ["id", "revBy", "updatedAt"] {
        match draft.get(field) {
            Some(value) => merged.insert(field.to_string(), value.clone()),
            None => merged.remove(field),
        };
    }
    if let Some(writer) = draft.get("revBy").and_then(Value::as_str) {
        merged.insert("revBy".to_string(), Value::from(revision_writer(writer)));
    }
    StaleTaskMerge {
        task: Value::Object(merged),
        merged_fields,
        same_field_conflicts,
    }
}

fn revision(task: &Value) -> i64 {
    task.get("rev").and_then(Value::as_i64).unwrap_or(0).max(0)
}

fn is_absent(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => true,
        Some(Value::String(text)) => text.is_empty(),
        Some(Value::Array(items)) => items.is_empty(),
        _ => false,
    }
}

fn values_equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    if is_absent(left) && is_absent(right) {
        return true;
    }
    match (left, right) {
        (Some(Value::Object(left)), Some(Value::Object(right))) => left
            .keys()
            .chain(right.keys())
            .all(|field| values_equal(left.get(field), right.get(field))),
        (Some(Value::Array(left)), Some(Value::Array(right))) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left, right)| values_equal(Some(left), Some(right)))
        }
        (Some(Value::Number(left)), Some(Value::Number(right))) => left.as_f64() == right.as_f64(),
        _ => left == right,
    }
}

fn merge_token_list(base: &[Value], draft: &[Value], latest: &[Value]) -> Vec<Value> {
    let removed: Vec<&Value> = base.iter().filter(|token| !draft.contains(token)).collect();
    let kept: Vec<Value> = latest
        .iter()
        .filter(|token| !removed.contains(token))
        .cloned()
        .collect();
    let added: Vec<Value> = draft
        .iter()
        .filter(|token| !base.contains(token) && !kept.contains(token))
        .cloned()
        .collect();
    kept.into_iter().chain(added).collect()
}

fn find_by_id<'a>(items: &'a [Value], id: Option<&Value>) -> Option<&'a Value> {
    items.iter().rev().find(|item| item.get("id") == id)
}

fn merge_checklist(base: &[Value], draft: &[Value], latest: &[Value]) -> Vec<Value> {
    let mut merged: Vec<Value> = latest
        .iter()
        .filter_map(|item| {
            let before = find_by_id(base, item.get("id"));
            let after = find_by_id(draft, item.get("id"));
            match (before, after) {
                (Some(_), None) => None,
                (Some(before), Some(after)) if !values_equal(Some(before), Some(after)) => {
                    Some(overlay_changed_fields(item, before, after, |_| true))
                }
                _ => Some(item.clone()),
            }
        })
        .collect();
    merged.extend(
        draft
            .iter()
            .filter(|item| {
                find_by_id(base, item.get("id")).is_none()
                    && find_by_id(latest, item.get("id")).is_none()
            })
            .cloned(),
    );
    merged
}

fn overlay_changed_fields(
    target: &Value,
    before: &Value,
    after: &Value,
    include: impl Fn(&str) -> bool,
) -> Value {
    let empty = Map::new();
    let before = before.as_object().unwrap_or(&empty);
    let after = after.as_object().unwrap_or(&empty);
    let mut next = target.as_object().cloned().unwrap_or_default();
    for field in before.keys().chain(after.keys()) {
        if !include(field) || values_equal(before.get(field), after.get(field)) {
            continue;
        }
        match after.get(field) {
            Some(value) => next.insert(field.clone(), value.clone()),
            None => next.remove(field),
        };
    }
    Value::Object(next)
}

fn same_attachment_content(left: &Value, right: &Value) -> bool {
    let content_revision = |attachment: &Value| {
        attachment
            .get("contentRev")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
    };
    left.get("cloudKey") == right.get("cloudKey")
        && left.get("fileHash") == right.get("fileHash")
        && content_revision(left) == content_revision(right)
}

fn changed_fields(before: &Value, after: &Value) -> Vec<String> {
    let empty = Map::new();
    let before = before.as_object().unwrap_or(&empty);
    let after = after.as_object().unwrap_or(&empty);
    before
        .keys()
        .chain(after.keys())
        .filter(|field| !values_equal(before.get(*field), after.get(*field)))
        .cloned()
        .collect()
}

fn merge_attachments(stored: &[Value], base: &[Value], value: &[Value]) -> Vec<Value> {
    let mut merged: Vec<Value> = stored
        .iter()
        .map(|record| {
            let (Some(before), Some(after)) = (
                find_by_id(base, record.get("id")),
                find_by_id(value, record.get("id")),
            ) else {
                return record.clone();
            };
            if !is_absent(record.get("deletedAt")) {
                return record.clone();
            }
            let mut changed = changed_fields(before, after);
            if !same_attachment_content(record, before) {
                if changed.iter().any(|field| field == "cloudKey") {
                    return record.clone();
                }
                changed.retain(|field| !ATTACHMENT_CONTENT_FIELDS.contains(&field.as_str()));
            }
            if changed.is_empty() {
                return record.clone();
            }
            overlay_changed_fields(record, before, after, |field| {
                changed.iter().any(|changed| changed == field)
            })
        })
        .collect();
    merged.extend(
        value
            .iter()
            .filter(|attachment| {
                find_by_id(stored, attachment.get("id")).is_none()
                    && find_by_id(base, attachment.get("id")).is_none()
            })
            .cloned(),
    );
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_task_merge_matches_the_shared_core_draft_merge_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/stale-task-field-merge-parity.fixtures.json"
        ))
        .expect("valid stale task merge fixture");
        let cases = fixture["cases"].as_array().expect("fixture cases");
        assert!(cases.len() >= 8);
        for case in cases {
            let name = case["name"].as_str().expect("case name");
            let result = merge_task_onto_newer_row(&case["base"], &case["latest"], &case["draft"]);
            assert_eq!(
                without_revision_stamp(&result.task),
                case["expected"],
                "{name}"
            );
            assert_eq!(
                result.merged_fields as u64,
                case["mergedFields"].as_u64().expect("mergedFields"),
                "{name}"
            );
            assert_eq!(
                result.same_field_conflicts as u64,
                case["sameFieldConflicts"]
                    .as_u64()
                    .expect("sameFieldConflicts"),
                "{name}"
            );
        }
    }

    #[test]
    fn stale_task_merge_never_lowers_the_stored_revision() {
        let base = serde_json::json!({ "id": "t", "title": "A", "rev": 2 });
        let current = serde_json::json!({ "id": "t", "title": "A", "rev": 9 });
        let incoming = serde_json::json!({ "id": "t", "title": "B", "rev": 3, "revBy": "desk" });
        let merged = merge_task_onto_newer_row(&base, &current, &incoming).task;
        assert_eq!(merged["rev"], 10);
        assert_eq!(merged["revBy"], "desk");

        let ahead = serde_json::json!({ "id": "t", "title": "B", "rev": 40 });
        assert_eq!(
            merge_task_onto_newer_row(&base, &current, &ahead).task["rev"],
            41
        );
    }

    #[test]
    fn stale_task_merge_reads_storage_shape_noise_as_unchanged() {
        let baseline = serde_json::json!({
            "id": "t", "title": "A", "status": "next", "tags": [], "contexts": [],
            "isFocusedToday": false, "showFutureRecurrence": false, "order": 3,
            "description": null, "rev": 1, "updatedAt": "2026-12-01T10:00:00.000Z"
        });
        let current = serde_json::json!({
            "id": "t", "title": "A", "status": "next", "order": 3.0,
            "dueDate": "2026-12-20", "rev": 2, "updatedAt": "2026-12-01T11:00:00Z"
        });
        let mut incoming = baseline.clone();
        incoming["priority"] = Value::String("high".to_string());
        incoming["rev"] = serde_json::json!(2);

        let result = merge_task_onto_newer_row(&baseline, &current, &incoming);
        assert_eq!(result.merged_fields, 1);
        assert_eq!(result.same_field_conflicts, 0);
        assert_eq!(result.task["dueDate"], "2026-12-20");
        assert_eq!(result.task["priority"], "high");
        assert_eq!(result.task["rev"], 3);
    }
}
