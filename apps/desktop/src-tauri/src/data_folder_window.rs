use crate::data_folder::{
    lock_session, Choice, FolderInfo, Look, MoveError, MovePreview, Next, Places, Problem, Screen,
    Session, StartupCheck, SyncKind, View,
};
use crate::data_folder_target::{known_cloud_folders, TargetRules};
use serde::Serialize;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const WINDOW_LABEL: &str = "data-folder";
const SCREEN_EVENT: &str = "data-folder-screen";
const LOOK_INTERVAL: Duration = Duration::from_secs(2);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const LATE_DRIVE_GRACE: Duration = Duration::from_secs(60);

struct StartWindow {
    session: Session,
    lock: Mutex<Option<File>>,
    screen: Mutex<Option<Screen>>,
    work: Mutex<()>,
    cancelled: AtomicBool,
    may_show: AtomicBool,
    page_is_ready: AtomicBool,
    started: Instant,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    screen: Option<Screen>,
    look: Option<Look>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn places_at_start() -> Places {
    let (config_dir, standard) = crate::storage::device_dirs_for_startup();
    Places {
        config_dir,
        standard,
    }
}

pub(crate) fn rules_and_sync(config_dir: &Path) -> (TargetRules, SyncKind) {
    let mut sync = SyncKind::Off;
    let mut sync_folders = Vec::new();
    for dir in crate::workspaces::all_config_dirs(config_dir) {
        let config = crate::config::read_config_toml(&dir.join(crate::CONFIG_FILE_NAME));
        sync = match config.sync_backend.as_deref().map(str::trim) {
            Some("cloudkit") => SyncKind::Icloud,
            Some("file" | "webdav" | "cloud") if sync == SyncKind::Off => SyncKind::On,
            _ => sync,
        };
        sync_folders.extend(config.sync_path.map(PathBuf::from));
    }
    let mut own_folders = vec![config_dir.to_path_buf()];
    own_folders.extend(
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
    );
    let rules = TargetRules {
        own_folders,
        sync_folders,
        cloud_folders: known_cloud_folders(),
    };
    (rules, sync)
}

impl StartWindow {
    fn publish(&self, app: &AppHandle, view: View, problem: Option<Problem>) {
        let waits = view.waits_for_folder();
        let screen = self.session.screen(view, problem);
        *locked(&self.screen) = Some(screen.clone());
        let _ = app.emit(SCREEN_EVENT, screen);
        if !waits || self.started.elapsed() >= LATE_DRIVE_GRACE {
            self.may_show.store(true, Ordering::SeqCst);
        }
        self.show_when_ready(app);
    }

    fn show_when_ready(&self, app: &AppHandle) {
        if !self.may_show.load(Ordering::SeqCst) || !self.page_is_ready.load(Ordering::SeqCst) {
            return;
        }
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            if !window.is_visible().unwrap_or(false) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }

    fn view(&self) -> Option<View> {
        locked(&self.screen)
            .as_ref()
            .map(|screen| screen.view.clone())
    }

    fn is_moving(&self) -> bool {
        self.view().is_some_and(|view| view.is_moving())
    }

    fn progress<'a>(&'a self, app: &'a AppHandle) -> impl FnMut(View) + 'a {
        let mut shown = None::<Instant>;
        move |view| {
            let phase = std::mem::discriminant(&view);
            let is_same_phase = self
                .view()
                .is_some_and(|last| std::mem::discriminant(&last) == phase);
            let is_recent = shown.is_some_and(|at| at.elapsed() < PROGRESS_INTERVAL);
            if !is_same_phase || !is_recent {
                shown = Some(Instant::now());
                self.publish(app, view, None);
            }
        }
    }

    fn settle(&self, app: &AppHandle, next: Next) {
        let next = match next {
            Next::Move => {
                self.cancelled.store(false, Ordering::SeqCst);
                self.session
                    .run_move(&self.cancelled, &mut self.progress(app))
            }
            next => next,
        };
        match next {
            Next::Show(view) => self.publish(app, view, None),
            Next::Open | Next::Move => {
                crate::workspaces::relaunch_with_same_arguments();
                app.exit(0);
            }
        }
    }

    fn has_lock(&self) -> bool {
        let mut lock = locked(&self.lock);
        if lock.is_none() {
            *lock = lock_session(&self.session.places.config_dir).ok().flatten();
        }
        lock.is_some()
    }

