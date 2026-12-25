import { afterEach, describe, expect, it } from 'bun:test';
import { consoleLogger, setLogger, type LogPayload } from '@mindwtr/core';
import type { AppSettings, Attachment, Project, QuickCaptureAudioStore, QuickCaptureOptions, Task } from '@mindwtr/core';
import { createNativeVoice, persistIntoManagedStorage, type NativeVoiceBindings, type VoiceCaptureLine } from './host-voice';


const DOCS = 'file:///data/user/0/tech.dongdongbh.mindwtr.nativeclient.dev/files/';
const OPTIONS: QuickCaptureOptions = {
    note: '', dueDate: null, dueDateHasTime: false, startTime: null, contexts: [], projectId: null, areaId: null, priority: null,
    focus: false, addAnother: false,
};
const gemini = (extra: Record<string, unknown> = {}): AppSettings => ({ ai: { speechToText: { enabled: true, provider: 'gemini', ...extra } } } as never);
afterEach(() => setLogger(consoleLogger));

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
};

const harness = (overrides: Partial<NativeVoiceBindings> = {}, setup: {
    settings?: AppSettings; key?: string; transcript?: string | Promise<string>; tags?: string[]; projectTitle?: string; dueDate?: string; save?: 'fails' | 'refused-before-landing' | 'refused';

    gate?: Promise<void>;
} = {}) => {
    const deleted: string[] = [];
    const persisted: string[] = [];
    const lines: VoiceCaptureLine[] = [];
    const calls: string[] = [];
    const submitted: Array<{ text: string; fallbackTitle: string; attachments: Attachment[]; openAfterSave?: boolean }> = [];
    let next = 0;
    const state = {
        tasks: [] as Task[],
        projects: [] as Project[],
        settings: setup.settings ?? gemini(),
        addProject: async (title: string, color: string) => ({ id: `p-${title}`, title, color, status: 'active' } as Project),
        updateTask: async (id: string, updates: Partial<Task>) => {
            state.tasks = state.tasks.map((task) => (task.id === id ? { ...task, ...updates } : task));
            return { success: true };
        },
        deleteTask: async (id: string) => {
            calls.push(`deleteTask:${id}`);
            state.tasks = state.tasks.filter((task) => task.id !== id);
            return { success: true };
        },
    };

    const reads = { onRead: undefined as undefined | (() => void) };
    const store = { getState: () => { reads.onRead?.(); return state; } } as unknown as QuickCaptureAudioStore;
    const transcript = setup.transcript ?? 'Buy milk';
    const voice = createNativeVoice({
        recorder: {
            permission: async () => { calls.push('permission'); return 'granted'; },
            start: async (format) => { calls.push(`start:${format}`); return { id: `rec-${++next}` }; },
            stop: async (id) => { calls.push(`stop:${id}`); return { uri: `${DOCS}voice-captures/${id}.m4a`, size: 2048 }; },
            cancel: async (id) => { calls.push(`cancel:${id}`); },
        },
        settings: () => state.settings,
        store,
        admit: (_text, options) => options,
        isFossBuild: false,
        loadKey: async () => setup.key ?? 'secret-key',
        whisperModelReady: async () => false,
        transcribeLocal: async () => { throw new Error('E_WHISPER_UNAVAILABLE'); },
        manageWhisperModel: async () => ({}),
        persistAttachment: async (attachment) => {
            persisted.push(attachment.uri);
            return { ...attachment, uri: `${DOCS}attachments/${attachment.id}.m4a` };
        },
        submit: async (input) => {
            submitted.push(input);
            const task = { id: input.captureId, title: input.text.trim() || input.fallbackTitle, status: input.options.status ?? 'inbox', tags: ['#synced'], contexts: [],
                attachments: input.attachments, createdAt: '', updatedAt: '' } as unknown as Task;

            if (setup.save === 'refused-before-landing') return { ok: false, error: { code: 'ACTION_FAILED', message: 'Write failed' } };

            await setup.gate;
            if (setup.save === 'refused') return { ok: true, value: { kind: 'refused', notice: { tone: 'warning', title: 'Date', message: 'Unreadable' } } };
            state.tasks = [...state.tasks, task];
            if (setup.save === 'fails') return { ok: false, error: { code: 'SAVE_FAILED', message: 'disk unavailable' } };
            const next = input.openAfterSave ? 'open' : 'close';
            return { ok: true, value: { kind: 'saved', taskId: task.id, projectId: undefined, next, reset: null } };
        },
        readBytes: async () => new Uint8Array([1, 2, 3]),
        deleteFile: (uri) => { deleted.push(uri); },
        label: () => 'Audio note',
        newId: () => `00000000-0000-4000-8000-00000000000${++next}`,
        log: (line) => { lines.push(line); },
        formatDate: () => '06/29/2026, 9:00 AM',

        sandbox: () => false,
        fetcher: (async () => new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: await transcript, title: (await transcript) || null, tags: setup.tags ?? null, projectTitle: setup.projectTitle ?? null, dueDate: setup.dueDate ?? null }) }] } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
        ...overrides,
    });
    return { voice, state, deleted, persisted, lines, calls, submitted, reads };
};

