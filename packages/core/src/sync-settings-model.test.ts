import { describe, expect, it } from 'vitest';
import {
    buildSyncConflictLines,
    buildSyncHistoryLines,
    buildSyncPreferencesUpdate,
    formatSyncClockSkew,
    getSyncBackendGroups,
    getSyncBackendOptions,
    getSyncFailureMessage,
    getSyncFolderLabel,
    getSyncLastErrorText,
    getSyncLastStatusLine,
    getSyncPreferenceValues,
    getSyncSelfHostedFormState,
    getSyncWebDavFormState,
    redactSyncText,
    isSyncBackendOptionSelected,
    isValidSyncHttpUrl,
    resolveSyncBackendSelection,
    resolveSyncBadgeState,
} from './sync-settings-model';
import type { MergeStats } from './sync-types';

const t = (key: string) => key;
const entities = { tasks: [{ id: 't1', title: 'Report' }], projects: [], sections: [], areas: [], people: [] };

describe('sync settings model', () => {
    it('offers Dropbox only on builds that are not FOSS, and iCloud only where CloudKit runs', () => {
        const options = (isFossBuild: boolean, supportsCloudKit: boolean) => getSyncBackendOptions(getSyncBackendGroups({ t, isFossBuild, supportsCloudKit }));
        expect(options(false, false)).toEqual(['off', 'dropbox', 'file', 'webdav', 'selfhosted']);
        expect(options(true, false)).toEqual(['off', 'file', 'webdav', 'selfhosted']);
        expect(options(false, true)).toEqual(['off', 'dropbox', 'cloudkit', 'file', 'webdav', 'selfhosted']);
    });

    it('shows a FOSS build\'s cloud backend as self-hosted and never as Dropbox, which cannot encrypt there', () => {
        const selection = resolveSyncBackendSelection({ syncBackend: 'cloud', cloudProvider: 'dropbox', isFossBuild: true, supportsCloudKit: false });
        expect(isSyncBackendOptionSelected('selfhosted', 'cloud', selection)).toBe(true);
        expect(isSyncBackendOptionSelected('dropbox', 'cloud', selection)).toBe(false);
        expect(selection.isEncryptionCapableBackend).toBe(false);
        expect(resolveSyncBackendSelection({ syncBackend: 'cloud', cloudProvider: 'dropbox', isFossBuild: false, supportsCloudKit: false })
            .isEncryptionCapableBackend).toBe(true);
    });

    it('checks the forms as React Native does: http(s) URLs, and an empty token allowed', () => {
        expect(isValidSyncHttpUrl('ftp://x')).toBe(false);
        expect(getSyncWebDavFormState('')).toEqual({ urlError: false, canUseActions: false });
        expect(getSyncWebDavFormState('nas.local')).toEqual({ urlError: true, canUseActions: false });
        const token = (value: string) => value.length >= 20;
        expect(getSyncSelfHostedFormState('https://c', '', token)).toEqual({ urlError: false, tokenError: false, canUseActions: true });
        expect(getSyncSelfHostedFormState('https://c', 'short', token)).toEqual({ urlError: false, tokenError: true, canUseActions: false });
    });

    it('names the cause of a failure, and keeps the detail of one it cannot classify (#1151)', () => {
        expect(getSyncFailureMessage(new Error('HTTP 401 Unauthorized'), t)).toBe('settings.syncFailureAuth');
        expect(getSyncFailureMessage(new Error('boom'), t)).toBe('settings.syncFailureGeneric\nboom');

        expect(getSyncFailureMessage(new Error("SAF_DOCUMENT_TOO_LARGE: the document exceeds this device's read limit"), t))
            .toBe('settings.syncFailureGeneric');
        expect(getSyncFailureMessage(new Error('SAF_DOCUMENT_INCOMPLETE: short read'), t)).toBe('settings.syncFailureConflict');
        expect(getSyncLastErrorText('SYNC_FILE_LOCK_UNAVAILABLE: busy', t)).toBe('settings.syncFileLockUnavailable');
        expect(getSyncLastErrorText('HTTP 503', t)).toBe('HTTP 503');
    });

    it('shows a failed sync without the error class name or the redacted log path', () => {
        const stored = 'SyncEncryptionNoKeyError: This sync folder is encrypted. Enter the sync passphrase to continue. (log: [redacted-file-uri])';
        expect(getSyncLastErrorText(stored, t)).toBe('This sync folder is encrypted. Enter the sync passphrase to continue.');
        expect(getSyncLastErrorText('SyncEncryptionRemotePlaintextError: This sync location is not encrypted. Choose an option in the Encryption card. (log: [redacted-file-uri])', t))
            .toBe('settings.syncEncryptionChooseOnCard');
        expect(getSyncLastErrorText('Error: the sync location is no longer encrypted', t)).toBe('settings.syncEncryptionChooseOnCard');
        expect(getSyncLastErrorText('Error: HTTP 503', t)).toBe('HTTP 503');
        expect(getSyncFailureMessage(new Error('SyncEncryptionRemotePlaintextError: This sync location is not encrypted. Choose an option in the Encryption card.'), t))
            .toBe('settings.syncEncryptionChooseOnCard');
        expect(getSyncLastErrorText('WebDAV unauthorized (401). Check folder URL, username, and app password.', t))
            .toBe('WebDAV unauthorized (401). Check folder URL, username, and app password.');
        const history = buildSyncHistoryLines([{ at: '2026-12-05T03:38:43.000Z', status: 'error', backend: 'cloud', type: 'merge', conflicts: 0,
            conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0, error: stored }], t, (iso) => iso);
        expect(JSON.stringify(history)).not.toContain('SyncEncryptionNoKeyError');
        expect(JSON.stringify(history)).not.toContain('(log:');
    });

    it('drops a real file log reference before redacting, and an entry stored with its closing parenthesis already redacted away', () => {
        const unredacted = 'SyncEncryptionNoKeyError: This sync folder is encrypted. Enter the sync passphrase to continue. (log: file:///var/mobile/Containers/Data/Application/A1/Library/logs/x.log)';
        const storedOnTestFlight158 = 'This sync folder is encrypted. Enter the sync passphrase to continue. (log: [redacted-file-uri]';
        const shown = 'This sync folder is encrypted. Enter the sync passphrase to continue.';
        expect(getSyncLastErrorText(unredacted, t)).toBe(shown);
        expect(getSyncLastErrorText(storedOnTestFlight158, t)).toBe(shown);
        const history = buildSyncHistoryLines([unredacted, storedOnTestFlight158].map((error) => ({ at: '2026-12-04T22:44:04.000Z', status: 'error' as const,
            backend: 'cloud' as const, type: 'merge' as const, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0, details: 'setup', error })),
        t, (iso) => iso);
        for (const line of history) {
            expect(line.endsWith(` • ${shown}`)).toBe(true);
            expect(line).not.toContain('(log:');
            expect(line).not.toContain('redacted');
        }
    });

    it('formats the last sync line and the history with the host\'s dates', () => {
        const date = (iso: string) => `<${iso}>`;
        expect(getSyncLastStatusLine({ lastSyncStatus: 'error' }, t, date)).toBe('settings.lastSyncNeversettings.syncStatusFailedSuffix');
        expect(getSyncLastStatusLine({ lastSyncAt: 'A', lastSyncStatus: 'conflict' }, t, date)).toBe('<A>settings.syncStatusConflictsSuffix');
        const entry = { at: 'B', status: 'error' as const, conflicts: 0, conflictIds: [], maxClockSkewMs: 1500, timestampAdjustments: 0, error: 'HTTP 503' };
        expect(buildSyncHistoryLines(Array(7).fill(entry), t, date)).toHaveLength(5);
        expect(buildSyncHistoryLines([entry], t, date)).toEqual(['<B> • settings.lastSyncError • settings.lastSyncSkew: 1.5 s • HTTP 503']);
        expect(formatSyncClockSkew(90_000)).toBe('1.5 min');
    });

    it('names conflicts by their row title, else by ID, and counts the ones not listed', () => {
        const sample = (id: string) => ({
            id, winner: 'local', reasons: ['revision'], hasRevision: true, timeDiffMs: 0, localUpdatedAt: '', incomingUpdatedAt: '',
            localRev: 1, incomingRev: 1, localComparableHash: '', incomingComparableHash: '', diffKeys: [],
        });
        const stats = {
            tasks: { conflicts: 8, conflictIds: [], conflictSamples: ['t1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7'].map(sample) },
            projects: {}, sections: {}, areas: {},
        } as unknown as MergeStats;
        const lines = buildSyncConflictLines(stats, entities, t);
        expect(lines[0]).toBe('“Report” — kept this device\'s version');
        expect(lines[1]).toBe('“x2” — kept this device\'s version');
        expect(lines).toHaveLength(7);
        expect(lines[6]).toBe('+2 more resolved conflicts');
    });

    it('syncs GTD settings unless turned off, and writes one option without dropping the others', () => {
        expect(getSyncPreferenceValues(undefined)).toMatchObject({ gtd: true, appearance: false });
        expect(buildSyncPreferencesUpdate({ gtd: false, ai: true }, { appearance: true })).toEqual({ syncPreferences: { gtd: false, ai: true, appearance: true } });
    });

    it('names an Android document by its own name, not its percent-encoded document ID', () => {
        const document = 'content://com.android.externalstorage.documents/tree/primary%3ASync/document/primary%3ASync%2Fdata.json';
        expect(getSyncFolderLabel(document, t)).toBe('data.json');
        expect(getSyncFolderLabel('content://com.android.externalstorage.documents/tree/primary%3AMy%20Sync', t)).toBe('My Sync');
        expect(getSyncFolderLabel('file:///var/mobile/Containers/Shared/Sync/data.json', t)).toBe('data.json');
        expect(getSyncFolderLabel(null, t)).toBe('common.notSet');
    });

    it('keeps credentials and secrets out of the status, the history and failure messages', () => {
        const url = 'https://alice:s3cret-pw@dav.example.com/data.json';
        expect(getSyncLastErrorText(`PUT ${url} failed`, t)).toBe('PUT https://dav.example.com/data.json failed');
        const entry = { at: 'A', status: 'error' as const, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0, error: `GET ${url}`, details: url };
        expect(buildSyncHistoryLines([entry], t, (iso) => iso).join()).not.toContain('s3cret-pw');
        expect(getSyncFailureMessage(new Error(`request failed: token=abc123secretvalue at ${url}`), t)).toBe(
            'settings.syncFailureGeneric\nrequest failed: token=[redacted] at https://dav.example.com/data.json',
        );
        expect(redactSyncText('echo hunter22 twice: hunter22', ['hunter22', null, ''])).toBe('echo [redacted] twice: [redacted]');
    });

    it('redacts a short secret only as a whole word', () => {
        expect(redactSyncText('pin abc, not abcdef or xabc; (abc)', ['abc'])).toBe('pin [redacted], not abcdef or xabc; ([redacted])');
    });

    it('finds a short secret\'s word boundaries in any script', () => {
        expect(redactSyncText('ça va, garçon: a on façade', ['a', 'on'])).toBe('ça va, garçon: [redacted] [redacted] façade');
        expect(redactSyncText('naïve a ü a', ['a'])).toBe('naïve [redacted] ü [redacted]');
    });
});

