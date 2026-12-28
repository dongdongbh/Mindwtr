use crate::local_api::{self, LocalOperation};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

const TASK_FIELDS: &[&str] = &[
    "title",
    "status",
    "projectId",
    "sectionId",
    "areaId",
    "dueDate",
    "startTime",
    "recurrence",
    "contexts",
    "tags",
    "description",
    "priority",
    "energyLevel",
    "assignedTo",
    "timeEstimate",
    "taskMode",
    "relativeStartOffset",
    "showFutureRecurrence",
    "pushCount",
    "checklist",
    "textDirection",
    "location",
    "isFocusedToday",
    "timeSpentMinutes",
    "suppressMindwtrReminders",
    "reminderPolicy",
    "repeatReminderMinutes",
    "dueReminderLeadMinutes",
    "startReminderLeadMinutes",
    "viewSectionIds",
    "reviewAt",
    "cancelledAt",
    "order",
    "boardOrder",
    "focusOrder",
    "attachments",
];
const PROJECT_FIELDS: &[&str] = &[
    "title",
    "color",
    "colorOverride",
    "status",
    "areaId",
    "isSequential",
];
const ATTACH_FILE_FIELDS: &[&str] = &["id", "expectedVersion", "path"];

enum ToolEffect {
    ReadOnly,
    Create,
    IdempotentWrite,
    OverwriteOrDelete,
}

const TOOLS: &[(&str, &str, ToolEffect, &str)] = &[
    ("mindwtr_list_tasks", "List Tasks", ToolEffect::ReadOnly, "List tasks with rich search, status, project, dates, focus, sorting and pagination. Availability views are unavailable."),
    ("mindwtr_list_projects", "List Projects", ToolEffect::ReadOnly, "List live projects."),
    ("mindwtr_get_project", "Get Project", ToolEffect::ReadOnly, "Get a project by ID."),
    ("mindwtr_list_areas", "List Areas", ToolEffect::ReadOnly, "List live areas."),
    ("mindwtr_add_area", "Add Area", ToolEffect::IdempotentWrite, "Find, restore or create an area by name. A live same-name area is returned unchanged."),
    ("mindwtr_reopen_task", "Reopen Task", ToolEffect::IdempotentWrite, "Reopen an ordinary done or archived task. Recurring history requires the app."),
    ("mindwtr_list_sections", "List Sections", ToolEffect::ReadOnly, "List project sections, optionally including deleted sections or filtering by project ID."),
    ("mindwtr_list_people", "List People", ToolEffect::ReadOnly, "List managed people, optionally including deleted people."),
    ("mindwtr_add_task", "Add Task", ToolEffect::Create, "Add a task with an explicit title. Quick-add is unavailable."),
    ("mindwtr_attach_file", "Attach File", ToolEffect::Create, "Attach a copy of a file on this computer to a task. Give the absolute path and the version from get_task. Existing attachments stay. Needs the setting Allow attaching local files."),
    ("mindwtr_update_task", "Update Task", ToolEffect::OverwriteOrDelete, "Update a task. Attachment replacement and done/archived transitions are unavailable; use complete_task for completion."),
    ("mindwtr_complete_task", "Complete Task", ToolEffect::IdempotentWrite, "Mark a task done."),
    ("mindwtr_archive_task", "Archive Task", ToolEffect::IdempotentWrite, "Archive a task without generating a recurring follow-up; preserve existing completion history."),
    ("mindwtr_delete_task", "Delete Task", ToolEffect::OverwriteOrDelete, "Soft-delete a task."),
    ("mindwtr_get_task", "Get Task", ToolEffect::ReadOnly, "Get a task by ID."),
    ("mindwtr_restore_task", "Restore Task", ToolEffect::IdempotentWrite, "Restore a soft-deleted task."),
    ("mindwtr_add_project", "Add Project", ToolEffect::Create, "Add a project with title, color, status, areaId and isSequential."),
    ("mindwtr_update_project", "Update Project", ToolEffect::OverwriteOrDelete, "Update a project with title, color, status, areaId and isSequential. Setting isSequential true makes a Per section project Sequential; perSectionFlow and section flow choices are managed by the apps and are read-only here."),
    ("mindwtr_delete_project", "Delete Project", ToolEffect::OverwriteOrDelete, "Soft-delete a project."),
];

