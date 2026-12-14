import { normalizeDateFormatSetting, resolveDateWordsLocaleTag } from './date';
import { resolveI18nText } from './i18n';
import { areDueDateRemindersEnabled, areStartDateRemindersEnabled, areTaskRemindersEnabled,
    getDigestSchedule, isWeeklyReviewReminderEnabled } from './schedule-utils';
import type { AppSettings } from './types';

export const NOTIFICATION_SETTING_FIELDS = [
    'notificationsEnabled', 'startDateNotificationsEnabled', 'dueDateNotificationsEnabled',
    'weeklyReviewEnabled', 'dailyDigestMorningEnabled', 'dailyDigestEveningEnabled',
    'weeklyReviewDay', 'weeklyReviewTime', 'dailyDigestMorningTime', 'dailyDigestEveningTime',
    'taskReminderDefault', 'dateOnlyStartReminderTime', 'dateOnlyDueReminderTime',
] as const;
export type NotificationSettingField = typeof NOTIFICATION_SETTING_FIELDS[number];
type ToggleField = Exclude<NotificationSettingField, 'weeklyReviewDay' | 'weeklyReviewTime'
    | 'dailyDigestMorningTime' | 'dailyDigestEveningTime' | 'taskReminderDefault' | 'dateOnlyStartReminderTime' | 'dateOnlyDueReminderTime'>;
type TimeField = 'weeklyReviewTime' | 'dailyDigestMorningTime' | 'dailyDigestEveningTime' | 'dateOnlyStartReminderTime' | 'dateOnlyDueReminderTime';
export type NotificationSettingEdit = { type: ToggleField; value: boolean }
    | { type: TimeField; value: string } | { type: 'weeklyReviewDay'; value: number }
    | { type: 'taskReminderDefault'; value: 'send' | 'skip' };
export type NotificationSettingJson = null | boolean | number | string
    | NotificationSettingJson[] | { [name: string]: NotificationSettingJson };
export type NotificationSettingWitness = { present: boolean; value: NotificationSettingJson };

const record = (value: unknown): value is Record<string, unknown> => value !== null
    && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value: Record<string, unknown>, names: string[]) => Object.keys(value).length === names.length
    && names.every((name) => Object.prototype.hasOwnProperty.call(value, name));

export function isNotificationSettingEdit(value: unknown): value is NotificationSettingEdit {
    if (!record(value) || !exact(value, ['type', 'value'])
        || !NOTIFICATION_SETTING_FIELDS.includes(value.type as NotificationSettingField)) return false;
    if (value.type === 'weeklyReviewDay') return Number.isInteger(value.value)
        && typeof value.value === 'number' && value.value >= 0 && value.value <= 6;
    if (value.type === 'taskReminderDefault') return value.value === 'send' || value.value === 'skip';
    if (value.type === 'dateOnlyStartReminderTime' || value.type === 'dateOnlyDueReminderTime')
        return typeof value.value === 'string' && (value.value === '' || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.value));
    if (['weeklyReviewTime', 'dailyDigestMorningTime', 'dailyDigestEveningTime'].includes(value.type as string))
        return typeof value.value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.value);
    return typeof value.value === 'boolean';
}


export function readNotificationSettingWitness(input: unknown): NotificationSettingWitness | null {
    if (!record(input) || !exact(input, ['present', 'value']) || typeof input.present !== 'boolean'
        || !input.present && input.value !== null) return null;
    let nodes = 0;
    const jsonValue = (value: unknown, depth: number): value is NotificationSettingJson => {
        if (++nodes > 256 || depth > 16) return false;
        if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
        if (typeof value === 'number') return Number.isFinite(value);
        if (Array.isArray(value)) return value.length <= 256 && Array.from(value).every((entry) => jsonValue(entry, depth + 1));
        return record(value) && Object.keys(value).length <= 256
            && Object.values(value).every((entry) => jsonValue(entry, depth + 1));
    };
    if (!jsonValue(input.value, 0)) return null;

    if (JSON.stringify(input.value).length > 1024) return null;
    const canonical = (value: NotificationSettingJson): NotificationSettingJson => Array.isArray(value)
        ? value.map(canonical) : record(value)
            ? Object.fromEntries(Object.keys(value).sort().map((name) => [name, canonical(value[name] as NotificationSettingJson)]))
            : value;
    return { present: input.present, value: canonical(input.value) };
}

export function notificationSettingWitness(settings: AppSettings, field: NotificationSettingField): NotificationSettingWitness | null {
    const present = Object.prototype.hasOwnProperty.call(settings, field) && settings[field] !== undefined;
    return readNotificationSettingWitness({ present, value: present ? settings[field] : null });
}

type Toggle = { label: string; description: string; value: boolean; disabled: boolean; edit: NotificationSettingEdit };
type Time = { offLabel?: string; description?: string; label: string; value: string; disabled: boolean };
export type NotificationSettingsModel = {
    title: string;
    task: { master: Toggle; start: Toggle; due: Toggle;
        dateOnlyStartTime: Time; dateOnlyDueTime: Time;
        default: { label: string; description: string; value: 'send' | 'skip'; valueLabel: string; disabled: false;
            options: { value: 'send' | 'skip'; label: string; selected: boolean; edit: NotificationSettingEdit }[] } };
    weekly: { enabled: Toggle; time: Time; day: { label: string; value: number; valueLabel: string; disabled: boolean;
        options: { value: number; label: string; selected: boolean; edit: NotificationSettingEdit }[] } };
    digest: { title: string; description: string; morning: { enabled: Toggle; time: Time }; evening: { enabled: Toggle; time: Time } };
    text: { cancel: string; done: string };
};


