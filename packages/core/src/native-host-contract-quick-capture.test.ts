import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureDateFormatting } from './date';
import { createNativeHostContract } from './native-host-contract';
import type { NativeQuickCaptureView } from './native-host-contract-quick-capture';
import { requestRowId } from './native-request-receipts';
import type { QuickCaptureOptions } from './quick-capture-model';
import { loadQuickCaptureFixture, seedQuickCaptureStore, type QuickCaptureFixture } from './quick-capture-model.replay';
import { replayAfterRestart } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import { generateUUID } from './uuid';

const fixture = loadQuickCaptureFixture();

describe('native host contract: the capture popup', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => {
        process.env.TZ = fixture.timeZone;
    });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    afterEach(async () => {
        vi.useRealTimers();
        configureDateFormatting();
        await flushPendingSave();
        resetForTests();
        vi.restoreAllMocks();
    });

    const openHost = async (settings = 'base', saveData?: (data: unknown) => Promise<void>, data: QuickCaptureFixture = fixture) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(fixture.now));
        const recorder = await seedQuickCaptureStore(data, { settings }, { saveData });
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        recorder.log.length = 0;
        return { host, recorder };
    };
    const value = <T,>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T => {
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.value;
    };
    const writes = (log: unknown[]) => log.map((entry) => (entry as unknown[])[0]);
    const chip = (view: NativeQuickCaptureView, kind: string) => view.preview.find((entry) => entry.kind === kind)?.value;


    it('previews, refuses invalid leads, and saves reminder syntax through the native contract', async () => {
        const { host } = await openHost();
        const options = value(host.openQuickCapture()).options;
        const text = 'Call /due:2030-11-12 17:00 /remind-due:1d /start:2030-11-12 09:00 /remind-start:30m';
        const preview = value(host.getQuickCaptureView({ text, options }));
        expect(preview.preview).toContainEqual(expect.objectContaining({ id: 'due-reminder', value: '1 day before' }));
        expect(preview.preview).toContainEqual(expect.objectContaining({ id: 'start-reminder', value: '30 min before' }));
        const refused = value(await host.submitQuickCapture({ text: 'Call /due:tomorrow /remind-due:1d', options, captureId: generateUUID() }));
        expect(refused).toMatchObject({ kind: 'refused' });
        const captureId = generateUUID();
        expect(value(await host.submitQuickCapture({ text, options, captureId }))).toMatchObject({ kind: 'saved', taskId: captureId });
        await flushPendingSave();
        expect(useTaskStore.getState()._allTasks.find(task => task.id === captureId)).toMatchObject({
            title: 'Call', dueReminderLeadMinutes: 1440, startReminderLeadMinutes: 30, reminderPolicy: 'inherit',
        });
    });

    it('returns caret-aware acceptance and explicit project identity without creating a project', async () => {
        const { host, recorder } = await openHost();
        const text = 'Before +La after';
        const offered = value(host.getQuickCaptureAutocomplete({ text, caret: 10 }));
        expect(offered.originalText).toBe(text);
        expect(offered.items).toContainEqual({ label: 'Launch', text: 'Before after', caret: 7,
            edit: { type: 'selectDestination', destination: { kind: 'project', id: 'p-launch' } } });
        expect(value(host.getQuickCaptureAutocomplete({ text, caret: 10, selectionEnd: 12 })).items).toEqual([]);
        expect(host.getQuickCaptureAutocomplete({ text, caret: text.length + 1 })).toMatchObject({ ok: false });
        expect(recorder.log).toEqual([]);
    });

    it('keeps contextual sections without making them explicit inline overrides', async () => {
        const { host } = await openHost();
        const section = await useTaskStore.getState().addSection('p-home', 'Planning');
        if (!section) throw new Error('Section was not created');
        const options = value(host.openQuickCapture({ initialProps: { projectId: 'p-home', sectionId: section.id } })).options;
        expect(options.destination).toBeUndefined();
        expect(options.sectionId).toBe(section.id);
        const shown = value(host.getQuickCaptureView({ text: 'Capture', options }));
        expect(shown.destination.value).toEqual({ kind: 'project', id: 'p-home', sectionId: section.id });
        expect(shown.destination.label).toContain('Planning');
        const overridden = value(host.getQuickCaptureView({ text: 'Capture +Launch', options }));
        expect(overridden.destination.value).toEqual({ kind: 'project', id: 'p-launch' });
        expect(host.openQuickCapture({ initialProps: { projectId: 'missing' } })).toMatchObject({ ok: false });
    });

    it('saves a project capture opened as Next as a Next action in that project', async () => {
        const { host } = await openHost();
        const plain = value(host.openQuickCapture({ initialProps: { projectId: 'p-home' } })).options;
        expect(plain.status).toBeUndefined();
        const opened = value(host.openQuickCapture({ initialProps: { projectId: 'p-home', status: 'next' } })).options;
        expect(opened.status).toBe('next');
        const shown = value(host.getQuickCaptureView({ text: 'Order paint', options: opened })).options;
        const options = value(host.editQuickCapture({ text: 'Order paint', options: shown, edit: { type: 'setNote', value: 'Two cans' } })).view.options;
        expect(options).toMatchObject({ status: 'next', note: 'Two cans' });
        const captureId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: 'Order paint', options, captureId }))).toMatchObject({ kind: 'saved', taskId: captureId });
        const plainId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: 'Plain capture', options: plain, captureId: plainId }))).toMatchObject({ kind: 'saved' });
        await flushPendingSave();
        const tasks = useTaskStore.getState()._allTasks;
        expect(tasks.find(task => task.id === captureId)).toMatchObject({ projectId: 'p-home', status: 'next' });
        expect(tasks.find(task => task.id === plainId)).toMatchObject({ projectId: 'p-home', status: 'inbox' });
        expect(host.openQuickCapture({ initialProps: { status: 'next' } })).toMatchObject({ ok: false });
        expect(host.openQuickCapture({ initialProps: { projectId: 'p-home', status: 'waiting' } })).toMatchObject({ ok: false });
        expect(host.getQuickCaptureView({ text: 'x', options: { ...options, status: 'waiting' as 'next' } })).toMatchObject({ ok: false });
    });

    it('opens a capture inside a project with the status from the setting and keeps it for that window', async () => {
        const { host } = await openHost();
        const section = await useTaskStore.getState().addSection('p-home', 'Planning');
        if (!section) throw new Error('Section was not created');
        const projectTask = { projectId: 'p-home', sectionId: section.id };
        expect(value(host.openQuickCapture({ projectTask })).options.status).toBe('next');
        await useTaskStore.getState().updateSettings({ gtd: { defaultProjectTaskStatus: 'someday' } });
        const options = value(host.openQuickCapture({ projectTask })).options;
        expect(options).toMatchObject({ projectId: 'p-home', sectionId: section.id, status: 'someday' });
        await useTaskStore.getState().updateSettings({ gtd: { defaultProjectTaskStatus: 'next' } });
        const save = async (text: string, from = options) => {
            const captureId = generateUUID();
            expect(value(await host.submitQuickCapture({ text, options: from, captureId }))).toMatchObject({ kind: 'saved', taskId: captureId });
            return useTaskStore.getState()._allTasks.find((task) => task.id === captureId);
        };
        expect(await save('Order paint')).toMatchObject({ projectId: 'p-home', sectionId: section.id, status: 'someday' });
        expect(await save('Call the painter /waiting')).toMatchObject({ status: 'waiting' });
        const starred = value(host.editQuickCapture({ text: 'Paint today', options, edit: { type: 'toggleFocus' } })).view.options;
        expect(await save('Paint today', starred)).toMatchObject({ status: 'next', isFocusedToday: true });
        for (const dated of [{ ...options, dueDate: '2027-03-01' }, { ...options, startTime: '2027-03-01' }])
            expect((await save(`Paint with ${dated.dueDate ? 'due' : 'start'} date`, dated))?.status).toBe('next');
        expect(value(host.openQuickCapture({ initialProps: { projectId: 'p-home' } })).options.status).toBeUndefined();
        expect(value(host.openQuickCapture()).options.status).toBeUndefined();
    });

    it('refuses a project capture without a live project or with unknown fields', async () => {
        const { host } = await openHost();
        for (const input of [{ projectTask: {} }, { projectTask: { projectId: 'missing' } }, { projectTask: { projectId: 'p-home', status: 'someday' } },
            { projectTask: { projectId: 'p-home' }, initialProps: { projectId: 'p-home' } }, { projectTask: null }]) {
            expect(host.openQuickCapture(input as never)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });

    it('keeps a captured bare link as an attachment so its page title can be looked up (#1606)', async () => {
        const { host } = await openHost();
        const options = value(host.openQuickCapture()).options;
        const url = 'https://news.mindwtr.app/story';
        const preparedId = generateUUID();
        const prepared = value(host.prepareQuickCapture({ text: url, options, captureId: preparedId }));
        if (prepared.kind !== 'prepared') throw new Error(prepared.kind);
        expect(prepared.prepared.task).toMatchObject({ title: url, attachments: [expect.objectContaining({ kind: 'link', uri: url, title: 'news.mindwtr.app/story' })] });
        const committed = value(await host.commitPreparedQuickCapture(JSON.parse(JSON.stringify({ request: prepared.prepared.request, prepared: prepared.prepared }))));
        expect(committed).toMatchObject({ kind: 'saved', taskId: preparedId });
        await flushPendingSave();
        expect(value(host.getLinkTitleTarget({ kind: 'capture', taskId: preparedId, text: url })).target?.url).toBe(url);
        const captureId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: url, options, captureId }))).toMatchObject({ kind: 'saved', taskId: captureId });
        await flushPendingSave();
        expect(useTaskStore.getState()._tasksById.get(captureId)?.attachments).toEqual([expect.objectContaining({ kind: 'link', uri: url })]);
        expect(value(host.getLinkTitleTarget({ kind: 'capture', taskId: captureId, text: url })).target?.url).toBe(url);
        const plainId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: `Read ${url}`, options, captureId: plainId }))).toMatchObject({ kind: 'saved' });
        await flushPendingSave();
        expect(useTaskStore.getState()._tasksById.get(plainId)?.attachments ?? []).toEqual([]);
    });

    it('moves a kept global draft into a project as a Next action', async () => {
        const { host } = await openHost();
        const kept = value(host.getQuickCaptureView({ text: 'Stale draft 1600', options: value(host.openQuickCapture()).options })).options;
        const moved = value(host.editQuickCapture({ text: 'Stale draft 1600', options: { ...kept, status: 'next' },
            edit: { type: 'selectDestination', destination: { kind: 'project', id: 'p-home' } } })).view;
        expect(moved.destination.value).toEqual({ kind: 'project', id: 'p-home' });
        expect(moved.options.status).toBe('next');
        const captureId = generateUUID();
        const prepared = value(host.prepareQuickCapture({ text: 'Stale draft 1600', options: moved.options, captureId }));
        expect(prepared).toMatchObject({ kind: 'prepared', prepared: { task: { title: 'Stale draft 1600', projectId: 'p-home', status: 'next' } } });
    });

    it('retains an autocomplete project that disappears before selection and refuses a fallback save', async () => {
        const { host } = await openHost();
        const text = 'Call +La';
        const offered = value(host.getQuickCaptureAutocomplete({ text, caret: text.length })).items.find(item => item.label === 'Launch');
        if (!offered?.edit) throw new Error('Project suggestion missing');
        const options = value(host.openQuickCapture()).options;
        useTaskStore.setState(state => ({ _allProjects: state._allProjects.map(project => project.id === 'p-launch'
            ? { ...project, deletedAt: fixture.now } : project) }));
        const edited = value(host.editQuickCapture({ text: offered.text, options, edit: offered.edit })).view;
        expect(edited.options.destination).toEqual({ kind: 'project', id: 'p-launch' });
        expect(edited.destination.available).toBe(false);
        expect(edited.canSave).toBe(false);
        const captureId = generateUUID();
        expect(await host.submitQuickCapture({ text: offered.text, options: edited.options, captureId })).toMatchObject({ ok: false });
        expect(useTaskStore.getState()._allTasks.some(task => task.id === captureId)).toBe(false);
    });

    it('keeps explicit None over inline project syntax through view and durable submission', async () => {
        const { host } = await openHost();
        const options = value(host.editQuickCapture({ text: 'Capture +Unknown', options: value(host.openQuickCapture()).options,
            edit: { type: 'selectDestination', destination: { kind: 'none' } } })).view.options;
        const shown = value(host.getQuickCaptureView({ text: 'Capture +Unknown', options, picker: { kind: 'destination', query: '' } }));
        expect(shown.destination.value).toEqual({ kind: 'none' });
        expect(shown.preview.some(entry => entry.kind === 'project')).toBe(false);
        const captureId = generateUUID();
        value(await host.submitQuickCapture({ text: 'Capture +Unknown', options, captureId }));
        expect(useTaskStore.getState()._allTasks.find(task => task.id === captureId)?.projectId).toBeUndefined();
        expect(useTaskStore.getState().projects.some(project => project.title === 'Unknown')).toBe(false);
    });

    it('freezes audio destination IDs and pending creation before asynchronous work, then retains a removed target', async () => {
        const { host } = await openHost();
        const options = value(host.openQuickCapture()).options;
        const admitted = value(host.admitQuickCaptureAudio({ text: 'Call +Launch', options })).options;
        expect(admitted.audioDestination).toEqual({ destination: { kind: 'project', id: 'p-launch' } });
        const pending = value(host.admitQuickCaptureAudio({ text: 'Call +NewProject', options })).options;
        expect(pending.audioDestination?.projectToCreate).toEqual({ title: 'NewProject' });
        useTaskStore.setState(state => ({ _allProjects: state._allProjects.map(project => project.id === 'p-launch'
            ? { ...project, deletedAt: fixture.now } : project) }));
        const captureId = generateUUID();
        expect(value(host.admitQuickCaptureAudio({ text: 'Call +Launch', options: admitted })).options.audioDestination)
            .toEqual(admitted.audioDestination);
        expect(value(await host.submitQuickCaptureAudio({ text: 'Call +Launch', options: admitted, captureId,
            fallbackTitle: 'Audio note', attachments: [] }))).toMatchObject({ kind: 'refused' });
        expect(useTaskStore.getState()._allTasks.some(task => task.id === captureId)).toBe(false);
        expect(admitted.audioDestination).toEqual({ destination: { kind: 'project', id: 'p-launch' } });
    });

    it('does not read an opener preset: the capture saves as the tab-bar popup does', async () => {
        const { host } = await openHost();
        const preset = { projectId: 'p-home', status: 'next' } as const;
        const opened = value(host.openQuickCapture());
        const chosen = value(host.editQuickCapture({ text: '', options: opened.options, edit: { type: 'selectProject', projectId: 'p-home' }, preset } as never));
        const saved = value(await host.submitQuickCapture({ text: 'Fix the gate', options: chosen.view.options, captureId: generateUUID(), preset } as never));
        expect(useTaskStore.getState()._allTasks.find((task) => task.id === (saved as { taskId: string }).taskId)?.status).toBe('inbox');
        expect(await host.submitQuickCapture({ text: 'x', options: chosen.view.options, captureId: generateUUID(), preset: { status: 'done' } } as never))
            .toMatchObject({ ok: true });
    });


    it('saves a voice capture with its recording, titled by the draft or the fallback, once per capture ID', async () => {
        const { host } = await openHost();
        const opened = value(host.openQuickCapture());
        const attachment = {
            id: 'att-1', kind: 'file' as const, title: 'Audio note 1', uri: 'file:///docs/attachments/att-1.m4a', mimeType: 'audio/mp4',
            createdAt: fixture.now, updatedAt: fixture.now, localStatus: 'available' as const,
        };
        const captureId = generateUUID();
        const saved = value(await host.submitQuickCaptureAudio({ text: '  ', options: opened.options, captureId, fallbackTitle: 'Audio note 9:00 AM', attachments: [attachment] }));
        expect(saved).toMatchObject({ kind: 'saved', taskId: captureId.toLowerCase(), next: 'close' });
        const task = useTaskStore.getState()._allTasks.find((entry) => entry.id === captureId.toLowerCase())!;
        expect(task.title).toBe('Audio note 9:00 AM');
        expect(task.attachments?.map((entry) => entry.uri)).toEqual([attachment.uri]);
        const count = useTaskStore.getState()._allTasks.length;
        value(await host.submitQuickCaptureAudio({ text: '  ', options: opened.options, captureId, fallbackTitle: 'Audio note 9:00 AM', attachments: [attachment] }));
        expect(useTaskStore.getState()._allTasks.length).toBe(count);

        const typed = value(await host.submitQuickCaptureAudio({ text: 'Call the bank', options: opened.options, captureId: generateUUID(), fallbackTitle: 'Audio note', attachments: [] }));
        expect(useTaskStore.getState()._allTasks.find((entry) => entry.id === (typed as { taskId: string }).taskId)?.title).toBe('Call the bank');
        expect(await host.submitQuickCaptureAudio({ text: '', options: opened.options, captureId: 'not-a-uuid', fallbackTitle: 'Audio note', attachments: [] }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });


    it('a popup Save with a kept recording follows Save and edit and Add another; a stop closes', async () => {
        const { host } = await openHost();
        const options = value(host.openQuickCapture()).options;
        const audio = (id: string) => ({
            id, kind: 'file' as const, title: 'Audio note 1', uri: `file:///docs/attachments/${id}.m4a`, mimeType: 'audio/mp4',
            createdAt: fixture.now, updatedAt: fixture.now, localStatus: 'available' as const,
        });
        const base = { text: 'Call the bank', fallbackTitle: 'Audio note', attachments: [audio('att-2')] };
        expect(value(await host.submitQuickCaptureAudio({ ...base, options, captureId: generateUUID(), openAfterSave: true } as never)))
            .toMatchObject({ kind: 'saved', next: 'open', reset: null });
        const another = { ...options, addAnother: true };
        const kept = value(await host.submitQuickCaptureAudio({ ...base, options: another, captureId: generateUUID(), openAfterSave: false } as never));
        expect(kept).toMatchObject({ kind: 'saved', next: 'addAnother', reset: { text: '' } });
        expect((kept as { reset: { options: { addAnother: boolean } } }).reset.options.addAnother).toBe(true);
        expect(value(await host.submitQuickCaptureAudio({ ...base, options: another, captureId: generateUUID() })))
            .toMatchObject({ kind: 'saved', next: 'close', reset: null });
        expect(await host.submitQuickCaptureAudio({ ...base, options, captureId: generateUUID(), openAfterSave: 'yes' } as never))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });


    it('retries a voice capture whose save failed by saving it, and refuses a capture ID whose task was deleted', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host } = await openHost('base', saveData);
        const options = value(host.openQuickCapture()).options;
        const captureId = generateUUID();
        const input = { text: '', options, captureId, fallbackTitle: 'Audio note 9:00 AM', attachments: [] };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.submitQuickCaptureAudio(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });

        expect(useTaskStore.getState().tasks.some((task) => task.id === captureId.toLowerCase())).toBe(true);
        saveData.mockClear();
        saveData.mockResolvedValue(undefined);
        expect(value(await host.submitQuickCaptureAudio(input))).toMatchObject({ kind: 'saved', taskId: captureId.toLowerCase() });
        expect(saveData).toHaveBeenCalled();


        const deletedId = generateUUID().toLowerCase();
        await useTaskStore.getState().addTask('Audio note', {}, { captureId: deletedId });
        await useTaskStore.getState().deleteTask(deletedId);
        expect(await host.submitQuickCaptureAudio({ ...input, captureId: deletedId })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('offers saved unused contexts and invalidates retained context choices when only settings changes', async () => {
        const { host } = await openHost();
        const opened = value(host.openQuickCapture());
        value(host.getQuickCaptureView({ text: 'Plan', options: opened.options, picker: { kind: 'context', query: 'saved' } }));
        const tasks = useTaskStore.getState()._allTasks;
        await useTaskStore.getState().addContext('saved unused');
        expect(useTaskStore.getState()._allTasks).toBe(tasks);
        expect(value(host.getQuickCaptureView({ text: 'Plan', options: opened.options, picker: { kind: 'context', query: 'saved' } })).picker)
            .toMatchObject({ items: [{ label: '@saved unused' }] });
        expect(value(host.getQuickCaptureView({ text: 'Plan', options: opened.options, picker: { kind: 'context', query: '' } })).picker)
            .toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ label: '@saved unused' })]) });
    });

    it('opens with the default area and carries the edit on every control', async () => {
        const { host } = await openHost('fixedArea');
        const view = value(host.openQuickCapture());
        expect(view.options).toEqual({
            note: '', dueDate: null, dueDateHasTime: false, startTime: null, contexts: [],
            projectId: null, areaId: 'a-home', priority: null, focus: false, addAnother: false,
        });
        expect(view.canSave).toBe(false);
        expect(view.area).toEqual({ label: 'Home', accessibilityLabel: 'Area: Home', reset: { type: 'selectArea', areaId: null } });
        expect(view.priority).toEqual({ label: 'Priority', accessibilityLabel: 'Priority: Priority', value: null, reset: { type: 'setPriority', priority: null } });
        expect(view.due.quickDates.map((entry) => [entry.label, entry.edit])).toEqual([
            ['Today', { type: 'setDueDay', day: '2026-09-23' }],
            ['Tomorrow', { type: 'setDueDay', day: '2026-09-24' }],
            ['Next week', { type: 'setDueDay', day: '2026-09-28' }],
        ]);
        expect(view.addAnother.edit).toEqual({ type: 'setAddAnother', value: true });

        const picked = value(host.editQuickCapture({ text: 'Plan', options: view.options, edit: view.due.quickDates[1].edit }));
        expect(picked.notice).toBeNull();
        expect(picked.view.due.quickDates[1]).toMatchObject({ selected: true, edit: { type: 'clearDueDate' } });
        expect(picked.view.due.time?.clear).toEqual({ type: 'clearDueTime' });

        const partial = value(host.getQuickCaptureView({ text: 'Plan', options: picked.view.options, picker: { kind: 'project', query: 'home' } }));
        expect(partial.picker).toMatchObject({ kind: 'project', total: 1, create: { label: 'Create "home"', accessibilityLabel: 'Create: home' } });
        const projects = value(host.getQuickCaptureView({ text: 'Plan', options: picked.view.options, picker: { kind: 'project', query: 'home repairs' } }));
        expect(projects.picker).toMatchObject({
            kind: 'project', query: 'home repairs', total: 1, create: null,
            items: [{ id: 'p-home', label: 'Home Repairs', edit: { type: 'selectProject', projectId: 'p-home' } }],
        });
        const contexts = value(host.getQuickCaptureView({ text: 'Plan', options: picked.view.options, picker: { kind: 'context', query: 'home off' } }));
        expect(contexts.picker).toMatchObject({
            kind: 'context',
            add: { label: 'home off', edit: { type: 'addContexts', query: 'home off' } },
            items: [{ label: '@home office', selected: false, edit: { type: 'toggleContext', value: '@home office' } }],
        });
    });

    it('keeps archived contexts out of blank capture choices but finds them when typed', async () => {
        const { host } = await openHost();
        const state = useTaskStore.getState();
        const base = state._allTasks[0]!;
        useTaskStore.setState({ _allTasks: [
            ...state._allTasks,
            { ...base, id: 'archived-only', status: 'archived', contexts: ['@archived-only'] },
            { ...base, id: 'deleted-only', deletedAt: '2026-09-27T00:00:00.000Z', contexts: ['@deleted-only'] },
        ] });
        const options = value(host.openQuickCapture()).options;
        const picker = (query: string) => value(host.getQuickCaptureView({ text: 'Plan', options, picker: { kind: 'context', query } })).picker;
        expect(picker('')?.items.some((item) => item.label === '@archived-only')).toBe(false);
        expect(picker('arch')?.items).toMatchObject([{ label: '@archived-only' }]);
        expect(picker('@home office, arch')?.items).toMatchObject([{ label: '@archived-only' }]);
        expect(picker('dele')?.items).toEqual([]);
    });

    it('formats dates with the user\'s settings, never the global configuration', async () => {
        const { host } = await openHost('base');
        await useTaskStore.getState().updateSettings({ dateFormat: 'ymd' });
        configureDateFormatting({ language: 'de' });
        const view = value(host.openQuickCapture());
        const edited = value(host.editQuickCapture({ text: 'Pay rent /start:friday', options: view.options, edit: { type: 'setDueDay', day: '2026-10-01' } }));
        expect(edited.view.due.label).toBe('2026-10-01');
        expect(chip(edited.view, 'due')).toBe('2026-10-01');
        expect(chip(edited.view, 'start')).toBe('2026-09-25');
    });

    it('reads typed dates with the date format and language settings, including a synced change (#1006, #1059)', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const dueDay = async (text: string) => {
            const saved = value(await host.submitQuickCapture({ text, options, captureId: generateUUID() }));
            if (saved.kind !== 'saved') throw new Error(JSON.stringify(saved));
            return useTaskStore.getState()._tasksById.get(saved.taskId)?.dueDate?.slice(5, 10);
        };
        await useTaskStore.getState().updateSettings({ dateFormat: 'dmy' });
        expect(await dueDay('Pay rent /due:10/8')).toBe('08-10');

        useTaskStore.setState({ settings: { ...useTaskStore.getState().settings, dateFormat: 'mdy', language: 'de' } });
        expect(await dueDay('Pay rent /due:10/8')).toBe('10-08');
        expect(await dueDay('Miete zahlen morgen')).toBe('09-24');
    });

    it('refuses bad input and explains a refused edit', async () => {
        const { host } = await openHost('focusFull');
        const view = value(host.openQuickCapture());
        const { addAnother: _addAnother, ...partial } = view.options;
        expect(host.getQuickCaptureView({ text: 'x', options: partial as QuickCaptureOptions })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(host.editQuickCapture({ text: 'x', options: view.options, edit: { type: 'setDueDay', day: '2026-02-30' } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(host.editQuickCapture({ text: 'x', options: view.options, edit: { type: 'selectProject', projectId: 'p-old' } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        const focus = value(host.editQuickCapture({ text: 'x', options: view.options, edit: view.focus.edit }));
        expect(focus.notice).toEqual({ tone: 'warning', title: 'Focus', message: 'Max 1 focus item(s)' });
        expect(focus.view.options.focus).toBe(false);
        expect(await host.submitQuickCapture({ text: '   ', options: view.options, captureId: generateUUID() }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });


        const off = (await openHost('noPriorities')).host;
        const offView = value(off.openQuickCapture());
        expect(offView.priority).toBeNull();
        expect(off.editQuickCapture({ text: 'x', options: offView.options, edit: { type: 'setPriority', priority: 'high' } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(off.getQuickCaptureView({ text: 'x', options: offView.options, picker: { kind: 'priority' } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(value(off.getQuickCaptureView({ text: 'x', options: { ...offView.options, priority: 'high' } })).options.priority).toBeNull();
    });

    it('keeps one parse-options bag between rebuilds: preview and save agree, the next capture knows the last one', async () => {
        const { host } = await openHost('base');
        let options = value(host.editQuickCapture({ text: '', options: value(host.openQuickCapture()).options, edit: { type: 'setAddAnother', value: true } })).view.options;

        await useTaskStore.getState().addTask('Synced', { contexts: ['@focus time'] });
        const draft = value(host.getQuickCaptureView({ text: 'x @focus time', options }));
        expect(draft.preview.filter((entry) => entry.kind === 'context').map((entry) => entry.value)).toEqual(['@focus']);
        const saved = value(await host.submitQuickCapture({ text: 'x @focus time', options, captureId: generateUUID() }));
        expect(saved).toMatchObject({ kind: 'saved', next: 'addAnother', reset: { text: '', options: { addAnother: true } } });
        expect(useTaskStore.getState().tasks.find((task) => task.title === 'x time')?.contexts).toEqual(['@focus']);
        options = saved.kind === 'saved' ? saved.reset!.options : options;
        const next = value(host.getQuickCaptureView({ text: 'y @focus time', options }));
        expect(next.preview.filter((entry) => entry.kind === 'context').map((entry) => entry.value)).toEqual(['@focus time']);
    });

    it('accepts an inherited skip snapshot in the prepared capture transport and retry', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host } = await openHost('base', saveData);
        await useTaskStore.getState().updateSettings({ taskReminderDefault: 'skip' });
        await flushPendingSave();
        const options = value(host.openQuickCapture()).options;
        const captureId = generateUUID();
        saveData.mockRejectedValue(new Error('disk unavailable'));
        const input = { text: 'Inherited reminders', options, captureId };
        expect(await host.submitQuickCapture(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        saveData.mockResolvedValue(undefined);
        expect(value(await host.submitQuickCapture(input))).toMatchObject({ kind: 'saved', taskId: captureId.toLowerCase() });
        const saved = useTaskStore.getState().tasks.find((task) => task.id === captureId.toLowerCase());
        expect(saved).toMatchObject({ reminderPolicy: 'inherit', suppressMindwtrReminders: true });
    });

    it('retries a failed capture exactly: one task, and a lost reply writes nothing again', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost('base', saveData);
        const options = value(host.openQuickCapture()).options;
        const input = { text: 'Call @phone +Garden plan', options, captureId: generateUUID() };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.submitQuickCapture(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED', message: 'disk unavailable' } });
        const firstWrites = writes(recorder.log);
        expect(firstWrites).toEqual(['addProject', 'addTask', 'addTasks']);

        saveData.mockResolvedValue(undefined);
        const retried = value(await host.submitQuickCapture(input));
        expect(retried).toMatchObject({ kind: 'saved', taskId: input.captureId.toLowerCase(), next: 'close', reset: null });
        expect(writes(recorder.log)).toEqual(firstWrites);
        const saved = saveData.mock.lastCall?.[0] as { tasks: { id: string; title: string }[]; projects: { title: string }[] };
        expect(saved.tasks.filter((task) => task.title === 'Call')).toHaveLength(1);
        expect(saved.projects.filter((project) => project.title === 'Garden plan')).toHaveLength(1);

        const saves = saveData.mock.calls.length;
        expect(value(await host.submitQuickCapture(input))).toEqual(retried);
        expect(saveData).toHaveBeenCalledTimes(saves);
        expect(await host.submitQuickCapture({ ...input, text: 'Something else' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });


        const restarted = createNativeHostContract();
        expect(await restarted.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await restarted.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        recorder.log.length = 0;

        expect(await restarted.submitQuickCapture({ ...input, text: 'Call @phone' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(await restarted.submitQuickCapture({ ...input, options: { ...options, focus: true } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        expect(value(await restarted.submitQuickCapture(input))).toMatchObject({ kind: 'saved', taskId: input.captureId.toLowerCase() });
        expect(recorder.log).toEqual([]);
    });

    it('never reports SAVE_FAILED for a result that wrote nothing, and a refused capture ID stays free', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host } = await openHost('base', saveData);
        const options = value(host.openQuickCapture()).options;
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.submitQuickCapture({ text: 'First', options, captureId: generateUUID() }))
            .toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        expect(useTaskStore.getState().persistenceFailure).toBeTruthy();


        const captureId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: 'Pay rent /due:whenever', options, captureId })))
            .toMatchObject({ kind: 'refused' });
        expect(value(await host.submitQuickCaptureLines({ text: 'one\ntwo /due:whenever', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName: null })))
            .toMatchObject({ kind: 'refused' });
        expect(value(await host.submitQuickCapturePickerQuery({ picker: 'project', query: 'launch', text: 'x', options, requestId: generateUUID() })))
            .toEqual({ options: { ...options, projectId: 'p-launch', areaId: null, destination: { kind: 'project', id: 'p-launch' } }, created: false });

        saveData.mockResolvedValue(undefined);
        expect(value(await host.submitQuickCapture({ text: 'Pay rent /due:tomorrow', options, captureId })))
            .toMatchObject({ kind: 'saved', taskId: captureId.toLowerCase() });
    });

    it('reads a date-only option as a local day and refuses a non-canonical instant', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host } = await openHost('base', saveData);
        const options = value(host.openQuickCapture()).options;
        const view = value(host.getQuickCaptureView({ text: 'Plan', options: { ...options, dueDate: '2026-09-23' } }));
        expect(view.options.dueDate).toBe(new Date(2026, 8, 23).toISOString());
        expect(view.due.label).toBe('09/23/2026');
        const captureId = generateUUID();
        expect(value(await host.submitQuickCapture({ text: 'Plan', options: { ...options, dueDate: '2026-09-23' }, captureId })))
            .toMatchObject({ kind: 'saved' });
        expect(useTaskStore.getState().tasks.find((task) => task.id === captureId.toLowerCase())?.dueDate).toBe('2026-09-23');
        for (const dueDate of ['2026-09-23T10:00', '2026-09-23T14:00:00Z', '2026-02-30']) {
            expect(host.getQuickCaptureView({ text: 'Plan', options: { ...options, dueDate } })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
        expect(host.getQuickCaptureView({ text: 'Plan', options: { ...options, dueDate: '2026-09-23', dueDateHasTime: true } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('refuses a date command it cannot read and writes nothing', async () => {
        const { host, recorder } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        expect(value(await host.submitQuickCapture({ text: 'Pay rent /due:whenever', options, captureId: generateUUID() }))).toEqual({
            kind: 'refused',
            notice: { tone: 'warning', title: 'Notice', message: 'Invalid date command: /due:whenever', durationMs: 4200 },
        });
        expect(recorder.log).toEqual([]);
    });

    it('asks before several lines, then creates them once with one capture ID per line', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost('base', saveData);
        const options = value(host.openQuickCapture()).options;
        const text = 'Buy eggs @errands\nCall plumber';
        expect(value(await host.submitQuickCapture({ text, options, captureId: generateUUID() }))).toEqual({
            kind: 'confirmLines',
            confirm: { title: 'Create 2 tasks?', message: 'Buy eggs @errands\nCall plumber', confirmLabel: 'Create tasks', oneTaskLabel: 'Create as one task', cancelLabel: 'Cancel' },
            lineCount: 2,
        });
        expect(recorder.log).toEqual([]);
        const captureIds = [generateUUID(), generateUUID()];

        expect(await host.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName: null }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        const snapshot = value(await host.createQuickCaptureSnapshot())!;
        expect(snapshot.fileName).toMatch(/^data\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}\.snapshot\.json$/u);
        expect((JSON.parse(snapshot.contents) as { tasks: unknown[] }).tasks.length).toBe(fixture.tasks.length);
        const snapshotFileName = snapshot.fileName;
        expect(await host.submitQuickCaptureLines({ text, options, captureIds: [captureIds[0]], snapshotFileName }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName })).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        saveData.mockResolvedValue(undefined);
        expect(value(await host.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName })))
            .toEqual({ kind: 'saved', taskIds: captureIds.map((id) => id.toLowerCase()) });
        expect(writes(recorder.log)).toEqual(['addTasks']);
        const saved = saveData.mock.lastCall?.[0] as { tasks: { id: string; title: string; contexts: string[] }[] };
        expect(saved.tasks.filter((task) => captureIds.map((id) => id.toLowerCase()).includes(task.id)).map((task) => [task.title, task.contexts]))
            .toEqual([['Buy eggs', ['@errands']], ['Call plumber', []]]);
    });

    it('accepts the clash name the host wrote for the snapshot, and nothing else', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const snapshot = value(await host.createQuickCaptureSnapshot())!;
        const clash = snapshot.fileName.replace(/\.snapshot\.json$/u, '.1.snapshot.json');
        for (const other of ['data.other.snapshot.json', snapshot.fileName.replace(/\.snapshot\.json$/u, '.x.snapshot.json'), `${snapshot.fileName}.1`]) {
            expect(await host.submitQuickCaptureLines({ text: 'a\nb', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName: other }))
                .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        }
        expect(value(await host.submitQuickCaptureLines({ text: 'a\nb', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName: clash })))
            .toMatchObject({ kind: 'saved' });
    });

    it('refuses a batch whose snapshot is older than the data', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const snapshot = value(await host.createQuickCaptureSnapshot())!;
        await useTaskStore.getState().addTask('Synced meanwhile');
        expect(await host.submitQuickCaptureLines({ text: 'a\nb', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName: snapshot.fileName }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    });

    it('answers a batch retried after a restart from its tasks, preparing only missing lines', async () => {
        const { host, recorder } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const text = 'Plan beds +Garden plan\nCall Bob';
        const captureIds = [generateUUID(), generateUUID()];
        const snapshotFileName = value(await host.createQuickCaptureSnapshot())!.fileName;
        const saved = value(await host.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName }));
        await flushPendingSave();

        const restarted = createNativeHostContract();
        expect(await restarted.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await restarted.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        recorder.log.length = 0;

        expect(value(await restarted.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName: null }))).toEqual(saved);
        expect(await restarted.submitQuickCaptureLines({ text: 'Plan beds\nCall Bob', options, captureIds, snapshotFileName: null }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });


        const garden = useTaskStore.getState().projects.find((project) => project.title === 'Garden plan')!;
        await useTaskStore.getState().updateProject(garden.id, { status: 'archived' });
        await flushPendingSave();
        const again = createNativeHostContract();
        expect(await again.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await again.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        expect(await again.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName: null }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(recorder.log).toEqual([]);
        expect(useTaskStore.getState()._allProjects.filter((project) => project.title === 'Garden plan')).toHaveLength(1);


        const partial = [generateUUID(), generateUUID()];
        await useTaskStore.getState().addTask('Water', { status: 'inbox', areaId: undefined }, { captureId: partial[0] });
        recorder.log.length = 0;
        const snapshot = value(await restarted.createQuickCaptureSnapshot())!.fileName;
        expect(value(await restarted.submitQuickCaptureLines({ text: 'Water\nFeed cat', options, captureIds: partial, snapshotFileName: snapshot })))
            .toEqual({ kind: 'saved', taskIds: partial.map((id) => id.toLowerCase()) });
        expect(recorder.log.filter((entry) => (entry as unknown[])[0] === 'addTasks').map((entry) => ((entry as unknown[])[1] as { title: string }[]).map((item) => item.title)))
            .toEqual([['Feed cat']]);
    });

    it('creates a project from the picker search once, and chooses an existing one by its exact name', async () => {
        const saveData = vi.fn().mockResolvedValue(undefined);
        const { host, recorder } = await openHost('base', saveData);
        const opened = value(host.openQuickCapture());
        const options = value(host.editQuickCapture({ text: 'Draft', options: opened.options, edit: { type: 'selectArea', areaId: 'a-work' } })).view.options;
        const input = { picker: 'project' as const, query: ' Kitchen remodel ', text: 'Draft', options, requestId: generateUUID() };
        saveData.mockRejectedValue(new Error('disk unavailable'));
        expect(await host.submitQuickCapturePickerQuery(input)).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED' } });
        saveData.mockResolvedValue(undefined);
        const created = value(await host.submitQuickCapturePickerQuery(input));
        expect(writes(recorder.log)).toEqual(['addProject']);
        const project = useTaskStore.getState().projects.find((entry) => entry.title === 'Kitchen remodel')!;
        expect(project.areaId).toBe('a-work');
        expect(created).toEqual({ options: { ...options, projectId: project.id, areaId: null, destination: { kind: 'project', id: project.id } }, created: true });
        expect(value(host.getQuickCaptureView({ text: 'Draft', options: created.options })).project.label).toBe('Kitchen remodel');
        expect(value(await host.submitQuickCapturePickerQuery(input))).toEqual(created);

        const existing = value(await host.submitQuickCapturePickerQuery({ ...input, query: 'launch', requestId: generateUUID() }));
        expect(existing).toEqual({ options: { ...options, projectId: 'p-launch', areaId: null, destination: { kind: 'project', id: 'p-launch' } }, created: false });
        const area = value(await host.submitQuickCapturePickerQuery({ picker: 'area', query: 'Garden', text: 'Draft', options, requestId: generateUUID() }));
        expect(value(host.getQuickCaptureView({ text: 'Draft', options: area.options })).area.label).toBe('Garden');
        expect(writes(recorder.log)).toEqual(['addProject', 'addArea']);
    });

    it('names a picker\'s new project or area by its request UUID: a replay after a restart chooses it, renamed since, and writes nothing', async () => {
        const { host } = await openHost('base');
        const opened = value(host.openQuickCapture());
        const options = value(host.editQuickCapture({ text: 'Draft', options: opened.options, edit: { type: 'selectArea', areaId: 'a-work' } })).view.options;
        const project = { picker: 'project' as const, query: 'Kitchen remodel', text: 'Draft', options, requestId: generateUUID() };
        const area = { picker: 'area' as const, query: 'Garden', text: 'Draft', options, requestId: generateUUID() };
        const projectId = project.requestId.toLowerCase();
        const areaId = area.requestId.toLowerCase();
        expect(value(await host.submitQuickCapturePickerQuery(project))).toEqual({ options: { ...options, projectId, areaId: null, destination: { kind: 'project', id: projectId } }, created: true });
        expect(value(await host.submitQuickCapturePickerQuery(area))).toEqual({ options: { ...options, areaId, destination: { kind: 'area', id: areaId } }, created: true });

        await useTaskStore.getState().updateProject(projectId, { title: 'Kitchen' });
        await useTaskStore.getState().updateArea(areaId, { name: 'Yard' });
        const projectReplay = await replayAfterRestart((restarted) => restarted.submitQuickCapturePickerQuery(project));
        expect(projectReplay).toEqual({ result: { ok: true, value: { options: { ...options, projectId, areaId: null, destination: { kind: 'project', id: projectId } }, created: false } }, wrote: false });
        const areaReplay = await replayAfterRestart((restarted) => restarted.submitQuickCapturePickerQuery(area));
        expect(areaReplay).toEqual({ result: { ok: true, value: { options: { ...options, areaId, destination: { kind: 'area', id: areaId } }, created: false } }, wrote: false });
        expect(useTaskStore.getState()._allProjects.filter((entry) => entry.title === 'Kitchen remodel')).toEqual([]);
        expect(useTaskStore.getState()._allAreas.filter((entry) => entry.name === 'Garden')).toEqual([]);

        await useTaskStore.getState().deleteArea(areaId);
        const gone = await replayAfterRestart((restarted) => restarted.submitQuickCapturePickerQuery(area));
        expect(gone.result).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        expect(gone.wrote).toBe(false);

        const restored = value(await host.submitQuickCapturePickerQuery({ ...area, query: 'Gone', requestId: generateUUID() }));
        expect(restored.options.areaId).toBe('a-gone');
        expect(useTaskStore.getState()._allAreas.find((entry) => entry.id === 'a-gone')?.deletedAt).toBeUndefined();
    });

    it('refuses a capture or a batch replayed after a restart once its task was edited since, and writes nothing', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const capture = { text: 'Call @phone', options, captureId: generateUUID() };
        expect(value(await host.submitQuickCapture(capture))).toMatchObject({ kind: 'saved', taskId: capture.captureId.toLowerCase() });
        const snapshotFileName = value(await host.createQuickCaptureSnapshot())!.fileName;
        const lines = { text: 'Buy eggs\nCall plumber', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName };
        expect(value(await host.submitQuickCaptureLines(lines))).toMatchObject({ kind: 'saved' });

        expect(await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture)))
            .toMatchObject({ result: { ok: true, value: { kind: 'saved', taskId: capture.captureId.toLowerCase() } }, wrote: false });
        await useTaskStore.getState().updateTask(capture.captureId.toLowerCase(), { title: 'Call Bob' });
        await useTaskStore.getState().updateTask(lines.captureIds[1].toLowerCase(), { title: 'Call the plumber' });
        const single = await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture));
        const batch = await replayAfterRestart((restarted) => restarted.submitQuickCaptureLines(lines));
        for (const { result, wrote } of [single, batch]) {
            expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            expect(wrote).toBe(false);
        }
        expect([capture.captureId, lines.captureIds[1]].map((id) => useTaskStore.getState()._tasksById.get(id.toLowerCase())?.title))
            .toEqual(['Call Bob', 'Call the plumber']);
    });


    const failTaskWrites = async (name: 'addTask' | 'addTasks', write: () => Promise<unknown>) => {
        const real = useTaskStore.getState()[name];
        useTaskStore.setState({ [name]: async () => ({ success: false, error: 'Task store refused' }) });
        try {
            expect(await write()).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
        } finally {
            useTaskStore.setState({ [name]: real });
        }
    };
    const madeProjects = () => useTaskStore.getState()._allProjects
        .filter((project) => !fixture.projects.some((seeded) => seeded.id === project.id))
        .map((project) => [project.id, project.title, Boolean(project.deletedAt)]);
    const renameProject = async (title: string, to: string) => {
        const project = useTaskStore.getState()._allProjects.find((entry) => entry.title === title)!;
        await useTaskStore.getState().updateProject(project.id, { title: to });
    };
    const deleteProject = (title: string) => useTaskStore.getState()
        .deleteProject(useTaskStore.getState()._allProjects.find((entry) => entry.title === title)!.id);

    it('gives a capture\'s new project an id from the capture ID: a replay after its task failed uses it, renamed since, and never makes another', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const capture = { text: 'Plan beds +Garden plan', options, captureId: generateUUID() };
        const taskId = capture.captureId.toLowerCase();
        const projectId = requestRowId(capture.captureId, 'project:garden plan');
        await failTaskWrites('addTask', () => host.submitQuickCapture(capture));
        await renameProject('Garden plan', 'Beds');

        const replay = await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture));
        expect(replay.result).toMatchObject({ ok: true, value: { kind: 'saved', taskId, projectId } });
        expect(madeProjects()).toEqual([[projectId, 'Beds', false]]);
        expect(useTaskStore.getState()._tasksById.get(taskId)).toMatchObject({ title: 'Plan beds', projectId });

        expect(await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture)))
            .toMatchObject({ result: { ok: true, value: { kind: 'saved', taskId, projectId } }, wrote: false });


        const other = { text: 'Sort boxes +Attic', options, captureId: generateUUID() };
        const atticId = requestRowId(other.captureId, 'project:attic');
        await failTaskWrites('addTask', () => host.submitQuickCapture(other));
        await deleteProject('Attic');
        const gone = await replayAfterRestart((restarted) => restarted.submitQuickCapture(other));
        expect(gone).toMatchObject({ result: { ok: false, error: { code: 'STALE_REVISION' } }, wrote: false });
        expect(madeProjects()).toEqual([[projectId, 'Beds', false], [atticId, 'Attic', true]]);
        expect(useTaskStore.getState()._tasksById.has(other.captureId.toLowerCase())).toBe(false);
    });

    it('gives a batch\'s new projects ids from its first capture ID and their names: a replay after its task write failed uses them, renamed since', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const snapshotFileName = value(await host.createQuickCaptureSnapshot())!.fileName;
        const lines = { text: 'Plan beds +Garden plan\nFile receipts +Taxes\nWater +Garden plan', options, captureIds: [generateUUID(), generateUUID(), generateUUID()], snapshotFileName };
        const gardenId = requestRowId(lines.captureIds[0], 'project:garden plan');
        const taxesId = requestRowId(lines.captureIds[0], 'project:taxes');
        await failTaskWrites('addTasks', () => host.submitQuickCaptureLines(lines));
        await renameProject('Garden plan', 'Beds');
        await renameProject('Taxes', 'Paperwork');


        const replay = await replayAfterRestart(async (restarted) => restarted.submitQuickCaptureLines({
            ...lines, snapshotFileName: value(await restarted.createQuickCaptureSnapshot())!.fileName,
        }));
        expect(replay.result).toEqual({ ok: true, value: { kind: 'saved', taskIds: lines.captureIds.map((id) => id.toLowerCase()) } });
        expect(madeProjects()).toEqual([[gardenId, 'Beds', false], [taxesId, 'Paperwork', false]]);
        expect(lines.captureIds.map((id) => useTaskStore.getState()._tasksById.get(id.toLowerCase())?.projectId)).toEqual([gardenId, taxesId, gardenId]);


        const other = { ...lines, text: 'Sort boxes +Attic\nSweep', captureIds: [generateUUID(), generateUUID()], snapshotFileName: value(await host.createQuickCaptureSnapshot())!.fileName };
        const atticId = requestRowId(other.captureIds[0], 'project:attic');
        await failTaskWrites('addTasks', () => host.submitQuickCaptureLines(other));
        await deleteProject('Attic');
        const gone = await replayAfterRestart(async (restarted) => restarted.submitQuickCaptureLines({
            ...other, snapshotFileName: value(await restarted.createQuickCaptureSnapshot())!.fileName,
        }));
        expect(gone).toMatchObject({ result: { ok: false, error: { code: 'STALE_REVISION' } }, wrote: false });
        expect(madeProjects()).toEqual([[gardenId, 'Beds', false], [taxesId, 'Paperwork', false], [atticId, 'Attic', true]]);
    });

    it('a replay takes the capture\'s own project, renamed since, over a project given its old name since', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const capture = { text: 'Plan beds +Garden plan', options, captureId: generateUUID() };
        const taskId = capture.captureId.toLowerCase();
        const projectId = requestRowId(capture.captureId, 'project:garden plan');
        await failTaskWrites('addTask', () => host.submitQuickCapture(capture));
        await renameProject('Garden plan', 'Beds');
        const newer = (await useTaskStore.getState().addProject('Garden plan', '#94a3b8'))!;
        const replay = await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture));
        expect(replay.result).toMatchObject({ ok: true, value: { kind: 'saved', taskId, projectId } });
        expect(useTaskStore.getState()._tasksById.get(taskId)?.projectId).toBe(projectId);
        expect(madeProjects()).toEqual([[projectId, 'Beds', false], [newer.id, 'Garden plan', false]]);

        expect(await replayAfterRestart((restarted) => restarted.submitQuickCapture(capture)))
            .toMatchObject({ result: { ok: true, value: { kind: 'saved', taskId, projectId } }, wrote: false });
    });

    it('a batch replay takes its own projects, renamed since, over projects given their old names since', async () => {
        const { host } = await openHost('base');
        const options = value(host.openQuickCapture()).options;
        const snapshotFileName = value(await host.createQuickCaptureSnapshot())!.fileName;
        const lines = { text: 'Plan beds +Garden plan\nFile receipts +Taxes', options, captureIds: [generateUUID(), generateUUID()], snapshotFileName };
        const gardenId = requestRowId(lines.captureIds[0], 'project:garden plan');
        await failTaskWrites('addTasks', () => host.submitQuickCaptureLines(lines));
        await renameProject('Garden plan', 'Beds');
        const newer = (await useTaskStore.getState().addProject('Garden plan', '#94a3b8'))!;
        const replay = await replayAfterRestart(async (restarted) => restarted.submitQuickCaptureLines({
            ...lines, snapshotFileName: value(await restarted.createQuickCaptureSnapshot())!.fileName,
        }));
        expect(replay.result).toMatchObject({ ok: true, value: { kind: 'saved' } });
        expect(useTaskStore.getState()._tasksById.get(lines.captureIds[0].toLowerCase())?.projectId).toBe(gardenId);
        expect(useTaskStore.getState()._allProjects.filter((project) => project.id === newer.id || project.id === gardenId).map((project) => project.title))
            .toEqual(['Beds', 'Garden plan']);
    });

    it('windows a long picker list and counts every match', async () => {
        const many = {
            ...fixture,
            projects: [
                ...fixture.projects,
                ...Array.from({ length: 105 }, (_, index) => ({ ...fixture.projects[0], id: `p-extra-${index}`, title: `Extra ${index}`, order: 10 + index })),
            ],
        };
        const { host } = await openHost('base', undefined, many);
        const options = value(host.openQuickCapture()).options;
        const view = value(host.getQuickCaptureView({ text: '', options, picker: { kind: 'project' } }));
        expect(view.picker?.kind === 'project' && [view.picker.items.length, view.picker.total]).toEqual([100, 108]);
    });
});
