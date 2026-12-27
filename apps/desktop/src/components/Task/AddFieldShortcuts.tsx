import { Fragment, useEffect, useState, type RefObject } from 'react';

import { isMacRuntime, isTauriRuntime } from '../../lib/runtime';
import { cn } from '../../lib/utils';

const WIDE_WITH_POINTER = '(min-width: 640px) and (any-pointer: fine)';

const watchesWindow = () => !isTauriRuntime() && typeof window.matchMedia === 'function';

const KEY_NAMES = {
    enter: { mac: 'Enter', other: 'Enter' },
    shiftEnter: { mac: '⇧Enter', other: 'Shift+Enter' },
    primaryEnter: { mac: '⌘Enter', other: 'Ctrl+Enter' },
} as const;

type AddFieldShortcutsProps = {
    id: string;
    inputRef: RefObject<HTMLInputElement | null>;
    shortcuts: ReadonlyArray<{ keys: keyof typeof KEY_NAMES; label: string }>;
    className?: string;
};

export function AddFieldShortcuts({ id, inputRef, shortcuts, className }: AddFieldShortcutsProps) {
    const [fits, setFits] = useState(() => !watchesWindow() || window.matchMedia(WIDE_WITH_POINTER).matches);
    const [focused, setFocused] = useState(false);

    useEffect(() => {
        if (!watchesWindow()) return;
        const query = window.matchMedia(WIDE_WITH_POINTER);
        const update = () => setFits(query.matches);
        query.addEventListener('change', update);
        return () => query.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        const update = () => setFocused(document.activeElement === input);
        const hide = () => setFocused(false);
        update();
        input.addEventListener('focus', update);
        input.addEventListener('blur', hide);
        return () => {
            input.removeEventListener('focus', update);
            input.removeEventListener('blur', hide);
        };
    }, [inputRef]);

    if (!fits) return null;
    const platform = isMacRuntime() ? 'mac' : 'other';
    return (
        <span
            id={id}
            data-testid="add-field-shortcuts"
            className={cn('text-xs text-muted-foreground', !focused && 'invisible', className)}
        >
            {shortcuts.map(({ keys, label }, index) => (
                <Fragment key={keys}>
                    {index > 0 && ' · '}
                    <span className="whitespace-nowrap">
                        <kbd className="font-sans font-medium text-foreground/80">{KEY_NAMES[keys][platform]}</kbd> {label}
                    </span>
                </Fragment>
            ))}
        </span>
    );
}
