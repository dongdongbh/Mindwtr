import type { QuickAddPreviewEntry } from '@mindwtr/core';
import { X } from 'lucide-react';

import { cn } from '../lib/utils';


const MAX_VISIBLE_ENTRIES = 8;

type QuickAddPreviewProps = {
    entries: QuickAddPreviewEntry[];
    className?: string;
    onKeepDateText?: (text: string) => void;
};


export function QuickAddPreview({ entries, className, onKeepDateText }: QuickAddPreviewProps) {
    const visible = entries.slice(0, MAX_VISIBLE_ENTRIES);
    const overflow = entries.length - visible.length;
    const announcement = [
        ...visible.filter((entry) => entry.kind !== 'title').map((entry) => (entry.label ? `${entry.label} ${entry.value}` : entry.value)),
        ...(overflow > 0 ? [`+${overflow}`] : []),
    ].join(', ');

    return (
        <div className={cn('flex flex-wrap items-center gap-1 text-[11px] leading-4', className)}>
            <span role="status" aria-live="polite" data-testid="quick-add-preview" className="sr-only">{announcement}</span>
            {visible.map(({ id, label, value, tone, keepAsText }) => (
                <span
                    key={id}
                    className={cn(
                        'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5',
                        tone === 'warning'
                            ? 'border-destructive/40 bg-destructive/10 text-destructive'
                            : 'border-border bg-muted/40 text-muted-foreground',
                    )}
                >
                    <span aria-hidden="true" className="inline-flex min-w-0 items-baseline gap-1">
                        {label ? <span className="shrink-0">{label}</span> : null}
                        <span className={cn('truncate font-medium', tone === 'warning' ? '' : 'text-foreground/80')}>
                            {value}
                        </span>
                    </span>
                    {keepAsText && onKeepDateText ? (
                        <button
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => onKeepDateText(keepAsText.text)}
                            aria-label={keepAsText.label}
                            title={keepAsText.label}
                            className="relative -mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors after:absolute after:-inset-1 after:content-[''] hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                    ) : null}
                </span>
            ))}
            {overflow > 0 ? (
                <span aria-hidden="true" className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-muted-foreground">
                    +{overflow}
                </span>
            ) : null}
        </div>
    );
}
