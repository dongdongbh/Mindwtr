


import { type AppData, type Language, getSystemDefaultLanguage, loadStoredLanguageSync, useTaskStore } from '@mindwtr/core';
import { buildDesktopWidgetPayload, buildLockedDesktopWidgetPayload } from './desktop-widget-data';
import { useAppLockStore } from './app-lock';
import { logError, logWarn } from './app-log';
import { isMacRuntime, isTauriRuntime, isWindowsRuntime } from './runtime';
import { invokeNativeOr } from './tauri-invoke';


const DESKTOP_WIDGET_SYNC_DEBOUNCE_MS = 2000;

export const desktopWidgetPayloadCommand = (): string | null => {
    if (!isTauriRuntime()) return null;
    if (isMacRuntime()) return 'write_macos_widget_payload';
    if (isWindowsRuntime()) return 'write_windows_widget_payload';
    return null;
};

const getCurrentLanguage = (): Language => {
    if (typeof localStorage === 'undefined') return 'en';
    return loadStoredLanguageSync(localStorage, getSystemDefaultLanguage());
};

const getSystemIsDark = (): boolean => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
        return false;
    }
};


const shouldRedactDesktopWidget = (): boolean => {
    const { enabled, locked } = useAppLockStore.getState();
    return enabled || locked;
};

export async function triggerDesktopWidgetPayloadWrite(data: AppData): Promise<void> {
    const command = desktopWidgetPayloadCommand();
    if (!command) return;
    try {
        const language = getCurrentLanguage();
        const systemIsDark = getSystemIsDark();
        const payload = shouldRedactDesktopWidget()
            ? buildLockedDesktopWidgetPayload(data, language, systemIsDark)
            : buildDesktopWidgetPayload(data, language, systemIsDark);
        const hosted = await invokeNativeOr<boolean | undefined>(undefined, command, {
            payloadJson: JSON.stringify(payload),
        });
        if (hosted === false) stopDesktopWidgetSync();
    } catch (error) {
        void logWarn('[DesktopWidget] Failed to write widget payload', {
            scope: 'desktop-widget',
            extra: { error: error instanceof Error ? error.message : String(error) },
        });
        void logError(error, { scope: 'desktop-widget' });
    }
}


const buildFullAppData = (): AppData => {
    const { tasks, projects, sections, areas, settings } = useTaskStore.getState();
    const ensureArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
    return {
        tasks: ensureArray<AppData['tasks'][number]>(tasks),
        projects: ensureArray<AppData['projects'][number]>(projects),
        sections: ensureArray<AppData['sections'][number]>(sections),
        areas: ensureArray<AppData['areas'][number]>(areas),
        settings: settings ?? {},
    };
};

export async function triggerDesktopWidgetSyncFromStore(): Promise<void> {
    if (!desktopWidgetPayloadCommand()) return;
    await triggerDesktopWidgetPayloadWrite(buildFullAppData());
}

let unsubscribeStore: (() => void) | null = null;
let unsubscribeAppLock: (() => void) | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;


export function startDesktopWidgetSync(): () => void {
    if (unsubscribeStore) return stopDesktopWidgetSync;
    if (!desktopWidgetPayloadCommand()) return () => undefined;

    void triggerDesktopWidgetSyncFromStore();

    unsubscribeStore = useTaskStore.subscribe((state, prevState) => {
        if (state.lastDataChangeAt === prevState.lastDataChangeAt) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void triggerDesktopWidgetSyncFromStore();
        }, DESKTOP_WIDGET_SYNC_DEBOUNCE_MS);
    });

    unsubscribeAppLock = useAppLockStore.subscribe((state, prevState) => {
        if (state.enabled === prevState.enabled && state.locked === prevState.locked) return;
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        void triggerDesktopWidgetSyncFromStore();
    });

    return stopDesktopWidgetSync;
}

export function stopDesktopWidgetSync(): void {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    unsubscribeStore?.();
    unsubscribeStore = null;
    unsubscribeAppLock?.();
    unsubscribeAppLock = null;
}
