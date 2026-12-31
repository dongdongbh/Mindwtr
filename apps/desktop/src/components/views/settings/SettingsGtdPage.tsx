import type { AppSettings, Area, DefaultProjectFlowMode, FeatureSettings, GtdSettings, TaskEditorFieldId, TaskEditorPresentation, TaskEditorSectionId } from '@mindwtr/core';
import {
    updateSettingsFromLatest,
    DEFAULT_TASK_EDITOR_ORDER,
    DEFAULT_TASK_EDITOR_VISIBLE,
    DEFAULT_TASK_EDITOR_SECTION_BY_FIELD,
    DEFAULT_TASK_EDITOR_SECTION_OPEN,
    FOCUS_TASK_LIMIT_OPTIONS,
    getTaskEditorSectionAssignments,
    getTaskEditorSectionOpenDefaults,
    isPersistedDefaultTaskEditorHidden,
    isTaskEditorSectionableField,
    normalizeClockTimeInput,
    normalizeFocusTaskLimit,
    getDefaultTaskAreaMode,
    resolveDefaultNewTaskAreaId,
    resolveFeatureFlags,
    sanitizePomodoroDurations,
    TASK_EDITOR_SECTION_ORDER,
    resolveNewProjectTaskStatus,
    formatI18nTemplate,
} from '@mindwtr/core';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { isImeComposing } from '../../../lib/ime';
import { writeStoredTaskEditorRightColumnWidth } from '../../Task/task-editor-column-width';
import { reportSettingsFailure } from './settings-feedback';
import { dispatchDesktopOnboardingEvent } from '../../../lib/desktop-onboarding-events';
import { useUiStore } from '../../../store/ui-store';
import type { Language } from '../../../contexts/language-context';
import { Switch } from '../../ui/Switch';
import { SettingField, SettingRow, SettingsDisclosureCard } from './SettingRow';

type Labels = {
    gtdDesc: string;
    settingsSaveFailed: string;
    pomodoroAutoStartNotice: string;
    features: string;
    featuresDesc: string;
    autoArchive: string;
    autoArchiveDesc: string;
    autoArchiveNever: string;
    autoArchiveDayUnit: string;
    defaultScheduleTime: string;
    defaultScheduleTimeDesc: string;
    defaultArea: string;
    defaultAreaDesc: string;
    defaultAreaNone: string;
    defaultAreaActive: string;
    focusTaskLimit: string;
    focusTaskLimitDesc: string;
    focusIncludeStartDates: string;
    focusIncludeStartDatesDesc: string;
    defaultProjectFlowMode: string;
    defaultProjectFlowModeDesc: string;
    defaultProjectTaskStatus: string;
    defaultProjectTaskStatusDesc: string;
    projectTaskStatusNext: string;
    projectTaskStatusSomeday: string;
    projectFlowParallel: string;
    projectFlowSequential: string;
    inboxProcessing: string;
    inboxProcessingDesc: string;
    inboxDefaultMode: string;
    inboxModeGuided: string;
    inboxModeQuick: string;
    inboxTwoMinuteEnabled: string;
    inboxTwoMinuteFirst: string;
    inboxProjectFirst: string;
    inboxContextStepEnabled: string;
    inboxScheduleEnabled: string;
    inboxReferenceEnabled: string;
    on: string;
    off: string;
    captureDefault: string;
    captureDefaultDesc: string;
    captureDefaultText: string;
    captureDefaultAudio: string;
    captureSaveAudio: string;
    captureSaveAudioDesc: string;
    quickAddAutoClean: string;
    quickAddAutoCleanDesc: string;
    fetchLinkTitles: string;
    fetchLinkTitlesHint: string;
    naturalLanguageDates: string;
    naturalLanguageDatesDesc: string;
    markdownEditorAssist: string;
    markdownEditorAssistDesc: string;
    taskEditorLayout: string;
    taskEditorLayoutDesc: string;
    taskEditorLayoutHint: string;
    taskEditorPresentation: string;
    taskEditorPresentationDesc: string;
    taskEditorPresentationInline: string;
    taskEditorPresentationInlineDesc: string;
    taskEditorPresentationModal: string;
    taskEditorPresentationModalDesc: string;
    taskEditorLeftColumn: string;
    taskEditorRightColumn: string;
    taskEditorLayoutReset: string;
    taskEditorSection: string;
    taskEditorDefaultOpen: string;
    taskEditorOpenByDefault: string;
    taskEditorDefaultOpenDesc: string;
    taskEditorFieldStatus: string;
    taskEditorFieldProject: string;
    taskEditorFieldSection: string;
    taskEditorFieldArea: string;
    taskEditorFieldPriority: string;
    taskEditorFieldEnergyLevel: string;
    taskEditorFieldAssignedTo: string;
    taskEditorFieldContexts: string;
    taskEditorFieldDescription: string;
    taskEditorFieldLocation: string;
    taskEditorFieldTags: string;
    taskEditorFieldTimeEstimate: string;
    taskEditorFieldRecurrence: string;
    taskEditorFieldStartTime: string;
    taskEditorFieldDueDate: string;
    taskEditorFieldReviewAt: string;
    taskEditorFieldAttachments: string;
    taskEditorFieldChecklist: string;
    taskEditorSectionBasic: string;
    taskEditorSectionScheduling: string;
    taskEditorSectionOrganization: string;
    taskEditorSectionDetails: string;
    featurePriorities: string;
    featurePrioritiesDesc: string;
    featureTimeEstimates: string;
    featureTimeEstimatesDesc: string;
    featurePomodoro: string;
    featurePomodoroDesc: string;
    featureTimeline: string;
    featureTimelineDesc: string;
    featureMatrix: string;
    featureMatrixDesc: string;
    pomodoroCustomPreset: string;
    pomodoroCustomPresetDesc: string;
    pomodoroFocusMinutes: string;
    pomodoroBreakMinutes: string;
    pomodoroLinkTask: string;
    pomodoroLinkTaskDesc: string;
    pomodoroAutoStartBreaks: string;
    pomodoroAutoStartBreaksDesc: string;
    pomodoroAutoStartFocus: string;
    pomodoroAutoStartFocusDesc: string;
    pomodoroCompletionAlert: string;
    pomodoroCompletionAlertDesc: string;
    weeklyReviewConfig: string;
    weeklyReviewConfigDesc: string;
    weeklyReviewIncludeContextsStep: string;
    weeklyReviewIncludeContextsStepDesc: string;
    visible: string;
    hidden: string;
};

