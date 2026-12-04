import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { openScreenHost } from '../../../packages/core/src/screen-parity.replay';
import { flushPendingSave, resetForTests, useTaskStore } from '../../../packages/core/src/store';
import type { Project, Task } from '../../../packages/core/src/types';

const entry = readFileSync(new URL('./host-entry.ts', import.meta.url), 'utf8');
const start = entry.indexOf('    iosProjectRepeatWrite(json: string): string {');
const end = entry.indexOf('    iosSiriReminderSnapshot(preferredId: string): string {', start);
if (start < 0 || end < 0) throw new Error('iOS project repeat bridge unavailable');
const source = new Bun.Transpiler({ loader: 'ts' }).transformSync(`globalThis.port = {${entry.slice(start, end)}};`);
const at = '2026-11-01T00:00:00.000Z';
const requestId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const project = (id: string, extra: Partial<Project> = {}): Project => ({
    id, title: 'Quarterly taxes', status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: at, updatedAt: at, ...extra,
});
const task = (extra: Partial<Task> = {}): Task => ({
    id: 't1', title: 'Gather receipts', status: 'next', projectId: 'p1', contexts: [], tags: [], createdAt: at, updatedAt: at, ...extra,
});

afterEach(async () => { await flushPendingSave(); resetForTests(); });

const fixture = async (projects: Project[], tasks: Task[] = [], ready = true) => {
    const contract = await openScreenHost({ data: { projects, tasks }, record: {}, log: [] });
    const state = {
        contract,
        iosPersonalStorageReadiness: () => { if (!ready) throw new Error('NOT_READY: This change requires current personal storage'); },
        unwrap: (reply: { ok: boolean; value?: unknown; error?: { code: string; message: string } }) => {
            if (!reply.ok) throw new Error(`${reply.error!.code}: ${reply.error!.message}`);
            return reply.value;
        },
        submit: (work: () => Promise<unknown>) => work(),
        port: undefined as unknown as { iosProjectRepeatWrite(json: unknown): Promise<unknown> },
    };
    vm.runInNewContext(source, state);
    return state.port;
};
const write = (count: number | null, unit: string | null) => JSON.stringify({ requestId, projectId: 'p1', count, unit });

describe('iOS project repeat write bridge', () => {
    it('saves through the shared Project details repeat edit and clears it again', async () => {
        const port = await fixture([project('p1')]);
        expect(await port.iosProjectRepeatWrite(write(2, 'week'))).toEqual({ id: 'p1', kind: 'repeat', outcome: 'saved', reply: {} });
        expect(useTaskStore.getState()._projectsById.get('p1')).toMatchObject({ repeatAfterCount: 2, repeatAfterUnit: 'week' });
        expect(await port.iosProjectRepeatWrite(JSON.stringify({ requestId: '1f8fad5b-d9cb-469f-a165-70867728950e', projectId: 'p1', count: null, unit: null })))
            .toMatchObject({ outcome: 'saved' });
        expect(useTaskStore.getState()._projectsById.get('p1')?.repeatAfterCount).toBeUndefined();
    });

    it('reports the task-recurrence conflict and refuses malformed or unready requests', async () => {
        const port = await fixture([project('p1')], [task({ recurrence: { rule: 'daily' } })]);
        await expect(port.iosProjectRepeatWrite(write(2, 'week'))).rejects.toThrow('PROJECT_REPEAT_TASK_RECURRENCE');
        await expect(port.iosProjectRepeatWrite(write(1201, 'week'))).rejects.toThrow('INVALID_INPUT');
        await expect(port.iosProjectRepeatWrite(JSON.stringify({ requestId, projectId: 'p1', count: 2, unit: 'week', kind: 'title' })))
            .rejects.toThrow('INVALID_INPUT');
        const unready = await fixture([project('p1')], [], false);
        await expect(unready.iosProjectRepeatWrite(write(2, 'week'))).rejects.toThrow('NOT_READY: This change requires current personal storage');
        expect(useTaskStore.getState()._projectsById.get('p1')?.repeatAfterCount).toBeUndefined();
    });
});
