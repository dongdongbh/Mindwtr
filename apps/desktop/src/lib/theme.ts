import type { AppData } from '@mindwtr/core';
import { THEME_DESCRIPTORS, resolveThemeColorScheme, themeDescriptor } from '@mindwtr/core';

import { invokeNative } from './tauri-invoke';
import { isLinuxRuntime } from './runtime';


type DesktopThemeName = {
    [K in keyof typeof THEME_DESCRIPTORS]: (typeof THEME_DESCRIPTORS)[K]['desktop'] extends true ? K : never;
}[keyof typeof THEME_DESCRIPTORS];
export type DesktopThemeMode = 'system' | DesktopThemeName;
export type SystemThemePreference = 'light' | 'dark' | null;
type NativeThemePreference = Exclude<SystemThemePreference, null>;
type NativeThemeSetter = (theme?: NativeThemePreference | null) => Promise<void>;
type NativeThemeAppModule = {
    setTheme: NativeThemeSetter;
};
type NativeThemeWindow = {
    theme: () => Promise<SystemThemePreference>;
    setTheme?: NativeThemeSetter;
    onThemeChanged: (
        listener: (event: { payload: NativeThemePreference }) => void
    ) => Promise<() => void>;
};
type NativeThemeWindowModule = {
    getCurrentWindow: () => NativeThemeWindow;
};

export const THEME_STORAGE_KEY = 'mindwtr-theme';
const SYSTEM_THEME_MEDIA_QUERY = '(prefers-color-scheme: dark)';
const SYSTEM_THEME_PORTAL_CHANGED_EVENT = 'system-theme-portal-changed';
let cachedSystemThemePreference: SystemThemePreference = null;

const isDesktopThemeMode = (value: string | null | undefined): value is DesktopThemeMode => (
    value === 'system' || themeDescriptor(value)?.desktop === true
);


const collapseUnsupportedDesktopTheme = (value: string): DesktopThemeMode | null => (
    themeDescriptor(value)?.scheme ?? null
);

export const coerceDesktopThemeMode = (value: string | null | undefined): DesktopThemeMode | null => {
    if (!value) return null;
    if (isDesktopThemeMode(value)) return value;
    return collapseUnsupportedDesktopTheme(value);
};

export const mapSyncedThemeToDesktop = (value: AppData['settings']['theme'] | null | undefined): DesktopThemeMode | null => {
    if (!value) return null;
    if (isDesktopThemeMode(value)) return value;
    return collapseUnsupportedDesktopTheme(value);
};

export const resolveDesktopThemeMode = (
    syncedTheme: AppData['settings']['theme'] | null | undefined,
    storedTheme: string | null | undefined,
): DesktopThemeMode => (
    mapSyncedThemeToDesktop(syncedTheme)
    ?? coerceDesktopThemeMode(storedTheme)
    ?? 'system'
);

export const resolveSystemThemePreference = (override?: SystemThemePreference): SystemThemePreference => {
    if (override === 'light' || override === 'dark') {
        cachedSystemThemePreference = override;
        return override;
    }
    if (cachedSystemThemePreference) return cachedSystemThemePreference;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
    return window.matchMedia(SYSTEM_THEME_MEDIA_QUERY).matches ? 'dark' : 'light';
};

export const coerceSystemThemePreference = (value: unknown): SystemThemePreference => {
    if (value === 'light' || value === 'dark') return value;
    return null;
};

export const resolveSystemThemeCommandPreference = async (
    onError?: (step: 'resolveSystem', error: unknown) => void,
): Promise<SystemThemePreference> => {
    try {
        return coerceSystemThemePreference(await invokeNative('get_system_theme_preference'));
    } catch (error) {
        onError?.('resolveSystem', error);
        return null;
    }
};

export const watchSystemThemePreference = (
    onChange: (theme: NativeThemePreference) => void
): (() => void) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => { };

    const mediaQuery = window.matchMedia(SYSTEM_THEME_MEDIA_QUERY);
    let lastNotifiedTheme: NativeThemePreference | null = null;
    const handler = (event: MediaQueryListEvent | { matches: boolean }) => {
        const theme = event.matches ? 'dark' : 'light';
        if (theme === lastNotifiedTheme) return;
        lastNotifiedTheme = theme;
        onChange(theme);
    };

    mediaQuery.addEventListener('change', handler as EventListener);
    return () => mediaQuery.removeEventListener('change', handler as EventListener);
};

export const watchNativeSystemThemePreference = (
    loadWindowModule: () => Promise<NativeThemeWindowModule>,
    onChange: (theme: NativeThemePreference) => void,
    onError?: (step: 'resolveSystem' | 'watch', error: unknown) => void,
): (() => void) => {

    if (isLinuxRuntime()) return () => { };
    let cancelled = false;
    let stopWatchingNativeTheme = () => { };

    void loadWindowModule()
        .then(async ({ getCurrentWindow }) => {
            if (cancelled) return;
            const currentWindow = getCurrentWindow();

            try {
                const nativeTheme = await currentWindow.theme();
                if (!cancelled && nativeTheme) {
                    onChange(nativeTheme);
                }
            } catch (error) {
                if (!cancelled) {
                    onError?.('resolveSystem', error);
                }
            }

            if (cancelled) return;

            try {
                const unlisten = await currentWindow.onThemeChanged(({ payload }) => {
                    onChange(payload);
                });
                if (cancelled) {
                    unlisten();
                    return;
                }
                stopWatchingNativeTheme = unlisten;
            } catch (error) {
                if (!cancelled) {
                    onError?.('watch', error);
                }
            }
        })
        .catch((error) => {
            if (!cancelled) {
                onError?.('watch', error);
            }
        });

    return () => {
        cancelled = true;
        stopWatchingNativeTheme();
    };
};

