import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import vm from 'node:vm';
import { build } from 'esbuild';
import { serializeBackupData } from '../../../packages/core/src/backup-transfer';
import { applyBulkOrganizeDraftEdit, EMPTY_BULK_ORGANIZE_DRAFT, type BulkOrganizeDraftEdit } from '../../../packages/core/src/task-list-bulk-actions';

const root = join(import.meta.dir, '../../..');
const CORE_MODEL = 'apps/ios-native/App/CoreModel.swift';
const CORE_HOST = 'apps/ios-native/Sources/MindwtrNativeCore/CoreHost.swift';
const RESULT_MODEL = 'apps/ios-native/Sources/MindwtrNativeCore/NativeBackupResultModel.swift';
const swiftSources = new Map<string, string>();
const swiftSource = (file: string) => {
    if (!swiftSources.has(file)) swiftSources.set(file, readFileSync(join(root, file), 'utf8'));
    return swiftSources.get(file)!;
};

type Guard = { path: string[]; keys?: string[]; count?: number; at: string };
type Scope = { file: string; text: string; firstLine: number };
type Names = Record<string, string[]>;

const EACH = '[]';
const stringList = (text: string) => [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]);
const lineAt = (scope: Scope, index: number) => `${scope.file}:${scope.firstLine + scope.text.slice(0, index).split('\n').length - 1}`;

function declaredList(text: string, name: string): string[] | undefined {
    const match = new RegExp(`let ${name}(?::[^=\\n]+)? = \\[([^\\]]*)\\]`).exec(text);
    return match ? stringList(match[1]) : undefined;
}

function swiftKeySet(rhs: string, scope: Scope, names: Names): string[] {
    const literal = /^(?:Set\()?\[([^\]]*)\]/.exec(rhs);
    if (literal) return stringList(literal[1]);
    const named = /^(?:Set\()?(\w+)(?:\.union\(\[([^\]]*)\]\)| \+ \[([^\]]*)\])?/.exec(rhs);
    const base = named && (names[named[1]] ?? declaredList(scope.text, named[1]) ?? declaredList(swiftSource(scope.file), named[1]));
    if (!named || !base) throw new Error(`Unsupported Swift key set in ${scope.file}: ${rhs.slice(0, 80)}`);
    return [...base, ...stringList(named[2] ?? named[3] ?? '')];
}

function functionScope(file: string, signature: string, from?: number): Scope {
    const lines = swiftSource(file).split('\n');
    const start = from ?? lines.findIndex((line) => line.includes(signature));
    if (start < 0) throw new Error(`${signature} not found in ${file}`);
    let head = start;
    while (head >= 0 && !/^\s*(?:(?:@\w+|private|fileprivate|public|internal|static|final|override|nonisolated)\s+)*func\s/.test(lines[head])) head--;
    if (head < 0) throw new Error(`No enclosing function for ${file}:${start + 1}`);
    const close = `${/^\s*/.exec(lines[head])![0]}}`;
    const end = lines.findIndex((line, index) => index > start && line === close);
    return { file, text: lines.slice(start, end).join('\n'), firstLine: start + 1 };
}

