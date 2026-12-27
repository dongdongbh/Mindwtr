import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useTaskStore } from '@mindwtr/core';
import { useSettingsAdvancedPage } from './useSettingsAdvancedPage';

const native = vi.hoisted(() => ({
    rendering: vi.fn(async () => ({ disableHardwareAcceleration: false })),
    status: vi.fn(async () => ({ enabled: false, running: false, port: 3000, url: null, error: null })),
    testProxy: vi.fn(),
}));
vi.mock('../../../lib/tauri-http', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../../lib/tauri-http')>(),
    testNetworkProxy: native.testProxy,
}));
vi.mock('../../../lib/desktop-rendering', () => ({
    getDesktopRenderingConfig: native.rendering,
    setDesktopRenderingConfig: vi.fn(),
}));
vi.mock('../../../lib/local-api-server', () => ({
    DEFAULT_LOCAL_API_PORT: 3000,
    getLocalApiServerStatus: native.status,
    normalizeLocalApiPortInput: vi.fn(),
    setLocalApiServerConfig: vi.fn(),
}));

describe('useSettingsAdvancedPage resource loading', () => {
    it('defers native reads and does not reload over a port draft on rerender', async () => {
        const { result, rerender } = renderHook(({ loadEnabled }) => useSettingsAdvancedPage({
            loadEnabled, isTauri: true, showSaved: vi.fn(),
            t: { localApiPortInvalid: 'Invalid port', networkProxyInvalid: 'Invalid proxy' },
        }), { initialProps: { loadEnabled: false } });
        expect(native.rendering).not.toHaveBeenCalled();
        expect(native.status).not.toHaveBeenCalled();
        rerender({ loadEnabled: true });
        await waitFor(() => expect(result.current.localApiPortInput).toBe('3000'));
        await act(async () => {});
        act(() => result.current.onLocalApiPortInputChange('3456'));
        rerender({ loadEnabled: true });
        expect(result.current.localApiPortInput).toBe('3456');
        expect(native.rendering).toHaveBeenCalledTimes(1);
        expect(native.status).toHaveBeenCalledTimes(1);
    });
});

describe('useSettingsAdvancedPage proxy test', () => {
    const renderPage = async () => {
        native.testProxy.mockReset();
        const view = renderHook(() => useSettingsAdvancedPage({
            loadEnabled: false, isTauri: true, showSaved: vi.fn(),
            t: { localApiPortInvalid: 'Invalid port', networkProxyInvalid: 'Invalid proxy' },
        }));
        await act(async () => {});
        return view.result;
    };

    it('tests the typed address without saving it', async () => {
        const page = await renderPage();
        native.testProxy.mockResolvedValue('works');
        act(() => page.current.onNetworkProxyUrlChange(' http://proxy.local:8080 '));
        await act(async () => { await page.current.onTestNetworkProxy(); });
        expect(native.testProxy).toHaveBeenCalledWith('http://proxy.local:8080');
        expect(page.current.networkProxyTestState).toBe('works');
        expect(useTaskStore.getState().settings?.network?.proxyUrl).toBeUndefined();
    });

    it('says the test failed when the native check cannot run', async () => {
        const page = await renderPage();
        native.testProxy.mockRejectedValue(new Error('no native check'));
        act(() => page.current.onNetworkProxyUrlChange('http://proxy.local:8080'));
        await act(async () => { await page.current.onTestNetworkProxy(); });
        expect(page.current.networkProxyTestState).toBe('failed');
    });

    it('drops the answer for an address that was edited meanwhile', async () => {
        const page = await renderPage();
        let answer: (outcome: string) => void = () => {};
        native.testProxy.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        act(() => page.current.onNetworkProxyUrlChange('http://proxy.local:8080'));
        let pending: unknown;
        act(() => { pending = page.current.onTestNetworkProxy(); });
        expect(page.current.networkProxyTestState).toBe('testing');
        act(() => page.current.onNetworkProxyUrlChange('http://proxy.local:9090'));
        await act(async () => { answer('works'); await pending; });
        expect(page.current.networkProxyTestState).toBe('idle');
    });

    it('does not send an address that is not a proxy URL', async () => {
        const page = await renderPage();
        act(() => page.current.onNetworkProxyUrlChange('proxy.local'));
        await act(async () => { await page.current.onTestNetworkProxy(); });
        expect(native.testProxy).not.toHaveBeenCalled();
        expect(page.current.networkProxyTestState).toBe('idle');
    });
});
