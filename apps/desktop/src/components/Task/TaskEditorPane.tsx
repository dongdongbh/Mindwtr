import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { tFallback, useTaskStore } from '@mindwtr/core';

import { TaskItem } from '../TaskItem';
import { InboxSessionContext } from '../../contexts/inbox-session-context';
import { useLanguage } from '../../contexts/language-context';
import { useUiStore } from '../../store/ui-store';
import { cn } from '../../lib/utils';
import {
    clampTaskEditorPaneWidth,
    loadTaskEditorPaneWidth,
    maxTaskEditorPaneWidth,
    saveTaskEditorPaneWidth,
    TASK_EDITOR_PANE_DEFAULT_WIDTH,
    TASK_EDITOR_PANE_KEYBOARD_STEP,
    TASK_EDITOR_PANE_MIN_WIDTH,
} from './task-editor-pane-layout';

const focusTaskRowOrMain = (taskId: string) => {
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-task-id]'))
        .find((element) => element.dataset.taskId === taskId);
    (row ?? document.getElementById('main-content'))?.focus();
};

function useElementWidth(ref: RefObject<HTMLElement | null>): number {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        setWidth(element.clientWidth);
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => setWidth(element.clientWidth));
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}

export function TaskEditorPane({
    contentRef,
    contentView,
    available,
}: {
    contentRef: RefObject<HTMLElement | null>;
    contentView: string;
    available: boolean;
}) {
    const pane = useUiStore((state) => state.editorPane);
    const task = useTaskStore((state) => (pane ? state._tasksById.get(pane.taskId) : undefined));
    const taskId = pane?.taskId ?? null;
    const { t } = useLanguage();
    const asideRef = useRef<HTMLElement | null>(null);
    const contentWidth = useElementWidth(contentRef);
    const maxWidth = contentWidth > 0 ? maxTaskEditorPaneWidth(contentWidth, contentView) : undefined;
    const [preferredWidth, setPreferredWidth] = useState(loadTaskEditorPaneWidth);
    const width = clampTaskEditorPaneWidth(preferredWidth, maxWidth);
    const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
    const [isResizing, setIsResizing] = useState(false);

    const close = useCallback(() => {
        if (!taskId) return;
        const focusWasInPane = Boolean(asideRef.current?.contains(document.activeElement))
            || document.activeElement === document.body;
        const ui = useUiStore.getState();
        if (ui.editorPane?.taskId !== taskId) return;
        ui.setEditorPane(null);
        if (focusWasInPane) window.setTimeout(() => focusTaskRowOrMain(taskId), 0);
    }, [taskId]);

    const taskMissing = Boolean(taskId) && !task;
    useEffect(() => {
        if (taskMissing) close();
    }, [close, taskMissing]);

    const commitWidth = useCallback((next: number) => {
        const clamped = clampTaskEditorPaneWidth(next, maxWidth);
        setPreferredWidth(clamped);
        saveTaskEditorPaneWidth(clamped);
    }, [maxWidth]);

    const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragRef.current = { startX: event.clientX, startWidth: width };
        setIsResizing(true);
    };
    const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag) return;
        setPreferredWidth(clampTaskEditorPaneWidth(drag.startWidth + drag.startX - event.clientX, maxWidth));
    };
    const finishResize = () => {
        if (!dragRef.current) return;
        dragRef.current = null;
        setIsResizing(false);
        commitWidth(width);
    };
    const handleSeparatorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const steps: Record<string, number> = {
            ArrowLeft: TASK_EDITOR_PANE_KEYBOARD_STEP,
            ArrowRight: -TASK_EDITOR_PANE_KEYBOARD_STEP,
        };
        if (event.key === 'Home') {
            event.preventDefault();
            commitWidth(TASK_EDITOR_PANE_MIN_WIDTH);
            return;
        }
        if (event.key === 'End') {
            event.preventDefault();
            commitWidth(maxWidth ?? width);
            return;
        }
        const step = steps[event.key];
        if (step === undefined) return;
        event.preventDefault();
        commitWidth(width + step);
    };

    if (!pane || !task) return null;
    const editorLabel = tFallback(t, 'taskEdit.editTask', 'Edit Task');
    return (
        <aside
            ref={asideRef}
            data-task-editor-pane={available ? '' : 'overlay'}
            aria-label={editorLabel}
            style={{ width: available ? width : Math.min(width, contentWidth || width) }}
            className={cn(
                'flex h-full flex-col border-l border-border bg-card',
                available ? 'relative shrink-0' : 'absolute inset-y-0 right-0 z-30 shadow-xl',
            )}
        >
            <div
                role="separator"
                aria-orientation="vertical"
                aria-label={tFallback(t, 'taskEdit.resizeEditorPane', 'Resize task editor')}
                aria-valuemin={TASK_EDITOR_PANE_MIN_WIDTH}
                aria-valuemax={maxWidth ?? width}
                aria-valuenow={width}
                tabIndex={0}
                data-testid="task-editor-pane-resizer"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishResize}
                onPointerCancel={finishResize}
                onDoubleClick={() => commitWidth(TASK_EDITOR_PANE_DEFAULT_WIDTH)}
                onKeyDown={handleSeparatorKeyDown}
                className="group absolute inset-y-0 -left-1.5 z-20 flex w-3 cursor-col-resize touch-none select-none justify-center focus:outline-none"
            >
                <span
                    aria-hidden="true"
                    className={cn(
                        'w-0.5 transition-colors motion-reduce:transition-none',
                        isResizing ? 'bg-primary' : 'bg-transparent group-hover:bg-primary/50 group-focus-visible:bg-primary/70',
                    )}
                />
            </div>
            <InboxSessionContext.Provider value={pane.inboxSession}>
                <TaskItem key={task.id} task={task} inEditorPane onEditorPaneClosed={close} closeEditorPaneWhenClean={!available} />
            </InboxSessionContext.Provider>
        </aside>
    );
}
