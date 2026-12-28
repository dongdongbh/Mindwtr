import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    createCoreBackend,
    createWriteRecorder,
    frozenObservation,
    loadProcessInboxFixture,
    observeProcessInbox,
    performProcessInboxAction,
    seedProcessInboxStore,
} from './process-inbox-model.replay';
import { loadTranslations } from './i18n/i18n-loader';
import {
    addProcessInboxToken,
    answerProcessInboxStep,
    applyProcessInboxDraftEdit,
    createProcessInboxDraft,
    getProcessInboxNotePreview,
    getProcessInboxProjectChoices,
    getProcessInboxProgress,
    normalizeProcessInboxPickedDate,
    backProcessInboxStep,
    buildProcessInboxStepView,
    buildProcessInboxDecisionRequest,
    buildProcessInboxScheduleUpdates,
    prepareProcessInboxCommit,
    prepareProcessInboxDraftDecision,
    reloadProcessInboxDraft,
    formatProcessInboxScheduleValue,
    getProcessInboxStepPrompt,
    INITIAL_PROCESS_INBOX_ANSWERS,
    isProcessInboxModeStep,
    resolveProcessInboxStep,
    type ProcessInboxAnswers,
} from './process-inbox-model';
import { resolveProcessInboxPlan } from './process-inbox-plan';
import { buildQuickAddParseOptions, parseProcessInboxTitleInput } from './quick-add';
import { resetForTests } from './store';
import { getTaskTokenCatalog } from './task-token-usage';
import type { Project, Area, Task } from './types';

const fixture = loadProcessInboxFixture();


it('retains progress when new work arrives and resets for a fresh session', () => {
    const session = { currentTaskId: 'c', visitedTaskIds: new Set(['a', 'b', 'c']),
        skippedTaskIds: new Set(['a']), currentStep: null, stepHistory: [] };
    const converted = getProcessInboxProgress({ total: 3, processed: 1 }, 3, session);
    expect(converted).toEqual({ total: 5, processed: 2 });
    const grown = getProcessInboxProgress(converted, 5, session);
    expect(grown).toEqual({ total: 7, processed: 2 });
    expect(getProcessInboxProgress(grown, 5, session)).toEqual(grown);


    const removed = getProcessInboxProgress(grown, 3, session);
    expect(removed).toEqual({ total: 7, processed: 4 });
    expect(getProcessInboxProgress(removed, 5, session)).toEqual({ total: 9, processed: 4 });
    expect(getProcessInboxProgress({ total: 0, processed: 0 }, 5,
        { ...session, visitedTaskIds: new Set(['c']), skippedTaskIds: new Set() })).toEqual({ total: 5, processed: 0 });
});

describe('Process Inbox model parity with the mobile modal', () => {
    const originalTz = process.env.TZ;
    let t: (key: string) => string = (key) => key;
    beforeAll(async () => {
        process.env.TZ = fixture.timeZone;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(fixture.now));
        const english = await loadTranslations('en');
        t = (key) => english[key] ?? key;
    });
    afterAll(() => {
        vi.useRealTimers();
        resetForTests();
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });

    it.each(fixture.scenarios.map((scenario) => [scenario.name, scenario] as const))('replays "%s" exactly', async (_name, scenario) => {
        const recorder = createWriteRecorder();
        const toasts: unknown[] = [];
        await seedProcessInboxStore(fixture, scenario, recorder);
        const backend = createCoreBackend({ t, toasts });
        const observed = [observeProcessInbox(backend, recorder, toasts)];
        for (const action of scenario.actions) {
            await performProcessInboxAction(backend, action, t);
            observed.push(observeProcessInbox(backend, recorder, toasts));
        }
        expect(observed).toEqual(fixture.observations[scenario.name].map((observation) => frozenObservation(observation)));
    });


    it('records the next item keeping its dates after Start later, Next, Incubate and Waiting', () => {
        const observations = fixture.observations['the next item keeps its dates after Start later, Next, Incubate and Waiting'];
        const dates = (taskId: string) => {
            const { draft } = observations.find((observation) => observation.taskId === taskId) as { draft: Record<string, { date: string } | null> };
            return [draft.startTime?.date, draft.dueDate?.date, draft.reviewAt?.date];
        };
        expect(dates('dated-1')).toEqual(['2026-10-01', '2026-10-10', '2026-10-03']);
        expect(dates('dated-2')).toEqual(['2026-10-02', '2026-10-11', '2026-10-04']);
        expect(dates('dated-3')).toEqual(['2026-10-06', '2026-10-12', '2026-10-07']);
        expect(dates('dated-4')).toEqual(['2026-10-08', '2026-10-13', '2026-10-09']);
        const startLater = fixture.observations['start later needs a date; date-only and default time'];
        expect((startLater.at(-1)!.writes[0] as unknown[])[2]).toMatchObject({ startTime: '2026-09-25T14:30', dueDate: '2026-09-30' });
    });
});

