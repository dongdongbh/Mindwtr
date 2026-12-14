import { describe, expect, it, vi } from 'vitest';
import {
    applyAttachmentCleanupResult,
    findDeletedAttachmentsForFileCleanup,
    findLiveAttachmentResourceReferences,
    findOrphanedAttachments,
    hasFreshAttachmentCleanupWork,
    isAttachmentCloudResourceReferenced,
    isAttachmentLocalResourceReferenced,
    PENDING_REMOTE_ATTACHMENT_DELETE_MAX_ATTEMPTS,
    runAttachmentCleanupLifecycle,
} from './attachment-cleanup';
import type { AppData, Attachment } from './types';
import * as logger from './logger';

const buildData = (): AppData => ({
    tasks: [],
    projects: [],
    sections: [],
    areas: [],
    settings: {},
});

describe('findOrphanedAttachments', () => {
    it('treats deleted attachments on active tasks as orphaned cleanup candidates', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'inbox',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                },
            ],
        });

        const orphaned = findOrphanedAttachments(data);
        expect(orphaned.map((attachment) => attachment.id)).toEqual(['a1']);
    });

    it('keeps attachments on deleted but restorable tasks', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'done',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deletedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
            ],
        });

        const orphaned = findOrphanedAttachments(data);
        expect(orphaned).toHaveLength(0);
    });

    it('detects attachments on purged tasks', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'done',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deletedAt: new Date().toISOString(),
            purgedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
            ],
        });

        const orphaned = findOrphanedAttachments(data);
        expect(orphaned.map((a) => a.id)).toEqual(['a1']);
    });

    it('keeps attachments on deleted but restorable projects until purge', () => {
        const data = buildData();
        data.projects.push({
            id: 'p1',
            title: 'Project',
            status: 'active',
            color: '#2563eb',
            order: 0,
            tagIds: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deletedAt: new Date().toISOString(),
            attachments: [{
                id: 'a1',
                kind: 'file',
                title: 'file',
                uri: '/tmp/project-file',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            }],
        });

        expect(findOrphanedAttachments(data)).toHaveLength(0);

        data.projects[0].purgedAt = new Date().toISOString();
        expect(findOrphanedAttachments(data).map((attachment) => attachment.id)).toEqual(['a1']);
    });

    it('keeps attachments referenced by active tasks', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'inbox',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
            ],
        });

        const orphaned = findOrphanedAttachments(data);
        expect(orphaned).toHaveLength(0);
    });
});

describe('findDeletedAttachmentsForFileCleanup', () => {
    it('finds deleted attachments on active tasks and projects', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'inbox',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'audio',
                    uri: '',
                    cloudKey: 'attachments/a1.m4a',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                },
            ],
        });
        data.projects.push({
            id: 'p1',
            title: 'Project',
            status: 'active',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a2',
                    kind: 'file',
                    title: 'doc',
                    uri: '/tmp/doc',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                },
            ],
        });

        const deleted = findDeletedAttachmentsForFileCleanup(data);
        expect(deleted.map((a) => a.id).sort()).toEqual(['a1', 'a2']);
    });

    it('returns deleted attachments even when parents are deleted', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'done',
            contexts: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            deletedAt: new Date().toISOString(),
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                },
            ],
        });

        const deleted = findDeletedAttachmentsForFileCleanup(data);
        expect(deleted.map((a) => a.id)).toEqual(['a1']);
    });
});

