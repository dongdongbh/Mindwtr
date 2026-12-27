import { SLICE_ITEMS, type CooperativePass } from './cooperative';
import type { FastSyncState } from './sync-fast-sync';
import type { AppData } from './types';

type RowVersion = { rev: number; updatedAt: string | undefined };
type LibraryVersions = ReadonlyMap<string, RowVersion>[];
type CheckedLibrary = Pick<FastSyncState, 'scope' | 'localFingerprint' | 'remoteFingerprint'> & { versions: LibraryVersions };

export type UncheckedLibraryReason = 'not-checked-since-start' | 'row-missing' | 'row-older';

const ENTITY_KINDS = ['tasks', 'projects', 'sections', 'areas', 'people'] as const;

let checkedLibrary: CheckedLibrary | null = null;

export const forgetCheckedSyncLibrary = (): void => {
    checkedLibrary = null;
};

const settingsStamps = (data: AppData): [string, string | undefined][] =>
    Object.entries(data.settings.syncPreferencesUpdatedAt ?? {});

function* collectLibraryVersionsPass(data: AppData): CooperativePass<LibraryVersions> {
    const versions: LibraryVersions = [];
    for (const kind of ENTITY_KINDS) {
        const rows = new Map<string, RowVersion>();
        const current = data[kind] ?? [];
        for (let index = 0; index < current.length; index += 1) {
            const row = current[index];
            rows.set(row.id, { rev: row.rev ?? 0, updatedAt: row.updatedAt });
            if (index % SLICE_ITEMS === 0) yield;
        }
        versions.push(rows);
    }
    versions.push(new Map(settingsStamps(data).map(([group, updatedAt]) => [group, { rev: 0, updatedAt }])));
    return versions;
}

const isOlder = (rev: number, updatedAt: string | undefined, checked: RowVersion): boolean => {
    if (rev !== checked.rev) return rev < checked.rev;
    if (updatedAt === checked.updatedAt || checked.updatedAt === undefined) return false;
    return !(Date.parse(updatedAt ?? '') >= Date.parse(checked.updatedAt));
};

export function* rememberCheckedLibraryPass(state: FastSyncState, data: AppData): CooperativePass<void> {
    const { scope, localFingerprint, remoteFingerprint } = state;
    const versions = checkedLibrary?.localFingerprint === localFingerprint
        ? checkedLibrary.versions
        : yield* collectLibraryVersionsPass(data);
    checkedLibrary = { scope, localFingerprint, remoteFingerprint, versions };
}

export function* findUncheckedLibraryReasonPass(state: FastSyncState, data: AppData): CooperativePass<UncheckedLibraryReason | null> {
    const checked = checkedLibrary;
    if (
        !checked
        || checked.scope !== state.scope
        || checked.localFingerprint !== state.localFingerprint
        || checked.remoteFingerprint !== state.remoteFingerprint
    ) return 'not-checked-since-start';
    for (const [kindIndex, kind] of ENTITY_KINDS.entries()) {
        const versions = checked.versions[kindIndex];
        let found = 0;
        const current = data[kind] ?? [];
        for (let index = 0; index < current.length; index += 1) {
            const row = current[index];
            const version = versions.get(row.id);
            if (version) {
                found += 1;
                if (row.rev !== version.rev || row.updatedAt !== version.updatedAt) {
                    if (isOlder(row.rev ?? 0, row.updatedAt, version)) return 'row-older';
                }
            }
            if (index % SLICE_ITEMS === 0) yield;
        }
        if (found < versions.size) return 'row-missing';
    }
    const stamps = new Map(settingsStamps(data));
    for (const [group, version] of checked.versions[ENTITY_KINDS.length]) {
        if (!stamps.has(group)) return 'row-missing';
        if (isOlder(0, stamps.get(group), version)) return 'row-older';
    }
    return null;
}
