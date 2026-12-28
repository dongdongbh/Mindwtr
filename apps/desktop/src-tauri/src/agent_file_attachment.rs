use crate::local_api::{generate_uuid_v4, now_iso};
use crate::platform::{
    ensure_local_attachment_path, import_attachment_into, require_local_resolved_path,
    ATTACHMENT_IMPORT_TOO_LARGE,
};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

const MAX_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
const NOT_A_LOCAL_PATH: &str = "attachment_path_not_local";
const UNREADABLE: &str = "attachment_not_readable";
const NOT_A_REGULAR_FILE: &str = "attachment_not_a_file";
const OWN_STORAGE: &str = "attachment_in_app_storage";
const HIDDEN_PLACE: &str = "attachment_in_hidden_folder";
const COPY_FAILED: &str = "attachment_copy_failed";

pub(crate) fn refusal_message(code: &str) -> Option<&'static str> {
    Some(match code {
        NOT_A_LOCAL_PATH => "Give the absolute path of a file on this computer. Network and device paths are not accepted.",
        UNREADABLE => "The file does not exist, or Mindwtr cannot read it. The Mac App Store and Flatpak versions of Mindwtr can read only folders that the user has allowed.",
        NOT_A_REGULAR_FILE => "The path is not a normal file. Folders and special files cannot be attached.",
        OWN_STORAGE => "Files in Mindwtr's own settings and data folders cannot be attached.",
        HIDDEN_PLACE => "Hidden files and files in hidden folders cannot be attached. Move the file to a normal folder, such as Documents.",
        ATTACHMENT_IMPORT_TOO_LARGE => "The file is larger than 50 MB, the limit for attachments.",
        COPY_FAILED => "Mindwtr could not save its copy of the file. Check the free disk space.",
        _ => return None,
    })
}

fn is_hidden_place(system: &str, home: &str, path: &str) -> bool {
    let parts = |path: &str| -> Vec<String> {
        path.split(|c| c == '/' || (c == '\\' && system == "windows"))
            .filter(|part| !matches!(*part, "" | "." | ".."))
            .map(str::to_lowercase)
            .collect()
    };
    let (parts, home) = (parts(path), parts(home));
    parts.iter().any(|part| part.starts_with('.'))
        || match system {
            "windows" => parts.iter().any(|part| part == "appdata"),
            "macos" => (0..parts.len()).any(|index| {
                let in_library = parts[index] == "library"
                    && (parts[..index] == home[..] || index >= 2 && parts[index - 2] == "users");
                let shared = parts
                    .get(index + 1)
                    .is_some_and(|part| part == "mobile documents" || part == "cloudstorage");
                in_library && !shared
            }),
            _ => false,
        }
}

fn is_in_hidden_place(path: &Path) -> bool {
    let home = std::env::var_os("HOME").unwrap_or_default();
    is_hidden_place(
        std::env::consts::OS,
        &home.to_string_lossy(),
        &path.to_string_lossy(),
    )
}

fn attachable_source(path: &str, own_folders: &[PathBuf]) -> Result<PathBuf, &'static str> {
    ensure_local_attachment_path(path).map_err(|_| NOT_A_LOCAL_PATH)?;
    if !Path::new(path).is_absolute() {
        return Err(NOT_A_LOCAL_PATH);
    }
    let source = fs::canonicalize(path).map_err(|_| UNREADABLE)?;
    let source = require_local_resolved_path(source).map_err(|_| NOT_A_LOCAL_PATH)?;
    if source
        .ancestors()
        .any(|folder| own_folders.iter().any(|own| is_same_folder(folder, own)))
    {
        return Err(OWN_STORAGE);
    }
    if is_in_hidden_place(Path::new(path)) || is_in_hidden_place(&source) {
        return Err(HIDDEN_PLACE);
    }
    if ["/proc", "/sys", "/dev"]
        .iter()
        .any(|folder| source.starts_with(folder))
    {
        return Err(NOT_A_REGULAR_FILE);
    }
    if !fs::metadata(&source).map_err(|_| UNREADABLE)?.is_file() {
        return Err(NOT_A_REGULAR_FILE);
    }
    File::open(&source).map_err(|_| UNREADABLE)?;
    Ok(source)
}