describe('findLiveAttachmentResourceReferences', () => {
    it('tracks live local URIs and cloud keys while ignoring purged records', () => {
        const data = buildData();
        data.tasks.push({
            id: 'live-task',
            title: 'Live',
            status: 'inbox',
            contexts: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            attachments: [
                {
                    id: 'live',
                    kind: 'file',
                    title: 'live',
                    uri: 'file:///tmp/shared',
                    cloudKey: 'attachments/shared.txt',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
                {
                    id: 'deleted',
                    kind: 'file',
                    title: 'deleted',
                    uri: '/tmp/deleted',
                    cloudKey: 'attachments/deleted.txt',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                    deletedAt: '2026-01-02T00:00:00.000Z',
                },
            ],
        });
        data.projects.push({
            id: 'deleted-project',
            title: 'Deleted Project',
            status: 'active',
            color: '#000000',
            order: 0,
            tagIds: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            deletedAt: '2026-01-02T00:00:00.000Z',
            purgedAt: '2026-01-02T00:00:00.000Z',
            attachments: [
                {
                    id: 'deleted-parent',
                    kind: 'file',
                    title: 'deleted-parent',
                    uri: '/tmp/deleted-parent',
                    cloudKey: 'attachments/deleted-parent.txt',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
        });

        const references = findLiveAttachmentResourceReferences(data);
        expect(Array.from(references.localUris)).toEqual(['/tmp/shared']);
        expect(Array.from(references.cloudKeys)).toEqual(['attachments/shared.txt']);
    });

    it('detects cleanup targets that share a live local URI or cloud key', () => {
        const data = buildData();
        data.tasks.push({
            id: 'live-task',
            title: 'Live',
            status: 'inbox',
            contexts: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            attachments: [
                {
                    id: 'live',
                    kind: 'file',
                    title: 'live',
                    uri: '/tmp/shared',
                    cloudKey: 'attachments/shared.txt',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
        });

        const references = findLiveAttachmentResourceReferences(data);
        expect(isAttachmentLocalResourceReferenced({
            id: 'orphan',
            kind: 'file',
            title: 'orphan',
            uri: 'file:///tmp/shared',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        }, references)).toBe(true);
        expect(isAttachmentCloudResourceReferenced({
            cloudKey: 'attachments/shared.txt',
        }, references)).toBe(true);
        expect(isAttachmentLocalResourceReferenced({
            id: 'other',
            kind: 'file',
            title: 'other',
            uri: '/tmp/other',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
        }, references)).toBe(false);
        expect(isAttachmentCloudResourceReferenced({
            cloudKey: 'attachments/other.txt',
        }, references)).toBe(false);
    });

    const buildLiveReferences = (uri: string) => {
        const data = buildData();
        data.tasks.push({
            id: 'live-task',
            title: 'Live',
            status: 'inbox',
            contexts: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            attachments: [{
                id: 'live',
                kind: 'file',
                title: 'live',
                uri,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
            }],
        });
        return findLiveAttachmentResourceReferences(data);
    };

    const orphanWithUri = (uri: string) => ({
        id: 'orphan',
        kind: 'file' as const,
        title: 'orphan',
        uri,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
    });

    it('matches percent-encoded and decoded spellings of the same local uri', () => {
        expect(isAttachmentLocalResourceReferenced(
            orphanWithUri('/a/My File.pdf'),
            buildLiveReferences('file:///a/My%20File.pdf'),
        )).toBe(true);
        expect(isAttachmentLocalResourceReferenced(
            orphanWithUri('file:///a/My%20File.pdf'),
            buildLiveReferences('/a/My File.pdf'),
        )).toBe(true);
    });

    it('matches a backslash-separated windows path against its forward-slash twin', () => {
        expect(isAttachmentLocalResourceReferenced(
            orphanWithUri('C:/Users/me/Docs/report.pdf'),
            buildLiveReferences('C:\\Users\\me\\Docs\\report.pdf'),
        )).toBe(true);
    });

    it('matches Windows drive paths case-insensitively across file URI spellings', () => {
        expect(isAttachmentLocalResourceReferenced(
            orphanWithUri('C:/Users/Alice/Docs/Report.PDF'),
            buildLiveReferences('file:///c:/users/alice/docs/report.pdf'),
        )).toBe(true);
    });

    it('tolerates malformed percent sequences without throwing', () => {
        expect(() => buildLiveReferences('/a/100%.pdf')).not.toThrow();
        expect(isAttachmentLocalResourceReferenced(
            orphanWithUri('/a/100%.pdf'),
            buildLiveReferences('/a/100%.pdf'),
        )).toBe(true);
    });
});

describe('hasFreshAttachmentCleanupWork', () => {
    const now = '2026-07-14T12:00:00.000Z';
    const fileTombstone = (overrides: Record<string, unknown> = {}) => ({
        id: 'a1',
        kind: 'file' as const,
        title: 'file',
        uri: '/managed/file.pdf',
        createdAt: now,
        updatedAt: now,
        deletedAt: now,
        ...overrides,
    });
    const withTaskAttachment = (attachment: Record<string, unknown>, taskOverrides: Record<string, unknown> = {}): AppData => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'next',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            attachments: [attachment],
            ...taskOverrides,
        } as AppData['tasks'][number]);
        return data;
    };

    it('fires for an unprocessed file tombstone and goes quiet once stamped and cleared', () => {
        expect(hasFreshAttachmentCleanupWork(withTaskAttachment(fileTombstone({ cloudKey: 'attachments/file.pdf' })))).toBe(true);
        expect(hasFreshAttachmentCleanupWork(
            withTaskAttachment(fileTombstone({ localStatus: 'missing', cloudKey: undefined })),
        )).toBe(false);
    });

    it('fires for a stamped tombstone whose cloud key is not covered by a pending delete', () => {
        const uncovered = withTaskAttachment(fileTombstone({ localStatus: 'missing', cloudKey: 'attachments/file.pdf' }));
        expect(hasFreshAttachmentCleanupWork(uncovered)).toBe(true);

        const covered = withTaskAttachment(fileTombstone({ localStatus: 'missing', cloudKey: 'attachments/file.pdf' }));
        covered.settings.attachments = {
            pendingRemoteDeletes: [{ cloudKey: 'attachments/file.pdf', attempts: 1 }],
        };
        expect(hasFreshAttachmentCleanupWork(covered)).toBe(false);
    });

    it('immediately drains only fresh entries left by the legacy File publication journal', () => {
        const data = buildData();
        const cloudKey = `attachments/a1.${'1'.repeat(64)}.pdf`;
        data.settings.attachments = {
            pendingRemoteDeletes: [{ cloudKey, attempts: 0 }],
        };
        expect(hasFreshAttachmentCleanupWork(data)).toBe(true);

        data.settings.attachments.pendingRemoteDeletes = [{ cloudKey, attempts: 1 }];
        expect(hasFreshAttachmentCleanupWork(data)).toBe(false);
    });

    it('fires for records on purged parents and ignores live attachments', () => {
        expect(hasFreshAttachmentCleanupWork(withTaskAttachment(
            fileTombstone({ deletedAt: undefined }),
            { status: 'done', deletedAt: now, purgedAt: now },
        ))).toBe(true);
        expect(hasFreshAttachmentCleanupWork(withTaskAttachment(fileTombstone({ deletedAt: undefined })))).toBe(false);
    });
});

describe('remote attachment retention and batching', () => {
    const now = '2026-07-14T12:00:00.000Z';
    const H1 = `attachments/a1.${'1'.repeat(64)}.pdf`;
    const H2 = `attachments/a1.${'2'.repeat(64)}.pdf`;
    const H3 = `attachments/a1.${'3'.repeat(64)}.pdf`;

    const makeAttachment = (cloudKey: string, overrides: Partial<Attachment> = {}): Attachment => ({
        id: 'a1',
        kind: 'file',
        title: 'report.pdf',
        uri: '/managed/report.pdf',
        cloudKey,
        createdAt: now,
        updatedAt: now,
        ...overrides,
    });

    const withAttachments = (...attachments: Attachment[]): AppData => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'next',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            attachments,
        });
        return data;
    };

    it('retains a File Sync generation while clearing its tombstone metadata', async () => {
        const data = withAttachments(makeAttachment(H1, { deletedAt: now }));
        data.settings.attachments = {
            pendingRemoteDeletes: [{ cloudKey: H1, title: 'report.pdf', attempts: 3 }],
        };
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment,
            shouldRetainRemoteAttachment: () => true,
        });

        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(result.appData.tasks[0].attachments?.[0]?.cloudKey).toBeUndefined();
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });

    it('bounds remote deletes and preserves unprocessed attempt state', async () => {
        const data = withAttachments(makeAttachment(H3));
        data.settings.attachments = {
            pendingRemoteDeletes: [
                { cloudKey: H1, title: 'one', attempts: 1 },
                { cloudKey: H2, title: 'two', attempts: 2 },
                { cloudKey: 'attachments/a1.4.pdf', title: 'three', attempts: 3 },
            ],
        };
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            maxAttachmentTargets: 2,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment,
        });

        expect(deleteRemoteAttachment.mock.calls.map(([target]) => target.cloudKey)).toEqual([H1, H2]);
        expect(result.reachedBatchLimit).toBe(true);
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toEqual([
            { cloudKey: 'attachments/a1.4.pdf', title: 'three', attempts: 3 },
        ]);
    });
});

