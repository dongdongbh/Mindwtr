import { Check, Clock, MoreHorizontal, Pencil } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Area, Project } from '@mindwtr/core';

import { useLanguage } from '../../../contexts/language-context';
import { useMenuKeyboard } from '../../../hooks/use-menu-keyboard';
import { isImeComposing } from '../../../lib/ime';
import { cn } from '../../../lib/utils';
import { getProjectMenuStyle } from '../projects/project-menu-position';

type ReviewProjectMenuProps = {
    project: Project;
    areas: readonly Area[];
    onRename: () => void;
    onMoveToSomeday: () => void;
    onAreaChange: (areaId: string | undefined) => void;
};

const MENU_ITEM_CLASS = 'flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

export function ReviewProjectMenu({ project, areas, onRename, onMoveToSomeday, onAreaChange }: ReviewProjectMenuProps) {
    const { t } = useLanguage();
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const [open, setOpen] = useState(false);
    const [menuStyle, setMenuStyle] = useState<CSSProperties>({ position: 'fixed', top: 0, left: 0 });
    const currentAreaId = areas.some((area) => area.id === project.areaId) ? project.areaId : undefined;

    useLayoutEffect(() => {
        if (!open) return;
        const place = () => {
            const triggerRect = triggerRef.current?.getBoundingClientRect();
            const panelRect = panelRef.current?.getBoundingClientRect();
            if (!triggerRect || !panelRect) return;
            setMenuStyle(getProjectMenuStyle(triggerRect, panelRect, window.innerWidth, window.innerHeight));
        };
        place();
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [open]);

    const closeToTrigger = () => {
        setOpen(false);
        triggerRef.current?.focus();
    };
    useMenuKeyboard(open, panelRef, closeToTrigger);

    useEffect(() => {
        if (!open) return;
        const handlePointer = (event: MouseEvent) => {
            const target = event.target as Node;
            if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
        };
        window.addEventListener('mousedown', handlePointer);
        return () => window.removeEventListener('mousedown', handlePointer);
    }, [open]);

    const keepKeyInsideMenu = (event: KeyboardEvent) => {
        if (isImeComposing(event) || (event.key !== 'Escape' && event.key !== 'Tab')) return;
        event.preventDefault();
        closeToTrigger();
    };

    const runAction = (action: () => void) => {
        closeToTrigger();
        action();
    };

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                data-review-project-menu={project.id}
                onClick={() => setOpen((value) => !value)}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`${t('common.more')}: ${project.title}`}
                title={t('common.more')}
                className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            {open && createPortal(
                <div
                    ref={panelRef}
                    role="menu"
                    aria-label={project.title}
                    style={menuStyle}
                    onKeyDown={keepKeyInsideMenu}
                    className="z-50 min-w-[200px] max-w-xs overscroll-contain rounded-md border border-border bg-card p-1 shadow-lg"
                >
                    <button type="button" role="menuitem" onClick={() => runAction(onRename)} className={MENU_ITEM_CLASS}>
                        <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {t('common.rename')}
                    </button>
                    <button type="button" role="menuitem" onClick={() => runAction(onMoveToSomeday)} className={MENU_ITEM_CLASS}>
                        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {t('review.aiAction.someday')}
                    </button>
                    <div className="my-1 border-t border-border/60" role="separator" />
                    <div role="group" aria-label={t('projects.areaLabel')}>
                        <div className="px-3 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                            {t('projects.areaLabel')}
                        </div>
                        {[{ id: undefined, name: t('projects.noArea') }, ...areas].map((area) => (
                            <button
                                key={area.id ?? ''}
                                type="button"
                                role="menuitemradio"
                                aria-checked={area.id === currentAreaId}
                                onClick={() => runAction(() => {
                                    if (area.id !== currentAreaId) onAreaChange(area.id);
                                })}
                                className={MENU_ITEM_CLASS}
                            >
                                <Check className={cn('h-4 w-4 shrink-0', area.id !== currentAreaId && 'invisible')} aria-hidden="true" />
                                <span className="min-w-0 break-words">{area.name}</span>
                            </button>
                        ))}
                    </div>
                </div>,
                document.body,
            )}
        </>
    );
}
