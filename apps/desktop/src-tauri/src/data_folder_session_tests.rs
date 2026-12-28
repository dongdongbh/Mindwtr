use super::super::tests::*;
use super::*;

fn session(lab: &Lab) -> Session {
    Session::new(lab.places.clone(), lab.rules(), SyncKind::On)
}

fn choose(session: &Session, choice: Choice) -> Result<Next, MoveError> {
    session.choose(&choice, &AtomicBool::new(false), &mut |_| {})
}

fn unplug(lab: &Lab, name: &str) {
    fs::rename(lab.drive(name), lab.root.join(format!("away-{name}"))).unwrap();
}

fn plug_in(lab: &Lab, name: &str) {
    fs::rename(lab.root.join(format!("away-{name}")), lab.drive(name)).unwrap();
}

#[test]
fn a_requested_move_runs_and_shows_its_steps() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let session = session(&lab);
    assert_eq!(session.next(), Next::Move);
    let mut seen = Vec::new();
    let next = session.run_move(&AtomicBool::new(false), &mut |view| {
        let name = serde_json::to_value(&view).unwrap()["state"]
            .as_str()
            .unwrap()
            .to_string();
        if seen.last() != Some(&name) {
            seen.push(name);
        }
    });
    assert_eq!(next, Next::Open);
    assert_eq!(seen, ["copying", "checking", "switching"]);
    assert_eq!(lab.places.take_report().as_deref(), Some("moved"));
    assert_eq!(lab.places.take_report(), None);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
}

#[test]
fn cancel_opens_the_old_library() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let next = session(&lab).run_move(&AtomicBool::new(true), &mut |_| {});
    assert_eq!(next, Next::Open);
    assert!(is_real_dir(&lab.places.standard));
    assert_eq!(lab.state().pending, None);
}

#[test]
fn a_program_that_is_still_closing_does_not_stop_the_move() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let open = Connection::open(lab.places.standard.join(DB_FILE_NAME)).unwrap();
    open.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE")
        .unwrap();
    let closing = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        drop(open);
    });
    let next = session(&lab).run_move(&AtomicBool::new(false), &mut |_| {});
    closing.join().unwrap();
    assert_eq!(next, Next::Open);
    assert!(is_link(&lab.places.standard));
}

#[test]
fn a_busy_library_stops_the_move_and_try_again_uses_the_same_folder() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let wanted = lab.state().pending;
    let open = Connection::open(lab.places.standard.join(DB_FILE_NAME)).unwrap();
    open.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE")
        .unwrap();
    let session = session(&lab);
    let next = session.run_move(&AtomicBool::new(false), &mut |_| {});
    let Next::Show(View::NotMoved { path, problem }) = next else {
        panic!("{next:?}");
    };
    assert_eq!(
        (path, problem.reason),
        (lab.places.standard.clone(), "inUse")
    );
    assert_eq!(lab.state().pending, None);
    assert_eq!(session.next(), Next::Open);
    drop(open);
    assert!(wanted.is_some());
    assert_eq!(choose(&session, Choice::FinishMove), Ok(Next::Open));
    assert!(is_link(&lab.places.standard));
}

#[test]
fn a_crash_offers_only_the_choices_that_work() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "SwitchRecorded", cfg!(windows));
    let session = session(&lab);
    assert!(matches!(
        session.next(),
        Next::Show(View::FinishOrGoBack { .. })
    ));
    assert_eq!(choose(&session, Choice::KeepOldFolder), Ok(Next::Open));
    assert!(is_real_dir(&lab.places.standard));
}

#[test]
fn a_missing_folder_offers_the_old_copy_except_with_icloud() {
    for sync in [SyncKind::Off, SyncKind::On, SyncKind::Icloud] {
        let (lab, folder) = moved_lab();
        unplug(&lab, "one");
        let session = Session::new(lab.places.clone(), lab.rules(), sync);
        let Next::Show(view) = session.next() else {
            panic!("the library opened without its folder");
        };
        assert_eq!(view, View::FolderMissing { path: folder });
        let screen = session.screen(view, None);
        assert_eq!(screen.old_library.is_some(), sync != SyncKind::Icloud);
        let id = lab.state().old_copies[0].id.clone();
        let result = choose(&session, Choice::StartWithOldCopy { id });
        assert_eq!(result.is_ok(), sync != SyncKind::Icloud);
    }
}

