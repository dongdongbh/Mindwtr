import type { AppData, Attachment } from './types';
import { applyAttachmentPatches, collectAttachmentsById as collectAttachments, reportProgress } from './attachment-transfer';
import { buildCloudKitAttachmentKey, parseCloudKitAttachmentKey } from './cloudkit-attachments';
import { markAttachmentUnrecoverable, validateAttachmentForUpload } from './attachment-validation';
import { getAttachmentExtension } from './attachment-paths';
import { isContentAttachmentUri, type MobileAttachmentFiles } from './mobile-attachment-files';
import { assertAttachmentSyncNotAborted, isAttachmentSyncAbortError, resolveAttachmentDownloadTargetPath,
    type MobileAttachmentCommon } from './mobile-attachment-common';
import type { MobileAttachmentCloudKitPort } from './mobile-attachment-availability';

export type MobileCloudKitAttachmentMetadata = Pick<Attachment,
    'title' | 'mimeType' | 'size' | 'fileHash' | 'updatedAt' | 'deletedAt'> & {
    attachmentId: Attachment['id'];
    ownerType: 'task' | 'project';
    ownerId: string;
};

export type MobileCloudKitAttachmentAssetPort = Omit<MobileAttachmentCloudKitPort, 'fetchAttachmentAsset'> & {
    saveAttachmentAsset(recordName: string, filePath: string, metadata: MobileCloudKitAttachmentMetadata,
        options?: { signal?: AbortSignal }): Promise<unknown>;
    fetchAttachmentAsset(recordName: string, stagedUri: string,
        options?: { signal?: AbortSignal }): Promise<MobileCloudKitAttachmentMetadata>;
    deleteAttachmentAssets(recordNames: string[], options?: { signal?: AbortSignal }): Promise<void>;
};

export type MobileCloudKitAttachmentSyncHost = {
    files: Pick<MobileAttachmentFiles, 'getAttachmentByteSize' | 'getAttachmentsDir' | 'getLocalAttachmentPresence'
        | 'computeAttachmentFileHash' | 'statAttachmentFile' | 'logAttachmentInfo' | 'logAttachmentWarn' | 'markAttachmentPresenceReconciled'
        | 'readAttachmentBytesForUpload' | 'writeBytesSafely'
        | 'getWebdavDownloadBackoff' | 'setWebdavDownloadBackoff' | 'clearWebdavDownloadBackoff'>;
    common: Pick<MobileAttachmentCommon, 'createAttachmentDownloadStagePath' | 'deleteAttachmentDownloadStageBestEffort'
        | 'installStagedAttachmentDownload' | 'migrateAttachmentsLocallyBeforeSync' | 'runMobileAttachmentLifecycle'>;
    cloudKit: MobileCloudKitAttachmentAssetPort;
};

