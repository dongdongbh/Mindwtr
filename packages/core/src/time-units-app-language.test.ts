import { beforeAll, describe, expect, it } from 'vitest';
import { formatTimeEstimateLabel } from './calendar-scheduling';
import { getTranslator } from './i18n';
import { loadTranslations } from './i18n/i18n-loader';
import { getWeeklyReviewCompletion, getWeeklyReviewLabels } from './review-views-model';
import { getTaskEditorTimeEstimate } from './task-editor-schedule';
import { buildTaskRowMeta, resolveTaskRowFeatures } from './task-row-meta';
import { formatTimeSpentLabel } from './time-spent';
import type { Task } from './types';

const task = (patch: Partial<Task>): Task => ({
    id: 't', title: 'Plan', status: 'next', tags: [], contexts: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
});

describe('time units follow the app language', () => {
    beforeAll(async () => {
        await loadTranslations('zh');
        await loadTranslations('de');
    });

    it('formats time spent with the language units', () => {
        const zh = getTranslator('zh');
        expect([formatTimeSpentLabel(30, zh), formatTimeSpentLabel(60, zh), formatTimeSpentLabel(90, zh)]).toEqual(['30分', '1时', '1时30分']);
        expect(formatTimeSpentLabel(90)).toBe('1h 30m');
        expect(formatTimeSpentLabel(90, (key) => key)).toBe('1h 30m');
    });

    it('shows estimate and time-spent chips in the app language', () => {
        const settings = { features: { timeEstimates: true }, gtd: { pomodoro: { linkTask: true } } } as never;
        const features = { ...resolveTaskRowFeatures(settings), timeEstimates: true, timeSpent: true };
        const meta = buildTaskRowMeta({
            task: task({ timeEstimate: '30min', timeSpentMinutes: 90 }), lookup: {}, features, language: 'de',
            dateFormatting: { language: 'de', systemLocale: 'en-US' }, t: getTranslator('de'), now: new Date(2026, 11, 14),
        });
        const text = (kind: string) => meta.parts.find((part) => part.kind === kind)?.text;
        expect([text('estimate'), text('timeSpent')]).toEqual(['30 Min.', '1 Std. 30 Min.']);
    });

    it('formats the weekly review look-back in the app language', () => {
        const t = getTranslator('de');
        const completion = getWeeklyReviewCompletion({
            lookBack: { completedCount: 2, estimatedTaskCount: 1, estimatedMinutes: 90, trackedMinutes: 30 },
            summary: {},
        } as never, { features: { timeEstimates: true } } as never, getWeeklyReviewLabels(t), t);
        expect(JSON.stringify(completion)).toContain('1 Std. 30 Min.');
        expect(JSON.stringify(completion)).not.toContain('1h 30m');
    });

    it('prefills the custom estimate field with the language label only when the field can read it back, else with minutes', () => {
        const zh = getTranslator('zh');
        expect(getTaskEditorTimeEstimate('custom:90', zh).customText).toBe('90');
        expect(getTaskEditorTimeEstimate('custom:90', getTranslator('de')).customText).toBe('90');
        expect(getTaskEditorTimeEstimate('custom:90', getTranslator('en')).customText).toBe('1h 30m');
        expect(formatTimeEstimateLabel('custom:90', { t: zh })).toBe('1时30分');
    });
});
