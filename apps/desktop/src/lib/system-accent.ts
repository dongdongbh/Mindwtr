import { invokeNativeOr } from './tauri-invoke';

const HEX_COLOR_PATTERN = /^#([0-9a-f]{6})$/i;

export type SystemAccentTokens = {
    primary: string;
    primaryForeground: string;
};

export function hexToSystemAccentTokens(hex: string): SystemAccentTokens | null {
    const match = HEX_COLOR_PATTERN.exec(hex.trim());
    if (!match) return null;

    const value = Number.parseInt(match[1], 16);
    const r = ((value >> 16) & 0xff) / 255;
    const g = ((value >> 8) & 0xff) / 255;
    const b = (value & 0xff) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;

    let hue = 0;
    let saturation = 0;

    if (delta !== 0) {
        saturation = delta / (1 - Math.abs(2 * lightness - 1));
        if (max === r) {
            hue = ((g - b) / delta) % 6;
        } else if (max === g) {
            hue = (b - r) / delta + 2;
        } else {
            hue = (r - g) / delta + 4;
        }
        hue *= 60;
        if (hue < 0) hue += 360;
    }

    const h = Math.round(hue);
    const s = Math.round(saturation * 100);
    const l = Math.round(lightness * 100);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const primaryForeground = luminance > 0.58 ? '222.2 84% 4.9%' : '210 40% 98%';

    return {
        primary: `${h} ${s}% ${l}%`,
        primaryForeground,
    };
}

export function applySystemAccentColor(hex: string | null): boolean {
    if (typeof document === 'undefined') return false;
    const root = document.documentElement;
    if (!hex) {
        delete root.dataset.systemAccent;
        root.style.removeProperty('--system-primary');
        root.style.removeProperty('--system-primary-foreground');
        root.style.removeProperty('--system-ring');
        return false;
    }

    const tokens = hexToSystemAccentTokens(hex);
    if (!tokens) {
        delete root.dataset.systemAccent;
        root.style.removeProperty('--system-primary');
        root.style.removeProperty('--system-primary-foreground');
        root.style.removeProperty('--system-ring');
        return false;
    }

    root.style.setProperty('--system-primary', tokens.primary);
    root.style.setProperty('--system-primary-foreground', tokens.primaryForeground);
    root.style.setProperty('--system-ring', tokens.primary);
    root.dataset.systemAccent = 'true';
    return true;
}

export async function syncSystemAccentColor(): Promise<string | null> {
    try {
        const hex = await invokeNativeOr<string | null>(null, 'get_system_accent_color');
        applySystemAccentColor(hex);
        return hex;
    } catch {
        applySystemAccentColor(null);
        return null;
    }
}