function guards(scope: Scope, rootVariable: string, names: Names = {}): Guard[] {
    const paths = new Map<string, { path: string[]; list: boolean }>([[rootVariable, { path: [], list: false }]]);
    const derive = [
        { pattern: /\b(\w+) = (\w+)\.object\("(\w+)"\)/g, list: false },
        { pattern: /\b(\w+) = (\w+)\.objects\("(\w+)"\)/g, list: true },
        { pattern: /let (\w+) = (\w+)\["(\w+)"\] as\? CoreObject\b/g, list: false },
        { pattern: /let (\w+) = (\w+)\["(\w+)"\] as\? \[CoreObject\]/g, list: true },
    ];
    for (let pass = 0; pass < 3; pass++) {
        for (const { pattern, list } of derive) for (const [, name, parent, key] of scope.text.matchAll(pattern)) {
            const base = paths.get(parent);
            if (base && !base.list && !paths.has(name)) paths.set(name, { path: [...base.path, key, ...(list ? [EACH] : [])], list });
        }
        for (const [, list, element] of scope.text.matchAll(/(\w+)(?:\.enumerated\(\))?\.allSatisfy\(\{\s*(?:\w+,\s*)?(\w+) in/g)) {
            const base = paths.get(list);
            if (base?.list && !paths.has(element)) paths.set(element, { path: base.path, list: false });
        }
    }
    const target = (expression: string) => {
        const [name, ...chain] = expression.split('.object(');
        const base = paths.get(name);
        if (!base || (base.list && chain.length > 0)) return undefined;
        return { path: [...base.path, ...chain.map((part) => stringList(part)[0])], list: base.list && chain.length === 0 };
    };
    const found: Guard[] = [];
    const expression = String.raw`(?<![\w.)\]$])(\w+(?:\.object\("\w+"\))*)`;
    for (const match of scope.text.matchAll(new RegExp(`Set\\(${expression}\\.keys\\) == `, 'g'))) {
        const resolved = target(match[1]);
        if (resolved && !resolved.list) found.push({ path: resolved.path, at: lineAt(scope, match.index!),
            keys: swiftKeySet(scope.text.slice(match.index! + match[0].length), scope, names) });
    }
    for (const match of scope.text.matchAll(/(\w+)(?:\.enumerated\(\))?\.allSatisfy\(\{\s*Set\(\$0\.keys\) == /g)) {
        const resolved = paths.get(match[1]);
        if (resolved?.list) found.push({ path: resolved.path, at: lineAt(scope, match.index!),
            keys: swiftKeySet(scope.text.slice(match.index! + match[0].length), scope, names) });
    }
    for (const match of scope.text.matchAll(new RegExp(`${expression}\\.count == (\\d+)\\b`, 'g'))) {
        const resolved = target(match[1]);
        if (resolved && !resolved.list) found.push({ path: resolved.path, at: lineAt(scope, match.index!), count: Number(match[2]) });
    }
    return found;
}

function queryReadGuards(method: string): Guard[] {
    const found: Guard[] = [];
    swiftSource(CORE_MODEL).split('\n').forEach((line, index) => {
        const read = new RegExp(`(?:let|var) (\\w+) = try await (?:self\\.)?query\\("${method}"`).exec(line);
        if (!read) return;
        const scope = functionScope(CORE_MODEL, method, index);
        const lines = scope.text.split('\n');
        const reassigned = lines.findIndex((text, offset) => offset > 0 && new RegExp(`\\b${read[1]} = `).test(text));
        found.push(...guards({ ...scope, text: reassigned > 0 ? lines.slice(0, reassigned).join('\n') : scope.text }, read[1]));
    });
    return found;
}

function keyMismatches(read: string, value: unknown, checks: Guard[]): string[] {
    if (checks.length === 0) return [`${read}: no exact key guard found in the Swift source`];
    const problems = new Set<string>();
    for (const check of checks) {
        let values: unknown[] = [value];
        for (const segment of check.path) values = values.flatMap((item) => segment === EACH
            ? (Array.isArray(item) ? item : [])
            : (item !== null && typeof item === 'object' && !Array.isArray(item) ? [(item as Record<string, unknown>)[segment]] : []));
        const where = `${read} ${['reply', ...check.path].join('.')} (${check.at})`;
        if (values.length === 0) problems.add(`${where}: core sent no value to check`);
        for (const item of values) {
            if (item === null || typeof item !== 'object' || Array.isArray(item)) {
                problems.add(`${where}: core sent ${JSON.stringify(item)}, Swift needs an object`);
                continue;
            }
            const sent = Object.keys(item);
            if (check.keys) {
                const extra = sent.filter((key) => !check.keys!.includes(key)).sort();
                const missing = check.keys.filter((key) => !sent.includes(key)).sort();
                if (extra.length || missing.length) problems.add(`${where}: core sends extra keys [${extra}] and lacks keys [${missing}] of the exact set Swift accepts`);
            } else if (sent.length !== check.count) {
                problems.add(`${where}: Swift accepts exactly ${check.count} keys, core sends ${sent.length} [${sent.sort()}]`);
            }
        }
    }
    return [...problems];
}

const AT = '2026-10-04T12:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const NAME = 'data.2026-10-04T12-00-00.000.snapshot.json';
let source: string;
const databases: Database[] = [];

beforeAll(async () => {
    const built = await build({ stdin: { contents: `
        import './host-entry';
        import { useTaskStore, flushPendingSave } from '../../../packages/core/src/store';
        globalThis.fixture = { seed: async () => {
            const store = () => useTaskStore.getState();
            const area = await store().addArea('Area'); await flushPendingSave();
            const project = await store().addProject('Project', '#94a3b8', { areaId: area.id }); await flushPendingSave();
            const section = await store().addSection(project.id, 'First'); await flushPendingSave();
            await store().addSection(project.id, 'Second'); await flushPendingSave();
            await store().addTask('Task', { projectId: project.id, sectionId: section.id, status: 'next' }); await flushPendingSave();
            return { projectId: project.id, sectionId: section.id, taskId: store()._allTasks[0].id };
        } };
    `, resolveDir: import.meta.dir, loader: 'ts' }, alias: { '@mindwtr/core': resolve(import.meta.dir, '../../../packages/core/src/index.ts') },
        bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent' });
    source = built.outputFiles[0].text;
});
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const openHost = async () => {
    const database = new Database(':memory:');
    let random = 0;
    const state: Record<string, any> = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, WeakRef,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql: string) => { database.exec(sql); return null; },
            sqlRun: (sql: string, params: string) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql: string, params: string) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count: number) => JSON.stringify(Array.from({ length: count }, () => ++random % 256)),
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
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
                return parsed.value;
            }
            await new Promise((done) => setTimeout(done, 0));
        }
        throw new Error('Host operation did not settle');
    };
    await call(state.MindwtrHost.boot('', ''));
    return { host: state.MindwtrHost, call, database, fixture: state.fixture };
};

