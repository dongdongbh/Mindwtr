import { getClipboardImageFiles, getImageExtension, isEmptyPasteEvent, readAsyncClipboardImageFiles } from '../../lib/clipboard-images';
import { planNotePaste, resolveRichPasteMarkdown, type RichNotePaste } from '../../lib/rich-paste';
import { Calendar, CalendarClock, CalendarDays, Navigation, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
    applyMarkdownKeyboardShortcut,
    applyMarkdownPairInsertion,
    applyMarkdownToolbarAction,
    applyMarkdownUrlPaste,
    continueMarkdownOnEnter,
    computeRelativeStartTime,
    editRRuleString,
    fillHtmlPasteImages,
    flushPendingSave,
    generateUUID,
    getProjectedRecurringTaskCalendarDate,
    getRecurrenceCompletedOccurrencesValue,
    getTaskDateCoherenceIssues,
    getTaskEditorReminders,
    hasTimeComponent,
    isMarkdownEditorAssistEnabled,
    parseRRuleString,
    resolveAutoTextDirection,
    safeFormatDate,
    safeParseDate,
    tFallback,
    updateTaskFromLatest,
    useTaskStore,
    type Attachment,
    type MarkdownSelection,
    type MarkdownToolbarActionId,
    type MarkdownToolbarResult,
    type Recurrence,
    type RecurrenceRule,
    type RecurrenceStrategy,
    type RRuleEditOverrides,
    type Task,
    type TaskDraft,
    type TaskDraftSetter,
    type TaskEditorFieldId,
    type TaskEnergyLevel,
    type TaskPriority,
    type TaskStatus,
    type TimeEstimate,
} from '@mindwtr/core';
import { joinDateTime, splitDateTime } from '@mindwtr/core/date-draft';
import { remove } from '@tauri-apps/plugin-fs';

import { useMarkdownReferenceAutocomplete } from '../MarkdownReferenceAutocomplete';
import { isImeComposing } from '../../lib/ime';
import { DateField } from '../ui/DateField';
import { TimeInput } from '../ui/TimeInput';
import { AttachmentsField } from './TaskForm/AttachmentsField';
import { ChecklistField } from './TaskForm/ChecklistField';
import { normalizeDateInputValue } from './task-item-helpers';
import { QUICK_ADD_FIELD_TOKENS, TaskEditorFieldLabel } from './task-editor-label';
import { DescriptionField } from './fields/DescriptionField';
import { RecurrenceField } from './fields/RecurrenceField';
import {
    AssignedToField,
    ContextsField,
    EnergyLevelField,
    PriorityField,
    StatusField,
    TagsField,
    TimeEstimateField,
    TimeSpentField,
} from './fields/TaskMetadataFields';
import {
    captureScrollSnapshot,
    focusElementWithoutScroll,
    keepTextareaSelectionVisible,
    restoreScrollSnapshotSoon,
} from '../../lib/scroll-preservation';
import { logInfo, logWarn } from '../../lib/app-log';
import { startAudioCapture, type AudioCaptureSession } from '../../lib/audio-capture';
import { processAudioCapture, resolveSpeechCapture } from '../../lib/speech-to-text';

type DescriptionAudioState = 'idle' | 'recording' | 'transcribing';

const isRangeSelection = (selection: MarkdownSelection | null | undefined): selection is MarkdownSelection => (
    selection != null && selection.start !== selection.end
);

const getPairInsertionSelection = (
    currentValue: string,
    eventSelection: MarkdownSelection,
    pairSnapshot: { value: string; selection: MarkdownSelection } | null | undefined,
    fallbackSelection: MarkdownSelection | null | undefined,
): MarkdownSelection => {
    if (eventSelection.start !== eventSelection.end) {
        return eventSelection;
    }
    if (pairSnapshot?.value === currentValue && isRangeSelection(pairSnapshot.selection)) {
        return pairSnapshot.selection;
    }
    if (isRangeSelection(fallbackSelection)) {
        return fallbackSelection;
    }
    return eventSelection;
};

export type MonthlyRecurrenceInfo = {
    pattern: 'date' | 'custom';
    interval: number;
};


export type TaskEditorEnv = {
    t: (key: string) => string;
    language: string;
    dateFormatSetting?: string | null;
    nativeDateInputLocale: string;
    defaultScheduleTime: string;
    timeSpentEnabled: boolean;
    showObsidianNoteAttachment: boolean;
};


export type TaskEditorOptionLists = {
    allContextOptions: string[];
    allTagOptions: string[];
    popularContextOptions: string[];
    popularTagOptions: string[];
    assignedToOptions: string[];
};


export type TaskEditorAttachments = {
    attachmentError: string | null;
    visibleEditAttachments: Attachment[];
    addFileAttachment: () => void;
    addDroppedFileAttachments: (files: File[]) => Promise<Attachment[] | null>;
    addLinkAttachment: () => void;
    addFolderLinkAttachment: () => void;
    addObsidianNoteAttachment: () => void;
    editLinkAttachment: (attachment: Attachment) => void;
    appendRetainedAttachment: (attachment: Attachment, latestStoreAttachments: Attachment[]) => void;
    openAttachment: (attachment: Attachment) => void;
    removeAttachment: (id: string) => void;
};

export type TaskEditorDescriptionPreview = {
    visible: boolean;
    toggle: () => void;
    editSource: () => void;
};

export type TaskEditorActions = {
    openCustomRecurrence: () => void;
    createAssignedToPerson: (name: string) => void | Promise<void>;
    requestBackdatedComplete?: () => void;
    resetTaskChecklist: (taskId: string) => void;
};

type TaskItemFieldRendererProps = {
    fieldId: TaskEditorFieldId;
    task: Task;
    draft: TaskDraft;
    setField: TaskDraftSetter;
    monthlyRecurrence: MonthlyRecurrenceInfo;
    descriptionPreview: TaskEditorDescriptionPreview;
    env: TaskEditorEnv;
    options: TaskEditorOptionLists;
    attachments: TaskEditorAttachments;
    actions: TaskEditorActions;
};

