use std::collections::BTreeMap;
use std::process::Command;

use super::*;

const WORKSPACE: &str = "0123456789abcdef";
const PICTURE_BYTES: usize = 300_000;
const UNLOCK_MODES: &[bool] = if cfg!(windows) {
    &[true]
} else {
    &[false, true]
};
const CRASH_CHILD: &str = "MINDWTR_DATA_FOLDER_CRASH_CHILD";
const ALL_STEPS: [Step; 11] = [
    Step::Locked,
    Step::CopyStarted,
    Step::FilesCopied,
    Step::CopyChecked,
    Step::SwitchRecorded,
    Step::DestinationNamed,
    Step::LinkPrepared,
    Step::SourceSetAside,
    Step::StandardPathCleared,
    Step::LibraryPlaced,
    Step::OldCopyMarked,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Journey {
    ToFolder,
    ToSecondFolder,
    BackToStandard,
}

const ALL_JOURNEYS: [Journey; 3] = [
    Journey::ToFolder,
    Journey::ToSecondFolder,
    Journey::BackToStandard,
];

impl Journey {
    fn steps(self) -> impl Iterator<Item = Step> {
        ALL_STEPS.into_iter().filter(move |step| {
            self != Self::BackToStandard
                || !matches!(step, Step::DestinationNamed | Step::LinkPrepared)
        })
    }
}

pub(super) struct Lab {
    _temp: Option<tempfile::TempDir>,
    pub(super) root: PathBuf,
    pub(super) places: Places,
}

pub(super) type Contents = BTreeMap<PathBuf, String>;

fn ignore_events(_: Event) -> Result<(), MoveError> {
    Ok(())
}

pub(super) fn stop_at(wanted: Step) -> impl FnMut(Event) -> Result<(), MoveError> {
    move |event| {
        if event == Event::Reached(wanted) {
            Err(MoveError::Io("stopped".into()))
        } else {
            Ok(())
        }
    }
}

pub(super) fn make_database(path: &Path, tasks: usize) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = Connection::open(path).unwrap();
    connection
        .set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
        .unwrap();
    connection
        .execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE tasks(
                 id TEXT PRIMARY KEY, title TEXT, amount REAL, picture BLOB, note TEXT,
                 updatedAt TEXT, deletedAt TEXT, purgedAt TEXT
             );
             CREATE TABLE projects(id TEXT PRIMARY KEY, updatedAt TEXT, deletedAt TEXT, purgedAt TEXT);
             CREATE VIRTUAL TABLE tasks_fts USING fts5(id, title);",
        )
        .unwrap();
    for number in 0..tasks {
        connection
            .execute(
                "INSERT INTO tasks(id, title, amount, picture, updatedAt) VALUES (?1, ?2, ?3, ?4, '2026-12-01T08:00:00.000Z')",
                rusqlite::params![
                    format!("task-{number}"),
                    format!("Title {number} \u{4efb}\u{52a1}"),
                    number as f64 / 3.0,
                    vec![number as u8; 40]
                ],
            )
            .unwrap();
    }
    connection
        .execute_batch("INSERT INTO tasks_fts SELECT id, title FROM tasks;")
        .unwrap();
}

pub(super) fn write(path: &Path, content: &[u8]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn make_library(folder: &Path) {
    make_database(&folder.join(DB_FILE_NAME), 40);
    make_database(
        &folder.join("workspaces").join(WORKSPACE).join(DB_FILE_NAME),
        7,
    );
    write(&folder.join("data.json"), b"{\"tasks\":[]}");
    write(
        &folder.join("attachments").join("a1.png"),
        &[7u8; PICTURE_BYTES],
    );
    write(
        &folder
            .join("attachments")
            .join("r\u{e9}sum\u{e9} \u{6587}.pdf"),
        b"pdf",
    );
    write(
        &folder
            .join("workspaces")
            .join(WORKSPACE)
            .join("attachments")
            .join("b1.txt"),
        b"work",
    );
    write(&folder.join("logs").join("mindwtr.log"), b"line\n");
    write(&folder.join("empty-file"), b"");
    fs::create_dir_all(folder.join("audio-captures")).unwrap();
    let snapshot = folder.join("snapshots").join("data.1.snapshot.json");
    write(&snapshot, b"{}");
    File::options()
        .write(true)
        .open(&snapshot)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        .unwrap();
}

impl Lab {
    fn at(root: &Path) -> Self {
        Self {
            _temp: None,
            root: root.to_path_buf(),
            places: Places {
                config_dir: root.join("profile").join("config"),
                standard: root.join("profile").join("data"),
            },
        }
    }

    pub(super) fn new() -> Self {
        let temp = crate::data_folder_target::tests::temporary_folder_on_a_drive();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let mut lab = Self::at(&root);
        lab._temp = Some(temp);
        fs::create_dir_all(&lab.places.config_dir).unwrap();
        fs::create_dir_all(lab.drive("one")).unwrap();
        fs::create_dir_all(lab.drive("two")).unwrap();
        write(&lab.drive("one").join("photo.jpg"), b"mine");
        write(&lab.drive("two").join("photo.jpg"), b"mine");
        make_library(&lab.places.standard);
        lab
    }

    pub(super) fn drive(&self, name: &str) -> PathBuf {
        self.root.join("drives").join(name)
    }

    pub(super) fn rules(&self) -> TargetRules {
        TargetRules {
            own_folders: vec![self.places.standard.clone(), self.places.config_dir.clone()],
            ..TargetRules::default()
        }
    }

    pub(super) fn request(&self, chosen: Option<&Path>) -> PathBuf {
        self.places.request_move(chosen, &self.rules()).unwrap()
    }

    pub(super) fn run(&self) -> Result<(), MoveError> {
        self.places.run_move(&self.rules(), &mut ignore_events)
    }

    pub(super) fn prepare(&self, journey: Journey) {
        if journey != Journey::ToFolder {
            self.request(Some(&self.drive("one")));
            self.run().unwrap();
        }
        match journey {
            Journey::ToFolder => self.request(Some(&self.drive("one"))),
            Journey::ToSecondFolder => self.request(Some(&self.drive("two"))),
            Journey::BackToStandard => self.request(None),
        };
    }

    pub(super) fn state(&self) -> DataFolderState {
        self.places.read_state().unwrap()
    }

    pub(super) fn library(&self) -> PathBuf {
        self.places.library_folder(&self.state())
    }

    pub(super) fn leftovers(&self) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for folder in [
            self.root.join("profile"),
            self.drive("one"),
            self.drive("two"),
        ] {
            for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.contains(".partial-") || name.contains(".link-") {
                    found.push(entry.path());
                }
            }
        }
        found
    }

    fn assert_works_at_the_standard_path(&self) {
        let connection = Connection::open_with_flags(
            self.places.standard.join(DB_FILE_NAME),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        let tasks: i64 = connection
            .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tasks, 40);
        let found: i64 = connection
            .query_row(
                "SELECT count(*) FROM tasks_fts WHERE tasks_fts MATCH 'title'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(found, 40);
        assert_eq!(
            fs::read(self.places.standard.join("attachments").join("a1.png"))
                .unwrap()
                .len(),
            PICTURE_BYTES
        );
    }
}

fn is_sqlite_lock_file(path: &Path) -> bool {
    let name = path.to_string_lossy();
    name.ends_with("-shm")
        || (name.ends_with("-wal") && fs::metadata(path).is_ok_and(|metadata| metadata.len() == 0))
}

