import { formatTimeAgo, safeParseDate, type DateFormatter } from './date';
import { formatI18nTemplate, tFallback, type TranslateFn } from './i18n';

export type TaskCapturedDisplay = {
    label: string;
    exactLabel: string;
};

export function formatTaskCapturedDisplay(input: {
    createdAt: string | undefined | null;
    now: Date;
    language: string | undefined | null;
    formatDate: DateFormatter;
    t: TranslateFn;
}): TaskCapturedDisplay | null {
    const created = safeParseDate(input.createdAt);
    if (!created) return null;
    return {
        label: formatI18nTemplate(tFallback(input.t, 'task.capturedAgo', 'Captured {{time}}'), { time: formatTimeAgo(created, input.now, input.language) }),
        exactLabel: input.formatDate(created, 'Pp'),
    };
}
