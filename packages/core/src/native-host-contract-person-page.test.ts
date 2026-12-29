import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeHostContract, type NativeHostResult } from './native-host-contract';
import type { NativePersonPageItem } from './native-host-contract-person-page';
import { noopStorage } from './storage';
import { flushPendingSave, resetForTests, setStorageAdapter } from './store';
import type { AppSettings, Person, Task } from './types';

const NOW = '2026-12-29T12:00:00.000Z';

const task = (id: string, extra: Partial<Task>): Task => ({
    id, title: `Title ${id}`, status: 'next', tags: [], contexts: [], assignedTo: 'Ana',
    createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z', ...extra,
});

const TASKS = [
    task('waits-short', { status: 'waiting', waitingSince: '2026-12-27T09:00:00.000Z' }),
    task('waits-long', { status: 'waiting', waitingSince: '2026-12-17T09:00:00.000Z', startTime: '2027-02-01' }),
    task('topic-a', {}),
    task('topic-b', { status: 'inbox' }),
    task('topic-c', { assignedTo: undefined, contexts: ['@ana'] }),
    task('someday', { status: 'someday' }),
    task('starts-later', { startTime: '2027-01-15' }),
    task('of-bo', { assignedTo: 'Bo' }),
    task('of-bo-about-dee', { status: 'waiting', assignedTo: 'Bo', contexts: ['@Dee'] }),
    task('done', { status: 'done', completedAt: '2026-12-20T09:00:00.000Z' }),
];

