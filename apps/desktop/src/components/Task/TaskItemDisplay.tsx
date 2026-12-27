import { AlertTriangle, AlignLeft, Folder, Calendar as CalendarIcon, Tag, Trash2, ArrowRight, Repeat, Check, Circle, CheckCircle2, Clock, Timer, Link2, ListChecks, Paperclip, RotateCcw, Copy, MapPin, History, Hourglass, Play, Zap, MoreHorizontal, X, XCircle } from 'lucide-react';
import type { AppTheme, Area, Attachment, Project, RangeSelectionOptions, Section, Task, TaskStatus, RecurrenceRule, RecurrenceStrategy, Language } from '@mindwtr/core';
import { DEFAULT_AREA_COLOR, getTaskPriorityColors, resolveThemeStatusPreset, themeAccentDisplayColor, formatRecurrenceLabel, formatRecurrencePreview, formatTimeEstimateLabel, formatTimeSpentLabel, getChecklistProgress, getContextColor, getInlineMarkdownPreview, getRecurrenceStrategy, getRecurringTaskPreviewDate, getTaskAgeLabel, getTaskDateCoherenceIssues, getTaskUrgency, getWaitingSinceLabel, hasTimeComponent, formatTaskScheduleDisplay, getDateFormattingConfig, isTaskActionable, isTaskCancelled, isTaskCompleted, isTaskFinished, isNeverUploadedAttachmentRefusedHere, safeFormatDate, resolveTaskTextDirection, tFallback, isShownByGroup, valuesNotShownByGroup } from '@mindwtr/core';
import { cn } from '../../lib/utils';
import { isImeComposing } from '../../lib/ime';
import { STATUS_PILL_CLASSES } from '../../lib/status-colors';
import { isFolderLinkAttachment, useBareFileReferenceCheck } from '../../lib/attachment-reference';
import { getAttachmentDisplayTitle } from '../../lib/attachment-utils';
import { MetadataBadge } from '../ui/MetadataBadge';
import { AttachmentProgressIndicator } from '../AttachmentProgressIndicator';
import { RichMarkdown } from '../RichMarkdown';
import { InlineMarkdown } from '../Markdown';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isImageAttachment } from './task-item-attachment-utils';
import { AttachmentImage } from './AttachmentImage';
import { FocusStarIcon } from '../FocusStarIcon';
import { ToolbarSelect } from '../views/list/ToolbarSelect';
import { useTaskDisplayClock } from '../../hooks/useTaskDisplayClock';
import { copyTaskReference } from '../../lib/task-clipboard';
import { useUiStore } from '../../store/ui-store';
import { TaskGroupShowsContext } from './task-group-shows-context';

interface TaskItemDisplayActions {
    onToggleSelect?: (options?: RangeSelectionOptions) => void;
    onToggleView: () => void;
    onEdit: () => void;
    onRenameTitle?: (title: string) => void;
    onDelete: () => void;
    onDuplicate: () => void;
    onStatusChange: (status: TaskStatus) => void;
    onRequestBackdatedComplete?: () => void;
    onEditCompletedAt?: () => void;
    onOpenQuickActions?: (event: MouseEvent<HTMLButtonElement>) => void;
    onOpenProject?: (projectId: string) => void;
    onOpenContextToken?: (token: string) => void;
    openAttachment: (attachment: Attachment) => void;
    onToggleChecklistItem?: (index: number) => void;
    onAddChecklistItem?: (title: string) => void;
    onDeleteChecklistItem?: (itemId: string) => void;
    focusToggle?: {
        isFocused: boolean;
        canToggle: boolean;
        onToggle: () => void;
        title: string;
        ariaLabel: string;
        alwaysVisible?: boolean;
    };
    pomodoroQuickStart?: {
        onStart: () => void;
        sessionCount: number;
    };
}

interface TaskItemDisplayProps {
    task: Task;
    language: Language;
    project?: Project;
    section?: Section;
    area?: Area;
    projectColor?: string;
    selectionMode: boolean;
    isViewOpen: boolean;
    quickActionsOpen?: boolean;
    actions: TaskItemDisplayActions;
    visibleAttachments: Attachment[];
    recurrenceRule: RecurrenceRule | '';
    recurrenceStrategy: RecurrenceStrategy;
    prioritiesEnabled: boolean;
    timeEstimatesEnabled: boolean;
    timeSpentEnabled?: boolean;
    isStagnant: boolean;
    showQuickDone: boolean;
    onRestoreRecentlyCompleted?: () => void;
    onReopenCompleted?: () => void;
    showStatusSelect?: boolean;
    showProjectBadgeInActions?: boolean;
    showProjectBadgeInMetadata?: boolean;
    readOnly: boolean;

    interactionDisabled?: boolean;
    compactMetaEnabled?: boolean;
    dense?: boolean;
    actionsOverlay?: boolean;
    dragHandle?: ReactNode;
    showTaskAge?: boolean;
    showHoverHint?: boolean;
    relativeScheduleDates?: boolean;

    appearsAtLabel?: string;
    projectDeadlineLabel?: string;
    renameRequestToken?: number;
    checklistAddRequestToken?: number;
    offersChecklistAdd?: boolean;

    theme?: string;
    t: (key: string) => string;
}


export const getUrgencyColor = (task: Task) => {
    const urgency = getTaskUrgency(task);
    switch (urgency) {
        case 'overdue': return 'text-destructive font-bold';
        case 'urgent': return 'text-warning font-medium';
        case 'upcoming': return 'text-warning';
        default: return 'text-muted-foreground';
    }
};

const formatTimeEstimate = formatTimeEstimateLabel;
const IS_MAC_PLATFORM = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

