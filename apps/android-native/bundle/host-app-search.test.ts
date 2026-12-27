import { afterEach, describe, expect, it } from 'bun:test';
import { initializeSandboxRuntime, resetForTests, useTaskStore, type Task } from '@mindwtr/core';
import { createNativeAppSearch, type AppSearchCall } from './host-app-search';


const at = '2026-10-21T12:00:00.000Z';
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id, status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at, ...extra } as Task);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(info: Record<string, unknown> = { supported: true, scheme: 'mindwtr-native-dev' }, stored: Record<string, string> = {}) {
    const keys = new Map(Object.entries(stored));
    const kvLog: string[] = [];
    const keyValue = {
        get: async (key: string) => keys.get(key) ?? null,
        set: async (key: string, value: string) => { kvLog.push(`set ${key}=${value}`); keys.set(key, value); },
        remove: async (key: string) => { kvLog.push(`remove ${key}`); keys.delete(key); },
    };
    const calls: { op: string; ids?: string[]; docs?: { id: string; deepLink: string }[] }[] = [];
    let wipeFails = false;
    const call: AppSearchCall = async (request) => {
        calls.push(request as never);
        if (request.op === 'wipe' && wipeFails) { wipeFails = false; throw new Error('search service unavailable'); }
        return null;
    };
    return { keys, kvLog, calls, failNextWipe: () => { wipeFails = true; }, appSearch: createNativeAppSearch(JSON.stringify(info), call, keyValue) };
}

describe('native Android system search', () => {
    afterEach(() => resetForTests());

    it('reindexes in full once at the start when the switch is on, in the build\'s scheme', async () => {
        resetForTests();
        useTaskStore.setState({ _allTasks: [task('t1'), task('done', { status: 'done' })] } as never);
        const { calls, appSearch } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await appSearch!.start();
        await appSearch!.start();
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe', 'upsert']);
        expect(calls[1].docs).toEqual([expect.objectContaining({ id: 'task:t1', deepLink: 'mindwtr-native-dev://open?task=t1' })]);
        expect(appSearch!.device()).toEqual({ supported: true, enabled: true });
    });


    it('follows the stored switch after General\'s edit: off wipes, on reindexes', async () => {
        resetForTests();
        useTaskStore.setState({ _allTasks: [task('t1')] } as never);
        const { keys, kvLog, calls, appSearch } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await flush();
        expect(appSearch!.device().enabled).toBe(true);
        keys.delete('mindwtr:appSearchIndexingEnabled');
        keys.set('mindwtr:appSearchWipeOwed', 'true');
        await appSearch!.apply();
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe']);
        expect(kvLog).toEqual(['remove mindwtr:appSearchWipeOwed']);
        expect(appSearch!.device().enabled).toBe(false);
        keys.set('mindwtr:appSearchIndexingEnabled', 'true');
        await appSearch!.apply();
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe', 'wipe', 'upsert']);
    });

    it('is absent without Kotlin\'s bridge, and hides the row below Android 12', async () => {
        expect(createNativeAppSearch(undefined, async () => null, { get: async () => null, set: async () => {}, remove: async () => {} })).toBeNull();
        const { calls, appSearch } = setup({ supported: false, scheme: 'mindwtr' }, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await appSearch!.start();
        expect(calls).toEqual([]);
        expect(appSearch!.device().supported).toBe(false);
    });

    const lock = (mobileAppLockEnabled: boolean) => useTaskStore.setState({ settings: { security: { mobileAppLockEnabled } } } as never);

    it('empties the index when App Lock is turned on, keeps the switch, and fills the index again when App Lock is turned off', async () => {
        resetForTests();
        useTaskStore.setState({ _allTasks: [task('t1')], settings: {} } as never);
        const { keys, calls, appSearch } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await appSearch!.start();
        await flush();
        calls.length = 0;

        lock(true);
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe']);
        expect(keys.has('mindwtr:appSearchWipeOwed')).toBe(false);
        expect(appSearch!.device()).toEqual({ supported: true, enabled: true });
        await appSearch!.apply();
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe', 'wipe']);

        lock(false);
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe', 'wipe', 'wipe', 'upsert']);
    });

    it('empties an index left by an earlier version when the app starts with App Lock on', async () => {
        resetForTests();
        useTaskStore.setState({ _allTasks: [task('t1')] } as never);
        lock(true);
        const { calls, appSearch } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await appSearch!.start();
        await flush();
        expect(calls.map((item) => item.op)).toEqual(['wipe']);
    });

    it('tries again at the next start when the index could not be emptied after App Lock was turned on', async () => {
        resetForTests();
        useTaskStore.setState({ _allTasks: [task('t1')], settings: {} } as never);
        const { keys, calls, appSearch, failNextWipe } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true' });
        await appSearch!.start();
        await flush();
        failNextWipe();
        lock(true);
        await flush();
        expect(keys.get('mindwtr:appSearchWipeOwed')).toBe('true');
        calls.length = 0;
        await appSearch!.start();
        expect(calls.map((item) => item.op)).toEqual(['wipe']);
        expect(keys.has('mindwtr:appSearchWipeOwed')).toBe(false);
    });

    it('indexes nothing in the sandbox and hides the row there', async () => {
        resetForTests();
        initializeSandboxRuntime(true);
        const { calls, appSearch } = setup(undefined, { 'mindwtr:appSearchIndexingEnabled': 'true', 'mindwtr:appSearchWipeOwed': 'true' });
        await appSearch!.start();
        expect(calls).toEqual([]);
        expect(appSearch!.device()).toEqual({ supported: false, enabled: false });
    });
});
