import { recordUploadsHeldByEncryption } from './attachment-upload-refusal';
import { logInfo } from './logger';
import { keepsEncryptionOfAnotherSyncMethod, type SyncEncryptionStatus } from './sync-encryption';
import { findAttachmentsWaitingForFirstUpload } from './sync-helpers';
import type { AppData } from './types';

let loggedHeldIds = '';

export const holdSelfHostedFilesBesideEncryption = (data: AppData, status: SyncEncryptionStatus): boolean => {
    recordUploadsHeldByEncryption([]);
    const holds = keepsEncryptionOfAnotherSyncMethod(status);
    const held = holds ? findAttachmentsWaitingForFirstUpload(data) : [];
    recordUploadsHeldByEncryption(held);
    const heldIds = held.map((attachment) => attachment.id).sort().join('\n');
    if (heldIds && heldIds !== loggedHeldIds) {
        logInfo('Self-Hosted sync kept files on this device while encryption of another sync method is on', {
            scope: 'sync',
            force: true,
            context: { releaseCheck: 'v1.4.2/self-hosted-file-held', held: String(held.length), state: status.state },
        });
    }
    loggedHeldIds = heldIds;
    return holds;
};
