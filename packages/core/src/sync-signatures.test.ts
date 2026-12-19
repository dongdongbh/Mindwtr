import { describe, expect, it, vi } from 'vitest';
import {
    chooseDeterministicWinner,
    canonicalizeStringMapForComparison,
    normalizeAreaForContentComparison,
    normalizeAttachmentsForContentComparison,
    normalizePersonForContentComparison,
    normalizeProjectForContentComparison,
    normalizeSectionForContentComparison,
    normalizeTaskForContentComparison,
    getMergeComparableSignature,
    setSignatureCacheValidationForTests,
    toComparableSignature,
    toComparableValue,
} from './sync-signatures';
import { normalizeProjectCalendarReference } from './project-calendar-reference-schema';
import { normalizeProjectRepeatFields } from './project-sync-schema';
import { normalizeProjectSequentialScope, normalizeProjectTaskSortBy } from './project-utils';
import areaSchema from './area-sync-schema.fixture.json';
import personSchema from './person-sync-schema.fixture.json';
import projectSchema from './project-sync-schema.fixture.json';
import sectionSchema from './section-sync-schema.fixture.json';
import type { Area, Person, Project, Section, Task } from './types';

const area = (updates: Partial<Area> = {}): Area => ({
    id: 'area-1',
    name: 'Work',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...updates,
});

const task = (updates: Partial<Task> = {}): Task => ({
    id: 'task-1',
    title: 'Task',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    rev: 2,
    revBy: 'device-a',
    ...updates,
});

const section = (updates: Partial<Section> = {}): Section => ({
    id: 'section-1',
    projectId: 'project-1',
    title: 'Section',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    rev: 2,
    revBy: 'device-a',
    ...updates,
});

const person = (updates: Partial<Person> = {}): Person => ({
    id: 'person-1',
    name: 'Alex',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...updates,
});

const project = (updates: Partial<Project> = {}): Project => ({
    id: 'project-1',
    title: 'Project',
    status: 'active',
    color: '#6B7280',
    order: 0,
    tagIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...updates,
});

