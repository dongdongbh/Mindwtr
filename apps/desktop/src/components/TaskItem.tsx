import { useUiStore } from '../store/ui-store';
import { taskDraftToUpdatePatch } from '@mindwtr/core/task-draft';
import { TaskProjectConversionDialog } from './TaskProjectConversionDialog';
import { useState, memo, useContext, useEffect, useLayoutEffect, useRef, useCallback, useMemo, type DragEvent, type ReactNode } from 'react';
import {
    applyTaskChecklistEdit,
    type ChecklistItem,
    checklistProjectBlockReason,
    generateUUID,
    prepareChecklistProjectConversion,
    DEFAULT_PROJECT_COLOR,
    Task,
    TaskStatus,
    TaskEditorFieldId,
    type TaskEditorPresentation,
    getLocalizedWeekdayLabels,
    normalizeWeekStartSetting,
    Project,
    type RangeSelectionOptions,
    normalizeClockTimeInput,
    normalizeFocusTaskLimit,
    resolveFeatureFlags,
    tFallback,
    formatI18nTemplate,
    collectFocusEligibilityTasks,
    getFocusStarBlockedText,
    isTaskActionable,
    resolveFocusStarAction,
    parseQuickAddDateCommands,
    QUICK_ADD_STATUS_COMMANDS,
    flushPendingSave,
    getPersonOptionNames,
    normalizeTimeSpentMinutes,
    parseTimeEstimateInput,
    minutesToTimeEstimate,
    useTaskStore,
    updateTaskFromLatest,
    areDraftAttachmentsDirty,
    isTaskDraftDirty,
    type TaskDraftSetter,
} from '@mindwtr/core';
import { cn } from '../lib/utils';
import { keepOpenedEditorInView } from '../lib/editor-scroll';
import { useObsidianStore } from '../store/obsidian-store';
import { useLanguage } from '../contexts/language-context';
import { TaskItemEditor } from './Task/TaskItemEditor';
import { TaskItemDisplay } from './Task/TaskItemDisplay';
import { TaskItemEditorSurface } from './Task/TaskItemEditorSurface';
import { TaskItemFieldRenderer } from './Task/TaskItemFieldRenderer';
import { editorHasUnsavedDate, editorHasWrongTime, editorRefusesWrongTime, registerTaskEditExitRequest, releaseTaskEditSession, runAfterTaskEditExit, tryClaimTaskEditSession } from './Task/task-edit-session';
import { TaskAttachmentOverlays } from './Task/TaskAttachmentOverlays';
import { TaskRecurrenceOverlay } from './Task/TaskRecurrenceOverlay';
import { openProjectNextActionPrompt } from './Task/ProjectNextActionPromptHost';
import { PromptModal } from './PromptModal';
import { Dialog, DialogBody, DialogFooter, getDialogFocusableElements } from './ui/Dialog';
import { Button } from './ui/Button';
import { deleteTaskWithUndo, duplicateTaskAndReveal, TaskQuickActionMenuHost } from './Task/useTaskQuickActionMenuProps';
import type { TaskQuickEditField } from './Task/TaskQuickActionMenu';
import {
    getRecurrenceRuleValue,
    getRecurrenceStrategyValue,
    toDateTimeLocalValue,
} from './Task/task-item-helpers';
import { useTaskItemAttachments } from './Task/useTaskItemAttachments';
import { useTaskItemRecurrence } from './Task/useTaskItemRecurrence';
import { useTaskItemAi } from './Task/useTaskItemAi';
import { useTaskItemEditState } from './Task/useTaskItemEditState';
import { useTaskItemProjectContext } from './Task/useTaskItemProjectContext';
import { useTaskItemFieldLayout } from './Task/useTaskItemFieldLayout';
import { useTaskItemSubmit } from './Task/useTaskItemSubmit';
import { InboxSessionContext, useInboxCompletion } from '../contexts/inbox-session-context';
import { TaskEditorPaneContext } from './Task/task-editor-pane-context';
import { TaskEditorConflictNotice, taskEditorFieldIdsWithConflicts } from './Task/TaskEditorConflictNotice';
import { formatTaskMarkedDoneMessage, formatTaskMovedMessage, moveTaskWithUndo } from '@mindwtr/core';
import { dispatchNavigateEvent } from '../lib/navigation-events';
import { usePomodoroStore } from '../store/pomodoro-store';
import { dispatchContextsTokenSelection } from '../lib/contexts-view-state';
import { reportError } from '../lib/report-error';
import { logInfo } from '../lib/app-log';
import { registerUndoableAction, settleUndo, showUndoToast } from '../lib/undo-registry';
import { reopenTask, undoTaskCompletion } from '../lib/undo-task-completion';
import { statusMoveRedoPlan, undoTaskStatusMoveOrReport } from '../lib/undo-task-status-move';
import { undoTaskToSection } from '../lib/undo-task-to-section';
import { createSomedaySection } from '../lib/someday-section-actions';
import { resolveNativeDateInputLocale } from '../lib/native-date-input-locale';
import { getSystemDefaultLocale } from '../lib/system-locale';
import { setCalendarTaskDragData } from '../lib/calendar-task-drag';
import { useTaskItemStoreState, useTaskItemUiState } from './Task/useTaskItemStoreState';
import type { TaskInputAcceptedSuggestion } from './Task/TaskInput';
import { TASK_ROW_ACTION_EVENT, type TaskRowAction } from '../lib/task-row-actions';
import { useSingleClick } from '../hooks/useSingleClick';

const IS_MAC_PLATFORM = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
const ROW_CLICK_IGNORE_SELECTOR = 'button, a, input, select, textarea, [role="button"], [contenteditable], [data-task-row-ignore-double-click]';

interface TaskItemProps {
    task: Task;
    project?: Project;
    isSelected?: boolean;
    onSelect?: () => void;
    selectionMode?: boolean;
    isMultiSelected?: boolean;
    onToggleSelect?: (options?: RangeSelectionOptions) => void;
    showQuickDone?: boolean;
    showStatusSelect?: boolean;
    showProjectBadgeInActions?: boolean;
    showProjectBadgeInMetadata?: boolean;
    actionsOverlay?: boolean;
    dragHandle?: ReactNode;
    focusToggle?: {
        isFocused: boolean;
        canToggle: boolean;
        onToggle: () => void;
        title: string;
        ariaLabel: string;
        alwaysVisible?: boolean;
    };
    readOnly?: boolean;
    interactionDisabled?: boolean;
    compactMetaEnabled?: boolean;
    enableDoubleClickEdit?: boolean;
    showHoverHint?: boolean;
    relativeScheduleDates?: boolean;
    editorPresentation?: TaskEditorPresentation;
    appearsAtLabel?: string;
    projectDeadlineLabel?: string;
    onMoveToSomedaySection?: (taskId: string) => void;
    recentlyCompletedFrom?: Task;
    inEditorPane?: boolean;
    onEditorPaneClosed?: () => void;
    closeEditorPaneWhenClean?: boolean;
}

