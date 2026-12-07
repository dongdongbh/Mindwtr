import { describe, expect, it } from 'vitest';
import { en } from '../../../../packages/core/src/i18n/locales/en';
import { zhHans } from '../../../../packages/core/src/i18n/locales/zh-Hans';
import {
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
    GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
    GLOBAL_QUICK_ADD_SHORTCUT_DISABLED,
    GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
    formatGlobalQuickAddShortcutForDisplay,
    globalQuickAddShortcutForDiagnostics,
    getDefaultGlobalQuickAddShortcut,
    getGlobalQuickAddShortcutOptions,
    isPresetGlobalQuickAddShortcut,
    isValidGlobalQuickAddShortcut,
    matchesGlobalQuickAddShortcut,
    normalizeGlobalQuickAddShortcut,
    recordGlobalQuickAddShortcut,
    resolveGlobalQuickAddApplyOutcome,
} from './global-quick-add-shortcut';

const translateEnglish = (key: string) => en[key] ?? key;
const translateChinese = (key: string) => zhHans[key] ?? key;

describe('global quick add shortcut', () => {
    it('normalizes unknown values to default', () => {
        expect(normalizeGlobalQuickAddShortcut(undefined)).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT);
        expect(normalizeGlobalQuickAddShortcut('bad-value')).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT);
        expect(normalizeGlobalQuickAddShortcut(GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N)).toBe(
            GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N
        );
        expect(normalizeGlobalQuickAddShortcut(undefined, { isWindows: true })).toBe(
            GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
        );
        expect(normalizeGlobalQuickAddShortcut(undefined, { isFlatpak: true })).toBe(
            GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
        );
    });

    it('matches supported shortcut combinations', () => {
        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyM', ctrlKey: true, altKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyN', ctrlKey: true, altKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyQ', ctrlKey: true, altKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyA', metaKey: true, shiftKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_LEGACY
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyM', ctrlKey: true, altKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
            )
        ).toBe(false);
    });

    it('matches layout-produced ASCII letters on non-QWERTY layouts and falls back to physical code for non-Latin or Option keys', () => {
        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyQ', key: 'A', ctrlKey: true, shiftKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_LEGACY
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyA', key: 'Q', ctrlKey: true, shiftKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_LEGACY
            )
        ).toBe(false);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyA', key: 'å', ctrlKey: true, altKey: true }),
                'Control+Alt+A'
            )
        ).toBe(true);

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyM', key: 'ь', ctrlKey: true, altKey: true }),
                GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT
            )
        ).toBe(true);
    });

    it('uses platform-aware defaults and labels for options', () => {
        const macLabels = getGlobalQuickAddShortcutOptions(translateEnglish, { isMac: true }).map((option) => option.label);
        const nonMacLabels = getGlobalQuickAddShortcutOptions(translateEnglish, { isMac: false }).map((option) => option.label);
        const windowsLabels = getGlobalQuickAddShortcutOptions(translateEnglish, { isWindows: true }).map((option) => option.label);
        const flatpakLabels = getGlobalQuickAddShortcutOptions(translateEnglish, { isFlatpak: true }).map((option) => option.label);

        expect(macLabels).toContain('Ctrl+Option+M (recommended)');
        expect(macLabels).toContain('Cmd+Shift+A (legacy)');
        expect(nonMacLabels).toContain('Ctrl+Alt+M (recommended)');
        expect(windowsLabels).toContain('Ctrl+Alt+M (recommended)');
        expect(windowsLabels).toContain('Ctrl+Shift+A (legacy)');
        expect(windowsLabels).toContain('Disabled (default)');
        expect(flatpakLabels).toContain('Disabled (Flatpak default)');
    });

    it('localizes platform option labels using the current translation dictionary', () => {
        expect(getGlobalQuickAddShortcutOptions(translateChinese, { isWindows: true }).map((option) => option.label)).toEqual([
            'Ctrl+Alt+M（推荐）',
            'Ctrl+Alt+N',
            'Ctrl+Alt+Q',
            'Ctrl+Shift+A（旧版）',
            '禁用（默认）',
        ]);
        const macOptions = getGlobalQuickAddShortcutOptions(translateChinese, { isMac: true });
        expect(macOptions.find((option) => option.value === GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT)?.label).toBe('Ctrl+Option+M（推荐）');
        expect(macOptions.find((option) => option.value === GLOBAL_QUICK_ADD_SHORTCUT_LEGACY)?.label).toBe('Cmd+Shift+A（旧版）');
        expect(macOptions.find((option) => option.value === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED)?.label).toBe('禁用');
        const flatpakOptions = getGlobalQuickAddShortcutOptions(translateChinese, { isFlatpak: true });
        expect(flatpakOptions.find((option) => option.value === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED)?.label).toBe('禁用（Flatpak 默认）');
        expect(flatpakOptions.find((option) => option.value === GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT)?.label).toBe('Ctrl+Alt+M');
    });

    it('localizes disabled shortcut help while preserving keyboard names', () => {
        expect(formatGlobalQuickAddShortcutForDisplay(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED, false, translateEnglish)).toBe('Disabled');
        expect(formatGlobalQuickAddShortcutForDisplay(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED, false, translateChinese)).toBe('禁用');
        expect(formatGlobalQuickAddShortcutForDisplay(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT, true, translateChinese)).toBe('Ctrl+Option+M');
        expect(formatGlobalQuickAddShortcutForDisplay(GLOBAL_QUICK_ADD_SHORTCUT_LEGACY, false, translateChinese)).toBe('Ctrl+Shift+A');
    });

    it('resolves platform defaults', () => {
        expect(getDefaultGlobalQuickAddShortcut()).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT);
        expect(getDefaultGlobalQuickAddShortcut({ isWindows: true })).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED);
        expect(getDefaultGlobalQuickAddShortcut({ isFlatpak: true })).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED);
    });

    it('accepts, formats, records, and matches custom shortcuts', () => {
        expect(isValidGlobalQuickAddShortcut('Super+Shift+Space')).toBe(true);
        expect(isValidGlobalQuickAddShortcut('Alt+Space')).toBe(true);
        expect(isValidGlobalQuickAddShortcut('F13')).toBe(true);
        expect(isValidGlobalQuickAddShortcut('A')).toBe(false);
        expect(isValidGlobalQuickAddShortcut('Shift+A')).toBe(false);
        expect(isPresetGlobalQuickAddShortcut('Super+Shift+Space')).toBe(false);
        expect(isPresetGlobalQuickAddShortcut(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT)).toBe(true);

        expect(normalizeGlobalQuickAddShortcut('cmd+shift+space')).toBe('Shift+Super+Space');
        expect(normalizeGlobalQuickAddShortcut('Alt+Space')).toBe('Alt+Space');
        expect(normalizeGlobalQuickAddShortcut('Shift+A')).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT);

        expect(formatGlobalQuickAddShortcutForDisplay('Alt+Space', true, translateEnglish)).toBe('Option+Space');
        expect(formatGlobalQuickAddShortcutForDisplay('Alt+Space', false, translateEnglish)).toBe('Alt+Space');
        expect(formatGlobalQuickAddShortcutForDisplay('Shift+Super+K', true, translateEnglish)).toBe('Shift+Cmd+K');
        expect(formatGlobalQuickAddShortcutForDisplay('Shift+Super+K', false, translateEnglish)).toBe('Shift+Super+K');

        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'Space', altKey: true }),
                'Alt+Space'
            )
        ).toBe(true);
        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyK', metaKey: true, shiftKey: true }),
                'Shift+Super+K'
            )
        ).toBe(true);
        expect(
            matchesGlobalQuickAddShortcut(
                new KeyboardEvent('keydown', { code: 'KeyK', ctrlKey: true, shiftKey: true }),
                'Shift+Super+K'
            )
        ).toBe(false);
    });

    const keydown = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);

    it('records the physical key on macOS, where the native shortcut uses key positions', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', altKey: true }), 'mac'))
            .toEqual({ shortcut: 'Alt+Space' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyK', key: 'K', metaKey: true, shiftKey: true }), 'mac'))
            .toEqual({ shortcut: 'Shift+Super+K' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyQ', key: 'a', metaKey: true, shiftKey: true }), 'mac'))
            .toEqual({ shortcut: 'Shift+Super+Q' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Minus', key: '-', ctrlKey: true, altKey: true }), 'mac'))
            .toEqual({ shortcut: 'Control+Alt+Minus' });
    });

    it('records the letter of the active layout on Windows and Linux, where the native shortcut uses that letter', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyY', key: 'z', ctrlKey: true, altKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Alt+Z' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyQ', key: 'A', ctrlKey: true, shiftKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Shift+A' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyA', key: 'ф', ctrlKey: true, altKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Alt+A' });
        const germanLayout = new Map([['KeyY', 'z'], ['KeyZ', 'y'], ['KeyQ', 'q'], ['KeyE', 'e']]);
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyY', key: 'z', ctrlKey: true, altKey: true }), 'windows', germanLayout))
            .toEqual({ shortcut: 'Control+Alt+Z' });
        const russianLayout = new Map([['KeyA', 'ф']]);
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyA', key: 'ф', ctrlKey: true, altKey: true }), 'windows', russianLayout))
            .toEqual({ shortcut: 'Control+Alt+A' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Digit1', key: '&', ctrlKey: true, altKey: true }), 'windows', new Map([['Digit1', '&']])))
            .toEqual({ shortcut: 'Control+Alt+1' });
    });

    it('refuses punctuation keys on Windows and Linux because their position changes with the layout', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Minus', key: '-', ctrlKey: true, altKey: true }), 'linux'))
            .toEqual({ problem: 'unsupportedKey' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Slash', key: '/', ctrlKey: true }), 'windows'))
            .toEqual({ problem: 'unsupportedKey' });
    });

    it('refuses combinations that type a character in other apps', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyK', key: '˚', altKey: true }), 'mac'))
            .toEqual({ problem: 'typesText' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyK', key: '', altKey: true, shiftKey: true }), 'mac'))
            .toEqual({ problem: 'typesText' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Digit2', key: '€', altKey: true }), 'mac'))
            .toEqual({ problem: 'typesText' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyK', key: 'k', ctrlKey: true, altKey: true }), 'mac'))
            .toEqual({ shortcut: 'Control+Alt+K' });
        const germanLayout = new Map([['KeyQ', 'q'], ['KeyE', 'e']]);
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyQ', key: '@', ctrlKey: true, altKey: true }), 'windows', germanLayout))
            .toEqual({ problem: 'typesText' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyE', key: '€', ctrlKey: true, altKey: true }), 'windows', germanLayout))
            .toEqual({ problem: 'typesText' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyQ', key: 'q', ctrlKey: true, altKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Alt+Q' });
    });

    it('asks for a modifier and ignores modifier keys on their own', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyK', key: 'K', shiftKey: true }), 'linux'))
            .toEqual({ problem: 'needsModifier' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'MetaLeft', key: 'Meta', metaKey: true }), 'mac'))
            .toBeNull();
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'F13', key: 'F13' }), 'windows'))
            .toEqual({ shortcut: 'F13' });
    });

    it('asks for a second modifier so a letter or number shortcut does not replace an app shortcut', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyC', key: 'c', ctrlKey: true }), 'linux'))
            .toEqual({ problem: 'needsSecondModifier' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyQ', key: 'q', metaKey: true }), 'mac'))
            .toEqual({ problem: 'needsSecondModifier' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Digit1', key: '1', ctrlKey: true }), 'windows'))
            .toEqual({ problem: 'needsSecondModifier' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'KeyC', key: 'C', ctrlKey: true, shiftKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Shift+C' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', ctrlKey: true }), 'windows'))
            .toEqual({ shortcut: 'Control+Space' });
    });

    it('names only presets in diagnostics, never a recorded combination', () => {
        expect(globalQuickAddShortcutForDiagnostics(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT)).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT);
        expect(globalQuickAddShortcutForDiagnostics(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED)).toBe(GLOBAL_QUICK_ADD_SHORTCUT_DISABLED);
        expect(globalQuickAddShortcutForDiagnostics('Shift+Super+K')).toBe('custom');
    });

    const applyOutcome = (overrides: Partial<Parameters<typeof resolveGlobalQuickAddApplyOutcome>[0]>) => resolveGlobalQuickAddApplyOutcome({
        requested: 'Shift+Super+K',
        applied: GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
        isStartup: true,
        isFlatpak: false,
        isMac: true,
        translate: translateEnglish,
        ...overrides,
    });

    it('keeps the saved shortcut and shows the taken notice when it is taken at startup', () => {
        expect(applyOutcome({})).toEqual({
            persist: null,
            takenNotice: 'Mindwtr could not use Shift+Cmd+K. The system or another app may already use it.',
        });
    });

    it('reverts the setting to the shortcut that stayed active when a newly chosen one is taken', () => {
        expect(applyOutcome({ isStartup: false })).toEqual({
            persist: GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
            takenNotice: 'Mindwtr could not use Shift+Cmd+K. The system or another app may already use it.',
        });
    });

    it('still saves the fallback in Flatpak and changes nothing when the shortcut applied', () => {
        expect(applyOutcome({ isFlatpak: true, applied: GLOBAL_QUICK_ADD_SHORTCUT_DISABLED }))
            .toEqual({ persist: GLOBAL_QUICK_ADD_SHORTCUT_DISABLED, takenNotice: null });
        expect(applyOutcome({ applied: 'Shift+Super+K' })).toEqual({ persist: null, takenNotice: null });
    });

    it('refuses macOS system shortcuts in the recorder', () => {
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', metaKey: true }), 'mac'))
            .toEqual({ problem: 'systemShortcut' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', ctrlKey: true }), 'mac'))
            .toEqual({ problem: 'systemShortcut' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Tab', key: 'Tab', metaKey: true }), 'mac'))
            .toEqual({ problem: 'systemShortcut' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', altKey: true }), 'mac'))
            .toEqual({ shortcut: 'Alt+Space' });
        expect(recordGlobalQuickAddShortcut(keydown({ code: 'Space', key: ' ', ctrlKey: true }), 'linux'))
            .toEqual({ shortcut: 'Control+Space' });
    });
});
