#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'Usage: bun scripts/replay-saved-journals.mjs <release tag> --work <folder on disk> [--also <core test file>] [--replay-only]';
const HOST_ENTRY = 'apps/android-native/bundle/host-entry.ts';
const CORE = 'packages/core/src';
const MAXIMUM_CALL_BYTES = 1_500_000;
const OWNER = () => '';

const RECORDER = `
const outer = globalThis.process ?? globalThis.setTimeout.constructor('return process')();
const folder = outer.env.SAVED_JOURNAL_FOLDER;
const fs = outer.getBuiltinModule('node:fs');
const crypto = outer.getBuiltinModule('node:crypto');
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const read = (arg) => { try { return typeof arg === 'string' ? JSON.parse(arg) : arg; } catch { return null; } };
const keep = (method, args) => {
    const texts = args.map((arg) => typeof arg === 'function' ? { replayOwner: true } : arg === null || typeof arg === 'string' ? arg : JSON.stringify(arg));
    const body = JSON.stringify(texts);
    if (body.length > ${MAXIMUM_CALL_BYTES}) return;
    const file = folder + '/' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 20) + '.json';
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ method, args: texts }));
};
const keepCall = (method, args, value) => {
    const input = read(args[0]);
    if (!isRecord(input)) return;
    if (/validate|commit/i.test(method) || 'requestId' in input || 'prepared' in input) keep(method, args);
    if (typeof value?.planJSON === 'string') keep(method, [value.planJSON]);
    if (!isRecord(value?.prepared)) return;
    keep(method, [{ request: value.prepared.request ?? input, prepared: value.prepared }, ...args.slice(1)]);
    keep(method, [value.prepared, ...args.slice(1)]);
};
const keepAccepted = (method, args, reply) => {
    try { if (reply?.ok) keepCall(method, args, reply.value); } catch { return; }
};
export const recordMethods = (methods) => {
    if (!folder || !isRecord(methods) || Object.isFrozen(methods)) return methods;
    for (const [name, original] of Object.entries(methods)) {
        if (typeof original !== 'function') continue;
        methods[name] = function (...args) {
            const result = original.apply(this, args);
            if (typeof result?.then === 'function') result.then((reply) => keepAccepted(name, args, reply), () => undefined);
            else keepAccepted(name, args, result);
            return result;
        };
    }
    return methods;
};
export const recordHost = (host) => {
    if (!folder) return;
    const calls = new Map();
    const poll = host.poll;
    for (const [name, original] of Object.entries(host)) {
        if (typeof original !== 'function' || name === 'poll') continue;
        host[name] = (...args) => {
            const ticket = original.apply(host, args);
            if (typeof ticket === 'string') calls.set(ticket, [name, args]);
            return ticket;
        };
    }
    host.poll = (ticket) => {
        const reply = poll.call(host, ticket);
        const call = calls.get(ticket);
        if (typeof reply !== 'string' || !call) return reply;
        calls.delete(ticket);
        keepAccepted(...call, read(reply));
        return reply;
    };
};
`;

