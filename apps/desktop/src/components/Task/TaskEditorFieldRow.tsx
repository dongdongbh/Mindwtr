import {
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
} from 'react';
import { AlertCircle, ChevronRight, type LucideIcon } from 'lucide-react';
import type { TaskEditorDisplayValue } from '@mindwtr/core';

import { isImeComposing } from '../../lib/ime';
import { cn } from '../../lib/utils';
import { ModalPortal } from '../ModalPortal';
import { getDialogFocusableElements } from '../ui/Dialog';
import { EditorPopoverContext } from '../ui/editor-popover-context';
import { hasWrongTime, refuseWrongTime } from '../ui/TimeInput';

const POPOVER_MARGIN_PX = 8;
const POPOVER_GAP_PX = 4;

const rowClassName = 'flex min-h-9 w-full items-center gap-3 px-3 py-1.5 text-left';
const labelClassName = 'inline-flex w-32 shrink-0 items-center gap-1.5 text-xs text-muted-foreground';

export const TASK_EDITOR_ROW_TONE_CLASS: Record<TaskEditorDisplayValue['tone'], string> = {
    value: 'text-foreground',
    placeholder: 'text-muted-foreground',
    danger: 'text-destructive font-medium',
};

export function TaskEditorFieldRows({ children }: { children: ReactNode }) {
    return (
        <div
            data-testid="task-editor-rows"
            className="divide-y divide-divider border-y border-divider"
        >
            {children}
        </div>
    );
}

function RowLabel({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
    return (
        <span className={labelClassName}>
            {Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" /> : null}
            <span className="truncate">{children}</span>
        </span>
    );
}

const rowInteractionClassName = 'cursor-pointer transition-colors hover:bg-muted/50';

export function TaskEditorInlineFieldRow({
    fieldId,
    label,
    icon,
    children,
}: {
    fieldId: string;
    label: string;
    icon?: LucideIcon;
    children: ReactNode;
}) {
    return (
        <div
            data-field-row={fieldId}
            className={cn(
                rowClassName,
                rowInteractionClassName,
                'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-primary/40',
            )}
            onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('button, select')) return;
                const control = event.currentTarget.querySelector<HTMLButtonElement | HTMLSelectElement>('button, select');
                if (control instanceof HTMLButtonElement) control.click();
                else control?.focus();
            }}
        >
            <RowLabel icon={icon}>{label}</RowLabel>
            <div className="flex min-w-0 flex-1 justify-end">{children}</div>
        </div>
    );
}

export type TaskEditorFitTier = {
    name: string;
    stacked?: boolean;
    render: (measuring: boolean) => ReactNode;
};

const stackedRowClassName = cn(rowClassName, 'flex-col items-start gap-1');

export function TaskEditorFitRow({
    fieldId,
    label,
    icon,
    tiers,
    narrow,
}: {
    fieldId: string;
    label: string;
    icon?: LucideIcon;
    tiers: TaskEditorFitTier[];
    narrow: ReactNode;
}) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const measureRefs = useRef<Array<HTMLDivElement | null>>([]);
    const [fittingTier, setFittingTier] = useState(-1);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const measures = measureRefs.current.slice(0, tiers.length);
        if (!container || measures.some((measure) => !measure)) return;
        const update = () => {
            const available = container.getBoundingClientRect().width;
            setFittingTier(available > 0 ? measures.findIndex((measure) => {
                const required = measure!.getBoundingClientRect().width;
                return required > 0 && required <= available;
            }) : -1);
        };
        update();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(update);
        observer.observe(container);
        measures.forEach((measure) => observer.observe(measure!));
        return () => observer.disconnect();
    }, [tiers.length]);

    const tier = tiers[fittingTier];
    return (
        <div ref={containerRef} data-fit-row={fieldId} data-fit-mode={tier?.name ?? 'menu'} className="relative min-w-0">
            <div aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
                {tiers.map((measuredTier, index) => (
                    <div
                        key={measuredTier.name}
                        ref={(element) => {
                            measureRefs.current[index] = element;
                        }}
                        inert
                        data-fit-measure={index}
                        className={cn(measuredTier.stacked ? stackedRowClassName : rowClassName, 'w-max')}
                    >
                        <RowLabel icon={icon}>{label}</RowLabel>
                        {measuredTier.render(true)}
                    </div>
                ))}
            </div>
            {tier ? (
                <div data-field-row={fieldId} className={tier.stacked ? stackedRowClassName : rowClassName}>
                    <RowLabel icon={icon}>{label}</RowLabel>
                    <div className={cn('flex min-w-0', !tier.stacked && 'flex-1 justify-end')}>{tier.render(false)}</div>
                </div>
            ) : narrow}
        </div>
    );
}

export const taskEditorInlineRowControlClassName = 'min-h-6 justify-end gap-3 border-0 bg-transparent px-0 py-0 text-sm focus:outline-none [&>svg]:-rotate-90 [&>svg]:text-muted-foreground';

