import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    createProcessInboxSession,
    collectTaskTokenUsage,
    createTaskDraft,
    getFrequentTaskTokensFromUsage,
    getRecentTaskTokensFromUsage,
    filterProjectsBySelectedArea,
    getProjectChoiceState,
    normalizeClockTimeInput,
    openProcessInboxTask,
    resolveDefaultNewTaskAreaId,
    resolveProcessInboxPlan,
    selectProcessInboxCandidates,
    setTaskDraftField,
    type AppData,
    type Attachment,
    type Area,
    resolveTimeEstimateOptions,
    type ProcessInboxSession,
    type Project,
    type Task,
    type TaskDraft,
    type TaskDraftSetter,
    type TaskTokenUsage,
    type TimeEstimate,
    useTaskStore,
} from '@mindwtr/core';

import type {
    QuickActionabilityChoice,
    QuickExecutionChoice,
    QuickTwoMinuteChoice,
} from '../../InboxProcessingQuickPanel';
import type { InboxProcessingScheduleFieldKey, InboxProcessingScheduleFieldsControls } from '../../InboxProcessingScheduleFields';
import type { GuidedActionabilityChoice, ProcessingStep } from '../../InboxProcessingWizard';
import { isTaskVisibleInInbox } from '@mindwtr/core';
import { logInfo } from '../../../lib/app-log';
import {
    getDateFieldDraft,
    mergeSuggestedTokens,
    resolveCommittedTime,
    type InboxProcessingVisibility,
} from './inbox-processing-utils';

type ProcessingMode = 'guided' | 'quick';

const DATE_FIELD_OF_CHOICE: Partial<Record<GuidedActionabilityChoice | QuickActionabilityChoice, 'start' | 'review'>> = {
    later: 'start',
    incubate: 'review',
};

const suggestTokens = (usage: readonly TaskTokenUsage[]): string[] => mergeSuggestedTokens(
    getRecentTaskTokensFromUsage(usage, 6),
    getFrequentTaskTokensFromUsage(usage, 6),
).slice(0, 8);


const EMPTY_PROCESSING_DRAFT: TaskDraft = createTaskDraft({
    id: '',
    title: '',
    status: 'inbox',
    createdAt: '',
    updatedAt: '',
} as Task);

const SAVED_PROCESSING_DRAFT = 'mindwtr:inbox-processing-draft';

type SavedProcessingDraft = {
    taskId: string;
    baseUpdatedAt: string;
    mode: ProcessingMode;
    step: ProcessingStep | null;
    stepHistory: ProcessingStep[];
    guidedActionability: GuidedActionabilityChoice;
    quickActionability: QuickActionabilityChoice;
    quickTwoMinuteChoice: QuickTwoMinuteChoice;
    quickExecutionChoice: QuickExecutionChoice;
    draft: TaskDraft;
    pendingLinks: Attachment[];
    delegateWho: string;
    delegateFollowUp: string;
    convertToProject: boolean;
    projectNameDraft: string | null;
    nextActionDraft: string;
    extraActionDrafts: string[];
    projectDueDraft: string;
    customContext: string;
    customTag: string;
    scheduleDate: string;
    scheduleTime: string;
    scheduleTimeDraft: string;
    dueDate: string;
    dueTime: string;
    dueTimeDraft: string;
    reviewDate: string;
    reviewTime: string;
    reviewTimeDraft: string;
    dirtyScheduleFieldKeys: InboxProcessingScheduleFieldKey[];
};

const readSavedProcessingDraft = (): SavedProcessingDraft | null => {
    try {
        const saved = JSON.parse(window.sessionStorage.getItem(SAVED_PROCESSING_DRAFT) ?? 'null') as SavedProcessingDraft | null;
        return typeof saved?.taskId === 'string' ? saved : null;
    } catch {
        return null;
    }
};

const writeSavedProcessingDraft = (saved: string | null) => {
    try {
        if (saved === null) window.sessionStorage.removeItem(SAVED_PROCESSING_DRAFT);
        else window.sessionStorage.setItem(SAVED_PROCESSING_DRAFT, saved);
    } catch {
        return;
    }
};

