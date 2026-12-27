import type { AppData } from './types';

export const CLOUDKIT_LIBRARY_SIZE_STORAGE_KEY = '@mindwtr_cloudkit_library_size_v1';

const ENTITY_KINDS = ['tasks', 'projects', 'sections', 'areas', 'people'] as const;

type KindSize = readonly [count: number, revisions: number];
type LibraryMeasure = { sizes: KindSize[]; newestUpdate: number };
export type CloudKitLibrarySize = LibraryMeasure & { stillSmallerAfterFullRead: boolean };

const isKindSize = (value: unknown): value is KindSize => (
    Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
);

export const parseCloudKitLibrarySize = (raw: string | null): CloudKitLibrarySize | null => {
    try {
        const parsed = JSON.parse(raw ?? 'null') as { [K in keyof CloudKitLibrarySize]?: unknown } | null;
        const sizes = parsed?.sizes;
        const newestUpdate = parsed?.newestUpdate;
        if (!Array.isArray(sizes) || sizes.length !== ENTITY_KINDS.length || !sizes.every(isKindSize)) return null;
        if (typeof newestUpdate !== 'number') return null;
        return { sizes, newestUpdate, stillSmallerAfterFullRead: parsed?.stillSmallerAfterFullRead === true };
    } catch {
        return null;
    }
};

export const measureCloudKitLibrary = (data: AppData): LibraryMeasure => {
    let newestUpdate = 0;
    const sizes = ENTITY_KINDS.map((kind): KindSize => {
        const rows = data[kind] ?? [];
        let revisions = 0;
        for (const row of rows) {
            revisions += row.rev ?? 0;
            newestUpdate = Math.max(newestUpdate, Date.parse(row.updatedAt ?? '') || 0);
        }
        return [rows.length, revisions];
    });
    return { sizes, newestUpdate };
};

export const isSmallerThanCloudKitLibrary = (data: AppData, known: LibraryMeasure): boolean => {
    const { sizes, newestUpdate } = measureCloudKitLibrary(data);
    return newestUpdate < known.newestUpdate
        || sizes.some(([count, revisions], index) => count < known.sizes[index][0] || revisions < known.sizes[index][1]);
};
