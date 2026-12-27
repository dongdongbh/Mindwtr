import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSettingsAboutPage } from './useSettingsAboutPage';
import { getEnglishSettingsLabels } from './labels';
import { UpdateRateLimitedError } from '../../../lib/update-service';

const runtimeMock = vi.hoisted(() => ({
    isTauriRuntime: vi.fn(() => true),
    getInstallSourceOrFallback: vi.fn<() => Promise<string>>(),
}));

const updateServiceMock = vi.hoisted(() => ({
    checkForUpdates: vi.fn(async (): Promise<unknown> => ({ hasUpdate: false })),
    downloadCheckedUpdate: vi.fn(),
}));

const shellOpen = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: shellOpen }));

vi.mock('../../../lib/runtime', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/runtime')>()),
    isTauriRuntime: runtimeMock.isTauriRuntime,
    getInstallSourceOrFallback: runtimeMock.getInstallSourceOrFallback,
}));

vi.mock('../../../lib/update-service', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/update-service')>()),
    checkForUpdates: updateServiceMock.checkForUpdates,
    downloadCheckedUpdate: updateServiceMock.downloadCheckedUpdate,
}));

vi.mock('@tauri-apps/api/app', () => ({
    getVersion: vi.fn(async () => '1.0.0'),
}));

vi.mock('@tauri-apps/api/core', () => ({
    invoke: vi.fn(async () => null),
}));

const logErrorMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../../../lib/app-log', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../lib/app-log')>()),
    getLogPath: vi.fn(async () => ''),
    logError: logErrorMock,
}));

const reportErrorMock = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/report-error', () => ({ reportError: reportErrorMock }));

function Harness() {
    useSettingsAboutPage({ t: getEnglishSettingsLabels() });
    return null;
}

type AboutPageResult = ReturnType<typeof useSettingsAboutPage>;

function CaptureHarness({ onResult }: { onResult: (result: AboutPageResult) => void }) {
    onResult(useSettingsAboutPage({ t: getEnglishSettingsLabels() }));
    return null;
}

describe('useSettingsAboutPage background update check', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
    });

    it('stays offline until install source detection identifies a quiet channel', async () => {


        let resolveSource: (value: string) => void = () => {};
        runtimeMock.getInstallSourceOrFallback.mockImplementation(
            () => new Promise<string>((resolve) => { resolveSource = resolve; }),
        );

        render(<Harness />);


        await waitFor(() => expect(runtimeMock.getInstallSourceOrFallback).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(updateServiceMock.checkForUpdates).not.toHaveBeenCalled();

        resolveSource('scoop');
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(updateServiceMock.checkForUpdates).not.toHaveBeenCalled();
    });

    it('runs the background check once detection resolves a non-quiet channel', async () => {
        runtimeMock.getInstallSourceOrFallback.mockResolvedValue('winget');

        render(<Harness />);

        await waitFor(() => expect(updateServiceMock.checkForUpdates).toHaveBeenCalledTimes(1));
        expect(updateServiceMock.checkForUpdates).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ installSource: 'winget' }),
        );
    });

    it('checks again when the stored check lies a year ahead of a corrected clock, but not twice in a day', async () => {
        const dayMs = 24 * 60 * 60 * 1000;
        runtimeMock.getInstallSourceOrFallback.mockResolvedValue('winget');
        window.localStorage.setItem('mindwtr-update-last-check', String(Date.now() + 365 * dayMs));
        const first = render(<Harness />);
        await waitFor(() => expect(updateServiceMock.checkForUpdates).toHaveBeenCalledTimes(1));
        first.unmount();
        render(<Harness />);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(updateServiceMock.checkForUpdates).toHaveBeenCalledTimes(1);
    });

    it('only logs a failed background check, but reports a failed check from the button and shows it on the page', async () => {
        const offline = new TypeError('Load failed');
        runtimeMock.getInstallSourceOrFallback.mockResolvedValue('winget');
        updateServiceMock.checkForUpdates.mockRejectedValue(offline);

        let result!: AboutPageResult;
        render(<CaptureHarness onResult={(value) => { result = value; }} />);
        await waitFor(() => expect(logErrorMock).toHaveBeenCalledWith(offline, {
            scope: 'updates', step: 'Background update check failed',
        }));
        expect(reportErrorMock).not.toHaveBeenCalled();
        expect(result.aboutPageProps.updateError).toBeNull();

        await act(async () => { await result.aboutPageProps.onCheckUpdates(); });
        expect(reportErrorMock).toHaveBeenCalledExactlyOnceWith('Update check failed', offline, { userMessage: undefined });
        expect(result.aboutPageProps.updateError).toContain('Load failed');
    });

    it('reports the localized copy, not the error message, when the check is rate-limited', async () => {
        const labels = getEnglishSettingsLabels();
        runtimeMock.getInstallSourceOrFallback.mockResolvedValue('scoop');
        updateServiceMock.checkForUpdates.mockRejectedValue(new UpdateRateLimitedError());

        let result!: AboutPageResult;
        render(<CaptureHarness onResult={(value) => { result = value; }} />);
        await waitFor(() => expect(result).toBeDefined());

        await result.aboutPageProps.onCheckUpdates();

        expect(reportErrorMock).toHaveBeenCalledWith(
            'Update check failed',
            expect.any(UpdateRateLimitedError),
            { userMessage: labels.updateRateLimited },
        );

        expect(labels.updateRateLimited).not.toBe(new UpdateRateLimitedError().message);
    });
});

