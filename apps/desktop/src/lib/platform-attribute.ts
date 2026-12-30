import { isLinuxRuntime, isMacRuntime, isWindowsRuntime } from './runtime';

export type DesktopPlatform = 'macos' | 'windows' | 'linux';

export function resolveDesktopPlatform(): DesktopPlatform | null {
    if (isMacRuntime()) return 'macos';
    if (isWindowsRuntime()) return 'windows';
    if (isLinuxRuntime()) return 'linux';
    return null;
}

export function applyDesktopPlatform(platform: DesktopPlatform | null = resolveDesktopPlatform()): DesktopPlatform | null {
    if (typeof document === 'undefined') return platform;
    const root = document.documentElement;
    if (platform) {
        root.dataset.platform = platform;
    } else {
        delete root.dataset.platform;
    }
    return platform;
}