pub(super) fn exact_contents(folder: &Path) -> Contents {
    let mut found = Contents::new();
    let mut folders = vec![folder.to_path_buf()];
    while let Some(current) = folders.pop() {
        for entry in fs::read_dir(&current).unwrap().flatten() {
            let path = entry.path();
            let name = path.strip_prefix(folder).unwrap().to_path_buf();
            if is_real_dir(&path) {
                folders.push(path);
                found.insert(name, "folder".into());
            } else if !is_sqlite_lock_file(&path) {
                let bytes = fs::read(&path).unwrap();
                let modified = (name != Path::new(MARKER_FILE_NAME))
                    .then(|| fs::metadata(&path).unwrap().modified().unwrap());
                found.insert(name, format!("{:x} {modified:?}", Sha256::digest(bytes)));
            }
        }
    }
    found
}

pub(super) fn library_contents(folder: &Path) -> Contents {
    let mut found: Contents = exact_contents(folder)
        .into_iter()
        .filter(|(name, _)| !is_database_file(name) && name != Path::new(MARKER_FILE_NAME))
        .collect();
    for relative in database_paths(folder).unwrap() {
        let connection =
            Connection::open_with_flags(folder.join(&relative), OpenFlags::SQLITE_OPEN_READ_WRITE)
                .unwrap();
        connection
            .set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
            .unwrap();
        found.insert(
            relative,
            format!("{:x?}", hash_database(&connection).unwrap()),
        );
    }
    found
}

#[test]
fn a_move_copies_everything_and_every_old_path_still_works() {
    for &unlock in UNLOCK_MODES {
        let lab = Lab::new();
        let before = library_contents(&lab.places.standard);
        assert_eq!(before.len(), 16);
        let destination = lab.request(Some(&lab.drive("one")));
        assert_eq!(destination, lab.drive("one").join("Mindwtr"));
        assert_eq!(lab.places.check_at_startup(), StartupCheck::MoveRequested);

        let mut last = (0, 0);
        lab.places
            .run_move_with(&lab.rules(), unlock, &mut |event| {
                if let Event::Bytes { done, total } = event {
                    assert!(done >= last.0 && done <= total);
                    last = (done, total);
                }
                Ok(())
            })
            .unwrap();

        assert_eq!(last.0, last.1);
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert!(is_link(&lab.places.standard));
        assert_eq!(library_contents(&destination), before);
        assert_eq!(library_contents(&lab.places.standard), before);
        lab.assert_works_at_the_standard_path();
        assert_eq!(lab.library(), destination);
        assert_eq!(lab.leftovers(), Vec::<PathBuf>::new());
        assert_eq!(library_contents(&lab.state().old_copies[0].folder), before);
        assert_eq!(
            fs::read(lab.drive("one").join("photo.jpg")).unwrap(),
            b"mine"
        );
    }
}

#[test]
fn the_new_database_keeps_the_write_ahead_mode() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    lab.run().unwrap();
    let mode: String = Connection::open(lab.places.standard.join(DB_FILE_NAME))
        .unwrap()
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode, "wal");
}

#[test]
fn a_library_moves_on_to_a_second_folder_and_back() {
    let lab = Lab::new();
    let before = library_contents(&lab.places.standard);
    lab.prepare(Journey::ToSecondFolder);
    lab.run().unwrap();
    assert_eq!(lab.library(), lab.drive("two").join("Mindwtr"));
    assert_eq!(library_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);

    lab.request(None);
    lab.run().unwrap();
    assert!(is_real_dir(&lab.places.standard));
    assert_eq!(library_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.state().old_copies.len(), 3);
    for copy in &lab.state().old_copies {
        assert_eq!(library_contents(&copy.folder), before);
    }
    assert_eq!(
        lab.places.request_move(None, &lab.rules()),
        Err(MoveError::NothingRequested)
    );
}

#[test]
fn crash_child() {
    let Ok(plan) = std::env::var(CRASH_CHILD) else {
        return;
    };
    let mut parts = plan.splitn(3, '|');
    let step = parts.next().unwrap().to_string();
    let unlock = parts.next() == Some("true");
    let lab = Lab::at(Path::new(parts.next().unwrap()));
    let _ = lab
        .places
        .run_move_with(&lab.rules(), unlock, &mut |event| {
            if event_name(event) == step {
                std::process::abort();
            }
            Ok(())
        });
    panic!("the move did not reach {step}");
}

fn event_name(event: Event) -> String {
    match event {
        Event::Reached(step) => format!("{step:?}"),
        Event::Checking => "Checking".into(),
        Event::Bytes { done, total } if done * 2 > total => "HalfCopied".into(),
        Event::Bytes { .. } => "Copying".into(),
    }
}

pub(super) fn crash_at(lab: &Lab, step: &str, unlock: bool) {
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            &format!(
                "{}::crash_child",
                module_path!().split_once("::").unwrap().1
            ),
            "--exact",
            "--nocapture",
        ])
        .env(
            CRASH_CHILD,
            format!("{step}|{unlock}|{}", lab.root.display()),
        )
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stderr).into_owned()
        + &String::from_utf8_lossy(&output.stdout);
    assert!(
        !output.status.success() && !text.contains("panicked"),
        "{step}: {text}"
    );
}

fn complete_libraries(lab: &Lab, before: &Contents) -> usize {
    let mut found = 0;
    for folder in [lab.root.join("profile"), lab.drive("one"), lab.drive("two")] {
        for entry in fs::read_dir(folder).unwrap().flatten() {
            let path = entry.path();
            if is_real_dir(&path) && has_library(&path) && library_contents(&path) == *before {
                found += 1;
            }
        }
    }
    found
}

fn crash_points(journey: Journey) -> Vec<String> {
    ["Copying", "HalfCopied", "Checking"]
        .map(String::from)
        .into_iter()
        .chain(journey.steps().map(|step| format!("{step:?}")))
        .collect()
}

#[test]
fn after_a_crash_at_every_step_the_next_start_finishes_the_move() {
    for journey in ALL_JOURNEYS {
        for step in crash_points(journey) {
            for &unlock in UNLOCK_MODES {
                let case = format!("{journey:?} {step} unlock={unlock}");
                let lab = Lab::new();
                let before = library_contents(&lab.places.standard);
                lab.prepare(journey);
                let destination = lab.state().pending.unwrap().target;
                crash_at(&lab, &step, unlock);

                assert!(complete_libraries(&lab, &before) >= 1, "{case}");
                assert!(
                    matches!(
                        lab.places.check_at_startup(),
                        StartupCheck::MoveInterrupted | StartupCheck::MoveRequested
                    ),
                    "{case}"
                );
                lab.places
                    .run_move_with(&lab.rules(), unlock, &mut ignore_events)
                    .unwrap_or_else(|error| panic!("{case}: {error:?}"));
                assert!(complete_libraries(&lab, &before) >= 1, "{case}");
                assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready, "{case}");
                assert_eq!(library_contents(&lab.places.standard), before, "{case}");
                assert_eq!(is_link(&lab.places.standard), destination.is_some());
                assert_eq!(lab.leftovers(), Vec::<PathBuf>::new(), "{case}");
                lab.assert_works_at_the_standard_path();
            }
        }
    }
}

#[test]
fn after_a_crash_at_every_step_the_user_can_stay_with_the_old_folder() {
    for journey in ALL_JOURNEYS {
        for step in crash_points(journey) {
            let case = format!("{journey:?} {step}");
            let lab = Lab::new();
            lab.prepare(journey);
            let source = lab.library();
            let before = exact_contents(&source);
            let library_before = library_contents(&source);
            let state_before = lab.state();
            crash_at(&lab, &step, cfg!(windows));

            lab.places
                .cancel_move()
                .unwrap_or_else(|error| panic!("{case}: {error:?}"));
            assert!(complete_libraries(&lab, &library_before) >= 1, "{case}");
            assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready, "{case}");
            assert_eq!(lab.library(), source, "{case}");
            assert_eq!(exact_contents(&source), before, "{case}");
            assert_eq!(lab.state().current, state_before.current, "{case}");
            assert_eq!(lab.state().old_copies, state_before.old_copies, "{case}");
            assert_eq!(lab.leftovers(), Vec::<PathBuf>::new(), "{case}");
            lab.assert_works_at_the_standard_path();
        }
    }
}