describe('sync signatures', () => {
    it('treats a reset override as missing but preserves explicit grey and same-Area choices', () => {
        const signature = (value: Project) => toComparableSignature(normalizeProjectForContentComparison(value));
        expect(signature(project({ colorOverride: null }))).toBe(signature(project()));
        expect(signature(project({ colorOverride: '#6B7280' }))).not.toBe(signature(project()));
        expect(signature(project({ colorOverride: '#10b981' }))).not.toBe(signature(project()));
    });
    it('sorts only present comparable fields, not the absent normalized task schema', () => {
        const normalized = normalizeTaskForContentComparison(task());
        const originalSort = Array.prototype.sort;
        let sortedFields = 0;
        const spy = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compare) {
            sortedFields += this.length;
            return originalSort.call(this, compare);
        });
        let signature: unknown;
        try {
            signature = toComparableValue(normalized);
        } finally {
            spy.mockRestore();
        }
        expect(signature).toEqual({ id: 'task-1', status: 'next', title: 'Task' });
        expect(sortedFields).toBeLessThanOrEqual(3);
    });

    it('treats default, undefined, null, and missing project taskSortBy as equal', () => {
        const missing = toComparableSignature(normalizeProjectForContentComparison(project()));
        const undefinedValue = toComparableSignature(normalizeProjectForContentComparison(project({ taskSortBy: undefined })));
        const defaultValue = toComparableSignature(normalizeProjectForContentComparison(project({ taskSortBy: 'default' })));
        const nullValue = toComparableSignature(normalizeProjectForContentComparison({
            ...project(),
            taskSortBy: null,
        } as unknown as Project));
        const invalidValue = toComparableSignature(normalizeProjectForContentComparison({
            ...project(),
            taskSortBy: 'done-desc',
        } as unknown as Project));
        const dueValue = toComparableSignature(normalizeProjectForContentComparison(project({ taskSortBy: 'due' })));

        expect(undefinedValue).toBe(missing);
        expect(defaultValue).toBe(missing);
        expect(nullValue).toBe(missing);
        expect(invalidValue).toBe(missing);
        expect(dueValue).not.toBe(missing);
    });

    it('omits repeatReminderMinutes from the task signature when off, includes it when set', () => {
        const undef = toComparableSignature(normalizeTaskForContentComparison(task()));
        const zero = toComparableSignature(normalizeTaskForContentComparison(task({ repeatReminderMinutes: 0 })));
        const set15 = toComparableSignature(normalizeTaskForContentComparison(task({ repeatReminderMinutes: 15 })));
        expect(zero).toBe(undef);
        expect(set15).not.toBe(undef);
    });

  it('omits timeSpentMinutes from the task signature when zero, includes it when set', () => {
        const undef = toComparableSignature(normalizeTaskForContentComparison(task()));
        const zero = toComparableSignature(normalizeTaskForContentComparison(task({ timeSpentMinutes: 0 })));
        const set75 = toComparableSignature(normalizeTaskForContentComparison(task({ timeSpentMinutes: 75 })));
        expect(zero).toBe(undef);
        expect(set75).not.toBe(undef);
  });

    it('covers project viewSectionIds in the project signature, canonically (#1319)', () => {
        const project = (updates: Partial<Project> = {}): Project => ({
            id: 'p', title: 'P', status: 'someday', color: '#6B7280', order: 0, tagIds: [],
            createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...updates,
        });
        const signature = (value: Project) => toComparableSignature(normalizeProjectForContentComparison(value));
        const missing = signature(project());
        expect(signature(project({ viewSectionIds: {} }))).toBe(missing);
        expect(signature(project({ viewSectionIds: { someday: 'travel' } }))).not.toBe(missing);
        expect(signature(project({ viewSectionIds: { someday: 'travel', waiting: 'x' } })))
            .toBe(signature(project({ viewSectionIds: { waiting: 'x', someday: 'travel' } })));
    });

    it('canonicalizes viewSectionIds key order and treats empty or invalid maps as missing', () => {
        const missing = toComparableSignature(normalizeTaskForContentComparison(task()));
        const empty = toComparableSignature(normalizeTaskForContentComparison(task({ viewSectionIds: {} })));
        const invalid = toComparableSignature(normalizeTaskForContentComparison(task({
            viewSectionIds: { someday: '', waiting: 7 } as unknown as Task['viewSectionIds'],
        })));
        const firstOrder = toComparableSignature(normalizeTaskForContentComparison(task({
            viewSectionIds: { someday: 'books', waiting: 'people' },
        })));
        const secondOrder = toComparableSignature(normalizeTaskForContentComparison(task({
            viewSectionIds: { waiting: 'people', someday: 'books' },
        })));
        const canonical = canonicalizeStringMapForComparison({ waiting: 'people', someday: 'books' });

        expect(Object.keys(canonical ?? {})).toEqual(['someday', 'waiting']);
        expect(canonicalizeStringMapForComparison({ someday: '', waiting: 7 })).toBeUndefined();
        expect(empty).toBe(missing);
        expect(invalid).toBe(missing);
        expect(firstOrder).toBe(secondOrder);
        expect(firstOrder).not.toBe(missing);
    });

    it('ignores unknown legacy task fields in content signatures', () => {
        const base = normalizeTaskForContentComparison(task());
        const withLegacyField = normalizeTaskForContentComparison({
            ...task(),
            removedLegacyField: 'stale remote value',
        } as Task & Record<string, unknown>);

        expect(toComparableSignature(withLegacyField)).toBe(toComparableSignature(base));
        expect(withLegacyField).not.toHaveProperty('removedLegacyField');
    });

    it.each([
        ['project', () => toComparableSignature(normalizeProjectForContentComparison({ ...project(), futureField: 1 } as Project)), () => toComparableSignature(normalizeProjectForContentComparison(project()))],
        ['section', () => toComparableSignature(normalizeSectionForContentComparison({ ...section(), futureField: 1 } as Section)), () => toComparableSignature(normalizeSectionForContentComparison(section()))],
        ['area', () => toComparableSignature(normalizeAreaForContentComparison({ ...area(), futureField: 1 } as Area)), () => toComparableSignature(normalizeAreaForContentComparison(area()))],
        ['person', () => toComparableSignature(normalizePersonForContentComparison({ ...person(), futureField: 1 } as Person)), () => toComparableSignature(normalizePersonForContentComparison(person()))],
    ])('ignores a field from a newer app version in the %s signature', (_entity, withFuture, plain) => {
        expect(withFuture()).toBe(plain());
    });

    it('normalizes area default color and ordering for content comparison', () => {
        const local = normalizeAreaForContentComparison(area({
            color: '#6B7280',
            order: 10,
            name: '  Work  ',
        }));
        const incoming = normalizeAreaForContentComparison(area({
            order: 1,
            name: 'Work',
        }));

        expect(toComparableSignature(local)).toBe(toComparableSignature(incoming));
    });

    it('returns byte-identical signatures for an entity and its clone (identity memo parity)', () => {
        const first = normalizeAreaForContentComparison(area({ rev: 3, revBy: 'device-a' }));
        const clone = { ...first };


        expect(toComparableSignature(first)).toBe(toComparableSignature(clone));

        expect(toComparableSignature(first)).toBe(toComparableSignature(clone));
    });

    it('computes the same object signature once (identity memo has teeth)', () => {


        setSignatureCacheValidationForTests(false);
        try {
            const item = normalizeAreaForContentComparison(area({ rev: 4, name: 'Memoized' }));
            toComparableSignature(item);
            const stringifySpy = vi.spyOn(JSON, 'stringify');
            toComparableSignature(item);
            expect(stringifySpy).not.toHaveBeenCalled();
            stringifySpy.mockRestore();
        } finally {
            setSignatureCacheValidationForTests(true);
        }
    });

    it('a cached entity mutated in place fails loudly under test validation', () => {
        const item = normalizeAreaForContentComparison(area({ rev: 6, name: 'Guarded' }));
        toComparableSignature(item);
        (item as Record<string, unknown>).name = 'Mutated in place';
        expect(() => toComparableSignature(item)).toThrow(/mutated in place/);
    });

    it('applies the merge normalizer inside getMergeComparableSignature and matches the manual pipeline', () => {
        setSignatureCacheValidationForTests(false);
        try {
            const raw = area({ rev: 5, name: 'Merge' });
            const viaMemo = getMergeComparableSignature(raw, normalizeAreaForContentComparison);
            const manual = toComparableSignature(normalizeAreaForContentComparison({ ...raw }));
            expect(viaMemo).toBe(manual);

            const stringifySpy = vi.spyOn(JSON, 'stringify');
            expect(getMergeComparableSignature(raw, normalizeAreaForContentComparison)).toBe(viaMemo);
            expect(stringifySpy).not.toHaveBeenCalled();
            stringifySpy.mockRestore();
        } finally {
            setSignatureCacheValidationForTests(true);
        }
    });

    it('ignores project archive task sidecars in comparable and deterministic signatures', () => {
        const local = normalizeTaskForContentComparison(task({
            projectArchivedAt: '2099-01-01T00:00:00.000Z',
            statusBeforeProjectArchive: 'next',
            completedAtBeforeProjectArchive: '2098-01-01T00:00:00.000Z',
            isFocusedTodayBeforeProjectArchive: true,
        }));
        const incoming = normalizeTaskForContentComparison(task({
            projectArchivedAt: '2026-01-01T00:00:00.000Z',
            statusBeforeProjectArchive: 'waiting',
            completedAtBeforeProjectArchive: null,
            isFocusedTodayBeforeProjectArchive: false,
        }));

        expect(toComparableSignature(local)).toBe(toComparableSignature(incoming));
        expect(chooseDeterministicWinner(local, incoming)).toBe(incoming);
    });

    it('picks the same winner in both orders when one side has an empty signature', () => {
        const empty = { timeEstimatePresets: [] as string[] };
        const filled = { timeEstimatePresets: ['5min', '10min'] };

        expect(chooseDeterministicWinner(empty, filled)).toBe(chooseDeterministicWinner(filled, empty));
        expect(chooseDeterministicWinner(empty, filled)).toBe(filled);
    });

    it('ignores stale recurrence preview flags on non-recurring tasks', () => {
        const local = normalizeTaskForContentComparison(task({
            showFutureRecurrence: true,
        }));
        const incoming = normalizeTaskForContentComparison(task());

        expect(toComparableSignature(local)).toBe(toComparableSignature(incoming));
    });

    it('keeps recurrence preview flags meaningful for recurring tasks', () => {
        const local = normalizeTaskForContentComparison(task({
            recurrence: { rule: 'weekly' },
            showFutureRecurrence: true,
        }));
        const incoming = normalizeTaskForContentComparison(task({
            recurrence: { rule: 'weekly' },
        }));

        expect(toComparableSignature(local)).not.toBe(toComparableSignature(incoming));
    });

    it('ignores project archive section sidecars in comparable signatures', () => {
        const local = normalizeSectionForContentComparison(section({
            projectArchivedAt: '2099-01-01T00:00:00.000Z',
            deletedAtBeforeProjectArchive: null,
        }));
        const incoming = normalizeSectionForContentComparison(section({
            projectArchivedAt: '2026-01-01T00:00:00.000Z',
            deletedAtBeforeProjectArchive: '2025-12-31T00:00:00.000Z',
        }));

        expect(toComparableSignature(local)).toBe(toComparableSignature(incoming));
    });
});

