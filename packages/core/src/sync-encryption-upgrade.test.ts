import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
    defaultSyncCryptoPrimitives, decryptSyncArtifact, deriveSyncKeyMaterial,
    encryptSyncArtifact, decryptLegacySyncArtifactForUpgrade, inspectSyncArtifact,
    type SyncKeyMaterial,
} from './sync-crypto';
import {
    isLegacySyncPreservationName,
    isSyncEncryptionReconciliationRequiredError,
    runUpgradeSyncEncryptionOverRemote,
    type SyncEncryptionLocalState,
    type SyncEncryptionRemoteEntry,
    type SyncEncryptionRemotePort,
} from './sync-encryption';
import { toRemoteSyncDocument } from './sync-document';
import type { AppData } from './types';
import legacyVectors from './__fixtures__/sync-crypto/legacy-vectors.json';

const utf8 = (value: string) => new TextEncoder().encode(value);
const params = { mKib: 64, t: 1, p: 1 };
const attachmentBytes = utf8('trusted attachment');
const archiveIdentifier = (key: Uint8Array, original: Uint8Array) => bytesToHex(hmac.create(sha256, key)
    .update(utf8('mindwtr-legacy-archive:2\u0000')).update(original).digest());
const local: AppData = {
    tasks: [{
        id: 'trusted-task', title: 'Trusted', status: 'inbox', tags: [], contexts: [],
        createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
        attachments: [{
            id: 'file', kind: 'file', title: 'note.txt', uri: '/trusted/note.txt', cloudKey: 'attachments/file.txt',
            fileHash: bytesToHex(sha256(attachmentBytes)), createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
        }],
    }],
    projects: [], areas: [], sections: [], people: [], settings: {},
};

async function legacySeal(plaintext: Uint8Array, key: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
    const header = new Uint8Array(54);
    header.set(utf8('MWENC1'));
    header.set([1, 1, 64, 0, 0, 0, 1, 0, 0, 0, 1, 1], 6);
    header.set(salt, 18);
    const nonce = defaultSyncCryptoPrimitives.randomBytes(12);
    header.set(nonce, 34);
    new DataView(header.buffer).setBigUint64(46, BigInt(plaintext.length + 16), true);
    const cipher = await defaultSyncCryptoPrimitives.aesGcmSeal(key, nonce, plaintext, header);
    const bytes = new Uint8Array(54 + cipher.length);
    bytes.set(header);
    bytes.set(cipher, 54);
    return bytes;
}

const otherDeviceBytes = utf8('attachment added on another device');
const otherDeviceTask: AppData['tasks'][number] = {
    id: 'other-device-task', title: 'Added on the phone', status: 'inbox', tags: [], contexts: [],
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    attachments: [{
        id: 'other-device-file', kind: 'file', title: 'phone.txt', uri: '/phone/phone.txt', cloudKey: 'attachments/phone.txt',
        fileHash: bytesToHex(sha256(otherDeviceBytes)), createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    }],
};
const remoteWithOtherDevice: AppData = { ...local, tasks: [...local.tasks, otherDeviceTask] };
const trustedLocalEdit: AppData = { ...local, tasks: [{ ...local.tasks[0], title: 'Trusted local edit' }] };
const trustedLocalPublish = { allowTrustedLocalPublish: true };
const openAttachment = (bytes: Uint8Array, key: Uint8Array, cloudKey: string) =>
    decryptSyncArtifact(bytes, key, defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey });
const formatVersionOf = (bytes: Uint8Array) => {
    const header = inspectSyncArtifact(bytes);
    return header.kind === 'encrypted' ? header.formatVersion : header.kind;
};

