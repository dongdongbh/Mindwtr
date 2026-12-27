import { describe, expect, it, vi } from 'vitest';
import {
    applySpeechResult,
    buildAudioNoteTitle,
    buildQuickCaptureAudioAttachment,
    discardEmptySpeechTask,
    dispatchSpeechCapture,
    getAudioMimeType,
    isQuickCaptureSpeechReady,
    REMOTE_SPEECH_TO_TEXT_FOSS_ERROR,
    resolveQuickCaptureAudioFormat,
    resolveSpeechToTextRuntimeSettings,
    shouldSaveQuickCaptureAudio,
    type QuickCaptureAudioStore,
} from './quick-capture-audio';
import type { AppSettings, Project, Task } from './types';


describe('speech-to-text runtime settings (moved from RN)', () => {
    it('forces synced remote speech settings to local Whisper in FOSS builds', () => {
        expect(
            resolveSpeechToTextRuntimeSettings(
                {
                    enabled: true,
                    provider: 'openai',
                    model: 'gpt-4o-transcribe',
                    offlineModelPath: 'file:///document/whisper-models/ggml-tiny.bin',
                    language: 'en',
                    mode: 'transcribe_only',
                    fieldStrategy: 'description_only',
                },
                { isFossBuild: true }
            )
        ).toMatchObject({
            provider: 'whisper',
            enabled: true,
            model: 'whisper-tiny',
            modelPath: 'file:///document/whisper-models/ggml-tiny.bin',
            language: 'en',
            mode: 'transcribe_only',
            fieldStrategy: 'description_only',
            isFossBuild: true,
        });
    });

    it('keeps synced Parakeet disabled outside FOSS builds', () => {
        expect(
            resolveSpeechToTextRuntimeSettings(
                { enabled: true, provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' },
                { isFossBuild: false }
            )
        ).toMatchObject({
            provider: 'whisper',
            enabled: false,
            model: 'whisper-tiny',
            isFossBuild: false,
        });
    });
});

describe('quick-capture speech readiness (moved from RN)', () => {
    it('treats a ready local Whisper model as quick-capture speech ready', () => {
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'whisper',
            whisperModelReady: true,
        })).toBe(true);
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'whisper',
            whisperModelReady: false,
        })).toBe(false);

        const storedPathOnly = {
            speechEnabled: true, provider: 'whisper', whisperModelReady: false, whisperModelPath: 'file:///document/whisper-models/ggml-tiny.en.bin',
        };
        expect(isQuickCaptureSpeechReady(storedPathOnly)).toBe(false);
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'gemini',
            apiKey: '',
            whisperModelReady: true,
        })).toBe(false);
    });

    it('treats a custom OpenAI base URL as ready without a key, but not for gemini (#930)', () => {
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'openai',
            apiKey: '',
            baseUrl: 'http://localhost:8000/v1',
            whisperModelReady: false,
        })).toBe(true);
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'openai',
            apiKey: '',
            baseUrl: '',
            whisperModelReady: false,
        })).toBe(false);
        expect(isQuickCaptureSpeechReady({
            speechEnabled: true,
            provider: 'gemini',
            apiKey: '',
            baseUrl: 'http://localhost:8000/v1',
            whisperModelReady: false,
        })).toBe(false);
    });
});

const task = (overrides: Partial<Task> = {}): Task => ({
    id: 't1',
    title: 'Audio note 06/29/2026, 9:00 AM',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: '2026-06-29T09:00:00.000Z',
    updatedAt: '2026-06-29T09:00:00.000Z',
    ...overrides,
} as Task);

const fakeStore = (tasks: Task[], projects: Project[] = []) => {
    const state = {
        tasks,
        projects,
        settings: {} as AppSettings,
        addProject: vi.fn(async (title: string, color: string, props?: Partial<Project>) => {
            const project = { id: `p-${title}`, title, color, status: 'active', ...props } as Project;
            state.projects = [...state.projects, project];
            return project;
        }),
        updateTask: vi.fn(async (id: string, updates: Partial<Task>) => {
            state.tasks = state.tasks.map((item) => (item.id === id ? { ...item, ...updates } : item));
            return { success: true };
        }),
        deleteTask: vi.fn(async (_id: string) => ({ success: true })),
    };
    return { state, store: { getState: () => state } as unknown as QuickCaptureAudioStore };
};

