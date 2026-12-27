import { useEffect, useState } from 'react';
import type { SyncBackend } from '@mindwtr/core';

import { SyncService } from '../../../../lib/sync-service';
import { SettingRow, SettingsDisclosureCard } from '../SettingRow';
import type { SettingsDataPageProps, SettingsSyncLabels } from './types';

type AttachmentsCleanupSectionProps = Pick<
    SettingsDataPageProps,
    | 't'
    | 'isTauri'
    | 'attachmentsLastCleanupDisplay'
    | 'pendingRemoteDeleteCount'
    | 'onClearPendingRemoteDeletes'
    | 'onRunAttachmentsCleanup'
    | 'isCleaningAttachments'
>;

const cleanupDescription = (backend: SyncBackend, t: SettingsSyncLabels): string => {
    if (backend === 'off') return t.attachmentsCleanupDescDevice;
    if (backend === 'file') return t.attachmentsCleanupDescFile;
    return t.attachmentsCleanupDesc;
};

export function AttachmentsCleanupSection({
    attachmentsLastCleanupDisplay,
    isCleaningAttachments,
    isTauri,
    onClearPendingRemoteDeletes,
    onRunAttachmentsCleanup,
    pendingRemoteDeleteCount,
    t,
}: AttachmentsCleanupSectionProps) {
    const [open, setOpen] = useState(false);
    const [savedBackend, setSavedBackend] = useState<SyncBackend>('off');
    useEffect(() => {
        void SyncService.getSyncBackend().then(setSavedBackend).catch(() => undefined);
    }, []);

    return (
        <SettingsDisclosureCard
            sectionKey="attachmentsCleanup"
            title={t.attachmentsCleanup}
            description={cleanupDescription(savedBackend, t)}
            open={open}
            onToggle={() => setOpen((prev) => !prev)}
        >
            <SettingRow
                settingsKey={null}
                title={t.attachmentsCleanupLastRun}
                description={attachmentsLastCleanupDisplay || t.attachmentsCleanupNever}
                className="flex-wrap"
                padded
            >
                <button
                    type="button"
                    onClick={onRunAttachmentsCleanup}
                    className="px-3 py-1.5 rounded-md text-xs font-medium bg-muted text-foreground hover:bg-muted/80 transition-colors disabled:opacity-50"
                    disabled={!isTauri || isCleaningAttachments}
                >
                    {isCleaningAttachments ? t.attachmentsCleanupRunning : t.attachmentsCleanupRun}
                </button>
            </SettingRow>
            <SettingRow
                settingsKey={null}
                title={t.attachmentsCleanupPendingDeletes}
                description={String(pendingRemoteDeleteCount)}
                className="flex-wrap"
                padded
            >
                <button
                    type="button"
                    onClick={onClearPendingRemoteDeletes}
                    className="px-3 py-1.5 rounded-md text-xs font-medium bg-muted text-foreground hover:bg-muted/80 transition-colors disabled:opacity-50"
                    disabled={pendingRemoteDeleteCount === 0}
                >
                    {t.attachmentsCleanupPendingDeletesClear}
                </button>
            </SettingRow>
        </SettingsDisclosureCard>
    );
}
