import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import {
    DndContext,
    KeyboardSensor,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type Announcements,
    type DragEndEvent,
    type UniqueIdentifier,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
    buildPersonSearchQuery,
    formatI18nTemplate,
    getPersonAgenda,
    getPersonNameKey,
    normalizePersonName,
    tFallback,
    useTaskStore,
    type Task,
} from '@mindwtr/core';
import { ErrorBoundary } from '../ErrorBoundary';
import { useLanguage } from '../../contexts/language-context';
import { usePersistedViewState } from '../../hooks/usePersistedViewState';
import {
    EMPTY_PERSON_AGENDA_ORDERS,
    PERSON_AGENDA_ORDER_STORAGE_KEY,
    applyPersonAgendaOrder,
    rememberPersonAgendaOrder,
    sanitizePersonAgendaOrders,
} from '../../lib/person-agenda-order';
import { SortableStoreTaskRow } from './list/SortableStoreTaskRow';
import { StoreTaskItem } from './list/StoreTaskItem';
import { useTaskListScope } from './list/task-list-scope';
import { LIST_END_GAP } from './list/list-toolbar';
import { cn } from '../../lib/utils';

const HANDLE_SPACER = <span aria-hidden="true" className="block h-6 w-6" />;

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
            <h3 id={headingId} className="flex items-baseline gap-2 text-sm font-semibold uppercase tracking-wide text-foreground/90">
                <span>{heading}</span>{' '}
                <span className="text-muted-foreground">{tasks.length}</span>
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
            dragHandle={alignWithHandles ? HANDLE_SPACER : undefined}
        />
    ));
}

function SortablePersonRows({ tasks, firstIndex, selectedIndex, onSelectIndex, onReorder }: RowListProps & {
    onReorder: (orderIds: string[]) => void;
}) {
    const { t } = useLanguage();
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const ids = tasks.map((task) => task.id);
    const reorderLabel = tFallback(t, 'timeline.reorderTask', 'Reorder task');
    const describe = (activeId: UniqueIdentifier, atId: UniqueIdentifier) => formatI18nTemplate(
        tFallback(t, 'focus.reorderPosition', '{{title}}. Position {{position}} of {{count}}'),
        {
            title: tasks.find((task) => task.id === activeId)?.title ?? '',
            position: ids.indexOf(String(atId)) + 1,
            count: tasks.length,
        },
    );
    const announcements: Announcements = {
        onDragStart: ({ active }) => describe(active.id, active.id),
        onDragOver: ({ active, over }) => (over ? describe(active.id, over.id) : undefined),
        onDragEnd: ({ active, over }) => (over ? describe(active.id, over.id) : undefined),
        onDragCancel: ({ active }) => `${tFallback(t, 'common.cancel', 'Cancel')}. ${describe(active.id, active.id)}`,
    };
    const handleDragEnd = ({ active, over }: DragEndEvent) => {
        if (!over || active.id === over.id) return;
        const from = ids.indexOf(String(active.id));
        const to = ids.indexOf(String(over.id));
        if (from === -1 || to === -1) return;
        onReorder(arrayMove(ids, from, to));
        onSelectIndex(firstIndex + to);
    };

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            accessibility={{
                screenReaderInstructions: {
                    draggable: tFallback(t, 'timeline.reorderInstructions', 'Press Space to pick up a row, Up or Down to move within its group, Space to drop, or Escape to cancel.'),
                },
                announcements,
            }}
            onDragEnd={handleDragEnd}
        >
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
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
            </SortableContext>
        </DndContext>
    );
}

export function PersonView({ personName }: { personName: string }) {
    const tasks = useTaskStore((state) => state.tasks);
    const { t } = useLanguage();
    const name = normalizePersonName(personName);
    const personKey = getPersonNameKey(name);
    const agenda = useMemo(() => getPersonAgenda(tasks, name), [tasks, name]);
    const [orders, setOrders] = usePersistedViewState(
        PERSON_AGENDA_ORDER_STORAGE_KEY,
        EMPTY_PERSON_AGENDA_ORDERS,
        sanitizePersonAgendaOrders,
    );
    const discuss = useMemo(() => applyPersonAgendaOrder(agenda.discuss, orders[personKey]), [agenda.discuss, orders, personKey]);
    const orderedTasks = useMemo(() => [...agenda.waiting, ...discuss], [agenda.waiting, discuss]);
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
    const named = (key: string, fallback: string) => formatI18nTemplate(tFallback(t, key, fallback), { name });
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
                <div data-list-end className={cn(LIST_END_GAP, 'space-y-8')}>
                    <PersonSection
                        heading={named('people.page.waitingFor', 'Waiting for {{name}}')}
                        emptyLabel={named('people.page.waitingEmpty', 'Nothing you are waiting for from {{name}}.')}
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
                        heading={named('people.page.discuss', 'To discuss with {{name}}')}
                        emptyLabel={named('people.page.discussEmpty', 'No next actions or Inbox items with {{name}}.')}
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
                </div>
            </div>
        </ErrorBoundary>
    );
}