pub(crate) fn tools() -> Vec<Value> {
    TOOLS.iter().map(|(name, title, effect, description)| {
        let fields: Vec<&str> = match *name {
            "mindwtr_list_tasks" => crate::local_query::TASK_QUERY_FIELDS.to_vec(),
            "mindwtr_add_task" => TASK_FIELDS.iter().copied().chain(["idempotencyKey"]).collect(),
            "mindwtr_attach_file" => ATTACH_FILE_FIELDS.to_vec(),
            "mindwtr_update_task" => ["id", "expectedVersion"].into_iter().chain(TASK_FIELDS.iter().copied().filter(|field| *field != "attachments")).collect(),
            "mindwtr_complete_task" | "mindwtr_archive_task" => vec!["id", "expectedVersion"],
            "mindwtr_reopen_task" => vec!["id", "status", "expectedVersion"],
            "mindwtr_add_area" => vec!["name", "color", "icon"],
            "mindwtr_add_project" => PROJECT_FIELDS.to_vec(),
            "mindwtr_update_project" => std::iter::once("id").chain(PROJECT_FIELDS.iter().copied()).collect(),
            "mindwtr_get_task" | "mindwtr_get_project" => vec!["id", "includeDeleted"],
            "mindwtr_list_projects" | "mindwtr_list_areas" => vec![],
            "mindwtr_list_sections" => vec!["projectId", "includeDeleted"],
            "mindwtr_list_people" => vec!["includeDeleted"],
            _ => vec!["id"],
        };
        let mut properties = Map::new();
        for field in fields {
            let mut schema = field_schema(field, name.contains("project"));
            if field == "status" && *name != "mindwtr_list_tasks" && !name.contains("project") {
                schema["enum"].as_array_mut().unwrap().retain(|status| status != "all" && (*name != "mindwtr_update_task" || (status != "done" && status != "archived")) && (*name != "mindwtr_reopen_task" || matches!(status.as_str(), Some("inbox" | "next" | "waiting" | "someday"))));
            }
            if (name.contains("project") && matches!(field, "areaId" | "colorOverride")) || (name.starts_with("mindwtr_update_") && !matches!(field, "id" | "expectedVersion" | "title" | "status" | "color" | "colorOverride" | "isSequential" | "showFutureRecurrence" | "isFocusedToday" | "suppressMindwtrReminders")) {
                schema = json!({"anyOf":[schema, {"type":"null"}]});
            }
            properties.insert(field.to_string(), schema);
        }
        let required = if *name == "mindwtr_attach_file" { ATTACH_FILE_FIELDS.to_vec() }
            else if *name == "mindwtr_add_area" { vec!["name"] } else if name.starts_with("mindwtr_add_") { vec!["title"] }
            else if name.starts_with("mindwtr_list_") { vec![] } else { vec!["id"] };
        json!({"name": name, "description": description,
            "annotations": {
                "title": title,
                "readOnlyHint": matches!(effect, ToolEffect::ReadOnly),
                "destructiveHint": matches!(effect, ToolEffect::OverwriteOrDelete),
                "idempotentHint": !matches!(effect, ToolEffect::Create),
                "openWorldHint": false,
            },
            "inputSchema": {"type":"object", "properties":properties, "required":required, "additionalProperties":false}})
    }).collect()
}

