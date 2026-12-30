import type { ReactNode } from 'react';
import { ArrowUpDown } from 'lucide-react';
import {
    DONE_TASK_LIST_SORT_OPTIONS,
    TASK_LIST_SORT_OPTIONS,
    getTaskSortByLabel,
    hasTaskEnergyLevel,
    resolveFeatureFlags,
    tFallback,
    useTaskStore,
    type SortField,
    type TaskSortBy,
} from '@mindwtr/core';
import { cn } from '../../../lib/utils';
import { ToolbarSelect } from './ToolbarSelect';


export const TOOLBAR_CONTROL_BASE = 'h-8 whitespace-nowrap text-xs border transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40';
export const TOOLBAR_CONTROL_MUTED = 'bg-card text-muted-foreground border-border hover:bg-muted/70 hover:text-foreground';
export const TOOLBAR_CONTROL_ACTIVE = 'bg-primary/10 text-primary border-primary';


export const VIEW_FILTER_INPUT = 'h-8 w-full rounded-md border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30';


export const LIST_END_GAP = 'pb-4';

export { DONE_TASK_LIST_SORT_OPTIONS, TASK_LIST_SORT_OPTIONS };

type ToolbarButtonProps = {
    active?: boolean;
    badge?: ReactNode;
    children: ReactNode;
    disabled?: boolean;
    icon?: ReactNode;
    onClick: () => void;
    title?: string;
    value?: string;
    'aria-controls'?: string;
    'aria-expanded'?: boolean;
    'aria-pressed'?: boolean;
    'data-task-selection-toggle'?: boolean;
    'data-view-filter-toggle'?: boolean;
};


export function ToolbarButton({ active = false, badge, children, disabled = false, icon, onClick, title, value, ...aria }: ToolbarButtonProps) {
    const name = title ?? (typeof children === 'string' ? children : undefined);
    const nameWithValue = value ? `${name}: ${value}` : undefined;
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            title={nameWithValue ?? name}
            aria-label={nameWithValue}
            {...aria}
            className={cn(
                TOOLBAR_CONTROL_BASE,
                'relative inline-flex shrink-0 items-center gap-1.5 rounded-md px-2',
                active || value ? TOOLBAR_CONTROL_ACTIVE : TOOLBAR_CONTROL_MUTED,
                'disabled:cursor-not-allowed disabled:opacity-50',
            )}
        >
            {icon}
            <span data-toolbar-label={icon ? '' : undefined}>{children}</span>
            {badge}
        </button>
    );
}

type SortBySelectProps<Sort extends SortField> = {
    value: Sort;
    defaultValue?: Sort;
    onChange: (value: Sort) => void;
    t: (key: string) => string;
    className?: string;
    iconTestId?: string;

    options?: readonly Sort[];

    inheritOption?: { label: string; selected: boolean; onSelect: () => void };
};

const INHERIT_SORT_VALUE = '__inherit';


export function SortBySelect<Sort extends SortField = TaskSortBy>({ value, defaultValue, onChange, t, className, iconTestId, options, inheritOption }: SortBySelectProps<Sort>) {
    const sortLabel = tFallback(t, 'sort.label', 'Sort');


    const { timeEstimatesEnabled, prioritiesEnabled } = useTaskStore((state) => {
        const flags = resolveFeatureFlags(state.settings);
        return { timeEstimatesEnabled: flags.timeEstimates, prioritiesEnabled: flags.priorities };
    });
    const energyInUse = useTaskStore((state) => hasTaskEnergyLevel(state.tasks));
    const sortOptions = (options ?? TASK_LIST_SORT_OPTIONS).filter(
        (option) => (option !== 'timeEstimate' || timeEstimatesEnabled)
            && (option !== 'priority' || prioritiesEnabled)
            && (option !== 'energy' || energyInUse)
    );
    return (
        <ToolbarSelect
            compact
            active={defaultValue !== undefined && value !== defaultValue}
            className={cn('w-auto max-w-full min-w-0', className)}
            label={sortLabel}
            icon={(
                <ArrowUpDown
                    className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                    data-testid={iconTestId}
                />
            )}
            value={inheritOption?.selected ? INHERIT_SORT_VALUE : value}
            options={[
                ...(inheritOption ? [{ value: INHERIT_SORT_VALUE, label: inheritOption.label }] : []),
                ...sortOptions.map((option) => ({
                    value: option,
                    label: getTaskSortByLabel(option, t),
                })),
            ]}
            onChange={(next) => (next === INHERIT_SORT_VALUE ? inheritOption?.onSelect() : onChange(next as Sort))}
        />
    );
}
