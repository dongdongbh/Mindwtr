


import { generateDicewarePassphrase } from './diceware';
import { SYNC_CRYPTO_FORMAT_VERSION, SyncCryptoAuthError, SyncCryptoUnsupportedError } from './sync-crypto';
import type { AppData } from './types';
import {
    SYNC_ENCRYPTION_BACKEND_INCOMPATIBLE,
    SyncEncryptionTerminalError,
    SyncEncryptionRemoteConflictError,
    isSyncEncryptionReconciliationRequiredError,
    isSyncEncryptionRemoteVersionUnavailableError,
    type SyncEncryptionState,
    type SyncEncryptionStatus,
    type SyncEncryptionTransitionKind,
    type SyncEncryptionTransitionProgress,
    type SyncEncryptionUpgradeReconciliationDetails,
} from './sync-encryption';

type Translate = (key: string) => string;


export type SyncEncryptionCardError =
    | 'mismatch'
    | 'wrong-passphrase'
    | 'rotation-first'
    | 'backend-required'
    | 'backend-incompatible'
    | 'transition-incomplete'
    | 'legacy-upgrade-required'
    | 'reconciliation-required'
    | 'trusted-local-required'
    | 'generic';

export type SyncEncryptionCardFlow = 'none' | 'enable' | 'change' | 'disable' | 'unlock' | 'abandon' | 'upgrade';
export type SyncEncryptionCardWarning = 'cleanup-deferred' | 'file-cleanup-deferred' | 'no-encrypted-remote';
export type SyncEncryptionPassphraseField = 'current' | 'next' | 'confirm';

type TransitionOptions = {
    appData?: AppData | null;
    onProgress?: (progress: SyncEncryptionTransitionProgress) => void;
    allowTrustedLocalPublish?: boolean;
};


export type SyncEncryptionCardHost = {
    getStatus(): Promise<SyncEncryptionStatus>;
    isBackendPending(): Promise<boolean>;
    enable(passphrase: string, options: TransitionOptions): Promise<void>;
    upgrade(passphrase: string, options: TransitionOptions): Promise<void>;
    change(current: string, next: string, options: TransitionOptions): Promise<void>;
    disable(options: TransitionOptions): Promise<void>;
    provide(passphrase: string): Promise<'ok' | 'wrong-passphrase' | 'no-encrypted-remote'>;
    decline(): Promise<void>;

    abandon(): Promise<unknown>;

    recheck(): Promise<unknown>;
    isCleanupDeferredError(error: unknown): error is Error & { cleanupKind?: string; outcome?: unknown };
    randomBytes(length: number): Uint8Array;

    appData(): AppData | null;
    logSettingsError(error: unknown): void;
};

export type SyncEncryptionCardState = {
    state: SyncEncryptionState | null;
    stateUnavailable: boolean;

    incompleteTransition: boolean;

    incompleteTransitionKind: SyncEncryptionTransitionKind | null;


    partlyEncrypted: boolean;
    confirmedFormatVersion: number | null;
    flow: SyncEncryptionCardFlow;
    busy: boolean;
    progress: SyncEncryptionTransitionProgress | null;
    error: SyncEncryptionCardError | null;
    warning: SyncEncryptionCardWarning | null;
    upgradeReconciliation: SyncEncryptionUpgradeReconciliationDetails | null;
    currentPassphrase: string;
    nextPassphrase: string;
    confirmPassphrase: string;
    revealed: boolean;
    generated: boolean;


    pendingFirstSync: boolean;
};

const INITIAL_STATE: SyncEncryptionCardState = {
    state: null,
    stateUnavailable: false,
    incompleteTransition: false,
    incompleteTransitionKind: null,
    partlyEncrypted: false,
    confirmedFormatVersion: null,
    flow: 'none',
    busy: false,
    progress: null,
    error: null,
    warning: null,
    upgradeReconciliation: null,
    currentPassphrase: '',
    nextPassphrase: '',
    confirmPassphrase: '',
    revealed: false,
    generated: false,
    pendingFirstSync: false,
};

const isSyncEncryptionLegacyMessage = (message: string | null | undefined): boolean => Boolean(message?.includes('SYNC_ENCRYPTION_LEGACY'));