const spreadProjectSignature = (value: Project): Record<string, unknown> => {
    const comparable: Record<string, unknown> = {
        ...normalizeProjectRepeatFields(value),
        colorOverride: value.colorOverride ?? undefined,
        calendarReference: normalizeProjectCalendarReference(value.calendarReference) ?? undefined,
        tagIds: Array.isArray(value.tagIds) && value.tagIds.length > 0 ? value.tagIds : undefined,
        attachments: value.deletedAt ? undefined : normalizeAttachmentsForContentComparison(value.attachments),
        isSequential: value.isSequential ? true : undefined,
        sequentialScope: value.isSequential && normalizeProjectSequentialScope(value.sequentialScope) === 'section'
            ? 'section'
            : undefined,
        perSectionFlow: value.perSectionFlow === true ? true : undefined,
        taskSortBy: normalizeProjectTaskSortBy(value.taskSortBy),
        isFocused: value.isFocused ? true : undefined,
        viewSectionIds: canonicalizeStringMapForComparison(value.viewSectionIds),
    };
    if (value.status === 'active') delete comparable.status;
    if (value.color === '#6B7280') delete comparable.color;
    return comparable;
};
const spreadSectionSignature = (value: Section): Record<string, unknown> => ({
    ...value,
    isCollapsed: value.isCollapsed ? true : undefined,
});
const spreadAreaSignature = (value: Area): Record<string, unknown> => ({
    ...value,
    color: value.color === '#6B7280' ? undefined : value.color,
    order: undefined,
});
const spreadPersonSignature = (value: Person): Record<string, unknown> => ({
    ...value,
    note: value.note?.trim() || undefined,
    referenceLink: value.referenceLink?.trim() || undefined,
});