describe('Process Inbox steps', () => {
    const plan = (inboxProcessing: Record<string, unknown>, hidden?: string[]) => resolveProcessInboxPlan({
        gtd: { inboxProcessing, ...(hidden ? { taskEditor: { hidden: hidden as never } } : {}) },
    });
    const answers = (overrides: Partial<ProcessInboxAnswers>): ProcessInboxAnswers => ({ ...INITIAL_PROCESS_INBOX_ANSWERS, ...overrides });

    it('orders the guided questions by the two-minute settings and the project field', () => {
        const base = plan({});
        const first = plan({ twoMinuteFirst: true });
        const noTwoMinute = plan({ twoMinuteEnabled: false }, ['project']);
        expect(resolveProcessInboxStep(answers({}), 'guided', base)).toBe('actionable');
        expect(resolveProcessInboxStep(answers({ actionability: 'actionable' }), 'guided', base)).toBe('twoMinute');
        expect(resolveProcessInboxStep(answers({}), 'guided', first)).toBe('twoMinute');
        expect(resolveProcessInboxStep(answers({ twoMinute: 'no' }), 'guided', first)).toBe('actionable');
        expect(resolveProcessInboxStep(answers({ actionability: 'actionable' }), 'guided', noTwoMinute)).toBe('execution');
        expect(resolveProcessInboxStep(answers({ actionability: 'actionable', execution: 'defer' }), 'guided', noTwoMinute)).toBe('file');
        expect(resolveProcessInboxStep(answers({ actionability: 'actionable', twoMinute: 'no', execution: 'defer' }), 'guided', base)).toBe('oneAction');
        expect(resolveProcessInboxStep(answers({ actionability: 'actionable', twoMinute: 'no', execution: 'delegate' }), 'quick', base)).toBe('waiting');
        expect(resolveProcessInboxStep(answers({ actionability: 'incubate' }), 'quick', base)).toBe('incubate');
    });

    it('names a mode step exactly when Quick and Guided would show different steps (#1206)', () => {
        const plans = [plan({}), plan({ twoMinuteFirst: true }), plan({ twoMinuteEnabled: false }), plan({}, ['project'])];
        let checked = 0;
        for (const current of plans) {
            for (const actionability of [null, 'actionable', 'later', 'incubate', 'trash', 'someday', 'reference'] as const) {
                for (const twoMinute of [null, 'yes', 'no'] as const) {
                    for (const execution of [null, 'defer', 'delegate'] as const) {
                        for (const oneActionAnswered of [false, true]) {
                            const given = answers({ actionability, twoMinute, execution, oneActionAnswered });
                            const quick = resolveProcessInboxStep(given, 'quick', current);
                            const guided = resolveProcessInboxStep(given, 'guided', current);
                            expect(isProcessInboxModeStep(quick)).toBe(quick !== guided);
                            expect(isProcessInboxModeStep(guided)).toBe(quick !== guided);
                            checked += 1;
                        }
                    }
                }
            }
        }
        expect(checked).toBe(4 * 7 * 3 * 3 * 2);
    });

    it('offers the Quick/Guided switch only on the steps it changes (#1206)', () => {
        const task = { id: 'inbox', title: 'Inbox', status: 'inbox' } as Task;
        const view = (mode: 'quick' | 'guided', given: Partial<ProcessInboxAnswers>) => buildProcessInboxStepView({
            task, draft: createProcessInboxDraft(task), answers: answers(given), mode,
            plan: resolveProcessInboxPlan({ gtd: { taskEditor: { hidden: [] } } } as never),
            settings: undefined, tasks: [task], projects: [], areas: [], people: [], similarityIndex: null,
            t: (key) => key, formatDate: () => '', language: 'en', now: new Date(2026, 8, 23),
        });
        expect(view('quick', {})).toMatchObject({ step: 'decisions', modeToggleLabel: 'Guided' });
        expect(view('guided', { actionability: 'actionable' })).toMatchObject({ step: 'twoMinute', modeToggleLabel: 'Quick' });
        expect(view('quick', { actionability: 'someday' })).toMatchObject({ step: 'someday', modeToggleLabel: null });
        expect(view('guided', { actionability: 'later' })).toMatchObject({ step: 'later', modeToggleLabel: null });
        expect(view('quick', { actionability: 'actionable', twoMinute: 'no', execution: 'delegate' })).toMatchObject({ step: 'waiting', modeToggleLabel: null });
        expect(view('guided', { actionability: 'actionable', twoMinute: 'no', execution: 'defer' })).toMatchObject({ step: 'oneAction', modeToggleLabel: null });
        expect(view('quick', { actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true })).toMatchObject({ step: 'file', modeToggleLabel: null });
    });

    it('keeps typed text as it is until it is added', () => {
        const draft = createProcessInboxDraft({ id: 'inbox', title: 'Inbox', status: 'inbox' } as Task);
        for (const field of ['title', 'description', 'delegateWho', 'assignedTo', 'nextAction', 'projectSearch', 'tokenInput'] as const) {
            for (const value of ['home ', 'home,work', ' ']) {
                expect(applyProcessInboxDraftEdit(draft, { type: 'set', field, value }, plan({}))[field]).toBe(value);
            }
        }
    });

    it('offers More only when it has something to show', () => {
        const task = { id: 'inbox', title: 'Inbox', status: 'inbox' } as Task;
        const more = (execution: 'defer' | 'delegate', hidden: string[], inboxProcessing: Record<string, unknown> = {}, showAdvancedOptions = false) => buildProcessInboxStepView({
            task, draft: { ...createProcessInboxDraft(task), showAdvancedOptions }, mode: 'quick',
            answers: answers({ actionability: 'actionable', twoMinute: 'no', execution, oneActionAnswered: true }),
            plan: resolveProcessInboxPlan({ gtd: { inboxProcessing, taskEditor: { hidden } } } as never),
            settings: undefined, tasks: [task], projects: [], areas: [], people: [], similarityIndex: null,
            t: (key) => key, formatDate: () => '', language: 'en', now: new Date(2026, 8, 23),
        }).moreOptions;
        const organization = ['priority', 'energyLevel', 'assignedTo', 'timeEstimate'];
        const dates = ['startTime', 'dueDate', 'reviewAt'];
        const scheduling = { scheduleEnabled: true };
        for (const open of [false, true]) {
            expect(more('delegate', organization, {}, open)).toBeNull();
            expect(more('delegate', [...organization, ...dates], scheduling, open)).toBeNull();
            expect(more('defer', [...organization, 'tags'], {}, open)).toBeNull();
            expect(more('delegate', organization, scheduling, open)).toMatchObject({ open });
            expect(more('delegate', ['priority', 'assignedTo', 'timeEstimate'], {}, open)).toMatchObject({ open });
            expect(more('defer', organization, {}, open)).toMatchObject({ open });
        }
    });

    it('opens the file step for quick "I\'ll do it" instead of filing to Next at once (#1445)', () => {
        const base = plan({});
        const task = { id: 't1', title: 'Call bank', status: 'inbox', createdAt: '', updatedAt: '' } as Task;
        const outcome = answerProcessInboxStep({ choice: 'next', answers: INITIAL_PROCESS_INBOX_ANSWERS,
            draft: createProcessInboxDraft(task), mode: 'quick', plan: base, task,
            parseTitle: (title) => ({ title }) as never });
        expect(outcome.type).toBe('flow');
        if (outcome.type !== 'flow') return;
        expect(resolveProcessInboxStep(outcome.answers, 'quick', base)).toBe('file');
    });

    it('opens the project setup for quick Project without asking "More than one step?" (#1445)', () => {
        const base = plan({});
        const task = { id: 't1', title: 'Plan trip', status: 'inbox', createdAt: '', updatedAt: '' } as Task;
        const draft = createProcessInboxDraft(task);
        const outcome = answerProcessInboxStep({ choice: 'project', answers: INITIAL_PROCESS_INBOX_ANSWERS,
            draft, mode: 'quick', plan: base, task, parseTitle: (title) => ({ title }) as never });
        expect(outcome.type).toBe('flow');
        if (outcome.type !== 'flow') return;
        expect(resolveProcessInboxStep(outcome.answers, 'quick', base)).toBe('file');
        expect(outcome.draft).toMatchObject({ convertToProject: true, nextAction: 'Plan trip', projectId: null });

        const back = answerProcessInboxStep({ choice: 'back', answers: outcome.answers,
            draft: { ...outcome.draft, title: 'Visit Paris', nextAction: 'Book flights' }, mode: 'quick', plan: base, task, parseTitle: (title) => ({ title }) as never });
        expect(back).toMatchObject({ type: 'flow', answers: INITIAL_PROCESS_INBOX_ANSWERS, draft: { title: 'Plan trip', convertToProject: false, nextAction: '' } });
    });

    it('takes the saved task again after the full editor, keeping the step\'s own drafts, as RN\'s reloadEditedTask (#1445)', () => {
        const task = { id: 't1', title: 'Call bank', status: 'inbox', createdAt: '', updatedAt: '' } as Task;
        const typed = { ...createProcessInboxDraft(task), title: 'typed', delegateWho: 'Sam', followUp: { date: '2026-10-30', dateOnly: true },
            convertToProject: true, nextAction: 'First step', extraActions: ['Second step'] };
        const saved = { ...task, title: 'Call the bank', contexts: ['@phone'], updatedAt: '2026-10-26T10:00:00.000Z' } as Task;
        const reloaded = reloadProcessInboxDraft(typed, saved, null);
        expect(reloaded).toMatchObject({ title: 'Call the bank', contexts: ['@phone'], delegateWho: 'Sam', followUp: { date: '2026-10-30', dateOnly: true },
            convertToProject: true, nextAction: 'First step', extraActions: ['Second step'] });
    });

    it('starts a capture with no project or area in the default area (#1445)', () => {
        const task = { id: 't1', title: 'Call bank', status: 'inbox', createdAt: '', updatedAt: '' } as Task;
        expect(createProcessInboxDraft(task, 'a-work').areaId).toBe('a-work');
        expect(createProcessInboxDraft({ ...task, areaId: 'a-home' }, 'a-work').areaId).toBe('a-home');
        expect(createProcessInboxDraft({ ...task, projectId: 'p1' }, 'a-work').areaId).toBeNull();
    });

    it('steps back one question and drops a project split from the file step', () => {
        const base = plan({});
        const file = answers({ actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true });
        expect(backProcessInboxStep(file, 'guided', base)).toEqual({ answers: { ...file, oneActionAnswered: false }, cancelProjectConversion: true });

        expect(backProcessInboxStep(file, 'quick', base)).toEqual({ answers: INITIAL_PROCESS_INBOX_ANSWERS, cancelProjectConversion: true });
    });

    it('keeps only the calendar day of a picked date, then adds the default time unless date-only', () => {
        expect(formatProcessInboxScheduleValue('2026-10-05', false, '09:00')).toBe('2026-10-05T09:00');
        expect(formatProcessInboxScheduleValue(new Date(2026, 9, 5, 15, 45), true, '09:00')).toBe('2026-10-05');
        expect(formatProcessInboxScheduleValue('2026-10-05', false, '')).toBe('2026-10-05');
    });

    it('keeps an untouched stored start clock when filing to Next or Start later', () => {
        const task = { id: 'inbox', status: 'inbox', startTime: '2026-10-05T15:45' } as Task;
        const dates = { startTime: { value: '2026-10-05', dateOnly: false }, dueDate: { value: null, dateOnly: false }, reviewAt: { value: null, dateOnly: false } };
        expect(buildProcessInboxScheduleUpdates(plan({ scheduleEnabled: true }), dates, '09:00', task, new Set()).startTime).toBe(task.startTime);
        const later = buildProcessInboxDecisionRequest('later', { task, defaultScheduleTime: '09:00', somedaySectionId: undefined,
            startDate: dates.startTime, reviewDate: dates.reviewAt, followUpDate: dates.reviewAt, delegateWho: '', assignedTo: '', projectId: null,
        });
        expect(later.ok && later.options.fields?.startTime).toBe(task.startTime);
        expect(buildProcessInboxScheduleUpdates(plan({ scheduleEnabled: true }),
            { ...dates, startTime: { value: '2026-10-06', dateOnly: false } }, '', task, new Set(['startTime'])).startTime).toBe('2026-10-06T15:45');
        expect(buildProcessInboxScheduleUpdates(plan({ scheduleEnabled: true }),
            { ...dates, startTime: { value: '2026-10-06', dateOnly: true } }, '09:00', task, new Set(['startTime'])).startTime).toBe('2026-10-06');
    });

    it('uses the default clock after an explicit default-time tap', () => {
        const task = { id: 'inbox', status: 'inbox', startTime: '2026-10-05T15:45' } as Task;
        const dates = { startTime: { value: '2026-10-05', dateOnly: false, useDefaultTime: true },
            dueDate: { value: null, dateOnly: false }, reviewAt: { value: null, dateOnly: false } };
        expect(buildProcessInboxScheduleUpdates(plan({ scheduleEnabled: true }), dates, '09:00', task,
            new Set(['startTime'])).startTime).toBe('2026-10-05T09:00');
        const later = buildProcessInboxDecisionRequest('later', { task, defaultScheduleTime: '09:00', somedaySectionId: undefined,
            startDate: dates.startTime, reviewDate: dates.reviewAt, followUpDate: dates.reviewAt,
            delegateWho: '', assignedTo: '', projectId: null });
        expect(later.ok && later.options.fields?.startTime).toBe('2026-10-05T09:00');
    });

    it('prepares a Skip from the edited draft without replacing untouched timed dates', () => {
        const task = { id: 'inbox', title: 'Original', description: 'Old note', status: 'inbox',
            startTime: '2026-10-05T15:45', dueDate: '2026-10-07T11:30', reviewAt: '2026-10-08T08:15' } as Task;
        const draft = { ...createProcessInboxDraft(task), title: 'Edited title', description: 'Edited note' };
        const parseTitle = vi.fn((title: string) => ({ title, props: {} }));
        const prepared = prepareProcessInboxDraftDecision({ task, draft, plan: plan({ scheduleEnabled: true }),
            settings: { gtd: { defaultScheduleTime: '09:00' } } as never, parseTitle }, { type: 'skip' });
        expect(parseTitle).toHaveBeenCalledExactlyOnceWith('Edited title');
        expect(prepared).toMatchObject({ ok: true, event: { type: 'skip', fields: {
            startTime: task.startTime, dueDate: task.dueDate, reviewAt: task.reviewAt,
        } }, taskUpdates: { title: 'Edited title', description: 'Edited note' } });
    });

    it('keeps an explicit date-only picker over a parsed date token while merging title tokens', () => {
        const task = { id: 'inbox', title: 'Original', status: 'inbox', dueDate: '2026-10-07T11:30' } as Task;
        const draft = { ...createProcessInboxDraft(task), title: 'Renew /due:2026-11-01 @phone',
            contexts: ['@desk'], dueDate: { date: '2026-11-02', dateOnly: true },
            dirtyScheduleFields: ['dueDate' as const] };
        const prepared = prepareProcessInboxDraftDecision({ task, draft, plan: plan({ scheduleEnabled: true }),
            settings: { gtd: { defaultScheduleTime: '09:00' } } as never,
            parseTitle: () => ({ title: 'Renew', props: { dueDate: '2026-11-01', contexts: ['@phone'] } }),
        }, { type: 'next' });
        expect(prepared).toMatchObject({ ok: true, event: { type: 'next', fields: {
            contexts: ['@desk', '@phone'], dueDate: '2026-11-02',
        } }, taskUpdates: { title: 'Renew' } });
    });

    it('returns the existing invalid-date notice data before any decision action', () => {
        const task = { id: 'inbox', title: 'Original', status: 'inbox' } as Task;
        const draft = { ...createProcessInboxDraft(task), title: 'Renew /due:impossible' };
        const prepared = prepareProcessInboxDraftDecision({ task, draft, plan: plan({}), settings: undefined,
            parseTitle: () => ({ title: 'Renew', props: {}, invalidDateCommands: ['/due:impossible'] }),
        }, { type: 'next' });
        expect(prepared).toEqual({ ok: false, reason: 'invalid-date-command', invalidDateCommands: ['/due:impossible'] });
        expect(prepared).not.toHaveProperty('event');
        expect(prepared).not.toHaveProperty('taskUpdates');
    });

    it('asks the incubate question with its own translation key', () => {
        const strings = { 'inbox.deferWhen': 'When should it start?', 'process.incubateWhen': 'When should it come back?' };
        expect(getProcessInboxStepPrompt('incubate', plan({}), (key) => strings[key as keyof typeof strings] ?? key).question).toBe('When should it come back?');
    });

    it('localizes the time-estimate chips through the step translator', () => {
        const task = { id: 'inbox', title: 'Inbox', status: 'inbox', timeEstimate: '5min' } as Task;
        const view = buildProcessInboxStepView({ task, draft: createProcessInboxDraft(task),
            answers: { ...INITIAL_PROCESS_INBOX_ANSWERS, actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true },
            mode: 'quick', plan: resolveProcessInboxPlan({ features: { timeEstimates: true }, gtd: { taskEditor: { hidden: [] } } } as never),
            settings: undefined, tasks: [task], projects: [], areas: [], people: [], similarityIndex: null,
            t: (key) => ({ 'units.minutesShort': '{{minutes}} min.', 'units.hoursShort': '{{hours}} h' }[key] ?? key),
            formatDate: () => '', language: 'en', now: new Date(2026, 8, 23),
        });
        expect(view.moreOptions.organization?.timeEstimates.map(({ label }) => label)).toContain('5 min.');
    });

    it('with project groups on, lists active projects in the Projects view order and marks where Someday / Waiting starts (78dafc4a2, ebdfa59ed, #1467)', () => {
        const task = { id: 'inbox', title: 'Inbox', status: 'inbox' } as Task;
        const project = (id: string, order: number, areaId: string | undefined, status: 'active' | 'someday' | 'waiting' = 'active') =>
            ({ id, title: id, order, areaId, status, color: '#123456', tagIds: [], createdAt: '', updatedAt: '' }) as never;
        const build = (groupDeferredProjects: boolean) => buildProcessInboxStepView({ task, draft: createProcessInboxDraft(task),
            answers: { ...INITIAL_PROCESS_INBOX_ANSWERS, actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true },
            mode: 'quick', plan: resolveProcessInboxPlan({ gtd: { taskEditor: { hidden: [] } } } as never),
            settings: undefined, tasks: [task],
            projects: [project('p-z', 9, 'a-work'), project('p-later', 0, 'a-home', 'someday'), project('p-a', 1, 'a-work'), project('p-b', 0, 'a-home'),
                project('p-wait', 1, undefined, 'waiting'), project('p-free', 0, undefined)],
            areas: [{ id: 'a-work', name: 'Work', order: 1 }, { id: 'a-home', name: 'Home', order: 0 }] as never, people: [], similarityIndex: null,
            t: (key) => key, formatDate: () => '', language: 'en', now: new Date(2026, 8, 23), groupDeferredProjects,
        }).project!;
        const ids = (projects: Array<{ edit: unknown }>) => projects.map((option) => (option.edit as { value: string | null }).value);
        const grouped = build(true);
        expect(ids(grouped.projects)).toEqual([null, 'p-b', 'p-a', 'p-z', 'p-free', 'p-later', 'p-wait']);
        expect(grouped.deferredFrom).toEqual({ index: 5, label: 'Someday / Waiting' });
        const plain = build(false);
        expect(plain).not.toHaveProperty('deferredFrom');
        expect(ids(plain.projects)).toEqual([null, 'p-z', 'p-later', 'p-a', 'p-b', 'p-wait', 'p-free']);
    });

    it('offers contexts before the project on Start later, as React Native does (#1445)', () => {
        const task = { id: 'inbox', title: 'Inbox', status: 'inbox' } as Task;
        const view = buildProcessInboxStepView({ task, draft: createProcessInboxDraft(task),
            answers: { ...INITIAL_PROCESS_INBOX_ANSWERS, actionability: 'later' },
            mode: 'guided', plan: resolveProcessInboxPlan({ gtd: { inboxProcessing: { projectFirst: true }, taskEditor: { hidden: [] } } } as never),
            settings: undefined, tasks: [task], projects: [], areas: [], people: [], similarityIndex: null,
            t: (key) => key, formatDate: () => '', language: 'en', now: new Date(2026, 8, 23),
        });
        expect(view.step).toBe('later');
        expect(view.contexts).not.toBeNull();
        expect(view.projectFirst).toBe(false);
    });

    it('clears an overdue review date when filing to Someday, but keeps a future date', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 8, 23, 10));
        try {
            const request = (reviewAt: string) => buildProcessInboxDecisionRequest('someday', {
                task: { id: 'inbox', status: 'inbox', reviewAt } as Task, defaultScheduleTime: '', somedaySectionId: undefined,
                startDate: { value: null, dateOnly: false }, reviewDate: { value: reviewAt, dateOnly: true },
                followUpDate: { value: null, dateOnly: false }, delegateWho: '', assignedTo: '', projectId: null,
            });
            const past = request('2026-09-22');
            const today = request('2026-09-23');
            const future = request('2026-09-25');
            expect(past.ok && past.options.clearStaleReviewAt).toBe(true);
            expect(today.ok && today.options.clearStaleReviewAt).toBe(true);
            expect(future.ok && future.options.clearStaleReviewAt).toBe(false);
        } finally { vi.useRealTimers(); }
    });

    it.each([
        ['title token', '2026-10-20', undefined, new Set<'startTime' | 'dueDate' | 'reviewAt'>()],
        ['review picker', undefined, '2026-10-20', new Set<'startTime' | 'dueDate' | 'reviewAt'>(['reviewAt'])],
        ['untouched stale date', undefined, undefined, new Set<'startTime' | 'dueDate' | 'reviewAt'>()],
    ] as const)('keeps a new %s when refiling a stale Someday item', (_case, titleDate, pickerDate, dirty) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 8, 23, 10));
        try {
            const task = { id: 'inbox', title: 'Learn piano', status: 'inbox', reviewAt: '2026-09-20' } as Task;
            const request = buildProcessInboxDecisionRequest('someday', {
                task, defaultScheduleTime: '', somedaySectionId: undefined,
                startDate: { value: null, dateOnly: false }, reviewDate: { value: pickerDate ?? task.reviewAt, dateOnly: true },
                followUpDate: { value: null, dateOnly: false }, delegateWho: '', assignedTo: '', projectId: null,
            });
            if (!request.ok) throw new Error('Expected Someday request');
            const prepared = prepareProcessInboxCommit({ task, plan: plan({ scheduleEnabled: true }),
                decision: request.decision, title: titleDate ? `Learn piano /review:${titleDate}` : 'Learn piano',
                description: '', parseTitle: (title) => ({ title: 'Learn piano', props: titleDate && title.includes('/review:') ? { reviewAt: titleDate } : {} }),
                selection: { projectId: null, areaId: null, contexts: [], tags: [], priority: undefined,
                    energyLevel: undefined, assignedTo: '', timeEstimate: undefined },
                scheduleUpdates: pickerDate ? { reviewAt: pickerDate } : { reviewAt: task.reviewAt },
                dirtyScheduleFields: dirty, options: request.options,
            });
            expect(prepared.ok && prepared.event.type === 'someday' && prepared.event.fields?.reviewAt)
                .toBe(titleDate ?? pickerDate);
            if (!titleDate && !pickerDate) {
                expect(prepared.ok && prepared.event.type === 'someday'
                    && Object.hasOwn(prepared.event.fields ?? {}, 'reviewAt')).toBe(true);
            }
        } finally { vi.useRealTimers(); }
    });

    it.each([['a new date', '2026-10-05'], ['a cleared date', null]])('keeps the review date of the item when %s was picked for another choice', (_name, value) => {
        const task = { id: 'inbox', title: 'Learn piano', status: 'inbox', reviewAt: '2026-09-20' } as Task;
        const hidden = plan({ scheduleEnabled: false });
        const dirtyScheduleFields = new Set(['reviewAt' as const]);
        const none = { value: null, dateOnly: false };
        const prepared = prepareProcessInboxCommit({ task, plan: hidden, decision: { type: 'skip' }, title: 'Learn the piano', description: '',
            parseTitle: (title) => ({ title, props: {} }),
            selection: { projectId: null, areaId: null, contexts: [], tags: [], priority: undefined,
                energyLevel: undefined, assignedTo: '', timeEstimate: undefined },
            scheduleUpdates: buildProcessInboxScheduleUpdates(hidden, { startTime: none, dueDate: none,
                reviewAt: { value, dateOnly: false } }, '', task, dirtyScheduleFields),
            dirtyScheduleFields });
        if (!prepared.ok || prepared.event.type !== 'skip') throw new Error('Expected a Skip');
        expect(Object.hasOwn(prepared.event.fields ?? {}, 'reviewAt')).toBe(false);
    });

    it('files an unprefixed token by the section that asked for it', () => {
        const visible = { contexts: true, tags: true };
        expect(addProcessInboxToken({ tokenInput: ' focus ', kind: 'tag', visible, contexts: [], tags: [] })).toEqual({ contexts: [], tags: ['#focus'] });
        expect(addProcessInboxToken({ tokenInput: 'desk', visible, contexts: ['@desk'], tags: [] })).toEqual({ contexts: ['@desk'], tags: [] });
        expect(addProcessInboxToken({ tokenInput: '   ', visible, contexts: [], tags: [] })).toBeNull();
    });
});