    fn choose(&self, app: &AppHandle, choice: &Choice) {
        let _work = locked(&self.work);
        if !self.has_lock() {
            return;
        }
        self.cancelled.store(false, Ordering::SeqCst);
        let result = self
            .session
            .choose(choice, &self.cancelled, &mut self.progress(app));
        match result {
            Ok(next) => self.settle(app, next),
            Err(error) => {
                if let Some(view) = self.view() {
                    self.publish(app, view, Some(error.problem()));
                }
            }
        }
    }

    fn look_again(&self, app: &AppHandle) {
        let Ok(_work) = self.work.try_lock() else {
            return;
        };
        let Some(view) = self.view().filter(View::waits_for_folder) else {
            return;
        };
        match self.session.next() {
            Next::Show(next) if next == view => {
                if self.started.elapsed() >= LATE_DRIVE_GRACE {
                    self.may_show.store(true, Ordering::SeqCst);
                    self.show_when_ready(app);
                }
            }
            next => self.settle(app, next),
        }
    }
}

#[tauri::command]
fn data_folder_start(state: tauri::State<'_, StartWindow>) -> Start {
    Start {
        screen: locked(&state.screen).clone(),
        look: state.session.places.look(),
    }
}

#[tauri::command]
async fn data_folder_choose(app: AppHandle, choice: Choice) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<StartWindow>().choose(&app, &choice);
    })
    .await
    .map_err(|_| "The choice could not be carried out".to_string())
}

#[tauri::command]
async fn data_folder_find(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok());
        if let Some(path) = picked {
            app.state::<StartWindow>()
                .choose(&app, &Choice::UseFolder { path });
        }
    })
    .await
    .map_err(|_| "The folder could not be opened".to_string())
}

#[tauri::command]
fn data_folder_cancel(state: tauri::State<'_, StartWindow>) {
    state.cancelled.store(true, Ordering::SeqCst);
}

#[tauri::command(async)]
pub(crate) fn remember_data_folder_look(look: Look) -> Result<(), String> {
    places_at_start()
        .remember_look(look)
        .map_err(|error| error.problem().reason.to_string())
}

