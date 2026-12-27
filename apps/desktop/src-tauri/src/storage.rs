use rusqlite::{
    params, params_from_iter, Connection, OptionalExtension, ToSql, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::path::BaseDirectory;
use tauri::Manager;
use time::OffsetDateTime;
use unicode_normalization::UnicodeNormalization;

use crate::config::write_config_files;
use crate::merged_row::{change_time_after, settle_merged_row, text_revision};
use crate::stale_task_merge::{
    is_edit_of_an_outdated_row, is_sync_edit_racing_an_outside_edit, merge_outdated_task_edit,
    merge_sync_edit_with_outside_edit, SyncFieldMergeTally,
};
use crate::sync::is_icloud_evicted;
use crate::{
    AppConfigToml, LegacyAppConfigJson, APP_NAME, CONFIG_FILE_NAME, DATA_FILE_NAME, DB_FILE_NAME,
    SECRETS_FILE_NAME,
};

const PORTABLE_MARKER_FILE_NAME: &str = "portable.txt";
const PORTABLE_PROFILE_DIR_NAME: &str = "profile";
const PORTABLE_CONFIG_DIR_NAME: &str = "config";
const PORTABLE_DATA_DIR_NAME: &str = "data";
const PORTABLE_WEBVIEW_DIR_NAME: &str = "webview";
const SEARCH_RESULT_LIMIT: usize = 200;
const SEARCH_RESULT_QUERY_LIMIT: i64 = (SEARCH_RESULT_LIMIT as i64) + 1;
const ORPHAN_SECTION_TOMBSTONES_TABLE: &str = "orphan_section_tombstones";
const SNAPSHOT_DIR_NAME: &str = "snapshots";
const SNAPSHOT_RETENTION_MAX_COUNT: usize = 5;
const SNAPSHOT_RETENTION_MAX_AGE_SECS: u64 = 7 * 24 * 60 * 60;
const SNAPSHOT_RETENTION_RECENT_COUNT: usize = 2;
const SQLITE_BUSY_TIMEOUT_MS: u64 = 5_000;
const STORAGE_RETRY_ATTEMPTS: usize = 4;
const STORAGE_RETRY_BASE_DELAY_MS: u64 = 120;

const STORAGE_SCHEMA_VERSION: i64 = 21;
const STORAGE_SCHEMA_STATE_TABLE: &str = "storage_schema_state";

const FTS_TRIGGER_MIGRATION_VERSION: i64 = 5;
const TASK_ROW_UPSERT_SQL: &str = "INSERT INTO tasks (id, title, status, priority, energyLevel, assignedTo, taskMode, startTime, relativeStartOffset, dueDate, recurrence, showFutureRecurrence, pushCount, tags, contexts, checklist, description, textDirection, attachments, location, projectId, sectionId, viewSectionIds, areaId, orderNum, boardOrder, focusOrder, isFocusedToday, timeEstimate, suppressMindwtrReminders, repeatReminderMinutes, reviewAt, completedAt, cancelledAt, statusBeforeProjectArchive, completedAtBeforeProjectArchive, isFocusedTodayBeforeProjectArchive, projectArchivedAt, rev, revBy, createdAt, updatedAt, deletedAt, purgedAt, timeSpentMinutes, archivedAt, reminderPolicy, dueReminderLeadMinutes, startReminderLeadMinutes, waitingSince) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43, ?44, ?45, ?46, ?47, ?48, ?49, ?50) ON CONFLICT(id) DO UPDATE SET title = excluded.title, status = excluded.status, priority = excluded.priority, energyLevel = excluded.energyLevel, assignedTo = excluded.assignedTo, taskMode = excluded.taskMode, startTime = excluded.startTime, relativeStartOffset = excluded.relativeStartOffset, dueDate = excluded.dueDate, recurrence = excluded.recurrence, showFutureRecurrence = excluded.showFutureRecurrence, pushCount = excluded.pushCount, tags = excluded.tags, contexts = excluded.contexts, checklist = excluded.checklist, description = excluded.description, textDirection = excluded.textDirection, attachments = excluded.attachments, location = excluded.location, projectId = excluded.projectId, sectionId = excluded.sectionId, viewSectionIds = excluded.viewSectionIds, areaId = excluded.areaId, orderNum = excluded.orderNum, boardOrder = excluded.boardOrder, focusOrder = excluded.focusOrder, isFocusedToday = excluded.isFocusedToday, timeEstimate = excluded.timeEstimate, suppressMindwtrReminders = excluded.suppressMindwtrReminders, repeatReminderMinutes = excluded.repeatReminderMinutes, reviewAt = excluded.reviewAt, completedAt = excluded.completedAt, cancelledAt = excluded.cancelledAt, statusBeforeProjectArchive = excluded.statusBeforeProjectArchive, completedAtBeforeProjectArchive = excluded.completedAtBeforeProjectArchive, isFocusedTodayBeforeProjectArchive = excluded.isFocusedTodayBeforeProjectArchive, projectArchivedAt = excluded.projectArchivedAt, rev = excluded.rev, revBy = excluded.revBy, createdAt = excluded.createdAt, updatedAt = excluded.updatedAt, deletedAt = excluded.deletedAt, purgedAt = excluded.purgedAt, timeSpentMinutes = excluded.timeSpentMinutes, archivedAt = excluded.archivedAt, reminderPolicy = excluded.reminderPolicy, dueReminderLeadMinutes = excluded.dueReminderLeadMinutes, startReminderLeadMinutes = excluded.startReminderLeadMinutes, waitingSince = excluded.waitingSince";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SqliteFileIdentity {
    volume: u64,
    file: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SqliteWarmState {
    storage_version: i64,
    schema_generation: i64,
    file_identity: Option<SqliteFileIdentity>,
}

static SQLITE_WARM_STATES: OnceLock<Mutex<HashMap<PathBuf, SqliteWarmState>>> = OnceLock::new();

const SQLITE_SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS local_api_create_receipts (
  credential_digest TEXT NOT NULL,
  operation TEXT NOT NULL,
  request_token TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (credential_digest, operation, request_token)
);
CREATE INDEX IF NOT EXISTS idx_local_api_create_receipts_expiry ON local_api_create_receipts(expires_at);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT,
  energyLevel TEXT,
  assignedTo TEXT,
  taskMode TEXT,
  startTime TEXT,
  relativeStartOffset TEXT,
  dueDate TEXT,
  recurrence TEXT,
  showFutureRecurrence INTEGER,
  pushCount INTEGER,
  tags TEXT,
  contexts TEXT,
  checklist TEXT,
  description TEXT,
  textDirection TEXT,
  attachments TEXT,
  location TEXT,
  projectId TEXT REFERENCES projects(id) ON DELETE SET NULL,
  sectionId TEXT REFERENCES sections(id) ON DELETE SET NULL,
  viewSectionIds TEXT,
  areaId TEXT REFERENCES areas(id) ON DELETE SET NULL,
  orderNum INTEGER,
  boardOrder INTEGER,
  focusOrder INTEGER,
  isFocusedToday INTEGER,
  timeEstimate TEXT,
  timeSpentMinutes INTEGER,
  suppressMindwtrReminders INTEGER,
  repeatReminderMinutes INTEGER,
  reviewAt TEXT,
  completedAt TEXT,
  cancelledAt TEXT,
  archivedAt TEXT,
  waitingSince TEXT,
  statusBeforeProjectArchive TEXT,
  completedAtBeforeProjectArchive TEXT,
  isFocusedTodayBeforeProjectArchive INTEGER,
  projectArchivedAt TEXT,
  rev INTEGER,
  revBy TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  purgedAt TEXT,
  reminderPolicy TEXT,
  dueReminderLeadMinutes INTEGER,
  startReminderLeadMinutes INTEGER
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  color TEXT NOT NULL,
  colorOverride TEXT,
  calendarReference TEXT,
  orderNum INTEGER,
  tagIds TEXT,
  isSequential INTEGER,
  sequentialScope TEXT,
  perSectionFlow INTEGER,
  taskSortBy TEXT,
  isFocused INTEGER,
  supportNotes TEXT,
  attachments TEXT,
  dueDate TEXT,
  reviewAt TEXT,
  areaId TEXT REFERENCES areas(id) ON DELETE SET NULL,
  areaTitle TEXT,
  rev INTEGER,
  revBy TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  purgedAt TEXT,
  startDate TEXT,
  cancelledAt TEXT,
  archivedAt TEXT,
  viewSectionIds TEXT,
  repeatAfterCount INTEGER,
  repeatAfterUnit TEXT
);

CREATE TABLE IF NOT EXISTS areas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  icon TEXT,
  orderNum INTEGER NOT NULL,
  deletedAt TEXT,
  deletedAtBeforeProjectArchive TEXT,
  projectArchivedAt TEXT,
  rev INTEGER,
  revBy TEXT,
  createdAt TEXT,
  updatedAt TEXT
);

CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  orderNum INTEGER,
  isCollapsed INTEGER,
  isSequential INTEGER,
  rev INTEGER,
  revBy TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  deletedAtBeforeProjectArchive TEXT,
  projectArchivedAt TEXT
);

CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT,
  referenceLink TEXT,
  rev INTEGER,
  revBy TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);

CREATE INDEX IF NOT EXISTS idx_people_updated_at ON people(updatedAt);
CREATE INDEX IF NOT EXISTS idx_people_deleted_at ON people(deletedAt);
CREATE INDEX IF NOT EXISTS idx_people_updatedAt_rev ON people(updatedAt, rev);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_sync (
  task_id TEXT NOT NULL,
  calendar_event_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  last_synced_at TEXT NOT NULL,
  PRIMARY KEY (task_id, platform)
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY
);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (1);

CREATE TABLE IF NOT EXISTS storage_schema_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  storage_version INTEGER NOT NULL,
  schema_generation INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
  id UNINDEXED,
  title,
  description,
  tags,
  contexts,
  checklist,
  location,
  assignedTo,
  content=''
);

CREATE VIRTUAL TABLE IF NOT EXISTS projects_fts USING fts5(
  id UNINDEXED,
  title,
  supportNotes,
  tagIds,
  areaTitle,
  content=''
);

CREATE TRIGGER IF NOT EXISTS tasks_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
  VALUES (new.rowid, new.title, coalesce(new.description, ''), coalesce(new.tags, ''), coalesce(new.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(new.checklist)), ''), coalesce(new.location, ''), coalesce(new.assignedTo, ''));
END;

CREATE TRIGGER IF NOT EXISTS tasks_ad AFTER DELETE ON tasks BEGIN
  INSERT INTO tasks_fts (tasks_fts, rowid, title, description, tags, contexts, checklist, location, assignedTo)
  VALUES ('delete', old.rowid, old.title, coalesce(old.description, ''), coalesce(old.tags, ''), coalesce(old.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(old.checklist)), ''), coalesce(old.location, ''), coalesce(old.assignedTo, ''));
END;

CREATE TRIGGER IF NOT EXISTS tasks_au AFTER UPDATE ON tasks BEGIN
  INSERT INTO tasks_fts (tasks_fts, rowid, title, description, tags, contexts, checklist, location, assignedTo)
  VALUES ('delete', old.rowid, old.title, coalesce(old.description, ''), coalesce(old.tags, ''), coalesce(old.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(old.checklist)), ''), coalesce(old.location, ''), coalesce(old.assignedTo, ''));
  INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
  VALUES (new.rowid, new.title, coalesce(new.description, ''), coalesce(new.tags, ''), coalesce(new.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(new.checklist)), ''), coalesce(new.location, ''), coalesce(new.assignedTo, ''));
END;

CREATE TRIGGER IF NOT EXISTS projects_ai AFTER INSERT ON projects BEGIN
  INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
  VALUES (new.rowid, new.title, coalesce(new.supportNotes, ''), coalesce(new.tagIds, ''), coalesce(new.areaTitle, ''));
END;

CREATE TRIGGER IF NOT EXISTS projects_ad AFTER DELETE ON projects BEGIN
  INSERT INTO projects_fts (projects_fts, rowid, title, supportNotes, tagIds, areaTitle)
  VALUES ('delete', old.rowid, old.title, coalesce(old.supportNotes, ''), coalesce(old.tagIds, ''), coalesce(old.areaTitle, ''));
END;

CREATE TRIGGER IF NOT EXISTS projects_au AFTER UPDATE ON projects BEGIN
  INSERT INTO projects_fts (projects_fts, rowid, title, supportNotes, tagIds, areaTitle)
  VALUES ('delete', old.rowid, old.title, coalesce(old.supportNotes, ''), coalesce(old.tagIds, ''), coalesce(old.areaTitle, ''));
  INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
  VALUES (new.rowid, new.title, coalesce(new.supportNotes, ''), coalesce(new.tagIds, ''), coalesce(new.areaTitle, ''));
END;

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_projectId ON tasks(projectId);
CREATE INDEX IF NOT EXISTS idx_tasks_deletedAt ON tasks(deletedAt);
CREATE INDEX IF NOT EXISTS idx_tasks_dueDate ON tasks(dueDate);
CREATE INDEX IF NOT EXISTS idx_tasks_startTime ON tasks(startTime);
CREATE INDEX IF NOT EXISTS idx_tasks_reviewAt ON tasks(reviewAt);
CREATE INDEX IF NOT EXISTS idx_tasks_createdAt ON tasks(createdAt);
CREATE INDEX IF NOT EXISTS idx_tasks_updatedAt ON tasks(updatedAt);
CREATE INDEX IF NOT EXISTS idx_tasks_status_deletedAt ON tasks(status, deletedAt);
CREATE INDEX IF NOT EXISTS idx_tasks_project_status_deletedAt ON tasks(projectId, status, deletedAt);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_projects_areaId ON projects(areaId);
"#;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TaskQueryOptions {
    status: Option<String>,
    project_id: Option<String>,
    exclude_statuses: Option<Vec<String>>,
    include_deleted: Option<bool>,
    include_archived: Option<bool>,
    is_focused_today: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum StorageMode {
    Standard,
    Portable { profile_root: PathBuf },
}

fn portable_profile_root_for_exe_dir(exe_dir: &Path) -> PathBuf {
    exe_dir.join(PORTABLE_PROFILE_DIR_NAME)
}

fn detect_storage_mode_from_exe_dir(exe_dir: Option<&Path>) -> StorageMode {
    let Some(exe_dir) = exe_dir else {
        return StorageMode::Standard;
    };
    let marker_path = exe_dir.join(PORTABLE_MARKER_FILE_NAME);
    if marker_path.exists() {
        return StorageMode::Portable {
            profile_root: portable_profile_root_for_exe_dir(exe_dir),
        };
    }
    StorageMode::Standard
}

fn detect_storage_mode() -> StorageMode {
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    detect_storage_mode_from_exe_dir(exe_dir.as_deref())
}

pub(crate) fn is_portable_mode() -> bool {
    matches!(detect_storage_mode(), StorageMode::Portable { .. })
}

pub(crate) fn portable_webview_data_dir() -> Option<PathBuf> {
    if let StorageMode::Portable { profile_root } = detect_storage_mode() {
        return Some(profile_root.join(PORTABLE_WEBVIEW_DIR_NAME));
    }
    None
}

fn remove_dir_if_empty(path: &Path) -> bool {
    std::fs::remove_dir(path).is_ok()
}

pub(crate) fn cleanup_portable_os_config_dir(app: &tauri::AppHandle) {
    if !is_portable_mode() {
        return;
    }
    let Ok(os_config_dir) = app.path().app_config_dir() else {
        return;
    };
    remove_dir_if_empty(&os_config_dir);
}

fn os_config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(APP_NAME)
}

fn os_data_dir() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(APP_NAME)
}

fn standard_dirs(app: Option<&tauri::AppHandle>) -> (PathBuf, PathBuf) {
    let (config_dir, data_dir) = match app {
        Some(app) => (
            app.path()
                .resolve(APP_NAME, BaseDirectory::Config)
                .unwrap_or_else(|_| os_config_dir()),
            app.path()
                .resolve(APP_NAME, BaseDirectory::Data)
                .unwrap_or_else(|_| os_data_dir()),
        ),
        None => (os_config_dir(), os_data_dir()),
    };
    crate::storage_layout::standard_dirs(config_dir, data_dir)
}

pub(crate) fn device_dirs_for_startup() -> (PathBuf, PathBuf) {
    if let StorageMode::Portable { profile_root } = detect_storage_mode() {
        return (
            profile_root.join(PORTABLE_CONFIG_DIR_NAME),
            profile_root.join(PORTABLE_DATA_DIR_NAME),
        );
    }
    standard_dirs(None)
}

pub(crate) fn get_device_config_dir_for_startup() -> PathBuf {
    device_dirs_for_startup().0
}

pub(crate) fn get_device_config_path_for_startup() -> PathBuf {
    get_device_config_dir_for_startup().join(CONFIG_FILE_NAME)
}

pub(crate) fn get_device_config_dir(app: &tauri::AppHandle) -> PathBuf {
    if let StorageMode::Portable { profile_root } = detect_storage_mode() {
        return profile_root.join(PORTABLE_CONFIG_DIR_NAME);
    }
    standard_dirs(Some(app)).0
}

pub(crate) fn get_device_data_dir(app: &tauri::AppHandle) -> PathBuf {
    if let StorageMode::Portable { profile_root } = detect_storage_mode() {
        return profile_root.join(PORTABLE_DATA_DIR_NAME);
    }
    standard_dirs(Some(app)).1
}

pub(crate) fn get_config_dir(app: &tauri::AppHandle) -> PathBuf {
    crate::workspaces::workspace_dir(
        &get_device_config_dir(app),
        crate::workspaces::active_workspace_id(),
    )
}

pub(crate) fn get_data_dir(app: &tauri::AppHandle) -> PathBuf {
    crate::workspaces::workspace_dir(
        &get_device_data_dir(app),
        crate::workspaces::active_workspace_id(),
    )
}

pub(crate) fn get_config_path(app: &tauri::AppHandle) -> PathBuf {
    get_config_dir(app).join(CONFIG_FILE_NAME)
}

pub(crate) fn get_secrets_path(app: &tauri::AppHandle) -> PathBuf {
    get_config_dir(app).join(SECRETS_FILE_NAME)
}

pub(crate) fn get_data_path(app: &tauri::AppHandle) -> PathBuf {
    get_data_dir(app).join(DATA_FILE_NAME)
}

pub(crate) fn get_db_path(app: &tauri::AppHandle) -> PathBuf {
    get_data_dir(app).join(DB_FILE_NAME)
}

fn sqlite_schema_generation(conn: &Connection) -> Result<i64, String> {
    conn.query_row("PRAGMA schema_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())
}

fn stored_sqlite_schema_state(conn: &Connection) -> Result<Option<SqliteWarmState>, String> {
    if !sqlite_table_exists(conn, STORAGE_SCHEMA_STATE_TABLE)? {
        return Ok(None);
    }
    conn.query_row(
        "SELECT storage_version, schema_generation FROM storage_schema_state WHERE id = 1",
        [],
        |row| {
            Ok(SqliteWarmState {
                storage_version: row.get(0)?,
                schema_generation: row.get(1)?,
                file_identity: None,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn sqlite_schema_state_is_current(
    conn: &Connection,
    schema_generation: i64,
) -> Result<bool, String> {
    let version_matches = stored_sqlite_schema_state(conn)?.is_some_and(|state| {
        state.storage_version == STORAGE_SCHEMA_VERSION
            && state.schema_generation == schema_generation
    });
    Ok(version_matches
        && has_column(conn, "tasks", "archivedAt")?
        && has_column(conn, "projects", "archivedAt")?)
}

fn record_sqlite_schema_state(conn: &Connection, schema_generation: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO storage_schema_state (id, storage_version, schema_generation)
         VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
           storage_version = excluded.storage_version,
           schema_generation = excluded.schema_generation",
        params![STORAGE_SCHEMA_VERSION, schema_generation],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn initialize_sqlite_schema(conn: &mut Connection) -> Result<i64, String> {
    conn.execute_batch("PRAGMA journal_mode = WAL;")
        .map_err(|e| e.to_string())?;
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let current_generation = sqlite_schema_generation(&transaction)?;
        if sqlite_schema_state_is_current(&transaction, current_generation)? {
            return Ok((current_generation, false));
        }

        transaction
            .execute_batch(SQLITE_SCHEMA)
            .map_err(|e| e.to_string())?;
        drop_duplicate_task_indexes(&transaction)?;
        ensure_orphan_section_tombstones_schema(&transaction)?;
        ensure_column(&transaction, "tasks", "energyLevel", "TEXT")?;
        ensure_column(&transaction, "tasks", "assignedTo", "TEXT")?;
        ensure_column(&transaction, "tasks", "textDirection", "TEXT")?;
        ensure_column(&transaction, "tasks", "relativeStartOffset", "TEXT")?;
        ensure_column(&transaction, "tasks", "showFutureRecurrence", "INTEGER")?;
        ensure_column(&transaction, "tasks", "suppressMindwtrReminders", "INTEGER")?;
        ensure_column(&transaction, "tasks", "reminderPolicy", "TEXT")?;
        ensure_column(&transaction, "tasks", "repeatReminderMinutes", "INTEGER")?;
        ensure_column(&transaction, "tasks", "dueReminderLeadMinutes", "INTEGER")?;
        ensure_column(&transaction, "tasks", "startReminderLeadMinutes", "INTEGER")?;
        ensure_column(&transaction, "tasks", "timeSpentMinutes", "INTEGER")?;
        ensure_column(&transaction, "tasks", "cancelledAt", "TEXT")?;
        ensure_column(&transaction, "tasks", "archivedAt", "TEXT")?;
        ensure_column(&transaction, "tasks", "waitingSince", "TEXT")?;
        ensure_column(&transaction, "tasks", "statusBeforeProjectArchive", "TEXT")?;
        ensure_column(
            &transaction,
            "tasks",
            "completedAtBeforeProjectArchive",
            "TEXT",
        )?;
        ensure_column(
            &transaction,
            "tasks",
            "isFocusedTodayBeforeProjectArchive",
            "INTEGER",
        )?;
        ensure_column(&transaction, "tasks", "projectArchivedAt", "TEXT")?;
        ensure_column(
            &transaction,
            "sections",
            "deletedAtBeforeProjectArchive",
            "TEXT",
        )?;
        ensure_column(&transaction, "sections", "projectArchivedAt", "TEXT")?;
        ensure_column(
            &transaction,
            "areas",
            "deletedAtBeforeProjectArchive",
            "TEXT",
        )?;
        ensure_column(&transaction, "areas", "projectArchivedAt", "TEXT")?;
        ensure_tasks_purged_at_column(&transaction)?;
        ensure_tasks_order_column(&transaction)?;
        ensure_column(&transaction, "tasks", "boardOrder", "INTEGER")?;
        ensure_column(&transaction, "tasks", "focusOrder", "INTEGER")?;
        ensure_tasks_area_column(&transaction)?;
        ensure_tasks_section_column(&transaction)?;
        ensure_column(&transaction, "tasks", "viewSectionIds", "TEXT")?;
        ensure_tasks_organization_indexes(&transaction)?;
        ensure_projects_order_column(&transaction)?;
        ensure_column(&transaction, "projects", "sequentialScope", "TEXT")?;
        ensure_column(&transaction, "projects", "taskSortBy", "TEXT")?;
        ensure_column(&transaction, "projects", "colorOverride", "TEXT")?;
        ensure_column(&transaction, "projects", "perSectionFlow", "INTEGER")?;
        ensure_column(&transaction, "sections", "isSequential", "INTEGER")?;
        ensure_projects_due_date_column(&transaction)?;
        ensure_column(&transaction, "projects", "startDate", "TEXT")?;
        ensure_column(&transaction, "projects", "cancelledAt", "TEXT")?;
        ensure_column(&transaction, "projects", "archivedAt", "TEXT")?;
        ensure_column(&transaction, "projects", "viewSectionIds", "TEXT")?;
        ensure_column(&transaction, "projects", "calendarReference", "TEXT")?;
        let migrated_repeat_interval = migrate_project_repeat_interval(&transaction)?;
        ensure_projects_purged_at_column(&transaction)?;
        ensure_projects_area_order_index(&transaction)?;
        ensure_sync_revision_columns(&transaction)?;
        ensure_fts_ready_in_transaction(&transaction)?;
        ensure_calendar_sync_schema(&transaction)?;

        let schema_generation = sqlite_schema_generation(&transaction)?;
        record_sqlite_schema_state(&transaction, schema_generation)?;
        Ok((schema_generation, migrated_repeat_interval))
    })();

    match result {
        Ok((schema_generation, migrated_repeat_interval)) => {
            transaction.commit().map_err(|e| e.to_string())?;
            if migrated_repeat_interval {
                log::info!("Desktop project repeat interval migration completed extra.releaseCheck=v1.3.10/project-repeat-interval-migration outcome=migrated");
            }
            Ok(schema_generation)
        }
        Err(error) => {
            transaction.rollback().map_err(|rollback_error| {
                format!("{error}; schema initialization rollback failed: {rollback_error}")
            })?;
            Err(error)
        }
    }
}

fn configure_sqlite_connection(conn: &Connection) -> Result<(), String> {
    conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;")
        .map_err(|e| e.to_string())
}

fn resolved_sqlite_path(db_path: &Path) -> PathBuf {
    fs::canonicalize(db_path).unwrap_or_else(|_| db_path.to_path_buf())
}

#[cfg(unix)]
fn storage_file_identity(path: &Path) -> Option<SqliteFileIdentity> {
    use std::os::unix::fs::MetadataExt;

    let metadata = fs::metadata(path).ok()?;
    Some(SqliteFileIdentity {
        volume: metadata.dev(),
        file: metadata.ino(),
    })
}

#[cfg(windows)]
fn storage_file_identity(path: &Path) -> Option<SqliteFileIdentity> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let file = File::open(path).ok()?;
    let mut metadata = BY_HANDLE_FILE_INFORMATION::default();

    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut metadata) } == 0 {
        return None;
    }
    Some(SqliteFileIdentity {
        volume: u64::from(metadata.dwVolumeSerialNumber),
        file: (u64::from(metadata.nFileIndexHigh) << 32) | u64::from(metadata.nFileIndexLow),
    })
}

#[cfg(not(any(unix, windows)))]
fn storage_file_identity(_path: &Path) -> Option<SqliteFileIdentity> {
    None
}

fn ensure_sqlite_initialized(
    conn: &mut Connection,
    db_path: &Path,
    file_identity: Option<SqliteFileIdentity>,
) -> Result<(), String> {
    let resolved_path = resolved_sqlite_path(db_path);
    let warm_states = SQLITE_WARM_STATES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut warm_states = warm_states
        .lock()
        .map_err(|_| "SQLite initialization state lock was poisoned".to_string())?;
    let schema_generation = sqlite_schema_generation(conn)?;
    let warm_state_matches = warm_states.get(&resolved_path).is_some_and(|state| {
        state.storage_version == STORAGE_SCHEMA_VERSION
            && state.schema_generation == schema_generation
            && state.file_identity.is_some()
            && state.file_identity == file_identity
    });
    if warm_state_matches && sqlite_schema_state_is_current(conn, schema_generation)? {
        return Ok(());
    }
    if !warm_state_matches && sqlite_schema_state_is_current(conn, schema_generation)? {
        warm_states.insert(
            resolved_path,
            SqliteWarmState {
                storage_version: STORAGE_SCHEMA_VERSION,
                schema_generation,
                file_identity,
            },
        );
        return Ok(());
    }

    let schema_generation = initialize_sqlite_schema(conn)?;
    warm_states.insert(
        resolved_path,
        SqliteWarmState {
            storage_version: STORAGE_SCHEMA_VERSION,
            schema_generation,
            file_identity,
        },
    );
    Ok(())
}

fn open_sqlite_path(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let identity_before_open = storage_file_identity(db_path);
    let mut conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    let identity_after_open = storage_file_identity(db_path);
    let stable_file_identity = if identity_before_open == identity_after_open {
        identity_after_open
    } else {
        None
    };
    configure_sqlite_connection(&conn)?;
    ensure_sqlite_initialized(&mut conn, db_path, stable_file_identity)?;
    Ok(conn)
}

pub(crate) fn open_sqlite(app: &tauri::AppHandle) -> Result<Connection, String> {
    open_sqlite_path(&get_db_path(app))
}

fn json_number_from_f64(value: f64) -> Option<Value> {
    if !value.is_finite() {
        return None;
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return Some(Value::Number((value as i64).into()));
    }
    serde_json::Number::from_f64(value).map(Value::Number)
}

fn normalize_project_task_sort_by(value: Option<&str>) -> Option<&str> {
    match value {
        Some(value)
            if matches!(
                value,
                "due"
                    | "start"
                    | "review"
                    | "title"
                    | "created"
                    | "created-desc"
                    | "priority"
                    | "timeEstimate"
                    | "completed"
            ) =>
        {
            Some(value)
        }
        _ => None,
    }
}

fn is_retryable_storage_error(message: &str) -> bool {
    let normalized = message.to_ascii_lowercase();

    normalized.contains("is locked")
        || normalized.contains("database is busy")
        || normalized.contains("resource busy")
        || normalized.contains("temporarily unavailable")
}

static DATABASE_DAMAGED_AT_LAST_LOAD: AtomicBool = AtomicBool::new(false);

fn is_damaged_database_error(message: &str) -> bool {
    [
        "file is not a database",
        "database disk image is malformed",
        "malformed database schema",
    ]
    .iter()
    .any(|damage| message.contains(damage))
}

fn record_load_error(error: String) -> String {
    if is_damaged_database_error(&error) {
        DATABASE_DAMAGED_AT_LAST_LOAD.store(true, Ordering::SeqCst);
    }
    error
}

#[tauri::command]
pub(crate) fn is_database_damaged() -> bool {
    DATABASE_DAMAGED_AT_LAST_LOAD.load(Ordering::SeqCst)
}

fn data_json_backup_path(data_path: &Path) -> PathBuf {
    data_path.with_extension("json.bak")
}

fn data_json_publication_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn lock_data_json_publication() -> std::sync::MutexGuard<'static, ()> {
    data_json_publication_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn snapshot_operation_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn lock_snapshot_operation() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    snapshot_operation_lock()
        .lock()
        .map_err(|error| format!("Failed to lock snapshot operation: {error}"))
}

fn sync_parent_directory(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        let parent = path
            .parent()
            .ok_or_else(|| "Failed to resolve parent directory".to_string())?;
        File::open(parent)
            .and_then(|directory| directory.sync_all())
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn cleanup_stale_data_json_backup_unlocked(data_path: &Path) -> Result<(), String> {
    cleanup_stale_data_json_backup_for_platform(data_path, cfg!(windows))
}

fn cleanup_stale_data_json_backup_for_platform(
    data_path: &Path,
    use_backup_replacement: bool,
) -> Result<(), String> {
    if !use_backup_replacement {
        return Ok(());
    }
    let backup_path = data_json_backup_path(data_path);
    if !backup_path.exists() {
        return Ok(());
    }
    if data_path.exists() {
        fs::remove_file(&backup_path)
            .map_err(|e| format!("Failed to remove stale backup file: {e}"))?;
        return Ok(());
    }
    fs::rename(&backup_path, data_path)
        .map_err(|e| format!("Failed to restore data file from backup: {e}"))?;
    Ok(())
}

fn replace_data_json_with_backup<R, D>(
    replacement_path: &Path,
    data_path: &Path,
    backup_path: &Path,
    mut rename: R,
    mut remove: D,
) -> Result<(), String>
where
    R: FnMut(&Path, &Path) -> io::Result<()>,
    D: FnMut(&Path) -> io::Result<()>,
{
    rename(data_path, backup_path).map_err(|e| e.to_string())?;
    match rename(replacement_path, data_path) {
        Ok(()) => {
            let _ = remove(backup_path);
            Ok(())
        }
        Err(rename_error) => {
            let restore_error = rename(backup_path, data_path).err();
            match restore_error {
                Some(error) => Err(format!(
                    "Failed to replace data file: {rename_error}; original data kept at {} but restore also failed: {error}",
                    backup_path.display()
                )),
                None => Err(format!("Failed to replace data file: {rename_error}")),
            }
        }
    }
}

fn cleanup_stale_data_json_backup(data_path: &Path) -> Result<(), String> {
    let _publication_guard = lock_data_json_publication();
    cleanup_stale_data_json_backup_unlocked(data_path)
}

fn write_data_json_file(data_path: &Path, data: &Value) -> Result<(), String> {
    let _publication_guard = lock_data_json_publication();
    if let Some(parent) = data_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    cleanup_stale_data_json_backup_unlocked(data_path)?;
    let backup_path = data_json_backup_path(data_path);
    let content = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    let parent = data_path
        .parent()
        .ok_or_else(|| "Failed to resolve data.json parent directory".to_string())?;
    let mut temp_file = tempfile::Builder::new()
        .prefix(".mindwtr-data-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?;
    temp_file
        .write_all(content.as_bytes())
        .and_then(|_| temp_file.as_file().sync_all())
        .map_err(|e| e.to_string())?;

    let temp_path = temp_file.into_temp_path();

    if cfg!(windows) && data_path.exists() {
        replace_data_json_with_backup(
            &temp_path,
            data_path,
            &backup_path,
            |from, to| fs::rename(from, to),
            |path| fs::remove_file(path),
        )?;
        sync_parent_directory(data_path)?;
        return Ok(());
    }

    fs::rename(&temp_path, data_path).map_err(|e| e.to_string())?;
    sync_parent_directory(data_path)?;
    Ok(())
}

fn write_initial_data_json_file(data_path: &Path, data: &Value) -> Result<bool, String> {
    let _publication_guard = lock_data_json_publication();
    let parent = data_path
        .parent()
        .ok_or_else(|| "Failed to resolve data.json parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    cleanup_stale_data_json_backup_unlocked(data_path)?;

    if data_path.exists() {
        if read_json_with_retries(data_path, 1).is_ok() {
            return Ok(false);
        }

        let quarantine = tempfile::Builder::new()
            .prefix(".mindwtr-invalid-data-")
            .suffix(".tmp")
            .tempfile_in(parent)
            .map_err(|e| e.to_string())?
            .into_temp_path();
        fs::remove_file(&quarantine).map_err(|e| e.to_string())?;
        fs::rename(data_path, &quarantine).map_err(|e| e.to_string())?;
    }

    let content = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    let mut temp_file = tempfile::Builder::new()
        .prefix(".mindwtr-data-bootstrap-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?;
    temp_file
        .write_all(content.as_bytes())
        .and_then(|_| temp_file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    match temp_file.persist_noclobber(data_path) {
        Ok(_) => {
            sync_parent_directory(data_path)?;
            Ok(true)
        }
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error.error.to_string()),
    }
}

const ENTITY_TABLES: [&str; 5] = ["tasks", "projects", "sections", "areas", "people"];

const ENTITY_FOREIGN_KEY_CHILDREN: [(&str, &[(&str, &str)]); 3] = [
    ("sections", &[("tasks", "sectionId")]),
    (
        "projects",
        &[("tasks", "projectId"), ("sections", "projectId")],
    ),
    ("areas", &[("tasks", "areaId"), ("projects", "areaId")]),
];

fn count_incoming_entities(data: &Value) -> usize {
    ENTITY_TABLES
        .iter()
        .map(|key| {
            data.get(*key)
                .and_then(|value| value.as_array())
                .map(|entries| entries.len())
                .unwrap_or(0)
        })
        .sum()
}

fn sqlite_entity_count(conn: &Connection) -> Result<i64, String> {
    let mut total = 0i64;
    for table in ENTITY_TABLES {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        total += count;
    }
    if sqlite_table_exists(conn, ORPHAN_SECTION_TOMBSTONES_TABLE)? {
        total += conn
            .query_row(
                "SELECT COUNT(*) FROM orphan_section_tombstones",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(total)
}

fn refuse_empty_snapshot_overwrite(
    conn: &Connection,
    data: &Value,
    baseline_entities: Option<&Value>,
) -> Result<(), String> {
    if count_incoming_entities(data) == 0
        && baseline_entities.is_none()
        && sqlite_entity_count(conn)? > 0
    {
        return Err(
            "Refusing to overwrite existing data with an empty snapshot; local data left untouched"
                .to_string(),
        );
    }
    Ok(())
}

fn persist_data_snapshot(
    app: &tauri::AppHandle,
    data: &Value,
    baseline_entities: Option<&Value>,
) -> Result<Value, String> {
    ensure_data_file(app)?;
    let mut conn = open_sqlite(app)?;
    refuse_empty_snapshot_overwrite(&conn, data, baseline_entities)?;
    let (canonical, retained, kept_live) =
        merge_json_to_sqlite_with_retained_tasks(&mut conn, data, baseline_entities)?;
    for (table, count) in kept_live {
        let line = format!(
            "SQLite save kept live rows the snapshot omitted extra.releaseCheck=v1.3.3/desktop-kept-omitted-live-rows table={table} count={count}"
        );
        crate::logging::append_native_log_line(app, &line);
    }
    static REPORTED_APPEND_SNAPSHOT: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if retained > 0 && !REPORTED_APPEND_SNAPSHOT.swap(true, std::sync::atomic::Ordering::Relaxed) {
        crate::logging::append_native_log_line(app, &format!(
            "SQLite capture snapshot retained unchanged tasks extra.releaseCheck=v1.3.0/sqlite-snapshot-append count={retained}"
        ));
    }
    static REPORTED_CACHED_SNAPSHOT: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if retained == 0 && !REPORTED_CACHED_SNAPSHOT.swap(true, std::sync::atomic::Ordering::Relaxed) {
        let count = canonical
            .get("tasks")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);

        crate::logging::append_native_log_line(app, &format!(
            "SQLite snapshot committed with cached inserts extra.releaseCheck=v1.3.0/sqlite-snapshot-statements count={count}"
        ));
    }

    Ok(refresh_data_json_from_sqlite(&conn, &get_data_path(app)).unwrap_or(canonical))
}

fn persist_data_snapshot_exact(
    app: &tauri::AppHandle,
    data: &Value,
    expected_data: Option<&Value>,
) -> Result<Value, String> {
    ensure_data_file(app)?;
    let mut conn = open_sqlite(app)?;
    let canonical = replace_json_in_sqlite_if_unchanged(&mut conn, data, expected_data)?;
    Ok(refresh_data_json_from_sqlite(&conn, &get_data_path(app)).unwrap_or(canonical))
}

fn refresh_data_json_from_sqlite(conn: &Connection, data_path: &Path) -> Option<Value> {
    match stable_sqlite_snapshot_with_version(conn) {
        Ok((canonical, data_version)) => Some(publish_task_data_json(
            conn,
            data_path,
            canonical,
            data_version,
        )),
        Err(error) => {
            log::warn!(
                "SQLite save committed but canonical data.json snapshot could not be read: {error}"
            );
            None
        }
    }
}

fn write_data_json_best_effort(data_path: &Path, canonical: &Value) {
    if let Err(error) = write_data_json_file(data_path, canonical) {
        log::warn!("SQLite save committed but data.json refresh failed: {error}");
    }
}

fn with_sqlite_read_transaction<T, F>(
    conn: &Connection,
    lock_writers: bool,
    read: F,
) -> Result<T, String>
where
    F: FnOnce(&Connection) -> Result<T, String>,
{
    conn.execute_batch(if lock_writers {
        "BEGIN IMMEDIATE"
    } else {
        "BEGIN"
    })
    .map_err(|e| e.to_string())?;
    let result = read(conn);
    match result {
        Ok(value) => {
            if let Err(error) = conn.execute_batch("COMMIT") {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error.to_string());
            }
            Ok(value)
        }
        Err(error) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

fn read_sqlite_snapshot(conn: &Connection) -> Result<Value, String> {
    with_sqlite_read_transaction(conn, false, read_sqlite_data)
}

fn attachment_ownership_rows(conn: &Connection) -> Result<Vec<(String, Option<String>)>, String> {
    let mut statement = conn.prepare(
        "SELECT attachments, purgedAt FROM (
            SELECT 0 AS table_order, id, attachments, purgedAt FROM tasks WHERE attachments IS NOT NULL
            UNION ALL
            SELECT 1 AS table_order, id, attachments, purgedAt FROM projects WHERE attachments IS NOT NULL
        ) ORDER BY table_order, id",
    ).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|error| error.to_string())
}

fn remove_unreferenced_attachment_in_database(
    database_path: &Path,
    managed_dir: &Path,
    path: &Path,
    attachment_id: &str,
) -> Result<bool, String> {
    let relative = path.strip_prefix(managed_dir).map_err(|_| {
        "Managed attachment cleanup requires a path in the active attachment directory"
    })?;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err("Invalid managed attachment cleanup path".into());
    }
    let database_identity = storage_file_identity(database_path)
        .ok_or("Canonical attachment cleanup database is unavailable")?;
    let conn =
        Connection::open_with_flags(database_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|error| error.to_string())?;
    configure_sqlite_connection(&conn)?;
    let resolved = match fs::canonicalize(path) {
        Ok(resolved) => resolved,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return with_sqlite_read_transaction(&conn, true, |_| {
                match fs::symlink_metadata(path) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
                    Err(error) => Err(error.to_string()),
                    Ok(_) => Ok(false),
                }
            });
        }
        Err(error) => return Err(error.to_string()),
    };
    let resolved_dir = fs::canonicalize(managed_dir).map_err(|error| error.to_string())?;
    if resolved == resolved_dir || !resolved.starts_with(resolved_dir) || !resolved.is_file() {
        return Err("Managed attachment cleanup target is outside the active attachment directory or is not a file".into());
    }
    let identity = storage_file_identity(&resolved)
        .ok_or("Could not identify managed attachment cleanup target")?;
    let ownership_rows = attachment_ownership_rows(&conn)?;
    let mut confirmed_tombstone = false;
    for (encoded, purged_at) in &ownership_rows {
        let attachments: Option<Vec<Value>> = serde_json::from_str(encoded)
            .map_err(|_| "Could not verify stored attachment ownership")?;
        for attachment in attachments.into_iter().flatten() {
            let id = attachment.get("id").and_then(Value::as_str);
            let uri = match attachment.get("uri") {
                Some(Value::String(uri)) if !uri.trim().is_empty() => uri.trim(),
                None | Some(Value::Null | Value::String(_)) => continue,
                _ => return Err("Could not verify stored attachment location".into()),
            };
            let normalized = uri.replace('\\', "/");
            let relative = normalized.strip_prefix("./").unwrap_or(&normalized);
            let managed_relative = relative.strip_prefix("attachments/");
            let managed_reference = managed_relative.map(|tail| managed_dir.join(tail));
            let reference = managed_reference
                .as_deref()
                .and_then(Path::to_str)
                .unwrap_or(uri);
            let Ok(reference) =
                crate::platform::normalize_open_path(reference, Some(managed_dir), id)
            else {
                let basename = normalized.rsplit('/').next().unwrap_or_default();
                let managed_spelling = normalized.to_ascii_lowercase();
                if (managed_relative.is_some()
                    || managed_spelling.contains("/attachments/")
                    || managed_spelling.starts_with("attachment:"))
                    && (Some(attachment_id) == id
                        || path
                            .file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.eq_ignore_ascii_case(basename)))
                {
                    return Ok(false);
                }
                continue;
            };
            if reference != resolved && storage_file_identity(&reference) != Some(identity) {
                continue;
            }
            let deleted_at = attachment.get("deletedAt").and_then(Value::as_str);
            if !purged_at.as_deref().is_some_and(|date| !date.is_empty())
                && !deleted_at.is_some_and(|date| !date.is_empty())
            {
                return Ok(false);
            }
            confirmed_tombstone |= id == Some(attachment_id);
        }
    }
    if !confirmed_tombstone {
        return Ok(false);
    }
    unlink_if_attachment_ownership_unchanged(
        &conn,
        database_path,
        path,
        database_identity,
        identity,
        &ownership_rows,
    )
}

fn unlink_if_attachment_ownership_unchanged(
    conn: &Connection,
    database_path: &Path,
    path: &Path,
    database_identity: SqliteFileIdentity,
    identity: SqliteFileIdentity,
    ownership_rows: &[(String, Option<String>)],
) -> Result<bool, String> {
    with_sqlite_read_transaction(conn, true, |conn| {
        if storage_file_identity(database_path) != Some(database_identity)
            || attachment_ownership_rows(conn)?.as_slice() != ownership_rows
            || storage_file_identity(path) != Some(identity)
        {
            return Ok(false);
        }
        match fs::remove_file(path) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
            Err(error) => Err(error.to_string()),
        }
    })
}

#[tauri::command]
pub(crate) async fn remove_unreferenced_managed_attachment(
    app: tauri::AppHandle,
    path: String,
    attachment_id: String,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if crate::sync_encryption::read_local_state(&app)?
            .is_some_and(|state| state.incomplete_transition.is_some())
        {
            return Ok(false);
        }
        let data_dir = get_data_dir(&app);
        let removed = remove_unreferenced_attachment_in_database(
            &data_dir.join(DB_FILE_NAME),
            &data_dir.join("attachments"),
            Path::new(&path),
            &attachment_id,
        )?;
        let outcome = if removed { "absent" } else { "retained" };
        log::info!("Desktop attachment ownership checked before local cleanup extra.releaseCheck=v1.3.10/desktop-attachment-cleanup-owner outcome={outcome}");
        Ok(removed)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn persist_data_snapshot_with_retries(
    app: &tauri::AppHandle,
    data: &Value,
    baseline_entities: Option<&Value>,
) -> Result<Value, String> {
    for attempt in 0..STORAGE_RETRY_ATTEMPTS {
        match persist_data_snapshot(app, data, baseline_entities) {
            Ok(canonical) => return Ok(canonical),
            Err(error) => {
                let can_retry =
                    is_retryable_storage_error(&error) && attempt + 1 < STORAGE_RETRY_ATTEMPTS;
                if can_retry {
                    let delay = STORAGE_RETRY_BASE_DELAY_MS * (attempt as u64 + 1);
                    std::thread::sleep(Duration::from_millis(delay));
                    continue;
                }
                return Err(error);
            }
        }
    }
    Err("Failed to save data".to_string())
}

fn persist_data_snapshot_exact_with_retries(
    app: &tauri::AppHandle,
    data: &Value,
    expected_data: Option<&Value>,
) -> Result<Value, String> {
    for attempt in 0..STORAGE_RETRY_ATTEMPTS {
        match persist_data_snapshot_exact(app, data, expected_data) {
            Ok(canonical) => return Ok(canonical),
            Err(error) => {
                let can_retry =
                    is_retryable_storage_error(&error) && attempt + 1 < STORAGE_RETRY_ATTEMPTS;
                if can_retry {
                    let delay = STORAGE_RETRY_BASE_DELAY_MS * (attempt as u64 + 1);
                    std::thread::sleep(Duration::from_millis(delay));
                    continue;
                }
                return Err(error);
            }
        }
    }
    Err("Failed to replace data".to_string())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let pragma = format!("PRAGMA table_info({})", table);
    let mut stmt = conn.prepare(&pragma).map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for col in columns {
        if col.map_err(|e| e.to_string())? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    column_sql: &str,
) -> Result<(), String> {
    if has_column(conn, table, column)? {
        return Ok(());
    }
    let statement = format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, column_sql);
    conn.execute(&statement, []).map_err(|e| e.to_string())?;
    Ok(())
}

fn sqlite_table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn ensure_orphan_section_tombstones_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS orphan_section_tombstones (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL
        )",
    )
    .map_err(|e| e.to_string())
}

fn ensure_sync_revision_columns(conn: &Connection) -> Result<(), String> {
    ensure_column(conn, "tasks", "rev", "INTEGER")?;
    ensure_column(conn, "tasks", "revBy", "TEXT")?;
    ensure_column(conn, "projects", "rev", "INTEGER")?;
    ensure_column(conn, "projects", "revBy", "TEXT")?;
    ensure_column(conn, "sections", "rev", "INTEGER")?;
    ensure_column(conn, "sections", "revBy", "TEXT")?;
    ensure_column(conn, "areas", "deletedAt", "TEXT")?;
    ensure_column(conn, "areas", "rev", "INTEGER")?;
    ensure_column(conn, "areas", "revBy", "TEXT")?;
    Ok(())
}

fn ensure_calendar_sync_schema(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS calendar_sync (
          task_id TEXT NOT NULL,
          calendar_event_id TEXT NOT NULL,
          calendar_id TEXT NOT NULL,
          platform TEXT NOT NULL,
          last_synced_at TEXT NOT NULL,
          PRIMARY KEY (task_id, platform)
        )",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_tasks_purged_at_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tasks)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "purgedAt" {
            return Ok(());
        }
    }
    conn.execute("ALTER TABLE tasks ADD COLUMN purgedAt TEXT", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_tasks_order_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tasks)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "orderNum" {
            return Ok(());
        }
    }
    conn.execute("ALTER TABLE tasks ADD COLUMN orderNum INTEGER", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_tasks_area_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tasks)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    let mut has_area = false;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "areaId" {
            has_area = true;
            break;
        }
    }
    if !has_area {
        conn.execute("ALTER TABLE tasks ADD COLUMN areaId TEXT", [])
            .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_tasks_area_id ON tasks(areaId)",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_tasks_section_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tasks)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    let mut has_section = false;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "sectionId" {
            has_section = true;
            break;
        }
    }
    if !has_section {
        conn.execute("ALTER TABLE tasks ADD COLUMN sectionId TEXT", [])
            .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_tasks_section_id ON tasks(sectionId)",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

const DUPLICATE_SNAKE_CASE_TASK_INDEXES: &[&str] = &[
    "idx_tasks_project_id",
    "idx_tasks_updated_at",
    "idx_tasks_deleted_at",
    "idx_tasks_due_date",
    "idx_tasks_start_time",
    "idx_tasks_review_at",
    "idx_tasks_created_at",
    "idx_tasks_status_deleted_at",
    "idx_tasks_project_status_deleted_at",
];

fn drop_duplicate_task_indexes(conn: &Connection) -> Result<(), String> {
    for name in DUPLICATE_SNAKE_CASE_TASK_INDEXES {
        conn.execute(&format!("DROP INDEX IF EXISTS {name}"), [])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_tasks_organization_indexes(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_tasks_energyLevel ON tasks(energyLevel)",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_tasks_assignedTo ON tasks(assignedTo)",
        [],
    )
    .map_err(|e| e.to_string())?;
    if has_column(conn, "tasks", "isFocusedToday")? {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tasks_focus_today ON tasks(isFocusedToday, status, deletedAt)",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_projects_order_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(projects)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "orderNum" {
            return Ok(());
        }
    }
    conn.execute("ALTER TABLE projects ADD COLUMN orderNum INTEGER", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_projects_due_date_column(conn: &Connection) -> Result<(), String> {
    ensure_column(conn, "projects", "dueDate", "TEXT")?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_projects_dueDate ON projects(dueDate)",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_projects_purged_at_column(conn: &Connection) -> Result<(), String> {
    ensure_column(conn, "projects", "purgedAt", "TEXT")
}

fn migrate_project_repeat_interval(conn: &Connection) -> Result<bool, String> {
    ensure_column(conn, "projects", "repeatAfterCount", "INTEGER")?;
    ensure_column(conn, "projects", "repeatAfterUnit", "TEXT")?;
    if !has_column(conn, "projects", "repeatAfterMonths")? {
        return Ok(false);
    }
    conn.execute_batch(
        "UPDATE projects SET repeatAfterCount = repeatAfterMonths, repeatAfterUnit = 'month'
         WHERE repeatAfterCount IS NULL AND repeatAfterUnit IS NULL
           AND typeof(repeatAfterMonths) = 'integer' AND repeatAfterMonths BETWEEN 1 AND 1200;
         ALTER TABLE projects DROP COLUMN repeatAfterMonths;",
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

fn ensure_projects_area_order_index(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(projects)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    let mut has_order = false;
    for col in columns {
        if col.map_err(|e| e.to_string())? == "orderNum" {
            has_order = true;
            break;
        }
    }
    if has_order {
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_projects_area_order ON projects(areaId, orderNum)",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_tasks_fts_schema(conn: &Connection) -> Result<bool, String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(tasks_fts)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    let mut has_checklist = false;
    let mut has_assigned_to = false;
    for column in columns {
        match column.map_err(|e| e.to_string())?.as_str() {
            "checklist" => has_checklist = true,
            "assignedTo" => has_assigned_to = true,
            _ => {}
        }
    }
    if has_checklist && has_assigned_to {
        return Ok(false);
    }

    conn.execute("DROP TRIGGER IF EXISTS tasks_ai", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS tasks_ad", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS tasks_au", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TABLE IF EXISTS tasks_fts", [])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
          id UNINDEXED,
          title,
          description,
          tags,
          contexts,
          checklist,
          location,
          assignedTo,
          content=''
        )",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

fn fts_triggers_are_current(conn: &Connection) -> Result<bool, String> {
    for name in [
        "tasks_ai",
        "tasks_ad",
        "tasks_au",
        "projects_ai",
        "projects_ad",
        "projects_au",
    ] {
        let sql = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?1",
                params![name],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(sql) = sql else {
            return Ok(false);
        };

        if name.starts_with("tasks_") && !sql.contains("assignedTo") {
            return Ok(false);
        }
    }
    Ok(true)
}

fn ensure_fts_triggers(conn: &Connection) -> Result<bool, String> {
    let migration_applied = conn
        .query_row(
            "SELECT 1 FROM schema_migrations WHERE version = ?1 LIMIT 1",
            params![FTS_TRIGGER_MIGRATION_VERSION],
            |_| Ok(()),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .is_some();
    if migration_applied && fts_triggers_are_current(conn)? {
        return Ok(false);
    }

    conn.execute("DROP TRIGGER IF EXISTS tasks_ai", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS tasks_ad", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS tasks_au", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS projects_ai", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS projects_ad", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DROP TRIGGER IF EXISTS projects_au", [])
        .map_err(|e| e.to_string())?;

    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS tasks_ai AFTER INSERT ON tasks BEGIN
          INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
          VALUES (new.rowid, new.title, coalesce(new.description, ''), coalesce(new.tags, ''), coalesce(new.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(new.checklist)), ''), coalesce(new.location, ''), coalesce(new.assignedTo, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS tasks_ad AFTER DELETE ON tasks BEGIN
          INSERT INTO tasks_fts (tasks_fts, rowid, title, description, tags, contexts, checklist, location, assignedTo)
          VALUES ('delete', old.rowid, old.title, coalesce(old.description, ''), coalesce(old.tags, ''), coalesce(old.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(old.checklist)), ''), coalesce(old.location, ''), coalesce(old.assignedTo, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS tasks_au AFTER UPDATE ON tasks BEGIN
          INSERT INTO tasks_fts (tasks_fts, rowid, title, description, tags, contexts, checklist, location, assignedTo)
          VALUES ('delete', old.rowid, old.title, coalesce(old.description, ''), coalesce(old.tags, ''), coalesce(old.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(old.checklist)), ''), coalesce(old.location, ''), coalesce(old.assignedTo, ''));
          INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
          VALUES (new.rowid, new.title, coalesce(new.description, ''), coalesce(new.tags, ''), coalesce(new.contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(new.checklist)), ''), coalesce(new.location, ''), coalesce(new.assignedTo, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS projects_ai AFTER INSERT ON projects BEGIN
          INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
          VALUES (new.rowid, new.title, coalesce(new.supportNotes, ''), coalesce(new.tagIds, ''), coalesce(new.areaTitle, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS projects_ad AFTER DELETE ON projects BEGIN
          INSERT INTO projects_fts (projects_fts, rowid, title, supportNotes, tagIds, areaTitle)
          VALUES ('delete', old.rowid, old.title, coalesce(old.supportNotes, ''), coalesce(old.tagIds, ''), coalesce(old.areaTitle, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS projects_au AFTER UPDATE ON projects BEGIN
          INSERT INTO projects_fts (projects_fts, rowid, title, supportNotes, tagIds, areaTitle)
          VALUES ('delete', old.rowid, old.title, coalesce(old.supportNotes, ''), coalesce(old.tagIds, ''), coalesce(old.areaTitle, ''));
          INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
          VALUES (new.rowid, new.title, coalesce(new.supportNotes, ''), coalesce(new.tagIds, ''), coalesce(new.areaTitle, ''));
        END",
        [],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version) VALUES (?1)",
        params![FTS_TRIGGER_MIGRATION_VERSION],
    )
    .map_err(|e| e.to_string())?;
    log::info!("Search index triggers installed extra.releaseCheck=v1.4.0/desktop-search-index-triggers version={FTS_TRIGGER_MIGRATION_VERSION}");
    Ok(true)
}

fn sqlite_has_any_data(conn: &Connection) -> Result<bool, String> {
    let task_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let project_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let area_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM areas", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let settings_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let orphan_section_count = if sqlite_table_exists(conn, ORPHAN_SECTION_TOMBSTONES_TABLE)? {
        conn.query_row(
            "SELECT COUNT(*) FROM orphan_section_tombstones",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|e| e.to_string())?
    } else {
        0
    };
    Ok(task_count > 0
        || project_count > 0
        || area_count > 0
        || settings_count > 0
        || orphan_section_count > 0)
}

fn ensure_fts_populated(conn: &Connection, force_rebuild: bool) -> Result<(), String> {
    let tasks_fts_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM tasks_fts", [], |row| row.get(0))
        .unwrap_or(0);
    let missing_tasks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM tasks WHERE rowid NOT IN (SELECT rowid FROM tasks_fts)",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let extra_tasks: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM tasks_fts WHERE rowid NOT IN (SELECT rowid FROM tasks)",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    if force_rebuild || tasks_fts_count == 0 || missing_tasks > 0 || extra_tasks > 0 {
        conn.execute("INSERT INTO tasks_fts(tasks_fts) VALUES('delete-all')", [])
            .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
             SELECT rowid, title, coalesce(description, ''), coalesce(tags, ''), coalesce(contexts, ''), coalesce((SELECT group_concat(json_extract(value, '$.title'), ' ') FROM json_each(tasks.checklist)), ''), coalesce(location, ''), coalesce(assignedTo, '') FROM tasks",
            [],
        )
        .map_err(|e| e.to_string())?;
    }

    let projects_fts_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM projects_fts", [], |row| row.get(0))
        .unwrap_or(0);
    let missing_projects: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM projects WHERE rowid NOT IN (SELECT rowid FROM projects_fts)",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let extra_projects: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM projects_fts WHERE rowid NOT IN (SELECT rowid FROM projects)",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    if force_rebuild || projects_fts_count == 0 || missing_projects > 0 || extra_projects > 0 {
        conn.execute(
            "INSERT INTO projects_fts(projects_fts) VALUES('delete-all')",
            [],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO projects_fts (rowid, title, supportNotes, tagIds, areaTitle)
             SELECT rowid, title, coalesce(supportNotes, ''), coalesce(tagIds, ''), coalesce(areaTitle, '') FROM projects",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ensure_fts_ready_in_transaction(conn: &Connection) -> Result<bool, String> {
    let schema_changed = ensure_tasks_fts_schema(conn)?;
    let triggers_changed = ensure_fts_triggers(conn)?;
    ensure_fts_populated(conn, schema_changed || triggers_changed)?;
    Ok(schema_changed || triggers_changed)
}

fn ensure_fts_ready(conn: &mut Connection) -> Result<bool, String> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let changed = ensure_fts_ready_in_transaction(&transaction)?;
        if changed && sqlite_table_exists(&transaction, STORAGE_SCHEMA_STATE_TABLE)? {
            let schema_generation = sqlite_schema_generation(&transaction)?;
            record_sqlite_schema_state(&transaction, schema_generation)?;
        }
        Ok(changed)
    })();

    match result {
        Ok(changed) => {
            transaction.commit().map_err(|e| e.to_string())?;
            Ok(changed)
        }
        Err(error) => {
            transaction.rollback().map_err(|rollback_error| {
                format!("{error}; FTS rollback failed: {rollback_error}")
            })?;
            Err(error)
        }
    }
}

fn rebuild_fts_atomically(conn: &mut Connection) -> Result<(), String> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    match ensure_fts_populated(&transaction, true) {
        Ok(()) => transaction.commit().map_err(|e| e.to_string()),
        Err(error) => {
            transaction.rollback().map_err(|rollback_error| {
                format!("{error}; FTS rollback failed: {rollback_error}")
            })?;
            Err(error)
        }
    }
}
fn json_str(value: Option<&Value>) -> Option<String> {
    value.and_then(|v| serde_json::to_string(v).ok())
}

fn checklist_json_for_storage(checklist: Option<&Value>) -> Option<String> {
    let kept = match checklist {
        None | Some(Value::Null) => return json_str(checklist),
        Some(Value::Array(items)) if items.iter().all(Value::is_object) => {
            return json_str(checklist)
        }
        Some(Value::Array(items)) => Some(Value::Array(
            items
                .iter()
                .filter(|item| item.is_object())
                .cloned()
                .collect(),
        )),
        Some(_) => None,
    };
    log::warn!("Task checklist items that are not objects were left out extra.releaseCheck=v1.4.0/desktop-checklist-plain-items outcome=dropped");
    json_str(kept.as_ref())
}

fn json_str_or_default(value: Option<&Value>, default: &str) -> String {
    json_str(value).unwrap_or_else(|| default.to_string())
}

fn upsert_task_row(conn: &Connection, task: &Value) -> Result<(), String> {
    upsert_task_row_at(conn, task, OffsetDateTime::now_utc().unix_timestamp_nanos())
}

fn upsert_task_row_at(conn: &Connection, task: &Value, merge_now: i128) -> Result<(), String> {
    let task_id = task
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "Task id is required".to_string())?;
    let current = conn
        .query_row(
            "SELECT * FROM tasks WHERE id = ?1",
            [task_id],
            row_to_task_value,
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(current) = current else {
        return replace_task_row(conn, task);
    };
    let settled = merge_entity_copies(&current, task, false, merge_now);
    if settled == current {
        return Ok(());
    }
    replace_task_row(conn, &settled)
}

fn replace_task_row(conn: &Connection, task: &Value) -> Result<(), String> {
    task.get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "Task id is required".to_string())?;
    let tags_json = json_str_or_default(task.get("tags"), "[]");
    let contexts_json = json_str_or_default(task.get("contexts"), "[]");
    let relative_start_offset_json = json_str(task.get("relativeStartOffset"));
    let recurrence_json = json_str(task.get("recurrence"));
    let checklist_json = checklist_json_for_storage(task.get("checklist"));
    let attachments_json = json_str(task.get("attachments"));
    let view_section_ids_json = json_str(task.get("viewSectionIds"));
    let normalized_rev = normalized_revision_for_storage(task.get("rev"));
    let normalized_rev_by = normalized_rev_by(task.get("revBy"));
    let execute_insert =
        |sql: &str, values: &[&dyn ToSql]| conn.prepare_cached(sql)?.execute(values);
    execute_insert(
        TASK_ROW_UPSERT_SQL,
        params![
            task.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
            task.get("title").and_then(|v| v.as_str()).unwrap_or_default(),
            task.get("status").and_then(|v| v.as_str()).unwrap_or("inbox"),
            task.get("priority").and_then(|v| v.as_str()),
            task.get("energyLevel").and_then(|v| v.as_str()),
            task.get("assignedTo").and_then(|v| v.as_str()),
            task.get("taskMode").and_then(|v| v.as_str()),
            task.get("startTime").and_then(|v| v.as_str()),
            relative_start_offset_json,
            task.get("dueDate").and_then(|v| v.as_str()),
            recurrence_json,
            task.get("showFutureRecurrence").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
            task.get("pushCount").and_then(|v| v.as_i64()),
            tags_json,
            contexts_json,
            checklist_json,
            task.get("description").and_then(|v| v.as_str()),
            task.get("textDirection").and_then(|v| v.as_str()),
            attachments_json,
            task.get("location").and_then(|v| v.as_str()),
            task.get("projectId").and_then(|v| v.as_str()),
            task.get("sectionId").and_then(|v| v.as_str()),
            view_section_ids_json,
            task.get("areaId").and_then(|v| v.as_str()),
            task.get("order")
                .and_then(|v| v.as_f64())
                .filter(|order| order.is_finite())
                .or_else(|| {
                    task.get("orderNum")
                        .and_then(|v| v.as_f64())
                        .filter(|order| order.is_finite())
                }),
            task.get("boardOrder").and_then(|v| v.as_f64()),
            task.get("focusOrder").and_then(|v| v.as_f64()),
            task.get("isFocusedToday").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
            task.get("timeEstimate").and_then(|v| v.as_str()),
            (task.get("suppressMindwtrReminders").and_then(Value::as_bool).unwrap_or(false)
                || matches!(task.get("reminderPolicy").and_then(Value::as_str), Some("start" | "due"))) as i32,
            task.get("repeatReminderMinutes").and_then(|v| v.as_i64()),
            task.get("reviewAt").and_then(|v| v.as_str()),
            task.get("completedAt").and_then(|v| v.as_str()),
            task.get("cancelledAt").and_then(|v| v.as_str()),
            task
                .get("statusBeforeProjectArchive")
                .and_then(|v| v.as_str()),
            task
                .get("completedAtBeforeProjectArchive")
                .and_then(|v| v.as_str()),
            task
                .get("isFocusedTodayBeforeProjectArchive")
                .and_then(|v| v.as_bool())
                .map(|v| v as i32),
            task.get("projectArchivedAt").and_then(|v| v.as_str()),
            normalized_rev,
            normalized_rev_by.as_deref(),
            task.get("createdAt").and_then(|v| v.as_str()).unwrap_or_default(),
            task.get("updatedAt").and_then(|v| v.as_str()).unwrap_or_default(),
            task.get("deletedAt").and_then(|v| v.as_str()),
            task.get("purgedAt").and_then(|v| v.as_str()),
            task.get("timeSpentMinutes").and_then(|v| v.as_i64()),
            task.get("archivedAt").and_then(|v| v.as_str()),
            task.get("reminderPolicy").and_then(Value::as_str).filter(|policy| matches!(*policy, "inherit" | "send" | "skip" | "start" | "due")),
            task.get("dueReminderLeadMinutes").and_then(Value::as_i64).filter(|minutes| (0..=10080).contains(minutes)),
            task.get("startReminderLeadMinutes").and_then(Value::as_i64).filter(|minutes| matches!(minutes, 0 | 5 | 15 | 30 | 60)),
            task.get("waitingSince").and_then(Value::as_str),
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn parse_json_value(raw: Option<String>) -> Value {
    if let Some(text) = raw {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            return value;
        }
    }
    Value::Null
}

fn parse_json_array(raw: Option<String>) -> Value {
    match parse_json_value(raw) {
        Value::Array(arr) => Value::Array(arr),
        _ => Value::Array(Vec::new()),
    }
}

fn build_fts_query(input: &str) -> Option<String> {
    let mut cleaned = String::new();
    for ch in input.nfkc() {
        if ch.is_alphanumeric() || ch == '#' || ch == '@' {
            cleaned.push(ch);
        } else {
            cleaned.push(' ');
        }
    }
    let tokens: Vec<String> = cleaned
        .split_whitespace()
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

struct ColumnPositions(HashMap<String, usize>);

impl ColumnPositions {
    fn of(statement: &rusqlite::Statement<'_>) -> Self {
        let mut positions = HashMap::new();
        for (position, name) in statement.column_names().into_iter().enumerate() {
            positions.entry(name.to_string()).or_insert(position);
        }
        Self(positions)
    }
}

struct PositionedRow<'a, 'stmt> {
    row: &'a rusqlite::Row<'stmt>,
    columns: &'a ColumnPositions,
}

impl PositionedRow<'_, '_> {
    fn get<N: AsRef<str>, T: rusqlite::types::FromSql>(&self, name: N) -> rusqlite::Result<T> {
        let name = name.as_ref();
        match self.columns.0.get(name) {
            Some(&position) => self.row.get(position),
            None => self.row.get(name),
        }
    }
}

fn row_to_task_value(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    task_value_from_row(&PositionedRow {
        row,
        columns: &ColumnPositions::of(row.as_ref()),
    })
}

fn task_rows_mapper() -> impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut columns = None;
    move |row| {
        let columns = columns.get_or_insert_with(|| ColumnPositions::of(row.as_ref()));
        task_value_from_row(&PositionedRow { row, columns })
    }
}

fn task_value_from_row(row: &PositionedRow<'_, '_>) -> Result<Value, rusqlite::Error> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), Value::String(row.get::<_, String>("id")?));
    map.insert(
        "title".to_string(),
        Value::String(row.get::<_, String>("title")?),
    );
    map.insert(
        "status".to_string(),
        Value::String(row.get::<_, String>("status")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("priority") {
        if let Some(v) = val {
            map.insert("priority".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("energyLevel") {
        if let Some(v) = val {
            map.insert("energyLevel".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("assignedTo") {
        if let Some(v) = val {
            map.insert("assignedTo".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("taskMode") {
        if let Some(v) = val {
            map.insert("taskMode".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("startTime") {
        if let Some(v) = val {
            map.insert("startTime".to_string(), Value::String(v));
        }
    }
    let relative_start_offset_raw: Option<String> = row.get("relativeStartOffset")?;
    let relative_start_offset_val = parse_json_value(relative_start_offset_raw);
    if !relative_start_offset_val.is_null() {
        map.insert("relativeStartOffset".to_string(), relative_start_offset_val);
    }
    if let Ok(val) = row.get::<_, Option<String>>("dueDate") {
        if let Some(v) = val {
            map.insert("dueDate".to_string(), Value::String(v));
        }
    }
    let recurrence_raw: Option<String> = row.get("recurrence")?;
    let recurrence_val = parse_json_value(recurrence_raw);
    if !recurrence_val.is_null() {
        map.insert("recurrence".to_string(), recurrence_val);
    }

    if let Ok(val) = row.get::<_, i64>("showFutureRecurrence") {
        if val != 0 && map.contains_key("recurrence") {
            map.insert("showFutureRecurrence".to_string(), Value::Bool(true));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("pushCount") {
        if let Some(v) = val {
            map.insert("pushCount".to_string(), Value::Number(v.into()));
        }
    }
    let tags_raw: Option<String> = row.get("tags")?;
    map.insert("tags".to_string(), parse_json_array(tags_raw));
    let contexts_raw: Option<String> = row.get("contexts")?;
    map.insert("contexts".to_string(), parse_json_array(contexts_raw));
    let checklist_raw: Option<String> = row.get("checklist")?;
    let checklist_val = parse_json_value(checklist_raw);
    if !checklist_val.is_null() {
        map.insert("checklist".to_string(), checklist_val);
    }
    if let Ok(val) = row.get::<_, Option<String>>("description") {
        if let Some(v) = val {
            map.insert("description".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("textDirection") {
        if let Some(v) = val {
            map.insert("textDirection".to_string(), Value::String(v));
        }
    }
    let attachments_raw: Option<String> = row.get("attachments")?;
    let attachments_val = parse_json_value(attachments_raw);
    if !attachments_val.is_null() {
        map.insert("attachments".to_string(), attachments_val);
    }
    if let Ok(val) = row.get::<_, Option<String>>("location") {
        if let Some(v) = val {
            map.insert("location".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("projectId") {
        if let Some(v) = val {
            map.insert("projectId".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("sectionId") {
        if let Some(v) = val {
            map.insert("sectionId".to_string(), Value::String(v));
        }
    }
    let view_section_ids_raw: Option<String> = row.get("viewSectionIds")?;
    let view_section_ids_val = parse_json_value(view_section_ids_raw);
    if !view_section_ids_val.is_null() {
        map.insert("viewSectionIds".to_string(), view_section_ids_val);
    }
    if let Ok(val) = row.get::<_, Option<String>>("areaId") {
        if let Some(v) = val {
            map.insert("areaId".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<f64>>("orderNum") {
        if let Some(num) = val.and_then(json_number_from_f64) {
            map.insert("order".to_string(), num.clone());
            map.insert("orderNum".to_string(), num);
        }
    }
    if let Ok(val) = row.get::<_, Option<f64>>("boardOrder") {
        if let Some(num) = val.and_then(json_number_from_f64) {
            map.insert("boardOrder".to_string(), num);
        }
    }
    if let Ok(val) = row.get::<_, Option<f64>>("focusOrder") {
        if let Some(num) = val.and_then(json_number_from_f64) {
            map.insert("focusOrder".to_string(), num);
        }
    }
    if let Ok(val) = row.get::<_, i64>("isFocusedToday") {
        map.insert("isFocusedToday".to_string(), Value::Bool(val != 0));
    }
    if let Ok(val) = row.get::<_, Option<String>>("timeEstimate") {
        if let Some(v) = val {
            map.insert("timeEstimate".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, i64>("suppressMindwtrReminders") {
        map.insert(
            "suppressMindwtrReminders".to_string(),
            Value::Bool(val != 0),
        );
    }
    if let Ok(Some(policy)) = row.get::<_, Option<String>>("reminderPolicy") {
        if matches!(
            policy.as_str(),
            "inherit" | "send" | "skip" | "start" | "due"
        ) {
            map.insert("reminderPolicy".to_string(), Value::String(policy));
        }
    }
    if let Ok(Some(minutes)) = row.get::<_, Option<i64>>("dueReminderLeadMinutes") {
        if (0..=10080).contains(&minutes) {
            map.insert("dueReminderLeadMinutes".to_string(), Value::Number(minutes.into()));
        }
    }
    if let Ok(Some(minutes)) = row.get::<_, Option<i64>>("startReminderLeadMinutes") {
        if matches!(minutes, 0 | 5 | 15 | 30 | 60) {
            map.insert(
                "startReminderLeadMinutes".to_string(),
                Value::Number(minutes.into()),
            );
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("repeatReminderMinutes") {
        if let Some(v) = val {
            map.insert("repeatReminderMinutes".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("timeSpentMinutes") {
        if let Some(v) = val {
            map.insert("timeSpentMinutes".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("reviewAt") {
        if let Some(v) = val {
            map.insert("reviewAt".to_string(), Value::String(v));
        }
    }

    let status_keeps_completed_at = map
        .get("status")
        .and_then(Value::as_str)
        .is_some_and(|status| status == "done" || status == "archived");
    if let Ok(val) = row.get::<_, Option<String>>("completedAt") {
        if let (Some(v), true) = (val, status_keeps_completed_at) {
            map.insert("completedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("cancelledAt") {
        if let Some(v) = val {
            map.insert("cancelledAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("archivedAt") {
        if let Some(v) = val {
            map.insert("archivedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(Some(v)) = row.get::<_, Option<String>>("waitingSince") {
        map.insert("waitingSince".to_string(), Value::String(v));
    }
    if let Ok(val) = row.get::<_, Option<String>>("statusBeforeProjectArchive") {
        if let Some(v) = val {
            map.insert("statusBeforeProjectArchive".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("completedAtBeforeProjectArchive") {
        if let Some(v) = val {
            map.insert(
                "completedAtBeforeProjectArchive".to_string(),
                Value::String(v),
            );
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("isFocusedTodayBeforeProjectArchive") {
        if let Some(v) = val {
            map.insert(
                "isFocusedTodayBeforeProjectArchive".to_string(),
                Value::Bool(v != 0),
            );
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("projectArchivedAt") {
        if let Some(v) = val {
            map.insert("projectArchivedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("rev") {
        if let Some(v) = val {
            map.insert("rev".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("revBy") {
        if let Some(v) = val {
            map.insert("revBy".to_string(), Value::String(v));
        }
    }
    map.insert(
        "createdAt".to_string(),
        Value::String(row.get::<_, String>("createdAt")?),
    );
    map.insert(
        "updatedAt".to_string(),
        Value::String(row.get::<_, String>("updatedAt")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("deletedAt") {
        if let Some(v) = val {
            map.insert("deletedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("purgedAt") {
        if let Some(v) = val {
            map.insert("purgedAt".to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(map))
}

fn row_to_project_value(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), Value::String(row.get::<_, String>("id")?));
    map.insert(
        "title".to_string(),
        Value::String(row.get::<_, String>("title")?),
    );
    map.insert(
        "status".to_string(),
        Value::String(row.get::<_, String>("status")?),
    );
    map.insert(
        "color".to_string(),
        Value::String(row.get::<_, String>("color")?),
    );
    if let Ok(val) = row.get::<_, Option<f64>>("orderNum") {
        if let Some(num) = val.and_then(json_number_from_f64) {
            map.insert("order".to_string(), num);
        }
    }
    let tag_ids_raw: Option<String> = row.get("tagIds")?;
    map.insert("tagIds".to_string(), parse_json_array(tag_ids_raw));
    if let Ok(val) = row.get::<_, i64>("isSequential") {
        map.insert("isSequential".to_string(), Value::Bool(val != 0));
    }
    if let Ok(val) = row.get::<_, Option<String>>("sequentialScope") {
        if let Some(v) = val {
            map.insert("sequentialScope".to_string(), Value::String(v));
        }
    }
    if let Some(value) = row.get::<_, Option<String>>("colorOverride")? {
        map.insert("colorOverride".to_string(), Value::String(value));
    }

    if let Ok(Some(val)) = row.get::<_, Option<i64>>("perSectionFlow") {
        map.insert("perSectionFlow".to_string(), Value::Bool(val != 0));
    }
    if let Ok(val) = row.get::<_, Option<String>>("taskSortBy") {
        if let Some(v) = normalize_project_task_sort_by(val.as_deref()) {
            map.insert("taskSortBy".to_string(), Value::String(v.to_string()));
        }
    }
    if let Ok(val) = row.get::<_, i64>("isFocused") {
        map.insert("isFocused".to_string(), Value::Bool(val != 0));
    }
    if let Ok(val) = row.get::<_, Option<String>>("supportNotes") {
        if let Some(v) = val {
            map.insert("supportNotes".to_string(), Value::String(v));
        }
    }
    let attachments_raw: Option<String> = row.get("attachments")?;
    let attachments_val = parse_json_value(attachments_raw);
    if !attachments_val.is_null() {
        map.insert("attachments".to_string(), attachments_val);
    }
    if let Ok(val) = row.get::<_, Option<String>>("dueDate") {
        if let Some(v) = val {
            map.insert("dueDate".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("startDate") {
        if let Some(v) = val {
            map.insert("startDate".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("reviewAt") {
        if let Some(v) = val {
            map.insert("reviewAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("cancelledAt") {
        if let Some(v) = val {
            map.insert("cancelledAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("archivedAt") {
        if let Some(v) = val {
            map.insert("archivedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("viewSectionIds") {
        let view_section_ids_val = parse_json_value(val);
        if !view_section_ids_val.is_null() {
            map.insert("viewSectionIds".to_string(), view_section_ids_val);
        }
    }
    if let Ok(Some(raw)) = row.get::<_, Option<String>>("calendarReference") {
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            map.insert("calendarReference".to_string(), value);
        }
    }
    let repeat_after_count = row.get::<_, Option<i64>>("repeatAfterCount").ok().flatten();
    let repeat_after_unit = row
        .get::<_, Option<String>>("repeatAfterUnit")
        .ok()
        .flatten();
    if let Some((count, unit)) =
        normalized_project_repeat_interval(repeat_after_count, repeat_after_unit.as_deref())
    {
        map.insert("repeatAfterCount".to_string(), Value::from(count));
        map.insert("repeatAfterUnit".to_string(), Value::from(unit));
    }
    if let Ok(val) = row.get::<_, Option<String>>("areaId") {
        if let Some(v) = val {
            map.insert("areaId".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("areaTitle") {
        if let Some(v) = val {
            map.insert("areaTitle".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("rev") {
        if let Some(v) = val {
            map.insert("rev".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("revBy") {
        if let Some(v) = val {
            map.insert("revBy".to_string(), Value::String(v));
        }
    }
    map.insert(
        "createdAt".to_string(),
        Value::String(row.get::<_, String>("createdAt")?),
    );
    map.insert(
        "updatedAt".to_string(),
        Value::String(row.get::<_, String>("updatedAt")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("deletedAt") {
        if let Some(v) = val {
            map.insert("deletedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("purgedAt") {
        if let Some(v) = val {
            map.insert("purgedAt".to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(map))
}

fn row_to_section_value(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), Value::String(row.get::<_, String>("id")?));
    map.insert(
        "projectId".to_string(),
        Value::String(row.get::<_, String>("projectId")?),
    );
    map.insert(
        "title".to_string(),
        Value::String(row.get::<_, String>("title")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("description") {
        if let Some(v) = val {
            map.insert("description".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<f64>>("orderNum") {
        if let Some(num) = val.and_then(json_number_from_f64) {
            map.insert("order".to_string(), num);
        }
    }
    if let Ok(val) = row.get::<_, i64>("isCollapsed") {
        map.insert("isCollapsed".to_string(), Value::Bool(val != 0));
    }

    if let Ok(Some(val)) = row.get::<_, Option<i64>>("isSequential") {
        map.insert("isSequential".to_string(), Value::Bool(val != 0));
    }
    if let Ok(val) = row.get::<_, Option<i64>>("rev") {
        if let Some(v) = val {
            map.insert("rev".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("revBy") {
        if let Some(v) = val {
            map.insert("revBy".to_string(), Value::String(v));
        }
    }
    map.insert(
        "createdAt".to_string(),
        Value::String(row.get::<_, String>("createdAt")?),
    );
    map.insert(
        "updatedAt".to_string(),
        Value::String(row.get::<_, String>("updatedAt")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("deletedAt") {
        if let Some(v) = val {
            map.insert("deletedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("deletedAtBeforeProjectArchive") {
        if let Some(v) = val {
            map.insert(
                "deletedAtBeforeProjectArchive".to_string(),
                Value::String(v),
            );
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("projectArchivedAt") {
        if let Some(v) = val {
            map.insert("projectArchivedAt".to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(map))
}

fn row_to_person_value(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), Value::String(row.get::<_, String>("id")?));
    map.insert(
        "name".to_string(),
        Value::String(row.get::<_, String>("name")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("note") {
        if let Some(v) = val {
            map.insert("note".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("referenceLink") {
        if let Some(v) = val {
            map.insert("referenceLink".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("rev") {
        if let Some(v) = val {
            map.insert("rev".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("revBy") {
        if let Some(v) = val {
            map.insert("revBy".to_string(), Value::String(v));
        }
    }
    map.insert(
        "createdAt".to_string(),
        Value::String(row.get::<_, String>("createdAt")?),
    );
    map.insert(
        "updatedAt".to_string(),
        Value::String(row.get::<_, String>("updatedAt")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("deletedAt") {
        if let Some(v) = val {
            map.insert("deletedAt".to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(map))
}

fn optional_id(value: Option<&Value>) -> Option<String> {
    value
        .and_then(|v| v.as_str())
        .filter(|v| !v.trim().is_empty())
        .map(str::to_string)
}

fn collect_ids(data: &Value, key: &str) -> std::collections::HashSet<String> {
    data.get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn collect_live_ids(data: &Value, key: &str) -> std::collections::HashSet<String> {
    data.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter(|item| !entity_is_deleted(item))
                .filter_map(|item| item.get("id").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn reference_repair_identity(data: &Value) -> String {
    data.get("settings")
        .and_then(|settings| settings.get("deviceId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|device_id| !device_id.is_empty())
        .unwrap_or("sync-repair")
        .to_string()
}

fn reference_repair_timestamp() -> String {
    OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

fn stamp_reference_repair(entity: &mut Value, now: &str, rev_by: &str, tombstone: bool) {
    let next_revision = entity_revision(entity).saturating_add(1).min(2_147_483_647);
    let Some(entity) = entity.as_object_mut() else {
        return;
    };
    let change_time = change_time_after(now, entity);
    if tombstone {
        entity.insert("deletedAt".to_string(), Value::String(now.to_string()));
    }
    entity.insert("updatedAt".to_string(), Value::String(change_time));
    entity.insert("rev".to_string(), Value::Number(next_revision.into()));
    entity.insert("revBy".to_string(), Value::String(rev_by.to_string()));
}

fn sanitize_dangling_container_references(data: &mut Value) -> Vec<(&'static str, String, String)> {
    let area_ids = collect_ids(data, "areas");
    let project_ids = collect_ids(data, "projects");
    let live_area_ids = collect_live_ids(data, "areas");
    let live_project_ids = collect_live_ids(data, "projects");
    let archived_project_ids = data
        .get("projects")
        .and_then(Value::as_array)
        .map(|projects| {
            projects
                .iter()
                .filter(|project| {
                    !entity_is_deleted(project)
                        && project.get("status").and_then(Value::as_str) == Some("archived")
                })
                .filter_map(|project| optional_id(project.get("id")))
                .collect::<std::collections::HashSet<_>>()
        })
        .unwrap_or_default();
    let repair_rev_by = reference_repair_identity(data);
    let repair_now = reference_repair_timestamp();
    let mut issues: Vec<(&'static str, String, String)> = Vec::new();

    if let Some(projects) = data.get_mut("projects").and_then(|v| v.as_array_mut()) {
        for project in projects {
            let project_is_deleted = entity_is_deleted(project);
            let Some(area_id) = optional_id(project.get("areaId")) else {
                continue;
            };
            let valid_area_ids = if project_is_deleted {
                &area_ids
            } else {
                &live_area_ids
            };
            if valid_area_ids.contains(&area_id) {
                continue;
            }
            let id = project
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            issues.push(("project.areaId", id, area_id));
            if let Some(obj) = project.as_object_mut() {
                obj.remove("areaId");
            }
            if !project_is_deleted {
                stamp_reference_repair(project, &repair_now, &repair_rev_by, false);
            }
        }
    }

    if let Some(sections) = data.get_mut("sections").and_then(|v| v.as_array_mut()) {
        for section in sections {
            let project_id = optional_id(section.get("projectId")).unwrap_or_default();
            let section_is_deleted = entity_is_deleted(section);
            let valid_project_ids = if section_is_deleted {
                &project_ids
            } else {
                &live_project_ids
            };
            if valid_project_ids.contains(&project_id) {
                continue;
            }
            let id = section
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            if !section_is_deleted {
                issues.push(("section.projectId", id, project_id.clone()));
                stamp_reference_repair(section, &repair_now, &repair_rev_by, true);
            }
        }
    }
    let section_projects = data
        .get("sections")
        .and_then(Value::as_array)
        .map(|sections| {
            sections
                .iter()
                .filter_map(|section| {
                    let id = optional_id(section.get("id"))?;
                    let project_id = optional_id(section.get("projectId"))?;
                    project_ids
                        .contains(&project_id)
                        .then_some((id, project_id))
                })
                .collect::<std::collections::HashMap<_, _>>()
        })
        .unwrap_or_default();
    let live_section_projects = data
        .get("sections")
        .and_then(Value::as_array)
        .map(|sections| {
            sections
                .iter()
                .filter(|section| !entity_is_deleted(section))
                .filter_map(|section| {
                    let id = optional_id(section.get("id"))?;
                    let project_id = optional_id(section.get("projectId"))?;
                    live_project_ids
                        .contains(&project_id)
                        .then_some((id, project_id))
                })
                .collect::<std::collections::HashMap<_, _>>()
        })
        .unwrap_or_default();
    let archived_section_projects = data
        .get("sections")
        .and_then(Value::as_array)
        .map(|sections| {
            sections
                .iter()
                .filter_map(|section| {
                    let archived_at = section
                        .get("projectArchivedAt")
                        .and_then(Value::as_str)
                        .filter(|timestamp| !timestamp.is_empty())?;
                    if section.get("deletedAt").and_then(Value::as_str) != Some(archived_at) {
                        return None;
                    }
                    let id = optional_id(section.get("id"))?;
                    let project_id = optional_id(section.get("projectId"))?;
                    archived_project_ids
                        .contains(&project_id)
                        .then_some((id, project_id))
                })
                .collect::<std::collections::HashMap<_, _>>()
        })
        .unwrap_or_default();
    let mut preserved_archived_section_references = 0usize;

    if let Some(tasks) = data.get_mut("tasks").and_then(|v| v.as_array_mut()) {
        for task in tasks {
            let task_is_deleted = entity_is_deleted(task);
            let id = task
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let mut changed = false;
            if let Some(project_id) = optional_id(task.get("projectId")) {
                let valid_project_ids = if task_is_deleted {
                    &project_ids
                } else {
                    &live_project_ids
                };
                if !valid_project_ids.contains(&project_id) {
                    issues.push(("task.projectId", id.clone(), project_id));
                    if let Some(task) = task.as_object_mut() {
                        task.remove("projectId");
                        if let Some(section_id) = optional_id(task.get("sectionId")) {
                            issues.push(("task.sectionId", id.clone(), section_id));
                        }
                        task.remove("sectionId");
                    }
                    changed = true;
                }
            }
            if let Some(section_id) = optional_id(task.get("sectionId")) {
                let task_project_id = optional_id(task.get("projectId"));
                let section_project_id = if task_is_deleted {
                    section_projects.get(&section_id)
                } else {
                    live_section_projects.get(&section_id)
                };
                let is_archived_section_reference =
                    task_project_id.as_ref().is_some_and(|project_id| {
                        archived_section_projects.get(&section_id) == Some(project_id)
                    }) && matches!(
                        task.get("status").and_then(Value::as_str),
                        Some("done" | "archived" | "reference")
                    );
                if (section_project_id.is_none()
                    || task_project_id
                        .as_ref()
                        .is_some_and(|project_id| section_project_id != Some(project_id)))
                    && !is_archived_section_reference
                {
                    issues.push(("task.sectionId", id.clone(), section_id));
                    if let Some(task) = task.as_object_mut() {
                        task.remove("sectionId");
                    }
                    changed = true;
                } else if section_project_id.is_none() && is_archived_section_reference {
                    preserved_archived_section_references += 1;
                }
            }
            if let Some(area_id) = optional_id(task.get("areaId")) {
                let valid_area_ids = if task_is_deleted {
                    &area_ids
                } else {
                    &live_area_ids
                };
                if !valid_area_ids.contains(&area_id) {
                    issues.push(("task.areaId", id.clone(), area_id));
                    if let Some(task) = task.as_object_mut() {
                        task.remove("areaId");
                    }
                    changed = true;
                }
            }
            if changed && !task_is_deleted {
                stamp_reference_repair(task, &repair_now, &repair_rev_by, false);
            }
        }
    }

    if preserved_archived_section_references > 0 {
        log::info!(
            "Archived project section references preserved extra.releaseCheck=v1.3.0/archive-section-preserved count={preserved_archived_section_references}"
        );
    }

    issues
}

fn take_orphan_section_tombstones(data: &mut Value) -> Vec<Value> {
    let project_ids = collect_ids(data, "projects");
    let Some(sections) = data.get_mut("sections").and_then(Value::as_array_mut) else {
        return Vec::new();
    };
    let mut regular = Vec::with_capacity(sections.len());
    let mut orphaned = Vec::new();
    for mut section in std::mem::take(sections) {
        if let Some(section) = section.as_object_mut() {
            section.remove("_mindwtrOrphanSectionTombstone");
        }
        let parent_is_physically_absent = optional_id(section.get("projectId"))
            .map_or(true, |project_id| !project_ids.contains(&project_id));
        if entity_is_deleted(&section) && parent_is_physically_absent {
            orphaned.push(section);
        } else {
            regular.push(section);
        }
    }
    *sections = regular;
    orphaned
}

pub(crate) fn entity_revision(value: &Value) -> i64 {
    const MAX_CORE_REVISION: i64 = 2_147_483_647;
    value
        .get("rev")
        .and_then(|revision| {
            revision
                .as_i64()
                .map(|revision| revision.clamp(0, MAX_CORE_REVISION))
                .or_else(|| {
                    revision
                        .as_u64()
                        .map(|revision| revision.min(MAX_CORE_REVISION as u64) as i64)
                })
        })
        .unwrap_or(0)
}

fn normalized_revision_for_storage(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if value.as_i64().is_some_and(|revision| revision < 0) {
        return None;
    }
    let revision = value.as_i64().or_else(|| {
        value
            .as_u64()
            .map(|revision| revision.min(i64::MAX as u64) as i64)
    })?;
    Some(revision.min(2_147_483_647))
}

fn normalized_rev_by(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|rev_by| !rev_by.is_empty())
        .map(str::to_string)
}

const DELETE_VS_LIVE_AMBIGUOUS_WINDOW_NANOS: i128 = 30_000_000_000;
const CLOCK_SKEW_THRESHOLD_NANOS: i128 = 5 * 60 * 1_000_000_000;
pub(crate) const SYNC_BACKUP_RESTORE_REV_BY: &str = "backup-restore";

pub(crate) fn entity_has_revision(value: &Value) -> bool {
    entity_revision(value) > 0
        || value
            .get("revBy")
            .and_then(Value::as_str)
            .is_some_and(|rev_by| !rev_by.trim().is_empty())
}

pub(crate) fn entity_is_deleted(value: &Value) -> bool {
    ["deletedAt", "purgedAt"].iter().any(|key| {
        value
            .get(*key)
            .and_then(Value::as_str)
            .is_some_and(|timestamp| !timestamp.is_empty())
    })
}

pub(crate) fn parse_entity_timestamp(value: Option<&Value>) -> Option<i128> {
    value
        .and_then(Value::as_str)
        .and_then(|timestamp| {
            OffsetDateTime::parse(timestamp, &time::format_description::well_known::Rfc3339)
                .ok()
                .or_else(|| {
                    let bytes = timestamp.as_bytes();
                    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
                        return None;
                    }
                    let year = timestamp[0..4].parse::<i32>().ok()?;
                    let month = timestamp[5..7].parse::<u8>().ok()?;
                    let day = timestamp[8..10].parse::<u8>().ok()?;
                    time::Date::from_calendar_date(year, time::Month::try_from(month).ok()?, day)
                        .ok()
                        .map(|date| date.midnight().assume_utc())
                })
        })
        .map(OffsetDateTime::unix_timestamp_nanos)
}

#[derive(Clone, Copy)]
pub(crate) struct EntityTimestampInfo {
    raw: Option<i128>,
    safe: Option<i128>,
    was_clamped: bool,
}

pub(crate) fn entity_timestamp_info(value: Option<&Value>, merge_now: i128) -> EntityTimestampInfo {
    let raw = parse_entity_timestamp(value);
    let future_limit = merge_now.saturating_add(CLOCK_SKEW_THRESHOLD_NANOS);
    let was_clamped = raw.is_some_and(|timestamp| timestamp > future_limit);
    EntityTimestampInfo {
        raw,
        safe: raw.map(|timestamp| if was_clamped { merge_now } else { timestamp }),
        was_clamped,
    }
}

pub(crate) fn entity_timestamp_order(
    current: EntityTimestampInfo,
    incoming: EntityTimestampInfo,
) -> std::cmp::Ordering {
    incoming.safe.cmp(&current.safe).then_with(|| {
        if current.was_clamped && incoming.was_clamped {
            incoming.raw.cmp(&current.raw)
        } else {
            std::cmp::Ordering::Equal
        }
    })
}

#[derive(Clone, Copy)]
pub(crate) struct MergeClock {
    pub(crate) merge_now: i128,
    compares_times_as_written: bool,
}

impl MergeClock {
    pub(crate) fn for_copies(left: &Value, right: &Value, merge_now: i128) -> Self {
        let is_far_ahead = |row: &Value| {
            ["updatedAt", "deletedAt"]
                .iter()
                .any(|key| entity_timestamp_info(row.get(*key), merge_now).was_clamped)
        };
        Self {
            merge_now,
            compares_times_as_written: (entity_has_revision(left) || entity_has_revision(right))
                && is_far_ahead(left)
                && is_far_ahead(right),
        }
    }
}

pub(crate) fn entity_operation_time(value: &Value, clock: MergeClock) -> Option<i128> {
    ["updatedAt", "deletedAt", "purgedAt"]
        .iter()
        .filter_map(|key| {
            let time = entity_timestamp_info(value.get(*key), clock.merge_now);
            if clock.compares_times_as_written {
                time.raw
            } else {
                time.safe
            }
        })
        .max()
}

fn incoming_delete_vs_live_wins_at(
    current: &Value,
    incoming: &Value,
    merge_now: i128,
) -> Option<bool> {
    let current_deleted = entity_is_deleted(current);
    let incoming_deleted = entity_is_deleted(incoming);
    if current_deleted == incoming_deleted {
        return None;
    }

    let clock = MergeClock::for_copies(current, incoming, merge_now);
    let current_operation_time = entity_operation_time(current, clock);
    let incoming_operation_time = entity_operation_time(incoming, clock);
    let current_is_backup_restore = !current_deleted
        && current
            .get("revBy")
            .and_then(Value::as_str)
            .is_some_and(|rev_by| rev_by.trim() == SYNC_BACKUP_RESTORE_REV_BY);
    let incoming_is_backup_restore = !incoming_deleted
        && incoming
            .get("revBy")
            .and_then(Value::as_str)
            .is_some_and(|rev_by| rev_by.trim() == SYNC_BACKUP_RESTORE_REV_BY);
    let backup_restore_winner = if current_is_backup_restore {
        Some((false, current_operation_time, incoming_operation_time))
    } else if incoming_is_backup_restore {
        Some((true, incoming_operation_time, current_operation_time))
    } else {
        None
    };
    if let Some((incoming_is_restore, restore_time, tombstone_time)) = backup_restore_winner {
        let restore_is_not_older = match (restore_time, tombstone_time) {
            (Some(restore), Some(tombstone)) => restore >= tombstone,
            (Some(_), None) | (None, None) => true,
            (None, Some(_)) => false,
        };
        if restore_is_not_older {
            return Some(incoming_is_restore);
        }
    }
    let within_ambiguity_window = match (current_operation_time, incoming_operation_time) {
        (Some(current), Some(incoming)) => {
            incoming.abs_diff(current) <= DELETE_VS_LIVE_AMBIGUOUS_WINDOW_NANOS as u128
        }
        (None, None) => true,
        _ => false,
    };

    if within_ambiguity_window {
        let has_revision = entity_has_revision(current) || entity_has_revision(incoming);
        let revision_order = entity_revision(incoming).cmp(&entity_revision(current));
        if has_revision && !revision_order.is_eq() {
            return Some(revision_order.is_gt());
        }

        return Some(if has_revision {
            !incoming_deleted
        } else {
            incoming_deleted
        });
    }

    match (current_operation_time, incoming_operation_time) {
        (Some(current), Some(incoming)) if incoming != current => Some(incoming > current),
        (None, Some(_)) => Some(true),
        (Some(_), None) => Some(false),

        _ => Some(incoming_deleted),
    }
}

fn entity_signature_value(value: &Value, include_ignored_keys: bool) -> Option<Value> {
    match value {
        Value::Null => None,
        Value::Array(values) => {
            let comparable = values
                .iter()
                .filter_map(|value| entity_signature_value(value, include_ignored_keys))
                .collect::<Vec<_>>();
            (!comparable.is_empty()).then_some(Value::Array(comparable))
        }
        Value::Object(values) => {
            let kind_is_file = values.get("kind").and_then(Value::as_str) == Some("file");
            let mut keys = values.keys().collect::<Vec<_>>();
            keys.sort_unstable();
            let mut comparable = Map::new();
            for key in keys {
                if matches!(
                    key.as_str(),
                    "statusBeforeProjectArchive"
                        | "completedAtBeforeProjectArchive"
                        | "isFocusedTodayBeforeProjectArchive"
                        | "deletedAtBeforeProjectArchive"
                        | "projectArchivedAt"
                ) {
                    continue;
                }
                if !include_ignored_keys
                    && matches!(
                        key.as_str(),
                        "rev"
                            | "revBy"
                            | "updatedAt"
                            | "createdAt"
                            | "localStatus"
                            | "purgedAt"
                            | "order"
                            | "orderNum"
                            | "boardOrder"
                            | "focusOrder"
                    )
                {
                    continue;
                }
                if !include_ignored_keys && key == "uri" && kind_is_file {
                    continue;
                }
                if let Some(value) = entity_signature_value(&values[key], include_ignored_keys) {
                    comparable.insert(key.clone(), value);
                }
            }
            (!comparable.is_empty()).then_some(Value::Object(comparable))
        }
        Value::String(value) => {
            let trimmed = value.trim();
            (!trimmed.is_empty()).then(|| Value::String(trimmed.to_string()))
        }
        value => Some(value.clone()),
    }
}

fn entity_tie_break_json(value: &Value, include_ignored_keys: bool) -> String {
    serde_json::to_string(&entity_signature_value(value, include_ignored_keys)).unwrap_or_default()
}

fn normalize_entity_signature_pair(current: &Value, incoming: &Value) -> (Value, Value) {
    let mut current = current.as_object().cloned().unwrap_or_default();
    let mut incoming = incoming.as_object().cloned().unwrap_or_default();
    for entity in [&mut current, &mut incoming] {
        match normalized_revision_for_storage(entity.get("rev")) {
            Some(revision) => {
                entity.insert("rev".to_string(), Value::Number(revision.into()));
            }
            None => {
                entity.remove("rev");
            }
        }
        match normalized_rev_by(entity.get("revBy")) {
            Some(rev_by) => {
                entity.insert("revBy".to_string(), Value::String(rev_by));
            }
            None => {
                entity.remove("revBy");
            }
        }
    }
    for key in [
        "showFutureRecurrence",
        "isFocusedToday",
        "suppressMindwtrReminders",
        "isSequential",
        "isFocused",
        "isCollapsed",
        "perSectionFlow",
    ] {
        if current.contains_key(key) || incoming.contains_key(key) {
            current.entry(key.to_string()).or_insert(Value::Bool(false));
            incoming
                .entry(key.to_string())
                .or_insert(Value::Bool(false));
        }
    }
    (Value::Object(current), Value::Object(incoming))
}

fn entity_tie_break_order(current: &Value, incoming: &Value) -> std::cmp::Ordering {
    let (current, incoming) = normalize_entity_signature_pair(current, incoming);
    entity_tie_break_json(&incoming, false)
        .cmp(&entity_tie_break_json(&current, false))
        .then_with(|| {
            entity_tie_break_json(&incoming, true).cmp(&entity_tie_break_json(&current, true))
        })
}

#[cfg(test)]
fn incoming_entity_wins(current: &Value, incoming: &Value) -> bool {
    incoming_entity_wins_at(
        current,
        incoming,
        OffsetDateTime::now_utc().unix_timestamp_nanos(),
    )
}

fn incoming_entity_wins_at(current: &Value, incoming: &Value, merge_now: i128) -> bool {
    if let Some(incoming_wins) = incoming_delete_vs_live_wins_at(current, incoming, merge_now) {
        return incoming_wins;
    }
    let has_revision = entity_has_revision(current) || entity_has_revision(incoming);
    let current_rev_by = current
        .get("revBy")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let incoming_rev_by = incoming
        .get("revBy")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let current_timestamp = entity_timestamp_info(current.get("updatedAt"), merge_now);
    let incoming_timestamp = entity_timestamp_info(incoming.get("updatedAt"), merge_now);
    let raw_timestamp_order = entity_timestamp_order(current_timestamp, incoming_timestamp);
    let timestamp_order = match (current_timestamp.safe, incoming_timestamp.safe) {
        (Some(current), Some(incoming))
            if !has_revision
                && !current_timestamp.was_clamped
                && !incoming_timestamp.was_clamped
                && incoming.abs_diff(current) <= CLOCK_SKEW_THRESHOLD_NANOS as u128 =>
        {
            std::cmp::Ordering::Equal
        }
        _ => raw_timestamp_order,
    };
    let revision_order = entity_revision(incoming).cmp(&entity_revision(current));
    let text_order = if entity_is_deleted(current) {
        std::cmp::Ordering::Equal
    } else {
        text_revision(incoming)
            .cmp(&text_revision(current))
            .then(if revision_order.is_eq() {
                std::cmp::Ordering::Equal
            } else {
                timestamp_order
            })
    };
    let order = text_order
        .then(revision_order)
        .then(timestamp_order)
        .then_with(
            || match (current_rev_by.is_empty(), incoming_rev_by.is_empty()) {
                (false, false) => incoming_rev_by.cmp(current_rev_by),
                _ => std::cmp::Ordering::Equal,
            },
        )
        .then_with(|| entity_tie_break_order(current, incoming));

    !order.is_lt()
}

fn merge_entity_copies(
    current: &Value,
    incoming: &Value,
    carries_project_archive_marks: bool,
    merge_now: i128,
) -> Value {
    let (winner, loser) = if incoming_entity_wins_at(current, incoming, merge_now) {
        (incoming, current)
    } else {
        (current, incoming)
    };
    settle_merged_row(winner, loser, carries_project_archive_marks, merge_now)
}

fn entities_by_id(entities: &[Value]) -> HashMap<&str, &Value> {
    entities
        .iter()
        .filter_map(|entity| {
            entity
                .get("id")
                .and_then(Value::as_str)
                .map(|id| (id, entity))
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
enum TaskFieldMerge {
    Off,
    Editor,
    Sync,
}

fn merge_entity_snapshots(
    current: &[Value],
    incoming: &[Value],
    changed_baseline: &[Value],
    observed_ids: &HashSet<&str>,
    referenced_ids: &HashSet<String>,
    task_field_merge: TaskFieldMerge,
    carries_project_archive_marks: bool,
    sync_tally: &mut SyncFieldMergeTally,
    merge_now: i128,
) -> (Vec<Value>, usize) {
    let incoming_by_id = entities_by_id(incoming);
    let baseline_by_id = entities_by_id(changed_baseline);
    let current_ids: HashMap<&str, ()> = current
        .iter()
        .filter_map(|entity| entity.get("id").and_then(Value::as_str).map(|id| (id, ())))
        .collect();
    let mut merged = Vec::with_capacity(current.len().max(incoming.len()));
    let mut kept_live = 0;
    let mut combined_copies = 0;

    for canonical in current {
        let Some(id) = canonical.get("id").and_then(Value::as_str) else {
            merged.push(canonical.clone());
            continue;
        };
        let baseline_matches = baseline_by_id
            .get(id)
            .is_some_and(|baseline| *baseline == canonical);

        match incoming_by_id.get(id) {
            Some(target) if *target == canonical => merged.push(canonical.clone()),
            Some(target) if baseline_matches => {
                if entity_revision(target) >= entity_revision(canonical) {
                    merged.push((*target).clone());
                } else {
                    merged.push(canonical.clone());
                }
            }
            Some(target)
                if task_field_merge == TaskFieldMerge::Editor
                    && baseline_by_id.get(id).is_some_and(|baseline| {
                        is_edit_of_an_outdated_row(baseline, canonical, target)
                    }) =>
            {
                merged.push(merge_outdated_task_edit(
                    baseline_by_id[id],
                    canonical,
                    target,
                ))
            }
            Some(target)
                if task_field_merge == TaskFieldMerge::Sync
                    && baseline_by_id.get(id).is_some_and(|baseline| {
                        is_sync_edit_racing_an_outside_edit(baseline, canonical, target)
                    }) =>
            {
                merged.push(merge_sync_edit_with_outside_edit(
                    baseline_by_id[id],
                    canonical,
                    target,
                    incoming_entity_wins_at(canonical, target, merge_now),
                    merge_now,
                    sync_tally,
                ))
            }
            Some(target) => {
                let settled = merge_entity_copies(
                    canonical,
                    target,
                    carries_project_archive_marks,
                    merge_now,
                );
                if settled != *canonical && settled != **target {
                    combined_copies += 1;
                }
                merged.push(settled)
            }

            None if baseline_matches
                && entity_is_deleted(canonical)
                && !referenced_ids.contains(id) => {}
            None => {
                if baseline_matches && !entity_is_deleted(canonical) {
                    kept_live += 1;
                }
                merged.push(canonical.clone())
            }
        }
    }

    for entity in incoming {
        let Some(id) = entity.get("id").and_then(Value::as_str) else {
            continue;
        };

        if !current_ids.contains_key(id)
            && !observed_ids.contains(id)
            && !baseline_by_id.contains_key(id)
        {
            merged.push(entity.clone());
        }
    }
    if combined_copies > 0 {
        log::info!(
            "Save kept the highest revision and the last delete or edit of two copies extra.releaseCheck=v1.4.2/merged-row-keeps-order count={combined_copies}"
        );
    }
    (merged, kept_live)
}

#[cfg(test)]
fn merge_data_snapshots(
    current: &Value,
    incoming: &Value,
    baseline_entities: Option<&Value>,
) -> Value {
    let merge_now = OffsetDateTime::now_utc().unix_timestamp_nanos();
    merge_data_snapshots_at(current, incoming, baseline_entities, merge_now)
}

#[cfg(test)]
fn merge_data_snapshots_at(
    current: &Value,
    incoming: &Value,
    baseline_entities: Option<&Value>,
    merge_now: i128,
) -> Value {
    merge_data_snapshots_reporting_kept_at(current, incoming, baseline_entities, merge_now).0
}

fn merge_data_snapshots_reporting_kept_at(
    current: &Value,
    incoming: &Value,
    baseline_entities: Option<&Value>,
    merge_now: i128,
) -> (Value, Vec<(&'static str, usize)>) {
    let mut merged = incoming.as_object().cloned().unwrap_or_default();
    let mut kept_live = Vec::new();
    let requested = |flag: &str| {
        baseline_entities
            .and_then(|baseline| baseline.get(flag))
            .and_then(Value::as_bool)
            == Some(true)
    };
    let task_field_merge = if requested("mergeOutdatedTaskEdits") {
        TaskFieldMerge::Editor
    } else if requested("mergeSyncTaskEdits") {
        TaskFieldMerge::Sync
    } else {
        TaskFieldMerge::Off
    };
    let mut sync_tally = SyncFieldMergeTally::default();

    for key in ["tasks", "sections", "projects", "areas", "people"] {
        let current_entities = current
            .get(key)
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let incoming_entities = incoming
            .get(key)
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let changed_baseline = baseline_entities
            .and_then(|baseline| baseline.get(key))
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let observed_ids = baseline_entities
            .and_then(|baseline| baseline.get("observedEntityIds"))
            .and_then(|observed| observed.get(key))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect::<HashSet<_>>();
        let referenced_ids = ENTITY_FOREIGN_KEY_CHILDREN
            .iter()
            .filter(|(parent, _)| *parent == key)
            .flat_map(|(_, children)| children.iter())
            .flat_map(|(child, column)| {
                merged
                    .get(*child)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|entity| optional_id(entity.get(*column)))
            })
            .collect::<HashSet<_>>();
        let (entities, kept) = merge_entity_snapshots(
            current_entities,
            incoming_entities,
            changed_baseline,
            &observed_ids,
            &referenced_ids,
            if key == "tasks" {
                task_field_merge
            } else {
                TaskFieldMerge::Off
            },
            key == "sections",
            &mut sync_tally,
            merge_now,
        );
        if kept > 0 {
            kept_live.push((key, kept));
        }
        merged.insert(key.to_string(), Value::Array(entities));
    }
    sync_tally.log();

    let incoming_settings_are_accepted = incoming.get("settings").is_some_and(Value::is_object)
        && match baseline_entities {
            None => true,
            Some(baseline) => baseline
                .get("settings")
                .zip(current.get("settings"))
                .is_some_and(|(observed, canonical)| observed == canonical),
        };
    if !incoming_settings_are_accepted {
        merged.insert(
            "settings".to_string(),
            current
                .get("settings")
                .cloned()
                .unwrap_or_else(|| Value::Object(Map::new())),
        );
    } else if let Some(settings) = merged.get_mut("settings") {
        let kept = keep_omitted_live_saved_filters(current.get("settings"), settings);
        if kept > 0 {
            kept_live.push(("saved_filters", kept));
        }
    }
    (Value::Object(merged), kept_live)
}

fn keep_omitted_live_saved_filters(
    current_settings: Option<&Value>,
    settings: &mut Value,
) -> usize {
    let Some(stored) = current_settings
        .and_then(|settings| settings.get("savedFilters"))
        .and_then(Value::as_array)
    else {
        return 0;
    };
    let Some(settings) = settings.as_object_mut() else {
        return 0;
    };
    let incoming_ids = settings
        .get("savedFilters")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|filter| filter.get("id").and_then(Value::as_str))
        .collect::<HashSet<_>>();
    let kept = stored
        .iter()
        .filter(|filter| {
            !entity_is_deleted(filter)
                && filter
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !id.is_empty() && !incoming_ids.contains(id))
        })
        .cloned()
        .collect::<Vec<_>>();
    let count = kept.len();
    if count == 0 {
        return 0;
    }
    match settings.get_mut("savedFilters") {
        Some(Value::Array(filters)) => filters.extend(kept),
        _ => {
            settings.insert("savedFilters".to_string(), Value::Array(kept));
        }
    }
    count
}

fn normalize_revision_metadata_in_data(data: &mut Value) {
    for collection in ENTITY_TABLES {
        let Some(entities) = data.get_mut(collection).and_then(Value::as_array_mut) else {
            continue;
        };
        for entity in entities {
            let Some(entity) = entity.as_object_mut() else {
                continue;
            };
            match normalized_revision_for_storage(entity.get("rev")) {
                Some(revision) => {
                    entity.insert("rev".to_string(), Value::Number(revision.into()));
                }
                None => {
                    entity.remove("rev");
                }
            }
            match normalized_rev_by(entity.get("revBy")) {
                Some(rev_by) => {
                    entity.insert("revBy".to_string(), Value::String(rev_by));
                }
                None => {
                    entity.remove("revBy");
                }
            }
        }
    }
}

fn prepare_snapshot_for_storage(data: &mut Value) {
    let issues = sanitize_dangling_container_references(data);
    if !issues.is_empty() {
        log::warn!(
            "JSON->SQLite migration found {} dangling container reference(s), repaired/tombstoned: {}",
            issues.len(),
            issues
                .iter()
                .map(|(kind, id, missing_id)| format!("{kind}(id={id}, missingId={missing_id})"))
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    normalize_revision_metadata_in_data(data);
}

fn replace_data_in_transaction(conn: &Connection, mut data: Value) -> Result<Value, String> {
    ensure_orphan_section_tombstones_schema(conn)?;
    prepare_snapshot_for_storage(&mut data);
    replace_prepared_data_in_transaction(conn, data)
}

fn replace_prepared_data_in_transaction(
    conn: &Connection,
    mut data: Value,
) -> Result<Value, String> {
    let orphan_section_tombstones = take_orphan_section_tombstones(&mut data);
    let data = &data;

    let execute_insert =
        |sql: &str, values: &[&dyn ToSql]| conn.prepare_cached(sql)?.execute(values);

    conn.execute("DELETE FROM tasks", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM projects", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM areas", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM sections", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM people", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM settings", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM orphan_section_tombstones", [])
        .map_err(|e| e.to_string())?;

    let areas = data
        .get("areas")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for area in areas {
        execute_insert(
            "INSERT OR REPLACE INTO areas (id, name, color, icon, orderNum, deletedAt, deletedAtBeforeProjectArchive, projectArchivedAt, rev, revBy, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                area.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
                area.get("name").and_then(|v| v.as_str()).unwrap_or_default(),
                area.get("color").and_then(|v| v.as_str()),
                area.get("icon").and_then(|v| v.as_str()),
                area.get("order").and_then(|v| v.as_f64()).unwrap_or(0.0),
                area.get("deletedAt").and_then(|v| v.as_str()),
                area.get("deletedAtBeforeProjectArchive")
                    .and_then(|v| v.as_str()),
                area.get("projectArchivedAt").and_then(|v| v.as_str()),
                area.get("rev").and_then(|v| v.as_i64()),
                area.get("revBy").and_then(|v| v.as_str()),
                area.get("createdAt").and_then(|v| v.as_str()),
                area.get("updatedAt").and_then(|v| v.as_str()),
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    let projects = data
        .get("projects")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for project in projects {
        let tag_ids_json = json_str_or_default(project.get("tagIds"), "[]");
        let attachments_json = json_str(project.get("attachments"));
        let view_section_ids_json = json_str(project.get("viewSectionIds"));
        let (repeat_after_count, repeat_after_unit) = project_repeat_interval(&project).unzip();
        execute_insert(
            "INSERT OR REPLACE INTO projects (id, title, status, color, orderNum, tagIds, isSequential, sequentialScope, taskSortBy, isFocused, supportNotes, attachments, dueDate, reviewAt, areaId, areaTitle, rev, revBy, createdAt, updatedAt, deletedAt, purgedAt, startDate, cancelledAt, viewSectionIds, archivedAt, colorOverride, perSectionFlow, calendarReference, repeatAfterCount, repeatAfterUnit) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)",
            params![
                project.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
                project.get("title").and_then(|v| v.as_str()).unwrap_or_default(),
                project.get("status").and_then(|v| v.as_str()).unwrap_or("active"),
                project.get("color").and_then(|v| v.as_str()).unwrap_or("#6B7280"),
                project.get("order").and_then(|v| v.as_f64()),
                tag_ids_json,
                project.get("isSequential").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
                project.get("sequentialScope").and_then(|v| v.as_str()),
                normalize_project_task_sort_by(project.get("taskSortBy").and_then(|v| v.as_str())),
                project.get("isFocused").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
                project.get("supportNotes").and_then(|v| v.as_str()),
                attachments_json,
                project.get("dueDate").and_then(|v| v.as_str()),
                project.get("reviewAt").and_then(|v| v.as_str()),
                project.get("areaId").and_then(|v| v.as_str()),
                project.get("areaTitle").and_then(|v| v.as_str()),
                project.get("rev").and_then(|v| v.as_i64()),
                project.get("revBy").and_then(|v| v.as_str()),
                project.get("createdAt").and_then(|v| v.as_str()).unwrap_or_default(),
                project.get("updatedAt").and_then(|v| v.as_str()).unwrap_or_default(),
                project.get("deletedAt").and_then(|v| v.as_str()),
                project.get("purgedAt").and_then(|v| v.as_str()),
                project.get("startDate").and_then(|v| v.as_str()),
                project.get("cancelledAt").and_then(|v| v.as_str()),
                view_section_ids_json,
                project.get("archivedAt").and_then(|v| v.as_str()),
                project.get("colorOverride").and_then(|v| v.as_str()),
                project.get("perSectionFlow").and_then(|v| v.as_bool()).map(|v| v as i32),
                project.get("calendarReference").map(Value::to_string),
                repeat_after_count,
                repeat_after_unit,
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    let sections = data
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for section in sections {
        execute_insert(
            "INSERT OR REPLACE INTO sections (id, projectId, title, description, orderNum, isCollapsed, rev, revBy, createdAt, updatedAt, deletedAt, deletedAtBeforeProjectArchive, projectArchivedAt, isSequential) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                section.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
                section.get("projectId").and_then(|v| v.as_str()).unwrap_or_default(),
                section.get("title").and_then(|v| v.as_str()).unwrap_or_default(),
                section.get("description").and_then(|v| v.as_str()),
                section.get("order").and_then(|v| v.as_f64()),
                section.get("isCollapsed").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
                section.get("rev").and_then(|v| v.as_i64()),
                section.get("revBy").and_then(|v| v.as_str()),
                section.get("createdAt").and_then(|v| v.as_str()).unwrap_or_default(),
                section.get("updatedAt").and_then(|v| v.as_str()).unwrap_or_default(),
                section.get("deletedAt").and_then(|v| v.as_str()),
                section
                    .get("deletedAtBeforeProjectArchive")
                    .and_then(|v| v.as_str()),
                section.get("projectArchivedAt").and_then(|v| v.as_str()),
                section.get("isSequential").and_then(|v| v.as_bool()).map(|v| v as i32),
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    for section in orphan_section_tombstones {
        let id = section
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "Orphan section tombstone id is required".to_string())?;
        let payload = serde_json::to_string(&section).map_err(|e| e.to_string())?;
        execute_insert(
            "INSERT INTO orphan_section_tombstones (id, data) VALUES (?1, ?2)",
            params![id, payload],
        )
        .map_err(|e| e.to_string())?;
    }

    let tasks = data
        .get("tasks")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for task in tasks {
        let tags_json = json_str_or_default(task.get("tags"), "[]");
        let contexts_json = json_str_or_default(task.get("contexts"), "[]");
        let relative_start_offset_json = json_str(task.get("relativeStartOffset"));
        let recurrence_json = json_str(task.get("recurrence"));
        let checklist_json = checklist_json_for_storage(task.get("checklist"));
        let attachments_json = json_str(task.get("attachments"));
        let view_section_ids_json = json_str(task.get("viewSectionIds"));
        execute_insert(
            TASK_ROW_UPSERT_SQL,
            params![
                task.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
                task.get("title").and_then(|v| v.as_str()).unwrap_or_default(),
                task.get("status").and_then(|v| v.as_str()).unwrap_or("inbox"),
                task.get("priority").and_then(|v| v.as_str()),
                task.get("energyLevel").and_then(|v| v.as_str()),
                task.get("assignedTo").and_then(|v| v.as_str()),
                task.get("taskMode").and_then(|v| v.as_str()),
                task.get("startTime").and_then(|v| v.as_str()),
                relative_start_offset_json,
                task.get("dueDate").and_then(|v| v.as_str()),
                recurrence_json,
                task.get("showFutureRecurrence").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
                task.get("pushCount").and_then(|v| v.as_i64()),
                tags_json,
                contexts_json,
                checklist_json,
                task.get("description").and_then(|v| v.as_str()),
                task.get("textDirection").and_then(|v| v.as_str()),
                attachments_json,
                task.get("location").and_then(|v| v.as_str()),
                task.get("projectId").and_then(|v| v.as_str()),
                task.get("sectionId").and_then(|v| v.as_str()),
                view_section_ids_json,
                task.get("areaId").and_then(|v| v.as_str()),
                task.get("order")
                    .and_then(|v| v.as_f64())
                    .filter(|order| order.is_finite())
                    .or_else(|| {
                        task.get("orderNum")
                            .and_then(|v| v.as_f64())
                            .filter(|order| order.is_finite())
                    }),
                task.get("boardOrder").and_then(|v| v.as_f64()),
                task.get("focusOrder").and_then(|v| v.as_f64()),
                task.get("isFocusedToday").and_then(|v| v.as_bool()).unwrap_or(false) as i32,
                task.get("timeEstimate").and_then(|v| v.as_str()),
                (task.get("suppressMindwtrReminders").and_then(Value::as_bool).unwrap_or(false)
                || matches!(task.get("reminderPolicy").and_then(Value::as_str), Some("start" | "due"))) as i32,
                task.get("repeatReminderMinutes").and_then(|v| v.as_i64()),
                task.get("reviewAt").and_then(|v| v.as_str()),
                task.get("completedAt").and_then(|v| v.as_str()),
                task.get("cancelledAt").and_then(|v| v.as_str()),
                task
                    .get("statusBeforeProjectArchive")
                    .and_then(|v| v.as_str()),
                task
                    .get("completedAtBeforeProjectArchive")
                    .and_then(|v| v.as_str()),
                task
                    .get("isFocusedTodayBeforeProjectArchive")
                    .and_then(|v| v.as_bool())
                    .map(|v| v as i32),
                task.get("projectArchivedAt").and_then(|v| v.as_str()),
                task.get("rev").and_then(|v| v.as_i64()),
                task.get("revBy").and_then(|v| v.as_str()),
                task.get("createdAt").and_then(|v| v.as_str()).unwrap_or_default(),
                task.get("updatedAt").and_then(|v| v.as_str()).unwrap_or_default(),
                task.get("deletedAt").and_then(|v| v.as_str()),
                task.get("purgedAt").and_then(|v| v.as_str()),
                task.get("timeSpentMinutes").and_then(|v| v.as_i64()),
            task.get("archivedAt").and_then(|v| v.as_str()),
            task.get("reminderPolicy").and_then(Value::as_str).filter(|policy| matches!(*policy, "inherit" | "send" | "skip" | "start" | "due")),
            task.get("dueReminderLeadMinutes").and_then(Value::as_i64).filter(|minutes| (0..=10080).contains(minutes)),
            task.get("startReminderLeadMinutes").and_then(Value::as_i64).filter(|minutes| matches!(minutes, 0 | 5 | 15 | 30 | 60)),
                task.get("waitingSince").and_then(Value::as_str),
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    let people = data
        .get("people")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for person in people {
        execute_insert(
            "INSERT OR REPLACE INTO people (id, name, note, referenceLink, rev, revBy, createdAt, updatedAt, deletedAt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                person.get("id").and_then(|v| v.as_str()).unwrap_or_default(),
                person.get("name").and_then(|v| v.as_str()).unwrap_or_default(),
                person.get("note").and_then(|v| v.as_str()),
                person.get("referenceLink").and_then(|v| v.as_str()),
                person.get("rev").and_then(|v| v.as_i64()),
                person.get("revBy").and_then(|v| v.as_str()),
                person.get("createdAt").and_then(|v| v.as_str()).unwrap_or_default(),
                person.get("updatedAt").and_then(|v| v.as_str()).unwrap_or_default(),
                person.get("deletedAt").and_then(|v| v.as_str()),
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    let settings_json = json_str(data.get("settings"));
    conn.execute(
        "INSERT INTO settings (id, data) VALUES (1, ?1)",
        params![settings_json.unwrap_or_else(|| "{}".to_string())],
    )
    .map_err(|e| e.to_string())?;

    read_sqlite_data(conn)
}

fn merge_json_to_sqlite(
    conn: &mut Connection,
    data: &Value,
    baseline_entities: Option<&Value>,
) -> Result<Value, String> {
    merge_json_to_sqlite_with_retained_tasks(conn, data, baseline_entities).map(|(data, _, _)| data)
}

fn appended_snapshot_tasks<'a>(current: &Value, merged: &'a Value) -> Option<&'a [Value]> {
    if merged
        .get("sections")?
        .as_array()?
        .iter()
        .any(|section| section.get("_mindwtrOrphanSectionTombstone").is_some())
    {
        return None;
    }
    for collection in ["projects", "sections", "areas", "people", "settings"] {
        if current.get(collection) != merged.get(collection) {
            return None;
        }
    }
    let existing = current.get("tasks")?.as_array()?;
    let tasks = merged.get("tasks")?.as_array()?;
    if existing.is_empty()
        || tasks.len() <= existing.len()
        || tasks[..existing.len()] != existing[..]
    {
        return None;
    }
    let mut ids: HashSet<&str> = existing
        .iter()
        .filter_map(|task| task.get("id")?.as_str())
        .collect();
    let appended = &tasks[existing.len()..];
    for task in appended {
        let id = task.get("id")?.as_str().filter(|id| !id.is_empty())?;
        if !ids.insert(id) {
            return None;
        }
    }
    Some(appended)
}

fn write_merged_snapshot_in_transaction(
    conn: &Connection,
    current: &Value,
    mut merged: Value,
) -> Result<(Value, usize), String> {
    ensure_orphan_section_tombstones_schema(conn)?;
    prepare_snapshot_for_storage(&mut merged);
    if let Some(appended) = appended_snapshot_tasks(current, &merged) {
        let retained = current["tasks"].as_array().map_or(0, Vec::len);
        for task in appended {
            replace_task_row(conn, task)?;
        }
        return Ok((read_sqlite_data(conn)?, retained));
    }
    replace_prepared_data_in_transaction(conn, merged).map(|data| (data, 0))
}

fn merge_json_to_sqlite_with_retained_tasks(
    conn: &mut Connection,
    data: &Value,
    baseline_entities: Option<&Value>,
) -> Result<(Value, usize, Vec<(&'static str, usize)>), String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result: Result<(Value, usize, Vec<(&'static str, usize)>), String> = (|| {
        let current = read_sqlite_data(conn)?;
        let (merged, kept_live) = merge_data_snapshots_reporting_kept_at(
            &current,
            data,
            baseline_entities,
            OffsetDateTime::now_utc().unix_timestamp_nanos(),
        );
        let (canonical, retained) = write_merged_snapshot_in_transaction(conn, &current, merged)?;
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok((canonical, retained, kept_live))
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

fn migrate_json_to_sqlite(conn: &mut Connection, data: &Value) -> Result<(), String> {
    merge_json_to_sqlite(conn, data, None).map(|_| ())
}

#[cfg(test)]
fn replace_json_in_sqlite(conn: &mut Connection, data: &Value) -> Result<Value, String> {
    let current = read_sqlite_data(conn)?;
    replace_json_in_sqlite_if_unchanged(conn, data, Some(&current))
}

fn replace_json_in_sqlite_if_unchanged(
    conn: &mut Connection,
    data: &Value,
    expected_data: Option<&Value>,
) -> Result<Value, String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let Some(expected) = expected_data else {
            return Err(
                "Refusing an exact replacement without the data it replaces; local data left untouched"
                    .to_string(),
            );
        };
        if &read_sqlite_data(conn)? != expected {
            return Err("Local data changed during restore. Please try again.".to_string());
        }
        let canonical = replace_data_in_transaction(conn, data.clone())?;
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok(canonical)
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

#[cfg(test)]
fn mutate_data_in_transaction<T, F>(conn: &Connection, mutate: &mut F) -> Result<(T, Value), String>
where
    F: FnMut(&mut Value) -> Result<T, String>,
{
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let mut data = read_sqlite_data(&conn)?;
        let output = mutate(&mut data)?;
        let canonical = replace_data_in_transaction(&conn, data)?;
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok((output, canonical))
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

fn row_to_area_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut map = serde_json::Map::new();
    map.insert("id".to_string(), Value::String(row.get::<_, String>("id")?));
    map.insert(
        "name".to_string(),
        Value::String(row.get::<_, String>("name")?),
    );
    if let Ok(val) = row.get::<_, Option<String>>("color") {
        if let Some(v) = val {
            map.insert("color".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("icon") {
        if let Some(v) = val {
            map.insert("icon".to_string(), Value::String(v));
        }
    }
    if let Some(num) = json_number_from_f64(row.get::<_, f64>("orderNum")?) {
        map.insert("order".to_string(), num);
    }
    if let Ok(val) = row.get::<_, Option<String>>("deletedAt") {
        if let Some(v) = val {
            map.insert("deletedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("deletedAtBeforeProjectArchive") {
        if let Some(v) = val {
            map.insert(
                "deletedAtBeforeProjectArchive".to_string(),
                Value::String(v),
            );
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("projectArchivedAt") {
        if let Some(v) = val {
            map.insert("projectArchivedAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<i64>>("rev") {
        if let Some(v) = val {
            map.insert("rev".to_string(), Value::Number(v.into()));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("revBy") {
        if let Some(v) = val {
            map.insert("revBy".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("createdAt") {
        if let Some(v) = val {
            map.insert("createdAt".to_string(), Value::String(v));
        }
    }
    if let Ok(val) = row.get::<_, Option<String>>("updatedAt") {
        if let Some(v) = val {
            map.insert("updatedAt".to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(map))
}

pub(crate) fn read_sqlite_data(conn: &Connection) -> Result<Value, String> {
    read_sqlite_data_with_settings_validation(conn, false)
}

fn read_sqlite_data_with_settings_validation(
    conn: &Connection,
    require_valid_settings: bool,
) -> Result<Value, String> {
    let mut tasks_stmt = conn
        .prepare("SELECT * FROM tasks")
        .map_err(|e| e.to_string())?;
    let task_rows = tasks_stmt
        .query_map([], task_rows_mapper())
        .map_err(|e| e.to_string())?;
    let mut tasks: Vec<Value> = Vec::new();
    for row in task_rows {
        tasks.push(row.map_err(|e| e.to_string())?);
    }

    let mut projects_stmt = conn
        .prepare("SELECT * FROM projects")
        .map_err(|e| e.to_string())?;
    let project_rows = projects_stmt
        .query_map([], |row| row_to_project_value(row))
        .map_err(|e| e.to_string())?;
    let mut projects: Vec<Value> = Vec::new();
    for row in project_rows {
        projects.push(row.map_err(|e| e.to_string())?);
    }

    let mut sections_stmt = conn
        .prepare("SELECT * FROM sections")
        .map_err(|e| e.to_string())?;
    let section_rows = sections_stmt
        .query_map([], |row| row_to_section_value(row))
        .map_err(|e| e.to_string())?;
    let mut sections: Vec<Value> = Vec::new();
    for row in section_rows {
        sections.push(row.map_err(|e| e.to_string())?);
    }
    if sqlite_table_exists(conn, ORPHAN_SECTION_TOMBSTONES_TABLE)? {
        let mut orphan_stmt = conn
            .prepare("SELECT data FROM orphan_section_tombstones ORDER BY id")
            .map_err(|e| e.to_string())?;
        let orphan_rows = orphan_stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for row in orphan_rows {
            let payload = row.map_err(|e| e.to_string())?;
            let section: Value = serde_json::from_str(&payload).map_err(|e| e.to_string())?;
            sections.push(section);
        }
    }

    let mut areas_stmt = conn
        .prepare("SELECT * FROM areas")
        .map_err(|e| e.to_string())?;
    let area_rows = areas_stmt
        .query_map([], row_to_area_value)
        .map_err(|e| e.to_string())?;
    let mut areas: Vec<Value> = Vec::new();
    for row in area_rows {
        areas.push(row.map_err(|e| e.to_string())?);
    }

    let mut people_stmt = conn
        .prepare("SELECT * FROM people")
        .map_err(|e| e.to_string())?;
    let people_rows = people_stmt
        .query_map([], |row| row_to_person_value(row))
        .map_err(|e| e.to_string())?;
    let mut people: Vec<Value> = Vec::new();
    for row in people_rows {
        people.push(row.map_err(|e| e.to_string())?);
    }

    let settings_raw: Option<String> = conn
        .query_row("SELECT data FROM settings WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let has_stored_settings = settings_raw.is_some();
    let settings = parse_json_value(settings_raw);
    if require_valid_settings && has_stored_settings && !settings.is_object() {
        return Err("canonical SQLite settings are unreadable".into());
    }
    let settings_val = settings.as_object().cloned().unwrap_or_default();

    Ok(Value::Object(
        serde_json::json!({
            "tasks": tasks,
            "projects": projects,
            "sections": sections,
            "areas": areas,
            "people": people,
            "settings": Value::Object(settings_val),
        })
        .as_object()
        .unwrap()
        .clone(),
    ))
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarSyncEntryRecord {
    task_id: String,
    calendar_event_id: String,
    calendar_id: String,
    platform: String,
    last_synced_at: String,
}

fn row_to_calendar_sync_entry(
    row: &rusqlite::Row<'_>,
) -> Result<CalendarSyncEntryRecord, rusqlite::Error> {
    Ok(CalendarSyncEntryRecord {
        task_id: row.get("task_id")?,
        calendar_event_id: row.get("calendar_event_id")?,
        calendar_id: row.get("calendar_id")?,
        platform: row.get("platform")?,
        last_synced_at: row.get("last_synced_at")?,
    })
}

#[tauri::command(async)]
pub(crate) fn get_calendar_sync_entry(
    app: tauri::AppHandle,
    task_id: String,
    platform: String,
) -> Result<Option<CalendarSyncEntryRecord>, String> {
    let conn = open_sqlite(&app)?;
    conn.query_row(
        "SELECT task_id, calendar_event_id, calendar_id, platform, last_synced_at FROM calendar_sync WHERE task_id = ?1 AND platform = ?2",
        params![task_id, platform],
        row_to_calendar_sync_entry,
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub(crate) fn upsert_calendar_sync_entry(
    app: tauri::AppHandle,
    entry: CalendarSyncEntryRecord,
) -> Result<bool, String> {
    let conn = open_sqlite(&app)?;
    conn.execute(
        "INSERT INTO calendar_sync (task_id, calendar_event_id, calendar_id, platform, last_synced_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(task_id, platform) DO UPDATE SET
           calendar_event_id = excluded.calendar_event_id,
           calendar_id = excluded.calendar_id,
           last_synced_at = excluded.last_synced_at",
        params![
            entry.task_id,
            entry.calendar_event_id,
            entry.calendar_id,
            entry.platform,
            entry.last_synced_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn delete_calendar_sync_entry(
    app: tauri::AppHandle,
    task_id: String,
    platform: String,
) -> Result<bool, String> {
    let conn = open_sqlite(&app)?;
    conn.execute(
        "DELETE FROM calendar_sync WHERE task_id = ?1 AND platform = ?2",
        params![task_id, platform],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command(async)]
pub(crate) fn get_all_calendar_sync_entries(
    app: tauri::AppHandle,
    platform: String,
) -> Result<Vec<CalendarSyncEntryRecord>, String> {
    let conn = open_sqlite(&app)?;
    let mut stmt = conn
        .prepare("SELECT task_id, calendar_event_id, calendar_id, platform, last_synced_at FROM calendar_sync WHERE platform = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![platform], row_to_calendar_sync_entry)
        .map_err(|e| e.to_string())?;
    let mut entries = Vec::new();
    for row in rows {
        entries.push(row.map_err(|e| e.to_string())?);
    }
    Ok(entries)
}

fn get_legacy_config_json_path(app: &tauri::AppHandle) -> PathBuf {
    let by_identifier = app
        .path()
        .app_config_dir()
        .map(|dir| dir.join("config.json"));
    match by_identifier {
        Ok(path) if path.exists() => path,
        _ => get_config_dir(app).join("config.json"),
    }
}

fn get_legacy_data_json_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| get_data_dir(app))
        .join(DATA_FILE_NAME)
}

fn write_missing_config_file(
    config_path: &Path,
    secrets_path: &Path,
    sync_path: Option<String>,
) -> Result<(), String> {
    if config_path.exists() {
        return Ok(());
    }
    let Ok(mut config) = crate::config::read_config_toml_optional_strict(secrets_path) else {
        log::warn!("Config bootstrap left an unreadable secrets file alone extra.releaseCheck=v1.4.0/desktop-config-bootstrap-secrets outcome=skipped-unreadable");
        return Ok(());
    };
    let kept_secrets = config != AppConfigToml::default();
    config.sync_path = sync_path;
    write_config_files(config_path, secrets_path, &config)?;
    if kept_secrets {
        log::info!("Config bootstrap kept the existing secrets extra.releaseCheck=v1.4.0/desktop-config-bootstrap-secrets outcome=kept");
    }
    Ok(())
}

fn bootstrap_storage_layout(app: &tauri::AppHandle) -> Result<(), String> {
    let config_dir = get_config_dir(app);
    let data_dir = get_data_dir(app);
    fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;

    let import_legacy = crate::workspaces::active_workspace_id().is_none();
    let legacy_config: LegacyAppConfigJson = match import_legacy
        .then(|| fs::read_to_string(get_legacy_config_json_path(app)).ok())
        .flatten()
    {
        Some(content) => serde_json::from_str(&content).unwrap_or_default(),
        None => LegacyAppConfigJson::default(),
    };

    write_missing_config_file(
        &get_config_path(app),
        &get_secrets_path(app),
        legacy_config.sync_path.clone(),
    )?;

    let data_path = get_data_path(app);
    cleanup_stale_data_json_backup(&data_path)?;
    if !data_path.exists() {
        let mut legacy_sources = Vec::new();
        if let Some(custom_path) = legacy_config.data_file_path.as_ref() {
            legacy_sources.push(PathBuf::from(custom_path));
        }
        if import_legacy {
            legacy_sources.push(config_dir.join(DATA_FILE_NAME));
            legacy_sources.push(get_legacy_data_json_path(app));
        }
        for source in legacy_sources {
            if !source.exists() {
                continue;
            }
            match read_json_with_retries(&source, 2) {
                Ok(value) => {
                    write_initial_data_json_file(&data_path, &value)?;
                    return Ok(());
                }
                Err(error) => {
                    log::warn!(
                        "Skipping invalid legacy data file {} during bootstrap: {error}",
                        source.display()
                    );
                }
            }
        }

        let initial_data = serde_json::json!({
            "tasks": [],
            "projects": [],
            "settings": {}
        });
        write_initial_data_json_file(&data_path, &initial_data)?;
    }

    Ok(())
}

pub(crate) fn ensure_data_file(app: &tauri::AppHandle) -> Result<(), String> {
    bootstrap_storage_layout(app)
}

#[tauri::command]
pub(crate) async fn get_data(
    app: tauri::AppHandle,
    require_canonical: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if require_canonical == Some(true) {
            read_canonical_sqlite_snapshot(&get_db_path(&app))
        } else {
            static FIRST_READ_LOGGED: std::sync::Once = std::sync::Once::new();
            let started = std::time::Instant::now();
            let (data, source) = load_data_snapshot_with_source(&app)?;
            FIRST_READ_LOGGED.call_once(|| {
                let tasks = data["tasks"].as_array().map_or(0, Vec::len);
                log::info!(
                    "Desktop data read extra.releaseCheck=v1.4.0/desktop-data-read-columns source={source} tasks={tasks} elapsedMs={}",
                    started.elapsed().as_millis()
                );
            });
            Ok(data)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_only_sqlite_snapshot(
    db_path: &Path,
    read: impl FnOnce(&Connection) -> Result<Value, String>,
) -> Result<Value, String> {
    if !db_path.is_file() {
        return Err("canonical SQLite database is unavailable".into());
    }
    let connection =
        Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|error| error.to_string())?;
    with_sqlite_read_transaction(&connection, false, read)
}

fn read_canonical_sqlite_snapshot(db_path: &Path) -> Result<Value, String> {
    read_only_sqlite_snapshot(db_path, |connection| {
        read_sqlite_data_with_settings_validation(connection, true)
    })
}

fn read_trusted_sqlite_for_encryption_upgrade(db_path: &Path) -> Result<Value, String> {
    read_only_sqlite_snapshot(db_path, read_sqlite_data)
        .map_err(|error| format!("SYNC_ENCRYPTION_TRUSTED_LOCAL_REQUIRED: {error}"))
}

#[tauri::command]
pub(crate) async fn read_sync_encryption_trusted_local(
    app: tauri::AppHandle,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_trusted_sqlite_for_encryption_upgrade(&get_db_path(&app))
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn load_data_snapshot(app: &tauri::AppHandle) -> Result<Value, String> {
    load_data_snapshot_with_source(app).map(|(data, _)| data)
}

fn load_data_snapshot_with_source(app: &tauri::AppHandle) -> Result<(Value, &'static str), String> {
    ensure_data_file(app)?;
    let data_path = get_data_path(app);
    let backup_path = data_json_backup_path(&data_path);
    let mut conn = open_sqlite(app).map_err(record_load_error)?;

    if !sqlite_has_any_data(&conn).map_err(record_load_error)? && data_path.exists() {
        if let Ok(value) = read_json_with_retries(&data_path, 2) {
            let _ = fs::copy(&data_path, &backup_path);

            if let Err(error) = migrate_json_to_sqlite(&mut conn, &value) {
                log::warn!(
                    "First-load JSON->SQLite migration failed, using JSON directly: {error}"
                );
                return Ok((value, "data-json"));
            }
            rebuild_fts_atomically(&mut conn)?;
        }
    }

    match read_sqlite_snapshot(&conn).map_err(record_load_error) {
        Ok(value) => {
            DATABASE_DAMAGED_AT_LAST_LOAD.store(false, Ordering::SeqCst);
            Ok((value, "sqlite"))
        }
        Err(primary_err) => {
            if data_path.exists() {
                if let Ok(value) = read_json_with_retries(&data_path, 2) {
                    return Ok((value, "data-json"));
                }
            }
            if backup_path.exists() {
                if let Ok(value) = read_json_with_retries(&backup_path, 2) {
                    return Ok((value, "data-json-backup"));
                }
            }
            Err(primary_err)
        }
    }
}

#[tauri::command]
pub(crate) async fn read_data_json(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let data_path = get_data_path(&app);
        let _publication_guard = lock_data_json_publication();
        cleanup_stale_data_json_backup_unlocked(&data_path)?;
        read_json_with_retries(&data_path, 2).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn save_data(
    app: tauri::AppHandle,
    data: Value,
    baseline_entities: Option<Value>,
    mode: Option<String>,
    expected_data: Option<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || match mode.as_deref() {
        None | Some("merge") => {
            static FIRST_SAVE_LOGGED: std::sync::Once = std::sync::Once::new();
            let started = std::time::Instant::now();
            let canonical =
                persist_data_snapshot_with_retries(&app, &data, baseline_entities.as_ref())?;
            FIRST_SAVE_LOGGED.call_once(|| {
                let tasks = canonical["tasks"].as_array().map_or(0, Vec::len);
                log::info!(
                    "Desktop data saved extra.releaseCheck=v1.4.0/desktop-save-unchanged-rows tasks={tasks} elapsedMs={}",
                    started.elapsed().as_millis()
                );
            });
            Ok(canonical)
        }
        Some("exact") => {
            persist_data_snapshot_exact_with_retries(&app, &data, expected_data.as_ref())
        }
        Some(unsupported) => Err(format!("Unsupported save_data mode: {unsupported}")),
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) const TASK_MUTATION_FOCUSED_COUNT_KEY: &str = "_localApiFocusedTaskCount";
pub(crate) const TASK_MUTATION_PROJECT_NEXT_ORDERS_KEY: &str = "_localApiProjectNextOrders";
pub(crate) const PROJECT_MUTATION_NEXT_ORDER_KEY: &str = "_localApiProjectNextOrder";

#[derive(Debug, Clone, Default)]
pub(crate) struct TaskMutationReadScope {
    task_id: Option<String>,
    project_id: Option<String>,
    section_id: Option<String>,
    area_id: Option<String>,
    include_target_containers: bool,
    include_focus_context: bool,
}

impl TaskMutationReadScope {
    fn normalize_container_id(value: Option<&str>) -> Option<String> {
        value
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    }

    pub(crate) fn existing(task_id: &str, include_target_containers: bool) -> Self {
        Self {
            task_id: Some(task_id.to_string()),
            include_target_containers,
            ..Self::default()
        }
    }

    pub(crate) fn create(
        project_id: Option<&str>,
        section_id: Option<&str>,
        area_id: Option<&str>,
        include_focus_context: bool,
    ) -> Self {
        Self {
            project_id: Self::normalize_container_id(project_id),
            section_id: Self::normalize_container_id(section_id),
            area_id: Self::normalize_container_id(area_id),
            include_focus_context,
            ..Self::default()
        }
    }

    pub(crate) fn patch(
        task_id: &str,
        project_id: Option<&str>,
        section_id: Option<&str>,
        area_id: Option<&str>,
        include_focus_context: bool,
    ) -> Self {
        Self {
            task_id: Some(task_id.to_string()),
            project_id: Self::normalize_container_id(project_id),
            section_id: Self::normalize_container_id(section_id),
            area_id: Self::normalize_container_id(area_id),
            include_target_containers: true,
            include_focus_context,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ProjectMutationReadScope {
    section_id: Option<String>,
    include_sections: bool,
    project_id: Option<String>,
    reopen_task_id: Option<String>,
    area_name: Option<String>,
    target_area_id: Option<String>,
    target_area_supplied: bool,
    include_children: bool,
    include_section_tasks: bool,
    update_area: bool,
}

impl ProjectMutationReadScope {
    pub(crate) fn section_write(target: &crate::local_api::SectionTarget) -> Self {
        use crate::local_api::SectionTarget;
        let mut scope = Self {
            include_sections: true,
            ..Self::default()
        };
        match target {
            SectionTarget::Project(id) => scope.project_id = Some(id.clone()),
            SectionTarget::Section(id) => scope.section_id = Some(id.clone()),
        }
        scope
    }

    pub(crate) fn reopen(task_id: &str) -> Self {
        Self {
            reopen_task_id: Some(task_id.to_string()),
            include_children: true,
            include_section_tasks: true,
            ..Self::default()
        }
    }

    pub(crate) fn area_create(name: &str) -> Self {
        Self {
            area_name: Some(crate::local_api::trim_area_name(name).to_lowercase()),
            ..Self::default()
        }
    }

    pub(crate) fn area_update(area_id: &str) -> Self {
        Self {
            target_area_id: Some(area_id.to_string()),
            target_area_supplied: true,
            update_area: true,
            ..Self::default()
        }
    }

    pub(crate) fn lifecycle(project_id: &str) -> Self {
        Self {
            project_id: Some(project_id.to_string()),
            include_children: true,
            include_section_tasks: true,
            ..Self::default()
        }
    }

    pub(crate) fn create(target_area_id: Option<&str>) -> Self {
        Self {
            target_area_id: TaskMutationReadScope::normalize_container_id(target_area_id),
            target_area_supplied: true,
            ..Self::default()
        }
    }

    pub(crate) fn patch(
        project_id: &str,
        target_area_id: Option<&str>,
        target_area_supplied: bool,
        include_children: bool,
    ) -> Self {
        Self {
            project_id: Some(project_id.to_string()),
            target_area_id: TaskMutationReadScope::normalize_container_id(target_area_id),
            target_area_supplied,
            include_children,
            ..Self::default()
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct ProjectMutationRows {
    pub(crate) areas: Vec<Value>,
    pub(crate) projects: Vec<Value>,
    pub(crate) tasks: Vec<Value>,
    pub(crate) sections: Vec<Value>,
}

#[derive(Debug, Default)]
struct TaskMutationReadStats {
    statements: usize,
    rows: usize,
    task_rows: usize,
}

fn push_unique_entity(entities: &mut Vec<Value>, entity: Value) {
    let Some(id) = entity.get("id").and_then(Value::as_str) else {
        return;
    };
    if entities
        .iter()
        .any(|existing| existing.get("id").and_then(Value::as_str) == Some(id))
    {
        return;
    }
    entities.push(entity);
}

fn push_unique_id(ids: &mut Vec<String>, id: Option<&str>) {
    let Some(id) = id.map(str::trim).filter(|id| !id.is_empty()) else {
        return;
    };
    if !ids.iter().any(|existing| existing == id) {
        ids.push(id.to_string());
    }
}

fn read_scoped_task(
    conn: &Connection,
    task_id: &str,
    stats: &mut TaskMutationReadStats,
) -> Result<Option<Value>, String> {
    stats.statements += 1;
    let task = conn
        .query_row(
            "SELECT * FROM tasks WHERE id = ?1",
            [task_id],
            row_to_task_value,
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if task.is_some() {
        stats.rows += 1;
        stats.task_rows += 1;
    }
    Ok(task)
}

fn load_scoped_project(
    conn: &Connection,
    project_id: &str,
    projects: &mut Vec<Value>,
    stats: &mut TaskMutationReadStats,
) -> Result<(), String> {
    if projects
        .iter()
        .any(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
    {
        return Ok(());
    }
    stats.statements += 1;
    let project = conn
        .query_row(
            "SELECT * FROM projects WHERE id = ?1",
            [project_id],
            row_to_project_value,
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(project) = project {
        stats.rows += 1;
        projects.push(project);
    }
    Ok(())
}

fn load_scoped_section(
    conn: &Connection,
    section_id: &str,
    sections: &mut Vec<Value>,
    stats: &mut TaskMutationReadStats,
) -> Result<Option<String>, String> {
    if let Some(section) = sections
        .iter()
        .find(|section| section.get("id").and_then(Value::as_str) == Some(section_id))
    {
        return Ok(section
            .get("projectId")
            .and_then(Value::as_str)
            .map(str::to_string));
    }
    stats.statements += 1;
    let section = conn
        .query_row(
            "SELECT * FROM sections WHERE id = ?1",
            [section_id],
            row_to_section_value,
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(section) = section {
        stats.rows += 1;
        let project_id = section
            .get("projectId")
            .and_then(Value::as_str)
            .map(str::to_string);
        sections.push(section);
        return Ok(project_id);
    }
    Ok(None)
}

fn load_scoped_area(
    conn: &Connection,
    area_id: &str,
    areas: &mut Vec<Value>,
    stats: &mut TaskMutationReadStats,
) -> Result<(), String> {
    if areas
        .iter()
        .any(|area| area.get("id").and_then(Value::as_str) == Some(area_id))
    {
        return Ok(());
    }
    stats.statements += 1;
    let area = conn
        .query_row(
            "SELECT id, name, color, deletedAt FROM areas WHERE id = ?1",
            [area_id],
            |row| {
                let mut area = Map::new();
                area.insert("id".to_string(), Value::String(row.get("id")?));
                if let Some(name) = row.get::<_, Option<String>>("name")? {
                    area.insert("name".to_string(), Value::String(name));
                }
                if let Some(color) = row.get::<_, Option<String>>("color")? {
                    area.insert("color".to_string(), Value::String(color));
                }
                if let Some(deleted_at) = row.get::<_, Option<String>>("deletedAt")? {
                    area.insert("deletedAt".to_string(), Value::String(deleted_at));
                }
                Ok(Value::Object(area))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(area) = area {
        stats.rows += 1;
        areas.push(area);
    }
    Ok(())
}

fn append_scoped_task_rows<P>(
    conn: &Connection,
    sql: &str,
    params: P,
    tasks: &mut Vec<Value>,
    stats: &mut TaskMutationReadStats,
) -> Result<(), String>
where
    P: rusqlite::Params,
{
    stats.statements += 1;
    let mut statement = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params, task_rows_mapper())
        .map_err(|e| e.to_string())?;
    for row in rows {
        stats.rows += 1;
        stats.task_rows += 1;
        push_unique_entity(tasks, row.map_err(|e| e.to_string())?);
    }
    Ok(())
}

fn read_task_mutation_data(
    conn: &Connection,
    scope: &TaskMutationReadScope,
    now: OffsetDateTime,
) -> Result<(Value, TaskMutationReadStats), String> {
    let mut stats = TaskMutationReadStats::default();
    let mut tasks = Vec::new();
    let mut projects = Vec::new();
    let mut sections = Vec::new();
    let mut areas = Vec::new();

    let target = if let Some(task_id) = scope.task_id.as_deref() {
        let task = read_scoped_task(conn, task_id, &mut stats)?;
        if let Some(task) = task.as_ref() {
            tasks.push(task.clone());
        }
        task
    } else {
        None
    };

    let mut project_ids = Vec::new();
    let mut section_ids = Vec::new();
    let mut area_ids = Vec::new();
    push_unique_id(&mut project_ids, scope.project_id.as_deref());
    push_unique_id(&mut section_ids, scope.section_id.as_deref());
    push_unique_id(&mut area_ids, scope.area_id.as_deref());
    if scope.include_target_containers {
        if let Some(task) = target.as_ref() {
            push_unique_id(
                &mut project_ids,
                task.get("projectId").and_then(Value::as_str),
            );
            push_unique_id(
                &mut section_ids,
                task.get("sectionId").and_then(Value::as_str),
            );
            push_unique_id(&mut area_ids, task.get("areaId").and_then(Value::as_str));
        }
    }

    let mut section_project_ids = Vec::new();
    for section_id in &section_ids {
        let project_id = load_scoped_section(conn, section_id, &mut sections, &mut stats)?;
        push_unique_id(&mut section_project_ids, project_id.as_deref());
    }
    for project_id in section_project_ids {
        push_unique_id(&mut project_ids, Some(&project_id));
    }
    for project_id in &project_ids {
        load_scoped_project(conn, project_id, &mut projects, &mut stats)?;
    }
    for area_id in &area_ids {
        load_scoped_area(conn, area_id, &mut areas, &mut stats)?;
    }

    let requested_section_project_id = scope.section_id.as_deref().and_then(|section_id| {
        sections
            .iter()
            .find(|section| section.get("id").and_then(Value::as_str) == Some(section_id))
            .and_then(|section| section.get("projectId"))
            .and_then(Value::as_str)
    });
    let destination_project_id = scope.project_id.as_deref().or(requested_section_project_id);
    let current_project_id = target
        .as_ref()
        .and_then(|task| task.get("projectId"))
        .and_then(Value::as_str);
    let destination_next_order = if target.is_some()
        && destination_project_id.is_some()
        && destination_project_id != current_project_id
    {
        let project_id = destination_project_id.expect("checked above");
        stats.statements += 1;
        let max_order: Option<f64> = conn
            .query_row(
                "SELECT MAX(orderNum) FROM tasks
                 WHERE projectId = ?1
                   AND (deletedAt IS NULL OR trim(deletedAt) = '')",
                [project_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        stats.rows += 1;
        Some((
            project_id.to_string(),
            max_order.filter(|order| order.is_finite()).unwrap_or(-1.0) + 1.0,
        ))
    } else {
        None
    };

    stats.statements += 1;
    let settings_raw: Option<String> = conn
        .query_row("SELECT data FROM settings WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if settings_raw.is_some() {
        stats.rows += 1;
    }
    let settings = parse_json_value(settings_raw)
        .as_object()
        .cloned()
        .unwrap_or_default();

    let mut focused_count = None;
    if scope.include_focus_context
        && (scope.task_id.is_none()
            || target.as_ref().is_some_and(|task| {
                task.as_object().is_some_and(|task| {
                    !crate::local_api::local_api_task_is_counted_as_focused(
                        task,
                        now,
                        &crate::local_query::local_wall,
                    )
                })
            }))
    {
        stats.statements += 1;
        let today = crate::local_query::local_wall(now)
            .map(|value| value.date())
            .unwrap_or_else(|| now.to_offset(time::UtcOffset::UTC).date())
            .to_string();

        let count: i64 = conn
            .query_row(
                "WITH focus_values AS (
                   SELECT startTime, dueDate, reviewAt, recurrence,
                     CASE WHEN julianday(startTime) IS NOT NULL
                       AND date(substr(startTime, 1, 10), '+0 days') = substr(startTime, 1, 10)
                       AND (length(startTime) = 10 OR substr(startTime, 11, 1) IN ('T', 't'))
                       THEN CASE WHEN upper(substr(startTime, -1, 1)) = 'Z'
                         OR (substr(startTime, -6, 1) IN ('+', '-')
                           AND substr(startTime, -3, 1) = ':')
                         THEN COALESCE(date(startTime, 'localtime'), date(startTime))
                         ELSE substr(startTime, 1, 10)
                       END
                     END AS startDay,
                     CASE WHEN julianday(dueDate) IS NOT NULL
                       AND date(substr(dueDate, 1, 10), '+0 days') = substr(dueDate, 1, 10)
                       AND (length(dueDate) = 10 OR substr(dueDate, 11, 1) IN ('T', 't'))
                       THEN CASE WHEN upper(substr(dueDate, -1, 1)) = 'Z'
                         OR (substr(dueDate, -6, 1) IN ('+', '-')
                           AND substr(dueDate, -3, 1) = ':')
                         THEN COALESCE(date(dueDate, 'localtime'), date(dueDate))
                         ELSE substr(dueDate, 1, 10)
                       END
                     END AS dueDay,
                     CASE WHEN julianday(reviewAt) IS NOT NULL
                       AND date(substr(reviewAt, 1, 10), '+0 days') = substr(reviewAt, 1, 10)
                       AND (length(reviewAt) = 10 OR substr(reviewAt, 11, 1) IN ('T', 't'))
                       THEN CASE WHEN upper(substr(reviewAt, -1, 1)) = 'Z'
                         OR (substr(reviewAt, -6, 1) IN ('+', '-')
                           AND substr(reviewAt, -3, 1) = ':')
                         THEN COALESCE(date(reviewAt, 'localtime'), date(reviewAt))
                         ELSE substr(reviewAt, 1, 10)
                       END
                     END AS reviewDay
                   FROM tasks
                   WHERE isFocusedToday = 1
                     AND (deletedAt IS NULL OR trim(deletedAt) = '')
                     AND status NOT IN ('done', 'reference', 'archived')
                 ), focused AS (
                   SELECT CASE
                     WHEN startDay IS NOT NULL THEN startDay
                     WHEN json_valid(recurrence)
                       AND COALESCE(json_extract(recurrence, '$.rule'), json_extract(recurrence, '$'))
                         IN ('daily', 'weekly', 'monthly', 'yearly')
                     THEN CASE
                       WHEN dueDay IS NULL THEN reviewDay
                       WHEN reviewDay IS NULL THEN dueDay
                       WHEN dueDay <= reviewDay THEN dueDay
                       ELSE reviewDay
                     END
                   END AS deferDate
                   FROM focus_values
                 )
                 SELECT COUNT(*) FROM (
                   SELECT 1 FROM focused
                   WHERE deferDate IS NULL OR deferDate <= ?1
                   LIMIT 10
                 )",
                [today],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        stats.rows += 1;
        focused_count = Some(count.max(0) as u64);

        let focus_section_id = scope
            .section_id
            .as_deref()
            .or_else(|| target.as_ref()?.get("sectionId")?.as_str());
        let focus_project_id = scope
            .project_id
            .as_deref()
            .or_else(|| {
                focus_section_id.and_then(|section_id| {
                    sections
                        .iter()
                        .find(|section| {
                            section.get("id").and_then(Value::as_str) == Some(section_id)
                        })
                        .and_then(|section| section.get("projectId"))
                        .and_then(Value::as_str)
                })
            })
            .or(current_project_id)
            .map(str::to_string);
        if let Some(project_id) = focus_project_id.as_deref() {
            if let Some(project) = projects
                .iter()
                .find(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
            {
                let is_sequential =
                    project.get("isSequential").and_then(Value::as_bool) == Some(true);
                let per_section_flow = !is_sequential
                    && project.get("perSectionFlow").and_then(Value::as_bool) == Some(true);
                if is_sequential || per_section_flow {
                    let section_scoped = per_section_flow
                        || project.get("sequentialScope").and_then(Value::as_str)
                            == Some("section");

                    if section_scoped && scope.task_id.is_none() {
                        if let Some(section_id) = focus_section_id {
                            if !sections.iter().any(|section| {
                                section.get("id").and_then(Value::as_str) == Some(section_id)
                            }) {
                                load_scoped_section(conn, section_id, &mut sections, &mut stats)?;
                            }
                        }
                    } else {
                        stats.statements += 1;
                        let mut section_stmt = conn
                            .prepare(
                                "SELECT * FROM sections
                                 WHERE projectId = ?1
                                   AND (deletedAt IS NULL OR trim(deletedAt) = '')",
                            )
                            .map_err(|e| e.to_string())?;
                        let section_rows = section_stmt
                            .query_map([project_id], row_to_section_value)
                            .map_err(|e| e.to_string())?;
                        for row in section_rows {
                            stats.rows += 1;
                            push_unique_entity(&mut sections, row.map_err(|e| e.to_string())?);
                        }
                    }

                    if section_scoped && scope.task_id.is_none() {
                        if let Some(section_id) = focus_section_id {
                            append_scoped_task_rows(
                                conn,
                                "SELECT * FROM tasks
                                 WHERE projectId = ?1 AND sectionId = ?2
                                   AND (deletedAt IS NULL OR trim(deletedAt) = '')
                                   AND status IN ('inbox', 'next', 'waiting', 'someday')
                                   AND (isFocusedToday = 1 OR status IN ('next', 'waiting') OR reviewAt IS NOT NULL)",
                                params![project_id, section_id],
                                &mut tasks,
                                &mut stats,
                            )?;
                        } else {
                            append_scoped_task_rows(
                                conn,
                                "SELECT * FROM tasks
                                 WHERE projectId = ?1 AND sectionId IS NULL
                                   AND (deletedAt IS NULL OR trim(deletedAt) = '')
                                   AND status IN ('inbox', 'next', 'waiting', 'someday')
                                   AND (isFocusedToday = 1 OR status IN ('next', 'waiting') OR reviewAt IS NOT NULL)",
                                [project_id],
                                &mut tasks,
                                &mut stats,
                            )?;
                        }
                    } else {
                        append_scoped_task_rows(
                            conn,
                            "SELECT * FROM tasks
                             WHERE projectId = ?1
                               AND (deletedAt IS NULL OR trim(deletedAt) = '')
                               AND status IN ('inbox', 'next', 'waiting', 'someday')
                               AND (isFocusedToday = 1 OR status IN ('next', 'waiting') OR reviewAt IS NOT NULL)",
                            [project_id],
                            &mut tasks,
                            &mut stats,
                        )?;
                    }
                }
            }
        }
    }

    let mut data = serde_json::json!({
        "tasks": tasks,
        "projects": projects,
        "sections": sections,
        "areas": areas,
        "people": [],
        "settings": Value::Object(settings),
    });
    if let Some(count) = focused_count {
        data.as_object_mut()
            .expect("scoped task data is an object")
            .insert(
                TASK_MUTATION_FOCUSED_COUNT_KEY.to_string(),
                Value::Number(count.into()),
            );
    }
    if let Some((project_id, next_order)) = destination_next_order {
        let mut orders = serde_json::Map::new();
        let order = serde_json::Number::from_f64(next_order)
            .ok_or_else(|| "Invalid destination task order".to_string())?;
        orders.insert(project_id, Value::Number(order));
        data.as_object_mut()
            .expect("scoped task data is an object")
            .insert(
                TASK_MUTATION_PROJECT_NEXT_ORDERS_KEY.to_string(),
                Value::Object(orders),
            );
    }
    Ok((data, stats))
}

fn read_project_mutation_data(
    conn: &Connection,
    scope: &ProjectMutationReadScope,
) -> Result<(Value, TaskMutationReadStats), String> {
    let mut stats = TaskMutationReadStats::default();
    let mut projects = Vec::new();
    let mut tasks = Vec::new();
    let mut sections = Vec::new();
    let mut areas = Vec::new();

    let mut project_id = scope.project_id.clone();
    if let Some(id) = scope.section_id.as_deref() {
        project_id = load_scoped_section(conn, id, &mut sections, &mut stats)?;
    }
    let mut source_area_id = None;
    if let Some(task_id) = scope.reopen_task_id.as_deref() {
        if let Some(task) = read_scoped_task(conn, task_id, &mut stats)? {
            source_area_id = task
                .get("areaId")
                .and_then(Value::as_str)
                .map(str::to_string);
            project_id = task
                .get("projectId")
                .and_then(Value::as_str)
                .map(str::to_string);
            if let Some(section_id) = task.get("sectionId").and_then(Value::as_str) {
                let owner = load_scoped_section(conn, section_id, &mut sections, &mut stats)?;
                if project_id.is_none() {
                    project_id = owner;
                }
            }
            tasks.push(task);
        }
    }

    if scope.update_area || scope.area_name.is_some() {
        stats.statements += 1;
        let mut statement = conn
            .prepare("SELECT * FROM areas")
            .map_err(|e| e.to_string())?;
        for row in statement
            .query_map([], row_to_area_value)
            .map_err(|e| e.to_string())?
        {
            areas.push(row.map_err(|e| e.to_string())?);
            stats.rows += 1;
        }
        let selected_area = scope.area_name.as_ref().and_then(|name| {
            let matches = |area: &&Value| {
                area["name"].as_str().is_some_and(|value| {
                    crate::local_api::trim_area_name(value).to_lowercase() == *name
                })
            };
            areas
                .iter()
                .filter(matches)
                .find(|area| {
                    !area
                        .get("deletedAt")
                        .and_then(Value::as_str)
                        .is_some_and(|value| !value.is_empty())
                })
                .or_else(|| {
                    areas.iter().filter(matches).find(|area| {
                        area.get("deletedAt")
                            .and_then(Value::as_str)
                            .is_some_and(|value| !value.is_empty())
                    })
                })
        });
        let area_id = selected_area
            .and_then(|area| area["id"].as_str())
            .map(str::to_string)
            .or_else(|| scope.target_area_id.clone());
        let restoring_area = scope.area_name.is_some()
            && selected_area.is_some_and(|area| {
                area.get("deletedAt")
                    .and_then(Value::as_str)
                    .is_some_and(|value| !value.is_empty())
            });
        stats.statements += 1;
        let mut statement = conn
            .prepare("SELECT * FROM projects WHERE areaId = ?1")
            .map_err(|e| e.to_string())?;
        for row in statement
            .query_map([area_id.as_deref()], row_to_project_value)
            .map_err(|e| e.to_string())?
        {
            projects.push(row.map_err(|e| e.to_string())?);
            stats.rows += 1;
        }
        if restoring_area {
            let mut statement = conn.prepare("SELECT * FROM sections WHERE projectId IN (SELECT id FROM projects WHERE areaId = ?1)").map_err(|error| error.to_string())?;
            stats.statements += 1;
            for row in statement
                .query_map([area_id.as_deref()], row_to_section_value)
                .map_err(|error| error.to_string())?
            {
                sections.push(row.map_err(|error| error.to_string())?);
                stats.rows += 1;
            }
            append_scoped_task_rows(conn, "SELECT * FROM tasks WHERE areaId = ?1 OR projectId IN (SELECT id FROM projects WHERE areaId = ?1)", [area_id.as_deref()], &mut tasks, &mut stats)?;
        }
    }

    if let Some(project_id) = project_id.as_deref() {
        load_scoped_project(conn, project_id, &mut projects, &mut stats)?;
        if scope.include_children {
            append_scoped_task_rows(
                conn,
                if scope.include_section_tasks {
                    "SELECT * FROM tasks WHERE projectId = ?1 OR sectionId IN
                     (SELECT id FROM sections WHERE projectId = ?1)"
                } else {
                    "SELECT * FROM tasks WHERE projectId = ?1"
                },
                [project_id],
                &mut tasks,
                &mut stats,
            )?;
        }
        if scope.include_children || scope.include_sections {
            stats.statements += 1;
            let mut statement = conn
                .prepare("SELECT * FROM sections WHERE projectId = ?1")
                .map_err(|e| e.to_string())?;
            let rows = statement
                .query_map([project_id], row_to_section_value)
                .map_err(|e| e.to_string())?;
            for row in rows {
                push_unique_entity(&mut sections, row.map_err(|e| e.to_string())?);
                stats.rows += 1;
            }
        }
    }

    if let Some(area_id) = source_area_id.as_deref() {
        load_scoped_area(conn, area_id, &mut areas, &mut stats)?;
    }

    let current_area_id = projects
        .first()
        .and_then(|project| project.get("areaId"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let target_area_id = if scope.target_area_supplied {
        scope.target_area_id.clone()
    } else {
        current_area_id
    };
    if let Some(area_id) = target_area_id.as_deref() {
        load_scoped_area(conn, area_id, &mut areas, &mut stats)?;
    }

    stats.statements += 1;
    let max_order: Option<f64> = if let Some(area_id) = target_area_id.as_deref() {
        conn.query_row(
            "SELECT MAX(orderNum) FROM projects WHERE areaId = ?1",
            [area_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?
    } else {
        conn.query_row(
            "SELECT MAX(orderNum) FROM projects WHERE areaId IS NULL OR trim(areaId) = ''",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?
    };
    stats.rows += 1;
    let next_order = max_order.filter(|order| order.is_finite()).unwrap_or(-1.0) + 1.0;

    stats.statements += 1;
    let settings_raw: Option<String> = conn
        .query_row("SELECT data FROM settings WHERE id = 1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if settings_raw.is_some() {
        stats.rows += 1;
    }
    let settings = parse_json_value(settings_raw)
        .as_object()
        .cloned()
        .unwrap_or_default();
    let order = serde_json::Number::from_f64(next_order)
        .ok_or_else(|| "Invalid destination project order".to_string())?;

    let mut data = serde_json::json!({
        "tasks": tasks,
        "projects": projects,
        "sections": sections,
        "areas": areas,
        "people": [],
        "settings": Value::Object(settings),
    });
    data.as_object_mut()
        .expect("scoped project data is an object")
        .insert(
            PROJECT_MUTATION_NEXT_ORDER_KEY.to_string(),
            Value::Number(order),
        );
    Ok((data, stats))
}

fn normalized_project_repeat_interval(
    count: Option<i64>,
    unit: Option<&str>,
) -> Option<(i64, &str)> {
    let count = count.filter(|count| (1..=1200).contains(count))?;
    let unit = unit.filter(|unit| matches!(*unit, "day" | "week" | "month" | "year"))?;
    Some((count, unit))
}

fn project_repeat_interval(project: &Value) -> Option<(i64, &str)> {
    let (count, unit) = match (
        project.get("repeatAfterCount"),
        project.get("repeatAfterUnit"),
    ) {
        (None, None) => (project.get("repeatAfterMonths"), Some("month")),
        (count, unit) => (count, unit.and_then(Value::as_str)),
    };
    let count = count
        .and_then(Value::as_f64)
        .filter(|count| count.fract() == 0.0)
        .map(|count| count as i64);
    normalized_project_repeat_interval(count, unit)
}

fn replace_project_row(conn: &Connection, project: &Value) -> Result<(), String> {
    project
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "Project id is required".to_string())?;
    let tag_ids_json = json_str_or_default(project.get("tagIds"), "[]");
    let attachments_json = json_str(project.get("attachments"));
    let view_section_ids_json = json_str(project.get("viewSectionIds"));
    let normalized_rev = normalized_revision_for_storage(project.get("rev"));
    let normalized_rev_by = normalized_rev_by(project.get("revBy"));
    let (repeat_after_count, repeat_after_unit) = project_repeat_interval(project).unzip();
    conn.execute(
        "INSERT INTO projects (id, title, status, color, orderNum, tagIds, isSequential, sequentialScope, taskSortBy, isFocused, supportNotes, attachments, dueDate, reviewAt, areaId, areaTitle, rev, revBy, createdAt, updatedAt, deletedAt, purgedAt, startDate, cancelledAt, viewSectionIds, archivedAt, colorOverride, perSectionFlow, calendarReference, repeatAfterCount, repeatAfterUnit)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)
         ON CONFLICT(id) DO UPDATE SET
           title=excluded.title, status=excluded.status, color=excluded.color, orderNum=excluded.orderNum,
           tagIds=excluded.tagIds, isSequential=excluded.isSequential, sequentialScope=excluded.sequentialScope,
           taskSortBy=excluded.taskSortBy, isFocused=excluded.isFocused, supportNotes=excluded.supportNotes,
           attachments=excluded.attachments, dueDate=excluded.dueDate, reviewAt=excluded.reviewAt,
           areaId=excluded.areaId, areaTitle=excluded.areaTitle, rev=excluded.rev, revBy=excluded.revBy,
           createdAt=excluded.createdAt, updatedAt=excluded.updatedAt, deletedAt=excluded.deletedAt,
           purgedAt=excluded.purgedAt, startDate=excluded.startDate, cancelledAt=excluded.cancelledAt,
           viewSectionIds=excluded.viewSectionIds, archivedAt=excluded.archivedAt, colorOverride=excluded.colorOverride,
           perSectionFlow=excluded.perSectionFlow, calendarReference=excluded.calendarReference,
           repeatAfterCount=excluded.repeatAfterCount, repeatAfterUnit=excluded.repeatAfterUnit",
        params![
            project.get("id").and_then(Value::as_str).unwrap_or_default(),
            project.get("title").and_then(Value::as_str).unwrap_or_default(),
            project.get("status").and_then(Value::as_str).unwrap_or("active"),
            project
                .get("color")
                .and_then(Value::as_str)
                .unwrap_or("#6B7280"),
            project.get("order").and_then(Value::as_f64),
            tag_ids_json,
            project
                .get("isSequential")
                .and_then(Value::as_bool)
                .unwrap_or(false) as i32,
            project.get("sequentialScope").and_then(Value::as_str),
            normalize_project_task_sort_by(project.get("taskSortBy").and_then(Value::as_str)),
            project
                .get("isFocused")
                .and_then(Value::as_bool)
                .unwrap_or(false) as i32,
            project.get("supportNotes").and_then(Value::as_str),
            attachments_json,
            project.get("dueDate").and_then(Value::as_str),
            project.get("reviewAt").and_then(Value::as_str),
            project.get("areaId").and_then(Value::as_str),
            project.get("areaTitle").and_then(Value::as_str),
            normalized_rev,
            normalized_rev_by.as_deref(),
            project
                .get("createdAt")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            project
                .get("updatedAt")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            project.get("deletedAt").and_then(Value::as_str),
            project.get("purgedAt").and_then(Value::as_str),
            project.get("startDate").and_then(Value::as_str),
            project.get("cancelledAt").and_then(Value::as_str),
            view_section_ids_json,
            project.get("archivedAt").and_then(Value::as_str),
            project.get("colorOverride").and_then(Value::as_str),
            project
                .get("perSectionFlow")
                .and_then(Value::as_bool)
                .map(|v| v as i32),
            project.get("calendarReference").map(Value::to_string),
            repeat_after_count,
            repeat_after_unit,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn replace_project_mutation_section_row(conn: &Connection, section: &Value) -> Result<(), String> {
    section
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "Section id is required".to_string())?;
    let normalized_rev = normalized_revision_for_storage(section.get("rev"));
    let normalized_rev_by = normalized_rev_by(section.get("revBy"));
    conn.execute(
        "INSERT INTO sections (id, projectId, title, description, orderNum, isCollapsed, rev, revBy, createdAt, updatedAt, deletedAt, deletedAtBeforeProjectArchive, projectArchivedAt, isSequential)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(id) DO UPDATE SET
           projectId=excluded.projectId, title=excluded.title, description=excluded.description,
           orderNum=excluded.orderNum, isCollapsed=excluded.isCollapsed, rev=excluded.rev,
           revBy=excluded.revBy, createdAt=excluded.createdAt, updatedAt=excluded.updatedAt,
           deletedAt=excluded.deletedAt, deletedAtBeforeProjectArchive=excluded.deletedAtBeforeProjectArchive,
           projectArchivedAt=excluded.projectArchivedAt, isSequential=excluded.isSequential",
        params![
            section.get("id").and_then(Value::as_str).unwrap_or_default(),
            section
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            section
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            section.get("description").and_then(Value::as_str),
            section.get("order").and_then(Value::as_f64),
            section
                .get("isCollapsed")
                .and_then(Value::as_bool)
                .unwrap_or(false) as i32,
            normalized_rev,
            normalized_rev_by.as_deref(),
            section
                .get("createdAt")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            section
                .get("updatedAt")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            section.get("deletedAt").and_then(Value::as_str),
            section
                .get("deletedAtBeforeProjectArchive")
                .and_then(Value::as_str),
            section.get("projectArchivedAt").and_then(Value::as_str),
            section
                .get("isSequential")
                .and_then(Value::as_bool)
                .map(|v| v as i32),
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn mutate_project_rows_with_retries<T, F>(
    app: &tauri::AppHandle,
    scope: ProjectMutationReadScope,
    mut mutate: F,
) -> Result<(T, Value), String>
where
    F: FnMut(&mut Value) -> Result<(T, ProjectMutationRows), String>,
{
    ensure_task_mutation_storage_ready(app)?;
    let data_path = get_data_path(app);
    for attempt in 0..STORAGE_RETRY_ATTEMPTS {
        let conn = open_sqlite(app)?;
        match commit_project_row_mutation(&conn, &scope, &mut mutate) {
            Ok((result, fallback, _read_stats)) => {
                let canonical = match stable_sqlite_snapshot_with_version(&conn) {
                    Ok((canonical, data_version)) => {
                        publish_task_data_json(&conn, &data_path, canonical, data_version)
                    }
                    Err(error) => {
                        log::warn!(
                            "Project mutation committed but canonical recovery refresh failed: {error}"
                        );
                        fallback
                    }
                };
                return Ok((result, canonical));
            }
            Err(error) => {
                let can_retry =
                    is_retryable_storage_error(&error) && attempt + 1 < STORAGE_RETRY_ATTEMPTS;
                if can_retry {
                    let delay = STORAGE_RETRY_BASE_DELAY_MS * (attempt as u64 + 1);
                    std::thread::sleep(Duration::from_millis(delay));
                    continue;
                }
                return Err(error);
            }
        }
    }
    Err("Failed to mutate project rows".to_string())
}

fn upsert_project_mutation_area_row(conn: &Connection, area: &Value) -> Result<(), String> {
    let id = area["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or("Area id is required")?;
    let rev_by = normalized_rev_by(area.get("revBy"));
    conn.execute("INSERT INTO areas (id, name, color, icon, orderNum, deletedAt, deletedAtBeforeProjectArchive, projectArchivedAt, rev, revBy, createdAt, updatedAt)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, color=excluded.color, icon=excluded.icon, orderNum=excluded.orderNum,
        deletedAt=excluded.deletedAt, deletedAtBeforeProjectArchive=excluded.deletedAtBeforeProjectArchive,
        projectArchivedAt=excluded.projectArchivedAt, rev=excluded.rev, revBy=excluded.revBy, createdAt=excluded.createdAt, updatedAt=excluded.updatedAt",
        params![id, area["name"].as_str(), area["color"].as_str(), area["icon"].as_str(), area["order"].as_f64(),
            area["deletedAt"].as_str(), area["deletedAtBeforeProjectArchive"].as_str(), area["projectArchivedAt"].as_str(),
            normalized_revision_for_storage(area.get("rev")), rev_by.as_deref(), area["createdAt"].as_str(), area["updatedAt"].as_str()],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

fn commit_project_row_mutation<T, F>(
    conn: &Connection,
    scope: &ProjectMutationReadScope,
    mutate: &mut F,
) -> Result<(T, Value, TaskMutationReadStats), String>
where
    F: FnMut(&mut Value) -> Result<(T, ProjectMutationRows), String>,
{
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        let (mut canonical, read_stats) = read_project_mutation_data(conn, scope)?;
        let stored = canonical.clone();
        let (result, mut changed) = mutate(&mut canonical)?;
        crate::local_api::drop_empty_writes(&stored, &mut canonical, &mut changed);
        for area in changed.areas {
            upsert_project_mutation_area_row(conn, &area)?;
        }
        let mut written_ids = HashSet::new();
        for project in changed.projects {
            let project_id = project
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| "Project id is required".to_string())?;
            if written_ids.insert(project_id.to_string()) {
                replace_project_row(conn, &project)?;
            }
        }
        written_ids.clear();
        for section in changed.sections {
            let section_id = section
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| "Section id is required".to_string())?;
            if written_ids.insert(section_id.to_string()) {
                replace_project_mutation_section_row(conn, &section)?;
            }
        }
        written_ids.clear();
        for task in changed.tasks {
            let task_id = task
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| "Task id is required".to_string())?;
            if written_ids.insert(task_id.to_string()) {
                replace_task_row(conn, &task)?;
            }
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok((result, canonical, read_stats))
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

fn ensure_task_mutation_storage_ready(app: &tauri::AppHandle) -> Result<(), String> {
    ensure_data_file(app)?;
    let conn = open_sqlite(app)?;
    let needs_first_load = !sqlite_has_any_data(&conn)?;
    drop(conn);
    if needs_first_load {
        load_data_snapshot(app)?;
    }
    Ok(())
}

pub(crate) fn mutate_task_rows_with_retries<T, F>(
    app: &tauri::AppHandle,
    scope: TaskMutationReadScope,
    mutate: F,
) -> Result<(T, Value), String>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: FnMut(&mut Value) -> Result<(T, Vec<Value>), String>,
{
    mutate_task_rows_with_receipt_retries(app, scope, None, mutate)
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct TaskCreateReceipt {
    pub(crate) credential_digest: Option<String>,
    pub(crate) request_token: String,
    pub(crate) fingerprint: String,
}

pub(crate) fn mutate_task_rows_with_receipt_retries<T, F>(
    app: &tauri::AppHandle,
    scope: TaskMutationReadScope,
    receipt: Option<&TaskCreateReceipt>,
    mut mutate: F,
) -> Result<(T, Value), String>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: FnMut(&mut Value) -> Result<(T, Vec<Value>), String>,
{
    ensure_task_mutation_storage_ready(app)?;
    let data_path = get_data_path(app);
    for attempt in 0..STORAGE_RETRY_ATTEMPTS {
        let conn = open_sqlite(app)?;
        match commit_task_row_mutation_with_receipt(
            &conn,
            &scope,
            receipt,
            OffsetDateTime::now_utc().unix_timestamp(),
            &mut mutate,
        ) {
            Ok((result, fallback, _read_stats, changed)) => {
                if !changed {
                    return Ok((result, fallback));
                }
                let canonical = match stable_sqlite_snapshot_with_version(&conn) {
                    Ok((canonical, data_version)) => {
                        publish_task_data_json(&conn, &data_path, canonical, data_version)
                    }
                    Err(error) => {
                        log::warn!(
                            "Task mutation committed but canonical recovery refresh failed: {error}"
                        );
                        fallback
                    }
                };
                return Ok((result, canonical));
            }
            Err(error) => {
                let can_retry =
                    is_retryable_storage_error(&error) && attempt + 1 < STORAGE_RETRY_ATTEMPTS;
                if can_retry {
                    let delay = STORAGE_RETRY_BASE_DELAY_MS * (attempt as u64 + 1);
                    std::thread::sleep(Duration::from_millis(delay));
                    continue;
                }
                return Err(error);
            }
        }
    }
    Err("Failed to mutate task rows".to_string())
}

#[cfg(test)]
pub(crate) fn local_operation_test_seed(conn: &mut Connection, data: &Value) -> Result<(), String> {
    conn.execute_batch(SQLITE_SCHEMA)
        .map_err(|error| error.to_string())?;
    migrate_json_to_sqlite(conn, data)
}

#[cfg(test)]
pub(crate) fn local_project_operation_test_commit<F>(
    conn: &Connection,
    scope: ProjectMutationReadScope,
    mut mutate: F,
) -> Result<Value, String>
where
    F: FnMut(&mut Value) -> Result<((), ProjectMutationRows), String>,
{
    commit_project_row_mutation(conn, &scope, &mut mutate)?;
    read_sqlite_data(conn)
}

#[cfg(test)]
pub(crate) fn local_operation_test_commit<F>(
    conn: &Connection,
    scope: TaskMutationReadScope,
    mut mutate: F,
) -> Result<Value, String>
where
    F: FnMut(&mut Value) -> Result<(String, Vec<Value>), String>,
{
    commit_task_row_mutation(conn, &scope, &mut mutate)?;
    read_sqlite_data(conn)
}

#[cfg(test)]
pub(crate) fn local_receipt_operation_test_commit<F>(
    conn: &Connection,
    scope: TaskMutationReadScope,
    receipt: Option<&TaskCreateReceipt>,
    now: i64,
    mut mutate: F,
) -> Result<(Value, Value, bool), String>
where
    F: FnMut(&mut Value) -> Result<(Value, Vec<Value>), String>,
{
    let (result, canonical, _, changed) =
        commit_task_row_mutation_with_receipt(conn, &scope, receipt, now, &mut mutate)?;
    Ok((result, canonical, changed))
}

fn commit_task_row_mutation<T, F>(
    conn: &Connection,
    scope: &TaskMutationReadScope,
    mutate: &mut F,
) -> Result<(T, Value, TaskMutationReadStats), String>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: FnMut(&mut Value) -> Result<(T, Vec<Value>), String>,
{
    let (result, canonical, stats, _) =
        commit_task_row_mutation_with_receipt(conn, scope, None, 0, mutate)?;
    Ok((result, canonical, stats))
}

fn commit_task_row_mutation_with_receipt<T, F>(
    conn: &Connection,
    scope: &TaskMutationReadScope,
    receipt: Option<&TaskCreateReceipt>,
    now: i64,
    mutate: &mut F,
) -> Result<(T, Value, TaskMutationReadStats, bool), String>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: FnMut(&mut Value) -> Result<(T, Vec<Value>), String>,
{
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        if let Some(receipt) = receipt {
            let digest = receipt
                .credential_digest
                .as_deref()
                .filter(|digest| !digest.is_empty())
                .ok_or("Invalid idempotency authentication scope")?;
            conn.execute(
                "DELETE FROM local_api_create_receipts WHERE expires_at <= ?1",
                params![now],
            )
            .map_err(|e| e.to_string())?;
            let stored: Option<(String, String)> = conn.query_row(
                "SELECT fingerprint, result_json FROM local_api_create_receipts WHERE credential_digest = ?1 AND operation = 'create_task' AND request_token = ?2",
                params![digest, receipt.request_token], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(|e| e.to_string())?;
            if let Some((fingerprint, result_json)) = stored {
                if fingerprint != receipt.fingerprint {
                    return Err("idempotency_conflict".into());
                }
                let saved_value: Value = serde_json::from_str(&result_json)
                    .map_err(|e| format!("Invalid local API receipt: {e}"))?;
                if !crate::local_api::valid_task_response(&saved_value) {
                    return Err("Invalid local API receipt result".into());
                }
                let saved_result = serde_json::from_value(saved_value)
                    .map_err(|e| format!("Invalid local API receipt: {e}"))?;
                conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
                log::info!("Desktop Local API reliability completed extra.releaseCheck=v1.3.8/local-api-reliability outcome=replay");
                return Ok((
                    saved_result,
                    Value::Null,
                    TaskMutationReadStats::default(),
                    false,
                ));
            }
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM local_api_create_receipts",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if count >= 10_000 {
                return Err("idempotency_capacity".into());
            }
        }
        let (mut canonical, read_stats) =
            read_task_mutation_data(conn, scope, OffsetDateTime::now_utc())?;
        let (mut result, changed_tasks) = mutate(&mut canonical)?;
        let changed = !changed_tasks.is_empty();
        let mut written_ids = HashSet::new();
        for task in changed_tasks {
            let task_id = task
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| "Task id is required".to_string())?;
            if written_ids.insert(task_id.to_string()) {
                replace_task_row(conn, &task)?;
            }
        }
        if let Some(receipt) = receipt {
            let candidate = serde_json::to_value(&result).map_err(|e| e.to_string())?;
            let id = candidate
                .pointer("/task/id")
                .and_then(Value::as_str)
                .ok_or("Invalid local API receipt result")?;
            let task = conn
                .query_row(
                    "SELECT * FROM tasks WHERE id = ?1",
                    params![id],
                    row_to_task_value,
                )
                .map_err(|e| e.to_string())?;
            let response = crate::local_api::task_response(task);
            if !crate::local_api::valid_task_response(&response) {
                return Err("Invalid local API receipt result".into());
            }
            result = serde_json::from_value(response.clone()).map_err(|e| e.to_string())?;
            let result_json = serde_json::to_string(&response).map_err(|e| e.to_string())?;
            let expires_at = now
                .checked_add(7 * 24 * 60 * 60)
                .ok_or("Invalid idempotency expiry")?;
            conn.execute(
                "INSERT INTO local_api_create_receipts (credential_digest, operation, request_token, fingerprint, result_json, expires_at) VALUES (?1, 'create_task', ?2, ?3, ?4, ?5)",
                params![receipt.credential_digest, receipt.request_token, receipt.fingerprint, result_json, expires_at],
            ).map_err(|e| e.to_string())?;
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok((result, canonical, read_stats, changed))
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

#[tauri::command]
pub(crate) async fn save_task(
    app: tauri::AppHandle,
    task: Value,
    baseline_task: Option<Value>,
) -> Result<TaskSaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = open_sqlite(&app)?;
        persist_task_snapshot_result(&conn, &task, &get_data_path(&app), baseline_task.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskSaveResult {
    committed: bool,
    canonical: Option<Value>,
    canonical_reload_required: bool,
}

fn persist_task_snapshot(
    conn: &Connection,
    task: &Value,
    data_path: &Path,
    baseline_task: Option<&Value>,
) -> Result<Value, String> {
    persist_task_snapshot_result(conn, task, data_path, baseline_task)?
        .canonical
        .ok_or_else(|| "Committed task snapshot requires a canonical reload".to_string())
}

fn persist_task_snapshot_result(
    conn: &Connection,
    task: &Value,
    data_path: &Path,
    baseline_task: Option<&Value>,
) -> Result<TaskSaveResult, String> {
    persist_task_snapshot_with_reader(conn, task, data_path, baseline_task, || {
        stable_sqlite_snapshot_with_version(conn)
    })
}

fn persist_task_snapshot_with_reader<F>(
    conn: &Connection,
    task: &Value,
    data_path: &Path,
    baseline_task: Option<&Value>,
    read_canonical: F,
) -> Result<TaskSaveResult, String>
where
    F: FnOnce() -> Result<(Value, i64), String>,
{
    commit_task_snapshot(conn, task, baseline_task)?;
    let (canonical, data_version) = match read_canonical() {
        Ok(snapshot) => snapshot,
        Err(error) => {
            log::warn!(
                "Task save committed but canonical recovery snapshot could not be read: {error}"
            );
            return Ok(TaskSaveResult {
                committed: true,
                canonical: None,
                canonical_reload_required: true,
            });
        }
    };
    Ok(TaskSaveResult {
        committed: true,
        canonical: Some(publish_task_data_json(
            conn,
            data_path,
            canonical,
            data_version,
        )),
        canonical_reload_required: false,
    })
}

fn commit_task_snapshot(
    conn: &Connection,
    task: &Value,
    baseline_task: Option<&Value>,
) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result: Result<(), String> = (|| {
        let task_id = task.get("id").and_then(Value::as_str);
        let observed = task_id.zip(baseline_task).filter(|(task_id, baseline)| {
            baseline.get("id").and_then(Value::as_str) == Some(*task_id)
        });
        match observed {
            None => upsert_task_row(conn, task)?,
            Some((task_id, baseline)) => {
                let current = conn
                    .query_row(
                        "SELECT * FROM tasks WHERE id = ?1",
                        [task_id],
                        row_to_task_value,
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                match current {
                    Some(current) if is_edit_of_an_outdated_row(baseline, &current, task) => {
                        upsert_task_row(conn, &merge_outdated_task_edit(baseline, &current, task))?
                    }
                    Some(_) => upsert_task_row(conn, task)?,
                    None => {}
                }
            }
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    result
}

fn sqlite_data_version(conn: &Connection) -> Result<i64, String> {
    conn.query_row("PRAGMA data_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())
}

fn stable_sqlite_snapshot_with_version(conn: &Connection) -> Result<(Value, i64), String> {
    stable_snapshot_with_version_readers(
        || sqlite_data_version(conn),
        || read_sqlite_snapshot(conn),
    )
}

fn stable_snapshot_with_version_readers<V, S>(
    mut read_version: V,
    mut read_snapshot: S,
) -> Result<(Value, i64), String>
where
    V: FnMut() -> Result<i64, String>,
    S: FnMut() -> Result<Value, String>,
{
    let mut last_read = None;
    for _ in 0..STORAGE_RETRY_ATTEMPTS {
        let before = read_version()?;
        let canonical = read_snapshot()?;
        let after = read_version()?;
        if before == after {
            return Ok((canonical, after));
        }

        last_read = Some((canonical, before));
    }
    last_read.ok_or_else(|| "Could not read canonical SQLite snapshot".to_string())
}

fn publish_task_data_json(
    conn: &Connection,
    data_path: &Path,
    mut canonical: Value,
    mut expected_data_version: i64,
) -> Value {
    write_data_json_best_effort(data_path, &canonical);
    for attempt in 0..STORAGE_RETRY_ATTEMPTS {
        let current_data_version = match sqlite_data_version(conn) {
            Ok(version) => version,
            Err(error) => {
                log::warn!("Could not verify data.json after task save: {error}");
                return canonical;
            }
        };
        if current_data_version == expected_data_version {
            return canonical;
        }
        if attempt + 1 == STORAGE_RETRY_ATTEMPTS {
            log::warn!("SQLite kept changing while refreshing data.json after task save");
            return canonical;
        }
        let (latest, latest_data_version) = match stable_sqlite_snapshot_with_version(conn) {
            Ok(snapshot) => snapshot,
            Err(error) => {
                log::warn!("Could not reload data.json after concurrent task save: {error}");
                return canonical;
            }
        };
        canonical = latest;
        write_data_json_best_effort(data_path, &canonical);
        expected_data_version = latest_data_version;
    }
    canonical
}

fn get_snapshot_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data_path = get_data_path(app);
    let parent = data_path
        .parent()
        .ok_or_else(|| "Failed to resolve data directory for snapshots".to_string())?;
    Ok(parent.join(SNAPSHOT_DIR_NAME))
}

fn is_snapshot_file_name(name: &str) -> bool {
    name.starts_with("data.") && name.ends_with(".snapshot.json")
}

fn format_snapshot_file_name(now: OffsetDateTime, collision: u32) -> String {
    let collision_suffix = if collision == 0 {
        String::new()
    } else {
        format!(".{collision}")
    };
    format!(
        "data.{:04}-{:02}-{:02}T{:02}-{:02}-{:02}.{:09}{}.snapshot.json",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
        now.nanosecond(),
        collision_suffix
    )
}

fn write_new_data_snapshot(
    snapshot_dir: &Path,
    canonical: &Value,
    now: OffsetDateTime,
) -> Result<String, String> {
    let content = serde_json::to_string_pretty(canonical).map_err(|e| e.to_string())?;
    let mut temp_file = tempfile::Builder::new()
        .prefix(".mindwtr-snapshot-")
        .suffix(".tmp")
        .tempfile_in(snapshot_dir)
        .map_err(|e| e.to_string())?;
    temp_file
        .write_all(content.as_bytes())
        .and_then(|_| temp_file.as_file().sync_all())
        .map_err(|e| e.to_string())?;

    for collision in 0..u32::MAX {
        let file_name = format_snapshot_file_name(now, collision);
        let snapshot_path = snapshot_dir.join(&file_name);
        match temp_file.persist_noclobber(&snapshot_path) {
            Ok(_) => {
                sync_parent_directory(&snapshot_path)?;
                return Ok(file_name);
            }
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                temp_file = error.file;
            }
            Err(error) => return Err(error.error.to_string()),
        }
    }
    Err("Failed to allocate a unique snapshot file name".to_string())
}

fn list_snapshot_entries(snapshot_dir: &Path) -> Vec<(String, PathBuf, SystemTime)> {
    let mut entries: Vec<(String, PathBuf, SystemTime)> = Vec::new();
    let Ok(read_dir) = fs::read_dir(snapshot_dir) else {
        return entries;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if !is_snapshot_file_name(name) {
            continue;
        }
        let modified = fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .unwrap_or(UNIX_EPOCH);
        entries.push((name.to_string(), path, modified));
    }
    entries.sort_by(|a, b| b.2.cmp(&a.2));
    entries
}

fn prune_data_snapshots(snapshot_dir: &Path, just_returned: Option<&str>) {
    let now = SystemTime::now();
    let max_age_secs = SNAPSHOT_RETENTION_MAX_AGE_SECS;
    let entries = list_snapshot_entries(snapshot_dir);

    let mut fresh: Vec<(String, PathBuf, u64)> = Vec::new();
    for (index, (name, path, modified)) in entries.into_iter().enumerate() {
        let age_secs = now
            .duration_since(modified)
            .unwrap_or(Duration::from_secs(0))
            .as_secs();
        let always_kept =
            index < SNAPSHOT_RETENTION_RECENT_COUNT || just_returned == Some(name.as_str());
        if age_secs > max_age_secs && !always_kept {
            let _ = fs::remove_file(&path);
            continue;
        }
        fresh.push((name, path, age_secs));
    }

    if fresh.len() <= SNAPSHOT_RETENTION_MAX_COUNT {
        return;
    }

    let mut keep: Vec<bool> = fresh
        .iter()
        .enumerate()
        .map(|(index, (name, _, _))| {
            index < SNAPSHOT_RETENTION_RECENT_COUNT || just_returned == Some(name.as_str())
        })
        .collect();
    let mut kept_count = keep.iter().filter(|kept| **kept).count();

    let extra_slots = SNAPSHOT_RETENTION_MAX_COUNT.saturating_sub(kept_count);
    if extra_slots > 0 {
        for slot in 1..=extra_slots {
            let target_age = (slot as u64 * max_age_secs) / (extra_slots as u64);
            let mut best_index: Option<usize> = None;
            let mut best_distance = u64::MAX;
            for (index, (_, _, age_secs)) in fresh.iter().enumerate() {
                if keep[index] {
                    continue;
                }
                let distance = age_secs.abs_diff(target_age);
                if distance < best_distance {
                    best_distance = distance;
                    best_index = Some(index);
                }
            }
            if let Some(index) = best_index {
                keep[index] = true;
                kept_count += 1;
            }
        }
    }

    if kept_count < SNAPSHOT_RETENTION_MAX_COUNT {
        for index in (0..fresh.len()).rev() {
            if keep[index] {
                continue;
            }
            keep[index] = true;
            kept_count += 1;
            if kept_count >= SNAPSHOT_RETENTION_MAX_COUNT {
                break;
            }
        }
    }

    for (index, (_, path, _)) in fresh.into_iter().enumerate() {
        if !keep[index] {
            let _ = fs::remove_file(&path);
        }
    }
}

fn snapshot_matches_data(snapshot_path: &Path, canonical: &Value) -> bool {
    read_json_with_retries(snapshot_path, 1).is_ok_and(|snapshot| snapshot == *canonical)
}

fn create_data_snapshot_from_connection(
    conn: &Connection,
    snapshot_dir: &Path,
    now: OffsetDateTime,
) -> Result<String, String> {
    let canonical = read_sqlite_snapshot(conn)?;

    fs::create_dir_all(snapshot_dir).map_err(|e| e.to_string())?;
    if let Some((latest_name, latest_path, _)) = list_snapshot_entries(snapshot_dir).first() {
        if snapshot_matches_data(latest_path, &canonical) {
            prune_data_snapshots(snapshot_dir, Some(latest_name));
            return Ok(latest_name.clone());
        }
    }

    let file_name = write_new_data_snapshot(snapshot_dir, &canonical, now)?;
    prune_data_snapshots(snapshot_dir, Some(&file_name));
    Ok(file_name)
}

#[tauri::command(async)]
pub(crate) fn create_data_snapshot(app: tauri::AppHandle) -> Result<String, String> {
    let _snapshot_guard = lock_snapshot_operation()?;
    load_data_snapshot(&app)?;
    let conn = open_sqlite(&app)?;
    let snapshot_dir = get_snapshot_dir(&app)?;
    create_data_snapshot_from_connection(&conn, &snapshot_dir, OffsetDateTime::now_utc())
}

#[tauri::command(async)]
pub(crate) fn list_data_snapshots(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    ensure_data_file(&app)?;
    let snapshot_dir = get_snapshot_dir(&app)?;
    if !snapshot_dir.exists() {
        return Ok(Vec::new());
    }
    prune_data_snapshots(&snapshot_dir, None);
    let names = list_snapshot_entries(&snapshot_dir)
        .into_iter()
        .map(|(name, _, _)| name)
        .collect();
    Ok(names)
}

fn snapshot_file_path(snapshot_dir: &Path, snapshot_file_name: &str) -> Result<PathBuf, String> {
    let trimmed = snapshot_file_name.trim();
    if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Invalid snapshot file name".to_string());
    }
    if !is_snapshot_file_name(trimmed) {
        return Err("Invalid snapshot file format".to_string());
    }
    let snapshot_path = snapshot_dir.join(trimmed);
    match fs::symlink_metadata(&snapshot_path) {
        Ok(metadata) if metadata.file_type().is_file() => Ok(snapshot_path),
        Ok(_) => Err("Invalid snapshot file".to_string()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Err("Snapshot file not found".to_string())
        }
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command(async)]
pub(crate) fn read_data_snapshot(
    app: tauri::AppHandle,
    snapshot_file_name: String,
) -> Result<Value, String> {
    let _snapshot_guard = lock_snapshot_operation()?;
    let snapshot_dir = get_snapshot_dir(&app)?;
    let snapshot_path = snapshot_file_path(&snapshot_dir, &snapshot_file_name)?;
    read_json_with_retries(&snapshot_path, 2)
}

#[tauri::command(async)]
pub(crate) fn query_tasks(
    app: tauri::AppHandle,
    options: TaskQueryOptions,
) -> Result<Vec<Value>, String> {
    let conn = open_sqlite(&app)?;
    query_tasks_with_connection(&conn, &options)
}

fn query_tasks_with_connection(
    conn: &Connection,
    options: &TaskQueryOptions,
) -> Result<Vec<Value>, String> {
    let mut where_clauses: Vec<String> = Vec::new();
    let mut params: Vec<Box<dyn ToSql>> = Vec::new();

    let include_deleted = options.include_deleted.unwrap_or(false);
    let include_archived = options.include_archived.unwrap_or(false);

    if !include_deleted {
        where_clauses.push("deletedAt IS NULL".to_string());
    }
    if !include_archived {
        where_clauses.push("status != 'archived'".to_string());
    }

    if let Some(status) = options.status.as_ref() {
        if status != "all" {
            where_clauses.push("status = ?".to_string());
            params.push(Box::new(status.clone()));
        }
    }

    if let Some(exclude_statuses) = options.exclude_statuses.as_ref() {
        if !exclude_statuses.is_empty() {
            let placeholders = vec!["?"; exclude_statuses.len()].join(", ");
            where_clauses.push(format!("status NOT IN ({})", placeholders));
            for status in exclude_statuses {
                params.push(Box::new(status.clone()));
            }
        }
    }

    if let Some(project_id) = options.project_id.as_ref() {
        where_clauses.push("projectId = ?".to_string());
        params.push(Box::new(project_id.clone()));
    }

    if let Some(is_focused_today) = options.is_focused_today {
        where_clauses.push("COALESCE(isFocusedToday, 0) = ?".to_string());
        params.push(Box::new(if is_focused_today { 1i64 } else { 0i64 }));
    }

    let sql = if where_clauses.is_empty() {
        "SELECT * FROM tasks".to_string()
    } else {
        format!("SELECT * FROM tasks WHERE {}", where_clauses.join(" AND "))
    };

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(
            params_from_iter(params.iter().map(|p| p.as_ref())),
            task_rows_mapper(),
        )
        .map_err(|e| e.to_string())?;

    let mut tasks: Vec<Value> = Vec::new();
    for row in rows {
        tasks.push(row.map_err(|e| e.to_string())?);
    }
    Ok(tasks)
}

#[tauri::command(async)]
pub(crate) fn search_fts(app: tauri::AppHandle, query: String) -> Result<Value, String> {
    let mut conn = open_sqlite(&app)?;
    search_fts_with_connection(&mut conn, &query)
}

fn search_fts_with_connection(conn: &mut Connection, query: &str) -> Result<Value, String> {
    let Some(fts_query) = build_fts_query(&query) else {
        return Ok(serde_json::json!({ "tasks": [], "projects": [] }));
    };
    ensure_fts_ready(conn)?;

    let mut tasks: Vec<Value> = Vec::new();
    let mut projects: Vec<Value> = Vec::new();
    let mut limited = false;

    let mut task_stmt = conn
        .prepare("SELECT t.* FROM tasks_fts f JOIN tasks t ON f.rowid = t.rowid WHERE tasks_fts MATCH ?1 AND t.deletedAt IS NULL LIMIT ?2")
        .map_err(|e| e.to_string())?;
    let task_rows = task_stmt
        .query_map(
            params![fts_query.clone(), SEARCH_RESULT_QUERY_LIMIT],
            task_rows_mapper(),
        )
        .map_err(|e| e.to_string())?;
    for row in task_rows {
        let value = row.map_err(|e| e.to_string())?;
        if tasks.len() < SEARCH_RESULT_LIMIT {
            tasks.push(value);
        } else {
            limited = true;
        }
    }

    let mut project_stmt = conn
        .prepare("SELECT p.* FROM projects_fts f JOIN projects p ON f.rowid = p.rowid WHERE projects_fts MATCH ?1 AND p.deletedAt IS NULL LIMIT ?2")
        .map_err(|e| e.to_string())?;
    let project_rows = project_stmt
        .query_map(params![fts_query, SEARCH_RESULT_QUERY_LIMIT], |row| {
            row_to_project_value(row)
        })
        .map_err(|e| e.to_string())?;
    for row in project_rows {
        let value = row.map_err(|e| e.to_string())?;
        if projects.len() < SEARCH_RESULT_LIMIT {
            projects.push(value);
        } else {
            limited = true;
        }
    }

    Ok(serde_json::json!({
        "tasks": tasks,
        "projects": projects,
        "limited": if limited { Some(true) } else { None },
        "limit": if limited { Some(SEARCH_RESULT_LIMIT) } else { None }
    }))
}

#[tauri::command]
pub(crate) fn get_data_path_cmd(app: tauri::AppHandle) -> String {
    get_data_path(&app).to_string_lossy().to_string()
}

#[tauri::command]
pub(crate) fn get_db_path_cmd(app: tauri::AppHandle) -> String {
    get_db_path(&app).to_string_lossy().to_string()
}

struct DataVersionReader {
    db_path: PathBuf,
    identity: SqliteFileIdentity,
    connection: Connection,
}

static DATA_VERSION_READER: OnceLock<Mutex<Option<DataVersionReader>>> = OnceLock::new();

fn lock_data_version_reader() -> std::sync::MutexGuard<'static, Option<DataVersionReader>> {
    DATA_VERSION_READER
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn read_data_version_from(
    reader: &mut Option<DataVersionReader>,
    db_path: &Path,
) -> Result<i64, String> {
    let identity = storage_file_identity(db_path)
        .ok_or_else(|| "canonical SQLite database is unavailable".to_string())?;
    let reusable = reader
        .as_ref()
        .is_some_and(|current| current.db_path == db_path && current.identity == identity);
    if !reusable {
        *reader = None;
        let connection =
            Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|error| error.to_string())?;
        *reader = Some(DataVersionReader {
            db_path: db_path.to_path_buf(),
            identity,
            connection,
        });
    }
    let Some(current) = reader.as_ref() else {
        return Err("SQLite data_version reader is unavailable".into());
    };
    current
        .connection
        .query_row("PRAGMA data_version", [], |row| row.get(0))
        .map_err(|error| error.to_string())
}

pub(crate) fn release_sqlite_data_version_reader() {
    *lock_data_version_reader() = None;
}

#[tauri::command(async)]
pub(crate) fn get_sqlite_data_version(app: tauri::AppHandle) -> Result<i64, String> {
    read_data_version_from(&mut lock_data_version_reader(), &get_db_path(&app))
}

fn sanitize_json_text(raw: &str) -> String {
    let mut text = raw.trim_start_matches('\u{FEFF}').trim_end().to_string();
    while text.ends_with('\u{0}') {
        text.pop();
    }
    text
}

fn parse_json_relaxed(raw: &str) -> Result<Value, serde_json::Error> {
    let sanitized = sanitize_json_text(raw);
    if sanitized.is_empty() {
        return serde_json::from_str::<Value>("{}");
    }

    let strict_error = match serde_json::from_str::<Value>(&sanitized) {
        Ok(value) => return Ok(value),
        Err(error) => error,
    };

    let body = sanitized.trim_start_matches(|c: char| c == '\u{0}' || c.is_whitespace());
    if !body.starts_with('{') && !body.starts_with('[') {
        return Err(strict_error);
    }
    let mut de = serde_json::Deserializer::from_str(body);
    Value::deserialize(&mut de)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_version_changes_only_when_another_connection_commits() {
        let temporary = tempfile::tempdir().unwrap();
        let db_path = temporary.path().join(DB_FILE_NAME);
        let writer = open_sqlite_path(&db_path).expect("initialize the database");
        let mut reader = None;

        let initial = read_data_version_from(&mut reader, &db_path).unwrap();
        assert_eq!(
            read_data_version_from(&mut reader, &db_path).unwrap(),
            initial
        );

        writer
            .execute(
                "INSERT INTO tasks (id, title, status, tags, contexts, createdAt, updatedAt) VALUES ('t1', 'Renamed by MCP', 'next', '[]', '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        let after_external_commit = read_data_version_from(&mut reader, &db_path).unwrap();
        assert_ne!(after_external_commit, initial);
        assert_eq!(
            read_data_version_from(&mut reader, &db_path).unwrap(),
            after_external_commit
        );

        let own_version = |connection: &Connection| -> i64 {
            connection
                .query_row("PRAGMA data_version", [], |row| row.get(0))
                .unwrap()
        };
        let before_own_commit = own_version(&writer);
        writer
            .execute(
                "UPDATE tasks SET title = 'Renamed here' WHERE id = 't1'",
                [],
            )
            .unwrap();
        assert_eq!(own_version(&writer), before_own_commit);
    }

    #[test]
    fn released_data_version_reader_lets_the_database_folder_be_removed() {
        let temporary = tempfile::tempdir().unwrap();
        let workspace_dir = temporary.path().join("workspace");
        let db_path = workspace_dir.join(DB_FILE_NAME);
        drop(open_sqlite_path(&db_path).expect("initialize the database"));
        read_data_version_from(&mut lock_data_version_reader(), &db_path).unwrap();
        assert!(lock_data_version_reader().is_some());

        release_sqlite_data_version_reader();

        assert!(lock_data_version_reader().is_none());
        fs::remove_dir_all(&workspace_dir).expect("remove the released database folder");
    }

    #[test]
    fn missing_config_bootstrap_keeps_existing_secrets() {
        let temporary = tempfile::tempdir().unwrap();
        let config_path = temporary.path().join(CONFIG_FILE_NAME);
        let secrets_path = temporary.path().join(SECRETS_FILE_NAME);
        fs::write(
            &secrets_path,
            "external_calendars = '[{\"url\":\"https://calendar.example.invalid/feed.ics\"}]'\n",
        )
        .unwrap();

        write_missing_config_file(&config_path, &secrets_path, Some("/sync".to_string())).unwrap();

        assert!(config_path.exists());
        let secrets = fs::read_to_string(&secrets_path).expect("secrets.toml survives");
        assert!(secrets.contains("https://calendar.example.invalid/feed.ics"));
        let config =
            crate::config::read_config_files_verified(&config_path, &secrets_path).unwrap();
        assert_eq!(config.sync_path.as_deref(), Some("/sync"));
    }

    #[test]
    fn missing_config_bootstrap_keeps_secrets_the_app_published() {
        let temporary = tempfile::tempdir().unwrap();
        let config_path = temporary.path().join(CONFIG_FILE_NAME);
        let secrets_path = temporary.path().join(SECRETS_FILE_NAME);
        let calendars = "[{\"url\":\"https://calendar.example.invalid/feed.ics\"}]".to_string();
        write_config_files(
            &config_path,
            &secrets_path,
            &AppConfigToml {
                external_calendars: Some(calendars.clone()),
                ..AppConfigToml::default()
            },
        )
        .unwrap();
        fs::remove_file(&config_path).unwrap();

        write_missing_config_file(&config_path, &secrets_path, None).unwrap();

        let config = crate::config::read_config_files_verified(&config_path, &secrets_path)
            .expect("the recreated pair reads");
        assert_eq!(config.external_calendars, Some(calendars));
    }

    #[test]
    fn missing_config_bootstrap_leaves_an_unreadable_secrets_file_alone() {
        let temporary = tempfile::tempdir().unwrap();
        let config_path = temporary.path().join(CONFIG_FILE_NAME);
        let secrets_path = temporary.path().join(SECRETS_FILE_NAME);
        let unreadable = "external_calendars = [\n";
        fs::write(&secrets_path, unreadable).unwrap();

        write_missing_config_file(&config_path, &secrets_path, None).unwrap();

        assert!(!config_path.exists());
        assert_eq!(fs::read_to_string(&secrets_path).unwrap(), unreadable);
    }

    #[test]
    fn read_task_mutation_data_preloads_per_section_flow_sections_and_waiting_siblings() {
        let temporary = tempfile::tempdir().unwrap();
        let database = temporary.path().join(DB_FILE_NAME);
        let conn = open_sqlite_path(&database).unwrap();
        let snapshot = serde_json::json!({
            "tasks": [
                {
                    "id": "t-first",
                    "title": "First",
                    "status": "waiting",
                    "projectId": "p-flow",
                    "sectionId": "s-seq",
                    "orderNum": 1,
                    "createdAt": "2026-12-07T00:00:00.000Z",
                    "updatedAt": "2026-12-07T00:00:00.000Z"
                }
            ],
            "projects": [
                {
                    "id": "p-flow",
                    "title": "Trip",
                    "status": "active",
                    "color": "#3b82f6",
                    "order": 0,
                    "tagIds": [],
                    "isSequential": false,
                    "perSectionFlow": true,
                    "createdAt": "2026-12-07T00:00:00.000Z",
                    "updatedAt": "2026-12-07T00:00:00.000Z"
                }
            ],
            "sections": [
                {
                    "id": "s-seq",
                    "projectId": "p-flow",
                    "title": "Book",
                    "order": 0,
                    "isSequential": true,
                    "createdAt": "2026-12-07T00:00:00.000Z",
                    "updatedAt": "2026-12-07T00:00:00.000Z"
                },
                {
                    "id": "s-par",
                    "projectId": "p-flow",
                    "title": "Prep",
                    "order": 1,
                    "isSequential": false,
                    "createdAt": "2026-12-07T00:00:00.000Z",
                    "updatedAt": "2026-12-07T00:00:00.000Z"
                }
            ],
            "areas": [],
            "people": [],
            "settings": {}
        });
        replace_data_in_transaction(&conn, snapshot).unwrap();
        let scope = TaskMutationReadScope {
            task_id: None,
            project_id: Some("p-flow".to_string()),
            section_id: Some("s-seq".to_string()),
            area_id: None,
            include_target_containers: false,
            include_focus_context: true,
        };
        let (data, _) = read_task_mutation_data(&conn, &scope, OffsetDateTime::now_utc()).unwrap();
        let section_ids: Vec<&str> = data["sections"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| row["id"].as_str())
            .collect();
        assert_eq!(section_ids, vec!["s-seq"]);
        let task_ids: Vec<&str> = data["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| row["id"].as_str())
            .collect();
        assert!(task_ids.contains(&"t-first"));

        let update_scope = TaskMutationReadScope {
            task_id: Some("t-first".to_string()),
            project_id: None,
            section_id: None,
            area_id: None,
            include_target_containers: true,
            include_focus_context: true,
        };
        let (update_data, _) =
            read_task_mutation_data(&conn, &update_scope, OffsetDateTime::now_utc()).unwrap();
        let update_section_ids: Vec<&str> = update_data["sections"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| row["id"].as_str())
            .collect();
        assert!(update_section_ids.contains(&"s-seq"));
        assert!(update_section_ids.contains(&"s-par"));
    }

    #[test]
    fn project_task_sort_by_round_trips_all_supported_modes() {
        let temporary = tempfile::tempdir().unwrap();
        let database = temporary.path().join(DB_FILE_NAME);
        let conn = open_sqlite_path(&database).unwrap();
        let modes = [
            "due",
            "start",
            "review",
            "title",
            "created",
            "created-desc",
            "priority",
            "timeEstimate",
            "completed",
        ];
        let projects: Vec<Value> = modes
            .iter()
            .enumerate()
            .map(|(index, mode)| {
                serde_json::json!({
                    "id": format!("p-{index}"),
                    "title": format!("Project {mode}"),
                    "status": "active",
                    "color": "#3b82f6",
                    "order": index,
                    "tagIds": [],
                    "taskSortBy": mode,
                    "createdAt": "2026-12-07T00:00:00.000Z",
                    "updatedAt": "2026-12-07T00:00:00.000Z"
                })
            })
            .collect();
        let snapshot = serde_json::json!({
            "tasks": [],
            "projects": projects,
            "sections": [],
            "areas": [],
            "people": [],
            "settings": {}
        });
        replace_data_in_transaction(&conn, snapshot).unwrap();
        let reloaded = read_sqlite_data(&conn).unwrap();
        let reloaded_projects = reloaded["projects"].as_array().unwrap();
        for (index, mode) in modes.iter().enumerate() {
            let project = reloaded_projects
                .iter()
                .find(|row| row["id"].as_str() == Some(&format!("p-{index}")))
                .unwrap();
            assert_eq!(project["taskSortBy"].as_str(), Some(*mode));
        }
        assert_eq!(normalize_project_task_sort_by(Some("unknown")), None);
    }

    #[test]
    fn managed_attachment_cleanup_rechecks_a_competing_writer_and_uri_alias() {
        let temporary = tempfile::tempdir().unwrap();
        let database = temporary.path().join(DB_FILE_NAME);
        let managed = temporary.path().join("attachments");
        fs::create_dir(&managed).unwrap();
        let path = managed.join("shared file.txt");
        fs::write(&path, "kept bytes").unwrap();
        let reader = open_sqlite_path(&database).unwrap();
        let tombstone = serde_json::json!([
            {"id": "deleted", "kind": "file", "uri": path, "deletedAt": "2026-11-25T00:00:00Z"},
            {"kind": "link", "title": "Old link without a URI"},
        ]);
        reader.execute(
            "INSERT INTO tasks (id, title, status, createdAt, updatedAt, attachments) VALUES ('task', 'Task', 'next', 'now', 'now', ?1)",
            params![tombstone.to_string()],
        ).unwrap();
        let count_projects = || {
            reader
                .query_row("SELECT COUNT(*) FROM projects", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert_eq!(count_projects(), 0);
        let stale_ownership_rows = attachment_ownership_rows(&reader).unwrap();
        let database_identity = storage_file_identity(&database).unwrap();
        let file_identity = storage_file_identity(&path).unwrap();

        let mut competing_writer = Connection::open(&database).unwrap();
        let transaction = competing_writer
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let owner = serde_json::json!([{
            "id": "new-owner", "kind": "file", "uri": reqwest::Url::from_file_path(&path).unwrap().as_str()
        }]);
        transaction.execute(
            "INSERT INTO projects (id, title, status, color, createdAt, updatedAt, attachments) VALUES ('project', 'Project', 'active', '#000000', 'now', 'now', ?1)",
            params![owner.to_string()],
        ).unwrap();
        transaction.commit().unwrap();

        assert!(!unlink_if_attachment_ownership_unchanged(
            &reader,
            &database,
            &path,
            database_identity,
            file_identity,
            &stale_ownership_rows,
        )
        .unwrap());
        assert!(
            !remove_unreferenced_attachment_in_database(&database, &managed, &path, "deleted")
                .unwrap()
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "kept bytes");
        assert_eq!(count_projects(), 1);
        let relative_owner =
            serde_json::json!([{"kind": "file", "uri": "attachments/shared file.txt"}]);
        competing_writer
            .execute(
                "UPDATE projects SET attachments = ?1 WHERE id = 'project'",
                params![relative_owner.to_string()],
            )
            .unwrap();
        assert!(
            !remove_unreferenced_attachment_in_database(&database, &managed, &path, "deleted")
                .unwrap()
        );
        competing_writer
            .execute("DELETE FROM projects WHERE id = 'project'", [])
            .unwrap();
        assert!(!remove_unreferenced_attachment_in_database(
            &database,
            &managed,
            &path,
            "other-generation"
        )
        .unwrap());

        reader
            .execute(
                "UPDATE tasks SET attachments = 'malformed' WHERE id = 'task'",
                [],
            )
            .unwrap();
        assert!(
            remove_unreferenced_attachment_in_database(&database, &managed, &path, "deleted")
                .is_err()
        );
        assert!(path.is_file());
        reader
            .execute(
                "UPDATE tasks SET attachments = ?1 WHERE id = 'task'",
                params![tombstone.to_string()],
            )
            .unwrap();
        assert!(
            remove_unreferenced_attachment_in_database(&database, &managed, &path, "deleted")
                .unwrap()
        );
        assert!(!path.exists());
        assert!(
            remove_unreferenced_attachment_in_database(&database, &managed, &path, "deleted")
                .unwrap()
        );
    }
    use rusqlite::Connection;
    use std::sync::{Arc, Barrier};

    #[test]
    fn canonical_sqlite_read_rejects_unreadable_settings() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("mindwtr.db");
        let conn = open_sqlite_path(&database).unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO settings (id, data) VALUES (1, ?1)",
            params!["damaged settings"],
        )
        .unwrap();
        assert_eq!(
            read_sqlite_snapshot(&conn).unwrap()["settings"],
            serde_json::json!({})
        );
        assert!(read_canonical_sqlite_snapshot(&database).is_err());
    }

    #[test]
    fn encryption_upgrade_never_uses_json_when_canonical_sqlite_is_unreadable() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("mindwtr.db");
        let canonical = b"unreadable canonical SQLite";
        fs::write(&database, canonical).unwrap();
        let backup = directory.path().join("data.json");
        fs::write(&backup, br#"{"tasks":[{"id":"recoverable","title":"Only in JSON"}],"projects":[],"settings":{}}"#).unwrap();
        assert!(read_json_with_retries(&backup, 1).is_ok());
        assert!(read_trusted_sqlite_for_encryption_upgrade(&database)
            .unwrap_err()
            .contains("TRUSTED_LOCAL_REQUIRED"));
        assert_eq!(fs::read(&database).unwrap(), canonical);
        assert!(backup.exists());
        assert!(
            read_trusted_sqlite_for_encryption_upgrade(&directory.path().join("missing.db"))
                .is_err()
        );
        assert!(!directory.path().join("missing.db").exists());
    }

    #[test]
    fn encryption_upgrade_reads_an_initialized_empty_canonical_database() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("mindwtr.db");
        drop(open_sqlite_path(&database).unwrap());
        let data = read_trusted_sqlite_for_encryption_upgrade(&database).unwrap();
        assert_eq!(data["tasks"], serde_json::json!([]));
        assert_eq!(data["projects"], serde_json::json!([]));
    }

    #[test]
    fn reliability_schema_extension_preserves_an_existing_version_sixteen_database() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("version-sixteen.db");
        let conn = open_sqlite_path(&path).unwrap();
        replace_task_row(
            &conn,
            &serde_json::json!({
                "id":"existing", "title":"Existing", "status":"inbox", "rev":1,
                "createdAt":"2026-11-01T00:00:00Z", "updatedAt":"2026-11-01T00:00:00Z"
            }),
        )
        .unwrap();
        conn.execute_batch("DROP TABLE local_api_create_receipts; UPDATE storage_schema_state SET storage_version = 16;").unwrap();
        drop(conn);
        let conn = open_sqlite_path(&path).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM local_api_create_receipts",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            read_sqlite_data(&conn).unwrap()["tasks"][0]["id"],
            "existing"
        );
        assert_eq!(
            stored_sqlite_schema_state(&conn)
                .unwrap()
                .unwrap()
                .storage_version,
            STORAGE_SCHEMA_VERSION
        );
    }

    #[test]
    fn relaxed_parse_refuses_a_garbage_prefix_before_the_first_brace() {
        let torn = "\u{0}\u{0}\u{0}sks\":[{\"id\":\"t1\",\"title\":\"Nested\"}]}";
        assert!(
            parse_json_relaxed(torn).is_err(),
            "expected a torn prefix to be refused"
        );
    }

    #[test]
    fn relaxed_parse_still_accepts_a_complete_document_with_a_stale_tail() {
        let raw = "{\"tasks\":[{\"id\":\"t1\"}],\"projects\":[]}{\"tasks\":[]}";
        let value = parse_json_relaxed(raw).expect("complete document with a stale tail");
        assert_eq!(value["tasks"][0]["id"], "t1");
    }

    #[test]
    fn snapshot_append_preserves_unchanged_rows() {
        let temp = tempfile::tempdir().unwrap();
        let mut conn = open_sqlite_path(&temp.path().join("append.db")).unwrap();
        let seed = serde_json::json!({"tasks":[{"id":"old","title":"existingneedle","status":"inbox"}],
            "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        let mut incoming = replace_json_in_sqlite(&mut conn, &seed).unwrap();
        conn.execute_batch("CREATE TRIGGER protect_old_task BEFORE DELETE ON tasks WHEN old.id = 'old' BEGIN SELECT RAISE(ABORT, 'unchanged row rewritten'); END;").unwrap();
        incoming["tasks"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id":"new","title":"captureneedle","status":"inbox","rev":1,"revBy":"device-a"
            }));
        let canonical = merge_json_to_sqlite(&mut conn, &incoming, None).unwrap();
        assert_eq!(canonical["tasks"].as_array().unwrap().len(), 2);
        for term in ["existingneedle", "captureneedle"] {
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH ?1",
                    [term],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
        }
    }

    #[test]
    fn cached_snapshot_inserts_match_uncached_and_recover_after_rollback() {
        let source = serde_json::json!({
            "areas": [{"id":"a","name":"Area","color":"red"},{"id":"b","name":"Other"}],
            "projects": [{"id":"p","title":"Project","areaId":"a","supportNotes":"projectneedle"},{"id":"q","title":"Other"}],
            "sections": [{"id":"s","projectId":"p","title":"Section","isCollapsed":true},{"id":"t","projectId":"q","title":"Other"}],
            "people": [{"id":"person","name":"One","note":"Note"},{"id":"other","name":"Two"}],
            "tasks": [
                {"id":"one","title":"searchneedle","status":"next","projectId":"p","sectionId":"s",
                 "assignedTo":"assignee","order":1.5,"tags":["work"],"contexts":["@home"],
                 "checklist":[{"id":"item","title":"checkneedle","isCompleted":false}],
                 "attachments":[{"id":"att","kind":"link","title":"Synthetic","uri":"https://example.invalid"}],
                 "rev":7,"revBy":"device-a","description":"Text","isFocusedToday":true},
                {"id":"two","title":"Empty optional fields","status":"inbox","areaId":"b"}
            ],
            "settings":{"language":"en"}
        });
        let mut expected = None;
        for capacity in [0, 16] {
            let temp = tempfile::tempdir().unwrap();
            let mut conn = open_sqlite_path(&temp.path().join("snapshot.db")).unwrap();
            conn.set_prepared_statement_cache_capacity(capacity);
            let first = replace_json_in_sqlite(&mut conn, &source).unwrap();
            let repeated = replace_json_in_sqlite(&mut conn, &source).unwrap();
            assert_eq!(first, repeated, "bindings leaked between replacements");
            if let Some(expected) = &expected {
                assert_eq!(&first, expected);
            } else {
                expected = Some(first.clone());
            }
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH 'checkneedle'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM projects_fts WHERE projects_fts MATCH 'projectneedle'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
                0
            );
            conn.execute_batch("CREATE TRIGGER fail_snapshot BEFORE INSERT ON tasks WHEN new.id = 'two' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;").unwrap();
            assert!(replace_json_in_sqlite(&mut conn, &source).is_err());
            assert!(conn.is_autocommit());
            assert_eq!(
                read_sqlite_snapshot(&conn).unwrap(),
                first,
                "failed replacement must roll back every table"
            );
            conn.execute_batch("DROP TRIGGER fail_snapshot").unwrap();
            let mut changed = source.clone();
            changed["tasks"][0]["title"] = Value::String("replacementneedle".into());
            changed["tasks"][0]["checklist"] = serde_json::json!([]);
            replace_json_in_sqlite(&mut conn, &changed).unwrap();
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH 'checkneedle'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH 'replacementneedle'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
        }
    }

    #[test]
    fn snapshot_append_matches_full_replacement_and_rolls_back() {
        let temp = tempfile::tempdir().unwrap();
        let mut actual = open_sqlite_path(&temp.path().join("actual.db")).unwrap();
        let mut reference = open_sqlite_path(&temp.path().join("reference.db")).unwrap();
        let seed = serde_json::json!({
            "tasks":[{"id":"old","title":"oldneedle","status":"inbox","rev":8,"revBy":"device-a",
                "projectId":"p","sectionId":"s","tags":[],"contexts":[]},
                {"id":"deleted","title":"Tombstone","status":"done","rev":10,"deletedAt":"2026-01-01"}],
            "areas":[{"id":"a","name":"Area"}],
            "projects":[{"id":"p","title":"projectneedle","areaId":"a"}],
            "sections":[{"id":"s","projectId":"p","title":"Section"},
                {"id":"orphan","projectId":"missing","title":"Gone","deletedAt":"2026-01-01","rev":5}],
            "people":[{"id":"person","name":"Person"}],"settings":{"language":"en"}
        });
        let initial = replace_json_in_sqlite(&mut actual, &seed).unwrap();
        replace_json_in_sqlite(&mut reference, &initial).unwrap();
        let mut input = initial.clone();
        input["tasks"].as_array_mut().unwrap().push(serde_json::json!({
            "id":"new","title":"captureneedle","status":"done","projectId":"p","sectionId":"s",
            "areaId":"a","assignedTo":"person","rev":2.8,"revBy":" device-a ",
            "tags":["tag"],"contexts":["@home"],"orderNum":1.5,"boardOrder":4,"focusOrder":5,
            "checklist":[{"id":"item","title":"checkneedle","isCompleted":false}],
            "attachments":[{"id":"att","kind":"link","uri":"https://example.invalid"}],
            "description":"descriptionneedle","textDirection":"rtl","location":"Here",
            "dueDate":"2026-09-09","startTime":"2026-09-08","reviewAt":"2026-09-10",
            "completedAt":"2026-09-09","cancelledAt":"2026-09-08",
            "priority":"high","energyLevel":"low","taskMode":"scheduled","pushCount":2,
            "relativeStartOffset":{"days":1},"recurrence":{"rule":"FREQ=DAILY"},"showFutureRecurrence":true,
            "viewSectionIds":{"focus":"section"},"isFocusedToday":true,"timeEstimate":"30m",
            "suppressMindwtrReminders":true,"reminderPolicy":"inherit","repeatReminderMinutes":10,"timeSpentMinutes":12,
            "statusBeforeProjectArchive":"next","completedAtBeforeProjectArchive":"2026-09-07",
            "isFocusedTodayBeforeProjectArchive":false,"projectArchivedAt":"2026-09-08",
            "deletedAt":null,"purgedAt":null,"createdAt":"2026-09-08","updatedAt":"2026-09-09"
        }));
        let merged = merge_data_snapshots(&initial, &input, None);
        let expected = replace_json_in_sqlite(&mut reference, &merged).unwrap();
        let (saved, retained, _) =
            merge_json_to_sqlite_with_retained_tasks(&mut actual, &input, None).unwrap();
        assert_eq!(retained, 2);
        assert_eq!(
            saved, expected,
            "new-task codec must match full replacement"
        );
        actual.execute_batch("INSERT INTO tasks_fts(tasks_fts, rank) VALUES ('integrity-check', 1); INSERT INTO projects_fts(projects_fts, rank) VALUES ('integrity-check', 1);").unwrap();
        assert_eq!(
            actual
                .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0
        );

        let mut failed = saved.clone();
        failed["tasks"].as_array_mut().unwrap().extend([
            serde_json::json!({"id":"first","title":"rollbackneedle"}),
            serde_json::json!({"id":"second","title":"Failure"}),
        ]);
        actual.execute_batch("CREATE TRIGGER fail_append BEFORE INSERT ON tasks WHEN new.id='second' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;").unwrap();
        assert!(merge_json_to_sqlite(&mut actual, &failed, None).is_err());
        assert!(actual.is_autocommit());
        assert_eq!(read_sqlite_data(&actual).unwrap(), saved);
        assert_eq!(
            actual
                .query_row(
                    "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH 'rollbackneedle'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        actual.execute_batch("DROP TRIGGER fail_append").unwrap();
        assert_eq!(
            merge_json_to_sqlite_with_retained_tasks(&mut actual, &failed, None)
                .unwrap()
                .1,
            3
        );

        assert_eq!(
            replace_json_in_sqlite(&mut actual, &initial).unwrap(),
            initial
        );
    }

    #[test]
    fn snapshot_append_falls_back_for_changes_and_keeps_merge_arbitration() {
        let temp = tempfile::tempdir().unwrap();
        for scenario in [
            "edit",
            "settings",
            "container",
            "prune",
            "stale",
            "duplicate",
            "missing-id",
            "unseen",
            "restore-stale",
        ] {
            let mut conn = open_sqlite_path(&temp.path().join(format!("{scenario}.db"))).unwrap();
            let mut reference =
                open_sqlite_path(&temp.path().join(format!("{scenario}-ref.db"))).unwrap();
            let mut seed = serde_json::json!({"tasks":[{"id":"old","title":"Existing","status":"inbox","rev":8}],
                "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
            if scenario == "prune" {
                seed["tasks"][0]["deletedAt"] = serde_json::json!("2026-01-01T00:00:00Z");
            }
            let current = replace_json_in_sqlite(&mut conn, &seed).unwrap();
            replace_json_in_sqlite(&mut reference, &current).unwrap();
            let mut input = current.clone();
            let mut baseline = current.clone();
            input["tasks"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"id":"new","title":"New","status":"inbox","rev":1}));
            match scenario {
                "edit" => {
                    input["tasks"][0]["title"] = serde_json::json!("Edited");
                    input["tasks"][0]["rev"] = serde_json::json!(9);
                }
                "settings" => input["settings"]["language"] = serde_json::json!("zh"),
                "container" => {
                    input["projects"] = serde_json::json!([{"id":"p","title":"New project"}])
                }
                "prune" => {
                    input["tasks"].as_array_mut().unwrap().remove(0);
                }
                "stale" => {
                    input["tasks"][0]["rev"] = serde_json::json!(1);
                    input["tasks"][0]["title"] = serde_json::json!("Stale");
                }
                "duplicate" => {
                    let new = input["tasks"][1].clone();
                    input["tasks"].as_array_mut().unwrap().push(new);
                }
                "missing-id" => input["tasks"][1]["id"] = serde_json::json!(""),
                "unseen" => {
                    input["tasks"].as_array_mut().unwrap().remove(0);
                    baseline["tasks"] = serde_json::json!([]);
                }
                "restore-stale" => {
                    baseline["observedEntityIds"] = serde_json::json!({"tasks":["old","new"]})
                }
                _ => unreachable!(),
            }
            let merged = merge_data_snapshots(&current, &input, Some(&baseline));
            let expected = replace_json_in_sqlite(&mut reference, &merged).unwrap();
            let (actual, retained, _) =
                merge_json_to_sqlite_with_retained_tasks(&mut conn, &input, Some(&baseline))
                    .unwrap();
            assert_eq!(actual, expected, "scenario {scenario}");
            assert_eq!(
                retained > 0,
                matches!(scenario, "stale" | "unseen"),
                "scenario {scenario}"
            );
            let again = merge_json_to_sqlite(&mut conn, &actual, None).unwrap();
            assert_eq!(again, actual, "second save must converge: {scenario}");
        }
    }

    #[test]
    fn exact_replacement_without_the_data_it_replaces_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let mut conn = open_sqlite_path(&temp.path().join("exact-unguarded.db")).unwrap();
        let seed = serde_json::json!({"tasks":[{"id":"capture","title":"MCP capture","rev":1}],
            "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        let current = replace_json_in_sqlite(&mut conn, &seed).unwrap();
        let external = serde_json::json!({"tasks":[],"projects":[],"sections":[],"areas":[],
            "people":[],"settings":{}});
        replace_json_in_sqlite_if_unchanged(&mut conn, &external, None)
            .expect_err("an exact replacement needs the data it replaces");
        assert_eq!(read_sqlite_data(&conn).unwrap(), current);
    }

    #[test]
    fn exact_restore_rejects_a_native_write_after_its_baseline() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("restore-writers.db");
        let mut conn = open_sqlite_path(&path).unwrap();
        let seed = serde_json::json!({"tasks":[{"id":"old","title":"Old","rev":8}],
            "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        let observed = replace_json_in_sqlite(&mut conn, &seed).unwrap();
        let mut restored = observed.clone();
        restored["tasks"][0]["title"] = serde_json::json!("Restored");
        restored["tasks"][0]["rev"] = serde_json::json!(9);
        let other = open_sqlite_path(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        replace_task_row(
            &other,
            &serde_json::json!({"id":"external","title":"New capture","rev":1}),
        )
        .unwrap();
        other.execute_batch("COMMIT").unwrap();
        let current = read_sqlite_data(&other).unwrap();
        let error = replace_json_in_sqlite_if_unchanged(&mut conn, &restored, Some(&observed))
            .expect_err("a late native write must abort the replacement");
        assert!(error.contains("Local data changed"));
        assert_eq!(read_sqlite_data(&other).unwrap(), current);

        let saved =
            replace_json_in_sqlite_if_unchanged(&mut conn, &current, Some(&current)).unwrap();
        assert_eq!(saved, current);
    }

    #[test]
    fn snapshot_append_reloads_late_writer_and_retry_does_not_duplicate_capture() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("writers.db");
        let mut conn = open_sqlite_path(&path).unwrap();
        let seed = serde_json::json!({"tasks":[{"id":"old","title":"Old","rev":8}],
            "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        let observed = replace_json_in_sqlite(&mut conn, &seed).unwrap();
        let mut input = observed.clone();
        input["tasks"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({"id":"capture","title":"Capture","rev":1}));
        let other = open_sqlite_path(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        replace_task_row(
            &other,
            &serde_json::json!({"id":"external","title":"externalneedle","rev":9}),
        )
        .unwrap();
        other.execute_batch("COMMIT").unwrap();
        let (saved, retained, _) =
            merge_json_to_sqlite_with_retained_tasks(&mut conn, &input, Some(&observed)).unwrap();
        assert_eq!(
            retained, 2,
            "late writer must be reloaded inside the transaction"
        );
        assert_eq!(saved["tasks"].as_array().unwrap().len(), 3);
        let retried = merge_json_to_sqlite(&mut conn, &input, Some(&observed)).unwrap();
        assert_eq!(
            retried, saved,
            "lost acknowledgement retry must be idempotent"
        );
        assert_eq!(
            read_sqlite_data(&other).unwrap(),
            saved,
            "other connection sees the committed capture"
        );
    }

    #[test]
    fn snapshot_append_does_not_bypass_legacy_sidecar_cleanup() {
        let temp = tempfile::tempdir().unwrap();
        let mut conn = open_sqlite_path(&temp.path().join("legacy.db")).unwrap();
        let seed = serde_json::json!({"tasks":[{"id":"old","title":"Old"}],
            "projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        replace_json_in_sqlite(&mut conn, &seed).unwrap();
        let legacy = serde_json::json!({"id":"orphan","projectId":"missing","title":"Old tombstone",
            "deletedAt":"2026-01-01","_mindwtrOrphanSectionTombstone":true});
        conn.execute(
            "INSERT INTO orphan_section_tombstones (id,data) VALUES ('orphan',?1)",
            [legacy.to_string()],
        )
        .unwrap();
        let mut input = read_sqlite_data(&conn).unwrap();
        input["tasks"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({"id":"capture","title":"Capture"}));
        let (saved, retained, _) =
            merge_json_to_sqlite_with_retained_tasks(&mut conn, &input, None).unwrap();
        assert_eq!(retained, 0);
        assert!(saved["sections"][0]
            .get("_mindwtrOrphanSectionTombstone")
            .is_none());
        assert_eq!(saved["sections"][0]["id"], "orphan");
        assert_eq!(
            merge_json_to_sqlite(&mut conn, &saved, None).unwrap(),
            saved
        );
    }

    #[test]
    #[ignore]
    fn profile_large_snapshot_save() {
        let temp = tempfile::tempdir().expect("synthetic profile");
        let mut conn = open_sqlite_path(&temp.path().join("snapshot.db")).unwrap();
        if std::env::var("MINDWTR_SNAPSHOT_CACHE").as_deref() == Ok("0") {
            conn.set_prepared_statement_cache_capacity(0);
        }
        let tasks: Vec<Value> = (0..10_000)
            .map(|i| {
                serde_json::json!({
                    "id": format!("perf-task-{i}"), "title": format!("Synthetic task {i}"),
                    "status": "inbox", "tags": [format!("tag-{}", i % 7)],
                    "contexts": [format!("@context-{}", i % 4)],
                    "createdAt": "2020-01-01T00:00:00.000Z", "updatedAt": "2020-01-01T00:00:00.000Z"
                })
            })
            .collect();
        let seed = serde_json::json!({"tasks":tasks,"projects":[],"sections":[],"areas":[],"people":[],"settings":{}});
        migrate_json_to_sqlite(&mut conn, &seed).unwrap();
        for run in 0..3 {
            let mut incoming = read_sqlite_snapshot(&conn).unwrap();
            incoming["tasks"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({
                    "id": format!("capture-{run}"), "title": "Synthetic capture", "status": "inbox",
                    "createdAt": "2026-09-09T00:00:00.000Z", "updatedAt": "2026-09-09T00:00:00.000Z"
                }));
            let started = std::time::Instant::now();
            conn.execute_batch("BEGIN IMMEDIATE").unwrap();
            let locked = started.elapsed().as_secs_f64() * 1000.0;
            let current = read_sqlite_data(&conn).unwrap();
            let read = started.elapsed().as_secs_f64() * 1000.0;
            let merged = merge_data_snapshots(&current, &incoming, None);
            let merge = started.elapsed().as_secs_f64() * 1000.0;
            let (canonical, retained) =
                if std::env::var("MINDWTR_SNAPSHOT_APPEND").as_deref() == Ok("0") {
                    (replace_data_in_transaction(&conn, merged).unwrap(), 0)
                } else {
                    write_merged_snapshot_in_transaction(&conn, &current, merged).unwrap()
                };
            let replace = started.elapsed().as_secs_f64() * 1000.0;
            conn.execute_batch("COMMIT").unwrap();
            let committed = started.elapsed().as_secs_f64() * 1000.0;
            assert_eq!(canonical["tasks"].as_array().unwrap().len(), 10_001 + run);
            let reader = Connection::open(temp.path().join("snapshot.db")).unwrap();
            assert_eq!(
                reader
                    .query_row("SELECT count(*) FROM tasks", [], |row| row.get::<_, i64>(0))
                    .unwrap() as usize,
                10_001 + run
            );
            println!("snapshot run={run} retained={retained} lock_ms={locked:.2} read_ms={:.2} merge_ms={:.2} replace_ms={:.2} commit_ms={:.2} total_ms={committed:.2}",
                read - locked, merge - read, replace - merge, committed - replace);
            if let Ok(budget) = std::env::var("MINDWTR_SNAPSHOT_BUDGET_MS") {
                assert!(
                    committed < budget.parse::<f64>().unwrap(),
                    "snapshot exceeded diagnostic budget: {committed:.2}ms"
                );
            }
        }
    }

    #[test]
    fn classifies_a_real_contended_sqlite_write_as_retryable() {
        let temp = tempfile::tempdir().expect("should create temp dir");
        let db_path = temp.path().join("contended.db");

        let holder = Connection::open(&db_path).expect("should open the holding connection");
        holder
            .execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER);")
            .expect("should initialize the database");
        let blocked = Connection::open(&db_path).expect("should open the blocked connection");
        blocked
            .busy_timeout(Duration::from_millis(0))
            .expect("should disable the busy timeout");

        holder
            .execute_batch("BEGIN EXCLUSIVE;")
            .expect("should take the write lock");
        let error = blocked
            .execute_batch("BEGIN IMMEDIATE; INSERT INTO t VALUES (1); COMMIT;")
            .expect_err("the second writer should be locked out")
            .to_string();

        assert!(
            is_retryable_storage_error(&error),
            "a contended write should be retryable, got {error:?}"
        );
    }

    #[test]
    fn classifies_sqlite_lock_codes_as_retryable_and_real_faults_as_final() {
        let busy = rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(5), None).to_string();
        let locked = rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(6), None).to_string();
        assert!(is_retryable_storage_error(&busy), "SQLITE_BUSY: {busy:?}");
        assert!(
            is_retryable_storage_error(&locked),
            "SQLITE_LOCKED: {locked:?}"
        );
        assert!(is_retryable_storage_error("Resource busy"));
        assert!(is_retryable_storage_error(
            "Resource temporarily unavailable (os error 11)"
        ));

        assert!(!is_retryable_storage_error("no such table: tasks"));
        assert!(!is_retryable_storage_error("unable to open database file"));
        assert!(!is_retryable_storage_error("disk I/O error"));
        assert!(!is_retryable_storage_error(
            "database disk image is malformed"
        ));
        assert!(!is_retryable_storage_error(""));
    }

    #[test]
    fn due_advance_migrates_and_round_trips_explicit_off() {
        use serde_json::json;
        let mut conn = Connection::open_in_memory().unwrap();
        let legacy_schema = SQLITE_SCHEMA.replace("  reminderPolicy TEXT,\n  dueReminderLeadMinutes INTEGER,\n  startReminderLeadMinutes INTEGER\n);", "  reminderPolicy TEXT\n);");
        assert_ne!(legacy_schema, SQLITE_SCHEMA);
        conn.execute_batch(&legacy_schema).unwrap();
        let generation = sqlite_schema_generation(&conn).unwrap();
        conn.execute("INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 14, ?1)", [generation]).unwrap();
        initialize_sqlite_schema(&mut conn).unwrap();
        for minutes in [15, 1440, 0] {
            let task = json!({"id":"advance", "title":"Advance", "status":"next", "tags":[], "contexts":[],
                "createdAt":"2026-01-01", "updatedAt":"2026-01-01", "dueReminderLeadMinutes":minutes});
            replace_task_row(&conn, &task).unwrap();
            let read = conn.query_row("SELECT * FROM tasks WHERE id='advance'", [], row_to_task_value).unwrap();
            assert_eq!(read["dueReminderLeadMinutes"], minutes);
        }
        conn.execute("UPDATE tasks SET dueReminderLeadMinutes=10081 WHERE id='advance'", []).unwrap();
        let invalid = conn.query_row("SELECT * FROM tasks WHERE id='advance'", [], row_to_task_value).unwrap();
        assert!(invalid.get("dueReminderLeadMinutes").is_none());
    }

    #[test]
    fn start_advance_migrates_and_round_trips_explicit_off() {
        use serde_json::json;
        let mut conn = Connection::open_in_memory().unwrap();
        let legacy_schema = SQLITE_SCHEMA.replace(
            "  dueReminderLeadMinutes INTEGER,\n  startReminderLeadMinutes INTEGER\n);",
            "  dueReminderLeadMinutes INTEGER\n);",
        );
        assert_ne!(legacy_schema, SQLITE_SCHEMA);
        conn.execute_batch(&legacy_schema).unwrap();
        let generation = sqlite_schema_generation(&conn).unwrap();
        conn.execute("INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 15, ?1)", [generation]).unwrap();
        initialize_sqlite_schema(&mut conn).unwrap();
        for minutes in [5, 15, 30, 60, 0] {
            let task = json!({"id":"advance", "title":"Advance", "status":"next", "tags":[], "contexts":[],
                "createdAt":"2026-01-01", "updatedAt":"2026-01-01", "startReminderLeadMinutes":minutes});
            replace_task_row(&conn, &task).unwrap();
            let read = conn
                .query_row(
                    "SELECT * FROM tasks WHERE id='advance'",
                    [],
                    row_to_task_value,
                )
                .unwrap();
            assert_eq!(read["startReminderLeadMinutes"], minutes);
        }
        conn.execute(
            "UPDATE tasks SET startReminderLeadMinutes=61 WHERE id='advance'",
            [],
        )
        .unwrap();
        let invalid = conn
            .query_row(
                "SELECT * FROM tasks WHERE id='advance'",
                [],
                row_to_task_value,
            )
            .unwrap();
        assert!(invalid.get("startReminderLeadMinutes").is_none());
    }

    #[test]
    fn waiting_since_migrates_a_release_140_database_and_round_trips() {
        use serde_json::json;
        let mut conn = Connection::open_in_memory().unwrap();
        let legacy_schema = SQLITE_SCHEMA.replace("  waitingSince TEXT,\n", "");
        assert_ne!(legacy_schema, SQLITE_SCHEMA);
        conn.execute_batch(&legacy_schema).unwrap();
        assert!(!has_column(&conn, "tasks", "waitingSince").unwrap());
        let generation = sqlite_schema_generation(&conn).unwrap();
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 20, ?1)",
            [generation],
        )
        .unwrap();
        initialize_sqlite_schema(&mut conn).unwrap();
        assert!(has_column(&conn, "tasks", "waitingSince").unwrap());
        let task = json!({"id":"waiting", "title":"Reply from Ana", "status":"waiting", "tags":[], "contexts":[],
            "createdAt":"2026-11-01T09:00:00.000Z", "updatedAt":"2026-12-01T09:00:00.000Z",
            "waitingSince":"2026-12-01T09:00:00.000Z"});
        replace_task_row(&conn, &task).unwrap();
        let read = conn
            .query_row(
                "SELECT * FROM tasks WHERE id='waiting'",
                [],
                row_to_task_value,
            )
            .unwrap();
        assert_eq!(read["waitingSince"], "2026-12-01T09:00:00.000Z");
    }

    #[test]
    fn reminder_policy_migration_keeps_legacy_absence_and_round_trips_new_values() {
        let mut conn = Connection::open_in_memory().unwrap();
        let legacy_schema = SQLITE_SCHEMA.replace(
            "  purgedAt TEXT,\n  reminderPolicy TEXT,\n  dueReminderLeadMinutes INTEGER,\n  startReminderLeadMinutes INTEGER\n);",
            "  purgedAt TEXT\n);",
        );
        assert_ne!(legacy_schema, SQLITE_SCHEMA);
        conn.execute_batch(&legacy_schema).unwrap();
        conn.execute("INSERT INTO tasks (id,title,status,createdAt,updatedAt,suppressMindwtrReminders) VALUES ('legacy','Legacy','next','2026-01-01','2026-01-01',0)", []).unwrap();
        initialize_sqlite_schema(&mut conn).unwrap();
        let legacy = conn
            .query_row(
                "SELECT * FROM tasks WHERE id='legacy'",
                [],
                row_to_task_value,
            )
            .unwrap();
        assert!(legacy.get("reminderPolicy").is_none());
        assert_eq!(legacy["suppressMindwtrReminders"], false);
        for policy in ["inherit", "send", "skip", "start", "due"] {
            let task = serde_json::json!({"id":policy,"title":"Policy","status":"next","tags":[],"contexts":[],
                "createdAt":"2026-01-01","updatedAt":"2026-01-01","reminderPolicy":policy,"repeatReminderMinutes":15,"rev":2,"suppressMindwtrReminders":false});
            upsert_task_row(&conn, &task).unwrap();
            let read = conn
                .query_row(
                    "SELECT * FROM tasks WHERE id=?1",
                    [policy],
                    row_to_task_value,
                )
                .unwrap();
            assert_eq!(read["reminderPolicy"], policy);
            assert_eq!(read["repeatReminderMinutes"], 15);
            assert_eq!(
                read["suppressMindwtrReminders"],
                matches!(policy, "start" | "due")
            );
            let mut stale = task.clone();
            stale["rev"] = serde_json::json!(1);
            stale.as_object_mut().unwrap().remove("reminderPolicy");
            upsert_task_row(&conn, &stale).unwrap();
            let retained = conn
                .query_row(
                    "SELECT * FROM tasks WHERE id=?1",
                    [policy],
                    row_to_task_value,
                )
                .unwrap();
            assert_eq!(retained, read);
        }
        let mut persisted = read_sqlite_data(&conn).unwrap();
        persisted["tasks"].as_array_mut().unwrap().retain(|task| {
            matches!(
                task.get("reminderPolicy").and_then(Value::as_str),
                Some("start" | "due")
            )
        });
        let mut full_replacement = Connection::open_in_memory().unwrap();
        initialize_sqlite_schema(&mut full_replacement).unwrap();
        let mut incoming = persisted.clone();
        for task in incoming["tasks"].as_array_mut().unwrap() {
            task["suppressMindwtrReminders"] = serde_json::json!(false);
        }
        assert_eq!(
            replace_json_in_sqlite(&mut full_replacement, &incoming).unwrap(),
            persisted
        );
        conn.execute(
            "UPDATE tasks SET reminderPolicy='sometimes' WHERE id='legacy'",
            [],
        )
        .unwrap();
        let invalid = conn
            .query_row(
                "SELECT * FROM tasks WHERE id='legacy'",
                [],
                row_to_task_value,
            )
            .unwrap();
        assert!(invalid.get("reminderPolicy").is_none());
    }

    #[test]
    fn rust_task_mapper_matches_core_schema_fixture() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-sync-schema.fixture.json"
        ))
        .expect("valid Task schema fixture");
        let fields = schema
            .get("fields")
            .and_then(Value::as_array)
            .expect("Task schema fields");
        let fixture = schema.get("fixture").expect("Task schema payload");

        let mut expected_keys: Vec<String> = fields
            .iter()
            .map(|field| {
                field
                    .get("name")
                    .and_then(Value::as_str)
                    .expect("Task schema field name")
                    .to_string()
            })
            .collect();
        expected_keys.sort();

        let mut fixture_keys: Vec<String> = fixture
            .as_object()
            .expect("Task schema fixture object")
            .keys()
            .cloned()
            .collect();
        fixture_keys.sort();
        assert_eq!(
            fixture_keys, expected_keys,
            "fixture must cover every Task field"
        );

        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch("PRAGMA foreign_keys = OFF;")
            .expect("should disable fixture foreign keys");
        upsert_task_row(&conn, fixture).expect("should write exhaustive Task fixture");

        let task_id = fixture
            .get("id")
            .and_then(Value::as_str)
            .expect("Task fixture id");
        let mapped = conn
            .query_row(
                "SELECT * FROM tasks WHERE id = ?1",
                [task_id],
                row_to_task_value,
            )
            .expect("should map exhaustive Task row");
        let mut actual_keys: Vec<String> = mapped
            .as_object()
            .expect("mapped Task object")
            .keys()
            .cloned()
            .collect();
        actual_keys.sort();

        assert_eq!(
            actual_keys, expected_keys,
            "Rust row_to_task_value must return every core Task field"
        );
        assert_eq!(
            &mapped, fixture,
            "Rust Task mapper must preserve every shared fixture value"
        );
    }

    #[test]
    fn show_future_recurrence_round_trips_as_true_or_absent() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-sync-schema.fixture.json"
        ))
        .expect("valid Task schema fixture");
        let fixture = schema
            .get("fixture")
            .and_then(Value::as_object)
            .expect("Task schema payload")
            .clone();

        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch("PRAGMA foreign_keys = OFF;")
            .expect("should disable fixture foreign keys");

        let write = |id: &str, value: Option<bool>, has_recurrence: bool| {
            let mut task = fixture.clone();
            if !has_recurrence {
                task.remove("recurrence");
            }
            task.insert("id".to_string(), Value::String(id.to_string()));
            match value {
                Some(flag) => {
                    task.insert("showFutureRecurrence".to_string(), Value::Bool(flag));
                }
                None => {
                    task.remove("showFutureRecurrence");
                }
            }
            upsert_task_row(&conn, &Value::Object(task)).expect("should write task row");
        };
        let read = |id: &str| -> Option<Value> {
            conn.query_row("SELECT * FROM tasks WHERE id = ?1", [id], row_to_task_value)
                .expect("should map task row")
                .get("showFutureRecurrence")
                .cloned()
        };

        write("sfr-true", Some(true), true);
        write("sfr-false", Some(false), true);
        write("sfr-absent", None, true);
        write("sfr-no-recurrence", Some(true), false);

        let stored: (i64, Option<String>) = conn
            .query_row(
                "SELECT showFutureRecurrence, recurrence FROM tasks WHERE id = ?1",
                ["sfr-no-recurrence"],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("should read stored recurrence columns");
        assert_eq!(stored, (1, None));
        assert_eq!(read("sfr-no-recurrence"), None);

        assert_eq!(read("sfr-true"), Some(Value::Bool(true)));

        assert_eq!(read("sfr-false"), None);
        assert_eq!(read("sfr-absent"), None);
    }

    #[test]
    fn completed_at_reads_absent_unless_done_or_archived() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-sync-schema.fixture.json"
        ))
        .expect("valid Task schema fixture");
        let fixture = schema
            .get("fixture")
            .and_then(Value::as_object)
            .expect("Task schema payload")
            .clone();

        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch("PRAGMA foreign_keys = OFF;")
            .expect("should disable fixture foreign keys");

        let write = |id: &str, status: &str| {
            let mut task = fixture.clone();
            task.insert("id".to_string(), Value::String(id.to_string()));
            task.insert("status".to_string(), Value::String(status.to_string()));
            task.insert(
                "completedAt".to_string(),
                Value::String("2026-06-04T10:00:00.000Z".to_string()),
            );
            upsert_task_row(&conn, &Value::Object(task)).expect("should write task row");
        };
        let read = |id: &str| -> Option<Value> {
            conn.query_row("SELECT * FROM tasks WHERE id = ?1", [id], row_to_task_value)
                .expect("should map task row")
                .get("completedAt")
                .cloned()
        };

        write("ca-done", "done");
        write("ca-archived", "archived");
        write("ca-next", "next");

        let stored: Option<String> = conn
            .query_row(
                "SELECT completedAt FROM tasks WHERE id = ?1",
                ["ca-next"],
                |row| row.get(0),
            )
            .expect("should read stored completedAt");
        assert_eq!(stored.as_deref(), Some("2026-06-04T10:00:00.000Z"));

        assert_eq!(
            read("ca-done"),
            Some(Value::String("2026-06-04T10:00:00.000Z".to_string()))
        );
        assert_eq!(
            read("ca-archived"),
            Some(Value::String("2026-06-04T10:00:00.000Z".to_string()))
        );
        assert_eq!(read("ca-next"), None);
    }

    #[test]
    fn snapshot_task_rows_map_like_single_row_reads() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-sync-schema.fixture.json"
        ))
        .expect("valid Task schema fixture");
        let fixture = schema
            .get("fixture")
            .and_then(Value::as_object)
            .expect("Task schema payload")
            .clone();

        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch("PRAGMA foreign_keys = OFF;")
            .expect("should disable fixture foreign keys");
        let full_id = fixture["id"].as_str().expect("fixture id").to_string();
        upsert_task_row(&conn, &Value::Object(fixture.clone())).expect("full row");
        upsert_task_row(
            &conn,
            &serde_json::json!({
                "id": "minimal", "title": "Minimal", "status": "inbox",
                "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"
            }),
        )
        .expect("minimal row");
        let mut mistyped = fixture.clone();
        mistyped.insert("id".to_string(), Value::String("mistyped".to_string()));
        upsert_task_row(&conn, &Value::Object(mistyped)).expect("mistyped row");
        conn.execute(
            "UPDATE tasks SET priority = x'00', pushCount = 'many', orderNum = 'first' WHERE id = 'mistyped'",
            [],
        )
        .expect("store values of the wrong type");

        let snapshot = read_sqlite_snapshot(&conn).expect("snapshot read");
        let snapshot_tasks = snapshot["tasks"].as_array().expect("snapshot tasks");
        assert_eq!(snapshot_tasks.len(), 3);
        for task in snapshot_tasks {
            let id = task["id"].as_str().expect("task id");
            let single = conn
                .query_row("SELECT * FROM tasks WHERE id = ?1", [id], row_to_task_value)
                .expect("single row read");
            assert_eq!(
                task, &single,
                "snapshot and single-row reads differ for {id}"
            );
        }
        let by_id = |id: &str| {
            snapshot_tasks
                .iter()
                .find(|task| task["id"] == id)
                .expect("task in snapshot")
                .clone()
        };
        assert_eq!(by_id(&full_id), Value::Object(fixture.clone()));
        let mistyped = by_id("mistyped");
        for skipped in ["priority", "pushCount", "order", "orderNum"] {
            assert!(mistyped.get(skipped).is_none(), "{skipped} must be skipped");
        }
        assert_eq!(mistyped["title"], fixture["title"]);

        let strict_columns =
            "id, title, status, relativeStartOffset, recurrence, tags, contexts, checklist, attachments, viewSectionIds, createdAt, updatedAt";
        let narrowed = conn
            .query_row(
                &format!("SELECT {strict_columns} FROM tasks WHERE id = 'minimal'"),
                [],
                row_to_task_value,
            )
            .expect("narrowed read keeps every strict column");
        let minimal = by_id("minimal");
        let mut narrowed_keys: Vec<&String> =
            narrowed.as_object().expect("narrowed").keys().collect();
        narrowed_keys.sort();
        assert_eq!(
            narrowed_keys,
            [
                "contexts",
                "createdAt",
                "id",
                "status",
                "tags",
                "title",
                "updatedAt"
            ]
        );
        for key in narrowed_keys {
            assert_eq!(narrowed[key], minimal[key]);
        }
        assert_eq!(minimal["isFocusedToday"], Value::Bool(false));
        let uppercase = conn
            .query_row(
                "SELECT id AS ID, title AS TITLE, status AS STATUS, relativeStartOffset AS RELATIVESTARTOFFSET, recurrence AS RECURRENCE, tags AS TAGS, contexts AS CONTEXTS, checklist AS CHECKLIST, attachments AS ATTACHMENTS, viewSectionIds AS VIEWSECTIONIDS, createdAt AS CREATEDAT, updatedAt AS UPDATEDAT, priority AS PRIORITY FROM tasks WHERE id = ?1",
                [&full_id],
                row_to_task_value,
            )
            .expect("column names match without case");
        assert_eq!(uppercase["priority"], fixture["priority"]);
        let missing_strict = conn.query_row(
            "SELECT id, title, status, createdAt, updatedAt FROM tasks WHERE id = 'minimal'",
            [],
            row_to_task_value,
        );
        assert!(matches!(
            missing_strict,
            Err(rusqlite::Error::InvalidColumnName(name)) if name == "relativeStartOffset"
        ));
    }

    #[test]
    fn query_tasks_with_connection_matches_task_query_fixture() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-query.fixtures.json"
        ))
        .expect("valid task query fixture");
        let cases = cases.as_array().expect("fixture array");
        assert!(!cases.is_empty(), "expected at least one fixture case");

        for test_case in cases {
            let name = test_case
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unnamed task query case");
            let conn = Connection::open_in_memory().expect("should open in-memory db");
            conn.execute_batch(SQLITE_SCHEMA)
                .expect("should create schema");

            conn.execute_batch("PRAGMA foreign_keys = OFF;")
                .expect("should disable fixture foreign keys");

            for task in test_case
                .get("tasks")
                .and_then(Value::as_array)
                .unwrap_or_else(|| panic!("missing tasks array for {name}"))
            {
                upsert_task_row(&conn, task)
                    .unwrap_or_else(|error| panic!("seeding task failed for {name}: {error}"));
            }

            let options: TaskQueryOptions = serde_json::from_value(
                test_case
                    .get("query")
                    .cloned()
                    .unwrap_or(serde_json::json!({})),
            )
            .unwrap_or_else(|error| panic!("invalid query descriptor for {name}: {error}"));
            let expected_ids: Vec<String> = test_case
                .get("expectedIds")
                .and_then(Value::as_array)
                .unwrap_or_else(|| panic!("missing expectedIds for {name}"))
                .iter()
                .filter_map(|value| value.as_str().map(str::to_string))
                .collect();

            let filtered = query_tasks_with_connection(&conn, &options).unwrap_or_else(|error| {
                panic!("query_tasks_with_connection failed for {name}: {error}")
            });
            let mut ids: Vec<String> = filtered
                .iter()
                .filter_map(|task| task.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            ids.sort();
            let mut expected_ids = expected_ids;
            expected_ids.sort();
            assert_eq!(ids, expected_ids, "{name}");
        }
    }

    #[test]
    fn detect_storage_mode_returns_standard_without_marker() {
        let exe_dir = std::env::temp_dir().join("mindwtr-portable-mode-without-marker");

        let mode = detect_storage_mode_from_exe_dir(Some(&exe_dir));

        assert_eq!(mode, StorageMode::Standard);
    }

    #[test]
    fn empty_leftover_directory_is_removed() {
        let parent = tempfile::tempdir().expect("should create temp parent");
        let target = parent.path().join("mindwtr-empty");
        fs::create_dir(&target).expect("should create target dir");

        assert!(remove_dir_if_empty(&target));
        assert!(!target.exists());
    }

    #[test]
    fn directory_holding_anything_is_left_alone() {
        let parent = tempfile::tempdir().expect("should create temp parent");
        let target = parent.path().join("mindwtr-occupied");
        fs::create_dir(&target).expect("should create target dir");
        let occupant = target.join("someone-elses.json");
        fs::write(&occupant, b"{}").expect("should write occupant file");

        assert!(!remove_dir_if_empty(&target));
        assert!(target.exists());
        assert!(occupant.exists());
    }

    #[test]
    fn missing_directory_is_not_an_error() {
        let parent = tempfile::tempdir().expect("should create temp parent");

        assert!(!remove_dir_if_empty(&parent.path().join("never-created")));
    }

    #[test]
    fn bootstrap_publication_replaces_partial_but_preserves_valid_data() {
        let temp = tempfile::tempdir().expect("data directory");
        let partial_path = temp.path().join("partial.json");
        fs::write(&partial_path, b"{\"tasks\":[").expect("partial legacy write");
        let initial = serde_json::json!({
            "tasks": [], "projects": [], "sections": [], "areas": [], "people": [],
            "settings": { "theme": "dark" }
        });

        assert!(write_initial_data_json_file(&partial_path, &initial)
            .expect("replace partial atomically"));
        assert_eq!(
            read_json_with_retries(&partial_path, 1).expect("valid replacement"),
            initial
        );

        let existing_path = temp.path().join("existing.json");
        let existing = serde_json::json!({
            "tasks": [], "projects": [], "sections": [], "areas": [], "people": [],
            "settings": { "theme": "light" }
        });
        write_data_json_file(&existing_path, &existing).expect("existing valid data");
        assert!(!write_initial_data_json_file(&existing_path, &initial)
            .expect("valid final wins no-clobber race"));
        assert_eq!(
            read_json_with_retries(&existing_path, 1).expect("preserved existing"),
            existing
        );
    }

    #[test]
    fn detect_storage_mode_returns_portable_when_marker_exists() {
        let exe_dir = tempfile::tempdir().expect("should create temp exe dir");
        let marker_path = exe_dir.path().join(PORTABLE_MARKER_FILE_NAME);
        fs::write(&marker_path, b"portable").expect("should write portable marker");

        let mode = detect_storage_mode_from_exe_dir(Some(exe_dir.path()));

        assert_eq!(
            mode,
            StorageMode::Portable {
                profile_root: exe_dir.path().join(PORTABLE_PROFILE_DIR_NAME),
            }
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_keeps_the_two_xdg_directories_as_they_are() {
        assert_ne!(os_config_dir(), os_data_dir());
        assert_eq!(get_device_config_dir_for_startup(), os_config_dir());
        assert_eq!(
            crate::storage_layout::standard_layout_root(&os_config_dir(), &os_data_dir()),
            None
        );
    }

    #[test]
    fn portable_profile_root_is_nested_under_executable_dir() {
        let exe_dir = std::env::temp_dir().join("mindwtr-portable");

        assert_eq!(
            portable_profile_root_for_exe_dir(&exe_dir),
            exe_dir.join(PORTABLE_PROFILE_DIR_NAME)
        );
    }

    #[test]
    fn ensure_projects_due_date_column_migrates_legacy_schema_before_indexing() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(
            r#"
            CREATE TABLE projects (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              color TEXT NOT NULL
            );
            "#,
        )
        .expect("should create legacy projects table");

        ensure_projects_due_date_column(&conn).expect("should add dueDate column and index");

        let mut stmt = conn
            .prepare("PRAGMA table_info(projects)")
            .expect("should inspect project columns");
        let column_names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read project columns")
            .map(|row| row.expect("column row"))
            .collect();
        assert!(column_names.iter().any(|name| name == "dueDate"));

        let mut idx_stmt = conn
            .prepare("PRAGMA index_list(projects)")
            .expect("should inspect project indexes");
        let index_names: Vec<String> = idx_stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read project indexes")
            .map(|row| row.expect("index row"))
            .collect();
        assert!(index_names
            .iter()
            .any(|name| name == "idx_projects_dueDate"));
    }

    #[test]
    fn ensure_column_migrates_legacy_projects_table_missing_start_date() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(
            r#"
            CREATE TABLE projects (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              color TEXT NOT NULL,
              dueDate TEXT
            );
            "#,
        )
        .expect("should create legacy projects table");

        ensure_column(&conn, "projects", "startDate", "TEXT").expect("should add startDate column");

        let mut stmt = conn
            .prepare("PRAGMA table_info(projects)")
            .expect("should inspect project columns");
        let column_names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read project columns")
            .map(|row| row.expect("column row"))
            .collect();
        assert!(column_names.iter().any(|name| name == "startDate"));

        ensure_column(&conn, "projects", "startDate", "TEXT")
            .expect("should be a no-op when startDate already exists");
    }

    #[test]
    fn sqlite_open_migrates_version_six_projects_table_missing_start_date() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-six-projects.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create version six schema");
        conn.execute_batch(
            "ALTER TABLE projects DROP COLUMN startDate;
             ALTER TABLE projects DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN viewSectionIds;
             ALTER TABLE projects DROP COLUMN repeatAfterCount;
             ALTER TABLE projects DROP COLUMN repeatAfterUnit;",
        )
        .expect("remove columns from the version six fixture");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 6, ?1)",
            params![schema_generation],
        )
        .expect("record version six schema state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version six database");

        assert!(has_column(&reopened, "projects", "startDate").expect("inspect project columns"));
        assert!(
            has_column(&reopened, "projects", "repeatAfterCount").expect("inspect project columns")
        );
        assert!(
            has_column(&reopened, "projects", "repeatAfterUnit").expect("inspect project columns")
        );
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read migrated state")
            .expect("migrated state row");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    #[test]
    fn sqlite_open_migrates_version_nine_projects_table_missing_view_section_ids() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-nine-projects.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create version nine schema");
        conn.execute_batch(
            "ALTER TABLE projects DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN viewSectionIds;
             ALTER TABLE projects DROP COLUMN repeatAfterCount;
             ALTER TABLE projects DROP COLUMN repeatAfterUnit;",
        )
        .expect("remove columns from the version nine fixture");
        conn.execute(
            "INSERT INTO projects (id, title, status, color, createdAt, updatedAt) VALUES ('kept-project', 'Keep project', 'someday', '#6B7280', '2026-09-01', '2026-09-01')",
            [],
        )
        .expect("seed legacy project");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 9, ?1)",
            params![schema_generation],
        )
        .expect("record version nine schema state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version nine database");

        assert!(
            has_column(&reopened, "projects", "viewSectionIds").expect("inspect project columns")
        );
        let kept: String = reopened
            .query_row(
                "SELECT title FROM projects WHERE id = 'kept-project'",
                [],
                |row| row.get(0),
            )
            .expect("legacy project survives");
        assert_eq!(kept, "Keep project");
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read migrated state")
            .expect("migrated state row");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    #[test]
    fn sqlite_open_migrates_version_ten_archive_timestamps_without_losing_rows() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-ten-archive.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create version ten schema");
        conn.execute_batch(
            "ALTER TABLE tasks DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN repeatAfterCount;
             ALTER TABLE projects DROP COLUMN repeatAfterUnit;",
        )
        .expect("remove columns from the version ten fixture");
        assert!(!has_column(&conn, "tasks", "archivedAt").expect("legacy task columns"));
        assert!(!has_column(&conn, "projects", "archivedAt").expect("legacy project columns"));
        conn.execute("INSERT INTO tasks (id, title, status, createdAt, updatedAt) VALUES ('kept-task', 'Keep task', 'archived', '2026-09-01', '2026-09-01')", []).expect("seed task");
        conn.execute("INSERT INTO projects (id, title, status, color, createdAt, updatedAt) VALUES ('kept-project', 'Keep project', 'archived', '#6B7280', '2026-09-01', '2026-09-01')", []).expect("seed project");
        let schema_generation = sqlite_schema_generation(&conn).expect("legacy generation");
        conn.execute("INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 10, ?1)", params![schema_generation]).expect("record legacy state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version ten database");
        assert!(has_column(&reopened, "tasks", "archivedAt").expect("task columns"));
        assert!(has_column(&reopened, "projects", "archivedAt").expect("project columns"));
        let data = read_sqlite_data(&reopened).expect("read migrated rows");
        assert_eq!(data["tasks"][0]["title"], "Keep task");
        assert_eq!(data["projects"][0]["title"], "Keep project");
        assert!(data["tasks"][0].get("archivedAt").is_none());
        assert!(data["projects"][0].get("archivedAt").is_none());
    }

    #[test]
    fn sqlite_open_repairs_current_version_missing_archive_timestamps() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-eleven-without-archive.sqlite");
        let conn = Connection::open(&db_path).expect("open database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create incomplete schema");
        conn.execute_batch(
            "ALTER TABLE tasks DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN archivedAt;",
        )
        .expect("remove archive columns from the current schema fixture");
        let schema_generation = sqlite_schema_generation(&conn).expect("schema generation");
        conn.execute("INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, ?1, ?2)", params![STORAGE_SCHEMA_VERSION, schema_generation]).expect("record current state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("repair incomplete schema");
        assert!(has_column(&reopened, "tasks", "archivedAt").expect("task columns"));
        assert!(has_column(&reopened, "projects", "archivedAt").expect("project columns"));
    }

    #[test]
    fn sqlite_incremental_rows_round_trip_archive_timestamps() {
        let mut conn = Connection::open_in_memory().expect("in-memory database");
        initialize_sqlite_schema(&mut conn).expect("initialize schema");
        let task = serde_json::json!({
            "id":"task", "title":"Task", "status":"archived",
            "createdAt":"2026-09-01T00:00:00Z", "updatedAt":"2026-09-02T00:00:00Z",
            "archivedAt":"2026-09-02T00:00:00Z"
        });
        let project = serde_json::json!({
            "id":"project", "title":"Project", "status":"archived", "color":"#6B7280",
            "createdAt":"2026-09-01T00:00:00Z", "updatedAt":"2026-09-02T00:00:00Z",
            "archivedAt":"2026-09-02T00:00:00Z"
        });
        replace_task_row(&conn, &task).expect("replace task");
        replace_project_row(&conn, &project).expect("upsert project");
        let data = read_sqlite_data(&conn).expect("read rows");
        assert_eq!(data["tasks"][0]["archivedAt"], task["archivedAt"]);
        assert_eq!(data["projects"][0]["archivedAt"], project["archivedAt"]);
    }

    #[test]
    fn sqlite_open_migrates_version_seven_tables_missing_cancellation_timestamps() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-seven-cancellation.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create version seven schema");
        conn.execute_batch(
            "ALTER TABLE tasks DROP COLUMN cancelledAt;
             ALTER TABLE projects DROP COLUMN cancelledAt;
             ALTER TABLE projects DROP COLUMN archivedAt;
             ALTER TABLE projects DROP COLUMN viewSectionIds;
             ALTER TABLE projects DROP COLUMN repeatAfterCount;
             ALTER TABLE projects DROP COLUMN repeatAfterUnit;",
        )
        .expect("remove columns from the version seven fixture");
        conn.execute(
            "INSERT INTO tasks (id, title, status, createdAt, updatedAt) VALUES ('kept-task', 'Keep task', 'next', '2026-09-01', '2026-09-01')",
            [],
        )
        .expect("seed legacy task");
        conn.execute(
            "INSERT INTO projects (id, title, status, color, createdAt, updatedAt) VALUES ('kept-project', 'Keep project', 'active', '#6B7280', '2026-09-01', '2026-09-01')",
            [],
        )
        .expect("seed legacy project");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 7, ?1)",
            params![schema_generation],
        )
        .expect("record version seven schema state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version seven database");

        assert!(has_column(&reopened, "tasks", "cancelledAt").expect("inspect task columns"));
        assert!(has_column(&reopened, "projects", "cancelledAt").expect("inspect project columns"));
        let task_title: String = reopened
            .query_row(
                "SELECT title FROM tasks WHERE id = 'kept-task'",
                [],
                |row| row.get(0),
            )
            .expect("read preserved task");
        let project_title: String = reopened
            .query_row(
                "SELECT title FROM projects WHERE id = 'kept-project'",
                [],
                |row| row.get(0),
            )
            .expect("read preserved project");
        assert_eq!(task_title, "Keep task");
        assert_eq!(project_title, "Keep project");
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read migrated state")
            .expect("migrated state row");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    fn task_index_columns(conn: &Connection) -> Vec<(String, Vec<String>)> {
        let mut names_stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tasks' AND sql IS NOT NULL ORDER BY name")
            .expect("prepare index list");
        let names: Vec<String> = names_stmt
            .query_map([], |row| row.get(0))
            .expect("list task indexes")
            .collect::<Result<_, _>>()
            .expect("read task index names");
        names
            .into_iter()
            .map(|name| {
                let mut columns_stmt = conn
                    .prepare("SELECT name FROM pragma_index_info(?1) ORDER BY seqno")
                    .expect("prepare index info");
                let columns: Vec<String> = columns_stmt
                    .query_map(params![name], |row| row.get(0))
                    .expect("read index columns")
                    .collect::<Result<_, _>>()
                    .expect("collect index columns");
                (name, columns)
            })
            .collect()
    }

    const DUPLICATE_TASK_INDEX_PAIRS: &[(&str, &str, &[&str])] = &[
        (
            "idx_tasks_project_id",
            "idx_tasks_projectId",
            &["projectId"],
        ),
        (
            "idx_tasks_updated_at",
            "idx_tasks_updatedAt",
            &["updatedAt"],
        ),
        (
            "idx_tasks_deleted_at",
            "idx_tasks_deletedAt",
            &["deletedAt"],
        ),
        ("idx_tasks_due_date", "idx_tasks_dueDate", &["dueDate"]),
        (
            "idx_tasks_start_time",
            "idx_tasks_startTime",
            &["startTime"],
        ),
        ("idx_tasks_review_at", "idx_tasks_reviewAt", &["reviewAt"]),
        (
            "idx_tasks_created_at",
            "idx_tasks_createdAt",
            &["createdAt"],
        ),
        (
            "idx_tasks_status_deleted_at",
            "idx_tasks_status_deletedAt",
            &["status", "deletedAt"],
        ),
        (
            "idx_tasks_project_status_deleted_at",
            "idx_tasks_project_status_deletedAt",
            &["projectId", "status", "deletedAt"],
        ),
    ];

    fn assert_one_task_index_per_duplicated_column_set(conn: &Connection) {
        let indexes = task_index_columns(conn);
        for (snake, camel, columns) in DUPLICATE_TASK_INDEX_PAIRS {
            assert!(
                !indexes.iter().any(|(name, _)| name == snake),
                "{snake} should have been dropped; indexes: {indexes:?}"
            );
            let expected: Vec<String> = columns.iter().map(|column| column.to_string()).collect();
            let matching: Vec<&String> = indexes
                .iter()
                .filter(|(_, index_columns)| *index_columns == expected)
                .map(|(name, _)| name)
                .collect();
            assert_eq!(
                matching.len(),
                1,
                "expected exactly one task index on {columns:?}, found {matching:?}"
            );
            assert_eq!(matching[0], camel);
        }
    }

    #[test]
    fn sqlite_open_drops_duplicate_task_indexes_from_a_version_eight_database() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-eight-duplicate-indexes.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("create version eight schema");
        for (snake, _, columns) in DUPLICATE_TASK_INDEX_PAIRS {
            conn.execute(
                &format!(
                    "CREATE INDEX IF NOT EXISTS {snake} ON tasks({})",
                    columns.join(", ")
                ),
                [],
            )
            .expect("create legacy snake_case index");
        }

        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_tasks_project_deletedAt ON tasks(projectId, deletedAt);
             CREATE INDEX IF NOT EXISTS idx_tasks_completedAt ON tasks(completedAt);",
        )
        .expect("apply core's extra indexes");
        conn.execute(
            "INSERT INTO tasks (id, title, status, createdAt, updatedAt) VALUES ('kept-task', 'Keep task', 'next', '2026-09-01', '2026-09-01')",
            [],
        )
        .expect("seed legacy task");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 8, ?1)",
            params![schema_generation],
        )
        .expect("record version eight schema state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version eight database");

        assert_one_task_index_per_duplicated_column_set(&reopened);
        let indexes = task_index_columns(&reopened);
        for kept in [
            "idx_tasks_status",
            "idx_tasks_project_deletedAt",
            "idx_tasks_completedAt",
        ] {
            assert!(
                indexes.iter().any(|(name, _)| name == kept),
                "{kept} should survive the migration; indexes: {indexes:?}"
            );
        }
        let task_title: String = reopened
            .query_row(
                "SELECT title FROM tasks WHERE id = 'kept-task'",
                [],
                |row| row.get(0),
            )
            .expect("read preserved task");
        assert_eq!(task_title, "Keep task");
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read migrated state")
            .expect("migrated state row");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
        drop(reopened);

        let conn = open_sqlite_path(&db_path).expect("reopen migrated database");
        drop_duplicate_task_indexes(&conn).expect("drop step is safe to re-run");
        drop_duplicate_task_indexes(&conn).expect("drop step is safe to re-run twice");
        assert_one_task_index_per_duplicated_column_set(&conn);
    }

    #[test]
    fn sqlite_open_creates_no_duplicate_task_indexes_in_a_new_database() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("fresh-indexes.sqlite");

        let conn = open_sqlite_path(&db_path).expect("open fresh database");

        assert_one_task_index_per_duplicated_column_set(&conn);
    }

    #[test]
    fn ensure_projects_purged_at_column_migrates_legacy_schema() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(
            r#"
            CREATE TABLE projects (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              color TEXT NOT NULL
            );
            "#,
        )
        .expect("should create legacy projects table");

        ensure_projects_purged_at_column(&conn).expect("should add purgedAt column");

        let mut stmt = conn
            .prepare("PRAGMA table_info(projects)")
            .expect("should inspect project columns");
        let column_names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read project columns")
            .map(|row| row.expect("column row"))
            .collect();
        assert!(column_names.iter().any(|name| name == "purgedAt"));
    }

    #[test]
    fn ensure_tasks_organization_indexes_create_energy_and_assignee_indexes() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(
            r#"
            CREATE TABLE tasks (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              energyLevel TEXT,
              assignedTo TEXT
            );
            "#,
        )
        .expect("should create tasks table");

        ensure_tasks_organization_indexes(&conn).expect("should create task organization indexes");

        let mut stmt = conn
            .prepare("PRAGMA index_list(tasks)")
            .expect("should inspect task indexes");
        let index_names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read task indexes")
            .map(|row| row.expect("index row"))
            .collect();
        assert!(index_names
            .iter()
            .any(|name| name == "idx_tasks_energyLevel"));
        assert!(index_names
            .iter()
            .any(|name| name == "idx_tasks_assignedTo"));
    }

    #[test]
    fn refuses_empty_snapshot_over_existing_entities() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let task = serde_json::json!({
            "id": "task-guard-1",
            "title": "Existing task",
            "status": "next",
            "createdAt": "2026-07-01T00:00:00.000Z",
            "updatedAt": "2026-07-01T00:00:00.000Z"
        });
        upsert_task_row(&conn, &task).expect("should upsert task");

        let empty = serde_json::json!({
            "tasks": [],
            "projects": [],
            "settings": {"theme": "dark"}
        });
        let result = refuse_empty_snapshot_overwrite(&conn, &empty, None);
        assert!(
            result.is_err(),
            "empty payload over live data must be refused"
        );

        let tombstoned = serde_json::json!({
            "tasks": [{
                "id": "task-guard-1",
                "title": "Existing task",
                "status": "next",
                "createdAt": "2026-07-01T00:00:00.000Z",
                "updatedAt": "2026-07-02T00:00:00.000Z",
                "deletedAt": "2026-07-02T00:00:00.000Z"
            }],
            "projects": []
        });
        refuse_empty_snapshot_overwrite(&conn, &tombstoned, None)
            .expect("tombstone-carrying payload should pass");

        let baseline = serde_json::json!({ "tasks": [task] });
        refuse_empty_snapshot_overwrite(&conn, &empty, Some(&baseline))
            .expect("an observed omission is guarded by the transactional row CAS");
        refuse_empty_snapshot_overwrite(&conn, &empty, Some(&serde_json::json!({})))
            .expect("an empty CAS baseline cannot remove unobserved canonical rows");
    }

    #[test]
    fn allows_empty_snapshot_on_fresh_database() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let empty = serde_json::json!({
            "tasks": [],
            "projects": [],
            "settings": {"language": "en"}
        });
        refuse_empty_snapshot_overwrite(&conn, &empty, None)
            .expect("settings-only save on a fresh database should pass");
    }

    #[test]
    fn counts_incoming_entities_across_all_collections() {
        assert_eq!(count_incoming_entities(&serde_json::json!({})), 0);
        assert_eq!(
            count_incoming_entities(&serde_json::json!({
                "tasks": [{"id": "t"}],
                "people": [{"id": "p"}, {"id": "q"}]
            })),
            3
        );
    }

    #[test]
    fn sqlite_round_trip_preserves_fractional_sort_orders() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let task = serde_json::json!({
            "id": "task-fractional-order",
            "title": "Dragged task",
            "status": "next",
            "order": 1536.5,
            "boardOrder": 12.25,
            "createdAt": "2026-05-01T00:00:00.000Z",
            "updatedAt": "2026-05-22T00:00:00.000Z"
        });

        upsert_task_row(&conn, &task).expect("should upsert task");
        let round_tripped = read_sqlite_data(&conn).expect("should read sqlite data");
        let task = round_tripped
            .get("tasks")
            .and_then(|value| value.as_array())
            .and_then(|tasks| tasks.first())
            .expect("should read task");

        assert_eq!(task.get("order").and_then(|v| v.as_f64()), Some(1536.5));
        assert_eq!(task.get("orderNum").and_then(|v| v.as_f64()), Some(1536.5));
        assert_eq!(task.get("boardOrder").and_then(|v| v.as_f64()), Some(12.25));
    }

    #[test]
    fn sqlite_task_upsert_preserves_sync_metadata_fields() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let task = serde_json::json!({
            "id": "task-upsert-1",
            "title": "Archived upsert task",
            "status": "archived",
            "description": "body",
            "textDirection": "rtl",
            "order": 7,
            "isFocusedToday": false,
            "suppressMindwtrReminders": false,
            "statusBeforeProjectArchive": "next",
            "completedAtBeforeProjectArchive": "2026-05-20T00:00:00.000Z",
            "isFocusedTodayBeforeProjectArchive": true,
            "projectArchivedAt": "2026-05-21T00:00:00.000Z",
            "createdAt": "2026-05-01T00:00:00.000Z",
            "updatedAt": "2026-05-22T00:00:00.000Z"
        });

        upsert_task_row(&conn, &task).expect("should upsert task");
        let round_tripped = read_sqlite_data(&conn).expect("should read sqlite data");
        let task = round_tripped
            .get("tasks")
            .and_then(|value| value.as_array())
            .and_then(|tasks| tasks.first())
            .expect("should read task");

        assert_eq!(
            task.get("textDirection"),
            Some(&Value::String("rtl".into()))
        );
        assert_eq!(task.get("order"), Some(&Value::Number(7.into())));
        assert_eq!(task.get("orderNum"), Some(&Value::Number(7.into())));
        assert_eq!(task.get("isFocusedToday"), Some(&Value::Bool(false)));
        assert_eq!(
            task.get("suppressMindwtrReminders"),
            Some(&Value::Bool(false))
        );
        assert_eq!(
            task.get("statusBeforeProjectArchive"),
            Some(&Value::String("next".into()))
        );
        assert_eq!(
            task.get("completedAtBeforeProjectArchive"),
            Some(&Value::String("2026-05-20T00:00:00.000Z".into()))
        );
        assert_eq!(
            task.get("isFocusedTodayBeforeProjectArchive"),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            task.get("projectArchivedAt"),
            Some(&Value::String("2026-05-21T00:00:00.000Z".into()))
        );
    }

    #[test]
    fn sqlite_round_trip_preserves_sync_metadata_fields() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        ensure_column(&conn, "tasks", "textDirection", "TEXT").expect("should add textDirection");
        ensure_column(&conn, "tasks", "statusBeforeProjectArchive", "TEXT")
            .expect("should add archived status");
        ensure_column(&conn, "tasks", "completedAtBeforeProjectArchive", "TEXT")
            .expect("should add archived completedAt");
        ensure_column(
            &conn,
            "tasks",
            "isFocusedTodayBeforeProjectArchive",
            "INTEGER",
        )
        .expect("should add archived focus flag");
        ensure_column(&conn, "tasks", "projectArchivedAt", "TEXT")
            .expect("should add project archived time");
        ensure_column(&conn, "sections", "deletedAtBeforeProjectArchive", "TEXT")
            .expect("should add section archived delete time");
        ensure_column(&conn, "sections", "projectArchivedAt", "TEXT")
            .expect("should add section project archived time");
        ensure_column(&conn, "areas", "deletedAtBeforeProjectArchive", "TEXT")
            .expect("should add area archived delete time");
        ensure_column(&conn, "areas", "projectArchivedAt", "TEXT")
            .expect("should add area project archived time");
        ensure_column(&conn, "projects", "taskSortBy", "TEXT")
            .expect("should add project task sort");

        let source = serde_json::json!({
            "tasks": [{
                "id": "task-1",
                "title": "Archived task",
                "status": "archived",
                "tags": [],
                "contexts": [],
                "description": "body",
                "textDirection": "rtl",
                "order": 11,
                "showFutureRecurrence": false,
                "isFocusedToday": false,
                "suppressMindwtrReminders": false,
                "statusBeforeProjectArchive": "waiting",
                "completedAtBeforeProjectArchive": "2026-05-20T00:00:00.000Z",
                "isFocusedTodayBeforeProjectArchive": false,
                "projectArchivedAt": "2026-05-21T00:00:00.000Z",
                "createdAt": "2026-05-01T00:00:00.000Z",
                "updatedAt": "2026-05-22T00:00:00.000Z"
            }],
            "projects": [{
                "id": "project-1",
                "title": "Project",
                "status": "active",
                "color": "#6B7280",
                "order": 1,
                "tagIds": [],
                "isSequential": false,
                "isFocused": false,
                "createdAt": "2026-05-01T00:00:00.000Z",
                "updatedAt": "2026-05-22T00:00:00.000Z",
                "deletedAt": "2026-05-23T00:00:00.000Z",
                "purgedAt": "2026-05-24T00:00:00.000Z"
            }],
            "sections": [{
                "id": "section-1",
                "projectId": "project-1",
                "title": "Archived section",
                "order": 1,
                "isCollapsed": false,
                "createdAt": "2026-05-01T00:00:00.000Z",
                "updatedAt": "2026-05-22T00:00:00.000Z",
                "deletedAt": "2026-05-23T00:00:00.000Z",
                "deletedAtBeforeProjectArchive": "2026-05-20T00:00:00.000Z",
                "projectArchivedAt": "2026-05-21T00:00:00.000Z"
            }],
            "areas": [{
                "id": "area-1",
                "name": "Archived area",
                "order": 1,
                "createdAt": "2026-05-01T00:00:00.000Z",
                "updatedAt": "2026-05-22T00:00:00.000Z",
                "deletedAt": "2026-05-23T00:00:00.000Z",
                "deletedAtBeforeProjectArchive": "2026-05-20T00:00:00.000Z",
                "projectArchivedAt": "2026-05-21T00:00:00.000Z"
            }],
            "people": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &source).expect("should migrate to sqlite");
        let round_tripped = read_sqlite_data(&conn).expect("should read sqlite data");
        let task = round_tripped
            .get("tasks")
            .and_then(|value| value.as_array())
            .and_then(|tasks| tasks.first())
            .expect("should read task");
        assert_eq!(
            task.get("textDirection"),
            Some(&Value::String("rtl".into()))
        );
        assert_eq!(task.get("order"), Some(&Value::Number(11.into())));
        assert_eq!(task.get("orderNum"), Some(&Value::Number(11.into())));

        assert_eq!(task.get("showFutureRecurrence"), None);
        assert_eq!(task.get("isFocusedToday"), Some(&Value::Bool(false)));
        assert_eq!(
            task.get("suppressMindwtrReminders"),
            Some(&Value::Bool(false))
        );
        assert_eq!(
            task.get("statusBeforeProjectArchive"),
            Some(&Value::String("waiting".into()))
        );
        assert_eq!(
            task.get("completedAtBeforeProjectArchive"),
            Some(&Value::String("2026-05-20T00:00:00.000Z".into()))
        );
        assert_eq!(
            task.get("isFocusedTodayBeforeProjectArchive"),
            Some(&Value::Bool(false))
        );
        assert_eq!(
            task.get("projectArchivedAt"),
            Some(&Value::String("2026-05-21T00:00:00.000Z".into()))
        );

        let project = round_tripped
            .get("projects")
            .and_then(|value| value.as_array())
            .and_then(|projects| projects.first())
            .expect("should read project");
        assert_eq!(project.get("isSequential"), Some(&Value::Bool(false)));
        assert_eq!(project.get("isFocused"), Some(&Value::Bool(false)));
        assert_eq!(
            project.get("deletedAt"),
            Some(&Value::String("2026-05-23T00:00:00.000Z".into()))
        );
        assert_eq!(
            project.get("purgedAt"),
            Some(&Value::String("2026-05-24T00:00:00.000Z".into()))
        );

        let section = round_tripped
            .get("sections")
            .and_then(|value| value.as_array())
            .and_then(|sections| sections.first())
            .expect("should read section");
        assert_eq!(section.get("isCollapsed"), Some(&Value::Bool(false)));
        assert_eq!(
            section.get("deletedAtBeforeProjectArchive"),
            Some(&Value::String("2026-05-20T00:00:00.000Z".into()))
        );
        assert_eq!(
            section.get("projectArchivedAt"),
            Some(&Value::String("2026-05-21T00:00:00.000Z".into()))
        );

        let area = round_tripped
            .get("areas")
            .and_then(|value| value.as_array())
            .and_then(|areas| areas.first())
            .expect("should read area");
        assert_eq!(
            area.get("deletedAtBeforeProjectArchive"),
            Some(&Value::String("2026-05-20T00:00:00.000Z".into()))
        );
        assert_eq!(
            area.get("projectArchivedAt"),
            Some(&Value::String("2026-05-21T00:00:00.000Z".into()))
        );
    }

    #[test]
    fn project_calendar_reference_and_explicit_removal_survive_sqlite() {
        let conn = Connection::open_in_memory().expect("open db");
        conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let mut project = serde_json::json!({
            "id": "reference-project", "title": "Project", "status": "active", "color": "#6B7280",
            "createdAt": "2026-11-01T10:00:00.000Z", "updatedAt": "2026-11-01T10:00:00.000Z",
            "calendarReference": {"sourceId": "feed", "uid": "event", "sourceName": "Calendar", "title": "Meeting",
                "start": "2026-11-01T10:00:00.000Z", "end": "2026-11-01T11:00:00.000Z", "allDay": false}
        });
        replace_project_row(&conn, &project).expect("write reference");
        let read = || {
            conn.query_row(
                "SELECT * FROM projects WHERE id='reference-project'",
                [],
                row_to_project_value,
            )
            .expect("read project")
        };
        assert_eq!(read()["calendarReference"], project["calendarReference"]);
        project["calendarReference"] = Value::Null;
        replace_project_row(&conn, &project).expect("clear reference");
        assert_eq!(read().get("calendarReference"), Some(&Value::Null));
        project
            .as_object_mut()
            .expect("project object")
            .remove("calendarReference");
        replace_project_row(&conn, &project).expect("write omitted reference");
        assert!(read().get("calendarReference").is_none());
    }

    #[test]
    fn project_repeat_interval_and_removal_survive_sqlite() {
        let conn = Connection::open_in_memory().expect("open db");
        conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let mut project = serde_json::json!({
            "id": "repeating-project", "title": "Project", "status": "active", "color": "#6B7280",
            "createdAt": "2026-11-01T10:00:00.000Z", "updatedAt": "2026-11-01T10:00:00.000Z",
            "repeatAfterMonths": 1200,
        });
        let read = || {
            conn.query_row(
                "SELECT * FROM projects WHERE id='repeating-project'",
                [],
                row_to_project_value,
            )
            .expect("read project")
        };
        replace_project_row(&conn, &project).expect("write legacy repeat interval");
        assert_eq!(read()["repeatAfterCount"], 1200);
        assert_eq!(read()["repeatAfterUnit"], "month");

        project["repeatAfterCount"] = Value::from(2);
        project["repeatAfterUnit"] = Value::from("week");
        replace_project_row(&conn, &project).expect("write repeat interval");
        assert_eq!(read()["repeatAfterCount"], 2);
        assert_eq!(read()["repeatAfterUnit"], "week");

        project["repeatAfterCount"] = Value::Null;
        replace_project_row(&conn, &project).expect("clear repeat interval with incomplete pair");
        assert!(read().get("repeatAfterCount").is_none());
        assert!(read().get("repeatAfterUnit").is_none());
    }

    #[test]
    fn sqlite_open_migrates_legacy_month_intervals_and_preserves_clear() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-nineteen-repeats.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
        conn.execute_batch(
            "ALTER TABLE projects DROP COLUMN repeatAfterCount;
             ALTER TABLE projects DROP COLUMN repeatAfterUnit;
             ALTER TABLE projects ADD COLUMN repeatAfterMonths INTEGER;
             INSERT INTO projects (id, title, status, color, createdAt, updatedAt, repeatAfterMonths)
               VALUES ('repeat', 'Repeat', 'active', '#6B7280', '2026-09-01', '2026-09-01', 6),
                      ('invalid', 'Invalid', 'active', '#6B7280', '2026-09-01', '2026-09-01', 1.5);
             INSERT INTO tasks (id, title, status, projectId, createdAt, updatedAt)
               VALUES ('task', 'Task', 'next', 'repeat', '2026-09-01', '2026-09-01');",
        )
        .expect("create and seed legacy schema");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 19, ?1)",
            params![schema_generation],
        )
        .expect("record version nineteen schema state");
        drop(conn);

        let read_project = |conn: &Connection, id: &str| {
            conn.query_row(
                "SELECT * FROM projects WHERE id = ?1",
                [id],
                row_to_project_value,
            )
            .expect("read project")
        };
        let mut reopened = open_sqlite_path(&db_path).expect("migrate repeat intervals");
        let mut repeated = read_project(&reopened, "repeat");
        assert_eq!(repeated["repeatAfterCount"], 6);
        assert_eq!(repeated["repeatAfterUnit"], "month");
        let invalid = read_project(&reopened, "invalid");
        assert!(invalid.get("repeatAfterCount").is_none());
        assert!(invalid.get("repeatAfterUnit").is_none());
        assert_eq!(
            read_sqlite_data(&reopened).expect("read task")["tasks"][0]["projectId"],
            "repeat"
        );

        let fields = repeated.as_object_mut().expect("project object");
        fields.remove("repeatAfterCount");
        fields.remove("repeatAfterUnit");
        replace_project_row(&reopened, &repeated).expect("clear migrated repeat interval");
        reopened
            .execute("DELETE FROM storage_schema_state", [])
            .expect("require schema check");
        initialize_sqlite_schema(&mut reopened).expect("recheck schema");
        let cleared = read_project(&reopened, "repeat");
        assert!(cleared.get("repeatAfterCount").is_none());
        assert!(cleared.get("repeatAfterUnit").is_none());
    }

    #[test]
    fn sqlite_round_trip_preserves_fully_populated_task_and_project_fields() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        ensure_column(&conn, "projects", "taskSortBy", "TEXT")
            .expect("should add project task sort");

        let task = serde_json::json!({
            "id": "task-full",
            "title": "Full task",
            "status": "done",
            "priority": "high",
            "energyLevel": "medium",
            "assignedTo": "person-1",
            "taskMode": "deep",
            "startTime": "2026-06-01T08:30:00.000Z",
            "relativeStartOffset": {
                "amount": -2,
                "unit": "day"
            },
            "dueDate": "2026-06-02T12:00:00.000Z",
            "recurrence": {
                "type": "weekly",
                "interval": 2,
                "weekdays": [1, 3]
            },
            "showFutureRecurrence": true,
            "pushCount": 3,
            "tags": ["tag-1", "tag-2"],
            "contexts": ["context-1"],
            "checklist": [{
                "id": "check-1",
                "title": "Check one",
                "isCompleted": false
            }],
            "description": "Task body",
            "textDirection": "rtl",
            "attachments": [{
                "id": "task-attachment-1",
                "kind": "file",
                "title": "task.pdf",
                "uri": "file:///task.pdf",
                "cloudKey": "attachments/task.pdf",
                "localStatus": "available",
                "createdAt": "2026-06-01T08:00:00.000Z",
                "updatedAt": "2026-06-01T08:00:00.000Z"
            }],
            "location": "Office",
            "projectId": "project-full",
            "sectionId": "section-1",
            "viewSectionIds": {
                "someday": "someday-books",
                "future-scope": "future-heading"
            },
            "areaId": "area-1",
            "order": 17,
            "boardOrder": 4,
            "focusOrder": 2,
            "isFocusedToday": true,
            "timeEstimate": "45m",
            "timeSpentMinutes": 95,
            "suppressMindwtrReminders": true,
            "reminderPolicy": "skip",
            "repeatReminderMinutes": 15,
            "reviewAt": "2026-06-03T09:00:00.000Z",
            "completedAt": "2026-06-04T10:00:00.000Z",
            "cancelledAt": "2026-06-04T11:00:00.000Z",
            "archivedAt": "2026-06-04T11:00:00.000Z",
            "statusBeforeProjectArchive": "next",
            "completedAtBeforeProjectArchive": "2026-06-05T10:00:00.000Z",
            "isFocusedTodayBeforeProjectArchive": false,
            "projectArchivedAt": "2026-06-06T10:00:00.000Z",
            "rev": 42,
            "revBy": "device-a",
            "createdAt": "2026-06-01T08:00:00.000Z",
            "updatedAt": "2026-06-07T08:00:00.000Z",
            "deletedAt": "2026-06-08T08:00:00.000Z",
            "purgedAt": "2026-06-09T08:00:00.000Z"
        });
        let project = serde_json::json!({
            "id": "project-full",
            "repeatAfterCount": 6,
            "repeatAfterUnit": "year",
            "title": "Full project",
            "status": "waiting",
            "color": "#2563eb",
            "order": 9,
            "tagIds": ["tag-1"],
            "isSequential": true,
            "sequentialScope": "section",
            "taskSortBy": "due",
            "isFocused": true,
            "supportNotes": "Project notes",
            "viewSectionIds": {
                "someday": "someday-travel",
                "future-scope": "future-heading"
            },
            "attachments": [{
                "id": "project-attachment-1",
                "kind": "file",
                "title": "project.pdf",
                "uri": "file:///project.pdf",
                "cloudKey": "attachments/project.pdf",
                "localStatus": "available",
                "createdAt": "2026-06-01T08:00:00.000Z",
                "updatedAt": "2026-06-01T08:00:00.000Z"
            }],
            "dueDate": "2026-06-10T12:00:00.000Z",
            "startDate": "2026-06-01T09:00:00.000Z",
            "reviewAt": "2026-06-11T09:00:00.000Z",
            "cancelledAt": "2026-06-11T10:00:00.000Z",
            "archivedAt": "2026-06-11T10:00:00.000Z",
            "areaId": "area-1",
            "areaTitle": "Work",
            "rev": 43,
            "revBy": "device-b",
            "createdAt": "2026-06-01T08:00:00.000Z",
            "updatedAt": "2026-06-07T08:00:00.000Z",
            "deletedAt": "2026-06-08T08:00:00.000Z",
            "purgedAt": "2026-06-09T08:00:00.000Z"
        });

        let source = serde_json::json!({
            "tasks": [task.clone()],
            "projects": [project.clone()],
            "areas": [{
                "id": "area-1",
                "name": "Work",
                "order": 1,
                "createdAt": "2026-06-01T00:00:00.000Z",
                "updatedAt": "2026-06-01T00:00:00.000Z"
            }],
            "sections": [{
                "id": "section-1",
                "projectId": "project-full",
                "title": "Section one",
                "order": 1,
                "createdAt": "2026-06-01T00:00:00.000Z",
                "updatedAt": "2026-06-01T00:00:00.000Z"
            }],
            "people": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &source).expect("should write fully populated records");
        let round_tripped = read_sqlite_data(&conn).expect("should read sqlite data");
        let round_tripped_task = round_tripped
            .get("tasks")
            .and_then(|value| value.as_array())
            .and_then(|tasks| tasks.first())
            .expect("should read task");
        let round_tripped_project = round_tripped
            .get("projects")
            .and_then(|value| value.as_array())
            .and_then(|projects| projects.first())
            .expect("should read project");

        for key in [
            "id",
            "title",
            "status",
            "priority",
            "energyLevel",
            "assignedTo",
            "taskMode",
            "startTime",
            "relativeStartOffset",
            "dueDate",
            "recurrence",
            "showFutureRecurrence",
            "pushCount",
            "tags",
            "contexts",
            "checklist",
            "description",
            "textDirection",
            "attachments",
            "location",
            "projectId",
            "sectionId",
            "viewSectionIds",
            "areaId",
            "order",
            "boardOrder",
            "focusOrder",
            "isFocusedToday",
            "timeEstimate",
            "timeSpentMinutes",
            "suppressMindwtrReminders",
            "reminderPolicy",
            "repeatReminderMinutes",
            "reviewAt",
            "completedAt",
            "cancelledAt",
            "archivedAt",
            "statusBeforeProjectArchive",
            "completedAtBeforeProjectArchive",
            "isFocusedTodayBeforeProjectArchive",
            "projectArchivedAt",
            "rev",
            "revBy",
            "createdAt",
            "updatedAt",
            "deletedAt",
            "purgedAt",
        ] {
            assert_eq!(
                round_tripped_task.get(key),
                task.get(key),
                "task field {key}"
            );
        }
        assert_eq!(round_tripped_task.get("orderNum"), task.get("order"));

        for key in [
            "id",
            "title",
            "status",
            "color",
            "order",
            "tagIds",
            "isSequential",
            "sequentialScope",
            "taskSortBy",
            "isFocused",
            "supportNotes",
            "attachments",
            "dueDate",
            "startDate",
            "reviewAt",
            "repeatAfterCount",
            "repeatAfterUnit",
            "cancelledAt",
            "archivedAt",
            "areaId",
            "areaTitle",
            "viewSectionIds",
            "rev",
            "revBy",
            "createdAt",
            "updatedAt",
            "deletedAt",
            "purgedAt",
        ] {
            assert_eq!(
                round_tripped_project.get(key),
                project.get(key),
                "project field {key}"
            );
        }
    }

    #[test]
    fn ensure_tasks_fts_schema_recreates_index_missing_assigned_to() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch(
            r#"
            DROP TRIGGER tasks_ai;
            DROP TRIGGER tasks_ad;
            DROP TRIGGER tasks_au;
            DROP TABLE tasks_fts;
            CREATE VIRTUAL TABLE tasks_fts USING fts5(
              id UNINDEXED,
              title,
              description,
              tags,
              contexts,
              checklist,
              location,
              content=''
            );
            "#,
        )
        .expect("should create legacy fts table");

        ensure_fts_ready(&mut conn).expect("should recreate tasks FTS table");

        let mut stmt = conn
            .prepare("PRAGMA table_info(tasks_fts)")
            .expect("should inspect fts columns");
        let column_names: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("should read fts columns")
            .map(|row| row.expect("column row"))
            .collect();

        assert!(column_names.iter().any(|name| name == "checklist"));
        assert!(column_names.iter().any(|name| name == "location"));
        assert!(column_names.iter().any(|name| name == "assignedTo"));
    }

    #[test]
    fn warm_sqlite_open_defers_fts_drift_repair_until_search() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("warm-open.sqlite");
        let conn = open_sqlite_path(&db_path).expect("initialize database");
        conn.execute(
            "INSERT INTO tasks (id, title, status, createdAt, updatedAt) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "task-search-repair",
                "Needle phrase",
                "next",
                "2026-08-09T00:00:00.000Z",
                "2026-08-09T00:00:00.000Z"
            ],
        )
        .expect("insert searchable task");
        conn.execute("INSERT INTO tasks_fts(tasks_fts) VALUES('delete-all')", [])
            .expect("remove FTS content without changing schema generation");
        drop(conn);

        let mut reopened = open_sqlite_path(&db_path).expect("warm reopen");
        let before_search: i64 = reopened
            .query_row("SELECT COUNT(*) FROM tasks_fts", [], |row| row.get(0))
            .expect("inspect unrepaired FTS index");
        assert_eq!(
            before_search, 0,
            "warm open must not scan and repair FTS content"
        );

        let result = search_fts_with_connection(&mut reopened, "needle")
            .expect("search should repair FTS content first");
        assert_eq!(result["tasks"][0]["id"], "task-search-repair");
    }

    #[test]
    fn single_task_save_leaves_no_stale_search_row_for_an_edited_title() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut conn = open_sqlite_path(&temp.path().join("stale-fts.sqlite")).expect("open");
        let task = |id: &str, title: &str| {
            serde_json::json!({"id": id, "title": title, "status": "next",
                "createdAt": "2026-12-10T00:00:00.000Z", "updatedAt": "2026-12-10T00:00:00.000Z"})
        };
        let snapshot = |tasks: Vec<Value>| {
            serde_json::json!({"tasks": tasks, "projects": [], "sections": [], "areas": [],
                "people": [], "settings": {}})
        };
        replace_json_in_sqlite(
            &mut conn,
            &snapshot(vec![
                task("a", "Alpha"),
                task("b", "Oldword"),
                task("c", "Gamma"),
            ]),
        )
        .expect("seed tasks");
        replace_task_row(&conn, &task("b", "Freshword")).expect("save one task");
        replace_json_in_sqlite(
            &mut conn,
            &snapshot(vec![
                task("a", "Alpha"),
                task("b", "Freshword"),
                task("c", "Gamma"),
                task("d", "Delta"),
            ]),
        )
        .expect("full save");

        let stale = search_fts_with_connection(&mut conn, "oldword").expect("search old title");
        assert_eq!(stale["tasks"], serde_json::json!([]));
        let fresh = search_fts_with_connection(&mut conn, "freshword").expect("search new title");
        assert_eq!(fresh["tasks"][0]["id"], "b");
    }

    #[test]
    fn styled_unicode_query_finds_plain_titles_through_full_text_search() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut conn = open_sqlite_path(&temp.path().join("styled-fts.sqlite")).expect("open");
        let task = |id: &str, title: &str| {
            serde_json::json!({"id": id, "title": title, "status": "next",
                "createdAt": "2026-12-10T00:00:00.000Z", "updatedAt": "2026-12-10T00:00:00.000Z"})
        };
        let data = serde_json::json!({
            "tasks": [task("plain", "Task list"), task("ligature", "Review file"), task("cjk", "明天会议")],
            "projects": [], "sections": [], "areas": [], "people": [], "settings": {}
        });
        replace_json_in_sqlite(&mut conn, &data).expect("seed tasks");

        let ids = |conn: &mut Connection, query: &str| -> Vec<Value> {
            let found = search_fts_with_connection(conn, query).expect("search");
            found["tasks"]
                .as_array()
                .expect("task list")
                .iter()
                .map(|task| task["id"].clone())
                .collect()
        };
        assert_eq!(
            ids(&mut conn, "\u{1D683}\u{1D68A}\u{1D69C}\u{1D694}"),
            vec!["plain"]
        );
        assert_eq!(
            ids(&mut conn, "\u{FF34}\u{FF41}\u{FF53}\u{FF4B}"),
            vec!["plain"]
        );
        assert_eq!(ids(&mut conn, "\u{FB01}le"), vec!["ligature"]);
        assert_eq!(ids(&mut conn, "明天会议"), vec!["cjk"]);
    }

    fn stored_checklist(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT checklist FROM tasks WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .expect("read stored checklist")
    }

    #[test]
    fn full_save_leaves_out_plain_string_checklist_items() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut conn =
            open_sqlite_path(&temp.path().join("string-checklist.sqlite")).expect("open");
        let data = serde_json::json!({
            "tasks": [{"id": "t1", "title": "Groceries", "status": "next",
                "checklist": ["x", {"id": "c1", "title": "realitem", "isCompleted": false},
                    {"title": "untagged"}],
                "createdAt": "2026-12-10T00:00:00.000Z", "updatedAt": "2026-12-10T00:00:00.000Z"}],
            "projects": [], "sections": [], "areas": [], "people": [], "settings": {}
        });

        let saved = replace_json_in_sqlite(&mut conn, &data)
            .expect("a plain string checklist item must not fail the save");

        let kept = serde_json::json!([
            {"id": "c1", "title": "realitem", "isCompleted": false},
            {"title": "untagged"}
        ]);
        let stored = stored_checklist(&conn, "t1").expect("checklist stored");
        assert_eq!(serde_json::from_str::<Value>(&stored).unwrap(), kept);
        let found = search_fts_with_connection(&mut conn, "realitem").expect("search checklist");
        assert_eq!(found["tasks"][0]["id"], "t1");

        replace_json_in_sqlite(&mut conn, &saved).expect("save the stored data again");
        assert_eq!(stored_checklist(&conn, "t1"), Some(stored));
    }

    #[test]
    fn single_task_save_leaves_out_a_checklist_that_is_not_a_list() {
        let temp = tempfile::tempdir().expect("tempdir");
        let conn = open_sqlite_path(&temp.path().join("text-checklist.sqlite")).expect("open");
        let task = serde_json::json!({"id": "t1", "title": "Groceries", "status": "next",
            "checklist": "x", "createdAt": "2026-12-10T00:00:00.000Z",
            "updatedAt": "2026-12-10T00:00:00.000Z"});

        replace_task_row(&conn, &task).expect("a text checklist must not fail the save");

        assert_eq!(stored_checklist(&conn, "t1"), None);
    }

    #[test]
    fn sqlite_open_reinitializes_after_schema_generation_changes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("schema-generation.sqlite");
        let conn = open_sqlite_path(&db_path).expect("initialize database");
        conn.execute("DROP TRIGGER tasks_ai", [])
            .expect("simulate external DDL");
        let changed_generation = sqlite_schema_generation(&conn).expect("changed generation");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("reinitialize changed schema");
        let trigger_count: i64 = reopened
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'tasks_ai'",
                [],
                |row| row.get(0),
            )
            .expect("inspect repaired trigger");
        let repaired_generation = sqlite_schema_generation(&reopened).expect("repaired generation");
        let stored_state = stored_sqlite_schema_state(&reopened)
            .expect("read schema state")
            .expect("schema state row");

        assert_eq!(trigger_count, 1);
        assert!(repaired_generation > changed_generation);
        assert_eq!(stored_state.schema_generation, repaired_generation);
        assert_eq!(stored_state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    #[test]
    fn sqlite_open_reinitializes_after_same_generation_file_replacement() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("same-generation-replacement.sqlite");
        let initialized = open_sqlite_path(&db_path).expect("initialize database");
        let cached_generation =
            sqlite_schema_generation(&initialized).expect("cached schema generation");
        drop(initialized);
        let warmed = open_sqlite_path(&db_path).expect("warm the process cache with file identity");
        assert_eq!(
            sqlite_schema_generation(&warmed).expect("warmed schema generation"),
            cached_generation,
        );
        drop(warmed);

        let replacement_path = temp.path().join("replacement.sqlite");
        let replacement = Connection::open(&replacement_path).expect("replacement database");
        replacement
            .pragma_update(None, "schema_version", cached_generation)
            .expect("match the cached schema generation");
        assert_eq!(
            sqlite_schema_generation(&replacement).expect("replacement schema generation"),
            cached_generation,
        );
        drop(replacement);

        fs::remove_file(&db_path).expect("remove the initialized database");
        fs::rename(&replacement_path, &db_path).expect("replace the database at the same path");

        let reopened = open_sqlite_path(&db_path).expect("initialize the replacement database");
        assert!(sqlite_table_exists(&reopened, "tasks").expect("inspect replacement schema"));
        let stored_state = stored_sqlite_schema_state(&reopened)
            .expect("read replacement schema state")
            .expect("replacement schema state row");
        assert_eq!(stored_state.storage_version, STORAGE_SCHEMA_VERSION);
        assert_eq!(
            stored_state.schema_generation,
            sqlite_schema_generation(&reopened).expect("reinitialized schema generation"),
        );
    }

    #[test]
    fn sqlite_open_reinitializes_after_same_generation_in_place_overwrite() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("same-generation-overwrite.sqlite");
        let initialized = open_sqlite_path(&db_path).expect("initialize database");
        let cached_generation =
            sqlite_schema_generation(&initialized).expect("cached schema generation");
        drop(initialized);
        drop(open_sqlite_path(&db_path).expect("warm the process cache"));

        let replacement_path = temp.path().join("overwrite-source.sqlite");
        let replacement = Connection::open(&replacement_path).expect("replacement database");
        replacement
            .pragma_update(None, "schema_version", cached_generation)
            .expect("match the cached schema generation");
        drop(replacement);
        let replacement_bytes = fs::read(&replacement_path).expect("read replacement database");

        let mut destination = fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&db_path)
            .expect("open existing database object for overwrite");
        destination
            .write_all(&replacement_bytes)
            .expect("overwrite database contents in place");
        destination.sync_all().expect("sync replacement contents");
        drop(destination);

        let reopened = open_sqlite_path(&db_path).expect("initialize overwritten database");
        assert!(sqlite_table_exists(&reopened, "tasks").expect("inspect overwritten schema"));
        let stored_state = stored_sqlite_schema_state(&reopened)
            .expect("read overwritten schema state")
            .expect("overwritten schema state row");
        assert_eq!(stored_state.storage_version, STORAGE_SCHEMA_VERSION);
        assert_eq!(
            stored_state.schema_generation,
            sqlite_schema_generation(&reopened).expect("reinitialized schema generation"),
        );
    }

    #[test]
    fn failed_sqlite_initialization_is_retried() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("retry-initialization.sqlite");
        let conn = Connection::open(&db_path).expect("legacy connection");
        conn.execute_batch(SQLITE_SCHEMA).expect("legacy schema");
        conn.execute_batch(
            r#"
            DROP TRIGGER tasks_ai;
            DROP TRIGGER tasks_ad;
            DROP TRIGGER tasks_au;
            INSERT INTO tasks (id, title, status, checklist, createdAt, updatedAt)
            VALUES ('task-malformed-checklist', 'Repair me', 'next', '{malformed',
                    '2026-08-09T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
            INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
            SELECT rowid, title, '', '', '', '', '', '' FROM tasks;
            "#,
        )
        .expect("prepare failing migration");
        drop(conn);

        let error = open_sqlite_path(&db_path).expect_err("malformed FTS rebuild should fail");
        assert!(
            error.contains("malformed JSON"),
            "unexpected error: {error}"
        );

        let conn = Connection::open(&db_path).expect("repair connection");
        conn.execute(
            "UPDATE tasks SET checklist = '[]' WHERE id = 'task-malformed-checklist'",
            [],
        )
        .expect("repair malformed checklist");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("retry initialization");
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read state")
            .expect("current state");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    #[test]
    fn concurrent_first_sqlite_opens_share_one_current_schema() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = Arc::new(temp.path().join("concurrent-open.sqlite"));
        let start = Arc::new(Barrier::new(3));
        let handles = (0..2)
            .map(|_| {
                let db_path = Arc::clone(&db_path);
                let start = Arc::clone(&start);
                std::thread::spawn(move || {
                    start.wait();
                    open_sqlite_path(db_path.as_ref()).map(drop)
                })
            })
            .collect::<Vec<_>>();
        start.wait();

        for handle in handles {
            handle
                .join()
                .expect("initialization thread")
                .expect("concurrent open");
        }

        let conn = open_sqlite_path(db_path.as_ref()).expect("inspect initialized database");
        let state_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM storage_schema_state", [], |row| {
                row.get(0)
            })
            .expect("count schema state rows");
        assert_eq!(state_count, 1);
    }

    #[test]
    fn every_sqlite_connection_keeps_connection_local_pragmas() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("connection-pragmas.sqlite");

        for _ in 0..2 {
            let conn = open_sqlite_path(&db_path).expect("open configured connection");
            let foreign_keys: i64 = conn
                .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
                .expect("foreign key setting");
            let busy_timeout: i64 = conn
                .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
                .expect("busy timeout setting");
            let temp_store: i64 = conn
                .query_row("PRAGMA temp_store", [], |row| row.get(0))
                .expect("temp store setting");
            assert_eq!(foreign_keys, 1);
            assert_eq!(busy_timeout, SQLITE_BUSY_TIMEOUT_MS as i64);
            assert_eq!(temp_store, 2);
        }
    }

    #[test]
    fn sqlite_fts_indexes_checklist_titles() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let data = serde_json::json!({
            "tasks": [{
                "id": "task-checklist",
                "title": "Travel prep",
                "status": "next",
                "tags": [],
                "contexts": [],
                "checklist": [
                    { "id": "item-1", "title": "Book shuttle", "isCompleted": false },
                    { "id": "item-2", "title": "Print ticket", "isCompleted": false }
                ],
                "createdAt": "2026-05-25T00:00:00.000Z",
                "updatedAt": "2026-05-25T00:00:00.000Z"
            }],
            "projects": [],
            "areas": [],
            "sections": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &data).expect("should write data");

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH ?1",
                params!["shuttle*"],
                |row| row.get(0),
            )
            .expect("should search fts");

        assert_eq!(count, 1);
    }

    #[test]
    fn sqlite_fts_tracks_assignee_insert_update_and_delete() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let data = serde_json::json!({
            "tasks": [{
                "id": "task-assignee",
                "title": "Prepare handoff",
                "status": "next",
                "assignedTo": "Alice Example",
                "tags": [],
                "contexts": [],
                "checklist": [],
                "createdAt": "2026-08-09T00:00:00.000Z",
                "updatedAt": "2026-08-09T00:00:00.000Z"
            }],
            "projects": [],
            "areas": [],
            "sections": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &data).expect("should write data");

        let search_count = |query: &str| -> i64 {
            conn.query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH ?1",
                params![query],
                |row| row.get(0),
            )
            .expect("should search fts")
        };

        assert_eq!(search_count("alice*"), 1);

        conn.execute(
            "UPDATE tasks SET assignedTo = ?1 WHERE id = ?2",
            params!["Bob Example", "task-assignee"],
        )
        .expect("should update assignee");
        assert_eq!(search_count("alice*"), 0);
        assert_eq!(search_count("bob*"), 1);

        conn.execute("DELETE FROM tasks WHERE id = ?1", params!["task-assignee"])
            .expect("should delete task");
        assert_eq!(search_count("bob*"), 0);
    }

    #[test]
    fn sqlite_fts_trigger_migration_rebuilds_stale_assignee_content_once() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        conn.execute_batch(
            r#"
            DROP TRIGGER tasks_ai;
            DROP TRIGGER tasks_ad;
            DROP TRIGGER tasks_au;
            INSERT INTO tasks (id, title, status, assignedTo, createdAt, updatedAt)
            VALUES ('task-stale-assignee', 'Prepare handoff', 'next', 'Alice Example',
                    '2026-08-09T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
            INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location)
            SELECT rowid, title, '', '', '', '', '' FROM tasks WHERE id = 'task-stale-assignee';
            INSERT OR IGNORE INTO schema_migrations (version) VALUES (3);
            "#,
        )
        .expect("should create stale pre-migration index content");

        let before: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH 'alice*'",
                [],
                |row| row.get(0),
            )
            .expect("should search stale index");
        assert_eq!(before, 0);

        assert!(ensure_fts_ready(&mut conn).expect("should migrate and rebuild FTS atomically"));

        let after: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH 'alice*'",
                [],
                |row| row.get(0),
            )
            .expect("should search rebuilt index");
        assert_eq!(after, 1);
        assert!(!ensure_fts_ready(&mut conn).expect("migration should be idempotent"));
        let after_restart: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH 'alice*'",
                [],
                |row| row.get(0),
            )
            .expect("should preserve rebuilt terms on restart");
        assert_eq!(after_restart, 1);
    }

    #[test]
    fn sqlite_fts_migration_failure_rolls_back_for_other_connections() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("fts-rollback.sqlite");
        let mut writer = Connection::open(&db_path).expect("writer connection");
        writer
            .execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        writer
            .execute_batch(
                r#"
                DROP TRIGGER tasks_ai;
                DROP TRIGGER tasks_ad;
                DROP TRIGGER tasks_au;
                DELETE FROM schema_migrations WHERE version = 4;
                INSERT INTO tasks (id, title, status, checklist, createdAt, updatedAt)
                VALUES ('task-malformed-checklist', 'Stable searchable term', 'next', '{malformed',
                        '2026-08-09T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
                INSERT INTO tasks_fts (rowid, title, description, tags, contexts, checklist, location, assignedTo)
                SELECT rowid, title, '', '', '', '', '', '' FROM tasks;
                "#,
            )
            .expect("should prepare stale FTS state");
        let reader = Connection::open(&db_path).expect("reader connection");

        let error =
            ensure_fts_ready(&mut writer).expect_err("malformed checklist should fail rebuild");
        assert!(
            error.contains("malformed JSON"),
            "unexpected error: {error}"
        );

        let visible_terms: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM tasks_fts WHERE tasks_fts MATCH 'stable*'",
                [],
                |row| row.get(0),
            )
            .expect("reader should retain pre-migration index");
        let visible_task_triggers: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'tasks_a%'",
                [],
                |row| row.get(0),
            )
            .expect("reader should inspect rolled-back triggers");
        let visible_marker: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 4",
                [],
                |row| row.get(0),
            )
            .expect("reader should inspect rolled-back migration marker");

        assert_eq!(visible_terms, 1);
        assert_eq!(visible_task_triggers, 0);
        assert_eq!(visible_marker, 0);
    }

    #[test]
    fn sqlite_project_round_trip_preserves_sequential_scope_and_task_sort() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        ensure_column(&conn, "projects", "taskSortBy", "TEXT")
            .expect("should add project task sort");

        let data = serde_json::json!({
            "tasks": [],
            "projects": [{
                "id": "project-1",
                "title": "Project",
                "status": "active",
                "color": "#6B7280",
                "order": 1,
                "tagIds": [],
                "isSequential": true,
                "sequentialScope": "section",
                "taskSortBy": "created-desc",
                "createdAt": "2026-05-25T00:00:00.000Z",
                "updatedAt": "2026-05-25T00:00:00.000Z"
            }],
            "areas": [],
            "sections": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &data).expect("should write data");
        let read = read_sqlite_data(&conn).expect("should read data");
        let project = read["projects"]
            .as_array()
            .and_then(|projects| projects.first())
            .expect("project should exist");

        assert_eq!(project["sequentialScope"], "section");
        assert_eq!(project["taskSortBy"], "created-desc");
    }

    #[test]
    fn sqlite_open_migrates_version_thirteen_without_flow_mode_columns() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("version-thirteen-flow.sqlite");
        let conn = Connection::open(&db_path).expect("open legacy database");
        let version_thirteen_schema = SQLITE_SCHEMA
            .replace("  perSectionFlow INTEGER,\n", "")
            .replace(
                "  isCollapsed INTEGER,\n  isSequential INTEGER,\n",
                "  isCollapsed INTEGER,\n",
            );
        assert_ne!(version_thirteen_schema, SQLITE_SCHEMA);
        conn.execute_batch(&version_thirteen_schema)
            .expect("create version thirteen schema");
        assert!(!has_column(&conn, "sections", "isSequential").expect("inspect legacy sections"));
        conn.execute(
            "INSERT INTO projects (id, title, status, color, createdAt, updatedAt) VALUES ('p', 'Trip', 'active', '#6B7280', '2026-10-01', '2026-10-01')",
            [],
        )
        .expect("seed legacy project");
        let schema_generation = sqlite_schema_generation(&conn).expect("read legacy generation");
        conn.execute(
            "INSERT INTO storage_schema_state (id, storage_version, schema_generation) VALUES (1, 13, ?1)",
            params![schema_generation],
        )
        .expect("record version thirteen schema state");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("migrate version thirteen database");

        assert!(
            has_column(&reopened, "projects", "perSectionFlow").expect("inspect project columns")
        );
        assert!(has_column(&reopened, "sections", "isSequential").expect("inspect section columns"));
        let project = &read_sqlite_data(&reopened).unwrap()["projects"][0];
        assert_eq!(project["title"], "Trip");
        assert!(
            project.get("perSectionFlow").is_none(),
            "a legacy row reads as never set"
        );
        let state = stored_sqlite_schema_state(&reopened)
            .expect("read migrated state")
            .expect("migrated state row");
        assert_eq!(state.storage_version, STORAGE_SCHEMA_VERSION);
    }

    #[test]
    fn sqlite_flow_mode_fields_round_trip_and_keep_never_set_absent() {
        let mut conn = Connection::open_in_memory().expect("open db");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let at = "2026-10-21T10:00:00.000Z";
        let mut data = serde_json::json!({"tasks": [], "projects": [
            {"id": "p", "title": "Camping Trip", "status": "active", "color": "#94a3b8", "order": 0,
             "tagIds": [], "perSectionFlow": true, "rev": 1, "createdAt": at, "updatedAt": at},
            {"id": "q", "title": "Plain", "status": "active", "color": "#94a3b8", "order": 1,
             "tagIds": [], "rev": 1, "createdAt": at, "updatedAt": at}
        ], "areas": [], "sections": [
            {"id": "s1", "projectId": "p", "title": "Book campsite", "order": 0, "isSequential": true,
             "rev": 1, "createdAt": at, "updatedAt": at},
            {"id": "s2", "projectId": "p", "title": "Prep", "order": 1, "isSequential": false,
             "rev": 1, "createdAt": at, "updatedAt": at},
            {"id": "s3", "projectId": "p", "title": "Later", "order": 2,
             "rev": 1, "createdAt": at, "updatedAt": at}
        ], "settings": {}});
        migrate_json_to_sqlite(&mut conn, &data).expect("full save");
        let stored = read_sqlite_data(&conn).unwrap();
        assert_eq!(stored["projects"][0]["perSectionFlow"], true);
        assert!(stored["projects"][1].get("perSectionFlow").is_none());
        assert_eq!(stored["sections"][0]["isSequential"], true);
        assert_eq!(stored["sections"][1]["isSequential"], false);
        assert!(stored["sections"][2].get("isSequential").is_none());

        data["projects"][0]["perSectionFlow"] = Value::Bool(false);
        data["projects"][0]["rev"] = serde_json::json!(2);
        replace_project_row(&conn, &data["projects"][0]).expect("scoped project write");
        assert_eq!(
            read_sqlite_data(&conn).unwrap()["projects"][0]["perSectionFlow"],
            false
        );
    }

    #[test]
    fn sqlite_project_color_override_round_trip() {
        let mut conn = Connection::open_in_memory().expect("open db");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let mut data = serde_json::json!({"tasks": [], "projects": [{
            "id": "p", "title": "Project", "status": "active", "color": "#94a3b8",
            "colorOverride": "#94a3b8", "order": 0, "tagIds": [], "rev": 1,
            "createdAt": "2026-10-20T10:00:00.000Z", "updatedAt": "2026-10-20T10:00:00.000Z"
        }], "areas": [], "sections": [], "settings": {}});
        migrate_json_to_sqlite(&mut conn, &data).expect("full save");
        assert_eq!(
            read_sqlite_data(&conn).unwrap()["projects"][0]["colorOverride"],
            "#94a3b8"
        );
        data["projects"][0]["colorOverride"] = Value::Null;
        data["projects"][0]["rev"] = serde_json::json!(2);
        replace_project_row(&conn, &data["projects"][0]).expect("scoped reset");
        assert!(read_sqlite_data(&conn).unwrap()["projects"][0]["colorOverride"].is_null());
        let cell: Option<String> = conn
            .query_row(
                "SELECT colorOverride FROM projects WHERE id='p'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cell, None);
    }

    #[test]
    fn sqlite_people_round_trip_preserves_people() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let data = serde_json::json!({
            "tasks": [],
            "projects": [],
            "areas": [],
            "sections": [],
            "people": [{
                "id": "person-1",
                "name": "Ada Lovelace",
                "note": "review owner",
                "referenceLink": "https://example.com/ada",
                "rev": 7,
                "revBy": "device-1",
                "createdAt": "2026-05-25T00:00:00.000Z",
                "updatedAt": "2026-05-26T00:00:00.000Z"
            }],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &data).expect("should write data");
        let read = read_sqlite_data(&conn).expect("should read data");
        let person = read["people"]
            .as_array()
            .and_then(|people| people.first())
            .expect("person should exist");

        assert_eq!(person["id"], "person-1");
        assert_eq!(person["name"], "Ada Lovelace");
        assert_eq!(person["note"], "review owner");
        assert_eq!(person["referenceLink"], "https://example.com/ada");
        assert_eq!(person["rev"], 7);
        assert_eq!(person["revBy"], "device-1");
        assert_eq!(person["createdAt"], "2026-05-25T00:00:00.000Z");
        assert_eq!(person["updatedAt"], "2026-05-26T00:00:00.000Z");
    }

    #[test]
    fn stale_snapshot_preserves_newer_and_missing_sqlite_tasks() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let current = serde_json::json!({
            "tasks": [
                {
                    "id": "task-shared",
                    "title": "Newer API edit",
                    "status": "next",
                    "tags": [],
                    "contexts": [],
                    "rev": 5,
                    "revBy": "desktop-local-api",
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T12:00:00Z"
                },
                {
                    "id": "task-api-only",
                    "title": "Created after UI snapshot",
                    "status": "inbox",
                    "tags": [],
                    "contexts": [],
                    "rev": 1,
                    "revBy": "desktop-local-api",
                    "createdAt": "2026-07-31T12:01:00Z",
                    "updatedAt": "2026-07-31T12:01:00Z"
                }
            ],
            "projects": [],
            "areas": [],
            "sections": [],
            "people": [],
            "settings": { "deviceId": "device-a" }
        });
        migrate_json_to_sqlite(&mut conn, &current).expect("should seed current sqlite data");

        let stale_ui_snapshot = serde_json::json!({
            "tasks": [{
                "id": "task-shared",
                "title": "Stale UI edit",
                "status": "next",
                "tags": [],
                "contexts": [],
                "rev": 4,
                "revBy": "desktop-ui",
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T11:00:00Z"
            }],
            "projects": [],
            "areas": [],
            "sections": [],
            "people": [],
            "settings": { "deviceId": "device-a" }
        });
        migrate_json_to_sqlite(&mut conn, &stale_ui_snapshot)
            .expect("stale snapshot should merge safely");

        let persisted = read_sqlite_data(&conn).expect("should read merged sqlite data");
        let tasks = persisted["tasks"].as_array().expect("tasks");
        assert_eq!(
            tasks.len(),
            2,
            "absence is not deletion; deletions use tombstones"
        );
        let shared = tasks
            .iter()
            .find(|task| task["id"] == "task-shared")
            .expect("shared task");
        assert_eq!(shared["title"], "Newer API edit");
        assert_eq!(shared["rev"], 5);
        assert!(tasks.iter().any(|task| task["id"] == "task-api-only"));

        let deletion = serde_json::json!({
            "tasks": [{
                "id": "task-shared",
                "title": "Newer API edit",
                "status": "next",
                "tags": [],
                "contexts": [],
                "rev": 6,
                "revBy": "desktop-ui",
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T13:00:00Z",
                "deletedAt": "2026-07-31T13:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "deviceId": "device-a" }
        });
        migrate_json_to_sqlite(&mut conn, &deletion).expect("revisioned tombstone should merge");
        let persisted = read_sqlite_data(&conn).expect("should read tombstone");
        let shared = persisted["tasks"]
            .as_array()
            .and_then(|tasks| tasks.iter().find(|task| task["id"] == "task-shared"))
            .expect("shared task tombstone");
        assert_eq!(shared["rev"], 6);
        assert_eq!(shared["deletedAt"], "2026-07-31T13:00:00Z");
    }

    #[test]
    fn locked_mutation_reloads_reapplies_and_rolls_back_errors() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let current = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Concurrent writer", "status": "next",
                "tags": [], "contexts": [], "rev": 5, "revBy": "mcp",
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        migrate_json_to_sqlite(&mut conn, &current).expect("seed current data");

        let mut patch = |data: &mut Value| {
            let task = data["tasks"][0].as_object_mut().expect("task object");
            assert_eq!(task.get("rev"), Some(&Value::Number(5.into())));
            task.insert(
                "title".to_string(),
                Value::String("Reapplied patch".to_string()),
            );
            task.insert("rev".to_string(), Value::Number(6.into()));
            Ok(())
        };
        let (_, canonical) =
            mutate_data_in_transaction(&conn, &mut patch).expect("locked mutation should persist");
        assert_eq!(canonical["tasks"][0]["title"], "Reapplied patch");
        assert_eq!(canonical["tasks"][0]["rev"], 6);

        let mut fail = |data: &mut Value| -> Result<(), String> {
            data["tasks"][0]["title"] = Value::String("Must roll back".to_string());
            Err("validation failed".to_string())
        };
        assert!(mutate_data_in_transaction(&conn, &mut fail).is_err());
        assert_eq!(
            read_sqlite_data(&conn).expect("rolled-back data")["tasks"][0]["title"],
            "Reapplied patch"
        );
    }

    #[test]
    fn read_transaction_prevents_cross_table_torn_snapshot() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let reader = Connection::open(&db_path).expect("open reader");
        reader.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let mut writer = Connection::open(&db_path).expect("open writer");
        writer
            .execute_batch(SQLITE_SCHEMA)
            .expect("configure writer");
        let committed = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Committed together", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            }],
            "projects": [{
                "id": "project-1", "title": "Committed together", "status": "active",
                "color": "#2563EB", "order": 0, "tagIds": [],
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            }],
            "areas": [], "sections": [], "people": [], "settings": {}
        });

        let observed = with_sqlite_read_transaction(&reader, false, |conn| {
            let tasks_before: i64 = conn
                .query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            migrate_json_to_sqlite(&mut writer, &committed)?;
            let projects_after_commit: i64 = conn
                .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            Ok((tasks_before, projects_after_commit))
        })
        .expect("read one SQLite snapshot");

        assert_eq!(observed, (0, 0));
        let latest = read_sqlite_snapshot(&reader).expect("read post-commit snapshot");
        assert_eq!(latest["tasks"].as_array().map(Vec::len), Some(1));
        assert_eq!(latest["projects"].as_array().map(Vec::len), Some(1));
    }

    #[test]
    fn equal_revision_snapshot_uses_update_metadata_not_arrival_order() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let snapshot = |title: &str, updated_at: &str, rev_by: &str| {
            serde_json::json!({
                "tasks": [{
                    "id": "task-1",
                    "title": title,
                    "status": "next",
                    "tags": [],
                    "contexts": [],
                    "rev": 3,
                    "revBy": rev_by,
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": updated_at
                }],
                "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            })
        };

        migrate_json_to_sqlite(
            &mut conn,
            &snapshot("Newer content", "2026-07-31T12:00:00Z", "writer-b"),
        )
        .expect("should seed");
        migrate_json_to_sqlite(
            &mut conn,
            &snapshot("Older content", "2026-07-31T11:00:00Z", "writer-a"),
        )
        .expect("should merge equal revision");

        let persisted = read_sqlite_data(&conn).expect("should read merged data");
        assert_eq!(persisted["tasks"][0]["title"], "Newer content");
    }

    #[test]
    fn unchanged_entities_keep_stored_rows_while_changed_ones_follow_arbitration() {
        let task = |id: &str, title: &str, rev: i64, updated_at: &str| {
            serde_json::json!({
                "id": id, "title": title, "status": "next", "tags": [], "contexts": [],
                "rev": rev, "revBy": "writer-a",
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": updated_at
            })
        };
        let mut tombstone = task("deleted", "Gone", 4, "2026-07-31T11:00:00Z");
        tombstone["deletedAt"] = Value::String("2026-07-31T11:00:00Z".to_string());
        let unchanged = vec![
            task("plain", "Plain", 2, "2026-07-31T11:00:00Z"),
            task("future", "Future", 1, "2999-01-01T00:00:00Z"),
            serde_json::json!({
                "id": "revisionless", "title": "Old", "status": "inbox", "tags": [], "contexts": [],
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            }),
            tombstone,
        ];
        let snapshot = |extra: Vec<Value>| {
            let mut tasks = unchanged.clone();
            tasks.extend(extra);
            serde_json::json!({
                "tasks": tasks, "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            })
        };
        let current = snapshot(vec![
            task("stale-incoming", "Stored newer", 5, "2026-07-31T12:00:00Z"),
            task("newer-incoming", "Stored older", 1, "2026-07-31T12:00:00Z"),
        ]);
        let incoming = snapshot(vec![
            task(
                "stale-incoming",
                "Incoming older",
                4,
                "2026-07-31T13:00:00Z",
            ),
            task(
                "newer-incoming",
                "Incoming newer",
                2,
                "2026-07-31T11:00:00Z",
            ),
        ]);
        let now = 1_785_000_000_000_000_000;

        assert_eq!(
            merge_data_snapshots_at(&current, &current, None, now),
            current
        );
        let merged = merge_data_snapshots_at(&current, &incoming, None, now);
        let tasks = merged["tasks"].as_array().expect("merged tasks");
        assert_eq!(tasks[..unchanged.len()], unchanged[..]);
        assert_eq!(tasks[unchanged.len()]["title"], "Stored newer");
        assert_eq!(tasks[unchanged.len() + 1]["title"], "Incoming newer");
    }

    #[test]
    fn equal_revision_compares_timestamp_instants_and_invalid_fallbacks() {
        let entity = |title: &str, updated_at: &str| {
            serde_json::json!({
                "id": "task-1", "title": title, "status": "next",
                "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": updated_at
            })
        };
        let lexical_later_but_earlier_instant =
            entity("Earlier instant", "2026-07-31T10:30:00+02:00");
        let lexical_earlier_but_later_instant = entity("Later instant", "2026-07-31T09:00:00Z");

        assert!(incoming_entity_wins(
            &lexical_later_but_earlier_instant,
            &lexical_earlier_but_later_instant
        ));
        assert!(!incoming_entity_wins(
            &lexical_earlier_but_later_instant,
            &lexical_later_but_earlier_instant
        ));

        let invalid = entity("Invalid timestamp", "not-a-date");
        assert!(incoming_entity_wins(
            &invalid,
            &lexical_earlier_but_later_instant
        ));
        assert!(!incoming_entity_wins(
            &lexical_earlier_but_later_instant,
            &invalid
        ));
    }

    #[test]
    fn equal_revision_treats_iso_date_updated_at_as_utc_midnight() {
        let current = serde_json::json!({
            "id": "task-1", "title": "Current", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-30T10:00:00Z", "updatedAt": "2026-07-31"
        });
        let incoming = serde_json::json!({
            "id": "task-1", "title": "Incoming", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-30T10:00:00Z", "updatedAt": "2026-07-30T23:00:00Z"
        });

        assert!(!incoming_entity_wins(&current, &incoming));
        assert!(incoming_entity_wins(&incoming, &current));
    }

    #[test]
    fn missing_rev_by_uses_deterministic_content_tie_break() {
        let legacy = serde_json::json!({
            "id": "task-1", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [], "rev": 3,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        let revisioned = serde_json::json!({
            "id": "task-1", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-z",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        assert!(entity_tie_break_json(&legacy, false) > entity_tie_break_json(&revisioned, false));
        assert!(!incoming_entity_wins(&legacy, &revisioned));
        assert!(incoming_entity_wins(&revisioned, &legacy));
    }

    #[test]
    fn equal_metadata_snapshot_tie_break_is_arrival_order_independent() {
        let snapshot = |title: &str| {
            serde_json::json!({
                "tasks": [{
                    "id": "task-1",
                    "title": title,
                    "status": "next",
                    "tags": [],
                    "contexts": [],
                    "rev": 3,
                    "revBy": "same-writer",
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T12:00:00Z"
                }],
                "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            })
        };
        let mut left = Connection::open_in_memory().expect("left db");
        let mut right = Connection::open_in_memory().expect("right db");
        left.execute_batch(SQLITE_SCHEMA).expect("left schema");
        right.execute_batch(SQLITE_SCHEMA).expect("right schema");

        migrate_json_to_sqlite(&mut left, &snapshot("Alpha")).expect("left first");
        migrate_json_to_sqlite(&mut left, &snapshot("Zulu")).expect("left second");
        migrate_json_to_sqlite(&mut right, &snapshot("Zulu")).expect("right first");
        migrate_json_to_sqlite(&mut right, &snapshot("Alpha")).expect("right second");

        assert_eq!(
            read_sqlite_data(&left).expect("left data")["tasks"],
            read_sqlite_data(&right).expect("right data")["tasks"]
        );
    }

    #[test]
    fn revisionless_rows_inside_clock_skew_use_deterministic_content() {
        let alpha = serde_json::json!({
            "id": "task-1", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:01:00Z"
        });
        let zulu = serde_json::json!({
            "id": "task-1", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });

        assert!(incoming_entity_wins(&alpha, &zulu));
        assert!(!incoming_entity_wins(&zulu, &alpha));
    }

    #[test]
    fn exact_deterministic_signature_tie_chooses_incoming() {
        let current = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z",
            "statusBeforeProjectArchive": "inbox"
        });
        let incoming = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z",
            "statusBeforeProjectArchive": "waiting"
        });

        assert_eq!(
            entity_tie_break_order(&current, &incoming),
            std::cmp::Ordering::Equal
        );
        assert!(incoming_entity_wins(&current, &incoming));
    }

    #[test]
    fn oversized_revisions_are_clamped_to_the_core_maximum() {
        let oversized = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [], "rev": 9_000_000_000_i64, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        let capped = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [], "rev": 2_147_483_647_i64, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });

        assert_eq!(entity_revision(&oversized), 2_147_483_647);
        assert_eq!(entity_revision(&serde_json::json!({ "rev": -1 })), 0);
        assert_eq!(
            entity_tie_break_order(&oversized, &capped),
            std::cmp::Ordering::Equal
        );
        assert!(incoming_entity_wins(&oversized, &capped));

        let capped_newer = serde_json::json!({
            "id": "task-1", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [], "rev": 2_147_483_647_i64, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T13:00:00Z"
        });
        assert!(incoming_entity_wins(&oversized, &capped_newer));
    }

    #[test]
    fn revision_metadata_is_normalized_for_signatures_and_storage() {
        let invalid = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [], "rev": -1, "revBy": "   ",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        let absent = serde_json::json!({
            "id": "task-1", "title": "Same", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        assert_eq!(
            entity_tie_break_order(&invalid, &absent),
            std::cmp::Ordering::Equal
        );

        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let data = serde_json::json!({
            "tasks": [
                invalid,
                {
                    "id": "task-2", "title": "Capped", "status": "next",
                    "tags": [], "contexts": [], "rev": 9_000_000_000_i64,
                    "revBy": " writer-a ",
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T12:00:00Z"
                }
            ],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        let persisted = replace_data_in_transaction(&conn, data).expect("normalized write");
        let tasks = persisted["tasks"].as_array().expect("tasks");
        let first = tasks
            .iter()
            .find(|task| task["id"] == "task-1")
            .expect("first");
        let second = tasks
            .iter()
            .find(|task| task["id"] == "task-2")
            .expect("second");
        assert!(!first.as_object().expect("task").contains_key("rev"));
        assert!(!first.as_object().expect("task").contains_key("revBy"));
        assert_eq!(second["rev"], 2_147_483_647_i64);
        assert_eq!(second["revBy"], "writer-a");
    }

    #[test]
    fn future_clock_poison_is_clamped_before_conflict_ordering() {
        let merge_now = OffsetDateTime::parse(
            "2026-07-31T12:00:00Z",
            &time::format_description::well_known::Rfc3339,
        )
        .expect("merge now")
        .unix_timestamp_nanos();
        let future_live = serde_json::json!({
            "id": "task-1", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2099-01-01T00:00:00Z"
        });
        let current_live = serde_json::json!({
            "id": "task-1", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        assert!(incoming_entity_wins_at(
            &future_live,
            &current_live,
            merge_now
        ));

        let future_tombstone = serde_json::json!({
            "id": "task-1", "title": "Deleted", "status": "next",
            "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
            "createdAt": "2026-07-31T10:00:00Z",
            "updatedAt": "2099-01-01T00:00:00Z",
            "deletedAt": "2099-01-01T00:00:00Z"
        });
        assert!(incoming_entity_wins_at(
            &future_tombstone,
            &current_live,
            merge_now
        ));

        let legacy_current = serde_json::json!({
            "id": "legacy", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T11:59:00Z"
        });
        let legacy_one_clamped = serde_json::json!({
            "id": "legacy", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2099-01-01T00:00:00Z"
        });
        assert!(incoming_entity_wins_at(
            &legacy_current,
            &legacy_one_clamped,
            merge_now
        ));

        let legacy_both_clamped = serde_json::json!({
            "id": "legacy", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [],
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2100-01-01T00:00:00Z"
        });
        assert!(incoming_entity_wins_at(
            &legacy_one_clamped,
            &legacy_both_clamped,
            merge_now
        ));
    }

    #[test]
    fn settings_absence_preserves_but_present_empty_object_resets() {
        let current = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "dark", "deviceId": "device-a" }
        });
        let absent = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": []
        });
        let reset = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": {}
        });

        assert_eq!(
            merge_data_snapshots(&current, &absent, None)["settings"],
            current["settings"]
        );
        assert_eq!(
            merge_data_snapshots(&current, &reset, None)["settings"],
            serde_json::json!({})
        );

        let matching_baseline = serde_json::json!({
            "settings": current["settings"].clone()
        });
        assert_eq!(
            merge_data_snapshots(&current, &reset, Some(&matching_baseline))["settings"],
            serde_json::json!({}),
            "a matching settings baseline authorizes the reset"
        );
        assert_eq!(
            merge_data_snapshots(&current, &reset, Some(&serde_json::json!({})))["settings"],
            current["settings"],
            "an entity-only baseline cannot authorize a settings write"
        );
        let stale_baseline = serde_json::json!({
            "settings": { "theme": "light", "deviceId": "device-a" }
        });
        assert_eq!(
            merge_data_snapshots(&current, &reset, Some(&stale_baseline))["settings"],
            current["settings"],
            "a concurrent canonical settings change wins the CAS"
        );
    }

    #[test]
    fn changed_entity_baseline_allows_safe_pruning_and_preserves_concurrent_rows() {
        let current = serde_json::json!({
            "tasks": [
                {
                    "id": "task-prune-attachment", "title": "Prune", "status": "next",
                    "tags": [], "contexts": [], "attachments": [
                        { "id": "attachment-old", "deletedAt": "2026-06-01T00:00:00Z" }
                    ],
                    "rev": 4, "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-06-01T00:00:00Z"
                },
                {
                    "id": "task-expired-tombstone", "title": "Expired", "status": "next",
                    "tags": [], "contexts": [], "rev": 2,
                    "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-06-01T00:00:00Z",
                    "deletedAt": "2026-06-01T00:00:00Z"
                },
                {
                    "id": "task-concurrent", "title": "Concurrent edit", "status": "next",
                    "tags": [], "contexts": [], "rev": 3,
                    "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-07-31T12:00:00Z"
                },
                {
                    "id": "task-unseen", "title": "Created later", "status": "inbox",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-07-31T12:01:00Z",
                    "updatedAt": "2026-07-31T12:01:00Z"
                }
            ],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        let target = serde_json::json!({
            "tasks": [
                {
                    "id": "task-prune-attachment", "title": "Prune", "status": "next",
                    "tags": [], "contexts": [], "attachments": [], "rev": 4,
                    "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-06-01T00:00:00Z"
                },
                {
                    "id": "task-concurrent", "title": "Stale edit", "status": "next",
                    "tags": [], "contexts": [], "rev": 2,
                    "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-07-31T11:00:00Z"
                },
                {
                    "id": "task-new", "title": "New target", "status": "inbox",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-07-31T13:00:00Z",
                    "updatedAt": "2026-07-31T13:00:00Z"
                }
            ],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        let baseline_entities = serde_json::json!({
            "tasks": [
                current["tasks"][0].clone(),
                current["tasks"][1].clone(),
                {
                    "id": "task-concurrent", "title": "Originally observed", "status": "next",
                    "tags": [], "contexts": [], "rev": 2,
                    "createdAt": "2026-05-01T00:00:00Z",
                    "updatedAt": "2026-07-31T11:00:00Z"
                }
            ]
        });

        let merged = merge_data_snapshots(&current, &target, Some(&baseline_entities));
        let tasks = merged["tasks"].as_array().expect("tasks");
        let task = |id: &str| tasks.iter().find(|task| task["id"] == id);
        assert_eq!(
            task("task-prune-attachment").expect("pruned task")["attachments"],
            serde_json::json!([]),
            "a nested tombstone can be pruned without an entity revision bump"
        );
        assert!(task("task-expired-tombstone").is_none());
        assert_eq!(
            task("task-concurrent").expect("concurrent task")["title"],
            "Concurrent edit"
        );
        assert!(task("task-unseen").is_some());
        assert!(task("task-new").is_some());
    }

    #[test]
    fn observed_ids_prevent_resurrection_after_exact_restore_but_allow_new_rows() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let observed_task = serde_json::json!({
            "id": "task-observed", "title": "Observed", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        });
        let observed = serde_json::json!({
            "tasks": [observed_task.clone()],
            "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "light" }
        });
        migrate_json_to_sqlite(&mut conn, &observed).expect("seed observed data");
        let baseline = serde_json::json!({
            "observedEntityIds": {
                "tasks": ["task-observed"],
                "projects": [], "areas": [], "sections": [], "people": []
            },
            "settings": observed["settings"].clone()
        });

        let restored = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "light" }
        });
        replace_json_in_sqlite(&mut conn, &restored).expect("external exact restore");
        let target = serde_json::json!({
            "tasks": [
                observed_task,
                {
                    "id": "task-new", "title": "Created locally", "status": "inbox",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-07-31T11:00:00Z", "updatedAt": "2026-07-31T11:00:00Z"
                }
            ],
            "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "dark" }
        });

        let canonical =
            merge_json_to_sqlite(&mut conn, &target, Some(&baseline)).expect("guarded save");

        let tasks = canonical["tasks"].as_array().expect("tasks");
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0]["id"], "task-new");
        assert_eq!(canonical["settings"]["theme"], "dark");
    }

    #[test]
    fn matching_baseline_never_authorizes_an_entity_revision_rollback() {
        let current = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Canonical", "status": "next",
                "tags": [], "contexts": [], "rev": 5,
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T12:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        let target = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Rolled back", "status": "next",
                "tags": [], "contexts": [], "rev": 4,
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T13:00:00Z",
                "deletedAt": "2026-07-31T13:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        let baseline = serde_json::json!({ "tasks": [current["tasks"][0].clone()] });

        let merged = merge_data_snapshots(&current, &target, Some(&baseline));

        assert_eq!(merged["tasks"][0]["title"], "Canonical");
        assert_eq!(merged["tasks"][0]["rev"], 5);
    }

    #[test]
    fn omission_removes_only_unchanged_unreferenced_tombstones() {
        let gone = "2026-06-01T00:00:00Z";
        let current = serde_json::json!({
            "tasks": [
                {"id": "task-live", "title": "Live", "status": "next", "rev": 2,
                 "projectId": "project-held", "sectionId": "section-held"},
                {"id": "task-gone", "title": "Gone", "status": "next", "rev": 3, "deletedAt": gone},
                {"id": "task-changed", "title": "Changed", "status": "next", "rev": 4, "deletedAt": gone},
                {"id": "task-deleted-child", "title": "Deleted child", "status": "next", "rev": 2,
                 "deletedAt": gone, "areaId": "area-held-by-deleted"}
            ],
            "projects": [
                {"id": "project-live", "title": "Live", "rev": 1, "areaId": "area-held"},
                {"id": "project-held", "title": "Held", "rev": 2, "deletedAt": gone},
                {"id": "project-gone", "title": "Gone", "rev": 2, "deletedAt": gone}
            ],
            "sections": [
                {"id": "section-live", "projectId": "project-live", "title": "Live", "rev": 1},
                {"id": "section-held", "projectId": "project-live", "title": "Held", "rev": 2, "deletedAt": gone},
                {"id": "section-gone", "projectId": "project-live", "title": "Gone", "rev": 2, "deletedAt": gone}
            ],
            "areas": [
                {"id": "area-live", "name": "Live", "rev": 1},
                {"id": "area-held", "name": "Held", "rev": 2, "deletedAt": gone},
                {"id": "area-held-by-deleted", "name": "Held by a tombstone", "rev": 2, "deletedAt": gone},
                {"id": "area-gone", "name": "Gone", "rev": 2, "deletedAt": gone}
            ],
            "people": [
                {"id": "person-live", "name": "Live", "rev": 1},
                {"id": "person-gone", "name": "Gone", "rev": 2, "deletedAt": gone}
            ],
            "settings": {}
        });

        let mut baseline = serde_json::json!({});
        for key in ENTITY_TABLES {
            baseline[key] = current[key].clone();
        }
        baseline["tasks"][2]["rev"] = serde_json::json!(3);

        let target = serde_json::json!({
            "tasks": [current["tasks"][3].clone()],
            "projects": [], "sections": [], "areas": [], "people": [],
            "settings": {}
        });

        let merged = merge_data_snapshots(&current, &target, Some(&baseline));
        let ids = |key: &str| -> Vec<String> {
            merged[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|entity| entity["id"].as_str().unwrap().to_string())
                .collect()
        };
        assert_eq!(
            ids("tasks"),
            ["task-live", "task-changed", "task-deleted-child"]
        );
        assert_eq!(ids("projects"), ["project-live", "project-held"]);
        assert_eq!(ids("sections"), ["section-live", "section-held"]);
        assert_eq!(
            ids("areas"),
            ["area-live", "area-held", "area-held-by-deleted"]
        );
        assert_eq!(ids("people"), ["person-live"]);
        assert_eq!(
            merged["tasks"][0], current["tasks"][0],
            "a kept live row is unchanged"
        );
    }

    #[test]
    fn omission_removes_a_tombstone_chain_in_one_save() {
        let gone = "2026-06-01T00:00:00Z";
        let current = serde_json::json!({
            "tasks": [{"id": "task-gone", "title": "Gone", "rev": 2, "deletedAt": gone,
                       "projectId": "project-gone", "sectionId": "section-gone", "areaId": "area-gone"}],
            "projects": [{"id": "project-gone", "title": "Gone", "rev": 2, "deletedAt": gone,
                          "areaId": "area-gone"}],
            "sections": [{"id": "section-gone", "projectId": "project-gone", "title": "Gone",
                          "rev": 2, "deletedAt": gone}],
            "areas": [{"id": "area-gone", "name": "Gone", "rev": 2, "deletedAt": gone}],
            "people": [],
            "settings": {}
        });
        let mut baseline = serde_json::json!({});
        for key in ENTITY_TABLES {
            baseline[key] = current[key].clone();
        }
        let target = serde_json::json!({
            "tasks": [], "projects": [], "sections": [], "areas": [], "people": [],
            "settings": {}
        });

        let merged = merge_data_snapshots(&current, &target, Some(&baseline));

        for key in ENTITY_TABLES {
            assert_eq!(
                merged[key],
                serde_json::json!([]),
                "{key} tombstone must go with its child"
            );
        }
    }

    #[test]
    fn settings_write_keeps_omitted_live_saved_filters() {
        let live = serde_json::json!({"id": "filter-live", "name": "Live",
            "criteria": {"futureField": [3, 1]}, "unknownField": "kept"});
        let current = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": {
                "theme": "dark",
                "savedFilters": [
                    {"id": "filter-edited", "name": "Before"},
                    live.clone(),
                    {"id": "filter-deleted", "name": "Gone", "deletedAt": "2026-06-01T00:00:00Z"}
                ]
            }
        });
        let baseline = serde_json::json!({ "settings": current["settings"].clone() });
        let edited = serde_json::json!({"id": "filter-edited", "name": "After"});
        let target = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "light", "savedFilters": [edited.clone()] }
        });

        let merged = merge_data_snapshots(&current, &target, Some(&baseline));
        assert_eq!(merged["settings"]["theme"], "light");
        assert_eq!(
            merged["settings"]["savedFilters"],
            serde_json::json!([edited, live])
        );

        let without_list = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "light" }
        });
        let merged = merge_data_snapshots(&current, &without_list, Some(&baseline));
        assert_eq!(
            merged["settings"]["savedFilters"],
            serde_json::json!([current["settings"]["savedFilters"][0].clone(), live])
        );
    }

    #[test]
    fn stale_snapshot_save_keeps_live_rows_in_sqlite() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let observed = serde_json::json!({
            "tasks": [{"id": "task-1", "title": "Live task", "status": "next", "rev": 1,
                       "projectId": "project-1", "sectionId": "section-1", "areaId": "area-1"}],
            "projects": [{"id": "project-1", "title": "Live project", "rev": 1, "areaId": "area-1"}],
            "sections": [{"id": "section-1", "projectId": "project-1", "title": "Live section", "rev": 1}],
            "areas": [{"id": "area-1", "name": "Live area", "rev": 1}],
            "people": [{"id": "person-1", "name": "Live person", "rev": 1}],
            "settings": {}
        });
        let canonical = merge_json_to_sqlite(&mut conn, &observed, None).expect("seed");
        let mut baseline = serde_json::json!({ "settings": canonical["settings"].clone() });
        for key in ENTITY_TABLES {
            baseline[key] = canonical[key].clone();
        }
        let stale = serde_json::json!({
            "tasks": [{"id": "task-2", "title": "Quick capture", "status": "inbox", "rev": 1}],
            "projects": [], "sections": [], "areas": [], "people": [],
            "settings": canonical["settings"].clone()
        });

        let saved = merge_json_to_sqlite(&mut conn, &stale, Some(&baseline)).expect("stale save");

        assert_eq!(saved, read_sqlite_data(&conn).unwrap());
        for key in ENTITY_TABLES {
            assert!(
                saved[key].as_array().unwrap().contains(&canonical[key][0]),
                "live {key} row must survive a snapshot that omits it"
            );
        }
        assert_eq!(saved["tasks"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn entity_foreign_key_children_match_the_sqlite_schema() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let mut schema: Vec<(String, String, String)> = Vec::new();
        for child in ENTITY_TABLES {
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT \"table\", \"from\" FROM pragma_foreign_key_list('{child}')"
                ))
                .unwrap();
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .unwrap();
            for row in rows {
                let (parent, column) = row.unwrap();
                schema.push((parent, child.to_string(), column));
            }
        }
        let mut listed: Vec<(String, String, String)> = ENTITY_FOREIGN_KEY_CHILDREN
            .iter()
            .flat_map(|(parent, children)| {
                children.iter().map(move |(child, column)| {
                    (parent.to_string(), child.to_string(), column.to_string())
                })
            })
            .collect();
        schema.sort();
        listed.sort();
        assert_eq!(listed, schema);

        let core =
            include_str!("../../../../packages/core/src/sync-tombstones.ts").replace("\r\n", "\n");
        let entries = ENTITY_FOREIGN_KEY_CHILDREN
            .iter()
            .map(|(parent, children)| {
                let pairs = children
                    .iter()
                    .map(|(child, column)| format!("['{child}', '{column}']"))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("    {parent}: [{pairs}],\n")
            })
            .collect::<String>();
        let expected = format!("export const ENTITY_FOREIGN_KEY_CHILDREN = {{\n{entries}}}");
        assert!(
            core.contains(&expected),
            "core list differs from:\n{expected}"
        );
    }

    #[test]
    fn snapshot_materializes_and_semantically_deduplicates_canonical_sqlite() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let initial = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Canonical SQLite", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T10:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "dark" }
        });
        migrate_json_to_sqlite(&mut conn, &initial).expect("seed canonical SQLite");
        let temp = tempfile::tempdir().expect("tempdir");
        let snapshot_dir = temp.path().join("snapshots");
        fs::write(
            temp.path().join("data.json"),
            br#"{"tasks":[{"id":"stale-json","title":"Stale JSON"}]}"#,
        )
        .expect("write stale recovery copy");
        let first_time = OffsetDateTime::from_unix_timestamp(1_700_000_000).expect("timestamp");

        let first_name = create_data_snapshot_from_connection(&conn, &snapshot_dir, first_time)
            .expect("create canonical snapshot");
        let first_path = snapshot_dir.join(&first_name);
        let first_snapshot = read_json_with_retries(&first_path, 1).expect("read snapshot");
        assert_eq!(first_snapshot["tasks"][0]["title"], "Canonical SQLite");
        assert!(first_snapshot["tasks"]
            .as_array()
            .expect("tasks")
            .iter()
            .all(|task| task["id"] != "stale-json"));

        fs::write(
            &first_path,
            serde_json::to_vec(&first_snapshot).expect("serialize compact snapshot"),
        )
        .expect("rewrite snapshot with different formatting");
        let deduped_name = create_data_snapshot_from_connection(
            &conn,
            &snapshot_dir,
            first_time + time::Duration::seconds(1),
        )
        .expect("deduplicate snapshot");
        assert_eq!(deduped_name, first_name);
        assert_eq!(list_snapshot_entries(&snapshot_dir).len(), 1);

        let changed = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "New canonical", "status": "next",
                "tags": [], "contexts": [], "rev": 2,
                "createdAt": "2026-07-31T10:00:00Z",
                "updatedAt": "2026-07-31T11:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "dark" }
        });
        migrate_json_to_sqlite(&mut conn, &changed).expect("update canonical SQLite");
        let second_name = create_data_snapshot_from_connection(&conn, &snapshot_dir, first_time)
            .expect("create changed snapshot at the same instant");
        assert_ne!(second_name, first_name);
        assert_eq!(list_snapshot_entries(&snapshot_dir).len(), 2);
        assert_eq!(
            read_json_with_retries(&snapshot_dir.join(second_name), 1)
                .expect("read collision-safe snapshot")["tasks"][0]["title"],
            "New canonical"
        );
    }

    #[test]
    fn snapshot_temp_files_are_never_listed_as_recovery_points() {
        let temp = tempfile::tempdir().expect("tempdir");
        let snapshot_dir = temp.path().join("snapshots");
        fs::create_dir(&snapshot_dir).expect("snapshot dir");
        let partial = snapshot_dir.join(".mindwtr-snapshot-partial.tmp");
        fs::write(&partial, b"{\"tasks\":[").expect("partial temp");

        assert!(list_snapshot_entries(&snapshot_dir).is_empty());

        let canonical = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": { "theme": "dark" }
        });
        let now = OffsetDateTime::from_unix_timestamp(1_700_000_000).expect("timestamp");
        let file_name =
            write_new_data_snapshot(&snapshot_dir, &canonical, now).expect("atomic snapshot");
        let entries = list_snapshot_entries(&snapshot_dir);

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].0, file_name);
        assert_eq!(
            read_json_with_retries(&snapshot_dir.join(file_name), 1).expect("complete snapshot"),
            canonical
        );
    }

    #[test]
    fn only_a_damaged_file_counts_as_a_damaged_database() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("mindwtr.db");
        let load_error = |path: &Path| {
            open_sqlite_path(path)
                .and_then(|conn| read_sqlite_snapshot(&conn))
                .expect_err("load must fail")
        };
        let page_size = {
            let conn = open_sqlite_path(&db_path).expect("create database");
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .expect("checkpoint");
            conn.query_row("PRAGMA page_size", [], |row| row.get::<_, u32>(0))
                .expect("page size") as usize
        };
        let healthy = fs::read(&db_path).expect("read database");
        let damage_from = |start: usize| {
            for suffix in ["-wal", "-shm"] {
                let _ = fs::remove_file(temp.path().join(format!("mindwtr.db{suffix}")));
            }
            let mut bytes = healthy.clone();
            bytes[start..].fill(0xde);
            fs::write(&db_path, bytes).expect("damage database");
        };

        damage_from(0);
        let not_a_database = load_error(&db_path);
        assert!(
            is_damaged_database_error(&not_a_database),
            "{not_a_database}"
        );
        damage_from(page_size);
        let corrupt = load_error(&db_path);
        assert!(is_damaged_database_error(&corrupt), "{corrupt}");

        let directory = temp.path().join("directory.db");
        fs::create_dir(&directory).expect("directory");
        let cannot_open = load_error(&directory);
        assert!(!is_damaged_database_error(&cannot_open), "{cannot_open}");
        for code in [
            rusqlite::ffi::SQLITE_BUSY,
            rusqlite::ffi::SQLITE_LOCKED,
            rusqlite::ffi::SQLITE_PERM,
            rusqlite::ffi::SQLITE_READONLY,
            rusqlite::ffi::SQLITE_IOERR,
            rusqlite::ffi::SQLITE_FULL,
            rusqlite::ffi::SQLITE_CANTOPEN,
        ] {
            let message =
                rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None).to_string();
            assert!(!is_damaged_database_error(&message), "{message}");
        }
    }

    #[test]
    fn a_load_error_marks_the_database_as_damaged_only_when_the_file_is_damaged() {
        for (error, damaged) in [
            ("database is locked", false),
            ("file is not a database", true),
        ] {
            DATABASE_DAMAGED_AT_LAST_LOAD.store(false, Ordering::SeqCst);
            assert_eq!(record_load_error(error.to_string()), error);
            assert_eq!(is_database_damaged(), damaged, "{error}");
        }
        DATABASE_DAMAGED_AT_LAST_LOAD.store(false, Ordering::SeqCst);
    }

    #[test]
    fn a_snapshot_is_restored_only_after_the_damaged_database_is_moved_away() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("mindwtr.db");
        let snapshot_dir = temp.path().join("snapshots");
        let library = serde_json::json!({
            "tasks": [{
                "id": "old",
                "title": "Old",
                "status": "inbox",
                "createdAt": "2026-08-09T12:00:00.000Z",
                "updatedAt": "2026-08-09T12:00:00.000Z",
            }],
            "projects": [],
            "settings": {},
        });
        let snapshot_name = {
            let mut conn = open_sqlite_path(&db_path).expect("create database");
            merge_json_to_sqlite(&mut conn, &library, None).expect("save library");
            create_data_snapshot_from_connection(&conn, &snapshot_dir, OffsetDateTime::now_utc())
                .expect("snapshot")
        };
        let restore = || {
            let mut conn = open_sqlite_path(&db_path)?;
            let current = read_sqlite_snapshot(&conn)?;
            let snapshot = read_json_with_retries(&snapshot_dir.join(&snapshot_name), 1)?;
            replace_json_in_sqlite_if_unchanged(&mut conn, &snapshot, Some(&current))
        };
        for suffix in ["-wal", "-shm"] {
            let _ = fs::remove_file(temp.path().join(format!("mindwtr.db{suffix}")));
        }
        fs::write(&db_path, vec![0xde; 8192]).expect("damage database");

        let refused = restore().expect_err("restore into a damaged database");
        assert!(is_damaged_database_error(&refused), "{refused}");

        fs::rename(&db_path, temp.path().join("kept.db")).expect("move database away");
        let restored = restore().expect("restore into a new database");
        assert_eq!(restored["tasks"][0]["id"], "old");
    }

    fn set_snapshot_time(path: &Path, modified: SystemTime) {
        File::options()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(modified))
            .expect("set snapshot time");
    }

    fn write_snapshot_from(snapshot_dir: &Path, modified: SystemTime) -> String {
        let name = format_snapshot_file_name(OffsetDateTime::from(modified), 0);
        let path = snapshot_dir.join(&name);
        fs::write(&path, b"{}").expect("write snapshot");
        set_snapshot_time(&path, modified);
        name
    }

    fn snapshot_names(snapshot_dir: &Path) -> Vec<String> {
        list_snapshot_entries(snapshot_dir)
            .into_iter()
            .map(|(name, _, _)| name)
            .collect()
    }

    const SNAPSHOT_TEST_DAY: Duration = Duration::from_secs(24 * 60 * 60);

    #[test]
    fn the_age_limit_keeps_the_two_newest_snapshots() {
        let temp = tempfile::tempdir().expect("tempdir");
        let now = SystemTime::now();
        let names: Vec<String> = [8, 20, 30]
            .into_iter()
            .map(|days| write_snapshot_from(temp.path(), now - SNAPSHOT_TEST_DAY * days))
            .collect();

        prune_data_snapshots(temp.path(), None);
        assert_eq!(snapshot_names(temp.path()), names[..2]);

        let fresh = write_snapshot_from(temp.path(), now - SNAPSHOT_TEST_DAY);
        prune_data_snapshots(temp.path(), None);
        assert_eq!(snapshot_names(temp.path()), [fresh, names[0].clone()]);
    }

    #[test]
    fn the_returned_snapshot_still_exists_after_pruning() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let temp = tempfile::tempdir().expect("tempdir");
        let dir = temp.path();
        let now = SystemTime::now();
        let create = || {
            create_data_snapshot_from_connection(&conn, dir, OffsetDateTime::now_utc())
                .expect("create snapshot")
        };

        let first = create();
        set_snapshot_time(&dir.join(&first), now - SNAPSHOT_TEST_DAY * 30);
        assert_eq!(create(), first);
        assert_eq!(snapshot_names(dir), [first.as_str()]);

        for days in 1..=5 {
            write_snapshot_from(dir, now + SNAPSHOT_TEST_DAY * days);
        }
        let after_clock_jump = create();
        assert_ne!(after_clock_jump, first);
        assert!(dir.join(&after_clock_jump).is_file());
        assert_eq!(snapshot_names(dir).len(), SNAPSHOT_RETENTION_MAX_COUNT);
    }

    #[test]
    fn concurrent_data_json_publications_never_share_a_temp_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = std::sync::Arc::new(temp.path().join("data.json"));
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let mut writers = Vec::new();
        for writer in 0..8 {
            let data_path = std::sync::Arc::clone(&data_path);
            let barrier = std::sync::Arc::clone(&barrier);
            writers.push(std::thread::spawn(move || {
                barrier.wait();
                for sequence in 0..10 {
                    write_data_json_file(
                        &data_path,
                        &serde_json::json!({
                            "writer": writer,
                            "sequence": sequence,
                            "payload": "x".repeat(4_096)
                        }),
                    )?;
                }
                Ok::<(), String>(())
            }));
        }
        for writer in writers {
            writer.join().expect("writer thread").expect("publication");
        }

        let final_value = read_json_with_retries(&data_path, 1).expect("valid final recovery copy");
        assert!(final_value.get("writer").and_then(Value::as_i64).is_some());
        assert!(final_value
            .get("sequence")
            .and_then(Value::as_i64)
            .is_some());
        assert!(!data_json_backup_path(&data_path).exists());
        assert!(fs::read_dir(temp.path())
            .expect("data directory")
            .flatten()
            .all(|entry| !entry
                .file_name()
                .to_string_lossy()
                .starts_with(".mindwtr-data-")));
    }

    #[test]
    fn failed_backup_replacement_restores_the_original_data_file() {
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        let backup_path = data_json_backup_path(&data_path);
        let replacement_path = temp.path().join("replacement.tmp");
        fs::write(&data_path, b"original").expect("original data");
        fs::write(&replacement_path, b"replacement").expect("replacement data");
        let mut rename_call = 0;

        let error = replace_data_json_with_backup(
            &replacement_path,
            &data_path,
            &backup_path,
            |from, to| {
                rename_call += 1;
                if rename_call == 2 {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "injected replacement failure",
                    ));
                }
                fs::rename(from, to)
            },
            |path| fs::remove_file(path),
        )
        .expect_err("replacement must fail");

        assert!(error.contains("injected replacement failure"));
        assert_eq!(
            fs::read(&data_path).expect("restored original"),
            b"original"
        );
        assert!(!backup_path.exists());
        assert_eq!(
            fs::read(&replacement_path).expect("unpublished replacement"),
            b"replacement"
        );
    }

    #[test]
    fn failed_backup_replacement_and_restore_leave_a_recoverable_backup() {
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        let backup_path = data_json_backup_path(&data_path);
        let replacement_path = temp.path().join("replacement.tmp");
        fs::write(&data_path, b"original").expect("original data");
        fs::write(&replacement_path, b"replacement").expect("replacement data");
        let mut rename_call = 0;

        let error = replace_data_json_with_backup(
            &replacement_path,
            &data_path,
            &backup_path,
            |from, to| {
                rename_call += 1;
                match rename_call {
                    2 => Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "injected replacement failure",
                    )),
                    3 => Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "injected restore failure",
                    )),
                    _ => fs::rename(from, to),
                }
            },
            |path| fs::remove_file(path),
        )
        .expect_err("replacement and immediate restore must fail");

        assert!(error.contains("injected replacement failure"));
        assert!(error.contains("injected restore failure"));
        assert!(
            error.contains(&backup_path.display().to_string()),
            "the diagnostic must identify the recovery copy"
        );
        assert!(
            !data_path.exists(),
            "the failed restore leaves no partial final file"
        );
        assert_eq!(
            fs::read(&backup_path).expect("recoverable original"),
            b"original"
        );
        assert_eq!(
            fs::read(&replacement_path).expect("unpublished replacement"),
            b"replacement"
        );

        cleanup_stale_data_json_backup_for_platform(&data_path, true)
            .expect("the next startup restores the recovery copy");
        assert_eq!(
            fs::read(&data_path).expect("restored original"),
            b"original"
        );
        assert!(!backup_path.exists());
    }

    #[test]
    fn stale_backup_cleanup_restores_or_discards_transactionally() {
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        let backup_path = data_json_backup_path(&data_path);
        fs::write(&backup_path, b"recoverable").expect("backup");

        cleanup_stale_data_json_backup_for_platform(&data_path, true)
            .expect("restore missing data");
        assert_eq!(fs::read(&data_path).expect("restored data"), b"recoverable");
        assert!(!backup_path.exists());

        fs::write(&backup_path, b"stale").expect("stale backup");
        cleanup_stale_data_json_backup_for_platform(&data_path, true)
            .expect("discard stale backup");
        assert_eq!(
            fs::read(&data_path).expect("canonical data"),
            b"recoverable"
        );
        assert!(!backup_path.exists());
    }

    #[cfg(windows)]
    #[test]
    fn windows_data_json_replacement_uses_backup_and_cleans_it() {
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        fs::write(&data_path, b"{\"version\":1}").expect("original");

        write_data_json_file(&data_path, &serde_json::json!({ "version": 2 }))
            .expect("Windows replacement");

        assert_eq!(
            read_json_with_retries(&data_path, 1).expect("new data")["version"],
            2
        );
        assert!(!data_json_backup_path(&data_path).exists());
    }

    #[test]
    fn exact_replace_removes_rows_even_when_target_is_empty() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let current = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Existing", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        migrate_json_to_sqlite(&mut conn, &current).expect("seed current data");
        let empty = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": {}
        });

        let canonical = replace_json_in_sqlite(&mut conn, &empty).expect("exact replacement");

        assert_eq!(canonical["tasks"], serde_json::json!([]));
        assert_eq!(
            read_sqlite_data(&conn).expect("persisted")["tasks"],
            serde_json::json!([])
        );
    }

    #[test]
    fn observed_last_tombstone_can_be_physically_pruned() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let current = serde_json::json!({
            "tasks": [{
                "id": "task-old", "title": "Expired", "status": "next",
                "tags": [], "contexts": [], "rev": 2,
                "createdAt": "2026-05-01T00:00:00Z",
                "updatedAt": "2026-06-01T00:00:00Z",
                "deletedAt": "2026-06-01T00:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        migrate_json_to_sqlite(&mut conn, &current).expect("seed tombstone");
        let canonical = read_sqlite_data(&conn).expect("canonical baseline");
        let baseline = serde_json::json!({ "tasks": [canonical["tasks"][0].clone()] });
        let empty = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "sections": [], "people": [],
            "settings": {}
        });

        refuse_empty_snapshot_overwrite(&conn, &empty, Some(&baseline))
            .expect("CAS baseline permits intentional pruning");
        let persisted =
            merge_json_to_sqlite(&mut conn, &empty, Some(&baseline)).expect("prune last tombstone");

        assert_eq!(persisted["tasks"], serde_json::json!([]));
    }

    #[test]
    fn delete_live_resolution_matches_adr_0007_and_counts_purged_rows_as_deleted() {
        let live = |updated_at: &str, rev: Option<i64>| {
            let mut value = serde_json::json!({
                "id": "task-1", "updatedAt": updated_at
            });
            if let Some(rev) = rev {
                value["rev"] = Value::Number(rev.into());
            }
            value
        };
        let tombstone = |updated_at: &str, deleted_at: &str, rev: Option<i64>| {
            let mut value = live(updated_at, rev);
            value["deletedAt"] = Value::String(deleted_at.to_string());
            value
        };

        let delete_near = tombstone("2026-07-31T12:00:00Z", "2026-07-31T12:00:15Z", Some(3));
        let live_same_rev = live("2026-07-31T12:00:00Z", Some(3));
        assert!(incoming_entity_wins(&delete_near, &live_same_rev));
        assert!(!incoming_entity_wins(&live_same_rev, &delete_near));

        let higher_rev_delete = tombstone("2026-07-31T12:00:00Z", "2026-07-31T12:00:15Z", Some(4));
        assert!(incoming_entity_wins(&live_same_rev, &higher_rev_delete));

        let delete_later = tombstone("2026-07-31T12:00:00Z", "2026-07-31T12:00:31Z", Some(3));
        assert!(incoming_entity_wins(&live_same_rev, &delete_later));
        let live_later = live("2026-07-31T12:01:02Z", Some(3));
        assert!(incoming_entity_wins(&delete_later, &live_later));

        let legacy_live = live("2026-07-31T12:00:00Z", None);
        let legacy_delete = tombstone("2026-07-31T12:00:00Z", "2026-07-31T12:00:00Z", None);
        assert!(incoming_entity_wins(&legacy_live, &legacy_delete));
        assert!(!incoming_entity_wins(&legacy_delete, &legacy_live));

        let zero_rev_live = live("2026-07-31T12:00:00Z", Some(0));
        let zero_rev_delete = tombstone("2026-07-31T12:00:00Z", "2026-07-31T12:00:00Z", Some(0));
        assert!(incoming_entity_wins(&zero_rev_live, &zero_rev_delete));
        let mut revisioned_live = zero_rev_live.clone();
        revisioned_live["revBy"] = Value::String("device-a".to_string());
        assert!(incoming_entity_wins(&zero_rev_delete, &revisioned_live));

        let mut purged = live("2026-07-31T12:00:00Z", Some(3));
        purged["purgedAt"] = Value::String("2026-07-31T12:00:10Z".to_string());
        assert!(entity_is_deleted(&purged));
        assert!(incoming_entity_wins(&purged, &live_same_rev));
    }

    #[test]
    fn deterministic_entity_winner_compares_content_before_metadata() {
        let current = serde_json::json!({
            "id": "task-1", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [], "rev": 3,
            "createdAt": "z", "updatedAt": "invalid"
        });
        let incoming = serde_json::json!({
            "id": "task-1", "title": "Zulu", "status": "next",
            "tags": [], "contexts": [], "rev": 3,
            "createdAt": "a", "updatedAt": "invalid"
        });

        assert!(incoming_entity_wins(&current, &incoming));
        assert!(!incoming_entity_wins(&incoming, &current));

        let metadata_only = serde_json::json!({
            "id": "task-1", "title": "Alpha", "status": "next",
            "tags": [], "contexts": [], "rev": 3,
            "createdAt": "zz", "updatedAt": "invalid"
        });
        assert!(incoming_entity_wins(&current, &metadata_only));
    }

    #[test]
    fn data_json_refresh_failure_does_not_change_committed_sqlite_data() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let data = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Committed", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            }],
            "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
        });
        migrate_json_to_sqlite(&mut conn, &data).expect("sqlite commit");
        let temp = tempfile::tempdir().expect("tempdir");
        let unwritable_file = temp.path().join("data.json");
        fs::create_dir(&unwritable_file).expect("directory blocks file replacement");

        let canonical = read_sqlite_data(&conn).expect("canonical data");
        write_data_json_best_effort(&unwritable_file, &canonical);

        assert_eq!(
            read_sqlite_data(&conn).expect("sqlite data")["tasks"][0]["title"],
            "Committed"
        );
    }

    #[test]
    fn incremental_task_save_refreshes_data_json_from_canonical_sqlite() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        let task = serde_json::json!({
            "id": "task-1", "title": "Incremental edit", "status": "next",
            "tags": [], "contexts": [], "rev": 2,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });

        let canonical =
            persist_task_snapshot(&conn, &task, &data_path, None).expect("incremental task save");
        let mirrored: Value =
            serde_json::from_slice(&fs::read(&data_path).expect("data.json should be refreshed"))
                .expect("valid data.json");

        assert_eq!(canonical["tasks"][0]["title"], "Incremental edit");
        assert_eq!(mirrored, canonical);
    }

    #[test]
    fn repeated_snapshot_version_churn_returns_the_last_consistent_read() {
        let version_reads = std::cell::Cell::new(0_i64);
        let snapshot_reads = std::cell::Cell::new(0_i64);

        let (canonical, expected_version) = stable_snapshot_with_version_readers(
            || {
                let next = version_reads.get() + 1;
                version_reads.set(next);
                Ok(next)
            },
            || {
                let next = snapshot_reads.get() + 1;
                snapshot_reads.set(next);
                Ok(serde_json::json!({ "read": next }))
            },
        )
        .expect("post-commit churn must not become a false save failure");

        assert_eq!(snapshot_reads.get(), STORAGE_RETRY_ATTEMPTS as i64);
        assert_eq!(canonical["read"], STORAGE_RETRY_ATTEMPTS as i64);
        assert_eq!(expected_version, version_reads.get() - 1);
    }

    #[test]
    fn incremental_task_save_reports_commit_when_post_commit_snapshot_read_fails() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let temp = tempfile::tempdir().expect("tempdir");
        let task = serde_json::json!({
            "id": "task-1", "title": "Durably committed", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
        });

        let result = persist_task_snapshot_with_reader(
            &conn,
            &task,
            &temp.path().join("data.json"),
            None,
            || Err("injected post-commit read failure".to_string()),
        )
        .expect("a committed task save must not become a false failure");

        assert!(result.committed);
        assert!(result.canonical_reload_required);
        assert!(result.canonical.is_none());
        assert_eq!(
            conn.query_row("SELECT title FROM tasks WHERE id = 'task-1'", [], |row| row
                .get::<_, String>(0),)
                .expect("committed row"),
            "Durably committed"
        );
    }

    #[test]
    fn task_snapshot_commit_releases_writer_before_data_json_publication() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let first = Connection::open(&db_path).expect("open first connection");
        first.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let second = Connection::open(&db_path).expect("open second connection");
        second
            .execute_batch(SQLITE_SCHEMA)
            .expect("configure second connection");
        let task = serde_json::json!({
            "id": "task-1", "title": "Incremental edit", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        });

        commit_task_snapshot(&first, &task, None).expect("commit task snapshot");

        assert!(first.is_autocommit());
        second
            .execute_batch("BEGIN IMMEDIATE; ROLLBACK;")
            .expect("another writer can start before data.json publication");
        let (canonical, data_version) =
            stable_sqlite_snapshot_with_version(&first).expect("canonical snapshot after commit");
        let data_path = temp.path().join("data.json");
        let published = publish_task_data_json(&first, &data_path, canonical, data_version);
        assert_eq!(
            read_json_with_retries(&data_path, 1).expect("recovery copy"),
            published
        );
    }

    #[test]
    fn task_row_mutation_writes_only_changed_rows_and_releases_writer() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let first = Connection::open(&db_path).expect("first connection");
        first.execute_batch(SQLITE_SCHEMA).expect("schema");
        let tasks = (0..1_000)
            .map(|index| {
                serde_json::json!({
                    "id": format!("task-{index}"),
                    "title": format!("Task {index}"),
                    "status": "next", "tags": [], "contexts": [],
                    "rev": 1, "revBy": "writer-a",
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T10:00:00Z"
                })
            })
            .collect::<Vec<_>>();
        replace_data_in_transaction(
            &first,
            serde_json::json!({
                "tasks": tasks,
                "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            }),
        )
        .expect("seed large store");
        let unrelated_rowid: i64 = first
            .query_row("SELECT rowid FROM tasks WHERE id = 'task-999'", [], |row| {
                row.get(0)
            })
            .expect("unrelated rowid");
        let changes_before: i64 = first
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .expect("changes before");
        let mut mutation = |data: &mut Value| {
            let task = data["tasks"]
                .as_array_mut()
                .expect("tasks")
                .iter_mut()
                .find(|task| task["id"] == "task-0")
                .expect("target");
            task["title"] = Value::String("Edited".to_string());
            task["rev"] = Value::Number(2.into());
            task["updatedAt"] = Value::String("2026-07-31T12:00:00Z".to_string());
            Ok::<_, String>(((), vec![task.clone()]))
        };

        let scope = TaskMutationReadScope::existing("task-0", false);
        let (_, _, read_stats) =
            commit_task_row_mutation(&first, &scope, &mut mutation).expect("row-scoped commit");

        assert!(first.is_autocommit());
        assert_eq!(read_stats.statements, 2);
        assert_eq!(read_stats.rows, 2);
        assert_eq!(read_stats.task_rows, 1);
        let changes_after: i64 = first
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .expect("changes after");
        assert!(changes_after - changes_before < 50);
        assert_eq!(
            first
                .query_row("SELECT rowid FROM tasks WHERE id = 'task-999'", [], |row| {
                    row.get::<_, i64>(0)
                })
                .expect("unrelated rowid after"),
            unrelated_rowid
        );
        assert_eq!(
            first
                .query_row("SELECT title FROM tasks WHERE id = 'task-999'", [], |row| {
                    row.get::<_, String>(0)
                })
                .expect("unrelated title"),
            "Task 999"
        );
        let second = Connection::open(&db_path).expect("second connection");
        second
            .execute_batch("BEGIN IMMEDIATE; ROLLBACK;")
            .expect("writer lock released before recovery publication");
    }

    #[test]
    fn project_row_mutation_preserves_fractional_order_and_fresh_partial_updates() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [],
                "projects": [
                    {
                        "id": "project-1", "title": "Original", "status": "active",
                        "color": "#000000", "order": 0, "tagIds": [], "isSequential": false,
                        "rev": 1, "revBy": "old", "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    },
                    {
                        "id": "unrelated", "title": "Untouched", "status": "active",
                        "color": "#ffffff", "order": 9, "tagIds": [], "isSequential": false,
                        "rev": 4, "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    }
                ],
                "sections": [], "areas": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed projects");
        let unrelated_rowid: i64 = conn
            .query_row(
                "SELECT rowid FROM projects WHERE id = 'unrelated'",
                [],
                |row| row.get(0),
            )
            .expect("unrelated rowid");
        let scope = ProjectMutationReadScope::patch("project-1", None, false, false);

        for patch in [
            serde_json::json!({ "title": "Renamed", "order": 1.5 }),
            serde_json::json!({ "color": "#123456" }),
        ] {
            let patch = patch.as_object().expect("project patch").clone();
            let mut mutation = |data: &mut Value| {
                let (project, tasks, sections) =
                    crate::local_api::patch_project_in_data(data, "project-1", &patch)?;
                Ok::<_, String>((
                    (),
                    ProjectMutationRows {
                        projects: vec![project],
                        tasks,
                        sections,
                        ..ProjectMutationRows::default()
                    },
                ))
            };
            commit_project_row_mutation(&conn, &scope, &mut mutation)
                .expect("fresh partial project update");
        }

        let stored = conn
            .query_row(
                "SELECT title, color, orderNum, rev FROM projects WHERE id = 'project-1'",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, f64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .expect("stored project");
        assert_eq!(
            stored,
            ("Renamed".to_string(), "#123456".to_string(), 1.5, 3)
        );
        assert_eq!(
            conn.query_row(
                "SELECT rowid FROM projects WHERE id = 'unrelated'",
                [],
                |row| { row.get::<_, i64>(0) }
            )
            .expect("unrelated rowid after"),
            unrelated_rowid
        );
        assert_eq!(
            conn.query_row(
                "SELECT title FROM projects WHERE id = 'unrelated'",
                [],
                |row| { row.get::<_, String>(0) }
            )
            .expect("unrelated title"),
            "Untouched"
        );
    }

    #[test]
    fn failed_project_row_mutation_rolls_back_without_partial_changes() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [],
                "projects": [{
                    "id": "project-1", "title": "Original", "status": "active",
                    "color": "#000000", "order": 0, "tagIds": [], "isSequential": false,
                    "rev": 1, "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z"
                }],
                "sections": [], "areas": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed project");
        conn.execute_batch(
            "CREATE TRIGGER reject_project_update BEFORE UPDATE ON projects
             WHEN NEW.title = 'Rejected'
             BEGIN SELECT RAISE(ABORT, 'injected project write failure'); END;",
        )
        .expect("failure trigger");
        let patch = serde_json::json!({ "title": "Rejected" })
            .as_object()
            .expect("project patch")
            .clone();
        let scope = ProjectMutationReadScope::patch("project-1", None, false, false);
        let mut mutation = |data: &mut Value| {
            let (project, tasks, sections) =
                crate::local_api::patch_project_in_data(data, "project-1", &patch)?;
            Ok::<_, String>((
                (),
                ProjectMutationRows {
                    projects: vec![project],
                    tasks,
                    sections,
                    ..ProjectMutationRows::default()
                },
            ))
        };

        let error = commit_project_row_mutation(&conn, &scope, &mut mutation)
            .expect_err("injected failure must abort the transaction");

        assert!(error.contains("injected project write failure"));
        assert!(conn.is_autocommit());
        assert_eq!(
            conn.query_row(
                "SELECT title, rev FROM projects WHERE id = 'project-1'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .expect("unchanged project"),
            ("Original".to_string(), 1)
        );
    }

    #[test]
    fn failed_project_lifecycle_rolls_back_project_section_and_task_rows() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [
                    {
                        "id": "direct-task", "title": "Direct", "status": "next",
                        "projectId": "project-1", "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    },
                    {
                        "id": "section-task", "title": "Section owned", "status": "waiting",
                        "sectionId": "section-1", "tags": [], "contexts": [], "rev": 2,
                        "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    }
                ],
                "projects": [{
                    "id": "project-1", "title": "Original", "status": "active",
                    "color": "#000000", "order": 0, "tagIds": [], "isSequential": false,
                    "rev": 1, "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z"
                }],
                "sections": [{
                    "id": "section-1", "projectId": "project-1", "title": "Section",
                    "order": 0, "rev": 1, "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z"
                }],
                "areas": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed project lifecycle");
        let before = read_sqlite_data(&conn).expect("baseline");
        conn.execute_batch(
            "CREATE TRIGGER reject_lifecycle_task_update BEFORE INSERT ON tasks
             WHEN NEW.id = 'section-task'
             BEGIN SELECT RAISE(ABORT, 'injected lifecycle task failure'); END;",
        )
        .expect("failure trigger");
        let scope = ProjectMutationReadScope::lifecycle("project-1");
        let mut mutation = |data: &mut Value| {
            let rows = crate::local_api::apply_project_delete_or_restore(data, "project-1", false)?;
            Ok::<_, String>(((), rows))
        };

        let error = commit_project_row_mutation(&conn, &scope, &mut mutation)
            .expect_err("late task failure must abort the whole lifecycle transaction");

        assert!(error.contains("injected lifecycle task failure"));
        assert!(conn.is_autocommit());
        let after = read_sqlite_data(&conn).expect("rolled-back data");
        assert_eq!(after["projects"], before["projects"]);
        assert_eq!(after["sections"], before["sections"]);
        assert_eq!(after["tasks"], before["tasks"]);
    }

    #[test]
    fn project_lifecycle_delete_and_restore_survive_sqlite_reopen() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("project-lifecycle.sqlite");
        let conn = open_sqlite_path(&db_path).expect("database");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [
                    {
                        "id": "direct-task", "title": "Direct", "status": "next",
                        "projectId": "project-1", "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    },
                    {
                        "id": "section-task", "title": "Section owned", "status": "waiting",
                        "sectionId": "section-1", "tags": [], "contexts": [], "rev": 2,
                        "createdAt": "2026-09-01T00:00:00Z",
                        "updatedAt": "2026-09-01T00:00:00Z"
                    }
                ],
                "projects": [{
                    "id": "project-1", "title": "Original", "status": "active",
                    "color": "#000000", "order": 0, "tagIds": [], "isSequential": false,
                    "rev": 1, "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z"
                }],
                "sections": [{
                    "id": "section-1", "projectId": "project-1", "title": "Section",
                    "order": 0, "rev": 1, "createdAt": "2026-09-01T00:00:00Z",
                    "updatedAt": "2026-09-01T00:00:00Z"
                }],
                "areas": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed project lifecycle");
        let scope = ProjectMutationReadScope::lifecycle("project-1");
        let mut delete = |data: &mut Value| {
            let rows = crate::local_api::apply_project_delete_or_restore(data, "project-1", false)?;
            Ok::<_, String>(((), rows))
        };
        commit_project_row_mutation(&conn, &scope, &mut delete).expect("delete project");
        drop(conn);

        let reopened = open_sqlite_path(&db_path).expect("reopen deleted lifecycle");
        let deleted = read_sqlite_data(&reopened).expect("deleted lifecycle data");
        let project = deleted["projects"]
            .as_array()
            .expect("projects")
            .iter()
            .find(|value| value["id"] == "project-1")
            .expect("project");
        let deleted_at = project["deletedAt"]
            .as_str()
            .expect("project tombstone")
            .to_string();
        let section = deleted["sections"]
            .as_array()
            .expect("sections")
            .iter()
            .find(|value| value["id"] == "section-1")
            .expect("section");
        assert_eq!(section["deletedAt"], deleted_at);
        for task in deleted["tasks"].as_array().expect("tasks") {
            assert!(task.get("projectId").is_none());
            assert!(task.get("sectionId").is_none());
            assert!(task.get("deletedAt").is_none());
        }

        let scope = ProjectMutationReadScope::lifecycle("project-1");
        let mut restore = |data: &mut Value| {
            let rows = crate::local_api::apply_project_delete_or_restore(data, "project-1", true)?;
            Ok::<_, String>(((), rows))
        };
        commit_project_row_mutation(&reopened, &scope, &mut restore).expect("restore project");
        drop(reopened);

        let reopened = open_sqlite_path(&db_path).expect("reopen restored lifecycle");
        let restored = read_sqlite_data(&reopened).expect("restored lifecycle data");
        let project = restored["projects"]
            .as_array()
            .expect("projects")
            .iter()
            .find(|value| value["id"] == "project-1")
            .expect("project");
        let section = restored["sections"]
            .as_array()
            .expect("sections")
            .iter()
            .find(|value| value["id"] == "section-1")
            .expect("section");
        assert!(project.get("deletedAt").is_none());
        assert!(section.get("deletedAt").is_none());
        for task in restored["tasks"].as_array().expect("tasks") {
            assert!(task.get("projectId").is_none());
            assert!(task.get("sectionId").is_none());
            assert!(task.get("deletedAt").is_none());
        }
    }

    #[test]
    fn focused_create_scope_counts_local_schedule_days() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let now = OffsetDateTime::parse(
            "2026-10-11T23:00:00Z",
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        let local_now = crate::local_query::local_wall(now).unwrap();
        let today = local_now.date();
        let tomorrow = today.next_day().unwrap();
        let offset = time::UtcOffset::from_whole_seconds(
            (local_now.assume_utc().unix_timestamp() - now.unix_timestamp()) as i32,
        )
        .unwrap();
        let offset_today = today
            .with_hms(23, 30, 0)
            .unwrap()
            .assume_offset(offset)
            .to_offset(time::UtcOffset::from_hms(14, 0, 0).unwrap())
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        for (index, schedule) in [
            serde_json::json!({"startTime": today.to_string()}),
            serde_json::json!({"startTime": format!("{today}T23:30")}),
            serde_json::json!({"startTime": offset_today}),
            serde_json::json!({"startTime": tomorrow.to_string()}),
            serde_json::json!({"startTime": format!("{tomorrow}T07:00")}),
            serde_json::json!({
                "dueDate": tomorrow.to_string(), "reviewAt": offset_today,
                "recurrence": {"rule": "daily"}
            }),
            serde_json::json!({
                "dueDate": offset_today, "reviewAt": tomorrow.to_string(),
                "recurrence": {"rule": "daily"}
            }),
        ]
        .into_iter()
        .enumerate()
        {
            let mut task = schedule.as_object().unwrap().clone();
            task.extend(
                serde_json::json!({
                    "id": format!("focused-{index}"), "title": "Focus", "status": "next",
                    "isFocusedToday": true, "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-10-11T23:00:00Z", "updatedAt": "2026-10-11T23:00:00Z"
                })
                .as_object()
                .unwrap()
                .clone(),
            );
            replace_task_row(&conn, &Value::Object(task)).expect("seed task");
        }
        let scope = TaskMutationReadScope::create(None, None, None, true);
        let (data, _) = read_task_mutation_data(&conn, &scope, now).expect("Focus context");
        assert_eq!(
            data[TASK_MUTATION_FOCUSED_COUNT_KEY], 5,
            "SQL Focus count must use local schedule days"
        );
    }

    #[test]
    fn focused_create_scope_reads_only_referenced_context_and_sequential_candidates() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let now = OffsetDateTime::now_utc();
        let today = crate::local_query::local_wall(now)
            .map(|value| value.date())
            .unwrap_or_else(|| now.date());
        let tomorrow = today.next_day().expect("tomorrow");
        let mut tasks = (0..1_000)
            .map(|index| {
                serde_json::json!({
                    "id": format!("unrelated-{index}"),
                    "title": format!("Unrelated {index}"),
                    "status": "inbox", "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T10:00:00Z"
                })
            })
            .collect::<Vec<_>>();
        tasks.extend([
            serde_json::json!({
                "id": "sequential-first", "title": "First", "status": "next",
                "projectId": "project-1", "sectionId": "section-1",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
            serde_json::json!({
                "id": "other-section", "title": "Other section", "status": "next",
                "projectId": "project-1", "sectionId": "section-2",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
            serde_json::json!({
                "id": "focused-elsewhere", "title": "Focused", "status": "next",
                "isFocusedToday": true, "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
            serde_json::json!({
                "id": "queued-focus", "title": "Queued", "status": "next",
                "startTime": "9999-12-31", "isFocusedToday": true,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
            serde_json::json!({
                "id": "recurring-queued-focus", "title": "Recurring queued", "status": "next",
                "dueDate": tomorrow.to_string(),
                "reviewAt": format!("{tomorrow}T23:45:00"),
                "recurrence": { "rule": "daily" }, "isFocusedToday": true,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
        ]);
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": tasks,
                "projects": [{
                    "id": "project-1", "title": "Sequential", "status": "active",
                    "color": "#000000", "isSequential": true,
                    "sequentialScope": "section", "tagIds": [],
                    "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
                }],
                "sections": [
                    { "id": "section-1", "projectId": "project-1", "title": "One",
                      "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z" },
                    { "id": "section-2", "projectId": "project-1", "title": "Two",
                      "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z" }
                ],
                "areas": [{ "id": "area-1", "name": "Area", "order": 0 }],
                "people": [],
                "settings": { "deviceId": "device-a", "gtd": { "focusTaskLimit": 3 } }
            }),
        )
        .expect("seed large store");
        let scope = TaskMutationReadScope::create(
            Some("project-1"),
            Some("section-1"),
            Some("area-1"),
            true,
        );

        let (data, stats) = read_task_mutation_data(&conn, &scope, now).expect("scoped context");

        assert_eq!(data["projects"].as_array().map(Vec::len), Some(1));
        assert_eq!(data["sections"].as_array().map(Vec::len), Some(1));
        assert_eq!(data["areas"].as_array().map(Vec::len), Some(1));
        assert_eq!(data[TASK_MUTATION_FOCUSED_COUNT_KEY], 1);
        assert_eq!(data["settings"]["deviceId"], "device-a");
        assert_eq!(
            data["tasks"]
                .as_array()
                .expect("scoped tasks")
                .iter()
                .map(|task| task["id"].as_str().expect("task id"))
                .collect::<Vec<_>>(),
            vec!["sequential-first"]
        );
        assert_eq!(stats.task_rows, 1);
        assert!(stats.statements <= 6);

        conn.execute("DELETE FROM tasks WHERE id = 'recurring-queued-focus'", [])
            .expect("remove recurring queued focus");
        replace_task_row(
            &conn,
            &serde_json::json!({
                "id": "invalid-start-focus", "title": "Invalid start", "status": "next",
                "startTime": "2099-02-30", "isFocusedToday": true,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
        )
        .expect("insert invalid start");
        replace_task_row(
            &conn,
            &serde_json::json!({
                "id": "local-datetime-focus", "title": "Local datetime", "status": "next",
                "startTime": format!("{tomorrow}T00:00:00"), "isFocusedToday": true,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T08:00:00Z", "updatedAt": "2026-07-31T08:00:00Z"
            }),
        )
        .expect("insert future local datetime");
        let (data, _) = read_task_mutation_data(&conn, &scope, now).expect("invalid date context");
        assert_eq!(data[TASK_MUTATION_FOCUSED_COUNT_KEY], 2);
    }

    #[test]
    fn patch_focus_scope_counts_only_new_stars_and_reads_current_sequential_chain() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SQLITE_SCHEMA).unwrap();
        replace_data_in_transaction(&conn, serde_json::json!({
            "tasks": [
                {"id": "first", "title": "First", "status": "next", "projectId": "project", "sectionId": "section", "orderNum": 0},
                {"id": "second", "title": "Second", "status": "next", "projectId": "project", "sectionId": "section", "orderNum": 1},
                {"id": "unsectioned", "title": "Unsectioned", "status": "next", "projectId": "project", "orderNum": -1},
                {"id": "focused", "title": "Focused", "status": "next", "isFocusedToday": true}
            ],
            "projects": [{"id": "project", "title": "Sequential", "status": "active", "isSequential": true, "sequentialScope": "section", "color": "#000000"}],
            "sections": [{"id": "section", "title": "Section", "projectId": "project"}],
            "areas": [], "people": [], "settings": {"gtd": {"focusTaskLimit": 3}}
        })).unwrap();
        let now = OffsetDateTime::now_utc();
        for (id, requested) in [("second", false), ("focused", true), ("missing", true)] {
            let scope = TaskMutationReadScope::patch(id, None, None, None, requested);
            let (data, _) = read_task_mutation_data(&conn, &scope, now).unwrap();
            assert!(
                data.get(TASK_MUTATION_FOCUSED_COUNT_KEY).is_none(),
                "{id} {requested}"
            );
            assert!(data["tasks"].as_array().unwrap().len() <= 1);
        }
        let patch = serde_json::json!({"isFocusedToday": true});
        for id in ["first", "second"] {
            let scope = TaskMutationReadScope::patch(id, None, None, None, true);
            let (mut data, stats) = read_task_mutation_data(&conn, &scope, now).unwrap();
            assert_eq!(data[TASK_MUTATION_FOCUSED_COUNT_KEY], 1);
            assert!(stats.task_rows <= 4);
            assert!(data["tasks"].as_array().unwrap().len() >= 2);
            let task =
                crate::local_api::patch_task_in_data(&mut data, id, patch.as_object().unwrap())
                    .expect("core accepts sequential stars below the cap");
            assert_eq!(task["isFocusedToday"], true, "{id}");
        }
        let scope = TaskMutationReadScope::patch("first", None, None, None, true);
        let (mut data, _) = read_task_mutation_data(&conn, &scope, now).unwrap();
        let reordered = serde_json::json!({"isFocusedToday": true, "orderNum": 2});
        let task = crate::local_api::patch_task_in_data(
            &mut data,
            "first",
            reordered.as_object().unwrap(),
        )
        .expect("core accepts a star when reordering below the cap");
        assert_eq!(task["isFocusedToday"], true);
        assert_eq!(task["orderNum"], 2);
        let (mut data, _) = read_task_mutation_data(&conn, &scope, now).unwrap();
        let moved = serde_json::json!({"isFocusedToday": true, "sectionId": null});
        let task =
            crate::local_api::patch_task_in_data(&mut data, "first", moved.as_object().unwrap())
                .expect("core accepts a star when clearing its section below the cap");
        assert_eq!(task["isFocusedToday"], true);
        assert!(task.get("sectionId").is_none());
        conn.execute(
            "UPDATE projects SET status = 'someday' WHERE id = 'project'",
            [],
        )
        .unwrap();
        let scope = TaskMutationReadScope::patch("first", None, None, None, true);
        let (mut data, _) = read_task_mutation_data(&conn, &scope, now).unwrap();
        let task =
            crate::local_api::patch_task_in_data(&mut data, "first", patch.as_object().unwrap())
                .expect("core accepts a star in an inactive project below the cap");
        assert_eq!(task["isFocusedToday"], true);
    }

    #[test]
    fn patch_scope_reads_current_and_requested_task_containers() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [{
                    "id": "task-1", "title": "Task", "status": "next",
                    "projectId": "project-a", "sectionId": "section-a",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                }],
                "projects": [
                    { "id": "project-a", "title": "A", "status": "active", "color": "#000", "tagIds": [],
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" },
                    { "id": "project-b", "title": "B", "status": "active", "color": "#000", "tagIds": [],
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" }
                ],
                "sections": [
                    { "id": "section-a", "projectId": "project-a", "title": "A section",
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" },
                    { "id": "section-b", "projectId": "project-b", "title": "B section",
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" }
                ],
                "areas": [{ "id": "area-b", "name": "Area", "order": 0,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" }],
                "people": [], "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed store");

        let scope = TaskMutationReadScope::patch(
            "task-1",
            Some("project-b"),
            Some("section-b"),
            Some("area-b"),
            false,
        );
        let (data, stats) = read_task_mutation_data(&conn, &scope, OffsetDateTime::now_utc())
            .expect("patch context");

        assert_eq!(data["tasks"].as_array().map(Vec::len), Some(1));
        assert_eq!(data["projects"].as_array().map(Vec::len), Some(2));
        assert_eq!(data["sections"].as_array().map(Vec::len), Some(2));
        assert_eq!(data["areas"].as_array().map(Vec::len), Some(1));
        assert_eq!(
            data[TASK_MUTATION_PROJECT_NEXT_ORDERS_KEY]["project-b"].as_f64(),
            Some(0.0)
        );
        assert!(
            stats.statements <= 9,
            "patch reads remain row-scoped: {stats:?}"
        );
    }

    #[test]
    fn task_storage_uses_core_order_alias_precedence() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        for task in [
            serde_json::json!({
                "id": "conflicting", "title": "Conflicting", "status": "next",
                "order": 2, "orderNum": 99,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
            }),
            serde_json::json!({
                "id": "order-only", "title": "Order only", "status": "next",
                "order": 4,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
            }),
            serde_json::json!({
                "id": "order-num-only", "title": "OrderNum only", "status": "next",
                "orderNum": 6,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
            }),
        ] {
            replace_task_row(&conn, &task).expect("replace task row");
        }

        let stored = ["conflicting", "order-only", "order-num-only"].map(|task_id| {
            conn.query_row(
                "SELECT orderNum FROM tasks WHERE id = ?1",
                [task_id],
                |row| row.get::<_, f64>(0),
            )
            .expect("stored order")
        });

        assert_eq!(stored, [2.0, 4.0, 6.0]);
    }

    #[test]
    fn bulk_task_storage_uses_core_order_alias_precedence() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [
                    {
                        "id": "conflicting", "title": "Conflicting", "status": "next",
                        "order": 2, "orderNum": 99,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    },
                    {
                        "id": "order-only", "title": "Order only", "status": "next",
                        "order": 4,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    },
                    {
                        "id": "order-num-only", "title": "OrderNum only", "status": "next",
                        "orderNum": 6,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    }
                ],
                "projects": [], "sections": [], "areas": [], "people": [], "settings": {}
            }),
        )
        .expect("replace full data");

        let stored = ["conflicting", "order-only", "order-num-only"].map(|task_id| {
            conn.query_row(
                "SELECT orderNum FROM tasks WHERE id = ?1",
                [task_id],
                |row| row.get::<_, f64>(0),
            )
            .expect("stored order")
        });

        assert_eq!(stored, [2.0, 4.0, 6.0]);
    }

    #[test]
    fn concurrent_project_moves_reserve_distinct_destination_orders_in_the_write_transaction() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let seed = Connection::open(&db_path).expect("seed connection");
        seed.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &seed,
            serde_json::json!({
                "tasks": [
                    {
                        "id": "move-1", "title": "Move one", "status": "next",
                        "projectId": "project-a", "order": 0, "orderNum": 0,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    },
                    {
                        "id": "move-2", "title": "Move two", "status": "next",
                        "projectId": "project-a", "order": 1, "orderNum": 1,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    },
                    {
                        "id": "destination-high", "title": "Destination", "status": "next",
                        "projectId": "project-b", "sectionId": "section-b",
                        "order": 5, "orderNum": 5,
                        "tags": [], "contexts": [], "rev": 1,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                    },
                    {
                        "id": "destination-deleted", "title": "Deleted", "status": "next",
                        "projectId": "project-b", "order": 99, "orderNum": 99,
                        "deletedAt": "2026-08-02T10:00:00Z",
                        "tags": [], "contexts": [], "rev": 2,
                        "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-02T10:00:00Z"
                    }
                ],
                "projects": [
                    { "id": "project-a", "title": "A", "status": "active", "color": "#000", "tagIds": [],
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" },
                    { "id": "project-b", "title": "B", "status": "active", "color": "#000", "tagIds": [],
                      "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z" }
                ],
                "sections": [{
                    "id": "section-b", "projectId": "project-b", "title": "B section",
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                }],
                "areas": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed store");
        drop(seed);

        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let handles = ["move-1", "move-2"].map(|task_id| {
            let db_path = db_path.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let conn = Connection::open(db_path).expect("writer connection");
                conn.busy_timeout(Duration::from_secs(5))
                    .expect("writer busy timeout");
                let scope =
                    TaskMutationReadScope::patch(task_id, Some("project-b"), None, None, false);
                let patch = serde_json::json!({ "projectId": "project-b" })
                    .as_object()
                    .expect("project patch")
                    .clone();
                let mut mutation = |data: &mut Value| {
                    let task = crate::local_api::patch_task_in_data(data, task_id, &patch)?;
                    Ok::<_, String>(((), vec![task]))
                };
                barrier.wait();
                commit_task_row_mutation(&conn, &scope, &mut mutation)
                    .expect("concurrent project move");
            })
        });
        barrier.wait();
        for handle in handles {
            handle.join().expect("writer thread");
        }

        let verify = Connection::open(&db_path).expect("verify connection");
        let mut statement = verify
            .prepare(
                "SELECT projectId, sectionId, orderNum FROM tasks
                 WHERE id IN ('move-1', 'move-2') ORDER BY orderNum",
            )
            .expect("order query");
        let moved = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, f64>(2)?,
                ))
            })
            .expect("moved rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("valid moved rows");

        assert_eq!(
            moved,
            vec![
                ("project-b".to_string(), None, 6.0),
                ("project-b".to_string(), None, 7.0),
            ]
        );
    }

    #[test]
    fn saturated_revision_future_timestamp_does_not_discard_local_api_patch() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        replace_data_in_transaction(
            &conn,
            serde_json::json!({
                "tasks": [{
                    "id": "task-1", "title": "Original", "status": "next",
                    "tags": [], "contexts": [],
                    "rev": 2_147_483_647_i64, "revBy": "remote-clock",
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2099-01-01T00:00:00Z"
                }],
                "projects": [], "areas": [], "sections": [], "people": [],
                "settings": { "deviceId": "desktop-local-api" }
            }),
        )
        .expect("seed future-dated saturated row");
        let patch = serde_json::json!({ "title": "Patched" })
            .as_object()
            .expect("patch object")
            .clone();
        let scope = TaskMutationReadScope::existing("task-1", false);
        let mut mutation = |data: &mut Value| {
            let task = data["tasks"]
                .as_array_mut()
                .expect("tasks")
                .iter_mut()
                .find(|task| task["id"] == "task-1")
                .and_then(Value::as_object_mut)
                .expect("target task");
            crate::local_api::apply_task_patch(task, &patch, "desktop-local-api")?;
            Ok::<_, String>(((), vec![Value::Object(task.clone())]))
        };

        commit_task_row_mutation(&conn, &scope, &mut mutation).expect("commit patch");

        let persisted = conn
            .query_row(
                "SELECT * FROM tasks WHERE id = 'task-1'",
                [],
                row_to_task_value,
            )
            .expect("persisted task");
        assert_eq!(persisted["title"], "Patched");
        assert_eq!(persisted["rev"], 2_147_483_647_i64);
        assert_ne!(persisted["updatedAt"], "2099-01-01T00:00:00Z");
    }

    #[test]
    fn incremental_task_save_does_not_resurrect_an_observed_absent_task() {
        let conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");
        let temp = tempfile::tempdir().expect("tempdir");
        let data_path = temp.path().join("data.json");
        let baseline = serde_json::json!({
            "id": "task-observed", "title": "Observed", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        });
        let stale_edit = serde_json::json!({
            "id": "task-observed", "title": "Stale edit", "status": "next",
            "tags": [], "contexts": [], "rev": 2,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T11:00:00Z"
        });

        let canonical = persist_task_snapshot(&conn, &stale_edit, &data_path, Some(&baseline))
            .expect("guarded incremental save");
        assert_eq!(canonical["tasks"], serde_json::json!([]));

        let new_task = serde_json::json!({
            "id": "task-new", "title": "New", "status": "inbox",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-07-31T12:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
        });
        let canonical =
            persist_task_snapshot(&conn, &new_task, &data_path, None).expect("unobserved insert");
        assert_eq!(canonical["tasks"].as_array().expect("tasks").len(), 1);
        assert_eq!(canonical["tasks"][0]["id"], "task-new");
    }

    #[test]
    fn incremental_task_save_keeps_higher_revision_across_connections() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let first = Connection::open(&db_path).expect("open first connection");
        first.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let second = Connection::open(&db_path).expect("open second connection");
        second
            .execute_batch(SQLITE_SCHEMA)
            .expect("configure second connection");
        let data_path = temp.path().join("data.json");
        let task = |title: &str, rev: i64, updated_at: &str| {
            serde_json::json!({
                "id": "task-1", "title": title, "status": "next",
                "tags": [], "contexts": [], "rev": rev, "revBy": "writer-a",
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": updated_at
            })
        };

        persist_task_snapshot(
            &first,
            &task("Initial", 1, "2026-07-31T10:00:00Z"),
            &data_path,
            None,
        )
        .expect("initial save");
        persist_task_snapshot(
            &second,
            &task("Higher revision", 3, "2026-07-31T12:00:00Z"),
            &data_path,
            None,
        )
        .expect("higher revision save");
        let canonical = persist_task_snapshot(
            &first,
            &task("Stale retry", 2, "2026-07-31T11:00:00Z"),
            &data_path,
            None,
        )
        .expect("stale retry returns winner");

        assert_eq!(canonical["tasks"][0]["title"], "Higher revision");
        assert_eq!(canonical["tasks"][0]["rev"], 3);
        assert_eq!(
            read_json_with_retries(&data_path, 1).expect("recovery copy")["tasks"][0]["title"],
            "Higher revision"
        );
    }

    fn stale_editor_save_fixture(outside_revisions: i64) -> (tempfile::TempDir, Connection, Value) {
        let temp = tempfile::tempdir().expect("tempdir");
        let conn = Connection::open(temp.path().join("data.db")).expect("open database");
        conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let data_path = temp.path().join("data.json");
        persist_task_snapshot(
            &conn,
            &serde_json::json!({
                "id": "task-1", "title": "Original", "status": "next",
                "description": "Original notes", "tags": ["home"], "contexts": [],
                "rev": 1, "revBy": "desktop",
                "createdAt": "2026-12-01T10:00:00Z", "updatedAt": "2026-12-01T10:00:00Z"
            }),
            &data_path,
            None,
        )
        .expect("initial save");
        let baseline = conn
            .query_row(
                "SELECT * FROM tasks WHERE id = 'task-1'",
                [],
                row_to_task_value,
            )
            .expect("baseline row");
        for step in 1..=outside_revisions {
            let mut outside = conn
                .query_row(
                    "SELECT * FROM tasks WHERE id = 'task-1'",
                    [],
                    row_to_task_value,
                )
                .expect("current row");
            outside["description"] = Value::String(format!("Outside notes {step}"));
            outside["rev"] = serde_json::json!(1 + step);
            outside["revBy"] = Value::String("local-api".to_string());
            outside["updatedAt"] = Value::String(format!("2026-12-01T11:0{step}:00Z"));
            persist_task_snapshot(&conn, &outside, &data_path, None).expect("outside save");
        }
        (temp, conn, baseline)
    }

    fn editor_save_from(baseline: &Value) -> Value {
        let mut editor = baseline.clone();
        editor["title"] = Value::String("Edited".to_string());
        editor["rev"] = serde_json::json!(entity_revision(baseline) + 1);
        editor["revBy"] = Value::String("desktop".to_string());
        editor["updatedAt"] = Value::String("2026-12-01T12:00:00Z".to_string());
        editor
    }

    #[test]
    fn stale_editor_save_keeps_an_outside_change_one_revision_ahead() {
        let (temp, conn, baseline) = stale_editor_save_fixture(1);
        let result = persist_task_snapshot_result(
            &conn,
            &editor_save_from(&baseline),
            &temp.path().join("data.json"),
            Some(&baseline),
        )
        .expect("editor save");

        let canonical = result.canonical.expect("canonical");
        let task = &canonical["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 3);
        assert_eq!(task["revBy"], "desktop");

        let reloaded =
            persist_task_snapshot(&conn, task, &temp.path().join("data.json"), Some(task))
                .expect("save of the merged row");
        assert_eq!(reloaded["tasks"], canonical["tasks"]);
    }

    #[test]
    fn stale_editor_save_keeps_the_user_edit_two_revisions_behind() {
        let (temp, conn, baseline) = stale_editor_save_fixture(2);
        let result = persist_task_snapshot_result(
            &conn,
            &editor_save_from(&baseline),
            &temp.path().join("data.json"),
            Some(&baseline),
        )
        .expect("editor save");

        assert!(result.committed);
        let task = &result.canonical.expect("canonical")["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["description"], "Outside notes 2");
        assert_eq!(task["rev"], 4);
    }

    #[test]
    fn stale_editor_save_wins_a_same_field_conflict_with_a_higher_revision() {
        let (temp, conn, baseline) = stale_editor_save_fixture(2);
        let mut editor = editor_save_from(&baseline);
        editor["description"] = Value::String("Editor notes".to_string());
        let result = persist_task_snapshot_result(
            &conn,
            &editor,
            &temp.path().join("data.json"),
            Some(&baseline),
        )
        .expect("editor save");

        let task = &result.canonical.expect("canonical")["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["description"], "Editor notes");
        assert_eq!(task["rev"], 4);
    }

    #[test]
    fn stale_snapshot_save_keeps_an_outside_change_to_another_task_field() {
        let (_temp, conn, baseline) = stale_editor_save_fixture(2);
        let current = read_sqlite_snapshot(&conn).expect("current snapshot");
        let mut incoming = current.clone();
        incoming["tasks"] = serde_json::json!([editor_save_from(&baseline)]);
        let baseline_entities = serde_json::json!({
            "tasks": [baseline],
            "observedEntityIds": { "tasks": ["task-1"] },
            "mergeOutdatedTaskEdits": true
        });

        let merged = merge_data_snapshots(&current, &incoming, Some(&baseline_entities));

        let task = &merged["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["description"], "Outside notes 2");
        assert_eq!(task["rev"], 4);
    }

    #[test]
    fn stale_snapshot_save_without_the_editor_opt_in_keeps_the_revision_winner() {
        let (_temp, conn, baseline) = stale_editor_save_fixture(2);
        let current = read_sqlite_snapshot(&conn).expect("current snapshot");
        let mut incoming = current.clone();
        incoming["tasks"] = serde_json::json!([editor_save_from(&baseline)]);
        let baseline_entities = serde_json::json!({
            "tasks": [baseline],
            "observedEntityIds": { "tasks": ["task-1"] }
        });

        let merged = merge_data_snapshots(&current, &incoming, Some(&baseline_entities));

        let mut expected = current["tasks"][0].clone();
        expected["updatedAt"] = incoming["tasks"][0]["updatedAt"].clone();
        assert_eq!(merged["tasks"][0], expected);
    }

    fn snapshot_with_task(conn: &Connection, task: &Value) -> Value {
        let mut data = read_sqlite_snapshot(conn).expect("current snapshot");
        data["tasks"] = serde_json::json!([task]);
        data
    }

    fn editor_full_save_baseline(baseline: &Value) -> Value {
        serde_json::json!({
            "tasks": [baseline],
            "observedEntityIds": { "tasks": ["task-1"] },
            "mergeOutdatedTaskEdits": true
        })
    }

    fn editor_save_ahead_of_the_stored_revision(baseline: &Value) -> (Value, Value) {
        let mut first_save = editor_save_from(baseline);
        first_save["rev"] = serde_json::json!(3);
        let mut second_save = first_save.clone();
        second_save["priority"] = Value::String("high".to_string());
        second_save["rev"] = serde_json::json!(4);
        second_save["updatedAt"] = Value::String("2026-12-01T12:05:00Z".to_string());
        (first_save, second_save)
    }

    #[test]
    fn task_save_ahead_of_the_stored_revision_keeps_the_outside_change_on_the_next_save() {
        let (temp, conn, baseline) = stale_editor_save_fixture(1);
        let data_path = temp.path().join("data.json");
        let (first_save, second_save) = editor_save_ahead_of_the_stored_revision(&baseline);

        let first = persist_task_snapshot(&conn, &first_save, &data_path, Some(&baseline))
            .expect("first save");
        assert_eq!(first["tasks"][0]["description"], "Outside notes 1");
        assert_eq!(first["tasks"][0]["rev"], 4);

        let second = persist_task_snapshot(&conn, &second_save, &data_path, Some(&first_save))
            .expect("second save");
        let task = &second["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["priority"], "high");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 5);
    }

    #[test]
    fn full_save_ahead_of_the_stored_revision_keeps_the_outside_change_on_the_next_save() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);
        let (first_save, second_save) = editor_save_ahead_of_the_stored_revision(&baseline);

        let data = snapshot_with_task(&conn, &first_save);
        let first = merge_json_to_sqlite(
            &mut conn,
            &data,
            Some(&editor_full_save_baseline(&baseline)),
        )
        .expect("first save");
        assert_eq!(first["tasks"][0]["description"], "Outside notes 1");
        assert_eq!(first["tasks"][0]["rev"], 4);

        let data = snapshot_with_task(&conn, &second_save);
        let second = merge_json_to_sqlite(
            &mut conn,
            &data,
            Some(&editor_full_save_baseline(&first_save)),
        )
        .expect("second save");
        let task = &second["tasks"][0];
        assert_eq!(task["priority"], "high");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 5);
    }

    #[test]
    fn full_save_of_the_older_store_copy_cannot_tie_the_merged_row() {
        let (temp, conn, baseline) = stale_editor_save_fixture(1);
        let (first_save, _) = editor_save_ahead_of_the_stored_revision(&baseline);
        persist_task_snapshot(
            &conn,
            &first_save,
            &temp.path().join("data.json"),
            Some(&baseline),
        )
        .expect("first save");
        let current = read_sqlite_snapshot(&conn).expect("current snapshot");
        let incoming = snapshot_with_task(&conn, &first_save);
        let baseline_entities = serde_json::json!({
            "observedEntityIds": { "tasks": ["task-1"] },
            "mergeOutdatedTaskEdits": true
        });

        let merged = merge_data_snapshots(&current, &incoming, Some(&baseline_entities));

        assert_eq!(merged["tasks"][0]["description"], "Outside notes 1");
    }

    #[test]
    fn import_through_the_app_full_save_keeps_an_outside_change_the_backup_did_not_touch() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);
        let mut imported = baseline.clone();
        imported["title"] = Value::String("Restored title".to_string());
        imported["rev"] = serde_json::json!(7);
        imported["revBy"] = Value::String("import".to_string());
        imported["updatedAt"] = Value::String("2026-12-01T13:00:00Z".to_string());

        let data = snapshot_with_task(&conn, &imported);
        let saved = merge_json_to_sqlite(
            &mut conn,
            &data,
            Some(&editor_full_save_baseline(&baseline)),
        )
        .expect("import save");

        let task = &saved["tasks"][0];
        assert_eq!(task["title"], "Restored title");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 8);
    }

    #[test]
    fn second_editor_save_under_one_lock_keeps_the_outside_change() {
        let (temp, conn, baseline) = stale_editor_save_fixture(1);
        let data_path = temp.path().join("data.json");
        let first_save = editor_save_from(&baseline);
        persist_task_snapshot(&conn, &first_save, &data_path, Some(&baseline)).expect("first save");
        let mut second_save = first_save.clone();
        second_save["priority"] = Value::String("high".to_string());
        second_save["rev"] = serde_json::json!(3);
        second_save["updatedAt"] = Value::String("2026-12-01T12:05:00Z".to_string());

        let canonical = persist_task_snapshot(&conn, &second_save, &data_path, Some(&first_save))
            .expect("second save");

        let task = &canonical["tasks"][0];
        assert_eq!(task["title"], "Edited");
        assert_eq!(task["priority"], "high");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 4);
    }

    fn synced_row_from(baseline: &Value, rev: i64) -> Value {
        let mut synced = baseline.clone();
        synced["title"] = Value::String("Remote title".to_string());
        synced["rev"] = serde_json::json!(rev);
        synced["revBy"] = Value::String("phone".to_string());
        synced["updatedAt"] = Value::String("2026-12-01T12:00:00Z".to_string());
        synced
    }

    fn sync_save_baseline(baseline: &Value) -> Value {
        serde_json::json!({
            "tasks": [baseline],
            "observedEntityIds": { "tasks": ["task-1"] },
            "mergeSyncTaskEdits": true
        })
    }

    fn sync_save(conn: &mut Connection, synced: &Value, baseline: &Value) -> Value {
        let data = snapshot_with_task(conn, synced);
        merge_json_to_sqlite(conn, &data, Some(&sync_save_baseline(baseline))).expect("sync save")
    }

    #[test]
    fn sync_save_keeps_an_outside_change_to_another_field() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);

        let saved = sync_save(&mut conn, &synced_row_from(&baseline, 2), &baseline);

        let task = &saved["tasks"][0];
        assert_eq!(task["title"], "Remote title");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 3);
    }

    #[test]
    fn sync_save_keeps_its_own_change_when_the_outside_row_is_ahead() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(2);

        let saved = sync_save(&mut conn, &synced_row_from(&baseline, 2), &baseline);

        let task = &saved["tasks"][0];
        assert_eq!(task["title"], "Remote title");
        assert_eq!(task["description"], "Outside notes 2");
        assert_eq!(task["rev"], 4);
    }

    #[test]
    fn sync_save_resolves_a_same_field_change_by_the_revision_rule() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(2);
        let mut behind = synced_row_from(&baseline, 2);
        behind["description"] = Value::String("Remote notes".to_string());

        let saved = sync_save(&mut conn, &behind, &baseline);
        let task = &saved["tasks"][0];
        assert_eq!(task["title"], "Remote title");
        assert_eq!(task["description"], "Outside notes 2");
        assert_eq!(task["rev"], 4);

        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);
        let mut ahead = synced_row_from(&baseline, 3);
        ahead["description"] = Value::String("Remote notes".to_string());

        let saved = sync_save(&mut conn, &ahead, &baseline);
        let task = &saved["tasks"][0];
        assert_eq!(task["description"], "Remote notes");
        assert_eq!(task["rev"], 3);
        assert_eq!(task["revBy"], "phone");
    }

    fn assert_sync_save_keeps_the_revision_rule(
        conn: &Connection,
        synced: &Value,
        baseline: &Value,
    ) {
        let current = read_sqlite_snapshot(conn).expect("current snapshot");
        let incoming = snapshot_with_task(conn, synced);
        let mut without_merge = sync_save_baseline(baseline);
        without_merge
            .as_object_mut()
            .expect("baseline object")
            .remove("mergeSyncTaskEdits");

        assert_eq!(
            merge_data_snapshots(&current, &incoming, Some(&sync_save_baseline(baseline)))["tasks"],
            merge_data_snapshots(&current, &incoming, Some(&without_merge))["tasks"]
        );
    }

    #[test]
    fn sync_tombstone_against_an_outside_edit_keeps_the_revision_rule() {
        let (_temp, conn, baseline) = stale_editor_save_fixture(1);
        let mut tombstone = synced_row_from(&baseline, 2);
        tombstone["title"] = baseline["title"].clone();
        tombstone["deletedAt"] = Value::String("2026-12-01T12:00:00Z".to_string());

        assert_sync_save_keeps_the_revision_rule(&conn, &tombstone, &baseline);
    }

    #[test]
    fn sync_edit_against_an_outside_delete_keeps_the_revision_rule() {
        let (temp, conn, baseline) = stale_editor_save_fixture(0);
        let mut deleted = baseline.clone();
        deleted["deletedAt"] = Value::String("2026-12-01T11:01:00Z".to_string());
        deleted["rev"] = serde_json::json!(2);
        deleted["revBy"] = Value::String("local-api".to_string());
        deleted["updatedAt"] = Value::String("2026-12-01T11:01:00Z".to_string());
        persist_task_snapshot(&conn, &deleted, &temp.path().join("data.json"), None)
            .expect("outside delete");

        assert_sync_save_keeps_the_revision_rule(&conn, &synced_row_from(&baseline, 3), &baseline);
    }

    #[test]
    fn sync_status_change_against_an_outside_status_change_keeps_the_revision_rule() {
        let (temp, conn, baseline) = stale_editor_save_fixture(0);
        let mut completed = baseline.clone();
        completed["status"] = Value::String("done".to_string());
        completed["completedAt"] = Value::String("2026-12-01T11:01:00Z".to_string());
        completed["rev"] = serde_json::json!(2);
        completed["revBy"] = Value::String("local-api".to_string());
        completed["updatedAt"] = Value::String("2026-12-01T11:01:00Z".to_string());
        persist_task_snapshot(&conn, &completed, &temp.path().join("data.json"), None)
            .expect("outside completion");
        let mut waiting = synced_row_from(&baseline, 3);
        waiting["status"] = Value::String("waiting".to_string());
        waiting["waitingSince"] = Value::String("2026-12-01T12:00:00Z".to_string());

        assert_sync_save_keeps_the_revision_rule(&conn, &waiting, &baseline);
    }

    #[test]
    fn sync_save_after_a_field_merge_converges() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);
        let synced = synced_row_from(&baseline, 2);
        let first = sync_save(&mut conn, &synced, &baseline);
        let merged = first["tasks"][0].clone();

        let second = sync_save(&mut conn, &merged, &synced);
        assert_eq!(second["tasks"], first["tasks"]);

        let third = sync_save(&mut conn, &merged, &merged);
        assert_eq!(third["tasks"], first["tasks"]);
        assert_eq!(third["tasks"][0]["rev"], 3);
    }

    #[test]
    fn sync_save_that_already_carries_the_outside_change_keeps_its_revision() {
        let (_temp, mut conn, baseline) = stale_editor_save_fixture(1);
        let current = read_sqlite_snapshot(&conn).expect("current snapshot");
        let mut synced = current["tasks"][0].clone();
        synced["title"] = Value::String("Remote title".to_string());
        synced["rev"] = serde_json::json!(3);
        synced["revBy"] = Value::String("phone".to_string());
        synced["updatedAt"] = Value::String("2026-12-01T12:00:00Z".to_string());

        let saved = sync_save(&mut conn, &synced, &baseline);

        let task = &saved["tasks"][0];
        assert_eq!(task["title"], "Remote title");
        assert_eq!(task["description"], "Outside notes 1");
        assert_eq!(task["rev"], 3);
        assert_eq!(task["revBy"], "phone");
    }

    fn sync_fixture_with(task: Value) -> (tempfile::TempDir, Connection, Value) {
        let temp = tempfile::tempdir().expect("tempdir");
        let conn = Connection::open(temp.path().join("data.db")).expect("open database");
        conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
        persist_task_snapshot(&conn, &task, &temp.path().join("data.json"), None)
            .expect("initial save");
        let baseline = read_sqlite_snapshot(&conn).expect("baseline snapshot")["tasks"][0].clone();
        (temp, conn, baseline)
    }

    fn outside_write(
        conn: &Connection,
        temp: &tempfile::TempDir,
        at: &str,
        edit: impl Fn(&mut serde_json::Map<String, Value>),
    ) {
        let mut row = read_sqlite_snapshot(conn).expect("current snapshot")["tasks"][0].clone();
        edit(row.as_object_mut().expect("task object"));
        row["rev"] = serde_json::json!(entity_revision(&row) + 1);
        row["revBy"] = Value::String("local-api".to_string());
        row["updatedAt"] = Value::String(at.to_string());
        persist_task_snapshot(conn, &row, &temp.path().join("data.json"), None)
            .expect("outside save");
    }

    #[test]
    fn second_sync_save_of_a_run_keeps_an_outside_undo_made_after_the_first() {
        let (temp, mut conn, baseline) = stale_editor_save_fixture(0);
        outside_write(&conn, &temp, "2026-12-01T11:01:00Z", |task| {
            task.insert("status".to_string(), Value::String("done".to_string()));
            task.insert(
                "completedAt".to_string(),
                Value::String("2026-12-01T11:01:00Z".to_string()),
            );
        });
        let attempted = synced_row_from(&baseline, 2);
        let first = sync_save(&mut conn, &attempted, &baseline)["tasks"][0].clone();
        assert_eq!(first["status"], "done");
        outside_write(&conn, &temp, "2026-12-01T12:05:00Z", |task| {
            task.insert("status".to_string(), Value::String("next".to_string()));
            task.remove("completedAt");
        });

        let data = snapshot_with_task(&conn, &first);
        let second_baseline = serde_json::json!({
            "tasks": [attempted],
            "observedEntityIds": { "tasks": ["task-1"] }
        });
        let second =
            merge_json_to_sqlite(&mut conn, &data, Some(&second_baseline)).expect("second save");

        let task = &second["tasks"][0];
        assert_eq!(task["status"], "next");
        assert!(task.get("completedAt").map_or(true, Value::is_null));
        assert_eq!(task["title"], "Remote title");
    }

    #[test]
    fn sync_waiting_since_against_an_outside_status_change_keeps_the_revision_rule() {
        let (temp, conn, baseline) = sync_fixture_with(serde_json::json!({
            "id": "task-1", "title": "Original", "status": "waiting",
            "waitingSince": "2026-11-01T00:00:00Z", "rev": 1, "revBy": "desktop",
            "createdAt": "2026-12-01T10:00:00Z", "updatedAt": "2026-12-01T10:00:00Z"
        }));
        outside_write(&conn, &temp, "2026-12-01T11:01:00Z", |task| {
            task.insert("status".to_string(), Value::String("next".to_string()));
            task.remove("waitingSince");
        });
        let mut synced = synced_row_from(&baseline, 3);
        synced["waitingSince"] = Value::String("2026-12-01T11:30:00Z".to_string());

        assert_sync_save_keeps_the_revision_rule(&conn, &synced, &baseline);
    }

    #[test]
    fn sync_save_that_did_not_move_the_row_keeps_the_revision_rule() {
        let (_temp, conn, baseline) = stale_editor_save_fixture(1);
        let mut unstamped = baseline.clone();
        unstamped["title"] = Value::String("Attachment pass title".to_string());

        assert_sync_save_keeps_the_revision_rule(&conn, &unstamped, &baseline);
    }

    fn assert_removed_baseline_keeps_the_revision_rule(removed: &[(&str, &str)]) {
        let mut task = serde_json::json!({
            "id": "task-1", "title": "Original", "status": "next", "rev": 1, "revBy": "desktop",
            "createdAt": "2026-12-01T10:00:00Z", "updatedAt": "2026-12-01T10:00:00Z"
        });
        for (field, at) in removed {
            task[*field] = Value::String(at.to_string());
        }
        let (temp, conn, baseline) = sync_fixture_with(task);
        let restored_fields: Vec<String> =
            removed.iter().map(|(field, _)| field.to_string()).collect();
        outside_write(&conn, &temp, "2026-12-01T11:01:00Z", |task| {
            for field in &restored_fields {
                task.remove(field);
            }
            task.insert(
                "description".to_string(),
                Value::String("Outside notes".to_string()),
            );
        });
        let mut restored = synced_row_from(&baseline, 3);
        for field in &restored_fields {
            restored.as_object_mut().expect("task object").remove(field);
        }

        assert_sync_save_keeps_the_revision_rule(&conn, &restored, &baseline);
    }

    #[test]
    fn sync_save_over_a_deleted_baseline_keeps_the_revision_rule() {
        assert_removed_baseline_keeps_the_revision_rule(&[("deletedAt", "2026-12-01T09:00:00Z")]);
    }

    #[test]
    fn sync_save_over_a_purged_baseline_keeps_the_revision_rule() {
        assert_removed_baseline_keeps_the_revision_rule(&[
            ("deletedAt", "2026-12-01T09:00:00Z"),
            ("purgedAt", "2026-12-01T09:30:00Z"),
        ]);
    }

    #[test]
    fn incremental_equal_revision_winner_is_arrival_order_independent() {
        let temp = tempfile::tempdir().expect("tempdir");
        let task = |title: &str| {
            serde_json::json!({
                "id": "task-1", "title": title, "status": "next",
                "tags": [], "contexts": [], "rev": 3, "revBy": "writer-a",
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T12:00:00Z"
            })
        };
        let save_in_order = |db_name: &str, first: Value, second: Value| {
            let conn = Connection::open(temp.path().join(db_name)).expect("open database");
            conn.execute_batch(SQLITE_SCHEMA).expect("create schema");
            let data_path = temp.path().join(format!("{db_name}.json"));
            persist_task_snapshot(&conn, &first, &data_path, None).expect("first save");
            persist_task_snapshot(&conn, &second, &data_path, None).expect("second save")
        };

        let left = save_in_order("left.db", task("Alpha"), task("Zulu"));
        let right = save_in_order("right.db", task("Zulu"), task("Alpha"));
        assert_eq!(left["tasks"], right["tasks"]);
    }

    #[test]
    fn data_json_refresh_reloads_latest_sqlite_after_another_commit() {
        let temp = tempfile::tempdir().expect("tempdir");
        let db_path = temp.path().join("data.db");
        let mut first = Connection::open(&db_path).expect("open first connection");
        first.execute_batch(SQLITE_SCHEMA).expect("create schema");
        let mut second = Connection::open(&db_path).expect("open second connection");
        second
            .execute_batch(SQLITE_SCHEMA)
            .expect("configure second connection");
        let snapshot = |title: &str, rev: i64| {
            serde_json::json!({
                "tasks": [{
                    "id": "task-1", "title": title, "status": "next",
                    "tags": [], "contexts": [], "rev": rev,
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": format!("2026-07-31T1{}:00:00Z", rev)
                }],
                "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            })
        };
        migrate_json_to_sqlite(&mut first, &snapshot("First commit", 1)).expect("first commit");
        let stale = read_sqlite_snapshot(&first).expect("capture stale canonical");
        migrate_json_to_sqlite(&mut second, &snapshot("Later commit", 2)).expect("later commit");
        let data_path = temp.path().join("data.json");
        write_data_json_file(&data_path, &stale).expect("seed stale recovery copy");

        let refreshed = refresh_data_json_from_sqlite(&first, &data_path)
            .expect("refresh committed canonical data");

        let mirrored = read_json_with_retries(&data_path, 1).expect("read recovery copy");
        assert_eq!(mirrored, refreshed);
        assert_eq!(mirrored["tasks"][0]["title"], "Later commit");
        assert_eq!(mirrored["tasks"][0]["rev"], 2);
    }

    #[test]
    fn full_save_merge_and_exact_release_writer_during_slow_publication() {
        for exact in [false, true] {
            let temp = tempfile::tempdir().expect("tempdir");
            let db_path = temp.path().join("data.db");
            let mut first = Connection::open(&db_path).expect("first connection");
            first.execute_batch(SQLITE_SCHEMA).expect("first schema");
            let second = Connection::open(&db_path).expect("second connection");
            second.execute_batch(SQLITE_SCHEMA).expect("second schema");
            let initial = serde_json::json!({
                "tasks": [{
                    "id": "task-1", "title": "Initial", "status": "next",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-07-31T10:00:00Z",
                    "updatedAt": "2026-07-31T10:00:00Z"
                }],
                "projects": [], "areas": [], "sections": [], "people": [], "settings": {}
            });
            if exact {
                replace_json_in_sqlite(&mut first, &initial).expect("exact full save commit");
            } else {
                merge_json_to_sqlite(&mut first, &initial, None).expect("merge full save commit");
            }
            let (canonical, data_version) =
                stable_sqlite_snapshot_with_version(&first).expect("post-commit canonical");
            let data_path = temp.path().join("data.json");
            let publication_guard = data_json_publication_lock()
                .lock()
                .expect("hold slow publication gate");
            let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
            let publisher_barrier = barrier.clone();
            let publisher = std::thread::spawn(move || {
                publisher_barrier.wait();
                publish_task_data_json(&first, &data_path, canonical, data_version)
            });
            barrier.wait();

            let later = serde_json::json!({
                "id": "task-2", "title": "Concurrent", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-07-31T11:00:00Z",
                "updatedAt": "2026-07-31T11:00:00Z"
            });
            commit_task_snapshot(&second, &later, None)
                .expect("second writer commits while publication is blocked");
            drop(publication_guard);

            let published = publisher.join().expect("publisher thread");
            assert!(published["tasks"]
                .as_array()
                .expect("published tasks")
                .iter()
                .any(|task| task["id"] == "task-2"));
        }
    }

    #[test]
    fn archived_project_sections_preserve_child_restore_identity() {
        let at = "2026-09-01T00:00:00.000Z";
        let mut data = serde_json::json!({
            "tasks": [
                {"id":"cancelled","title":"C","status":"archived","cancelledAt":at,"projectId":"p","sectionId":"s","statusBeforeProjectArchive":"next","projectArchivedAt":at,"updatedAt":at,"rev":2},
                {"id":"completed","title":"D","status":"done","completedAt":at,"projectId":"p","sectionId":"s","statusBeforeProjectArchive":"next","projectArchivedAt":at,"updatedAt":at,"rev":2},
                {"id":"reference","title":"R","status":"reference","projectId":"p","sectionId":"s","updatedAt":at,"rev":1}
            ],
            "projects":[{"id":"p","status":"archived","cancelledAt":at}],
            "sections":[{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at,"updatedAt":at}],
            "areas":[], "people":[], "settings":{"deviceId":"audit"}
        });
        let before = data.clone();

        let issues = sanitize_dangling_container_references(&mut data);

        assert!(
            issues.is_empty(),
            "archive-owned section links are valid: {issues:?}"
        );
        assert_eq!(
            data, before,
            "valid links must not change revision or edit timestamp"
        );

        let settled = data.clone();
        assert!(sanitize_dangling_container_references(&mut data).is_empty());
        assert_eq!(data, settled, "a second sanitization must be a no-op");
    }

    #[test]
    fn archived_section_reference_exception_rejects_invalid_relationships() {
        let at = "2026-09-01T00:00:00.000Z";
        let fixtures = [
            (
                "non-archived project",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"reference","projectId":"p","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"active"}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                true,
            ),
            (
                "deleted archived project",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"reference","projectId":"p","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"archived","deletedAt":at}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                false,
            ),
            (
                "purged archived project",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"reference","projectId":"p","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"archived","purgedAt":at}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                false,
            ),
            (
                "deleted section without an archive marker",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"done","projectId":"p","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"archived"}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                true,
            ),
            (
                "cross-project link",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"archived","projectId":"q","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"archived"},{"id":"q","status":"archived"}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                true,
            ),
            (
                "actionable child",
                serde_json::json!({
                    "tasks": [{"id":"t","status":"next","projectId":"p","sectionId":"s","updatedAt":at,"rev":5}],
                    "projects": [{"id":"p","status":"archived"}],
                    "sections": [{"id":"s","projectId":"p","deletedAt":at,"projectArchivedAt":at}],
                    "areas":[], "people":[], "settings":{"deviceId":"audit"}
                }),
                true,
            ),
        ];

        for (label, mut data, keeps_project_link) in fixtures {
            let project_id = data["tasks"][0]["projectId"].clone();

            let issues = sanitize_dangling_container_references(&mut data);

            assert!(
                issues
                    .iter()
                    .any(|(kind, id, missing)| *kind == "task.sectionId"
                        && id == "t"
                        && missing == "s"),
                "{label} must remain repairable: {issues:?}"
            );
            assert!(data["tasks"][0].get("sectionId").is_none(), "{label}");
            if keeps_project_link {
                assert_eq!(data["tasks"][0]["projectId"], project_id, "{label}");
            } else {
                assert!(data["tasks"][0].get("projectId").is_none(), "{label}");
            }
            assert_eq!(data["tasks"][0]["rev"], 6, "{label}");
            assert_ne!(data["tasks"][0]["updatedAt"], at, "{label}");

            let settled = data.clone();
            assert!(sanitize_dangling_container_references(&mut data).is_empty());
            assert_eq!(data, settled, "{label} repair must be idempotent");
        }
    }

    #[test]
    fn archived_project_section_references_survive_sqlite_round_trip() {
        let at = "2026-09-01T00:00:00.000Z";
        let created_at = "2026-08-01T00:00:00.000Z";
        let input = serde_json::json!({
            "tasks": [
                {"id":"cancelled","title":"C","status":"archived","cancelledAt":at,"projectId":"p","sectionId":"s","statusBeforeProjectArchive":"next","projectArchivedAt":at,"tags":[],"contexts":[],"order":0,"createdAt":created_at,"updatedAt":at,"rev":2,"revBy":"audit"},
                {"id":"completed","title":"D","status":"done","completedAt":at,"projectId":"p","sectionId":"s","statusBeforeProjectArchive":"next","projectArchivedAt":at,"tags":[],"contexts":[],"order":1,"createdAt":created_at,"updatedAt":at,"rev":2,"revBy":"audit"},
                {"id":"reference","title":"R","status":"reference","projectId":"p","sectionId":"s","tags":[],"contexts":[],"order":2,"createdAt":created_at,"updatedAt":at,"rev":1,"revBy":"audit"}
            ],
            "projects":[{"id":"p","title":"P","status":"archived","cancelledAt":at,"color":"#000000","order":0,"tagIds":[],"createdAt":created_at,"updatedAt":at,"rev":2,"revBy":"audit"}],
            "sections":[{"id":"s","title":"S","projectId":"p","order":0,"deletedAt":at,"projectArchivedAt":at,"createdAt":created_at,"updatedAt":at,"rev":2,"revBy":"audit"}],
            "areas":[], "people":[], "settings":{"deviceId":"audit"}
        });
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");

        let first = replace_data_in_transaction(&conn, input.clone()).expect("first save");
        let reloaded = read_sqlite_data(&conn).expect("reload");

        for task in input["tasks"].as_array().expect("input tasks") {
            let id = task["id"].as_str().expect("task id");
            let stored = reloaded["tasks"]
                .as_array()
                .expect("stored tasks")
                .iter()
                .find(|candidate| candidate["id"] == id)
                .expect("stored task");
            assert_eq!(stored.get("sectionId"), task.get("sectionId"));
            assert_eq!(stored.get("updatedAt"), task.get("updatedAt"));
            assert_eq!(stored.get("rev"), task.get("rev"));
        }
        assert_eq!(reloaded, first, "the canonical save must reload unchanged");
        let section = &reloaded["sections"][0];
        assert_eq!(section["deletedAt"], at);
        assert_eq!(section["projectArchivedAt"], at);
        assert_eq!(section["updatedAt"], at);

        let second = replace_data_in_transaction(&conn, reloaded.clone()).expect("second save");
        assert_eq!(
            second, reloaded,
            "the second save must not stamp any entity"
        );
    }

    #[test]
    fn sanitize_dangling_container_references_nulls_and_reports_task_and_project_refs() {
        let mut data = serde_json::json!({
            "areas": [{ "id": "area-live" }],
            "projects": [
                { "id": "project-live" },
                {
                    "id": "project-dangling-area", "areaId": "area-missing",
                    "rev": 2, "revBy": "old-project-writer",
                    "updatedAt": "2026-07-01T00:00:00Z"
                }
            ],
            "tasks": [{
                "id": "task-1",
                "projectId": "project-missing",
                "sectionId": "section-missing",
                "areaId": "area-live",
                "rev": 3, "revBy": "old-task-writer",
                "updatedAt": "2026-07-01T00:00:00Z"
            }],
            "settings": { "deviceId": "repair-device" }
        });

        let issues = sanitize_dangling_container_references(&mut data);

        assert_eq!(
            data["projects"][1].get("areaId"),
            None,
            "dangling project.areaId should be nulled"
        );
        assert_eq!(data["tasks"][0].get("projectId"), None);
        assert_eq!(data["tasks"][0].get("sectionId"), None);
        assert_eq!(
            data["tasks"][0]["areaId"], "area-live",
            "a live areaId must survive untouched"
        );
        assert_eq!(data["projects"][1]["rev"], 3);
        assert_eq!(data["projects"][1]["revBy"], "repair-device");
        assert_ne!(data["projects"][1]["updatedAt"], "2026-07-01T00:00:00Z");
        assert_eq!(data["tasks"][0]["rev"], 4);
        assert_eq!(data["tasks"][0]["revBy"], "repair-device");
        assert_ne!(data["tasks"][0]["updatedAt"], "2026-07-01T00:00:00Z");

        let kinds: Vec<&str> = issues.iter().map(|(kind, _, _)| *kind).collect();
        assert!(kinds.contains(&"project.areaId"));
        assert!(kinds.contains(&"task.projectId"));
        assert!(kinds.contains(&"task.sectionId"));
        assert!(!kinds.contains(&"task.areaId"));

        let settled = data.clone();
        assert!(sanitize_dangling_container_references(&mut data).is_empty());
        assert_eq!(data, settled, "revision-stamped repairs are idempotent");
    }

    #[test]
    fn sanitize_dangling_container_references_tombstones_section_with_missing_project() {
        let mut data = serde_json::json!({
            "areas": [],
            "projects": [{ "id": "project-live" }],
            "sections": [
                { "id": "section-live", "projectId": "project-live" },
                {
                    "id": "section-orphan", "projectId": "project-missing",
                    "rev": 4, "revBy": "old-writer",
                    "createdAt": "2026-07-01T00:00:00Z",
                    "updatedAt": "2026-07-01T00:00:00Z"
                }
            ],
            "tasks": [],
            "settings": { "deviceId": "repair-device" }
        });

        let issues = sanitize_dangling_container_references(&mut data);

        let remaining_section_ids: Vec<&str> = data["sections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|section| section["id"].as_str().unwrap())
            .collect();
        assert_eq!(
            remaining_section_ids,
            vec!["section-live", "section-orphan"]
        );
        let orphan = data["sections"]
            .as_array()
            .expect("sections")
            .iter()
            .find(|section| section["id"] == "section-orphan")
            .expect("orphan tombstone");
        assert!(orphan.get("deletedAt").and_then(Value::as_str).is_some());
        assert_eq!(orphan["updatedAt"], orphan["deletedAt"]);
        assert_eq!(orphan["rev"], 5);
        assert_eq!(orphan["revBy"], "repair-device");
        assert!(issues
            .iter()
            .any(|(kind, id, missing)| *kind == "section.projectId"
                && id == "section-orphan"
                && missing == "project-missing"));

        let settled = data.clone();
        assert!(sanitize_dangling_container_references(&mut data).is_empty());
        assert_eq!(data, settled, "repair is idempotent");
    }

    #[test]
    fn exact_and_merge_clear_missing_container_refs_from_deleted_entities() {
        let deleted_at = "2026-08-01T00:00:00Z";
        let input = serde_json::json!({
            "tasks": [{
                "id": "task-deleted", "title": "Deleted task", "status": "next",
                "projectId": "project-missing", "sectionId": "section-missing",
                "areaId": "area-missing", "tags": [], "contexts": [],
                "deletedAt": deleted_at, "rev": 7, "revBy": "remote-a",
                "createdAt": "2026-07-01T00:00:00Z", "updatedAt": deleted_at
            }],
            "projects": [{
                "id": "project-deleted", "title": "Deleted project", "status": "active",
                "color": "#000000", "tagIds": [], "areaId": "area-missing",
                "deletedAt": deleted_at, "rev": 5, "revBy": "remote-a",
                "createdAt": "2026-07-01T00:00:00Z", "updatedAt": deleted_at
            }],
            "sections": [], "areas": [], "people": [],
            "settings": { "deviceId": "repair-device" }
        });

        for exact in [true, false] {
            let mut conn = Connection::open_in_memory().expect("database");
            conn.execute_batch(SQLITE_SCHEMA).expect("schema");
            let canonical = if exact {
                replace_json_in_sqlite(&mut conn, &input).expect("exact write")
            } else {
                merge_json_to_sqlite(&mut conn, &input, None).expect("merge write")
            };

            let project = &canonical["projects"][0];
            let task = &canonical["tasks"][0];
            assert!(project.get("areaId").is_none());
            assert!(task.get("projectId").is_none());
            assert!(task.get("sectionId").is_none());
            assert!(task.get("areaId").is_none());
            assert_eq!(
                project["rev"], 5,
                "repair must not revive the project tombstone"
            );
            assert_eq!(project["updatedAt"], deleted_at);
            assert_eq!(task["rev"], 7, "repair must not revive the task tombstone");
            assert_eq!(task["updatedAt"], deleted_at);
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .expect("foreign key check"),
                0
            );
        }
    }

    #[test]
    fn orphan_section_tombstone_survives_exact_and_merge_round_trips() {
        let mut conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let input = serde_json::json!({
            "tasks": [], "projects": [], "areas": [], "people": [],
            "sections": [{
                "id": "section-orphan", "projectId": "project-missing", "title": "Preserve me",
                "order": 0, "rev": 8, "revBy": "remote-a",
                "createdAt": "2026-07-01T00:00:00Z",
                "updatedAt": "2026-07-01T00:00:00Z"
            }],
            "settings": { "deviceId": "desktop-repair" }
        });

        let exact = replace_json_in_sqlite(&mut conn, &input).expect("exact repair");
        let repaired = exact["sections"].as_array().expect("sections");
        assert_eq!(repaired.len(), 1);
        assert_eq!(repaired[0]["id"], "section-orphan");
        assert!(repaired[0].get("deletedAt").is_some());
        assert_eq!(repaired[0]["rev"], 9);
        assert_eq!(repaired[0]["revBy"], "desktop-repair");
        assert_eq!(
            read_sqlite_data(&conn).expect("canonical read")["sections"],
            exact["sections"]
        );
        let first_sidecar_payload: String = conn
            .query_row(
                "SELECT data FROM orphan_section_tombstones WHERE id = 'section-orphan'",
                [],
                |row| row.get(0),
            )
            .expect("sidecar payload");

        let exact_again = replace_json_in_sqlite(&mut conn, &exact).expect("second exact write");
        assert_eq!(exact_again["sections"], exact["sections"]);
        let second_sidecar_payload: String = conn
            .query_row(
                "SELECT data FROM orphan_section_tombstones WHERE id = 'section-orphan'",
                [],
                |row| row.get(0),
            )
            .expect("stable sidecar payload");
        assert_eq!(second_sidecar_payload, first_sidecar_payload);
        let merged = merge_json_to_sqlite(&mut conn, &exact_again, None).expect("sync-style merge");
        assert_eq!(merged["sections"], exact["sections"]);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("foreign key check"),
            0
        );

        let mut cleaned = merged.clone();
        cleaned["sections"] = Value::Array(Vec::new());
        let cleaned = replace_json_in_sqlite(&mut conn, &cleaned).expect("retention cleanup write");
        assert!(cleaned["sections"].as_array().expect("sections").is_empty());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM orphan_section_tombstones", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("bounded sidecar"),
            0,
            "when canonical tombstone retention purges the section, the sidecar is purged transactionally"
        );

        replace_json_in_sqlite(&mut conn, &input).expect("reseed orphan tombstone");
        let live_winner = serde_json::json!({
            "tasks": [], "areas": [], "people": [],
            "projects": [{
                "id": "project-missing", "title": "Recovered project", "status": "active",
                "color": "#000000", "order": 0, "tagIds": [], "rev": 10, "revBy": "remote-b",
                "createdAt": "2026-07-01T00:00:00Z", "updatedAt": "2030-01-01T00:00:00Z"
            }],
            "sections": [{
                "id": "section-orphan", "projectId": "project-missing", "title": "Recovered section",
                "order": 0, "rev": 10, "revBy": "remote-b",
                "createdAt": "2026-07-01T00:00:00Z", "updatedAt": "2030-01-01T00:00:00Z"
            }],
            "settings": { "deviceId": "desktop-repair" }
        });
        let recovered = merge_json_to_sqlite(&mut conn, &live_winner, None)
            .expect("higher-revision live winner");
        assert_eq!(recovered["sections"].as_array().map(Vec::len), Some(1));
        assert_eq!(recovered["sections"][0]["title"], "Recovered section");
        assert!(recovered["sections"][0].get("deletedAt").is_none());
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM orphan_section_tombstones",
                [],
                |row| { row.get::<_, i64>(0) }
            )
            .expect("sidecar winner cleanup"),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sections WHERE id = 'section-orphan'",
                [],
                |row| { row.get::<_, i64>(0) }
            )
            .expect("live section row"),
            1
        );
    }

    #[test]
    fn exact_write_ignores_a_spoofed_orphan_section_marker() {
        let mut conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(SQLITE_SCHEMA).expect("schema");
        let input = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Keep organized", "status": "next",
                "projectId": "project-live", "sectionId": "section-live",
                "tags": [], "contexts": [], "rev": 1, "revBy": "remote-a",
                "createdAt": "2026-08-01T10:00:00Z",
                "updatedAt": "2026-08-01T10:00:00Z"
            }],
            "projects": [{
                "id": "project-live", "title": "Live", "status": "active",
                "color": "#000000", "tagIds": [], "rev": 1, "revBy": "remote-a",
                "createdAt": "2026-08-01T10:00:00Z",
                "updatedAt": "2026-08-01T10:00:00Z"
            }],
            "sections": [{
                "id": "section-live", "projectId": "project-live", "title": "Live section",
                "order": 0, "rev": 1, "revBy": "remote-a",
                "createdAt": "2026-08-01T10:00:00Z",
                "updatedAt": "2026-08-01T10:00:00Z",
                "_mindwtrOrphanSectionTombstone": true
            }],
            "areas": [], "people": [], "settings": { "deviceId": "desktop-a" }
        });

        let canonical = replace_json_in_sqlite(&mut conn, &input)
            .expect("an untrusted marker cannot divert a live section");

        assert_eq!(canonical["sections"].as_array().map(Vec::len), Some(1));
        assert_eq!(canonical["sections"][0]["id"], "section-live");
        assert!(canonical["sections"][0]
            .get("_mindwtrOrphanSectionTombstone")
            .is_none());
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sections WHERE id = 'section-live'",
                [],
                |row| { row.get::<_, i64>(0) }
            )
            .expect("primary section row"),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM orphan_section_tombstones",
                [],
                |row| { row.get::<_, i64>(0) }
            )
            .expect("sidecar count"),
            0
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("foreign key check"),
            0
        );
    }

    #[test]
    fn snapshot_merge_matches_shared_core_entity_arbitration_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/sync-entity-arbitration-parity.fixtures.json"
        ))
        .expect("valid entity arbitration parity fixture");
        assert_eq!(fixture.get("version").and_then(Value::as_u64), Some(2));
        let cases = fixture
            .get("cases")
            .and_then(Value::as_array)
            .expect("fixture cases");
        assert_eq!(cases.len(), 24, "fixture cardinality is pinned");

        let expected_category_counts = HashMap::from([
            ("backup-resurrection", 1),
            ("carried-revision", 2),
            ("comparable-signature-tie", 1),
            ("date-only-timestamp", 1),
            ("delete-live", 3),
            ("exact-signature-tie", 1),
            ("far-ahead", 2),
            ("future-clamping", 1),
            ("invalid-timestamp", 1),
            ("purged-at", 1),
            ("rev-by-both", 1),
            ("rev-by-missing", 1),
            ("revision-dominance", 1),
            ("revision-vs-delete-window", 2),
            ("revisionless-skew", 2),
            ("settled-row", 2),
            ("timestamp-offset-equivalence", 1),
        ]);
        let mut category_counts = HashMap::new();
        for test_case in cases {
            let category = test_case
                .get("category")
                .and_then(Value::as_str)
                .expect("fixture category");
            *category_counts.entry(category).or_insert(0) += 1;
        }
        assert_eq!(category_counts, expected_category_counts);

        let snapshot = |task: &Value| {
            serde_json::json!({
                "tasks": [task.clone()],
                "projects": [],
                "sections": [],
                "areas": [],
                "people": [],
                "settings": {}
            })
        };
        for test_case in cases {
            let name = test_case
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unnamed arbitration case");
            let now_iso = test_case
                .get("nowIso")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing nowIso for {name}"));
            let merge_now = parse_entity_timestamp(Some(&Value::String(now_iso.to_string())))
                .unwrap_or_else(|| panic!("invalid nowIso for {name}"));
            let left = test_case
                .get("left")
                .unwrap_or_else(|| panic!("missing left task for {name}"));
            let right = test_case
                .get("right")
                .unwrap_or_else(|| panic!("missing right task for {name}"));
            let expected = test_case
                .get("expected")
                .and_then(Value::as_object)
                .unwrap_or_else(|| panic!("missing expected result for {name}"));
            let expected_task = |direction: &str| {
                let side = expected
                    .get(direction)
                    .and_then(Value::as_str)
                    .unwrap_or_else(|| panic!("missing {direction} winner for {name}"));
                let mut task = match side {
                    "left" => left.clone(),
                    "right" => right.clone(),
                    _ => panic!("invalid {direction} winner for {name}"),
                };
                let settled_fields = expected
                    .get("settledFields")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                task.as_object_mut()
                    .expect("fixture task")
                    .extend(settled_fields);
                task
            };

            let forward =
                merge_data_snapshots_at(&snapshot(left), &snapshot(right), None, merge_now);
            let reverse =
                merge_data_snapshots_at(&snapshot(right), &snapshot(left), None, merge_now);
            assert_eq!(
                forward["tasks"][0],
                expected_task("forward"),
                "forward arbitration for {name}"
            );
            assert_eq!(
                reverse["tasks"][0],
                expected_task("reverse"),
                "reverse arbitration for {name}"
            );
            if expected
                .get("converges")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                assert_eq!(
                    forward["tasks"][0], reverse["tasks"][0],
                    "convergence for {name}"
                );
            }

            if test_case.get("category").and_then(Value::as_str) == Some("exact-signature-tie") {
                assert_eq!(left, right, "exact tie inputs for {name}");
                assert_eq!(
                    expected.get("forward").and_then(Value::as_str),
                    Some("right")
                );
                assert_eq!(
                    expected.get("reverse").and_then(Value::as_str),
                    Some("left")
                );
            }
        }
    }

    #[test]
    fn migrate_json_to_sqlite_succeeds_on_a_snapshot_with_a_dangling_project_reference() {
        let mut conn = Connection::open_in_memory().expect("should open in-memory db");
        conn.execute_batch(SQLITE_SCHEMA)
            .expect("should create schema");

        let data = serde_json::json!({
            "tasks": [{
                "id": "task-orphan",
                "title": "Orphaned task",
                "status": "next",
                "projectId": "project-does-not-exist",
                "tags": [],
                "contexts": [],
                "createdAt": "2026-07-30T00:00:00.000Z",
                "updatedAt": "2026-07-30T00:00:00.000Z"
            }],
            "projects": [],
            "areas": [],
            "sections": [],
            "people": [],
            "settings": {}
        });

        migrate_json_to_sqlite(&mut conn, &data)
            .expect("migration must not fail on a dangling container reference");
        let read = read_sqlite_data(&conn).expect("should read data");
        let task = read["tasks"]
            .as_array()
            .and_then(|tasks| tasks.first())
            .expect("task should exist");
        assert_eq!(task.get("projectId"), None);
    }

    #[test]
    fn snapshot_reader_rejects_invalid_paths_and_accepts_regular_snapshot() {
        let dir = tempfile::tempdir().expect("temporary snapshot directory");
        let name = "data.2026-07-31.snapshot.json";
        let path = dir.path().join(name);
        fs::write(&path, "{}").expect("write snapshot");
        assert_eq!(snapshot_file_path(dir.path(), name).unwrap(), path);

        for invalid in [
            "",
            "../data.2026-07-31.snapshot.json",
            "data.2026-07-31.snapshot.json/other",
            "data.2026-07-31.snapshot.json\\other",
            "/data.2026-07-31.snapshot.json",
            "other.json",
        ] {
            assert!(
                snapshot_file_path(dir.path(), invalid).is_err(),
                "accepted {invalid}"
            );
        }

        #[cfg(unix)]
        {
            let link = dir.path().join("data.link.snapshot.json");
            std::os::unix::fs::symlink(&path, &link).expect("create snapshot symlink");
            assert!(snapshot_file_path(dir.path(), "data.link.snapshot.json").is_err());
        }
    }

    #[test]
    fn snapshot_operation_lock_blocks_a_concurrent_holder() {
        let guard = lock_snapshot_operation().expect("first holder acquires");
        assert!(
            snapshot_operation_lock().try_lock().is_err(),
            "a second holder must not acquire while the first is still held"
        );
        drop(guard);
        assert!(
            snapshot_operation_lock().try_lock().is_ok(),
            "the lock must be free again once the first holder releases"
        );
    }
}

fn normalize_sync_value(value: Value) -> Value {
    if let Value::Object(mut map) = value {
        if !matches!(map.get("tasks"), Some(Value::Array(_))) {
            map.insert("tasks".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(map.get("projects"), Some(Value::Array(_))) {
            map.insert("projects".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(map.get("areas"), Some(Value::Array(_))) {
            map.insert("areas".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(map.get("sections"), Some(Value::Array(_))) {
            map.insert("sections".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(map.get("people"), Some(Value::Array(_))) {
            map.insert("people".to_string(), Value::Array(Vec::new()));
        }
        if !matches!(map.get("settings"), Some(Value::Object(_))) {
            map.insert("settings".to_string(), Value::Object(Map::new()));
        }
        return Value::Object(map);
    }
    serde_json::json!({
        "tasks": [],
        "projects": [],
        "areas": [],
        "sections": [],
        "people": [],
        "settings": {}
    })
}

pub(crate) fn read_json_with_retries_validated<Validate>(
    path: &Path,
    attempts: usize,
    validate: Validate,
) -> Result<Value, String>
where
    Validate: Fn(&Value) -> Result<(), String>,
{
    read_json_with_retries_decoded(
        path,
        attempts,
        |path| fs::read_to_string(path).map_err(|error| error.to_string()),
        validate,
    )
}

pub(crate) fn read_json_with_retries_decoded<Decode, Validate>(
    path: &Path,
    attempts: usize,
    decode: Decode,
    validate: Validate,
) -> Result<Value, String>
where
    Decode: Fn(&Path) -> Result<String, String>,
    Validate: Fn(&Value) -> Result<(), String>,
{
    let mut last_err: Option<String> = None;
    for attempt in 0..attempts {
        if is_icloud_evicted(path) {
            last_err = Some("File is iCloud-evicted (placeholder only)".to_string());
            if attempt + 1 < attempts {
                std::thread::sleep(Duration::from_millis(500));
            }
            continue;
        }

        match decode(path) {
            Ok(content) => match parse_json_relaxed(&content) {
                Ok(value) => match validate(&value) {
                    Ok(()) => return Ok(normalize_sync_value(value)),
                    Err(error) => last_err = Some(error),
                },
                Err(e) => last_err = Some(e.to_string()),
            },
            Err(e) => last_err = Some(e.to_string()),
        }

        if attempt + 1 < attempts {
            std::thread::sleep(Duration::from_millis(120 + (attempt as u64) * 80));
        }
    }
    Err(last_err.unwrap_or_else(|| "Failed to read sync file".to_string()))
}

pub(crate) fn read_json_with_retries(path: &Path, attempts: usize) -> Result<Value, String> {
    read_json_with_retries_validated(path, attempts, |_| Ok(()))
}
