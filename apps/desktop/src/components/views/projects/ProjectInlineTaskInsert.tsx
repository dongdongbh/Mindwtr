import { useState, type FormEvent } from 'react';
import type { Area, Project } from '@mindwtr/core';
import { TaskInput } from '../../Task/TaskInput';

type ProjectInlineTaskInsertProps = {
    label: string;
    placeholder: string;
    projects: Project[];
    areas: Area[];
    contexts: readonly string[];
    onSubmit: (text: string) => Promise<boolean>;
    onClose: () => void;
    onDismiss: () => void;
};

export function ProjectInlineTaskInsert({
    label,
    placeholder,
    projects,
    areas,
    contexts,
    onSubmit,
    onClose,
    onDismiss,
}: ProjectInlineTaskInsertProps) {
    const [value, setValue] = useState('');
    const [saving, setSaving] = useState(false);

    const handleSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (saving || !value.trim()) return;
        setSaving(true);
        const saved = await onSubmit(value);
        setSaving(false);
        if (saved) setValue('');
    };

    return (
        <form
            data-inline-task-insert
            onSubmit={handleSubmit}
            onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                if (!value.trim() && !saving) onDismiss();
            }}
            className="px-1 py-1"
        >
            <TaskInput
                autoFocus
                value={value}
                onChange={setValue}
                projects={projects}
                areas={areas}
                contexts={contexts}
                ariaLabel={label}
                placeholder={placeholder}
                onKeyDown={(event) => {
                    if (event.key !== 'Escape' || event.defaultPrevented) return;
                    event.preventDefault();
                    event.stopPropagation();
                    onClose();
                }}
                className="w-full rounded-md border border-primary/60 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
        </form>
    );
}