#[tauri::command(async)]
pub(crate) fn data_folder_library_change() -> Option<String> {
    places_at_start().library_change()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Offer {
    Move,
    Portable,
    Fixed,
}

fn is_store_install() -> bool {
    #[cfg(target_os = "linux")]
    return crate::install::is_flatpak() || crate::install::is_snap();
    #[cfg(target_os = "macos")]
    return crate::install::is_mac_app_store_build();
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    crate::install::is_windows_store_install()
}

const SHOWN_ON_WINDOWS: bool = cfg!(debug_assertions);
const SHOWN_ON_MACOS: bool = cfg!(debug_assertions);

fn is_shown_on_this_system() -> bool {
    match std::env::consts::OS {
        "windows" => SHOWN_ON_WINDOWS,
        "macos" => SHOWN_ON_MACOS,
        _ => true,
    }
}

fn offer(is_shown: bool, is_portable: bool, is_store: bool) -> Option<Offer> {
    match (is_shown, is_portable, is_store) {
        (false, _, _) => None,
        (_, true, _) => Some(Offer::Portable),
        (_, _, true) => Some(Offer::Fixed),
        _ => Some(Offer::Move),
    }
}

#[tauri::command(async)]
pub(crate) fn data_folder_offer() -> Option<Offer> {
    offer(
        is_shown_on_this_system(),
        crate::storage::is_portable_mode(),
        is_store_install(),
    )
}

fn movable_places() -> Result<Places, Problem> {
    if data_folder_offer() == Some(Offer::Move) {
        Ok(places_at_start())
    } else {
        Err(MoveError::NothingRequested.problem())
    }
}

#[tauri::command(async)]
pub(crate) fn data_folder_info() -> Result<FolderInfo, Problem> {
    places_at_start()
        .describe_folders()
        .map_err(|error| error.problem())
}

#[tauri::command(async)]
pub(crate) fn data_folder_preview(chosen: Option<PathBuf>) -> Result<MovePreview, Problem> {
    let places = movable_places()?;
    let (rules, _) = rules_and_sync(&places.config_dir);
    places
        .preview_move(chosen.as_deref(), &rules)
        .map_err(|error| error.problem())
}

#[tauri::command(async)]
pub(crate) fn data_folder_move(
    app: AppHandle,
    chosen: Option<PathBuf>,
    look: Look,
) -> Result<(), Problem> {
    let places = movable_places()?;
    let (rules, _) = rules_and_sync(&places.config_dir);
    places
        .request_move(chosen.as_deref(), &rules)
        .map_err(|error| error.problem())?;
    if places.remember_look(look).is_err() {
        log::warn!("The look of the data folder window was not saved");
    }
    crate::workspaces::restart(&app);
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn data_folder_delete_copy(folder: PathBuf) -> Result<(), Problem> {
    movable_places()?
        .delete_copy(&folder)
        .map_err(|error| match error {
            MoveError::Refused(_) => Problem {
                reason: "copyLocked",
                detail: None,
            },
            error => error.problem(),
        })?;
    log::info!("A copy of the data folder was deleted in Settings");
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn data_folder_forget_copy(folder: PathBuf) -> Result<(), Problem> {
    movable_places()?
        .forget_missing_copy(&folder)
        .map_err(|error| error.problem())
}

pub(crate) fn after_start(app: &AppHandle) {
    let places = places_at_start();
    let Ok(state) = places.read_state() else {
        return;
    };
    let folder = places.library_folder(&state);
    if folder != places.standard {
        crate::sync::expand_tauri_fs_scope(app, &folder);
    }
    if let Some(outcome) = places.take_report() {
        log::info!("Data folder start finished extra.releaseCheck=v1.4.3/data-folder-move outcome={outcome}");
    }
}

pub(crate) fn run_if_needed(is_login_start: bool) -> bool {
    let places = places_at_start();
    if places.check_at_startup() == StartupCheck::Ready {
        return false;
    }
    let lock = lock_session(&places.config_dir).ok().flatten();
    let (rules, sync) = rules_and_sync(&places.config_dir);
    let session = Session::new(places, rules, sync);
    let first = if lock.is_some() {
        session.next()
    } else {
        Next::Show(View::CloseOtherProgram)
    };
    if first == Next::Open {
        return false;
    }
    run_window(session, lock, first, is_login_start);
    true
}

type StartWindowBuilder<'a> = tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::App<tauri::Wry>>;

#[cfg(target_os = "macos")]
fn with_own_storage(window: StartWindowBuilder<'_>) -> StartWindowBuilder<'_> {
    window.incognito(true)
}

#[cfg(not(target_os = "macos"))]
fn with_own_storage(window: StartWindowBuilder<'_>) -> StartWindowBuilder<'_> {
    match dirs::cache_dir() {
        Some(cache) => {
            window.data_directory(cache.join(crate::APP_NAME).join("data-folder-window"))
        }
        None => window.incognito(true),
    }
}

fn run_window(session: Session, lock: Option<File>, first: Next, is_login_start: bool) {
    let started = Instant::now();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let state = app.state::<StartWindow>();
            state.may_show.store(true, Ordering::SeqCst);
            state.show_when_ready(app);
            if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(StartWindow {
            session,
            lock: Mutex::new(lock),
            screen: Mutex::new(None),
            work: Mutex::new(()),
            cancelled: AtomicBool::new(false),
            may_show: AtomicBool::new(!is_login_start),
            page_is_ready: AtomicBool::new(false),
            started,
        })
        .invoke_handler(tauri::generate_handler![
            data_folder_start,
            data_folder_choose,
            data_folder_find,
            data_folder_cancel
        ])
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let state = webview.state::<StartWindow>();
                state.page_is_ready.store(true, Ordering::SeqCst);
                state.show_when_ready(webview.app_handle());
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<StartWindow>();
                if state.is_moving() {
                    state.cancelled.store(true, Ordering::SeqCst);
                    api.prevent_close();
                }
            }
        })
        .setup(move |app| {
            let window = tauri::WebviewWindowBuilder::new(
                app,
                WINDOW_LABEL,
                tauri::WebviewUrl::App("data-folder.html".into()),
            )
            .title("Mindwtr")
            .inner_size(600.0, 520.0)
            .min_inner_size(420.0, 360.0)
            .center()
            .visible(false);
            with_own_storage(window).build()?;
            let app = app.handle().clone();
            std::thread::spawn(move || {
                let state = app.state::<StartWindow>();
                {
                    let _work = locked(&state.work);
                    state.settle(&app, first);
                }
                loop {
                    std::thread::sleep(LOOK_INTERVAL);
                    state.look_again(&app);
                }
            });
            Ok(())
        })
        .build(crate::app_context())
        .expect("error while running the data folder window")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                drop(locked(&app.state::<StartWindow>().lock).take());
                crate::workspaces::relaunch_if_switching(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_move_is_offered_only_where_the_app_chooses_its_own_folder() {
        assert_eq!(offer(true, false, false), Some(Offer::Move));
        assert_eq!(offer(true, true, false), Some(Offer::Portable));
        assert_eq!(offer(true, false, true), Some(Offer::Fixed));
        assert_eq!(offer(false, false, false), None);
    }
}