const DEFAULT_AREA_ACTIVE_SELECT_VALUE = '__active-area__';

type PomodoroSettings = NonNullable<GtdSettings['pomodoro']>;
type InboxProcessingSettings = NonNullable<GtdSettings['inboxProcessing']>;

type SettingsGtdPageProps = {
    t: Labels;
    language: Language;
    settings?: AppSettings;
    updateSettings: (updates: Partial<AppSettings>) => Promise<void>;
    showSaved: () => void;
    autoArchiveDays: number;
    areas: Area[];
};

const SHOW_TEMP_ONBOARDING_TRIGGER = false;

type TaskEditorLayoutUpdate = {
    order?: TaskEditorFieldId[];
    hidden?: TaskEditorFieldId[];
    sections?: Partial<Record<TaskEditorFieldId, TaskEditorSectionId>>;
    sectionOpen?: Partial<Record<TaskEditorSectionId, boolean>>;
    presentation?: TaskEditorPresentation;
};


const resolveTaskEditorLayout = (settings: AppSettings) => {
    const flags = resolveFeatureFlags(settings);
    const defaultVisible = new Set<TaskEditorFieldId>(DEFAULT_TASK_EDITOR_VISIBLE);
    const defaultHidden = DEFAULT_TASK_EDITOR_ORDER.filter((fieldId) => !defaultVisible.has(fieldId)
        || (fieldId === 'priority' && !flags.priorities)
        || (fieldId === 'timeEstimate' && !flags.timeEstimates));
    const savedOrder = settings.gtd?.taskEditor?.order ?? [];
    const order: TaskEditorFieldId[] = [
        ...savedOrder.filter((id) => DEFAULT_TASK_EDITOR_ORDER.includes(id)),
        ...DEFAULT_TASK_EDITOR_ORDER.filter((id) => !savedOrder.includes(id)),
    ];
    const savedHidden = isPersistedDefaultTaskEditorHidden(settings.gtd?.taskEditor)
        ? defaultHidden
        : (settings.gtd?.taskEditor?.hidden ?? defaultHidden);
    return { order, hidden: new Set(savedHidden), defaultHidden };
};

