import { useUiStore } from '../../store/ui-store';
import { hasWrongTime, refuseWrongTime } from '../ui/TimeInput';

const openFieldPopovers = (): HTMLElement[] => (
    [...document.querySelectorAll<HTMLElement>('[data-task-editor-popover]')]
);

export const editorHasWrongTime = (): boolean => openFieldPopovers().some(hasWrongTime);

export const editorRefusesWrongTime = (): boolean => openFieldPopovers().some(refuseWrongTime);

export const editorHasUnsavedDate = (): boolean => (
    openFieldPopovers().some((popover) => popover.querySelector('[data-unsaved-date]') !== null)
);

const activeSessions = new Map<string, object>();
let activeExitRequest: ((action: () => void) => void) | null = null;

export function registerTaskEditExitRequest(request: (action: () => void) => void): () => void {
    activeExitRequest = request;
    return () => {
        if (activeExitRequest === request) activeExitRequest = null;
    };
}

export function runAfterTaskEditExit(action: () => void): void {
    if (activeExitRequest) activeExitRequest(action);
    else action();
}

export const isTaskEditWithoutEditor = (taskId: string): boolean => (
    useUiStore.getState().editingTaskId === taskId && !activeSessions.has(taskId)
);

export function tryClaimTaskEditSession(taskId: string, owner: object): boolean {
    const current = activeSessions.get(taskId);
    if (current && current !== owner) return false;
    activeSessions.set(taskId, owner);
    return true;
}

export function releaseTaskEditSession(taskId: string, owner: object): boolean {
    if (activeSessions.get(taskId) !== owner) return false;
    activeSessions.delete(taskId);
    return true;
}
