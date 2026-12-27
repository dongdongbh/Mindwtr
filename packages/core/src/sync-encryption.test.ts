import { describe, expect, it, vi } from 'vitest';
import {
    SyncEncryptionTerminalError,
    SyncEncryptionRemoteConflictError,
    SyncEncryptionRemoteVersionUnavailableError,
    buildSyncLocationScope,
    decryptRemoteArtifactOrThrow,
    detectForeignSaltArtifact,
    getSyncEncryptionStatusFromLocalState,
    isSyncEncryptionStateBlocked,
    markRemoteEncryptionDiscovered,
    markRemotePlaintextDiscovered,
    restoreVerifiedRemoteEncryption,
    reaffirmRemoteEncryptionNoKey,
    runChangeSyncEncryptionPassphraseOverRemote,
    runDisableSyncEncryptionLocalOnly,
    runDisableSyncEncryptionOverRemote,
    runEnableSyncEncryptionLocalOnly,
    runEnableSyncEncryptionOverRemote,
    runProvideSyncEncryptionPassphraseOverRemote,
    syncEncryptedArtifactName,
    syncPlaintextArtifactName,
    type SyncEncryptionKeyCachePort,
    type SyncEncryptionLocalState,
    type SyncEncryptionLocalStatePort,
    type SyncEncryptionRemoteEntry,
    type SyncEncryptionRemotePort,
} from './sync-encryption';
import { SYNC_CRYPTO_DEFAULT_KDF_PARAMS, encryptSyncArtifact, deriveSyncKeyMaterial } from './sync-crypto';


const FAST_KDF = { mKib: 8, t: 1, p: 1 };

describe('verified encrypted remote recovery (#1293)', () => {
    it('repairs only a matching stale marker, preserves material, and propagates save failure', async () => {
        const material = { key: new Uint8Array(32), salt: new Uint8Array([1, 2]), params: FAST_KDF };
        const stale: SyncEncryptionLocalState = {
            state: 'remote-plaintext', discoveredScope: 'webdav-scope',
            discoveredSalt: '0102', discoveredParams: FAST_KDF,
        };
        let value = { ...stale };
        const write = vi.fn((next) => { value = next; });
        const port = { read: () => value, write };
        for (const change of [
            { state: 'off' as const },
            { discoveredScope: 'other' },
            { discoveredSalt: '0304' },
            { discoveredParams: { ...FAST_KDF, t: 2 } },
            { incompleteTransition: 'disable' as const },
        ]) {
            value = { ...stale, ...change };
            expect(await restoreVerifiedRemoteEncryption(port, material, 'webdav-scope')).toBe(false);
        }
        value = { ...stale };
        expect(await restoreVerifiedRemoteEncryption(port, material, null)).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(await restoreVerifiedRemoteEncryption(port, material, 'webdav-scope')).toBe(true);
        expect(value).toEqual({ ...stale, state: 'enabled' });
        expect(await restoreVerifiedRemoteEncryption(port, material, 'webdav-scope')).toBe(false);
        value = { ...stale };
        await expect(restoreVerifiedRemoteEncryption({
            read: () => value, write: async () => { throw new Error('disk full'); },
        }, material, 'webdav-scope')).rejects.toThrow('disk full');
    });
});

function createFakeRemote(seed: Record<string, { bytes: Uint8Array; kind: 'document' | 'attachment' }> = {}): SyncEncryptionRemotePort & {
    store: Map<string, Uint8Array>;
    kinds: Map<string, 'document' | 'attachment'>;
    peerWrite(name: string, bytes: Uint8Array): void;
} {
    const store = new Map<string, Uint8Array>();
    const kinds = new Map<string, 'document' | 'attachment'>();
    const versions = new Map<string, number>();
    for (const [name, entry] of Object.entries(seed)) {
        store.set(name, entry.bytes);
        kinds.set(name, entry.kind);
        versions.set(name, 1);
    }
    const versionFor = (name: string): string | null => store.has(name) ? `v${versions.get(name) ?? 1}` : null;
    const peerWrite = (name: string, bytes: Uint8Array): void => {
        store.set(name, bytes);
        versions.set(name, (versions.get(name) ?? 0) + 1);
        if (!kinds.has(name)) kinds.set(name, name.startsWith('attachments/') ? 'attachment' : 'document');
    };
    return {
        store,
        kinds,
        peerWrite,
        async list(): Promise<SyncEncryptionRemoteEntry[]> {
            return [...store.keys()].map((name) => ({ name, kind: kinds.get(name) ?? 'document' }));
        },
        async read(name) {
            return { bytes: store.has(name) ? store.get(name)! : null, version: versionFor(name) };
        },
        async write(name, bytes, expectedVersion) {
            if (versionFor(name) !== expectedVersion) throw new SyncEncryptionRemoteConflictError();
            peerWrite(name, bytes);
        },
        async remove(name, expectedVersion) {
            if (versionFor(name) !== expectedVersion) throw new SyncEncryptionRemoteConflictError();
            store.delete(name);
            kinds.delete(name);
            versions.delete(name);
        },
    };
}

function createFakeKeyCache(): SyncEncryptionKeyCachePort & { current: Uint8Array | null } {
    const cache: { current: Uint8Array | null } = { current: null };
    return {
        current: null,
        async getKey() {
            return cache.current;
        },
        async setKey(key) {
            cache.current = key;
            (this as { current: Uint8Array | null }).current = key;
        },
        async clearKey() {
            cache.current = null;
            (this as { current: Uint8Array | null }).current = null;
        },
    };
}

