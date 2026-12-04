import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import vm from 'node:vm';
import { build } from 'esbuild';
import { serializeBackupData } from '../../../packages/core/src/backup-transfer';
import accepted from './test-fixtures/ios-accepted-key-sets.json';

const AT = '2026-10-04T12:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const NAME = 'data.2026-10-04T12-00-00.000.snapshot.json';
const databases: Database[] = [];
let source: string;

beforeAll(async () => {
    const built = await build({ entryPoints: [`${import.meta.dir}/host-entry.ts`], bundle: true, write: false, format: 'iife',
        target: 'es2022', logLevel: 'silent' });
    source = built.outputFiles[0].text;
});
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const openHost = async () => {
    const database = new Database(':memory:'); databases.push(database);
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, WeakRef,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array(count).fill(7)),
            log: () => null, logFile: (operation: string) => (['path', 'ensure'].includes(operation) ? 'files/logs/mindwtr.log' : ''),
            rnStateCommit: () => null, kvGet: () => '[null]', kvSet: () => null, kvRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null,
        },
    };
    vm.runInNewContext(source, state);
    const call = async (ticket: string) => {
        for (let step = 0; step < 500; step++) {
            const answer = state.MindwtrHost.poll(ticket);
            if (answer !== null) {
                const parsed = JSON.parse(answer);
                if (!parsed.ok) throw new Error(parsed.error);
                return parsed.value;
            }
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    await call(state.MindwtrHost.boot('', ''));
    return { host: state.MindwtrHost, call };
};

const base64 = (text: string) => Buffer.from(text).toString('base64');
const task = (id: string) => ({ id, title: id, status: 'next', contexts: [], tags: [], createdAt: AT, updatedAt: AT, rev: 1 });
const backup = serializeBackupData({ tasks: [task('kept'), task('new')], projects: [], sections: [], areas: [], people: [], settings: {} });
const ticktickHeaders = ['Folder Name', 'List Name', 'Title', 'Kind', 'Tags', 'Content', 'Is Check list', 'Start Date', 'Due Date', 'Repeat',
    'Priority', 'Status', 'Created Time', 'Completed Time', 'Timezone', 'Is All Day', 'taskId', 'parentId'];
const ticktickRow = ['Work', 'Launch', 'Book venue', 'TEXT', '', '', 'N', '', '', '', '0', '0', '2026-06-12T12:00:00+0000', '', 'UTC', 'false', '101', ''];
const sources: Record<string, { text: string; fileName: string }> = {
    merge: { text: backup, fileName: 'backup.json' },
    restore: { text: backup, fileName: 'backup.json' },
    replace: { text: backup, fileName: 'backup.json' },
    csv: { text: base64('Title\nImported'), fileName: 'tasks.csv' },
    todoist: { text: base64('TYPE,CONTENT,PRIORITY,INDENT,DATE,DESCRIPTION\ntask,Plan launch,1,1,,'), fileName: 'Launch.csv' },
    ticktick: { text: base64([ticktickHeaders, ticktickRow].map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n')), fileName: 'TickTick.csv' },
    dgt: { text: base64(JSON.stringify({ version: 3, TASK: [{ ID: 1, TYPE: 0, TITLE: 'Imported', STATUS: 0 }] })), fileName: 'DGT.json' },
    omnifocus: { text: base64('Type,Name\nProject,Imported'), fileName: 'OmniFocus.csv' },
};
const keys = (value: object) => Object.keys(value).sort();
const expected = (entry: { keys: string[]; mirrors: string }) => [...entry.keys].sort();

describe('the iOS backup host replies keep the exact key sets iOS accepts', () => {
    it('every fixture entry names the Swift line it mirrors', () => {
        const entries = [accepted.backupPrepare, accepted.backupPlan, accepted.backupReply, accepted.importReply,
            ...Object.values(accepted.importReplyResult), accepted.backupResultModel];
        for (const entry of entries) expect(entry.mirrors).toMatch(/^apps\/ios-native\/.+\.swift:\d+$/u);
    });

    it.each(Object.keys(sources))('%s prepare, commit, outcome and result model', async (mode) => {
        const { host, call } = await openHost();
        const metadata = { fileName: sources[mode].fileName, lastModified: Date.parse(AT), appVersion: '1.4.0' };
        const prepared = await call(host.backupDocumentPrepare(JSON.stringify({ requestId: ID, mode, snapshotName: NAME, text: sources[mode].text, metadata })));
        expect(keys(prepared)).toEqual(expected(accepted.backupPrepare));
        expect(keys(JSON.parse(prepared.planJSON))).toEqual(expected(accepted.backupPlan));

        const reference = JSON.stringify({ id: ID, sha256: 'a'.repeat(64), byteCount: 420 });
        const committed = await call(host.backupDocumentCommit(reference, prepared.planJSON, NAME));
        const replayed = await call(host.backupDocumentOutcome(reference, prepared.planJSON, NAME));
        for (const reply of [committed, replayed]) {
            if (mode in accepted.importReplyResult) {
                expect(keys(reply)).toEqual(expected(accepted.importReply));
                expect(keys(reply.result)).toEqual(expected(accepted.importReplyResult[mode as keyof typeof accepted.importReplyResult]));
            } else expect(keys(reply)).toEqual(expected(accepted.backupReply));
        }

        const model = await call(host.backupDocumentResultModel(JSON.stringify(committed)));
        expect(keys(model)).toEqual(expected(accepted.backupResultModel));
    });
});