export function TaskItemFieldRenderer({
    fieldId,
    task,
    draft,
    setField,
    monthlyRecurrence,
    descriptionPreview,
    env,
    options,
    attachments,
    actions,
}: TaskItemFieldRendererProps) {
    const {
        t,
        language,
        dateFormatSetting,
        nativeDateInputLocale,
        defaultScheduleTime,
        timeSpentEnabled,
        showObsidianNoteAttachment,
    } = env;
    const {
        allContextOptions,
        allTagOptions,
        popularContextOptions,
        popularTagOptions,
        assignedToOptions,
    } = options;
    const {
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
    } = attachments;
    const {
        openCustomRecurrence,
        createAssignedToPerson,
        requestBackdatedComplete,
        resetTaskChecklist,
    } = actions;
    const taskId = task.id;
    const showDescriptionPreview = descriptionPreview.visible;
    const toggleDescriptionPreview = descriptionPreview.toggle;
    const editDescriptionFromPreview = descriptionPreview.editSource;


    const {
        description: editDescription,
        startTime: editStartTime,
        relativeStartOffset: editRelativeStartOffset,
        dueDate: editDueDate,
        reviewAt: editReviewAt,
        repeatReminderMinutes: editRepeatReminderMinutes,
        status: editStatus,
        priority: editPriority,
        energyLevel: editEnergyLevel,
        assignedTo: editAssignedTo,
        recurrence: editRecurrence,
        recurrenceStrategy: editRecurrenceStrategy,
        recurrenceRRule: editRecurrenceRRule,
        showFutureRecurrence: editShowFutureRecurrence,
        timeEstimate: editTimeEstimate,
        timeSpentMinutes: editTimeSpentMinutes,
        contexts: editContexts,
        tags: editTags,
        location: editLocation,
    } = draft;
    const setEditDescription = (value: string) => setField('description', value);
    const setEditStartTime = (value: string) => setField('startTime', value);
    const setEditRelativeStartOffset = (value: Task['relativeStartOffset']) => setField('relativeStartOffset', value);
    const setEditDueDate = (value: string) => setField('dueDate', value);
    const setEditReviewAt = (value: string) => setField('reviewAt', value);
    const setEditRepeatReminderMinutes = (value: number | undefined) => setField('repeatReminderMinutes', value);
    const setEditStatus = (value: TaskStatus) => setField('status', value);
    const setEditPriority = (value: TaskPriority | '') => setField('priority', value);
    const setEditEnergyLevel = (value: NonNullable<TaskEnergyLevel> | '') => setField('energyLevel', value);
    const setEditAssignedTo = (value: string) => setField('assignedTo', value);
    const setEditRecurrence = (value: RecurrenceRule | '') => setField('recurrence', value);
    const setEditRecurrenceStrategy = (value: RecurrenceStrategy) => setField('recurrenceStrategy', value);
    const setEditRecurrenceRRule = (value: string) => setField('recurrenceRRule', value);
    const setEditShowFutureRecurrence = (value: boolean) => setField('showFutureRecurrence', value);
    const setEditTimeEstimate = (value: TimeEstimate | '') => setField('timeEstimate', value);
    const setEditTimeSpentMinutes = (value: number | undefined) => setField('timeSpentMinutes', value);
    const setEditContexts = (value: string) => setField('contexts', value);
    const setEditTags = (value: string) => setField('tags', value);
    const setEditLocation = (value: string) => setField('location', value);

    const markdownEditorAssist = useTaskStore((state) => isMarkdownEditorAssistEnabled(state.settings));
    const reminderSettings = useTaskStore((state) => state.settings);
    const reminders = getTaskEditorReminders(draft, t, reminderSettings);

    const [remindersExpanded, setRemindersExpanded] = useState(false);
    const [descriptionExpanded, setDescriptionExpanded] = useState(false);
    const descriptionTextareaRef = useRef<HTMLTextAreaElement | null>(null);
    const lastDescriptionPairSelectionRef = useRef<{ value: string; selection: MarkdownSelection } | null>(null);
    const descriptionSelectionRef = useRef<MarkdownSelection>({
        start: editDescription.length,
        end: editDescription.length,
    });
    const descriptionUndoRef = useRef<Array<{ value: string; selection: MarkdownSelection }>>([]);
    const [descriptionUndoDepth, setDescriptionUndoDepth] = useState(0);
    const [descriptionAudioState, setDescriptionAudioState] = useState<DescriptionAudioState>('idle');
    const descriptionRendererActiveRef = useRef(true);
    const [descriptionAudioError, setDescriptionAudioError] = useState<string | null>(null);
    const descriptionAudioStateRef = useRef<DescriptionAudioState>('idle');
    const descriptionCaptureRef = useRef<AudioCaptureSession | null>(null);
    useEffect(() => {
        descriptionAudioStateRef.current = descriptionAudioState;
    }, [descriptionAudioState]);
    useEffect(() => () => {
        const session = descriptionCaptureRef.current;
        descriptionCaptureRef.current = null;
        if (descriptionAudioStateRef.current !== 'recording' || !session) return;
        void session.cancel();
    }, []);
    useEffect(() => {
        descriptionSelectionRef.current = {
            start: editDescription.length,
            end: editDescription.length,
        };
        lastDescriptionPairSelectionRef.current = null;
        descriptionUndoRef.current = [];
        setDescriptionUndoDepth(0);
        setDescriptionAudioError(null);
        descriptionRendererActiveRef.current = true;
        return () => { descriptionRendererActiveRef.current = false; };
    }, [taskId]);
    const parsedRecurrenceRRule = parseRRuleString(editRecurrenceRRule);
    const recurrenceEndMode: 'never' | 'until' | 'count' = parsedRecurrenceRRule.count
        ? 'count'
        : parsedRecurrenceRRule.until
            ? 'until'
            : 'never';
    const recurrenceDefaultEndDate = parsedRecurrenceRRule.until
        || safeFormatDate(
            safeParseDate(editDueDate || editStartTime || task.dueDate || task.startTime) ?? new Date(),
            'yyyy-MM-dd'
        );
    const recurrenceDefaultMonth = (safeParseDate(editDueDate || editStartTime || task.dueDate || task.startTime) ?? new Date()).getMonth() + 1;
    const buildRecurrenceRRule = (
        rule: RecurrenceRule,
        overrides: RRuleEditOverrides = {},
    ) => editRRuleString(editRecurrenceRRule, rule, overrides);
    const recurrencePreviewValue: Recurrence | undefined = editRecurrence
        ? { rule: editRecurrence, strategy: editRecurrenceStrategy }
        : undefined;
    if (recurrencePreviewValue && editRecurrenceRRule) {
        if (parsedRecurrenceRRule.byDay && parsedRecurrenceRRule.byDay.length > 0) {
            recurrencePreviewValue.byDay = parsedRecurrenceRRule.byDay;
        }
        if (parsedRecurrenceRRule.byMonthDay && parsedRecurrenceRRule.byMonthDay.length > 0) {
            recurrencePreviewValue.byMonthDay = parsedRecurrenceRRule.byMonthDay;
        }
        if (parsedRecurrenceRRule.count) {
            recurrencePreviewValue.count = parsedRecurrenceRRule.count;
        }
        if (parsedRecurrenceRRule.until) {
            recurrencePreviewValue.until = parsedRecurrenceRRule.until;
        }
        const completedOccurrences = getRecurrenceCompletedOccurrencesValue(task.recurrence);
        if (typeof completedOccurrences === 'number') {
            recurrencePreviewValue.completedOccurrences = completedOccurrences;
        }
        recurrencePreviewValue.rrule = editRecurrenceRRule;
    }
    const projectedRecurrenceDateLabel = recurrencePreviewValue
        ? safeFormatDate(getProjectedRecurringTaskCalendarDate({
            ...task,
            startTime: editStartTime || undefined,
            dueDate: editDueDate || undefined,
            recurrence: recurrencePreviewValue,
            showFutureRecurrence: true,
        }), 'PP')
        : '';

    const resolvedDirection = resolveAutoTextDirection([task.title, editDescription].filter(Boolean).join(' '), language);
    const isRtl = resolvedDirection === 'rtl';
    const pushDescriptionUndoEntry = (value: string, selection: MarkdownSelection) => {
        const previousEntry = descriptionUndoRef.current[descriptionUndoRef.current.length - 1];
        if (
            previousEntry
            && previousEntry.value === value
            && previousEntry.selection.start === selection.start
            && previousEntry.selection.end === selection.end
        ) {
            return;
        }
        const nextUndoEntries = [...descriptionUndoRef.current, { value, selection }];
        descriptionUndoRef.current = nextUndoEntries.length > 100
            ? nextUndoEntries.slice(nextUndoEntries.length - 100)
            : nextUndoEntries;
        setDescriptionUndoDepth(descriptionUndoRef.current.length);
    };
    const latestDescriptionRef = useRef(editDescription);
    latestDescriptionRef.current = editDescription;
    const applyDescriptionValue = (
        value: string,
        options?: {
            nextSelection?: MarkdownSelection;
            recordUndo?: boolean;
            baseSelection?: MarkdownSelection;
        },
    ) => {
        if ((options?.recordUndo ?? true) && value !== latestDescriptionRef.current) {
            pushDescriptionUndoEntry(latestDescriptionRef.current, options?.baseSelection ?? descriptionSelectionRef.current);
        }
        latestDescriptionRef.current = value;
        setEditDescription(value);
        if (options?.nextSelection) {
            descriptionSelectionRef.current = options.nextSelection;
        } else {
            lastDescriptionPairSelectionRef.current = null;
        }
    };
    const restoreDescriptionTextareaSelection = (
        textarea: HTMLTextAreaElement,
        selection: MarkdownSelection,
    ) => {
        requestAnimationFrame(() => {
            const target = textarea.isConnected ? textarea : descriptionTextareaRef.current;
            if (!target) return;
            const scrollSnapshot = captureScrollSnapshot(target);
            const surroundingScrollSnapshot = scrollSnapshot.filter(
                (snapshot) => snapshot.kind === 'window' || snapshot.target !== target,
            );
            focusElementWithoutScroll(target, scrollSnapshot);
            target.setSelectionRange(selection.start, selection.end);
            keepTextareaSelectionVisible(target);
            restoreScrollSnapshotSoon(surroundingScrollSnapshot);
        });
    };
    const handleDescriptionUndo = () => {
        const previousEntry = descriptionUndoRef.current[descriptionUndoRef.current.length - 1];
        if (!previousEntry) return undefined;
        descriptionUndoRef.current = descriptionUndoRef.current.slice(0, -1);
        setDescriptionUndoDepth(descriptionUndoRef.current.length);
        applyDescriptionValue(previousEntry.value, {
            nextSelection: previousEntry.selection,
            recordUndo: false,
        });
        return previousEntry.selection;
    };
    const handleDescriptionApplyAction = (actionId: MarkdownToolbarActionId, selection: MarkdownSelection): MarkdownToolbarResult => {
        const next = applyMarkdownToolbarAction(editDescription, selection, actionId);
        applyDescriptionValue(next.value, {
            baseSelection: selection,
            nextSelection: next.selection,
        });
        return next;
    };
    const descriptionAutocomplete = useMarkdownReferenceAutocomplete({
        currentTaskId: taskId,
        value: editDescription,
        selection: descriptionSelectionRef.current,
        textareaRef: descriptionTextareaRef,
        onApplyResult: (next) => {
            lastDescriptionPairSelectionRef.current = null;
            applyDescriptionValue(next.value, {
                baseSelection: descriptionSelectionRef.current,
                nextSelection: next.selection,
            });
            descriptionSelectionRef.current = next.selection;
        },
    });
    const handleDescriptionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (isImeComposing(event)) return;
        if (descriptionAutocomplete.handleKeyDown(event)) {
            return;
        }
        const eventTextarea = event.currentTarget;
        const currentValue = event.currentTarget.value;
        const selection = {
            start: event.currentTarget.selectionStart ?? currentValue.length,
            end: event.currentTarget.selectionEnd ?? currentValue.length,
        };
        const applyDescriptionKeyboardResult = (
            next: MarkdownToolbarResult,
            baseSelection = selection,
            rememberPairRange = false,
        ) => {
            applyDescriptionValue(next.value, {
                baseSelection,
                nextSelection: next.selection,
            });
            descriptionSelectionRef.current = next.selection;
            lastDescriptionPairSelectionRef.current = rememberPairRange && isRangeSelection(next.selection)
                ? { value: next.value, selection: next.selection }
                : null;
            restoreDescriptionTextareaSelection(eventTextarea, next.selection);
        };
        const lowerKey = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
            if (lowerKey === 'b' || lowerKey === 'i') {
                const next = applyMarkdownKeyboardShortcut(currentValue, selection, {
                    key: event.key,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                });
                if (!next) return;
                event.preventDefault();
                applyDescriptionKeyboardResult(next);
                return;
            }
            if (lowerKey !== 'z') return;
            if (descriptionUndoRef.current.length === 0) return;
            event.preventDefault();
            const restoredSelection = handleDescriptionUndo();
            if (restoredSelection) {
                restoreDescriptionTextareaSelection(eventTextarea, restoredSelection);
            }
            return;
        }

        const isPairInsertionKey = !event.altKey && !event.ctrlKey && !event.metaKey && event.key.length === 1;
        if (!isPairInsertionKey && event.key !== 'Tab') {
            lastDescriptionPairSelectionRef.current = null;
        }
        if (event.key === 'Tab' || isPairInsertionKey) {
            const pairSelection = isPairInsertionKey
                ? getPairInsertionSelection(currentValue, selection, lastDescriptionPairSelectionRef.current, descriptionSelectionRef.current)
                : selection;
            const next = event.key === 'Tab'
                ? applyMarkdownKeyboardShortcut(currentValue, selection, {
                    key: event.key,
                    shiftKey: event.shiftKey,
                })
                : applyMarkdownPairInsertion(
                    currentValue,
                    `${currentValue.slice(0, pairSelection.start)}${event.key}${currentValue.slice(pairSelection.end)}`,
                    pairSelection,
                    { assist: markdownEditorAssist },
                );
            if (!next) return;
            event.preventDefault();
            applyDescriptionKeyboardResult(next, pairSelection, isPairInsertionKey);
            return;
        }

        if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
        const next = continueMarkdownOnEnter(currentValue, selection, { assist: markdownEditorAssist });
        if (!next) return;

        event.preventDefault();
        lastDescriptionPairSelectionRef.current = null;
        applyDescriptionKeyboardResult(next);
    };
    const pasteDescriptionImages = (textarea: HTMLTextAreaElement, images: File[], text: string) => {
        const pastedValue = textarea.value;
        const pastedSelection = { start: textarea.selectionStart, end: textarea.selectionEnd };
        const files = images.map((file) => new File([file], file.name || `clipboard.${getImageExtension(file)}`, { type: file.type }));
        void addDroppedFileAttachments(files).then((imported) => {

            if (!descriptionRendererActiveRef.current || !imported || (imported.length === 0 && !text)) return;
            const value = latestDescriptionRef.current;
            const start = value === pastedValue ? pastedSelection.start : value.length;
            const end = value === pastedValue ? pastedSelection.end : value.length;
            const insertion = `${text}${text ? '\n\n' : ''}${imported.map((attachment) => `![Image](mindwtr://attachment/${attachment.id})`).join('\n\n')}`;
            const selection = { start: start + insertion.length, end: start + insertion.length };
            applyDescriptionValue(`${value.slice(0, start)}${insertion}${value.slice(end)}`, { baseSelection: { start, end }, nextSelection: selection });
            void logInfo('Description clipboard image references inserted', {
                scope: 'attachment',
                extra: { releaseCheck: 'v1.3.8/description-clipboard-images', count: imported.length },
            });
            if (textarea.isConnected && document.activeElement === textarea) restoreDescriptionTextareaSelection(textarea, selection);
        }).catch((error) => setDescriptionAudioError(error instanceof Error ? error.message : t('attachments.fileNotReadable')));
    };
    const pasteDescriptionMarkdown = (textarea: HTMLTextAreaElement, paste: RichNotePaste) => {
        const pastedValue = textarea.value;
        const pastedSelection = { start: textarea.selectionStart, end: textarea.selectionEnd };
        const insertMarkdown = (markdown: string) => {
            if (!markdown) return;
            const value = latestDescriptionRef.current;
            const start = value === pastedValue ? pastedSelection.start : value.length;
            const end = value === pastedValue ? pastedSelection.end : value.length;
            const selection = { start: start + markdown.length, end: start + markdown.length };
            lastDescriptionPairSelectionRef.current = null;
            applyDescriptionValue(`${value.slice(0, start)}${markdown}${value.slice(end)}`, { baseSelection: { start, end }, nextSelection: selection });
            descriptionSelectionRef.current = selection;
            if (textarea.isConnected && document.activeElement === textarea) restoreDescriptionTextareaSelection(textarea, selection);
        };
        if (paste.files.size === 0) {
            insertMarkdown(fillHtmlPasteImages(paste.markdown, paste.images, new Map()));
            return;
        }
        void resolveRichPasteMarkdown(paste, (file) => addDroppedFileAttachments([file])).then((markdown) => {
            if (markdown === null || !descriptionRendererActiveRef.current) return;
            insertMarkdown(markdown);
        });
    };
    const handleDescriptionPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
        const plan = planNotePaste(event.clipboardData, event.currentTarget);
        if (plan.kind === 'rich') {
            event.preventDefault();
            pasteDescriptionMarkdown(event.currentTarget, plan.paste);
            return;
        }
        if (plan.kind === 'default') {
            const images = getClipboardImageFiles(event.clipboardData);
            if (images.length > 0) {
                event.preventDefault();
                pasteDescriptionImages(event.currentTarget, images, event.clipboardData.getData('text/plain'));
                return;
            }
            if (isEmptyPasteEvent(event.clipboardData)) {
                const textarea = event.currentTarget;
                void readAsyncClipboardImageFiles().then((files) => {
                    if (files.length > 0 && descriptionRendererActiveRef.current) pasteDescriptionImages(textarea, files, '');
                });
                return;
            }
        }
        const pastedText = event.clipboardData.getData('text/plain');
        if (!pastedText) return;
        const eventTextarea = event.currentTarget;
        const currentValue = event.currentTarget.value;
        const selection = {
            start: event.currentTarget.selectionStart ?? currentValue.length,
            end: event.currentTarget.selectionEnd ?? currentValue.length,
        };
        const next = applyMarkdownUrlPaste(
            currentValue,
            `${currentValue.slice(0, selection.start)}${pastedText}${currentValue.slice(selection.end)}`,
            selection,
            { assist: markdownEditorAssist },
        );
        if (!next) return;
        event.preventDefault();
        lastDescriptionPairSelectionRef.current = null;
        applyDescriptionValue(next.value, {
            baseSelection: selection,
            nextSelection: next.selection,
        });
        descriptionSelectionRef.current = next.selection;
        restoreDescriptionTextareaSelection(eventTextarea, next.selection);
    };
    const handleDescriptionInput = (
        value: string,
        selection: MarkdownSelection,
        source: HTMLTextAreaElement,
    ) => {
        const previousSelection = descriptionSelectionRef.current;
        const pairedInsertion = applyMarkdownPairInsertion(editDescription, value, previousSelection, { assist: markdownEditorAssist });
        if (pairedInsertion) {
            applyDescriptionValue(pairedInsertion.value, {
                baseSelection: previousSelection,
                nextSelection: pairedInsertion.selection,
            });
            descriptionSelectionRef.current = pairedInsertion.selection;
            lastDescriptionPairSelectionRef.current = isRangeSelection(pairedInsertion.selection)
                ? { value: pairedInsertion.value, selection: pairedInsertion.selection }
                : null;
            restoreDescriptionTextareaSelection(source, pairedInsertion.selection);
            return;
        }

        lastDescriptionPairSelectionRef.current = null;
        applyDescriptionValue(value);
        descriptionSelectionRef.current = selection;
    };
    const insertDescriptionTranscript = useCallback((transcript: string) => {
        const trimmedTranscript = transcript.trim();
        if (!trimmedTranscript) return;

        const currentValue = editDescription;
        const rawSelection = descriptionSelectionRef.current;
        const start = Math.max(0, Math.min(rawSelection.start, currentValue.length));
        const end = Math.max(start, Math.min(rawSelection.end, currentValue.length));
        const before = currentValue.slice(0, start);
        const after = currentValue.slice(end);
        const prefix = before.length > 0 && !/\s$/.test(before) ? '\n' : '';
        const suffix = after.length > 0 && !/^\s/.test(after) ? '\n' : '';
        const insertion = `${prefix}${trimmedTranscript}${suffix}`;
        const nextValue = `${before}${insertion}${after}`;
        const nextCursor = before.length + insertion.length;
        const nextSelection = { start: nextCursor, end: nextCursor };

        lastDescriptionPairSelectionRef.current = null;
        applyDescriptionValue(nextValue, {
            baseSelection: rawSelection,
            nextSelection,
        });
        descriptionSelectionRef.current = nextSelection;

        const textarea = descriptionTextareaRef.current;
        if (textarea) restoreDescriptionTextareaSelection(textarea, nextSelection);
    }, [editDescription]);
    const handleDescriptionAudioInput = useCallback(async () => {
        if (descriptionAudioState === 'transcribing') return;

        if (descriptionAudioState !== 'recording') {
            setDescriptionAudioError(null);
            try {


                descriptionCaptureRef.current = await startAudioCapture();
                setDescriptionAudioState('recording');
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                setDescriptionAudioError(message || tFallback(t, 'quickAdd.audioErrorBody', 'Could not start audio recording.'));
            }
            return;
        }

        const session = descriptionCaptureRef.current;
        descriptionCaptureRef.current = null;
        if (!session) {
            setDescriptionAudioState('idle');
            return;
        }

        let capture: { path: string; size?: number } | null = null;
        let transcriptApplied = false;
        setDescriptionAudioError(null);
        try {
            const stopped = await session.stop();
            capture = stopped;
            setDescriptionAudioState('transcribing');

            const currentSettings = useTaskStore.getState().settings;
            const { ready: speechReady, config: speechConfig } = await resolveSpeechCapture(currentSettings.ai);
            if (!speechReady) {
                throw new Error(tFallback(t, 'attachments.transcriptionUnavailable', 'Speech-to-text is not ready. Check your AI settings and try again.'));
            }

            const audioBytes = await stopped.bytes();
            const timeZone = typeof Intl === 'object' && typeof Intl.DateTimeFormat === 'function'
                ? Intl.DateTimeFormat().resolvedOptions().timeZone
                : undefined;
            const result = await processAudioCapture(
                {
                    bytes: audioBytes,
                    mimeType: 'audio/wav',
                    name: stopped.name,
                    path: stopped.path,
                },
                {
                    ...speechConfig,
                    mode: 'transcribe_only',
                    fieldStrategy: 'description_only',
                    now: new Date(),
                    timeZone,
                },
            );
            const transcript = (result.description || result.transcript || '').trim();
            if (!transcript) {
                throw new Error(tFallback(t, 'attachments.transcriptionFailed', 'Transcription failed. Please try again.'));
            }
            insertDescriptionTranscript(transcript);
            transcriptApplied = true;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setDescriptionAudioError(message || tFallback(t, 'attachments.transcriptionFailed', 'Transcription failed. Please try again.'));


            const { tasks: currentTasks } = useTaskStore.getState();
            const existing = currentTasks.find((item) => item.id === taskId);
            if (capture && existing) {
                const nowIso = new Date().toISOString();
                const retainedAttachment: Attachment = {
                    id: generateUUID(),
                    kind: 'file',
                    title: `${tFallback(t, 'quickAdd.audioNoteTitle', 'Audio note')} ${safeFormatDate(new Date(), 'Pp')}`,
                    uri: capture.path,
                    mimeType: 'audio/wav',
                    size: capture.size,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                };
                appendRetainedAttachment(retainedAttachment, existing.attachments ?? []);
                try {


                    const updateResult = await updateTaskFromLatest(taskId, (latest) => ({
                        attachments: [...(latest.attachments ?? []), retainedAttachment],
                    }));
                    if (!updateResult.success) {
                        throw new Error(updateResult.error || tFallback(t, 'task.updateFailed', 'Could not update task.'));
                    }
                    await flushPendingSave();
                    await logInfo('Dictation audio retained after task save completed', {
                        scope: 'audio',
                        extra: { releaseCheck: 'v1.3.2/dictation-audio-retained' },
                    });
                } catch (attachError) {
                    void logWarn('Failed to keep the dictation audio', {
                        scope: 'audio',
                        extra: { error: attachError instanceof Error ? attachError.message : String(attachError) },
                    });
                }
            }
        } finally {
            if (transcriptApplied && capture?.path) {
                remove(capture.path).catch((error) => {
                    void logWarn('Description audio cleanup failed', {
                        scope: 'audio',
                        extra: { error: error instanceof Error ? error.message : String(error) },
                    });
                });
            }
            setDescriptionAudioState('idle');
        }
    }, [appendRetainedAttachment, descriptionAudioState, insertDescriptionTranscript, t, taskId]);
    const handleEditDescriptionFromPreview = (source?: HTMLElement) => {
        const scrollSnapshot = captureScrollSnapshot(source);
        editDescriptionFromPreview();
        restoreScrollSnapshotSoon(scrollSnapshot);
        requestAnimationFrame(() => {
            const textarea = descriptionTextareaRef.current;
            if (!textarea) return;
            focusElementWithoutScroll(textarea, scrollSnapshot);
            restoreScrollSnapshotSoon(scrollSnapshot);
        });
    };
    const dateInputClassName = 'min-w-0 flex-1 text-xs bg-muted/50 border border-border rounded px-2 py-1 text-foreground';
    const timeInputClassName = 'w-20 shrink-0 text-xs bg-muted/50 border border-border rounded px-1.5 py-1 text-foreground';
    const dateIssueLabel = getTaskDateCoherenceIssues({
        startTime: editStartTime || undefined,
        dueDate: editDueDate || undefined,
    }).some((issue) => issue.code === 'start_after_due')
        ? tFallback(t, 'task.dateIssue.startAfterDue', 'Starts after due date')
        : '';
    const renderDateField = ({
        label,
        labelIcon,
        labelToken,
        dateAriaLabel,
        dateValue,
        selectedDate,
        onDateChange,
        timeInput,
        onClear,
        onDateOnly,
        hasValue,
        warning,
    }: {
        label: string;
        labelIcon?: LucideIcon;
        labelToken?: string;
        dateAriaLabel: string;
        dateValue: string;
        selectedDate: Date | null;
        onDateChange: (value: string) => void;
        timeInput: ReactNode;
        onClear: () => void;
        onDateOnly?: () => void;
        hasValue: boolean;
        warning?: string;
    }) => (
        <div className="space-y-1">
            <DateField
                t={t}
                label={label}
                labelIcon={labelIcon}
                labelToken={labelToken}
                dateAriaLabel={dateAriaLabel}
                dateValue={dateValue}
                selectedDate={selectedDate}
                dateFormatSetting={dateFormatSetting}
                nativeDateInputLocale={nativeDateInputLocale}
                dateInputClassName={dateInputClassName}
                timeInput={timeInput}
                onDateChange={onDateChange}
                onClear={onClear}
                onDateOnly={onDateOnly}
                hasValue={hasValue}
                compact
            />
            {warning && (
                <p className="text-xs text-warning" role="note">
                    {warning}
                </p>
            )}
        </div>
    );

    switch (fieldId) {
        case 'description':
            return (
                <DescriptionField
                    t={t}
                    taskTitle={task.title}
                    taskId={taskId}
                    attachments={visibleEditAttachments}
                    showDescriptionPreview={showDescriptionPreview}
                    editDescription={editDescription}
                    isRtl={isRtl}
                    resolvedDirection={resolvedDirection}
                    descriptionExpanded={descriptionExpanded}
                    descriptionUndoDepth={descriptionUndoDepth}
                    descriptionTextareaRef={descriptionTextareaRef}
                    descriptionSelection={descriptionSelectionRef.current}
                    descriptionAutocomplete={descriptionAutocomplete}
                    descriptionAudioState={descriptionAudioState}
                    descriptionAudioError={descriptionAudioError || attachmentError}
                    onTogglePreview={toggleDescriptionPreview}
                    onEditFromPreview={handleEditDescriptionFromPreview}
                    onExpand={() => setDescriptionExpanded(true)}
                    onCloseExpanded={() => setDescriptionExpanded(false)}
                    onDescriptionInput={handleDescriptionInput}
                    onDescriptionChange={applyDescriptionValue}
                    onSelectionChange={(selection) => {
                        descriptionSelectionRef.current = selection;
                        if (isRangeSelection(selection)) {
                            lastDescriptionPairSelectionRef.current = null;
                        }
                    }}
                    onUndo={handleDescriptionUndo}
                    onApplyAction={handleDescriptionApplyAction}
                    onKeyDown={handleDescriptionKeyDown}
                    onPaste={handleDescriptionPaste}
                    onDescriptionAudioInput={handleDescriptionAudioInput}
                />
            );
        case 'attachments':
            return (
                <AttachmentsField
                    t={t}
                    attachmentError={attachmentError}
                    visibleEditAttachments={visibleEditAttachments}
                    addFileAttachment={addFileAttachment}
                    addLinkAttachment={addLinkAttachment}
                    addFolderLinkAttachment={addFolderLinkAttachment}
                    addObsidianNoteAttachment={addObsidianNoteAttachment}
                    showObsidianNoteAttachment={showObsidianNoteAttachment}
                    editLinkAttachment={editLinkAttachment}
                    openAttachment={openAttachment}
                    removeAttachment={removeAttachment}
                />
            );
        case 'startTime':
            {
                const { date: dateValue, time: timeValue } = splitDateTime(editStartTime);
                const hasTime = Boolean(timeValue);
                const parsed = editStartTime ? safeParseDate(editStartTime) : null;
                const handleDateChange = (value: string) => {
                    setEditRelativeStartOffset(undefined);
                    const normalizedDate = normalizeDateInputValue(value);
                    setEditStartTime(joinDateTime(normalizedDate, timeValue, { defaultTime: defaultScheduleTime }));
                };
                const handleTimeChange = (value: string) => {
                    setEditRelativeStartOffset(undefined);
                    const datePart = dateValue || (value ? safeFormatDate(new Date(), 'yyyy-MM-dd') : '');
                    setEditStartTime(joinDateTime(datePart, value));
                };
                const dueDateHasTime = hasTimeComponent(editDueDate);
                const relativeUnit = editRelativeStartOffset?.unit ?? 'day';
                const relativeUnitForDueDate = !dueDateHasTime && (relativeUnit === 'minute' || relativeUnit === 'hour')
                    ? 'day'
                    : relativeUnit;
                const relativeAmount = editRelativeStartOffset ? Math.abs(editRelativeStartOffset.amount) : 3;
                const relativeUnitOptions: Array<{ value: NonNullable<Task['relativeStartOffset']>['unit']; label: string }> = dueDateHasTime
                    ? [
                        { value: 'minute', label: t('taskEdit.relativeStartMinutes') },
                        { value: 'hour', label: t('taskEdit.relativeStartHours') },
                        { value: 'day', label: t('taskEdit.relativeStartDays') },
                        { value: 'week', label: t('taskEdit.relativeStartWeeks') },
                    ]
                    : [
                        { value: 'day', label: t('taskEdit.relativeStartDays') },
                        { value: 'week', label: t('taskEdit.relativeStartWeeks') },
                    ];
                const applyRelativeStartOffset = (amountValue: number, unitValue: NonNullable<Task['relativeStartOffset']>['unit']) => {
                    if (!editDueDate || !Number.isFinite(amountValue)) return;

                    const magnitude = Math.max(0, Math.floor(amountValue));
                    const offset = { amount: magnitude === 0 ? 0 : -magnitude, unit: unitValue };
                    const computedStart = computeRelativeStartTime(editDueDate, offset);
                    if (!computedStart) {
                        setEditRelativeStartOffset(undefined);
                        return;
                    }
                    setEditRelativeStartOffset(offset);
                    setEditStartTime(computedStart);
                };
                return (
                    <>
                        {renderDateField({
                            label: t('taskEdit.startDateLabel'),
                            labelIcon: Calendar,
                            labelToken: QUICK_ADD_FIELD_TOKENS.startTime,
                            dateAriaLabel: t('task.aria.startDate'),
                            dateValue,
                            selectedDate: parsed,
                            onDateChange: handleDateChange,
                            timeInput: (
                                <TimeInput
                                    lang={nativeDateInputLocale}
                                    aria-label={t('task.aria.startTime')}
                                    value={timeValue}
                                    onChange={handleTimeChange}
                                    className={timeInputClassName}
                                />
                            ),
                            onClear: () => {
                                setEditRelativeStartOffset(undefined);
                                setEditStartTime('');
                            },
                            onDateOnly: hasTime ? () => handleTimeChange('') : undefined,
                            hasValue: Boolean(editStartTime),
                            warning: dateIssueLabel,
                        })}
                        {reminders.startAdvance && (
                            <label className="mt-2 block text-xs text-muted-foreground">
                                <span>{reminders.startAdvance.label}</span>
                                <select
                                    aria-label={reminders.startAdvance.label}
                                    disabled={!reminders.startAdvance.enabled}
                                    value={draft.startReminderLeadMinutes ?? 0}
                                    onChange={(event) => setField('startReminderLeadMinutes', Number(event.target.value))}
                                    className="mt-1 w-full rounded border border-border bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50"
                                >
                                    {reminders.startAdvance.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                                </select>
                                {reminders.startAdvance.hint && <span className="mt-1 block leading-snug">{reminders.startAdvance.hint}</span>}
                            </label>
                        )}
                        {editDueDate && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5" aria-label={t('taskEdit.startModeLabel')}>
                                    <button
                                        type="button"
                                        aria-pressed={!editRelativeStartOffset}
                                        onClick={() => setEditRelativeStartOffset(undefined)}
                                        className={`rounded px-2 py-1 ${!editRelativeStartOffset ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                                    >
                                        {t('taskEdit.startModeAbsolute')}
                                    </button>
                                    <button
                                        type="button"
                                        aria-pressed={Boolean(editRelativeStartOffset)}
                                        onClick={() => applyRelativeStartOffset(relativeAmount, relativeUnitForDueDate)}
                                        className={`rounded px-2 py-1 ${editRelativeStartOffset ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                                    >
                                        {t('taskEdit.startModeRelative')}
                                    </button>
                                </div>
                                {editRelativeStartOffset && (
                                    <>
                                        <input
                                            type="number"
                                            min={0}
                                            max={10000}
                                            value={relativeAmount}
                                            onChange={(event) => applyRelativeStartOffset(Number(event.target.value), relativeUnitForDueDate)}
                                            className="h-8 w-16 rounded-md border border-border bg-background px-2 text-sm text-foreground"
                                            aria-label={t('taskEdit.relativeStartAmount')}
                                        />
                                        <select
                                            value={relativeUnitForDueDate}
                                            onChange={(event) => applyRelativeStartOffset(relativeAmount, event.target.value as NonNullable<Task['relativeStartOffset']>['unit'])}
                                            className="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground"
                                            aria-label={t('taskEdit.relativeStartUnit')}
                                        >
                                            {relativeUnitOptions.map((option) => (
                                                <option key={option.value} value={option.value}>{option.label}</option>
                                            ))}
                                        </select>
                                    </>
                                )}
                            </div>
                        )}
                    </>
                );
            }
        case 'dueDate':
            {
                const { date: dateValue, time: timeValue } = splitDateTime(editDueDate);
                const hasTime = Boolean(timeValue);
                const hasReminderHandoffSchedule = reminders.showSkip || Boolean(editDueDate) || (draft.dueReminderLeadMinutes ?? 0) > 0;
                const parsed = editDueDate ? safeParseDate(editDueDate) : null;
                const updateDueDate = (nextDueDate: string) => {
                    setEditDueDate(nextDueDate);
                    if (!editRelativeStartOffset) return;
                    if (!nextDueDate) {
                        setEditRelativeStartOffset(undefined);
                        return;
                    }
                    const computedStart = computeRelativeStartTime(nextDueDate, editRelativeStartOffset);
                    if (computedStart) {
                        setEditStartTime(computedStart);
                    } else {
                        setEditRelativeStartOffset(undefined);
                    }
                };
                const handleDateChange = (value: string) => {
                    const normalizedDate = normalizeDateInputValue(value);
                    updateDueDate(joinDateTime(normalizedDate, timeValue, { defaultTime: defaultScheduleTime }));
                };
                const handleTimeChange = (value: string) => {
                    const datePart = dateValue || (value ? safeFormatDate(new Date(), 'yyyy-MM-dd') : '');
                    updateDueDate(joinDateTime(datePart, value));
                };
                return (
                    <>
                        {renderDateField({
                            label: t('taskEdit.dueDateLabel'),
                            labelIcon: CalendarDays,
                            labelToken: QUICK_ADD_FIELD_TOKENS.dueDate,
                            dateAriaLabel: t('task.aria.dueDate'),
                            dateValue,
                            selectedDate: parsed,
                            onDateChange: handleDateChange,
                            timeInput: (
                                <TimeInput
                                    lang={nativeDateInputLocale}
                                    aria-label={t('task.aria.dueTime')}
                                    value={timeValue}
                                    onChange={handleTimeChange}
                                    className={timeInputClassName}
                                />
                            ),
                            onClear: () => updateDueDate(''),
                            onDateOnly: hasTime ? () => handleTimeChange('') : undefined,
                            hasValue: Boolean(editDueDate),
                            warning: dateIssueLabel,
                        })}
                        {hasReminderHandoffSchedule && (() => {
                            const repeatLabel = reminders.repeatLabel;
                            const current = editRepeatReminderMinutes ?? 0;
                            const showRepeat = reminders.showRepeat;
                            const isDefault = draft.reminderPolicy === 'inherit' && (!showRepeat || current === 0) && !(draft.dueReminderLeadMinutes ?? 0);
                            const summary = [
                                `${reminders.policyLabel}: ${reminders.policyValueLabel}`,
                                ...(reminders.showDueAdvance && (draft.dueReminderLeadMinutes ?? 0) > 0 ? [`${reminders.advanceLabel}: ${reminders.advanceValueLabel}`] : []),
                                ...(showRepeat ? [`${repeatLabel}: ${reminders.repeatValueLabel}`] : []),
                            ].join(' · ');
                            return (
                                <div className="mt-1 space-y-1.5">
                                    <button
                                        type="button"
                                        aria-expanded={remindersExpanded}
                                        className={`w-full rounded border px-2 py-1.5 text-left text-xs transition-colors ${remindersExpanded || !isDefault
                                            ? 'border-primary/60 bg-primary/10 text-foreground'
                                            : 'border-border bg-muted/30 text-muted-foreground hover:bg-muted/50'
                                            }`}
                                        onClick={() => setRemindersExpanded((expanded) => !expanded)}
                                    >
                                        {summary}
                                    </button>
                                    {remindersExpanded && (
                                        <>
                                            <label className="block rounded border border-border/70 bg-muted/30 px-2 py-1.5 text-xs text-muted-foreground">
                                                <span className="block font-medium text-foreground">{reminders.policyLabel}</span>
                                                <select
                                                    aria-label={reminders.policyLabel}
                                                    value={draft.reminderPolicy}
                                                    onChange={(event) => setField('reminderPolicy', event.target.value as TaskDraft['reminderPolicy'])}
                                                    className="mt-1 w-full rounded border border-border bg-background px-2 py-1 text-sm text-foreground"
                                                >
                                                    {reminders.policyOptions.map((option) => (
                                                        <option key={option.value} value={option.value}>{option.label}</option>
                                                    ))}
                                                </select>
                                                <span className="mt-1 block leading-snug">{reminders.hint}</span>
                                                {reminders.disabledHint && <span className="mt-1 block leading-snug">{reminders.disabledHint}</span>}
                                            </label>
                                            {reminders.showDueAdvance && <label className="block text-xs text-muted-foreground">
                                                <span>{reminders.advanceLabel}</span>
                                                <select
                                                    aria-label={reminders.advanceLabel}
                                                    disabled={!reminders.showAdvance}
                                                    value={draft.dueReminderLeadMinutes ?? 0}
                                                    onChange={(event) => setField('dueReminderLeadMinutes', Number(event.target.value))}
                                                    className="mt-1 w-full rounded border border-border bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50"
                                                >
                                                    {reminders.advanceOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                                                </select>
                                                {reminders.advanceHint && <span className="mt-1 block leading-snug">{reminders.advanceHint}</span>}
                                            </label>}
                                            {showRepeat && (
                                                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={repeatLabel}>
                                                    <span className="text-xs text-muted-foreground">{repeatLabel}</span>
                                                    {reminders.repeatOptions.map((option) => {
                                                        const minutes = option.value ?? 0;
                                                        const active = option.selected;
                                                        return (
                                                            <button
                                                                key={minutes}
                                                                type="button"
                                                                aria-pressed={active}
                                                                className={`rounded border px-2 py-1 text-xs transition-colors ${active
                                                                    ? 'border-primary bg-primary text-primary-foreground'
                                                                    : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                                                                    }`}
                                                                onClick={() => setEditRepeatReminderMinutes(minutes > 0 ? minutes : undefined)}
                                                            >
                                                                {option.label}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            );
                        })()}
                    </>
                );
            }
        case 'reviewAt':
            {
                const { date: dateValue, time: timeValue } = splitDateTime(editReviewAt);
                const hasTime = Boolean(timeValue);
                const parsed = editReviewAt ? safeParseDate(editReviewAt) : null;
                const handleDateChange = (value: string) => {
                    const normalizedDate = normalizeDateInputValue(value);
                    setEditReviewAt(joinDateTime(normalizedDate, timeValue, { defaultTime: defaultScheduleTime }));
                };
                const handleTimeChange = (value: string) => {
                    const datePart = dateValue || (value ? safeFormatDate(new Date(), 'yyyy-MM-dd') : '');
                    setEditReviewAt(joinDateTime(datePart, value));
                };
                return renderDateField({
                    label: t('taskEdit.reviewDateLabel'),
                    labelIcon: CalendarClock,
                    labelToken: QUICK_ADD_FIELD_TOKENS.reviewAt,
                    dateAriaLabel: t('task.aria.reviewDate'),
                    dateValue,
                    selectedDate: parsed,
                    onDateChange: handleDateChange,
                    timeInput: (
                        <TimeInput
                            lang={nativeDateInputLocale}
                            aria-label={t('task.aria.reviewTime')}
                            value={timeValue}
                            onChange={handleTimeChange}
                            className={timeInputClassName}
                        />
                    ),
                    onClear: () => setEditReviewAt(''),
                    onDateOnly: hasTime ? () => handleTimeChange('') : undefined,
                    hasValue: Boolean(editReviewAt),
                });
            }
        case 'status':
            return (
                <StatusField
                    t={t}
                    value={editStatus}
                    onChange={setEditStatus}
                    onRequestBackdatedComplete={requestBackdatedComplete}
                />
            );
        case 'priority':
            return <PriorityField t={t} value={editPriority} onChange={setEditPriority} />;
        case 'energyLevel':
            return <EnergyLevelField t={t} value={editEnergyLevel} onChange={setEditEnergyLevel} />;
        case 'assignedTo':
            return <AssignedToField t={t} value={editAssignedTo} options={assignedToOptions} onChange={setEditAssignedTo} onCreatePerson={createAssignedToPerson} />;
        case 'recurrence':
            return (
                <RecurrenceField
                    t={t}
                    language={language}
                    editRecurrence={editRecurrence}
                    editRecurrenceStrategy={editRecurrenceStrategy}
                    editRecurrenceRRule={editRecurrenceRRule}
                    editShowFutureRecurrence={editShowFutureRecurrence}
                    monthlyRecurrence={monthlyRecurrence}
                    parsedRecurrenceRRule={parsedRecurrenceRRule}
                    completedOccurrences={getRecurrenceCompletedOccurrencesValue(task.recurrence)}
                    recurrenceEndMode={recurrenceEndMode}
                    recurrenceDefaultEndDate={recurrenceDefaultEndDate}
                    recurrenceDefaultMonth={recurrenceDefaultMonth}
                    dateFormatSetting={dateFormatSetting}
                    nativeDateInputLocale={nativeDateInputLocale}
                    projectedRecurrenceDateLabel={projectedRecurrenceDateLabel}
                    onRecurrenceChange={setEditRecurrence}
                    onRecurrenceStrategyChange={setEditRecurrenceStrategy}
                    onRecurrenceRRuleChange={setEditRecurrenceRRule}
                    onShowFutureRecurrenceChange={setEditShowFutureRecurrence}
                    openCustomRecurrence={openCustomRecurrence}
                    buildRecurrenceRRule={buildRecurrenceRRule}
                />
            );
        case 'timeEstimate':


            if (!timeSpentEnabled) {
                return <TimeEstimateField t={t} value={editTimeEstimate} onChange={setEditTimeEstimate} />;
            }
            return (
                <div className="flex gap-2 w-full">
                    <TimeEstimateField t={t} value={editTimeEstimate} onChange={setEditTimeEstimate} />
                    <TimeSpentField t={t} value={editTimeSpentMinutes} onChange={setEditTimeSpentMinutes} />
                </div>
            );
        case 'contexts':
            return (
                <ContextsField
                    t={t}
                    value={editContexts}
                    options={popularContextOptions}
                    suggestions={allContextOptions}
                    onChange={setEditContexts}
                />
            );
        case 'tags':
            return (
                <TagsField
                    t={t}
                    value={editTags}
                    options={popularTagOptions}
                    suggestions={allTagOptions}
                    onChange={setEditTags}
                />
            );
        case 'location':
            return (
                <div className="flex flex-col gap-1">
                    <TaskEditorFieldLabel icon={Navigation}>{t('taskEdit.locationLabel')}</TaskEditorFieldLabel>
                    <input
                        type="text"
                        aria-label={t('task.aria.location')}
                        value={editLocation}
                        onChange={(event) => setEditLocation(event.target.value)}
                        placeholder={t('taskEdit.locationPlaceholder')}
                        className="text-xs bg-muted/50 border border-border rounded px-2 py-1 text-foreground placeholder:text-muted-foreground"
                    />
                </div>
            );
        case 'checklist':
            return (
                <div className="flex flex-col gap-2">
                    {editRecurrence && task.taskMode !== 'list' && editStatus !== 'reference' && Boolean(task.checklist?.length) && (
                        <label className="flex flex-col gap-1 text-xs">
                            <span className="flex items-center gap-2">
                                <input type="checkbox" aria-label={t('taskEdit.resetChecklistOnRepeat')} checked={!draft.preserveChecklistOnRepeat}
                                    onChange={(event) => setField('preserveChecklistOnRepeat', !event.target.checked)} />
                                {t('taskEdit.resetChecklistOnRepeat')}
                            </span>
                            <span className="text-muted-foreground">{t('taskEdit.resetChecklistOnRepeatHint')}</span>
                        </label>
                    )}
                    <ChecklistField
                        t={t}
                        taskId={taskId}
                        checklist={task.checklist}
                        isReference={editStatus === 'reference'}
                        resetTaskChecklist={resetTaskChecklist}
                    />
                </div>
            );
        default:
            return null;
    }
}
