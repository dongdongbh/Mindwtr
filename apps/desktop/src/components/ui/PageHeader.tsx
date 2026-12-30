import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { useIconsWhenTight } from '../../hooks/use-icons-when-tight';
import { cn } from '../../lib/utils';

export function PageTitle({ as: Heading = 'h2', className, children }: {
    as?: 'h1' | 'h2';
    className?: string;
    children: ReactNode;
}) {
    return (
        <Heading data-page-title className={cn('break-words text-2xl font-semibold tracking-tight text-foreground', className)}>
            {children}
        </Heading>
    );
}

export function PageHeader({ title, meta, children, toolbar }: {
    title: ReactNode;
    meta?: ReactNode;
    children?: ReactNode;
    toolbar?: ReactNode;
}) {
    const rowRef = useIconsWhenTight<HTMLDivElement>();
    return (
        <header className="space-y-3">
            <div ref={rowRef} className="toolbar-row min-h-8 !items-start">
                <div className="toolbar-row__text flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <PageTitle>{title}</PageTitle>
                    {meta && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" aria-live="polite">{meta}</div>}
                </div>
                {children}
            </div>
            {toolbar}
        </header>
    );
}

export function Toolbar({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    const rowRef = useIconsWhenTight<HTMLDivElement>();
    return <div {...rest} ref={rowRef} className={cn('toolbar-row', className)}>{children}</div>;
}
