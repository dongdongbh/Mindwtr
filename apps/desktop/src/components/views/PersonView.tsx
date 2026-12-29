import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import {
    EMPTY_PERSON_AGENDA_ORDERS,
    PERSON_AGENDA_ORDER_STORAGE_KEY,
    PERSON_LATER_OPEN_STORAGE_KEY,
    applyPersonAgendaOrder,
    buildPersonSearchQuery,
    getPersonAgenda,
    getPersonNameKey,
    normalizePersonName,
    rememberPersonAgendaOrder,
    sanitizePersonAgendaOrders,
    tFallback,
    useTaskStore,
    type Task,
} from '@mindwtr/core';
import { ErrorBoundary } from '../ErrorBoundary';
import { useLanguage } from '../../contexts/language-context';
import { useLocalDayKey } from '../../hooks/useLocalDayKey';
import { usePersistedViewState } from '../../hooks/usePersistedViewState';
import { TaskGroupShowsContext } from '../Task/task-group-shows-context';
import { AgendaCollapsibleSection } from './agenda/AgendaSections';
import { DRAG_HANDLE_SPACER, SortableStoreTaskRow } from './list/SortableStoreTaskRow';
import { TaskReorderArea } from './list/TaskReorderArea';
import { StoreTaskItem } from './list/StoreTaskItem';
import { useTaskListScope } from './list/task-list-scope';
import { LIST_END_GAP } from './list/list-toolbar';
import { cn } from '../../lib/utils';

const SECTION_HEADING = 'text-sm uppercase tracking-wide text-foreground/90';

const sanitizeOpen = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

type PersonSectionProps = {
    heading: string;
    emptyLabel: string;
    tasks: Task[];
    children: ReactNode;
};

function PersonSection({ heading, emptyLabel, tasks, children }: PersonSectionProps) {
    const headingId = useId();
    return (
        <section aria-labelledby={headingId} className="space-y-3">
            <h3 id={headingId} className={cn('flex items-center gap-2 font-semibold', SECTION_HEADING)}>
                <span>{heading}</span>{' '}
                <span className="font-normal text-muted-foreground">({tasks.length})</span>
            </h3>
            {tasks.length === 0 ? (
                <p className="text-sm text-muted-foreground">{emptyLabel}</p>
            ) : (
                <div className="space-y-3">{children}</div>
            )}
        </section>
    );
}

type RowListProps = {
    tasks: Task[];
    firstIndex: number;
    selectedIndex: number;
    onSelectIndex: (index: number) => void;
};

function PersonRows({ tasks, firstIndex, selectedIndex, onSelectIndex, alignWithHandles }: RowListProps & { alignWithHandles: boolean }) {
    return tasks.map((task, offset) => (
        <StoreTaskItem
            key={task.id}
            taskId={task.id}
            isSelected={firstIndex + offset === selectedIndex}
            index={firstIndex + offset}
            onSelectIndex={onSelectIndex}
            enableDoubleClickEdit
            dragHandle={alignWithHandles ? DRAG_HANDLE_SPACER : undefined}
        />
    ));
}

function SortablePersonRows({ tasks, firstIndex, selectedIndex, onSelectIndex, onReorder }: RowListProps & {
    onReorder: (orderIds: string[]) => void;
}) {
    const { t } = useLanguage();
    const reorderLabel = tFallback(t, 'timeline.reorderTask', 'Reorder task');
    const groups = useMemo(() => [{ tasks }], [tasks]);

    return (
        <TaskReorderArea
            groups={groups}
            showDragCard={false}
            onReorder={(orderIds, movedId) => {
                onReorder(orderIds);
                onSelectIndex(firstIndex + orderIds.indexOf(movedId));
            }}
        >
            {tasks.map((task, offset) => (
                <SortableStoreTaskRow
                    key={task.id}
                    taskId={task.id}
                    dragAriaLabel={`${reorderLabel}: ${task.title}`}
                    isSelected={firstIndex + offset === selectedIndex}
                    index={firstIndex + offset}
                    onSelectIndex={onSelectIndex}
                    enableDoubleClickEdit
                />
            ))}
        </TaskReorderArea>
    );
}

