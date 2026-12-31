use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
#[cfg(unix)]
use std::ffi::CString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const INSTALL_JOURNAL_VERSION: u8 = 1;
const MAX_INSTALL_JOURNAL_BYTES: u64 = 64 * 1024;
const DOWNLOAD_SNAPSHOT_PREFIX: &str = ".mindwtr-attachment-remote-";
const MAX_SNAPSHOT_SWEEP_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum AttachmentInstallExpectation {
    Absent,
    Unlinked,
    Present { sha256: String },
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum AttachmentInstallConflictReason {
    TargetExists,
    TargetMissing,
    GenerationMismatch,
    RecoveryConflict,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum AttachmentInstallOutcome {
    Installed {
        #[serde(rename = "preservedPath", skip_serializing_if = "Option::is_none")]
        preserved_path: Option<String>,
    },
    Conflict {
        reason: AttachmentInstallConflictReason,
        #[serde(rename = "preservedPath", skip_serializing_if = "Option::is_none")]
        preserved_path: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct AttachmentInstallJournal {
    version: u8,
    staged_path: PathBuf,
    target_path: PathBuf,
    quarantine_path: Option<PathBuf>,
    staged_sha256: String,
    expected: AttachmentInstallExpectation,
}

enum RecoveryOutcome {
    None,
    Installed {
        sha256: String,
        preserved_path: Option<PathBuf>,
    },
    Conflict {
        preserved_path: PathBuf,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InstallHook {
    AfterStageValidation,
    AfterQuarantine,
    AfterFinalQuarantineCheck,
}

fn installed(preserved_path: Option<&Path>) -> AttachmentInstallOutcome {
    AttachmentInstallOutcome::Installed {
        preserved_path: preserved_path.map(|path| path.to_string_lossy().into_owned()),
    }
}

fn conflict(
    reason: AttachmentInstallConflictReason,
    preserved_path: Option<&Path>,
) -> AttachmentInstallOutcome {
    AttachmentInstallOutcome::Conflict {
        reason,
        preserved_path: preserved_path.map(|path| path.to_string_lossy().into_owned()),
    }
}

fn normalize_sha256(value: &str) -> Result<String, String> {
    let normalized = value.trim().to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(
            "attachment install expected SHA-256 must be 64 hexadecimal characters".to_string(),
        );
    }
    Ok(normalized)
}

fn random_suffix() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(output, "{byte:02x}");
    }
    output
}

fn sha256_reader(file: &mut File, path: &Path) -> Result<String, String> {
    file.seek(SeekFrom::Start(0)).map_err(|error| {
        format!(
            "failed to seek attachment install file {}: {error}",
            path.display()
        )
    })?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|error| {
            format!(
                "failed to hash attachment install file {}: {error}",
                path.display()
            )
        })?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn open_regular_file_no_follow(path: &Path, label: &str) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt as _;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|error| {
        format!(
            "failed to open attachment install {label} {} without following links: {error}",
            path.display()
        )
    })?;
    let metadata = file.metadata().map_err(|error| {
        format!(
            "failed to inspect attachment install {label} {}: {error}",
            path.display()
        )
    })?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(format!(
                "attachment install {label} must not be a reparse point"
            ));
        }
    }
    if !metadata.is_file() {
        return Err(format!("attachment install {label} must be a regular file"));
    }
    Ok(file)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = open_regular_file_no_follow(path, "hash source")?;
    sha256_reader(&mut file, path)
}

fn path_is_lexically_normal(path: &Path) -> bool {
    path.is_absolute()
        && path.components().all(|component| {
            matches!(
                component,
                std::path::Component::Prefix(_)
                    | std::path::Component::RootDir
                    | std::path::Component::Normal(_)
            )
        })
}

fn validate_managed_root(root: &Path) -> Result<(), String> {
    if !path_is_lexically_normal(root) {
        return Err("attachment install root must be an absolute normalized path".to_string());
    }
    let metadata = fs::symlink_metadata(root).map_err(|error| {
        format!(
            "failed to inspect attachment install root {}: {error}",
            root.display()
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("attachment install root must be a real directory, not a symlink".to_string());
    }
    Ok(())
}

fn validate_path_in_root(root: &Path, path: &Path, label: &str) -> Result<(), String> {
    if !path_is_lexically_normal(path) || path.parent() != Some(root) || path.file_name().is_none()
    {
        return Err(format!(
            "attachment install {label} must be a direct child of the managed attachments directory"
        ));
    }
    Ok(())
}

fn validate_regular_file(path: &Path, label: &str) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        format!(
            "failed to inspect attachment install {label} {}: {error}",
            path.display()
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(format!("attachment install {label} must be a regular file"));
    }
    Ok(())
}

fn validate_optional_target(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err("attachment install target must be absent or a regular file".to_string())
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "failed to inspect attachment install target: {error}"
        )),
    }
}

fn validate_install_paths(
    root: &Path,
    staged_path: &Path,
    target_path: &Path,
) -> Result<(), String> {
    validate_managed_root(root)?;
    validate_path_in_root(root, staged_path, "stage")?;
    validate_path_in_root(root, target_path, "target")?;
    if staged_path == target_path {
        return Err("attachment install stage and target must be different paths".to_string());
    }
    validate_regular_file(staged_path, "stage")?;
    validate_optional_target(target_path)
}

