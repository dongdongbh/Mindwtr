import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { flushPendingSave, generateUUID, getStorageAdapter, resetForTests, setLogger, SYNC_BACKEND_KEY, useTaskStore, WEBDAV_URL_KEY, type AppData } from '@mindwtr/core';
import { CACHE, DOCUMENTS, createMemoryFileSystem } from '../../../packages/core/src/__fixtures__/mobile-attachment-fakes';
import { resetNativeRequestReceipts } from '../../../packages/core/src/native-request-receipts';
import { forgetCheckedSyncLibrary } from '../../../packages/core/src/sync-checked-library';
import { clearIdleSyncCycleSnapshot } from '../../../packages/core/src/sync-run';
import { createNativeSync } from './host-sync';

const AT = Date.parse('2026-11-16T12:00:00.000Z');
const FOCUS = 25 * 60_000;
const auto = { autoStartFocus: false, autoStartBreaks: false };
const globals = new Map<string, PropertyDescriptor | undefined>();
const databases: Database[] = [];
let sequence = 0;
let requestNumber = 0;

afterEach(async () => {
    setSystemTime();
    await flushPendingSave().catch(() => undefined);
    resetForTests(); resetNativeRequestReceipts(); forgetCheckedSyncLibrary(); clearIdleSyncCycleSnapshot();
    for (const db of databases.splice(0)) db.close();
    for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name);
    }
    globals.clear();
});

const webdav = () => {
    const files = new Map([['/data.json', { body: JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], settings: {} }), tag: '"v1"' }]]);
    const requests: string[] = [];
    let version = 1, untilHeld = 0;
    let held: { reached: () => void; release: Promise<void> } | null = null;
    const put = (name: string, body: string) => { version += 1; files.set(name, { body, tag: `"v${version}"` }); return `"v${version}"`; };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const method = init?.method ?? 'GET', name = new URL(input instanceof Request ? input.url : String(input)).pathname, headers = new Headers(init?.headers);
        requests.push(`${method} ${name}`);
        if (held && (untilHeld -= 1) === 0) { const now = held; held = null; now.reached(); await now.release; }
        const old = files.get(name);
        const reply = (status: number, body: string | null = null, tag?: string) =>
            new Response(body, { status, headers: { Date: new Date().toUTCString(), ...(tag ? { ETag: tag } : {}) } });
        if (method === 'MKCOL') return reply(405);
        if (headers.get('If-None-Match') === '*' && old) return reply(412);
        if (headers.get('If-Match') && headers.get('If-Match') !== old?.tag) return reply(412);
        if (method === 'PUT') {
            const body = init!.body as string | Uint8Array;
            return reply(old ? 204 : 201, null, put(name, typeof body === 'string' ? body : new TextDecoder().decode(body)));
        }
        if (!old) return reply(404);
        if (method === 'DELETE') { files.delete(name); return reply(204); }
        return reply(200, method === 'HEAD' ? null : old.body, old.tag);
    }) as typeof fetch;
    const library = () => JSON.parse(files.get('/data.json')!.body) as AppData;
    return {
        library,
        task: (id: string) => library().tasks.find((task) => task.id === id),
        uploads: () => requests.filter((request) => request === 'PUT /data.json').length,
        otherDeviceEdits: (id: string, patch: object) => {
            const data = library();
            Object.assign(data.tasks.find((task) => task.id === id)!, patch);
            put('/data.json', JSON.stringify(data));
        },
        hold: (request: number) => {
            let reached = () => {}, release = () => {};
            const waiting = new Promise<void>((resolve) => { reached = resolve; });
            untilHeld = request;
            held = { reached, release: new Promise<void>((resolve) => { release = resolve; }) };
            return { waiting, release };
        },
    };
};

