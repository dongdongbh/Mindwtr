import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    type ReactNode,
    type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Bell, Calendar, CalendarCheck, CalendarClock, Check, ChevronRight, Copy, CopyPlus, FileText, Flag, Folder, FolderPlus, Hash, ListChecks, ListPlus, Pencil, Repeat, SkipForward, Tag, Timer, Trash2, XCircle } from 'lucide-react';
import {
    buildTaskMovePatch,
    formatTaskTokenInput,
    splitTaskTokenInput,
    getAdvancedReviewDate,
    getChecklistMoveTargets,
    hasTimeComponent,
    isDueForReview,
    normalizeBulkTaskTokenInput,
    safeParseDate,
    tFallback,
    type Area,
    type Project,
    type Section,
    type StoreActionResult,
    type Task,
    type TaskMoveDestination,
    type TaskPriority,
    type TaskStatus,
} from '@mindwtr/core';
import { joinDateTime, splitDateTime } from '@mindwtr/core/date-draft';

import { logInfo, logWarn } from '../../lib/app-log';
import { reportError } from '../../lib/report-error';
import { copyTaskDescription, copyTaskDetails, copyTaskReference, copyTaskTitles } from '../../lib/task-clipboard';
import { cn } from '../../lib/utils';
import { isImeComposing } from '../../lib/ime';
import { FocusStarIcon } from '../FocusStarIcon';
import { Button } from '../ui/Button';
import { DestinationSelector } from '../ui/DestinationSelector';
import { SectionSelector } from '../ui/SectionSelector';
import { normalizeDateInputValue } from './task-item-helpers';
import { ContextsField } from './fields/TaskMetadataFields';
import { PriorityFlag } from './PriorityFlag';
import { DateField } from '../ui/DateField';
import { EditorPopoverContext } from '../ui/editor-popover-context';
import { refuseWrongTime, TimeInput } from '../ui/TimeInput';

const VIEWPORT_MARGIN_PX = 8;
const PANEL_GAP_PX = 8;
const MENU_WIDTH_PX = 224;
const HOVER_OPEN_DELAY_MS = 250;

type QuickPanelId = 'startTime' | 'dueDate' | 'reviewAt' | 'destination' | 'contexts' | 'priority' | 'checklist' | 'copy' | null;

const isDateEditorPanel = (panel: QuickPanelId) => panel === 'startTime' || panel === 'dueDate' || panel === 'reviewAt';

export interface TaskQuickActionMenuProps {
    task: Task;
    x: number;
    y: number;
    openedByKeyboard?: boolean;
    t: (key: string) => string;
    dateFormatSetting?: string | null;
    nativeDateInputLocale: string;
    contextOptions: string[];
    contextSuggestions?: string[];
    areas: Area[];
    projects: Project[];
    sections?: Section[];
    readOnly: boolean;
    prioritiesEnabled: boolean;
    timeEstimatesEnabled?: boolean;
    focusAction?: {
        isFocused: boolean;
        canToggle: boolean;
        label: string;
        title: string;
        onToggle: () => void;
    };


    onClose: (options?: { restoreFocus?: boolean }) => void;
    onRename?: () => void;

    onPromoteToProject?: () => void;

    onConvertToSection?: () => void;
    onEditField?: (field: TaskQuickEditField) => void;
    onSetCompletedAt?: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onStatusChange: (status: TaskStatus) => void;
    onCreateArea: (name: string) => Promise<string | null>;
    onCreateProject: (title: string) => Promise<string | null>;

    onUpdateTask: (updates: Partial<Task>, base?: Task) => Promise<StoreActionResult>;


    checklistMove?: { tasks: Task[]; onSelect: (targetId: string) => void };

    extraActions?: Array<{
        id: string;
        label: string;
        onSelect: () => void;
    }>;
}

export type TaskQuickEditField = 'tags' | 'timeEstimate' | 'recurrence' | 'reminders' | 'description' | 'checklist';

const EXTRA_ACTION_ICONS: Record<string, ReactNode> = {
    'skip-recurring-occurrence': <SkipForward className="h-4 w-4" />,
    'cancel-task': <XCircle className="h-4 w-4" />,
};

const clamp = (value: number, min: number, max: number) => {
    if (max <= min) return min;
    return Math.min(Math.max(value, min), max);
};


const suppressDismissClick = () => {
    const cleanup = () => {
        window.removeEventListener('click', swallow, true);
        window.removeEventListener('mouseup', endGesture, true);
        window.removeEventListener('dragstart', cleanup, true);
    };
    function swallow(event: MouseEvent) {
        event.preventDefault();
        event.stopPropagation();
        cleanup();
    }


    function endGesture() {
        window.setTimeout(cleanup, 0);
    }
    window.addEventListener('click', swallow, { capture: true, once: true });
    window.addEventListener('mouseup', endGesture, { capture: true, once: true });

    window.addEventListener('dragstart', cleanup, { capture: true, once: true });
};

const parseTokenInput = (value: string) => [...new Set(splitTaskTokenInput(value))];

const preserveFocusedDatePanelLayout = (event: ReactMouseEvent<HTMLDivElement>) => {


    event.preventDefault();
};


const getPanelPosition = (
    menu: HTMLElement | null,
    anchor: HTMLElement | null,
    panel: HTMLElement | null,
) => {
    if (!anchor || !panel) return null;
    const menuRect = (menu ?? anchor).getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - panelRect.width - VIEWPORT_MARGIN_PX);
    const rightCandidate = menuRect.right + PANEL_GAP_PX;
    const leftCandidate = menuRect.left - panelRect.width - PANEL_GAP_PX;
    const fitsRight = rightCandidate <= maxLeft;
    const fitsLeft = leftCandidate >= VIEWPORT_MARGIN_PX;
    const rightSpace = window.innerWidth - VIEWPORT_MARGIN_PX - menuRect.right;
    const leftSpace = menuRect.left - VIEWPORT_MARGIN_PX;
    const openLeft = !fitsRight && (fitsLeft || leftSpace > rightSpace);
    return {
        left: clamp(
            openLeft ? leftCandidate : rightCandidate,
            VIEWPORT_MARGIN_PX,
            maxLeft,
        ),
        top: clamp(
            anchorRect.top,
            VIEWPORT_MARGIN_PX,
            Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - panelRect.height - VIEWPORT_MARGIN_PX),
        ),
    };
};