export type SyncEncryptionUpgradeAvailabilityInput = Pick<SyncEncryptionCardState, 'state' | 'partlyEncrypted' | 'incompleteTransitionKind'>
    & Partial<Pick<SyncEncryptionCardState, 'confirmedFormatVersion' | 'error'>>
    & { lastSyncError?: string | null };

export const isSyncEncryptionUpgradeAvailable = ({
    state, partlyEncrypted, incompleteTransitionKind, confirmedFormatVersion, error, lastSyncError,
}: SyncEncryptionUpgradeAvailabilityInput): boolean => {
    if (incompleteTransitionKind === 'upgrade') return true;
    if (incompleteTransitionKind !== null || partlyEncrypted) return false;
    if (state !== 'enabled' && state !== 'remote-encrypted-no-key') return false;
    return (confirmedFormatVersion ?? 0) < SYNC_CRYPTO_FORMAT_VERSION
        || error === 'legacy-upgrade-required'
        || isSyncEncryptionLegacyMessage(lastSyncError);
};

export const classifySyncEncryptionCardFailure = (error: unknown, terminal: SyncEncryptionCardError): SyncEncryptionCardError => {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    if (message.includes('SYNC_ENCRYPTION_LEGACY')) return 'legacy-upgrade-required';
    if (message.includes('SYNC_ENCRYPTION_RECONCILIATION_REQUIRED')) return 'reconciliation-required';
    if (message.includes('SYNC_ENCRYPTION_TRUSTED_LOCAL_REQUIRED')) return 'trusted-local-required';
    if (message.includes('SYNC_ENCRYPTION_BACKEND_REQUIRED')) return 'backend-required';
    if (message.includes('SYNC_ENCRYPTION_TRANSITION_INCOMPLETE')) return 'transition-incomplete';
    if (message.includes(SYNC_ENCRYPTION_BACKEND_INCOMPATIBLE)) return 'backend-incompatible';
    if (isSyncEncryptionRemoteVersionUnavailableError(error)) return 'transition-incomplete';
    if (error instanceof SyncCryptoUnsupportedError
        || error instanceof SyncEncryptionTerminalError && error.cause instanceof SyncCryptoUnsupportedError) return 'generic';
    if (/MWENC1|SYNC_ENCRYPTION|passphrase/i.test(message)) return terminal;
    return 'generic';
};

export const syncEncryptionErrorAfterStatus = <E extends string>(error: E | null, unfinished: boolean): E | 'transition-incomplete' | null => (
    unfinished && (error === null || error === 'generic') ? 'transition-incomplete' : error
);

const SYNC_ENCRYPTION_CARD_ERROR_KEYS: Record<SyncEncryptionCardError, string> = {
    mismatch: 'settings.syncEncryptionErrorMismatch',
    'wrong-passphrase': 'settings.syncEncryptionErrorWrongPassphrase',
    'rotation-first': 'settings.syncEncryptionErrorRotationFirst',
    'backend-required': 'settings.syncEncryptionErrorBackendRequired',
    'backend-incompatible': 'settings.syncEncryptionErrorBackendIncompatible',
    'transition-incomplete': 'settings.syncEncryptionErrorTransitionIncomplete',
    'legacy-upgrade-required': 'settings.syncEncryptionErrorLegacy',
    'reconciliation-required': 'settings.syncEncryptionErrorReconciliation',
    'trusted-local-required': 'settings.syncEncryptionErrorTrustedLocal',
    generic: 'settings.syncEncryptionErrorGeneric',
};

export const classifySyncEncryptionUpgradeFailure = (error: unknown): 'wrong-passphrase' | 'generic' | 'transition-incomplete' | null => {
    const cause = error instanceof SyncEncryptionTerminalError ? error.cause : error;
    if (cause instanceof SyncCryptoAuthError) return 'wrong-passphrase';
    if (cause instanceof SyncCryptoUnsupportedError) return 'generic';
    if (error instanceof SyncEncryptionRemoteConflictError) return 'transition-incomplete';
    return null;
};


