use super::start::{find_saved_copy, LinkRepair, SavedCopy};
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const CLOSING_PROGRAM_GRACE: Duration = Duration::from_secs(10);
const CLOSING_PROGRAM_POLL: Duration = Duration::from_millis(250);
const LOCK_FILE_NAME: &str = "data-folder.lock";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncKind {
    Off,
    On,
    Icloud,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Problem {
    pub(crate) reason: &'static str,
    pub(crate) detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OldLibrary {
    pub(crate) id: String,
    #[serde(flatten)]
    pub(crate) summary: LibrarySummary,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum View {
    Copying {
        path: PathBuf,
        done: u64,
        total: u64,
    },
    Checking {
        path: PathBuf,
    },
    Switching {
        path: PathBuf,
    },
    FinishOrGoBack {
        path: PathBuf,
    },
    FinishOnly {
        path: PathBuf,
    },
    ConnectForMove {
        old: PathBuf,
        new: PathBuf,
    },
    CloseOtherProgram,
    MustFinish,
    NotMoved {
        path: PathBuf,
        problem: Problem,
    },
    FolderMissing {
        path: PathBuf,
    },
    WrongFolder {
        path: PathBuf,
    },
    DatabaseMissing {
        path: PathBuf,
        saved: Option<SavedCopy>,
    },
    LinkTargetMissing {
        link: PathBuf,
        target: PathBuf,
    },
    RecordUnreadable,
    TwoLibraries {
        standard: LibrarySummary,
        moved_path: PathBuf,
        moved: Option<LibrarySummary>,
    },
    KeptCopy {
        path: PathBuf,
        summary: Option<LibrarySummary>,
        can_open: bool,
    },
    Trouble {
        problem: Problem,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Screen {
    #[serde(flatten)]
    pub(crate) view: View,
    pub(crate) old_library: Option<OldLibrary>,
    pub(crate) sync: SyncKind,
    pub(crate) can_change_library: bool,
    pub(crate) problem_with_choice: Option<Problem>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Next {
    Open,
    Move,
    Show(View),
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum Choice {
    LookAgain,
    FinishMove,
    KeepOldFolder,
    #[serde(skip)]
    UseFolder {
        path: PathBuf,
    },
    StartWithOldCopy {
        id: String,
    },
    StartEmpty,
    RestoreSavedCopy,
    UseStandardLibrary,
    UseMovedLibrary,
    OpenKeptCopy {
        path: PathBuf,
    },
    Open,
}

pub(crate) struct Session {
    pub(crate) places: Places,
    pub(crate) rules: TargetRules,
    pub(crate) sync: SyncKind,
    stopped_request: Mutex<Option<DataFolderState>>,
}

impl SyncKind {
    fn can_change_library(self) -> bool {
        self != Self::Icloud
    }
}

impl MoveError {
    pub(crate) fn problem(&self) -> Problem {
        let (reason, detail) = match self {
            Self::InUse => ("inUse", None),
            Self::SourceChanged => ("sourceChanged", None),
            Self::SourceDamaged | Self::SourceHasNoLibrary => ("sourceDamaged", None),
            Self::SourceHasLink => ("sourceHasLink", None),
            Self::CopyDiffers => ("copyDiffers", None),
            Self::NotTheMissingFolder => ("notTheMissingFolder", None),
            Self::OldCopyNotConnected => ("oldCopyNotConnected", None),
            Self::Refused(Refusal::AlreadyHasLibrary) => ("alreadyHasLibrary", None),
            Self::Refused(refusal) => (refusal.reason(), None),
            Self::StandardFolderHasLibrary(folder) => (
                "standardFolderHasLibrary",
                Some(folder.to_string_lossy().into_owned()),
            ),
            Self::Io(detail) => ("other", Some(detail.clone())),
            _ => ("other", None),
        };
        Problem { reason, detail }
    }
}

pub(crate) fn lock_session(config_dir: &Path) -> io::Result<Option<File>> {
    use fs2::FileExt;
    fs::create_dir_all(config_dir)?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(config_dir.join(LOCK_FILE_NAME))?;
    match file.try_lock_exclusive() {
        Ok(()) => Ok(Some(file)),
        Err(error) if error.kind() == fs2::lock_contended_error().kind() => Ok(None),
        Err(error) => Err(error),
    }
}

impl Choice {
    fn changes_library(&self) -> bool {
        matches!(
            self,
            Self::StartWithOldCopy { .. }
                | Self::StartEmpty
                | Self::UseStandardLibrary
                | Self::UseMovedLibrary
                | Self::OpenKeptCopy { .. }
        )
    }

    fn outcome(&self) -> Option<&'static str> {
        match self {
            Self::LookAgain | Self::FinishMove | Self::Open => None,
            Self::KeepOldFolder => Some("old-folder-kept"),
            Self::UseFolder { .. } => Some("folder-found"),
            Self::StartWithOldCopy { .. } => Some("old-copy-opened"),
            Self::StartEmpty => Some("empty-started"),
            Self::RestoreSavedCopy => Some("saved-copy-restored"),
            Self::UseStandardLibrary => Some("standard-library-chosen"),
            Self::UseMovedLibrary => Some("moved-library-chosen"),
            Self::OpenKeptCopy { .. } => Some("kept-copy-opened"),
        }
    }
}

impl View {
    pub(crate) fn waits_for_folder(&self) -> bool {
        matches!(
            self,
            Self::FolderMissing { .. }
                | Self::WrongFolder { .. }
                | Self::DatabaseMissing { .. }
                | Self::LinkTargetMissing { .. }
                | Self::ConnectForMove { .. }
        )
    }

    pub(crate) fn is_moving(&self) -> bool {
        matches!(
            self,
            Self::Copying { .. } | Self::Checking { .. } | Self::Switching { .. }
        )
    }
}

impl Session {
    fn report(&self, outcome: &str) {
        if let Err(error) = self.places.record_report(outcome) {
            log::warn!("The outcome could not be kept: {}", error.problem().reason);
        }
    }

    pub(crate) fn new(places: Places, rules: TargetRules, sync: SyncKind) -> Self {
        Self {
            places,
            rules,
            sync,
            stopped_request: Mutex::new(None),
        }
    }

    pub(crate) fn next(&self) -> Next {
        self.look().unwrap_or_else(|error| {
            Next::Show(match error {
                MoveError::InUse => View::CloseOtherProgram,
                error => View::Trouble {
                    problem: error.problem(),
                },
            })
        })
    }

    fn look(&self) -> Result<Next, MoveError> {
        let places = &self.places;
        for _ in 0..4 {
            let view = match places.check_at_startup() {
                StartupCheck::Ready => return Ok(Next::Open),
                StartupCheck::MoveRequested => return Ok(Next::Move),
                StartupCheck::MoveInterrupted => return self.look_after_crash(),
                StartupCheck::PlacementInterrupted => {
                    places.resume_placement()?;
                    continue;
                }
                StartupCheck::FolderMissing(target) => {
                    if places.read_state()?.current.is_none() {
                        View::LinkTargetMissing {
                            link: places.standard.clone(),
                            target,
                        }
                    } else if places.adopt_link_with_same_id()? {
                        continue;
                    } else {
                        View::FolderMissing { path: target }
                    }
                }
                StartupCheck::WrongFolder(path) => View::WrongFolder { path },
                StartupCheck::LibraryMissing(path) => View::DatabaseMissing {
                    saved: find_saved_copy(&path),
                    path,
                },
                StartupCheck::LinkReplaced(_) => match places.repair_link()? {
                    LinkRepair::Repaired => {
                        self.report("link-repaired");
                        continue;
                    }
                    LinkRepair::TwoLibraries { standard, moved } => View::TwoLibraries {
                        standard: describe_library(&standard)?,
                        moved: describe_library(&moved).ok(),
                        moved_path: moved,
                    },
                },
                StartupCheck::LeftFolderBack(_) if !self.sync.can_change_library() => {
                    return Ok(Next::Open)
                }
                StartupCheck::LeftFolderBack(left) => {
                    let in_use = describe_library(&places.library_folder(&places.read_state()?));
                    match (in_use, describe_library(&left.folder)) {
                        (Ok(standard), Ok(moved)) => View::TwoLibraries {
                            standard,
                            moved: Some(moved),
                            moved_path: left.folder,
                        },
                        (Err(_), _) | (_, Err(MoveError::InUse)) => return Ok(Next::Open),
                        _ => {
                            places.keep_folder_in_use()?;
                            continue;
                        }
                    }
                }
                StartupCheck::StateUnreadable => {
                    if places.rebuild_state()? {
                        continue;
                    }
                    View::RecordUnreadable
                }
            };
            return Ok(Next::Show(view));
        }
        Err(MoveError::NoCompleteLibrary)
    }

    fn look_after_crash(&self) -> Result<Next, MoveError> {
        let (plan, _) = self.places.plan(&self.places.read_state()?)?;
        Ok(Next::Show(match self.places.choice_after_crash()? {
            ChoiceAfterCrash::FinishOrGoBack => View::FinishOrGoBack {
                path: plan.destination,
            },
            ChoiceAfterCrash::FinishOnly => View::FinishOnly {
                path: plan.destination,
            },
            ChoiceAfterCrash::CloseOtherProgram => View::CloseOtherProgram,
            ChoiceAfterCrash::ConnectDrive => View::ConnectForMove {
                old: plan.source,
                new: plan.destination,
            },
        }))
    }

    pub(crate) fn screen(&self, view: View, problem_with_choice: Option<Problem>) -> Screen {
        let can_start_without = matches!(
            view,
            View::FolderMissing { .. }
                | View::WrongFolder { .. }
                | View::DatabaseMissing { .. }
                | View::ConnectForMove { .. }
                | View::RecordUnreadable
        );
        let old_library = (can_start_without && self.sync.can_change_library())
            .then(|| self.places.newest_old_copy().ok().flatten())
            .flatten()
            .map(|(id, summary)| OldLibrary { id, summary });
        Screen {
            view,
            old_library,
            sync: self.sync,
            can_change_library: self.sync.can_change_library(),
            problem_with_choice,
        }
    }

    pub(crate) fn choose(
        &self,
        choice: &Choice,
        cancelled: &AtomicBool,
        show: &mut dyn FnMut(View),
    ) -> Result<Next, MoveError> {
        let places = &self.places;
        if choice.changes_library() && !self.sync.can_change_library() {
            return Err(MoveError::AnotherLibraryInPlace);
        }
        match choice {
            Choice::LookAgain => return Ok(self.next()),
            Choice::FinishMove => {
                let stopped = self
                    .stopped_request
                    .lock()
                    .ok()
                    .and_then(|mut stopped| stopped.take());
                if let Some(stopped) = stopped {
                    places.request_again(&stopped)?;
                }
                return Ok(self.run_move(cancelled, show));
            }
            Choice::UseFolder { path } => {
                places.use_found_folder(path)?;
            }
            Choice::KeepOldFolder => match places.cancel_move() {
                Err(MoveError::NewFolderInUse) => return Ok(Next::Show(View::MustFinish)),
                result => result?,
            },
            Choice::StartWithOldCopy { id } => places.start_with_old_copy(id)?,
            Choice::StartEmpty => places.start_empty()?,
            Choice::RestoreSavedCopy => places.restore_saved_copy()?,
            Choice::UseStandardLibrary => places.choose_standard_library()?,
            Choice::UseMovedLibrary => places.choose_moved_library()?,
            Choice::OpenKeptCopy { path } => places.open_kept_copy(path)?,
            Choice::Open => {}
        }
        if let Some(outcome) = choice.outcome() {
            self.report(outcome);
        }
        Ok(self.next())
    }

    pub(crate) fn run_move(&self, cancelled: &AtomicBool, show: &mut dyn FnMut(View)) -> Next {
        self.move_and_report(cancelled, show)
            .unwrap_or_else(|error| {
                Next::Show(match error {
                    MoveError::InUse => View::CloseOtherProgram,
                    error => View::Trouble {
                        problem: error.problem(),
                    },
                })
            })
    }

    fn move_and_report(
        &self,
        cancelled: &AtomicBool,
        show: &mut dyn FnMut(View),
    ) -> Result<Next, MoveError> {
        let places = &self.places;
        let before = places.read_state()?;
        let (plan, _) = places.plan(&before)?;
        let path = plan.destination;
        let started = Instant::now();
        let result = loop {
            let result = places.run_move(&self.rules, &mut |event| {
                match event {
                    Event::Bytes { done, total } => show(View::Copying {
                        path: path.clone(),
                        done,
                        total,
                    }),
                    Event::Checking => show(View::Checking { path: path.clone() }),
                    Event::Reached(Step::CopyChecked) => {
                        show(View::Switching { path: path.clone() })
                    }
                    Event::Reached(_) => {}
                }
                let may_stop = !matches!(event, Event::Reached(step) if step.is_after_check());
                if may_stop && cancelled.load(Ordering::SeqCst) {
                    return Err(MoveError::Cancelled);
                }
                Ok(())
            });
            let is_closing = result == Err(MoveError::InUse)
                && started.elapsed() < CLOSING_PROGRAM_GRACE
                && !cancelled.load(Ordering::SeqCst);
            if !is_closing {
                break result;
            }
            places.request_again(&before)?;
            std::thread::sleep(CLOSING_PROGRAM_POLL);
        };
        self.report(match &result {
            Ok(()) => "moved",
            Err(MoveError::Cancelled) => "cancelled",
            Err(error) => error.problem().reason,
        });
        let after = places.read_state()?;
        match result {
            Ok(()) => Ok(after
                .kept_copies
                .iter()
                .find(|kept| !before.kept_copies.contains(kept) && !path_is_free(kept))
                .map_or(Next::Open, |kept| Next::Show(self.kept_copy(kept)))),
            Err(MoveError::Cancelled) => Ok(self.next()),
            Err(error) if after.pending.is_none() => {
                if error == MoveError::InUse {
                    if let Ok(mut stopped) = self.stopped_request.lock() {
                        *stopped = Some(before.clone());
                    }
                }
                Ok(Next::Show(View::NotMoved {
                    path: places.library_folder(&after),
                    problem: error.problem(),
                }))
            }
            Err(error) => {
                log::warn!(
                    "The move of the data folder stopped: {}",
                    error.problem().reason
                );
                Ok(self.next())
            }
        }
    }

    fn kept_copy(&self, path: &Path) -> View {
        let summary = describe_library(path).ok();
        let current_is_empty =
            describe_library(&self.places.standard).is_ok_and(|current| current.is_empty);
        View::KeptCopy {
            path: path.to_path_buf(),
            can_open: self.sync.can_change_library()
                && current_is_empty
                && summary.as_ref().is_some_and(|kept| !kept.is_empty),
            summary,
        }
    }
}

#[cfg(test)]
#[path = "data_folder_session_tests.rs"]
mod tests;
