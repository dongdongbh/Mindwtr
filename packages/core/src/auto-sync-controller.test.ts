import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAttachmentUploadGiveUps, recordHeldUploads } from './attachment-upload-refusal';
import { createAutoSyncController } from './auto-sync-controller';
import { NativeAttachmentCleanupUnconfirmedError } from './native-attachment-cleanup';

const createManualScheduler = (startMs = 0) => {
    let nowMs = startMs;
    let nextId = 1;
    const timers = new Map<number, { runAt: number; callback: () => void }>();

    const setTimer = ((callback: TimerHandler, delay?: number) => {
        const id = nextId;
        nextId += 1;
        timers.set(id, {
            runAt: nowMs + Math.max(0, Number(delay ?? 0)),
            callback: () => {
                if (typeof callback === 'function') {
                    callback();
                }
            },
        });
        return id as unknown as ReturnType<typeof setTimeout>;
    }) as unknown as typeof setTimeout;

    const clearTimer = ((timerId: ReturnType<typeof setTimeout>) => {
        timers.delete(Number(timerId));
    }) as unknown as typeof clearTimeout;

    const advanceBy = async (ms: number) => {
        nowMs += ms;
        while (true) {
            const nextTimer = Array.from(timers.entries())
                .filter(([, timer]) => timer.runAt <= nowMs)
                .sort((left, right) => left[1].runAt - right[1].runAt || left[0] - right[0])[0];
            if (!nextTimer) break;
            timers.delete(nextTimer[0]);
            nextTimer[1].callback();
            await Promise.resolve();
            await Promise.resolve();
        }
    };

    return {
        now: () => nowMs,
        setNow: (next: number) => {
            nowMs = next;
        },
        setTimer,
        clearTimer,
        advanceBy,
        getTimerCount: () => timers.size,
    };
};

const waitForAssertion = async (assertion: () => void, maxAttempts = 200): Promise<void> => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
            assertion();
            return;
        } catch (error) {
            lastError = error;
            await Promise.resolve();
        }
    }
    throw lastError ?? new Error('Timed out waiting for expectation');
};


const settle = async (times = 40) => {
    for (let index = 0; index < times; index += 1) {
        await Promise.resolve();
    }
};