#[test]
fn a_task_written_to_the_new_folder_after_a_crash_is_never_thrown_away() {
    for journey in ALL_JOURNEYS {
        for step in ["LibraryPlaced", "OldCopyMarked"] {
            let lab = Lab::new();
            lab.prepare(journey);
            crash_at(&lab, step, cfg!(windows));
            let database = lab.places.standard.join(DB_FILE_NAME);
            Connection::open(&database)
                .unwrap()
                .execute("INSERT INTO tasks(id) VALUES ('from-the-command-line')", [])
                .unwrap();

            assert_eq!(lab.places.cancel_move(), Err(MoveError::NewFolderInUse));
            lab.run().unwrap();
            let kept: i64 = Connection::open(&database)
                .unwrap()
                .query_row(
                    "SELECT count(*) FROM tasks WHERE id = 'from-the-command-line'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(kept, 1, "{journey:?} {step}");
        }
    }
}

#[test]
fn a_damaged_new_folder_after_a_crash_does_not_block_the_way_back() {
    let lab = Lab::new();
    let before = library_contents(&lab.places.standard);
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "LibraryPlaced", cfg!(windows));
    fs::write(lab.places.standard.join(DB_FILE_NAME), b"broken").unwrap();
    assert!(lab.run().is_err());
    lab.places.cancel_move().unwrap();
    assert_eq!(library_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
}

#[test]
fn an_unfinished_copy_that_cannot_be_removed_does_not_block_the_start() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "FilesCopied", cfg!(windows));
    let copy = lab.leftovers().remove(0);
    fs::remove_dir_all(&copy).unwrap();
    fs::write(&copy, b"not a folder").unwrap();
    lab.places.cancel_move().unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(fs::read(&copy).unwrap(), b"not a folder");
    lab.assert_works_at_the_standard_path();
}

#[test]
fn the_folder_in_use_and_the_old_copies_are_never_a_new_place() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    lab.run().unwrap();
    for folder in [
        lab.library().join("audio-captures"),
        lab.state().old_copies[0].folder.join("audio-captures"),
        lab.places.config_dir.clone(),
    ] {
        assert_eq!(
            lab.places
                .request_move(Some(&folder), &TargetRules::default()),
            Err(MoveError::Refused(Refusal::OwnFolder)),
            "{folder:?}"
        );
    }
}

const STEPS_AFTER_THE_OLD_FOLDER_MOVED: [Step; 4] = [
    Step::SourceSetAside,
    Step::StandardPathCleared,
    Step::LibraryPlaced,
    Step::OldCopyMarked,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Meddling {
    Deleted,
    RenamedBack,
    ReplacedByEmptyFolder,
}

fn meddle(lab: &Lab, meddling: Meddling) {
    let (plan, _) = lab.places.plan(&lab.state()).unwrap();
    match meddling {
        Meddling::Deleted => fs::remove_dir_all(plan.aside()).unwrap(),
        Meddling::RenamedBack => {
            if is_link(&plan.source) {
                remove_folder_link(&plan.source).unwrap();
            }
            fs::rename(plan.aside(), &plan.source).unwrap();
        }
        Meddling::ReplacedByEmptyFolder => {
            fs::remove_dir_all(plan.aside()).unwrap();
            fs::create_dir(plan.aside()).unwrap();
        }
    }
}

pub(super) fn count_tasks(folder: &Path, filter: &str) -> i64 {
    Connection::open_with_flags(folder.join(DB_FILE_NAME), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .and_then(|connection| {
            connection.query_row(
                &format!("SELECT count(*) FROM tasks WHERE {filter}"),
                [],
                |row| row.get(0),
            )
        })
        .unwrap_or(0)
}

pub(super) fn real_folders(lab: &Lab) -> Vec<PathBuf> {
    [
        lab.root.join("profile"),
        lab.drive("one"),
        lab.drive("two"),
        lab.root.join("unplugged"),
    ]
    .iter()
    .filter_map(|folder| fs::read_dir(folder).ok())
    .flat_map(|entries| entries.flatten())
    .map(|entry| entry.path())
    .filter(|path| is_real_dir(path))
    .collect()
}

fn meddle_after_every_late_crash(journey: Journey) {
    for step in STEPS_AFTER_THE_OLD_FOLDER_MOVED {
        for meddling in [
            Meddling::Deleted,
            Meddling::RenamedBack,
            Meddling::ReplacedByEmptyFolder,
        ] {
            for written in [false, true] {
                for cancel_first in [false, true] {
                    let case = format!(
                        "{journey:?} {step:?} {meddling:?} written={written} cancel={cancel_first}"
                    );
                    let lab = Lab::new();
                    let before = library_contents(&lab.places.standard);
                    lab.prepare(journey);
                    crash_at(&lab, &format!("{step:?}"), cfg!(windows));
                    let written = written && has_library(&lab.places.standard);
                    if written {
                        Connection::open(lab.places.standard.join(DB_FILE_NAME))
                            .unwrap()
                            .execute("INSERT INTO tasks(id) VALUES ('late')", [])
                            .unwrap();
                    }
                    meddle(&lab, meddling);
                    let assert_nothing_lost = |action: &str| {
                        assert!(
                            complete_libraries(&lab, &before) >= 1 || written,
                            "{case}: {action}"
                        );
                        assert!(
                            !written
                                || real_folders(&lab).iter().any(|folder| {
                                    count_tasks(folder, "id = 'late'") == 1
                                        && count_tasks(folder, "id LIKE 'task-%'") == 40
                                }),
                            "{case}: {action} lost the late task"
                        );
                    };
                    if cancel_first {
                        let cancelled = lab.places.cancel_move();
                        assert_nothing_lost("cancel");
                        if cancelled.is_err() {
                            lab.run()
                                .unwrap_or_else(|error| panic!("{case}: {error:?}"));
                        }
                    } else {
                        let _ = lab.run();
                    }
                    assert_nothing_lost("continue");
                    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready, "{case}");
                    assert_eq!(
                        count_tasks(&lab.places.standard, "id LIKE 'task-%'"),
                        40,
                        "{case}"
                    );
                }
            }
        }
    }
}

#[test]
fn cancel_never_deletes_the_only_library() {
    let lab = Lab::new();
    let before = library_contents(&lab.places.standard);
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "LibraryPlaced", cfg!(windows));
    meddle(&lab, Meddling::Deleted);

    let cancelled = lab.places.cancel_move();
    assert_eq!(complete_libraries(&lab, &before), 1);
    assert_eq!(cancelled, Err(MoveError::NoCompleteLibrary));
    lab.run().unwrap();
    assert_eq!(library_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
}

#[test]
fn an_unfinished_copy_stays_when_the_old_folder_is_gone() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "FilesCopied", cfg!(windows));
    let copy = lab.leftovers().remove(0);
    fs::remove_dir_all(&lab.places.standard).unwrap();

    lab.places.cancel_move().unwrap();
    assert_eq!(count_tasks(&copy, "id LIKE 'task-%'"), 40);
    assert_eq!(lab.state().kept_copies, [copy]);
}

#[test]
fn a_power_loss_while_the_link_was_made_leaves_every_way_open() {
    for cancel in [false, true] {
        let lab = Lab::new();
        let before = library_contents(&lab.places.standard);
        lab.prepare(Journey::ToFolder);
        crash_at(
            &lab,
            &event_name(Event::Reached(Step::DestinationNamed)),
            true,
        );
        let staging = lab.places.link_staging(&lab.state().pending.unwrap().id);
        fs::create_dir(&staging).unwrap();
        if cancel {
            lab.places.cancel_move().unwrap();
        } else {
            lab.run().unwrap();
        }
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_eq!(library_contents(&lab.places.standard), before);
        assert_eq!(is_link(&lab.places.standard), !cancel);
        assert!(path_is_free(&staging));
    }
}