describe('core replies keep the exact key sets the iOS CoreModel reads accept', () => {
    let seeded: Awaited<ReturnType<typeof openHost>>;
    let ids: { projectId: string; sectionId: string; taskId: string };
    beforeAll(async () => { seeded = await openHost(); ids = await seeded.fixture.seed(); });
    afterAll(() => seeded.database.close());

    const project = () => ({ projectId: ids.projectId });
    const section = () => ({ projectId: ids.projectId, sectionId: ids.sectionId });
    const reads: Record<string, () => object | undefined> = {
        gtdPomodoroOptions: () => ({}), gtdArchiveOptions: () => ({}), gtdCaptureAudioOptions: () => ({}),
        appLockOptions: () => ({}), appLockDelayOptions: () => ({}), unassignedAreaColorOptions: () => ({}),
        somedaySectionCreateOptions: () => ({}), taskListSortOptions: () => ({}),
        archiveRetentionOptions: () => undefined, taskEditorSectionHelp: () => undefined,
        taskFocusOptions: () => ({ taskId: ids.taskId }),
        projectFocusOptions: project, projectRenameOptions: project, projectFlowModeOptions: project,
        projectTaskSortOptions: project, projectSectionOptions: project, projectSectionFlowOptions: project,
        projectSectionOrderOptions: project, projectNotesEditOptions: project, projectAttachmentList: project,
        projectAttachmentEditOptions: project, weeklyReviewProjectTaskOptions: project,
        projectSectionRenameOptions: section, projectSectionDeleteOptions: section,
    };

    it.each(Object.keys(reads))('%s', async (method) => {
        const input = reads[method]();
        const reply = await seeded.call(input === undefined ? seeded.host[method]() : seeded.host[method](JSON.stringify(input)));
        expect(keyMismatches(method, reply, queryReadGuards(method))).toEqual([]);
    });
});

