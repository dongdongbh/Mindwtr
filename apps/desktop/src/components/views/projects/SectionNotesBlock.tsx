import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tFallback } from '@mindwtr/core';
import { Markdown } from '../../Markdown';
import { cn } from '../../../lib/utils';

type SectionNotesBlockProps = {
    markdown: string;
    readOnly: boolean;
    compactPadding?: boolean;
    onEdit: () => void;
    t: (key: string) => string;
};

export function SectionNotesBlock({
    markdown,
    readOnly,
    compactPadding = false,
    onEdit,
    t,
}: SectionNotesBlockProps) {
    const contentRef = useRef<HTMLDivElement | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [isOverflowing, setIsOverflowing] = useState(false);

    useEffect(() => {
        setExpanded(false);
    }, [markdown]);

    useLayoutEffect(() => {
        const element = contentRef.current;
        if (!element) return;
        const measure = () => {
            if (expanded) return;
            setIsOverflowing(element.scrollHeight > element.clientHeight + 2);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [expanded, markdown]);

    const moreLabel = tFallback(t, 'common.more', 'More');
    const lessLabel = tFallback(t, 'common.less', 'Less');

    return (
        <div
            data-section-notes-body
            onDoubleClick={(event) => {
                if (readOnly) return;
                const target = event.target as HTMLElement | null;
                if (target?.closest('a, button, input')) return;
                onEdit();
            }}
            className={cn(
                'border-b border-border/50 py-2 text-xs text-muted-foreground',
                compactPadding ? 'px-3' : 'px-1',
            )}
        >
            <div
                ref={contentRef}
                data-section-notes-content
                className={cn(!expanded && 'max-h-[8.5rem] overflow-hidden')}
            >
                <Markdown
                    markdown={markdown}
                    className="space-y-1 text-xs leading-relaxed text-muted-foreground [&_h3]:text-xs [&_h4]:text-xs [&_h5]:text-xs [&_pre]:p-2"
                />
            </div>
            {(isOverflowing || expanded) && (
                <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((prev) => !prev)}
                    className="mt-1.5 inline-flex items-center rounded text-[11px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                    {expanded ? lessLabel : moreLabel}
                </button>
            )}
        </div>
    );
}
