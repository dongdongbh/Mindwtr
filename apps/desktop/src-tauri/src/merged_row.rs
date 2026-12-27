use serde_json::{Map, Value};
use time::{macros::format_description, OffsetDateTime};

use crate::storage::{
    entity_has_revision, entity_is_deleted, entity_operation_time, entity_revision,
    entity_timestamp_info, entity_timestamp_order, parse_entity_timestamp, MergeClock,
    SYNC_BACKUP_RESTORE_REV_BY,
};

const NANOS_PER_MILLISECOND: i128 = 1_000_000;

fn text_field<'a>(row: &'a Value, field: &str) -> Option<&'a str> {
    row.get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

fn carried_revision(rev_by: &str) -> Option<(i64, &str)> {
    let (digits, writer) = rev_by.strip_prefix('!')?.split_once(':')?;
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((digits.parse().ok()?, writer))
}

pub(crate) fn revision_writer(rev_by: &str) -> &str {
    carried_revision(rev_by).map_or(rev_by, |(_, writer)| writer)
}

pub(crate) fn text_revision(row: &Value) -> i64 {
    text_field(row, "revBy")
        .and_then(|rev_by| carried_revision(rev_by.trim()))
        .map_or_else(|| entity_revision(row), |(revision, _)| revision)
}

fn set(row: &mut Map<String, Value>, field: &str, value: Option<Value>) {
    match value {
        Some(value) => row.insert(field.to_string(), value),
        None => row.remove(field),
    };
}

fn with_carried_revision(row: &Value, other: &Value) -> Map<String, Value> {
    let mut merged = row.as_object().cloned().unwrap_or_default();
    if entity_revision(other) <= entity_revision(row) {
        return merged;
    }
    let rev_by = text_field(row, "revBy").unwrap_or_default().trim();
    if rev_by != SYNC_BACKUP_RESTORE_REV_BY {
        let marked = format!("!{:016}:{}", text_revision(row), revision_writer(rev_by));
        set(&mut merged, "revBy", Some(Value::from(marked)));
    }
    set(
        &mut merged,
        "rev",
        Some(Value::from(entity_revision(other))),
    );
    merged
}

fn instant(time: &str) -> Option<i128> {
    parse_entity_timestamp(Some(&Value::from(time)))
}

fn later_time(left: String, right: String) -> String {
    if instant(&right) > instant(&left) {
        right
    } else {
        left
    }
}

fn delete_time(row: &Value) -> String {
    let updated_at = text_field(row, "updatedAt").unwrap_or_default().to_string();
    match text_field(row, "deletedAt") {
        Some(deleted_at) => later_time(updated_at, deleted_at.to_string()),
        None => updated_at,
    }
}

fn at_most(time: String, limit: i128) -> String {
    if instant(&time).is_none_or(|instant| instant <= limit) {
        return time;
    }
    format_instant(limit).unwrap_or(time)
}

fn format_instant(instant: i128) -> Option<String> {
    OffsetDateTime::from_unix_timestamp_nanos(instant)
        .ok()?
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .ok()
}

pub(crate) fn change_time_after(clock: &str, row: &Map<String, Value>) -> String {
    let latest_seen = ["updatedAt", "deletedAt", "purgedAt"]
        .into_iter()
        .filter_map(|field| row.get(field).and_then(Value::as_str))
        .filter_map(instant)
        .max();
    latest_seen
        .zip(instant(clock))
        .filter(|(latest, now)| latest > now)
        .and_then(|(latest, _)| {
            let next_millisecond = latest.div_euclid(NANOS_PER_MILLISECOND) + 1;
            format_instant(next_millisecond * NANOS_PER_MILLISECOND)
        })
        .unwrap_or_else(|| clock.to_string())
}

fn merge_onto_live_row(live: &Value, loser: &Value, clock: MergeClock) -> Value {
    let mut row = with_carried_revision(live, loser);
    let loser_is_later_edit = !entity_is_deleted(loser)
        && entity_operation_time(loser, clock) > entity_operation_time(live, clock);
    if loser_is_later_edit {
        let updated_at = later_time(
            text_field(live, "updatedAt")
                .unwrap_or_default()
                .to_string(),
            at_most(
                text_field(loser, "updatedAt")
                    .unwrap_or_default()
                    .to_string(),
                clock.merge_now,
            ),
        );
        set(&mut row, "updatedAt", Some(Value::from(updated_at)));
    }
    Value::Object(row)
}

