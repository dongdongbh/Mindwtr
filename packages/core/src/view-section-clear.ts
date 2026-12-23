import type { ViewSectionIds } from './types';

export const withStoredViewSectionClear = <T extends { viewSectionIds?: ViewSectionIds }>(
    current: { viewSectionIds?: ViewSectionIds },
    updates: T,
): T => (
    Object.prototype.hasOwnProperty.call(updates, 'viewSectionIds') && updates.viewSectionIds == null
        ? { ...updates, viewSectionIds: current.viewSectionIds ? {} : undefined }
        : updates
);