describe('createAutoSyncController', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('queues a follow-up sync while the current cycle is still running', async () => {
        const performSync = vi.fn(async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return { success: true };
        });
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            minIntervalMs: 0,
            periodicSyncIntervalMs: null,
        });

        const first = controller.requestSync();
        const second = controller.requestSync();

        await Promise.all([first, second]);
        await new Promise((resolve) => setTimeout(resolve, 40));

        expect(performSync).toHaveBeenCalledTimes(2);
    });

    it('throttles repeated sync requests until the minimum interval elapses', async () => {
        const scheduler = createManualScheduler(10_000);

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            periodicSyncIntervalMs: null,
        });

        await controller.requestSync();
        expect(performSync).toHaveBeenCalledTimes(1);

        scheduler.setNow(11_000);
        await controller.requestSync();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(4_000);

        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });
    });

    it('debounces repeated data changes before syncing', async () => {
        const scheduler = createManualScheduler();

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            periodicSyncIntervalMs: null,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(1_999);
        expect(performSync).not.toHaveBeenCalled();

        controller.handleDataChange();
        await scheduler.advanceBy(4_999);
        expect(performSync).not.toHaveBeenCalled();

        await scheduler.advanceBy(1);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });
    });

    it('backs off automatic retries after a failed sync without blocking manual sync', async () => {
        const scheduler = createManualScheduler();
        const logInfo = vi.fn();

        const performSync = vi.fn(async () => ({
            success: false,
            error: 'WebDAV error: 503 Service Unavailable',
        }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            autoFailureCooldownMs: 60_000,
            periodicSyncIntervalMs: null,
            logInfo,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await Promise.resolve();

        expect(performSync).toHaveBeenCalledTimes(1);
        expect(logInfo).toHaveBeenCalledWith(
            'Auto sync skipped during failure cooldown',
            expect.objectContaining({ source: 'data-change' })
        );

        await controller.requestSync(0);

        expect(performSync).toHaveBeenCalledTimes(2);
    });

    it('waits exactly as long as CloudKit asked before retrying (#948)', async () => {
        const scheduler = createManualScheduler();


        const performSync = vi.fn(async () => ({
            success: false,
            error: 'CloudKit error: Request Rate Limited [retryAfter=180]',
        }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            autoFailureCooldownMs: 60_000,
            periodicSyncIntervalMs: null,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });


        await scheduler.advanceBy(179_999);
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });

        controller.dispose();
    });

    it('rearms the automatic retry when consecutive failures grow the cooldown (#948)', async () => {
        const scheduler = createManualScheduler();
        const performSync = vi.fn(async () => ({
            success: false,
            error: 'CloudKit error: Request Rate Limited [retryAfter=10]',
        }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: 0,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        await scheduler.advanceBy(10_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });


        await scheduler.advanceBy(19_999);
        expect(performSync).toHaveBeenCalledTimes(2);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(3);
        });

        controller.dispose();
    });

    it('keeps counting throttled failures when a run in between only waited out the upload backoff (#1667)', async () => {
        const scheduler = createManualScheduler();
        const logInfo = vi.fn();
        const performSync = vi.fn()
            .mockResolvedValueOnce({ success: false, error: 'CloudKit error: Request Rate Limited [retryAfter=10]' })
            .mockResolvedValueOnce({ success: true, skipped: 'pendingRemoteWriteBackoff' })
            .mockResolvedValueOnce({ success: false, error: 'CloudKit error: Request Rate Limited [retryAfter=10]' });
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            logInfo,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: 0,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));
        await scheduler.advanceBy(10_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(3));

        const cooldowns = logInfo.mock.calls
            .filter(([message]) => message === 'Auto sync cooldown')
            .map(([, extra]) => extra);
        expect(cooldowns).toEqual([
            { cooldownMs: '10000', consecutiveFailures: '1' },
            { cooldownMs: '20000', consecutiveFailures: '2' },
        ]);
        controller.dispose();
    });

    it('cancels a pending automatic retry after a successful manual recovery (#948)', async () => {
        const scheduler = createManualScheduler();
        const performSync = vi.fn()
            .mockResolvedValueOnce({
                success: false,
                error: 'CloudKit error: Request Rate Limited [retryAfter=180]',
            })
            .mockResolvedValue({ success: true });
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: 0,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });
        expect(scheduler.getTimerCount()).toBe(1);

        await controller.requestSync(0);

        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });
        expect(scheduler.getTimerCount()).toBe(0);

        await scheduler.advanceBy(180_000);
        expect(performSync).toHaveBeenCalledTimes(2);
    });

    it('delays a queued auto follow-up when the in-flight sync enters failure cooldown', async () => {
        const scheduler = createManualScheduler();
        const logInfo = vi.fn();
        let finishSync: (result: { success: boolean; error?: string }) => void = () => undefined;
        const performSync = vi.fn(() => new Promise<{ success: boolean; error?: string }>((resolve) => {
            finishSync = resolve;
        }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            autoFailureCooldownMs: 60_000,
            periodicSyncIntervalMs: null,
            logInfo,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        controller.handleBlur();
        finishSync({ success: false, error: 'WebDAV error: 503 Service Unavailable' });
        await Promise.resolve();
        await Promise.resolve();

        expect(performSync).toHaveBeenCalledTimes(1);
        await waitForAssertion(() => {
            expect(logInfo).toHaveBeenCalledWith(
                'Auto sync skipped during failure cooldown',
                expect.objectContaining({ source: 'blur' })
            );
        });

        await scheduler.advanceBy(59_999);
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });
    });

    it('pauses focus and blur syncs while edits are active without blocking save-driven sync', async () => {
        const scheduler = createManualScheduler(50_000);
        let pauseWindowSync = true;

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            shouldPauseWindowSync: () => pauseWindowSync,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: null,
        });

        controller.handleBlur();
        controller.handleFocus();
        await Promise.resolve();

        expect(performSync).not.toHaveBeenCalled();

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        pauseWindowSync = false;
        controller.handleBlur();
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });
    });

    it('keeps focus sync for remote pulls but skips blur sync when there are no pending local changes', async () => {
        const scheduler = createManualScheduler(50_000);
        let pendingLocalChanges = false;

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            hasPendingLocalChanges: () => pendingLocalChanges,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: null,
        });

        controller.handleBlur();
        await settle();

        expect(performSync).not.toHaveBeenCalled();

        controller.handleFocus();
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        pendingLocalChanges = true;
        controller.handleBlur();
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });
    });

    it('dedupes duplicate focus events before they queue a follow-up sync', async () => {
        const scheduler = createManualScheduler(50_000);
        let finishSync: (result: { success: boolean }) => void = () => undefined;
        const performSync = vi.fn(() => new Promise<{ success: boolean }>((resolve) => {
            finishSync = resolve;
        }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: null,
        });

        controller.handleFocus();
        controller.handleFocus();
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        finishSync({ success: true });
        await settle();

        expect(performSync).toHaveBeenCalledTimes(1);
    });

    it('runs a periodic heartbeat while the runtime is active', async () => {
        const scheduler = createManualScheduler();
        let pauseWindowSync = false;

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            shouldPauseWindowSync: () => pauseWindowSync,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: 15 * 60 * 1000,
        });

        await scheduler.advanceBy(15 * 60 * 1000 - 1);
        expect(performSync).not.toHaveBeenCalled();

        await scheduler.advanceBy(1);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(1);
        });

        pauseWindowSync = true;
        await scheduler.advanceBy(15 * 60 * 1000);
        expect(performSync).toHaveBeenCalledTimes(1);

        pauseWindowSync = false;
        await scheduler.advanceBy(15 * 60 * 1000);
        await waitForAssertion(() => {
            expect(performSync).toHaveBeenCalledTimes(2);
        });

        controller.dispose();
    });

    it('reports periodic lateness and gate decisions without changing timer or editor reads', async () => {
        const intervalMs = 15 * 60 * 1000;
        const scheduler = createManualScheduler();
        let active = true;
        let editing = false;
        const logInfo = vi.fn();
        const editorGate = vi.fn(() => editing);
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => active,
            shouldPauseWindowSync: editorGate,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            logInfo,
        });
        expect(logInfo).toHaveBeenCalledExactlyOnceWith('Auto sync periodic scheduled', { delayMs: String(intervalMs) });
        expect(scheduler.getTimerCount()).toBe(1);

        await scheduler.advanceBy(intervalMs + 25_000);
        await settle();
        expect(logInfo).toHaveBeenCalledWith('Auto sync periodic fired', {
            delayMs: String(intervalMs), latenessMs: '25000', runtimeActive: 'true', editorPause: 'false', outcome: 'requested',
        });
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(editorGate).toHaveBeenCalledTimes(1);
        expect(scheduler.getTimerCount()).toBe(1);

        editing = true;
        editorGate.mockClear();
        await scheduler.advanceBy(intervalMs);
        await settle();
        expect(logInfo).toHaveBeenCalledWith('Auto sync periodic fired', {
            delayMs: String(intervalMs), latenessMs: '0', runtimeActive: 'true', editorPause: 'true', outcome: 'editor-paused',
        });
        expect(editorGate).toHaveBeenCalledTimes(1);
        expect(performSync).toHaveBeenCalledTimes(1);

        active = false;
        editorGate.mockClear();
        await scheduler.advanceBy(intervalMs);
        await settle();
        expect(logInfo).toHaveBeenCalledWith('Auto sync periodic fired', {
            delayMs: String(intervalMs), latenessMs: '0', runtimeActive: 'false', editorPause: 'not-checked', outcome: 'inactive',
        });
        expect(editorGate).not.toHaveBeenCalled();
        expect(performSync).toHaveBeenCalledTimes(1);

        controller.dispose();
        const receiptCount = logInfo.mock.calls.length;
        expect(scheduler.getTimerCount()).toBe(0);
        await scheduler.advanceBy(intervalMs);
        await settle();
        expect(logInfo).toHaveBeenCalledTimes(receiptCount);
        expect(performSync).toHaveBeenCalledTimes(1);
    });

    it('distinguishes a fired heartbeat rejected by the backend gate from a completed cycle', async () => {
        const scheduler = createManualScheduler();
        let backendAvailable = false;
        const logInfo = vi.fn();
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            performSync,
            canSync: async () => backendAvailable,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            logInfo,
        });
        await scheduler.advanceBy(15 * 60 * 1000);
        await settle();
        expect(logInfo).toHaveBeenCalledWith('Auto sync run skipped', { source: 'periodic', reason: 'backend-unavailable' });
        expect(logInfo.mock.calls.some(([message]) => message === 'Auto sync run start')).toBe(false);
        expect(performSync).not.toHaveBeenCalled();

        backendAvailable = true;
        await scheduler.advanceBy(15 * 60 * 1000);
        await settle();
        expect(logInfo).toHaveBeenCalledWith('Auto sync run start', { source: 'periodic', minIntervalMs: '5000' });
        expect(logInfo).toHaveBeenCalledWith('Auto sync run complete', { source: 'periodic', success: 'true', error: '' });
        expect(performSync).toHaveBeenCalledTimes(1);
        controller.dispose();
    });

    it('names the encryption state that suppressed an automatic run', async () => {


        const cases = [
            ['remote-plaintext', 'Auto sync suppressed while this device is encrypted and the remote is not'],
            ['remote-encrypted-no-key', 'Auto sync suppressed while the remote is encrypted and unreadable'],
        ] as const;

        for (const [state, message] of cases) {
            const logInfo = vi.fn();
            const performSync = vi.fn(async () => ({ success: true }));
            const controller = createAutoSyncController({
                canSync: async () => true,
                syncEncryptionSuspension: async () => state,
                performSync,
                flushPendingSave: async () => undefined,
                reportError: vi.fn(),
                isRuntimeActive: () => true,
                minIntervalMs: 0,
                periodicSyncIntervalMs: null,
                logInfo,
            });

            controller.handleBlur();
            await waitForAssertion(() => {
                expect(logInfo).toHaveBeenCalledWith(message, { source: 'blur', state });
            });
            expect(performSync).not.toHaveBeenCalled();


            await controller.requestSync();
            await waitForAssertion(() => {
                expect(performSync).toHaveBeenCalledTimes(1);
            });
            controller.dispose();
        }
    });

    it('cleans up the periodic heartbeat timer on dispose', async () => {
        const scheduler = createManualScheduler();

        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            canSync: async () => true,
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
            periodicSyncIntervalMs: 15 * 60 * 1000,
        });

        expect(scheduler.getTimerCount()).toBe(1);
        controller.dispose();
        expect(scheduler.getTimerCount()).toBe(0);

        await scheduler.advanceBy(15 * 60 * 1000);
        expect(performSync).not.toHaveBeenCalled();
    });
});


