import {
    addDays,
    addMonths,
    endOfMonth as endOfGregorianMonth,
    format,
    formatDistance,
    formatDistanceStrict,
    getYear as getGregorianYear,
    isSameDay,
    isSameMonth as isSameGregorianMonth,
    isValid,
    parseISO,
    setDefaultOptions,
    setMonth as setGregorianMonth,
    setYear as setGregorianYear,
    startOfDay,
    startOfMonth as startOfGregorianMonth,
    type Locale,
} from 'date-fns';
import { ar, cs, da, de, enGB, enUS, es, faIR, fr, hi, hu, id, it, ja, ko, nl, pl, ptBR, ru, sv, tr, uk, vi, zhCN, zhTW } from 'date-fns/locale';
import {
    addMonths as addJalaliMonths,
    endOfMonth as endOfJalaliMonth,
    format as formatJalali,
    getDate as getJalaliDate,
    getMonth as getJalaliMonth,
    getYear as getJalaliYear,
    parse as parseJalali,
    setMonth as setJalaliMonth,
    setYear as setJalaliYear,
    startOfMonth as startOfJalaliMonth,
} from 'date-fns-jalali';
import { faIR as jalaliFaIR } from 'date-fns-jalali/locale/fa-IR';
import type { Language } from './i18n/i18n-types';

export type DateFormatSetting = 'system' | 'dmy' | 'mdy' | 'ymd';
export type CalendarSystemSetting = 'gregorian' | 'jalali';
export type TimeFormatSetting = 'system' | '12h' | '24h';
export type WeekStartSetting = 'sunday' | 'monday' | 'saturday';
export type WeekStartsOnIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const QUICK_DATE_PRESETS = ['today', 'tomorrow', 'in_3_days', 'next_week', 'next_month', 'no_date'] as const;
export const QUICK_DATE_PRESETS_EXTENDED = ['today', 'tomorrow', 'in_2_days', 'in_3_days', 'next_week', 'next_month', 'no_date'] as const;
export type QuickDatePreset = typeof QUICK_DATE_PRESETS_EXTENDED[number];
export const JALALI_LOCALE_TAG = 'fa-IR-u-ca-persian';

const DEFAULT_LOCALE = enUS;
const DMY_EN_REGIONS = new Set(['GB', 'IE', 'AU', 'NZ', 'ZA']);
const DATE_LOCALE_BY_LANGUAGE: Record<Language, Locale> = {
    en: enUS,
    vi,
    zh: zhCN,
    'zh-Hant': zhTW,
    es,
    hi,
    ar,
    de,
    ru,
    ja,
    fr,
    pt: ptBR,
    pl,
    ko,
    cs,
    it,
    tr,
    nl,
    fa: faIR,
    sv,
    da,
    hu,
    id,
    uk,
};
const LOCALE_TAG_BY_LANGUAGE: Record<Language, string> = {
    en: 'en-US',
    vi: 'vi-VN',
    zh: 'zh-Hans-CN',
    'zh-Hant': 'zh-Hant-TW',
    es: 'es-ES',
    hi: 'hi-IN',
    ar: 'ar',
    de: 'de-DE',
    ru: 'ru-RU',
    ja: 'ja-JP',
    fr: 'fr-FR',


    pt: 'pt-BR',
    pl: 'pl-PL',
    cs: 'cs-CZ',
    fa: 'fa-IR',
    ko: 'ko-KR',
    it: 'it-IT',
    tr: 'tr-TR',
    nl: 'nl-NL',
    sv: 'sv-SE',
    da: 'da-DK',
    hu: 'hu-HU',
    id: 'id-ID',
    uk: 'uk-UA',
};


export type DateFormattingConfig = {
    language?: string | null;
    dateFormat?: string | null;
    calendarSystem?: string | null;
    timeFormat?: string | null;
    systemLocale?: string | null;

    systemDateFormat?: string | null;
};
type ResolvedDateFormatting = {
    locale: Locale;
    dateFormat: DateFormatSetting;
    timeFormat: TimeFormatSetting;
    calendarSystem: CalendarSystemSetting;
    language: Language;
    phoneShortDateTag?: string;
};
export type DateFormatter = (dateStr: string | Date | undefined | null, formatStr: string, fallback?: string) => string;

let active: ResolvedDateFormatting = {
    locale: DEFAULT_LOCALE,
    dateFormat: 'system',
    timeFormat: 'system',
    calendarSystem: 'gregorian',
    language: 'en',
};
let activeConfig: Readonly<DateFormattingConfig> = {};

const normalizeLocaleTag = (value?: string | null): string => String(value || '').trim().replace(/@.*$/, '').replace(/_/g, '-');


const SYSTEM_DATE_TOKEN_PATTERN = /y{1,4}|M{1,2}|d{1,2}|'(?:[^']|'')*'|[^A-Za-z']+/g;

