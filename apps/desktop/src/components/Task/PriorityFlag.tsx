import { Flag } from 'lucide-react';
import { getTaskPriorityColors, resolveThemeStatusPreset, useTaskStore, type AppTheme, type TaskPriority } from '@mindwtr/core';

import { cn } from '../../lib/utils';


export function PriorityFlag({ priority, className }: { priority: TaskPriority; className?: string }) {
    const theme = useTaskStore((state) => state.settings?.theme);
    const scheme = typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    const preset = resolveThemeStatusPreset((theme ?? 'system') as AppTheme, scheme);
    return (
        <Flag
            aria-hidden
            data-priority-flag={priority}
            className={cn('h-3 w-3 shrink-0', className)}
            color={getTaskPriorityColors(preset)[priority]}
        />
    );
}