describe('batched tombstone cleanup', () => {
    it('reaches unprocessed tombstones behind a full batch of processed ones, so fresh work settles', async () => {
        const now = '2026-07-14T12:00:00.000Z';
        const tombstone = (id: string, overrides: Partial<Attachment> = {}): Attachment => ({
            id, kind: 'file', title: id, uri: `/managed/${id}`, createdAt: now, updatedAt: now, deletedAt: now, ...overrides,
        });
        let data = buildData();
        data.tasks.push({
            id: 't1', title: 'Task', status: 'next', contexts: [], createdAt: now, updatedAt: now,
            attachments: Array.from({ length: 3 }, (_, index) => tombstone(`done-${index}`, { localStatus: 'missing' })),
        });
        data.projects.push({
            id: 'p1', title: 'Project', status: 'active', color: '#000000', order: 0, tagIds: [], createdAt: now, updatedAt: now,
            attachments: [tombstone('fresh-0'), tombstone('fresh-1')],
        } as AppData['projects'][number]);

        for (let cycle = 0; cycle < 3 && hasFreshAttachmentCleanupWork(data); cycle += 1) {
            data = (await runAttachmentCleanupLifecycle({
                appData: data, now: () => now, maxAttachmentTargets: 2, deleteLocalAttachment: vi.fn(async () => undefined),
            })).appData;
        }

        expect(hasFreshAttachmentCleanupWork(data)).toBe(false);
        expect(data.projects[0].attachments?.map((attachment) => attachment.localStatus)).toEqual(['missing', 'missing']);
    });
});