describe('captured RN note and date controls', () => {
    const captured = JSON.parse(readFileSync(new URL('./process-inbox-model-controls.fixtures.json', import.meta.url), 'utf8')) as {
        notes: Array<{ description: string; preview: string }>;
        dates: Array<{ timeZone: string; day: string; input: string; picked: string }>;
    };

    it('preserves preview bytes, including whitespace and the UTF-16 truncation boundary', () => {
        for (const { description, preview } of captured.notes) {
            expect(getProcessInboxNotePreview(description)).toBe(preview);
        }
    });

    it('normalizes picked dates exactly like RN and resets the draft date-only mode for every date field', () => {
        const oldTz = process.env.TZ;
        const plan = resolveProcessInboxPlan({});
        const draft = createProcessInboxDraft(fixture.tasks[0]);
        try {
            for (const { timeZone, day, input, picked } of captured.dates) {
                process.env.TZ = timeZone;
                const original = new Date(input);
                expect(normalizeProcessInboxPickedDate(original).toISOString()).toBe(picked);
                expect(original.toISOString()).toBe(input);
                for (const field of ['startTime', 'dueDate', 'reviewAt', 'followUp'] as const) {
                    const next = applyProcessInboxDraftEdit({ ...draft, [field]: { date: '2026-01-01', dateOnly: true } }, {
                        type: 'setPickedDate', field, day,
                    }, plan);
                    expect(next[field]).toEqual({ date: day, dateOnly: false });
                    expect(next.dirtyScheduleFields).toEqual(field === 'followUp' ? [] : [field]);
                    expect(formatProcessInboxScheduleValue(next[field]!.date, false, '14:35')).toBe(`${day}T14:35`);
                }
            }
        } finally {
            if (oldTz === undefined) delete process.env.TZ;
            else process.env.TZ = oldTz;
        }
    });
});