const phone = async (platform: 'ios' | 'android') => {
    for (const name of ['MindwtrHost', '__mindwtrHostPlatform', '__mindwtrNative', '__mindwtrSecrets', '__mindwtrSyncSecrets', '__mindwtrFileCall',
        '__mindwtrInstallerCall', '__cancelHostCalls', '__resumeHostCalls', 'fetch']) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    resetForTests(); resetNativeRequestReceipts(); forgetCheckedSyncLibrary(); clearIdleSyncCycleSnapshot();
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {},
        lastDataChangeAt: 0, persistenceFailure: null, error: null, isLoading: false, editLockCount: 0 });
    const db = new Database(':memory:'); databases.push(db);
    const memory = createMemoryFileSystem();
    const kv = new Map([[SYNC_BACKEND_KEY, 'webdav'], [WEBDAV_URL_KEY, 'https://fixture.invalid/data.json']]);
    Object.assign(globalThis, {
        __mindwtrHostPlatform: platform, __mindwtrSyncSecrets: {}, __mindwtrSecrets: {}, __cancelHostCalls() {}, __resumeHostCalls() {},
        __mindwtrInstallerCall: async () => { throw new Error('Unexpected installer call'); },
        __mindwtrFileCall: async (request: { op: string; uri?: string }, bytes?: Uint8Array) => {
            if (request.op === 'sha256') return createHash('sha256').update(bytes!).digest('hex');
            if (request.op === 'getInfo') return memory.fs.getInfo(request.uri!);
            if (request.op === 'makeDirectory') return memory.fs.makeDirectory(request.uri!);
            if (request.op === 'readDirectory') return memory.fs.readDirectory(request.uri!);
            return null;
        },
        __mindwtrNative: {
            sqlExec: (sql: string) => { db.exec(sql); return null; },
            sqlRun: (sql: string, raw: string) => { db.query(sql).run(...JSON.parse(raw)); return null; },
            sqlAll: (sql: string, raw: string) => JSON.stringify(db.query(sql).all(...JSON.parse(raw))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)), log() {}, rnStateCommit: () => null,
            kvGet: (name: string) => JSON.stringify([kv.get(name) ?? null]),
            kvMultiGet: (raw: string) => JSON.stringify(JSON.parse(raw).map((name: string) => [name, kv.get(name) ?? null])),
            kvSet: (name: string, value: string) => { kv.set(name, value); return null; }, kvRemove: (name: string) => { kv.delete(name); return null; },
            fileList: () => 'null', fileRead: () => null, fileDelete: () => null, fileDeleteNow: () => null, fileAbort: () => null,
            fileDirectories: () => JSON.stringify({ document: DOCUMENTS, cache: CACHE }),
            logFile: (op: string) => op === 'path' || op === 'ensure' ? 'files/logs/mindwtr.log' : op === 'isAbsent' ? '1' : '0',
        },
    });
    await import(`./host-entry.ts?pomodoroSyncFixture=${++sequence}`);
    const host = Reflect.get(globalThis, 'MindwtrHost');
    const poll = async (ticket: string) => {
        for (let turn = 0; turn < 15000; turn += 1) {
            const raw = host.poll(ticket); if (raw !== null) return JSON.parse(raw);
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        throw new Error('Native Pomodoro command did not settle');
    };
    expect(await poll(host.boot('', ''))).toMatchObject({ ok: true });
    const iso = new Date(AT).toISOString(), adapter = getStorageAdapter();
    const task = (id: string) => ({ id, title: `Synthetic ${id}`, status: 'next' as const, tags: [], contexts: [], createdAt: iso, updatedAt: iso,
        rev: 1, revBy: 'device', isFocusedToday: false, pushCount: 0, showFutureRecurrence: false, suppressMindwtrReminders: false });
    await adapter.saveData({ tasks: [{ ...task('a'), timeSpentMinutes: 4 }, task('b')], projects: [], sections: [], areas: [], people: [],
        settings: { deviceId: 'device', syncPreferences: { gtd: true }, savedFilters: [], syncPreferencesUpdatedAt: { preferences: '1970-01-01T00:00:00.001Z' },
            attachments: { lastCleanupAt: iso } } });
    await useTaskStore.getState().fetchData({ recoveryLoad: true, throwOnError: true });
    const lines: { message: string; context?: Record<string, unknown> }[] = [];
    setLogger((entry) => { lines.push(entry); });
    const service = createNativeSync({
        keyValue: { get: async (name: string) => kv.get(name) ?? null, set: async (name: string, value: string) => { kv.set(name, value); },
            remove: async (name: string) => { kv.delete(name); }, multiGet: async (names: string[]) => names.map((name) => [name, kv.get(name) ?? null]),
            multiSet: async (pairs: [string, string][]) => { for (const [name, value] of pairs) kv.set(name, value); } },
        secrets: { getSecret: async () => null, setSecret: async () => {}, deleteSecret: async () => {} },
        localData: () => adapter, networkState: () => ({ isConnected: true, isInternetReachable: true }), appendLog: async () => null,
        translate: (name: string) => name, emit: () => {}, trace: () => {}, scheduleBackgroundSync: () => {}, isFossBuild: false, retireLocalAttachment: async () => true,
    } as unknown as Parameters<typeof createNativeSync>[0]);
    const sync = async () => {
        setSystemTime(new Date(Date.now() + 10 * 60_000));
        const answer = await (platform === 'ios' ? service.performStoredAutomaticSync('startup') : service.settingsHost.performSync(undefined, {}));
        await flushPendingSave();
        return answer;
    };
    const ask = async (at: number, action: object) => {
        setSystemTime(new Date(at));
        const requestId = `00000000-0000-4000-8000-${String(requestNumber += 1).padStart(12, '0')}`;
        return poll(host.pomodoroTransitionPrepare(JSON.stringify({ requestId, observedAtMs: at, localDayKey: '2026-11-16', ...action })));
    };
    const prepare = async (at: number, action: object) => {
        const prepared = await ask(at, action);
        expect(prepared).toMatchObject({ ok: true, value: { kind: 'prepared' } });
        return prepared.value.planJSON as string;
    };
    const commit = (planJSON: string, replayOnly = false) => poll(host.pomodoroTransitionCommit(planJSON, replayOnly));
    const start = async (taskId: string | null) => {
        for (const action of [{ action: 'initialize', durations: { focusMinutes: 25, breakMinutes: 5 } },
            ...(taskId ? [{ action: 'selectTask', taskId, autoStart: auto }] : []), { action: 'toggle', autoStart: auto }])
            expect(await commit(await prepare(AT, action))).toMatchObject({ ok: true, value: { replayed: false } });
    };
    const finish = async () => {
        const planJSON = await prepare(AT + FOCUS, { action: 'reconcile', autoStart: auto });
        return { planJSON, answer: await commit(planJSON) };
    };
    const finishIfAllowed = async () => {
        const prepared = await ask(AT + FOCUS, { action: 'reconcile', autoStart: auto });
        return prepared.ok === true && (await commit(prepared.value.planJSON)).ok === true;
    };
    const editorSave = async (base: object, patch: object, whileItWaits = async () => {}) => {
        const request = { id: 'a', base, patch, requestId: generateUUID() };
        if (platform === 'android') { await whileItWaits(); return poll(host.saveDraft(JSON.stringify(request))); }
        const { requestId: _unused, ...draft } = request;
        const full = { ...draft, scheduleBase: { startTime: null, dueDate: null, reviewAt: null, relativeStartOffset: null } };
        const prepared = await poll(host.draftPrepare(JSON.stringify(full)));
        await whileItWaits();
        return prepared.ok ? poll(host.draftCommit(JSON.stringify({ request: full, prepared: prepared.value.prepared }))) : prepared;
    };
    const minutes = (server: ReturnType<typeof webdav>) => ({
        saved: (db.query("SELECT timeSpentMinutes AS minutes FROM tasks WHERE id='a'").get() as { minutes: number }).minutes,
        shown: useTaskStore.getState()._tasksById.get('a')?.timeSpentMinutes, server: server.task('a')?.timeSpentMinutes,
    });
    const minutesLines = () => lines.filter((line) => line.context?.releaseCheck === 'v1.4.2/pomodoro-minutes-sync');
    return { service, sync, start, finish, finishIfAllowed, prepare, editorSave, commit, minutes, minutesLines };
};

