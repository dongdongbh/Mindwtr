export type DesktopVisibilitySyncAction = 'focus' | 'blur' | null;


export function logDesktopAutoSyncTrace(
    message: string,
    extra: Record<string, string> | undefined,
    visibility: DocumentVisibilityState,
    writeLog: (message: string, context: { scope: string; force?: boolean; extra?: Record<string, string> }) => unknown,
    force?: boolean,
): void {
    let fields: string[] | undefined;
    if (message === 'Desktop auto sync lifecycle') {
        fields = ['phase', 'runtimeActive'];
    } else if (message === 'Auto sync periodic scheduled') {
        fields = ['delayMs'];
    } else if (message === 'Auto sync periodic fired') {
        fields = ['delayMs', 'latenessMs', 'runtimeActive', 'editorPause', 'outcome'];
    } else if (extra?.source === 'periodic') {
        if (message === 'Auto sync run start') fields = ['source', 'minIntervalMs'];
        if (message === 'Auto sync run complete') fields = ['source', 'success'];
        if (message === 'Auto sync run skipped') fields = ['source', 'reason'];
        if (message === 'Auto sync throttled') fields = ['source', 'waitMs', 'minIntervalMs'];
        if (message === 'Auto sync skipped during failure cooldown') fields = ['source', 'waitMs'];
    }
    if (!fields) {
        void writeLog(message, force ? { scope: 'sync', force, extra } : { scope: 'sync', extra });
        return;
    }

    if (message === 'Auto sync run complete' && extra?.error) {
        void writeLog(message, { scope: 'sync', extra });
    }
    const receipt: Record<string, string> = {
        releaseCheck: message === 'Auto sync periodic fired' ? 'v1.4.2/hidden-window-timers' : 'v1.3.7/windowless-sync',
        documentVisibility: visibility,
    };
    for (const field of fields) {
        if (extra?.[field] !== undefined) receipt[field] = extra[field];
    }
    void writeLog(message, { scope: 'sync', force: true, extra: receipt });
}

export const FIRST_SYNC_WAIT_MS = 60_000;
const SYNC_STOPPED_BEFORE_MERGING = new Set(['requeued', 'fileSyncLockBusy', 'remoteFenceBusy']);

export function syncTriedToMerge(result: { skipped?: string }): boolean {
    return !SYNC_STOPPED_BEFORE_MERGING.has(result.skipped ?? '');
}

export async function waitForFirstSync(canSync: () => Promise<boolean>, firstSyncEnded: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeLimit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FIRST_SYNC_WAIT_MS);
    });
    const syncAnswer = canSync().then(
        (syncs) => (syncs ? firstSyncEnded : undefined),
        () => undefined,
    );
    await Promise.race([syncAnswer, timeLimit]);
    clearTimeout(timer);
}

export function isDesktopSyncRuntimeActive(isAppActive: boolean): boolean {
    return isAppActive;
}

export function resolveVisibilitySyncAction(
    visibilityState: DocumentVisibilityState
): DesktopVisibilitySyncAction {
    if (visibilityState === 'visible') return 'focus';
    if (visibilityState === 'hidden') return 'blur';
    return null;
}

export function shouldHandleDesktopManualSyncShortcut({
    isEditableTarget,
    isShortcut,
}: {
    isEditableTarget: boolean;
    isShortcut: boolean;
}): boolean {
    return isShortcut && !isEditableTarget;
}
