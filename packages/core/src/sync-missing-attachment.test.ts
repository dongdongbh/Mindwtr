import { describe, expect, it } from 'vitest';
import type { AppData, Attachment, Task } from './types';
import { mergeAppData } from './sync';
import { normalizeAppData } from './sync-normalization';
import { areSyncPayloadsEqual, sanitizeAppDataForRemote } from './sync-helpers';
import { applyImportSource } from './import-runner';
import { markMissingLocalAttachmentFiles, runAttachmentCleanupLifecycle } from './attachment-cleanup';
import { serializeBackupData, validateBackupJson } from './backup-transfer';

const T0 = '2026-07-01T00:00:00.000Z';
const T1 = '2026-07-02T00:00:00.000Z';
const FILE = '/home/me/.local/share/mindwtr/attachments/x.pdf';
const attachment = (patch: Partial<Attachment> = {}): Attachment => ({
    id: 'x', kind: 'file', title: 'x.pdf', uri: FILE, localStatus: 'available', createdAt: T0, updatedAt: T0, ...patch,
});
const task = (patch: Partial<Task> = {}): Task => ({
    id: 't1', title: 'T', status: 'inbox', tags: [], contexts: [], createdAt: T0, updatedAt: T0, rev: 1, revBy: 'a', ...patch,
} as Task);
const doc = (tasks: Task[]): AppData => normalizeAppData({ tasks, projects: [], sections: [], areas: [], people: [], settings: {} } as AppData);

type Device = { name: string; data: AppData; uploads: boolean };
type Location = { stored: AppData | null; writes: number; mergesOnServer: boolean };

const overTheWire = (data: AppData): AppData => JSON.parse(JSON.stringify(data)) as AppData;
const row = (data: AppData): Attachment | undefined => data.tasks.find((item) => item.id === 't1')?.attachments?.[0];

const upload = (data: AppData): AppData => ({ ...data, tasks: data.tasks.map((owner) => ({
    ...owner,
    attachments: owner.attachments?.map((item) => (
        !owner.deletedAt && !item.deletedAt && !item.cloudKey && item.uri && item.localStatus === 'available'
            ? { ...item, cloudKey: `attachments/${item.id}.pdf` }
            : item
    )),
})) });

const sync = (device: Device, location: Location): void => {
    const merged = location.stored ? mergeAppData(device.data, location.stored) : device.data;
    device.data = device.uploads ? upload(merged) : merged;
    const next = overTheWire(sanitizeAppDataForRemote(device.data));
    if (location.stored && areSyncPayloadsEqual(next, sanitizeAppDataForRemote(location.stored))) return;
    location.writes += 1;
    location.stored = location.mergesOnServer && location.stored ? overTheWire(mergeAppData(location.stored, next)) : next;
};

const filesTheCleanupRemoves = async (device: Device): Promise<string[]> => {
    const removed: string[] = [];
    await runAttachmentCleanupLifecycle({ appData: device.data, deleteLocalAttachment: async (item) => { removed.push(item.uri); return true; } });
    return removed;
};

const loadBackup = async (mode: 'backup' | 'backup-merge', source: AppData): Promise<AppData> => markMissingLocalAttachmentFiles(
    applyImportSource(mode, doc([]), validateBackupJson(serializeBackupData(source)).data!).data as AppData,
    async () => 'confirmed-not-found',
);

const orders = <T>(items: T[]): T[][] => (items.length < 2 ? [items] : items.flatMap((item, index) => (
    orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
)));

const cases = (['backup', 'backup-merge'] as const).flatMap((mode) => [true, false].flatMap((mergesOnServer) => (
    [['computer', 'phone'], ['computer', 'phone', 'tablet']].flatMap((names) => orders(names).map((order) => ({ mode, mergesOnServer, order })))
)));