const everywhere = (minutes: number) => ({ saved: minutes, shown: minutes, server: minutes });

describe.each(['ios', 'android'] as const)('minutes of a finished Pomodoro and sync on %s', (platform) => {
    it('sends the minutes with the next sync, once, and stays quiet after that', async () => {
        setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
        await device.start('a');
        for (let run = 0; run < 3; run += 1) expect(await device.sync()).toMatchObject({ success: true });
        const quiet = server.uploads(), changeAt = useTaskStore.getState().lastDataChangeAt;

        const { planJSON, answer } = await device.finish();
        expect(answer).toMatchObject({ ok: true, value: { replayed: false, projectionReloaded: true, result: { creditedMinutes: 25 } } });
        expect(useTaskStore.getState().lastDataChangeAt).toBeGreaterThan(changeAt);
        if (platform === 'ios') expect(device.service.syncChangeObservation()).toEqual({ pending: true });
        expect(await device.sync()).toMatchObject({ success: true });
        expect(device.minutes(server)).toEqual(everywhere(29));
        expect(server.uploads()).toBe(quiet + 1);

        const sentAt = useTaskStore.getState().lastDataChangeAt;
        expect(await device.commit(planJSON, true)).toMatchObject({ ok: true, value: { replayed: true } });
        expect(useTaskStore.getState().lastDataChangeAt).toBe(sentAt);
        if (platform === 'ios') expect(device.service.syncChangeObservation()).toEqual({ pending: false });
        for (let run = 0; run < 3; run += 1) expect(await device.sync()).toMatchObject({ success: true });
        expect(server.uploads()).toBe(quiet + 1);
        expect(device.minutes(server)).toEqual(everywhere(29));
        expect(device.minutesLines()).toHaveLength(1);
    });

    it('starts no sync for a Pomodoro without a task', async () => {
        setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
        await device.start(null);
        for (let run = 0; run < 3; run += 1) await device.sync();
        const quiet = server.uploads(), changeAt = useTaskStore.getState().lastDataChangeAt;
        expect((await device.finish()).answer).toMatchObject({ ok: true, value: { result: { creditDisposition: 'unlinked' } } });
        expect(useTaskStore.getState().lastDataChangeAt).toBe(changeAt);
        for (let run = 0; run < 3; run += 1) await device.sync();
        expect(server.uploads()).toBe(quiet);
        expect(device.minutesLines()).toEqual([]);
    });

    it('keeps the minutes when the Pomodoro ends at any request of a sync with news and its task is edited after that', async () => {
        const lost: object[] = [], moments: boolean[] = [];
        let request = 1;
        for (; request <= 40; request += 1) {
            setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
            await device.start('a');
            for (let run = 0; run < 2; run += 1) await device.sync();
            server.otherDeviceEdits('b', { title: 'News', updatedAt: new Date(AT + 1000).toISOString(), rev: 5, revBy: 'other' });
            const held = server.hold(request), running = device.sync();
            if (!await Promise.race([held.waiting.then(() => true), running.then(() => false)])) break;
            const during = await device.finishIfAllowed();
            held.release(); await running;
            if (!during) expect((await device.finish()).answer).toMatchObject({ ok: true });
            moments.push(during);
            await useTaskStore.getState().updateTask('a', { title: 'Edited later' }); await flushPendingSave();
            for (let run = 0; run < 3; run += 1) await device.sync();
            const after = { ...device.minutes(server), title: server.task('a')?.title, news: useTaskStore.getState()._tasksById.get('b')?.title };
            if (JSON.stringify(after) !== JSON.stringify({ ...everywhere(29), title: 'Edited later', news: 'News' })) lost.push({ request, during, after });
        }
        expect(request).toBeLessThanOrEqual(40);
        expect(moments).toContain(true);
        expect(lost).toEqual([]);
    }, 120_000);

    it('keeps the minutes when an editor that was open before the Pomodoro ended saves after it', async () => {
        setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
        await device.start('a');
        for (let run = 0; run < 3; run += 1) await device.sync();
        await device.finish();
        expect(await device.editorSave({ title: 'Synthetic a' }, { title: 'Saved from the editor' })).toMatchObject({ ok: true });
        expect(await device.editorSave({ timeSpentMinutes: '4' }, { timeSpentMinutes: '10' })).toMatchObject({ ok: false });
        await flushPendingSave();
        for (let run = 0; run < 3; run += 1) expect(await device.sync()).toMatchObject({ success: true });
        expect(device.minutes(server)).toEqual(everywhere(29));
        expect(server.task('a')?.title).toBe('Saved from the editor');
    });

    it('keeps the minutes when the Pomodoro ends while the editor saves', async () => {
        setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
        await device.start('a');
        for (let run = 0; run < 3; run += 1) await device.sync();
        const saved = await device.editorSave({ title: 'Synthetic a' }, { title: 'Saved from the editor' }, async () => {
            expect((await device.finish()).answer).toMatchObject({ ok: true });
        });
        expect(saved.ok).toBe(platform === 'android');
        await flushPendingSave();
        for (let run = 0; run < 3; run += 1) expect(await device.sync()).toMatchObject({ success: true });
        expect(device.minutes(server)).toEqual(everywhere(29));
    });

    it('writes nothing while editing is locked, and books the minutes after that', async () => {
        setSystemTime(new Date(AT)); const device = await phone(platform), server = webdav();
        await device.start('a');
        for (let run = 0; run < 3; run += 1) await device.sync();
        const planJSON = await device.prepare(AT + FOCUS, { action: 'reconcile', autoStart: auto });
        useTaskStore.getState().lockEditing();
        expect(await device.commit(planJSON)).toMatchObject({ ok: false });
        expect(device.minutes(server)).toEqual(everywhere(4));
        useTaskStore.getState().unlockEditing();
        expect((await device.finish()).answer).toMatchObject({ ok: true });
        for (let run = 0; run < 2; run += 1) expect(await device.sync()).toMatchObject({ success: true });
        expect(device.minutes(server)).toEqual(everywhere(29));
    });
});