describe('resolveSyncBadgeState (React Native\'s sync badge, moved)', () => {
    const at = '2026-03-04T00:00:00.000Z';
    it.each([
        ['hidden when sync is not configured', { configured: false, activityState: 'idle' }, 'hidden'],
        ['syncing while a cycle runs', { configured: true, activityState: 'syncing', lastSyncStatus: 'success', lastSyncAt: at }, 'syncing'],
        ['syncing with a pending remote write', { configured: true, activityState: 'idle', pendingRemoteWriteAt: at, lastSyncStatus: 'success' }, 'syncing'],
        ['syncing while a local change waits to upload after a healthy sync (#1431)', { configured: true, activityState: 'idle', localChangePending: true, lastSyncStatus: 'success', lastSyncAt: at }, 'syncing'],
        ['attention when a local change waits after a failed sync', { configured: true, activityState: 'idle', localChangePending: true, lastSyncStatus: 'error', lastSyncAt: at }, 'attention'],
        ['attention when a pending remote write failed', { configured: true, activityState: 'idle', pendingRemoteWriteAt: at, lastSyncStatus: 'error' }, 'attention'],
        ['healthy after a sync', { configured: true, activityState: 'idle', lastSyncStatus: 'success', lastSyncAt: at }, 'healthy'],
        ['healthy after a resolved conflict', { configured: true, activityState: 'idle', lastSyncStatus: 'conflict', lastSyncAt: at }, 'healthy'],
        ['attention after an error', { configured: true, activityState: 'idle', lastSyncStatus: 'error', lastSyncAt: at }, 'attention'],
        ['attention when configured and never synced', { configured: true, activityState: 'idle', lastSyncStatus: 'idle' }, 'attention'],
    ] as const)('%s', (_name, input, expected) => {
        expect(resolveSyncBadgeState(input)).toBe(expected);
    });
});