describe('a file attachment that is only missing on this device', () => {
    it.each(cases)('is never deleted on the computer that has it: $mode, server merges $mergesOnServer, order $order', async ({ mode, mergesOnServer, order }) => {
        const library = doc([task({ attachments: [attachment()] })]);
        const devices: Record<string, Device> = {
            computer: { name: 'computer', data: library, uploads: true },
            phone: { name: 'phone', data: await loadBackup(mode, library), uploads: true },
            tablet: { name: 'tablet', data: await loadBackup('backup-merge', library), uploads: true },
        };
        const location: Location = { stored: null, writes: 0, mergesOnServer };

        for (let round = 0; round < 3; round += 1) for (const name of order) sync(devices[name]!, location);
        const settledWrites = location.writes;
        const settledDocument = JSON.stringify(location.stored);
        for (const name of order) sync(devices[name]!, location);

        expect(location.writes).toBe(settledWrites);
        expect(JSON.stringify(location.stored)).toBe(settledDocument);
        for (const name of order) {
            expect(row(devices[name]!.data)).toMatchObject({ id: 'x', cloudKey: 'attachments/x.pdf' });
            expect(row(devices[name]!.data)?.deletedAt).toBeUndefined();
        }
        expect(row(devices.computer!.data)).toMatchObject({ uri: FILE, localStatus: 'available' });
        expect(await filesTheCleanupRemoves(devices.computer!)).toEqual([]);
    });

    const settledLibrary = (names: string[], mergesOnServer: boolean): { devices: Device[]; location: Location } => {
        const location: Location = { stored: null, writes: 0, mergesOnServer };
        const devices = names.map((name): Device => ({ name, data: doc([task()]), uploads: false }));
        for (let round = 0; round < 2; round += 1) for (const device of devices) sync(device, location);
        return { devices, location: Object.assign(location, { writes: 0 }) };
    };
    const syncRounds = (devices: Device[], location: Location): void => {
        for (let round = 0; round < 3; round += 1) for (const device of devices) sync(device, location);
    };

    it.each([true, false])('never grows or flickers when the location already holds a record without a file, server merges %s', (mergesOnServer) => {
        const { devices, location } = settledLibrary(['a', 'b', 'c'], mergesOnServer);
        const { localStatus: _localStatus, ...record } = attachment({ uri: '' });
        location.stored = { ...location.stored!, tasks: location.stored!.tasks.map((owner) => ({ ...owner, attachments: [record] })) };
        syncRounds(devices, location);

        expect(location.writes).toBe(0);
        for (const device of devices) {
            expect(device.data.tasks[0]!.attachments).toHaveLength(1);
            expect(row(device.data)?.deletedAt).toBeUndefined();
        }

        devices[0]!.data = { ...devices[0]!.data, tasks: devices[0]!.data.tasks.map((owner) => ({ ...owner, title: 'Edited', updatedAt: T1, rev: 2, revBy: 'b' })) };
        syncRounds(devices, location);

        expect(location.writes).toBe(1);
        expect(row(location.stored!)?.deletedAt).toBeUndefined();
        expect(devices.map((device) => device.data.tasks[0]!.title)).toEqual(['Edited', 'Edited', 'Edited']);
    });

    it('settles when a file attachment is a web address that only its own device holds', () => {
        const { devices, location } = settledLibrary(['a', 'b'], false);
        devices[0]!.data = { ...devices[0]!.data, tasks: [task({ rev: 2, attachments: [attachment({ uri: 'https://example.com/x.pdf' })] })] };
        syncRounds(devices, location);

        expect(location.writes).toBe(1);
        expect(row(devices[0]!.data)).toMatchObject({ uri: 'https://example.com/x.pdf' });
        expect(row(devices[0]!.data)?.deletedAt).toBeUndefined();
    });

    it('still sends the deletion that the person made and the deletion of the task it belongs to', () => {
        const missing = attachment({ localStatus: 'missing' });
        const deletedByPerson = sanitizeAppDataForRemote(doc([task({ attachments: [{ ...missing, deletedAt: T1, updatedAt: T1 }] })]));
        const deletedWithTask = sanitizeAppDataForRemote(doc([task({ deletedAt: T1, attachments: [missing] })]));

        expect(row(deletedByPerson)).toMatchObject({ id: 'x', deletedAt: T1, uri: '' });
        expect(row(deletedWithTask)).toMatchObject({ id: 'x', deletedAt: T0, uri: '' });
    });
});
