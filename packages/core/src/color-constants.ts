import type { ThemeStatusPreset } from './theme-scheme';
import type { TaskPriority } from './types';
export const DEFAULT_PROJECT_COLOR = '#94a3b8';
export const DEFAULT_AREA_COLOR = DEFAULT_PROJECT_COLOR;
export const isValidProjectColorOverride = (value: unknown): value is string | null | undefined =>
    value == null || typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);


export const AREA_PRESET_COLORS = [
    '#3b82f6',
    '#10b981',
    '#f59e0b',
    '#ef4444',
    '#8b5cf6',
    '#ec4899',
    '#f97316',
    '#14b8a6',
    '#06b6d4',
    '#6366f1',
    '#f43f5e',
    '#64748b',
] as const;


export const TASK_PRIORITY_COLORS: Readonly<Record<TaskPriority, string>> = {
    urgent: '#dc2626',
    high: '#f97316',
    medium: '#ca8a04',
    low: '#3b82f6',
};

const EINK_TASK_PRIORITY_COLORS: Readonly<Record<TaskPriority, string>> = {
    urgent: '#000000',
    high: '#000000',
    medium: '#000000',
    low: '#000000',
};

export const TASK_PRIORITY_COLORS_BY_THEME: Readonly<Record<ThemeStatusPreset | 'light' | 'dark', Readonly<Record<TaskPriority, string>>>> = {
    light: TASK_PRIORITY_COLORS,
    dark: TASK_PRIORITY_COLORS,
    eink: EINK_TASK_PRIORITY_COLORS,
    nord: { urgent: '#bf616a', high: '#d08770', medium: '#ebcb8b', low: '#81a1c1' },
    sepia: { urgent: '#b44b3b', high: '#b8642c', medium: '#b5813c', low: '#2e8cb8' },
    oled: { urgent: '#f87171', high: '#fb923c', medium: '#fbbf24', low: '#60a5fa' },
    'catppuccin-macchiato': { urgent: '#ed8796', high: '#f5a97f', medium: '#eed49f', low: '#8aadf4' },
    dracula: { urgent: '#ff5555', high: '#ffb86c', medium: '#f1fa8c', low: '#8be9fd' },
    'gruvbox-light': { urgent: '#9d0006', high: '#af3a03', medium: '#b57614', low: '#076678' },
    'gruvbox-dark': { urgent: '#fb4934', high: '#fe8019', medium: '#fabd2f', low: '#83a598' },
};

export function getTaskPriorityColors(themePreset?: string | null): Readonly<Record<TaskPriority, string>> {
    if (!themePreset || themePreset === 'default') return TASK_PRIORITY_COLORS;
    return TASK_PRIORITY_COLORS_BY_THEME[themePreset as ThemeStatusPreset | 'light' | 'dark'] ?? TASK_PRIORITY_COLORS;
}