#[test]
fn a_folder_that_comes_back_opens_without_a_question() {
    let (lab, _) = moved_lab();
    unplug(&lab, "one");
    let session = session(&lab);
    assert!(matches!(session.next(), Next::Show(_)));
    plug_in(&lab, "one");
    assert_eq!(choose(&session, Choice::LookAgain), Ok(Next::Open));
}

#[test]
fn the_folder_can_be_found_under_another_drive_letter() {
    let (lab, _) = moved_lab();
    unplug(&lab, "one");
    fs::rename(lab.root.join("away-one"), lab.root.join("letter-e")).unwrap();
    let session = session(&lab);
    let wrong = Choice::UseFolder {
        path: lab.drive("two"),
    };
    assert_eq!(choose(&session, wrong), Err(MoveError::NotTheMissingFolder));
    let right = Choice::UseFolder {
        path: lab.root.join("letter-e"),
    };
    assert_eq!(choose(&session, right), Ok(Next::Open));
    assert_eq!(count_tasks(&lab.places.standard, "1"), 40);
}

#[test]
fn a_new_folder_with_another_drive_letter_ends_an_interrupted_move() {
    let lab = Lab::new();
    lab.prepare(Journey::ToSecondFolder);
    crash_at(&lab, "LibraryPlaced", cfg!(windows));
    let old = lab.places.plan(&lab.state()).unwrap().0.source;
    unplug(&lab, "one");
    unplug(&lab, "two");
    let session = session(&lab);
    assert!(matches!(
        session.next(),
        Next::Show(View::ConnectForMove { .. })
    ));
    let found = Choice::UseFolder {
        path: lab.root.join("away-two"),
    };
    assert_eq!(choose(&session, found), Ok(Next::Open));
    assert_eq!(count_tasks(&lab.places.standard, "1"), 40);
    assert_eq!(lab.state().pending, None);
    assert!(lab.state().kept_copies.contains(&old));
}

#[test]
fn an_unreadable_record_accepts_only_a_folder_with_a_marker() {
    let (lab, folder) = moved_lab();
    let moved = lab.root.join("elsewhere");
    fs::rename(&folder, &moved).unwrap();
    fs::write(lab.places.config_dir.join(STATE_FILE_NAME), b"{broken").unwrap();
    let session = session(&lab);
    assert_eq!(session.next(), Next::Show(View::RecordUnreadable));
    let plain = lab.root.join("plain");
    make_database(&plain.join(DB_FILE_NAME), 3);
    assert_eq!(
        choose(&session, Choice::UseFolder { path: plain }),
        Err(MoveError::NotTheMissingFolder)
    );
    assert_eq!(
        choose(
            &session,
            Choice::UseFolder {
                path: moved.clone()
            }
        ),
        Ok(Next::Open)
    );
    assert_eq!(lab.library(), moved);
}

#[test]
fn a_link_made_by_hand_shows_its_target() {
    let lab = Lab::new();
    let away = lab.root.join("by-hand");
    fs::rename(&lab.places.standard, &away).unwrap();
    create_folder_link(&away, &lab.places.standard).unwrap();
    let session = session(&lab);
    assert_eq!(session.next(), Next::Open);
    fs::rename(&away, lab.root.join("gone")).unwrap();
    assert_eq!(
        session.next(),
        Next::Show(View::LinkTargetMissing {
            link: lab.places.standard.clone(),
            target: away.clone()
        })
    );
    fs::rename(lab.root.join("gone"), &away).unwrap();
    assert_eq!(choose(&session, Choice::LookAgain), Ok(Next::Open));
    assert!(!lab.places.config_dir.join(STATE_FILE_NAME).exists());
}

