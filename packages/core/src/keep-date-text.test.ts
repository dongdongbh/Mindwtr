import { afterEach, describe, expect, it } from 'vitest';
import { buildCaptureTaskProps } from './capture';
import { keepQuickAddDateText, parseQuickAdd, type QuickAddResult } from './quick-add';
import { buildQuickAddPreviewEntries } from './quick-add-preview';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import { openScreenHost, requestId, value } from './screen-parity.replay';

const NOW = new Date('2026-12-27T10:00:00');
const t = (key: string) => (key === 'quickAdd.keepDateText' ? 'Keep “{text}” as text' : key);
const parse = (text: string, options = {}) => parseQuickAdd(text, [], NOW, [], options);
const due = (parsed: QuickAddResult, options = {}) => buildQuickAddPreviewEntries(parsed, { t, ...options }).find((entry) => entry.kind === 'due');
const saved = (parsed: QuickAddResult, rawInput: string) => {
    const plan = buildCaptureTaskProps({ parsed, rawInput, projects: [] });
    if (!plan.ok) throw new Error(plan.reason);
    return plan;
};

describe('keep a detected date as text (#1727)', () => {
    it('offers to keep only the words of a date that Mindwtr detected by itself', () => {
        const parsed = parse('Call Sam on Friday');
        expect(due(parsed)?.keepAsText).toEqual({ text: parsed.detectedDate!.matchedText, label: `Keep “${parsed.detectedDate!.matchedText}” as text` });
        expect(due(parse('Call Sam /due:friday'))).toBeDefined();
        expect(due(parse('Call Sam /due:friday'))).not.toHaveProperty('keepAsText');
        expect(due(parsed, { overrides: { dueDate: '2027-01-05' } })).not.toHaveProperty('keepAsText');
    });

    it('does not offer it while several lines are typed', () => {
        const text = 'Buy milk\nCall Sam on Friday';
        expect(due(parse(text), { rawInput: text })).toBeDefined();
        expect(due(parse(text), { rawInput: text })).not.toHaveProperty('keepAsText');
    });

    for (const quickAddAutoClean of [true, false]) {
        it(`keeps the words in the title without a due date, with title cleaning ${quickAddAutoClean ? 'on' : 'off'}`, () => {
            const text = 'Call Sam #phone on Friday';
            const parsed = parse(text, { preserveText: !quickAddAutoClean });
            expect(saved(parsed, text)).toMatchObject({ title: quickAddAutoClean ? 'Call Sam' : 'Call Sam on Friday', props: { dueDate: expect.any(String) } });
            const kept = keepQuickAddDateText(parsed, parsed.detectedDate!.matchedText);
            const plan = saved(kept, text);
            expect(plan.title).toBe('Call Sam on Friday');
            expect(plan.props).not.toHaveProperty('dueDate');
            expect(plan.props.tags).toEqual(['#phone']);
            expect(due(kept)).toBeUndefined();
        });
    }

    it('detects again when the words change', () => {
        const kept = parse('Call Sam on Friday').detectedDate!.matchedText;
        const changed = parse('Call Sam on Monday');
        expect(keepQuickAddDateText(changed, kept)).toBe(changed);
    });
});

describe('keep a detected date as text in the native capture (#1727)', () => {
    afterEach(async () => { await flushPendingSave(); resetForTests(); });
    const open = () => openScreenHost({ data: {}, record: {}, log: [] });
    const words = 'Call Sam on Friday';
    const taskOf = (id: string) => useTaskStore.getState()._tasksById.get(id.toLowerCase())!;

    it('the capture popup keeps the words, and forgets the choice when they change', async () => {
        const host = await open();
        const options = value(host.openQuickCapture()).options;
        const first = value(host.getQuickCaptureView({ text: words, options }));
        const keep = first.preview.find((entry) => entry.kind === 'due')!.keepAsText!;
        const kept = value(host.editQuickCapture({ text: words, options: first.options, edit: { type: 'keepDateText', value: keep.text } })).view;
        expect(kept.options.keptDateText).toBe(keep.text);
        expect(kept.preview.some((entry) => entry.kind === 'due')).toBe(false);

        const prepared = value(host.prepareQuickCapture({ text: words, options: kept.options, captureId: requestId() }));
        expect(prepared).toMatchObject({ kind: 'prepared', prepared: { task: { title: words }, request: { options: { keptDateText: keep.text } } } });
        expect(prepared.kind === 'prepared' && prepared.prepared.task.dueDate).toBeUndefined();

        const captureId = requestId();
        value(await host.submitQuickCapture({ text: words, options: kept.options, captureId }));
        expect(taskOf(captureId)).toMatchObject({ title: words });
        expect(taskOf(captureId).dueDate).toBeUndefined();

        for (const text of ['Call Sam on Monday', 'Call Sam', `Buy milk\n${words}`]) {
            expect(value(host.getQuickCaptureView({ text, options: kept.options })).options).not.toHaveProperty('keptDateText');
        }
    });

    it('several lines ignore a kept date', async () => {
        const host = await open();
        const options = { ...value(host.openQuickCapture()).options, keptDateText: parse(words).detectedDate!.matchedText };
        const captureIds = [requestId(), requestId()].map((id) => id.toLowerCase());
        const text = `Buy milk\n${words}`;
        const prepared = value(host.prepareQuickCaptureLines({ text, options, captureIds }));
        expect(prepared.kind === 'prepared' && prepared.prepared.tasks[1].dueDate).toBeTruthy();
        const snapshotFileName = value(await host.createQuickCaptureSnapshot())!.fileName;
        value(await host.submitQuickCaptureLines({ text, options, captureIds, snapshotFileName }));
        expect(taskOf(captureIds[1]).dueDate).toBeTruthy();
    });

    it('refuses a kept date text that is empty or not text', async () => {
        const host = await open();
        const options = value(host.openQuickCapture()).options;
        for (const keptDateText of ['', 5, 'x'.repeat(501)]) {
            expect(host.getQuickCaptureView({ text: words, options: { ...options, keptDateText } as never }).ok).toBe(false);
            expect(host.editQuickCapture({ text: words, options, edit: { type: 'keepDateText', value: keptDateText } as never }).ok).toBe(false);
        }
    });

    it('the capture screen keeps the words, and forgets the choice when they change', async () => {
        const host = await open();
        const params = { text: words };
        const opened = value(host.openCaptureModal({ params }));
        const keep = opened.view.preview.find((entry) => entry.kind === 'due')!.keepAsText!;
        const kept = value(host.editCaptureModal({ params, draft: opened.draft, edit: { type: 'keepDateText', value: keep.text } }));
        expect(kept.draft.keptDateText).toBe(keep.text);
        expect(kept.view.preview.some((entry) => entry.kind === 'due')).toBe(false);

        const changed = value(host.editCaptureModal({ params, draft: kept.draft, edit: { type: 'setText', value: 'Call Sam on Monday' } }));
        expect(changed.draft).not.toHaveProperty('keptDateText');
        expect(changed.view.preview.some((entry) => entry.kind === 'due')).toBe(true);

        const lines = `Buy milk\n${words}`;
        const captureIds = [requestId(), requestId()];
        value(await host.submitCaptureModalLines({ params, draft: { ...kept.draft, text: lines }, captureIds }));
        expect(taskOf(captureIds[1]).dueDate).toBeTruthy();

        const captureId = requestId();
        value(await host.submitCaptureModal({ params, draft: kept.draft, captureId }));
        expect(taskOf(captureId)).toMatchObject({ title: words });
        expect(taskOf(captureId).dueDate).toBeUndefined();
    });
});