const extractSystemDateFields = (value: unknown): string[] | null => {
    if (typeof value !== 'string' || !value || value.length > 128) return null;
    const tokens = value.match(SYSTEM_DATE_TOKEN_PATTERN);
    if (!tokens || tokens.join('') !== value) return null;
    const fields = tokens.filter((token) => /^[yMd]/.test(token));
    if (fields.length !== 3 || !['y', 'M', 'd'].every((field) => fields.some((token) => token[0] === field))) return null;
    if (fields[0] === 'yy') return null;
    return fields;
};

export function normalizeSystemDateFormat(value: unknown): string | undefined {
    return extractSystemDateFields(value) ? (value as string) : undefined;
}

export function getSystemDateFormatOrder(value?: string | null): 'dmy' | 'mdy' | 'ymd' | null {
    const fields = extractSystemDateFields(value);
    if (!fields) return null;
    const order = fields.map((token) => token[0].toLowerCase()).join('');
    return order === 'dmy' || order === 'mdy' || order === 'ymd' ? order : null;
}

const getLocaleRegion = (tag: string): string | undefined => (
    tag.replace(/-[A-Za-z0-9]-.*$/, '').split('-').slice(1).find((part) => /^[A-Za-z]{2}$|^\d{3}$/.test(part))?.toUpperCase()
);

const withShortDatePattern = (locale: Locale, pattern: string): Locale => ({
    ...locale,
    formatLong: {
        ...locale.formatLong,
        date: (options) => (options?.width === 'short' ? pattern : locale.formatLong.date(options)),
    },
});

const intlShortDateFormatCache = new Map<string, string | undefined>();
const INTL_SHORT_DATE_PROBE = new Date(2026, 0, 2);

