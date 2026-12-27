use super::super::tests::*;
use super::*;

fn lab_with_kept_copy() -> (Lab, PathBuf) {
    let (lab, folder) = moved_lab();
    let away = lab.root.join("away");
    fs::rename(lab.drive("one"), &away).unwrap();
    lab.places.start_empty().unwrap();
    make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
    fs::rename(&away, lab.drive("one")).unwrap();
    lab.places.choose_standard_library().unwrap();
    assert_eq!(lab.state().kept_copies, [folder.clone()]);
    (lab, folder)
}

fn kept_copy_can_go(lab: &Lab) -> bool {
    let copies = lab.places.describe_folders().unwrap().copies;
    copies
        .iter()
        .find(|copy| copy.may_differ)
        .unwrap()
        .can_delete
}

#[test]
fn settings_show_the_folder_in_use_and_every_copy_with_its_size() {
    let lab = Lab::new();
    let before = lab.places.describe_folders().unwrap();
    assert_eq!(before.folder, lab.places.standard);
    assert!(!before.is_moved && before.copies.is_empty());
    let (lab, folder) = moved_lab();
    let info = lab.places.describe_folders().unwrap();
    assert_eq!((info.folder, info.is_moved), (folder, true));
    let copy = &info.copies[0];
    assert!(copy.can_delete && copy.is_there && !copy.may_differ);
    let old = lab.state().old_copies[0].folder.clone();
    for (shown, real) in [(copy.size, &old), (info.size, &lab.places.standard)] {
        let files = exact_contents(real);
        let expected: u64 = files
            .keys()
            .map(|name| fs::metadata(real.join(name)).unwrap())
            .filter(|metadata| metadata.is_file())
            .map(|metadata| metadata.len())
            .sum();
        assert!(files.contains_key(Path::new(DB_FILE_NAME)));
        assert!(shown.unwrap() >= expected);
    }
}

#[test]
fn a_copy_on_a_drive_that_is_not_connected_stays_in_the_list() {
    let (lab, folder) = lab_with_kept_copy();
    fs::rename(lab.drive("one"), lab.root.join("away")).unwrap();
    let copies = lab.places.describe_folders().unwrap().copies;
    let kept = copies.iter().find(|copy| copy.may_differ).unwrap();
    assert_eq!(kept.folder, folder);
    assert_eq!(
        (kept.is_there, kept.size, kept.can_delete),
        (false, None, false)
    );
}

#[test]
fn the_preview_names_the_new_folder_and_changes_nothing() {
    let lab = Lab::new();
    let before = exact_contents(&lab.root);
    let preview = lab
        .places
        .preview_move(Some(&lab.drive("one")), &lab.rules())
        .unwrap();
    assert_eq!(exact_contents(&lab.root), before);
    assert_eq!(preview.folder, lab.request(Some(&lab.drive("one"))));
    assert!(preview.size > 0 && preview.free > preview.size && preview.is_private);
    let (lab, folder) = moved_lab();
    let back = lab.places.preview_move(None, &lab.rules()).unwrap();
    assert_eq!(back.folder, lab.places.standard);
    let state = lab.state();
    assert!(lab
        .places
        .preview_move(Some(&folder), &lab.rules())
        .is_err());
    assert_eq!(lab.state(), state);
}

#[test]
fn a_kept_copy_is_deleted_only_on_request_and_only_from_the_list() {
    let (lab, folder) = lab_with_kept_copy();
    assert!(kept_copy_can_go(&lab));
    let stranger = lab.root.join("data.partial-0123456789abcdef");
    make_database(&stranger.join(DB_FILE_NAME), 3);
    assert!(lab.places.delete_copy(&stranger).is_err());
    assert!(lab.places.delete_copy(&lab.places.standard).is_err());
    assert!(has_library(&stranger) && has_library(&lab.places.standard));
    lab.places.delete_copy(&folder).unwrap();
    assert!(path_is_free(&folder));
    assert!(lab.state().kept_copies.is_empty());
    assert_eq!(count_tasks(&lab.places.standard, "1"), 3);
}

