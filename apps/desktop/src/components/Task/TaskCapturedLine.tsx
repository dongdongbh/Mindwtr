import { formatTaskCapturedDisplay, safeFormatDate } from '@mindwtr/core';
import { cn } from '../../lib/utils';

type TaskCapturedLineProps = {
    createdAt: string | undefined;
    language: string;
    t: (key: string) => string;
    className?: string;
};

export function TaskCapturedLine({ createdAt, language, t, className }: TaskCapturedLineProps) {
    const captured = formatTaskCapturedDisplay({ createdAt, now: new Date(), language, formatDate: safeFormatDate, t });
    if (!captured) return null;
    return (
        <p className={cn('text-xs text-muted-foreground', className)} title={captured.exactLabel}>
            {captured.label}
        </p>
    );
}
