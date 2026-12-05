import { formatI18nTemplate, type TranslateFn } from '@mindwtr/core';
import { invokeNative } from './tauri-invoke';

export const GLOBAL_QUICK_ADD_SHORTCUT_DISABLED = 'disabled';
export const GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT = 'Control+Alt+M';
export const GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N = 'Control+Alt+N';
export const GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q = 'Control+Alt+Q';
export const GLOBAL_QUICK_ADD_SHORTCUT_LEGACY = 'CommandOrControl+Shift+A';

export type GlobalQuickAddShortcutPreset =
    | typeof GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
    | typeof GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT
    | typeof GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N
    | typeof GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q
    | typeof GLOBAL_QUICK_ADD_SHORTCUT_LEGACY;

export type GlobalQuickAddShortcutSetting = string;

type ShortcutOption = {
    value: GlobalQuickAddShortcutSetting;
    label: string;
};

type GlobalQuickAddShortcutPlatform = {
    isFlatpak?: boolean;
    isMac?: boolean;
    isWindows?: boolean;
};

type ParsedShortcut = {
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
    commandOrControl: boolean;
    key: string;
};

const PRESET_SHORTCUTS = new Set<string>([
    GLOBAL_QUICK_ADD_SHORTCUT_DISABLED,
    GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
    GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
    GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
]);

const CODE_TO_SHORTCUT_KEY: Record<string, string> = {
    Space: 'Space',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Minus: 'Minus',
    Equal: 'Equal',
    BracketLeft: 'BracketLeft',
    BracketRight: 'BracketRight',
    Backslash: 'Backslash',
    Semicolon: 'Semicolon',
    Quote: 'Quote',
    Backquote: 'Backquote',
    Comma: 'Comma',
    Period: 'Period',
    Slash: 'Slash',
};

const SHORTCUT_KEY_TO_DISPLAY: Record<string, string> = {
    Space: 'Space',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Up: '↑',
    Down: '↓',
    Left: '←',
    Right: '→',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Backquote: '`',
    Comma: ',',
    Period: '.',
    Slash: '/',
};

const SHORTCUT_KEY_TO_CODE: Record<string, string> = Object.fromEntries(
    Object.entries(CODE_TO_SHORTCUT_KEY).map(([code, key]) => [key, code]),
);

const MODIFIER_CODES = new Set([
    'ControlLeft',
    'ControlRight',
    'AltLeft',
    'AltRight',
    'ShiftLeft',
    'ShiftRight',
    'MetaLeft',
    'MetaRight',
    'CapsLock',
    'Fn',
]);

function normalizeShortcutKeyToken(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;
    if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toUpperCase();
    if (/^[0-9]$/.test(trimmed)) return trimmed;
    const fnMatch = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(trimmed);
    if (fnMatch) return `F${fnMatch[1]}`;
    const matchedNamed = Object.keys(SHORTCUT_KEY_TO_DISPLAY).find(
        (candidate) => candidate.toLowerCase() === trimmed.toLowerCase(),
    );
    return matchedNamed ?? null;
}

function isFunctionShortcutKey(key: string): boolean {
    return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

function parseGlobalQuickAddShortcut(value: string): ParsedShortcut | null {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return null;
    }

    const parts = trimmed.split('+').map((part) => part.trim());
    if (parts.some((part) => part.length === 0)) {
        return null;
    }

    const rawKey = parts[parts.length - 1];
    const key = normalizeShortcutKeyToken(rawKey);
    if (!key) {
        return null;
    }

    let ctrl = false;
    let alt = false;
    let shift = false;
    let meta = false;
    let commandOrControl = false;

    for (const rawModifier of parts.slice(0, -1)) {
        const lower = rawModifier.toLowerCase();
        if (lower === 'control' || lower === 'ctrl') {
            ctrl = true;
        } else if (lower === 'alt' || lower === 'option' || lower === 'opt') {
            alt = true;
        } else if (lower === 'shift') {
            shift = true;
        } else if (lower === 'super' || lower === 'command' || lower === 'cmd' || lower === 'meta') {
            meta = true;
        } else if (lower === 'commandorcontrol' || lower === 'cmdorctrl') {
            commandOrControl = true;
        } else {
            return null;
        }
    }

    const hasPrimaryModifier = ctrl || alt || meta || commandOrControl;
    if (!hasPrimaryModifier && !isFunctionShortcutKey(key)) {
        return null;
    }

    return {
        ctrl,
        alt,
        shift,
        meta,
        commandOrControl,
        key,
    };
}

