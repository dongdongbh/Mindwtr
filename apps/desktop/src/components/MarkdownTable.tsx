import type { ComponentPropsWithoutRef } from 'react';

import { cn } from '../lib/utils';

export function MarkdownTable({ className, ...props }: ComponentPropsWithoutRef<'table'>) {
    return (
        <div
            data-markdown-table
            tabIndex={0}
            className="w-fit max-w-full overflow-x-auto rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
            <table className={cn('border-collapse text-start', className)} {...props} />
        </div>
    );
}

export function MarkdownTableHeaderCell({ className, ...props }: ComponentPropsWithoutRef<'th'>) {
    return (
        <th
            className={cn('border-b border-border bg-muted/60 px-2.5 py-1.5 text-start align-bottom font-semibold text-foreground [&:not(:first-child)]:border-s', className)}
            {...props}
        />
    );
}

export function MarkdownTableCell({ className, ...props }: ComponentPropsWithoutRef<'td'>) {
    return (
        <td
            className={cn('border-t border-border/60 px-2.5 py-1.5 text-start align-top [&:not(:first-child)]:border-s', className)}
            {...props}
        />
    );
}