function createFakeLocalState(): SyncEncryptionLocalStatePort & { value: SyncEncryptionLocalState | null } {
    const holder: { value: SyncEncryptionLocalState | null } = { value: null };
    return {
        get value() {
            return holder.value;
        },
        read() {
            return holder.value;
        },
        write(state) {
            holder.value = state;
        },
    } as SyncEncryptionLocalStatePort & { value: SyncEncryptionLocalState | null };
}

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytesToHexForTest = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const hexToBytesForTest = (hex: string): Uint8Array => Uint8Array.from(
    { length: hex.length / 2 },
    (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
);


import artifactNameFixture from './__fixtures__/sync-crypto/artifact-names.json';

describe('sync encryption artifact naming', () => {
    it('matches the shared cross-language fixture in both directions', () => {
        expect(artifactNameFixture.length).toBeGreaterThan(0);
        for (const { plain, encrypted } of artifactNameFixture) {
            expect(syncEncryptedArtifactName(plain)).toBe(encrypted);
            expect(syncPlaintextArtifactName(encrypted)).toBe(plain);
        }
    });

    it('is inverted exactly by syncPlaintextArtifactName', () => {
        for (const name of ['data.json', 'data.json.bak', 'data.json.tmp', 'x.json.previous', 'data.json.bak.previous']) {
            expect(syncPlaintextArtifactName(syncEncryptedArtifactName(name))).toBe(name);
        }
    });

    it('leaves a name with no marker untouched', () => {
        expect(syncPlaintextArtifactName('data.json')).toBe('data.json');
    });
});

describe('local-only transitions (no configured backend, #1001)', () => {
    it('enable derives fresh material, caches the key, and persists enabled', async () => {
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        const result = await runEnableSyncEncryptionLocalOnly('correct horse', keyCache, localState, undefined, FAST_KDF);

        expect(keyCache.current).not.toBeNull();
        expect(localState.value?.state).toBe('enabled');
        expect(localState.value?.discoveredSalt).toHaveLength(32);
        expect(localState.value?.discoveredParams).toEqual(FAST_KDF);


        const rederived = await deriveSyncKeyMaterial('correct horse', result.salt, FAST_KDF);
        expect([...rederived.key]).toEqual([...keyCache.current!]);
    });

    it('enable refuses every state that describes a known remote', async () => {
        for (const state of ['enabled', 'remote-encrypted-no-key', 'remote-plaintext'] as const) {
            const keyCache = createFakeKeyCache();
            const localState = createFakeLocalState();
            localState.write({ state });
            await expect(
                runEnableSyncEncryptionLocalOnly('pw', keyCache, localState, undefined, FAST_KDF),
            ).rejects.toThrow('requires the off state');
            expect(keyCache.current).toBeNull();
            expect(localState.value?.state).toBe(state);
        }
    });

    it('disable clears the key and state without any remote', async () => {
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionLocalOnly('pw', keyCache, localState, undefined, FAST_KDF);

        await runDisableSyncEncryptionLocalOnly(keyCache, localState);

        expect(keyCache.current).toBeNull();
        expect(localState.value).toBeNull();
    });

    it('local-only disable retains the key when disabled-state persistence fails', async () => {
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionLocalOnly('pw', keyCache, localState, undefined, FAST_KDF);
        const enabledState = structuredClone(localState.value);
        const writeState = localState.write.bind(localState);
        let failDisabledStateWrite = true;
        localState.write = async (state) => {
            if (state === null && failDisabledStateWrite) throw new Error('simulated state persistence failure');
            await writeState(state);
        };

        await expect(runDisableSyncEncryptionLocalOnly(keyCache, localState))
            .rejects.toThrow('simulated state persistence failure');

        expect(localState.value).toEqual(enabledState);
        expect(await keyCache.getKey()).not.toBeNull();

        failDisabledStateWrite = false;
        await runDisableSyncEncryptionLocalOnly(keyCache, localState);
        expect(localState.value).toBeNull();
        expect(await keyCache.getKey()).toBeNull();
    });
});

describe('runEnableSyncEncryptionOverRemote', () => {
    it.each([
        ['later attachment', {
            'attachments/a.png': { bytes: utf8('a'), kind: 'attachment' as const },
            'attachments/z.png': { bytes: utf8('eleven bytes'), kind: 'attachment' as const },
            'data.json': { bytes: utf8('a'), kind: 'document' as const },
        }],
        ['base document after an attachment', {
            'attachments/a.png': { bytes: utf8('a'), kind: 'attachment' as const },
            'data.json': { bytes: utf8('eleven bytes'), kind: 'document' as const },
        }],
    ])('refuses an oversized %s before any journal, key, or artifact write', async (_description, seed) => {
        const remote = Object.assign(createFakeRemote(seed), { maxEncryptedArtifactBytes: 80 });
        const original = new Map(remote.store);
        const write = vi.spyOn(remote, 'write');
        const remove = vi.spyOn(remote, 'remove');
        const keyCache = createFakeKeyCache();
        const setKey = vi.spyOn(keyCache, 'setKey');
        const localState = createFakeLocalState();
        const writeState = vi.spyOn(localState, 'write');

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toThrow('SYNC_ENCRYPTION_ARTIFACT_CAPACITY');

        expect(remote.store).toEqual(original);
        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(setKey).not.toHaveBeenCalled();
        expect(writeState).not.toHaveBeenCalled();
    });

    it('accepts the exact encrypted-output boundary', async () => {
        const remote = Object.assign(createFakeRemote({
            'attachments/a.png': { bytes: utf8('ten letters'), kind: 'attachment' },
            'data.json': { bytes: utf8('ten letters'), kind: 'document' },
        }), { maxEncryptedArtifactBytes: 81 });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        );

        expect(remote.store.get('attachments/a.png')).toHaveLength(81);
        expect(remote.store.get('data.json.enc')).toHaveLength(81);
        expect(localState.value?.state).toBe('enabled');
    });

    it('uses authenticated plaintext size for an interrupted encrypted generation before rewrapping', async () => {
        const base = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(1), FAST_KDF);
        const abandoned = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(2), FAST_KDF);
        const remote = Object.assign(createFakeRemote({
            'data.json.enc': { bytes: await encryptSyncArtifact(utf8('a'), base, undefined, { kind: 'document' }), kind: 'document' },
            'attachments/a.png': { bytes: await encryptSyncArtifact(utf8('eleven bytes'), abandoned, undefined, { kind: 'attachment', cloudKey: 'attachments/a.png' }), kind: 'attachment' },
        }), { maxEncryptedArtifactBytes: 80 });
        const original = new Map(remote.store);
        const write = vi.spyOn(remote, 'write');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const writeState = vi.spyOn(localState, 'write');

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toThrow('SYNC_ENCRYPTION_ARTIFACT_CAPACITY');
        expect(remote.store).toEqual(original);
        expect(write).not.toHaveBeenCalled();
        expect(writeState).not.toHaveBeenCalled();
        expect(keyCache.current).toBeNull();
    });

    it('uses canonical encrypted size, ignoring verified provider padding on an unchanged generation', async () => {
        const material = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(3), FAST_KDF);
        const sealed = await encryptSyncArtifact(utf8('a'), material, undefined, { kind: 'document' });
        const padded = new Uint8Array(sealed.length + 9);
        padded.set(sealed);
        padded.fill(0x20, sealed.length);
        const remote = Object.assign(createFakeRemote({
            'data.json.enc': { bytes: padded, kind: 'document' },
        }), { maxEncryptedArtifactBytes: sealed.length });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        );
        expect(remote.store.get('data.json.enc')).toEqual(padded);
        expect(localState.value?.state).toBe('enabled');
    });

    it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
        'rejects invalid host output capacity %s before reading or mutating remote', async (capacity) => {
            const remote = Object.assign(createFakeRemote(), { maxEncryptedArtifactBytes: capacity });
            const list = vi.spyOn(remote, 'list');
            const keyCache = createFakeKeyCache();
            const localState = createFakeLocalState();

            await expect(runEnableSyncEncryptionOverRemote(
                'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
            )).rejects.toThrow('maxEncryptedArtifactBytes');
            expect(list).not.toHaveBeenCalled();
            expect(keyCache.current).toBeNull();
            expect(localState.value).toBeNull();
        },
    );

    it('fails before remote or local commit when existing bytes have no safe backend version', async () => {
        const original = utf8('{"tasks":[]}');
        const remote = createFakeRemote({
            'data.json': { bytes: original, kind: 'document' },
        });
        const originalRead = remote.read.bind(remote);
        remote.read = async (name) => {
            const result = await originalRead(name);
            return result.bytes ? { ...result, version: null } : result;
        };
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);

        expect(remote.store.get('data.json')).toEqual(original);
        expect(remote.store.has('data.json.enc')).toBe(false);
        expect(keyCache.current).toBeNull();
        expect(localState.value).toBeNull();
    });

    it('preflights every listed version before writing an earlier attachment', async () => {
        const remote = createFakeRemote({
            'attachments/first.png': { bytes: utf8('FIRST'), kind: 'attachment' },
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const originalRead = remote.read.bind(remote);
        remote.read = async (name) => {
            const result = await originalRead(name);
            return name === 'data.json' && result.bytes ? { ...result, version: null } : result;
        };
        const write = vi.spyOn(remote, 'write');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);

        expect(write).not.toHaveBeenCalled();
        expect(text(remote.store.get('attachments/first.png')!)).toBe('FIRST');
        expect(keyCache.current).toBeNull();
        expect(localState.value).toBeNull();
    });

    it('leaves a post-write missing-version failure resumable instead of committing local state', async () => {
        const remote = createFakeRemote({
            'attachments/first.png': { bytes: utf8('FIRST'), kind: 'attachment' },
        });
        const originalRead = remote.read.bind(remote);
        let reads = 0;
        remote.read = async (name) => {
            const result = await originalRead(name);
            reads += 1;
            return reads > 1 && result.bytes ? { ...result, version: null } : result;
        };
        const write = vi.spyOn(remote, 'write');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);

        expect(write).toHaveBeenCalledOnce();
        expect(keyCache.current).toBeNull();
        expect(localState.value).toEqual({ state: 'off', incompleteTransition: 'enable' });
    });

    it('migrates data + bak + snapshot + attachment, verifies, then deletes plaintext', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'data.json.bak': { bytes: utf8('{"tasks":["old"]}'), kind: 'document' },
            'snapshot-1.json': { bytes: utf8('{"snap":1}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await runEnableSyncEncryptionOverRemote('correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF);


        expect(remote.store.has('data.json')).toBe(false);
        expect(remote.store.has('data.json.bak')).toBe(false);
        expect(remote.store.has('snapshot-1.json')).toBe(false);
        expect(remote.store.has('data.json.enc')).toBe(true);
        expect(remote.store.has('data.json.enc.bak')).toBe(true);
        expect(remote.store.has('snapshot-1.json.enc')).toBe(true);
        expect(remote.store.has('attachments/a1.png')).toBe(true);

        expect(localState.value?.state).toBe('enabled');
        const key = await keyCache.getKey();
        expect(key).not.toBeNull();

        const decryptedData = await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key!, undefined, { kind: 'document' });
        expect(text(decryptedData)).toBe('{"tasks":[]}');
        const decryptedAttachment = await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a1.png')!, key!, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' });
        expect(text(decryptedAttachment)).toBe('PNGBYTES');
    });

    it('is resumable: a mid-transition crash leaves both generations, and a re-run finishes with the same key', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'data.json.bak': { bytes: utf8('{"tasks":["old"]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();


        const material = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(7), FAST_KDF);
        const sealedBak = await encryptSyncArtifact(remote.store.get('data.json.bak')!, material, undefined, { kind: 'document' });
        remote.store.set('data.json.enc.bak', sealedBak);
        remote.kinds.set('data.json.enc.bak', 'document');


        await runEnableSyncEncryptionOverRemote('correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF);

        expect(remote.store.has('data.json.bak')).toBe(false);
        expect(remote.store.has('data.json')).toBe(false);
        expect(remote.store.has('data.json.enc')).toBe(true);
        expect(remote.store.has('data.json.enc.bak')).toBe(true);


        const key = (await keyCache.getKey())!;
        const decrypted = await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' });
        expect(text(decrypted)).toBe('{"tasks":[]}');
    });

    it('authenticates an interrupted encrypted generation before a wrong passphrase can mutate attachments', async () => {
        const material = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(7), FAST_KDF);
        const encryptedDocument = await encryptSyncArtifact(utf8('{"tasks":[]}'), material, undefined, { kind: 'document' });
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'data.json.enc': { bytes: encryptedDocument, kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const write = vi.spyOn(remote, 'write');
        const remove = vi.spyOn(remote, 'remove');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const before = new Map([...remote.store].map(([name, bytes]) => [name, new Uint8Array(bytes)]));

        await expect(runEnableSyncEncryptionOverRemote(
            'typo',
            remote,
            keyCache,
            localState,
            undefined,
            undefined,
            FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value).toBeNull();
        expect([...remote.store]).toHaveLength(before.size);
        for (const [name, bytes] of before) {
            expect(remote.store.get(name)).toEqual(bytes);
        }
    });

    it('authenticates attachment-only interrupted generations before mutating earlier plaintext attachments', async () => {
        const material = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(11), FAST_KDF);
        const encryptedAttachment = await encryptSyncArtifact(utf8('SEALED'), material, undefined, { kind: 'attachment', cloudKey: 'attachments/z-sealed.bin' });
        const remote = createFakeRemote({
            'attachments/a-plain.bin': { bytes: utf8('PLAIN'), kind: 'attachment' },
            'attachments/z-sealed.bin': { bytes: encryptedAttachment, kind: 'attachment' },
        });
        const write = vi.spyOn(remote, 'write');
        const remove = vi.spyOn(remote, 'remove');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const before = new Map([...remote.store].map(([name, bytes]) => [name, new Uint8Array(bytes)]));

        await expect(runEnableSyncEncryptionOverRemote(
            'typo',
            remote,
            keyCache,
            localState,
            undefined,
            undefined,
            FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value).toBeNull();
        for (const [name, bytes] of before) expect(remote.store.get(name)).toEqual(bytes);
    });

    it('revalidates an already-encrypted document generation before committing the local key', async () => {
        const originalMaterial = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(13), FAST_KDF);
        const peerMaterial = await deriveSyncKeyMaterial('peer passphrase', new Uint8Array(16).fill(17), FAST_KDF);
        const remote = createFakeRemote({
            'data.json.enc': {
                bytes: await encryptSyncArtifact(utf8('{"tasks":[]}'), originalMaterial, undefined, { kind: 'document' }),
                kind: 'document',
            },
        });
        const originalRead = remote.read.bind(remote);
        let encryptedDocumentReads = 0;
        remote.read = async (name) => {
            if (name === 'data.json.enc') {
                encryptedDocumentReads += 1;
                if (encryptedDocumentReads === 2) {
                    remote.peerWrite(name, await encryptSyncArtifact(utf8('{"tasks":["peer"]}'), peerMaterial, undefined, { kind: 'document' }));
                }
            }
            return originalRead(name);
        };
        const write = vi.spyOn(remote, 'write');
        const remove = vi.spyOn(remote, 'remove');
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote(
            'correct horse',
            remote,
            keyCache,
            localState,
            undefined,
            undefined,
            FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value).toBeNull();
        await expect(decryptRemoteArtifactOrThrow(
            remote.store.get('data.json.enc')!,
            originalMaterial.key,
         undefined, { kind: 'document' })).rejects.toBeInstanceOf(SyncEncryptionTerminalError);
    });

    it('converges mixed-salt encrypted documents to the authoritative base generation', async () => {
        const baseMaterial = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(19), FAST_KDF);
        const backupMaterial = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(23), FAST_KDF);
        const remote = createFakeRemote({
            'data.json.enc': {
                bytes: await encryptSyncArtifact(utf8('{"tasks":[]}'), baseMaterial, undefined, { kind: 'document' }),
                kind: 'document',
            },
            'data.json.enc.bak': {
                bytes: await encryptSyncArtifact(utf8('{"tasks":["old"]}'), backupMaterial, undefined, { kind: 'document' }),
                kind: 'document',
            },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await runEnableSyncEncryptionOverRemote(
            'correct horse',
            remote,
            keyCache,
            localState,
            undefined,
            undefined,
            FAST_KDF,
        );

        const key = (await keyCache.getKey())!;
        expect(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' })).toEqual(utf8('{"tasks":[]}'));
        expect(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc.bak')!, key, undefined, { kind: 'document' })).toEqual(utf8('{"tasks":["old"]}'));

        await runDisableSyncEncryptionOverRemote(remote, keyCache, localState);
        expect(text(remote.store.get('data.json')!)).toBe('{"tasks":[]}');
        expect(text(remote.store.get('data.json.bak')!)).toBe('{"tasks":["old"]}');
    });

    it('is resumable when the crash happens during the attachment phase, before any document is sealed (self-heals an abandoned salt)', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();


        const abandonedMaterial = await deriveSyncKeyMaterial('correct horse', new Uint8Array(16).fill(42), FAST_KDF);
        remote.store.set('attachments/a1.png', await encryptSyncArtifact(utf8('PNGBYTES'), abandonedMaterial, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' }));

        await runEnableSyncEncryptionOverRemote('correct horse', remote, keyCache, localState, undefined, undefined, FAST_KDF);

        const key = (await keyCache.getKey())!;


        const decryptedAttachment = await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a1.png')!, key, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' });
        expect(text(decryptedAttachment)).toBe('PNGBYTES');
        const decryptedData = await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' });
        expect(text(decryptedData)).toBe('{"tasks":[]}');
    });

    it('never deletes a plaintext original it could not verify (write failure leaves both generations)', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const originalWrite = remote.write.bind(remote);
        let calls = 0;
        remote.write = async (name, bytes, expectedVersion) => {
            calls += 1;
            if (name === 'data.json.enc') throw new Error('simulated transport failure');
            return originalWrite(name, bytes, expectedVersion);
        };
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF)).rejects.toThrow('simulated transport failure');
        expect(calls).toBe(1);
        expect(remote.store.has('data.json')).toBe(true);
        expect(remote.store.has('data.json.enc')).toBe(false);
        expect(localState.value).toEqual({ state: 'off', incompleteTransition: 'enable' });
    });

    it('rejects plaintext stored under an encrypted document name before any enable write', async () => {
        const remote = createFakeRemote({
            'attachments/a-first.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
            'data.json.enc': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const write = vi.spyOn(remote, 'write');

        await expect(runEnableSyncEncryptionOverRemote(
            'pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(text(remote.store.get('attachments/a-first.bin')!)).toBe('ATTACHMENT');
        expect(localState.value).toBeNull();
        expect(await keyCache.getKey()).toBeNull();
    });

    it('aborts on a peer attachment update, preserves peer bytes, and converges on retry', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('ORIGINAL'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const originalWrite = remote.write.bind(remote);
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            if (!injected && name === 'attachments/a1.png') {
                injected = true;
                remote.peerWrite(name, utf8('PEER'));
            }
            return originalWrite(name, bytes, expectedVersion);
        };

        await expect(runEnableSyncEncryptionOverRemote(
            'pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);
        expect(text(remote.store.get('attachments/a1.png')!)).toBe('PEER');
        expect(localState.value).toEqual({ state: 'off', incompleteTransition: 'enable' });
        expect(await keyCache.getKey()).toBeNull();

        remote.write = originalWrite;
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        expect(text(await decryptRemoteArtifactOrThrow(
            remote.store.get('attachments/a1.png')!, (await keyCache.getKey())!,
            undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' }))).toBe('PEER');
    });

    it('does not commit enable when a new attachment appears after inventory', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a-first.bin': { bytes: utf8('FIRST'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        const originalWrite = remote.write.bind(remote);
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            await originalWrite(name, bytes, expectedVersion);
            if (!injected) {
                injected = true;
                remote.peerWrite('attachments/late.bin', utf8('LATE SECRET'));
            }
        };

        await expect(runEnableSyncEncryptionOverRemote(
            'pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(text(remote.store.get('attachments/late.bin')!)).toBe('LATE SECRET');
        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value?.incompleteTransition).toBe('enable');
    });
});

describe('runDisableSyncEncryptionOverRemote', () => {
    it('preflights every listed version before decrypting an earlier attachment', async () => {
        const remote = createFakeRemote({
            'attachments/first.png': { bytes: utf8('FIRST'), kind: 'attachment' },
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const originalRead = remote.read.bind(remote);
        remote.read = async (name) => {
            const result = await originalRead(name);
            return name === 'data.json.enc' && result.bytes ? { ...result, version: null } : result;
        };
        const write = vi.spyOn(remote, 'write');

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);

        expect(write).not.toHaveBeenCalled();
        expect(localState.value?.state).toBe('enabled');
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('reverts every artifact back to plaintext and clears the cached key', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);

        await runDisableSyncEncryptionOverRemote(remote, keyCache, localState);

        expect(text(remote.store.get('data.json')!)).toBe('{"tasks":[]}');
        expect(text(remote.store.get('attachments/a1.png')!)).toBe('PNGBYTES');
        expect(remote.store.has('data.json.enc')).toBe(false);
        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value).toBeNull();
    });

    it('authenticates every encrypted generation before writing any plaintext', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a-old.bin': { bytes: utf8('OLD'), kind: 'attachment' },
            'attachments/z-foreign.bin': { bytes: utf8('FOREIGN'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const foreignMaterial = await deriveSyncKeyMaterial('foreign-pw', new Uint8Array(16).fill(29), FAST_KDF);
        remote.peerWrite(
            'attachments/z-foreign.bin',
            await encryptSyncArtifact(utf8('FOREIGN'), foreignMaterial, undefined, { kind: 'attachment', cloudKey: 'attachments/z-foreign.bin' }),
        );
        const write = vi.spyOn(remote, 'write');

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(localState.value).toEqual(expect.objectContaining({ state: 'enabled' }));
        expect(localState.value?.incompleteTransition).toBeUndefined();
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('rejects plaintext stored under an encrypted document name before any disable write', async () => {
        const remote = createFakeRemote({
            'attachments/a-first.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        remote.peerWrite('data.json.enc', utf8('{"tasks":[]}'));
        const enabledState = structuredClone(localState.value);
        const encryptedAttachment = new Uint8Array(remote.store.get('attachments/a-first.bin')!);
        const write = vi.spyOn(remote, 'write');

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(remote.store.get('attachments/a-first.bin')).toEqual(encryptedAttachment);
        expect(localState.value).toEqual(enabledState);
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('preserves the retry key when disabled-state persistence fails', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const enabledState = localState.value!;
        const writeState = localState.write.bind(localState);
        let failDisabledStateWrite = true;
        localState.write = async (state) => {
            if (state === null && failDisabledStateWrite) throw new Error('simulated state persistence failure');
            await writeState(state);
        };

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toThrow('simulated state persistence failure');

        expect(text(remote.store.get('data.json')!)).toBe('{"tasks":[]}');
        expect(localState.value).toEqual({ ...enabledState, incompleteTransition: 'disable' });
        expect(await keyCache.getKey()).not.toBeNull();

        failDisabledStateWrite = false;
        await runDisableSyncEncryptionOverRemote(remote, keyCache, localState);
        expect(localState.value).toBeNull();
        expect(await keyCache.getKey()).toBeNull();
    });

    it('throws if no key is cached and touches nothing', async () => {
        const remote = createFakeRemote({ 'data.json.enc': { bytes: utf8('whatever'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState)).rejects.toThrow();
        expect(remote.store.has('data.json.enc')).toBe(true);
    });

    it('aborts before clearing local key/state when a peer updates an artifact', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('ORIGINAL'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const originalWrite = remote.write.bind(remote);
        const peerMaterial = await deriveSyncKeyMaterial('pw', hexToBytesForTest(localState.value!.discoveredSalt!), FAST_KDF);
        const peerBytes = await encryptSyncArtifact(utf8('PEER'), peerMaterial, undefined, { kind: 'document' });
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            if (!injected && name === 'attachments/a1.png') {
                injected = true;
                remote.peerWrite(name, peerBytes);
            }
            return originalWrite(name, bytes, expectedVersion);
        };

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);
        expect(remote.store.get('attachments/a1.png')).toEqual(peerBytes);
        expect(localState.value?.state).toBe('enabled');
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('does not clear the key when a new attachment appears after disable inventory', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a-first.bin': { bytes: utf8('FIRST'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const key = new Uint8Array((await keyCache.getKey())!);
        const material = {
            key,
            salt: hexToBytesForTest(localState.value!.discoveredSalt!),
            params: FAST_KDF,
        };
        const lateCiphertext = await encryptSyncArtifact(utf8('LATE SECRET'), material, undefined, { kind: 'document' });
        const originalWrite = remote.write.bind(remote);
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            await originalWrite(name, bytes, expectedVersion);
            if (!injected) {
                injected = true;
                remote.peerWrite('attachments/late.bin', lateCiphertext);
            }
        };

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(remote.store.get('attachments/late.bin')).toEqual(lateCiphertext);
        expect(await keyCache.getKey()).toEqual(key);
        expect(localState.value?.incompleteTransition).toBe('disable');
    });
});

describe('runChangeSyncEncryptionPassphraseOverRemote', () => {
    it('preflights every listed version before rewrapping an earlier attachment', async () => {
        const remote = createFakeRemote({
            'attachments/first.png': { bytes: utf8('FIRST'), kind: 'attachment' },
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const originalRead = remote.read.bind(remote);
        remote.read = async (name) => {
            const result = await originalRead(name);
            return name === 'data.json.enc' && result.bytes ? { ...result, version: null } : result;
        };
        const write = vi.spyOn(remote, 'write');

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteVersionUnavailableError);

        expect(write).not.toHaveBeenCalled();
        expect(localState.value?.state).toBe('enabled');
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('authenticates the full interrupted rotation before rewrapping an early old-key artifact', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a-old.bin': { bytes: utf8('OLD'), kind: 'attachment' },
            'attachments/z-abandoned.bin': { bytes: utf8('ABANDONED'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const abandonedMaterial = await deriveSyncKeyMaterial('intended-next', new Uint8Array(16).fill(31), FAST_KDF);
        remote.peerWrite(
            'attachments/z-abandoned.bin',
            await encryptSyncArtifact(utf8('ABANDONED'), abandonedMaterial, undefined, { kind: 'attachment', cloudKey: 'attachments/z-abandoned.bin' }),
        );
        const write = vi.spyOn(remote, 'write');

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'typo-next', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(write).not.toHaveBeenCalled();
        expect(localState.value?.incompleteTransition).toBeUndefined();

        write.mockRestore();
        await runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'intended-next', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        );
        const finalKey = (await keyCache.getKey())!;
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a-old.bin')!, finalKey, undefined, { kind: 'attachment', cloudKey: 'attachments/a-old.bin' }))).toBe('OLD');
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/z-abandoned.bin')!, finalKey, undefined, { kind: 'attachment', cloudKey: 'attachments/z-abandoned.bin' }))).toBe('ABANDONED');
    });

    it('refuses rotation while an interrupted disable left a plaintext document generation', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        remote.peerWrite('data.json', utf8('{"tasks":[{"id":"exposed"}]}'));
        const oldKey = new Uint8Array((await keyCache.getKey())!);
        const enabledState = structuredClone(localState.value);
        const encryptedDocument = new Uint8Array(remote.store.get('data.json.enc')!);
        const write = vi.spyOn(remote, 'write');

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(write).not.toHaveBeenCalled();
        expect(remote.store.get('data.json.enc')).toEqual(encryptedDocument);
        expect(text(remote.store.get('data.json')!)).toContain('exposed');
        expect(await keyCache.getKey()).toEqual(oldKey);
        expect(localState.value).toEqual(enabledState);
    });

    it('re-encrypts every artifact under a fresh salt derived from the new passphrase', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const oldSalt = localState.value!.discoveredSalt;

        await runChangeSyncEncryptionPassphraseOverRemote('old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);

        expect(localState.value!.discoveredSalt).not.toBe(oldSalt);
        const key = (await keyCache.getKey())!;
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' }))).toBe('{"tasks":[]}');
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a1.png')!, key, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' }))).toBe('PNGBYTES');
    });

    it('is resumable when an earlier attempt with the same passphrases left an artifact under an abandoned intermediate salt', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);


        const abandonedMaterial = await deriveSyncKeyMaterial('new-pw', new Uint8Array(16).fill(99), FAST_KDF);
        remote.store.set('attachments/a1.png', await encryptSyncArtifact(utf8('PNGBYTES'), abandonedMaterial, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' }));

        await runChangeSyncEncryptionPassphraseOverRemote('old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);

        const key = (await keyCache.getKey())!;
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a1.png')!, key, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' }))).toBe('PNGBYTES');
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' }))).toBe('{"tasks":[]}');
    });

    it('keeps the old local key/state and peer bytes when rotation loses its generation', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('ORIGINAL'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const oldKey = new Uint8Array((await keyCache.getKey())!);
        const oldState = structuredClone(localState.value);
        const peerBytes = await encryptSyncArtifact(utf8('PEER'), {
            key: oldKey,
            salt: hexToBytesForTest(localState.value!.discoveredSalt!),
            params: FAST_KDF,
        }, undefined, { kind: 'attachment', cloudKey: 'attachments/a1.png' });
        const originalWrite = remote.write.bind(remote);
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            if (!injected && name === 'attachments/a1.png') {
                injected = true;
                remote.peerWrite(name, peerBytes);
            }
            return originalWrite(name, bytes, expectedVersion);
        };

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);
        expect(remote.store.get('attachments/a1.png')).toEqual(peerBytes);
        expect(localState.value).toEqual({
            ...oldState,
            incompleteTransition: 'change-passphrase',
        });
        expect(await keyCache.getKey()).toEqual(oldKey);
    });

    it('restores the old key after final state failure and retries the completed rotation', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const oldKey = new Uint8Array((await keyCache.getKey())!);
        const oldState = structuredClone(localState.value)!;
        const writeState = localState.write.bind(localState);
        let failFinalStateWrite = true;
        localState.write = async (state) => {
            const isNewEnabledState = state?.state === 'enabled'
                && !state.incompleteTransition
                && state.discoveredSalt !== oldState.discoveredSalt;
            if (isNewEnabledState && failFinalStateWrite) {
                throw new Error('simulated final state persistence failure');
            }
            await writeState(state);
        };

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toThrow('simulated final state persistence failure');

        expect(await keyCache.getKey()).toEqual(oldKey);
        expect(localState.value).toEqual({ ...oldState, incompleteTransition: 'change-passphrase' });

        failFinalStateWrite = false;
        await runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        );
        const finalKey = (await keyCache.getKey())!;
        expect(finalKey).not.toEqual(oldKey);
        expect(localState.value?.state).toBe('enabled');
        expect(localState.value?.incompleteTransition).toBeUndefined();
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, finalKey, undefined, { kind: 'document' })))
            .toBe('{"tasks":[]}');
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a.bin')!, finalKey, undefined, { kind: 'attachment', cloudKey: 'attachments/a.bin' })))
            .toBe('ATTACHMENT');
    });

    it('retries from the persisted candidate key when final state and key rollback both fail', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const oldKey = new Uint8Array((await keyCache.getKey())!);
        const oldState = structuredClone(localState.value)!;
        const writeState = localState.write.bind(localState);
        let failFinalStateWrite = true;
        localState.write = async (state) => {
            const isNewEnabledState = state?.state === 'enabled'
                && !state.incompleteTransition
                && state.discoveredSalt !== oldState.discoveredSalt;
            if (isNewEnabledState && failFinalStateWrite) {
                throw new Error('simulated final state persistence failure');
            }
            await writeState(state);
        };
        const setKey = keyCache.setKey.bind(keyCache);
        let candidateInstalled = false;
        keyCache.setKey = async (key) => {
            if (!candidateInstalled) {
                candidateInstalled = true;
                await setKey(key);
                return;
            }
            throw new Error('simulated key rollback failure');
        };

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toThrow('key rollback failed');

        const persistedCandidateKey = new Uint8Array((await keyCache.getKey())!);
        expect(persistedCandidateKey).not.toEqual(oldKey);
        expect(localState.value).toEqual({ ...oldState, incompleteTransition: 'change-passphrase' });
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, persistedCandidateKey, undefined, { kind: 'document' })))
            .toBe('{"tasks":[]}');

        keyCache.setKey = setKey;
        failFinalStateWrite = false;
        await runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        );
        const finalKey = (await keyCache.getKey())!;
        expect(localState.value?.state).toBe('enabled');
        expect(localState.value?.incompleteTransition).toBeUndefined();
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, finalKey, undefined, { kind: 'document' })))
            .toBe('{"tasks":[]}');
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('attachments/a.bin')!, finalKey, undefined, { kind: 'attachment', cloudKey: 'attachments/a.bin' })))
            .toBe('ATTACHMENT');
    });

    it('does not commit a new key when an attachment appears after rotation inventory', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a-first.bin': { bytes: utf8('FIRST'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const oldKey = new Uint8Array((await keyCache.getKey())!);
        const oldMaterial = {
            key: oldKey,
            salt: hexToBytesForTest(localState.value!.discoveredSalt!),
            params: FAST_KDF,
        };
        const lateCiphertext = await encryptSyncArtifact(utf8('LATE SECRET'), oldMaterial, undefined, { kind: 'document' });
        const originalWrite = remote.write.bind(remote);
        let injected = false;
        remote.write = async (name, bytes, expectedVersion) => {
            await originalWrite(name, bytes, expectedVersion);
            if (!injected) {
                injected = true;
                remote.peerWrite('attachments/late.bin', lateCiphertext);
            }
        };

        await expect(runChangeSyncEncryptionPassphraseOverRemote(
            'old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(remote.store.get('attachments/late.bin')).toEqual(lateCiphertext);
        expect(await keyCache.getKey()).toEqual(oldKey);
        expect(localState.value?.incompleteTransition).toBe('change-passphrase');
    });
});

