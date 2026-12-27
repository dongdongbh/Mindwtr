import { describe, expect, it } from 'vitest';
import { buildBackupPreviewSummary, buildMindwtrCsvResultMessage, buildTodoistPreviewSummary } from './data-transfer-messages';
import { getTranslator, resolveI18nText } from './i18n';

const t = getTranslator('en');
const tr = (key: string, values?: Record<string, string | number>) => resolveI18nText(t, key, { values });


describe('Data transfer messages: the blank line before a list', () => {
    it('keeps the blank line before the project list and before the warnings', () => {
        const preview = buildTodoistPreviewSummary({ taskCount: 3, projectCount: 1, sectionCount: 0, checklistItemCount: 0,
            projects: [{ name: 'Home', taskCount: 3 }], warnings: ['Skipped 2 rows without a title.'] }, tr);
        expect(preview.split('\n')).toEqual([tr('settings.backupMobile.importTodoistTasksFromProjects', { taskCount: 3, projectCount: 1 }), '', '• Home: 3', '', expect.any(String)]);
        const backup = buildBackupPreviewSummary({ metadata: { taskCount: 1, projectCount: 0 }, warnings: ['Skipped 2 rows without a title.'] }, 'Effect.', tr);
        expect(backup.split('\n')[2]).toBe('');
    });

    it('adds no blank line when nothing follows', () => {
        const preview = buildTodoistPreviewSummary({ taskCount: 3, projectCount: 0, sectionCount: 0, checklistItemCount: 0, projects: [], warnings: [] }, tr);
        expect(preview).not.toContain('\n\n');
        expect(preview.endsWith('\n')).toBe(false);
    });
});


describe('Data transfer messages: import results', () => {
    it('explains zero new CSV tasks before reporting column warnings', () => {
        const result = buildMindwtrCsvResultMessage({
            importedTaskCount: 0, importedProjectCount: 0, importedSectionCount: 0,
            importedAreaCount: 0, importedChecklistItemCount: 0,
            warnings: [
                '1 unknown column was ignored.',
                '2 tasks were skipped because they were already imported earlier.',
            ],
        }, 'data.snapshot.json', tr).split('\n');
        expect(result.slice(1, 3)).toEqual([
            tr('settings.importDiagnostics.skippedExistingRecords', { count: 2 }),
            tr('settings.importDiagnostics.unknownColumns', { count: 1 }),
        ]);
    });

    it('puts the warnings right after the counts and the snapshot line last', () => {
        const result = buildMindwtrCsvResultMessage({ importedTaskCount: 0, importedProjectCount: 0, importedSectionCount: 0,
            importedAreaCount: 0, importedChecklistItemCount: 0,
            warnings: ['7 tasks were skipped because they were imported earlier and then deleted here; deletions are kept on re-import.'] },
        'data.snapshot.json', tr).split('\n');
        expect(result).toEqual([
            expect.stringContaining('Imported 0 task(s)'),
            tr('settings.importDiagnostics.skippedExistingRecords', { count: 7 }),
            tr('settings.backupMobile.recoverySnapshotSaved', { snapshotName: 'data.snapshot.json' }),
        ]);
    });
});
