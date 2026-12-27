import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerTaskEditExitRequest } from '../components/Task/task-edit-session';
import { requestQuit } from './quit-request';

describe('requestQuit', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    const setup = () => {
        const calls: string[] = [];
        let finishSave!: () => void;
        const saved = new Promise<void>((resolve) => {
            finishSave = resolve;
        });
        const options = {
            confirmUnsavedQuit: vi.fn(async () => true),
            flush: vi.fn(() => saved),
            hasUnsavedChanges: () => false,
            logStep: vi.fn(),
            quit: vi.fn(async () => {
                calls.push('quit');
            }),
            reportError: vi.fn(),
            showMainWindow: vi.fn(async () => {
                calls.push('show');
            }),
        };
        return { calls, finishSave, options };
    };

    it('quits without showing the window once the waiting saves are done', async () => {
        const { calls, finishSave, options } = setup();
        const quitting = requestQuit(options);
        await vi.advanceTimersByTimeAsync(500);
        expect(calls).toEqual([]);

        finishSave();
        await quitting;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(calls).toEqual(['quit']);
        expect(options.confirmUnsavedQuit).not.toHaveBeenCalled();
    });

    it('shows the window and waits when an open task editor has a question', async () => {
        const { calls, finishSave, options } = setup();
        let leaveEditor: (() => void) | undefined;
        const release = registerTaskEditExitRequest((action) => {
            leaveEditor = action;
        });
        finishSave();
        void requestQuit(options);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(calls).toEqual(['show']);
        expect(options.flush).not.toHaveBeenCalled();

        leaveEditor?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toEqual(['show', 'quit']);
        release();
    });

    it('shows the window when the save takes long and quits when it is done', async () => {
        const { calls, finishSave, options } = setup();
        const quitting = requestQuit(options);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(calls).toEqual(['show']);

        finishSave();
        await quitting;
        expect(calls).toEqual(['show', 'quit']);
        expect(options.confirmUnsavedQuit).not.toHaveBeenCalled();
    });

    it('asks once before it quits with a save that does not finish', async () => {
        const { calls, options } = setup();
        let answer!: (quitAnyway: boolean) => void;
        options.confirmUnsavedQuit.mockImplementation(() => new Promise((resolve) => {
            answer = resolve;
        }));
        void requestQuit(options);
        await vi.advanceTimersByTimeAsync(10_000);
        void requestQuit(options);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(options.confirmUnsavedQuit).toHaveBeenCalledTimes(1);
        expect(calls).not.toContain('quit');

        answer(false);
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).not.toContain('quit');

        void requestQuit(options);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(options.confirmUnsavedQuit).toHaveBeenCalledTimes(2);
        answer(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toContain('quit');
    });

    it('asks before it quits when a change could not be saved', async () => {
        const { calls, options } = setup();
        options.flush.mockRejectedValue(new Error('disk full'));
        options.hasUnsavedChanges = () => true;
        options.confirmUnsavedQuit.mockResolvedValue(false);
        await requestQuit(options);
        expect(options.confirmUnsavedQuit).toHaveBeenCalledTimes(1);
        expect(calls).toEqual(['show']);
    });
});