fn field_schema(field: &str, project: bool) -> Value {
    match field {
        "path" => {
            json!({"type":"string", "minLength":1, "description":"Absolute path of a file on this computer, up to 50 MB"})
        }
        "expectedVersion" => json!({"type":"string", "pattern":"^sha256-[0-9a-f]{64}$"}),
        "idempotencyKey" => {
            json!({"type":"string", "minLength":1, "maxLength":128, "pattern":"^[!-~]+$"})
        }
        "id" => json!({"type":"string", "minLength":1}),
        "title" => json!({"type":"string", "minLength":1, "maxLength":500}),
        "name" => json!({"type":"string", "minLength":1, "maxLength":200}),
        "status" if project => json!({"enum":["active","someday","waiting","archived"]}),
        "status" => {
            json!({"enum":["all","inbox","next","waiting","someday","reference","done","archived"]})
        }
        "priority" => json!({"enum":["low","medium","high","urgent"]}),
        "energyLevel" => json!({"enum":["low","medium","high"]}),
        "taskMode" => json!({"enum":["task","list"]}),
        "reminderPolicy" => json!({"enum":["inherit","send","skip","start","due"]}),
        "textDirection" => json!({"enum":["auto","ltr","rtl"]}),
        "sortBy" => json!({"enum":["updatedAt","createdAt","dueDate","title","priority"]}),
        "sortOrder" => json!({"enum":["asc","desc"]}),
        "contexts" | "tags" => {
            json!({"type":"array", "items":{"type":"string", "minLength":1, "maxLength":500}})
        }
        "viewSectionIds" => {
            json!({"type":"object", "additionalProperties":{"type":"string", "minLength":1}})
        }
        "isSequential"
        | "isFocusedToday"
        | "includeDeleted"
        | "showFutureRecurrence"
        | "suppressMindwtrReminders" => json!({"type":"boolean"}),
        "limit" => json!({"type":"integer", "minimum":1, "maximum":1000}),
        "offset" => json!({"type":"integer", "minimum":0, "maximum":100000}),
        "order" | "boardOrder" | "focusOrder" => json!({"type":"integer"}),
        "pushCount" | "timeSpentMinutes" => json!({"type":"integer", "minimum":0}),
        "dueReminderLeadMinutes" => json!({"type":"integer","minimum":0,"maximum":10080}),
        "startReminderLeadMinutes" => json!({"type":"integer","enum":[0,5,15,30,60]}),
        "repeatReminderMinutes" => json!({"enum":[0,5,10,15,30,60]}),
        "relativeStartOffset" => {
            json!({"type":"object", "properties":{"amount":{"type":"number"}, "unit":{"enum":["minute","hour","day","week"]}}, "required":["amount","unit"], "additionalProperties":false})
        }
        "recurrence" => json!({"anyOf":[
            {"type":"string", "maxLength":2000, "description":"RFC 5545 RRULE containing FREQ (case-insensitive)"},
            {"type":"object", "properties":{
                "rule":{"enum":["daily","weekly","monthly","yearly"]},
                "seriesId":{"type":"string","minLength":1,"maxLength":500},
                "strategy":{"enum":["strict","fluid"]},
                "preserveChecklistOnRepeat":{"type":"boolean"},
                "byDay":{"type":"array","items":{"type":"string","pattern":"^(?:[1-4]|-1)?(?:MO|TU|WE|TH|FR|SA|SU)$"}},
                "byMonthDay":{"type":"array","maxItems":31,"items":{"anyOf":[{"type":"integer","minimum":1,"maximum":31},{"const":-1}]}},
                "weekStart":{"enum":["MO","TU","WE","TH","FR","SA","SU"]},
                "count":{"type":"integer","minimum":1},
                "until":{"type":"string","description":"ISO date or datetime"},
                "completedOccurrences":{"type":"integer","minimum":0},
                "anchorDay":{"type":"integer","minimum":1,"maximum":31},
                "startAnchorDay":{"type":"integer","minimum":1,"maximum":31},
                "dueAnchorDay":{"type":"integer","minimum":1,"maximum":31},
                "reviewAnchorDay":{"type":"integer","minimum":1,"maximum":31},
                "rrule":{"type":"string","maxLength":2000}
            }, "required":["rule"], "additionalProperties":false}
        ]}),
        "checklist" => {
            json!({"type":"array", "items":{"type":"object", "properties":{"id":{"type":"string", "minLength":1}, "title":{"type":"string", "minLength":1}, "isCompleted":{"type":"boolean", "default":false}}, "required":["id","title"], "additionalProperties":false}})
        }
        "attachments" => {
            json!({"type":"array", "maxItems":50, "items":{"type":"object", "properties":{"id":{"type":"string","minLength":1,"maxLength":128},"kind":{"const":"link"}, "title":{"type":"string","maxLength":200}, "uri":{"type":"string","minLength":1,"maxLength":2048}}, "required":["uri"], "additionalProperties":false}})
        }
        "search" => json!({"type":"string", "maxLength":512}),
        "dueDate" | "startTime" | "reviewAt" | "dueDateFrom" | "dueDateTo" | "cancelledAt" => {
            json!({"type":"string", "description":"ISO date (YYYY-MM-DD) or datetime with timezone; cancelledAt requires a datetime"})
        }
        _ => json!({"type":"string"}),
    }
}

