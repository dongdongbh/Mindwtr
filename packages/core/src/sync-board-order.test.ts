import { describe, expect, it } from 'vitest';
import { mergeAppData, mergeAppDataWithStats } from './sync';
import { createMockTask, mockAppData } from './sync-test-utils';
import { compactPurgedTaskTombstone } from './tombstone-compaction';
import type { Task } from './types';

const updatedAt = '2026-12-01T10:00:00.000Z';

const boardTask = (overrides: Partial<Task>): Task => ({
    ...createMockTask('board-task', updatedAt),
    status: 'next',
    rev: 4,
    revBy: 'device-a',
    ...overrides,
});

describe('Board order across a peer that dropped the field', () => {
    it('keeps the Board order when the peer copy has the same revision but no boardOrder', () => {
        const ordered = boardTask({ title: 'Task board-task', boardOrder: 3000 });
        const stripped = boardTask({ title: 'Task board-task' });

        const forward = mergeAppData(mockAppData([ordered]), mockAppData([stripped]));
        const reverse = mergeAppData(mockAppData([stripped]), mockAppData([ordered]));

        expect(forward.tasks[0].boardOrder).toBe(3000);
        expect(reverse.tasks[0].boardOrder).toBe(3000);
        expect(mergeAppDataWithStats(forward, mockAppData([ordered])).stats.tasks.conflicts).toBe(0);
    });

    it('keeps the Board order for every stripped twin regardless of the deterministic tie order', () => {
        for (const title of ['A', 'm', 'z', '~']) {
            const ordered = boardTask({ title, boardOrder: 1000 });
            const stripped = boardTask({ title });
            expect(mergeAppData(mockAppData([ordered]), mockAppData([stripped])).tasks[0].boardOrder).toBe(1000);
        }
    });

    it('never puts a Board order back on a purged task from a deleted twin of the same revision', () => {
        const deletedAt = '2026-12-01T10:00:00.000Z';
        const purged = compactPurgedTaskTombstone(boardTask({ deletedAt, purgedAt: deletedAt }));
        const deleted = boardTask({ deletedAt, boardOrder: 3000 });

        for (const merged of [
            mergeAppData(mockAppData([purged]), mockAppData([deleted])).tasks[0],
            mergeAppData(mockAppData([deleted]), mockAppData([purged])).tasks[0],
        ]) {
            expect(merged.purgedAt).toBe(deletedAt);
            expect(merged.boardOrder).toBeUndefined();
        }
    });

    it('lets a newer revision without boardOrder clear it, so a column move still resets the order', () => {
        const ordered = boardTask({ boardOrder: 3000 });
        const moved = boardTask({ status: 'waiting', rev: 5, updatedAt: '2026-12-01T11:00:00.000Z' });

        expect(mergeAppData(mockAppData([ordered]), mockAppData([moved])).tasks[0].boardOrder).toBeUndefined();
        expect(mergeAppData(mockAppData([moved]), mockAppData([ordered])).tasks[0].boardOrder).toBeUndefined();
    });

    it('keeps the newer Board order from an older-client payload that still carries the server value', () => {
        const local = boardTask({ boardOrder: 3000 });
        const olderClientEdit = boardTask({
            title: 'Renamed on 1.3.9',
            boardOrder: 3000,
            rev: 5,
            revBy: 'device-old',
            updatedAt: '2026-12-01T11:00:00.000Z',
        });

        const merged = mergeAppData(mockAppData([local]), mockAppData([olderClientEdit]));

        expect(merged.tasks[0]).toMatchObject({ title: 'Renamed on 1.3.9', boardOrder: 3000 });
    });
});