#[test]
fn a_missing_database_offers_the_saved_copy() {
    let (lab, folder) = moved_lab();
    fs::remove_file(folder.join(DB_FILE_NAME)).unwrap();
    write(
        &folder.join("data.json"),
        br#"{"tasks":[{"id":"a","updatedAt":"2026-12-21T08:00:00.000Z"}],"projects":[]}"#,
    );
    let session = session(&lab);
    let Next::Show(View::DatabaseMissing { saved, .. }) = session.next() else {
        panic!("the empty library opened");
    };
    assert_eq!(saved.unwrap().tasks, 1);
    assert_eq!(choose(&session, Choice::RestoreSavedCopy), Ok(Next::Open));
}

#[test]
fn only_one_program_at_a_time_may_change_the_folder() {
    let lab = Lab::new();
    let first = lock_session(&lab.places.config_dir).unwrap();
    assert!(first.is_some());
    assert!(lock_session(&lab.places.config_dir).unwrap().is_none());
    drop(first);
    assert!(lock_session(&lab.places.config_dir).unwrap().is_some());
}

#[test]
fn a_choice_from_the_window_cannot_name_a_found_folder() {
    let parse = |raw: &str| serde_json::from_str::<Choice>(raw);
    assert_eq!(
        parse(r#"{"action":"startEmpty"}"#).unwrap(),
        Choice::StartEmpty
    );
    assert!(parse(r#"{"action":"useFolder","path":"/tmp"}"#).is_err());
}

#[test]
fn a_damaged_library_never_leaves_the_window_without_a_way_on() {
    for other_library in [false, true] {
        let (lab, folder) = moved_lab();
        for suffix in ["", "-wal", "-shm"] {
            let _ = fs::remove_file(folder.join(format!("{DB_FILE_NAME}{suffix}")));
        }
        write(&folder.join(DB_FILE_NAME), b"broken");
        remove_folder_link(&lab.places.standard).unwrap();
        let session = session(&lab);
        if !other_library {
            assert_eq!(session.next(), Next::Open);
            continue;
        }
        make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
        assert!(matches!(
            session.next(),
            Next::Show(View::TwoLibraries { moved: None, .. })
        ));
        assert_eq!(choose(&session, Choice::UseStandardLibrary), Ok(Next::Open));
        assert_eq!(count_tasks(&lab.places.standard, "1"), 3);
        assert_eq!(lab.state().kept_copies, [folder]);
    }
}

#[test]
fn a_cancel_after_the_check_does_not_stop_the_switch() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let cancelled = AtomicBool::new(false);
    let next = session(&lab).run_move(&cancelled, &mut |view| {
        if matches!(view, View::Switching { .. }) {
            cancelled.store(true, Ordering::SeqCst);
        }
    });
    assert_eq!(next, Next::Open);
    assert!(is_link(&lab.places.standard));
    assert_eq!(lab.places.take_report().as_deref(), Some("moved"));
}

#[test]
fn an_unfinished_copy_cannot_be_chosen_while_the_old_library_is_there() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "SwitchRecorded", cfg!(windows));
    let copy = lab.places.plan(&lab.state()).unwrap().0.partial();
    assert!(has_library(&copy));
    let state = lab.state();
    assert_eq!(
        choose(&session(&lab), Choice::UseFolder { path: copy }),
        Err(MoveError::AlreadyPending)
    );
    assert_eq!(lab.state(), state);
}

fn comes_back(lab: &Lab, change_library: impl FnOnce(&Lab)) {
    unplug(lab, "one");
    change_library(lab);
    assert_eq!(session(lab).next(), Next::Open);
    plug_in(lab, "one");
}

fn start_empty_with_new_tasks(lab: &Lab) {
    lab.places.start_empty().unwrap();
    make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
}

