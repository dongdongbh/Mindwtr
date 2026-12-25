import { taskEditValuesEqual } from './json-value-equality';
import { logInfo } from './logger';

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isEmptyRecord = (value: unknown): boolean => isRecord(value) && Object.keys(value).length === 0;

const withoutFieldsOlderVersionsOmit = (planned: unknown, saved: unknown): unknown => {
    if (Array.isArray(planned) && Array.isArray(saved)) {
        return planned.map((entry, index) => withoutFieldsOlderVersionsOmit(entry, saved[index]));
    }
    if (!isRecord(planned) || !isRecord(saved)) return planned;
    const stampedByThisSave = planned.status === 'waiting' && planned.waitingSince === planned.updatedAt;
    return Object.fromEntries(Object.entries(planned)
        .filter(([field, entry]) => saved[field] != null
            || !(field === 'waitingSince' ? stampedByThisSave : field === 'viewSectionIds' && isEmptyRecord(entry)))
        .map(([field, entry]) => [field, withoutFieldsOlderVersionsOmit(entry, saved[field])]));
};

export const acceptOlderSavedJournal = (): true => {
    logInfo('Save journal from an older version accepted', { scope: 'native-host', category: 'storage', force: true,
        context: { releaseCheck: 'v1.4.1/ios-save-journal-older-version', outcome: 'accepted' } });
    return true;
};

export const matchesSavedJournal = <T>(planned: T, saved: T,
    same: (left: T, right: T) => boolean = taskEditValuesEqual): boolean => {
    if (same(planned, saved)) return true;
    return same(withoutFieldsOlderVersionsOmit(planned, saved) as T, saved) && acceptOlderSavedJournal();
};