export const TaskItemDisplay = memo(function TaskItemDisplay({
    task,
    language,
    project: taskProject,
    section,
    area: taskArea,
    projectColor,
    selectionMode,
    isViewOpen,
    quickActionsOpen = false,
    actions,
    visibleAttachments,
    prioritiesEnabled,
    timeEstimatesEnabled,
    timeSpentEnabled = false,
    isStagnant,
    showQuickDone,
    onRestoreRecentlyCompleted,
    onReopenCompleted,
    showStatusSelect = true,
    showProjectBadgeInActions = false,
    showProjectBadgeInMetadata = true,
    readOnly,
    interactionDisabled = false,
    compactMetaEnabled = true,
    dense = false,
    actionsOverlay = false,
    dragHandle,
    showTaskAge = false,
    showHoverHint = true,
    relativeScheduleDates = false,
    appearsAtLabel,
    projectDeadlineLabel,
    renameRequestToken = 0,
    checklistAddRequestToken = 0,
    offersChecklistAdd = false,
    theme,
    t,
}: TaskItemDisplayProps) {
    useTaskDisplayClock(isTaskActionable(task) && Boolean(task.dueDate || showTaskAge || task.status === 'waiting' || (relativeScheduleDates && task.startTime)));
    const scheduleFormatting = getDateFormattingConfig();
    const resolvedThemePreset = resolveThemeStatusPreset(
        (theme ?? 'system') as AppTheme,
        typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    );
    const now = new Date();
    const startDisplay = relativeScheduleDates ? formatTaskScheduleDisplay({ value: task.startTime, kind: 'start', relative: true,
        now, dateFormatting: scheduleFormatting, t }) : null;
    const dueDisplay = relativeScheduleDates ? formatTaskScheduleDisplay({ value: task.dueDate, kind: 'due', relative: true,
        now, dateFormatting: scheduleFormatting, t }) : null;
    const exactStart = startDisplay ? `${tFallback(t, 'taskEdit.startDateLabel', 'Start')}: ${startDisplay.exactLabel}` : undefined;
    const exactDue = dueDisplay ? `${tFallback(t, 'taskEdit.dueDateLabel', 'Due')}: ${dueDisplay.exactLabel}` : undefined;
    const {
        onToggleSelect,
        onToggleView,
        onEdit,
        onRenameTitle,
        onDelete,
        onDuplicate,
        onStatusChange,
        onRequestBackdatedComplete,
        onEditCompletedAt,
        onOpenQuickActions,
        onOpenProject,
        onOpenContextToken,
        openAttachment,
        onToggleChecklistItem,
        onAddChecklistItem,
        onDeleteChecklistItem,
        focusToggle,
        pomodoroQuickStart,
    } = actions;
    const [newChecklistItemTitle, setNewChecklistItemTitle] = useState('');
    const newChecklistInputRef = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
        if (!isViewOpen) setNewChecklistItemTitle('');
    }, [isViewOpen, task.id]);
    const handledChecklistAddRequestRef = useRef(checklistAddRequestToken);
    useEffect(() => {
        if (!isViewOpen || checklistAddRequestToken === handledChecklistAddRequestRef.current) return;
        const input = newChecklistInputRef.current;
        if (!input) return;
        handledChecklistAddRequestRef.current = checklistAddRequestToken;
        input.scrollIntoView?.({ block: 'nearest' });
        input.focus();
    });
    const checklistItems = task.checklist || [];
    const hideDoneChecklistItems = useUiStore((state) => state.hideDoneChecklistItems);
    const setHideDoneChecklistItems = useUiStore((state) => state.setHideDoneChecklistItems);
    const doneChecklistItemCount = checklistItems.filter((item) => item.isCompleted).length;
    const shownChecklistEntries = checklistItems
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => !(hideDoneChecklistItems && item.isCompleted));
    const hideDoneButtonRef = useRef<HTMLButtonElement | null>(null);
    const focusHideDoneButtonWhenItemHidesRef = useRef(false);
    useEffect(() => {
        if (!focusHideDoneButtonWhenItemHidesRef.current) return;
        focusHideDoneButtonWhenItemHidesRef.current = false;
        if (document.activeElement === document.body) hideDoneButtonRef.current?.focus();
    }, [doneChecklistItemCount]);
    const toggleChecklistItem = (isCompleted: boolean, index: number) => {
        if (readOnly) return;
        focusHideDoneButtonWhenItemHidesRef.current = hideDoneChecklistItems && !isCompleted;
        onToggleChecklistItem?.(index);
    };
    const canAddChecklistItem = !readOnly && Boolean(onAddChecklistItem);
    const canDeleteChecklistItem = !readOnly && Boolean(onDeleteChecklistItem);
    const showChecklistSection = checklistItems.length > 0 || (offersChecklistAdd && canAddChecklistItem);
    const addChecklistItemLabel = tFallback(t, 'taskEdit.addItem', 'Add Item');
    const deleteChecklistItemLabel = tFallback(t, 'common.delete', 'Delete');
    const pomodoroQuickStartTitle = pomodoroQuickStart
        ? tFallback(t, 'pomodoro.startForTask', 'Start focus session')
            + (pomodoroQuickStart.sessionCount > 0
                ? ` · ${tFallback(t, 'pomodoro.sessionsDone', 'Focus sessions completed')}: ${pomodoroQuickStart.sessionCount}`
                : '')
        : '';
    const isReference = task.status === 'reference';
    const groupShows = useContext(TaskGroupShowsContext);
    const projectShownByGroup = isShownByGroup(groupShows, 'project', taskProject?.id);
    const project = projectShownByGroup && !section ? undefined : taskProject;
    const area = (isReference || !taskProject) && !isShownByGroup(groupShows, 'area', taskArea?.id) ? taskArea : undefined;
    const contexts = valuesNotShownByGroup(task.contexts, groupShows, 'context');
    const tags = valuesNotShownByGroup(task.tags, groupShows, 'tag');
    const assignedTo = task.assignedTo?.trim();
    const waitingAssignee = task.status === 'waiting' ? assignedTo : undefined;
    const checklistProgress = isReference ? null : getChecklistProgress(task);
    const recurrenceLabel = formatRecurrenceLabel({ recurrence: task.recurrence, t, locale: language });
    const projectedRecurrenceDateLabel = recurrenceLabel
        ? safeFormatDate(getRecurringTaskPreviewDate(task), 'PP')
        : '';
    const recurrencePreviewLabel = recurrenceLabel && projectedRecurrenceDateLabel
        ? `${recurrenceLabel} · ${formatRecurrencePreview(getRecurrenceStrategy(task.recurrence), projectedRecurrenceDateLabel, t)}`
        : recurrenceLabel;
    const ageLabel = getTaskAgeLabel(task.createdAt, language);
    const waitingSince = getWaitingSinceLabel(task, t, now);
    const capturedExactLabel = tFallback(t, 'task.capturedAgo', 'Captured {{time}}')
        .replace('{{time}}', safeFormatDate(task.createdAt, 'Pp', task.createdAt));
    const isBareFileReference = useBareFileReferenceCheck();
    const showCompactMeta = compactMetaEnabled && !isViewOpen;
    const collapsedPriorityAccessibilityLabel = !isReference
        && !compactMetaEnabled
        && !isViewOpen
        && prioritiesEnabled
        && task.priority
        ? `${tFallback(t, 'taskEdit.priorityLabel', 'Priority')}: ${t(`priority.${task.priority}`)}`
        : null;
    const descriptionPreview = useMemo(
        () => getInlineMarkdownPreview(task.description ?? ''),
        [task.description],
    );


    const showAgeBadge = !isReference
        && !waitingSince
        && showTaskAge
        && !isTaskFinished(task)
        && Boolean(ageLabel);
    const taskIsCancelled = isTaskCancelled(task);
    const taskIsCompleted = isTaskCompleted(task);
    const completionTimestamp = taskIsCancelled
        ? task.cancelledAt || task.updatedAt
        : taskIsCompleted
            ? task.completedAt || task.updatedAt
            : undefined;
    const completionLabel = completionTimestamp
        ? safeFormatDate(completionTimestamp, 'Pp', completionTimestamp)
        : '';
    const dateIssueLabel = getTaskDateCoherenceIssues(task).some((issue) => issue.code === 'start_after_due')
        ? tFallback(t, 'task.dateIssue.startAfterDue', 'Starts after due date')
        : '';


    const hasTimedStart = Boolean(task.startTime && hasTimeComponent(task.startTime));
    const hasMetadata = isReference
        ? Boolean((showProjectBadgeInMetadata && project) || area || assignedTo || tags.length > 0)
        : Boolean(
            (showProjectBadgeInMetadata && project)
            || area
            || projectDeadlineLabel
            || appearsAtLabel
            || completionLabel
            || task.startTime
            || task.dueDate
            || dateIssueLabel
            || task.location
            || recurrencePreviewLabel
            || (prioritiesEnabled && task.priority)
            || task.energyLevel
            || assignedTo
            || contexts.length > 0
            || tags.length > 0
            || checklistProgress
            || showAgeBadge
            || waitingSince
            || (timeEstimatesEnabled && task.timeEstimate)
        );
    const hasCollapsedMetadata = isReference
        ? Boolean((showProjectBadgeInMetadata && project) || area)
        : Boolean(
            (showProjectBadgeInMetadata && project)
            || area
            || projectDeadlineLabel
            || appearsAtLabel
            || completionLabel
            || task.startTime
            || task.dueDate
            || dateIssueLabel
            || recurrencePreviewLabel
            || (prioritiesEnabled && task.priority)
            || contexts.length > 0
            || checklistProgress
            || waitingAssignee
            || waitingSince
            || (timeEstimatesEnabled && task.timeEstimate)
            || showAgeBadge
        );
    const resolvedDirection = resolveTaskTextDirection(task);
    const isRtl = resolvedDirection === 'rtl';
    const hoverHintText = showHoverHint
        ? tFallback(t, 'task.hoverHint', 'Click to toggle details / Double-click to edit')
        : '';
    const moreOptionsLabel = tFallback(t, 'taskEdit.moreOptions', 'More options');
    const openContextFilterLabel = tFallback(t, 'contexts.filter', 'Filter tasks');
    const imageAttachments = visibleAttachments.filter((attachment) => {
        if (!isImageAttachment(attachment)) return false;
        if (!attachment.uri) return false;
        return attachment.localStatus !== 'missing';
    });
    const otherAttachments = visibleAttachments.filter((attachment) => !imageAttachments.includes(attachment));
    const clickTimerRef = useRef<number | null>(null);
    const clearClickTimer = () => {
        if (clickTimerRef.current !== null) {
            window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = null;
        }
    };
    useEffect(() => {
        return () => {
            clearClickTimer();
        };
    }, []);
    const [renameDraft, setRenameDraft] = useState<string | null>(null);
    const canInlineRename = !readOnly && !selectionMode && Boolean(onRenameTitle);


    const lastRenameTokenRef = useRef(renameRequestToken);
    useEffect(() => {
        if (renameRequestToken === lastRenameTokenRef.current) return;
        lastRenameTokenRef.current = renameRequestToken;
        if (canInlineRename) setRenameDraft(task.title);
    }, [renameRequestToken, canInlineRename, task.title]);
    const commitInlineRename = () => {
        if (renameDraft === null) return;
        const next = renameDraft.replace(/\s+/g, ' ').trim();
        setRenameDraft(null);
        if (next && next !== task.title) onRenameTitle?.(next);
    };
    const cancelInlineRename = () => setRenameDraft(null);
    const handleTitleClick = (event: MouseEvent<HTMLButtonElement>) => {
        if (selectionMode || (event.detail > 0 && !event.altKey
            && (event.shiftKey || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey))
            && onToggleSelect && !interactionDisabled)) {
            clearClickTimer();
            event.stopPropagation();
            if (event.detail >= 2) return;
            event.preventDefault();
            onToggleSelect?.({ range: event.shiftKey });
            return;
        }

        if (event.detail === 0) {
            onToggleView();
            return;
        }
        if (!readOnly && event.detail >= 2) {
            event.stopPropagation();
            clearClickTimer();
            onEdit();
            return;
        }
        clearClickTimer();
        clickTimerRef.current = window.setTimeout(() => {
            onToggleView();
            clickTimerRef.current = null;
        }, 180);
    };
    const handleTitleDoubleClick = (event: MouseEvent<HTMLButtonElement>) => {
        if (selectionMode || readOnly || (onToggleSelect && !event.altKey
            && (event.shiftKey || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey)))) return;
        event.stopPropagation();
        clearClickTimer();
        onEdit();
    };
    const handleProjectClick = (event: MouseEvent<HTMLSpanElement>, projectId: string) => {
        event.stopPropagation();
        onOpenProject?.(projectId);
    };
    const handleProjectKeyDown = (event: KeyboardEvent<HTMLSpanElement>, projectId: string) => {


        if (event.shiftKey) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            onOpenProject?.(projectId);
        }
    };
    const handleTokenClick = (event: MouseEvent<HTMLSpanElement>, token: string) => {
        event.stopPropagation();
        onOpenContextToken?.(token);
    };
    const handleTokenKeyDown = (event: KeyboardEvent<HTMLSpanElement>, token: string) => {
        if (event.shiftKey) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            onOpenContextToken?.(token);
        }
    };
    const renderProjectBadge = () => {
        if (!project) return null;
        const label = projectShownByGroup && section ? section.title : section ? `${project.title} · ${section.title}` : project.title;
        if (!onOpenProject) {
            return (
                <MetadataBadge
                    variant="project"
                    label={label}
                    title={label}
                    dotColor={themeAccentDisplayColor(projectColor || DEFAULT_AREA_COLOR, resolvedThemePreset)}
                />
            );
        }
        return (
            <span
                role="button"
                tabIndex={0}
                onClick={(event) => handleProjectClick(event, project.id)}
                onKeyDown={(event) => handleProjectKeyDown(event, project.id)}
                className="inline-flex metadata-badge--interactive"
                aria-label={`${tFallback(t, 'projects.title', 'Project')}: ${label}`}
            >
                <MetadataBadge
                    variant="project"
                    label={label}
                    title={label}
                    dotColor={themeAccentDisplayColor(projectColor || DEFAULT_AREA_COLOR, resolvedThemePreset)}
                />
            </span>
        );
    };
    const renderContextBadge = (ctx: string) => {
        const badge = (
            <MetadataBadge
                key={ctx}
                variant="context"
                label={ctx}
                dotColor={getContextColor(ctx, theme)}
            />
        );
        if (!onOpenContextToken) return badge;
        return (
            <span
                key={ctx}
                role="button"
                tabIndex={0}
                onClick={(event) => handleTokenClick(event, ctx)}
                onKeyDown={(event) => handleTokenKeyDown(event, ctx)}
                className="inline-flex metadata-badge--interactive"
                aria-label={`${openContextFilterLabel}: ${ctx}`}
            >
                {badge}
            </span>
        );
    };
    const renderTagBadge = (tag: string) => {
        const badge = (
            <MetadataBadge
                key={tag}
                variant="tag"
                icon={Tag}
                label={tag}
            />
        );
        if (!onOpenContextToken) return badge;
        return (
            <span
                key={tag}
                role="button"
                tabIndex={0}
                onClick={(event) => handleTokenClick(event, tag)}
                onKeyDown={(event) => handleTokenKeyDown(event, tag)}
                className="inline-flex metadata-badge--interactive"
                aria-label={`${openContextFilterLabel}: ${tag}`}
            >
                {badge}
            </span>
        );
    };

    const showQuickDoneButton = !isReference
        && showQuickDone
        && !selectionMode
        && !readOnly
        && isTaskActionable(task);
    const showCompletedIndicator = showQuickDone && taskIsCompleted && !selectionMode;
    const canEditCompletedAt = Boolean(taskIsCompleted && completionLabel && onEditCompletedAt)
        && !selectionMode
        && !interactionDisabled;


    const readOnlyRestoreStatus: TaskStatus = task.status === 'archived' ? 'inbox' : 'next';
    const readOnlyRestoreLabel = task.status === 'archived'
        ? tFallback(t, 'archived.restoreToInbox', 'Restore to Inbox')
        : task.status === 'done' && onReopenCompleted
            ? tFallback(t, 'trash.restore', 'Restore')
            : t('waiting.moveToNext');
    const renderCompletionMetadataBadge = () => {
        if (!completionLabel) return null;
        const badge = (
            <MetadataBadge
                variant="info"
                icon={taskIsCancelled ? XCircle : Check}
                label={`${taskIsCancelled
                    ? tFallback(t, 'task.cancelled', 'Cancelled')
                    : tFallback(t, 'list.done', 'Completed')}: ${completionLabel}`}
            />
        );


        if (!canEditCompletedAt || !onEditCompletedAt) return badge;
        const editCompletedAtLabel = tFallback(t, 'task.editCompletedAt', 'Edit completion time');
        return (
            <button
                type="button"
                onClick={(event) => {
                    event.stopPropagation();
                    onEditCompletedAt();
                }}
                title={editCompletedAtLabel}
                aria-label={editCompletedAtLabel}
                className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 hover:opacity-80 transition-opacity"
            >
                {badge}
            </button>
        );
    };
    const renderAppearsAtMetadataBadge = () => {
        if (!appearsAtLabel) return null;
        return (
            <MetadataBadge
                variant="info"
                icon={CalendarIcon}
                label={appearsAtLabel}
                ariaLabel={`${tFallback(t, 'agenda.upcoming', 'Upcoming')}: ${appearsAtLabel}`}
            />
        );
    };
    const renderProjectDeadlineMetadataBadge = () => {
        if (!projectDeadlineLabel) return null;
        return (
            <MetadataBadge
                variant="info"
                icon={CalendarIcon}
                label={projectDeadlineLabel}
                className="text-warning"
            />
        );
    };


    const appearsAtDuplicatesStart = Boolean(
        appearsAtLabel
        && task.startTime
        && safeFormatDate(task.startTime, 'P') === appearsAtLabel,
    );
    const renderAssignedToBadge = () => assignedTo && (
        <MetadataBadge
            variant="info"
            label={`${t('taskEdit.assignedTo')}: ${assignedTo}`}
        />
    );
    const renderWaitingSinceBadge = () => waitingSince && (
        <MetadataBadge
            variant="info"
            icon={Clock}
            label={waitingSince.label}
            title={waitingSince.exactLabel}
        />
    );
    const renderChecklistMetadataBadge = () => checklistProgress && (
        <MetadataBadge
            variant="info"
            icon={ListChecks}
            label={`${checklistProgress.completed}/${checklistProgress.total}`}
            ariaLabel={`${t('checklist.progress')}: ${checklistProgress.completed}/${checklistProgress.total}`}
        />
    );
    const renderMetadataRow = (className?: string, expanded = false) => (
        <div className={cn("flex flex-wrap items-center text-xs", className)}>
            {showProjectBadgeInMetadata && renderProjectBadge()}
            {!isReference && !appearsAtDuplicatesStart && renderAppearsAtMetadataBadge()}
            {!isReference && renderProjectDeadlineMetadataBadge()}
            {area && (
                <MetadataBadge
                    variant="project"
                    label={area.name}
                    dotColor={themeAccentDisplayColor(area.color || DEFAULT_AREA_COLOR, resolvedThemePreset)}
                />
            )}
            {!isReference && renderCompletionMetadataBadge()}
            {!isReference && task.startTime && (!relativeScheduleDates || startDisplay) && (
                <MetadataBadge
                    variant="info"
                    icon={ArrowRight}
                    label={startDisplay?.label ?? safeFormatDate(task.startTime, hasTimeComponent(task.startTime) ? 'Pp' : 'P')}
                    ariaLabel={exactStart}
                    title={exactStart}
                />
            )}
            {!isReference && task.dueDate && (!relativeScheduleDates || dueDisplay) && (
                <div className="flex items-center gap-2">
                    <MetadataBadge
                        variant="info"
                        icon={CalendarIcon}
                        label={dueDisplay?.label ?? safeFormatDate(task.dueDate, hasTimeComponent(task.dueDate) ? 'Pp' : 'P')}
                        ariaLabel={exactDue}
                        title={exactDue}
                        className={cn(getUrgencyColor(task), isStagnant && "text-muted-foreground/70")}
                    />
                    {isStagnant && (
                        <MetadataBadge
                            variant="age"
                            icon={Hourglass}
                            label={`${task.pushCount ?? 0}`}
                        />
                    )}
                </div>
            )}
            {!isReference && dateIssueLabel && (
                <MetadataBadge
                    variant="info"
                    icon={AlertTriangle}
                    label={dateIssueLabel}
                    className="text-warning"
                />
            )}
            {expanded && !isReference && task.location && (
                <MetadataBadge
                    variant="info"
                    icon={MapPin}
                    label={task.location}
                />
            )}
            {(expanded || showCompactMeta) && !isReference && recurrencePreviewLabel && (
                <MetadataBadge
                    variant="info"
                    icon={Repeat}
                    label={recurrencePreviewLabel}
                />
            )}
            {!isReference && prioritiesEnabled && task.priority && (
                <MetadataBadge
                    variant="priority"
                    label={t(`priority.${task.priority}`)}
                />
            )}
            {expanded && task.status !== 'reference' && task.energyLevel && (
                <MetadataBadge
                    variant="info"
                    icon={Zap}
                    label={t(`energyLevel.${task.energyLevel}`)}
                />
            )}
            {(expanded || waitingAssignee) && renderAssignedToBadge()}
            {renderWaitingSinceBadge()}
            {contexts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                    {(expanded ? contexts : contexts.slice(0, 3)).map((ctx) => renderContextBadge(ctx))}
                    {!expanded && contexts.length > 3 && (
                        <MetadataBadge
                            variant="context"
                            label={`+${contexts.length - 3}`}
                            ariaLabel={`${contexts.length - 3} ${tFallback(t, 'common.more', 'more')}`}
                        />
                    )}
                </div>
            )}
            {expanded && tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                    {tags.map((tag) => renderTagBadge(tag))}
                </div>
            )}
            {expanded && checklistProgress && (
                <div
                    className="flex items-center gap-2 text-muted-foreground"
                    title={t('checklist.progress')}
                >
                    <span className="font-medium">
                        {checklistProgress.completed}/{checklistProgress.total}
                    </span>
                    <div className="w-16 h-1 bg-muted rounded overflow-hidden">
                        <div
                            className="h-full bg-primary"
                            style={{ width: `${Math.round(checklistProgress.percent * 100)}%` }}
                        />
                    </div>
                </div>
            )}
            {!expanded && renderChecklistMetadataBadge()}
            {(expanded || showCompactMeta) && !isReference && showAgeBadge && (
                <MetadataBadge
                    variant="info"
                    icon={Clock}
                    label={ageLabel!}
                    title={capturedExactLabel}
                    className="text-muted-foreground"
                />
            )}
            {(expanded || showCompactMeta) && !isReference && timeEstimatesEnabled && task.timeEstimate && (
                <MetadataBadge
                    variant="estimate"
                    icon={Timer}
                    label={formatTimeEstimate(task.timeEstimate)}
                />
            )}
            {expanded && !isReference && timeSpentEnabled && formatTimeSpentLabel(task.timeSpentMinutes) && (
                <MetadataBadge
                    variant="estimate"
                    icon={History}
                    label={formatTimeSpentLabel(task.timeSpentMinutes)!}
                    ariaLabel={`${t('taskEdit.timeSpentLabel')}: ${formatTimeSpentLabel(task.timeSpentMinutes)}`}
                />
            )}
        </div>
    );


    const showPinnedFocusStar = task.isFocusedToday === true
        && task.status === 'next'
        && !focusToggle?.alwaysVisible;
    const overlayDragHandle = actionsOverlay && !!dragHandle;
    const overlayQuickDone = actionsOverlay && (showQuickDoneButton || showCompletedIndicator);
    const inlineLeftControls = !actionsOverlay && (showQuickDoneButton || showCompletedIndicator || dragHandle);
    const showActionTags = !isReference && !actionsOverlay && !isViewOpen && tags.length > 0;


    const quickActionIsPromote = task.status === 'someday';
    const canBackdateComplete = !quickActionIsPromote && Boolean(onRequestBackdatedComplete);
    const quickDoneButton = (
        <button
            type="button"
            data-task-complete={!quickActionIsPromote || undefined}
            onClick={(event) => {
                event.stopPropagation();
                onStatusChange(quickActionIsPromote ? 'next' : 'done');
            }}
            onContextMenu={canBackdateComplete ? (event) => {
                event.preventDefault();
                event.stopPropagation();
                onRequestBackdatedComplete?.();
            } : undefined}
            title={quickActionIsPromote
                ? tFallback(t, 'someday.moveToNext', 'Move to Next')
                : canBackdateComplete
                    ? tFallback(t, 'task.completeBackdateHint', 'Right-click to complete with a different time')
                    : undefined}
            aria-label={quickActionIsPromote ? t('status.next') : tFallback(t, 'review.markDone', 'Mark Done')}
            className={cn(
                quickActionIsPromote
                    ? "text-info hover:text-info/80 p-1 rounded hover:bg-info/20"
                    : "text-muted-foreground p-0.5 rounded-full focus:outline-none focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-primary/40",
            )}
        >
            {quickActionIsPromote ? <ArrowRight className="w-4 h-4" /> : <Circle className="w-5 h-5" strokeWidth={1.5} />}
        </button>
    );
    const restoreRecentlyCompletedButton = onRestoreRecentlyCompleted ? (
        <button
            type="button"
            role="checkbox"
            aria-checked="true"
            data-task-restore-completed
            onClick={(event) => {
                event.stopPropagation();
                onRestoreRecentlyCompleted();
            }}
            title={tFallback(t, 'task.markNotDone', 'Mark as not done')}
            aria-label={tFallback(t, 'review.markDone', 'Mark Done')}
            className="p-0.5 rounded-full text-success hover:text-success/80 hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
            <CheckCircle2 className="w-5 h-5" />
        </button>
    ) : null;
    const completionControl = showCompletedIndicator
        ? restoreRecentlyCompletedButton ?? <span className="p-0.5 text-success" role="img" aria-label={t('status.done')}><CheckCircle2 className="w-5 h-5" /></span>
        : quickDoneButton;

    return (


        <div className={cn("task-item-display isolate relative flex-1 min-w-0 flex items-start gap-3")}>
            {


                }
            {!isReference && prioritiesEnabled && task.priority && (
                <span
                    aria-hidden="true"
                    data-priority-strip={task.priority}
                    className="pointer-events-none absolute inset-y-0 -start-1.5 w-[3px] rounded-full"
                    style={{ backgroundColor: getTaskPriorityColors(resolvedThemePreset)[task.priority] }}
                />
            )}
            {overlayDragHandle && (
                <div
                    className="absolute left-0 top-2 flex items-center -translate-x-2 z-10"
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {dragHandle}
                </div>
            )}
            {overlayQuickDone && (
                <div
                    className="absolute left-4 top-2 flex items-center z-10"
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    {completionControl}
                </div>
            )}
            <div className={cn("task-item-display__main flex min-w-0 flex-1 items-start gap-2")}>
                {inlineLeftControls && (
                    <div
                        className={cn(
                            "flex items-center gap-1 mt-1 shrink-0",
                            actionsOverlay && dragHandle && "-ml-2"
                        )}
                    >
                        {dragHandle}
                        {(showQuickDoneButton || showCompletedIndicator) && completionControl}
                    </div>
                )}
                <div
                    className={cn(
                        "group/content relative rounded -ml-2 pl-2 pr-1 py-1 transition-colors flex-1 min-w-0",
                        selectionMode ? "cursor-pointer hover:bg-muted/40" : "cursor-default",
                    )}
                >
                    {


                        }
                    <button
                        type="button"
                        data-task-edit-trigger
                        onClick={interactionDisabled
                            ? undefined
                            : readOnly && canEditCompletedAt
                                ? onEditCompletedAt
                                : onEdit}
                        disabled={interactionDisabled}
                        className="sr-only"
                        aria-label={t('common.edit')}
                        tabIndex={-1}
                    />
                    <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                            {renameDraft !== null ? (
                                <input
                                    type="text"
                                    value={renameDraft}
                                    autoFocus
                                    onFocus={(event) => event.currentTarget.select()}
                                    onChange={(event) => setRenameDraft(event.target.value)}
                                    onClick={(event) => event.stopPropagation()}
                                    onDoubleClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => {
                                        if (isImeComposing(event)) return;
                                        if (event.key === 'Enter') {
                                            event.preventDefault();
                                            commitInlineRename();
                                        } else if (event.key === 'Escape') {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            cancelInlineRename();
                                        }
                                    }}
                                    onBlur={commitInlineRename}
                                    aria-label={tFallback(t, 'task.renameTitle', 'Rename task')}
                                    className={cn(
                                        "w-full rounded border border-border bg-background px-0.5 py-0.5 font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40",
                                        dense ? "text-sm" : "text-base",
                                        isRtl && "text-right"
                                    )}
                                    dir={resolvedDirection}
                                />
                            ) : (
                            <button
                                type="button"
                                data-task-view-toggle
                                onClick={handleTitleClick}
                                onDoubleClick={handleTitleDoubleClick}
                                className={cn(
                                    "block w-full text-left rounded px-0.5 py-0.5 transition-colors focus:outline-none",
                                    selectionMode ? "cursor-pointer" : "cursor-default",
                                    isRtl && "text-right"
                                )}
                                aria-expanded={isViewOpen}
                                aria-label={[
                                    `${tFallback(t, 'task.toggleDetails', 'Toggle task details')}: ${task.title}`,
                                    onRestoreRecentlyCompleted ? t('status.done') : null,
                                    collapsedPriorityAccessibilityLabel,
                                    !isViewOpen && !showCompactMeta && !isReference && recurrenceLabel
                                        ? `${tFallback(t, 'taskEdit.recurrenceLabel', 'Recurrence')}: ${recurrenceLabel}`
                                        : null,
                                    !isViewOpen && !showCompactMeta && !isReference && descriptionPreview
                                        ? tFallback(t, 'taskEdit.descriptionLabel', 'Description')
                                        : null,
                                ].filter(Boolean).join('. ')}
                                title={!selectionMode && !readOnly && showHoverHint ? hoverHintText : undefined}
                                dir={resolvedDirection}
                            >
                                <div
                                    className={cn(
                                        "task-item-display__title font-semibold whitespace-normal break-words text-foreground group-hover/content:text-primary transition-colors",
                                        dense ? "text-sm" : "text-base",
                                        taskIsCompleted && "line-through text-muted-foreground",
                                        actionsOverlay && "pr-28",
                                        (overlayDragHandle || overlayQuickDone) && "pl-12"
                                    )}
                                >
                                    {task.title}
                                    {!isViewOpen && !showCompactMeta && !isReference && recurrenceLabel && (
                                        <span title={recurrenceLabel} className="ms-1 inline-block align-[-2px]">
                                            <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
                                        </span>
                                    )}
                                    {                                                                         }
                                    {!isViewOpen && !showCompactMeta && !isReference && descriptionPreview && (
                                        <span title={tFallback(t, 'taskEdit.descriptionLabel', 'Description')} className="ms-1 inline-block align-[-2px]">
                                            <AlignLeft aria-hidden="true" className="h-3.5 w-3.5" />
                                        </span>
                                    )}
                                    {showPinnedFocusStar && (
                                        <FocusStarIcon
                                            filled
                                            aria-hidden="true"
                                            data-focus-star-pinned
                                            className="ms-1 inline-block h-3.5 w-3.5 shrink-0 align-[-2px]"
                                        />
                                    )}
                                </div>
                            </button>
                            )}
                        </div>
                        {!selectionMode && (
                            <div
                                data-task-row-ignore-double-click
                                className={cn(
                                    "task-item-display__actions relative z-20 flex shrink-0 items-center gap-2",
                                    actionsOverlay && "absolute top-1 right-1 z-10"
                                )}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => e.stopPropagation()}
                            >
                                {showActionTags && (
                                    <div className="flex items-center gap-1 max-w-[240px] overflow-hidden">
                                        {tags.slice(0, 2).map((tag) => (
                                            <MetadataBadge
                                                key={tag}
                                                variant="tag"
                                                label={tag.replace(/^#/, '')}
                                            />
                                        ))}
                                        {tags.length > 2 && (
                                            <MetadataBadge
                                                variant="tag"
                                                label={`+${tags.length - 2}`}
                                            />
                                        )}
                                    </div>
                                )}
                                {!isReference && showProjectBadgeInActions && project && (
                                    <div className="hidden md:flex items-center max-w-[180px]">
                                        {renderProjectBadge()}
                                    </div>
                                )}
                                {!isReference && pomodoroQuickStart && (
                                    <button
                                        type="button"
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            pomodoroQuickStart.onStart();
                                        }}
                                        title={pomodoroQuickStartTitle}
                                        aria-label={pomodoroQuickStartTitle}
                                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-primary p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 inline-flex items-center gap-0.5"
                                    >
                                        <Play className="w-4 h-4" />
                                        {pomodoroQuickStart.sessionCount > 0 && (
                                            <span className="text-[10px] font-medium tabular-nums">
                                                {pomodoroQuickStart.sessionCount}
                                            </span>
                                        )}
                                    </button>
                                )}
                                {!isReference && focusToggle && (
                                    <button
                                        type="button"
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            focusToggle.onToggle();
                                        }}
                                        disabled={!focusToggle.canToggle && !focusToggle.isFocused}
                                        title={focusToggle.title}
                                        aria-label={focusToggle.ariaLabel}
                                        className={cn(
                                            "p-1.5 rounded-full transition-colors",
                                            !focusToggle.alwaysVisible && "opacity-0 group-hover:opacity-100 focus:opacity-100",
                                            focusToggle.isFocused
                                                ? "text-warning hover:bg-warning/10"
                                                : focusToggle.canToggle
                                                    ? "text-muted-foreground hover:text-warning hover:bg-muted"
                                                    : "text-muted-foreground/30 cursor-not-allowed"
                                        )}
                                    >
                                        <FocusStarIcon className="w-4 h-4" filled={focusToggle.isFocused} />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    data-task-copy-link
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        void copyTaskReference(task.id, 'link', t, {
                                            isTrusted: event.nativeEvent.isTrusted, detail: event.nativeEvent.detail,
                                        });
                                    }}
                                    aria-label={tFallback(t, 'task.copyTaskLink', 'Copy Mindwtr link')}
                                    title={tFallback(t, 'task.copyTaskLink', 'Copy Mindwtr link')}
                                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                >
                                    <Link2 className="w-4 h-4" />
                                </button>
                                {


                                    }
                                {onOpenQuickActions && !readOnly && (
                                    <button
                                        type="button"
                                        onClick={onOpenQuickActions}
                                        data-task-quick-actions-trigger
                                        aria-haspopup="menu"
                                        aria-expanded={quickActionsOpen}
                                        aria-label={moreOptionsLabel}
                                        title={moreOptionsLabel}
                                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                    >
                                        <MoreHorizontal className="w-4 h-4" />
                                    </button>
                                )}
                                {readOnly ? (interactionDisabled ? null : (
                                    <>
                                        <button
                                            type="button"
                                            onClick={onDuplicate}
                                            aria-label={t('taskEdit.duplicateTask')}
                                            title={t('taskEdit.duplicateTask')}
                                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                        >
                                            <Copy className="w-4 h-4" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => (task.status === 'done' && onReopenCompleted ? onReopenCompleted() : onStatusChange(readOnlyRestoreStatus))}
                                            aria-label={readOnlyRestoreLabel}
                                            title={readOnlyRestoreLabel}
                                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-foreground p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                        >
                                            <RotateCcw className="w-4 h-4" />
                                        </button>
                                        <button
                                            onClick={onDelete}
                                            aria-label={t('task.aria.delete')}
                                            title={t('task.aria.delete')}
                                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity text-muted-foreground hover:text-muted-foreground/70 p-1 rounded hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </>
                                )) : (
                                    <>
                                        {!isReference && showStatusSelect && (
                                            <ToolbarSelect
                                                pill
                                                value={task.status}
                                                label={t('task.aria.status')}
                                                onChange={(status) => {
                                                    if (status === 'waiting' && task.status !== 'waiting') {
                                                        (document.activeElement as HTMLElement | null)?.blur();
                                                    }
                                                    onStatusChange(status as TaskStatus);
                                                }}
                                                triggerClassName={cn('status-pill', STATUS_PILL_CLASSES[task.status])}
                                                options={(['inbox', 'next', 'waiting', 'someday', 'reference', 'done', 'archived'] as TaskStatus[])
                                                    .map((status) => ({ value: status, label: t(`status.${status}`) }))}
                                            />
                                        )}
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                    {(showCompactMeta || isReference) && !isViewOpen && descriptionPreview && (
                        <div
                            className={cn(
                                "task-item-display__description-preview mt-0.5 truncate text-xs font-normal text-muted-foreground",
                                (overlayDragHandle || overlayQuickDone) && "pl-12",
                                isRtl && "text-right"
                            )}
                            dir={resolvedDirection}
                        >
                            {

                                                                                           }
                            <InlineMarkdown markdown={descriptionPreview} />
                        </div>
                    )}
                    {(showCompactMeta || isReference) && !isViewOpen && hasCollapsedMetadata && renderMetadataRow(cn(
                        "gap-2 text-muted-foreground",
                        dense ? "mt-0.5" : "mt-1",
                        (overlayDragHandle || overlayQuickDone) && "pl-12"
                    ))}
                    {!isReference && !showCompactMeta && !isViewOpen && (completionLabel || projectDeadlineLabel || appearsAtLabel || hasTimedStart || waitingAssignee || waitingSince || checklistProgress) && (
                        <div className={cn(
                            "flex flex-wrap items-center gap-2 text-xs text-muted-foreground",
                            dense ? "mt-0.5" : "mt-1",
                            (overlayDragHandle || overlayQuickDone) && "pl-12"
                        )}>
                            {renderCompletionMetadataBadge()}
                            {
                                                                                               }
                            {renderAppearsAtMetadataBadge()}
                            {renderProjectDeadlineMetadataBadge()}
                            {waitingAssignee && renderAssignedToBadge()}
                            {renderWaitingSinceBadge()}
                            {hasTimedStart && (
                                <MetadataBadge
                                    variant="info"
                                    icon={ArrowRight}
                                    label={startDisplay?.label ?? safeFormatDate(task.startTime, 'Pp')}
                                    ariaLabel={exactStart}
                                    title={exactStart}
                                />
                            )}
                            {renderChecklistMetadataBadge()}
                        </div>
                    )}

                    {isViewOpen && (
                        <div data-task-row-ignore-double-click onClick={(e) => e.stopPropagation()}>
                            {task.description && (
                                <div
                                    className={cn(
                                        "font-normal text-muted-foreground mt-1 w-full break-words select-text cursor-text",
                                        dense ? "text-xs" : "text-sm",
                                        isRtl && "text-right"
                                    )}
                                    dir={resolvedDirection}
                                    onMouseDown={(event) => event.stopPropagation()}
                                >
                                    <RichMarkdown markdown={task.description} attachments={task.attachments} />
                                </div>
                            )}
                            {visibleAttachments.length > 0 && (
                                <div className="mt-2 space-y-2 text-xs text-muted-foreground">
                                    <Paperclip className="w-3 h-3" aria-hidden="true" />
                                    <span className="sr-only">{tFallback(t, 'attachments.title', 'Attachments')}</span>
                                    {imageAttachments.length > 0 ? (
                                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                                            {imageAttachments.map((attachment) => {
                                                const displayTitle = getAttachmentDisplayTitle(attachment);
                                                const fullTitle = attachment.uri || attachment.title;
                                                const isDownloading = attachment.localStatus === 'downloading';
                                                return (
                                                    <button
                                                        key={attachment.id}
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            openAttachment(attachment);
                                                        }}
                                                        className="group rounded-lg border border-border bg-card overflow-hidden text-left hover:border-primary/40 hover:bg-muted/20 transition-colors"
                                                        title={fullTitle || displayTitle}
                                                        aria-label={`${tFallback(t, 'attachments.open', 'Open')}: ${displayTitle}`}
                                                    >
                                                        <AttachmentImage
                                                            attachment={attachment}
                                                            alt={displayTitle}
                                                            className="block h-28 w-full object-cover bg-muted/30"
                                                        />
                                                        <div className="flex items-start justify-between gap-2 px-2 py-1.5">
                                                            <div className="min-w-0">
                                                                <div className="truncate text-foreground">{displayTitle}</div>
                                                                {isDownloading ? (
                                                                    <div className="text-[11px] text-muted-foreground">{t('common.loading')}</div>
                                                                ) : isNeverUploadedAttachmentRefusedHere(attachment) ? (
                                                                    <div className="text-[11px] text-muted-foreground">{t('attachments.serverRefused')}</div>
                                                                ) : null}
                                                            </div>
                                                            <AttachmentProgressIndicator attachmentId={attachment.id} />
                                                        </div>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    ) : null}
                                    {otherAttachments.map((attachment) => {
                                        const displayTitle = getAttachmentDisplayTitle(attachment);
                                        const isPointer = attachment.kind === 'link' || isBareFileReference(attachment);
                                        const fullTitle = attachment.uri || attachment.title;
                                        return (
                                            <div key={attachment.id} className="flex items-center gap-2">
                                                {isFolderLinkAttachment(attachment)
                                                    ? <Folder className="w-3 h-3 shrink-0" aria-hidden="true" />
                                                    : isPointer && <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />}
                                                <div className="flex min-w-0 flex-col items-start">
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            e.stopPropagation();
                                                            openAttachment(attachment);
                                                        }}
                                                        className="max-w-full truncate hover:underline"
                                                        title={fullTitle || displayTitle}
                                                        aria-label={`${tFallback(t, 'attachments.open', 'Open')}: ${displayTitle}`}
                                                    >
                                                        {displayTitle}
                                                    </button>
                                                    {isNeverUploadedAttachmentRefusedHere(attachment) ? (
                                                        <span className="text-[11px] text-muted-foreground">{t('attachments.serverRefused')}</span>
                                                    ) : null}
                                                </div>
                                                <AttachmentProgressIndicator attachmentId={attachment.id} />
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                            {hasMetadata && renderMetadataRow("gap-3 mt-2", true)}

                            {showChecklistSection && (
                                <div
                                    className="mt-3 space-y-1 pl-1"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => e.stopPropagation()}
                                    onDoubleClick={(e) => e.stopPropagation()}
                                >
                                    {shownChecklistEntries.map(({ item, index }) => (
                                        <div
                                            key={item.id || index}
                                            className={cn(
                                                "group/checklist-item w-full flex items-start gap-2 text-left text-xs text-muted-foreground rounded px-1.5 py-1 hover:bg-muted/60 transition-colors",
                                                readOnly ? "hover:bg-transparent" : "cursor-pointer"
                                            )}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                toggleChecklistItem(item.isCompleted, index);
                                            }}
                                        >
                                            <button
                                                type="button"
                                                className="shrink-0 flex h-4 items-center justify-center"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    toggleChecklistItem(item.isCompleted, index);
                                                }}
                                                aria-pressed={item.isCompleted}
                                                aria-label={item.title}
                                                disabled={readOnly || !onToggleChecklistItem}
                                            >
                                                <span
                                                    className={cn(
                                                        "w-3 h-3 shrink-0 border rounded flex items-center justify-center",
                                                        item.isCompleted
                                                            ? "bg-primary border-primary text-primary-foreground"
                                                            : "border-muted-foreground"
                                                    )}
                                                >
                                                    {item.isCompleted && <Check className="w-2 h-2" />}
                                                </span>
                                            </button>
                                            <InlineMarkdown
                                                markdown={item.title}
                                                className={cn("min-w-0 flex-1 [overflow-wrap:anywhere]", item.isCompleted && "line-through")}
                                            />
                                            {canDeleteChecklistItem && item.id && (
                                                <button
                                                    type="button"
                                                    onPointerDown={(event) => event.stopPropagation()}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        onDeleteChecklistItem?.(item.id);
                                                    }}
                                                    aria-label={`${deleteChecklistItemLabel}: ${item.title}`}
                                                    title={deleteChecklistItemLabel}
                                                    className="shrink-0 ml-auto flex h-4 w-4 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover/checklist-item:opacity-100 group-focus-within/checklist-item:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                                >
                                                    <X className="h-3 w-3" aria-hidden="true" />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                    {doneChecklistItemCount > 0 && (
                                        <button
                                            ref={hideDoneButtonRef}
                                            type="button"
                                            onPointerDown={(event) => event.stopPropagation()}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                setHideDoneChecklistItems(!hideDoneChecklistItems);
                                            }}
                                            className="rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                                        >
                                            {t(hideDoneChecklistItems ? 'checklist.showDone' : 'checklist.hideDone').replace('{{count}}', String(doneChecklistItemCount))}
                                        </button>
                                    )}
                                    {canAddChecklistItem && (
                                        <div
                                            className="flex items-center gap-2 rounded px-1.5 py-1"
                                            onPointerDown={(event) => event.stopPropagation()}
                                            onClick={(event) => event.stopPropagation()}
                                        >
                                            <span
                                                className="w-3 h-3 shrink-0 border border-dashed border-muted-foreground/50 rounded"
                                                aria-hidden="true"
                                            />
                                            <input
                                                ref={newChecklistInputRef}
                                                type="text"
                                                value={newChecklistItemTitle}
                                                onChange={(event) => setNewChecklistItemTitle(event.target.value)}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onClick={(event) => event.stopPropagation()}
                                                onKeyDown={(event) => {
                                                    event.stopPropagation();
                                                    if (isImeComposing(event)) return;
                                                    if (event.key === 'Escape') {
                                                        event.preventDefault();
                                                        event.currentTarget.blur();
                                                        return;
                                                    }
                                                    if (event.key === 'Enter') {
                                                        event.preventDefault();
                                                        const trimmed = newChecklistItemTitle.trim();
                                                        if (!trimmed) return;
                                                        onAddChecklistItem?.(trimmed);
                                                        setNewChecklistItemTitle('');
                                                        newChecklistInputRef.current?.focus();
                                                    }
                                                }}
                                                placeholder={addChecklistItemLabel}
                                                aria-label={addChecklistItemLabel}
                                                className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
                                            />
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
});