function formatCanonicalShortcut(parsed: ParsedShortcut): string {
    const parts: string[] = [];
    if (parsed.commandOrControl) parts.push('CommandOrControl');
    if (parsed.ctrl) parts.push('Control');
    if (parsed.alt) parts.push('Alt');
    if (parsed.shift) parts.push('Shift');
    if (parsed.meta) parts.push('Super');
    parts.push(parsed.key);
    return parts.join('+');
}

function eventCodeToShortcutKey(event: KeyboardEvent): string | null {
    if (MODIFIER_CODES.has(event.code)) {
        return null;
    }
    const letterMatch = /^Key([A-Z])$/.exec(event.code);
    if (letterMatch) return letterMatch[1];
    const digitMatch = /^Digit([0-9])$/.exec(event.code);
    if (digitMatch) return digitMatch[1];
    const fnMatch = /^F([1-9]|1[0-9]|2[0-4])$/.exec(event.code);
    if (fnMatch) return `F${fnMatch[1]}`;
    if (event.code in CODE_TO_SHORTCUT_KEY) {
        return CODE_TO_SHORTCUT_KEY[event.code];
    }
    return normalizeShortcutKeyToken(event.key);
}

function shortcutKeyToEventCode(key: string): string | null {
    if (/^[A-Z]$/.test(key)) return `Key${key}`;
    if (/^[0-9]$/.test(key)) return `Digit${key}`;
    if (isFunctionShortcutKey(key)) return key;
    return SHORTCUT_KEY_TO_CODE[key] ?? null;
}

export function isPresetGlobalQuickAddShortcut(value?: string | null): boolean {
    return Boolean(value && PRESET_SHORTCUTS.has(value));
}

export function isValidGlobalQuickAddShortcut(value?: string | null): boolean {
    if (!value) return false;
    const trimmed = value.trim();
    if (trimmed.toLowerCase() === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return true;
    }
    return parseGlobalQuickAddShortcut(trimmed) !== null;
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent): GlobalQuickAddShortcutSetting | null {
    const key = eventCodeToShortcutKey(event);
    if (!key) return null;

    const hasPrimaryModifier = event.ctrlKey || event.altKey || event.metaKey;
    if (!hasPrimaryModifier && !isFunctionShortcutKey(key)) {
        return null;
    }

    return formatCanonicalShortcut({
        ctrl: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey,
        meta: event.metaKey,
        commandOrControl: false,
        key,
    });
}

export function getDefaultGlobalQuickAddShortcut(
    platform: GlobalQuickAddShortcutPlatform = {}
): GlobalQuickAddShortcutSetting {
    if (platform.isWindows || platform.isFlatpak) {
        return GLOBAL_QUICK_ADD_SHORTCUT_DISABLED;
    }
    return GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT;
}

export function normalizeGlobalQuickAddShortcut(
    value?: string | null,
    platform: GlobalQuickAddShortcutPlatform = {}
): GlobalQuickAddShortcutSetting {
    const defaultShortcut = getDefaultGlobalQuickAddShortcut(platform);
    if (!value) return defaultShortcut;
    const trimmed = value.trim();
    if (PRESET_SHORTCUTS.has(trimmed)) {
        return trimmed;
    }
    if (trimmed.toLowerCase() === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return GLOBAL_QUICK_ADD_SHORTCUT_DISABLED;
    }
    const parsed = parseGlobalQuickAddShortcut(trimmed);
    if (parsed) {
        return formatCanonicalShortcut(parsed);
    }
    return defaultShortcut;
}