function ChoiceButtons<T extends string>({ options, value, onChange }: {
    options: Array<{ id: T; label: string }>;
    value: T;
    onChange: (value: T) => void;
}) {
    return (
        <div className="flex h-8 items-center rounded-md border border-border bg-muted/40 p-px shrink-0">
            {options.map((option) => (
                <button
                    key={option.id}
                    type="button"
                    aria-pressed={value === option.id}
                    onClick={() => onChange(option.id)}
                    className={cn(
                        'h-7 rounded px-2.5 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40',
                        value === option.id
                            ? 'bg-background text-foreground shadow-sm'
                            : 'text-muted-foreground hover:text-foreground hover:bg-background/60'
                    )}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}

export function SettingsGtdPage({
    t,
    settings,
    updateSettings,
    showSaved,
    autoArchiveDays,
    areas,
}: SettingsGtdPageProps) {
    const safeSettings = settings ?? ({} as AppSettings);
    const [featuresOpen, setFeaturesOpen] = useState(false);
    const [captureOpen, setCaptureOpen] = useState(false);
    const [reviewOpen, setReviewOpen] = useState(false);
    const [inboxOpen, setInboxOpen] = useState(false);
    const [taskEditorOpen, setTaskEditorOpen] = useState(false);
    const showToast = useUiStore((state) => state.showToast);
    const pomodoroAutoStartNoticeShownRef = useRef(false);
    const autoArchiveOptions = [0, 1, 3, 7, 14, 30, 60];
    const formatArchiveLabel = (days: number) => {
        if (days <= 0) return t.autoArchiveNever;
        return formatI18nTemplate(`{{days}} ${t.autoArchiveDayUnit}`, { days });
    };
    const resolvedFeatureFlags = resolveFeatureFlags(safeSettings);
    const { order: taskEditorOrder, hidden: hiddenSet } = resolveTaskEditorLayout(safeSettings);
    const taskEditorSections = getTaskEditorSectionAssignments(safeSettings.gtd?.taskEditor);
    const taskEditorSectionOpen = getTaskEditorSectionOpenDefaults(safeSettings.gtd?.taskEditor);
    const taskEditorPresentation: TaskEditorPresentation = safeSettings.gtd?.taskEditor?.presentation === 'modal'
        ? 'modal'
        : 'inline';
    const defaultCaptureMethod = safeSettings.gtd?.defaultCaptureMethod ?? 'text';
    const defaultAreaMode = getDefaultTaskAreaMode(safeSettings);
    const sortedAreas = [...areas]
        .filter((area) => !area.deletedAt)
        .sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name));
    const defaultAreaId = resolveDefaultNewTaskAreaId(safeSettings, sortedAreas) ?? '';
    const defaultAreaSelectValue = defaultAreaMode === 'active'
        ? DEFAULT_AREA_ACTIVE_SELECT_VALUE
        : defaultAreaId;
    const saveAudioAttachments = safeSettings.gtd?.saveAudioAttachments !== false;
    const quickAddAutoClean = safeSettings.quickAddAutoClean === true;
    const fetchLinkTitles = safeSettings.fetchLinkTitles !== false;
    const naturalLanguageDates = safeSettings.gtd?.naturalLanguageDates !== false;
    const markdownEditorAssist = safeSettings.markdownEditorAssist !== false;
    const speechEnabled = safeSettings.ai?.speechToText?.enabled === true;
    const inboxProcessing = safeSettings.gtd?.inboxProcessing ?? {};
    const inboxDefaultMode = inboxProcessing.defaultMode === 'quick' ? 'quick' : 'guided';
    const inboxTwoMinuteEnabled = inboxProcessing.twoMinuteEnabled !== false;
    const inboxTwoMinuteFirst = inboxProcessing.twoMinuteFirst === true;
    const inboxProjectFirst = inboxProcessing.projectFirst === true;
    const inboxContextStepEnabled = inboxProcessing.contextStepEnabled !== false;
    const inboxScheduleEnabled = inboxProcessing.scheduleEnabled === true;
    const includeContextStep = safeSettings.gtd?.weeklyReview?.includeContextStep !== false;
    const defaultScheduleTime = normalizeClockTimeInput(safeSettings.gtd?.defaultScheduleTime) || '';
    const focusTaskLimit = normalizeFocusTaskLimit(safeSettings.gtd?.focusTaskLimit);
    const focusIncludeStartDates = safeSettings.gtd?.focusIncludeStartDates !== false;
    const defaultProjectFlowMode: DefaultProjectFlowMode = safeSettings.gtd?.defaultProjectFlowMode === 'sequential'
        ? 'sequential'
        : 'parallel';
    const pomodoroEnabled = resolvedFeatureFlags.pomodoro;
    const pomodoroCustomDurations = sanitizePomodoroDurations(safeSettings.gtd?.pomodoro?.customDurations);
    const pomodoroLinkTask = safeSettings.gtd?.pomodoro?.linkTask === true;
    const pomodoroAutoStartBreaks = safeSettings.gtd?.pomodoro?.autoStartBreaks === true;
    const pomodoroAutoStartFocus = safeSettings.gtd?.pomodoro?.autoStartFocus === true;


    const pomodoroCompletionAlert = safeSettings.gtd?.pomodoro?.completionAlert !== false;
    const [pomodoroFocusDraft, setPomodoroFocusDraft] = useState(String(pomodoroCustomDurations.focusMinutes));
    const [pomodoroBreakDraft, setPomodoroBreakDraft] = useState(String(pomodoroCustomDurations.breakMinutes));
    const [defaultScheduleTimeDraft, setDefaultScheduleTimeDraft] = useState(defaultScheduleTime);

    useEffect(() => {
        setPomodoroFocusDraft(String(pomodoroCustomDurations.focusMinutes));
        setPomodoroBreakDraft(String(pomodoroCustomDurations.breakMinutes));
    }, [pomodoroCustomDurations.breakMinutes, pomodoroCustomDurations.focusMinutes]);

    useEffect(() => {
        setDefaultScheduleTimeDraft(defaultScheduleTime);
    }, [defaultScheduleTime]);


    const saveFromLatest = (
        build: (latest: AppSettings) => Partial<AppSettings> | null,
        failure: string,
        onSaved: () => void = showSaved,
    ) => {
        updateSettingsFromLatest(build, { write: updateSettings })
            .then(onSaved)
            .catch((error) => reportSettingsFailure(failure, error, t.settingsSaveFailed));
    };
    const saveGtdFromLatest = (build: (gtd: GtdSettings) => Partial<GtdSettings>, failure: string, onSaved?: () => void) => {
        saveFromLatest((latest) => ({ gtd: { ...(latest.gtd ?? {}), ...build(latest.gtd ?? {}) } }), failure, onSaved);
    };
    const saveFeaturesFromLatest = (build: (features: FeatureSettings) => Partial<FeatureSettings>) => {
        saveFromLatest(
            (latest) => ({ features: { ...(latest.features ?? {}), ...build(latest.features ?? {}) } }),
            'Failed to update feature flags',
        );
    };

    const showPomodoroAutoStartNotice = () => {
        if (pomodoroAutoStartNoticeShownRef.current) return;
        pomodoroAutoStartNoticeShownRef.current = true;
        showToast(t.pomodoroAutoStartNotice, 'info', 5000);
    };

    const updatePomodoroSettings = (
        partial: Partial<PomodoroSettings>,
        options?: { showAutoStartNotice?: boolean }
    ) => {
        saveGtdFromLatest((gtd) => ({ pomodoro: { ...(gtd.pomodoro ?? {}), ...partial } }), 'Failed to update Pomodoro settings', () => {
            showSaved();
            if (options?.showAutoStartNotice) {
                showPomodoroAutoStartNotice();
            }
        });
    };

    const savePomodoroCustomDurations = (nextDurations: { focusMinutes: number; breakMinutes: number }) => {
        updatePomodoroSettings({ customDurations: nextDurations });
        return nextDurations;
    };

    const updateGtdSettings = (partial: Partial<GtdSettings>) => {
        saveGtdFromLatest(() => partial, 'Failed to update GTD settings');
    };

    const commitDefaultScheduleTime = () => {
        const normalized = normalizeClockTimeInput(defaultScheduleTimeDraft);
        if (normalized === null) {
            setDefaultScheduleTimeDraft(defaultScheduleTime);
            return;
        }
        setDefaultScheduleTimeDraft(normalized);
        if (normalized === defaultScheduleTime) return;
        updateGtdSettings({ defaultScheduleTime: normalized });
    };

    const commitPomodoroMinutes = () => {
        const focusValue = Number.parseInt(pomodoroFocusDraft, 10);
        const breakValue = Number.parseInt(pomodoroBreakDraft, 10);
        const nextDurations = savePomodoroCustomDurations(sanitizePomodoroDurations({
            focusMinutes: Number.isFinite(focusValue) ? focusValue : pomodoroCustomDurations.focusMinutes,
            breakMinutes: Number.isFinite(breakValue) ? breakValue : pomodoroCustomDurations.breakMinutes,
        }));
        setPomodoroFocusDraft(String(nextDurations.focusMinutes));
        setPomodoroBreakDraft(String(nextDurations.breakMinutes));
    };

    const fieldLabel = (fieldId: TaskEditorFieldId) => {
        switch (fieldId) {
            case 'status':
                return t.taskEditorFieldStatus;
            case 'project':
                return t.taskEditorFieldProject;
            case 'section':
                return t.taskEditorFieldSection;
            case 'area':
                return t.taskEditorFieldArea;
            case 'priority':
                return t.taskEditorFieldPriority;
            case 'energyLevel':
                return t.taskEditorFieldEnergyLevel;
            case 'assignedTo':
                return t.taskEditorFieldAssignedTo;
            case 'contexts':
                return t.taskEditorFieldContexts;
            case 'description':
                return t.taskEditorFieldDescription;
            case 'location':
                return t.taskEditorFieldLocation;
            case 'tags':
                return t.taskEditorFieldTags;
            case 'timeEstimate':
                return t.taskEditorFieldTimeEstimate;
            case 'recurrence':
                return t.taskEditorFieldRecurrence;
            case 'startTime':
                return t.taskEditorFieldStartTime;
            case 'dueDate':
                return t.taskEditorFieldDueDate;
            case 'reviewAt':
                return t.taskEditorFieldReviewAt;
            case 'attachments':
                return t.taskEditorFieldAttachments;
            case 'checklist':
                return t.taskEditorFieldChecklist;
            default:
                return fieldId;
        }
    };

    const saveTaskEditor = (
        build: (latest: AppSettings) => { next: TaskEditorLayoutUpdate; features?: FeatureSettings } | null,
    ) => {
        saveFromLatest((latest) => {
            const update = build(latest);
            if (!update) return null;
            return {
                ...(update.features ? { features: update.features } : null),
                gtd: {
                    ...(latest.gtd ?? {}),
                    taskEditor: {
                        ...(latest.gtd?.taskEditor ?? {}),
                        ...update.next,
                    },
                },
            };
        }, 'Failed to update task editor layout');
    };
    const toggleFieldVisibility = (fieldId: TaskEditorFieldId) => {

        const hide = !hiddenSet.has(fieldId);
        saveTaskEditor((latest) => {
            const { order, hidden: nextHidden } = resolveTaskEditorLayout(latest);
            if (hide) {
                nextHidden.add(fieldId);
            } else {
                nextHidden.delete(fieldId);
            }
            const nextFeatures = { ...(latest.features ?? {}) };
            if (fieldId === 'priority') {
                nextFeatures.priorities = !nextHidden.has('priority');
            }
            if (fieldId === 'timeEstimate') {
                nextFeatures.timeEstimates = !nextHidden.has('timeEstimate');
            }
            return { next: { order, hidden: Array.from(nextHidden) }, features: nextFeatures };
        });
    };
    const updateInboxProcessing = (partial: Partial<InboxProcessingSettings>) => {
        saveGtdFromLatest((gtd) => ({ inboxProcessing: { ...(gtd.inboxProcessing ?? {}), ...partial } }), 'Failed to update inbox processing settings');
    };
    const updateWeeklyReviewConfig = (partial: GtdSettings['weeklyReview']) => {
        saveGtdFromLatest((gtd) => ({ weeklyReview: { ...(gtd.weeklyReview ?? {}), ...partial } }), 'Failed to update weekly review settings');
    };
    const moveFieldInGroup = (fieldId: TaskEditorFieldId, delta: number, groupFields: TaskEditorFieldId[]) => {
        saveTaskEditor((latest) => {
            const { order, hidden } = resolveTaskEditorLayout(latest);
            const groupOrder = order.filter((id) => groupFields.includes(id));
            const fromIndex = groupOrder.indexOf(fieldId);
            if (fromIndex === -1) return null;
            const toIndex = Math.max(0, Math.min(groupOrder.length - 1, fromIndex + delta));
            if (fromIndex === toIndex) return null;
            const nextGroupOrder = [...groupOrder];
            const [moved] = nextGroupOrder.splice(fromIndex, 1);
            nextGroupOrder.splice(toIndex, 0, moved);
            let groupIndex = 0;
            const nextOrder = order.map((id) =>
                groupFields.includes(id) ? nextGroupOrder[groupIndex++] : id
            );
            return { next: { order: nextOrder, hidden: Array.from(hidden) } };
        });
    };

    const updateFieldSection = (fieldId: TaskEditorFieldId, sectionId: TaskEditorSectionId) => {
        if (!isTaskEditorSectionableField(fieldId)) return;
        saveTaskEditor((latest) => {
            const { order, hidden } = resolveTaskEditorLayout(latest);
            const nextSections = { ...(latest.gtd?.taskEditor?.sections ?? {}) };
            if (sectionId === DEFAULT_TASK_EDITOR_SECTION_BY_FIELD[fieldId]) {
                delete nextSections[fieldId];
            } else {
                nextSections[fieldId] = sectionId;
            }
            return { next: { order, hidden: Array.from(hidden), sections: nextSections } };
        });
    };

    const updateSectionOpenDefault = (sectionId: Exclude<TaskEditorSectionId, 'basic'>, isOpen: boolean) => {
        saveTaskEditor((latest) => {
            const nextSectionOpen = { ...(latest.gtd?.taskEditor?.sectionOpen ?? {}) };
            if (isOpen === DEFAULT_TASK_EDITOR_SECTION_OPEN[sectionId]) {
                delete nextSectionOpen[sectionId];
            } else {
                nextSectionOpen[sectionId] = isOpen;
            }
            return { next: { sectionOpen: nextSectionOpen } };
        });
    };
    const updateTaskEditorPresentation = (presentation: TaskEditorPresentation) => {
        if (presentation === taskEditorPresentation) return;
        saveTaskEditor(() => ({ next: { presentation } }));
    };
    const handleOpenOnboardingFlow = () => {
        dispatchDesktopOnboardingEvent();
    };

    const taskEditorSectionLabel = (sectionId: TaskEditorSectionId) => {
        switch (sectionId) {
            case 'basic':
                return t.taskEditorSectionBasic;
            case 'scheduling':
                return t.taskEditorSectionScheduling;
            case 'organization':
                return t.taskEditorSectionOrganization;
            case 'details':
                return t.taskEditorSectionDetails;
            default:
                return sectionId;
        }
    };

    const fieldGroups: { id: TaskEditorSectionId; title: string; fields: TaskEditorFieldId[] }[] = TASK_EDITOR_SECTION_ORDER.map((sectionId) => ({
        id: sectionId,
        title: taskEditorSectionLabel(sectionId),
        fields: taskEditorOrder.filter((fieldId) => isTaskEditorSectionableField(fieldId) && taskEditorSections[fieldId] === sectionId),
    }));

    return (
        <div className="space-y-section">
            <p className="max-w-2xl text-sm text-muted-foreground">
                {t.gtdDesc}
            </p>
            {SHOW_TEMP_ONBOARDING_TRIGGER ? (
                <div className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-settings-row flex items-center justify-between gap-4">
                    <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground">Temporary onboarding test</div>
                        <div className="text-xs text-muted-foreground mt-1">
                            Opens the desktop first-run onboarding flow so you can test Sync, Import, and Start fresh.
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleOpenOnboardingFlow}
                        className="shrink-0 rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm font-medium text-foreground hover:bg-warning/25 focus:outline-none focus:ring-2 focus:ring-warning/40"
                    >
                        Open onboarding flow
                    </button>
                </div>
            ) : null}
            <div className="bg-card border border-border rounded-lg divide-y divide-border">
                <SettingRow padded settingsKey="autoArchive" title={t.autoArchive} description={t.autoArchiveDesc}>
                    <select
                        aria-label={t.autoArchive}
                        value={autoArchiveDays}
                        onChange={(e) => {
                            const value = Number.parseInt(e.target.value, 10);
                            saveGtdFromLatest(() => ({ autoArchiveDays: Number.isFinite(value) ? value : 7 }), 'Failed to update auto-archive settings');
                        }}
                        className="text-sm bg-muted/50 text-foreground border border-border rounded px-2 py-1 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                        {autoArchiveOptions.map((days) => (
                            <option key={days} value={days}>
                                {formatArchiveLabel(days)}
                            </option>
                        ))}
                    </select>
                </SettingRow>
                <SettingRow padded settingsKey="defaultScheduleTime" title={t.defaultScheduleTime} description={t.defaultScheduleTimeDesc}>
                    <input
                        type="text"
                        inputMode="numeric"
                        aria-label={t.defaultScheduleTime}
                        value={defaultScheduleTimeDraft}
                        placeholder="HH:MM"
                        onChange={(event) => setDefaultScheduleTimeDraft(event.target.value)}
                        onBlur={commitDefaultScheduleTime}
                        onKeyDown={(event) => {
                            if (isImeComposing(event)) return;
                            if (event.key === 'Enter') {
                                event.currentTarget.blur();
                            }
                        }}
                        className="w-24 shrink-0 text-sm bg-muted/50 text-foreground border border-border rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </SettingRow>
                <SettingRow padded settingsKey="focusTaskLimit" title={t.focusTaskLimit} description={t.focusTaskLimitDesc}>
                    <div className="flex h-8 items-center rounded-md border border-border bg-muted/40 p-px shrink-0">
                        {FOCUS_TASK_LIMIT_OPTIONS.map((option) => {
                            const selected = focusTaskLimit === option;
                            return (
                                <button
                                    key={option}
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => {
                                        updateGtdSettings({ focusTaskLimit: option });
                                    }}
                                    className={cn(
                                        'min-w-9 h-7 rounded px-2.5 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40',
                                        selected
                                            ? 'bg-background text-foreground shadow-sm'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-background/60'
                                    )}
                                >
                                    {option}
                                </button>
                            );
                        })}
                    </div>
                </SettingRow>
                <SettingRow padded settingsKey="focusIncludeStartDates" title={t.focusIncludeStartDates} description={t.focusIncludeStartDatesDesc}>
                    <Switch
                        aria-label={t.focusIncludeStartDates}
                        checked={focusIncludeStartDates}
                        onCheckedChange={() => updateGtdSettings({ focusIncludeStartDates: !focusIncludeStartDates })}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="defaultProjectFlowMode" title={t.defaultProjectFlowMode} description={t.defaultProjectFlowModeDesc}>
                    <ChoiceButtons
                        options={[
                            { id: 'parallel', label: t.projectFlowParallel },
                            { id: 'sequential', label: t.projectFlowSequential },
                        ]}
                        value={defaultProjectFlowMode}
                        onChange={(value) => updateGtdSettings({ defaultProjectFlowMode: value })}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="defaultProjectTaskStatus" title={t.defaultProjectTaskStatus} description={t.defaultProjectTaskStatusDesc}>
                    <ChoiceButtons
                        options={[
                            { id: 'next', label: t.projectTaskStatusNext },
                            { id: 'someday', label: t.projectTaskStatusSomeday },
                        ]}
                        value={resolveNewProjectTaskStatus(safeSettings)}
                        onChange={(value) => updateGtdSettings({ defaultProjectTaskStatus: value })}
                    />
                </SettingRow>
            </div>
            <SettingsDisclosureCard
                sectionKey="features"
                title={t.features}
                description={t.featuresDesc}
                open={featuresOpen}
                onToggle={() => setFeaturesOpen((prev) => !prev)}
            >
                <SettingRow padded settingsKey="featureTimeline" title={t.featureTimeline} description={t.featureTimelineDesc}>
                    <Switch
                        aria-label={t.featureTimeline}
                        checked={resolvedFeatureFlags.timeline}
                        onCheckedChange={() => {
                            saveFeaturesFromLatest(() => ({ timeline: !resolvedFeatureFlags.timeline }));
                        }}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="featurePomodoro" title={t.featurePomodoro} description={t.featurePomodoroDesc}>
                    <Switch
                        aria-label={t.featurePomodoro}
                        checked={pomodoroEnabled}
                        onCheckedChange={() => {
                            saveFeaturesFromLatest(() => ({ pomodoro: !pomodoroEnabled }));
                        }}
                    />
                </SettingRow>
                {pomodoroEnabled && (
                    <SettingField
                        settingsKey="pomodoroCustomPreset"
                        title={t.pomodoroCustomPreset}
                        description={t.pomodoroCustomPresetDesc}
                        className="px-4 py-settings-row gap-3"
                    >
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <label className="space-y-1.5">
                                <span className="text-xs font-medium text-muted-foreground">{t.pomodoroFocusMinutes}</span>
                                <input
                                    type="number"
                                    min={1}
                                    max={180}
                                    inputMode="numeric"
                                    value={pomodoroFocusDraft}
                                    onChange={(event) => setPomodoroFocusDraft(event.target.value)}
                                    onBlur={commitPomodoroMinutes}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter') {
                                            event.currentTarget.blur();
                                        }
                                    }}
                                    className="w-full text-sm bg-muted/50 text-foreground border border-border rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40"
                                />
                            </label>
                            <label className="space-y-1.5">
                                <span className="text-xs font-medium text-muted-foreground">{t.pomodoroBreakMinutes}</span>
                                <input
                                    type="number"
                                    min={1}
                                    max={180}
                                    inputMode="numeric"
                                    value={pomodoroBreakDraft}
                                    onChange={(event) => setPomodoroBreakDraft(event.target.value)}
                                    onBlur={commitPomodoroMinutes}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter') {
                                            event.currentTarget.blur();
                                        }
                                    }}
                                    className="w-full text-sm bg-muted/50 text-foreground border border-border rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40"
                                />
                            </label>
                        </div>
                        <div className="rounded-lg border border-border divide-y divide-border">
                            <SettingRow padded settingsKey="pomodoroLinkTask" title={t.pomodoroLinkTask} description={t.pomodoroLinkTaskDesc}>
                                <Switch
                                    aria-label={t.pomodoroLinkTask}
                                    checked={pomodoroLinkTask}
                                    onCheckedChange={() => updatePomodoroSettings({ linkTask: !pomodoroLinkTask })}
                                />
                            </SettingRow>
                            <SettingRow padded settingsKey="pomodoroAutoStartBreaks" title={t.pomodoroAutoStartBreaks} description={t.pomodoroAutoStartBreaksDesc}>
                                <Switch
                                    aria-label={t.pomodoroAutoStartBreaks}
                                    checked={pomodoroAutoStartBreaks}
                                    onCheckedChange={() => updatePomodoroSettings(
                                        { autoStartBreaks: !pomodoroAutoStartBreaks },
                                        { showAutoStartNotice: !pomodoroAutoStartBreaks }
                                    )}
                                />
                            </SettingRow>
                            <SettingRow padded settingsKey="pomodoroAutoStartFocus" title={t.pomodoroAutoStartFocus} description={t.pomodoroAutoStartFocusDesc}>
                                <Switch
                                    aria-label={t.pomodoroAutoStartFocus}
                                    checked={pomodoroAutoStartFocus}
                                    onCheckedChange={() => updatePomodoroSettings(
                                        { autoStartFocus: !pomodoroAutoStartFocus },
                                        { showAutoStartNotice: !pomodoroAutoStartFocus }
                                    )}
                                />
                            </SettingRow>
                            <SettingRow padded settingsKey="pomodoroCompletionAlert" title={t.pomodoroCompletionAlert} description={t.pomodoroCompletionAlertDesc}>
                                <Switch
                                    aria-label={t.pomodoroCompletionAlert}
                                    checked={pomodoroCompletionAlert}
                                    onCheckedChange={() => updatePomodoroSettings({ completionAlert: !pomodoroCompletionAlert })}
                                />
                            </SettingRow>
                        </div>
                    </SettingField>
                )}
                {resolvedFeatureFlags.priorities && (
                    <SettingRow padded settingsKey="featureMatrix" title={t.featureMatrix} description={t.featureMatrixDesc}>
                        <Switch
                            aria-label={t.featureMatrix}
                            checked={resolvedFeatureFlags.matrix}
                            onCheckedChange={() => {
                                saveFeaturesFromLatest(() => ({ matrix: !resolvedFeatureFlags.matrix }));
                            }}
                        />
                    </SettingRow>
                )}
            </SettingsDisclosureCard>
            <SettingsDisclosureCard
                sectionKey="captureDefault"
                title={t.captureDefault}
                description={t.captureDefaultDesc}
                open={captureOpen}
                onToggle={() => setCaptureOpen((prev) => !prev)}
            >
                <div className="px-4 py-settings-row space-y-settings-block">
                    <div className="inline-flex h-8 items-center rounded-md border border-border bg-muted/40 p-px">
                        <button
                            type="button"
                            onClick={() => {
                                saveGtdFromLatest(() => ({ defaultCaptureMethod: 'text' }), 'Failed to update capture defaults');
                            }}
                            className={cn(
                                'h-7 rounded px-3 text-xs transition-colors',
                                defaultCaptureMethod === 'text'
                                    ? 'bg-primary text-primary-foreground'
                                    : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            {t.captureDefaultText}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                saveGtdFromLatest(() => ({ defaultCaptureMethod: 'audio' }), 'Failed to update capture defaults');
                            }}
                            className={cn(
                                'h-7 rounded px-3 text-xs transition-colors',
                                defaultCaptureMethod === 'audio'
                                    ? 'bg-primary text-primary-foreground'
                                    : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            {t.captureDefaultAudio}
                        </button>
                    </div>
                </div>
                <SettingRow padded settingsKey="defaultArea" title={t.defaultArea} description={t.defaultAreaDesc}>
                    <select
                        value={defaultAreaSelectValue}
                        aria-label={t.defaultArea}
                        onChange={(event) => {
                            const value = event.target.value;
                            if (value === DEFAULT_AREA_ACTIVE_SELECT_VALUE) {
                                updateGtdSettings({ defaultAreaMode: 'active', defaultAreaId: null });
                            } else if (value) {
                                updateGtdSettings({ defaultAreaMode: 'fixed', defaultAreaId: value });
                            } else {
                                updateGtdSettings({ defaultAreaMode: 'none', defaultAreaId: null });
                            }
                        }}
                        className="max-w-56 shrink-0 text-sm bg-muted/50 text-foreground border border-border rounded px-3 py-2 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                        <option value="">{t.defaultAreaNone}</option>
                        <option value={DEFAULT_AREA_ACTIVE_SELECT_VALUE}>{t.defaultAreaActive}</option>
                        {sortedAreas.map((area) => (
                            <option key={area.id} value={area.id}>{area.name}</option>
                        ))}
                    </select>
                </SettingRow>
                {defaultCaptureMethod === 'audio' && speechEnabled ? (
                    <SettingRow padded settingsKey="captureSaveAudio" title={t.captureSaveAudio} description={t.captureSaveAudioDesc}>
                        <Switch
                            aria-label={t.captureSaveAudio}
                            checked={saveAudioAttachments}
                            onCheckedChange={() => {
                                saveGtdFromLatest(() => ({ saveAudioAttachments: !saveAudioAttachments }), 'Failed to update audio capture settings');
                            }}
                        />
                    </SettingRow>
                ) : null}
                <SettingRow padded settingsKey="quickAddAutoClean" title={t.quickAddAutoClean} description={t.quickAddAutoCleanDesc}>
                    <Switch
                        aria-label={t.quickAddAutoClean}
                        checked={quickAddAutoClean}
                        onCheckedChange={() => {
                            updateSettings({ quickAddAutoClean: !quickAddAutoClean })
                                .then(showSaved)
                                .catch((error) => reportSettingsFailure('Failed to update quick add settings', error, t.settingsSaveFailed));
                        }}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="fetchLinkTitles" title={t.fetchLinkTitles} description={t.fetchLinkTitlesHint}>
                    <Switch
                        aria-label={t.fetchLinkTitles}
                        checked={fetchLinkTitles}
                        onCheckedChange={(checked) => {
                            saveFromLatest(() => ({ fetchLinkTitles: checked }), 'Failed to update link title settings');
                        }}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="naturalLanguageDates" title={t.naturalLanguageDates} description={t.naturalLanguageDatesDesc}>
                    <Switch
                        aria-label={t.naturalLanguageDates}
                        checked={naturalLanguageDates}
                        onCheckedChange={() => {
                            saveGtdFromLatest(() => ({ naturalLanguageDates: !naturalLanguageDates }), 'Failed to update quick add settings');
                        }}
                    />
                </SettingRow>
                <SettingRow padded settingsKey="markdownEditorAssist" title={t.markdownEditorAssist} description={t.markdownEditorAssistDesc}>
                    <Switch
                        aria-label={t.markdownEditorAssist}
                        checked={markdownEditorAssist}
                        onCheckedChange={() => {
                            updateSettings({ markdownEditorAssist: !markdownEditorAssist })
                                .then(showSaved)
                                .catch((error) => reportSettingsFailure('Failed to update editor settings', error, t.settingsSaveFailed));
                        }}
                    />
                </SettingRow>
            </SettingsDisclosureCard>
            <SettingsDisclosureCard
                sectionKey="weeklyReviewConfig"
                title={t.weeklyReviewConfig}
                description={t.weeklyReviewConfigDesc}
                open={reviewOpen}
                onToggle={() => setReviewOpen((prev) => !prev)}
            >
                <SettingRow padded settingsKey="weeklyReviewIncludeContextsStep" title={t.weeklyReviewIncludeContextsStep} description={t.weeklyReviewIncludeContextsStepDesc}>
                    <Switch
                        aria-label={t.weeklyReviewIncludeContextsStep}
                        checked={includeContextStep}
                        onCheckedChange={() => updateWeeklyReviewConfig({ includeContextStep: !includeContextStep })}
                    />
                </SettingRow>
            </SettingsDisclosureCard>
            <div className="bg-card border border-border rounded-lg">
                <button
                    type="button"
                    onClick={() => setInboxOpen((prev) => !prev)}
                    aria-expanded={inboxOpen}
                    data-settings-section="inboxProcessing"
                    data-settings-key="inboxProcessing"
                    className="w-full px-4 py-settings-row flex items-center justify-between gap-4 text-left"
                >
                    <div className="min-w-0">
                        <div className="text-sm font-medium">{t.inboxProcessing}</div>
                        <div className="text-xs text-muted-foreground mt-1">{t.inboxProcessingDesc}</div>
                    </div>
                    {inboxOpen ? <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />}
                </button>
                {inboxOpen && <div className="divide-y divide-border border-t border-border">
                    <SettingField settingsKey="inboxDefaultMode" title={t.inboxDefaultMode} className="px-4 py-settings-row gap-3">
                        <div className="inline-flex h-8 items-center rounded-md border border-border bg-muted/40 p-px">
                            <button
                                type="button"
                                onClick={() => updateInboxProcessing({ defaultMode: 'guided' })}
                                className={cn(
                                    'h-7 rounded px-3 text-xs transition-colors',
                                    inboxDefaultMode === 'guided'
                                        ? 'bg-primary text-primary-foreground'
                                        : 'text-muted-foreground hover:text-foreground'
                                )}
                            >
                                {t.inboxModeGuided}
                            </button>
                            <button
                                type="button"
                                onClick={() => updateInboxProcessing({ defaultMode: 'quick' })}
                                className={cn(
                                    'h-7 rounded px-3 text-xs transition-colors',
                                    inboxDefaultMode === 'quick'
                                        ? 'bg-primary text-primary-foreground'
                                        : 'text-muted-foreground hover:text-foreground'
                                )}
                            >
                                {t.inboxModeQuick}
                            </button>
                        </div>
                    </SettingField>
                    <SettingRow padded settingsKey="inboxTwoMinuteEnabled" title={t.inboxTwoMinuteEnabled}>
                        <Switch
                            aria-label={t.inboxTwoMinuteEnabled}
                            checked={inboxTwoMinuteEnabled}
                            onCheckedChange={() => updateInboxProcessing({ twoMinuteEnabled: !inboxTwoMinuteEnabled })}
                        />
                    </SettingRow>
                    <SettingRow padded settingsKey="inboxTwoMinuteFirst" title={t.inboxTwoMinuteFirst}>
                        <Switch
                            aria-label={t.inboxTwoMinuteFirst}
                            checked={inboxTwoMinuteFirst}
                            disabled={!inboxTwoMinuteEnabled}
                            onCheckedChange={() => updateInboxProcessing({ twoMinuteFirst: !inboxTwoMinuteFirst })}
                        />
                    </SettingRow>
                    <SettingRow padded settingsKey="inboxProjectFirst" title={t.inboxProjectFirst}>
                        <Switch
                            aria-label={t.inboxProjectFirst}
                            checked={inboxProjectFirst}
                            onCheckedChange={() => updateInboxProcessing({ projectFirst: !inboxProjectFirst })}
                        />
                    </SettingRow>
                    <SettingRow padded settingsKey="inboxContextStepEnabled" title={t.inboxContextStepEnabled}>
                        <Switch
                            aria-label={t.inboxContextStepEnabled}
                            checked={inboxContextStepEnabled}
                            onCheckedChange={() => updateInboxProcessing({ contextStepEnabled: !inboxContextStepEnabled })}
                        />
                    </SettingRow>
                    <SettingRow padded settingsKey="inboxScheduleEnabled" title={t.inboxScheduleEnabled}>
                        <Switch
                            aria-label={t.inboxScheduleEnabled}
                            checked={inboxScheduleEnabled}
                            onCheckedChange={() => updateInboxProcessing({ scheduleEnabled: !inboxScheduleEnabled })}
                        />
                    </SettingRow>
                </div>}
            </div>
            <div className="bg-card border border-border rounded-lg">
                <button
                    type="button"
                    onClick={() => setTaskEditorOpen((prev) => !prev)}
                    aria-expanded={taskEditorOpen}
                    data-settings-section="taskEditorLayout"
                    data-settings-key="taskEditorLayout"
                    className="w-full px-4 py-settings-row flex items-center justify-between gap-4 text-left"
                >
                    <div className="min-w-0">
                        <div className="text-sm font-medium">{t.taskEditorLayout}</div>
                        <div className="text-xs text-muted-foreground mt-1">{t.taskEditorLayoutDesc}</div>
                        <div className="text-xs text-muted-foreground">{t.taskEditorLayoutHint}</div>
                    </div>
                    {taskEditorOpen ? <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />}
                </button>
                {taskEditorOpen && <div className="px-4 py-settings-row space-y-settings-row">
                    <SettingField
                        settingsKey="taskEditorPresentation"
                        title={t.taskEditorPresentation}
                        description={t.taskEditorPresentationDesc}
                        className="rounded-md border border-border bg-muted/20 px-3 py-settings-block gap-3"
                    >
                        <div className="grid gap-2 sm:grid-cols-2">
                            {([
                                {
                                    value: 'inline',
                                    label: t.taskEditorPresentationInline,
                                    description: t.taskEditorPresentationInlineDesc,
                                },
                                {
                                    value: 'modal',
                                    label: t.taskEditorPresentationModal,
                                    description: t.taskEditorPresentationModalDesc,
                                },
                            ] as const).map((option) => {
                                const selected = taskEditorPresentation === option.value;
                                return (
                                    <button
                                        key={option.value}
                                        type="button"
                                        aria-pressed={selected}
                                        onClick={() => updateTaskEditorPresentation(option.value)}
                                        className={cn(
                                            'rounded-md border px-3 py-2 text-left transition-colors',
                                            selected
                                                ? 'border-primary bg-primary/10 text-primary'
                                                : 'border-border bg-background text-foreground hover:bg-muted/50'
                                        )}
                                    >
                                        <div className="text-sm font-medium">{option.label}</div>
                                        <div className={cn(
                                            'mt-1 text-xs',
                                            selected ? 'text-primary/80' : 'text-muted-foreground'
                                        )}>
                                            {option.description}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </SettingField>
                    <div className="flex justify-end">
                        <button
                            type="button"
                            onClick={() => {
                                writeStoredTaskEditorRightColumnWidth(null);
                                saveTaskEditor((latest) => {
                                    const { defaultHidden } = resolveTaskEditorLayout(latest);
                                    return {
                                        next: { order: [...DEFAULT_TASK_EDITOR_ORDER], hidden: [...defaultHidden], sections: {}, sectionOpen: {} },
                                        features: {
                                            ...(latest.features ?? {}),
                                            priorities: !defaultHidden.includes('priority'),
                                            timeEstimates: !defaultHidden.includes('timeEstimate'),
                                        },
                                    };
                                });
                            }}
                            className="text-xs px-2 py-1 rounded bg-muted/50 hover:bg-muted transition-colors text-muted-foreground"
                        >
                            {t.taskEditorLayoutReset}
                        </button>
                    </div>
                    {fieldGroups.map((group) => {
                        const groupOrder = taskEditorOrder.filter((id) => group.fields.includes(id));
                        const isModalDetails = taskEditorPresentation === 'modal' && group.id === 'details';
                        const sectionOpenSectionId = group.id === 'basic' || isModalDetails ? null : group.id;
                        const isOpenByDefault = sectionOpenSectionId ? taskEditorSectionOpen[sectionOpenSectionId] : false;
                        const columnBadge = taskEditorPresentation === 'modal'
                            ? (group.id === 'details' ? t.taskEditorLeftColumn : t.taskEditorRightColumn)
                            : null;
                        return (
                            <div key={group.id} className="space-y-2">
                                <div className="flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-2">
                                        <div className="text-xs uppercase tracking-wide text-muted-foreground font-semibold">
                                            {group.title}
                                        </div>
                                        {columnBadge && (
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                                {columnBadge}
                                            </span>
                                        )}
                                    </div>
                                    {sectionOpenSectionId ? (
                                        <div className="flex items-center gap-2">
                                            <span className="text-[11px] text-muted-foreground">
                                                {t.taskEditorOpenByDefault}
                                            </span>
                                            <Switch
                                                aria-label={`${group.title}: ${t.taskEditorOpenByDefault}`}
                                                checked={isOpenByDefault}
                                                onCheckedChange={() => updateSectionOpenDefault(sectionOpenSectionId, !isOpenByDefault)}
                                            />
                                        </div>
                                    ) : isModalDetails ? (
                                        <span className="text-[11px] text-muted-foreground">
                                            {t.taskEditorOpenByDefault}
                                        </span>
                                    ) : null}
                                </div>
                                {groupOrder.map((fieldId, index) => {
                                    const isVisible = !hiddenSet.has(fieldId);
                                    const isSectionable = isTaskEditorSectionableField(fieldId);
                                    return (
                                        <div
                                            key={fieldId}
                                            className={cn(
                                                'flex flex-wrap items-center justify-between gap-3 rounded-md px-3 py-2 border transition-colors',
                                                isVisible ? 'bg-primary/10 border-primary/40' : 'bg-muted/30 border-transparent'
                                            )}
                                        >
                                            <div className="min-w-0 flex-1 text-sm">
                                                <span className={cn("text-xs uppercase tracking-wide", isVisible ? "text-primary" : "text-muted-foreground")}>
                                                    {isVisible ? t.visible : t.hidden}
                                                </span>
                                                <div className={cn('mt-1', isVisible ? 'text-foreground' : 'text-muted-foreground')}>
                                                    {fieldLabel(fieldId)}
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => toggleFieldVisibility(fieldId)}
                                                className={cn(
                                                    'text-xs px-2 py-1 rounded border transition-colors',
                                                    isVisible
                                                        ? 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/20'
                                                        : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted'
                                                )}
                                            >
                                                {isVisible ? t.visible : t.hidden}
                                            </button>
                                            {isSectionable && (
                                                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                                                    <span>{t.taskEditorSection}</span>
                                                    <select
                                                        value={taskEditorSections[fieldId]}
                                                        onChange={(event) => updateFieldSection(fieldId, event.target.value as TaskEditorSectionId)}
                                                        className="text-xs bg-muted/50 text-foreground border border-border rounded px-2 py-1 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                                                    >
                                                        {TASK_EDITOR_SECTION_ORDER.map((sectionId) => (
                                                            <option key={sectionId} value={sectionId}>
                                                                {taskEditorSectionLabel(sectionId)}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                            )}
                                            <div className="flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    onClick={() => moveFieldInGroup(fieldId, -1, group.fields)}
                                                    disabled={index === 0}
                                                    className="text-xs px-2 py-1 rounded bg-muted/50 hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                                >
                                                    ↑
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => moveFieldInGroup(fieldId, 1, group.fields)}
                                                    disabled={index === groupOrder.length - 1}
                                                    className="text-xs px-2 py-1 rounded bg-muted/50 hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                                >
                                                    ↓
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    })}
                </div>}
            </div>
        </div>
    );
}