#[test]
fn a_folder_that_comes_back_after_a_start_without_it_is_asked_about_once() {
    for (choice, tasks) in [
        (Choice::UseStandardLibrary, 3),
        (Choice::UseMovedLibrary, 40),
    ] {
        let (lab, folder) = moved_lab();
        comes_back(&lab, start_empty_with_new_tasks);
        let change = lab.places.library_change();
        let session = session(&lab);
        let Next::Show(View::TwoLibraries {
            standard,
            moved_path,
            moved,
        }) = session.next()
        else {
            panic!("the returned folder was not shown");
        };
        assert_eq!((standard.folder, standard.tasks), (lab.library(), 3));
        assert_eq!(moved_path, folder);
        assert!(moved.is_some());
        assert_eq!(choose(&session, choice.clone()), Ok(Next::Open));
        assert_eq!(count_tasks(&lab.places.standard, "1"), tasks);
        assert_eq!(lab.state().kept_copies.len(), 1);
        assert!(has_library(&lab.state().kept_copies[0]));
        assert_eq!(
            lab.places.library_change() == change,
            choice == Choice::UseStandardLibrary
        );
        unplug(&lab, "one");
        plug_in(&lab, "one");
        assert_eq!(session.next(), Next::Open);
    }
}

#[test]
fn a_moved_folder_whose_database_comes_back_is_unchanged_and_can_be_used_again() {
    for with_old_copy in [true, false] {
        let (lab, folder) = moved_lab();
        let before = library_contents(&folder);
        let files = [DB_FILE_NAME, "data.json"];
        for file in files {
            fs::rename(folder.join(file), lab.root.join(file)).unwrap();
        }
        let session = session(&lab);
        assert_eq!(
            session.next(),
            Next::Show(View::DatabaseMissing {
                path: folder.clone(),
                saved: None
            })
        );
        let choice = if with_old_copy {
            let (id, _) = lab.places.newest_old_copy().unwrap().unwrap();
            Choice::StartWithOldCopy { id }
        } else {
            Choice::StartEmpty
        };
        assert_eq!(choose(&session, choice), Ok(Next::Open));
        assert!(is_real_dir(&lab.places.standard));
        assert_eq!(has_library(&lab.places.standard), with_old_copy);
        if !with_old_copy {
            make_database(&lab.places.standard.join(DB_FILE_NAME), 0);
        }
        for file in files {
            fs::rename(lab.root.join(file), folder.join(file)).unwrap();
        }
        assert_eq!(library_contents(&folder), before);
        let Next::Show(View::TwoLibraries { moved_path, .. }) = session.next() else {
            panic!("the returned database was not shown");
        };
        assert_eq!(moved_path, folder);
        assert_eq!(library_contents(&folder), before);
        assert_eq!(choose(&session, Choice::UseMovedLibrary), Ok(Next::Open));
        assert_eq!(library_contents(&lab.places.standard), before);
    }
}

#[test]
fn a_folder_that_comes_back_can_replace_a_library_on_another_drive() {
    for choice in [Choice::UseStandardLibrary, Choice::UseMovedLibrary] {
        let lab = Lab::new();
        lab.prepare(Journey::ToSecondFolder);
        lab.run().unwrap();
        let newest = lab.library();
        let copy = lab.state().old_copies[1].clone();
        unplug(&lab, "two");
        lab.places.start_with_old_copy(&copy.id).unwrap();
        let in_use = lab.library();
        assert_ne!(in_use, lab.places.standard);
        plug_in(&lab, "two");
        let session = session(&lab);
        assert!(matches!(
            session.next(),
            Next::Show(View::TwoLibraries { .. })
        ));
        assert_eq!(choose(&session, choice.clone()), Ok(Next::Open));
        let (used, kept) = if choice == Choice::UseMovedLibrary {
            (newest, in_use)
        } else {
            (in_use, newest)
        };
        assert_eq!(lab.library(), used);
        assert!(same_folder(&lab.places.standard, &used));
        assert_eq!(lab.state().kept_copies, [kept.clone()]);
        assert!(has_library(&kept));
    }
}

