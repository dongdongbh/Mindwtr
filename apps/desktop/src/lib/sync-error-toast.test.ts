import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTranslations } from '@mindwtr/core';
import { useUiStore } from '../store/ui-store';
import { showSyncErrorToast } from './sync-error-toast';

const shown = () => useUiStore.getState().toasts.map((toast) => toast.message);

describe('showSyncErrorToast', () => {
    beforeEach(() => useUiStore.setState({ toasts: [] }));
    afterEach(() => {
        localStorage.clear();
        useUiStore.setState({ toasts: [] });
    });

    it('names the reason of a self-hosted refusal in the language of the app', async () => {
        localStorage.setItem('mindwtr-language', 'de');
        await loadTranslations('de');
        showSyncErrorToast('Cloud PUT failed (403): Forbidden — Token namespace creation is disabled (log: /private/sync.log)');
        expect(shown()).toEqual(['Der Server kennt dieses Zugriffstoken nicht und nimmt keine neuen an. Prüfe das Token unter Einstellungen → Synchronisierung oder frage die Person, die den Server betreibt.']);
    });

    it('keeps every other sync error as it is', () => {
        showSyncErrorToast('Cloud GET failed (500): Internal Server Error');
        expect(shown()).toEqual(['Cloud GET failed (500): Internal Server Error']);
    });
});
