use crate::config::read_config_for_update_without_password_store;
use crate::storage::{
    ensure_data_file, load_data_snapshot, mutate_project_rows_with_retries,
    mutate_task_rows_with_receipt_retries, mutate_task_rows_with_retries, ProjectMutationReadScope,
    ProjectMutationRows, TaskCreateReceipt, TaskMutationReadScope, PROJECT_MUTATION_NEXT_ORDER_KEY,
    TASK_MUTATION_FOCUSED_COUNT_KEY, TASK_MUTATION_PROJECT_NEXT_ORDERS_KEY,
};
use crate::{
    get_config_path, get_secrets_path, lock_config_read_modify_write, write_config_files,
    AppConfigToml,
};
use rand::RngCore;
use serde::Serialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::Emitter;
use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime};

const LOCAL_API_HOST: &str = "127.0.0.1";
pub(crate) const DEFAULT_LOCAL_API_PORT: u16 = 3456;
const MIN_LOCAL_API_PORT: u16 = 1024;
const MAX_LOCAL_API_PORT: u16 = u16::MAX;
const REQUEST_HEADER_LIMIT_BYTES: usize = 16 * 1024;
const REQUEST_BODY_LIMIT_BYTES: usize = 1_000_000;

const MAX_LOCAL_API_CONNECTIONS: usize = 32;

const REQUEST_DEADLINE: Duration = Duration::from_secs(10);
const LOCAL_API_TOKEN_BYTES: usize = 32;
const LOCAL_API_REV_BY: &str = "desktop-local-api";
const LOCAL_API_WRITER_LABEL: &str = "local-api";
static LOCAL_API_WRITER_LOGGED: std::sync::Once = std::sync::Once::new();
const LOCAL_API_DATA_CHANGED_EVENT: &str = "local-api-data-changed";
const MAX_SYNC_REVISION: i64 = 2_147_483_647;
const MAX_TASK_TITLE_LENGTH: usize = 500;
const MAX_AREA_NAME_LENGTH: usize = 200;
const MAX_TASK_TOKEN_LENGTH: usize = MAX_TASK_TITLE_LENGTH;
const DEFAULT_PROJECT_COLOR: &str = "#94a3b8";
const RECURRENCE_REQUIRES_APP: &str = "recurrence_requires_app";

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalApiServerStatus {
    enabled: bool,
    running: bool,
    port: u16,
    url: Option<String>,
    token: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone)]
struct LocalApiConfig {
    enabled: bool,
    port: u16,
    token: Option<String>,
}

impl Default for LocalApiConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_LOCAL_API_PORT,
            token: None,
        }
    }
}

pub(crate) struct LocalApiHandle {
    pub(crate) port: u16,
    shutdown: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl LocalApiHandle {
    #[cfg(test)]
    pub(crate) fn test_access(&self, allow_write: bool) -> LocalApiAccess {
        LocalApiAccess {
            allow_write,
            shutdown: self.shutdown.clone(),
        }
    }

    pub(crate) fn is_running(&self) -> bool {
        !self.shutdown.load(Ordering::SeqCst)
            && self.join.as_ref().is_some_and(|join| !join.is_finished())
    }
}

impl Drop for LocalApiHandle {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let deadline = Instant::now() + Duration::from_secs(6);
            while !join.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
            if join.is_finished() {
                let _ = join.join();
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct LocalApiAccess {
    pub(crate) allow_write: bool,
    pub(crate) shutdown: Arc<AtomicBool>,
}

impl LocalApiAccess {
    pub(crate) fn ensure_active(&self) -> Result<(), String> {
        if self.shutdown.load(Ordering::SeqCst) {
            return Err("Local API server is stopped".to_string());
        }
        Ok(())
    }

    pub(crate) fn ensure_write(&self) -> Result<(), String> {
        self.ensure_active()?;
        if !self.allow_write {
            return Err("Local API is read-only".to_string());
        }
        Ok(())
    }

    fn lock_write<'a>(
        &self,
        write_lock: &'a Mutex<()>,
    ) -> Result<std::sync::MutexGuard<'a, ()>, String> {
        let guard = lock_recovering(write_lock);

        self.ensure_write()?;
        Ok(guard)
    }
}

#[derive(Default)]
struct LocalApiRuntime {
    handle: Option<LocalApiHandle>,
    last_error: Option<String>,
}

#[derive(Default)]
pub(crate) struct LocalApiServerState {
    inner: Mutex<LocalApiRuntime>,
    write_lock: Arc<Mutex<()>>,
}

fn lock_recovering<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug)]
pub(crate) struct ApiRequest {
    pub(crate) method: String,
    pub(crate) path: String,
    pub(crate) query: HashMap<String, String>,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) body: Vec<u8>,
}

#[derive(Debug)]
pub(crate) struct ApiResponse {
    pub(crate) status: u16,
    pub(crate) body: Value,
    pub(crate) etag: Option<String>,
}

impl ApiResponse {
    pub(crate) fn ok(body: Value) -> Self {
        Self {
            status: 200,
            body,
            etag: None,
        }
    }

    pub(crate) fn error(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            body: json!({ "error": message.into() }),
            etag: None,
        }
    }
}

pub(crate) fn now_iso() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

pub(crate) fn generate_uuid_v4() -> String {
    let mut bytes = [0_u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15],
    )
}

fn generate_local_api_token() -> String {
    let mut bytes = [0_u8; LOCAL_API_TOKEN_BYTES];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn normalize_local_api_port(port: Option<u16>) -> Result<u16, String> {
    let port = port.unwrap_or(DEFAULT_LOCAL_API_PORT);
    if !(MIN_LOCAL_API_PORT..=MAX_LOCAL_API_PORT).contains(&port) {
        return Err(format!(
            "Local API port must be between {} and {}.",
            MIN_LOCAL_API_PORT, MAX_LOCAL_API_PORT
        ));
    }
    Ok(port)
}

fn parse_bool_setting(value: Option<&String>) -> bool {
    value
        .map(|raw| raw.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

fn normalize_local_api_token(value: Option<&String>) -> Option<String> {
    value
        .map(|raw| raw.trim().to_string())
        .filter(|raw| !raw.is_empty())
}

fn read_local_api_config(app: &tauri::AppHandle) -> Result<LocalApiConfig, String> {
    let config = read_config_for_update_without_password_store(app)?;
    let port = config
        .local_api_port
        .as_deref()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .and_then(|value| normalize_local_api_port(Some(value)).ok())
        .unwrap_or(DEFAULT_LOCAL_API_PORT);
    Ok(LocalApiConfig {
        enabled: parse_bool_setting(config.local_api_enabled.as_ref()),
        port,
        token: normalize_local_api_token(config.local_api_token.as_ref()),
    })
}

fn write_local_api_config(app: &tauri::AppHandle, next: LocalApiConfig) -> Result<(), String> {
    let _config_guard = lock_config_read_modify_write()?;
    let mut config: AppConfigToml = read_config_for_update_without_password_store(app)?;
    config.local_api_enabled = Some(if next.enabled { "true" } else { "false" }.to_string());
    config.local_api_port = Some(next.port.to_string());
    config.local_api_token = next.token;
    write_config_files(&get_config_path(app), &get_secrets_path(app), &config)
}

fn ensure_local_api_token(
    app: &tauri::AppHandle,
    mut config: LocalApiConfig,
    required: bool,
) -> Result<LocalApiConfig, String> {
    if required && config.token.is_none() {
        config.token = Some(generate_local_api_token());
        write_local_api_config(app, config.clone())?;
    }
    Ok(config)
}

fn status_from_runtime(config: LocalApiConfig, runtime: &LocalApiRuntime) -> LocalApiServerStatus {
    let running_port = runtime.handle.as_ref().map(|handle| handle.port);
    let port = running_port.unwrap_or(config.port);
    LocalApiServerStatus {
        enabled: config.enabled,
        running: running_port.is_some(),
        port,
        url: running_port.map(|value| format!("http://{}:{}", LOCAL_API_HOST, value)),
        token: config.enabled.then(|| config.token.clone()).flatten(),
        error: runtime.last_error.clone(),
    }
}

fn stop_runtime(runtime: &mut LocalApiRuntime) {
    drop(runtime.handle.take());
}

pub(crate) fn start_mcp_listener(
    app: tauri::AppHandle,
    state: &LocalApiServerState,
    port: u16,
    token: String,
    permissions: crate::mcp_server::McpPermissions,
) -> Result<LocalApiHandle, String> {
    start_runtime_with_access(
        app,
        port,
        token,
        state.write_lock.clone(),
        permissions.any_write(),
        Some(permissions),
    )
}

fn start_runtime(
    app: tauri::AppHandle,
    port: u16,
    token: String,
    write_lock: Arc<Mutex<()>>,
) -> Result<LocalApiHandle, String> {
    start_runtime_with_access(app, port, token, write_lock, true, None)
}

fn start_runtime_with_access(
    app: tauri::AppHandle,
    port: u16,
    token: String,
    write_lock: Arc<Mutex<()>>,
    allow_write: bool,
    mcp_permissions: Option<crate::mcp_server::McpPermissions>,
) -> Result<LocalApiHandle, String> {
    ensure_data_file(&app)?;
    start_http_listener(port, allow_write, move |access, port, request| {
        dispatch_local_request(
            &token,
            access,
            mcp_permissions,
            port,
            request,
            |operation| execute_operation(&app, &write_lock, access, operation),
            || notify_main_window_of_local_api_write(&app),
        )
    })
}

fn dispatch_local_request(
    token: &str,
    access: &LocalApiAccess,
    mcp_permissions: Option<crate::mcp_server::McpPermissions>,
    port: u16,
    request: ApiRequest,
    execute: impl Fn(LocalOperation) -> Result<Value, String>,
    notify_write: impl Fn(),
) -> ApiResponse {
    let execute_and_notify = |operation: LocalOperation| {
        let writes = operation.writes();
        let result = execute(operation);
        if writes && result.is_ok() {
            notify_write();
        }
        result
    };
    match mcp_permissions {
        Some(permissions) => crate::mcp_server::handle_mcp_request(
            token,
            access,
            permissions,
            port,
            request,
            execute_and_notify,
        ),
        None => handle_api_operation(token, access, request, execute_and_notify),
    }
}

fn notify_main_window_of_local_api_write(app: &tauri::AppHandle) {
    if let Err(error) = app.emit_to("main", LOCAL_API_DATA_CHANGED_EVENT, ()) {
        log::warn!("Local API write notification failed: {error}");
    }
}

pub(crate) fn start_http_listener(
    port: u16,
    allow_write: bool,
    handler: impl Fn(&LocalApiAccess, u16, ApiRequest) -> ApiResponse + Send + Sync + 'static,
) -> Result<LocalApiHandle, String> {
    let listener = TcpListener::bind((LOCAL_API_HOST, port)).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AddrInUse {
            "port_in_use".to_string()
        } else {
            "start_failed".to_string()
        }
    })?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Failed to configure local API server: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|_| "Failed to locate local API listener".to_string())?
        .port();

    let shutdown = Arc::new(AtomicBool::new(false));
    let thread_shutdown = shutdown.clone();
    let access = LocalApiAccess {
        allow_write,
        shutdown: shutdown.clone(),
    };
    let handler = Arc::new(handler);
    let active_connections = Arc::new(AtomicUsize::new(0));
    let join = thread::spawn(move || {
        while !thread_shutdown.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let Some(stream) = accept_or_reject(stream, &active_connections) else {
                        continue;
                    };
                    let handler = handler.clone();
                    let active_connections = active_connections.clone();
                    let access = access.clone();
                    thread::spawn(move || {
                        let _slot_guard = ConnectionSlotGuard(active_connections);
                        handle_connection(&access, port, &*handler, stream);
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(_) => {
                    log::warn!("Local HTTP listener accept failed");
                    thread::sleep(Duration::from_millis(100));
                }
            }
        }
    });

    Ok(LocalApiHandle {
        port,
        shutdown,
        join: Some(join),
    })
}

pub(crate) fn start_configured_local_api_server(
    app: &tauri::AppHandle,
    state: &LocalApiServerState,
) {
    let Ok(config) = read_local_api_config(app) else {
        return;
    };
    if !config.enabled {
        return;
    }
    let config = match ensure_local_api_token(app, config, true) {
        Ok(config) => config,
        Err(error) => {
            log::warn!("Failed to prepare local API token: {error}");
            return;
        }
    };

    let mut runtime = lock_recovering(&state.inner);
    if runtime.handle.is_some() {
        return;
    }
    let Some(token) = config.token.clone() else {
        runtime.last_error = Some("Local API token is not configured".to_string());
        return;
    };
    match start_runtime(app.clone(), config.port, token, state.write_lock.clone()) {
        Ok(handle) => {
            runtime.handle = Some(handle);
            runtime.last_error = None;
        }
        Err(error) => {
            log::warn!("{error}");
            runtime.last_error = Some(error);
        }
    }
}

#[tauri::command(async)]
pub(crate) fn get_local_api_server_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalApiServerState>,
) -> Result<LocalApiServerStatus, String> {
    let config = read_local_api_config(&app)?;
    let config = ensure_local_api_token(&app, config.clone(), config.enabled)?;
    let runtime = lock_recovering(&state.inner);
    Ok(status_from_runtime(config, &runtime))
}

#[tauri::command(async)]
pub(crate) fn set_local_api_server_config(
    app: tauri::AppHandle,
    state: tauri::State<'_, LocalApiServerState>,
    enabled: bool,
    port: Option<u16>,
) -> Result<LocalApiServerStatus, String> {
    let port = normalize_local_api_port(port)?;
    let current_config = ensure_local_api_token(&app, read_local_api_config(&app)?, enabled)?;
    let token = current_config.token.clone();
    let mut runtime = lock_recovering(&state.inner);

    if enabled {
        let token_for_runtime = token
            .clone()
            .ok_or_else(|| "Local API token is not configured".to_string())?;
        if runtime.handle.as_ref().map(|handle| handle.port) != Some(port) {
            stop_runtime(&mut runtime);
            match start_runtime(
                app.clone(),
                port,
                token_for_runtime.clone(),
                state.write_lock.clone(),
            ) {
                Ok(handle) => {
                    runtime.handle = Some(handle);
                    runtime.last_error = None;
                }
                Err(error) => {
                    runtime.last_error = Some(error.clone());
                    let _ = write_local_api_config(
                        &app,
                        LocalApiConfig {
                            enabled: false,
                            port,
                            token: token.clone(),
                        },
                    );
                    return Ok(status_from_runtime(
                        LocalApiConfig {
                            enabled: false,
                            port,
                            token,
                        },
                        &runtime,
                    ));
                }
            }
        }
    } else {
        stop_runtime(&mut runtime);
        runtime.last_error = None;
    }

    let config = LocalApiConfig {
        enabled,
        port,
        token,
    };
    write_local_api_config(&app, config.clone())?;
    Ok(status_from_runtime(config, &runtime))
}

struct ConnectionSlotGuard(Arc<AtomicUsize>);

impl Drop for ConnectionSlotGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn accept_or_reject(
    mut stream: TcpStream,
    active_connections: &Arc<AtomicUsize>,
) -> Option<TcpStream> {
    if active_connections.load(Ordering::SeqCst) >= MAX_LOCAL_API_CONNECTIONS {
        let _ = write_response(
            &mut stream,
            ApiResponse::error(503, "Local API server is busy"),
        );
        return None;
    }
    active_connections.fetch_add(1, Ordering::SeqCst);
    Some(stream)
}

fn handle_connection(
    access: &LocalApiAccess,
    port: u16,
    handler: &impl Fn(&LocalApiAccess, u16, ApiRequest) -> ApiResponse,
    mut stream: TcpStream,
) {
    if let Err(error) = stream.set_nonblocking(false) {
        log::warn!(
            "Local HTTP connection setup failed stage=blocking errorKind={:?}",
            error.kind()
        );
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let deadline = Instant::now() + REQUEST_DEADLINE;
    let response = match read_request(&mut stream, deadline) {
        Ok(Some(request)) => handler(access, port, request),
        Ok(None) => return,
        Err(_) => ApiResponse::error(400, "Invalid HTTP request"),
    };
    let _ = write_response(&mut stream, response);
}

fn read_request(stream: &mut impl Read, deadline: Instant) -> Result<Option<ApiRequest>, String> {
    let mut buffer: Vec<u8> = Vec::new();
    let mut temp = [0_u8; 1024];
    let header_end = loop {
        if Instant::now() > deadline {
            return Err("Request timed out".to_string());
        }
        let read = stream.read(&mut temp).map_err(|e| e.to_string())?;
        if read == 0 {
            if buffer.is_empty() {
                return Ok(None);
            }
            return Err("Incomplete HTTP request".to_string());
        }
        buffer.extend_from_slice(&temp[..read]);
        if buffer.len() > REQUEST_HEADER_LIMIT_BYTES + REQUEST_BODY_LIMIT_BYTES {
            return Err("Request too large".to_string());
        }
        if let Some(index) = find_header_end(&buffer) {
            break index;
        }
        if buffer.len() > REQUEST_HEADER_LIMIT_BYTES {
            return Err("Request headers too large".to_string());
        }
    };

    if header_end > REQUEST_HEADER_LIMIT_BYTES {
        return Err("Request headers too large".into());
    }
    let header_bytes = &buffer[..header_end];
    let header_text = std::str::from_utf8(header_bytes)
        .map_err(|_| "Invalid HTTP header encoding".to_string())?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| "Missing HTTP request line".to_string())?;
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts
        .next()
        .ok_or_else(|| "Missing HTTP method".to_string())?
        .to_ascii_uppercase();
    let target = request_parts
        .next()
        .ok_or_else(|| "Missing HTTP target".to_string())?;
    if !matches!(request_parts.next(), Some("HTTP/1.0" | "HTTP/1.1"))
        || request_parts.next().is_some()
        || !target.starts_with('/')
    {
        return Err("Invalid HTTP request line".into());
    }
    let (path, query) = parse_request_target(target);

    let mut content_length = 0_usize;
    let mut headers = HashMap::new();
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return Err("Invalid HTTP header".into());
        };
        let header_name = name.trim().to_ascii_lowercase();
        let header_value = value.trim().to_string();
        if header_name == "content-length" {
            content_length = value
                .trim()
                .parse::<usize>()
                .map_err(|_| "Invalid Content-Length".to_string())?;
        }
        if header_name == "transfer-encoding" || headers.insert(header_name, header_value).is_some()
        {
            return Err("Unsupported duplicate or transfer-encoded header".into());
        }
    }
    if content_length > REQUEST_BODY_LIMIT_BYTES {
        return Err("Request body too large".to_string());
    }

    let body_start = header_end + 4;
    while buffer.len().saturating_sub(body_start) < content_length {
        if Instant::now() > deadline {
            return Err("Request timed out".to_string());
        }
        let read = stream.read(&mut temp).map_err(|e| e.to_string())?;
        if read == 0 {
            return Err("Incomplete HTTP request body".to_string());
        }
        buffer.extend_from_slice(&temp[..read]);
    }
    let body = buffer[body_start..body_start + content_length].to_vec();

    Ok(Some(ApiRequest {
        method,
        path,
        query,
        headers,
        body,
    }))
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

fn parse_request_target(target: &str) -> (String, HashMap<String, String>) {
    let (path_raw, query_raw) = target.split_once('?').unwrap_or((target, ""));
    let path = percent_decode(path_raw).unwrap_or_else(|| path_raw.to_string());
    let mut query = HashMap::new();
    for pair in query_raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(key).unwrap_or_else(|| key.to_string());
        let value = percent_decode(value).unwrap_or_else(|| value.to_string());
        query.insert(key, value);
    }
    (path, query)
}

fn write_response(stream: &mut TcpStream, response: ApiResponse) -> Result<(), String> {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let raw = http_response(&response);
    stream.write_all(raw.as_bytes()).map_err(|error| {
        log::warn!(
            "Local HTTP response write failed errorKind={:?}",
            error.kind()
        );
        error.to_string()
    })?;
    if raw.len() >= 256 * 1024 {
        log::info!(
            "Local HTTP large response completed outcome=complete bytes={}",
            raw.len()
        );
    }
    Ok(())
}

fn http_response(response: &ApiResponse) -> String {
    let etag = response
        .etag
        .clone()
        .or_else(|| {
            response
                .body
                .get("version")
                .and_then(Value::as_str)
                .filter(|version| valid_task_version(version))
                .map(str::to_string)
        })
        .map(|version| format!("ETag: \"{version}\"\r\n"))
        .unwrap_or_default();
    let cache_control = if response.etag.is_some() {
        "Cache-Control: private, no-cache\r\n"
    } else {
        ""
    };
    if response.status == 304 {
        return format!(
            "HTTP/1.1 304 Not Modified\r\n{etag}{cache_control}Connection: close\r\n\r\n"
        );
    }
    let status_text = match response.status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        406 => "Not Acceptable",
        415 => "Unsupported Media Type",
        503 => "Service Unavailable",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        412 => "Precondition Failed",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        _ => "OK",
    };
    let body = if response.status == 202 {
        String::new()
    } else {
        serialized_json_body(&response.body)
    };
    format!(
        "HTTP/1.1 {} {}\r\n{etag}{cache_control}Content-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        response.status,
        status_text,
        body.len(),
        body,
    )
}

fn serialized_json_body(body: &Value) -> String {
    serde_json::to_string_pretty(body).unwrap_or_else(|_| "{}".to_string())
}

fn handle_api_operation(
    token: &str,
    access: &LocalApiAccess,
    request: ApiRequest,
    execute: impl FnOnce(LocalOperation) -> Result<Value, String>,
) -> ApiResponse {
    if let Some(response) = authorize_api_request(&request, token, access) {
        return response;
    }

    match route_api_operation(request, |operation| {
        execute(operation.bind_credential(token))
    }) {
        Ok(response) => response,
        Err(error) => api_error_response(error),
    }
}

fn authorize_api_request(
    request: &ApiRequest,
    token: &str,
    access: &LocalApiAccess,
) -> Option<ApiResponse> {
    if let Err(error) = access.ensure_active() {
        return Some(api_error_response(error));
    }
    if request.method == "OPTIONS" {
        return Some(ApiResponse::ok(json!({ "ok": true })));
    }
    if !is_request_authorized(&request, token) {
        return Some(ApiResponse::error(401, "Unauthorized"));
    }
    if request.method != "GET" {
        if let Err(error) = access.ensure_write() {
            return Some(api_error_response(error));
        }
    }
    None
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .fold(0u8, |diff, (x, y)| diff | (x ^ y))
        == 0
}

pub(crate) fn is_request_authorized(request: &ApiRequest, token: &str) -> bool {
    let expected_digest = Sha256::digest(token.as_bytes());
    let actual_digest = request.headers.get("authorization").and_then(|header| {
        let mut parts = header.split_whitespace();
        if !parts.next()?.eq_ignore_ascii_case("Bearer") {
            return None;
        }
        let credential = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Sha256::digest(credential.as_bytes()))
    });
    match actual_digest {
        Some(actual_digest) => constant_time_eq(&actual_digest, &expected_digest),
        None => false,
    }
}

pub(crate) fn api_error_response(error: String) -> ApiResponse {
    if let Some((status, message)) = match error.as_str() {
        "section_name_conflict" => Some((409, "Another section in this project has that title")),
        "task_version_conflict" => Some((412, "Task version does not match")),
        "idempotency_conflict" => Some((
            409,
            "Idempotency token was already used with a different request",
        )),
        "idempotency_capacity" => Some((
            409,
            "Idempotency receipt capacity reached; retry after receipts expire",
        )),
        _ => None,
    } {
        return ApiResponse {
            status,
            body: json!({"error": message, "code": error}),
            etag: None,
        };
    }
    if let Some(message) = crate::agent_file_attachment::refusal_message(&error) {
        return ApiResponse {
            status: 400,
            body: json!({"error": message, "code": error}),
            etag: None,
        };
    }
    if error == RECURRENCE_REQUIRES_APP {
        return recurrence_app_refusal_response();
    }
    if matches!(
        error.as_str(),
        "Local API is read-only" | "Local API server is stopped"
    ) {
        return ApiResponse::error(403, error);
    }
    if matches!(
        error.as_str(),
        "Task not found" | "Project not found" | "Area not found" | "Section not found"
    ) {
        return ApiResponse::error(404, error);
    }
    if error.starts_with("Task status conflict:")
        || error.starts_with("Task relative start conflict:")
        || error.starts_with("Project update conflict:")
        || error.starts_with("Area update conflict:")
        || error.starts_with("Focus limit of ")
    {
        return ApiResponse::error(409, error);
    }
    if error.starts_with("Invalid ")
        || error.starts_with("Unsupported ")
        || error.starts_with("Task title")
        || error.starts_with("Project title")
        || error.starts_with("Request ")
    {
        return ApiResponse::error(400, error);
    }
    ApiResponse::error(500, error)
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum TaskMatchCondition {
    Exists,
    Versions(Vec<String>),
}

fn canonical_json(value: &Value) -> Value {
    match value {
        Value::Object(object) => {
            let mut fields = object.iter().collect::<Vec<_>>();
            fields.sort_unstable_by(|left, right| left.0.cmp(right.0));
            Value::Object(
                fields
                    .into_iter()
                    .map(|(name, value)| (name.clone(), canonical_json(value)))
                    .collect(),
            )
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical_json).collect()),
        _ => value.clone(),
    }
}

fn json_digest(value: &Value) -> String {
    format!(
        "{:x}",
        Sha256::digest(canonical_json(value).to_string().as_bytes())
    )
}

pub(crate) fn task_version(task: &Value) -> String {
    format!("sha256-{}", json_digest(task))
}

pub(crate) fn valid_task_version(version: &str) -> bool {
    version.strip_prefix("sha256-").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    })
}

pub(crate) fn task_response(task: Value) -> Value {
    json!({"version": task_version(&task), "task": task})
}

fn task_list_response(tasks: Vec<Value>) -> Value {
    let versions = tasks
        .iter()
        .filter_map(|task| {
            task.get("id")
                .and_then(Value::as_str)
                .map(|id| (id.to_string(), Value::String(task_version(task))))
        })
        .collect::<Map<_, _>>();
    json!({"tasks": tasks, "versions": versions})
}

fn health_response() -> Value {
    json!({"ok": true, "apiVersion": 2, "capabilities": {
        "taskListVersions": true,
        "conditionalTaskPatch": true,
        "idempotentTaskCreate": true,
        "conditionalTaskActions": true,
        "conditionalTaskListGet": true,
        "referenceLists": true,
        "ordinaryTaskReopen": true,
        "sectionCreate": true,
        "sectionRename": true,
        "areaCreate": true
    }})
}

pub(crate) fn valid_task_response(response: &Value) -> bool {
    let Some(task) = response.get("task").filter(|task| task.is_object()) else {
        return false;
    };
    ["id", "title", "status", "createdAt", "updatedAt", "revBy"]
        .iter()
        .all(|field| {
            task.get(*field)
                .and_then(Value::as_str)
                .is_some_and(|value| !value.is_empty())
        })
        && task
            .get("rev")
            .and_then(Value::as_i64)
            .is_some_and(|rev| rev > 0)
        && response.get("version").and_then(Value::as_str) == Some(task_version(task).as_str())
}

pub(crate) fn create_receipt(token: &str, payload: &Value) -> Result<TaskCreateReceipt, String> {
    if token.is_empty()
        || token.len() > 128
        || !token.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
    {
        return Err("Invalid Idempotency-Key; expected 1..128 visible ASCII characters".into());
    }
    Ok(TaskCreateReceipt {
        credential_digest: None,
        request_token: token.into(),
        fingerprint: json_digest(payload),
    })
}

fn parse_if_match(header: &str) -> Result<TaskMatchCondition, String> {
    let invalid = || "Invalid If-Match header".to_string();
    let header = header.trim_matches([' ', '\t']);
    if header == "*" {
        return Ok(TaskMatchCondition::Exists);
    }
    let mut remaining = header;
    let mut versions = Vec::new();
    loop {
        let weak = remaining.starts_with("W/");
        if weak {
            remaining = &remaining[2..];
        }
        remaining = remaining.strip_prefix('"').ok_or_else(invalid)?;
        let end = remaining.find('"').ok_or_else(invalid)?;
        let opaque = &remaining[..end];
        if !opaque
            .bytes()
            .all(|byte| byte == 0x21 || (0x23..=0x7e).contains(&byte))
        {
            return Err(invalid());
        }
        if !weak {
            versions.push(opaque.to_string());
        }
        remaining = remaining[end + 1..].trim_start_matches([' ', '\t']);
        if remaining.is_empty() {
            break;
        }
        remaining = remaining
            .strip_prefix(',')
            .ok_or_else(invalid)?
            .trim_start_matches([' ', '\t']);
    }
    Ok(TaskMatchCondition::Versions(versions))
}

fn ensure_task_version(
    data: &Value,
    id: &str,
    condition: &TaskMatchCondition,
) -> Result<(), String> {
    let task = find_task(data, id).ok_or("task_version_conflict")?;
    if matches!(condition, TaskMatchCondition::Versions(versions) if !versions.contains(&task_version(&task)))
    {
        return Err("task_version_conflict".into());
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SectionTarget {
    Project(String),
    Section(String),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum LocalOperation {
    WriteSection {
        target: SectionTarget,
        title: String,
    },
    Health,
    ListTasks(HashMap<String, String>),
    QueryTasks(Map<String, Value>),
    ListProjects,
    GetProject(String),
    CreateProject(Map<String, Value>),
    PatchProject {
        id: String,
        body: Map<String, Value>,
    },
    ProjectLifecycle {
        id: String,
        restore: bool,
    },
    ListAreas,
    CreateArea {
        name: String,
        props: Map<String, Value>,
    },
    ReopenTask {
        id: String,
        status: String,
        condition: Option<TaskMatchCondition>,
    },
    ListSections {
        project_id: Option<String>,
        include_deleted: bool,
    },
    ListPeople {
        include_deleted: bool,
    },
    GetArea(String),
    PatchArea {
        id: String,
        body: Map<String, Value>,
    },
    Search(String),
    GetTask(String),
    CreateTask(Map<String, Value>),
    CreateTaskWithReceipt {
        body: Map<String, Value>,
        receipt: TaskCreateReceipt,
    },
    AttachFile {
        id: String,
        version: String,
        path: String,
    },
    ConditionalPatchTask {
        id: String,
        body: Map<String, Value>,
        condition: TaskMatchCondition,
    },
    PatchTask {
        id: String,
        body: Map<String, Value>,
    },
    DeleteTask(String),
    TaskAction {
        id: String,
        action: String,
        condition: Option<TaskMatchCondition>,
    },
}

impl LocalOperation {
    pub(crate) fn bind_credential(mut self, credential: &str) -> Self {
        if let Self::CreateTaskWithReceipt { receipt, .. } = &mut self {
            receipt.credential_digest =
                Some(format!("{:x}", Sha256::digest(credential.as_bytes())));
        }
        self
    }

    pub(crate) fn writes(&self) -> bool {
        matches!(
            self,
            Self::CreateProject(_)
                | Self::CreateArea { .. }
                | Self::WriteSection { .. }
                | Self::ReopenTask { .. }
                | Self::PatchProject { .. }
                | Self::PatchArea { .. }
                | Self::ProjectLifecycle { .. }
                | Self::CreateTask(_)
                | Self::CreateTaskWithReceipt { .. }
                | Self::AttachFile { .. }
                | Self::ConditionalPatchTask { .. }
                | Self::PatchTask { .. }
                | Self::DeleteTask(_)
                | Self::TaskAction { .. }
        )
    }
}

pub(crate) fn operation_from_api_request(
    request: &ApiRequest,
) -> Result<Option<LocalOperation>, String> {
    let protected_segments = path_segments(&request.path);
    if request.method == "POST"
        && protected_segments.len() == 4
        && protected_segments[0] == "v2"
        && protected_segments[1] == "tasks"
        && matches!(protected_segments[3].as_str(), "complete" | "archive")
    {
        let header = request
            .headers
            .get("if-match")
            .ok_or("Invalid If-Match header; required for protected task actions")?;
        return Ok(Some(LocalOperation::TaskAction {
            id: protected_segments[2].clone(),
            action: protected_segments[3].clone(),
            condition: Some(parse_if_match(header)?),
        }));
    }
    let path = request
        .path
        .strip_prefix("/v1/tasks")
        .filter(|suffix| suffix.is_empty() || suffix.starts_with('/'))
        .map(|suffix| format!("/tasks{suffix}"))
        .unwrap_or_else(|| request.path.clone());
    let segments = path_segments(&path);
    let id = || segments[1].clone();
    let body = || parse_body_object(&request.body);
    let operation = match (request.method.as_str(), path.as_str()) {
        ("GET", "/health") => LocalOperation::Health,
        ("GET", "/tasks") => LocalOperation::ListTasks(request.query.clone()),
        ("GET", "/projects") => LocalOperation::ListProjects,
        ("GET", "/areas" | "/v1/areas") => LocalOperation::ListAreas,
        ("GET", "/sections" | "/v1/sections") => LocalOperation::ListSections {
            project_id: request
                .query
                .get("projectId")
                .filter(|id| !id.is_empty())
                .cloned(),
            include_deleted: request
                .query
                .get("deleted")
                .is_some_and(|value| value == "1"),
        },
        ("GET", "/people" | "/v1/people") => LocalOperation::ListPeople {
            include_deleted: request
                .query
                .get("deleted")
                .is_some_and(|value| value == "1"),
        },
        ("GET", "/search") => {
            LocalOperation::Search(request.query.get("query").cloned().unwrap_or_default())
        }
        ("POST", "/tasks") => {
            let body = body()?;
            match request.headers.get("idempotency-key") {
                Some(token) => LocalOperation::CreateTaskWithReceipt {
                    receipt: create_receipt(token, &Value::Object(body.clone()))?,
                    body,
                },
                None => LocalOperation::CreateTask(body),
            }
        }
        ("POST", "/sections") => {
            let body = body()?;
            let project_id = body
                .get("projectId")
                .and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty())
                .ok_or("Invalid projectId")?;
            section_write_operation(SectionTarget::Project(project_id.into()), &body)?
        }
        ("PATCH", _) if segments.len() == 2 && segments[0] == "sections" => {
            section_write_operation(SectionTarget::Section(id()), &body()?)?
        }
        ("POST", "/projects") => LocalOperation::CreateProject(body()?),
        ("POST", "/areas") => area_create_operation(&body()?)?,
        (method, _) if segments.len() == 2 && segments[0] == "areas" => match method {
            "GET" => LocalOperation::GetArea(id()),
            "PATCH" => LocalOperation::PatchArea {
                id: id(),
                body: body()?,
            },
            _ => return Ok(None),
        },
        (method, _) if segments.len() == 2 && segments[0] == "tasks" => match method {
            "GET" => LocalOperation::GetTask(id()),
            "PATCH" => match request.headers.get("if-match") {
                Some(header) => LocalOperation::ConditionalPatchTask {
                    id: id(),
                    body: body()?,
                    condition: parse_if_match(header)?,
                },
                None => LocalOperation::PatchTask {
                    id: id(),
                    body: body()?,
                },
            },
            "DELETE" => LocalOperation::DeleteTask(id()),
            _ => return Ok(None),
        },
        (method, _) if segments.len() == 2 && segments[0] == "projects" => match method {
            "GET" => LocalOperation::GetProject(id()),
            "PATCH" => LocalOperation::PatchProject {
                id: id(),
                body: body()?,
            },
            "DELETE" => LocalOperation::ProjectLifecycle {
                id: id(),
                restore: false,
            },
            _ => return Ok(None),
        },
        ("POST", _) if segments.len() == 3 && segments[0] == "tasks" && segments[2] == "reopen" => {
            let body = if request.body.is_empty() {
                Map::new()
            } else {
                body()?
            };
            if body.keys().any(|field| field != "status") {
                return Err("Unsupported task reopen field".into());
            }
            let status = match body.get("status") {
                None => "next",
                Some(Value::String(status)) => status.as_str(),
                _ => return Err("Invalid task reopen status".into()),
            };
            if !matches!(status, "inbox" | "next" | "waiting" | "someday") {
                return Err("Invalid task reopen status".into());
            }
            LocalOperation::ReopenTask {
                id: id(),
                status: status.into(),
                condition: request
                    .headers
                    .get("if-match")
                    .map(|header| parse_if_match(header))
                    .transpose()?,
            }
        }
        ("POST", _)
            if segments.len() == 3
                && segments[0] == "tasks"
                && matches!(segments[2].as_str(), "complete" | "archive" | "restore") =>
        {
            LocalOperation::TaskAction {
                id: id(),
                action: segments[2].clone(),
                condition: if segments[2] == "restore" {
                    None
                } else {
                    request
                        .headers
                        .get("if-match")
                        .map(|header| parse_if_match(header))
                        .transpose()?
                },
            }
        }
        ("POST", _)
            if segments.len() == 3 && segments[0] == "projects" && segments[2] == "restore" =>
        {
            LocalOperation::ProjectLifecycle {
                id: id(),
                restore: true,
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(operation))
}

fn route_api_operation(
    request: ApiRequest,
    execute: impl FnOnce(LocalOperation) -> Result<Value, String>,
) -> Result<ApiResponse, String> {
    let Some(operation) = operation_from_api_request(&request)? else {
        return Ok(ApiResponse::error(404, "Not found"));
    };
    let created = matches!(
        operation,
        LocalOperation::CreateTask(_)
            | LocalOperation::CreateTaskWithReceipt { .. }
            | LocalOperation::CreateProject(_)
    );
    let deleted = matches!(
        operation,
        LocalOperation::DeleteTask(_) | LocalOperation::ProjectLifecycle { restore: false, .. }
    );
    let task_filter = match &operation {
        LocalOperation::ListTasks(query) => Some(TaskListFilter::from_query(query)?),
        _ => None,
    };
    let condition = if task_filter.is_some() {
        request
            .headers
            .get("if-none-match")
            .map(|header| parse_if_none_match(header))
            .transpose()?
    } else {
        None
    };
    let body = execute(operation)?;
    if let Some(filter) = task_filter {
        let etag = format!(
            "task-list-sha256-{}",
            json_digest(
                &json!({"namespace":"task-list-v1","query":filter,"body":serialized_json_body(&body)})
            )
        );
        let unchanged = condition.is_some_and(|condition| match condition {
            ListMatchCondition::Exists => true,
            ListMatchCondition::Tags(tags) => tags.contains(&etag),
        });
        let outcome = if unchanged { "unchanged" } else { "returned" };
        log::info!("Desktop Local API task list validated extra.releaseCheck=v1.3.9/local-api-reference-polling operation=tasks outcome={outcome}");
        return Ok(ApiResponse {
            status: if unchanged { 304 } else { 200 },
            body: if unchanged { Value::Null } else { body },
            etag: Some(etag),
        });
    }
    Ok(ApiResponse {
        status: if created { 201 } else { 200 },
        body: if deleted { json!({ "ok": true }) } else { body },
        etag: None,
    })
}

fn append_task_attachment(
    data: &mut Value,
    id: &str,
    version: &str,
    attachment: &Value,
) -> Result<Value, String> {
    let task = find_task(data, id).ok_or("Task not found")?;
    if has_string_field(&task, "deletedAt") || has_string_field(&task, "purgedAt") {
        return Err("Task not found".into());
    }
    if task_version(&task) != version {
        return Err("task_version_conflict".into());
    }
    let mut attachments = match task.get("attachments") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(items)) => items.clone(),
        _ => return Err("Invalid task attachments".into()),
    };
    attachments.push(attachment.clone());
    let device_id = writer_id_from_data(data);
    update_task_in_data(data, id, |task| {
        task.insert("attachments".into(), Value::Array(attachments));
        stamp_entity(task, &now_iso(), &device_id);
        Ok(())
    })
}

pub(crate) fn execute_operation(
    app: &tauri::AppHandle,
    write_lock: &Arc<Mutex<()>>,
    access: &LocalApiAccess,
    operation: LocalOperation,
) -> Result<Value, String> {
    access.ensure_active()?;
    if operation.writes() {
        access.ensure_write()?;
    }
    match operation {
        LocalOperation::Health => {
            return Ok(health_response());
        }
        LocalOperation::ListTasks(query) => {
            let data = load_data_snapshot(app)?;
            let tasks = filter_tasks(array_items(&data, "tasks"), &query)?;
            return Ok(task_list_response(tasks));
        }
        LocalOperation::ListProjects => {
            let data = load_data_snapshot(app)?;
            let projects = array_items(&data, "projects")
                .into_iter()
                .filter(|project| !has_string_field(project, "deletedAt"))
                .collect::<Vec<_>>();
            return Ok(json!({ "projects": projects }));
        }
        LocalOperation::CreateProject(body) => {
            let _guard = access.lock_write(write_lock)?;
            let target_area_id = body
                .get("props")
                .and_then(Value::as_object)
                .and_then(|props| props.get("areaId"))
                .and_then(Value::as_str);
            let scope = ProjectMutationReadScope::create(target_area_id);
            let (project_id, persisted) = mutate_project_rows_with_retries(app, scope, |data| {
                let project = create_project_from_body(&body, data)?;
                let project_id = project
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Project id is required".to_string())?
                    .to_string();
                let project = Value::Object(project);
                ensure_array_mut(data, "projects")?.push(project.clone());
                Ok((
                    project_id,
                    ProjectMutationRows {
                        projects: vec![project],
                        ..ProjectMutationRows::default()
                    },
                ))
            })?;
            log::info!(
            "Desktop Local API project write persisted extra.releaseCheck=v1.3.1/local-api-project-write"
        );
            return Ok(json!({ "project": persisted_project(&persisted, &project_id)? }));
        }
        LocalOperation::GetProject(id) => {
            let data = load_data_snapshot(app)?;
            let project =
                find_project(&data, &id).ok_or_else(|| "Project not found".to_string())?;
            return Ok(json!({ "project": project }));
        }
        LocalOperation::ProjectLifecycle {
            id,
            restore: restore_project,
        } => {
            let _guard = access.lock_write(write_lock)?;
            let scope = ProjectMutationReadScope::lifecycle(&id);
            let (changed, persisted) = mutate_project_rows_with_retries(app, scope, |data| {
                let rows = apply_project_delete_or_restore(data, &id, restore_project)?;
                Ok((!rows.projects.is_empty(), rows))
            })?;
            let operation = if restore_project { "restore" } else { "delete" };
            let outcome = if changed { "persisted" } else { "unchanged" };
            log::info!(
            "Desktop Local API project lifecycle completed extra.releaseCheck=v1.3.1/local-api-project-lifecycle operation={operation} outcome={outcome}"
        );
            return Ok(json!({ "project": persisted_project(&persisted, &id)? }));
        }
        LocalOperation::PatchProject { id, body } => {
            let _guard = access.lock_write(write_lock)?;
            let scope = ProjectMutationReadScope::patch(
                &id,
                body.get("areaId").and_then(Value::as_str),
                body.contains_key("areaId"),
                body.contains_key("status"),
            );
            let (_, persisted) = mutate_project_rows_with_retries(app, scope, |data| {
                let (project, tasks, sections) = patch_project_in_data(data, &id, &body)?;
                Ok((
                    (),
                    ProjectMutationRows {
                        projects: vec![project],
                        tasks,
                        sections,
                        ..ProjectMutationRows::default()
                    },
                ))
            })?;
            log::info!(
            "Desktop Local API project write persisted extra.releaseCheck=v1.3.1/local-api-project-write"
        );
            return Ok(json!({ "project": persisted_project(&persisted, &id)? }));
        }
        LocalOperation::ListAreas => {
            let data = load_data_snapshot(app)?;
            let areas = array_items(&data, "areas")
                .into_iter()
                .filter(|area| !has_string_field(area, "deletedAt"))
                .collect::<Vec<_>>();
            return Ok(json!({ "areas": areas }));
        }
        LocalOperation::WriteSection { target, title } => {
            let _guard = access.lock_write(write_lock)?;
            let ((section, outcome), persisted) = mutate_project_rows_with_retries(
                app,
                ProjectMutationReadScope::section_write(&target),
                |data| write_section(data, &target, &title),
            )?;
            let (section, outcome) = settled_section(&persisted, section, outcome);
            log::info!("Desktop Local API section write completed extra.releaseCheck=v1.3.10/local-api-section-write outcome={outcome}");
            return Ok(json!({"section":section}));
        }
        LocalOperation::CreateArea { name, props } => {
            let _guard = access.lock_write(write_lock)?;
            let scope = ProjectMutationReadScope::area_create(&name);
            let ((id, outcome), persisted) =
                mutate_project_rows_with_retries(app, scope, |data| {
                    let (id, outcome, rows) = create_area_in_data_at(
                        data,
                        &name,
                        &props,
                        &generate_uuid_v4(),
                        &now_iso(),
                        &now_iso(),
                    )?;
                    Ok(((id, outcome), rows))
                })?;
            let mut area = array_items(&persisted, "areas")
                .into_iter()
                .find(|area| area["id"].as_str() == Some(&id))
                .ok_or("Area not found after persistence")?;
            if outcome == "existing" {
                area.as_object_mut()
                    .ok_or("Invalid area result")?
                    .insert("existing".into(), Value::Bool(true));
            }
            log::info!("Desktop Local API area creation completed extra.releaseCheck=v1.3.9/local-api-area-create outcome={outcome}");
            return Ok(json!({"area":area}));
        }
        LocalOperation::ReopenTask {
            id,
            status,
            condition,
        } => {
            let _guard = access.lock_write(write_lock)?;
            let (changed, persisted) = mutate_project_rows_with_retries(
                app,
                ProjectMutationReadScope::reopen(&id),
                |data| {
                    let rows =
                        reopen_task_in_data_at(data, &id, &status, condition.as_ref(), &now_iso())?;
                    Ok((!rows.tasks.is_empty(), rows))
                },
            )?;
            let outcome = if changed { "reopened" } else { "unchanged" };
            log::info!("Desktop Local API task reopen completed extra.releaseCheck=v1.3.9/local-api-task-reopen outcome={outcome}");
            return Ok(task_response(persisted_task(&persisted, &id)?));
        }
        LocalOperation::ListSections {
            project_id,
            include_deleted,
        } => {
            let data = load_data_snapshot(app)?;
            let sections = reference_sections(&data, project_id.as_deref(), include_deleted);
            log::info!("Desktop Local API reference list returned extra.releaseCheck=v1.3.9/local-api-reference-polling operation=sections outcome=returned");
            return Ok(json!({"sections": sections}));
        }
        LocalOperation::ListPeople { include_deleted } => {
            let data = load_data_snapshot(app)?;
            let people = reference_people(&data, include_deleted);
            log::info!("Desktop Local API reference list returned extra.releaseCheck=v1.3.9/local-api-reference-polling operation=people outcome=returned");
            return Ok(json!({"people": people}));
        }
        LocalOperation::GetArea(id) => {
            let data = load_data_snapshot(app)?;
            let area = live_project_area(&data, &id).ok_or("Area not found")?;
            return Ok(json!({ "area": area }));
        }
        LocalOperation::PatchArea { id, body } => {
            let _guard = access.lock_write(write_lock)?;
            let (_, persisted) = mutate_project_rows_with_retries(
                app,
                ProjectMutationReadScope::area_update(&id),
                |data| Ok(((), patch_area_in_data(data, &id, &body, &now_iso())?)),
            )?;
            log::info!(
                "Desktop Local API area update persisted extra.releaseCheck=v1.3.5/local-api-area-update outcome=persisted"
            );
            let area =
                live_project_area(&persisted, &id).ok_or("Area not found after persistence")?;
            return Ok(json!({ "area": area }));
        }
        LocalOperation::Search(query) => {
            let data = load_data_snapshot(app)?;
            return Ok(search_data(&data, &query));
        }
        LocalOperation::GetTask(id) => {
            let data = load_data_snapshot(app)?;
            let task = find_task(&data, &id).ok_or_else(|| "Task not found".to_string())?;
            return Ok(task_response(task));
        }
        operation @ (LocalOperation::CreateTask(_)
        | LocalOperation::CreateTaskWithReceipt { .. }) => {
            let (body, receipt) = match operation {
                LocalOperation::CreateTask(body) => (body, None),
                LocalOperation::CreateTaskWithReceipt { body, receipt } => (body, Some(receipt)),
                _ => unreachable!(),
            };
            let _guard = access.lock_write(write_lock)?;
            let scope = task_create_read_scope(&body);
            let operation = LocalOperation::CreateTask(body);
            let (response, persisted) =
                mutate_task_rows_with_receipt_retries(app, scope, receipt.as_ref(), |data| {
                    let (task_id, changed) = mutate_task_operation(data, &operation)?;
                    Ok((task_response(persisted_task(data, &task_id)?), changed))
                })?;
            let response = if receipt.is_some() || persisted.is_null() {
                response
            } else {
                let id = response["task"]["id"]
                    .as_str()
                    .ok_or("Task not found after persistence")?;
                task_response(persisted_task(&persisted, id)?)
            };
            let task = response["task"].clone();
            let now = OffsetDateTime::now_utc();
            if !persisted.is_null()
                && task.get("isFocusedToday").and_then(Value::as_bool) == Some(true)
                && task.as_object().is_some_and(|task| {
                    local_api_task_is_future_start(task, now, &crate::local_query::local_wall)
                })
            {
                let count =
                    local_api_focused_task_count(&persisted, now, &crate::local_query::local_wall);
                log::info!(
                "Desktop Local API scheduled Focus queued extra.releaseCheck=v1.3.3/local-api-scheduled-focus operation=create outcome=queued count={count}"
            );
            }
            return Ok(response);
        }
        LocalOperation::AttachFile { id, version, path } => {
            let attachments_folder = crate::storage::get_data_dir(app).join("attachments");
            let own_folders = crate::storage::own_storage_folders(app);
            let ((_, persisted), size) = crate::agent_file_attachment::with_copied_file(
                &attachments_folder,
                &own_folders,
                &path,
                |attachment| {
                    let _guard = access.lock_write(write_lock)?;
                    let scope = task_patch_read_scope(&id, &Map::new());
                    mutate_task_rows_with_retries(app, scope, |data| {
                        let changed = append_task_attachment(data, &id, &version, attachment)?;
                        Ok(((), vec![changed]))
                    })
                },
            )?;
            log::info!("MCP attached a file extra.releaseCheck=v1.4.2/mcp-attach-file size={size}");
            return Ok(task_response(persisted_task(&persisted, &id)?));
        }
        operation @ (LocalOperation::PatchTask { .. }
        | LocalOperation::ConditionalPatchTask { .. }) => {
            let (id, body, condition) = match operation {
                LocalOperation::PatchTask { id, body } => (id, body, None),
                LocalOperation::ConditionalPatchTask {
                    id,
                    body,
                    condition,
                } => (id, body, Some(condition)),
                _ => unreachable!(),
            };
            let _guard = access.lock_write(write_lock)?;
            let is_triage = body.contains_key("status");
            let scope = task_patch_read_scope(&id, &body);
            let operation = match &condition {
                Some(condition) => LocalOperation::ConditionalPatchTask {
                    id: id.clone(),
                    body,
                    condition: condition.clone(),
                },
                None => LocalOperation::PatchTask {
                    id: id.clone(),
                    body,
                },
            };
            let (changed, persisted) = mutate_task_rows_with_retries(app, scope, |data| {
                let (_, changed) = mutate_task_operation(data, &operation)?;
                Ok((!changed.is_empty(), changed))
            })?;
            if condition.is_some() || !changed {
                let outcome = if changed {
                    "conditional-write"
                } else {
                    "unchanged"
                };
                log::info!("Desktop Local API reliability completed extra.releaseCheck=v1.3.8/local-api-reliability outcome={outcome}");
            }
            if is_triage && changed {
                log::info!(
                "Desktop Local API task triage persisted extra.releaseCheck=v1.3.1/local-api-task-triage"
            );
            }
            return Ok(task_response(persisted_task(&persisted, &id)?));
        }
        LocalOperation::DeleteTask(id) => {
            let _guard = access.lock_write(write_lock)?;
            let scope = TaskMutationReadScope::existing(&id, false);
            let operation = LocalOperation::DeleteTask(id.clone());
            let (_, persisted) = mutate_task_rows_with_retries(app, scope, |data| {
                mutate_task_operation(data, &operation)
            })?;
            return Ok(json!({ "task": persisted_task(&persisted, &id)? }));
        }
        LocalOperation::TaskAction {
            id,
            action,
            condition,
        } => {
            let action = action.as_str();
            if !matches!(action, "complete" | "archive" | "restore") {
                return Err("Unsupported task action".into());
            }
            let _guard = access.lock_write(write_lock)?;
            let scope = task_action_read_scope(&id, action);
            let operation = LocalOperation::TaskAction {
                id: id.clone(),
                action: action.into(),
                condition: condition.clone(),
            };
            let mutation = mutate_task_rows_with_retries(app, scope, |data| {
                let (_, rows) = mutate_task_operation(data, &operation)?;
                Ok((!rows.is_empty(), rows))
            });
            let (changed, persisted) = match mutation {
                Ok(result) => result,
                Err(error) if error == RECURRENCE_REQUIRES_APP => {
                    return Err(RECURRENCE_REQUIRES_APP.to_string());
                }
                Err(error) => return Err(error),
            };
            if condition.is_some() && changed {
                log::info!("Desktop Local API conditional action persisted extra.releaseCheck=v1.3.9/local-api-conditional-action operation={action} outcome=persisted");
            }
            let task = persisted_task(&persisted, &id)?;
            return Ok(if action == "restore" {
                json!({"task": task})
            } else {
                task_response(task)
            });
        }
        LocalOperation::QueryTasks(input) => {
            let data = load_data_snapshot(app)?;
            Ok(task_list_response(crate::local_query::query_tasks(
                &data, &input,
            )?))
        }
    }
}

fn mutate_task_operation(
    data: &mut Value,
    operation: &LocalOperation,
) -> Result<(String, Vec<Value>), String> {
    match operation {
        LocalOperation::CreateTask(body) => {
            let task = create_task_from_body(&body, &writer_id_from_data(data), data)?;
            let task_id = task
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "Task id is required".to_string())?
                .to_string();
            let task = Value::Object(task);
            ensure_array_mut(data, "tasks")?.push(task.clone());
            Ok((task_id, vec![task]))
        }
        LocalOperation::ConditionalPatchTask {
            id,
            body,
            condition,
        } => {
            ensure_task_version(data, id, condition)?;
            mutate_task_operation(
                data,
                &LocalOperation::PatchTask {
                    id: id.clone(),
                    body: body.clone(),
                },
            )
        }
        LocalOperation::PatchTask { id, body } => {
            let before = find_task(data, id).ok_or("Task not found")?;
            let task = patch_task_in_data(data, id, body)?;
            let changed = if task == before { vec![] } else { vec![task] };
            Ok((id.clone(), changed))
        }
        LocalOperation::DeleteTask(id) => {
            let device_id = writer_id_from_data(data);
            let before = find_task(data, id).ok_or("Task not found")?;
            let task = update_task_in_data(data, &id, |task| {
                if has_non_empty_string(task, "deletedAt") {
                    return Ok(());
                }
                let now = now_iso();
                task.insert("deletedAt".to_string(), Value::String(now.clone()));
                task.insert("updatedAt".to_string(), Value::String(now));
                bump_task_revision(task, &device_id);
                Ok(())
            })?;
            Ok((id.clone(), rows_changed_by_action(&before, task)))
        }
        LocalOperation::TaskAction {
            id,
            action,
            condition,
        } => {
            if let Some(condition) = condition {
                ensure_task_version(data, id, condition)?;
            }
            let action = action.as_str();
            let now = now_iso();
            if action == "complete" && recurrence_completion_refusal(data, &id, &now).is_some() {
                log::info!("Desktop Local API recurrence requires app extra.releaseCheck=v1.4.1/local-api-recurrence-parity outcome=requires-app");
                return Err(RECURRENCE_REQUIRES_APP.to_string());
            }
            let device_id = writer_id_from_data(data);
            let live_containers = if matches!(action, "complete" | "restore") {
                LiveContainers::from_data(data)
            } else {
                LiveContainers::default()
            };
            let mut recurring_follow_up: Option<Map<String, Value>> = None;
            let before = find_task(data, id).ok_or("Task not found")?;
            let task = update_task_in_data(data, &id, |task| {
                let previous_status = task
                    .get("status")
                    .and_then(|value| value.as_str())
                    .unwrap_or("inbox")
                    .to_string();
                recurring_follow_up = apply_task_action(
                    task,
                    action,
                    &previous_status,
                    &now,
                    &device_id,
                    &live_containers,
                )?;
                Ok(())
            })?;
            let mut changed_tasks = rows_changed_by_action(&before, task);
            if let Some(next_task) = recurring_follow_up {
                let next_task = Value::Object(next_task);
                ensure_array_mut(data, "tasks")?.push(next_task.clone());
                changed_tasks.push(next_task);
            }
            Ok((id.clone(), changed_tasks))
        }
        _ => Err("Unsupported task mutation".into()),
    }
}

fn rows_changed_by_action(before: &Value, task: Value) -> Vec<Value> {
    if task != *before {
        return vec![task];
    }
    log::info!("Desktop Local API repeated task action changed nothing extra.releaseCheck=v1.4.2/local-api-repeated-action");
    vec![]
}

fn path_segments(path: &str) -> Vec<String> {
    path.trim_matches('/')
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(|segment| percent_decode(segment).unwrap_or_else(|| segment.to_string()))
        .collect()
}

fn array_items(data: &Value, key: &str) -> Vec<Value> {
    data.get(key)
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default()
}

fn ensure_array_mut<'a>(data: &'a mut Value, key: &str) -> Result<&'a mut Vec<Value>, String> {
    let object = data
        .as_object_mut()
        .ok_or_else(|| "Local data snapshot is invalid".to_string())?;
    let entry = object
        .entry(key.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !entry.is_array() {
        *entry = Value::Array(Vec::new());
    }
    entry
        .as_array_mut()
        .ok_or_else(|| "Local data snapshot is invalid".to_string())
}

fn has_string_field(value: &Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(|field| field.as_str())
        .is_some_and(|field| !field.trim().is_empty())
}

fn parse_boolean_query_param(
    query: &HashMap<String, String>,
    name: &str,
) -> Result<Option<bool>, String> {
    let Some(raw) = query.get(name) else {
        return Ok(None);
    };
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(Some(true)),
        "0" | "false" => Ok(Some(false)),
        _ => Err(format!("Invalid {name}")),
    }
}

fn task_is_focused_today(task: &Value) -> bool {
    match task.get("isFocusedToday") {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_f64().is_some_and(|value| value != 0.0),
        _ => false,
    }
}

fn filter_tasks(tasks: Vec<Value>, query: &HashMap<String, String>) -> Result<Vec<Value>, String> {
    let TaskListFilter {
        include_all,
        include_deleted,
        status,
        text_query,
        is_focused_today,
    } = TaskListFilter::from_query(query)?;

    let filtered = tasks
        .into_iter()
        .filter(|task| include_deleted || !has_string_field(task, "deletedAt"))
        .filter(|task| {
            if include_all {
                return true;
            }
            !matches!(
                task.get("status").and_then(Value::as_str).unwrap_or(""),
                "done" | "archived"
            )
        })
        .filter(|task| {
            status
                .as_ref()
                .map(|target| task.get("status").and_then(Value::as_str) == Some(target.as_str()))
                .unwrap_or(true)
        })
        .filter(|task| {
            is_focused_today
                .map(|target| task_is_focused_today(task) == target)
                .unwrap_or(true)
        })
        .filter(|task| {
            text_query
                .as_ref()
                .map(|target| value_search_text(task).contains(target))
                .unwrap_or(true)
        })
        .collect();
    Ok(filtered)
}

#[derive(Serialize)]
struct TaskListFilter {
    include_all: bool,
    include_deleted: bool,
    status: Option<String>,
    text_query: Option<String>,
    is_focused_today: Option<bool>,
}

impl TaskListFilter {
    fn from_query(query: &HashMap<String, String>) -> Result<Self, String> {
        let include_all = query.get("all").map(|value| value == "1").unwrap_or(false);
        let include_deleted = query
            .get("deleted")
            .map(|value| value == "1")
            .unwrap_or(false);
        let status = query
            .get("status")
            .map(|value| value.trim())
            .filter(|value| !value.is_empty());
        if let Some(status) = status {
            validate_task_status(status)?;
        }
        let text_query = query
            .get("query")
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        let is_focused_today = parse_boolean_query_param(query, "isFocusedToday")?;

        Ok(Self {
            include_all,
            include_deleted,
            status: status.map(str::to_string),
            text_query,
            is_focused_today,
        })
    }
}

enum ListMatchCondition {
    Exists,
    Tags(Vec<String>),
}

fn parse_if_none_match(header: &str) -> Result<ListMatchCondition, String> {
    let invalid = || "Invalid If-None-Match header".to_string();
    let mut remaining = header.trim_matches([' ', '\t']);
    if remaining == "*" {
        return Ok(ListMatchCondition::Exists);
    }
    let mut tags = Vec::new();
    loop {
        while let Some(rest) = remaining.strip_prefix(',') {
            remaining = rest.trim_matches([' ', '\t']);
        }
        if remaining.is_empty() {
            break;
        }
        remaining = remaining.strip_prefix("W/").unwrap_or(remaining);
        let quoted = remaining.strip_prefix('"').ok_or_else(invalid)?;
        let end = quoted.find('"').ok_or_else(invalid)?;
        let tag = &quoted[..end];
        if !tag
            .bytes()
            .all(|byte| byte == 0x21 || (0x23..=0x7e).contains(&byte) || byte >= 0x80)
        {
            return Err(invalid());
        }
        tags.push(tag.to_string());
        remaining = quoted[end + 1..].trim_matches([' ', '\t']);
        if remaining.is_empty() {
            break;
        }
        remaining = remaining
            .strip_prefix(',')
            .ok_or_else(invalid)?
            .trim_matches([' ', '\t']);
    }
    Ok(ListMatchCondition::Tags(tags))
}

fn reference_sections(data: &Value, project_id: Option<&str>, include_deleted: bool) -> Vec<Value> {
    let mut sections = array_items(data, "sections")
        .into_iter()
        .filter(|section| include_deleted || !has_string_field(section, "deletedAt"))
        .filter(|section| {
            project_id
                .filter(|id| !id.is_empty())
                .is_none_or(|id| section.get("projectId").and_then(Value::as_str) == Some(id))
        })
        .collect::<Vec<_>>();
    sections.sort_by(|left, right| {
        left["projectId"]
            .as_str()
            .cmp(&right["projectId"].as_str())
            .then_with(|| {
                left["order"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&right["order"].as_f64().unwrap_or(0.0))
            })
            .then_with(|| left["title"].as_str().cmp(&right["title"].as_str()))
            .then_with(|| left["id"].as_str().cmp(&right["id"].as_str()))
    });
    sections
}

fn reference_people(data: &Value, include_deleted: bool) -> Vec<Value> {
    let mut people = array_items(data, "people")
        .into_iter()
        .filter(|person| include_deleted || !has_string_field(person, "deletedAt"))
        .collect::<Vec<_>>();
    people.sort_by(|left, right| {
        left["name"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .cmp(&right["name"].as_str().unwrap_or("").to_lowercase())
            .then_with(|| right["updatedAt"].as_str().cmp(&left["updatedAt"].as_str()))
            .then_with(|| left["id"].as_str().cmp(&right["id"].as_str()))
    });
    people
}

fn search_data(data: &Value, query: &str) -> Value {
    let target = query.trim().to_ascii_lowercase();
    if target.is_empty() {
        return json!({ "tasks": [], "projects": [] });
    }
    let tasks = array_items(data, "tasks")
        .into_iter()
        .filter(|task| !has_string_field(task, "deletedAt"))
        .filter(|task| value_search_text(task).contains(&target))
        .collect::<Vec<_>>();
    let projects = array_items(data, "projects")
        .into_iter()
        .filter(|project| !has_string_field(project, "deletedAt"))
        .filter(|project| value_search_text(project).contains(&target))
        .collect::<Vec<_>>();
    json!({ "tasks": tasks, "projects": projects })
}

fn value_search_text(value: &Value) -> String {
    [
        "title",
        "description",
        "status",
        "tags",
        "contexts",
        "projectId",
        "areaId",
        "name",
        "supportNotes",
    ]
    .iter()
    .filter_map(|key| value.get(*key))
    .map(|field| {
        field
            .as_str()
            .map(|raw| raw.to_string())
            .unwrap_or_else(|| field.to_string())
    })
    .collect::<Vec<_>>()
    .join(" ")
    .to_ascii_lowercase()
}

fn find_task(data: &Value, task_id: &str) -> Option<Value> {
    data.get("tasks")?
        .as_array()?
        .iter()
        .find(|task| task.get("id").and_then(|value| value.as_str()) == Some(task_id))
        .cloned()
}

fn persisted_task(data: &Value, task_id: &str) -> Result<Value, String> {
    find_task(data, task_id).ok_or_else(|| "Task not found after persistence".to_string())
}

fn find_project(data: &Value, project_id: &str) -> Option<Value> {
    data.get("projects")?
        .as_array()?
        .iter()
        .find(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
        .cloned()
}

fn persisted_project(data: &Value, project_id: &str) -> Result<Value, String> {
    find_project(data, project_id).ok_or_else(|| "Project not found after persistence".to_string())
}

fn live_project_area<'a>(data: &'a Value, area_id: &str) -> Option<&'a Value> {
    data.get("areas")?.as_array()?.iter().find(|area| {
        area.get("id").and_then(Value::as_str) == Some(area_id)
            && !has_string_field(area, "deletedAt")
    })
}

pub(crate) fn trim_area_name(name: &str) -> &str {
    name.trim_matches(|character| {
        matches!(character,
        '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
        '\u{205f}' | '\u{3000}' | '\u{feff}')
    })
}

pub(crate) fn area_create_operation(body: &Map<String, Value>) -> Result<LocalOperation, String> {
    if body
        .keys()
        .any(|field| !matches!(field.as_str(), "name" | "props"))
    {
        return Err("Unsupported area create field".into());
    }
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(trim_area_name)
        .filter(|name| !name.is_empty())
        .ok_or("Invalid area name")?;
    if js_string_length(name) > MAX_AREA_NAME_LENGTH {
        return Err("Invalid area name: too long".into());
    }
    let props = match body.get("props") {
        None => Map::new(),
        Some(Value::Object(props)) => props.clone(),
        _ => return Err("Invalid area props".into()),
    };
    for (field, value) in &props {
        if !matches!(field.as_str(), "color" | "icon") {
            return Err(format!("Unsupported area field: {field}"));
        }
        if !value.is_string() {
            return Err(format!("Invalid area field: {field}"));
        }
    }
    Ok(LocalOperation::CreateArea {
        name: name.into(),
        props,
    })
}

fn section_write_operation(
    target: SectionTarget,
    body: &Map<String, Value>,
) -> Result<LocalOperation, String> {
    if body.keys().any(|key| {
        key != "title" && !(key == "projectId" && matches!(target, SectionTarget::Project(_)))
    }) {
        return Err("Unsupported section field".into());
    }
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(trim_area_name)
        .filter(|title| !title.is_empty() && js_string_length(title) <= MAX_TASK_TITLE_LENGTH)
        .ok_or("Invalid section title")?;
    Ok(LocalOperation::WriteSection {
        target,
        title: title.into(),
    })
}

fn write_section(
    data: &mut Value,
    target: &SectionTarget,
    title: &str,
) -> Result<((Value, &'static str), ProjectMutationRows), String> {
    let device_id = writer_id_from_data(data);
    let sections = data["sections"].as_array().ok_or("Invalid sections")?;
    let live = |s: &Value| !has_string_field(s, "deletedAt") && !has_string_field(s, "purgedAt");
    let (project_id, current) = match target {
        SectionTarget::Project(id) => (id.as_str(), None),
        SectionTarget::Section(id) => {
            let section = sections
                .iter()
                .find(|row| row["id"] == id.as_str() && live(row))
                .ok_or("Section not found")?;
            (
                section["projectId"].as_str().ok_or("Project not found")?,
                Some(section),
            )
        }
    };
    let project = data["projects"]
        .as_array()
        .and_then(|rows| rows.iter().find(|p| p["id"] == project_id && live(p)))
        .ok_or("Project not found")?;
    if project["status"] == "archived" {
        return Err("Project update conflict: project is archived".into());
    }
    let siblings = sections
        .iter()
        .filter(|s| s["projectId"] == project_id && live(s));
    let normalized = title.to_lowercase();
    if let Some(row) = siblings.clone().find(|s| {
        current.is_none_or(|row| row["id"] != s["id"])
            && s["title"]
                .as_str()
                .is_some_and(|v| trim_area_name(v).to_lowercase() == normalized)
    }) {
        if current.is_some() {
            return Err("section_name_conflict".into());
        }
        let mut existing = row.clone();
        existing["existing"] = Value::Bool(true);
        return Ok(((existing, "existing"), ProjectMutationRows::default()));
    }

    let now = now_iso();
    let (section, outcome) = if let Some(row) = current {
        let mut section = row.clone();
        section["title"] = json!(title);
        stamp_entity(
            section.as_object_mut().ok_or("Invalid section")?,
            &now,
            &device_id,
        );
        (section, "renamed")
    } else {
        let order = siblings
            .filter_map(|s| s["order"].as_f64())
            .fold(-1.0, f64::max)
            + 1.0;
        (
            json!({"id":generate_uuid_v4(),"projectId":project_id,"title":title,"order":order,"isCollapsed":false,
            "rev":1,"revBy":device_id,"createdAt":now,"updatedAt":now}),
            "created",
        )
    };
    let sections = data["sections"].as_array_mut().ok_or("Invalid sections")?;
    if let Some(row) = sections.iter_mut().find(|s| s["id"] == section["id"]) {
        *row = section.clone();
    } else {
        sections.push(section.clone());
    }
    Ok((
        (section.clone(), outcome),
        ProjectMutationRows {
            sections: vec![section],
            ..Default::default()
        },
    ))
}

fn settled_section(
    persisted: &Value,
    section: Value,
    outcome: &'static str,
) -> (Value, &'static str) {
    let stored = array_items(persisted, "sections")
        .into_iter()
        .find(|row| row["id"] == section["id"]);
    match stored {
        Some(stored)
            if outcome == "renamed" && stored["rev"].as_i64() < section["rev"].as_i64() =>
        {
            (stored, "unchanged")
        }
        _ => (section, outcome),
    }
}

fn same_json_value(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => {
            left == right || left.as_f64() == right.as_f64()
        }
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left, right)| same_json_value(left, right))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left.iter().all(|(field, value)| {
                    right
                        .get(field)
                        .is_some_and(|other| same_json_value(value, other))
                })
        }
        _ => left == right,
    }
}

fn same_stored_content(left: &Map<String, Value>, right: &Map<String, Value>) -> bool {
    let content =
        |field: &&String| !matches!(field.as_str(), "rev" | "revBy" | "createdAt" | "updatedAt");
    left.keys()
        .chain(right.keys())
        .filter(content)
        .all(|field| {
            same_json_value(
                left.get(field).unwrap_or(&Value::Null),
                right.get(field).unwrap_or(&Value::Null),
            )
        })
}

pub(crate) fn drop_empty_writes(
    before: &Value,
    after: &mut Value,
    changed: &mut ProjectMutationRows,
) {
    let mut dropped = 0;
    for (collection, rows) in [
        ("areas", &mut changed.areas),
        ("projects", &mut changed.projects),
        ("sections", &mut changed.sections),
    ] {
        rows.retain(|row| {
            let same_id = |other: &&Value| other["id"] == row["id"];
            let Some(stored) = before[collection]
                .as_array()
                .and_then(|rows| rows.iter().find(same_id))
            else {
                return true;
            };
            let empty = matches!((stored.as_object(), row.as_object()),
                (Some(stored), Some(row)) if same_stored_content(stored, row));
            if empty {
                dropped += 1;
                if let Some(written) = after[collection]
                    .as_array_mut()
                    .and_then(|rows| rows.iter_mut().find(|other| other["id"] == row["id"]))
                {
                    *written = stored.clone();
                }
            }
            !empty
        });
    }
    if dropped > 0 {
        log::info!("Desktop Local API skipped an empty write extra.releaseCheck=v1.4.1/local-api-empty-write rows={dropped}");
    }
}

fn changed_entity_rows(before: &Value, after: &Value, collection: &str) -> Vec<Value> {
    let originals = array_items(before, collection)
        .into_iter()
        .filter_map(|row| row["id"].as_str().map(str::to_string).map(|id| (id, row)))
        .collect::<HashMap<_, _>>();
    array_items(after, collection)
        .into_iter()
        .filter(|row| {
            row["id"]
                .as_str()
                .is_some_and(|id| originals.get(id) != Some(row))
        })
        .collect()
}

fn changed_project_rows(before: &Value, after: &Value) -> ProjectMutationRows {
    ProjectMutationRows {
        areas: changed_entity_rows(before, after, "areas"),
        projects: changed_entity_rows(before, after, "projects"),
        sections: changed_entity_rows(before, after, "sections"),
        tasks: changed_entity_rows(before, after, "tasks"),
    }
}

fn stamp_entity(row: &mut Map<String, Value>, at: &str, device_id: &str) {
    row.insert("updatedAt".into(), Value::String(at.into()));
    bump_task_revision(row, device_id);
}

fn create_area_in_data_at(
    data: &mut Value,
    name: &str,
    props: &Map<String, Value>,
    new_id: &str,
    restore_at: &str,
    update_at: &str,
) -> Result<(String, String, ProjectMutationRows), String> {
    let before = data.clone();
    let mut next = data.clone();
    let device_id = writer_id_from_data(data);
    let mut areas = array_items(data, "areas");
    let normalized = trim_area_name(name).to_lowercase();
    let matches = |area: &&Value| {
        area["name"]
            .as_str()
            .is_some_and(|value| trim_area_name(value).to_lowercase() == normalized)
    };
    let deleted = |row: &Value| {
        row["deletedAt"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
    };
    if let Some(area) = areas.iter().filter(matches).find(|area| !deleted(area)) {
        return Ok((
            area["id"].as_str().ok_or("Invalid area id")?.into(),
            "existing".into(),
            ProjectMutationRows::default(),
        ));
    }
    let selected = areas
        .iter()
        .filter(matches)
        .find(|area| deleted(area))
        .cloned();
    let (id, outcome) = if let Some(mut area) = selected {
        let id = area["id"].as_str().ok_or("Invalid area id")?.to_string();
        let cascade_at = area["deletedAt"].clone();
        let original_name = area["name"].as_str().unwrap_or_default().to_string();
        let object = area.as_object_mut().ok_or("Invalid area")?;
        object.remove("deletedAt");
        stamp_entity(object, restore_at, &device_id);
        let mut projects = array_items(data, "projects");
        for project in &mut projects {
            if project["areaId"].as_str() == Some(&id) && project["deletedAt"] == cascade_at {
                let object = project.as_object_mut().ok_or("Invalid project")?;
                object.remove("deletedAt");
                if !object
                    .get("areaTitle")
                    .and_then(Value::as_str)
                    .is_some_and(|value| !trim_area_name(value).is_empty())
                {
                    object.insert("areaTitle".into(), Value::String(original_name.clone()));
                }
                stamp_entity(object, restore_at, &device_id);
            }
        }
        let live_projects = projects
            .iter()
            .filter(|project| project["areaId"].as_str() == Some(&id) && !deleted(project))
            .filter_map(|project| project["id"].as_str().map(str::to_string))
            .collect::<HashSet<_>>();
        let mut sections = array_items(data, "sections");
        for section in &mut sections {
            if section["projectId"]
                .as_str()
                .is_some_and(|id| live_projects.contains(id))
                && section["deletedAt"] == cascade_at
            {
                let object = section.as_object_mut().ok_or("Invalid section")?;
                object.remove("deletedAt");
                stamp_entity(object, restore_at, &device_id);
            }
        }
        let live_sections = sections
            .iter()
            .filter(|section| {
                section["projectId"]
                    .as_str()
                    .is_some_and(|id| live_projects.contains(id))
                    && !deleted(section)
            })
            .filter_map(|section| section["id"].as_str().map(str::to_string))
            .collect::<HashSet<_>>();
        let mut tasks = array_items(data, "tasks");
        for task in &mut tasks {
            if (task["areaId"].as_str() == Some(&id)
                || task["projectId"]
                    .as_str()
                    .is_some_and(|id| live_projects.contains(id)))
                && task["deletedAt"] == cascade_at
            {
                let object = task.as_object_mut().ok_or("Invalid task")?;
                object.remove("deletedAt");
                object.remove("purgedAt");
                if object
                    .get("sectionId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !live_sections.contains(id))
                {
                    object.remove("sectionId");
                }
                stamp_entity(object, restore_at, &device_id);
            }
        }
        if !props.is_empty() || original_name != name {
            for project in projects
                .iter_mut()
                .filter(|_| props.contains_key("color") || name != trim_area_name(&original_name))
            {
                if project["areaId"].as_str() != Some(&id) {
                    continue;
                }
                let repaint = props.get("color").is_some_and(|color| {
                    project["colorOverride"].is_null() && project["color"] != *color
                });
                let rename = project["areaTitle"].as_str() != Some(name);
                if repaint || rename {
                    let object = project.as_object_mut().ok_or("Invalid project")?;
                    if repaint {
                        object.insert("color".into(), props["color"].clone());
                    }
                    if rename {
                        object.insert("areaTitle".into(), Value::String(name.into()));
                    }
                    stamp_entity(object, update_at, &device_id);
                }
            }
            let object = area.as_object_mut().ok_or("Invalid area")?;
            object.extend(props.clone());
            object.insert("name".into(), Value::String(name.into()));
            stamp_entity(object, update_at, &device_id);
        }
        for stored in &mut areas {
            if stored["id"].as_str() == Some(&id) {
                *stored = area.clone();
            }
        }
        next["projects"] = json!(projects);
        next["sections"] = json!(sections);
        next["tasks"] = json!(tasks);
        (id, "restored")
    } else {
        let order = areas
            .iter()
            .filter_map(|area| area["order"].as_f64().filter(|order| order.is_finite()))
            .fold(-1.0, f64::max)
            + 1.0;
        let mut area = props.clone();
        area.extend(json!({"id":new_id,"name":name,"order":finite_order_number(order).ok_or("Invalid area order")?,"rev":1,"revBy":device_id,"createdAt":restore_at,"updatedAt":restore_at}).as_object().ok_or("Invalid area")?.clone());
        areas.push(Value::Object(area));
        (new_id.to_string(), "created")
    };
    areas.sort_by(|left, right| {
        left["order"]
            .as_f64()
            .unwrap_or(0.0)
            .total_cmp(&right["order"].as_f64().unwrap_or(0.0))
    });
    next["areas"] = json!(areas);
    let rows = changed_project_rows(&before, &next);
    *data = next;
    Ok((id, outcome.into(), rows))
}

fn reopen_task_in_data_at(
    data: &mut Value,
    id: &str,
    status: &str,
    condition: Option<&TaskMatchCondition>,
    at: &str,
) -> Result<ProjectMutationRows, String> {
    if !matches!(status, "inbox" | "next" | "waiting" | "someday") {
        return Err("Invalid task reopen status".into());
    }
    if let Some(condition) = condition {
        ensure_task_version(data, id, condition)?;
    }
    let source = find_task(data, id).ok_or("Task not found")?;
    if has_string_field(&source, "deletedAt") || has_string_field(&source, "purgedAt") {
        return Err("Task status conflict: deleted or purged task cannot be reopened".into());
    }
    let previous = source["status"].as_str().unwrap_or("inbox");
    if previous == status {
        return Ok(ProjectMutationRows::default());
    }
    if !matches!(previous, "done" | "archived") {
        return Err("Task status conflict: use PATCH to change an active task".into());
    }
    if source
        .get("recurrence")
        .is_some_and(|value| !value.is_null())
    {
        return Err(RECURRENCE_REQUIRES_APP.into());
    }
    let before = data.clone();
    let mut next = data.clone();
    let device_id = writer_id_from_data(data);
    let section = array_items(data, "sections")
        .into_iter()
        .find(|section| section["id"] == source["sectionId"]);
    let parent_id = source["projectId"]
        .as_str()
        .map(str::to_string)
        .or_else(|| {
            section
                .as_ref()
                .filter(|section| !has_string_field(section, "deletedAt"))
                .and_then(|section| section["projectId"].as_str().map(str::to_string))
        });
    let parent = array_items(data, "projects")
        .into_iter()
        .find(|project| project["id"].as_str() == parent_id.as_deref());
    if let Some(parent) = parent.filter(|parent| {
        parent["status"] == "archived"
            && !has_string_field(parent, "deletedAt")
            && !has_string_field(parent, "purgedAt")
    }) {
        let parent_id = parent["id"].as_str().ok_or("Invalid project id")?;
        for project in ensure_array_mut(&mut next, "projects")? {
            if project["id"].as_str() == Some(parent_id) {
                let object = project.as_object_mut().ok_or("Invalid project")?;
                object.insert("status".into(), Value::String("active".into()));
                object.remove("cancelledAt");
                stamp_entity(object, at, &device_id);
            }
        }
        for section in ensure_array_mut(&mut next, "sections")? {
            if section["projectId"].as_str() == Some(parent_id)
                && has_string_field(section, "projectArchivedAt")
                && section["updatedAt"] == section["projectArchivedAt"]
                && section["deletedAt"] == section["projectArchivedAt"]
                && section["deletedAtBeforeProjectArchive"].is_null()
            {
                let object = section.as_object_mut().ok_or("Invalid section")?;
                for field in [
                    "deletedAt",
                    "deletedAtBeforeProjectArchive",
                    "projectArchivedAt",
                ] {
                    object.remove(field);
                }
                stamp_entity(object, at, &device_id);
            }
        }
        for task in ensure_array_mut(&mut next, "tasks")? {
            if task["id"].as_str() != Some(id) && task["projectId"].as_str() == Some(parent_id) {
                let object = task.as_object_mut().ok_or("Invalid task")?;
                if [
                    "statusBeforeProjectArchive",
                    "completedAtBeforeProjectArchive",
                    "isFocusedTodayBeforeProjectArchive",
                    "projectArchivedAt",
                ]
                .iter()
                .any(|field| object.contains_key(*field))
                {
                    for field in [
                        "statusBeforeProjectArchive",
                        "completedAtBeforeProjectArchive",
                        "isFocusedTodayBeforeProjectArchive",
                        "projectArchivedAt",
                    ] {
                        object.remove(field);
                    }
                    stamp_entity(object, at, &device_id);
                }
            }
        }
    }
    let live = LiveContainers::from_data(&next);
    let mut patch = json!({"projectId":source["projectId"],"sectionId":source["sectionId"],"areaId":source["areaId"]}).as_object().ok_or("Invalid container patch")?.clone();
    normalize_task_container_patch(source.as_object().ok_or("Invalid task")?, &mut patch, &live)?;
    let mut task = source.as_object().ok_or("Invalid task")?.clone();
    for (field, value) in patch {
        if value.is_null() {
            task.remove(&field);
        } else {
            task.insert(field, value);
        }
    }
    task.insert("status".into(), Value::String(status.into()));
    for field in ["completedAt", "cancelledAt", "boardOrder"] {
        task.remove(field);
    }
    if status != "waiting" {
        task.remove("waitingSince");
    } else if !valid_cancellation_timestamp(task.get("waitingSince")) {
        task.insert("waitingSince".into(), Value::String(at.into()));
    }
    if previous == "archived" {
        task.remove("archivedAt");
    }
    if has_string_field(&source, "projectArchivedAt") {
        for field in [
            "statusBeforeProjectArchive",
            "completedAtBeforeProjectArchive",
            "isFocusedTodayBeforeProjectArchive",
            "projectArchivedAt",
        ] {
            task.remove(field);
        }
    }
    if status == "inbox" && task.get("isFocusedToday").and_then(Value::as_bool) == Some(true) {
        task.insert("isFocusedToday".into(), Value::Bool(false));
        task.remove("focusOrder");
    }
    stamp_entity(&mut task, at, &device_id);
    for stored in ensure_array_mut(&mut next, "tasks")? {
        if stored["id"].as_str() == Some(id) {
            *stored = Value::Object(task.clone());
        }
    }
    let rows = changed_project_rows(&before, &next);
    *data = next;
    Ok(rows)
}

fn patch_area_in_data(
    data: &mut Value,
    id: &str,
    patch: &Map<String, Value>,
    now: &str,
) -> Result<ProjectMutationRows, String> {
    let current = live_project_area(data, id).ok_or("Area not found")?.clone();
    if patch.is_empty() {
        return Err("Request patch must include at least one area field".to_string());
    }
    let mut sanitized = Map::new();
    for (field, value) in patch {
        let value = match field.as_str() {
            "name" => {
                let name = value
                    .as_str()
                    .map(trim_area_name)
                    .filter(|name| !name.is_empty())
                    .ok_or("Invalid area field: name")?;
                Value::String(name.to_string())
            }
            "color" | "icon" if value.is_null() || value.is_string() => value.clone(),
            "color" | "icon" => return Err(format!("Invalid area field: {field}")),
            "order" => {
                value
                    .as_f64()
                    .filter(|order| order.is_finite())
                    .ok_or("Invalid area field: order")?;
                value.clone()
            }
            _ => return Err(format!("Unsupported area field: {field}")),
        };
        sanitized.insert(field.clone(), value);
    }
    if let Some(name) = sanitized.get("name").and_then(Value::as_str) {
        let normalized = name.to_lowercase();
        if array_items(data, "areas").iter().any(|area| {
            area.get("id").and_then(Value::as_str) != Some(id)
                && !has_string_field(area, "deletedAt")
                && area
                    .get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|name| trim_area_name(name).to_lowercase() == normalized)
        }) {
            return Err("Area update conflict: another live area has this name".to_string());
        }
    }
    let name = sanitized
        .get("name")
        .or_else(|| current.get("name"))
        .and_then(Value::as_str)
        .ok_or("Invalid area name")?
        .to_string();
    let repaint = sanitized.contains_key("color");
    let repair_title = repaint
        || (sanitized.contains_key("name")
            && name != trim_area_name(current["name"].as_str().unwrap_or_default()));
    let color = sanitized
        .get("color")
        .and_then(Value::as_str)
        .unwrap_or("#94a3b8");
    let title = trim_area_name(&name);
    let target_title = (!title.is_empty()).then_some(title);
    let device_id = writer_id_from_data(data);
    let mut projects = Vec::new();
    if repair_title {
        for project in ensure_array_mut(data, "projects")? {
            if project.get("areaId").and_then(Value::as_str) != Some(id) {
                continue;
            }
            let wants_color = repaint
                && project
                    .get("colorOverride")
                    .and_then(Value::as_str)
                    .is_none()
                && project.get("color").and_then(Value::as_str) != Some(color);
            let wants_title = project.get("areaTitle").and_then(Value::as_str) != target_title;
            if !wants_color && !wants_title {
                continue;
            }
            let project = project.as_object_mut().ok_or("Invalid project")?;
            if wants_color {
                project.insert("color".to_string(), json!(color));
            }
            if wants_title {
                if title.is_empty() {
                    project.remove("areaTitle");
                } else {
                    project.insert("areaTitle".to_string(), json!(title));
                }
            }
            project.insert("updatedAt".to_string(), json!(now));
            bump_task_revision(project, &device_id);
            projects.push(Value::Object(project.clone()));
        }
    }
    let mut area = current.as_object().cloned().ok_or("Invalid area")?;
    for (field, value) in sanitized {
        if value.is_null() {
            area.remove(&field);
        } else {
            area.insert(field, value);
        }
    }
    area.insert("updatedAt".to_string(), json!(now));
    bump_task_revision(&mut area, &device_id);
    let area = Value::Object(area);
    for item in ensure_array_mut(data, "areas")? {
        if item.get("id").and_then(Value::as_str) == Some(id) {
            *item = area.clone();
        }
    }
    Ok(ProjectMutationRows {
        areas: vec![area],
        projects,
        ..ProjectMutationRows::default()
    })
}

pub(crate) fn sanitize_project_fields(
    fields: &Map<String, Value>,
    allow_title: bool,
) -> Result<Map<String, Value>, String> {
    if allow_title && fields.is_empty() {
        return Err("Request patch must include at least one project field".to_string());
    }
    let mut sanitized = Map::new();
    for (key, value) in fields {
        let normalized = match key.as_str() {
            "title" if allow_title => {
                let title = value
                    .as_str()
                    .map(str::trim)
                    .filter(|title| !title.is_empty())
                    .ok_or_else(|| "Invalid project field: title".to_string())?;
                if js_string_length(title) > MAX_TASK_TITLE_LENGTH {
                    return Err(format!(
                        "Project title too long (max {MAX_TASK_TITLE_LENGTH} characters)"
                    ));
                }
                Value::String(title.to_string())
            }
            "areaId" => {
                if value.is_null() {
                    Value::Null
                } else {
                    let area_id = value
                        .as_str()
                        .map(str::trim)
                        .filter(|area_id| !area_id.is_empty())
                        .ok_or_else(|| "Invalid project field: areaId".to_string())?;
                    Value::String(area_id.to_string())
                }
            }
            "colorOverride" => {
                if !value.is_null()
                    && !value.as_str().is_some_and(|color| {
                        color.len() == 7
                            && color.starts_with('#')
                            && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                    })
                {
                    return Err("Invalid project field: colorOverride".to_string());
                }
                value.clone()
            }
            "color" => {
                let color = value
                    .as_str()
                    .filter(|color| !color.trim().is_empty())
                    .ok_or_else(|| "Invalid project field: color".to_string())?;
                Value::String(color.to_string())
            }
            "status" => {
                let status = value
                    .as_str()
                    .filter(|status| {
                        matches!(*status, "active" | "someday" | "waiting" | "archived")
                    })
                    .ok_or_else(|| "Invalid project field: status".to_string())?;
                Value::String(status.to_string())
            }
            "isSequential" => Value::Bool(
                value
                    .as_bool()
                    .ok_or_else(|| "Invalid project field: isSequential".to_string())?,
            ),
            "sequentialScope" => {
                let scope = value
                    .as_str()
                    .filter(|scope| matches!(*scope, "project" | "section"))
                    .ok_or_else(|| "Invalid project field: sequentialScope".to_string())?;
                Value::String(scope.to_string())
            }
            "order" => {
                let order = value
                    .as_f64()
                    .filter(|order| order.is_finite())
                    .and_then(serde_json::Number::from_f64)
                    .ok_or_else(|| "Invalid project field: order".to_string())?;
                Value::Number(order)
            }
            _ => return Err(format!("Unsupported project field: {key}")),
        };
        sanitized.insert(key.clone(), normalized);
    }
    Ok(sanitized)
}

fn create_project_from_body(
    body: &Map<String, Value>,
    data: &Value,
) -> Result<Map<String, Value>, String> {
    for key in body.keys() {
        if !matches!(key.as_str(), "title" | "props") {
            return Err(format!("Unsupported project field: {key}"));
        }
    }
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .ok_or_else(|| "Project title is required".to_string())?;
    if js_string_length(title) > MAX_TASK_TITLE_LENGTH {
        return Err(format!(
            "Project title too long (max {MAX_TASK_TITLE_LENGTH} characters)"
        ));
    }
    let empty_props = Map::new();
    let props = match body.get("props") {
        None => &empty_props,
        Some(Value::Object(props)) => props,
        Some(_) => return Err("Invalid project props".to_string()),
    };
    let props = sanitize_project_fields(props, false)?;
    let area_id = props.get("areaId").and_then(Value::as_str);
    let area = match area_id {
        Some(area_id) => Some(live_project_area(data, area_id).ok_or("Area not found")?),
        None => None,
    };
    let default_sequential = data
        .get("settings")
        .and_then(|settings| settings.get("gtd"))
        .and_then(|gtd| gtd.get("defaultProjectFlowMode"))
        .and_then(Value::as_str)
        == Some("sequential");
    let now = now_iso();
    let mut project = Map::new();
    project.insert("id".to_string(), Value::String(generate_uuid_v4()));
    project.insert("title".to_string(), Value::String(title.to_string()));
    project.insert(
        "status".to_string(),
        props
            .get("status")
            .cloned()
            .unwrap_or_else(|| Value::String("active".to_string())),
    );
    project.insert(
        "color".to_string(),
        props
            .get("colorOverride")
            .filter(|value| value.is_string())
            .cloned()
            .or_else(|| {
                area.and_then(|area| area.get("color"))
                    .filter(|value| value.is_string())
                    .cloned()
            })
            .or_else(|| props.get("color").cloned())
            .unwrap_or_else(|| Value::String(DEFAULT_PROJECT_COLOR.to_string())),
    );
    project.insert(
        "order".to_string(),
        props
            .get("order")
            .cloned()
            .or_else(|| data.get(PROJECT_MUTATION_NEXT_ORDER_KEY).cloned())
            .unwrap_or_else(|| Value::Number(0.into())),
    );
    if let Some(value) = props.get("colorOverride") {
        project.insert("colorOverride".to_string(), value.clone());
    }
    project.insert("tagIds".to_string(), Value::Array(Vec::new()));
    project.insert(
        "isSequential".to_string(),
        props
            .get("isSequential")
            .cloned()
            .unwrap_or(Value::Bool(default_sequential)),
    );
    project.insert("isFocused".to_string(), Value::Bool(false));
    if let Some(scope) = props.get("sequentialScope") {
        project.insert("sequentialScope".to_string(), scope.clone());
    }
    if let Some(area_id) = area_id {
        project.insert("areaId".to_string(), Value::String(area_id.to_string()));
    }
    if let Some(area_title) = area
        .and_then(|area| area.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        project.insert(
            "areaTitle".to_string(),
            Value::String(area_title.to_string()),
        );
    }
    project.insert("rev".to_string(), Value::Number(1.into()));
    project.insert(
        "revBy".to_string(),
        Value::String(writer_id_from_data(data)),
    );
    project.insert("createdAt".to_string(), Value::String(now.clone()));
    if project.get("status").and_then(Value::as_str) == Some("archived") {
        project.insert("archivedAt".to_string(), Value::String(now.clone()));
    }
    project.insert("updatedAt".to_string(), Value::String(now));
    Ok(project)
}

fn valid_cancellation_timestamp(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|timestamp| {
        timestamp.as_bytes().get(10) == Some(&b'T')
            && OffsetDateTime::parse(timestamp, &Rfc3339).is_ok()
    })
}

fn is_non_terminal_task_status(status: &str) -> bool {
    matches!(
        status,
        "inbox" | "next" | "waiting" | "someday" | "reference"
    )
}

fn apply_project_archive_to_task(
    task: &mut Map<String, Value>,
    archived_at: &str,
    device_id: &str,
    cancellation_at: Option<&str>,
) {
    let previous_status = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("inbox")
        .to_string();
    task.insert(
        "statusBeforeProjectArchive".to_string(),
        Value::String(previous_status),
    );
    if let Some(completed_at) = task.get("completedAt").cloned() {
        task.insert("completedAtBeforeProjectArchive".to_string(), completed_at);
    } else {
        task.remove("completedAtBeforeProjectArchive");
    }
    if let Some(focused) = task.get("isFocusedToday").cloned() {
        task.insert("isFocusedTodayBeforeProjectArchive".to_string(), focused);
    } else {
        task.remove("isFocusedTodayBeforeProjectArchive");
    }
    task.insert(
        "projectArchivedAt".to_string(),
        Value::String(archived_at.to_string()),
    );
    task.insert(
        "archivedAt".to_string(),
        Value::String(archived_at.to_string()),
    );
    task.insert("isFocusedToday".to_string(), Value::Bool(false));
    task.remove("focusOrder");
    if let Some(cancelled_at) = cancellation_at {
        task.insert("status".to_string(), Value::String("archived".to_string()));
        task.insert(
            "cancelledAt".to_string(),
            Value::String(cancelled_at.to_string()),
        );
        task.remove("completedAt");
    } else {
        task.insert("status".to_string(), Value::String("done".to_string()));
        task.insert(
            "completedAt".to_string(),
            Value::String(archived_at.to_string()),
        );
        task.remove("cancelledAt");
    }
    task.insert(
        "updatedAt".to_string(),
        Value::String(archived_at.to_string()),
    );
    bump_task_revision(task, device_id);
}

fn restore_task_from_project_archive(
    task: &mut Map<String, Value>,
    restored_at: &str,
    device_id: &str,
) -> bool {
    let Some(previous_status) = task
        .get("statusBeforeProjectArchive")
        .and_then(Value::as_str)
        .filter(|status| is_non_terminal_task_status(status))
        .map(str::to_string)
    else {
        return false;
    };
    let Some(archived_at) = task
        .get("projectArchivedAt")
        .and_then(Value::as_str)
        .map(str::to_string)
    else {
        return false;
    };
    if has_non_empty_string(task, "deletedAt")
        || task.get("updatedAt").and_then(Value::as_str) != Some(archived_at.as_str())
    {
        return false;
    }
    let status = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("inbox");
    let completed_by_project = status == "done"
        && !valid_cancellation_timestamp(task.get("cancelledAt"))
        && task.get("completedAt").and_then(Value::as_str) == Some(archived_at.as_str());
    let cancelled_by_project = status == "archived"
        && valid_cancellation_timestamp(task.get("cancelledAt"))
        && !has_non_empty_string(task, "completedAt");
    if !completed_by_project && !cancelled_by_project {
        return false;
    }
    task.insert("status".to_string(), Value::String(previous_status));
    if let Some(completed_at) = task.get("completedAtBeforeProjectArchive").cloned() {
        task.insert("completedAt".to_string(), completed_at);
    } else {
        task.remove("completedAt");
    }
    task.remove("cancelledAt");
    let focused = task
        .get("isFocusedTodayBeforeProjectArchive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    task.insert("isFocusedToday".to_string(), Value::Bool(focused));
    task.remove("statusBeforeProjectArchive");
    task.remove("completedAtBeforeProjectArchive");
    task.remove("isFocusedTodayBeforeProjectArchive");
    task.remove("projectArchivedAt");
    task.remove("archivedAt");
    task.insert(
        "updatedAt".to_string(),
        Value::String(restored_at.to_string()),
    );
    bump_task_revision(task, device_id);
    true
}

fn apply_project_lifecycle_to_children(
    data: &mut Value,
    project_id: &str,
    previous_status: &str,
    next_status: &str,
    operation_at: &str,
    device_id: &str,
    cancellation_at: Option<&str>,
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let entered_archive = previous_status != "archived" && next_status == "archived";
    let reactivated = previous_status == "archived" && next_status != "archived";
    if !entered_archive && !reactivated {
        return Ok((Vec::new(), Vec::new()));
    }

    let project_section_ids: HashSet<String> = data
        .get("sections")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|section| section.get("projectId").and_then(Value::as_str) == Some(project_id))
        .filter_map(|section| {
            section
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect();
    let mut changed_tasks = Vec::new();
    for task in ensure_array_mut(data, "tasks")? {
        let Some(task_object) = task.as_object_mut() else {
            continue;
        };
        let task_project_id = task_object.get("projectId").and_then(Value::as_str);
        let section_owned = task_object
            .get("sectionId")
            .and_then(Value::as_str)
            .is_some_and(|section_id| project_section_ids.contains(section_id));
        let needs_owner_repair = task_project_id.map_or(true, str::is_empty) && section_owned;
        let belongs_to_project = task_project_id == Some(project_id) || needs_owner_repair;
        if !belongs_to_project {
            continue;
        }
        if has_non_empty_string(task_object, "deletedAt") {
            continue;
        }
        if entered_archive {
            if needs_owner_repair {
                task_object.insert(
                    "projectId".to_string(),
                    Value::String(project_id.to_string()),
                );
            }
            let status = task_object
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("inbox");
            if !matches!(status, "inbox" | "next" | "waiting" | "someday") {
                let needs_archive_stamp = matches!(status, "done" | "reference")
                    && !has_non_empty_string(task_object, "archivedAt");
                if needs_archive_stamp {
                    task_object.insert(
                        "archivedAt".to_string(),
                        Value::String(operation_at.to_string()),
                    );
                }
                if needs_archive_stamp || needs_owner_repair {
                    task_object.insert(
                        "updatedAt".to_string(),
                        Value::String(operation_at.to_string()),
                    );
                    bump_task_revision(task_object, device_id);
                    changed_tasks.push(Value::Object(task_object.clone()));
                }
                continue;
            }
            apply_project_archive_to_task(task_object, operation_at, device_id, cancellation_at);
            changed_tasks.push(Value::Object(task_object.clone()));
        } else {
            let mut changed =
                restore_task_from_project_archive(task_object, operation_at, device_id);
            if !changed
                && matches!(
                    task_object.get("status").and_then(Value::as_str),
                    Some("done" | "reference")
                )
                && has_non_empty_string(task_object, "archivedAt")
            {
                task_object.remove("archivedAt");
                task_object.insert(
                    "updatedAt".to_string(),
                    Value::String(operation_at.to_string()),
                );
                bump_task_revision(task_object, device_id);
                changed = true;
            }
            if needs_owner_repair {
                task_object.insert(
                    "projectId".to_string(),
                    Value::String(project_id.to_string()),
                );
                if !changed {
                    task_object.insert(
                        "updatedAt".to_string(),
                        Value::String(operation_at.to_string()),
                    );
                    bump_task_revision(task_object, device_id);
                }
                changed = true;
            }
            if changed {
                changed_tasks.push(Value::Object(task_object.clone()));
            }
        }
    }

    let mut changed_sections = Vec::new();
    for section in ensure_array_mut(data, "sections")? {
        let Some(section_object) = section.as_object_mut() else {
            continue;
        };
        if section_object.get("projectId").and_then(Value::as_str) != Some(project_id) {
            continue;
        }
        if entered_archive {
            if has_non_empty_string(section_object, "deletedAt") {
                continue;
            }
            section_object.remove("deletedAtBeforeProjectArchive");
            section_object.insert(
                "deletedAt".to_string(),
                Value::String(operation_at.to_string()),
            );
            section_object.insert(
                "projectArchivedAt".to_string(),
                Value::String(operation_at.to_string()),
            );
        } else {
            let Some(archived_at) = section_object
                .get("projectArchivedAt")
                .and_then(Value::as_str)
                .map(str::to_string)
            else {
                continue;
            };
            let was_live = section_object
                .get("deletedAtBeforeProjectArchive")
                .map_or(true, Value::is_null);
            if !was_live
                || section_object.get("updatedAt").and_then(Value::as_str)
                    != Some(archived_at.as_str())
                || section_object.get("deletedAt").and_then(Value::as_str)
                    != Some(archived_at.as_str())
            {
                continue;
            }
            section_object.remove("deletedAt");
            section_object.remove("deletedAtBeforeProjectArchive");
            section_object.remove("projectArchivedAt");
        }
        section_object.insert(
            "updatedAt".to_string(),
            Value::String(operation_at.to_string()),
        );
        bump_task_revision(section_object, device_id);
        changed_sections.push(Value::Object(section_object.clone()));
    }
    Ok((changed_tasks, changed_sections))
}

pub(crate) fn patch_project_in_data(
    data: &mut Value,
    project_id: &str,
    patch: &Map<String, Value>,
) -> Result<(Value, Vec<Value>, Vec<Value>), String> {
    let current = find_project(data, project_id).ok_or_else(|| "Project not found".to_string())?;
    if has_string_field(&current, "purgedAt") {
        return Err("Project update conflict: purged project cannot be updated".to_string());
    }
    if has_string_field(&current, "deletedAt") {
        return Err(
            "Project update conflict: use POST /projects/:id/restore before updating it"
                .to_string(),
        );
    }
    let mut project = current
        .as_object()
        .cloned()
        .ok_or_else(|| "Project is invalid".to_string())?;
    let sanitized = sanitize_project_fields(patch, true)?;
    let previous_status = project
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("active")
        .to_string();
    let next_status = sanitized
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or(&previous_status)
        .to_string();
    let previous_area_id = project
        .get("areaId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let next_area_id = if sanitized.contains_key("areaId") {
        sanitized
            .get("areaId")
            .and_then(Value::as_str)
            .map(str::to_string)
    } else {
        previous_area_id.clone()
    };
    let area_title = if sanitized.contains_key("areaId") {
        match next_area_id.as_deref() {
            Some(area_id) => live_project_area(data, area_id)
                .ok_or("Area not found")?
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string),
            None => None,
        }
    } else {
        None
    };
    let area_changed = sanitized.contains_key("areaId") && next_area_id != previous_area_id;
    let now = now_iso();
    let device_id = writer_id_from_data(data);

    for (key, value) in sanitized {
        if value.is_null() {
            project.remove(&key);
        } else {
            project.insert(key, value);
        }
    }
    if patch.contains_key("areaId") || patch.contains_key("colorOverride") {
        let color = project
            .get("colorOverride")
            .and_then(Value::as_str)
            .or_else(|| {
                next_area_id
                    .as_deref()
                    .and_then(|id| live_project_area(data, id))
                    .and_then(|area| area.get("color"))
                    .and_then(Value::as_str)
            })
            .unwrap_or(DEFAULT_PROJECT_COLOR)
            .to_string();
        project.insert("color".to_string(), json!(color));
    }
    if area_changed && !patch.contains_key("order") {
        let order = data
            .get(PROJECT_MUTATION_NEXT_ORDER_KEY)
            .cloned()
            .unwrap_or_else(|| Value::Number(0.into()));
        project.insert("order".to_string(), order);
    }
    if patch.contains_key("areaId") {
        if let Some(area_title) = area_title {
            project.insert("areaTitle".to_string(), Value::String(area_title));
        } else {
            project.remove("areaTitle");
        }
    }
    if next_status != previous_status && next_status != "active" {
        project.insert("isFocused".to_string(), Value::Bool(false));
    }
    let cancellation_at =
        if next_status == "archived" && valid_cancellation_timestamp(project.get("cancelledAt")) {
            project
                .get("cancelledAt")
                .and_then(Value::as_str)
                .map(str::to_string)
        } else {
            project.remove("cancelledAt");
            None
        };
    if next_status == "archived" {
        project.insert("isFocused".to_string(), Value::Bool(false));
    }
    if previous_status != "archived" && next_status == "archived" {
        project.insert("archivedAt".to_string(), Value::String(now.clone()));
    } else if previous_status == "archived" && next_status != "archived" {
        project.remove("archivedAt");
    }
    let (changed_tasks, changed_sections) = apply_project_lifecycle_to_children(
        data,
        project_id,
        &previous_status,
        &next_status,
        &now,
        &device_id,
        cancellation_at.as_deref(),
    )?;
    project.insert("updatedAt".to_string(), Value::String(now));
    bump_task_revision(&mut project, &device_id);

    let projects = ensure_array_mut(data, "projects")?;
    let stored = projects
        .iter_mut()
        .find(|candidate| candidate.get("id").and_then(Value::as_str) == Some(project_id))
        .ok_or_else(|| "Project not found".to_string())?;
    *stored = Value::Object(project.clone());
    Ok((Value::Object(project), changed_tasks, changed_sections))
}

pub(crate) fn apply_project_delete_or_restore(
    data: &mut Value,
    project_id: &str,
    restore: bool,
) -> Result<ProjectMutationRows, String> {
    let now = now_iso();
    let device_id = writer_id_from_data(data);
    apply_project_delete_or_restore_at(data, project_id, restore, &now, &device_id)
}

fn apply_project_delete_or_restore_at(
    data: &mut Value,
    project_id: &str,
    restore: bool,
    now: &str,
    device_id: &str,
) -> Result<ProjectMutationRows, String> {
    let current = find_project(data, project_id).ok_or("Project not found")?;
    if has_string_field(&current, "purgedAt") {
        return Err("Project update conflict: purged project cannot be changed".to_string());
    }
    let deleted_at = current
        .get("deletedAt")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    if restore != deleted_at.is_some() {
        return Ok(ProjectMutationRows::default());
    }
    let mut project = current.as_object().cloned().ok_or("Project is invalid")?;
    if restore {
        project.remove("deletedAt");
        project.remove("purgedAt");
        let area = project
            .get("areaId")
            .and_then(Value::as_str)
            .and_then(|id| live_project_area(data, id));
        if let Some(area) = area {
            if !has_string_field(&Value::Object(project.clone()), "areaTitle") {
                if let Some(name) = area.get("name") {
                    project.insert("areaTitle".to_string(), name.clone());
                }
            }
        } else {
            if project.get("areaId").and_then(Value::as_str).is_some() {
                let color = project
                    .get("colorOverride")
                    .and_then(Value::as_str)
                    .unwrap_or(DEFAULT_PROJECT_COLOR)
                    .to_string();
                project.insert("color".to_string(), json!(color));
            }
            project.remove("areaId");
            project.remove("areaTitle");
        }
    } else {
        project.insert("deletedAt".to_string(), json!(now));
    }
    project.insert("updatedAt".to_string(), json!(now));
    bump_task_revision(&mut project, device_id);
    let mut changed = ProjectMutationRows::default();
    let mut section_ids = HashSet::new();
    let mut live_section_ids = HashSet::new();
    for section in ensure_array_mut(data, "sections")? {
        if section.get("projectId").and_then(Value::as_str) != Some(project_id) {
            continue;
        }
        if let Some(id) = section.get("id").and_then(Value::as_str) {
            section_ids.insert(id.to_string());
        }
        let matches_cascade =
            restore && section.get("deletedAt").and_then(Value::as_str) == deleted_at.as_deref();
        if !has_string_field(section, "purgedAt")
            && (matches_cascade || (!restore && !has_string_field(section, "deletedAt")))
        {
            if let Some(object) = section.as_object_mut() {
                if restore {
                    object.remove("deletedAt");
                } else {
                    object.insert("deletedAt".to_string(), json!(now));
                }
                object.insert("updatedAt".to_string(), json!(now));
                bump_task_revision(object, device_id);
                changed.sections.push(section.clone());
            }
        }
        if !has_string_field(section, "deletedAt") && !has_string_field(section, "purgedAt") {
            if let Some(id) = section.get("id").and_then(Value::as_str) {
                live_section_ids.insert(id.to_string());
            }
        }
    }
    for task in ensure_array_mut(data, "tasks")? {
        if has_string_field(task, "purgedAt") {
            continue;
        }
        let owns_project = task.get("projectId").and_then(Value::as_str) == Some(project_id);
        let owns_section = task
            .get("sectionId")
            .and_then(Value::as_str)
            .is_some_and(|id| section_ids.contains(id));
        let should_change = if restore {
            owns_project && task.get("deletedAt").and_then(Value::as_str) == deleted_at.as_deref()
        } else {
            !has_string_field(task, "deletedAt") && (owns_project || owns_section)
        };
        if !should_change {
            continue;
        }
        if let Some(object) = task.as_object_mut() {
            if restore {
                object.remove("deletedAt");
                if !object
                    .get("sectionId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| live_section_ids.contains(id))
                {
                    object.remove("sectionId");
                }
            } else {
                object.remove("projectId");
                object.remove("sectionId");
            }
            object.insert("updatedAt".to_string(), json!(now));
            bump_task_revision(object, device_id);
            changed.tasks.push(task.clone());
        }
    }
    let updated = Value::Object(project);
    let stored = ensure_array_mut(data, "projects")?
        .iter_mut()
        .find(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
        .ok_or("Project not found")?;
    *stored = updated.clone();
    changed.projects.push(updated);
    Ok(changed)
}

fn recurrence_completion_refusal(
    data: &Value,
    task_id: &str,
    completed_at: &str,
) -> Option<ApiResponse> {
    let task = find_task(data, task_id)?;
    let task_object = task.as_object()?;
    let previous_status = task_object
        .get("status")
        .and_then(|value| value.as_str())
        .unwrap_or("inbox");
    if !should_create_recurring_follow_up("complete", previous_status) {
        return None;
    }
    create_next_recurring_task_for_local_api(task_object, completed_at, previous_status)
        .err()
        .map(|_| recurrence_app_refusal_response())
}

fn recurrence_app_refusal_response() -> ApiResponse {
    ApiResponse {
        status: 409,
        etag: None,
        body: json!({
            "error": "This recurring task requires the desktop app for this operation.",
            "code": RECURRENCE_REQUIRES_APP,
        }),
    }
}

fn update_task_in_data<F>(data: &mut Value, task_id: &str, update: F) -> Result<Value, String>
where
    F: FnOnce(&mut Map<String, Value>) -> Result<(), String>,
{
    let tasks = ensure_array_mut(data, "tasks")?;
    let task = tasks
        .iter_mut()
        .find(|task| task.get("id").and_then(|value| value.as_str()) == Some(task_id))
        .ok_or_else(|| "Task not found".to_string())?;
    let task_object = task
        .as_object_mut()
        .ok_or_else(|| "Task is invalid".to_string())?;
    update(task_object)?;
    Ok(Value::Object(task_object.clone()))
}

#[derive(Default)]
struct LiveContainers {
    project_ids: std::collections::HashSet<String>,
    archived_project_ids: std::collections::HashSet<String>,
    repeating_project_ids: std::collections::HashSet<String>,
    section_project_ids: std::collections::HashMap<String, String>,
    archived_section_project_ids: std::collections::HashMap<String, String>,
    section_owner_project_ids: std::collections::HashMap<String, String>,
    area_ids: std::collections::HashSet<String>,
    next_project_orders: std::collections::HashMap<String, f64>,
}

impl LiveContainers {
    fn from_data(data: &Value) -> Self {
        let project_ids: std::collections::HashSet<String> = array_items(data, "projects")
            .into_iter()
            .filter(|project| {
                !has_string_field(project, "deletedAt") && !has_string_field(project, "purgedAt")
            })
            .filter_map(|project| {
                project
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .collect();
        let archived_project_ids: std::collections::HashSet<String> = array_items(data, "projects")
            .into_iter()
            .filter(|project| project.get("status").and_then(Value::as_str) == Some("archived"))
            .filter_map(|project| {
                project
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .collect();
        let repeating_project_ids = data["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|project| {
                project["repeatAfterCount"]
                    .as_u64()
                    .is_some_and(|count| count > 0)
            })
            .filter_map(|project| project["id"].as_str().map(str::to_string))
            .collect();
        let section_owner_project_ids = array_items(data, "sections")
            .into_iter()
            .filter_map(|section| {
                let id = section.get("id").and_then(Value::as_str)?.to_string();
                let project_id = section
                    .get("projectId")
                    .and_then(Value::as_str)?
                    .to_string();
                Some((id, project_id))
            })
            .collect();
        let section_project_ids = array_items(data, "sections")
            .into_iter()
            .filter(|section| !has_string_field(section, "deletedAt"))
            .filter_map(|section| {
                let id = section.get("id").and_then(Value::as_str)?.to_string();
                let project_id = section
                    .get("projectId")
                    .and_then(Value::as_str)?
                    .to_string();
                project_ids
                    .contains(&project_id)
                    .then_some((id, project_id))
            })
            .collect();
        let archived_section_project_ids = array_items(data, "sections")
            .into_iter()
            .filter_map(|section| {
                let archived_at = section
                    .get("projectArchivedAt")
                    .and_then(Value::as_str)
                    .filter(|timestamp| !timestamp.is_empty())?;
                if section.get("deletedAt").and_then(Value::as_str) != Some(archived_at) {
                    return None;
                }
                let id = section.get("id").and_then(Value::as_str)?.to_string();
                let project_id = section
                    .get("projectId")
                    .and_then(Value::as_str)?
                    .to_string();
                (project_ids.contains(&project_id) && archived_project_ids.contains(&project_id))
                    .then_some((id, project_id))
            })
            .collect();
        let area_ids = array_items(data, "areas")
            .into_iter()
            .filter(|area| !has_string_field(area, "deletedAt"))
            .filter_map(|area| area.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        let mut next_project_orders: std::collections::HashMap<String, f64> = project_ids
            .iter()
            .map(|project_id| (project_id.clone(), 0.0))
            .collect::<std::collections::HashMap<_, _>>();
        for task in array_items(data, "tasks") {
            if has_string_field(&task, "deletedAt") || has_string_field(&task, "purgedAt") {
                continue;
            }
            let Some(project_id) = task.get("projectId").and_then(Value::as_str) else {
                continue;
            };
            if !project_ids.contains(project_id) {
                continue;
            }
            let order = task
                .get("order")
                .and_then(Value::as_f64)
                .or_else(|| task.get("orderNum").and_then(Value::as_f64))
                .filter(|order| order.is_finite())
                .unwrap_or(-1.0);
            let next = order + 1.0;
            next_project_orders
                .entry(project_id.to_string())
                .and_modify(|existing| {
                    if next > *existing {
                        *existing = next;
                    }
                })
                .or_insert(next);
        }
        if let Some(reserved) = data
            .get(TASK_MUTATION_PROJECT_NEXT_ORDERS_KEY)
            .and_then(Value::as_object)
        {
            for (project_id, value) in reserved {
                let Some(next) = value.as_f64().filter(|next| next.is_finite()) else {
                    continue;
                };
                if project_ids.contains(project_id) {
                    next_project_orders.insert(project_id.clone(), next);
                }
            }
        }
        Self {
            project_ids,
            archived_project_ids,
            repeating_project_ids,
            section_project_ids,
            archived_section_project_ids,
            section_owner_project_ids,
            area_ids,
            next_project_orders,
        }
    }

    fn task_project_id<'a>(
        &'a self,
        project: Option<&'a Value>,
        section: Option<&Value>,
    ) -> Option<&'a str> {
        project.and_then(Value::as_str).or_else(|| {
            section
                .and_then(Value::as_str)
                .and_then(|id| self.section_project_ids.get(id))
                .map(String::as_str)
        })
    }

    fn validate_task_recurrence(
        &self,
        project_id: Option<&str>,
        recurrence: Option<&Value>,
    ) -> Result<(), String> {
        if self.project_repeats(project_id) && recurrence.is_some_and(has_individual_recurrence) {
            log::info!("Desktop Local API rejected individual recurrence in a repeating project extra.releaseCheck=v1.3.10/local-api-repeating-project-step outcome=rejected");
            return Err("Invalid task recurrence: this project repeats as a whole. Turn off individual task recurrence first.".into());
        }
        Ok(())
    }

    fn project_repeats(&self, project_id: Option<&str>) -> bool {
        project_id.is_some_and(|id| self.repeating_project_ids.contains(id))
    }
}

fn normalize_optional_container_id(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn finite_order_number(value: f64) -> Option<serde_json::Number> {
    if !value.is_finite() {
        return None;
    }
    if value.fract() == 0.0 && value >= i64::MIN as f64 && value <= i64::MAX as f64 {
        return Some((value as i64).into());
    }
    serde_json::Number::from_f64(value)
}

struct ResolvedContainers {
    project_id: Option<String>,
    section_id: Option<String>,
    area_id: Option<String>,
}

fn resolve_task_container_hierarchy(
    project_id: Option<String>,
    section_id: Option<String>,
    area_id: Option<String>,
    section_project_id: Option<String>,
) -> ResolvedContainers {
    let mut next_project_id = project_id;
    let mut next_section_id = section_id;
    let mut next_area_id = area_id;

    if next_section_id.is_some() {
        if section_project_id.is_none() {
            next_section_id = None;
        } else if next_project_id.is_none() {
            next_project_id = section_project_id;
            next_area_id = None;
        } else if section_project_id != next_project_id {
            next_section_id = None;
        }
    }

    if next_area_id.is_some() && next_project_id.is_some() {
        next_area_id = None;
    }

    ResolvedContainers {
        project_id: next_project_id,
        section_id: next_section_id,
        area_id: next_area_id,
    }
}

fn set_or_remove_string(task: &mut Map<String, Value>, key: &str, value: Option<String>) {
    match value {
        Some(value) => {
            task.insert(key.to_string(), Value::String(value));
        }
        None => {
            task.remove(key);
        }
    }
}

fn archived_section_reference_project_id(
    task: &Map<String, Value>,
    section_id: &str,
    live: &LiveContainers,
) -> Option<String> {
    if !matches!(
        task.get("status").and_then(Value::as_str),
        Some("done" | "archived" | "reference")
    ) {
        return None;
    }
    let task_project_id = normalize_optional_container_id(task.get("projectId"))?;
    let section_project_id = live.archived_section_project_ids.get(section_id)?;
    (section_project_id == &task_project_id).then(|| section_project_id.clone())
}

fn normalize_created_task_containers(
    task: &mut Map<String, Value>,
    live: &LiveContainers,
) -> Result<(), String> {
    let project_id = normalize_optional_container_id(task.get("projectId"));
    if project_id
        .as_ref()
        .is_some_and(|id| !live.project_ids.contains(id))
    {
        return Err("Invalid task projectId: Project not found".to_string());
    }

    let section_id = normalize_optional_container_id(task.get("sectionId"));
    let section_project_id = section_id
        .as_ref()
        .and_then(|id| live.section_project_ids.get(id))
        .cloned();
    if section_id.is_some() && section_project_id.is_none() {
        return Err("Invalid task sectionId: Section not found".to_string());
    }
    if project_id.is_some() && section_project_id.is_some() && project_id != section_project_id {
        return Err("Invalid task sectionId: Section does not belong to project".to_string());
    }

    let area_id = normalize_optional_container_id(task.get("areaId"));
    let resolved =
        resolve_task_container_hierarchy(project_id, section_id, area_id, section_project_id);
    if resolved.project_id.is_none()
        && resolved
            .area_id
            .as_ref()
            .is_some_and(|id| !live.area_ids.contains(id))
    {
        return Err("Invalid task areaId: Area not found".to_string());
    }

    set_or_remove_string(task, "projectId", resolved.project_id);
    set_or_remove_string(task, "sectionId", resolved.section_id);
    set_or_remove_string(task, "areaId", resolved.area_id);
    Ok(())
}

fn normalize_task_container_patch(
    task: &Map<String, Value>,
    patch: &mut Map<String, Value>,
    live: &LiveContainers,
) -> Result<(), String> {
    let has_project_update = patch.contains_key("projectId");
    let has_section_update = patch.contains_key("sectionId");
    let has_area_update = patch.contains_key("areaId");
    let has_order_update = patch.contains_key("order") || patch.contains_key("orderNum");
    if !has_project_update && !has_section_update && !has_area_update {
        return Ok(());
    }

    let current_project_id = normalize_optional_container_id(task.get("projectId"));
    let current_section_id = normalize_optional_container_id(task.get("sectionId"));
    let current_area_id = normalize_optional_container_id(task.get("areaId"));
    let next_project_id = if has_project_update {
        normalize_optional_container_id(patch.get("projectId"))
    } else {
        current_project_id.clone()
    };
    let project_changed = current_project_id != next_project_id;
    let candidate_section_id = if has_section_update {
        normalize_optional_container_id(patch.get("sectionId"))
    } else if has_project_update && project_changed {
        None
    } else {
        current_section_id
    };
    let candidate_area_id = if has_area_update {
        normalize_optional_container_id(patch.get("areaId"))
    } else if has_project_update && project_changed && next_project_id.is_some() {
        None
    } else {
        current_area_id
    };

    if next_project_id
        .as_ref()
        .is_some_and(|id| !live.project_ids.contains(id))
    {
        return Err("Invalid task projectId: Project not found".to_string());
    }
    let mut section_project_id = candidate_section_id
        .as_ref()
        .and_then(|id| live.section_project_ids.get(id))
        .cloned();
    if section_project_id.is_none() && !has_section_update {
        section_project_id = candidate_section_id
            .as_ref()
            .and_then(|id| archived_section_reference_project_id(task, id, live));
    }
    if candidate_section_id.is_some() && section_project_id.is_none() {
        return Err("Invalid task sectionId: Section not found".to_string());
    }
    if next_project_id.is_some()
        && section_project_id.is_some()
        && next_project_id != section_project_id
    {
        return Err("Invalid task sectionId: Section does not belong to project".to_string());
    }

    let resolved = resolve_task_container_hierarchy(
        next_project_id,
        candidate_section_id,
        candidate_area_id,
        section_project_id,
    );
    if resolved.project_id.is_none()
        && resolved
            .area_id
            .as_ref()
            .is_some_and(|id| !live.area_ids.contains(id))
    {
        return Err("Invalid task areaId: Area not found".to_string());
    }

    let mut set_patch_value = |key: &str, value: Option<String>| match value {
        Some(value) => patch.insert(key.to_string(), Value::String(value)),
        None => patch.insert(key.to_string(), Value::Null),
    };
    set_patch_value("projectId", resolved.project_id.clone());
    set_patch_value("sectionId", resolved.section_id);
    set_patch_value("areaId", resolved.area_id);
    if project_changed && resolved.project_id.is_none() {
        patch.insert("order".to_string(), Value::Null);
        patch.insert("orderNum".to_string(), Value::Null);
    } else if project_changed && !has_order_update {
        if let Some(order) = resolved
            .project_id
            .as_ref()
            .and_then(|project_id| live.next_project_orders.get(project_id))
            .and_then(|order| finite_order_number(*order))
        {
            patch.insert("order".to_string(), Value::Number(order.clone()));
            patch.insert("orderNum".to_string(), Value::Number(order));
        }
    }
    Ok(())
}

fn reject_actionable_task_in_archived_project(
    task: &Map<String, Value>,
    patch: &Map<String, Value>,
    live: &LiveContainers,
) -> Result<(), String> {
    let final_project_id = if patch.contains_key("projectId") {
        normalize_optional_container_id(patch.get("projectId"))
    } else {
        normalize_optional_container_id(task.get("projectId"))
    };
    let final_section_id = if patch.contains_key("sectionId") {
        normalize_optional_container_id(patch.get("sectionId"))
    } else {
        normalize_optional_container_id(task.get("sectionId"))
    };
    let archived_project_owner = final_project_id
        .as_ref()
        .is_some_and(|project_id| live.archived_project_ids.contains(project_id))
        || final_section_id
            .as_ref()
            .and_then(|section_id| live.section_owner_project_ids.get(section_id))
            .is_some_and(|project_id| live.archived_project_ids.contains(project_id));
    if archived_project_owner {
        return Err(
            "Task status conflict: reactivate the archived project with PATCH /projects/:id status active, or move the task out in this patch"
                .to_string(),
        );
    }
    Ok(())
}

fn task_create_read_scope(body: &Map<String, Value>) -> TaskMutationReadScope {
    let props = body.get("props").and_then(Value::as_object);
    let field = |name| props.and_then(|props| props.get(name));
    TaskMutationReadScope::create(
        field("projectId").and_then(Value::as_str),
        field("sectionId").and_then(Value::as_str),
        field("areaId").and_then(Value::as_str),
        field("isFocusedToday").and_then(Value::as_bool) == Some(true),
    )
}

fn task_action_read_scope(task_id: &str, action: &str) -> TaskMutationReadScope {
    TaskMutationReadScope::existing(task_id, matches!(action, "complete" | "restore"))
}

fn task_patch_read_scope(task_id: &str, patch: &Map<String, Value>) -> TaskMutationReadScope {
    TaskMutationReadScope::patch(
        task_id,
        patch.get("projectId").and_then(Value::as_str),
        patch.get("sectionId").and_then(Value::as_str),
        patch.get("areaId").and_then(Value::as_str),
        patch.get("isFocusedToday").and_then(Value::as_bool) == Some(true)
            || [
                "startTime",
                "relativeStartOffset",
                "status",
                "dueDate",
                "reviewAt",
                "recurrence",
                "projectId",
                "sectionId",
                "order",
                "orderNum",
            ]
            .iter()
            .any(|field| patch.contains_key(*field)),
    )
}

pub(crate) fn patch_task_in_data(
    data: &mut Value,
    task_id: &str,
    patch: &Map<String, Value>,
) -> Result<Value, String> {
    patch_task_in_data_at(
        data,
        task_id,
        patch,
        OffsetDateTime::now_utc(),
        &crate::local_query::local_wall,
    )
}

fn patch_task_in_data_at(
    data: &mut Value,
    task_id: &str,
    patch: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> Result<Value, String> {
    let device_id = writer_id_from_data(data);
    let live_containers = LiveContainers::from_data(data);
    let current = find_task(data, task_id).ok_or("Task not found")?;
    let mut candidate = current.as_object().ok_or("Task is invalid")?.clone();
    let was_counted = local_api_task_is_counted_as_focused(&candidate, now, local_wall);
    let star_turning_on = patch.get("isFocusedToday").and_then(Value::as_bool) == Some(true)
        && candidate.get("isFocusedToday").and_then(Value::as_bool) != Some(true);
    let star_lifted_deferral = local_api_star_lifts_deferral(&candidate, now, local_wall);
    apply_task_patch_with_containers(
        &mut candidate,
        patch,
        &device_id,
        &live_containers,
        data.pointer("/settings/taskReminderDefault")
            .and_then(Value::as_str)
            == Some("skip"),
    )?;
    if star_turning_on {
        if candidate.get("status").and_then(Value::as_str) == Some("inbox") {
            candidate.insert("status".to_string(), Value::String("next".to_string()));
            if !patch.contains_key("boardOrder") {
                candidate.remove("boardOrder");
            }
        }
        if candidate.get("status").and_then(Value::as_str) == Some("reference") {
            normalize_created_reference_task(&mut candidate);
        }
        let future_start = local_api_task_is_future_start(&candidate, now, local_wall);
        let queued = candidate.get("status").and_then(Value::as_str) == Some("next")
            && has_non_empty_string(&candidate, "startTime")
            && future_start;

        if future_start
            && !queued
            && ["startTime", "dueDate", "reviewAt", "recurrence", "status"]
                .iter()
                .any(|field| patch.contains_key(*field))
        {
            candidate.insert("isFocusedToday".to_string(), Value::Bool(false));
        }
        if queued && !patch.contains_key("focusOrder") {
            candidate.remove("focusOrder");
        }
    } else if !star_lifted_deferral
        && ["startTime", "dueDate", "reviewAt"]
            .iter()
            .any(|field| patch.contains_key(*field))
        && local_api_star_lifts_deferral(&candidate, now, local_wall)
    {
        candidate.insert("isFocusedToday".to_string(), Value::Bool(false));
        if !patch.contains_key("focusOrder") {
            candidate.remove("focusOrder");
        }
    }
    if !was_counted && local_api_task_is_counted_as_focused(&candidate, now, local_wall) {
        let n = local_api_focus_task_limit(data);
        if local_api_focused_task_count(data, now, local_wall) >= n {
            log::warn!("Local API refused a Focus star over the limit extra.releaseCheck=v1.3.5/local-api-patch-focus-limit limit={n}");
            return Err(format!("Focus limit of {n} reached"));
        }
    }
    let mut meaningful_current = current.as_object().ok_or("Task is invalid")?.clone();
    let mut meaningful_candidate = candidate.clone();
    for content in [&mut meaningful_current, &mut meaningful_candidate] {
        if content.get("showFutureRecurrence").and_then(Value::as_bool) != Some(true)
            || !content.contains_key("recurrence")
        {
            content.remove("showFutureRecurrence");
        }
    }
    if same_stored_content(&meaningful_current, &meaningful_candidate) {
        return Ok(current);
    }
    update_task_in_data(data, task_id, |task| {
        *task = candidate;
        Ok(())
    })
}

fn sanitize_restored_task_container_references(
    task: &mut Map<String, Value>,
    live: &LiveContainers,
) {
    let mut project_id = normalize_optional_container_id(task.get("projectId"));
    let mut section_id = normalize_optional_container_id(task.get("sectionId"));
    let area_id = normalize_optional_container_id(task.get("areaId"));

    let section_project_id = section_id
        .as_ref()
        .and_then(|id| live.section_project_ids.get(id))
        .cloned();

    if project_id
        .as_ref()
        .is_some_and(|id| !live.project_ids.contains(id))
    {
        project_id = None;
    }
    if section_id.is_some() && section_project_id.is_none() {
        section_id = None;
    }

    let resolved =
        resolve_task_container_hierarchy(project_id, section_id, area_id, section_project_id);
    let mut resolved_area_id = resolved.area_id;
    if resolved_area_id
        .as_ref()
        .is_some_and(|id| !live.area_ids.contains(id))
    {
        resolved_area_id = None;
    }

    set_or_remove_string(task, "projectId", resolved.project_id);
    set_or_remove_string(task, "sectionId", resolved.section_id);
    set_or_remove_string(task, "areaId", resolved_area_id);
}

fn has_non_empty_string(task: &Map<String, Value>, key: &str) -> bool {
    task.get(key)
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty())
}

fn normalize_local_task_lifecycle(
    task: &mut Map<String, Value>,
    now: &str,
    previous_status: Option<&str>,
) {
    let status = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("inbox")
        .to_string();
    if status == "archived" && previous_status != Some("archived") {
        task.insert("archivedAt".to_string(), Value::String(now.to_string()));
    } else if status != "archived" && previous_status == Some("archived") {
        task.remove("archivedAt");
    }
    let has_valid_cancellation =
        status == "archived" && valid_cancellation_timestamp(task.get("cancelledAt"));
    if !has_valid_cancellation {
        task.remove("cancelledAt");
    }
    if has_valid_cancellation {
        task.remove("completedAt");
    } else if matches!(status.as_str(), "done" | "archived") {
        if !has_non_empty_string(task, "completedAt") {
            task.insert("completedAt".to_string(), Value::String(now.to_string()));
        }
    } else {
        task.remove("completedAt");
    }
    if matches!(status.as_str(), "done" | "archived") {
        task.insert("isFocusedToday".to_string(), Value::Bool(false));
        task.remove("focusOrder");
    }
    let continues_wait = previous_status
        .is_some_and(|previous| matches!(previous, "waiting" | "done" | "archived"))
        && valid_cancellation_timestamp(task.get("waitingSince"));
    if status == "waiting" && previous_status != Some("waiting") && !continues_wait {
        task.insert("waitingSince".to_string(), Value::String(now.to_string()));
    } else if !valid_cancellation_timestamp(task.get("waitingSince"))
        || !(matches!(status.as_str(), "waiting" | "done" | "archived")
            || task
                .get("statusBeforeProjectArchive")
                .and_then(Value::as_str)
                == Some("waiting"))
    {
        task.remove("waitingSince");
    }
}

fn apply_task_action(
    task: &mut Map<String, Value>,
    action: &str,
    previous_status: &str,
    now: &str,
    device_id: &str,
    live_containers: &LiveContainers,
) -> Result<Option<Map<String, Value>>, String> {
    let target_status = match action {
        "complete" => Some("done"),
        "archive" => Some("archived"),
        "restore" => None,
        _ => return Err(format!("Unsupported task action: {action}")),
    };
    if target_status.is_some_and(|target| target == previous_status) {
        return Ok(None);
    }

    let mut recurring_follow_up = None;
    match action {
        "complete" => {
            let previous_task = task.clone();
            task.remove("cancelledAt");
            task.remove("archivedAt");

            let is_archive_correction = previous_status == "archived";
            task.insert("status".to_string(), Value::String("done".to_string()));
            if !is_archive_correction || !has_non_empty_string(task, "completedAt") {
                task.insert("completedAt".to_string(), Value::String(now.to_string()));
            }
            task.insert("isFocusedToday".to_string(), Value::Bool(false));

            task.remove("focusOrder");
            task.remove("boardOrder");
            if should_create_recurring_follow_up(action, previous_status) {
                let project_id = live_containers.task_project_id(
                    previous_task.get("projectId"),
                    previous_task.get("sectionId"),
                );
                if !live_containers.project_repeats(project_id) {
                    recurring_follow_up = create_next_recurring_task_for_local_api(
                        &previous_task,
                        now,
                        previous_status,
                    )
                    .map_err(|_| RECURRENCE_REQUIRES_APP.to_string())?
                    .map(|mut next_task| {
                        log::info!(
                            "Desktop Local API recurring follow-up created extra.releaseCheck=v1.4.1/local-api-recurrence-parity outcome=created strategy={}",
                            recurrence_strategy(&previous_task)
                        );
                        bump_task_revision(&mut next_task, device_id);
                        next_task
                    });
                } else if recurrence_rule(&previous_task).is_some() {
                    log::info!("Desktop Local API skipped individual recurrence for a repeating project extra.releaseCheck=v1.3.10/local-api-repeating-project-completion outcome=suppressed");
                }
            }
        }
        "archive" => {
            task.insert("status".to_string(), Value::String("archived".to_string()));
            task.insert("archivedAt".to_string(), Value::String(now.to_string()));
            if !has_non_empty_string(task, "completedAt") {
                task.insert("completedAt".to_string(), Value::String(now.to_string()));
            }
            task.insert("isFocusedToday".to_string(), Value::Bool(false));
            task.remove("focusOrder");
            task.remove("boardOrder");
        }
        "restore" => {
            if has_non_empty_string(task, "purgedAt") {
                return Err("Task status conflict: purged task cannot be restored".to_string());
            }
            if !has_non_empty_string(task, "deletedAt") {
                return Ok(None);
            }
            task.remove("deletedAt");
            sanitize_restored_task_container_references(task, live_containers);
        }
        _ => unreachable!("action already validated above"),
    }
    task.insert("updatedAt".to_string(), Value::String(now.to_string()));
    bump_task_revision(task, device_id);
    Ok(recurring_follow_up)
}

fn parse_body_object(body: &[u8]) -> Result<Map<String, Value>, String> {
    if body.is_empty() {
        return Err("Invalid JSON body".to_string());
    }
    let value: Value = serde_json::from_slice(body).map_err(|_| "Invalid JSON body".to_string())?;
    value
        .as_object()
        .cloned()
        .ok_or_else(|| "Invalid JSON body".to_string())
}

fn writer_id_from_data(data: &Value) -> String {
    LOCAL_API_WRITER_LOGGED.call_once(|| {
        log::info!(
            "Local API writes are signed with the Local API writer id extra.releaseCheck=v1.4.1/outside-writer-id writer={LOCAL_API_WRITER_LABEL}"
        );
    });
    data.get("settings")
        .and_then(|settings| settings.get("deviceId"))
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|device_id| format!("{LOCAL_API_WRITER_LABEL}:{device_id}"))
        .unwrap_or_else(|| LOCAL_API_REV_BY.to_string())
}

fn next_revision(value: Option<&Value>) -> i64 {
    let current = value
        .and_then(|value| value.as_i64())
        .filter(|value| *value >= 0)
        .unwrap_or(0);
    if current >= MAX_SYNC_REVISION {
        MAX_SYNC_REVISION
    } else {
        current + 1
    }
}

fn bump_task_revision(task: &mut Map<String, Value>, device_id: &str) {
    task.insert(
        "rev".to_string(),
        Value::Number(next_revision(task.get("rev")).into()),
    );
    task.insert("revBy".to_string(), Value::String(device_id.to_string()));
}

fn recurrence_needs_core_engine(task: &Map<String, Value>) -> bool {
    if task
        .get("relativeStartOffset")
        .is_some_and(|value| !value.is_null())
    {
        return true;
    }
    let Some(Value::Object(recurrence)) = recurrence_value(task) else {
        return false;
    };
    let has_by_day = recurrence
        .get("byDay")
        .and_then(Value::as_array)
        .is_some_and(|values| !values.is_empty());
    let has_by_month_day = recurrence
        .get("byMonthDay")
        .and_then(Value::as_array)
        .is_some_and(|values| !values.is_empty());
    let has_rrule = recurrence
        .get("rrule")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.trim().is_empty());
    has_by_day || has_by_month_day || has_rrule
}

#[derive(Debug)]
struct RecurrenceNeedsApp;

type RecurrenceResult<T> = Result<T, RecurrenceNeedsApp>;

#[derive(Clone, Copy, PartialEq)]
enum ScheduleForm {
    DateOnly,
    Floating,
    Instant,
}

#[derive(Clone, Copy)]
struct ScheduleValue {
    form: ScheduleForm,
    wall: PrimitiveDateTime,
}

const SCHEDULE_FIELDS: [&str; 3] = ["dueDate", "startTime", "reviewAt"];
const MAX_CATCH_UP_STEPS: i64 = 100_000;

fn calendar_date(value: &str) -> RecurrenceResult<Date> {
    let (year, month, day, rest) = parse_iso_prefix(value).ok_or(RecurrenceNeedsApp)?;
    if !rest.is_empty() {
        return Err(RecurrenceNeedsApp);
    }
    date_from_parts(year, month, day)
}

fn date_from_parts(year: i32, month: u32, day: u32) -> RecurrenceResult<Date> {
    let month = u8::try_from(month)
        .ok()
        .and_then(|month| Month::try_from(month).ok())
        .ok_or(RecurrenceNeedsApp)?;
    let day = u8::try_from(day).map_err(|_| RecurrenceNeedsApp)?;
    Date::from_calendar_date(year, month, day).map_err(|_| RecurrenceNeedsApp)
}

fn clock_time(value: &str) -> RecurrenceResult<time::Time> {
    let digits = |text: &str| {
        (text.len() == 2 && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse::<u8>().ok())
            .flatten()
            .ok_or(RecurrenceNeedsApp)
    };
    let (hour_minute, seconds) = match value.len() {
        5 => (value, None),
        8.. => {
            let (hour_minute, seconds) = value.split_at_checked(5).ok_or(RecurrenceNeedsApp)?;
            (hour_minute, Some(seconds))
        }
        _ => return Err(RecurrenceNeedsApp),
    };
    let (hour, minute) = hour_minute.split_once(':').ok_or(RecurrenceNeedsApp)?;
    let (second, millisecond) = match seconds {
        None => (0, 0),
        Some(seconds) => {
            let seconds = seconds.strip_prefix(':').ok_or(RecurrenceNeedsApp)?;
            let (second, fraction) = seconds.split_once('.').unwrap_or((seconds, ""));
            if fraction.len() > 3 || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(RecurrenceNeedsApp);
            }
            let millisecond = if fraction.is_empty() {
                0
            } else {
                format!("{fraction:0<3}")
                    .parse::<u16>()
                    .map_err(|_| RecurrenceNeedsApp)?
            };
            (digits(second)?, millisecond)
        }
    };
    time::Time::from_hms_milli(digits(hour)?, digits(minute)?, second, millisecond)
        .map_err(|_| RecurrenceNeedsApp)
}

fn parse_schedule_value(raw: &str) -> RecurrenceResult<ScheduleValue> {
    if raw.len() == 10 {
        return Ok(ScheduleValue {
            form: ScheduleForm::DateOnly,
            wall: calendar_date(raw)?.midnight(),
        });
    }
    let (date, clock) = raw.split_once('T').ok_or(RecurrenceNeedsApp)?;
    let date = calendar_date(date)?;
    let offset = if let Some(clock) = clock.strip_suffix('Z') {
        Some((clock, time::UtcOffset::UTC))
    } else if clock.len() > 6 && matches!(clock.as_bytes()[clock.len() - 6], b'+' | b'-') {
        let (clock, offset) = clock.split_at(clock.len() - 6);
        let sign: i8 = if offset.starts_with('-') { -1 } else { 1 };
        let (hours, minutes) = offset[1..].split_once(':').ok_or(RecurrenceNeedsApp)?;
        let hours: i8 = hours.parse().map_err(|_| RecurrenceNeedsApp)?;
        let minutes: i8 = minutes.parse().map_err(|_| RecurrenceNeedsApp)?;
        let offset = time::UtcOffset::from_hms(sign * hours, sign * minutes, 0)
            .map_err(|_| RecurrenceNeedsApp)?;
        Some((clock, offset))
    } else {
        None
    };
    match offset {
        Some((clock, offset)) => {
            let instant = PrimitiveDateTime::new(date, clock_time(clock)?).assume_offset(offset);
            Ok(ScheduleValue {
                form: ScheduleForm::Instant,
                wall: crate::local_query::local_wall(instant).ok_or(RecurrenceNeedsApp)?,
            })
        }
        None => Ok(ScheduleValue {
            form: ScheduleForm::Floating,
            wall: PrimitiveDateTime::new(date, clock_time(clock)?),
        }),
    }
}

fn parse_precise_instant(raw: &str) -> RecurrenceResult<ScheduleValue> {
    OffsetDateTime::parse(raw, &Rfc3339)
        .ok()
        .and_then(crate::local_query::local_wall)
        .map(|wall| ScheduleValue {
            form: ScheduleForm::Instant,
            wall,
        })
        .ok_or(RecurrenceNeedsApp)
}

fn earliest_local_instant(wall: PrimitiveDateTime) -> Option<OffsetDateTime> {
    let wall_as_utc = wall.assume_utc();
    let with_offset_in_effect_at = |sample: OffsetDateTime| {
        let offset = crate::local_query::local_wall(sample)?.assume_utc() - sample;
        wall_as_utc.checked_sub(offset)
    };
    let before = with_offset_in_effect_at(wall_as_utc.checked_sub(time::Duration::days(1))?)?;
    let after = with_offset_in_effect_at(wall_as_utc.checked_add(time::Duration::days(1))?)?;
    [before, after]
        .into_iter()
        .find(|instant| crate::local_query::local_wall(*instant) == Some(wall))
        .or(Some(before))
}

fn day_text(date: Date) -> String {
    format!(
        "{:04}-{:02}-{:02}",
        date.year(),
        u8::from(date.month()),
        date.day()
    )
}

fn floating_text(wall: PrimitiveDateTime) -> String {
    format!(
        "{}T{:02}:{:02}",
        day_text(wall.date()),
        wall.hour(),
        wall.minute()
    )
}

fn instant_text(instant: OffsetDateTime) -> String {
    let utc = instant.to_offset(time::UtcOffset::UTC);
    format!(
        "{}T{:02}:{:02}:{:02}.{:03}Z",
        day_text(utc.date()),
        utc.hour(),
        utc.minute(),
        utc.second(),
        utc.millisecond()
    )
}

fn exact_local_instant(wall: PrimitiveDateTime) -> RecurrenceResult<OffsetDateTime> {
    let instant = crate::local_query::local_instant(wall).ok_or(RecurrenceNeedsApp)?;
    let shows_wall =
        |candidate: OffsetDateTime| crate::local_query::local_wall(candidate) == Some(wall);
    let ambiguous = [-60_i64, -30, 30, 60].into_iter().any(|minutes| {
        instant
            .checked_add(time::Duration::minutes(minutes))
            .is_some_and(shows_wall)
    });
    if !shows_wall(instant) || ambiguous {
        return Err(RecurrenceNeedsApp);
    }
    Ok(instant)
}

impl ScheduleValue {
    fn written(form: ScheduleForm, wall: PrimitiveDateTime) -> Self {
        let wall = match form {
            ScheduleForm::DateOnly => wall.date().midnight(),
            ScheduleForm::Floating => wall
                .replace_second(0)
                .and_then(|wall| wall.replace_nanosecond(0))
                .unwrap_or(wall),
            ScheduleForm::Instant => wall,
        };
        Self { form, wall }
    }

    fn instant(self) -> RecurrenceResult<OffsetDateTime> {
        exact_local_instant(self.wall)
    }

    fn to_iso(self) -> RecurrenceResult<String> {
        Ok(match self.form {
            ScheduleForm::DateOnly => day_text(self.wall.date()),
            ScheduleForm::Floating => {
                self.instant()?;
                floating_text(self.wall)
            }
            ScheduleForm::Instant => instant_text(self.instant()?),
        })
    }

    fn shifted_on_the_clock(self, shift: time::Duration) -> Option<String> {
        if self.form == ScheduleForm::DateOnly {
            let date = self.wall.date().checked_add(shift)?;
            return (date.year() >= 0).then(|| day_text(date));
        }
        let due_wall = if self.form == ScheduleForm::Floating {
            crate::local_query::local_wall(earliest_local_instant(self.wall)?)?
        } else {
            self.wall
        };
        let start = earliest_local_instant(due_wall.checked_add(shift)?)?;
        let start_wall = crate::local_query::local_wall(start)?;
        (start_wall.year() >= 0).then(|| match self.form {
            ScheduleForm::Instant => instant_text(start),
            _ => floating_text(start_wall),
        })
    }

    fn step(self, rule: &str, steps: i64, anchor_day: u32) -> RecurrenceResult<Self> {
        let date = self.wall.date();
        let (year, month, day) = (
            date.year(),
            u32::from(u8::from(date.month())),
            u32::from(date.day()),
        );
        let (year, month, day) = match rule {
            "daily" => add_days(year, month, day, steps),
            "weekly" => add_days(year, month, day, steps.saturating_mul(7)),
            "monthly" => add_months(year, month, anchor_day, steps),
            "yearly" => add_months(year, month, anchor_day, steps.saturating_mul(12)),
            _ => return Err(RecurrenceNeedsApp),
        };
        Ok(Self::written(
            self.form,
            PrimitiveDateTime::new(date_from_parts(year, month, day)?, self.wall.time()),
        ))
    }

    fn shifted(self, source_anchor: Self, next_anchor: Self) -> RecurrenceResult<Self> {
        let days = (self.wall.date() - source_anchor.wall.date()).whole_days();
        let date = next_anchor
            .wall
            .date()
            .checked_add(time::Duration::days(days))
            .ok_or(RecurrenceNeedsApp)?;
        Ok(Self::written(
            self.form,
            PrimitiveDateTime::new(date, self.wall.time()),
        ))
    }
}

fn schedule_values(
    task: &Map<String, Value>,
) -> RecurrenceResult<Vec<(&'static str, ScheduleValue)>> {
    SCHEDULE_FIELDS
        .into_iter()
        .filter_map(|field| match task.get(field) {
            None | Some(Value::Null) => None,
            Some(Value::String(raw)) if raw.is_empty() => None,
            Some(Value::String(raw)) => Some(parse_schedule_value(raw).map(|value| (field, value))),
            Some(_) => Some(Err(RecurrenceNeedsApp)),
        })
        .collect()
}

fn has_non_integer_recurrence_number(task: &Map<String, Value>) -> bool {
    let Some(Value::Object(recurrence)) = recurrence_value(task) else {
        return false;
    };
    [
        "count",
        "completedOccurrences",
        "anchorDay",
        "startAnchorDay",
        "dueAnchorDay",
        "reviewAnchorDay",
    ]
    .into_iter()
    .any(|key| {
        recurrence
            .get(key)
            .is_some_and(|value| value.is_number() && value.as_i64().is_none())
    })
}

fn next_schedule_for_local_api(
    task: &Map<String, Value>,
    completed: OffsetDateTime,
    rule: &str,
) -> RecurrenceResult<Vec<(&'static str, ScheduleValue)>> {
    let values = schedule_values(task)?;
    let completed_wall = crate::local_query::local_wall(completed).ok_or(RecurrenceNeedsApp)?;
    let Some(&(anchor_field, source)) = values.first() else {
        let completed_day = ScheduleValue {
            form: ScheduleForm::DateOnly,
            wall: completed_wall.date().midnight(),
        };
        let day = u32::from(completed_day.wall.day());
        return Ok(vec![("startTime", completed_day.step(rule, 1, day)?)]);
    };
    let next_anchor = if recurrence_strategy(task) == "fluid" {
        if source.instant()? > completed {
            source.step(rule, 1, u32::from(source.wall.day()))?
        } else {
            let form = if source.form == ScheduleForm::DateOnly {
                ScheduleForm::DateOnly
            } else {
                ScheduleForm::Instant
            };
            ScheduleValue::written(form, completed_wall).step(
                rule,
                1,
                u32::from(completed_wall.day()),
            )?
        }
    } else {
        let anchor_day = recurrence_anchor_day_for_field(task, anchor_field)
            .unwrap_or(u32::from(source.wall.day()));
        let mut next = source.step(rule, 1, anchor_day)?;
        let start = values
            .iter()
            .find(|(field, _)| *field == "startTime")
            .map(|(_, value)| *value);
        if let Some(start) = start.filter(|_| anchor_field != "reviewAt") {
            let boundary = if anchor_field == "startTime" && source.form == ScheduleForm::DateOnly {
                exact_local_instant(completed_wall.date().midnight())?
                    - time::Duration::milliseconds(1)
            } else {
                completed
            };
            if start.shifted(source, next)?.instant()? <= boundary {
                let mut steps = 1;
                while next.instant()? <= boundary {
                    steps += 1;
                    if steps > MAX_CATCH_UP_STEPS {
                        return Err(RecurrenceNeedsApp);
                    }
                    next = source.step(rule, steps, anchor_day)?;
                }
            }
        }
        next
    };
    values
        .iter()
        .map(|&(field, value)| {
            if field == anchor_field {
                Ok((field, next_anchor))
            } else {
                Ok((field, value.shifted(source, next_anchor)?))
            }
        })
        .collect()
}

fn passes_until(candidate: ScheduleValue, until: &str) -> RecurrenceResult<bool> {
    if until.len() == 10 {
        return Ok(candidate.wall.date() > calendar_date(until)?);
    }
    let until = parse_schedule_value(until)?;
    Ok(candidate.instant()? > until.instant()?)
}

fn create_next_recurring_task_for_local_api(
    task: &Map<String, Value>,
    completed_at: &str,
    previous_status: &str,
) -> RecurrenceResult<Option<Map<String, Value>>> {
    if recurrence_value(task).is_none_or(Value::is_null) {
        return Ok(None);
    }
    if recurrence_needs_core_engine(task) || has_non_integer_recurrence_number(task) {
        return Err(RecurrenceNeedsApp);
    }
    let Some(rule) = recurrence_rule(task) else {
        return Ok(None);
    };
    let next_occurrence = recurrence_completed_occurrences(task)
        .unwrap_or(0)
        .checked_add(1)
        .ok_or(RecurrenceNeedsApp)?;
    if recurrence_count(task).is_some_and(|count| next_occurrence >= count) {
        return Ok(None);
    }
    let completed =
        OffsetDateTime::parse(completed_at, &Rfc3339).map_err(|_| RecurrenceNeedsApp)?;
    let next_schedule = next_schedule_for_local_api(task, completed, rule)?;
    let next_occurrence_anchor = next_schedule.first().map(|(_, value)| *value);
    if let (Some(until), Some(candidate)) = (recurrence_until(task), next_occurrence_anchor) {
        if passes_until(candidate, &until)? {
            return Ok(None);
        }
    }

    let mut next_task = Map::new();
    next_task.insert("id".to_string(), Value::String(generate_uuid_v4()));
    next_task.insert(
        "title".to_string(),
        task.get("title")
            .and_then(|value| value.as_str())
            .unwrap_or("Untitled")
            .to_string()
            .into(),
    );
    let next_status = if previous_status == "done" || previous_status == "archived" {
        "next"
    } else {
        previous_status
    };
    next_task.insert("status".to_string(), Value::String(next_status.to_string()));
    if next_status == "waiting" {
        next_task.insert(
            "waitingSince".to_string(),
            Value::String(completed_at.to_string()),
        );
    }
    copy_task_fields(
        task,
        &mut next_task,
        &[
            "priority",
            "energyLevel",
            "assignedTo",
            "taskMode",
            "description",
            "textDirection",
            "location",
            "projectId",
            "sectionId",
            "areaId",
            "timeEstimate",
            "repeatReminderMinutes",
            "dueReminderLeadMinutes",
            "startReminderLeadMinutes",
            "reminderPolicy",
        ],
    );
    for (field, value) in &next_schedule {
        next_task.insert((*field).to_string(), Value::String(value.to_iso()?));
    }
    if let Some(recurrence) = next_recurrence_value(task, next_occurrence, rule) {
        next_task.insert("recurrence".to_string(), recurrence);
    }
    if task
        .get("showFutureRecurrence")
        .and_then(|value| value.as_bool())
        == Some(true)
    {
        next_task.insert("showFutureRecurrence".to_string(), Value::Bool(true));
    }
    if task
        .get("suppressMindwtrReminders")
        .and_then(|value| value.as_bool())
        == Some(true)
    {
        next_task.insert("suppressMindwtrReminders".to_string(), Value::Bool(true));
    }
    next_task.insert(
        "tags".to_string(),
        task.get("tags")
            .filter(|value| value.is_array())
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
    next_task.insert(
        "contexts".to_string(),
        task.get("contexts")
            .filter(|value| value.is_array())
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
    if let Some(checklist) = copy_recurring_checklist_value(
        task.get("checklist"),
        task.get("taskMode").and_then(Value::as_str) != Some("list")
            && task
                .get("recurrence")
                .and_then(|r| r.get("preserveChecklistOnRepeat"))
                .and_then(Value::as_bool)
                == Some(true),
    ) {
        next_task.insert("checklist".to_string(), checklist);
    }
    if let Some(attachments) = duplicate_attachment_value(task.get("attachments"), completed_at) {
        next_task.insert("attachments".to_string(), attachments);
    }
    next_task.insert("isFocusedToday".to_string(), Value::Bool(false));
    next_task.insert(
        "createdAt".to_string(),
        Value::String(completed_at.to_string()),
    );
    next_task.insert(
        "updatedAt".to_string(),
        Value::String(completed_at.to_string()),
    );
    Ok(Some(next_task))
}

fn should_create_recurring_follow_up(action: &str, previous_status: &str) -> bool {
    action == "complete" && previous_status != "done" && previous_status != "archived"
}

fn recurrence_value(task: &Map<String, Value>) -> Option<&Value> {
    task.get("recurrence")
}

fn recurrence_rule_from_value(value: &Value) -> Option<&str> {
    match value {
        Value::String(value) if is_recurrence_rule(value) => Some(value.as_str()),
        Value::Object(value) => value
            .get("rule")
            .and_then(|rule| rule.as_str())
            .filter(|rule| is_recurrence_rule(rule)),
        _ => None,
    }
}

fn recurrence_rule(task: &Map<String, Value>) -> Option<&str> {
    recurrence_value(task).and_then(recurrence_rule_from_value)
}

fn is_recurrence_rule(value: &str) -> bool {
    matches!(value, "daily" | "weekly" | "monthly" | "yearly")
}

fn has_individual_recurrence(value: &Value) -> bool {
    if recurrence_rule_from_value(value).is_some()
        || value
            .as_str()
            .is_some_and(|rule| is_recurrence_rule(rule.trim()))
    {
        return true;
    }
    value
        .as_str()
        .or_else(|| value.get("rrule").and_then(Value::as_str))
        .and_then(|rrule| {
            rrule.trim().rsplit(';').find_map(|field| {
                let (name, value) = field.split_once('=')?;
                (name.eq_ignore_ascii_case("FREQ") && !value.is_empty()).then_some(value)
            })
        })
        .is_some_and(|rule| is_recurrence_rule(&rule.to_ascii_lowercase()))
}

fn recurrence_strategy(task: &Map<String, Value>) -> &str {
    match recurrence_value(task) {
        Some(Value::Object(value)) => value
            .get("strategy")
            .and_then(|strategy| strategy.as_str())
            .filter(|strategy| *strategy == "fluid")
            .unwrap_or("strict"),
        _ => "strict",
    }
}

fn recurrence_count(task: &Map<String, Value>) -> Option<i64> {
    match recurrence_value(task) {
        Some(Value::Object(value)) => value
            .get("count")
            .and_then(|count| count.as_i64())
            .filter(|count| *count > 0),
        _ => None,
    }
}

fn recurrence_completed_occurrences(task: &Map<String, Value>) -> Option<i64> {
    match recurrence_value(task) {
        Some(Value::Object(value)) => value
            .get("completedOccurrences")
            .and_then(|count| count.as_i64())
            .filter(|count| *count >= 0),
        _ => None,
    }
}

fn recurrence_until(task: &Map<String, Value>) -> Option<String> {
    match recurrence_value(task) {
        Some(Value::Object(value)) => value
            .get("until")
            .and_then(|until| until.as_str())
            .map(str::to_string),
        _ => None,
    }
}

fn normalized_anchor_day(value: Option<&Value>) -> Option<u32> {
    value
        .and_then(|value| value.as_i64())
        .and_then(|value| u32::try_from(value).ok())
        .filter(|value| (1..=31).contains(value))
}

fn recurrence_anchor_day_value(task: &Map<String, Value>, key: &str) -> Option<u32> {
    match recurrence_value(task) {
        Some(Value::Object(value)) => normalized_anchor_day(value.get(key)),
        _ => None,
    }
}

fn recurrence_anchor_owner_field(task: &Map<String, Value>) -> Option<&'static str> {
    SCHEDULE_FIELDS.into_iter().find(|key| {
        task.get(*key)
            .and_then(|value| value.as_str())
            .is_some_and(|value| !value.is_empty())
    })
}

fn recurrence_anchor_day_for_field(task: &Map<String, Value>, field_key: &str) -> Option<u32> {
    let field_anchor_key = match field_key {
        "dueDate" => "dueAnchorDay",
        "startTime" => "startAnchorDay",
        _ => "reviewAnchorDay",
    };
    recurrence_anchor_day_value(task, field_anchor_key)
        .or_else(|| {
            (recurrence_anchor_owner_field(task) == Some(field_key))
                .then(|| recurrence_anchor_day_value(task, "anchorDay"))
                .flatten()
        })
        .or_else(|| {
            task.get(field_key)
                .and_then(|value| value.as_str())
                .and_then(|value| parse_schedule_value(value).ok())
                .map(|value| u32::from(value.wall.day()))
        })
}

fn next_recurrence_anchor_days(task: &Map<String, Value>, rule: &str) -> Map<String, Value> {
    let mut anchors = Map::new();
    if rule != "monthly" && rule != "yearly" {
        return anchors;
    }

    let start_anchor_day = recurrence_anchor_day_for_field(task, "startTime");
    let due_anchor_day = recurrence_anchor_day_for_field(task, "dueDate");
    let review_anchor_day = recurrence_anchor_day_for_field(task, "reviewAt");
    let anchor_day = recurrence_anchor_day_value(task, "anchorDay")
        .or(due_anchor_day)
        .or(start_anchor_day)
        .or(review_anchor_day);

    if let Some(value) = anchor_day {
        anchors.insert("anchorDay".to_string(), Value::Number(value.into()));
    }
    if let Some(value) = start_anchor_day {
        anchors.insert("startAnchorDay".to_string(), Value::Number(value.into()));
    }
    if let Some(value) = due_anchor_day {
        anchors.insert("dueAnchorDay".to_string(), Value::Number(value.into()));
    }
    if let Some(value) = review_anchor_day {
        anchors.insert("reviewAnchorDay".to_string(), Value::Number(value.into()));
    }
    anchors
}

fn next_recurrence_value(
    task: &Map<String, Value>,
    completed_occurrences: i64,
    rule: &str,
) -> Option<Value> {
    let anchor_days = next_recurrence_anchor_days(task, rule);
    let series_id = match recurrence_value(task) {
        Some(Value::Object(value)) => value
            .get("seriesId")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty()),
        _ => None,
    }
    .or_else(|| task.get("id").and_then(Value::as_str))?;
    match recurrence_value(task)? {
        Value::Object(value) => {
            let mut next = value.clone();
            next.insert("seriesId".to_string(), Value::String(series_id.to_string()));
            for (key, value) in anchor_days {
                next.insert(key, value);
            }
            if value
                .get("count")
                .and_then(|count| count.as_i64())
                .is_some()
            {
                next.insert(
                    "completedOccurrences".to_string(),
                    Value::Number(serde_json::Number::from(completed_occurrences)),
                );
            }
            Some(Value::Object(next))
        }
        Value::String(value) => {
            let mut next = anchor_days;
            next.insert("rule".to_string(), Value::String(value.clone()));
            next.insert("seriesId".to_string(), Value::String(series_id.to_string()));
            Some(Value::Object(next))
        }
        value => Some(value.clone()),
    }
}

fn parse_iso_prefix(value: &str) -> Option<(i32, u32, u32, &str)> {
    let (head, rest) = value.split_at_checked(10)?;
    let shape_ok = head.bytes().enumerate().all(|(index, byte)| match index {
        4 | 7 => byte == b'-',
        _ => byte.is_ascii_digit(),
    });
    if !shape_ok {
        return None;
    }
    let year = head[0..4].parse::<i32>().ok()?;
    let month = head[5..7].parse::<u32>().ok()?;
    let day = head[8..10].parse::<u32>().ok()?;
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    Some((year, month, day, rest))
}

fn add_days(year: i32, month: u32, day: u32, days: i64) -> (i32, u32, u32) {
    civil_from_days(days_from_civil(year, month, day).saturating_add(days))
}

fn add_months(year: i32, month: u32, day: u32, months: i64) -> (i32, u32, u32) {
    let total_months = i64::from(year)
        .saturating_mul(12)
        .saturating_add(i64::from(month) - 1)
        .saturating_add(months);
    let next_year = total_months.div_euclid(12) as i32;
    let next_month = total_months.rem_euclid(12) as u32 + 1;
    let next_day = day.min(days_in_month(next_year, next_month));
    (next_year, next_month, next_day)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 30,
    }
}

fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let mut y = i64::from(year);
    let m = i64::from(month);
    let d = i64::from(day);
    y -= if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let month_adjusted = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * month_adjusted + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += if month <= 2 { 1 } else { 0 };
    (year as i32, month as u32, day as u32)
}

fn copy_task_fields(source: &Map<String, Value>, target: &mut Map<String, Value>, keys: &[&str]) {
    for key in keys {
        if let Some(value) = source.get(*key).filter(|value| !value.is_null()) {
            target.insert((*key).to_string(), value.clone());
        }
    }
}

fn copy_recurring_checklist_value(value: Option<&Value>, preserve: bool) -> Option<Value> {
    let checklist = value?.as_array()?;
    if checklist.is_empty() {
        return None;
    }
    if preserve {
        log::info!("Recurring checklist progress copied releaseCheck=v1.3.7/recurring-checklist-progress outcome=constructed");
    }
    Some(Value::Array(
        checklist
            .iter()
            .filter_map(|item| {
                let mut item = item.as_object()?.clone();
                item.insert("id".to_string(), Value::String(generate_uuid_v4()));
                if !preserve {
                    item.insert("isCompleted".to_string(), Value::Bool(false));
                }
                Some(Value::Object(item))
            })
            .collect(),
    ))
}

fn duplicate_attachment_value(value: Option<&Value>, timestamp: &str) -> Option<Value> {
    let attachments = value?.as_array()?;
    let duplicated = attachments
        .iter()
        .filter_map(|attachment| {
            if has_string_field(attachment, "deletedAt") {
                return None;
            }
            let mut attachment = attachment.as_object()?.clone();
            attachment.insert("id".to_string(), Value::String(generate_uuid_v4()));
            attachment.insert(
                "createdAt".to_string(),
                Value::String(timestamp.to_string()),
            );
            attachment.insert(
                "updatedAt".to_string(),
                Value::String(timestamp.to_string()),
            );
            attachment.remove("deletedAt");

            attachment.remove("cloudKey");
            attachment.remove("fileHash");
            attachment.remove("localStatus");
            attachment.remove("contentRev");
            attachment.remove("contentMtimeMs");
            attachment.remove("contentSize");
            attachment.remove("pendingContentUpload");
            attachment.remove("staleContentHash");
            Some(Value::Object(attachment))
        })
        .collect::<Vec<_>>();
    if duplicated.is_empty() {
        None
    } else {
        Some(Value::Array(duplicated))
    }
}

fn normalize_created_reference_task(task: &mut Map<String, Value>) {
    let had_advance_reminder = task
        .get("dueReminderLeadMinutes")
        .is_some_and(|value| !value.is_null());
    let had_start_advance_reminder = task
        .get("startReminderLeadMinutes")
        .is_some_and(|value| !value.is_null());
    for key in [
        "startTime",
        "dueDate",
        "relativeStartOffset",
        "reviewAt",
        "recurrence",
        "priority",
        "timeEstimate",
        "suppressMindwtrReminders",
        "repeatReminderMinutes",
        "dueReminderLeadMinutes",
        "startReminderLeadMinutes",
        "showFutureRecurrence",
        "focusOrder",
        "boardOrder",
    ] {
        task.remove(key);
    }
    if had_advance_reminder {
        task.insert("dueReminderLeadMinutes".to_string(), json!(0));
    }
    if had_start_advance_reminder {
        task.insert("startReminderLeadMinutes".to_string(), json!(0));
    }
    task.insert("isFocusedToday".to_string(), Value::Bool(false));
    task.insert("pushCount".to_string(), Value::Number(0.into()));
}

fn local_api_due_schedule_time(
    value: Option<&Value>,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> Option<PrimitiveDateTime> {
    if let Some(date) = parse_iso_date_bytes(value?.as_str()?.as_bytes()) {
        return date.with_hms_milli(23, 59, 59, 999).ok();
    }
    local_api_focus_schedule_time(value, local_wall)
}

fn local_api_review_is_due(
    task: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> bool {
    let utc = now.to_offset(time::UtcOffset::UTC);
    let now = local_wall(now).unwrap_or(PrimitiveDateTime::new(utc.date(), utc.time()));
    local_api_focus_schedule_time(task.get("reviewAt"), local_wall)
        .is_some_and(|review| review <= now)
}

fn local_api_focus_schedule_time(
    value: Option<&Value>,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> Option<PrimitiveDateTime> {
    let value = value?.as_str()?;
    let parse = |value: &str| {
        crate::local_query::parse_local_date(value).or_else(|| {
            let instant = OffsetDateTime::parse(value, &Rfc3339).ok()?;
            let utc = instant.to_offset(time::UtcOffset::UTC);
            Some(local_wall(instant).unwrap_or(PrimitiveDateTime::new(utc.date(), utc.time())))
        })
    };
    parse(value).or_else(|| {
        if matches!(
            value.as_bytes().get(16),
            None | Some(b'Z' | b'z' | b'+' | b'-')
        ) {
            parse(&format!("{}:00{}", value.get(..16)?, value.get(16..)?))
        } else {
            None
        }
    })
}

fn local_api_task_is_future_start(
    task: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> bool {
    let defer_until =
        local_api_focus_schedule_time(task.get("startTime"), local_wall).or_else(|| {
            if task.get("isFocusedToday").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            recurrence_rule(task).and_then(|_| {
                [
                    local_api_focus_schedule_time(task.get("dueDate"), local_wall),
                    local_api_focus_schedule_time(task.get("reviewAt"), local_wall),
                ]
                .into_iter()
                .flatten()
                .min()
            })
        });
    let today = local_wall(now)
        .map(|value| value.date())
        .unwrap_or_else(|| now.to_offset(time::UtcOffset::UTC).date());
    defer_until.is_some_and(|value| value.date() > today)
}

fn local_api_star_lifts_deferral(
    task: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> bool {
    if task.get("isFocusedToday").and_then(Value::as_bool) != Some(true)
        || local_api_task_is_future_start(task, now, local_wall)
    {
        return false;
    }
    let mut unstarred = task.clone();
    unstarred.insert("isFocusedToday".to_string(), Value::Bool(false));
    local_api_task_is_future_start(&unstarred, now, local_wall)
}

fn local_api_focus_task_limit(data: &Value) -> usize {
    let raw = data
        .get("settings")
        .and_then(|settings| settings.get("gtd"))
        .and_then(|gtd| gtd.get("focusTaskLimit"));
    let numeric = raw.and_then(Value::as_f64).or_else(|| {
        raw.and_then(Value::as_str)
            .and_then(|value| value.parse().ok())
    });
    numeric
        .filter(|value| value.is_finite())
        .map(|value| value.floor().clamp(1.0, 10.0) as usize)
        .unwrap_or(3)
}

pub(crate) fn local_api_task_is_counted_as_focused(
    task: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> bool {
    !has_non_empty_string(task, "deletedAt")
        && task.get("isFocusedToday").and_then(Value::as_bool) == Some(true)
        && !matches!(
            task.get("status").and_then(Value::as_str),
            Some("done" | "reference" | "archived")
        )
        && !local_api_task_is_future_start(task, now, local_wall)
}

fn local_api_focused_task_count(
    data: &Value,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> usize {
    if let Some(count) = data
        .get(TASK_MUTATION_FOCUSED_COUNT_KEY)
        .and_then(Value::as_u64)
    {
        return count as usize;
    }
    array_items(data, "tasks")
        .iter()
        .filter(|task| {
            task.as_object()
                .is_some_and(|task| local_api_task_is_counted_as_focused(task, now, local_wall))
        })
        .count()
}

fn local_api_project_allows_focus(task: &Map<String, Value>, data: &Value) -> bool {
    let Some(project_id) = task.get("projectId").and_then(Value::as_str) else {
        return true;
    };
    let Some(project) = array_items(data, "projects")
        .into_iter()
        .find(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
    else {
        return true;
    };
    !has_string_field(&project, "deletedAt")
        && (project.get("status").and_then(Value::as_str) == Some("active")
            || project.get("isFocused").and_then(Value::as_bool) == Some(true))
}

fn local_api_focus_schedule_key(
    task: &Map<String, Value>,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> (u8, PrimitiveDateTime) {
    if task.get("isFocusedToday").and_then(Value::as_bool) == Some(true) {
        return (0, PrimitiveDateTime::MIN);
    }
    let utc = now.to_offset(time::UtcOffset::UTC);
    let now_wall = local_wall(now).unwrap_or(PrimitiveDateTime::new(utc.date(), utc.time()));
    let mut scheduled = Vec::new();
    if let Some(due) = local_api_due_schedule_time(task.get("dueDate"), local_wall) {
        if due.date() <= now_wall.date()
            && task.get("status").and_then(Value::as_str) != Some("waiting")
        {
            scheduled.push(due);
        }
    }
    if local_api_review_is_due(task, now, local_wall) {
        if let Some(review) = local_api_focus_schedule_time(task.get("reviewAt"), local_wall) {
            scheduled.push(review);
        }
    }
    scheduled
        .into_iter()
        .min()
        .map(|time| (1, time))
        .unwrap_or((2, PrimitiveDateTime::MAX))
}

fn local_api_focus_order(task: &Map<String, Value>, has_order: bool) -> f64 {
    if has_order {
        return task
            .get("order")
            .and_then(Value::as_f64)
            .or_else(|| task.get("orderNum").and_then(Value::as_f64))
            .filter(|value| value.is_finite())
            .unwrap_or(f64::INFINITY);
    }
    task.get("createdAt")
        .and_then(Value::as_str)
        .and_then(|value| {
            parse_iso_date_bytes(value.as_bytes())
                .map(|date| date.midnight().assume_utc())
                .or_else(|| OffsetDateTime::parse(value, &Rfc3339).ok())
        })
        .map(|value| value.unix_timestamp_nanos() as f64)
        .unwrap_or(f64::INFINITY)
}

fn local_api_section_order_ranks(
    data: &Value,
    project_id: &str,
) -> std::collections::HashMap<String, usize> {
    let mut sections: Vec<(f64, String, String)> = array_items(data, "sections")
        .into_iter()
        .filter(|section| {
            section.get("projectId").and_then(Value::as_str) == Some(project_id)
                && !has_string_field(section, "deletedAt")
        })
        .filter_map(|section| {
            let id = section.get("id").and_then(Value::as_str)?.to_string();
            let order = section
                .get("order")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite())
                .unwrap_or(0.0);
            let title = section
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_lowercase();
            Some((order, title, id))
        })
        .collect();
    sections.sort_by(|left, right| {
        left.0
            .total_cmp(&right.0)
            .then_with(|| left.1.cmp(&right.1))
            .then_with(|| left.2.cmp(&right.2))
    });
    sections
        .into_iter()
        .enumerate()
        .map(|(index, (_, _, id))| (id, index))
        .collect()
}

fn local_api_manual_hierarchy_cmp(
    left: &Map<String, Value>,
    right: &Map<String, Value>,
    has_order: bool,
    section_ranks: Option<&std::collections::HashMap<String, usize>>,
) -> std::cmp::Ordering {
    if let Some(ranks) = section_ranks {
        let left_rank = left
            .get("sectionId")
            .and_then(Value::as_str)
            .and_then(|id| ranks.get(id).copied())
            .unwrap_or(usize::MAX);
        let right_rank = right
            .get("sectionId")
            .and_then(Value::as_str)
            .and_then(|id| ranks.get(id).copied())
            .unwrap_or(usize::MAX);
        let section_cmp = left_rank.cmp(&right_rank);
        if section_cmp != std::cmp::Ordering::Equal {
            return section_cmp;
        }
    }
    let order_cmp =
        local_api_focus_order(left, has_order).total_cmp(&local_api_focus_order(right, has_order));
    if order_cmp != std::cmp::Ordering::Equal {
        return order_cmp;
    }
    let created_cmp =
        local_api_focus_order(left, false).total_cmp(&local_api_focus_order(right, false));
    if created_cmp != std::cmp::Ordering::Equal {
        return created_cmp;
    }
    left.get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .cmp(right.get("id").and_then(Value::as_str).unwrap_or_default())
}

fn local_api_focus_candidate_is_sequential_first(
    candidate: &Map<String, Value>,
    data: &Value,
    now: OffsetDateTime,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) -> bool {
    let Some(project_id) = candidate.get("projectId").and_then(Value::as_str) else {
        return true;
    };
    let Some(project) = array_items(data, "projects")
        .into_iter()
        .find(|project| project.get("id").and_then(Value::as_str) == Some(project_id))
    else {
        return true;
    };
    let candidate_section = candidate.get("sectionId").and_then(Value::as_str);
    let project_sequential = project.get("isSequential").and_then(Value::as_bool) == Some(true);

    let in_sequential_section = !project_sequential
        && project.get("perSectionFlow").and_then(Value::as_bool) == Some(true)
        && candidate_section.is_some_and(|section_id| {
            array_items(data, "sections").into_iter().any(|section| {
                section.get("id").and_then(Value::as_str) == Some(section_id)
                    && section.get("projectId").and_then(Value::as_str) == Some(project_id)
                    && !has_string_field(&section, "deletedAt")
                    && section.get("isSequential").and_then(Value::as_bool) == Some(true)
            })
        });
    if !project_sequential && !in_sequential_section {
        return true;
    }
    let section_scoped = in_sequential_section
        || project.get("sequentialScope").and_then(Value::as_str) == Some("section");
    let section_ranks = (!section_scoped).then(|| local_api_section_order_ranks(data, project_id));
    let mut candidates = array_items(data, "tasks")
        .into_iter()
        .filter_map(|task| {
            let task = task.as_object()?.clone();
            if has_string_field(&Value::Object(task.clone()), "deletedAt")
                || task.get("id") == candidate.get("id")
                || task.get("projectId").and_then(Value::as_str) != Some(project_id)
                || (section_scoped
                    && task.get("sectionId").and_then(Value::as_str) != candidate_section)
                || !matches!(
                    task.get("status").and_then(Value::as_str),
                    Some("inbox" | "next" | "waiting" | "someday")
                )
                || !(task.get("isFocusedToday").and_then(Value::as_bool) == Some(true)
                    || matches!(
                        task.get("status").and_then(Value::as_str),
                        Some("next" | "waiting")
                    )
                    || local_api_review_is_due(&task, now, local_wall))
            {
                return None;
            }
            Some(task)
        })
        .collect::<Vec<_>>();
    candidates.push(candidate.clone());
    let has_order = candidates.iter().any(|task| {
        task.get("order")
            .and_then(Value::as_f64)
            .or_else(|| task.get("orderNum").and_then(Value::as_f64))
            .is_some_and(|value| value.is_finite())
    });
    let mut best_schedule_task: Option<&Map<String, Value>> = None;
    let mut best_schedule = (u8::MAX, PrimitiveDateTime::MAX);
    let mut best_manual_task: Option<&Map<String, Value>> = None;
    for task in &candidates {
        let schedule = local_api_focus_schedule_key(task, now, local_wall);
        let schedule_is_better = best_schedule_task.is_none_or(|best| {
            schedule < best_schedule
                || (schedule == best_schedule
                    && local_api_manual_hierarchy_cmp(
                        task,
                        best,
                        has_order,
                        section_ranks.as_ref(),
                    ) == std::cmp::Ordering::Less)
        });
        if schedule_is_better {
            best_schedule_task = Some(task);
            best_schedule = schedule;
        }
        let manual_is_better = best_manual_task.is_none_or(|best| {
            local_api_manual_hierarchy_cmp(task, best, has_order, section_ranks.as_ref())
                == std::cmp::Ordering::Less
        });
        if manual_is_better {
            best_manual_task = Some(task);
        }
    }
    let candidate_id = candidate.get("id").and_then(Value::as_str);
    best_schedule_task.and_then(|task| task.get("id").and_then(Value::as_str)) == candidate_id
        || best_manual_task.and_then(|task| task.get("id").and_then(Value::as_str)) == candidate_id
}

fn normalize_created_task_focus(
    task: &mut Map<String, Value>,
    data: &Value,
    now: &str,
    local_wall: &dyn Fn(OffsetDateTime) -> Option<PrimitiveDateTime>,
) {
    if task.get("isFocusedToday").and_then(Value::as_bool) != Some(true) {
        task.remove("focusOrder");
        return;
    }
    let now = OffsetDateTime::parse(now, &Rfc3339).unwrap_or_else(|_| OffsetDateTime::now_utc());
    let original_status = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("inbox")
        .to_string();
    let promoted_status = if original_status == "inbox" {
        "next"
    } else {
        original_status.as_str()
    };
    let mut candidate = task.clone();
    candidate.insert(
        "status".to_string(),
        Value::String(promoted_status.to_string()),
    );
    candidate.insert("isFocusedToday".to_string(), Value::Bool(false));
    let future_start = local_api_task_is_future_start(task, now, local_wall);
    let queued =
        promoted_status == "next" && has_non_empty_string(&candidate, "startTime") && future_start;
    let status_is_eligible = promoted_status == "next"
        || (promoted_status != "inbox" && local_api_review_is_due(&candidate, now, local_wall));
    let eligible = status_is_eligible
        && local_api_project_allows_focus(&candidate, data)
        && (!future_start || queued)
        && local_api_focus_candidate_is_sequential_first(&candidate, data, now, local_wall);
    let cap_is_available = queued
        || local_api_focused_task_count(data, now, local_wall) < local_api_focus_task_limit(data);
    if eligible && cap_is_available {
        task.insert(
            "status".to_string(),
            Value::String(promoted_status.to_string()),
        );
        if queued {
            log::info!("Local API Focus star queued for a later local day extra.releaseCheck=v1.3.5/local-api-focus-local-day");
        }
    } else {
        task.insert("isFocusedToday".to_string(), Value::Bool(false));
        task.remove("focusOrder");
    }
}

fn create_task_from_body(
    body: &Map<String, Value>,
    device_id: &str,
    data: &Value,
) -> Result<Map<String, Value>, String> {
    let unsupported = body
        .keys()
        .filter(|key| !matches!(key.as_str(), "input" | "title" | "props"))
        .cloned()
        .collect::<Vec<_>>();
    if !unsupported.is_empty() {
        return Err(format!(
            "Unsupported task creation fields: {}",
            unsupported.join(", ")
        ));
    }
    for key in ["input", "title"] {
        if body.get(key).is_some_and(|value| !value.is_string()) {
            return Err(format!("Invalid task {key}"));
        }
    }
    let input = body
        .get("input")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    let title = body
        .get("title")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim();
    let resolved_title = if title.is_empty() { input } else { title };
    if resolved_title.is_empty() {
        return Err("Task title is required".to_string());
    }
    if js_string_length(resolved_title) > MAX_TASK_TITLE_LENGTH {
        return Err(format!(
            "Task title too long (max {MAX_TASK_TITLE_LENGTH} characters)"
        ));
    }

    let mut task = match body.get("props") {
        Some(Value::Object(props)) => props.clone(),
        Some(_) => return Err("Invalid task props".to_string()),
        None => Map::new(),
    };
    if task.contains_key("title") {
        return Err("Unsupported task props: title".to_string());
    }
    if let Some(attachments) = task.get_mut("attachments") {
        if attachments.as_array().is_some_and(|items| {
            items.iter().all(|item| {
                item.as_object().is_some_and(|item| {
                    item.keys()
                        .all(|field| matches!(field.as_str(), "id" | "kind" | "title" | "uri"))
                })
            })
        }) {
            *attachments = crate::mcp_tools::normalize_links(attachments)?;
        }
    }
    sanitize_task_patch_map(&mut task)?;
    refuse_added_network_share_attachments(task.get("attachments"), None)?;
    task.retain(|_, value| !value.is_null());
    if task.get("reminderPolicy").is_none_or(Value::is_null)
        && !task.contains_key("suppressMindwtrReminders")
    {
        task.insert("reminderPolicy".to_string(), json!("inherit"));
    }
    normalize_task_reminder_patch(
        &mut task,
        data.pointer("/settings/taskReminderDefault")
            .and_then(Value::as_str)
            == Some("skip"),
    );
    let live = LiveContainers::from_data(data);
    normalize_created_task_containers(&mut task, &live)?;
    live.validate_task_recurrence(
        task.get("projectId").and_then(Value::as_str),
        task.get("recurrence"),
    )?;
    let had_explicit_status = task.contains_key("status");
    let now = now_iso();
    task.insert("id".to_string(), Value::String(generate_uuid_v4()));
    task.insert(
        "title".to_string(),
        Value::String(resolved_title.to_string()),
    );
    task.entry("status".to_string())
        .or_insert_with(|| Value::String("inbox".to_string()));
    task.entry("tags".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    task.entry("contexts".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    task.entry("taskMode".to_string())
        .or_insert_with(|| Value::String("task".to_string()));
    task.entry("pushCount".to_string())
        .or_insert_with(|| Value::Number(0.into()));
    task.insert("createdAt".to_string(), Value::String(now.clone()));
    task.insert("updatedAt".to_string(), Value::String(now.clone()));
    if !had_explicit_status && has_non_empty_string(&task, "startTime") {
        task.insert("status".to_string(), Value::String("next".to_string()));
    }
    if !had_explicit_status && has_non_empty_string(&task, "cancelledAt") {
        task.insert("status".to_string(), Value::String("archived".to_string()));
    }
    normalize_local_task_lifecycle(&mut task, &now, None);
    if task.get("status").and_then(Value::as_str) == Some("reference") {
        normalize_created_reference_task(&mut task);
    }
    normalize_created_task_focus(&mut task, data, &now, &crate::local_query::local_wall);
    task.insert("rev".to_string(), Value::Number(1.into()));
    task.insert("revBy".to_string(), Value::String(device_id.to_string()));
    Ok(task)
}

pub(crate) fn apply_task_patch(
    task: &mut Map<String, Value>,
    patch: &Map<String, Value>,
    device_id: &str,
) -> Result<(), String> {
    apply_task_patch_internal(task, patch, device_id, None, false)
}

fn apply_task_patch_with_containers(
    task: &mut Map<String, Value>,
    patch: &Map<String, Value>,
    device_id: &str,
    live_containers: &LiveContainers,
    default_skip: bool,
) -> Result<(), String> {
    apply_task_patch_internal(task, patch, device_id, Some(live_containers), default_skip)
}

fn apply_task_patch_internal(
    task: &mut Map<String, Value>,
    patch: &Map<String, Value>,
    device_id: &str,
    live_containers: Option<&LiveContainers>,
    default_skip: bool,
) -> Result<(), String> {
    let previous_status = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("inbox")
        .to_string();
    let requested_status = if let Some(status) = patch.get("status") {
        let status = status
            .as_str()
            .ok_or_else(|| "Invalid task field: status".to_string())?;
        if matches!(status, "done" | "archived") {
            return Err(
                "Invalid task field: status; use POST /tasks/:id/complete or /archive for terminal transitions"
                    .to_string(),
            );
        }
        if !is_non_terminal_task_status(status) {
            return Err(format!("Invalid task field: status ({status})"));
        }
        if patch.get("cancelledAt").is_some_and(|value| {
            value
                .as_str()
                .is_some_and(|timestamp| !timestamp.trim().is_empty())
        }) {
            return Err(
                "Invalid task field: cancelledAt cannot be combined with a non-terminal status"
                    .to_string(),
            );
        }
        if has_non_empty_string(task, "purgedAt") {
            return Err("Task status conflict: purged task cannot be triaged".to_string());
        }
        if has_non_empty_string(task, "deletedAt") {
            return Err(
                "Task status conflict: use POST /tasks/:id/restore before changing status"
                    .to_string(),
            );
        }
        if matches!(previous_status.as_str(), "done" | "archived") {
            return Err(format!(
                "Task status conflict: {previous_status} task must be reopened in the app before triage"
            ));
        }
        Some(status.to_string())
    } else {
        None
    };
    let mut sanitized = patch.clone();
    sanitize_task_patch_map(&mut sanitized)?;
    refuse_added_network_share_attachments(sanitized.get("attachments"), task.get("attachments"))?;
    normalize_task_reminder_patch(&mut sanitized, default_skip);
    let explicit_order = if sanitized.contains_key("order") {
        sanitized.get("order").cloned()
    } else {
        sanitized.get("orderNum").cloned()
    };
    if let Some(order) = explicit_order {
        sanitized.insert("order".to_string(), order.clone());
        sanitized.insert("orderNum".to_string(), order);
    }
    if let Some(live_containers) = live_containers {
        normalize_task_container_patch(task, &mut sanitized, live_containers)?;
        let current_project_id =
            live_containers.task_project_id(task.get("projectId"), task.get("sectionId"));
        let updated_field = |name| sanitized.get(name).or_else(|| task.get(name));
        let project_id =
            live_containers.task_project_id(updated_field("projectId"), updated_field("sectionId"));
        if sanitized.contains_key("recurrence") || project_id != current_project_id {
            live_containers.validate_task_recurrence(project_id, updated_field("recurrence"))?;
        }
        if requested_status
            .as_deref()
            .is_some_and(|status| status != "reference")
        {
            reject_actionable_task_in_archived_project(task, &sanitized, live_containers)?;
        }
    }
    resolve_relative_start_patch(task, &mut sanitized)?;
    let series_id = task
        .get("recurrence")
        .and_then(Value::as_object)
        .and_then(|recurrence| recurrence.get("seriesId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| task.get("id").and_then(Value::as_str))
        .map(str::to_string);
    if let (Some(series_id), Some(recurrence)) = (series_id, sanitized.get_mut("recurrence")) {
        match recurrence {
            Value::Object(value) => {
                let has_series_id = value
                    .get("seriesId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|value| !value.is_empty());
                if !has_series_id {
                    value.insert("seriesId".to_string(), Value::String(series_id));
                }
            }
            Value::String(rule) if is_recurrence_rule(rule) => {
                *recurrence = json!({ "rule": rule.clone(), "seriesId": series_id });
            }
            _ => {}
        }
    }
    if let Some(requested_status) = requested_status {
        normalize_task_triage_patch(
            task,
            patch,
            &mut sanitized,
            &previous_status,
            &requested_status,
        );
    }
    let cancelling = has_non_empty_string(&sanitized, "cancelledAt");
    for (key, value) in sanitized {
        if value.is_null() && key == "viewSectionIds" && task.contains_key(&key) {
            task.insert(key, json!({}));
        } else if value.is_null() {
            task.remove(&key);
        } else {
            task.insert(key, value);
        }
    }
    let now = now_iso();
    if cancelling {
        task.insert("status".to_string(), Value::String("archived".to_string()));
        task.remove("boardOrder");
    }
    normalize_local_task_lifecycle(task, &now, Some(&previous_status));
    task.insert("updatedAt".to_string(), Value::String(now));
    bump_task_revision(task, device_id);
    Ok(())
}

fn normalize_task_triage_patch(
    task: &Map<String, Value>,
    original_patch: &Map<String, Value>,
    sanitized: &mut Map<String, Value>,
    previous_status: &str,
    requested_status: &str,
) {
    let old_focused = task.get("isFocusedToday").and_then(Value::as_bool) == Some(true);
    let star_turning_on =
        sanitized.get("isFocusedToday").and_then(Value::as_bool) == Some(true) && !old_focused;
    if requested_status == "inbox" && requested_status != previous_status {
        if star_turning_on {
            sanitized.insert("status".to_string(), Value::String("next".to_string()));
        } else {
            let resolved_focused = sanitized
                .get("isFocusedToday")
                .and_then(Value::as_bool)
                .unwrap_or(old_focused);
            if resolved_focused {
                sanitized.insert("isFocusedToday".to_string(), Value::Bool(false));
            }
        }
    }

    let final_status = sanitized
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or(requested_status)
        .to_string();
    if final_status != previous_status && !original_patch.contains_key("boardOrder") {
        sanitized.insert("boardOrder".to_string(), Value::Null);
    }

    if final_status == "reference" {
        let clear_advance = previous_status != "reference"
            || task
                .get("dueReminderLeadMinutes")
                .is_some_and(|value| !value.is_null())
            || sanitized
                .get("dueReminderLeadMinutes")
                .is_some_and(|value| !value.is_null());
        let clear_start_advance = previous_status != "reference"
            || task
                .get("startReminderLeadMinutes")
                .is_some_and(|value| !value.is_null())
            || sanitized
                .get("startReminderLeadMinutes")
                .is_some_and(|value| !value.is_null());
        for field in [
            "startTime",
            "dueDate",
            "relativeStartOffset",
            "reviewAt",
            "recurrence",
            "priority",
            "timeEstimate",
            "suppressMindwtrReminders",
            "repeatReminderMinutes",
            "dueReminderLeadMinutes",
            "startReminderLeadMinutes",
            "showFutureRecurrence",
            "focusOrder",
            "boardOrder",
        ] {
            sanitized.insert(field.to_string(), Value::Null);
        }
        if clear_advance {
            sanitized.insert("dueReminderLeadMinutes".to_string(), json!(0));
        }
        if clear_start_advance {
            sanitized.insert("startReminderLeadMinutes".to_string(), json!(0));
        }
        sanitized.insert("isFocusedToday".to_string(), Value::Bool(false));
        sanitized.insert("pushCount".to_string(), Value::Number(0.into()));
    }

    let resolved_focused = sanitized
        .get("isFocusedToday")
        .and_then(Value::as_bool)
        .unwrap_or(old_focused);
    if old_focused && !resolved_focused && !original_patch.contains_key("focusOrder") {
        sanitized.insert("focusOrder".to_string(), Value::Null);
    }
}

fn normalize_task_reminder_patch(patch: &mut Map<String, Value>, default_skip: bool) {
    if patch.get("dueReminderLeadMinutes").is_some_and(Value::is_null) {
        patch.insert("dueReminderLeadMinutes".to_string(), json!(0));
    }
    if patch
        .get("startReminderLeadMinutes")
        .is_some_and(Value::is_null)
    {
        patch.insert("startReminderLeadMinutes".to_string(), json!(0));
    }
    if let Some(policy) = patch.get("reminderPolicy").and_then(Value::as_str) {
        let skip =
            matches!(policy, "skip" | "start" | "due") || (policy == "inherit" && default_skip);
        patch.insert("suppressMindwtrReminders".to_string(), Value::Bool(skip));
    } else if patch.contains_key("reminderPolicy") {
        patch.remove("reminderPolicy");
    } else if let Some(skip) = patch
        .get("suppressMindwtrReminders")
        .and_then(Value::as_bool)
    {
        patch.insert(
            "reminderPolicy".to_string(),
            json!(if skip { "skip" } else { "send" }),
        );
    }
}

pub(crate) fn sanitize_task_patch_map(patch: &mut Map<String, Value>) -> Result<(), String> {
    for key in ["tags", "contexts"] {
        if let Some(items) = patch.get_mut(key).and_then(Value::as_array_mut) {
            for item in items {
                if let Some(token) = item.as_str() {
                    *item = Value::String(token.trim().to_string());
                }
            }
        }
    }
    if let Some(items) = patch.get_mut("checklist").and_then(Value::as_array_mut) {
        for item in items {
            if let Some(item) = item.as_object_mut() {
                item.entry("isCompleted".to_string())
                    .or_insert(Value::Bool(false));
            }
        }
    }

    for (key, value) in patch.iter() {
        let valid = match key.as_str() {
            "title" => value.as_str().is_some_and(|title| {
                !title.trim().is_empty() && js_string_length(title) <= MAX_TASK_TITLE_LENGTH
            }),
            "status" => value
                .as_str()
                .is_some_and(|status| validate_task_status(status).is_ok()),
            "tags" | "contexts" => value.as_array().is_some_and(|items| {
                items.iter().all(|item| {
                    item.as_str().is_some_and(|token| {
                        !token.is_empty() && js_string_length(token) <= MAX_TASK_TOKEN_LENGTH
                    })
                })
            }),
            "priority" => {
                value.is_null()
                    || value
                        .as_str()
                        .is_some_and(|item| matches!(item, "low" | "medium" | "high" | "urgent"))
            }
            "energyLevel" => {
                value.is_null()
                    || value
                        .as_str()
                        .is_some_and(|item| matches!(item, "low" | "medium" | "high"))
            }
            "taskMode" => {
                value.is_null()
                    || value
                        .as_str()
                        .is_some_and(|item| matches!(item, "task" | "list"))
            }
            "reminderPolicy" => {
                value.is_null()
                    || value.as_str().is_some_and(|policy| {
                        matches!(policy, "inherit" | "send" | "skip" | "start" | "due")
                    })
            }
            "textDirection" => {
                value.is_null()
                    || value
                        .as_str()
                        .is_some_and(|item| matches!(item, "auto" | "ltr" | "rtl"))
            }
            "assignedTo" | "description" | "location" | "projectId" | "sectionId" | "areaId" => {
                value.is_null() || value.is_string()
            }
            "startTime" | "dueDate" | "reviewAt" => {
                value.is_null() || value.as_str().is_some_and(valid_iso_date_like)
            }
            "cancelledAt" => {
                value.is_null()
                    || value.as_str().is_some_and(|timestamp| {
                        timestamp.as_bytes().get(10) == Some(&b'T')
                            && OffsetDateTime::parse(timestamp, &Rfc3339).is_ok()
                    })
            }
            "timeEstimate" => value.is_null() || valid_time_estimate(value),
            "showFutureRecurrence" | "isFocusedToday" | "suppressMindwtrReminders" => {
                value.is_boolean()
            }
            "pushCount" | "timeSpentMinutes" => {
                value.is_null() || value.as_i64().is_some_and(|number| number >= 0)
            }
            "dueReminderLeadMinutes" => {
                value.is_null() || value.as_i64().is_some_and(|minutes| (0..=10080).contains(&minutes))
            }
            "startReminderLeadMinutes" => {
                value.is_null()
                    || value
                        .as_i64()
                        .is_some_and(|minutes| matches!(minutes, 0 | 5 | 15 | 30 | 60))
            }
            "repeatReminderMinutes" => {
                value.is_null()
                    || value
                        .as_i64()
                        .is_some_and(|minutes| matches!(minutes, 0 | 5 | 10 | 15 | 30 | 60))
            }
            "order" | "orderNum" | "boardOrder" | "focusOrder" => {
                value.is_null() || valid_finite_integer(value)
            }
            "checklist" => value.is_null() || valid_checklist(value),
            "attachments" => value.is_null() || valid_attachments(value),
            "relativeStartOffset" => value.is_null() || valid_relative_start_offset(value),
            "recurrence" => value.is_null() || valid_recurrence(value),

            "viewSectionIds" => value.is_null() || valid_view_section_ids(value),
            _ => return Err(format!("Unsupported task field: {key}")),
        };
        if !valid {
            return Err(format!("Invalid task field: {key}"));
        }
    }
    Ok(())
}

fn valid_view_section_ids(value: &Value) -> bool {
    let Some(map) = value.as_object() else {
        return false;
    };
    map.values()
        .all(|entry| entry.as_str().is_some_and(|id| !id.trim().is_empty()))
}

fn js_string_length(value: &str) -> usize {
    value.encode_utf16().count()
}

fn valid_finite_integer(value: &Value) -> bool {
    value.as_i64().is_some()
        || value.as_u64().is_some()
        || value
            .as_f64()
            .is_some_and(|number| number.is_finite() && number.fract() == 0.0)
}

fn valid_time_estimate(value: &Value) -> bool {
    let Some(estimate) = value.as_str() else {
        return false;
    };
    if matches!(
        estimate,
        "5min" | "10min" | "15min" | "30min" | "1hr" | "2hr" | "3hr" | "4hr" | "4hr+"
    ) {
        return true;
    }
    estimate
        .strip_prefix("custom:")
        .and_then(|minutes| minutes.parse::<f64>().ok())
        .is_some_and(|minutes| minutes.is_finite() && minutes >= 1.0)
}

fn valid_relative_start_offset(value: &Value) -> bool {
    let Some(offset) = value.as_object() else {
        return false;
    };
    offset.len() == 2
        && offset
            .get("amount")
            .and_then(Value::as_i64)
            .is_some_and(|amount| (-10_000..=0).contains(&amount))
        && offset
            .get("unit")
            .and_then(Value::as_str)
            .is_some_and(|unit| matches!(unit, "minute" | "hour" | "day" | "week"))
}

fn resolve_relative_start_patch(
    task: &Map<String, Value>,
    patch: &mut Map<String, Value>,
) -> Result<(), String> {
    let has_due_date = patch.contains_key("dueDate");
    let has_start_time = patch.contains_key("startTime");
    let has_offset = patch.contains_key("relativeStartOffset");
    if !has_due_date && !has_start_time && !has_offset {
        return Ok(());
    }

    let next_due_date = if has_due_date {
        patch.get("dueDate").and_then(Value::as_str)
    } else {
        task.get("dueDate").and_then(Value::as_str)
    };
    let meaningful_start_edit = has_start_time
        && patch.get("startTime").and_then(Value::as_str)
            != task.get("startTime").and_then(Value::as_str);

    if has_offset {
        let computed = patch
            .get("relativeStartOffset")
            .filter(|offset| valid_relative_start_offset(offset))
            .zip(next_due_date)
            .map(|(offset, due_date)| compute_relative_start_time(due_date, offset))
            .transpose()?
            .flatten();
        if let Some(start_time) = computed {
            patch.insert("startTime".to_string(), Value::String(start_time));
        } else {
            patch.insert("relativeStartOffset".to_string(), Value::Null);
        }
        return Ok(());
    }

    if meaningful_start_edit {
        patch.insert("relativeStartOffset".to_string(), Value::Null);
        return Ok(());
    }

    let existing_offset = task
        .get("relativeStartOffset")
        .filter(|offset| valid_relative_start_offset(offset));
    if let Some(offset) = existing_offset.filter(|_| has_due_date) {
        let start_time = next_due_date
            .map(|due_date| compute_relative_start_time(due_date, offset))
            .transpose()?
            .flatten();
        if let Some(start_time) = start_time {
            patch.insert("startTime".to_string(), Value::String(start_time));
            patch.insert("relativeStartOffset".to_string(), offset.clone());
        } else {
            patch.insert("relativeStartOffset".to_string(), Value::Null);
        }
    }
    Ok(())
}

fn compute_relative_start_time(due_date: &str, offset: &Value) -> Result<Option<String>, String> {
    let conflict = || {
        "Task relative start conflict: the start cannot be computed from this due date; set it in the app"
            .to_string()
    };
    let amount = offset["amount"].as_i64().ok_or_else(conflict)?;
    let unit = offset["unit"].as_str().ok_or_else(conflict)?;
    let due = parse_schedule_value(due_date)
        .or_else(|_| parse_precise_instant(due_date))
        .map_err(|_| conflict())?;
    if due.form == ScheduleForm::DateOnly && matches!(unit, "minute" | "hour") {
        return Ok(None);
    }
    let shift = match unit {
        "minute" => time::Duration::minutes(amount),
        "hour" => time::Duration::hours(amount),
        "day" => time::Duration::days(amount),
        "week" => time::Duration::weeks(amount),
        _ => return Err(conflict()),
    };
    let start = due.shifted_on_the_clock(shift).ok_or_else(conflict)?;
    if due.form == ScheduleForm::Floating {
        log::info!("Desktop Local API relative start computed from a local due time extra.releaseCheck=v1.4.1/local-api-relative-start unit={unit}");
    }
    Ok(Some(start))
}

pub(crate) fn valid_iso_date_like(value: &str) -> bool {
    valid_iso_date(value) || valid_iso_datetime(value, true)
}

fn valid_iso_date(value: &str) -> bool {
    parse_iso_date_bytes(value.as_bytes()).is_some()
}

fn parse_iso_date_bytes(bytes: &[u8]) -> Option<Date> {
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let year = decimal_bytes(&bytes[..4]) as i32;
    let month = decimal_bytes(&bytes[5..7]) as u8;
    let day = decimal_bytes(&bytes[8..]) as u8;
    Date::from_calendar_date(year, Month::try_from(month).ok()?, day).ok()
}

fn decimal_bytes(bytes: &[u8]) -> u32 {
    bytes
        .iter()
        .fold(0, |value, byte| value * 10 + u32::from(byte - b'0'))
}

fn valid_iso_datetime(value: &str, timezone_required: bool) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 19
        || bytes.get(10) != Some(&b'T')
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
        || parse_iso_date_bytes(&bytes[..10]).is_none()
        || !bytes[11..13].iter().all(u8::is_ascii_digit)
        || !bytes[14..16].iter().all(u8::is_ascii_digit)
        || !bytes[17..19].iter().all(u8::is_ascii_digit)
    {
        return false;
    }
    let hour = decimal_bytes(&bytes[11..13]);
    let minute = decimal_bytes(&bytes[14..16]);
    let second = decimal_bytes(&bytes[17..19]);
    if hour > 23 || minute > 59 || second > 59 {
        return false;
    }

    let mut index = 19;
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        let fraction_start = index;
        while bytes.get(index).is_some_and(u8::is_ascii_digit) {
            index += 1;
        }
        if !(1..=3).contains(&(index - fraction_start)) {
            return false;
        }
    }

    if index == bytes.len() {
        return !timezone_required;
    }
    let timezone_valid = bytes[index..] == *b"Z"
        || (bytes.len() == index + 6
            && matches!(bytes[index], b'+' | b'-')
            && bytes[index + 3] == b':'
            && bytes[index + 1..index + 3].iter().all(u8::is_ascii_digit)
            && bytes[index + 4..].iter().all(u8::is_ascii_digit));
    timezone_valid && OffsetDateTime::parse(value, &Rfc3339).is_ok()
}

#[derive(Debug, Default, PartialEq, Eq)]
struct RecurrenceSchedule {
    rule: String,
    by_day: Vec<String>,
    by_month_day: Vec<i64>,
    week_start: Option<String>,
    count: Option<i64>,
    until: Option<String>,
}

pub(crate) fn normalize_mcp_recurrence(value: &Value) -> Result<Value, String> {
    if value.is_null() {
        return Ok(Value::Null);
    }
    let result = if let Some(rrule) = value.as_str() {
        let parsed = parse_supported_rrule(rrule).ok_or("Invalid task recurrence")?;
        let mut recurrence = json!({"rule": parsed.rule, "rrule":rrule.trim()})
            .as_object()
            .unwrap()
            .clone();
        if !parsed.by_day.is_empty() {
            recurrence.insert("byDay".into(), json!(parsed.by_day));
        }
        if !parsed.by_month_day.is_empty() {
            recurrence.insert("byMonthDay".into(), json!(parsed.by_month_day));
        }
        if let Some(value) = parsed.week_start {
            recurrence.insert("weekStart".into(), json!(value));
        }
        if let Some(value) = parsed.count {
            recurrence.insert("count".into(), json!(value));
        }
        if let Some(value) = parsed.until {
            recurrence.insert("until".into(), json!(value));
        }
        if let Some(series) = rrule.split(';').find_map(|token| {
            token
                .split_once('=')
                .filter(|(key, _)| key.eq_ignore_ascii_case("X-MINDWTR-SERIES-ID"))
                .map(|(_, value)| value)
        }) {
            recurrence.insert("seriesId".into(), json!(series));
        }
        Value::Object(recurrence)
    } else {
        value.clone()
    };
    if !result.is_object() || !valid_recurrence(&result) {
        return Err("Invalid task recurrence".into());
    }
    Ok(result)
}

fn valid_recurrence(value: &Value) -> bool {
    if let Some(rule) = value.as_str() {
        return is_recurrence_rule(rule);
    }
    let Some(recurrence) = value.as_object() else {
        return false;
    };
    recurrence.iter().all(|(key, value)| match key.as_str() {
        "rule" => value.as_str().is_some_and(is_recurrence_rule),
        "seriesId" => value
            .as_str()
            .is_some_and(|item| !item.trim().is_empty() && item.len() <= 500),
        "until" => value.as_str().is_some_and(valid_recurrence_until),
        "rrule" => value.as_str().and_then(parse_supported_rrule).is_some(),
        "strategy" => value
            .as_str()
            .is_some_and(|item| matches!(item, "strict" | "fluid")),
        "byDay" => value.as_array().is_some_and(|items| {
            items
                .iter()
                .all(|item| item.as_str().is_some_and(valid_recurrence_by_day))
        }),
        "byMonthDay" => value.as_array().is_some_and(|items| {
            items.len() <= 31
                && items.iter().all(|item| {
                    item.as_i64()
                        .is_some_and(|day| (1..=31).contains(&day) || day == -1)
                })
        }),
        "weekStart" => value.as_str().is_some_and(valid_recurrence_weekday),
        "count" => value.as_i64().is_some_and(|count| count > 0),
        "preserveChecklistOnRepeat" => value.is_boolean(),
        "completedOccurrences" => value.as_i64().is_some_and(|count| count >= 0),
        "anchorDay" | "startAnchorDay" | "dueAnchorDay" | "reviewAnchorDay" => {
            value.as_i64().is_some_and(|day| (1..=31).contains(&day))
        }
        _ => false,
    }) && recurrence_schedule(recurrence).is_some_and(|schedule| {
        compatible_recurrence_schedule(&schedule)
            && recurrence
                .get("rrule")
                .and_then(Value::as_str)
                .is_none_or(|rrule| {
                    parse_supported_rrule(rrule)
                        .is_some_and(|parsed| same_recurrence_schedule(&schedule, &parsed))
                })
    })
}

fn recurrence_schedule(recurrence: &Map<String, Value>) -> Option<RecurrenceSchedule> {
    let parsed = recurrence
        .get("rrule")
        .and_then(Value::as_str)
        .and_then(parse_supported_rrule);
    let mut by_day = recurrence
        .get("byDay")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if by_day.is_empty() {
        by_day = parsed
            .as_ref()
            .map(|schedule| schedule.by_day.clone())
            .unwrap_or_default();
    }
    by_day.sort();
    by_day.dedup();

    let mut by_month_day = recurrence
        .get("byMonthDay")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_i64).collect::<Vec<_>>())
        .unwrap_or_default();
    if by_month_day.is_empty() {
        by_month_day = parsed
            .as_ref()
            .map(|schedule| schedule.by_month_day.clone())
            .unwrap_or_default();
    }
    by_month_day.sort_unstable();
    by_month_day.dedup();

    Some(RecurrenceSchedule {
        rule: recurrence.get("rule")?.as_str()?.to_string(),
        by_day,
        by_month_day,
        week_start: recurrence
            .get("weekStart")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                parsed
                    .as_ref()
                    .and_then(|schedule| schedule.week_start.clone())
            }),
        count: recurrence
            .get("count")
            .and_then(Value::as_i64)
            .or_else(|| parsed.as_ref().and_then(|schedule| schedule.count)),
        until: recurrence
            .get("until")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| parsed.as_ref().and_then(|schedule| schedule.until.clone())),
    })
}

fn compatible_recurrence_schedule(schedule: &RecurrenceSchedule) -> bool {
    match schedule.rule.as_str() {
        "weekly" => {
            schedule.by_month_day.is_empty()
                && schedule
                    .by_day
                    .iter()
                    .all(|day| valid_recurrence_weekday(day))
        }
        "monthly" => {
            schedule.week_start.is_none()
                && (schedule.by_day.is_empty() || schedule.by_month_day.is_empty())
                && schedule
                    .by_day
                    .iter()
                    .all(|day| valid_ordinal_recurrence_weekday(day))
        }
        "daily" | "yearly" => {
            schedule.by_day.is_empty()
                && schedule.by_month_day.is_empty()
                && schedule.week_start.is_none()
        }
        _ => false,
    }
}

fn same_recurrence_schedule(left: &RecurrenceSchedule, right: &RecurrenceSchedule) -> bool {
    left.rule == right.rule
        && left.by_day == right.by_day
        && left.by_month_day == right.by_month_day
        && left.week_start == right.week_start
        && left.count == right.count
        && same_recurrence_until(left.until.as_deref(), right.until.as_deref())
}

fn same_recurrence_until(left: Option<&str>, right: Option<&str>) -> bool {
    if left == right {
        return true;
    }
    let (Some(left), Some(right)) = (left, right) else {
        return false;
    };
    let (Ok(left), Ok(right)) = (
        OffsetDateTime::parse(left, &Rfc3339),
        OffsetDateTime::parse(right, &Rfc3339),
    ) else {
        return false;
    };
    left.unix_timestamp_nanos() == right.unix_timestamp_nanos()
}

fn parse_supported_rrule(value: &str) -> Option<RecurrenceSchedule> {
    let value = value.trim();
    if value.is_empty() || value.len() > 2_000 {
        return None;
    }
    let mut seen = HashSet::new();
    let mut schedule = RecurrenceSchedule::default();
    for token in value.split(';') {
        if token.matches('=').count() != 1 {
            return None;
        }
        let (key, raw) = token.split_once('=')?;
        if key.is_empty() || raw.is_empty() {
            return None;
        }
        let key = key.to_ascii_uppercase();
        if !seen.insert(key.clone()) {
            return None;
        }
        match key.as_str() {
            "FREQ" => {
                schedule.rule = match raw.to_ascii_uppercase().as_str() {
                    "DAILY" => "daily",
                    "WEEKLY" => "weekly",
                    "MONTHLY" => "monthly",
                    "YEARLY" => "yearly",
                    _ => return None,
                }
                .to_string();
            }
            "INTERVAL" => {
                let interval = parse_positive_integer(raw)?;
                if interval > 999 {
                    return None;
                }
            }
            "BYDAY" => {
                let mut days = raw
                    .split(',')
                    .map(str::to_ascii_uppercase)
                    .collect::<Vec<_>>();
                if days.iter().any(|day| !valid_recurrence_by_day(day)) {
                    return None;
                }
                days.sort();
                days.dedup();
                schedule.by_day = days;
            }
            "BYMONTHDAY" => {
                let mut days = raw
                    .split(',')
                    .map(|token| token.trim().parse::<i64>().ok())
                    .collect::<Option<Vec<_>>>()?;

                if days.iter().any(|day| !(1..=31).contains(day) && *day != -1) {
                    return None;
                }
                days.sort_unstable();
                days.dedup();
                schedule.by_month_day = days;
            }
            "WKST" => {
                let weekday = raw.to_ascii_uppercase();
                if !valid_recurrence_weekday(&weekday) {
                    return None;
                }
                schedule.week_start = Some(weekday);
            }
            "COUNT" => schedule.count = Some(parse_positive_integer(raw)?),
            "UNTIL" => schedule.until = Some(parse_rrule_until(raw)?),
            "X-MINDWTR-SERIES-ID" => {}
            _ => return None,
        }
    }
    if schedule.rule.is_empty() || !compatible_recurrence_schedule(&schedule) {
        return None;
    }
    Some(schedule)
}

fn parse_positive_integer(value: &str) -> Option<i64> {
    if value.starts_with('0') || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value
        .parse::<i64>()
        .ok()
        .filter(|value| (1..=9_007_199_254_740_991).contains(value))
}

fn parse_rrule_until(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() == 8 && bytes.iter().all(u8::is_ascii_digit) {
        let canonical = format!("{}-{}-{}", &value[..4], &value[4..6], &value[6..]);
        return valid_iso_date(&canonical).then_some(canonical);
    }
    if !matches!(bytes.len(), 13..=16)
        || !bytes[..8].iter().all(u8::is_ascii_digit)
        || !bytes[8].eq_ignore_ascii_case(&b'T')
        || !bytes[9..13].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let has_utc = bytes
        .last()
        .is_some_and(|byte| byte.eq_ignore_ascii_case(&b'Z'));
    let value_end = bytes.len() - usize::from(has_utc);
    let second = match value_end {
        13 => "00",
        15 if bytes[13..15].iter().all(u8::is_ascii_digit) => &value[13..15],
        _ => return None,
    };
    let canonical = format!(
        "{}-{}-{}T{}:{}:{}{}",
        &value[..4],
        &value[4..6],
        &value[6..8],
        &value[9..11],
        &value[11..13],
        second,
        if has_utc { "Z" } else { "" }
    );
    valid_recurrence_until(&canonical).then_some(canonical)
}

fn valid_recurrence_until(value: &str) -> bool {
    valid_iso_date(value) || valid_iso_datetime(value, false)
}

fn valid_recurrence_weekday(value: &str) -> bool {
    matches!(value, "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU")
}

fn valid_recurrence_by_day(value: &str) -> bool {
    valid_recurrence_weekday(value)
        || ["1", "2", "3", "4", "-1"].iter().any(|prefix| {
            value
                .strip_prefix(prefix)
                .is_some_and(valid_recurrence_weekday)
        })
}

fn valid_ordinal_recurrence_weekday(value: &str) -> bool {
    ["1", "2", "3", "4", "-1"].iter().any(|prefix| {
        value
            .strip_prefix(prefix)
            .is_some_and(valid_recurrence_weekday)
    })
}

fn valid_checklist(value: &Value) -> bool {
    value.as_array().is_some_and(|items| {
        items.iter().all(|item| {
            let Some(item) = item.as_object() else {
                return false;
            };
            item.len() == 3
                && item
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| !id.trim().is_empty())
                && item
                    .get("title")
                    .and_then(Value::as_str)
                    .is_some_and(|title| !title.trim().is_empty())
                && item.get("isCompleted").is_some_and(Value::is_boolean)
        })
    })
}

fn valid_attachment_cloud_key(value: &str) -> bool {
    fn valid_name(name: &str) -> bool {
        let mut chars = name.chars();
        chars
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric())
            && chars.all(|item| item.is_ascii_alphanumeric() || item == '_' || item == '-')
    }

    if let Some(record_id) = value.strip_prefix("cloudkit:") {
        return valid_name(record_id);
    }
    let Some(name) = value.strip_prefix("attachments/") else {
        return false;
    };
    let (stem, extension) = match name.split_once('.') {
        Some((stem, extension)) => (stem, Some(extension)),
        None => (name, None),
    };
    if !valid_name(stem) {
        return false;
    }
    let Some(extension) = extension else {
        return true;
    };
    let mut chars = extension.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric())
        && extension.chars().count() <= 128
        && chars
            .all(|item| item.is_ascii_alphanumeric() || item == '.' || item == '_' || item == '-')
}

fn refuse_added_network_share_attachments(
    next: Option<&Value>,
    existing: Option<&Value>,
) -> Result<(), String> {
    let is_live = |attachment: &Value| !has_string_field(attachment, "deletedAt");
    let existing = existing.and_then(Value::as_array);
    let added = next.and_then(Value::as_array).is_some_and(|items| {
        items.iter().any(|item| {
            is_live(item)
                && item["uri"]
                    .as_str()
                    .is_some_and(crate::mcp_tools::is_network_share_uri)
                && !existing.is_some_and(|current| {
                    current.iter().any(|current| {
                        is_live(current)
                            && current["id"] == item["id"]
                            && current["uri"] == item["uri"]
                    })
                })
        })
    });
    if added {
        return Err("Attachment uri must not point at a network share".to_string());
    }
    Ok(())
}

fn valid_attachments(value: &Value) -> bool {
    value.as_array().is_some_and(|attachments| {
        attachments.iter().all(|attachment| {
            let Some(attachment) = attachment.as_object() else {
                return false;
            };
            attachment.iter().all(|(key, value)| match key.as_str() {
                "id" | "title" | "uri" | "createdAt" | "updatedAt" => {
                    value.as_str().is_some_and(|item| !item.trim().is_empty())
                }
                "kind" => value
                    .as_str()
                    .is_some_and(|kind| matches!(kind, "file" | "link")),
                "mimeType" | "deletedAt" | "fileHash" | "staleContentHash" => value.is_string(),

                "pendingContentUpload" => value.is_boolean(),
                "cloudKey" => value.as_str().is_some_and(valid_attachment_cloud_key),
                "size" | "contentRev" | "contentMtimeMs" | "contentSize" => {
                    value.as_u64().is_some()
                }
                "localStatus" => value.as_str().is_some_and(|status| {
                    matches!(
                        status,
                        "available" | "missing" | "uploading" | "downloading"
                    )
                }),
                _ => false,
            }) && ["id", "kind", "title", "uri", "createdAt", "updatedAt"]
                .iter()
                .all(|key| attachment.contains_key(*key))
        })
    })
}

fn validate_task_status(status: &str) -> Result<(), String> {
    match status {
        "inbox" | "next" | "waiting" | "someday" | "reference" | "done" | "archived" => Ok(()),
        _ => Err(format!("Invalid status: {status}")),
    }
}

pub(crate) fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hi = bytes.get(index + 1).and_then(|value| hex_value(*value))?;
            let lo = bytes.get(index + 2).and_then(|value| hex_value(*value))?;
            decoded.push((hi << 4) | lo);
            index += 3;
        } else if bytes[index] == b'+' {
            decoded.push(b' ');
            index += 1;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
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

#[cfg(test)]
mod tests {
    fn window_notifications_after_request(
        mcp_permissions: Option<crate::mcp_server::McpPermissions>,
        request: ApiRequest,
        outcome: Result<Value, String>,
    ) -> usize {
        let notifications = std::cell::Cell::new(0);
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let outcome = std::cell::RefCell::new(Some(outcome));
        dispatch_local_request(
            "secret",
            &access,
            mcp_permissions,
            8722,
            request,
            |_| {
                outcome
                    .borrow_mut()
                    .take()
                    .expect("one execution per request")
            },
            || notifications.set(notifications.get() + 1),
        );
        notifications.get()
    }

    fn mcp_tool_request(name: &str, arguments: Value) -> ApiRequest {
        ApiRequest {
            method: "POST".into(),
            path: "/mcp".into(),
            query: HashMap::new(),
            headers: HashMap::from([
                ("host".into(), "127.0.0.1:8722".into()),
                ("authorization".into(), "Bearer secret".into()),
                ("content-type".into(), "application/json".into()),
                (
                    "accept".into(),
                    "application/json, text/event-stream".into(),
                ),
            ]),
            body: serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }))
            .unwrap(),
        }
    }

    fn rest_request(method: &str, path: &str, body: Value) -> ApiRequest {
        ApiRequest {
            method: method.into(),
            path: path.into(),
            query: HashMap::new(),
            headers: HashMap::from([("authorization".into(), "Bearer secret".into())]),
            body: if body.is_null() {
                Vec::new()
            } else {
                serde_json::to_vec(&body).unwrap()
            },
        }
    }

    #[test]
    fn committed_local_api_and_mcp_writes_notify_the_window_once() {
        let mcp = Some(crate::mcp_server::McpPermissions {
            allow_write: true,
            allow_archive: true,
            allow_delete: true,
            allow_attach_files: true,
        });
        let task = json!({"task": {"id": "task", "title": "Task"}});
        let add_task = || mcp_tool_request("mindwtr_add_task", json!({"title": "Task"}));
        let create_task = || rest_request("POST", "/tasks", json!({"title": "Task"}));

        assert_eq!(
            window_notifications_after_request(mcp, add_task(), Ok(task.clone())),
            1
        );
        assert_eq!(
            window_notifications_after_request(None, create_task(), Ok(task.clone())),
            1
        );
        assert_eq!(
            window_notifications_after_request(
                mcp,
                mcp_tool_request("mindwtr_get_task", json!({"id": "task"})),
                Ok(task.clone()),
            ),
            0
        );
        assert_eq!(
            window_notifications_after_request(
                None,
                rest_request("GET", "/tasks", Value::Null),
                Ok(json!({"tasks": []})),
            ),
            0
        );
        assert_eq!(
            window_notifications_after_request(mcp, add_task(), Err("Task not found".into())),
            0
        );
        assert_eq!(
            window_notifications_after_request(None, create_task(), Err("Task not found".into())),
            0
        );
        assert_eq!(
            window_notifications_after_request(
                Some(crate::mcp_server::McpPermissions::default()),
                add_task(),
                Ok(task),
            ),
            0
        );
    }

    fn reliability_create(
        conn: &rusqlite::Connection,
        token: &str,
        credential: &str,
        body: &Value,
        now: i64,
    ) -> Result<(Value, bool), String> {
        let operation = LocalOperation::CreateTaskWithReceipt {
            body: body.as_object().unwrap().clone(),
            receipt: create_receipt(token, body)?,
        }
        .bind_credential(credential);
        let LocalOperation::CreateTaskWithReceipt { body, receipt } = operation else {
            unreachable!()
        };
        let operation = LocalOperation::CreateTask(body);
        let (response, _, changed) = crate::storage::local_receipt_operation_test_commit(
            conn,
            TaskMutationReadScope::create(None, None, None, false),
            Some(&receipt),
            now,
            |data| {
                let (id, rows) = mutate_task_operation(data, &operation)?;
                Ok((task_response(persisted_task(data, &id)?), rows))
            },
        )?;
        Ok((response, changed))
    }

    #[test]
    fn reliability_receipt_reopens_replays_original_without_resurrection_and_isolates_scope() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("receipts.db");
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let payload = json!({"title":"Original", "props":{"attachments":[{"uri":"https://example.com/note"}]}});
        let (first, changed) =
            reliability_create(&conn, "operation-1", "credential-a", &payload, 100).unwrap();
        assert!(changed);
        assert!(valid_task_response(&first));
        let id = first["task"]["id"].as_str().unwrap();
        let canonical = crate::storage::read_sqlite_data(&conn).unwrap();
        assert_eq!(first, task_response(find_task(&canonical, id).unwrap()));
        drop(conn);
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        for mutation in [
            json!({"description":"Later edit"}),
            json!({"title":"Changed"}),
        ] {
            let operation = LocalOperation::PatchTask {
                id: id.into(),
                body: mutation.as_object().unwrap().clone(),
            };
            crate::storage::local_operation_test_commit(
                &conn,
                task_patch_read_scope(id, mutation.as_object().unwrap()),
                |data| mutate_task_operation(data, &operation),
            )
            .unwrap();
            let (replayed, changed) =
                reliability_create(&conn, "operation-1", "credential-a", &payload, 101).unwrap();
            assert_eq!(replayed, first);
            assert!(!changed);
        }
        conn.execute("UPDATE tasks SET deletedAt = '2026-11-01T00:00:00Z', purgedAt = '2026-11-01T00:00:00Z' WHERE id = ?1", [id]).unwrap();
        assert_eq!(
            reliability_create(&conn, "operation-1", "credential-a", &payload, 102).unwrap(),
            (first.clone(), false)
        );
        conn.execute("DELETE FROM tasks WHERE id = ?1", [id])
            .unwrap();
        assert_eq!(
            reliability_create(&conn, "operation-1", "credential-a", &payload, 103).unwrap(),
            (first.clone(), false)
        );
        assert_eq!(
            crate::storage::read_sqlite_data(&conn).unwrap()["tasks"],
            json!([])
        );
        assert_eq!(
            reliability_create(
                &conn,
                "operation-1",
                "credential-a",
                &json!({"title":"Different"}),
                103
            )
            .unwrap_err(),
            "idempotency_conflict"
        );
        let (other, changed) =
            reliability_create(&conn, "operation-1", "credential-b", &payload, 103).unwrap();
        assert!(changed);
        assert_ne!(first["task"]["id"], other["task"]["id"]);
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        assert_eq!(
            reliability_create(&conn, "operation-1", "credential-a", &payload, 104).unwrap(),
            (first.clone(), false)
        );
        let mut workspace = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut workspace, &empty_local_api_data()).unwrap();
        let (isolated, changed) =
            reliability_create(&workspace, "operation-1", "credential-a", &payload, 100).unwrap();
        assert!(changed);
        assert_ne!(first["task"]["id"], isolated["task"]["id"]);
        assert!(canonical.get("local_api_create_receipts").is_none());
    }

    #[test]
    fn reliability_receipt_rollback_expiry_capacity_and_corruption_fail_closed() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let payload = json!({"title":"Original"});
        conn.execute_batch("CREATE TRIGGER fail_receipt BEFORE INSERT ON local_api_create_receipts BEGIN SELECT RAISE(FAIL, 'receipt failure'); END;").unwrap();
        assert!(reliability_create(&conn, "retry", "credential", &payload, 100).is_err());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM local_api_create_receipts",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        conn.execute_batch("DROP TRIGGER fail_receipt;").unwrap();
        assert!(
            reliability_create(&conn, "invalid", "credential", &json!({"title":""}), 100).is_err()
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM local_api_create_receipts",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        let (first, _) = reliability_create(&conn, "retry", "credential", &payload, 100).unwrap();
        assert_eq!(
            reliability_create(&conn, "retry", "credential", &payload, 604899).unwrap(),
            (first.clone(), false)
        );
        let (expired, changed) =
            reliability_create(&conn, "retry", "credential", &payload, 604900).unwrap();
        assert!(changed);
        assert_ne!(first["task"]["id"], expired["task"]["id"]);
        conn.execute(
            "UPDATE local_api_create_receipts SET result_json = 'null'",
            [],
        )
        .unwrap();
        assert!(
            reliability_create(&conn, "retry", "credential", &payload, 604901)
                .unwrap_err()
                .starts_with("Invalid local API receipt")
        );
        conn.execute(
            "UPDATE local_api_create_receipts SET result_json = ?1",
            [expired.to_string()],
        )
        .unwrap();
        conn.execute_batch("WITH RECURSIVE items(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM items WHERE n < 9999) INSERT INTO local_api_create_receipts SELECT 'capacity', 'create_task', CAST(n AS TEXT), 'fingerprint', '{}', 700000 FROM items;").unwrap();
        assert_eq!(
            reliability_create(&conn, "retry", "credential", &payload, 604901).unwrap(),
            (expired, false)
        );
        assert_eq!(
            reliability_create(&conn, "new", "credential", &payload, 604901).unwrap_err(),
            "idempotency_capacity"
        );
        assert!(
            reliability_create(&conn, "new", "credential", &payload, 700000)
                .unwrap()
                .1
        );
        assert!(reliability_create(&conn, "overflow", "credential", &payload, i64::MAX).is_err());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            3
        );
    }

    #[test]
    fn reliability_conditional_patch_rechecks_authoritative_content_and_noop_skips_rows() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("conditional.db");
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let (first, _) = reliability_create(
            &conn,
            "create",
            "credential",
            &json!({"title":"Original","props":{"tags":["tag"]}}),
            100,
        )
        .unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        let version = first["version"].as_str().unwrap();
        let operation = LocalOperation::ConditionalPatchTask {
            id: id.into(),
            body: json!({"title":"Original","tags":[" tag "],"showFutureRecurrence":false})
                .as_object()
                .unwrap()
                .clone(),
            condition: TaskMatchCondition::Versions(vec![version.into()]),
        };
        conn.execute_batch("CREATE TRIGGER fail_task_update BEFORE INSERT ON tasks BEGIN SELECT RAISE(FAIL, 'unexpected task write'); END;").unwrap();
        let (result, _, changed) = crate::storage::local_receipt_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(id, false),
            None,
            100,
            |data| {
                let (_, rows) = mutate_task_operation(data, &operation)?;
                Ok((task_response(find_task(data, id).unwrap()), rows))
            },
        )
        .unwrap();
        assert!(!changed, "before={first} after={result}");
        assert_eq!(result, first);
        let true_without_recurrence = LocalOperation::PatchTask {
            id: id.into(),
            body: json!({"showFutureRecurrence":true})
                .as_object()
                .unwrap()
                .clone(),
        };
        crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(id, false),
            |data| mutate_task_operation(data, &true_without_recurrence),
        )
        .unwrap();
        conn.execute_batch("DROP TRIGGER fail_task_update;")
            .unwrap();
        let retry_error = crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(id, false),
            |data| {
                mutate_task_operation(data, &operation)?;
                Err("database is locked".into())
            },
        )
        .unwrap_err();
        assert_eq!(retry_error, "database is locked");
        let other = rusqlite::Connection::open(&path).unwrap();
        other
            .execute(
                "UPDATE tasks SET title = 'Concurrent same revision edit' WHERE id = ?1",
                [id],
            )
            .unwrap();
        let error = crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(id, false),
            |data| mutate_task_operation(data, &operation),
        )
        .unwrap_err();
        assert_eq!(error, "task_version_conflict");
        assert_eq!(api_error_response(error).status, 412);
        let unconditional = LocalOperation::PatchTask {
            id: id.into(),
            body: json!({"description":"Unconditional remains supported"})
                .as_object()
                .unwrap()
                .clone(),
        };
        let persisted = crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(id, false),
            |data| mutate_task_operation(data, &unconditional),
        )
        .unwrap();
        assert_eq!(find_task(&persisted, id).unwrap()["rev"], 2);
        let mut repaired = persisted.clone();
        repaired["tasks"][0]["completedAt"] = json!("2026-11-01T00:00:00Z");
        let (_, rows) = mutate_task_operation(
            &mut repaired,
            &LocalOperation::PatchTask {
                id: id.into(),
                body: Map::new(),
            },
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        assert!(rows[0].get("completedAt").is_none());
        assert_eq!(rows[0]["rev"], 3);
    }

    #[test]
    fn lifecycle_reopen_and_area_create_routes_are_classified_writes() {
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        for (path, body) in [
            ("/tasks/task/reopen", json!({})),
            ("/areas", json!({"name":"Work"})),
        ] {
            let response = handle_api_operation(
                "credential",
                &access,
                ApiRequest {
                    method: "POST".into(),
                    path: path.into(),
                    query: HashMap::new(),
                    headers: HashMap::from([("authorization".into(), "Bearer credential".into())]),
                    body: serde_json::to_vec(&body).unwrap(),
                },
                |operation| {
                    assert!(operation.writes());
                    Ok(json!({"ok":true}))
                },
            );
            assert_eq!(response.status, 200);
        }
    }

    #[test]
    fn polling_task_list_http_uses_query_scoped_validators_without_writing() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        data["tasks"] = json!([
            {"id":"first","title":"First","status":"next","tags":[],"contexts":[],"rev":1,"createdAt":"2026-11-01T00:00:00Z","updatedAt":"2026-11-01T00:00:00Z"},
            {"id":"second","title":"Second","status":"waiting","tags":[],"contexts":[],"rev":1,"createdAt":"2026-11-01T00:00:00Z","updatedAt":"2026-11-01T00:00:00Z"},
            {"id":"deleted","title":"Deleted","status":"done","tags":[],"contexts":[],"rev":1,"createdAt":"2026-11-01T00:00:00Z","updatedAt":"2026-11-01T00:00:00Z","deletedAt":"2026-11-01T00:00:00Z"}
        ]);
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let access = LocalApiAccess {
            allow_write: false,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let calls = std::cell::Cell::new(0);
        let dispatch = |path: &str,
                        query: HashMap<String, String>,
                        condition: Option<String>,
                        authorized: bool| {
            let mut headers = HashMap::new();
            if authorized {
                headers.insert("authorization".into(), "Bearer credential".into());
            }
            if let Some(condition) = condition {
                headers.insert("if-none-match".into(), condition);
            }
            handle_api_operation(
                "credential",
                &access,
                ApiRequest {
                    method: "GET".into(),
                    path: path.into(),
                    query,
                    headers,
                    body: vec![],
                },
                |operation| {
                    calls.set(calls.get() + 1);
                    let LocalOperation::ListTasks(query) = operation else {
                        panic!()
                    };
                    let data = crate::storage::read_sqlite_data(&conn)?;
                    Ok(task_list_response(filter_tasks(
                        array_items(&data, "tasks"),
                        &query,
                    )?))
                },
            )
        };
        let first = dispatch("/tasks", HashMap::new(), None, true);
        let raw = http_response(&first);
        let tag = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .expect("task list ETag")
            .to_string();
        assert!(tag.starts_with("\"task-list-sha256-"));
        assert!(raw.contains("Cache-Control: private, no-cache\r\n"));
        assert_eq!(first.body["tasks"].as_array().unwrap().len(), 2);
        for condition in [
            tag.clone(),
            format!("W/{tag}"),
            format!("\"unrelated,opaque\", W/{tag}"),
            format!("{tag},"),
            format!(", , W/{tag}, , \"other\", "),
            "*".into(),
        ] {
            let unchanged = dispatch("/v1/tasks", HashMap::new(), Some(condition), true);
            assert_eq!(unchanged.status, 304);
            let raw = http_response(&unchanged);
            assert!(raw.ends_with("\r\n\r\n"));
            assert!(!raw.contains("Content-Length:"));
            assert!(!raw.contains("Content-Type:"));
            assert!(raw.contains(&format!("ETag: {tag}\r\n")));
        }
        let executed = calls.get();
        assert_eq!(
            dispatch("/tasks", HashMap::new(), Some(tag.clone()), false).status,
            401
        );
        for condition in ["unquoted", "\"unterminated", "*, \"tag\"", "W/ \"tag\""] {
            assert_eq!(
                dispatch("/tasks", HashMap::new(), Some(condition.into()), true).status,
                400
            );
        }
        assert_eq!(
            dispatch(
                "/tasks",
                HashMap::from([("status".into(), "invalid".into())]),
                Some(tag.clone()),
                true
            )
            .status,
            400
        );
        assert_eq!(calls.get(), executed);
        for condition in ["", ", , ", "\"unknown\""] {
            assert_eq!(
                dispatch("/tasks", HashMap::new(), Some(condition.into()), true).status,
                200
            );
        }
        let empty_query = HashMap::from([("query".into(), "absent".into())]);
        assert_eq!(
            dispatch("/tasks", empty_query.clone(), Some(tag.clone()), true).status,
            200
        );
        assert_eq!(
            dispatch("/tasks", empty_query, Some("*".into()), true).status,
            304
        );
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        conn.execute(
            "UPDATE tasks SET title = 'Backdated edit' WHERE id = 'second'",
            [],
        )
        .unwrap();
        let changed = dispatch("/tasks", HashMap::new(), Some(tag.clone()), true);
        assert_eq!(changed.status, 200);
        assert!(!http_response(&changed).contains(&format!("ETag: {tag}\r\n")));
        let filtered = HashMap::from([("status".into(), "next".into())]);
        let response = dispatch("/tasks", filtered.clone(), None, true);
        let raw = http_response(&response);
        let filtered_tag = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        conn.execute(
            "UPDATE tasks SET title = 'Outside selection' WHERE id = 'second'",
            [],
        )
        .unwrap();
        assert_eq!(
            dispatch("/tasks", filtered, Some(filtered_tag), true).status,
            304
        );
        let tombstones =
            HashMap::from([("all".into(), "1".into()), ("deleted".into(), "1".into())]);
        let response = dispatch("/tasks", tombstones.clone(), None, true);
        assert_eq!(response.body["tasks"].as_array().unwrap().len(), 3);
        let raw = http_response(&response);
        let tombstone_tag = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        conn.execute(
            "UPDATE tasks SET title = 'Changed tombstone' WHERE id = 'deleted'",
            [],
        )
        .unwrap();
        assert_eq!(
            dispatch("/tasks", tombstones, Some(tombstone_tag), true).status,
            200
        );
        let response = dispatch("/tasks", HashMap::new(), None, true);
        let raw = http_response(&response);
        let before_removal = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        conn.execute(
            "UPDATE tasks SET deletedAt = '2026-11-02T00:00:00Z' WHERE id = 'first'",
            [],
        )
        .unwrap();
        assert_eq!(
            dispatch("/tasks", HashMap::new(), Some(before_removal), true).status,
            200
        );
        let normalized = HashMap::from([
            ("query".into(), " OUTSIDE ".into()),
            ("isFocusedToday".into(), "false".into()),
        ]);
        let response = dispatch("/tasks", normalized, None, true);
        let raw = http_response(&response);
        let normalized_tag = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        assert_eq!(
            dispatch(
                "/v1/tasks",
                HashMap::from([
                    ("isFocusedToday".into(), "0".into()),
                    ("query".into(), "outside".into())
                ]),
                Some(normalized_tag),
                true
            )
            .status,
            304
        );
        let empty = HashMap::from([("query".into(), "absent".into())]);
        let response = dispatch("/tasks", empty.clone(), None, true);
        let raw = http_response(&response);
        let empty_tag = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        let mut distinct = empty;
        distinct.insert("all".into(), "1".into());
        assert_eq!(
            dispatch("/tasks", distinct, Some(empty_tag), true).status,
            200
        );
        let response = dispatch("/tasks", HashMap::new(), None, true);
        let raw = http_response(&response);
        let before_addition = raw
            .lines()
            .find_map(|line| line.strip_prefix("ETag: "))
            .unwrap()
            .to_string();
        crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::create(None, None, None, false),
            |data| {
                mutate_task_operation(
                    data,
                    &LocalOperation::CreateTask(
                        json!({"title":"Newly added"}).as_object().unwrap().clone(),
                    ),
                )
            },
        )
        .unwrap();
        assert_eq!(
            dispatch(
                "/tasks",
                HashMap::new(),
                Some(before_addition.clone()),
                true
            )
            .status,
            200
        );
        let executed = calls.get();
        access.shutdown.store(true, Ordering::Relaxed);
        assert_eq!(
            dispatch("/tasks", HashMap::new(), Some(before_addition), true).status,
            403
        );
        assert_eq!(calls.get(), executed);
    }

    #[test]
    fn polling_reference_routes_are_available_with_read_only_access() {
        let access = LocalApiAccess {
            allow_write: false,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        for (path, field) in [
            ("/sections", "sections"),
            ("/v1/sections", "sections"),
            ("/people", "people"),
            ("/v1/people", "people"),
        ] {
            let response = handle_api_operation(
                "credential",
                &access,
                ApiRequest {
                    method: "GET".into(),
                    path: path.into(),
                    query: HashMap::new(),
                    headers: HashMap::from([("authorization".into(), "Bearer credential".into())]),
                    body: vec![],
                },
                |operation| {
                    assert!(!operation.writes());
                    Ok(json!({field: []}))
                },
            );
            assert_eq!(response.status, 200);
            assert_eq!(response.body[field], json!([]));
        }
    }

    #[test]
    fn polling_reference_selection_preserves_records_and_matches_mcp_inputs() {
        let data = json!({"projects":[{"id":"archived","status":"archived"}],"sections":[
            {"id":"later","projectId":"archived","title":"Later","order":2},
            {"id":"earlier","projectId":"archived","title":"Earlier","order":1,"projectArchivedAt":"marker"},
            {"id":"deleted","projectId":"other","title":"Deleted","order":0,"deletedAt":"marker"}
        ],"people":[
            {"id":"z","name":"Zoe","updatedAt":"2026-11-01"},
            {"id":"a","name":"alex","updatedAt":"2026-11-02","note":"Reference"},
            {"id":"deleted","name":"Deleted","updatedAt":"2026-11-01","deletedAt":"marker"}
        ]});
        let before = data.clone();
        assert_eq!(
            reference_sections(&data, Some("archived"), false),
            vec![data["sections"][1].clone(), data["sections"][0].clone()]
        );
        assert_eq!(reference_sections(&data, None, true).len(), 3);
        assert!(reference_sections(&data, Some("missing"), true).is_empty());
        assert_eq!(
            reference_people(&data, false),
            vec![data["people"][1].clone(), data["people"][0].clone()]
        );
        assert_eq!(reference_people(&data, true).len(), 3);
        assert!(reference_people(&json!({}), false).is_empty());
        assert!(reference_sections(&json!({}), None, false).is_empty());
        for (tool, path, input, query) in [
            (
                "mindwtr_list_sections",
                "/sections",
                json!({"projectId":"archived","includeDeleted":true}),
                HashMap::from([
                    ("projectId".into(), "archived".into()),
                    ("deleted".into(), "1".into()),
                ]),
            ),
            (
                "mindwtr_list_people",
                "/people",
                json!({"includeDeleted":true}),
                HashMap::from([("deleted".into(), "1".into())]),
            ),
        ] {
            let request = ApiRequest {
                method: "GET".into(),
                path: path.into(),
                query,
                headers: HashMap::new(),
                body: vec![],
            };
            let rest = operation_from_api_request(&request).unwrap().unwrap();
            let mcp = crate::mcp_tools::operation(tool, input.as_object().unwrap()).unwrap();
            assert_eq!(rest, mcp);
            assert!(!mcp.writes());
            for input in [
                json!({"includeDeleted":"true"}),
                json!({"unknown":true}),
                json!({"includeDeleted":null}),
            ] {
                assert!(crate::mcp_tools::operation(tool, input.as_object().unwrap()).is_err());
            }
        }
        assert!(crate::mcp_tools::operation(
            "mindwtr_list_sections",
            json!({"projectId":1}).as_object().unwrap()
        )
        .is_err());
        assert_eq!(data, before);
    }

    #[test]
    fn reliability_lists_expose_snapshot_versions_without_changing_tasks() {
        let data = json!({"tasks":[
            {"id":"active","title":"Active","status":"next","rev":2,"updatedAt":"2026-11-08T12:00:00Z"},
            {"id":"deleted","title":"Deleted","status":"next","rev":3,"updatedAt":"2026-11-08T12:00:00Z","deletedAt":"2026-11-08T12:00:00Z"}
        ],"projects":[],"settings":{}});
        let before = data.clone();
        let response =
            task_list_response(filter_tasks(array_items(&data, "tasks"), &HashMap::new()).unwrap());
        assert_eq!(response["tasks"], json!([data["tasks"][0]]));
        assert_eq!(
            response["versions"],
            json!({"active": task_response(data["tasks"][0].clone())["version"]})
        );
        let response = task_list_response(
            filter_tasks(
                array_items(&data, "tasks"),
                &HashMap::from([("deleted".into(), "1".into())]),
            )
            .unwrap(),
        );
        assert_eq!(response["versions"].as_object().unwrap().len(), 2);
        assert_eq!(
            response["versions"]["deleted"],
            task_version(&data["tasks"][1])
        );
        let input = json!({"includeDeleted":true,"limit":1,"offset":1});
        let response = task_list_response(
            crate::local_query::query_tasks(&data, input.as_object().unwrap()).unwrap(),
        );
        assert_eq!(response["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(response["versions"].as_object().unwrap().len(), 1);
        let task = &response["tasks"][0];
        assert_eq!(
            response["versions"][task["id"].as_str().unwrap()],
            task_version(task)
        );
        assert_eq!(data, before);
    }

    #[test]
    fn reliability_conditional_actions_dispatch_atomically_and_survive_reopen() {
        use crate::storage::{
            local_operation_test_commit, local_operation_test_seed, read_sqlite_data,
        };
        for action in ["complete", "archive"] {
            let directory = tempfile::tempdir().unwrap();
            let database = directory.path().join("actions.sqlite");
            let mut conn = rusqlite::Connection::open(&database).unwrap();
            let mut data = empty_local_api_data();
            let task = create_task_from_body(
                json!({"title":"Recurring action","props":{"status":"next","dueDate":"2099-01-01","recurrence":{"rule":"daily"}}}).as_object().unwrap(),
                "device", &data,
            ).unwrap();
            let id = task["id"].as_str().unwrap().to_string();
            data["tasks"] = json!([task]);
            local_operation_test_seed(&mut conn, &data).unwrap();
            let initial = read_sqlite_data(&conn).unwrap();
            let stale_version = task_version(&find_task(&initial, &id).unwrap());
            local_operation_test_commit(
                &conn,
                TaskMutationReadScope::existing(&id, false),
                |data| {
                    mutate_task_operation(
                        data,
                        &LocalOperation::PatchTask {
                            id: id.clone(),
                            body: json!({"description":"Concurrent edit"})
                                .as_object()
                                .unwrap()
                                .clone(),
                        },
                    )
                },
            )
            .unwrap();
            let before = read_sqlite_data(&conn).unwrap();
            let current_version = task_version(&find_task(&before, &id).unwrap());
            let access = LocalApiAccess {
                allow_write: true,
                shutdown: Arc::new(AtomicBool::new(false)),
            };
            let dispatch = |path: &str, condition: Option<String>, authorized: bool| {
                let mut headers = HashMap::new();
                if authorized {
                    headers.insert("authorization".into(), "Bearer credential".into());
                }
                if let Some(condition) = condition {
                    headers.insert("if-match".into(), condition);
                }
                handle_api_operation(
                    "credential",
                    &access,
                    ApiRequest {
                        method: "POST".into(),
                        path: path.into(),
                        query: HashMap::new(),
                        headers,
                        body: vec![],
                    },
                    |operation| {
                        let canonical = local_operation_test_commit(
                            &conn,
                            TaskMutationReadScope::existing(&id, false),
                            |data| mutate_task_operation(data, &operation),
                        )?;
                        Ok(task_response(find_task(&canonical, &id).unwrap()))
                    },
                )
            };
            let protected = format!("/v2/tasks/{id}/{action}");
            assert_eq!(
                dispatch(&protected, Some(format!("\"{current_version}\"")), false).status,
                401
            );
            assert_eq!(dispatch(&protected, None, true).status, 400);
            assert_eq!(dispatch(&protected, Some("bad".into()), true).status, 400);
            assert_eq!(
                dispatch(&protected, Some(format!("W/\"{current_version}\"")), true).status,
                412
            );
            for path in [
                &protected,
                &format!("/tasks/{id}/{action}"),
                &format!("/v1/tasks/{id}/{action}"),
            ] {
                let response = dispatch(path, Some(format!("\"{stale_version}\"")), true);
                assert_eq!(response.status, 412);
                assert_eq!(response.body["code"], "task_version_conflict");
                assert_eq!(read_sqlite_data(&conn).unwrap(), before);
            }
            let request = ApiRequest {
                method: "POST".into(),
                path: protected.clone(),
                query: HashMap::new(),
                headers: HashMap::from([("if-match".into(), format!("\"{current_version}\""))]),
                body: vec![],
            };
            let mcp = crate::mcp_tools::operation(
                if action == "complete" {
                    "mindwtr_complete_task"
                } else {
                    "mindwtr_archive_task"
                },
                json!({"id":id,"expectedVersion":current_version})
                    .as_object()
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(operation_from_api_request(&request).unwrap().unwrap(), mcp);
            let response = dispatch(&protected, Some(format!("\"{current_version}\"")), true);
            assert_eq!(response.status, 200);
            assert!(http_response(&response).contains("ETag: \"sha256-"));
            assert_ne!(response.body["version"], current_version);
            assert_eq!(response.body["task"]["description"], "Concurrent edit");
            assert_eq!(
                dispatch(&protected, Some(format!("\"{current_version}\"")), true).status,
                412
            );
            let persisted = read_sqlite_data(&conn).unwrap();
            assert_eq!(
                persisted["tasks"].as_array().unwrap().len(),
                if action == "complete" { 2 } else { 1 }
            );
            assert_eq!(
                find_task(&persisted, &id).unwrap()["status"],
                if action == "complete" {
                    "done"
                } else {
                    "archived"
                }
            );
            assert_eq!(
                dispatch(&format!("/tasks/{id}/{action}"), None, true).status,
                200
            );
            assert_eq!(dispatch(&protected, Some("*".into()), true).status, 200);
            drop(conn);
            let reopened = rusqlite::Connection::open(&database).unwrap();
            let mut snapshots = [read_sqlite_data(&reopened).unwrap(), persisted];
            for snapshot in &mut snapshots {
                snapshot["tasks"]
                    .as_array_mut()
                    .unwrap()
                    .sort_by(|left, right| left["id"].as_str().cmp(&right["id"].as_str()));
            }
            assert_eq!(snapshots[0], snapshots[1]);
        }
    }

    #[test]
    fn reliability_conditional_completion_preserves_refusals_and_rolls_back_successor_failure() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        let mut task = create_task_from_body(
            json!({"title":"Recurring action","props":{"status":"next","dueDate":"2099-01-01","recurrence":{"rule":"daily"}}}).as_object().unwrap(),
            "device", &data,
        ).unwrap();
        let id = task["id"].as_str().unwrap().to_string();
        task["recurrence"] = json!({"rule":"weekly","byDay":["MO"]});
        data["tasks"] = json!([task]);
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let operation = LocalOperation::TaskAction {
            id: id.clone(),
            action: "complete".into(),
            condition: Some(TaskMatchCondition::Versions(vec![task_version(
                &find_task(&before, &id).unwrap(),
            )])),
        };
        assert_eq!(
            crate::storage::local_operation_test_commit(
                &conn,
                TaskMutationReadScope::existing(&id, false),
                |data| mutate_task_operation(data, &operation)
            )
            .unwrap_err(),
            RECURRENCE_REQUIRES_APP
        );
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        let data = crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(&id, false),
            |data| {
                mutate_task_operation(
                    data,
                    &LocalOperation::PatchTask {
                        id: id.clone(),
                        body: json!({"recurrence":{"rule":"daily"}})
                            .as_object()
                            .unwrap()
                            .clone(),
                    },
                )
            },
        )
        .unwrap();
        conn.execute_batch(&format!("CREATE TRIGGER reject_successor BEFORE INSERT ON tasks WHEN NEW.id != '{id}' BEGIN SELECT RAISE(ABORT, 'fixture successor failure'); END;")).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let operation = LocalOperation::TaskAction {
            id: id.clone(),
            action: "complete".into(),
            condition: Some(TaskMatchCondition::Versions(vec![task_version(
                &find_task(&data, &id).unwrap(),
            )])),
        };
        assert!(crate::storage::local_operation_test_commit(
            &conn,
            TaskMutationReadScope::existing(&id, false),
            |data| mutate_task_operation(data, &operation)
        )
        .is_err());
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
    }

    #[test]
    fn reliability_protected_routes_and_health_are_bounded() {
        let access = LocalApiAccess {
            allow_write: false,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        for path in ["/v2/tasks", "/v2/tasks/task", "/v2/tasks/task/restore"] {
            let request = ApiRequest {
                method: "POST".into(),
                path: path.into(),
                query: HashMap::new(),
                headers: HashMap::new(),
                body: vec![],
            };
            assert!(operation_from_api_request(&request).unwrap().is_none());
        }
        for authorized in [false, true] {
            let response = handle_api_operation(
                "credential",
                &access,
                ApiRequest {
                    method: "GET".into(),
                    path: "/health".into(),
                    query: HashMap::new(),
                    body: vec![],
                    headers: if authorized {
                        HashMap::from([("authorization".into(), "Bearer credential".into())])
                    } else {
                        HashMap::new()
                    },
                },
                |operation| {
                    assert_eq!(operation, LocalOperation::Health);
                    Ok(health_response())
                },
            );
            assert_eq!(response.status, if authorized { 200 } else { 401 });
            if authorized {
                assert_eq!(response.body["apiVersion"], 2);
                assert_eq!(
                    response.body["capabilities"],
                    json!({"taskListVersions":true,"conditionalTaskPatch":true,"idempotentTaskCreate":true,"conditionalTaskActions":true,"conditionalTaskListGet":true,"referenceLists":true,"ordinaryTaskReopen":true,"areaCreate":true,"sectionCreate":true,"sectionRename":true})
                );
            }
        }
    }

    #[test]
    fn reliability_http_dispatch_persists_versions_and_rejects_stale_patch() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let dispatch = |method: &str, path: &str, headers: Vec<(&str, String)>, body: Value| {
            let mut headers = headers
                .into_iter()
                .map(|(name, value)| (name.into(), value))
                .collect::<HashMap<_, _>>();
            headers.insert("authorization".into(), "Bearer credential".into());
            handle_api_operation(
                "credential",
                &access,
                ApiRequest {
                    method: method.into(),
                    path: path.into(),
                    query: HashMap::new(),
                    headers,
                    body: serde_json::to_vec(&body).unwrap(),
                },
                |operation| match operation {
                    LocalOperation::CreateTaskWithReceipt { body, receipt } => {
                        let operation = LocalOperation::CreateTask(body);
                        let (response, _, _) = crate::storage::local_receipt_operation_test_commit(
                            &conn,
                            TaskMutationReadScope::create(None, None, None, false),
                            Some(&receipt),
                            100,
                            |data| {
                                let (id, rows) = mutate_task_operation(data, &operation)?;
                                Ok((task_response(find_task(data, &id).unwrap()), rows))
                            },
                        )?;
                        Ok(response)
                    }
                    operation @ (LocalOperation::PatchTask { .. }
                    | LocalOperation::ConditionalPatchTask { .. }) => {
                        let id = match &operation {
                            LocalOperation::PatchTask { id, .. }
                            | LocalOperation::ConditionalPatchTask { id, .. } => id.clone(),
                            _ => unreachable!(),
                        };
                        let canonical = crate::storage::local_operation_test_commit(
                            &conn,
                            TaskMutationReadScope::existing(&id, false),
                            |data| mutate_task_operation(data, &operation),
                        )?;
                        Ok(task_response(find_task(&canonical, &id).unwrap()))
                    }
                    _ => panic!(),
                },
            )
        };
        let first = dispatch(
            "POST",
            "/v1/tasks",
            vec![("idempotency-key", "receipt".into())],
            json!({"title":"Original"}),
        );
        assert_eq!(first.status, 201);
        let version = first.body["version"].as_str().unwrap();
        assert!(http_response(&first).contains(&format!("ETag: \"{version}\"\r\n")));
        let id = first.body["task"]["id"].as_str().unwrap();
        let path = format!("/v1/tasks/{id}");
        let noop = dispatch(
            "PATCH",
            &path,
            vec![("if-match", format!("\"{version}\""))],
            json!({}),
        );
        assert_eq!(noop.body, first.body);
        let changed = dispatch(
            "PATCH",
            &path,
            vec![("if-match", format!("\"{version}\""))],
            json!({"description":"Changed"}),
        );
        assert_eq!(changed.status, 200);
        assert_ne!(changed.body["version"], first.body["version"]);
        let stale = dispatch(
            "PATCH",
            &path,
            vec![("if-match", format!("\"{version}\""))],
            json!({"description":"Stale"}),
        );
        assert_eq!(stale.status, 412);
        assert_eq!(stale.body["code"], "task_version_conflict");
        let replay = dispatch(
            "POST",
            "/v1/tasks",
            vec![("idempotency-key", "receipt".into())],
            json!({"title":"Original"}),
        );
        assert_eq!(replay.body, first.body);
        assert_eq!(
            crate::storage::read_sqlite_data(&conn).unwrap()["tasks"][0]["description"],
            "Changed"
        );
    }

    fn agent_writes_dispatch(
        conn: &rusqlite::Connection,
        method: &str,
        path: &str,
        header: Option<(&str, String)>,
        body: &Value,
    ) -> ApiResponse {
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let mut headers =
            HashMap::from([("authorization".to_string(), "Bearer credential".to_string())]);
        if let Some((name, value)) = header {
            headers.insert(name.into(), value);
        }
        let request = ApiRequest {
            method: method.into(),
            path: path.into(),
            query: HashMap::new(),
            headers,
            body: serde_json::to_vec(body).unwrap(),
        };
        handle_api_operation("credential", &access, request, |operation| {
            let scope = match &operation {
                LocalOperation::CreateTaskWithReceipt { body, .. } => task_create_read_scope(body),
                LocalOperation::PatchTask { id, body }
                | LocalOperation::ConditionalPatchTask { id, body, .. } => {
                    task_patch_read_scope(id, body)
                }
                LocalOperation::TaskAction { id, action, .. } => task_action_read_scope(id, action),
                LocalOperation::DeleteTask(id) => TaskMutationReadScope::existing(id, false),
                _ => unreachable!(),
            };
            if let LocalOperation::CreateTaskWithReceipt { body, receipt } = operation {
                let operation = LocalOperation::CreateTask(body);
                let (response, _, _) = crate::storage::local_receipt_operation_test_commit(
                    conn,
                    scope,
                    Some(&receipt),
                    100,
                    |data| {
                        let (id, rows) = mutate_task_operation(data, &operation)?;
                        Ok((task_response(find_task(data, &id).unwrap()), rows))
                    },
                )?;
                return Ok(response);
            }
            let mut task_id = String::new();
            let persisted = crate::storage::local_operation_test_commit(conn, scope, |data| {
                let (id, rows) = mutate_task_operation(data, &operation)?;
                task_id.clone_from(&id);
                Ok((id, rows))
            })?;
            Ok(task_response(persisted_task(&persisted, &task_id)?))
        })
    }

    fn replay_agent_task_case(case: &Value) {
        let name = case["name"].as_str().unwrap();
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let mut saved: HashMap<String, Value> = HashMap::new();
        for step in case["steps"].as_array().unwrap() {
            let target = step["on"].as_str().map(|label| saved[label].clone());
            let earlier_id = target
                .as_ref()
                .and_then(|answer| answer["task"]["id"].as_str());
            let target_id = step["id"].as_str().or(earlier_id).unwrap_or_default();
            let condition = target.as_ref().map(|answer| {
                let version = answer["version"].as_str().unwrap();
                ("if-match", format!("\"{version}\""))
            });
            let response = match step["op"].as_str().unwrap() {
                "create" => {
                    let key = step["key"].as_str().unwrap().to_string();
                    let header = Some(("idempotency-key", key));
                    agent_writes_dispatch(&conn, "POST", "/v1/tasks", header, &step["input"])
                }
                "edit" => {
                    let path = format!("/v1/tasks/{target_id}");
                    agent_writes_dispatch(&conn, "PATCH", &path, condition, &step["patch"])
                }
                "complete" => {
                    let path = format!("/v2/tasks/{target_id}/complete");
                    agent_writes_dispatch(&conn, "POST", &path, condition, &json!({}))
                }
                "deviceEdit" => {
                    let path = format!("/tasks/{target_id}");
                    agent_writes_dispatch(&conn, "PATCH", &path, None, &step["patch"])
                }
                "deviceDelete" => {
                    let path = format!("/tasks/{target_id}");
                    agent_writes_dispatch(&conn, "DELETE", &path, None, &json!({}))
                }
                other => panic!("{other}"),
            };
            let answer = step["answer"].as_str().unwrap_or("saved");
            let expected_status = match (answer, step["op"].as_str().unwrap()) {
                ("saved", "create") => 201,
                ("saved", _) => 200,
                ("task_version_conflict", _) => 412,
                ("idempotency_conflict", _) => 409,
                other => panic!("{other:?}"),
            };
            assert_eq!(
                response.status, expected_status,
                "{name}: {}",
                response.body
            );
            if answer != "saved" {
                assert_eq!(response.body["code"], answer, "{name}");
            }
            for (check, field, same) in [
                ("sameTaskAs", "/task/id", true),
                ("otherTaskThan", "/task/id", false),
                ("sameVersionAs", "/version", true),
                ("otherVersionThan", "/version", false),
            ] {
                if let Some(label) = step[check].as_str() {
                    let earlier = saved[label].pointer(field);
                    assert_eq!(response.body.pointer(field) == earlier, same, "{name}");
                }
            }
            if let Some(label) = step["as"].as_str() {
                saved.insert(label.into(), response.body.clone());
            }
            let data = crate::storage::read_sqlite_data(&conn).unwrap();
            if let Some(count) = step["tasks"].as_u64() {
                assert_eq!(
                    data["tasks"].as_array().unwrap().len() as u64,
                    count,
                    "{name}"
                );
            }
            if let Some(stored) = step["stored"].as_object() {
                let label = stored["task"].as_str().unwrap();
                let id = saved[label]["task"]["id"].as_str().unwrap();
                let task = find_task(&data, id).unwrap();
                for (field, value) in stored["fields"].as_object().unwrap() {
                    let same_number = value.is_number() && task[field].as_f64() == value.as_f64();
                    assert!(same_number || &task[field] == value, "{name}: {field}");
                }
                let deleted = stored.get("deleted") == Some(&Value::Bool(true));
                assert_eq!(task["deletedAt"].is_string(), deleted, "{name}");
            }
        }
    }

    #[test]
    fn agent_task_writes_match_the_cases_shared_with_the_cloud_server() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/agent-task-writes.json"
        ))
        .unwrap();
        let failed = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|case| std::panic::catch_unwind(|| replay_agent_task_case(case)).is_err())
            .map(|case| case["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert!(failed.is_empty(), "{failed:#?}");
    }

    #[test]
    fn agent_task_ids_made_by_the_cloud_server_work_on_the_desktop() {
        let id = "3f2a91c4-7b1e-8d05-9a6c-0123456789ab";
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        data["tasks"] = json!([{
            "id": id, "title": "From the agent", "status": "inbox", "tags": [], "contexts": [],
            "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z",
            "rev": 1, "revBy": "cloud"
        }]);
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let path = format!("/tasks/{id}");
        let patch = json!({"title":"On the desktop"});
        let edited = agent_writes_dispatch(&conn, "PATCH", &path, None, &patch);
        assert_eq!(edited.status, 200, "{}", edited.body);
        assert_eq!(edited.body["task"]["id"], id);
        let deleted = agent_writes_dispatch(&conn, "DELETE", &path, None, &json!({}));
        assert_eq!(deleted.status, 200, "{}", deleted.body);
        let stored = crate::storage::read_sqlite_data(&conn).unwrap();
        assert_eq!(stored["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(stored["tasks"][0]["id"], id);
        assert_eq!(stored["tasks"][0]["title"], "On the desktop");
        assert!(stored["tasks"][0]["deletedAt"].is_string());
    }

    #[test]
    fn reliability_concurrent_create_admission_replays_one_committed_task() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("concurrent.db");
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let workers = (0..2)
            .map(|_| {
                let path = path.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let conn = rusqlite::Connection::open(path).unwrap();
                    conn.busy_timeout(Duration::from_secs(5)).unwrap();
                    barrier.wait();
                    reliability_create(
                        &conn,
                        "retry",
                        "credential",
                        &json!({"title":"Original"}),
                        100,
                    )
                    .unwrap()
                })
            })
            .collect::<Vec<_>>();
        let results = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results[0].0, results[1].0);
        assert_ne!(results[0].1, results[1].1);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM tasks", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM local_api_create_receipts",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn reliability_http_headers_conditions_aliases_and_auth_are_bounded() {
        let task = json!({"id":"task", "title":"Task", "rev":1});
        let version = task_version(&task);
        assert_ne!(
            version,
            task_version(&json!({"id":"task", "title":"Different", "rev":1}))
        );
        assert_eq!(
            version,
            task_version(
                &serde_json::from_str::<Value>("{\"rev\":1,\"title\":\"Task\",\"id\":\"task\"}")
                    .unwrap()
            )
        );
        let header = format!("W/\"{version}\", \"other\", \"{version}\"");
        assert_eq!(
            parse_if_match(&header).unwrap(),
            TaskMatchCondition::Versions(vec!["other".into(), version.clone()])
        );
        assert_eq!(parse_if_match(" * ").unwrap(), TaskMatchCondition::Exists);
        for header in [
            "",
            "token",
            "*, \"token\"",
            "\"token\",",
            "w/\"token\"",
            "\"unterminated",
            "\"bad\nvalue\"",
        ] {
            assert!(parse_if_match(header).is_err(), "{header:?}");
        }
        let data = json!({"tasks":[task]});
        assert!(ensure_task_version(
            &data,
            "task",
            &parse_if_match(&format!("W/\"{version}\"")).unwrap()
        )
        .is_err());
        assert!(ensure_task_version(&data, "missing", &TaskMatchCondition::Exists).is_err());
        let response = ApiResponse::ok(task_response(data["tasks"][0].clone()));
        assert!(http_response(&response).contains(&format!("ETag: \"{version}\"\r\n")));
        assert!(
            http_response(&api_error_response("task_version_conflict".into()))
                .starts_with("HTTP/1.1 412 Precondition Failed")
        );
        for token in ["", "space token", "new\nline", "é"] {
            assert!(create_receipt(token, &json!({})).is_err());
        }
        assert!(create_receipt(&"a".repeat(128), &json!({})).is_ok());
        assert!(create_receipt(&"a".repeat(129), &json!({})).is_err());
        let mut request = ApiRequest {
            method: "POST".into(),
            path: "/v1/tasks".into(),
            query: HashMap::new(),
            headers: HashMap::from([
                ("authorization".into(), "Bearer secret".into()),
                ("idempotency-key".into(), "token".into()),
            ]),
            body: serde_json::to_vec(&json!({"title":"Task"})).unwrap(),
        };
        assert!(matches!(
            operation_from_api_request(&request).unwrap(),
            Some(LocalOperation::CreateTaskWithReceipt { .. })
        ));
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let response = handle_api_operation("secret", &access, request, |operation| {
            let LocalOperation::CreateTaskWithReceipt { receipt, .. } = operation else {
                panic!()
            };
            assert_eq!(
                receipt.credential_digest,
                Some(format!("{:x}", Sha256::digest(b"secret")))
            );
            Ok(json!({}))
        });
        assert_eq!(response.status, 201);
        request = ApiRequest {
            method: "PATCH".into(),
            path: "/v1/tasks/task".into(),
            query: HashMap::new(),
            headers: HashMap::from([("if-match".into(), format!("\"{version}\""))]),
            body: b"{}".to_vec(),
        };
        assert!(matches!(
            operation_from_api_request(&request).unwrap(),
            Some(LocalOperation::ConditionalPatchTask { .. })
        ));
        assert_eq!(
            handle_api_operation("secret", &access, request, |_| panic!()).status,
            401
        );
        let readonly = LocalApiAccess {
            allow_write: false,
            ..access
        };
        let request = ApiRequest {
            method: "POST".into(),
            path: "/tasks".into(),
            query: HashMap::new(),
            headers: HashMap::from([
                ("authorization".into(), "Bearer secret".into()),
                ("idempotency-key".into(), "token".into()),
            ]),
            body: b"{}".to_vec(),
        };
        assert_eq!(
            handle_api_operation("secret", &readonly, request, |_| panic!()).status,
            403
        );
    }

    #[test]
    fn advance_reminder_patch_validation_and_clear() {
        for minutes in [json!(0), json!(1), json!(1440), json!(10080), Value::Null] {
            let mut patch = json!({"dueReminderLeadMinutes": minutes}).as_object().unwrap().clone();
            super::sanitize_task_patch_map(&mut patch).unwrap();
            super::normalize_task_reminder_patch(&mut patch, false);
            assert_eq!(patch["dueReminderLeadMinutes"], if minutes.is_null() { json!(0) } else { minutes });
        }
        for minutes in [json!(-1), json!(1.5), json!(10081), json!("15"), json!(true)] {
            let mut patch = json!({"dueReminderLeadMinutes": minutes}).as_object().unwrap().clone();
            assert!(super::sanitize_task_patch_map(&mut patch).is_err());
        }
    }

    #[test]
    fn start_advance_reminder_patch_validation_and_clear() {
        for minutes in [
            json!(0),
            json!(5),
            json!(15),
            json!(30),
            json!(60),
            Value::Null,
        ] {
            let mut patch = json!({"startReminderLeadMinutes": minutes})
                .as_object()
                .unwrap()
                .clone();
            super::sanitize_task_patch_map(&mut patch).unwrap();
            super::normalize_task_reminder_patch(&mut patch, false);
            assert_eq!(
                patch["startReminderLeadMinutes"],
                if minutes.is_null() { json!(0) } else { minutes }
            );
        }
        for minutes in [
            json!(-1),
            json!(1),
            json!(1.5),
            json!(61),
            json!("15"),
            json!(true),
        ] {
            let mut patch = json!({"startReminderLeadMinutes": minutes})
                .as_object()
                .unwrap()
                .clone();
            assert!(super::sanitize_task_patch_map(&mut patch).is_err());
        }
    }

    use super::*;

    #[test]
    fn reminder_policy_create_and_patch_preserve_legacy_intent_and_inherit_default() {
        let data = json!({"tasks": [], "projects": [], "sections": [], "areas": [],
            "settings": {"taskReminderDefault": "skip"}});
        for (props, expected, skip) in [
            (json!({}), "inherit", true),
            (json!({"suppressMindwtrReminders": false}), "send", false),
            (json!({"suppressMindwtrReminders": true}), "skip", true),
            (
                json!({"reminderPolicy": "start", "suppressMindwtrReminders": false}),
                "start",
                true,
            ),
            (
                json!({"reminderPolicy": "due", "suppressMindwtrReminders": false}),
                "due",
                true,
            ),
            (
                json!({"reminderPolicy": "send", "suppressMindwtrReminders": true}),
                "send",
                false,
            ),
        ] {
            let body = json!({"title": "Reminder policy", "props": props});
            let mut task =
                create_task_from_body(body.as_object().unwrap(), "device-a", &data).unwrap();
            assert_eq!(task["reminderPolicy"], expected);
            assert_eq!(task["suppressMindwtrReminders"], skip);
            let patch = json!({"title": "Unrelated edit"});
            apply_task_patch(&mut task, patch.as_object().unwrap(), "device-a").unwrap();
            assert_eq!(task["reminderPolicy"], expected);
            assert_eq!(task["suppressMindwtrReminders"], skip);
        }
        let mut data = json!({"tasks": [{"id":"policy", "title":"Policy", "status":"next", "reminderPolicy":"send"}],
            "settings":{"taskReminderDefault":"skip"}});
        patch_task_in_data(
            &mut data,
            "policy",
            json!({"reminderPolicy":"inherit"}).as_object().unwrap(),
        )
        .unwrap();
        assert_eq!(data["tasks"][0]["reminderPolicy"], "inherit");
        assert_eq!(data["tasks"][0]["suppressMindwtrReminders"], true);
        patch_task_in_data(
            &mut data,
            "policy",
            json!({"suppressMindwtrReminders":false})
                .as_object()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(data["tasks"][0]["reminderPolicy"], "send");
        assert_eq!(data["tasks"][0]["suppressMindwtrReminders"], false);
        for policy in ["start", "due"] {
            patch_task_in_data(
                &mut data,
                "policy",
                json!({"reminderPolicy":policy,"suppressMindwtrReminders":false})
                    .as_object()
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(data["tasks"][0]["reminderPolicy"], policy);
            assert_eq!(data["tasks"][0]["suppressMindwtrReminders"], true);
        }
        let mut legacy = json!({"id":"legacy", "title":"Legacy", "status":"next", "suppressMindwtrReminders":false}).as_object().unwrap().clone();
        apply_task_patch(
            &mut legacy,
            json!({"title":"Retitled"}).as_object().unwrap(),
            "device-a",
        )
        .unwrap();
        assert!(!legacy.contains_key("reminderPolicy"));
        for policy in [json!(true), json!("sometimes"), json!(1)] {
            assert!(sanitize_task_patch_map(
                &mut json!({"reminderPolicy":policy})
                    .as_object()
                    .unwrap()
                    .clone()
            )
            .is_err());
        }
    }

    #[test]
    fn local_api_patch_focus_accepts_past_no_offset_review_for_rest_and_mcp() {
        use crate::storage::{local_operation_test_commit, local_operation_test_seed};
        let data = json!({
            "tasks": [{
                "id": "waiting", "title": "Waiting", "status": "waiting",
                "reviewAt": "2026-10-01T09:00", "isFocusedToday": false, "rev": 1,
                "tags": [], "contexts": [],
                "createdAt": "2026-10-01T08:00:00Z", "updatedAt": "2026-10-01T08:00:00Z"
            }],
            "projects": [], "sections": [], "areas": [], "people": [],
            "settings": {"deviceId": "device-a", "gtd": {"focusTaskLimit": 3}}
        });
        let request = ApiRequest {
            method: "PATCH".into(),
            path: "/tasks/waiting".into(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: serde_json::to_vec(&json!({"isFocusedToday": true})).unwrap(),
        };
        let rest = operation_from_api_request(&request).unwrap().unwrap();
        let input = json!({"id": "waiting", "isFocusedToday": true});
        let mcp =
            crate::mcp_tools::operation("mindwtr_update_task", input.as_object().unwrap()).unwrap();
        assert_eq!(rest, mcp);
        for operation in [rest, mcp] {
            let mut conn = rusqlite::Connection::open_in_memory().unwrap();
            local_operation_test_seed(&mut conn, &data).unwrap();
            let persisted = local_operation_test_commit(
                &conn,
                TaskMutationReadScope::patch("waiting", None, None, None, true),
                |data| mutate_task_operation(data, &operation),
            )
            .expect("past no-offset review must allow a Focus star below the cap");
            let task = find_task(&persisted, "waiting").unwrap();
            assert_eq!(task["status"], "waiting");
            assert_eq!(task["isFocusedToday"], true);
            assert_eq!(task["reviewAt"], "2026-10-01T09:00");
        }
    }

    #[test]
    fn local_api_b2a_review_focus_uses_local_midnight_and_exact_wall_time() {
        let now = "2026-10-11T23:30:00Z";
        let offset = time::UtcOffset::from_hms(9, 0, 0).unwrap();
        let local_wall = |instant: OffsetDateTime| {
            let local = instant.to_offset(offset);
            Some(PrimitiveDateTime::new(local.date(), local.time()))
        };
        for (review, due) in [
            ("2026-10-12", true),
            ("2026-10-12T08:30", true),
            ("2026-10-12T08:30:00", true),
            ("2026-10-12T08:30+09:00", true),
            ("2026-10-11T23:30:00Z", true),
            ("2026-10-12T08:31", false),
            ("2026-10-13", false),
        ] {
            let mut task = json!({
                "status": "waiting", "reviewAt": review, "isFocusedToday": true
            })
            .as_object()
            .unwrap()
            .clone();
            normalize_created_task_focus(&mut task, &empty_local_api_data(), now, &local_wall);
            assert_eq!(
                task["isFocusedToday"], due,
                "Tokyo review eligibility mismatch: {review}"
            );
            assert_eq!(task["status"], "waiting");
        }
    }

    #[test]
    fn local_api_seqkey_create_start_today_does_not_displace_first_task() {
        let now = "2026-10-11T23:30:00Z";
        let offset = time::UtcOffset::from_hms(9, 0, 0).unwrap();
        let local_wall = |instant: OffsetDateTime| {
            let local = instant.to_offset(offset);
            Some(PrimitiveDateTime::new(local.date(), local.time()))
        };
        let data = json!({
            "tasks": [{
                "id": "first", "status": "next", "projectId": "project", "orderNum": 1
            }],
            "projects": [{"id": "project", "status": "active", "isSequential": true}]
        });
        let mut task = json!({
            "id": "second", "status": "next", "projectId": "project", "orderNum": 2,
            "startTime": "2026-10-12T07:00", "isFocusedToday": true, "focusOrder": 1
        })
        .as_object()
        .unwrap()
        .clone();

        normalize_created_task_focus(&mut task, &data, now, &local_wall);

        assert_eq!(
            task["isFocusedToday"], false,
            "SEQKEY: a start on Tokyo's today must not displace the first sequential task"
        );
        assert_eq!(task["status"], "next");
        assert_eq!(task["startTime"], "2026-10-12T07:00");
        assert!(!task.contains_key("focusOrder"));
    }

    #[test]
    fn local_api_per_section_flow_holds_only_sequential_sections() {
        let now = "2026-10-21T10:00:00Z";
        let local_wall =
            |instant: OffsetDateTime| Some(PrimitiveDateTime::new(instant.date(), instant.time()));
        let data = json!({
            "tasks": [
                {"id": "find-site", "status": "next", "projectId": "trip", "sectionId": "book", "orderNum": 1},
                {"id": "find-tent", "status": "next", "projectId": "trip", "sectionId": "prep", "orderNum": 1}
            ],
            "projects": [{"id": "trip", "status": "active", "isSequential": false, "perSectionFlow": true}],
            "sections": [
                {"id": "book", "projectId": "trip", "title": "Book campsite", "isSequential": true},
                {"id": "prep", "projectId": "trip", "title": "Prep", "isSequential": false}
            ]
        });
        let created = |section: &str| {
            let mut task = json!({
                "id": "new", "status": "next", "projectId": "trip", "sectionId": section,
                "orderNum": 2, "isFocusedToday": true, "focusOrder": 1
            })
            .as_object()
            .unwrap()
            .clone();
            normalize_created_task_focus(&mut task, &data, now, &local_wall);
            task["isFocusedToday"].clone()
        };

        assert_eq!(
            created("book"),
            false,
            "a later step of a Sequential section waits its turn"
        );
        assert_eq!(
            created("prep"),
            true,
            "a Parallel section never holds a task back"
        );
    }

    #[test]
    fn local_api_sequential_focus_keeps_manual_head_eligible_and_respects_waiting_chain() {
        let now = "2026-10-21T10:00:00Z";
        let local_wall =
            |instant: OffsetDateTime| Some(PrimitiveDateTime::new(instant.date(), instant.time()));
        let data = json!({
            "tasks": [
                {"id": "step-1", "status": "next", "projectId": "p-seq", "orderNum": 1},
                {"id": "step-2", "status": "next", "projectId": "p-seq", "orderNum": 2, "dueDate": "2026-10-21"},
                {"id": "wait-1", "status": "waiting", "projectId": "p-wait", "orderNum": 1}
            ],
            "projects": [
                {"id": "p-seq", "status": "active", "isSequential": true},
                {"id": "p-wait", "status": "active", "isSequential": true}
            ],
            "sections": []
        });
        let mut head = json!({
            "id": "step-1", "status": "next", "projectId": "p-seq",
            "orderNum": 1, "isFocusedToday": true, "focusOrder": 1
        })
        .as_object()
        .unwrap()
        .clone();
        normalize_created_task_focus(&mut head, &data, now, &local_wall);
        assert_eq!(head["isFocusedToday"], true);

        let mut after_wait = json!({
            "id": "step-after-wait", "status": "next", "projectId": "p-wait",
            "orderNum": 2, "isFocusedToday": true, "focusOrder": 1
        })
        .as_object()
        .unwrap()
        .clone();
        normalize_created_task_focus(&mut after_wait, &data, now, &local_wall);
        assert_eq!(after_wait["isFocusedToday"], false);
    }

    #[test]
    fn local_api_seqkey_waiting_due_does_not_outrank_review() {
        let now = OffsetDateTime::parse("2026-10-11T23:30:00Z", &Rfc3339).unwrap();
        let offset = time::UtcOffset::from_hms(9, 0, 0).unwrap();
        let local_wall = |instant: OffsetDateTime| {
            let local = instant.to_offset(offset);
            Some(PrimitiveDateTime::new(local.date(), local.time()))
        };
        let mut task = json!({
            "status": "waiting", "dueDate": "2026-10-11", "reviewAt": "2026-10-12T08:00"
        })
        .as_object()
        .unwrap()
        .clone();
        let review = local_api_focus_schedule_time(task.get("reviewAt"), &local_wall).unwrap();

        assert_eq!(
            local_api_focus_schedule_key(&task, now, &local_wall),
            (1, review),
            "SEQKEY: waiting tasks must rank by their due review, never their due date"
        );
        task.remove("reviewAt");
        assert_eq!(
            local_api_focus_schedule_key(&task, now, &local_wall),
            (2, PrimitiveDateTime::MAX)
        );
        task.insert("isFocusedToday".into(), Value::Bool(true));
        assert_eq!(
            local_api_focus_schedule_key(&task, now, &local_wall),
            (0, PrimitiveDateTime::MIN)
        );
    }

    #[test]
    fn local_api_b2a_sequential_focus_orders_local_schedule_values() {
        let now = "2026-10-11T23:30:00Z";
        let offset = time::UtcOffset::from_hms(9, 0, 0).unwrap();
        let local_wall = |instant: OffsetDateTime| {
            let local = instant.to_offset(offset);
            Some(PrimitiveDateTime::new(local.date(), local.time()))
        };
        for (field, schedule, focused) in [
            ("startTime", "2026-10-12T07:00", false),
            ("startTime", "2026-10-11T23:00:00Z", false),
            ("dueDate", "2026-10-12", true),
            ("dueDate", "2026-10-12T09:00", true),
            ("dueDate", "2026-10-11T23:00:00Z", true),
            ("dueDate", "2026-10-13", false),
            ("reviewAt", "2026-10-12T08:00", true),
            ("reviewAt", "2026-10-12T08:31", false),
        ] {
            let mut data = json!({
                "tasks": [{
                    "id": "unscheduled", "status": "next", "projectId": "project", "orderNum": 1
                }],
                "projects": [{"id": "project", "status": "active", "isSequential": true}]
            });
            let task = json!({
                "id": "scheduled", "status": "next", "projectId": "project", "orderNum": 2,
                "isFocusedToday": true, field: schedule
            })
            .as_object()
            .unwrap()
            .clone();
            let mut normalized = task.clone();
            normalize_created_task_focus(&mut normalized, &data, now, &local_wall);
            assert_eq!(
                normalized["isFocusedToday"], focused,
                "sequential Focus must match core's local schedule rank: {field}={schedule}"
            );

            data["tasks"][0][field] = json!(schedule);
            let mut normalized = task;
            normalize_created_task_focus(&mut normalized, &data, now, &local_wall);
            assert_eq!(
                normalized["isFocusedToday"], false,
                "equal schedule keys must keep manual sequence order: {field}={schedule}"
            );
        }
    }

    #[test]
    fn local_api_patch_focus_matches_core_admission_cases() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/focus-admission/cases.json"
        ))
        .expect("valid Focus admission fixture");
        let defaults = fixture["taskDefaults"].as_object().unwrap();
        let divergences: Vec<&str> = fixture["knownRustDivergences"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let mut mismatches = Vec::new();
        for case in fixture["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let task = |side: &str| {
                let mut task = defaults.clone();
                task.extend(case[side].as_object().unwrap().clone());
                task
            };
            let (before, after) = (task("before"), task("after"));
            let mut patch: Map<String, Value> = after
                .iter()
                .filter(|(key, value)| before.get(*key) != Some(*value))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            for key in before.keys().filter(|key| !after.contains_key(*key)) {
                patch.insert(key.clone(), Value::Null);
            }
            let limit = case["focusTaskLimit"].as_u64().unwrap();
            let mut data = json!({
                "tasks": [Value::Object(before)],
                "projects": [], "sections": [], "areas": [], "people": [],
                "settings": {"deviceId": "device-a", "gtd": {"focusTaskLimit": limit}},
                TASK_MUTATION_FOCUSED_COUNT_KEY: case["focusedCount"].clone(),
            });
            let offset = time::UtcOffset::from_whole_seconds(
                case["utcOffsetMinutes"].as_i64().unwrap() as i32 * 60,
            )
            .unwrap();
            let local_wall = |instant: OffsetDateTime| {
                let local = instant.to_offset(offset);
                Some(PrimitiveDateTime::new(local.date(), local.time()))
            };
            let now = OffsetDateTime::parse(case["now"].as_str().unwrap(), &Rfc3339).unwrap();
            let result = patch_task_in_data_at(&mut data, "task", &patch, now, &local_wall);
            let matches = match case["outcome"].as_str().unwrap() {
                "refused-limit" => result == Err(format!("Focus limit of {limit} reached")),
                "focused" | "queued" => result
                    .as_ref()
                    .is_ok_and(|task| task["isFocusedToday"] == true),
                "unchanged" => result.is_ok(),
                other => panic!("{name}: unknown outcome {other}"),
            };

            if matches == divergences.contains(&name) {
                mismatches.push(format!("{name}: {result:?}"));
            }
        }
        assert!(mismatches.is_empty(), "{mismatches:#?}");
    }

    #[test]
    fn local_api_patch_focus_limit_refuses_atomically_for_rest_and_mcp() {
        use crate::storage::{
            local_operation_test_commit, local_operation_test_seed, read_sqlite_data,
        };
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let data = json!({
            "tasks": (0..4).map(|index| json!({
                "id": format!("task-{index}"), "title": "Original", "status": "next",
                "isFocusedToday": index < 3, "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-10-11T12:00:00Z", "updatedAt": "2026-10-11T12:00:00Z"
            })).collect::<Vec<_>>(),
            "projects": [], "sections": [], "areas": [], "people": [],
            "settings": {"deviceId": "device-a", "gtd": {"focusTaskLimit": 3}}
        });
        local_operation_test_seed(&mut conn, &data).unwrap();
        let before = read_sqlite_data(&conn).unwrap();
        let request = ApiRequest {
            method: "PATCH".into(),
            path: "/tasks/task-3".into(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: serde_json::to_vec(&json!({"isFocusedToday": true, "title": "Changed"})).unwrap(),
        };
        let rest = operation_from_api_request(&request).unwrap().unwrap();
        let input = json!({"id": "task-3", "isFocusedToday": true, "title": "Changed"});
        let mcp =
            crate::mcp_tools::operation("mindwtr_update_task", input.as_object().unwrap()).unwrap();
        assert_eq!(rest, mcp);
        for operation in [rest, mcp] {
            let result = local_operation_test_commit(
                &conn,
                TaskMutationReadScope::patch("task-3", None, None, None, true),
                |data| mutate_task_operation(data, &operation),
            );
            assert!(
                result.is_err(),
                "PATCH must refuse a fourth Focus star at limit 3"
            );
            let response = api_error_response(result.unwrap_err());
            assert_eq!(response.status, 409);
            assert_eq!(response.body["error"], "Focus limit of 3 reached");
            assert_eq!(read_sqlite_data(&conn).unwrap(), before);
        }
    }

    #[test]
    fn local_api_patch_focus_queued_start_refuses_atomically_with_scoped_count() {
        use crate::storage::{
            local_operation_test_commit, local_operation_test_seed, read_sqlite_data,
        };
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        data["settings"] = json!({"deviceId": "device-a", "gtd": {"focusTaskLimit": 3}});
        data["tasks"] = json!([
            {"id": "focus-1", "title": "Focus", "status": "next", "isFocusedToday": true},
            {"id": "focus-2", "title": "Focus", "status": "next", "isFocusedToday": true},
            {"id": "focus-3", "title": "Focus", "status": "next", "isFocusedToday": true},
            {"id": "queued", "title": "Queued", "status": "next", "isFocusedToday": true,
             "startTime": "9999-12-31", "rev": 1}
        ]);
        local_operation_test_seed(&mut conn, &data).unwrap();
        let before = read_sqlite_data(&conn).unwrap();
        let now = OffsetDateTime::now_utc();
        let today = crate::local_query::local_wall(now)
            .map(|wall| wall.date())
            .unwrap_or_else(|| now.date())
            .to_string();
        for patch in [json!({"startTime": null}), json!({"startTime": today})] {
            let request = ApiRequest {
                method: "PATCH".into(),
                path: "/tasks/queued".into(),
                query: HashMap::new(),
                headers: HashMap::new(),
                body: serde_json::to_vec(&patch).unwrap(),
            };
            let rest = operation_from_api_request(&request).unwrap().unwrap();
            let mut input = patch.as_object().unwrap().clone();
            input.insert("id".into(), json!("queued"));
            let mcp = crate::mcp_tools::operation("mindwtr_update_task", &input).unwrap();
            assert_eq!(rest, mcp);
            for operation in [rest, mcp] {
                let result = local_operation_test_commit(
                    &conn,
                    task_patch_read_scope("queued", patch.as_object().unwrap()),
                    |data| {
                        assert_eq!(
                            data[TASK_MUTATION_FOCUSED_COUNT_KEY], 3,
                            "queued PATCH must load the global Focus count"
                        );
                        mutate_task_operation(data, &operation)
                    },
                );
                assert_eq!(result, Err("Focus limit of 3 reached".into()));
                assert_eq!(read_sqlite_data(&conn).unwrap(), before);
            }
        }
    }

    #[test]
    fn local_api_patch_focus_limit_keeps_existing_stars_and_queues_local_tomorrow() {
        use crate::storage::{local_operation_test_commit, local_operation_test_seed};
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let data = json!({
            "tasks": (0..4).map(|index| json!({
                "id": format!("task-{index}"), "title": "Original", "status": "next",
                "isFocusedToday": index < 3, "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-10-11T12:00:00Z", "updatedAt": "2026-10-11T12:00:00Z"
            })).collect::<Vec<_>>(),
            "projects": [], "sections": [], "areas": [], "people": [],
            "settings": {"deviceId": "device-a", "gtd": {"focusTaskLimit": 3}}
        });
        local_operation_test_seed(&mut conn, &data).unwrap();
        let now = OffsetDateTime::now_utc();
        let tomorrow = crate::local_query::local_wall(now)
            .map(|wall| wall.date())
            .unwrap_or_else(|| now.date())
            .next_day()
            .unwrap()
            .to_string();
        for (id, patch) in [
            (
                "task-0",
                json!({"isFocusedToday": true, "title": "Kept star"}),
            ),
            (
                "task-3",
                json!({"isFocusedToday": true, "startTime": tomorrow}),
            ),
        ] {
            let operation = LocalOperation::PatchTask {
                id: id.into(),
                body: patch.as_object().unwrap().clone(),
            };
            let persisted = local_operation_test_commit(
                &conn,
                TaskMutationReadScope::patch(id, None, None, None, true),
                |data| mutate_task_operation(data, &operation),
            )
            .unwrap();
            let task = find_task(&persisted, id).unwrap();
            assert_eq!(task["isFocusedToday"], true);
            assert_eq!(task["status"], "next");
            assert_eq!(
                local_api_focused_task_count(&persisted, now, &crate::local_query::local_wall),
                3
            );
        }
    }

    #[test]
    fn local_api_patch_focus_matches_core_normalization_below_cap() {
        for (status, review, focused) in [
            ("inbox", None, true),
            ("next", None, true),
            ("waiting", Some("2000-01-01"), true),
            ("someday", Some("2000-01-01"), true),
            ("waiting", None, true),
            ("someday", Some("9999-12-31"), true),
            ("reference", Some("2000-01-01"), false),
            ("done", None, false),
            ("archived", None, false),
        ] {
            let mut data = empty_local_api_data();
            data["tasks"] =
                json!([{"id": "task", "title": "Original", "status": status, "reviewAt": review}]);
            let patch = json!({"isFocusedToday": true, "title": "Changed"});
            let task = patch_task_in_data(&mut data, "task", patch.as_object().unwrap())
                .expect("ineligible star below the cap must follow core normalization");
            assert_eq!(task["isFocusedToday"], focused, "{status} {review:?}");
            assert_eq!(
                task["status"],
                if status == "inbox" { "next" } else { status }
            );
            assert_eq!(task["title"], "Changed");
        }
    }

    #[test]
    fn local_api_b2a_patch_normalizes_deferred_stars_like_core() {
        for status in ["waiting", "someday"] {
            for (patch, focused) in [
                (json!({"isFocusedToday": true}), true),
                (
                    json!({"isFocusedToday": true, "startTime": "9999-12-31"}),
                    false,
                ),
            ] {
                let mut data = empty_local_api_data();
                data["tasks"] = json!([{
                    "id": "task", "title": "Deferred", "status": status,
                    "startTime": "9999-12-31", "focusOrder": 1
                }]);
                let task = patch_task_in_data(&mut data, "task", patch.as_object().unwrap())
                    .expect("deferred star patch must follow core normalization");
                assert_eq!(task["isFocusedToday"], focused, "{status} {patch}");
                assert_eq!(task["status"], status);
                assert_eq!(task.get("focusOrder"), Some(&json!(1)));
            }
        }
    }

    #[test]
    fn mcp_shared_http_parser_preserves_http_10_and_rejects_malformed_versions() {
        for version in ["HTTP/1.0", "HTTP/1.1"] {
            let raw = format!("GET /tasks {version}\r\nHost: 127.0.0.1:3456\r\n\r\n");
            let request = read_request(&mut std::io::Cursor::new(raw), far_future_deadline())
                .unwrap()
                .unwrap();
            assert!(matches!(
                operation_from_api_request(&request).unwrap(),
                Some(LocalOperation::ListTasks(_))
            ));
        }
        for version in ["HTTP/1", "HTTP/1.2", "HTTP/2", "http/1.1", "HTTP/1.1 extra"] {
            let raw = format!("GET /tasks {version}\r\n\r\n");
            assert!(
                read_request(&mut std::io::Cursor::new(raw), far_future_deadline()).is_err(),
                "{version}"
            );
        }
    }

    #[test]
    fn mcp_shared_bearer_auth_accepts_case_insensitive_scheme_and_exact_credential() {
        let mut request = ApiRequest {
            method: "GET".into(),
            path: "/tasks".into(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: Vec::new(),
        };
        for authorization in [
            "Bearer CaseSensitiveToken",
            "bearer CaseSensitiveToken",
            "bEaReR\tCaseSensitiveToken",
        ] {
            request
                .headers
                .insert("authorization".into(), authorization.into());
            assert!(is_request_authorized(&request, "CaseSensitiveToken"));
        }
        for authorization in [
            "bearer casesensitivetoken",
            "Bearer",
            "Basic CaseSensitiveToken",
            "Bearer CaseSensitiveToken extra",
        ] {
            request
                .headers
                .insert("authorization".into(), authorization.into());
            assert!(!is_request_authorized(&request, "CaseSensitiveToken"));
        }
    }

    #[test]
    fn mcp_shared_rest_mutations_persist_through_existing_sqlite_transactions() {
        use crate::storage::{
            local_operation_test_commit, local_operation_test_seed, read_sqlite_data,
        };
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("shared-native-operations.sqlite");
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        local_operation_test_seed(&mut conn, &empty_local_api_data()).unwrap();
        let input = json!({"title":"Shared task","status":"next","tags":["#fixture"]});
        let request = ApiRequest {
            method: "POST".into(),
            path: "/tasks".into(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: serde_json::to_vec(
                &json!({"title":"Shared task","props":{"status":"next","tags":["#fixture"]}}),
            )
            .unwrap(),
        };
        let rest = operation_from_api_request(&request).unwrap().unwrap();
        let mcp =
            crate::mcp_tools::operation("mindwtr_add_task", input.as_object().unwrap()).unwrap();
        assert_eq!(rest, mcp, "both adapters select the same native operation");
        let persisted = local_operation_test_commit(
            &conn,
            TaskMutationReadScope::create(None, None, None, false),
            |data| mutate_task_operation(data, &mcp),
        )
        .unwrap();
        let id = persisted["tasks"][0]["id"].as_str().unwrap().to_string();
        drop(conn);
        let conn = rusqlite::Connection::open(&path).unwrap();
        let reopened = read_sqlite_data(&conn).unwrap();
        assert_eq!(find_task(&reopened, &id).unwrap()["title"], "Shared task");
        assert_eq!(find_task(&reopened, &id).unwrap()["rev"], 1);

        let intervening = LocalOperation::PatchTask {
            id: id.clone(),
            body: json!({"description":"Intervening edit"})
                .as_object()
                .unwrap()
                .clone(),
        };
        local_operation_test_commit(
            &conn,
            TaskMutationReadScope::patch(&id, None, None, None, false),
            |data| mutate_task_operation(data, &intervening),
        )
        .unwrap();
        let patch = json!({"id":id,"status":"waiting","tags":null});
        let mcp =
            crate::mcp_tools::operation("mindwtr_update_task", patch.as_object().unwrap()).unwrap();
        let request = ApiRequest {
            method: "PATCH".into(),
            path: format!("/tasks/{id}"),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: serde_json::to_vec(&json!({"status":"waiting","tags":[]})).unwrap(),
        };
        let rest = operation_from_api_request(&request).unwrap().unwrap();
        assert_eq!(rest, mcp);
        local_operation_test_commit(
            &conn,
            TaskMutationReadScope::patch(&id, None, None, None, false),
            |data| mutate_task_operation(data, &rest),
        )
        .unwrap();
        drop(conn);
        let conn = rusqlite::Connection::open(&path).unwrap();
        let task = find_task(&read_sqlite_data(&conn).unwrap(), &id).unwrap();
        assert_eq!(task["rev"], 3);
        assert_eq!(task["description"], "Intervening edit");
        assert_eq!(task["status"], "waiting");
        assert_eq!(task["tags"], json!([]));
        let complete = crate::mcp_tools::operation(
            "mindwtr_complete_task",
            json!({"id":id}).as_object().unwrap(),
        )
        .unwrap();
        local_operation_test_commit(&conn, TaskMutationReadScope::existing(&id, false), |data| {
            mutate_task_operation(data, &complete)
        })
        .unwrap();
        drop(conn);
        let conn = rusqlite::Connection::open(&path).unwrap();
        let task = find_task(&read_sqlite_data(&conn).unwrap(), &id).unwrap();
        assert_eq!(task["status"], "done");
        assert_eq!(task["rev"], 4);
        let invalid = LocalOperation::PatchTask {
            id: id.clone(),
            body: json!({"status":"next"}).as_object().unwrap().clone(),
        };
        assert!(local_operation_test_commit(
            &conn,
            TaskMutationReadScope::patch(&id, None, None, None, false),
            |data| mutate_task_operation(data, &invalid)
        )
        .is_err());
        assert_eq!(
            find_task(&read_sqlite_data(&conn).unwrap(), &id).unwrap(),
            task,
            "failed operation rolls back atomically"
        );
    }

    #[test]
    fn mcp_archive_permission_preserves_history_and_never_spawns_recurring_tasks() {
        use crate::mcp_server::{handle_mcp_request, McpPermissions};
        use crate::storage::{
            local_operation_test_commit, local_operation_test_seed, read_sqlite_data,
        };
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mcp-archive.sqlite");
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        let mut seed = empty_local_api_data();
        let completed_at = "2026-10-01T12:00:00Z";
        seed["tasks"] = json!([
            {"id":"history", "title":"History", "status":"done", "completedAt":completed_at,
                "recurrence":{"rule":"daily","count":5,"completedOccurrences":2},
                "createdAt":completed_at,"updatedAt":completed_at,"rev":1,"tags":[],"contexts":[]},
            {"id":"recurring", "title":"Recurring", "status":"next",
                "recurrence":{"rule":"daily","count":5,"completedOccurrences":2},
                "createdAt":completed_at,"updatedAt":completed_at,"rev":1,"tags":[],"contexts":[]}
        ]);
        local_operation_test_seed(&mut conn, &seed).unwrap();
        let before = read_sqlite_data(&conn).unwrap();
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        for allowed in [false, true] {
            for id in ["history", "recurring"] {
                let request = ApiRequest {
                    method: "POST".into(),
                    path: "/mcp".into(),
                    query: HashMap::new(),
                    headers: HashMap::from([
                        ("host".into(), "127.0.0.1:9123".into()),
                        ("authorization".into(), "Bearer fixture".into()),
                        ("content-type".into(), "application/json".into()),
                        (
                            "accept".into(),
                            "application/json, text/event-stream".into(),
                        ),
                    ]),
                    body: serde_json::to_vec(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                        "params":{"name":"mindwtr_archive_task","arguments":{"id":id}}}))
                    .unwrap(),
                };
                let mut executed = false;
                let response = handle_mcp_request(
                    "fixture",
                    &access,
                    McpPermissions {
                        allow_write: !allowed,
                        allow_archive: allowed,
                        allow_delete: false,
                        allow_attach_files: false,
                    },
                    9123,
                    request,
                    |operation| {
                        executed = true;
                        let persisted = local_operation_test_commit(
                            &conn,
                            TaskMutationReadScope::existing(id, false),
                            |data| mutate_task_operation(data, &operation),
                        )?;
                        Ok(json!({"task":find_task(&persisted, id).unwrap()}))
                    },
                );
                assert_eq!(executed, allowed);
                assert_eq!(response.body["result"]["isError"] == true, !allowed);
                if !allowed {
                    assert_eq!(
                        read_sqlite_data(&conn).unwrap(),
                        before,
                        "denial leaves durable rows unchanged"
                    );
                }
            }
        }
        drop(conn);
        let conn = rusqlite::Connection::open(&path).unwrap();
        let reopened = read_sqlite_data(&conn).unwrap();
        assert_eq!(reopened["tasks"].as_array().unwrap().len(), 2);
        for id in ["history", "recurring"] {
            let task = find_task(&reopened, id).unwrap();
            assert_eq!(task["status"], "archived");
            assert_eq!(task["rev"], 2);
            assert_eq!(task["recurrence"]["completedOccurrences"], 2);
            assert!(valid_cancellation_timestamp(task.get("archivedAt")));
        }
        assert_eq!(
            find_task(&reopened, "history").unwrap()["completedAt"],
            completed_at
        );
    }

    #[test]
    fn an_attached_file_is_appended_and_every_stored_attachment_stays() {
        use crate::storage::{local_operation_test_commit, read_sqlite_data};
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        let stored = json!([
            {"id":"link","kind":"link","title":"Site","uri":"https://example.com",
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},
            {"id":"synced","kind":"file","title":"scan.pdf","uri":"/data/attachments/synced.pdf",
                "cloudKey":"attachments/synced.pdf","fileHash":"abc","contentRev":2,"size":4,
                "localStatus":"available","mimeType":"application/pdf",
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},
            {"id":"removed","kind":"file","title":"old.txt","uri":"","deletedAt":"2026-01-02T00:00:00Z",
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}
        ]);
        data["tasks"] = json!([
            {"id":"a","title":"Task","status":"next","tags":[],"contexts":[],"rev":1,
                "attachments":stored,
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},
            {"id":"empty","title":"No files","status":"done","tags":[],"contexts":[],"rev":1,
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},
            {"id":"gone","title":"Deleted","status":"next","tags":[],"contexts":[],"rev":1,
                "deletedAt":"2026-01-02T00:00:00Z",
                "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-02T00:00:00Z"}
        ]);
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let file = json!({"id":"new","kind":"file","title":"note.txt",
            "uri":"/data/attachments/new.txt","size":4,"localStatus":"available",
            "mimeType":"text/plain","createdAt":"2026-12-27T00:00:00Z","updatedAt":"2026-12-27T00:00:00Z"});
        let version_of =
            |id: &str| task_version(&find_task(&read_sqlite_data(&conn).unwrap(), id).unwrap());
        let attach = |id: &str, version: &str| {
            local_operation_test_commit(&conn, task_patch_read_scope(id, &Map::new()), |data| {
                let changed = append_task_attachment(data, id, version, &file)?;
                Ok((id.to_string(), vec![changed]))
            })
        };

        let first_version = version_of("a");
        let saved = find_task(&attach("a", &first_version).unwrap(), "a").unwrap();
        let mut expected = stored.as_array().unwrap().clone();
        expected.push(file.clone());
        assert_eq!(saved["attachments"], Value::Array(expected));
        assert_eq!(saved["rev"], 2);
        assert_eq!(saved["title"], "Task");
        assert_ne!(version_of("a"), first_version);

        assert_eq!(
            attach("a", &first_version).unwrap_err(),
            "task_version_conflict"
        );
        assert_eq!(
            attach("gone", &version_of("gone")).unwrap_err(),
            "Task not found"
        );
        assert_eq!(
            attach("missing", &first_version).unwrap_err(),
            "Task not found"
        );
        assert_eq!(
            find_task(&read_sqlite_data(&conn).unwrap(), "a").unwrap(),
            saved
        );

        let first_file =
            find_task(&attach("empty", &version_of("empty")).unwrap(), "empty").unwrap();
        assert_eq!(first_file["attachments"], json!([file]));
        assert_eq!(first_file["status"], "done");
    }

    #[test]
    fn local_operation_auth_and_read_only_block_mutations_before_storage() {
        let access = LocalApiAccess {
            allow_write: false,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let mut request = ApiRequest {
            method: "GET".to_string(),
            path: "/tasks".to_string(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: Vec::new(),
        };
        assert_eq!(
            authorize_api_request(&request, "private-token", &access)
                .unwrap()
                .status,
            401
        );
        request
            .headers
            .insert("authorization".into(), "Bearer private-token".into());
        assert!(authorize_api_request(&request, "private-token", &access).is_none());
        for method in ["POST", "PATCH", "DELETE", "PUT"] {
            request.method = method.to_string();
            assert_eq!(
                authorize_api_request(&request, "private-token", &access)
                    .unwrap()
                    .status,
                403
            );
        }

        request.method = "GET".into();
        assert_eq!(
            authorize_api_request(&request, "external-token", &access)
                .unwrap()
                .status,
            401
        );
    }

    #[test]
    fn mcp_shared_operation_revokes_a_write_waiting_for_the_shared_lock() {
        let write_lock = Arc::new(Mutex::new(()));
        let access = LocalApiAccess {
            allow_write: true,
            shutdown: Arc::new(AtomicBool::new(false)),
        };
        let guard = lock_recovering(&write_lock);
        let writer_lock = write_lock.clone();
        let writer_access = access.clone();
        let (ready, waiting) = std::sync::mpsc::channel();
        let writer = thread::spawn(move || {
            assert!(writer_access.ensure_write().is_ok());
            ready.send(()).unwrap();
            let result = writer_access.lock_write(&writer_lock).map(|_| ());
            result
        });
        waiting.recv().unwrap();
        access.shutdown.store(true, Ordering::SeqCst);
        drop(guard);
        assert_eq!(
            writer.join().unwrap(),
            Err("Local API server is stopped".into())
        );
        assert_eq!(
            api_error_response(access.ensure_write().unwrap_err()).status,
            403
        );
    }

    #[test]
    fn a_poisoned_write_lock_still_hands_out_a_guard() {
        let write_lock: Arc<Mutex<()>> = Arc::new(Mutex::new(()));
        let poisoner = Arc::clone(&write_lock);
        let panicked = thread::spawn(move || {
            let _guard = poisoner.lock().expect("first lock succeeds");
            panic!("handler panic while holding the write lock");
        })
        .join();
        assert!(panicked.is_err(), "the poisoning thread must have panicked");
        assert!(write_lock.lock().is_err(), "the lock must be poisoned");

        let _guard = lock_recovering(&write_lock);
    }

    fn empty_local_api_data() -> Value {
        json!({
            "tasks": [],
            "projects": [],
            "sections": [],
            "areas": [],
            "people": [],
            "settings": { "deviceId": "device-a" }
        })
    }

    fn repeating_project_task_store() -> rusqlite::Connection {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut data = empty_local_api_data();
        data["projects"] = json!([
            {"id":"repeating","title":"Repeating","status":"active","repeatAfterCount":2,"repeatAfterUnit":"week"},
            {"id":"ordinary","title":"Ordinary","status":"active"}
        ]);
        data["sections"] = json!([{"id":"step","projectId":"repeating","title":"Steps"}]);
        data["tasks"] = json!([
            {"id":"standalone","title":"Standalone","status":"next","recurrence":{"rule":"daily"}},
            {"id":"step-task","title":"Project step","status":"next","projectId":"repeating"},
            {"id":"legacy","title":"Legacy step","status":"next","projectId":"repeating","recurrence":"daily"},
            {"id":"legacy-section","title":"Legacy section step","status":"next","sectionId":"step"},
            {"id":"legacy-raw","title":"Legacy raw recurrence","status":"next","recurrence":" FREQ=WEEKLY;BYDAY=MO "},
            {"id":"legacy-rule","title":"Legacy rule","status":"next","recurrence":" weekly "},
            {"id":"legacy-section-recurring","title":"Legacy recurring section step","status":"next","sectionId":"step","recurrence":"daily"},
            {"id":"complex-repeating","title":"Legacy complex recurring step","status":"next","projectId":"repeating","recurrence":{"rule":"weekly","byDay":["MO","WE"]}},
            {"id":"legacy-rrule","title":"Legacy recurring task","status":"next","recurrence":{"rrule":"FREQ=MONTHLY;BYDAY=MO;BYSETPOS=-1"}}
        ]);
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        conn
    }

    fn write_task_over_local_api(
        conn: &rusqlite::Connection,
        method: &str,
        path: &str,
        payload: Value,
    ) -> ApiResponse {
        commit_local_api_task_request(
            conn,
            ApiRequest {
                method: method.into(),
                path: path.into(),
                query: HashMap::new(),
                headers: HashMap::new(),
                body: serde_json::to_vec(&payload).unwrap(),
            },
        )
    }

    fn commit_local_api_task_request(
        conn: &rusqlite::Connection,
        request: ApiRequest,
    ) -> ApiResponse {
        route_api_operation(request, |operation| {
            let scope = match &operation {
                LocalOperation::CreateTask(body) => task_create_read_scope(body),
                LocalOperation::PatchTask { id, body } => task_patch_read_scope(id, body),
                LocalOperation::TaskAction { id, action, .. } => task_action_read_scope(id, action),
                _ => unreachable!(),
            };
            let mut task_id = String::new();
            let persisted = crate::storage::local_operation_test_commit(conn, scope, |data| {
                let (id, rows) = mutate_task_operation(data, &operation)?;
                task_id.clone_from(&id);
                Ok((id, rows))
            })?;
            Ok(task_response(persisted_task(&persisted, &task_id)?))
        })
        .unwrap_or_else(api_error_response)
    }

    #[test]
    fn local_api_create_rejects_individual_recurrence_in_a_repeating_project() {
        let conn = repeating_project_task_store();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        for props in [
            json!({"projectId":"repeating","recurrence":"daily"}),
            json!({"sectionId":"step","recurrence":{"rule":"weekly","rrule":"FREQ=WEEKLY;BYDAY=MO"}}),
        ] {
            let response = write_task_over_local_api(
                &conn,
                "POST",
                "/tasks",
                json!({"title":"Repeating step","props":props}),
            );
            assert_eq!(response.status, 400, "{}", response.body);
            assert!(response.body["error"]
                .as_str()
                .unwrap()
                .contains("project repeats as a whole"));
            assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        }
        for props in [
            json!({"sectionId":"step"}),
            json!({"projectId":"ordinary","recurrence":"daily"}),
            json!({"projectId":"ordinary","recurrence":{"rule":"weekly","rrule":"FREQ=WEEKLY;BYDAY=MO"}}),
        ] {
            let response = write_task_over_local_api(
                &conn,
                "POST",
                "/tasks",
                json!({"title":"Allowed step","props":props}),
            );
            assert_eq!(response.status, 201, "{}", response.body);
        }
    }

    #[test]
    fn local_api_patch_rejects_individual_recurrence_added_or_moved_into_a_repeating_project() {
        let conn = repeating_project_task_store();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        for (path, patch) in [
            ("/tasks/step-task", json!({"recurrence":{"rule":"daily"}})),
            ("/tasks/standalone", json!({"projectId":"repeating"})),
            ("/tasks/standalone", json!({"sectionId":"step"})),
            ("/tasks/legacy-section", json!({"recurrence":"daily"})),
            ("/tasks/legacy-rrule", json!({"sectionId":"step"})),
            ("/tasks/legacy-raw", json!({"sectionId":"step"})),
            ("/tasks/legacy-rule", json!({"projectId":"repeating"})),
        ] {
            let response = write_task_over_local_api(&conn, "PATCH", path, patch);
            assert_eq!(response.status, 400, "{}", response.body);
            assert!(response.body["error"]
                .as_str()
                .unwrap()
                .contains("project repeats as a whole"));
            assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        }
        let legacy_edit = write_task_over_local_api(
            &conn,
            "PATCH",
            "/tasks/legacy",
            json!({"title":"Renamed legacy step"}),
        );
        assert_eq!(legacy_edit.status, 200, "{}", legacy_edit.body);
        assert!(!legacy_edit.body["task"]["recurrence"].is_null());
        let cleared_move = write_task_over_local_api(
            &conn,
            "PATCH",
            "/tasks/standalone",
            json!({"sectionId":"step","recurrence":null}),
        );
        assert_eq!(cleared_move.status, 200, "{}", cleared_move.body);
        assert_eq!(cleared_move.body["task"]["projectId"], "repeating");
        assert_eq!(cleared_move.body["task"]["sectionId"], "step");
        assert!(cleared_move.body["task"].get("recurrence").is_none());
    }

    #[test]
    fn local_api_complete_keeps_legacy_recurrence_with_its_repeating_project() {
        use crate::storage::read_sqlite_data;
        let conn = repeating_project_task_store();
        let request = |id: &str, version: &str| ApiRequest {
            method: "POST".into(),
            path: format!("/v2/tasks/{id}/complete"),
            query: HashMap::new(),
            headers: HashMap::from([("if-match".into(), format!("\"{version}\""))]),
            body: Vec::new(),
        };
        let mut new_task_counts = Vec::new();
        for id in ["legacy", "legacy-section-recurring", "standalone"] {
            let before = read_sqlite_data(&conn).unwrap();
            let task = find_task(&before, id).unwrap();
            let version = task_version(&task);
            let stale = commit_local_api_task_request(&conn, request(id, "stale-version"));
            assert_eq!(stale.status, 412);
            assert_eq!(read_sqlite_data(&conn).unwrap(), before);

            let result = commit_local_api_task_request(&conn, request(id, &version));
            assert_eq!(result.status, 200, "{}", result.body);
            let persisted = read_sqlite_data(&conn).unwrap();
            let completed = find_task(&persisted, id).unwrap();
            assert_eq!(completed["status"], "done");
            assert_eq!(completed["recurrence"], task["recurrence"]);
            assert_eq!(completed["projectId"], task["projectId"]);
            assert_eq!(completed["sectionId"], task["sectionId"]);
            assert!(completed["completedAt"].is_string());
            assert_ne!(task_version(&completed), version);
            assert_eq!(result.body, task_response(completed.clone()));
            let retry =
                commit_local_api_task_request(&conn, request(id, &task_version(&completed)));
            assert_eq!(retry.status, 200);
            assert_eq!(retry.body, result.body);
            let retried = read_sqlite_data(&conn).unwrap();
            let count = |data: &Value| data["tasks"].as_array().unwrap().len();
            assert_eq!(count(&retried), count(&persisted));
            new_task_counts.push(count(&persisted) - count(&before));
        }
        assert_eq!(new_task_counts, [0, 0, 1]);

        let before = read_sqlite_data(&conn).unwrap();
        let complex = find_task(&before, "complex-repeating").unwrap();
        let result = commit_local_api_task_request(
            &conn,
            request("complex-repeating", &task_version(&complex)),
        );
        assert_eq!(result.status, 409);
        assert_eq!(result.body["code"], RECURRENCE_REQUIRES_APP);
        assert_eq!(read_sqlite_data(&conn).unwrap(), before);
    }

    fn project_lifecycle_fixture() -> Value {
        json!({
            "projects": [{"id":"p", "title":"Keep metadata", "status":"active", "rev":7,
                "areaId":"a", "areaTitle":"Area", "updatedAt":"2026-09-01T00:00:00Z"}],
            "sections": [
                {"id":"s", "projectId":"p", "title":"Live", "rev":3},
                {"id":"old", "projectId":"p", "title":"Previously deleted", "rev":4,
                    "deletedAt":"2026-09-01T00:00:00Z"},
                {"id":"purged-section", "projectId":"p", "title":"Purged", "rev":6,
                    "deletedAt":"2026-09-01T00:00:00Z", "purgedAt":"2026-09-01T00:00:00Z"}
            ],
            "tasks": [
                {"id":"direct", "projectId":"p", "status":"next", "rev":2},
                {"id":"indirect", "sectionId":"s", "status":"waiting", "rev":5},
                {"id":"old-section", "sectionId":"old", "status":"someday", "rev":1},
                {"id":"deleted", "projectId":"p", "status":"next", "rev":8,
                    "deletedAt":"2026-09-01T00:00:00Z"},
                {"id":"unrelated", "status":"next", "rev":6},
                {"id":"purged", "projectId":"p", "status":"next", "rev":9,
                    "deletedAt":"2026-09-01T00:00:00Z", "purgedAt":"2026-09-01T00:00:00Z"}
            ],
            "areas":[{"id":"a", "name":"Area"}], "settings":{"deviceId":"local-api-test"}
        })
    }

    #[test]
    fn project_delete_detaches_live_tasks_and_restore_does_not_reattach_them() {
        let mut data = project_lifecycle_fixture();
        let before = data.clone();
        let changed = apply_project_delete_or_restore(&mut data, "p", false).unwrap();
        assert_eq!(changed.projects.len(), 1);
        assert_eq!(changed.sections.len(), 1);
        assert_eq!(changed.tasks.len(), 3);
        assert_eq!(data["projects"][0]["rev"], json!(8));
        assert_eq!(
            data["projects"][0]["revBy"],
            json!("local-api:local-api-test")
        );
        assert_eq!(
            data["sections"][0]["deletedAt"],
            data["projects"][0]["deletedAt"]
        );
        assert_eq!(data["sections"][0]["rev"], json!(4));
        for index in 0..3 {
            assert!(data["tasks"][index].get("projectId").is_none());
            assert!(data["tasks"][index].get("sectionId").is_none());
            assert!(data["tasks"][index].get("deletedAt").is_none());
            assert_eq!(
                data["tasks"][index]["status"],
                before["tasks"][index]["status"]
            );
            assert_eq!(
                data["tasks"][index]["rev"].as_i64(),
                before["tasks"][index]["rev"].as_i64().map(|r| r + 1)
            );
        }
        assert_eq!(data["tasks"][3], before["tasks"][3]);
        assert_eq!(data["tasks"][4], before["tasks"][4]);
        assert_eq!(data["tasks"][5], before["tasks"][5]);
        assert_eq!(data["sections"][2], before["sections"][2]);
        let deleted = data.clone();
        assert!(apply_project_delete_or_restore(&mut data, "p", false)
            .unwrap()
            .projects
            .is_empty());
        assert_eq!(data, deleted);
        let restored = apply_project_delete_or_restore(&mut data, "p", true).unwrap();
        assert_eq!(restored.projects.len(), 1);
        assert_eq!(restored.sections.len(), 1);
        assert!(restored.tasks.is_empty());
        assert!(data["projects"][0].get("deletedAt").is_none());
        assert_eq!(data["projects"][0]["rev"], json!(9));
        assert_eq!(data["projects"][0]["areaId"], json!("a"));
        assert!(data["sections"][0].get("deletedAt").is_none());
        assert_eq!(data["sections"][1], before["sections"][1]);
        assert_eq!(data["sections"][2], before["sections"][2]);
        assert_eq!(data["tasks"], deleted["tasks"]);
        let live = data.clone();
        assert!(apply_project_delete_or_restore(&mut data, "p", true)
            .unwrap()
            .projects
            .is_empty());
        assert_eq!(data, live);
    }

    #[test]
    fn project_restore_sanitizes_area_and_restores_only_matching_legacy_cascade() {
        let mut data = project_lifecycle_fixture();
        let deleted_at = "2026-09-02T00:00:00Z";
        data["projects"][0]["deletedAt"] = json!(deleted_at);
        data["areas"][0]["deletedAt"] = json!(deleted_at);
        data["sections"][0]["deletedAt"] = json!(deleted_at);
        data["sections"][2]["deletedAt"] = json!(deleted_at);
        data["tasks"][0]["deletedAt"] = json!(deleted_at);
        data["tasks"][0]["sectionId"] = json!("s");
        data["tasks"][5]["deletedAt"] = json!(deleted_at);
        let before = data.clone();
        let changed = apply_project_delete_or_restore(&mut data, "p", true).unwrap();
        assert_eq!(changed.tasks.len(), 1);
        assert_eq!(changed.sections.len(), 1);
        assert!(data["projects"][0].get("areaId").is_none());
        assert!(data["projects"][0].get("areaTitle").is_none());
        assert!(data["tasks"][0].get("deletedAt").is_none());
        assert_eq!(data["tasks"][0]["sectionId"], json!("s"));
        assert!(has_string_field(&data["tasks"][3], "deletedAt"));
        assert_eq!(data["sections"][1], before["sections"][1]);
        assert_eq!(data["sections"][2], before["sections"][2]);
        assert_eq!(data["tasks"][3], before["tasks"][3]);
        assert_eq!(data["tasks"][5], before["tasks"][5]);
    }

    #[test]
    fn project_lifecycle_missing_and_purged_are_atomic_errors() {
        for restore in [false, true] {
            let mut data = project_lifecycle_fixture();
            let before = data.clone();
            let error = apply_project_delete_or_restore(&mut data, "missing", restore).unwrap_err();
            assert_eq!(api_error_response(error).status, 404);
            assert_eq!(data, before);
            data["projects"][0]["purgedAt"] = json!("2026-09-02T00:00:00Z");
            let before = data.clone();
            let error = apply_project_delete_or_restore(&mut data, "p", restore).unwrap_err();
            assert_eq!(api_error_response(error).status, 409);
            assert_eq!(data, before);
        }
    }

    #[test]
    fn section_writes_route_through_project_scoped_sqlite() {
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        let mut seed = reopen_fixture()["cases"][0]["before"].clone();
        for id in ["p1", "p2", "archived"] {
            seed["projects"].as_array_mut().unwrap().push(json!({"id":id,"title":id,"status":if id == "archived" {"archived"} else {"active"},"createdAt":"2026-01-01","updatedAt":"2026-01-01","color":"#112233"}));
        }
        seed["sections"] = json!([{"id":"old","projectId":"p1","title":"Inbox","order":55,"createdAt":"2026-01-01","updatedAt":"2026-01-01","deletedAt":"2026-01-02"}]);
        crate::storage::local_operation_test_seed(&mut conn, &seed).unwrap();
        let snapshot = || crate::storage::read_sqlite_data(&conn).unwrap();
        let request = |method: &str, path: &str, body: Value, allow_write| {
            let access = LocalApiAccess {
                allow_write,
                shutdown: Arc::new(AtomicBool::new(false)),
            };
            handle_api_operation(
                "token",
                &access,
                ApiRequest {
                    method: method.into(),
                    path: path.into(),
                    query: HashMap::new(),
                    headers: HashMap::from([("authorization".into(), "Bearer token".into())]),
                    body: body.to_string().into_bytes(),
                },
                |operation| {
                    assert!(operation.writes());
                    let LocalOperation::WriteSection { target, title } = operation else {
                        panic!("expected section write")
                    };
                    let mut written = None;
                    let persisted = crate::storage::local_project_operation_test_commit(
                        &conn,
                        ProjectMutationReadScope::section_write(&target),
                        |data| {
                            let (section, rows) = write_section(data, &target, &title)?;
                            written = Some(section);
                            Ok(((), rows))
                        },
                    )?;
                    let (section, outcome) = written.unwrap();
                    let (section, outcome) = settled_section(&persisted, section, outcome);
                    Ok(json!({"section":section,"outcome":outcome}))
                },
            )
        };
        let create = |project: &str, title: &str| {
            request(
                "POST",
                "/sections",
                json!({"projectId":project,"title":title}),
                true,
            )
        };
        assert_eq!(request("POST", "/sections", json!({}), false).status, 403);
        assert_eq!(create("missing", "Inbox").status, 404);
        assert_eq!(create("archived", "Inbox").status, 409);
        let first = create("p1", " Inbox ");
        assert_eq!(first.status, 200);
        let row = &first.body["section"];
        assert_eq!(row["order"], 0.0);
        assert_eq!(row["rev"], 1);
        assert_ne!(row["id"], "old");
        let before = snapshot();
        assert_eq!(create("p1", "inBOX").body["section"]["id"], row["id"]);
        assert_eq!(create("p1", "Inbox").body["section"]["existing"], true);
        assert_eq!(before, snapshot());
        assert_ne!(create("p2", "Inbox").body["section"]["id"], row["id"]);
        let second = create("p1", "Later");
        assert_eq!(second.body["section"]["order"], 1.0);
        let path = format!("/sections/{}", row["id"].as_str().unwrap());
        let before = snapshot();
        assert_eq!(
            request("PATCH", &path, json!({"title":" later "}), true).status,
            409
        );
        assert_eq!(
            request("PATCH", &path, json!({"title":" "}), true).status,
            400
        );
        assert_eq!(
            request("PATCH", &path, json!({"title":"Y","projectId":"p2"}), true).status,
            400
        );
        assert_eq!(
            request("PATCH", "/sections/old", json!({"title":"Y"}), true).status,
            404
        );
        assert_eq!(before, snapshot());
        let rename = request("PATCH", &path, json!({"title":"INBOX"}), true);
        assert_eq!(rename.body["section"]["rev"], 2);
        assert_eq!(rename.body["section"]["id"], row["id"]);
        let after = snapshot();
        assert_eq!(before["tasks"], after["tasks"]);
        let unchanged = request("PATCH", &path, json!({"title":"INBOX"}), true);
        assert_eq!(unchanged.body["outcome"], "unchanged");
        assert_eq!(unchanged.body["section"]["rev"], 2);
        assert_eq!(after, snapshot());
    }

    #[test]
    fn a_project_that_joins_an_area_takes_the_color_of_that_area() {
        let data = json!({
            "tasks": [], "sections": [], "people": [], "settings": {},
            "projects": [{"id":"project","title":"Garden","status":"active","color":"#ffffff","createdAt":"2026-12-01","updatedAt":"2026-12-01"}],
            "areas": [{"id":"area","name":"Home","color":"#112233","order":0,"createdAt":"2026-12-01","updatedAt":"2026-12-01"}]
        });
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let after = crate::storage::local_project_operation_test_commit(
            &conn,
            ProjectMutationReadScope::patch("project", Some("area"), true, false),
            |data| {
                let patch = json!({"areaId": "area"});
                let (project, tasks, sections) =
                    patch_project_in_data(data, "project", patch.as_object().unwrap())?;
                Ok((
                    (),
                    ProjectMutationRows {
                        projects: vec![project],
                        tasks,
                        sections,
                        ..Default::default()
                    },
                ))
            },
        )
        .unwrap();
        assert_eq!(after["projects"][0]["areaTitle"], "Home");
        assert_eq!(after["projects"][0]["color"], "#112233");
    }

    #[test]
    fn empty_writes_keep_the_stored_row_and_its_revision() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/fixtures/empty-write.json"
        ))
        .unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let mut conn = rusqlite::Connection::open_in_memory().unwrap();
            crate::storage::local_operation_test_seed(&mut conn, &fixture["before"]).unwrap();
            let before = crate::storage::read_sqlite_data(&conn).unwrap();
            let id = case["id"].as_str().unwrap();
            let patch = case["patch"].as_object().unwrap();
            let commit = |scope,
                          mutate: &mut dyn FnMut(
                &mut Value,
            )
                -> Result<((), ProjectMutationRows), String>| {
                crate::storage::local_project_operation_test_commit(&conn, scope, mutate).unwrap()
            };
            let after = match case["collection"].as_str().unwrap() {
                "tasks" => crate::storage::local_operation_test_commit(
                    &conn,
                    TaskMutationReadScope::patch(id, None, None, None, false),
                    |data| {
                        mutate_task_operation(
                            data,
                            &LocalOperation::PatchTask {
                                id: id.into(),
                                body: patch.clone(),
                            },
                        )
                    },
                )
                .unwrap(),
                "projects" => commit(
                    ProjectMutationReadScope::patch(
                        id,
                        patch.get("areaId").and_then(Value::as_str),
                        patch.contains_key("areaId"),
                        patch.contains_key("status"),
                    ),
                    &mut |data| {
                        let (project, tasks, sections) = patch_project_in_data(data, id, patch)?;
                        Ok((
                            (),
                            ProjectMutationRows {
                                projects: vec![project],
                                tasks,
                                sections,
                                ..Default::default()
                            },
                        ))
                    },
                ),
                "sections" => {
                    let target = SectionTarget::Section(id.into());
                    let title = patch["title"].as_str().unwrap();
                    commit(
                        ProjectMutationReadScope::section_write(&target),
                        &mut |data| Ok(((), write_section(data, &target, title)?.1)),
                    )
                }
                _ => commit(ProjectMutationReadScope::area_update(id), &mut |data| {
                    Ok(((), patch_area_in_data(data, id, patch, &now_iso())?))
                }),
            };
            let collection = case["collection"].as_str().unwrap();
            assert_eq!(
                after != before,
                case["changes"] == true,
                "{case}\nbefore {}\nafter {}",
                before[collection],
                after[collection]
            );
        }
    }

    #[test]
    fn a_repeated_action_keeps_every_stored_row_and_its_revision() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/fixtures/empty-write.json"
        ))
        .unwrap();
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &fixture["before"]).unwrap();
        let read = || crate::storage::read_sqlite_data(&conn).unwrap();
        let task_action = |action: &str| {
            let (operation, scope) = match action {
                "delete" => (
                    LocalOperation::DeleteTask("task".into()),
                    TaskMutationReadScope::existing("task", false),
                ),
                _ => (
                    LocalOperation::TaskAction {
                        id: "task".into(),
                        action: action.into(),
                        condition: None,
                    },
                    task_action_read_scope("task", action),
                ),
            };
            let (answer, _, saved) = crate::storage::local_receipt_operation_test_commit(
                &conn,
                scope,
                None,
                0,
                |data| {
                    let (id, rows) = mutate_task_operation(data, &operation)?;
                    Ok((persisted_task(data, &id)?, rows))
                },
            )
            .unwrap();
            (answer, saved)
        };
        let project_action = |restore: bool| {
            crate::storage::local_project_operation_test_commit(
                &conn,
                ProjectMutationReadScope::lifecycle("project"),
                |data| {
                    Ok((
                        (),
                        apply_project_delete_or_restore(data, "project", restore)?,
                    ))
                },
            )
            .unwrap();
        };
        let archive_project = || {
            crate::storage::local_project_operation_test_commit(
                &conn,
                ProjectMutationReadScope::patch("project", None, false, true),
                |data| {
                    let patch = json!({"status": "archived"});
                    let (project, tasks, sections) =
                        patch_project_in_data(data, "project", patch.as_object().unwrap())?;
                    Ok((
                        (),
                        ProjectMutationRows {
                            projects: vec![project],
                            tasks,
                            sections,
                            ..Default::default()
                        },
                    ))
                },
            )
            .unwrap();
        };

        let live = read();
        let (answer, saved) = task_action("restore");
        assert_eq!(read(), live, "restore of a live task");
        assert_eq!(answer, find_task(&live, "task").unwrap());
        assert!(!saved, "restore of a live task");

        for action in ["delete", "restore", "complete", "archive"] {
            let before = find_task(&read(), "task").unwrap();
            let (_, saved) = task_action(action);
            let stored = read();
            let task = find_task(&stored, "task").unwrap();
            assert!(saved, "{action}");
            assert_eq!(
                task["rev"].as_i64(),
                before["rev"].as_i64().map(|rev| rev + 1),
                "{action}"
            );
            let (answer, saved) = task_action(action);
            assert_eq!(read(), stored, "repeated {action}");
            assert_eq!(answer, task, "repeated {action}");
            assert!(!saved, "repeated {action}");
        }

        let repeats: [(&str, &dyn Fn()); 3] = [
            ("delete project", &|| project_action(false)),
            ("restore project", &|| project_action(true)),
            ("archive project", &archive_project),
        ];
        for (name, act) in repeats {
            let before = read();
            act();
            let stored = read();
            assert_ne!(stored, before, "{name}");
            act();
            assert_eq!(read(), stored, "repeated {name}");
        }
    }

    #[test]
    fn setting_an_area_to_its_own_color_still_repaints_a_project_with_another_color() {
        let mut fixture: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/fixtures/empty-write.json"
        ))
        .unwrap();
        let mut data = fixture["before"].take();
        data["projects"][0]["color"] = json!("#ffffff");
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &data).unwrap();
        let patch = json!({"color": "#112233"});
        let after = crate::storage::local_project_operation_test_commit(
            &conn,
            ProjectMutationReadScope::area_update("area"),
            |data| {
                let patch = patch.as_object().unwrap();
                Ok(((), patch_area_in_data(data, "area", patch, &now_iso())?))
            },
        )
        .unwrap();
        assert_eq!(after["areas"][0]["rev"], 7);
        assert_eq!(after["projects"][0]["rev"], 6);
        assert_eq!(after["projects"][0]["color"], "#112233");
    }

    #[test]
    fn area_patch_is_a_classified_write_operation() {
        let mut request = ApiRequest {
            method: "PATCH".into(),
            path: "/areas/area-1".into(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: br#"{"name":"Work"}"#.to_vec(),
        };
        let operation = operation_from_api_request(&request)
            .unwrap()
            .expect("area patch route");
        assert!(operation.writes());
        assert!(matches!(operation, LocalOperation::PatchArea { id, .. } if id == "area-1"));
        request.method = "GET".into();
        assert!(matches!(operation_from_api_request(&request).unwrap(),
            Some(LocalOperation::GetArea(id)) if id == "area-1"));
        for path in ["/areas", "/v1/areas"] {
            request.path = path.into();
            assert_eq!(
                operation_from_api_request(&request).unwrap(),
                Some(LocalOperation::ListAreas)
            );
        }
        for (method, path) in [
            ("DELETE", "/areas/area-1"),
            ("PATCH", "/areas"),
            ("PATCH", "/v1/areas/area-1"),
        ] {
            request.method = method.into();
            request.path = path.into();
            assert!(operation_from_api_request(&request).unwrap().is_none());
        }
    }

    fn reopen_fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/local-api-reopen.json"
        ))
        .unwrap()
    }

    fn area_create_fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/local-api-area-create.json"
        ))
        .unwrap()
    }

    #[test]
    fn ordinary_reopen_matches_core_full_row_golden_cases() {
        let fixture = reopen_fixture();
        for case in fixture["cases"].as_array().unwrap() {
            let mut data = case["before"].clone();
            let result = reopen_task_in_data_at(
                &mut data,
                "source",
                case["status"].as_str().unwrap(),
                None,
                fixture["at"].as_str().unwrap(),
            );
            if case["refused"] == true {
                assert!(result.is_err(), "{}", case["label"]);
                assert_eq!(data, case["before"], "{}", case["label"]);
            } else {
                result.unwrap_or_else(|error| panic!("{}: {error}", case["label"]));
                assert_eq!(data, case["after"], "{}", case["label"]);
            }
        }
    }

    #[test]
    fn ordinary_reopen_refuses_invalid_containers_without_partial_reactivation() {
        let fixture = reopen_fixture();
        for invalid in [
            "missing-parent",
            "purged-parent",
            "missing-section",
            "mismatched-section",
            "predeleted-section",
            "deleted-area",
        ] {
            let mut data = fixture["cases"][5]["before"].clone();
            match invalid {
                "missing-parent" => {
                    data["projects"].as_array_mut().unwrap().remove(0);
                }
                "purged-parent" => {
                    data["projects"][0]["purgedAt"] = fixture["at"].clone();
                }
                "missing-section" => {
                    data["sections"].as_array_mut().unwrap().remove(0);
                }
                "mismatched-section" => {
                    data["sections"][0]["projectId"] = json!("unrelated");
                }
                "predeleted-section" => {
                    data["sections"][0]["deletedAtBeforeProjectArchive"] = fixture["at"].clone();
                }
                "deleted-area" => {
                    data["tasks"][0]
                        .as_object_mut()
                        .unwrap()
                        .remove("projectId");
                    data["tasks"][0]
                        .as_object_mut()
                        .unwrap()
                        .remove("sectionId");
                    data["tasks"][0]["areaId"] = json!("deleted");
                    data["areas"] =
                        json!([{"id":"deleted","name":"Deleted","deletedAt":fixture["at"]}]);
                }
                _ => unreachable!(),
            };
            let before = data.clone();
            assert!(
                reopen_task_in_data_at(
                    &mut data,
                    "source",
                    "next",
                    None,
                    fixture["at"].as_str().unwrap()
                )
                .is_err(),
                "{invalid}"
            );
            assert_eq!(data, before, "{invalid}");
        }
    }

    #[test]
    fn area_creation_matches_core_full_row_golden_cases() {
        let fixture = area_create_fixture();
        for case in fixture["cases"].as_array().unwrap() {
            let mut data = case["before"].clone();
            let (id, outcome, _) = create_area_in_data_at(
                &mut data,
                trim_area_name(case["name"].as_str().unwrap()),
                case["props"].as_object().unwrap(),
                fixture["newId"].as_str().unwrap(),
                fixture["at"].as_str().unwrap(),
                fixture["updateAt"].as_str().unwrap(),
            )
            .unwrap();
            assert_eq!(id, case["areaId"].as_str().unwrap(), "{}", case["label"]);
            assert_eq!(
                outcome,
                match case["kind"].as_str().unwrap() {
                    "fresh" => "created",
                    "restored" => "restored",
                    "live" => "existing",
                    kind => panic!("Unknown fixture kind {kind}"),
                },
                "{}",
                case["label"]
            );
            assert_eq!(data, case["after"], "{}", case["label"]);
        }
    }

    fn sorted_lifecycle_data(mut data: Value) -> Value {
        for collection in ["tasks", "projects", "sections", "areas", "people"] {
            if let Some(rows) = data[collection].as_array_mut() {
                rows.sort_by(|left, right| left["id"].as_str().cmp(&right["id"].as_str()));
            }
        }
        data
    }

    fn lifecycle_http_listener(database: std::path::PathBuf, allow_write: bool) -> LocalApiHandle {
        let write_lock = Arc::new(Mutex::new(()));
        start_http_listener(0, allow_write, move |access, _, request| {
            handle_api_operation("lifecycle-token", access, request, |operation| {
                let _guard = if operation.writes() {
                    Some(access.lock_write(&write_lock)?)
                } else {
                    None
                };
                let conn =
                    rusqlite::Connection::open(&database).map_err(|error| error.to_string())?;
                conn.execute_batch("PRAGMA foreign_keys=ON;")
                    .map_err(|error| error.to_string())?;
                match operation {
                    LocalOperation::ReopenTask {
                        id,
                        status,
                        condition,
                    } => {
                        let data = crate::storage::local_project_operation_test_commit(
                            &conn,
                            ProjectMutationReadScope::reopen(&id),
                            |data| {
                                Ok((
                                    (),
                                    reopen_task_in_data_at(
                                        data,
                                        &id,
                                        &status,
                                        condition.as_ref(),
                                        "2026-11-10T12:00:00.000Z",
                                    )?,
                                ))
                            },
                        )?;
                        Ok(task_response(persisted_task(&data, &id)?))
                    }
                    LocalOperation::CreateArea { name, props } => {
                        let mut outcome = String::new();
                        let mut id = String::new();
                        let data = crate::storage::local_project_operation_test_commit(
                            &conn,
                            ProjectMutationReadScope::area_create(&name),
                            |data| {
                                let (selected, result, rows) = create_area_in_data_at(
                                    data,
                                    &name,
                                    &props,
                                    "new-area",
                                    "2026-11-10T12:00:00.000Z",
                                    "2026-11-10T12:00:01.000Z",
                                )?;
                                id = selected;
                                outcome = result;
                                Ok(((), rows))
                            },
                        )?;
                        let mut area = live_project_area(&data, &id)
                            .ok_or("Area not found")?
                            .clone();
                        if outcome == "existing" {
                            area["existing"] = Value::Bool(true);
                        }
                        Ok(json!({"area":area}))
                    }
                    _ => Err("Unsupported lifecycle test operation".into()),
                }
            })
        })
        .unwrap()
    }

    fn lifecycle_http_request(
        port: u16,
        path: &str,
        body: Option<Value>,
        condition: Option<&str>,
        token: &str,
    ) -> (u16, Value, Option<String>) {
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let mut request = client
            .post(format!("http://{LOCAL_API_HOST}:{port}{path}"))
            .bearer_auth(token);
        if let Some(body) = body {
            request = request.json(&body);
        }
        if let Some(condition) = condition {
            request = request.header("If-Match", condition);
        }
        let response = request.send().unwrap();
        let status = response.status().as_u16();
        let etag = response
            .headers()
            .get("etag")
            .map(|value| value.to_str().unwrap().to_string());
        (status, response.json().unwrap(), etag)
    }

    #[test]
    fn lifecycle_http_sqlite_matches_full_core_plans_after_reopen() {
        for (area, fixture) in [(false, reopen_fixture()), (true, area_create_fixture())] {
            for case in fixture["cases"].as_array().unwrap() {
                let directory = tempfile::tempdir().unwrap();
                let database = directory.path().join("lifecycle.sqlite");
                let mut conn = rusqlite::Connection::open(&database).unwrap();
                crate::storage::local_operation_test_seed(&mut conn, &case["before"]).unwrap();
                conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
                let before = crate::storage::read_sqlite_data(&conn).unwrap();
                let mut expected = before.clone();
                let planned = if area {
                    create_area_in_data_at(
                        &mut expected,
                        trim_area_name(case["name"].as_str().unwrap()),
                        case["props"].as_object().unwrap(),
                        "new-area",
                        fixture["at"].as_str().unwrap(),
                        fixture["updateAt"].as_str().unwrap(),
                    )
                    .map(|_| ())
                } else {
                    reopen_task_in_data_at(
                        &mut expected,
                        "source",
                        case["status"].as_str().unwrap(),
                        None,
                        fixture["at"].as_str().unwrap(),
                    )
                    .map(|_| ())
                };
                let listener = lifecycle_http_listener(database.clone(), true);
                let path = if area {
                    "/areas"
                } else {
                    "/tasks/source/reopen"
                };
                let body = if area {
                    json!({"name":case["name"],"props":case["props"]})
                } else {
                    json!({"status":case["status"]})
                };
                let (status, response, etag) = lifecycle_http_request(
                    listener.port,
                    path,
                    Some(body.clone()),
                    None,
                    "lifecycle-token",
                );
                if planned.is_err() {
                    assert_eq!(status, 400, "{} {response}", case["label"]);
                    expected = before.clone();
                } else {
                    assert_eq!(status, 200, "{} {response}", case["label"]);
                    if !area {
                        assert_eq!(
                            etag,
                            Some(format!("\"{}\"", response["version"].as_str().unwrap()))
                        );
                    }
                }
                let after = crate::storage::read_sqlite_data(&conn).unwrap();
                assert_eq!(
                    sorted_lifecycle_data(after.clone()),
                    sorted_lifecycle_data(expected),
                    "{}",
                    case["label"]
                );
                if status == 200 {
                    let condition = if area { None } else { etag.as_deref() };
                    let (retry_status, retry, _) = lifecycle_http_request(
                        listener.port,
                        path,
                        Some(body),
                        condition,
                        "lifecycle-token",
                    );
                    assert_eq!(retry_status, 200, "{} {retry}", case["label"]);
                    assert_eq!(
                        crate::storage::read_sqlite_data(&conn).unwrap(),
                        after,
                        "retry must not write rows: {}",
                        case["label"]
                    );
                    if area {
                        assert_eq!(retry["area"]["existing"], true);
                        assert!(after["areas"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .all(|row| row.get("existing").is_none()));
                    }
                }
                drop(listener);
                drop(conn);
                let reopened = rusqlite::Connection::open(&database).unwrap();
                assert_eq!(
                    crate::storage::read_sqlite_data(&reopened).unwrap(),
                    after,
                    "durable {}",
                    case["label"]
                );
            }
        }
    }

    #[test]
    fn lifecycle_http_rejects_invalid_stale_and_recurring_requests_without_writes() {
        let fixture = reopen_fixture();
        let mut seed = fixture["cases"][5]["before"].clone();
        let ordinary = seed["tasks"][0].clone();
        for (id, recurrence) in [
            ("daily", json!({"rule":"daily"})),
            ("exhausted", json!({"rule":"daily","count":1})),
            ("legacy", json!("FREQ=DAILY")),
            ("advanced", json!({"rrule":"FREQ=DAILY"})),
            ("empty", json!({})),
            ("archived-daily", json!({"rule":"daily"})),
            ("empty-legacy", json!("")),
        ] {
            let mut task = ordinary.clone();
            task["id"] = json!(id);
            task["recurrence"] = recurrence;
            if id == "archived-daily" {
                task["status"] = json!("archived");
            }
            seed["tasks"].as_array_mut().unwrap().push(task);
        }
        let mut successor = ordinary.clone();
        successor["id"] = json!("successor");
        successor["status"] = json!("next");
        successor["recurrence"] = json!({"rule":"daily"});
        seed["tasks"].as_array_mut().unwrap().push(successor);
        for (id, field) in [("deleted", "deletedAt"), ("purged", "purgedAt")] {
            let mut task = ordinary.clone();
            task["id"] = json!(id);
            task[field] = fixture["at"].clone();
            seed["tasks"].as_array_mut().unwrap().push(task);
        }
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("refusals.sqlite");
        let mut conn = rusqlite::Connection::open(&database).unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &seed).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let listener = lifecycle_http_listener(database.clone(), true);
        for body in [
            Value::Null,
            json!([]),
            json!({"status":null}),
            json!({"status":1}),
            json!({"status":"done"}),
            json!({"status":"archived"}),
            json!({"status":"reference"}),
            json!({"status":"unknown"}),
            json!({"title":"ignored"}),
        ] {
            assert_eq!(
                lifecycle_http_request(
                    listener.port,
                    "/tasks/source/reopen",
                    Some(body.clone()),
                    None,
                    "lifecycle-token"
                )
                .0,
                400,
                "{body}"
            );
        }
        for body in [
            json!({}),
            json!({"name":null}),
            json!({"name":" \u{feff}"}),
            json!({"name":"x".repeat(201)}),
            json!({"name":"A","props":null}),
            json!({"name":"A","props":{"color":null}}),
            json!({"name":"A","props":{"icon":1}}),
            json!({"name":"A","props":{"order":0}}),
            json!({"name":"A","color":"red"}),
        ] {
            assert_eq!(
                lifecycle_http_request(
                    listener.port,
                    "/areas",
                    Some(body.clone()),
                    None,
                    "lifecycle-token"
                )
                .0,
                400,
                "{body}"
            );
        }
        for (id, status) in [
            ("missing", 404),
            ("deleted", 409),
            ("purged", 409),
            ("successor", 409),
        ] {
            assert_eq!(
                lifecycle_http_request(
                    listener.port,
                    &format!("/tasks/{id}/reopen"),
                    Some(json!({"status":"waiting"})),
                    None,
                    "lifecycle-token"
                )
                .0,
                status,
                "{id}"
            );
        }
        for id in [
            "daily",
            "exhausted",
            "legacy",
            "advanced",
            "empty",
            "archived-daily",
            "empty-legacy",
        ] {
            let (status, response, _) = lifecycle_http_request(
                listener.port,
                &format!("/tasks/{id}/reopen"),
                None,
                None,
                "lifecycle-token",
            );
            assert_eq!(status, 409);
            assert_eq!(response["code"], RECURRENCE_REQUIRES_APP);
        }
        let stale = format!("\"sha256-{}\"", "0".repeat(64));
        let (status, response, _) = lifecycle_http_request(
            listener.port,
            "/tasks/source/reopen",
            None,
            Some(&stale),
            "lifecycle-token",
        );
        assert_eq!(status, 412);
        assert_eq!(response["code"], "task_version_conflict");
        assert_eq!(
            lifecycle_http_request(
                listener.port,
                "/tasks/source/reopen",
                None,
                Some("unquoted"),
                "lifecycle-token"
            )
            .0,
            400
        );
        assert_eq!(
            lifecycle_http_request(
                listener.port,
                "/tasks/source/reopen",
                None,
                None,
                "wrong-token"
            )
            .0,
            401
        );
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        let read_only = lifecycle_http_listener(database, false);
        for (path, body) in [
            ("/tasks/source/reopen", json!({})),
            ("/areas", json!({"name":"A"})),
        ] {
            assert_eq!(
                lifecycle_http_request(read_only.port, path, Some(body), None, "lifecycle-token").0,
                403
            );
        }
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), before);
        let (status, response, etag) = lifecycle_http_request(
            listener.port,
            "/tasks/source/reopen",
            None,
            None,
            "lifecycle-token",
        );
        assert_eq!(status, 200, "{response}");
        assert_eq!(response["task"]["status"], "next");
        let after = crate::storage::read_sqlite_data(&conn).unwrap();
        assert_eq!(
            lifecycle_http_request(
                listener.port,
                "/tasks/source/reopen",
                None,
                Some(&stale),
                "lifecycle-token"
            )
            .0,
            412
        );
        assert_eq!(
            lifecycle_http_request(
                listener.port,
                "/tasks/source/reopen",
                None,
                etag.as_deref(),
                "lifecycle-token"
            )
            .0,
            200
        );
        assert_eq!(crate::storage::read_sqlite_data(&conn).unwrap(), after);
    }

    #[test]
    fn lifecycle_http_child_failures_roll_back_all_rows() {
        for (area, fixture) in [(false, reopen_fixture()), (true, area_create_fixture())] {
            let case = &fixture["cases"][if area { 3 } else { 5 }];
            for (table, event) in [
                ("projects", "UPDATE"),
                ("sections", "UPDATE"),
                ("tasks", "INSERT"),
            ] {
                let directory = tempfile::tempdir().unwrap();
                let database = directory.path().join("rollback.sqlite");
                let mut conn = rusqlite::Connection::open(&database).unwrap();
                crate::storage::local_operation_test_seed(&mut conn, &case["before"]).unwrap();
                conn.execute_batch(&format!("CREATE TRIGGER reject_child BEFORE {event} ON {table} BEGIN SELECT RAISE(ABORT, 'injected lifecycle child failure'); END;")).unwrap();
                let before = crate::storage::read_sqlite_data(&conn).unwrap();
                let listener = lifecycle_http_listener(database, true);
                let (path, body) = if area {
                    ("/areas", json!({"name":case["name"],"props":case["props"]}))
                } else {
                    ("/tasks/source/reopen", json!({}))
                };
                let (status, response, _) = lifecycle_http_request(
                    listener.port,
                    path,
                    Some(body),
                    None,
                    "lifecycle-token",
                );
                assert_eq!(status, 500, "area={area} table={table} {response}");
                assert_eq!(
                    crate::storage::read_sqlite_data(&conn).unwrap(),
                    before,
                    "area={area} table={table}"
                );
            }
        }
    }

    #[test]
    fn lifecycle_scopes_read_current_assignment_and_serialize_area_name_races() {
        let fixture = reopen_fixture();
        let case = &fixture["cases"][5];
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("fresh.sqlite");
        let mut conn = rusqlite::Connection::open(&database).unwrap();
        crate::storage::local_operation_test_seed(&mut conn, &case["before"]).unwrap();
        let scope = ProjectMutationReadScope::reopen("source");
        conn.execute("UPDATE tasks SET projectId = NULL, sectionId = NULL, rev = rev + 1 WHERE id = 'source'", []).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let mut expected = before.clone();
        reopen_task_in_data_at(
            &mut expected,
            "source",
            "next",
            None,
            fixture["at"].as_str().unwrap(),
        )
        .unwrap();
        let after = crate::storage::local_project_operation_test_commit(&conn, scope, |data| {
            Ok((
                (),
                reopen_task_in_data_at(
                    data,
                    "source",
                    "next",
                    None,
                    fixture["at"].as_str().unwrap(),
                )?,
            ))
        })
        .unwrap();
        assert_eq!(
            sorted_lifecycle_data(after.clone()),
            sorted_lifecycle_data(expected)
        );
        assert_eq!(
            after["projects"], before["projects"],
            "old parent is not reactivated after reassignment"
        );
        assert_eq!(after["sections"], before["sections"]);
        let scope = ProjectMutationReadScope::area_create(" Concurrent ");
        let other = rusqlite::Connection::open(&database).unwrap();
        other.execute("INSERT INTO areas (id,name,orderNum,rev,createdAt,updatedAt) VALUES ('winner','Concurrent',9,1,?1,?1)", [fixture["at"].as_str().unwrap()]).unwrap();
        let before = crate::storage::read_sqlite_data(&conn).unwrap();
        let after = crate::storage::local_project_operation_test_commit(&conn, scope, |data| {
            let (id, outcome, rows) = create_area_in_data_at(
                data,
                "Concurrent",
                &Map::new(),
                "loser",
                fixture["at"].as_str().unwrap(),
                fixture["at"].as_str().unwrap(),
            )?;
            assert_eq!(id, "winner");
            assert_eq!(outcome, "existing");
            Ok(((), rows))
        })
        .unwrap();
        assert_eq!(after, before);
        drop(other);
        let listener = lifecycle_http_listener(database, true);
        let port = listener.port;
        let first = thread::spawn(move || {
            lifecycle_http_request(
                port,
                "/areas",
                Some(json!({"name":"Raced"})),
                None,
                "lifecycle-token",
            )
        });
        let second = thread::spawn(move || {
            lifecycle_http_request(
                port,
                "/areas",
                Some(json!({"name":" raced "})),
                None,
                "lifecycle-token",
            )
        });
        let first = first.join().unwrap();
        let second = second.join().unwrap();
        assert_eq!(first.0, 200);
        assert_eq!(second.0, 200);
        assert_eq!(first.1["area"]["id"], second.1["area"]["id"]);
        assert_eq!(
            crate::storage::read_sqlite_data(&conn).unwrap()["areas"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|area| area["name"]
                    .as_str()
                    .is_some_and(|name| name.to_lowercase() == "raced"))
                .count(),
            1
        );
    }

    fn area_update_fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/local-api-area-update.json"
        ))
        .unwrap()
    }

    #[test]
    fn area_updates_match_core_golden_cases() {
        let fixture = area_update_fixture();
        for case in fixture["cases"].as_array().unwrap() {
            let mut data = fixture["before"].clone();
            let changed = patch_area_in_data(
                &mut data,
                "area-1",
                case["patch"].as_object().unwrap(),
                fixture["now"].as_str().unwrap(),
            )
            .unwrap();
            assert_eq!(changed.areas.len(), 1, "{}", case["label"]);
            assert_eq!(
                live_project_area(&data, "area-1").unwrap(),
                &case["expected"]["area"],
                "{}",
                case["label"]
            );
            assert_eq!(
                data["projects"], case["expected"]["projects"],
                "{}",
                case["label"]
            );
            assert_eq!(data["tasks"], fixture["before"]["tasks"]);
            assert_eq!(data["sections"], fixture["before"]["sections"]);
            assert!(changed.tasks.is_empty() && changed.sections.is_empty());
            for area in fixture["before"]["areas"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|area| area["id"] != "area-1")
            {
                assert!(data["areas"].as_array().unwrap().contains(area));
            }
        }
    }

    #[test]
    fn area_name_collisions_match_core_unicode_normalization_without_mutating_rows() {
        let fixture = area_update_fixture();
        for case in fixture["normalizationCases"].as_array().unwrap() {
            let mut data = fixture["before"].clone();
            data["areas"].as_array_mut().unwrap().truncate(2);
            data["areas"][1]["name"] = case["left"].clone();
            let before = data.clone();
            let patch = json!({"name":case["right"],"color":null,"icon":"updated","order":2});
            let result = patch_area_in_data(
                &mut data,
                "area-1",
                patch.as_object().unwrap(),
                fixture["now"].as_str().unwrap(),
            );
            if case["collides"] == true {
                assert_eq!(
                    api_error_response(result.unwrap_err()).status,
                    409,
                    "{case}"
                );
                assert_eq!(data, before, "{case}");
            } else {
                assert!(result.is_ok(), "{case}");
            }
        }
    }

    fn area_http_request(
        port: u16,
        method: &str,
        id: &str,
        body: Value,
        token: &str,
    ) -> (u16, Value) {
        let body = if method == "GET" {
            String::new()
        } else {
            body.to_string()
        };

        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let response = client
            .request(
                method.parse().unwrap(),
                format!("http://{LOCAL_API_HOST}:{port}/areas/{id}"),
            )
            .bearer_auth(token)
            .header("Content-Type", "application/json")
            .body(body)
            .send()
            .unwrap();
        (response.status().as_u16(), response.json().unwrap())
    }

    #[test]
    fn area_http_request_requires_a_complete_framed_response_without_waiting_for_eof() {
        for content_length in [2, 3] {
            let listener = TcpListener::bind((LOCAL_API_HOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let (finished, completion) = std::sync::mpsc::channel();
            let server = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                read_request(&mut stream, far_future_deadline())
                    .unwrap()
                    .unwrap();
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {content_length}\r\n\r\n{{}}"
                )
                .unwrap();
                if content_length == 2 {
                    completion.recv_timeout(Duration::from_secs(2)).unwrap();
                }
            });
            let result = std::panic::catch_unwind(|| {
                area_http_request(port, "GET", "area-1", Value::Null, "token")
            });
            if content_length == 2 {
                assert_eq!(result.unwrap(), (200, json!({})));
                finished.send(()).unwrap();
            } else {
                assert!(
                    result.is_err(),
                    "a truncated body must fail even if it is valid JSON"
                );
            }
            server.join().unwrap();
        }
    }

    #[test]
    fn area_http_updates_are_durable_and_fail_atomically() {
        use crate::storage::{
            local_operation_test_seed, local_project_operation_test_commit, read_sqlite_data,
        };
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("areas.sqlite");
        let fixture = area_update_fixture();
        let mut conn = rusqlite::Connection::open(&database).unwrap();
        local_operation_test_seed(&mut conn, &fixture["before"]).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        let before = read_sqlite_data(&conn).unwrap();
        let handler_database = database.clone();
        let write_lock = Arc::new(Mutex::new(()));
        let listener = start_http_listener(0, true, move |access, _, request| {
            handle_api_operation("area-http-token", access, request, |operation| {
                let _guard = if operation.writes() {
                    Some(access.lock_write(&write_lock)?)
                } else {
                    None
                };
                let conn = rusqlite::Connection::open(&handler_database)
                    .map_err(|error| error.to_string())?;
                conn.execute_batch("PRAGMA foreign_keys=ON;")
                    .map_err(|error| error.to_string())?;
                let (id, data) = match operation {
                    LocalOperation::PatchArea { id, body } => {
                        let data = local_project_operation_test_commit(
                            &conn,
                            ProjectMutationReadScope::area_update(&id),
                            |data| {
                                Ok((
                                    (),
                                    patch_area_in_data(
                                        data,
                                        &id,
                                        &body,
                                        "2026-10-11T12:00:00.000Z",
                                    )?,
                                ))
                            },
                        )?;
                        (id, data)
                    }
                    LocalOperation::GetArea(id) => (id, read_sqlite_data(&conn)?),
                    _ => return Err("Unsupported test operation".into()),
                };
                Ok(json!({"area": live_project_area(&data, &id).ok_or("Area not found")?}))
            })
        })
        .unwrap();
        let port = listener.port;
        let token = "area-http-token";
        assert_eq!(
            area_http_request(port, "GET", "missing", Value::Null, token).0,
            404
        );
        assert_eq!(
            area_http_request(port, "GET", "deleted-area", Value::Null, token).0,
            404
        );
        assert_eq!(
            area_http_request(
                port,
                "PATCH",
                "area-1",
                json!({"name":"Unauthorized"}),
                "wrong"
            )
            .0,
            401
        );
        for (id, patch, status) in [
            ("missing", json!({"name":"Office"}), 404),
            ("deleted-area", json!({"name":"Office"}), 404),
            ("area-1", json!({}), 400),
            ("area-1", json!({"name":"\u{feff} \t"}), 400),
            ("area-1", json!({"name":null}), 400),
            ("area-1", json!({"name":1}), 400),
            ("area-1", json!({"order":null}), 400),
            ("area-1", json!({"order":"1"}), 400),
            ("area-1", json!({"color":false}), 400),
            ("area-1", json!({"icon":1}), 400),
            ("area-1", json!({"rev":20}), 400),
            (
                "area-1",
                json!({"name":"\u{feff}hOmE\u{feff}","color":"#10b981","icon":null,"order":1.5}),
                409,
            ),
        ] {
            assert_eq!(
                area_http_request(port, "PATCH", id, patch.clone(), token).0,
                status,
                "{id} {patch}"
            );
            assert_eq!(
                read_sqlite_data(&conn).unwrap(),
                before,
                "rejected request must not change rows"
            );
        }
        conn.execute_batch(
            "CREATE TRIGGER reject_area_project BEFORE UPDATE ON projects WHEN NEW.id = 'archived'
            BEGIN SELECT RAISE(ABORT, 'injected area project failure'); END;",
        )
        .unwrap();
        assert_eq!(
            area_http_request(
                port,
                "PATCH",
                "area-1",
                json!({"name":"Office","color":"#10b981"}),
                token
            )
            .0,
            500
        );
        assert_eq!(
            read_sqlite_data(&conn).unwrap(),
            before,
            "failure rolls back area and earlier project writes"
        );
        conn.execute_batch("DROP TRIGGER reject_area_project;")
            .unwrap();
        let (status, response) = area_http_request(
            port,
            "PATCH",
            "area-1",
            fixture["cases"][0]["patch"].clone(),
            token,
        );
        assert_eq!(status, 200);
        assert_eq!(
            response,
            json!({"area": fixture["cases"][0]["expected"]["area"]})
        );
        let after = read_sqlite_data(&conn).unwrap();
        for expected in fixture["cases"][0]["expected"]["projects"]
            .as_array()
            .unwrap()
        {
            let actual = find_project(&after, expected["id"].as_str().unwrap()).unwrap();
            for (field, value) in expected.as_object().unwrap() {
                assert_eq!(&actual[field], value, "{} {field}", expected["id"]);
            }
        }
        assert_eq!(
            after["tasks"], before["tasks"],
            "child foreign keys and content survive"
        );
        assert_eq!(after["sections"], before["sections"]);
        assert_eq!(
            area_http_request(port, "GET", "area-1", Value::Null, token),
            (200, response)
        );
        drop(conn);
        let reopened = rusqlite::Connection::open(&database).unwrap();
        assert_eq!(
            read_sqlite_data(&reopened).unwrap(),
            after,
            "HTTP success survives database reopen"
        );
        drop(listener);
    }

    #[test]
    fn area_http_read_only_denies_patch_before_execution() {
        let listener = start_http_listener(0, false, |access, _, request| {
            handle_api_operation("area-http-token", access, request, |_| {
                panic!("read-only area patch must not reach storage")
            })
        })
        .unwrap();
        assert_eq!(
            area_http_request(
                listener.port,
                "PATCH",
                "area-1",
                json!({"name":"Office"}),
                "area-http-token"
            )
            .0,
            403
        );
        drop(listener);
    }

    #[test]
    fn normalizes_default_local_api_port() {
        assert_eq!(
            normalize_local_api_port(None).unwrap(),
            DEFAULT_LOCAL_API_PORT
        );
        assert!(normalize_local_api_port(Some(80)).is_err());
    }

    #[test]
    fn parses_request_target_query_values() {
        let (path, query) = parse_request_target("/tasks?query=call+mom&status=next");
        assert_eq!(path, "/tasks");
        assert_eq!(query.get("query").map(String::as_str), Some("call mom"));
        assert_eq!(query.get("status").map(String::as_str), Some("next"));
    }

    #[test]
    fn read_request_aborts_a_slow_drip_connection_once_the_deadline_passes() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let mut client = TcpStream::connect(addr).unwrap();
        client.write_all(b"GET / HTTP/1.1\r\n").unwrap();

        let (mut stream, _) = listener.accept().unwrap();
        let deadline = Instant::now() - Duration::from_millis(1);
        let started = Instant::now();
        let result = read_request(&mut stream, deadline);
        assert_eq!(result.unwrap_err(), "Request timed out");
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "the deadline check must short-circuit before blocking on read(), took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn write_response_sets_a_write_timeout_so_a_non_reading_peer_cannot_block_it_forever() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let _client = TcpStream::connect(addr).unwrap();
        let (mut stream, _) = listener.accept().unwrap();

        write_response(&mut stream, ApiResponse::ok(json!({}))).unwrap();

        assert_eq!(
            stream.write_timeout().unwrap(),
            Some(Duration::from_secs(5))
        );
    }

    #[test]
    fn handle_connection_completes_large_utf8_response_from_nonblocking_accepted_socket() {
        let listener = TcpListener::bind((LOCAL_API_HOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let mut client = TcpStream::connect(address).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        client.write_all(b"GET /tasks HTTP/1.1\r\n\r\n").unwrap();
        let (stream, _) = listener.accept().unwrap();

        stream.set_nonblocking(true).unwrap();
        let body = json!({ "payload": "任務".repeat(1_000_000) });
        let expected_body = serde_json::to_vec_pretty(&body).unwrap();
        let (finished, completion) = std::sync::mpsc::channel();
        let server = thread::spawn(move || {
            let access = LocalApiAccess {
                allow_write: false,
                shutdown: Arc::new(AtomicBool::new(false)),
            };
            handle_connection(
                &access,
                address.port(),
                &move |_, _, request| {
                    assert_eq!(request.path, "/tasks");
                    ApiResponse::ok(body.clone())
                },
                stream,
            );
            finished.send(()).unwrap();
        });

        assert_eq!(client.peek(&mut [0_u8; 1]).unwrap(), 1);

        let _ = completion.recv_timeout(Duration::from_millis(100));
        let mut received = Vec::new();
        client.read_to_end(&mut received).unwrap();
        server.join().unwrap();

        let header_end = find_header_end(&received).expect("HTTP response headers");
        let headers = std::str::from_utf8(&received[..header_end]).unwrap();
        assert!(headers.starts_with("HTTP/1.1 200 OK\r\n"));
        let content_length = headers
            .lines()
            .find_map(|line| line.strip_prefix("Content-Length: "))
            .unwrap()
            .parse::<usize>()
            .unwrap();
        let received_body = &received[header_end + 4..];
        assert_eq!(content_length, expected_body.len());
        assert_eq!(
            received_body.len(),
            content_length,
            "large response must contain every advertised UTF-8 byte"
        );
        assert_eq!(received_body, expected_body);
        let decoded: Value = serde_json::from_slice(received_body).unwrap();
        assert_eq!(
            decoded["payload"].as_str().unwrap().chars().count(),
            2_000_000
        );
    }

    struct ChunkedReader {
        chunks: std::collections::VecDeque<Vec<u8>>,
    }

    impl ChunkedReader {
        fn new(chunks: Vec<&[u8]>) -> Self {
            Self {
                chunks: chunks.into_iter().map(|chunk| chunk.to_vec()).collect(),
            }
        }
    }

    impl Read for ChunkedReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let Some(mut chunk) = self.chunks.pop_front() else {
                return Ok(0);
            };
            let len = chunk.len().min(buf.len());
            buf[..len].copy_from_slice(&chunk[..len]);
            if len < chunk.len() {
                chunk.drain(..len);
                self.chunks.push_front(chunk);
            }
            Ok(len)
        }
    }

    fn far_future_deadline() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }

    #[test]
    fn read_request_rejects_oversized_headers() {
        let garbage = vec![b'x'; REQUEST_HEADER_LIMIT_BYTES + 1];
        let mut reader = ChunkedReader::new(vec![&garbage]);
        assert_eq!(
            read_request(&mut reader, far_future_deadline()).unwrap_err(),
            "Request headers too large"
        );
    }

    #[test]
    fn read_request_rejects_oversized_declared_content_length() {
        let request = format!(
            "POST /tasks HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            REQUEST_BODY_LIMIT_BYTES + 1
        );
        let mut reader = ChunkedReader::new(vec![request.as_bytes()]);
        assert_eq!(
            read_request(&mut reader, far_future_deadline()).unwrap_err(),
            "Request body too large"
        );
    }

    #[test]
    fn read_request_reassembles_a_body_split_across_reads() {
        let body = b"{\"a\":1}";
        let header = format!(
            "POST /tasks HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        let (body_first, body_second) = body.split_at(3);
        let mut reader = ChunkedReader::new(vec![header.as_bytes(), body_first, body_second]);
        let request = read_request(&mut reader, far_future_deadline())
            .unwrap()
            .unwrap();
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/tasks");
        assert_eq!(request.body, body);
    }

    #[test]
    fn read_request_rejects_a_missing_request_line() {
        let mut reader = ChunkedReader::new(vec![b"\r\n\r\n"]);
        assert_eq!(
            read_request(&mut reader, far_future_deadline()).unwrap_err(),
            "Missing HTTP method"
        );
    }

    #[test]
    fn read_request_rejects_non_utf8_header_bytes() {
        let invalid = b"GET / HTTP/1.1\r\nX-Bad: \xff\xfe\r\n\r\n";
        let mut reader = ChunkedReader::new(vec![invalid]);
        assert_eq!(
            read_request(&mut reader, far_future_deadline()).unwrap_err(),
            "Invalid HTTP header encoding"
        );
    }

    #[test]
    fn accept_or_reject_allows_connections_under_the_cap() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let _client = TcpStream::connect(addr).unwrap();
        let (stream, _) = listener.accept().unwrap();

        let active_connections = Arc::new(AtomicUsize::new(MAX_LOCAL_API_CONNECTIONS - 1));
        assert!(accept_or_reject(stream, &active_connections).is_some());
        assert_eq!(
            active_connections.load(Ordering::SeqCst),
            MAX_LOCAL_API_CONNECTIONS
        );
    }

    #[test]
    fn accept_or_reject_serves_503_once_the_connection_cap_is_reached() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let mut client = TcpStream::connect(addr).unwrap();
        let (stream, _) = listener.accept().unwrap();

        let active_connections = Arc::new(AtomicUsize::new(MAX_LOCAL_API_CONNECTIONS));
        assert!(accept_or_reject(stream, &active_connections).is_none());
        assert_eq!(
            active_connections.load(Ordering::SeqCst),
            MAX_LOCAL_API_CONNECTIONS,
            "a rejected connection must not consume a slot"
        );

        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 503"), "got: {response}");
        assert!(response.contains("Local API server is busy"));
    }

    #[test]
    fn filters_active_tasks_by_default() {
        let tasks = vec![
            json!({ "id": "1", "title": "A", "status": "next" }),
            json!({ "id": "2", "title": "B", "status": "done" }),
            json!({ "id": "3", "title": "C", "status": "next", "deletedAt": "now" }),
        ];
        let filtered = filter_tasks(tasks, &HashMap::new()).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(
            filtered[0].get("id").and_then(|value| value.as_str()),
            Some("1")
        );
    }

    #[test]
    fn filters_tasks_by_focused_today_boolean_query() {
        let tasks = vec![
            json!({ "id": "focused-bool", "status": "next", "isFocusedToday": true }),
            json!({ "id": "focused-number", "status": "next", "isFocusedToday": 1 }),
            json!({ "id": "not-focused-bool", "status": "next", "isFocusedToday": false }),
            json!({ "id": "not-focused-number", "status": "next", "isFocusedToday": 0 }),
            json!({ "id": "not-focused-missing", "status": "next" }),
        ];

        for raw in ["true", "1", " TRUE "] {
            let query = HashMap::from([("isFocusedToday".to_string(), raw.to_string())]);
            let filtered = filter_tasks(tasks.clone(), &query).unwrap();
            let ids = filtered
                .iter()
                .filter_map(|task| task.get("id").and_then(Value::as_str))
                .collect::<Vec<_>>();
            assert_eq!(ids, vec!["focused-bool", "focused-number"], "{raw}");
        }

        for raw in ["false", "0", " FALSE "] {
            let query = HashMap::from([("isFocusedToday".to_string(), raw.to_string())]);
            let filtered = filter_tasks(tasks.clone(), &query).unwrap();
            let ids = filtered
                .iter()
                .filter_map(|task| task.get("id").and_then(Value::as_str))
                .collect::<Vec<_>>();
            assert_eq!(
                ids,
                vec![
                    "not-focused-bool",
                    "not-focused-number",
                    "not-focused-missing"
                ],
                "{raw}"
            );
        }
    }

    #[test]
    fn rejects_invalid_focused_today_query_as_bad_request() {
        for raw in ["", "yes", "2"] {
            let query = HashMap::from([("isFocusedToday".to_string(), raw.to_string())]);
            let error = filter_tasks(Vec::new(), &query).unwrap_err();
            assert_eq!(error, "Invalid isFocusedToday");
            assert_eq!(api_error_response(error).status, 400, "{raw}");
        }
    }

    #[test]
    fn local_api_filter_tasks_matches_task_query_fixture() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-query.fixtures.json"
        ))
        .expect("valid task query fixture");
        let cases = cases.as_array().expect("fixture array");
        let mut ran = 0;

        for test_case in cases {
            let name = test_case
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unnamed task query case");
            let Some(rust_query) = test_case.get("rustQuery").and_then(Value::as_object) else {
                continue;
            };
            let tasks = test_case
                .get("tasks")
                .and_then(Value::as_array)
                .unwrap_or_else(|| panic!("missing tasks array for {name}"))
                .clone();
            let expected_ids: Vec<String> = test_case
                .get("expectedIds")
                .and_then(Value::as_array)
                .unwrap_or_else(|| panic!("missing expectedIds for {name}"))
                .iter()
                .filter_map(|value| value.as_str().map(str::to_string))
                .collect();
            let query: HashMap<String, String> = rust_query
                .iter()
                .filter_map(|(key, value)| value.as_str().map(|v| (key.clone(), v.to_string())))
                .collect();

            let filtered = filter_tasks(tasks, &query)
                .unwrap_or_else(|error| panic!("filter_tasks failed for {name}: {error}"));
            let mut ids: Vec<String> = filtered
                .iter()
                .filter_map(|task| task.get("id").and_then(Value::as_str).map(str::to_string))
                .collect();
            ids.sort();
            let mut expected_ids = expected_ids;
            expected_ids.sort();
            assert_eq!(ids, expected_ids, "{name}");
            ran += 1;
        }

        assert!(
            ran > 0,
            "expected at least one Rust-expressible fixture case"
        );
    }

    #[test]
    fn local_api_requires_bearer_token() {
        let mut headers = HashMap::new();
        headers.insert("authorization".to_string(), "Bearer secret".to_string());
        let authorized = ApiRequest {
            method: "GET".to_string(),
            path: "/tasks".to_string(),
            query: HashMap::new(),
            headers,
            body: Vec::new(),
        };
        let unauthorized = ApiRequest {
            method: "GET".to_string(),
            path: "/tasks".to_string(),
            query: HashMap::new(),
            headers: HashMap::new(),
            body: Vec::new(),
        };

        assert!(is_request_authorized(&authorized, "secret"));
        assert!(!is_request_authorized(&unauthorized, "secret"));
    }

    #[test]
    fn local_api_response_does_not_enable_wildcard_cors() {
        let response = ApiResponse::ok(json!({ "ok": true }));
        let raw = http_response(&response);

        assert!(!raw.contains("Access-Control-Allow-Origin"));
        assert!(!raw.contains("Access-Control-Allow-Methods"));
    }

    #[test]
    fn local_api_tasks_include_revision_metadata() {
        let mut body = Map::new();
        body.insert("input".to_string(), Value::String("Call Alice".to_string()));

        let task = create_task_from_body(&body, "device-a", &empty_local_api_data()).expect("task");

        assert_eq!(task.get("rev").and_then(|value| value.as_i64()), Some(1));
        assert_eq!(
            task.get("revBy").and_then(|value| value.as_str()),
            Some("device-a")
        );
    }

    #[test]
    fn local_api_patch_preserves_recurrence_series_identity() {
        let mut task = json!({
            "id": "weekly-occurrence",
            "title": "Timeblock",
            "status": "next",
            "recurrence": {
                "rule": "weekly",
                "strategy": "strict",
                "seriesId": "weekly-series"
            },
            "createdAt": "2026-06-01T00:00:00Z",
            "updatedAt": "2026-06-01T00:00:00Z",
            "rev": 1
        })
        .as_object()
        .expect("task object")
        .clone();
        let patch = json!({
            "recurrence": {
                "rule": "weekly",
                "strategy": "fluid"
            }
        });

        apply_task_patch(
            &mut task,
            patch.as_object().expect("patch object"),
            "device-a",
        )
        .expect("patch");

        assert_eq!(
            task.get("recurrence")
                .and_then(|value| value.get("seriesId"))
                .and_then(Value::as_str),
            Some("weekly-series")
        );

        let legacy_patch = json!({ "recurrence": "daily" });
        apply_task_patch(
            &mut task,
            legacy_patch.as_object().expect("patch object"),
            "device-a",
        )
        .expect("legacy patch");

        assert_eq!(
            task.get("recurrence"),
            Some(&json!({ "rule": "daily", "seriesId": "weekly-series" }))
        );
    }

    #[test]
    fn local_api_patch_route_rejects_a_section_from_another_project() {
        let mut data = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Organized", "status": "next",
                "projectId": "project-a", "sectionId": "section-a",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
            }],
            "projects": [
                { "id": "project-a", "title": "A", "status": "active" },
                { "id": "project-b", "title": "B", "status": "active" }
            ],
            "sections": [
                { "id": "section-a", "projectId": "project-a", "title": "A section" },
                { "id": "section-b", "projectId": "project-b", "title": "B section" }
            ],
            "areas": [{ "id": "area-a", "name": "Area" }],
            "settings": { "deviceId": "desktop-local-api" }
        });

        let error = patch_task_in_data(
            &mut data,
            "task-1",
            json!({ "projectId": "project-b", "sectionId": "section-a" })
                .as_object()
                .expect("patch object"),
        )
        .expect_err("a section cannot be persisted under another project");

        assert_eq!(
            error,
            "Invalid task sectionId: Section does not belong to project"
        );
        assert_eq!(data["tasks"][0]["projectId"], "project-a");
        assert_eq!(data["tasks"][0]["sectionId"], "section-a");
        assert_eq!(data["tasks"][0]["rev"], 1);
    }

    #[test]
    fn local_api_patch_route_normalizes_partial_container_moves() {
        let mut data = serde_json::json!({
            "tasks": [
                {
                    "id": "organized", "title": "Organized", "status": "next",
                    "projectId": "project-a", "sectionId": "section-a", "areaId": "area-a",
                    "order": 7, "orderNum": 7,
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                },
                {
                    "id": "uncontained", "title": "Uncontained", "status": "next",
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                }
            ],
            "projects": [
                { "id": "project-a", "title": "A", "status": "active" },
                { "id": "project-b", "title": "B", "status": "active" }
            ],
            "sections": [
                { "id": "section-a", "projectId": "project-a", "title": "A section" },
                { "id": "section-b", "projectId": "project-b", "title": "B section" }
            ],
            "areas": [{ "id": "area-a", "name": "Area" }],
            "settings": { "deviceId": "desktop-local-api" }
        });

        let moved = patch_task_in_data(
            &mut data,
            "organized",
            json!({ "projectId": "project-b" })
                .as_object()
                .expect("project patch"),
        )
        .expect("project move");
        assert_eq!(moved["projectId"], "project-b");
        assert!(moved.get("sectionId").is_none());
        assert!(moved.get("areaId").is_none());

        let sectioned = patch_task_in_data(
            &mut data,
            "uncontained",
            json!({ "sectionId": "section-b", "areaId": "area-a" })
                .as_object()
                .expect("section patch"),
        )
        .expect("section infers its owning project");
        assert_eq!(sectioned["projectId"], "project-b");
        assert_eq!(sectioned["sectionId"], "section-b");
        assert!(sectioned.get("areaId").is_none());

        let area_task = patch_task_in_data(
            &mut data,
            "organized",
            json!({ "projectId": null, "areaId": "area-a" })
                .as_object()
                .expect("area patch"),
        )
        .expect("area move");
        assert!(area_task.get("projectId").is_none());
        assert!(area_task.get("sectionId").is_none());
        assert_eq!(area_task["areaId"], "area-a");
        assert!(area_task.get("order").is_none());
        assert!(area_task.get("orderNum").is_none());
    }

    #[test]
    fn local_api_patch_route_preserves_implicit_archived_section_references() {
        let archived_at = "2026-09-01T00:00:00Z";
        let base = serde_json::json!({
            "tasks": [{
                "id": "task-1", "title": "Finished", "status": "done",
                "projectId": "project-1", "sectionId": "section-1",
                "completedAt": archived_at,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": archived_at, "updatedAt": archived_at
            }],
            "projects": [{
                "id": "project-1", "title": "Archived", "status": "archived"
            }],
            "sections": [{
                "id": "section-1", "projectId": "project-1", "title": "Archived section",
                "deletedAt": archived_at, "projectArchivedAt": archived_at
            }],
            "areas": [{ "id": "area-1", "name": "Area" }],
            "settings": { "deviceId": "desktop-local-api" }
        });

        let mut implicit = base.clone();
        let patched = patch_task_in_data(
            &mut implicit,
            "task-1",
            json!({ "areaId": "area-1" })
                .as_object()
                .expect("area patch"),
        )
        .expect("implicit archived section reference remains valid");
        assert_eq!(patched["projectId"], "project-1");
        assert_eq!(patched["sectionId"], "section-1");
        assert!(patched.get("areaId").is_none());

        let mut explicit = base;
        let original = explicit.clone();
        let error = patch_task_in_data(
            &mut explicit,
            "task-1",
            json!({ "sectionId": "section-1" })
                .as_object()
                .expect("section patch"),
        )
        .expect_err("deleted sections cannot be explicitly assigned");
        assert_eq!(error, "Invalid task sectionId: Section not found");
        assert_eq!(explicit, original, "rejection must be atomic");
    }

    #[test]
    fn local_api_patch_route_appends_project_moves_and_honors_explicit_order_aliases() {
        let mut data = serde_json::json!({
            "tasks": [
                {
                    "id": "implicit", "title": "Implicit", "status": "next",
                    "projectId": "project-a", "order": 7, "orderNum": 7,
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                },
                {
                    "id": "explicit-order", "title": "Explicit order", "status": "next",
                    "projectId": "project-a", "order": 8, "orderNum": 8,
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                },
                {
                    "id": "explicit-order-num", "title": "Explicit orderNum", "status": "next",
                    "projectId": "project-a", "order": 9, "orderNum": 9,
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                },
                {
                    "id": "destination-high", "title": "Destination", "status": "next",
                    "projectId": "project-b", "sectionId": "section-b",
                    "order": 5, "orderNum": 5,
                    "tags": [], "contexts": [], "rev": 1,
                    "createdAt": "2026-08-01T10:00:00Z", "updatedAt": "2026-08-01T10:00:00Z"
                }
            ],
            "projects": [
                { "id": "project-a", "title": "A", "status": "active" },
                { "id": "project-b", "title": "B", "status": "active" }
            ],
            "sections": [
                { "id": "section-b", "projectId": "project-b", "title": "B section" }
            ],
            "areas": [],
            "settings": { "deviceId": "desktop-local-api" }
        });

        let implicit = patch_task_in_data(
            &mut data,
            "implicit",
            json!({ "projectId": "project-b" })
                .as_object()
                .expect("implicit project patch"),
        )
        .expect("implicit project move");
        assert_eq!(implicit["order"], 6);
        assert_eq!(implicit["orderNum"], 6);

        let explicit_order = patch_task_in_data(
            &mut data,
            "explicit-order",
            json!({ "projectId": "project-b", "order": 3 })
                .as_object()
                .expect("explicit order patch"),
        )
        .expect("explicit order move");
        assert_eq!(explicit_order["order"], 3);
        assert_eq!(explicit_order["orderNum"], 3);

        let explicit_order_num = patch_task_in_data(
            &mut data,
            "explicit-order-num",
            json!({ "projectId": "project-b", "orderNum": 4 })
                .as_object()
                .expect("explicit orderNum patch"),
        )
        .expect("explicit orderNum move");
        assert_eq!(explicit_order_num["order"], 4);
        assert_eq!(explicit_order_num["orderNum"], 4);
    }

    #[test]
    fn local_api_due_date_patch_recomputes_relative_start() {
        let mut task = json!({
            "id": "task-1", "title": "Scheduled", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "dueDate": "2026-08-10", "startTime": "2026-08-08",
            "relativeStartOffset": { "amount": -2, "unit": "day" },
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        })
        .as_object()
        .expect("task object")
        .clone();

        apply_task_patch(
            &mut task,
            json!({ "dueDate": "2026-08-20" })
                .as_object()
                .expect("patch object"),
            "device-a",
        )
        .expect("due date patch");

        assert_eq!(task["startTime"], "2026-08-18");
        assert_eq!(
            task["relativeStartOffset"],
            json!({ "amount": -2, "unit": "day" })
        );
    }

    #[test]
    fn local_api_relative_start_uses_a_local_due_time() {
        let mut task = json!({
            "id": "task-1", "title": "Scheduled", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "dueDate": "2026-12-25T09:00",
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        })
        .as_object()
        .expect("task object")
        .clone();

        apply_task_patch(
            &mut task,
            json!({ "relativeStartOffset": { "amount": -1, "unit": "day" } })
                .as_object()
                .expect("patch object"),
            "device-a",
        )
        .expect("relative start patch");

        assert_eq!(task["startTime"], "2026-12-24T09:00");
        assert_eq!(
            task["relativeStartOffset"],
            json!({ "amount": -1, "unit": "day" })
        );
    }

    #[test]
    fn local_api_relative_start_refuses_a_due_date_it_cannot_read() {
        for due_date in ["2026-12-25 09:00", "2026-12-25T09:00+0200", "soon"] {
            let mut task = json!({
                "id": "task-1", "title": "Scheduled", "status": "next",
                "tags": [], "contexts": [], "rev": 1, "dueDate": due_date,
                "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
            })
            .as_object()
            .expect("task object")
            .clone();
            let original = task.clone();

            let error = apply_task_patch(
                &mut task,
                json!({ "relativeStartOffset": { "amount": -1, "unit": "day" } })
                    .as_object()
                    .expect("patch object"),
                "device-a",
            )
            .expect_err(due_date);

            assert_eq!(api_error_response(error).status, 409, "{due_date}");
            assert_eq!(task, original, "{due_date}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn local_api_relative_start_matches_core_in_isolated_timezone_processes() {
        const MARKER: &str = "MINDWTR_RELATIVE_START_TZ_CHILD";
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../packages/core/src/fixtures/relative-start-local-api-matrix.json"
        ))
        .expect("relative start cases");
        let Ok(time_zone) = std::env::var(MARKER) else {
            let time_zones = cases
                .iter()
                .filter_map(|case| case["timeZone"].as_str())
                .collect::<HashSet<_>>();
            assert_eq!(time_zones.len(), 2);
            for time_zone in time_zones {
                let status = std::process::Command::new(std::env::current_exe().expect("test binary"))
                    .arg("local_api::tests::local_api_relative_start_matches_core_in_isolated_timezone_processes")
                    .args(["--exact", "--nocapture"])
                    .env(MARKER, time_zone)
                    .env("TZ", time_zone)
                    .status()
                    .expect("child test process");
                assert!(status.success(), "{time_zone}");
            }
            return;
        };
        let differences = cases
            .iter()
            .filter(|case| case["timeZone"] == time_zone.as_str())
            .filter_map(|case| {
                let actual = compute_relative_start_time(
                    case["dueDate"].as_str().expect("due date"),
                    &case["offset"],
                );
                (actual != Ok(case["startTime"].as_str().map(str::to_string)))
                    .then(|| format!("{case} gave {actual:?}"))
            })
            .collect::<Vec<_>>();
        assert!(differences.is_empty(), "{}", differences.join("\n"));
    }

    #[test]
    fn local_api_manual_start_clears_relative_offset() {
        let mut task = json!({
            "id": "task-1", "title": "Scheduled", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "dueDate": "2026-08-20", "startTime": "2026-08-18",
            "relativeStartOffset": { "amount": -2, "unit": "day" },
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        })
        .as_object()
        .expect("task object")
        .clone();

        apply_task_patch(
            &mut task,
            json!({ "startTime": "2026-08-19" })
                .as_object()
                .expect("patch object"),
            "device-a",
        )
        .expect("manual start patch");

        assert_eq!(task["startTime"], "2026-08-19");
        assert!(!task.contains_key("relativeStartOffset"));

        apply_task_patch(
            &mut task,
            json!({ "relativeStartOffset": { "amount": -1, "unit": "hour" } })
                .as_object()
                .expect("patch object"),
            "device-a",
        )
        .expect("incompatible offset is cleared");
        assert!(!task.contains_key("relativeStartOffset"));
        assert_eq!(task["startTime"], "2026-08-19");
    }

    #[test]
    fn local_api_patch_rejects_unknown_and_managed_fields() {
        for patch in [
            json!({ "surprise": true }),
            json!({ "id": "replacement-id" }),
            json!({ "rev": 99 }),
        ] {
            let mut patch = patch.as_object().expect("patch object").clone();
            assert!(sanitize_task_patch_map(&mut patch).is_err());
        }
    }

    #[test]
    fn local_api_patch_rejects_null_or_invalid_required_fields() {
        for patch in [
            json!({ "title": null }),
            json!({ "title": "" }),
            json!({ "title": "x".repeat(MAX_TASK_TITLE_LENGTH + 1) }),
            json!({ "status": null }),
            json!({ "status": 1 }),
            json!({ "tags": null }),
            json!({ "tags": ["#valid", 2] }),
            json!({ "tags": ["   "] }),
            json!({ "tags": ["x".repeat(MAX_TASK_TOKEN_LENGTH + 1)] }),
            json!({ "contexts": "@home" }),
            json!({ "contexts": ["\t"] }),
            json!({ "isFocusedToday": null }),
            json!({ "showFutureRecurrence": null }),
            json!({ "suppressMindwtrReminders": null }),
        ] {
            let mut patch = patch.as_object().expect("patch object").clone();
            assert!(sanitize_task_patch_map(&mut patch).is_err(), "{patch:?}");
        }
    }

    #[test]
    fn local_api_patch_validates_optional_field_types() {
        for patch in [
            json!({ "isFocusedToday": "yes" }),
            json!({ "timeSpentMinutes": 1.5 }),
            json!({ "order": "first" }),
            json!({ "order": 2.5 }),
            json!({ "orderNum": -1.5 }),
            json!({ "boardOrder": 0.25 }),
            json!({ "focusOrder": 3.75 }),
            json!({ "checklist": {} }),
            json!({ "attachments": "file" }),
            json!({ "relativeStartOffset": [] }),
            json!({ "recurrence": [] }),
            json!({ "timeEstimate": "45min" }),
            json!({ "timeEstimate": "custom:" }),
            json!({ "timeEstimate": "custom:0" }),
            json!({ "timeEstimate": "custom:-1" }),
            json!({ "timeEstimate": "custom:NaN" }),
            json!({ "timeEstimate": "custom:inf" }),
            json!({ "checklist": [{ "title": "Missing id", "isCompleted": false }] }),
            json!({ "attachments": [{ "id": "attachment-1", "kind": "file" }] }),
            json!({ "recurrence": { "rule": "daily", "strategy": 1 } }),
        ] {
            let mut patch = patch.as_object().expect("patch object").clone();
            assert!(sanitize_task_patch_map(&mut patch).is_err(), "{patch:?}");
        }

        let mut valid = json!({
            "title": "Validated",
            "status": "next",
            "tags": [" #home ", "x".repeat(MAX_TASK_TOKEN_LENGTH)],
            "contexts": [" @desk "],
            "isFocusedToday": true,
            "timeSpentMinutes": 10,
            "order": 2.0,
            "orderNum": -1,
            "boardOrder": 0,
            "focusOrder": 3,
            "checklist": [{ "id": "item-1", "title": "Item" }],
            "attachments": [],
            "relativeStartOffset": { "amount": -1, "unit": "day" },
            "recurrence": { "rule": "daily" },
            "timeEstimate": "custom:42.5",
            "description": null
        })
        .as_object()
        .expect("patch object")
        .clone();
        sanitize_task_patch_map(&mut valid).expect("valid patch");
        assert_eq!(valid["tags"][0], "#home");
        assert_eq!(valid["contexts"][0], "@desk");
        assert_eq!(valid["checklist"][0]["isCompleted"], false);

        for estimate in ["5min", "4hr+", "custom:1", "custom:15"] {
            assert!(valid_time_estimate(&Value::String(estimate.to_string())));
        }
    }

    #[test]
    fn local_api_refuses_new_network_share_attachments_and_keeps_existing_ones() {
        let link = |id: &str, uri: &str, title: &str| {
            json!({
                "id": id, "kind": "link", "title": title, "uri": uri,
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": "2026-01-01T00:00:00.000Z"
            })
        };
        let share = "file://host/share/doc.txt";
        for uri in [
            share,
            r"\\host\share\doc.txt",
            "//host/share/doc.txt",
            "file:///%2fhost/share/doc.txt",
            " file://localhost//host/share ",
        ] {
            let body =
                json!({ "title": "Task", "props": { "attachments": [link("new", uri, "Doc")] } });
            assert!(
                create_task_from_body(body.as_object().unwrap(), "device-a", &json!({})).is_err(),
                "{uri}"
            );
        }
        let body = json!({ "title": "Task", "props": { "attachments": [link("new", "https://example.com/doc", "Doc")] } });
        assert!(create_task_from_body(body.as_object().unwrap(), "device-a", &json!({})).is_ok());

        let task = json!({
            "id": "task-1", "title": "Task", "status": "next",
            "attachments": [link("old", share, "Doc")]
        });
        let patch = |attachments: Value| {
            let mut task = task.as_object().unwrap().clone();
            apply_task_patch(
                &mut task,
                json!({ "attachments": attachments }).as_object().unwrap(),
                "device-a",
            )
            .map(|()| task)
        };
        assert!(patch(json!([
            link("old", share, "Doc"),
            link("new", share, "Doc")
        ]))
        .is_err());
        assert!(patch(json!([link("old", "file://host/share/other.txt", "Doc")])).is_err());
        let renamed = patch(json!([link("old", share, "Renamed")])).expect("existing link");
        assert_eq!(renamed["attachments"][0]["title"], "Renamed");
        let mut removed = link("old", share, "Doc");
        removed["deletedAt"] = json!("2026-01-02T00:00:00.000Z");
        assert!(patch(json!([removed])).is_ok());
    }

    #[test]
    fn local_api_valid_attachments_accepts_content_identity_fields() {
        let round_trip = json!([{
            "id": "attachment-1",
            "kind": "file",
            "title": "Report",
            "uri": "file:///report.pdf",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "cloudKey": "attachments/report.pdf",
            "fileHash": "hash",
            "localStatus": "available",
            "size": 4096,
            "contentRev": 3,
            "contentMtimeMs": 1750000000000_u64,
            "contentSize": 4096,
            "pendingContentUpload": true,
            "staleContentHash": "b".repeat(64),
        }]);
        assert!(valid_attachments(&round_trip));
        for (field, bad_value) in [
            ("pendingContentUpload", json!("yes")),
            ("staleContentHash", json!(7)),
        ] {
            let mut attachment = round_trip[0].clone();
            attachment[field] = bad_value.clone();
            assert!(
                !valid_attachments(&json!([attachment])),
                "{field} should reject {bad_value:?}"
            );
        }

        for field in ["contentRev", "contentMtimeMs", "contentSize"] {
            for bad_value in [json!("not-a-number"), json!(null), json!(-1)] {
                let mut attachment = json!({
                    "id": "attachment-1",
                    "kind": "file",
                    "title": "Report",
                    "uri": "file:///report.pdf",
                    "createdAt": "2026-01-01T00:00:00.000Z",
                    "updatedAt": "2026-01-01T00:00:00.000Z",
                });
                attachment[field] = bad_value.clone();
                let patch = json!([attachment]);
                assert!(
                    !valid_attachments(&patch),
                    "{field} should reject {bad_value:?}"
                );
            }
        }
    }

    #[test]
    fn local_api_valid_attachments_enforces_cloud_key_shape() {
        let with_cloud_key = |cloud_key: &str| {
            json!([{
                "id": "attachment-1",
                "kind": "file",
                "title": "Report",
                "uri": "file:///report.pdf",
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": "2026-01-01T00:00:00.000Z",
                "cloudKey": cloud_key,
            }])
        };

        for accepted in [
            "attachments/att-1.txt",
            "attachments/att-1",
            "attachments/a1.tar.gz",
            "cloudkit:ABC123",
        ] {
            assert!(
                valid_attachments(&with_cloud_key(accepted)),
                "{accepted} should be accepted"
            );
        }

        for rejected in [
            "../secret",
            "attachments/../../secret",
            "/etc/passwd",
            "attachments/secret\0.txt",
            "attachments/",
            "attachments/.hidden",
            "attachments/a/b.txt",
            "",
            "https://example.com/x",
        ] {
            assert!(
                !valid_attachments(&with_cloud_key(rejected)),
                "{rejected:?} should be rejected"
            );
        }
    }

    #[test]
    fn local_api_duplicate_attachment_resets_content_identity_fields() {
        let original = json!([{
            "id": "attachment-1",
            "kind": "file",
            "title": "Report",
            "uri": "file:///report.pdf",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
            "cloudKey": "attachments/report.pdf",
            "fileHash": "hash",
            "localStatus": "available",
            "contentRev": 3,
            "contentMtimeMs": 1750000000000_u64,
            "contentSize": 4096,
            "pendingContentUpload": true,
            "staleContentHash": "b".repeat(64),
        }]);
        let duplicated = duplicate_attachment_value(Some(&original), "2026-01-02T00:00:00.000Z")
            .expect("duplicated attachments");
        let copy = duplicated[0].as_object().expect("attachment object");
        assert_eq!(copy.get("uri"), Some(&json!("file:///report.pdf")));
        assert!(!copy.contains_key("cloudKey"));
        assert!(!copy.contains_key("fileHash"));
        assert!(!copy.contains_key("localStatus"));
        assert!(!copy.contains_key("contentRev"));
        assert!(!copy.contains_key("contentMtimeMs"));
        assert!(!copy.contains_key("contentSize"));
        assert!(!copy.contains_key("pendingContentUpload"));
        assert!(!copy.contains_key("staleContentHash"));
    }

    #[test]
    fn local_api_patch_rejects_terminal_status_targets() {
        let mut task = json!({
            "id": "task-1", "title": "Lifecycle", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-07-31T10:00:00Z", "updatedAt": "2026-07-31T10:00:00Z"
        })
        .as_object()
        .expect("task object")
        .clone();
        let original = task.clone();

        let error = apply_task_patch(
            &mut task,
            json!({ "status": "done" })
                .as_object()
                .expect("patch object"),
            "device-a",
        )
        .expect_err("terminal status changes require lifecycle actions");

        assert!(error.contains("/complete or /archive"));
        assert_eq!(task, original);
        assert_eq!(api_error_response(error).status, 400);
    }

    #[test]
    fn local_api_patch_validates_canonical_task_dates() {
        for patch in [
            json!({ "startTime": "2026-02-30" }),
            json!({ "dueDate": "2026-01-01T25:00:00Z" }),
            json!({ "reviewAt": "2026-01-01T12:00:00" }),
            json!({ "reviewAt": "tomorrow" }),
        ] {
            let mut patch = patch.as_object().expect("patch object").clone();
            assert!(sanitize_task_patch_map(&mut patch).is_err(), "{patch:?}");
        }

        let mut valid = json!({
            "startTime": "2024-02-29",
            "dueDate": "2026-01-01T12:34:56.123+02:30",
            "reviewAt": null
        })
        .as_object()
        .expect("patch object")
        .clone();
        sanitize_task_patch_map(&mut valid).expect("canonical dates");
    }

    #[test]
    fn local_api_patch_rejects_invalid_recurrence_until_and_rrule() {
        for recurrence in [
            json!({ "rule": "daily", "until": "2026-02-30" }),
            json!({ "rule": "daily", "until": "eventually" }),
            json!({ "rule": "daily", "rrule": "anything" }),
            json!({ "rule": "daily", "rrule": "FREQ=DAILY;BYHOUR=9" }),
            json!({ "rule": "daily", "rrule": "FREQ=DAILY;FREQ=DAILY" }),
            json!({ "rule": "daily", "rrule": "FREQ=DAILY;INTERVAL=0" }),
            json!({ "rule": "daily", "rrule": "FREQ=DAILY;UNTIL=20260230" }),
        ] {
            assert!(!valid_recurrence(&recurrence), "{recurrence:?}");
        }

        assert!(valid_recurrence(&json!({
            "rule": "daily",
            "until": "2026-12-31T23:59:59Z",
            "rrule": "FREQ=DAILY;UNTIL=20261231T235959Z"
        })));
    }

    #[test]
    fn local_api_patch_rejects_incompatible_recurrence_combinations() {
        for recurrence in [
            json!({ "rule": "weekly", "byMonthDay": [1] }),
            json!({ "rule": "weekly", "byDay": ["1MO"] }),
            json!({ "rule": "monthly", "byDay": ["MO"] }),
            json!({ "rule": "monthly", "byDay": ["1MO"], "byMonthDay": [1] }),
            json!({ "rule": "monthly", "weekStart": "MO" }),
            json!({ "rule": "daily", "byDay": ["MO"] }),
            json!({ "rule": "weekly", "rrule": "FREQ=DAILY" }),
            json!({ "rule": "weekly", "byDay": ["TU"], "rrule": "FREQ=WEEKLY;BYDAY=MO" }),
        ] {
            assert!(!valid_recurrence(&recurrence), "{recurrence:?}");
        }

        for recurrence in [
            json!({ "rule": "weekly", "byDay": ["MO", "WE"], "weekStart": "MO" }),
            json!({ "rule": "monthly", "byDay": ["-1FR"] }),
            json!({ "rule": "monthly", "byMonthDay": [1, 15] }),
            json!({
                "rule": "daily",
                "until": "2026-01-01T01:00:00+01:00",
                "rrule": "FREQ=DAILY;UNTIL=20260101T000000Z"
            }),
        ] {
            assert!(valid_recurrence(&recurrence), "{recurrence:?}");
        }
    }

    #[test]
    fn local_api_create_rejects_invalid_shapes_and_defaults_required_arrays() {
        let data = empty_local_api_data();
        for body in [
            json!({ "input": "Task", "props": "invalid" }),
            json!({ "input": "Task", "unexpected": true }),
            json!({ "input": "Task", "props": { "id": "managed" } }),
            json!({ "input": "Task", "props": { "title": "ignored" } }),
            json!({ "title": "x".repeat(MAX_TASK_TITLE_LENGTH + 1) }),
        ] {
            assert!(
                create_task_from_body(body.as_object().expect("body"), "device-a", &data).is_err(),
                "{body:?}"
            );
        }

        let task = create_task_from_body(
            json!({ "input": "Task", "props": { "description": null } })
                .as_object()
                .expect("body"),
            "device-a",
            &data,
        )
        .expect("valid task");
        assert_eq!(task.get("tags"), Some(&json!([])));
        assert_eq!(task.get("contexts"), Some(&json!([])));
        assert!(!task.contains_key("description"));

        let boundary_title = "x".repeat(MAX_TASK_TITLE_LENGTH);
        let task = create_task_from_body(
            json!({ "title": boundary_title })
                .as_object()
                .expect("body"),
            "device-a",
            &data,
        )
        .expect("maximum-length title");
        assert_eq!(task["title"].as_str(), Some(boundary_title.as_str()));
    }

    #[test]
    fn local_api_create_resolves_and_validates_container_hierarchy() {
        let data = json!({
            "tasks": [],
            "projects": [
                { "id": "project-1", "status": "active" },
                { "id": "project-2", "status": "active" }
            ],
            "sections": [
                { "id": "section-1", "projectId": "project-1" }
            ],
            "areas": [{ "id": "area-1" }],
            "settings": { "deviceId": "device-a" }
        });

        let task = create_task_from_body(
            json!({
                "input": "Section task",
                "props": { "sectionId": " section-1 ", "areaId": "area-1" }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &data,
        )
        .expect("valid section assignment");
        assert_eq!(task["projectId"], "project-1");
        assert_eq!(task["sectionId"], "section-1");
        assert!(!task.contains_key("areaId"));

        for props in [
            json!({ "projectId": "missing-project" }),
            json!({ "sectionId": "missing-section" }),
            json!({ "areaId": "missing-area" }),
            json!({ "projectId": "project-2", "sectionId": "section-1" }),
        ] {
            let body = json!({ "input": "Invalid container", "props": props });
            assert!(
                create_task_from_body(body.as_object().expect("body"), "device-a", &data).is_err(),
                "{body:?}"
            );
        }
    }

    #[test]
    fn local_api_create_promotes_implicit_inbox_with_start_but_honors_explicit_status() {
        let data = empty_local_api_data();
        let implicit = create_task_from_body(
            json!({ "input": "Scheduled", "props": { "startTime": "2026-08-01" } })
                .as_object()
                .expect("body"),
            "device-a",
            &data,
        )
        .expect("implicit status task");
        assert_eq!(implicit["status"], "next");

        let explicit = create_task_from_body(
            json!({
                "input": "Explicit inbox",
                "props": { "status": "inbox", "startTime": "2026-08-01" }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &data,
        )
        .expect("explicit status task");
        assert_eq!(explicit["status"], "inbox");
    }

    #[test]
    fn null_view_sections_patch_stores_an_empty_map_only_over_an_existing_map() {
        for (before, expected) in [
            (Some(json!({"someday": "books"})), Some(json!({}))),
            (Some(json!({})), Some(json!({}))),
            (None, None),
        ] {
            let mut task =
                json!({"id":"task", "status":"someday", "title":"Task", "tags":[], "contexts":[]})
                    .as_object()
                    .unwrap()
                    .clone();
            if let Some(before) = before {
                task.insert("viewSectionIds".to_string(), before);
            }
            apply_task_patch(
                &mut task,
                json!({"viewSectionIds": null}).as_object().unwrap(),
                "device-a",
            )
            .unwrap();
            assert_eq!(task.get("viewSectionIds").cloned(), expected);
        }
    }

    #[test]
    fn reference_advance_clear_preserves_absence_and_explicit_conversion() {
        let mut absent = json!({"status":"reference"}).as_object().unwrap().clone();
        normalize_created_reference_task(&mut absent);
        assert!(!absent.contains_key("dueReminderLeadMinutes"));
        let mut configured = json!({"status":"reference","dueReminderLeadMinutes":15})
            .as_object()
            .unwrap()
            .clone();
        normalize_created_reference_task(&mut configured);
        assert_eq!(configured["dueReminderLeadMinutes"], 0);
        for (before, expected) in [("reference", Value::Null), ("next", json!(0))] {
            let mut task =
                json!({"id":"task", "status":before, "title":"Task", "tags":[], "contexts":[]})
                    .as_object()
                    .unwrap()
                    .clone();
            apply_task_patch(
                &mut task,
                json!({"status":"reference","tags":["#changed"]})
                    .as_object()
                    .unwrap(),
                "device",
            )
            .unwrap();
            assert_eq!(
                task.get("dueReminderLeadMinutes").unwrap_or(&Value::Null),
                &expected
            );
        }
    }

    #[test]
    fn local_api_create_canonicalizes_reference_tasks() {
        let data = empty_local_api_data();
        let task = create_task_from_body(
            json!({
                "input": "Reference",
                "props": {
                    "status": "reference",
                    "startTime": "2026-08-01",
                    "dueDate": "2026-08-02",
                    "relativeStartOffset": { "amount": -1, "unit": "day" },
                    "reviewAt": "2026-08-03",
                    "recurrence": { "rule": "daily" },
                    "priority": "high",
                    "timeEstimate": "30min",
                    "suppressMindwtrReminders": true,
                    "repeatReminderMinutes": 15,
                    "showFutureRecurrence": true,
                    "isFocusedToday": true,
                    "focusOrder": 2,
                    "boardOrder": 4,
                    "pushCount": 3
                }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &data,
        )
        .expect("reference task");

        assert_eq!(task["status"], "reference");
        assert_eq!(task["isFocusedToday"], false);
        assert_eq!(task["pushCount"], 0);
        assert!(task.get("dueReminderLeadMinutes").is_none());
        for field in [
            "startTime",
            "dueDate",
            "relativeStartOffset",
            "reviewAt",
            "recurrence",
            "priority",
            "timeEstimate",
            "suppressMindwtrReminders",
            "repeatReminderMinutes",
            "showFutureRecurrence",
            "focusOrder",
            "boardOrder",
        ] {
            assert!(!task.contains_key(field), "{field}");
        }
    }

    #[test]
    fn local_api_create_applies_focus_eligibility_and_limit() {
        let eligible = create_task_from_body(
            json!({ "input": "Focus me", "props": { "isFocusedToday": true } })
                .as_object()
                .expect("body"),
            "device-a",
            &empty_local_api_data(),
        )
        .expect("eligible focus task");
        assert_eq!(eligible["status"], "next");
        assert_eq!(eligible["isFocusedToday"], true);

        let cap_full = json!({
            "tasks": [{
                "id": "focused",
                "status": "next",
                "isFocusedToday": true
            }],
            "projects": [],
            "sections": [],
            "areas": [],
            "settings": {
                "deviceId": "device-a",
                "gtd": { "focusTaskLimit": 1 }
            }
        });
        let refused = create_task_from_body(
            json!({
                "input": "Cap refused",
                "props": { "status": "inbox", "isFocusedToday": true }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &cap_full,
        )
        .expect("refused focus task remains valid");
        assert_eq!(refused["status"], "inbox");
        assert_eq!(refused["isFocusedToday"], false);
    }

    #[test]
    fn local_api_focus_uses_local_day_at_timezone_boundaries() {
        for (offset_hours, now, start, future) in [
            (9, "2026-10-11T23:00:00Z", "2026-10-12", false),
            (9, "2026-10-11T23:00:00Z", "2026-10-12T07:00+09:00", false),
            (9, "2026-10-11T23:00:00Z", "2026-10-11T23:30:00Z", false),
            (-4, "2026-10-12T01:00:00Z", "2026-10-12", true),
            (-4, "2026-10-12T01:00:00Z", "2026-10-12T07:00", true),
            (-4, "2026-10-12T01:00:00Z", "2026-10-12T01:30:00Z", false),
            (-4, "2026-10-12T01:00:00Z", "2026-10-12T07:00+09:00", false),
        ] {
            let offset = time::UtcOffset::from_hms(offset_hours, 0, 0).unwrap();
            let local_wall = |instant: OffsetDateTime| {
                let local = instant.to_offset(offset);
                Some(PrimitiveDateTime::new(local.date(), local.time()))
            };
            let instant = OffsetDateTime::parse(now, &Rfc3339).unwrap();
            let mut task = json!({
                "status": "next", "startTime": start, "isFocusedToday": true, "focusOrder": 1
            })
            .as_object()
            .unwrap()
            .clone();
            assert_eq!(
                local_api_task_is_future_start(&task, instant, &local_wall),
                future,
                "future-start mismatch: offset={offset_hours} now={now} start={start}"
            );
            assert_eq!(
                local_api_focused_task_count(
                    &json!({"tasks": [task.clone()]}),
                    instant,
                    &local_wall
                ),
                usize::from(!future),
                "Focus count mismatch: offset={offset_hours} now={now} start={start}"
            );
            let cap_full = json!({
                "tasks": [{"status": "next", "isFocusedToday": true}],
                "settings": {"gtd": {"focusTaskLimit": 1}}
            });
            normalize_created_task_focus(&mut task, &cap_full, now, &local_wall);
            assert_eq!(
                task["isFocusedToday"], future,
                "Focus cap mismatch: {start}"
            );
            assert_eq!(task.contains_key("focusOrder"), future);
        }

        let utc_unavailable = |_| None;
        let now = OffsetDateTime::parse("2026-10-12T01:00:00+09:00", &Rfc3339).unwrap();
        for start in ["2026-10-12", "2026-10-11T23:30:00-04:00"] {
            let task = json!({"startTime": start});
            assert!(local_api_task_is_future_start(
                task.as_object().unwrap(),
                now,
                &utc_unavailable
            ));
        }
    }

    #[test]
    fn local_api_star_on_a_repeating_task_before_its_due_date() {
        let body = json!({"input": "Chore", "props": {
            "status": "next", "dueDate": "9999-12-30", "recurrence": {"rule": "weekly"}, "isFocusedToday": true
        }});
        let data = |focused: usize| {
            json!({
                "tasks": [], "projects": [], "sections": [], "areas": [], "people": [],
                "settings": {"deviceId": "device-a", "gtd": {"focusTaskLimit": 1}},
                TASK_MUTATION_FOCUSED_COUNT_KEY: focused,
            })
        };
        for (focused, starred) in [(0, true), (1, false)] {
            let task = create_task_from_body(body.as_object().unwrap(), "device-a", &data(focused))
                .unwrap();
            assert_eq!(task["isFocusedToday"], starred);
        }

        for (due, patch, starred) in [
            ("2000-01-01", json!({"dueDate": "9999-12-30"}), false),
            ("9999-12-29", json!({"dueDate": "9999-12-30"}), true),
            ("2000-01-01", json!({"title": "Renamed"}), true),
        ] {
            let mut data = data(1);
            data["tasks"] = json!([{
                "id": "task", "title": "Chore", "status": "next", "dueDate": due, "focusOrder": 1,
                "recurrence": {"rule": "weekly"}, "isFocusedToday": true
            }]);
            let task = patch_task_in_data(&mut data, "task", patch.as_object().unwrap()).unwrap();
            assert_eq!(task["isFocusedToday"], starred, "{due} {patch}");
            assert_eq!(task.get("focusOrder").is_some(), starred, "{due} {patch}");
        }
    }

    #[test]
    fn local_api_create_queues_future_focus_without_consuming_limit() {
        let cap_full = json!({
            "tasks": [{
                "id": "focused",
                "status": "next",
                "isFocusedToday": true
            }],
            "projects": [],
            "sections": [],
            "areas": [],
            "settings": {
                "deviceId": "device-a",
                "gtd": { "focusTaskLimit": 1 }
            }
        });
        let future = create_task_from_body(
            json!({
                "input": "Future",
                "props": {
                    "status": "inbox",
                    "startTime": "9999-12-31",
                    "isFocusedToday": true
                }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &cap_full,
        )
        .expect("future task");
        assert_eq!(future["status"], "next");
        assert_eq!(future["isFocusedToday"], true);

        let queued_only = json!({
            "tasks": (0..3).map(|index| json!({
                "id": format!("queued-{index}"),
                "status": "next",
                "startTime": "9999-12-31",
                "isFocusedToday": true
            })).collect::<Vec<_>>(),
            "projects": [],
            "sections": [],
            "areas": [],
            "settings": {
                "deviceId": "device-a",
                "gtd": { "focusTaskLimit": 1 }
            }
        });
        let today = create_task_from_body(
            json!({ "input": "Today", "props": { "isFocusedToday": true } })
                .as_object()
                .expect("body"),
            "device-a",
            &queued_only,
        )
        .expect("today task");
        assert_eq!(today["status"], "next");
        assert_eq!(today["isFocusedToday"], true);
    }

    #[test]
    fn local_api_create_rejects_ineligible_focus_without_reclassifying() {
        let inactive_project = json!({
            "tasks": [],
            "projects": [{
                "id": "project-inactive",
                "status": "someday"
            }],
            "sections": [],
            "areas": [],
            "settings": { "deviceId": "device-a" }
        });
        let unavailable = create_task_from_body(
            json!({
                "input": "Unavailable project",
                "props": {
                    "status": "next",
                    "projectId": "project-inactive",
                    "isFocusedToday": true
                }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &inactive_project,
        )
        .expect("project task");
        assert_eq!(unavailable["status"], "next");
        assert_eq!(unavailable["isFocusedToday"], false);

        let sequential = json!({
            "tasks": [{
                "id": "first",
                "title": "First",
                "status": "next",
                "projectId": "project-1",
                "createdAt": "2020-01-01T00:00:00Z"
            }],
            "projects": [{
                "id": "project-1",
                "status": "active",
                "isSequential": true
            }],
            "sections": [],
            "areas": [],
            "settings": { "deviceId": "device-a" }
        });
        let blocked = create_task_from_body(
            json!({
                "input": "Later",
                "props": {
                    "status": "next",
                    "projectId": "project-1",
                    "isFocusedToday": true
                }
            })
            .as_object()
            .expect("body"),
            "device-a",
            &sequential,
        )
        .expect("sequential task");
        assert_eq!(blocked["status"], "next");
        assert_eq!(blocked["isFocusedToday"], false);
    }

    #[test]
    fn unsupported_local_api_fields_are_bad_requests() {
        assert_eq!(
            api_error_response("Unsupported task field: unknown".to_string()).status,
            400
        );
    }

    #[test]
    fn local_api_project_allowlist_matches_project_sync_schema() {
        const DELIBERATELY_DENIED: [&str; 5] = [
            "deletedAt",
            "purgedAt",
            "cancelledAt",
            "attachments",
            "areaTitle",
        ];

        const NOT_IMPLEMENTED: [&str; 9] = [
            "calendarReference",
            "tagIds",
            "taskSortBy",
            "isFocused",
            "supportNotes",
            "dueDate",
            "reviewAt",
            "startDate",
            "viewSectionIds",
        ];

        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/project-sync-schema.fixture.json"
        ))
        .expect("valid project schema fixture");
        let fixture = schema["fixture"].as_object().expect("fixture object");
        for field in schema["fields"].as_array().expect("schema fields") {
            let name = field["name"].as_str().expect("field name");
            let cloud_write = field["cloudWrite"].as_str().expect("cloud write mode");
            if !matches!(cloud_write, "create-patch" | "patch") {
                continue;
            }
            let patch = Map::from_iter([(
                name.to_string(),
                fixture
                    .get(name)
                    .cloned()
                    .expect("fixture covers every field"),
            )]);
            let expected = !DELIBERATELY_DENIED.contains(&name) && !NOT_IMPLEMENTED.contains(&name);
            let result = sanitize_project_fields(&patch, true);
            assert_eq!(
                result.is_ok(),
                expected,
                "Local API project write parity for {name}"
            );
            if !expected {
                let error = result.unwrap_err();
                assert!(
                    error.starts_with("Unsupported project field"),
                    "{name}: {error}"
                );
            }
        }
    }

    #[test]
    fn local_api_patch_allowlist_matches_task_sync_schema() {
        let schema: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/task-sync-schema.fixture.json"
        ))
        .expect("valid task schema fixture");
        let fixture = schema["fixture"].as_object().expect("fixture object");
        for field in schema["fields"].as_array().expect("schema fields") {
            let name = field["name"].as_str().expect("field name");
            let cloud_write = field["cloudWrite"].as_str().expect("cloud write mode");
            let mut patch = Map::from_iter([(
                name.to_string(),
                fixture
                    .get(name)
                    .cloned()
                    .expect("fixture covers every field"),
            )]);
            let writable = matches!(cloud_write, "create-patch" | "patch");
            assert_eq!(
                sanitize_task_patch_map(&mut patch).is_ok(),
                writable,
                "Local API write parity for {name}"
            );
        }
    }

    #[test]
    fn waiting_since_follows_the_waiting_status_through_local_api_writes() {
        let data = empty_local_api_data();
        let mut task = create_task_from_body(
            json!({ "input": "Contract from Ana", "props": { "status": "waiting" } })
                .as_object()
                .expect("body"),
            "device-a",
            &data,
        )
        .expect("waiting task");
        let stamped = task["waitingSince"].as_str().expect("stamped").to_string();
        assert!(valid_cancellation_timestamp(task.get("waitingSince")));
        assert_eq!(stamped, task["createdAt"].as_str().unwrap());

        task.insert(
            "waitingSince".to_string(),
            json!("2026-03-01T09:00:00.000Z"),
        );
        apply_task_patch(
            &mut task,
            json!({"title": "Signed contract from Ana"})
                .as_object()
                .unwrap(),
            "device-a",
        )
        .unwrap();
        assert_eq!(task["waitingSince"], "2026-03-01T09:00:00.000Z");

        apply_task_patch(
            &mut task,
            json!({"status": "next"}).as_object().unwrap(),
            "device-a",
        )
        .unwrap();
        assert!(!task.contains_key("waitingSince"));

        apply_task_patch(
            &mut task,
            json!({"status": "waiting"}).as_object().unwrap(),
            "device-a",
        )
        .unwrap();
        assert_eq!(task["waitingSince"], task["updatedAt"]);

        assert!(sanitize_task_patch_map(
            json!({"waitingSince": "2026-01-01T00:00:00Z"})
                .as_object_mut()
                .unwrap()
        )
        .is_err());

        task.insert(
            "recurrence".to_string(),
            json!({ "rule": "weekly", "seriesId": "waiting-series" }),
        );
        task.insert("dueDate".to_string(), json!("2026-09-07"));
        let since = task["waitingSince"].clone();
        let follow_up = apply_task_action(
            &mut task,
            "complete",
            "waiting",
            "2026-09-08T12:00:00.000Z",
            "device-a",
            &LiveContainers::default(),
        )
        .unwrap()
        .expect("weekly follow-up");
        assert_eq!(task["waitingSince"], since);
        assert_eq!(follow_up["status"], "waiting");
        assert_eq!(follow_up["waitingSince"], "2026-09-08T12:00:00.000Z");

        task.remove("recurrence");
        let id = task["id"].as_str().unwrap().to_string();
        let mut data = json!({"tasks": [task], "projects": [], "sections": [], "areas": []});
        reopen_task_in_data_at(&mut data, &id, "waiting", None, "2026-09-09T12:00:00.000Z")
            .unwrap();
        assert_eq!(data["tasks"][0]["waitingSince"], since);
    }

    #[test]
    fn cancellation_patch_preserves_history_and_stops_recurrence() {
        let mut task = json!({
            "id": "cancel-series", "title": "Weekly action", "status": "next",
            "description": "Keep this history", "isFocusedToday": true,
            "focusOrder": 2, "boardOrder": 4, "rev": 3,
            "recurrence": { "rule": "weekly", "seriesId": "cancel-series" }
        })
        .as_object()
        .unwrap()
        .clone();
        let patch = json!({"cancelledAt": "2026-09-07T12:00:00.000Z"});
        apply_task_patch(&mut task, patch.as_object().unwrap(), "device-a").unwrap();
        assert_eq!(task["status"], "archived");
        let archived_at = task["archivedAt"]
            .as_str()
            .expect("archive clock")
            .to_string();
        assert!(valid_cancellation_timestamp(task.get("archivedAt")));
        assert_eq!(task["cancelledAt"], "2026-09-07T12:00:00.000Z");
        assert_eq!(task["description"], "Keep this history");
        assert_eq!(task["recurrence"]["rule"], "weekly");
        assert_eq!(task["isFocusedToday"], false);
        assert!(!task.contains_key("completedAt"));
        assert!(!task.contains_key("focusOrder"));
        assert!(!task.contains_key("boardOrder"));
        assert_eq!(task["rev"], 4);

        apply_task_patch(
            &mut task,
            json!({"description": "Reason added"}).as_object().unwrap(),
            "device-a",
        )
        .unwrap();
        assert!(!task.contains_key("completedAt"));
        assert!(task.contains_key("cancelledAt"));
        assert_eq!(task["archivedAt"], archived_at);

        let follow_up = apply_task_action(
            &mut task,
            "complete",
            "archived",
            "2026-09-08T12:00:00.000Z",
            "device-a",
            &LiveContainers::default(),
        )
        .unwrap();
        assert!(follow_up.is_none());
        assert_eq!(task["status"], "done");
        assert!(!task.contains_key("cancelledAt"));
        assert!(!task.contains_key("archivedAt"));
        assert_eq!(task["completedAt"], "2026-09-08T12:00:00.000Z");
    }

    #[test]
    fn cancellation_creation_and_timestamp_validation() {
        let body = json!({"title": "Closed action", "props": {"cancelledAt": "2026-09-07T12:00:00.000Z", "isFocusedToday": true}});
        let task =
            create_task_from_body(body.as_object().unwrap(), "device-a", &json!({})).unwrap();
        assert_eq!(task["status"], "archived");
        assert!(valid_cancellation_timestamp(task.get("archivedAt")));
        assert_eq!(task["isFocusedToday"], false);
        assert!(!task.contains_key("completedAt"));
        for value in [
            json!("2026-09-07"),
            json!("tomorrow"),
            json!(42),
            json!("2026-02-30T12:00:00Z"),
        ] {
            let mut patch = Map::from_iter([("cancelledAt".to_string(), value)]);
            assert!(sanitize_task_patch_map(&mut patch).is_err());
        }
        let mut backdated =
            Map::from_iter([("archivedAt".to_string(), json!("2000-01-01T00:00:00Z"))]);
        assert!(sanitize_task_patch_map(&mut backdated).is_err());
    }

    #[test]
    fn local_api_archive_clock_reenters_and_rejects_project_backdating() {
        let mut task = json!({"id":"task", "title":"Task", "status":"next", "rev":1})
            .as_object()
            .unwrap()
            .clone();
        apply_task_action(
            &mut task,
            "archive",
            "next",
            "2026-09-01T00:00:00Z",
            "device-a",
            &LiveContainers::default(),
        )
        .unwrap();
        assert_eq!(task["archivedAt"], "2026-09-01T00:00:00Z");
        apply_task_action(
            &mut task,
            "complete",
            "archived",
            "2026-09-02T00:00:00Z",
            "device-a",
            &LiveContainers::default(),
        )
        .unwrap();
        assert!(task.get("archivedAt").is_none());
        apply_task_action(
            &mut task,
            "archive",
            "done",
            "2026-09-03T00:00:00Z",
            "device-a",
            &LiveContainers::default(),
        )
        .unwrap();
        assert_eq!(task["archivedAt"], "2026-09-03T00:00:00Z");

        let mut data = json!({"tasks":[], "projects":[], "sections":[], "areas":[], "settings":{"deviceId":"device-a"}});
        let project = create_project_from_body(
            json!({"title":"Archive","props":{"status":"archived"}})
                .as_object()
                .unwrap(),
            &data,
        )
        .unwrap();
        assert_eq!(project["status"], "archived");
        assert!(valid_cancellation_timestamp(project.get("archivedAt")));
        data["projects"] = json!([project]);
        let id = data["projects"][0]["id"].as_str().unwrap().to_string();
        assert!(patch_project_in_data(
            &mut data,
            &id,
            json!({"archivedAt":"2000-01-01T00:00:00Z"})
                .as_object()
                .unwrap()
        )
        .is_err());
        data["projects"][0]["archivedAt"] = json!("2026-09-01T00:00:00Z");
        let old_clock = data["projects"][0]["archivedAt"].clone();
        patch_project_in_data(
            &mut data,
            &id,
            json!({"status":"active"}).as_object().unwrap(),
        )
        .unwrap();
        assert!(data["projects"][0].get("archivedAt").is_none());
        patch_project_in_data(
            &mut data,
            &id,
            json!({"status":"archived"}).as_object().unwrap(),
        )
        .unwrap();
        assert!(valid_cancellation_timestamp(
            data["projects"][0].get("archivedAt")
        ));
        assert_ne!(data["projects"][0]["archivedAt"], old_clock);
    }

    #[test]
    fn task_patch_drops_malformed_existing_cancellation_timestamp() {
        let mut task = json!({
            "id": "cancelled-task", "title": "Closed action", "status": "archived",
            "cancelledAt": "2026-02-30T12:00:00Z",
            "completedAt": "2026-02-28T12:00:00Z", "rev": 3
        })
        .as_object()
        .expect("task object")
        .clone();

        apply_task_patch(
            &mut task,
            json!({ "description": "Keep the completion" })
                .as_object()
                .expect("task patch"),
            "device-a",
        )
        .expect("patch succeeds");

        assert!(!task.contains_key("cancelledAt"));
        assert_eq!(task["completedAt"], "2026-02-28T12:00:00Z");
    }

    #[test]
    fn task_restore_refuses_a_purged_task_and_leaves_it_untouched() {
        let mut task = json!({
            "id": "purged-task", "title": "", "status": "inbox", "rev": 4,
            "deletedAt": "2026-09-01T00:00:00Z", "purgedAt": "2026-09-01T00:00:00Z"
        })
        .as_object()
        .expect("task object")
        .clone();
        let before = task.clone();

        let error = apply_task_action(
            &mut task,
            "restore",
            "inbox",
            "2026-09-08T12:00:00Z",
            "device-a",
            &LiveContainers::default(),
        )
        .expect_err("purged task restore is refused");

        assert_eq!(
            error,
            "Task status conflict: purged task cannot be restored"
        );
        assert_eq!(task, before);
        assert_eq!(api_error_response(error).status, 409);
    }

    #[test]
    fn local_api_project_delete_or_restore_matches_core_fixture() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/recurrence-local-api-parity.fixtures.json"
        ))
        .expect("valid recurrence parity fixture");
        let cases = cases.as_array().expect("fixture array");

        for test_case in cases {
            if test_case.get("kind").and_then(Value::as_str) != Some("project-action") {
                continue;
            }
            let name = test_case
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unnamed project action parity case");
            let mut data = test_case
                .get("data")
                .cloned()
                .unwrap_or_else(|| panic!("missing data for {name}"));
            let before = data.clone();
            let project_id = test_case
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing projectId for {name}"));
            let restore = match test_case.get("action").and_then(Value::as_str) {
                Some("restore") => true,
                Some("delete") => false,
                other => panic!("{name}: unsupported project action {other:?}"),
            };
            let now = test_case
                .get("now")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing now for {name}"));
            let device_id = test_case
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing deviceId for {name}"));

            let outcome =
                apply_project_delete_or_restore_at(&mut data, project_id, restore, now, device_id);

            if test_case.get("expectRefusal").and_then(Value::as_bool) == Some(true) {
                let error = outcome.expect_err(name);
                assert_eq!(
                    error, "Project update conflict: purged project cannot be changed",
                    "{name}"
                );
                assert_eq!(data, before, "{name}: refused action must not write");
                continue;
            }

            let changed = outcome.unwrap_or_else(|error| panic!("{name}: {error}"));
            let expected = test_case
                .get("expected")
                .cloned()
                .unwrap_or_else(|| json!({}));
            for (key, rows) in [
                ("projects", &changed.projects),
                ("sections", &changed.sections),
                ("tasks", &changed.tasks),
            ] {
                let expected_rows = expected.get(key).cloned().unwrap_or_else(|| json!([]));
                assert_eq!(
                    Value::Array(rows.clone()),
                    expected_rows,
                    "{name}: changed {key} mismatch"
                );
            }
        }
    }

    fn comparable_local_api_recurring_task(task: Option<Map<String, Value>>) -> Value {
        let Some(mut task) = task else {
            return Value::Null;
        };

        task.remove("id");
        Value::Object(task)
    }

    #[test]
    fn local_api_recurring_task_matches_core_golden_fixture() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/recurrence-local-api-parity.fixtures.json"
        ))
        .expect("valid recurrence parity fixture");
        let cases = cases.as_array().expect("fixture array");

        for test_case in cases {
            if test_case
                .get("kind")
                .and_then(Value::as_str)
                .is_some_and(|kind| kind != "recurrence")
            {
                continue;
            }
            let name = test_case
                .get("name")
                .and_then(|value| value.as_str())
                .unwrap_or("unnamed recurrence parity case");
            let task = test_case
                .get("task")
                .and_then(|value| value.as_object())
                .unwrap_or_else(|| panic!("missing task object for {name}"));
            let completed_at = test_case
                .get("completedAt")
                .and_then(|value| value.as_str())
                .unwrap_or_else(|| panic!("missing completedAt for {name}"));
            let previous_status = test_case
                .get("previousStatus")
                .and_then(|value| value.as_str())
                .unwrap_or_else(|| panic!("missing previousStatus for {name}"));

            let expected = test_case
                .get("localApiExpected")
                .or_else(|| test_case.get("expected"))
                .unwrap_or_else(|| panic!("missing expected snapshot for {name}"));

            let actual = comparable_local_api_recurring_task(
                create_next_recurring_task_for_local_api(task, completed_at, previous_status)
                    .ok()
                    .flatten(),
            );
            assert_eq!(&actual, expected, "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn local_api_recurrence_matches_core_matrix_or_refuses_in_each_time_zone() {
        const MARKER: &str = "MINDWTR_RECURRENCE_MATRIX_TZ_CHILD";
        let rows: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../packages/core/src/fixtures/recurrence-local-api-matrix.json"
        ))
        .expect("valid recurrence matrix fixture");
        let Ok(zone) = std::env::var(MARKER) else {
            let mut zones: Vec<(&str, &str)> = rows
                .iter()
                .map(|row| {
                    (
                        row["timeZone"].as_str().unwrap(),
                        row["posixTimeZone"].as_str().unwrap(),
                    )
                })
                .collect();
            zones.dedup();
            assert_eq!(zones.len(), 3);
            for (zone, posix) in zones {
                let status = std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "local_api::tests::local_api_recurrence_matches_core_matrix_or_refuses_in_each_time_zone",
                        "--exact",
                        "--nocapture",
                    ])
                    .env(MARKER, zone)
                    .env("TZ", posix)
                    .status()
                    .unwrap();
                assert!(status.success(), "{zone}");
            }
            return;
        };
        let mut failures = Vec::new();
        for row in rows.iter().filter(|row| row["timeZone"] == zone.as_str()) {
            let name = row["name"].as_str().unwrap();
            let task = row["task"].as_object().unwrap();
            let completed_at = row["completedAt"].as_str().unwrap();
            let previous_status = row["previousStatus"].as_str().unwrap();
            let refused = recurrence_completion_refusal(
                &json!({ "tasks": [task] }),
                task["id"].as_str().unwrap(),
                completed_at,
            )
            .is_some();
            let actual = comparable_local_api_recurring_task(
                create_next_recurring_task_for_local_api(task, completed_at, previous_status)
                    .ok()
                    .flatten(),
            );
            match row["localApi"].as_str() {
                Some("refuse") if !refused => {
                    failures.push(format!("{name}: expected a refusal, got {actual}"))
                }
                Some("refuse") => {}
                _ if refused => failures.push(format!("{name}: refused a case core computes")),
                _ if actual != row["expected"] => {
                    failures.push(format!("{name}: expected {} got {actual}", row["expected"]))
                }
                _ => {}
            }
        }
        assert!(failures.is_empty(), "{zone}:\n{}", failures.join("\n"));
    }

    #[test]
    fn local_api_recurrence_refusal_writes_nothing_and_an_ended_series_is_not_refused() {
        let completed = "2026-08-13T12:00:00.000Z";
        let base = json!({ "id": "late-start", "title": "Recurring", "status": "next",
            "startTime": "2000-01-01", "recurrence": { "rule": "weekly", "byDay": ["MO"] },
            "tags": [], "contexts": [] });
        let mut data = json!({ "tasks": [base.clone()] });
        let before = data.clone();
        let result = mutate_task_operation(
            &mut data,
            &LocalOperation::TaskAction {
                id: "late-start".to_string(),
                action: "complete".to_string(),
                condition: None,
            },
        );
        assert_eq!(result.unwrap_err(), RECURRENCE_REQUIRES_APP);
        assert_eq!(data, before);
        let patch = json!({ "status": "done" });
        assert!(patch_task_in_data(&mut data, "late-start", patch.as_object().unwrap()).is_err());
        assert_eq!(data, before);

        let mut task = base.as_object().unwrap().clone();
        task.insert("recurrence".into(), json!({ "rule": "daily", "count": 1 }));
        assert!(matches!(
            create_next_recurring_task_for_local_api(&task, completed, "next"),
            Ok(None)
        ));
        assert!(recurrence_completion_refusal(
            &json!({ "tasks": [task] }),
            "late-start",
            completed
        )
        .is_none());
    }

    #[test]
    fn local_api_recurrence_refuses_a_malformed_or_out_of_range_stored_date_without_panicking() {
        let completed = "2026-12-19T12:00:00.000Z";
        let cases = [
            json!({ "dueDate": "2026-12-19T09:0é:00", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "2026-12-19T0é:00", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "202é-12-19T09:00", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "2026-1é-1", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "2026-12-19T09:00", "recurrence": { "rule": "daily", "until": "2026-1é-3" } }),
            json!({ "dueDate": "9999-12-31T23:30:00.000Z", "recurrence": { "rule": "daily", "strategy": "fluid" } }),
            json!({ "dueDate": "0001-01-01", "startTime": "9999-12-31", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "9999-12-31T23:30:00-05:00", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "2026-+1-+5", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "+026-12-19", "recurrence": { "rule": "daily" } }),
            json!({ "dueDate": "2026-12-19", "recurrence": { "rule": "daily", "until": "2026-+1-+5" } }),
            json!({ "dueDate": "2026-12-19", "recurrence": { "rule": "daily", "completedOccurrences": i64::MAX } }),
            json!({ "dueDate": "2026-12-19", "recurrence": { "rule": "daily", "count": 5, "completedOccurrences": i64::MAX } }),
        ];
        for case in cases {
            let mut task = json!({ "id": "stored", "title": "Recurring", "status": "next",
                "tags": [], "contexts": [] });
            task.as_object_mut()
                .unwrap()
                .extend(case.as_object().unwrap().clone());
            let mut data = json!({ "tasks": [task] });
            let before = data.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                mutate_task_operation(
                    &mut data,
                    &LocalOperation::TaskAction {
                        id: "stored".to_string(),
                        action: "complete".to_string(),
                        condition: None,
                    },
                )
                .map(|_| ())
            }));
            assert!(result.is_ok(), "{case} panicked");
            assert_eq!(
                result.unwrap().unwrap_err(),
                RECURRENCE_REQUIRES_APP,
                "{case}"
            );
            assert_eq!(data, before, "{case}");
            assert!(
                recurrence_completion_refusal(&before, "stored", completed).is_some(),
                "{case}"
            );
        }
    }

    #[test]
    fn local_api_recurring_checklist_progress_is_independent_and_list_mode_resets() {
        for mode in ["task", "list"] {
            let task = json!({
                "id": "routine", "title": "Routine", "status": "next", "taskMode": mode,
                "dueDate": "2026-10-18", "recurrence": { "rule": "weekly", "preserveChecklistOnRepeat": true },
                "checklist": [{ "id": "a", "title": "First", "isCompleted": true },
                    { "id": "b", "title": "Second", "isCompleted": false }]
            });
            let next = create_next_recurring_task_for_local_api(
                task.as_object().unwrap(),
                "2026-10-18T12:00:00Z",
                "next",
            )
            .unwrap()
            .unwrap();
            assert_eq!(next["recurrence"]["preserveChecklistOnRepeat"], true);
            assert_eq!(next["checklist"][0]["isCompleted"], mode == "task");
            assert_eq!(next["checklist"][1]["isCompleted"], false);
            assert_ne!(next["checklist"][0]["id"], "a");
            let third =
                create_next_recurring_task_for_local_api(&next, "2026-10-25T12:00:00Z", "next")
                    .unwrap()
                    .unwrap();
            assert_eq!(third["checklist"][0]["isCompleted"], mode == "task");
            assert_ne!(third["checklist"][0]["id"], next["checklist"][0]["id"]);
            assert_eq!(task["checklist"][0]["isCompleted"], true);
        }
    }

    #[test]
    fn local_api_complete_creates_next_recurring_task_payload() {
        let task = json!({
            "id": "task-1",
            "title": "Water plants",
            "status": "next",
            "dueDate": "2026-06-14",
            "recurrence": { "rule": "daily", "count": 3, "completedOccurrences": 0 },
            "tags": ["#home"],
            "contexts": ["@home"],
            "checklist": [
                { "id": "item-1", "title": "Kitchen", "isCompleted": true }
            ],
            "createdAt": "2026-06-01T00:00:00Z",
            "updatedAt": "2026-06-01T00:00:00Z"
        });
        let next = create_next_recurring_task_for_local_api(
            task.as_object().expect("task object"),
            "2026-06-14T12:00:00Z",
            "next",
        )
        .expect("supported recurrence")
        .expect("next recurring task");

        assert_ne!(
            next.get("id").and_then(|value| value.as_str()),
            Some("task-1")
        );
        assert_eq!(
            next.get("status").and_then(|value| value.as_str()),
            Some("next")
        );
        assert_eq!(
            next.get("dueDate").and_then(|value| value.as_str()),
            Some("2026-06-15")
        );
        assert_eq!(
            next.get("recurrence")
                .and_then(|value| value.get("completedOccurrences"))
                .and_then(|value| value.as_i64()),
            Some(1)
        );
        assert_eq!(
            next.get("recurrence")
                .and_then(|value| value.get("seriesId"))
                .and_then(|value| value.as_str()),
            Some("task-1")
        );
        let checklist = next
            .get("checklist")
            .and_then(|value| value.as_array())
            .expect("checklist");
        assert_eq!(
            checklist[0]
                .get("isCompleted")
                .and_then(|value| value.as_bool()),
            Some(false)
        );
        assert_ne!(
            checklist[0].get("id").and_then(|value| value.as_str()),
            Some("item-1")
        );
    }

    #[test]
    fn local_api_complete_does_not_repeat_done_recurring_tasks() {
        assert!(should_create_recurring_follow_up("complete", "next"));

        assert!(!should_create_recurring_follow_up("complete", "archived"));
        assert!(!should_create_recurring_follow_up("complete", "done"));
        assert!(!should_create_recurring_follow_up("archive", "next"));
    }

    #[test]
    fn local_api_recurring_task_stops_when_count_is_exhausted() {
        let task = json!({
            "id": "task-1",
            "title": "Water plants",
            "status": "next",
            "dueDate": "2026-06-14",
            "recurrence": { "rule": "daily", "count": 1, "completedOccurrences": 0 },
            "tags": [],
            "contexts": []
        });

        assert!(matches!(
            create_next_recurring_task_for_local_api(
                task.as_object().expect("task object"),
                "2026-06-14T12:00:00Z",
                "next",
            ),
            Ok(None)
        ));
    }

    #[test]
    fn local_api_complete_does_not_refuse_archived_correction_even_with_complex_recurrence() {
        let data = json!({
            "tasks": [{
                "id": "byday-archived",
                "title": "Standup",
                "status": "archived",
                "completedAt": "2026-07-01T00:00:00.000Z",
                "recurrence": { "rule": "weekly", "byDay": ["MO", "WE", "FR"] }
            }]
        });
        assert!(
            recurrence_completion_refusal(&data, "byday-archived", "2026-07-20T12:00:00.000Z")
                .is_none()
        );
    }

    #[test]
    fn local_api_action_fixture_matches_pinned_case_roster() {
        const PINNED_ACTION_CASE_NAMES: &[&str] = &[
            "complete a non-recurring task",
            "complete a recurring task creates a follow-up with rev/revBy stamped",
            "completing an archived task is a correction, not a new completion",
            "archive a task",
            "restore drops a dangling projectId and sectionId but keeps a live areaId",
            "complete refuses recurrence the local API engine cannot compute (409)",
            "completing an already-done task is a full no-op",
            "complete refuses recurrence with a relativeStartOffset the local API can't recompute (409)",
            "restore: section adopts its project and clears area",
            "restore: section dropped when it belongs to another project",
            "restore: area dropped when project set",
        ];

        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/recurrence-local-api-parity.fixtures.json"
        ))
        .expect("valid recurrence parity fixture");
        let cases = cases.as_array().expect("fixture array");

        let mut actual_names: Vec<&str> = cases
            .iter()
            .filter(|case| case.get("kind").and_then(Value::as_str) == Some("action"))
            .map(|case| {
                case.get("name")
                    .and_then(Value::as_str)
                    .expect("action case name")
            })
            .collect();
        actual_names.sort_unstable();
        let mut expected_names = PINNED_ACTION_CASE_NAMES.to_vec();
        expected_names.sort_unstable();

        assert_eq!(actual_names, expected_names);
    }

    #[test]
    fn local_api_apply_task_action_matches_core_write_path_fixture() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/recurrence-local-api-parity.fixtures.json"
        ))
        .expect("valid recurrence parity fixture");
        let cases = cases.as_array().expect("fixture array");

        for test_case in cases {
            if test_case.get("kind").and_then(Value::as_str) != Some("action") {
                continue;
            }
            let name = test_case
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("unnamed action parity case");

            if test_case.get("expectRefusal").and_then(Value::as_bool) == Some(true) {
                let task = test_case.get("task").cloned().unwrap_or(Value::Null);
                let task_id = task
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let data = json!({ "tasks": [task] });
                let refusal =
                    recurrence_completion_refusal(&data, &task_id, "2026-07-20T12:00:00.000Z")
                        .unwrap_or_else(|| panic!("{name}: expected a 409 refusal"));
                assert_eq!(refusal.status, 409, "{name}");
                assert_eq!(
                    refusal.body.get("code").and_then(Value::as_str),
                    Some("recurrence_requires_app"),
                    "{name}"
                );
                continue;
            }

            let action = test_case
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing action for {name}"));
            let previous_status = test_case
                .get("previousStatus")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing previousStatus for {name}"));
            let now = test_case
                .get("now")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing now for {name}"));
            let device_id = test_case
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("missing deviceId for {name}"));
            let mut task = test_case
                .get("task")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_else(|| panic!("missing task for {name}"));
            let containers_data = test_case
                .get("containers")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let live_containers = LiveContainers::from_data(&containers_data);

            let expected_task = test_case
                .get("expectedTask")
                .cloned()
                .unwrap_or_else(|| panic!("missing expectedTask for {name}"));
            let expected_follow_up = test_case
                .get("expectedFollowUp")
                .cloned()
                .unwrap_or(Value::Null);

            let follow_up = apply_task_action(
                &mut task,
                action,
                previous_status,
                now,
                device_id,
                &live_containers,
            )
            .unwrap_or_else(|error| panic!("{name}: apply_task_action failed: {error}"));

            assert_eq!(Value::Object(task), expected_task, "{name}: task mismatch");

            match follow_up {
                Some(mut next_task) => {
                    next_task.remove("id");
                    assert_eq!(
                        Value::Object(next_task),
                        expected_follow_up,
                        "{name}: follow-up mismatch"
                    );
                }
                None => {
                    assert_eq!(
                        Value::Null,
                        expected_follow_up,
                        "{name}: expected no follow-up"
                    );
                }
            }
        }
    }

    #[test]
    fn local_api_project_creation_matches_core_factory_defaults() {
        let mut data = json!({
            "tasks": [],
            "projects": [],
            "sections": [],
            "areas": [{ "id": "area-1", "name": " Work ", "deletedAt": null }],
            "people": [],
            "settings": {
                "deviceId": "device-project",
                "gtd": { "defaultProjectFlowMode": "sequential" }
            }
        });
        data[PROJECT_MUTATION_NEXT_ORDER_KEY] = json!(4.5);
        let body = json!({
            "title": "  Launch  ",
            "props": { "areaId": " area-1 ", "sequentialScope": "section" }
        });

        let project = create_project_from_body(body.as_object().unwrap(), &data)
            .expect("valid project creation");

        assert_eq!(project["title"], "Launch");
        assert_eq!(project["status"], "active");
        assert_eq!(project["color"], DEFAULT_PROJECT_COLOR);
        assert_eq!(project["order"], 4.5);
        assert_eq!(project["tagIds"], json!([]));
        assert_eq!(project["isSequential"], true);
        assert_eq!(project["sequentialScope"], "section");
        assert_eq!(project["isFocused"], false);
        assert_eq!(project["areaId"], "area-1");
        assert_eq!(project["areaTitle"], "Work");
        assert_eq!(project["rev"], 1);
        assert_eq!(project["revBy"], "local-api:device-project");
        assert!(project["id"].as_str().is_some_and(|id| !id.is_empty()));
        assert!(project["createdAt"].is_string());
        assert_eq!(project["createdAt"], project["updatedAt"]);
    }

    #[test]
    fn local_api_project_color_override_uses_explicit_presence() {
        let mut data = json!({"tasks": [], "projects": [], "sections": [], "people": [],
            "areas": [{"id": "a", "name": "Area", "color": "#3b82f6"}],
            "settings": {"deviceId": "writer"}});
        let created = create_project_from_body(
            json!({"title": "Project", "props": {
                "areaId": "a", "colorOverride": "#3b82f6"
            }})
            .as_object()
            .unwrap(),
            &data,
        )
        .unwrap();
        let id = created["id"].as_str().unwrap().to_string();
        data["projects"] = json!([created]);
        let (renamed, _, _) = patch_project_in_data(
            &mut data,
            &id,
            json!({"title": "Renamed"}).as_object().unwrap(),
        )
        .unwrap();
        assert_eq!(renamed["colorOverride"], "#3b82f6");
        let (moved, _, _) =
            patch_project_in_data(&mut data, &id, json!({"areaId": null}).as_object().unwrap())
                .unwrap();
        assert_eq!(moved["colorOverride"], "#3b82f6");
        assert_eq!(moved["color"], "#3b82f6");
        let (reset, _, _) = patch_project_in_data(
            &mut data,
            &id,
            json!({"colorOverride": null}).as_object().unwrap(),
        )
        .unwrap();
        assert!(reset["colorOverride"].is_null());
        assert_eq!(reset["color"], DEFAULT_PROJECT_COLOR);
        for invalid in [json!(false), json!("#fff"), json!("#12345678"), json!("")] {
            assert!(sanitize_project_fields(
                json!({"colorOverride": invalid}).as_object().unwrap(),
                true
            )
            .is_err());
        }
    }

    #[test]
    fn local_api_project_color_override_restore_detaches_stale_area() {
        for color_override in [Value::Null, json!("#123456")] {
            let mut data = json!({"tasks": [], "sections": [], "areas": [], "settings": {},
                "projects": [{"id": "p", "title": "Project", "status": "active", "color": "#123456",
                    "colorOverride": color_override, "areaId": "gone", "areaTitle": "Gone",
                    "order": 0, "tagIds": [], "rev": 1, "createdAt": "2026-10-01T00:00:00Z",
                    "updatedAt": "2026-10-02T00:00:00Z", "deletedAt": "2026-10-02T00:00:00Z"}]});
            apply_project_delete_or_restore(&mut data, "p", true).unwrap();
            let restored = &data["projects"][0];
            assert!(restored.get("areaId").is_none());
            assert_eq!(
                restored["color"],
                color_override.as_str().unwrap_or(DEFAULT_PROJECT_COLOR)
            );
        }
    }

    #[test]
    fn local_api_project_validation_is_strict_and_atomic() {
        let mut data = json!({
            "tasks": [], "sections": [], "areas": [], "people": [],
            "projects": [{
                "id": "project-1", "title": "Original", "status": "active",
                "color": "#000", "order": 0, "tagIds": [], "isSequential": false,
                "createdAt": "2026-09-01T00:00:00Z", "updatedAt": "2026-09-01T00:00:00Z",
                "rev": 7, "revBy": "device-a"
            }],
            "settings": { "deviceId": "device-a" }
        });
        data[PROJECT_MUTATION_NEXT_ORDER_KEY] = json!(1);
        let original = data.clone();

        for patch in [
            json!({ "title": null }),
            json!({ "color": "" }),
            json!({ "status": "done" }),
            json!({ "isSequential": "yes" }),
            json!({ "sequentialScope": "workspace" }),
            json!({ "order": null }),
            json!({ "areaId": "" }),
            json!({ "rev": 99 }),
            json!({}),
        ] {
            let error = patch_project_in_data(&mut data, "project-1", patch.as_object().unwrap())
                .expect_err("invalid project patch");
            assert_eq!(api_error_response(error).status, 400, "{patch}");
            assert_eq!(data, original, "invalid patch must be atomic: {patch}");
        }

        data["projects"][0]["deletedAt"] = json!("2026-09-02T00:00:00Z");
        let deleted = data.clone();
        let error = patch_project_in_data(
            &mut data,
            "project-1",
            json!({ "title": "Changed" }).as_object().unwrap(),
        )
        .expect_err("deleted project cannot be updated");
        assert_eq!(api_error_response(error).status, 409);
        assert_eq!(data, deleted);
    }

    #[test]
    fn local_api_project_archive_and_reactivation_match_core_child_lifecycle() {
        let created_at = "2026-09-01T00:00:00Z";
        let mut data = json!({
            "tasks": [
                {
                    "id": "next", "title": "Next", "status": "next", "projectId": "project-1",
                    "sectionId": "section-1", "isFocusedToday": true, "focusOrder": 1,
                    "boardOrder": 8, "recurrence": { "rule": "daily", "seriesId": "next" },
                    "tags": [], "contexts": [], "rev": 3, "revBy": "old",
                    "createdAt": created_at, "updatedAt": created_at
                },
                {
                    "id": "waiting", "title": "Waiting", "status": "waiting", "projectId": "project-1",
                    "tags": [], "contexts": [], "rev": 2, "revBy": "old",
                    "createdAt": created_at, "updatedAt": created_at
                },
                {
                    "id": "reference", "title": "Reference", "status": "reference", "projectId": "project-1",
                    "sectionId": "section-1", "tags": [], "contexts": [], "rev": 1,
                    "createdAt": created_at, "updatedAt": created_at
                },
                {
                    "id": "independent", "title": "Independent", "status": "archived", "projectId": "project-1",
                    "archivedAt": "2026-08-01T00:00:00Z", "tags": [], "contexts": [], "rev": 1,
                    "createdAt": created_at, "updatedAt": created_at
                }
            ],
            "projects": [{
                "id": "project-1", "title": "Project", "status": "active", "color": "#000",
                "order": 0, "tagIds": [], "isSequential": false, "isFocused": true,
                "rev": 4, "revBy": "old", "createdAt": created_at, "updatedAt": created_at
            }],
            "sections": [{
                "id": "section-1", "projectId": "project-1", "title": "Section", "order": 0,
                "rev": 2, "revBy": "old", "createdAt": created_at, "updatedAt": created_at
            }],
            "areas": [], "people": [], "settings": { "deviceId": "device-a" }
        });
        data[PROJECT_MUTATION_NEXT_ORDER_KEY] = json!(1);
        let original_reference = data["tasks"][2].clone();

        let (_, archived_tasks, archived_sections) = patch_project_in_data(
            &mut data,
            "project-1",
            json!({ "status": "archived" }).as_object().unwrap(),
        )
        .expect("archive project");

        assert_eq!(archived_tasks.len(), 3);
        assert_eq!(archived_sections.len(), 1);
        assert_eq!(
            data["tasks"].as_array().unwrap().len(),
            4,
            "no recurrence follow-up"
        );
        assert_eq!(data["tasks"][0]["status"], "done");
        assert_eq!(data["tasks"][0]["statusBeforeProjectArchive"], "next");
        assert_eq!(data["tasks"][0]["recurrence"]["seriesId"], "next");
        assert_eq!(data["tasks"][0]["boardOrder"], 8);
        assert!(data["tasks"][0].get("focusOrder").is_none());
        assert_eq!(data["tasks"][0]["isFocusedToday"], false);
        assert_eq!(data["tasks"][2]["status"], original_reference["status"]);
        let archived_at = data["projects"][0]["updatedAt"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(data["projects"][0]["archivedAt"], archived_at);
        for task in data["tasks"].as_array().unwrap().iter().take(3) {
            assert_eq!(task["archivedAt"], archived_at);
        }
        assert_eq!(data["tasks"][3]["archivedAt"], "2026-08-01T00:00:00Z");
        assert_eq!(data["sections"][0]["deletedAt"], archived_at);
        assert_eq!(data["sections"][0]["projectArchivedAt"], archived_at);

        data["tasks"][1]["updatedAt"] = json!("2099-01-01T00:00:00Z");
        data["tasks"][1]["rev"] = json!(99);
        let (_, restored_tasks, restored_sections) = patch_project_in_data(
            &mut data,
            "project-1",
            json!({ "status": "active" }).as_object().unwrap(),
        )
        .expect("reactivate project");

        assert_eq!(
            restored_tasks.len(),
            3,
            "children stamped by this archive lose that clock even if edited"
        );
        assert_eq!(restored_sections.len(), 1);
        assert_eq!(data["tasks"][0]["status"], "next");
        assert_eq!(data["tasks"][0]["isFocusedToday"], true);
        assert!(data["tasks"][0].get("projectArchivedAt").is_none());
        assert!(data["tasks"][0].get("archivedAt").is_none());
        assert_eq!(data["tasks"][1]["status"], "done");
        assert_eq!(data["tasks"][1]["rev"], 100);
        assert!(data["tasks"][1].get("archivedAt").is_none());
        assert!(data["tasks"][2].get("archivedAt").is_none());
        assert_eq!(data["tasks"][3]["archivedAt"], "2026-08-01T00:00:00Z");
        assert!(data["projects"][0].get("archivedAt").is_none());
        assert!(data["sections"][0].get("deletedAt").is_none());
        assert!(data["sections"][0].get("projectArchivedAt").is_none());
    }

    #[test]
    fn local_api_project_lifecycle_includes_section_only_children_without_crossing_owner() {
        let at = "2026-09-01T00:00:00Z";
        let mut data = json!({
            "tasks": [
                {"id":"direct","title":"Direct","status":"next","projectId":"project-1","rev":1,"updatedAt":at},
                {"id":"section-only","title":"Section only","status":"next","sectionId":"section-1","rev":1,"updatedAt":at},
                {"id":"empty-owner","title":"Empty owner","status":"waiting","projectId":"","sectionId":"section-1","rev":1,"updatedAt":at},
                {"id":"reference","title":"Reference","status":"reference","sectionId":"section-1","rev":1,"updatedAt":at},
                {"id":"already-archived","title":"Already archived","status":"archived","sectionId":"section-1","archivedAt":"2026-08-01T00:00:00Z","rev":1,"updatedAt":at},
                {"id":"foreign","title":"Foreign","status":"next","projectId":"project-2","sectionId":"section-1","rev":1,"updatedAt":at},
                {"id":"other-section","title":"Other section","status":"next","sectionId":"section-2","rev":1,"updatedAt":at}
            ],
            "projects": [
                {"id":"project-1","title":"Project","status":"active","color":"#000","rev":1,"updatedAt":at},
                {"id":"project-2","title":"Other","status":"active","color":"#000","rev":1,"updatedAt":at}
            ],
            "sections": [
                {"id":"section-1","projectId":"project-1","title":"Section","rev":1,"updatedAt":at},
                {"id":"section-2","projectId":"project-2","title":"Other section","rev":1,"updatedAt":at}
            ],
            "areas": [], "people": [], "settings": {"deviceId":"device-a"}
        });
        let foreign_before = data["tasks"][5].clone();
        let other_before = data["tasks"][6].clone();
        let (_, archived_tasks, _) = patch_project_in_data(
            &mut data,
            "project-1",
            json!({"status":"archived"}).as_object().unwrap(),
        )
        .expect("archive project");
        assert_eq!(archived_tasks.len(), 5);
        let archived_at = data["projects"][0]["archivedAt"].clone();
        for task in data["tasks"].as_array().unwrap().iter().take(4) {
            assert_eq!(task["archivedAt"], archived_at);
        }
        for task in data["tasks"].as_array().unwrap().iter().take(5) {
            assert_eq!(task["projectId"], "project-1");
        }
        assert_eq!(data["tasks"][1]["status"], "done");
        assert_eq!(data["tasks"][2]["status"], "done");
        assert_eq!(data["tasks"][3]["status"], "reference");
        assert_eq!(data["tasks"][4]["archivedAt"], "2026-08-01T00:00:00Z");
        assert_eq!(data["tasks"][4]["updatedAt"], archived_at);
        assert_eq!(data["tasks"][4]["rev"], 2);
        assert_eq!(data["tasks"][5], foreign_before);
        assert_eq!(data["tasks"][6], other_before);

        let (_, restored_tasks, _) = patch_project_in_data(
            &mut data,
            "project-1",
            json!({"status":"active"}).as_object().unwrap(),
        )
        .expect("reactivate project");
        assert_eq!(restored_tasks.len(), 4);
        assert_eq!(data["tasks"][1]["status"], "next");
        assert_eq!(data["tasks"][2]["status"], "waiting");
        for task in data["tasks"].as_array().unwrap().iter().take(4) {
            assert!(task.get("archivedAt").is_none());
        }
        assert_eq!(data["tasks"][4]["archivedAt"], "2026-08-01T00:00:00Z");
        assert_eq!(data["tasks"][5], foreign_before);
        assert_eq!(data["tasks"][6], other_before);
    }

    #[test]
    fn local_api_reactivation_repairs_legacy_section_only_archived_child() {
        let at = "2026-09-01T00:00:00Z";
        let mut data = json!({
            "tasks": [
                {"id":"legacy","title":"Legacy","status":"archived","sectionId":"section-1","archivedAt":"2026-08-01T00:00:00Z","rev":1,"updatedAt":at},
                {"id":"foreign","title":"Foreign","status":"archived","projectId":"project-2","sectionId":"section-1","rev":1,"updatedAt":at},
                {"id":"deleted","title":"Deleted","status":"archived","sectionId":"section-1","deletedAt":at,"rev":1,"updatedAt":at}
            ],
            "projects": [{"id":"project-1","title":"Project","status":"archived","archivedAt":at,"color":"#000","rev":1,"updatedAt":at}],
            "sections": [{"id":"section-1","projectId":"project-1","title":"Section","rev":1,"updatedAt":at}],
            "areas": [], "people": [], "settings": {"deviceId":"device-a"}
        });
        let foreign_before = data["tasks"][1].clone();
        let deleted_before = data["tasks"][2].clone();
        let (_, changed_tasks, _) = patch_project_in_data(
            &mut data,
            "project-1",
            json!({"status":"active"}).as_object().unwrap(),
        )
        .expect("reactivate project");
        assert_eq!(changed_tasks.len(), 1);
        assert_eq!(data["tasks"][0]["projectId"], "project-1");
        assert_eq!(data["tasks"][0]["archivedAt"], "2026-08-01T00:00:00Z");
        assert_eq!(data["tasks"][0]["rev"], 2);
        assert_eq!(
            data["tasks"][0]["updatedAt"],
            data["projects"][0]["updatedAt"]
        );
        assert_eq!(data["tasks"][1], foreign_before);
        assert_eq!(data["tasks"][2], deleted_before);
    }

    #[test]
    fn local_api_task_triage_accepts_non_terminal_statuses_and_normalizes_reference() {
        for status in ["inbox", "next", "waiting", "someday"] {
            let mut task = json!({
                "id": "task-1", "title": "Triage", "status": "next",
                "isFocusedToday": true, "focusOrder": 4, "boardOrder": 9,
                "completedAt": "2026-01-01T00:00:00Z", "cancelledAt": "2026-01-02T00:00:00Z",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
            })
            .as_object()
            .unwrap()
            .clone();

            apply_task_patch(
                &mut task,
                json!({ "status": status }).as_object().unwrap(),
                "device-a",
            )
            .unwrap_or_else(|error| panic!("{status}: {error}"));

            assert_eq!(task["status"], status);
            assert!(task.get("completedAt").is_none(), "{status}");
            assert!(task.get("cancelledAt").is_none(), "{status}");
            if status != "next" {
                assert!(task.get("boardOrder").is_none(), "{status}");
            }
            if status == "inbox" {
                assert_eq!(task["isFocusedToday"], false);
                assert!(task.get("focusOrder").is_none());
            }
        }

        let mut reference = json!({
            "id": "task-r", "title": "Reference", "status": "waiting",
            "startTime": "2026-10-01", "dueDate": "2026-10-02", "reviewAt": "2026-10-03",
            "relativeStartOffset": { "amount": -1, "unit": "day" },
            "recurrence": { "rule": "daily", "seriesId": "task-r" },
            "priority": "high", "timeEstimate": "15min", "suppressMindwtrReminders": true,
            "repeatReminderMinutes": 15, "showFutureRecurrence": true,
            "isFocusedToday": true, "focusOrder": 1, "boardOrder": 2, "pushCount": 3,
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
        })
        .as_object()
        .unwrap()
        .clone();
        apply_task_patch(
            &mut reference,
            json!({ "status": "reference" }).as_object().unwrap(),
            "device-a",
        )
        .expect("reference transition");
        assert_eq!(reference["status"], "reference");
        assert_eq!(reference["dueReminderLeadMinutes"], 0);
        for field in [
            "startTime",
            "dueDate",
            "reviewAt",
            "relativeStartOffset",
            "recurrence",
            "priority",
            "timeEstimate",
            "suppressMindwtrReminders",
            "repeatReminderMinutes",
            "showFutureRecurrence",
            "focusOrder",
            "boardOrder",
        ] {
            assert!(
                reference.get(field).is_none(),
                "reference must clear {field}"
            );
        }
        assert_eq!(reference["isFocusedToday"], false);
        assert_eq!(reference["pushCount"], 0);
    }

    #[test]
    fn local_api_task_triage_rejects_source_conflicts_and_contradictory_cancellation() {
        for (label, extra) in [
            ("deleted", json!({ "deletedAt": "2026-09-01T00:00:00Z" })),
            ("purged", json!({ "purgedAt": "2026-09-01T00:00:00Z" })),
        ] {
            let mut task = json!({
                "id": "task-1", "title": "Triage", "status": "next",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
            })
            .as_object()
            .unwrap()
            .clone();
            task.extend(extra.as_object().unwrap().clone());
            let original = task.clone();
            let error = apply_task_patch(
                &mut task,
                json!({ "status": "waiting" }).as_object().unwrap(),
                "device-a",
            )
            .expect_err(label);
            assert_eq!(api_error_response(error).status, 409, "{label}");
            assert_eq!(task, original, "{label}");
        }

        for source in ["done", "archived"] {
            let mut task = json!({
                "id": "task-1", "title": "Triage", "status": source,
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
            })
            .as_object()
            .unwrap()
            .clone();
            let original = task.clone();
            let error = apply_task_patch(
                &mut task,
                json!({ "status": "next" }).as_object().unwrap(),
                "device-a",
            )
            .expect_err(source);
            assert_eq!(api_error_response(error).status, 409, "{source}");
            assert_eq!(task, original, "{source}");
        }

        let mut task = json!({
            "id": "task-1", "title": "Triage", "status": "next",
            "tags": [], "contexts": [], "rev": 1,
            "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
        })
        .as_object()
        .unwrap()
        .clone();
        let original = task.clone();
        let error = apply_task_patch(
            &mut task,
            json!({
                "status": "waiting",
                "cancelledAt": "2026-09-01T00:00:00Z"
            })
            .as_object()
            .unwrap(),
            "device-a",
        )
        .expect_err("contradictory lifecycle patch");
        assert_eq!(api_error_response(error).status, 400);
        assert_eq!(task, original);
    }

    #[test]
    fn local_api_task_triage_rejects_archived_project_owners_but_allows_move_out() {
        let archived_at = "2026-09-01T00:00:00Z";
        let base = json!({
            "tasks": [{
                "id": "task-1", "title": "Archived reference", "status": "reference",
                "projectId": "project-1", "sectionId": "section-1",
                "tags": [], "contexts": [], "rev": 1,
                "createdAt": archived_at, "updatedAt": archived_at
            }],
            "projects": [{
                "id": "project-1", "title": "Archived", "status": "archived",
                "color": "#000000", "order": 0, "tagIds": [], "isSequential": false,
                "rev": 2, "createdAt": archived_at, "updatedAt": archived_at
            }],
            "sections": [{
                "id": "section-1", "projectId": "project-1", "title": "Archived section",
                "order": 0, "deletedAt": archived_at, "projectArchivedAt": archived_at,
                "rev": 2, "createdAt": archived_at, "updatedAt": archived_at
            }],
            "areas": [], "people": [], "settings": { "deviceId": "device-a" }
        });

        let mut direct_owner = base.clone();
        let original = direct_owner.clone();
        let error = patch_task_in_data(
            &mut direct_owner,
            "task-1",
            json!({ "status": "next" }).as_object().unwrap(),
        )
        .expect_err("archived project must be reactivated first");
        assert_eq!(api_error_response(error).status, 409);
        assert_eq!(direct_owner, original, "rejection must be atomic");

        let mut hidden_section_owner = base.clone();
        hidden_section_owner["tasks"][0]
            .as_object_mut()
            .unwrap()
            .remove("projectId");
        let original = hidden_section_owner.clone();
        let error = patch_task_in_data(
            &mut hidden_section_owner,
            "task-1",
            json!({ "status": "waiting" }).as_object().unwrap(),
        )
        .expect_err("archived section ownership must also be rejected");
        assert_eq!(api_error_response(error).status, 409);
        assert_eq!(hidden_section_owner, original, "rejection must be atomic");

        let mut moved_out = base;
        let moved = patch_task_in_data(
            &mut moved_out,
            "task-1",
            json!({ "status": "next", "projectId": null })
                .as_object()
                .unwrap(),
        )
        .expect("moving out in the same patch is safe");
        assert_eq!(moved["status"], "next");
        assert!(moved.get("projectId").is_none());
        assert!(moved.get("sectionId").is_none());
        assert_eq!(moved_out["projects"][0]["status"], "archived");
        assert_eq!(moved_out["sections"][0]["deletedAt"], archived_at);
    }
}