export const deriveIntlShortDateFormat = (systemLocale: string): string | undefined => {
    if (intlShortDateFormatCache.has(systemLocale)) return intlShortDateFormatCache.get(systemLocale);
    let derived: string | undefined;
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
            const parts = new Intl.DateTimeFormat(systemLocale, { calendar: 'gregory' })
                .formatToParts(INTL_SHORT_DATE_PROBE);
            let pattern = '';
            for (const { type, value } of parts) {
                if (type === 'year') pattern += value.length === 2 ? 'yy' : 'yyyy';
                else if (type === 'month') pattern += value.length === 2 ? 'MM' : 'M';
                else if (type === 'day') pattern += value.length === 2 ? 'dd' : 'd';
                else if (type === 'literal') pattern += /[A-Za-z']/.test(value) ? `'${value.replace(/'/g, "''")}'` : value;
                else { pattern = ''; break; }
            }
            derived = normalizeSystemDateFormat(pattern);
        }
    } catch {
        derived = undefined;
    }
    intlShortDateFormatCache.set(systemLocale, derived);
    return derived;
};

const getPrimaryLanguageSubtag = (value?: string | null): string => (
    normalizeLocaleTag(value).toLowerCase().split('-')[0] || ''
);

const isPersianLocaleTag = (value?: string | null): boolean => {
    const primary = getPrimaryLanguageSubtag(value);
    return primary === 'fa' || primary === 'prs';
};

const formatStoredDate = (date: Date): string => format(date, 'yyyy-MM-dd');

const MONTH_THEN_DAY = /(^|[^M])(MMMM?) d(?!\w)/g;

const hasLocalizedDateToken = (formatStr: string): boolean => (
    /(^|[^'])P{1,4}/.test(formatStr) || formatStr.search(MONTH_THEN_DAY) !== -1
);

const monthDayPattern = (locale: Locale, monthToken: string): string => {
    const medium = locale.formatLong.date({ width: 'medium' });
    const pattern = medium.includes('MMM') ? medium : locale.formatLong.date({ width: 'long' });
    const withoutYear = pattern.startsWith('y')
        ? pattern.replace(/^[^M]+/, '')
        : pattern.match(/^(?:M+ do?|d.*?M+)/)?.[0];
    return withoutYear ? withoutYear.replace(/MMMM?/, monthToken) : `${monthToken} d`;
};

const normalizeLanguage = (language?: string | null): Language => {
    const normalized = normalizeLocaleTag(language);
    if (normalized in DATE_LOCALE_BY_LANGUAGE) {
        return normalized as Language;
    }
    const lower = normalized.toLowerCase();
    if (lower.startsWith('zh')) {
        if (lower.includes('-hant') || /-(tw|hk|mo)\b/.test(lower)) {
            return 'zh-Hant';
        }
        return 'zh';
    }
    const primary = lower.split('-')[0];
    if (primary in DATE_LOCALE_BY_LANGUAGE) {
        return primary as Language;
    }
    return 'en';
};

const resolveLocaleFromSystem = (systemLocale?: string | null, fallback: Language = 'en'): Locale => {
    const tag = normalizeLocaleTag(systemLocale);
    const lower = tag.toLowerCase();
    const primary = lower.split('-')[0];
    const region = getLocaleRegion(tag);

    let baseLocale: Locale;
    let needsIntlShortDate = false;
    if (primary === 'en') {
        const isDmyEn = Boolean(region && DMY_EN_REGIONS.has(region));
        baseLocale = isDmyEn ? enGB : enUS;
        needsIntlShortDate = Boolean(region && region !== 'US' && !isDmyEn);
    } else if (primary === 'zh') {
        const isHant = lower.includes('-hant') || /-(tw|hk|mo)\b/.test(lower);
        baseLocale = isHant ? zhTW : zhCN;
        needsIntlShortDate = Boolean(region && !['CN', 'TW', 'HK', 'MO'].includes(region));
    } else if (primary in DATE_LOCALE_BY_LANGUAGE) {
        const lang = primary as Language;
        baseLocale = DATE_LOCALE_BY_LANGUAGE[lang];
        const defaultRegion = getLocaleRegion(LOCALE_TAG_BY_LANGUAGE[lang]);
        needsIntlShortDate = Boolean(region && defaultRegion && region !== defaultRegion);
    } else {
        baseLocale = DATE_LOCALE_BY_LANGUAGE[fallback] ?? DEFAULT_LOCALE;
        needsIntlShortDate = Boolean(tag);
    }

    const derived = needsIntlShortDate ? deriveIntlShortDateFormat(tag) : undefined;
    return derived ? withShortDatePattern(baseLocale, derived) : baseLocale;
};

const normalizeLocalizedFormatTokens = (formatStr: string, formatting: ResolvedDateFormatting): string => {
    let result = formatStr.replace(MONTH_THEN_DAY, (_match, before: string, monthToken: string) => (
        before + monthDayPattern(formatting.calendarSystem === 'jalali' ? jalaliFaIR : formatting.locale, monthToken)
    ));
    const resolvedDateToken = formatting.dateFormat === 'ymd' ? 'yyyy-MM-dd' : null;
    const resolvedTimeToken = formatting.timeFormat === '24h'
        ? 'HH:mm'
        : formatting.timeFormat === '12h'
            ? 'h:mm a'
            : null;

    if (resolvedDateToken || resolvedTimeToken) {
        result = result.replace(/P{1,4}\s*p{1,4}/g, () => {
            const dateToken = resolvedDateToken ?? 'P';
            const timeToken = resolvedTimeToken ?? 'p';
            return `${dateToken} ${timeToken}`;
        });
    }
    if (resolvedDateToken) {
        result = result.replace(/P{1,4}/g, resolvedDateToken);
    }
    if (resolvedTimeToken) {
        result = result.replace(/p{1,4}/g, resolvedTimeToken);
    }
    return result;
};

export function normalizeDateFormatSetting(value?: string | null): DateFormatSetting {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'dmy') return 'dmy';
    if (normalized === 'mdy') return 'mdy';
    if (normalized === 'ymd' || normalized === 'yyyy-mm-dd' || normalized === 'iso') return 'ymd';
    return 'system';
}

export function normalizeCalendarSystemSetting(value?: string | null): CalendarSystemSetting {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'jalali' || normalized === 'persian' || normalized === 'solar-hijri') return 'jalali';
    return 'gregorian';
}

export function canUseJalaliCalendar(params: {
    language?: string | null;
    systemLocale?: string | null;
} = {}): boolean {
    return isPersianLocaleTag(params.language) || isPersianLocaleTag(params.systemLocale);
}

export function resolveCalendarSystemSetting(value?: string | null, params: {
    language?: string | null;
    systemLocale?: string | null;
} = {}): CalendarSystemSetting {
    const calendarSystem = normalizeCalendarSystemSetting(value);
    if (calendarSystem !== 'jalali') return 'gregorian';
    return canUseJalaliCalendar(params) ? 'jalali' : 'gregorian';
}

export function isJalaliCalendarLocale(locale?: string | null): boolean {
    return normalizeLocaleTag(locale).toLowerCase().includes('ca-persian');
}

export function normalizeTimeFormatSetting(value?: string | null): TimeFormatSetting {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === '12h' || normalized === '12' || normalized === '12-hour') return '12h';
    if (normalized === '24h' || normalized === '24' || normalized === '24-hour') return '24h';
    return 'system';
}


const SUNDAY_FIRST_REGIONS = new Set([
    'AG', 'AS', 'BD', 'BR', 'BS', 'BT', 'BW', 'BZ', 'CA', 'CO', 'DM', 'DO', 'ET',
    'GT', 'GU', 'HK', 'HN', 'ID', 'IL', 'IN', 'JM', 'JP', 'KE', 'KH', 'KR', 'LA',
    'MH', 'MM', 'MO', 'MT', 'MX', 'MZ', 'NI', 'NP', 'PA', 'PE', 'PH', 'PK', 'PR',
    'PT', 'PY', 'SA', 'SG', 'SV', 'TH', 'TT', 'TW', 'UM', 'US', 'VE', 'VI', 'WS',
    'YE', 'ZA', 'ZW',
]);
const SATURDAY_FIRST_REGIONS = new Set([
    'AE', 'AF', 'BH', 'DJ', 'DZ', 'EG', 'IQ', 'IR', 'JO', 'KW', 'LY', 'OM', 'QA',
    'SD', 'SY',
]);

function regionWeekStart(region: string): WeekStartSetting {
    if (SATURDAY_FIRST_REGIONS.has(region)) return 'saturday';
    if (SUNDAY_FIRST_REGIONS.has(region)) return 'sunday';
    return 'monday';
}


let hostSystemLocale: string | null = null;


export function setHostSystemLocale(locale: string | null): void {
    hostSystemLocale = typeof locale === 'string' && locale.trim() ? locale.trim() : null;
}


export function getSystemWeekStart(localeInput?: string | null): WeekStartSetting {
    let locale = normalizeLocaleTag(typeof localeInput === 'string' && localeInput.trim() ? localeInput : hostSystemLocale);
    if (!locale) {
        try {
            if (typeof navigator !== 'undefined' && typeof navigator.language === 'string' && navigator.language) {
                locale = navigator.language;
            } else {
                locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
            }
        } catch {
            locale = '';
        }
    }
    if (!locale) return 'monday';
    try {
        const intlLocale = new Intl.Locale(locale);
        const weekInfo = (intlLocale as { getWeekInfo?: () => { firstDay?: number } }).getWeekInfo?.()
            ?? (intlLocale as { weekInfo?: { firstDay?: number } }).weekInfo;
        if (weekInfo?.firstDay === 7) return 'sunday';
        if (weekInfo?.firstDay === 6) return 'saturday';
        if (typeof weekInfo?.firstDay === 'number') return 'monday';
        const region = intlLocale.maximize?.().region ?? intlLocale.region;
        if (region) return regionWeekStart(region.toUpperCase());
    } catch {

    }
    const match = locale.match(/[-_]([A-Za-z]{2})(?:[-_]|$)/);
    if (match) return regionWeekStart(match[1].toUpperCase());
    return 'monday';
}

export type WeekStartPreference = WeekStartSetting | 'system';


export function normalizeWeekStartPreference(value?: string | null): WeekStartPreference {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'monday') return 'monday';
    if (normalized === 'saturday') return 'saturday';
    if (normalized === 'sunday') return 'sunday';
    return 'system';
}


export function normalizeWeekStartSetting(value?: string | null): WeekStartSetting {
    const preference = normalizeWeekStartPreference(value);
    if (preference !== 'system') return preference;
    return getSystemWeekStart();
}

export function getWeekStartsOnIndex(value?: string | null): WeekStartsOnIndex {
    const weekStart = normalizeWeekStartSetting(value);
    if (weekStart === 'monday') return 1;
    if (weekStart === 'saturday') return 6;
    return 0;
}

export function normalizeClockTimeInput(value?: string | null): string | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return '';
    const compact = trimmed.replace(/\s+/g, '');
    let hours: number;
    let minutes: number;

    if (/^\d{1,2}[:.]\d{2}$/.test(compact)) {
        const [h, m] = compact.split(/[:.]/);
        hours = Number(h);
        minutes = Number(m);
    } else if (/^\d{3,4}$/.test(compact)) {
        if (compact.length === 3) {
            hours = Number(compact.slice(0, 1));
            minutes = Number(compact.slice(1));
        } else {
            hours = Number(compact.slice(0, 2));
            minutes = Number(compact.slice(2));
        }
    } else {
        return null;
    }

    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export function getQuickDate(preset: QuickDatePreset, now: Date = new Date()): Date | null {
    const today = startOfDay(now);
    switch (preset) {
        case 'today':
            return today;
        case 'tomorrow':
            return addDays(today, 1);
        case 'in_2_days':
            return addDays(today, 2);
        case 'in_3_days':
            return addDays(today, 3);
        case 'next_week': {
            const dayOfWeek = today.getDay();
            const daysUntilNextMonday = ((8 - dayOfWeek) % 7) || 7;
            return addDays(today, daysUntilNextMonday);
        }
        case 'next_month':
            return startOfGregorianMonth(addMonths(today, 1));
        case 'no_date':
            return null;
    }
}

export function isQuickDatePresetSelected(
    preset: QuickDatePreset,
    selectedDate: Date | null | undefined,
    now: Date = new Date(),
    shownPresets: readonly QuickDatePreset[] = [preset],
): boolean {
    if (!selectedDate) return false;
    const firstMatch = shownPresets.find((candidate) => {
        const candidateDate = candidate === 'no_date' ? null : getQuickDate(candidate, now);
        return candidateDate ? isSameDay(selectedDate, candidateDate) : false;
    });
    return firstMatch === preset;
}

export function resolveDateLocaleTag(params: {
    language?: string | null;
    dateFormat?: string | null;
    calendarSystem?: string | null;
    systemLocale?: string | null;
}): string {
    const dateFormat = normalizeDateFormatSetting(params.dateFormat);
    let systemLocale = normalizeLocaleTag(params.systemLocale);
    try {
        if (systemLocale) {

            if (typeof Intl.getCanonicalLocales === 'function') Intl.getCanonicalLocales(systemLocale);
            else new Intl.DateTimeFormat(systemLocale);
        }
    } catch {
        systemLocale = '';
    }
    const language = resolveAppLanguage(params.language, systemLocale);
    const calendarSystem = resolveCalendarSystemSetting(params.calendarSystem, {
        language: params.language,
        systemLocale,
    });
    if (calendarSystem === 'jalali') return JALALI_LOCALE_TAG;
    if (dateFormat === 'mdy') return 'en-US';
    if (dateFormat === 'dmy') {
        return language === 'en' ? 'en-GB' : LOCALE_TAG_BY_LANGUAGE[language];
    }
    if (systemLocale) return systemLocale;
    return LOCALE_TAG_BY_LANGUAGE[language] ?? 'en-US';
}

export function resolveDateWordsLocaleTag(params: Parameters<typeof resolveDateLocaleTag>[0]): string {
    const tag = resolveDateLocaleTag(params);
    if (tag === JALALI_LOCALE_TAG || isSystemLanguage(params.language)) return tag;
    const language = resolveAppLanguage(params.language, normalizeLocaleTag(params.systemLocale));
    return isDeviceLanguage(language, tag) ? tag : LOCALE_TAG_BY_LANGUAGE[language];
}

const HOUR_CYCLE_PROBE = new Date(2001, 10, 22, 21, 58);

const isSystemLanguage = (language: string | null | undefined): boolean => (
    !language || normalizeLocaleTag(language).toLowerCase() === 'system'
);

const resolveAppLanguage = (language: string | null | undefined, systemLocale: string): Language => (
    isSystemLanguage(language) ? normalizeLanguage(systemLocale) : normalizeLanguage(language)
);

const isDeviceLanguage = (language: Language, systemLocale: string): boolean => {
    const primary = getPrimaryLanguageSubtag(systemLocale);
    if (primary !== getPrimaryLanguageSubtag(LOCALE_TAG_BY_LANGUAGE[language])) return false;
    return primary !== 'zh' || normalizeLanguage(systemLocale) === language;
};

const PHONE_HOUR_CYCLE = /(?:-u(?:-[a-z0-9]{2,8})*?-hc-|@(?:[^@]*;)?hours=)(h11|h12|h23|h24)\b/i;

const phoneUsesTwentyFourHourClock = (systemLocale?: string | null): boolean | undefined => {
    const hourCycle = String(systemLocale || '').match(PHONE_HOUR_CYCLE)?.[1]?.toLowerCase();
    return hourCycle ? hourCycle === 'h23' || hourCycle === 'h24' : undefined;
};

const twelveHourPatternCache = new Map<string, string>();

const twelveHourPattern = (tag: string): string => {
    const cached = twelveHourPatternCache.get(tag);
    if (cached) return cached;
    let pattern = 'h:mm a';
    try {
        const parts = new Intl.DateTimeFormat(tag, { hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(HOUR_CYCLE_PROBE);
        const tokens = parts.map(({ type, value }) => (
            type === 'hour' ? 'h'
                : type === 'minute' ? 'mm'
                    : type === 'dayPeriod' ? 'a'
                        : type === 'literal' ? (value ? `'${value.replace(/[\u00a0\u202f]/g, ' ').replace(/'/g, "''")}'` : '')
                            : null
        ));
        if (tokens.every((token) => token !== null) && tokens.includes('h') && tokens.includes('a')) pattern = tokens.join('');
    } catch {
        pattern = 'h:mm a';
    }
    twelveHourPatternCache.set(tag, pattern);
    return pattern;
};

