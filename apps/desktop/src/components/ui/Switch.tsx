import { forwardRef, type ButtonHTMLAttributes } from 'react';

import { cn } from '../../lib/utils';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role'> {
    checked: boolean;
    onCheckedChange?: (checked: boolean) => void;
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
    {
        checked,
        onCheckedChange,
        onClick,
        className,
        disabled,
        type = 'button',
        ...props
    },
    ref,
) {
    return (
        <button
            {...props}
            ref={ref}
            type={type}
            role="switch"
            aria-checked={checked}
            disabled={disabled}
            onClick={(event) => {
                onClick?.(event);
                if (!event.defaultPrevented) onCheckedChange?.(!checked);
            }}
            className={cn(
                'relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-[120ms]',
                'after:absolute after:inset-x-0 after:-inset-y-[11px] after:content-[\'\']',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
                'active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',


                checked ? 'border-primary bg-primary' : 'border-border bg-muted',
                className,
            )}
        >
            <span
                aria-hidden="true"
                className={cn(
                    'pointer-events-none inline-block h-[14px] w-[14px] rounded-full shadow-sm transition-transform duration-[120ms] motion-reduce:transition-none',
                    checked
                        ? 'translate-x-[15px] bg-primary-foreground'
                        : 'translate-x-[1px] bg-foreground',
                )}
            />
        </button>
    );
});
