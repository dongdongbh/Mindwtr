use super::*;
use crate::DATA_FILE_NAME;

const SNAPSHOT_FOLDER_NAME: &str = "snapshots";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Placement {
    id: String,
    from: Option<PathBuf>,
    to: PathBuf,
    record: Option<FolderRecord>,
    before: Box<DataFolderState>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Look {
    pub(crate) language: String,
    pub(crate) theme: String,
    pub(crate) text_size: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LinkRepair {
    Repaired,
    TwoLibraries { standard: PathBuf, moved: PathBuf },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedCopy {
    pub(crate) tasks: usize,
    pub(crate) last_change: Option<String>,
}

fn has_library_traces(folder: &Path) -> bool {
    let has_snapshot = fs::read_dir(folder.join(SNAPSHOT_FOLDER_NAME))
        .is_ok_and(|mut entries| entries.next().is_some());
    has_snapshot
        || [
            DB_FILE_NAME.to_string(),
            format!("{DB_FILE_NAME}-wal"),
            DATA_FILE_NAME.to_string(),
        ]
        .iter()
        .any(|name| folder.join(name).exists())
}

fn free_sibling(path: &Path, id: &str) -> Result<PathBuf, MoveError> {
    (0..u32::MAX)
        .map(|number| with_suffix(path, &format!(".found-{id}-{number}")))
        .find(|candidate| path_is_free(candidate))
        .ok_or(MoveError::NoCompleteLibrary)
}

pub(crate) fn find_saved_copy(folder: &Path) -> Option<SavedCopy> {
    let raw = fs::read_to_string(folder.join(DATA_FILE_NAME)).ok()?;
    let data: serde_json::Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let rows = |name: &str| data.get(name).and_then(|rows| rows.as_array());
    let text = |row: &serde_json::Value, name: &str| {
        row.get(name)
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let tasks = rows("tasks")?;
    let projects = rows("projects")?;
    if tasks.is_empty() && projects.is_empty() {
        return None;
    }
    Some(SavedCopy {
        tasks: tasks
            .iter()
            .filter(|task| text(task, "deletedAt").is_none() && text(task, "purgedAt").is_none())
            .count(),
        last_change: tasks
            .iter()
            .chain(projects)
            .filter_map(|row| text(row, "updatedAt"))
            .max(),
    })
}

impl Places {
    pub(crate) fn restore_saved_copy(&self) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        let folder = self.library_folder(&state);
        if has_library(&folder) {
            return Err(MoveError::AnotherLibraryInPlace);
        }
        find_saved_copy(&folder).ok_or(MoveError::NoCompleteLibrary)?;
        state.library_change = Some(new_id());
        self.write_state(&state)?;
        let id = new_id();
        for suffix in DATABASE_COMPANION_SUFFIXES {
            let companion = folder.join(format!("{DB_FILE_NAME}{suffix}"));
            if !path_is_free(&companion) {
                rename_folder(&companion, &free_sibling(&companion, &id)?)?;
            }
        }
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(folder.join(DB_FILE_NAME))?
            .sync_all()?;
        Ok(())
    }

    pub(crate) fn repair_link(&self) -> Result<LinkRepair, MoveError> {
        let mut state = self.read_state()?;
        let current = state.current.clone().ok_or(MoveError::NothingRequested)?;
        if has_library_traces(&self.standard) && !same_folder(&self.standard, &current.folder) {
            match check_library(&self.standard) {
                Ok(()) => {
                    return Ok(LinkRepair::TwoLibraries {
                        standard: self.standard.clone(),
                        moved: current.folder,
                    })
                }
                Err(MoveError::InUse) => return Err(MoveError::InUse),
                Err(_) => {}
            }
        }
        self.point_to(&mut state, &current)?;
        Ok(LinkRepair::Repaired)
    }

    fn point_to(
        &self,
        state: &mut DataFolderState,
        record: &FolderRecord,
    ) -> Result<(), MoveError> {
        self.set_standard_aside(state, &record.id)?;
        self.link_standard_to(&record.folder, &record.id)
    }

    fn set_standard_aside(&self, state: &mut DataFolderState, id: &str) -> Result<(), MoveError> {
        let is_filled =
            is_real_dir(&self.standard) && fs::read_dir(&self.standard)?.next().is_some();
        if !is_filled {
            return Ok(());
        }
        let found = free_sibling(&self.standard, id)?;
        state.kept_copies.push(found.clone());
        self.write_state(state)?;
        rename_folder(&self.standard, &found)?;
        Ok(())
    }

    pub(crate) fn adopt_link_with_same_id(&self) -> Result<bool, MoveError> {
        let mut state = self.read_state()?;
        let Some(current) = state.current.as_mut() else {
            return Ok(false);
        };
        if current.folder.is_dir()
            || !is_link(&self.standard)
            || !has_marker(&self.standard, &current.id, MarkerRole::Library)
            || check_library(&self.standard).is_err()
        {
            return Ok(false);
        }
        current.folder = dunce::canonicalize(&self.standard)?;
        self.write_state(&state)?;
        Ok(true)
    }

    pub(crate) fn rebuild_state(&self) -> Result<bool, MoveError> {
        if self.read_state().is_ok() || check_library(&self.standard).is_err() {
            return Ok(false);
        }
        let current = if is_link(&self.standard) {
            match read_marker(&self.standard) {
                Some(marker) if marker.role == MarkerRole::Library && is_id(&marker.id) => {
                    Some(FolderRecord {
                        id: marker.id,
                        folder: dunce::canonicalize(&self.standard)?,
                    })
                }
                _ => return Ok(false),
            }
        } else {
            None
        };
        self.keep_unreadable_state()?;
        self.write_state(&DataFolderState {
            current,
            ..DataFolderState::default()
        })?;
        Ok(true)
    }

    pub(super) fn replace_unreadable_state(&self) -> Result<(), MoveError> {
        self.keep_unreadable_state()?;
        self.write_state(&DataFolderState::default())
    }

    pub(super) fn keep_unreadable_state(&self) -> Result<(), MoveError> {
        let state = self.state_path();
        Ok(fs::copy(&state, free_sibling(&state, &new_id())?).map(|_| ())?)
    }

    pub(crate) fn newest_old_copy(&self) -> Result<Option<(String, LibrarySummary)>, MoveError> {
        Ok(self
            .read_state()
            .unwrap_or_default()
            .old_copies
            .iter()
            .filter(|copy| is_real_dir(&copy.folder))
            .filter_map(|copy| Some((copy.id.clone(), describe_library(&copy.folder).ok()?)))
            .max_by(|left, right| left.1.last_change.cmp(&right.1.last_change)))
    }

    pub(super) fn leave_current_folder(&self) -> Result<DataFolderState, MoveError> {
        if self.read_state().is_err() {
            self.keep_unreadable_state()?;
            return Ok(DataFolderState::default());
        }
        let mut state = self.read_state()?;
        if state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        let mut left: Vec<PathBuf> = Vec::new();
        if state.pending.is_some() {
            let (plan, phase) = self.plan(&state)?;
            if phase == Phase::Requested || self.original(&plan)?.is_some() {
                return Err(MoveError::AlreadyPending);
            }
            left.extend([plan.aside(), plan.partial(), plan.source, plan.destination]);
            left.retain(|folder| *folder != self.standard);
        }
        if let Some(current) = state.current.take() {
            left.push(current.folder.clone());
            state.left_folder = Some(current);
        }
        for folder in left {
            if !state.kept_copies.contains(&folder) {
                state.kept_copies.push(folder);
            }
        }
        state.pending = None;
        Ok(state)
    }

    pub(crate) fn start_empty(&self) -> Result<(), MoveError> {
        self.check_that_nothing_is_reachable()?;
        let state = self.leave_current_folder()?;
        self.place(
            state,
            Placement {
                id: new_id(),
                from: None,
                to: self.standard.clone(),
                record: None,
                before: Box::default(),
            },
        )
    }

    pub(crate) fn start_with_old_copy(&self, id: &str) -> Result<(), MoveError> {
        self.check_that_nothing_is_reachable()?;
        let mut state = self.leave_current_folder()?;
        let copy = state
            .old_copies
            .iter()
            .find(|copy| copy.id == id && is_id(id))
            .cloned()
            .ok_or(MoveError::NothingRequested)?;
        if !is_real_dir(&copy.folder) {
            return Err(MoveError::OldCopyNotConnected);
        }
        check_library(&copy.folder)?;
        state.old_copies.retain(|other| other.id != id);
        let placement = self.placement_of(&copy.folder, &old_copy_suffix(id), id);
        self.place(state, placement)
    }

    pub(crate) fn open_kept_copy(&self, folder: &Path) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_some() || state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        if !state.kept_copies.iter().any(|kept| kept == folder) || !is_real_dir(folder) {
            return Err(MoveError::NothingRequested);
        }
        if !describe_library(&self.library_folder(&state))?.is_empty {
            return Err(MoveError::AnotherLibraryInPlace);
        }
        check_library(folder)?;
        let id = read_marker(folder)
            .filter(|marker| marker.role == MarkerRole::Library && is_id(&marker.id))
            .map(|marker| marker.id)
            .unwrap_or_else(new_id);
        state.kept_copies.retain(|kept| kept != folder);
        state.left_folder = None;
        if let Some(current) = state.current.take() {
            state.kept_copies.push(current.folder);
        }
        let placement = self.placement_of(folder, &partial_suffix(&id), &id);
        self.place(state, placement)
    }

    pub(crate) fn keep_folder_in_use(&self) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        state.left_folder = None;
        self.write_state(&state)
    }

    pub(crate) fn choose_standard_library(&self) -> Result<(), MoveError> {
        if matches!(self.check_at_startup(), StartupCheck::LeftFolderBack(_)) {
            return self.keep_folder_in_use();
        }
        if !is_real_dir(&self.standard) {
            return Err(MoveError::NothingRequested);
        }
        check_library(&self.standard)?;
        let mut state = self.leave_current_folder()?;
        state.left_folder = None;
        state.library_change = Some(new_id());
        self.write_state(&state)
    }

    pub(crate) fn choose_moved_library(&self) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_some() || state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        let current = match self.check_at_startup() {
            StartupCheck::LeftFolderBack(left) => left,
            _ => state.current.clone().ok_or(MoveError::NothingRequested)?,
        };
        if !has_marker(&current.folder, &current.id, MarkerRole::Library) {
            return Err(MoveError::NotTheMissingFolder);
        }
        check_library(&current.folder)?;
        state.library_change = Some(new_id());
        state.left_folder = None;
        state.kept_copies.retain(|kept| *kept != current.folder);
        let replaced = state.current.replace(current.clone());
        state.kept_copies.extend(
            replaced
                .map(|other| other.folder)
                .filter(|folder| *folder != current.folder),
        );
        self.write_state(&state)?;
        self.point_to(&mut state, &current)
    }

    fn check_that_nothing_is_reachable(&self) -> Result<(), MoveError> {
        match self.check_at_startup() {
            StartupCheck::FolderMissing(_)
            | StartupCheck::WrongFolder(_)
            | StartupCheck::LibraryMissing(_)
            | StartupCheck::MoveInterrupted
            | StartupCheck::StateUnreadable => Ok(()),
            _ => Err(MoveError::AnotherLibraryInPlace),
        }
    }

    fn placement_of(&self, folder: &Path, suffix: &str, id: &str) -> Placement {
        let plain = folder
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_suffix(suffix))
            .map(|name| folder.with_file_name(name));
        let to = plain
            .filter(|plain| *plain == self.standard || path_is_free(plain))
            .unwrap_or_else(|| folder.to_path_buf());
        Placement {
            id: id.to_string(),
            from: Some(folder.to_path_buf()),
            record: (to != self.standard).then(|| FolderRecord {
                id: id.to_string(),
                folder: to.clone(),
            }),
            to,
            before: Box::default(),
        }
    }

    fn place(&self, state: DataFolderState, placement: Placement) -> Result<(), MoveError> {
        self.record_placement(state, placement)?;
        self.finish_placement(&mut ignore).inspect_err(|_| {
            let _ = self.abandon_placement();
        })
    }

    fn record_placement(
        &self,
        mut state: DataFolderState,
        mut placement: Placement,
    ) -> Result<(), MoveError> {
        placement.before = Box::new(self.read_state().unwrap_or_default());
        state.placement = Some(placement);
        state.library_change = Some(new_id());
        self.write_state(&state)
    }

    pub(crate) fn resume_placement(&self) -> Result<(), MoveError> {
        self.finish_placement(&mut ignore)
            .or_else(|_| self.abandon_placement())
    }

    fn abandon_placement(&self) -> Result<(), MoveError> {
        let state = self.read_state()?;
        let Placement {
            id,
            from,
            to,
            before,
            ..
        } = state.placement.ok_or(MoveError::NothingRequested)?;
        if from.as_ref().is_some_and(|from| path_is_free(from)) && has_library(&to) {
            return Err(MoveError::AnotherLibraryInPlace);
        }
        let mut before = *before;
        if let Some(copy) = before.old_copies.iter().find(|copy| copy.id == id) {
            if is_real_dir(&copy.folder) {
                write_marker(&copy.folder, &id, MarkerRole::OldCopy)?;
            }
        }
        let set_aside = with_suffix(&self.standard, &format!(".found-{id}-"));
        let set_aside = set_aside.to_string_lossy();
        for kept in state.kept_copies {
            if kept.to_string_lossy().starts_with(&*set_aside)
                && !before.kept_copies.contains(&kept)
            {
                before.kept_copies.push(kept);
            }
        }
        self.write_state(&before)
    }

    pub(crate) fn finish_placement(&self, observe: &mut Observer<'_>) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        let placement = state.placement.clone().ok_or(MoveError::NothingRequested)?;
        observe(Event::Reached(Step::PlacementRecorded))?;
        let from = placement.from.as_ref().filter(|from| is_real_dir(from));
        if placement.to == self.standard {
            if let Some(from) = from {
                check_library(from)?;
                self.set_standard_aside(&mut state, &placement.id)?;
                observe(Event::Reached(Step::StandardSetAside))?;
                self.clear_standard_path(&placement.id)?;
                rename_folder(from, &self.standard)?;
            } else if placement.from.is_none() {
                self.set_standard_aside(&mut state, &placement.id)?;
                observe(Event::Reached(Step::StandardSetAside))?;
                self.clear_standard_path(&placement.id)?;
                fs::create_dir_all(&self.standard)?;
            } else if !is_real_dir(&self.standard) || !has_library(&self.standard) {
                return Err(MoveError::NoCompleteLibrary);
            }
            observe(Event::Reached(Step::LibraryPlaced))?;
            if is_real_dir(&self.standard) && read_marker(&self.standard).is_some() {
                fs::remove_file(self.standard.join(MARKER_FILE_NAME))?;
            }
        } else {
            if let Some(from) = from {
                check_library(from)?;
                if *from != placement.to {
                    rename_folder(from, &placement.to)?;
                }
            } else if !has_library(&placement.to) {
                return Err(MoveError::NoCompleteLibrary);
            }
            observe(Event::Reached(Step::LibraryPlaced))?;
            write_marker(&placement.to, &placement.id, MarkerRole::Library)?;
            self.set_standard_aside(&mut state, &placement.id)?;
            observe(Event::Reached(Step::StandardSetAside))?;
            self.link_standard_to(&placement.to, &placement.id)?;
        }
        state.current = placement.record;
        state.placement = None;
        self.write_state(&state)
    }

    pub(crate) fn library_change(&self) -> Option<String> {
        self.read_state().ok()?.library_change
    }

    pub(crate) fn record_report(&self, outcome: &str) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        state.report = Some(outcome.to_string());
        self.write_state(&state)
    }

    pub(crate) fn take_report(&self) -> Option<String> {
        let mut state = self.read_state().ok()?;
        let report = state.report.take()?;
        self.write_state(&state).ok()?;
        Some(report)
    }

    pub(crate) fn remember_look(&self, look: Look) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        let is_used = state.pending.is_some() || state.current.is_some();
        if !is_used || state.look.as_ref() == Some(&look) {
            return Ok(());
        }
        state.look = Some(look);
        self.write_state(&state)
    }

    pub(crate) fn look(&self) -> Option<Look> {
        self.read_state().ok()?.look
    }
}

fn ignore(_: Event) -> Result<(), MoveError> {
    Ok(())
}

#[cfg(test)]
#[path = "data_folder_start_tests.rs"]
mod tests;