#[test]
fn another_folder_at_the_path_of_a_kept_copy_is_not_deleted() {
    let (lab, folder) = lab_with_kept_copy();
    fs::remove_file(folder.join(MARKER_FILE_NAME)).unwrap();
    assert!(!kept_copy_can_go(&lab));
    assert!(lab.places.delete_copy(&folder).is_err());
    assert!(has_library(&folder));
}

#[test]
fn a_kept_copy_stays_while_the_library_in_use_is_damaged_or_contains_it() {
    let (lab, folder) = lab_with_kept_copy();
    let database = lab.places.standard.join(DB_FILE_NAME);
    let good = fs::read(&database).unwrap();
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(lab.places.standard.join(format!("{DB_FILE_NAME}{suffix}")));
    }
    fs::write(&database, b"broken").unwrap();
    assert!(lab.places.delete_copy(&folder).is_err());
    fs::write(&database, good).unwrap();
    let mut state = lab.state();
    let above = lab.places.standard.parent().unwrap().to_path_buf();
    write_marker(&above, "0123456789abcdef", MarkerRole::Library).unwrap();
    state.kept_copies.push(above.clone());
    lab.places.write_state(&state).unwrap();
    assert!(lab.places.delete_copy(&above).is_err());
    assert!(has_library(&folder) && above.is_dir());
}

#[test]
fn only_a_copy_that_cannot_be_found_leaves_the_list_without_a_delete() {
    let (lab, folder) = lab_with_kept_copy();
    assert!(lab.places.forget_missing_copy(&folder).is_err());
    assert_eq!(lab.state().kept_copies, [folder.clone()]);
    fs::remove_dir_all(&folder).unwrap();
    assert!(lab.places.delete_copy(&folder).is_err());
    assert_eq!(lab.state().kept_copies, [folder.clone()]);
    lab.places.forget_missing_copy(&folder).unwrap();
    assert!(lab.state().kept_copies.is_empty());
}

#[test]
fn the_old_copy_is_deleted_by_its_folder() {
    let (lab, folder) = moved_lab();
    let old = lab.state().old_copies[0].folder.clone();
    lab.places.delete_copy(&old).unwrap();
    assert!(path_is_free(&old) && has_library(&folder));
    assert!(lab.state().old_copies.is_empty());
}

#[test]
fn only_names_that_mindwtr_gives_mark_a_folder_as_a_copy() {
    let id = "0123456789abcdef";
    for name in [
        format!("data.partial-{id}"),
        format!("data.before-move-{id}"),
        format!("data.found-{id}-2"),
    ] {
        assert!(has_name_of_a_copy(Path::new(&name)), "{name}");
    }
    for name in [
        "data",
        "data.partial-1",
        "data.found-0123456789abcdef",
        "photos",
    ] {
        assert!(!has_name_of_a_copy(Path::new(name)), "{name}");
    }
}

#[test]
fn a_copy_stays_in_the_list_while_a_move_is_open() {
    let (lab, folder) = lab_with_kept_copy();
    fs::rename(&folder, lab.root.join("away")).unwrap();
    lab.request(Some(&lab.drive("two")));
    assert_eq!(
        lab.places.forget_missing_copy(&folder),
        Err(MoveError::AlreadyPending)
    );
    assert_eq!(lab.state().kept_copies, [folder]);
}

#[cfg(unix)]
#[test]
fn the_preview_refuses_a_drive_that_is_too_small_and_a_link_made_by_hand() {
    let lab = Lab::new();
    let large = File::create(lab.places.standard.join("large.bin")).unwrap();
    let free = fs2::available_space(lab.drive("one")).unwrap();
    large.set_len(free).unwrap();
    assert_eq!(
        lab.places
            .preview_move(Some(&lab.drive("one")), &lab.rules()),
        Err(Refusal::NotEnoughSpace.into())
    );
    drop(large);
    fs::remove_file(lab.places.standard.join("large.bin")).unwrap();
    let elsewhere = lab.root.join("elsewhere");
    fs::rename(&lab.places.standard, &elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &lab.places.standard).unwrap();
    assert_eq!(
        lab.places
            .preview_move(Some(&lab.drive("one")), &lab.rules()),
        Err(MoveError::LinkMadeByHand)
    );
}
