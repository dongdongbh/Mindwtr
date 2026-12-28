import { tFallback } from './i18n';
import type { NativeHostResult } from './native-host-contract';
import type { NativeFocusControlsInput } from './native-host-contract-focus-controls';
import { fail, isObjectRecord } from './native-host-contract-menu-views';
import { isNativeJsonWithinBytes } from './native-json';
import { createNativeRequestReceipts, runStoreWrite, settleWrite } from './native-request-receipts';
import {
    SAVED_FILTER_TASK_ORDER_LIMIT,
    findSavedFilterTaskOrder,
    getActiveSavedFilterTaskOrder,
    sortTasksBySavedFilterOrder,
} from './saved-filter-task-order';
import type { SavedFilterTaskOrderChange } from './saved-filter-task-order-plan';
import { useTaskStore } from './store';
import type { SavedFilter, Task, TaskStatus } from './types';

export type NativeSavedFilterTaskOrderSource =
    | { view: 'focus'; controls: NativeFocusControlsInput }
    | { view: 'contexts'; params: Record<string, unknown> };

export type NativeSavedFilterTaskOrderChange =
    | { type: 'activate' }
    | { type: 'deactivate' }
    | { type: 'move'; taskId: string; after: string | null; expected: string };

export type NativeSavedFilterTaskOrderRequest = {
    requestId: string;
    source: NativeSavedFilterTaskOrderSource;
    change: NativeSavedFilterTaskOrderChange;
};

export type NativeSavedFilterTaskOrderAcknowledgment = {
    type: NativeSavedFilterTaskOrderChange['type'];
    view: NativeSavedFilterTaskOrderSource['view'];
    savedFilterId: string;
};

export type NativeSavedFilterTasks = { filter: SavedFilter | null; tasks: Task[] };

export type NativeSavedFilterTaskOrderView = {
    title: string;
    orderToken: string;
    items: { type: 'task'; row: { id: string; title: string; status: TaskStatus } }[];
};

export type NativeSavedFilterReorderLabels = { label: string; screenHint: string };

export type NativeSavedFilterTaskOrderDeps = {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    requestIdPattern: RegExp;
    enabled: boolean;
    focusTasks: (controls: unknown) => NativeSavedFilterTasks | null;
    contextsTasks: (params: Record<string, unknown>) => NativeHostResult<NativeSavedFilterTasks>;
};

export const getNativeSavedFilterReorderLabels = (t: (key: string) => string): NativeSavedFilterReorderLabels => ({
    label: tFallback(t, 'projects.reorderTasks', 'Reorder'),
    screenHint: tFallback(t, 'focus.reorderScreenHint', 'Opens a focused screen for reordering these tasks'),
});

const isTaskId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;

const readChange = (value: unknown): NativeSavedFilterTaskOrderChange | null => {
    if (!isObjectRecord(value)) return null;
    if (value.type === 'activate' || value.type === 'deactivate') return { type: value.type };
    if (value.type !== 'move' || !isTaskId(value.taskId) || (value.after !== null && !isTaskId(value.after))
        || value.taskId === value.after || typeof value.expected !== 'string') return null;
    return { type: 'move', taskId: value.taskId, after: value.after, expected: value.expected };
};

const CHANGE_KEYS: Record<NativeSavedFilterTaskOrderChange['type'], readonly string[]> = {
    activate: ['type'], deactivate: ['type'], move: ['type', 'taskId', 'after', 'expected'],
};

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => (
    Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
);

const readSourceFilterId = (source: unknown): string | null => {
    if (!isObjectRecord(source)) return null;
    const [listKey, list] = source.view === 'focus' ? ['controls', source.controls] : ['params', source.params];
    if ((source.view !== 'focus' && source.view !== 'contexts') || !hasExactKeys(source, ['view', listKey as string])) return null;
    return isObjectRecord(list) && isTaskId(list.savedFilterId) ? list.savedFilterId : null;
};

const savedFilters = () => useTaskStore.getState().settings.savedFilters;

const orderTokenOf = (filterId: string): string => String(findSavedFilterTaskOrder(savedFilters(), filterId)?.updatedAt ?? '');