async function fixture(
    source: AppData = local,
    plaintextAttachment = false,
    extraFiles: (material: SyncKeyMaterial) => Promise<[string, Uint8Array][]> = async () => [],
) {
    const material = await deriveSyncKeyMaterial('phrase', new Uint8Array(16).fill(4), params);
    const originalDocument = await legacySeal(utf8(JSON.stringify(toRemoteSyncDocument(source))), material.key, material.salt);
    const originalAttachment = plaintextAttachment ? attachmentBytes : await legacySeal(attachmentBytes, material.key, material.salt);
    const files = new Map([['data.json.enc', originalDocument], ['attachments/file.txt', originalAttachment],
        ['data.json.enc.bak', utf8('untrusted old backup bytes')], ...await extraFiles(material)]);
    const revision = new Map([...files.keys()].map((name) => [name, 1]));
    const writes: string[] = [];
    let failAfterCanonical = false;
    let failWrite: number | null = null;
    let failStateCommit = false;
    let state: SyncEncryptionLocalState | null = { state: 'enabled' };
    const version = (name: string) => files.has(name) ? String(revision.get(name)) : null;
    const remote: SyncEncryptionRemotePort = {
        list: async () => [...files.keys()].filter((name) => !isLegacySyncPreservationName(name))
            .map((name): SyncEncryptionRemoteEntry => ({ name, kind: name.startsWith('attachments/') ? 'attachment' : 'document' })),
        read: async (name) => ({ bytes: files.get(name) ?? null, version: version(name) }),
        write: async (name, bytes, expected) => {
            if (version(name) !== expected) throw new Error('CAS conflict');
            files.set(name, bytes);
            revision.set(name, (revision.get(name) ?? 0) + 1);
            writes.push(name);
            if (failWrite === writes.length) throw new Error('interrupted write acknowledgement');
        },
        remove: async (name, expected) => {
            if (failAfterCanonical) throw new Error('interrupted cleanup');
            if (version(name) !== expected) throw new Error('CAS conflict');
            files.delete(name);
        },
    };
    const cache = { getKey: async () => material.key, setKey: async () => {}, clearKey: async () => {} };
    const statePort = { read: () => state, write: async (next: SyncEncryptionLocalState | null) => {
        if (failStateCommit && next?.state === 'enabled' && !next.incompleteTransition) throw new Error('state commit failed');
        state = next;
    } };
    return { material, files, writes, remote, cache, statePort, originalDocument, originalAttachment,
        interruptCleanup: (value: boolean) => { failAfterCanonical = value; },
        interruptWrite: (value: number | null) => { failWrite = value; },
        interruptState: (value: boolean) => { failStateCommit = value; } };
}