const shortDatePattern = (locale: Locale): string => locale.formatLong.date({ width: 'short' });


const usesTwentyFourHourClock = (locale: Locale): boolean => format(HOUR_CYCLE_PROBE, 'p', { locale }).includes('21');

const withHourCycle = (locale: Locale, twentyFourHour: boolean, tag: string): Locale => {
    if (usesTwentyFourHourClock(locale) === twentyFourHour) return locale;
    const pattern = twentyFourHour ? 'HH:mm' : twelveHourPattern(tag);
    return {
        ...locale,
        formatLong: {
            ...locale.formatLong,
            time: (options) => (options?.width === 'short' ? pattern : locale.formatLong.time(options)),
        },
    };
};

const withShortDateOrder = (locale: Locale, order: 'dmy' | 'mdy'): Locale => (
    getSystemDateFormatOrder(shortDatePattern(locale)) === order
        ? locale
        : withShortDatePattern(locale, order === 'dmy' ? 'dd/MM/yyyy' : 'MM/dd/yyyy')
);

const resolveDateFormatting = (params: DateFormattingConfig): ResolvedDateFormatting => {
    const dateFormat = normalizeDateFormatSetting(params.dateFormat);
    const timeFormat = normalizeTimeFormatSetting(params.timeFormat);
    const systemLocale = normalizeLocaleTag(params.systemLocale);
    const language = resolveAppLanguage(params.language, systemLocale);
    const calendarSystem = resolveCalendarSystemSetting(params.calendarSystem, {
        language: params.language,
        systemLocale,
    });
    const appLocale = DATE_LOCALE_BY_LANGUAGE[language];
    const systemDateFormat = dateFormat === 'system' && calendarSystem === 'gregorian'
        ? normalizeSystemDateFormat(params.systemDateFormat)
        : undefined;
    const regionLocale = resolveLocaleFromSystem(systemLocale, language);
    const deviceLocale = systemDateFormat ? withShortDatePattern(regionLocale, systemDateFormat) : regionLocale;
    const followsDevice = isSystemLanguage(params.language) || isDeviceLanguage(language, systemLocale);
    const appTag = LOCALE_TAG_BY_LANGUAGE[language];
    const phoneClock = phoneUsesTwentyFourHourClock(params.systemLocale);
    const deviceClock = phoneClock ?? usesTwentyFourHourClock(deviceLocale);
    const pinned = dateFormat === 'mdy'
        ? (language === 'en' ? enUS : withShortDateOrder(appLocale, 'mdy'))
        : dateFormat === 'dmy'
            ? (language === 'en' ? enGB : withShortDateOrder(appLocale, 'dmy'))
            : undefined;
    const locale = pinned
        ? (phoneClock === undefined ? pinned : withHourCycle(pinned, phoneClock, appTag))
        : followsDevice
            ? withHourCycle(deviceLocale, deviceClock, systemLocale || appTag)
            : withHourCycle(withShortDatePattern(appLocale, shortDatePattern(deviceLocale)), deviceClock, appTag);
    const phoneShortDateTag = followsDevice && dateFormat === 'system' && calendarSystem === 'gregorian' && systemLocale
        ? systemLocale
        : undefined;
    return { locale, dateFormat, timeFormat, calendarSystem, language, phoneShortDateTag };
};

