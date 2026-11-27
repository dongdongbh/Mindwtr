import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { openScreenHost } from '../../../packages/core/src/screen-parity.replay';
import { createCompactLinkTitle } from '../../../packages/core/src/attachment-link-utils';
import { flushPendingSave, resetForTests, useTaskStore } from '../../../packages/core/src/store';
import type { Task } from '../../../packages/core/src/types';

const entry = readFileSync(new URL('./host-entry.ts', import.meta.url), 'utf8');
const start = entry.indexOf('    iosLinkTitleWrite(json: string): string {');
const end = entry.indexOf('    iosProjectRepeatWrite(json: string): string {', start);
if (start < 0 || end < 0) throw new Error('iOS link title bridge unavailable');
const source = new Bun.Transpiler({ loader: 'ts' }).transformSync(`globalThis.port = {${entry.slice(start, end)}};`);
const at = '2026-11-01T00:00:00.000Z';
const url = 'https://news.mindwtr.app/story';
const requestId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const captured = (extra: Partial<Task> = {}): Task => ({
    id: 't1', title: url, status: 'inbox', contexts: [], tags: [], createdAt: at, updatedAt: at,
    attachments: [{ id: 'a1', kind: 'link', title: createCompactLinkTitle(url), uri: url, createdAt: at, updatedAt: at }], ...extra,
});
const html = '<html><head><title>  Morning &amp; News </title></head><body>x</body></html>';

afterEach(async () => { await flushPendingSave(); resetForTests(); });

const fixture = async (tasks: Task[], settings: Record<string, unknown> = {}, ready = true) => {
    const contract = await openScreenHost({ data: { tasks, settings }, record: {}, log: [] });
    const state = {
        contract,
        iosPersonalStorageReadiness: () => { if (!ready) throw new Error('NOT_READY: personal storage'); },
        unwrap: (reply: { ok: boolean; value?: unknown; error?: { code: string; message: string } }) => {
            if (!reply.ok) throw new Error(`${reply.error!.code}: ${reply.error!.message}`);
            return reply.value;
        },
        submit: (work: () => Promise<unknown>) => work(),
        port: undefined as unknown as { iosLinkTitleWrite(json: unknown): Promise<unknown>; iosLinkTitleSetting(json: unknown): Promise<unknown> },
    };
    vm.runInNewContext(source, state);
    return { contract, port: state.port };
};
const target = (contract: Awaited<ReturnType<typeof fixture>>['contract'], text = url) => {
    const reply = contract.getLinkTitleTarget({ kind: 'capture', taskId: 't1', text });
    if (!reply.ok) throw new Error(reply.error.code);
    return reply.value.target;
};

