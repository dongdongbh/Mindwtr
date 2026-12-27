import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consoleLogger, setLogger } from './logger';
import { mergeAppData } from './sync';
import { isRestorableProjectArchiveSection } from './store-helpers';
import type { AppData } from './types';

type Kind = 'tasks' | 'projects' | 'sections' | 'areas' | 'people';
type State = 'live' | 'trash' | 'purged';
type Row = {
    id: string; rev?: number; revBy?: string; createdAt: string; updatedAt: string;
    deletedAt?: string; purgedAt?: string; title?: string; name?: string;
};
type Copy = { state: State; seconds: number; rev: number; writer: string };

const START = Date.parse('2026-12-01T10:00:00.000Z');
const CREATED_AT = '2026-11-01T00:00:00.000Z';
const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();
const HOUR = 3600;
const DAY = 24 * HOUR;
const KINDS: readonly Kind[] = ['tasks', 'projects', 'sections', 'areas', 'people'];

const kindFields = (kind: Kind, text: string, purged: boolean): Record<string, unknown> => {
    if (kind === 'tasks') return { title: text, status: purged ? 'inbox' : 'next', tags: [], contexts: [] };
    if (kind === 'projects') return { title: text, status: 'active', color: '#6B7280', order: 0, tagIds: [] };
    if (kind === 'sections') return { title: text, projectId: 'project', order: 0 };
    if (kind === 'areas') return { name: text, color: '#6B7280', order: 0 };
    return { name: text };
};

const rowOf = (kind: Kind, { state, seconds, rev, writer }: Copy): Row => {
    const time = at(seconds);
    const purged = state === 'purged';
    return {
        id: 'row', rev, revBy: `device-${writer}`, createdAt: purged ? time : CREATED_AT, updatedAt: time,
        ...(state === 'live' ? {} : { deletedAt: time }),
        ...(purged ? { purgedAt: time } : {}),
        ...kindFields(kind, purged ? '(deleted)' : `text of ${writer}`, purged),
    };
};

const documentOf = (kind: Kind, row: Row): AppData => ({
    tasks: [], sections: [], areas: [], people: [], settings: {},
    projects: kind === 'sections'
        ? [{
            id: 'project', title: 'Project', status: 'active', color: '#6B7280', order: 0, tagIds: [],
            rev: 1, revBy: 'seed', createdAt: CREATED_AT, updatedAt: CREATED_AT,
        }]
        : [],
    [kind]: [row],
}) as AppData;

const merge = (kind: Kind, left: Row, right: Row, nowSeconds = HOUR): Row => (
    mergeAppData(documentOf(kind, left), documentOf(kind, right), { nowIso: at(nowSeconds) })[kind] as unknown as Row[]
)[0];

const stateOf = (row: Row): State => (row.purgedAt ? 'purged' : row.deletedAt ? 'trash' : 'live');
const textOf = (row: Row): string | undefined => row.title ?? row.name;
const live = (seconds: number, rev: number, writer: string): Copy => ({ state: 'live', seconds, rev, writer });
const trash = (seconds: number, rev: number, writer: string): Copy => ({ state: 'trash', seconds, rev, writer });
const purged = (seconds: number, rev: number, writer: string): Copy => ({ state: 'purged', seconds, rev, writer });

const wholeRowPickedByRelease141 = (left: Row, right: Row, nowSeconds: number): Row => {
    const now = START + nowSeconds * 1000;
    const clamped = (time: string): number => (Date.parse(time) > now + 300_000 ? now : Date.parse(time));
    const operationTime = (row: Row): number => Math.max(clamped(row.updatedAt), clamped(row.deletedAt ?? row.updatedAt));
    const revisionOrder = (right.rev ?? 0) - (left.rev ?? 0);
    if (Boolean(left.deletedAt) !== Boolean(right.deletedAt)) {
        const timeOrder = operationTime(right) - operationTime(left);
        if (Math.abs(timeOrder) > 30_000) return timeOrder > 0 ? right : left;
        if (revisionOrder !== 0) return revisionOrder > 0 ? right : left;
        return left.deletedAt ? right : left;
    }
    const order = revisionOrder
        || clamped(right.updatedAt) - clamped(left.updatedAt)
        || (right.revBy ?? '').localeCompare(left.revBy ?? '');
    return order > 0 ? right : left;
};