describe('typed single-value tokens with hidden controls', () => {
    const title = 'Call bank /priority:high /energy:low %Alice';
    const commit = (settings: Parameters<typeof resolveProcessInboxPlan>[0], decision: 'next' | 'someday') => {
        const task = { id: 'inbox', title, status: 'inbox' } as Task;
        const parseOptions = buildQuickAddParseOptions(settings);
        return prepareProcessInboxCommit({ task, plan: resolveProcessInboxPlan(settings),
            decision: { type: decision }, title, description: '',
            parseTitle: (input) => parseProcessInboxTitleInput(input, { parseOptions }),
            selection: { projectId: null, areaId: null, contexts: [], tags: [], priority: undefined,
                energyLevel: undefined, assignedTo: '', timeEstimate: undefined },
            scheduleUpdates: {}, dirtyScheduleFields: new Set() });
    };
    const write = (prepared: ReturnType<typeof commit>) => {
        if (!prepared.ok || prepared.event.type === 'discard') throw new Error('Expected an update');
        return { ...prepared.event.fields, ...prepared.taskUpdates };
    };

    it.each(['next', 'someday'] as const)('saves typed priority, energy, and person on %s with default settings', (decision) => {
        expect(write(commit(undefined, decision))).toMatchObject({
            title: 'Call bank', priority: 'high', energyLevel: 'low', assignedTo: 'Alice',
        });
    });

    it('never writes a priority while Priorities are turned off', () => {
        const written = write(commit({ features: { priorities: false } } as never, 'next'));
        expect(written).not.toHaveProperty('priority');
        expect(written).toMatchObject({ energyLevel: 'low', assignedTo: 'Alice' });
    });
});


