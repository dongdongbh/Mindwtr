use super::*;

fn folder(root: &Path, name: &str) -> PathBuf {
    let path = root.join(name);
    fs::create_dir_all(&path).unwrap();
    path
}

fn lab() -> (tempfile::TempDir, PathBuf) {
    let temp = temporary_folder_on_a_drive();
    let root = dunce::canonicalize(temp.path()).unwrap();
    (temp, root)
}

pub(crate) fn temporary_folder_on_a_drive() -> tempfile::TempDir {
    let usual = tempfile::tempdir().unwrap();
    #[cfg(target_os = "linux")]
    if is_on_mount(usual.path(), is_memory_mount) {
        let test_program = std::env::current_exe().unwrap();
        return tempfile::tempdir_in(test_program.parent().unwrap()).unwrap();
    }
    usual
}

#[test]
fn an_empty_folder_is_used_itself_and_a_used_one_gets_a_mindwtr_folder() {
    let (_temp, root) = lab();
    let rules = TargetRules::default();
    let empty = folder(&root, "empty");
    assert_eq!(check_destination(&empty, &rules), Ok(empty.clone()));

    let used = folder(&root, "used");
    fs::write(used.join("photo.jpg"), b"mine").unwrap();
    assert_eq!(
        check_destination(&used, &rules),
        Ok(used.join(LIBRARY_FOLDER_NAME))
    );
    assert!(!used.join(LIBRARY_FOLDER_NAME).exists());
    assert_eq!(fs::read_dir(&used).unwrap().count(), 1);

    folder(&used, "Mindwtr");
    assert_eq!(
        check_destination(&used, &rules),
        Ok(used.join(LIBRARY_FOLDER_NAME))
    );
    fs::write(used.join("Mindwtr").join("notes.txt"), b"mine").unwrap();
    assert_eq!(check_destination(&used, &rules), Err(Refusal::NotEmpty));
}

#[test]
fn a_missing_or_relative_folder_is_refused() {
    let (_temp, root) = lab();
    let rules = TargetRules::default();
    for path in [root.join("missing"), PathBuf::from("relative")] {
        assert_eq!(check_destination(&path, &rules), Err(Refusal::NotAFolder));
    }
}

#[test]
fn a_folder_that_holds_a_library_is_refused() {
    let (_temp, root) = lab();
    let rules = TargetRules::default();
    for (number, name) in [
        "mindwtr.db",
        "data.json",
        MARKER_FILE_NAME,
        "data/mindwtr.db",
        "profile/data/mindwtr.db",
        "Mindwtr/mindwtr.db",
        "Mindwtr/data.json",
    ]
    .iter()
    .enumerate()
    {
        let chosen = folder(&root, &format!("library-{number}"));
        let file = chosen.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, b"x").unwrap();
        assert_eq!(
            check_destination(&chosen, &rules),
            Err(Refusal::AlreadyHasLibrary),
            "{name}"
        );
    }
}

#[test]
fn own_folders_and_sync_folders_are_refused_inside_and_around() {
    let (_temp, root) = lab();
    let known = folder(&root, "known");
    let inside = folder(&known, "inside");
    let around = root.join("around");
    let deep = around.join("Mindwtr").join("sync");
    for (path, chosen) in [(known.clone(), known), (root.join("known"), inside)] {
        let own = TargetRules {
            own_folders: vec![path.clone()],
            ..TargetRules::default()
        };
        assert_eq!(check_destination(&chosen, &own), Err(Refusal::OwnFolder));
        let sync = TargetRules {
            sync_folders: vec![path],
            ..TargetRules::default()
        };
        assert_eq!(check_destination(&chosen, &sync), Err(Refusal::SyncFolder));
    }
    fs::create_dir_all(&around).unwrap();
    fs::write(around.join("photo.jpg"), b"mine").unwrap();
    let sync = TargetRules {
        sync_folders: vec![deep],
        ..TargetRules::default()
    };
    assert_eq!(check_destination(&around, &sync), Err(Refusal::SyncFolder));
}

#[test]
fn a_link_does_not_hide_a_sync_folder() {
    let (_temp, root) = lab();
    let sync = folder(&root, "sync");
    let link = root.join("shortcut");
    crate::data_folder::create_folder_link(&sync, &link).unwrap();
    let rules = TargetRules {
        sync_folders: vec![sync],
        ..TargetRules::default()
    };
    assert_eq!(check_destination(&link, &rules), Err(Refusal::SyncFolder));
}

#[test]
fn cloud_folders_are_refused_by_place_name_and_marker() {
    let (_temp, root) = lab();
    let known = folder(&root, "somewhere");
    let rules = TargetRules {
        cloud_folders: vec![("Dropbox".into(), known.clone())],
        ..TargetRules::default()
    };
    assert_eq!(
        check_destination(&folder(&known, "deep"), &rules),
        Err(Refusal::CloudFolder("Dropbox".into()))
    );

    let rules = TargetRules::default();
    for name in [
        "Dropbox",
        "Dropbox (Personal)",
        "OneDrive - Example",
        "Nextcloud",
        "iCloudDrive",
        "Google Drive",
    ] {
        let chosen = folder(&folder(&root, name), "deep");
        assert_eq!(
            check_destination(&chosen, &rules),
            Err(Refusal::CloudFolder(name.into())),
            "{name}"
        );
    }
    for (number, marker) in [
        ".dropbox",
        ".stfolder",
        ".sync_1a2b.db",
        ".nextcloudsync.log",
    ]
    .iter()
    .enumerate()
    {
        let shared = folder(&root, &format!("shared-{number}"));
        fs::write(shared.join(marker), b"").unwrap();
        assert!(
            matches!(
                check_destination(&folder(&shared, "deep"), &rules),
                Err(Refusal::CloudFolder(_))
            ),
            "{marker}"
        );
    }
    for name in ["Dropboxes", "Megastore", "Cloudy"] {
        let chosen = folder(&root, name);
        assert_eq!(check_destination(&chosen, &rules), Ok(chosen.clone()));
    }
}