describe('createAutoSyncController platform policy switches', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const noopPorts = {
        flushPendingSave: async () => undefined,
        reportError: vi.fn(),
        isRuntimeActive: () => true,
        periodicSyncIntervalMs: null,
    } as const;

    it('measures the adaptive interval from the end of the cycle and stretches it by the cycle duration (#766)', async () => {
        const scheduler = createManualScheduler(10_000);
        const performSync = vi.fn(async () => {
            await new Promise<void>((resolve) => {
                scheduler.setTimer(() => resolve(), 20_000);
            });
            return { success: true };
        });
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            minIntervalMs: 5_000,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        void controller.requestAutoSync(undefined, 'test');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));


        await scheduler.advanceBy(20_000);
        await waitForAssertion(() => expect(controller.getLastAutoSyncAt()).toBe(30_000));

        await scheduler.advanceBy(170_000);
        void controller.requestAutoSync(undefined, 'test');
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(controller.getLastAutoSyncAt()).toBe(30_000);

        await scheduler.advanceBy(10_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        controller.dispose();
    });

    it('skips the failure cooldown and the failure report for a failure the platform ignores', async () => {
        const scheduler = createManualScheduler(10_000);
        const performSync = vi.fn(async () => ({ success: false, error: 'Network request failed' }));
        const onSyncFailure = vi.fn();
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            onSyncFailure,
            isIgnorableFailure: (error) => error === 'Network request failed',
            minIntervalMs: 0,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        await controller.requestAutoSync(0, 'test');
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(onSyncFailure).not.toHaveBeenCalled();

        expect(scheduler.getTimerCount()).toBe(0);

        await Promise.resolve();
        await Promise.resolve();
        await controller.requestAutoSync(0, 'test');
        expect(performSync).toHaveBeenCalledTimes(2);

        controller.dispose();
    });

    it('holds a public automatic request behind the failure cooldown a manual request bypasses (#948)', async () => {
        const scheduler = createManualScheduler(10_000);
        const performSync = vi.fn(async () => ({ success: false, error: 'boom' }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            minIntervalMs: 0,
            autoFailureCooldownMs: 60_000,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        await controller.requestAutoSync(0, 'test');
        expect(performSync).toHaveBeenCalledTimes(1);

        await Promise.resolve();
        await Promise.resolve();
        await controller.requestAutoSync(0, 'test');
        expect(performSync).toHaveBeenCalledTimes(1);

        await controller.requestSync(0);
        expect(performSync).toHaveBeenCalledTimes(2);

        controller.dispose();
    });

    it('reports the exact wait an undeferred platform must sleep before an automatic request can run', async () => {
        const scheduler = createManualScheduler(100_000);
        let outcome: { success: boolean; error?: string } = { success: true };
        const performSync = vi.fn(async () => {
            await new Promise<void>((resolve) => { scheduler.setTimer(() => resolve(), 1_000); });
            return outcome;
        });
        let pending = false;
        const controller = createAutoSyncController({
            ...noopPorts,
            allowDeferredWork: false,
            performSync,
            hasPendingLocalChanges: () => pending,
            minIntervalMs: 5_000,
            autoFailureCooldownMs: 60_000,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });
        expect(controller.getAutoSyncWaitMs()).toBe(0);

        const first = controller.requestAutoSync(0, 'startup');
        await settle();
        await scheduler.advanceBy(1_000);
        await first;
        expect(controller.getAutoSyncWaitMs()).toBe(9_000);
        pending = true;
        expect(controller.getAutoSyncWaitMs()).toBe(5_000);

        await scheduler.advanceBy(2_000);
        await controller.requestAutoSync(undefined, 'data-change');
        expect(performSync).toHaveBeenCalledTimes(1);
        await scheduler.advanceBy(controller.getAutoSyncWaitMs());
        outcome = { success: false, error: 'boom' };
        const second = controller.requestAutoSync(undefined, 'data-change');
        await settle();
        await scheduler.advanceBy(1_000);
        await second;
        expect(performSync).toHaveBeenCalledTimes(2);
        expect(controller.getAutoSyncWaitMs()).toBe(60_000);
        await scheduler.advanceBy(60_000);
        expect(controller.getAutoSyncWaitMs()).toBe(0);
        expect(scheduler.getTimerCount()).toBe(0);

        controller.dispose();
    });

    it('reads the pacing cadence on every use so a platform can switch it at runtime', async () => {
        const scheduler = createManualScheduler(0);
        let cadence = { minIntervalMs: 0, debounceFirstChangeMs: 2_000, debounceContinuousChangeMs: 5_000 };
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            getCadence: () => cadence,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));


        cadence = { minIntervalMs: 0, debounceFirstChangeMs: 8_000, debounceContinuousChangeMs: 15_000 };
        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(6_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));


        controller.handleDataChange();
        await scheduler.advanceBy(1_000);
        controller.handleDataChange();
        await scheduler.advanceBy(14_999);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(2);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(3));

        controller.dispose();
    });

    it('reads the minimum interval from the cadence a backend change installed', async () => {
        const scheduler = createManualScheduler(100_000);
        let cadence = { minIntervalMs: 5_000, debounceFirstChangeMs: 2_000, debounceContinuousChangeMs: 5_000 };
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            getCadence: () => cadence,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        await controller.requestAutoSync(undefined, 'test');
        expect(performSync).toHaveBeenCalledTimes(1);


        cadence = { minIntervalMs: 30_000, debounceFirstChangeMs: 8_000, debounceContinuousChangeMs: 15_000 };
        await scheduler.advanceBy(29_999);
        void controller.requestAutoSync(undefined, 'test');
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        controller.dispose();
    });

    it('caps the adaptive interval instead of stretching with an unusually long cycle (#766)', async () => {
        const scheduler = createManualScheduler(10_000);
        const performSync = vi.fn(async () => {
            await new Promise<void>((resolve) => {
                scheduler.setTimer(() => resolve(), 60_000);
            });
            return { success: true };
        });
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            minIntervalMs: 5_000,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        void controller.requestAutoSync(undefined, 'test');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));


        await scheduler.advanceBy(60_000);
        await waitForAssertion(() => expect(controller.getLastAutoSyncAt()).toBe(70_000));

        await scheduler.advanceBy(299_999);
        void controller.requestAutoSync(undefined, 'test');
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        controller.dispose();
    });

    it('keeps the continuous-change delay for later isolated edits until the runtime suspends', async () => {
        const scheduler = createManualScheduler(100_000);
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            continuousDebounceUntilSuspend: true,
            minIntervalMs: 0,
            debounceFirstChangeMs: 2_000,
            debounceContinuousChangeMs: 5_000,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));


        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(3_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));


        controller.handleSuspend();
        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(3));

        controller.dispose();
    });

    it('drops an internal retry a newer cycle already overtook', async () => {
        const scheduler = createManualScheduler(10_000);
        let finishSync: (result: { success: boolean }) => void = () => undefined;
        const performSync = vi.fn(() => new Promise<{ success: boolean }>((resolve) => {
            finishSync = resolve;
        }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            skipRetryWhileCycleRunning: true,
            minIntervalMs: 5_000,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        void controller.requestAutoSync(0, 'first');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));
        finishSync({ success: true });
        await settle();


        await scheduler.advanceBy(1_000);
        void controller.requestAutoSync(undefined, 'data-change');
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);


        await scheduler.advanceBy(1_000);
        void controller.requestAutoSync(0, 'cloudkit');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        await scheduler.advanceBy(3_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(2);


        finishSync({ success: true });
        await settle();
        expect(performSync).toHaveBeenCalledTimes(2);

        controller.dispose();
    });

    it('lets the platform veto a debounced data change', async () => {
        const scheduler = createManualScheduler(0);
        let allowSync = false;
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            shouldSyncOnDebouncedChange: () => allowSync,
            minIntervalMs: 0,
            debounceFirstChangeMs: 2_000,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await settle();
        expect(performSync).not.toHaveBeenCalled();

        allowSync = true;
        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        controller.dispose();
    });

    it('waits for the cadence refresh to finish before a debounced data change syncs', async () => {
        const scheduler = createManualScheduler(0);
        let releaseRefresh: (() => void) | null = null;
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            refreshCadence: () => new Promise<void>((resolve) => {
                releaseRefresh = resolve;
            }),
            minIntervalMs: 0,
            debounceFirstChangeMs: 2_000,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        controller.handleDataChange();
        await scheduler.advanceBy(2_000);
        await settle();


        expect(releaseRefresh).toBeTypeOf('function');
        expect(performSync).not.toHaveBeenCalled();

        releaseRefresh?.();
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);

        controller.dispose();
    });

    it('does not chain a follow-up cycle that was requested while the runtime was suspended', async () => {
        const scheduler = createManualScheduler(10_000);
        let suspended = false;
        const performSync = vi.fn(async () => {
            await new Promise<void>((resolve) => {
                scheduler.setTimer(() => resolve(), 1_000);
            });
            return { success: true };
        });
        const controller = createAutoSyncController({
            ...noopPorts,
            canSync: async () => true,
            performSync,
            isSuspended: () => suspended,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            minIntervalMs: 0,
            now: scheduler.now,
            setTimer: scheduler.setTimer,
            clearTimer: scheduler.clearTimer,
        });

        suspended = true;
        void controller.requestAutoSync(0, 'background');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));
        void controller.requestAutoSync(0, 'background');

        await scheduler.advanceBy(1_000);
        await settle();
        expect(controller.getLastAutoSyncAt()).toBe(11_000);
        expect(performSync).toHaveBeenCalledTimes(1);

        suspended = false;
        void controller.requestAutoSync(0, 'resume');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        controller.dispose();
    });
});


