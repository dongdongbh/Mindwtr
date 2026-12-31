import { useCallback, useEffect, useState } from 'react';
import { formatI18nTemplate } from '@mindwtr/core';

import { useLanguage } from '../../../contexts/language-context';
import { describeProblem, formatSize } from '../../../data-folder/data-folder-text';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import {
    deleteDataFolderCopy,
    forgetDataFolderCopy,
    getDataFolderInfo,
    getDataFolderOffer,
    isDataFolderProblem,
    moveDataFolder,
    previewDataFolderMove,
    type DataFolderCopy,
    type DataFolderInfo,
    type DataFolderOffer,
} from '../../../lib/data-folder';
import { reportError } from '../../../lib/report-error';
import { WorkspaceSaveError } from '../../../lib/workspaces';
import { runAfterTaskEditExit } from '../../Task/task-edit-session';
import { Button } from '../../ui/Button';
import { SettingsDisclosureCard } from './SettingRow';

function FolderPath({ folder }: { folder: string }) {
    return <p dir="ltr" className="select-text break-all rtl:text-right font-mono text-xs">{folder}</p>;
}

export function SettingsDataFolderSection() {
    const { t, language } = useLanguage();
    const { requestConfirmation, confirmModal } = useConfirmDialog();
    const [offer, setOffer] = useState<DataFolderOffer | null>(null);
    const [info, setInfo] = useState<DataFolderInfo | null>(null);
    const [isOpen, setIsOpen] = useState(false);
    const [isBusy, setIsBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        let isGone = false;
        getDataFolderOffer().then((found) => !isGone && setOffer(found), () => undefined);
        return () => {
            isGone = true;
        };
    }, []);

    const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
        setIsBusy(true);
        setProblem(null);
        try {
            return await action();
        } catch (error) {
            if (isDataFolderProblem(error)) {
                setProblem(describeProblem(error, t));
            } else if (error instanceof WorkspaceSaveError) {
                setProblem(t('dataFolder.saveFailed'));
            } else {
                reportError('Data folder action failed', error, { userMessage: t('dataFolder.reasonUnknown') });
            }
        } finally {
            setIsBusy(false);
        }
        return undefined;
    }, [t]);

    if (!offer) return null;

    const load = async () => setInfo(await getDataFolderInfo());

    const toggle = () => {
        if (!isOpen) void run(load);
        setIsOpen(!isOpen);
    };

    const askToMove = async (chosen: string | null) => {
        const preview = await previewDataFolderMove(chosen);
        return await requestConfirmation({
            title: t('dataFolder.moveTitle'),
            description: [
                `${t('dataFolder.moveTo')}\n${preview.folder}`,
                formatI18nTemplate(t('dataFolder.moveSize'), {
                    size: formatSize(preview.size, language),
                    free: formatSize(preview.free, language),
                }),
                t('dataFolder.moveText'),
                t('dataFolder.moveBackup'),
                ...(preview.isPrivate ? [] : [t('dataFolder.moveNotPrivate')]),
            ].join('\n\n'),
            confirmLabel: t('dataFolder.moveNow'),
            cancelLabel: t('common.cancel'),
        });
    };

    const pickFolder = async (): Promise<string | null> => {
        const { open } = await import('../../../lib/native-dialog');
        return await open({ directory: true, multiple: false, title: t('workspaces.dataFolder') });
    };

    const changeFolder = async () => {
        const chosen = await run(async () => {
            const picked = await pickFolder();
            return picked && await askToMove(picked) ? picked : null;
        });
        if (chosen) runAfterTaskEditExit(() => void run(() => moveDataFolder(chosen)));
    };

    const moveBack = async () => {
        if (await run(() => askToMove(null))) runAfterTaskEditExit(() => void run(() => moveDataFolder(null)));
    };

    const askToDelete = async (copy: DataFolderCopy) => {
        const confirmed = await requestConfirmation({
            title: t('dataFolder.deleteTitle'),
            description: [
                `${t('dataFolder.deleteText')}\n${copy.folder}`,
                ...(copy.mayDiffer ? [t('dataFolder.keptCopyText')] : []),
            ].join('\n\n'),
            confirmLabel: t('common.delete'),
            cancelLabel: t('common.cancel'),
            destructive: true,
        });
        if (!confirmed) return;
        try {
            await deleteDataFolderCopy(copy.folder);
        } finally {
            await load();
        }
    };

    const askToForget = async (copy: DataFolderCopy) => {
        const confirmed = await requestConfirmation({
            title: t('dataFolder.removeTitle'),
            description: `${t('dataFolder.removeText')}\n${copy.folder}`,
            confirmLabel: t('dataFolder.removeFromList'),
            cancelLabel: t('common.cancel'),
        });
        if (!confirmed) return;
        await forgetDataFolderCopy(copy.folder);
        await load();
    };

    const describeCopy = (copy: DataFolderCopy) => {
        if (!copy.isThere) return t('dataFolder.copyMissing');
        if (!copy.canDelete) return t('dataFolder.copyLocked');
        return copy.mayDiffer ? t('dataFolder.keptCopyText') : null;
    };

    return (
        <div>
            <SettingsDisclosureCard
                sectionKey="dataFolder"
                settingsKey={null}
                title={t('workspaces.dataFolder')}
                description={t('dataFolder.settingsText')}
                open={isOpen}
                onToggle={toggle}
            >
                <div className="space-y-settings-row px-4 py-settings-row" aria-busy={isBusy}>
                    {info && <FolderPath folder={info.folder} />}
                    {offer !== 'move' && (
                        <p className="text-xs text-muted-foreground">
                            {t(offer === 'portable' ? 'dataFolder.portable' : 'dataFolder.fixed')}
                        </p>
                    )}
                    {offer === 'move' && (
                        <div className="space-y-2">
                            <Button variant="secondary" disabled={isBusy} onClick={() => void changeFolder()}>
                                {t('dataFolder.change')}
                            </Button>
                            <p className="text-xs text-muted-foreground">{t('dataFolder.moveHelp')}</p>
                        </div>
                    )}
                    {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
                    {offer === 'move' && info && (info.isMoved || info.copies.length > 0) && (
                        <details className="space-y-settings-block">
                            <summary className="w-fit cursor-pointer text-sm font-medium">{t('taskEdit.moreOptions')}</summary>
                            {info.isMoved && (
                                <Button variant="secondary" disabled={isBusy} onClick={() => void moveBack()}>
                                    {t('dataFolder.moveBack')}
                                </Button>
                            )}
                            {info.copies.length > 0 && (
                                <ul className="divide-y divide-border rounded-lg border border-border">
                                    {info.copies.map((copy) => {
                                        const note = describeCopy(copy);
                                        const title = t(copy.mayDiffer ? 'dataFolder.keptCopy' : 'dataFolder.oldCopy');
                                        return (
                                            <li key={copy.folder} className="flex items-start justify-between gap-3 px-3 py-settings-block">
                                                <div className="min-w-0 space-y-1">
                                                    <p className="text-sm font-medium">
                                                        {title}
                                                        {copy.size !== null && (
                                                            <span className="font-normal text-muted-foreground"> · {formatSize(copy.size, language)}</span>
                                                        )}
                                                    </p>
                                                    <FolderPath folder={copy.folder} />
                                                    {note && <p className="text-xs text-muted-foreground">{note}</p>}
                                                </div>
                                                {copy.canDelete && (
                                                    <Button
                                                        variant="secondary"
                                                        disabled={isBusy}
                                                        aria-label={`${t('common.delete')}: ${title}`}
                                                        onClick={() => void run(() => askToDelete(copy))}
                                                    >
                                                        {t('common.delete')}
                                                    </Button>
                                                )}
                                                {!copy.isThere && (
                                                    <Button variant="secondary" disabled={isBusy} onClick={() => void run(() => askToForget(copy))}>
                                                        {t('dataFolder.removeFromList')}
                                                    </Button>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </details>
                    )}
                </div>
            </SettingsDisclosureCard>
            {confirmModal}
        </div>
    );
}
