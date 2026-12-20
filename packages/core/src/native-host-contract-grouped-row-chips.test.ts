import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadInboxViewFixture, seedInboxStore } from './inbox-view-model.replay';
import { createNativeHostContract } from './native-host-contract';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import type { TaskStatus } from './types';

type Part = { kind: string; text: string; overflowCount?: number };
type Item = { type: string; id?: string; groupId?: string | null; row?: { id: string; meta: { parts: Part[] } } };
type Result = { ok: true; value: { items: Item[] } } | { ok: false; error: { code: string; message: string } };

const fixture = loadInboxViewFixture();

describe('native host contract: grouped list rows drop the chip their group repeats (#1703)', () => {
    afterEach(async () => {
        vi.useRealTimers();
        await flushPendingSave();
        resetForTests();
    });

    const openHost = async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(fixture.now));
        await seedInboxStore(fixture, { name: 'features', settings: 'features', actions: [] }, []);
        const host = createNativeHostContract();
        expect(await host.setLanguage({ storedLanguage: 'en', systemLocale: null })).toMatchObject({ ok: true });
        expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
        const store = useTaskStore.getState();
        const area = await store.addArea('Chip Area');
        const project = await store.addProject('Chip Project', '#3b82f6');
        if (!area || !project) throw new Error('Expected an area and a project');
        const ids: Record<string, { tokens: string; area: string }> = {};
        for (const status of ['inbox', 'someday', 'reference', 'done', 'archived'] as TaskStatus[]) {
            const tokens = await useTaskStore.getState().addTask(`Chip tokens ${status}`, {
                status, projectId: project.id, contexts: ['@chipone', '@chiptwo'], tags: ['#chipone', '#chiptwo'],
            });
            const inArea = await useTaskStore.getState().addTask(`Chip area ${status}`, { status, areaId: area.id });
            if (!tokens.success || !inArea.success) throw new Error('Expected tasks');
            ids[status] = { tokens: tokens.id!, area: inArea.id! };
        }
        return { host, area, project, ids };
    };

    const rows = (result: Result, taskId: string) => {
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.value.items.filter((item) => item.type === 'task' && item.row?.id === taskId)
            .map((item) => ({ group: item.groupId ?? null, parts: item.row!.meta.parts.map(({ kind, text, overflowCount }) => ({ kind, text, overflowCount })) }));
    };
    const kinds = (parts: Part[], kind: string) => parts.filter((part) => part.kind === kind);

    it('keeps the section name on a row grouped under its project, and the full Project · Section chip otherwise', async () => {
        const { host, project } = await openHost();
        const section = await useTaskStore.getState().addSection(project.id, 'Phase 1');
        if (!section) throw new Error('Expected a section');
        const added = await useTaskStore.getState().addTask('Chip sectioned', { status: 'inbox', projectId: project.id, sectionId: section.id });
        if (!added.success) throw new Error('Expected a task');
        const projectChips = (groupBy: string) => rows(host.getInboxView({ groupBy, offset: 0, limit: 100 } as never) as Result, added.id!)
            .map((row) => kinds(row.parts, 'project').map((part) => part.text));
        expect(projectChips('none')).toEqual([[`${project.title} · Phase 1`]]);
        expect(projectChips('project')).toEqual([['Phase 1']]);
        expect(projectChips('area')).toEqual([[`${project.title} · Phase 1`]]);
    });

    it('drops the project, area, context and tag chip under that grouping in every grouped list, and keeps them ungrouped', async () => {
        const { host, area, project, ids } = await openHost();
        const read = (status: string, groupBy: string): Result => {
            const input = { groupBy, offset: 0, limit: 100 } as never;
            switch (status) {
                case 'inbox': return host.getInboxView(input) as Result;
                case 'someday': return host.getSomedayView(input) as Result;
                case 'reference': return host.getReferenceView(input) as Result;
                case 'done': return host.getDoneView(input) as Result;
                default: return host.getArchiveView(input) as Result;
            }
        };
        const groupings: Record<string, string[]> = {
            inbox: ['project', 'area', 'context', 'tag'],
            someday: ['project', 'area'],
            reference: ['project', 'area', 'context', 'tag'],
            done: ['project', 'area', 'context', 'tag'],
            archived: ['project', 'area', 'context', 'tag'],
        };
        for (const [status, axes] of Object.entries(groupings)) {
            const plain = rows(read(status, 'none'), ids[status].tokens);
            expect(plain, status).toHaveLength(1);
            expect(kinds(plain[0].parts, 'project'), status).toEqual([{ kind: 'project', text: project.title, overflowCount: undefined }]);
            if (status !== 'reference' && status !== 'archived') expect(kinds(plain[0].parts, 'context'), status).toEqual([{ kind: 'context', text: '@chipone', overflowCount: 1 }]);
            expect(kinds(rows(read(status, 'none'), ids[status].area)[0].parts, 'area'), status).toEqual([{ kind: 'area', text: area.name, overflowCount: undefined }]);

            for (const axis of axes) {
                if (axis === 'project') {
                    const grouped = rows(read(status, axis), ids[status].tokens);
                    expect(grouped.map((row) => kinds(row.parts, 'project')), `${status} ${axis}`).toEqual([[]]);
                }
                if (axis === 'area') {
                    const grouped = rows(read(status, axis), ids[status].area);
                    expect(grouped.map((row) => kinds(row.parts, 'area')), `${status} ${axis}`).toEqual([[]]);
                }
                if (axis === 'context' || axis === 'tag') {
                    const grouped = rows(read(status, axis), ids[status].tokens);
                    const prefix = axis === 'context' ? '@' : '#';
                    expect(grouped, `${status} ${axis}`).toHaveLength(2);
                    for (const row of grouped) {
                        const shown = kinds(row.parts, axis).map((part) => part.text);
                        expect(shown.join(' '), `${status} ${axis}`).not.toContain(row.group!.slice(axis.length + 1));
                        if (axis === 'tag' || (status !== 'reference' && status !== 'archived')) {
                            expect(shown, `${status} ${axis}`).toEqual([[`${prefix}chipone`, `${prefix}chiptwo`].find((token) => !row.group!.endsWith(token))]);
                        }
                    }
                }
            }
        }
    });
});