describe('quick-capture audio rules', () => {
    it('records WAV only for Whisper with a ready model, m4a for every other capture (RN, decision Q1)', () => {
        expect(resolveQuickCaptureAudioFormat({ speechEnabled: true, provider: 'whisper', whisperModelReady: true })).toBe('wav');
        expect(resolveQuickCaptureAudioFormat({ speechEnabled: true, provider: 'whisper', whisperModelReady: false })).toBe('m4a');
        expect(resolveQuickCaptureAudioFormat({ speechEnabled: false, provider: 'whisper', whisperModelReady: true })).toBe('m4a');
        expect(resolveQuickCaptureAudioFormat({ speechEnabled: true, provider: 'gemini', whisperModelReady: true })).toBe('m4a');
        expect(resolveQuickCaptureAudioFormat({ speechEnabled: true, provider: 'openai', whisperModelReady: false })).toBe('m4a');
    });

    it('keeps the recording unless save audio is off and speech can transcribe it', () => {
        expect(shouldSaveQuickCaptureAudio({ gtd: {} } as AppSettings, true)).toBe(true);
        expect(shouldSaveQuickCaptureAudio({ gtd: { saveAudioAttachments: false } } as AppSettings, true)).toBe(false);
        expect(shouldSaveQuickCaptureAudio({ gtd: { saveAudioAttachments: false } } as AppSettings, false)).toBe(true);
        expect(shouldSaveQuickCaptureAudio(undefined, true)).toBe(true);
    });

    it('titles the task "Audio note" and the local time, and shapes the attachment as RN does', () => {
        const now = new Date('2026-06-29T09:00:27.000Z');
        const title = buildAudioNoteTitle('Audio note', now, (_value, pattern) => (pattern === 'Pp' ? '06/29/2026, 9:00 AM' : 'x'));
        expect(title).toBe('Audio note 06/29/2026, 9:00 AM');
        const withoutSize = buildQuickCaptureAudioAttachment({ title, uri: 'file:///a.m4a', mimeType: 'audio/mp4', now, newId: () => 'id-1' });
        expect(Object.keys(withoutSize)).toEqual(['id', 'kind', 'title', 'uri', 'mimeType', 'createdAt', 'updatedAt', 'localStatus']);
        expect(withoutSize).toEqual({
            id: 'id-1', kind: 'file', title, uri: 'file:///a.m4a', mimeType: 'audio/mp4',
            createdAt: '2026-06-29T09:00:27.000Z', updatedAt: '2026-06-29T09:00:27.000Z', localStatus: 'available',
        });

        const unknownSize = buildQuickCaptureAudioAttachment({ title, uri: 'file:///a.wav', mimeType: 'audio/wav', size: undefined, now, newId: () => 'id-2' });
        expect(Object.keys(unknownSize)).toEqual(['id', 'kind', 'title', 'uri', 'mimeType', 'size', 'createdAt', 'updatedAt', 'localStatus']);
        expect(buildQuickCaptureAudioAttachment({ title, uri: 'file:///a.wav', mimeType: 'audio/wav', size: 154668, now }).size).toBe(154668);
    });

    it('applies a transcript to the saved task and matches its suggested project by title', async () => {
        const home = { id: 'p-home', title: 'Home', color: '#fff', status: 'active' } as Project;
        const { state, store } = fakeStore([task()], [home]);
        await expect(applySpeechResult('t1', { transcript: 'Buy milk', title: 'Buy milk', projectTitle: 'Home' }, store)).resolves.toBe('applied');
        expect(state.addProject).not.toHaveBeenCalled();
        expect(state.updateTask).toHaveBeenCalledWith('t1', expect.objectContaining({ title: 'Buy milk', projectId: 'p-home' }));
    });

    it('keeps an admitted audio destination when speech suggests a project', async () => {
        const { state, store } = fakeStore([task({ areaId: 'admitted-area' })]);
        await expect(applySpeechResult('t1', { transcript: 'Paint', title: 'Paint', projectTitle: 'Garage' }, store,
            { preserveDestination: true })).resolves.toBe('applied');
        expect(state.addProject).not.toHaveBeenCalled();
        expect(state.tasks[0]?.areaId).toBe('admitted-area');
        expect(state.tasks[0]?.projectId).toBeUndefined();
        expect(state.tasks[0]?.title).toBe('Paint');
        expect(state.tasks[0]?.description).toBe('+Garage');
    });

    it('makes no project when none matches and keeps the spoken name as text, skips a task that is gone, and reports an empty result', async () => {
        const { state, store } = fakeStore([task()]);
        await expect(applySpeechResult('t1', { transcript: 'Paint', title: 'Paint', projectTitle: 'Garage' }, store)).resolves.toBe('applied');
        expect(state.addProject).not.toHaveBeenCalled();
        expect(state.projects).toEqual([]);
        expect(state.tasks[0]?.projectId).toBeUndefined();
        expect(state.tasks[0]?.description).toBe('+Garage');
        await expect(applySpeechResult('gone', { transcript: 'x', title: 'x' }, store)).resolves.toBe('skipped');
        const empty = fakeStore([task()]);
        await expect(applySpeechResult('t1', { transcript: '   ' }, empty.store)).resolves.toBe('empty');
        expect(empty.state.updateTask).not.toHaveBeenCalled();
    });

    it('discards an empty transcript\'s task, then each recording file once, even when the delete fails', async () => {
        const { state, store } = fakeStore([task()]);
        state.deleteTask.mockRejectedValueOnce(new Error('locked'));
        const deleted: string[] = [];
        const warned: string[] = [];
        await discardEmptySpeechTask('t1', [{ uri: 'file:///a.wav' }, null, { uri: '' }, { uri: 'file:///a.wav' }, { uri: 'file:///b.wav' }], 'whisper_empty_transcript', {
            store,
            deleteFile: (file, reason) => deleted.push(`${file.uri}:${reason}`),
            onWarn: (message) => warned.push(message),
        });
        expect(state.deleteTask).toHaveBeenCalledWith('t1');
        expect(warned).toEqual(['Failed to discard empty speech task']);
        expect(deleted).toEqual(['file:///a.wav:whisper_empty_transcript', 'file:///b.wav:whisper_empty_transcript']);
    });
});