export function createSavedFilterTaskOrderMethods(deps: NativeSavedFilterTaskOrderDeps) {
    const receipts = createNativeRequestReceipts({
        save: async () => {
            try {
                if (useTaskStore.getState().persistenceFailure) await useTaskStore.getState().retryPersistence();
            } catch (error) {
                return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
            }
            return deps.save();
        },
    });

    const shownTasks = (source: unknown): NativeHostResult<NativeSavedFilterTasks> => {
        const shown = isObjectRecord(source) && source.view === 'focus' ? deps.focusTasks(source.controls) : null;
        if (shown) return { ok: true, value: shown };
        if (isObjectRecord(source) && source.view === 'contexts' && isObjectRecord(source.params)) return deps.contextsTasks(source.params);
        return fail('INVALID_INPUT', 'The Focus controls or the Contexts params are required');
    };

    const inOrder = (tasks: readonly Task[], taskOrder: readonly string[]): Task[] => (
        sortTasksBySavedFilterOrder([...new Map(tasks.map((task) => [task.id, task])).values()], taskOrder)
    );

    const isInPlace = (source: unknown, change: NativeSavedFilterTaskOrderChange): boolean => {
        const shown = shownTasks(source);
        if (!shown.ok || !shown.value.filter) return false;
        const taskOrder = getActiveSavedFilterTaskOrder(savedFilters(), shown.value.filter.id);
        if (change.type !== 'move') return (taskOrder !== null) === (change.type === 'activate');
        if (!taskOrder) return false;
        const ids = inOrder(shown.value.tasks, taskOrder).map(({ id }) => id);
        const place = ids.indexOf(change.taskId);
        return place >= 0 && (change.after === null ? place === 0 : place > 0 && ids[place - 1] === change.after);
    };

    const writeChange = async <T,>(source: unknown, change: NativeSavedFilterTaskOrderChange, reply: (changed: boolean) => T) => {
        const shown = shownTasks(source);
        if (!shown.ok) return shown;
        const { filter, tasks } = shown.value;
        if (!filter) return fail('INVALID_INPUT', 'My order needs a saved filter');
        let stored: SavedFilterTaskOrderChange;
        if (change.type === 'move') {
            const taskOrder = getActiveSavedFilterTaskOrder(savedFilters(), filter.id);
            const ids = taskOrder ? inOrder(tasks, taskOrder).map(({ id }) => id) : [];
            if (change.expected !== orderTokenOf(filter.id) || !ids.includes(change.taskId)
                || (change.after !== null && !ids.includes(change.after))) {
                return fail('STALE_REVISION', 'My order changed; read it again');
            }
            const orderedIds = ids.filter((id) => id !== change.taskId);
            orderedIds.splice(change.after === null ? 0 : orderedIds.indexOf(change.after) + 1, 0, change.taskId);
            stored = { type: 'move', orderedIds };
        } else {
            stored = change;
        }
        let changed = true;
        const written = await runStoreWrite(async () => {
            ({ changed } = await useTaskStore.getState().changeSavedFilterTaskOrder({
                filterId: filter.id, change: stored, shownIds: tasks.map(({ id }) => id),
            }));
        });
        return settleWrite(written, reply(changed));
    };

    return {
        getSavedFilterTaskOrder(input: { source: NativeSavedFilterTaskOrderSource }): NativeHostResult<{ order: NativeSavedFilterTaskOrderView | null }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const shown = shownTasks(isObjectRecord(input) ? input.source : undefined);
            if (!shown.ok) return shown;
            const { filter, tasks } = shown.value;
            const taskOrder = deps.enabled && filter ? getActiveSavedFilterTaskOrder(savedFilters(), filter.id) : null;
            if (!filter || !taskOrder) return { ok: true, value: { order: null } };
            return {
                ok: true,
                value: {
                    order: {
                        title: filter.name,
                        orderToken: orderTokenOf(filter.id),
                        items: inOrder(tasks, taskOrder).slice(0, SAVED_FILTER_TASK_ORDER_LIMIT)
                            .map(({ id, title, status }) => ({ type: 'task', row: { id, title, status } })),
                    },
                },
            };
        },

        async changeSavedFilterTaskOrder(input: NativeSavedFilterTaskOrderRequest): Promise<NativeHostResult<{ changed: boolean }>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const change = isObjectRecord(input) ? readChange(input.change) : null;
            if (!deps.enabled || !change) return fail('INVALID_INPUT', 'A request UUID, the list and a change of its order are required');
            return receipts.run(input.requestId, JSON.stringify(['savedFilterTaskOrder', input.source, change]), async () => (
                writeChange(input.source, change, (changed) => ({ changed }))
            ));
        },

        validateSavedFilterTaskOrderWrite(input: unknown): NativeHostResult<NativeSavedFilterTaskOrderAcknowledgment> {
            const change = isObjectRecord(input) ? readChange(input.change) : null;
            const savedFilterId = isObjectRecord(input) ? readSourceFilterId(input.source) : null;
            if (!deps.enabled || !isObjectRecord(input) || !hasExactKeys(input, ['requestId', 'source', 'change'])
                || typeof input.requestId !== 'string' || !deps.requestIdPattern.test(input.requestId)
                || !change || !hasExactKeys(input.change as Record<string, unknown>, CHANGE_KEYS[change.type])
                || savedFilterId === null || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A request UUID, the list of a saved filter and a change of its order are required');
            }
            return { ok: true, value: { type: change.type, view: (input.source as NativeSavedFilterTaskOrderSource).view, savedFilterId } };
        },

        probeSavedFilterTaskOrderOutcome(input: NativeSavedFilterTaskOrderRequest): NativeHostResult<NativeSavedFilterTaskOrderAcknowledgment> {
            const checked = this.validateSavedFilterTaskOrderWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            return isInPlace(input.source, input.change) ? checked : fail('STALE_REVISION', 'The change of My order is not present');
        },

        async writeSavedFilterTaskOrder(input: NativeSavedFilterTaskOrderRequest): Promise<NativeHostResult<NativeSavedFilterTaskOrderAcknowledgment>> {
            const checked = this.validateSavedFilterTaskOrderWrite(input);
            if (!checked.ok) return checked;
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            return receipts.run(input.requestId, JSON.stringify(['checkedSavedFilterTaskOrder', input]), async () => (
                isInPlace(input.source, input.change) ? checked : writeChange(input.source, input.change, () => checked.value)
            ));
        },
    };
}