describe('remote-encrypted-no-key discovery and passphrase provisioning', () => {
    it('discovery persists immediately and survives being read again (reload)', () => {
        const localState = createFakeLocalState();
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(1), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        expect(getSyncEncryptionStatusFromLocalState(localState).state).toBe('remote-encrypted-no-key');

        expect(localState.read()?.state).toBe('remote-encrypted-no-key');
    });

    it('does not clobber an enabled device whose salt matches the discovery', () => {
        const localState = createFakeLocalState();
        localState.write({ state: 'enabled', discoveredSalt: '02'.repeat(16), discoveredParams: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(2), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        expect(localState.value?.state).toBe('enabled');
    });

    it('downgrades an enabled device to no-key when the discovered salt differs (foreign key)', () => {


        const localState = createFakeLocalState();
        localState.write({ state: 'enabled', discoveredSalt: '01'.repeat(16), discoveredParams: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(2), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        expect(localState.value).toEqual({
            state: 'remote-encrypted-no-key', holdsKey: true,
            discoveredSalt: '01'.repeat(16), discoveredParams: SYNC_CRYPTO_DEFAULT_KDF_PARAMS,
        });
    });

    it('goes back to enabled when a locked device reads its own encrypted library again', async () => {
        const material = await deriveSyncKeyMaterial('pw', new Uint8Array(16).fill(1), FAST_KDF);
        const localState = createFakeLocalState();
        const enabled = { state: 'enabled' as const, discoveredSalt: '01'.repeat(16), discoveredParams: FAST_KDF };
        localState.write(enabled);
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(2), params: FAST_KDF }, 'folder');

        expect(await restoreVerifiedRemoteEncryption(localState, material, 'elsewhere')).toBe(false);
        expect(await restoreVerifiedRemoteEncryption(localState, material, 'folder')).toBe(true);

        expect(localState.value).toEqual({ ...enabled, discoveredScope: 'folder' });
    });

    it('detectForeignSaltArtifact flags only a valid container under another salt', async () => {
        const material = await deriveSyncKeyMaterial('pw', new Uint8Array(16).fill(1), FAST_KDF);
        const sealed = await encryptSyncArtifact(utf8('{"tasks":[]}'), material, undefined, { kind: 'document' });
        expect(detectForeignSaltArtifact(sealed, material)).toBeNull();
        expect(detectForeignSaltArtifact(utf8('{"tasks":[]}'), material)).toBeNull();

        const foreignMaterial = await deriveSyncKeyMaterial('pw', new Uint8Array(16).fill(9), FAST_KDF);
        const foreignSealed = await encryptSyncArtifact(utf8('{"tasks":[]}'), foreignMaterial, undefined, { kind: 'document' });
        const detected = detectForeignSaltArtifact(foreignSealed, material);
        expect(detected).not.toBeNull();
        expect(Array.from(detected!.salt)).toEqual(Array.from(foreignMaterial.salt));
        expect(detected!.params).toEqual(foreignMaterial.params);
    });

    it('decline re-affirms the no-key state without clearing it', () => {
        const localState = createFakeLocalState();
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(3), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        reaffirmRemoteEncryptionNoKey(localState);
        expect(localState.value?.state).toBe('remote-encrypted-no-key');
    });

    it('wrong passphrase returns wrong-passphrase and never mutates the remote or caches a key', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('right-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        await keyCache.clearKey();
        const before = new Map(remote.store);

        const result = await runProvideSyncEncryptionPassphraseOverRemote('wrong-pw', 'data.json', remote, keyCache, localState);

        expect(result).toBe('wrong-passphrase');
        expect(await keyCache.getKey()).toBeNull();
        expect(remote.store).toEqual(before);
    });

    it('retries passphrase validation when the encrypted base generation changes', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('right-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        await keyCache.clearKey();
        const peerMaterial = await deriveSyncKeyMaterial('right-pw', new Uint8Array(16).fill(37), FAST_KDF);
        const originalRead = remote.read.bind(remote);
        let reads = 0;
        remote.read = async (name) => {
            if (name === 'data.json.enc') {
                reads += 1;
                if (reads === 2) {
                    remote.peerWrite(name, await encryptSyncArtifact(utf8('{"tasks":["peer"]}'), peerMaterial, undefined, { kind: 'document' }));
                }
            }
            return originalRead(name);
        };

        await expect(runProvideSyncEncryptionPassphraseOverRemote(
            'right-pw', 'data.json', remote, keyCache, localState,
        )).resolves.toBe('ok');

        const key = (await keyCache.getKey())!;
        expect(text(await decryptRemoteArtifactOrThrow(remote.store.get('data.json.enc')!, key, undefined, { kind: 'document' }))).toBe('{"tasks":["peer"]}');
        expect(localState.value?.discoveredSalt).toBe(bytesToHexForTest(peerMaterial.salt));
    });

    it('does not cache a key when the encrypted base keeps changing during validation', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('right-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        await keyCache.clearKey();
        const beforeState = localState.value;
        const originalRead = remote.read.bind(remote);
        let reads = 0;
        remote.read = async (name) => {
            if (name === 'data.json.enc') {
                reads += 1;
                if (reads % 2 === 0) {
                    const material = await deriveSyncKeyMaterial(
                        'right-pw', new Uint8Array(16).fill(40 + reads), FAST_KDF,
                    );
                    remote.peerWrite(name, await encryptSyncArtifact(utf8(`{"tasks":[${reads}]}`), material, undefined, { kind: 'document' }));
                }
            }
            return originalRead(name);
        };

        await expect(runProvideSyncEncryptionPassphraseOverRemote(
            'right-pw', 'data.json', remote, keyCache, localState,
        )).rejects.toBeInstanceOf(SyncEncryptionRemoteConflictError);

        expect(await keyCache.getKey()).toBeNull();
        expect(localState.value).toEqual(beforeState);
    });

    it('correct passphrase caches the key and clears the no-key state', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('right-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        await keyCache.clearKey();
        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });

        const result = await runProvideSyncEncryptionPassphraseOverRemote('right-pw', 'data.json', remote, keyCache, localState);

        expect(result).toBe('ok');
        expect(await keyCache.getKey()).not.toBeNull();
        expect(localState.value?.state).toBe('enabled');
    });


    it('clears a stale no-key state when the location holds no encrypted document', async () => {
        const remote = createFakeRemote({});
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        markRemoteEncryptionDiscovered(
            localState,
            { salt: new Uint8Array(16).fill(5), params: FAST_KDF },
            '["cloud","dropbox"]',
        );

        const result = await runProvideSyncEncryptionPassphraseOverRemote(
            'anything', 'data.json', remote, keyCache, localState,
        );

        expect(result).toBe('no-encrypted-remote');
        expect(localState.value).toBeNull();
        expect(await keyCache.getKey()).toBeNull();
        expect(remote.store.size).toBe(0);
    });


    it('still throws for a missing encrypted document while this device holds a key', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('right-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const keyBefore = await keyCache.getKey();
        const stateBefore = localState.value;
        remote.store.delete('data.json.enc');

        await expect(runProvideSyncEncryptionPassphraseOverRemote(
            'right-pw', 'data.json', remote, keyCache, localState,
        )).rejects.toThrow(/no encrypted remote artifact/);
        expect(await keyCache.getKey()).toEqual(keyBefore);
        expect(localState.value).toEqual(stateBefore);
    });
});

