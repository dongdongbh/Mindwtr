import { afterEach, describe, expect, it } from 'vitest';
import { buildBackupPreviewSummary } from './data-transfer-messages';
import { configureDateFormatting } from './date';
import { getProjectCalendarReferenceSummary } from './project-calendar-reference';
import { formatProjectDate } from './project-details-presentation';
import { formatRecoverySnapshotLabel } from './recovery-snapshot-label';

const germanOnUsDevice = { language: 'de', systemLocale: 'en-US', dateFormat: 'system', timeFormat: 'system' };
const echo = (key: string, values?: Record<string, string | number>) => `${key}=${values?.backupDate ?? values?.fileName ?? ''}`;

describe('core date labels follow the app date settings', () => {
    const tz = process.env.TZ;
    afterEach(() => {
        process.env.TZ = tz;
        configureDateFormatting({ systemLocale: 'en-US' });
    });

    it('formats project start, due and review dates with the app formatter', () => {
        configureDateFormatting({ language: 'zh', systemLocale: 'en-US', dateFormat: 'dmy' });
        expect(formatProjectDate('2026-12-14', 'Not set')).toBe('14/12/2026');
        expect(formatProjectDate(undefined, 'Not set')).toBe('Not set');
    });

    it.each([
        ['en', 'en-US'],
        ['de', 'de-DE'],
        ['system', 'fr-FR'],
    ])('keeps the phone short date for project and calendar dates when app %s matches the %s phone', (language, systemLocale) => {
        configureDateFormatting({ language, systemLocale, dateFormat: 'system', timeFormat: 'system' });
        const phoneDate = new Date(2026, 8, 15).toLocaleDateString(systemLocale);
        expect(formatProjectDate('2026-09-15', 'Not set')).toBe(phoneDate);
        const reference = { sourceId: 'feed', uid: 'u', title: 'Proposal', start: '2026-09-15', end: '2026-09-16', allDay: true };
        expect(getProjectCalendarReferenceSummary(reference as never, (key) => key)).toContain(` · ${phoneDate} · `);
    });

    it('labels a recovery snapshot with the app formatter', () => {
        process.env.TZ = 'UTC';
        configureDateFormatting({ ...germanOnUsDevice, dateFormat: 'dmy' });
        expect(formatRecoverySnapshotLabel('data.2026-12-14T21-58-05.123.snapshot.json')).toBe('14.12.2026 21:58');
        expect(formatRecoverySnapshotLabel('unrecognized.snapshot.json')).toBe('unrecognized.snapshot.json');
    });

    it('formats the calendar step of a project review with the app formatter', () => {
        configureDateFormatting({ ...germanOnUsDevice, dateFormat: 'dmy' });
        const reference = { sourceId: 'feed', uid: 'u', title: 'Proposal', start: '2026-12-14T21:58:00', end: '2026-12-14T22:58:00', allDay: false };
        expect(getProjectCalendarReferenceSummary(reference as never, (key) => key)).toContain(' · 14.12.2026 21:58 · ');
        expect(getProjectCalendarReferenceSummary({ ...reference, start: '2026-12-14', allDay: true } as never, (key) => key))
            .toContain(' · 14.12.2026 · ');
    });

    it('shows the backup date with the app formatter', () => {
        configureDateFormatting({ ...germanOnUsDevice, dateFormat: 'dmy' });
        const summary = buildBackupPreviewSummary({ metadata: { backupAt: '2026-12-14T21:58:00', taskCount: 1, projectCount: 0 } }, 'Effect.', echo);
        expect(summary.split('\n')[0]).toBe('settings.backupMobile.backupDateLabel=14.12.2026 21:58');
    });
});