fn target_journal_path(root: &Path, target_path: &Path) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(target_path.to_string_lossy().as_bytes());
    root.join(format!(
        ".mindwtr-attachment-install-{:x}.json",
        hasher.finalize()
    ))
}

fn next_quarantine_path(root: &Path) -> Result<PathBuf, String> {
    for _ in 0..16 {
        let candidate = root.join(format!(".mindwtr-attachment-local-{}", random_suffix()));
        match candidate.try_exists() {
            Ok(false) => return Ok(candidate),
            Ok(true) => continue,
            Err(error) => {
                return Err(format!(
                    "failed to inspect attachment quarantine path {}: {error}",
                    candidate.display()
                ));
            }
        }
    }
    Err("failed to allocate a unique attachment quarantine path".to_string())
}

fn create_verified_download_snapshot(
    root: &Path,
    staged_path: &Path,
    expected_download_sha256: &str,
) -> Result<(PathBuf, String), String> {
    let mut source = open_regular_file_no_follow(staged_path, "stage")?;
    let (snapshot_path, mut snapshot) = (0..16)
        .find_map(|_| {
            let candidate = root.join(format!("{DOWNLOAD_SNAPSHOT_PREFIX}{}", random_suffix()));
            match OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(file) => Some(Ok((candidate, file))),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => None,
                Err(error) => Some(Err(format!(
                    "failed to create owned attachment download snapshot: {error}"
                ))),
            }
        })
        .transpose()?
        .ok_or_else(|| "failed to allocate an owned attachment download snapshot".to_string())?;

    let snapshot_result = (|| {
        io::copy(&mut source, &mut snapshot).map_err(|error| {
            format!("failed to copy attachment download into owned snapshot: {error}")
        })?;
        snapshot.sync_all().map_err(|error| {
            format!("failed to flush owned attachment download snapshot: {error}")
        })?;
        let snapshot_sha256 = sha256_reader(&mut snapshot, &snapshot_path)?;
        if snapshot_sha256 != expected_download_sha256 {
            return Err("attachment download stage changed after plaintext validation".to_string());
        }
        sync_directory(root)?;
        Ok(snapshot_sha256)
    })();

    match snapshot_result {
        Ok(snapshot_sha256) => Ok((snapshot_path, snapshot_sha256)),
        Err(error) => {
            drop(snapshot);
            let _ = remove_file_if_present(&snapshot_path);
            let _ = sync_directory(root);
            Err(error)
        }
    }
}

#[cfg(unix)]
fn path_to_c_string(path: &Path) -> io::Result<CString> {
    use std::os::unix::ffi::OsStrExt;
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains a NUL byte"))
}

#[cfg(target_os = "linux")]
pub(crate) fn move_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    let source = path_to_c_string(source)?;
    let destination = path_to_c_string(destination)?;

    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            destination.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn move_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    let source = path_to_c_string(source)?;
    let destination = path_to_c_string(destination)?;

    let result =
        unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn move_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    let source: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub(crate) fn move_no_replace(source: &Path, destination: &Path) -> io::Result<()> {
    fs::hard_link(source, destination)?;
    fs::remove_file(source)
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|error| {
            format!(
                "failed to flush attachment install directory {}: {error}",
                path.display()
            )
        })
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> Result<(), String> {
    Ok(())
}

fn remove_file_if_present(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "failed to remove attachment install file {}: {error}",
            path.display()
        )),
    }
}

fn is_download_snapshot_name(name: &str) -> bool {
    name.strip_prefix(DOWNLOAD_SNAPSHOT_PREFIX)
        .is_some_and(|suffix| {
            suffix.len() == 32
                && suffix
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
}

fn remove_snapshot_with_hash(path: &Path, sha256: &str) -> Result<(), String> {
    if path_exists_as_regular_file(path)? && sha256_file(path)? == sha256 {
        remove_file_if_present(path)?;
    }
    Ok(())
}

#[derive(Debug, Default, PartialEq, Eq)]
struct SnapshotSweep {
    removed: usize,
    removed_bytes: u64,
}

fn remove_download_snapshots_with_a_kept_copy(
    root: &Path,
    installed_path: &Path,
    max_hashed_bytes: u64,
) -> Result<SnapshotSweep, String> {
    let installed_size = fs::symlink_metadata(installed_path)
        .map_err(|error| format!("failed to inspect installed attachment: {error}"))?
        .len();
    let entries = fs::read_dir(root)
        .map_err(|error| format!("failed to list attachment download snapshots: {error}"))?;
    let mut snapshots_by_size = BTreeMap::<u64, Vec<PathBuf>>::new();
    for entry in entries.flatten() {
        if !entry
            .file_name()
            .to_str()
            .is_some_and(is_download_snapshot_name)
        {
            continue;
        }
        if let Some(metadata) = entry.metadata().ok().filter(fs::Metadata::is_file) {
            snapshots_by_size
                .entry(metadata.len())
                .or_default()
                .push(entry.path());
        }
    }

    let mut sweep = SnapshotSweep::default();
    let mut hashed_bytes = 0u64;
    for (size, paths) in snapshots_by_size {
        let mut kept_hashes = HashSet::new();
        if size == installed_size {
            kept_hashes.insert(sha256_file(installed_path)?);
        } else if paths.len() < 2 {
            continue;
        }
        for path in paths {
            if hashed_bytes.saturating_add(size) > max_hashed_bytes {
                break;
            }
            hashed_bytes += size;
            if !kept_hashes.insert(sha256_file(&path)?) {
                remove_file_if_present(&path)?;
                sweep.removed += 1;
                sweep.removed_bytes += size;
            }
        }
    }
    if sweep.removed > 0 {
        sync_directory(root)?;
    }
    Ok(sweep)
}

fn write_journal(
    root: &Path,
    journal_path: &Path,
    journal: &AttachmentInstallJournal,
) -> Result<(), String> {
    let encoded = serde_json::to_vec(journal)
        .map_err(|error| format!("failed to encode attachment install journal: {error}"))?;
    let temp_path = root.join(format!(
        ".mindwtr-attachment-install-journal-{}.tmp",
        random_suffix()
    ));
    let write_result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|error| format!("failed to create attachment install journal: {error}"))?;
        file.write_all(&encoded)
            .map_err(|error| format!("failed to write attachment install journal: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("failed to flush attachment install journal: {error}"))?;
        move_no_replace(&temp_path, journal_path)
            .map_err(|error| format!("failed to publish attachment install journal: {error}"))?;
        sync_directory(root)
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result
}

fn remove_journal(root: &Path, journal_path: &Path) -> Result<(), String> {
    remove_file_if_present(journal_path)?;
    sync_directory(root)
}

fn read_journal(path: &Path) -> Result<AttachmentInstallJournal, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("failed to inspect attachment install journal: {error}"))?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() > MAX_INSTALL_JOURNAL_BYTES
    {
        return Err("attachment install journal is not a bounded regular file".to_string());
    }
    let bytes = fs::read(path)
        .map_err(|error| format!("failed to read attachment install journal: {error}"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| format!("failed to decode attachment install journal: {error}"))
}

fn path_exists_as_regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => Err(format!(
            "attachment install recovery path is not a regular file: {}",
            path.display()
        )),
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!(
            "failed to inspect attachment install recovery path {}: {error}",
            path.display()
        )),
    }
}