describe('project section in Inbox processing', () => {
    const plan = resolveProcessInboxPlan({});
    const selection = (projectId: string | null, sectionId?: string | null) => ({
        projectId, ...(sectionId !== undefined ? { sectionId } : {}), areaId: null, contexts: [], tags: [],
        priority: undefined, energyLevel: undefined, assignedTo: '', timeEstimate: undefined,
    });
    const commit = (task: Task, sel: ReturnType<typeof selection>, options = {}, title = task.title) => {
        const prepared = prepareProcessInboxCommit({ task, plan, decision: { type: 'next' }, title, description: '',
            parseTitle: (input) => (input.includes('+Other')
                ? { title: task.title, props: { projectId: 'p-other' } }
                : { title: input, props: {} }),
            selection: sel, scheduleUpdates: {}, dirtyScheduleFields: new Set(), options });
        if (!prepared.ok || prepared.event.type === 'discard') throw new Error('Expected an update');
        return prepared.event.fields;
    };
    const inbox = { id: 'inbox', title: 'Draft the brief', status: 'inbox' } as Task;

    it('writes the picked section with its project', () => {
        expect(commit(inbox, selection('p-work', 's-design'))).toMatchObject({ projectId: 'p-work', sectionId: 's-design' });
    });

    it('drops the section when the decision or a typed +Project files the task elsewhere', () => {
        const moved = commit(inbox, selection('p-work', 's-design'), { fields: { projectId: 'p-other' } });
        expect(moved.projectId).toBe('p-other');
        expect(Object.hasOwn(moved, 'sectionId') && moved.sectionId).toBeUndefined();
        const typed = commit(inbox, selection('p-work', 's-design'), {}, 'Draft the brief +Other');
        expect(typed.projectId).toBe('p-other');
        expect(typed.sectionId).toBeUndefined();
    });

    it('clears a section the task had when No section is picked, and writes nothing when there is no section either way', () => {
        const sectioned = { ...inbox, projectId: 'p-work', sectionId: 's-design' } as Task;
        const cleared = commit(sectioned, selection('p-work', null));
        expect(Object.hasOwn(cleared, 'sectionId')).toBe(true);
        expect(cleared.sectionId).toBeUndefined();
        expect(Object.hasOwn(commit(inbox, selection('p-work', null)), 'sectionId')).toBe(false);

        expect(Object.hasOwn(commit(sectioned, selection('p-work')), 'sectionId')).toBe(false);
    });

    it('keeps the section in the draft only inside its project', () => {
        const draft = createProcessInboxDraft({ ...inbox, projectId: 'p-work', sectionId: 's-design' } as Task);
        expect(draft.sectionId).toBe('s-design');
        expect(createProcessInboxDraft(inbox)).not.toHaveProperty('sectionId');
        expect(applyProcessInboxDraftEdit(draft, { type: 'selectProject', value: 'p-work' }, plan).sectionId).toBe('s-design');
        expect(applyProcessInboxDraftEdit(draft, { type: 'selectProject', value: 'p-other' }, plan).sectionId).toBeNull();
        const noProject = createProcessInboxDraft(inbox);
        expect(applyProcessInboxDraftEdit(noProject, { type: 'setSection', value: 's-design' }, plan)).toBe(noProject);
        expect(prepareProcessInboxDraftDecision({ task: inbox, draft: { ...draft, sectionId: 's-review' }, plan,
            settings: undefined, parseTitle: (title) => ({ title, props: {} }) }, { type: 'next' }))
            .toMatchObject({ ok: true, event: { fields: { projectId: 'p-work', sectionId: 's-review' } } });
    });

    it("offers the chosen project's sections in the step view, No section first", () => {
        const task = { ...inbox, projectId: 'p-work' } as Task;
        const projects = [{ id: 'p-work', title: 'Work', status: 'active', color: '#000', order: 0, tagIds: [], createdAt: '', updatedAt: '' }] as never[];
        const sections = [
            { id: 's-review', projectId: 'p-work', title: 'Review', order: 1, createdAt: '', updatedAt: '' },
            { id: 's-design', projectId: 'p-work', title: 'Design', order: 0, createdAt: '', updatedAt: '' },
            { id: 's-elsewhere', projectId: 'p-home', title: 'Garden', order: 0, createdAt: '', updatedAt: '' },
        ] as never[];
        const view = (draft: ReturnType<typeof createProcessInboxDraft>, sectionList = sections) => buildProcessInboxStepView({
            task, draft, answers: { actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true },
            mode: 'guided', plan, settings: undefined, tasks: [task], projects, sections: sectionList, areas: [], people: [],
            similarityIndex: null, t: (key) => key, formatDate: ((value: unknown) => String(value)) as never, language: 'en', now: new Date(2026, 9, 26),
        });
        const draft = { ...createProcessInboxDraft(task), sectionId: 's-review' };
        const offered = view(draft).project?.sections;
        expect(offered?.label).toBe('taskEdit.sectionLabel');
        expect(offered?.options.map((option) => [option.label, option.selected])).toEqual([
            ['taskEdit.noSectionOption', false], ['Design', false], ['Review', true],
        ]);
        expect(offered?.options[1].edit).toEqual({ type: 'setSection', value: 's-design' });
        expect(view(draft, []).project).not.toHaveProperty('sections');
    });
});