const AREA_PRESET_DISPLAY_MAP_BY_THEME: Partial<Record<ThemeStatusPreset, Readonly<Record<string, string>>>> = {
    'catppuccin-macchiato': {
        '#3b82f6': '#8aadf4',
        '#10b981': '#a6da95',
        '#f59e0b': '#eed49f',
        '#ef4444': '#ed8796',
        '#8b5cf6': '#c6a0f6',
        '#ec4899': '#f5bde6',
        '#f97316': '#f5a97f',
        '#14b8a6': '#8bd5ca',
        '#06b6d4': '#91d7e3',
        '#6366f1': '#b7bdf8',
        '#f43f5e': '#ee99a0',
        '#64748b': '#939ab7',
    },
    nord: {
        '#3b82f6': '#81a1c1',
        '#10b981': '#a3be8c',
        '#f59e0b': '#ebcb8b',
        '#ef4444': '#bf616a',
        '#8b5cf6': '#b48ead',
        '#ec4899': '#b48ead',
        '#f97316': '#d08770',
        '#14b8a6': '#8fbcbb',
        '#06b6d4': '#88c0d0',
        '#6366f1': '#5e81ac',
        '#f43f5e': '#bf616a',
        '#64748b': '#7b88a1',
    },
    dracula: {
        '#3b82f6': '#8be9fd',
        '#10b981': '#50fa7b',
        '#f59e0b': '#f1fa8c',
        '#ef4444': '#ff5555',
        '#8b5cf6': '#bd93f9',
        '#ec4899': '#ff79c6',
        '#f97316': '#ffb86c',
        '#14b8a6': '#8be9fd',
        '#06b6d4': '#a4ffff',
        '#6366f1': '#6272a4',
        '#f43f5e': '#ff6e6e',
        '#64748b': '#adb5cb',
    },
    'gruvbox-dark': {
        '#3b82f6': '#83a598',
        '#10b981': '#b8bb26',
        '#f59e0b': '#fabd2f',
        '#ef4444': '#fb4934',
        '#8b5cf6': '#d3869b',
        '#ec4899': '#d3869b',
        '#f97316': '#fe8019',
        '#14b8a6': '#8ec07c',
        '#06b6d4': '#689d6a',
        '#6366f1': '#458588',
        '#f43f5e': '#cc241d',
        '#64748b': '#a89984',
    },
    'gruvbox-light': {
        '#3b82f6': '#076678',
        '#10b981': '#79740e',
        '#f59e0b': '#b57614',
        '#ef4444': '#9d0006',
        '#8b5cf6': '#8f3f71',
        '#ec4899': '#b16286',
        '#f97316': '#af3a03',
        '#14b8a6': '#427b58',
        '#06b6d4': '#458588',
        '#6366f1': '#076678',
        '#f43f5e': '#cc241d',
        '#64748b': '#665c54',
    },
    sepia: {
        '#3b82f6': '#2e8cb8',
        '#10b981': '#509550',
        '#f59e0b': '#b5813c',
        '#ef4444': '#b44b3b',
        '#8b5cf6': '#8c5eba',
        '#ec4899': '#a45a78',
        '#f97316': '#b8642c',
        '#14b8a6': '#3e7f77',
        '#06b6d4': '#2e8cb8',
        '#6366f1': '#6a63a8',
        '#f43f5e': '#b44b3b',
        '#64748b': '#7a5c3e',
    },
};

export function themeAccentDisplayColor(color: string, themePreset?: string | null): string {
    if (!color || !themePreset || themePreset === 'default' || themePreset === 'light' || themePreset === 'dark') {
        return color;
    }
    if (themePreset === 'eink') {
        return einkSafeColor(color, themePreset);
    }
    const map = AREA_PRESET_DISPLAY_MAP_BY_THEME[themePreset as ThemeStatusPreset];
    if (!map) return color;
    return map[color.trim().toLowerCase()] ?? color;
}

const DEFAULT_INLINE_TOKEN_COLORS: Readonly<{ context: string; tag: string }> = {
    context: '#3B82F6',
    tag: '#7C3AED',
};

const INLINE_TOKEN_COLORS_BY_THEME: Readonly<Record<ThemeStatusPreset, Readonly<{ context: string; tag: string }>>> = {
    eink: { context: '#000000', tag: '#000000' },
    'catppuccin-macchiato': { context: '#8AADF4', tag: '#C6A0F6' },
    nord: { context: '#88C0D0', tag: '#B48EAD' },
    dracula: { context: '#8BE9FD', tag: '#BD93F9' },
    'gruvbox-dark': { context: '#83A598', tag: '#D3869B' },
    'gruvbox-light': { context: '#076678', tag: '#8F3F71' },
    sepia: { context: '#2E8CB8', tag: '#8C5EBA' },
    oled: { context: '#60A5FA', tag: '#A78BFA' },
};

export function getThemeInlineTokenColors(themePreset?: string | null): Readonly<{ context: string; tag: string }> {
    if (!themePreset || themePreset === 'default' || themePreset === 'light' || themePreset === 'dark') {
        return DEFAULT_INLINE_TOKEN_COLORS;
    }
    return INLINE_TOKEN_COLORS_BY_THEME[themePreset as ThemeStatusPreset] ?? DEFAULT_INLINE_TOKEN_COLORS;
}

const isEinkPreset = (themePreset?: string | null): boolean => themePreset === 'eink';

export const einkSafeColor = (color: string, themePreset?: string | null): string => {
    if (!isEinkPreset(themePreset)) return color;
    return /^#[0-9a-f]{8}$/i.test(color) ? `#000000${color.slice(7)}` : '#000000';
};
