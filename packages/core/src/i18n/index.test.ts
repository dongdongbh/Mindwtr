import { beforeAll, describe, expect, it } from 'vitest';
import { formatI18nTemplate, getEnglishI18nValue, getI18nKeyForEnglishText, getLocaleCoverageTier, getTranslator, resolveI18nText } from './index';
import { loadTranslations } from './i18n-loader';
import { LOCALES, MIXED_ENGLISH_COVERAGE_CEILING, type LocaleDescriptor } from './i18n-locales';
import { en } from './locales/en';
import { addDays } from 'date-fns';
import { formatListItemCount } from '../list-count';
import { getWaitingSinceLabel } from '../waiting-since';

describe('formatI18nTemplate', () => {
    it.each([
        [2, 'أيام'], [3, 'أيام'], [10, 'أيام'], [11, 'يومًا'], [26, 'يومًا'], [99, 'يومًا'],
        [100, 'يوم'], [102, 'يوم'], [103, 'أيام'], [110, 'أيام'], [111, 'يومًا'], [365, 'يومًا'],
    ])('uses the Arabic day word that %d asks for', async (count, word) => {
        await loadTranslations('ar');
        const t = getTranslator('ar');
        const waiting = { status: 'waiting' as const, createdAt: '2026-01-01T12:00:00', waitingSince: undefined };
        expect(formatI18nTemplate(t('waiting.sinceDays'), { count })).toBe(`${count} ${word}`);
        expect(getWaitingSinceLabel(waiting, t, addDays(new Date('2026-01-01T12:00:00'), count))).toMatchObject({ label: expect.stringContaining(`${count} ${word}`) });
        expect(formatI18nTemplate(t('calendar.mobile.visibleDayCount'), { dayCount: count })).toBe(`${count} ${word}`);
        expect(formatListItemCount(count, 'day', t)).toBe(`${count} ${word}`);
        if (count === 2) return;
        expect(formatI18nTemplate(t('settings.archiveRetentionDays'), { days: count })).toBe(`${count} ${word}`);
        expect(formatI18nTemplate(t('review.staleDaysInactive'), { days: count })).toBe(`${count} ${word} بلا نشاط`);
        expect(formatI18nTemplate(t('trash.retentionHint'), { days: count })).toContain(`${count} ${word}`);
    });

    it('leaves Arabic day words of the person as they are', () => {
        expect(formatI18nTemplate('{{title}} ({{count}} أيام)', { title: '12 أيام', count: 12 })).toBe('12 أيام (12 يومًا)');
        expect(formatI18nTemplate('{{title}} أيام', { title: '12' })).toBe('12 أيام');
    });

    it('replaces repeated named placeholders wherever translators place them', () => {
        expect(formatI18nTemplate('{{name}} löschen? {{ name }}', { name: 'Inbox' })).toBe('Inbox löschen? Inbox');
        expect(formatI18nTemplate('Plan for {date}', { date: 'Thu, Jul 30' })).toBe('Plan for Thu, Jul 30');
    });

    it('leaves unknown placeholders intact', () => {
        expect(formatI18nTemplate('Delete {{name}} from {{list}}?', { name: 'Inbox' })).toBe('Delete Inbox from {{list}}?');
    });
});

describe('getI18nKeyForEnglishText', () => {
    it('maps existing English locale text back to its typed key', () => {
        expect(getI18nKeyForEnglishText('Pomodoro timer')).toBe('settings.featurePomodoro');
        expect(getI18nKeyForEnglishText('Focus minutes')).toBe('settings.pomodoroFocusMinutes');
    });

    it('returns undefined for dynamic text that is not in the locale table', () => {
        expect(getI18nKeyForEnglishText('Backup date: 2026-01-01')).toBeUndefined();
    });
});

describe('getLocaleCoverageTier', () => {
    it('calls a locale held to every English key full', () => {

        expect(getLocaleCoverageTier('zh')).toBe('full');
        expect(getLocaleCoverageTier('sv')).toBe('full');
        expect(getLocaleCoverageTier('uk')).toBe('full');
    });

    it('treats English and unknown codes as full', () => {

        expect(getLocaleCoverageTier('en')).toBe('full');
        expect(getLocaleCoverageTier('kl')).toBe('full');
    });

    it('tracks a numeric floor across the coverage threshold', () => {


        const locales = LOCALES as Record<string, LocaleDescriptor>;
        const code = 'test-coverage';
        const minimumFullFloor = Math.ceil(Object.keys(en).length * MIXED_ENGLISH_COVERAGE_CEILING / 100);
        locales[code] = { ...LOCALES.vi, translatedKeyFloor: minimumFullFloor - 1 };
        try {
            expect(getLocaleCoverageTier(code)).toBe('partial');
            locales[code].translatedKeyFloor = minimumFullFloor;
            expect(getLocaleCoverageTier(code)).toBe('full');
        } finally {
            delete locales[code];
        }
    });
});

describe('getEnglishI18nValue', () => {
    it('returns English copy for a locale key', () => {
        expect(getEnglishI18nValue('settings.featurePomodoro')).toBe('Pomodoro timer');
        expect(getEnglishI18nValue('settings.missing')).toBeUndefined();
    });
});

describe('resolveI18nText', () => {

    const miss = (key: string) => key;

    it('returns the translation when the locale has one', () => {
        const t = (key: string) => (key === 'settings.featurePomodoro' ? 'Pomodoro-Timer' : key);
        expect(resolveI18nText(t, 'settings.featurePomodoro')).toBe('Pomodoro-Timer');
    });

    it('prefers an explicit fallback over the English copy on a miss', () => {
        expect(resolveI18nText(miss, 'settings.featurePomodoro', { fallback: 'Timer' })).toBe('Timer');
    });

    it('falls back to the English copy, untouched, when no fallback is given', () => {
        expect(resolveI18nText(miss, 'settings.featurePomodoro')).toBe('Pomodoro timer');
    });

    it('returns the key itself when neither the locale nor en.ts knows it', () => {
        expect(resolveI18nText(miss, 'settings.missing')).toBe('settings.missing');
    });

    it('treats an empty translation as a miss', () => {
        expect(resolveI18nText(() => '', 'settings.featurePomodoro')).toBe('Pomodoro timer');
    });

    it('fills template values in both the translation and the fallback', () => {
        const t = (key: string) => (key === 'bulk.applied' ? '{{count}} ausgewählt' : key);
        expect(resolveI18nText(t, 'bulk.applied', { values: { count: 3 } })).toBe('3 ausgewählt');
        expect(resolveI18nText(miss, 'bulk.applied', { fallback: '{{count}} selected', values: { count: 3 } }))
            .toBe('3 selected');
    });
});

describe('getTranslator', () => {


    beforeAll(async () => {
        await loadTranslations('nl');
    });


    it('falls back to English for a key an override locale omits', () => {
        expect(getTranslator('nl')('digest.focus')).toBe('Focus');
        expect(resolveI18nText(getTranslator('nl'), 'digest.focus', { fallback: 'Focus' })).toBe('Focus');
    });

    it('uses the locale translation when it has one', () => {
        expect(getTranslator('nl')('digest.overdue')).toBe('Te laat');
    });

    it('never returns undefined, for any key or any language', () => {
        expect(getTranslator('nl')('totally.unknown.key')).toBe('totally.unknown.key');
        expect(getTranslator('not-a-language')('digest.overdue')).toBe('Overdue');
    });
});