#[test]
fn a_program_that_writes_to_the_old_copy_stops_continue_and_cancel() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "SourceSetAside", cfg!(windows));
    let (plan, _) = lab.places.plan(&lab.state()).unwrap();
    let writer = Connection::open(plan.aside().join(DB_FILE_NAME)).unwrap();
    writer
        .execute_batch(
            "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO tasks(id) VALUES ('late');",
        )
        .unwrap();
    assert_eq!(lab.run(), Err(MoveError::InUse));
    assert_eq!(lab.places.cancel_move(), Err(MoveError::InUse));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::MoveInterrupted);
    writer.execute_batch("COMMIT;").unwrap();
    drop(writer);

    lab.places.cancel_move().unwrap();
    assert_eq!(count_tasks(&lab.places.standard, "id = 'late'"), 1);
}

#[test]
fn a_program_that_has_the_new_folder_open_stops_cancel() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "LibraryPlaced", cfg!(windows));
    let other = open_database(&lab.places.standard.join(DB_FILE_NAME)).unwrap();
    let _: i64 = other
        .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
        .unwrap();
    assert_eq!(lab.places.cancel_move(), Err(MoveError::NewFolderInUse));
    drop(other);
    lab.places.cancel_move().unwrap();
    lab.assert_works_at_the_standard_path();
}

#[test]
fn an_empty_library_from_another_program_never_replaces_the_only_full_one() {
    for step in ["SourceSetAside", "StandardPathCleared"] {
        for cancel in [false, true] {
            let lab = Lab::new();
            let before = library_contents(&lab.places.standard);
            lab.prepare(Journey::ToFolder);
            crash_at(&lab, step, cfg!(windows));
            meddle(&lab, Meddling::Deleted);
            make_database(&lab.places.standard.join(DB_FILE_NAME), 0);

            let _ = if cancel {
                lab.places.cancel_move()
            } else {
                lab.run()
            };
            assert_eq!(complete_libraries(&lab, &before), 1, "{step} {cancel}");
            assert_eq!(lab.state().kept_copies, lab.leftovers(), "{step} {cancel}");
        }
    }
}

#[test]
fn cancel_never_deletes_a_new_task_when_the_old_copy_was_renamed_back() {
    for journey in [Journey::ToSecondFolder, Journey::BackToStandard] {
        let lab = Lab::new();
        lab.prepare(journey);
        crash_at(&lab, "LibraryPlaced", cfg!(windows));
        Connection::open(lab.places.standard.join(DB_FILE_NAME))
            .unwrap()
            .execute("INSERT INTO tasks(id) VALUES ('late')", [])
            .unwrap();
        meddle(&lab, Meddling::RenamedBack);

        let cancelled = lab.places.cancel_move();
        assert!(
            real_folders(&lab)
                .iter()
                .any(|folder| count_tasks(folder, "id = 'late'") == 1),
            "{journey:?}: the new task is gone"
        );
        assert_eq!(cancelled, Err(MoveError::NewFolderInUse), "{journey:?}");
    }
}

#[test]
fn a_changed_old_copy_after_a_crash_never_costs_the_library_on_the_first_move() {
    meddle_after_every_late_crash(Journey::ToFolder);
}

#[test]
fn a_changed_old_copy_after_a_crash_never_costs_the_library_on_the_second_move() {
    meddle_after_every_late_crash(Journey::ToSecondFolder);
}

#[test]
fn a_changed_old_copy_after_a_crash_never_costs_the_library_on_the_way_back() {
    meddle_after_every_late_crash(Journey::BackToStandard);
}

#[test]
fn the_move_finishes_when_the_drive_of_the_old_copy_is_not_connected() {
    for journey in [Journey::ToSecondFolder, Journey::BackToStandard] {
        for step in STEPS_AFTER_THE_OLD_FOLDER_MOVED {
            let case = format!("{journey:?} {step:?}");
            let lab = Lab::new();
            let before = library_contents(&lab.places.standard);
            lab.prepare(journey);
            let id = lab.state().pending.unwrap().id;
            crash_at(&lab, &format!("{step:?}"), cfg!(windows));
            fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();

            lab.run()
                .unwrap_or_else(|error| panic!("{case}: {error:?}"));
            assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready, "{case}");
            assert_eq!(library_contents(&lab.places.standard), before, "{case}");
            assert_eq!(
                lab.places.delete_old_copy(&id),
                Err(MoveError::OldCopyNotConnected),
                "{case}"
            );

            fs::rename(lab.root.join("unplugged"), lab.drive("one")).unwrap();
            let copy = lab
                .state()
                .old_copies
                .into_iter()
                .find(|copy| copy.id == id)
                .unwrap();
            assert!(has_library(&copy.folder), "{case}");
            lab.places.delete_old_copy(&id).unwrap();
            assert!(path_is_free(&copy.folder), "{case}");
            assert_eq!(library_contents(&lab.places.standard), before, "{case}");
        }
    }
}

#[cfg(unix)]
#[test]
fn a_copy_that_cannot_be_compared_is_kept() {
    use std::os::unix::fs::PermissionsExt;

    for journey in ALL_JOURNEYS {
        let lab = Lab::new();
        lab.prepare(journey);
        let (plan, _) = lab.places.plan(&lab.state()).unwrap();
        crash_at(&lab, "LibraryPlaced", false);
        let unreadable = lab.places.standard.join("attachments").join("a1.png");
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();

        lab.places.cancel_move().unwrap();
        assert_eq!(
            lab.places.check_at_startup(),
            StartupCheck::Ready,
            "{journey:?}"
        );
        lab.assert_works_at_the_standard_path();
        assert_eq!(count_tasks(&plan.partial(), "id LIKE 'task-%'"), 40);
        assert_eq!(lab.state().kept_copies, [plan.partial()]);
    }
}

#[test]
fn an_error_at_every_step_leaves_the_old_folder_byte_for_byte() {
    for journey in ALL_JOURNEYS {
        for step in journey.steps() {
            for &unlock in UNLOCK_MODES {
                let case = format!("{journey:?} {step:?} unlock={unlock}");
                let lab = Lab::new();
                lab.prepare(journey);
                let source = lab.library();
                let before = exact_contents(&source);

                let result = lab
                    .places
                    .run_move_with(&lab.rules(), unlock, &mut stop_at(step));
                assert_eq!(result, Err(MoveError::Io("stopped".into())), "{case}");
                assert_eq!(exact_contents(&source), before, "{case}");
                assert_eq!(lab.library(), source, "{case}");
                assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready, "{case}");
                assert_eq!(lab.leftovers(), Vec::<PathBuf>::new(), "{case}");
                lab.assert_works_at_the_standard_path();
            }
        }
    }
}

#[test]
fn a_cancel_or_a_full_disk_during_the_copy_leaves_the_old_folder_byte_for_byte() {
    for (error, limit) in [
        (MoveError::Cancelled, 0),
        (
            MoveError::Io("No space left on device".into()),
            PICTURE_BYTES as u64 / 2,
        ),
    ] {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        let before = exact_contents(&lab.places.standard);
        let result = lab.places.run_move(&lab.rules(), &mut |event| match event {
            Event::Bytes { done, .. } if done > limit => Err(error.clone()),
            _ => Ok(()),
        });
        assert_eq!(result, Err(error));
        assert_eq!(exact_contents(&lab.places.standard), before);
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_eq!(lab.leftovers(), Vec::<PathBuf>::new());
    }
}

