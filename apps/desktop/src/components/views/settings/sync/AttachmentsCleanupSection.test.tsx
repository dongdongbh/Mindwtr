import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncBackend } from '@mindwtr/core';

import { getEnglishSettingsLabels } from '../labels';
import { AttachmentsCleanupSection } from './AttachmentsCleanupSection';

const savedBackend = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../../lib/sync-service', () => ({ SyncService: { getSyncBackend: savedBackend.read } }));

const renderSection = () => render(
    <AttachmentsCleanupSection
        t={getEnglishSettingsLabels()}
        isTauri
        attachmentsLastCleanupDisplay=""
        pendingRemoteDeleteCount={0}
        onClearPendingRemoteDeletes={vi.fn()}
        onRunAttachmentsCleanup={vi.fn()}
        isCleaningAttachments={false}
    />,
);

describe('AttachmentsCleanupSection', () => {
    beforeEach(() => {
        savedBackend.read.mockReset();
    });

    it.each<[SyncBackend, string]>([
        ['off', 'Deletes unused attachment files from this device.'],
        ['file', 'Deletes unused attachment files from this device. Files in your sync folder stay there, because another device may still need them.'],
        ['webdav', 'Deletes unused attachment files from this device and your sync storage.'],
        ['cloud', 'Deletes unused attachment files from this device and your sync storage.'],
        ['cloudkit', 'Deletes unused attachment files from this device and your sync storage.'],
    ])('says what cleanup deletes with sync set to %s (#1496)', async (backend, sentence) => {
        savedBackend.read.mockResolvedValue(backend);
        expect(await renderSection().findByText(sentence)).toBeInTheDocument();
    });

    it('promises only this device while the sync choice is unknown', async () => {
        savedBackend.read.mockRejectedValue(new Error('unreadable'));
        expect(await renderSection().findByText('Deletes unused attachment files from this device.')).toBeInTheDocument();
    });
});