export function getGlobalQuickAddShortcutOptions(
    t: TranslateFn,
    platform: GlobalQuickAddShortcutPlatform = {}
): ShortcutOption[] {
    const isFlatpak = platform.isFlatpak === true;
    const isMac = platform.isMac === true;
    const isWindows = platform.isWindows === true;
    const defaultShortcut = getDefaultGlobalQuickAddShortcut(platform);
    const legacyLabel = isMac ? 'Cmd+Shift+A' : 'Ctrl+Shift+A';

    const legacyLabelTemplate = defaultShortcut === GLOBAL_QUICK_ADD_SHORTCUT_LEGACY
        ? t('settings.globalQuickAddShortcutRecommended')
        : t('settings.globalQuickAddShortcutLegacy');
    const disabledLabel = isWindows
        ? t('settings.globalQuickAddShortcutDisabledDefault')
        : isFlatpak
            ? t('settings.globalQuickAddShortcutDisabledFlatpakDefault')
        : defaultShortcut === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED
            ? formatI18nTemplate(t('settings.globalQuickAddShortcutRecommended'), { shortcut: t('settings.globalQuickAddShortcutDisabled') })
            : t('settings.globalQuickAddShortcutDisabled');

    return [
        {
            value: GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT,
            label:
                defaultShortcut === GLOBAL_QUICK_ADD_SHORTCUT_DEFAULT || isWindows
                    ? formatI18nTemplate(t('settings.globalQuickAddShortcutRecommended'), { shortcut: isMac ? 'Ctrl+Option+M' : 'Ctrl+Alt+M' })
                    : isMac ? 'Ctrl+Option+M' : 'Ctrl+Alt+M',
        },
        {
            value: GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_N,
            label: isMac ? 'Ctrl+Option+N' : 'Ctrl+Alt+N',
        },
        {
            value: GLOBAL_QUICK_ADD_SHORTCUT_ALTERNATE_Q,
            label: isMac ? 'Ctrl+Option+Q' : 'Ctrl+Alt+Q',
        },
        {
            value: GLOBAL_QUICK_ADD_SHORTCUT_LEGACY,
            label: formatI18nTemplate(legacyLabelTemplate, { shortcut: legacyLabel }),
        },
        {
            value: GLOBAL_QUICK_ADD_SHORTCUT_DISABLED,
            label: disabledLabel,
        },
    ];
}

export function formatGlobalQuickAddShortcutForDisplay(
    shortcut: GlobalQuickAddShortcutSetting,
    isMac: boolean,
    t: TranslateFn
): string {
    if (shortcut === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return t('settings.globalQuickAddShortcutDisabled');
    }
    const parsed = parseGlobalQuickAddShortcut(shortcut);
    if (!parsed) {
        return isMac ? 'Ctrl+Option+M' : 'Ctrl+Alt+M';
    }
    const parts: string[] = [];
    if (parsed.commandOrControl) parts.push(isMac ? 'Cmd' : 'Ctrl');
    if (parsed.ctrl) parts.push('Ctrl');
    if (parsed.alt) parts.push(isMac ? 'Option' : 'Alt');
    if (parsed.shift) parts.push('Shift');
    if (parsed.meta) parts.push(isMac ? 'Cmd' : 'Super');
    parts.push(SHORTCUT_KEY_TO_DISPLAY[parsed.key] ?? parsed.key);
    return parts.join('+');
}

export type GlobalQuickAddShortcutApplyResult = {
    shortcut?: string | null;
    warning?: string | null;
};

export const applyGlobalQuickAddShortcut = (
    shortcut: GlobalQuickAddShortcutSetting,
): Promise<GlobalQuickAddShortcutApplyResult> => (
    invokeNative<GlobalQuickAddShortcutApplyResult>('set_global_quick_add_shortcut', { shortcut })
);

export function matchesGlobalQuickAddShortcut(
    event: KeyboardEvent,
    shortcut: GlobalQuickAddShortcutSetting
): boolean {
    if (shortcut === GLOBAL_QUICK_ADD_SHORTCUT_DISABLED) {
        return false;
    }
    const parsed = parseGlobalQuickAddShortcut(shortcut);
    if (!parsed) {
        return false;
    }
    const expectedCode = shortcutKeyToEventCode(parsed.key);
    if (!expectedCode || event.code !== expectedCode) {
        return false;
    }
    if (event.altKey !== parsed.alt || event.shiftKey !== parsed.shift) {
        return false;
    }
    if (parsed.commandOrControl) {
        return event.ctrlKey || event.metaKey;
    }
    return event.ctrlKey === parsed.ctrl && event.metaKey === parsed.meta;
}