#[test]
fn the_dropbox_settings_folder_in_the_home_folder_is_not_a_dropbox() {
    let (_temp, root) = lab();
    folder(&root, ".dropbox");
    let chosen = folder(&root, "library");
    assert_eq!(
        check_destination(&chosen, &TargetRules::default()),
        Ok(chosen.clone())
    );
}

#[test]
fn the_dropbox_info_file_names_every_account_folder() {
    assert_eq!(
        dropbox_folders(r#"{"personal":{"path":"/a"},"business":{"path":"/b","host":1}}"#),
        [PathBuf::from("/b"), PathBuf::from("/a")]
    );
    assert!(dropbox_folders("broken").is_empty());
}

#[test]
fn network_mounts_are_recognized_by_the_deepest_mount() {
    let mounts = "\
22 1 8:2 / / rw shared:1 - ext4 /dev/sda2 rw
30 22 0:44 / /mnt/nas rw - cifs //nas/share rw
31 22 8:17 / /mnt/usb\\040stick rw - fuseblk /dev/sdb1 rw
32 30 8:33 / /mnt/nas/local rw - ext4 /dev/sdc1 rw
33 22 0:50 / /home/a/remote rw - fuse.sshfs host: rw
34 22 0:51 / /srv rw - nfs4 host:/srv rw
";
    for (path, expected) in [
        ("/home/a", false),
        ("/mnt/nas/mindwtr", true),
        ("/mnt/nas/local/mindwtr", false),
        ("/mnt/nasty", false),
        ("/mnt/usb stick/mindwtr", false),
        ("/home/a/remote", true),
        ("/srv/data", true),
    ] {
        assert_eq!(
            is_network_mount(mounts, Path::new(path)),
            expected,
            "{path}"
        );
    }
}

#[test]
fn a_folder_in_memory_is_recognized_by_the_deepest_mount() {
    let mounts = "\
22 1 8:2 / / rw shared:1 - ext4 /dev/sda2 rw
30 22 0:44 / /tmp rw - tmpfs tmpfs rw,size=32g
31 22 0:45 / /mnt/ram rw - ramfs ramfs rw
32 30 8:33 / /tmp/disk rw - ext4 /dev/sdc1 rw
33 22 0:50 / /mnt/nas rw - nfs4 host:/srv rw
";
    for (path, expected) in [
        ("/tmp/Mindwtr", true),
        ("/mnt/ram/Mindwtr", true),
        ("/tmp/disk/Mindwtr", false),
        ("/tmpfiles", false),
        ("/home/a", false),
        ("/mnt/nas/Mindwtr", false),
    ] {
        assert_eq!(is_memory_mount(mounts, Path::new(path)), expected, "{path}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_folder_in_memory_is_refused_with_its_own_reason() {
    let temp = tempfile::tempdir_in("/dev/shm").unwrap();
    let refusal = check_destination(temp.path(), &TargetRules::default()).unwrap_err();
    assert_eq!(refusal, Refusal::InMemory);
    assert_eq!(refusal.reason(), "inMemory");
}

#[cfg(unix)]
#[test]
fn a_read_only_folder_is_refused() {
    use std::os::unix::fs::PermissionsExt;

    let (_temp, root) = lab();
    let chosen = folder(&root, "read-only");
    fs::write(chosen.join("photo.jpg"), b"mine").unwrap();
    fs::set_permissions(&chosen, fs::Permissions::from_mode(0o500)).unwrap();
    let result = check_destination(&chosen, &TargetRules::default());
    fs::set_permissions(&chosen, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(result, Err(Refusal::NotWritable));
}

#[test]
fn a_path_near_the_windows_limit_is_refused() {
    assert!(fits_windows_path_limit("D:\\Mindwtr"));
    assert!(!fits_windows_path_limit(&"a".repeat(121)));
}

#[cfg(windows)]
#[test]
fn a_drive_root_gets_its_own_folder_and_is_not_a_network_drive() {
    let system = PathBuf::from(std::env::var("SystemDrive").unwrap() + "\\");
    assert!(is_volume_root(&system));
    assert!(!is_not_a_lasting_local_drive(&system));
    assert!(is_not_a_lasting_local_drive(Path::new(
        "\\\\server\\share\\folder"
    )));
}

#[cfg(windows)]
#[test]
fn other_accounts_lose_their_rights_to_the_new_folder() {
    let (_temp, root) = lab();
    let private = folder(&root, "private");
    assert!(volume_keeps_access_rights(&private));
    restrict_folder_to_owner(&private).unwrap();
    fs::write(private.join("mine.txt"), b"mine").unwrap();
    let output = std::process::Command::new("icacls")
        .arg(&private)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout);
    assert_eq!(text.matches(":(OI)(CI)(F)").count(), 3, "{text}");
    assert!(!text.contains("(I)"), "{text}");
}