beforeAll(() => { setLogger(() => undefined); });
afterAll(() => { setLogger(consoleLogger); });

describe.each(KINDS)('two copies of one row in %s', (kind) => {
    it.each([
        ['the later edit stays live and takes the higher revision of the delete',
            trash(0, 9, 'a'), live(60, 3, 'b'), { state: 'live', text: 'text of b', rev: 9, seconds: 60, revBy: '!0000000000000003:device-b' }],
        ['the later delete stays in Trash and keeps the text with more changes',
            live(0, 9, 'a'), trash(60, 3, 'b'), { state: 'trash', text: 'text of a', rev: 9, seconds: 60, revBy: 'device-a' }],
        ['two live copies keep the text with more changes and the later time',
            live(0, 9, 'a'), live(60, 3, 'b'), { state: 'live', text: 'text of a', rev: 9, seconds: 60, revBy: 'device-a' }],
        ['two copies in Trash keep the text with more changes and the later delete',
            trash(0, 9, 'a'), trash(60, 3, 'b'), { state: 'trash', text: 'text of a', rev: 9, seconds: 60, revBy: 'device-a' }],
        ['changes at almost the same time follow the higher revision',
            live(0, 9, 'a'), trash(20, 3, 'b'), { state: 'live', text: 'text of a', rev: 9, seconds: 0, revBy: 'device-a' }],
    ] as const)('%s', (_name, left, right, expected) => {
        for (const merged of [
            merge(kind, rowOf(kind, left), rowOf(kind, right)),
            merge(kind, rowOf(kind, right), rowOf(kind, left)),
        ]) {
            expect({
                state: stateOf(merged), text: textOf(merged), rev: merged.rev, revBy: merged.revBy,
                seconds: (Date.parse(merged.updatedAt) - START) / 1000,
            }).toEqual(expected);
            if (merged.deletedAt) expect(merged.deletedAt).toBe(merged.updatedAt);
        }
    });

    it('gives three copies the same state and revision in every order, and a second merge changes nothing', () => {
        const canPurge = kind === 'tasks' || kind === 'projects';
        const states: readonly State[] = canPurge ? ['live', 'trash', 'purged'] : ['live', 'trash'];
        const asStored = (row: Row): Row => merge(kind, row, row);
        const copies = (seconds: number, writer: string): Row[] => states.flatMap((state) => (
            [1, 2, 4].map((rev) => asStored(rowOf(kind, { state, seconds, rev, writer })))
        ));
        const mergedPair = new Map<string, Row>();
        const pair = (left: Row, right: Row): Row => {
            const name = JSON.stringify([left, right]);
            const known = mergedPair.get(name) ?? merge(kind, left, right);
            mergedPair.set(name, known);
            return known;
        };
        for (const first of copies(0, 'a')) for (const second of copies(100, 'b')) {
            const both = pair(first, second);
            expect(pair(second, first)).toEqual(both);
            expect(both.rev).toBe(Math.max(first.rev ?? 0, second.rev ?? 0));
            for (const source of [first, second, both]) {
                expect(pair(both, source)).toEqual(both);
                expect(pair(source, both)).toEqual(both);
                expect(wholeRowPickedByRelease141(source, both, HOUR)).toEqual(both);
                expect(wholeRowPickedByRelease141(both, source, HOUR)).toEqual(both);
            }
            for (const third of copies(200, 'c')) {
                const orders = [
                    pair(both, third), pair(first, pair(second, third)), pair(pair(first, third), second),
                ].map((row) => ({ state: stateOf(row), rev: row.rev }));
                expect(orders).toEqual([orders[0], orders[0], orders[0]]);
            }
        }
    }, 60_000);

    it('compares two times that are both far ahead as they were written', () => {
        const firstDelete = rowOf(kind, trash(DAY, 9, 'a'));
        const laterEdit = rowOf(kind, live(DAY + 60, 3, 'b'));
        expect(stateOf(merge(kind, firstDelete, laterEdit))).toBe('live');
        expect(stateOf(merge(kind, laterEdit, firstDelete))).toBe('live');
    });

    it('does not take a time from the losing copy that is later than the merge', () => {
        const merged = merge(kind, rowOf(kind, live(0, 9, 'a')), rowOf(kind, live(DAY, 3, 'b')));
        expect({ text: textOf(merged), updatedAt: merged.updatedAt }).toEqual({ text: 'text of a', updatedAt: at(HOUR) });
        const deletedAfterwards = {
            ...merged, rev: 10, revBy: 'device-c', updatedAt: at(HOUR + 60), deletedAt: at(HOUR + 60),
        };
        expect(stateOf(merge(kind, merged, deletedAfterwards, HOUR + 120))).toBe('trash');
    });
});

