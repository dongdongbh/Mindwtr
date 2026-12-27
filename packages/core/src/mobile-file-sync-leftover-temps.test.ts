import { afterEach, describe, expect, it, vi } from 'vitest';

import { consoleLogger, setLogger, type LogPayload } from './logger';
import { createMobileFileSync, type MobileFileSyncFullHost } from './mobile-file-sync';
import { defaultSyncCryptoPrimitives, decryptSyncArtifact, deriveSyncKeyMaterial, encryptSyncArtifact, inspectSyncArtifact } from './sync-crypto';
import { toRemoteSyncDocument } from './sync-document';
import { createSyncEncryptionStateStore, readSyncLocationScope } from './sync-encryption-local-state';
import { createSyncEncryptionService } from './sync-encryption-service';
import { SYNC_BACKEND_KEY, SYNC_PATH_KEY } from './sync-storage-keys';
import {
    runChangeSyncEncryptionPassphraseOverRemote,
    runDisableSyncEncryptionOverRemote,
    runEnableSyncEncryptionOverRemote,
    runProvideSyncEncryptionPassphraseOverRemote,
    runUpgradeSyncEncryptionOverRemote,
    syncEncryptedArtifactName,
    syncPlaintextArtifactName,
    type SyncEncryptionLocalState,
} from './sync-encryption';
import type { AppData } from './types';

const PATH_DIR = 'file:///data/user/0/app/files/sync';
const SAF_ROOT = 'content://com.android.externalstorage.documents/tree/primary%3Async/document/primary%3Async';
const CHEAP_KDF = { mKib: 8, t: 1, p: 1 };
const PASSPHRASE = 'correct horse';
const OTHER_PASSPHRASE = 'battery staple';
const STALE = 'data.json.tmp.stale-1700000000000';
const SEALED_STALE = 'data.json.enc.tmp.stale-1700000000000';
const LEGACY_STALE = 'mindwtr-sync.json.tmp.stale-1700000000001';
const SEALED_LEGACY_STALE = 'mindwtr-sync.json.enc.tmp.stale-1700000000001';
const MOVED_ASIDE = '.mindwtr-et-q-my0y1qgd-2-n45vopgq';
const SEALED_MOVED_ASIDE = 'data.json.enc.tmp.stale-my0y1qgd-2-n45vopgq';
const LEFTOVER_TEXT = '{"tasks":[{"id":"leftover","title":"SECRET-TITLE"}]';
const data: AppData = { tasks: [], projects: [], sections: [], areas: [], settings: {} };
const DOCUMENT_TEXT = JSON.stringify(toRemoteSyncDocument(data));

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

type Folder = {
    syncFileUri: string;
    host: Partial<MobileFileSyncFullHost>;
    put: (name: string, bytes: Uint8Array) => void;
    get: (name: string) => Uint8Array | undefined;
    names: () => string[];
    refuseCreate: (name: string) => void;
    refuseRead: (name: string) => void;
    stopHalfwayThroughWriteOf: (name: string) => void;
    removeWhenRead: (name: string, read?: number) => void;
    stopBeforeDeletingMovedAsideCopy: () => void;
};

const trackRemovals = () => {
    const readsLeft = new Map<string, number>();
    let stops = false;
    return {
        isDue: (name: string | undefined): boolean => {
            if (!name || !readsLeft.has(name)) return false;
            const left = readsLeft.get(name)! - 1;
            readsLeft.set(name, left);
            return left === 0;
        },
        stopIfAsked: (name: string | undefined) => {
            if (stops && name?.startsWith('.mindwtr-et-q-')) throw new Error('APP_STOPPED');
        },
        controls: {
            removeWhenRead: (name: string, read = 1) => { readsLeft.set(name, read); },
            stopBeforeDeletingMovedAsideCopy: () => { stops = true; },
        },
    };
};