it('offers saved and retained tokens in the native Inbox catalog and toggles them independently of the typed input', () => {
    const task: Task = { id: 'inbox', title: 'Draft', status: 'inbox', contexts: ['@home'], tags: ['#current'], createdAt: '', updatedAt: '' };
    const retained: Task = { ...task, id: 'retained', status: 'archived', contexts: ['@retained'], tags: ['#retained'] };
    const saved = (token: string) => ({ token, rev: 1, revBy: 'test', updatedAt: '2026-11-24T00:00:00.000Z' });
    const settings = { gtd: { taskEditor: { hidden: [] } }, taxonomy: { contexts: [saved('@saved')], tags: [saved('#unused')] } };
    const plan = resolveProcessInboxPlan(settings);
    const view = (draft: ReturnType<typeof createProcessInboxDraft>) => buildProcessInboxStepView({
        task, draft, answers: { actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true },
        mode: 'guided', plan, settings, tasks: [task], tokenCatalog: getTaskTokenCatalog([task, retained], settings.taxonomy),
        projects: [], areas: [], people: [],
        similarityIndex: null, t: (key) => key, formatDate: (value) => String(value), language: 'en', now: new Date('2026-11-24'),
    });
    const draft = { ...createProcessInboxDraft(task), tokenInput: '@typing', showAdvancedOptions: true };
    expect(view(draft).contexts?.browse.options).toEqual([
        { token: '@home', selected: true }, { token: '@retained', selected: false }, { token: '@saved', selected: false },
    ]);
    expect(view(draft).moreOptions?.tags?.browse.options).toEqual([
        { token: '#current', selected: true }, { token: '#retained', selected: false }, { token: '#unused', selected: false },
    ]);
    const withContext = applyProcessInboxDraftEdit(draft, { type: 'toggleContext', value: '@saved' }, plan);
    const withTag = applyProcessInboxDraftEdit(withContext, { type: 'toggleTag', value: '#unused' }, plan);
    expect(withTag).toMatchObject({ contexts: ['@home', '@saved'], tags: ['#current', '#unused'], tokenInput: '@typing' });
    expect(view(withTag).moreOptions?.tags?.browse.options).toContainEqual({ token: '#unused', selected: true });
});