describe('explicit trusted-local encryption upgrade', () => {
    it('retains every old generation, binds attachment identity and publishes trusted local data last', async () => {
        const f = await fixture();
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        for (const original of [f.originalDocument, f.originalAttachment, utf8('untrusted old backup bytes')]) {
            const digest = archiveIdentifier(f.material.key, original);
            const archive = f.files.get(`.mindwtr-legacy-${digest}.bin`)!;
            expect(archive).not.toEqual(original);
            expect(await decryptSyncArtifact(archive, f.material.key, defaultSyncCryptoPrimitives, { kind: 'recovery', artifactName: digest })).toEqual(original);
            await expect(decryptSyncArtifact(archive, f.material.key, defaultSyncCryptoPrimitives, { kind: 'document' })).rejects.toThrow();
        }
        expect(f.writes.at(-1)).toBe('data.json.enc');
        const attachment = f.files.get('attachments/file.txt')!;
        expect(await decryptSyncArtifact(attachment, f.material.key, defaultSyncCryptoPrimitives,
            { kind: 'attachment', cloudKey: 'attachments/file.txt' })).toEqual(attachmentBytes);
        await expect(decryptSyncArtifact(attachment, f.material.key, undefined, { kind: 'document' })).rejects.toThrow();
        expect(JSON.parse(new TextDecoder().decode(await decryptSyncArtifact(f.files.get('data.json.enc')!, f.material.key, undefined, { kind: 'document' }))))
            .toEqual(toRemoteSyncDocument(local));
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
        expect(f.statePort.read()?.confirmedFormatVersion).toBe(2);
        expect(await f.remote.list()).toHaveLength(2);
        const manifest = [...f.files].find(([name]) => name.startsWith('.mindwtr-legacy-inventory-'))!;
        const mapping = JSON.parse(new TextDecoder().decode(await decryptSyncArtifact(manifest[1], f.material.key, defaultSyncCryptoPrimitives, { kind: 'recovery', artifactName: 'legacy-inventory' })));
        expect(mapping).toContainEqual({ name: 'data.json.enc', preservedName: `.mindwtr-legacy-${archiveIdentifier(f.material.key, f.originalDocument)}.bin`, sourceSha256: bytesToHex(sha256(f.originalDocument)), encoding: 'recovery-v2' });
        expect(mapping).toContainEqual({ name: 'attachments/file.txt', preservedName: `.mindwtr-legacy-${archiveIdentifier(f.material.key, f.originalAttachment)}.bin`, sourceSha256: bytesToHex(sha256(f.originalAttachment)), encoding: 'recovery-v2' });
        expect([...f.files.keys()].join(' ')).not.toContain(bytesToHex(sha256(attachmentBytes)));
        const completedBytes = new Map(f.files);
        const writeCount = f.writes.length;
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(f.files).toEqual(completedBytes);
        expect(f.writes).toHaveLength(writeCount);
    });

    it('refuses missing local data, remote-only changes and missing hashes before writes', async () => {
        for (const source of [
            { ...local, tasks: [] },
            { ...local, tasks: [{ ...local.tasks[0], title: 'different local state' }] },
            { ...local, tasks: [{ ...local.tasks[0], attachments: [{ ...local.tasks[0].attachments![0], fileHash: undefined }] }] },
        ]) {
            const f = await fixture();
            await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => source, f.remote, f.cache, f.statePort)).rejects.toThrow(/TRUSTED_LOCAL|RECONCILIATION/);
            expect(f.writes).toEqual([]);
            expect(f.files.get('data.json.enc')).toEqual(f.originalDocument);
        }
    });

    it('resumes after canonical publication without promoting legacy backups', async () => {
        const f = await fixture();
        f.interruptCleanup(true);
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort)).rejects.toThrow('interrupted');
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
        const preserved = f.files.get(`.mindwtr-legacy-${archiveIdentifier(f.material.key, f.originalDocument)}.bin`);
        f.interruptCleanup(false);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(f.files.get(`.mindwtr-legacy-${archiveIdentifier(f.material.key, f.originalDocument)}.bin`)).toEqual(preserved);
        expect(f.files.has('data.json.enc.bak')).toBe(false);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
    });

    it.each([1, 2, 3, 4, 5, 6])('resumes an acknowledged-lost mutation at write %s without replacing retained recovery bytes', async (boundary) => {
        const f = await fixture();
        f.interruptWrite(boundary);
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort))
            .rejects.toThrow('interrupted write acknowledgement');
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
        const retained = [...f.files].filter(([name]) => isLegacySyncPreservationName(name));
        f.interruptWrite(null);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        for (const [name, bytes] of retained) expect(f.files.get(name)).toEqual(bytes);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
        expect(await decryptSyncArtifact(f.files.get('attachments/file.txt')!, f.material.key,
            defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey: 'attachments/file.txt' })).toEqual(attachmentBytes);
    });

    it.each([false, true])('reports progress that counts only existing entries and reaches its total after cleanup (resumed %s)', async (resumed) => {
        const f = await fixture();
        const list = f.remote.list;
        const remove = f.remote.remove;
        const events: { completed: number; total: number; writes: number; removed: number }[] = [];
        let removed = 0;
        const remote: SyncEncryptionRemotePort = {
            ...f.remote,
            list: async () => [...await list(), { name: 'data.json', kind: 'document' }, { name: 'missing.json.enc', kind: 'document' }],
            remove: async (name, expected) => { await remove(name, expected); removed += 1; },
        };
        if (resumed) {
            f.interruptWrite(4);
            await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => local, remote, f.cache, f.statePort)).rejects.toThrow('interrupted');
            f.interruptWrite(null);
            f.writes.length = 0;
        }
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, remote, f.cache, f.statePort,
            ({ completed, total }) => events.push({ completed, total, writes: f.writes.length, removed }));
        const total = 3 + 1 + 1 + 1 + 1;
        expect(events.map((event) => event.total)).toEqual(events.map(() => total));
        expect(events.map((event) => event.completed)).toEqual(Array.from({ length: total + 1 }, (_, index) => index));
        expect(events.at(-1)).toMatchObject({ completed: total, removed: 1 });
        const attachmentWrite = f.writes.indexOf('attachments/file.txt') + 1;
        expect(events.some((event) => event.writes === attachmentWrite && event.completed > 4)).toBe(true);
        expect(events.some((event) => event.writes === f.writes.length && event.removed === 0)).toBe(true);
    });

    it('retains the upgrade journal after a final state failure and completes on retry', async () => {
        const f = await fixture();
        f.interruptState(true);
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort)).rejects.toThrow('state commit failed');
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
        f.interruptState(false);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
    });

    it('reads old vectors only through the explicit legacy decoder', async () => {
        for (const vector of legacyVectors) {
            const bytes = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
            const material = await deriveSyncKeyMaterial(vector.passphrase, bytes(vector.saltB64), vector.params);
            await expect(decryptSyncArtifact(bytes(vector.encryptedB64), material.key, undefined, { kind: 'document' })).rejects.toThrow('LEGACY');
            expect(await decryptLegacySyncArtifactForUpgrade(bytes(vector.encryptedB64), material.key)).toEqual(bytes(vector.plaintextB64));
        }
    });

    it('upgrades a hash-proven legacy plaintext attachment while retaining its exact bytes', async () => {
        const f = await fixture(local, true);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(await decryptSyncArtifact(f.files.get('attachments/file.txt')!, f.material.key,
            defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey: 'attachments/file.txt' })).toEqual(attachmentBytes);
        const digest = archiveIdentifier(f.material.key, attachmentBytes);
        const archive = f.files.get(`.mindwtr-legacy-${digest}.bin`)!;
        expect(archive).not.toEqual(attachmentBytes);
        expect(await decryptSyncArtifact(archive, f.material.key, defaultSyncCryptoPrimitives, { kind: 'recovery', artifactName: digest })).toEqual(attachmentBytes);
    });

    it('supports a trusted empty canonical library with settings and refuses an unavailable canonical reader', async () => {
        const empty = { ...local, tasks: [], settings: { language: 'en' as const } };
        const f = await fixture(empty);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => empty, f.remote, f.cache, f.statePort);
        expect(JSON.parse(new TextDecoder().decode(await decryptSyncArtifact(f.files.get('data.json.enc')!, f.material.key, undefined, { kind: 'document' }))))
            .toEqual(toRemoteSyncDocument(empty));
        const unavailable = await fixture();
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => {
            throw new Error('SYNC_ENCRYPTION_TRUSTED_LOCAL_REQUIRED');
        }, unavailable.remote, unavailable.cache, unavailable.statePort)).rejects.toThrow('TRUSTED_LOCAL_REQUIRED');
        expect(unavailable.writes).toEqual([]);
    });

    it('checks archive and encrypted-inventory capacity before the journal or any remote write', async () => {
        for (const cap of [100, 700]) {
            const f = await fixture();
            f.remote.maxEncryptedArtifactBytes = cap;
            await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort))
                .rejects.toThrow('ARTIFACT_CAPACITY');
            expect(f.writes).toEqual([]);
            expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
            expect(f.files.get('data.json.enc')).toEqual(f.originalDocument);
        }
    });

    it('fails fast on data.json.enc mismatch or wrong passphrase without listing or downloading attachments', async () => {
        const f = await fixture();
        const reads: string[] = [];
        let listCalls = 0;
        const trackedRemote: SyncEncryptionRemotePort = {
            ...f.remote,
            list: async () => {
                listCalls += 1;
                return f.remote.list();
            },
            read: async (name) => {
                reads.push(name);
                return f.remote.read(name);
            },
        };
        const divergedLocal: AppData = {
            ...local,
            tasks: [
                { ...local.tasks[0], title: 'Updated locally' },
                {
                    id: 'local-only-task',
                    title: 'Only on desktop',
                    status: 'inbox',
                    tags: [],
                    contexts: [],
                    createdAt: '2026-11-02T00:00:00Z',
                    updatedAt: '2026-11-02T00:00:00Z',
                },
            ],
            settings: { syncPreferences: { language: true }, language: 'es' },
        };
        let caught: unknown;
        try {
            await runUpgradeSyncEncryptionOverRemote('phrase', async () => divergedLocal, trackedRemote, f.cache, f.statePort);
        } catch (error) {
            caught = error;
        }
        expect(isSyncEncryptionReconciliationRequiredError(caught)).toBe(true);
        if (!isSyncEncryptionReconciliationRequiredError(caught)) throw new Error('expected reconciliation error');
        expect(caught.details).toEqual({
            reason: 'document-mismatch',
            canPublishTrustedLocal: true,
            documentDiff: {
                localOnlyTasks: 1,
                remoteOnlyTasks: 0,
                differingTasks: 1,
                localOnlyProjects: 0,
                remoteOnlyProjects: 0,
                differingProjects: 0,
                localOnlySections: 0,
                remoteOnlySections: 0,
                differingSections: 0,
                localOnlyAreas: 0,
                remoteOnlyAreas: 0,
                differingAreas: 0,
                localOnlyPeople: 0,
                remoteOnlyPeople: 0,
                differingPeople: 0,
                settingsDiffer: true,
            },
        });
        expect(listCalls).toBe(0);
        expect(reads).toEqual(['data.json.enc']);

        reads.length = 0;
        await expect(runUpgradeSyncEncryptionOverRemote('wrong-phrase', async () => local, trackedRemote, f.cache, f.statePort))
            .rejects.toThrow();
        expect(listCalls).toBe(0);
        expect(reads).toEqual(['data.json.enc']);
    });

    it('publishes trusted local data in format 2 while archiving legacy remote files when explicitly confirmed', async () => {
        const f = await fixture();
        const divergedLocal: AppData = {
            ...local,
            tasks: [
                { ...local.tasks[0], title: 'Trusted local edit' },
                {
                    id: 'local-only-task',
                    title: 'New local task',
                    status: 'next',
                    tags: [],
                    contexts: [],
                    createdAt: '2026-11-02T00:00:00Z',
                    updatedAt: '2026-11-02T00:00:00Z',
                },
            ],
        };
        await runUpgradeSyncEncryptionOverRemote(
            'phrase',
            async () => divergedLocal,
            f.remote,
            f.cache,
            f.statePort,
            undefined,
            defaultSyncCryptoPrimitives,
            { allowTrustedLocalPublish: true },
        );
        for (const original of [f.originalDocument, f.originalAttachment, utf8('untrusted old backup bytes')]) {
            const digest = archiveIdentifier(f.material.key, original);
            const archive = f.files.get(`.mindwtr-legacy-${digest}.bin`)!;
            expect(await decryptSyncArtifact(archive, f.material.key, defaultSyncCryptoPrimitives, { kind: 'recovery', artifactName: digest })).toEqual(original);
        }
        expect(JSON.parse(new TextDecoder().decode(await decryptSyncArtifact(f.files.get('data.json.enc')!, f.material.key, undefined, { kind: 'document' }))))
            .toEqual(toRemoteSyncDocument(divergedLocal));
        expect(await decryptSyncArtifact(f.files.get('attachments/file.txt')!, f.material.key, defaultSyncCryptoPrimitives,
            { kind: 'attachment', cloudKey: 'attachments/file.txt' })).toEqual(attachmentBytes);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
    });

    it('still refuses missing remote, corrupt remote, unhashed attachments, and attachment hash mismatches even with trusted-local confirmation', async () => {
        const missing = await fixture();
        missing.files.delete('data.json.enc');
        await expect(runUpgradeSyncEncryptionOverRemote(
            'phrase', async () => local, missing.remote, missing.cache, missing.statePort, undefined, defaultSyncCryptoPrimitives, { allowTrustedLocalPublish: true },
        )).rejects.toMatchObject({
            details: { reason: 'remote-missing', canPublishTrustedLocal: false },
        });

        const corrupt = await fixture();
        corrupt.files.set('data.json.enc', await legacySeal(utf8('not json'), corrupt.material.key, corrupt.material.salt));
        await expect(runUpgradeSyncEncryptionOverRemote(
            'phrase', async () => local, corrupt.remote, corrupt.cache, corrupt.statePort, undefined, defaultSyncCryptoPrimitives, { allowTrustedLocalPublish: true },
        )).rejects.toMatchObject({
            details: { reason: 'remote-invalid', canPublishTrustedLocal: false },
        });

        const unhashed = await fixture();
        let unhashedLists = 0;
        const unhashedRemote: SyncEncryptionRemotePort = {
            ...unhashed.remote,
            list: async () => { unhashedLists += 1; return unhashed.remote.list(); },
        };
        const unhashedLocal: AppData = {
            ...local,
            tasks: [{ ...local.tasks[0], attachments: [{ ...local.tasks[0].attachments![0], fileHash: undefined }] }],
        };
        await expect(runUpgradeSyncEncryptionOverRemote(
            'phrase', async () => unhashedLocal, unhashedRemote, unhashed.cache, unhashed.statePort, undefined, defaultSyncCryptoPrimitives, { allowTrustedLocalPublish: true },
        )).rejects.toMatchObject({
            details: { reason: 'attachment-missing-or-unhashed', canPublishTrustedLocal: false, missingOrUnhashedAttachments: 1 },
        });
        expect(unhashedLists).toBe(0);

        const mismatched = await fixture();
        mismatched.files.set('attachments/file.txt', await legacySeal(utf8('tampered bytes'), mismatched.material.key, mismatched.material.salt));
        await expect(runUpgradeSyncEncryptionOverRemote(
            'phrase', async () => local, mismatched.remote, mismatched.cache, mismatched.statePort, undefined, defaultSyncCryptoPrimitives, { allowTrustedLocalPublish: true },
        )).rejects.toMatchObject({
            details: { reason: 'attachment-hash-mismatch', canPublishTrustedLocal: false, mismatchedAttachments: 1 },
        });
        expect(mismatched.writes).toEqual([]);
    });

    it('unlocks without overwriting when another device already upgraded remote to format 2', async () => {
        const f = await fixture();
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        const beforeFiles = new Map(f.files);
        const writeCount = f.writes.length;
        const secondDeviceLocal: AppData = {
            ...local,
            tasks: [...local.tasks, {
                id: 'ipad-only-task',
                title: 'Edited on iPad',
                status: 'inbox',
                tags: [],
                contexts: [],
                createdAt: '2026-11-03T00:00:00Z',
                updatedAt: '2026-11-03T00:00:00Z',
            }],
        };
        await f.statePort.write({ state: 'enabled' });
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => secondDeviceLocal, f.remote, f.cache, f.statePort);
        expect(f.files).toEqual(beforeFiles);
        expect(f.writes).toHaveLength(writeCount);
        expect(f.statePort.read()).toMatchObject({ state: 'enabled', confirmedFormatVersion: 2 });
    });

    it('finishes an interrupted upgrade locally when another device already upgraded every remote entry', async () => {
        const f = await fixture();
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        const beforeFiles = new Map(f.files);
        const writeCount = f.writes.length;
        await f.statePort.write({ state: 'enabled', incompleteTransition: 'upgrade' });
        const savedKeys: Uint8Array[] = [];
        const cache = { ...f.cache, setKey: async (key: Uint8Array) => { savedKeys.push(key); } };
        const secondDeviceLocal: AppData = {
            ...local,
            tasks: [...local.tasks, {
                id: 'desktop-only-task', title: 'Edited on desktop', status: 'inbox', tags: [], contexts: [],
                createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z',
            }],
        };
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => secondDeviceLocal, f.remote, cache, f.statePort))
            .resolves.toMatchObject({ outcome: 'finished-remote-upgraded' });
        expect(f.files).toEqual(beforeFiles);
        expect(f.writes).toHaveLength(writeCount);
        expect(savedKeys).toEqual([f.material.key]);
        expect(f.statePort.read()).toEqual({
            state: 'enabled', discoveredSalt: bytesToHex(f.material.salt), discoveredParams: f.material.params, confirmedFormatVersion: 2,
        });
    });

    it('keeps refusing an interrupted upgrade with differing documents while a remote entry is still format 1', async () => {
        const f = await fixture();
        const originalAttachment = f.files.get('attachments/file.txt');
        f.files.set('data.json.enc', await encryptSyncArtifact(utf8(JSON.stringify(toRemoteSyncDocument(local))), f.material,
            defaultSyncCryptoPrimitives, { kind: 'document' }));
        await f.statePort.write({ state: 'enabled', incompleteTransition: 'upgrade' });
        const diverged: AppData = { ...local, tasks: [{ ...local.tasks[0], title: 'Changed on desktop' }] };
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => diverged, f.remote, f.cache, f.statePort))
            .rejects.toMatchObject({ details: { reason: 'document-mismatch', canPublishTrustedLocal: true } });
        expect(f.writes).toEqual([]);
        expect(f.files.get('attachments/file.txt')).toEqual(originalAttachment);
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
    });

    it('keeps refusing an interrupted upgrade when a format 2 remote entry does not open with this key', async () => {
        const f = await fixture();
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        const foreign = await deriveSyncKeyMaterial('other phrase', f.material.salt, params);
        f.files.set('attachments/file.txt', await encryptSyncArtifact(attachmentBytes, foreign, defaultSyncCryptoPrimitives,
            { kind: 'attachment', cloudKey: 'attachments/file.txt' }));
        const writeCount = f.writes.length;
        await f.statePort.write({ state: 'enabled', incompleteTransition: 'upgrade' });
        const diverged: AppData = { ...local, tasks: [{ ...local.tasks[0], title: 'Changed on desktop' }] };
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => diverged, f.remote, f.cache, f.statePort))
            .rejects.toMatchObject({ details: { reason: 'document-mismatch' } });
        expect(f.writes).toHaveLength(writeCount);
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
    });

    it('keeps an attachment that only the replaced remote library references when publishing this device library', async () => {
        const f = await fixture(remoteWithOtherDevice, false, async (m) => [
            ['attachments/phone.txt', await legacySeal(otherDeviceBytes, m.key, m.salt)],
        ]);
        const result = await runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, defaultSyncCryptoPrimitives, trustedLocalPublish);
        const kept = f.files.get('attachments/phone.txt')!;
        expect(formatVersionOf(kept)).toBe(2);
        expect(await openAttachment(kept, f.material.key, 'attachments/phone.txt')).toEqual(otherDeviceBytes);
        expect(result).toMatchObject({ outcome: 'upgraded', remoteOnlyAttachments: 1, unverifiedAttachments: 0 });
        await expect(openAttachment(kept, f.material.key, 'attachments/file.txt')).rejects.toThrow();
        expect(await openAttachment(f.files.get('attachments/file.txt')!, f.material.key, 'attachments/file.txt')).toEqual(attachmentBytes);
        expect(JSON.parse(new TextDecoder().decode(await decryptSyncArtifact(f.files.get('data.json.enc')!, f.material.key, undefined, { kind: 'document' }))))
            .toEqual(toRemoteSyncDocument(trustedLocalEdit));
        expect(f.files.has('data.json.enc.bak')).toBe(false);
        expect([...f.files.values()].map(formatVersionOf).every((version) => version === 2)).toBe(true);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
        const completedBytes = new Map(f.files);
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort))
            .resolves.toMatchObject({ outcome: 'already-upgraded' });
        expect(f.files).toEqual(completedBytes);
    });

    it.each([{}, trustedLocalPublish])('keeps the other device attachment when a trusted-local publish resumes after interrupted cleanup (retry %o)', async (retryOptions) => {
        const f = await fixture(remoteWithOtherDevice, false, async (m) => [
            ['attachments/phone.txt', await legacySeal(otherDeviceBytes, m.key, m.salt)],
        ]);
        f.interruptCleanup(true);
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, defaultSyncCryptoPrimitives, trustedLocalPublish)).rejects.toThrow('interrupted');
        expect(f.statePort.read()?.incompleteTransition).toBe('upgrade');
        f.interruptCleanup(false);
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, defaultSyncCryptoPrimitives, retryOptions);
        expect(await openAttachment(f.files.get('attachments/phone.txt')!, f.material.key, 'attachments/phone.txt')).toEqual(otherDeviceBytes);
        expect(f.files.has('data.json.enc.bak')).toBe(false);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
    });

    it('removes an old-format file no library references and keeps a format 2 upload whose task is not published yet', async () => {
        const orphanBytes = utf8('attachment deleted long ago');
        const pendingBytes = utf8('uploaded before its task synced');
        let pending: Uint8Array | undefined;
        const f = await fixture(local, false, async (m) => {
            pending = await encryptSyncArtifact(pendingBytes, m, defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey: 'attachments/pending.txt' });
            return [['attachments/orphan.txt', await legacySeal(orphanBytes, m.key, m.salt)], ['attachments/pending.txt', pending]];
        });
        const orphan = f.files.get('attachments/orphan.txt')!;
        const result = await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(f.files.get('attachments/pending.txt')).toEqual(pending);
        expect(f.files.has('attachments/orphan.txt')).toBe(false);
        const digest = archiveIdentifier(f.material.key, orphan);
        expect(await decryptSyncArtifact(f.files.get(`.mindwtr-legacy-${digest}.bin`)!, f.material.key, defaultSyncCryptoPrimitives,
            { kind: 'recovery', artifactName: digest })).toEqual(orphan);
        expect(f.files.has('data.json.enc.bak')).toBe(false);
        expect(result).toMatchObject({ outcome: 'upgraded', remoteOnlyAttachments: 0, unverifiedAttachments: 0, unreferencedAttachments: 1 });
    });

    it.each([
        { source: 'format 1', hash: 'matching', expected: 'rewritten' },
        { source: 'format 1', hash: 'missing', expected: 'removed' },
        { source: 'format 1', hash: 'other', expected: 'removed' },
        { source: 'plaintext', hash: 'matching', expected: 'rewritten' },
        { source: 'plaintext', hash: 'missing', expected: 'removed' },
        { source: 'plaintext', hash: 'other', expected: 'removed' },
        { source: 'format 2', hash: 'matching', expected: 'in place' },
        { source: 'format 2', hash: 'missing', expected: 'in place' },
        { source: 'format 2', hash: 'other', expected: 'removed' },
        { source: 'format 2 under another passphrase', hash: 'matching', expected: 'removed' },
    ] as const)('handles a remote-only $source attachment with a $hash hash as $expected', async ({ source, hash, expected }) => {
        const fileHash = hash === 'matching' ? bytesToHex(sha256(otherDeviceBytes))
            : hash === 'other' ? bytesToHex(sha256(utf8('other bytes'))) : undefined;
        const remoteLibrary: AppData = { ...local, tasks: [...local.tasks, {
            ...otherDeviceTask, attachments: [{ ...otherDeviceTask.attachments![0], fileHash }],
        }] };
        let original = otherDeviceBytes;
        const f = await fixture(remoteLibrary, false, async (m) => {
            const context = { kind: 'attachment' as const, cloudKey: 'attachments/phone.txt' };
            if (source === 'format 1') original = await legacySeal(otherDeviceBytes, m.key, m.salt);
            if (source === 'format 2') original = await encryptSyncArtifact(otherDeviceBytes, m, defaultSyncCryptoPrimitives, context);
            if (source === 'format 2 under another passphrase') {
                original = await encryptSyncArtifact(otherDeviceBytes, await deriveSyncKeyMaterial('other phrase', m.salt, params),
                    defaultSyncCryptoPrimitives, context);
            }
            return [['attachments/phone.txt', original]];
        });
        const result = await runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, defaultSyncCryptoPrimitives, trustedLocalPublish);
        const kept = f.files.get('attachments/phone.txt');
        if (expected === 'removed') {
            expect(kept).toBeUndefined();
            const digest = archiveIdentifier(f.material.key, original);
            expect(await decryptSyncArtifact(f.files.get(`.mindwtr-legacy-${digest}.bin`)!, f.material.key, defaultSyncCryptoPrimitives,
                { kind: 'recovery', artifactName: digest })).toEqual(original);
            expect([...f.files.values()].map(formatVersionOf).every((version) => version === 2)).toBe(true);
            expect(result).toMatchObject({ outcome: 'upgraded', remoteOnlyAttachments: 0, unverifiedAttachments: 1, unreferencedAttachments: 0 });
            return;
        }
        expect(await openAttachment(kept!, f.material.key, 'attachments/phone.txt')).toEqual(otherDeviceBytes);
        expect(f.writes.includes('attachments/phone.txt')).toBe(expected === 'rewritten');
        if (expected === 'in place') expect(kept).toEqual(original);
        expect(result).toMatchObject({ outcome: 'upgraded', remoteOnlyAttachments: 1, unverifiedAttachments: 0, unreferencedAttachments: 0 });
    });

    it('stops before any remote write when opening a remote-only attachment fails for a reason other than the key', async () => {
        const f = await fixture(remoteWithOtherDevice, false, async (m) => [
            ['attachments/phone.txt', await legacySeal(otherDeviceBytes, m.key, m.salt)],
        ]);
        const before = new Map(f.files);
        let failed = false;
        const prims = { ...defaultSyncCryptoPrimitives, aesGcmOpen: async (key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad: Uint8Array) => {
            if (!failed && sealed.length === otherDeviceBytes.length + 16) {
                failed = true;
                throw new Error('Crypto bridge is unavailable or at capacity');
            }
            return defaultSyncCryptoPrimitives.aesGcmOpen(key, nonce, sealed, aad);
        } };
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, prims, trustedLocalPublish)).rejects.toThrow('unavailable or at capacity');
        expect(failed).toBe(true);
        expect(f.writes).toEqual([]);
        expect(f.files).toEqual(before);
    });

    it('archives and removes an unreferenced format 2 attachment that does not open under its own name with this key', async () => {
        const f = await fixture(local, false, async (m) => [
            ['attachments/foreign.txt', await encryptSyncArtifact(utf8('foreign'), await deriveSyncKeyMaterial('other phrase', m.salt, params),
                defaultSyncCryptoPrimitives, { kind: 'attachment', cloudKey: 'attachments/foreign.txt' })],
            ['attachments/renamed.txt', await encryptSyncArtifact(utf8('renamed'), m, defaultSyncCryptoPrimitives,
                { kind: 'attachment', cloudKey: 'attachments/elsewhere.txt' })],
        ]);
        const foreign = f.files.get('attachments/foreign.txt')!;
        const result = await runUpgradeSyncEncryptionOverRemote('phrase', async () => local, f.remote, f.cache, f.statePort);
        expect(f.files.has('attachments/foreign.txt')).toBe(false);
        expect(f.files.has('attachments/renamed.txt')).toBe(false);
        const digest = archiveIdentifier(f.material.key, foreign);
        expect(await decryptSyncArtifact(f.files.get(`.mindwtr-legacy-${digest}.bin`)!, f.material.key, defaultSyncCryptoPrimitives,
            { kind: 'recovery', artifactName: digest })).toEqual(foreign);
        expect(result).toMatchObject({ outcome: 'upgraded', unreferencedAttachments: 0 });
    });

    it('refuses before any write when a remote-only attachment is larger than the backend accepts', async () => {
        const large = new Uint8Array(4096).fill(7);
        const remoteLibrary: AppData = { ...local, tasks: [...local.tasks, {
            ...otherDeviceTask, attachments: [{ ...otherDeviceTask.attachments![0], fileHash: bytesToHex(sha256(large)) }],
        }] };
        const f = await fixture(remoteLibrary, false, async (m) => [['attachments/phone.txt', await legacySeal(large, m.key, m.salt)]]);
        f.remote.maxEncryptedArtifactBytes = 2048;
        await expect(runUpgradeSyncEncryptionOverRemote('phrase', async () => trustedLocalEdit, f.remote, f.cache, f.statePort,
            undefined, defaultSyncCryptoPrimitives, trustedLocalPublish)).rejects.toThrow('ARTIFACT_CAPACITY');
        expect(f.writes).toEqual([]);
        expect(f.statePort.read()?.incompleteTransition).toBeUndefined();
    });
});