pub(crate) fn operation(name: &str, input: &Map<String, Value>) -> Result<LocalOperation, String> {
    let invalid = || "Invalid tool arguments".to_string();
    let only = |allowed: &[&str]| {
        if input.keys().all(|field| allowed.contains(&field.as_str())) {
            Ok(())
        } else {
            Err(invalid())
        }
    };
    let id = || {
        input
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .ok_or_else(invalid)
    };
    let get = || {
        only(&["id", "includeDeleted"])?;
        if input
            .get("includeDeleted")
            .is_some_and(|value| !value.is_boolean())
        {
            return Err(invalid());
        }
        id()
    };
    let include_deleted = || {
        input
            .get("includeDeleted")
            .map(|value| value.as_bool().ok_or_else(invalid))
            .transpose()
            .map(|value| value.unwrap_or(false))
    };
    Ok(match name {
        "mindwtr_attach_file" => {
            only(ATTACH_FILE_FIELDS)?;
            let text = |field| input.get(field).and_then(Value::as_str);
            LocalOperation::AttachFile {
                id: id()?,
                version: text("expectedVersion")
                    .filter(|version| local_api::valid_task_version(version))
                    .ok_or_else(invalid)?
                    .to_string(),
                path: text("path")
                    .filter(|path| !path.is_empty())
                    .ok_or_else(invalid)?
                    .to_string(),
            }
        }
        "mindwtr_list_tasks" => {
            crate::local_query::validate_query(input)?;
            LocalOperation::QueryTasks(input.clone())
        }
        "mindwtr_list_projects" => {
            only(&[])?;
            LocalOperation::ListProjects
        }
        "mindwtr_list_areas" => {
            only(&[])?;
            LocalOperation::ListAreas
        }
        "mindwtr_add_area" => {
            only(&["name", "color", "icon"])?;
            let mut props = input.clone();
            let name = props.remove("name").ok_or_else(invalid)?;
            local_api::area_create_operation(
                json!({"name":name,"props":props})
                    .as_object()
                    .ok_or_else(invalid)?,
            )?
        }
        "mindwtr_reopen_task" => {
            only(&["id", "status", "expectedVersion"])?;
            let status = match input.get("status") {
                None => "next",
                Some(Value::String(status)) => status.as_str(),
                _ => return Err(invalid()),
            };
            if !matches!(status, "inbox" | "next" | "waiting" | "someday") {
                return Err(invalid());
            }
            let condition = input
                .get("expectedVersion")
                .map(|value| {
                    value
                        .as_str()
                        .filter(|version| local_api::valid_task_version(version))
                        .map(|version| {
                            local_api::TaskMatchCondition::Versions(vec![version.into()])
                        })
                        .ok_or_else(invalid)
                })
                .transpose()?;
            LocalOperation::ReopenTask {
                id: id()?,
                status: status.into(),
                condition,
            }
        }
        "mindwtr_list_sections" => {
            only(&["projectId", "includeDeleted"])?;
            LocalOperation::ListSections {
                project_id: input
                    .get("projectId")
                    .map(|value| value.as_str().map(str::to_string).ok_or_else(invalid))
                    .transpose()?
                    .filter(|id| !id.is_empty()),
                include_deleted: include_deleted()?,
            }
        }
        "mindwtr_list_people" => {
            only(&["includeDeleted"])?;
            LocalOperation::ListPeople {
                include_deleted: include_deleted()?,
            }
        }
        "mindwtr_get_task" => LocalOperation::GetTask(get()?),
        "mindwtr_get_project" => LocalOperation::GetProject(get()?),
        "mindwtr_add_task" | "mindwtr_update_task" => {
            let creating = name == "mindwtr_add_task";
            if creating && input.values().any(Value::is_null) {
                return Err(invalid());
            }
            if input.keys().any(|field| {
                !TASK_FIELDS.contains(&field.as_str())
                    && !(field == "id" && !creating)
                    && !(field == "idempotencyKey" && creating)
                    && !(field == "expectedVersion" && !creating)
            }) || (!creating && input.contains_key("attachments"))
            {
                return Err(invalid());
            }
            let mut props = input.clone();
            let entity_id = if creating { None } else { Some(id()?) };
            props.remove("id");
            let receipt = props
                .remove("idempotencyKey")
                .map(|value| {
                    value.as_str().ok_or_else(invalid).and_then(|token| {
                        local_api::create_receipt(token, &Value::Object(input.clone()))
                    })
                })
                .transpose()?;
            let expected = props
                .remove("expectedVersion")
                .map(|value| {
                    value
                        .as_str()
                        .filter(|version| local_api::valid_task_version(version))
                        .map(str::to_string)
                        .ok_or_else(invalid)
                })
                .transpose()?;
            if let Some(recurrence) = props.get_mut("recurrence") {
                *recurrence = local_api::normalize_mcp_recurrence(recurrence)?;
            }
            for field in ["tags", "contexts"] {
                if props.get(field).is_some_and(Value::is_null) && !creating {
                    props.insert(field.into(), json!([]));
                }
            }
            if let Some(attachments) = props.get_mut("attachments") {
                *attachments = normalize_links(attachments)?;
            }
            if creating
                && !props
                    .get("title")
                    .and_then(Value::as_str)
                    .is_some_and(|title| !title.trim().is_empty())
            {
                return Err(invalid());
            }
            if !creating
                && props
                    .get("status")
                    .and_then(Value::as_str)
                    .is_some_and(|status| matches!(status, "done" | "archived"))
            {
                return Err(invalid());
            }
            if props.get("cancelledAt").is_some_and(Value::is_string)
                && props
                    .get("status")
                    .is_some_and(|status| status.as_str() != Some("archived"))
            {
                return Err(invalid());
            }
            if let Some(items) = props.get_mut("checklist").and_then(Value::as_array_mut) {
                for item in items {
                    let object = item.as_object_mut().ok_or_else(invalid)?;
                    if object
                        .keys()
                        .any(|key| !matches!(key.as_str(), "id" | "title" | "isCompleted"))
                    {
                        return Err(invalid());
                    }
                    for field in ["id", "title"] {
                        let value = object
                            .get(field)
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(invalid)?
                            .to_string();
                        object.insert(field.into(), Value::String(value));
                    }
                }
            }
            local_api::sanitize_task_patch_map(&mut props)?;
            if creating {
                let title = props.remove("title").ok_or_else(invalid)?;
                let body = json!({"title":title,"props":props})
                    .as_object()
                    .unwrap()
                    .clone();
                match receipt {
                    Some(receipt) => LocalOperation::CreateTaskWithReceipt { body, receipt },
                    None => LocalOperation::CreateTask(body),
                }
            } else {
                let id = entity_id.unwrap();
                match expected {
                    Some(version) => LocalOperation::ConditionalPatchTask {
                        id,
                        body: props,
                        condition: local_api::TaskMatchCondition::Versions(vec![version]),
                    },
                    None => LocalOperation::PatchTask { id, body: props },
                }
            }
        }
        "mindwtr_add_project" | "mindwtr_update_project" => {
            let creating = name == "mindwtr_add_project";
            if input.keys().any(|field| {
                !PROJECT_FIELDS.contains(&field.as_str()) && !(field == "id" && !creating)
            }) {
                return Err(invalid());
            }
            let mut props = input.clone();
            let entity_id = if creating { None } else { Some(id()?) };
            props.remove("id");
            let mut props = local_api::sanitize_project_fields(&props, true)?;
            if creating {
                let title = props.remove("title").ok_or_else(invalid)?;
                LocalOperation::CreateProject(
                    json!({"title":title,"props":props})
                        .as_object()
                        .unwrap()
                        .clone(),
                )
            } else {
                LocalOperation::PatchProject {
                    id: entity_id.unwrap(),
                    body: props,
                }
            }
        }
        "mindwtr_complete_task" | "mindwtr_archive_task" | "mindwtr_restore_task" => {
            only(if name == "mindwtr_restore_task" {
                &["id"]
            } else {
                &["id", "expectedVersion"]
            })?;
            let condition = input
                .get("expectedVersion")
                .map(|value| {
                    value
                        .as_str()
                        .filter(|version| local_api::valid_task_version(version))
                        .map(|version| {
                            local_api::TaskMatchCondition::Versions(vec![version.to_string()])
                        })
                        .ok_or_else(invalid)
                })
                .transpose()?;
            LocalOperation::TaskAction {
                id: id()?,
                condition,
                action: if name == "mindwtr_complete_task" {
                    "complete"
                } else if name == "mindwtr_archive_task" {
                    "archive"
                } else {
                    "restore"
                }
                .into(),
            }
        }
        "mindwtr_delete_task" => {
            only(&["id"])?;
            LocalOperation::DeleteTask(id()?)
        }
        "mindwtr_delete_project" => {
            only(&["id"])?;
            LocalOperation::ProjectLifecycle {
                id: id()?,
                restore: false,
            }
        }
        _ => return Err("Unsupported tool".into()),
    })
}