const openSafFolder = (): Folder => {
    const documents = new Map<string, { name: string; bytes: Uint8Array }>();
    const refused = new Set<string>();
    const unreadable = new Set<string>();
    const cutOff = new Set<string>();
    const removals = trackRemovals();
    let sequence = 0;
    const add = (name: string, bytes: Uint8Array) => {
        sequence += 1;
        const uri = `${SAF_ROOT}%2F${encodeURIComponent(name)}~${sequence}`;
        documents.set(uri, { name, bytes });
        return uri;
    };
    const row = (uri: string) => ({ uri, name: documents.get(uri)!.name, size: documents.get(uri)!.bytes.length });
    const taken = (name: string) => [...documents.values()].some((document) => document.name === name);
    return {
        syncFileUri: `${SAF_ROOT}%2Fdata.json`,
        host: { saf: {
            listChildren: async () => [...documents.keys()].map(row),
            stat: async (uri: string) => (documents.has(uri) ? row(uri) : null),
            readBytes: async (uri: string) => {
                if (removals.isDue(documents.get(uri)?.name)) documents.delete(uri);
                if (!documents.has(uri) || unreadable.has(documents.get(uri)!.name)) throw new Error('SAF_DOCUMENT_UNAVAILABLE');
                return { bytes: documents.get(uri)!.bytes, lengthVerified: true };
            },
            writeBytes: async (uri: string, bytes: Uint8Array) => {
                const document = documents.get(uri)!;
                const stops = cutOff.delete(document.name);
                document.bytes = stops ? bytes.slice(0, bytes.length / 2) : bytes;
                if (stops) throw new Error('APP_STOPPED');
            },
            writeText: async () => undefined,
            createFile: async (_directory: string, name: string) => {
                if (refused.has(name)) throw new Error('SAF_DOCUMENT_UNAVAILABLE');
                let shown = name;
                for (let count = 1; taken(shown); count += 1) shown = `${name} (${count})`;
                return add(shown, new Uint8Array(0));
            },
            delete: async (uri: string) => {
                removals.stopIfAsked(documents.get(uri)?.name);
                documents.delete(uri);
            },
            rename: async (uri: string, name: string) => {
                const { bytes } = documents.get(uri)!;
                documents.delete(uri);
                return { uri: add(name, bytes), name };
            },
        } as unknown as MobileFileSyncFullHost['saf'] },
        put: (name, bytes) => {
            const existing = [...documents.values()].find((document) => document.name === name);
            if (existing) existing.bytes = bytes;
            else add(name, bytes);
        },
        get: (name) => [...documents.values()].find((document) => document.name === name)?.bytes,
        names: () => [...documents.values()].map((document) => document.name).sort(),
        refuseCreate: (name) => { refused.add(name); },
        refuseRead: (name) => { unreadable.add(name); },
        stopHalfwayThroughWriteOf: (name) => { cutOff.add(name); },
        ...removals.controls,
    };
};

const openPathFolder = (): Folder => {
    const files = new Map<string, Uint8Array>();
    const refused = new Set<string>();
    const unreadable = new Set<string>();
    const cutOff = new Set<string>();
    const removals = trackRemovals();
    const uriOf = (name: string) => `${PATH_DIR}/${name}`;
    const writeFile = (uri: string, bytes: Uint8Array) => {
        const stops = cutOff.delete(uri);
        files.set(uri, stops ? bytes.slice(0, bytes.length / 2) : bytes);
        if (stops) throw new Error('APP_STOPPED');
    };
    return {
        syncFileUri: uriOf('data.json'),
        host: { path: {
            exists: (uri: string) => files.has(uri),
            info: async (uri: string) => ({ exists: files.has(uri), size: files.get(uri)?.length }),
            list: async () => [...files.keys()].map((uri) => uri.slice(PATH_DIR.length + 1)),
            readBytes: async (uri: string) => {
                if (removals.isDue(uri.slice(PATH_DIR.length + 1))) files.delete(uri);
                if (unreadable.has(uri)) throw new Error('EACCES');
                return files.get(uri) ?? null;
            },
            readText: async (uri: string) => (files.has(uri) ? decode(files.get(uri)) : null),
            writeBytes: async (uri: string, bytes: Uint8Array) => { writeFile(uri, bytes); },
            createExclusive: async (uri: string) => {
                if (refused.has(uri)) throw new Error('EACCES');
                if (files.has(uri)) return 'exists' as const;
                files.set(uri, new Uint8Array(0));
                return 'created' as const;
            },
            writeCreated: writeFile,
            delete: async (uri: string) => {
                removals.stopIfAsked(uri.slice(PATH_DIR.length + 1));
                files.delete(uri);
            },
            rename: (uri: string, name: string) => {
                if (files.has(uriOf(name))) throw new Error('EEXIST');
                files.set(uriOf(name), files.get(uri)!);
                files.delete(uri);
                return uriOf(name);
            },
        } as unknown as MobileFileSyncFullHost['path'] },
        put: (name, bytes) => { files.set(uriOf(name), bytes); },
        get: (name) => files.get(uriOf(name)),
        names: () => [...files.keys()].map((uri) => uri.slice(PATH_DIR.length + 1)).sort(),
        refuseCreate: (name) => { refused.add(uriOf(name)); },
        refuseRead: (name) => { unreadable.add(uriOf(name)); },
        stopHalfwayThroughWriteOf: (name) => { cutOff.add(uriOf(name)); },
        ...removals.controls,
    };
};