const resolvedDateFormattingCache = new Map<string, ResolvedDateFormatting>();

const resolveDateFormattingCached = (params: DateFormattingConfig): ResolvedDateFormatting => {
    const key = JSON.stringify([params.language, params.dateFormat, params.calendarSystem, params.timeFormat, params.systemLocale, params.systemDateFormat]);
    const cached = resolvedDateFormattingCache.get(key);
    if (cached) return cached;
    if (resolvedDateFormattingCache.size >= 32) resolvedDateFormattingCache.clear();
    const resolved = resolveDateFormatting(params);
    resolvedDateFormattingCache.set(key, resolved);
    return resolved;
};

export function configureDateFormatting(params: DateFormattingConfig = {}): void {
    active = resolveDateFormattingCached(params);
    activeConfig = { ...params };
    setDefaultOptions({ locale: active.locale });
}


export function getDateFormattingConfig(): Readonly<DateFormattingConfig> {
    return activeConfig;
}


const isDayFirstLocale = (locale: Locale): boolean => {
    try {
        const sample = format(new Date(2001, 10, 22), 'P', { locale });
        const dayIndex = sample.indexOf('22');
        const monthIndex = sample.indexOf('11');
        return dayIndex !== -1 && monthIndex !== -1 && dayIndex < monthIndex;
    } catch {
        return false;
    }
};


