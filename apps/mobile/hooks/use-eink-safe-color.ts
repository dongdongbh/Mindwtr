import { einkSafeColor } from '@mindwtr/core';
import type { ThemeContextType } from '../contexts/theme-context';
import { useOptionalTheme } from './use-optional-theme';

type ResolvableTheme = Pick<ThemeContextType, 'themePreset'>;

export type EinkSafeColorFn = (color: string) => string;

export function resolveEinkSafeColor(theme?: ResolvableTheme | null): EinkSafeColorFn {
    const themePreset = theme?.themePreset;
    return (color: string) => einkSafeColor(color, themePreset);
}

export function useEinkSafeColor(): EinkSafeColorFn {
    return resolveEinkSafeColor(useOptionalTheme());
}

export function useThemePreset(): string | undefined {
    return useOptionalTheme()?.themePreset;
}
