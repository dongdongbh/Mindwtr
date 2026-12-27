import { useCallback, useMemo } from 'react';
import { getActiveSavedFilterTaskOrder, tFallback, useTaskStore, type SavedFilterTaskOrderChange, type Task } from '@mindwtr/core';
import { useLanguage } from '../../../contexts/language-context';
import { planKeyboardMove, type KeyboardMove, type ReorderDirection } from '../../../lib/keyboard-reorder';
import { reportError } from '../../../lib/report-error';

export type TaskLists = readonly (readonly Task[])[];

const idsOf = (tasks: readonly Task[]): string[] => tasks.map((task) => task.id);

export function useSavedFilterTaskOrder(filterId: string | null | undefined) {
    const { t } = useLanguage();
    const savedFilters = useTaskStore((state) => state.settings?.savedFilters);
    const taskOrder = useMemo(() => getActiveSavedFilterTaskOrder(savedFilters, filterId), [filterId, savedFilters]);

    const changeOrder = useCallback(async (change: SavedFilterTaskOrderChange, lists: TaskLists): Promise<boolean> => {
        if (!filterId) return false;
        const { changed } = await useTaskStore.getState().changeSavedFilterTaskOrder({ filterId, change, shownIds: lists.flatMap(idsOf) });
        return changed;
    }, [filterId]);

    const turnOn = useCallback((lists: TaskLists) => {
        void changeOrder({ type: 'activate' }, lists).catch((error) => reportError('Failed to turn on My order', error));
    }, [changeOrder]);

    const turnOff = useCallback(() => changeOrder({ type: 'deactivate' }, []), [changeOrder]);

    const saveDrop = useCallback((lists: TaskLists, orderedIds: string[]) => {
        void changeOrder({ type: 'move', orderedIds }, lists).catch((error) => reportError('Failed to save My order', error, {
            userMessage: tFallback(t, 'projects.taskMoveFailed', 'Failed to move task'),
        }));
    }, [changeOrder, t]);

    const planMove = (
        lists: TaskLists,
        openLists: TaskLists,
        taskIds: string[],
        direction: ReorderDirection,
    ): KeyboardMove | 'sorted' | null => {
        const list = taskOrder && openLists.map(idsOf).find((ids) => taskIds.some((id) => ids.includes(id)));
        if (!list) return 'sorted';
        const next = taskIds.every((id) => list.includes(id)) ? planKeyboardMove([list], taskIds, direction)?.groups[0] : undefined;
        if (!next) return null;
        return {
            mergeKey: `saved-filter-order:${filterId}:${taskIds.join(',')}`,
            position: next.indexOf(taskIds[0]) + 1,
            count: next.length,
            commit: async () => {
                if (!await changeOrder({ type: 'move', orderedIds: next }, lists)) throw new Error('My order did not change');
            },
            restore: () => changeOrder({ type: 'move', orderedIds: list }, lists),
        };
    };

    return { taskOrder, turnOn, turnOff, saveDrop, planMove };
}