fn recover_existing_install(root: &Path, target_path: &Path) -> Result<RecoveryOutcome, String> {
    let journal_path = target_journal_path(root, target_path);
    if !journal_path
        .try_exists()
        .map_err(|error| format!("failed to inspect attachment install journal: {error}"))?
    {
        return Ok(RecoveryOutcome::None);
    }

    let journal = read_journal(&journal_path)?;
    if journal.version != INSTALL_JOURNAL_VERSION || journal.target_path != target_path {
        return Err("attachment install journal does not match the requested target".to_string());
    }
    validate_path_in_root(root, &journal.staged_path, "journal stage")?;
    validate_path_in_root(root, &journal.target_path, "journal target")?;
    if let Some(quarantine_path) = journal.quarantine_path.as_deref() {
        validate_path_in_root(root, quarantine_path, "journal quarantine")?;
    }
    let staged_sha256 = normalize_sha256(&journal.staged_sha256)?;

    if let Some(quarantine_path) = journal.quarantine_path.as_deref() {
        if path_exists_as_regular_file(quarantine_path)? {
            if path_exists_as_regular_file(target_path)? {
                if sha256_file(target_path)? == staged_sha256 {
                    remove_journal(root, &journal_path)?;
                    return Ok(RecoveryOutcome::Installed {
                        sha256: staged_sha256,
                        preserved_path: Some(quarantine_path.to_path_buf()),
                    });
                } else {
                    remove_journal(root, &journal_path)?;
                    return Ok(RecoveryOutcome::Conflict {
                        preserved_path: quarantine_path.to_path_buf(),
                    });
                }
            }
            match move_no_replace(quarantine_path, target_path) {
                Ok(()) => {
                    sync_directory(root)?;
                    remove_journal(root, &journal_path)?;
                    return Ok(RecoveryOutcome::None);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    remove_journal(root, &journal_path)?;
                    return Ok(RecoveryOutcome::Conflict {
                        preserved_path: quarantine_path.to_path_buf(),
                    });
                }
                Err(error) => {
                    return Err(format!(
                        "failed to restore quarantined attachment during recovery: {error}"
                    ));
                }
            }
        }
    }

    let target_hash = if path_exists_as_regular_file(target_path)? {
        Some(sha256_file(target_path)?)
    } else {
        None
    };
    remove_journal(root, &journal_path)?;
    if target_hash.as_deref() == Some(staged_sha256.as_str()) {
        Ok(RecoveryOutcome::Installed {
            sha256: staged_sha256,
            preserved_path: None,
        })
    } else {
        Ok(RecoveryOutcome::None)
    }
}

fn install_attachment_download_in_root_with_hook<F>(
    root: &Path,
    staged_path: &Path,
    target_path: &Path,
    expected: AttachmentInstallExpectation,
    expected_download_sha256: &str,
    mut hook: F,
) -> Result<AttachmentInstallOutcome, String>
where
    F: FnMut(InstallHook, &Path) -> Result<(), String>,
{
    validate_install_paths(root, staged_path, target_path)?;
    let expected_download_sha256 = normalize_sha256(expected_download_sha256)?;
    hook(InstallHook::AfterStageValidation, staged_path)?;
    let (owned_stage_path, staged_sha256) =
        create_verified_download_snapshot(root, staged_path, &expected_download_sha256)?;
    let outcome = install_owned_snapshot(
        root,
        &owned_stage_path,
        &staged_sha256,
        target_path,
        expected,
        hook,
    )?;
    if matches!(outcome, AttachmentInstallOutcome::Conflict { .. }) {
        let _ = remove_snapshot_with_hash(&owned_stage_path, &staged_sha256);
        let _ = sync_directory(root);
    }
    Ok(outcome)
}