const sealWith = async (passphrase: string, text: string, saltByte = 7): Promise<Uint8Array> => {
    const material = await materialOf(passphrase, saltByte);
    return encryptSyncArtifact(encode(text), material, defaultSyncCryptoPrimitives, { kind: 'document' });
};

const materialOf = (passphrase: string, saltByte = 7) =>
    deriveSyncKeyMaterial(passphrase, new Uint8Array(16).fill(saltByte), CHEAP_KDF);

const openWith = async (passphrase: string, folder: Folder, name: string): Promise<string> => {
    const bytes = folder.get(name);
    const inspected = inspectSyncArtifact(bytes!);
    if (inspected.kind !== 'encrypted') throw new Error('Expected an encrypted file');
    const material = await deriveSyncKeyMaterial(passphrase, inspected.salt, inspected.params);
    return decode(await decryptSyncArtifact(bytes!, material.key, defaultSyncCryptoPrimitives,
        name === 'data.json.enc' ? { kind: 'document' } : { kind: 'recovery', artifactName: name }));
};

const openDevice = (folder: Folder, initial: { key?: Uint8Array; state?: SyncEncryptionLocalState } = {}) => {
    let key = initial.key ?? null;
    let state = initial.state ?? null;
    const lines: LogPayload[] = [];
    setLogger((line) => { lines.push(line); });
    const keyCache = {
        getKey: async () => key, setKey: async (next: Uint8Array) => { key = next; }, clearKey: async () => { key = null; },
    };
    const localState = { read: () => state, write: (next: SyncEncryptionLocalState | null) => { state = next; } };
    const fileSync = createMobileFileSync({
        os: () => 'android', saf: null, path: null,
        bookmarks: { supported: () => false, readText: async () => null },
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        encryption: { localState: {}, flush: async () => undefined, logEvent: () => undefined },
        crypto: defaultSyncCryptoPrimitives,
        ...folder.host,
    } as unknown as MobileFileSyncFullHost);
    const remote = async () => (await fileSync.createFileSyncEncryptionRemotePort(folder.syncFileUri))!;
    return {
        fileSync,
        state: () => state,
        leftoverLines: () => lines.filter((line) => line.context?.releaseCheck === 'v1.4.1/mobile-seals-leftover-temp')
            .map((line) => line.context),
        enable: async () => runEnableSyncEncryptionOverRemote(PASSPHRASE, await remote(), keyCache, localState,
            undefined, defaultSyncCryptoPrimitives, CHEAP_KDF),
        disable: async () => runDisableSyncEncryptionOverRemote(await remote(), keyCache, localState),
        changePassphrase: async () => runChangeSyncEncryptionPassphraseOverRemote(PASSPHRASE, OTHER_PASSPHRASE, await remote(),
            keyCache, localState, undefined, defaultSyncCryptoPrimitives, CHEAP_KDF),
        join: async () => runProvideSyncEncryptionPassphraseOverRemote(PASSPHRASE, 'data.json', await remote(), keyCache, localState),
        upgrade: async () => runUpgradeSyncEncryptionOverRemote(PASSPHRASE, async () => data, await remote(), keyCache, localState),
    };
};

