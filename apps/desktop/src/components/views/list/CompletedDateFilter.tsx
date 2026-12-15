import { useEffect, useRef, useState } from 'react';
import { COMPLETED_DATE_PRESETS, safeFormatDate, tFallback, type CompletedDateRange } from '@mindwtr/core';
import { cn } from '../../../lib/utils';
import { FILTER_OPTION_BASE, FilterCategory } from './FilterDisclosure';

const isCustomRange = (value: CompletedDateRange | undefined): value is { from?: string; to?: string } => (
    Boolean(value && !('preset' in value) && (value.from || value.to))
);

const formatSummary = (value: CompletedDateRange | undefined, t: (key: string) => string): string => {
    if (!value) return tFallback(t, 'filters.anyTime', 'Any time');
    if ('preset' in value) {
        return tFallback(t, `filters.datePreset.${value.preset}`, value.preset);
    }
    const from = value.from ? safeFormatDate(value.from, 'P', value.from) : '';
    const to = value.to ? safeFormatDate(value.to, 'P', value.to) : '';
    if (from && to) return `${from} - ${to}`;
    if (from) return `${tFallback(t, 'filters.after', 'After')} ${from}`;
    if (to) return `${tFallback(t, 'filters.before', 'Before')} ${to}`;
    return tFallback(t, 'filters.anyTime', 'Any time');
};

export function CompletedDateFilter({ id, value, onChange, expanded, onToggle, t }: {
    id: string;
    value?: CompletedDateRange;
    onChange: (value: CompletedDateRange | undefined) => void;
    expanded: boolean;
    onToggle: () => void;
    t: (key: string) => string;
}) {
    const hasCustomValue = isCustomRange(value);
    const [customOpen, setCustomOpen] = useState(hasCustomValue);
    const prevHadCustomRef = useRef(hasCustomValue);

    useEffect(() => {
        if (hasCustomValue) {
            setCustomOpen(true);
        } else if (value && 'preset' in value) {
            setCustomOpen(false);
        } else if (prevHadCustomRef.current && !value) {
            setCustomOpen(false);
        }
        prevHadCustomRef.current = hasCustomValue;
    }, [hasCustomValue, value]);

    const selectedPreset = value && 'preset' in value ? value.preset : undefined;
    const fromValue = hasCustomValue ? (value.from ?? '') : '';
    const toValue = hasCustomValue ? (value.to ?? '') : '';

    const updateCustomRange = (nextFrom: string, nextTo: string) => {
        const trimmedFrom = nextFrom.trim();
        const trimmedTo = nextTo.trim();
        if (!trimmedFrom && !trimmedTo) {
            setCustomOpen(false);
            onChange(undefined);
            return;
        }
        onChange({
            ...(trimmedFrom ? { from: trimmedFrom } : {}),
            ...(trimmedTo ? { to: trimmedTo } : {}),
        });
    };

    const handleFromChange = (nextFrom: string) => {
        const normalizedFrom = nextFrom.trim();
        const adjustedTo = normalizedFrom && toValue && normalizedFrom > toValue ? normalizedFrom : toValue;
        updateCustomRange(normalizedFrom, adjustedTo);
    };

    const handleToChange = (nextTo: string) => {
        const normalizedTo = nextTo.trim();
        const adjustedFrom = normalizedTo && fromValue && normalizedTo < fromValue ? normalizedTo : fromValue;
        updateCustomRange(adjustedFrom, normalizedTo);
    };

    const handleCustomToggle = () => {
        if (customOpen) {
            setCustomOpen(false);
            if (hasCustomValue) onChange(undefined);
            return;
        }
        setCustomOpen(true);
        if (selectedPreset) onChange(undefined);
    };

    return (
        <FilterCategory
            id={id}
            label={tFallback(t, 'filters.completedDate', 'Completed')}
            summary={formatSummary(value, t)}
            expanded={expanded}
            onToggle={onToggle}
        >
            <div className="space-y-2.5">
                <div className="flex flex-wrap gap-2">
                    {[undefined, ...COMPLETED_DATE_PRESETS].map((preset) => {
                        const selected = !customOpen && (preset ? selectedPreset === preset : !value);
                        return (
                            <button
                                key={preset ?? 'any'}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => {
                                    setCustomOpen(false);
                                    onChange(preset ? { preset } : undefined);
                                }}
                                className={cn(
                                    FILTER_OPTION_BASE,
                                    selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80',
                                )}
                            >
                                {tFallback(t, preset ? `filters.datePreset.${preset}` : 'filters.anyTime', preset ?? 'Any time')}
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        aria-pressed={customOpen}
                        onClick={handleCustomToggle}
                        className={cn(
                            FILTER_OPTION_BASE,
                            customOpen ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80',
                        )}
                    >
                        {tFallback(t, 'filters.customRange', 'Custom range')}
                    </button>
                </div>
                {customOpen && (
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                        <label className="flex items-center gap-1.5 text-xs text-muted-foreground" htmlFor={`${id}-from`}>
                            <span>{tFallback(t, 'filters.dateFrom', 'From')}</span>
                            <input
                                id={`${id}-from`}
                                type="date"
                                value={fromValue}
                                max={toValue || undefined}
                                onChange={(event) => handleFromChange(event.target.value)}
                                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs text-muted-foreground" htmlFor={`${id}-to`}>
                            <span>{tFallback(t, 'filters.dateTo', 'To')}</span>
                            <input
                                id={`${id}-to`}
                                type="date"
                                value={toValue}
                                min={fromValue || undefined}
                                onChange={(event) => handleToChange(event.target.value)}
                                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </label>
                    </div>
                )}
            </div>
        </FilterCategory>
    );
}