#[test]
fn a_program_that_only_has_a_database_open_stops_the_move() {
    for database in [
        PathBuf::from(DB_FILE_NAME),
        Path::new("workspaces").join(WORKSPACE).join(DB_FILE_NAME),
    ] {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        let other = Connection::open(lab.places.standard.join(&database)).unwrap();
        other
            .set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
            .unwrap();
        let _: i64 = other
            .query_row("SELECT count(*) FROM tasks", [], |row| row.get(0))
            .unwrap();
        let before = exact_contents(&lab.places.standard);
        assert_eq!(lab.run(), Err(MoveError::InUse));
        assert_eq!(exact_contents(&lab.places.standard), before);
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    }
}

#[test]
fn no_other_program_can_write_while_the_copy_runs() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let database = lab.places.standard.join(DB_FILE_NAME);
    let mut refused = 0;
    lab.places
        .run_move(&lab.rules(), &mut |event| {
            if matches!(
                event,
                Event::Reached(Step::CopyStarted | Step::FilesCopied | Step::CopyChecked)
            ) {
                let other = Connection::open(&database).unwrap();
                other.busy_timeout(Duration::ZERO).unwrap();
                assert!(other
                    .execute("INSERT INTO tasks(id) VALUES ('late')", [])
                    .is_err());
                refused += 1;
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(refused, 3);
}

#[test]
fn a_write_between_the_copy_and_the_rename_is_kept_and_stops_the_move() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let attachment = lab.places.standard.join("attachments").join("late.txt");
    let result = lab.places.run_move_with(&lab.rules(), true, &mut |event| {
        if event == Event::Reached(Step::LinkPrepared) {
            fs::write(&attachment, b"late").unwrap();
        }
        Ok(())
    });
    assert_eq!(result, Err(MoveError::SourceChanged));
    assert_eq!(fs::read(&attachment).unwrap(), b"late");
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.leftovers(), lab.state().kept_copies);
}

#[test]
fn a_file_that_changes_during_the_copy_stops_the_move() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let log = lab.places.standard.join("logs").join("mindwtr.log");
    let result = lab.places.run_move(&lab.rules(), &mut |event| {
        if event == Event::Reached(Step::FilesCopied) {
            fs::write(&log, b"line\nmore\n").unwrap();
        }
        Ok(())
    });
    assert!(matches!(
        result,
        Err(MoveError::CopyDiffers | MoveError::SourceChanged)
    ));
    assert_eq!(fs::read(&log).unwrap(), b"line\nmore\n");
    lab.assert_works_at_the_standard_path();
}

#[test]
fn a_file_that_arrives_during_the_check_stops_the_move() {
    let lab = Lab::new();
    let source = &lab.places.standard;
    let copy = lab.drive("one").join("Mindwtr");
    make_library(&copy);
    let entries = scan_tree(source).unwrap();
    let databases = lock_databases(source).unwrap();
    assert_eq!(check_copy(source, &copy, &entries, &databases), Ok(()));
    fs::write(source.join("attachments").join("late.txt"), b"late").unwrap();
    assert_eq!(
        check_copy(source, &copy, &entries, &databases),
        Err(MoveError::SourceChanged)
    );
}

#[test]
fn a_bad_copy_is_never_used() {
    let spoil: [fn(&Path); 4] = [
        |copy| {
            fs::write(
                copy.join("attachments").join("a1.png"),
                vec![8u8; PICTURE_BYTES],
            )
            .unwrap()
        },
        |copy| fs::remove_file(copy.join("data.json")).unwrap(),
        |copy| {
            Connection::open(copy.join(DB_FILE_NAME))
                .unwrap()
                .execute("DELETE FROM tasks WHERE id = 'task-3'", [])
                .map(|_| ())
                .unwrap()
        },
        |copy| fs::remove_file(copy.join("workspaces").join(WORKSPACE).join(DB_FILE_NAME)).unwrap(),
    ];
    for spoil in spoil {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        let id = lab.state().pending.unwrap().id;
        let copy = lab.drive("one").join(format!("Mindwtr.partial-{id}"));
        let before = exact_contents(&lab.places.standard);
        let result = lab.places.run_move(&lab.rules(), &mut |event| {
            if event == Event::Reached(Step::FilesCopied) {
                spoil(&copy);
            }
            Ok(())
        });
        assert_eq!(result, Err(MoveError::CopyDiffers));
        assert_eq!(exact_contents(&lab.places.standard), before);
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    }
}

#[test]
fn when_the_new_drive_is_gone_after_a_crash_the_old_folder_comes_back() {
    for step in Journey::ToFolder
        .steps()
        .skip_while(|step| *step != Step::SwitchRecorded)
        .take_while(|step| *step != Step::OldCopyMarked)
    {
        let lab = Lab::new();
        let before = library_contents(&lab.places.standard);
        lab.prepare(Journey::ToFolder);
        crash_at(&lab, &format!("{step:?}"), cfg!(windows));
        fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();

        assert!(lab.run().is_err(), "{step:?}");
        assert_eq!(
            lab.places.check_at_startup(),
            StartupCheck::Ready,
            "{step:?}"
        );
        assert!(is_real_dir(&lab.places.standard), "{step:?}");
        assert_eq!(library_contents(&lab.places.standard), before, "{step:?}");
        assert_eq!(lab.leftovers(), Vec::<PathBuf>::new());
    }
}

