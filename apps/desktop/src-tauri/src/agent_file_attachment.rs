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
const COPY_FAILED: &str = "attachment_copy_failed";

pub(crate) fn refusal_message(code: &str) -> Option<&'static str> {
    Some(match code {
        NOT_A_LOCAL_PATH => "Give the absolute path of a file on this computer. Network and device paths are not accepted.",
        UNREADABLE => "The file does not exist, or Mindwtr cannot read it. The Mac App Store and Flatpak versions of Mindwtr can read only folders that the user has allowed.",
        NOT_A_REGULAR_FILE => "The path is not a normal file. Folders and special files cannot be attached.",
        OWN_STORAGE => "Files in Mindwtr's own settings and data folders cannot be attached.",
        ATTACHMENT_IMPORT_TOO_LARGE => "The file is larger than 50 MB, the limit for attachments.",
        COPY_FAILED => "Mindwtr could not save its copy of the file. Check the free disk space.",
        _ => return None,
    })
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
    let title = title.split(['?', '#']).next()?;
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

    fn folders() -> Folders {
        let root = tempfile::tempdir().unwrap();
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
            root: tempfile::tempdir().unwrap(),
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
}
