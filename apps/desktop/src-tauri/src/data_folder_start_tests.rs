use super::super::tests::*;
use super::*;

fn moved_and_unplugged() -> (Lab, PathBuf, Contents) {
    let (lab, folder) = moved_lab();
    let before = library_contents(&folder);
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    (lab, folder, before)
}

fn reconnect(lab: &Lab) {
    fs::rename(lab.root.join("unplugged"), lab.drive("one")).unwrap();
}

fn full_libraries(lab: &Lab, before: &Contents) -> usize {
    real_folders(lab)
        .iter()
        .filter(|folder| has_library(folder) && library_contents(folder) == *before)
        .count()
}

#[test]
fn a_missing_link_or_an_empty_folder_in_its_place_is_repaired() {
    for with_folder in [false, true] {
        let (lab, folder) = moved_lab();
        remove_folder_link(&lab.places.standard).unwrap();
        if with_folder {
            fs::create_dir(&lab.places.standard).unwrap();
        }
        assert_eq!(lab.places.repair_link(), Ok(LinkRepair::Repaired));
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_eq!(lab.library(), folder);
        assert!(lab.state().kept_copies.is_empty());
    }
}

#[test]
fn a_power_loss_while_the_link_was_made_does_not_block_the_repair() {
    let (lab, folder) = moved_lab();
    remove_folder_link(&lab.places.standard).unwrap();
    let staging = lab.places.link_staging(&lab.state().current.unwrap().id);
    fs::create_dir(&staging).unwrap();
    assert_eq!(lab.places.repair_link(), Ok(LinkRepair::Repaired));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), folder);
    assert!(path_is_free(&staging));
}

#[test]
fn a_folder_without_a_library_in_place_of_the_link_is_kept_and_listed() {
    for name in ["notes.txt", "data.json", "mindwtr.db-wal", "snapshots/a"] {
        let (lab, _) = moved_lab();
        remove_folder_link(&lab.places.standard).unwrap();
        write(&lab.places.standard.join(name), b"mine");
        assert_eq!(lab.places.repair_link(), Ok(LinkRepair::Repaired), "{name}");
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        let kept = lab.state().kept_copies;
        assert_eq!(kept.len(), 1, "{name}");
        assert_eq!(fs::read(kept[0].join(name)).unwrap(), b"mine");
    }
}

#[test]
fn a_real_library_in_place_of_the_link_needs_a_choice_and_the_other_one_is_kept() {
    for use_standard in [false, true] {
        let (lab, folder) = moved_lab();
        remove_folder_link(&lab.places.standard).unwrap();
        make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
        assert_eq!(
            lab.places.repair_link(),
            Ok(LinkRepair::TwoLibraries {
                standard: lab.places.standard.clone(),
                moved: folder.clone()
            })
        );
        assert_eq!(count_tasks(&lab.places.standard, "1"), 3);
        if use_standard {
            lab.places.choose_standard_library().unwrap();
        } else {
            lab.places.choose_moved_library().unwrap();
        }
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        let (used, kept) = if use_standard { (3, 40) } else { (40, 3) };
        assert_eq!(count_tasks(&lab.places.standard, "1"), used);
        assert_eq!(count_tasks(&lab.state().kept_copies[0], "1"), kept);
        assert!(lab.places.library_change().is_some());
    }
}

#[test]
fn starting_empty_leaves_the_missing_folder_and_the_old_copy_alone() {
    let (lab, folder, before) = moved_and_unplugged();
    lab.places.start_empty().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert!(is_real_dir(&lab.places.standard));
    assert_eq!(fs::read_dir(&lab.places.standard).unwrap().count(), 0);
    let state = lab.state();
    assert_eq!(state.kept_copies, [folder.clone()]);
    assert_eq!(state.left_folder.unwrap().folder, folder);
    reconnect(&lab);
    assert_eq!(library_contents(&folder), before);
    assert_eq!(library_contents(&state.old_copies[0].folder), before);
}

#[test]
fn starting_with_the_old_copy_uses_it_and_keeps_the_missing_folder() {
    let (lab, folder, before) = moved_and_unplugged();
    let (id, summary) = lab.places.newest_old_copy().unwrap().unwrap();
    assert_eq!(summary.tasks, 47);
    lab.places.start_with_old_copy(&id).unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert!(is_real_dir(&lab.places.standard));
    assert_eq!(library_contents(&lab.places.standard), before);
    assert!(lab.state().old_copies.is_empty());
    assert_eq!(lab.state().kept_copies, [folder.clone()]);
    reconnect(&lab);
    assert_eq!(library_contents(&folder), before);
    lab.request(Some(&lab.drive("two")));
    lab.run().unwrap();
    assert_eq!(library_contents(&lab.places.standard), before);
}

