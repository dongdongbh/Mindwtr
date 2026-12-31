import { getCloudRefusalText } from '@mindwtr/core';

const SYNC_FOLDER_MISSING = 'The sync folder cannot be found.';

export const isSyncFolderMissingError = (error: unknown): boolean => String(error ?? '').includes(SYNC_FOLDER_MISSING);

const REFUSAL_TEXT_KEYS = [
    [SYNC_FOLDER_MISSING, 'settings.syncFolderMissing'],
    ['SYNC_ENCRYPTION_REMOTE_ENCRYPTED', 'settings.syncEncryptionRemoteEncrypted'],
    ['SYNC_ENCRYPTION_REMOTE_PLAINTEXT', 'settings.syncEncryptionChooseOnCard'],
] as const;

export const getSyncRefusalText = (error: unknown, t: (key: string) => string): string | undefined => {
    const message = String(error ?? '');
    const key = REFUSAL_TEXT_KEYS.find(([marker]) => message.includes(marker))?.[1];
    return key ? t(key) : getCloudRefusalText(error, t);
};
