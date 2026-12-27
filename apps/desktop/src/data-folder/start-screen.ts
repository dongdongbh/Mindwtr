export type SyncKind = 'off' | 'on' | 'icloud';

export type Problem = { reason: string; detail: string | null };

export type LibrarySummary = {
    folder: string;
    tasks: number;
    projects: number;
    lastChange: string | null;
    isEmpty: boolean;
};

export type StartView =
    | { state: 'copying'; path: string; done: number; total: number }
    | { state: 'checking' | 'switching' | 'finishOrGoBack' | 'finishOnly'; path: string }
    | { state: 'connectForMove'; old: string; new: string }
    | { state: 'closeOtherProgram' | 'mustFinish' | 'recordUnreadable' }
    | { state: 'notMoved'; path: string; problem: Problem }
    | { state: 'folderMissing' | 'wrongFolder'; path: string }
    | { state: 'databaseMissing'; path: string; saved: { tasks: number; lastChange: string | null } | null }
    | { state: 'linkTargetMissing'; link: string; target: string }
    | { state: 'twoLibraries'; standard: LibrarySummary; movedPath: string; moved: LibrarySummary | null }
    | { state: 'keptCopy'; path: string; summary: LibrarySummary | null; canOpen: boolean }
    | { state: 'trouble'; problem: Problem };

export type StartScreen = StartView & {
    oldLibrary: (LibrarySummary & { id: string }) | null;
    sync: SyncKind;
    canChangeLibrary: boolean;
    problemWithChoice: Problem | null;
};

export type StartChoice =
    | { action: 'lookAgain' | 'finishMove' | 'keepOldFolder' | 'startEmpty' | 'restoreSavedCopy' }
    | { action: 'useStandardLibrary' | 'useMovedLibrary' | 'open' }
    | { action: 'startWithOldCopy'; id: string }
    | { action: 'openKeptCopy'; path: string };

export type StartActions = {
    choose: (choice: StartChoice) => void;
    findFolder: () => void;
    cancel: () => void;
};
