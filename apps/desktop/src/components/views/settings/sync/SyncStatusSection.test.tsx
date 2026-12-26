import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureDateFormatting, getTranslationsSync, loadTranslations } from '@mindwtr/core';

import { SyncStatusSection } from './SyncStatusSection';
import { buildSettingsLabels, getEnglishSettingsLabels } from '../labels';

const labels = new Proxy<Record<string, string>>({}, {
    get: (_target, key) => String(key),
});

const labelsWith = (overrides: Record<string, string>) => new Proxy(overrides, {
    get: (target, key) => target[String(key)] ?? String(key),
});

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const mergeStats = {
    tasks: { mergedTotal: 3, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    projects: { mergedTotal: 2, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    sections: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
    areas: { mergedTotal: 0, conflicts: 0, conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0 },
};

function renderStatus(syncLastResultAt: string, overrides: Record<string, unknown> = {}) {
    return render(
        <SyncStatusSection
            {...({
                conflictCount: 0,
                isLoadingSnapshots: false,
                isRestoringSnapshot: false,
                isSyncTargetValid: true,
                isSyncing: false,
                lastSyncDisplay: 'Never',
                lastSyncError: null,
                lastSyncHistory: [],
                lastSyncStats: null,
                lastSyncStatus: null,
                describeSnapshotRestore: vi.fn(async () => ''),
                onRestoreSnapshot: vi.fn(),
                onSyncNow: vi.fn(),
                onUpdateSyncPreferences: vi.fn(),
                snapshots: [],
                syncError: null,
                syncLastResult: 'success',
                syncLastResultAt,
                syncPreferences: {},
                syncQueued: false,
                t: labels,
                ...overrides,
            } as any)}
        />
    );
}

describe('SyncStatusSection', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('shows a failed sync without the error class name or the log path', () => {
        const stored = 'SyncEncryptionNoKeyError: This sync folder is encrypted. Enter the sync passphrase to continue. (log: /private/logs/sync.log)';
        const view = renderStatus('', { lastSyncStatus: 'error', lastSyncError: stored, syncLastResult: null });
        expect(view.getByText('This sync folder is encrypted. Enter the sync passphrase to continue.')).toBeTruthy();
        expect(view.container.textContent).not.toContain('SyncEncryptionNoKeyError');
        expect(view.container.textContent).not.toContain('(log:');
    });

    it('expires a recent sync result without waiting for another render', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-27T12:00:00.000Z'));
        const { getByText, queryByText } = renderStatus(new Date().toISOString());

        expect(getByText('lastSyncSuccess')).toBeInTheDocument();

        act(() => {
            vi.advanceTimersByTime(8001);
        });

        expect(queryByText('lastSyncSuccess')).not.toBeInTheDocument();
    });

    it('gives same-minute snapshots unique accessible names and disables them during sync', () => {
        const firstSnapshot = 'data.2026-07-31T12-00-00.123456789.1.snapshot.json';
        const secondSnapshot = 'data.2026-07-31T12-00-00.987654321.2.snapshot.json';
        const { getByRole, queryByText } = renderStatus(new Date().toISOString(), {
            isSyncing: true,
            snapshots: [firstSnapshot, secondSnapshot],
            t: labelsWith({
                recoverySnapshotsRestoreNamed: 'Restore snapshot {{snapshotName}}',
            }),
        });

        fireEvent.click(getByRole('button', { name: 'recoverySnapshots' }));

        expect(getByRole('button', { name: new RegExp(escapeRegex(firstSnapshot)) })).toBeDisabled();
        expect(getByRole('button', { name: new RegExp(escapeRegex(secondSnapshot)) })).toBeDisabled();
        expect(queryByText(firstSnapshot)).not.toBeInTheDocument();
        expect(queryByText(secondSnapshot)).not.toBeInTheDocument();
    });

    it.each([
        ['German', { language: 'de', systemLocale: 'de-DE' }, '24. Dez. 2026 21:58:05'],
        ['English 12-hour', { language: 'en', systemLocale: 'en-US', timeFormat: '12h' }, '12/24/2026 9:58 PM'],
        ['Persian', { language: 'fa', systemLocale: 'fa-IR', calendarSystem: 'jalali', timeFormat: '24h' }, '1405/10/03 21:58'],
    ])('shows a snapshot time with the %s language, calendar and clock', (_name, config, expected) => {
        const at = new Date(2026, 11, 24, 21, 58, 5);
        const stamp = at.toISOString().slice(0, 19).replace(/:/g, '-');
        configureDateFormatting(config);
        try {
            const { getByRole, getByText } = renderStatus(new Date().toISOString(), {
                snapshots: [`data.${stamp}.123456789.1.snapshot.json`],
            });
            fireEvent.click(getByRole('button', { name: 'recoverySnapshots' }));
            expect(getByText(expected)).toBeInTheDocument();
        } finally {
            configureDateFormatting({ systemLocale: 'en-US' });
        }
    });

    it('names a snapshot literally in its Restore label, even with $ replacement patterns', () => {
        const { getByRole } = renderStatus(new Date().toISOString(), {
            snapshots: ['odd$&name$$.json'],
            t: labelsWith({ recoverySnapshotsRestoreNamed: 'Restore snapshot {{snapshotName}}' }),
        });

        fireEvent.click(getByRole('button', { name: 'recoverySnapshots' }));

        expect(getByRole('button', { name: 'Restore snapshot odd$&name$$.json' })).toBeInTheDocument();
    });

    it('adds what a snapshot restore does to other devices to the question', async () => {
        const describeSnapshotRestore = vi.fn(async () => '\n\nOther devices change too.');
        const onRestoreSnapshot = vi.fn();
        const { getByRole, findByRole } = renderStatus(new Date().toISOString(), {
            snapshots: ['odd.json'],
            describeSnapshotRestore,
            onRestoreSnapshot,
            t: labelsWith({ recoverySnapshotsRestoreNamed: 'Restore snapshot {{snapshotName}}', recoverySnapshotsConfirm: 'Restore {snapshot}?' }),
        });
        fireEvent.click(getByRole('button', { name: 'recoverySnapshots' }));
        fireEvent.click(getByRole('button', { name: 'Restore snapshot odd.json' }));

        expect(await findByRole('dialog')).toHaveAccessibleDescription('Restore odd.json? Other devices change too.');
        expect(describeSnapshotRestore).toHaveBeenCalledWith('odd.json');
        expect(onRestoreSnapshot).not.toHaveBeenCalled();
    });

    it('uses localized labels for sync history metadata', () => {
        const { getByRole, getByText, queryByText } = renderStatus(new Date().toISOString(), {
            lastSyncHistory: [{
                at: '2026-08-01T12:00:00.000Z',
                status: 'success',
                backend: 'webdav',
                type: 'manual',
                conflicts: 0,
                maxClockSkewMs: 0,
                timestampAdjustments: 0,
                details: 'uploaded 2 records',
            }],
            t: labelsWith({
                syncHistoryBackend: 'Source',
                syncHistoryType: 'Kind',
                syncHistoryDetails: 'Info',
            }),
        });

        fireEvent.click(getByRole('button', { name: 'syncHistory' }));

        const historyEntry = getByText(/Source: webdav/);
        expect(historyEntry).toHaveTextContent('Kind: manual');
        expect(historyEntry).toHaveTextContent('Info: uploaded 2 records');
        expect(queryByText(/Backend:|Type:|Details:/)).not.toBeInTheDocument();
    });

    it('localizes task and project nouns in the last-sync summary', async () => {
        const englishRender = renderStatus(new Date().toISOString(), {
            lastSyncStats: mergeStats,
            t: getEnglishSettingsLabels(),
        });
        expect(englishRender.container).toHaveTextContent(/Tasks\s+3\s+\/\s*Projects\s+2/);
        englishRender.unmount();

        await loadTranslations('zh');
        const translations = getTranslationsSync('zh');
        const chineseLabels = buildSettingsLabels((key) => translations[key] ?? key);
        const chineseRender = renderStatus(new Date().toISOString(), {
            lastSyncStats: mergeStats,
            t: chineseLabels,
        });
        expect(chineseRender.container).toHaveTextContent(/任务\s+3\s+\/\s*项目\s+2/);
        expect(chineseRender.container).not.toHaveTextContent(/Tasks|Projects/);
    });

    it('shows GTD settings sync enabled by default and preserves an explicit opt-out', () => {
        const onUpdateSyncPreferences = vi.fn();
        const defaultRender = renderStatus(new Date().toISOString(), {
            onUpdateSyncPreferences,
        });

        fireEvent.click(defaultRender.getByRole('button', { name: /syncPreferences/ }));
        const defaultGtdSwitch = defaultRender.getByRole('switch', { name: 'syncPreferenceGtd' });
        expect(defaultGtdSwitch).toBeChecked();
        fireEvent.click(defaultGtdSwitch);
        expect(onUpdateSyncPreferences).toHaveBeenCalledWith({ gtd: false });
        defaultRender.unmount();

        const optedOutRender = renderStatus(new Date().toISOString(), {
            syncPreferences: { gtd: false },
        });
        fireEvent.click(optedOutRender.getByRole('button', { name: /syncPreferences/ }));
        expect(optedOutRender.getByRole('switch', { name: 'syncPreferenceGtd' })).not.toBeChecked();
    });
});