describe('discovery scope (#1138)', () => {
    const noKey = (scope?: string): SyncEncryptionLocalState => ({
        state: 'remote-encrypted-no-key',
        discoveredSalt: '01'.repeat(16),
        discoveredParams: FAST_KDF,
        ...(scope ? { discoveredScope: scope } : {}),
    });

    it('stamps the active scope on both discovery directions', () => {
        const localState = createFakeLocalState();
        markRemoteEncryptionDiscovered(
            localState,
            { salt: new Uint8Array(16).fill(1), params: FAST_KDF },
            '["webdav","https://dav.example.com/mindwtr/data.json","u"]',
        );
        expect(localState.value?.discoveredScope).toBe('["webdav","https://dav.example.com/mindwtr/data.json","u"]');

        localState.write({ state: 'enabled', discoveredSalt: 'aabb', discoveredParams: FAST_KDF });
        markRemotePlaintextDiscovered(localState, '["file","/sync"]');
        expect(localState.value).toMatchObject({
            state: 'remote-plaintext',
            discoveredScope: '["file","/sync"]',
        });
    });


    it('blocks a discovery made on the location being synced', () => {
        expect(isSyncEncryptionStateBlocked(noKey('["file","/sync"]'), '["file","/sync"]')).toBe(true);
    });


    it('does not block a discovery made on a different location', () => {
        expect(isSyncEncryptionStateBlocked(noKey('["cloud","dropbox"]'), '["file","/sync"]')).toBe(false);
    });


    it('does not block a discovery written before scopes existed', () => {
        expect(isSyncEncryptionStateBlocked(noKey(), '["file","/sync"]')).toBe(false);
        expect(isSyncEncryptionStateBlocked(noKey(), null)).toBe(false);
    });

    it('blocks a scoped discovery when the active location cannot be determined', () => {
        expect(isSyncEncryptionStateBlocked(noKey('["file","/sync"]'), null)).toBe(true);
    });

    it('blocks an incomplete transition regardless of location', () => {
        expect(isSyncEncryptionStateBlocked(
            { state: 'off', incompleteTransition: 'enable' },
            '["file","/elsewhere"]',
        )).toBe(true);
    });

    it('never blocks off or enabled', () => {
        expect(isSyncEncryptionStateBlocked({ state: 'enabled', discoveredScope: 'x' }, 'x')).toBe(false);
        expect(isSyncEncryptionStateBlocked(null, 'x')).toBe(false);
    });

    it('names only the dimensions the active backend addresses', () => {

        expect(buildSyncLocationScope({ backend: 'file', syncPath: '/sync', webdavUrl: 'https://old.example' }))
            .toBe(buildSyncLocationScope({ backend: 'file', syncPath: '/sync' }));

        expect(buildSyncLocationScope({ backend: 'webdav', webdavUrl: 'https://dav.example.com/mindwtr ', webdavUsername: 'u' }))
            .toBe(buildSyncLocationScope({ backend: 'webdav', webdavUrl: 'https://dav.example.com/mindwtr', webdavUsername: 'u' }));
        expect(buildSyncLocationScope({ backend: 'file', syncPath: '/a' }))
            .not.toBe(buildSyncLocationScope({ backend: 'file', syncPath: '/b' }));
        expect(buildSyncLocationScope({ backend: 'cloud', cloudProvider: 'dropbox' }))
            .not.toBe(buildSyncLocationScope({ backend: 'file', syncPath: '/a' }));

        expect(buildSyncLocationScope({ backend: 'file', syncPath: '/sync' })).toBe('["file","/sync"]');
        expect(buildSyncLocationScope({ backend: 'cloud', cloudProvider: 'dropbox' })).toBe('["cloud","dropbox"]');
    });
});

