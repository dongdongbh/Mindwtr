use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::data_folder::{is_link, MARKER_FILE_NAME};
use crate::{DATA_FILE_NAME, DB_FILE_NAME};

pub(crate) const LIBRARY_FOLDER_NAME: &str = "Mindwtr";
#[cfg(any(windows, test))]
const MAX_WINDOWS_FOLDER_CHARS: usize = 120;

const CLOUD_FOLDER_NAMES: [&str; 15] = [
    "dropbox",
    "onedrive",
    "google drive",
    "googledrive",
    "my drive",
    "icloud",
    "iclouddrive",
    "nextcloud",
    "owncloud",
    "pcloud",
    "megasync",
    "syncthing",
    "seafile",
    "box sync",
    "proton drive",
];
const DROPBOX_MARKER_FILE_NAME: &str = ".dropbox";
const CLOUD_MARKER_NAMES: [&str; 6] = [
    ".stfolder",
    ".nextcloudsync.log",
    ".owncloudsync.log",
    ".tmp.drivedownload",
    ".tmp.driveupload",
    ".seafile-data",
];
const CLOUD_DATABASE_PREFIXES: [&str; 2] = [".sync_", "._sync_"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case", tag = "reason", content = "detail")]
pub(crate) enum Refusal {
    NotAFolder,
    NotEmpty,
    AlreadyHasLibrary,
    OwnFolder,
    SyncFolder,
    CloudFolder(String),
    NetworkDrive,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    InMemory,
    NotWritable,
    UnsupportedName,
    NotEnoughSpace,
    DatabaseDoesNotWork,
}

impl Refusal {
    pub(crate) fn reason(&self) -> &'static str {
        match self {
            Self::NotAFolder => "notAFolder",
            Self::NotEmpty | Self::AlreadyHasLibrary => "notEmpty",
            Self::OwnFolder => "ownFolder",
            Self::SyncFolder | Self::CloudFolder(_) | Self::NetworkDrive => "syncedOrNetwork",
            Self::InMemory => "inMemory",
            Self::NotWritable => "notWritable",
            Self::UnsupportedName => "unsupportedName",
            Self::NotEnoughSpace => "notEnoughSpace",
            Self::DatabaseDoesNotWork => "databaseDoesNotWork",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct TargetRules {
    pub(crate) own_folders: Vec<PathBuf>,
    pub(crate) sync_folders: Vec<PathBuf>,
    pub(crate) cloud_folders: Vec<(String, PathBuf)>,
}

pub(crate) fn check_destination(chosen: &Path, rules: &TargetRules) -> Result<PathBuf, Refusal> {
    if !chosen.is_absolute() || !chosen.is_dir() {
        return Err(Refusal::NotAFolder);
    }
    let chosen = dunce::canonicalize(chosen).map_err(|_| Refusal::NotAFolder)?;
    if holds_library(&chosen) {
        return Err(Refusal::AlreadyHasLibrary);
    }
    let destination = if is_empty_folder(&chosen) && !is_volume_root(&chosen) {
        chosen
    } else {
        chosen.join(LIBRARY_FOLDER_NAME)
    };
    check_placement(&destination, rules)?;
    Ok(destination)
}

pub(crate) fn check_placement(destination: &Path, rules: &TargetRules) -> Result<(), Refusal> {
    let parent = destination
        .parent()
        .filter(|parent| parent.is_dir())
        .ok_or(Refusal::NotAFolder)?;
    if !has_supported_name(destination) {
        return Err(Refusal::UnsupportedName);
    }
    if is_link(destination) {
        return Err(Refusal::NotEmpty);
    }
    if destination.exists() {
        if holds_library(destination) {
            return Err(Refusal::AlreadyHasLibrary);
        }
        if !is_empty_folder(destination) {
            return Err(Refusal::NotEmpty);
        }
    }
    if rules
        .own_folders
        .iter()
        .any(|folder| overlaps(destination, folder))
    {
        return Err(Refusal::OwnFolder);
    }
    if rules
        .sync_folders
        .iter()
        .any(|folder| overlaps(destination, folder))
    {
        return Err(Refusal::SyncFolder);
    }
    if is_not_a_lasting_local_drive(parent) {
        return Err(Refusal::NetworkDrive);
    }
    #[cfg(target_os = "linux")]
    if is_on_mount(parent, is_memory_mount) {
        return Err(Refusal::InMemory);
    }
    if let Some(service) = cloud_service(destination, rules) {
        return Err(Refusal::CloudFolder(service));
    }
    tempfile::Builder::new()
        .prefix(".mindwtr-check-")
        .tempdir_in(parent)
        .and_then(|folder| folder.close())
        .map_err(|_| Refusal::NotWritable)
}

fn holds_library(folder: &Path) -> bool {
    [
        PathBuf::from(DB_FILE_NAME),
        PathBuf::from(DATA_FILE_NAME),
        PathBuf::from(MARKER_FILE_NAME),
        Path::new("data").join(DB_FILE_NAME),
        Path::new("profile").join("data").join(DB_FILE_NAME),
    ]
    .iter()
    .any(|name| folder.join(name).exists())
}

fn is_empty_folder(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_none())
}

#[cfg(unix)]
fn is_volume_root(folder: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;

    let Some(parent) = folder.parent() else {
        return true;
    };
    match (fs::metadata(folder), fs::metadata(parent)) {
        (Ok(folder), Ok(parent)) => folder.dev() != parent.dev(),
        _ => true,
    }
}

#[cfg(windows)]
fn is_volume_root(folder: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW;

    let wide = wide_path(folder);
    let mut volume = vec![0u16; wide.len() + 260];
    let found =
        unsafe { GetVolumePathNameW(wide.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) };
    if found == 0 {
        return true;
    }
    same_path(&path_from_wide(&volume), folder)
}

fn has_supported_name(folder: &Path) -> bool {
    let Some(text) = folder.to_str() else {
        return false;
    };
    #[cfg(windows)]
    return fits_windows_path_limit(text);
    #[cfg(not(windows))]
    !text.is_empty()
}

#[cfg(any(windows, test))]
fn fits_windows_path_limit(text: &str) -> bool {
    text.encode_utf16().count() <= MAX_WINDOWS_FOLDER_CHARS
}

fn comparable_parts(path: &Path) -> Vec<String> {
    let resolved = dunce::canonicalize(path).unwrap_or_else(|_| {
        match (path.parent().map(dunce::canonicalize), path.file_name()) {
            (Some(Ok(parent)), Some(name)) => parent.join(name),
            _ => path.to_path_buf(),
        }
    });
    resolved
        .components()
        .map(|part| {
            let text = part.as_os_str().to_string_lossy();
            if cfg!(any(windows, target_os = "macos")) {
                text.to_lowercase()
            } else {
                text.into_owned()
            }
        })
        .collect()
}

#[cfg(windows)]
fn same_path(left: &Path, right: &Path) -> bool {
    comparable_parts(left) == comparable_parts(right)
}

fn is_inside(path: &Path, folder: &Path) -> bool {
    comparable_parts(path).starts_with(&comparable_parts(folder))
}

fn overlaps(left: &Path, right: &Path) -> bool {
    is_inside(left, right) || is_inside(right, left)
}

fn is_cloud_name(name: &str) -> bool {
    let name = name.to_lowercase();
    CLOUD_FOLDER_NAMES.iter().any(|known| {
        name.strip_prefix(known).is_some_and(|rest| {
            rest.chars()
                .next()
                .map_or(true, |next| matches!(next, ' ' | '-' | '(' | '_'))
        })
    })
}

fn has_cloud_marker(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|entries| {
        entries.flatten().any(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            CLOUD_MARKER_NAMES.contains(&name.as_str())
                || (name == DROPBOX_MARKER_FILE_NAME && entry.path().is_file())
                || (name.ends_with(".db")
                    && CLOUD_DATABASE_PREFIXES
                        .iter()
                        .any(|prefix| name.starts_with(prefix)))
        })
    })
}