describe('createAutoSyncController local change after a cycle that carried none (#1431)', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const setup = (options: { durations?: number[]; results?: Array<{ success: boolean; error?: string }> } = {}) => {
        vi.useFakeTimers();
        const base = Date.now();
        const runs: number[] = [];
        let changeSeq = 0;
        let coveredSeq = 0;
        const performSync = vi.fn(async () => {
            runs.push(Date.now() - base);
            const startSeq = changeSeq;
            const duration = options.durations?.shift() ?? 0;
            if (duration > 0) await new Promise((resolve) => setTimeout(resolve, duration));
            const result = options.results?.shift() ?? { success: true };
            if (result.success) coveredSeq = Math.max(coveredSeq, startSeq);
            return result;
        });
        const controller = createAutoSyncController({
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: () => true,
            periodicSyncIntervalMs: null,
            minIntervalMs: 5_000,
            debounceFirstChangeMs: 2_000,
            debounceContinuousChangeMs: 5_000,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            hasPendingLocalChanges: () => changeSeq > coveredSeq,
        });
        const edit = () => {
            changeSeq += 1;
            controller.handleDataChange();
        };
        const advanceTo = (offsetMs: number) => vi.advanceTimersByTimeAsync(Math.max(0, base + offsetMs - Date.now()));
        return { runs, controller, edit, advanceTo };
    };

    it('still stretches a request that carries no local change', async () => {
        const { runs, controller, advanceTo } = setup({ durations: [1_919] });
        void controller.requestAutoSync(0, 'initial');
        await advanceTo(9_000);
        void controller.requestAutoSync(undefined, 'external');
        await advanceTo(19_189);
        expect(runs).toEqual([0]);
        await advanceTo(19_190);
        expect(runs).toEqual([0, 19_190]);
        controller.dispose();
    });

    it('coalesces rapid edits into one upload', async () => {
        const { runs, controller, edit, advanceTo } = setup({ durations: [1_919] });
        void controller.requestAutoSync(0, 'initial');
        await advanceTo(9_000);
        edit();
        await advanceTo(9_300);
        edit();
        await advanceTo(9_600);
        edit();
        await advanceTo(40_000);

        expect(runs).toEqual([0, 14_600]);
        controller.dispose();
    });

    it('runs exactly one prompt follow-up for an edit made while a cycle runs', async () => {
        const { runs, controller, edit, advanceTo } = setup({ durations: [5_000] });
        void controller.requestAutoSync(0, 'initial');
        await advanceTo(500);
        edit();


        await advanceTo(10_000);
        expect(runs).toEqual([0, 10_000]);
        await advanceTo(130_000);
        expect(runs).toEqual([0, 10_000]);
        controller.dispose();
    });

    it('keeps the failure cooldown in front of a fresh local change', async () => {
        const { runs, controller, edit, advanceTo } = setup({
            durations: [1_919],
            results: [{ success: false, error: 'HTTP 503' }],
        });
        void controller.requestAutoSync(0, 'initial');
        await advanceTo(9_000);
        edit();
        await advanceTo(61_918);
        expect(runs).toEqual([0]);

        await advanceTo(61_919);
        expect(runs).toEqual([0, 61_919]);
        controller.dispose();
    });
});

