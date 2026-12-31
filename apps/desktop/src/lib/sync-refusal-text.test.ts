import { describe, expect, it } from 'vitest';
import { getSyncRefusalText } from './sync-refusal-text';

describe('getSyncRefusalText', () => {
    const t = (key: string) => `<${key}>`;

    it.each([
        ['SYNC_ENCRYPTION_REMOTE_ENCRYPTED', '<settings.syncEncryptionRemoteEncrypted>'],
        ['Error: SYNC_ENCRYPTION_REMOTE_ENCRYPTED: the WebDAV remote is encrypted and this device has no key', '<settings.syncEncryptionRemoteEncrypted>'],
        ['SYNC_ENCRYPTION_REMOTE_PLAINTEXT', '<settings.syncEncryptionChooseOnCard>'],
        ['The sync folder cannot be found. /home/me/sync', '<settings.syncFolderMissing>'],
    ])('says %s in words (#1739)', (error, text) => {
        expect(getSyncRefusalText(error, t)).toBe(text);
    });

    it('leaves other errors to the caller', () => {
        expect(getSyncRefusalText('HTTP 503', t)).toBeUndefined();
        expect(getSyncRefusalText(undefined, t)).toBeUndefined();
    });
});