export const createMobileCloudKitAttachmentSync = ({ files, common, cloudKit }: MobileCloudKitAttachmentSyncHost) => {
    const { computeAttachmentFileHash, getLocalAttachmentPresence, getAttachmentByteSize, getAttachmentsDir,
        logAttachmentInfo, logAttachmentWarn, markAttachmentPresenceReconciled, readAttachmentBytesForUpload,
        statAttachmentFile, writeBytesSafely, getWebdavDownloadBackoff, setWebdavDownloadBackoff, clearWebdavDownloadBackoff } = files;
    const { createAttachmentDownloadStagePath, deleteAttachmentDownloadStageBestEffort, installStagedAttachmentDownload,
        migrateAttachmentsLocallyBeforeSync, runMobileAttachmentLifecycle } = common;
    const { fetchAttachmentAsset: fetchCloudKitAttachmentAsset,
        isAttachmentNotFoundError: isCloudKitAttachmentNotFoundError, saveAttachmentAsset: saveCloudKitAttachmentAsset } = cloudKit;

    type AttachmentOwner = {
        ownerType: 'task' | 'project';
        ownerId: string;
    };

    const collectAttachmentOwners = (appData: AppData): Map<string, AttachmentOwner> => {
        const owners = new Map<string, AttachmentOwner>();
        for (const task of appData.tasks) {
            if (task.deletedAt) continue;
            for (const attachment of task.attachments ?? []) {
                owners.set(attachment.id, { ownerType: 'task', ownerId: task.id });
            }
        }
        for (const project of appData.projects) {
            if (project.deletedAt) continue;
            for (const attachment of project.attachments ?? []) {
                owners.set(attachment.id, { ownerType: 'project', ownerId: project.id });
            }
        }
        return owners;
    };

    const buildTargetUri = (attachmentsDir: string, attachment: Attachment): string => {
        return `${attachmentsDir}${attachment.id}${getAttachmentExtension(attachment)}`;
    };

    const ensureCloudKitAssetFile = async (
        attachment: Attachment,
        uri: string,
        attachmentsDir: string,
        signal?: AbortSignal,
    ): Promise<{ uri: string; size: number | null; mutated: boolean }> => {
        if (!isContentAttachmentUri(uri)) {
            return {
                uri,
                size: await getAttachmentByteSize(attachment, uri),
                mutated: false,
            };
        }

        assertAttachmentSyncNotAborted(signal);
        const result = await readAttachmentBytesForUpload(uri);
        if (result.readFailed) throw result.error;

        const targetUri = buildTargetUri(attachmentsDir, attachment);
        await writeBytesSafely(targetUri, result.data);
        attachment.uri = targetUri;
        attachment.size = result.data.byteLength;
        attachment.localStatus = 'available';
        return { uri: targetUri, size: result.data.byteLength, mutated: true };
    };

    const buildMetadata = (
        attachment: Attachment,
        owned: AttachmentOwner,
        fileSize: number | null,
    ): MobileCloudKitAttachmentMetadata => ({
        attachmentId: attachment.id,
        ownerType: owned.ownerType,
        ownerId: owned.ownerId,
        title: attachment.title,
        ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        ...(Number.isFinite(fileSize ?? NaN) ? { size: fileSize as number } : {}),
        ...(attachment.fileHash ? { fileHash: attachment.fileHash } : {}),
        updatedAt: attachment.updatedAt,
        ...(attachment.deletedAt ? { deletedAt: attachment.deletedAt } : {}),
    });

    const applyFetchedMetadata = (attachment: Attachment, metadata: MobileCloudKitAttachmentMetadata): void => {
        if (Number.isFinite(metadata.size ?? NaN)) attachment.size = metadata.size;
    };

    const syncCloudKitAttachments = async (
        appData: AppData,
        signal?: AbortSignal,
        options: { activationProbe?: boolean; phase?: 'prepare' | 'post-merge' } = {},
    ): Promise<AppData | false> => {
        assertAttachmentSyncNotAborted(signal);
        const attachmentsDir = await getAttachmentsDir();
        if (!attachmentsDir) return false;

        const fold = (patches: Map<string, Attachment>): AppData | false => {
            const next = applyAttachmentPatches(appData, patches);
            return next !== appData ? next : false;
        };

        const attachmentsById = collectAttachments(appData);
        if (attachmentsById.size === 0) return false;
        const allPatches = await migrateAttachmentsLocallyBeforeSync(
            attachmentsById, signal, undefined, undefined, options.activationProbe,
        );
        const ownerByAttachmentId = collectAttachmentOwners(appData);
        if (!options.activationProbe) {
            for (const attachment of attachmentsById.values()) {
                if (attachment.kind !== 'file' || attachment.deletedAt || !attachment.uri || !getWebdavDownloadBackoff(attachment.id)) continue;
                if (!attachment.fileHash) continue;
                const presence = await getLocalAttachmentPresence(attachment.uri);
                assertAttachmentSyncNotAborted(signal);
                if (presence !== 'present') continue;
                const localHash = await computeAttachmentFileHash(attachment.uri);
                assertAttachmentSyncNotAborted(signal);
                if (localHash === attachment.fileHash.trim().toLowerCase()) clearWebdavDownloadBackoff(attachment.id);
            }
        }

        const { patches } = await runMobileAttachmentLifecycle({
            attachmentsById,
            getLocalFilePresence: getLocalAttachmentPresence,
            deferUploads: options.phase === 'prepare',
            allowPendingRemoteRecovery: false,
            policy: { shouldDownload: (attachment) => options.activationProbe === true || !getWebdavDownloadBackoff(attachment.id) },
            getLocalFileStat: (path) => statAttachmentFile(path),
            computeLocalFileHash: (path) => computeAttachmentFileHash(path),
            contentChangePhase: options.phase,
            isFatalError: (error) => isAttachmentSyncAbortError(error, signal),
            hasCloudCopy: (attachment) => Boolean(parseCloudKitAttachmentKey(attachment.cloudKey)),
            onUpload: async (attachment, localPath, snapshot) => {
                const owned = ownerByAttachmentId.get(attachment.id);
                if (!owned) return false;
                let migrated = false;
                try {
                    const assetFile = await ensureCloudKitAssetFile(attachment, localPath, attachmentsDir, signal);
                    migrated = assetFile.mutated;
                    const validation = await validateAttachmentForUpload(attachment, assetFile.size ?? attachment.size);
                    if (!validation.valid) {
                        reportProgress(attachment.id, 'upload', 0, attachment.size ?? 0, 'failed', validation.error);
                        logAttachmentWarn(`Attachment validation failed (${validation.error}) for ${attachment.id}`);
                        return assetFile.mutated;
                    }

                    const totalBytes = Math.max(0, Number(assetFile.size ?? attachment.size ?? 0));
                    reportProgress(attachment.id, 'upload', 0, totalBytes, 'active');
                    await saveCloudKitAttachmentAsset(
                        attachment.id,
                        assetFile.uri,
                        buildMetadata(
                            { ...attachment, fileHash: snapshot?.fileHash ?? attachment.fileHash },
                            owned,
                            assetFile.size,
                        ),
                        { signal },
                    );
                    attachment.cloudKey = buildCloudKitAttachmentKey(attachment.id);
                    if (Number.isFinite(assetFile.size ?? NaN)) attachment.size = assetFile.size ?? undefined;
                    reportProgress(attachment.id, 'upload', totalBytes, totalBytes, 'completed');
                    return true;
                } catch (error) {
                    if (isAttachmentSyncAbortError(error, signal)) throw error;
                    reportProgress(
                        attachment.id,
                        'upload',
                        0,
                        attachment.size ?? 0,
                        'failed',
                        error instanceof Error ? error.message : String(error),
                    );
                    logAttachmentWarn(`Failed to upload CloudKit attachment ${attachment.id}`, error);
                    return migrated;
                }
            },
            onUploadError: () => {
            },
            onDownload: async (attachment, expectation) => {
                const recordName = parseCloudKitAttachmentKey(attachment.cloudKey);
                if (!recordName) return false;
                let stagedUri: string | null = null;
                let installerOwnsStage = false;
                try {
                    const targetUri = resolveAttachmentDownloadTargetPath(
                        attachment,
                        buildTargetUri(attachmentsDir, attachment),
                        expectation,
                    );
                    stagedUri = createAttachmentDownloadStagePath(attachmentsDir, attachment);
                    reportProgress(attachment.id, 'download', 0, attachment.size ?? 0, 'active');
                    const metadata = await fetchCloudKitAttachmentAsset(recordName, stagedUri, { signal });
                    const expectedStagedHash = await computeAttachmentFileHash(stagedUri) ?? undefined;
                    installerOwnsStage = true;
                    const installed = await installStagedAttachmentDownload({
                        attachment,
                        stagedPath: stagedUri,
                        targetPath: targetUri,
                        expectation,
                        signal,
                        expectedStagedHash,
                        replaceUnlinkedFile: !options.activationProbe,
                    });
                    if (!installed) return false;
                    const installedBytes = (await statAttachmentFile(targetUri))?.size ?? 0;
                    attachment.uri = targetUri;
                    attachment.localStatus = 'available';
                    if (!options.activationProbe) clearWebdavDownloadBackoff(attachment.id);
                    applyFetchedMetadata(attachment, metadata);
                    reportProgress(attachment.id, 'download', installedBytes, installedBytes, 'completed');
                    logAttachmentInfo('Attachment download from iCloud finished', {
                        releaseCheck: 'v1.4.2/icloud-download-finished', bytes: String(installedBytes),
                    });
                    return true;
                } catch (error) {
                    if (stagedUri && !installerOwnsStage) {
                        await deleteAttachmentDownloadStageBestEffort(stagedUri);
                    }
                    if (isAttachmentSyncAbortError(error, signal)) throw error;
                    if (isCloudKitAttachmentNotFoundError(error)) {
                        reportProgress(
                            attachment.id,
                            'download',
                            0,
                            attachment.size ?? 0,
                            'failed',
                            'Attachment is no longer available',
                        );
                        if (options.activationProbe) return markAttachmentUnrecoverable(attachment);
                        setWebdavDownloadBackoff(attachment.id, { status: 404 });
                        logAttachmentWarn(`CloudKit attachment ${attachment.id} not found; row kept`, error, {
                            releaseCheck: 'v1.3.8/attachment-not-found-kept',
                        });
                        return false;
                    }
                    if (!options.activationProbe) setWebdavDownloadBackoff(attachment.id, error);
                    reportProgress(
                        attachment.id,
                        'download',
                        0,
                        attachment.size ?? 0,
                        'failed',
                        error instanceof Error ? error.message : String(error),
                    );
                    logAttachmentWarn(`Failed to download CloudKit attachment ${attachment.id}`, error, {
                        releaseCheck: 'v1.4.0/attachment-download-failure-backoff',
                    });
                    return false;
                }
            },
            onDownloadError: () => {},
        });

        for (const patch of patches.values()) allPatches.set(patch.id, patch);
        if (!options.activationProbe) await markAttachmentPresenceReconciled();
        return fold(allPatches);
    };

    return syncCloudKitAttachments;
};