fn starts_with_two_separators(path: &str) -> bool {
    path.to_ascii_lowercase()
        .replace('\\', "/")
        .replace("%2f", "/")
        .replace("%5c", "/")
        .starts_with("//")
}

pub(crate) fn is_network_share_uri(value: &str) -> bool {
    let joined = value.replace(['\t', '\r', '\n'], "");
    let uri = joined.trim_start_matches(|character: char| {
        character.is_whitespace() || character.is_control() || character == '\u{feff}'
    });
    if starts_with_two_separators(uri) {
        return true;
    }
    if !uri.to_ascii_lowercase().starts_with("file:") {
        return false;
    }
    let normalized = uri[5..].replace('\\', "/");
    let mut path = normalized.as_str();
    if let Some(authority) = path.strip_prefix("//") {
        let host = authority.split('/').next().unwrap_or_default();
        if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
            return true;
        }
        path = &authority[host.len()..];
    }
    starts_with_two_separators(path)
        || reqwest::Url::parse(uri).is_ok_and(|url| starts_with_two_separators(url.path()))
}

pub(crate) fn normalize_links(input: &Value) -> Result<Value, String> {
    let invalid = || "Invalid task link attachments".to_string();
    let items = input
        .as_array()
        .filter(|items| items.len() <= 50)
        .ok_or_else(invalid)?;
    let mut ids = HashSet::new();
    let mut uris = HashSet::new();
    let mut links = Vec::new();
    for item in items {
        let item = item.as_object().ok_or_else(invalid)?;
        if item
            .keys()
            .any(|key| !matches!(key.as_str(), "id" | "kind" | "title" | "uri"))
            || item
                .get("kind")
                .is_some_and(|kind| kind.as_str() != Some("link"))
        {
            return Err(invalid());
        }
        let uri = item
            .get("uri")
            .and_then(Value::as_str)
            .filter(|uri| uri.encode_utf16().count() <= 2048)
            .map(str::trim)
            .filter(|uri| !uri.is_empty())
            .ok_or_else(invalid)?;
        if is_network_share_uri(uri) {
            return Err(invalid());
        }
        let id = match item.get("id") {
            None => None,
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|id| !id.is_empty() && id.encode_utf16().count() <= 128)
                    .ok_or_else(invalid)?
                    .trim(),
            ),
        }
        .filter(|id| !id.is_empty());
        if let Some(id) = id {
            if !ids.insert(id) {
                return Err(invalid());
            }
        }
        if id.is_none() && !uris.insert(uri) {
            continue;
        }
        uris.insert(uri);
        let title = match item.get("title") {
            None => None,
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|title| title.encode_utf16().count() <= 200)
                    .ok_or_else(invalid)?
                    .trim(),
            ),
        }
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| {
            let trimmed = uri.trim_end_matches(['/', '\\']);
            let segment = trimmed
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or("")
                .split(['?', '#'])
                .next()
                .unwrap_or("");
            if segment.is_empty() {
                trimmed
            } else {
                segment
            }
        });
        let now = local_api::now_iso();
        links.push(json!({"id":id.map(str::to_string).unwrap_or_else(local_api::generate_uuid_v4), "kind":"link", "title":title, "uri":uri, "createdAt":now, "updatedAt":now}));
    }
    Ok(Value::Array(links))
}

