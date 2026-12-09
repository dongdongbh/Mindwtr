import { useThemeColors, type ThemeColors } from './use-theme-colors';

export function useOptionalThemeColors(): Partial<ThemeColors> | undefined {
    try {
        return useThemeColors();
    } catch {
        return undefined;
    }
}
