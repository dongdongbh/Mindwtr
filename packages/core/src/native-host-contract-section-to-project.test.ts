import { afterEach, describe, expect, it } from 'vitest';
import { createNativeHostContract } from './native-host-contract';
import { revisionOf } from './native-request-receipts';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppData, Project, Section, Task } from './types';

const at = '2026-12-06T12:00:00.000Z';
const project = (id: string, extra: Partial<Project> = {}): Project => ({
    id, title: id === 'p' ? 'Home' : id, status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: at, updatedAt: at, ...extra,
});
const section = (id: string, extra: Partial<Section> = {}): Section => ({
    id, projectId: 'p', title: 'Kitchen', order: 0, description: 'Measure first', createdAt: at, updatedAt: at, ...extra,
});
const task = (id: string, order: number): Task => ({
    id, title: id, status: 'next', projectId: 'p', sectionId: 's', order, orderNum: order, tags: [], contexts: [], createdAt: at, updatedAt: at,
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function open() {
    await flushPendingSave(); resetForTests();
    let data: AppData = { tasks: [task('t2', 2), task('t1', 1)], projects: [project('p', { areaId: 'a' })], sections: [section('s')],
        areas: [{ id: 'a', name: 'House', order: 0, color: '#10b981', createdAt: at, updatedAt: at }], people: [], settings: { deviceId: 'device' } };
    setStorageAdapter({ getData: async () => data, saveData: async (next) => { data = structuredClone(next); } });
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [], settings: {},
        error: null, persistenceFailure: null, isLoading: false, editLockCount: 0, lastDataChangeAt: 0 } as never);
    const host = createNativeHostContract();
    expect(await host.activate({ writeSafetyReady: true })).toEqual({ ok: true, value: null });
    return { host, data: () => data };
}

afterEach(async () => { await flushPendingSave(); resetForTests(); });

describe('section to project on Android (#1288)', () => {
    it('converts once with an Undo toast, replays as unchanged, and the Undo puts the section back', async () => {
        const { host, data } = await open();
        const convert = { requestId: uuid(1), projectId: 'p', kind: 'sectionToProject', sectionId: 's' } as never;
        expect(await host.runProjectEdit(convert)).toMatchObject({ ok: true, value: { kind: 'sectionToProject', outcome: 'saved',
            reply: { projectId: uuid(1), sectionId: 's', message: 'Made "Kitchen" a project (2 tasks)', undoLabel: 'Undo' } } });
        expect(data().projects.find((row) => row.id === uuid(1))).toMatchObject({ title: 'Kitchen', supportNotes: 'Measure first', areaId: 'a' });
        expect(data().sections.find((row) => row.id === 's')?.deletedAt).toEqual(expect.any(String));
        expect(data().tasks.map((row) => [row.id, row.projectId, row.order])).toEqual([['t2', uuid(1), 1], ['t1', uuid(1), 0]]);
        expect(await host.runProjectEdit(convert)).toMatchObject({ ok: true, value: { outcome: 'unchanged', reply: { projectId: uuid(1) } } });

        const undo = { requestId: uuid(2), projectId: 'p', kind: 'sectionToProjectUndo', sectionId: 's', convertRequestId: uuid(1) } as never;
        expect(await host.runProjectEdit(undo)).toMatchObject({ ok: true, value: { kind: 'sectionToProjectUndo', outcome: 'saved' } });
        expect(data().sections.find((row) => row.id === 's')?.deletedAt).toBeUndefined();
        expect(data().projects.find((row) => row.id === uuid(1))?.deletedAt).toEqual(expect.any(String));
        expect(data().tasks.map((row) => [row.id, row.projectId, row.sectionId])).toEqual([['t2', 'p', 's'], ['t1', 'p', 's']]);
        expect(await host.runProjectEdit(undo)).toMatchObject({ ok: true, value: { outcome: 'unchanged' } });
    });

    it('refuses a section from another project and a non-UUID request', async () => {
        const { host } = await open();
        expect(await host.runProjectEdit({ requestId: uuid(3), projectId: 'other', kind: 'sectionToProject', sectionId: 's' } as never))
            .toMatchObject({ ok: false });
        expect(await host.runProjectEdit({ requestId: 'r', projectId: 'p', kind: 'sectionToProject', sectionId: 's' } as never))
            .toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });
});

describe('section to project on iOS (#1288)', () => {
    it('prepares a journal envelope that validates, commits, and undoes', async () => {
        const { host, data } = await open();
        const source = useTaskStore.getState()._projectsById.get('p')!;
        const request = { requestId: uuid(10), projectId: 'p', projectRevision: revisionOf(source), sectionId: 's' };
        const prepared = host.prepareSectionToProject(request);
        if (!prepared.ok) throw new Error(prepared.error.message);
        const envelope = { request, prepared: prepared.value.prepared };
        const result = { projectId: uuid(10), sectionId: 's', sourceProjectId: 'p', message: 'Made "Kitchen" a project (2 tasks)', undoLabel: 'Undo' };
        expect(host.validatePreparedSectionToProject(JSON.parse(JSON.stringify(envelope)))).toEqual({ ok: true, value: result });
        const tampered = JSON.parse(JSON.stringify(envelope));
        tampered.prepared.command.project.title = 'Other';
        expect(host.validatePreparedSectionToProject(tampered)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

        expect(await host.commitPreparedSectionToProject(envelope)).toEqual({ ok: true, value: result });
        expect(await host.commitPreparedSectionToProject(envelope)).toEqual({ ok: true, value: result });
        expect(data().projects.find((row) => row.id === uuid(10))?.title).toBe('Kitchen');

        const undoRequest = { requestId: uuid(11), convertRequestId: uuid(10) };
        const undo = host.prepareSectionToProjectUndo({ request: undoRequest, convert: envelope });
        if (!undo.ok) throw new Error(undo.error.message);
        const undoEnvelope = { request: undoRequest, prepared: undo.value.prepared };
        expect(host.validatePreparedSectionToProjectUndo(undoEnvelope)).toEqual({ ok: true, value: { id: 'p', sectionId: 's' } });
        expect(await host.commitPreparedSectionToProjectUndo(undoEnvelope)).toEqual({ ok: true, value: { id: 'p', sectionId: 's' } });
        expect(data().sections.find((row) => row.id === 's')?.deletedAt).toBeUndefined();
        expect(data().projects.find((row) => row.id === uuid(10))?.deletedAt).toEqual(expect.any(String));
    });

    it('refuses a stale project revision', async () => {
        const { host } = await open();
        expect(host.prepareSectionToProject({ requestId: uuid(12), projectId: 'p', projectRevision: '0::old', sectionId: 's' }))
            .toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    });
});