export const findResumableProcessingTask = (tasks: readonly Task[]): Task | undefined => {
    const saved = readSavedProcessingDraft();
    if (!saved) return undefined;
    const task = tasks.find((candidate) => candidate.id === saved.taskId);
    if (task && task.updatedAt === saved.baseUpdatedAt) return task;
    writeSavedProcessingDraft(null);
    return undefined;
};

export const forgetSavedProcessingDraft = (taskId: string | null) => {
    if (taskId && readSavedProcessingDraft()?.taskId === taskId) writeSavedProcessingDraft(null);
};

type UseInboxProcessingStateParams = {
    tasks: Task[];
    projects: Project[];
    areas: Area[];
    settings?: AppData['settings'];
};

export function useInboxProcessingState({
    tasks,
    projects,
    areas,
    settings,
}: UseInboxProcessingStateParams) {
    const [processingMode, setProcessingModeValue] = useState<ProcessingMode>('guided');
    const [processingSession, setProcessingSession] = useState<ProcessInboxSession<ProcessingStep>>(
        () => createProcessInboxSession('actionable'),
    );
    const [guidedActionability, setGuidedActionabilityValue] = useState<GuidedActionabilityChoice>('initial');
    const [quickActionability, setQuickActionabilityValue] = useState<QuickActionabilityChoice>('actionable');
    const [quickTwoMinuteChoice, setQuickTwoMinuteChoice] = useState<QuickTwoMinuteChoice>('no');
    const [quickExecutionChoice, setQuickExecutionChoice] = useState<QuickExecutionChoice>('defer');


    const [draft, setDraft] = useState<TaskDraft>(EMPTY_PROCESSING_DRAFT);
    const [pendingLinks, setPendingLinks] = useState<Attachment[]>([]);
    const [delegateWho, setDelegateWho] = useState('');
    const [delegateFollowUp, setDelegateFollowUp] = useState('');
    const [projectSearch, setProjectSearch] = useState('');
    const [convertToProject, setConvertToProject] = useState(false);
    const [projectNameDraft, setProjectNameDraft] = useState<string | null>(null);
    const [nextActionDraft, setNextActionDraft] = useState('');
    const [extraActionDrafts, setExtraActionDrafts] = useState<string[]>([]);
    const [projectDueDraft, setProjectDueDraft] = useState('');
    const [customContext, setCustomContext] = useState('');
    const [customTag, setCustomTag] = useState('');
    const [scheduleDate, setScheduleDate] = useState('');
    const [scheduleTime, setScheduleTime] = useState('');
    const [scheduleTimeDraft, setScheduleTimeDraft] = useState('');
    const [dueDate, setDueDate] = useState('');
    const [dueTime, setDueTime] = useState('');
    const [dueTimeDraft, setDueTimeDraft] = useState('');
    const [reviewDate, setReviewDate] = useState('');
    const [reviewTime, setReviewTime] = useState('');
    const [reviewTimeDraft, setReviewTimeDraft] = useState('');
    const [dirtyScheduleFieldKeys, setDirtyScheduleFieldKeys] = useState<ReadonlySet<InboxProcessingScheduleFieldKey>>(
        () => new Set(),
    );

    const defaultScheduleTime = normalizeClockTimeInput(settings?.gtd?.defaultScheduleTime) || '';
    const processInboxPlan = useMemo(() => resolveProcessInboxPlan(settings), [settings]);
    const {
        defaultMode: defaultProcessingMode,
        twoMinuteEnabled,
        twoMinuteFirst,
        projectFirst,
        contextStepEnabled,
        scheduleEnabled,
        prioritiesEnabled,
        timeEstimatesEnabled,
        referenceEnabled,
        showProjectStep,
        showOrganizationStep,
        showScheduleFields,
    } = processInboxPlan;
    const {
        project: showProjectField,
        area: showAreaField,
        contexts: showContextsField,
        tags: showTagsField,
        priority: showPriorityField,
        energyLevel: showEnergyLevelField,
        assignedTo: showAssignedToField,
        timeEstimate: showTimeEstimateField,
    } = processInboxPlan.visibleFields;
    const visibleScheduleFieldKeys = useMemo<InboxProcessingScheduleFieldKey[]>(() => (
        processInboxPlan.visibleScheduleFields.map((field) => {
            if (field === 'startTime') return 'start';
            if (field === 'dueDate') return 'due';
            return 'review';
        })
    ), [processInboxPlan.visibleScheduleFields]);
    const visibility = useMemo<InboxProcessingVisibility>(() => ({
        showProjectField,
        showAreaField,
        showContextsField,
        showTagsField,
        showPriorityField,
        showEnergyLevelField,
        showAssignedToField,
        showTimeEstimateField,
        showScheduleFields,
        showReferenceOption: referenceEnabled,
    }), [
        referenceEnabled,
        showAreaField,
        showAssignedToField,
        showContextsField,
        showEnergyLevelField,
        showPriorityField,
        showProjectField,
        showScheduleFields,
        showTagsField,
        showTimeEstimateField,
    ]);

    const areaById = useMemo(() => new Map(areas.map((area) => [area.id, area])), [areas]);
    const projectMap = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);


    const setField = useCallback<TaskDraftSetter>((field, value) => {
        setDraft((current) => {
            let next = setTaskDraftField(current, field, value);
            if (field === 'areaId' && next.areaId && next.projectId
                && projectMap.get(next.projectId)?.areaId !== next.areaId) {
                next = setTaskDraftField(next, 'projectId', '');
            }
            return next.projectId === current.projectId ? next : setTaskDraftField(next, 'sectionId', '');
        });
    }, [projectMap]);
    const processingStep = processingSession.currentStep ?? 'actionable';
    const stepHistory = processingSession.stepHistory;
    const skippedIds = processingSession.skippedTaskIds;

    const { filteredProjects, exactMatch: exactProjectMatch } = useMemo(
        () => getProjectChoiceState(
            filterProjectsBySelectedArea(projects, draft.areaId || undefined),
            projectSearch,
            projects,
        ),
        [draft.areaId, projects, projectSearch],
    );
    const hasExactProjectMatch = Boolean(exactProjectMatch);

    const activeAreas = useMemo(
        () => areas.filter((area) => !area.deletedAt).sort((a, b) => a.order - b.order),
        [areas],
    );

    const eligibleInboxTasks = useMemo(
        () => selectProcessInboxCandidates(tasks, (task) => isTaskVisibleInInbox(task, { projectById: projectMap })),
        [projectMap, tasks],
    );
    const processingTask = useMemo(
        () => eligibleInboxTasks.find((task) => task.id === processingSession.currentTaskId) ?? null,
        [eligibleInboxTasks, processingSession.currentTaskId],
    );
    const inboxCount = eligibleInboxTasks.length;

    const remainingInboxCount = useMemo(
        () => eligibleInboxTasks.filter((task) => !skippedIds.has(task.id)).length,
        [eligibleInboxTasks, skippedIds],
    );

    const resetProcessingSession = useCallback(() => {
        setProcessingModeValue(defaultProcessingMode);
        setProcessingSession(createProcessInboxSession('actionable'));
        setGuidedActionabilityValue('initial');
        setQuickActionabilityValue('actionable');
        setQuickTwoMinuteChoice('no');
        setQuickExecutionChoice('defer');
        setDraft(EMPTY_PROCESSING_DRAFT);
        setPendingLinks([]);
        setDelegateWho('');
        setDelegateFollowUp('');
        setProjectSearch('');
        setConvertToProject(false);
        setProjectNameDraft(null);
        setNextActionDraft('');
        setExtraActionDrafts([]);
        setProjectDueDraft('');
        setCustomContext('');
        setCustomTag('');
        setScheduleDate('');
        setScheduleTime('');
        setScheduleTimeDraft('');
        setDueDate('');
        setDueTime('');
        setDueTimeDraft('');
        setReviewDate('');
        setReviewTime('');
        setReviewTimeDraft('');
        setDirtyScheduleFieldKeys(new Set());
    }, [defaultProcessingMode]);


    const processingBaseRef = useRef<Task | null>(null);
    const untouchedDraftRef = useRef<string | null | undefined>(undefined);

    const defaultAreaIdRef = useRef<string | undefined>(undefined);
    defaultAreaIdRef.current = resolveDefaultNewTaskAreaId(settings, areas);
    const createProcessingDraft = useCallback((task: Task): TaskDraft => {
        const taskDraft = createTaskDraft(task);
        const defaultAreaId = defaultAreaIdRef.current;
        if (task.projectId) return setTaskDraftField(taskDraft, 'areaId', '');
        return !task.areaId && defaultAreaId ? setTaskDraftField(taskDraft, 'areaId', defaultAreaId) : taskDraft;
    }, []);
    const takeTaskDestination = useCallback((task: Task) => {
        const { projectId, sectionId, areaId } = task;
        if (processingBaseRef.current) processingBaseRef.current = { ...processingBaseRef.current, projectId, sectionId, areaId };
        const taken = createProcessingDraft(task);
        setDraft((current) => ({ ...current, projectId: taken.projectId, sectionId: taken.sectionId, areaId: taken.areaId }));
        void logInfo('Process Inbox took the synced destination', {
            scope: 'inbox',
            extra: { releaseCheck: 'v1.4.2/inbox-moved-destination' },
        });
    }, [createProcessingDraft]);
    const hydrateProcessingTask = useCallback((
        task: Task,
        session?: ProcessInboxSession<ProcessingStep>,
    ) => {
        processingBaseRef.current = task;
        setPendingLinks([]);
        setDelegateWho('');
        setDelegateFollowUp('');
        setProcessingSession((current) => openProcessInboxTask(session ?? current, task.id, 'refine'));
        setGuidedActionabilityValue('initial');
        setQuickActionabilityValue('actionable');
        setQuickTwoMinuteChoice('no');
        setQuickExecutionChoice('defer');


        setDraft(createProcessingDraft(task));
        setCustomContext('');
        setCustomTag('');
        setProjectSearch('');
        setConvertToProject(false);
        setProjectNameDraft(null);
        setNextActionDraft('');
        setExtraActionDrafts([]);
        setProjectDueDraft('');
        const startDraft = getDateFieldDraft(task.startTime);
        setScheduleDate(startDraft.date);
        setScheduleTime(startDraft.time);
        setScheduleTimeDraft(startDraft.timeDraft);
        const dueDraft = getDateFieldDraft(task.dueDate);
        setDueDate(dueDraft.date);
        setDueTime(dueDraft.time);
        setDueTimeDraft(dueDraft.timeDraft);
        const reviewDraft = getDateFieldDraft(task.reviewAt);
        setReviewDate(reviewDraft.date);
        setReviewTime(reviewDraft.time);
        setReviewTimeDraft(reviewDraft.timeDraft);
        setDirtyScheduleFieldKeys(new Set());

        const saved = readSavedProcessingDraft();
        if (saved?.taskId !== task.id || saved.baseUpdatedAt !== task.updatedAt) {
            untouchedDraftRef.current = undefined;
            return;
        }
        untouchedDraftRef.current = null;
        setProcessingModeValue(saved.mode);
        setProcessingSession((current) => ({ ...current, currentStep: saved.step, stepHistory: saved.stepHistory }));
        setGuidedActionabilityValue(saved.guidedActionability ?? 'initial');
        setQuickActionabilityValue(saved.quickActionability);
        setQuickTwoMinuteChoice(saved.quickTwoMinuteChoice);
        setQuickExecutionChoice(saved.quickExecutionChoice);
        setDraft(saved.draft);
        setPendingLinks(saved.pendingLinks);
        setDelegateWho(saved.delegateWho);
        setDelegateFollowUp(saved.delegateFollowUp);
        setConvertToProject(saved.convertToProject);
        setProjectNameDraft(saved.projectNameDraft);
        setNextActionDraft(saved.nextActionDraft);
        setExtraActionDrafts(saved.extraActionDrafts);
        setProjectDueDraft(saved.projectDueDraft);
        setCustomContext(saved.customContext);
        setCustomTag(saved.customTag);
        setScheduleDate(saved.scheduleDate);
        setScheduleTime(saved.scheduleTime);
        setScheduleTimeDraft(saved.scheduleTimeDraft);
        setDueDate(saved.dueDate);
        setDueTime(saved.dueTime);
        setDueTimeDraft(saved.dueTimeDraft);
        setReviewDate(saved.reviewDate);
        setReviewTime(saved.reviewTime);
        setReviewTimeDraft(saved.reviewTimeDraft);
        setDirtyScheduleFieldKeys(new Set(saved.dirtyScheduleFieldKeys));
        void logInfo('Inbox processing draft restored', {
            scope: 'inbox',
            extra: { releaseCheck: 'v1.4.1/inbox-process-draft-restored', step: saved.step ?? 'refine' },
        });
    }, [createProcessingDraft]);

    useEffect(() => {
        const base = processingBaseRef.current;
        if (!processingTask || !base || base.id !== processingSession.currentTaskId) return;
        const answer: Omit<SavedProcessingDraft, 'taskId' | 'baseUpdatedAt'> = {
            mode: processingMode,
            step: processingSession.currentStep,
            stepHistory: [...processingSession.stepHistory],
            guidedActionability,
            quickActionability,
            quickTwoMinuteChoice,
            quickExecutionChoice,
            draft,
            pendingLinks,
            delegateWho,
            delegateFollowUp,
            convertToProject,
            projectNameDraft,
            nextActionDraft,
            extraActionDrafts,
            projectDueDraft,
            customContext,
            customTag,
            scheduleDate,
            scheduleTime,
            scheduleTimeDraft,
            dueDate,
            dueTime,
            dueTimeDraft,
            reviewDate,
            reviewTime,
            reviewTimeDraft,
            dirtyScheduleFieldKeys: [...dirtyScheduleFieldKeys],
        };
        const answerJson = JSON.stringify(answer);
        if (untouchedDraftRef.current === undefined) {
            untouchedDraftRef.current = answerJson;
            return;
        }
        if (answerJson === untouchedDraftRef.current) {
            forgetSavedProcessingDraft(base.id);
            return;
        }
        writeSavedProcessingDraft(JSON.stringify({ taskId: base.id, baseUpdatedAt: base.updatedAt, ...answer }));
    }, [
        convertToProject,
        customContext,
        customTag,
        delegateFollowUp,
        delegateWho,
        dirtyScheduleFieldKeys,
        draft,
        dueDate,
        dueTime,
        dueTimeDraft,
        extraActionDrafts,
        guidedActionability,
        nextActionDraft,
        pendingLinks,
        processingMode,
        processingSession.currentStep,
        processingSession.currentTaskId,
        processingSession.stepHistory,
        processingTask,
        projectDueDraft,
        projectNameDraft,
        quickActionability,
        quickExecutionChoice,
        quickTwoMinuteChoice,
        reviewDate,
        reviewTime,
        reviewTimeDraft,
        scheduleDate,
        scheduleTime,
        scheduleTimeDraft,
    ]);

    const getDerivedState = useTaskStore((state) => state.getDerivedState);
    const { suggestedContexts, suggestedTags } = useMemo(() => {
        const storeDerived = tasks === useTaskStore.getState().tasks ? getDerivedState() : null;
        return {
            suggestedContexts: suggestTokens(storeDerived?.contextTokenUsage
                ?? collectTaskTokenUsage(tasks, (task) => task.contexts, { prefix: '@' })),
            suggestedTags: suggestTokens(storeDerived?.tagTokenUsage
                ?? collectTaskTokenUsage(tasks, (task) => task.tags, { prefix: '#' })),
        };
    }, [getDerivedState, tasks]);

    const handleProcessingTimeCommit = useCallback((
        draft: string,
        committed: string,
        setDraft: (value: string) => void,
        setTime: (value: string) => void,
    ) => {
        const resolved = resolveCommittedTime(draft, committed);
        setDraft(resolved.timeDraft);
        setTime(resolved.time);
    }, []);

    const handleDateFieldChange = useCallback((
        value: string,
        setDateValue: (value: string) => void,
        setTimeValue: (value: string) => void,
        setTimeDraftValue: (value: string) => void,
        currentTime: string,
        currentTimeDraft: string,
    ) => {
        setDateValue(value);
        if (!value) {
            setTimeValue('');
            setTimeDraftValue('');
            return;
        }
        if (defaultScheduleTime && !currentTime && !currentTimeDraft) {
            setTimeValue(defaultScheduleTime);
            setTimeDraftValue(defaultScheduleTime);
        }
    }, [defaultScheduleTime]);

    const markScheduleFieldDirty = useCallback((field: InboxProcessingScheduleFieldKey) => {
        setDirtyScheduleFieldKeys((current) => {
            if (current.has(field)) return current;
            return new Set([...current, field]);
        });
    }, []);

    const openChoice = processingMode === 'quick' ? quickActionability : guidedActionability;
    const openChoiceDateField = DATE_FIELD_OF_CHOICE[openChoice] ?? null;
    const dropDateOfOpenChoice = useCallback(() => {
        const task = processingBaseRef.current;
        if (!task || !openChoiceDateField || !dirtyScheduleFieldKeys.has(openChoiceDateField)) return;
        if (openChoiceDateField === 'start') {
            const { date, time, timeDraft } = getDateFieldDraft(task.startTime);
            setScheduleDate(date);
            setScheduleTime(time);
            setScheduleTimeDraft(timeDraft);
        } else {
            const { date, time, timeDraft } = getDateFieldDraft(task.reviewAt);
            setReviewDate(date);
            setReviewTime(time);
            setReviewTimeDraft(timeDraft);
        }
        setDirtyScheduleFieldKeys((current) => new Set([...current].filter((field) => field !== openChoiceDateField)));
    }, [dirtyScheduleFieldKeys, openChoiceDateField]);
    const setProcessingMode = useCallback((mode: ProcessingMode) => {
        if (mode === processingMode) return;
        dropDateOfOpenChoice();
        setGuidedActionabilityValue('initial');
        setProcessingModeValue(mode);
    }, [dropDateOfOpenChoice, processingMode]);
    const setGuidedActionability = useCallback((choice: GuidedActionabilityChoice) => {
        if (choice !== guidedActionability) dropDateOfOpenChoice();
        setGuidedActionabilityValue(choice);
    }, [dropDateOfOpenChoice, guidedActionability]);
    const setQuickActionability = useCallback((choice: QuickActionabilityChoice) => {
        if (choice !== quickActionability) dropDateOfOpenChoice();
        setQuickActionabilityValue(choice);
    }, [dropDateOfOpenChoice, quickActionability]);

    const handleScheduleTimeCommit = useCallback(() => {
        handleProcessingTimeCommit(scheduleTimeDraft, scheduleTime, setScheduleTimeDraft, setScheduleTime);
    }, [handleProcessingTimeCommit, scheduleTime, scheduleTimeDraft]);

    const handleDueTimeCommit = useCallback(() => {
        handleProcessingTimeCommit(dueTimeDraft, dueTime, setDueTimeDraft, setDueTime);
    }, [dueTime, dueTimeDraft, handleProcessingTimeCommit]);

    const handleReviewTimeCommit = useCallback(() => {
        handleProcessingTimeCommit(reviewTimeDraft, reviewTime, setReviewTimeDraft, setReviewTime);
    }, [handleProcessingTimeCommit, reviewTime, reviewTimeDraft]);

    const handleScheduleDateChange = useCallback((value: string) => {
        markScheduleFieldDirty('start');
        handleDateFieldChange(value, setScheduleDate, setScheduleTime, setScheduleTimeDraft, scheduleTime, scheduleTimeDraft);
    }, [handleDateFieldChange, markScheduleFieldDirty, scheduleTime, scheduleTimeDraft]);

    const handleDueDateChange = useCallback((value: string) => {
        markScheduleFieldDirty('due');
        handleDateFieldChange(value, setDueDate, setDueTime, setDueTimeDraft, dueTime, dueTimeDraft);
    }, [dueTime, dueTimeDraft, handleDateFieldChange, markScheduleFieldDirty]);

    const handleReviewDateChange = useCallback((value: string) => {
        markScheduleFieldDirty('review');
        handleDateFieldChange(value, setReviewDate, setReviewTime, setReviewTimeDraft, reviewTime, reviewTimeDraft);
    }, [handleDateFieldChange, markScheduleFieldDirty, reviewTime, reviewTimeDraft]);

    const clearScheduleDate = useCallback(() => {
        markScheduleFieldDirty('start');
        setScheduleDate('');
        setScheduleTime('');
        setScheduleTimeDraft('');
    }, [markScheduleFieldDirty]);

    const clearDueDate = useCallback(() => {
        markScheduleFieldDirty('due');
        setDueDate('');
        setDueTime('');
        setDueTimeDraft('');
    }, [markScheduleFieldDirty]);

    const clearReviewDate = useCallback(() => {
        markScheduleFieldDirty('review');
        setReviewDate('');
        setReviewTime('');
        setReviewTimeDraft('');
    }, [markScheduleFieldDirty]);

    const setScheduleDateOnly = useCallback(() => {
        markScheduleFieldDirty('start');
        setScheduleTime('');
        setScheduleTimeDraft('');
    }, [markScheduleFieldDirty]);

    const setDueDateOnly = useCallback(() => {
        markScheduleFieldDirty('due');
        setDueTime('');
        setDueTimeDraft('');
    }, [markScheduleFieldDirty]);

    const setReviewDateOnly = useCallback(() => {
        markScheduleFieldDirty('review');
        setReviewTime('');
        setReviewTimeDraft('');
    }, [markScheduleFieldDirty]);

    const handleScheduleTimeDraftChange = useCallback((value: string) => {
        markScheduleFieldDirty('start');
        setScheduleTimeDraft(value);
    }, [markScheduleFieldDirty]);

    const handleDueTimeDraftChange = useCallback((value: string) => {
        markScheduleFieldDirty('due');
        setDueTimeDraft(value);
    }, [markScheduleFieldDirty]);

    const handleReviewTimeDraftChange = useCallback((value: string) => {
        markScheduleFieldDirty('review');
        setReviewTimeDraft(value);
    }, [markScheduleFieldDirty]);

    const scheduleFields = useMemo<InboxProcessingScheduleFieldsControls>(() => ({
        start: {
            date: scheduleDate,
            timeDraft: scheduleTimeDraft,
            hasTime: Boolean(scheduleTime),
            onDateChange: handleScheduleDateChange,
            onTimeDraftChange: handleScheduleTimeDraftChange,
            onTimeCommit: handleScheduleTimeCommit,
            onClear: clearScheduleDate,
            onDateOnly: setScheduleDateOnly,
        },
        due: {
            date: dueDate,
            timeDraft: dueTimeDraft,
            hasTime: Boolean(dueTime),
            onDateChange: handleDueDateChange,
            onTimeDraftChange: handleDueTimeDraftChange,
            onTimeCommit: handleDueTimeCommit,
            onClear: clearDueDate,
            onDateOnly: setDueDateOnly,
        },
        review: {
            date: reviewDate,
            timeDraft: reviewTimeDraft,
            hasTime: Boolean(reviewTime),
            onDateChange: handleReviewDateChange,
            onTimeDraftChange: handleReviewTimeDraftChange,
            onTimeCommit: handleReviewTimeCommit,
            onClear: clearReviewDate,
            onDateOnly: setReviewDateOnly,
        },
    }), [
        clearDueDate,
        clearReviewDate,
        clearScheduleDate,
        dueDate,
        dueTime,
        dueTimeDraft,
        handleDueDateChange,
        handleDueTimeDraftChange,
        handleDueTimeCommit,
        handleReviewDateChange,
        handleReviewTimeDraftChange,
        handleReviewTimeCommit,
        handleScheduleDateChange,
        handleScheduleTimeDraftChange,
        handleScheduleTimeCommit,
        reviewDate,
        reviewTime,
        reviewTimeDraft,
        scheduleDate,
        scheduleTime,
        scheduleTimeDraft,
        setDueDateOnly,
        setReviewDateOnly,
        setScheduleDateOnly,
    ]);

    const timeEstimateOptions = useMemo<TimeEstimate[]>(
        () => resolveTimeEstimateOptions(draft.timeEstimate || undefined),
        [draft.timeEstimate],
    );

    return {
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
        skippedIds,
        defaultProcessingMode,
        twoMinuteEnabled,
        twoMinuteFirst,
        projectFirst,
        contextStepEnabled,
        scheduleEnabled,
        prioritiesEnabled,
        timeEstimatesEnabled,
        visibility,
        showProjectStep,
        visibleScheduleFieldKeys,
        showOrganizationStep,
        areaById,
        projectMap,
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
        setScheduleTimeDraft,
        setDueTimeDraft,
        setReviewTimeDraft,
        handleScheduleTimeCommit,
        handleDueTimeCommit,
        handleReviewTimeCommit,
        scheduleFields,
        timeEstimateOptions,
    };
}