export function PersonView({ personName }: { personName: string }) {
    const tasks = useTaskStore((state) => state.tasks);
    const { t } = useLanguage();
    const name = normalizePersonName(personName);
    const personKey = getPersonNameKey(name);
    const personShown = useMemo(() => ({ kind: 'person' as const, value: personKey }), [personKey]);
    const localDayKey = useLocalDayKey();
    const agenda = useMemo(() => getPersonAgenda(tasks, name), [tasks, name, localDayKey]);
    const [orders, setOrders] = usePersistedViewState(
        PERSON_AGENDA_ORDER_STORAGE_KEY,
        EMPTY_PERSON_AGENDA_ORDERS,
        sanitizePersonAgendaOrders,
    );
    const discuss = useMemo(() => applyPersonAgendaOrder(agenda.discuss, orders[personKey]), [agenda.discuss, orders, personKey]);
    const [laterOpen, setLaterOpen] = usePersistedViewState(PERSON_LATER_OPEN_STORAGE_KEY, false, sanitizeOpen);
    const orderedTasks = useMemo(
        () => [...agenda.waiting, ...discuss, ...(laterOpen ? agenda.later : [])],
        [agenda.waiting, agenda.later, discuss, laterOpen],
    );
    const saveDiscussOrder = useCallback((orderIds: string[]) => {
        setOrders((current) => rememberPersonAgendaOrder(current, personKey, orderIds));
    }, [personKey, setOrders]);
    const sortable = discuss.length > 1;
    const [selectedTaskIndex, setSelectedTaskIndex] = useState(0);
    useTaskListScope({
        getTasks: () => orderedTasks,
        getSelectedIndex: () => selectedTaskIndex,
        setSelectedIndex: setSelectedTaskIndex,
        t,
    });
    const laterLabel = tFallback(t, 'people.page.later', 'Later');
    const allTasksLabel = tFallback(t, 'people.page.allTasks', 'All tasks');
    const openSearch = () => {
        window.dispatchEvent(new CustomEvent('mindwtr:open-search', {
            detail: { query: buildPersonSearchQuery(name), includeCompleted: true },
        }));
    };

    return (
        <ErrorBoundary>
            <div className="flex flex-col gap-6">
                <header className="flex items-center justify-between gap-3">
                    <h2 className="min-w-0 truncate text-3xl font-bold tracking-tight">{name}</h2>
                    <button
                        type="button"
                        onClick={openSearch}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-muted/50 px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <Search className="h-3.5 w-3.5" aria-hidden="true" />
                        {allTasksLabel}
                    </button>
                </header>
                <TaskGroupShowsContext.Provider value={personShown}>
                    <div data-list-end className={cn(LIST_END_GAP, 'space-y-8')}>
                        <PersonSection
                            heading={tFallback(t, 'nav.waiting', 'Waiting For')}
                            emptyLabel={tFallback(t, 'people.page.waitingEmpty', 'Nothing you are waiting for.')}
                            tasks={agenda.waiting}
                        >
                            <PersonRows
                                tasks={agenda.waiting}
                                firstIndex={0}
                                selectedIndex={selectedTaskIndex}
                                onSelectIndex={setSelectedTaskIndex}
                                alignWithHandles={sortable}
                            />
                        </PersonSection>
                        <PersonSection
                            heading={tFallback(t, 'people.page.discuss', 'To discuss')}
                            emptyLabel={tFallback(t, 'people.page.discussEmpty', 'No next actions or Inbox items.')}
                            tasks={discuss}
                        >
                            {sortable ? (
                                <SortablePersonRows
                                    tasks={discuss}
                                    firstIndex={agenda.waiting.length}
                                    selectedIndex={selectedTaskIndex}
                                    onSelectIndex={setSelectedTaskIndex}
                                    onReorder={saveDiscussOrder}
                                />
                            ) : (
                                <PersonRows
                                    tasks={discuss}
                                    firstIndex={agenda.waiting.length}
                                    selectedIndex={selectedTaskIndex}
                                    onSelectIndex={setSelectedTaskIndex}
                                    alignWithHandles={false}
                                />
                            )}
                        </PersonSection>
                        {agenda.later.length > 0 && (
                            <section aria-label={`${laterLabel} (${agenda.later.length})`}>
                                <AgendaCollapsibleSection
                                    title={laterLabel}
                                    color={SECTION_HEADING}
                                    count={agenda.later.length}
                                    expanded={laterOpen}
                                    onToggle={() => setLaterOpen((open) => !open)}
                                    controlsId="person-later"
                                >
                                    <div className="space-y-3">
                                        <PersonRows
                                            tasks={agenda.later}
                                            firstIndex={agenda.waiting.length + discuss.length}
                                            selectedIndex={selectedTaskIndex}
                                            onSelectIndex={setSelectedTaskIndex}
                                            alignWithHandles={sortable}
                                        />
                                    </div>
                                </AgendaCollapsibleSection>
                            </section>
                        )}
                    </div>
                </TaskGroupShowsContext.Provider>
            </div>
        </ErrorBoundary>
    );
}