fn expectation_for_unlinked_target(
    target_path: &Path,
    staged_sha256: &str,
) -> Result<AttachmentInstallExpectation, String> {
    if !path_exists_as_regular_file(target_path)? {
        return Ok(AttachmentInstallExpectation::Absent);
    }
    let sha256 = sha256_file(target_path)?;
    Ok(if sha256 == staged_sha256 {
        AttachmentInstallExpectation::Absent
    } else {
        AttachmentInstallExpectation::Present { sha256 }
    })
}

fn install_owned_snapshot<F>(
    root: &Path,
    owned_stage_path: &Path,
    staged_sha256: &str,
    target_path: &Path,
    expected: AttachmentInstallExpectation,
    mut hook: F,
) -> Result<AttachmentInstallOutcome, String>
where
    F: FnMut(InstallHook, &Path) -> Result<(), String>,
{
    match recover_existing_install(root, target_path)? {
        RecoveryOutcome::Installed {
            sha256,
            preserved_path,
        } if sha256 == staged_sha256 => {
            remove_file_if_present(owned_stage_path)?;
            sync_directory(root)?;
            return Ok(installed(preserved_path.as_deref()));
        }
        RecoveryOutcome::Installed { .. } => {
            return Ok(conflict(
                AttachmentInstallConflictReason::RecoveryConflict,
                Some(target_path),
            ));
        }
        RecoveryOutcome::Conflict { preserved_path } => {
            return Ok(conflict(
                AttachmentInstallConflictReason::RecoveryConflict,
                Some(&preserved_path),
            ));
        }
        RecoveryOutcome::None => {}
    }

    validate_regular_file(owned_stage_path, "owned stage")?;
    validate_optional_target(target_path)?;

    let expected = match expected {
        AttachmentInstallExpectation::Present { sha256 } => AttachmentInstallExpectation::Present {
            sha256: normalize_sha256(&sha256)?,
        },
        AttachmentInstallExpectation::Absent => AttachmentInstallExpectation::Absent,
        AttachmentInstallExpectation::Unlinked => {
            expectation_for_unlinked_target(target_path, staged_sha256)?
        }
    };
    let quarantine_path = match expected {
        AttachmentInstallExpectation::Present { .. } => Some(next_quarantine_path(root)?),
        AttachmentInstallExpectation::Absent | AttachmentInstallExpectation::Unlinked => None,
    };
    let journal_path = target_journal_path(root, target_path);
    let journal = AttachmentInstallJournal {
        version: INSTALL_JOURNAL_VERSION,
        staged_path: owned_stage_path.to_path_buf(),
        target_path: target_path.to_path_buf(),
        quarantine_path: quarantine_path.clone(),
        staged_sha256: staged_sha256.to_string(),
        expected: expected.clone(),
    };
    write_journal(root, &journal_path, &journal)?;

    match expected {
        AttachmentInstallExpectation::Absent | AttachmentInstallExpectation::Unlinked => {
            match move_no_replace(owned_stage_path, target_path) {
                Ok(()) => {
                    sync_directory(root)?;
                    remove_journal(root, &journal_path)?;
                    Ok(installed(None))
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    remove_journal(root, &journal_path)?;
                    if sha256_file(target_path)? == staged_sha256 {
                        remove_file_if_present(owned_stage_path)?;
                        sync_directory(root)?;
                        Ok(installed(None))
                    } else {
                        Ok(conflict(
                            AttachmentInstallConflictReason::TargetExists,
                            Some(target_path),
                        ))
                    }
                }
                Err(error) => Err(format!(
                    "failed to install absent attachment without replacement: {error}"
                )),
            }
        }
        AttachmentInstallExpectation::Present {
            sha256: expected_sha256,
        } => {
            let quarantine_path =
                quarantine_path.expect("present installs always allocate quarantine");
            match move_no_replace(target_path, &quarantine_path) {
                Ok(()) => sync_directory(root)?,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    remove_journal(root, &journal_path)?;
                    return Ok(conflict(
                        AttachmentInstallConflictReason::TargetMissing,
                        None,
                    ));
                }
                Err(error) => {
                    return Err(format!(
                        "failed to quarantine current attachment generation: {error}"
                    ));
                }
            }

            hook(InstallHook::AfterQuarantine, target_path)?;

            if sha256_file(&quarantine_path)? != expected_sha256 {
                let preserved_path = match move_no_replace(&quarantine_path, target_path) {
                    Ok(()) => {
                        sync_directory(root)?;
                        target_path
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => &quarantine_path,
                    Err(error) => {
                        return Err(format!(
                            "failed to restore mismatched attachment generation: {error}"
                        ));
                    }
                };
                remove_journal(root, &journal_path)?;
                return Ok(conflict(
                    AttachmentInstallConflictReason::GenerationMismatch,
                    Some(preserved_path),
                ));
            }

            match move_no_replace(owned_stage_path, target_path) {
                Ok(()) => sync_directory(root)?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    remove_journal(root, &journal_path)?;
                    return Ok(conflict(
                        AttachmentInstallConflictReason::TargetExists,
                        Some(&quarantine_path),
                    ));
                }
                Err(error) => {
                    return Err(format!("failed to publish attachment download: {error}"))
                }
            }

            if sha256_file(&quarantine_path)? != expected_sha256 {
                move_no_replace(target_path, owned_stage_path).map_err(|error| {
                    format!("failed to preserve downloaded bytes during rollback: {error}")
                })?;
                sync_directory(root)?;
                let preserved_path = match move_no_replace(&quarantine_path, target_path) {
                    Ok(()) => {
                        sync_directory(root)?;
                        target_path
                    }
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => &quarantine_path,
                    Err(error) => {
                        return Err(format!(
                            "failed to restore late local attachment edit: {error}"
                        ));
                    }
                };
                remove_journal(root, &journal_path)?;
                return Ok(conflict(
                    AttachmentInstallConflictReason::GenerationMismatch,
                    Some(preserved_path),
                ));
            }

            hook(InstallHook::AfterFinalQuarantineCheck, &quarantine_path)?;
            remove_journal(root, &journal_path)?;
            Ok(installed(Some(&quarantine_path)))
        }
    }
}