#[test]
fn an_old_copy_on_another_drive_is_used_there() {
    let lab = Lab::new();
    let before = library_contents(&lab.places.standard);
    lab.prepare(Journey::ToSecondFolder);
    lab.run().unwrap();
    let copy = lab.state().old_copies[1].clone();
    fs::rename(lab.drive("two"), lab.root.join("unplugged")).unwrap();
    lab.places.start_with_old_copy(&copy.id).unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), lab.drive("one").join("Mindwtr"));
    assert_eq!(library_contents(&lab.places.standard), before);
}

#[test]
fn starting_without_the_folder_is_refused_when_it_is_there() {
    let (lab, _) = moved_lab();
    let id = lab.state().old_copies[0].id.clone();
    let state = lab.state();
    assert_eq!(
        lab.places.start_empty(),
        Err(MoveError::AnotherLibraryInPlace)
    );
    assert_eq!(
        lab.places.start_with_old_copy(&id),
        Err(MoveError::AnotherLibraryInPlace)
    );
    assert_eq!(lab.state(), state);
}

#[test]
fn an_error_at_every_step_of_a_placement_is_finished_at_the_next_start() {
    for old_copy in [false, true] {
        for step in [
            Step::PlacementRecorded,
            Step::StandardSetAside,
            Step::LibraryPlaced,
        ] {
            let (lab, folder, before) = moved_and_unplugged();
            let mut state = lab.places.leave_current_folder().unwrap();
            let copy = state.old_copies[0].clone();
            state.placement = Some(if old_copy {
                lab.places
                    .placement_of(&copy.folder, &old_copy_suffix(&copy.id), &copy.id)
            } else {
                Placement {
                    id: new_id(),
                    from: None,
                    to: lab.places.standard.clone(),
                    record: None,
                    before: Box::default(),
                }
            });
            lab.places.write_state(&state).unwrap();
            let _ = lab.places.finish_placement(&mut stop_at(step));
            assert_eq!(full_libraries(&lab, &before), 2, "{old_copy} {step:?}");
            if lab.places.check_at_startup() != StartupCheck::Ready {
                assert_eq!(
                    lab.places.check_at_startup(),
                    StartupCheck::PlacementInterrupted
                );
                lab.places.finish_placement(&mut ignore).unwrap();
            }
            assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
            assert_eq!(full_libraries(&lab, &before), 2, "{old_copy} {step:?}");
            assert_eq!(has_library(&lab.places.standard), old_copy);
            assert_eq!(lab.state().kept_copies, [folder]);
        }
    }
}

#[test]
fn a_dead_drive_during_a_move_leaves_a_way_to_start_empty() {
    let lab = Lab::new();
    lab.prepare(Journey::ToSecondFolder);
    crash_at(&lab, "LibraryPlaced", cfg!(windows));
    let (plan, _) = lab.places.plan(&lab.state()).unwrap();
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    fs::rename(lab.drive("two"), lab.root.join("unplugged-two")).unwrap();
    assert_eq!(
        lab.places.choice_after_crash(),
        Ok(ChoiceAfterCrash::ConnectDrive)
    );
    lab.places.start_empty().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    for folder in [plan.source.clone(), plan.aside(), plan.destination.clone()] {
        assert!(lab.state().kept_copies.contains(&folder), "{folder:?}");
    }
    reconnect(&lab);
    assert!(has_library(&plan.aside()));
}

#[test]
fn starting_empty_is_refused_while_the_old_folder_can_be_used() {
    for step in ["Copying", "SourceSetAside", "LibraryPlaced"] {
        let lab = Lab::new();
        let before = library_contents(&lab.places.standard);
        lab.prepare(Journey::ToFolder);
        crash_at(&lab, step, cfg!(windows));
        assert_eq!(
            lab.places.start_empty(),
            Err(MoveError::AlreadyPending),
            "{step}"
        );
        assert!(full_libraries(&lab, &before) >= 1);
    }
}

#[test]
fn a_kept_copy_opens_only_when_the_library_in_use_is_empty() {
    let (lab, folder, before) = moved_and_unplugged();
    lab.places.start_empty().unwrap();
    make_database(&lab.places.standard.join(DB_FILE_NAME), 1);
    reconnect(&lab);
    assert_eq!(
        lab.places.open_kept_copy(&folder),
        Err(MoveError::AnotherLibraryInPlace)
    );
    Connection::open(lab.places.standard.join(DB_FILE_NAME))
        .unwrap()
        .execute("DELETE FROM tasks", [])
        .unwrap();
    assert_eq!(
        lab.places.open_kept_copy(&lab.drive("two")),
        Err(MoveError::NothingRequested)
    );
    lab.places.open_kept_copy(&folder).unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), folder);
    assert_eq!(library_contents(&lab.places.standard), before);
    let kept = lab.state().kept_copies;
    assert_eq!(kept.len(), 1);
    assert!(has_library(&kept[0]));
}

