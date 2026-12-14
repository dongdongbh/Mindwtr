import { useId, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import {
    buildPersonSearchQuery,
    formatI18nTemplate,
    getPersonAgenda,
    normalizePersonName,
    tFallback,
    useTaskStore,
    type Task,
} from '@mindwtr/core';
import { ErrorBoundary } from '../ErrorBoundary';
import { useLanguage } from '../../contexts/language-context';
import { StoreTaskItem } from './list/StoreTaskItem';
import { useTaskListScope } from './list/task-list-scope';
import { LIST_END_GAP } from './list/list-toolbar';
import { cn } from '../../lib/utils';

type PersonSectionProps = {
    heading: string;
    emptyLabel: string;
    tasks: Task[];
    firstIndex: number;
    selectedIndex: number;
    onSelectIndex: (index: number) => void;
};

function PersonSection({ heading, emptyLabel, tasks, firstIndex, selectedIndex, onSelectIndex }: PersonSectionProps) {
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
                <div className="space-y-3">
                    {tasks.map((task, offset) => (
                        <StoreTaskItem
                            key={task.id}
                            taskId={task.id}
                            isSelected={firstIndex + offset === selectedIndex}
                            index={firstIndex + offset}
                            onSelectIndex={onSelectIndex}
                            enableDoubleClickEdit
                        />
                    ))}
                </div>
            )}
        </section>
    );
}

export function PersonView({ personName }: { personName: string }) {
    const tasks = useTaskStore((state) => state.tasks);
    const { t } = useLanguage();
    const name = normalizePersonName(personName);
    const agenda = useMemo(() => getPersonAgenda(tasks, name), [tasks, name]);
    const orderedTasks = useMemo(() => [...agenda.waiting, ...agenda.discuss], [agenda]);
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
                        firstIndex={0}
                        selectedIndex={selectedTaskIndex}
                        onSelectIndex={setSelectedTaskIndex}
                    />
                    <PersonSection
                        heading={named('people.page.discuss', 'To discuss with {{name}}')}
                        emptyLabel={named('people.page.discussEmpty', 'No next actions or Inbox items with {{name}}.')}
                        tasks={agenda.discuss}
                        firstIndex={agenda.waiting.length}
                        selectedIndex={selectedTaskIndex}
                        onSelectIndex={setSelectedTaskIndex}
                    />
                </div>
            </div>
        </ErrorBoundary>
    );
}