export const formatSyncEncryptionReconciliationSummary = (
    details: SyncEncryptionUpgradeReconciliationDetails | null | undefined,
    t: Translate,
): string | null => {
    if (!details) return null;
    const parts: string[] = [];
    const diff = details.documentDiff;
    if (diff) {
        const tasks = diff.localOnlyTasks + diff.remoteOnlyTasks + diff.differingTasks;
        if (tasks > 0) parts.push(t('settings.syncEncryptionReconciliationTasks').replace('{count}', String(tasks)));
        const projects = diff.localOnlyProjects + diff.remoteOnlyProjects + diff.differingProjects;
        if (projects > 0) parts.push(t('settings.syncEncryptionReconciliationProjects').replace('{count}', String(projects)));
        const sections = diff.localOnlySections + diff.remoteOnlySections + diff.differingSections;
        if (sections > 0) parts.push(t('settings.syncEncryptionReconciliationSections').replace('{count}', String(sections)));
        const areas = diff.localOnlyAreas + diff.remoteOnlyAreas + diff.differingAreas;
        if (areas > 0) parts.push(t('settings.syncEncryptionReconciliationAreas').replace('{count}', String(areas)));
        const people = diff.localOnlyPeople + diff.remoteOnlyPeople + diff.differingPeople;
        if (people > 0) parts.push(t('settings.syncEncryptionReconciliationPeople').replace('{count}', String(people)));
        if (diff.settingsDiffer) parts.push(t('settings.syncEncryptionReconciliationSettings'));
    }
    const attachments = (details.missingOrUnhashedAttachments ?? 0) + (details.mismatchedAttachments ?? 0);
    if (attachments > 0) {
        parts.push(t('settings.syncEncryptionReconciliationAttachments').replace('{count}', String(attachments)));
    }
    if (parts.length === 0) return null;
    return t('settings.syncEncryptionReconciliationSummary').replace('{details}', parts.join(', '));
};

export const getSyncEncryptionCardMessages = (
    card: Pick<SyncEncryptionCardState, 'error' | 'progress' | 'warning'> & Partial<Pick<SyncEncryptionCardState, 'upgradeReconciliation'>>,
    t: Translate,
) => {
    const { error, progress, warning, upgradeReconciliation } = card;
    const errorMessage = error ? t(SYNC_ENCRYPTION_CARD_ERROR_KEYS[error]) : null;
    const reconciliationSummary = formatSyncEncryptionReconciliationSummary(upgradeReconciliation, t);
    const progressLabel = progress
        ? `${progress.phase === 'attachments'
            ? t('settings.syncEncryptionProgressAttachments')
            : t('settings.syncEncryptionProgressDocuments')} ${progress.completed} / ${progress.total}`
        : null;
    const warningMessage = warning === 'cleanup-deferred'
        ? t('settings.syncEncryptionCleanupDeferred')
        : warning === 'file-cleanup-deferred'
            ? t('settings.syncEncryptionFileCleanupDeferred')
            : warning === 'no-encrypted-remote'
                ? t('settings.syncEncryptionNoEncryptedRemote')
                : null;
    return { errorMessage, reconciliationSummary, progressLabel, warningMessage };
};

