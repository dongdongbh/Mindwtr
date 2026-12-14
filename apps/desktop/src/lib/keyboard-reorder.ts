import { announce } from './live-announcer';
import { reportError } from './report-error';
import { isLatestUndoableAction, registerUndoableAction } from './undo-registry';
import { useUiStore } from '../store/ui-store';

export type ReorderDirection = 'up' | 'down';

export type KeyboardMovePlan = {
    groups: string[][];
    sourceGroup: number;
    destinationGroup: number;
};

export function planKeyboardMove(
    groups: readonly (readonly string[])[],
    ids: readonly string[],
    direction: ReorderDirection,
): KeyboardMovePlan | null {
    const sourceGroup = groups.findIndex((group) => group.some((id) => ids.includes(id)));
    if (sourceGroup < 0) return null;
    const source = groups[sourceGroup];
    const block = source.filter((id) => ids.includes(id));
    const rest = source.filter((id) => !ids.includes(id));
    const restBeforeBlock = source.slice(0, source.indexOf(block[0])).filter((id) => !ids.includes(id)).length;
    const next = groups.map((group) => [...group]);

    const insertAt = direction === 'up' ? restBeforeBlock - 1 : restBeforeBlock + 1;
    if (insertAt >= 0 && insertAt <= rest.length) {
        rest.splice(insertAt, 0, ...block);
        next[sourceGroup] = rest;
        return { groups: next, sourceGroup, destinationGroup: sourceGroup };
    }

    const destinationGroup = sourceGroup + (direction === 'up' ? -1 : 1);
    if (destinationGroup < 0 || destinationGroup >= groups.length) return null;
    next[sourceGroup] = rest;
    next[destinationGroup] = direction === 'up'
        ? [...groups[destinationGroup], ...block]
        : [...block, ...groups[destinationGroup]];
    return { groups: next, sourceGroup, destinationGroup };
}

export type KeyboardMove = {
    mergeKey: string;
    position: number;
    count: number;
    commit: () => Promise<unknown>;
    restore: () => Promise<unknown>;
};

export type KeyboardMoveRequest = {
    plan: () => KeyboardMove | null;
    announcement: (move: KeyboardMove) => string;
    failMessage: string;
    afterCommit?: () => Promise<void>;
};

const MAX_QUEUED_MOVES = 8;
const queuedMoves: KeyboardMoveRequest[] = [];
let draining = false;
let lastMove: { mergeKey: string; undo: () => void; restore: () => Promise<unknown> } | null = null;

async function runQueuedMove(request: KeyboardMoveRequest): Promise<boolean> {
    const move = request.plan();
    if (!move) return false;
    const earlierRestore = lastMove && lastMove.mergeKey === move.mergeKey && isLatestUndoableAction(lastMove.undo)
        ? lastMove.restore
        : null;
    const restore = earlierRestore
        ? async () => {
            await move.restore();
            await earlierRestore();
        }
        : move.restore;
    try {
        await move.commit();
        const undo = registerUndoableAction(() => {
            void restore().catch((error) => reportError('Failed to undo keyboard move', error));
        });
        lastMove = { mergeKey: move.mergeKey, undo, restore };
        announce(request.announcement(move));
        await request.afterCommit?.();
        return true;
    } catch (error) {
        reportError('Failed to move with the keyboard', error);
        useUiStore.getState().showToast(request.failMessage, 'error');
        return false;
    }
}

export function queueKeyboardMove(request: KeyboardMoveRequest): void {
    if (queuedMoves.length >= MAX_QUEUED_MOVES) return;
    queuedMoves.push(request);
    if (draining) return;
    draining = true;
    void (async () => {
        try {
            while (queuedMoves.length > 0) {
                const next = queuedMoves.shift()!;
                if (!await runQueuedMove(next)) queuedMoves.length = 0;
            }
        } finally {
            draining = false;
        }
    })();
}
