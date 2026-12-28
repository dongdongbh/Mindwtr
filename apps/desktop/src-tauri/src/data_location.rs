use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const REQUEST: &str = "pending-data-location";
const ACTIVE: &str = "active-data-location";
const BACKUP: &str = "data-before-relocation";
const DESTINATION: &str = "Mindwtr Data";

fn regular(path: &Path) -> io::Result<fs::Metadata> {
    let meta = path.symlink_metadata()?;
    if meta.file_attributes() & 0x400 != 0 || !(meta.is_dir() || meta.is_file()) {
        return Err(io::Error::other("Cannot move linked or special entries"));
    }
    Ok(meta)
}

fn validate(source: &Path, parent: &Path) -> io::Result<PathBuf> {
    regular(source)?;
    let parent = dunce::canonicalize(parent)?;
    let source = dunce::canonicalize(source)?;
    let drive = parent
        .ancestors()
        .last()
        .ok_or_else(|| io::Error::other("Missing drive"))?;
    let root: Vec<u16> = drive.to_string_lossy().encode_utf16().chain([0]).collect();
    if unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) } != 3
        || !parent.is_dir()
        || parent.ancestors().any(|p| {
            p.to_string_lossy()
                .eq_ignore_ascii_case(&source.to_string_lossy())
        })
    {
        return Err(io::Error::other(
            "Choose a separate local fixed drive folder",
        ));
    }
    let target = parent.join(DESTINATION);
    if target.try_exists()? {
        return Err(io::Error::other("Destination already exists"));
    }
    Ok(target)
}

fn mark(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(":Zone.Identifier");
    PathBuf::from(name)
}

fn copy_checked(from: &Path, to: &Path) -> io::Result<()> {
    let mut input = OpenOptions::new().read(true).share_mode(0).open(from)?;
    let mut output = File::create_new(to)?;
    let length = input.metadata()?.len();
    if io::copy(&mut input, &mut output)? != length {
        return Err(io::Error::other("Incomplete copy"));
    }
    output.sync_all()?;
    drop(output);
    input.rewind()?;
    let mut check = File::open(to)?;
    let mut a = vec![0; 65536];
    let mut b = vec![0; 65536];
    loop {
        let n = input.read(&mut a)?;
        if n == 0 {
            break;
        }
        check.read_exact(&mut b[..n])?;
        if a[..n] != b[..n] {
            return Err(io::Error::other("Data verification failed"));
        }
    }
    if check.metadata()?.len() != length {
        return Err(io::Error::other("Data length changed"));
    }
    Ok(())
}

fn copy_tree(source: &Path, target: &Path) -> io::Result<()> {
    fs::create_dir(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let from = entry.path();
        let to = target.join(entry.file_name());
        if regular(&from)?.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            copy_checked(&from, &to)?;
            match copy_checked(&mark(&from), &mark(&to)) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                result => result?,
            }
        }
    }
    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Location {
    parent: PathBuf,
    marker: String,
}

impl Location {
    fn new(parent: &Path) -> Self {
        Self {
            parent: parent.to_owned(),
            marker: format!(".mindwtr-{}", crate::local_api::generate_uuid_v4()),
        }
    }
    fn read(path: &Path) -> io::Result<Self> {
        let location: Self = serde_json::from_reader(File::open(path)?)?;
        if !location.parent.is_absolute()
            || !location.marker.starts_with(".mindwtr-")
            || location.marker.contains(['/', '\\', ':'])
        {
            return Err(io::Error::other("Invalid location"));
        }
        Ok(location)
    }
    fn schedule(&self, config: &Path) -> io::Result<()> {
        let tmp = config.join(&self.marker);
        let mut file = File::create_new(&tmp)?;
        file.write_all(&serde_json::to_vec(self)?)?;
        file.sync_all()?;
        drop(file);
        if config.join(REQUEST).try_exists()? {
            return Err(io::Error::other("Move already pending"));
        }
        fs::rename(tmp, config.join(REQUEST))
    }
    fn relocate(&self, source: &Path) -> io::Result<()> {
        let target = validate(source, &self.parent)?;
        let backup = source.with_file_name(BACKUP);
        if backup.try_exists()? {
            return Err(io::Error::other("Backup already exists"));
        }
        fs::rename(source, &backup)?;
        let result = copy_tree(&backup, &target).and_then(|_| {
            File::create_new(target.join(&self.marker))?.sync_all()?;
            junction::create(&target, source)
        });
        if result.is_err() {
            fs::rename(&backup, source)?;
        }
        result
    }
    fn check(&self, source: &Path) -> io::Result<()> {
        let target = self.parent.join(DESTINATION);
        if !junction::exists(source)?
            || !regular(&target)?.is_dir()
            || !regular(&target.join(&self.marker))?.is_file()
            || fs::canonicalize(source)? != fs::canonicalize(target)?
        {
            return Err(io::Error::other(
                "Mindwtr data unavailable. Check the data drive.",
            ));
        }
        Ok(())
    }
}