describe('the audio mime table', () => {
    it('names each recording extension once, for the attachment and the upload alike', () => {
        expect(getAudioMimeType('.webm')).toBe('audio/webm');
        expect(getAudioMimeType('.WAV')).toBe('audio/wav');
        expect(getAudioMimeType('.m4a')).toBe('audio/mp4');
        expect(getAudioMimeType('.aac')).toBe('audio/aac');
        expect(getAudioMimeType('.mp3')).toBe('audio/mpeg');
        expect(getAudioMimeType('.caf')).toBe('audio/x-caf');
        expect(getAudioMimeType('.3gp')).toBe('audio/3gpp');
        expect(getAudioMimeType('.ogg')).toBe('audio/mp4');
    });
});


describe('a late transcript on the task as stored', () => {
    const syncLanding = (tasks: Task[], landing: (task: Task) => Task) => {
        const { state, store } = fakeStore(tasks);
        let reads = 0;

        const landed = { getState: () => {
            reads += 1;
            if (reads === 2) state.tasks = state.tasks.map(landing);
            return state;
        } } as unknown as QuickCaptureAudioStore;
        return { state, store: landed, plain: store };
    };

    it('makes no project when a sync gave the task one before the write', async () => {
        const { state, store } = syncLanding([task()], (entry) => ({ ...entry, projectId: 'p-synced' }));
        await expect(applySpeechResult('t1', { transcript: 'Paint', title: 'Paint', projectTitle: 'Garage' }, store)).resolves.toBe('applied');
        expect(state.addProject).not.toHaveBeenCalled();
        expect(state.tasks[0]?.projectId).toBe('p-synced');
        expect(state.tasks[0]?.title).toBe('Paint');
        expect(state.tasks[0]?.description).toBe('+Garage');
    });

    it('keeps a title the user typed after the save, and still applies the rest', async () => {
        const saved = 'Audio note 06/29/2026, 9:00 AM';
        const { state, store } = syncLanding([task({ title: saved })], (entry) => ({ ...entry, title: 'Call the plumber' }));
        await applySpeechResult('t1', { transcript: 'Fix the sink', title: 'Fix the sink', tags: ['#home'] }, store, { titleAtSave: saved });
        expect(state.tasks[0]?.title).toBe('Call the plumber');
        expect(state.tasks[0]?.tags).toEqual(['#home']);
        const untouched = fakeStore([task({ title: saved })]);
        await applySpeechResult('t1', { transcript: 'Fix the sink', title: 'Fix the sink' }, untouched.store, { titleAtSave: saved });
        expect(untouched.state.tasks[0]?.title).toBe('Fix the sink');
    });
});