const PEOPLE = ['Ana', 'Bo'].map((name): Person => ({ id: `person-${name}`, name, createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' }));

describe('native host contract: the page of a person', () => {
    const originalTz = process.env.TZ;
    beforeAll(() => { process.env.TZ = 'UTC'; });
    afterAll(() => {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
    });
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(NOW));
    });
    afterEach(async () => {
        vi.useRealTimers();
        await flushPendingSave();
        resetForTests();
    });

    const openHost = async (settings: AppSettings = {}) => {
        setStorageAdapter({ ...noopStorage, getData: async () => ({ tasks: TASKS, projects: [], sections: [], areas: [], people: PEOPLE, settings }) });
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        return host;
    };
    const value = <T,>(result: NativeHostResult<T>): T => {
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.value;
    };
    const names = (items: NativePersonPageItem[]) => items.map((item) => (item.type === 'task' ? item.row.id : `${item.type}:${item.id}`));
    const first = { person: ' ana ', offset: 0, limit: 100 };

    it('leaves the name of the person out of the rows, but shows another person who has the task', async () => {
        const host = await openHost();
        const assigned = (person: string) => value(host.getPersonPage({ ...first, person })).items.flatMap((item) => (item.type === 'task'
            ? item.row.meta.parts.filter((part) => part.kind === 'assignedTo').map((part) => part.text) : []));

        expect(assigned('ana')).toEqual([]);
        expect(assigned('Dee')).toEqual(['Bo']);
    });

    it('lists what the person owes, the topics, and Later closed with its count', async () => {
        const host = await openHost();
        const view = value(host.getPersonPage(first));

        expect(view.person).toBe('ana');
        expect(names(view.items)).toEqual([
            'section:waiting', 'waits-long', 'waits-short', 'section:discuss', 'topic-a', 'topic-b', 'topic-c', 'section:later',
        ]);
        expect(view.total).toBe(view.items.length);
        expect(view.items.filter((item) => item.type === 'section')).toMatchObject([
            { title: 'Waiting For', count: 2, collapsible: false, collapsed: false },
            { title: 'To discuss', count: 3, collapsible: false, collapsed: false },
            { title: 'Later', count: 2, collapsible: true, collapsed: true },
        ]);
        expect(view.allTasks).toMatchObject({ label: 'All tasks', query: 'person:"ana"', filters: { includeCompleted: true } });
        const found = value(await host.searchTasks({ query: view.allTasks.query, filters: view.allTasks.filters, limit: 50 }));
        expect(found.tasks.map((row) => row.id)).toEqual(expect.arrayContaining(['done', 'someday', 'topic-c', 'waits-long']));

        const open = value(host.getPersonPage({ ...first, laterOpen: true }));
        expect(names(open.items).slice(-3)).toEqual(['section:later', 'starts-later', 'someday']);
        expect(open.items.at(-3)).toMatchObject({ collapsed: false });
    });

    it('says in words what is empty and leaves an empty Later out', async () => {
        const view = value((await openHost()).getPersonPage({ ...first, person: 'Cleo' }));
        expect(view.items).toEqual([
            { type: 'section', id: 'waiting', title: 'Waiting For', count: 0, muted: false, collapsible: false, collapsed: false },
            { type: 'empty', id: 'waiting', message: 'Nothing you are waiting for.' },
            { type: 'section', id: 'discuss', title: 'To discuss', count: 0, muted: false, collapsible: false, collapsed: false },
            { type: 'empty', id: 'discuss', message: 'No next actions or Inbox items.' },
        ]);
        expect(view.reorder).toBeNull();
    });

    it('keeps the topics in the saved order, also one that the desktop app saved, with new topics last', async () => {
        const host = await openHost();
        const order = '{"bo":["of-bo"],"ana":["topic-b","gone","topic-a"]}';
        expect(names(value(host.getPersonPage({ ...first, order })).items).slice(4, 7)).toEqual(['topic-b', 'topic-a', 'topic-c']);
        expect(names(value(host.getPersonPage({ ...first, order: '{broken' })).items).slice(4, 7)).toEqual(['topic-a', 'topic-b', 'topic-c']);

        const moved = value(host.getPersonPageOrder({ person: 'Ana', order, move: { taskId: 'topic-c', after: null } }));
        expect(moved.items.map((item) => item.row)).toMatchObject([{ id: 'topic-c' }, { id: 'topic-b', title: 'Title topic-b', status: 'inbox' }, { id: 'topic-a' }]);
        expect(JSON.parse(moved.order!)).toEqual({ bo: ['of-bo'], ana: ['topic-c', 'topic-b', 'topic-a'] });
        expect(value(host.getPersonPageOrder({ person: 'Ana', order: moved.order, move: { taskId: 'topic-c', after: 'topic-b' } })).items
            .map((item) => item.row.id)).toEqual(['topic-b', 'topic-c', 'topic-a']);
        expect(value(host.getPersonPageOrder({ person: 'Ana', order: null })).order).toBeNull();
    });

    it('refuses a move of a topic that left the list', async () => {
        const host = await openHost();
        for (const move of [{ taskId: 'done', after: null }, { taskId: 'topic-a', after: 'of-bo' }]) {
            expect(host.getPersonPageOrder({ person: 'Ana', move })).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        }
        expect(host.getPersonPageOrder({ person: 'Ana', move: { taskId: 'topic-a', after: 'topic-a' } }))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('pages through the sections and refuses a page of an older list', async () => {
        const host = await openHost();
        const start = value(host.getPersonPage({ ...first, limit: 3 }));
        const next = value(host.getPersonPage({ ...first, offset: 3, limit: 3, revision: start.revision }));
        expect(names([...start.items, ...next.items])).toEqual(names(value(host.getPersonPage(first)).items).slice(0, 6));
        for (const changed of [{ laterOpen: true }, { order: '{"ana":["topic-c"]}' }, { person: 'Bo' }]) {
            expect(host.getPersonPage({ ...first, ...changed, offset: 3, limit: 3, revision: start.revision }))
                .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
        }
        for (const wrong of [{ person: ' ' }, { limit: 101 }, { order: 4 as never }, { laterOpen: 'yes' as never }]) {
            expect(host.getPersonPage({ ...first, ...wrong })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        }
    });

    it('says since when a task waits, in the date format of the user, on the page and on Waiting For when asked', async () => {
        const host = await openHost({ dateFormat: 'yyyy-MM-dd' } as AppSettings);
        const parts = (row: { meta: { parts: { kind: string; text: string }[] } }) => row.meta.parts.filter((part) => part.kind === 'waitingSince').map((part) => part.text);
        const rows = value(host.getPersonPage(first)).items.flatMap((item) => (item.type === 'task' ? [item.row] : []));
        expect(rows.map(parts)).toEqual([['Waiting since 2026-12-17 · 12 days'], ['Waiting since 2026-12-27 · 2 days'], [], [], []]);

        const asked = value(host.getWaitingView({ person: 'Ana', personPage: true, offset: 0, limit: 100 }));
        expect(asked.rows.flatMap(parts)).toHaveLength(2);
        expect(asked.personPage).toEqual({ person: 'Ana', label: 'Open the page for Ana' });
        expect(value(host.getWaitingView({ personPage: true, offset: 0, limit: 100 })).personPage).toBeNull();

        const plain = value(host.getWaitingView({ person: 'Ana', offset: 0, limit: 100 }));
        expect(plain.rows.flatMap(parts)).toEqual([]);
        expect(plain).not.toHaveProperty('personPage');
    });
});
