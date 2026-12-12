import type { ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';

import { cn } from '../../../lib/utils';
import { useUiStore } from '../../../store/ui-store';

export function useIsFocusMode(): boolean {
    return useUiStore((state) => state.isFocusMode);
}

export function ViewChrome({ children }: { children: ReactNode }) {
    return useIsFocusMode() ? null : <>{children}</>;
}

type FocusModeFilterChipProps = {
    active: boolean;
    label?: string;
    onClear: () => void;
    className?: string;
    t: (key: string) => string;
};

export function FocusModeFilterChip({ active, label, onClear, className, t }: FocusModeFilterChipProps) {
    const isFocusMode = useIsFocusMode();
    if (!isFocusMode || !active) return null;
    return (
        <span
            role="status"
            data-testid="focus-mode-filter-chip"
            className={cn(
                'inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 py-0.5 pl-2 pr-0.5 text-xs font-medium text-primary sm:max-w-[420px]',
                className,
            )}
        >
            <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{label || t('filters.active')}</span>
            <span aria-hidden="true">·</span>
            <button
                type="button"
                onClick={onClear}
                aria-label={`${t('filters.clear')}: ${label || t('filters.active')}`}
                className="inline-flex min-h-6 shrink-0 items-center rounded-full px-2 underline-offset-2 hover:bg-primary/15 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
                {t('filters.clear')}
            </button>
        </span>
    );
}