describe('legacy record removal coverage', () => {
    it('removal now reaches only purged-parent records through applyAttachmentCleanupResult', () => {
        const data: AppData = {
            tasks: [
                {
                    id: 't1',
                    title: 'Task',
                    status: 'done',
                    contexts: [],
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                    purgedAt: new Date().toISOString(),
                    attachments: [
                        {
                            id: 'a1',
                            kind: 'file',
                            title: 'file',
                            uri: '/tmp/file',
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                        },
                    ],
                },
            ],
            projects: [
                {
                    id: 'p1',
                    title: 'Project',
                    status: 'active',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    deletedAt: new Date().toISOString(),
                    attachments: [
                        {
                            id: 'a2',
                            kind: 'file',
                            title: 'file2',
                            uri: '/tmp/file2',
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                            deletedAt: new Date().toISOString(),
                        },
                    ],
                },
            ],
            sections: [],
            areas: [],
            settings: {},
        };

        const cleaned = applyAttachmentCleanupResult(data, {
            lastCleanupAt: new Date().toISOString(),
            removableAttachmentIds: ['a1'],
            processedFileTombstoneIds: ['a2'],
        });


        expect(cleaned.tasks[0].attachments).toHaveLength(0);
        expect(cleaned.projects[0].attachments?.map((attachment) => attachment.id)).toEqual(['a2']);
        expect(cleaned.projects[0].attachments?.[0]?.localStatus).toBe('missing');
    });

    it('clears cloud keys only on deleted records and bumps their updatedAt', () => {
        const stamp = '2026-07-14T12:00:00.000Z';
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'next',
            contexts: [],
            createdAt: stamp,
            updatedAt: stamp,
            attachments: [
                {
                    id: 'tombstone',
                    kind: 'file',
                    title: 'tombstone',
                    uri: '',
                    cloudKey: 'attachments/shared.pdf',
                    createdAt: stamp,
                    updatedAt: stamp,
                    deletedAt: stamp,
                },
                {
                    id: 'live-twin',
                    kind: 'file',
                    title: 'live-twin',
                    uri: '/managed/shared.pdf',
                    cloudKey: 'attachments/shared.pdf',
                    createdAt: stamp,
                    updatedAt: stamp,
                },
            ],
        });

        const cleaned = applyAttachmentCleanupResult(data, {
            lastCleanupAt: '2026-07-15T00:00:00.000Z',
            clearedCloudKeys: ['attachments/shared.pdf'],
        });
        const [tombstone, liveTwin] = cleaned.tasks[0].attachments ?? [];
        expect(tombstone?.cloudKey).toBeUndefined();
        expect(tombstone?.updatedAt).toBe('2026-07-15T00:00:00.000Z');
        expect(liveTwin?.cloudKey).toBe('attachments/shared.pdf');
        expect(liveTwin?.updatedAt).toBe(stamp);
    });
});

