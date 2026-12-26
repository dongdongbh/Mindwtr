import { afterEach, describe, expect, it } from 'vitest';
import { revisionOf } from './native-request-receipts';
import { openSqliteHost, value } from './screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from './store';
import type { AppData } from './types';

const at = '2026-12-06T12:00:00.000Z';
const stamp = { createdAt: at, updatedAt: at, rev: 1, revBy: 'device' };
const library = (): AppData => ({
    tasks: ['paint', 'sand'].map((id, order) => ({ id, title: id, status: 'next', projectId: 'home', sectionId: 'kitchen',
        order, orderNum: order, tags: [], contexts: [], ...stamp })),
    projects: ['home', 'cabin'].map((id, order) => ({ id, title: id, status: 'active', color: '#94a3b8', order, tagIds: [], ...stamp })),
    sections: [{ id: 'kitchen', projectId: 'home', title: 'Kitchen', order: 0, ...stamp }],
    areas: [], people: [], settings: { deviceId: 'device' },
});
const copy = <T,>(entry: T): T => JSON.parse(JSON.stringify(entry)) as T;
const taskPlaces = () => useTaskStore.getState()._allTasks.map(({ id, projectId, sectionId }) => [id, projectId, sectionId]).sort();

afterEach(async () => { await flushPendingSave(); resetForTests(); });

describe('section move to another project on iOS', () => {
    it('prepares journals for the move and its Undo that validate, commit and refuse a changed plan', async () => {
        const sqlite = await openSqliteHost(library(), undefined, {}, { rejectConcurrentWrites: true });
        try {
            const { host } = sqlite;
            const { _projectsById, _allSections } = useTaskStore.getState();
            const before = taskPlaces();
            const request = { requestId: '00000000-0000-4000-8000-000000000001', projectId: 'home',
                projectRevision: revisionOf(_projectsById.get('home')!), sectionId: 'kitchen', sectionRevision: revisionOf(_allSections[0]),
                destinationProjectId: 'cabin', destinationRevision: revisionOf(_projectsById.get('cabin')!) };
            const move = copy({ request, prepared: value(host.prepareSectionMoveToProjectConversion(request)).prepared });
            const result = value(host.validatePreparedSectionMoveToProject(copy(move)));
            expect(result).toMatchObject({ sectionId: 'kitchen', sourceProjectId: 'home', destinationProjectId: 'cabin' });
            const changed = copy(move);
            changed.prepared.command.destination.title = 'Other';
            changed.prepared.command.section.after.title = 'Other';
            expect(host.validatePreparedSectionMoveToProject(changed)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
            expect(value(await host.commitPreparedSectionMoveToProject(copy(move)))).toEqual(result);
            expect(taskPlaces()).toEqual([['paint', 'cabin', 'kitchen'], ['sand', 'cabin', 'kitchen']]);

            const undoRequest = { requestId: '00000000-0000-4000-8000-000000000002', moveRequestId: request.requestId };
            const undo = copy({ request: undoRequest,
                prepared: value(host.prepareSectionMoveToProjectUndo({ request: undoRequest, move })).prepared });
            expect(value(host.validatePreparedSectionMoveToProjectUndo(copy(undo)))).toEqual({ id: 'home', sectionId: 'kitchen' });
            expect(value(await host.commitPreparedSectionMoveToProjectUndo(copy(undo)))).toEqual({ id: 'home', sectionId: 'kitchen' });
            expect(taskPlaces()).toEqual(before);
        } finally { await sqlite.close(); }
    });
});