fn cloud_service(destination: &Path, rules: &TargetRules) -> Option<String> {
    if let Some((service, _)) = rules
        .cloud_folders
        .iter()
        .find(|(_, folder)| is_inside(destination, folder))
    {
        return Some(service.clone());
    }
    for folder in destination.ancestors() {
        let name = folder
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if is_cloud_name(&name) || has_cloud_marker(folder) {
            return Some(name);
        }
    }
    #[cfg(windows)]
    if destination.parent().is_some_and(is_in_windows_sync_root) {
        return Some(String::new());
    }
    None
}

pub(crate) fn known_cloud_folders() -> Vec<(String, PathBuf)> {
    let home = dirs::home_dir();
    let mut found = Vec::new();
    for name in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Some(folder) = std::env::var_os(name).filter(|folder| !folder.is_empty()) {
            found.push(("OneDrive".to_string(), PathBuf::from(folder)));
        }
    }
    let info_files = [
        home.as_ref().map(|home| home.join(".dropbox")),
        dirs::data_local_dir().map(|folder| folder.join("Dropbox")),
        dirs::data_dir().map(|folder| folder.join("Dropbox")),
    ];
    for folder in info_files.into_iter().flatten() {
        if let Ok(raw) = fs::read_to_string(folder.join("info.json")) {
            found.extend(
                dropbox_folders(&raw)
                    .into_iter()
                    .map(|folder| ("Dropbox".to_string(), folder)),
            );
        }
    }
    if let Some(home) = home {
        found.push(("iCloud".to_string(), home.join("iCloudDrive")));
        #[cfg(target_os = "macos")]
        {
            let library = home.join("Library");
            let mobile = library.join("Mobile Documents");
            found.push(("iCloud".to_string(), mobile.clone()));
            found.push(("CloudStorage".to_string(), library.join("CloudStorage")));
            for name in ["Desktop", "Documents"] {
                if mobile.join("com~apple~CloudDocs").join(name).exists() {
                    found.push(("iCloud".to_string(), home.join(name)));
                }
            }
        }
    }
    found
}

