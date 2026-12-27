import { afterEach, describe, expect, it } from 'vitest';
import { createCalendarPatternDates, getCalendarLocale } from './calendar-view-model';
import { configureDateFormatting, createDateFormatter, getActiveLanguage, resolveDateLocaleTag, resolveDateWordsLocaleTag, safeFormatDate } from './date';

const at = new Date(2026, 11, 14, 21, 58);

const render = (config: Parameters<typeof createDateFormatter>[0]) => {
    const format = createDateFormatter(config);
    return [format(at, 'Pp'), format(at, 'LLLL yyyy'), format(at, 'EEE, MMM d')];
};

describe('dates follow the app language, not the device language', () => {
    afterEach(() => configureDateFormatting({ systemLocale: 'en-US' }));

    it.each([
        ['zh', 'en-US', 'system', undefined, ['12/14/2026 下午 9:58', '十二月 2026', '周一, 12月14日']],
        ['zh', 'en-US', 'system', 'M/d/yy', ['12/14/26 下午 9:58', '十二月 2026', '周一, 12月14日']],
        ['zh', 'en-GB', 'system', undefined, ['14/12/2026 21:58', '十二月 2026', '周一, 12月14日']],
        ['de', 'en-US', 'system', undefined, ['12/14/2026 9:58 nachm.', 'Dezember 2026', 'Mo., 14. Dez.']],
        ['en', 'de-DE', 'system', undefined, ['14.12.2026, 21:58', 'December 2026', 'Mon, Dec 14']],
        ['en', 'de-DE', 'system', 'dd.MM.yy', ['14.12.26, 21:58', 'December 2026', 'Mon, Dec 14']],
        ['zh-Hant', 'zh-Hans-CN', 'system', undefined, ['26-12-14 下午 9:58', '十二月 2026', '週一, 12月14日']],
        ['zh', 'en-US', 'ymd', 'M/d/yy', ['2026-12-14 下午 9:58', '十二月 2026', '周一, 12月14日']],
        ['zh', 'en-US', 'dmy', undefined, ['14/12/2026 下午 9:58', '十二月 2026', '周一, 12月14日']],
        ['ja', 'en-US', 'dmy', undefined, ['14/12/2026 21:58', '12月 2026', '月, 12月14日']],
        ['zh', 'en-US', 'mdy', undefined, ['12/14/2026 下午 9:58', '十二月 2026', '周一, 12月14日']],
        ['de', 'en-US', 'mdy', undefined, ['12/14/2026 21:58', 'Dezember 2026', 'Mo., 14. Dez.']],
        ['de', 'en-US', 'dmy', undefined, ['14.12.2026 21:58', 'Dezember 2026', 'Mo., 14. Dez.']],
    ])('app %s on a %s device with %s dates (native pattern %s)', (language, systemLocale, dateFormat, systemDateFormat, expected) => {
        expect(render({ language, systemLocale, dateFormat, systemDateFormat })).toEqual(expected);
    });

    it.each([
        ['system', ['14.12.2026 21:58', 'Dezember 2026', 'Mo., 14. Dez.'], 'de-DE'],
        ['ymd', ['2026-12-14 21:58', 'Dezember 2026', 'Mo., 14. Dez.'], 'de-DE'],
        ['dmy', ['14.12.2026 21:58', 'Dezember 2026', 'Mo., 14. Dez.'], 'de-DE'],
    ])('a "system" app language on a German device uses German with %s dates', (dateFormat, expected, tag) => {
        expect(render({ language: 'system', systemLocale: 'de-DE', dateFormat })).toEqual(expected);
        expect(resolveDateLocaleTag({ language: 'system', systemLocale: 'de-DE', dateFormat })).toBe(tag);
    });

    it('lets an explicit time format win over the app language pattern', () => {
        expect(render({ language: 'zh', systemLocale: 'en-US', dateFormat: 'system', timeFormat: '24h' })[0]).toBe('12/14/2026 21:58');
        expect(render({ language: 'de', systemLocale: 'en-US', dateFormat: 'system', timeFormat: '12h' })[0]).toBe('12/14/2026 9:58 nachm.');
    });

    it.each([
        ['zh', 'en-US', 'system', 'zh-Hans-CN', 'en-US'],
        ['zh', 'en-US', 'ymd', 'zh-Hans-CN', 'en-US'],
        ['zh', 'en-US', 'mdy', 'zh-Hans-CN', 'en-US'],
        ['de', 'en-GB', 'system', 'de-DE', 'en-GB'],
        ['de', 'de-AT', 'system', 'de-AT', 'de-AT'],
        ['en', 'en-GB', 'system', 'en-GB', 'en-GB'],
        ['en', 'en-US', 'mdy', 'en-US', 'en-US'],
        ['en', 'th-TH', 'system', 'en-US', 'th-TH'],
        ['en', 'he-IL', 'system', 'en-US', 'he-IL'],
        ['system', 'th-TH', 'system', 'th-TH', 'th-TH'],
        ['en', 'fa-IR', 'system', 'en-US', 'fa-IR'],
    ])('gives Intl labels for app %s on a %s device with %s dates the word tag %s and keeps the date-order tag %s', (language, systemLocale, dateFormat, wordsTag, orderTag) => {
        expect(resolveDateWordsLocaleTag({ language, systemLocale, dateFormat })).toBe(wordsTag);
        expect(resolveDateLocaleTag({ language, systemLocale, dateFormat })).toBe(orderTag);
    });

    it.each([
        ['ja', ['12/14/2026 午後9:58', '12月 2026', '月, 12月14日']],
        ['ko', ['12/14/2026 오후 9:58', '12월 2026', '월, 12월 14일']],
    ])('puts the AM/PM marker where app %s puts it on a 12-hour English device', (language, expected) => {
        expect(render({ language, systemLocale: 'en-US', dateFormat: 'system' })).toEqual(expected);
    });

    it.each([
        ['en', 'en-US-u-hc-h23', '12/14/2026, 21:58'],
        ['en', 'en_US@hours=h23', '12/14/2026, 21:58'],
        ['en', 'en_US@calendar=gregorian;hours=h23', '12/14/2026, 21:58'],
        ['en', 'en-US-u-fw-mon-hc-h23', '12/14/2026, 21:58'],
        ['zh', 'en-US-u-hc-h23', '12/14/2026 21:58'],
        ['en', 'en-GB-u-hc-h12', '14/12/2026, 9:58 PM'],
        ['ja', 'ja-JP-u-hc-h12', '2026/12/14 午後9:58'],
    ])('follows the phone 12/24-hour switch for app %s on %s with the System time format', (language, systemLocale, expected) => {
        expect(render({ language, systemLocale, dateFormat: 'system', timeFormat: 'system' })[0]).toBe(expected);
        expect(render({ language, systemLocale, dateFormat: 'system', timeFormat: '24h' })[0]).toMatch(/21:58$/);
    });

    it('keeps the phone hour cycle alongside an iOS systemDateFormat when app language is explicit', () => {
        const format24 = createDateFormatter({ language: 'en', systemLocale: 'en_US@hours=h23', dateFormat: 'system', timeFormat: 'system', systemDateFormat: 'M/d/yy' });
        expect(format24(at, 'Pp')).toBe('12/14/26, 21:58');
        expect(format24(at, 'p')).toBe('21:58');
        const format12 = createDateFormatter({ language: 'en', systemLocale: 'en_US@hours=h12', dateFormat: 'system', timeFormat: 'system', systemDateFormat: 'M/d/yy' });
        expect(format12(at, 'Pp')).toBe('12/14/26, 9:58 PM');
        expect(format12(at, 'p')).toBe('9:58 PM');
    });

    it('names calendar months and weekdays in the app language', () => {
        expect(getCalendarLocale({ language: 'zh', settings: { dateFormat: 'system', calendarSystem: 'gregorian' } as never, systemLocale: 'en-US' })).toBe('zh-Hans-CN');
        expect(getCalendarLocale({ language: 'de', settings: { dateFormat: 'system', calendarSystem: 'gregorian' } as never, systemLocale: 'de-AT' })).toBe('de-AT');
    });

    it('keeps the Jalali tag for word labels when the Persian calendar is on', () => {
        expect(resolveDateWordsLocaleTag({ language: 'en', systemLocale: 'fa-IR', dateFormat: 'system', calendarSystem: 'jalali' })).toBe('fa-IR-u-ca-persian');
    });

    it.each([
        ['en', 'mdy', 'Dec 14', 'Mon, December 14'],
        ['en', 'dmy', '14 Dec', 'Mon, 14 December'],
        ['de', 'system', '14. Dez.', 'Mo., 14. Dezember'],
        ['fr', 'system', '14 déc.', 'lun., 14 décembre'],
        ['cs', 'system', '14. pro', 'pon, 14. prosince'],
        ['hu', 'system', 'dec. 14.', 'H, december 14.'],
        ['vi', 'system', '14 thg 12', 'Thứ 2, 14 tháng 12'],
        ['zh', 'system', '12月14日', '周一, 12月14日'],
        ['ko', 'ymd', '12월 14일', '월, 12월 14일'],
    ])('orders the day and month as app %s with %s dates does', (language, dateFormat, short, long) => {
        const format = createDateFormatter({ language, systemLocale: 'en-US', dateFormat });
        expect([format(at, 'MMM d'), format(at, 'EEE, MMMM d')]).toEqual([short, long]);
    });

    it('names the day and month in the Persian calendar, day first', () => {
        const persian = { language: 'fa', systemLocale: 'fa-IR', calendarSystem: 'jalali' } as const;
        expect(createDateFormatter(persian)(new Date(2026, 11, 24), 'MMM d')).toBe('3 دی');
        const dates = createCalendarPatternDates(createDateFormatter(persian, { jalaliMonthNames: true }));
        expect([dates.monthDay(new Date(2026, 11, 24)), dates.cellDate(new Date(2026, 11, 24))]).toEqual(['3 دی', 'پنج‌شنبه, 3 دی']);
    });

    it('titles the native calendar in the app language', () => {
        const dates = createCalendarPatternDates(createDateFormatter({ language: 'zh', systemLocale: 'en-US', dateFormat: 'system' }));
        expect(dates.monthYear(at)).toBe('十二月 2026');
        expect(dates.weekdays).toEqual(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
    });

    it('configures the shared formatter and quick-add language from the device for a "system" app language', () => {
        configureDateFormatting({ language: 'system', systemLocale: 'de-DE', dateFormat: 'dmy' });
        expect(getActiveLanguage()).toBe('de');
        expect(safeFormatDate(at, 'LLLL')).toBe('Dezember');
    });
});
