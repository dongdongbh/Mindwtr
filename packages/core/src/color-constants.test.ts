import { describe, expect, it } from 'vitest';
import {
    AREA_PRESET_COLORS,
    DEFAULT_AREA_COLOR,
    DEFAULT_PROJECT_COLOR,
    einkSafeColor,
    getTaskPriorityColors,
    getThemeInlineTokenColors,
    TASK_PRIORITY_COLORS,
    TASK_PRIORITY_COLORS_BY_THEME,
    themeAccentDisplayColor,
} from './color-constants';

describe('AREA_PRESET_COLORS', () => {
    it('keeps the original six swatches first and in order', () => {


        expect(AREA_PRESET_COLORS.slice(0, 6)).toEqual([
            '#3b82f6',
            '#10b981',
            '#f59e0b',
            '#ef4444',
            '#8b5cf6',
            '#ec4899',
        ]);
    });

    it('offers twelve distinct swatches', () => {
        expect(AREA_PRESET_COLORS).toHaveLength(12);
        expect(new Set(AREA_PRESET_COLORS).size).toBe(12);
    });

    it('stores every swatch as a lowercase six-digit hex', () => {
        for (const color of AREA_PRESET_COLORS) {
            expect(color).toMatch(/^#[0-9a-f]{6}$/);
        }
    });

    it('keeps the neutral default out of the pickable palette', () => {
        expect(DEFAULT_AREA_COLOR).toBe(DEFAULT_PROJECT_COLOR);
        expect(AREA_PRESET_COLORS).not.toContain(DEFAULT_AREA_COLOR);
    });
});

describe('TASK_PRIORITY_COLORS_BY_THEME', () => {
    it('stays monochrome on eink, uses themed palettes on named presets, and keeps canonical light/dark', () => {
        for (const priority of ['urgent', 'high', 'medium', 'low'] as const) {
            expect(TASK_PRIORITY_COLORS_BY_THEME.eink[priority]).toBe('#000000');
        }
        expect(TASK_PRIORITY_COLORS_BY_THEME.light).toBe(TASK_PRIORITY_COLORS);
        expect(TASK_PRIORITY_COLORS_BY_THEME.dark).toBe(TASK_PRIORITY_COLORS);
        expect(TASK_PRIORITY_COLORS_BY_THEME['catppuccin-macchiato']).toEqual({
            urgent: '#ed8796',
            high: '#f5a97f',
            medium: '#eed49f',
            low: '#8aadf4',
        });
        expect(TASK_PRIORITY_COLORS_BY_THEME.nord.urgent).toBe('#bf616a');
        expect(TASK_PRIORITY_COLORS_BY_THEME.dracula.urgent).toBe('#ff5555');
        expect(TASK_PRIORITY_COLORS_BY_THEME.sepia.urgent).toBe('#b44b3b');
        expect(TASK_PRIORITY_COLORS_BY_THEME.oled.urgent).toBe('#f87171');
    });

    it('resolves every theme through getTaskPriorityColors, defaulting unknown themes to the canonical palette', () => {
        expect(getTaskPriorityColors('eink')).toBe(TASK_PRIORITY_COLORS_BY_THEME.eink);
        expect(getTaskPriorityColors('catppuccin-macchiato')).toBe(TASK_PRIORITY_COLORS_BY_THEME['catppuccin-macchiato']);
        expect(getTaskPriorityColors('default')).toBe(TASK_PRIORITY_COLORS);
        expect(getTaskPriorityColors(null)).toBe(TASK_PRIORITY_COLORS);
        expect(getTaskPriorityColors('nonsense')).toBe(TASK_PRIORITY_COLORS);
    });
});

describe('themeAccentDisplayColor', () => {
    it('maps built-in area swatches to the active preset palette without mutating custom hexes', () => {
        expect(themeAccentDisplayColor('#ef4444', 'catppuccin-macchiato')).toBe('#ed8796');
        expect(themeAccentDisplayColor('#EF4444', 'catppuccin-macchiato')).toBe('#ed8796');
        expect(themeAccentDisplayColor('#3b82f6', 'nord')).toBe('#81a1c1');
        expect(themeAccentDisplayColor('#10b981', 'dracula')).toBe('#50fa7b');
        expect(themeAccentDisplayColor('#123456', 'catppuccin-macchiato')).toBe('#123456');
        expect(themeAccentDisplayColor('#ef4444', 'eink')).toBe('#000000');
        expect(themeAccentDisplayColor('#ef4444', 'light')).toBe('#ef4444');
        expect(themeAccentDisplayColor('#ef4444', null)).toBe('#ef4444');
    });
});

describe('getThemeInlineTokenColors', () => {
    it('returns themed context and tag colors for named presets and canonical defaults otherwise', () => {
        expect(getThemeInlineTokenColors('catppuccin-macchiato')).toEqual({ context: '#8AADF4', tag: '#C6A0F6' });
        expect(getThemeInlineTokenColors('eink')).toEqual({ context: '#000000', tag: '#000000' });
        expect(getThemeInlineTokenColors(null)).toEqual({ context: '#3B82F6', tag: '#7C3AED' });
    });
});

describe('einkSafeColor', () => {
    it('draws black on the eink preset and passes every other theme through', () => {
        expect(einkSafeColor('#3b82f6', 'eink')).toBe('#000000');
        expect(einkSafeColor('#3b82f6', 'light')).toBe('#3b82f6');
        expect(einkSafeColor('#3b82f6', 'gruvbox-dark')).toBe('#3b82f6');
        expect(einkSafeColor('#3b82f6')).toBe('#3b82f6');
        expect(einkSafeColor('#3b82f6', null)).toBe('#3b82f6');
    });

    it('keeps an 8-digit hex alpha channel so tinted surfaces stay light', () => {

        expect(einkSafeColor('#10B98120', 'eink')).toBe('#00000020');
        expect(einkSafeColor('#10B98120', 'light')).toBe('#10B98120');
    });
});