#[test]
fn a_data_folder_that_another_program_makes_during_the_switch_is_kept() {
    let lab = Lab::new();
    let before = library_contents(&lab.places.standard);
    lab.prepare(Journey::ToFolder);
    let standard = lab.places.standard.clone();
    lab.places
        .run_move(&lab.rules(), &mut |event| {
            if event == Event::Reached(Step::SourceSetAside) {
                write(&standard.join("data.json"), b"stray");
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(library_contents(&lab.places.standard), before);
    let stray = fs::read_dir(lab.root.join("profile"))
        .unwrap()
        .flatten()
        .find(|entry| entry.file_name().to_string_lossy().contains(".found-"))
        .unwrap();
    assert_eq!(fs::read(stray.path().join("data.json")).unwrap(), b"stray");
}

#[test]
fn a_library_with_a_link_inside_is_not_moved() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    create_folder_link(
        &lab.drive("two"),
        &lab.places.standard.join("attachments").join("elsewhere"),
    )
    .unwrap();
    assert_eq!(lab.run(), Err(MoveError::SourceHasLink));
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert!(lab.drive("two").join("photo.jpg").is_file());
}

#[cfg(windows)]
const DOWNLOADED_MARK: &[u8] = b"[ZoneTransfer]\r\nZoneId=3";

#[cfg(windows)]
fn marked_files() -> [PathBuf; 2] {
    let attachments = Path::new("attachments");
    [
        attachments.join("a1.png"),
        Path::new("workspaces")
            .join(WORKSPACE)
            .join("attachments")
            .join("b1.txt"),
    ]
}

#[cfg(windows)]
fn marked_lab(journey: Journey) -> Lab {
    let lab = Lab::new();
    for file in marked_files() {
        fs::write(
            downloaded_mark_path(&lab.places.standard.join(file)),
            DOWNLOADED_MARK,
        )
        .unwrap();
    }
    lab.prepare(journey);
    lab
}

#[cfg(windows)]
fn assert_marked(folder: &Path) {
    for file in marked_files() {
        assert_eq!(
            read_downloaded_mark(&folder.join(file)).unwrap().as_deref(),
            Some(DOWNLOADED_MARK)
        );
    }
    assert_eq!(
        read_downloaded_mark(&folder.join("data.json")).unwrap(),
        None
    );
}

#[cfg(windows)]
#[test]
fn originals_and_downloaded_marks_survive_every_move() {
    for journey in ALL_JOURNEYS {
        let lab = marked_lab(journey);
        lab.run().unwrap();
        let old_copy = lab.state().old_copies.last().unwrap().folder.clone();
        for folder in [&lab.places.standard, &lab.library(), &old_copy] {
            assert_marked(folder);
        }
        let file = &marked_files()[1];
        let original = fs::read(old_copy.join(file)).unwrap();
        fs::write(lab.places.standard.join(file), b"new").unwrap();
        assert_eq!(fs::read(lab.library().join(file)).unwrap(), b"new");
        assert_eq!(fs::read(old_copy.join(file)).unwrap(), original);
    }
}

#[cfg(windows)]
#[test]
fn a_copy_without_the_right_downloaded_mark_is_never_used() {
    let spoil: [fn(&Path); 3] = [
        |file| fs::remove_file(downloaded_mark_path(file)).unwrap(),
        |file| fs::write(downloaded_mark_path(file), b"other").unwrap(),
        |file| {
            let unmarked = file.with_file_name("r\u{e9}sum\u{e9} \u{6587}.pdf");
            fs::write(downloaded_mark_path(&unmarked), DOWNLOADED_MARK).unwrap()
        },
    ];
    for spoil in spoil {
        let lab = marked_lab(Journey::ToFolder);
        let id = lab.state().pending.unwrap().id;
        let copy = lab.drive("one").join(format!("Mindwtr.partial-{id}"));
        let result = lab.places.run_move(&lab.rules(), &mut |event| {
            if event == Event::Reached(Step::FilesCopied) {
                spoil(&copy.join(&marked_files()[0]));
            }
            Ok(())
        });
        assert_eq!(result, Err(MoveError::CopyDiffers));
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_marked(&lab.places.standard);
    }
}

#[cfg(windows)]
#[test]
fn a_downloaded_mark_that_cannot_be_read_stops_the_move() {
    use std::os::windows::fs::OpenOptionsExt;

    let lab = marked_lab(Journey::ToFolder);
    let mark = downloaded_mark_path(&lab.places.standard.join(&marked_files()[0]));
    let held = File::options().read(true).share_mode(0).open(mark).unwrap();
    assert!(matches!(lab.run(), Err(MoveError::Io(_))));
    drop(held);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_marked(&lab.places.standard);
    lab.assert_works_at_the_standard_path();
}

#[test]
fn a_damaged_database_is_not_moved() {
    let lab = Lab::new();
    fs::write(
        lab.places.standard.join(DB_FILE_NAME),
        b"this is not a database at all",
    )
    .unwrap();
    for suffix in DATABASE_COMPANION_SUFFIXES {
        let _ = fs::remove_file(lab.places.standard.join(format!("{DB_FILE_NAME}{suffix}")));
    }
    lab.prepare(Journey::ToFolder);
    assert_eq!(lab.run(), Err(MoveError::SourceDamaged));
    assert_eq!(
        fs::read(lab.places.standard.join(DB_FILE_NAME)).unwrap(),
        b"this is not a database at all"
    );
}

#[test]
fn a_folder_link_made_by_hand_is_left_alone() {
    let lab = Lab::new();
    let elsewhere = lab.drive("two").join("by-hand");
    fs::rename(&lab.places.standard, &elsewhere).unwrap();
    create_folder_link(&elsewhere, &lab.places.standard).unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(
        lab.places
            .request_move(Some(&lab.drive("one")), &lab.rules()),
        Err(MoveError::LinkMadeByHand)
    );
    fs::rename(&elsewhere, lab.drive("two").join("gone")).unwrap();
    assert!(matches!(
        lab.places.check_at_startup(),
        StartupCheck::FolderMissing(_)
    ));
}

fn everything_in(folder: &Path) -> BTreeMap<PathBuf, (Option<SystemTime>, Vec<u8>)> {
    let mut found = BTreeMap::new();
    let mut folders = vec![folder.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).unwrap() {
            let path = entry.unwrap().path();
            let metadata = fs::symlink_metadata(&path).unwrap();
            if metadata.is_dir() {
                folders.push(path.clone());
            }
            let content = if metadata.is_file() {
                fs::read(&path).unwrap()
            } else {
                Vec::new()
            };
            found.insert(path, (metadata.modified().ok(), content));
        }
    }
    found
}

fn start_like_the_app(places: &Places, is_shown: bool) {
    assert!(!places.needs_window(is_shown));
    let state = places.read_state().unwrap();
    assert_eq!(places.library_folder(&state), places.standard);
    assert_eq!(places.take_report(), None);
    assert_eq!(places.library_change(), None);
    places
        .remember_look(Look {
            language: "de".into(),
            theme: "dark".into(),
            text_size: "large".into(),
        })
        .unwrap();
}

#[test]
fn a_start_without_a_record_asks_nothing_and_changes_nothing() {
    let profiles: [fn(&Lab); 5] = [
        |_| {},
        |lab| fs::remove_dir_all(lab.root.join("profile")).unwrap(),
        |lab| {
            fs::remove_dir_all(&lab.places.standard).unwrap();
            fs::create_dir(&lab.places.standard).unwrap();
        },
        |lab| fs::write(lab.places.standard.join(DB_FILE_NAME), b"damaged").unwrap(),
        |lab| {
            let away = lab.drive("two").join("by-hand");
            fs::rename(&lab.places.standard, &away).unwrap();
            create_folder_link(&away, &lab.places.standard).unwrap();
        },
    ];
    for prepare in profiles {
        for is_shown in [false, true] {
            let lab = Lab::new();
            prepare(&lab);
            let before = everything_in(&lab.root);
            start_like_the_app(&lab.places, is_shown);
            assert!(!lab.places.was_moved());
            assert_eq!(everything_in(&lab.root), before);
        }
    }
}

#[test]
fn a_dead_link_made_by_hand_asks_only_where_a_move_is_offered() {
    let lab = Lab::new();
    fs::remove_dir_all(&lab.places.standard).unwrap();
    create_folder_link(&lab.root.join("gone"), &lab.places.standard).unwrap();
    assert!(!lab.places.needs_window(false));
    assert!(lab.places.needs_window(true));
}

#[test]
fn a_move_is_asked_about_on_every_system_once_there_is_a_record() {
    let (lab, _) = moved_lab();
    for is_shown in [false, true] {
        assert!(!lab.places.needs_window(is_shown));
    }
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    for is_shown in [false, true] {
        assert!(lab.places.needs_window(is_shown));
    }
}

fn spoil_record(lab: &Lab, kind: &str) {
    let record = lab.places.config_dir.join(STATE_FILE_NAME);
    let _ = fs::remove_file(&record);
    match kind {
        "missing" => {}
        "folder" => fs::create_dir(&record).unwrap(),
        content => fs::write(&record, content).unwrap(),
    }
}

const SPOILED_RECORDS: [&str; 7] = [
    "missing",
    "folder",
    "",
    "{broken",
    "null",
    "[]",
    r#"{"pending":{"id":"x","target":null,"phase":"unknown"}}"#,
];

#[test]
fn a_spoiled_record_never_blocks_a_normal_library() {
    for kind in SPOILED_RECORDS {
        for is_damaged in [false, true] {
            for is_shown in [false, true] {
                let lab = Lab::new();
                if is_damaged {
                    fs::write(lab.places.standard.join(DB_FILE_NAME), b"damaged").unwrap();
                }
                spoil_record(&lab, kind);
                let before = everything_in(&lab.places.standard);
                assert!(!lab.places.needs_window(is_shown), "{kind}");
                assert!(!lab.places.was_moved(), "{kind}");
                let names = |all: &BTreeMap<_, _>| all.keys().cloned().collect::<Vec<PathBuf>>();
                assert_eq!(names(&everything_in(&lab.places.standard)), names(&before));
                assert_eq!(
                    fs::read(lab.places.standard.join("data.json")).unwrap(),
                    b"{\"tasks\":[]}"
                );
            }
        }
    }
}

#[test]
fn a_spoiled_record_does_not_block_while_another_program_has_the_library_open() {
    let lab = Lab::new();
    spoil_record(&lab, "{broken");
    let other = Connection::open(lab.places.standard.join(DB_FILE_NAME)).unwrap();
    other.execute_batch("BEGIN EXCLUSIVE").unwrap();
    assert!(!lab.places.needs_window(true));
}

#[cfg(unix)]
#[test]
fn a_record_that_may_not_be_read_never_blocks_a_normal_library() {
    use std::os::unix::fs::PermissionsExt;

    let lab = Lab::new();
    spoil_record(&lab, "{}");
    let record = lab.places.config_dir.join(STATE_FILE_NAME);
    fs::set_permissions(&record, fs::Permissions::from_mode(0o000)).unwrap();
    assert!(lab.places.read_state().is_err());
    assert!(!lab.places.needs_window(true));
    assert!(!lab.places.was_moved());
}

#[test]
fn a_spoiled_record_still_asks_when_the_moved_folder_is_missing() {
    let (lab, _) = moved_lab();
    spoil_record(&lab, "{broken");
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    assert!(lab.places.needs_window(true));
    assert!(lab.places.was_moved());
}

#[test]
fn only_one_move_can_be_requested() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    assert_eq!(
        lab.places
            .request_move(Some(&lab.drive("two")), &lab.rules()),
        Err(MoveError::AlreadyPending)
    );
}

