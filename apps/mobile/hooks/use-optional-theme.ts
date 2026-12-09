import { useTheme, type ThemeContextType } from '../contexts/theme-context';
import { useThemeColors, type ThemeColors } from './use-theme-colors';

export function useOptionalTheme(): ThemeContextType | undefined {
    try {
        return useTheme();
    } catch {
        return undefined;
    }
}

export function useOptionalThemeColors(): Partial<ThemeColors> | undefined {
    try {
        return useThemeColors();
    } catch {
        return undefined;
    }
}
