import { areaFilterSelectionToFilters, useTaskStore } from '@mindwtr/core';

import { useUiStore } from '../store/ui-store';

export function showAllAreas(t: (key: string) => string): void {
    const { settings, updateSettings } = useTaskStore.getState();
    const { showToast } = useUiStore.getState();
    void updateSettings({ filters: { ...(settings?.filters ?? {}), ...areaFilterSelectionToFilters({ included: [], excluded: [] }) } })
        .catch(() => showToast(t('search.areaFilterFailed'), 'error'));
    showToast(t('search.switchedToAllAreas'), 'info');
}
