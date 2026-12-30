import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

export type ButtonVariant =
    | 'primary'
    | 'secondary'
    | 'ghost'
    | 'outline'
    | 'destructive'
    | 'destructive-ghost';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    fullWidth?: boolean;
    leadingIcon?: ReactNode;
    trailingIcon?: ReactNode;
}

const baseStyles =
    'native-control inline-flex items-center justify-center gap-1.5 font-medium transition-[background-color,border-color,color,box-shadow,transform] ' +
    'disabled:opacity-50 disabled:cursor-not-allowed disabled:pointer-events-none ' +
    'motion-reduce:transition-none whitespace-nowrap';

const variantStyles: Record<ButtonVariant, string> = {
    primary: 'native-control--primary bg-primary text-primary-foreground hover:bg-primary/90',
    secondary: 'native-control--outline bg-muted text-foreground hover:bg-muted/80',
    ghost: 'text-foreground hover:bg-accent hover:text-accent-foreground',
    outline: 'native-control--outline bg-card text-foreground hover:bg-accent hover:text-accent-foreground',
    destructive: 'native-control--primary bg-destructive text-destructive-foreground hover:bg-destructive/90',
    'destructive-ghost': 'text-destructive hover:bg-destructive/10',
};

const sizeStyles: Record<ButtonSize, string> = {
    xs: 'native-control--xs px-2 text-xs',
    sm: 'native-control--sm px-2.5 text-xs',
    md: 'native-control--md px-3 text-sm',
    lg: 'native-control--lg px-4 text-sm',
    icon: 'native-control--icon p-0',
    'icon-sm': 'native-control--icon-sm p-0',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
    {
        className,
        variant = 'primary',
        size = 'md',
        loading = false,
        fullWidth = false,
        leadingIcon,
        trailingIcon,
        children,
        disabled,
        type = 'button',
        ...props
    },
    ref,
) {
    return (
        <button
            ref={ref}
            type={type}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            className={cn(
                baseStyles,
                variantStyles[variant],
                sizeStyles[size],
                fullWidth && 'w-full',
                className,
            )}
            {...props}
        >
            {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
                leadingIcon
            )}
            {children}
            {!loading && trailingIcon}
        </button>
    );
});
