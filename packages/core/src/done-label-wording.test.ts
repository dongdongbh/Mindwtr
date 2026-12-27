import { beforeAll, describe, expect, it } from 'vitest';

import { getTranslator } from './i18n';
import { loadTranslations } from './i18n/i18n-loader';
import { buildTaskChecklistFieldModel } from './task-checklist-model';
import { buildBulkOrganizeDateFieldModel } from './task-list-bulk-actions';
import { buildTaskRowMeta } from './task-row-meta';
import { buildTaskRowSwipeActions } from './task-row-swipe-actions';
import { buildTaskViewModel } from './task-view-model';
import type { ChecklistItem, Task } from './types';

const task: Task = {
    id: 't', title: 'Plan', status: 'next', tags: [], contexts: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};
const checklist: ChecklistItem[] = [{ id: 'a', title: 'Alien', isCompleted: true }];

describe('German words for Done', () => {
    beforeAll(async () => { await loadTranslations('de'); });

    it('says Fertig on buttons that close a picker or end a mode', () => {
        const t = getTranslator('de');
        expect(buildBulkOrganizeDateFieldModel({ label: 'Fällig', value: '', now: new Date(2026, 11, 25), t }).doneText).toBe('Fertig');
        expect(buildTaskChecklistFieldModel({ checklist, isReference: false, t }).labels.done).toBe('Fertig');
        expect(t('bulk.exitSelect')).toBe('Fertig');
    });

    it('says Erledigt where a task is marked done', () => {
        const t = getTranslator('de');
        expect(buildTaskRowSwipeActions({ task, t }).swipeRight[0].label).toBe('Erledigt');
        expect(buildTaskRowMeta({
            task, t, language: 'de', lookup: {}, dateFormatting: {},
            features: { priorities: true, timeEstimates: true, timeSpent: true, taskAge: true },
        }).swipe.label).toBe('Erledigt');
    });

    it('says Erledigt for a checked item of a read-only checklist', () => {
        const row = buildTaskViewModel({
            task: { status: 'done', checklist }, projects: [], sections: [], areas: [], attachments: [],
            prioritiesEnabled: false, timeEstimatesEnabled: false, showStatusField: false, readOnly: true, t: getTranslator('de'),
            formatDate: (value) => value, formatDueDate: (value) => value, formatTimeEstimateLabel: (value) => value,
        }).find((entry) => entry.type === 'checklist');
        expect(row?.type === 'checklist' && row.items.map((item) => item.accessibilityLabel)).toEqual(['Alien. Erledigt']);
    });
});
