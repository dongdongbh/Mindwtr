import { clearIdleSyncCycleSnapshot } from '@mindwtr/core';

export type DesktopIdleSnapshotDropReason = 'data-version' | 'local-api-event' | 'external-change' | 'unverified';

let externalEpoch = 0;
let localApiListenerActive = false;
let snapshotDataVersion: number | null = null;
let snapshotEpoch: number | null = null;
let snapshotActive = false;
let lastDroppedReason: DesktopIdleSnapshotDropReason | null = null;

export const getDesktopIdleSnapshotEpoch = (): number => externalEpoch;

export const setDesktopLocalApiListenerActive = (active: boolean): void => {
    localApiListenerActive = active;
    if (!active) {
        invalidateDesktopIdleSnapshot('external-change');
    }
};

export const recordDesktopIdleSnapshotRead = (dataVersion: number | null, epochBeforeRead: number): void => {
    if (
        !localApiListenerActive
        || dataVersion === null
        || !Number.isFinite(dataVersion)
        || epochBeforeRead !== externalEpoch
    ) {
        snapshotDataVersion = null;
        snapshotEpoch = null;
        snapshotActive = false;
        return;
    }
    snapshotDataVersion = dataVersion;
    snapshotEpoch = epochBeforeRead;
    snapshotActive = true;
    lastDroppedReason = null;
};

export const invalidateDesktopIdleSnapshot = (reason: DesktopIdleSnapshotDropReason): boolean => {
    externalEpoch += 1;
    const hadSnapshot = snapshotActive;
    snapshotDataVersion = null;
    snapshotEpoch = null;
    snapshotActive = false;
    clearIdleSyncCycleSnapshot();
    if (hadSnapshot) {
        lastDroppedReason = reason;
    }
    return hadSnapshot;
};

export const consumeDesktopIdleSnapshotDropReason = (): DesktopIdleSnapshotDropReason | null => {
    const reason = lastDroppedReason;
    lastDroppedReason = null;
    return reason;
};

export const checkDesktopIdleSnapshotFresh = async (
    readDataVersion: () => Promise<number | null>,
): Promise<{ fresh: true } | { fresh: false; reason: DesktopIdleSnapshotDropReason }> => {
    if (!localApiListenerActive || !snapshotActive || snapshotDataVersion === null || snapshotEpoch === null) {
        const reason = consumeDesktopIdleSnapshotDropReason() ?? 'unverified';
        clearIdleSyncCycleSnapshot();
        snapshotDataVersion = null;
        snapshotEpoch = null;
        snapshotActive = false;
        return { fresh: false, reason };
    }
    if (snapshotEpoch !== externalEpoch) {
        invalidateDesktopIdleSnapshot('local-api-event');
        return { fresh: false, reason: consumeDesktopIdleSnapshotDropReason() ?? 'local-api-event' };
    }
    let currentVersion: number | null = null;
    try {
        currentVersion = await readDataVersion();
    } catch {
        invalidateDesktopIdleSnapshot('unverified');
        return { fresh: false, reason: consumeDesktopIdleSnapshotDropReason() ?? 'unverified' };
    }
    if (currentVersion === null || !Number.isFinite(currentVersion)) {
        invalidateDesktopIdleSnapshot('unverified');
        return { fresh: false, reason: consumeDesktopIdleSnapshotDropReason() ?? 'unverified' };
    }
    if (snapshotEpoch !== externalEpoch) {
        invalidateDesktopIdleSnapshot('local-api-event');
        return { fresh: false, reason: consumeDesktopIdleSnapshotDropReason() ?? 'local-api-event' };
    }
    if (currentVersion !== snapshotDataVersion) {
        invalidateDesktopIdleSnapshot('data-version');
        return { fresh: false, reason: consumeDesktopIdleSnapshotDropReason() ?? 'data-version' };
    }
    return { fresh: true };
};

export const resetDesktopIdleSnapshotGuardForTests = (): void => {
    externalEpoch = 0;
    localApiListenerActive = false;
    snapshotDataVersion = null;
    snapshotEpoch = null;
    snapshotActive = false;
    lastDroppedReason = null;
    clearIdleSyncCycleSnapshot();
};
