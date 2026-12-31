import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import type { AppData } from '@mindwtr/core';
import { startCloudServer } from './server';
import { parseAllowedAuthTokens, resolveAccountKey, resolveAllowedAuthTokensFromEnv } from './server-auth';

const PHONE = 'account-tokens-phone-throwaway-0001';
const LAPTOP = 'account-tokens-laptop-throwaway-0002';
const MCP = 'account-tokens-mcp-throwaway-00000003';
const OTHER = 'account-tokens-other-throwaway-000004';
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const ORIGINAL = 'account-tokens-original-throwaway-0000';
const ACCOUNT = sha256(ORIGINAL);
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const json = { 'content-type': 'application/json' };

const dirs: string[] = [];
const servers: Array<{ stop: () => void }> = [];
afterEach(() => {
    for (const server of servers.splice(0)) server.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const newDataDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-account-tokens-'));
    dirs.push(dir);
    return dir;
};

const start = async (dataDir: string, allowedAuthTokens: string[] | null) => {
    const server = await startCloudServer({ host: '127.0.0.1', port: 0, dataDir, allowedAuthTokens, maxAnyTokenNamespaces: 4 });
    servers.push(server);
    return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop() };
};

const addTask = (url: string, token: string, title: string) => fetch(`${url}/v1/tasks`, {
    method: 'POST',
    headers: { ...bearer(token), ...json },
    body: JSON.stringify({ title }),
});

const readData = async (url: string, token: string): Promise<AppData> => {
    const response = await fetch(`${url}/v1/data`, { headers: bearer(token) });
    expect(response.status).toBe(200);
    return (await response.json()) as AppData;
};

const titles = (data: AppData): string[] => data.tasks.map((task) => task.title).sort();

const expectConfigError = (raw: string, expected: string) => {
    let message = '';
    try {
        parseAllowedAuthTokens(raw);
    } catch (error) {
        message = (error as Error).message;
    }
    expect(message).toContain(expected);
    for (const part of raw.split(/[,@]/).filter((value) => value.length > 0)) {
        expect(message).not.toContain(part);
    }
};

