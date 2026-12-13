import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
    defaultSyncCryptoPrimitives, decryptSyncArtifact, deriveSyncKeyMaterial,
    encryptSyncArtifact, decryptLegacySyncArtifactForUpgrade,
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

async function fixture(source: AppData = local, plaintextAttachment = false) {
    const material = await deriveSyncKeyMaterial('phrase', new Uint8Array(16).fill(4), params);
    const originalDocument = await legacySeal(utf8(JSON.stringify(toRemoteSyncDocument(source))), material.key, material.salt);
    const originalAttachment = plaintextAttachment ? attachmentBytes : await legacySeal(attachmentBytes, material.key, material.salt);
    const files = new Map([['data.json.enc', originalDocument], ['attachments/file.txt', originalAttachment],
        ['data.json.enc.bak', utf8('untrusted old backup bytes')]]);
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
        await runUpgradeSyncEncryptionOverRemote('phrase', async () => secondDeviceLocal, f.remote, f.cache, f.statePort);
        expect(f.files).toEqual(beforeFiles);
        expect(f.writes).toHaveLength(writeCount);
        expect(f.statePort.read()?.state).toBe('enabled');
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
            .resolves.toBe('finished-remote-upgraded');
        expect(f.files).toEqual(beforeFiles);
        expect(f.writes).toHaveLength(writeCount);
        expect(savedKeys).toEqual([f.material.key]);
        expect(f.statePort.read()).toEqual({
            state: 'enabled', discoveredSalt: bytesToHex(f.material.salt), discoveredParams: f.material.params,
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
});
