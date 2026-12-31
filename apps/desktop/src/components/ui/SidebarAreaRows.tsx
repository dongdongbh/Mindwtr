import { einkSafeColor, type AppData, type AreaFilterSelection } from '@mindwtr/core';
import { Check, MoreHorizontal, X } from 'lucide-react';
import { useCallback, useState, type MouseEvent } from 'react';

import {
    selectOnlyArea,
    toggleAreaExclusion,
    toggleAreaInFilter,
    type AreaFilterLabels,
    type AreaOption,
} from '../../lib/area-selection';
import { cn } from '../../lib/utils';
import { SidebarAreaMenu, type AreaMenuAnchor } from './SidebarAreaMenu';

const IS_MAC_PLATFORM = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

export interface SidebarAreaRowsProps {
    options: AreaOption[];
    selection: AreaFilterSelection;
    onChange: (selection: AreaFilterSelection) => void;
    labels: AreaFilterLabels;
    theme: AppData['settings']['theme'];
    actionsAlwaysVisible?: boolean;
}

export function SidebarAreaRows({ options, selection, onChange, labels, theme, actionsAlwaysVisible = false }: SidebarAreaRowsProps) {
    const [menu, setMenu] = useState<{ areaId: string; anchor: AreaMenuAnchor } | null>(null);
    const closeMenu = useCallback(() => setMenu(null), []);
    const menuOption = menu && options.find((option) => option.id === menu.areaId);

    const openMenuAtRow = (event: MouseEvent<HTMLElement>, areaId: string) => {
        event.preventDefault();
        const row = event.currentTarget.querySelector<HTMLElement>('[data-sidebar-area]');
        if (!row) return;
        const openedByPointer = event.clientX > 0 || event.clientY > 0;
        setMenu({
            areaId,
            anchor: openedByPointer
                ? { kind: 'pointer', x: event.clientX, y: event.clientY, element: row }
                : { kind: 'element', element: row },
        });
    };

    return (
        <>
            {options.map((option) => {
                const isIncluded = selection.included.includes(option.id);
                const isExcluded = selection.excluded.includes(option.id);
                const isMenuOpen = menu?.areaId === option.id;
                return (
                    <div key={option.id} className="group/area relative" data-area-filter-row onContextMenu={(event) => openMenuAtRow(event, option.id)}>
                        <button
                            type="button"
                            data-sidebar-area={option.id}
                            aria-pressed={isIncluded}
                            aria-label={isExcluded ? `${option.label} (${labels.excluded})` : undefined}
                            title={option.title}
                            onClick={(event) => {
                                const addsToFilter = IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey;
                                onChange((addsToFilter ? toggleAreaInFilter : selectOnlyArea)(selection, option.id));
                            }}
                            className={cn(
                                'flex h-nav-row w-full items-center gap-2.5 rounded-md pl-2.5 pr-9 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
                                isIncluded
                                    ? 'text-primary hover:bg-accent/70'
                                    : isExcluded
                                        ? 'text-destructive hover:bg-accent/70'
                                        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground',
                            )}
                        >
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                                <span
                                    className={cn('h-2.5 w-2.5 rounded-full border', option.color ? 'border-divider' : 'border-muted-foreground')}
                                    style={option.color ? { backgroundColor: einkSafeColor(option.color, theme) } : undefined}
                                />
                            </span>
                            {option.icon && <span className="shrink-0 text-xs" aria-hidden="true">{option.icon}</span>}
                            <span dir="auto" className={cn('min-w-0 flex-1 truncate', isExcluded && 'line-through')}>{option.label}</span>
                            {isIncluded && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                            {isExcluded && <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                        </button>
                        <button
                            type="button"
                            data-sidebar-area-actions={option.id}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            aria-label={`${labels.more}: ${option.label}`}
                            title={labels.more}
                            onClick={(event) => setMenu(isMenuOpen
                                ? null
                                : { areaId: option.id, anchor: { kind: 'element', element: event.currentTarget } })}
                            className={cn(
                                'absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                                !actionsAlwaysVisible && !isMenuOpen
                                    && 'opacity-0 group-focus-within/area:opacity-100 group-hover/area:opacity-100 [@media(hover:none)]:opacity-100',
                            )}
                        >
                            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                    </div>
                );
            })}
            {menu && menuOption && (
                <SidebarAreaMenu
                    anchor={menu.anchor}
                    areaLabel={menuOption.label}
                    onClose={closeMenu}
                    items={[
                        {
                            label: labels.addToFilter,
                            checked: selection.included.includes(menuOption.id),
                            onSelect: () => onChange(toggleAreaInFilter(selection, menuOption.id)),
                        },
                        {
                            label: labels.exclude,
                            checked: selection.excluded.includes(menuOption.id),
                            onSelect: () => onChange(toggleAreaExclusion(selection, menuOption.id)),
                        },
                    ]}
                />
            )}
        </>
    );
}
