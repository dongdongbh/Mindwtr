import type { AppData } from './types';

const SYNCED_LISTS = ['tasks', 'projects', 'sections', 'areas', 'people'] as const satisfies readonly (keyof AppData)[];

export const isSyncLocationEmpty = (document: unknown): boolean => (
    SYNCED_LISTS.every((list) => !(document as Partial<AppData> | null | undefined)?.[list]?.length)
);