const openService = (folder: Folder) => {
    const values = new Map<string, string>([[SYNC_BACKEND_KEY, 'file'], [SYNC_PATH_KEY, folder.syncFileUri]]);
    const secrets = new Map<string, string>();
    const storage = {
        getItem: async (name: string) => values.get(name) ?? null,
        setItem: async (name: string, value: string) => { values.set(name, value); },
        removeItem: async (name: string) => { values.delete(name); },
    };
    const state = createSyncEncryptionStateStore({
        storage,
        secureConfig: {
            getSecureConfigValue: async (name) => secrets.get(name) ?? null,
            setSecureConfigValue: async (name, value) => { secrets.set(name, value); },
            deleteSecureConfigValue: async (name) => { secrets.delete(name); },
        },
        readActiveScope: () => readSyncLocationScope(storage),
        log: { info: () => undefined, warn: () => undefined },
    });
    const { fileSync } = openDevice(folder);
    return createSyncEncryptionService<{ id: string }>({
        storage,
        state,
        crypto: defaultSyncCryptoPrimitives,
        fetch: vi.fn() as unknown as typeof fetch,
        readTrustedLocalData: async () => data,
        parseWebdavXml: () => { throw new Error('unused'); },
        loadWebDavConfig: async () => null,
        webDavRequestOptions: () => ({}),
        getDropboxClientId: async () => '',
        runDropboxAuthorized: (_clientId, operation) => operation('unused'),
        fileSync: {
            acquireLease: async (id: string) => ({ id }),
            openRemotePort: (uri: string) => fileSync.createFileSyncEncryptionRemotePort(uri),
            revalidateLease: async () => undefined,
            releaseLease: async () => undefined,
            isLeaseIdentityLostError: () => false,
        },
    });
};

const DAMAGED_FILES = [
    ['a cut-off encrypted file', async () => (await sealWith(PASSPHRASE, LEFTOVER_TEXT)).slice(0, 80)],
    ['a file cut off inside its header', async () => (await sealWith(PASSPHRASE, LEFTOVER_TEXT)).slice(0, 20)],
    ['an empty file', async () => new Uint8Array(0)],
    ['a text file', async () => encode('cut off')],
] as const;

const expectNothingReadable = (folder: Folder) => {
    for (const name of folder.names()) expect(decode(folder.get(name)), name).not.toContain('SECRET-TITLE');
};

afterEach(() => setLogger(consoleLogger));

