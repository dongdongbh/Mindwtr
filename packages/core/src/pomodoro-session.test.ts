import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    pausePomodoroSession,
    reconcilePomodoroSessionWithTask,
    resolvePomodoroSession,
    serializePomodoroSession,
    startPomodoroSession,
} from './pomodoro-session';
import { getPomodoroLocalDayKey } from './pomodoro';
afterEach(() => vi.useRealTimers());
describe('shared Pomodoro frozen history day', () => {
    it('uses explicit frozen day through reconcile/start/pause after the ambient clock crosses midnight', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2030-06-05T12:00:00.000Z'));
        const observed = Date.parse('2026-10-10T00:00:00.000Z');
        const initial = { durations: { focusMinutes: 25, breakMinutes: 5 }, timerState: { phase: 'focus' as const,
            remainingSeconds: 1, isRunning: true, completedFocusSessions: 0 }, phaseEndsAt: new Date(observed).toISOString(),
            sessionHistory: { totalCompletedFocusSessions: 0, completedFocusSessionsByTaskId: {}, todayDayKey: '2026-10-10', completedTodayFocusSessions: 0 } };
        const resolved = resolvePomodoroSession(initial, observed, {}, '2026-10-10');
        expect(resolved.sessionHistory.todayDayKey).toBe('2026-10-10');
        expect(resolved.sessionHistory.completedTodayFocusSessions).toBe(1);
        expect(startPomodoroSession(resolved, observed, {}, '2026-10-10').sessionHistory).toEqual(resolved.sessionHistory);
        expect(pausePomodoroSession(resolved, observed, {}, '2026-10-10').sessionHistory).toEqual(resolved.sessionHistory);
        expect(resolvePomodoroSession(initial, observed).sessionHistory.todayDayKey).toBe(getPomodoroLocalDayKey());
        expect(resolvePomodoroSession(initial, observed, {}, undefined)).toEqual(resolvePomodoroSession(initial, observed));
    });
});

describe('shared Pomodoro partial work', () => {
    it('carries elapsed work through repeated resolve, pause and serialization without double credit', () => {
        const at = Date.parse('2026-11-16T12:00:00.000Z');
        const initial = resolvePomodoroSession({ durations: { focusMinutes: 25, breakMinutes: 5 }, selectedTaskId: 'a' }, at);
        const running = startPomodoroSession(initial, at);
        const tick = resolvePomodoroSession(running, at + 91_000);
        expect(tick.workSecondsByTaskId).toEqual({ a: 91 });
        const paused = pausePomodoroSession(tick, at + 100_000);
        expect(paused.workSecondsByTaskId).toEqual({ a: 100 });
        const restarted = resolvePomodoroSession(serializePomodoroSession(paused), at + 900_000);
        expect(restarted.workSecondsByTaskId).toEqual({ a: 100 });
        expect(restarted.sessionHistory.totalCompletedFocusSessions).toBe(0);
        expect(resolvePomodoroSession(startPomodoroSession(restarted, at + 900_000), at + 920_000).workSecondsByTaskId).toEqual({ a: 120 });
    });
});

describe('reconcilePomodoroSessionWithTask', () => {
    it('clamps elapsed focus work at cancelledAt, deletedAt, or completedAt and detaches the task', () => {
        const startAt = Date.parse('2026-11-16T12:00:00.000Z');
        const running = startPomodoroSession(
            resolvePomodoroSession({ durations: { focusMinutes: 25, breakMinutes: 5 }, selectedTaskId: 'a' }, startAt, {}, '2026-11-16'),
            startAt,
            {},
            '2026-11-16',
        );

        const cancelled = reconcilePomodoroSessionWithTask({
            session: running,
            nowMs: startAt + 600_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'archived', cancelledAt: new Date(startAt + 95_000).toISOString() },
        });
        expect(cancelled.detachedLinkedTask).toBe(true);
        expect(cancelled.selectedTaskId).toBeUndefined();
        expect(cancelled.timerState.isRunning).toBe(false);
        expect(cancelled.workSecondsByTaskId).toEqual({ a: 95 });
        expect(cancelled.sessionHistory.todayDayKey).toBe('2026-11-16');

        const deleted = reconcilePomodoroSessionWithTask({
            session: running,
            nowMs: startAt + 600_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'next', deletedAt: new Date(startAt + 70_000).toISOString() },
        });
        expect(deleted.detachedLinkedTask).toBe(true);
        expect(deleted.workSecondsByTaskId).toEqual({ a: 70 });

        const preCheckpoint = reconcilePomodoroSessionWithTask({
            session: running,
            nowMs: startAt + 600_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'done', completedAt: new Date(startAt - 30_000).toISOString() },
        });
        expect(preCheckpoint.detachedLinkedTask).toBe(true);
        expect(preCheckpoint.workSecondsByTaskId).toEqual({});
        expect(preCheckpoint.timerState.remainingSeconds).toBe(1500);
    });

    it('keeps an active break phase running without stretching remaining time when a linked task finishes earlier', () => {
        const startAt = Date.parse('2026-11-16T12:00:00.000Z');
        const runningBreak = startPomodoroSession(
            resolvePomodoroSession({
                durations: { focusMinutes: 25, breakMinutes: 5 },
                timerState: { phase: 'break', remainingSeconds: 300, isRunning: false, completedFocusSessions: 1 },
                selectedTaskId: 'a',
            }, startAt, {}, '2026-11-16'),
            startAt,
            {},
            '2026-11-16',
        );
        const reconciled = reconcilePomodoroSessionWithTask({
            session: runningBreak,
            nowMs: startAt + 60_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'done', completedAt: new Date(startAt + 10_000).toISOString() },
        });
        expect(reconciled.detachedLinkedTask).toBe(true);
        expect(reconciled.selectedTaskId).toBeUndefined();
        expect(reconciled.timerState.phase).toBe('break');
        expect(reconciled.timerState.isRunning).toBe(true);
        expect(reconciled.timerState.remainingSeconds).toBe(240);
        expect(reconciled.phaseEndsAt).toBe(runningBreak.phaseEndsAt);
    });

    it('honors non-actionable vs finished-or-deleted detach policy for reference and missing tasks', () => {
        const startAt = Date.parse('2026-11-16T12:00:00.000Z');
        const running = startPomodoroSession(
            resolvePomodoroSession({ durations: { focusMinutes: 25, breakMinutes: 5 }, selectedTaskId: 'a' }, startAt, {}, '2026-11-16'),
            startAt,
            {},
            '2026-11-16',
        );
        const desktopReference = reconcilePomodoroSessionWithTask({
            session: running,
            nowMs: startAt + 60_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'reference' },
            detachPolicy: 'non-actionable',
        });
        expect(desktopReference.detachedLinkedTask).toBe(true);
        expect(desktopReference.selectedTaskId).toBeUndefined();
        expect(desktopReference.timerState.isRunning).toBe(false);

        const nativeReference = reconcilePomodoroSessionWithTask({
            session: running,
            nowMs: startAt + 60_000,
            historyDayKey: '2026-11-16',
            linkedTask: { exists: true, status: 'reference' },
            detachPolicy: 'finished-or-deleted',
        });
        expect(nativeReference.detachedLinkedTask).toBe(false);
        expect(nativeReference.selectedTaskId).toBe('a');
        expect(nativeReference.timerState.isRunning).toBe(true);
    });
});
