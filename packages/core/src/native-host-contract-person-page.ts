import { DEFAULT_GLOBAL_SEARCH_FILTERS, type GlobalSearchFilterState } from './global-search-model';
import { tFallback } from './i18n';
import type { NativeHostResult, NativeTaskRow } from './native-host-contract';
import { NATIVE_HOST_CONTRACT_VERSION } from './native-host-contract';
import { fail, isObjectRecord, isPaging, isText, page, paramsKey, type MenuViewDeps } from './native-host-contract-menu-views';
import { getNativeSavedFilterReorderLabels, type NativeSavedFilterReorderLabels } from './native-host-contract-saved-filter-task-order';
import { applyPersonAgendaOrder, parsePersonAgendaOrders, rememberPersonAgendaOrder } from './person-agenda-order';
import { buildPersonSearchQuery, getPersonAgenda, getPersonNameKey, normalizePersonName } from './people';
import { useTaskStore } from './store';
import type { Task, TaskStatus } from './types';

export type NativePersonPageSectionId = 'waiting' | 'discuss' | 'later';

export type NativePersonPageItem =
    | { type: 'section'; id: NativePersonPageSectionId; title: string; count: number; muted: false; collapsible: boolean; collapsed: boolean }
    | { type: 'empty'; id: NativePersonPageSectionId; message: string }
    | { type: 'task'; row: NativeTaskRow; groupId: NativePersonPageSectionId };

export type NativePersonPage = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    total: number;
    person: string;
    items: NativePersonPageItem[];
    reorder: NativeSavedFilterReorderLabels | null;
    allTasks: { label: string; query: string; filters: GlobalSearchFilterState };
};

export type NativePersonPageOrder = {
    title: string;
    items: { type: 'task'; row: { id: string; title: string; status: TaskStatus } }[];
    order: string | null;
};

type PageEntry = Exclude<NativePersonPageItem, { type: 'task' }> | { type: 'task'; task: Task; groupId: NativePersonPageSectionId };

const isStoredOrder = (value: unknown): value is string | null | undefined => value === undefined || value === null || typeof value === 'string';

const readPerson = (value: unknown): string => (isText(value) ? normalizePersonName(value) : '');

const readAgenda = (person: string, order: string | null | undefined, now: Date) => {
    const agenda = getPersonAgenda(useTaskStore.getState().tasks, person, now);
    const orders = parsePersonAgendaOrders(order);
    return { ...agenda, orders, discuss: applyPersonAgendaOrder(agenda.discuss, orders[getPersonNameKey(person)]) };
};