#[test]
fn a_link_that_the_person_moved_with_its_library_is_accepted() {
    let (lab, folder) = moved_lab();
    let moved = lab.drive("two").join("by-hand");
    fs::rename(&folder, &moved).unwrap();
    assert_eq!(lab.places.adopt_link_with_same_id(), Ok(false));
    remove_folder_link(&lab.places.standard).unwrap();
    create_folder_link(&moved, &lab.places.standard).unwrap();
    assert_eq!(lab.places.adopt_link_with_same_id(), Ok(true));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), moved);
}

#[test]
fn an_unreadable_record_is_written_again_only_when_the_place_is_sure() {
    let (lab, folder) = moved_lab();
    let record = lab.places.config_dir.join(STATE_FILE_NAME);
    fs::write(&record, b"{broken").unwrap();
    assert_eq!(lab.places.rebuild_state(), Ok(true));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), folder);
    let kept_record = fs::read_dir(&lab.places.config_dir)
        .unwrap()
        .flatten()
        .any(|entry| fs::read(entry.path()).unwrap() == b"{broken");
    assert!(kept_record);

    fs::write(&record, b"{broken").unwrap();
    fs::remove_file(folder.join(MARKER_FILE_NAME)).unwrap();
    assert_eq!(lab.places.rebuild_state(), Ok(false));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::StateUnreadable);
}

fn saved(tasks: usize, day: u8) -> String {
    let rows: Vec<_> = (0..tasks)
        .map(|number| {
            serde_json::json!({"id": format!("t{number}"), "updatedAt": format!("2026-12-{day:02}T08:00:00.000Z")})
        })
        .collect();
    serde_json::json!({"tasks": rows, "projects": []}).to_string()
}

#[test]
fn the_last_saved_copy_is_used_when_only_the_database_is_missing() {
    let (lab, folder) = moved_lab();
    fs::remove_file(folder.join(DB_FILE_NAME)).unwrap();
    write(&folder.join("mindwtr.db-wal"), b"left over");
    write(&folder.join("data.json"), b"{broken");
    assert_eq!(find_saved_copy(&folder), None);
    assert_eq!(
        lab.places.restore_saved_copy(),
        Err(MoveError::NoCompleteLibrary)
    );
    write(&folder.join("data.json"), saved(0, 21).as_bytes());
    assert_eq!(find_saved_copy(&folder), None);

    write(&folder.join("data.json"), saved(5, 21).as_bytes());
    let copy = find_saved_copy(&folder).unwrap();
    assert_eq!(copy.tasks, 5);
    assert_eq!(
        copy.last_change.as_deref(),
        Some("2026-12-21T08:00:00.000Z")
    );
    lab.places.restore_saved_copy().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(
        fs::read_to_string(folder.join("data.json")).unwrap(),
        saved(5, 21)
    );
    assert_eq!(fs::metadata(folder.join(DB_FILE_NAME)).unwrap().len(), 0);
    assert!(!folder.join("mindwtr.db-wal").exists());
    let left_over_is_kept = fs::read_dir(&folder)
        .unwrap()
        .flatten()
        .any(|entry| fs::read(entry.path()).is_ok_and(|bytes| bytes == b"left over"));
    assert!(left_over_is_kept);
    assert!(lab.places.library_change().is_some());
    assert_eq!(
        lab.places.restore_saved_copy(),
        Err(MoveError::AnotherLibraryInPlace)
    );
}

#[test]
fn the_look_is_remembered_only_while_the_window_may_need_it() {
    let lab = Lab::new();
    let look = |language: &str| Look {
        language: language.into(),
        theme: "dark".into(),
        text_size: "large".into(),
    };
    lab.places.remember_look(look("de")).unwrap();
    assert!(path_is_free(&lab.places.config_dir.join(STATE_FILE_NAME)));
    lab.prepare(Journey::ToFolder);
    lab.places.remember_look(look("de")).unwrap();
    lab.run().unwrap();
    assert_eq!(lab.places.look(), Some(look("de")));
    lab.places.remember_look(look("fr")).unwrap();
    assert_eq!(lab.places.look(), Some(look("fr")));
}