pub(crate) fn tool_result(
    name: &str,
    input: &Map<String, Value>,
    mut body: Value,
) -> Result<Value, ()> {
    if matches!(name, "mindwtr_get_task" | "mindwtr_get_project")
        && input.get("includeDeleted").and_then(Value::as_bool) != Some(true)
    {
        let kind = if name == "mindwtr_get_task" {
            "task"
        } else {
            "project"
        };
        if body[kind]
            .get("deletedAt")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
        {
            return Err(());
        }
    }
    let add_order = |project: &mut Value| {
        if let Some(project) = project.as_object_mut() {
            if !project.contains_key("orderNum") {
                if let Some(order) = project.get("order").cloned() {
                    project.insert("orderNum".into(), order);
                }
            }
        }
    };
    if name == "mindwtr_list_projects" {
        if let Some(projects) = body["projects"].as_array_mut() {
            for project in projects {
                add_order(project);
            }
        }
    }
    if matches!(
        name,
        "mindwtr_get_project"
            | "mindwtr_add_project"
            | "mindwtr_update_project"
            | "mindwtr_delete_project"
    ) {
        add_order(&mut body["project"]);
    }
    if name == "mindwtr_list_areas" {
        if let Some(areas) = body["areas"].as_array_mut() {
            areas.sort_by(|a, b| {
                a["order"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&b["order"].as_f64().unwrap_or(0.0))
                    .then_with(|| {
                        b["updatedAt"]
                            .as_str()
                            .unwrap_or("")
                            .cmp(a["updatedAt"].as_str().unwrap_or(""))
                    })
            });
        }
    }
    Ok(body)
}

