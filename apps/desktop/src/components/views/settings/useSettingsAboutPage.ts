import { useCallback, useEffect, useMemo, useState } from 'react';
import { shouldCheckForAppUpdate } from '@mindwtr/core';

import {
    APP_STORE_LISTING_URL,
    CHOCOLATEY_PACKAGE_URL,
    checkForUpdates,
    compareVersions,
    downloadCheckedUpdate,
    getFlatpakInstallChannel,
    HOMEBREW_CASK_URL,
    MS_STORE_UPDATES_URL,
    normalizeInstallSource,
    UpdateRateLimitedError,
    WINGET_PACKAGE_URL,
    type InstallSource,
    type UpdateInfo,
} from '../../../lib/update-service';
import {
    buildLinuxPostDownloadNotice,
    canDownloadRecommendedUpdate,
    resolveLinuxFlavor,
    resolvePreferredDownloadUrl,
    resolveRecommendedDownload,
} from './update-platform';
import {
    getInstallSourceOrFallback,
    getLinuxDistro,
    isTauriRuntime,
    type LinuxDistroInfo,
} from '../../../lib/runtime';
import { isAutoUpdateCheckAllowed } from '../../../lib/desktop-update-targets';
import { reportError } from '../../../lib/report-error';
import { resolveDesktopAnalyticsVersion } from '../../../lib/analytics-heartbeat';
import { version as pkgVersion } from '../../../../package.json';
import { getLogPath, logError } from '../../../lib/app-log';
import { measureSettingsOpenStep } from '../../../lib/settings-open-diagnostics';
import type { SettingsLabels } from './labels';
import type { SettingsAboutPageProps } from './SettingsAboutPage';
import type { RecommendedDownload, SettingsUpdateModalProps } from './SettingsUpdateModal';

const UPDATE_BADGE_AVAILABLE_KEY = 'mindwtr-update-available';
const UPDATE_BADGE_LAST_CHECK_KEY = 'mindwtr-update-last-check';
const UPDATE_BADGE_LATEST_KEY = 'mindwtr-update-latest';

type UseSettingsAboutPageOptions = {
    t: SettingsLabels;
};

type UseSettingsAboutPageResult = {
    aboutPageProps: Omit<SettingsAboutPageProps, 't' | 'feedbackConfigured' | 'onSubmitFeedback'>;
    hasUpdateBadge: boolean;
    logPath: string;
    updateModalProps: Omit<SettingsUpdateModalProps, 't'>;
};