describe('a merged row in special cases', () => {
    it('keeps a purged task purged and empty, with the highest revision', () => {
        const merged = merge('tasks', rowOf('tasks', live(0, 9, 'a')), rowOf('tasks', purged(60, 3, 'b')));
        expect({ state: stateOf(merged), text: textOf(merged), rev: merged.rev }).toEqual({ state: 'purged', text: '(deleted)', rev: 9 });
    });

    it('keeps the backup mark on a restored row that takes a higher revision', () => {
        const restored = { ...rowOf('tasks', live(5, 8, 'b')), revBy: 'backup-restore' };
        const merged = merge('tasks', rowOf('tasks', trash(0, 9, 'a')), restored);
        expect({ state: stateOf(merged), rev: merged.rev, revBy: merged.revBy }).toEqual({ state: 'live', rev: 9, revBy: 'backup-restore' });
    });

    it('leaves rows without any revision to the time rule', () => {
        const withoutRevision = (copy: Copy): Row => ({ ...rowOf('tasks', copy), rev: undefined, revBy: undefined });
        const merged = merge('tasks', withoutRevision(trash(0, 1, 'a')), withoutRevision(live(HOUR / 2, 1, 'b')));
        expect({ state: stateOf(merged), rev: merged.rev, revBy: merged.revBy }).toEqual({ state: 'live', rev: 0, revBy: undefined });
    });

    it('lets a section with a newer text come back when its archived project is opened again', () => {
        const project = {
            id: 'project', title: 'Project', status: 'active', color: '#6B7280', order: 0, tagIds: [],
            rev: 1, revBy: 'device-a', createdAt: CREATED_AT, updatedAt: CREATED_AT,
        };
        const archived = {
            ...documentOf('sections', {
                ...rowOf('sections', trash(HOUR, 2, 'a')), projectArchivedAt: at(HOUR),
            } as Row),
            projects: [{ ...project, status: 'archived', rev: 2, updatedAt: at(HOUR), archivedAt: at(HOUR) }],
        } as AppData;
        const edited = { ...documentOf('sections', rowOf('sections', live(60, 3, 'b'))), projects: [project] } as AppData;
        for (const [local, incoming] of [[archived, edited], [edited, archived]]) {
            const section = mergeAppData(local, incoming, { nowIso: at(2 * HOUR) }).sections[0];
            expect(section.title).toBe('text of b');
            expect(isRestorableProjectArchiveSection(section)).toBe(true);
        }
    });

    it('does not raise the revision of a repaired row again after it took a higher revision', () => {
        const orphan = (copy: Copy, revBy: string): AppData => ({
            tasks: [{ ...rowOf('tasks', copy), revBy, projectId: 'missing' }],
            projects: [], sections: [], areas: [], people: [], settings: {},
        }) as unknown as AppData;
        const first = mergeAppData(orphan(trash(0, 9, 'a'), 'device-a'), orphan(live(60, 3, 'b'), 'sync-repair'), { nowIso: at(HOUR) });
        expect(first.tasks[0]).toMatchObject({ rev: 9, revBy: 'sync-repair', projectId: undefined });
        const second = mergeAppData(first, first, { nowIso: at(HOUR + 60) });
        expect(second.tasks).toEqual(first.tasks);
        expect(mergeAppData(second, first, { nowIso: at(HOUR + 120) }).tasks).toEqual(first.tasks);
    });
});
