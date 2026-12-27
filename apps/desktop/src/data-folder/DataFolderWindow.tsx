import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatI18nTemplate, resolveAutoTextDirection } from '@mindwtr/core';
import { Button } from '../components/ui/Button';
import type { LibrarySummary, Problem, StartActions, StartScreen } from './start-screen';

type Translate = (key: string) => string;

type Props = StartActions & {
    screen: StartScreen;
    language: string;
    isBusy: boolean;
    isStopping: boolean;
    t: Translate;
};

type Action = {
    label: string;
    run: () => void;
    isMain?: boolean;
};

type Page = {
    id: string;
    title: string;
    body: ReactNode;
    actions: Action[];
};

const REASON_KEYS: Record<string, string> = {
    inUse: 'dataFolder.inUseText',
    sourceChanged: 'dataFolder.reasonSourceChanged',
    sourceDamaged: 'dataFolder.reasonSourceDamaged',
    sourceHasLink: 'dataFolder.reasonSourceHasLink',
    copyDiffers: 'dataFolder.reasonCopyDiffers',
    notAFolder: 'dataFolder.reasonNotAFolder',
    notEmpty: 'dataFolder.reasonNotEmpty',
    ownFolder: 'dataFolder.reasonUnsuitable',
    unsupportedName: 'dataFolder.reasonUnsuitable',
    syncedOrNetwork: 'dataFolder.reasonSynced',
    notWritable: 'dataFolder.reasonNotWritable',
    notEnoughSpace: 'dataFolder.reasonNotEnoughSpace',
    databaseDoesNotWork: 'dataFolder.reasonDatabase',
    notTheMissingFolder: 'dataFolder.reasonNotThatFolder',
    oldCopyNotConnected: 'dataFolder.reasonNotAFolder',
};

const PROGRESS_STYLES =
    'block h-2 w-full appearance-none overflow-hidden rounded-full ' +
    '[&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-primary ' +
    'indeterminate:animate-pulse motion-reduce:indeterminate:animate-none ' +
    '[&:indeterminate::-webkit-progress-bar]:bg-primary';

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

export function formatSize(bytes: number, language: string): string {
    const power = bytes < 1 ? 0 : Math.min(Math.floor(Math.log10(bytes) / 3), BYTE_UNITS.length - 1);
    return new Intl.NumberFormat(language, {
        style: 'unit',
        unit: BYTE_UNITS[power],
        maximumFractionDigits: power > 2 ? 1 : 0,
    }).format(bytes / 1000 ** power);
}

export function formatChangeDate(value: string | null, language: string): string | null {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return null;
    return new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'short' }).format(date);
}

const OLD_FOR_SYNC_MS = 85 * 24 * 60 * 60 * 1000;

const isOldForSync = (lastChange: string | null): boolean =>
    lastChange !== null && Date.now() - Date.parse(lastChange) >= OLD_FOR_SYNC_MS;

function Path({ children }: { children: string }) {
    return <p dir="ltr" className="select-text break-all rtl:text-right font-mono text-sm text-foreground">{children}</p>;
}

