import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInboxCompletion } from '../../../contexts/inbox-session-context';
import {
    advanceProcessInboxSession,
    addBreadcrumb,
    buildQuickAddParseOptions,
    canProcessInboxFileIntoProject,
    isProcessInboxAreaOpen,
    isProcessInboxDestinationClosedAfterSyncedMove,
    isProcessInboxSectionOpen,
    commitProcessInboxWorkflowEvent,
    DEFAULT_PROJECT_COLOR,
    createTaskSimilarityIndex,
    generateUUID,
    isSandboxMode,
    parseAttachmentLinkBatch,
    prepareChecklistProjectConversion,
    resolveProcessInboxWorkflowEvent,
    enterProcessInboxStep,
    getPersonOptionNames,
    getTaskTokenCatalog,
    findSimilarTasks,
    goBackProcessInboxStep,
    isSelectableProjectForTaskAssignment,
    isDueForReview,
    isProcessInboxReturningTask,
    parseProcessInboxTitleInput,
    saveTaskDraftOntoLatest,
    prepareProcessInboxCommit,
    setTaskViewSectionId,
    startProcessInboxSession,
    tFallback,
    useTaskStore,
    type AppData,
    type Attachment,
    type Area,
    type Project,
    type Section,
    type ProcessInboxDecision,
    type PreparedProcessInboxCommit,
    type ProcessInboxWorkflowFields,
    type ProjectConversionNextAction,
    type ProjectConversionOptions,
    type StoreActionResult,
    type Task,
    type TaskDraftSetter,
} from '@mindwtr/core';

import type { InboxProcessingQuickPanelProps } from '../../InboxProcessingQuickPanel';
import type { InboxProcessingWizardProps, ProcessingStep } from '../../InboxProcessingWizard';
import { reportError } from '../../../lib/report-error';
import { isTauriRuntime } from '../../../lib/runtime';
import { importDroppedFileAttachment } from '../../../lib/attachment-import';
import { useUiStore } from '../../../store/ui-store';
import {
    buildDateTimeUpdate,
    formatTokenListInput,
    parseContextsInput,
    parseTagsInput,
    parseTokenListInput,
    resolveDelegateEmail,
    type InboxProcessingOptionLists,
} from './inbox-processing-utils';
import { findResumableProcessingTask, forgetSavedProcessingDraft, useInboxProcessingState } from './useInboxProcessingState';
import { createSomedaySection } from '../../../lib/someday-section-actions';


const TASK_DATE_FIELD = { start: 'startTime', due: 'dueDate', review: 'reviewAt' } as const;

const CLEARED_ON_SESSION_END = ['contexts', 'tags', 'energyLevel', 'assignedTo', 'priority', 'timeEstimate'] as const;

type ProcessInboxPlace = { projectId: string; sectionId: string };

type UseInboxProcessingControllerParams = {
    t: (key: string) => string;
    tasks: Task[];
    projects: Project[];
    areas: Area[];
    settings?: AppData['settings'];
    addProject: (title: string, color: string, initialProps?: Partial<Project>) => Promise<Project | null>;
    addTask: (title: string, initialProps?: Partial<Task>) => Promise<StoreActionResult>;
    updateTask: (id: string, updates: Partial<Task>) => Promise<StoreActionResult>;
    deleteTask: (id: string) => Promise<StoreActionResult>;
    allContexts: string[];
    allTags: string[];
    isProcessing: boolean;
    setIsProcessing: (value: boolean) => void;
};

type UseInboxProcessingControllerResult = {
    inboxCount: number;
    quickPanelProps: InboxProcessingQuickPanelProps | null;
    showStartButton: boolean;
    startProcessing: () => void;
    wizardProps: InboxProcessingWizardProps;
};

