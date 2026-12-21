import { AppData, StorageAdapter, StorageConflictError, taskEditValuesEqual, withWebStorageLock, readPomodoroCreditReceipts } from '@mindwtr/core';
import { logInfo } from './app-log';
import { reportError } from './report-error';

const DATA_KEY = 'mindwtr-data';

const DATABASE_NAME = 'mindwtr-web';
const STORE_NAME = 'app-data';

const emptyData = (): AppData => ({ tasks: [], projects: [], sections: [], areas: [], settings: {} });

const CORRUPT_DATA_MESSAGE = 'Data appears corrupted. Please restore from backup.';

const parseData = (jsonValue: string): AppData => {
    let data: AppData;
    try {
        data = JSON.parse(jsonValue) as AppData;
    } catch {
        throw new Error(CORRUPT_DATA_MESSAGE);
    }
    if (!Array.isArray(data?.tasks) || !Array.isArray(data?.projects)) {
        throw new Error(CORRUPT_DATA_MESSAGE);
    }
    data.areas = Array.isArray(data.areas) ? data.areas : [];
    data.sections = Array.isArray(data.sections) ? data.sections : [];
    return data;
};

const openDatabase = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    let blocked = false;
    request.onsuccess = () => blocked ? request.result.close() : resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
        blocked = true;
        reject(new Error('Browser data upgrade is blocked by another tab. Close other Mindwtr tabs and retry.'));
    };
});

const accessData = async (next?: AppData, expected?: AppData): Promise<AppData> => {
    if (typeof window === 'undefined') return emptyData();
    const apply = (raw: string | undefined | null): AppData => {
        const current = raw == null ? emptyData() : parseData(raw);
        if (next && !(expected ? taskEditValuesEqual(current, expected) : taskEditValuesEqual(
            readPomodoroCreditReceipts(current.settings?.pomodoroCredits),
            readPomodoroCreditReceipts(next.settings?.pomodoroCredits),
        ))) throw new StorageConflictError();
        return current;
    };
    try {
        if (typeof indexedDB === 'undefined') {
            const current = apply(localStorage.getItem(DATA_KEY));
            if (next) localStorage.setItem(DATA_KEY, JSON.stringify(next));
            return current;
        }
        const db = await openDatabase();
        try {
            let migrated: string | null = null;
            const result = await new Promise<AppData>((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                const store = tx.objectStore(STORE_NAME);
                const request = store.get(DATA_KEY);
                let current: AppData;
                request.onsuccess = () => {
                    try {
                        const indexed = request.result !== undefined;
                        const raw = indexed ? request.result : localStorage.getItem(DATA_KEY);
                        current = apply(raw);
                        if (!next) return;
                        const serialized = JSON.stringify(next);
                        if (!indexed) {
                            try {
                                localStorage.setItem(DATA_KEY, serialized);
                                return;
                            } catch (error) {
                                if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) throw error;
                                migrated = raw;
                            }
                        }
                        store.put(serialized, DATA_KEY);
                    } catch (error) {
                        reject(error);
                        tx.abort();
                    }
                };
                tx.oncomplete = () => resolve(current);
                tx.onabort = () => reject(tx.error ?? new Error('Browser storage transaction aborted'));
            });
            if (migrated !== null) {
                if (localStorage.getItem(DATA_KEY) === migrated) localStorage.removeItem(DATA_KEY);
                void logInfo('Browser library moved to IndexedDB after browser storage filled up', {
                    scope: 'storage',
                    force: true,
                    extra: { releaseCheck: 'v1.4.1/web-indexeddb-overflow' },
                });
            }
            return result;
        } finally {
            db.close();
        }
    } catch (error) {
        if (!(error instanceof StorageConflictError)) reportError('Failed to access browser data', error);
        throw error;
    }
};

export const webStorage: StorageAdapter = {
    getData: () => withWebStorageLock(() => accessData()),
    saveData: (data) => withWebStorageLock(async () => { await accessData(data); }),
    saveDataIfUnchanged: (data, expected) => withWebStorageLock(async () => {
        await accessData(data, expected);
    }, { required: true }),
};
