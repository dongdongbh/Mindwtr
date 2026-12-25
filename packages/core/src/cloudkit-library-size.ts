import type { AppData } from './types';

export const CLOUDKIT_LIBRARY_SIZE_STORAGE_KEY = '@mindwtr_cloudkit_library_size_v1';

const ENTITY_KINDS = ['tasks', 'projects', 'sections', 'areas', 'people'] as const;

type KindSize = readonly [count: number, revisions: number];
export type CloudKitLibrarySize = { sizes: KindSize[]; stillSmallerAfterFullRead: boolean };

const isKindSize = (value: unknown): value is KindSize => (
    Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
);

export const parseCloudKitLibrarySize = (raw: string | null): CloudKitLibrarySize | null => {
    try {
        const parsed = JSON.parse(raw ?? 'null') as { sizes?: unknown; stillSmallerAfterFullRead?: unknown } | null;
        const sizes = parsed?.sizes;
        if (!Array.isArray(sizes) || sizes.length !== ENTITY_KINDS.length || !sizes.every(isKindSize)) return null;
        return { sizes, stillSmallerAfterFullRead: parsed?.stillSmallerAfterFullRead === true };
    } catch {
        return null;
    }
};

export const measureCloudKitLibrary = (data: AppData): KindSize[] => ENTITY_KINDS.map((kind) => {
    const rows = data[kind] ?? [];
    let revisions = 0;
    for (const row of rows) revisions += row.rev ?? 0;
    return [rows.length, revisions];
});

export const isSmallerThanCloudKitLibrary = (data: AppData, known: CloudKitLibrarySize): boolean =>
    measureCloudKitLibrary(data).some(([count, revisions], index) => (
        count < known.sizes[index][0] || revisions < known.sizes[index][1]
    ));