fn holds_trash_text(
    candidate: &Value,
    latest_delete: &Value,
    candidate_won: bool,
    clock: MergeClock,
) -> bool {
    if text_field(candidate, "purgedAt").is_some() {
        return false;
    }
    let revision_order = text_revision(candidate).cmp(&text_revision(latest_delete));
    if revision_order.is_ne() || !entity_is_deleted(candidate) {
        return revision_order.is_gt();
    }
    let updated_at = |row: &Value| entity_timestamp_info(row.get("updatedAt"), clock.merge_now);
    let time_order = entity_timestamp_order(updated_at(latest_delete), updated_at(candidate));
    time_order.is_gt() || (time_order.is_eq() && candidate_won)
}

fn merge_onto_deleted_row(
    winner: &Value,
    loser: &Value,
    carries_project_archive_marks: bool,
    clock: MergeClock,
) -> Value {
    let loser_is_latest_delete = entity_is_deleted(loser)
        && entity_operation_time(loser, clock) > entity_operation_time(winner, clock);
    let (latest_delete, candidate) = if loser_is_latest_delete {
        (loser, winner)
    } else {
        (winner, loser)
    };
    if text_field(latest_delete, "purgedAt").is_some()
        || !holds_trash_text(candidate, latest_delete, loser_is_latest_delete, clock)
    {
        return Value::Object(with_carried_revision(latest_delete, candidate));
    }
    let latest_delete_time = delete_time(latest_delete);
    let settled_time = if loser_is_latest_delete {
        later_time(
            delete_time(winner),
            at_most(latest_delete_time.clone(), clock.merge_now),
        )
    } else {
        latest_delete_time.clone()
    };
    let mut row = with_carried_revision(candidate, latest_delete);
    let deleted_at = if settled_time == latest_delete_time {
        latest_delete.get("deletedAt").cloned()
    } else {
        Some(Value::from(settled_time.clone()))
    };
    set(&mut row, "updatedAt", Some(Value::from(settled_time)));
    set(&mut row, "deletedAt", deleted_at);
    if carries_project_archive_marks {
        for field in ["deletedAtBeforeProjectArchive", "projectArchivedAt"] {
            set(&mut row, field, latest_delete.get(field).cloned());
        }
    }
    Value::Object(row)
}

pub(crate) fn settle_merged_row(
    winner: &Value,
    loser: &Value,
    carries_project_archive_marks: bool,
    merge_now: i128,
) -> Value {
    if !entity_has_revision(winner) && !entity_has_revision(loser) {
        return winner.clone();
    }
    let clock = MergeClock::for_copies(winner, loser, merge_now);
    if entity_is_deleted(winner) {
        merge_onto_deleted_row(winner, loser, carries_project_archive_marks, clock)
    } else {
        merge_onto_live_row(winner, loser, clock)
    }
}

#[cfg(test)]
mod tests {
    use super::change_time_after;
    use serde_json::json;

    fn after(clock: &str, row: serde_json::Value) -> String {
        change_time_after(clock, row.as_object().unwrap())
    }

    #[test]
    fn change_time_is_later_than_every_time_the_row_holds() {
        let clock = "2026-12-26T12:00:00.123456789Z";
        let created = "2026-12-01T08:00:00.000Z";
        let seen = "2026-12-27T12:00:00.000Z";
        let next = "2026-12-27T12:00:00.001Z";
        assert_eq!(after(clock, json!({"updatedAt": created})), clock);
        assert_eq!(after(clock, json!({"updatedAt": seen})), next);
        assert_eq!(
            after(clock, json!({"updatedAt": created, "deletedAt": seen})),
            next
        );
        assert_eq!(
            after(clock, json!({"updatedAt": "2026-12-26T12:00:00.123Z"})),
            clock
        );
        assert_eq!(after(clock, json!({"updatedAt": "not a time"})), clock);
    }

    #[test]
    fn change_time_ignores_the_delete_time_of_the_same_change() {
        let clock = "2026-12-26T12:00:00Z";
        let row = json!({"updatedAt": "2026-12-01T08:00:00.000Z", "deletedAt": clock});
        assert_eq!(after(clock, row), clock);
    }
}