export const TaskItem = memo(function TaskItem({
    task,
    project: propProject,
    isSelected,
    onSelect,
    selectionMode = false,
    isMultiSelected = false,
    onToggleSelect,
    showQuickDone = true,
    showStatusSelect = true,
    showProjectBadgeInActions = false,
    showProjectBadgeInMetadata = true,
    actionsOverlay = false,
    dragHandle,
    focusToggle,
    readOnly = false,
    interactionDisabled = false,
    compactMetaEnabled = true,
    enableDoubleClickEdit = false,
    showHoverHint = true,
    relativeScheduleDates = false,
    editorPresentation,
    appearsAtLabel,
    projectDeadlineLabel,
    onMoveToSomedaySection,
    recentlyCompletedFrom,
    inEditorPane = false,
    onEditorPaneClosed,
    closeEditorPaneWhenClean = false,
}: TaskItemProps) {
    const trackInboxCompletion = useInboxCompletion();
    const inboxSession = useContext(InboxSessionContext);
    const paneRoutesEditor = useContext(TaskEditorPaneContext) && !editorPresentation && !inEditorPane;
    const isOpenInPane = useUiStore((state) => paneRoutesEditor && state.editorPane?.taskId === task.id);
    const [isEditing, setIsEditing] = useState(false);
    const [autoFocusTitle, setAutoFocusTitle] = useState(false);
    const [revealedQuickEditField, setRevealedQuickEditField] = useState<TaskQuickEditField | null>(null);
    const revealedEditorField: TaskEditorFieldId | null = revealedQuickEditField === 'reminders'
        ? 'dueDate'
        : revealedQuickEditField;
    const showObsidianNoteAttachment = useObsidianStore((state) => state.config.enabled);
    const [quickActionMenu, setQuickActionMenu] = useState<{
        x: number;
        y: number;
        openedByKeyboard?: boolean;
    } | null>(null);
    const [renameRequestToken, setRenameRequestToken] = useState(0);
    const taskRootRef = useRef<HTMLDivElement | null>(null);
    const quickActionReturnFocusRef = useRef<HTMLElement | null>(null);
    const modalEditorRef = useRef<HTMLDivElement | null>(null);
    const lastFocusedBeforeModalRef = useRef<HTMLElement | null>(null);
    const {
        updateTask,
        moveTask,
        projects,
        sections,
        areas,
        project: storeProject,
        mutationProject,
        section: storeSection,
        projectArea,
        taskArea: storeTaskArea,
        settings,
        focusedCount,
        promoteTaskToProject,
        convertTaskToSection,
        resetTaskChecklist,
        highlightTaskId,
        setHighlightTask,
        addProject,
        addArea,
        addPerson,
        addSection,
        lockEditing,
        unlockEditing,
        projectMap,
        activeTasksByStatus,
        sequentialProjectIds,
        sequentialWithinSectionProjectIds,
        sequentialSectionKeys,
    } = useTaskItemStoreState({
        task,
        propProject,
        isEditing,
        hasQuickActionMenu: Boolean(quickActionMenu),
    });
    const {
        setProjectView,
        editingTaskId,
        setEditingTaskId,
        isTaskExpanded,
        setTaskExpanded,
        toggleTaskExpanded,
        showToast,
    } = useTaskItemUiState(task.id);
    const setSelectedProjectId = useCallback(
        (value: string | null) => setProjectView({ selectedProjectId: value }),
        [setProjectView]
    );
    const { t, language } = useLanguage();
    const nativeDateInputLocale = useMemo(() => {
        return resolveNativeDateInputLocale({
            language,
            dateFormat: settings?.dateFormat,
            calendarSystem: settings?.calendarSystem,
            timeFormat: settings?.timeFormat,
            weekStart: normalizeWeekStartSetting(settings?.weekStart),
            systemLocale: getSystemDefaultLocale(),
        });
    }, [language, settings?.calendarSystem, settings?.dateFormat, settings?.timeFormat, settings?.weekStart]);
    const recurrenceWeekdayLabels = useMemo(
        () => getLocalizedWeekdayLabels(language, 'long'),
        [language]
    );


    const attachments = useTaskItemAttachments({ task, t });
    const {
        editAttachments,
        attachmentError,
        addFileAttachment,
        addDroppedFileAttachments,
        addLinkAttachment,
        addFolderLinkAttachment,
        addObsidianNoteAttachment,
        editLinkAttachment,
        appendRetainedAttachment,
        removeAttachment,
        openAttachment,
        prepareAttachmentsForSave,
        getAttachmentDraftGeneration,
        retainWebAttachmentsBeforeStore,
        isImportingFiles,
        setAttachmentError,
        beginAttachmentSave,
        cancelAttachmentSaveBeforeStoreUpdate,
        resetAttachmentState,
        settlePersistedAttachmentSave,
    } = attachments;
    const {
        baselineTask: editBaselineTask,
        draft,
        conflicts: draftConflicts,
        setField: setDraftField,
        showDescriptionPreview,
        setShowDescriptionPreview,
        resetEditState: resetLocalEditState,
        adoptSavedTask,
        rebaseOnto: rebaseDraftOnto,
        resolveConflict: resolveDraftConflict,
    } = useTaskItemEditState({
        task,
        resetAttachmentState,
    });
    const [showExitConfirm, setShowExitConfirm] = useState(false);
    const [isSavingExit, setIsSavingExit] = useState(false);
    const pendingExitActionRef = useRef<(() => void) | null>(null);
    const releaseExitRequestRef = useRef<(() => void) | null>(null);
    const [showWaitingAssignmentPrompt, setShowWaitingAssignmentPrompt] = useState(false);


    const waitingAssignmentSuggestions = useMemo(() => {
        if (!showWaitingAssignmentPrompt) return [];
        const storeState = useTaskStore.getState();
        return getPersonOptionNames(storeState.people, storeState.tasks);
    }, [showWaitingAssignmentPrompt]);
    const [completedAtPrompt, setCompletedAtPrompt] = useState<null | 'complete' | 'editor-complete' | 'edit'>(null);
    const mutationPromptOwnerTaskIdRef = useRef(task.id);
    const resolvedFeatureFlags = resolveFeatureFlags(settings);
    const prioritiesEnabled = resolvedFeatureFlags.priorities;
    const timeEstimatesEnabled = resolvedFeatureFlags.timeEstimates;
    const undoNotificationsEnabled = settings?.undoNotificationsEnabled !== false;
    const showTaskAge = settings?.appearance?.showTaskAge === true;
    const focusTaskLimit = normalizeFocusTaskLimit(settings?.gtd?.focusTaskLimit);
    const density = settings?.appearance?.density ?? 'comfortable';
    const isCondensed = density === 'condensed';
    const isCompact = density === 'compact';
    const isDense = isCompact || isCondensed;
    const isHighlighted = highlightTaskId === task.id;
    const recurrenceRule = getRecurrenceRuleValue(task.recurrence);
    const recurrenceStrategy = getRecurrenceStrategyValue(task.recurrence);
    const isStagnant = (task.pushCount ?? 0) > 3;
    const effectiveReadOnly = interactionDisabled || readOnly || task.status === 'done';
    const mutationOwnerRef = useRef({
        taskId: task.id,
        interactionDisabled,
        readOnly,
    });
    mutationOwnerRef.current = {
        taskId: task.id,
        interactionDisabled,
        readOnly,
    };
    const getLiveMutableTask = useCallback((
        expectedTaskId: string,


        options?: { allowCompleted?: boolean; allowReadOnly?: boolean },
    ): Task | null => {
        const owner = mutationOwnerRef.current;
        if (
            owner.taskId !== expectedTaskId
            || owner.interactionDisabled
            || (owner.readOnly && !options?.allowReadOnly)
        ) {
            return null;
        }
        const state = useTaskStore.getState();
        const liveTask = state._tasksById.get(expectedTaskId)
            ?? state._allTasks.find((candidate) => candidate.id === expectedTaskId);
        if (
            !liveTask
            || liveTask.deletedAt
            || liveTask.status === 'archived'
            || (!options?.allowCompleted && liveTask.status === 'done')
        ) {
            return null;
        }
        if (liveTask.projectId) {
            const liveProject = state._projectsById.get(liveTask.projectId)
                ?? state._allProjects.find((candidate) => candidate.id === liveTask.projectId);
            if (!liveProject || liveProject.deletedAt || liveProject.status === 'archived') {
                return null;
            }
        }
        return liveTask;
    }, []);
    const projectMutationPromptsReadOnly = interactionDisabled
        || readOnly
        || task.status === 'archived'
        || Boolean(task.projectId && (
            !mutationProject
            || mutationProject.deletedAt
            || mutationProject.status === 'archived'
        ));
    const taskMutationPromptsReadOnly = projectMutationPromptsReadOnly || task.status === 'done';
    const effectiveFocusToggle = effectiveReadOnly ? undefined : focusToggle;


    const timeSpentEnabled = resolvedFeatureFlags.pomodoro
        && settings?.gtd?.pomodoro?.linkTask === true;


    const pomodoroQuickStartEligible = timeSpentEnabled
        && !effectiveReadOnly
        && task.status !== 'archived'
        && task.status !== 'reference';
    const pomodoroSessionCount = usePomodoroStore((state) => (
        pomodoroQuickStartEligible
            ? state.snapshot.sessionHistory.completedFocusSessionsByTaskId[task.id] ?? 0
            : 0
    ));
    const pomodoroAutoStartBreaks = settings?.gtd?.pomodoro?.autoStartBreaks === true;
    const pomodoroAutoStartFocus = settings?.gtd?.pomodoro?.autoStartFocus === true;
    const pomodoroQuickStart = useMemo(() => {
        if (!pomodoroQuickStartEligible) return undefined;
        return {
            sessionCount: pomodoroSessionCount,
            onStart: () => {
                usePomodoroStore.getState().startPomodoroFocusForTask(task.id, {
                    autoStartBreaks: pomodoroAutoStartBreaks,
                    autoStartFocus: pomodoroAutoStartFocus,
                });
                dispatchNavigateEvent('agenda');
            },
        };
    }, [pomodoroAutoStartBreaks, pomodoroAutoStartFocus, pomodoroQuickStartEligible, pomodoroSessionCount, task.id]);


    const canCalendarDrag = !actionsOverlay && !dragHandle && !selectionMode && !isEditing && !effectiveReadOnly && !isTaskExpanded;


    const resolveFocusStar = useCallback((options?: { allowUnclarified?: boolean }) => resolveFocusStarAction(task, {
        tasks: collectFocusEligibilityTasks(activeTasksByStatus),
        projects: projectMap,
        sections,
        focusedCount,
        focusTaskLimit,
        sequentialProjectIds,
        sectionScopedProjectIds: sequentialWithinSectionProjectIds,
        sequentialSectionKeys,
        allowUnclarified: options?.allowUnclarified,
    }), [activeTasksByStatus, focusTaskLimit, focusedCount, projectMap, sections, sequentialProjectIds, sequentialSectionKeys, sequentialWithinSectionProjectIds, task]);
    const toggleTaskFocus = useCallback(() => {
        if (effectiveReadOnly) return;
        const action = useTaskStore.getState().getFocusStarAction(task);
        const blockedText = getFocusStarBlockedText(t, action, focusTaskLimit);
        if (!action.canToggle) {
            if (blockedText) showToast(blockedText, 'info');
            return;
        }
        void updateTask(task.id, action.patch)
            .then((result) => {
                if (!result.success) showToast(result.error || t('task.updateFailed'), 'error');
            });
    }, [effectiveReadOnly, focusTaskLimit, showToast, t, task, updateTask]);

    const quickActionFocus = useMemo(() => {


        if ((!quickActionMenu && !isEditing) || effectiveReadOnly) return undefined;
        const action = resolveFocusStar();
        const blockedText = getFocusStarBlockedText(t, action, focusTaskLimit);
        const label = tFallback(
            t,
            action.labelKey,
            action.isFocused ? "Remove from today's focus" : "Add to today's focus",
        );
        return {
            isFocused: action.isFocused,
            canToggle: action.canToggle,
            label,
            title: blockedText ?? label,
            onToggle: toggleTaskFocus,
        };
    }, [effectiveReadOnly, focusTaskLimit, isEditing, quickActionMenu, resolveFocusStar, t, toggleTaskFocus]);

    useEffect(() => {
        const root = taskRootRef.current;
        if (!root) return;
        const handleTaskRowAction = (event: Event) => {
            const action = (event as CustomEvent<TaskRowAction>).detail;
            if (action === 'toggle-focus') {
                toggleTaskFocus();
                return;
            }
            if (action === 'rename-title' && !effectiveReadOnly && !selectionMode && !isEditing) {
                setRenameRequestToken((token) => token + 1);
            }
        };
        root.addEventListener(TASK_ROW_ACTION_EVENT, handleTaskRowAction);
        return () => root.removeEventListener(TASK_ROW_ACTION_EVENT, handleTaskRowAction);
    }, [effectiveReadOnly, isEditing, selectionMode, toggleTaskFocus]);
    const handleToggleChecklistItem = useCallback((index: number) => {
        if (effectiveReadOnly) return;
        const shown = task.checklist?.[index];
        if (!shown?.id) return;


        const isCompleted = !shown.isCompleted;
        void updateTaskFromLatest(task.id, (latest) => {
            const checklist = latest.checklist || [];
            if (!checklist.some((item) => item.id === shown.id)) return null;
            return {
                checklist: checklist.map((item) => (item.id === shown.id ? { ...item, isCompleted } : item)),
            };
        });
    }, [effectiveReadOnly, task.checklist, task.id]);
    const handleAddChecklistItem = useCallback((title: string) => {
        if (effectiveReadOnly) return;
        void updateTaskFromLatest(task.id, (latest) => {
            const edited = applyTaskChecklistEdit(
                latest.checklist,
                { kind: 'append', title },
                { newId: generateUUID },
            );
            if (!edited) return null;
            return { checklist: edited.checklist };
        });
    }, [effectiveReadOnly, task.id]);
    const handleDeleteChecklistItem = useCallback((itemId: string) => {
        if (effectiveReadOnly) return;
        const taskId = task.id;
        let removed: { item: ChecklistItem; index: number } | null = null;
        const restoreItem = (item: ChecklistItem, index: number) => updateTaskFromLatest(taskId, (latest) => {
            const checklist = latest.checklist || [];
            if (checklist.some((entry) => entry.id === item.id)) return null;
            return { checklist: [...checklist.slice(0, index), item, ...checklist.slice(index)] };
        });
        void updateTaskFromLatest(taskId, (latest) => {
            const checklist = latest.checklist || [];
            const index = checklist.findIndex((item) => item.id === itemId);
            if (index < 0) return null;
            const edited = applyTaskChecklistEdit(
                checklist,
                { kind: 'remove', index },
                { newId: generateUUID },
            );
            if (!edited) return null;
            removed = { item: checklist[index], index };
            return { checklist: edited.checklist };
        }).then((result) => {
            const deleted = removed;
            if (!result.success || !deleted) return;
            showUndoToast(
                tFallback(t, 'task.checklistItemDeleted', 'Checklist item deleted'),
                () => settleUndo(restoreItem(deleted.item, deleted.index), 'Failed to undo checklist item delete'),
                t,
            );
        }).catch((error) => reportError('Failed to delete checklist item', error));
    }, [effectiveReadOnly, t, task.id]);
    const recurrence = useTaskItemRecurrence({
        task,
        draft,
        setField: setDraftField,
    });
    const { monthlyRecurrence, setShowCustomRecurrence, openCustomRecurrence } = recurrence;

    useEffect(() => {
        if (!isHighlighted) return;
        const timer = setTimeout(() => {
            setHighlightTask(null);
        }, 3500);
        return () => clearTimeout(timer);
    }, [isHighlighted, setHighlightTask]);

    const {
        sectionsByProject,
        currentProject,
        currentTaskArea,
        currentProjectColor,
        projectContext,
        tagOptions,
        popularContextOptions,
        popularTagOptions,
        allContexts,
        assignedToOptions,
    } = useTaskItemProjectContext({
        task,
        project: storeProject,
        projectArea,
        taskArea: storeTaskArea,
        sections,
        isEditing,
        loadTokenOptions: isEditing || Boolean(quickActionMenu),
        editProjectId: draft.projectId,
        setField: setDraftField,
    });

    useEffect(() => {
        const projectId = draft.projectId || task.projectId || '';
        if (!projectId) {
            if (draft.sectionId) setDraftField('sectionId', '');
            return;
        }
        const projectSections = sectionsByProject.get(projectId) ?? [];
        if (draft.sectionId && !projectSections.some((section) => section.id === draft.sectionId)) {
            setDraftField('sectionId', '');
        }
    }, [draft.projectId, draft.sectionId, sectionsByProject, setDraftField, task.projectId]);


    const [destinationRevision, setDestinationRevision] = useState(0);
    const [editorSessionRevision, setEditorSessionRevision] = useState(0);
    const ai = useTaskItemAi({
        taskId: task.id,
        settings,
        t,
        language,
        editTitle: draft.title,
        editDescription: draft.description,
        editContexts: draft.contexts,
        editTags: draft.tags,
        editStartTime: draft.startTime,
        editDueDate: draft.dueDate,
        editReviewAt: draft.reviewAt,
        contextOptions: allContexts,
        tagOptions,
        projectContext,
        timeEstimatesEnabled,
        setField: setDraftField,
        areas,
        destination: {
            areaId: draft.areaId || task.areaId,
            projectId: draft.projectId || task.projectId,
            sectionId: draft.sectionId || task.sectionId,
        },
        destinationRevision,
        editorSessionRevision,


        copilotEnabled: isEditing,
    });
    const { resetCopilotDraft, resetAiState } = ai;


    const setField = useCallback<TaskDraftSetter>((field, value) => {
        if (field === 'areaId' || field === 'projectId') setDestinationRevision((revision) => revision + 1);
        setDraftField(field, value);
        if (field === 'description') resetCopilotDraft();
    }, [resetCopilotDraft, setDraftField]);

    const resetEditState = useCallback(() => {
        resetLocalEditState();
        setEditorSessionRevision((revision) => revision + 1);
        setShowCustomRecurrence(false);
        resetAiState();
    }, [resetLocalEditState, resetAiState, setShowCustomRecurrence]);


    const editSessionOwnerRef = useRef<object>({});
    const startEditingAt = useCallback((field: TaskQuickEditField | null, keepListFocus = false) => {
        if (effectiveReadOnly || isEditing) return;
        if (paneRoutesEditor) {
            const ui = useUiStore.getState();
            if (ui.editorPane?.taskId === task.id) {
                if (field) ui.setEditorPane({ ...ui.editorPane, field });
                else if (!keepListFocus) document.querySelector<HTMLElement>('[data-task-editor-pane] input, [data-task-editor-pane] textarea')?.focus();
                return;
            }
            runAfterTaskEditExit(() => {
                if (!taskRootRef.current?.isConnected) return;
                setTaskExpanded(task.id, false);
                useUiStore.getState().setEditorPane({ taskId: task.id, inboxSession, field, keepListFocus });
            });
            return;
        }
        runAfterTaskEditExit(() => {
            if (!taskRootRef.current?.isConnected) return;
            if (!tryClaimTaskEditSession(task.id, editSessionOwnerRef.current)) return;
            resetEditState();
            setTaskExpanded(task.id, false);
            setRevealedQuickEditField(field);
            setAutoFocusTitle(field === null);
            setIsEditing(true);
            setEditingTaskId(task.id);
        });
    }, [effectiveReadOnly, inboxSession, isEditing, paneRoutesEditor, resetEditState, setEditingTaskId, setTaskExpanded, task.id]);
    const startEditing = useCallback(() => startEditingAt(null), [startEditingAt]);
    const clickShowsInPane = useUiStore((state) => paneRoutesEditor && !effectiveReadOnly && state.editorPane !== null);
    const showInOpenPane = useCallback(() => startEditingAt(null, true), [startEditingAt]);
    const rowClick = useSingleClick();

    useEffect(() => {
        if (!isEditing) setRevealedQuickEditField(null);
    }, [isEditing]);

    const handleCreateProject = useCallback(async (title: string) => {
        const trimmed = title.trim();
        if (!trimmed) return null;
        const existing = projects.find((project) => project.title.toLowerCase() === trimmed.toLowerCase());
        if (existing) return existing.id;
        const initialAreaId = draft.areaId || undefined;
        const created = await addProject(
            trimmed,
            DEFAULT_PROJECT_COLOR,
            initialAreaId ? { areaId: initialAreaId } : undefined
        );
        return created?.id ?? null;
    }, [addProject, draft.areaId, projects]);
    const handleCreateArea = useCallback(async (name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return null;
        const existing = areas.find((area) => area.name.toLowerCase() === trimmed.toLowerCase());
        if (existing) return existing.id;
        const created = await addArea(trimmed, { color: DEFAULT_PROJECT_COLOR });
        return created?.id ?? null;
    }, [addArea, areas]);
    const createAssignedToPerson = useCallback(async (name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return false;
        const created = await addPerson(trimmed);
        if (created) {
            setDraftField('assignedTo', created.name);
        }
        return created !== null;
    }, [addPerson, setDraftField]);
    const createWaitingAssignmentPerson = useCallback(async (name: string) => {
        const trimmed = name.trim();
        if (!trimmed || !getLiveMutableTask(task.id)) return;
        await addPerson(trimmed);
    }, [addPerson, getLiveMutableTask, task.id]);
    const handleCreateSection = useCallback(async (title: string) => {
        const trimmed = title.trim();
        if (!trimmed) return null;
        const projectId = draft.projectId || task.projectId;
        if (!projectId) return null;
        const existing = (sectionsByProject.get(projectId) ?? [])
            .find((section) => section.title.toLowerCase() === trimmed.toLowerCase());
        if (existing) return existing.id;
        const created = await addSection(projectId, trimmed);
        return created?.id ?? null;
    }, [addSection, draft.projectId, sectionsByProject, task.projectId]);
    const handleCreateSomedaySection = useCallback(async (title: string) => {
        try {
            return await createSomedaySection(title);
        } catch (error) {
            reportError('Failed to create Someday section', error);
            showToast(tFallback(t, 'viewSections.updateFailed', 'Could not update Someday sections.'), 'error');
            return null;
        }
    }, [showToast, t]);
    const visibleAttachments = (task.attachments || []).filter((a) => !a.deletedAt);
    const visibleEditAttachments = editAttachments.filter((a) => !a.deletedAt);
    const selectedProjectHasSections = Boolean(
        draft.projectId && (sectionsByProject.get(draft.projectId)?.length ?? 0) > 0
    );
    const wasEditingRef = useRef(false);

    const {
        organizerFields,
        basicFields,
        basicFieldsBeforeOrganizers,
        basicFieldsAfterOrganizers,
        schedulingFields,
        organizationFields,
        detailsFields,
        sectionCounts,
        sectionOpenDefaults,
    } = useTaskItemFieldLayout({
        settings,
        task,
        draft,
        prioritiesEnabled,
        timeEstimatesEnabled,
        hasProjectSections: selectedProjectHasSections,
        visibleEditAttachmentsLength: visibleEditAttachments.length,
        revealedField: revealedEditorField,
    });
    const offersChecklistAdd = [basicFields, schedulingFields, organizationFields, detailsFields]
        .some((fields) => fields.includes('checklist'));
    const [checklistAddRequestToken, setChecklistAddRequestToken] = useState(0);
    const editFieldFromMenu = useCallback((field: TaskQuickEditField) => {
        if (field !== 'checklist' || !offersChecklistAdd) {
            startEditingAt(field);
            return;
        }
        if (effectiveReadOnly) return;
        runAfterTaskEditExit(() => {
            if (!taskRootRef.current?.isConnected) return;
            setTaskExpanded(task.id, true);
            setChecklistAddRequestToken((token) => token + 1);
        });
    }, [effectiveReadOnly, offersChecklistAdd, setTaskExpanded, startEditingAt, task.id]);
    const activeProjectId = draft.projectId || task.projectId || '';
    const projectSections = activeProjectId ? (sectionsByProject.get(activeProjectId) ?? []) : [];
    const toggleDescriptionPreview = useCallback(() => {
        setShowDescriptionPreview((prev) => !prev);
    }, [setShowDescriptionPreview]);
    const editDescriptionFromPreview = useCallback(() => {
        setShowDescriptionPreview(false);
    }, [setShowDescriptionPreview]);
    const editorEnv = useMemo(() => ({
        t,
        language,
        dateFormatSetting: settings?.dateFormat,
        nativeDateInputLocale,
        defaultScheduleTime: normalizeClockTimeInput(settings?.gtd?.defaultScheduleTime) || '',
        timeSpentEnabled,
        showObsidianNoteAttachment,
        remindersInitiallyExpanded: revealedQuickEditField === 'reminders',
    }), [
        revealedQuickEditField,
        t,
        language,
        settings?.dateFormat,
        nativeDateInputLocale,
        settings?.gtd?.defaultScheduleTime,
        timeSpentEnabled,
        showObsidianNoteAttachment,
    ]);
    const editorOptions = useMemo(() => ({
        allContextOptions: allContexts,
        allTagOptions: tagOptions,
        popularContextOptions,
        popularTagOptions,
        assignedToOptions,
    }), [allContexts, tagOptions, popularContextOptions, popularTagOptions, assignedToOptions]);
    const editorAttachments = useMemo(() => ({
        attachmentError,
        visibleEditAttachments,
        addFileAttachment,
        addDroppedFileAttachments,
        addLinkAttachment,
        addFolderLinkAttachment,
        addObsidianNoteAttachment,
        editLinkAttachment,
        appendRetainedAttachment,
        openAttachment,
        removeAttachment,
    }), [
        attachmentError,
        visibleEditAttachments,
        addFileAttachment,
        addDroppedFileAttachments,
        addLinkAttachment,
        addFolderLinkAttachment,
        addObsidianNoteAttachment,
        editLinkAttachment,
        appendRetainedAttachment,
        openAttachment,
        removeAttachment,
    ]);
    const editorDescriptionPreview = useMemo(() => ({
        visible: showDescriptionPreview,
        toggle: toggleDescriptionPreview,
        editSource: editDescriptionFromPreview,
    }), [showDescriptionPreview, toggleDescriptionPreview, editDescriptionFromPreview]);
    const taskPurged = Boolean(task.purgedAt);
    const canCompleteFromEditor = isTaskActionable(task) && !task.deletedAt;
    const canConvertFromEditor = !effectiveReadOnly && !task.deletedAt;
    const requestEditorBackdatedComplete = useCallback(() => setCompletedAtPrompt('editor-complete'), []);
    const editorActions = useMemo(() => ({
        openCustomRecurrence,
        createAssignedToPerson,
        requestBackdatedComplete: canCompleteFromEditor ? requestEditorBackdatedComplete : undefined,
        resetTaskChecklist,
    }), [
        openCustomRecurrence,
        createAssignedToPerson,
        canCompleteFromEditor,
        requestEditorBackdatedComplete,
        resetTaskChecklist,
    ]);

    const conflictFieldIds = taskEditorFieldIdsWithConflicts(draftConflicts);
    const renderField = (fieldId: TaskEditorFieldId) => conflictFieldIds.has(fieldId) ? (
        <div data-task-editor-conflict={fieldId} className="rounded-sm bg-warning/5 ring-1 ring-inset ring-warning/60">
            {renderFieldInput(fieldId)}
        </div>
    ) : renderFieldInput(fieldId);
    const renderFieldInput = (fieldId: TaskEditorFieldId) => (
        <TaskItemFieldRenderer
            fieldId={fieldId}
            task={task}
            draft={draft}
            setField={setField}
            monthlyRecurrence={monthlyRecurrence}
            descriptionPreview={editorDescriptionPreview}
            env={editorEnv}
            options={editorOptions}
            attachments={editorAttachments}
            actions={editorActions}
        />
    );

    useEffect(() => {
        if (effectiveReadOnly && isEditing && !inEditorPane) {
            setIsEditing(false);
            if (editingTaskId === task.id) {
                setEditingTaskId(null);
            }
            return;
        }
        if (!isEditing) {
            wasEditingRef.current = false;
            return;
        }
        wasEditingRef.current = true;
    }, [effectiveReadOnly, inEditorPane, isEditing, editingTaskId, setEditingTaskId, task.id]);

    useEffect(() => {
        if (!isEditing) return;
        if (editingTaskId !== task.id) {
            setIsEditing(false);
        }
    }, [editingTaskId, isEditing, task.id]);

    useEffect(() => {
        if (isEditing || inEditorPane) return;
        if (editingTaskId === task.id && !effectiveReadOnly) {
            if (paneRoutesEditor) {
                const ui = useUiStore.getState();
                if (ui.editorPane?.taskId !== task.id) ui.setEditorPane({ taskId: task.id, inboxSession });
                return;
            }
            if (!tryClaimTaskEditSession(task.id, editSessionOwnerRef.current)) return;
            setTaskExpanded(task.id, false);
            setAutoFocusTitle(true);
            setIsEditing(true);
        }
    }, [editingTaskId, effectiveReadOnly, inEditorPane, inboxSession, isEditing, paneRoutesEditor, setTaskExpanded, task.id]);

    const [paneOpeningField] = useState(() => (inEditorPane ? useUiStore.getState().editorPane?.field ?? null : null));
    const [paneKeepsListFocus] = useState(() => inEditorPane && Boolean(useUiStore.getState().editorPane?.keepListFocus));
    useEffect(() => {
        if (!inEditorPane) return;
        if (effectiveReadOnly || !tryClaimTaskEditSession(task.id, editSessionOwnerRef.current)) {
            onEditorPaneClosed?.();
            return;
        }
        resetEditState();
        const ui = useUiStore.getState();
        const field = paneOpeningField;
        if (ui.editorPane?.field) ui.setEditorPane({ ...ui.editorPane, field: null });
        setRevealedQuickEditField(field);
        setAutoFocusTitle(field === null && !paneKeepsListFocus);
        setIsEditing(true);
        setEditingTaskId(task.id);
    }, []);

    const paneFieldRequest = useUiStore((state) => (inEditorPane ? state.editorPane?.field ?? null : null));
    const [paneRevealCount, setPaneRevealCount] = useState(0);
    useEffect(() => {
        if (!paneFieldRequest || !isEditing) return;
        setRevealedQuickEditField(paneFieldRequest);
        setAutoFocusTitle(false);
        setPaneRevealCount((count) => count + 1);
        const ui = useUiStore.getState();
        if (ui.editorPane) ui.setEditorPane({ ...ui.editorPane, field: null });
    }, [isEditing, paneFieldRequest]);

    const paneWasEditingRef = useRef(false);
    useEffect(() => {
        if (!inEditorPane) return;
        if (isEditing) {
            paneWasEditingRef.current = true;
            return;
        }
        if (paneWasEditingRef.current) onEditorPaneClosed?.();
    }, [inEditorPane, isEditing, onEditorPaneClosed]);

    useEffect(() => {
        if (!isEditing) return;
        if (!autoFocusTitle) return;
        const raf = requestAnimationFrame(() => setAutoFocusTitle(false));
        return () => cancelAnimationFrame(raf);
    }, [autoFocusTitle, isEditing]);

    useEffect(() => {
        if (isEditing) {
            setTaskExpanded(task.id, false);
        }
    }, [isEditing, setTaskExpanded, task.id]);

    useEffect(() => {
        if (!isEditing) return;
        if (!inEditorPane) lockEditing();
        const owner = editSessionOwnerRef.current;
        return () => {
            if (!inEditorPane) unlockEditing();
            const released = releaseTaskEditSession(task.id, owner);
            const ui = useUiStore.getState();
            if (released && ui.editingTaskId === task.id) {
                ui.setEditingTaskId(null);
                void logInfo('Task editor ownership released with its row', {
                    scope: 'ui',
                    extra: { releaseCheck: 'v1.3.9/editor-row-release' },
                });
            }
        };
    }, [inEditorPane, isEditing, lockEditing, task.id, unlockEditing]);


    const handleDiscardChanges = useCallback(() => {
        resetEditState();
        setIsEditing(false);
        if (editingTaskId === task.id) {
            setEditingTaskId(null);
        }
    }, [editingTaskId, resetEditState, setEditingTaskId, task.id]);

    const [submitInFlight, setSubmitInFlight] = useState(false);
    const submittedUpdatesRef = useRef<Partial<Task> | null>(null);
    const recordSubmittedUpdates = useCallback((stored: Partial<Task>) => {
        submittedUpdatesRef.current = stored;
    }, []);
    const importingFilesRef = useRef(isImportingFiles);
    importingFilesRef.current = isImportingFiles;
    const adoptSavedDraft = useCallback(
        (saved: Task) => adoptSavedTask(saved, editAttachments, importingFilesRef.current),
        [adoptSavedTask, editAttachments],
    );
    const handleSubmit = useTaskItemSubmit({
        baselineTask: editBaselineTask,
        draft,
        editAttachments,
        editingTaskId,
        setEditingTaskId,
        setIsEditing,
        showToast,
        t,
        task,
        prepareAttachmentsForSave,
        getAttachmentDraftGeneration,
        retainWebAttachmentsBeforeStore,
        isImportingFiles,
        setAttachmentError,
        beginAttachmentSave,
        cancelAttachmentSaveBeforeStoreUpdate,
        settlePersistedAttachmentSave,
        onSubmitInFlightChange: setSubmitInFlight,
        onSubmitWrite: recordSubmittedUpdates,
        onDraftSaved: adoptSavedDraft,
        submitBlockedMessage: taskPurged
            ? tFallback(t, 'taskEdit.purgedWhileEditing', 'This task was deleted permanently. Your changes cannot be saved.')
            : task.deletedAt && draft.status === 'done' && task.status !== 'done'
                ? tFallback(t, 'taskEdit.deletedCannotComplete', 'This task was deleted. Restore it from Trash before you mark it done.')
            : draftConflicts.length > 0
                ? tFallback(t, 'taskEdit.conflictHint', 'Choose a value for each field, then save.')
                : null,
    });

    useEffect(() => {
        if (!isEditing || submitInFlight) return;
        const outcome = rebaseDraftOnto(task, {
            editAttachments,
            submitted: submittedUpdatesRef.current,
            importingFiles: isImportingFiles,
        });
        submittedUpdatesRef.current = null;
        if (!outcome || (outcome.adoptedFields === 0 && outcome.conflicts === 0)) return;
        void logInfo('Task editor took in an outside change', {
            scope: 'ui',
            extra: {
                releaseCheck: 'v1.4.1/editor-outside-change',
                presentation: inEditorPane ? 'pane' : editorPresentation ?? settings?.gtd?.taskEditor?.presentation ?? 'inline',
                adoptedFields: String(outcome.adoptedFields),
                conflicts: String(outcome.conflicts),
                importRunning: String(isImportingFiles),
            },
        });
    }, [editAttachments, editorPresentation, inEditorPane, isEditing, isImportingFiles, rebaseDraftOnto, settings?.gtd?.taskEditor?.presentation, submitInFlight, task]);

    const project = currentProject;
    const taskArea = currentTaskArea;
    const projectColor = currentProjectColor;
    const handleOpenProject = useCallback((projectId: string) => {
        runAfterTaskEditExit(() => {
            setHighlightTask(task.id);
            setSelectedProjectId(projectId);
            dispatchNavigateEvent('projects');
        });
    }, [setHighlightTask, setSelectedProjectId, task.id]);
    const handleDuplicateTask = useCallback(
        () => duplicateTaskAndReveal(task, { t }),
        [t, task],
    );
    const [projectConversionOpen, setProjectConversionOpen] = useState(false);
    const moveTaskIntoProject = useCallback(async (title?: string) => {
        const result = await (title ? promoteTaskToProject(task.id, { title }) : promoteTaskToProject(task.id));
        if (!result.success || !result.id) {
            showToast(result.error ? t(result.error) : t('task.promoteToProjectFailed'), 'error');
            return;
        }
        showToast(
            result.reused ? t('task.promoteToProjectMoved') : t('task.promoteToProjectCreated'),
            'success',
        );
        setProjectConversionOpen(false);
        setHighlightTask(task.id);
        setSelectedProjectId(result.id);
        setEditingTaskId(null);
        setTaskExpanded(task.id, false);
        dispatchNavigateEvent('projects');
        if (typeof window !== 'undefined') {
            window.setTimeout(() => {
                window.dispatchEvent(new CustomEvent('mindwtr:quick-add', {
                    detail: {
                        initialProps: {
                            projectId: result.id,
                            status: 'next',
                        },
                    },
                }));
            }, 80);
        }
    }, [promoteTaskToProject, setEditingTaskId, setHighlightTask, setSelectedProjectId, setTaskExpanded, showToast, t, task.id]);
    const confirmProjectConversion = useCallback(async (title: string, nextActions: string[]) => {
        if (effectiveReadOnly) return;
        try {
            const saveResult = await handleSubmit(undefined, { keepEditing: true });
            if (saveResult && !saveResult.success) return;
            const state = useTaskStore.getState();
            const source = state._tasksById.get(task.id);
            if (!source) return;
            const prepared = prepareChecklistProjectConversion(state, source, title, undefined, undefined, undefined,
                { nextActions: nextActions.map(actionTitle => ({ title: actionTitle })) });
            if (!prepared.success) {
                if (prepared.error === 'task.expandChecklistNameExists') await moveTaskIntoProject(title);
                else showToast(t(prepared.error), 'error');
                return;
            }
            const command = prepared.command;
            const undo = async () => {
                const result = await useTaskStore.getState().undoChecklistToProject(command);
                if (!result.success) showToast(t(result.error || 'task.expandChecklistConflict'), 'error', 6000,
                    result.error === 'task.expandChecklistSaveFailed' ? { label: t('common.retry'), onClick: undo } : undefined);
                else {
                    setSelectedProjectId(command.source.projectId ?? null);
                    setHighlightTask(command.source.id);
                    dispatchNavigateEvent(command.source.projectId ? 'projects' : command.source.status === 'done' ? 'done' : command.source.status === 'next' ? 'next' : 'inbox');
                }
            };
            const convert = async () => {
                const result = await useTaskStore.getState().convertChecklistToProject(command);
                if (!result.success) {
                    showToast(t(result.error || 'task.expandChecklistSaveFailed'), 'error', 6000,
                        result.error === 'task.expandChecklistSaveFailed' ? { label: t('common.retry'), onClick: convert } : undefined);
                    return;
                }
                showToast(t('task.promoteToProjectCreated'), 'success', 6000, { label: t('common.undo'), onClick: undo });
                setProjectConversionOpen(false);
                setSelectedProjectId(command.project.id);
                setEditingTaskId(null);
                setTaskExpanded(task.id, false);
                dispatchNavigateEvent('projects');
            };
            await convert();
        } catch (error) {
            reportError('Failed to create project from task', error);
            showToast(t('task.promoteToProjectFailed'), 'error');
        }
    }, [effectiveReadOnly, handleSubmit, moveTaskIntoProject, setEditingTaskId, setHighlightTask, setSelectedProjectId, setTaskExpanded, showToast, t, task.id]);
    const handlePromoteTaskToProject = useCallback(async () => {
        if (effectiveReadOnly) return;
        const settings = useTaskStore.getState().settings;
        const edited = { ...task, ...taskDraftToUpdatePatch(draft, task), checklist: undefined };
        if (!checklistProjectBlockReason(edited, settings, { nextActions: [{ title: task.title }] })) {
            setProjectConversionOpen(true);
            return;
        }
        try {
            const saveResult = await handleSubmit(undefined, { keepEditing: true });
            if (saveResult && !saveResult.success) return;
            await moveTaskIntoProject();
        } catch (error) {
            reportError('Failed to create project from task', error);
            showToast(t('task.promoteToProjectFailed'), 'error');
        }
    }, [draft, effectiveReadOnly, handleSubmit, moveTaskIntoProject, showToast, t, task]);
    const handleConvertTaskToSection = useCallback(async () => {
        if (effectiveReadOnly) return;
        try {
            const saveResult = await handleSubmit(undefined, { keepEditing: true });
            if (saveResult && !saveResult.success) return;
            const result = await convertTaskToSection(task.id);
            if (!result.success || !result.id) {
                showToast(result.error || t('task.convertToSectionFailed'), 'error');
                return;
            }
            const sectionId = result.id;
            const sourceId = task.id;
            const state = useTaskStore.getState();
            const section = state._allSections.find((item) => item.id === sectionId);
            const projectId = section?.projectId ?? null;
            const projectTitle = state._allProjects.find((item) => item.id === projectId)?.title ?? '';
            const createdTaskIds = state._allTasks.filter((item) => item.sectionId === sectionId).map((item) => item.id);
            const undo = registerUndoableAction(() => {
                void undoTaskToSection(sourceId, sectionId, createdTaskIds, t)
                    .catch((error) => reportError('Failed to undo task to section conversion', error));
            });
            showToast(
                formatI18nTemplate(tFallback(t, 'task.convertToSectionCreatedIn', 'Created section "{section}" in {project}'), {
                    section: section?.title ?? '',
                    project: projectTitle,
                }),
                'success',
                6000,
                { label: t('common.undo'), onClick: undo },
            );
            setEditingTaskId(null);
            setTaskExpanded(sourceId, false);
            setProjectView({ selectedProjectId: projectId, revealSectionId: sectionId });
            dispatchNavigateEvent('projects');
        } catch (error) {
            reportError('Failed to convert task to a section', error);
            showToast(t('task.convertToSectionFailed'), 'error');
        }
    }, [convertTaskToSection, effectiveReadOnly, handleSubmit, setEditingTaskId, setProjectView, setTaskExpanded, showToast, t, task.id]);
    const handleOpenContextToken = useCallback((token: string) => {
        setHighlightTask(task.id);
        dispatchContextsTokenSelection(token);
        dispatchNavigateEvent('contexts');
    }, [setHighlightTask, task.id]);
    const undoLabel = useMemo(() => tFallback(t, 'common.undo', 'Undo'), [t]);
    useEffect(() => {
        const taskChanged = mutationPromptOwnerTaskIdRef.current !== task.id;
        if (taskChanged) {
            mutationPromptOwnerTaskIdRef.current = task.id;
        }
        if (taskChanged || taskMutationPromptsReadOnly) {
            setShowWaitingAssignmentPrompt(false);
            setCompletedAtPrompt(null);
        }
    }, [
        task.id,
        taskMutationPromptsReadOnly,
    ]);
    const closeWaitingAssignmentPrompt = useCallback(() => {
        setShowWaitingAssignmentPrompt(false);
    }, []);
    const applyWaitingAssignment = useCallback((value: string) => {
        const expectedTaskId = task.id;
        if (!getLiveMutableTask(expectedTaskId)) return;
        const assignedTo = value.trim() || undefined;
        setShowWaitingAssignmentPrompt(false);
        void moveTask(expectedTaskId, 'waiting')
            .then(async (result) => {
                if (!result.success) {
                    throw new Error(result.error || 'Failed to change task status');
                }
                if (!getLiveMutableTask(expectedTaskId)) return;
                const updateResult = await updateTask(expectedTaskId, { assignedTo });
                if (!updateResult.success) {
                    throw new Error(updateResult.error || 'Failed to update waiting assignee');
                }
            })
            .catch((error) => reportError('Failed to move task to waiting', error));
    }, [getLiveMutableTask, moveTask, task.id, updateTask]);


    const closeQuickEditSession = useCallback(() => {


        if (!isEditing) return;
        resetEditState();
        setIsEditing(false);
        if (editingTaskId === task.id) {
            setEditingTaskId(null);
        }
    }, [editingTaskId, isEditing, resetEditState, setEditingTaskId, task.id]);
    const handleDeleteTask = useCallback(() => {
        deleteTaskWithUndo(task.id, { t, onBeforeDelete: closeQuickEditSession });
    }, [closeQuickEditSession, t, task.id]);
    const handleTaskCompleted = useCallback((previousStatus: TaskStatus, wasFocusedToday: boolean) => {
        const undo = registerUndoableAction(
            () => settleUndo(undoTaskCompletion(task.id, previousStatus, wasFocusedToday), 'Failed to undo task completion'),
            { taskIds: [task.id], redo: () => trackInboxCompletion([task.id], () => useTaskStore.getState().moveTask(task.id, 'done')) },
        );
        if (undoNotificationsEnabled) {
            showToast(
                formatTaskMarkedDoneMessage(t, task.title),
                'info',
                5000,
                {
                    label: undoLabel,
                    onClick: undo,
                }
            );
        }
        openProjectNextActionPrompt(task.id);
    }, [
        showToast,
        t,
        task.id,
        task.title,
        trackInboxCompletion,
        undoLabel,
        undoNotificationsEnabled,
    ]);
    const isRecentlyCompleted = Boolean(recentlyCompletedFrom) && task.status === 'done';
    const restoreRecentlyCompleted = useCallback(() => {
        if (!recentlyCompletedFrom) return;
        void undoTaskCompletion(task.id, recentlyCompletedFrom.status, recentlyCompletedFrom.isFocusedToday === true)
            .catch((error) => reportError('Failed to restore completed task', error));
    }, [recentlyCompletedFrom, task.id]);
    const reopenCompleted = useCallback(() => {
        void reopenTask(task.id).catch((error) => reportError('Failed to reopen completed task', error));
    }, [task.id]);
    const requestBackdatedComplete = useCallback(() => setCompletedAtPrompt('complete'), []);
    const requestEditCompletedAt = useCallback(() => setCompletedAtPrompt('edit'), []);
    const canEditCompletedAtFromMenu = task.status === 'done' && Boolean(task.completedAt) && !interactionDisabled;
    const canBackdateCompleteFromMenu = !effectiveReadOnly && task.status !== 'someday' && isTaskActionable(task);
    const closeCompletedAtPrompt = useCallback(() => setCompletedAtPrompt(null), []);
    const applyCompletedAtPrompt = useCallback((value: string, timeSpentMinutes?: number) => {
        const mode = completedAtPrompt;
        const expectedTaskId = task.id;
        if (!mode || !getLiveMutableTask(expectedTaskId, { allowCompleted: mode === 'edit', allowReadOnly: mode === 'edit' })) return;
        setCompletedAtPrompt(null);
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return;
        const completedAt = parsed.toISOString();


        const includeTimeSpent = (mode === 'complete' || mode === 'editor-complete') && timeSpentEnabled;
        if (mode === 'editor-complete') {
            const previousStatus = task.status;
            const wasFocusedToday = task.isFocusedToday === true;
            void handleSubmit(undefined, {
                statusOverride: 'done',
                completedAtOverride: completedAt,
                ...(includeTimeSpent ? { timeSpentMinutesOverride: timeSpentMinutes } : {}),
            })
                .then((result) => {
                    if (!result?.success) return;
                    if (!getLiveMutableTask(expectedTaskId, { allowCompleted: true })) return;
                    handleTaskCompleted(previousStatus, wasFocusedToday);
                })
                .catch((error) => reportError('Failed to mark task done from editor', error));
            return;
        }
        if (mode === 'complete') {
            const previousStatus = task.status;
            const wasFocusedToday = task.isFocusedToday === true;
            const updates: Partial<Task> = { status: 'done', completedAt };
            if (includeTimeSpent) {
                updates.timeSpentMinutes = timeSpentMinutes;
            }
            if (!getLiveMutableTask(expectedTaskId)) return;
            void trackInboxCompletion([expectedTaskId], () => updateTask(expectedTaskId, updates))
                .then((result) => {
                    if (!result.success) {
                        throw new Error(result.error || 'Failed to complete task');
                    }
                    if (!getLiveMutableTask(expectedTaskId, { allowCompleted: true })) return;
                    if (previousStatus !== 'done') {
                        handleTaskCompleted(previousStatus, wasFocusedToday);
                    }
                })
                .catch((error) => reportError('Failed to complete task', error));
            return;
        }
        if (!getLiveMutableTask(expectedTaskId, { allowCompleted: true, allowReadOnly: true })) return;
        void updateTask(expectedTaskId, { completedAt })
            .then((result) => {
                if (!result.success) {
                    throw new Error(result.error || 'Failed to update completion time');
                }
            })
            .catch((error) => reportError('Failed to update completion time', error));
    }, [completedAtPrompt, getLiveMutableTask, handleSubmit, handleTaskCompleted, task.id, task.isFocusedToday, task.status, timeSpentEnabled, trackInboxCompletion, updateTask]);
    const handleStatusChange = useCallback((nextStatus: TaskStatus) => {
        if (nextStatus === 'waiting' && task.status !== 'waiting') {
            setShowWaitingAssignmentPrompt(true);
            return;
        }
        const previousStatus = task.status;
        const wasFocusedToday = task.isFocusedToday === true;
        const move: ReturnType<typeof moveTaskWithUndo> = nextStatus === 'done'
            ? trackInboxCompletion([task.id], () => moveTask(task.id, nextStatus))
            : moveTaskWithUndo(task.id, nextStatus);
        void move
            .then((result) => {
                if (!result.success) {
                    throw new Error(result.error || 'Failed to change task status');
                }
                if (nextStatus === 'done' && previousStatus !== 'done') {
                    handleTaskCompleted(previousStatus, wasFocusedToday);
                } else if (nextStatus === 'next' && (previousStatus === 'someday' || previousStatus === 'waiting')) {


                    const undo = registerUndoableAction(
                        () => undoTaskStatusMoveOrReport(task.id, result.undo),
                        statusMoveRedoPlan(task.id, 'next'),
                    );
                    if (undoNotificationsEnabled) {
                        showToast(
                            formatTaskMovedMessage(t, task.title, 'next'),
                            'info',
                            5000,
                            {
                                label: undoLabel,
                                onClick: undo,
                            }
                        );
                    }
                }
            })
            .catch((error) => reportError('Failed to change task status', error));
    }, [
        handleTaskCompleted,
        trackInboxCompletion,
        moveTask,
        showToast,
        t,
        task.id,
        task.isFocusedToday,
        task.status,
        task.title,
        undoLabel,
        undoNotificationsEnabled,
    ]);
    const handleEditorMarkDone = useCallback(() => {
        if (!isTaskActionable(task)) return;
        const previousStatus = task.status;
        const wasFocusedToday = task.isFocusedToday === true;
        void handleSubmit(undefined, { statusOverride: 'done' })
            .then((result) => {
                if (!result?.success) return;
                handleTaskCompleted(previousStatus, wasFocusedToday);
            })
            .catch((error) => reportError('Failed to mark task done from editor', error));
    }, [handleSubmit, handleTaskCompleted, task.isFocusedToday, task.status]);


    const hasPendingEdits = useCallback(
        () => isImportingFiles
            || draftConflicts.length > 0
            || isTaskDraftDirty(draft, editBaselineTask)
            || areDraftAttachmentsDirty(editAttachments, editBaselineTask),
        [draft, draftConflicts.length, editAttachments, editBaselineTask, isImportingFiles],
    );
    const recordExitDecision = useCallback((outcome: 'saved' | 'discarded' | 'stayed') => {
        void logInfo('Task editor exit decided', {
            scope: 'ui',
            extra: { releaseCheck: 'v1.3.3/side-peek-unsaved-exit', outcome },
        });
    }, []);
    const stayInEditor = useCallback(() => {
        pendingExitActionRef.current = null;
        setShowExitConfirm(false);
        recordExitDecision('stayed');
    }, [recordExitDecision]);
    const finishEditorExit = useCallback((outcome: 'saved' | 'discarded') => {
        const action = pendingExitActionRef.current;
        pendingExitActionRef.current = null;
        releaseExitRequestRef.current?.();
        setShowExitConfirm(false);
        handleDiscardChanges();
        recordExitDecision(outcome);
        action?.();
    }, [handleDiscardChanges, recordExitDecision]);
    const requestEditorExit = useCallback((action: () => void) => {
        if (pendingExitActionRef.current) return;
        if (!hasPendingEdits() && !editorHasWrongTime() && !editorHasUnsavedDate()) {
            releaseExitRequestRef.current?.();
            handleDiscardChanges();
            action();
            return;
        }
        pendingExitActionRef.current = action;
        setShowExitConfirm(true);
    }, [handleDiscardChanges, hasPendingEdits]);
    useEffect(() => {
        if (!isEditing) return;
        const release = registerTaskEditExitRequest(requestEditorExit);
        releaseExitRequestRef.current = release;
        return () => {
            release();
            if (releaseExitRequestRef.current === release) releaseExitRequestRef.current = null;
        };
    }, [isEditing, requestEditorExit]);
    useEffect(() => {
        if (inEditorPane && isEditing && closeEditorPaneWhenClean && !hasPendingEdits()) handleDiscardChanges();
    }, [closeEditorPaneWhenClean, handleDiscardChanges, hasPendingEdits, inEditorPane, isEditing]);
    const paneTaskLeftEditableState = inEditorPane && isEditing && !submitInFlight
        && (effectiveReadOnly || Boolean(task.deletedAt) || taskPurged);
    useEffect(() => {
        if (paneTaskLeftEditableState) requestEditorExit(() => {});
    }, [paneTaskLeftEditableState]);
    const saveAndExitEditor = useCallback(async () => {
        if (isSavingExit) return;
        if (editorHasWrongTime()) {
            stayInEditor();
            window.setTimeout(editorRefusesWrongTime, 0);
            return;
        }
        setIsSavingExit(true);
        try {
            const result = await handleSubmit(undefined, { keepEditing: true });
            if (result && !result.success) return;
            await flushPendingSave();
            finishEditorExit('saved');
        } catch (error) {
            showToast(error instanceof Error ? error.message : t('task.updateFailed'), 'error');
        } finally {
            setIsSavingExit(false);
        }
    }, [finishEditorExit, handleSubmit, isSavingExit, showToast, stayInEditor, t]);
    const taskEditorPresentationSetting = settings?.gtd?.taskEditor?.presentation;
    const resolvedEditorPresentation: TaskEditorPresentation = editorPresentation
        ?? (taskEditorPresentationSetting === 'modal' ? 'modal' : 'inline');
    const isModalEditor = resolvedEditorPresentation === 'modal';
    useEffect(() => {
        if (!(isEditing && isModalEditor)) {
            if (lastFocusedBeforeModalRef.current) {
                lastFocusedBeforeModalRef.current.focus();
                lastFocusedBeforeModalRef.current = null;
            }
            return;
        }

        lastFocusedBeforeModalRef.current = document.activeElement as HTMLElement | null;
        const timer = setTimeout(() => {
            const active = document.activeElement as HTMLElement | null;
            if (active && modalEditorRef.current?.contains(active)) {
                return;
            }
            const focusable = getDialogFocusableElements(modalEditorRef.current);
            if (focusable.length > 0) {
                focusable[0].focus();
                return;
            }
            modalEditorRef.current?.focus();
        }, 0);
        return () => clearTimeout(timer);
    }, [isEditing, isModalEditor]);
    const opensInRow = isEditing && !isModalEditor && !inEditorPane;
    useLayoutEffect(() => {
        if (opensInRow && taskRootRef.current) return keepOpenedEditorInView(taskRootRef.current);
    }, [opensInRow]);
    const handleEditorCancel = useCallback(() => requestEditorExit(() => {}), [requestEditorExit]);
    const submitEditor = useCallback((event?: React.FormEvent) => {
        void handleSubmit(event, inEditorPane ? { keepEditing: true } : undefined);
    }, [handleSubmit, inEditorPane]);


    useEffect(() => {
        if (!isEditing || isModalEditor || inEditorPane) return;
        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (taskRootRef.current?.contains(target)) return;


            if (target instanceof Element && target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
            if (hasPendingEdits() || editorHasWrongTime() || editorHasUnsavedDate()) return;
            handleDiscardChanges();
        };
        document.addEventListener('pointerdown', handlePointerDown, true);
        return () => document.removeEventListener('pointerdown', handlePointerDown, true);
    }, [handleDiscardChanges, hasPendingEdits, inEditorPane, isEditing, isModalEditor]);
    const handleOpenQuickActionMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (selectionMode || isEditing) return;
        event.preventDefault();
        event.stopPropagation();
        onSelect?.();
        const trigger = event.currentTarget.querySelector<HTMLElement>('[data-task-quick-actions-trigger]')
            ?? event.currentTarget;
        quickActionReturnFocusRef.current = trigger;
        const openedByKeyboard = event.button === 0 && event.detail === 0;
        const usesFallbackCoords = openedByKeyboard && event.clientX === 0 && event.clientY === 0;
        const rect = usesFallbackCoords ? trigger.getBoundingClientRect() : null;
        setQuickActionMenu({
            x: rect ? rect.left : event.clientX,
            y: rect ? rect.bottom + 4 : event.clientY,
            openedByKeyboard,
        });
    }, [isEditing, onSelect, selectionMode]);
    const handleOpenQuickActionButton = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        if (selectionMode || isEditing) return;
        event.preventDefault();
        event.stopPropagation();
        onSelect?.();
        quickActionReturnFocusRef.current = event.currentTarget;
        const rect = event.currentTarget.getBoundingClientRect();
        setQuickActionMenu({
            x: rect.left,
            y: rect.bottom + 4,
            openedByKeyboard: event.detail === 0,
        });
    }, [isEditing, onSelect, selectionMode]);
    const handleCloseQuickActionMenu = useCallback((options?: { restoreFocus?: boolean }) => {
        setQuickActionMenu(null);


        if (options?.restoreFocus === false) {
            quickActionReturnFocusRef.current = null;
            return;
        }
        window.setTimeout(() => {

            if (!document.activeElement?.closest('[role="dialog"]')) {
                quickActionReturnFocusRef.current?.focus();
            }
            quickActionReturnFocusRef.current = null;
        }, 0);
    }, []);

    const handleTitleSuggestionAccept = useCallback((suggestion: TaskInputAcceptedSuggestion): boolean | Promise<boolean> => {
        if (suggestion.kind === 'createPerson') return createAssignedToPerson(suggestion.value);
        if (suggestion.kind === 'person') {
            const name = suggestion.value.trim();
            if (!name) return false;
            setField('assignedTo', name);
            return true;
        }
        if (suggestion.kind !== 'command') return false;
        const value = suggestion.value.trim();

        if (suggestion.command === 'note') {
            if (!value) return false;
            const existingDescription = draft.description.trimEnd();
            setField('description', existingDescription ? `${existingDescription}\n\n${value}` : value);
            return true;
        }

        if (suggestion.command === 'remind-due' || suggestion.command === 'remind-start') {
            const isDue = suggestion.command === 'remind-due';
            const date = isDue ? draft.dueDate : draft.startTime;
            const parsed = parseQuickAddDateCommands(`${date ? `/${isDue ? 'due' : 'start'}:${date} ` : ''}/${suggestion.command}:${value}`);
            if (parsed.invalidDateCommands?.length) return false;
            const lead = isDue ? parsed.props.dueReminderLeadMinutes : parsed.props.startReminderLeadMinutes;
            if (lead === undefined) return false;
            setField(isDue ? 'dueReminderLeadMinutes' : 'startReminderLeadMinutes', lead);
            return true;
        }

        if (suggestion.command === 'due' || suggestion.command === 'start' || suggestion.command === 'review') {
            if (!value) return false;
            const parsed = parseQuickAddDateCommands(`/${suggestion.command}:${value}`, new Date(), {
                defaultScheduleTime: normalizeClockTimeInput(settings?.gtd?.defaultScheduleTime) || undefined,
            });
            if (parsed.invalidDateCommands?.length) return false;
            const parsedValue = suggestion.command === 'due'
                ? parsed.props.dueDate
                : suggestion.command === 'start'
                    ? parsed.props.startTime
                    : parsed.props.reviewAt;
            if (!parsedValue) return false;
            const editorValue = toDateTimeLocalValue(parsedValue);
            if (suggestion.command === 'due') {
                setField('dueDate', editorValue);
            } else if (suggestion.command === 'start') {
                setField('startTime', editorValue);
            } else {
                setField('reviewAt', editorValue);
            }
            return true;
        }

        const status = QUICK_ADD_STATUS_COMMANDS.find((command) => command === suggestion.command);
        if (status) {
            setField('status', status);
            return true;
        }

        if (suggestion.command === '*') {
            if (draft.focusedToday) return true;
            const action = resolveFocusStar({ allowUnclarified: true });
            if (!action.canToggle) {
                const blockedText = getFocusStarBlockedText(t, action, focusTaskLimit);
                if (blockedText) showToast(blockedText, 'info');
                return true;
            }
            setField('focusedToday', true);
            return true;
        }

        if (suggestion.command === 'energy') {
            const level = value.toLowerCase();
            if (level !== 'low' && level !== 'medium' && level !== 'high') return false;
            setField('energyLevel', level);
            return true;
        }

        if (suggestion.command === 'estimate' || suggestion.command === 'duration') {
            if (!timeEstimatesEnabled) return false;
            const minutes = parseTimeEstimateInput(value);
            if (minutes === null) return false;
            setField('timeEstimate', minutesToTimeEstimate(minutes));
            return true;
        }


        return false;
    }, [
        createAssignedToPerson,
        draft.description,
        draft.dueDate,
        draft.startTime,
        draft.focusedToday,
        draft.status,
        focusTaskLimit,
        resolveFocusStar,
        settings?.gtd?.defaultScheduleTime,
        setField,
        showToast,
        t,
        timeEstimatesEnabled,
    ]);

    useEffect(() => {
        if (!isEditing) return;
        const handleGlobalCancel = (event: Event) => {
            const detail = (event as CustomEvent<{ taskId?: string }>).detail;
            if (detail?.taskId && detail.taskId !== task.id) return;
            handleEditorCancel();
        };
        window.addEventListener('mindwtr:cancel-task-edit', handleGlobalCancel);
        return () => window.removeEventListener('mindwtr:cancel-task-edit', handleGlobalCancel);
    }, [handleEditorCancel, isEditing, task.id]);
    const renderEditor = () => (
        <TaskItemEditor
            key={paneRevealCount}
            isModalEditor={isModalEditor}
            isPaneEditor={inEditorPane}
            saveDisabled={taskPurged || draftConflicts.length > 0 || (inEditorPane && !hasPendingEdits())}
            saveDisabledReason={draftConflicts.length > 0
                ? tFallback(t, 'taskEdit.conflictHint', 'Choose a value for each field, then save.')
                : null}
            conflictNotice={(
                <TaskEditorConflictNotice
                    conflicts={draftConflicts}
                    onResolve={resolveDraftConflict}
                    base={editBaselineTask}
                    projects={projects}
                    sections={sections}
                    areas={areas}
                    t={t}
                />
            )}
            t={t}
            createdAt={task.createdAt}
            draft={draft}
            setField={setField}
            autoFocusTitle={autoFocusTitle}
            revealField={revealedEditorField}
            ai={ai}
            timeEstimatesEnabled={timeEstimatesEnabled}
            projects={projects}
            areas={areas}
            somedaySections={settings?.gtd?.viewSections?.someday ?? []}
            sections={projectSections}
            onCreateProject={handleCreateProject}
            onCreateArea={handleCreateArea}
            onCreateSection={handleCreateSection}
            onCreateSomedaySection={handleCreateSomedaySection}
            organizerFields={organizerFields}
            basicFieldsBeforeOrganizers={basicFieldsBeforeOrganizers}
            basicFieldsAfterOrganizers={basicFieldsAfterOrganizers}
            schedulingFields={schedulingFields}
            organizationFields={organizationFields}
            detailsFields={detailsFields}
            sectionCounts={sectionCounts}
            sectionOpenDefaults={sectionOpenDefaults}
            renderField={renderField}
            language={language}
            inputContexts={allContexts}
            inputPeople={assignedToOptions}
            onAcceptTitleSuggestion={handleTitleSuggestionAccept}
            isDoneActionActive={draft.status === 'done'}
            onMarkDone={canCompleteFromEditor ? handleEditorMarkDone : undefined}
            onRequestBackdatedComplete={canCompleteFromEditor ? requestEditorBackdatedComplete : undefined}
            focusStar={quickActionFocus && isTaskActionable(draft.status) ? (() => {


                const action = resolveFocusStar({ allowUnclarified: true });
                const blockedText = getFocusStarBlockedText(t, action, focusTaskLimit);
                const addLabel = tFallback(t, 'agenda.addToFocus', "Add to today's focus");
                const removeLabel = tFallback(t, 'agenda.removeFromFocus', "Remove from today's focus");
                return {
                    isFocused: draft.focusedToday,
                    title: draft.focusedToday ? removeLabel : (blockedText ?? addLabel),
                    onToggle: () => {
                        if (draft.focusedToday) {
                            setField('focusedToday', false);
                            return;
                        }
                        if (!action.canToggle) {
                            if (blockedText) showToast(blockedText, 'info');
                            return;
                        }
                        setField('focusedToday', true);
                    },
                };
            })() : undefined}
            onDeleteTask={task.status === 'inbox' ? handleDeleteTask : undefined}
            onPromoteToProject={canConvertFromEditor ? handlePromoteTaskToProject : undefined}
            onConvertToSection={canConvertFromEditor && Boolean(draft.projectId) ? handleConvertTaskToSection : undefined}
            onCancel={handleEditorCancel}
            isImportingFiles={isImportingFiles}
            onSubmit={submitEditor}
            onFilesDropped={(files) => void addDroppedFileAttachments(files)}
        />
    );

    const selectAriaLabel = tFallback(t, 'task.select', 'Select task');
    const displayActions = useMemo(() => ({
        onToggleSelect,
        onToggleView: () => toggleTaskExpanded(task.id),
        onSingleClick: clickShowsInPane ? showInOpenPane : undefined,
        onEdit: startEditing,
        onRenameTitle: (nextTitle: string) => {
            void updateTask(task.id, { title: nextTitle });
        },
        onDelete: handleDeleteTask,
        onDuplicate: handleDuplicateTask,
        onStatusChange: handleStatusChange,
        onRequestBackdatedComplete: requestBackdatedComplete,
        onEditCompletedAt: requestEditCompletedAt,
        onOpenQuickActions: handleOpenQuickActionButton,
        onOpenProject: project ? handleOpenProject : undefined,
        onOpenContextToken: handleOpenContextToken,
        openAttachment,
        onToggleChecklistItem: handleToggleChecklistItem,
        onAddChecklistItem: effectiveReadOnly ? undefined : handleAddChecklistItem,
        onDeleteChecklistItem: effectiveReadOnly ? undefined : handleDeleteChecklistItem,
        focusToggle: effectiveFocusToggle,
        pomodoroQuickStart,
    }), [
        effectiveReadOnly,
        handleAddChecklistItem,
        handleDeleteChecklistItem,
        handleDeleteTask,
        handleDuplicateTask,
        effectiveFocusToggle,
        handleOpenContextToken,
        handleOpenProject,
        handleOpenQuickActionButton,
        handleStatusChange,
        handleToggleChecklistItem,
        onToggleSelect,
        openAttachment,
        pomodoroQuickStart,
        project,
        requestBackdatedComplete,
        requestEditCompletedAt,
        clickShowsInPane,
        showInOpenPane,
        startEditing,
        task.id,
        toggleTaskExpanded,
        updateTask,
    ]);
    const handleCalendarDragStart = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (!canCalendarDrag) {
            event.preventDefault();
            return;
        }
        setCalendarTaskDragData(event.dataTransfer, task.id);
    }, [canCalendarDrag, task.id]);
    const showConfiguredStatusSelect = showStatusSelect && basicFields.includes('status');

    return (
        <>
            {inEditorPane ? (
                <div
                    ref={taskRootRef}
                    data-task-editor-pane-task={task.id}
                    className="flex h-full min-h-0 flex-col"
                >
                    {isEditing && renderEditor()}
                </div>
            ) : (
            <div
                ref={taskRootRef}
                data-task-id={task.id}
                data-selected={isSelected || quickActionMenu !== null || undefined}
                data-open-in-editor-pane={isOpenInPane || undefined}
                data-recently-completed={isRecentlyCompleted || undefined}
                draggable={canCalendarDrag}
                tabIndex={-1}
                onDragStart={handleCalendarDragStart}
                onClickCapture={onSelect ? (event) => {
                    if (!event.currentTarget.contains(event.target as Node)) return;
                    if (event.target instanceof Element && event.target.closest('[data-task-copy-link]')) return;
                    if (onToggleSelect && !interactionDisabled && !event.altKey
                        && (event.shiftKey || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey))) return;
                    onSelect?.();
                } : undefined}
                onClick={(event) => {
                    if (event.detail >= 2) rowClick.cancel();
                    if (event.detail !== 1 || interactionDisabled || event.altKey) return;
                    if (event.target instanceof Element && event.target.closest(ROW_CLICK_IGNORE_SELECTOR)) return;
                    if (!(event.shiftKey || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey))) {
                        if (clickShowsInPane && !selectionMode && window.getSelection()?.isCollapsed !== false) rowClick.schedule(showInOpenPane);
                        return;
                    }
                    if (!onToggleSelect) return;
                    event.preventDefault();
                    onToggleSelect({ range: event.shiftKey });
                }}
                onDoubleClick={(event) => {
                    if (!enableDoubleClickEdit || selectionMode || effectiveReadOnly || isEditing
                        || (onToggleSelect && !event.altKey
                            && (event.shiftKey || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey)))) return;
                    if (event.target instanceof Element && event.target.closest(ROW_CLICK_IGNORE_SELECTOR)) return;
                    event.stopPropagation();
                    startEditing();
                }}
                onContextMenu={interactionDisabled ? undefined : handleOpenQuickActionMenu}
                className={cn(
                    "group straight-divider rounded-lg hover:bg-muted/50 dark:hover:bg-muted/20 transition-[color,background-color,border-color,opacity]",
                    isRecentlyCompleted && "opacity-60",
                    "px-3 py-row-pad",
                    "focus-within:ring-2 focus-within:ring-inset focus-within:ring-primary/40 focus-within:bg-primary/5",
                    canCalendarDrag && "cursor-grab active:cursor-grabbing",
                    isSelected && "ring-2 ring-inset ring-primary/40 bg-primary/5",
                    isHighlighted && "ring-2 ring-inset ring-primary/70 bg-primary/5",
                    isOpenInPane && "ring-2 ring-inset ring-primary/60 bg-primary/10",


                    quickActionMenu !== null && "ring-2 ring-inset ring-primary/40 bg-primary/5"
                )}
            >
                <div className="flex items-start gap-3">
                    {selectionMode && !interactionDisabled && !isRecentlyCompleted && (
                        <label className="-me-1 mt-0.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center">
                            <input
                                type="checkbox"
                                data-task-selection-checkbox
                                aria-label={selectAriaLabel}
                                checked={isMultiSelected}
                                onClick={(event) => onToggleSelect?.({ range: event.shiftKey })}
                                onChange={() => undefined}
                                className="h-4 w-4 cursor-pointer rounded border-border text-primary focus:ring-primary"
                            />
                        </label>
                    )}

                    <TaskItemEditorSurface
                        editorAriaLabel={tFallback(t, 'taskEdit.editTask', 'Edit task')}
                        isEditing={isEditing}
                        isModalEditor={isModalEditor}
                        modalEditorRef={modalEditorRef}
                        onCancel={handleEditorCancel}
                        renderDisplay={() => (
                            <TaskItemDisplay
                                task={task}
                                language={language}
                                project={project}
                                section={storeSection}
                                area={taskArea}
                                projectColor={projectColor}
                                selectionMode={selectionMode && !interactionDisabled}
                                isViewOpen={isTaskExpanded}
                                quickActionsOpen={Boolean(quickActionMenu)}
                                actions={displayActions}
                                visibleAttachments={visibleAttachments}
                                recurrenceRule={recurrenceRule}
                                recurrenceStrategy={recurrenceStrategy}
                                prioritiesEnabled={prioritiesEnabled}
                                timeEstimatesEnabled={timeEstimatesEnabled}
                                timeSpentEnabled={timeSpentEnabled}
                                isStagnant={isStagnant}
                                showQuickDone={showQuickDone}
                                onRestoreRecentlyCompleted={isRecentlyCompleted && !interactionDisabled ? restoreRecentlyCompleted : undefined}
                                onReopenCompleted={reopenCompleted}
                                showStatusSelect={showConfiguredStatusSelect}
                                showProjectBadgeInActions={showProjectBadgeInActions}
                                showProjectBadgeInMetadata={showProjectBadgeInMetadata}
                                readOnly={effectiveReadOnly}
                                interactionDisabled={interactionDisabled}
                                compactMetaEnabled={compactMetaEnabled}
                                dense={isDense}
                                actionsOverlay={actionsOverlay}
                                dragHandle={dragHandle}
                                showTaskAge={showTaskAge}
                                showHoverHint={showHoverHint && !clickShowsInPane}
                                relativeScheduleDates={relativeScheduleDates}
                                appearsAtLabel={appearsAtLabel}
                                projectDeadlineLabel={projectDeadlineLabel}
                                renameRequestToken={renameRequestToken}
                                checklistAddRequestToken={checklistAddRequestToken}
                                offersChecklistAdd={offersChecklistAdd}
                                theme={settings?.theme}
                                t={t}
                            />
                        )}
                        renderEditor={renderEditor}
                    />
                </div>
            </div>
            )}
            {quickActionMenu && (
                <TaskQuickActionMenuHost
                    task={task}
                    x={quickActionMenu.x}
                    y={quickActionMenu.y}
                    openedByKeyboard={quickActionMenu.openedByKeyboard}
                    onClose={handleCloseQuickActionMenu}
                    overrides={{
                        readOnly: effectiveReadOnly,
                        onRename: () => setRenameRequestToken((token) => token + 1),
                        focusAction: quickActionFocus,
                        onBeforeDelete: closeQuickEditSession,
                        onStatusChange: handleStatusChange,
                        onEditField: editFieldFromMenu,
                        onPromoteToProject: effectiveReadOnly
                            ? undefined
                            : () => runAfterTaskEditExit(() => void handlePromoteTaskToProject()),
                        onSetCompletedAt: canEditCompletedAtFromMenu
                            ? requestEditCompletedAt
                            : canBackdateCompleteFromMenu
                                ? requestBackdatedComplete
                                : undefined,
                        extraActions: onMoveToSomedaySection && !effectiveReadOnly
                            ? [{
                                id: 'move-to-someday-section',
                                label: tFallback(t, 'viewSections.moveToSection', 'Move to section…'),
                                onSelect: () => onMoveToSomedaySection(task.id),
                            }]
                            : undefined,
                    }}
                />
            )}
            <TaskRecurrenceOverlay
                recurrence={recurrence}
                weekdayLabels={recurrenceWeekdayLabels}
                t={t}
            />
            <TaskAttachmentOverlays attachments={attachments} t={t} />
            {projectConversionOpen && <TaskProjectConversionDialog
                task={{ ...task, ...taskDraftToUpdatePatch(draft, task) }}
                onClose={() => setProjectConversionOpen(false)} onConfirm={confirmProjectConversion} />}
            {showWaitingAssignmentPrompt && (
                <PromptModal
                    isOpen
                    title={tFallback(t, 'process.waitingFor', 'Who/what are you waiting for?')}
                    description={tFallback(t, 'process.waitingForDesc', "Add a note to remember what you're waiting on")}
                    placeholder={tFallback(t, 'taskEdit.assignedToPlaceholder', 'Who is this waiting for?')}
                    defaultValue={task.assignedTo || ''}
                    suggestions={waitingAssignmentSuggestions}
                    createLabel={tFallback(t, 'people.new', 'New Person')}
                    onCreate={createWaitingAssignmentPerson}
                    allowEmptyConfirm
                    confirmLabel={t('common.save')}
                    cancelLabel={t('common.cancel')}
                    onCancel={closeWaitingAssignmentPrompt}
                    onConfirm={applyWaitingAssignment}
                />
            )}
            {showExitConfirm && (
                <Dialog overlayClassName="z-[75]" onClose={isSavingExit ? () => {} : stayInEditor} label={tFallback(t, 'taskEdit.unsavedChanges', 'Unsaved changes')}>
                    <DialogBody className="px-6 pt-6 pb-4">
                        <h2 className="text-lg font-semibold">{tFallback(t, 'taskEdit.unsavedChanges', 'Unsaved changes')}</h2>
                        <p className="mt-2 text-sm text-muted-foreground">
                            {taskPurged
                                ? tFallback(t, 'taskEdit.purgedWhileEditing', 'This task was deleted permanently. Your changes cannot be saved.')
                                : task.deletedAt
                                ? tFallback(t, 'taskEdit.deletedWhileEditing', 'This task was deleted. Save keeps your changes on it in Trash.')
                                : inEditorPane && task.status === 'done'
                                    ? tFallback(t, 'taskEdit.completedWhileEditing', 'This task was marked done. Save your changes to it?')
                                    : tFallback(t, 'taskEdit.saveOrDiscardChanges', 'Save your changes before leaving?')}
                        </p>
                    </DialogBody>
                    <DialogFooter className="flex justify-end gap-2 px-6 pb-6">
                        <Button variant="ghost" onClick={stayInEditor} disabled={isSavingExit}>
                            {tFallback(t, 'common.stay', 'Stay')}
                        </Button>
                        <Button variant="destructive-ghost" onClick={() => finishEditorExit('discarded')} disabled={isSavingExit}>
                            {tFallback(t, 'common.discard', 'Discard')}
                        </Button>
                        {!taskPurged && (
                            <Button onClick={() => void saveAndExitEditor()} loading={isSavingExit} disabled={draftConflicts.length > 0}>
                                {t('common.save')}
                            </Button>
                        )}
                    </DialogFooter>
                </Dialog>
            )}
            {completedAtPrompt && (
                <PromptModal
                    isOpen
                    title={tFallback(t, 'task.completedAtPromptTitle', 'Completion time')}
                    defaultValue={toDateTimeLocalValue(
                        completedAtPrompt === 'edit'
                            ? (task.completedAt || task.updatedAt)
                            : new Date().toISOString()
                    )}
                    inputType="datetime-local"
                    numericField={
                        (completedAtPrompt === 'complete' || completedAtPrompt === 'editor-complete') && timeSpentEnabled
                            ? {
                                label: tFallback(t, 'taskEdit.timeSpentLabel', 'Time Spent'),
                                placeholder: tFallback(t, 'taskEdit.timeSpentPlaceholder', 'minutes'),


                                defaultValue: normalizeTimeSpentMinutes(
                                    completedAtPrompt === 'editor-complete' ? draft.timeSpentMinutes : task.timeSpentMinutes
                                )?.toString() ?? '',
                            }
                            : undefined
                    }
                    confirmLabel={t('common.save')}
                    cancelLabel={t('common.cancel')}
                    onCancel={closeCompletedAtPrompt}
                    onConfirm={applyCompletedAtPrompt}
                />
            )}
        </>
    );
});