const STAMPS = { rev: 3, revBy: 'device-b', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' };
const fullProject: Project = {
    id: 'project-full', title: ' Launch ', status: 'waiting', color: '#123456', colorOverride: '#abcdef',
    calendarReference: {
        sourceId: 'source-1', uid: 'event-1', sourceName: 'Work', title: 'Planning',
        start: '2026-12-20T09:00:00.000Z', end: '2026-12-20T10:00:00.000Z', allDay: false,
    },
    order: 4, tagIds: ['tag-1'], isSequential: true, sequentialScope: 'section', perSectionFlow: true, taskSortBy: 'due',
    isFocused: true, supportNotes: 'Notes', attachments: [{
        id: 'attachment-1', kind: 'link', title: 'Spec', uri: 'https://example.com/spec',
        createdAt: STAMPS.createdAt, updatedAt: STAMPS.updatedAt,
    }],
    startDate: '2026-12-01', dueDate: '2026-12-31', reviewAt: '2026-12-15', repeatAfterCount: 2, repeatAfterUnit: 'week',
    cancelledAt: '2026-12-10T00:00:00.000Z', archivedAt: '2026-12-11T00:00:00.000Z', areaId: 'area-1', areaTitle: 'Work',
    viewSectionIds: { waiting: 'section-w', someday: 'section-s' }, deletedAt: '2026-12-12T00:00:00.000Z',
    purgedAt: '2026-12-13T00:00:00.000Z', ...STAMPS,
};
const fullSection: Section = {
    id: 'section-full', projectId: 'project-full', title: 'Phase', description: 'First phase', order: 2, isCollapsed: true,
    isSequential: false, deletedAt: '2026-12-12T00:00:00.000Z', deletedAtBeforeProjectArchive: null,
    projectArchivedAt: '2026-12-11T00:00:00.000Z', ...STAMPS,
};
const fullArea: Area = {
    id: 'area-full', name: 'Home', color: '#123456', icon: 'house', order: 3, deletedAt: '2026-12-12T00:00:00.000Z', ...STAMPS,
};
const fullPerson: Person = {
    id: 'person-full', name: 'Sam', note: '  Neighbour  ', referenceLink: ' https://example.com/sam ',
    deletedAt: '2026-12-12T00:00:00.000Z', ...STAMPS,
};

describe('project, section, area and person signatures list their fields', () => {
    it.each([
        ['project', fullProject, projectSchema],
        ['section', fullSection, sectionSchema],
        ['area', fullArea, areaSchema],
        ['person', fullPerson, personSchema],
    ] as const)('the full %s sample sets every field of its schema fixture', (_entity, sample, schema) => {
        expect(Object.keys(sample).sort()).toEqual(schema.fields.map((field: { name: string }) => field.name).sort());
    });

    const projectCases: Project[] = [
        fullProject,
        project(),
        project({ color: '#6B7280', status: 'active', tagIds: [] }),
        project({ status: 'archived', color: '#6B7280', colorOverride: null, calendarReference: null }),
        { ...project({ title: 'Monthly' }), repeatAfterMonths: 3 } as Project,
        { ...fullProject, purgedAt: undefined, attachments: [...fullProject.attachments!] },
        { ...fullProject, deletedAt: undefined, purgedAt: undefined },
        project({ isSequential: false, sequentialScope: 'section', perSectionFlow: false, isFocused: false, viewSectionIds: {} }),
    ];
    it.each(projectCases.map((value, index) => [index, value] as const))('keeps project case %i byte for byte', (_index, value) => {
        expect(toComparableSignature(normalizeProjectForContentComparison(value)))
            .toBe(toComparableSignature(spreadProjectSignature(value)));
    });

    const sectionCases: Section[] = [fullSection, section(), section({ isCollapsed: false, isSequential: true, description: '' })];
    it.each(sectionCases.map((value, index) => [index, value] as const))('keeps section case %i byte for byte', (_index, value) => {
        expect(toComparableSignature(normalizeSectionForContentComparison(value)))
            .toBe(toComparableSignature(spreadSectionSignature(value)));
    });

    const areaCases: Area[] = [fullArea, area(), area({ color: '#6B7280', icon: '' })];
    it.each(areaCases.map((value, index) => [index, value] as const))('keeps area case %i byte for byte', (_index, value) => {
        expect(toComparableSignature(normalizeAreaForContentComparison(value)))
            .toBe(toComparableSignature(spreadAreaSignature(value)));
    });

    const personCases: Person[] = [fullPerson, person(), person({ note: '   ', referenceLink: '' })];
    it.each(personCases.map((value, index) => [index, value] as const))('keeps person case %i byte for byte', (_index, value) => {
        expect(toComparableSignature(normalizePersonForContentComparison(value)))
            .toBe(toComparableSignature(spreadPersonSignature(value)));
    });
});