fn install_attachment_download_in_root(
    root: &Path,
    staged_path: &Path,
    target_path: &Path,
    expected: AttachmentInstallExpectation,
    expected_download_sha256: &str,
) -> Result<AttachmentInstallOutcome, String> {
    let is_unlinked = expected == AttachmentInstallExpectation::Unlinked;
    let outcome = install_attachment_download_in_root_with_hook(
        root,
        staged_path,
        target_path,
        expected,
        expected_download_sha256,
        |_, _| Ok(()),
    )?;
    if is_unlinked
        && matches!(
            outcome,
            AttachmentInstallOutcome::Installed {
                preserved_path: Some(_)
            }
        )
    {
        log_snapshot_sweep(remove_download_snapshots_with_a_kept_copy(
            root,
            target_path,
            MAX_SNAPSHOT_SWEEP_BYTES,
        ));
    }
    Ok(outcome)
}

fn log_snapshot_sweep(sweep: Result<SnapshotSweep, String>) {
    match sweep {
        Ok(sweep) => log::info!(
            "Attachment download copies checked extra.releaseCheck=v1.4.2/desktop-download-copy-sweep removed={} bytes={}",
            sweep.removed,
            sweep.removed_bytes
        ),
        Err(_) => log::warn!(
            "Attachment download copies checked extra.releaseCheck=v1.4.2/desktop-download-copy-sweep outcome=failed"
        ),
    }
}

