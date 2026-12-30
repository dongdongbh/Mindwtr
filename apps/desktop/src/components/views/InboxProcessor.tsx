import { createPortal } from 'react-dom';
import { Play } from 'lucide-react';
import type { AppData, Area, Project, StoreActionResult, Task } from '@mindwtr/core';

import {
    dismissDesktopOnboardingHint,
} from '../../lib/desktop-onboarding-events';
import { InboxProcessingQuickPanel } from '../InboxProcessingQuickPanel';
import { InboxProcessingWizard } from '../InboxProcessingWizard';
import { MindSweepLauncher, MindSweepTrigger } from '../MindSweepModal';
import { useInboxProcessingController } from './inbox/useInboxProcessingController';
import { ViewChrome } from './list/ViewChrome';

type InboxProcessorProps = {
    t: (key: string) => string;
    isInbox: boolean;
    tasks: Task[];
    projects: Project[];
    areas: Area[];
    settings?: AppData['settings'];
    addTask: (title: string, initialProps?: Partial<Task>) => Promise<StoreActionResult>;
    addProject: (title: string, color: string, initialProps?: Partial<Project>) => Promise<Project | null>;
    updateTask: (id: string, updates: Partial<Task>) => Promise<StoreActionResult>;
    deleteTask: (id: string) => Promise<StoreActionResult>;
    allContexts: string[];
    allTags: string[];
    isProcessing: boolean;
    setIsProcessing: (value: boolean) => void;
    onOpenMindSweep?: () => void;
    showMindSweep?: boolean;
    startSlot?: HTMLElement | null;
};

export function InboxProcessor({
    t,
    isInbox,
    tasks,
    projects,
    areas,
    settings,
    addTask,
    addProject,
    updateTask,
    deleteTask,
    allContexts,
    allTags,
    isProcessing,
    setIsProcessing,
    onOpenMindSweep,
    showMindSweep = true,
    startSlot,
}: InboxProcessorProps) {
    const {
        inboxCount,
        quickPanelProps,
        showStartButton,
        startProcessing,
        wizardProps,
    } = useInboxProcessingController({
        t,
        tasks,
        projects,
        areas,
        settings,
        addProject,
        addTask,
        updateTask,
        deleteTask,
        allContexts,
        allTags,
        isProcessing,
        setIsProcessing,
    });

    if (!isInbox) return null;

    const startButtons = showStartButton && (
        <div className="flex flex-wrap items-center gap-2">
            <button
                type="button"
                onClick={() => {
                    dismissDesktopOnboardingHint('inbox-project');
                    startProcessing();
                }}
                className="inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
                <Play className="h-4 w-4" aria-hidden="true" />
                {t('process.btn')} ({inboxCount})
            </button>
            {showMindSweep && (onOpenMindSweep ? (
                <MindSweepTrigger t={t} onOpen={onOpenMindSweep} variant="secondary" />
            ) : (
                <MindSweepLauncher t={t} addTask={addTask} variant="secondary" />
            ))}
        </div>
    );

    return (
        <>
            <ViewChrome>
                {startSlot ? createPortal(startButtons, startSlot) : startButtons}
            </ViewChrome>

            {quickPanelProps ? (
                <InboxProcessingQuickPanel {...quickPanelProps} />
            ) : (
                <InboxProcessingWizard
                    key={wizardProps.processingTask?.id ?? 'idle'}
                    {...wizardProps}
                />
            )}
        </>
    );
}