const unpackRelease = (tag, release, extraTest) => {
    mkdirSync(release);
    execFileSync('tar', ['x', '-C', release], { input: execFileSync('git', ['-C', ROOT, 'archive', tag], { maxBuffer: 2 ** 31 }) });
    mkdirSync(join(release, 'node_modules/@mindwtr'), { recursive: true });
    for (const name of readdirSync(join(ROOT, 'node_modules')).filter((entry) => entry !== '@mindwtr'))
        symlinkSync(join(ROOT, 'node_modules', name), join(release, 'node_modules', name));
    symlinkSync('../../packages/core', join(release, 'node_modules/@mindwtr/core'));
    const core = join(release, CORE);
    if (extraTest) copyFileSync(extraTest, join(core, basename(extraTest)));
    writeFileSync(join(core, 'saved-journal-recorder.js'), RECORDER);
    for (const name of readdirSync(core).filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))) {
        const source = readFileSync(join(core, name), 'utf8');
        const factories = [...source.matchAll(/^export function (create\w*(?:Methods|Owner|Contract))\(/gm)].map(([, factory]) => factory);
        if (factories.length === 0) continue;
        const recorded = factories.map((factory) => `export function ${factory}(...args: any[]): any { return recordMethods((unrecorded_${factory} as any)(...args)); }`);
        writeFileSync(join(core, name), [`import { recordMethods } from './saved-journal-recorder.js';`,
            source.replace(/^export function (create\w*(?:Methods|Owner|Contract))\(/gm, 'function unrecorded_$1('), ...recorded, ''].join('\n'));
    }
    appendFileSync(join(release, HOST_ENTRY), `\nimport { recordHost } from '../../../packages/core/src/saved-journal-recorder.js';\nrecordHost(globalThis.MindwtrHost);\n`);
};

const runReleaseTests = (release, journals, temporary) => {
    const log = openSync(join(temporary, '../release-tests.log'), 'a');
    const stdio = ['ignore', log, log];
    const env = { ...process.env, SAVED_JOURNAL_FOLDER: journals, LC_ALL: 'en_US.UTF-8', TMPDIR: temporary, BUN_TMPDIR: temporary };
    const report = (label, result) => console.log(`${result.status === 0 ? 'passed' : 'FAILED'} ${label}`);
    const core = join(release, 'packages/core');
    const contractTests = readdirSync(join(core, 'src'))
        .filter((name) => name.endsWith('.test.ts') && /\bcreate\w*(Methods|Owner|Contract)\b|screen-parity\.replay/.test(readFileSync(join(core, 'src', name), 'utf8')));
    report(`${contractTests.length} core contract test files`, spawnSync('node', [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run',
        ...contractTests.map((name) => `src/${name}`)], { cwd: core, env, stdio }));
    const bundle = join(release, 'apps/android-native');
    for (const name of readdirSync(join(bundle, 'bundle')).filter((entry) => entry.endsWith('.test.ts')).sort()) {
        if (readFileSync(join(bundle, 'bundle', name), 'utf8').includes('host-entry'))
            report(name, spawnSync(process.execPath, ['test', `./bundle/${name}`], { cwd: bundle, env, stdio }));
    }
};

const startHost = async (tree) => {
    const { build } = await import('esbuild');
    const { Database } = await import('bun:sqlite');
    const { outputFiles } = await build({ entryPoints: [join(tree, HOST_ENTRY)], bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'silent' });
    const database = new Database(':memory:');
    const state = {
        AbortController, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout,
        __mindwtrHostPlatform: 'ios', console: { info() {}, warn() {}, error() {}, log() {} },
        __mindwtrNative: {
            sqlExec: (sql) => { database.exec(sql); return null; },
            sqlRun: (sql, params) => { database.query(sql).run(...JSON.parse(params)); return null; },
            sqlAll: (sql, params) => JSON.stringify(database.query(sql).all(...JSON.parse(params))),
            nowMs: () => Date.now(), randomBytes: (count) => JSON.stringify([...crypto.getRandomValues(new Uint8Array(count))]), log() {},
            rnStateCommit: () => null, kvGet: () => '[null]', kvSet: () => null, kvRemove: () => null,
            fileList: () => 'null', fileRead: () => '', fileDelete: () => null, logFile: (operation) => operation === 'size' ? '0' : '',
        },
    };
    vm.runInNewContext(outputFiles[0].text, state);
    const host = state.MindwtrHost;
    const call = async (name, args) => {
        const ticket = host[name](...args);
        for (let turn = 0; turn < 400; turn += 1) {
            const reply = host.poll(ticket);
            if (reply !== null) return JSON.parse(reply);
            await new Promise((done) => (turn < 20 ? queueMicrotask(done) : setTimeout(done, 0)));
        }
        throw new Error(`${name} did not settle`);
    };
    const booted = await call('boot', ['', '']);
    if (!booted.ok) throw new Error(`The host did not start: ${JSON.stringify(booted.error)}`);
    const checks = Object.keys(host).filter((name) => /Validate(V2)?$|^validate/.test(name));
    const accepts = async (name, args) => {
        try { return (await call(name, args)).ok; } catch { return false; }
    };
    return { checks, accepts };
};

const replay = async (release, journals) => {
    const before = await startHost(release), after = await startHost(ROOT);
    const accepted = Object.fromEntries(before.checks.map((name) => [name, 0]));
    const refused = [];
    const files = readdirSync(journals).sort();
    for (const file of files) {
        const call = JSON.parse(readFileSync(join(journals, file), 'utf8'));
        const args = call.args.map((arg) => arg?.replayOwner ? OWNER : arg);
        for (const check of before.checks) {
            const input = await before.accepts(check, args) ? args
                : args.length === 1 && await before.accepts(check, [...args, OWNER]) ? [...args, OWNER] : null;
            if (!input) continue;
            accepted[check] += 1;
            if (!await after.accepts(check, input)) refused.push(`${check} ${file} (${call.method})`);
        }
    }
    return { files: files.length, accepted, refused };
};

const [tag, ...options] = process.argv.slice(2);
const optionValue = (name) => options.includes(name) ? options[options.indexOf(name) + 1] : undefined;
const work = optionValue('--work'), extraTest = optionValue('--also');
if (!tag || !work) { console.error(USAGE); process.exit(2); }
const release = join(resolve(work), 'release'), journals = join(resolve(work), 'journals'), temporary = join(resolve(work), 'tmp');
if (!options.includes('--replay-only')) {
    if (existsSync(release)) { console.error(`${release} exists. Choose a new folder, or pass --replay-only.`); process.exit(2); }
    for (const folder of [resolve(work), journals, temporary]) mkdirSync(folder, { recursive: true });
    unpackRelease(tag, release, extraTest);
    runReleaseTests(release, journals, temporary);
}
const result = await replay(release, journals);
writeFileSync(join(resolve(work), 'result.json'), JSON.stringify(result, null, 1));
for (const [check, count] of Object.entries(result.accepted)) console.log(`${String(count).padStart(6)} ${check}`);
console.log(`${result.files} recorded calls; ${Object.values(result.accepted).filter((count) => count === 0).length} start checks have no journal`);
console.log(result.refused.length ? `REFUSED by this tree (${result.refused.length}):\n${result.refused.join('\n')}` : 'This tree accepts every journal that the release accepts.');
process.exit(result.refused.length ? 1 : 0);