#[tauri::command(async)]
pub(crate) fn install_attachment_download(
    app: tauri::AppHandle,
    staged_path: String,
    target_path: String,
    expected: AttachmentInstallExpectation,
    expected_download_sha256: String,
) -> Result<AttachmentInstallOutcome, String> {
    use fs2::FileExt as _;

    let root = crate::storage::get_data_dir(&app).join("attachments");
    validate_managed_root(&root)?;
    let lock_path = root.join(".mindwtr-attachment-installer.lock");
    match fs::symlink_metadata(&lock_path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("attachment installer lock must be a regular file".to_string());
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "failed to inspect attachment installer lock: {error}"
            ))
        }
    }
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .open(&lock_path)
        .map_err(|error| format!("failed to open attachment installer lock: {error}"))?;
    lock.lock_exclusive()
        .map_err(|error| format!("failed to acquire attachment installer lock: {error}"))?;
    let result = install_attachment_download_in_root(
        &root,
        Path::new(&staged_path),
        Path::new(&target_path),
        expected,
        &expected_download_sha256,
    );
    let unlock_result = lock
        .unlock()
        .map_err(|error| format!("failed to release attachment installer lock: {error}"));
    match (result, unlock_result) {
        (Err(error), _) => Err(error),
        (Ok(_), Err(error)) => Err(error),
        (Ok(outcome), Ok(())) => Ok(outcome),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn fixture() -> (TempDir, PathBuf, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().join("attachments");
        fs::create_dir(&root).expect("attachments dir");
        let stage = root.join(".download-stage");
        let target = root.join("attachment.txt");
        (temp, root, stage, target)
    }

    fn hash(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn artifacts(root: &Path) -> Vec<String> {
        let mut names = fs::read_dir(root)
            .expect("read root")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| name.starts_with(".mindwtr-attachment-"))
            .collect::<Vec<_>>();
        names.sort();
        names
    }

    #[test]
    fn absent_install_is_no_replace_and_preserves_a_late_target() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote").expect("stage");
        fs::write(&target, b"late-local").expect("target");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect("install outcome");

        assert!(matches!(
            outcome,
            AttachmentInstallOutcome::Conflict {
                reason: AttachmentInstallConflictReason::TargetExists,
                ..
            }
        ));
        assert_eq!(fs::read(&target).expect("target bytes"), b"late-local");
        assert_eq!(fs::read(&stage).expect("stage bytes"), b"remote");
        assert!(artifacts(&root).is_empty());
    }

    fn snapshot_path(root: &Path, index: u8) -> PathBuf {
        root.join(format!("{DOWNLOAD_SNAPSHOT_PREFIX}{index:032x}"))
    }

    fn contents(root: &Path) -> Vec<Vec<u8>> {
        let mut contents = artifacts(root)
            .iter()
            .map(|name| fs::read(root.join(name)).expect("artifact bytes"))
            .collect::<Vec<_>>();
        contents.sort();
        contents
    }

    #[test]
    fn unlinked_target_makes_room_for_the_download_and_is_preserved() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote").expect("stage");
        fs::write(&target, b"leftover of the setup check").expect("target");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Unlinked,
            &hash(b"remote"),
        )
        .expect("install outcome");

        let AttachmentInstallOutcome::Installed {
            preserved_path: Some(preserved_path),
        } = outcome
        else {
            panic!("the leftover must be preserved: {outcome:?}");
        };
        assert_eq!(fs::read(&target).expect("target bytes"), b"remote");
        assert_eq!(
            fs::read(preserved_path).expect("preserved bytes"),
            b"leftover of the setup check"
        );
        assert_eq!(artifacts(&root).len(), 1);
    }

    #[test]
    fn unlinked_install_without_a_different_target_matches_an_absent_install() {
        for existing in [None, Some(b"remote")] {
            let (_temp, root, stage, target) = fixture();
            fs::write(&stage, b"remote").expect("stage");
            if let Some(bytes) = existing {
                fs::write(&target, bytes).expect("target");
            }

            let outcome = install_attachment_download_in_root(
                &root,
                &stage,
                &target,
                AttachmentInstallExpectation::Unlinked,
                &hash(b"remote"),
            )
            .expect("install outcome");

            assert_eq!(outcome, installed(None));
            assert_eq!(fs::read(&target).expect("target bytes"), b"remote");
            assert!(artifacts(&root).is_empty());
        }
    }

    #[test]
    fn healing_a_blocked_target_removes_only_old_copies_that_have_a_kept_twin() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"newest").expect("stage");
        fs::write(&target, b"leftover").expect("target");
        for (index, bytes) in [
            &b"newest"[..],
            b"newest",
            b"older version",
            b"older version",
            b"other version",
        ]
        .iter()
        .enumerate()
        {
            fs::write(snapshot_path(&root, index as u8), bytes).expect("old copy");
        }
        let foreign_names = [
            format!("{DOWNLOAD_SNAPSHOT_PREFIX}notes"),
            format!("{DOWNLOAD_SNAPSHOT_PREFIX}{}", "A".repeat(32)),
            ".mindwtr-attachment-local-00".to_string(),
            "newest.txt".to_string(),
        ];
        for name in &foreign_names {
            fs::write(root.join(name), b"newest").expect("foreign file");
        }

        install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Unlinked,
            &hash(b"newest"),
        )
        .expect("install outcome");

        for name in &foreign_names {
            assert_eq!(fs::read(root.join(name)).expect("foreign bytes"), b"newest");
            fs::remove_file(root.join(name)).expect("remove foreign file");
        }
        assert_eq!(
            contents(&root),
            [
                b"leftover".to_vec(),
                b"older version".to_vec(),
                b"other version".to_vec()
            ]
        );
    }

    #[test]
    fn copy_sweep_stops_at_its_read_budget() {
        let (_temp, root, _stage, target) = fixture();
        fs::write(&target, b"12345678").expect("target");
        for index in 0..4 {
            fs::write(snapshot_path(&root, index), b"12345678").expect("old copy");
        }

        let sweep = remove_download_snapshots_with_a_kept_copy(&root, &target, 16).expect("sweep");

        assert_eq!(
            sweep,
            SnapshotSweep {
                removed: 2,
                removed_bytes: 16
            }
        );
        assert_eq!(artifacts(&root).len(), 2);
    }

    #[test]
    fn absent_install_moves_the_complete_stage_into_an_empty_target() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote").expect("stage");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect("install outcome");

        assert_eq!(outcome, installed(None));
        assert_eq!(fs::read(&target).expect("target bytes"), b"remote");
        assert_eq!(fs::read(&stage).expect("caller stage bytes"), b"remote");
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn absent_install_works_in_a_linked_data_folder() {
        let temp = tempfile::tempdir().expect("tempdir");
        let (link, real) = crate::data_folder::linked_data_folder(temp.path());
        let root = link.join("attachments");
        fs::create_dir(&root).expect("attachments dir");
        let stage = root.join(".download-stage");
        let target = root.join("attachment.txt");
        fs::write(&stage, b"remote").expect("stage");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect("install outcome");

        assert_eq!(outcome, installed(None));
        assert_eq!(
            fs::read(real.join("attachments").join("attachment.txt")).expect("target bytes"),
            b"remote"
        );
    }

    #[test]
    fn absent_retry_accepts_an_identical_already_published_target_without_overwrite() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote").expect("stage");
        fs::write(&target, b"remote").expect("target");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect("idempotent retry outcome");

        assert_eq!(outcome, installed(None));
        assert_eq!(fs::read(&target).expect("target bytes"), b"remote");
        assert_eq!(fs::read(&stage).expect("caller stage bytes"), b"remote");
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn absent_stage_replacement_after_validation_is_rejected_before_target_mutation() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"validated-remote").expect("stage");
        let displaced = root.join("displaced-stage");

        let error = install_attachment_download_in_root_with_hook(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"validated-remote"),
            |point, stage_path| {
                if point == InstallHook::AfterStageValidation {
                    fs::rename(stage_path, &displaced)
                        .map_err(|error| format!("displace stage fixture failed: {error}"))?;
                    fs::write(stage_path, b"swapped-remote")
                        .map_err(|error| format!("replace stage fixture failed: {error}"))?;
                }
                Ok(())
            },
        )
        .expect_err("swapped stage must fail its bound remote hash");

        assert!(error.contains("changed after plaintext validation"));
        assert!(!target.exists());
        assert_eq!(
            fs::read(&displaced).expect("validated bytes"),
            b"validated-remote"
        );
        assert_eq!(fs::read(&stage).expect("swapped bytes"), b"swapped-remote");
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn present_stage_replacement_after_validation_leaves_the_local_target_untouched() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"validated-remote").expect("stage");
        fs::write(&target, b"expected-local").expect("target");

        let error = install_attachment_download_in_root_with_hook(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"validated-remote"),
            |point, stage_path| {
                if point == InstallHook::AfterStageValidation {
                    fs::write(stage_path, b"swapped-remote")
                        .map_err(|error| format!("replace stage fixture failed: {error}"))?;
                }
                Ok(())
            },
        )
        .expect_err("swapped stage must fail its bound remote hash");

        assert!(error.contains("changed after plaintext validation"));
        assert_eq!(fs::read(&target).expect("target bytes"), b"expected-local");
        assert!(artifacts(&root).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_swapped_stage_after_validation_is_rejected_without_following_it() {
        use std::os::unix::fs::symlink;

        let (temp, root, stage, target) = fixture();
        fs::write(&stage, b"validated-remote").expect("stage");
        fs::write(&target, b"expected-local").expect("target");
        let outside = temp.path().join("outside.txt");
        fs::write(&outside, b"validated-remote").expect("outside");

        let error = install_attachment_download_in_root_with_hook(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"validated-remote"),
            |point, stage_path| {
                if point == InstallHook::AfterStageValidation {
                    fs::remove_file(stage_path)
                        .map_err(|error| format!("remove stage fixture failed: {error}"))?;
                    symlink(&outside, stage_path)
                        .map_err(|error| format!("symlink stage fixture failed: {error}"))?;
                }
                Ok(())
            },
        )
        .expect_err("symlink-swapped stage must fail closed");

        assert!(error.contains("without following links"));
        assert_eq!(fs::read(&target).expect("target bytes"), b"expected-local");
        assert_eq!(
            fs::read(&outside).expect("outside bytes"),
            b"validated-remote"
        );
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn exact_present_generation_is_replaced() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"expected-local").expect("target");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"remote-winner"),
        )
        .expect("install outcome");

        assert_eq!(fs::read(&target).expect("target bytes"), b"remote-winner");
        assert_eq!(
            fs::read(&stage).expect("caller stage bytes"),
            b"remote-winner"
        );
        let preserved = match outcome {
            AttachmentInstallOutcome::Installed {
                preserved_path: Some(path),
            } => PathBuf::from(path),
            other => {
                panic!("expected installed result with preserved local generation, got {other:?}")
            }
        };
        assert_eq!(
            fs::read(&preserved).expect("preserved local bytes"),
            b"expected-local"
        );
        assert_eq!(
            artifacts(&root),
            vec![preserved
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned(),]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_writer_after_the_final_check_cannot_destroy_either_generation() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"expected-local").expect("target");
        let mut preopened_writer = OpenOptions::new()
            .write(true)
            .open(&target)
            .expect("pre-open local generation");

        let outcome = install_attachment_download_in_root_with_hook(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"remote-winner"),
            |point, _| {
                if point == InstallHook::AfterFinalQuarantineCheck {
                    preopened_writer
                        .set_len(0)
                        .map_err(|error| format!("truncate preserved inode failed: {error}"))?;
                    preopened_writer
                        .seek(SeekFrom::Start(0))
                        .map_err(|error| format!("seek preserved inode failed: {error}"))?;
                    preopened_writer
                        .write_all(b"late-local-edit")
                        .map_err(|error| format!("write preserved inode failed: {error}"))?;
                    preopened_writer
                        .sync_all()
                        .map_err(|error| format!("flush preserved inode failed: {error}"))?;
                }
                Ok(())
            },
        )
        .expect("install outcome");

        let preserved = match outcome {
            AttachmentInstallOutcome::Installed {
                preserved_path: Some(path),
            } => PathBuf::from(path),
            other => panic!("expected installed result with preservation path, got {other:?}"),
        };
        assert_eq!(
            fs::read(&target).expect("remote target bytes"),
            b"remote-winner"
        );
        assert_eq!(
            fs::read(&preserved).expect("late local bytes"),
            b"late-local-edit"
        );
        assert_ne!(preserved, target);
        assert_eq!(artifacts(&root).len(), 1);
    }

    #[test]
    fn mismatched_present_generation_is_restored_and_preserved() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"late-local").expect("target");

        let outcome = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"remote-winner"),
        )
        .expect("install outcome");

        assert!(matches!(
            outcome,
            AttachmentInstallOutcome::Conflict {
                reason: AttachmentInstallConflictReason::GenerationMismatch,
                ..
            }
        ));
        assert_eq!(fs::read(&target).expect("target bytes"), b"late-local");
        assert_eq!(fs::read(&stage).expect("stage bytes"), b"remote-winner");
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn target_created_after_quarantine_wins_without_replacement() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"expected-local").expect("target");

        let outcome = install_attachment_download_in_root_with_hook(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
            &hash(b"remote-winner"),
            |point, target_path| {
                if point == InstallHook::AfterQuarantine {
                    fs::write(target_path, b"late-local")
                        .map_err(|error| format!("late target fixture failed: {error}"))?;
                }
                Ok(())
            },
        )
        .expect("install outcome");

        assert!(matches!(
            &outcome,
            AttachmentInstallOutcome::Conflict {
                reason: AttachmentInstallConflictReason::TargetExists,
                ..
            }
        ));
        assert_eq!(fs::read(&target).expect("target bytes"), b"late-local");
        assert_eq!(fs::read(&stage).expect("stage bytes"), b"remote-winner");
        let preserved = match outcome {
            AttachmentInstallOutcome::Conflict {
                preserved_path: Some(path),
                ..
            } => PathBuf::from(path),
            other => panic!("expected preserved conflict, got {other:?}"),
        };
        assert_eq!(
            fs::read(preserved).expect("quarantine bytes"),
            b"expected-local"
        );
        assert_eq!(contents(&root), [b"expected-local".to_vec()]);
    }

    #[test]
    fn recovery_restores_a_target_quarantined_before_publish() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"expected-local").expect("target");
        let quarantine = next_quarantine_path(&root).expect("quarantine path");
        let journal_path = target_journal_path(&root, &target);
        let journal = AttachmentInstallJournal {
            version: INSTALL_JOURNAL_VERSION,
            staged_path: stage.clone(),
            target_path: target.clone(),
            quarantine_path: Some(quarantine.clone()),
            staged_sha256: hash(b"remote-winner"),
            expected: AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
        };
        write_journal(&root, &journal_path, &journal).expect("journal");
        move_no_replace(&target, &quarantine).expect("quarantine target");

        let recovered = recover_existing_install(&root, &target).expect("recover");

        assert!(matches!(recovered, RecoveryOutcome::None));
        assert_eq!(fs::read(&target).expect("target bytes"), b"expected-local");
        assert_eq!(fs::read(&stage).expect("stage bytes"), b"remote-winner");
        assert!(artifacts(&root).is_empty());
    }

    #[test]
    fn recovery_finalizes_a_published_replacement_and_preserves_the_old_generation() {
        let (_temp, root, stage, target) = fixture();
        fs::write(&stage, b"remote-winner").expect("stage");
        fs::write(&target, b"expected-local").expect("target");
        let quarantine = next_quarantine_path(&root).expect("quarantine path");
        let journal_path = target_journal_path(&root, &target);
        let journal = AttachmentInstallJournal {
            version: INSTALL_JOURNAL_VERSION,
            staged_path: stage.clone(),
            target_path: target.clone(),
            quarantine_path: Some(quarantine.clone()),
            staged_sha256: hash(b"remote-winner"),
            expected: AttachmentInstallExpectation::Present {
                sha256: hash(b"expected-local"),
            },
        };
        write_journal(&root, &journal_path, &journal).expect("journal");
        move_no_replace(&target, &quarantine).expect("quarantine target");
        move_no_replace(&stage, &target).expect("publish stage");

        let recovered = recover_existing_install(&root, &target).expect("recover");

        assert!(matches!(
            recovered,
            RecoveryOutcome::Installed {
                preserved_path: Some(ref path),
                ..
            } if path == &quarantine
        ));
        assert_eq!(fs::read(&target).expect("target bytes"), b"remote-winner");
        assert!(!stage.exists());
        assert_eq!(
            fs::read(&quarantine).expect("preserved local bytes"),
            b"expected-local"
        );
        assert_eq!(artifacts(&root).len(), 1);
    }

    #[test]
    fn directories_and_paths_outside_the_managed_root_are_rejected() {
        let (temp, root, stage, target) = fixture();
        fs::create_dir(&stage).expect("stage directory");
        let directory_error = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect_err("directory stage must fail");
        assert!(directory_error.contains("regular file"));

        fs::remove_dir(&stage).expect("remove stage directory");
        fs::write(&stage, b"remote").expect("stage");
        let outside = temp.path().join("outside.txt");
        let outside_error = install_attachment_download_in_root(
            &root,
            &stage,
            &outside,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect_err("outside target must fail");
        assert!(outside_error.contains("direct child"));

        fs::create_dir(&target).expect("target directory");
        let target_error = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect_err("directory target must fail");
        assert!(target_error.contains("absent or a regular file"));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_stage_target_and_root_are_rejected() {
        use std::os::unix::fs::symlink;

        let (temp, root, stage, target) = fixture();
        let outside = temp.path().join("outside.txt");
        fs::write(&outside, b"outside").expect("outside");
        symlink(&outside, &stage).expect("stage symlink");
        let stage_error = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"outside"),
        )
        .expect_err("stage symlink must fail");
        assert!(stage_error.contains("regular file"));

        fs::remove_file(&stage).expect("remove stage symlink");
        fs::write(&stage, b"remote").expect("stage");
        symlink(&outside, &target).expect("target symlink");
        let target_error = install_attachment_download_in_root(
            &root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect_err("target symlink must fail");
        assert!(target_error.contains("absent or a regular file"));

        let symlink_root = temp.path().join("symlink-root");
        symlink(&root, &symlink_root).expect("root symlink");
        let root_error = install_attachment_download_in_root(
            &symlink_root,
            &stage,
            &target,
            AttachmentInstallExpectation::Absent,
            &hash(b"remote"),
        )
        .expect_err("root symlink must fail");
        assert!(root_error.contains("real directory"));
    }

    #[test]
    fn tauri_command_is_registered() {
        let source = include_str!("lib.rs");
        let handler = source
            .split_once("tauri::generate_handler![")
            .and_then(|(_, rest)| rest.split_once("])").map(|(commands, _)| commands))
            .expect("Tauri command handler should be present");
        assert!(handler.contains("install_attachment_download,"));
    }
}
