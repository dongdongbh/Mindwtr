import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyDesktopPlatform, resolveDesktopPlatform } from './platform-attribute';

const originalUserAgent = navigator.userAgent;

function setUserAgent(value: string) {
    Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value,
    });
}

describe('platform-attribute', () => {
    afterEach(() => {
        setUserAgent(originalUserAgent);
        delete document.documentElement.dataset.platform;
        vi.restoreAllMocks();
    });

    it('detects macos, windows, and linux from the user agent', () => {
        setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)');
        expect(resolveDesktopPlatform()).toBe('macos');

        setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
        expect(resolveDesktopPlatform()).toBe('windows');

        setUserAgent('Mozilla/5.0 (X11; Linux x86_64)');
        expect(resolveDesktopPlatform()).toBe('linux');
    });

    it('returns null for unrecognized user agents', () => {
        setUserAgent('CustomAgent/1.0');
        expect(resolveDesktopPlatform()).toBeNull();
    });

    it('sets and clears data-platform on the document root', () => {
        applyDesktopPlatform('windows');
        expect(document.documentElement.dataset.platform).toBe('windows');

        applyDesktopPlatform(null);
        expect(document.documentElement.dataset.platform).toBeUndefined();
    });
});