const MENU_HOTKEY_LETTER_PATTERN = /[A-Za-zÀ-ÖØ-öø-ÿА-Яа-яЁё]/u;
const MENU_HOTKEY_WORD_BOUNDARY_PATTERN = /[\s/\\\-–—([{"'.,:;…]/u;

type MenuHotkeySpec = {
    id: string;
    label: string;
    preferredKey?: string;
    disabled?: boolean;
};

type MenuHotkeyAssignment = {
    key: string;
    index: number;
};

const isWordInitial = (label: string, index: number) => (
    index === 0 || MENU_HOTKEY_WORD_BOUNDARY_PATTERN.test(label[index - 1] ?? '')
);

const findLetterIndex = (label: string, targetKey: string): number => {
    let fallbackIndex = -1;
    for (let index = 0; index < label.length; index += 1) {
        const char = label[index];
        if (!MENU_HOTKEY_LETTER_PATTERN.test(char)) continue;
        if (char.toLowerCase() !== targetKey) continue;
        if (isWordInitial(label, index)) return index;
        if (fallbackIndex === -1) fallbackIndex = index;
    }
    return fallbackIndex;
};

const assignFixedMenuHotkeys = (
    items: ReadonlyArray<MenuHotkeySpec>,
    reservedKeys: Iterable<string>,
): Map<string, MenuHotkeyAssignment> => {
    const usedKeys = new Set<string>(reservedKeys);
    const assignments = new Map<string, MenuHotkeyAssignment>();
    for (const item of items) {
        const key = item.preferredKey?.toLowerCase();
        if (item.disabled || !key || usedKeys.has(key)) continue;
        usedKeys.add(key);
        assignments.set(item.id, { key, index: findLetterIndex(item.label, key) });
    }
    return assignments;
};

const assignMenuHotkeys = (items: ReadonlyArray<MenuHotkeySpec>): Map<string, MenuHotkeyAssignment> => {
    const assignments = new Map<string, MenuHotkeyAssignment>();
    const usedKeys = new Set<string>();
    for (const item of items) {
        if (item.disabled || !item.preferredKey) continue;
        const key = item.preferredKey.toLowerCase();
        if (usedKeys.has(key)) continue;
        const index = findLetterIndex(item.label, key);
        if (index === -1) continue;
        usedKeys.add(key);
        assignments.set(item.id, { key, index });
    }
    for (const item of items) {
        if (item.disabled || assignments.has(item.id)) continue;
        let matched: MenuHotkeyAssignment | null = null;
        for (let index = 0; index < item.label.length; index += 1) {
            const char = item.label[index];
            if (!MENU_HOTKEY_LETTER_PATTERN.test(char) || !isWordInitial(item.label, index)) continue;
            const key = char.toLowerCase();
            if (usedKeys.has(key)) continue;
            matched = { key, index };
            break;
        }
        if (!matched) {
            for (let index = 0; index < item.label.length; index += 1) {
                const char = item.label[index];
                if (!MENU_HOTKEY_LETTER_PATTERN.test(char)) continue;
                const key = char.toLowerCase();
                if (usedKeys.has(key)) continue;
                matched = { key, index };
                break;
            }
        }
        if (matched) {
            usedKeys.add(matched.key);
            assignments.set(item.id, matched);
        }
    }
    return assignments;
};

const renderMenuLabel = (label: string, hotkeyIndex: number | null): ReactNode => {
    if (hotkeyIndex === null || hotkeyIndex < 0 || hotkeyIndex >= label.length) {
        return label;
    }
    return (
        <>
            {label.slice(0, hotkeyIndex)}
            <span className="underline decoration-current underline-offset-2">{label[hotkeyIndex]}</span>
            {label.slice(hotkeyIndex + 1)}
        </>
    );
};

const DATE_PANEL_FOCUS_RELEASE_CHECK = 'v1.4.1/menu-date-focus';

const describeFocusTarget = (target: EventTarget | null) => (
    target instanceof HTMLElement
        ? [target.tagName.toLowerCase(), target.getAttribute('role'), target.closest('[data-task-id]') ? 'in-task-row' : null]
            .filter(Boolean)
            .join(':')
        : 'none'
);

const focusPanelControl = (panel: HTMLElement | null) => {
    const control = panel?.querySelector<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    control?.focus({ preventScroll: true });
    return control;
};

export function TaskQuickActionMenu({
    task,
    x,
    y,
    openedByKeyboard = false,
    t,
    dateFormatSetting,
    nativeDateInputLocale,
    contextOptions,
    contextSuggestions = contextOptions,
    areas,
    projects,
    sections = [],
    readOnly,
    prioritiesEnabled,
    timeEstimatesEnabled = false,
    focusAction,
    onClose,
    onRename,
    onPromoteToProject,
    onEditField,
    onSetCompletedAt,
    onDuplicate,
    onDelete,
    onStatusChange,
    onCreateArea,
    onCreateProject,
    onUpdateTask,
    checklistMove,
    extraActions = [],
}: TaskQuickActionMenuProps) {
    const menuRef = useRef<HTMLDivElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const panelFocusPendingRef = useRef(false);
    const panelFocusedAtRef = useRef(0);
    const hoverTimerRef = useRef<number | null>(null);
    const panelOpenedByHoverRef = useRef(false);
    const initialLayoutScrollSettledRef = useRef(false);
    const startButtonRef = useRef<HTMLButtonElement | null>(null);
    const dueButtonRef = useRef<HTMLButtonElement | null>(null);
    const reviewButtonRef = useRef<HTMLButtonElement | null>(null);
    const destinationButtonRef = useRef<HTMLButtonElement | null>(null);
    const contextsButtonRef = useRef<HTMLButtonElement | null>(null);
    const priorityButtonRef = useRef<HTMLButtonElement | null>(null);
    const checklistButtonRef = useRef<HTMLButtonElement | null>(null);
    const copyButtonRef = useRef<HTMLButtonElement | null>(null);
    const [checklistQuery, setChecklistQuery] = useState('');
    const [showHotkeys, setShowHotkeys] = useState(openedByKeyboard);
    const [activePanel, setActivePanel] = useState<QuickPanelId>(null);
    const [panelPosition, setPanelPosition] = useState<{ left: number; top: number } | null>(null);
    const [menuSize, setMenuSize] = useState({ width: MENU_WIDTH_PX, height: 1 });
    const initialStartDraft = splitDateTime(task.startTime);
    const initialDueDraft = splitDateTime(task.dueDate);
    const initialReviewDraft = splitDateTime(task.reviewAt);
    const initialDestinationDraft: TaskMoveDestination = task.projectId
        ? { kind: 'project', id: task.projectId }
        : task.areaId
            ? { kind: 'area', id: task.areaId }
            : { kind: 'none' };
    const initialSectionDraft = task.projectId ? task.sectionId || '' : '';
    const initialContextsDraft = formatTaskTokenInput(task.contexts ?? []);
    const [startDateDraft, setStartDateDraft] = useState(initialStartDraft.date);
    const [isTimeRefused, setIsTimeRefused] = useState(false);
    const [hasUnsavedDate, setHasUnsavedDate] = useState(false);
    const [startTimeDraft, setStartTimeDraft] = useState(initialStartDraft.time);
    const [dueDateDraft, setDueDateDraft] = useState(initialDueDraft.date);
    const [dueTimeDraft, setDueTimeDraft] = useState(initialDueDraft.time);
    const [reviewDateDraft, setReviewDateDraft] = useState(initialReviewDraft.date);
    const [reviewTimeDraft, setReviewTimeDraft] = useState(initialReviewDraft.time);
    const [destinationDraft, setDestinationDraft] = useState<TaskMoveDestination>(initialDestinationDraft);
    const [sectionDraft, setSectionDraft] = useState(initialSectionDraft);
    const [contextsDraft, setContextsDraft] = useState(initialContextsDraft);

    const contextsBaseRef = useRef(task);
    const [savingPanel, setSavingPanel] = useState<Exclude<QuickPanelId, null> | null>(null);
    const startLabel = tFallback(t, 'taskEdit.startDateLabel', 'Start Date');
    const dueLabel = tFallback(t, 'taskEdit.dueDateLabel', 'Due Date');
    const reviewLabel = tFallback(t, 'taskEdit.reviewDateLabel', 'Review Date');
    const copyMenuLabel = tFallback(t, 'task.copyMenu', 'Copy…');
    const copyTitleLabel = tFallback(t, 'task.copyTitle', 'Copy title');
    const copyDescriptionLabel = tFallback(t, 'task.copyDescription', 'Copy description');
    const copyDetailsLabel = tFallback(t, 'task.copyDetails', 'Copy task details');
    const copyLinkLabel = tFallback(t, 'task.copyTaskLink', 'Copy Mindwtr link');
    const copyIdLabel = tFallback(t, 'task.copyTaskId', 'Copy task ID');
    const moveToNextLabel = t('waiting.moveToNext');
    const moveToLabel = t('task.moveTo');
    const destinationLabel = t('task.destination');
    const projectsLabel = tFallback(t, 'projects.title', 'Projects');
    const areasLabel = tFallback(t, 'areas.manage', 'Areas');
    const sectionLabel = tFallback(t, 'taskEdit.sectionLabel', 'Section');
    const contextsLabel = tFallback(t, 'taskEdit.contextsLabel', 'Contexts');
    const priorityLabel = tFallback(t, 'taskEdit.priorityLabel', 'Priority');
    const clearPriorityLabel = tFallback(t, 'common.clear', 'Clear');
    const priorityChoices: Array<{ value: TaskPriority | ''; label: string }> = [
        { value: '', label: clearPriorityLabel },
        { value: 'low', label: tFallback(t, 'priority.low', 'Low') },
        { value: 'medium', label: tFallback(t, 'priority.medium', 'Medium') },
        { value: 'high', label: tFallback(t, 'priority.high', 'High') },
        { value: 'urgent', label: tFallback(t, 'priority.urgent', 'Urgent') },
    ];
    const createProjectLabel = tFallback(t, 'projects.new', 'New project');
    const renameLabel = tFallback(t, 'task.renameTitle', 'Rename task');
    const duplicateLabel = tFallback(t, 'projects.duplicate', 'Duplicate');
    const deleteLabel = tFallback(t, 'common.delete', 'Delete');
    const tagsLabel = `${tFallback(t, 'taskEdit.tagsLabel', 'Tags')}…`;
    const timeEstimateLabel = `${tFallback(t, 'taskEdit.timeEstimateLabel', 'Time Estimate')}…`;
    const recurrenceLabel = `${tFallback(t, 'taskEdit.recurrenceLabel', 'Recurrence')}…`;
    const remindersLabel = `${tFallback(t, 'taskEdit.remindersLabel', 'Reminders')}…`;
    const descriptionLabel = `${tFallback(t, 'taskEdit.descriptionLabel', 'Description')}…`;
    const createProjectFromTaskLabel = tFallback(t, 'task.createProjectFromTask', 'Create project from task');
    const completionTimeLabel = `${tFallback(t, 'task.completedAtPromptTitle', 'Completion time')}…`;
    const isReferenceTask = task.status === 'reference';
    const checklistLabel = tFallback(t, 'task.addChecklistItem', 'Add checklist item…');
    const editFieldItems: Array<{ field: TaskQuickEditField; label: string; icon: ReactNode; hotkey: string }> = !readOnly && onEditField
        ? [
            { field: 'tags' as const, label: tagsLabel, icon: <Hash className="h-4 w-4" />, hotkey: 'g' },
            ...(!isReferenceTask && timeEstimatesEnabled
                ? [{ field: 'timeEstimate' as const, label: timeEstimateLabel, icon: <Timer className="h-4 w-4" />, hotkey: 'i' }]
                : []),
            ...(!isReferenceTask
                ? [{ field: 'recurrence' as const, label: recurrenceLabel, icon: <Repeat className="h-4 w-4" />, hotkey: 'y' }]
                : []),
            ...(!isReferenceTask && (task.dueDate || hasTimeComponent(task.startTime))
                ? [{ field: 'reminders' as const, label: remindersLabel, icon: <Bell className="h-4 w-4" />, hotkey: 'b' }]
                : []),
            { field: 'description' as const, label: descriptionLabel, icon: <FileText className="h-4 w-4" />, hotkey: 'h' },
            { field: 'checklist' as const, label: checklistLabel, icon: <ListPlus className="h-4 w-4" />, hotkey: 'q' },
        ]
        : [];
    const canPromoteToProject = !readOnly && Boolean(onPromoteToProject);
    const markReviewedLabel = tFallback(t, 'review.markReviewed', 'Mark reviewed');
    const advanceReviewLabel = tFallback(t, 'review.advanceWeek', 'Review in 1 week');
    const saveLabel = tFallback(t, 'common.save', 'Save');
    const cancelLabel = tFallback(t, 'common.cancel', 'Cancel');
    const moreOptionsLabel = tFallback(t, 'taskEdit.moreOptions', 'More options');
    const searchDestinationLabel = tFallback(t, 'common.search', 'Search');
    const searchSectionsLabel = tFallback(t, 'sections.search', 'Search sections');
    const noSectionLabel = tFallback(t, 'taskEdit.noSectionOption', 'No Section');
    const createSectionLabel = tFallback(t, 'projects.addSection', 'Add section');
    const noMatchesLabel = tFallback(t, 'common.noMatches', 'No matches');
    const addToChecklistLabel = tFallback(t, 'task.addToChecklist', 'Add to checklist…');
    const checklistTargets = activePanel === 'checklist' && checklistMove
        ? getChecklistMoveTargets(checklistMove.tasks, task.id, checklistQuery)
        : [];
    const chooseChecklistTarget = (targetId: string) => {
        checklistMove?.onSelect(targetId);
        onClose();
    };
    const createAreaLabel = tFallback(t, 'areas.new', 'New area');
    const canMarkReviewed = isDueForReview(task.reviewAt);

    const normalizedInitialContexts = parseTokenInput(initialContextsDraft);
    const normalizedDraftContexts = Array.from(new Set(
        parseTokenInput(contextsDraft)
            .map((token) => normalizeBulkTaskTokenInput(token, 'contexts'))
            .filter(Boolean)
    ));
    const startDraftChanged = startDateDraft !== initialStartDraft.date || startTimeDraft !== initialStartDraft.time;
    const dueDraftChanged = dueDateDraft !== initialDueDraft.date || dueTimeDraft !== initialDueDraft.time;
    const reviewDraftChanged = reviewDateDraft !== initialReviewDraft.date || reviewTimeDraft !== initialReviewDraft.time;
    const destinationDraftChanged = destinationDraft.kind !== initialDestinationDraft.kind
        || (destinationDraft.kind !== 'none'
            && initialDestinationDraft.kind !== 'none'
            && destinationDraft.id !== initialDestinationDraft.id);
    const sectionDraftChanged = sectionDraft !== initialSectionDraft;
    const contextsDraftChanged = normalizedDraftContexts.join('\u0000') !== normalizedInitialContexts.join('\u0000');
    const hasDraftChanges = activePanel === 'startTime' ? startDraftChanged
        : activePanel === 'dueDate' ? dueDraftChanged
            : activePanel === 'reviewAt' ? reviewDraftChanged
                : activePanel === 'destination' ? destinationDraftChanged || sectionDraftChanged
                    : activePanel === 'contexts' && contextsDraftChanged;
    const cancelHoverOpen = useCallback(() => {
        if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
    }, []);

    useEffect(() => cancelHoverOpen, [activePanel, cancelHoverOpen, hasDraftChanges, savingPanel, task, readOnly, prioritiesEnabled]);

    useEffect(() => {
        const nextStartDraft = splitDateTime(task.startTime);
        const nextDueDraft = splitDateTime(task.dueDate);
        const nextReviewDraft = splitDateTime(task.reviewAt);
        setStartDateDraft(nextStartDraft.date);
        setStartTimeDraft(nextStartDraft.time);
        setDueDateDraft(nextDueDraft.date);
        setDueTimeDraft(nextDueDraft.time);
        setReviewDateDraft(nextReviewDraft.date);
        setReviewTimeDraft(nextReviewDraft.time);
        setDestinationDraft(task.projectId
            ? { kind: 'project', id: task.projectId }
            : task.areaId
                ? { kind: 'area', id: task.areaId }
                : { kind: 'none' });
        setSectionDraft(task.projectId ? task.sectionId || '' : '');
        setContextsDraft(formatTaskTokenInput(task.contexts ?? []));
        contextsBaseRef.current = task;
    }, [task.areaId, task.contexts, task.dueDate, task.id, task.projectId, task.reviewAt, task.startTime]);


    useEffect(() => {
        if (openedByKeyboard) setShowHotkeys(true);
    }, [openedByKeyboard]);

    useEffect(() => {
        menuRef.current?.focus();
    }, []);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            initialLayoutScrollSettledRef.current = true;
        }, 120);
        return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
        const isInsideMenuSurface = (event: Event) => event.composedPath().some((target) => {
            if (!(target instanceof Node)) return false;
            if (
                menuRef.current?.contains(target)
                || panelRef.current?.contains(target)
            ) return true;
            const targetElement = target instanceof Element ? target : target.parentElement;
            return Boolean(targetElement?.closest('[data-selector-dropdown="true"]'));
        });
        const handlePointer = (event: Event) => {
            if (isInsideMenuSurface(event)) return;


            if (event.type === 'mousedown') suppressDismissClick();
            onClose({ restoreFocus: false });
        };
        const handleScrollOrResize = (event: Event) => {
            if (event.type === 'scroll') {
                if (!initialLayoutScrollSettledRef.current) return;


                if (isInsideMenuSurface(event)) return;
            }
            onClose({ restoreFocus: false });
        };
        const getMenuItems = (root: HTMLElement | null) => Array.from(
            root?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
        );
        const moveMenuFocus = (root: HTMLElement | null, delta: number) => {
            const items = getMenuItems(root);
            if (items.length === 0) return;
            const currentIndex = items.findIndex((item) => item === document.activeElement);
            const nextIndex = currentIndex < 0
                ? (delta > 0 ? 0 : items.length - 1)
                : (currentIndex + delta + items.length) % items.length;
            items[nextIndex]?.focus();
        };
        const getPanelAnchor = (panelId: Exclude<QuickPanelId, null>) => (
            panelId === 'startTime'
                ? startButtonRef.current
                : panelId === 'dueDate'
                    ? dueButtonRef.current
                    : panelId === 'reviewAt'
                        ? reviewButtonRef.current
                        : panelId === 'destination'
                            ? destinationButtonRef.current
                            : panelId === 'priority'
                                ? priorityButtonRef.current
                                : panelId === 'checklist'
                                    ? checklistButtonRef.current
                                    : panelId === 'copy'
                                        ? copyButtonRef.current
                                        : contextsButtonRef.current
        );
        const closeActivePanel = () => {
            if (!activePanel) return;
            const anchor = getPanelAnchor(activePanel);
            setActivePanel(null);
            anchor?.focus();
        };


        const handleKeyDown = (event: KeyboardEvent) => {
            if (isImeComposing(event)) return;
            cancelHoverOpen();
            const target = event.target instanceof Node ? event.target : null;
            const inSelectorDropdown = Boolean(
                target instanceof Element && target.closest('[data-selector-dropdown="true"]'),
            );
            if (event.key === 'Escape') {


                if (inSelectorDropdown) return;
                event.preventDefault();
                event.stopPropagation();
                if (activePanel) {
                    closeActivePanel();
                    return;
                }
                onClose();
                return;
            }
            const inCopySubmenu = activePanel === 'copy' && Boolean(target && panelRef.current?.contains(target));
            const inPanelSurface = inSelectorDropdown
                || (!inCopySubmenu && Boolean(target && panelRef.current?.contains(target)));


            if (inPanelSurface) return;
            const surface = inCopySubmenu ? panelRef.current : menuRef.current;

            switch (event.key) {
                case 'ArrowDown':
                    setShowHotkeys(true);
                    moveMenuFocus(surface, 1);
                    break;
                case 'ArrowUp':
                    setShowHotkeys(true);
                    moveMenuFocus(surface, -1);
                    break;
                case 'Home':
                    setShowHotkeys(true);
                    getMenuItems(surface)[0]?.focus();
                    break;
                case 'End': {
                    setShowHotkeys(true);
                    const items = getMenuItems(surface);
                    items[items.length - 1]?.focus();
                    break;
                }
                case 'ArrowRight': {
                    const active = document.activeElement;
                    if (
                        active instanceof HTMLElement
                        && surface?.contains(active)
                        && active.getAttribute('aria-haspopup') === 'dialog'
                    ) {
                        setShowHotkeys(true);
                        if (active.getAttribute('aria-expanded') === 'true') {
                            focusPanelControl(panelRef.current);
                        } else {
                            active.click();
                        }
                        break;
                    }
                    return;
                }
                case 'ArrowLeft':
                    if (!activePanel) return;
                    setShowHotkeys(true);
                    closeActivePanel();
                    break;
                default: {
                    if (
                        event.ctrlKey
                        || event.metaKey
                        || event.altKey
                        || event.key.length !== 1
                        || !/\S/.test(event.key)
                    ) {
                        return;
                    }
                    const pressedKey = event.key.toLowerCase();
                    const matchingItem = getMenuItems(surface).find(
                        (item) => item.dataset.hotkey === pressedKey,
                    );
                    if (!matchingItem) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setShowHotkeys(true);
                    matchingItem.focus();
                    matchingItem.click();
                    return;
                }
            }
            event.preventDefault();
            event.stopPropagation();
        };
        window.addEventListener('mousedown', handlePointer);
        window.addEventListener('scroll', handleScrollOrResize, true);
        window.addEventListener('resize', handleScrollOrResize);
        window.addEventListener('contextmenu', handlePointer);
        window.addEventListener('keydown', handleKeyDown, true);
        return () => {
            window.removeEventListener('mousedown', handlePointer);
            window.removeEventListener('scroll', handleScrollOrResize, true);
            window.removeEventListener('resize', handleScrollOrResize);
            window.removeEventListener('contextmenu', handlePointer);
            window.removeEventListener('keydown', handleKeyDown, true);
        };
    }, [activePanel, cancelHoverOpen, onClose]);

    const menuPosition = {
        left: clamp(
            x,
            VIEWPORT_MARGIN_PX,
            window.innerWidth - menuSize.width - VIEWPORT_MARGIN_PX,
        ),
        top: clamp(
            y,
            VIEWPORT_MARGIN_PX,
            window.innerHeight - menuSize.height - VIEWPORT_MARGIN_PX,
        ),
    };

    useLayoutEffect(() => {
        const menu = menuRef.current;
        if (!menu) return;
        const rect = menu.getBoundingClientRect();
        const nextSize = {
            width: Math.ceil(rect.width) || MENU_WIDTH_PX,
            height: Math.ceil(rect.height) || 1,
        };
        setMenuSize((current) => (
            current.width === nextSize.width && current.height === nextSize.height
                ? current
                : nextSize
        ));
    }, [readOnly]);

    useLayoutEffect(() => {
        if (!activePanel) {
            setPanelPosition(null);
            return;
        }
        const anchor = activePanel === 'startTime'
            ? startButtonRef.current
            : activePanel === 'dueDate'
                ? dueButtonRef.current
                : activePanel === 'reviewAt'
                    ? reviewButtonRef.current
                    : activePanel === 'destination'
                        ? destinationButtonRef.current
                        : activePanel === 'priority'
                            ? priorityButtonRef.current
                            : activePanel === 'checklist'
                                ? checklistButtonRef.current
                                : activePanel === 'copy'
                                    ? copyButtonRef.current
                                    : contextsButtonRef.current;
        const updatePosition = () => {
            const position = getPanelPosition(menuRef.current, anchor, panelRef.current);
            if (!position) return;
            setPanelPosition((current) => (
                current && current.left === position.left && current.top === position.top
                    ? current
                    : position
            ));
        };
        updatePosition();
        if (panelFocusPendingRef.current) {
            panelFocusPendingRef.current = false;
            focusPanelControl(panelRef.current);
            if (isDateEditorPanel(activePanel)) {
                panelFocusedAtRef.current = Date.now();
                void logInfo('Task menu date panel opened', {
                    scope: 'task-menu',
                    force: true,
                    extra: {
                        releaseCheck: DATE_PANEL_FOCUS_RELEASE_CHECK,
                        panel: activePanel,
                        focusLanded: Boolean(panelRef.current?.contains(document.activeElement)),
                    },
                });
            }
        }
        if (typeof ResizeObserver === 'undefined' || !panelRef.current) return;
        const observer = new ResizeObserver(updatePosition);
        observer.observe(panelRef.current);
        return () => observer.disconnect();
    }, [activePanel, menuPosition.left, menuPosition.top]);

    if (typeof document === 'undefined') return null;

    const openPanel = (panelId: Exclude<QuickPanelId, null>, fromHover = false) => {
        cancelHoverOpen();
        if (fromHover && (
            hasDraftChanges || savingPanel
            || (activePanel !== 'copy' && panelRef.current?.contains(document.activeElement))
            || document.activeElement?.closest('[data-selector-dropdown="true"]')
        )) return;
        if (panelId === activePanel) {
            if (fromHover) return;

            if (panelOpenedByHoverRef.current) {
                panelOpenedByHoverRef.current = false;
                focusPanelControl(panelRef.current);
                return;
            }
            setPanelPosition(null);
            setActivePanel(null);
            return;
        }
        panelOpenedByHoverRef.current = fromHover;
        panelFocusPendingRef.current = !fromHover;
        setPanelPosition(null);
        if (panelId === 'startTime') {
            const nextStartDraft = splitDateTime(task.startTime);
            setStartDateDraft(nextStartDraft.date);
            setStartTimeDraft(nextStartDraft.time);
        } else if (panelId === 'dueDate') {
            const nextDueDraft = splitDateTime(task.dueDate);
            setDueDateDraft(nextDueDraft.date);
            setDueTimeDraft(nextDueDraft.time);
        } else if (panelId === 'reviewAt') {
            const nextReviewDraft = splitDateTime(task.reviewAt);
            setReviewDateDraft(nextReviewDraft.date);
            setReviewTimeDraft(nextReviewDraft.time);
        } else if (panelId === 'destination') {
            setDestinationDraft(task.projectId
                ? { kind: 'project', id: task.projectId }
                : task.areaId
                    ? { kind: 'area', id: task.areaId }
                    : { kind: 'none' });
            setSectionDraft(task.projectId ? task.sectionId || '' : '');
        } else if (panelId === 'checklist') {
            setChecklistQuery('');
        } else if (panelId === 'contexts') {
            setContextsDraft(formatTaskTokenInput(task.contexts ?? []));
            contextsBaseRef.current = task;
        }
        setActivePanel(panelId);
    };

    const saveDatePanel = (save: () => Promise<void>) => {
        if (!refuseWrongTime(panelRef.current)) void save();
    };

    const handleStartDateSave = async (
        dateDraft = startDateDraft,
        timeDraft = startTimeDraft,
    ) => {
        setSavingPanel('startTime');
        try {
            const normalizedDate = normalizeDateInputValue(dateDraft);
            const nextStartTime = normalizedDate ? joinDateTime(normalizedDate, timeDraft) : undefined;
            const result = await onUpdateTask({ startTime: nextStartTime });
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task start date');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task start date from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleDueDateSave = async (
        dateDraft = dueDateDraft,
        timeDraft = dueTimeDraft,
    ) => {
        setSavingPanel('dueDate');
        try {
            const normalizedDate = normalizeDateInputValue(dateDraft);
            const nextDueDate = normalizedDate ? joinDateTime(normalizedDate, timeDraft) : undefined;
            const result = await onUpdateTask({ dueDate: nextDueDate });
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task due date');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task due date from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleReviewDateSave = async (
        dateDraft = reviewDateDraft,
        timeDraft = reviewTimeDraft,
    ) => {
        setSavingPanel('reviewAt');
        try {
            const normalizedDate = normalizeDateInputValue(dateDraft);
            const nextReviewAt = normalizedDate ? joinDateTime(normalizedDate, timeDraft) : undefined;
            const result = await onUpdateTask({ reviewAt: nextReviewAt });
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task review date');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task review date from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleMarkReviewed = async () => {
        setSavingPanel('reviewAt');
        try {
            const result = await onUpdateTask({ reviewAt: undefined });
            if (!result.success) {
                throw new Error(result.error || 'Failed to mark task reviewed');
            }
            onClose();
        } catch (error) {
            reportError('Failed to mark task reviewed from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleAdvanceReview = async () => {
        setSavingPanel('reviewAt');
        try {
            const result = await onUpdateTask({ reviewAt: getAdvancedReviewDate(task.reviewAt) });
            if (!result.success) {
                throw new Error(result.error || 'Failed to advance task review date');
            }
            onClose();
        } catch (error) {
            reportError('Failed to advance task review date from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleDestinationSave = async () => {
        setSavingPanel('destination');
        try {
            const result = await onUpdateTask(buildTaskMovePatch(
                destinationDraft,
                destinationDraft.kind === 'project'
                    ? { projectId: destinationDraft.id, sectionId: sectionDraft || undefined }
                    : undefined,
            ));
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task destination');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task destination from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handleContextsSave = async () => {
        setSavingPanel('contexts');
        try {

            const result = await onUpdateTask({ contexts: normalizedDraftContexts }, contextsBaseRef.current);
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task contexts');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task contexts from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };

    const handlePrioritySave = async (nextPriority: TaskPriority | '') => {
        setSavingPanel('priority');
        try {
            const result = await onUpdateTask({ priority: nextPriority || undefined });
            if (!result.success) {
                throw new Error(result.error || 'Failed to update task priority');
            }
            onClose();
        } catch (error) {
            reportError('Failed to update task priority from quick actions', error);
        } finally {
            setSavingPanel(null);
        }
    };


    const moveDatePanelTabFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        const controls = Array.from(
            panelRef.current?.querySelectorAll<HTMLElement>('input, button, select, textarea, [tabindex]') ?? [],
        ).filter((control) => control.tabIndex >= 0 && !control.matches(':disabled'));
        if (controls.length === 0) return;
        event.preventDefault();
        const index = controls.indexOf(document.activeElement as HTMLElement);
        const step = event.shiftKey ? -1 : 1;
        const nextIndex = index < 0
            ? (event.shiftKey ? controls.length - 1 : 0)
            : (index + step + controls.length) % controls.length;
        controls[nextIndex].focus();
    };

    const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key === 'Tab' && isDateEditorPanel(activePanel)) {
            moveDatePanelTabFocus(event);
            return;
        }
        if (event.key !== 'Enter' || event.defaultPrevented || isImeComposing(event) || !activePanel) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target?.closest('button, [data-selector-dropdown="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (savingPanel || refuseWrongTime(panelRef.current)) return;
        if (activePanel === 'startTime') {
            if (startDraftChanged) void handleStartDateSave();
            else onClose();
        } else if (activePanel === 'dueDate') {
            if (dueDraftChanged) void handleDueDateSave();
            else onClose();
        } else if (activePanel === 'reviewAt') {
            if (reviewDraftChanged) void handleReviewDateSave();
            else onClose();
        } else if (activePanel === 'destination') {
            if (destinationDraftChanged || sectionDraftChanged) void handleDestinationSave();
            else onClose();
        } else if (activePanel === 'checklist') {
            if (checklistTargets[0]) chooseChecklistTarget(checklistTargets[0].id);
        } else if (contextsDraftChanged) {
            void handleContextsSave();
        } else {
            onClose();
        }
    };

    const mainHotkeySpecs: MenuHotkeySpec[] = [];
    if (!readOnly && focusAction) {
        mainHotkeySpecs.push({ id: 'focus', label: focusAction.label, preferredKey: 'f', disabled: !focusAction.canToggle });
    }
    if (!readOnly && onRename) {
        mainHotkeySpecs.push({ id: 'rename', label: renameLabel, preferredKey: 'r' });
    }
    if (!readOnly) {
        mainHotkeySpecs.push({ id: 'startTime', label: `${startLabel}…`, preferredKey: 's' });
        mainHotkeySpecs.push({ id: 'dueDate', label: `${dueLabel}…`, preferredKey: 'd' });
        mainHotkeySpecs.push({ id: 'reviewAt', label: `${reviewLabel}…`, preferredKey: 'v' });
        if (canMarkReviewed) {
            mainHotkeySpecs.push({ id: 'markReviewed', label: markReviewedLabel, preferredKey: 'k' });
            mainHotkeySpecs.push({ id: 'advanceReview', label: advanceReviewLabel, preferredKey: 'w' });
        }
        mainHotkeySpecs.push({ id: 'destination', label: moveToLabel, preferredKey: 'm' });
        mainHotkeySpecs.push({ id: 'contexts', label: `${contextsLabel}…`, preferredKey: 'x' });
        if (prioritiesEnabled) {
            mainHotkeySpecs.push({ id: 'priority', label: `${priorityLabel}…`, preferredKey: 'p' });
        }
        if (checklistMove) {
            mainHotkeySpecs.push({ id: 'checklist', label: addToChecklistLabel, preferredKey: 'a' });
        }
    }
    mainHotkeySpecs.push({ id: 'copy', label: copyMenuLabel, preferredKey: 'c' });
    mainHotkeySpecs.push({ id: 'duplicate', label: duplicateLabel, preferredKey: 'u' });
    if (task.status === 'done') {
        mainHotkeySpecs.push({ id: 'moveToNext', label: moveToNextLabel, preferredKey: 'n' });
    }
    for (const action of extraActions) {
        mainHotkeySpecs.push({ id: `extra:${action.id}`, label: action.label });
    }
    mainHotkeySpecs.push({ id: 'delete', label: deleteLabel, preferredKey: 'e' });
    const existingHotkeys = assignMenuHotkeys(mainHotkeySpecs);
    const addedHotkeySpecs: MenuHotkeySpec[] = [
        ...editFieldItems.map((item) => ({
            id: `edit:${item.field}`,
            label: item.label,
            preferredKey: item.hotkey,
        })),
        ...(canPromoteToProject ? [{ id: 'promoteToProject', label: createProjectFromTaskLabel, preferredKey: 'j' }] : []),
        ...(onSetCompletedAt ? [{ id: 'completedAt', label: completionTimeLabel, preferredKey: 'l' }] : []),
    ];
    const mainHotkeys = new Map([
        ...existingHotkeys,
        ...assignFixedMenuHotkeys(addedHotkeySpecs, Array.from(existingHotkeys.values(), (assignment) => assignment.key)),
    ]);

    const copyHotkeySpecs: MenuHotkeySpec[] = [
        { id: 'copy-title', label: copyTitleLabel, preferredKey: 't' },
        ...(task.description?.trim() ? [{ id: 'copy-description', label: copyDescriptionLabel, preferredKey: 'd' }] : []),
        { id: 'copy-details', label: copyDetailsLabel, preferredKey: 'e' },
        { id: 'copy-link', label: copyLinkLabel, preferredKey: 'l' },
        { id: 'copy-id', label: copyIdLabel, preferredKey: 'i' },
    ];
    const copyHotkeys = assignMenuHotkeys(copyHotkeySpecs);

    const renderMenuAction = ({
        key,
        ref,
        icon,
        label,
        hotkey,
        active = false,
        onClick,
        showChevron = false,
        disabled = false,
        title,
        hoverPanel,
    }: {
        key?: string;
        ref?: RefObject<HTMLButtonElement | null>;
        icon?: ReactNode;
        label: string;
        hotkey?: MenuHotkeyAssignment;
        active?: boolean;
        onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
        showChevron?: boolean;
        disabled?: boolean;
        title?: string;
        hoverPanel?: Exclude<QuickPanelId, null>;
    }) => (
        <button
            key={key}
            ref={ref}
            type="button"
            role="menuitem"
            aria-label={label}
            aria-haspopup={showChevron ? 'dialog' : undefined}
            aria-expanded={showChevron ? active : undefined}
            data-hotkey={disabled ? undefined : hotkey?.key}
            disabled={disabled}
            title={title}
            onClick={onClick}
            onPointerEnter={(event) => {
                if (!hoverPanel || disabled || event.pointerType !== 'mouse') return;
                cancelHoverOpen();
                hoverTimerRef.current = window.setTimeout(() => openPanel(hoverPanel, true), HOVER_OPEN_DELAY_MS);
            }}
            onPointerLeave={cancelHoverOpen}
            onPointerDown={cancelHoverOpen}
            className={cn(


                'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors focus:outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-primary/40',
                disabled
                    ? 'cursor-not-allowed text-muted-foreground/50'
                    : active
                        ? 'bg-muted text-foreground'
                        : 'text-foreground hover:bg-muted',
            )}
        >
            <span className={cn(
                'flex h-4 w-4 shrink-0 items-center justify-center',
                disabled ? 'text-muted-foreground/50' : 'text-muted-foreground',
            )}>{icon}</span>
            <span className="flex-1 truncate">
                {renderMenuLabel(label, showHotkeys && !disabled ? (hotkey?.index ?? null) : null)}
            </span>
            {showHotkeys && !disabled && hotkey?.index === -1 ? (
                <kbd className="shrink-0 font-sans text-xs text-muted-foreground">{hotkey.key.toUpperCase()}</kbd>
            ) : null}
            {showChevron ? <ChevronRight className="h-4 w-4 text-muted-foreground" /> : null}
        </button>
    );

    return createPortal(
        <>
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label={moreOptionsLabel}
                    tabIndex={-1}
                    className="fixed z-50 w-56 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl focus:outline-none"
                    style={{ top: menuPosition.top, left: menuPosition.left }}
                    onContextMenu={(event) => event.preventDefault()}
                >
                {!readOnly && focusAction && renderMenuAction({
                    icon: (
                        <FocusStarIcon
                            className={cn(
                                'h-4 w-4',
                                focusAction.isFocused && 'text-warning',
                            )}
                            filled={focusAction.isFocused}
                        />
                    ),
                    label: focusAction.label,
                    hotkey: mainHotkeys.get('focus'),
                    title: focusAction.title,
                    disabled: !focusAction.canToggle,
                    onClick: () => {
                        if (!focusAction.canToggle) return;
                        focusAction.onToggle();
                        onClose();
                    },
                })}
                {!readOnly && focusAction ? <div className="my-1 h-px bg-border/70" role="separator" /> : null}
                {!readOnly && onRename && renderMenuAction({
                    icon: <Pencil className="h-4 w-4" />,
                    label: renameLabel,
                    hotkey: mainHotkeys.get('rename'),
                    onClick: () => {
                        onRename();
                        onClose();
                    },
                })}
                {!readOnly && renderMenuAction({
                    ref: startButtonRef,
                    icon: <Calendar className="h-4 w-4" />,
                    label: `${startLabel}…`,
                    hotkey: mainHotkeys.get('startTime'),
                    active: activePanel === 'startTime',
                    onClick: () => openPanel('startTime'),
                    hoverPanel: 'startTime',
                    showChevron: true,
                })}
                {!readOnly && renderMenuAction({
                    ref: dueButtonRef,
                    icon: <Calendar className="h-4 w-4" />,
                    label: `${dueLabel}…`,
                    hotkey: mainHotkeys.get('dueDate'),
                    active: activePanel === 'dueDate',
                    onClick: () => openPanel('dueDate'),
                    hoverPanel: 'dueDate',
                    showChevron: true,
                })}
                {!readOnly && renderMenuAction({
                    ref: reviewButtonRef,
                    icon: <CalendarClock className="h-4 w-4" />,
                    label: `${reviewLabel}…`,
                    hotkey: mainHotkeys.get('reviewAt'),
                    active: activePanel === 'reviewAt',
                    onClick: () => openPanel('reviewAt'),
                    hoverPanel: 'reviewAt',
                    showChevron: true,
                })}
                {!readOnly && canMarkReviewed && renderMenuAction({
                    icon: <CalendarClock className="h-4 w-4" />,
                    label: markReviewedLabel,
                    hotkey: mainHotkeys.get('markReviewed'),
                    onClick: () => { void handleMarkReviewed(); },
                })}
                {!readOnly && canMarkReviewed && renderMenuAction({
                    icon: <CalendarClock className="h-4 w-4" />,
                    label: advanceReviewLabel,
                    hotkey: mainHotkeys.get('advanceReview'),
                    onClick: () => { void handleAdvanceReview(); },
                })}
                {!readOnly && renderMenuAction({
                    ref: destinationButtonRef,
                    icon: <Folder className="h-4 w-4" />,
                    label: moveToLabel,
                    hotkey: mainHotkeys.get('destination'),
                    active: activePanel === 'destination',
                    onClick: () => openPanel('destination'),
                    hoverPanel: 'destination',
                    showChevron: true,
                })}
                {!readOnly && renderMenuAction({
                    ref: contextsButtonRef,
                    icon: <Tag className="h-4 w-4" />,
                    label: `${contextsLabel}…`,
                    hotkey: mainHotkeys.get('contexts'),
                    active: activePanel === 'contexts',
                    onClick: () => openPanel('contexts'),
                    hoverPanel: 'contexts',
                    showChevron: true,
                })}
                {!readOnly && prioritiesEnabled && renderMenuAction({
                    ref: priorityButtonRef,
                    icon: <Flag className="h-4 w-4" />,
                    label: `${priorityLabel}…`,
                    hotkey: mainHotkeys.get('priority'),
                    active: activePanel === 'priority',
                    onClick: () => openPanel('priority'),
                    hoverPanel: 'priority',
                    showChevron: true,
                })}
                {!readOnly && checklistMove && renderMenuAction({
                    ref: checklistButtonRef,
                    icon: <ListChecks className="h-4 w-4" />,
                    label: addToChecklistLabel,
                    hotkey: mainHotkeys.get('checklist'),
                    active: activePanel === 'checklist',
                    onClick: () => openPanel('checklist'),
                    hoverPanel: 'checklist',
                    showChevron: true,
                })}
                {editFieldItems.map((item) => renderMenuAction({
                    key: `edit:${item.field}`,
                    icon: item.icon,
                    label: item.label,
                    hotkey: mainHotkeys.get(`edit:${item.field}`),
                    onClick: () => {
                        onClose({ restoreFocus: false });
                        onEditField?.(item.field);
                    },
                }))}
                {canPromoteToProject && renderMenuAction({
                    icon: <FolderPlus className="h-4 w-4" />,
                    label: createProjectFromTaskLabel,
                    hotkey: mainHotkeys.get('promoteToProject'),
                    onClick: () => {
                        onClose();
                        onPromoteToProject?.();
                    },
                })}
                {!readOnly ? <div className="my-1 h-px bg-border/70" role="separator" /> : null}
                {renderMenuAction({
                    ref: copyButtonRef,
                    icon: <Copy className="h-4 w-4" />,
                    label: copyMenuLabel,
                    hotkey: mainHotkeys.get('copy'),
                    active: activePanel === 'copy',
                    onClick: () => openPanel('copy'),
                    hoverPanel: 'copy',
                    showChevron: true,
                })}
                {renderMenuAction({
                    icon: <CopyPlus className="h-4 w-4" />,
                    label: duplicateLabel,
                    hotkey: mainHotkeys.get('duplicate'),
                    onClick: () => {
                        onDuplicate();
                        onClose();
                    },
                })}
                {task.status === 'done' && renderMenuAction({
                    icon: <ChevronRight className="h-4 w-4" />,
                    label: moveToNextLabel,
                    hotkey: mainHotkeys.get('moveToNext'),
                    onClick: () => {
                        onStatusChange('next');
                        onClose();
                    },
                })}
                {onSetCompletedAt && renderMenuAction({
                    icon: <CalendarCheck className="h-4 w-4" />,
                    label: completionTimeLabel,
                    hotkey: mainHotkeys.get('completedAt'),
                    onClick: () => {
                        onClose({ restoreFocus: false });
                        onSetCompletedAt();
                    },
                })}
                {extraActions.map((action) => renderMenuAction({
                    key: action.id,
                    icon: EXTRA_ACTION_ICONS[action.id],
                    label: action.label,
                    hotkey: mainHotkeys.get(`extra:${action.id}`),
                    onClick: () => {
                        action.onSelect();
                        onClose();
                    },
                }))}
                {renderMenuAction({
                    icon: <Trash2 className="h-4 w-4" />,
                    label: deleteLabel,
                    hotkey: mainHotkeys.get('delete'),
                    onClick: () => {
                        onDelete();
                        onClose();
                    },
                })}
            </div>

            {activePanel && (
                <div
                    ref={panelRef}
                    role="dialog"
                    aria-label={
                        activePanel === 'startTime'
                            ? startLabel
                            : activePanel === 'dueDate'
                                ? dueLabel
                                : activePanel === 'reviewAt'
                                    ? reviewLabel
                                    : activePanel === 'destination'
                                        ? destinationLabel
                                        : activePanel === 'priority'
                                            ? priorityLabel
                                            : activePanel === 'checklist'
                                                ? addToChecklistLabel
                                                : activePanel === 'copy'
                                                    ? copyMenuLabel
                                                    : contextsLabel
                    }
                    className={cn(
                        'fixed z-50 max-h-[calc(100vh-1rem)] overflow-y-auto rounded-lg border border-border bg-popover text-popover-foreground shadow-xl',
                        activePanel === 'copy'
                            ? 'w-56 p-1'
                            : activePanel === 'priority'
                                ? 'w-52 p-1.5'
                                : isDateEditorPanel(activePanel)
                                    ? 'w-fit max-w-[calc(100vw-1rem)] p-3'
                                    : 'w-[min(24rem,calc(100vw-1rem))] p-3',
                    )}
                    style={{
                        top: panelPosition?.top ?? menuPosition.top,
                        left: panelPosition?.left ?? (menuPosition.left + menuSize.width + PANEL_GAP_PX),
                    }}
                    onContextMenu={(event) => event.preventDefault()}
                    onKeyDown={activePanel === 'copy' ? undefined : handlePanelKeyDown}
                    onBlur={(event) => {
                        if (!isDateEditorPanel(activePanel)) return;
                        const next = event.relatedTarget;
                        if (next instanceof Node && (panelRef.current?.contains(next) || menuRef.current?.contains(next))) return;
                        void logWarn('Task menu date panel lost focus', {
                            scope: 'task-menu',
                            force: true,
                            extra: {
                                releaseCheck: DATE_PANEL_FOCUS_RELEASE_CHECK,
                                panel: activePanel,
                                focusTo: describeFocusTarget(next),
                                afterMs: Date.now() - panelFocusedAtRef.current,
                            },
                        });
                    }}
                    onPointerEnter={cancelHoverOpen}
                >
                    {activePanel === 'copy' ? (
                        <div className="space-y-1" role="menu" aria-label={copyMenuLabel}>
                            {renderMenuAction({
                                icon: <Copy className="h-4 w-4" />,
                                label: copyTitleLabel,
                                hotkey: copyHotkeys.get('copy-title'),
                                onClick: (event) => {
                                    void copyTaskTitles([task], t, false, 'menu', {
                                        isTrusted: event.nativeEvent.isTrusted, detail: event.nativeEvent.detail,
                                    });
                                    onClose();
                                },
                            })}
                            {task.description?.trim() && renderMenuAction({
                                icon: <Copy className="h-4 w-4" />,
                                label: copyDescriptionLabel,
                                hotkey: copyHotkeys.get('copy-description'),
                                onClick: (event) => {
                                    void copyTaskDescription(task.description ?? '', t, {
                                        isTrusted: event.nativeEvent.isTrusted, detail: event.nativeEvent.detail,
                                    });
                                    onClose();
                                },
                            })}
                            {renderMenuAction({
                                icon: <Copy className="h-4 w-4" />,
                                label: copyDetailsLabel,
                                hotkey: copyHotkeys.get('copy-details'),
                                onClick: (event) => {
                                    void copyTaskDetails(task, projects.find((project) => project.id === task.projectId)?.title, t, {
                                        isTrusted: event.nativeEvent.isTrusted, detail: event.nativeEvent.detail,
                                    });
                                    onClose();
                                },
                            })}
                            {(['link', 'id'] as const).map((kind) => renderMenuAction({
                                key: `copy-${kind}`,
                                icon: <Copy className="h-4 w-4" />,
                                label: kind === 'link' ? copyLinkLabel : copyIdLabel,
                                hotkey: copyHotkeys.get(`copy-${kind}`),
                                onClick: (event) => {
                                    void copyTaskReference(task.id, kind, t, {
                                        isTrusted: event.nativeEvent.isTrusted, detail: event.nativeEvent.detail,
                                    });
                                    onClose();
                                },
                            }))}
                        </div>
                    ) : activePanel === 'startTime' ? (
                        <EditorPopoverContext.Provider value>
                            <div key="startTime" className="space-y-3">
                                <DateField
                                    t={t}
                                    label={startLabel}
                                    dateAriaLabel={startLabel}
                                    dateValue={startDateDraft}
                                    selectedDate={safeParseDate(startDateDraft)}
                                    dateFormatSetting={dateFormatSetting}
                                    nativeDateInputLocale={nativeDateInputLocale}
                                    menuCard
                                    onUnsavedDateChange={setHasUnsavedDate}
                                    dateInputClassName="rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    timeInput={
                                        <TimeInput
                                            lang={nativeDateInputLocale}
                                            aria-label={t('task.aria.startTime')}
                                            onKeyDown={handlePanelKeyDown}
                                            value={startTimeDraft}
                                            disabled={!startDateDraft}
                                            onChange={setStartTimeDraft}
                                            onRefusedChange={setIsTimeRefused}
                                            className="w-24 shrink-0 rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
                                        />
                                    }
                                    onDateChange={(value) => {
                                        setStartDateDraft(value);
                                        if (!value) setStartTimeDraft('');
                                    }}
                                    onClear={() => {
                                        setStartDateDraft('');
                                        setStartTimeDraft('');
                                    }}
                                    hasValue={Boolean(startDateDraft || startTimeDraft)}
                                />
                                <div
                                    className="flex items-center justify-end gap-2"
                                    onMouseDown={preserveFocusedDatePanelLayout}
                                >
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => {
                                            setStartDateDraft(initialStartDraft.date);
                                            setStartTimeDraft(initialStartDraft.time);
                                            setActivePanel(null);
                                        }}
                                    >
                                        {cancelLabel}
                                    </Button>
                                    <Button
                                        size="sm"
                                        onClick={() => saveDatePanel(handleStartDateSave)}
                                        loading={savingPanel === 'startTime'}
                                        disabled={!(startDraftChanged || hasUnsavedDate) || isTimeRefused}
                                    >
                                        {saveLabel}
                                    </Button>
                                </div>
                            </div>
                        </EditorPopoverContext.Provider>
                    ) : activePanel === 'dueDate' ? (
                        <EditorPopoverContext.Provider value>
                            <div key="dueDate" className="space-y-3">
                                <DateField
                                    t={t}
                                    label={dueLabel}
                                    dateAriaLabel={dueLabel}
                                    dateValue={dueDateDraft}
                                    selectedDate={safeParseDate(dueDateDraft)}
                                    dateFormatSetting={dateFormatSetting}
                                    nativeDateInputLocale={nativeDateInputLocale}
                                    menuCard
                                    onUnsavedDateChange={setHasUnsavedDate}
                                    dateInputClassName="rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    timeInput={
                                        <TimeInput
                                            lang={nativeDateInputLocale}
                                            aria-label={t('task.aria.dueTime')}
                                            onKeyDown={handlePanelKeyDown}
                                            value={dueTimeDraft}
                                            disabled={!dueDateDraft}
                                            onChange={setDueTimeDraft}
                                            onRefusedChange={setIsTimeRefused}
                                            className="w-24 shrink-0 rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
                                        />
                                    }
                                    onDateChange={(value) => {
                                        setDueDateDraft(value);
                                        if (!value) setDueTimeDraft('');
                                    }}
                                    onClear={() => {
                                        setDueDateDraft('');
                                        setDueTimeDraft('');
                                    }}
                                    hasValue={Boolean(dueDateDraft || dueTimeDraft)}
                                />
                                <div
                                    className="flex items-center justify-end gap-2"
                                    onMouseDown={preserveFocusedDatePanelLayout}
                                >
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => {
                                            setDueDateDraft(initialDueDraft.date);
                                            setDueTimeDraft(initialDueDraft.time);
                                            setActivePanel(null);
                                        }}
                                    >
                                        {cancelLabel}
                                    </Button>
                                    <Button
                                        size="sm"
                                        onClick={() => saveDatePanel(handleDueDateSave)}
                                        loading={savingPanel === 'dueDate'}
                                        disabled={!(dueDraftChanged || hasUnsavedDate) || isTimeRefused}
                                    >
                                        {saveLabel}
                                    </Button>
                                </div>
                            </div>
                        </EditorPopoverContext.Provider>
                    ) : activePanel === 'reviewAt' ? (
                        <EditorPopoverContext.Provider value>
                            <div key="reviewAt" className="space-y-3">
                                <DateField
                                    t={t}
                                    label={reviewLabel}
                                    dateAriaLabel={reviewLabel}
                                    dateValue={reviewDateDraft}
                                    selectedDate={safeParseDate(reviewDateDraft)}
                                    dateFormatSetting={dateFormatSetting}
                                    nativeDateInputLocale={nativeDateInputLocale}
                                    menuCard
                                    onUnsavedDateChange={setHasUnsavedDate}
                                    dateInputClassName="rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    timeInput={
                                        <TimeInput
                                            lang={nativeDateInputLocale}
                                            aria-label={t('task.aria.reviewTime')}
                                            onKeyDown={handlePanelKeyDown}
                                            value={reviewTimeDraft}
                                            disabled={!reviewDateDraft}
                                            onChange={setReviewTimeDraft}
                                            onRefusedChange={setIsTimeRefused}
                                            className="w-24 shrink-0 rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
                                        />
                                    }
                                    onDateChange={(value) => {
                                        setReviewDateDraft(value);
                                        if (!value) setReviewTimeDraft('');
                                    }}
                                    onClear={() => {
                                        setReviewDateDraft('');
                                        setReviewTimeDraft('');
                                    }}
                                    hasValue={Boolean(reviewDateDraft || reviewTimeDraft)}
                                />
                                <div
                                    className="flex items-center justify-end gap-2"
                                    onMouseDown={preserveFocusedDatePanelLayout}
                                >
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => {
                                            setReviewDateDraft(initialReviewDraft.date);
                                            setReviewTimeDraft(initialReviewDraft.time);
                                            setActivePanel(null);
                                        }}
                                    >
                                        {cancelLabel}
                                    </Button>
                                    <Button
                                        size="sm"
                                        onClick={() => saveDatePanel(handleReviewDateSave)}
                                        loading={savingPanel === 'reviewAt'}
                                        disabled={!(reviewDraftChanged || hasUnsavedDate) || isTimeRefused}
                                    >
                                        {saveLabel}
                                    </Button>
                                </div>
                            </div>
                        </EditorPopoverContext.Provider>
                    ) : activePanel === 'destination' ? (
                        <div className="space-y-3">
                            <div className="space-y-1">
                                <label className="text-xs font-medium text-muted-foreground">{destinationLabel}</label>
                                <DestinationSelector
                                    projects={projects}
                                    areas={areas}
                                    value={destinationDraft}
                                    onChange={(next) => {
                                        if (next.kind !== 'project'
                                            || destinationDraft.kind !== 'project'
                                            || next.id !== destinationDraft.id) {
                                            setSectionDraft('');
                                        }
                                        setDestinationDraft(next);
                                    }}
                                    onCreateProject={onCreateProject}
                                    onCreateArea={onCreateArea}
                                    destinationLabel={destinationLabel}
                                    projectsLabel={projectsLabel}
                                    areasLabel={areasLabel}
                                    deferredLabel={tFallback(t, 'projects.deferredSection', 'Someday / Waiting')}
                                    noneLabel={tFallback(t, 'common.none', 'None')}
                                    searchPlaceholder={searchDestinationLabel}
                                    noMatchesLabel={noMatchesLabel}
                                    createProjectLabel={createProjectLabel}
                                    createAreaLabel={createAreaLabel}
                                    className="w-full"
                                />
                            </div>
                            {destinationDraft.kind === 'project' && (
                                <div className="space-y-1">
                                    <label className="text-xs font-medium text-muted-foreground">{sectionLabel}</label>
                                    <SectionSelector
                                        sections={sections.filter((section) => section.projectId === destinationDraft.id)}
                                        value={sectionDraft}
                                        onChange={setSectionDraft}
                                        placeholder={noSectionLabel}
                                        noSectionLabel={noSectionLabel}
                                        searchPlaceholder={searchSectionsLabel}
                                        noMatchesLabel={noMatchesLabel}
                                        createSectionLabel={createSectionLabel}
                                        className="w-full"
                                    />
                                </div>
                            )}
                            <div className="flex items-center justify-end gap-2">
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        setDestinationDraft(initialDestinationDraft);
                                        setSectionDraft(initialSectionDraft);
                                        setActivePanel(null);
                                    }}
                                >
                                    {cancelLabel}
                                </Button>
                                <Button
                                    size="sm"
                                    onClick={handleDestinationSave}
                                    loading={savingPanel === 'destination'}
                                    disabled={!destinationDraftChanged && !sectionDraftChanged}
                                >
                                    {saveLabel}
                                </Button>
                            </div>
                        </div>
                    ) : activePanel === 'checklist' ? (
                        <div
                            className="space-y-2"
                            onKeyDown={(event) => {
                                if (isImeComposing(event) || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;

                                const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, [role="option"]'));
                                const index = controls.indexOf(document.activeElement as HTMLElement);
                                const next = controls[(index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length];
                                event.preventDefault();
                                next?.focus();
                            }}
                        >
                            <input
                                autoFocus
                                value={checklistQuery}
                                onChange={(event) => setChecklistQuery(event.target.value)}
                                placeholder={searchDestinationLabel}
                                aria-label={searchDestinationLabel}
                                className="w-full rounded border border-border bg-muted/50 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                            <div role="listbox" aria-label={addToChecklistLabel} className="max-h-64 space-y-0.5 overflow-y-auto">
                                {checklistTargets.map((target) => (
                                    <button
                                        key={target.id}
                                        type="button"
                                        role="option"
                                        aria-selected={false}
                                        onClick={() => chooseChecklistTarget(target.id)}
                                        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted/60 focus:bg-muted focus:outline-none"
                                    >
                                        <span className="flex-1 truncate">{target.title}</span>
                                        {target.checklist?.length ? (
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {target.checklist.filter((item) => item.isCompleted).length}/{target.checklist.length}
                                            </span>
                                        ) : null}
                                    </button>
                                ))}
                                {checklistTargets.length === 0 && (
                                    <div className="px-3 py-2 text-sm text-muted-foreground">{noMatchesLabel}</div>
                                )}
                            </div>
                        </div>
                    ) : activePanel === 'priority' ? (
                        <div className="space-y-1">
                            {priorityChoices.map(({ value, label }) => {
                                const isSelected = (task.priority || '') === value;
                                return (
                                    <button
                                        key={value || 'none'}
                                        type="button"
                                        aria-pressed={isSelected}
                                        disabled={savingPanel === 'priority'}
                                        onClick={() => { void handlePrioritySave(value); }}
                                        className={cn(
                                            'flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors focus:outline-none focus:bg-muted focus-visible:ring-2 focus-visible:ring-primary/40',
                                            isSelected
                                                ? 'bg-muted text-foreground'
                                                : 'text-foreground hover:bg-muted/60'
                                        )}
                                    >
                                        {value ? <PriorityFlag priority={value} /> : null}
                                        <span className="flex-1 truncate">{label}</span>
                                        {isSelected ? <Check className="h-4 w-4 shrink-0 text-muted-foreground" /> : null}
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <ContextsField
                                t={t}
                                value={contextsDraft}
                                options={contextOptions}
                                suggestions={contextSuggestions}
                                onChange={setContextsDraft}
                            />
                            <div className="flex items-center justify-end gap-2">
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        setContextsDraft(initialContextsDraft);
                                        setActivePanel(null);
                                    }}
                                >
                                    {cancelLabel}
                                </Button>
                                <Button
                                    size="sm"
                                    onClick={handleContextsSave}
                                    loading={savingPanel === 'contexts'}
                                    disabled={!contextsDraftChanged}
                                >
                                    {saveLabel}
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </>,
        document.body,
    );
}
