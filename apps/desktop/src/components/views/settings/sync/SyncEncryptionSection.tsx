import { useState } from 'react';
import {
    formatSyncEncryptionReconciliationSummary,
    isSyncEncryptionUpgradeAvailable,
} from '@mindwtr/core/sync-encryption-card';
import { Eye, EyeOff, ExternalLink } from 'lucide-react';

import { SettingField, SettingsSectionHeader } from '../SettingRow';
import { getDocsGuideUrl, useTaskStore } from '@mindwtr/core';
import { useDocumentationLanguage } from '../../../../contexts/language-context';
import type { SettingsSyncPageProps } from './types';
import { logInfo } from '../../../../lib/app-log';

type SyncEncryptionSectionProps = Pick<SettingsSyncPageProps, 't' | 'encryption'>;


type Flow = 'none' | 'enable' | 'change' | 'disable' | 'unlock' | 'upgrade';

const INPUT_CLS = 'w-full bg-muted p-2 rounded text-sm border border-border focus:outline-none focus:ring-2 focus:ring-primary';
const PRIMARY_BUTTON_CLS = 'px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:bg-primary/90 whitespace-nowrap disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed';
const SECONDARY_BUTTON_CLS = 'px-4 py-2 bg-secondary text-secondary-foreground rounded-md text-sm font-medium hover:bg-secondary/90 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';