describe('the Bulk Organize draft keeps the keys CoreHost validInboxOrganizeDraft accepts', () => {
    it('the empty draft has exactly the required keys and a fully edited draft has exactly the accepted keys', () => {
        const scope = functionScope(CORE_HOST, 'static func validInboxOrganizeDraft(');
        const required = declaredList(scope.text, 'required');
        const estimates = declaredList(scope.text, 'estimates');
        const choices = [...scope.text.matchAll(/field == "(\w+)"/g)].map((match) => match[1]);
        if (!required || !estimates || choices.length === 0) throw new Error('validInboxOrganizeDraft key lists not found');
        const at = lineAt(scope, 0);
        const edits: BulkOrganizeDraftEdit[] = [{ type: 'setEstimate', value: '' }, { type: 'setPriority', value: '__KEEP__' },
            { type: 'setPerson', value: '__KEEP__' }, { type: 'setText', field: 'delegateWho', value: '' }];
        const full = edits.reduce(applyBulkOrganizeDraftEdit, EMPTY_BULK_ORGANIZE_DRAFT);
        expect([
            ...keyMismatches('bulkOrganize empty draft', EMPTY_BULK_ORGANIZE_DRAFT, [{ path: [], keys: required, at }]),
            ...keyMismatches('bulkOrganize edited draft', full, [{ path: [], keys: [...required, ...estimates, ...choices], at }]),
        ]).toEqual([]);
    });
});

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
const IMPORT_MODES = ['csv', 'todoist', 'ticktick', 'dgt', 'omnifocus'];

function backupReplyGuards(mode: string): Guard[] {
    const scope = functionScope(CORE_MODEL, 'func acceptBackupDocumentReply(');
    const split = scope.text.indexOf('} else {');
    if (split < 0) throw new Error('acceptBackupDocumentReply no longer splits import and backup replies');
    if (!IMPORT_MODES.includes(mode)) {
        return guards({ ...scope, text: scope.text.slice(split), firstLine: scope.firstLine + scope.text.slice(0, split).split('\n').length - 1 }, 'reply');
    }
    const head = scope.text.slice(0, split);
    const counts = new Map<string, string[]>();
    for (const [, labels, keys] of head.matchAll(/(case [^:\n]+|default):\s*\n\s*counts = \[([^\]]*)\]/g)) {
        for (const label of labels === 'default' ? ['default'] : stringList(labels)) counts.set(label, stringList(keys));
    }
    const modeCounts = counts.get(mode) ?? counts.get('default');
    if (!modeCounts) throw new Error(`No import count keys for ${mode} in acceptBackupDocumentReply`);
    return guards({ ...scope, text: head }, 'reply', { counts: modeCounts });
}

describe('the iOS backup host replies keep the exact key sets iOS accepts', () => {
    it.each(Object.keys(sources))('%s prepare, commit, outcome and result model', async (mode) => {
        const { host, call, database } = await openHost();
        databases.push(database);
        const metadata = { fileName: sources[mode].fileName, lastModified: Date.parse(AT), appVersion: '1.4.0' };
        const prepared = await call(host.backupDocumentPrepare(JSON.stringify({ requestId: ID, mode, snapshotName: NAME, text: sources[mode].text, metadata })));
        const reference = JSON.stringify({ id: ID, sha256: 'a'.repeat(64), byteCount: 420 });
        const committed = await call(host.backupDocumentCommit(reference, prepared.planJSON, NAME));
        const replayed = await call(host.backupDocumentOutcome(reference, prepared.planJSON, NAME));
        const model = await call(host.backupDocumentResultModel(JSON.stringify(committed)));
        const replyGuards = backupReplyGuards(mode);
        expect([
            ...keyMismatches('backupDocumentPrepare', prepared, guards(functionScope(CORE_HOST, 'func prepareBackupOperation('), 'value')),
            ...keyMismatches('backupDocumentPrepare planJSON', JSON.parse(prepared.planJSON), guards(functionScope(CORE_HOST, 'func backupDocumentPlanMode('), 'plan')),
            ...keyMismatches('backupDocumentCommit', committed, replyGuards),
            ...keyMismatches('backupDocumentOutcome', replayed, replyGuards),
            ...keyMismatches('backupDocumentResultModel', model, guards(functionScope(RESULT_MODEL, 'static func accepts('), 'model')),
        ]).toEqual([]);
    });
});