#[test]
fn a_damaged_folder_that_comes_back_does_not_ask_and_stays_listed() {
    let (lab, folder) = moved_lab();
    comes_back(&lab, start_empty_with_new_tasks);
    for suffix in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(folder.join(format!("{DB_FILE_NAME}{suffix}")));
    }
    write(&folder.join(DB_FILE_NAME), b"broken");
    assert_eq!(session(&lab).next(), Next::Open);
    assert_eq!(lab.state().left_folder, None);
    assert_eq!(lab.state().kept_copies, [folder]);
}

#[test]
fn with_icloud_only_the_folder_in_use_can_open() {
    let icloud = |lab: &Lab| Session::new(lab.places.clone(), lab.rules(), SyncKind::Icloud);
    let (lab, _) = moved_lab();
    comes_back(&lab, start_empty_with_new_tasks);
    assert_eq!(icloud(&lab).next(), Next::Open);
    let (lab, _) = moved_lab();
    unplug(&lab, "one");
    let session = icloud(&lab);
    let Next::Show(view) = session.next() else {
        panic!("the library opened without its folder");
    };
    assert!(!session.screen(view, None).can_change_library);
    let state = lab.state();
    let id = state.old_copies[0].id.clone();
    for choice in [
        Choice::StartEmpty,
        Choice::StartWithOldCopy { id },
        Choice::UseStandardLibrary,
        Choice::UseMovedLibrary,
        Choice::OpenKeptCopy {
            path: lab.root.join("any"),
        },
    ] {
        assert_eq!(
            choose(&session, choice),
            Err(MoveError::AnotherLibraryInPlace)
        );
    }
    assert_eq!(lab.state(), state);
}

#[test]
fn a_folder_that_comes_back_never_blocks_a_start_without_a_database() {
    let (lab, _) = moved_lab();
    comes_back(&lab, |lab| lab.places.start_empty().unwrap());
    assert_eq!(session(&lab).next(), Next::Open);
    assert!(lab.state().left_folder.is_some());
}

#[test]
fn another_folder_at_the_same_path_is_not_the_returned_one() {
    for lost in [MARKER_FILE_NAME, DB_FILE_NAME] {
        let (lab, folder) = moved_lab();
        comes_back(&lab, start_empty_with_new_tasks);
        fs::remove_file(folder.join(lost)).unwrap();
        assert_eq!(session(&lab).next(), Next::Open, "{lost}");
        assert!(lab.state().left_folder.is_some(), "{lost}");
    }
}

#[test]
fn with_icloud_moving_the_folder_at_the_standard_place_ends_the_two_library_question() {
    let two_libraries = || {
        let (lab, folder) = moved_lab();
        remove_folder_link(&lab.places.standard).unwrap();
        make_database(&lab.places.standard.join(DB_FILE_NAME), 3);
        let session = Session::new(lab.places.clone(), lab.rules(), SyncKind::Icloud);
        assert!(matches!(
            session.next(),
            Next::Show(View::TwoLibraries { .. })
        ));
        (lab, folder, session)
    };
    let (lab, folder, session) = two_libraries();
    fs::rename(&lab.places.standard, lab.root.join("elsewhere")).unwrap();
    assert_eq!(choose(&session, Choice::LookAgain), Ok(Next::Open));
    assert!(same_folder(&lab.places.standard, &folder));

    let (lab, folder, session) = two_libraries();
    let elsewhere = lab.root.join("elsewhere");
    fs::rename(&folder, &elsewhere).unwrap();
    assert!(matches!(
        choose(&session, Choice::LookAgain),
        Ok(Next::Show(View::FolderMissing { .. }))
    ));
    assert_eq!(
        choose(
            &session,
            Choice::UseFolder {
                path: elsewhere.clone()
            }
        ),
        Err(MoveError::StandardFolderHasLibrary(
            lab.places.standard.clone()
        ))
    );
    fs::rename(&lab.places.standard, lab.root.join("other-library")).unwrap();
    assert_eq!(
        choose(
            &session,
            Choice::UseFolder {
                path: elsewhere.clone()
            }
        ),
        Ok(Next::Open)
    );
    assert!(same_folder(&lab.places.standard, &elsewhere));
}
