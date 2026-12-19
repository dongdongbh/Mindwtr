import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mergeAppData } from './sync';
import { createMockProject, createMockSection, createMockTask } from './sync-test-utils';
import type { AppData, Project, Section, Task } from './types';

const NOW = '2026-12-18T12:00:00.000Z';
const UPDATED_AT = '2026-12-01T10:00:00.000Z';
const NEWER_AT = '2026-12-01T11:00:00.000Z';
const PURGED_AT = '2026-12-01T10:30:00.000Z';
const PROJECT_ARCHIVED_AT = '2026-12-01T09:30:00.000Z';

type Entity = 'task' | 'project' | 'section';
type ValueState = 'missing-key' | 'own-undefined' | 'null' | 'cleared' | 'real';

const VALUE_STATES: readonly ValueState[] = ['missing-key', 'own-undefined', 'null', 'cleared', 'real'];

const FIELDS: readonly { entity: Entity; field: string; cleared: unknown; real: unknown }[] = [
    { entity: 'task', field: 'dueReminderLeadMinutes', cleared: 0, real: 15 },
    { entity: 'task', field: 'startReminderLeadMinutes', cleared: 0, real: 30 },
    { entity: 'task', field: 'viewSectionIds', cleared: {}, real: { focus: 'focus-section' } },
    { entity: 'task', field: 'waitingSince', cleared: '', real: '2026-11-20T09:00:00.000Z' },
    { entity: 'project', field: 'calendarReference', cleared: null, real: {
        sourceId: 'source-1', uid: 'event-1', sourceName: 'Work', title: 'Planning',
        start: '2026-12-20T09:00:00.000Z', end: '2026-12-20T10:00:00.000Z', allDay: false,
    } },
    { entity: 'project', field: 'perSectionFlow', cleared: false, real: true },
    { entity: 'project', field: 'viewSectionIds', cleared: {}, real: { someday: 'someday-section' } },
    { entity: 'project', field: 'repeatAfterCount', cleared: 0, real: 2 },
    { entity: 'section', field: 'isSequential', cleared: false, real: true },
];

const baseEntity = (entity: Entity): Task | Project | Section => {
    if (entity === 'task') return { ...createMockTask('item', UPDATED_AT), status: 'waiting', rev: 4, revBy: 'device-a' };
    if (entity === 'project') return { ...createMockProject('item', UPDATED_AT), repeatAfterUnit: 'week', rev: 4, revBy: 'device-a' };
    return { ...createMockSection('item', 'project-1', UPDATED_AT), rev: 4, revBy: 'device-a' };
};

const withValue = <T extends object>(item: T, field: string, state: ValueState, cleared: unknown, real: unknown): T => {
    const copy: Record<string, unknown> = { ...item };
    if (state === 'missing-key') delete copy[field];
    else if (state === 'own-undefined') copy[field] = undefined;
    else if (state === 'null') copy[field] = null;
    else copy[field] = state === 'cleared' ? cleared : real;
    return copy as T;
};

const documentOf = (entity: Entity, item: Task | Project | Section): AppData => ({
    tasks: entity === 'task' ? [item as Task] : [],
    projects: entity === 'project' ? [item as Project] : [],
    sections: entity === 'section' ? [item as Section] : [],
    areas: [],
    settings: {},
});

const mergedItem = (entity: Entity, local: AppData, incoming: AppData): Record<string, unknown> => {
    const merged = mergeAppData(local, incoming, { nowIso: NOW });
    const items = entity === 'task' ? merged.tasks : entity === 'project' ? merged.projects : merged.sections;
    return items[0] as unknown as Record<string, unknown>;
};

const fingerprint = (item: Record<string, unknown>, field: string): string => [
    Object.prototype.hasOwnProperty.call(item, field) ? JSON.stringify(item[field]) ?? 'undefined' : 'no-key',
    item.rev,
    item.revBy,
    createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 10),
].join(' | ');