describe('fail-closed decrypt', () => {
    it('wraps auth failure (wrong key / tampered ciphertext) as SyncEncryptionTerminalError', async () => {
        const material = await deriveSyncKeyMaterial('pw', new Uint8Array(16), FAST_KDF);
        const sealed = await encryptSyncArtifact(utf8('secret'), material, undefined, { kind: 'document' });
        const tampered = new Uint8Array(sealed);
        tampered[tampered.length - 1] ^= 0xff;
        await expect(decryptRemoteArtifactOrThrow(tampered, material.key, undefined, { kind: 'document' })).rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        const wrongKey = new Uint8Array(32).fill(9);
        await expect(decryptRemoteArtifactOrThrow(sealed, wrongKey, undefined, { kind: 'document' })).rejects.toBeInstanceOf(SyncEncryptionTerminalError);
    });


    it('raw decryptSyncArtifact (no wrapper) throws a different class than the terminal wrapper', async () => {
        const { decryptSyncArtifact, SyncCryptoAuthError } = await import('./sync-crypto');
        const material = await deriveSyncKeyMaterial('pw', new Uint8Array(16), FAST_KDF);
        const sealed = await encryptSyncArtifact(utf8('secret'), material, undefined, { kind: 'document' });
        const wrongKey = new Uint8Array(32).fill(9);
        await expect(decryptSyncArtifact(sealed, wrongKey, undefined, { kind: 'document' })).rejects.toBeInstanceOf(SyncCryptoAuthError);
    });
});

