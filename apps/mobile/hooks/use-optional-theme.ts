import { useTheme, type ThemeContextType } from '../contexts/theme-context';

export function useOptionalTheme(): ThemeContextType | undefined {
    try {
        return useTheme();
    } catch {
        return undefined;
    }
}
