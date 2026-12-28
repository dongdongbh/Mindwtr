use std::collections::BTreeSet;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rand::RngCore;
use rusqlite::backup::{Backup, StepResult};
use rusqlite::config::DbConfig;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::data_folder_target::{
    check_destination, check_placement, Refusal, TargetRules, LIBRARY_FOLDER_NAME,
};
use crate::DB_FILE_NAME;

#[path = "data_folder_session.rs"]
mod session;
#[path = "data_folder_settings.rs"]
mod settings;
#[path = "data_folder_start.rs"]
mod start;
pub(crate) use session::{lock_session, Choice, Next, Problem, Screen, Session, SyncKind, View};
pub(crate) use settings::{FolderInfo, MovePreview};
pub(crate) use start::Look;

pub(crate) const STATE_FILE_NAME: &str = "data-folder.json";
pub(crate) const MARKER_FILE_NAME: &str = "mindwtr-data-folder.json";
const TRIAL_DATABASE_NAME: &str = "mindwtr-trial.sqlite";
const LOCK_WAIT: Duration = Duration::from_secs(2);
const RENAME_ATTEMPTS: u32 = 15;
const RENAME_RETRY_DELAY: Duration = Duration::from_millis(200);
const COPY_BUFFER_BYTES: usize = 128 * 1024;
const BACKUP_PAGES_PER_STEP: i32 = 512;
const SPARE_BYTES: u64 = 64 * 1024 * 1024;
const DATABASE_COMPANION_SUFFIXES: [&str; 3] = ["-wal", "-shm", "-journal"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Phase {
    Requested,
    Copying,
    Switching,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FolderRecord {
    pub(crate) id: String,
    pub(crate) folder: PathBuf,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OldCopy {
    pub(crate) id: String,
    pub(crate) folder: PathBuf,
    library_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct PendingMove {
    id: String,
    target: Option<PathBuf>,
    phase: Phase,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct DataFolderState {
    current: Option<FolderRecord>,
    pending: Option<PendingMove>,
    old_copies: Vec<OldCopy>,
    kept_copies: Vec<PathBuf>,
    left_folder: Option<FolderRecord>,
    placement: Option<start::Placement>,
    library_change: Option<String>,
    look: Option<Look>,
    report: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum MarkerRole {
    Library,
    OldCopy,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Marker {
    id: String,
    role: MarkerRole,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum MoveError {
    NothingRequested,
    AlreadyPending,
    Cancelled,
    InUse,
    SourceChanged,
    SourceDamaged,
    SourceHasLink,
    SourceHasNoLibrary,
    LinkMadeByHand,
    CopyDiffers,
    NoCompleteLibrary,
    NewFolderInUse,
    OldCopyNotConnected,
    NotTheMissingFolder,
    AnotherLibraryInPlace,
    StandardFolderHasLibrary(PathBuf),
    Refused(Refusal),
    Io(String),
}

impl From<io::Error> for MoveError {
    fn from(error: io::Error) -> Self {
        Self::Io(error.to_string())
    }
}

impl From<Refusal> for MoveError {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

impl From<rusqlite::Error> for MoveError {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        match error.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => Self::InUse,
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => Self::SourceDamaged,
            _ => Self::Io(error.to_string()),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Locked,
    CopyStarted,
    FilesCopied,
    CopyChecked,
    SwitchRecorded,
    DestinationNamed,
    LinkPrepared,
    SourceSetAside,
    StandardPathCleared,
    LibraryPlaced,
    OldCopyMarked,
    PlacementRecorded,
    StandardSetAside,
}

impl Step {
    fn is_after_check(self) -> bool {
        !matches!(self, Self::Locked | Self::CopyStarted | Self::FilesCopied)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Event {
    Reached(Step),
    Checking,
    Bytes { done: u64, total: u64 },
}

pub(crate) type Observer<'a> = dyn FnMut(Event) -> Result<(), MoveError> + 'a;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StartupCheck {
    Ready,
    MoveRequested,
    MoveInterrupted,
    PlacementInterrupted,
    FolderMissing(PathBuf),
    WrongFolder(PathBuf),
    LibraryMissing(PathBuf),
    LinkReplaced(PathBuf),
    LeftFolderBack(FolderRecord),
    StateUnreadable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ChoiceAfterCrash {
    FinishOrGoBack,
    FinishOnly,
    CloseOtherProgram,
    ConnectDrive,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibrarySummary {
    pub(crate) folder: PathBuf,
    pub(crate) tasks: i64,
    pub(crate) projects: i64,
    pub(crate) last_change: Option<String>,
    pub(crate) is_empty: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Places {
    pub(crate) config_dir: PathBuf,
    pub(crate) standard: PathBuf,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Comparison {
    Same,
    Changed,
    Unknown,
}

struct Plan {
    id: String,
    source: PathBuf,
    destination: PathBuf,
    linked: bool,
}

impl Plan {
    fn partial(&self) -> PathBuf {
        with_suffix(&self.destination, &partial_suffix(&self.id))
    }

    fn aside(&self) -> PathBuf {
        with_suffix(&self.source, &old_copy_suffix(&self.id))
    }

    fn staged(&self) -> PathBuf {
        let partial = self.partial();
        if partial.is_dir() || !self.linked {
            partial
        } else {
            self.destination.clone()
        }
    }
}

struct LockedDatabase {
    relative: PathBuf,
    connection: Connection,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TreeEntry {
    relative: PathBuf,
    is_dir: bool,
    length: u64,
    modified: Option<SystemTime>,
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path
        .file_name()
        .map(OsString::from)
        .unwrap_or_else(|| OsString::from("data"));
    name.push(suffix);
    path.with_file_name(name)
}

fn partial_suffix(id: &str) -> String {
    format!(".partial-{id}")
}

fn old_copy_suffix(id: &str) -> String {
    format!(".before-move-{id}")
}

fn new_id() -> String {
    let mut bytes = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_id(id: &str) -> bool {
    id.len() == 16
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_symlink())
}

fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
}

fn path_is_free(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
}

#[cfg(unix)]
pub(crate) fn create_folder_link(target: &Path, link: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
pub(crate) fn create_folder_link(target: &Path, link: &Path) -> io::Result<()> {
    if !path_is_free(link) {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    junction::create(target, link).inspect_err(|_| {
        let _ = fs::remove_dir(link);
    })
}

fn remove_folder_link(link: &Path) -> io::Result<()> {
    if !is_link(link) {
        return Err(io::Error::other("The path is not a folder link"));
    }
    #[cfg(windows)]
    return fs::remove_dir(link);
    #[cfg(not(windows))]
    fs::remove_file(link)
}

fn sync_parent(path: &Path) {
    if let Some(parent) = path.parent() {
        crate::storage_layout::sync_dir(parent);
    }
}

fn rename_folder(from: &Path, to: &Path) -> io::Result<()> {
    if !path_is_free(to) {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let mut attempts = RENAME_ATTEMPTS;
    while let Err(error) = fs::rename(from, to) {
        attempts -= 1;
        if attempts == 0 || !cfg!(windows) || error.kind() != io::ErrorKind::PermissionDenied {
            return Err(error);
        }
        std::thread::sleep(RENAME_RETRY_DELAY);
    }
    sync_parent(to);
    Ok(())
}

fn read_marker(folder: &Path) -> Option<Marker> {
    let raw = fs::read_to_string(folder.join(MARKER_FILE_NAME)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn has_marker(folder: &Path, id: &str, role: MarkerRole) -> bool {
    read_marker(folder).is_some_and(|marker| marker.id == id && marker.role == role)
}

fn write_marker(folder: &Path, id: &str, role: MarkerRole) -> Result<(), MoveError> {
    let marker = Marker {
        id: id.to_string(),
        role,
    };
    let content =
        serde_json::to_string(&marker).map_err(|error| MoveError::Io(error.to_string()))?;
    crate::config::write_atomic_text(&folder.join(MARKER_FILE_NAME), &content, false)
        .map_err(MoveError::Io)
}

fn has_library(folder: &Path) -> bool {
    folder.join(DB_FILE_NAME).is_file()
}

impl Places {
    fn state_path(&self) -> PathBuf {
        self.config_dir.join(STATE_FILE_NAME)
    }

    pub(crate) fn read_state(&self) -> Result<DataFolderState, MoveError> {
        match fs::read_to_string(self.state_path()) {
            Ok(raw) => serde_json::from_str(&raw).map_err(|error| MoveError::Io(error.to_string())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(DataFolderState::default()),
            Err(error) => Err(error.into()),
        }
    }

    fn write_state(&self, state: &DataFolderState) -> Result<(), MoveError> {
        let content = serde_json::to_string_pretty(state)
            .map_err(|error| MoveError::Io(error.to_string()))?;
        crate::config::write_atomic_text(&self.state_path(), &content, false).map_err(MoveError::Io)
    }

    fn link_staging(&self, id: &str) -> PathBuf {
        with_suffix(&self.standard, &format!(".link-{id}"))
    }

    fn prepare_link_to(&self, folder: &Path, id: &str) -> Result<PathBuf, MoveError> {
        let staging = self.link_staging(id);
        if is_link(&staging) {
            remove_folder_link(&staging)?;
        } else {
            remove_empty_folder(&staging)?;
        }
        create_folder_link(folder, &staging)?;
        sync_parent(&staging);
        Ok(staging)
    }

    pub(crate) fn library_folder(&self, state: &DataFolderState) -> PathBuf {
        state
            .current
            .as_ref()
            .map(|current| current.folder.clone())
            .unwrap_or_else(|| self.standard.clone())
    }

    fn has_normal_library(&self) -> bool {
        is_real_dir(&self.standard) && has_library(&self.standard)
    }

    pub(crate) fn was_moved(&self) -> bool {
        let leads_nowhere = is_link(&self.standard) && !self.standard.exists();
        leads_nowhere
            || match self.read_state() {
                Ok(state) => {
                    state.current.is_some() || state.pending.is_some() || state.placement.is_some()
                }
                Err(_) => !self.has_normal_library(),
            }
    }

    pub(crate) fn needs_window(&self, is_shown: bool) -> bool {
        if !is_shown && path_is_free(&self.state_path()) {
            return false;
        }
        match self.check_at_startup() {
            StartupCheck::Ready => false,
            StartupCheck::StateUnreadable if self.has_normal_library() => {
                let _ = self.replace_unreadable_state();
                false
            }
            _ => true,
        }
    }

    pub(crate) fn check_at_startup(&self) -> StartupCheck {
        let Ok(state) = self.read_state() else {
            return StartupCheck::StateUnreadable;
        };
        match self.check_folder_in_use(&state) {
            StartupCheck::Ready => state
                .left_folder
                .filter(|left| {
                    has_marker(&left.folder, &left.id, MarkerRole::Library)
                        && has_library(&left.folder)
                })
                .map_or(StartupCheck::Ready, StartupCheck::LeftFolderBack),
            other => other,
        }
    }

    fn check_folder_in_use(&self, state: &DataFolderState) -> StartupCheck {
        if state.placement.is_some() {
            return StartupCheck::PlacementInterrupted;
        }
        if let Some(pending) = &state.pending {
            return match pending.phase {
                Phase::Requested => StartupCheck::MoveRequested,
                Phase::Copying | Phase::Switching => StartupCheck::MoveInterrupted,
            };
        }
        let Some(current) = &state.current else {
            return match fs::read_link(&self.standard) {
                Ok(target) if !self.standard.is_dir() => StartupCheck::FolderMissing(target),
                _ => StartupCheck::Ready,
            };
        };
        let folder = current.folder.clone();
        if !folder.is_dir() {
            return StartupCheck::FolderMissing(folder);
        }
        if !has_marker(&folder, &current.id, MarkerRole::Library) {
            return StartupCheck::WrongFolder(folder);
        }
        if !has_library(&folder) {
            return StartupCheck::LibraryMissing(folder);
        }
        if !is_link(&self.standard) || !same_folder(&self.standard, &folder) {
            return StartupCheck::LinkReplaced(folder);
        }
        StartupCheck::Ready
    }

    pub(crate) fn request_move(
        &self,
        chosen: Option<&Path>,
        rules: &TargetRules,
    ) -> Result<PathBuf, MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_some() || state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        self.check_source(&state)?;
        let target = match chosen {
            Some(chosen) => Some(check_destination(
                chosen,
                &self.with_own_folders(&state, rules),
            )?),
            None if state.current.is_none() => return Err(MoveError::NothingRequested),
            None => None,
        };
        let destination = target.clone().unwrap_or_else(|| self.standard.clone());
        state.pending = Some(PendingMove {
            id: new_id(),
            target,
            phase: Phase::Requested,
        });
        self.write_state(&state)?;
        Ok(destination)
    }

    fn with_own_folders(&self, state: &DataFolderState, rules: &TargetRules) -> TargetRules {
        let mut rules = rules.clone();
        rules.own_folders.extend(
            [
                self.standard.clone(),
                self.config_dir.clone(),
                self.library_folder(state),
            ]
            .into_iter()
            .chain(state.old_copies.iter().map(|copy| copy.folder.clone()))
            .chain(state.kept_copies.iter().cloned()),
        );
        rules
    }

    fn check_source(&self, state: &DataFolderState) -> Result<(), MoveError> {
        if state.current.is_none() && is_link(&self.standard) {
            return Err(MoveError::LinkMadeByHand);
        }
        if !has_library(&self.library_folder(state)) {
            return Err(MoveError::SourceHasNoLibrary);
        }
        Ok(())
    }

    fn plan(&self, state: &DataFolderState) -> Result<(Plan, Phase), MoveError> {
        let pending = state.pending.as_ref().ok_or(MoveError::NothingRequested)?;
        if !is_id(&pending.id) {
            return Err(MoveError::Io(
                "The data folder record is damaged".to_string(),
            ));
        }
        let plan = Plan {
            id: pending.id.clone(),
            source: self.library_folder(state),
            destination: pending
                .target
                .clone()
                .unwrap_or_else(|| self.standard.clone()),
            linked: pending.target.is_some(),
        };
        Ok((plan, pending.phase))
    }

    pub(crate) fn run_move(
        &self,
        rules: &TargetRules,
        observe: &mut Observer<'_>,
    ) -> Result<(), MoveError> {
        self.run_move_with(rules, cfg!(windows), observe)
    }

    fn run_move_with(
        &self,
        rules: &TargetRules,
        unlock_before_rename: bool,
        observe: &mut Observer<'_>,
    ) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        let (plan, phase) = self.plan(&state)?;
        if phase == Phase::Switching {
            return self.resume_switch(&mut state, &plan, unlock_before_rename, observe);
        }
        let copied = self.copy_library(&mut state, &plan, rules, observe);
        let locks = match copied {
            Ok(locks) => locks,
            Err(error) => {
                self.forget_copy(&mut state, &plan)?;
                return Err(error);
            }
        };
        let recorded = self
            .record_phase(&mut state, Phase::Switching)
            .and_then(|()| observe(Event::Reached(Step::SwitchRecorded)));
        match recorded.and_then(|()| {
            self.switch(
                &mut state,
                &plan,
                Some((plan.source.clone(), locks)),
                unlock_before_rename,
                observe,
            )
        }) {
            Ok(()) => Ok(()),
            Err(error) => {
                self.undo_switch(&mut state, &plan)?;
                Err(error)
            }
        }
    }

    pub(crate) fn request_again(&self, before: &DataFolderState) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_none() {
            state.pending = before.pending.clone();
            self.write_state(&state)?;
        }
        Ok(())
    }

    pub(crate) fn cancel_move(&self) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        let (plan, phase) = self.plan(&state)?;
        if phase == Phase::Switching {
            self.undo_switch(&mut state, &plan)
        } else {
            self.forget_copy(&mut state, &plan)
        }
    }

    pub(crate) fn choice_after_crash(&self) -> Result<ChoiceAfterCrash, MoveError> {
        let (plan, phase) = self.plan(&self.read_state()?)?;
        match self.original(&plan) {
            Ok(Some(_)) => return Ok(ChoiceAfterCrash::FinishOrGoBack),
            Err(MoveError::InUse) => return Ok(ChoiceAfterCrash::CloseOtherProgram),
            Ok(None) => {}
            Err(error) => return Err(error),
        }
        let copy = if self.is_placed(&plan) {
            self.standard.clone()
        } else {
            plan.staged()
        };
        if phase != Phase::Switching || !has_marker(&copy, &plan.id, MarkerRole::Library) {
            return Ok(ChoiceAfterCrash::ConnectDrive);
        }
        match check_library(&copy) {
            Ok(()) => Ok(ChoiceAfterCrash::FinishOnly),
            Err(MoveError::InUse) => Ok(ChoiceAfterCrash::CloseOtherProgram),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn use_found_folder(&self, chosen: &Path) -> Result<PathBuf, MoveError> {
        let record = self.read_state();
        let is_readable = record.is_ok();
        let mut state = record.unwrap_or_default();
        if state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        let mut wanted: Vec<String> = state.current.iter().map(|now| now.id.clone()).collect();
        let mut left: Vec<PathBuf> = Vec::new();
        if state.pending.is_some() {
            let (plan, _) = self.plan(&state)?;
            if self.original(&plan)?.is_some() {
                return Err(MoveError::AlreadyPending);
            }
            wanted.push(plan.id.clone());
            left.extend([plan.aside(), plan.partial(), plan.source, plan.destination]);
        }
        let (id, found) = [chosen.to_path_buf(), chosen.join(LIBRARY_FOLDER_NAME)]
            .into_iter()
            .find_map(|folder| {
                let marker = read_marker(&folder)?;
                let is_wanted = !is_readable || wanted.contains(&marker.id);
                (marker.role == MarkerRole::Library && is_id(&marker.id) && is_wanted)
                    .then_some((marker.id, folder))
            })
            .ok_or(MoveError::NotTheMissingFolder)?;
        let found = dunce::canonicalize(found)?;
        check_library(&found)?;
        if is_real_dir(&self.standard) && has_library(&self.standard) {
            return Err(MoveError::StandardFolderHasLibrary(self.standard.clone()));
        }
        if !is_readable {
            self.keep_unreadable_state()?;
        }
        for folder in left {
            if folder != self.standard && folder != found && !state.kept_copies.contains(&folder) {
                state.kept_copies.push(folder);
            }
        }
        state.pending = None;
        state.current = Some(FolderRecord {
            id: id.clone(),
            folder: found.clone(),
        });
        self.write_state(&state)?;
        self.link_standard_to(&found, &id)?;
        Ok(found)
    }

    fn link_standard_to(&self, folder: &Path, id: &str) -> Result<(), MoveError> {
        if is_link(&self.standard) && same_folder(&self.standard, folder) {
            return Ok(());
        }
        let staging = self.prepare_link_to(folder, id)?;
        self.clear_standard_path(id)?;
        rename_folder(&staging, &self.standard)?;
        Ok(())
    }

    fn record_phase(&self, state: &mut DataFolderState, phase: Phase) -> Result<(), MoveError> {
        if let Some(pending) = &mut state.pending {
            pending.phase = phase;
        }
        self.write_state(state)
    }

    fn forget_copy(&self, state: &mut DataFolderState, plan: &Plan) -> Result<(), MoveError> {
        let partial = plan.partial();
        let phase = state
            .pending
            .as_ref()
            .map_or(Phase::Switching, |pending| pending.phase);
        if let Err(error) = self.remove_copy(plan, phase) {
            log::warn!("The copy of the data folder is kept: {error:?}");
        }
        if !path_is_free(&partial) && !state.kept_copies.contains(&partial) {
            state.kept_copies.push(partial);
        }
        state.pending = None;
        self.write_state(state)
    }

    fn remove_copy(&self, plan: &Plan, phase: Phase) -> Result<(), MoveError> {
        let partial = plan.partial();
        if path_is_free(&partial) {
            return Ok(());
        }
        if !is_id(&plan.id) || !is_real_dir(&partial) {
            return Err(Refusal::OwnFolder.into());
        }
        let original = self.original(plan)?.ok_or(MoveError::NoCompleteLibrary)?;
        let was_complete =
            phase == Phase::Switching || has_marker(&partial, &plan.id, MarkerRole::Library);
        if was_complete && compare_libraries(&original, &partial)? != Comparison::Same {
            return Err(MoveError::CopyDiffers);
        }
        Ok(fs::remove_dir_all(&partial)?)
    }

    fn original(&self, plan: &Plan) -> Result<Option<PathBuf>, MoveError> {
        let copies: Vec<PathBuf> = [plan.partial(), plan.destination.clone()]
            .iter()
            .filter(|copy| is_real_dir(copy))
            .filter_map(|copy| fs::canonicalize(copy).ok())
            .collect();
        for folder in [plan.aside(), plan.source.clone()] {
            if !is_real_dir(&folder) || has_marker(&folder, &plan.id, MarkerRole::Library) {
                continue;
            }
            let real = fs::canonicalize(&folder)?;
            if copies
                .iter()
                .any(|copy| copy.starts_with(&real) || real.starts_with(copy))
            {
                continue;
            }
            match check_library(&folder) {
                Ok(()) => return Ok(Some(folder)),
                Err(MoveError::InUse) => return Err(MoveError::InUse),
                Err(_) => {}
            }
        }
        Ok(None)
    }

    fn copy_library(
        &self,
        state: &mut DataFolderState,
        plan: &Plan,
        rules: &TargetRules,
        observe: &mut Observer<'_>,
    ) -> Result<Vec<LockedDatabase>, MoveError> {
        self.check_source(state)?;
        if plan.linked {
            check_placement(&plan.destination, &self.with_own_folders(state, rules))?;
        }
        let partial = plan.partial();
        self.remove_copy(plan, Phase::Copying)?;
        let locks = lock_databases(&plan.source)?;
        let entries = scan_tree(&plan.source)?;
        observe(Event::Reached(Step::Locked))?;

        let total = total_bytes(&plan.source, &entries, &locks)?;
        let parent = partial
            .parent()
            .ok_or_else(|| MoveError::Io("The new folder has no parent folder".to_string()))?;
        if fs2::available_space(parent)? < needed_space(total) {
            return Err(Refusal::NotEnoughSpace.into());
        }
        self.record_phase(state, Phase::Copying)?;
        fs::create_dir(&partial)?;
        crate::data_folder_target::restrict_folder_to_owner(&partial).map_err(MoveError::Io)?;
        observe(Event::Reached(Step::CopyStarted))?;
        try_database_in(&partial)?;

        let mut progress = Progress {
            done: 0,
            total,
            observe,
        };
        copy_tree(&plan.source, &partial, &entries, &mut progress)?;
        for database in &locks {
            copy_database(database, &partial.join(&database.relative), &mut progress)?;
        }
        observe(Event::Reached(Step::FilesCopied))?;

        check_copy_with(&plan.source, &partial, &entries, &locks, &mut || {
            observe(Event::Checking)
        })?;
        write_marker(&partial, &plan.id, MarkerRole::Library)?;
        sync_tree_dirs(&partial, &entries);
        observe(Event::Reached(Step::CopyChecked))?;
        Ok(locks)
    }

    fn switch(
        &self,
        state: &mut DataFolderState,
        plan: &Plan,
        original: Option<(PathBuf, Vec<LockedDatabase>)>,
        unlock_before_rename: bool,
        observe: &mut Observer<'_>,
    ) -> Result<(), MoveError> {
        if plan.linked {
            if plan.partial().is_dir() {
                remove_empty_folder(&plan.destination)?;
                rename_folder(&plan.partial(), &plan.destination)?;
            }
            observe(Event::Reached(Step::DestinationNamed))?;
            self.prepare_link_to(&plan.destination, &plan.id)?;
            observe(Event::Reached(Step::LinkPrepared))?;
        }

        if let Some((original, locks)) = original {
            set_original_aside(plan, &original, locks, unlock_before_rename)?;
        }
        observe(Event::Reached(Step::SourceSetAside))?;

        self.clear_standard_path(&plan.id)?;
        observe(Event::Reached(Step::StandardPathCleared))?;
        if plan.linked {
            rename_folder(&self.link_staging(&plan.id), &self.standard)?;
        } else {
            rename_folder(&plan.partial(), &self.standard)?;
        }
        observe(Event::Reached(Step::LibraryPlaced))?;
        self.finish(state, plan, observe)
    }

    fn finish(
        &self,
        state: &mut DataFolderState,
        plan: &Plan,
        observe: &mut Observer<'_>,
    ) -> Result<(), MoveError> {
        self.check_placed_library(plan)?;
        let aside = plan.aside();
        if path_is_free(&aside) && self.original(plan)?.as_ref() == Some(&plan.source) {
            rename_folder(&plan.source, &aside)?;
        }
        let holds_library = is_real_dir(&aside) && has_library(&aside);
        if holds_library {
            if let Err(error) = write_marker(&aside, &plan.id, MarkerRole::OldCopy) {
                log::warn!("The old copy of the data folder could not be marked: {error:?}");
            }
        }
        observe(Event::Reached(Step::OldCopyMarked))?;
        let previous = state.clone();
        if holds_library || !is_real_dir(&aside) {
            state.old_copies.push(OldCopy {
                id: plan.id.clone(),
                folder: aside,
                library_id: state.current.as_ref().map(|current| current.id.clone()),
            });
        }
        state.current = plan.linked.then(|| FolderRecord {
            id: plan.id.clone(),
            folder: plan.destination.clone(),
        });
        state.pending = None;
        self.write_state(state).inspect_err(|_| *state = previous)
    }

    fn check_placed_library(&self, plan: &Plan) -> Result<(), MoveError> {
        if !self.is_placed(plan) {
            return Err(MoveError::CopyDiffers);
        }
        check_library(&self.standard).map_err(|error| match error {
            MoveError::SourceDamaged => MoveError::CopyDiffers,
            error => error,
        })
    }

    fn is_placed(&self, plan: &Plan) -> bool {
        self.has_placed_marker(plan) && has_library(&self.standard)
    }

    fn has_placed_marker(&self, plan: &Plan) -> bool {
        is_link(&self.standard) == plan.linked
            && has_marker(&self.standard, &plan.id, MarkerRole::Library)
    }

    fn resume_switch(
        &self,
        state: &mut DataFolderState,
        plan: &Plan,
        unlock_before_rename: bool,
        observe: &mut Observer<'_>,
    ) -> Result<(), MoveError> {
        if self.is_placed(plan) {
            return self.finish(state, plan, observe);
        }
        let staged = plan.staged();
        let Some(original) = self.original(plan)? else {
            if !is_real_dir(&staged) || !has_marker(&staged, &plan.id, MarkerRole::Library) {
                return Err(MoveError::NoCompleteLibrary);
            }
            check_library(&staged)?;
            return self.switch(state, plan, None, unlock_before_rename, observe);
        };
        let locks = lock_databases(&original)?;
        let checked = if is_real_dir(&staged) {
            scan_tree(&original)
                .and_then(|entries| check_copy(&original, &staged, &entries, &locks))
        } else {
            Err(MoveError::CopyDiffers)
        };
        let switched = checked.and_then(|()| {
            self.switch(
                state,
                plan,
                Some((original, locks)),
                unlock_before_rename,
                observe,
            )
        });
        if let Err(error) = switched {
            self.undo_switch(state, plan)?;
            return Err(error);
        }
        Ok(())
    }

    fn undo_switch(&self, state: &mut DataFolderState, plan: &Plan) -> Result<(), MoveError> {
        let original = self.original(plan)?.ok_or(MoveError::NoCompleteLibrary)?;
        if self.has_placed_marker(plan)
            && compare_libraries(&original, &self.standard)? == Comparison::Changed
        {
            return Err(MoveError::NewFolderInUse);
        }
        self.restore_source_marker(state, &original, &plan.id)?;
        if original != plan.source {
            if plan.source != self.standard {
                remove_empty_folder(&plan.source)?;
            }
            self.clear_standard_path(&plan.id)?;
            rename_folder(&original, &plan.source)?;
        }
        if plan.source != self.standard && !same_folder(&self.standard, &plan.source) {
            self.clear_standard_path(&plan.id)?;
            create_folder_link(&plan.source, &self.standard)?;
            sync_parent(&self.standard);
        }
        let staging = self.link_staging(&plan.id);
        if is_link(&staging) {
            remove_folder_link(&staging)?;
        } else {
            let _ = fs::remove_dir(&staging);
        }
        if plan.linked
            && is_real_dir(&plan.destination)
            && has_marker(&plan.destination, &plan.id, MarkerRole::Library)
        {
            rename_folder(&plan.destination, &plan.partial())?;
        }
        self.forget_copy(state, plan)
    }

    fn restore_source_marker(
        &self,
        state: &DataFolderState,
        original: &Path,
        id: &str,
    ) -> Result<(), MoveError> {
        if !has_marker(original, id, MarkerRole::OldCopy) {
            return Ok(());
        }
        match &state.current {
            Some(current) => write_marker(original, &current.id, MarkerRole::Library),
            None => Ok(fs::remove_file(original.join(MARKER_FILE_NAME))?),
        }
    }

    fn clear_standard_path(&self, id: &str) -> Result<(), MoveError> {
        if path_is_free(&self.standard) {
            return Ok(());
        }
        if is_link(&self.standard) {
            remove_folder_link(&self.standard)?;
        } else if has_marker(&self.standard, id, MarkerRole::Library) {
            rename_folder(
                &self.standard,
                &with_suffix(&self.standard, &partial_suffix(id)),
            )?;
        } else if fs::remove_dir(&self.standard).is_err() {
            let kept = (0..u32::MAX)
                .map(|number| with_suffix(&self.standard, &format!(".found-{id}-{number}")))
                .find(|candidate| path_is_free(candidate))
                .ok_or(MoveError::NoCompleteLibrary)?;
            rename_folder(&self.standard, &kept)?;
        }
        sync_parent(&self.standard);
        Ok(())
    }

    pub(crate) fn delete_old_copy(&self, id: &str) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        let record = state
            .old_copies
            .iter()
            .find(|copy| copy.id == id)
            .cloned()
            .ok_or(MoveError::NothingRequested)?;
        if path_is_free(&record.folder) {
            return Err(MoveError::OldCopyNotConnected);
        }
        self.check_old_copy_may_go(&state, &record)?;
        fs::remove_dir_all(&record.folder).inspect_err(|_| {
            let _ = write_marker(&record.folder, id, MarkerRole::OldCopy);
        })?;
        state.old_copies.retain(|copy| copy.id != id);
        self.write_state(&state)
    }

    fn check_old_copy_may_go(
        &self,
        state: &DataFolderState,
        record: &OldCopy,
    ) -> Result<(), MoveError> {
        let named = is_id(&record.id)
            && record
                .folder
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(&old_copy_suffix(&record.id)));
        let marked = has_marker(&record.folder, &record.id, MarkerRole::OldCopy)
            || record
                .library_id
                .as_ref()
                .is_some_and(|id| has_marker(&record.folder, id, MarkerRole::Library));
        if !named || !marked {
            return Err(Refusal::OwnFolder.into());
        }
        self.check_folder_may_go(state, &record.folder)
    }

    fn check_folder_may_go(&self, state: &DataFolderState, folder: &Path) -> Result<(), MoveError> {
        let real = fs::canonicalize(folder)?;
        let library = self.library_folder(state);
        let overlaps_library = [
            self.standard.clone(),
            library.clone(),
            self.config_dir.clone(),
        ]
        .iter()
        .filter_map(|other| fs::canonicalize(other).ok())
        .any(|other| other.starts_with(&real) || real.starts_with(&other));
        if !is_real_dir(folder)
            || overlaps_library
            || self.check_at_startup() != StartupCheck::Ready
            || check_library(&library).is_err()
        {
            return Err(Refusal::OwnFolder.into());
        }
        Ok(())
    }
}

fn needed_space(size: u64) -> u64 {
    size.saturating_add(size / 20).saturating_add(SPARE_BYTES)
}

fn same_folder(left: &Path, right: &Path) -> bool {
    match (fs::canonicalize(left), fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

fn remove_empty_folder(folder: &Path) -> Result<(), MoveError> {
    if path_is_free(folder) {
        return Ok(());
    }
    if !is_real_dir(folder) {
        return Err(Refusal::NotEmpty.into());
    }
    fs::remove_dir(folder).map_err(|_| Refusal::NotEmpty.into())
}

fn set_original_aside(
    plan: &Plan,
    original: &Path,
    locks: Vec<LockedDatabase>,
    unlock_before_rename: bool,
) -> Result<(), MoveError> {
    let aside = plan.aside();
    if original == aside {
        return Ok(());
    }
    remove_empty_folder(&aside)?;
    let held = (!unlock_before_rename).then_some(locks);
    rename_folder(original, &aside)?;
    if held.is_some() {
        return Ok(());
    }
    let reopened = lock_databases(&aside)?;
    check_copy(&aside, &plan.staged(), &scan_tree(&aside)?, &reopened).map_err(
        |error| match error {
            MoveError::CopyDiffers => MoveError::SourceChanged,
            error => error,
        },
    )
}

fn compare_libraries(original: &Path, copy: &Path) -> Result<Comparison, MoveError> {
    if matches!(lock_databases(copy), Err(MoveError::InUse)) {
        return Ok(Comparison::Changed);
    }
    let locks = lock_databases(original)?;
    let compared =
        scan_tree(original).and_then(|entries| check_copy(original, copy, &entries, &locks));
    Ok(match compared {
        Ok(()) => Comparison::Same,
        Err(MoveError::CopyDiffers) if check_library(copy).is_ok() => Comparison::Changed,
        Err(_) => Comparison::Unknown,
    })
}

fn companion_name(file_name: &str) -> Option<&str> {
    DATABASE_COMPANION_SUFFIXES
        .iter()
        .find_map(|suffix| file_name.strip_suffix(suffix))
}

fn is_database_file(relative: &Path) -> bool {
    relative
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name == DB_FILE_NAME || companion_name(name) == Some(DB_FILE_NAME))
}

fn scan_tree(root: &Path) -> Result<Vec<TreeEntry>, MoveError> {
    let mut entries = Vec::new();
    let mut folders = vec![PathBuf::new()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(root.join(&folder))? {
            let entry = entry?;
            let relative = folder.join(entry.file_name());
            let metadata = fs::symlink_metadata(entry.path())?;
            let kind = metadata.file_type();
            if kind.is_symlink() || !(kind.is_dir() || kind.is_file()) {
                return Err(MoveError::SourceHasLink);
            }
            if relative == Path::new(MARKER_FILE_NAME)
                || (kind.is_file() && is_database_file(&relative))
            {
                continue;
            }
            if kind.is_dir() {
                folders.push(relative.clone());
            }
            entries.push(TreeEntry {
                relative,
                is_dir: kind.is_dir(),
                length: if kind.is_dir() { 0 } else { metadata.len() },
                modified: if kind.is_dir() {
                    None
                } else {
                    metadata.modified().ok()
                },
            });
        }
    }
    entries.sort_by(|left, right| left.relative.cmp(&right.relative));
    Ok(entries)
}

fn database_paths(root: &Path) -> Result<Vec<PathBuf>, MoveError> {
    let mut found = Vec::new();
    let mut folders = vec![PathBuf::new()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(root.join(&folder))? {
            let entry = entry?;
            let relative = folder.join(entry.file_name());
            let kind = fs::symlink_metadata(entry.path())?.file_type();
            if kind.is_dir() && !kind.is_symlink() {
                folders.push(relative);
            } else if kind.is_file() && entry.file_name() == DB_FILE_NAME {
                found.push(relative);
            }
        }
    }
    found.sort();
    Ok(found)
}

fn open_database(path: &Path) -> Result<Connection, MoveError> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    connection.busy_timeout(LOCK_WAIT)?;
    connection.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    Ok(connection)
}

fn check_library(folder: &Path) -> Result<(), MoveError> {
    if !has_library(folder) {
        return Err(MoveError::SourceHasNoLibrary);
    }
    for relative in database_paths(folder)? {
        let result: String = open_database(&folder.join(relative))?.query_row(
            "PRAGMA integrity_check",
            [],
            |row| row.get(0),
        )?;
        if result != "ok" {
            return Err(MoveError::SourceDamaged);
        }
    }
    Ok(())
}

pub(crate) fn describe_library(folder: &Path) -> Result<LibrarySummary, MoveError> {
    check_library(folder)?;
    let mut summary = LibrarySummary {
        folder: folder.to_path_buf(),
        tasks: 0,
        projects: 0,
        last_change: None,
        is_empty: true,
    };
    for relative in database_paths(folder)? {
        let connection = open_database(&folder.join(relative))?;
        for (table, live) in [
            ("tasks", &mut summary.tasks),
            ("projects", &mut summary.projects),
        ] {
            let (rows, live_rows, last_change): (i64, i64, Option<String>) = connection.query_row(
                &format!(
                    "SELECT count(*),
                            count(CASE WHEN deletedAt IS NULL AND purgedAt IS NULL THEN 1 END),
                            max(updatedAt)
                     FROM {table}"
                ),
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            *live += live_rows;
            summary.is_empty &= rows == 0;
            summary.last_change = summary.last_change.max(last_change);
        }
    }
    Ok(summary)
}

fn lock_databases(root: &Path) -> Result<Vec<LockedDatabase>, MoveError> {
    database_paths(root)?
        .into_iter()
        .map(|relative| {
            let connection = open_database(&root.join(&relative))?;
            connection.query_row("PRAGMA locking_mode = EXCLUSIVE", [], |_| Ok(()))?;
            connection.execute_batch("BEGIN EXCLUSIVE; COMMIT;")?;
            Ok(LockedDatabase {
                relative,
                connection,
            })
        })
        .collect()
}

fn total_bytes(
    root: &Path,
    entries: &[TreeEntry],
    databases: &[LockedDatabase],
) -> Result<u64, MoveError> {
    let mut total: u64 = entries.iter().map(|entry| entry.length).sum();
    for database in databases {
        total += fs::metadata(root.join(&database.relative))?.len();
    }
    Ok(total)
}

struct Progress<'a, 'b> {
    done: u64,
    total: u64,
    observe: &'a mut Observer<'b>,
}

impl Progress<'_, '_> {
    fn add(&mut self, bytes: u64) -> Result<(), MoveError> {
        self.done += bytes;
        (self.observe)(Event::Bytes {
            done: self.done.min(self.total),
            total: self.total,
        })
    }
}

fn copy_tree(
    source: &Path,
    target: &Path,
    entries: &[TreeEntry],
    progress: &mut Progress<'_, '_>,
) -> Result<(), MoveError> {
    for entry in entries {
        let from = source.join(&entry.relative);
        let to = target.join(&entry.relative);
        if entry.is_dir {
            fs::create_dir(&to)?;
        } else {
            copy_file(&from, &to, entry.modified, progress)?;
        }
        #[cfg(unix)]
        let _ = fs::set_permissions(&to, fs::metadata(&from)?.permissions());
    }
    Ok(())
}

#[cfg(windows)]
fn downloaded_mark_path(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(":Zone.Identifier");
    name.into()
}

#[cfg(windows)]
fn read_downloaded_mark(file: &Path) -> io::Result<Option<Vec<u8>>> {
    use windows_sys::Win32::Foundation::ERROR_INVALID_NAME;

    match fs::read(downloaded_mark_path(file)) {
        Ok(mark) => Ok(Some(mark)),
        Err(error)
            if error.kind() == io::ErrorKind::NotFound
                || error.raw_os_error() == Some(ERROR_INVALID_NAME as i32) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[cfg(not(windows))]
fn read_downloaded_mark(_file: &Path) -> io::Result<Option<Vec<u8>>> {
    Ok(None)
}

#[cfg(windows)]
fn copy_downloaded_mark(from: &Path, to: &Path) -> Result<(), MoveError> {
    use windows_sys::Win32::Foundation::ERROR_INVALID_NAME;

    let Some(mark) = read_downloaded_mark(from)? else {
        return Ok(());
    };
    let mut copy = File::create_new(downloaded_mark_path(to)).map_err(|error| {
        if error.raw_os_error() == Some(ERROR_INVALID_NAME as i32) {
            MoveError::Refused(Refusal::UnsupportedName)
        } else {
            error.into()
        }
    })?;
    copy.write_all(&mark)?;
    copy.sync_all()?;
    Ok(())
}

#[cfg(not(windows))]
fn copy_downloaded_mark(_from: &Path, _to: &Path) -> Result<(), MoveError> {
    Ok(())
}

fn copy_file(
    from: &Path,
    to: &Path,
    modified: Option<SystemTime>,
    progress: &mut Progress<'_, '_>,
) -> Result<(), MoveError> {
    let mut reader = File::open(from)?;
    let mut writer = OpenOptions::new().write(true).create_new(true).open(to)?;
    copy_downloaded_mark(from, to)?;
    let mut buffer = vec![0u8; COPY_BUFFER_BYTES];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        writer.write_all(&buffer[..read])?;
        progress.add(read as u64)?;
    }
    if let Some(modified) = modified {
        writer.set_modified(modified)?;
    }
    writer.sync_all()?;
    Ok(())
}

fn copy_database(
    database: &LockedDatabase,
    to: &Path,
    progress: &mut Progress<'_, '_>,
) -> Result<(), MoveError> {
    let page_bytes: u64 = database
        .connection
        .query_row("PRAGMA page_size", [], |row| row.get::<_, i64>(0))?
        as u64;
    let mut target = Connection::open(to)?;
    {
        let backup = Backup::new(&database.connection, &mut target)?;
        loop {
            let outcome = backup.step(BACKUP_PAGES_PER_STEP)?;
            progress.add(BACKUP_PAGES_PER_STEP as u64 * page_bytes)?;
            match outcome {
                StepResult::Done => break,
                StepResult::More => {}
                _ => return Err(MoveError::InUse),
            }
        }
    }
    target
        .close()
        .map_err(|(_, error)| MoveError::from(error))?;
    OpenOptions::new().write(true).open(to)?.sync_all()?;
    Ok(())
}

fn try_database_in(folder: &Path) -> Result<(), MoveError> {
    let path = folder.join(TRIAL_DATABASE_NAME);
    let trial = || -> rusqlite::Result<i64> {
        let connection = Connection::open(&path)?;
        let _: String = connection.query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))?;
        connection.execute_batch("CREATE TABLE trial(value); INSERT INTO trial VALUES (1);")?;
        let second = Connection::open(&path)?;
        second.query_row("SELECT count(*) FROM trial", [], |row| row.get(0))
    };
    let works = trial() == Ok(1);
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(folder.join(format!("{TRIAL_DATABASE_NAME}{suffix}")));
    }
    works
        .then_some(())
        .ok_or_else(|| Refusal::DatabaseDoesNotWork.into())
}

fn hash_file(path: &Path) -> Result<[u8; 32], MoveError> {
    let mut reader = File::open(path)?;
    let mut hasher = Sha256::new();
    io::copy(&mut reader, &mut hasher)?;
    Ok(hasher.finalize().into())
}

fn hash_value(hasher: &mut Sha256, value: ValueRef<'_>) {
    let (tag, bytes): (u8, &[u8]) = match value {
        ValueRef::Null => (0, &[]),
        ValueRef::Integer(number) => {
            hasher.update([1]);
            hasher.update(number.to_le_bytes());
            return;
        }
        ValueRef::Real(number) => {
            hasher.update([2]);
            hasher.update(number.to_bits().to_le_bytes());
            return;
        }
        ValueRef::Text(text) => (3, text),
        ValueRef::Blob(blob) => (4, blob),
    };
    hasher.update([tag]);
    hasher.update((bytes.len() as u64).to_le_bytes());
    hasher.update(bytes);
}

fn hash_rows(connection: &Connection, sql: &str, hasher: &mut Sha256) -> Result<(), MoveError> {
    let mut statement = connection.prepare(sql)?;
    let columns = statement.column_count();
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        for column in 0..columns {
            hash_value(hasher, row.get_ref(column)?);
        }
        hasher.update([0xff]);
    }
    Ok(())
}

fn hash_database(connection: &Connection) -> Result<[u8; 32], MoveError> {
    let mut hasher = Sha256::new();
    hash_rows(
        connection,
        "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
        &mut hasher,
    )?;
    let tables: Vec<String> = connection
        .prepare(
            "SELECT name FROM sqlite_master
             WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%'
             ORDER BY name",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for table in tables {
        hasher.update(table.as_bytes());
        hash_rows(
            connection,
            &format!("SELECT * FROM \"{}\"", table.replace('"', "\"\"")),
            &mut hasher,
        )?;
    }
    Ok(hasher.finalize().into())
}

fn is_intact(connection: &Connection) -> bool {
    connection
        .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
        .is_ok_and(|result| result == "ok")
}

fn check_database_copy(database: &LockedDatabase, copy: &Path) -> Result<(), MoveError> {
    let connection = Connection::open_with_flags(copy, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|_| MoveError::CopyDiffers)?;
    if !is_intact(&database.connection) {
        return Err(MoveError::SourceDamaged);
    }
    if !is_intact(&connection)
        || hash_database(&connection).ok() != Some(hash_database(&database.connection)?)
    {
        return Err(MoveError::CopyDiffers);
    }
    Ok(())
}

fn check_copy(
    source: &Path,
    copy: &Path,
    entries: &[TreeEntry],
    databases: &[LockedDatabase],
) -> Result<(), MoveError> {
    check_copy_with(source, copy, entries, databases, &mut || Ok(()))
}

fn check_copy_with(
    source: &Path,
    copy: &Path,
    entries: &[TreeEntry],
    databases: &[LockedDatabase],
    before_each: &mut dyn FnMut() -> Result<(), MoveError>,
) -> Result<(), MoveError> {
    let described = |list: &[TreeEntry]| -> BTreeSet<(PathBuf, bool, u64)> {
        list.iter()
            .map(|entry| (entry.relative.clone(), entry.is_dir, entry.length))
            .collect()
    };
    let expected_databases: Vec<PathBuf> = databases
        .iter()
        .map(|database| database.relative.clone())
        .collect();
    if described(&scan_tree(copy)?) != described(entries)
        || database_paths(copy)? != expected_databases
    {
        return Err(MoveError::CopyDiffers);
    }
    for entry in entries.iter().filter(|entry| !entry.is_dir) {
        before_each()?;
        let (original, copied) = (source.join(&entry.relative), copy.join(&entry.relative));
        if hash_file(&original)? != hash_file(&copied)?
            || read_downloaded_mark(&original)? != read_downloaded_mark(&copied)?
        {
            return Err(MoveError::CopyDiffers);
        }
    }
    for database in databases {
        before_each()?;
        check_database_copy(database, &copy.join(&database.relative))?;
    }
    if scan_tree(source)? != entries {
        return Err(MoveError::SourceChanged);
    }
    Ok(())
}

fn sync_tree_dirs(root: &Path, entries: &[TreeEntry]) {
    for entry in entries.iter().filter(|entry| entry.is_dir) {
        crate::storage_layout::sync_dir(&root.join(&entry.relative));
    }
    crate::storage_layout::sync_dir(root);
}

#[cfg(test)]
pub(crate) fn linked_data_folder(root: &Path) -> (PathBuf, PathBuf) {
    let real = root.join("drive").join("Mindwtr");
    let link = root.join("profile").join("data");
    fs::create_dir_all(&real).unwrap();
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    create_folder_link(&real, &link).unwrap();
    (link, real)
}

#[cfg(test)]
#[path = "data_folder_tests.rs"]
mod tests;