export function createPersonPageMethods(deps: Pick<MenuViewDeps, 'readiness' | 'revision' | 't' | 'rows'>) {
    let built: { key: string; entries: PageEntry[]; reorderable: boolean } | null = null;

    const buildEntries = (person: string, order: string | null | undefined, laterOpen: boolean, now: Date) => {
        const t = deps.t();
        const { waiting, discuss, later } = readAgenda(person, order, now);
        const rows = (groupId: NativePersonPageSectionId, tasks: readonly Task[]) => tasks.map((task): PageEntry => ({ type: 'task', task, groupId }));
        const section = (id: NativePersonPageSectionId, title: string, tasks: readonly Task[], emptyMessage: string): PageEntry[] => [
            { type: 'section', id, title, count: tasks.length, muted: false, collapsible: false, collapsed: false },
            ...(tasks.length ? rows(id, tasks) : [{ type: 'empty' as const, id, message: emptyMessage }]),
        ];
        return {
            entries: [
                ...section('waiting', tFallback(t, 'nav.waiting', 'Waiting For'), waiting,
                    tFallback(t, 'people.page.waitingEmpty', 'Nothing you are waiting for.')),
                ...section('discuss', tFallback(t, 'people.page.discuss', 'To discuss'), discuss,
                    tFallback(t, 'people.page.discussEmpty', 'No next actions or Inbox items.')),
                ...(later.length ? [
                    { type: 'section' as const, id: 'later' as const, title: tFallback(t, 'people.page.later', 'Later'), count: later.length,
                        muted: false as const, collapsible: true, collapsed: !laterOpen },
                    ...(laterOpen ? rows('later', later) : []),
                ] : []),
            ],
            reorderable: discuss.length > 1,
        };
    };

    return {
        getPersonPage(input: {
            person: string; order?: string | null; laterOpen?: boolean; offset: number; limit: number; revision?: string;
        }): NativeHostResult<NativePersonPage> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const person = isObjectRecord(input) ? readPerson(input.person) : '';
            if (!person || !isStoredOrder(input.order) || !isPaging(input)
                || (input.laterOpen !== undefined && typeof input.laterOpen !== 'boolean')) {
                return fail('INVALID_INPUT', 'A person, the saved order, the state of Later, a valid offset, a bounded limit and the revision for later pages are required');
            }
            const now = new Date();
            const laterOpen = input.laterOpen === true;
            const revision = `${deps.revision(now)}:${paramsKey(['person', person, input.order ?? null, laterOpen])}`;
            if (input.revision !== undefined && input.revision !== revision) {
                return fail('STALE_REVISION', 'The person page changed; restart paging from offset zero');
            }
            if (built?.key !== revision) built = { key: revision, ...buildEntries(person, input.order, laterOpen, now) };
            const { entries, reorderable } = built;
            const shown = page(entries, input);
            const tasks = shown.flatMap((entry) => (entry.type === 'task' ? [entry.task] : []));
            const personShown = { kind: 'person' as const, value: getPersonNameKey(person) };
            const rows = deps.rows(tasks, now, tasks.map(() => personShown), { waitingSince: true });
            const t = deps.t();
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    revision,
                    total: entries.length,
                    person,
                    items: shown.map((entry) => (entry.type === 'task' ? { type: 'task', row: rows.shift()!, groupId: entry.groupId } : entry)),
                    reorder: reorderable ? getNativeSavedFilterReorderLabels(t) : null,
                    allTasks: { label: tFallback(t, 'people.page.allTasks', 'All tasks'), query: buildPersonSearchQuery(person),
                        filters: { ...DEFAULT_GLOBAL_SEARCH_FILTERS, includeCompleted: true } },
                },
            };
        },

        getPersonPageOrder(input: {
            person: string; order?: string | null; move?: { taskId: string; after: string | null };
        }): NativeHostResult<NativePersonPageOrder> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const person = isObjectRecord(input) ? readPerson(input.person) : '';
            const move = person ? input.move : undefined;
            if (!person || !isStoredOrder(input.order) || (move !== undefined && (!isObjectRecord(move) || !isText(move.taskId)
                || (move.after !== null && !isText(move.after)) || move.taskId === move.after))) {
                return fail('INVALID_INPUT', 'A person, the saved order and a move of one of the topics are required');
            }
            const { discuss, orders } = readAgenda(person, input.order, new Date());
            let topics = discuss;
            let order = input.order ?? null;
            if (move) {
                const moved = discuss.find(({ id }) => id === move.taskId);
                const others = discuss.filter((task) => task !== moved);
                const after = move.after === null ? -1 : others.findIndex(({ id }) => id === move.after);
                if (!moved || (move.after !== null && after < 0)) return fail('STALE_REVISION', 'The topics changed; read them again');
                topics = [...others.slice(0, after + 1), moved, ...others.slice(after + 1)];
                order = JSON.stringify(rememberPersonAgendaOrder(orders, getPersonNameKey(person), topics.map(({ id }) => id)));
            }
            return {
                ok: true,
                value: {
                    title: tFallback(deps.t(), 'people.page.discuss', 'To discuss'),
                    items: topics.map(({ id, title, status }) => ({ type: 'task', row: { id, title, status } })),
                    order,
                },
            };
        },
    };
}