describe('applyAttachmentCleanupResult', () => {
    it('stores cleanup metadata and removes all orphaned attachments when not batch-limited', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'done',
            contexts: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            deletedAt: '2026-01-01T00:00:00.000Z',
            purgedAt: '2026-01-01T00:00:00.000Z',
            attachments: [
                {
                    id: 'a1',
                    kind: 'file',
                    title: 'file',
                    uri: '/tmp/file',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
        });

        const orphaned = findOrphanedAttachments(data);
        const cleaned = applyAttachmentCleanupResult(data, {
            lastCleanupAt: '2026-01-02T00:00:00.000Z',
            orphanedAttachments: orphaned,
            removableAttachmentIds: orphaned.map((attachment) => attachment.id),
            pendingRemoteDeletes: [{ cloudKey: 'attachments/missing.txt', attempts: 1 }],
        });

        expect(cleaned.tasks[0].attachments).toEqual([]);
        expect(cleaned.settings.attachments?.lastCleanupAt).toBe('2026-01-02T00:00:00.000Z');
        expect(cleaned.settings.attachments?.pendingRemoteDeletes).toEqual([
            { cloudKey: 'attachments/missing.txt', attempts: 1 },
        ]);
    });

    it('drops pending remote attachment deletes after max attempts or expiry', () => {
        const data = buildData();

        const cleaned = applyAttachmentCleanupResult(data, {
            lastCleanupAt: '2026-02-01T00:00:00.000Z',
            pendingRemoteDeletes: [
                {
                    cloudKey: 'attachments/too-many.txt',
                    attempts: PENDING_REMOTE_ATTACHMENT_DELETE_MAX_ATTEMPTS,
                    lastErrorAt: '2026-01-31T00:00:00.000Z',
                },
                {
                    cloudKey: 'attachments/too-old.txt',
                    attempts: 1,
                    lastErrorAt: '2025-12-01T00:00:00.000Z',
                },
                {
                    cloudKey: 'attachments/recent.txt',
                    attempts: 1,
                    lastErrorAt: '2026-01-31T00:00:00.000Z',
                },
            ],
        });

        expect(cleaned.settings.attachments?.pendingRemoteDeletes).toEqual([
            {
                cloudKey: 'attachments/recent.txt',
                attempts: 1,
                lastErrorAt: '2026-01-31T00:00:00.000Z',
            },
        ]);
    });

    it('removes only processed orphaned attachments when batch-limited', () => {
        const data = buildData();
        data.tasks.push({
            id: 't1',
            title: 'Task',
            status: 'done',
            contexts: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            deletedAt: '2026-01-01T00:00:00.000Z',
            purgedAt: '2026-01-01T00:00:00.000Z',
            attachments: [
                {
                    id: 'processed',
                    kind: 'file',
                    title: 'processed',
                    uri: '/tmp/processed',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
                {
                    id: 'deferred',
                    kind: 'file',
                    title: 'deferred',
                    uri: '/tmp/deferred',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
        });

        const cleaned = applyAttachmentCleanupResult(data, {
            lastCleanupAt: '2026-01-02T00:00:00.000Z',
            orphanedAttachments: findOrphanedAttachments(data),
            processedOrphanedIds: ['processed'],
            removableAttachmentIds: ['processed'],
            reachedBatchLimit: true,
        });

        expect(cleaned.tasks[0].attachments?.map((attachment) => attachment.id)).toEqual(['deferred']);
        expect(cleaned.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });
});

describe('runAttachmentCleanupLifecycle', () => {
    const now = '2026-07-14T12:00:00.000Z';

    it.each([
        ['file tombstone', false],
        ['purged task', true],
        ['purged project', true],
    ] as const)('retains the same remote object after local validation refuses a %s', async (owner, hadPendingDelete) => {
        const cloudKey = 'attachments/shared.pdf';
        const remoteOnly = { cloudKey: 'attachments/remote-only.pdf' };
        const previous = { cloudKey, title: 'Shared', attempts: 2, lastErrorAt: now };
        const attachment: Attachment = {
            id: 'shared', kind: 'file', title: 'Shared', uri: '/managed/shared.pdf', cloudKey,
            localStatus: 'available', createdAt: now, updatedAt: now,
            ...(owner === 'file tombstone' ? { deletedAt: now } : {}),
        };
        const entity = { id: 'owner', title: 'Owner', createdAt: now, updatedAt: now, attachments: [attachment],
            ...(owner === 'file tombstone' ? {} : { purgedAt: now, deletedAt: now }) };
        const data = buildData();
        if (owner === 'purged project') data.projects.push({ ...entity, status: 'archived', color: '#2563eb', order: 0, tagIds: [] });
        else data.tasks.push({ ...entity, status: 'next', tags: [], contexts: [] });
        data.settings.attachments = { pendingRemoteDeletes: hadPendingDelete ? [previous, remoteOnly] : [remoteOnly] };
        const deleteLocalAttachment = vi.fn(async () => false);
        const deleteRemoteAttachment = vi.fn(async () => undefined);
        const resolveRemoteDeleteAttachment = vi.fn(async () => deleteRemoteAttachment);

        const first = await runAttachmentCleanupLifecycle({
            appData: data, now: () => now, deleteLocalAttachment, resolveRemoteDeleteAttachment,
        });

        expect(deleteLocalAttachment).toHaveBeenCalledWith(attachment);
        expect(deleteRemoteAttachment.mock.calls).toEqual([[expect.objectContaining(remoteOnly)]]);
        const retained = owner === 'purged project' ? first.appData.projects[0] : first.appData.tasks[0];
        expect(retained.attachments).toEqual([attachment]);
        expect(first.processedOrphanedIds.size).toBe(0);
        expect(first.appData.settings.attachments?.pendingRemoteDeletes).toEqual(hadPendingDelete ? [previous] : undefined);
        expect(hasFreshAttachmentCleanupWork(first.appData)).toBe(true);

        deleteLocalAttachment.mockResolvedValue(true);
        deleteRemoteAttachment.mockClear();
        const retried = await runAttachmentCleanupLifecycle({
            appData: first.appData, now: () => now, deleteLocalAttachment, resolveRemoteDeleteAttachment,
        });

        expect(deleteRemoteAttachment.mock.calls).toEqual([[expect.objectContaining({ cloudKey })]]);
        expect(retried.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
        expect(hasFreshAttachmentCleanupWork(retried.appData)).toBe(false);
    });

    it('keeps a queued remote delete pending until its linked local file gets a cleanup turn', async () => {
        const previous = { cloudKey: 'attachments/second.pdf', attempts: 2, lastErrorAt: now };
        const data = buildData();
        const attachments: Attachment[] = ['first', 'second'].map((id) => ({
            id, kind: 'file', title: id, uri: `/managed/${id}.pdf`, localStatus: 'available',
            createdAt: now, updatedAt: now, deletedAt: now,
            ...(id === 'second' ? { cloudKey: previous.cloudKey } : {}),
        }));
        data.tasks.push({ id: 'task', title: 'Task', status: 'next', contexts: [], tags: [], createdAt: now, updatedAt: now, attachments });
        data.settings.attachments = { pendingRemoteDeletes: [previous] };
        const deleteLocalAttachment = vi.fn(async () => true);
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data, now: () => now, maxAttachmentTargets: 1, deleteLocalAttachment, deleteRemoteAttachment,
        });

        expect(deleteLocalAttachment.mock.calls).toEqual([[attachments[0]]]);
        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(result.appData.tasks[0].attachments?.[1]).toEqual(attachments[1]);
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toEqual([previous]);
    });

    it.each([
        ['task', false], ['task', true], ['project', false], ['project', true],
    ] as const)('keeps an iOS data-container alias referenced by a %s (softDeleted=%s)', async (owner, softDeleted) => {
        const container = '/var/mobile/Containers/Data/Application/A1111111-B222-4333-8444-555555555555/';
        const plain = `file://${container}Library/Application%20Support/attachments/shared.pdf`;
        const alias = `file:///private${container}Library/Application Support/attachments/shared.pdf`;
        const targetURI = owner === 'task' ? alias : plain;
        const referenceURI = owner === 'task' ? plain : alias;
        const attachment: Attachment = { id: 'orphan', kind: 'file', title: 'shared', uri: targetURI, createdAt: now, updatedAt: now };
        const data = buildData();
        data.tasks.push({
            id: 'purged', title: 'Purged', status: 'done', contexts: [], createdAt: now, updatedAt: now,
            deletedAt: now, purgedAt: now, attachments: [attachment],
        });
        const live = {
            id: 'live', title: 'Live', createdAt: now, updatedAt: now,
            ...(softDeleted ? { deletedAt: now } : {}),
            attachments: [{ ...attachment, id: 'live-copy', uri: referenceURI }],
        };
        if (owner === 'task') data.tasks.push({ ...live, status: 'next', contexts: [] });
        else data.projects.push({ ...live, status: 'active', color: '#2563eb', order: 0, tagIds: [] });
        const deleteLocalAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({ appData: data, now: () => now, deleteLocalAttachment });

        expect(deleteLocalAttachment).not.toHaveBeenCalled();
        expect(result.appData.tasks[0].attachments).toEqual([]);
        const kept = owner === 'task' ? result.appData.tasks[1] : result.appData.projects[0];
        expect(kept).toEqual(owner === 'task' ? data.tasks[1] : data.projects[0]);
        expect(kept.attachments?.[0]?.uri).toBe(referenceURI);
    });

    it.each([
        { label: 'different container', target: '/var/mobile/Containers/Data/Application/A1111111-B222-4333-8444-555555555555/Library/attachments/file.pdf', reference: '/private/var/mobile/Containers/Data/Application/B1111111-B222-4333-8444-555555555555/Library/attachments/file.pdf' },
        { label: 'non-UUID container', target: '/var/mobile/Containers/Data/Application/not-a-uuid/Library/attachments/file.pdf', reference: '/private/var/mobile/Containers/Data/Application/not-a-uuid/Library/attachments/file.pdf' },
        { label: 'arbitrary private prefix', target: '/var/other/attachments/file.pdf', reference: '/private/var/other/attachments/file.pdf' },
        { label: 'purged parent', purged: true },
        { label: 'deleted attachment', deleted: true },
    ])('preserves cleanup eligibility for $label and passes the original IO URI', async (scenario) => {
        const path = '/var/mobile/Containers/Data/Application/A1111111-B222-4333-8444-555555555555/Library/attachments/file.pdf';
        const targetURI = `file://${scenario.target ?? path}`;
        const referenceURI = `file://${scenario.reference ?? `/private${path}`}`;
        const attachment: Attachment = { id: 'orphan', kind: 'file', title: 'file', uri: targetURI, createdAt: now, updatedAt: now };
        const data = buildData();
        data.tasks.push({
            id: 'purged', title: 'Purged', status: 'done', contexts: [], createdAt: now, updatedAt: now,
            deletedAt: now, purgedAt: now, attachments: [attachment],
        });
        data.projects.push({
            id: 'reference', title: 'Reference', status: 'active', color: '#2563eb', order: 0, tagIds: [],
            createdAt: now, updatedAt: now, ...(scenario.purged ? { deletedAt: now, purgedAt: now } : {}),
            attachments: [{ ...attachment, id: 'other', uri: referenceURI, ...(scenario.deleted ? { deletedAt: now } : {}) }],
        });
        const deleteLocalAttachment = vi.fn(async () => undefined);

        await runAttachmentCleanupLifecycle({ appData: data, now: () => now, deleteLocalAttachment });

        expect(deleteLocalAttachment).toHaveBeenCalledWith(attachment);
        expect(attachment.uri).toBe(targetURI);
    });

    it('does not delete a Windows path alias still referenced with different casing', async () => {
        const data = buildData();
        data.tasks.push(
            {
                id: 'purged',
                title: 'Purged',
                status: 'done',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: now,
                purgedAt: now,
                attachments: [{
                    id: 'orphan',
                    kind: 'file',
                    title: 'shared',
                    uri: 'C:/Users/Alice/Mindwtr/attachments/shared.pdf',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
            {
                id: 'live',
                title: 'Live',
                status: 'next',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                attachments: [{
                    id: 'live-attachment',
                    kind: 'file',
                    title: 'shared',
                    uri: 'file:///c:/users/alice/mindwtr/ATTACHMENTS/shared.pdf',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
        );
        const deleteLocalAttachment = vi.fn(async () => undefined);

        await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment,
        });

        expect(deleteLocalAttachment).not.toHaveBeenCalled();
    });

    it('keeps a soft-deleted record as a tombstone and goes quiet once processed (#1064)', async () => {


        const data = buildData();
        data.tasks.push({
            id: 'live-task',
            title: 'Live',
            status: 'next',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            attachments: [{
                id: 'removed',
                kind: 'file',
                title: 'removed',
                uri: '/managed/removed.pdf',
                cloudKey: 'attachments/removed.pdf',
                createdAt: now,
                updatedAt: now,
                deletedAt: now,
            }],
        });
        const deleteLocalAttachment = vi.fn(async () => undefined);
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        expect(hasFreshAttachmentCleanupWork(data)).toBe(true);
        const first = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment,
            deleteRemoteAttachment,
        });

        expect(deleteLocalAttachment).toHaveBeenCalledTimes(1);
        expect(deleteRemoteAttachment).toHaveBeenCalledTimes(1);
        const record = first.appData.tasks[0].attachments?.[0];
        expect(record?.id).toBe('removed');
        expect(record?.deletedAt).toBe(now);
        expect(record?.localStatus).toBe('missing');
        expect(record?.cloudKey).toBeUndefined();
        expect(record?.updatedAt).toBe(now);
        expect(first.shouldInvalidateFastSyncState).toBe(true);
        expect(hasFreshAttachmentCleanupWork(first.appData)).toBe(false);

        deleteLocalAttachment.mockClear();
        deleteRemoteAttachment.mockClear();
        const second = await runAttachmentCleanupLifecycle({
            appData: first.appData,
            now: () => now,
            deleteLocalAttachment,
            deleteRemoteAttachment,
        });
        expect(deleteLocalAttachment).not.toHaveBeenCalled();
        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(second.shouldInvalidateFastSyncState).toBe(false);
        expect(second.appData.tasks[0].attachments?.[0]?.id).toBe('removed');
    });

    it('keeps the cloud key and stays covered by the pending delete when the remote delete fails', async () => {
        const data = buildData();
        data.tasks.push({
            id: 'live-task',
            title: 'Live',
            status: 'next',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            attachments: [{
                id: 'removed',
                kind: 'file',
                title: 'removed',
                uri: '/managed/removed.pdf',
                cloudKey: 'attachments/removed.pdf',
                createdAt: now,
                updatedAt: now,
                deletedAt: now,
            }],
        });

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment: vi.fn(async () => {
                throw new Error('offline');
            }),
        });

        const record = result.appData.tasks[0].attachments?.[0];
        expect(record?.cloudKey).toBe('attachments/removed.pdf');
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toEqual([
            expect.objectContaining({ cloudKey: 'attachments/removed.pdf', attempts: 1 }),
        ]);


        expect(hasFreshAttachmentCleanupWork(result.appData)).toBe(false);
    });

    it('removes orphaned metadata without deleting resources still referenced by a live task', async () => {
        const data = buildData();
        data.tasks.push(
            {
                id: 'purged',
                title: 'Purged',
                status: 'done',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: now,
                purgedAt: now,
                attachments: [{
                    id: 'orphan',
                    kind: 'file',
                    title: 'shared',
                    uri: 'file:///managed/shared.pdf',
                    cloudKey: 'attachments/shared.pdf',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
            {
                id: 'live',
                title: 'Live',
                status: 'next',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                attachments: [{
                    id: 'live-copy',
                    kind: 'file',
                    title: 'shared',
                    uri: '/managed/shared.pdf',
                    cloudKey: 'attachments/shared.pdf',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
        );
        const deleteLocalAttachment = vi.fn(async () => undefined);
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment,
            deleteRemoteAttachment,
        });

        expect(deleteLocalAttachment).not.toHaveBeenCalled();
        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(result.appData.tasks[0].attachments).toEqual([]);
        expect(result.appData.tasks[1].attachments?.map((attachment) => attachment.id)).toEqual(['live-copy']);
        expect(result.shouldInvalidateFastSyncState).toBe(true);
    });

    it('treats attachments on soft-deleted parents as live resource references', async () => {
        const data = buildData();
        data.tasks.push({
            id: 'restorable',
            title: 'Restorable',
            status: 'done',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            deletedAt: now,
            attachments: [{
                id: 'restorable-attachment',
                kind: 'file',
                title: 'keep',
                uri: '/managed/keep.pdf',
                cloudKey: 'attachments/keep.pdf',
                createdAt: now,
                updatedAt: now,
            }],
        });
        data.settings.attachments = {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/keep.pdf',
                title: 'keep',
                attempts: 1,
                lastErrorAt: now,
            }],
        };
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment,
        });

        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
        expect(result.appData.tasks[0].attachments).toHaveLength(1);
    });

    it('keeps a live cloud key that needs sanitizing out of the remote delete queue', async () => {
        const data = buildData();
        data.tasks.push(
            {
                id: 'purged',
                title: 'Purged',
                status: 'done',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                deletedAt: now,
                purgedAt: now,
                attachments: [{
                    id: 'orphan',
                    kind: 'file',
                    title: 'shared',
                    uri: '/managed/orphan-copy.pdf',
                    cloudKey: 'attachments/shared.pdf',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
            {
                id: 'live',
                title: 'Live',
                status: 'next',
                contexts: [],
                createdAt: now,
                updatedAt: now,
                attachments: [{
                    id: 'live-copy',
                    kind: 'file',
                    title: 'shared',
                    uri: '/managed/shared.pdf',
                    cloudKey: '  attachments/shared.pdf  ',
                    createdAt: now,
                    updatedAt: now,
                }],
            },
        );
        const deleteRemoteAttachment = vi.fn(async () => undefined);

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment,
        });

        expect(deleteRemoteAttachment).not.toHaveBeenCalled();
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });

    it('treats remote 404 as terminal instead of scheduling another retry', async () => {
        const data = buildData();
        data.settings.attachments = {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/missing.pdf',
                title: 'missing',
                attempts: 2,
                lastErrorAt: now,
            }],
        };
        const onRemoteAttachmentMissing = vi.fn();

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment: vi.fn(async () => {
                throw Object.assign(new Error('missing'), { status: 404 });
            }),
            onRemoteAttachmentMissing,
        });

        expect(onRemoteAttachmentMissing).toHaveBeenCalledWith(
            expect.objectContaining({ cloudKey: 'attachments/missing.pdf' }),
        );
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toBeUndefined();
    });

    it('increments retry state for retryable remote deletion failures', async () => {
        const data = buildData();
        data.settings.attachments = {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/retry.pdf',
                title: 'retry',
                attempts: 2,
                lastErrorAt: '2026-07-13T12:00:00.000Z',
            }],
        };
        const error = new Error('offline');
        const onRemoteDeleteError = vi.fn();

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment: vi.fn(async () => {
                throw error;
            }),
            onRemoteDeleteError,
        });

        expect(onRemoteDeleteError).toHaveBeenCalledWith(
            expect.objectContaining({ cloudKey: 'attachments/retry.pdf' }),
            error,
        );
        expect(result.appData.settings.attachments?.pendingRemoteDeletes).toEqual([{
            cloudKey: 'attachments/retry.pdf',
            title: 'retry',
            attempts: 3,
            lastErrorAt: now,
        }]);
    });

    it('propagates LocalSyncAbort from the final remote-delete freshness guard', async () => {
        const data = buildData();
        data.settings.attachments = {
            pendingRemoteDeletes: [{
                cloudKey: 'attachments/stale.pdf',
                title: 'stale',
            }],
        };
        const abort = new Error('Local changes detected during sync');
        abort.name = 'LocalSyncAbort';
        const onRemoteDeleteError = vi.fn();

        await expect(runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            deleteLocalAttachment: vi.fn(async () => undefined),
            deleteRemoteAttachment: vi.fn(async () => {
                throw abort;
            }),
            onRemoteDeleteError,
        })).rejects.toBe(abort);

        expect(onRemoteDeleteError).not.toHaveBeenCalled();
    });

    it('applies only the processed orphaned metadata when the batch limit is reached', async () => {
        const data = buildData();
        data.tasks.push({
            id: 'purged',
            title: 'Purged',
            status: 'done',
            contexts: [],
            createdAt: now,
            updatedAt: now,
            deletedAt: now,
            purgedAt: now,
            attachments: ['first', 'second'].map((id) => ({
                id,
                kind: 'file' as const,
                title: id,
                uri: '/managed/' + id + '.pdf',
                createdAt: now,
                updatedAt: now,
            })),
        });
        const deleteLocalAttachment = vi.fn(async () => undefined);
        const onBatchLimitReached = vi.fn();

        const result = await runAttachmentCleanupLifecycle({
            appData: data,
            now: () => now,
            maxAttachmentTargets: 1,
            deleteLocalAttachment,
            onBatchLimitReached,
        });

        expect(deleteLocalAttachment).toHaveBeenCalledTimes(1);
        expect(result.appData.tasks[0].attachments?.map((attachment) => attachment.id)).toEqual(['second']);
        expect(result.reachedBatchLimit).toBe(true);
        expect(result.processedOrphanedIds).toEqual(new Set(['first']));
        expect(onBatchLimitReached).toHaveBeenCalledWith({ limit: 1, total: 2, fresh: 2 });
    });
});