export function buildNotificationSettingsModel(input: { settings: AppSettings; language: string; systemLocale: string | null;
    t: (name: string) => string }): NotificationSettingsModel {
    const { settings, language, systemLocale, t } = input;
    const tr = (name: string) => resolveI18nText(t, name);

    const digest = getDigestSchedule({ ...settings,
        weeklyReviewTime: typeof settings.weeklyReviewTime === 'string' ? settings.weeklyReviewTime : undefined,
        dailyDigestMorningTime: typeof settings.dailyDigestMorningTime === 'string' ? settings.dailyDigestMorningTime : undefined,
        dailyDigestEveningTime: typeof settings.dailyDigestEveningTime === 'string' ? settings.dailyDigestEveningTime : undefined });
    const master = areTaskRemindersEnabled(settings);
    const weekly = isWeeklyReviewReminderEnabled(settings);
    const toggle = (type: ToggleField, label: string, description: string, value: boolean, disabled = false): Toggle =>
        ({ label: tr(label), description: tr(description), value, disabled, edit: { type, value: !value } });
    const time = (label: string, hour: number, minute: number, enabled: boolean): Time => ({ label: tr(label),
        value: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, disabled: !enabled });
    const locale = resolveDateWordsLocaleTag({ language, dateFormat: normalizeDateFormatSetting(settings.dateFormat),
        calendarSystem: settings.calendarSystem, systemLocale });

    const days = Array.from({ length: 7 }, (_, day) => ({ value: day,
        label: new Date(2024, 0, 7 + day).toLocaleDateString(locale, { weekday: 'long' }),
        selected: day === digest.weekly.day, edit: { type: 'weeklyReviewDay' as const, value: day } }));
    const morningTime = time('settings.dailyDigestMorningTime', digest.morning.hour, digest.morning.minute, digest.morning.enabled);
    const eveningTime = time('settings.dailyDigestEveningTime', digest.evening.hour, digest.evening.minute, digest.evening.enabled);
    const taskReminderDefault = settings.taskReminderDefault === 'skip' ? 'skip' : 'send';
    const dateOnly = (type: 'dateOnlyStartReminderTime' | 'dateOnlyDueReminderTime', label: string, enabled: boolean): Time => {
        const raw = settings[type];
        const value = typeof raw === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw) ? raw : '';
        const offLabel = tr('settings.dateOnlyReminderOff');
        return { label: tr(label), value, disabled: !enabled, offLabel,
            description: `${value || offLabel} · ${tr('settings.dateOnlyRemindersDesc')}` };
    };
    return {
        title: tr('settings.notifications'),
        task: {
            master: toggle('notificationsEnabled', 'settings.notificationsEnable', 'settings.notificationsDesc', master),
            start: toggle('startDateNotificationsEnabled', 'settings.startDateNotifications', 'settings.startDateNotificationsDesc',
                areStartDateRemindersEnabled(settings), !master),
            due: toggle('dueDateNotificationsEnabled', 'settings.dueDateNotifications', 'settings.dueDateNotificationsDesc',
                areDueDateRemindersEnabled(settings), !master),
            dateOnlyStartTime: dateOnly('dateOnlyStartReminderTime', 'settings.dateOnlyStartReminders', areStartDateRemindersEnabled(settings)),
            dateOnlyDueTime: dateOnly('dateOnlyDueReminderTime', 'settings.dateOnlyDueReminders', areDueDateRemindersEnabled(settings)),
            default: {
                label: tr('settings.taskReminderDefault'), description: tr('settings.taskReminderDefaultDesc'),
                value: taskReminderDefault,
                valueLabel: tr(taskReminderDefault === 'skip' ? 'settings.taskReminderDefaultSkip' : 'settings.taskReminderDefaultSend'),
                disabled: false,
                options: (['send', 'skip'] as const).map((value) => ({ value,
                    label: tr(value === 'skip' ? 'settings.taskReminderDefaultSkip' : 'settings.taskReminderDefaultSend'),
                    selected: value === taskReminderDefault, edit: { type: 'taskReminderDefault', value },
                })),
            },
        },
        weekly: { enabled: toggle('weeklyReviewEnabled', 'settings.weeklyReview', 'settings.weeklyReviewDesc', weekly),
            day: { label: tr('settings.weeklyReviewDay'), value: digest.weekly.day, valueLabel: days[digest.weekly.day].label,
                disabled: !weekly, options: days },
            time: time('settings.weeklyReviewTime', digest.weekly.hour, digest.weekly.minute, weekly) },
        digest: { title: tr('settings.dailyDigest'), description: tr('settings.dailyDigestDesc'),
            morning: { enabled: { label: tr('settings.dailyDigestMorning'), description: `${morningTime.label}: ${morningTime.value}`,
                value: digest.morning.enabled, disabled: false, edit: { type: 'dailyDigestMorningEnabled', value: !digest.morning.enabled } },
            time: morningTime },
            evening: { enabled: { label: tr('settings.dailyDigestEvening'), description: `${eveningTime.label}: ${eveningTime.value}`,
                value: digest.evening.enabled, disabled: false, edit: { type: 'dailyDigestEveningEnabled', value: !digest.evening.enabled } },
            time: eveningTime } },
        text: { cancel: tr('common.cancel'), done: tr('common.done') },
    };
}
