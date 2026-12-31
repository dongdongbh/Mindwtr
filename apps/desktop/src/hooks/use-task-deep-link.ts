import { useEffect, useRef, useState } from 'react';
import { isEntityOpenUrl, parseEntityOpenUrl, parseShortcutCaptureUrl, translateWithFallback, useTaskStore } from '@mindwtr/core';
import { logInfo, logWarn } from '../lib/app-log';
import { OpenAttachmentTaskEvent } from '../lib/navigation-events';
import { useUiStore } from '../store/ui-store';
import { logLockGuard, useAppLockStore } from '../lib/app-lock';


export function useTaskDeepLink(dataReady: boolean, enabled: boolean, t: (key: string) => string) {
    const [pendingTask, setPendingTask] = useState<{ id: string; source: 'attachment' | 'external' } | null>(null);
    const [pendingCaptureTitle, setPendingCaptureTitle] = useState<string | null>(null);
    const [openTaskId, setOpenTaskId] = useState<string | null>(null);
    const linkedTask = useTaskStore((state) => openTaskId ? state._tasksById.get(openTaskId) : undefined);
    const projects = useTaskStore((state) => state.projects);
    const error = useTaskStore((state) => state.error);
    const locked = useAppLockStore((state) => state.locked);
    const loadFailed = useRef(false);

    useEffect(() => {
        const receive = (event: Event) => {
            if (event instanceof OpenAttachmentTaskEvent) setPendingTask({ id: event.taskId, source: 'attachment' });
        };
        window.addEventListener(OpenAttachmentTaskEvent.eventName, receive);
        return () => window.removeEventListener(OpenAttachmentTaskEvent.eventName, receive);
    }, []);

    useEffect(() => {
        if (!enabled) return;
        let disposed = false;
        let unlisten: (() => void) | undefined;
        let delivered = false;
        const receive = (urls: string[]) => {
            if (disposed) return;
            delivered = true;
            const captureTitle = urls.map((url) => parseShortcutCaptureUrl(url)?.title).find(Boolean);
            if (captureTitle) setPendingCaptureTitle(captureTitle);
            const url = urls.find(isEntityOpenUrl);
            if (url) {
                const target = parseEntityOpenUrl(url);
                setPendingTask(target?.kind === 'task' ? { id: target.id, source: 'external' } : null);
            }
        };
        void import('@tauri-apps/plugin-deep-link').then(async ({ onOpenUrl, getCurrent }) => {

            const stop = await onOpenUrl(receive);
            if (disposed) { stop(); return; }
            unlisten = stop;
            const urls = await getCurrent();
            if (!delivered && urls) receive(urls);
        }).catch(() => {
            void logWarn('Task link listener unavailable', { scope: 'routing' }).catch(() => undefined);
        });
        return () => { disposed = true; unlisten?.(); };
    }, [enabled]);

    useEffect(() => {
        if (!pendingTask) return;
        if (locked) {
            logLockGuard('App lock held a link until unlock', 'task-link');
            return;
        }
        if (!dataReady) {
            if (error && !loadFailed.current) {
                loadFailed.current = true;

                useUiStore.getState().showToast(error, 'error');
            }
            return;
        }
        loadFailed.current = false;
        const task = useTaskStore.getState()._tasksById.get(pendingTask.id);
        setPendingTask(null);
        if (task && !task.deletedAt) {
            useUiStore.getState().setTaskExpanded(task.id, true);
            setOpenTaskId(task.id);
        } else {
            setOpenTaskId(null);
            useUiStore.getState().showToast(translateWithFallback(t, 'task.linkNotFound',
                'This task is not in this library. It may have been deleted or not synced to this device.'), 'error');
        }
        void logInfo('Task link route requested', {
            scope: 'routing',
            extra: {
                releaseCheck: pendingTask.source === 'attachment' ? 'v1.3.10/attachment-task-link' : 'v1.3.5/task-link-open',
                outcome: task && !task.deletedAt ? 'opened' : 'missing',
            },
        }).catch(() => undefined);
    }, [dataReady, error, locked, pendingTask, t]);

    useEffect(() => {
        if (!pendingCaptureTitle || !dataReady) return;
        if (locked) {
            logLockGuard('App lock held a link until unlock', 'quick-add');
            return;
        }
        setPendingCaptureTitle(null);
        window.dispatchEvent(new CustomEvent('mindwtr:quick-add', { detail: { initialValue: pendingCaptureTitle } }));
        void logInfo('Capture link opened Quick Add with its title', {
            scope: 'routing',
            extra: { releaseCheck: 'v1.4.2/capture-link-title' },
        }).catch(() => undefined);
    }, [dataReady, locked, pendingCaptureTitle]);

    const openTask = linkedTask && !linkedTask.deletedAt ? linkedTask : null;
    return {
        openTask,
        openProject: openTask?.projectId ? projects.find((project) => project.id === openTask.projectId) : undefined,
        closeOpenTask: () => setOpenTaskId(null),
        t,
    };
}
