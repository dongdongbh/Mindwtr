import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ open: vi.fn(), invoke: vi.fn(), info: vi.fn(), warn: vi.fn(), sandbox: false, asksOnWindows: { windows: true } }));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: mocks.open }));
vi.mock('./tauri-invoke', () => ({ invokeNative: mocks.invoke }));
vi.mock('./app-log', () => ({ logInfo: mocks.info, logWarn: mocks.warn }));
vi.mock('@mindwtr/core', async (importOriginal) => ({
    ...await importOriginal<typeof import('@mindwtr/core')>(),
    isSandboxMode: () => mocks.sandbox,
}));
vi.mock('./link-question-switch.json', () => ({ default: mocks.asksOnWindows }));
import { isExternalLinkOffered, openExternalLink, showExternalLinkFailure } from './external-link';
import { useUiStore } from '../store/ui-store';

const uri = 'upnote://x-callback-url/openNote?noteId=Note%2FCase%2520&new_window=true';
describe('external links', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
        mocks.sandbox = false;
        (window as any).__TAURI_INTERNALS__ = {};
        useUiStore.setState({ toasts: [] });
    });
    it.each(['markdown', 'attachment'] as const)('passes original UpNote URI on %s and logs only the handoff', async (surface) => {
        mocks.open.mockResolvedValue(undefined);
        await openExternalLink(uri, surface);
        expect(mocks.open).toHaveBeenCalledWith(uri);
        expect(mocks.info).toHaveBeenCalledWith('UpNote link handed to the OS', {
            scope: 'links', force: true, extra: { outcome: 'opened', surface, scheme: 'upnote' },
        });
        expect(JSON.stringify(mocks.info.mock.calls)).not.toContain('Note%');
    });
    it('reports native failure without browser fallback or leaking the URI/error', async () => {
        const browser = vi.spyOn(window, 'open');
        mocks.open.mockRejectedValue(new Error(`Unable to open ${uri}`));
        await expect(openExternalLink(uri, 'attachment')).rejects.toThrow();
        expect(browser).not.toHaveBeenCalled();
        expect(mocks.warn).toHaveBeenCalledWith('UpNote link handoff failed', {
            scope: 'links', force: true, extra: { outcome: 'failed', surface: 'attachment', scheme: 'upnote' },
        });
        expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain('Note%');
    });
    it.each(['message://%3Cid@mail.example%3E', 'x-devonthink-item://7AECE09A'])('reports that no app can open %s instead of trying a browser', async (href) => {
        const browser = vi.spyOn(window, 'open');
        mocks.open.mockRejectedValue(new Error('No handler'));
        await expect(openExternalLink(href, 'markdown')).rejects.toThrow('No handler');
        expect(browser).not.toHaveBeenCalled();
    });
    it('does not hand off or log UpNote from sandbox', async () => {
        mocks.sandbox = true;
        await expect(openExternalLink(uri, 'attachment')).rejects.toThrow('sandbox');
        expect(mocks.open).not.toHaveBeenCalled();
        expect(mocks.info).not.toHaveBeenCalled();
        expect(mocks.warn).not.toHaveBeenCalled();
    });
    it.each(['https://example.com', uri])('does not treat a browser noopener null result as failure for %s', async (href) => {
        delete (window as any).__TAURI_INTERNALS__;
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        await expect(openExternalLink(href, 'markdown')).resolves.toBeUndefined();
        expect(browser).toHaveBeenCalledWith(href, '_blank', 'noopener,noreferrer');
        expect(mocks.info).not.toHaveBeenCalled();
        expect(mocks.warn).not.toHaveBeenCalled();
    });
    it.each(['opened', 'opened-always', 'cancelled', 'busy'])('leaves an unknown link type to the system window and logs only the answer %s', async (outcome) => {
        mocks.invoke.mockResolvedValue(outcome);
        await openExternalLink('secretapp://note', 'markdown');
        expect(mocks.invoke).toHaveBeenCalledWith('open_external_link_after_question', { link: 'secretapp://note', language: 'en' });
        expect(mocks.open).not.toHaveBeenCalled();
        expect(mocks.info).toHaveBeenCalledWith('Link to another app answered', {
            scope: 'links', force: true, extra: { releaseCheck: 'v1.4.2/link-question', outcome, surface: 'markdown' },
        });
        expect(JSON.stringify(mocks.info.mock.calls)).not.toContain('secretapp');
    });
    it('reports an unknown link type that no app opens', async () => {
        mocks.invoke.mockRejectedValue(new Error('failed'));
        await expect(openExternalLink('things:///a', 'person')).rejects.toThrow('failed');
        expect(mocks.info.mock.calls[0][1].extra.outcome).toBe('failed');
    });
    it('leaves the question to the browser in the browser version', async () => {
        delete (window as any).__TAURI_INTERNALS__;
        const browser = vi.spyOn(window, 'open').mockReturnValue(null);
        await openExternalLink('things:///a', 'markdown');
        expect(browser).toHaveBeenCalledWith('things:///a', '_blank', 'noopener,noreferrer');
        expect(mocks.invoke).not.toHaveBeenCalled();
    });
    it.each([
        ['Windows', true, true], ['Windows', false, false], ['Macintosh', false, true], ['Linux', false, true],
    ])('on %s with the Windows switch %s offers an unknown link type: %s', async (system, windows, offered) => {
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${system})`);
        mocks.asksOnWindows.windows = windows;
        mocks.invoke.mockResolvedValue('opened');
        expect(isExternalLinkOffered('things:///a')).toBe(offered);
        expect(isExternalLinkOffered('obsidian://open?vault=a')).toBe(true);
        const opened = openExternalLink('things:///a', 'markdown');
        await (offered ? opened : expect(opened).rejects.toThrow('External link refused.'));
        expect(mocks.invoke).toHaveBeenCalledTimes(offered ? 1 : 0);
        mocks.asksOnWindows.windows = true;
    });
    it.each(['https:', ' https: ', 'https://', 'obsidian:', 'mailto:', 'things:'])('offers no link and asks nothing for %s', async (href) => {
        expect(isExternalLinkOffered(href)).toBe(false);
        await expect(openExternalLink(href, 'attachment')).rejects.toThrow('External link refused.');
        expect(mocks.invoke).not.toHaveBeenCalled();
    });
    it('shows useful copy failure feedback', async () => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
        showExternalLinkFailure(uri, (key) => key);
        useUiStore.getState().toasts[0].action?.onClick();
        await vi.waitFor(() => expect(useUiStore.getState().toasts[1].message).toBe('Could not copy this link.'));
    });
});
