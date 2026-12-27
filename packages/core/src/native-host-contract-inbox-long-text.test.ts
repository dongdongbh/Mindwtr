import { beforeEach, describe, expect, it } from 'vitest';
import { createNativeHostContract, type NativeHostResult, type NativeInboxProcessingView } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Task } from './types';
import { generateUUID } from './uuid';

const TITLE_LIMIT = 100_000;
const NOTE_LIMIT = 500_000;
const T0 = '2026-09-01T00:00:00.000Z';
const text = (length: number, word: string) => word.repeat(Math.ceil(length / word.length)).slice(0, length - 1) + 'z';
const ok = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

let host: ReturnType<typeof createNativeHostContract>;
let durable: AppData;
const saved = () => durable.tasks.find((task) => task.id === 'inbox-a')!;
const start = () => ok(host.startInboxProcessing({ mode: 'quick', mergeSyncedChanges: true })).view!;
const editWith = (view: NativeInboxProcessingView, field: string, value: string) => host.getInboxProcessingStep({
    sessionId: view.sessionId, taskId: view.taskId, step: view.step, edit: { type: 'set', field, value } as never });
const target = (view: NativeInboxProcessingView) => ({ sessionId: view.sessionId, taskId: view.taskId, requestId: generateUUID() });

const seed = async (first: Partial<Task> = {}) => {
    await flushPendingSave();
    resetForTests();
    const task = (id: string, title: string): Task => ({ id, title, status: 'inbox', contexts: [], tags: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'phone' });
    durable = { tasks: [{ ...task('inbox-a', 'Call the plumber'), ...first }, task('inbox-b', 'Plan the trip')], projects: [], sections: [], areas: [], people: [],
        settings: { deviceId: 'phone', gtd: { taskEditor: { hidden: [], defaultsVersion: 6 } } } };
    setStorageAdapter({ getData: async () => structuredClone(durable), saveData: async (data) => { durable = structuredClone(data); } });
    useTaskStore.setState({ tasks: [], _allTasks: [], projects: [], _allProjects: [], sections: [], _allSections: [], areas: [], people: [], persistenceFailure: null });
    host = createNativeHostContract();
    expect(await host.activate({ writeSafetyReady: true })).toMatchObject({ ok: true });
    await flushPendingSave();
};

describe('long title and note in Process Inbox', () => {
    beforeEach(() => seed());

    const decide = (view: NativeInboxProcessingView, way: string) => way === 'Skip' ? target(view)
        : { ...target(view), step: view.step, decision: { choice: 'reference' } };
    const typed = (title: string, description: string) => {
        const opened = start();
        ok(editWith(opened, 'title', title));
        return ok(editWith(opened, 'description', description));
    };

    const lengths = [['10,350 characters', 10_350, 10_350], ['the limit', TITLE_LIMIT, NOTE_LIMIT]] as const;
    for (const way of ['Skip', 'Reference']) for (const [name, titleLength, noteLength] of lengths) {
        it(`${way} stores ${name} in full`, async () => {
            const title = text(titleLength, 'word ');
            const note = text(noteLength, 'note ');
            const view = typed(title, note);
            const request = decide(view, way);
            ok('decision' in request ? await host.commitInboxProcessingStep(request) : await host.skipInboxProcessingTask(request));
            await flushPendingSave();
            expect(saved().title === title).toBe(true);
            expect(saved().description === note).toBe(true);
        });

        it(`a prepared ${way} stores ${name} in full`, async () => {
            await seed({ description: text(noteLength, 'old ') });
            const title = text(titleLength, 'word ');
            const note = text(noteLength, 'note ');
            const view = typed(title, note);
            const request = decide(view, way);
            const reply = ok('decision' in request ? host.inboxCommitPrepare(request) : host.inboxSkipPrepare(request));
            if (reply.kind !== 'prepared') throw new Error(reply.kind);
            ok(await host.inboxPreparedCommit(wire({ request, prepared: reply.prepared })));
            await flushPendingSave();
            expect(saved().title === title).toBe(true);
            expect(saved().description === note).toBe(true);
        });
    }

    it('refuses a text over the limit and keeps the text it had', async () => {
        ok(await host.setLanguage({ storedLanguage: 'de', systemLocale: 'en-US' }));
        const view = typed('Call the new plumber', 'Ask for the price');
        for (const [field, limit] of [['title', TITLE_LIMIT], ['description', NOTE_LIMIT], ['projectSearch', 10_000], ['nextAction', 10_000]] as const) {
            expect(editWith(view, field, text(limit, 'word ')).ok).toBe(true);
            expect(editWith(view, field, text(limit + 1, 'word '))).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT', message: 'This text is too long. Shorten it to save it.', userText: 'Dieser Text ist zu lang. Kürze ihn, um ihn zu speichern.' } });
        }
        const kept = ok(host.getInboxProcessingStep({ sessionId: view.sessionId, taskId: view.taskId, step: view.step }));
        expect([kept.draft.title.length, kept.draft.description.length]).toEqual([TITLE_LIMIT, NOTE_LIMIT]);
        ok(await host.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
    });

    it('opens a stored session whose waiting text the old limit refused', () => {
        const view = start();
        const note = text(10_350, 'note ');
        const stored = wire({ taskId: view.taskId, opened: view.session!.opened, answers: view.session!.answers, mode: view.mode, draft: view.draft,
            suggestionRevision: view.suggestionRevision, waiting: [{ edit: { type: 'set', field: 'description', value: note } }] });
        const resumed = ok(host.startInboxProcessing({ mode: 'guided', mergeSyncedChanges: true, resume: stored } as never)).view!;
        expect(resumed.draft.description === note).toBe(true);
    });
});