fn dropbox_folders(info: &str) -> Vec<PathBuf> {
    let Ok(serde_json::Value::Object(accounts)) = serde_json::from_str(info) else {
        return Vec::new();
    };
    accounts
        .values()
        .filter_map(|account| account.get("path")?.as_str())
        .map(PathBuf::from)
        .collect()
}

#[cfg(target_os = "linux")]
fn is_not_a_lasting_local_drive(folder: &Path) -> bool {
    is_on_mount(folder, is_network_mount)
}

#[cfg(target_os = "linux")]
fn is_on_mount(folder: &Path, matches: fn(&str, &Path) -> bool) -> bool {
    let folder = fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    fs::read_to_string("/proc/self/mountinfo").is_ok_and(|mounts| matches(&mounts, &folder))
}

#[cfg(any(target_os = "linux", test))]
fn is_network_mount(mounts: &str, folder: &Path) -> bool {
    const NETWORK_TYPES: [&str; 11] = [
        "nfs",
        "nfs4",
        "cifs",
        "smb3",
        "smbfs",
        "9p",
        "ceph",
        "afs",
        "coda",
        "virtiofs",
        "glusterfs",
    ];
    deepest_mount_type(mounts, folder)
        .is_some_and(|kind| NETWORK_TYPES.contains(&kind) || kind.starts_with("fuse."))
}

#[cfg(any(target_os = "linux", test))]
fn is_memory_mount(mounts: &str, folder: &Path) -> bool {
    deepest_mount_type(mounts, folder).is_some_and(|kind| matches!(kind, "tmpfs" | "ramfs"))
}

#[cfg(any(target_os = "linux", test))]
fn deepest_mount_type<'a>(mounts: &'a str, folder: &Path) -> Option<&'a str> {
    mounts
        .lines()
        .filter_map(|line| {
            let (before, after) = line.split_once(" - ")?;
            let mount_point = PathBuf::from(unescape_mount(before.split(' ').nth(4)?));
            folder
                .starts_with(&mount_point)
                .then(|| (mount_point.components().count(), after.split(' ').next()))
        })
        .max_by_key(|(depth, _)| *depth)
        .and_then(|(_, kind)| kind)
}

#[cfg(any(target_os = "linux", test))]
fn unescape_mount(text: &str) -> String {
    text.replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

#[cfg(target_os = "macos")]
fn is_not_a_lasting_local_drive(folder: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;

    let Ok(path) = std::ffi::CString::new(folder.as_os_str().as_bytes()) else {
        return true;
    };
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::statfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
        return true;
    }
    let info = unsafe { info.assume_init() };
    info.f_flags & libc::MNT_LOCAL as u32 == 0
}

#[cfg(windows)]
fn wide_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    path.as_os_str().encode_wide().chain([0]).collect()
}

#[cfg(windows)]
fn path_from_wide(wide: &[u16]) -> PathBuf {
    use std::os::windows::ffi::OsStringExt;

    let end = wide
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(wide.len());
    PathBuf::from(std::ffi::OsString::from_wide(&wide[..end]))
}