describe('remote-plaintext discovery (a peer disabled encryption at the sync location)', () => {
    it('marks an enabled device terminal while keeping its salt/params (the key stays usable)', () => {
        const localState = createFakeLocalState();
        localState.write({ state: 'enabled', discoveredSalt: 'aabb', discoveredParams: FAST_KDF });

        markRemotePlaintextDiscovered(localState);

        expect(localState.value).toEqual({
            state: 'remote-plaintext',
            discoveredSalt: 'aabb',
            discoveredParams: FAST_KDF,
        });
        expect(getSyncEncryptionStatusFromLocalState(localState).state).toBe('remote-plaintext');
    });

    it('never touches a device that holds no key of its own', () => {
        const localState = createFakeLocalState();
        markRemotePlaintextDiscovered(localState);
        expect(localState.value).toBeNull();

        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(1), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });
        markRemotePlaintextDiscovered(localState);
        expect(localState.value?.state).toBe('remote-encrypted-no-key');
    });

    it('a later same-salt ciphertext discovery does not downgrade it to no-key', () => {
        const localState = createFakeLocalState();
        localState.write({ state: 'enabled', discoveredSalt: '02'.repeat(16), discoveredParams: FAST_KDF });
        markRemotePlaintextDiscovered(localState);

        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(2), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });

        expect(localState.value?.state).toBe('remote-plaintext');
    });

    it('a later foreign-salt ciphertext discovery moves it to no-key (remote re-encrypted anew)', () => {


        const localState = createFakeLocalState();
        localState.write({ state: 'enabled', discoveredSalt: '01'.repeat(16), discoveredParams: FAST_KDF });
        markRemotePlaintextDiscovered(localState);

        markRemoteEncryptionDiscovered(localState, { salt: new Uint8Array(16).fill(2), params: SYNC_CRYPTO_DEFAULT_KDF_PARAMS });

        expect(localState.value?.state).toBe('remote-encrypted-no-key');
    });
});

