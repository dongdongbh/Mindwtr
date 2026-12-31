import { getTranslator } from '@mindwtr/core';

import { getCurrentUiLanguage } from '../contexts/language-context';
import { useUiStore } from '../store/ui-store';
import { getSyncRefusalText } from './sync-refusal-text';

export function showSyncErrorToast(error: string, durationMs?: number): void {
    const message = getSyncRefusalText(error, (key) => getTranslator(getCurrentUiLanguage())(key)) ?? error;
    const ui = useUiStore.getState();
    if (ui.toasts.some((toast) => toast.tone === 'error' && toast.message === message)) return;
    if (durationMs === undefined) ui.showToast(message, 'error');
    else ui.showToast(message, 'error', durationMs);
}