describe.each([['Android folder access', openSafFolder], ['a plain path', openPathFolder]] as const)(
    'leftover sync temp files a desktop moved aside, over %s', (_label, openFolder) => {
        it('encrypts each one when encryption is turned on, and logs only counts', async () => {
            const folder = openFolder();
            folder.put('data.json', encode(DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            folder.put(LEGACY_STALE, encode(LEFTOVER_TEXT));
            const device = openDevice(folder);

            await device.enable();

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE, SEALED_LEGACY_STALE].sort());
            expectNothingReadable(folder);
            expect(await openWith(PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
            expect(await openWith(PASSPHRASE, folder, SEALED_LEGACY_STALE)).toBe(LEFTOVER_TEXT);
            expect(device.state()?.state).toBe('enabled');
            expect(device.leftoverLines()).toEqual([
                { releaseCheck: 'v1.4.1/mobile-seals-leftover-temp', operation: 'enable', sealed: 2, failed: 0 },
            ]);
        });

        it('keeps a leftover it cannot open byte for byte, and still encrypts a readable one whose name is taken', async () => {
            const folder = openFolder();
            const foreign = await sealWith(OTHER_PASSPHRASE, 'other device');
            folder.put('data.json', encode(DOCUMENT_TEXT));
            folder.put(SEALED_STALE, foreign);
            folder.put('data.json.enc.tmp.stale-2', encode('cut off'));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            const device = openDevice(folder);

            await device.enable();

            expect(folder.get(SEALED_STALE)).toEqual(foreign);
            expect(decode(folder.get('data.json.enc.tmp.stale-2'))).toBe('cut off');
            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE, `${SEALED_STALE}-2`, 'data.json.enc.tmp.stale-2'].sort());
            expect(await openWith(PASSPHRASE, folder, `${SEALED_STALE}-2`)).toBe(LEFTOVER_TEXT);
        });

        describe.each(DAMAGED_FILES)('with %s at the encrypted name', (_kind, damagedFile) => {
            const openDamagedFolder = async (library: 'data.json' | 'data.json.enc') => {
                const folder = openFolder();
                const damaged = await damagedFile();
                folder.put(library, library === 'data.json' ? encode(DOCUMENT_TEXT) : await sealWith(PASSPHRASE, DOCUMENT_TEXT));
                folder.put(SEALED_STALE, damaged);
                folder.put(STALE, encode(LEFTOVER_TEXT));
                const expectSealedBesideDamagedFile = async (passphrase: string) => {
                    expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE, `${SEALED_STALE}-2`].sort());
                    expect(folder.get(SEALED_STALE)).toEqual(damaged);
                    expect(await openWith(passphrase, folder, `${SEALED_STALE}-2`)).toBe(LEFTOVER_TEXT);
                    expect(await openWith(passphrase, folder, 'data.json.enc')).toBe(DOCUMENT_TEXT);
                };
                return { folder, expectSealedBesideDamagedFile };
            };

            it('turns encryption on', async () => {
                const { folder, expectSealedBesideDamagedFile } = await openDamagedFolder('data.json');
                const device = openDevice(folder);
                await device.enable();
                expect(device.state()).toMatchObject({ state: 'enabled' });
                expect(device.state()?.incompleteTransition).toBeUndefined();
                await expectSealedBesideDamagedFile(PASSPHRASE);
            });

            it('finishes turning encryption on after an earlier try stopped', async () => {
                const { folder, expectSealedBesideDamagedFile } = await openDamagedFolder('data.json');
                const device = openDevice(folder, { state: { state: 'off', incompleteTransition: 'enable' } });
                await device.enable();
                expect(device.state()?.incompleteTransition).toBeUndefined();
                await expectSealedBesideDamagedFile(PASSPHRASE);
            });

            it('joins', async () => {
                const { folder, expectSealedBesideDamagedFile } = await openDamagedFolder('data.json.enc');
                const device = openDevice(folder, { state: { state: 'remote-encrypted-no-key' } });
                expect(await device.join()).toBe('ok');
                await expectSealedBesideDamagedFile(PASSPHRASE);
            });

            it('changes the passphrase', async () => {
                const { folder, expectSealedBesideDamagedFile } = await openDamagedFolder('data.json.enc');
                const device = openDevice(folder, { key: (await materialOf(PASSPHRASE)).key, state: { state: 'enabled' } });
                await device.changePassphrase();
                expect(device.state()?.incompleteTransition).toBeUndefined();
                await expectSealedBesideDamagedFile(OTHER_PASSPHRASE);
            });
        });

        it('turns encryption on at the second try when the app stopped halfway through the encrypted copy', async () => {
            const folder = openFolder();
            folder.put('data.json', encode(DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            folder.stopHalfwayThroughWriteOf(SEALED_STALE);
            const device = openDevice(folder);
            await expect(device.enable()).rejects.toThrow('APP_STOPPED');
            const cutOff = folder.get(SEALED_STALE);
            expect(device.state()).toEqual({ state: 'off', incompleteTransition: 'enable' });
            expect(decode(folder.get('data.json'))).toBe(DOCUMENT_TEXT);

            await device.enable();

            expect(device.state()?.state).toBe('enabled');
            expect(folder.get(SEALED_STALE)).toEqual(cutOff);
            expect(await openWith(PASSPHRASE, folder, `${SEALED_STALE}-2`)).toBe(LEFTOVER_TEXT);
            expectNothingReadable(folder);
        });

        it.each([
            ['cannot be created', 'refuseCreate'],
            ['is only half written', 'stopHalfwayThroughWriteOf'],
        ] as const)('changes the passphrase completely when the encrypted copy of a leftover %s', async (_reason, failure) => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            folder[failure](SEALED_STALE);
            const device = openDevice(folder, { key: (await materialOf(PASSPHRASE)).key, state: { state: 'enabled' } });

            await device.changePassphrase();

            expect(device.state()?.state).toBe('enabled');
            expect(device.state()?.incompleteTransition).toBeUndefined();
            expect(await openWith(OTHER_PASSPHRASE, folder, 'data.json.enc')).toBe(DOCUMENT_TEXT);
            expect(decode(folder.get(STALE))).toBe(LEFTOVER_TEXT);
            expect(device.leftoverLines()).toEqual([
                { releaseCheck: 'v1.4.1/mobile-seals-leftover-temp', operation: 'change-passphrase', sealed: 0, failed: 1 },
            ]);
        });

        describe('a readable copy that an earlier step had moved aside but not deleted', () => {
            const openEncryptedFolder = async () => {
                const folder = openFolder();
                folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
                folder.put(MOVED_ASIDE, encode(LEFTOVER_TEXT));
                return folder;
            };
            const joining = { state: { state: 'remote-encrypted-no-key' } } as const;
            const enabled = async () => ({ key: (await materialOf(PASSPHRASE)).key, state: { state: 'enabled' } } as const);

            it('is encrypted when encryption is turned on', async () => {
                const folder = openFolder();
                folder.put('data.json', encode(DOCUMENT_TEXT));
                folder.put(MOVED_ASIDE, encode(LEFTOVER_TEXT));
                await openDevice(folder).enable();
                expect(folder.names()).toEqual([MOVED_ASIDE, 'data.json.enc'].sort());
                expectNothingReadable(folder);
            });

            it('is encrypted when a device joins', async () => {
                const folder = await openEncryptedFolder();
                const device = openDevice(folder, joining);
                expect(await device.join()).toBe('ok');
                expect(folder.names()).toEqual(['data.json.enc', SEALED_MOVED_ASIDE].sort());
                expect(await openWith(PASSPHRASE, folder, SEALED_MOVED_ASIDE)).toBe(LEFTOVER_TEXT);
                expect(device.leftoverLines()).toMatchObject([{ operation: 'join', sealed: 1, failed: 0 }]);
            });

            it('is encrypted when the passphrase changes, and opens again when encryption is turned off', async () => {
                const folder = await openEncryptedFolder();
                const device = openDevice(folder, await enabled());
                await device.changePassphrase();
                expect(folder.names()).toEqual(['data.json.enc', SEALED_MOVED_ASIDE].sort());
                expect(await openWith(OTHER_PASSPHRASE, folder, SEALED_MOVED_ASIDE)).toBe(LEFTOVER_TEXT);
                await device.disable();
                expect(decode(folder.get('data.json.tmp.stale-my0y1qgd-2-n45vopgq'))).toBe(LEFTOVER_TEXT);
            });

            it('is encrypted by the next join when the app stops between the rename and the delete', async () => {
                const folder = openFolder();
                folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
                folder.put(STALE, encode(LEFTOVER_TEXT));
                folder.stopBeforeDeletingMovedAsideCopy();
                expect(await openDevice(folder, joining).join()).toBe('ok');
                const movedAside = folder.names().find((name) => name.startsWith('.mindwtr-et-q-'))!;
                expect(decode(folder.get(movedAside))).toBe(LEFTOVER_TEXT);

                const next = openFolder();
                for (const name of folder.names()) next.put(name, folder.get(name)!);
                expect(await openDevice(next, joining).join()).toBe('ok');
                expectNothingReadable(next);
            });

            it.each([1, 2, 3, 4])('is no error when another device deletes it at read %i of a join', async (read) => {
                const folder = await openEncryptedFolder();
                folder.removeWhenRead(MOVED_ASIDE, read);
                const device = openDevice(folder, joining);
                expect(await device.join()).toBe('ok');
                expect(folder.names()).not.toContain(MOVED_ASIDE);
                expectNothingReadable(folder);
                for (const line of device.leftoverLines()) expect(line).toMatchObject({ failed: 0 });
            });

            it.each([1, 2, 3, 4])('is no error when another device deletes it at read %i of a passphrase change', async (read) => {
                const folder = await openEncryptedFolder();
                folder.removeWhenRead(MOVED_ASIDE, read);
                const device = openDevice(folder, await enabled());
                await device.changePassphrase();
                expect(device.state()?.incompleteTransition).toBeUndefined();
                expect(await openWith(OTHER_PASSPHRASE, folder, 'data.json.enc')).toBe(DOCUMENT_TEXT);
                expectNothingReadable(folder);
                for (const line of device.leftoverLines()) expect(line).toMatchObject({ failed: 0 });
            });
        });

        it('finishes an interrupted run that had written the encrypted copy but not removed the readable one', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            const sealedByEarlierVersion = await sealWith(PASSPHRASE, LEFTOVER_TEXT);
            folder.put(SEALED_STALE, sealedByEarlierVersion);
            folder.put(STALE, encode(LEFTOVER_TEXT));
            await openDevice(folder).enable();
            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE].sort());
            expect(folder.get(SEALED_STALE)).toEqual(sealedByEarlierVersion);
        });

        it('changes the passphrase of one that an earlier version sealed', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(SEALED_STALE, await sealWith(PASSPHRASE, LEFTOVER_TEXT));
            const device = openDevice(folder, { key: (await materialOf(PASSPHRASE)).key, state: { state: 'enabled' } });

            await device.changePassphrase();

            expect(await openWith(OTHER_PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
        });

        it('changes the passphrase of a sealed one, encrypts a readable one, and keeps one it cannot open', async () => {
            const folder = openFolder();
            folder.put('data.json', encode(DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            const device = openDevice(folder);
            await device.enable();
            const foreign = await sealWith('third phrase', 'other device');
            folder.put('data.json.enc.tmp.stale-3', foreign);
            folder.put('data.json.tmp.stale-4', encode(LEFTOVER_TEXT));

            await device.changePassphrase();

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE, 'data.json.enc.tmp.stale-3', 'data.json.enc.tmp.stale-4'].sort());
            expectNothingReadable(folder);
            for (const name of [SEALED_STALE, 'data.json.enc.tmp.stale-4']) {
                expect(await openWith(OTHER_PASSPHRASE, folder, name)).toBe(LEFTOVER_TEXT);
            }
            expect(folder.get('data.json.enc.tmp.stale-3')).toEqual(foreign);
        });

        it('opens a sealed one again when encryption is turned off, and keeps one it cannot open', async () => {
            const folder = openFolder();
            const foreign = await sealWith('third phrase', 'other device');
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(SEALED_STALE, await sealWith(PASSPHRASE, LEFTOVER_TEXT));
            folder.put('data.json.enc.tmp.stale-3', foreign);
            const device = openDevice(folder, { key: (await materialOf(PASSPHRASE)).key, state: { state: 'enabled' } });

            await device.disable();

            expect(folder.names()).toEqual(['data.json', STALE, 'data.json.enc.tmp.stale-3'].sort());
            expect(decode(folder.get(STALE))).toBe(LEFTOVER_TEXT);
            expect(folder.get('data.json.enc.tmp.stale-3')).toEqual(foreign);
            expect(device.state()).toBeNull();
        });

        it('encrypts a readable one when a device joins with the passphrase', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            const device = openDevice(folder, { state: { state: 'remote-encrypted-no-key' } });

            expect(await device.join()).toBe('ok');

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE].sort());
            expect(await openWith(PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
            expect(device.leftoverLines()).toEqual([
                { releaseCheck: 'v1.4.1/mobile-seals-leftover-temp', operation: 'join', sealed: 1, failed: 0 },
            ]);
        });

        it('joins even when a leftover cannot be encrypted, and then keeps the readable file', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            folder.refuseCreate(SEALED_STALE);
            const device = openDevice(folder, { state: { state: 'remote-encrypted-no-key' } });

            expect(await device.join()).toBe('ok');

            expect(device.state()?.state).toBe('enabled');
            expect(decode(folder.get(STALE))).toBe(LEFTOVER_TEXT);
            expect(device.leftoverLines()).toEqual([
                { releaseCheck: 'v1.4.1/mobile-seals-leftover-temp', operation: 'join', sealed: 0, failed: 1 },
            ]);
        });

        it('still reports an upgraded folder as upgraded, and encrypts the readable one', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            const device = openDevice(folder, { state: { state: 'enabled' } });

            expect((await device.upgrade()).outcome).toBe('already-upgraded');

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE].sort());
            expect(await openWith(PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
        });

        it('refuses to turn encryption on, and changes nothing, when a leftover cannot be read', async () => {
            const folder = openFolder();
            folder.put('data.json', encode(DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            folder.refuseRead(STALE);
            const device = openDevice(folder);

            await expect(device.enable()).rejects.toThrow();

            expect(folder.names()).toEqual(['data.json', STALE].sort());
            expect(device.state()).toBeNull();
        });

        it.each([
            ['off, with a sealed leftover', null, SEALED_STALE],
            ['on, with a readable leftover', PASSPHRASE, STALE],
            ['on, with a sealed leftover', PASSPHRASE, SEALED_STALE],
        ] as const)('reads and writes the library as before when encryption is %s', async (_state, passphrase, leftoverName) => {
            const folder = openFolder();
            const material = passphrase ? await materialOf(passphrase) : null;
            const libraryName = passphrase ? 'data.json.enc' : 'data.json';
            const leftover = leftoverName === STALE ? encode(LEFTOVER_TEXT) : await sealWith(OTHER_PASSPHRASE, LEFTOVER_TEXT);
            folder.put(libraryName, passphrase ? await sealWith(passphrase, DOCUMENT_TEXT) : encode(DOCUMENT_TEXT));
            folder.put(leftoverName, leftover);
            const state: SyncEncryptionLocalState | undefined = passphrase ? { state: 'enabled' } : undefined;
            const device = openDevice(folder, { key: material?.key, state });

            const first = await device.fileSync.readSyncFileVersioned(folder.syncFileUri, { material });
            expect(first.source).toBe('primary');
            await device.fileSync.writeSyncFile(folder.syncFileUri, { ...data, settings: { weekStart: 'monday' } },
                { material, expectedFingerprint: first.fingerprint });
            const second = await device.fileSync.readSyncFileVersioned(folder.syncFileUri, { material });

            expect(second.data.settings.weekStart).toBe('monday');
            expect(folder.get(leftoverName)).toEqual(leftover);
            expect(device.state()).toEqual(state ?? null);
        });

        it('joins through the encryption service with the leftover encrypted', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));
            const service = openService(folder);

            expect(await service.provideSyncEncryptionPassphrase(PASSPHRASE)).toBe('ok');

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE].sort());
            expect(await openWith(PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
        });

        it.each(['joins', 'changes the passphrase', 'upgrades', 'turns encryption on again'] as const)(
            'never accepts a sealed leftover as the library, after a device %s', async (step) => {
                const folder = openFolder();
                const material = await materialOf(PASSPHRASE);
                folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
                folder.put(STALE, encode(JSON.stringify({ ...data, settings: { weekStart: 'monday' } })));
                const device = openDevice(folder, step === 'joins' ? { state: { state: 'remote-encrypted-no-key' } }
                    : step === 'turns encryption on again' ? {} : { key: material.key, state: { state: 'enabled' } });
                if (step === 'joins') await openService(folder).provideSyncEncryptionPassphrase(PASSPHRASE);
                if (step === 'changes the passphrase') await device.changePassphrase();
                if (step === 'upgrades') await device.upgrade();
                if (step === 'turns encryption on again') await device.enable();
                const library = folder.get('data.json.enc')!;
                const header = inspectSyncArtifact(library);
                if (header.kind !== 'encrypted') throw new Error('Expected an encrypted library');
                const current = await deriveSyncKeyMaterial(step === 'changes the passphrase' ? OTHER_PASSPHRASE : PASSPHRASE, header.salt, header.params);
                const read = () => openDevice(folder, { state: { state: 'enabled' } }).fileSync
                    .readSyncFileVersioned(folder.syncFileUri, { material: current });
                expect((await read()).data.settings.weekStart).toBeUndefined();

                folder.put('data.json.enc', folder.get(SEALED_STALE)!);

                await expect(read()).rejects.toThrow();
            },
        );

        it('upgrades through the encryption service with the leftover encrypted', async () => {
            const folder = openFolder();
            folder.put('data.json.enc', await sealWith(PASSPHRASE, DOCUMENT_TEXT));
            folder.put(STALE, encode(LEFTOVER_TEXT));

            await openService(folder).upgradeSyncEncryption(PASSPHRASE);

            expect(folder.names()).toEqual(['data.json.enc', SEALED_STALE].sort());
            expect(await openWith(PASSPHRASE, folder, 'data.json.enc')).toBe(DOCUMENT_TEXT);
            expect(await openWith(PASSPHRASE, folder, SEALED_STALE)).toBe(LEFTOVER_TEXT);
        });

        it.each([
            ['plaintext', 'data.json', SEALED_STALE],
            ['encrypted', 'data.json.enc', STALE],
        ] as const)('does not make a fully %s folder look partly encrypted', async (found, libraryName, leftoverName) => {
            const folder = openFolder();
            folder.put(libraryName, found === 'encrypted' ? await sealWith(PASSPHRASE, DOCUMENT_TEXT) : encode(DOCUMENT_TEXT));
            folder.put(leftoverName, leftoverName === STALE ? encode(LEFTOVER_TEXT) : await sealWith(OTHER_PASSPHRASE, LEFTOVER_TEXT));
            expect(await openService(folder).recheckPartlyEncryptedLocation()).toBe(found);
        });

        it.each([STALE, SEALED_STALE, LEGACY_STALE])('counts %s as an earlier copy, so a missing library is not replaced', async (name) => {
            const folder = openFolder();
            folder.put(name, encode(LEFTOVER_TEXT));
            expect(await openDevice(folder).fileSync.listBlockingRetainedGenerations(folder.syncFileUri)).toEqual([name]);
        });
    });

describe('names of leftover sync temp files', () => {
    it('put the encryption mark before the temp suffix, as the desktop does', () => {
        for (const [plain, sealed] of [[STALE, SEALED_STALE], [LEGACY_STALE, SEALED_LEGACY_STALE]]) {
            expect(syncEncryptedArtifactName(plain)).toBe(sealed);
            expect(syncPlaintextArtifactName(sealed)).toBe(plain);
        }
        expect(syncEncryptedArtifactName('https://host/data.json.tmp.stale-1/data.json')).toBe('https://host/data.json.tmp.stale-1/data.json.enc');
    });
});