describe('unsupported containers in transitions', () => {


    const truncatedContainer = (): Uint8Array => {
        const bytes = new Uint8Array(20);
        bytes.set(utf8('MWENC1'), 0);
        return bytes;
    };

    const unknownVersionContainer = async (): Promise<Uint8Array> => {
        const material = await deriveSyncKeyMaterial('pw', new Uint8Array(16).fill(7), FAST_KDF);
        const sealed = await encryptSyncArtifact(utf8('{"tasks":[]}'), material, undefined, { kind: 'document' });
        sealed[6] = 9;
        return sealed;
    };

    it('enable refuses a truncated attachment container and leaves every byte where it was', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: truncatedContainer(), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(remote.store.get('attachments/a1.png')).toEqual(truncatedContainer());
        expect(remote.store.get('data.json')).toEqual(utf8('{"tasks":[]}'));
        expect(remote.store.has('data.json.enc')).toBe(false);
        expect(localState.value).toBeNull();
    });

    it('enable refuses an unknown-version document container instead of double-wrapping it', async () => {
        const planted = await unknownVersionContainer();
        const remote = createFakeRemote({ 'data.json': { bytes: planted, kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();

        await expect(runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(remote.store.get('data.json')).toEqual(planted);
        expect(remote.store.has('data.json.enc')).toBe(false);
    });

    it('disable refuses a truncated attachment container instead of skipping it as already-plaintext', async () => {
        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a1.png': { bytes: utf8('PNGBYTES'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        remote.store.set('attachments/a1.png', truncatedContainer());

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(remote.store.get('attachments/a1.png')).toEqual(truncatedContainer());
        expect(remote.store.has('data.json.enc')).toBe(true);
        expect(remote.store.has('data.json')).toBe(false);
        expect(localState.value?.state).toBe('enabled');
        expect(await keyCache.getKey()).not.toBeNull();
    });

    it('disable refuses an unknown-version document container and keeps the artifact', async () => {
        const remote = createFakeRemote({ 'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' } });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        const planted = await unknownVersionContainer();
        remote.store.set('data.json.enc', planted);

        await expect(runDisableSyncEncryptionOverRemote(remote, keyCache, localState))
            .rejects.toBeInstanceOf(SyncEncryptionTerminalError);

        expect(remote.store.get('data.json.enc')).toEqual(planted);
        expect(remote.store.has('data.json')).toBe(false);
    });
});

describe('confirmed sync encryption format (#1673)', () => {
    it('records the current format after enable and passphrase change, and leaves it unknown after an unlock', async () => {
        const localOnly = createFakeLocalState();
        await runEnableSyncEncryptionLocalOnly('pw', createFakeKeyCache(), localOnly, undefined, FAST_KDF);
        expect(localOnly.value?.confirmedFormatVersion).toBe(2);

        const remote = createFakeRemote({
            'data.json': { bytes: utf8('{"tasks":[]}'), kind: 'document' },
            'attachments/a.bin': { bytes: utf8('ATTACHMENT'), kind: 'attachment' },
        });
        const keyCache = createFakeKeyCache();
        const localState = createFakeLocalState();
        await runEnableSyncEncryptionOverRemote('old-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        expect(localState.value?.confirmedFormatVersion).toBe(2);

        localState.write({ ...localState.value!, confirmedFormatVersion: undefined });
        await runChangeSyncEncryptionPassphraseOverRemote('old-pw', 'new-pw', remote, keyCache, localState, undefined, undefined, FAST_KDF);
        expect(localState.value).toMatchObject({ state: 'enabled', confirmedFormatVersion: 2 });
        expect(getSyncEncryptionStatusFromLocalState(localState).confirmedFormatVersion).toBe(2);

        const secondDevice = createFakeLocalState();
        await expect(runProvideSyncEncryptionPassphraseOverRemote('new-pw', 'data.json', remote, createFakeKeyCache(), secondDevice))
            .resolves.toBe('ok');
        expect(secondDevice.value?.state).toBe('enabled');
        expect(secondDevice.value?.confirmedFormatVersion).toBeUndefined();
    });
});
