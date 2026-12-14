import { describe, expect, it, vi } from 'vitest';
import { planKeyboardMove, queueKeyboardMove, type KeyboardMove } from './keyboard-reorder';
import { registerUndoableAction, takeUndoableAction } from './undo-registry';

describe('planKeyboardMove', () => {
    it('moves a task one place within its group', () => {
        expect(planKeyboardMove([['a', 'b', 'c']], ['b'], 'up')).toEqual({
            groups: [['b', 'a', 'c']], sourceGroup: 0, destinationGroup: 0,
        });
        expect(planKeyboardMove([['a', 'b', 'c']], ['b'], 'down')).toEqual({
            groups: [['a', 'c', 'b']], sourceGroup: 0, destinationGroup: 0,
        });
    });

    it('returns null at the top and bottom of the whole list', () => {
        expect(planKeyboardMove([['a', 'b'], ['c']], ['a'], 'up')).toBeNull();
        expect(planKeyboardMove([['a', 'b'], ['c']], ['c'], 'down')).toBeNull();
    });

    it('crosses into the next group at a group edge, like a drag across the header', () => {
        expect(planKeyboardMove([['a', 'b'], ['c', 'd']], ['b'], 'down')).toEqual({
            groups: [['a'], ['b', 'c', 'd']], sourceGroup: 0, destinationGroup: 1,
        });
        expect(planKeyboardMove([['a', 'b'], ['c', 'd']], ['c'], 'up')).toEqual({
            groups: [['a', 'b', 'c'], ['d']], sourceGroup: 1, destinationGroup: 0,
        });
    });

    it('moves into an empty neighbouring group', () => {
        expect(planKeyboardMove([['a'], [], ['c']], ['a'], 'down')).toEqual({
            groups: [[], ['a'], ['c']], sourceGroup: 0, destinationGroup: 1,
        });
    });

    it('moves a block of selected tasks together and keeps their order', () => {
        expect(planKeyboardMove([['a', 'b', 'c', 'd']], ['c', 'b'], 'up')).toEqual({
            groups: [['b', 'c', 'a', 'd']], sourceGroup: 0, destinationGroup: 0,
        });
        expect(planKeyboardMove([['a', 'b', 'c', 'd']], ['b', 'c'], 'down')).toEqual({
            groups: [['a', 'd', 'b', 'c']], sourceGroup: 0, destinationGroup: 0,
        });
        expect(planKeyboardMove([['a', 'b'], ['c']], ['a', 'b'], 'down')).toEqual({
            groups: [[], ['a', 'b', 'c']], sourceGroup: 0, destinationGroup: 1,
        });
    });

    it('ignores ids that are not in a movable group', () => {
        expect(planKeyboardMove([['a', 'b']], ['done-task'], 'up')).toBeNull();
        expect(planKeyboardMove([['a', 'b']], [], 'up')).toBeNull();
    });
});

describe('queueKeyboardMove', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const move = (mergeKey: string, restore: () => Promise<unknown>): KeyboardMove => ({
        mergeKey, position: 1, count: 2, commit: async () => undefined, restore,
    });
    const request = (plan: () => KeyboardMove | null) => ({ plan, announcement: () => 'moved', failMessage: 'failed' });

    it('merges repeated moves of the same task into one undo that unwinds every move, newest first', async () => {
        const calls: string[] = [];
        queueKeyboardMove(request(() => move('project:p:a', async () => { calls.push('first'); })));
        await settle();
        queueKeyboardMove(request(() => move('project:p:a', async () => { calls.push('second'); })));
        await settle();
        takeUndoableAction()?.();
        await settle();
        expect(calls).toEqual(['second', 'first']);
    });

    it('starts a new undo after another action took the undo slot', async () => {
        const firstRestore = vi.fn(async () => undefined);
        const secondRestore = vi.fn(async () => undefined);
        queueKeyboardMove(request(() => move('project:p:b', firstRestore)));
        await settle();
        registerUndoableAction(() => undefined);
        queueKeyboardMove(request(() => move('project:p:b', secondRestore)));
        await settle();
        takeUndoableAction()?.();
        expect(secondRestore).toHaveBeenCalledTimes(1);
        expect(firstRestore).not.toHaveBeenCalled();
    });

    it('queues a press made while the previous move saves and plans it only after that save', async () => {
        const events: string[] = [];
        let finish: () => void = () => undefined;
        queueKeyboardMove(request(() => {
            events.push('plan-1');
            return { ...move('board:next:c', async () => undefined), commit: () => new Promise<void>((resolve) => { finish = resolve; }) };
        }));
        queueKeyboardMove(request(() => {
            events.push('plan-2');
            return { ...move('board:next:c', async () => undefined), commit: async () => { events.push('commit-2'); } };
        }));
        expect(events).toEqual(['plan-1']);
        finish();
        await settle();
        await settle();
        expect(events).toEqual(['plan-1', 'plan-2', 'commit-2']);
    });

    it('stops the queue when a press reaches the end of the list', async () => {
        const afterEnd = vi.fn(() => null);
        queueKeyboardMove(request(() => null));
        queueKeyboardMove(request(afterEnd));
        await settle();
        expect(afterEnd).not.toHaveBeenCalled();
    });
});
