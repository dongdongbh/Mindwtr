import type { TaskStatus } from '@mindwtr/core';


export const STATUS_PILL_CLASSES: Record<TaskStatus, string> = {
    inbox: 'bg-[hsl(var(--status-inbox)/0.14)] text-status-inbox',
    next: 'bg-[hsl(var(--status-next)/0.14)] text-status-next',
    waiting: 'bg-[hsl(var(--status-waiting)/0.14)] text-status-waiting',
    someday: 'bg-[hsl(var(--status-someday)/0.14)] text-status-someday',
    reference: 'bg-[hsl(var(--status-reference)/0.14)] text-status-reference',
    done: 'bg-[hsl(var(--status-done)/0.14)] text-status-done',
    archived: 'bg-[hsl(var(--status-archived)/0.14)] text-status-archived',
};

export const STATUS_PILL_ACTIVE_CLASSES: Record<TaskStatus, string> = {
    inbox: 'border-[hsl(var(--status-inbox))] bg-[hsl(var(--status-inbox)/0.12)] text-status-inbox',
    next: 'border-[hsl(var(--status-next))] bg-[hsl(var(--status-next)/0.12)] text-status-next',
    waiting: 'border-[hsl(var(--status-waiting))] bg-[hsl(var(--status-waiting)/0.12)] text-status-waiting',
    someday: 'border-[hsl(var(--status-someday))] bg-[hsl(var(--status-someday)/0.12)] text-status-someday',
    reference: 'border-[hsl(var(--status-reference))] bg-[hsl(var(--status-reference)/0.12)] text-status-reference',
    done: 'border-[hsl(var(--status-done))] bg-[hsl(var(--status-done)/0.12)] text-status-done',
    archived: 'border-[hsl(var(--status-archived))] bg-[hsl(var(--status-archived)/0.12)] text-status-archived',
};
