import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import fixtures from '../../../packages/core/src/saved-journals-v1.4.0.fixtures.json';

const START_CHECKS: Record<string, string> = {
    validatePreparedTaskChecklistWrite: 'checklistPreparedValidate',
    validatePreparedOwnedEditorCompleteTaskDraftSave: 'attachmentFileEditSaveValidate',
    validatePreparedRowQuickStatusWrite: 'rowQuickStatusValidate',
    validatePreparedTaskCompletion: 'taskCompletionValidate',
    validatePreparedTaskCompletionUndo: 'taskCompletionUndoValidate',
    validatePreparedRowTaskBackdate: 'rowTaskBackdateValidate',
    validatePreparedTaskCancellationUndo: 'taskCancellationUndoValidate',
    validatePreparedDoneTaskStatus: 'doneTaskStatusValidate',
    inboxPreparedValidate: 'inboxPreparedValidate',
    validatePreparedBoardAction: 'boardValidate',
    validatePreparedInboxTasksMove: 'inboxTasksMoveValidate',
    validatePreparedProjectTasksMove: 'projectTasksMoveValidate',
    validatePreparedReferenceTasksMove: 'referenceTasksMoveValidate',
    validatePreparedArchivedTasksRestore: 'archivedTasksRestoreValidate',
    validatePreparedInboxTasksOrganize: 'inboxTasksOrganizeValidate',
    validatePreparedCalendarComposerCreate: 'calendarComposerCreateValidate',
    validatePreparedWeeklyReviewProjectTask: 'weeklyReviewProjectTaskValidate',
};

let source: string;
let reset: () => void = () => {};
beforeAll(async () => {
    const built = await build({ stdin: { contents: `
        import './host-entry';
        import { resetForTests } from '../../../packages/core/src/store';
        globalThis.resetStore = resetForTests;
    `, resolveDir: import.meta.dir, loader: 'ts' }, bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent' });
    source = built.outputFiles[0].text;
});
afterEach(() => reset());

const loadBeforeTheDatabaseOpens = () => {
    const log: string[] = [];
    const refuseDatabase = () => { throw new Error('The database is not open yet'); };
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: refuseDatabase, sqlRun: refuseDatabase, sqlAll: refuseDatabase,
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify([...crypto.getRandomValues(new Uint8Array(count))]), log() {},
            rnStateCommit: () => null, kvGet: () => '[null]', kvSet: () => null, kvRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null,
            logFile: (op: string, ...rest: unknown[]) => {
                log.push(rest.join(' '));
                return op === 'path' || op === 'ensure' ? 'files/logs/mindwtr.log' : op === 'size' ? '0' : op === 'isAbsent' ? '1' : '';
            },
        },
    };
    vm.runInNewContext(source, state);
    reset = state.resetStore;
    const call = async (method: string, input: unknown): Promise<{ ok: boolean; error?: unknown }> => {
        const ticket = state.MindwtrHost[method](JSON.stringify(input));
        for (let turn = 0; turn < 400; turn += 1) {
            const reply = state.MindwtrHost.poll(ticket);
            if (reply !== null) return JSON.parse(reply);
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host did not settle');
    };
    return { call, log };
};

describe('the check at iPhone start of a save journal from v1.4.0', () => {
    for (const { name, steps } of fixtures.journals) {
        it(`accepts it and logs that: ${name}`, async () => {
            const { validate, prepared } = steps[steps.length - 1];
            const { call, log } = loadBeforeTheDatabaseOpens();
            const reply = await call(START_CHECKS[validate], { request: prepared.request, prepared });
            expect(reply.error).toBeUndefined();
            expect(reply.ok).toBe(true);
            await new Promise((done) => setTimeout(done, 20));
            expect(log.join('\n')).toContain('v1.4.1/ios-save-journal-older-version');
        });
    }
});

type SavedRow = { id: string; rev: number; updatedAt: string };
const LATER_THAN_THE_SAVE = '2999-01-01T00:00:00.000Z';
const savedRowsIn = (value: unknown): SavedRow[] => {
    if (typeof value !== 'object' || value === null) return [];
    const row = value as SavedRow;
    const own = typeof row.id === 'string' && typeof row.rev === 'number' && typeof row.updatedAt === 'string' ? [row] : [];
    return [...own, ...Object.values(value).flatMap(savedRowsIn)];
};
const withRowsChangedOnADeviceWithAWrongClock = <T>(journal: T): { journal: T; changed: number } => {
    const rows = savedRowsIn(journal);
    const times = new Set(rows.filter((row) => rows.some((after) => after.id === row.id && after.rev > row.rev
        && after.updatedAt !== row.updatedAt)).map((row) => row.updatedAt));
    const text = [...times].reduce((json, time) => json.replaceAll(time, LATER_THAN_THE_SAVE), JSON.stringify(journal));
    return { journal: JSON.parse(text) as T, changed: times.size };
};

describe('the check at iPhone start of a save journal that an older version made with the plain clock time', () => {
    for (const { name, steps } of fixtures.journals) {
        const { validate, prepared } = steps[steps.length - 1];
        const { journal, changed } = withRowsChangedOnADeviceWithAWrongClock({ request: prepared.request, prepared });
        if (changed === 0) continue;
        it(`accepts it when the row has a later change time: ${name}`, async () => {
            const reply = await loadBeforeTheDatabaseOpens().call(START_CHECKS[validate], journal);
            expect(reply.error).toBeUndefined();
            expect(reply.ok).toBe(true);
        });
    }
});