describe('a spoken date on a task that is Someday only by the project default', () => {
    const spoken = { transcript: 'Paint', title: 'Paint', dueDate: '2027-03-01' };

    it('saves the date and Next in the same update', async () => {
        const { state, store } = fakeStore([task({ status: 'someday' })]);
        await applySpeechResult('t1', spoken, store, { somedayIsProjectDefault: true });
        expect(state.updateTask).toHaveBeenCalledTimes(1);
        expect(state.tasks[0]).toMatchObject({ status: 'next', dueDate: '2027-03-01' });
    });

    it('keeps Someday when the capture does not say that it is the default', async () => {
        const { state, store } = fakeStore([task({ status: 'someday' })]);
        await applySpeechResult('t1', spoken, store);
        expect(state.tasks[0]).toMatchObject({ status: 'someday', dueDate: '2027-03-01' });
    });
});

describe('speech provider dispatch', () => {
    const ports = () => ({
        readBytes: vi.fn(async () => ({ bytes: new Uint8Array([1]), mimeType: 'audio/mp4' })),
        withOpenAIUpload: vi.fn(),
        transcribeLocal: vi.fn(async () => 'Call the bank'),
        logWarn: vi.fn(),
    });

    it('preserves a custom server model through parsing and retry', async () => {
        const models: string[] = [];
        const p = ports();
        p.withOpenAIUpload.mockImplementation(async send => send({ part: new Blob(['synthetic']) }));
        const result = await dispatchSpeechCapture({ provider: 'openai', model: 'local-transcribe',
            parseModel: 'gpt-4o-custom-alias', baseUrl: 'http://localhost:8000/v1' }, false, {
            ...p, fetcher: async (input, init) => {
                expect(String(input).startsWith('http://localhost:8000/v1/')).toBe(true);
                if (String(input).endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Buy milk' }));
                models.push(JSON.parse(String(init?.body)).model);
                return new Response('Unavailable', { status: 503 });
            },
        });
        expect(models).toEqual(Array(4).fill('gpt-4o-custom-alias'));
        expect(result.transcript).toBe('Buy milk');
    });

    it('refuses a cloud provider in a FOSS build and logs it, before reading the recording', async () => {
        const p = ports();
        await expect(dispatchSpeechCapture({ provider: 'gemini', apiKey: 'secret', model: 'gemini-2.5-flash' }, true, p))
            .rejects.toThrow(REMOTE_SPEECH_TO_TEXT_FOSS_ERROR);
        expect(p.logWarn).toHaveBeenCalledWith('Remote speech-to-text blocked in FOSS build', { scope: 'speech', force: true, extra: { provider: 'gemini' } });
        expect(p.readBytes).not.toHaveBeenCalled();
    });

    it('transcribes Whisper on the device', async () => {
        const p = ports();
        const result = await dispatchSpeechCapture({ provider: 'whisper', model: 'whisper-tiny', mode: 'transcribe_only' }, true, p);
        expect(p.transcribeLocal).toHaveBeenCalledTimes(1);
        expect(result.transcript).toBe('Call the bank');
        expect(p.logWarn).not.toHaveBeenCalled();
    });
});
