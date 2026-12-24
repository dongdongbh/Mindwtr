import { runAfterTaskEditExit } from '../components/Task/task-edit-session';
import { raceCloseFlush, type CloseFlushRaceOptions } from './close-flush-race';

const SAVE_TIMEOUT_MS = 10_000;
const SLOW_SAVE_REVEAL_MS = 2_000;

type QuitRequestOptions = Pick<CloseFlushRaceOptions, 'flush' | 'reportError'> & {
    confirmUnsavedQuit: () => Promise<boolean>;
    hasUnsavedChanges: () => boolean;
    logStep: (step: string) => void;
    quit: () => Promise<void>;
    showMainWindow: () => Promise<void>;
};

let quitInProgress: Promise<void> | null = null;

export function requestQuit(options: QuitRequestOptions): Promise<void> {
    return new Promise((resolve, reject) => {
        let editorDecided = false;
        runAfterTaskEditExit(() => {
            editorDecided = true;
            quitInProgress ??= quitAfterSaves(options).finally(() => {
                quitInProgress = null;
            });
            quitInProgress.then(resolve, reject);
        });
        if (!editorDecided) void options.showMainWindow();
    });
}

async function quitAfterSaves({
    confirmUnsavedQuit,
    flush,
    hasUnsavedChanges,
    logStep,
    quit,
    reportError,
    showMainWindow,
}: QuitRequestOptions): Promise<void> {
    const slowSaveTimer = setTimeout(() => void showMainWindow(), SLOW_SAVE_REVEAL_MS);
    const { timedOut } = await raceCloseFlush({ flush, logStep, reportError, timeoutMs: SAVE_TIMEOUT_MS });
    clearTimeout(slowSaveTimer);
    if (timedOut || hasUnsavedChanges()) {
        await showMainWindow();
        if (!await confirmUnsavedQuit()) {
            logStep('user kept the app open with unsaved changes');
            return;
        }
        logStep('user chose to quit with unsaved changes');
    }
    await quit();
}