#[test]
fn the_start_check_finds_every_wrong_or_missing_folder_and_creates_nothing() {
    let moved = || {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        lab.run().unwrap();
        let folder = lab.library();
        (lab, folder)
    };

    let (lab, folder) = moved();
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::FolderMissing(folder.clone())
    );
    assert!(!lab.drive("one").exists());

    fs::create_dir_all(&folder).unwrap();
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::WrongFolder(folder.clone())
    );
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);

    make_library(&folder);
    write_marker(&folder, "fedcba9876543210", MarkerRole::Library).unwrap();
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::WrongFolder(folder)
    );

    let (lab, folder) = moved();
    fs::remove_file(folder.join(DB_FILE_NAME)).unwrap();
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::LibraryMissing(folder)
    );

    let (lab, folder) = moved();
    remove_folder_link(&lab.places.standard).unwrap();
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::LinkReplaced(folder.clone())
    );
    make_library(&lab.places.standard);
    assert_eq!(
        lab.places.check_at_startup(),
        StartupCheck::LinkReplaced(folder)
    );

    let (lab, _) = moved();
    fs::write(lab.places.config_dir.join(STATE_FILE_NAME), b"{broken").unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::StateUnreadable);
}

fn lab_with_old_copy() -> (Lab, OldCopy) {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    lab.run().unwrap();
    let copy = lab.state().old_copies[0].clone();
    (lab, copy)
}

fn assert_not_deleted(lab: &Lab, copy: &OldCopy) {
    assert_eq!(
        lab.places.delete_old_copy(&copy.id),
        Err(MoveError::Refused(Refusal::OwnFolder))
    );
}

#[test]
fn deleting_the_old_copy_keeps_the_library() {
    let (lab, copy) = lab_with_old_copy();
    let before = library_contents(&lab.places.standard);
    lab.places.delete_old_copy(&copy.id).unwrap();
    assert!(path_is_free(&copy.folder));
    assert!(lab.state().old_copies.is_empty());
    assert_eq!(library_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
}

#[test]
fn deleting_the_old_copy_never_follows_a_link_inside_it() {
    let (lab, copy) = lab_with_old_copy();
    let outside = lab.drive("two").join("family");
    write(&outside.join("photo.jpg"), b"mine");
    create_folder_link(&outside, &copy.folder.join("attachments").join("family")).unwrap();
    create_folder_link(&lab.library(), &copy.folder.join("library")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.join("photo.jpg"), copy.folder.join("photo.jpg")).unwrap();
    let before = library_contents(&lab.places.standard);

    lab.places.delete_old_copy(&copy.id).unwrap();
    assert!(path_is_free(&copy.folder));
    assert_eq!(fs::read(outside.join("photo.jpg")).unwrap(), b"mine");
    assert_eq!(library_contents(&lab.places.standard), before);
}

#[test]
fn an_old_copy_with_another_name_or_marker_is_not_deleted() {
    let (lab, copy) = lab_with_old_copy();
    let renamed = OldCopy {
        folder: copy.folder.with_file_name("holiday"),
        ..copy.clone()
    };
    fs::rename(&copy.folder, &renamed.folder).unwrap();
    let mut state = lab.state();
    state.old_copies = vec![renamed.clone()];
    lab.places.write_state(&state).unwrap();
    assert_not_deleted(&lab, &renamed);
    assert!(has_library(&renamed.folder));

    for (id, role) in [
        ("fedcba9876543210", MarkerRole::OldCopy),
        (copy.id.as_str(), MarkerRole::Library),
    ] {
        let (lab, _) = lab_with_old_copy();
        let copy = lab.state().old_copies[0].clone();
        let id = if id == "fedcba9876543210" {
            id
        } else {
            &copy.id
        };
        write_marker(&copy.folder, id, role).unwrap();
        assert_not_deleted(&lab, &copy);
        fs::remove_file(copy.folder.join(MARKER_FILE_NAME)).unwrap();
        assert_not_deleted(&lab, &copy);
        assert!(has_library(&copy.folder));
    }
}

#[test]
fn an_old_copy_path_that_is_a_link_or_the_folder_in_use_is_not_deleted() {
    let (lab, copy) = lab_with_old_copy();
    let elsewhere = lab.drive("two").join("elsewhere");
    fs::rename(&copy.folder, &elsewhere).unwrap();
    create_folder_link(&elsewhere, &copy.folder).unwrap();
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&elsewhere));

    let (lab, copy) = lab_with_old_copy();
    let in_use = lab.library();
    let mut state = lab.state();
    state.old_copies[0].folder = in_use.clone();
    state.old_copies[0].id = copy.id.clone();
    lab.places.write_state(&state).unwrap();
    assert_not_deleted(&lab, &copy);
    write_marker(&in_use, &copy.id, MarkerRole::OldCopy).unwrap();
    assert_not_deleted(&lab, &copy);
    let named = in_use.with_file_name(format!("Mindwtr{}", old_copy_suffix(&copy.id)));
    fs::rename(&in_use, &named).unwrap();
    state.old_copies[0].folder = named.clone();
    state.current = Some(FolderRecord {
        id: copy.id.clone(),
        folder: named.clone(),
    });
    lab.places.write_state(&state).unwrap();
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&named));
}

#[test]
fn an_old_copy_stays_while_the_library_is_damaged() {
    let (lab, copy) = lab_with_old_copy();
    fs::write(lab.library().join(DB_FILE_NAME), b"broken").unwrap();
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&copy.folder));
}

#[test]
fn an_old_copy_stays_while_the_folder_link_is_missing() {
    let (lab, copy) = lab_with_old_copy();
    remove_folder_link(&lab.places.standard).unwrap();
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&copy.folder));
}

#[test]
fn a_library_in_use_that_is_also_listed_as_an_old_copy_is_not_deleted() {
    let (lab, copy) = lab_with_old_copy();
    let named = lab
        .library()
        .with_file_name(format!("Mindwtr{}", old_copy_suffix(&copy.id)));
    fs::rename(lab.library(), &named).unwrap();
    remove_folder_link(&lab.places.standard).unwrap();
    create_folder_link(&named, &lab.places.standard).unwrap();
    let mut state = lab.state();
    let current = state.current.as_mut().unwrap();
    current.folder = named.clone();
    state.old_copies[0] = OldCopy {
        folder: named.clone(),
        library_id: Some(current.id.clone()),
        ..copy.clone()
    };
    lab.places.write_state(&state).unwrap();
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&named));
}