export function TaskEditorFieldRow({
    fieldId,
    label,
    icon,
    value,
    valueClassName,
    valueLeading,
    dangerLabel,
    closeOnChoice = false,
    closeOnDate = false,
    children,
}: {
    fieldId: string;
    label: string;
    icon?: LucideIcon;
    value: TaskEditorDisplayValue;
    valueClassName?: string;
    valueLeading?: ReactNode;
    dangerLabel?: string;
    closeOnChoice?: boolean;
    closeOnDate?: boolean;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
    const popoverId = useId();

    const close = useCallback((restoreFocus = true) => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && popoverRef.current?.contains(active)) active.blur();
        setOpen(false);
        setPosition(null);
        if (restoreFocus) triggerRef.current?.focus();
    }, []);

    const closeUnlessTimeIsWrong = () => {
        if (!refuseWrongTime(popoverRef.current)) close();
    };

    const updatePosition = useCallback(() => {
        const trigger = triggerRef.current;
        const popover = popoverRef.current;
        if (!trigger || !popover) return;
        const anchor = trigger.getBoundingClientRect();
        const width = popover.offsetWidth;
        const height = popover.scrollHeight;
        const spaceBelow = window.innerHeight - anchor.bottom - POPOVER_MARGIN_PX;
        const spaceAbove = anchor.top - POPOVER_MARGIN_PX;
        const openUp = spaceBelow < height && spaceAbove > spaceBelow;
        const maxHeight = Math.max(160, (openUp ? spaceAbove : spaceBelow) - POPOVER_GAP_PX);
        const top = openUp
            ? Math.max(POPOVER_MARGIN_PX, anchor.top - POPOVER_GAP_PX - Math.min(height, maxHeight))
            : anchor.bottom + POPOVER_GAP_PX;
        const maxLeft = Math.max(POPOVER_MARGIN_PX, window.innerWidth - width - POPOVER_MARGIN_PX);
        const left = Math.min(Math.max(POPOVER_MARGIN_PX, anchor.right - width), maxLeft);
        setPosition({ top, left, maxHeight });
    }, []);

    useLayoutEffect(() => {
        if (!open) return;
        updatePosition();
        const focusTarget = popoverRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
            ?? getDialogFocusableElements(popoverRef.current)[0]
            ?? popoverRef.current;
        focusTarget?.focus({ preventScroll: true });
    }, [open, updatePosition]);

    useEffect(() => {
        if (!open) return;
        const handlePointerDown = (event: PointerEvent | MouseEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
            if (target instanceof Element && target.closest('[data-selector-dropdown="true"]')) return;
            if (hasWrongTime(popoverRef.current)) return;
            close(false);
        };
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
        if (popoverRef.current) observer?.observe(popoverRef.current);
        document.addEventListener('pointerdown', handlePointerDown, true);
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        return () => {
            observer?.disconnect();
            document.removeEventListener('pointerdown', handlePointerDown, true);
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
        };
    }, [close, open, updatePosition]);

    const handlePopoverKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
        }
        const takesDate = closeOnDate && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !isImeComposing(event)
            && event.target instanceof Element && event.target.matches('[data-date-input], [data-time-input]');
        if (takesDate) {
            event.preventDefault();
            event.stopPropagation();
            closeUnlessTimeIsWrong();
            return;
        }
        if (event.key !== 'Tab') return;
        event.stopPropagation();
        const focusable = getDialogFocusableElements(popoverRef.current);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        const leavingBackward = event.shiftKey && (active === first || active === popoverRef.current);
        const leavingForward = !event.shiftKey && (active === last || focusable.length === 0);
        if (leavingBackward || leavingForward) {
            event.preventDefault();
            closeUnlessTimeIsWrong();
        }
    };

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                data-field-row={fieldId}
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls={open ? popoverId : undefined}
                onClick={() => (open ? closeUnlessTimeIsWrong() : setOpen(true))}
                className={cn(
                    rowClassName,
                    rowInteractionClassName,
                    'focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40',
                    open && 'bg-muted/50',
                )}
            >
                <RowLabel icon={icon}>{label}</RowLabel>
                <span
                    data-row-value={value.tone}
                    className={cn(
                        'flex min-w-0 flex-1 items-center justify-end gap-1.5 text-sm',
                        TASK_EDITOR_ROW_TONE_CLASS[value.tone],
                        valueClassName,
                    )}
                >
                    {value.tone === 'danger' && <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
                    {valueLeading}
                    <span className="truncate">{value.text}</span>
                    {value.tone === 'danger' && dangerLabel && <span className="sr-only">{dangerLabel}</span>}
                </span>
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
            </button>
            {open && (
                <ModalPortal>
                    <div
                        ref={popoverRef}
                        id={popoverId}
                        role="dialog"
                        aria-label={label}
                        tabIndex={-1}
                        data-task-editor-popover={fieldId}
                        onKeyDown={handlePopoverKeyDown}
                        onBlur={(event) => {
                            const next = event.relatedTarget;
                            if (!(next instanceof Node) || event.currentTarget.contains(next) || triggerRef.current?.contains(next)) return;
                            if (hasWrongTime(popoverRef.current)) return;
                            close(false);
                        }}
                        onClick={(event) => {
                            if (!closeOnChoice) return;
                            if (event.target instanceof Element && event.target.closest('button[aria-pressed]')) close();
                        }}
                        onDoubleClick={(event) => {
                            if (closeOnDate && event.target instanceof Element && event.target.closest('[data-calendar-day]')) closeUnlessTimeIsWrong();
                        }}
                        style={{
                            position: 'fixed',
                            top: position?.top ?? -9999,
                            left: position?.left ?? -9999,
                            maxHeight: position?.maxHeight,
                        }}
                        className="z-[70] w-max min-w-[15rem] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg focus:outline-none"
                    >
                        <EditorPopoverContext.Provider value>
                            {children}
                        </EditorPopoverContext.Provider>
                    </div>
                </ModalPortal>
            )}
        </>
    );
}