export function isActiveDateFormatDayFirst(): boolean {
    if (active.dateFormat === 'dmy') return true;
    if (active.dateFormat === 'mdy' || active.dateFormat === 'ymd') return false;
    return isDayFirstLocale(active.locale);
}


export function isLocaleDateDayFirst(systemLocale?: string | null, fallback: Language = 'en'): boolean {
    return isDayFirstLocale(resolveLocaleFromSystem(systemLocale, fallback));
}


export function getActiveLanguage(): Language {
    return active.language;
}


export function getMonthNamesForLanguage(language: Language): string[] {
    const locale = DATE_LOCALE_BY_LANGUAGE[language];
    if (!locale?.localize) return [];
    const names: string[] = [];
    for (let month = 0; month < 12; month += 1) {
        const monthIndex = month as Parameters<Locale['localize']['month']>[0];
        for (const width of ['wide', 'abbreviated'] as const) {
            names.push(locale.localize.month(monthIndex, { width }));


            names.push(locale.localize.month(monthIndex, { width, context: 'formatting' }));
        }
    }
    return names;
}


export function formatTimeAgo(date: Date, now: Date, language?: string | null): string {
    const locale = DATE_LOCALE_BY_LANGUAGE[normalizeLanguage(language)];
    const past = date.getTime() > now.getTime() ? now : date;
    return now.getTime() - past.getTime() < 60_000
        ? formatDistance(past, now, { addSuffix: true, locale })
        : formatDistanceStrict(past, now, { addSuffix: true, locale, roundingMethod: 'floor' });
}


