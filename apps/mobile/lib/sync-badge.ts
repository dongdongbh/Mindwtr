import { einkSafeColor, THEME_PRESETS, type ThemeStatusPreset } from '@mindwtr/core';
import { resolveSyncBadgeState, type SyncBadgeState } from '@mindwtr/core/sync-settings-model';

export type MobileSyncActivityState = 'idle' | 'syncing';
export type MobileSyncBadgeState = SyncBadgeState;

export const MOBILE_SYNC_BADGE_COLORS: Record<Exclude<MobileSyncBadgeState, 'hidden'>, string> = {
    syncing: '#F59E0B',
    healthy: '#22C55E',
    attention: '#EF4444',
};

export const getMobileSyncBadgeColor = (
    state: Exclude<MobileSyncBadgeState, 'hidden'>,
    themePreset?: string | null,
): string => {
    const presetColors = themePreset && Object.prototype.hasOwnProperty.call(THEME_PRESETS, themePreset)
        ? THEME_PRESETS[themePreset as ThemeStatusPreset]
        : null;
    if (presetColors) {
        return state === 'syncing' ? presetColors.warning : state === 'healthy' ? presetColors.success : presetColors.danger;
    }
    return einkSafeColor(MOBILE_SYNC_BADGE_COLORS[state], themePreset);
};


export const resolveMobileSyncBadgeState = resolveSyncBadgeState;


let mobileLocalChangePending = false;
const localChangePendingListeners = new Set<() => void>();

export const setMobileLocalChangePending = (pending: boolean): void => {
    if (mobileLocalChangePending === pending) return;
    mobileLocalChangePending = pending;
    localChangePendingListeners.forEach((listener) => listener());
};

export const getMobileLocalChangePending = (): boolean => mobileLocalChangePending;

export const subscribeMobileLocalChangePending = (listener: () => void): (() => void) => {
    localChangePendingListeners.add(listener);
    return () => {
        localChangePendingListeners.delete(listener);
    };
};