#[cfg(unix)]
fn is_same_folder(folder: &Path, own: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(folder), fs::metadata(own)) {
        (Ok(folder), Ok(own)) => folder.dev() == own.dev() && folder.ino() == own.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn is_same_folder(folder: &Path, own: &Path) -> bool {
    fs::canonicalize(own).is_ok_and(|own| own == folder)
}

fn extension(title: &str) -> Option<String> {
    let (_, extension) = title.rsplit_once('.')?;
    ((1..=8).contains(&extension.len())
        && extension.bytes().all(|byte| byte.is_ascii_alphanumeric()))
    .then(|| extension.to_ascii_lowercase())
}

fn mime_type(extension: &str) -> Option<&'static str> {
    Some(match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "caf" => "audio/x-caf",
        "ogg" | "oga" => "audio/ogg",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "epub" => "application/epub+zip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        _ => return None,
    })
}

pub(crate) fn with_copied_file<T>(
    attachments_folder: &Path,
    own_folders: &[PathBuf],
    path: &str,
    save: impl FnOnce(&Value) -> Result<T, String>,
) -> Result<(T, u64), String> {
    let source = attachable_source(path, own_folders)?;
    let title = Path::new(path)
        .file_name()
        .ok_or(NOT_A_REGULAR_FILE)?
        .to_string_lossy();
    let extension = extension(&title);
    let id = generate_uuid_v4();
    let file_name = match &extension {
        Some(extension) => format!("{id}.{extension}"),
        None => id.clone(),
    };
    let (copy, size) = import_attachment_into(
        attachments_folder,
        &source,
        &file_name,
        Some(MAX_ATTACHMENT_BYTES),
    )
    .map_err(|error| match error.as_str() {
        ATTACHMENT_IMPORT_TOO_LARGE => ATTACHMENT_IMPORT_TOO_LARGE,
        _ => COPY_FAILED,
    })?;
    let now = now_iso();
    let mut attachment = json!({
        "id": id, "kind": "file", "title": title, "uri": copy.to_string_lossy(), "size": size,
        "localStatus": "available", "createdAt": now, "updatedAt": now,
    });
    if let Some(mime_type) = extension.as_deref().and_then(mime_type) {
        attachment["mimeType"] = json!(mime_type);
    }
    match save(&attachment) {
        Ok(saved) => Ok((saved, size)),
        Err(error) => {
            let _ = fs::remove_file(&copy);
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folders {
        root: tempfile::TempDir,
        attachments: PathBuf,
        own: Vec<PathBuf>,
    }

    fn folder_outside_hidden_places() -> tempfile::TempDir {
        let target = Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
        fs::create_dir_all(&target).unwrap();
        tempfile::Builder::new()
            .prefix("mindwtr-attach-")
            .tempdir_in(target)
            .unwrap()
    }

    fn folders() -> Folders {
        let root = folder_outside_hidden_places();
        let config = root.path().join("config");
        let data = root.path().join("data");
        fs::create_dir_all(config.join("workspaces/work")).unwrap();
        fs::create_dir_all(&data).unwrap();
        Folders {
            attachments: data.join("attachments"),
            own: vec![config, data, root.path().join("never-created")],
            root,
        }
    }

    impl Folders {
        fn file(&self, name: &str, content: &[u8]) -> String {
            let path = self.root.path().join(name);
            fs::write(&path, content).unwrap();
            path.to_str().unwrap().to_string()
        }

        fn attach(&self, path: &str) -> Result<Value, String> {
            with_copied_file(&self.attachments, &self.own, path, |attachment| {
                Ok(attachment.clone())
            })
            .map(|(attachment, _)| attachment)
        }

        fn copies(&self) -> usize {
            self.attachments.read_dir().map_or(0, Iterator::count)
        }

        fn assert_refused(&self, path: &str, code: &str) {
            let before = self.copies();
            assert_eq!(self.attach(path).unwrap_err(), code, "{path}");
            assert_eq!(self.copies(), before, "{path} leaves no copy");
            let message = refusal_message(code).unwrap();
            assert!(path.is_empty() || !message.contains(path));
        }
    }

    #[test]
    fn a_linked_data_folder_stays_an_own_folder_and_takes_the_copy() {
        let mut folders = folders();
        let (link, real) = crate::data_folder::linked_data_folder(folders.root.path());
        folders.attachments = link.join("attachments");
        folders.own = vec![link.clone()];
        fs::write(real.join("mindwtr.db"), b"library").unwrap();
        for folder in [&link, &real] {
            folders.assert_refused(folder.join("mindwtr.db").to_str().unwrap(), OWN_STORAGE);
        }
        folders.attach(&folders.file("plan.pdf", b"pdf")).unwrap();
        assert_eq!(fs::read_dir(real.join("attachments")).unwrap().count(), 1);
    }

    #[test]
    fn a_copied_file_has_the_same_fields_as_add_file_plus_its_mime_type() {
        let folders = folders();
        let path = folders.file("Invoice 7.PDF", b"%PDF-1.4\n");
        let attachment = folders.attach(&path).unwrap();
        let mut expected: Vec<String> = serde_json::from_str(include_str!(
            "../../../../packages/core/src/__fixtures__/added-file-attachment-fields.json"
        ))
        .unwrap();
        expected.push("mimeType".into());
        expected.sort();
        let mut fields: Vec<_> = attachment.as_object().unwrap().keys().cloned().collect();
        fields.sort();
        assert_eq!(fields, expected);

        let id = attachment["id"].as_str().unwrap();
        let copy = folders.attachments.join(format!("{id}.pdf"));
        assert_eq!(attachment["uri"], copy.to_str().unwrap());
        assert_eq!(fs::read(copy).unwrap(), b"%PDF-1.4\n");
        assert_eq!(attachment["kind"], "file");
        assert_eq!(attachment["title"], "Invoice 7.PDF");
        assert_eq!(attachment["size"], 9);
        assert_eq!(attachment["localStatus"], "available");
        assert_eq!(attachment["mimeType"], "application/pdf");
        assert_eq!(attachment["createdAt"], attachment["updatedAt"]);
        assert!(Path::new(&path).exists());
    }

    #[test]
    fn any_file_type_is_copied_and_an_unknown_type_saves_no_mime_type() {
        let folders = folders();
        for (name, extension, mime_type) in [
            ("photo.JPG", ".jpg", Some("image/jpeg")),
            ("Invoice #123.pdf", ".pdf", Some("application/pdf")),
            ("Notes.txt#2.pdf", ".pdf", Some("application/pdf")),
            ("notes.md", ".md", Some("text/markdown")),
            ("backup.xyz", ".xyz", None),
            ("tool.exe", ".exe", None),
            ("README", "", None),
            ("name.toolongextension", "", None),
        ] {
            let attachment = folders.attach(&folders.file(name, b"content")).unwrap();
            let id = attachment["id"].as_str().unwrap();
            assert!(attachment["uri"]
                .as_str()
                .unwrap()
                .ends_with(&format!("{id}{extension}")));
            assert_eq!(
                attachment.get("mimeType").and_then(Value::as_str),
                mime_type,
                "{name}"
            );
            assert_eq!(attachment.get("mimeType").is_some(), mime_type.is_some());
        }
    }

    #[test]
    fn a_failed_task_write_removes_the_copy() {
        let folders = folders();
        let path = folders.file("note.txt", b"note");
        let result = with_copied_file(&folders.attachments, &folders.own, &path, |attachment| {
            assert!(Path::new(attachment["uri"].as_str().unwrap()).exists());
            Err::<(), _>("task_version_conflict".to_string())
        });
        assert_eq!(result.unwrap_err(), "task_version_conflict");
        assert_eq!(folders.copies(), 0);
        assert!(Path::new(&path).exists());
    }

    #[test]
    fn network_device_and_relative_paths_are_refused_before_the_file_system_is_read() {
        let folders = folders();
        let existing = folders.file("note.txt", b"note");
        for path in [
            format!("/{existing}"),
            "//server/share/note.txt".into(),
            r"\\server\share\note.txt".into(),
            r"\\?\C:\note.txt".into(),
            r"\\.\PhysicalDrive0".into(),
            r"/\server/share/note.txt".into(),
            "note.txt".into(),
            "~/note.txt".into(),
            format!("file://{existing}"),
            format!("{existing}\0"),
            String::new(),
        ] {
            folders.assert_refused(&path, NOT_A_LOCAL_PATH);
        }
    }

    #[test]
    fn missing_large_and_not_normal_files_are_refused() {
        let folders = folders();
        let at = |name: &str| folders.root.path().join(name).to_str().unwrap().to_string();
        folders.assert_refused(&at("missing.txt"), UNREADABLE);
        fs::create_dir(at("folder")).unwrap();
        folders.assert_refused(&at("folder"), NOT_A_REGULAR_FILE);
        let large = File::create(at("large.bin")).unwrap();
        large.set_len(MAX_ATTACHMENT_BYTES).unwrap();
        assert!(folders.attach(&at("large.bin")).is_ok());
        large.set_len(MAX_ATTACHMENT_BYTES + 1).unwrap();
        folders.assert_refused(&at("large.bin"), ATTACHMENT_IMPORT_TOO_LARGE);
        assert!(refusal_message(UNREADABLE)
            .unwrap()
            .contains("Mac App Store and Flatpak"));
    }

    #[test]
    fn files_in_the_app_folders_are_refused() {
        let folders = folders();
        for name in [
            "config/secrets.toml",
            "config/workspaces/work/config.toml",
            "data/mindwtr.db",
        ] {
            let path = folders.file(name, b"private");
            folders.assert_refused(&path, OWN_STORAGE);
        }
        let through_parent = folders
            .root
            .path()
            .join("data/../config/secrets.toml")
            .to_str()
            .unwrap()
            .to_string();
        folders.assert_refused(&through_parent, OWN_STORAGE);
        let similar = folders.root.path().join("config-of-another-app");
        fs::create_dir(&similar).unwrap();
        let allowed = folders.file("config-of-another-app/secrets.toml", b"public");
        assert!(folders.attach(&allowed).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn links_to_the_app_folders_unreadable_files_and_pipes_are_refused() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let folders = folders();
        let at = |name: &str| folders.root.path().join(name).to_str().unwrap().to_string();
        let secret = folders.file("config/secrets.toml", b"private");
        symlink(&secret, at("link.txt")).unwrap();
        folders.assert_refused(&at("link.txt"), OWN_STORAGE);
        symlink(at("config"), at("linked-folder")).unwrap();
        folders.assert_refused(&at("linked-folder/secrets.toml"), OWN_STORAGE);

        let note = folders.file("note.txt", b"note");
        symlink(&note, at("note-link.txt")).unwrap();
        assert_eq!(
            folders.attach(&at("note-link.txt")).unwrap()["title"],
            "note-link.txt"
        );

        let moved = folders.root.path().join("moved-data");
        fs::create_dir(&moved).unwrap();
        fs::write(moved.join("mindwtr.db"), b"private").unwrap();
        symlink(&moved, at("data-link")).unwrap();
        let linked_own = Folders {
            attachments: folders.attachments.clone(),
            own: vec![PathBuf::from(at("data-link"))],
            root: folder_outside_hidden_places(),
        };
        linked_own.assert_refused(moved.join("mindwtr.db").to_str().unwrap(), OWN_STORAGE);

        let locked = folders.file("locked.txt", b"locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if File::open(&locked).is_err() {
            folders.assert_refused(&locked, UNREADABLE);
        }
        let pipe = at("pipe");
        assert!(std::process::Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success());
        folders.assert_refused(&pipe, NOT_A_REGULAR_FILE);
    }

    #[test]
    fn hidden_places_are_known_on_every_system() {
        for (system, home, path, hidden) in [
            ("linux", "/home/ana", "/home/ana/Documents/a.pdf", false),
            ("linux", "/home/ana", "/home/ana/notes/v1.2/a.b.pdf", false),
            (
                "linux",
                "/home/ana",
                "/home/ana/./x/../Documents/a.pdf",
                false,
            ),
            ("linux", "/home/ana", "/home/ana/.ssh/id_ed25519", true),
            ("linux", "/home/ana", "/home/ana/project/.env", true),
            ("linux", "/home/ana", "/home/ana/Library/a.pdf", false),
            ("linux", "/home/ana", "/home/ana/AppData/a.pdf", false),
            ("macos", "/Users/ana", "/Users/ana/Documents/a.pdf", false),
            ("macos", "/Users/ana", "/Users/ana/.aws/credentials", true),
            ("macos", "/Users/ana", "/.vol/1/2", true),
            ("macos", "/Users/ana", "/Users/ana/Library/Mail/a.eml", true),
            ("macos", "/Users/ana", "/users/Ana/library/Mail/a.eml", true),
            ("macos", "/Users/ana", "/Users/ben/Library/Mail/a.eml", true),
            (
                "macos",
                "/Users/ana",
                "/System/Volumes/Data/Users/ana/Library/Mail/a.eml",
                true,
            ),
            (
                "macos",
                "/Volumes/Work/ana",
                "/Volumes/Work/ana/Library/a",
                true,
            ),
            (
                "macos",
                "/Users/ana",
                "/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/a.pdf",
                false,
            ),
            (
                "macos",
                "/Users/ana",
                "/Users/ana/Library/CloudStorage/Dropbox/a.pdf",
                false,
            ),
            (
                "macos",
                "/Users/ana",
                "/Users/ana/Library/CloudStorage/Dropbox/.cache/a",
                true,
            ),
            (
                "macos",
                "/Users/ana",
                "/Users/ana/Books/Library/a.pdf",
                false,
            ),
            ("macos", "", "/Users/ana/Documents/a.pdf", false),
            ("windows", "", r"C:\Users\ana\Documents\a.pdf", false),
            ("windows", "", r"\\?\C:\Users\ana\Documents\a.pdf", false),
            ("windows", "", r"C:\Users\ana\AppData\Roaming\a.txt", true),
            ("windows", "", r"C:\Users\ana\appdata\Local\a.txt", true),
            ("windows", "", "C:/Users/ana/APPDATA/Local/a.txt", true),
            ("windows", "", r"C:\Users\ana\.ssh\id_ed25519", true),
            ("windows", "", r"C:\Users\ana\MyAppData\a.txt", false),
        ] {
            assert_eq!(
                is_hidden_place(system, home, path),
                hidden,
                "{system} {path}"
            );
        }
    }

    #[test]
    fn hidden_files_and_files_in_hidden_folders_are_refused() {
        let folders = folders();
        fs::create_dir_all(folders.root.path().join(".ssh/deep")).unwrap();
        for name in [".env", ".ssh/id_ed25519", ".ssh/deep/notes.txt"] {
            folders.assert_refused(&folders.file(name, b"private"), HIDDEN_PLACE);
        }
        assert!(refusal_message(HIDDEN_PLACE).unwrap().contains("Documents"));
        fs::create_dir(folders.root.path().join("config/.git")).unwrap();
        folders.assert_refused(&folders.file("config/.git/note", b"private"), OWN_STORAGE);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_into_or_out_of_a_hidden_folder_is_refused() {
        use std::os::unix::fs::symlink;
        let folders = folders();
        let at = |name: &str| folders.root.path().join(name).to_str().unwrap().to_string();
        fs::create_dir(at(".ssh")).unwrap();
        symlink(folders.file(".ssh/id_ed25519", b"private"), at("key.txt")).unwrap();
        folders.assert_refused(&at("key.txt"), HIDDEN_PLACE);
        symlink(folders.file("visible.txt", b"private"), at(".ssh/config")).unwrap();
        folders.assert_refused(&at(".ssh/config"), HIDDEN_PLACE);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn files_of_the_running_system_are_refused() {
        let folders = folders();
        for path in [
            "/proc/self/environ",
            "/proc/version",
            "/sys/kernel/uevent_seqnum",
        ] {
            assert!(fs::metadata(path).unwrap().is_file());
            folders.assert_refused(path, NOT_A_REGULAR_FILE);
        }
        let link = folders.root.path().join("environ.txt");
        std::os::unix::fs::symlink("/proc/self/environ", &link).unwrap();
        folders.assert_refused(link.to_str().unwrap(), NOT_A_REGULAR_FILE);
        let shared = tempfile::Builder::new()
            .prefix("mindwtr-attach-")
            .tempfile_in("/dev/shm");
        if let Ok(shared) = shared {
            folders.assert_refused(shared.path().to_str().unwrap(), NOT_A_REGULAR_FILE);
        }
    }
}