export function safeFormatDate(
    dateStr: string | Date | undefined | null,
    formatStr: string,
    fallback: string = ''
): string {
    return formatDateWith(active, dateStr, formatStr, fallback);
}


export function formatPhoneShortDate(
    dateStr: string | Date | undefined | null,
    formatStr: string,
    fallback: string = ''
): string {
    const formatted = safeFormatDate(dateStr, formatStr, fallback);
    const date = typeof dateStr === 'string' ? safeParseDate(dateStr) : dateStr;
    if (!active.phoneShortDateTag || !date || !isValid(date)) return formatted;
    try {
        return formatted.replace(safeFormatDate(date, 'P'), new Intl.DateTimeFormat(active.phoneShortDateTag).format(date));
    } catch {
        return formatted;
    }
}


export function createDateFormatter(config: DateFormattingConfig, options?: { jalaliMonthNames?: boolean }): DateFormatter {
    const formatting = resolveDateFormattingCached(config);
    return (dateStr, formatStr, fallback = '') => formatDateWith(formatting, dateStr, formatStr, fallback, options);
}

function formatDateWith(
    formatting: ResolvedDateFormatting,
    dateStr: string | Date | undefined | null,
    formatStr: string,
    fallback: string,
    options?: { jalaliMonthNames?: boolean },
): string {
    if (!dateStr) return fallback;

    try {
        const date = typeof dateStr === 'string' ? safeParseDate(dateStr) : dateStr;
        if (!date || !isValid(date)) return fallback;
        const normalizedFormat = normalizeLocalizedFormatTokens(formatStr, formatting);
        if (formatting.calendarSystem === 'jalali' && (hasLocalizedDateToken(formatStr) || (options?.jalaliMonthNames && /M{3,}|L{3,}/.test(formatStr)))) {
            return formatJalali(date, normalizedFormat, { locale: jalaliFaIR });
        }
        return format(date, normalizedFormat, { locale: formatting.locale });
    } catch {
        return fallback;
    }
}

export function formatCalendarInputDate(
    value: string | Date | undefined | null,
    calendarSystem?: string | null
): string {
    if (!value) return '';
    const date = typeof value === 'string' ? safeParseDate(value) : value;
    if (!date || !isValid(date)) return typeof value === 'string' ? value : '';
    if (normalizeCalendarSystemSetting(calendarSystem) === 'jalali') {
        return formatJalali(date, 'yyyy-MM-dd', { locale: jalaliFaIR });
    }
    return formatStoredDate(date);
}

export function parseCalendarInputDate(
    value: string,
    calendarSystem?: string | null
): string | null {
    const normalized = String(value || '').trim().replace(/[./]/g, '-');
    if (!normalized) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;

    if (normalizeCalendarSystemSetting(calendarSystem) === 'jalali') {
        const parsed = parseJalali(normalized, 'yyyy-MM-dd', new Date());
        if (!isValid(parsed)) return null;
        return formatJalali(parsed, 'yyyy-MM-dd') === normalized
            ? formatStoredDate(parsed)
            : null;
    }

    const parsed = safeParseDate(normalized);
    if (!parsed || !isValid(parsed)) return null;
    return formatStoredDate(parsed) === normalized ? normalized : null;
}

export function startOfCalendarMonth(
    date: Date,
    calendarSystem?: string | null
): Date {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? startOfJalaliMonth(date)
        : startOfGregorianMonth(date);
}

export function endOfCalendarMonth(
    date: Date,
    calendarSystem?: string | null
): Date {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? endOfJalaliMonth(date)
        : endOfGregorianMonth(date);
}

export function addCalendarMonths(
    date: Date,
    months: number,
    calendarSystem?: string | null
): Date {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? addJalaliMonths(date, months)
        : addMonths(date, months);
}

export function getCalendarMonthIndex(
    date: Date,
    calendarSystem?: string | null
): number {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? getJalaliMonth(date)
        : date.getMonth();
}