#[cfg(windows)]
fn volume_root(folder: &Path) -> Option<Vec<u16>> {
    use std::path::{Component, Prefix};

    let Some(Component::Prefix(prefix)) = folder.components().next() else {
        return None;
    };
    match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            Some(wide_path(Path::new(&format!("{}:\\", letter as char))))
        }
        _ => None,
    }
}

#[cfg(windows)]
fn is_not_a_lasting_local_drive(folder: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows_sys::Win32::System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE};

    volume_root(folder).map_or(true, |root| {
        !matches!(
            unsafe { GetDriveTypeW(root.as_ptr()) },
            DRIVE_FIXED | DRIVE_REMOVABLE
        )
    })
}

#[cfg(windows)]
fn is_in_windows_sync_root(folder: &Path) -> bool {
    use windows_sys::Win32::System::LibraryLoader::{
        GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };

    type SyncRootInfo =
        unsafe extern "system" fn(*const u16, i32, *mut core::ffi::c_void, u32, *mut u32) -> i32;
    let library = wide_path(Path::new("cldapi.dll"));
    let path = wide_path(folder);
    let mut buffer = [0u64; 128];
    let mut returned = 0u32;
    unsafe {
        let module = LoadLibraryExW(
            library.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
        if module.is_null() {
            return false;
        }
        let Some(address) = GetProcAddress(module, c"CfGetSyncRootInfoByPath".as_ptr().cast())
        else {
            return false;
        };
        let query: SyncRootInfo = std::mem::transmute(address);
        query(
            path.as_ptr(),
            0,
            buffer.as_mut_ptr().cast(),
            std::mem::size_of_val(&buffer) as u32,
            &mut returned,
        ) >= 0
    }
}

#[cfg(unix)]
pub(crate) fn restrict_folder_to_owner(folder: &Path) -> Result<(), String> {
    if let Err(error) = crate::config::restrict_to_owner(folder, 0o700) {
        log::warn!("The new data folder keeps the access rights of its drive: {error}");
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn volume_keeps_access_rights(folder: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    tempfile::Builder::new()
        .prefix(".mindwtr-check-")
        .tempdir_in(folder)
        .and_then(|probe| {
            fs::set_permissions(probe.path(), fs::Permissions::from_mode(0o700))?;
            fs::metadata(probe.path())
        })
        .is_ok_and(|probe| probe.permissions().mode() & 0o077 == 0)
}

#[cfg(windows)]
pub(crate) fn volume_keeps_access_rights(folder: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW;
    use windows_sys::Win32::System::SystemServices::FILE_PERSISTENT_ACLS;

    let Some(root) = volume_root(folder) else {
        return false;
    };
    let mut flags = 0u32;
    let read = unsafe {
        GetVolumeInformationW(
            root.as_ptr(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut flags,
            std::ptr::null_mut(),
            0,
        )
    };
    read != 0 && flags & FILE_PERSISTENT_ACLS != 0
}

#[cfg(windows)]
pub(crate) fn restrict_folder_to_owner(folder: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    if !volume_keeps_access_rights(folder) {
        return Ok(());
    }
    let system = std::env::var_os("SystemRoot").ok_or("The Windows folder is unknown")?;
    let tools = PathBuf::from(system).join("System32");
    let account = std::process::Command::new(tools.join("whoami.exe"))
        .args(["/user", "/fo", "csv", "/nh"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| error.to_string())?;
    let sid = String::from_utf8_lossy(&account.stdout)
        .trim()
        .rsplit(',')
        .next()
        .map(|sid| sid.trim_matches('"').to_string())
        .filter(|sid| sid.starts_with("S-1-"))
        .ok_or("The Windows account is unknown")?;
    let changed = std::process::Command::new(tools.join("icacls.exe"))
        .arg(folder)
        .args(["/inheritance:r", "/grant:r"])
        .args(
            [sid.as_str(), "S-1-5-18", "S-1-5-32-544"]
                .map(|account| format!("*{account}:(OI)(CI)F")),
        )
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| error.to_string())?;
    if !changed.status.success() {
        return Err("The access rights of the new folder could not be set".to_string());
    }
    Ok(())
}

#[cfg(test)]
#[path = "data_folder_target_tests.rs"]
pub(crate) mod tests;
