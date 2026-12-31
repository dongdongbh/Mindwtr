import { isAreaFilterSelectionActive } from '@mindwtr/core';
import { Check, Layers } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';

import { describeAreaSelection, EMPTY_AREA_SELECTION } from '../../lib/area-selection';
import { cn } from '../../lib/utils';
import { SidebarAreaRows, type SidebarAreaRowsProps } from './SidebarAreaRows';

const WINDOW_MARGIN_PX = 8;

const OPTION_SELECTOR = '[data-area-filter-all], [data-sidebar-area]';

const isInsideAreaMenu = (target: EventTarget): boolean =>
    target instanceof Element && target.closest('[data-sidebar-area-menu]') !== null;

export function SidebarAreaFilter(rows: Omit<SidebarAreaRowsProps, 'actionsAlwaysVisible'>) {
    const { options, selection, onChange, labels } = rows;
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const [dropdownStyle, setDropdownStyle] = useState<CSSProperties>({});

    const isActive = isAreaFilterSelectionActive(selection);
    const triggerLabel = `${labels.areaFilter}: ${describeAreaSelection(selection, options, labels)}`;

    useLayoutEffect(() => {
        if (!open) return;
        const place = () => {
            const triggerTop = containerRef.current?.getBoundingClientRect().top ?? 0;
            const height = dropdownRef.current?.getBoundingClientRect().height ?? 0;
            const lowestTop = window.innerHeight - WINDOW_MARGIN_PX - height;
            const top = Math.max(WINDOW_MARGIN_PX, Math.min(triggerTop, lowestTop));
            setDropdownStyle({ top: top - triggerTop });
        };
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [open, options.length]);

    useEffect(() => {
        if (!open) return;
        const handleClick = (event: MouseEvent) => {
            const target = event.target as Node;
            if (!containerRef.current?.contains(target) && !isInsideAreaMenu(target)) setOpen(false);
        };
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, [open]);

    const focusOption = (direction: 1 | -1) => {
        const items = Array.from(dropdownRef.current?.querySelectorAll<HTMLElement>(OPTION_SELECTOR) ?? []);
        if (items.length === 0) return;
        const focusedRow = document.activeElement?.closest('[data-area-filter-row], [data-area-filter-all]');
        const index = items.findIndex((item) => focusedRow?.contains(item));
        const startIndex = index < 0 && direction > 0 ? -1 : Math.max(index, 0);
        items[(startIndex + direction + items.length) % items.length].focus();
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!open || isInsideAreaMenu(event.target)) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            triggerRef.current?.focus();
            return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        focusOption(event.key === 'ArrowDown' ? 1 : -1);
    };

    return (
        <div ref={containerRef} className="relative" onKeyDown={handleKeyDown}>
            <button
                ref={triggerRef}
                type="button"
                onClick={() => setOpen((previous) => !previous)}
                className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted/40 text-foreground hover:bg-accent hover:text-accent-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                aria-haspopup="true"
                aria-expanded={open}
                aria-label={triggerLabel}
                title={triggerLabel}
            >
                <span className="relative">
                    <Layers className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {isActive && (
                        <span className="absolute -right-1.5 -top-1.5 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                    )}
                </span>
            </button>
            {open && (
                <div
                    ref={dropdownRef}
                    style={{ ...dropdownStyle, maxHeight: `calc(100vh - ${WINDOW_MARGIN_PX * 2}px)` }}
                    className="absolute left-full top-0 z-50 ml-2 flex w-60 flex-col rounded-lg border border-border bg-popover p-1 shadow-lg"
                >
                    <div role="group" aria-label={labels.areaFilter} className="scroll-edge-shadows min-h-0 overflow-y-auto rounded-md [--surface:hsl(var(--popover))]">
                        <button
                            type="button"
                            data-area-filter-all
                            onClick={() => onChange(EMPTY_AREA_SELECTION)}
                            aria-pressed={!isActive}
                            className={cn(
                                'flex h-nav-row w-full items-center justify-between gap-2 rounded-md pl-2.5 pr-9 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
                                isActive ? 'text-muted-foreground hover:bg-accent/70 hover:text-foreground' : 'text-primary hover:bg-accent/70',
                            )}
                        >
                            <span className="truncate">{labels.allAreas}</span>
                            {!isActive && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                        </button>
                        <SidebarAreaRows {...rows} actionsAlwaysVisible />
                    </div>
                </div>
            )}
        </div>
    );
}