export function getCalendarYear(
    date: Date,
    calendarSystem?: string | null
): number {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? getJalaliYear(date)
        : getGregorianYear(date);
}

export function setCalendarMonthIndex(
    date: Date,
    monthIndex: number,
    calendarSystem?: string | null
): Date {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? setJalaliMonth(date, monthIndex)
        : setGregorianMonth(date, monthIndex);
}

export function setCalendarYear(
    date: Date,
    year: number,
    calendarSystem?: string | null
): Date {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? setJalaliYear(date, year)
        : setGregorianYear(date, year);
}

export function isSameCalendarMonth(
    left: Date,
    right: Date,
    calendarSystem?: string | null
): boolean {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? getJalaliYear(left) === getJalaliYear(right) && getJalaliMonth(left) === getJalaliMonth(right)
        : isSameGregorianMonth(left, right);
}

export function getCalendarDayOfMonth(
    date: Date,
    calendarSystem?: string | null
): number {
    return normalizeCalendarSystemSetting(calendarSystem) === 'jalali'
        ? getJalaliDate(date)
        : date.getDate();
}

const shortWeekdayLabelsCache = new Map<string, string[]>();
function formatWeekdayLabels(locale: string | undefined, width: 'short' | 'narrow'): string[] {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: width });


    return Array.from({ length: 7 }, (_, day) => formatter.format(new Date(2023, 0, 1 + day)));
}


export function getShortWeekdayLabels(locale?: string): string[] {
    const cacheKey = locale ?? '';
    const cached = shortWeekdayLabelsCache.get(cacheKey);
    if (cached) return cached;

    const short = formatWeekdayLabels(locale, 'short').map((label) => label.replace(/\.+$/, ''));
    let labels = short;
    if (short.some((label) => [...label].length > 3)) {
        const truncated = short.map((label) => [...label].slice(0, 3).join(''));
        const distinct = new Set(truncated).size === truncated.length;
        labels = distinct ? truncated : formatWeekdayLabels(locale, 'narrow');
    }

    shortWeekdayLabelsCache.set(cacheKey, labels);
    return labels;
}


const ISO_INSTANT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isGregorianLeapYear(year: number): boolean {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}


function isValidCalendarDate(year: number, month: number, day: number): boolean {
    if (month < 1 || month > 12) return false;
    const max = month === 2 && isGregorianLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
    return day >= 1 && day <= max;
}


export function safeParseDate(dateStr: string | undefined | null): Date | null {
    if (!dateStr) return null;
    try {
        const instantMatch = ISO_INSTANT_PATTERN.exec(dateStr);


        if (instantMatch && isValidCalendarDate(Number(instantMatch[1]), Number(instantMatch[2]), Number(instantMatch[3]))) {
            const parsed = Date.parse(dateStr);


            if (Number.isFinite(parsed)) return new Date(parsed);
        }
        const hasTimezone = /Z$|[+-]\d{2}:?\d{2}$/.test(dateStr);
        if (!hasTimezone) {
            const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2})(?::(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?)?$/.exec(dateStr);
            if (match) {
                const year = Number(match[1]);
                const month = Number(match[2]) - 1;
                const day = Number(match[3]);


                if (!isValidCalendarDate(year, month + 1, day)) return null;
                const hour = match[4] ? Number(match[4]) : 0;
                const minute = match[5] ? Number(match[5]) : 0;
                const second = match[6] ? Number(match[6]) : 0;
                const ms = match[7] ? Number(match[7].padEnd(3, '0')) : 0;
                const localDate = year >= 0 && year <= 99
                    ? (() => {
                        const d = new Date(2000, month, day, hour, minute, second, ms);
                        d.setFullYear(year);
                        return d;
                    })()
                    : new Date(year, month, day, hour, minute, second, ms);
                return isValid(localDate) ? localDate : null;
            }
        }
        const date = parseISO(dateStr);
        return isValid(date) ? date : null;
    } catch {
        return null;
    }
}


export function hasTimeComponent(dateStr: string | undefined | null): boolean {
    if (!dateStr) return false;
    return /[T\s]\d{2}:\d{2}/.test(dateStr);
}


export function safeParseDueDate(dateStr: string | undefined | null): Date | null {
    const parsed = safeParseDate(dateStr);
    if (!parsed) return null;
    if (!hasTimeComponent(dateStr)) {
        parsed.setHours(23, 59, 59, 999);
    }
    return parsed;
}


export function isDueForReview(reviewAt: string | Date | undefined | null, now: Date = new Date()): boolean {
    if (!reviewAt) return false;
    const date = typeof reviewAt === 'string' ? safeParseDate(reviewAt) : reviewAt;
    if (!date || !isValid(date)) return false;
    return date.getTime() <= now.getTime();
}
