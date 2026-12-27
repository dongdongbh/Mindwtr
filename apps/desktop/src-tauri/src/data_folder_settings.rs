use super::*;
use crate::data_folder_target::volume_keeps_access_rights;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CopyInfo {
    pub(crate) folder: PathBuf,
    pub(crate) size: Option<u64>,
    pub(crate) is_there: bool,
    pub(crate) can_delete: bool,
    pub(crate) may_differ: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderInfo {
    pub(crate) folder: PathBuf,
    pub(crate) size: Option<u64>,
    pub(crate) is_moved: bool,
    pub(crate) copies: Vec<CopyInfo>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MovePreview {
    pub(crate) folder: PathBuf,
    pub(crate) size: u64,
    pub(crate) free: u64,
    pub(crate) is_private: bool,
}

fn folder_size(folder: &Path) -> io::Result<u64> {
    let mut size = 0;
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        let metadata = fs::symlink_metadata(&path)?;
        size += if metadata.is_dir() {
            folder_size(&path)?
        } else {
            metadata.len()
        };
    }
    Ok(size)
}

fn has_name_of_a_copy(folder: &Path) -> bool {
    let Some(name) = folder.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let ends_with_id = |kind: &str| name.rsplit_once(kind).is_some_and(|(_, id)| is_id(id));
    let is_found_folder = name
        .rsplit_once(".found-")
        .and_then(|(_, rest)| rest.split_once('-'))
        .is_some_and(|(id, number)| is_id(id) && number.parse::<u32>().is_ok());
    ends_with_id(".partial-") || ends_with_id(".before-move-") || is_found_folder
}

impl Places {
    pub(crate) fn describe_folders(&self) -> Result<FolderInfo, MoveError> {
        let state = self.read_state()?;
        let folder = self.library_folder(&state);
        let describe = |folder: &Path, may_go: Result<(), MoveError>, may_differ: bool| CopyInfo {
            folder: folder.to_path_buf(),
            size: folder_size(folder).ok(),
            is_there: !path_is_free(folder),
            can_delete: may_go.is_ok(),
            may_differ,
        };
        let old = state.old_copies.iter().map(|copy| {
            let may_go = self.check_old_copy_may_go(&state, copy);
            describe(&copy.folder, may_go, false)
        });
        let kept = state.kept_copies.iter().map(|folder| {
            let may_go = self.check_kept_copy_may_go(&state, folder);
            describe(folder, may_go, true)
        });
        Ok(FolderInfo {
            size: folder_size(&folder).ok(),
            is_moved: state.current.is_some(),
            copies: old.chain(kept).collect(),
            folder,
        })
    }

    pub(crate) fn preview_move(
        &self,
        chosen: Option<&Path>,
        rules: &TargetRules,
    ) -> Result<MovePreview, MoveError> {
        let state = self.read_state()?;
        self.check_source(&state)?;
        let folder = match chosen {
            Some(chosen) => check_destination(chosen, &self.with_own_folders(&state, rules))?,
            None => self.standard.clone(),
        };
        let library = self.library_folder(&state);
        scan_tree(&library)?;
        let size = folder_size(&library)?;
        let parent = folder.parent().ok_or(Refusal::NotAFolder)?;
        let free = fs2::available_space(parent)?;
        if free < needed_space(size) {
            return Err(Refusal::NotEnoughSpace.into());
        }
        Ok(MovePreview {
            is_private: volume_keeps_access_rights(parent),
            folder,
            size,
            free,
        })
    }

    pub(crate) fn delete_copy(&self, folder: &Path) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if let Some(copy) = state.old_copies.iter().find(|copy| copy.folder == folder) {
            return self.delete_old_copy(&copy.id);
        }
        self.check_kept_copy_may_go(&state, folder)?;
        let marker = read_marker(folder);
        fs::remove_dir_all(folder).inspect_err(|_| {
            if let Some(marker) = marker {
                let _ = write_marker(folder, &marker.id, marker.role);
            }
        })?;
        state.kept_copies.retain(|kept| kept != folder);
        self.write_state(&state)
    }

    pub(crate) fn forget_missing_copy(&self, folder: &Path) -> Result<(), MoveError> {
        let mut state = self.read_state()?;
        if state.pending.is_some() || state.placement.is_some() {
            return Err(MoveError::AlreadyPending);
        }
        if !path_is_free(folder) {
            return Err(Refusal::NotEmpty.into());
        }
        state.old_copies.retain(|copy| copy.folder != folder);
        state.kept_copies.retain(|kept| kept != folder);
        self.write_state(&state)
    }

    fn check_kept_copy_may_go(
        &self,
        state: &DataFolderState,
        folder: &Path,
    ) -> Result<(), MoveError> {
        let is_ours = has_name_of_a_copy(folder)
            || read_marker(folder).is_some_and(|marker| is_id(&marker.id));
        if !is_ours || !state.kept_copies.iter().any(|kept| kept == folder) {
            return Err(Refusal::OwnFolder.into());
        }
        self.check_folder_may_go(state, folder)
    }
}

#[cfg(test)]
#[path = "data_folder_settings_tests.rs"]
mod tests;
