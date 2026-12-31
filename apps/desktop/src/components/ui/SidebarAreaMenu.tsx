import { Check } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import { useMenuKeyboard } from '../../hooks/use-menu-keyboard';
import { isImeComposing } from '../../lib/ime';
import { cn } from '../../lib/utils';
import { getProjectMenuStyle } from '../views/projects/project-menu-position';

export type AreaMenuAnchor =
    | { kind: 'element'; element: HTMLElement }
    | { kind: 'pointer'; x: number; y: number; element: HTMLElement };

interface SidebarAreaMenuProps {
    anchor: AreaMenuAnchor;
    areaLabel: string;
    items: { label: string; checked: boolean; onSelect: () => void }[];
    onClose: () => void;
}

function anchorRect(anchor: AreaMenuAnchor, panelWidth: number) {
    if (anchor.kind === 'element') return anchor.element.getBoundingClientRect();
    return { left: anchor.x, right: anchor.x + panelWidth, top: anchor.y, bottom: anchor.y, width: panelWidth, height: 0 };
}

export function SidebarAreaMenu({ anchor, areaLabel, items, onClose }: SidebarAreaMenuProps) {
    const panelRef = useRef<HTMLDivElement | null>(null);
    const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0 });

    useLayoutEffect(() => {
        const place = () => {
            const panelRect = panelRef.current?.getBoundingClientRect();
            if (!panelRect) return;
            setStyle(getProjectMenuStyle(anchorRect(anchor, panelRect.width), panelRect, window.innerWidth, window.innerHeight));
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [anchor]);

    const closeToAnchor = () => {
        onClose();
        anchor.element.focus();
    };
    useMenuKeyboard(true, panelRef, closeToAnchor);

    useEffect(() => {
        const closeFromOutside = (event: MouseEvent) => {
            if (!panelRef.current?.contains(event.target as Node)) onClose();
        };
        window.addEventListener('mousedown', closeFromOutside);
        return () => window.removeEventListener('mousedown', closeFromOutside);
    }, [onClose]);

    const keepKeyInsideMenu = (event: KeyboardEvent) => {
        if (isImeComposing(event) || (event.key !== 'Escape' && event.key !== 'Tab')) return;
        event.preventDefault();
        closeToAnchor();
    };

    return createPortal(
        <div
            ref={panelRef}
            role="menu"
            aria-label={areaLabel}
            data-sidebar-area-menu
            style={style}
            onKeyDown={keepKeyInsideMenu}
            onContextMenu={(event) => event.preventDefault()}
            className="z-50 min-w-[200px] max-w-xs overscroll-contain rounded-md border border-border bg-card p-1 shadow-lg"
        >
            {items.map((item) => (
                <button
                    key={item.label}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={item.checked}
                    onClick={() => {
                        closeToAnchor();
                        item.onSelect();
                    }}
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                    <Check className={cn('h-4 w-4 shrink-0', !item.checked && 'invisible')} aria-hidden="true" />
                    <span className="min-w-0 break-words">{item.label}</span>
                </button>
            ))}
        </div>,
        document.body,
    );
}
