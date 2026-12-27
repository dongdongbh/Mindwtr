import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AppData } from '@mindwtr/core';

import { writeCloudData } from './server-data-cache';
import { changeCloudDocument, finalizeWith, type CloudDocumentContext } from './server-document-change';

const emptyData = (): AppData => ({ tasks: [], projects: [], sections: [], areas: [], settings: {} });
const fileIdentity = (path: string) => {
    const stats = statSync(path);
    return { ino: stats.ino, mtimeMs: stats.mtimeMs, size: stats.size };
};

describe('changeCloudDocument', () => {
    let dataDir = '';
    let filePath = '';
    let lockCount = 0;
    const contextFor = (signal: AbortSignal = new AbortController().signal, assertStorageRoot = () => {}): CloudDocumentContext => ({
        key: 'account',
        filePath,
        signal,
        maxLibraryBytes: 1_000_000,
        assertStorageRoot,
        withWriteLock: async (_key, handler) => {
            lockCount += 1;
            return await handler();
        },
    });

    beforeEach(() => {
        dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-document-change-'));
        filePath = join(dataDir, 'account.json');
        lockCount = 0;
        writeCloudData(filePath, emptyData());
    });

    afterEach(() => {
        rmSync(dataDir, { recursive: true, force: true });
    });

    test('an unchanged plan answers without touching the file', async () => {
        const before = fileIdentity(filePath);
        const response = await changeCloudDocument(contextFor(), finalizeWith(), (data) => {
            data.areas.push({ id: 'ignored', name: 'Ignored', order: 0, createdAt: 'x', updatedAt: 'x' });
            return { kind: 'unchanged', response: new Response('same', { status: 200 }) };
        });
        expect(await response.text()).toBe('same');
        expect(fileIdentity(filePath)).toEqual(before);
        expect(lockCount).toBe(1);
    });

    test('a write stores the change, then runs afterDurableWrite, then responds', async () => {
        const steps: string[] = [];
        const storedAreaCount = (): number => (JSON.parse(readFileSync(filePath, 'utf8')) as AppData).areas.length;
        const response = await changeCloudDocument(contextFor(), finalizeWith(), (data, nowIso) => {
            data.areas.push({ id: 'area-1', name: 'Work', order: 0, createdAt: nowIso, updatedAt: nowIso });
            return {
                kind: 'write',
                afterDurableWrite: () => steps.push(`after:${storedAreaCount()}`),
                respond: (finalized) => {
                    steps.push('respond');
                    const stored = JSON.parse(readFileSync(filePath, 'utf8')) as AppData;
                    return new Response(JSON.stringify({ stored: stored.areas.length, finalized: finalized.areas.length }));
                },
            };
        });
        expect(await response.json()).toEqual({ stored: 1, finalized: 1 });
        expect(steps).toEqual(['after:1', 'respond']);
    });

    test('a failing write calls onWriteFailed and rethrows', async () => {
        let failedCalls = 0;
        let storageChecks = 0;
        const failingRoot = () => {
            storageChecks += 1;
            throw new Error('storage root moved');
        };
        await expect(changeCloudDocument(contextFor(undefined, failingRoot), finalizeWith(), (data, nowIso) => {
            data.areas.push({ id: 'area-1', name: 'Work', order: 0, createdAt: nowIso, updatedAt: nowIso });
            return { kind: 'write', onWriteFailed: () => { failedCalls += 1; }, respond: () => new Response('ok') };
        })).rejects.toThrow('storage root moved');
        expect(storageChecks).toBeGreaterThan(0);
        expect(failedCalls).toBe(1);
        expect((JSON.parse(readFileSync(filePath, 'utf8')) as AppData).areas).toEqual([]);
    });

    test('an abort between the lock and the write writes nothing', async () => {
        const controller = new AbortController();
        const before = fileIdentity(filePath);
        let failedCalls = 0;
        await expect(changeCloudDocument(contextFor(controller.signal), finalizeWith(), (data, nowIso) => {
            data.areas.push({ id: 'area-1', name: 'Work', order: 0, createdAt: nowIso, updatedAt: nowIso });
            controller.abort();
            return { kind: 'write', onWriteFailed: () => { failedCalls += 1; }, respond: () => new Response('ok') };
        })).rejects.toThrow();
        expect(fileIdentity(filePath)).toEqual(before);
        expect(failedCalls).toBe(1);
    });

    test('an abort before the lock body runs never calls the plan', async () => {
        const controller = new AbortController();
        controller.abort();
        let planCalls = 0;
        await expect(changeCloudDocument(contextFor(controller.signal), finalizeWith(), () => {
            planCalls += 1;
            return { kind: 'refuse', response: new Response('no', { status: 400 }) };
        })).rejects.toThrow();
        expect(planCalls).toBe(0);
    });

    test('a beforeWrite response stops the write', async () => {
        const before = fileIdentity(filePath);
        const response = await changeCloudDocument(contextFor(), finalizeWith(), (data, nowIso) => {
            data.areas.push({ id: 'area-1', name: 'Work', order: 0, createdAt: nowIso, updatedAt: nowIso });
            return {
                kind: 'write',
                beforeWrite: () => new Response('stopped', { status: 507 }),
                respond: () => new Response('ok'),
            };
        });
        expect(response.status).toBe(507);
        expect(fileIdentity(filePath)).toEqual(before);
    });
});