export function useSettingsAboutPage({
    t,
}: UseSettingsAboutPageOptions): UseSettingsAboutPageResult {
    const isTauri = isTauriRuntime();
    const [appVersion, setAppVersion] = useState('0.1.0');
    const [logPath, setLogPath] = useState('');
    const [installSource, setInstallSource] = useState<InstallSource>('unknown');


    const [installSourceResolved, setInstallSourceResolved] = useState(false);
    const [installChannel, setInstallChannel] = useState<string | null>(null);
    const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
    const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
    const [updateError, setUpdateError] = useState<string | null>(null);
    const [updateNotice, setUpdateNotice] = useState<string | null>(null);
    const [showUpdateModal, setShowUpdateModal] = useState(false);
    const [isDownloadingUpdate, setIsDownloadingUpdate] = useState(false);
    const [downloadNotice, setDownloadNotice] = useState<string | null>(null);
    const [uncheckedDownloadUrl, setUncheckedDownloadUrl] = useState<string | null>(null);
    const [linuxDistro, setLinuxDistro] = useState<LinuxDistroInfo | null>(null);
    const [hasUpdateBadge, setHasUpdateBadge] = useState(false);

    const persistUpdateBadge = useCallback((next: boolean, latestVersion?: string) => {
        setHasUpdateBadge(next);
        try {
            localStorage.setItem(
                UPDATE_BADGE_AVAILABLE_KEY,
                next ? 'true' : 'false',
            );
            if (next && latestVersion) {
                localStorage.setItem(UPDATE_BADGE_LATEST_KEY, latestVersion);
            } else {
                localStorage.removeItem(UPDATE_BADGE_LATEST_KEY);
            }
        } catch (error) {
            reportError('Failed to persist update badge state', error);
        }
    }, []);

    useEffect(() => {
        if (!isTauri) {
            setInstallSource('github-release');
            setInstallChannel(null);
            setInstallSourceResolved(true);
            return;
        }
        let cancelled = false;
        (async () => {
            try {
                const rawSource = await measureSettingsOpenStep('install-source', () =>
                    getInstallSourceOrFallback('unknown'),
                );
                const source = normalizeInstallSource(rawSource);
                const channel = getFlatpakInstallChannel(rawSource);
                if (!cancelled) {
                    setInstallSource(source);
                    setInstallChannel(channel);
                    setInstallSourceResolved(true);
                }
            } catch (error) {
                if (!cancelled) {
                    setInstallSource('unknown');
                    setInstallChannel(null);
                    setInstallSourceResolved(true);
                }
                reportError('Failed to detect install source', error);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [isTauri]);

    useEffect(() => {
        if (!isTauri) {


            const releaseVersion = String(import.meta.env.VITE_RELEASE_VERSION || '').trim().replace(/^v/i, '');
            setAppVersion(releaseVersion || pkgVersion || 'web');
            return;
        }

        let cancelled = false;
        const timer = window.setTimeout(() => {
            if (cancelled) return;
            measureSettingsOpenStep('app-version', async () => {
                const { getVersion } = await import('@tauri-apps/api/app');
                return resolveDesktopAnalyticsVersion(await getVersion());
            })
                .then((version) => {
                    if (!cancelled) setAppVersion(version);
                })
                .catch((error) => reportError('Failed to read app version', error));

            measureSettingsOpenStep('linux-distro', () => getLinuxDistro())
                .then((distro) => {
                    if (cancelled) return;
                    setLinuxDistro(distro);
                })
                .catch((error) => reportError('Failed to read system paths', error));

            measureSettingsOpenStep('log-path', () => getLogPath())
                .then((path) => {
                    if (path && !cancelled) setLogPath(path);
                })
                .catch((error) => reportError('Failed to read log path', error));
        }, 0);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [isTauri]);

    useEffect(() => {
        if (!isTauri || !appVersion || appVersion === 'web') return;
        try {
            const storedAvailable = localStorage.getItem(UPDATE_BADGE_AVAILABLE_KEY);
            const storedLatest = localStorage.getItem(UPDATE_BADGE_LATEST_KEY);
            if (
                storedAvailable === 'true' &&
                storedLatest &&
                compareVersions(storedLatest, appVersion) > 0
            ) {
                setHasUpdateBadge(true);
                return;
            }
            setHasUpdateBadge(false);
            if (storedAvailable === 'true') {
                localStorage.setItem(UPDATE_BADGE_AVAILABLE_KEY, 'false');
                localStorage.removeItem(UPDATE_BADGE_LATEST_KEY);
            }
        } catch (error) {
            reportError('Failed to read update badge state', error);
        }
    }, [appVersion, installSource, isTauri]);

    useEffect(() => {
        if (!isTauri || !appVersion || appVersion === 'web') return;


        if (!installSourceResolved) return;
        if (!isAutoUpdateCheckAllowed(installSource)) return;
        let lastCheck: string | null = null;
        try {
            lastCheck = localStorage.getItem(UPDATE_BADGE_LAST_CHECK_KEY);
        } catch (error) {
            reportError('Failed to read update check timestamp', error);
        }
        if (!shouldCheckForAppUpdate(lastCheck)) return;
        try {
            localStorage.setItem(UPDATE_BADGE_LAST_CHECK_KEY, String(Date.now()));
        } catch (error) {
            reportError('Failed to persist update check timestamp', error);
        }
        let cancelled = false;
        (async () => {
            try {
                const info = await measureSettingsOpenStep(
                    'background-update-check',
                    () => checkForUpdates(appVersion, { installSource }),
                );
                if (cancelled) return;
                if (info.hasUpdate) {
                    persistUpdateBadge(true, info.latestVersion);
                } else {
                    persistUpdateBadge(false);
                }
            } catch (error) {
                void logError(error, { scope: 'updates', step: 'Background update check failed' });
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [appVersion, installSource, installSourceResolved, isTauri, persistUpdateBadge]);

    const openLink = useCallback(async (url: string): Promise<boolean> => {
        const nextUrl = url.trim();
        let openError: unknown = null;
        if (isTauri) {
            try {
                const { open } = await import('@tauri-apps/plugin-shell');
                await open(nextUrl);
                return true;
            } catch (error) {
                openError = error;
            }
        }

        const opened = window.open(nextUrl, '_blank', 'noopener,noreferrer');
        if (!opened) {
            reportError(
                'Failed to open external link',
                openError ?? new Error('Popup blocked'),
            );
            return false;
        }
        return true;
    }, [isTauri]);

    const linuxFlavor = useMemo(() => resolveLinuxFlavor(linuxDistro), [linuxDistro]);
    const linuxPostDownloadNotice = useMemo(
        () =>
            buildLinuxPostDownloadNotice({
                downloadAURHint: t.downloadAURHint,
                installSource,
                linuxFlavor,
                linuxUpdateHint: t.linuxUpdateHint,
            }),
        [installSource, linuxFlavor, t.downloadAURHint, t.linuxUpdateHint],
    );
    const recommendedDownload = useMemo<RecommendedDownload | null>(
        () =>
            resolveRecommendedDownload({
                installSource,
                linuxFlavor,
                linuxArch: linuxDistro?.arch,
                updateInfo,
            }),
        [installSource, linuxDistro?.arch, linuxFlavor, updateInfo],
    );
    const preferredDownloadUrl = useMemo(
        () =>
            resolvePreferredDownloadUrl({
                installSource,
                linuxFlavor,
                recommendedDownload,
                updateInfo,
            }),
        [installSource, linuxFlavor, recommendedDownload, updateInfo],
    );

    const isArchLinuxUpdate =
        updateInfo?.platform === 'linux' && linuxFlavor === 'arch';
    const canDownloadUpdate = useMemo(
        () =>
            canDownloadRecommendedUpdate({
                installSource,
                isArchLinuxUpdate,
                preferredDownloadUrl,
            }),
        [installSource, isArchLinuxUpdate, preferredDownloadUrl],
    );

    const handleCheckUpdates = useCallback(async () => {
        setIsCheckingUpdate(true);
        setUpdateInfo(null);
        setUncheckedDownloadUrl(null);
        setUpdateError(null);
        setUpdateNotice(null);
        try {
            try {
                localStorage.setItem(UPDATE_BADGE_LAST_CHECK_KEY, String(Date.now()));
            } catch (error) {
                reportError('Failed to persist update check timestamp', error);
            }
            const info = await checkForUpdates(appVersion, { installSource });
            if (!info || !info.hasUpdate) {
                setUpdateNotice(t.upToDate);
                persistUpdateBadge(false);
                return;
            }
            setUpdateInfo(info);
            persistUpdateBadge(true, info.latestVersion);
            if (info.platform === 'linux' && linuxFlavor === 'arch') {
                setDownloadNotice(t.downloadAURHint);
            } else if (
                info.platform === 'macos' &&
                (installSource === 'direct'
                    || installSource === 'github-release'
                    || installSource === 'unknown')
            ) {
                setDownloadNotice(
                    'Recommended on macOS: brew update && brew upgrade --cask mindwtr',
                );
            } else {
                setDownloadNotice(null);
            }
            setIsDownloadingUpdate(false);
            setShowUpdateModal(true);
        } catch (error) {
            const isRateLimited = error instanceof UpdateRateLimitedError;
            reportError('Update check failed', error, {
                userMessage: isRateLimited ? t.updateRateLimited : undefined,
            });
            setUpdateError(isRateLimited ? t.updateRateLimited : String(error));
        } finally {
            setIsCheckingUpdate(false);
        }
    }, [appVersion, installSource, linuxFlavor, persistUpdateBadge, t.downloadAURHint, t.updateRateLimited, t.upToDate]);

    const handleDownloadUpdate = useCallback(async () => {
        const targetUrl = preferredDownloadUrl;
        if (installSource === 'microsoft-store') {
            await openLink(MS_STORE_UPDATES_URL);
            setDownloadNotice(t.storeUpdateHint);
            return;
        }
        if (installSource === 'mac-app-store') {
            const opened = await openLink(APP_STORE_LISTING_URL);
            setDownloadNotice(opened ? 'Update via App Store.' : t.downloadFailed);
            return;
        }
        if (installSource === 'homebrew') {
            await openLink(HOMEBREW_CASK_URL);
            setDownloadNotice(
                'Update via Homebrew: brew update && brew upgrade --cask mindwtr',
            );
            return;
        }
        if (installSource === 'winget') {
            await openLink(WINGET_PACKAGE_URL);
            setDownloadNotice(
                'Update via winget: winget upgrade --id dongdongbh.Mindwtr --exact',
            );
            return;
        }
        if (installSource === 'scoop') {
            setDownloadNotice('Update via Scoop: scoop update mindwtr');
            return;
        }
        if (installSource === 'chocolatey') {
            await openLink(CHOCOLATEY_PACKAGE_URL);
            setDownloadNotice('Update via Chocolatey: choco upgrade mindwtr');
            return;
        }
        if (updateInfo?.platform === 'macos') {
            const opened = await openLink(HOMEBREW_CASK_URL);
            setDownloadNotice(
                opened
                    ? 'Recommended on macOS: brew update && brew upgrade --cask mindwtr'
                    : t.downloadFailed,
            );
            return;
        }
        if (updateInfo?.platform === 'linux' && linuxFlavor === 'arch') {
            setDownloadNotice(linuxPostDownloadNotice);
            return;
        }
        if (!targetUrl) {
            setDownloadNotice(t.downloadFailed);
            return;
        }
        const isReleaseFile = updateInfo?.assets.some((asset) => asset.url === targetUrl);
        const checksFile = isReleaseFile && uncheckedDownloadUrl !== targetUrl;
        setIsDownloadingUpdate(true);
        setDownloadNotice(checksFile ? t.downloadChecking : t.downloadStarting);

        try {
            if (checksFile) {
                const download = await downloadCheckedUpdate(targetUrl, updateInfo?.assets ?? [])
                    .catch((error) => {
                        reportError('Checksum verification failed unexpectedly', error);
                        return { outcome: 'unavailable' as const };
                    });
                if (download.outcome !== 'verified') {
                    if (download.outcome === 'unavailable') setUncheckedDownloadUrl(targetUrl);
                    setDownloadNotice(
                        download.outcome === 'mismatch' ? t.downloadChecksumMismatch : t.downloadUnchecked,
                    );
                    return;
                }
                const { path } = download;
                const savedNotice = t.downloadSaved.replace('{path}', () => path);
                setDownloadNotice(
                    updateInfo?.platform === 'linux'
                        ? `${savedNotice} ${linuxPostDownloadNotice}`
                        : savedNotice,
                );
                return;
            }
            const opened = await openLink(targetUrl);
            if (!opened) {
                setDownloadNotice(t.downloadFailed);
                return;
            }
            if (updateInfo?.platform === 'linux') {
                setDownloadNotice(linuxPostDownloadNotice);
            } else {
                setDownloadNotice(t.downloadStarted);
            }
        } catch (error) {
            reportError('Failed to open update URL', error);
            setDownloadNotice(t.downloadFailed);
        } finally {
            setIsDownloadingUpdate(false);
        }
    }, [
        installSource,
        linuxFlavor,
        linuxPostDownloadNotice,
        openLink,
        preferredDownloadUrl,
        t.downloadChecking,
        t.downloadChecksumMismatch,
        t.downloadFailed,
        t.downloadSaved,
        t.downloadStarted,
        t.downloadStarting,
        t.downloadUnchecked,
        t.storeUpdateHint,
        uncheckedDownloadUrl,
        updateInfo,
    ]);

    const installChannelDisplay = useMemo(() => {
        if (installSource === 'portable') return 'Portable';
        if (installSource === 'scoop') return 'Scoop';
        if (installSource === 'chocolatey') return 'Chocolatey';
        if (installSource !== 'flatpak') return null;
        if (!installChannel) return 'Flatpak';
        return `Flatpak (${installChannel})`;
    }, [installChannel, installSource]);

    const updateActionLabel =
        installSource === 'microsoft-store'
            ? t.checkStoreUpdates
            : t.checkForUpdates;

    return {
        aboutPageProps: {
            appVersion,


            updatesSupported: isTauri,
            installChannel: installChannelDisplay,
            isCheckingUpdate,
            onCheckUpdates: handleCheckUpdates,
            onOpenLink: openLink,
            updateActionLabel,
            updateError,
            updateNotice,
        },
        hasUpdateBadge,
        logPath,
        updateModalProps: {
            canDownload: canDownloadUpdate,
            downloadNotice,
            isDownloading: isDownloadingUpdate,
            isOpen: showUpdateModal,
            linuxFlavor,
            onClose: () => {
                setShowUpdateModal(false);
                setIsDownloadingUpdate(false);
                setDownloadNotice(null);
            },
            onDownload: handleDownloadUpdate,
            recommendedDownload,
            updateInfo,
        },
    };
}