const record = async (h: ReturnType<typeof harness>) => {
    const { session } = await h.voice.open();
    expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'm4a' });
    return session;
};

describe('native voice capture', () => {
    it('keeps a refused recording on its original admitted project until an explicit picker change', async () => {
        const diagnostics: LogPayload[] = [];
        setLogger(line => diagnostics.push(line));
        const stopped = deferred<{ uri: string; size: number }>();
        let removed = false;
        const h = harness({
            admit: (_text, options) => ({ ...options, audioDestination: options.audioDestination
                ?? { destination: options.destination ?? { kind: 'project', id: removed ? 'replacement' : 'original' } } }),
            recorder: { permission: async () => 'granted', start: async () => ({ id: 'recording' }),
                stop: async () => stopped.promise, cancel: async () => {} },
        }, { save: 'refused' });
        const session = await record(h);
        const stop = h.voice.stop({ session, save: true, text: 'Call +Work', options: OPTIONS });
        removed = true;
        stopped.resolve({ uri: `${DOCS}voice-captures/held.m4a`, size: 20 });
        expect((await stop).status).toBe('refused');
        expect((await h.voice.save({ session, text: 'Call +Work', options: OPTIONS })).status).toBe('refused');
        expect(h.submitted.map(input => input.options.audioDestination?.destination)).toEqual([
            { kind: 'project', id: 'original' }, { kind: 'project', id: 'original' },
        ]);
        expect(h.deleted).toEqual([]);
        expect((await h.voice.save({ session, text: 'Call +Work', options: { ...OPTIONS, destination: { kind: 'none' } } })).status).toBe('refused');
        expect(h.submitted[2]?.options.audioDestination?.destination).toEqual({ kind: 'none' });
        expect(h.deleted).toEqual([]);
        expect(diagnostics.some(line => line.context?.releaseCheck === 'v1.3.9/native-capture-destination'
            && line.context.kind === 'audio-retry' && line.context.outcome === 'retained')).toBe(true);
    });

    it('keeps the admitted destination when a late transcript suggests a project', async () => {
        const diagnostics: LogPayload[] = [];
        setLogger(line => diagnostics.push(line));
        const late = deferred<string>();
        const h = harness({ admit: (_text, options) => ({ ...options, audioDestination: { destination: { kind: 'none' } } }) },
            { transcript: late.promise, projectTitle: 'Transcript project' });
        const session = await record(h);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS });
        expect(saved.status).toBe('saved');
        late.resolve('Keep my destination');
        await h.voice.settled();
        expect(h.state.projects).toEqual([]);
        expect(h.state.tasks[0]?.projectId).toBeUndefined();
        expect(h.state.tasks[0]?.title).toBe('Keep my destination');
        expect(h.state.tasks[0]?.description).toBe('+Transcript project');
        expect(diagnostics.some(line => line.context?.releaseCheck === 'v1.3.9/native-capture-destination'
            && line.context.kind === 'audio-transcript' && line.context.outcome === 'preserved')).toBe(true);
    });

    it('saves the task first with its recording, then a late transcript updates the latest row (RN 78c151b2e)', async () => {
        const late = deferred<string>();
        const h = harness({}, { transcript: late.promise, tags: ['#errand'], projectTitle: 'Errands' });
        const session = await record(h);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS });
        expect(saved.status).toBe('saved');
        const taskId = (saved as { taskId: string }).taskId;
        expect(h.submitted[0]?.fallbackTitle).toBe('Audio note 06/29/2026, 9:00 AM');
        expect(h.submitted[0]?.attachments.map((attachment) => attachment.uri)).toEqual([`${DOCS}attachments/${h.submitted[0]!.attachments[0]!.id}.m4a`]);


        let count = 0;
        h.reads.onRead = () => {
            count += 1;
            if (count === 2) h.state.tasks = h.state.tasks.map((task) => (task.id === taskId ? { ...task, tags: ['#synced', '#later'] } : task));
        };
        late.resolve('Buy milk');
        await h.voice.settled();
        const task = h.state.tasks.find((entry) => entry.id === taskId)!;
        expect(task.title).toBe('Buy milk');

        expect(task.tags).toEqual(expect.arrayContaining(['#synced', '#later', '#errand']));
        expect(task.projectId).toBeUndefined();
        expect(task.description).toBe('+Errands');
        expect(h.state.projects).toEqual([]);

        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
        expect(h.lines.map((line) => `${line.kind}:${line.outcome}`)).toEqual(['capture:saved', 'transcribe:applied']);
    });


    it.each([
        ['makes a default Someday a Next action', '', 'someday', undefined, 'next'],
        ['keeps a typed Someday', 'Paint /someday', 'someday', undefined, 'someday'],
        ['keeps a status changed while the transcription ran', '', 'someday', 'waiting', 'waiting'],
        ['keeps a Someday picked while the transcription ran', '', 'next', 'someday', 'someday'],
    ] as const)('a spoken due date in a project task %s', async (_label, text, status, changedTo, expected) => {
        const late = deferred<string>();
        const h = harness({}, { transcript: late.promise, dueDate: '2027-03-01' });
        const session = await record(h);
        await h.voice.stop({ session, save: true, text, options: { ...OPTIONS, projectId: 'p', status } });
        if (changedTo) h.state.tasks = h.state.tasks.map((task) => ({ ...task, status: changedTo }));
        late.resolve('Buy milk');
        await h.voice.settled();
        expect(h.state.tasks[0]).toMatchObject({ status: expected, dueDate: '2027-03-01' });
    });

    it('keeps a title typed after the save when the transcript arrives later', async () => {
        const late = deferred<string>();
        const h = harness({}, { transcript: late.promise, tags: ['#errand'] });
        const session = await record(h);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS }) as { taskId: string };
        h.state.tasks = h.state.tasks.map((task) => (task.id === saved.taskId ? { ...task, title: 'Typed meanwhile' } : task));
        late.resolve('Buy milk');
        await h.voice.settled();
        const task = h.state.tasks.find((entry) => entry.id === saved.taskId)!;
        expect(task.title).toBe('Typed meanwhile');
        expect(task.tags).toEqual(expect.arrayContaining(['#errand']));
    });

    it('an empty transcript deletes the task and both files', async () => {
        const h = harness({}, { transcript: '' });
        const session = await record(h);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS }) as { taskId: string };
        await h.voice.settled();
        expect(h.calls).toContain(`deleteTask:${saved.taskId}`);
        expect(h.state.tasks).toEqual([]);
        expect(new Set(h.deleted)).toEqual(new Set([`${DOCS}voice-captures/rec-1.m4a`, h.submitted[0]!.attachments[0]!.uri]));
        expect(h.lines.at(-1)).toEqual({ kind: 'transcribe', outcome: 'empty', provider: 'gemini' });
    });

    it('with save audio off and speech ready, the task keeps no recording and the file goes', async () => {
        const h = harness({}, { settings: { ...gemini(), gtd: { saveAudioAttachments: false } } as AppSettings });
        const session = await record(h);
        await h.voice.stop({ session, save: true, text: '', options: OPTIONS });
        await h.voice.settled();
        expect(h.persisted).toEqual([]);
        expect(h.submitted[0]?.attachments).toEqual([]);
        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
    });

    it('with no speech set up, a start toasts and records nothing (RN 767dca040, #886)', async () => {
        const h = harness({}, { key: '' });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'not-configured' });
        expect(h.calls).toEqual([]);
        expect(h.lines).toEqual([{ kind: 'capture', outcome: 'not-configured', provider: 'gemini' }]);
    });

    it('a FOSS build forces Whisper and refuses cloud speech: with no local model, nothing records', async () => {
        const h = harness({ isFossBuild: true }, { settings: gemini({ provider: 'openai' }) });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'not-configured' });
        expect(h.calls).toEqual([]);
        expect(h.lines[0]).toEqual({ kind: 'capture', outcome: 'not-configured', provider: 'whisper' });
    });

    it('a popup closed or reopened while it recorded saves nothing and leaves no file (RN 9604387e4, c5fc870fe, 47b2f11a1)', async () => {
        const h = harness();
        const first = await record(h);

        const { session } = await h.voice.open();
        expect(h.calls).toContain('cancel:rec-1');
        expect(await h.voice.stop({ session: first, save: true, text: '', options: OPTIONS })).toEqual({ status: 'idle' });


        const gate = deferred<void>();
        const copying = deferred<void>();
        const slow = harness({
            persistAttachment: async (attachment) => {
                copying.resolve();
                await gate.promise;
                return { ...attachment, uri: `${DOCS}attachments/${attachment.id}.m4a` };
            },
        });
        const current = await record(slow);
        const stopping = slow.voice.stop({ session: current, save: true, text: '', options: OPTIONS });
        await copying.promise;
        await slow.voice.close(current);
        gate.resolve();
        expect(await stopping).toEqual({ status: 'stale' });
        expect(slow.submitted).toEqual([]);
        expect(slow.deleted.length).toBe(2);
        expect(slow.deleted[0]).toBe(`${DOCS}voice-captures/rec-1.m4a`);
        expect(slow.deleted[1]!.startsWith(`${DOCS}attachments/`)).toBe(true);
        expect(session).toBeGreaterThan(first);
    });

    it('a recording that cannot reach managed storage saves no task and leaves no file (RN 763c5192c, 67b707e3e, a11bc850d, #788)', async () => {
        const h = harness({ persistAttachment: async () => { throw new Error('disk full'); } });
        const session = await record(h);
        expect(await h.voice.stop({ session, save: true, text: '', options: OPTIONS })).toEqual({ status: 'failed' });
        expect(h.submitted).toEqual([]);
        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
    });

    it('a WAV start that cannot open the microphone records m4a instead, as RN falls back from Whisper', async () => {
        const starts: string[] = [];
        const h = harness({
            whisperModelReady: async () => true,
            recorder: {
                permission: async () => 'granted',
                start: async (format) => {
                    starts.push(format);
                    if (format === 'wav') throw new Error('E_VOICE_START_FAILED');
                    return { id: 'rec-m4a' };
                },
                stop: async () => ({ uri: `${DOCS}voice-captures/rec-m4a.m4a`, size: 1 }),
                cancel: async () => undefined,
            },
        }, { settings: gemini({ provider: 'whisper' }) });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'm4a' });
        expect(starts).toEqual(['wav', 'm4a']);
    });

    it('local Whisper runs once on the finished WAV after the recording stops, never while it records (RN 7125633d8, #424)', async () => {
        const heard: string[] = [];
        const h = harness({
            whisperModelReady: async (runtime) => runtime.provider === 'whisper',
            transcribeLocal: async (uri, runtime) => { heard.push(`${uri} ${runtime.model}`); return 'Buy milk'; },
            recorder: {
                permission: async () => 'granted',
                start: async (format) => ({ id: `rec-${format}` }),
                stop: async (id) => ({ uri: `${DOCS}voice-captures/${id}.wav`, size: 64_044 }),
                cancel: async () => undefined,
            },
            persistAttachment: async (attachment) => ({ ...attachment, uri: `${DOCS}attachments/${attachment.id}.wav` }),
        }, { settings: { ...gemini({ provider: 'whisper', model: 'whisper-base' }), gtd: { saveAudioAttachments: false } } as never });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'wav' });
        await new Promise((done) => setTimeout(done, 10));
        expect(heard).toEqual([]);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS }) as { status: string; taskId: string };
        await h.voice.settled();
        expect(heard).toEqual([`${DOCS}voice-captures/rec-wav.wav whisper-base`]);
        expect(h.submitted[0]?.attachments).toEqual([]);
        expect(h.state.tasks.find((task) => task.id === saved.taskId)?.title).toBe('Buy milk');
        expect(h.lines).toContainEqual({ kind: 'transcribe', outcome: 'applied', provider: 'whisper' });
        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-wav.wav`]);
    });

    it('an m4a fallback recording never reaches local Whisper, so the audio note keeps its recording (RN 5cf267ddf, #424)', async () => {
        let asked = 0;
        const h = harness({
            whisperModelReady: async () => true,
            transcribeLocal: async () => { asked += 1; return 'Buy milk'; },
            recorder: {
                permission: async () => 'granted',
                start: async (format) => { if (format === 'wav') throw new Error('E_VOICE_START_FAILED'); return { id: 'rec-m4a' }; },
                stop: async () => ({ uri: `${DOCS}voice-captures/rec-m4a.m4a`, size: 2048 }),
                cancel: async () => undefined,
            },
        }, { settings: { ...gemini({ provider: 'whisper' }), gtd: { saveAudioAttachments: false } } as never });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'm4a' });
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS }) as { status: string; taskId: string };
        await h.voice.settled();
        expect(saved.status).toBe('saved');
        expect(asked).toBe(0);
        expect(h.submitted[0]?.attachments).toHaveLength(1);
        expect(h.state.tasks.find((task) => task.id === saved.taskId)?.title).toBe('Audio note 06/29/2026, 9:00 AM');
    });

    it('the Settings › AI model action goes to the host, which answers the screen', async () => {
        const asked: string[] = [];
        const h = harness({ manageWhisperModel: async (action) => { asked.push(action); return { status: 'ready' }; } });
        expect(await h.voice.request('whisperModel', { action: 'download' })).toEqual({ status: 'ready' });
        expect(await h.voice.request('whisperModel', { action: 'delete' })).toEqual({ status: 'ready' });
        expect(await h.voice.request('whisperModel', { action: 'anything' })).toEqual({ status: 'ready' });
        expect(asked).toEqual(['download', 'delete', 'download']);
    });

    it('a start the app left before the microphone opened does nothing: no m4a retry, no error', async () => {
        const starts: string[] = [];
        const h = harness({
            whisperModelReady: async () => true,
            recorder: {
                permission: async () => 'granted',
                start: async (format) => { starts.push(format); throw new Error('E_VOICE_CANCELLED'); },
                stop: async () => ({ uri: '', size: 0 }),
                cancel: async () => undefined,
            },
        }, { settings: gemini({ provider: 'whisper' }) });
        const { session } = await h.voice.open();
        expect(await h.voice.start(session)).toEqual({ status: 'stale' });
        expect(starts).toEqual(['wav']);
        expect(h.voice.state()).toEqual({ recording: false, busy: false, format: null, held: false });
    });

    it('a save that landed but could not reach the disk keeps its files and transcribes, as RN keeps them once addTask succeeded (review B1)', async () => {
        const h = harness({}, { save: 'fails' });
        const session = await record(h);
        const saved = await h.voice.stop({ session, save: true, text: '', options: OPTIONS }) as { status: string; taskId: string };
        expect(saved.status).toBe('saved');
        await h.voice.settled();

        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
        expect(h.state.tasks.find((task) => task.id === saved.taskId)?.title).toBe('Buy milk');
        expect(h.lines.map((line) => `${line.kind}:${line.outcome}:${'errorKind' in line ? line.errorKind ?? '' : ''}`))
            .toEqual(['capture:failed:save-pending', 'transcribe:applied:']);
    });

    it('a save refused before the task landed leaves no file and says why, by kind only', async () => {
        const h = harness({}, { save: 'refused-before-landing' });
        const session = await record(h);
        expect(await h.voice.stop({ session, save: true, text: '', options: OPTIONS })).toEqual({ status: 'failed' });
        expect(h.deleted.length).toBe(2);
        expect(h.lines).toEqual([{ kind: 'capture', outcome: 'failed', provider: 'gemini', errorKind: 'save' }]);
    });

    it('the managed copy must be a file under the attachments folder before the task saves (RN cacheAudioAttachmentOrThrow)', async () => {
        const attachment = { id: 'a1', kind: 'file', title: 'Audio note', uri: `${DOCS}voice-captures/r.m4a`, createdAt: '', updatedAt: '' } as Attachment;
        const check = (uri: string, info: { exists?: boolean; isDirectory?: boolean } | null) => persistIntoManagedStorage(attachment, {
            persist: async (entry) => ({ ...entry, uri }), getInfo: async () => info, managedDirectory: `${DOCS}attachments/`,
        });
        await expect(check(`${DOCS}attachments/a1.m4a`, { exists: true, isDirectory: false })).resolves.toMatchObject({ uri: `${DOCS}attachments/a1.m4a` });
        await expect(check(`${DOCS}voice-captures/r.m4a`, { exists: true })).rejects.toThrow('not cached');
        await expect(check(`${DOCS}attachments/a1.m4a`, { exists: false })).rejects.toThrow('not cached');
        await expect(check(`${DOCS}attachments/a1.m4a`, null)).rejects.toThrow('not cached');
        await expect(check(`${DOCS}attachments/a1.m4a`, { exists: true, isDirectory: true })).rejects.toThrow('not cached');
    });


    it('leaving the app ends a recording and frees the next start', async () => {
        const h = harness();
        const session = await record(h);
        await h.voice.leave();
        expect(h.calls).toContain('cancel:rec-1');
        expect(h.voice.state()).toMatchObject({ recording: false, busy: false });
        expect(await h.voice.stop({ session, save: true, text: '', options: OPTIONS })).toEqual({ status: 'idle' });
        expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'm4a' });
        expect(h.lines.filter((line) => line.outcome === 'cancelled')).toHaveLength(1);
    });

    it('leaving the app while a start waits for the microphone records nothing', async () => {
        const opened = deferred<{ id: string }>();
        const asked = deferred<void>();
        const calls: string[] = [];
        const h = harness({
            recorder: {
                permission: async () => 'granted',
                start: async () => { asked.resolve(); return opened.promise; },
                stop: async () => ({ uri: '', size: 0 }),
                cancel: async (id) => { calls.push(`cancel:${id}`); },
            },
        });
        const { session } = await h.voice.open();
        const starting = h.voice.start(session);
        await asked.promise;
        await h.voice.leave();
        opened.resolve({ id: 'rec-late' });
        expect(await starting).toEqual({ status: 'stale' });
        expect(calls).toEqual(['cancel:rec-late']);
        expect(h.voice.state()).toMatchObject({ recording: false, busy: false });
    });


    it('a refused save keeps the recording for the next save, and a close without one deletes it', async () => {
        const setup: { save?: 'refused' } = { save: 'refused' };
        const h = harness({}, setup);
        const session = await record(h);
        expect(await h.voice.stop({ session, save: true, text: 'Call /due:someday', options: OPTIONS })).toMatchObject({ status: 'refused' });
        expect(h.deleted).toEqual([]);
        expect(h.voice.state()).toMatchObject({ held: true });
        setup.save = undefined;
        const saved = await h.voice.save({ session, text: 'Call mom', options: OPTIONS });
        expect(saved).toMatchObject({ status: 'saved' });
        const held = h.submitted.at(-1)!;
        expect(held.text).toBe('Call mom');
        expect(held.attachments.map((attachment) => attachment.uri)).toEqual([`${DOCS}attachments/${held.attachments[0]!.id}.m4a`]);
        expect(held.fallbackTitle).toBe('Audio note 06/29/2026, 9:00 AM');
        expect(h.voice.state()).toMatchObject({ held: false });

        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);

        const closed = harness({}, { save: 'refused' });
        const other = await record(closed);
        await closed.voice.stop({ session: other, save: true, text: 'x /due:someday', options: OPTIONS });
        await closed.voice.close(other);
        expect(closed.deleted.length).toBe(2);
        expect(closed.voice.state()).toMatchObject({ held: false });
    });


    it('a kept recording rides the next recording\'s save with it', async () => {
        const setup: { save?: 'refused' } = { save: 'refused' };
        const h = harness({}, setup);
        const session = await record(h);
        await h.voice.stop({ session, save: true, text: 'x /due:someday', options: OPTIONS });
        expect(await h.voice.start(session)).toEqual({ status: 'recording', format: 'm4a' });
        await h.voice.stop({ session, save: true, text: 'y /due:someday', options: OPTIONS });
        expect(h.submitted.at(-1)!.attachments).toHaveLength(2);
        expect(h.deleted).toEqual([]);
        setup.save = undefined;
        expect(await h.voice.start(session)).toMatchObject({ status: 'recording' });
        expect(await h.voice.stop({ session, save: true, text: 'Call mom', options: OPTIONS })).toMatchObject({ status: 'saved' });
        const attachments = h.submitted.at(-1)!.attachments.map((attachment) => attachment.uri);
        expect(new Set(attachments).size).toBe(3);
        expect(attachments.every((uri) => uri.startsWith(`${DOCS}attachments/`))).toBe(true);
        expect(h.voice.state()).toMatchObject({ held: false });
        await h.voice.settled();

        expect(h.deleted.filter((uri) => uri.startsWith(`${DOCS}attachments/`))).toEqual([]);
        expect(new Set(h.deleted.filter((uri) => uri.startsWith(`${DOCS}voice-captures/`))).size).toBe(3);
    });


    it('a close during an in-flight save of a kept recording keeps the files the saved task points to', async () => {
        let release!: () => void;
        const setup: { save?: 'refused'; gate?: Promise<void> } = { save: 'refused' };
        const h = harness({}, setup);
        const session = await record(h);
        expect(await h.voice.stop({ session, save: true, text: 'x /due:someday', options: OPTIONS })).toMatchObject({ status: 'refused' });
        setup.save = undefined;
        setup.gate = new Promise<void>((resolve) => { release = resolve; });
        const saving = h.voice.save({ session, text: 'Call mom', options: OPTIONS });
        await h.voice.close(session);
        release();
        expect(await saving).toMatchObject({ status: 'saved' });
        const task = h.state.tasks.at(-1)!;
        expect(task.attachments).toHaveLength(1);
        expect(h.deleted).not.toContain(task.attachments![0]!.uri);
        expect(h.voice.state()).toMatchObject({ held: false });
    });

    it('a kept recording whose save is refused again after the popup closed goes with the popup', async () => {
        let release!: () => void;
        const setup: { save?: 'refused'; gate?: Promise<void> } = { save: 'refused' };
        const h = harness({}, setup);
        const session = await record(h);
        await h.voice.stop({ session, save: true, text: 'x /due:someday', options: OPTIONS });
        setup.gate = new Promise<void>((resolve) => { release = resolve; });
        const saving = h.voice.save({ session, text: 'y /due:someday', options: OPTIONS });
        await h.voice.close(session);
        release();
        expect(await saving).toMatchObject({ status: 'refused' });
        expect(h.voice.state()).toMatchObject({ held: false });
        expect(h.deleted.filter((uri) => uri.startsWith(`${DOCS}attachments/`))).toHaveLength(1);
    });


    it('a refused save whose recovery copy fails keeps the recording, and the next save copies it first', async () => {
        let copies = 0;
        const setup: { save?: 'refused'; settings?: AppSettings } = { save: 'refused', settings: { ...gemini(), gtd: { saveAudioAttachments: false } } as AppSettings };
        const h = harness({
            persistAttachment: async (attachment) => {
                copies += 1;
                if (copies === 1) throw new Error('E_ATTACHMENT_COPY');
                return { ...attachment, uri: `${DOCS}attachments/${attachment.id}.m4a` };
            },
        }, setup);
        const session = await record(h);
        expect(await h.voice.stop({ session, save: true, text: 'x /due:someday', options: OPTIONS })).toMatchObject({ status: 'refused' });
        expect(h.deleted).toEqual([]);
        expect(h.voice.state()).toMatchObject({ held: true });

        expect(h.lines).toContainEqual({ kind: 'capture', outcome: 'kept', provider: 'gemini', copied: false });
        setup.save = undefined;
        expect(await h.voice.save({ session, text: 'Call mom', options: OPTIONS })).toMatchObject({ status: 'saved' });
        expect(h.submitted.at(-1)!.attachments.map((attachment) => attachment.uri)).toEqual([`${DOCS}attachments/${h.submitted.at(-1)!.attachments[0]!.id}.m4a`]);
        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
    });


    it('a kept recording\'s save carries Save and edit and answers core\'s next step', async () => {
        const setup: { save?: 'refused' } = { save: 'refused' };
        const h = harness({}, setup);
        const session = await record(h);
        await h.voice.stop({ session, save: true, text: 'x /due:someday', options: OPTIONS });
        expect(h.submitted.at(-1)!.openAfterSave).toBeUndefined();
        setup.save = undefined;
        expect(await h.voice.request('save', { session, text: 'Call mom', options: OPTIONS, openAfterSave: true }))
            .toMatchObject({ status: 'saved', next: 'open', held: false });
        expect(h.submitted.at(-1)!.openAfterSave).toBe(true);
    });

    it('opens a session that says whether Audio is the default capture method', async () => {
        expect(await harness({}, { settings: { ...gemini(), gtd: { defaultCaptureMethod: 'audio' } } as AppSettings }).voice.open()).toMatchObject({ defaultAudio: true });
        expect(await harness().voice.open()).toMatchObject({ defaultAudio: false, sandbox: false });

        expect(await harness({ sandbox: () => true }).voice.open()).toMatchObject({ sandbox: true });
        const audio = harness({}, { settings: { ...gemini(), gtd: { defaultCaptureMethod: 'audio' } } as AppSettings });
        expect(await audio.voice.request('defaults', {})).toEqual({ defaultAudio: true });
    });

    it('a cancel deletes the recording and saves nothing', async () => {
        const h = harness();
        const session = await record(h);
        expect(await h.voice.stop({ session, save: false })).toEqual({ status: 'cancelled' });
        expect(h.submitted).toEqual([]);
        expect(h.deleted).toEqual([`${DOCS}voice-captures/rec-1.m4a`]);
    });

    it('never logs a transcript, a title or a key', async () => {
        const h = harness({}, { transcript: 'Secret plan' });
        const session = await record(h);
        await h.voice.stop({ session, save: true, text: '', options: OPTIONS });
        await h.voice.settled();
        const text = JSON.stringify(h.lines);
        for (const secret of ['Secret plan', 'Audio note', 'secret-key', 'voice-captures']) expect(text).not.toContain(secret);
    });
});
