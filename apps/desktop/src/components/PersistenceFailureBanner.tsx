import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { getInMemoryAppDataSnapshot, useTaskStore, type PersistenceFailure } from '@mindwtr/core';

import { useLanguage } from '../contexts/language-context';
import { logError, logWarn } from '../lib/app-log';
import { exportDesktopBackup } from '../lib/data-transfer';
import { isTauriRuntime } from '../lib/runtime';
import { invokeNative } from '../lib/tauri-invoke';
import { useUiStore } from '../store/ui-store';

const DAMAGED_DATABASE_ERROR = /file is not a database|database disk image is malformed|malformed database schema/i;

type DamageSource = 'load' | 'load-empty' | 'save';

type PersistenceBannerProps = {
    action?: { label: string; busy: boolean; run: () => void };
    message: string;
};

function PersistenceBanner({ action, message }: PersistenceBannerProps) {
    return (
        <div
            role="alert"
            aria-live="assertive"
            className="fixed left-1/2 top-4 z-[90] flex w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-lg border border-destructive/35 bg-card px-4 py-3 text-foreground shadow-lg"
        >
            <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <p className="min-w-0 flex-1 text-sm">{message}</p>
            {action ? (
                <button
                    type="button"
                    onClick={action.run}
                    disabled={action.busy}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                    {action.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                    {action.label}
                </button>
            ) : null}
        </div>
    );
}

type PersistenceFailureBannerViewProps = {
    failure: PersistenceFailure | null;
    onRetry: () => void;
};

export function PersistenceFailureBannerView({ failure, onRetry }: PersistenceFailureBannerViewProps) {
    const { t } = useLanguage();
    if (!failure) return null;

    return (
        <PersistenceBanner
            action={{
                label: failure.retrying ? t('persistence.retrying') : t('errorBoundary.retry'),
                busy: failure.retrying,
                run: onRetry,
            }}
            message={t('persistence.failureMessage')}
        />
    );
}

function DamagedDatabaseBanner({ source }: { source: DamageSource }) {
    const { t } = useLanguage();
    const showToast = useUiStore((state) => state.showToast);
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        void logWarn('Damaged database notice shown', {
            scope: 'storage',
            extra: { releaseCheck: 'v1.4.1/desktop-damaged-database', source },
            force: source === 'load-empty',
        });
    }, [source]);

    const exportBackup = async () => {
        setExporting(true);
        try {
            if (await exportDesktopBackup(getInMemoryAppDataSnapshot())) showToast(t('settings.exportSuccess'), 'success');
        } catch {
            showToast(t('settings.backupMobile.failedToExportBackup'), 'error');
        } finally {
            setExporting(false);
        }
    };

    if (source === 'load-empty') return <PersistenceBanner message={t('persistence.databaseUnreadable')} />;
    return (
        <PersistenceBanner
            action={{ label: t('settings.exportBackup'), busy: exporting, run: () => void exportBackup() }}
            message={t('persistence.databaseDamaged')}
        />
    );
}

export function PersistenceFailureBanner({ loadFinished }: { loadFinished: boolean }) {
    const failure = useTaskStore((state) => state.persistenceFailure);
    const retryPersistence = useTaskStore((state) => state.retryPersistence);
    const [damageAtLoad, setDamageAtLoad] = useState<DamageSource | null>(null);

    useEffect(() => {
        if (!loadFinished || !isTauriRuntime()) return;
        invokeNative<boolean>('is_database_damaged').then(
            (damaged) => {
                if (damaged !== true) return;
                const { tasks, projects } = getInMemoryAppDataSnapshot();
                setDamageAtLoad(tasks.length + projects.length > 0 ? 'load' : 'load-empty');
            },
            (error) => void logError(error, { scope: 'storage', step: 'databaseDamageCheck' }),
        );
    }, [loadFinished]);

    if (damageAtLoad) return <DamagedDatabaseBanner source={damageAtLoad} />;
    if (failure && DAMAGED_DATABASE_ERROR.test(failure.message)) return <DamagedDatabaseBanner source="save" />;
    return (
        <PersistenceFailureBannerView
            failure={failure}
            onRetry={() => { void retryPersistence().catch(() => undefined); }}
        />
    );
}