describe('allowlist entries that share an account', () => {
    test('TOKEN@ACCOUNTKEY resolves to the account key; plain tokens keep their own key', () => {
        const allowed = parseAllowedAuthTokens(`${PHONE}@${ACCOUNT}, ${LAPTOP}@${ACCOUNT},${OTHER}`);
        expect(resolveAccountKey(PHONE, allowed)).toBe(ACCOUNT);
        expect(resolveAccountKey(LAPTOP, allowed)).toBe(ACCOUNT);
        expect(resolveAccountKey(OTHER, allowed)).toBe(sha256(OTHER));
        expect(resolveAccountKey(MCP, allowed)).toBeNull();
        expect(resolveAccountKey(MCP, null)).toBe(sha256(MCP));
        expect(allowed?.size).toBe(3);
        expect([...(allowed?.keys ?? [])].sort()).toEqual([ACCOUNT, sha256(OTHER)].sort());
    });

    test('the same token listed twice with the same account is accepted once', () => {
        const allowed = parseAllowedAuthTokens(`${PHONE},${PHONE}@${sha256(PHONE)},${PHONE}`);
        expect(allowed?.size).toBe(1);
        expect(resolveAccountKey(PHONE, allowed)).toBe(sha256(PHONE));
    });

    test('startup refuses conflicting or malformed entries without printing a token or a key', () => {
        expectConfigError(`${PHONE}@${ACCOUNT},${PHONE}@${sha256(OTHER)}`, 'Configured auth token #2 is listed more than once with different accounts');
        expectConfigError(`${PHONE},${PHONE}@${ACCOUNT}`, 'Configured auth token #2 is listed more than once with different accounts');
        expectConfigError(`${PHONE}@${ACCOUNT.toUpperCase()}`, 'Configured auth token #1 has an invalid account key');
        expectConfigError(`${PHONE}@${ACCOUNT.slice(1)}`, 'Configured auth token #1 has an invalid account key');
        expectConfigError(`${PHONE}@${ACCOUNT}@${ACCOUNT}`, 'Configured auth token #1 has an invalid account key');
        expectConfigError(`${OTHER},@${ACCOUNT}`, 'Configured auth token #2 is invalid: write TOKEN@ACCOUNTKEY with both parts');
        expectConfigError(`${PHONE}@`, 'Configured auth token #1 is invalid: write TOKEN@ACCOUNTKEY with both parts');
        expectConfigError(`short@${ACCOUNT}`, 'Configured auth token #1 is invalid: tokens must be 20-512 characters');
    });

    test('a plain token with @ in it gets a message that names the @', () => {
        expectConfigError('a-plain-password-with@in-the-middle', 'A plain token cannot contain "@"');
    });

    test('a conflict across the env sources is refused', () => {
        const dir = newDataDir();
        const tokenFile = join(dir, 'tokens');
        writeFileSync(tokenFile, `${PHONE}@${ACCOUNT}\n`);
        expect(() => resolveAllowedAuthTokensFromEnv({
            MINDWTR_CLOUD_AUTH_TOKENS_FILE: tokenFile,
            MINDWTR_CLOUD_TOKEN: PHONE,
        })).toThrow('listed more than once with different accounts');
        const merged = resolveAllowedAuthTokensFromEnv({
            MINDWTR_CLOUD_AUTH_TOKENS: `${LAPTOP}@${ACCOUNT}`,
            MINDWTR_CLOUD_AUTH_TOKENS_FILE: tokenFile,
        });
        expect(resolveAccountKey(PHONE, merged)).toBe(ACCOUNT);
        expect(resolveAccountKey(LAPTOP, merged)).toBe(ACCOUNT);
    });

    test('the server process names the bad entry at startup without printing a token or a key', () => {
        const result = spawnSync(process.execPath, ['run', join(dirname(fileURLToPath(import.meta.url)), 'server.ts')], {
            env: {
                ...process.env,
                HOST: '127.0.0.1',
                PORT: '0',
                MINDWTR_CLOUD_DATA_DIR: newDataDir(),
                MINDWTR_CLOUD_AUTH_TOKENS: `${PHONE}@${ACCOUNT},${PHONE}`,
            },
            encoding: 'utf8',
            timeout: 15_000,
        });
        const output = `${result.stdout}${result.stderr}`;
        expect(result.status).toBe(1);
        expect(output).toContain('Configured auth token #2 is listed more than once with different accounts.');
        expect(output).not.toContain(PHONE);
        expect(output).not.toContain(ACCOUNT);
    });

    test('an account key that matches no existing account refuses to start before any cleanup', async () => {
        const dataDir = newDataDir();
        const otherSidecar = join(dataDir, `${sha256(OTHER)}.ics.json`);
        writeFileSync(otherSidecar, '{}');
        let message = '';
        try {
            await start(dataDir, [LAPTOP, `${PHONE}@${ACCOUNT}`]);
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toBe("Auth token entry #2 names an account that does not exist in the data directory. Check the account key (sha256 of the account's first token).");
        expect(message).not.toContain(PHONE);
        expect(message).not.toContain(ACCOUNT);
        expect(existsSync(otherSidecar)).toBe(true);
        expect(existsSync(join(dataDir, `${ACCOUNT}.json`))).toBe(false);
    });

    test('a grouped entry opens an account that exists on disk or belongs to a plain entry in the same list', async () => {
        const dataDir = newDataDir();
        const first = await start(dataDir, [ORIGINAL, `${PHONE}@${ACCOUNT}`]);
        expect((await addTask(first.url, PHONE, 'Grouped on a new server')).status).toBe(201);
        first.stop();
        const { url } = await start(dataDir, [`${MCP}@${ACCOUNT}`]);
        expect(titles(await readData(url, MCP))).toEqual(['Grouped on a new server']);
    });

    test('two tokens of one account read and write the same data file', async () => {
        const dataDir = newDataDir();
        const { url } = await start(dataDir, [ORIGINAL, `${PHONE}@${ACCOUNT}`, `${MCP}@${ACCOUNT}`]);
        const put = await fetch(`${url}/v1/data`, {
            method: 'PUT',
            headers: { ...bearer(PHONE), ...json },
            body: JSON.stringify({
                tasks: [{
                    id: 'shared-account-task',
                    title: 'Written by the phone',
                    status: 'inbox',
                    tags: [],
                    contexts: [],
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                }],
                projects: [],
                sections: [],
                areas: [],
                settings: {},
            }),
        });
        expect(put.status).toBe(200);
        expect(titles(await readData(url, MCP))).toEqual(['Written by the phone']);
        expect((await addTask(url, MCP, 'Written by MCP')).status).toBe(201);
        expect(titles(await readData(url, PHONE))).toEqual(['Written by MCP', 'Written by the phone']);
        expect(existsSync(join(dataDir, `${ACCOUNT}.json`))).toBe(true);
        expect(existsSync(join(dataDir, `${sha256(PHONE)}.json`))).toBe(false);
        expect(existsSync(join(dataDir, `${sha256(MCP)}.json`))).toBe(false);
    });

    test('concurrent writes from two tokens of one account all land', async () => {
        const dataDir = newDataDir();
        const { url } = await start(dataDir, [ORIGINAL, `${PHONE}@${ACCOUNT}`, `${LAPTOP}@${ACCOUNT}`]);
        const writes = Array.from({ length: 12 }, (_, index) => addTask(url, index % 2 === 0 ? PHONE : LAPTOP, `Task ${String(index).padStart(2, '0')}`));
        expect((await Promise.all(writes)).map((response) => response.status)).toEqual(Array(12).fill(201));
        expect(titles(await readData(url, LAPTOP))).toEqual(Array.from({ length: 12 }, (_, index) => `Task ${String(index).padStart(2, '0')}`));
    });

    test('a removed token is refused and creates no file', async () => {
        const dataDir = newDataDir();
        const first = await start(dataDir, [ORIGINAL, `${PHONE}@${ACCOUNT}`, `${LAPTOP}@${ACCOUNT}`]);
        expect((await addTask(first.url, LAPTOP, 'Before revocation')).status).toBe(201);
        first.stop();
        const before = readdirSync(dataDir).sort();
        const { url } = await start(dataDir, [`${PHONE}@${ACCOUNT}`]);
        expect((await fetch(`${url}/v1/data`, { headers: bearer(LAPTOP) })).status).toBe(401);
        expect((await addTask(url, LAPTOP, 'After revocation')).status).toBe(401);
        expect(readdirSync(dataDir).sort()).toEqual(before);
        expect(titles(await readData(url, PHONE))).toEqual(['Before revocation']);
    });

    test('plain tokens in an old multi-token config stay separate accounts on their original files', async () => {
        const dataDir = newDataDir();
        const { url } = await start(dataDir, [PHONE, OTHER]);
        expect((await addTask(url, PHONE, 'Phone task')).status).toBe(201);
        expect((await addTask(url, OTHER, 'Other task')).status).toBe(201);
        expect(titles(await readData(url, PHONE))).toEqual(['Phone task']);
        expect(titles(await readData(url, OTHER))).toEqual(['Other task']);
        expect(existsSync(join(dataDir, `${sha256(PHONE)}.json`))).toBe(true);
        expect(existsSync(join(dataDir, `${sha256(OTHER)}.json`))).toBe(true);
    });

    test('any-token mode still keys each token on its own hash', async () => {
        const dataDir = newDataDir();
        const { url } = await start(dataDir, null);
        expect((await addTask(url, PHONE, 'Any-token task')).status).toBe(201);
        expect(existsSync(join(dataDir, `${sha256(PHONE)}.json`))).toBe(true);
        expect(titles(await readData(url, MCP))).toEqual([]);
        expect((await fetch(`${url}/v1/data`, { headers: bearer(`${PHONE}@${sha256(PHONE)}`) })).status).toBe(401);
    });

    test('rotating a token keeps data, attachments, capture tokens and the calendar feed', async () => {
        const dataDir = newDataDir();
        const oldToken = PHONE;
        const newToken = LAPTOP;
        const first = await start(dataDir, [oldToken]);
        expect((await addTask(first.url, oldToken, 'Before rotation')).status).toBe(201);
        const attachment = await fetch(`${first.url}/v1/attachments/attachments/rotation.bin`, {
            method: 'PUT',
            headers: { ...bearer(oldToken), 'content-type': 'application/octet-stream' },
            body: new Uint8Array([1, 2, 3]),
        });
        expect(attachment.status).toBe(200);
        const capture = await fetch(`${first.url}/v1/capture-tokens`, {
            method: 'POST',
            headers: { ...bearer(oldToken), ...json },
            body: JSON.stringify({ label: 'Watch' }),
        });
        expect(capture.status).toBe(201);
        const captureToken = String(((await capture.json()) as { token: string }).token);
        const feedCreated = await fetch(`${first.url}/v1/calendar/feed`, { method: 'POST', headers: bearer(oldToken) });
        expect(feedCreated.status).toBe(201);
        const feedPath = ((await feedCreated.json()) as { feed: { path: string } }).feed.path;
        first.stop();

        const captured: string[] = [];
        const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
            captured.push(String(chunk));
            return true;
        });
        let url: string;
        try {
            ({ url } = await start(dataDir, [`${newToken}@${sha256(oldToken)}`]));
        } finally {
            stdoutSpy.mockRestore();
        }
        const startupLine = captured.join('').split('\n').filter(Boolean).map((line) => JSON.parse(line))
            .find((line) => line.message === 'token auth allowlist enabled');
        expect(startupLine?.context).toEqual({ allowedTokens: '1', accounts: '1', releaseCheck: 'v1.4.1/cloud-shared-account-tokens' });
        expect(captured.join('')).not.toContain(newToken);
        expect(captured.join('')).not.toContain(sha256(oldToken));

        expect(existsSync(join(dataDir, `${sha256(oldToken)}.ics.json`))).toBe(true);
        expect((await fetch(`${url}/v1/data`, { headers: bearer(oldToken) })).status).toBe(401);
        expect(titles(await readData(url, newToken))).toEqual(['Before rotation']);
        const download = await fetch(`${url}/v1/attachments/attachments/rotation.bin`, { headers: bearer(newToken) });
        expect(download.status).toBe(200);
        expect(new Uint8Array(await download.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
        const listed = await fetch(`${url}/v1/capture-tokens`, { headers: bearer(newToken) });
        expect(JSON.stringify(await listed.json())).toContain('Watch');
        const captured201 = await fetch(`${url}/v1/capture`, {
            method: 'POST',
            headers: { ...bearer(captureToken), ...json },
            body: JSON.stringify({ transcription: 'Captured after rotation' }),
        });
        expect(captured201.status).toBe(201);
        expect((await fetch(`${url}${feedPath}`)).status).toBe(200);
        expect(titles(await readData(url, newToken))).toEqual(['Before rotation', 'Captured after rotation']);
    });
});
