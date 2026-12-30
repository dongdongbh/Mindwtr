import { afterEach, describe, expect, it, vi } from 'vitest';

import { setNativeInvokeTransport } from './tauri-invoke';
import { applySystemAccentColor, hexToSystemAccentTokens, syncSystemAccentColor } from './system-accent';

afterEach(() => {
    setNativeInvokeTransport(null);
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    delete document.documentElement.dataset.systemAccent;
    document.documentElement.style.removeProperty('--system-primary');
    document.documentElement.style.removeProperty('--system-primary-foreground');
    document.documentElement.style.removeProperty('--system-ring');
    vi.restoreAllMocks();
});

describe('hexToSystemAccentTokens', () => {
    it('converts a valid hex color to HSL tokens with readable foreground', () => {
        expect(hexToSystemAccentTokens('#007aff')).toEqual({
            primary: '211 100% 50%',
            primaryForeground: '210 40% 98%',
        });
        expect(hexToSystemAccentTokens('#ffcc00')).toEqual({
            primary: '48 100% 50%',
            primaryForeground: '222.2 84% 4.9%',
        });
    });

    it('rejects invalid hex strings', () => {
        expect(hexToSystemAccentTokens('blue')).toBeNull();
        expect(hexToSystemAccentTokens('#fff')).toBeNull();
    });
});

describe('applySystemAccentColor', () => {
    it('applies and clears CSS variables and data-system-accent', () => {
        expect(applySystemAccentColor('#3584e4')).toBe(true);
        expect(document.documentElement.dataset.systemAccent).toBe('true');
        expect(document.documentElement.style.getPropertyValue('--system-primary')).toBe('213 76% 55%');
        expect(document.documentElement.style.getPropertyValue('--system-ring')).toBe('213 76% 55%');

        expect(applySystemAccentColor(null)).toBe(false);
        expect(document.documentElement.dataset.systemAccent).toBeUndefined();
        expect(document.documentElement.style.getPropertyValue('--system-primary')).toBe('');
    });
});

describe('syncSystemAccentColor', () => {
    it('falls back to null outside Tauri runtime', async () => {
        expect(await syncSystemAccentColor()).toBeNull();
        expect(document.documentElement.dataset.systemAccent).toBeUndefined();
    });

    it('applies the native accent color when running in Tauri', async () => {
        (window as { __TAURI__?: unknown }).__TAURI__ = {};
        setNativeInvokeTransport(async <T>(command: string) => {
            expect(command).toBe('get_system_accent_color');
            return '#3584e4' as T;
        });

        expect(await syncSystemAccentColor()).toBe('#3584e4');
        expect(document.documentElement.dataset.systemAccent).toBe('true');
    });
});