const recordMerges = () => {
    const results: Record<string, string[]> = {};
    for (const { entity, field, cleared, real } of FIELDS) {
        for (const winnerState of VALUE_STATES) {
            for (const otherState of VALUE_STATES) {
                for (const purged of [false, true]) {
                    for (const archived of entity === 'section' ? [false, true] : [false]) {
                        for (const revision of ['winner-newer', 'same-identity'] as const) {
                            const base = archived ? { ...baseEntity(entity), projectArchivedAt: PROJECT_ARCHIVED_AT } : baseEntity(entity);
                            const winnerBase = revision === 'winner-newer'
                                ? { ...base, rev: 5, updatedAt: NEWER_AT }
                                : base;
                            const winnerPurge = purged ? { deletedAt: PURGED_AT, purgedAt: PURGED_AT } : {};
                            const otherPurge = purged ? { deletedAt: PURGED_AT } : {};
                            const winner = withValue({ ...winnerBase, ...winnerPurge }, field, winnerState, cleared, real);
                            const other = withValue({ ...base, ...otherPurge }, field, otherState, cleared, real);
                            const key = `${entity}.${field} winner=${winnerState} other=${otherState} purged=${purged}${archived ? ' project-archived' : ''} ${revision}`;
                            results[key] = [
                                fingerprint(mergedItem(entity, documentOf(entity, winner), documentOf(entity, other)), field),
                                fingerprint(mergedItem(entity, documentOf(entity, other), documentOf(entity, winner)), field),
                            ];
                        }
                    }
                }
            }
        }
    }
    for (const { field, real } of FIELDS.filter((row) => row.entity === 'task')) {
        const recurring: Task = {
            ...(baseEntity('task') as Task),
            recurrence: { rule: 'daily', strategy: 'strict', seriesId: 'series-1' },
        };
        const legacy: Task = { ...recurring, recurrence: { rule: 'daily', strategy: 'strict' } };
        for (const [label, withField, without] of [
            ['series copy has the field', { ...recurring, [field]: real }, legacy],
            ['legacy copy has the field', recurring, { ...legacy, [field]: real }],
        ] as const) {
            results[`task.${field} recurrence series repair, ${label}`] = [
                fingerprint(mergedItem('task', documentOf('task', withField), documentOf('task', without)), field),
                fingerprint(mergedItem('task', documentOf('task', without), documentOf('task', withField)), field),
            ];
        }
    }
    for (const revision of ['winner-newer', 'same-identity'] as const) {
        const base = baseEntity('project') as Project;
        const other: Project = {
            ...base,
            viewSectionIds: { someday: 'someday-section' },
            calendarReference: FIELDS.find((row) => row.field === 'calendarReference')!.real as Project['calendarReference'],
            perSectionFlow: true,
        };
        const winner: Project = revision === 'winner-newer' ? { ...base, rev: 5, updatedAt: NEWER_AT } : base;
        results[`project key order, winner lacks viewSectionIds, calendarReference and perSectionFlow ${revision}`] = [
            JSON.stringify(mergedItem('project', documentOf('project', winner), documentOf('project', other))),
            JSON.stringify(mergedItem('project', documentOf('project', other), documentOf('project', winner))),
        ];
    }
    return results;
};

describe('fields an older peer drops: merge parity', () => {
    it('merges every value combination exactly as recorded, in both orders', async () => {
        const lines = Object.entries(recordMerges()).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
        await expect(`{\n${lines.join(',\n')}\n}\n`)
            .toMatchFileSnapshot('./__fixtures__/sync-older-peer-fields.parity.json');
    });

    it('merges a merged document again to the same result', () => {
        for (const { entity, field, real } of FIELDS) {
            const base = baseEntity(entity);
            const winner = withValue(base, field, 'missing-key', undefined, real);
            const other = withValue(base, field, 'real', undefined, real);
            const once = mergeAppData(documentOf(entity, winner), documentOf(entity, other), { nowIso: NOW });
            expect(mergeAppData(once, documentOf(entity, other), { nowIso: NOW })).toEqual(once);
            expect(mergeAppData(once, documentOf(entity, winner), { nowIso: NOW })).toEqual(once);
        }
    });
});