describe('iOS link title bridge', () => {
    it('names a captured bare link from its page title through the shared write', async () => {
        const { contract, port } = await fixture([captured()]);
        const shown = target(contract);
        expect(shown?.url).toBe(url);
        expect(await port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown!.change, html }))).toEqual({ applied: true });
        const task = useTaskStore.getState()._tasksById.get('t1');
        expect(task?.title).toBe('Morning & News');
        expect(task?.attachments?.[0]).toMatchObject({ title: 'Morning & News', uri: url });
        expect(await port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown!.change, html }))).toEqual({ applied: true });
    });

    it('offers no lookup when the setting is off, the text is not a bare public link, or the task changed', async () => {
        expect(target((await fixture([captured()], { fetchLinkTitles: false })).contract)).toBeNull();
        resetForTests();
        const local = 'http://127.0.0.1:8080/page';
        expect(target((await fixture([captured({ title: local, attachments: [{ id: 'a1', kind: 'link', title: local, uri: local, createdAt: at, updatedAt: at }] })])).contract, local)).toBeNull();
        resetForTests();
        expect(target((await fixture([captured()])).contract, `${url} today`)).toBeNull();
        resetForTests();
        const { contract, port } = await fixture([captured()]);
        const shown = target(contract)!;
        await useTaskStore.getState().updateTask('t1', { title: 'Renamed by hand' });
        expect(await port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html }))).toEqual({ applied: false });
        expect(useTaskStore.getState()._tasksById.get('t1')?.title).toBe('Renamed by hand');
    });

    it('names a bare link added in the editor without touching the task title', async () => {
        const later = '2026-11-02T00:00:00.000Z';
        const added = { id: 'a2', kind: 'link' as const, title: createCompactLinkTitle(url), uri: url, createdAt: later, updatedAt: later };
        const edited = { id: 'a3', kind: 'link' as const, title: 'My label', uri: url, createdAt: later, updatedAt: later };
        const { contract, port } = await fixture([captured({ title: 'Read later', attachments: [added, edited] })]);
        const linkTarget = (attachmentId: string) => {
            const reply = contract.getLinkTitleTarget({ kind: 'attachment', taskId: 't1', attachmentId });
            if (!reply.ok) throw new Error(reply.error.code);
            return reply.value.target;
        };
        expect(linkTarget('a3')).toBeNull();
        expect(linkTarget('missing')).toBeNull();
        const shown = linkTarget('a2')!;
        expect(shown).toEqual({ url, change: { kind: 'attachment', id: 't1',
            attachment: { id: 'a2', title: added.title, uri: url, updatedAt: later } } });
        expect(await port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html }))).toEqual({ applied: true });
        const task = useTaskStore.getState()._tasksById.get('t1');
        expect(task?.title).toBe('Read later');
        expect(task?.attachments?.find((row) => row.id === 'a2')?.title).toBe('Morning & News');
        expect(task?.attachments?.find((row) => row.id === 'a3')?.title).toBe('My label');
        expect(linkTarget('a2')).toBeNull();
        expect(contract.getLinkTitleTarget({ kind: 'attachment', taskId: 't1', attachmentId: 'a2', text: url } as never).ok).toBe(false);
        await expect(port.iosLinkTitleWrite(JSON.stringify({ requestId: '2f8fad5b-d9cb-469f-a165-70867728950e',
            change: { ...shown.change, uri: url }, html }))).rejects.toThrow('INVALID_INPUT');
    });

    it('turns the lookup off and on through the shared General setting', async () => {
        const { contract, port } = await fixture([captured()]);
        const general = () => {
            const reply = contract.getGeneralSettings({ fetchLinkTitlesRow: true });
            if (!reply.ok) throw new Error(reply.error.code);
            return reply.value.privacy.fetchLinkTitles;
        };
        expect(general()).toMatchObject({ label: 'Look up page titles', value: true, edit: { type: 'fetchLinkTitles', value: false } });
        expect(await port.iosLinkTitleSetting(JSON.stringify({ requestId, value: false }))).toMatchObject({ changed: true });
        expect(useTaskStore.getState().settings.fetchLinkTitles).toBe(false);
        expect(general().value).toBe(false);
        expect(target(contract)).toBeNull();
        expect(await port.iosLinkTitleSetting(JSON.stringify({ requestId: '1f8fad5b-d9cb-469f-a165-70867728950e', value: true })))
            .toMatchObject({ changed: true });
        expect(target(contract)?.url).toBe(url);
        await expect(port.iosLinkTitleSetting(JSON.stringify({ requestId, value: 'no' }))).rejects.toThrow('INVALID_INPUT');
        await expect(port.iosLinkTitleSetting(JSON.stringify({ requestId, value: true, type: 'theme' }))).rejects.toThrow('INVALID_INPUT');
    });

    it('refuses malformed or unready requests and writes nothing for a page without a title', async () => {
        const { contract, port } = await fixture([captured()]);
        const shown = target(contract)!;
        expect(await port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html: '<p>none</p>' }))).toEqual({ applied: false });
        await expect(port.iosLinkTitleWrite(JSON.stringify({ requestId: 'nope', change: shown.change, html }))).rejects.toThrow('INVALID_INPUT');
        await expect(port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html, extra: 1 }))).rejects.toThrow('INVALID_INPUT');
        await expect(port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html: 'x'.repeat(128 * 1024 + 1) })))
            .rejects.toThrow('INVALID_INPUT');
        const unready = await fixture([captured()], {}, false);
        await expect(unready.port.iosLinkTitleWrite(JSON.stringify({ requestId, change: shown.change, html }))).rejects.toThrow('NOT_READY');
        expect(useTaskStore.getState()._tasksById.get('t1')?.title).toBe(url);
    });
});