describe('createAutoSyncController invocation-owned mode', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const ports = {
        allowDeferredWork: false,
        periodicSyncIntervalMs: null,
        flushPendingSave: async () => undefined,
        reportError: vi.fn(),
        isRuntimeActive: () => true,
    } as const;
    const forbiddenTimer = () => vi.fn(() => {
        throw new Error('A caller-owned controller must not install a timer');
    }) as unknown as typeof setTimeout;

    it('installs no timers and starts no work through void delivery methods', async () => {
        const scheduler = createManualScheduler(100_000), setTimer = forbiddenTimer();
        const performSync = vi.fn(async () => ({ success: true }));
        const flushPendingSave = vi.fn(async () => undefined);
        const refreshCadence = vi.fn(async () => undefined);
        const controller = createAutoSyncController({
            ...ports,
            periodicSyncIntervalMs: undefined,
            performSync, flushPendingSave, refreshCadence,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
            minIntervalMs: 0, initialSyncDelayMs: 0,
            debounceFirstChangeMs: 0, debounceContinuousChangeMs: 0,
        });

        controller.scheduleInitialSync();
        controller.handleDataChange();
        controller.handleFocus();
        controller.handleBlur();
        controller.handleSuspend();
        await settle();
        expect(setTimer).not.toHaveBeenCalled();
        expect(refreshCadence).not.toHaveBeenCalled();
        expect(flushPendingSave).not.toHaveBeenCalled();
        expect(performSync).not.toHaveBeenCalled();
        expect(controller.takePendingSuspendedRequest()).toBe(false);

        await controller.requestAutoSync(0, 'startup');
        expect(flushPendingSave).toHaveBeenCalledTimes(1);
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('drops concurrent automatic and manual calls without joining or queuing the active cycle', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        let releaseFlush!: () => void, suspended = false;
        const heldFlush = new Promise<void>((resolve) => { releaseFlush = resolve; });
        const flushPendingSave = vi.fn(() => heldFlush);
        const performSync = vi.fn(async () => ({ success: true }));
        const controller = createAutoSyncController({
            ...ports, performSync, flushPendingSave,
            isSuspended: () => suspended,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            minIntervalMs: 0,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        const first = controller.requestAutoSync(0, 'startup');
        await waitForAssertion(() => expect(flushPendingSave).toHaveBeenCalledTimes(1));
        suspended = true;
        let automaticReturned = false, manualReturned = false;
        const automatic = controller.requestAutoSync(0, 'resume').then(() => { automaticReturned = true; });
        const manual = controller.requestSync(0).then(() => { manualReturned = true; });
        await settle();
        const returnedWhileHeld = { automatic: automaticReturned, manual: manualReturned };
        const pendingSuspended = controller.takePendingSuspendedRequest();
        releaseFlush();
        await Promise.all([first, automatic, manual]);
        await settle();
        expect(returnedWhileHeld).toEqual({ automatic: true, manual: true });
        expect(pendingSuspended).toBe(false);
        expect(flushPendingSave).toHaveBeenCalledTimes(1);
        expect(performSync).toHaveBeenCalledTimes(1);
        scheduler.setNow(1_000_000); await settle();
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('retains consecutive-failure cooldowns across suspend without deadline wakeups', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        const performSync = vi.fn()
            .mockResolvedValueOnce({ success: false, error: 'synthetic failure' })
            .mockResolvedValueOnce({ success: false, error: 'synthetic failure' })
            .mockResolvedValue({ success: true });
        const onSyncFailure = vi.fn();
        const controller = createAutoSyncController({
            ...ports, performSync, onSyncFailure, minIntervalMs: 0,
            autoFailureCooldownMs: 60_000, maxFailureCooldownMs: 600_000,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        await controller.requestAutoSync(0, 'startup');
        controller.handleSuspend();
        scheduler.setNow(69_999);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(1);
        scheduler.setNow(70_000); await settle();
        expect(performSync, 'Reaching the deadline does not deliver a new invocation').toHaveBeenCalledTimes(1);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(2);
        scheduler.setNow(189_999);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(2);
        scheduler.setNow(190_000); await settle();
        expect(performSync).toHaveBeenCalledTimes(2);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(3);
        expect(onSyncFailure).toHaveBeenCalledTimes(2);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('clears failure count and cooldown after an external manual success without changing the clock anchor', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        const performSync = vi.fn()
            .mockResolvedValueOnce({ success: false, error: 'synthetic failure' })
            .mockResolvedValueOnce({ success: false, error: 'synthetic failure' })
            .mockResolvedValue({ success: true });
        const controller = createAutoSyncController({
            ...ports, performSync, minIntervalMs: 0, autoFailureCooldownMs: 60_000,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        await controller.requestAutoSync(0, 'startup');
        scheduler.setNow(10_500);
        controller.notifyExternalSyncSuccess();
        expect(controller.getLastAutoSyncAt()).toBe(10_000);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(2);
        scheduler.setNow(70_499);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(2);
        scheduler.setNow(70_500);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync, 'The recovered failure starts at the base cooldown again').toHaveBeenCalledTimes(3);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('keeps awaited manual recovery able to bypass and clear the automatic cooldown', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        const performSync = vi.fn()
            .mockResolvedValueOnce({ success: false, error: 'synthetic failure' })
            .mockResolvedValue({ success: true });
        const controller = createAutoSyncController({
            ...ports, performSync, minIntervalMs: 0,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        await controller.requestAutoSync(0, 'startup');
        scheduler.setNow(10_001);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(1);
        await controller.requestSync(0);
        expect(performSync).toHaveBeenCalledTimes(2);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(3);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('retains completion anchoring and adaptive pacing without a throttle timer', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        let finishFirst!: () => void;
        const firstResult = new Promise<{ success: boolean }>((resolve) => {
            finishFirst = () => resolve({ success: true });
        });
        const performSync = vi.fn().mockReturnValueOnce(firstResult).mockResolvedValue({ success: true });
        const controller = createAutoSyncController({
            ...ports, performSync, minIntervalMs: 5_000,
            adaptivePacing: { durationMultiplier: 9, maxIntervalMs: 300_000 },
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        const first = controller.requestAutoSync(0, 'startup');
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));
        scheduler.setNow(30_000); finishFirst(); await first;
        expect(controller.getLastAutoSyncAt()).toBe(30_000);
        scheduler.setNow(209_999);
        await controller.requestAutoSync(undefined, 'paced');
        expect(performSync).toHaveBeenCalledTimes(1);
        scheduler.setNow(210_000); await settle();
        expect(performSync).toHaveBeenCalledTimes(1);
        await controller.requestAutoSync(undefined, 'paced');
        expect(performSync).toHaveBeenCalledTimes(2);
        scheduler.setNow(210_001);
        await controller.requestAutoSync(0, 'resume');
        expect(performSync, 'Explicit lifecycle zero still bypasses normal duration pacing').toHaveBeenCalledTimes(3);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('preserves ignored-failure policy without inventing a cooldown', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        const performSync = vi.fn(async () => ({ success: false, error: 'Network request failed' }));
        const onSyncFailure = vi.fn();
        const controller = createAutoSyncController({
            ...ports, performSync, onSyncFailure, minIntervalMs: 0,
            isIgnorableFailure: (error) => error === 'Network request failed',
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        await controller.requestAutoSync(0, 'startup');
        await controller.requestAutoSync(0, 'resume');
        expect(performSync).toHaveBeenCalledTimes(2);
        expect(onSyncFailure).not.toHaveBeenCalled();
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });

    it('rethrows the exact fatal preflush through reportError before any perform or completion work', async () => {
        const scheduler = createManualScheduler(10_000), setTimer = forbiddenTimer();
        const fatal = new NativeAttachmentCleanupUnconfirmedError();
        let rejectFlush!: (error: unknown) => void;
        const heldFlush = new Promise<void>((_, reject) => { rejectFlush = reject; });
        const flushPendingSave = vi.fn(() => heldFlush), performSync = vi.fn(async () => ({ success: true }));
        const reportError = vi.fn((_label: string, error: unknown) => { throw error; });
        const logInfo = vi.fn();
        const controller = createAutoSyncController({
            ...ports, performSync, flushPendingSave, reportError, logInfo, minIntervalMs: 0,
            now: scheduler.now, setTimer, clearTimer: scheduler.clearTimer,
        });
        const first = controller.requestAutoSync(0, 'startup');
        await waitForAssertion(() => expect(flushPendingSave).toHaveBeenCalledTimes(1));
        rejectFlush(fatal);
        await expect(first).rejects.toBe(fatal);
        await settle();
        expect(reportError).toHaveBeenCalledExactlyOnceWith('Save failed', fatal);
        expect(performSync).not.toHaveBeenCalled();
        expect(logInfo.mock.calls.some(([message]) => ['Auto sync run complete', 'Auto sync cooldown'].includes(message))).toBe(false);
        expect(setTimer).not.toHaveBeenCalled();
        controller.dispose();
    });
});

describe('createAutoSyncController deferred remote write retry', () => {
    const START_MS = Date.parse('2026-11-16T12:00:00.000Z');
    const iso = (ms: number) => new Date(ms).toISOString();

    const createDeferringHarness = (options: { isRuntimeActive?: () => boolean; canSync?: () => Promise<boolean> } = {}) => {
        const scheduler = createManualScheduler(START_MS);
        const store: { retryAt: string | undefined } = { retryAt: undefined };
        const clock = { offsetMs: 0 };
        const deviceNow = () => scheduler.now() + clock.offsetMs;
        const outcomes: Array<{ success: boolean; error?: string; retryInMs?: number }> = [];
        const performSync = vi.fn(async () => {
            const next = outcomes.shift() ?? { success: true };
            store.retryAt = next.retryInMs === undefined ? undefined : iso(deviceNow() + next.retryInMs);
            return { success: next.success, error: next.error };
        });
        const logInfo = vi.fn();
        const timerDelays: number[] = [];
        const setTimer = ((callback: () => void, delay?: number) => {
            timerDelays.push(Number(delay ?? 0));
            return scheduler.setTimer(callback, delay);
        }) as unknown as typeof setTimeout;
        const controller = createAutoSyncController({
            canSync: options.canSync ?? (async () => true),
            performSync,
            flushPendingSave: async () => undefined,
            reportError: vi.fn(),
            isRuntimeActive: options.isRuntimeActive ?? (() => true),
            getPendingRemoteWriteRetryAt: () => store.retryAt,
            logInfo,
            now: deviceNow,
            setTimer,
            clearTimer: scheduler.clearTimer,
            minIntervalMs: 0,
            periodicSyncIntervalMs: null,
        });
        return { scheduler, store, clock, outcomes, performSync, controller, logInfo, timerDelays };
    };

    it('starts a sync by itself once the deferred upload may retry', async () => {
        const { scheduler, outcomes, performSync, controller, logInfo } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 10_000 });

        await controller.requestSync();
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(10_000);
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(1_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
        expect(logInfo).toHaveBeenCalledWith(
            'Auto sync retried a deferred remote write',
            expect.objectContaining({ releaseCheck: 'v1.3.9/deferred-write-retry', outcome: 'requested' }),
            true,
        );
    });

    describe('for a file that is not uploaded yet', () => {
        const waiting = { id: 'photo', uri: 'file:///photo.jpg', updatedAt: '2026-11-16T11:00:00.000Z' };
        beforeEach(clearAttachmentUploadGiveUps);
        afterEach(clearAttachmentUploadGiveUps);

        const createHoldingHarness = () => {
            const harness = createDeferringHarness();
            const state = { uploads: false };
            harness.performSync.mockImplementation(async () => {
                recordHeldUploads(state.uploads ? [] : [waiting], harness.scheduler.now());
                return { success: true, error: undefined };
            });
            return { ...harness, state };
        };

        it('syncs again by itself with growing waits, and stops after six tries', async () => {
            const { scheduler, performSync, controller, logInfo, timerDelays } = createHoldingHarness();
            await controller.requestSync();

            for (const [index, minutes] of [1, 2, 4, 8, 10, 10].entries()) {
                await scheduler.advanceBy(minutes * 60_000);
                await settle();
                expect(performSync).toHaveBeenCalledTimes(index + 1);
                await scheduler.advanceBy(1_000);
                await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(index + 2));
                await settle();
            }
            await scheduler.advanceBy(24 * 60 * 60_000);
            await settle();

            expect(performSync).toHaveBeenCalledTimes(7);
            expect(scheduler.getTimerCount()).toBe(0);
            expect(timerDelays).toHaveLength(6);
            expect(logInfo).toHaveBeenCalledWith(
                'Auto sync tries a waiting file upload again',
                expect.objectContaining({ releaseCheck: 'v1.4.2/waiting-file-retry', outcome: 'requested' }),
                true,
            );
            expect(logInfo.mock.calls.some(([message]) => message === 'Auto sync retried a deferred remote write')).toBe(false);
        });

        it('stops as soon as the file is uploaded', async () => {
            const { scheduler, performSync, controller, state } = createHoldingHarness();
            await controller.requestSync();
            state.uploads = true;
            await scheduler.advanceBy(61_000);
            await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
            await scheduler.advanceBy(24 * 60 * 60_000);
            await settle();
            expect(performSync).toHaveBeenCalledTimes(2);
        });

        it('also starts after a sync that another part of the app ran', async () => {
            const { scheduler, performSync, controller } = createHoldingHarness();
            recordHeldUploads([waiting], scheduler.now());
            controller.notifyExternalSyncSuccess();
            await scheduler.advanceBy(61_000);
            await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(1));
        });
    });

    it('replaces the retry when a newer deferral moves the retry time', async () => {
        const { scheduler, store, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();

        store.retryAt = iso(scheduler.now() + 60_000);
        controller.refreshRemoteWriteRetry();

        await scheduler.advanceBy(30_000);
        expect(performSync).toHaveBeenCalledTimes(1);

        await scheduler.advanceBy(31_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
        await scheduler.advanceBy(120_000);
        expect(performSync).toHaveBeenCalledTimes(2);
    });

    it('drops the retry after a sync uploads the deferred changes', async () => {
        const { scheduler, store, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();

        await controller.requestSync();
        expect(performSync).toHaveBeenCalledTimes(2);
        expect(store.retryAt).toBeUndefined();

        await scheduler.advanceBy(60_000);
        expect(performSync).toHaveBeenCalledTimes(2);
    });

    it('drops the retry when another sync clears the deferral', async () => {
        const { scheduler, store, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();

        store.retryAt = undefined;
        controller.refreshRemoteWriteRetry();

        await scheduler.advanceBy(60_000);
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(scheduler.getTimerCount()).toBe(0);
    });

    it('waits for the longest retry time that CloudKit can ask for', async () => {
        const { scheduler, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 60 * 60_000 });
        await controller.requestSync();

        await scheduler.advanceBy(60 * 60_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);
        await scheduler.advanceBy(2_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
    });

    it('does not wait for a retry time that no wait of the app can reach, and does not loop on it', async () => {
        const { scheduler, outcomes, performSync, controller, timerDelays } = createDeferringHarness();
        const yearMs = 365 * 24 * 60 * 60_000;
        outcomes.push({ success: true, retryInMs: yearMs }, { success: true, retryInMs: yearMs });
        await controller.requestSync();
        controller.refreshRemoteWriteRetry();
        await controller.requestSync();
        await scheduler.advanceBy(24 * 60 * 60_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(2);
        expect(timerDelays).toEqual([]);
    });

    it('syncs when the armed timer ends after the clock was set back a year', async () => {
        const { scheduler, outcomes, performSync, controller, clock } = createDeferringHarness();
        const yearMs = 365 * 24 * 60 * 60_000;
        clock.offsetMs = yearMs;
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();
        clock.offsetMs = 0;
        await scheduler.advanceBy(11_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
    });

    it('syncs on the next trigger after failures under a wrong clock, once the clock is set back', async () => {
        const { scheduler, outcomes, performSync, controller, clock } = createDeferringHarness();
        clock.offsetMs = 20 * 24 * 60 * 60_000;
        outcomes.push({ success: false, error: 'certificate expired' });
        await controller.requestSync();
        clock.offsetMs = 0;
        expect(controller.getAutoSyncWaitMs()).toBe(0);
        controller.handleFocus();
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));
        expect(scheduler.now()).toBe(START_MS);
    });

    it('waits the full cooldown for a failure that comes after the clock was set back', async () => {
        const { scheduler, outcomes, performSync, controller, clock, timerDelays } = createDeferringHarness();
        clock.offsetMs = 20 * 24 * 60 * 60_000;
        outcomes.push({ success: false, error: 'certificate expired' }, { success: false, error: 'server down' });
        await controller.requestSync();
        clock.offsetMs = 0;
        await controller.requestSync();
        expect(timerDelays).toEqual([60_000, 120_000]);
        await scheduler.advanceBy(119_999);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(2);
        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(3));
    });

    it('drops the retry when sync stops', async () => {
        const { scheduler, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();

        controller.dispose();
        expect(scheduler.getTimerCount()).toBe(0);

        await scheduler.advanceBy(60_000);
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(scheduler.getTimerCount()).toBe(0);
    });

    it('runs nothing and does not re-arm when the retry fires while sync is unavailable', async () => {
        let available = true;
        const { scheduler, outcomes, performSync, controller } = createDeferringHarness({ canSync: async () => available });
        outcomes.push({ success: true, retryInMs: 10_000 });
        await controller.requestSync();

        available = false;
        await scheduler.advanceBy(11_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(1);
        expect(scheduler.getTimerCount()).toBe(0);
    });

    it('follows the growing write backoff and the failure cooldown when deferrals repeat', async () => {
        const { scheduler, outcomes, performSync, controller } = createDeferringHarness();
        outcomes.push(
            { success: true, retryInMs: 5_000 },
            { success: true, retryInMs: 10_000 },
            { success: false, error: 'Remote write failed', retryInMs: 20_000 },
            { success: true },
        );
        await controller.requestSync();

        await scheduler.advanceBy(5_999);
        expect(performSync).toHaveBeenCalledTimes(1);
        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(2));

        await scheduler.advanceBy(10_999);
        expect(performSync).toHaveBeenCalledTimes(2);
        await scheduler.advanceBy(1);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(3));

        await scheduler.advanceBy(21_000);
        await settle();
        expect(performSync).toHaveBeenCalledTimes(3);
        await scheduler.advanceBy(39_000);
        await waitForAssertion(() => expect(performSync).toHaveBeenCalledTimes(4));

        await scheduler.advanceBy(600_000);
        expect(performSync).toHaveBeenCalledTimes(4);
    });
});