pub(crate) fn error_response(code: &str, message: &str) -> Value {
    json!({"isError":true, "content":[{"type":"text","text":serde_json::to_string(&json!({"error":message,"code":code})).unwrap()}]})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_tools_expose_mcp_annotations() {
        let tools = tools();
        let expected = [
            ("mindwtr_list_tasks", "List Tasks", true, false, true),
            ("mindwtr_list_projects", "List Projects", true, false, true),
            ("mindwtr_get_project", "Get Project", true, false, true),
            ("mindwtr_list_areas", "List Areas", true, false, true),
            ("mindwtr_add_area", "Add Area", false, false, true),
            ("mindwtr_reopen_task", "Reopen Task", false, false, true),
            ("mindwtr_list_sections", "List Sections", true, false, true),
            ("mindwtr_list_people", "List People", true, false, true),
            ("mindwtr_add_task", "Add Task", false, false, false),
            ("mindwtr_attach_file", "Attach File", false, false, false),
            ("mindwtr_update_task", "Update Task", false, true, true),
            ("mindwtr_complete_task", "Complete Task", false, false, true),
            ("mindwtr_archive_task", "Archive Task", false, false, true),
            ("mindwtr_delete_task", "Delete Task", false, true, true),
            ("mindwtr_get_task", "Get Task", true, false, true),
            ("mindwtr_restore_task", "Restore Task", false, false, true),
            ("mindwtr_add_project", "Add Project", false, false, false),
            (
                "mindwtr_update_project",
                "Update Project",
                false,
                true,
                true,
            ),
            (
                "mindwtr_delete_project",
                "Delete Project",
                false,
                true,
                true,
            ),
        ];
        assert_eq!(tools.len(), expected.len());
        for (name, title, read_only, destructive, idempotent) in expected {
            let tool = tools.iter().find(|tool| tool["name"] == name).expect(name);
            assert_eq!(
                tool["annotations"],
                json!({
                    "title": title,
                    "readOnlyHint": read_only,
                    "destructiveHint": destructive,
                    "idempotentHint": idempotent,
                    "openWorldHint": false,
                }),
                "{name}"
            );
        }
    }

    #[test]
    fn mcp_tool_schemas_expose_per_operation_statuses_and_typed_recurrence() {
        let tools = tools();
        for (name, expected) in [
            (
                "mindwtr_list_tasks",
                json!([
                    "all",
                    "inbox",
                    "next",
                    "waiting",
                    "someday",
                    "reference",
                    "done",
                    "archived"
                ]),
            ),
            (
                "mindwtr_add_task",
                json!([
                    "inbox",
                    "next",
                    "waiting",
                    "someday",
                    "reference",
                    "done",
                    "archived"
                ]),
            ),
            (
                "mindwtr_update_task",
                json!(["inbox", "next", "waiting", "someday", "reference"]),
            ),
        ] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(
                tool["inputSchema"]["properties"]["status"]["enum"], expected,
                "{name}"
            );
        }
        let recurrence = field_schema("recurrence", false);
        let object = &recurrence["anyOf"][1];
        assert_eq!(object["required"], json!(["rule"]));
        assert_eq!(object["additionalProperties"], false);
        assert_eq!(object["properties"].as_object().unwrap().len(), 15);
        assert_eq!(
            object["properties"]["rule"]["enum"],
            json!(["daily", "weekly", "monthly", "yearly"])
        );
        assert_eq!(object["properties"]["byDay"]["type"], "array");
        assert_eq!(object["properties"]["count"]["type"], "integer");
        assert_eq!(object["properties"]["rrule"]["type"], "string");
        let input =
            json!({"title":"Recurring","recurrence":{"rule":"weekly","byDay":["MO"],"count":2}});
        assert!(operation("mindwtr_add_task", input.as_object().unwrap()).is_ok());
        for invalid in [
            json!({"byDay":["MO"]}),
            json!({"rule":"weekly","byDay":"MO"}),
            json!({"rule":"weekly","count":"2"}),
            json!({"rule":"weekly","extra":true}),
        ] {
            let input = json!({"title":"Task","recurrence":invalid});
            assert!(operation("mindwtr_add_task", input.as_object().unwrap()).is_err());
        }
    }

    #[test]
    fn mcp_task_reminder_policies_accept_selected_dates_and_reject_unknown_values() {
        assert_eq!(
            field_schema("reminderPolicy", false)["enum"],
            json!(["inherit", "send", "skip", "start", "due"])
        );
        for policy in ["inherit", "send", "skip", "start", "due"] {
            assert!(operation(
                "mindwtr_add_task",
                json!({"title":"Policy","reminderPolicy":policy})
                    .as_object()
                    .unwrap()
            )
            .is_ok());
            assert!(operation(
                "mindwtr_update_task",
                json!({"id":"task","reminderPolicy":policy})
                    .as_object()
                    .unwrap()
            )
            .is_ok());
        }
        for policy in [json!("sometimes"), json!(true), json!(1)] {
            assert!(operation(
                "mindwtr_add_task",
                json!({"title":"Policy","reminderPolicy":policy})
                    .as_object()
                    .unwrap()
            )
            .is_err());
            assert!(operation(
                "mindwtr_update_task",
                json!({"id":"task","reminderPolicy":policy})
                    .as_object()
                    .unwrap()
            )
            .is_err());
        }
    }

    #[test]
    fn network_share_rule_matches_the_shared_core_cases() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/network-share-uris.json"
        ))
        .unwrap();
        let mismatched: Vec<&Value> = [("refused", true), ("allowed", false)]
            .into_iter()
            .flat_map(|(list, expected)| {
                cases[list]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(move |uri| is_network_share_uri(uri.as_str().unwrap()) != expected)
            })
            .collect();
        assert!(mismatched.is_empty(), "{mismatched:?}");
    }

    #[test]
    fn mcp_task_create_rejects_null_while_nullable_updates_normalize_clears() {
        for field in TASK_FIELDS {
            let mut input = json!({"title":"Task"}).as_object().unwrap().clone();
            input.insert((*field).into(), Value::Null);
            assert!(
                operation("mindwtr_add_task", &input).is_err(),
                "create {field}"
            );
            if *field == "attachments" {
                continue;
            }
            let input = json!({"id":"task",*field:Value::Null});
            let result = operation("mindwtr_update_task", input.as_object().unwrap());
            if matches!(
                *field,
                "title"
                    | "status"
                    | "showFutureRecurrence"
                    | "isFocusedToday"
                    | "suppressMindwtrReminders"
            ) {
                assert!(result.is_err(), "update {field}");
            } else {
                let LocalOperation::PatchTask { body, .. } =
                    result.unwrap_or_else(|_| panic!("update {field}"))
                else {
                    panic!()
                };
                assert_eq!(
                    body[*field],
                    if matches!(*field, "tags" | "contexts") {
                        json!([])
                    } else {
                        Value::Null
                    }
                );
            }
        }
        assert!(operation(
            "mindwtr_add_project",
            json!({"title":"P","areaId":null}).as_object().unwrap()
        )
        .is_ok());
        assert!(operation(
            "mindwtr_add_project",
            json!({"title":"P","color":null}).as_object().unwrap()
        )
        .is_err());
        for unsupported in ["all", "done", "archived"] {
            assert!(operation(
                "mindwtr_update_task",
                json!({"id":"task","status":unsupported})
                    .as_object()
                    .unwrap()
            )
            .is_err());
        }
    }

    #[test]
    fn mcp_tools_expose_view_section_ids_and_preserve_checklist_on_repeat() {
        let all_tools = tools();
        for tool_name in ["mindwtr_add_task", "mindwtr_update_task"] {
            let tool = all_tools
                .iter()
                .find(|entry| entry["name"].as_str() == Some(tool_name))
                .unwrap();
            let props = &tool["inputSchema"]["properties"];
            assert!(props.get("viewSectionIds").is_some(), "{tool_name}");
            let recurrence_schema = if tool_name == "mindwtr_update_task" {
                &props["recurrence"]["anyOf"][0]
            } else {
                &props["recurrence"]
            };
            assert_eq!(
                recurrence_schema["anyOf"][1]["properties"]["preserveChecklistOnRepeat"]["type"],
                json!("boolean")
            );
        }
        assert!(operation(
            "mindwtr_add_task",
            json!({
                "title": "Routine",
                "viewSectionIds": {"someday": "sec-1"},
                "recurrence": {"rule": "weekly", "preserveChecklistOnRepeat": true}
            })
            .as_object()
            .unwrap()
        )
        .is_ok());
        assert!(operation(
            "mindwtr_update_task",
            json!({
                "id": "task-1",
                "viewSectionIds": {"someday": "sec-2"},
                "recurrence": {"rule": "daily", "preserveChecklistOnRepeat": false}
            })
            .as_object()
            .unwrap()
        )
        .is_ok());
        assert!(operation(
            "mindwtr_add_task",
            json!({"title": "Bad", "viewSectionIds": {"someday": "   "}})
                .as_object()
                .unwrap()
        )
        .is_err());
    }
}