fn apply_request(config: &Path, source: &Path) -> io::Result<bool> {
    let request = config.join(REQUEST);
    let active = config.join(ACTIVE);
    if active.try_exists()? {
        Location::read(&active)?.check(source)?;
        return Ok(true);
    }
    if !request.try_exists()? {
        return Ok(true);
    }
    let location = Location::read(&request)?;
    let backup = source.with_file_name(BACKUP);
    if backup.try_exists()? {
        if matches!(source.symlink_metadata(), Err(e) if e.kind()==io::ErrorKind::NotFound) {
            fs::rename(backup, source)?;
            fs::remove_file(request)?;
            return Ok(false);
        }
        location.check(source)?;
    } else if location.relocate(source).is_err() {
        if !source.is_dir() || backup.try_exists()? {
            return Err(io::Error::other(
                "Check data-before-relocation before reopening Mindwtr",
            ));
        }
        fs::remove_file(request)?;
        return Ok(false);
    }
    fs::rename(request, active)?;
    Ok(true)
}

fn folders(app: &tauri::AppHandle) -> Option<(PathBuf, PathBuf)> {
    if crate::storage::is_portable_mode() || crate::install::is_windows_store_install() {
        return None;
    }
    let source = crate::storage::get_device_data_dir(app);
    if source.file_name() != Some("data".as_ref()) {
        return None;
    }
    Some((crate::storage::get_device_config_dir(app), source))
}

pub(crate) fn apply_pending(app: &tauri::AppHandle) -> io::Result<()> {
    if let Some((config, source)) = folders(app) {
        if !apply_request(&config, &source)? {
            app.dialog().message("Data move failed. Mindwtr is using the original folder. Check the destination for a partial copy before retrying.").show(|_|{});
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn data_location_status(app: tauri::AppHandle) -> &'static str {
    let Some((config, _)) = folders(&app) else {
        return "unsupported";
    };
    if config.join(ACTIVE).exists() {
        "moved"
    } else if config.join(REQUEST).exists() {
        "pending"
    } else {
        "available"
    }
}

#[tauri::command]
pub(crate) async fn choose_data_location(app: tauri::AppHandle) -> Result<bool, String> {
    let Some((config, source)) = folders(&app) else {
        return Ok(false);
    };
    if data_location_status(app.clone()) != "available" {
        return Ok(false);
    }
    let Some(folder) = app.dialog().file().blocking_pick_folder() else {
        return Ok(false);
    };
    let target = validate(&source, &folder.into_path().map_err(|_| "Invalid folder")?)
        .map_err(|_| "Choose a private local folder without an existing Mindwtr Data subfolder.")?;
    if !app.dialog().message(format!("Copy all workspaces, snapshots and attachments to {} on the next launch? Keep this drive connected. Use a private folder outside sync services. The original folder will remain as a backup.",target.display())).buttons(MessageDialogButtons::OkCancel).blocking_show(){return Ok(false);}
    Location::new(target.parent().ok_or("Invalid folder")?)
        .schedule(&config)
        .map_err(|_| "Cannot schedule move")?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_references_and_originals_survive_the_switch() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        let file = data.join("workspaces/work/attachments/report.pdf");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"original").unwrap();
        fs::write(mark(&file), b"[ZoneTransfer]\r\nZoneId=3").unwrap();
        let location = Location::new(root.path());
        location.relocate(&data).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"original");
        assert_eq!(
            fs::read(mark(&file)).unwrap(),
            b"[ZoneTransfer]\r\nZoneId=3"
        );
        fs::write(&file, b"new").unwrap();
        assert_eq!(
            fs::read(
                root.path()
                    .join(DESTINATION)
                    .join("workspaces/work/attachments/report.pdf")
            )
            .unwrap(),
            b"new"
        );
        assert_eq!(
            fs::read(
                root.path()
                    .join(BACKUP)
                    .join("workspaces/work/attachments/report.pdf")
            )
            .unwrap(),
            b"original"
        );
        assert!(location.relocate(&data).is_err());
        junction::delete(&data).unwrap();
    }

    #[test]
    fn refuses_overlaps_existing_destinations_and_links_without_losing_originals() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("data");
        fs::create_dir_all(data.join("nested")).unwrap();
        assert!(Location::new(&data.join("nested")).relocate(&data).is_err());
        let other = root.path().join("other");
        fs::create_dir_all(other.join(DESTINATION)).unwrap();
        assert!(Location::new(&other).relocate(&data).is_err());
        junction::create(&other, data.join("link")).unwrap();
        assert!(Location::new(root.path()).relocate(&data).is_err());
        assert!(data.join("nested").is_dir());
        junction::delete(data.join("link")).unwrap();
    }

    #[test]
    fn interrupted_copy_restores_original_and_missing_or_replaced_drive_cannot_open_blank_profile()
    {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("config");
        fs::create_dir(&config).unwrap();
        let data = root.path().join("data");
        fs::create_dir(root.path().join(BACKUP)).unwrap();
        let location = Location::new(root.path());
        location.schedule(&config).unwrap();
        assert!(!apply_request(&config, &data).unwrap());
        let db = data.join("mindwtr.db");
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("CREATE TABLE tasks (title TEXT); INSERT INTO tasks VALUES ('test')")
            .unwrap();
        drop(conn);
        location.schedule(&config).unwrap();
        assert!(apply_request(&config, &data).unwrap());
        assert!(apply_request(&config, &data).unwrap());
        let conn = rusqlite::Connection::open(&db).unwrap();
        assert_eq!(
            conn.query_row("SELECT title FROM tasks", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "test"
        );
        drop(conn);
        fs::rename(root.path().join(DESTINATION), root.path().join("offline")).unwrap();
        assert!(apply_request(&config, &data).is_err());
        fs::create_dir(root.path().join(DESTINATION)).unwrap();
        assert!(apply_request(&config, &data).is_err());
        junction::delete(&data).unwrap();
    }
}