describe('useSettingsAboutPage update download', () => {
    const url = 'https://github.com/dongdongbh/Mindwtr/releases/download/v9.9.9/mindwtr_9.9.9_x64-setup.exe';
    const labels = getEnglishSettingsLabels();
    let result!: AboutPageResult;

    const openUpdate = async () => {
        render(<CaptureHarness onResult={(value) => { result = value; }} />);
        await waitFor(() => expect(runtimeMock.getInstallSourceOrFallback).toHaveBeenCalled());
        await act(async () => { await result.aboutPageProps.onCheckUpdates(); });
        await waitFor(() => expect(result.updateModalProps.canDownload).toBe(true));
    };
    const pressDownload = () => act(async () => { await result.updateModalProps.onDownload(); });

    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        runtimeMock.getInstallSourceOrFallback.mockResolvedValue('direct');
        updateServiceMock.checkForUpdates.mockResolvedValue({
            hasUpdate: true, currentVersion: '1.0.0', latestVersion: '9.9.9', platform: 'windows',
            releaseUrl: 'https://github.com/dongdongbh/Mindwtr/releases/latest', downloadUrl: url,
            assets: [{ name: 'mindwtr_9.9.9_x64-setup.exe', url }],
        });
    });

    it('says where the checked file is and does not download it again in the browser', async () => {
        updateServiceMock.downloadCheckedUpdate.mockResolvedValue({ outcome: 'verified', path: 'C:\\Downloads\\$&.exe' });
        await openUpdate();
        await pressDownload();
        expect(result.updateModalProps.downloadNotice).toBe('The file was checked and saved: C:\\Downloads\\$&.exe');
        expect(shellOpen).not.toHaveBeenCalled();
    });

    it('stops on a file that does not match', async () => {
        updateServiceMock.downloadCheckedUpdate.mockResolvedValue({ outcome: 'mismatch' });
        await openUpdate();
        await pressDownload();
        expect(result.updateModalProps.downloadNotice).toBe(labels.downloadChecksumMismatch);
        expect(shellOpen).not.toHaveBeenCalled();
    });

    it.each([
        ['has no checksum', () => updateServiceMock.downloadCheckedUpdate.mockResolvedValue({ outcome: 'unavailable' })],
        ['fails', () => updateServiceMock.downloadCheckedUpdate.mockRejectedValue(new Error('offline'))],
    ])('says so when the check %s, and opens the browser only on the next press', async (_name, arrange) => {
        arrange();
        await openUpdate();
        await pressDownload();
        expect(result.updateModalProps.downloadNotice).toBe(labels.downloadUnchecked);
        expect(labels.downloadUnchecked).toBeTruthy();
        expect(shellOpen).not.toHaveBeenCalled();
        await pressDownload();
        expect(shellOpen).toHaveBeenCalledWith(url);
        expect(updateServiceMock.downloadCheckedUpdate).toHaveBeenCalledTimes(1);
    });
});

describe('useSettingsAboutPage web build', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
    });

    it('reports a real version and no updater on the web build (was "vweb")', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(false);
        let latest: AboutPageResult | null = null;
        render(<CaptureHarness onResult={(result) => { latest = result; }} />);
        await waitFor(() => {
            expect(latest!.aboutPageProps.appVersion).toMatch(/^\d+\.\d+\.\d+/);
        });
        expect(latest!.aboutPageProps.appVersion).not.toBe('web');
        expect(latest!.aboutPageProps.updatesSupported).toBe(false);
        expect(updateServiceMock.checkForUpdates).not.toHaveBeenCalled();
    });

    it('keeps the updater available in the native desktop app', async () => {
        runtimeMock.isTauriRuntime.mockReturnValue(true);
        let latest: AboutPageResult | null = null;
        render(<CaptureHarness onResult={(result) => { latest = result; }} />);
        await waitFor(() => {
            expect(latest!.aboutPageProps.updatesSupported).toBe(true);
        });
    });
});