describe('applyAttachmentCleanupResult with an attachment id shared by a task and a project', () => {
    const at = '2026-12-14T00:00:00.000Z';
    const shared: Attachment = { id: 'shared', kind: 'file', title: 'Brief', uri: '/data/brief.pdf', cloudKey: 'attachments/shared.pdf',
        localStatus: 'available', createdAt: at, updatedAt: at };
    const sharedData = (task: Partial<AppData['tasks'][number]>, projectAttachment: Attachment): AppData => ({
        ...buildData(),
        tasks: [{ id: 'item', title: 'Item', status: 'inbox', contexts: [], createdAt: at, updatedAt: at, attachments: [shared], ...task }],
        projects: [{ id: 'project', title: 'Project', status: 'active', color: '#000', order: 0, tagIds: [], createdAt: at, updatedAt: at,
            attachments: [projectAttachment] }],
    });

    it('removes a purged task row without dropping the project tombstone that a peer still needs', () => {
        const tombstone = { ...shared, deletedAt: at };
        const data = sharedData({ deletedAt: at, purgedAt: at }, tombstone);
        const cleaned = applyAttachmentCleanupResult(data, { lastCleanupAt: at, removableAttachmentIds: ['shared'] });
        expect(cleaned.tasks[0].attachments).toEqual([]);
        expect(cleaned.projects[0].attachments).toEqual([tombstone]);
    });

    it('logs how many rows that share a cleaned id it kept', () => {
        const info = vi.spyOn(logger, 'logInfo');
        applyAttachmentCleanupResult(sharedData({ deletedAt: at, purgedAt: at }, { ...shared, deletedAt: at }),
            { lastCleanupAt: at, removableAttachmentIds: ['shared'] });
        applyAttachmentCleanupResult(sharedData({ attachments: [{ ...shared, deletedAt: at }] }, shared),
            { lastCleanupAt: at, processedFileTombstoneIds: ['shared'] });
        expect(info.mock.calls.filter(([message]) => message === 'Attachment cleanup kept a row that shares a cleaned id')
            .map(([, options]) => options?.context)).toEqual([
            { releaseCheck: 'v1.4.1/attachment-cleanup-shared-id', keptRows: 1 },
            { releaseCheck: 'v1.4.1/attachment-cleanup-shared-id', keptRows: 1 },
        ]);
        info.mockRestore();
    });

    it('marks only the removed task copy missing, never the live project copy', () => {
        const data = sharedData({ attachments: [{ ...shared, deletedAt: at }] }, shared);
        const cleaned = applyAttachmentCleanupResult(data, { lastCleanupAt: at, processedFileTombstoneIds: ['shared'] });
        expect(cleaned.tasks[0].attachments?.[0].localStatus).toBe('missing');
        expect(cleaned.projects[0].attachments).toEqual([shared]);
    });
});
