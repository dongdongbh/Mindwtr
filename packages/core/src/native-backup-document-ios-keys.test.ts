import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { serializeBackupData } from './backup-transfer';
import { bytesToBase64 } from './base64-bytes';
import { prepareNativeBackupDocument, type NativeBackupDocumentPrepareInput } from './native-backup-document';
import type { NativeReceiptSqliteAdapter } from './native-request-receipts';
import type { AppData, Task } from './types';

const AT = '2026-10-04T12:00:00.000Z';
const task = (id: string): Task => ({ id, title: id, status: 'next', contexts: [], tags: [], createdAt: AT, updatedAt: AT, rev: 1 });
const library: AppData = { tasks: [task('kept')], projects: [], sections: [], areas: [], people: [], settings: { language: 'en' } };
const adapter = { getData: async () => structuredClone(library), libraryBytes: async () => 0 } as unknown as NativeReceiptSqliteAdapter;
const metadata = { fileName: 'owned.json', lastModified: Date.parse(AT), appVersion: '1.4.0' };
const backupText = serializeBackupData({ ...library, tasks: [task('kept'), task('new')] });
const inputs: NativeBackupDocumentPrepareInput[] = [
    ...(['merge', 'restore', 'replace'] as const).map((mode) => ({ requestId: '11111111-1111-4111-8111-111111111111', mode,
        snapshotName: 'data.2026-10-04T12-00-00.000.snapshot.json', text: backupText, metadata: { ...metadata } })),
    { requestId: '11111111-1111-4111-8111-111111111111', mode: 'csv', snapshotName: 'data.2026-10-04T12-00-00.000.snapshot.json',
        text: bytesToBase64(strToU8('Title\nImported')), metadata: { ...metadata, fileName: 'tasks.csv' } },
];
const PLAN_KEYS = ['version', 'requestId', 'mode', 'preparedAt', 'expectedCurrent', 'data', 'reply'];

describe('a backup prepare without admission keeps the key sets iOS CoreModel and CoreHost accept', () => {
    it.each(inputs.map((input) => [input.mode, input] as const))('%s returns no undo, undoLibraryBytes or maxLibraryBytes', async (_mode, input) => {
        const prepared = await prepareNativeBackupDocument(adapter, structuredClone(input));
        expect(Object.keys(prepared).sort()).toEqual(['planJSON', 'recoveryJSON']);
        const plan = JSON.parse(prepared.planJSON) as Record<string, unknown>;
        expect(Object.keys(plan).sort()).toEqual([...PLAN_KEYS].sort());
        expect(plan.reply).not.toHaveProperty('undo');
    });

    it('these keys appear only once admission is sent', async () => {
        const [merge, restore] = inputs;
        const tight = await prepareNativeBackupDocument(adapter, { ...structuredClone(merge), admission: { sourceBytes: 1, maxTransferBytes: 10 } });
        expect(tight.undo).toBe(false);
        expect(JSON.parse(tight.planJSON).reply.undo).toBe(false);
        const roomy = await prepareNativeBackupDocument(adapter, { ...structuredClone(merge), admission: { sourceBytes: 1, maxTransferBytes: 1024 * 1024 } });
        expect(JSON.parse(roomy.planJSON)).toHaveProperty('undoLibraryBytes');
        const restored = await prepareNativeBackupDocument(adapter, { ...structuredClone(restore), admission: { sourceBytes: 1, maxTransferBytes: 1024 * 1024 } });
        expect(JSON.parse(restored.planJSON)).toHaveProperty('maxLibraryBytes');
    });
});