describe('processing project browsing and assignment (#1566)', () => {
    const task: Task = { id: 'inbox', title: 'Draft', status: 'inbox', contexts: [], tags: [], createdAt: '', updatedAt: '' };
    const plan = resolveProcessInboxPlan({});
    const areas: Area[] = [{ id: 'work', name: 'Work', order: 0, createdAt: '', updatedAt: '' },
        { id: 'home', name: 'Home', order: 1, createdAt: '', updatedAt: '' }];
    const projects: Project[] = [
        { id: 'work-project', title: 'Work project', areaId: 'work', status: 'active', order: 0, color: '#000', tagIds: [], createdAt: '', updatedAt: '' },
        { id: 'home-project', title: 'Home project', areaId: 'home', status: 'active', order: 1, color: '#000', tagIds: [], createdAt: '', updatedAt: '' },
        { id: 'free-project', title: 'Free project', status: 'active', order: 2, color: '#000', tagIds: [], createdAt: '', updatedAt: '' },
    ];
    const view = (draft: ReturnType<typeof createProcessInboxDraft>, offeredAreas = areas) => buildProcessInboxStepView({
        task, draft, answers: { actionability: 'actionable', twoMinute: 'no', execution: 'defer', oneActionAnswered: true },
        mode: 'guided', plan, settings: undefined, tasks: [task], projects, areas: offeredAreas, people: [],
        sections: [{ id: 'section', projectId: 'work-project', title: 'Design', order: 0, createdAt: '', updatedAt: '' }],
        similarityIndex: null, t: (key) => key, formatDate: ((value: unknown) => String(value)) as never, language: 'en', now: new Date(2026, 10, 15),
    }).project!;
    const ids = (scope?: Parameters<typeof getProcessInboxProjectChoices>[3], search = '') =>
        getProcessInboxProjectChoices(projects, 'work', search, scope).filteredProjects.map((project) => project.id);

    it('distinguishes All, No area and named areas while legacy calls keep their default', () => {
        expect(ids()).toEqual(['work-project']);
        expect(getProcessInboxProjectChoices(projects, null, '').filteredProjects).toHaveLength(3);
        expect(ids({ kind: 'all' })).toEqual(['work-project', 'home-project', 'free-project']);
        expect(ids({ kind: 'none' })).toEqual(['free-project']);
        expect(ids({ kind: 'area', areaId: 'home' })).toEqual(['home-project']);
        expect(ids({ kind: 'none' }, 'Home')).toEqual(['home-project']);
        expect(getProcessInboxProjectChoices(projects, 'work', 'Home project', { kind: 'none' }).exactMatch?.id).toBe('home-project');
        expect(ids({ kind: 'none' })).toEqual(['free-project']);
    });

    it('changes browsing alone and keeps the selected project and its sections outside the browse list', () => {
        const draft = { ...createProcessInboxDraft({ ...task, projectId: 'work-project', sectionId: 'section' }),
            description: 'Keep this note', nextAction: 'Keep this action', convertToProject: false };
        for (const value of [{ kind: 'all' }, { kind: 'none' }, { kind: 'area', areaId: 'home' }] as const) {
            const changed = applyProcessInboxDraftEdit(draft, { type: 'setProjectBrowseScope', value }, plan);
            expect(changed).toEqual({ ...draft, projectBrowseScope: value });
            const shown = view(changed);
            expect(shown.current?.edit).toEqual({ type: 'selectProject', value: 'work-project' });
            expect(shown.projects.some((option) => option.edit.type === 'selectProject' && option.edit.value === 'work-project')).toBe(false);
            expect(shown.sections?.options.find((option) => option.selected)?.label).toBe('Design');
            expect(shown.inheritedArea).toBe('Work');
            expect(shown.areas).toEqual([]);
        }
    });

    it('keeps explicit assignment separate, preserves scope on project selection and resets only when primed', () => {
        let draft = createProcessInboxDraft({ ...task, areaId: 'work' });
        draft = applyProcessInboxDraftEdit(draft, { type: 'setProjectBrowseScope', value: { kind: 'all' } }, plan);
        expect(draft.areaId).toBe('work');
        draft = applyProcessInboxDraftEdit(draft, { type: 'selectProject', value: 'home-project' }, plan);
        expect(draft).toMatchObject({ projectId: 'home-project', areaId: null, projectBrowseScope: { kind: 'all' } });
        draft = applyProcessInboxDraftEdit(draft, { type: 'selectProject', value: null }, plan);
        expect(draft.areaId).toBeNull();
        draft = applyProcessInboxDraftEdit(draft, { type: 'setArea', value: null }, plan);
        expect(draft.projectBrowseScope).toEqual({ kind: 'none' });
        draft = applyProcessInboxDraftEdit(draft, { type: 'setArea', value: 'work' }, plan);
        expect(draft).toMatchObject({ areaId: 'work', projectBrowseScope: { kind: 'area', areaId: 'work' } });
        expect(view(draft).areas.filter((option) => option.edit.type === 'setArea' && option.edit.value === 'work')).toHaveLength(1);
        expect(view(draft).projectsLabel).toBe('projects.title');
        expect(reloadProcessInboxDraft(draft, task)).not.toHaveProperty('projectBrowseScope');
        expect(view({ ...draft, projectBrowseScope: { kind: 'area', areaId: 'removed' } }).browse?.options[0].selected).toBe(true);
        const implicit = { ...createProcessInboxDraft({ ...task, areaId: 'removed' }) };
        expect(view(implicit).browse?.options[0].selected).toBe(true);
        expect(view(implicit).projects).toHaveLength(4);
        expect(implicit.areaId).toBe('removed');
        expect(view({ ...draft, projectId: 'free-project' }).inheritedArea).toBe('projects.noArea');
    });
});
