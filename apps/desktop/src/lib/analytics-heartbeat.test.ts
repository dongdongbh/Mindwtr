import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeNative, logInfo } = vi.hoisted(() => ({
    invokeNative: vi.fn(),
    logInfo: vi.fn(() => Promise.resolve(null)),
}));

vi.mock('./runtime', () => ({
    isTauriRuntime: () => true,
    getInstallSourceOrFallback: async () => 'unknown',
}));

vi.mock('./tauri-invoke', () => ({ invokeNative }));

vi.mock('./app-log', () => ({ logInfo }));

import { getDesktopOsMajor, resolveDesktopAnalyticsVersion } from './analytics-heartbeat';

describe('resolveDesktopAnalyticsVersion', () => {
    it('uses the RC tag suffix when it matches the app base version', () => {
        expect(resolveDesktopAnalyticsVersion('1.0.5', 'v1.0.5-rc.1')).toBe('1.0.5-rc.1');
    });

    it('keeps the app version when the configured release tag does not match', () => {
        expect(resolveDesktopAnalyticsVersion('1.0.5', 'v1.0.6-rc.1')).toBe('1.0.5');
    });

    it('keeps the app version without a configured release tag', () => {
        expect(resolveDesktopAnalyticsVersion('1.0.5', '')).toBe('1.0.5');
    });
});

describe('getDesktopOsMajor', () => {
    const frozenMacUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

    beforeEach(() => {
        invokeNative.mockReset();
        logInfo.mockClear();
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(frozenMacUserAgent);
    });

    it('reports the native OS version from the desktop command', async () => {
        invokeNative.mockResolvedValue('macos-14');

        await expect(getDesktopOsMajor('macos')).resolves.toBe('macos-14');
        expect(invokeNative).toHaveBeenCalledWith('get_os_major');
        expect(logInfo).toHaveBeenCalledWith('Desktop OS version read natively', expect.objectContaining({
            extra: { releaseCheck: 'v1.4.0/desktop-os-major', osMajor: 'macos-14' },
        }));
    });

    it('falls back to the user agent when the desktop command fails', async () => {
        invokeNative.mockRejectedValue(new Error('unavailable'));

        await expect(getDesktopOsMajor('macos')).resolves.toBe('macos-10');
        expect(logInfo).toHaveBeenCalledWith('Desktop OS version fell back to the user agent', expect.objectContaining({
            extra: { releaseCheck: 'v1.4.0/desktop-os-major', osMajor: 'macos-10' },
        }));
    });

    it('falls back to the user agent when the desktop command has no version', async () => {
        invokeNative.mockResolvedValue(null);

        await expect(getDesktopOsMajor('macos')).resolves.toBe('macos-10');
    });
});
