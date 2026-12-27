import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract, type NativeHostResult } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { Project, Section, Task } from './types';

const T0 = '2026-09-01T00:00:00.000Z';
const value = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};
const keys = (object: object) => Object.keys(object).sort();
const shape = (model: Record<string, any>) => ({
    top: keys(model),
    layout: keys(model.layout),
    options: keys(model.options),
    fields: keys(model.fields),
    dueDate: keys(model.fields.dueDate),
});

const FROZEN_SHAPE = {
    top: ['backdatedCompletionStart', 'canCancel', 'canPreserveChecklistOnRepeat', 'canSkipOccurrence', 'cancelLabel', 'captured',
        'draft', 'fields', 'focusStar', 'id', 'layout', 'options', 'readOnly', 'recurrenceBase', 'revision', 'scheduleBase',
        'taskRevision', 'version'],
    layout: ['recurrence', 'sections', 'showSomedaySection', 'showStatusField'],
    options: ['areas', 'contexts', 'energyLevels', 'people', 'priorities', 'projects', 'recurrences', 'sections', 'somedaySections',
        'statuses', 'tags', 'timeEstimates'],
    fields: ['dateIssue', 'dueDate', 'recurrence', 'relativeStart', 'reminders', 'reviewAt', 'startTime', 'timeEstimate', 'timeSpent'],
    dueDate: ['dateOnly', 'hasTime', 'label', 'picker', 'quickDates', 'time', 'value'],
};

describe('native task editor reads keep their exact iOS key sets', () => {
    let host: ReturnType<typeof createNativeHostContract>;

    beforeEach(async () => {
        resetForTests();
        const project: Project = { id: 'p1', title: 'Launch', status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: T0, updatedAt: T0 };
        const section: Section = { id: 's1', projectId: 'p1', title: 'Week 1', order: 0, createdAt: T0, updatedAt: T0 };
        const task: Task = { id: 't1', title: 'Ship it', status: 'waiting', projectId: 'p1', sectionId: 's1', priority: 'high',
            dueDate: '2020-01-02', contexts: [], tags: [], createdAt: T0, updatedAt: T0 };
        setStorageAdapter({
            getData: async () => ({ tasks: [task], projects: [project], sections: [section], areas: [], people: [], settings: {} }),
            saveData: vi.fn().mockResolvedValue(undefined),
        });
        useTaskStore.setState({
            _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
            settings: {}, error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0,
        });
        host = createNativeHostContract();
        expect(await host.activate({ writeSafetyReady: true })).toMatchObject({ ok: true });
        await flushPendingSave();
    });

    afterEach(async () => {
        await flushPendingSave();
        resetForTests();
        vi.restoreAllMocks();
    });

    it('returns the frozen editor model shape without the display-values flag', () => {
        const model = value(host.getTaskEditorModel({ id: 't1' }));
        expect(shape(model as never)).toEqual(FROZEN_SHAPE);
        expect(shape(value(host.editTaskDraft({ id: 't1', draft: model.draft })) as never)).toEqual(FROZEN_SHAPE);
    });

    it('adds only layout.mainFields when a caller opts in to the single task screen split (#1562)', () => {
        const model = value(host.getTaskEditorModel({ id: 't1', mainFields: true })) as Record<string, any>;
        expect(shape(model)).toEqual({ ...FROZEN_SHAPE, layout: [...FROZEN_SHAPE.layout, 'mainFields'].sort() });
        expect(model.layout.mainFields).toEqual(['description', 'status', 'project', 'area', 'section', 'dueDate', 'priority', 'checklist']
            .filter((field) => model.layout.sections.some((section: { fields: string[] }) => section.fields.includes(field))));
        expect(model.layout.mainFields).toEqual(expect.arrayContaining(['status', 'project', 'dueDate', 'priority']));
    });

    it('lets a draft edit report the main fields of the edited draft so a value set outside More fields joins the screen and a cleared one stays (#1562)', () => {
        const model = value(host.getTaskEditorModel({ id: 't1' }));
        const edited = value(host.editTaskDraft({ id: 't1', draft: model.draft, edit: { type: 'fields', patch: { energyLevel: 'high', priority: '' } }, mainFields: true })) as Record<string, any>;
        expect(shape(edited)).toEqual({ ...FROZEN_SHAPE, layout: [...FROZEN_SHAPE.layout, 'mainFields'].sort() });
        expect(edited.layout.mainFields).toContain('energyLevel');
        expect(edited.layout.mainFields).toContain('priority');
    });

    it('adds only displayValues when a caller opts in', () => {
        const model = value(host.getTaskEditorModel({ id: 't1', displayValues: true })) as Record<string, any>;
        expect(shape(model)).toEqual({ ...FROZEN_SHAPE, top: [...FROZEN_SHAPE.top, 'displayValues', 'priorityChoices'].sort() });
        expect(model.priorityChoices).toEqual([
            { value: 'low', label: 'Low', hint: null },
            { value: 'medium', label: 'Medium', hint: null },
            { value: 'high', label: 'High', hint: null },
            { value: 'urgent', label: 'Urgent', hint: null },
        ]);
        expect(model.displayValues).toMatchObject({
            status: { text: 'Waiting', tone: 'value' },
            destination: { text: 'Launch', tone: 'value' },
            section: { text: 'Week 1', tone: 'value' },
            dueDate: { tone: 'danger' },
            priority: { text: 'High', tone: 'value' },
            energyLevel: { text: 'None', tone: 'placeholder' },
        });
        const edited = value(host.editTaskDraft({ id: 't1', draft: model.draft, edit: { type: 'fields', patch: { priority: 'low' } }, displayValues: true }));
        expect((edited as Record<string, any>).displayValues.priority).toEqual({ text: 'Low', tone: 'value' });
    });

    it('adds chipText only to set date values (#1562)', () => {
        const model = value(host.getTaskEditorModel({ id: 't1', displayValues: true })) as Record<string, any>;
        for (const [field, entry] of Object.entries(model.displayValues)) {
            expect(keys(entry as object), field).toEqual(field === 'dueDate' ? ['chipText', 'text', 'tone'] : ['text', 'tone']);
        }
        expect(model.displayValues.dueDate).toEqual({ text: '01/02/2020', tone: 'danger', chipText: 'Jan 2, 2020' });
    });
});