#[test]
fn an_old_copy_stays_while_the_library_is_not_reachable() {
    let (lab, copy) = lab_with_old_copy();
    fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
    assert_not_deleted(&lab, &copy);
    assert!(has_library(&copy.folder));
}

#[test]
fn an_old_copy_stays_while_a_move_is_requested() {
    let (lab, copy) = lab_with_old_copy();
    lab.request(Some(&lab.drive("two")));
    assert_eq!(
        lab.places.delete_old_copy(&copy.id),
        Err(MoveError::AlreadyPending)
    );
}

#[cfg(unix)]
#[test]
fn only_the_owner_can_read_the_new_folder() {
    use std::os::unix::fs::PermissionsExt;

    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    lab.run().unwrap();
    let mode = fs::metadata(lab.library()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
}

pub(super) fn moved_lab() -> (Lab, PathBuf) {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    lab.run().unwrap();
    let folder = lab.library();
    (lab, folder)
}

#[test]
fn a_library_is_described_by_its_live_tasks_and_newest_change() {
    let lab = Lab::new();
    let connection = Connection::open(lab.places.standard.join(DB_FILE_NAME)).unwrap();
    connection
        .execute_batch(
            "INSERT INTO projects(id, updatedAt) VALUES ('p1', '2026-12-20T08:00:00.000Z');
             UPDATE tasks SET deletedAt = '2026-12-05T08:00:00.000Z' WHERE id = 'task-1';
             UPDATE tasks SET purgedAt = '2026-12-05T08:00:00.000Z' WHERE id = 'task-2';",
        )
        .unwrap();
    drop(connection);
    let summary = describe_library(&lab.places.standard).unwrap();
    assert_eq!((summary.tasks, summary.projects), (45, 1));
    assert_eq!(
        summary.last_change.as_deref(),
        Some("2026-12-20T08:00:00.000Z")
    );
    assert!(!summary.is_empty);
}

#[test]
fn a_library_with_only_deleted_tasks_is_not_called_empty() {
    let lab = Lab::new();
    let folder = lab.drive("two").join("other");
    make_database(&folder.join(DB_FILE_NAME), 0);
    assert!(describe_library(&folder).unwrap().is_empty);
    Connection::open(folder.join(DB_FILE_NAME))
        .unwrap()
        .execute("INSERT INTO tasks(id, purgedAt) VALUES ('gone', 'x')", [])
        .unwrap();
    let summary = describe_library(&folder).unwrap();
    assert_eq!(summary.tasks, 0);
    assert!(!summary.is_empty);
}

#[test]
fn the_choice_after_a_crash_offers_only_what_can_work() {
    for step in [
        "Copying",
        "SwitchRecorded",
        "SourceSetAside",
        "LibraryPlaced",
    ] {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        crash_at(&lab, step, cfg!(windows));
        assert_eq!(
            lab.places.choice_after_crash().unwrap(),
            ChoiceAfterCrash::FinishOrGoBack,
            "{step}"
        );
    }
    for step in ["SourceSetAside", "LibraryPlaced"] {
        let lab = Lab::new();
        lab.prepare(Journey::ToFolder);
        crash_at(&lab, step, cfg!(windows));
        meddle(&lab, Meddling::Deleted);
        assert_eq!(
            lab.places.choice_after_crash().unwrap(),
            ChoiceAfterCrash::FinishOnly,
            "{step}"
        );
        fs::rename(lab.drive("one"), lab.root.join("unplugged")).unwrap();
        assert_eq!(
            lab.places.choice_after_crash().unwrap(),
            ChoiceAfterCrash::ConnectDrive,
            "{step}"
        );
    }
}

#[test]
fn a_busy_old_copy_after_a_crash_asks_to_close_the_other_program() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    crash_at(&lab, "SourceSetAside", cfg!(windows));
    let (plan, _) = lab.places.plan(&lab.state()).unwrap();
    let writer = Connection::open(plan.aside().join(DB_FILE_NAME)).unwrap();
    writer
        .execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;")
        .unwrap();
    assert_eq!(
        lab.places.choice_after_crash().unwrap(),
        ChoiceAfterCrash::CloseOtherProgram
    );
}

#[test]
fn a_folder_with_the_same_id_is_found_again_under_a_new_path() {
    for choose_parent in [false, true] {
        let (lab, folder) = moved_lab();
        let before = library_contents(&folder);
        fs::rename(lab.drive("one"), lab.root.join("drives").join("new-letter")).unwrap();
        let found = lab.drive("new-letter").join("Mindwtr");
        let chosen = if choose_parent {
            lab.drive("new-letter")
        } else {
            found.clone()
        };
        lab.places.use_found_folder(&chosen).unwrap();
        assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
        assert_eq!(lab.library(), found);
        assert_eq!(library_contents(&lab.places.standard), before);
        assert_eq!(lab.leftovers(), Vec::<PathBuf>::new());
    }
}

#[test]
fn a_folder_with_another_id_or_a_damaged_library_is_not_accepted() {
    let (lab, folder) = moved_lab();
    let state = lab.state();
    let other = lab.drive("two").join("Mindwtr");
    make_library(&other);
    let refused = Err(MoveError::NotTheMissingFolder);
    assert_eq!(lab.places.use_found_folder(&other), refused);
    write_marker(&other, "fedcba9876543210", MarkerRole::Library).unwrap();
    assert_eq!(lab.places.use_found_folder(&other), refused);
    write_marker(
        &other,
        &state.current.as_ref().unwrap().id,
        MarkerRole::OldCopy,
    )
    .unwrap();
    assert_eq!(lab.places.use_found_folder(&other), refused);
    write_marker(
        &other,
        &state.current.as_ref().unwrap().id,
        MarkerRole::Library,
    )
    .unwrap();
    for suffix in DATABASE_COMPANION_SUFFIXES {
        let _ = fs::remove_file(other.join(format!("{DB_FILE_NAME}{suffix}")));
    }
    fs::write(other.join(DB_FILE_NAME), b"broken").unwrap();
    assert_eq!(
        lab.places.use_found_folder(&other),
        Err(MoveError::SourceDamaged)
    );
    assert_eq!(lab.state(), state);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.library(), folder);
}

#[test]
fn a_real_library_at_the_standard_path_is_never_replaced_by_a_found_folder() {
    let (lab, folder) = moved_lab();
    remove_folder_link(&lab.places.standard).unwrap();
    make_library(&lab.places.standard);
    let before = exact_contents(&lab.places.standard);
    assert_eq!(
        lab.places.use_found_folder(&folder),
        Err(MoveError::StandardFolderHasLibrary(
            lab.places.standard.clone()
        ))
    );
    assert_eq!(exact_contents(&lab.places.standard), before);
}

#[test]
fn cancel_works_while_the_copy_is_checked() {
    let lab = Lab::new();
    lab.prepare(Journey::ToFolder);
    let before = exact_contents(&lab.places.standard);
    let result = lab.places.run_move(&lab.rules(), &mut |event| match event {
        Event::Checking => Err(MoveError::Cancelled),
        _ => Ok(()),
    });
    assert_eq!(result, Err(MoveError::Cancelled));
    assert_eq!(exact_contents(&lab.places.standard), before);
    assert_eq!(lab.places.check_at_startup(), StartupCheck::Ready);
    assert_eq!(lab.leftovers(), Vec::<PathBuf>::new());
}