export function DataFolderWindow({
    screen, language, isBusy, isStopping, t, choose, findFolder, cancel,
}: Props) {
    const [isStartingWithout, setIsStartingWithout] = useState(false);
    const titleId = useId();
    const bodyId = useId();
    const titleRef = useRef<HTMLHeadingElement>(null);
    const mainRef = useRef<HTMLButtonElement>(null);
    const fill = (key: string, values: Record<string, string | number>) => formatI18nTemplate(t(key), values);

    useEffect(() => setIsStartingWithout(false), [screen.state]);

    const describeProblem = (problem: Problem) => (
        REASON_KEYS[problem.reason]
            ? t(REASON_KEYS[problem.reason])
            : problem.detail
                ? fill('dataFolder.reasonOther', { message: problem.detail })
                : t('dataFolder.reasonUnknown')
    );
    const facts = (library: Pick<LibrarySummary, 'tasks' | 'lastChange'> & { projects?: number }) => {
        const date = formatChangeDate(library.lastChange, language);
        return (
            <ul className="space-y-0.5 text-sm text-muted-foreground">
                <li>{fill('dataFolder.taskCount', { count: library.tasks })}</li>
                {library.projects !== undefined && (
                    <li>{fill('dataFolder.projectCount', { count: library.projects })}</li>
                )}
                {date && <li>{fill('dataFolder.lastChange', { date })}</li>}
            </ul>
        );
    };

    const finish: Action = { label: t('dataFolder.finish'), run: () => choose({ action: 'finishMove' }), isMain: true };
    const find: Action = { label: t('dataFolder.find'), run: findFolder };
    const startWithout: Action[] = screen.canChangeLibrary
        ? [{ label: t('dataFolder.startWithout'), run: () => setIsStartingWithout(true) }]
        : [];
    const open: Action = { label: t('dataFolder.open'), run: () => choose({ action: 'open' }), isMain: true };
    const lookAgain: Action = { label: t('common.retry'), run: () => choose({ action: 'lookAgain' }), isMain: true };

    const pageOfStartingWithout = (): Page => {
        const back: Action = { label: t('common.back'), run: () => setIsStartingWithout(false), isMain: true };
        const { oldLibrary } = screen;
        if (oldLibrary) {
            return {
                id: 'startWithOldCopy',
                title: t('dataFolder.oldCopyTitle'),
                body: (
                    <>
                        <div className="space-y-1">
                            <Path>{oldLibrary.folder}</Path>
                            {facts(oldLibrary)}
                        </div>
                        <p>{t('dataFolder.oldCopyText')}</p>
                        <p>{t(screen.sync === 'off' ? 'dataFolder.syncOff' : 'dataFolder.syncOn')}</p>
                        {screen.sync !== 'off' && isOldForSync(oldLibrary.lastChange) && <p>{t('dataFolder.syncDeletedTasks')}</p>}
                    </>
                ),
                actions: [{
                    label: t('dataFolder.useOldCopy'),
                    run: () => choose({ action: 'startWithOldCopy', id: oldLibrary.id }),
                }, back],
            };
        }
        return {
            id: 'startEmpty',
            title: t('dataFolder.emptyTitle'),
            body: (
                <>
                    <p>{t('dataFolder.emptyText')}</p>
                    <p>{t(screen.sync === 'off' ? 'dataFolder.syncOff' : 'dataFolder.syncOn')}</p>
                </>
            ),
            actions: [{
                label: t('dataFolder.startEmpty'),
                run: () => choose({ action: 'startEmpty' }),
            }, back],
        };
    };

    const pageOfScreen = (): Page => {
        switch (screen.state) {
            case 'copying':
            case 'checking':
            case 'switching': {
                const phase = screen.state === 'copying'
                    ? fill('dataFolder.progress', {
                        done: formatSize(screen.done, language),
                        total: formatSize(screen.total, language),
                    })
                    : t(screen.state === 'checking' ? 'dataFolder.checking' : 'dataFolder.switching');
                return {
                    id: 'moving',
                    title: t('dataFolder.movingTitle'),
                    body: (
                        <>
                            <Path>{screen.path}</Path>
                            <div className="space-y-1.5">
                                <progress
                                    aria-label={t('dataFolder.movingTitle')}
                                    className={PROGRESS_STYLES}
                                    {...(screen.state === 'copying' && screen.total > 0
                                        ? { value: screen.done, max: screen.total }
                                        : {})}
                                />
                                <p className="tabular-nums text-muted-foreground">{phase}</p>
                            </div>
                            <p>{t('dataFolder.movingText')}</p>
                        </>
                    ),
                    actions: screen.state === 'switching' ? [] : [{ label: t('common.cancel'), run: cancel }],
                };
            }
            case 'finishOrGoBack':
                return {
                    id: screen.state,
                    title: t('dataFolder.finishTitle'),
                    body: <><p>{t('dataFolder.finishText')}</p><Path>{screen.path}</Path><p>{t('dataFolder.finishHint')}</p></>,
                    actions: [{ label: t('dataFolder.keepOld'), run: () => choose({ action: 'keepOldFolder' }) }, finish],
                };
            case 'finishOnly':
                return {
                    id: screen.state,
                    title: t('dataFolder.finishOnlyTitle'),
                    body: <><p>{t('dataFolder.finishText')}</p><Path>{screen.path}</Path><p>{t('dataFolder.finishOnlyHint')}</p></>,
                    actions: [finish],
                };
            case 'connectForMove':
                return {
                    id: screen.state,
                    title: t('dataFolder.connectTitle'),
                    body: (
                        <>
                            <p>{t('dataFolder.connectText')}</p>
                            <div className="space-y-1"><Path>{screen.old}</Path><Path>{screen.new}</Path></div>
                            <p>{t('dataFolder.connectHint')}</p>
                        </>
                    ),
                    actions: [...startWithout, find],
                };
            case 'closeOtherProgram':
                return {
                    id: screen.state,
                    title: t('dataFolder.inUseTitle'),
                    body: <p>{t('dataFolder.inUseText')}</p>,
                    actions: [lookAgain],
                };
            case 'mustFinish':
                return {
                    id: screen.state,
                    title: t('dataFolder.mustFinishTitle'),
                    body: <p>{t('dataFolder.mustFinishText')}</p>,
                    actions: [finish],
                };
            case 'notMoved':
                return {
                    id: screen.state,
                    title: t('dataFolder.notMovedTitle'),
                    body: (
                        <>
                            <p>{describeProblem(screen.problem)}</p>
                            <div className="space-y-1"><p>{t('dataFolder.stillUses')}</p><Path>{screen.path}</Path></div>
                        </>
                    ),
                    actions: screen.problem.reason === 'inUse'
                        ? [{ ...finish, label: t('common.retry'), isMain: false }, open]
                        : [open],
                };
            case 'folderMissing':
                return {
                    id: screen.state,
                    title: t('dataFolder.missingTitle'),
                    body: (
                        <>
                            <p>{t('dataFolder.missingText')}</p>
                            <Path>{screen.path}</Path>
                            <p>{t('dataFolder.missingHint')}</p>
                        </>
                    ),
                    actions: [...startWithout, find],
                };
            case 'wrongFolder':
                return {
                    id: screen.state,
                    title: t('dataFolder.wrongTitle'),
                    body: <><p>{t('dataFolder.wrongText')}</p><Path>{screen.path}</Path><p>{t('dataFolder.wrongHint')}</p></>,
                    actions: [...startWithout, find],
                };
            case 'databaseMissing':
                return {
                    id: screen.state,
                    title: t('dataFolder.databaseTitle'),
                    body: (
                        <>
                            <p>{t('dataFolder.databaseText')}</p>
                            <Path>{screen.path}</Path>
                            <p>{t('dataFolder.databaseHint')}</p>
                            {screen.saved && (
                                <div className="space-y-1"><p>{t('dataFolder.savedText')}</p>{facts(screen.saved)}</div>
                            )}
                        </>
                    ),
                    actions: [...startWithout, find, ...(screen.saved ? [{
                        label: t('dataFolder.restoreSaved'),
                        run: () => choose({ action: 'restoreSavedCopy' }),
                        isMain: true,
                    }] : [])],
                };
            case 'linkTargetMissing':
                return {
                    id: screen.state,
                    title: t('dataFolder.missingTitle'),
                    body: (
                        <>
                            <p className="select-text break-words">
                                {fill('dataFolder.linkText', { link: screen.link, target: screen.target })}
                            </p>
                            <p>{t('dataFolder.missingHint')}</p>
                        </>
                    ),
                    actions: [],
                };
            case 'recordUnreadable':
                return {
                    id: screen.state,
                    title: t('dataFolder.recordTitle'),
                    body: <p>{t('dataFolder.recordText')}</p>,
                    actions: [...startWithout, { ...find, isMain: true }],
                };
            case 'twoLibraries': {
                const entry = (path: string, library: LibrarySummary | null, action: 'useStandardLibrary' | 'useMovedLibrary') => (
                    <li className="space-y-2 py-3">
                        <Path>{path}</Path>
                        <div className="flex flex-wrap items-end justify-between gap-3">
                            {library ? facts(library) : <p>{t('dataFolder.libraryUnreadable')}</p>}
                            {library && screen.canChangeLibrary && renderAction({
                                label: t('dataFolder.useThis'),
                                run: () => choose({ action }),
                                        }, path)}
                        </div>
                    </li>
                );
                return {
                    id: screen.state,
                    title: t('dataFolder.twoTitle'),
                    body: (
                        <>
                            <p>{t('dataFolder.twoText')}</p>
                            {screen.sync !== 'off' && <p>{t('dataFolder.twoSync')}</p>}
                            <ul className="divide-y divide-border border-y border-border">
                                {entry(screen.movedPath, screen.moved, 'useMovedLibrary')}
                                {entry(screen.standard.folder, screen.standard, 'useStandardLibrary')}
                            </ul>
                        </>
                    ),
                    actions: screen.canChangeLibrary ? [] : [lookAgain],
                };
            }
            case 'keptCopy':
                return {
                    id: screen.state,
                    title: t(screen.canOpen ? 'dataFolder.keptOpenTitle' : 'dataFolder.keptTitle'),
                    body: (
                        <>
                            <div className="space-y-1">
                                <Path>{screen.path}</Path>
                                {screen.summary && facts(screen.summary)}
                            </div>
                            <p>
                                {t(screen.canOpen
                                    ? 'dataFolder.keptOpenText'
                                    : screen.summary ? 'dataFolder.keptText' : 'dataFolder.keptUnfinishedText')}
                            </p>
                        </>
                    ),
                    actions: screen.canOpen
                        ? [
                            { label: t('dataFolder.keepEmpty'), run: open.run },
                            { label: t('dataFolder.openThis'), run: () => choose({ action: 'openKeptCopy', path: screen.path }) },
                        ]
                        : [open],
                };
            case 'trouble':
                return {
                    id: screen.state,
                    title: t('dataFolder.troubleTitle'),
                    body: <p className="select-text break-words">{describeProblem(screen.problem)}</p>,
                    actions: [lookAgain],
                };
        }
    };

    const renderAction = (action: Action, describedPath?: string) => (
        <Button
            key={action.label}
            ref={action.isMain ? mainRef : undefined}
            variant={action.isMain ? 'primary' : 'outline'}
            className="h-auto min-h-9 whitespace-normal py-1.5"
            disabled={isBusy}
            aria-describedby={describedPath ? undefined : `${titleId} ${bodyId}`}
            aria-label={describedPath ? `${action.label}: ${describedPath}` : undefined}
            onClick={action.run}
            onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                if (event.key === 'Enter' && event.repeat) event.preventDefault();
            }}
        >
            {action.label}
        </Button>
    );

    const page: Page = isStopping
        ? { id: 'stopping', title: t('dataFolder.stoppingTitle'), body: <p>{t('dataFolder.stoppingText')}</p>, actions: [] }
        : isStartingWithout ? pageOfStartingWithout() : pageOfScreen();
    const problem = screen.problemWithChoice;

    useEffect(() => {
        if (!isBusy) (mainRef.current ?? titleRef.current)?.focus();
    }, [page.id, isBusy]);

    return (
        <main dir={resolveAutoTextDirection(page.title, language)} className="flex h-full flex-col overflow-y-auto bg-background p-6 text-foreground">
            <h1
                key={page.id}
                id={titleId}
                ref={titleRef}
                tabIndex={-1}
                aria-describedby={bodyId}
                className="text-balance text-lg font-semibold outline-none"
            >
                {page.title}
            </h1>
            <div id={bodyId} className="mt-3 max-w-prose space-y-3 text-sm leading-relaxed">{page.body}</div>
            {problem && (
                <p role="alert" className="mt-4 select-text break-words text-sm text-destructive">
                    {describeProblem(problem)}
                </p>
            )}
            <p role="status" className="sr-only">
                {screen.state === 'checking' && t('dataFolder.checking')}
                {screen.state === 'switching' && t('dataFolder.switching')}
            </p>
            {page.actions.length > 0 && (
                <div className="mt-auto flex flex-wrap justify-end gap-2 pt-6">
                    {page.actions.map((action) => renderAction(action))}
                </div>
            )}
        </main>
    );
}