export function createSyncEncryptionCard(host: SyncEncryptionCardHost) {
    let card = INITIAL_STATE;
    const listeners = new Set<() => void>();
    const set = (patch: Partial<SyncEncryptionCardState>) => {
        card = { ...card, ...patch };
        for (const listener of listeners) listener();
    };


    const readState = async (): Promise<{
        state: SyncEncryptionState | null;
        unavailable: boolean;
        incomplete: boolean;
        incompleteKind: SyncEncryptionTransitionKind | null;
        partly: boolean;
        confirmedFormatVersion: number | null;
    }> => {
        try {
            const status = await host.getStatus();
            return {
                state: status.state,
                unavailable: false,
                incomplete: Boolean(status.incompleteTransition),
                incompleteKind: status.incompleteTransition ?? null,
                partly: Boolean(status.partlyEncrypted),
                confirmedFormatVersion: status.confirmedFormatVersion ?? null,
            };
        } catch (failure) {
            host.logSettingsError(failure);
            return { state: null, unavailable: true, incomplete: false, incompleteKind: null, partly: false, confirmedFormatVersion: null };
        }
    };


    const refresh = (): (() => void) & { done: Promise<void> } => {
        let cancelled = false;
        const read = readState().then((next) => {
            if (!cancelled) {
                set({ state: next.state, stateUnavailable: next.unavailable, incompleteTransition: next.incomplete, incompleteTransitionKind: next.incompleteKind, partlyEncrypted: next.partly, confirmedFormatVersion: next.confirmedFormatVersion });
                set({ error: syncEncryptionErrorAfterStatus(card.error, next.incomplete) });
            }
        });
        const pending = host.isBackendPending()
            .then((backendPending) => {
                if (!cancelled) set({ pendingFirstSync: backendPending });
            })
            .catch((error) => host.logSettingsError(error));
        return Object.assign(() => {
            cancelled = true;
        }, { done: Promise.all([read, pending]).then(() => undefined) });
    };


    const clearPassphrases = () => set({
        currentPassphrase: '',
        nextPassphrase: '',
        confirmPassphrase: '',
        revealed: false,
        generated: false,
    });

    const closeFlow = () => {
        set({
            flow: 'none',
            currentPassphrase: '',
            nextPassphrase: '',
            confirmPassphrase: '',
            revealed: false,
            generated: false,
            error: null,
            upgradeReconciliation: null,
        });
    };

    const openFlow = (next: SyncEncryptionCardFlow) => {
        closeFlow();
        set({ warning: null, flow: next });
    };

    const generate = () => {
        const phrase = generateDicewarePassphrase(undefined, host.randomBytes);
        set({
            nextPassphrase: phrase,
            confirmPassphrase: phrase,
            revealed: true,
            generated: true,
            error: null,
            warning: null,
        });
    };


    const setField = (field: SyncEncryptionPassphraseField, value: string) => {
        set(field === 'current' ? { currentPassphrase: value } : field === 'next' ? { nextPassphrase: value } : { confirmPassphrase: value });
        set({ error: null });
    };

    const toggleRevealed = () => set({ revealed: !card.revealed });

    const run = async (
        operation: () => Promise<void>,
        terminal: SyncEncryptionCardError,
        classify?: (error: unknown) => SyncEncryptionCardError | null,
    ) => {
        set({ busy: true, error: null, progress: null });
        let succeeded = false;
        let cleanupDeferred: SyncEncryptionCardWarning | null = null;
        try {
            await operation();
            succeeded = true;
        } catch (failure) {
            host.logSettingsError(failure);
            if (host.isCleanupDeferredError(failure)) {
                succeeded = true;
                cleanupDeferred = failure.cleanupKind === 'file-lock'
                    ? 'file-cleanup-deferred'
                    : 'cleanup-deferred';
                set({ warning: cleanupDeferred });
            } else {
                const nextError = classify?.(failure) ?? classifySyncEncryptionCardFailure(failure, terminal);
                set({
                    error: nextError,
                    upgradeReconciliation: isSyncEncryptionReconciliationRequiredError(failure)
                        ? failure.details
                        : nextError === 'wrong-passphrase' && card.flow === 'upgrade'
                            ? card.upgradeReconciliation
                            : null,
                });
            }
        }

        const nextState = await readState();
        set({ state: nextState.state, stateUnavailable: nextState.unavailable, incompleteTransition: nextState.incomplete, incompleteTransitionKind: nextState.incompleteKind, partlyEncrypted: nextState.partly, confirmedFormatVersion: nextState.confirmedFormatVersion });
        set({ error: syncEncryptionErrorAfterStatus(card.error, nextState.incomplete) });
        set({ pendingFirstSync: await host.isBackendPending().catch(() => false) });
        set({ progress: null, busy: false });
        if (succeeded) {
            closeFlow();
            if (cleanupDeferred) set({ warning: cleanupDeferred });
        }
    };

    const onProgress = (progress: SyncEncryptionTransitionProgress) => set({ progress });

    const submitEnable = () => {
        if (card.nextPassphrase !== card.confirmPassphrase) {
            set({ error: 'mismatch' });
            return Promise.resolve();
        }
        const passphrase = card.nextPassphrase;
        return run(
            () => host.enable(passphrase, { appData: host.appData(), onProgress }),
            'generic',
        );
    };

    const submitChange = () => {
        if (card.nextPassphrase !== card.confirmPassphrase) {
            set({ error: 'mismatch' });
            return Promise.resolve();
        }
        const { currentPassphrase, nextPassphrase } = card;
        return run(
            () => host.change(currentPassphrase, nextPassphrase, { appData: host.appData(), onProgress }),
            'wrong-passphrase',
        );
    };

    const submitUpgrade = () => {
        if (card.flow !== 'upgrade' || card.busy || !card.currentPassphrase) return Promise.resolve();
        const passphrase = card.currentPassphrase;
        return run(() => host.upgrade(passphrase, { onProgress }), 'generic', classifySyncEncryptionUpgradeFailure);
    };

    const submitUpgradeTrustedLocal = () => {
        if (card.flow !== 'upgrade' || card.busy || !card.currentPassphrase || !card.upgradeReconciliation?.canPublishTrustedLocal) {
            return Promise.resolve();
        }
        const passphrase = card.currentPassphrase;
        return run(
            () => host.upgrade(passphrase, { onProgress, allowTrustedLocalPublish: true }),
            'generic',
            classifySyncEncryptionUpgradeFailure,
        );
    };

    const submitDisable = () => run(() => host.disable({ appData: host.appData(), onProgress }), 'rotation-first');

    const submitUnlock = async () => {
        set({ busy: true, error: null, warning: null });
        let accepted = false;
        let cleanupDeferred: SyncEncryptionCardWarning | null = null;
        try {
            const outcome = await host.provide(card.currentPassphrase);
            accepted = outcome === 'ok';


            if (outcome === 'no-encrypted-remote') {
                accepted = true;
                cleanupDeferred = 'no-encrypted-remote';
                set({ warning: 'no-encrypted-remote' });
            } else if (!accepted) {
                set({ error: 'wrong-passphrase' });
            }
        } catch (failure) {
            host.logSettingsError(failure);
            if (host.isCleanupDeferredError(failure)) {
                accepted = failure.outcome === 'ok';
                if (accepted) {
                    cleanupDeferred = failure.cleanupKind === 'file-lock'
                        ? 'file-cleanup-deferred'
                        : 'cleanup-deferred';
                    set({ warning: cleanupDeferred });
                } else {
                    set({ error: 'wrong-passphrase' });
                }
            } else {
                set({ error: classifySyncEncryptionCardFailure(failure, 'wrong-passphrase') });
            }
        }
        const nextState = await readState();
        if (cleanupDeferred === 'no-encrypted-remote' && nextState.state !== 'off') {
            cleanupDeferred = null;
            set({ warning: null });
        }
        set({ state: nextState.state, stateUnavailable: nextState.unavailable, incompleteTransition: nextState.incomplete, incompleteTransitionKind: nextState.incompleteKind, partlyEncrypted: nextState.partly, confirmedFormatVersion: nextState.confirmedFormatVersion, busy: false });
        if (accepted) {
            closeFlow();
            if (cleanupDeferred) set({ warning: cleanupDeferred });
        }
    };


    const submitAbandon = () => run(async () => { await host.abandon(); }, 'generic');


    const recheckLocation = () => run(async () => { await host.recheck(); }, 'generic');


    const decline = () => {
        closeFlow();
        return host.decline()
            .catch((error) => host.logSettingsError(error))
            .then(async () => {
                const nextState = await readState();
                set({ state: nextState.state, stateUnavailable: nextState.unavailable, incompleteTransition: nextState.incomplete, incompleteTransitionKind: nextState.incompleteKind, partlyEncrypted: nextState.partly, confirmedFormatVersion: nextState.confirmedFormatVersion });
            });
    };

    const retryState = async () => {
        set({ busy: true });
        const nextState = await readState();
        set({ state: nextState.state, stateUnavailable: nextState.unavailable, incompleteTransition: nextState.incomplete, incompleteTransitionKind: nextState.incompleteKind, partlyEncrypted: nextState.partly, confirmedFormatVersion: nextState.confirmedFormatVersion, busy: false });
    };

    return {
        getState: (): SyncEncryptionCardState => card,
        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        refresh,
        openFlow,
        closeFlow,
        clearPassphrases,
        generate,
        setField,
        toggleRevealed,
        submitEnable,
        submitUpgrade,
        submitUpgradeTrustedLocal,
        submitChange,
        submitDisable,
        submitUnlock,
        submitAbandon,
        recheckLocation,
        decline,
        retryState,
    };
}

export type SyncEncryptionCard = ReturnType<typeof createSyncEncryptionCard>;