export function useInboxProcessingController({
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
}: UseInboxProcessingControllerParams): UseInboxProcessingControllerResult {
    const trackInboxCompletion = useInboxCompletion();
    const showToast = useUiStore((state) => state.showToast);
    const projectConversionInFlightRef = useRef(false);
    const allTasks = useTaskStore((state) => state._allTasks);
    const people = useTaskStore((state) => state.people);
    const addPerson = useTaskStore((state) => state.addPerson);
    const sections = useTaskStore((state) => state.sections);
    const addSection = useTaskStore((state) => state.addSection);
    const personOptions = useMemo(() => getPersonOptionNames(people, tasks), [people, tasks]);
    const {
        processInboxPlan,
        processingMode,
        setProcessingMode,
        processingSession,
        setProcessingSession,
        processingTask,
        processingStep,
        stepHistory,
        guidedActionability,
        setGuidedActionability,
        openChoiceDateField,
        quickActionability,
        setQuickActionability,
        quickTwoMinuteChoice,
        setQuickTwoMinuteChoice,
        quickExecutionChoice,
        setQuickExecutionChoice,
        draft,
        setField,
        pendingLinks,
        setPendingLinks,
        delegateWho,
        setDelegateWho,
        delegateFollowUp,
        setDelegateFollowUp,
        projectSearch,
        setProjectSearch,
        convertToProject,
        setConvertToProject,
        projectNameDraft,
        setProjectNameDraft,
        nextActionDraft,
        setNextActionDraft,
        extraActionDrafts,
        setExtraActionDrafts,
        projectDueDraft,
        setProjectDueDraft,
        customContext,
        setCustomContext,
        customTag,
        setCustomTag,
        twoMinuteEnabled,
        twoMinuteFirst,
        projectFirst,
        scheduleEnabled,
        visibility,
        showProjectStep,
        visibleScheduleFieldKeys,
        showOrganizationStep,
        areaById,
        filteredProjects,
        hasExactProjectMatch,
        activeAreas,
        inboxCount,
        eligibleInboxTasks,
        remainingInboxCount,
        resetProcessingSession,
        hydrateProcessingTask,
        processingBaseRef,
        createProcessingDraft,
        takeTaskDestination,
        suggestedContexts,
        suggestedTags,
        scheduleDate,
        scheduleTime,
        scheduleTimeDraft,
        dueDate,
        dueTime,
        dueTimeDraft,
        reviewDate,
        reviewTime,
        reviewTimeDraft,
        dirtyScheduleFieldKeys,
        handleScheduleTimeCommit,
        handleDueTimeCommit,
        handleReviewTimeCommit,
        scheduleFields,
        timeEstimateOptions,
    } = useInboxProcessingState({
        tasks,
        projects,
        areas,
        settings,
    });
    const { showAreaField, showContextsField, showProjectField, showTagsField } = visibility;
    const quickAddParseOptions = useMemo(
        () => buildQuickAddParseOptions(settings, { tasks, people }),
        [people, settings, tasks],
    );
    const parseProcessingTitle = useCallback(
        (input: string) => parseProcessInboxTitleInput(input, {
            projects,
            areas,
            parseOptions: quickAddParseOptions,
        }),
        [areas, projects, quickAddParseOptions],
    );
    const parsedTitle = useMemo(
        () => parseProcessingTitle(draft.title),
        [draft.title, parseProcessingTitle],
    );
    const addLinks = useCallback((value: string): boolean => {
        if (isSandboxMode()) {
            showToast(t('sandbox.unavailable'), 'error');
            return false;
        }
        const batch = parseAttachmentLinkBatch(value, true);
        if (batch.invalidLine !== null || batch.entries.length === 0) return false;
        const now = new Date().toISOString();
        setPendingLinks((current) => [...current, ...batch.entries.map((entry) => ({
            ...entry,
            id: generateUUID(),
            createdAt: now,
            updatedAt: now,
        }))]);
        return true;
    }, [setPendingLinks, showToast, t]);
    const processingTaskIdRef = useRef(processingTask?.id);
    processingTaskIdRef.current = processingTask?.id;
    const importPastedImage = useCallback(async (file: File): Promise<Attachment[] | null> => {
        if (isSandboxMode() || !isTauriRuntime()) return [];
        const taskIdAtStart = processingTaskIdRef.current;
        const result = await importDroppedFileAttachment(file);
        if ('errorKey' in result) {
            showToast(t(result.errorKey), 'error');
            return [];
        }
        if (processingTaskIdRef.current !== taskIdAtStart) return null;
        setPendingLinks((current) => [...current, result.attachment]);
        return [result.attachment];
    }, [setPendingLinks, showToast, t]);
    const linkAttachments = useMemo(() => [...(processingTask?.attachments ?? []), ...pendingLinks], [processingTask, pendingLinks]);
    const isReturningItem = Boolean(processingTask && isProcessInboxReturningTask(processingTask));


    const selectedContexts = useMemo(() => parseContextsInput(draft.contexts), [draft.contexts]);
    const selectedTags = useMemo(() => parseTagsInput(draft.tags), [draft.tags]);
    const similarityIndex = useMemo(
        () => (isProcessing ? createTaskSimilarityIndex(allTasks) : null),
        [allTasks, isProcessing],
    );
    const similarTasks = useMemo(() => (
        isProcessing && processingTask && similarityIndex
            ? findSimilarTasks(similarityIndex, draft.title, processingTask.id)
            : []
    ), [draft.title, isProcessing, processingTask, similarityIndex]);

    useEffect(() => {
        if (isProcessing) return;
        forgetSavedProcessingDraft(processingSession.currentTaskId);
        resetProcessingSession();
    }, [isProcessing, resetProcessingSession]);

    const startProcessing = useCallback(() => {
        if (eligibleInboxTasks.length === 0) return;
        const firstTask = findResumableProcessingTask(eligibleInboxTasks) ?? eligibleInboxTasks[0];
        const session = startProcessInboxSession([firstTask], { entryStep: 'refine' });
        hydrateProcessingTask(firstTask, session);
        addBreadcrumb('inbox:start');
        setIsProcessing(true);
    }, [eligibleInboxTasks, hydrateProcessingTask, setIsProcessing]);

    const closeProcessing = useCallback(() => {
        setIsProcessing(false);
    }, [setIsProcessing]);

    const applySessionTransition = useCallback((nextSession: typeof processingSession) => {
        forgetSavedProcessingDraft(processingSession.currentTaskId);
        const nextTask = nextSession.currentTaskId
            ? eligibleInboxTasks.find((task) => task.id === nextSession.currentTaskId)
            : undefined;
        if (nextTask) {
            hydrateProcessingTask(nextTask, nextSession);
            return;
        }
        addBreadcrumb('inbox:done');
        setProcessingSession(nextSession);
        setIsProcessing(false);


        for (const field of CLEARED_ON_SESSION_END) setField(field, '');
    }, [
        eligibleInboxTasks,
        hydrateProcessingTask,
        processingSession.currentTaskId,
        setField,
        setIsProcessing,
        setProcessingSession,
    ]);

    useEffect(() => {
        if (!isProcessing || processingTask) return;
        applySessionTransition(advanceProcessInboxSession(
            processingSession,
            eligibleInboxTasks,
            { entryStep: 'refine' },
        ));
    }, [applySessionTransition, eligibleInboxTasks, isProcessing, processingSession, processingTask]);

    const processNext = useCallback(() => {
        applySessionTransition(advanceProcessInboxSession(
            processingSession,
            eligibleInboxTasks,
            { entryStep: 'refine' },
        ));
    }, [applySessionTransition, eligibleInboxTasks, processingSession]);

    const buildScheduleUpdates = useCallback(
        () => (scheduleEnabled
            ? {
                startTime: buildDateTimeUpdate(scheduleDate, scheduleTimeDraft, scheduleTime),
                dueDate: buildDateTimeUpdate(dueDate, dueTimeDraft, dueTime),
                reviewAt: buildDateTimeUpdate(reviewDate, reviewTimeDraft, reviewTime),
            }
            : {}),
        [
            dueDate,
            dueTime,
            dueTimeDraft,
            reviewDate,
            reviewTime,
            reviewTimeDraft,
            scheduleDate,
            scheduleEnabled,
            scheduleTime,
            scheduleTimeDraft,
        ],
    );

    const prepareDraftCommit = useCallback((
        task: Task,
        decision: ProcessInboxDecision,
        options: {
            fields?: ProcessInboxWorkflowFields;
            titleInput?: string;
            fallbackTitle?: string;
            clearStaleReviewAt?: boolean;
            description?: string;
            place?: ProcessInboxPlace;
        } = {},
    ) => {
        const skippedDateField = decision.type === 'skip' ? openChoiceDateField : null;
        const scheduleUpdates: Partial<Task> = buildScheduleUpdates();
        if (scheduleEnabled && skippedDateField) {
            const field = TASK_DATE_FIELD[skippedDateField];
            scheduleUpdates[field] = task[field];
        }
        return prepareProcessInboxCommit({
            task,
            plan: processInboxPlan,
            decision,
            title: draft.title,
            description: options.description ?? draft.description,
            parseTitle: (input) => (input === draft.title ? parsedTitle : parseProcessingTitle(input)),
            selection: {
                projectId: (options.place ?? draft).projectId || null,
                sectionId: (options.place ?? draft).sectionId || null,
                areaId: draft.areaId || null,
                contexts: selectedContexts,
                tags: selectedTags,
                priority: draft.priority || undefined,
                energyLevel: draft.energyLevel || undefined,
                assignedTo: draft.assignedTo,
                timeEstimate: draft.timeEstimate || undefined,
            },
            scheduleUpdates,
            dirtyScheduleFields: new Set([...dirtyScheduleFieldKeys]
                .filter((field) => field !== skippedDateField)
                .map((field) => TASK_DATE_FIELD[field])),
            options: {
                fields: options.fields,
                titleOverride: options.titleInput,
                fallbackTitle: options.fallbackTitle,
                clearStaleReviewAt: options.clearStaleReviewAt,
            },
        });
    }, [
        buildScheduleUpdates,
        dirtyScheduleFieldKeys,
        draft.areaId,
        draft.assignedTo,
        draft.description,
        draft.energyLevel,
        draft.priority,
        draft.projectId,
        draft.sectionId,
        draft.timeEstimate,
        draft.title,
        openChoiceDateField,
        parseProcessingTitle,
        parsedTitle,
        processInboxPlan,
        scheduleEnabled,
        selectedContexts,
        selectedTags,
    ]);

    const [projectUnavailable, setProjectUnavailable] = useState<'none' | 'untold' | 'told'>('none');
    const closedDestinationRef = useRef<(ProcessInboxPlace & { replaced: boolean }) | null>(null);
    const projectUnavailableLine = projectUnavailable === 'none' ? null : t('process.projectUnavailable');
    const storedProjects = useTaskStore((state) => state._allProjects);
    const canFileIntoDraftProject = useCallback((task: Task, stored: readonly Project[]) => (
        canProcessInboxFileIntoProject(draft.projectId, task, [...stored, ...projects])
    ), [draft.projectId, projects]);
    const processingTaskId = processingTask?.id;
    useEffect(() => {
        closedDestinationRef.current = null;
        setProjectUnavailable('none');
    }, [processingTaskId]);
    const findReopenedDestination = useCallback((task: Task, stored: { projects: readonly Project[]; sections: readonly Section[] }) => {
        const closed = closedDestinationRef.current;
        if (!closed || !canProcessInboxFileIntoProject(closed.projectId, task, [...stored.projects, ...projects])) return null;
        const chosenAgain = !closed.replaced && !draft.projectId;
        const sectionId = isProcessInboxSectionOpen(closed.sectionId, closed.projectId, stored.sections) ? closed.sectionId : '';
        return { destination: chosenAgain ? { projectId: closed.projectId, sectionId } : null };
    }, [draft.projectId, projects]);
    const takeReopenedDestination = useCallback((destination: ProcessInboxPlace | null) => {
        closedDestinationRef.current = null;
        setProjectUnavailable('none');
        if (!destination) return;
        setField('projectId', destination.projectId);
        setField('sectionId', destination.sectionId);
    }, [setField]);
    const storedAreas = useTaskStore((state) => state._allAreas);
    const draftPlaceClosedAfterSyncedMove = useCallback((latestTask: Task, stored: { projects: readonly Project[]; areas: readonly Area[] }) => {
        const openedTask = processingBaseRef.current;
        return openedTask?.id === latestTask.id && isProcessInboxDestinationClosedAfterSyncedMove(
            { draft, openedDraft: createProcessingDraft(openedTask), openedTask, latestTask },
            { projects: [...stored.projects, ...projects], sections, areas: [...stored.areas, ...areas] },
        );
    }, [areas, createProcessingDraft, draft, processingBaseRef, projects, sections]);
    useEffect(() => {
        if (!processingTask) return;
        if (draftPlaceClosedAfterSyncedMove(processingTask, { projects: storedProjects, areas: storedAreas })) {
            takeTaskDestination(processingTask);
            return;
        }
        const reopened = findReopenedDestination(processingTask, { projects: storedProjects, sections });
        if (reopened) {
            takeReopenedDestination(reopened.destination);
            return;
        }
        if (!canFileIntoDraftProject(processingTask, storedProjects)) {
            closedDestinationRef.current = { projectId: draft.projectId, sectionId: draft.sectionId, replaced: false };
            setField('projectId', '');
            setProjectUnavailable('untold');
        }
        if (!isProcessInboxSectionOpen(draft.sectionId, draft.projectId, sections)) setField('sectionId', '');
        if (!isProcessInboxAreaOpen(draft.areaId, [...storedAreas, ...areas])) setField('areaId', '');
    }, [
        areas,
        canFileIntoDraftProject,
        draft.areaId,
        draft.projectId,
        draft.sectionId,
        draftPlaceClosedAfterSyncedMove,
        findReopenedDestination,
        processingTask,
        sections,
        setField,
        storedAreas,
        storedProjects,
        takeReopenedDestination,
        takeTaskDestination,
    ]);
    const setChosenField = useCallback<TaskDraftSetter>((field, value) => {
        if (field === 'projectId') {
            closedDestinationRef.current = null;
            setProjectUnavailable('none');
        }
        if (field === 'areaId' && closedDestinationRef.current) closedDestinationRef.current.replaced = true;
        setField(field, value);
    }, [setField]);

    const showPrepareFailure = useCallback((prepared: Exclude<PreparedProcessInboxCommit, { ok: true }>) => {
        if (prepared.reason === 'invalid-date-command') {
            showToast(`${t('quickAdd.invalidDateCommand')}: ${prepared.invalidDateCommands.join(', ')}`, 'error');
        } else if (prepared.reason === 'later-start-required') {
            showToast(tFallback(t, 'process.laterStartRequired', 'Choose a start date for Later.'), 'error');
        }
    }, [showToast, t]);

    const applyWorkflowDecision = useCallback(async (
        decision: ProcessInboxDecision,
        options: {
            fields?: ProcessInboxWorkflowFields;
            titleInput?: string;
            fallbackTitle?: string;
            clearStaleReviewAt?: boolean;
            advance?: boolean;
            projectChosenNow?: boolean;
        } = {},
    ): Promise<boolean> => {
        if (!processingTask) return false;
        const { _allProjects: stored, _allAreas, _tasksById, sections: storedSections } = useTaskStore.getState();
        const chosenId = options.fields?.projectId;
        const closed = options.projectChosenNow
            ? stored.some((project) => project.id === chosenId) && !canProcessInboxFileIntoProject(chosenId, processingTask, stored)
            : !canFileIntoDraftProject(processingTask, stored)
                && !draftPlaceClosedAfterSyncedMove(_tasksById.get(processingTask.id) ?? processingTask, { projects: stored, areas: _allAreas });
        const reopened = options.projectChosenNow || decision.type === 'discard' ? null
            : findReopenedDestination(processingTask, { projects: stored, sections: storedSections })?.destination ?? null;
        if (reopened) takeReopenedDestination(reopened);
        const untold = projectUnavailable === 'untold' && !reopened && !options.projectChosenNow && decision.type !== 'skip';
        if (decision.type !== 'discard' && (closed || untold)) {
            if (closed) {
                closedDestinationRef.current = options.projectChosenNow
                    ? { projectId: chosenId ?? '', sectionId: '', replaced: false }
                    : { projectId: draft.projectId, sectionId: draft.sectionId, replaced: false };
                setField('projectId', '');
            }
            setProjectUnavailable('told');
            showToast(t('process.projectUnavailable'), 'info', 6000);
            return false;
        }


        const prepared = prepareDraftCommit(processingTask, decision, { ...options, place: reopened ?? undefined });
        if (!prepared.ok) {
            showPrepareFailure(prepared);
            return false;
        }


        const base = processingBaseRef.current?.id === processingTask.id ? processingBaseRef.current : processingTask;
        const updateTaskFromDraft = (id: string, updates: Partial<Task>) => saveTaskDraftOntoLatest(id, base, {
            ...updates,
            ...(decision.type !== 'skip' && pendingLinks.length > 0 ? { attachments: [...(updates.attachments ?? base.attachments ?? []), ...pendingLinks] } : {}),
        }, {
            write: (taskId, merged): Promise<StoreActionResult> | StoreActionResult => {
                if (Object.keys(merged).length === 0) return { success: true, id: taskId };
                return merged.status === 'done'
                    ? trackInboxCompletion([taskId], () => updateTask(taskId, merged))
                    : updateTask(taskId, merged);
            },
            keepUntouched: true,
        });
        try {
            const outcome = await commitProcessInboxWorkflowEvent(
                processingSession,
                eligibleInboxTasks,
                prepared.event,
                { deleteTask, updateTask: updateTaskFromDraft },
                {
                    entryStep: 'refine',
                    taskUpdates: prepared.taskUpdates,
                    advance: options.advance,
                },
            );
            if (!outcome.writeResult.success) {
                showToast(outcome.writeResult.error || t('task.updateFailed'), 'error');
                return false;
            }
            if (options.advance !== false) applySessionTransition(outcome.session);
            return true;
        } catch (error) {
            reportError('Failed to commit inbox processing decision', error);
            showToast(t('task.updateFailed'), 'error');
            return false;
        }
    }, [
        applySessionTransition,
        canFileIntoDraftProject,
        deleteTask,
        draftPlaceClosedAfterSyncedMove,
        eligibleInboxTasks,
        pendingLinks,
        prepareDraftCommit,
        processingSession,
        processingTask,
        projectUnavailable,
        setField,
        showPrepareFailure,
        showToast,
        t,
        trackInboxCompletion,
        updateTask,
    ]);

    const handleSkip = useCallback(() => {
        void applyWorkflowDecision({ type: 'skip' });
    }, [applyWorkflowDecision]);

    const goToStep = useCallback((nextStep: ProcessingStep) => {
        setGuidedActionability('initial');
        setProcessingSession((current) => enterProcessInboxStep(current, nextStep));
    }, [setGuidedActionability, setProcessingSession]);

    const goBack = useCallback(() => {
        setGuidedActionability('initial');
        setProcessingSession((current) => goBackProcessInboxStep(current));
    }, [setGuidedActionability, setProcessingSession]);

    const buildSomedayFields = useCallback((): ProcessInboxWorkflowFields => ({
        viewSectionIds: setTaskViewSectionId(
            processingTask?.viewSectionIds,
            'someday',
            draft.viewSectionIds?.someday,
        ),
    }), [draft.viewSectionIds?.someday, processingTask?.viewSectionIds]);

    const handleNotActionable = useCallback(async (action: 'trash' | 'someday' | 'reference') => {
        if (!processingTask) return;
        if (action === 'trash') {
            await applyWorkflowDecision({ type: 'discard' });
            return;
        }
        if (action === 'reference') {
            if (
                processingMode === 'guided'
                && (showContextsField || showTagsField || showProjectField || showAreaField)
            ) {
                goToStep('reference');
                return;
            }
            await applyWorkflowDecision({ type: 'reference' });
            return;
        }
        if (processingMode === 'guided') {
            goToStep('someday');
            return;
        }
        await applyWorkflowDecision({ type: 'someday' }, {
            fields: buildSomedayFields(),
            clearStaleReviewAt: isDueForReview(processingTask.reviewAt),
        });
    }, [
        applyWorkflowDecision,
        buildSomedayFields,
        goToStep,
        processingMode,
        processingTask,
        showAreaField,
        showContextsField,
        showProjectField,
        showTagsField,
    ]);

    const handleConfirmReference = useCallback(async () => {
        if (!processingTask) return;
        await applyWorkflowDecision({ type: 'reference' });
    }, [applyWorkflowDecision, processingTask]);

    const handleConfirmSomeday = useCallback(async () => {
        if (!processingTask) return;
        await applyWorkflowDecision({ type: 'someday' }, {
            fields: buildSomedayFields(),
            clearStaleReviewAt: isDueForReview(processingTask.reviewAt),
        });
    }, [applyWorkflowDecision, buildSomedayFields, processingTask]);

    const handleIncubate = useCallback(async () => {
        if (!processingTask) return;
        handleReviewTimeCommit();
        const reviewAt = buildDateTimeUpdate(reviewDate, reviewTimeDraft, reviewTime);
        if (!reviewAt) {
            showToast(tFallback(t, 'process.incubateDateRequired', 'Choose a date to bring this back.'), 'error');
            return;
        }
        await applyWorkflowDecision({ type: 'someday' }, {
            fields: { ...buildSomedayFields(), reviewAt },
        });
    }, [
        applyWorkflowDecision,
        buildSomedayFields,
        handleReviewTimeCommit,
        processingTask,
        reviewDate,
        reviewTime,
        reviewTimeDraft,
        showToast,
        t,
    ]);

    const handleLater = useCallback(async () => {
        if (!processingTask) return;
        handleScheduleTimeCommit();
        const startTime = buildDateTimeUpdate(scheduleDate, scheduleTimeDraft, scheduleTime);
        await applyWorkflowDecision({ type: 'later' }, { fields: { startTime } });
    }, [
        applyWorkflowDecision,
        handleScheduleTimeCommit,
        processingTask,
        scheduleDate,
        scheduleTime,
        scheduleTimeDraft,
    ]);

    const getInitialGuidedStep = useCallback<() => ProcessingStep>(() => (
        processInboxPlan.initialGuidedStep === 'two-minute' ? 'twomin' : 'actionable'
    ), [processInboxPlan.initialGuidedStep]);

    const continueFromProjectCheck = useCallback(() => {
        if (!twoMinuteEnabled) {
            goToStep('decide');
            return;
        }
        goToStep(twoMinuteFirst ? 'decide' : 'twomin');
    }, [goToStep, twoMinuteEnabled, twoMinuteFirst]);

    const handleActionable = useCallback(() => {
        goToStep('projectcheck');
    }, [goToStep]);

    const handleProjectCheckNo = useCallback(() => {
        continueFromProjectCheck();
    }, [continueFromProjectCheck]);

    const changeProjectConversion = (enabled: boolean) => {
        if (enabled && !convertToProject) {
            setProjectNameDraft(draft.title);
            setNextActionDraft('');
            setExtraActionDrafts([]);
        }
        setConvertToProject(enabled);
    };

    const handleProjectCheckYes = () => {
        changeProjectConversion(true);
        goToStep('project');
    };

    const handleTwoMinDone = useCallback(async () => {
        if (!processingTask) return;
        await applyWorkflowDecision({ type: 'complete' });
    }, [applyWorkflowDecision, processingTask]);

    const handleTwoMinNo = useCallback(() => {
        goToStep(twoMinuteFirst ? 'actionable' : 'decide');
    }, [goToStep, twoMinuteFirst]);

    const handleDelegate = useCallback(() => {
        goToStep('delegate');
    }, [goToStep]);

    const handleConfirmWaiting = useCallback(async () => {
        if (!processingTask) return;
        const who = delegateWho.trim();
        const scheduleUpdates = buildScheduleUpdates();
        const applied = await applyWorkflowDecision({
            type: 'waiting',
            followUpAt: delegateFollowUp
                ? new Date(`${delegateFollowUp}T09:00:00`).toISOString()
                : undefined,
        }, {
            fields: {
                ...scheduleUpdates,
                assignedTo: who || undefined,
            },
        });
        if (applied) {
            setDelegateWho('');
            setDelegateFollowUp('');
        }
    }, [
        applyWorkflowDecision,
        buildScheduleUpdates,
        delegateFollowUp,
        delegateWho,
        processingTask,
    ]);

    const handleDelegateBack = useCallback(() => {
        goBack();
    }, [goBack]);

    const handleSendDelegateRequest = useCallback(async () => {
        if (!processingTask) return;
        const title = draft.title.trim() || processingTask.title;
        const baseDescription = draft.description.trim() || processingTask.description || '';
        const who = delegateWho.trim();
        const greeting = who ? `Hi ${who},` : 'Hi,';
        const bodyParts = [
            greeting,
            '',
            `Could you please handle: ${title}`,
            baseDescription ? `\nDetails:\n${baseDescription}` : '',
            '',
            'Thanks!',
        ];
        const body = bodyParts.join('\n');
        const subject = `Delegation: ${title}`;


        const email = resolveDelegateEmail(people, who);
        const mailto = `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        if (!isTauriRuntime()) {
            window.open(mailto);
            return;
        }
        if (email) {
            try {
                const { open } = await import('@tauri-apps/plugin-shell');
                await open(mailto);
                return;
            } catch {

            }
        }
        try {
            await navigator.clipboard.writeText(`${subject}\n\n${body}`);
            showToast(tFallback(t, 'process.delegateRequestCopied', 'Request copied. Paste it into an email or chat.'), 'success');
        } catch (error) {
            reportError('Failed to prepare delegation request', error);
            showToast(tFallback(t, 'process.delegateSendError', 'Could not prepare the request.'), 'error');
        }
    }, [delegateWho, draft.description, draft.title, people, processingTask, showToast, t]);

    const updateSelectedContexts = useCallback((contexts: string[]) => {
        setField('contexts', formatTokenListInput(contexts));
    }, [setField]);

    const updateSelectedTags = useCallback((tags: string[]) => {
        setField('tags', formatTokenListInput(tags));
    }, [setField]);

    const toggleTag = useCallback((tag: string) => {
        const nextTags = selectedTags.includes(tag)
            ? selectedTags.filter((item) => item !== tag)
            : [...selectedTags, tag];
        updateSelectedTags(nextTags);
    }, [selectedTags, updateSelectedTags]);

    const toggleContext = useCallback((ctx: string) => {
        if (ctx.startsWith('#')) {
            toggleTag(ctx);
            return;
        }
        const nextContexts = selectedContexts.includes(ctx)
            ? selectedContexts.filter((item) => item !== ctx)
            : [...selectedContexts, ctx];
        updateSelectedContexts(nextContexts);
    }, [selectedContexts, toggleTag, updateSelectedContexts]);

    const addCustomContext = useCallback((value?: string) => {
        const contexts = parseTokenListInput(value ?? customContext, '@');
        if (contexts.length > 0) {
            updateSelectedContexts(Array.from(new Set([...selectedContexts, ...contexts])));
        }
        setCustomContext('');
    }, [customContext, selectedContexts, setCustomContext, updateSelectedContexts]);

    const addCustomTag = useCallback((value?: string) => {
        const tags = parseTokenListInput(value ?? customTag, '#');
        if (tags.length > 0) {
            updateSelectedTags(Array.from(new Set([...selectedTags, ...tags])));
        }
        setCustomTag('');
    }, [customTag, selectedTags, setCustomTag, updateSelectedTags]);

    const handleSetProject = useCallback(async (projectId: string | null) => {
        if (!processingTask) return;
        await applyWorkflowDecision({ type: 'next' }, {
            fields: { projectId: projectId || undefined },
            projectChosenNow: true,
        });
    }, [
        applyWorkflowDecision,
        processingTask,
    ]);

    const fileIntoDraftProject = useCallback(async () => {
        await applyWorkflowDecision({ type: 'next' });
    }, [applyWorkflowDecision]);

    const handleConfirmContexts = useCallback(() => {
        if (projectFirst) {
            fileIntoDraftProject();
            return;
        }
        if (!showProjectStep) {
            fileIntoDraftProject();
            return;
        }
        goToStep('project');
    }, [fileIntoDraftProject, goToStep, projectFirst, showProjectStep]);

    const handleDefer = useCallback(() => {
        if (showOrganizationStep) {
            const taskContexts = processingTask?.contexts ?? [];
            const taskTags = processingTask?.tags ?? [];
            updateSelectedContexts(taskContexts);
            updateSelectedTags(taskTags);
            goToStep('context');
            return;
        }
        if (projectFirst) {
            fileIntoDraftProject();
            return;
        }
        if (!showProjectStep) {
            fileIntoDraftProject();
            return;
        }
        goToStep('project');
    }, [
        fileIntoDraftProject,
        goToStep,
        processingTask?.contexts,
        processingTask?.tags,
        projectFirst,
        showOrganizationStep,
        showProjectStep,
        updateSelectedContexts,
        updateSelectedTags,
    ]);

    const moveIntoProject = useCallback(async (projectTitle: string, existing: Project | undefined, nextActions: string[]) => {
        if (!processingTask) return;
        const initialProps = {
            ...(showAreaField && draft.areaId ? { areaId: draft.areaId } : {}),
            ...(projectDueDraft ? { dueDate: projectDueDraft } : {}),
        };
        const project = existing ?? await addProject(
            projectTitle,
            DEFAULT_PROJECT_COLOR,
            Object.keys(initialProps).length ? initialProps : undefined,
        );
        if (!project) return;
        for (const title of nextActions.slice(1)) {
            const result = await addTask(title, { status: 'inbox', projectId: project.id });
            if (!result.success) {
                showToast(result.error || t('task.addFailed'), 'error');
                return;
            }
            setExtraActionDrafts((currentDrafts) => {
                const committedIndex = currentDrafts.findIndex((value) => value.trim() === title);
                return committedIndex < 0
                    ? currentDrafts
                    : currentDrafts.filter((_, index) => index !== committedIndex);
            });
        }
        const applied = await applyWorkflowDecision({ type: 'next' }, {
            fields: { projectId: project.id },
            projectChosenNow: true,
            titleInput: nextActions[0] ?? processingTask.title,
            fallbackTitle: processingTask.title,
            advance: false,
        });
        if (!applied) return;
        setExtraActionDrafts([]);
        processNext();
    }, [addProject, addTask, applyWorkflowDecision, draft.areaId, processNext, processingTask, projectDueDraft, setExtraActionDrafts, showAreaField, showToast, t]);

    const handleConvertToProject = useCallback(async () => {
        if (!processingTask || projectConversionInFlightRef.current) return;
        const projectTitle = (projectNameDraft ?? draft.title).trim();
        const nextAction = nextActionDraft.trim();
        const typedTitles = [nextAction, ...extraActionDrafts.map((value) => value.trim())].filter(Boolean);
        if (!projectTitle) return;
        if (typedTitles.length === 0 && !processingTask.checklist?.length) {
            alert(t('process.nextActionRequired'));
            return;
        }
        projectConversionInFlightRef.current = true;
        try {
            const existing = projects.find((project) => (
                isSelectableProjectForTaskAssignment(project)
                && project.title.toLowerCase() === projectTitle.toLowerCase()
            ));
            const state = useTaskStore.getState();
            const source = state._tasksById.get(processingTask.id);
            if (existing || !source) {
                await moveIntoProject(projectTitle, existing, typedTitles);
                return;
            }
            let firstAction: ProjectConversionNextAction | null = null;
            if (nextAction) {
                const prepared = prepareDraftCommit(processingTask, { type: 'next' }, {
                    fields: { projectId: undefined, sectionId: undefined, areaId: undefined },
                    titleInput: nextAction,
                    fallbackTitle: nextAction,
                    description: '',
                });
                if (!prepared.ok) {
                    showPrepareFailure(prepared);
                    return;
                }
                const effect = resolveProcessInboxWorkflowEvent(prepared.event);
                const fields: Partial<Task> = { ...(effect.type === 'update' ? effect.updates : {}), ...prepared.taskUpdates };
                const date = (field: 'startTime' | 'dueDate' | 'reviewAt', key: 'start' | 'due' | 'review') => (
                    fields[field] ?? (dirtyScheduleFieldKeys.has(key) ? null : source[field] ?? null)
                );
                firstAction = {
                    title: fields.title || nextAction,
                    contexts: fields.contexts ?? null,
                    tags: fields.tags ?? null,
                    priority: fields.priority ?? null,
                    energyLevel: fields.energyLevel ?? null,
                    assignedTo: fields.assignedTo ?? null,
                    timeEstimate: fields.timeEstimate ?? null,
                    startTime: date('startTime', 'start'),
                    dueDate: date('dueDate', 'due'),
                    reviewAt: date('reviewAt', 'review'),
                };
            }
            const options: ProjectConversionOptions = {
                nextActions: [
                    ...(firstAction ? [firstAction] : []),
                    ...extraActionDrafts.map((value) => value.trim()).filter(Boolean).map((title) => ({ title })),
                ],
                ...(showAreaField ? { areaId: draft.areaId || null } : {}),
                project: {
                    supportNotes: draft.description.trim() || null,
                    ...(firstAction
                        ? { dueDate: projectDueDraft || null, startDate: null, reviewAt: null }
                        : projectDueDraft ? { dueDate: projectDueDraft } : {}),
                    ...(pendingLinks.length > 0 ? { attachments: [...(source.attachments ?? []), ...pendingLinks] } : {}),
                },
            };
            const planned = prepareChecklistProjectConversion(state, source, projectTitle,
                undefined, undefined, undefined, options);
            if (!planned.success) {
                if (planned.error === 'task.expandChecklistNameExists' || planned.error === 'task.expandChecklistSchedule') {
                    await moveIntoProject(projectTitle, undefined, typedTitles);
                } else {
                    showToast(t(planned.error), 'error');
                }
                return;
            }
            const command = planned.command;
            const retryOnSaveFailure = (error: string | undefined, retry: () => Promise<void>) => (
                error === 'task.expandChecklistSaveFailed' ? { label: t('common.retry'), onClick: () => { void retry(); } } : undefined
            );
            const undo = async () => {
                const restored = await useTaskStore.getState().undoChecklistToProject(command);
                if (!restored.success) showToast(t(restored.error || 'task.expandChecklistConflict'), 'error', 6000,
                    retryOnSaveFailure(restored.error, undo));
            };
            const convert = async (isRetry: boolean) => {
                const converted = await useTaskStore.getState().convertChecklistToProject(command);
                if (!converted.success) {
                    showToast(t(converted.error || 'task.expandChecklistSaveFailed'), 'error', 6000,
                        retryOnSaveFailure(converted.error, () => convert(true)));
                    return;
                }
                showToast(t('task.promoteToProjectCreated'), 'success', 6000, { label: t('common.undo'), onClick: () => { void undo(); } });
                if (isRetry) return;
                setExtraActionDrafts([]);
                processNext();
            };
            await convert(false);
        } catch (error) {
            reportError('Failed to create project from inbox processing', error);
            showToast(tFallback(t, 'projects.createFailed', 'Failed to create project'), 'error');
        } finally {
            projectConversionInFlightRef.current = false;
        }
    }, [
        dirtyScheduleFieldKeys,
        draft.areaId,
        draft.description,
        draft.title,
        extraActionDrafts,
        moveIntoProject,
        nextActionDraft,
        pendingLinks,
        prepareDraftCommit,
        processNext,
        processingTask,
        projectDueDraft,
        projectNameDraft,
        projects,
        showAreaField,
        showPrepareFailure,
        showToast,
        t,
    ]);

    const handleRefineNext = useCallback(() => {
        goToStep(getInitialGuidedStep());
    }, [getInitialGuidedStep, goToStep]);

    const handleCreatePerson = useCallback(async (name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const person = await addPerson(trimmed);
        if (!person) showToast(tFallback(t, 'task.addFailed', 'Failed to add task'), 'error');
    }, [addPerson, showToast, t]);


    const handleCreateSection = useCallback(async (title: string) => {
        const trimmed = title.trim();
        if (!trimmed || !draft.projectId) return null;
        const existing = sections.find((section) => (
            section.projectId === draft.projectId && !section.deletedAt
            && section.title.toLowerCase() === trimmed.toLowerCase()
        ));
        if (existing) return existing.id;
        try {
            return (await addSection(draft.projectId, trimmed))?.id ?? null;
        } catch (error) {
            reportError('Failed to create a project section during Inbox Processing', error);
            return null;
        }
    }, [addSection, draft.projectId, sections]);

    const handleCreateSomedaySection = useCallback(async (title: string) => {
        try {
            return await createSomedaySection(title);
        } catch (error) {
            reportError('Failed to create Someday section during Inbox Processing', error);
            showToast(tFallback(t, 'viewSections.updateFailed', 'Could not update Someday sections.'), 'error');
            return null;
        }
    }, [showToast, t]);

    const handleQuickSubmit = useCallback(async () => {
        handleScheduleTimeCommit();
        handleDueTimeCommit();
        handleReviewTimeCommit();
        if (quickActionability === 'later') {
            await handleLater();
            return;
        }
        if (quickActionability === 'incubate') {
            await handleIncubate();
            return;
        }
        if (quickActionability !== 'actionable') {
            await handleNotActionable(quickActionability);
            return;
        }
        if (convertToProject) {
            await handleConvertToProject();
            return;
        }
        if (quickTwoMinuteChoice === 'yes') {
            await handleTwoMinDone();
            return;
        }
        if (quickExecutionChoice === 'delegate') {
            await handleConfirmWaiting();
            return;
        }
        await fileIntoDraftProject();
    }, [
        convertToProject,
        fileIntoDraftProject,
        handleConfirmWaiting,
        handleConvertToProject,
        handleDueTimeCommit,
        handleIncubate,
        handleLater,
        handleNotActionable,
        handleReviewTimeCommit,
        handleScheduleTimeCommit,
        handleTwoMinDone,
        quickActionability,
        quickExecutionChoice,
        quickTwoMinuteChoice,
    ]);

    const showStartButton = inboxCount > 0 && !isProcessing;
    const taxonomy = settings?.taxonomy;
    const tokenCatalog = useMemo(() => getTaskTokenCatalog(allTasks, taxonomy), [allTasks, taxonomy]);

    const options = useMemo<InboxProcessingOptionLists>(() => ({
        projects,
        sections,
        areas: activeAreas,
        allContexts: [...new Set([...allContexts, ...tokenCatalog.contexts])],
        allTags: [...new Set([...allTags, ...tokenCatalog.tags])],
        suggestedContexts,
        suggestedTags,
        personOptions,
        timeEstimateOptions,
    }), [
        activeAreas,
        allContexts,
        allTags,
        personOptions,
        projects,
        sections,
        suggestedContexts,
        suggestedTags,
        timeEstimateOptions,
        tokenCatalog,
    ]);

    const quickPanelProps = isProcessing && processingTask && processingMode === 'quick'
        ? {
            t,
            processingTask,
            remainingCount: remainingInboxCount,
            draft,
            setField: setChosenField,
            projectUnavailable: projectUnavailableLine,
            similarTasks,
            linkAttachments,
            onAddLinks: addLinks,
            onImportPastedImage: importPastedImage,
            visibility,
            options,
            settings,
            processingMode,
            onModeChange: setProcessingMode,
            onSkip: handleSkip,
            onClose: closeProcessing,
            isReturningItem,
            actionabilityChoice: quickActionability,
            setActionabilityChoice: setQuickActionability,
            twoMinuteChoice: quickTwoMinuteChoice,
            setTwoMinuteChoice: setQuickTwoMinuteChoice,
            executionChoice: quickExecutionChoice,
            setExecutionChoice: setQuickExecutionChoice,
            scheduleFields,
            visibleScheduleFieldKeys,
            delegateWho,
            setDelegateWho,
            delegateFollowUp,
            setDelegateFollowUp,
            onSendDelegateRequest: handleSendDelegateRequest,
            onCreatePerson: handleCreatePerson,
            onCreateSomedaySection: handleCreateSomedaySection,
            onCreateSection: handleCreateSection,
            toggleContext,
            toggleTag,
            convertToProject,
            setConvertToProject: changeProjectConversion,
            projectName: projectNameDraft ?? draft.title,
            setProjectName: setProjectNameDraft,
            nextActionDraft,
            setNextActionDraft,
            extraActionDrafts,
            setExtraActionDrafts,
            projectDueDate: projectDueDraft,
            setProjectDueDate: setProjectDueDraft,
            addProject,
            onSubmit: handleQuickSubmit,
        }
        : null;

    const wizardProps: InboxProcessingWizardProps = {
        t,
        isProcessing,
        processingTask,
        processingMode,
        onModeChange: setProcessingMode,
        processingStep,
        actionabilityChoice: guidedActionability,
        setActionabilityChoice: setGuidedActionability,
        draft,
        setField: setChosenField,
        projectUnavailable: projectUnavailableLine,
        similarTasks,
        linkAttachments,
        onAddLinks: addLinks,
        onImportPastedImage: importPastedImage,
        visibility,
        options,
        setIsProcessing,
        canGoBack: stepHistory.length > 0,
        onBack: goBack,
        handleRefineNext,
        handleSkip,
        handleNotActionable,
        handleLater,
        handleIncubate,
        handleActionable,
        isReturningItem,
        showDoneNowShortcut: twoMinuteEnabled && !twoMinuteFirst,
        handleProjectCheckNo,
        handleProjectCheckYes,
        handleTwoMinDone,
        handleTwoMinNo,
        handleDefer,
        handleDelegate,
        delegateWho,
        setDelegateWho,
        delegateFollowUp,
        setDelegateFollowUp,
        handleDelegateBack,
        handleSendDelegateRequest,
        handleConfirmWaiting,
        handleConfirmReference,
        handleConfirmSomeday,
        onCreatePerson: handleCreatePerson,
        onCreateSomedaySection: handleCreateSomedaySection,
        onCreateSection: handleCreateSection,
        customContext,
        setCustomContext,
        addCustomContext,
        customTag,
        setCustomTag,
        addCustomTag,
        toggleContext,
        toggleTag,
        handleConfirmContexts,
        convertToProject,
        setConvertToProject: changeProjectConversion,
        projectName: projectNameDraft ?? draft.title,
        setProjectName: setProjectNameDraft,
        setNextActionDraft,
        nextActionDraft,
        extraActionDrafts,
        setExtraActionDrafts,
        projectDueDate: projectDueDraft,
        setProjectDueDate: setProjectDueDraft,
        handleConvertToProject,
        projectSearch,
        setProjectSearch,
        filteredProjects,
        addProject,
        handleSetProject,
        hasExactProjectMatch,
        areaById,
        remainingCount: remainingInboxCount,
        showProjectInRefine: projectFirst && showProjectStep,
        scheduleFields,
        visibleScheduleFieldKeys,
        settings,
    };

    return {
        inboxCount,
        quickPanelProps,
        showStartButton,
        startProcessing,
        wizardProps,
    };
}
