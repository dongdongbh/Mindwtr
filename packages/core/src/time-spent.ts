import { formatI18nTemplate } from './i18n';
import { en } from './i18n/locales/en';



export const TIME_SPENT_MAX_MINUTES = 100_000;


export function normalizeTimeSpentMinutes(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    const rounded = Math.round(value);
    if (rounded <= 0) return undefined;
    return Math.min(rounded, TIME_SPENT_MAX_MINUTES);
}


type Translate = (key: string) => string;

export const translateUnit = (key: string, t?: Translate): string => {
    const translated = t?.(key);
    return translated && translated !== key ? translated : en[key] ?? key;
};

export function formatDurationLabel(minutes: number, t?: Translate): string {
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    if (hours <= 0) return formatI18nTemplate(translateUnit('units.minutesShort', t), { minutes });
    if (remainder === 0) return formatI18nTemplate(translateUnit('units.hoursShort', t), { hours });
    return formatI18nTemplate(translateUnit('units.hoursMinutesShort', t), { hours, minutes: remainder });
}

export function formatTimeSpentLabel(value: unknown, t?: Translate): string | null {
    const minutes = normalizeTimeSpentMinutes(value);
    return minutes === undefined ? null : formatDurationLabel(minutes, t);
}


export function addTimeSpentMinutes(current: unknown, addMinutes: number): number | undefined {
    const base = normalizeTimeSpentMinutes(current) ?? 0;
    const add = normalizeTimeSpentMinutes(addMinutes) ?? 0;
    return normalizeTimeSpentMinutes(base + add);
}