export const watchSystemThemePortalPreference = (
    loadEventModule: () => Promise<{
        listen: (event: string, listener: (event: { payload: unknown }) => void) => Promise<() => void>;
    }>,
    onChange: (theme: NativeThemePreference) => void,
    onError?: (step: 'watch', error: unknown) => void,
): (() => void) => {
    let cancelled = false;
    let unlisten = () => { };
    void loadEventModule()
        .then(({ listen }) => listen(SYSTEM_THEME_PORTAL_CHANGED_EVENT, ({ payload }) => {
            const theme = coerceSystemThemePreference(payload);
            if (!cancelled && theme) onChange(theme);
        }))
        .then((stop) => {
            if (cancelled) stop();
            else unlisten = stop;
        })
        .catch((error) => {
            if (!cancelled) onError?.('watch', error);
        });

    return () => {
        cancelled = true;
        unlisten();
    };
};


const THEME_MODE_CLASSES = {
    eink: 'theme-eink',
    nord: 'theme-nord',
    sepia: 'theme-sepia',
    oled: 'theme-oled',
    'catppuccin-macchiato': 'theme-catppuccin-macchiato',
    dracula: 'theme-dracula',
    'gruvbox-light': 'theme-gruvbox-light',
    'gruvbox-dark': 'theme-gruvbox-dark',
} as const satisfies Partial<Record<DesktopThemeMode, string>>;

export const applyThemeMode = (mode: DesktopThemeMode | null, systemTheme?: SystemThemePreference) => {
    const root = document.documentElement;
    root.classList.remove(...Object.values(THEME_MODE_CLASSES));

    const prefersDark = resolveSystemThemePreference(systemTheme) === 'dark';
    const isDark = mode === null ? prefersDark : resolveThemeColorScheme(mode, prefersDark ? 'dark' : 'light') === 'dark';
    root.classList.toggle('dark', isDark);

    const themeClass = mode === 'system-oled' && isDark
        ? THEME_MODE_CLASSES.oled
        : THEME_MODE_CLASSES[mode as keyof typeof THEME_MODE_CLASSES];
    if (themeClass) root.classList.add(themeClass);
};

export type RgbColor = [number, number, number];

const parseRgbColor = (value: string): RgbColor | null => {
    const match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(value.trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

export const watchThemeBackgroundColor = (onChange: (color: RgbColor) => void): (() => void) => {
    let reported = '';
    const report = () => {
        const value = getComputedStyle(document.body).backgroundColor;
        const color = parseRgbColor(value);
        if (!color || value === reported) return;
        reported = value;
        onChange(color);
    };
    report();
    const observer = new MutationObserver(report);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
};

export const applySystemThemeChange = (
    mode: DesktopThemeMode | null,
    theme: NativeThemePreference,
    applyNative: (theme: NativeThemePreference) => void,
): void => {
    applyThemeMode(mode, theme);
    if (isLinuxRuntime()) applyNative(theme);
};

export const applyStartupSystemThemeBeforeApp = async (
    result: Promise<SystemThemePreference>,
    appOwnsTheme: () => boolean,
    apply: (theme: NativeThemePreference) => void,
): Promise<void> => {
    const theme = await result;
    if (theme && !appOwnsTheme()) apply(theme);
};

export const resolveNativeTheme = (
    mode: DesktopThemeMode | null,
    systemTheme = resolveSystemThemePreference(),
): 'light' | 'dark' | null => {
    if (!mode || mode === 'system' || mode === 'system-oled') {
        return isLinuxRuntime() ? systemTheme : null;
    }
    return resolveThemeColorScheme(mode, 'light');
};

export const applyNativeTheme = async (
    theme: ReturnType<typeof resolveNativeTheme>,
    loadAppModule: () => Promise<NativeThemeAppModule>,
    loadWindowModule: () => Promise<NativeThemeWindowModule>,
    onError?: (step: 'app' | 'window', error: unknown) => void,
): Promise<boolean> => {
    const applied = await Promise.all([
        loadAppModule()
            .then(async ({ setTheme }) => { await setTheme(theme); return true; })
            .catch((error) => { onError?.('app', error); return false; }),
        loadWindowModule()
            .then(async ({ getCurrentWindow }) => {
                const currentWindow = getCurrentWindow();
                if (typeof currentWindow.setTheme !== 'function') return false;
                await currentWindow.setTheme(theme);
                return true;
            })
            .catch((error) => { onError?.('window', error); return false; }),
    ]);
    return applied.every(Boolean);
};