export function SyncEncryptionSection({ encryption, t }: SyncEncryptionSectionProps) {
    const language = useDocumentationLanguage();
    const lastSyncError = useTaskStore((store) => store.settings.lastSyncError);
    const [flow, setFlow] = useState<Flow>('none');
    const [currentPassphrase, setCurrentPassphrase] = useState('');
    const [nextPassphrase, setNextPassphrase] = useState('');
    const [confirmPassphrase, setConfirmPassphrase] = useState('');
    const [revealed, setRevealed] = useState(false);
    const [mismatch, setMismatch] = useState(false);
    const [generated, setGenerated] = useState(false);

    const { busy, error, progress, state, supported, warning } = encryption;

    const closeFlow = () => {
        setFlow('none');
        setCurrentPassphrase('');
        setNextPassphrase('');
        setConfirmPassphrase('');
        setRevealed(false);
        setMismatch(false);
        setGenerated(false);
        encryption.clearError();
    };

    const openFlow = (next: Flow) => {
        closeFlow();
        encryption.clearWarning();
        setFlow(next);
    };

    const generate = () => {
        const phrase = encryption.generatePassphrase();
        setNextPassphrase(phrase);
        setConfirmPassphrase(phrase);
        setRevealed(true);
        setGenerated(true);
        setMismatch(false);
    };

    const submit = async () => {
        if (flow === 'upgrade') {
            if (await encryption.upgrade(currentPassphrase)) closeFlow();
            return;
        }
        if (flow === 'unlock') {
            if (await encryption.unlock(currentPassphrase)) closeFlow();
            return;
        }
        const plaintextChoice = state === 'remote-plaintext'
            ? flow === 'enable' ? 'encrypt' : flow === 'disable' ? 'turn-off' : null : null;
        const logPlaintextChoice = () => {
            if (plaintextChoice) void logInfo('Plaintext sync location choice ran', {
                scope: 'sync', force: true, extra: { releaseCheck: 'v1.4.0/sync-switch-encryption-choice', outcome: plaintextChoice },
            });
        };
        if (flow === 'disable') {
            if (await encryption.disable()) { logPlaintextChoice(); closeFlow(); }
            return;
        }
        if (nextPassphrase !== confirmPassphrase) {
            setMismatch(true);
            return;
        }
        setMismatch(false);
        const done = flow === 'enable'
            ? await encryption.enable(nextPassphrase)
            : await encryption.changePassphrase(currentPassphrase, nextPassphrase);
        if (done) { logPlaintextChoice(); closeFlow(); }
    };


    const submitUpgradeTrustedLocal = async () => {
        if (await encryption.upgrade(currentPassphrase, { allowTrustedLocalPublish: true })) closeFlow();
    };

    const reconciliationSummary = flow === 'upgrade'
        ? formatSyncEncryptionReconciliationSummary(encryption.upgradeReconciliation, (key) => ({
            'settings.syncEncryptionReconciliationSummary': t.syncEncryptionReconciliationSummary,
            'settings.syncEncryptionReconciliationTasks': t.syncEncryptionReconciliationTasks,
            'settings.syncEncryptionReconciliationProjects': t.syncEncryptionReconciliationProjects,
            'settings.syncEncryptionReconciliationSections': t.syncEncryptionReconciliationSections,
            'settings.syncEncryptionReconciliationAreas': t.syncEncryptionReconciliationAreas,
            'settings.syncEncryptionReconciliationPeople': t.syncEncryptionReconciliationPeople,
            'settings.syncEncryptionReconciliationSettings': t.syncEncryptionReconciliationSettings,
            'settings.syncEncryptionReconciliationAttachments': t.syncEncryptionReconciliationAttachments,
        }[key] ?? key))
        : null;

    if (!supported) return null;
    if (state === null) {
        if (!encryption.stateUnavailable) return null;
        return (
            <section className="space-y-settings-block">
                <SettingsSectionHeader settingsKey="syncEncryption">{t.syncEncryption}</SettingsSectionHeader>
                <div className="bg-card border border-border rounded-lg px-4 py-settings-row space-y-settings-row">
                    <p role="alert" className="text-sm text-destructive">
                        {t.syncEncryptionStateUnavailable}
                    </p>
                    <div className="flex justify-end">
                        <button
                            type="button"
                            onClick={() => void encryption.retryState()}
                            disabled={busy}
                            aria-busy={busy}
                            className={PRIMARY_BUTTON_CLS}
                        >
                            {t.syncEncryptionRetry}
                        </button>
                    </div>
                </div>
            </section>
        );
    }

    const upgradeFailure = error === 'legacy-upgrade-required' ? t.syncEncryptionErrorLegacy
        : error === 'reconciliation-required' ? t.syncEncryptionErrorReconciliation
            : error === 'trusted-local-required' ? t.syncEncryptionErrorTrustedLocal : null;
    const errorMessage = upgradeFailure ?? (mismatch
        ? t.syncEncryptionErrorMismatch
        : error === 'wrong-passphrase'
            ? t.syncEncryptionErrorWrongPassphrase
            : error === 'rotation-first'
                ? t.syncEncryptionErrorRotationFirst
                : error === 'backend-required'
                    ? t.syncEncryptionErrorBackendRequired
                    : error === 'backend-incompatible'
                        ? t.syncEncryptionErrorBackendIncompatible
                        : error === 'transition-incomplete'
                            ? t.syncEncryptionErrorTransitionIncomplete
                            : error === 'generic'
                                ? t.syncEncryptionErrorGeneric
                                : null);

    const progressLabel = progress
        ? `${progress.phase === 'attachments' ? t.syncEncryptionProgressAttachments : t.syncEncryptionProgressDocuments} ${progress.completed} / ${progress.total}`
        : null;
    const warningMessage = warning === 'cleanup-deferred'
        ? t.syncEncryptionCleanupDeferred
        : warning === 'no-encrypted-remote'
            ? t.syncEncryptionNoEncryptedRemote
            : null;

    const passphraseInput = (
        label: string,
        value: string,
        onChange: (value: string) => void,
        autoFocus = false,
    ) => (
        <SettingField settingsKey={null} title={label}>
            {(controlId) => (
                <div className="flex items-center gap-2">
                    <input
                        id={controlId}
                        type={revealed ? 'text' : 'password'}
                        value={value}
                        autoFocus={autoFocus}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={label}
                        onChange={(event) => {
                            onChange(event.target.value);
                            setMismatch(false);
                        }}
                        className={INPUT_CLS}
                    />
                    <button
                        type="button"
                        aria-label={t.syncEncryptionShowPassphrase}
                        aria-pressed={revealed}
                        onClick={() => setRevealed((shown) => !shown)}
                        className="p-2 rounded-md text-muted-foreground hover:bg-muted shrink-0"
                    >
                        {revealed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                </div>
            )}
        </SettingField>
    );

    const formActions = (confirmLabel: string, disabled: boolean) => (
        <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={closeFlow} disabled={busy} className={SECONDARY_BUTTON_CLS}>
                {t.syncEncryptionCancel}
            </button>
            <button
                type="button"
                onClick={() => void submit()}
                disabled={disabled || busy}
                aria-busy={busy}
                className={PRIMARY_BUTTON_CLS}
            >
                {confirmLabel}
            </button>
        </div>
    );

    const enableForm = (submitLabel: string) => (
        <div className="space-y-settings-row border-t border-border pt-settings-row">
            <p className="text-sm text-warning">{t.syncEncryptionWarningLost}</p>
            <p className="text-sm text-warning">{t.syncEncryptionWarningDevices}</p>
            {encryption.pendingFirstSync && (
                <p className="text-sm text-muted-foreground">{t.syncEncryptionEnableBeforeFirstSyncHint}</p>
            )}
            {passphraseInput(t.syncEncryptionPassphrase, nextPassphrase, setNextPassphrase, true)}
            {passphraseInput(t.syncEncryptionPassphraseConfirm, confirmPassphrase, setConfirmPassphrase)}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={generate} disabled={busy} className={SECONDARY_BUTTON_CLS}>
                    {t.syncEncryptionGenerate}
                </button>
                {generated && (
                    <p className="text-xs text-muted-foreground">{t.syncEncryptionGeneratedHint}</p>
                )}
            </div>
            {formActions(submitLabel, !nextPassphrase || !confirmPassphrase)}
        </div>
    );

    return (
        <section className="space-y-settings-block">
            <SettingsSectionHeader settingsKey="syncEncryption">{t.syncEncryption}</SettingsSectionHeader>
            <div className="bg-card border border-border rounded-lg px-4 py-settings-row space-y-settings-row">
                <a
                    href={getDocsGuideUrl('data-sync/', language, 'sync-encryption')}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-6 items-center gap-1 text-sm font-medium text-primary hover:underline"
                >
                    {t.syncEncryptionGuideTitle}
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
                {state === 'off' && (
                    <>
                        <p className="text-sm text-muted-foreground">{t.syncEncryptionDesc}</p>
                        {flow !== 'enable' ? (
                            <div className="flex justify-end">
                                <button type="button" onClick={() => openFlow('enable')} className={PRIMARY_BUTTON_CLS}>
                                    {t.syncEncryptionEnable}
                                </button>
                            </div>
                        ) : (
                            enableForm(t.syncEncryptionEnable)
                        )}
                    </>
                )}

                {(state === 'enabled' || state === 'remote-plaintext') && (
                    <>
                        <p className="text-sm font-medium">{t.syncEncryptionStatusOn}</p>
                        <p className="text-sm text-muted-foreground">
                            {state === 'remote-plaintext' ? t.syncEncryptionRemotePlaintextDesc : t.syncEncryptionDesc}
                        </p>
                        {flow === 'none' && (
                            <div className="flex flex-wrap items-center justify-end gap-2">
                                {
                                                                                                     }
                                {state === 'enabled' && (
                                    <button type="button" onClick={() => openFlow('change')} className={SECONDARY_BUTTON_CLS}>
                                        {t.syncEncryptionChange}
                                    </button>
                                )}
                                {state === 'remote-plaintext' && (
                                    <button type="button" onClick={() => openFlow('enable')} className={PRIMARY_BUTTON_CLS}>
                                        {t.syncEncryptionEncryptLocation}
                                    </button>
                                )}
                                <button type="button" onClick={() => openFlow('disable')} className={SECONDARY_BUTTON_CLS}>
                                    {t.syncEncryptionDisable}
                                </button>
                            </div>
                        )}
                        {state === 'remote-plaintext' && flow === 'enable' && enableForm(t.syncEncryptionEncryptLocation)}
                        {flow === 'change' && (
                            <div className="space-y-settings-row border-t border-border pt-settings-row">
                                {passphraseInput(t.syncEncryptionCurrentPassphrase, currentPassphrase, setCurrentPassphrase, true)}
                                {passphraseInput(t.syncEncryptionNewPassphrase, nextPassphrase, setNextPassphrase)}
                                {passphraseInput(t.syncEncryptionPassphraseConfirm, confirmPassphrase, setConfirmPassphrase)}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <button type="button" onClick={generate} disabled={busy} className={SECONDARY_BUTTON_CLS}>
                                        {t.syncEncryptionGenerate}
                                    </button>
                                    {generated && (
                                        <p className="text-xs text-muted-foreground">{t.syncEncryptionGeneratedHint}</p>
                                    )}
                                </div>
                                {formActions(
                                    t.syncEncryptionChange,
                                    !currentPassphrase || !nextPassphrase || !confirmPassphrase,
                                )}
                            </div>
                        )}
                        {flow === 'disable' && (
                            <div className="space-y-settings-row border-t border-border pt-settings-row">
                                <p className="text-sm text-warning">
                                    {encryption.pendingFirstSync
                                        ? t.syncEncryptionDisableWarningNoBackend
                                        : t.syncEncryptionDisableWarning}
                                </p>
                                {formActions(t.syncEncryptionDisable, false)}
                            </div>
                        )}
                    </>
                )}

                {state === 'remote-encrypted-no-key' && (
                    <>
                        <p className="text-sm font-medium">{t.syncEncryptionLockedTitle}</p>
                        <p className="text-sm text-muted-foreground">{t.syncEncryptionLockedDesc}</p>
                        <p className="text-sm text-muted-foreground">{t.syncEncryptionPausedDesc}</p>
                        <p className="text-sm text-muted-foreground">{t.syncEncryptionLockedRecheckHint}</p>
                        {flow === 'none' ? (
                            <div className="flex justify-end">
                                <button type="button" onClick={() => openFlow('unlock')} className={PRIMARY_BUTTON_CLS}>
                                    {t.syncEncryptionUnlock}
                                </button>
                            </div>
                        ) : flow === 'unlock' ? (
                            <div className="space-y-settings-row border-t border-border pt-settings-row">
                                {passphraseInput(t.syncEncryptionPassphrase, currentPassphrase, setCurrentPassphrase, true)}
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeFlow();
                                            void encryption.decline();
                                        }}
                                        disabled={busy}
                                        className={SECONDARY_BUTTON_CLS}
                                    >
                                        {t.syncEncryptionDecline}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void submit()}
                                        disabled={!currentPassphrase || busy}
                                        aria-busy={busy}
                                        className={PRIMARY_BUTTON_CLS}
                                    >
                                        {t.syncEncryptionUnlock}
                                    </button>
                                </div>
                            </div>
                        ) : null}
                    </>
                )}

                {flow === 'none' && isSyncEncryptionUpgradeAvailable({ ...encryption, lastSyncError }) && (
                    <div className="flex justify-end">
                        <button type="button" onClick={() => openFlow('upgrade')} disabled={busy} className={SECONDARY_BUTTON_CLS}>
                            {t.syncEncryptionUpgrade}
                        </button>
                    </div>
                )}
                {flow === 'upgrade' && (
                    <div className="space-y-settings-row border-t border-border pt-settings-row">
                        <p className="text-sm text-warning">{t.syncEncryptionUpgradeWarning}</p>
                        {passphraseInput(t.syncEncryptionCurrentPassphrase, currentPassphrase, setCurrentPassphrase, true)}
                        {reconciliationSummary && (
                            <p className="text-sm text-muted-foreground">{reconciliationSummary}</p>
                        )}
                        {encryption.upgradeReconciliation?.canPublishTrustedLocal && (
                            <div className="space-y-settings-block rounded-md border border-warning/40 bg-warning/5 px-3 py-settings-block">
                                <p className="text-sm text-warning">{t.syncEncryptionUpgradeUseLocalWarning}</p>
                                <div className="flex justify-end">
                                    <button
                                        type="button"
                                        onClick={() => void submitUpgradeTrustedLocal()}
                                        disabled={!currentPassphrase || busy}
                                        aria-busy={busy}
                                        className={PRIMARY_BUTTON_CLS}
                                    >
                                        {t.syncEncryptionUpgradeUseLocal}
                                    </button>
                                </div>
                            </div>
                        )}
                        {formActions(t.syncEncryptionUpgrade, !currentPassphrase)}
                    </div>
                )}

                {progressLabel && <p className="text-sm text-muted-foreground" role="status">{progressLabel}</p>}
                {warningMessage && <p className="text-sm text-warning" role="status">{warningMessage}</p>}
                {errorMessage && <p className="text-sm text-destructive" role="alert">{errorMessage}</p>}
            </div>
        </section>
    );
}
