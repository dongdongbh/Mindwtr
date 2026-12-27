use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::Manager;

use crate::audio::{stream_to_file, verify_file_sha256};

const RELEASE_DOWNLOAD_PREFIX: &str = "https://github.com/dongdongbh/Mindwtr/releases/download/";
const LABEL: &str = "Mindwtr update";
const MAX_SAVED_COPIES: usize = 100;

#[tauri::command]
pub(crate) async fn download_checked_update(
    app: tauri::AppHandle,
    url: String,
    sha256: String,
) -> Result<Option<String>, String> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let file_name = release_file_name(&url)?;
        let saved = save_checked_download(&url, file_name, &sha256, &downloads)?;
        if saved.is_some() {
            if let Err(error) = open::that_detached(&downloads) {
                log::warn!("Could not open the downloads folder after an update download: {error}");
            }
        }
        Ok(saved.map(|path| path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|error| format!("Update download task failed: {error}"))?
}

fn release_file_name(url: &str) -> Result<&str, String> {
    url.strip_prefix(RELEASE_DOWNLOAD_PREFIX)
        .and_then(|rest| rest.split_once('/'))
        .map(|(_tag, file_name)| file_name)
        .filter(|name| {
            !name.starts_with('.')
                && !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        })
        .ok_or_else(|| "Not a Mindwtr release file".to_string())
}

fn save_checked_download(
    url: &str,
    file_name: &str,
    sha256: &str,
    downloads: &Path,
) -> Result<Option<PathBuf>, String> {
    let mut partial = tempfile::Builder::new()
        .prefix("mindwtr-update-")
        .suffix(".part")
        .tempfile_in(downloads)
        .map_err(|error| error.to_string())?;
    stream_to_file(url, partial.path(), LABEL, |_, _| {})?;
    if verify_file_sha256(partial.path(), LABEL, sha256).is_err() {
        return Ok(None);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(partial.path(), fs::Permissions::from_mode(0o644))
            .map_err(|error| error.to_string())?;
    }
    for copy in 0..MAX_SAVED_COPIES {
        let destination = downloads.join(numbered_name(file_name, copy));
        if verify_file_sha256(&destination, LABEL, sha256).is_ok() {
            return Ok(Some(destination));
        }
        match partial.persist_noclobber(&destination) {
            Ok(_) => {
                mark_as_downloaded(&destination);
                return Ok(Some(destination));
            }
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                partial = error.file;
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Too many copies of this update in the downloads folder".to_string())
}

fn numbered_name(file_name: &str, copy: usize) -> String {
    if copy == 0 {
        return file_name.to_string();
    }
    match file_name.rsplit_once('.') {
        Some((stem, extension)) => format!("{stem} ({copy}).{extension}"),
        None => format!("{file_name} ({copy})"),
    }
}

#[cfg(target_os = "windows")]
fn mark_as_downloaded(path: &Path) {
    let mut zone = path.as_os_str().to_os_string();
    zone.push(":Zone.Identifier");
    if let Err(error) = fs::write(zone, "[ZoneTransfer]\r\nZoneId=3\r\n") {
        log::warn!("Could not mark the update as a downloaded file: {error}");
    }
}

#[cfg(not(target_os = "windows"))]
fn mark_as_downloaded(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    const BODY: &[u8] = b"installer bytes";

    fn serve_once(content_length: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let url = format!("http://{}/update", listener.local_addr().expect("address"));
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut request = [0u8; 2048];
            let _ = stream.read(&mut request);
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {content_length}\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(BODY);
        });
        url
    }

    fn digest() -> String {
        format!("{:x}", Sha256::digest(BODY))
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .expect("read dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .to_string()
            })
            .collect();
        names.sort();
        names
    }

    #[test]
    fn saves_the_checked_file_and_keeps_a_different_file_of_the_same_name() {
        let dir = tempfile::tempdir().expect("temp dir");
        fs::write(dir.path().join("app.exe"), b"the user's own file").expect("own file");
        let saved =
            save_checked_download(&serve_once(BODY.len()), "app.exe", &digest(), dir.path())
                .expect("download")
                .expect("checked");
        assert_eq!(saved, dir.path().join("app (1).exe"));
        assert_eq!(fs::read(&saved).expect("saved"), BODY);
        assert_eq!(
            fs::read(dir.path().join("app.exe")).expect("own file"),
            b"the user's own file"
        );
        let again =
            save_checked_download(&serve_once(BODY.len()), "app.exe", &digest(), dir.path())
                .expect("download")
                .expect("checked");
        assert_eq!(again, saved);
        assert_eq!(names(dir.path()), ["app (1).exe", "app.exe"]);
    }

    #[test]
    fn leaves_nothing_behind_when_the_file_differs_or_is_cut_short() {
        let dir = tempfile::tempdir().expect("temp dir");
        assert_eq!(
            save_checked_download(
                &serve_once(BODY.len()),
                "app.exe",
                &"0".repeat(64),
                dir.path()
            ),
            Ok(None)
        );
        assert!(save_checked_download(
            &serve_once(BODY.len() + 5),
            "app.exe",
            &digest(),
            dir.path()
        )
        .is_err());
        assert!(names(dir.path()).is_empty());
    }

    #[test]
    fn accepts_only_files_of_a_mindwtr_release() {
        assert_eq!(
            release_file_name(
                "https://github.com/dongdongbh/Mindwtr/releases/download/v1.4.1/Mindwtr-1.4.1-x86_64.AppImage"
            ),
            Ok("Mindwtr-1.4.1-x86_64.AppImage")
        );
        for url in [
            "https://github.com/someone/else/releases/download/v1/app.exe",
            "https://github.com/dongdongbh/Mindwtr/releases/download/v1/",
            "https://github.com/dongdongbh/Mindwtr/releases/download/v1/../app.exe",
            "https://github.com/dongdongbh/Mindwtr/releases/download/v1/..%2Fapp.exe",
            "https://github.com/dongdongbh/Mindwtr/releases/download/v1/.bashrc",
            "file:///etc/passwd",
        ] {
            assert!(release_file_name(url).is_err(), "{url}");
        }
    }
}