#[test]
fn a_placement_that_cannot_finish_gives_the_choice_back() {
    for damage in ["removed", "damaged"] {
        let (lab, folder, _) = moved_and_unplugged();
        let mut state = lab.places.leave_current_folder().unwrap();
        let copy = state.old_copies.remove(0);
        let placement = lab
            .places
            .placement_of(&copy.folder, &old_copy_suffix(&copy.id), &copy.id);
        lab.places.record_placement(state, placement).unwrap();
        if damage == "removed" {
            fs::remove_dir_all(&copy.folder).unwrap();
        } else {
            for suffix in ["-wal", "-shm"] {
                let _ = fs::remove_file(copy.folder.join(format!("{DB_FILE_NAME}{suffix}")));
            }
            fs::write(copy.folder.join(DB_FILE_NAME), b"broken").unwrap();
        }
        assert_eq!(
            lab.places.check_at_startup(),
            StartupCheck::PlacementInterrupted
        );
        lab.places.resume_placement().unwrap();
        assert_eq!(
            lab.places.check_at_startup(),
            StartupCheck::FolderMissing(folder),
            "{damage}"
        );
        assert_eq!(lab.state().old_copies, [copy]);
        assert!(lab.state().kept_copies.is_empty());
        assert!(is_link(&lab.places.standard));
        lab.places.start_empty().unwrap();
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    }
}

#[test]
fn a_refused_old_copy_changes_nothing() {
    let (lab, _, _) = moved_and_unplugged();
    let copy = lab.state().old_copies[0].clone();
    let before = lab.state();
    let open = Connection::open(copy.folder.join(DB_FILE_NAME)).unwrap();
    open.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE")
        .unwrap();
    assert_eq!(
        lab.places.start_with_old_copy(&copy.id),
        Err(MoveError::InUse)
    );
    drop(open);
    assert_eq!(lab.state(), before);
    assert!(is_real_dir(&copy.folder));
    lab.places.start_with_old_copy(&copy.id).unwrap();
}

#[test]
fn starting_empty_sets_a_library_in_the_standard_place_aside() {
    let (lab, folder, _) = moved_and_unplugged();
    remove_folder_link(&lab.places.standard).unwrap();
    make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
    lab.places.start_empty().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(fs::read_dir(&lab.places.standard).unwrap().count(), 0);
    let kept = lab.state().kept_copies;
    assert_eq!(kept.len(), 2);
    assert!(kept.contains(&folder));
    let aside = kept.iter().find(|kept| **kept != folder).unwrap();
    assert_eq!(count_tasks(aside, "1"), 3);
}

#[test]
fn a_choice_between_two_libraries_is_final() {
    for use_standard in [false, true] {
        let (lab, folder, before) = moved_and_unplugged();
        lab.places.start_empty().unwrap();
        make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
        reconnect(&lab);
        assert!(lab.state().left_folder.is_some());
        if use_standard {
            lab.places.choose_standard_library().unwrap();
        } else {
            lab.places.choose_moved_library().unwrap();
        }
        let state = lab.state();
        assert_eq!(state.left_folder, None);
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_eq!(state.kept_copies.len(), 1);
        if use_standard {
            assert_eq!(state.kept_copies, [folder.clone()]);
            assert_eq!(count_tasks(&lab.places.standard, "1"), 3);
        } else {
            assert_eq!(lab.library(), folder);
            assert_eq!(library_contents(&folder), before);
            assert_eq!(count_tasks(&state.kept_copies[0], "1"), 3);
        }
    }
}

#[test]
fn a_placement_whose_library_is_already_in_place_is_not_abandoned() {
    let (lab, _, before) = moved_and_unplugged();
    let mut state = lab.places.leave_current_folder().unwrap();
    let copy = state.old_copies.remove(0);
    let placement = lab
        .places
        .placement_of(&copy.folder, &old_copy_suffix(&copy.id), &copy.id);
    lab.places.record_placement(state, placement).unwrap();
    remove_folder_link(&lab.places.standard).unwrap();
    fs::rename(&copy.folder, &lab.places.standard).unwrap();
    assert_eq!(
        lab.places.abandon_placement(),
        Err(MoveError::AnotherLibraryInPlace)
    );
    lab.places.resume_placement().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(library_contents(&lab.places.standard), before);
}

#[test]
fn a_library_without_the_right_marker_is_never_taken_for_the_moved_one() {
    let (lab, folder) = moved_lab();
    let other = lab.root.join("other");
    make_database(&other.join(DB_FILE_NAME), 3);
    fs::rename(&folder, lab.root.join("gone")).unwrap();
    remove_folder_link(&lab.places.standard).unwrap();
    create_folder_link(&other, &lab.places.standard).unwrap();
    assert_eq!(lab.places.adopt_link_with_same_id(), Ok(false));

    make_database(&folder.join(DB_FILE_NAME), 3);
    assert_eq!(
        lab.places.choose_moved_library(),
        Err(MoveError::NotTheMissingFolder)
    );
}

#[test]
fn every_change_of_the_library_has_its_own_id() {
    let (lab, _, _) = moved_and_unplugged();
    assert_eq!(lab.places.library_change(), None);
    lab.places.start_empty().unwrap();
    let first = lab.places.library_change();
    reconnect(&lab);
    lab.places.choose_moved_library().unwrap();
    let second = lab.places.library_change();
    assert!(first.is_some() && second.is_some());
    assert_ne!(first, second);
}
