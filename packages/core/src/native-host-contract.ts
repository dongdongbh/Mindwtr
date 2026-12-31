import { getTaskCopilotText, resolveSuggestedArea } from './ai-task-actions';
import { getDocsGuideUrl } from './docs-guidance';
import { buildContextsFilterModel, CONTEXTS_FILTER_STATUSES, getContextsSaveCriteria } from './contexts-filter';
import { isGettingStartedProject } from './getting-started-seed';
import { nativeTaskRowSwipeActions, type NativeTaskRowSwipeActionsInput } from './native-host-contract-row-swipe';
import { createProjectTasksMoveMethods } from './native-host-contract-project-bulk-status';
import { isProjectSectionIdList, nativeProjectTaskSources, nativeProjectTaskModel, nativeProjectFilterVisibility } from './native-host-project-task-list';
import { getFocusHiddenByAreaLabel } from './focus-controls';
import { getPomodoroTaskChoices } from './pomodoro';
import { createReferenceProjectNextActionMethods } from './native-host-contract-project-next-action';
import { MAX_FOCUSED_PROJECTS } from './store-projects/project-actions';
import { AREA_FILTER_ALL, AREA_FILTER_NONE, areaFilterSelectionToFilters, areaFilterSelectionToValue, cycleAreaFilterSelection, isAreaFilterSelectionActive, isTaskVisibleInArea, isTaskVisibleInInbox, resolveAreaFilterSelection, type AreaFilterSelection } from './area-filter';
import { resolveDefaultNewTaskAreaId } from './area-utils';
import { DEFAULT_PROJECT_COLOR, themeAccentDisplayColor } from './color-constants';
import { flushPendingSave, getPersistenceStatus, getStorageAdapter, useTaskStore } from './store';
import { mergeTaskDraftOntoLatest, saveTaskDraftOntoLatest } from './store-latest-updates';
import { gateStoreCommands } from './store-write-gate';
import { noopStorage, type StorageAdapter } from './storage';
import { getTaskSortByLabel, getVisibleTaskSortOptions, resolveNonDoneTaskSortBy, TASK_LIST_SORT_OPTIONS, withManualSortOption } from './task-list-sort-options';
import { getProjectSectionsForView, getSequentialProjectTaskCues, isSelectableProjectForTaskAssignment, type ProjectSequenceTaskCue } from './project-utils';
import { getProjectDetailsPresentation, type ProjectDetailsMetadata } from './project-details-presentation';
import {
    getOpenTasksInProjectPageOrder,
    getProjectDetailTaskListOptions,
    type ProjectTaskListItem,
} from './project-task-list-model';
import { buildProjectTaskReorderModel, projectTaskOrderIdentities, projectTaskOrderToken } from './project-task-reorder';
import { buildProjectGroups, getProjectMoveOptions, type ProjectAreaGroup, type ProjectTagFilter } from './project-grouping';
import { isTaskFutureFocusCandidate, resolveTaskSortByForFeatures, sortTasksBy, splitTodayTasksByStartTime, sortTasksBySavedPreference } from './task-utils';
import { isCustomTimeEstimate, TIME_ESTIMATE_OPTIONS } from './calendar-scheduling';
import { isRecurrenceRule, parseRRuleString } from './recurrence';
import { createTaskDraft, isTaskDraftDateInputBaseline, resolveTaskDraftTitle, serializeTaskDraftTokens, TASK_DRAFT_FIELD_KEYS, type TaskDraft, type TaskDraftField } from './task-draft';
import { getTaskReminderPolicy, normalizeTaskReminderPolicy } from './task-reminder-policy';
import { getTaskTokenCatalog, getUsedTaskTokens } from './task-token-usage';
import { formatTaskTokenInput } from './task-token-input';
import type { AppSettings, FilterCriteria, SortField } from './types';
import {
    applyTaskDraftPatch,
    buildTaskDraftDestinationPicker,
    buildTaskEditorModel,
    buildTaskEditUpdatePatch,
    clearInvalidTaskDraftSection,
    getTaskEditorBackdatedCompletionStart,
    getTaskEditorDisplayValues,
    getTaskEditorSuggestions,
    resolveTaskEditorBackdatedCompletion,
    TASK_EDITOR_ENERGY_LEVEL_OPTIONS,
    TASK_EDITOR_PRIORITY_OPTIONS,
    TASK_EDITOR_STATUS_OPTIONS,
    type TaskEditorDisplayValues,
    type TaskEditorModel,
    type TaskEditorSuggestions,
    type TaskDraftDestinationPicker,
} from './task-editor-model';
import { normalizeRelativeStartOffset } from './task-relative-start';
import { computeGlobalSearchResults, type DuePreset, type GlobalSearchScope } from './global-search-filter';
import { clearGlobalSearchActiveChip, DEFAULT_GLOBAL_SEARCH_FILTERS, fetchGlobalSearchAdapterResults, getGlobalSearchActiveChips, getGlobalSearchFilterOptions, getGlobalSearchResultDate, getGlobalSearchTaskListTarget, resolveSavedSearch, GLOBAL_SEARCH_DUE_OPTIONS, GLOBAL_SEARCH_SCOPE_OPTIONS, GLOBAL_SEARCH_STATUS_OPTIONS, type GlobalSearchFilterState } from './global-search-model';
import type { SearchProjectResult } from './storage';
import { createSearchHighlighter } from './search-highlight';
import { formatTaskCapturedDisplay, type TaskCapturedDisplay } from './task-captured-display';
import { configureDateFormatting, createDateFormatter, hasTimeComponent, normalizeClockTimeInput, normalizeSystemDateFormat, safeParseDate, setHostSystemLocale, type DateFormatter, type DateFormattingConfig } from './date';
import { normalizeDueReminderLeadMinutes, normalizeStartReminderLeadMinutes } from './schedule-utils';
import { WEEKDAY_ORDER } from './recurrence-constants';
import {
    canLimitRecurrenceMonths,
    editTaskDraftRecurrence,
    getTaskDraftDateEdit,
    getTaskDraftRecurrenceMonths,
    getTaskDraftRecurrenceWeekdays,
    getTaskDraftRelativeStartEdit,
    createTaskEditorChipMonthDay,
    getTaskEditorRecurrenceDefaultMonth,
    getTaskEditorRecurrenceDefaultUntil,
    parseRecurrenceIntervalInput,
    parseTaskEditorTimeEstimate,
    parseTaskEditorTimeSpent,
    setTaskDraftDate,
    setTaskDraftReviewTime,
    setTaskDraftTime,
    toggleRecurrenceMonth,
    type TaskDraftRecurrenceEdit,
    type TaskEditorDateField,
    type TaskEditorMonthlyCustom,
} from './task-editor-schedule';
import { getProjectDeadlineBoostLabel } from './focus-grouping';
import { getProjectRowStatus, isFocusedProjectMissingNextAction } from './project-row-meta';
import { collectFocusEligibilityTasks, getFocusStarBlockedText, resolveTaskEditorFocusStar, type FocusStarAction } from './focus-star';
import { normalizeFocusTaskLimit } from './focus-utils';
import {
    buildFocusTaskSections,
    getFocusModelValidUntil,
    holdsOverdueOrDueTodayWork,
    mergeFocusMatrixLists,
    type FocusTaskSection,
    type FocusTaskSectionKey,
} from './focus-sections';
import {
    applyFocusControlEdit,
    buildFocusControlsModel,
    withSyncedFocusSort,
    buildFocusNextItems,
    buildFocusScheduleItems,
    DEFAULT_FOCUS_CONTROL_STATE,
    type FocusControlEdit,
    type FocusControlsModel,
    type FocusControlState,
    type FocusListItem,
} from './focus-controls';
import { themeDescriptor } from './theme-scheme';
import { formatLocalDate } from './import-source-reader';
import { resolveFeatureFlags } from './resolve-feature-flags';
import { getPriorityChoices, resolvePriorityLabelKey, type PriorityChoice } from './priority-labels';
import { isTaskCancelled, isTaskFinished } from './task-status';
import { buildTaskRowMeta, getTaskRowMetaValidUntil, resolveTaskRowFeatures, resolveTaskRowLookup, type TaskRowMeta, type TaskRowMetaInput } from './task-row-meta';
import type { ProjectDeadlineBoost } from './task-utils';
import { getEnglishI18nValue, getTranslator, tFallback, type TranslateFn } from './i18n';
import { formatTaskMarkedDoneMessage, restoreTaskSnapshot, undoTaskCompletion } from './undo-task-completion';
import { logInfo, logWarn } from './logger';
import { isSupportedLanguage } from './i18n/i18n-constants';
import { loadTranslations } from './i18n/i18n-loader';
import { resolveLanguageFromLocale } from './i18n/i18n-storage';
import type { Language } from './i18n/i18n-types';
import type { Area, Attachment, ChecklistItem, Project, RecurrenceWeekday, RelativeStartOffsetUnit, Task, TaskPriority, TaskStatus, TimeEstimate } from './types';
import { generateUUID } from './uuid';
import { isNativeInboxResume, ontoLatestInboxTask, rebaseInboxDraft, withInboxDestinationOf, type NativeInboxResume, type NativeInboxSessionState } from './native-host-contract-inbox-resume';
import {
    isNativeInboxWriteRequest,
    INBOX_NOTE_LIMIT,
    INBOX_TITLE_LIMIT,
    prepareNativeInboxWrite,
    readNativePreparedInboxWrite,
    type NativeInboxCommitRequest,
    type NativeInboxSkipRequest,
    type NativeInboxWriteRequest,
    type NativeInboxDurableResult,
    type NativePreparedInboxWrite,
} from './native-host-contract-process-inbox';
import { canonicalInboxJSON, createInboxUndoMethods, nativeInboxDecisionPayload, nativeInboxUndoOffer,
    type NativeInboxUndoOffer } from './native-host-contract-process-inbox-undo';
import type { NativeRequestReceipts } from './native-request-receipts';
import { isCustomTimeEstimate as isCustomInboxTimeEstimate, TIME_ESTIMATE_OPTIONS as INBOX_TIME_ESTIMATES } from './calendar-scheduling';
import { resolveProcessInboxPlan } from './process-inbox-plan';
import {
    buildProcessInboxUndoRestoreUpdates,
    answerProcessInboxStep,
    applyProcessInboxDraftEdit,
    buildProcessInboxStepView,
    commitProcessInboxDecision,
    createProcessInboxDraft,
    reloadProcessInboxDraft,
    sameProcessInboxDestination,
    createProcessInboxTitleParser,
    formatProcessInboxCommitMessage,
    formatProcessInboxProgressLabel,
    getProcessInboxProgress,
    canProcessInboxFileIntoProject,
    isProcessInboxAreaOpen,
    isProcessInboxDestinationClosedAfterSyncedMove,
    isProcessInboxSectionOpen,
    getProcessInboxNotice,
    getProcessInboxProjectChoices,
    INITIAL_PROCESS_INBOX_ANSWERS,
    PROCESS_INBOX_ENERGY_LEVEL_OPTIONS,
    PROCESS_INBOX_PRIORITY_OPTIONS,
    prepareProcessInboxProjectConversion,
    resolveProcessInboxProjectSearchSubmit,
    resolveProcessInboxStep,
    withoutPickedDateOfStep,
    selectProcessInboxQueue,
    type ProcessInboxAnswers,
    type ProcessInboxDraft,
    type ProcessInboxDraftEdit,
    type ProcessInboxMode,
    type ProcessInboxCommitKind,
    type ProcessInboxNotice,
    type ProcessInboxStepView,
} from './process-inbox-model';
import {
    advanceProcessInboxSession,
    getProcessInboxCurrentCandidate,
    getProcessInboxRemainingCandidates,
    skipCurrentProcessInboxTask,
    startProcessInboxSession,
    type ProcessInboxSession,
} from './process-inbox-session';
import { createTaskSimilarityIndex, type TaskSimilarityIndex } from './task-similarity';

import {
    ARCHIVE_SEGMENTS,
    ARCHIVE_TASK_GROUP_OPTIONS,
    buildArchiveTaskItems,
    filterArchivedTasksByArea,
    getArchiveCompletedAtPickerStart,
    getArchiveConfirmation,
    getArchivedProjectRow,
    getArchivedTaskRow,
    getArchiveEmptyState,
    getArchiveMenu,
    getArchiveRowLabels,
    getArchiveSegmentLabel,
    getArchiveSummary,
    getArchiveTokenFilterOptions,
    getHistoryTabs,
    getTaskGroupItemIds,
    moveArchivedTasksToInbox,
    moveArchivedTaskToInbox,
    reactivateArchivedProject,
    resolveArchiveSortBy,
    resolveHistoryTab,
    resolvePickedCompletedAt,
    selectArchivedProjects,
    selectArchivedTasks,
    setArchivedTaskCompletedAt,
    showArchiveSearch,
    sortArchivedTasks,
    type ArchiveMenu,
    type ArchiveSegment,
    type ArchiveTaskGroupBy,
    type HistoryTab,
} from './archive-view-model';
import type { BulkTaskTokenField, BulkTaskTokenMode } from './bulk-task-tokens';
import {
    createNativeRequestReceipts,
    isRevision,
    isRevisions,
    refuseStaleProjects,
    refuseStaleTasks,
    requestProjects,
    requestRowId,
    replayTokensRequired,
    revisionOf,
    setNativeReplayTokens,
    startNativeRequestSession,
    withRequestProject,
    revisionsToken,
    runStoreWrite,
    settleWrite,
    taskRevisionOf,
    taskRevisionsOf,
    type NativeReplayTokens,
    type NativeRevisions,
    type NativeUnsavedWrite,
} from './native-request-receipts';
import { buildBulkTaskTokenUpdates } from './bulk-task-tokens';
import {
    buildContextsTokenIndex,
    buildContextsViewModel,
    CONTEXTS_BULK_STATUSES,
    editContextsTaskTokens,
    getContextsChipLabels,
    getContextsEmptyState,
    getContextsMatchModeLabels,
    getContextsTokenPicker,
    resolveContextsMatchMode,
    selectContextsToken,
    toggleContextsNoContext,
    toggleContextsToken,
    type ContextsTokenPicker,
} from './contexts-view-model';
import { formatTimeEstimateLabel, TIME_ESTIMATE_FILTER_OPTIONS } from './calendar-scheduling';
import { applyListFilterEdit, resolveListFilterState, type ListFilterEdit, type ListFilterState, type ResolvedListFilter } from './list-filter-state';
import { getTaskListHeaderText, isStatusListTaskReadOnly, type ListFilterOptions } from './menu-views-model';
import { getProjectAccentColor } from './task-accent-color';
import { formatListItemCount } from './list-count';
import type { ContextOrTagMatchMode } from './hierarchy-utils';
import {
    applyMarkdownPairInsertion,
    applyMarkdownToolbarAction,
    applyMarkdownUrlPaste,
    continueMarkdownOnTextChange,
    getInlineMarkdownPreview,
    isMarkdownEditorAssistEnabled,
    MARKDOWN_TOOLBAR_ACTIONS,
    type MarkdownToolbarActionId,
} from './markdown';
import { createMarkdownLinkLookup, resolveMarkdownBlocks, resolveMarkdownInline, type MarkdownInline, type ResolvedMarkdownBlock } from './markdown-blocks';
import { resolveAutoTextDirection } from './text-direction';
import { taskMatchesFilterSelections } from './task-filter-selections';
import { taskGroupShows, type TaskGroupItem, type TaskGroupShows } from './task-group-sections';
import { DONE_TASK_LIST_SORT_OPTIONS } from './task-list-sort-options';
import { getTaskMetadataFilterVisibility, hasTaskEnergyLevel } from './task-metadata-filter-visibility';
import { buildTrashTimeline, resolveTrashClearScope } from './task-utils';
import {
    formatTrashCounts,
    formatTrashDeletedDate,
    getBulkTrashConfirmation,
    getTrashUndoLabel,
    getTrashEmptyState,
    getTrashPurgeConfirmation,
    getTrashRetentionHint,
    getTrashRowLabels,
    purgeTrashItems,
    restoreTrashItems,
    selectTrashedProjects,
    selectTrashedTasks,
    type ListConfirmation,
} from './trash-view-model';
import type { TaskSortBy } from './types';
import { createPersonPageMethods } from './native-host-contract-person-page';
import {
    createMenuViewMethods,
    type MenuViewDeps,
    isFoldIdList,
    isFilterEdit,
    isPreservedFilterCriteria,
    isTextList,
    matchesPickerQuery,
    nativeFilterView,
    paramsKey,
    readFilterState,
    tokenOptions,
    type NativeListChip,
    type NativeListFilterView,
    type NativeWindow,
    type TokenOption,
} from './native-host-contract-menu-views';
import { createReviewViewMethods } from './native-host-contract-review-views';
import { createQuickCaptureMethods } from './native-host-contract-quick-capture';
import { createMindSweepMethods } from './native-host-contract-mind-sweep';
import { createProjectNextActionPromptMethods } from './native-host-contract-project-next-action-prompt';
import { createTaskBackdateMethods } from './native-host-contract-task-backdate';
import { createTaskSwipeMethods } from './native-host-contract-task-swipe';
import { createLinkTitleMethods } from './native-host-contract-link-title';
import { createReviewProjectTaskMethods } from './native-host-contract-review-project-task';
import { createChecklistMoveMethods } from './native-host-contract-checklist-move';
import { createTaskRowChecklistMethods } from './native-host-contract-task-row-checklist';
import { createOwnedEditorCompleteTaskDraftSaveMethods, createOwnedEditorFileEditTaskDraftSaveMethods } from './native-host-contract-owned-file-edit-save';
import { createOwnedEditorFileAddTaskDraftSaveMethods } from './native-host-contract-owned-editor-save';
import { createOwnedFileAddTaskDraftSaveMethods } from './native-host-contract-owned-file-save';
import { createTaskDraftSaveMethods, getNativeTaskScheduleBase, getNativeTaskRecurrenceBase, type NativeTaskScheduleBase, type NativeTaskRecurrenceBase } from './native-host-contract-task-save';
import { createOwnedTaskEditorResumeMethods, createTaskEditorResumeMethods } from './native-host-contract-task-editor-resume';
import { canCancelNativeTask, canSkipNativeTaskOccurrence, createTaskChecklistSaveMethods, createNativeWidgetCompletionMethods } from './native-host-contract-task-checklist';
import { createTaskFocusMethods } from './native-host-contract-task-focus';
import { createFocusOrderMethods } from './native-host-contract-focus-order';
import { createFocusSavedFilterMethods } from './native-host-contract-focus-saved-filter';
import { createSavedSearchWriteMethods } from './native-host-contract-saved-search-write';
import { createProjectCreateMethods } from './native-host-contract-project-create';
import { createTaskPromotionMethods } from './native-host-contract-task-promote';
import { createTaskToSectionMethods } from './native-host-contract-task-to-section';
import { createTaskEditorActionMethods } from './native-host-contract-task-editor-action';
import { createProjectFocusMethods } from './native-host-contract-project-focus';
import { createProjectRenameMethods } from './native-host-contract-project-rename';
import { createProjectFlowMethods } from './native-host-contract-project-flow';
import { createProjectTaskSortMethods } from './native-host-contract-project-sort';
import { createTaskListSortMethods } from './native-host-contract-task-list-sort';
import { createSomedaySectionCreateMethods } from './native-host-contract-someday-section-create';
import { createSomedaySectionRenameMethods } from './native-host-contract-someday-section-rename';
import { createSomedayProjectSectionMoveMethods } from './native-host-contract-someday-project-section-move';
import { createUnassignedAreaColorMethods } from './native-host-contract-unassigned-area-color';
import { createSomedaySectionDeleteMethods } from './native-host-contract-someday-section-delete';
import { createSomedaySectionOrderMethods } from './native-host-contract-someday-section-order';
import { createSomedaySectionTaskMethods } from './native-host-contract-someday-section-task';
import { createSomedaySectionBulkMoveMethods, createSomedaySectionMoveMethods } from './native-host-contract-someday-section-move';
import { createProjectNotesWriteMethods } from './native-host-contract-project-notes';
import { createProjectTagsWriteMethods } from './native-host-contract-project-tags';
import { createProjectAttachmentWriteMethods, createProjectFileRemoveWriteMethods } from './native-host-contract-project-attachments';
import { createProjectFileAddWriteMethods } from './native-host-contract-project-file-add';
import { createProjectAvailabilityMethods } from './native-host-contract-project-availability';
import { createProjectStatusMethods } from './native-host-contract-project-status';
import { createTrashProjectRestoreMethods } from './native-host-contract-trash-project-restore';
import { createTrashItemsRestoreMethods } from './native-host-contract-trash-bulk-restore';
import { createTrashItemsPurgeMethods } from './native-host-contract-trash-purge';
import { createProjectDeleteMethods } from './native-host-contract-project-delete';
import { createProjectDuplicateMethods } from './native-host-contract-project-duplicate';
import { createProjectToSectionMethods } from './native-host-contract-project-to-section';
import { createSectionMoveToProjectMethods } from './native-host-contract-section-move';
import { createSectionToProjectMethods } from './native-host-contract-section-to-project';
import { createProjectLifecycleMethods } from './native-host-contract-project-lifecycle';
import { createArchivedTaskRestoreMethods } from './native-host-contract-archive-task-restore';
import { createInboxTasksMoveMethods } from './native-host-contract-inbox-bulk-status';
import { createReferenceTasksMoveMethods } from './native-host-contract-reference-bulk-status';
import { createInboxTasksAddTagMethods } from './native-host-contract-inbox-bulk-tag';
import { createProjectTasksAddTagMethods } from './native-host-contract-project-bulk-tag';
import { createInboxTasksRemoveTagMethods } from './native-host-contract-inbox-bulk-remove-tag';
import { createProjectTasksRemoveTagMethods } from './native-host-contract-project-bulk-remove-tag';
import { createProjectTasksOrganizeMethods } from './native-host-contract-project-bulk-organize';
import { createInboxTasksOrganizeMethods } from './native-host-contract-inbox-bulk-organize';
import { createInboxOrganizeDestinationCreateMethods } from './native-host-contract-inbox-organize-create';
import { createProjectOrganizeDestinationCreateMethods } from './native-host-contract-project-organize-create';
import { createReferenceTasksAddTagMethods } from './native-host-contract-reference-bulk-tag';
import { createReferenceTasksRemoveTagMethods } from './native-host-contract-reference-bulk-remove-tag';
import { createArchivedTasksRestoreMethods } from './native-host-contract-archive-bulk-restore';
import { createProjectTasksDeleteMethods } from './native-host-contract-project-bulk-delete';
import { createTaskChecklistMoveMethods } from './native-host-contract-task-checklist-move';
import { createArchivedTasksDeleteMethods } from './native-host-contract-archive-bulk-delete';
import { createProjectCalendarReferenceMethods, projectCalendarReferenceDateLabel } from './native-host-contract-project-calendar-reference';
import { createProjectDateMethods } from './native-host-contract-project-date';
import { createProjectEditMethods } from './native-host-contract-project-edit';
import { createProjectAreaMethods } from './native-host-contract-project-area';
import { createProjectSectionMethods } from './native-host-contract-project-section';
import { createProjectSectionRenameMethods } from './native-host-contract-project-section-rename';
import { createProjectSectionDeleteMethods } from './native-host-contract-project-section-delete';
import { createProjectSectionOrderMethods } from './native-host-contract-project-section-order';
import { createProjectMoveMethods } from './native-host-contract-project-move';
import { createProjectTaskOrderMethods } from './native-host-contract-project-task-order';
import { createAreaCreateMethods } from './native-host-contract-area-create';
import { createPersonCreateMethods } from './native-host-contract-person-create';
import { createPersonEditMethods } from './native-host-contract-person-edit';
import { createTaxonomyMethods } from './native-host-contract-taxonomy';
import { createGeneralPreferenceMethods } from './native-host-contract-general-preference';
import { createGtdWorkflowMethods } from './native-host-contract-gtd-workflow';
import { createAppLockMethods } from './native-host-contract-app-lock';
import { createNotificationSettingsMethods } from './native-host-contract-notification-settings';
import { buildNotificationSettingsModel } from './notification-settings-model';
import { buildNativeGeneralSettingsModel } from './native-host-contract-settings';
import { createPersonDeleteMethods } from './native-host-contract-person-delete';
import { createAreaColorMethods } from './native-host-contract-area-color';
import { createAreaRenameMethods } from './native-host-contract-area-rename';
import { createAreaOrderMethods } from './native-host-contract-area-order';
import { createAreaDeleteMethods } from './native-host-contract-area-delete';
import { createEntryPointMethods } from './native-host-contract-entry-points';
import { createCalendarViewMethods } from './native-host-contract-calendar';
import { createBoardViewMethods } from './native-host-contract-board';
import { createInboxViewMethods } from './native-host-contract-inbox-view';
import { createBulkActionMethods } from './native-host-contract-bulk-actions';
import {
    buildNativeFocusControls,
    createFocusControlMethods,
    FOCUS_FOLDS_REVISION_PART,
    focusRevisionWithoutFolds,
    readNativeFocusControlEdit,
    readNativeFocusControls,
    type NativeFocusControls,
    type NativeFocusControlsInput,
} from './native-host-contract-focus-controls';
import { createSettingsMethods, type NativePersistentCaptureHost } from './native-host-contract-settings';
import { createSyncSettingsMethods, type NativeSyncSettingsHost, type NativeSyncSettingsSettlement } from './native-host-contract-settings-sync';
import { createAIMethods, type NativeAIHost } from './native-host-contract-ai';
import { createAboutMethods, type NativeAboutHost } from './native-host-contract-about';
import { createStartupPromptMethods, type NativeStartupPromptHost } from './native-host-contract-startup-prompts';
export type { NativeAboutHost, NativeAboutNotice, NativeAboutSettings } from './native-host-contract-about';
export type { NativeStartupPromptHost } from './native-host-contract-startup-prompts';
export { NATIVE_SYNC_SETTINGS_UNJOURNALED_COMMANDS, type NativeSyncSettingsHost } from './native-host-contract-settings-sync';
import { createCalendarSettingsMethods, type NativeCalendarHost } from './native-host-contract-settings-calendar';
export {
    NATIVE_CALENDAR_FEED_SLOTS,
    type NativeCalendarAreaChoice,
    type NativeCalendarCommandResult,
    type NativeCalendarFeedAdd,
    type NativeCalendarFeedSlot,
    type NativeCalendarHost,
    type NativeCalendarSettings,
    type NativeCalendarSettingsEdit,
    type NativeCalendarToast,
} from './native-host-contract-settings-calendar';
export { NATIVE_AI_UNJOURNALED_COMMANDS, type NativeAIHost } from './native-host-contract-ai';
import { createTaskViewMethods, isNativeJsonWithinBytes, readChecklist, sameChecklist, toChecklist } from './native-host-contract-task-view';
import { createSavedSearchMethods } from './native-host-contract-saved-search';
import {
    createSavedFilterTaskOrderMethods,
    getNativeSavedFilterReorderLabels,
    type NativeSavedFilterReorderLabels,
    type NativeSavedFilterTasks,
} from './native-host-contract-saved-filter-task-order';
import { getActiveSavedFilterTaskOrder, sortTasksBySavedFilterOrder } from './saved-filter-task-order';
import { createWidgetListMethods } from './native-host-contract-widget-list';
import { createCaptureIngestMethods } from './native-host-contract-capture-ingest';
import { createReminderMethods } from './native-host-contract-reminders';
export { NATIVE_REMINDER_STATE_STORAGE_KEY } from './native-host-contract-reminders';
import { createAttachmentMethods, readNativeAttachments, type NativeAttachmentsHost } from './native-host-contract-attachments';
import { mergeTaskDraftAttachments } from './attachment-editor-model';
import { createCaptureModalMethods } from './native-host-contract-capture-modal';
import { createRefusal } from './native-refusal';
import { configureTaskReopenSnapshotStorage } from './task-reopen-snapshots';

export const NATIVE_HOST_CONTRACT_VERSION = 1;
export const NATIVE_HOST_MAX_WINDOW = 100;

const FOCUS_MAX_FOLDS = 400;
export const NATIVE_HOST_EDITOR_FIELDS = ['title', 'description', 'status', 'priority', 'projectId', 'startTime', 'dueDate'] as const;
export type NativeEditableFields = {
    title: string;
    description: string | null;
    status: TaskStatus;
    priority: TaskPriority | null;
    projectId: string | null;
    startTime: string | null;
    dueDate: string | null;
};
export type NativeTaskEditor = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    id: string;
    fields: NativeEditableFields;
    projects: Array<Pick<Project, 'id' | 'title'>>;
    readOnly: boolean;
    statuses: TaskStatus[];
    priorities: TaskPriority[];
};


export type NativeTaskEditorModel = TaskEditorModel & {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    id: string;

    taskRevision: string;
    readOnly: boolean;
    canCancel: boolean;
    canSkipOccurrence: boolean;
    canPreserveChecklistOnRepeat: boolean;
    cancelLabel: string;
    captured: TaskCapturedDisplay | null;

    draft: TaskDraft;
    backdatedCompletionStart: ReturnType<typeof getTaskEditorBackdatedCompletionStart>;
    focusStar: FocusStarAction & { queued: boolean; blockedText: string | null };

    scheduleBase: NativeTaskScheduleBase;
    recurrenceBase: NativeTaskRecurrenceBase;

    displayValues?: TaskEditorDisplayValues;
    priorityChoices?: PriorityChoice[];
};

export type NativeTaskDraftDestinationPicker = TaskDraftDestinationPicker & {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    id: string;
    readOnly: boolean;
};

const CAPTURE_ID_PATTERN = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;
const EDITOR_FIELD_SET = new Set<string>(NATIVE_HOST_EDITOR_FIELDS);
const EDITOR_STATUSES = ['inbox', 'next', 'waiting', 'someday', 'reference', 'done'] as const satisfies readonly TaskStatus[];
const EDITOR_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const satisfies readonly TaskPriority[];
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const EDITOR_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)?$/;

export type NativeHostErrorCode = 'NOT_READY' | 'INVALID_INPUT' | 'STALE_REVISION' | 'TASK_NOT_FOUND' | 'ACTION_FAILED' | 'SAVE_FAILED';
export type NativeHostResult<T> = { ok: true; value: T } | {
    ok: false;
    error: { code: NativeHostErrorCode; message: string; userText?: string };
};

export type NativeTaskRowMeta = TaskRowMeta & {

    validUntil: number | null;
    description?: {
        inline: MarkdownInline[];
        labels: { deletedTask: string; deletedProject: string };
    };
};

export type NativeTaskRow = Pick<Task, 'id' | 'title' | 'status'> & {
    priority: Task['priority'] | null;
    dueDate: string | null;
    startTime: string | null;
    isFocusedToday: boolean;
    projectTitle: string | null;
    hasNotes: boolean;
    revealDate: string | null;
    revealLabel: string | null;
    laterToday: boolean;

    laterTodayLabel?: string | null;


    focusBlockedLabel?: string | null;

    taskRevision: string;


    meta: NativeTaskRowMeta;
};
export type NativeInboxRow = NativeTaskRow;
export type NativeInboxWindow = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;

    revision: string;
    total: number;
    rows: NativeInboxRow[];
};
export type NativeSearchView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    query: string;
    tasks: (Omit<NativeTaskRow, 'meta'> & {
        inStore: boolean;
        cancelled: boolean;
        meta: TaskRowMeta | null;
        date: ReturnType<typeof getGlobalSearchResultDate>;
        titleSegments: ReturnType<ReturnType<typeof createSearchHighlighter>>;
        canComplete: boolean;
        tap: { kind: 'editor'; id: string } | { kind: 'list'; route: string; id: string; projectId: string | null };
    })[];
    totalTasks: number;
    projects: (Pick<SearchProjectResult, 'id' | 'title' | 'status' | 'cancelledAt' | 'areaId'> & {
        titleSegments: ReturnType<ReturnType<typeof createSearchHighlighter>>;
    })[];
    defaultFilters: GlobalSearchFilterState;
    activeChips: (ReturnType<typeof getGlobalSearchActiveChips>[number] & { clearedFilters: GlobalSearchFilterState })[];
    hiddenCompletedCount: number;
    hasActiveFilters: boolean;
    isTruncated: boolean;
    totalResultsLabel: string;
    filterOptions: ReturnType<typeof getGlobalSearchFilterOptions>;
};
export type NativeFocusSection = {
    key: FocusTaskSectionKey;
    title: string;

    total: number;

    countLabel?: string;
    hiddenByAreaLabel?: string | null;
    keepsOpen?: boolean;
    rows: NativeTaskRow[];


    rowTotal?: number;


    groups?: NativeFocusGroup[] | null;
};


export type NativeFocusGroup = {
    id: string; title: string; count: number; muted: boolean; dotColor: string | null; start: number; axis: string; collapsed: boolean;
    description?: string;
};
type CachedFocusSection = FocusTaskSection & { total: number; groups: NativeFocusGroup[] | null; keepsOpen: boolean };
export type NativeFocusView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    dateLabel: string;

    sections: NativeFocusSection[];


    reviewProjects: NativeReviewProjectRow[];

    controls: NativeFocusControls;
};
export type NativeProjectRow = Pick<Project, 'id' | 'title' | 'status'> & {

    projectRevision: string;
    cancelled: boolean;
    statusLabel: string;
    isFocused: boolean;
    focusDisabled: boolean;
    color: string | null;
    activeTaskCount: number;
    nextActionId: string | null;
    nextActionTitle: string | null;
    focusedWithoutNextAction: boolean;
};
export type NativeReviewProjectRow = NativeProjectRow & {

    reviewDateLabel: string | null;
};
export type NativeProjectGroup = {
    areaId: string | null;
    areaName: string | null;
    areaColor: string | null;
    areaIcon: string | null;
    projects: NativeProjectRow[];
};
export type NativeProjectsView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    active: NativeProjectGroup[];
    deferred: NativeProjectGroup[];
    archived: NativeProjectGroup[];
};
export type NativeFilteredProjectsView = NativeProjectsView & {
    tagFilter: string;
    tagInventory: { values: string[]; hasUntagged: boolean };
};
export type NativeProjectMoves = Record<string, { up: boolean; down: boolean }>;
export type NativeProjectOpenTasks = { version: typeof NATIVE_HOST_CONTRACT_VERSION; projects: Record<string, { id: string; title: string }[]> };
const projectMoves = (view: NativeProjectsView): NativeProjectMoves => {
    const byId = useTaskStore.getState()._projectsById;
    const moves: NativeProjectMoves = {};
    for (const group of [...view.active, ...view.deferred, ...view.archived]) {
        const projects = group.projects.map((row) => byId.get(row.id)).filter((row): row is Project => Boolean(row));
        getProjectMoveOptions({ areaId: group.areaId ?? undefined, projects }).forEach((options, index) => { moves[projects[index].id] = options; });
    }
    return moves;
};

export type NativeProjectDetailItem =
    | { type: 'section'; id: string; title: string; count: number; muted: boolean }

    | { type: 'task'; row: NativeTaskRow; sectionId: string | null; sequenceCue: ProjectSequenceTaskCue | null };
export type NativeProjectDetail = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    mutationRevision: string;
    projectId: string;

    projectRevision: string;
    readOnly: boolean;
    completionBlocked?: true;
    metadata: ProjectDetailsMetadata;

    gettingStarted?: NativeGettingStartedActions;
    total: number;
    items: NativeProjectDetailItem[];
};
export type NativeGettingStartedActions = {
    text: string;

    actions: { id: 'capture' | 'inbox' | 'focus'; label: string }[];
    guide: { label: string; url: string };
};
export type NativeProjectDetailView = Omit<NativeProjectDetail, 'items'> & {
    items: (Extract<NativeProjectDetailItem, { type: 'task' }> | {
        type: 'section'; id: string; title: string; count: number; muted: boolean;
        collapsible: boolean; collapsed: boolean;

        sectionId?: string;
        flowLabel?: string;
    })[];
    controls: {
        showCompleted: boolean;
        completedCollapsed: boolean;
        collapsedSectionIds?: string[];
        canToggleCompleted: boolean;
        groupCompletedTasksLast: boolean;
        hasReorderTargets: boolean;
        label: string;
    };
};
export type NativeProjectDetailFilterView = NativeProjectDetailView & {
    filters: NativeListFilterView;
    chips: NativeListChip[];
    filterButtonLabel: string;
    empty: null | {
        message: string;
        hint: string;
        actionLabel: string | null;
        action: { filterEdit: { type: 'clear' } } | null;
    };
};
export type NativeProjectTaskOrderView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    projectId: string;
    readOnly: boolean;
    canReorder: boolean;
    sortBy: TaskSortBy;
    filters: ListFilterState;
    label: string;
    doneLabel: string;
    unavailableLabel: string;
    orderToken: string | null;
    total: number;
    items: (
        | { type: 'section'; id: string; sectionId: string | null; title: string; count: number; muted: boolean }
        | { type: 'task'; row: NativeTaskRow; sectionId: string | null; sequenceCue: ProjectSequenceTaskCue | null }
    )[];
};
export type NativeProjectDetailFilterOptions = {
    revision: string;
    viewRevision: string;
    projectId: string;
    picker: 'tokens';
    query: string;
    offset: number;
    total: number;
    items: TokenOption[];
};
export type NativeProjectNotes = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    projectId: string;
    readOnly: boolean;
    direction: 'ltr' | 'rtl';
    total: number;
    blocks: ResolvedMarkdownBlock[];
    markdownLabels: { deletedTask: string; deletedProject: string; copyCode: string };
};
export type NativeProjectNotesReferenceTarget = { kind: 'task' | 'project'; id: string };
type ProjectDetailCache = {
    readOnly: boolean;
    gettingStarted: NativeGettingStartedActions | null;
    groupCompletedTasksLast: boolean;
    hasReorderTargets: boolean;
    metadata: ProjectDetailsMetadata;
    items: ProjectTaskListItem[];
    cues: Map<string, ProjectSequenceTaskCue>;
    projectTitles: Map<string, string>;
};

export const sortAreasForDisplay = (areas: Area[]): Area[] => [...areas]
    .filter((area) => !area.deletedAt)
    .sort((a, b) => a.order !== b.order ? a.order - b.order : a.name.localeCompare(b.name));


type RowMetaOptions = Omit<TaskRowMetaInput, 'task' | 'lookup' | 'features' | 'language' | 'dateFormatting' | 't' | 'now'>;

const toNativeTaskRow = (task: Task, projectTitles: Map<string, string>, meta: NativeTaskRowMeta): NativeTaskRow => ({
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority ?? null,
    dueDate: task.dueDate ?? null,
    startTime: task.startTime ?? null,
    isFocusedToday: task.isFocusedToday === true,
    projectTitle: task.projectId ? projectTitles.get(task.projectId) ?? null : null,
    hasNotes: typeof task.description === 'string' && task.description.length > 0,
    revealDate: null,
    revealLabel: null,
    laterToday: false,
    taskRevision: taskRevisionOf(task),
    meta,
});

const toNativeProjectRow = (
    project: Project,
    summaries: ReturnType<ReturnType<typeof useTaskStore.getState>['getDerivedState']>['projectTaskSummaryById'],
    focusedProjectCount: number,
    t: (key: string) => string,
    areaById: Map<string, Area>,
    themePreset?: string | null,
): NativeProjectRow => {
    const summary = summaries.get(project.id);
    const nextAction = summary?.nextAction;
    const activeTaskCount = summary?.activeTaskCount ?? 0;
    const isFocused = project.isFocused === true;
    return {
        id: project.id,
        title: project.title,
        status: project.status,
        projectRevision: revisionOf(project),
        ...getProjectRowStatus(project, t),
        isFocused,
        focusDisabled: !isFocused && focusedProjectCount >= MAX_FOCUSED_PROJECTS,
        color: getProjectAccentColor(project, areaById, themePreset) ?? null,
        activeTaskCount,
        nextActionId: nextAction?.id ?? null,
        nextActionTitle: nextAction?.title ?? null,
        focusedWithoutNextAction: isFocusedProjectMissingNextAction(project, summary),
    };
};

const fail = (code: NativeHostErrorCode, message: string): NativeHostResult<never> => ({
    ok: false,
    error: { code, message },
});
const hasLoadError = (message: string | null): boolean => (
    message?.startsWith('Failed to fetch data') === true || message === 'Storage request timed out. Try again.'
);
const isObjectRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);
const GLOBAL_SEARCH_FILTER_KEYS = new Set(['includeCompleted', 'includeReference', 'hideFutureTasks', 'selectedStatuses', 'selectedArea', 'selectedTokens', 'locationQuery', 'duePreset', 'scope']);
const isGlobalSearchFilterState = (value: unknown): value is GlobalSearchFilterState => (
    isObjectRecord(value)
    && Object.keys(value).every((key) => GLOBAL_SEARCH_FILTER_KEYS.has(key))
    && typeof value.includeCompleted === 'boolean'
    && typeof value.includeReference === 'boolean'
    && typeof value.hideFutureTasks === 'boolean'
    && Array.isArray(value.selectedStatuses)
    && value.selectedStatuses.every((status) => GLOBAL_SEARCH_STATUS_OPTIONS.includes(status))
    && typeof value.selectedArea === 'string'
    && Array.isArray(value.selectedTokens)
    && value.selectedTokens.length <= 500
    && value.selectedTokens.every((token) => typeof token === 'string')
    && (value.locationQuery === undefined || (typeof value.locationQuery === 'string' && value.locationQuery.length <= 2000))
    && GLOBAL_SEARCH_DUE_OPTIONS.includes(value.duePreset as DuePreset)
    && GLOBAL_SEARCH_SCOPE_OPTIONS.includes(value.scope as GlobalSearchScope)
);
const isValidEditorDate = (value: unknown): value is string => (
    typeof value === 'string'
    && safeParseDate(value) !== null
    && (DATE_ONLY_PATTERN.test(value) || (EDITOR_DATETIME_PATTERN.test(value) && hasTimeComponent(value)))
);
const normalizeEditorValue = (field: keyof NativeEditableFields, value: unknown): unknown => (
    value == null || (field === 'description' && value === '') ? null : value
);

const DRAFT_FIELD_SET = new Set<string>(TASK_DRAFT_FIELD_KEYS);

const UNSET_DRAFT_FIELDS = new Set<string>(['relativeStartOffset', 'viewSectionIds', 'timeSpentMinutes', 'repeatReminderMinutes', 'dueReminderLeadMinutes', 'startReminderLeadMinutes']);
const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isDraftDate = (value: unknown) => value === '' || isValidEditorDate(value);
const isUnsetOrMinutes = (value: unknown) => value === undefined
    || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
const isOneOf = (values: readonly unknown[]) => (value: unknown) => values.includes(value);

const DRAFT_VALUE_CHECKS: Record<TaskDraftField, (value: unknown) => boolean> = {
    title: isString,
    dueDate: isDraftDate,
    startTime: isDraftDate,
    relativeStartOffset: (value) => value === undefined || normalizeRelativeStartOffset(value) !== undefined,
    projectId: isString,
    sectionId: isString,
    viewSectionIds: (value) => value === undefined || (isObjectRecord(value) && Object.values(value).every(isString)),
    areaId: isString,
    completedAt: isDraftDate,
    status: isOneOf(TASK_EDITOR_STATUS_OPTIONS),
    focusedToday: isBoolean,
    contexts: isString,
    tags: isString,
    description: isString,
    location: isString,
    recurrence: (value) => value === '' || (isString(value) && isRecurrenceRule(value)),
    recurrenceStrategy: isOneOf(['strict', 'fluid']),
    recurrenceRRule: (value) => value === '' || (isString(value) && parseRRuleString(value).rule !== undefined),
    showFutureRecurrence: isBoolean,
    preserveChecklistOnRepeat: isBoolean,
    timeEstimate: (value) => value === '' || TIME_ESTIMATE_OPTIONS.includes(value as TimeEstimate)
        || (isString(value) && isCustomTimeEstimate(value as TimeEstimate)),
    timeSpentMinutes: isUnsetOrMinutes,
    priority: isOneOf(['', ...TASK_EDITOR_PRIORITY_OPTIONS]),
    energyLevel: isOneOf(['', ...TASK_EDITOR_ENERGY_LEVEL_OPTIONS]),
    assignedTo: isString,
    reviewAt: isDraftDate,
    dueReminderLeadMinutes: (value) => value === undefined || normalizeDueReminderLeadMinutes(value) !== undefined,
    startReminderLeadMinutes: (value) => value === undefined || normalizeStartReminderLeadMinutes(value) !== undefined,
    repeatReminderMinutes: isUnsetOrMinutes,
    suppressMindwtrReminders: isBoolean,
    reminderPolicy: (value) => normalizeTaskReminderPolicy(value) !== undefined,
};
const toDraftValues = (input: Record<string, unknown>): Partial<TaskDraft> => Object.fromEntries(
    Object.entries(input).map(([field, value]) => [field, value === null && UNSET_DRAFT_FIELDS.has(field) ? undefined : value]),
) as Partial<TaskDraft>;
const isSameDraftValue = (left: unknown, right: unknown): boolean => (
    left === right || JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
);


export type NativeTaskDraftEdit =

    | { type: 'fields'; patch: Partial<TaskDraft>; suggestedAreaId?: string; areaRequestText?: string }
    | { type: 'date'; field: TaskEditorDateField; value: string }

    | { type: 'pickDate'; field: TaskEditorDateField; date: string }

    | { type: 'pickTime'; field: TaskEditorDateField; time: string }

    | { type: 'relativeStart'; amount: number | string; unit: RelativeStartOffsetUnit }
    | { type: 'recurrence'; edit: NativeTaskDraftRecurrenceEdit }

    | { type: 'timeEstimate'; text: string }

    | { type: 'timeSpent'; text: string }

    | { type: 'backdatedCompletion'; completedAt: string; timeSpentText?: string }

    | { type: 'backdatedCompletion'; day: string; time: string; timeSpentText?: string };

export type NativeTaskDraftRecurrenceEdit =
    | Exclude<TaskDraftRecurrenceEdit, { kind: 'interval' } | { kind: 'weekdays' } | { kind: 'monthlyCustom' }>

    | { kind: 'interval'; text: string }

    | { kind: 'weekday'; day: RecurrenceWeekday }
    | { kind: 'month'; month: number }
    | { kind: 'limitMonths'; enabled: boolean }
    | { kind: 'monthlyCustom'; custom: TaskEditorMonthlyCustom; intervalText?: string };

const EDITOR_DATE_FIELDS: readonly string[] = ['startTime', 'dueDate', 'reviewAt'];
const RELATIVE_START_UNITS: readonly string[] = ['minute', 'hour', 'day', 'week'];
const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const isEditorDay = (value: unknown): value is string => (
    typeof value === 'string' && DATE_ONLY_PATTERN.test(value) && safeParseDate(value) !== null
);
const isInputText = (value: unknown): value is string => typeof value === 'string' && value.length <= 200;
const isMonthlyCustom = (value: unknown): value is TaskEditorMonthlyCustom => (
    isObjectRecord(value)
    && Number.isSafeInteger(value.interval) && (value.interval as number) >= 1 && (value.interval as number) <= 999
    && isOneOf(['date', 'nth', 'lastDay'])(value.mode)
    && isOneOf(['1', '2', '3', '4', '-1'])(value.ordinal)
    && (isOneOf(WEEKDAY_ORDER)(value.weekday) || value.weekday === 'WEEKDAY')
    && Array.isArray(value.monthDays) && value.monthDays.length <= 32
    && value.monthDays.every((day) => Number.isSafeInteger(day) && (day === -1 || (day >= 1 && day <= 31)))
);

const readTaskDraft = (value: unknown, source?: Task): TaskDraft | null => {
    if (!isObjectRecord(value) || Object.keys(value).some((field) => !DRAFT_FIELD_SET.has(field) && field !== 'dateInputBaseline')) return null;
    if (Object.prototype.hasOwnProperty.call(value, 'dateInputBaseline') && !isTaskDraftDateInputBaseline(value.dateInputBaseline)) return null;
    const draft = toDraftValues(value) as TaskDraft;
    if (!Object.prototype.hasOwnProperty.call(value, 'preserveChecklistOnRepeat')) draft.preserveChecklistOnRepeat = false;
    if (!Object.prototype.hasOwnProperty.call(value, 'reminderPolicy')) draft.reminderPolicy = getTaskReminderPolicy(draft);
    return TASK_DRAFT_FIELD_KEYS.every((field) => (
        (Object.prototype.hasOwnProperty.call(value, field) || UNSET_DRAFT_FIELDS.has(field) || field === 'reminderPolicy' || field === 'preserveChecklistOnRepeat')
        && ((field === 'status' && draft.status === 'archived') || DRAFT_VALUE_CHECKS[field](draft[field])
            || Boolean(source && !EDITOR_DATE_FIELDS.includes(field) && isSameDraftValue(draft[field], createTaskDraft(source)[field]))
            || Boolean(source && ['startTime', 'dueDate', 'reviewAt'].includes(field)
                && draft.dateInputBaseline?.taskId === source.id
                && draft.dateInputBaseline[field as 'startTime' | 'dueDate' | 'reviewAt'].raw === (source[field as 'startTime' | 'dueDate' | 'reviewAt'] ?? null)
                && draft.dateInputBaseline[field as 'startTime' | 'dueDate' | 'reviewAt'].input === source[field as 'startTime' | 'dueDate' | 'reviewAt']
                && draft[field] === source[field as 'startTime' | 'dueDate' | 'reviewAt']))
    )) ? draft : null;
};

const readRecurrenceEdit = (value: unknown, draft: TaskDraft, context: { task: Task; now: Date }): TaskDraftRecurrenceEdit | null => {
    if (!isObjectRecord(value)) return null;
    switch (value.kind) {
        case 'rule':
            return value.rule === '' || (isString(value.rule) && isRecurrenceRule(value.rule))
                ? { kind: 'rule', rule: value.rule as TaskDraft['recurrence'] }
                : null;
        case 'interval':
            return isInputText(value.text) ? { kind: 'interval', interval: parseRecurrenceIntervalInput(value.text) ?? 1 } : null;
        case 'weekday': {
            if (!isOneOf(WEEKDAY_ORDER)(value.day)) return null;
            const day = value.day as RecurrenceWeekday;
            const weekdays = getTaskDraftRecurrenceWeekdays(draft.recurrence, draft.recurrenceRRule);
            return {
                kind: 'weekdays',
                weekdays: weekdays.includes(day) ? weekdays.filter((entry) => entry !== day) : [...weekdays, day],
            };
        }
        case 'month': {
            if (!Number.isSafeInteger(value.month) || (value.month as number) < 1 || (value.month as number) > 12) return null;
            const months = getTaskDraftRecurrenceMonths(draft.recurrence, draft.recurrenceRRule);
            if (!canLimitRecurrenceMonths(draft.recurrence) && months.length === 0) return null;
            return { kind: 'months', months: toggleRecurrenceMonth(months, value.month as number) };
        }
        case 'limitMonths': {
            if (!isBoolean(value.enabled)) return null;
            const months = getTaskDraftRecurrenceMonths(draft.recurrence, draft.recurrenceRRule);
            if (!canLimitRecurrenceMonths(draft.recurrence) && months.length === 0) return null;
            if (!value.enabled) return { kind: 'months', months: undefined };
            return { kind: 'months', months: months.length > 0 ? months : [getTaskEditorRecurrenceDefaultMonth(draft, context.task, context.now)] };
        }
        case 'monthlyOnDay':
        case 'strategy':
            return { kind: value.kind };
        case 'ends':
            return isOneOf(['never', 'until', 'count'])(value.ends) ? { kind: 'ends', ends: value.ends as 'never' | 'until' | 'count' } : null;
        case 'count':
            return isInputText(value.text) ? { kind: 'count', text: value.text } : null;
        case 'until':
            return isEditorDay(value.date) ? { kind: 'until', date: value.date } : null;
        case 'monthlyCustom': {
            if (value.intervalText !== undefined && !isInputText(value.intervalText)) return null;
            const custom = value.intervalText === undefined || !isObjectRecord(value.custom)
                ? value.custom
                : { ...value.custom, interval: parseRecurrenceIntervalInput(value.intervalText) ?? 1 };
            return isMonthlyCustom(custom) ? { kind: 'monthlyCustom', custom } : null;
        }
        default:
            return null;
    }
};


const logAcceptedAIArea = () => {
    void logInfo('AI area suggestion applied to draft', { scope: 'ai', force: true, context: { releaseCheck: 'v1.3.10/ai-area-suggestion' } });
};

const applyNativeTaskDraftEdit = (
    draft: TaskDraft,
    edit: unknown,
    context: { task: Task; now: Date; formatDate: DateFormatter; defaultScheduleTime: string },
): TaskDraft | null => {
    if (!isObjectRecord(edit)) return null;
    const withPatch = (patch: Partial<TaskDraft> | null) => (patch ? applyTaskDraftPatch(draft, patch) : draft);
    const field = edit.field as TaskEditorDateField;
    switch (edit.type) {
        case 'fields': {
            if (!isObjectRecord(edit.patch)) return null;
            const fields = Object.keys(edit.patch) as TaskDraftField[];
            if (fields.some((key) => !DRAFT_FIELD_SET.has(key))) return null;
            const patch = toDraftValues(edit.patch);
            if (!fields.every((key) => DRAFT_VALUE_CHECKS[key](patch[key]))) return null;
            if (edit.suggestedAreaId !== undefined) {
                const area = resolveSuggestedArea(edit.suggestedAreaId, useTaskStore.getState().areas, draft);
                const textMatches = edit.areaRequestText === undefined || edit.areaRequestText === getTaskCopilotText(draft.title, draft.description);
                if (area && textMatches && !context.task.projectId && !context.task.areaId && !fields.includes('areaId') && !fields.includes('projectId')) {
                    logAcceptedAIArea();
                    return applyTaskDraftPatch(draft, { ...patch, areaId: area.id });
                }
            }
            return applyTaskDraftPatch(draft, patch);
        }
        case 'date':
            if (!EDITOR_DATE_FIELDS.includes(field) || !isDraftDate(edit.value)) return null;
            return withPatch(getTaskDraftDateEdit(field, edit.value as string));
        case 'pickDate': {
            if (!EDITOR_DATE_FIELDS.includes(field) || !isEditorDay(edit.date)) return null;
            const value = setTaskDraftDate(field, draft[field], safeParseDate(edit.date) as Date, context);
            return withPatch(getTaskDraftDateEdit(field, value));
        }
        case 'pickTime': {
            if (!EDITOR_DATE_FIELDS.includes(field) || typeof edit.time !== 'string' || !CLOCK_TIME_PATTERN.test(edit.time)) return null;
            const [hours, minutes] = edit.time.split(':').map(Number);
            const value = field === 'reviewAt'
                ? setTaskDraftReviewTime(draft.reviewAt, { hours, minutes }, context.formatDate, context.now)
                : setTaskDraftTime(draft[field], { hours, minutes }, null, context.now);
            return withPatch(getTaskDraftDateEdit(field, value));
        }
        case 'relativeStart': {
            if (!RELATIVE_START_UNITS.includes(edit.unit as string)
                || !(typeof edit.amount === 'number' || isInputText(edit.amount))) return null;
            const patch = getTaskDraftRelativeStartEdit(draft.dueDate, Number(edit.amount), edit.unit as RelativeStartOffsetUnit);

            if (patch?.relativeStartOffset && !normalizeRelativeStartOffset(patch.relativeStartOffset)) return null;
            return withPatch(patch);
        }
        case 'recurrence': {
            const recurrenceEdit = readRecurrenceEdit(edit.edit, draft, context);
            if (!recurrenceEdit) return null;
            return withPatch(editTaskDraftRecurrence(draft, recurrenceEdit, {
                weekdays: getTaskDraftRecurrenceWeekdays(draft.recurrence, draft.recurrenceRRule),
                defaultUntil: getTaskEditorRecurrenceDefaultUntil(draft, context.task, context.formatDate, context.now),
            }));
        }
        case 'timeEstimate': {
            if (!isInputText(edit.text)) return null;
            const timeEstimate = parseTaskEditorTimeEstimate(edit.text);
            return withPatch(timeEstimate === null ? null : { timeEstimate });
        }
        case 'timeSpent':
            return isInputText(edit.text) ? withPatch({ timeSpentMinutes: parseTaskEditorTimeSpent(edit.text) }) : null;
        case 'backdatedCompletion': {
            if (edit.timeSpentText !== undefined && !isInputText(edit.timeSpentText)) return null;
            const local = 'day' in edit || 'time' in edit;
            const completedAt = local ? resolvePickedCompletedAt(edit.day, edit.time) : edit.completedAt;
            if (local && (!completedAt || 'completedAt' in edit)) return null;
            const patch = resolveTaskEditorBackdatedCompletion({
                completedAt: completedAt as string,
                timeSpentText: edit.timeSpentText as string | undefined,
            });
            return patch ? applyTaskDraftPatch(draft, patch) : null;
        }
        default:
            return null;
    }
};


export const NATIVE_CONTRACT_SYNC_SCREEN_METHODS: ReadonlySet<string> = new Set([
    'openSyncSettings', 'closeSyncSettings', 'selectSyncBackend', 'saveSyncBackend', 'syncNow', 'testSyncConnection',
    'pickSyncFolder', 'connectDropbox', 'disconnectDropbox', 'runSyncEncryptionAction', 'answerSyncMissingFiles', 'continueSyncWithoutFiles',
]);


export const NATIVE_CONTRACT_NETWORK_READS: ReadonlySet<string> = new Set([
    'loadAIModels', 'requestTaskEditorCopilot', 'requestAICopilot', 'requestTaskEditorClarify', 'requestTaskEditorBreakdown',
    'requestInboxClarify', 'requestWeeklyReviewAnalysis', 'runAboutUpdateCheck', 'submitAboutFeedback', 'sendAboutHeartbeat', 'syncAboutAnalyticsOptOut',
    'testCalendarFeeds', 'loadExternalCalendarFeed', 'getProjectCalendarReferenceOptions',
]);


export const NATIVE_CONTRACT_UNGATED_METHODS: ReadonlySet<string> = new Set([
    ...NATIVE_CONTRACT_SYNC_SCREEN_METHODS, ...NATIVE_CONTRACT_NETWORK_READS,
]);


const NATIVE_CONTRACT_PROMISE_COMMANDS: ReadonlySet<string> = new Set([
    'setFocusGroupBy', 'setFocusSortBy', 'saveFocusFilter', 'removeFocusFilterCriterion', 'deleteFocusFilter', 'moveFocusFilter', 'reorderFocus',
]);

const settingsThemePreset = (): string | undefined => themeDescriptor(useTaskStore.getState().settings.theme)?.statusPreset ?? undefined;

export function createNativeHostContract(options: {
    syncSettings?: NativeSyncSettingsHost;
    registerSyncSettingsRetirementStatus?: (read: () => NativeSyncSettingsSettlement) => void;
    calendar?: NativeCalendarHost;
    ai?: NativeAIHost;

    about?: NativeAboutHost;
    analyticsAbout?: NativeAboutHost;

    startupPromptHost?: NativeStartupPromptHost;

    attachments?: NativeAttachmentsHost;

    reminderPlatform?: 'android' | 'ios';
    replayTokens?: NativeReplayTokens;

    persistentCapture?: NativePersistentCaptureHost;

    focusModelCache?: boolean;

    projectPickerGroups?: boolean;

    repeatingProjectCompletion?: boolean;

    boardCardOrder?: boolean;

    savedFilterTaskOrder?: boolean;
} = {}) {

    startNativeRequestSession();
    configureTaskReopenSnapshotStorage(null);
    setNativeReplayTokens(options.replayTokens ?? 'optional');
    const processId = generateUUID();
    let language: Language = 'en';
    let systemLocale: string | null = null;
    let systemDateFormat: string | null = null;
    const localeRevision = () => (systemDateFormat ? `${systemLocale ?? ''}|${systemDateFormat}` : systemLocale ?? '');
    let baseTranslate = getTranslator(language);
    const translate: TranslateFn = (key) => baseTranslate(key.startsWith('priority.')
        ? resolvePriorityLabelKey(key, resolveFeatureFlags(useTaskStore.getState().settings).matrix)
        : key);
    let readyAdapter: StorageAdapter | null = null;
    let generation = 0;
    let lastTasks = useTaskStore.getState()._allTasks;
    let lastProjects = useTaskStore.getState()._allProjects;
    let lastSections = useTaskStore.getState()._allSections;
    let lastAreas = useTaskStore.getState()._allAreas;
    let lastPeople = useTaskStore.getState()._allPeople;
    let lastSortBy = resolveNonDoneTaskSortBy(useTaskStore.getState().settings.taskSortBy, useTaskStore.getState().settings);
    let lastSettings = useTaskStore.getState().settings;
    let settingsGeneration = 0;
    let cachedRevision = '';
    let cachedInbox: Task[] = [];
    let cachedProjectTitles = new Map<string, string>();
    let cachedFocusKey = '';


    let cachedFocusBuiltAt = 0;
    let cachedFocusValidUntil = 0;

    let focusModelBuilds = 0;
    let cachedFocusSections: CachedFocusSection[] = [];
    let cachedFocusModel: FocusControlsModel | null = null;
    let cachedFocusProjectTitles = new Map<string, string>();
    let cachedRevealDates = new Map<string, Date>();
    let cachedLaterTodayIds = new Set<string>();
    let cachedDeadlineBoosts = new Map<string, ProjectDeadlineBoost>();
    let cachedReviewProjects: Project[] = [];
    let cachedProjectsRevision = '';
    let cachedProjects: NativeProjectsView | null = null;
    let cachedProjectsInventory: NativeFilteredProjectsView['tagInventory'] | null = null;
    let cachedFilteredProjects: NativeFilteredProjectsView | null = null;
    let cachedProjectDetailKey = '';
    let cachedProjectDetail: ProjectDetailCache | null = null;
    let cachedTokenCatalog: { tasks: Task[]; taxonomy: AppSettings['taxonomy']; tokens: ReturnType<typeof getTaskTokenCatalog> } | null = null;
    let cachedMarkdownLookup: { tasks: Task[]; projects: Project[]; lookup: ReturnType<typeof createMarkdownLinkLookup> } | null = null;
    const retainedTokenCatalog = (tasks: Task[], taxonomy: AppSettings['taxonomy']) => {
        if (cachedTokenCatalog?.tasks === tasks && cachedTokenCatalog.taxonomy === taxonomy) return cachedTokenCatalog.tokens;
        const tokens = getTaskTokenCatalog(tasks, taxonomy);
        cachedTokenCatalog = { tasks, taxonomy, tokens };
        return tokens;
    };
    let cachedProjectNotesKey = '';
    let cachedProjectNotesBlocks: ResolvedMarkdownBlock[] | null = null;
    useTaskStore.subscribe((state) => {
        if (hasLoadError(state.error)) readyAdapter = null;
    });

    const readiness = (): NativeHostResult<null> => {
        const state = useTaskStore.getState();
        if (readyAdapter && (getStorageAdapter() !== readyAdapter || hasLoadError(state.error))) readyAdapter = null;
        if (!readyAdapter || readyAdapter === noopStorage || state.isLoading) {
            return fail('NOT_READY', 'Native storage has not been loaded and validated');
        }
        return { ok: true, value: null };
    };

    const revision = () => {
        const state = useTaskStore.getState();
        const sortBy = resolveNonDoneTaskSortBy(state.settings.taskSortBy, state.settings);
        if (state._allTasks !== lastTasks || state._allProjects !== lastProjects
            || state._allSections !== lastSections || state._allAreas !== lastAreas
            || state._allPeople !== lastPeople || sortBy !== lastSortBy) {
            generation += 1;
            lastTasks = state._allTasks;
            lastProjects = state._allProjects;
            lastSections = state._allSections;
            lastAreas = state._allAreas;
            lastPeople = state._allPeople;
            lastSortBy = sortBy;
        }
        return `${processId}:${generation}`;
    };

    const settingsRevision = () => {
        const settings = useTaskStore.getState().settings;
        if (settings !== lastSettings) {
            settingsGeneration += 1;
            lastSettings = settings;
        }
        return settingsGeneration;
    };


    const displayRevision = (now: Date) => (
        `${settingsRevision()}:${language}:${localeRevision()}:${formatLocalDate(now)}:${Math.floor(now.getTime() / 60_000)}`
    );

    const focusRevision = (now: Date) => `${revision()}:${displayRevision(now)}`;

    const projectMutationRevision = () => `${revision()}:${settingsRevision()}:${language}`;
    const readProjectsView = (rawTagFilter: string | null): NativeProjectsView | NativeFilteredProjectsView => {
        const currentRevision = projectMutationRevision();
        if (cachedProjectsRevision !== currentRevision) {
            cachedProjectsRevision = currentRevision;
            cachedProjects = null;
            cachedProjectsInventory = null;
            cachedFilteredProjects = null;
        }
        if (rawTagFilter === null && cachedProjects) return cachedProjects;
        if (rawTagFilter !== null && cachedFilteredProjects?.tagFilter === rawTagFilter) return cachedFilteredProjects;
        if (rawTagFilter === '__all__' && cachedProjects && cachedProjectsInventory) {
            cachedFilteredProjects = { ...cachedProjects, tagFilter: rawTagFilter, tagInventory: cachedProjectsInventory };
            return cachedFilteredProjects;
        }
        const state = useTaskStore.getState();
        const orderedAreas = sortAreasForDisplay(state.areas);
        const areaById = new Map(orderedAreas.map((area) => [area.id, area]));
        const { projectTaskSummaryById: summaries, focusedProjectCount } = state.getDerivedState();
        const tagFilter: ProjectTagFilter = rawTagFilter === null || rawTagFilter === '__all__'
            ? { kind: 'all' }
            : rawTagFilter === '__none__' ? { kind: 'untagged' } : { kind: 'tag', value: rawTagFilter };
        const groups = buildProjectGroups({
            projects: state.projects,
            orderedAreas,
            areaFilter: resolveAreaFilterSelection(state.settings.filters, orderedAreas),
            tagFilter,
            pinFocused: true,
        });
        const activeThemePreset = settingsThemePreset();
        const toNativeGroup = (group: ProjectAreaGroup): NativeProjectGroup => {
            const area = group.areaId ? areaById.get(group.areaId) : undefined;
            return {
                areaId: area?.id ?? null,
                areaName: area?.name ?? null,
                areaColor: area?.color ? themeAccentDisplayColor(area.color, activeThemePreset) : null,
                areaIcon: area?.icon ?? null,
                projects: group.projects.map((project) => toNativeProjectRow(project, summaries, focusedProjectCount, translate, areaById, activeThemePreset)),
            };
        };
        const view: NativeProjectsView = {
            version: NATIVE_HOST_CONTRACT_VERSION,
            revision: currentRevision,
            active: groups.active.map(toNativeGroup),
            deferred: groups.deferred.map(toNativeGroup),
            archived: groups.archived.map(toNativeGroup),
        };
        if (rawTagFilter === null || rawTagFilter === '__all__') {
            cachedProjects = view;
            cachedProjectsInventory = groups.tagInventory;
        }
        if (rawTagFilter === null) return view;
        cachedFilteredProjects = { ...view, tagFilter: rawTagFilter, tagInventory: groups.tagInventory };
        return cachedFilteredProjects;
    };


    const dateFormatting = (): DateFormattingConfig => {
        const settings = useTaskStore.getState().settings;
        return {
            language: settings.language || language,
            dateFormat: settings.dateFormat,
            calendarSystem: settings.calendarSystem,
            timeFormat: settings.timeFormat,
            systemLocale,
            ...(systemDateFormat ? { systemDateFormat } : {}),
        };
    };


    let appliedDateFormatting = '';
    const applyDateFormatting = () => {
        const config = dateFormatting();
        const key = JSON.stringify(config);
        if (key === appliedDateFormatting) return;
        appliedDateFormatting = key;
        configureDateFormatting(config);
    };
    useTaskStore.subscribe((state, previous) => {
        if (state.settings !== previous.settings) applyDateFormatting();
    });

    const rowMeta = (task: Task, now: Date, options: RowMetaOptions = {}): NativeTaskRowMeta => {
        const state = useTaskStore.getState();
        const features = resolveTaskRowFeatures(state.settings);
        const base = {
            ...buildTaskRowMeta({
                ...options,
                task,
                lookup: resolveTaskRowLookup(task, state.projects, state.areas, state._sectionsById),
                features,
                language,
                dateFormatting: dateFormatting(),
                t: translate,
                now,
                themePreset: settingsThemePreset(),
            }),
            validUntil: getTaskRowMetaValidUntil(task, now, features, options),
        };
        if (state.settings.gtd?.taskEditor?.hidden?.includes('status')) base.statusLabel = null;
        if (!base.descriptionPreview) return base;
        if (cachedMarkdownLookup?.tasks !== state._allTasks || cachedMarkdownLookup.projects !== state._allProjects) {
            cachedMarkdownLookup = {
                tasks: state._allTasks,
                projects: state._allProjects,
                lookup: createMarkdownLinkLookup(state._allTasks, state._allProjects),
            };
        }
        return {
            ...base,
            description: {
                inline: resolveMarkdownInline(base.descriptionPreview, cachedMarkdownLookup.lookup),
                labels: {
                    deletedTask: tFallback(translate, 'markdown.referenceDeletedTask', 'deleted task'),
                    deletedProject: tFallback(translate, 'markdown.referenceDeletedProject', 'deleted project'),
                },
            },
        };
    };


    const focusSections = (now: Date, controls: FocusControlState | null): CachedFocusSection[] => {

        let zone: string | null = null;
        try {
            zone = `${now.getTimezoneOffset()}/${new Intl.DateTimeFormat().resolvedOptions().timeZone}/${formatLocalDate(now)}`;
        } catch {                         }
        const key = `${revision()}:${settingsRevision()}:${language}:${localeRevision()}:${zone}\u0000${controls ? paramsKey(controls) : 'flat'}`;
        const nowMs = now.getTime();
        if (options.focusModelCache === false || zone === null || cachedFocusKey !== key
            || !(nowMs >= cachedFocusBuiltAt && nowMs < cachedFocusValidUntil)) {
            focusModelBuilds += 1;
            const state = useTaskStore.getState();
            const formatDate = createDateFormatter(dateFormatting());
            const model = buildFocusControlsModel({
                state: controls ?? DEFAULT_FOCUS_CONTROL_STATE,
                tasks: state.tasks,
                projects: state.projects,
                areas: state.areas,
                sections: state.sections,
                settings: state.settings,
                now,
                t: translate,
                formatDate: (value) => formatDate(value, 'P', value),
            });
            const groupBy = controls ? model.perspective.effectiveGroupBy : 'none';
            const matrix = groupBy === 'matrix';
            const lists = matrix ? mergeFocusMatrixLists(model.lists, {
                projects: state.projects,
                sortBy: model.perspective.effectiveSortBy,
                prioritiesEnabled: model.prioritiesEnabled,
                sortOrder: model.filter.activeSavedFilter?.sortOrder,
                taskOrder: model.taskOrder,
            }) : model.lists;
            const schedule = splitTodayTasksByStartTime(lists.schedule, now);
            cachedDeadlineBoosts = lists.projectDeadlineBoosts;
            cachedReviewProjects = model.reviewProjects;
            cachedLaterTodayIds = new Set(schedule.laterToday.map((task) => task.id));
            cachedFocusSections = buildFocusTaskSections(lists, (key) => {
                const value = translate(key);
                return value === key ? undefined : value;
            }, model.selection.globalCount, matrix).map((unmarked): CachedFocusSection => {
                const section = { ...unmarked, keepsOpen: holdsOverdueOrDueTodayWork(unmarked.items, now) };
                if (section.key === 'focus') return { ...section, total: model.selection.globalCount, groups: null };
                const grouped = (axis: string, built: FocusListItem[]): CachedFocusSection => {
                    const items: Task[] = [];
                    const groups: NativeFocusGroup[] = [];
                    for (const item of built) {
                        if (item.type === 'task') items.push(item.task);
                        else groups.push({ id: item.id, title: item.title, count: item.count, muted: item.muted === true,
                            dotColor: item.dotColor ?? null, start: items.length, axis, collapsed: false,
                            ...(item.description ? { description: item.description } : {}) });
                    }
                    return { ...section, items, total: section.items.length, groups };
                };

                if (section.key === 'schedule') return grouped('schedule', buildFocusScheduleItems(schedule, translate));
                if (section.key !== 'next' || groupBy === 'none') return { ...section, total: section.items.length, groups: null };
                return grouped(groupBy, buildFocusNextItems({
                    groupBy,
                    tasks: section.items,
                    projects: state.projects,
                    areas: state.areas,
                    t: translate,

                    theme: themeDescriptor(state.settings.theme)?.statusPreset ?? 'default',
                    ...(matrix ? { matrix: { now, includeStartDates: state.settings.gtd?.focusIncludeStartDates !== false } } : {}),
                }));
            });
            cachedFocusProjectTitles = new Map(state.projects.map((project) => [project.id, project.title]));
            cachedRevealDates = new Map(model.pools.upcoming.map(({ task, appearsAt }) => [task.id, appearsAt]));
            cachedFocusModel = model;
            const validUntil = getFocusModelValidUntil({ tasks: state.tasks, projects: state.projects, now });
            cachedFocusBuiltAt = nowMs;
            cachedFocusValidUntil = validUntil ?? nowMs;
            cachedFocusKey = key;
        }
        return cachedFocusSections;
    };


    const focusModel = (controls: FocusControlState | null, now: Date): { model: FocusControlsModel; revision: string } => {
        focusSections(now, controls);
        const currentRevision = `${focusRevision(now)}:${focusModelBuilds}`;
        const model = cachedFocusModel as FocusControlsModel;
        return { model, revision: controls ? `${currentRevision}:${paramsKey(model.filter.state)}` : currentRevision };
    };


    const savedFilterTaskOrder = options.savedFilterTaskOrder === true;

    const shownFocusTasks = (controls: FocusControlState, now: Date): Task[] => (
        focusSections(now, controls).filter((section) => section.key !== 'upcoming').flatMap((section) => section.items)
    );

    const readFocusControls = (input: { controls?: unknown; controlEdit?: unknown }, now: Date): { controls: FocusControlState | null } | null => {
        if (input.controls === undefined && input.controlEdit === undefined) return { controls: null };
        const read = readNativeFocusControls(input.controls);
        if (!read) return null;
        const controls = withSyncedFocusSort(read, useTaskStore.getState().settings);
        if (input.controlEdit === undefined) return { controls };
        const edit = readNativeFocusControlEdit(input.controlEdit);
        if (!edit) return null;
        const { model } = focusModel(controls, now);
        const next = applyFocusControlEdit({
            state: model.filter.state,
            activeSavedFilter: model.filter.activeSavedFilter,
            effectiveSortBy: model.perspective.effectiveSortBy,
        }, edit, model.savedFilters, useTaskStore.getState().settings.savedFilters);
        return next ? { controls: next } : null;
    };


    const windowGroups = (section: CachedFocusSection, offset: number, limit: number) => (
        section.groups?.filter(({ start }) => start >= offset
            && (start < offset + limit || (start === section.items.length && offset + limit >= start))) ?? null
    );


    const foldFocusSection = (section: CachedFocusSection, folds: ReadonlySet<string>): CachedFocusSection => {
        const { groups } = section;
        if (!groups?.some((group) => folds.has(group.id))) return section;
        const items: Task[] = section.items.slice(0, groups[0].start);
        const kept: NativeFocusGroup[] = [];
        groups.forEach((group, index) => {
            const collapsed = folds.has(group.id);
            kept.push({ ...group, start: items.length, collapsed });
            if (!collapsed) items.push(...section.items.slice(group.start, groups[index + 1]?.start ?? section.items.length));
        });
        return { ...section, items, groups: kept };
    };


    const foldedFocusSections = (now: Date, controls: FocusControlState | null, folds: ReadonlySet<string> | null) => (
        focusSections(now, controls).map((section) => (!folds ? (section.key === 'schedule' ? { ...section, groups: null } : section)
            : folds.size === 0 ? section : foldFocusSection(section, folds)))
    );

    const foldsRevision = (folds: ReadonlySet<string> | null) => (!folds?.size ? '' : `${FOCUS_FOLDS_REVISION_PART}${paramsKey([...folds].sort())}`);

    const focusRows = (section: CachedFocusSection, offset: number, limit: number, now: Date): NativeTaskRow[] => {
        const formatDate = createDateFormatter(dateFormatting());
        const blockedLabel = section.key === 'upcoming'
            ? getFocusStarBlockedText(translate, { blockedReason: 'deferred' }, normalizeFocusTaskLimit(useTaskStore.getState().settings.gtd?.focusTaskLimit))
            : null;
        const groupAt = (index: number) => {
            let found: NativeFocusGroup | undefined;
            for (const group of section.groups ?? []) {
                if (group.start > index) break;
                found = group;
            }
            return found;
        };
        return section.items.slice(offset, offset + limit).map((task, index) => {
            const appearsAt = section.key === 'upcoming' ? cachedRevealDates.get(task.id) : undefined;
            const laterToday = section.key === 'schedule' && cachedLaterTodayIds.has(task.id);
            const group = groupAt(offset + index);
            return {
                ...toNativeTaskRow(task, cachedFocusProjectTitles, rowMeta(task, now, {
                    relativeScheduleDates: true,
                    groupShows: group && taskGroupShows(group.axis, group.id),
                    projectDeadlineLabel: getProjectDeadlineBoostLabel(
                        cachedDeadlineBoosts.get(task.id),
                        (key, fallback) => tFallback(translate, key, fallback),
                    ),
                })),
                revealDate: appearsAt ? formatLocalDate(appearsAt) : null,
                revealLabel: appearsAt ? formatDate(appearsAt, 'P') : null,
                laterToday,
                laterTodayLabel: laterToday ? formatDate(task.startTime, 'p') : null,
                focusBlockedLabel: blockedLabel && !isTaskFutureFocusCandidate(task, now) ? blockedLabel : null,
            };
        });
    };


    const canCompleteProject = (project: Pick<Project, 'repeatAfterCount'>) =>
        !project.repeatAfterCount || options.repeatingProjectCompletion === true;

    const projectTaskSources = (projectId: string, showCompleted: boolean) => {
        const state = useTaskStore.getState();
        const data = { tasks: state._allTasks, projects: state._allProjects, sections: state._allSections,
            areas: state._allAreas, settings: state.settings };
        const sources = nativeProjectTaskSources(data, projectId, showCompleted);
        return sources ? { ...sources, state, data } : null;
    };

    const projectDetail = (projectId: string, currentRevision: string, showCompleted = false, completedCollapsed = false,
        filter?: { resolved: ResolvedListFilter; sheetOpen: boolean; collapsedSectionIds?: string[] }): ProjectDetailCache | null => {
        const key = JSON.stringify([currentRevision, projectId, showCompleted, completedCollapsed, filter?.resolved.state, filter?.sheetOpen]);
        if (cachedProjectDetailKey === key && cachedProjectDetail) return cachedProjectDetail;
        const sources = projectTaskSources(projectId, showCompleted);
        if (!sources) return null;
        const { state, project, options, projectTasks } = sources;
        const projectSortBy = resolveTaskSortByForFeatures(project.taskSortBy ?? 'default', state.settings);
        const model = nativeProjectTaskModel(sources.data, sources, completedCollapsed, filter?.resolved, translate, filter?.collapsedSectionIds);
        const area = state.areas.find((candidate) => candidate.id === project.areaId);
        cachedProjectDetail = {
            readOnly: options.readOnly,
            gettingStarted: isGettingStartedProject(project, projectTasks) ? {
                text: translate('onboarding.tryWorkflow'),
                actions: ([['capture', 'onboarding.captureAction'], ['inbox', 'starter.processInbox.check1'], ['focus', 'starter.focus.check1']] as const)
                    .map(([id, label]) => ({ id, label: translate(label) })),
                guide: { label: translate('onboarding.readGuide'), url: getDocsGuideUrl('start/getting-started', language, 'basic-workflow') },
            } : null,
            groupCompletedTasksLast: options.groupCompletedTasksLast,
            hasReorderTargets: model.sections.length > 1 || model.items.some((item) => item.type === 'section'
                ? item.collapsed && !item.synthetic && item.count > 0
                : item.task.status !== 'reference' && !(options.groupCompletedTasksLast && isTaskFinished(item.task))),
            metadata: getProjectDetailsPresentation(project, {
                isArchivedProject: project.status === 'archived',
                areaName: area?.name || tFallback(translate, 'projects.noArea', 'No Area'),
                sections: getProjectSectionsForView(project, state.sections, state._allSections),
                t: translate,
            }),
            items: model.items,

            cues: projectSortBy === 'default'
                ? getSequentialProjectTaskCues(project, projectTasks, getProjectSectionsForView(project, state.sections, state._allSections))
                : new Map(),
            projectTitles: new Map(state.projects.map((candidate) => [candidate.id, candidate.title])),
        };
        cachedProjectDetailKey = key;
        return cachedProjectDetail;
    };

    const readProjectDetail = (
        projectId: string, offset: number, limit: number, currentRevision: string, now: Date,
        showCompleted = false, completedCollapsed = false, filter?: { resolved: ResolvedListFilter; sheetOpen: boolean; collapsedSectionIds?: string[] },
    ): NativeHostResult<{ value: NativeProjectDetail; cache: ProjectDetailCache }> => {
        const detail = projectDetail(projectId, currentRevision, showCompleted, completedCollapsed, filter);
        if (!detail) return fail('TASK_NOT_FOUND', 'Project not found');
        const savedProject = useTaskStore.getState()._projectsById.get(projectId);
        if (!savedProject) return fail('TASK_NOT_FOUND', 'Project not found');
        return { ok: true, value: {
            cache: detail,
            value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision: currentRevision,
                mutationRevision: projectMutationRevision(),
                projectId,
                projectRevision: revisionOf(savedProject),
                readOnly: detail.readOnly,
                ...(!detail.readOnly && !canCompleteProject(savedProject) ? { completionBlocked: true } : {}),
                metadata: detail.metadata,

                ...(detail.gettingStarted ? { gettingStarted: detail.gettingStarted } : {}),
                total: detail.items.length,
                items: detail.items.slice(offset, offset + limit).map((item): NativeProjectDetailItem => (
                    item.type === 'section'
                        ? { type: 'section', id: item.id, title: item.title, count: item.count, muted: item.muted === true }
                        : {
                            type: 'task',

                            row: toNativeTaskRow(item.task, detail.projectTitles, rowMeta(item.task, now, {
                                hideProjectMeta: true,
                                sequenceCue: detail.cues.get(item.task.id),
                                sequenceLabel: tFallback(translate, 'projects.availableNextAction', 'Available next action'),
                            })),
                            sectionId: item.reorderSectionId ?? null,
                            sequenceCue: detail.cues.get(item.task.id) ?? null,
                        }
                )),
            },
        } };
    };

    const projectDetailView = (
        value: NativeProjectDetail, cache: ProjectDetailCache, offset: number,
        showCompleted: boolean, completedCollapsed: boolean, collapsedSectionIds?: string[],
    ): NativeProjectDetailView => ({
        ...value,
        items: value.items.map((item, index) => {
            if (item.type !== 'section') return item;
            const source = cache.items[offset + index];
            return { ...item, collapsible: source.type === 'section' && source.collapsible === true,
                collapsed: source.type === 'section' && source.collapsed === true,
                ...(collapsedSectionIds !== undefined && source.type === 'section' && !source.synthetic ? { sectionId: source.id } : {}),
                ...(source.type === 'section' && source.flowLabel ? { flowLabel: source.flowLabel } : {}) };
        }),
        controls: {
            showCompleted,
            completedCollapsed,
            ...(collapsedSectionIds === undefined ? {} : { collapsedSectionIds }),
            canToggleCompleted: !cache.readOnly,
            groupCompletedTasksLast: cache.groupCompletedTasksLast,
            hasReorderTargets: cache.hasReorderTargets,
            label: showCompleted
                ? tFallback(translate, 'common.hideCompleted', 'Hide completed')
                : tFallback(translate, 'common.showCompleted', 'Show completed'),
        },
    });

    const projectFilterData = (
        projectId: string, showCompleted: boolean, completedCollapsed: boolean,
        filters: ListFilterState, filterEdit: ListFilterEdit | undefined, sheetOpen: boolean, now: Date, collapsedSectionIds?: string[],
    ) => {
        const sources = projectTaskSources(projectId, showCompleted);
        if (!sources) return null;
        const visibility = nativeProjectFilterVisibility(sources, sources.state.settings);
        const resolve = (state: ListFilterState) => resolveListFilterState(state, { visibility, t: translate });
        let resolved = resolve(filters);
        if (filterEdit) resolved = resolve(applyListFilterEdit(resolved.state, filterEdit));
        const options: ListFilterOptions = {
            tokens: sheetOpen
                ? getUsedTaskTokens(sources.filterableTasks, (task) => [...(task.contexts ?? []), ...(task.tags ?? [])], { includeAncestors: true })
                : Array.from(new Set([...resolved.state.tokens, ...resolved.state.excludedTokens])),
            projects: null,
            timeEstimates: [],
            visibility,
        };
        const tokens = tokenOptions(options, resolved.state);
        const viewRevision = JSON.stringify([
            projectId, showCompleted, completedCollapsed, resolved.state, sheetOpen, revision(), displayRevision(now),
            ...(collapsedSectionIds === undefined ? [] : [collapsedSectionIds]),
        ]);
        return { resolved, options, tokens, viewRevision };
    };

    const projectTaskOrderSnapshot = (projectId: string, showCompleted: boolean,
        filters: ListFilterState, now: Date) => {
        const data = projectFilterData(projectId, showCompleted, false, filters, undefined, false, now);
        const sources = projectTaskSources(projectId, showCompleted);
        if (!data || !sources) return null;
        const { state, project, options, projectTasks, filterableTasks } = sources;
        const projectSortBy = resolveTaskSortByForFeatures(project.taskSortBy ?? 'default', state.settings);
        const sortBy = resolveNonDoneTaskSortBy(projectSortBy, state.settings);
        const model = buildProjectTaskReorderModel({
            project, tasks: filterableTasks, visibleTasks: state.tasks,
            sections: state.sections, allSections: state._allSections,
            statusFilter: 'all', criteria: data.resolved.criteria, searchQuery: data.resolved.searchQuery,
            sortBy, projectOrder: options.enableProjectReorder, reorderMode: true,
            groupCompletedTasksLast: options.groupCompletedTasksLast, completedCollapsed: false, t: translate,
        });
        const sections = getProjectSectionsForView(project, state.sections, state._allSections);
        const tasks = state._allTasks.filter((task) => task.projectId === projectId && !task.deletedAt)
            .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const items = projectTaskOrderIdentities(model.items);
        const token = projectTaskOrderToken({ project, sections, tasks, sortBy, items });
        const canReorder = !options.readOnly && sortBy === 'default'
            && (model.groups.some((group) => group.tasks.length > 0) || sections.length > 1)
            && isNativeJsonWithinBytes(token);
        return { data, state, project, projectTasks, model, sections, tasks, items,
            sortBy, canReorder, token: canReorder ? token : null };
    };

    const save = async (): Promise<NativeHostResult<null>> => {
        const before = readiness();
        if (!before.ok) return before;
        try {
            await flushPendingSave();
            const after = readiness();
            if (!after.ok) return after;
            const failure = useTaskStore.getState().persistenceFailure;
            if (failure) return fail('SAVE_FAILED', failure.message);
            return { ok: true, value: null };
        } catch (error) {
            return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
        }
    };


    const draftSaves = new Map<string, { key: string; task: Task | undefined }>();
    const saveDraftWithoutRequest = async (
        id: string,
        key: string,
        write: () => Promise<NativeHostResult<{ id: string; draft: TaskDraft }> | NativeUnsavedWrite<{ id: string; draft: TaskDraft }>>,
    ): Promise<NativeHostResult<{ id: string; draft: TaskDraft }>> => {
        const lastSave = draftSaves.get(id);
        if (lastSave && lastSave.task !== useTaskStore.getState()._tasksById.get(id)) draftSaves.delete(id);
        if (draftSaves.get(id)?.key !== key) {
            const written = await write();
            if (!written.ok && !('value' in written)) return written;
            draftSaves.delete(id);
            draftSaves.set(id, { key, task: useTaskStore.getState()._tasksById.get(id) });
            if (draftSaves.size > 50) draftSaves.delete(draftSaves.keys().next().value as string);
        }
        if (useTaskStore.getState().persistenceFailure) {
            try {
                await useTaskStore.getState().retryPersistence();
            } catch (error) {
                return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
            }
        }
        const saved = await save();
        if (!saved.ok) return saved;
        const task = useTaskStore.getState()._tasksById.get(id);
        return task ? { ok: true, value: { id, draft: createTaskDraft(task) } } : fail('TASK_NOT_FOUND', 'Task not found');
    };

    const receipts = createNativeRequestReceipts({
        save: async () => {
            if (useTaskStore.getState().persistenceFailure) {
                try {
                    await useTaskStore.getState().retryPersistence();
                } catch (error) {
                    return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
                }
            }
            return save();
        },
    });


    const isInArchivedProject = (task: Task): boolean => Boolean(task.projectId)
        && useTaskStore.getState()._allProjects.find((project) => project.id === task.projectId)?.status === 'archived';


    const taskEditorModel = (task: Task, draft: TaskDraft, now: Date, checklist?: ChecklistItem[], displayValues = false, mainFields = false): NativeTaskEditorModel => {
        const state = useTaskStore.getState();
        const derived = state.getDerivedState();
        const { allContexts, allTags } = derived;
        const focusTaskLimit = normalizeFocusTaskLimit(state.settings.gtd?.focusTaskLimit);
        const focusStar = resolveTaskEditorFocusStar(task, draft, {
            tasks: collectFocusEligibilityTasks(derived.activeTasksByStatus),
            projects: derived.projectMap,
            sections: state.sections,
            focusedCount: derived.focusedCount,
            focusTaskLimit,
            sequentialProjectIds: derived.sequentialProjectIds,
            sectionScopedProjectIds: derived.sequentialWithinSectionProjectIds,
            sequentialSectionKeys: derived.sequentialSectionKeys,
            now,
        });


    return {
            version: NATIVE_HOST_CONTRACT_VERSION,
            revision: `${revision()}:${displayRevision(now)}`,
            id: task.id,
            taskRevision: taskRevisionOf(task),
            readOnly: isInArchivedProject(task),
            canCancel: canCancelNativeTask(task, state._allProjects, isInArchivedProject(task)),
            canPreserveChecklistOnRepeat: task.taskMode !== 'list' && draft.status !== 'reference' && Boolean(draft.recurrence),
            canSkipOccurrence: canSkipNativeTaskOccurrence(task, state._allProjects, isInArchivedProject(task)),
            cancelLabel: task.recurrence
                ? tFallback(translate, 'task.cancelRecurringSeries', 'Cancel recurring series')
                : tFallback(translate, 'task.cancel', 'Cancel task'),
            captured: formatTaskCapturedDisplay({ createdAt: task.createdAt, now, language,
                formatDate: createDateFormatter(dateFormatting()), t: translate }),
            draft,
            backdatedCompletionStart: getTaskEditorBackdatedCompletionStart(task, draft),
            focusStar: { ...focusStar, blockedText: getFocusStarBlockedText(translate, focusStar, focusTaskLimit) },
            scheduleBase: getNativeTaskScheduleBase(task),
            recurrenceBase: getNativeTaskRecurrenceBase(task),
            ...buildTaskEditorModel({
                task,
                draft,
                groupDeferredProjects: options.projectPickerGroups === true,
                settings: state.settings,
                projects: state.projects,
                sections: state.sections,
                areas: state.areas,
                tasks: state.tasks,
                people: state.people,
                contexts: allContexts,
                tags: allTags,
                checklist,
                t: translate,
                now,
                formatDate: createDateFormatter(dateFormatting()),
                language,
                mainFields,
            }),
            ...(displayValues ? { displayValues: getTaskEditorDisplayValues({
                draft, projects: state.projects, sections: state.sections, areas: state.areas, t: translate,
                formatDate: createDateFormatter(dateFormatting()), now, language,
                chipMonthDay: createTaskEditorChipMonthDay(dateFormatting()),
            }), priorityChoices: getPriorityChoices(TASK_EDITOR_PRIORITY_OPTIONS, baseTranslate, resolveFeatureFlags(state.settings).matrix) } : {}),
        };
    };


    const menuRows: MenuViewDeps['rows'] = (tasks, now, groupShows, details) => {
        const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
        return tasks.map((task, index) => toNativeTaskRow(task, titles, rowMeta(task, now, { ...details, groupShows: groupShows?.[index] })));
    };
    const menuViewMethods = createMenuViewMethods({
        readiness,
        save,
        t: () => translate,
        formatDate: () => createDateFormatter(dateFormatting()),
        revision: (now) => `${revision()}:${displayRevision(now)}`,
        rows: menuRows,
        requestIdPattern: CAPTURE_ID_PATTERN,
    });
    const inboxViewMethods = createInboxViewMethods({
        readiness,
        t: () => translate,
        formatDate: () => createDateFormatter(dateFormatting()),
        revision: (now) => `${revision()}:${displayRevision(now)}`,

        rows: (tasks, now, groupShows) => {
            const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
            return tasks.map((task, index) => toNativeTaskRow(task, titles, rowMeta(task, now, { hideChecklistProgress: true, groupShows: groupShows?.[index] })));
        },
    });

    const bulkActionMethods = createBulkActionMethods({
        readiness, save, t: () => translate,
        formatDate: () => createDateFormatter(dateFormatting()),
        views: { ...menuViewMethods, ...inboxViewMethods,
            getProjectDetailFilterView: (input) => contract.getProjectDetailFilterView(input),
            getContextsView: (input) => contract.getContextsView(input as never),
            getReviewOverview: (input) => contract.getReviewOverview(input as never) },
        pickerRevision: () => `${revision()}:${settingsRevision()}:${language}:${localeRevision()}`,
    });

    const bulkSelectionShown = (request: { source: string; params: Record<string, unknown>; taskIds: string[]; taskRevisions: Record<string, string> }): boolean => {
        const view = bulkActionMethods.getBulkActions({ list: request.source as 'review' | 'contexts', params: request.params, taskIds: request.taskIds });
        return view.ok && view.value.selectedIds.length === request.taskIds.length
            && request.taskIds.every((id) => view.value.taskRevisions[id] === request.taskRevisions[id]);
    };

    const inboxProcessingMethods = createInboxProcessingMethods({
        readiness, save, receipts, t: () => translate, formatDate: () => createDateFormatter(dateFormatting()),
        language: () => language,
        revision: (now) => `${revision()}:${displayRevision(now)}`, groupDeferredProjects: options.projectPickerGroups === true,
        retainedTokenCatalog,
    });

    const taskChecklistMethods = createTaskChecklistSaveMethods({ readiness, save, receipts, language: () => language,
        validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value), isReadOnly: isInArchivedProject }, readTaskDraft);
    let self: Record<string, unknown> | null = null;
    const { isCalendarConfigured, ...calendarSettingsMethods } = createCalendarSettingsMethods({ readiness, save, t: () => translate,
        language: () => language, requestIdPattern: CAPTURE_ID_PATTERN, host: () => options.calendar ?? null });

    const listViewMethods = createListViewMethods({
        readiness, save, t: () => translate, formatDate: () => createDateFormatter(dateFormatting()),
        revision: (now) => `${revision()}:${displayRevision(now)}`,
        dataRevision: () => `${revision()}:${settingsRevision()}`,
        rowMeta: (task, now, groupShows) => rowMeta(task, now, { groupShows }),
        savedFilterTaskOrder,
    });

    const contract = {
        version: NATIVE_HOST_CONTRACT_VERSION,
        getTaskRowSwipeActions(input: NativeTaskRowSwipeActionsInput) { return nativeTaskRowSwipeActions(input, translate); },
        ...createProjectEditMethods({ readiness, save, contract: () => self ?? {}, t: () => translate }),
        ...createTaskDraftSaveMethods({ readiness, save, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value) }),
        ...createOwnedFileAddTaskDraftSaveMethods({ readiness, save, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value) }),
        ...createOwnedEditorFileAddTaskDraftSaveMethods({ readiness, save, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value) }),
        ...createOwnedEditorFileEditTaskDraftSaveMethods({ readiness, save, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value) }),
        ...createOwnedEditorCompleteTaskDraftSaveMethods({ readiness, save, receipts, language: () => language,
            validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value), isReadOnly: isInArchivedProject }),
        ...createTaskEditorResumeMethods({ readiness, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value),
            isReadOnly: isInArchivedProject }),
        ...createOwnedTaskEditorResumeMethods({ readiness, validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value),
            isReadOnly: isInArchivedProject }),
        ...taskChecklistMethods,
        ...createNativeWidgetCompletionMethods({ readiness, save, receipts, language: () => language,
            validateField: (field, value) => DRAFT_VALUE_CHECKS[field](value), isReadOnly: isInArchivedProject }),
        ...createReferenceProjectNextActionMethods({ readiness, save, t: () => translate, originMethods: taskChecklistMethods, canCompleteProject }),
        ...createTaskPromotionMethods({ readiness, save, isReadOnly: isInArchivedProject, t: () => translate }),

        ...createTaskToSectionMethods({ readiness, receipts, isReadOnly: isInArchivedProject }),

        ...createTaskEditorActionMethods({ readiness, save, receipts, contract: () => self ?? {}, t: () => translate }),
        ...inboxProcessingMethods,

        ...createAIMethods({
            readiness,
            save,
            t: () => translate,
            language: () => language,
            requestIdPattern: CAPTURE_ID_PATTERN,
            host: () => options.ai ?? null,
            readDraft: readTaskDraft,
            isReadOnly: isInArchivedProject,
            inboxStep: (input) => inboxProcessingMethods.getInboxProcessingStep(input),
        }),
        ...createTaskFocusMethods({ readiness, save, revision, t: () => translate }),
        ...listViewMethods,

        ...menuViewMethods,
        ...createPersonPageMethods({ readiness, t: () => translate, revision: (now) => `${revision()}:${displayRevision(now)}`, rows: menuRows }),

        ...createReviewViewMethods({
            readiness,
            save,
            canCompleteProject,
            t: () => translate,
            formatDate: () => createDateFormatter(dateFormatting()),
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            rows: (tasks, now) => {
                const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
                return tasks.map((task) => toNativeTaskRow(task, titles, rowMeta(task, now)));
            },
        }),

        ...createCalendarViewMethods({
            readiness,
            save,
            t: () => translate,
            dateFormatting,
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            dataRevision: () => `${revision()}:${settingsRevision()}`,
            rows: (tasks, now) => {
                const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
                return tasks.map((task) => toNativeTaskRow(task, titles, rowMeta(task, now)));
            },
        }),

        ...createQuickCaptureMethods({
            readiness,
            save,
            t: () => translate,
            formatDate: () => createDateFormatter(dateFormatting()),
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            requestIdPattern: CAPTURE_ID_PATTERN,
        }),

        ...createEntryPointMethods({ readiness, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN, attachments: () => options.attachments ?? null }),

        ...inboxViewMethods,

        ...bulkActionMethods,
        ...createInboxOrganizeDestinationCreateMethods({ readiness, save, getBulkActions: bulkActionMethods.getBulkActions }),
        ...createProjectOrganizeDestinationCreateMethods({ readiness, save, getBulkActions: bulkActionMethods.getBulkActions }),
        ...createBoardViewMethods({
            readiness,
            save,
            t: () => translate,
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            dataRevision: () => `${revision()}:${settingsRevision()}`,
            rows: (tasks, now) => {
                const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
                return tasks.map((task) => toNativeTaskRow(task, titles, rowMeta(task, now)));
            },
            requestIdPattern: CAPTURE_ID_PATTERN,
            cardOrder: options.boardCardOrder ?? true,
        }),

        ...createFocusControlMethods({
            readiness,
            save,
            t: () => translate,
            focusModel,
            shownFocusTasks,
            savedFilterTaskOrder,
            requestIdPattern: CAPTURE_ID_PATTERN,
        }),
        ...createSavedFilterTaskOrderMethods({
            readiness,
            save,
            requestIdPattern: CAPTURE_ID_PATTERN,
            enabled: savedFilterTaskOrder,
            focusTasks: (input) => {
                const now = new Date();
                const controls = readFocusControls({ controls: input }, now)?.controls;
                return controls ? { filter: focusModel(controls, now).model.filter.activeSavedFilter, tasks: shownFocusTasks(controls, now) } : null;
            },
            contextsTasks: (params) => listViewMethods.getContextsTasks(params),
        }),
        ...createTaskListSortMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: (key) => translate(key),
        }),
        ...createSomedaySectionCreateMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: (key) => translate(key),
        }),
        ...createSomedaySectionRenameMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: (key) => translate(key),
        }),
        ...createSomedayProjectSectionMoveMethods({ readiness, save }),
        ...createUnassignedAreaColorMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
        }),
        ...createSomedaySectionDeleteMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: (key) => translate(key),
        }),
        ...createSomedaySectionOrderMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
        }),
        ...createSomedaySectionTaskMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: (key) => translate(key),
        }),
        ...createSomedaySectionMoveMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: () => translate,
        }),
        ...createSomedaySectionBulkMoveMethods({
            readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: () => translate,
        }),
        ...createFocusOrderMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: () => translate,
            formatDate: (value, format, fallback) => createDateFormatter(dateFormatting())(value, format, fallback),
        }),
        ...createFocusSavedFilterMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            t: () => translate,
            formatDate: (value) => createDateFormatter(dateFormatting())(value, 'P', value),
        }),
        ...createSavedSearchWriteMethods({ readiness, save, t: (key) => translate(key) }),
        ...createAboutMethods({ readiness, t: () => translate, language: () => language, host: () => options.about ?? options.analyticsAbout ?? null }),

        ...createStartupPromptMethods({ readiness, save, t: () => translate, language: () => language, host: () => options.about ?? options.startupPromptHost ?? null }),
        ...createSettingsMethods({
            readiness,
            save,
            about: () => options.about ?? options.analyticsAbout ?? null,
            t: () => translate,
            language: () => language,
            systemLocale: () => systemLocale,
            dateFormatting,
            dataRevision: () => `${revision()}:${settingsRevision()}`,
            requestIdPattern: CAPTURE_ID_PATTERN,
            persistentCapture: () => options.persistentCapture ?? null,
            syncPlatform: () => options.syncSettings?.platform,
        }),

        ...createSyncSettingsMethods({
            registerRetirementStatus: options.registerSyncSettingsRetirementStatus,
            readiness,
            save,
            t: () => translate,
            language: () => language,
            systemLocale: () => systemLocale,
            dataRevision: () => `${revision()}:${settingsRevision()}`,
            requestIdPattern: CAPTURE_ID_PATTERN,
            host: () => options.syncSettings ?? null,
        }),

        ...calendarSettingsMethods,


        ...createTaskViewMethods({ readiness, save, t: () => translate, plainT: () => baseTranslate, dateFormatting, revision: () => `${revision()}:${settingsRevision()}:${language}:${localeRevision()}`, language: () => language, isReadOnly: isInArchivedProject, readDraft: readTaskDraft }),


        ...createMindSweepMethods({ readiness, save, t: () => translate, revision: (now) => `${revision()}:${displayRevision(now)}` }),
        ...createReviewProjectTaskMethods({ readiness, save, t: () => translate }),

        ...createProjectNextActionPromptMethods({ readiness, save, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN }),

        ...createTaskBackdateMethods({ readiness, save, t: () => translate, formatDate: () => createDateFormatter(dateFormatting()), requestIdPattern: CAPTURE_ID_PATTERN }),

        ...createTaskSwipeMethods({ readiness, save, t: () => translate, formatDate: () => createDateFormatter(dateFormatting()), requestIdPattern: CAPTURE_ID_PATTERN }),
        ...createLinkTitleMethods({ readiness, save, requestIdPattern: CAPTURE_ID_PATTERN }),
        ...createChecklistMoveMethods({ readiness, save, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN }),
        ...createTaskRowChecklistMethods({ readiness, save, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN }),
        ...createCaptureIngestMethods({ readiness, save, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN }),

        ...createReminderMethods({ readiness, save, language: () => language, requestIdPattern: CAPTURE_ID_PATTERN,
            reminderPlatform: options.reminderPlatform ?? 'android' }),

        ...createAttachmentMethods({ readiness, save, t: () => translate, requestIdPattern: CAPTURE_ID_PATTERN,
            isReadOnly: isInArchivedProject, host: () => options.attachments ?? null }),

        ...createCaptureModalMethods({
            readiness,
            save,
            t: () => translate,
            formatDate: () => createDateFormatter(dateFormatting()),
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            requestIdPattern: CAPTURE_ID_PATTERN,
            aiBound: () => Boolean(options.ai),
            attachments: () => options.attachments ?? null,
        }),

        ...createSavedSearchMethods({
            readiness,
            save,
            t: () => translate,
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            formatDate: () => createDateFormatter(dateFormatting()),
            rows: (tasks, now, groupShows) => {
                const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
                return tasks.map((task, index) => toNativeTaskRow(task, titles, rowMeta(task, now, { groupShows: groupShows?.[index] })));
            },
        }),

        ...createWidgetListMethods({
            readiness,
            t: () => translate,
            language: () => language,
            revision: (now) => `${revision()}:${displayRevision(now)}`,
            rows: (tasks, now) => {
                const titles = new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));
                return tasks.map((task) => toNativeTaskRow(task, titles, rowMeta(task, now)));
            },
        }),

        ...createProjectCreateMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas), t: () => translate }),

        ...createProjectFocusMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}` }),

        ...createProjectRenameMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}` }),

        ...createProjectFlowMethods({ readiness, save,
            revision: projectMutationRevision }),

        ...createProjectTaskSortMethods({ readiness, save,
            revision: projectMutationRevision, t: (key) => translate(key) }),

        ...createProjectNotesWriteMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectTagsWriteMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectAttachmentWriteMethods({ readiness, save,
            revision: projectMutationRevision, t: () => translate }),
        ...createProjectFileRemoveWriteMethods({ readiness, save,
            revision: projectMutationRevision, t: () => translate }),
        ...createProjectFileAddWriteMethods({ readiness, save, t: () => translate }),
        ...createProjectAvailabilityMethods({ readiness, save, revision: projectMutationRevision,
            host: () => options.attachments ?? null }),
        ...createProjectStatusMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createTrashProjectRestoreMethods({ readiness, save }),
        ...createTrashItemsRestoreMethods({ readiness, save }),
        ...createTrashItemsPurgeMethods({ readiness, save }),
        ...createProjectDeleteMethods({ readiness, save, t: () => translate }),
        ...createProjectDuplicateMethods({ readiness, save, t: () => translate }),
        ...createProjectToSectionMethods({ readiness, save, t: () => translate }),
        ...createSectionMoveToProjectMethods({ readiness, save, t: () => translate }),
        ...createSectionToProjectMethods({ readiness, save, t: () => translate }),
        ...createProjectLifecycleMethods({ readiness, save, canCompleteProject }),
        ...createArchivedTaskRestoreMethods({ readiness, save }),
        ...createArchivedTasksRestoreMethods({ readiness, save }),
        ...createReferenceTasksMoveMethods({ readiness, save }),
        ...createInboxTasksMoveMethods({ readiness, save, shown: bulkSelectionShown }),
        ...createProjectTasksMoveMethods({ readiness, save }),
        ...createReferenceTasksAddTagMethods({ readiness, save }),
        ...createInboxTasksAddTagMethods({ readiness, save, shown: bulkSelectionShown }),
        ...createProjectTasksAddTagMethods({ readiness, save }),
        ...createInboxTasksRemoveTagMethods({ readiness, save }),
        ...createProjectTasksRemoveTagMethods({ readiness, save }),
        ...createInboxTasksOrganizeMethods({ readiness, save, shown: bulkSelectionShown }),
        ...createProjectTasksOrganizeMethods({ readiness, save }),
        ...createReferenceTasksRemoveTagMethods({ readiness, save }),
        ...createArchivedTasksDeleteMethods({ readiness, save, t: () => translate, shown: bulkSelectionShown }),
        ...createTaskChecklistMoveMethods({ readiness, save, t: () => translate }),
        ...createProjectTasksDeleteMethods({ readiness, save, t: () => translate }),
        ...createProjectCalendarReferenceMethods({ readiness, save, revision: projectMutationRevision,
            formatDate: (reference) => projectCalendarReferenceDateLabel(reference, createDateFormatter(dateFormatting())),
            load: (input) => calendarSettingsMethods.loadExternalCalendarFeed(input), isCalendarConfigured }),
        ...createProjectDateMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectAreaMethods({ readiness, save,
            revision: projectMutationRevision,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas), t: () => translate }),
        ...createProjectSectionMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectSectionRenameMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectSectionDeleteMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectSectionOrderMethods({ readiness, save,
            revision: projectMutationRevision }),
        ...createProjectMoveMethods({ readiness, save, projectsView: readProjectsView }),
        ...createProjectTaskOrderMethods({ readiness, save,
            snapshot: (projectId, showCompleted, filters) => {
                const resolved = readFilterState(filters);
                if (!resolved || resolved.projects.length || resolved.timeEstimates.length) return null;
                const current = projectTaskOrderSnapshot(projectId, showCompleted, resolved, new Date());
                return current ? { canReorder: current.canReorder, token: current.token,
                    scope: { project: current.project, tasks: current.tasks, sections: current.sections,
                        settings: current.state.settings, items: current.items } } : null;
            } }),

        ...createPersonCreateMethods({ readiness, save }),
        ...createPersonEditMethods({ readiness, save }),
        ...createTaxonomyMethods({ readiness, save, t: () => translate }),
        ...createGeneralPreferenceMethods({ readiness, save,
            model: (settings, deviceTheme) => buildNativeGeneralSettingsModel(settings, {
                t: () => translate, language: () => language,
                systemLocale: () => systemLocale, dateFormatting,
            }, deviceTheme, undefined, true) }),
        ...createGtdWorkflowMethods({ readiness, save, t: () => translate }),
        ...createNotificationSettingsMethods({ readiness, save,
            model: (settings) => buildNotificationSettingsModel({ settings, language, systemLocale, t: translate }) }),
        ...createAppLockMethods({ readiness, save,
            model: (settings) => buildNativeGeneralSettingsModel(settings, {
                t: () => translate, language: () => language,
                systemLocale: () => systemLocale, dateFormatting,
            }) }),
        ...createPersonDeleteMethods({ readiness, save, t: () => translate }),

        ...createAreaCreateMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas) }),

        ...createAreaColorMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas) }),

        ...createAreaRenameMethods({ readiness, save }),

        ...createAreaOrderMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas) }),

        ...createAreaDeleteMethods({ readiness, save,
            revision: () => `${revision()}:${settingsRevision()}:${language}`,
            sortedAreas: () => sortAreasForDisplay(useTaskStore.getState().areas) }),

        getAreaFilter(): NativeHostResult<{ revision: string; label: string; summary: string; options: { id: string; label: string; color: string | null; state: 'included' | 'excluded' | 'none'; next: AreaFilterSelection }[] }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            const state = useTaskStore.getState();
            const areas = sortAreasForDisplay(state.areas);
            const selection = resolveAreaFilterSelection(state.settings.filters, areas);
            const value = areaFilterSelectionToValue(selection);
            const areaById = new Map(areas.map((area) => [area.id, area]));
            const areaName = (id: string) => id === AREA_FILTER_NONE
                ? translate('projects.noArea') : areaById.get(id)?.name ?? translate('projects.noArea');
            const isDefault = !isAreaFilterSelectionActive(selection);
            const summary = isDefault ? translate('projects.allAreas') : [
                selection.included.map(areaName).join(', '),
                selection.excluded.length ? `${tFallback(translate, 'filters.excluded', 'Excluded')}: ${selection.excluded.map(areaName).join(', ')}` : '',
            ].filter(Boolean).join(' · ');

            const label = isDefault ? translate('common.all')
                : value === AREA_FILTER_NONE ? translate('common.none')
                    : value !== AREA_FILTER_ALL ? areaName(value)
                        : [selection.included.length || '', selection.excluded.length ? `−${selection.excluded.length}` : '']
                            .filter(Boolean).join(' ');
            return { ok: true, value: {
                revision: `${revision()}:${settingsRevision()}:${language}`,
                label, summary,
                options: [
                    { id: AREA_FILTER_ALL, label: translate('projects.allAreas'), color: null, state: isDefault ? 'included' as const : 'none' as const, next: { included: [], excluded: [] } },
                    ...areas.map((area) => ({ id: area.id, label: area.name, color: area.color ?? null,
                        state: selection.included.includes(area.id) ? 'included' as const : selection.excluded.includes(area.id) ? 'excluded' as const : 'none' as const,
                        next: cycleAreaFilterSelection(selection, area.id),
                    })),
                    { id: AREA_FILTER_NONE, label: translate('projects.noArea'), color: null,
                        state: selection.included.includes(AREA_FILTER_NONE) ? 'included' as const : selection.excluded.includes(AREA_FILTER_NONE) ? 'excluded' as const : 'none' as const,
                        next: cycleAreaFilterSelection(selection, AREA_FILTER_NONE),
                    },
                ],
            } };
        },

        async setAreaFilter(input: AreaFilterSelection): Promise<NativeHostResult<AreaFilterSelection>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            const state = useTaskStore.getState();
            const validIds = new Set([AREA_FILTER_NONE, ...state.areas.filter((area) => !area.deletedAt).map((area) => area.id)]);
            if (!input || !Array.isArray(input.included) || !Array.isArray(input.excluded)
                || [...input.included, ...input.excluded].some((id) => typeof id !== 'string' || !validIds.has(id))
                || new Set([...input.included, ...input.excluded]).size !== input.included.length + input.excluded.length) {
                return fail('INVALID_INPUT', 'Area filter selection is not available');
            }
            const selection = { included: [...input.included], excluded: [...input.excluded] };
            const current = resolveAreaFilterSelection(state.settings.filters, state.areas);
            try {
                if (current.included.length !== selection.included.length
                    || current.excluded.length !== selection.excluded.length
                    || current.included.some((id, index) => id !== selection.included[index])
                    || current.excluded.some((id, index) => id !== selection.excluded[index])) {
                    await state.updateSettings({ filters: {
                        ...state.settings.filters,
                        ...areaFilterSelectionToFilters(selection),
                    } });
                } else if (state.persistenceFailure) {
                    await state.retryPersistence();
                }
                const saved = await save();
                if (!saved.ok) return saved;
                return { ok: true, value: selection };
            } catch (error) {
                const failure = useTaskStore.getState().persistenceFailure;
                return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? (error instanceof Error ? error.message : String(error)));
            }
        },

        async setLanguage(input: { storedLanguage: string | null; systemLocale: string | null }): Promise<NativeHostResult<{ language: Language }>> {
            if (!input || (input.storedLanguage !== null && typeof input.storedLanguage !== 'string')
                || (input.systemLocale !== null && typeof input.systemLocale !== 'string')) {
                return fail('INVALID_INPUT', 'Stored language and system locale must be strings or null');
            }
            const nextLanguage = isSupportedLanguage(input.storedLanguage)
                ? input.storedLanguage
                : resolveLanguageFromLocale(input.systemLocale);
            try {
                await loadTranslations('en');
                await loadTranslations(nextLanguage);
                language = nextLanguage;
                systemLocale = input.systemLocale;

                setHostSystemLocale(input.systemLocale);
                baseTranslate = getTranslator(language);
                applyDateFormatting();
                return { ok: true, value: { language } };
            } catch (error) {
                return fail('ACTION_FAILED', error instanceof Error ? error.message : String(error));
            }
        },


        setSystemDateFormat(input: { systemDateFormat: string | null }): NativeHostResult<{ systemDateFormat: string | null }> {
            if (!input || (input.systemDateFormat !== null && typeof input.systemDateFormat !== 'string')) {
                return fail('INVALID_INPUT', 'The system date format must be a string or null');
            }
            systemDateFormat = normalizeSystemDateFormat(input.systemDateFormat) ?? null;
            applyDateFormatting();
            return { ok: true, value: { systemDateFormat } };
        },


        getMarkdownToolbarActions(): NativeHostResult<{ actions: Array<{ id: MarkdownToolbarActionId; label: string; shortLabel: string }>; undoLabel: string }> {
            const label = (key: string, fallback: string) => getEnglishI18nValue(key) === undefined ? fallback : translate(key);
            return { ok: true, value: {
                actions: MARKDOWN_TOOLBAR_ACTIONS.map(({ id, labelKey, fallbackLabel, shortLabel }) => ({ id, label: label(labelKey, fallbackLabel), shortLabel })),
                undoLabel: label('common.undo', 'Undo'),
            } };
        },


        applyMarkdownToolbar(input: { value: string; start: number; end: number; action: MarkdownToolbarActionId }): NativeHostResult<{ value: string; start: number; end: number }> {
            const index = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
            if (!input || typeof input.value !== 'string' || input.value.length > 1_000_000 || !index(input.start, input.value.length)
                || !index(input.end, input.value.length) || input.start > input.end || !MARKDOWN_TOOLBAR_ACTIONS.some((action) => action.id === input.action)) {
                return fail('INVALID_INPUT', 'A Markdown toolbar action and a selection inside the text are required');
            }
            const { value, selection } = applyMarkdownToolbarAction(input.value, { start: input.start, end: input.end }, input.action);
            return { ok: true, value: { value, start: selection.start, end: selection.end } };
        },


        applyMarkdownTextChange(input: { previous: string; next: string; start: number; end: number; pairs: boolean }): NativeHostResult<{ changed: boolean; value: string; start: number; end: number }> {
            const index = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
            if (!input || typeof input.previous !== 'string' || typeof input.next !== 'string' || input.previous.length > 1_000_000
                || input.next.length > 1_000_000 || !index(input.start, input.previous.length) || !index(input.end, input.previous.length)
                || input.start > input.end || typeof input.pairs !== 'boolean') {
                return fail('INVALID_INPUT', 'The text before and after one edit, the selection before it and the pairing mode are required');
            }
            const selection = { start: input.start, end: input.end };
            const options = { assist: isMarkdownEditorAssistEnabled(useTaskStore.getState().settings) };
            const assisted = (input.pairs
                ? applyMarkdownUrlPaste(input.previous, input.next, selection, options)
                    ?? applyMarkdownPairInsertion(input.previous, input.next, selection, options)
                : null) ?? continueMarkdownOnTextChange(input.previous, input.next, selection, options);
            return { ok: true, value: assisted
                ? { changed: true, value: assisted.value, start: assisted.selection.start, end: assisted.selection.end }
                : { changed: false, value: input.next, start: input.start, end: input.end } };
        },

        getStrings(input: { keys: string[] }): NativeHostResult<{ language: Language; strings: Record<string, string>; missing: string[] }> {
            if (!input || !Array.isArray(input.keys) || input.keys.length > 500
                || input.keys.some((key) => typeof key !== 'string')) {
                return fail('INVALID_INPUT', 'Up to 500 string keys are required');
            }
            const strings: Record<string, string> = {};
            const missing: string[] = [];
            for (const key of input.keys) {
                if (getEnglishI18nValue(key) === undefined) missing.push(key);
                else strings[key] = baseTranslate(key);
            }
            return { ok: true, value: { language, strings, missing } };
        },


        async activate(input: { writeSafetyReady: boolean; recoveryLoad?: boolean }): Promise<NativeHostResult<null>> {
            readyAdapter = null;
            const adapter = getStorageAdapter();
            if (!input || input.writeSafetyReady !== true || adapter === noopStorage) {
                return fail('NOT_READY', 'Native storage and write safety must be validated first');
            }
            if (input.recoveryLoad !== undefined && typeof input.recoveryLoad !== 'boolean') {
                return fail('INVALID_INPUT', 'recoveryLoad must be a boolean');
            }
            const pending = getPersistenceStatus();
            if (pending.queued || pending.inFlight || pending.immediate || pending.retrying || pending.failed
                || useTaskStore.getState().isLoading || useTaskStore.getState().editLockCount > 0) {
                return fail('NOT_READY', 'Native storage cannot load while save or edit work is pending');
            }
            const loadStartedAt = useTaskStore.getState().lastDataChangeAt;
            let loadInvalidated = false;
            let relevanceChecks = 0;
            try {
                await useTaskStore.getState().fetchData({
                    throwOnError: true,
                    ...(input.recoveryLoad === true ? { recoveryLoad: true } : {}),
                    isResultStillRelevant: () => {
                        relevanceChecks += 1;
                        if (getStorageAdapter() !== adapter || useTaskStore.getState().lastDataChangeAt !== loadStartedAt) {
                            loadInvalidated = true;
                            return false;
                        }
                        return true;
                    },
                });


                if (loadInvalidated || relevanceChecks < 3) {
                    return fail('NOT_READY', 'Native storage load was not applied');
                }
                await flushPendingSave();
            } catch (error) {
                return fail('NOT_READY', error instanceof Error ? error.message : String(error));
            }
            if (getStorageAdapter() !== adapter || useTaskStore.getState().isLoading
                || useTaskStore.getState().error || useTaskStore.getState().editLockCount > 0) {
                return fail('NOT_READY', 'Native storage load did not finish cleanly');
            }
            readyAdapter = adapter;
            return { ok: true, value: null };
        },

        getInboxWindow(input: { offset: number; limit: number; revision?: string }): NativeHostResult<NativeInboxWindow> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')) {
                return fail('INVALID_INPUT', 'A valid offset, bounded limit, and revision for later pages are required');
            }
            const now = new Date();
            const currentRevision = `${revision()}:${displayRevision(now)}`;
            if (input.revision !== undefined && input.revision !== currentRevision) {
                return fail('STALE_REVISION', 'Inbox changed; restart paging from offset zero');
            }
            const state = useTaskStore.getState();
            if (cachedRevision !== currentRevision) {

                cachedInbox = sortTasksBy(state.tasks.filter((task) => (
                    task.status === 'inbox' && isTaskVisibleInInbox(task, { projectById: state._projectsById })
                )), resolveNonDoneTaskSortBy(state.settings.taskSortBy, state.settings));
                cachedProjectTitles = new Map(state.projects.map((project) => [project.id, project.title]));
                cachedRevision = currentRevision;
            }
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    revision: currentRevision,
                    total: cachedInbox.length,

                    rows: cachedInbox.slice(input.offset, input.offset + input.limit).map((task) => (
                        toNativeTaskRow(task, cachedProjectTitles, rowMeta(task, now, { hideChecklistProgress: true }))
                    )),
                },
            };
        },

        async searchTasks(input: { query: string; filters: GlobalSearchFilterState; limit: number }): Promise<NativeHostResult<NativeSearchView>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.query !== 'string' || input.query.length > 2000
                || !isGlobalSearchFilterState(input.filters)
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW) {
                return fail('INVALID_INPUT', 'A query, valid filters, and bounded limit are required');
            }
            const adapter = getStorageAdapter();
            const trimmedQuery = input.query.trim();
            const ftsResults = await fetchGlobalSearchAdapterResults(trimmedQuery, adapter.searchAll?.bind(adapter));
            const after = readiness();
            if (!after.ok) return after;
            const now = new Date();
            const state = useTaskStore.getState();
            const model = computeGlobalSearchResults({
                query: input.query,
                tasks: state._allTasks,
                projects: state.projects,
                areas: state.areas,
                weekStart: state.settings.weekStart,
                includeCompleted: input.filters.includeCompleted,
                includeReference: input.filters.includeReference,
                hideFutureTasks: input.filters.hideFutureTasks,
                selectedStatuses: input.filters.selectedStatuses,
                selectedArea: input.filters.selectedArea,
                selectedTokens: input.filters.selectedTokens,
                locationQuery: input.filters.locationQuery,
                duePreset: input.filters.duePreset,
                scope: input.filters.scope,
                ftsResults,
                ftsQuery: trimmedQuery,
                limit: input.limit,
            });
            const projectTitles = new Map(state.projects.map((project) => [project.id, project.title]));
            const highlight = createSearchHighlighter(input.query);
            const formatDate = createDateFormatter(dateFormatting());
            return { ok: true, value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision: `${revision()}:${displayRevision(now)}`,
                query: trimmedQuery,
                tasks: model.results.filter((result) => result.type === 'task').map(({ item }) => {
                    const full = state._tasksById.get(item.id);
                    const inStore = Boolean(full && !full.deletedAt);
                    const row = inStore && full
                        ? toNativeTaskRow(full, projectTitles, rowMeta(full, now))
                        : {
                            id: item.id, title: item.title, status: item.status,
                            priority: null, dueDate: null, startTime: null, isFocusedToday: false,
                            projectTitle: item.projectId ? projectTitles.get(item.projectId) ?? null : null,
                            hasNotes: false, revealDate: null, revealLabel: null, laterToday: false, taskRevision: '', meta: null,
                        };
                    return { ...row, inStore,
                        cancelled: isTaskCancelled(full),
                        date: getGlobalSearchResultDate(inStore ? full : undefined, translate, formatDate),
                        titleSegments: highlight(item.title),
                        canComplete: inStore && !isTaskFinished(item),
                        tap: inStore ? { kind: 'editor' as const, id: item.id }
                            : { kind: 'list' as const, id: item.id, ...getGlobalSearchTaskListTarget(item) },
                    };
                }),
                totalTasks: model.totalTasks,
                projects: model.results.filter((result) => result.type === 'project').map(({ item }) => ({
                    id: item.id, title: item.title, status: item.status,
                    cancelledAt: item.cancelledAt, areaId: item.areaId,
                    titleSegments: highlight(item.title),
                })),
                defaultFilters: {
                    ...DEFAULT_GLOBAL_SEARCH_FILTERS,
                    selectedStatuses: [...DEFAULT_GLOBAL_SEARCH_FILTERS.selectedStatuses],
                    selectedTokens: [...DEFAULT_GLOBAL_SEARCH_FILTERS.selectedTokens],
                },
                activeChips: getGlobalSearchActiveChips(input.filters, state.areas, translate).map((chip) => ({
                    ...chip, clearedFilters: clearGlobalSearchActiveChip(input.filters, chip.key),
                })),
                hiddenCompletedCount: model.hiddenCompletedCount,
                hasActiveFilters: model.hasActiveFilters,
                isTruncated: model.isTruncated,
                totalResultsLabel: model.totalResultsLabel,
                filterOptions: getGlobalSearchFilterOptions(state._allTasks, state.areas, translate),
            } };
        },

        async saveSearch(input: { query: string; name?: string; requestId: string }): Promise<NativeHostResult<{ id: string; existing: boolean }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 2000
                || (input.name !== undefined && typeof input.name !== 'string')
                || typeof input.requestId !== 'string' || !CAPTURE_ID_PATTERN.test(input.requestId)) {
                return fail('INVALID_INPUT', 'A non-blank query and request UUID are required');
            }
            const trimmedQuery = input.query.trim();
            const name = input.name?.trim() || trimmedQuery;
            return receipts.run(input.requestId, JSON.stringify(['saveSearch', trimmedQuery, name]), async () => {
                const savedSearches = useTaskStore.getState().settings.savedSearches || [];


                const id = input.requestId.toLowerCase();
                const made = savedSearches.find((search) => search.id === id);
                if (made && (made.query !== trimmedQuery || made.name !== name)) return fail('INVALID_INPUT', 'Request ID already belongs to another search');
                const resolved = made ? { search: made, existing: false } : resolveSavedSearch(savedSearches, trimmedQuery, name, id);
                const answer = { id: resolved.search.id, existing: resolved.existing };
                if (made || resolved.existing) return { ok: true, value: answer };
                return settleWrite(await runStoreWrite(() => useTaskStore.getState().updateSettings({ savedSearches: [...savedSearches, resolved.search] })), answer);
            });
        },


        getFocus(input: {
            limit: number; controls?: NativeFocusControlsInput; controlEdit?: FocusControlEdit; collapsedGroupIds?: string[];
        }): NativeHostResult<NativeFocusView> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.collapsedGroupIds !== undefined && !isTextList(input.collapsedGroupIds, FOCUS_MAX_FOLDS))) {
                return fail('INVALID_INPUT', 'A bounded limit and valid group folds are required');
            }
            const now = new Date();
            const read = readFocusControls(input, now);
            if (!read) return fail('INVALID_INPUT', 'The Focus controls or control edit are not valid');
            const { controls } = read;
            const folds = input.collapsedGroupIds ? new Set(input.collapsedGroupIds) : null;
            const { model, revision: modelRevision } = focusModel(controls, now);
            const currentRevision = modelRevision + foldsRevision(folds);
            if (model.selection.hiddenByAreaCount) void logInfo('Focus area selection projected', {
                scope: 'focus', force: true, context: { releaseCheck: 'v1.3.7/focus-area-selection', ...model.selection },
            });
            const sections = foldedFocusSections(now, controls, folds).map((section) => ({
                key: section.key,
                title: section.title,
                total: section.total,
                ...(section.key === 'focus' ? {
                    countLabel: `${model.selection.globalCount}/${normalizeFocusTaskLimit(useTaskStore.getState().settings.gtd?.focusTaskLimit)}`,
                    hiddenByAreaLabel: getFocusHiddenByAreaLabel(model.selection, translate),
                } : { keepsOpen: section.keepsOpen }),
                rows: focusRows(section, 0, input.limit, now),
                ...(controls || (section.key === 'focus' && section.total !== section.items.length) ? { rowTotal: section.items.length, groups: windowGroups(section, 0, input.limit) } : {}),
            }));

            const { projectTaskSummaryById: summaries, focusedProjectCount } = cachedReviewProjects.length > 0
                ? useTaskStore.getState().getDerivedState() : { projectTaskSummaryById: new Map(), focusedProjectCount: 0 };
            const formatDate = createDateFormatter(dateFormatting());
            const areaById = new Map(useTaskStore.getState().areas.map((area) => [area.id, area]));
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    revision: currentRevision,
                    dateLabel: formatDate(now, 'PPPP'),
                    sections,
                    reviewProjects: cachedReviewProjects.map((project) => ({
                        ...toNativeProjectRow(project, summaries, focusedProjectCount, translate, areaById, settingsThemePreset()),
                        reviewDateLabel: project.reviewAt ? formatDate(project.reviewAt, 'P') : null,
                    })),
                    controls: buildNativeFocusControls(model, {
                        t: translate, formatDate, savedFilterTaskOrder,
                        showsOrderedTasks: sections.some((section) => section.key !== 'upcoming' && section.total > 0),
                    }),
                },
            };
        },


        getProjects(input?: { moves?: true }): NativeHostResult<NativeProjectsView & { moves?: NativeProjectMoves }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            const view = readProjectsView(null);
            return { ok: true, value: input?.moves === true ? { ...view, moves: projectMoves(view) } : view };
        },

        getFilteredProjects(input: { tagFilter: string; moves?: true }): NativeHostResult<NativeFilteredProjectsView & { moves?: NativeProjectMoves }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== (Object.prototype.hasOwnProperty.call(input, 'moves') ? 2 : 1)
                || !Object.prototype.hasOwnProperty.call(input, 'tagFilter')
                || (Object.prototype.hasOwnProperty.call(input, 'moves') && input.moves !== true)
                || typeof input.tagFilter !== 'string' || input.tagFilter.length > 100_000) {
                return fail('INVALID_INPUT', 'A bounded raw tag filter is required');
            }
            const view = readProjectsView(input.tagFilter) as NativeFilteredProjectsView;
            return { ok: true, value: input.moves === true ? { ...view, moves: projectMoves(view) } : view };
        },

        getProjectOpenTasks(input: { projectIds: string[] }): NativeHostResult<NativeProjectOpenTasks> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== 1 || !Array.isArray(input.projectIds) || input.projectIds.length > 1_000
                || !input.projectIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 500)) {
                return fail('INVALID_INPUT', 'A bounded list of project IDs is required');
            }
            const { _projectsById, _sectionsById, settings, getDerivedState } = useTaskStore.getState();
            const { tasksByProjectId } = getDerivedState();
            return { ok: true, value: { version: NATIVE_HOST_CONTRACT_VERSION, projects: Object.fromEntries(input.projectIds.map((id) => {
                const project = _projectsById.get(id);
                const openTasks = project ? getOpenTasksInProjectPageOrder({
                    project, projectTasks: tasksByProjectId.get(id) ?? [], sectionsById: _sectionsById, settings,
                }) : [];
                return [id, openTasks.map(({ id: taskId, title }) => ({ id: taskId, title }))];
            })) } };
        },

        getProjectDetail(input: { projectId: string; offset: number; limit: number; revision?: string }): NativeHostResult<NativeProjectDetail> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.projectId !== 'string' || !input.projectId.trim()
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')) {
                return fail('INVALID_INPUT', 'A project ID, valid offset, bounded limit, and revision for later pages are required');
            }

            const now = new Date();
            const currentRevision = `${revision()}:${displayRevision(now)}`;
            if (input.revision !== undefined && input.revision !== currentRevision) {
                return fail('STALE_REVISION', 'Project changed; restart paging from offset zero');
            }
            const result = readProjectDetail(input.projectId, input.offset, input.limit, currentRevision, now);
            return result.ok ? { ok: true, value: result.value.value } : result;
        },

        getProjectDetailView(input: {
            projectId: string; offset: number; limit: number; revision?: string;
            showCompleted: boolean; completedCollapsed: boolean;
        }): NativeHostResult<NativeProjectDetailView> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isNativeJsonWithinBytes(input)
                || Object.keys(input).length !== (input.revision === undefined ? 5 : 6)
                || !['projectId', 'offset', 'limit', 'showCompleted', 'completedCollapsed'].every((key) => Object.prototype.hasOwnProperty.call(input, key))
                || (input.revision !== undefined && !Object.prototype.hasOwnProperty.call(input, 'revision'))
                || typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 500
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')
                || typeof input.showCompleted !== 'boolean' || typeof input.completedCollapsed !== 'boolean') {
                return fail('INVALID_INPUT', 'A bounded Project view, controls, and revision for later pages are required');
            }
            const now = new Date();
            const currentRevision = JSON.stringify([input.projectId, input.showCompleted, input.completedCollapsed, revision(), displayRevision(now)]);
            if (input.revision !== undefined && input.revision !== currentRevision) {
                return fail('STALE_REVISION', 'Project changed; restart paging from offset zero');
            }
            const result = readProjectDetail(input.projectId, input.offset, input.limit, currentRevision, now, input.showCompleted, input.completedCollapsed);
            if (!result.ok) return result;
            const { value, cache } = result.value;
            return { ok: true, value: projectDetailView(value, cache, input.offset, input.showCompleted, input.completedCollapsed) };
        },

        getProjectTaskOrderView(input: {
            projectId: string; offset: number; limit: number; revision?: string;
            showCompleted: boolean; filters: Partial<ListFilterState>;
        }): NativeHostResult<NativeProjectTaskOrderView> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isNativeJsonWithinBytes(input)
                || !['projectId', 'offset', 'limit', 'showCompleted', 'filters'].every((key) => Object.prototype.hasOwnProperty.call(input, key))
                || Object.keys(input).some((key) => !['projectId', 'offset', 'limit', 'revision', 'showCompleted', 'filters'].includes(key))
                || typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 500
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')
                || typeof input.showCompleted !== 'boolean' || !isObjectRecord(input.filters)) {
                return fail('INVALID_INPUT', 'A bounded Project order view and revision for later pages are required');
            }
            const filters = readFilterState(input.filters);
            if (!filters || filters.projects.length || filters.timeEstimates.length) {
                return fail('INVALID_INPUT', 'Project and Time Estimate filters are not offered by this list');
            }
            const now = new Date();
            const snapshot = projectTaskOrderSnapshot(input.projectId, input.showCompleted, filters, now);
            if (!snapshot) return fail('TASK_NOT_FOUND', 'Project not found');
            if (input.revision !== undefined && input.revision !== snapshot.data.viewRevision) {
                return fail('STALE_REVISION', 'Project order changed; restart paging from offset zero');
            }
            const { data, state, project, projectTasks, model, sortBy, canReorder } = snapshot;
            const sectionByTaskId = new Map(model.groups.flatMap((group) => group.tasks.map((task) => [task.id, group.sectionId ?? null] as const)));
            const cues = sortBy === 'default'
                ? getSequentialProjectTaskCues(project, projectTasks, snapshot.sections)
                : new Map<string, ProjectSequenceTaskCue>();
            const titles = new Map(state.projects.map((candidate) => [candidate.id, candidate.title]));
            const value: NativeProjectTaskOrderView = {
                version: NATIVE_HOST_CONTRACT_VERSION, revision: data.viewRevision, projectId: input.projectId,
                readOnly: project.status === 'archived', canReorder,
                orderToken: input.offset === 0 ? snapshot.token : null,
                sortBy, filters: data.resolved.state,
                label: tFallback(translate, 'projects.reorderTasks', 'Order'),
                doneLabel: tFallback(translate, 'common.done', 'Done'),
                unavailableLabel: tFallback(translate, 'projects.reorderNeedsDefaultSort', 'Available when Sort is Default'),
                total: model.items.length,
                items: model.items.slice(input.offset, input.offset + input.limit).map((item) => {
                    if (item.type === 'header') return {
                        type: 'section' as const, id: item.group.id, sectionId: item.group.sectionId ?? null,
                        title: item.group.title!, count: item.group.tasks.length, muted: item.group.muted === true,
                    };
                    const cue = cues.get(item.task.id) ?? null;
                    return {
                        type: 'task' as const, sectionId: sectionByTaskId.get(item.task.id) ?? null, sequenceCue: cue,
                        row: toNativeTaskRow(item.task, titles, rowMeta(item.task, now, {
                            hideProjectMeta: true, sequenceCue: cue ?? undefined,
                            sequenceLabel: tFallback(translate, 'projects.availableNextAction', 'Available next action'),
                        })),
                    };
                }),
            };
            if (value.orderToken && !isNativeJsonWithinBytes(value)) {
                value.orderToken = null;
                value.canReorder = false;
            }
            if (!isNativeJsonWithinBytes(value)) {
                return fail('INVALID_INPUT', 'Project order rows exceed the bounded native response');
            }
            return { ok: true, value };
        },

        getProjectDetailFilterView(input: {
            projectId: string; offset: number; limit: number; revision?: string;
            showCompleted: boolean; completedCollapsed: boolean; filters: Partial<ListFilterState>;
            filterEdit?: ListFilterEdit; filterSheetOpen?: boolean; collapsedSectionIds?: string[];
        }): NativeHostResult<NativeProjectDetailFilterView> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isNativeJsonWithinBytes(input)
                || !['projectId', 'offset', 'limit', 'showCompleted', 'completedCollapsed', 'filters'].every((key) => Object.prototype.hasOwnProperty.call(input, key))
                || Object.keys(input).some((key) => !['projectId', 'offset', 'limit', 'revision', 'showCompleted', 'completedCollapsed', 'filters', 'filterEdit', 'filterSheetOpen', 'collapsedSectionIds'].includes(key))
                || typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 500
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')
                || typeof input.showCompleted !== 'boolean' || typeof input.completedCollapsed !== 'boolean'
                || (input.collapsedSectionIds !== undefined && !isProjectSectionIdList(input.collapsedSectionIds))
                || (input.filterSheetOpen !== undefined && typeof input.filterSheetOpen !== 'boolean')
                || !isObjectRecord(input.filters)) {
                return fail('INVALID_INPUT', 'A bounded Project filter view and revision for later pages are required');
            }
            const filters = readFilterState(input.filters);
            if (!filters || filters.projects.length || filters.timeEstimates.length
                || (input.filterEdit !== undefined && (!isFilterEdit(input.filterEdit)
                    || input.filterEdit.type === 'toggleProject' || input.filterEdit.type === 'toggleTimeEstimate'))) {
                return fail('INVALID_INPUT', 'Project and Time Estimate filters are not offered by this list');
            }
            const now = new Date();
            const sheetOpen = input.filterSheetOpen === true;
            const collapsedSectionIds = input.collapsedSectionIds === undefined ? undefined : [...new Set(input.collapsedSectionIds)].sort();
            const data = projectFilterData(input.projectId, input.showCompleted, input.completedCollapsed,
                filters, input.filterEdit, sheetOpen, now, collapsedSectionIds);
            if (!data) return fail('TASK_NOT_FOUND', 'Project not found');
            if (input.revision !== undefined && input.revision !== data.viewRevision) {
                return fail('STALE_REVISION', 'Project filters changed; restart paging from offset zero');
            }
            const result = readProjectDetail(input.projectId, input.offset, input.limit, data.viewRevision, now,
                input.showCompleted, input.completedCollapsed, { resolved: data.resolved, sheetOpen, collapsedSectionIds });
            if (!result.ok) return result;
            const view = projectDetailView(result.value.value, result.value.cache, input.offset,
                input.showCompleted, input.completedCollapsed, collapsedSectionIds);
            const chips: NativeListChip[] = data.resolved.chips.map((chip) => ({
                id: chip.id, label: chip.label, excluded: chip.excluded, action: { filterEdit: chip.edit },
            }));
            return { ok: true, value: {
                ...view,
                filters: nativeFilterView(data.resolved, data.options, data.tokens, null, translate),
                chips,
                filterButtonLabel: `${tFallback(translate, 'filters.label', 'Filters')}${data.resolved.activeCount ? ` · ${data.resolved.activeCount}` : ''}`,
                empty: view.total === 0 ? data.resolved.hasActive ? {
                    message: tFallback(translate, 'filters.noMatch', 'No tasks match these filters.'),
                    hint: chips.slice(0, 3).map((chip) => chip.label).join(', '),
                    actionLabel: tFallback(translate, 'filters.clear', 'Clear'),
                    action: { filterEdit: { type: 'clear' } },
                } : {
                    message: tFallback(translate, 'list.noTasks', 'No tasks found'),
                    hint: '', actionLabel: null, action: null,
                } : null,
            } };
        },

        getProjectDetailFilterOptions(input: {
            projectId: string; showCompleted: boolean; completedCollapsed: boolean;
            filters: Partial<ListFilterState>; picker: 'tokens'; query: string;
            offset: number; limit: number; revision?: string; collapsedSectionIds?: string[];
        }): NativeHostResult<NativeProjectDetailFilterOptions> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isNativeJsonWithinBytes(input)
                || !['projectId', 'showCompleted', 'completedCollapsed', 'filters', 'picker', 'query', 'offset', 'limit'].every((key) => Object.prototype.hasOwnProperty.call(input, key))
                || Object.keys(input).some((key) => !['projectId', 'showCompleted', 'completedCollapsed', 'filters', 'picker', 'query', 'offset', 'limit', 'revision', 'collapsedSectionIds'].includes(key))
                || typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 500
                || typeof input.showCompleted !== 'boolean' || typeof input.completedCollapsed !== 'boolean'
                || !isObjectRecord(input.filters) || input.picker !== 'tokens'
                || (input.collapsedSectionIds !== undefined && !isProjectSectionIdList(input.collapsedSectionIds))
                || typeof input.query !== 'string' || input.query.length > 500
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')) {
                return fail('INVALID_INPUT', 'A bounded Project token picker and revision for later pages are required');
            }
            const filters = readFilterState(input.filters);
            if (!filters || filters.projects.length || filters.timeEstimates.length) {
                return fail('INVALID_INPUT', 'Project and Time Estimate filters are not offered by this list');
            }
            const collapsedSectionIds = input.collapsedSectionIds === undefined ? undefined : [...new Set(input.collapsedSectionIds)].sort();
            const data = projectFilterData(input.projectId, input.showCompleted, input.completedCollapsed,
                filters, undefined, true, new Date(), collapsedSectionIds);
            if (!data) return fail('TASK_NOT_FOUND', 'Project not found');
            const pickerRevision = JSON.stringify([data.viewRevision, input.query]);
            if (input.revision !== undefined && input.revision !== pickerRevision) {
                return fail('STALE_REVISION', 'Project token picker changed; restart paging from offset zero');
            }
            const matches = data.tokens.filter((item) => matchesPickerQuery(item.value, input.query));
            return { ok: true, value: {
                revision: pickerRevision, viewRevision: data.viewRevision, projectId: input.projectId,
                picker: 'tokens', query: input.query, offset: input.offset,
                total: matches.length, items: matches.slice(input.offset, input.offset + input.limit),
            } };
        },

        getProjectNotes(input: { projectId: string; offset: number; limit: number; revision?: string }): NativeHostResult<NativeProjectNotes> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.projectId !== 'string' || !input.projectId.trim()
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || (input.offset > 0 && typeof input.revision !== 'string')
                || (input.revision !== undefined && typeof input.revision !== 'string')
                || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A Project ID, valid offset, bounded limit, and revision for later Notes pages are required');
            }
            const currentRevision = projectMutationRevision();
            if (input.revision !== undefined && input.revision !== currentRevision) {
                return fail('STALE_REVISION', 'Project Notes changed; restart paging from offset zero');
            }
            const state = useTaskStore.getState();
            const project = state._allProjects.find((candidate) => candidate.id === input.projectId);
            if (!project || project.deletedAt || project.purgedAt) return fail('TASK_NOT_FOUND', 'Project not found');
            const raw = project.supportNotes ?? '';
            if (typeof raw !== 'string' || !isNativeJsonWithinBytes(raw)) {
                return fail('INVALID_INPUT', 'Project Notes exceed the bounded native read');
            }
            const key = `${currentRevision}\u0000${project.id}`;
            if (cachedProjectNotesKey !== key || !cachedProjectNotesBlocks) {
                cachedProjectNotesBlocks = raw.trim()
                    ? resolveMarkdownBlocks(raw, createMarkdownLinkLookup(state._allTasks, state._allProjects)) : [];
                cachedProjectNotesKey = key;
            }
            const value: NativeProjectNotes = {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision: currentRevision,
                projectId: project.id,
                readOnly: getProjectDetailTaskListOptions(project).readOnly,
                direction: resolveAutoTextDirection(`${project.title ?? ''}\n${raw}`.trim(), language),
                total: cachedProjectNotesBlocks.length,
                blocks: cachedProjectNotesBlocks.slice(input.offset, input.offset + input.limit),
                markdownLabels: {
                    deletedTask: tFallback(translate, 'markdown.referenceDeletedTask', 'deleted task'),
                    deletedProject: tFallback(translate, 'markdown.referenceDeletedProject', 'deleted project'),
                    copyCode: tFallback(translate, 'markdown.copyCode', 'Copy code'),
                },
            };
            return isNativeJsonWithinBytes(value) ? { ok: true, value }
                : fail('INVALID_INPUT', 'Project Notes page exceeds the bounded native read');
        },

        getProjectNotesReferenceTarget(input: {
            projectId: string; revision: string; blockIndex: number; itemIndex?: number; inlineIndex: number;
        }): NativeHostResult<NativeProjectNotesReferenceTarget> {
            const ready = readiness();
            if (!ready.ok) return ready;
            const persistence = getPersistenceStatus();
            if (persistence.failed) {
                return fail('SAVE_FAILED', 'Previous changes could not be saved; retry before continuing');
            }
            if (persistence.queued || persistence.inFlight || persistence.immediate || persistence.retrying) {
                return fail('NOT_READY', 'Project Notes are still saving');
            }
            if (!isObjectRecord(input) || !isNativeJsonWithinBytes(input)
                || Object.keys(input).length !== (input.itemIndex === undefined ? 4 : 5)
                || Object.keys(input).some((key) => !['projectId', 'revision', 'blockIndex', 'itemIndex', 'inlineIndex'].includes(key))
                || typeof input.projectId !== 'string' || !input.projectId.trim() || input.projectId.length > 500
                || typeof input.revision !== 'string' || !input.revision || input.revision.length > 500
                || !Number.isSafeInteger(input.blockIndex) || input.blockIndex < 0
                || !Number.isSafeInteger(input.inlineIndex) || input.inlineIndex < 0
                || (input.itemIndex !== undefined && (!Number.isSafeInteger(input.itemIndex) || input.itemIndex < 0))) {
                return fail('INVALID_INPUT', 'A bounded Project Notes reference position is required');
            }
            const notes = this.getProjectNotes({ projectId: input.projectId,
                offset: input.blockIndex, limit: 1, revision: input.revision });
            if (!notes.ok) return notes;
            const block = notes.value.blocks[0];
            const inline = block?.type === 'heading' || block?.type === 'paragraph'
                ? input.itemIndex === undefined ? block.inline : undefined
                : block?.type === 'taskList' || block?.type === 'bulletList' || block?.type === 'orderedList'
                    ? input.itemIndex === undefined ? undefined : block.items[input.itemIndex]?.inline
                    : undefined;
            const run = inline?.[input.inlineIndex];
            if (run?.type !== 'link' || run.target.kind === 'external' || run.target.kind === 'askExternal') {
                return fail('INVALID_INPUT', 'Project Notes reference is unavailable');
            }
            return { ok: true, value: { kind: run.target.kind, id: run.target.id } };
        },


        getProjectNotesPreview(input: { projectId: string; text: string }): NativeHostResult<Omit<NativeProjectNotes, 'revision' | 'total'>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== 2 || typeof input.projectId !== 'string'
                || !input.projectId.trim() || input.projectId.length > 500 || typeof input.text !== 'string'
                || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A bounded Project Notes draft is required');
            }
            const state = useTaskStore.getState();
            const project = state._allProjects.find((candidate) => candidate.id === input.projectId);
            if (!project || project.deletedAt || project.purgedAt) return fail('TASK_NOT_FOUND', 'Project not found');
            const value: Omit<NativeProjectNotes, 'revision' | 'total'> = {
                version: NATIVE_HOST_CONTRACT_VERSION,
                projectId: project.id,
                readOnly: getProjectDetailTaskListOptions(project).readOnly,
                direction: resolveAutoTextDirection(`${project.title ?? ''}\n${input.text}`.trim(), language),
                blocks: input.text.trim() ? resolveMarkdownBlocks(input.text, createMarkdownLinkLookup(state._allTasks, state._allProjects)) : [],
                markdownLabels: {
                    deletedTask: tFallback(translate, 'markdown.referenceDeletedTask', 'deleted task'),
                    deletedProject: tFallback(translate, 'markdown.referenceDeletedProject', 'deleted project'),
                    copyCode: tFallback(translate, 'markdown.copyCode', 'Copy code'),
                },
            };
            return isNativeJsonWithinBytes(value) ? { ok: true, value }
                : fail('INVALID_INPUT', 'Project Notes preview exceeds the bounded native read');
        },

        getProjectNotesDraftDirection(input: { projectId: string; text: string }): NativeHostResult<{ direction: 'ltr' | 'rtl' }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input !== 'object' || Array.isArray(input)
                || Object.keys(input).length !== 2 || !Object.prototype.hasOwnProperty.call(input, 'projectId')
                || !Object.prototype.hasOwnProperty.call(input, 'text') || typeof input.projectId !== 'string'
                || !input.projectId || input.projectId.length > 500 || typeof input.text !== 'string'
                || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A bounded Project Notes draft is required');
            }
            const project = useTaskStore.getState()._projectsById.get(input.projectId);
            if (!project || project.deletedAt || project.purgedAt)
                return fail('STALE_REVISION', 'Project is unavailable; refresh before editing Notes');
            return { ok: true, value: {
                direction: resolveAutoTextDirection(`${project.title ?? ''}\n${input.text}`.trim(), language),
            } };
        },

        getPomodoroTaskWindow(input: {
            offset: number; limit: number; revision: string; controls?: NativeFocusControlsInput;
        }): NativeHostResult<{
            version: typeof NATIVE_HOST_CONTRACT_VERSION; revision: string; total: number;
            rows: { id: string; title: string }[];
        }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input !== 'object' || Array.isArray(input)
                || Object.keys(input).some((key) => !['offset', 'limit', 'revision', 'controls'].includes(key))
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || typeof input.revision !== 'string' || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A bounded Pomodoro task window and Focus revision are required');
            }
            const now = new Date(), read = readFocusControls(input, now);
            if (!read) return fail('INVALID_INPUT', 'The Focus controls are not valid');
            const { model, revision: currentRevision } = focusModel(read.controls, now);
            if (focusRevisionWithoutFolds(input.revision) !== currentRevision) return fail('STALE_REVISION', 'Focus changed; restart paging');
            const tasks = getPomodoroTaskChoices(model.lists);
            const value = { version: NATIVE_HOST_CONTRACT_VERSION, revision: currentRevision, total: tasks.length,
                rows: tasks.slice(input.offset, input.offset + input.limit).map(({ id, title }) => ({ id, title })) } as const;
            return isNativeJsonWithinBytes(value) ? { ok: true, value }
                : fail('INVALID_INPUT', 'Pomodoro task window exceeds the bounded native read');
        },


        getFocusSectionWindow(input: {
            key: FocusTaskSectionKey; offset: number; limit: number; revision: string; controls?: NativeFocusControlsInput;
            collapsedGroupIds?: string[];
        }): NativeHostResult<{
            version: typeof NATIVE_HOST_CONTRACT_VERSION;
            revision: string;
            key: FocusTaskSectionKey;
            total: number;
            rows: NativeTaskRow[];
            rowTotal?: number;
            groups?: NativeFocusGroup[] | null;
        }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            const controls = input && input.controls !== undefined ? readNativeFocusControls(input.controls) : null;
            if (!input || typeof input.key !== 'string' || (input.controls !== undefined && !controls)
                || !Number.isSafeInteger(input.offset) || input.offset < 0
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW
                || typeof input.revision !== 'string'
                || (input.collapsedGroupIds !== undefined && !isTextList(input.collapsedGroupIds, FOCUS_MAX_FOLDS))) {
                return fail('INVALID_INPUT', 'A valid section, offset, bounded limit, revision, Focus controls and group folds are required');
            }
            const now = new Date();
            const folds = input.collapsedGroupIds ? new Set(input.collapsedGroupIds) : null;
            const currentRevision = focusModel(controls, now).revision + foldsRevision(folds);
            if (input.revision !== currentRevision) return fail('STALE_REVISION', 'Focus changed; restart paging');
            const section = foldedFocusSections(now, controls, folds).find(({ key }) => key === input.key);
            if (!section) return fail('INVALID_INPUT', 'Focus section is not available');
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    revision: currentRevision,
                    key: section.key,
                    total: section.total,
                    rows: focusRows(section, input.offset, input.limit, now),
                    ...(controls || (section.key === 'focus' && section.total !== section.items.length) ? { rowTotal: section.items.length, groups: windowGroups(section, input.offset, input.limit) } : {}),
                },
            };
        },

        getTask(input: { id: string }): NativeHostResult<Task> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            const task = useTaskStore.getState()._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            return { ok: true, value: JSON.parse(JSON.stringify(task)) as Task };
        },

        getTaskEditor(input: { id: string }): NativeHostResult<NativeTaskEditor> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            const taskProject = task.projectId
                ? state._allProjects.find((project) => project.id === task.projectId)
                : undefined;
            const projects = state._allProjects
                .filter((project) => isSelectableProjectForTaskAssignment(project)
                    || (project.id === task.projectId && !project.deletedAt && project.status === 'archived'))
                .map(({ id, title }) => ({ id, title }));
            return {
                ok: true,
                value: {
                    version: NATIVE_HOST_CONTRACT_VERSION,
                    id: task.id,
                    fields: {
                        title: task.title,
                        description: task.description ?? null,
                        status: task.status,
                        priority: task.priority ?? null,
                        projectId: task.projectId ?? null,
                        startTime: task.startTime ?? null,
                        dueDate: task.dueDate ?? null,
                    },
                    projects,
                    readOnly: taskProject?.status === 'archived',
                    statuses: [...EDITOR_STATUSES],
                    priorities: [...EDITOR_PRIORITIES],
                },
            };
        },

        getTaskEditorDraftDirection(input: { id: string; title: string; description: string }): NativeHostResult<{ direction: 'ltr' | 'rtl' }> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input !== 'object' || Array.isArray(input)
                || Object.keys(input).length !== 3 || !Object.prototype.hasOwnProperty.call(input, 'id')
                || !Object.prototype.hasOwnProperty.call(input, 'title')
                || !Object.prototype.hasOwnProperty.call(input, 'description')
                || typeof input.id !== 'string' || !input.id || input.id.length > 500
                || typeof input.title !== 'string' || typeof input.description !== 'string'
                || !isNativeJsonWithinBytes(input)) {
                return fail('INVALID_INPUT', 'A bounded Task Editor draft is required');
            }
            const task = useTaskStore.getState()._tasksById.get(input.id);
            if (!task || task.deletedAt || task.purgedAt)
                return fail('STALE_REVISION', 'Task is unavailable; refresh before editing');
            return { ok: true, value: {
                direction: resolveAutoTextDirection(`${input.title}\n${input.description}`.trim(), language),
            } };
        },

        async updateTask(input: {
            id: string;
            base: Partial<NativeEditableFields>;
            patch: Partial<NativeEditableFields>;
            requestId: string;
        }): Promise<NativeHostResult<{ id: string; changed: boolean }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            if (!isObjectRecord(input.base) || !isObjectRecord(input.patch)) {
                return fail('INVALID_INPUT', 'base and patch must be objects');
            }
            const patchKeys = Object.keys(input.patch);
            if (patchKeys.length === 0) return fail('INVALID_INPUT', 'patch must include an editor field');
            if (patchKeys.some((key) => !EDITOR_FIELD_SET.has(key))) {
                return fail('INVALID_INPUT', 'patch fields must be title, description, status, priority, projectId, startTime, or dueDate');
            }
            const baseKeys = Object.keys(input.base);
            const mismatchedFields = NATIVE_HOST_EDITOR_FIELDS.filter((field) =>
                Object.prototype.hasOwnProperty.call(input.base, field)
                !== Object.prototype.hasOwnProperty.call(input.patch, field));
            if (baseKeys.length !== patchKeys.length || mismatchedFields.length > 0) {
                const fields = mismatchedFields.length > 0 ? `: ${mismatchedFields.join(', ')}` : '';
                return fail('INVALID_INPUT', `base and patch fields must match${fields}`);
            }

            if (typeof input.requestId !== 'string' || !CAPTURE_ID_PATTERN.test(input.requestId)) return fail('INVALID_INPUT', 'A request UUID is required');


            return receipts.run<{ id: string; changed: boolean }>(input.requestId, JSON.stringify(['updateTask', input.id, input.base, input.patch]), async () => {
                const state = useTaskStore.getState();
                const task = state._tasksById.get(input.id);
                if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
                const taskProject = task.projectId
                    ? state._allProjects.find((project) => project.id === task.projectId)
                    : undefined;
                if (taskProject?.status === 'archived') {
                    return fail('INVALID_INPUT', 'Task is read-only while its project is archived');
                }

                for (const key of patchKeys) {
                    const field = key as keyof NativeEditableFields;
                    const value = input.patch[field];
                    switch (field) {
                        case 'title':
                            if (typeof value !== 'string' || !value.trim()) return fail('INVALID_INPUT', 'title must be a non-blank string');
                            break;
                        case 'status':
                            if (typeof value !== 'string' || !EDITOR_STATUSES.some((status) => status === value)) {
                                return fail('INVALID_INPUT', 'status must be an editable status');
                            }
                            break;
                        case 'description':
                            if (value != null && typeof value !== 'string') return fail('INVALID_INPUT', 'description must be a string or null');
                            break;
                        case 'priority':
                            if (value != null && !EDITOR_PRIORITIES.some((priority) => priority === value)) {
                                return fail('INVALID_INPUT', 'priority must be an editable priority or null');
                            }
                            break;
                        case 'projectId':
                            if (value != null) {
                                const project = typeof value === 'string'
                                    ? state._allProjects.find((candidate) => candidate.id === value)
                                    : undefined;
                                if (!project || !isSelectableProjectForTaskAssignment(project)) {
                                    return fail('INVALID_INPUT', 'projectId must reference an editable project or null');
                                }
                            }
                            break;
                        case 'startTime':
                        case 'dueDate':
                            if (value != null && !isValidEditorDate(value)) {
                                return fail('INVALID_INPUT', `${field} must be a valid date or datetime`);
                            }
                            break;
                    }
                }

                const resultingStatus = Object.prototype.hasOwnProperty.call(input.patch, 'status')
                    ? input.patch.status
                    : task.status;
                if (resultingStatus === 'reference') {
                    for (const field of ['priority', 'startTime', 'dueDate'] as const) {
                        if (Object.prototype.hasOwnProperty.call(input.patch, field) && input.patch[field] != null) {
                            return fail('INVALID_INPUT', `${field} cannot be set while status is reference`);
                        }
                    }
                }

                const updates: Partial<Task> = {};
                const conflicts: string[] = [];
                for (const key of patchKeys) {
                    const field = key as keyof NativeEditableFields;
                    const current = normalizeEditorValue(field, task[field]);
                    const base = normalizeEditorValue(field, input.base[field]);
                    const next = normalizeEditorValue(field, input.patch[field]);
                    if (current === base) {
                        if (current !== next) Object.assign(updates, { [field]: next === null ? undefined : next });
                    } else if (current !== next) {
                        conflicts.push(field);
                    }
                }
                if (conflicts.length > 0) {
                    return fail('STALE_REVISION', `Task changed while editing: ${conflicts.join(', ')}`);
                }

                const changed = Object.keys(updates).length > 0;
                if (!changed) return { ok: true, value: { id: input.id, changed } };
                return settleWrite(await runStoreWrite(() => useTaskStore.getState().updateTask(input.id, updates)), { id: input.id, changed });
            });
        },

        getTaskEditorModel(input: { id: string; displayValues?: boolean; mainFields?: boolean }): NativeHostResult<NativeTaskEditorModel> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            return { ok: true, value: taskEditorModel(task, createTaskDraft(task), new Date(), undefined, input.displayValues === true, input.mainFields === true) };
        },


        getTaskDraftDestinationPicker(input: { id: string; draft: TaskDraft; query: string }): NativeHostResult<NativeTaskDraftDestinationPicker> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).some((key) => key !== 'id' && key !== 'draft' && key !== 'query')
                || typeof input.id !== 'string' || !input.id.trim() || typeof input.query !== 'string') {
                return fail('INVALID_INPUT', 'A task ID, whole draft and query string are required');
            }
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            const draft = readTaskDraft(input.draft, task);
            if (!draft) return fail('INVALID_INPUT', 'draft must hold every task draft field with a valid value');
            const editor = taskEditorModel(task, draft, new Date());
            return { ok: true, value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                id: task.id,
                readOnly: editor.readOnly,
                ...buildTaskDraftDestinationPicker({
                    draft, layout: editor.layout, projects: state.projects, sections: state.sections, areas: state.areas,
                    query: input.query, t: translate, groupDeferredProjects: options.projectPickerGroups === true,
                }),
            } };
        },


        getTaskEditorSuggestions(input: {
            id: string;
            field: 'contexts' | 'tags' | 'assignedTo';
            query: string;
            limit: number;
        }): NativeHostResult<TaskEditorSuggestions> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()
                || (input.field !== 'contexts' && input.field !== 'tags' && input.field !== 'assignedTo')
                || typeof input.query !== 'string' || input.query.length > 2000
                || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > NATIVE_HOST_MAX_WINDOW) {
                return fail('INVALID_INPUT', 'A task ID, a contexts, tags or assignedTo field, a query and a bounded limit are required');
            }
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            const derived = state.getDerivedState();
            const tokenCatalog = retainedTokenCatalog(state._allTasks, state.settings.taxonomy);
            return {
                ok: true,
                value: getTaskEditorSuggestions({
                    field: input.field,
                    text: input.query,
                    limit: input.limit,
                    knownTokens: input.field === 'tags' ? tokenCatalog.tags : tokenCatalog.contexts,
                    usage: input.field === 'tags' ? derived.tagTokenUsage : derived.contextTokenUsage,
                    people: state.people,
                    tasks: state.tasks,
                }),
            };
        },


        async saveTaskDraft(input: {
            id: string;
            base: Partial<TaskDraft>;
            patch: Partial<TaskDraft>;
            checklist?: { base: ChecklistItem[]; value: ChecklistItem[] };
            attachments?: { base: Attachment[]; value: Attachment[] };
            requestId?: string;
            mergeSyncedChanges?: boolean;
        }): Promise<NativeHostResult<{ id: string; draft: TaskDraft }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            if (!isObjectRecord(input.base) || !isObjectRecord(input.patch)) {
                return fail('INVALID_INPUT', 'base and patch must be objects');
            }
            if (input.mergeSyncedChanges !== undefined && typeof input.mergeSyncedChanges !== 'boolean') {
                return fail('INVALID_INPUT', 'mergeSyncedChanges must be a boolean');
            }
            const merging = input.mergeSyncedChanges === true;
            let checklistHalf: { base: ChecklistItem[]; value: ChecklistItem[] } | undefined;
            if (input.checklist !== undefined) {
                const half: Record<string, unknown> = isObjectRecord(input.checklist) ? input.checklist : {};
                const [checklistBase, checklistValue] = [readChecklist(half.base), readChecklist(half.value)];
                if (!checklistBase || !checklistValue) {
                    return fail('INVALID_INPUT', 'checklist needs a base and a value, each a checklist of at most 1,000 items');
                }
                checklistHalf = { base: checklistBase, value: checklistValue };
            }
            let attachmentsHalf: { base: Attachment[]; value: Attachment[] } | undefined;
            if (input.attachments !== undefined) {
                const half: Record<string, unknown> = isObjectRecord(input.attachments) ? input.attachments : {};
                const [attachmentsBase, attachmentsValue] = [readNativeAttachments(half.base), readNativeAttachments(half.value)];
                if (!attachmentsBase || !attachmentsValue) {
                    return fail('INVALID_INPUT', 'attachments needs a base and a value, each a list of at most 1,000 attachments');
                }
                attachmentsHalf = { base: attachmentsBase, value: attachmentsValue };
            }
            const fields = Object.keys(input.patch) as TaskDraftField[];
            if (fields.length === 0 && !checklistHalf && !attachmentsHalf) return fail('INVALID_INPUT', 'patch must include a draft field');
            if (fields.some((field) => !DRAFT_FIELD_SET.has(field))) {
                return fail('INVALID_INPUT', 'patch fields must be task draft fields');
            }
            const mismatchedFields = TASK_DRAFT_FIELD_KEYS.filter((field) =>
                Object.prototype.hasOwnProperty.call(input.base, field)
                !== Object.prototype.hasOwnProperty.call(input.patch, field));
            if (Object.keys(input.base).length !== fields.length || mismatchedFields.length > 0) {
                const named = mismatchedFields.length > 0 ? `: ${mismatchedFields.join(', ')}` : '';
                return fail('INVALID_INPUT', `base and patch fields must match${named}`);
            }

            const withoutRequest = input.requestId === undefined && !replayTokensRequired();
            if (!withoutRequest && (typeof input.requestId !== 'string' || !CAPTURE_ID_PATTERN.test(input.requestId))) {
                return fail('INVALID_INPUT', 'A request UUID is required');
            }

            const focusedBefore = useTaskStore.getState()._tasksById.get(input.id)?.isFocusedToday === true;


            const payload = JSON.stringify(['saveTaskDraft', input.id, input.base, input.patch, checklistHalf ?? null,
                ...(attachmentsHalf ? [attachmentsHalf] : []), ...(merging ? [{ mergeSyncedChanges: true }] : [])]);
            const write = async (): Promise<NativeHostResult<{ id: string; draft: TaskDraft }> | NativeUnsavedWrite<{ id: string; draft: TaskDraft }>> => {
                const state = useTaskStore.getState();
                const task = state._tasksById.get(input.id);
                if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
                if (isInArchivedProject(task)) return fail('INVALID_INPUT', 'Task is read-only while its project is archived');

                const base = toDraftValues(input.base);
                const patch = toDraftValues(input.patch);
                for (const field of fields) {
                    const value = patch[field];
                    let valid = DRAFT_VALUE_CHECKS[field](value);
                    if (valid && field === 'projectId' && value && value !== task.projectId) {
                        const project = state._projectsById.get(value as string);
                        valid = Boolean(project && isSelectableProjectForTaskAssignment(project));
                    }
                    if (valid && field === 'areaId' && value && value !== task.areaId) {
                        valid = state.areas.some((area) => area.id === value && !area.deletedAt);
                    }
                    if (valid && field === 'sectionId' && value) {

                        const projectId = Object.prototype.hasOwnProperty.call(patch, 'projectId') ? patch.projectId : task.projectId;
                        valid = state.sections.some((section) => section.id === value && section.projectId === projectId && !section.deletedAt);
                    }
                    if (!valid) return fail('INVALID_INPUT', `${field} is not a valid value`);
                }

                if ((patch.status ?? task.status) === 'reference') {
                    for (const field of ['priority', 'timeEstimate'] as const) {
                        if (patch[field]) return fail('INVALID_INPUT', `${field} cannot be set while status is reference`);
                    }
                }
                const current = createTaskDraft(task);


                const nextTitle = typeof patch.title === 'string' && typeof base.title === 'string'
                    ? resolveTaskDraftTitle(patch.title, base.title)
                    : patch.title;
                let canonicalTokenReplayMatched = false;
                const conflicts: string[] = fields.filter((field) => {
                    if (isSameDraftValue(current[field], base[field])) return false;


                    const isTokenField = field === 'contexts' || field === 'tags';
                    const nextValue = field === 'title' ? nextTitle
                        : isTokenField ? formatTaskTokenInput(serializeTaskDraftTokens(patch[field] as string, field))
                            : patch[field];
                    const matches = isSameDraftValue(current[field], nextValue);
                    if (isTokenField && matches && !isSameDraftValue(patch[field], nextValue)) {
                        canonicalTokenReplayMatched = true;
                    }
                    return !matches;
                });
                const savedChecklist = toChecklist(task.checklist);
                const nextChecklist = checklistHalf?.value.filter((item) => item.title.trim() !== '');
                const checklistChanges = checklistHalf && nextChecklist && !sameChecklist(savedChecklist, nextChecklist) ? checklistHalf : null;
                if (checklistChanges && !sameChecklist(savedChecklist, checklistChanges.base)) conflicts.push('checklist');
                if (conflicts.length > 0 && !merging) {
                    return fail('STALE_REVISION', `Task changed while editing: ${conflicts.join(', ')}`);
                }
                if (canonicalTokenReplayMatched) {
                    logInfo('Native canonical token retry matched', {
                        scope: 'native-host', category: 'validation',
                        context: { releaseCheck: 'v1.3.3/native-token-replay', outcome: 'matched' },
                    });
                }

                const pending: Partial<TaskDraft> = Object.fromEntries(fields
                    .filter((field) => isSameDraftValue(current[field], base[field]))
                    .map((field) => [field, patch[field]]));


                let mergedChecklist: ChecklistItem[] | undefined;
                for (const field of conflicts as Array<TaskDraftField | 'checklist'>) {
                    if (field === 'checklist') {
                        mergedChecklist = mergeTaskDraftOntoLatest({ ...task, checklist: checklistChanges!.base },
                            { checklist: checklistChanges!.value }, task).checklist ?? checklistChanges!.value;
                    } else if (field === 'tags' || field === 'contexts') {
                        const tokens = (value: unknown) => serializeTaskDraftTokens(value as string, field);
                        const merged = mergeTaskDraftOntoLatest({ ...task, [field]: tokens(base[field]) },
                            { [field]: tokens(patch[field]) }, task)[field] as string[] | undefined;


                        if (merged) (pending as Record<string, unknown>)[field] = merged.join(', ');
                    } else {
                        (pending as Record<string, unknown>)[field] = patch[field];
                    }
                }
                const draft = clearInvalidTaskDraftSection(applyTaskDraftPatch(current, pending), state.sections);
                if (draft.focusedToday && !task.isFocusedToday) {
                    const focused = taskEditorModel(task, { ...draft, focusedToday: false }, new Date()).focusStar;
                    if (!focused.canToggle) {
                        return fail('ACTION_FAILED', getFocusStarBlockedText(translate, focused,
                            normalizeFocusTaskLimit(state.settings.gtd?.focusTaskLimit)) ?? 'Focus unavailable');
                    }
                }

                const updates = buildTaskEditUpdatePatch({
                    draft,
                    checklist: mergedChecklist ?? (checklistChanges ? checklistChanges.value : task.checklist),
                    attachments: attachmentsHalf
                        ? mergeTaskDraftAttachments(task.attachments ?? [], attachmentsHalf.base, attachmentsHalf.value)
                        : task.attachments,
                }, task);
                if (!updates) return fail('INVALID_INPUT', 'title must not be blank');
                if (Object.keys(updates).length === 0) return { ok: true, value: { id: input.id, draft: current } };
                const landed = await runStoreWrite(() => useTaskStore.getState().updateTask(input.id, updates));
                if (conflicts.length > 0) {

                    logInfo('Native draft saved onto a synced change', {
                        scope: 'native-host', category: 'sync',
                        context: { releaseCheck: 'v1.3.8/native-draft-merge', fields: [...conflicts].sort().join(',') },
                    });
                }
                return settleWrite(landed, { id: input.id, draft: createTaskDraft(useTaskStore.getState()._tasksById.get(input.id) ?? task) });
            };
            const result = withoutRequest ? await saveDraftWithoutRequest(input.id, payload, write) : await receipts.run(input.requestId, payload, write);
            if (result.ok && !focusedBefore && useTaskStore.getState()._tasksById.get(input.id)?.isFocusedToday) {
                logInfo('Editor Focus star saved', {
                    scope: 'native-host', category: 'storage',
                    context: { releaseCheck: 'v1.3.3/editor-focus-star' },
                });
            }
            return result;
        },


        editTaskDraft(input: {
            id: string;
            draft: TaskDraft;
            edit?: NativeTaskDraftEdit;
            checklist?: ChecklistItem[];
            displayValues?: boolean;
            mainFields?: boolean;
        }): NativeHostResult<NativeTaskEditorModel> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim()) return fail('INVALID_INPUT', 'Task ID is required');
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            const draft = readTaskDraft(input.draft, task);
            if (!draft) return fail('INVALID_INPUT', 'draft must hold every task draft field with a valid value');
            const checklist = input.checklist === undefined ? undefined : readChecklist(input.checklist);
            if (checklist === null || (input.checklist !== undefined && !isNativeJsonWithinBytes(input.checklist))) {
                return fail('INVALID_INPUT', 'checklist must be a bounded complete editor list of at most 1,000 items');
            }
            const now = new Date();
            const edited = input.edit === undefined ? draft : applyNativeTaskDraftEdit(draft, input.edit, {
                task,
                now,
                formatDate: createDateFormatter(dateFormatting()),
                defaultScheduleTime: normalizeClockTimeInput(state.settings.gtd?.defaultScheduleTime) || '',
            });
            if (!edited) return fail('INVALID_INPUT', 'edit is not a valid editor edit');
            return { ok: true, value: taskEditorModel(task, edited, now, checklist, input.displayValues === true, input.mainFields === true) };
        },


        async createInboxTask(input: { title: string; captureId: string }): Promise<NativeHostResult<{ id: string }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.title !== 'string' || !input.title.trim()
                || typeof input.captureId !== 'string' || !CAPTURE_ID_PATTERN.test(input.captureId)) {
                return fail('INVALID_INPUT', 'Task title and capture UUID are required');
            }
            try {
                const result = await useTaskStore.getState().addTask(input.title, { status: 'inbox' }, { captureId: input.captureId });
                if (!result.success || !result.id) {
                    const failure = useTaskStore.getState().persistenceFailure;
                    return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? result.error ?? 'Task creation failed');
                }
                const saved = await save();
                if (!saved.ok) return saved;
                return { ok: true, value: { id: result.id } };
            } catch (error) {
                return fail('ACTION_FAILED', error instanceof Error ? error.message : String(error));
            }
        },

        async createProject(input: { title: string; areaId: string | null; requestId: string }): Promise<NativeHostResult<{ id: string }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.title !== 'string' || !input.title.trim()
                || (input.areaId !== null && typeof input.areaId !== 'string')
                || typeof input.requestId !== 'string' || !CAPTURE_ID_PATTERN.test(input.requestId)) {
                return fail('INVALID_INPUT', 'Project title, area ID, and request UUID are required');
            }


            const id = input.requestId.toLowerCase();
            return receipts.run(input.requestId, JSON.stringify(['createProject', input.title, input.areaId]), async () => {
                const state = useTaskStore.getState();
                if (state._allProjects.some((project) => project.id === id)) return { ok: true, value: { id } };
                const area = state.areas.find((candidate) => candidate.id === input.areaId && !candidate.deletedAt);

                const created = await state.addProject(input.title, area?.color || DEFAULT_PROJECT_COLOR, { areaId: area?.id, id });
                return created ? { ok: true, value: { id: created.id } } : fail('ACTION_FAILED', useTaskStore.getState().error ?? 'Project creation failed');
            });
        },


        async setTaskFocus(input: { id: string; focused: boolean; taskRevision?: string }): Promise<NativeHostResult<{ id: string; focused: boolean } | { blocked: string; blockedTitle: string }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim() || typeof input.focused !== 'boolean' || !isRevision(input.taskRevision)) {
                return fail('INVALID_INPUT', 'Task ID, target focus state and the revision the view showed are required');
            }
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            try {
                if (Boolean(task.isFocusedToday) === input.focused) {
                    if (state.persistenceFailure) await state.retryPersistence();
                } else {

                    const refused = refuseStaleTasks([task.id], { [task.id]: input.taskRevision });
                    if (refused) return refused;
                    const action = state.getFocusStarAction(task);
                    if (!action.canToggle) return { ok: true, value: {
                        blocked: getFocusStarBlockedText(translate, action, normalizeFocusTaskLimit(state.settings.gtd?.focusTaskLimit)) ?? '',
                        blockedTitle: tFallback(translate, 'digest.focus', 'Focus'),
                    } };
                    if (action.patch.isFocusedToday !== input.focused) return fail('ACTION_FAILED', 'Focus action did not match target state');
                    const result = await state.updateTask(input.id, action.patch);
                    if (!result.success) {
                        const failure = useTaskStore.getState().persistenceFailure;
                        return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? result.error ?? 'Task focus failed');
                    }
                }
                const saved = await save();
                if (!saved.ok) return saved;
                return { ok: true, value: { id: input.id, focused: input.focused } };
            } catch (error) {
                const failure = useTaskStore.getState().persistenceFailure;
                return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? (error instanceof Error ? error.message : String(error)));
            }
        },


        async setProjectFocus(input: { id: string; focused: boolean; projectRevision?: string }): Promise<NativeHostResult<{ id: string; focused: boolean } | { blocked: '' }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim() || typeof input.focused !== 'boolean' || !isRevision(input.projectRevision)) {
                return fail('INVALID_INPUT', 'Project ID, target focus state and the revision the view showed are required');
            }
            const state = useTaskStore.getState();
            const project = state._projectsById.get(input.id);
            if (!project || project.deletedAt) return fail('INVALID_INPUT', 'Project is not available');
            try {
                if (Boolean(project.isFocused) === input.focused) {
                    if (state.persistenceFailure) await state.retryPersistence();
                } else {

                    const refused = refuseStaleProjects([project.id], { [project.id]: input.projectRevision });
                    if (refused) return refused;
                    await state.toggleProjectFocus(input.id);
                    const after = useTaskStore.getState();
                    const failure = after.persistenceFailure;
                    if (failure) return fail('SAVE_FAILED', failure.message);
                    if (Boolean(after._projectsById.get(input.id)?.isFocused) !== input.focused) return { ok: true, value: { blocked: '' } };
                }
                const saved = await save();
                if (!saved.ok) return saved;
                return { ok: true, value: { id: input.id, focused: input.focused } };
            } catch (error) {
                const failure = useTaskStore.getState().persistenceFailure;
                return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? (error instanceof Error ? error.message : String(error)));
            }
        },


        async completeTask(input: { id: string; taskRevision?: string }): Promise<NativeHostResult<{
            id: string;
            undo?: { previousStatus: TaskStatus; wasFocusedToday: boolean; taskRevision: string };
            toast?: { message: string; undoLabel: string };
        }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim() || !isRevision(input.taskRevision)) {
                return fail('INVALID_INPUT', 'Task ID and the revision the view showed are required');
            }
            const state = useTaskStore.getState();
            const task = state._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');
            try {
                if (task.status === 'done' && state.persistenceFailure) {
                    await state.retryPersistence();
                } else if (task.status !== 'done') {
                    if (isStatusListTaskReadOnly(task, state._allProjects)) {
                        logWarn('Native completion refused for a read-only project', {
                            scope: 'native-host', category: 'validation',
                            context: { releaseCheck: 'v1.3.3/native-readonly-completion' },
                        });
                        return fail('INVALID_INPUT', 'Task is read-only while its project is archived or deleted');
                    }

                    const refused = refuseStaleTasks([task.id], { [task.id]: input.taskRevision });
                    if (refused) return refused;
                    const result = await state.updateTask(input.id, { status: 'done' });
                    if (!result.success) {
                        const failure = useTaskStore.getState().persistenceFailure;
                        return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? result.error ?? 'Task completion failed');
                    }
                    const saved = await save();
                    if (!saved.ok) return saved;
                    const completed = useTaskStore.getState()._tasksById.get(input.id);
                    if (!completed) return { ok: true, value: { id: input.id } };
                    return { ok: true, value: {
                        id: input.id,
                        undo: { previousStatus: task.status, wasFocusedToday: task.isFocusedToday === true, taskRevision: taskRevisionOf(completed) },
                        toast: { message: formatTaskMarkedDoneMessage(translate, task.title), undoLabel: tFallback(translate, 'common.undo', 'Undo') },
                    } };
                }
                const saved = await save();
                if (!saved.ok) return saved;
                return { ok: true, value: { id: input.id } };
            } catch (error) {
                return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
            }
        },


        async undoTaskCompletion(input: { id: string; previousStatus: TaskStatus; wasFocusedToday: boolean; taskRevision: string }): Promise<NativeHostResult<{ id: string }>> {
            const ready = readiness();
            if (!ready.ok) return ready;
            if (!input || typeof input.id !== 'string' || !input.id.trim() || !TASK_STATUSES.includes(input.previousStatus)
                || input.previousStatus === 'done' || typeof input.wasFocusedToday !== 'boolean' || !isRevision(input.taskRevision)) {
                return fail('INVALID_INPUT', 'Task ID, its status before completion, its star and the completion revision are required');
            }
            const task = useTaskStore.getState()._tasksById.get(input.id);
            if (!task || task.deletedAt) return fail('TASK_NOT_FOUND', 'Task not found');

            const undone = task.status === 'done';
            if (undone) {
                if (taskRevisionOf(task) !== input.taskRevision) {
                    return fail('STALE_REVISION', 'The task changed after it was marked done; it was not undone');
                }
                try {
                    await undoTaskCompletion(input.id, input.previousStatus, input.wasFocusedToday);
                } catch (error) {
                    const failure = useTaskStore.getState().persistenceFailure;
                    return fail(failure ? 'SAVE_FAILED' : 'ACTION_FAILED', failure?.message ?? (error instanceof Error ? error.message : String(error)));
                }
            }
            logInfo('Native completion Undo', { scope: 'native-host', force: true,
                context: { releaseCheck: 'v1.3.8/native-undo-writes', kind: 'completion', outcome: undone ? 'undone' : 'skipped' } });
            const saved = await save();
            if (!saved.ok) return saved;
            return { ok: true, value: { id: input.id } };
        },
    };
    self = contract as unknown as Record<string, unknown>;


    gateStoreCommands(self, { ungated: NATIVE_CONTRACT_UNGATED_METHODS, promiseCommands: NATIVE_CONTRACT_PROMISE_COMMANDS });
    return contract;
}


export type NativeInboxProcessingView = ProcessInboxStepView & {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;

    revision: string;
    sessionId: string;
    taskId: string;
    progress: { processed: number; total: number; label: string };
    draft: ProcessInboxDraft;

    suggestionRevision: number;
    aiClarify: { label: string; working: string } | null;
    session?: NativeInboxSessionState;
};


export type NativeInboxProcessingResult = {
    view: NativeInboxProcessingView | null;

    notice: ProcessInboxNotice | null;


    toast: { message: string; undoLabel: string; undo?: NativeInboxUndoOffer; undoReceipt?: NativeInboxDecisionUndo } | null;
};


export type NativeInboxDecisionUndo = {
    taskId: string;
    kind: 'discarded' | 'completed' | 'filed';
    previousStatus: TaskStatus;
    wasFocusedToday: boolean;
    restoreUpdates: Partial<Task>;
};

type InboxProcessingDeps = {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    receipts: NativeRequestReceipts;
    revision: (now: Date) => string;
    t: () => (key: string) => string;
    formatDate: () => DateFormatter;
    language: () => string;
    groupDeferredProjects: boolean;
    retainedTokenCatalog: typeof getTaskTokenCatalog;
};

type InboxProcessingEntry = {
    id: string;
    mode: ProcessInboxMode;
    suggestionRevision: number;
    session: ProcessInboxSession;
    answers: ProcessInboxAnswers;
    draft: ProcessInboxDraft;
    projectUnavailable: 'none' | 'untold' | 'told';
    closedDestination: { projectId: string; sectionId: string | null; replaced: boolean } | null;

    taskRevision: string;

    base: Task;

    mergeSyncedChanges: boolean;
    progress: { total: number; processed: number };

    ended: boolean;

    requests: Map<string, { key: string; notice: ProcessInboxNotice | null; toast: NativeInboxProcessingResult['toast']; saved: boolean }>;
    prepared: Map<string, {
        request: NativeInboxWriteRequest;
        preparedJSON: string;
        result: NativeInboxDurableResult;
        saved: boolean;
        advanced: boolean;
        nextSession: ProcessInboxSession | null;
        selectedProjectId: string | null;
        committed: Parameters<typeof formatProcessInboxCommitMessage>[1] | null;
        title: string;
    }>;
};

const SYNC_BOOKKEEPING_FIELDS = new Set<keyof Task>(['updatedAt', 'rev', 'revBy']);
const INBOX_PROCESSING_MODES = new Set(['guided', 'quick']);
const INBOX_TEXT_FIELDS = new Set(['title', 'description', 'tokenInput', 'projectSearch', 'assignedTo', 'delegateWho', 'nextAction']);
const INBOX_DATE_FIELDS = new Set(['startTime', 'dueDate', 'reviewAt', 'followUp']);
const INBOX_TEXT_LIMIT = 10_000;
const inboxTextLimit = (field: string) => field === 'title' ? INBOX_TITLE_LIMIT : field === 'description' ? INBOX_NOTE_LIMIT : INBOX_TEXT_LIMIT;
const isInboxText = (value: unknown, limit = INBOX_TEXT_LIMIT): value is string => typeof value === 'string' && value.length <= limit;
const isInboxTextTooLong = (edit: unknown) => isObjectRecord(edit) && typeof edit.value === 'string' && edit.value.length > inboxTextLimit(String(edit.field));
const inboxTaskRevision = (task: Task) => `${task.rev ?? ''}:${task.revBy ?? ''}:${task.updatedAt}`;

function isValidInboxEdit(edit: unknown): edit is ProcessInboxDraftEdit {
    if (!isObjectRecord(edit)) return false;
    const state = useTaskStore.getState();
    const { value } = edit;
    switch (edit.type) {
        case 'set':
            return typeof edit.field === 'string' && INBOX_TEXT_FIELDS.has(edit.field) && isInboxText(value, inboxTextLimit(edit.field));
        case 'setExtraActions':
            return Array.isArray(value) && value.length <= NATIVE_HOST_MAX_WINDOW && value.every((text) => isInboxText(text));
        case 'setExtraAction':
            return Number.isSafeInteger(edit.index) && (edit.index as number) >= 0
                && (edit.index as number) < NATIVE_HOST_MAX_WINDOW && isInboxText(value);
        case 'setPriority':
            return value === null || PROCESS_INBOX_PRIORITY_OPTIONS.includes(value as TaskPriority);
        case 'setEnergyLevel':
            return value === null || PROCESS_INBOX_ENERGY_LEVEL_OPTIONS.includes(value as never);
        case 'setTimeEstimate':
            return value === null || INBOX_TIME_ESTIMATES.includes(value as TimeEstimate) || isCustomInboxTimeEstimate(value as TimeEstimate);
        case 'setSomedaySection':
            return value === null || (typeof value === 'string'
                && (state.settings.gtd?.viewSections?.someday ?? []).some((section) => section.id === value));
        case 'setArea':
            return value === null || state.areas.some((area) => area.id === value && !area.deletedAt);
        case 'setProjectBrowseScope':
            return isObjectRecord(value) && (
                ((value.kind === 'all' || value.kind === 'none') && Object.keys(value).length === 1)
                || (value.kind === 'area' && Object.keys(value).length === 2 && typeof value.areaId === 'string'
                    && state.areas.some((area) => area.id === value.areaId && !area.deletedAt))
            );
        case 'setSection':

            return value === null || state.sections.some((section) => section.id === value && !section.deletedAt);
        case 'selectProject': {
            if (value === null) return true;
            const project = typeof value === 'string' ? state._projectsById.get(value) : undefined;
            return Boolean(project && isSelectableProjectForTaskAssignment(project));
        }
        case 'toggleContext':
        case 'addContext':
        case 'toggleTag':
        case 'applyTokenSuggestion':
            return typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
        case 'addToken':
            return edit.kind === undefined || edit.kind === 'context' || edit.kind === 'tag';
        case 'setDate':
            return typeof edit.field === 'string' && INBOX_DATE_FIELDS.has(edit.field)
                && (value === null || (typeof value === 'string' && DATE_ONLY_PATTERN.test(value) && safeParseDate(value) !== null));
        case 'setPickedDate':
            return typeof edit.field === 'string' && INBOX_DATE_FIELDS.has(edit.field)
                && typeof edit.day === 'string' && DATE_ONLY_PATTERN.test(edit.day) && safeParseDate(edit.day) !== null;
        case 'setDateOnly':
            return typeof edit.field === 'string' && INBOX_DATE_FIELDS.has(edit.field) && typeof value === 'boolean';
        case 'setTime':
            return typeof edit.field === 'string' && INBOX_DATE_FIELDS.has(edit.field) && typeof value === 'string' && CLOCK_TIME_PATTERN.test(value);
        case 'toggleAdvancedOptions':
            return true;
        default:
            return false;
    }
}

function createInboxProcessingMethods(deps: InboxProcessingDeps) {


    const sessions = new Map<string, InboxProcessingEntry>();
    const busy = () => fail('ACTION_FAILED', 'Earlier Process Inbox changes are not saved yet. Retry them first.');
    const owesSave = (entry: InboxProcessingEntry) => Array.from(entry.requests.values()).some((done) => !done.saved)
        || Array.from(entry.prepared.values()).some((done) => !done.saved);
    const awaitingNextView = (entry: InboxProcessingEntry) => Array.from(entry.prepared.values()).some((done) => !done.advanced);

    const markAllSaved = () => {
        for (const entry of sessions.values()) {
            for (const done of entry.requests.values()) done.saved = true;
            for (const done of entry.prepared.values()) done.saved = true;
        }
    };
    let similarity: { tasks: Task[]; index: TaskSimilarityIndex } | null = null;

    const context = () => {
        const state = useTaskStore.getState();
        return {
            state,
            plan: resolveProcessInboxPlan(state.settings),
            queue: selectProcessInboxQueue(state.tasks, state.projects),
            parseTitle: createProcessInboxTitleParser({
                settings: state.settings, tasks: state.tasks, people: state.people, projects: state.projects, areas: state.areas,
            }),
        };
    };

    const processInboxDefaultAreaId = (): string | null => {
        const { settings, areas } = useTaskStore.getState();
        return resolveDefaultNewTaskAreaId(settings, areas) ?? null;
    };


    const openCurrent = (entry: InboxProcessingEntry, queue: Task[]): boolean => {
        const task = getProcessInboxCurrentCandidate(entry.session, queue);
        if (!task) return false;
        entry.answers = { ...INITIAL_PROCESS_INBOX_ANSWERS };
        entry.draft = createProcessInboxDraft(task, processInboxDefaultAreaId());
        entry.projectUnavailable = 'none';
        entry.closedDestination = null;
        entry.taskRevision = inboxTaskRevision(task);
        entry.base = task;
        return true;
    };

    const chooseReopenedProject = (entry: InboxProcessingEntry, task: Task) => {
        const closed = entry.closedDestination;
        if (!closed || !canProcessInboxFileIntoProject(closed.projectId, task, useTaskStore.getState()._allProjects)) return;
        if (!closed.replaced && !entry.draft.projectId && !entry.draft.convertToProject) {
            entry.draft = { ...entry.draft, projectId: closed.projectId, sectionId: closed.sectionId };
        }
        entry.projectUnavailable = 'none';
        entry.closedDestination = null;
    };

    const dropClosedDestination = (entry: InboxProcessingEntry, task: Task) => {
        const { _allProjects, sections, _allAreas } = useTaskStore.getState();
        if (entry.mergeSyncedChanges && isProcessInboxDestinationClosedAfterSyncedMove({
            draft: entry.draft, openedDraft: createProcessInboxDraft(entry.base, processInboxDefaultAreaId()), openedTask: entry.base, latestTask: task,
        }, { projects: _allProjects, sections, areas: _allAreas })) {
            Object.assign(entry, withInboxDestinationOf(entry, task, processInboxDefaultAreaId()));
            logInfo('Process Inbox took the synced destination', {
                scope: 'native-host', category: 'sync', force: true, context: { releaseCheck: 'v1.4.2/inbox-moved-destination' },
            });
        }
        chooseReopenedProject(entry, task);
        const { projectId, sectionId, areaId } = entry.draft;
        if (!isProcessInboxAreaOpen(areaId, _allAreas)) entry.draft = { ...entry.draft, areaId: null };
        if (projectId && !canProcessInboxFileIntoProject(projectId, task, _allProjects)) {
            entry.draft = { ...entry.draft, projectId: null, sectionId: null };
            entry.projectUnavailable = 'untold';
            entry.closedDestination = { projectId, sectionId: sectionId ?? null, replaced: false };
        } else if (!isProcessInboxSectionOpen(sectionId, projectId, sections)) {
            entry.draft = { ...entry.draft, sectionId: null };
        }
    };

    const chooseProject = (entry: InboxProcessingEntry, projectId: string | null) => {
        entry.draft = applyProcessInboxDraftEdit(entry.draft, { type: 'selectProject', value: projectId }, context().plan);
        entry.projectUnavailable = 'none';
        entry.closedDestination = null;
    };

    const replaceClosedDestination = (entry: InboxProcessingEntry) => {
        if (entry.closedDestination) entry.closedDestination.replaced = true;
    };

    const reloadEditedTask = (entry: InboxProcessingEntry, task: Task) => {
        if (!sameProcessInboxDestination(entry.base, task)) replaceClosedDestination(entry);
        entry.draft = reloadProcessInboxDraft(entry.draft, task, processInboxDefaultAreaId());
        entry.taskRevision = inboxTaskRevision(task);
        entry.base = task;
    };

    const tellProjectUnavailable = (entry: InboxProcessingEntry, kind: ProcessInboxCommitKind | 'convert'): ProcessInboxNotice | null => {
        if (entry.projectUnavailable !== 'untold' || kind === 'trash' || kind === 'skip' || kind === 'convert') return null;
        entry.projectUnavailable = 'told';
        return getProcessInboxNotice(deps.t(), 'project-unavailable');
    };

    const mergeOntoLatest = (entry: InboxProcessingEntry, task: Task) => {
        entry.draft = rebaseInboxDraft(entry, task, processInboxDefaultAreaId());
        entry.base = task;
        entry.taskRevision = inboxTaskRevision(task);
    };

    const takeSyncedChanges = (entry: InboxProcessingEntry, task: Task) => {
        if (!entry.mergeSyncedChanges || inboxTaskRevision(task) === entry.taskRevision) return;
        const fields = (Object.keys({ ...entry.base, ...task }) as Array<keyof Task>)
            .filter((field) => !SYNC_BOOKKEEPING_FIELDS.has(field) && JSON.stringify(task[field] ?? null) !== JSON.stringify(entry.base[field] ?? null)).sort();
        mergeOntoLatest(entry, task);
        logInfo('Native Process Inbox saved onto a synced change', {
            scope: 'native-host', category: 'sync', force: true, context: { releaseCheck: 'v1.4.1/ios-inbox-merge', fields: fields.join(',') },
        });
    };

    const buildView = (entry: InboxProcessingEntry): NativeInboxProcessingView | null => {
        const { state, plan, queue } = context();
        const task = entry.ended ? null : getProcessInboxCurrentCandidate(entry.session, queue);
        if (!task) return null;
        dropClosedDestination(entry, task);
        const now = new Date();
        const t = deps.t();
        const browseScope = entry.draft.projectBrowseScope ?? (entry.draft.areaId ? { kind: 'area', areaId: entry.draft.areaId } : { kind: 'all' });
        if (browseScope?.kind === 'area'
            && !state.areas.some((area) => area.id === browseScope.areaId && !area.deletedAt)) {
            entry.draft = { ...entry.draft, projectBrowseScope: { kind: 'all' } };
        }
        if (similarity?.tasks !== state._allTasks) {
            similarity = { tasks: state._allTasks, index: createTaskSimilarityIndex(state._allTasks) };
        }
        const progress = getProcessInboxProgress(entry.progress, getProcessInboxRemainingCandidates(entry.session, queue).length, entry.session);
        entry.progress = progress;
        return {
            version: NATIVE_HOST_CONTRACT_VERSION,
            revision: deps.revision(now),
            sessionId: entry.id,
            suggestionRevision: entry.suggestionRevision,
            taskId: task.id,
            progress: { ...progress, label: formatProcessInboxProgressLabel(t, progress.processed, progress.total) },
            draft: entry.draft,
            ...(entry.mergeSyncedChanges ? { session: { opened: entry.base, answers: entry.answers } } : {}),
            aiClarify: state.settings.ai?.enabled === true ? { label: t('taskEdit.aiClarify'), working: t('ai.working') } : null,
            ...buildProcessInboxStepView({
                task,
                draft: entry.draft,
                answers: entry.answers,
                mode: entry.mode,
                plan,
                settings: state.settings,
                tasks: state.tasks,
                tokenCatalog: deps.retainedTokenCatalog(state._allTasks, state.settings.taxonomy),
                projects: state.projects,
                sections: state.sections,
                areas: state.areas,
                people: state.people,
                similarityIndex: similarity.index,
                t,
                formatDate: deps.formatDate(),
                language: deps.language(),
                now,
                groupDeferredProjects: deps.groupDeferredProjects,
                projectUnavailable: entry.projectUnavailable !== 'none',
            }),
        };
    };


    const refuse = createRefusal(deps.t);
    const current = (input: { sessionId: unknown; taskId: unknown; step: unknown }): NativeHostResult<{ entry: InboxProcessingEntry; task: Task }> => {
        const entry = typeof input.sessionId === 'string' ? sessions.get(input.sessionId) : undefined;
        if (!entry || entry.ended) return refuse('STALE_REVISION', 'process.interrupted');
        const { plan, queue } = context();
        const task = getProcessInboxCurrentCandidate(entry.session, queue);
        if (!task || task.id !== input.taskId) return refuse('STALE_REVISION', 'process.itemLeftInbox');
        if (!entry.mergeSyncedChanges && inboxTaskRevision(task) !== entry.taskRevision) {
            return refuse('STALE_REVISION', 'process.stepChanged');
        }
        if (input.step !== resolveProcessInboxStep(entry.answers, entry.mode, plan)) {
            return refuse('STALE_REVISION', 'process.stepChanged');
        }
        dropClosedDestination(entry, task);
        return { ok: true, value: { entry, task } };
    };

    const logProjectVisitEnd = (outcome: 'returned' | 'project-closed' | 'not-shown') => logInfo('Process Inbox project visit ended', {
        scope: 'native-host', force: true, context: { releaseCheck: 'v1.4.2/inbox-project-visit', outcome },
    });

    const takeStepInput = (
        entry: InboxProcessingEntry,
        task: Task,
        input: { edit?: ProcessInboxDraftEdit; mode?: ProcessInboxMode; reload?: boolean; refresh?: boolean },
    ): NativeHostResult<null> => {
        if (input.refresh === true && entry.mergeSyncedChanges) mergeOntoLatest(entry, task);
        if (input.reload === true && inboxTaskRevision(task) !== entry.taskRevision) {
            reloadEditedTask(entry, task);
            void logInfo('Inbox processing reloaded the edited task', {
                scope: 'inbox', force: true, context: { releaseCheck: 'v1.3.8/inbox-processing-editor-reload' },
            });
        }
        const sectionEdit = input.edit?.type === 'setSection' ? input.edit.value : null;
        if (sectionEdit !== null
            && useTaskStore.getState().sections.find((section) => section.id === sectionEdit)?.projectId !== entry.draft.projectId) {
            return fail('INVALID_INPUT', 'The section is not in the chosen project');
        }
        if (input.edit?.type === 'setArea' && input.edit.expectedSuggestionRevision !== undefined
            && (input.edit.expectedSuggestionRevision !== entry.suggestionRevision || entry.draft.convertToProject
                || task.projectId || task.areaId || !resolveSuggestedArea(input.edit.value, useTaskStore.getState().areas, entry.draft))) {
            return fail('INVALID_INPUT', 'The suggested Area is no longer available for this task');
        }
        if (input.edit?.type === 'setArea' && input.edit.expectedSuggestionRevision !== undefined) logAcceptedAIArea();
        if (input.edit?.type === 'setArea' || input.edit?.type === 'selectProject'
            || (input.edit?.type === 'set' && input.edit.field === 'title')) entry.suggestionRevision++;
        if (input.edit?.type === 'selectProject') chooseProject(entry, input.edit.value);
        else if (input.edit) entry.draft = applyProcessInboxDraftEdit(entry.draft, input.edit, context().plan);
        if (input.edit?.type === 'setArea') replaceClosedDestination(entry);
        if (input.mode) entry.mode = input.mode;
        return { ok: true, value: null };
    };

    const result = (entry: InboxProcessingEntry, notice: ProcessInboxNotice | null, toast: NativeInboxProcessingResult['toast']): NativeInboxProcessingResult => (
        { view: buildView(entry), notice, toast }
    );

    const writeFailure = (message: string | undefined, entry?: InboxProcessingEntry): NativeHostResult<never> => {
        const failure = useTaskStore.getState().persistenceFailure;
        return fail(failure ? 'SAVE_FAILED' : entry?.mergeSyncedChanges ? 'INVALID_INPUT' : 'ACTION_FAILED', failure?.message ?? message ?? 'Process Inbox write failed');
    };


    const once = async (
        entry: InboxProcessingEntry,
        requestId: string,
        key: string,
        run: () => Promise<NativeHostResult<{ notice: ProcessInboxNotice | null; toast: NativeInboxProcessingResult['toast']; wrote: boolean }>>,
    ): Promise<NativeHostResult<NativeInboxProcessingResult>> => {
        let done = entry.requests.get(requestId);
        if (done && done.key !== key) return fail('INVALID_INPUT', 'Request ID already belongs to another step');
        if (!done) {
            if (entry.requests.size >= 20) {
                const oldestSaved = Array.from(entry.requests.entries()).find(([, receipt]) => receipt.saved)?.[0];
                if (oldestSaved === undefined) return busy();
                entry.requests.delete(oldestSaved);
            }
            const outcome = await run();
            if (!outcome.ok) return outcome;
            done = { key, notice: outcome.value.notice, toast: outcome.value.toast, saved: !outcome.value.wrote };
            entry.requests.set(requestId, done);
        } else if (!done.saved && useTaskStore.getState().persistenceFailure) {
            try {
                await useTaskStore.getState().retryPersistence();
            } catch (error) {
                return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
            }
        }
        if (!done.saved) {
            const saved = await deps.save();
            if (!saved.ok) return saved;
            markAllSaved();
        }
        return { ok: true, value: result(entry, done.notice, done.toast) };
    };

    const isRequest = (input: unknown): input is { sessionId: string; taskId: string; requestId: string } => (
        isObjectRecord(input) && typeof input.sessionId === 'string' && typeof input.taskId === 'string'
        && typeof input.requestId === 'string' && CAPTURE_ID_PATTERN.test(input.requestId)
    );


    const draftWithoutAbandonedDate = (entry: InboxProcessingEntry, task: Task, action: 'back' | 'skip') => {
        const step = resolveProcessInboxStep(entry.answers, entry.mode, context().plan);
        const draft = withoutPickedDateOfStep(entry.draft, step, task);
        if (draft !== entry.draft) logInfo('Process Inbox left a picked date out', { scope: 'native-host', category: 'storage', force: true,
            context: { releaseCheck: 'v1.4.2/picked-date', step, action } });
        return draft;
    };

    const commitKind = async (
        entry: InboxProcessingEntry,
        task: Task,
        kind: Parameters<typeof commitProcessInboxDecision>[0],
        committed: Parameters<typeof formatProcessInboxCommitMessage>[1] | null,
        requestId: string,
    ) => {
        const { state, plan, queue, parseTitle } = context();
        const t = deps.t();
        const opened = entry.base;
        const merged = entry.mergeSyncedChanges ? ontoLatestInboxTask(entry, task, processInboxDefaultAreaId()) : null;
        if (merged) {
            entry.base = merged.base;
            entry.draft = merged.draft;
        }
        const title = entry.draft.title.trim() || task.title;

        const undoReceipt: NativeInboxDecisionUndo | undefined = committed ? {
            taskId: task.id,
            kind: committed === 'trash' ? 'discarded' : committed === 'done' ? 'completed' : 'filed',
            previousStatus: task.status,
            wasFocusedToday: task.isFocusedToday === true,


            restoreUpdates: Object.fromEntries(Object.entries(buildProcessInboxUndoRestoreUpdates(task)).map(([field, value]) => [field, value ?? null])),
        } : undefined;
        const ownId = requestRowId(requestId, 'project');
        const projects = requestProjects(() => ownId);


        let named: readonly Project[] = state.projects;
        if (kind === 'convert') {
            const bare = prepareProcessInboxProjectConversion({
                task, parsedTitle: parseTitle(entry.draft.title).title, title: entry.draft.title, nextActionDraft: entry.draft.nextAction,
                extraActionDrafts: entry.draft.extraActions, projects: [], showAreaField: false, areaId: null,
            });
            const matched = bare.ok ? withRequestProject(named, ownId, bare.projectTitle) : named;
            if (!matched) return fail('STALE_REVISION', 'The project this request created is gone');
            named = matched;
        }
        const outcome = await commitProcessInboxDecision(kind, {
            task: merged?.task ?? task,
            draft: kind === 'skip' ? draftWithoutAbandonedDate(entry, merged?.task ?? task, 'skip') : entry.draft,
            plan,
            settings: state.settings,
            projects: named,
            parseTitle,
            session: entry.session,
            candidates: queue,

            actions: {


                updateTask: entry.mergeSyncedChanges
                    ? async (id, updates) => {
                        const base = entry.base;
                        const latest = id === base.id ? useTaskStore.getState()._tasksById.get(id) : undefined;

                        const synced = latest ? (Object.keys(updates) as Array<keyof Task>)
                            .filter((field) => JSON.stringify(latest[field] ?? null) !== JSON.stringify(opened[field] ?? null)).sort() : [];
                        const written = await saveTaskDraftOntoLatest(id, base, updates, {
                            write: (taskId, next) => useTaskStore.getState().updateTask(taskId, next),
                            read: (taskId) => (taskId === base.id ? useTaskStore.getState()._tasksById.get(taskId) : undefined),
                            keepUntouched: true,
                        });
                        if (synced.length > 0) {
                            logInfo('Native Process Inbox saved onto a synced change', {
                                scope: 'native-host', category: 'sync',
                                context: { releaseCheck: 'v1.3.8/native-draft-merge', fields: synced.join(',') },
                            });
                        }
                        return written;
                    }
                    : (id, updates) => useTaskStore.getState().updateTask(id, updates),
                deleteTask: (id) => useTaskStore.getState().deleteTask(id),
                addTask: (taskTitle, props) => useTaskStore.getState().addTask(taskTitle, props),
                addProject: projects.addProject,
            },
            t,
        });
        if (projects.made.stale) return fail('STALE_REVISION', 'The project this request created is gone');
        if (kind !== 'skip') entry.draft = outcome.draft;
        if (!outcome.ok) {
            if (outcome.reason === 'write-failed' || outcome.reason === 'project-create-failed' || outcome.reason === null) {
                return writeFailure(outcome.notice?.message, entry);
            }
            return { ok: true as const, value: { notice: outcome.notice, toast: null, wrote: false } };
        }
        entry.session = outcome.session;
        if (!openCurrent(entry, context().queue)) entry.ended = true;
        return {
            ok: true as const,
            value: {
                notice: null,
                toast: committed
                    ? { message: formatProcessInboxCommitMessage(t, committed, title), undoLabel: tFallback(t, 'common.undo', 'Undo'), undoReceipt }
                    : null,
                wrote: true,
            },
        };
    };

    return {
        ...createInboxUndoMethods({ readiness: deps.readiness, receipts: deps.receipts }),


        async undoInboxDecision(input: NativeInboxDecisionUndo): Promise<NativeHostResult<{ taskId: string }>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || typeof input.taskId !== 'string' || !input.taskId
                || !['discarded', 'completed', 'filed'].includes(input.kind) || !TASK_STATUSES.includes(input.previousStatus)
                || typeof input.wasFocusedToday !== 'boolean' || !isObjectRecord(input.restoreUpdates)) {
                return fail('INVALID_INPUT', 'An Undo receipt from a Process Inbox commit is required');
            }
            const store = useTaskStore.getState();
            const task = store._allTasks.find((item) => item.id === input.taskId);
            if (!task) return fail('TASK_NOT_FOUND', 'Task not found');
            const restoreUpdates = Object.fromEntries(Object.entries(input.restoreUpdates).map(([field, value]) => [field, value ?? undefined])) as Partial<Task>;


            const now = buildProcessInboxUndoRestoreUpdates(task) as Record<string, unknown>;
            const plain = (value: unknown) => JSON.stringify(value === false ? null : value ?? null);

            const focusFull = !task.isFocusedToday && store.getFocusedCount() >= normalizeFocusTaskLimit(store.settings.gtd?.focusTaskLimit);
            const applied = input.kind === 'discarded' ? !task.deletedAt : !task.deletedAt && Object.entries(input.restoreUpdates)
                .every(([field, value]) => (focusFull && (field === 'isFocusedToday' || field === 'focusOrder')) || plain(now[field]) === plain(value));
            const logged = (outcome: 'undone' | 'skipped') => logInfo('Native Process Inbox Undo', { scope: 'native-host', force: true,
                context: { releaseCheck: 'v1.3.8/native-undo-writes', kind: input.kind, outcome } });
            if (applied) { logged('skipped'); return { ok: true, value: { taskId: input.taskId } }; }
            try {
                const result = input.kind === 'completed'
                    ? (await undoTaskCompletion(input.taskId, input.previousStatus, input.wasFocusedToday, { restoreUpdates }), { success: true })
                    : input.kind === 'discarded'
                        ? await store.restoreTask(input.taskId)
                        : await restoreTaskSnapshot(input.taskId, restoreUpdates);
                if (!result.success) {
                    const message = ('error' in result && result.error) || 'Process Inbox Undo failed';
                    return message.startsWith('STALE_REVISION') ? fail('STALE_REVISION', message.replace(/^STALE_REVISION:\s*/, '')) : writeFailure(message);
                }
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return message.startsWith('STALE_REVISION') ? fail('STALE_REVISION', message.replace(/^STALE_REVISION:\s*/, '')) : writeFailure(message);
            }
            logged('undone');
            const saved = await deps.save();
            if (!saved.ok) return saved;
            return { ok: true, value: { taskId: input.taskId } };
        },

        startInboxProcessing(input: { mode?: ProcessInboxMode; mergeSyncedChanges?: boolean; includeDetails?: boolean; resume?: NativeInboxResume } = {}): NativeHostResult<{
            sessionId: string | null;
            queue: { total: number; taskIds: string[] };
            view: NativeInboxProcessingView | null;
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || (input.mode !== undefined && !INBOX_PROCESSING_MODES.has(input.mode as string))
                || (input.includeDetails !== undefined && typeof input.includeDetails !== 'boolean')) {
                return fail('INVALID_INPUT', 'mode must be guided or quick');
            }
            if (input.mergeSyncedChanges !== undefined && typeof input.mergeSyncedChanges !== 'boolean') {
                return fail('INVALID_INPUT', 'mergeSyncedChanges must be a boolean');
            }
            const { resume } = input;
            if (resume !== undefined && !isNativeInboxResume(resume)) return fail('INVALID_INPUT', 'resume must be a stored Process Inbox item');
            if (resume && input.mergeSyncedChanges !== true) return fail('INVALID_INPUT', 'Only a session that merges synced changes can resume');
            const { queue } = context();
            const first = resume ? queue.find((task) => task.id === resume.taskId) : queue[0];
            if (resume && !first) return refuse('STALE_REVISION', 'process.itemLeftInbox');
            const taskIds = queue.slice(0, NATIVE_HOST_MAX_WINDOW).map((task) => task.id);
            if (!first) return { ok: true, value: { sessionId: null, queue: { total: 0, taskIds }, view: null } };
            if (sessions.size >= 4) {
                const oldestSaved = Array.from(sessions.values()).find((session) => !owesSave(session));
                if (!oldestSaved) return busy();
                sessions.delete(oldestSaved.id);
            }
            const entry: InboxProcessingEntry = {
                id: generateUUID(),
                mode: resume?.mode ?? input.mode ?? 'guided',
                session: startProcessInboxSession([first]),
                answers: resume?.answers ?? { ...INITIAL_PROCESS_INBOX_ANSWERS },
                draft: resume?.draft ?? createProcessInboxDraft(first, processInboxDefaultAreaId()),
                projectUnavailable: 'none',
                closedDestination: null,
                suggestionRevision: resume?.suggestionRevision ?? 0,
                taskRevision: inboxTaskRevision(resume?.opened ?? first),
                base: resume?.opened ?? first,
                mergeSyncedChanges: input.mergeSyncedChanges === true,
                progress: { total: 0, processed: 0 },
                ended: false,
                requests: new Map(),
                prepared: new Map(),
            };
            for (const waiting of resume?.waiting ?? []) {
                const { edit, ...rest } = waiting;
                if (edit === undefined || isValidInboxEdit(edit)) takeStepInput(entry, first, { ...rest, edit });
            }
            sessions.set(entry.id, entry);
            return { ok: true, value: { sessionId: entry.id, queue: { total: queue.length, taskIds }, view: buildView(entry)! } };
        },

        reloadInboxProcessingTask(input: { sessionId: string; taskId: string; step: string }): NativeHostResult<NativeInboxProcessingResult> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== 3
                || !(['sessionId', 'taskId', 'step'] as const).every((field) => typeof input[field] === 'string'
                    && input[field].length > 0 && input[field].length <= 500))
                return fail('INVALID_INPUT', 'An exact bounded Process Inbox editor return is required');
            const entry = sessions.get(input.sessionId);
            if (!entry || entry.ended || entry.session.currentTaskId !== input.taskId)
                return fail('STALE_REVISION', 'The processing editor no longer owns this item');
            const { plan, queue, state } = context();
            if (owesSave(entry) || awaitingNextView(entry) || state.persistenceFailure) return busy();
            if (resolveProcessInboxStep(entry.answers, entry.mode, plan) !== input.step)
                return fail('STALE_REVISION', 'The processing editor no longer owns this step');
            const latest = getProcessInboxCurrentCandidate(entry.session, queue);
            if (!latest) {
                entry.session = advanceProcessInboxSession(entry.session, queue);
                if (!openCurrent(entry, queue)) entry.ended = true;
            } else if (inboxTaskRevision(latest) !== entry.taskRevision) {
                reloadEditedTask(entry, latest);
            }
            return { ok: true, value: result(entry, null, null) };
        },

        getInboxProcessingStep(input: {
            sessionId: string;
            taskId: string;
            step: string;
            edit?: ProcessInboxDraftEdit;
            mode?: ProcessInboxMode;
            reload?: boolean;
            refresh?: boolean;
        }): NativeHostResult<NativeInboxProcessingView> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || typeof input.sessionId !== 'string' || typeof input.taskId !== 'string'
                || typeof input.step !== 'string'
                || (input.edit !== undefined && !isValidInboxEdit(input.edit))
                || (input.mode !== undefined && !INBOX_PROCESSING_MODES.has(input.mode))
                || (input.reload !== undefined && typeof input.reload !== 'boolean')
                || (input.refresh !== undefined && typeof input.refresh !== 'boolean')) {
                return isInboxTextTooLong(input.edit) ? refuse('INVALID_INPUT', 'process.textTooLong')
                    : fail('INVALID_INPUT', 'A session, task, step, and a valid edit, mode, reload or refresh are required');
            }
            const pendingEntry = sessions.get(input.sessionId);
            if (pendingEntry && awaitingNextView(pendingEntry)) return busy();
            const checked = current(input);
            if (!checked.ok) {
                if (input.refresh === true) logProjectVisitEnd('not-shown');
                return checked;
            }
            const { entry, task } = checked.value;
            const taken = takeStepInput(entry, task, input);
            if (!taken.ok) return taken;
            const view = buildView(entry)!;
            if (input.refresh === true) logProjectVisitEnd(entry.projectUnavailable === 'none' ? 'returned' : 'project-closed');
            return { ok: true, value: view };
        },


        async commitInboxProcessingStep(input: {
            sessionId: string;
            taskId: string;
            step: string;
            decision: { choice: string };
            requestId: string;
        }): Promise<NativeHostResult<NativeInboxProcessingResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isRequest(input) || typeof input.step !== 'string'
                || !isObjectRecord(input.decision) || typeof input.decision.choice !== 'string') {
                return fail('INVALID_INPUT', 'A session, task, step, decision choice, and request UUID are required');
            }
            const entry = sessions.get(input.sessionId);
            if (!entry) return refuse('STALE_REVISION', 'process.interrupted');
            const key = JSON.stringify([input.taskId, input.step, input.decision.choice]);
            return once(entry, input.requestId, key, async () => {
                if (awaitingNextView(entry)) return busy();
                const checked = current(input);
                if (!checked.ok) return checked;
                const { task } = checked.value;
                const { state, plan, parseTitle } = context();
                if (input.decision.choice === 'submitProjectSearch') {
                    if (!buildView(entry)?.project?.search) return fail('INVALID_INPUT', 'This step has no project search');
                    const { exactMatch } = getProcessInboxProjectChoices(state.projects, entry.draft.areaId, entry.draft.projectSearch, entry.draft.projectBrowseScope);
                    const submit = resolveProcessInboxProjectSearchSubmit(entry.draft.projectSearch, exactMatch, entry.draft.areaId);
                    if (submit.type === 'none') return { ok: true, value: { notice: null, toast: null, wrote: false } };
                    let projectId = submit.type === 'select' ? submit.projectId : null;
                    if (submit.type === 'create') {

                        const projects = requestProjects(() => input.requestId.toLowerCase());
                        try {
                            projectId = (await projects.addProject(submit.title, submit.color, submit.props))?.id ?? null;
                        } catch (error) {
                            return writeFailure(error instanceof Error ? error.message : String(error), entry);
                        }
                        if (projects.made.stale) return fail('STALE_REVISION', 'The project this request created is gone');
                        if (!projectId) return writeFailure(useTaskStore.getState().error ?? undefined, entry);
                    }
                    chooseProject(entry, projectId);
                    return { ok: true, value: { notice: null, toast: null, wrote: submit.type === 'create' } };
                }
                const outcome = answerProcessInboxStep({
                    choice: input.decision.choice,
                    answers: entry.answers,
                    draft: input.decision.choice === 'back' ? draftWithoutAbandonedDate(entry, task, 'back') : entry.draft,
                    mode: entry.mode,
                    plan,
                    task,
                    parseTitle,
                });
                if (outcome.type === 'invalid') return fail('INVALID_INPUT', 'This step does not offer that choice');
                if (outcome.type === 'flow') {
                    entry.answers = outcome.answers;
                    entry.draft = outcome.draft;
                    return { ok: true, value: { notice: null, toast: null, wrote: false } };
                }
                const unavailable = tellProjectUnavailable(entry, outcome.kind);
                if (unavailable) return { ok: true, value: { notice: unavailable, toast: null, wrote: false } };
                return commitKind(entry, task, outcome.kind, outcome.committed, input.requestId);
            });
        },


        async skipInboxProcessingTask(input: {
            sessionId: string;
            taskId: string;
            requestId: string;
        }): Promise<NativeHostResult<NativeInboxProcessingResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isRequest(input)) return fail('INVALID_INPUT', 'A session, task, and request UUID are required');
            const entry = sessions.get(input.sessionId);
            if (!entry) return refuse('STALE_REVISION', 'process.interrupted');
            return once(entry, input.requestId, JSON.stringify([input.taskId, 'skip']), async () => {
                if (awaitingNextView(entry)) return busy();

                const step = resolveProcessInboxStep(entry.answers, entry.mode, context().plan);
                const checked = current({ ...input, step });
                if (!checked.ok) return checked;
                return commitKind(entry, checked.value.task, 'skip', null, input.requestId);
            });
        },


        inboxCommitPrepare(input: NativeInboxCommitRequest): NativeHostResult<
            { kind: 'flow'; result: NativeInboxProcessingResult }
            | { kind: 'prepared'; prepared: NativePreparedInboxWrite }
        > {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isNativeInboxWriteRequest(input, 'commit')) return fail('INVALID_INPUT', 'A bounded Inbox decision request is required');
            const entry = sessions.get(input.sessionId);
            if (!entry) return refuse('STALE_REVISION', 'process.interrupted');
            if (entry.prepared.has(input.requestId)) return fail('INVALID_INPUT', 'Request ID already belongs to an Inbox write');
            if (awaitingNextView(entry)) return busy();
            const checked = current(input);
            if (!checked.ok) return checked;
            const { task } = checked.value;
            const { state, plan, parseTitle } = context();
            if (input.decision.choice === 'submitProjectSearch') {
                if (!plan.visibleFields.project || entry.draft.convertToProject) {
                    return fail('INVALID_INPUT', 'This step does not offer project search');
                }
                const exact = getProcessInboxProjectChoices(state.projects, entry.draft.areaId,
                    entry.draft.projectSearch, entry.draft.projectBrowseScope).exactMatch;
                const submit = resolveProcessInboxProjectSearchSubmit(entry.draft.projectSearch, exact ?? undefined, entry.draft.areaId);
                if (submit.type === 'none') return { ok: true, value: { kind: 'flow', result: result(entry, null, null) } };
                if (submit.type === 'select') {
                    chooseProject(entry, submit.projectId);
                    return { ok: true, value: { kind: 'flow', result: result(entry, null, null) } };
                }
                takeSyncedChanges(entry, task);
                try {
                    const preparation = prepareNativeInboxWrite({ request: input, source: task, state,
                        mode: entry.mode, answers: entry.answers, draft: entry.draft, plan,
                        committed: null, decisionKind: null, parseTitle });
                    if (preparation.kind !== 'prepared') return fail('INVALID_INPUT', 'Project creation could not be prepared');
                    return { ok: true, value: preparation };
                } catch (error) {
                    return fail('INVALID_INPUT', error instanceof Error ? error.message : 'Project creation could not be prepared');
                }
            }
            const answer = answerProcessInboxStep({ choice: input.decision.choice, answers: entry.answers,
                draft: input.decision.choice === 'back' ? draftWithoutAbandonedDate(entry, task, 'back') : entry.draft,
                mode: entry.mode, plan, task, parseTitle });
            if (answer.type === 'invalid') return fail('INVALID_INPUT', 'This step does not offer that choice');
            if (answer.type === 'flow') {
                entry.answers = answer.answers;
                entry.draft = answer.draft;
                return { ok: true, value: { kind: 'flow', result: result(entry, null, null) } };
            }
            const unavailable = tellProjectUnavailable(entry, answer.kind);
            if (unavailable) return { ok: true, value: { kind: 'flow', result: result(entry, unavailable, null) } };
            takeSyncedChanges(entry, task);
            try {
                const preparation = prepareNativeInboxWrite({ request: input, source: task, state,
                    mode: entry.mode, answers: entry.answers, draft: entry.draft, plan,
                    committed: answer.committed, decisionKind: answer.kind, parseTitle });
                if (preparation.kind === 'notice' && preparation.reason === 'no-title') {
                    return fail('INVALID_INPUT', 'Inbox title is required');
                }
                if (preparation.kind === 'notice') return { ok: true, value: { kind: 'flow',
                    result: result(entry, getProcessInboxNotice(deps.t(), preparation.reason as Exclude<typeof preparation.reason, 'no-title'>,
                        preparation.invalidDateCommands ? { invalidDateCommands: preparation.invalidDateCommands } : undefined), null) } };
                if (preparation.kind !== 'prepared') return fail('INVALID_INPUT', 'Inbox decision could not be prepared');
                return { ok: true, value: preparation };
            } catch (error) {
                return fail('INVALID_INPUT', error instanceof Error ? error.message : 'Inbox decision could not be prepared');
            }
        },


        inboxSkipPrepare(input: NativeInboxSkipRequest): NativeHostResult<{ kind: 'prepared'; prepared: NativePreparedInboxWrite }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isNativeInboxWriteRequest(input, 'skip')) return fail('INVALID_INPUT', 'A bounded Inbox Skip request is required');
            const entry = sessions.get(input.sessionId);
            if (!entry) return refuse('STALE_REVISION', 'process.interrupted');
            if (entry.prepared.has(input.requestId)) return fail('INVALID_INPUT', 'Request ID already belongs to an Inbox write');
            if (awaitingNextView(entry)) return busy();
            const { state, plan, parseTitle } = context();
            const checked = current({ ...input, step: resolveProcessInboxStep(entry.answers, entry.mode, plan) });
            if (!checked.ok) return checked;
            takeSyncedChanges(entry, checked.value.task);
            try {
                const preparation = prepareNativeInboxWrite({ request: input, source: checked.value.task, state,
                    mode: entry.mode, answers: entry.answers, draft: draftWithoutAbandonedDate(entry, checked.value.task, 'skip'), plan,
                    committed: null, decisionKind: 'skip', parseTitle });
                return preparation.kind === 'prepared' ? { ok: true, value: preparation }
                    : fail('INVALID_INPUT', 'Inbox Skip could not be prepared');
            } catch (error) {
                return fail('INVALID_INPUT', error instanceof Error ? error.message : 'Inbox Skip could not be prepared');
            }
        },


        inboxPreparedValidate(input: { request: NativeInboxWriteRequest; prepared: NativePreparedInboxWrite }): NativeHostResult<NativeInboxDurableResult> {
            const prepared = readNativePreparedInboxWrite(input);
            return prepared ? { ok: true, value: prepared.result }
                : fail('INVALID_INPUT', 'Prepared Inbox request or journal does not match');
        },


        async inboxPreparedCommit(input: { request: NativeInboxWriteRequest; prepared: NativePreparedInboxWrite }): Promise<NativeHostResult<NativeInboxDurableResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const prepared = readNativePreparedInboxWrite(input);
            if (!prepared) return fail('INVALID_INPUT', 'Prepared Inbox request or journal does not match');
            const envelope = { request: prepared.request, prepared };
            const payload = nativeInboxDecisionPayload(envelope);
            const saved = deps.receipts.saved<NativeInboxDurableResult>(prepared.request.requestId, payload);
            if (saved) {
                if (saved.ok && canonicalInboxJSON(saved.value) !== canonicalInboxJSON(prepared.result))
                    return fail('INVALID_INPUT', 'Saved Process Inbox result does not match its journal');
                if (saved.ok) markAllSaved();
                return saved;
            }
            const entry = sessions.get(prepared.request.sessionId);
            const previous = entry?.prepared.get(prepared.request.requestId);
            if (previous && (canonicalInboxJSON(previous.request) !== canonicalInboxJSON(prepared.request)
                || canonicalInboxJSON(JSON.parse(previous.preparedJSON)) !== canonicalInboxJSON(prepared))) {
                return fail('INVALID_INPUT', 'Request ID already belongs to another Inbox change');
            }


            let nextSession: ProcessInboxSession | null = null;
            let selectedProjectId: string | null = null;
            if (entry && !previous && !awaitingNextView(entry)) {
                const { queue } = context();
                if (getProcessInboxCurrentCandidate(entry.session, queue)?.id === prepared.request.taskId) {
                    nextSession = prepared.kind === 'skip'
                        ? skipCurrentProcessInboxTask(entry.session, queue)
                        : prepared.kind === 'projectCreate' ? null : advanceProcessInboxSession(entry.session, queue);
                    selectedProjectId = prepared.kind === 'projectCreate' ? prepared.result.createdProjectId ?? null : null;
                }
            }
            let outcome = 'replayed';
            try {
                const committed = await deps.receipts.run<NativeInboxDurableResult>(prepared.request.requestId, payload, async () => {
                    const applied = await useTaskStore.getState().commitPreparedInboxEffect(prepared.effect);
                    if (!applied.success) return fail('STALE_REVISION', applied.error ?? 'Prepared Inbox change conflicts with current data');
                    outcome = applied.outcome ?? 'applied';
                    if (entry && !previous && (nextSession || selectedProjectId)) {
                        if (entry.prepared.size >= 20) {
                            const oldest = Array.from(entry.prepared.entries()).find(([, receipt]) => receipt.saved && receipt.advanced)?.[0];
                            if (oldest) entry.prepared.delete(oldest);
                        }
                        entry.prepared.set(prepared.request.requestId, {
                            request: prepared.request, result: prepared.result, saved: false, advanced: false,
                            preparedJSON: JSON.stringify(prepared),
                            nextSession, selectedProjectId, committed: prepared.witness.committed,
                            title: prepared.witness.draft.title.trim() || prepared.witness.source.title,
                        });
                    }
                    return { ok: true, value: prepared.result };
                });
                if (!committed.ok) return committed;
                markAllSaved();
            } catch (error) {
                return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
            }
            logInfo('Native prepared Process Inbox saved', { scope: 'native-host', category: 'storage',
                context: { releaseCheck: 'v1.3.3/native-prepared-process-inbox',
                    outcome, action: prepared.kind } });
            return { ok: true, value: prepared.result };
        },


        inboxAfterCommit(input: { sessionId: string; requestId: string }): NativeHostResult<NativeInboxProcessingResult> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== 2
                || typeof input.sessionId !== 'string' || typeof input.requestId !== 'string') {
                return fail('INVALID_INPUT', 'A session and request ID are required');
            }
            const entry = sessions.get(input.sessionId);
            const receipt = entry?.prepared.get(input.requestId);
            if (!entry || !receipt) return refuse('STALE_REVISION', 'process.interrupted');
            if (!receipt.saved) return busy();
            if (!receipt.advanced) {
                receipt.advanced = true;
                if (receipt.selectedProjectId) {
                    chooseProject(entry, receipt.selectedProjectId);
                } else if (receipt.nextSession) {
                    entry.session = receipt.nextSession;
                    if (!openCurrent(entry, context().queue)) entry.ended = true;
                }
            }
            const t = deps.t();
            const prepared = JSON.parse(receipt.preparedJSON) as NativePreparedInboxWrite;
            const undo = nativeInboxUndoOffer(prepared);
            return { ok: true, value: result(entry, null, receipt.committed
                ? { message: formatProcessInboxCommitMessage(t, receipt.committed, receipt.title),
                    undoLabel: tFallback(t, 'common.undo', 'Undo'), ...(undo ? { undo } : {}) } : null) };
        },


        endInboxProcessing(input: { sessionId: string }): NativeHostResult<null> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || typeof input.sessionId !== 'string') return fail('INVALID_INPUT', 'A session ID is required');
            const entry = sessions.get(input.sessionId);
            if (entry && owesSave(entry)) entry.ended = true;
            else sessions.delete(input.sessionId);
            return { ok: true, value: null };
        },
    };
}


export type NativeListToast<Action> = {
    tone: 'success' | 'info';
    title: string | null;
    message: string;
    undo: { label: string; action: Action } | null;
};
export type NativeListActionResult<Action> = {

    changed: boolean;
    toast: NativeListToast<Action> | null;
};

export type NativeContextsChip = {
    id: string;
    kind: 'all' | 'none' | 'contexts' | 'tags';
    label: string;
    accessibilityLabel: string;
    count: number;
    selected: boolean;

    next: { tokens: string[]; matchMode: ContextOrTagMatchMode };


    additive?: { label: string; next: { tokens: string[]; matchMode: ContextOrTagMatchMode } };
};
export type NativeContextsTokenAction = ContextsTokenPicker & { field: BulkTaskTokenField; mode: BulkTaskTokenMode; enabled: boolean };
export type NativeContextsView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;

    selection: { tokens: string[]; matchMode: ContextOrTagMatchMode };
    filters: NativeListFilterView;
    filterChips: NativeListChip[];
    criteria: FilterCriteria;
    preservedCriteria?: FilterCriteria;
    savedFilterId: string | null;
    savedFilters: NativeWindow<{ id: string; name: string; selected: boolean }>;
    canSave: boolean;
    saveControls: FocusControlState | null;
    filterPicker: { name: 'projects' | 'tokens'; query: string; total: number; items: unknown[] } | null;
    searchPlaceholder: string;
    chips: NativeContextsChip[];
    matchMode: { label: string; options: { mode: ContextOrTagMatchMode; label: string; selected: boolean }[] } | null;

    sort: { title: string; accessibilityLabel: string; options: { value: SortField; label: string; selected: boolean }[] };
    taskOrder?: NativeSavedFilterReorderLabels;
    total: number;
    rows: (NativeTaskRow & { readOnly?: boolean })[];
    empty: ReturnType<typeof getContextsEmptyState> | null;

    selectedIds: string[];

    taskRevisions: NativeRevisions;
    bulk: {
        countLabel: string;
        exitLabel: string;
        statuses: { status: TaskStatus; label: string }[];
        organizeLabel: string;
        organizeEnabled: boolean;
        tokenActions: NativeContextsTokenAction[];
        deleteLabel: string;
        deleteConfirmation: ListConfirmation;

        picker: { field: BulkTaskTokenField; mode: BulkTaskTokenMode; total: number; items: string[] } | null;
    } | null;
};


export type NativeContextsAction =
    | { type: 'setTaskStatus'; taskId: string; status: TaskStatus; taskRevision: string }
    | { type: 'moveTasks'; taskIds: string[]; status: TaskStatus; taskRevisions: NativeRevisions }
    | { type: 'editTaskTokens'; taskIds: string[]; field: BulkTaskTokenField; mode: BulkTaskTokenMode; values: string[]; taskRevisions: NativeRevisions }
    | { type: 'trashTask'; taskId: string; taskRevision: string }
    | { type: 'trashTasks'; taskIds: string[]; taskRevisions: NativeRevisions }
    | { type: 'restoreTasks'; taskIds: string[]; taskRevisions: NativeRevisions };


export type NativeArchiveParams = {
    segment?: ArchiveSegment;
    sortBy?: TaskSortBy;
    groupBy?: ArchiveTaskGroupBy;
    filters?: Partial<ListFilterState>;
    filterEdit?: ListFilterEdit;

    filterSheetOpen?: boolean;
    collapsedGroupIds?: string[];
};


export type NativeArchiveSelectAll = {

    params: Omit<NativeArchiveParams, 'filterEdit'>;
    revision: string;
    except?: string[];
};
export type NativeArchiveItem =
    | { type: 'section'; id: string; title: string; count: number; muted: boolean; collapsible: boolean; collapsed: boolean }
    | {
        type: 'task';

        groupId: string | null;
        row: NativeTaskRow;
        cancelled: boolean;

        struck: boolean;
        dateLabel: string;
        descriptionMarkdown: string | null;

        completedAtValue: string | null;

        completedAtPicker: { day: string; time: string } | null;

        selected: boolean;
    }
    | {
        type: 'project';
        id: string;

        projectRevision: string;
        title: string;
        cancelled: boolean;
        struck: boolean;
        dateLabel: string;
        areaName: string | null;
        indicatorColor: string | null;
        trashConfirmation: ListConfirmation;
    };
export type NativeArchiveView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;
    segment: ArchiveSegment;
    segments: { id: ArchiveSegment; label: string; selected: boolean }[];
    menu: ArchiveMenu;

    search: { query: string; placeholder: string } | null;

    filters: NativeListFilterView & {

        buttonLabel: string | null;

        chips: { id: string; label: string; excluded: boolean }[];

        tokenOptions: string[];

        timeEstimateOptions: { value: TimeEstimate; label: string }[];
    };

    chips: NativeListChip[];
    summary: string | null;
    total: number;
    items: NativeArchiveItem[];

    visibleTaskCount: number;

    selectedIds: string[];

    taskRevisions: NativeRevisions;
    selectedCount: number;

    selectAll: NativeArchiveSelectAll | null;
    empty: ReturnType<typeof getArchiveEmptyState> | null;
    labels: ReturnType<typeof getArchiveRowLabels> & { selectAll: string; restoreSelected: string; done: string; selected: string };
    confirmations: { trashTask: ListConfirmation; trashTasks: ListConfirmation };
};


export type NativeArchiveAction =
    | { type: 'moveToInbox'; taskId: string; taskRevision: string }
    | { type: 'moveTasksToInbox'; taskIds: string[]; taskRevisions: NativeRevisions }
    | { type: 'moveTasksToInbox'; selectAll: NativeArchiveSelectAll }
    | { type: 'setCompletedAt'; taskId: string; completedAt: string; taskRevision: string }

    | { type: 'setCompletedAt'; taskId: string; day: string; time: string; taskRevision: string }
    | { type: 'trashTask'; taskId: string; taskRevision: string }
    | { type: 'trashTasks'; taskIds: string[]; taskRevisions: NativeRevisions }
    | { type: 'trashTasks'; selectAll: NativeArchiveSelectAll }
    | { type: 'restoreTasks'; taskIds: string[]; taskRevisions: NativeRevisions }
    | { type: 'reactivateProject'; projectId: string; projectRevision: string }
    | { type: 'trashProject'; projectId: string; projectRevision: string };

export type NativeTrashItem =
    | { type: 'task'; row: NativeTaskRow; typeLabel: string; deletedLabel: string; descriptionMarkdown: string | null }
    | { type: 'project'; id: string; projectRevision: string; title: string; indicatorColor: string | null; typeLabel: string; deletedLabel: string };
export type NativeTrashView = {
    version: typeof NATIVE_HOST_CONTRACT_VERSION;
    revision: string;

    summary: string | null;
    retentionHint: string | null;
    taskCount: number;
    projectCount: number;
    total: number;
    items: NativeTrashItem[];


    selected: { taskIds: string[]; projectIds: string[]; taskRevisions?: NativeRevisions; projectRevisions?: NativeRevisions };
    empty: ReturnType<typeof getTrashEmptyState> | null;
    labels: ReturnType<typeof getTrashRowLabels> & { done: string; clearAll: string; selectAll: string; restoreSelected: string; deleteSelected: string; selected: string };
    confirmations: { purgeItem: ListConfirmation; purgeSelection: ListConfirmation };

    emptyTrash: { revision: string; taskCount: number; projectCount: number; confirmation: ListConfirmation } | null;
};


export type NativeTrashAction =
    | { type: 'restoreItem'; kind: 'task' | 'project'; id: string; revision: string }
    | { type: 'restoreItems'; taskIds: string[]; projectIds: string[]; taskRevisions: NativeRevisions; projectRevisions: NativeRevisions }
    | { type: 'purgeItem'; kind: 'task' | 'project'; id: string; revision: string }
    | { type: 'purgeItems'; taskIds: string[]; projectIds: string[]; taskRevisions: NativeRevisions; projectRevisions: NativeRevisions }
    | { type: 'emptyTrash'; revision: string };


type ResolvedArchiveAction = Exclude<NativeArchiveAction, { selectAll: NativeArchiveSelectAll }>;
type ListActionOutcome<Action> = NativeHostResult<NativeListActionResult<Action>> | NativeUnsavedWrite<NativeListActionResult<Action>>;

type ListViewDeps = {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;

    revision: (now: Date) => string;

    dataRevision: () => string;
    rowMeta: (task: Task, now: Date, groupShows?: TaskGroupShows) => NativeTaskRowMeta;
    t: () => (key: string) => string;
    formatDate: () => DateFormatter;
    savedFilterTaskOrder: boolean;
};

type ContextsViewInput = {
    tokens?: string[]; matchMode?: ContextOrTagMatchMode; searchQuery?: string; selectedIds?: string[];
    filters?: Partial<ListFilterState>; filterEdit?: ListFilterEdit; savedFilterId?: string | null;
    preservedCriteria?: FilterCriteria; filterSheetOpen?: boolean; sortOverride?: TaskSortBy | null;
    filterPicker?: { name: 'projects' | 'tokens'; query?: string; offset?: number; limit?: number; revision?: string };
    savedFiltersWindow?: { offset: number; limit: number; revision?: string };
    picker?: { field: BulkTaskTokenField; mode: BulkTaskTokenMode; query?: string; offset?: number; limit?: number; revision?: string };
    offset: number; limit: number; revision?: string;
};

const LIST_ID_LIMIT = 10_000;
const TASK_STATUSES: readonly TaskStatus[] = ['inbox', 'next', 'waiting', 'someday', 'reference', 'done', 'archived'];
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)$/;
const isIdList = (value: unknown, allowEmpty = false): value is string[] => (
    Array.isArray(value) && value.length <= LIST_ID_LIMIT && (allowEmpty || value.length > 0)
    && value.every((id) => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
);
const isStringList = (value: unknown, limit: number): value is string[] => (
    Array.isArray(value) && value.length <= limit && value.every((entry) => typeof entry === 'string' && entry.length <= 500)
);
const isWindow = (input: { offset?: unknown; limit?: unknown; revision?: unknown }) => (
    Number.isSafeInteger(input.offset) && (input.offset as number) >= 0
    && Number.isSafeInteger(input.limit) && (input.limit as number) >= 1 && (input.limit as number) <= NATIVE_HOST_MAX_WINDOW
    && (input.revision === undefined || typeof input.revision === 'string')
    && ((input.offset as number) === 0 || typeof input.revision === 'string')
);


const readArchiveParams = (input: Record<string, unknown>) => {
    const filters = readFilterState(input.filters);
    if (!filters
        || (input.segment !== undefined && !ARCHIVE_SEGMENTS.includes(input.segment as ArchiveSegment))
        || (input.sortBy !== undefined && !DONE_TASK_LIST_SORT_OPTIONS.includes(input.sortBy as TaskSortBy))
        || (input.groupBy !== undefined && !ARCHIVE_TASK_GROUP_OPTIONS.includes(input.groupBy as ArchiveTaskGroupBy))
        || (input.filterSheetOpen !== undefined && typeof input.filterSheetOpen !== 'boolean')
        || (input.collapsedGroupIds !== undefined && !isFoldIdList(input.collapsedGroupIds))
        || (input.filterEdit !== undefined && !isFilterEdit(input.filterEdit))) {
        return null;
    }
    const edit = input.filterEdit as ListFilterEdit | undefined;
    return {
        segment: (input.segment as ArchiveSegment | undefined) ?? 'tasks',
        sortBy: input.sortBy as TaskSortBy | undefined,
        groupBy: (input.groupBy as ArchiveTaskGroupBy | undefined) ?? 'none',
        filters: edit ? applyListFilterEdit(filters, edit) : filters,
        filterSheetOpen: input.filterSheetOpen === true,
        collapsedGroupIds: (input.collapsedGroupIds as string[] | undefined) ?? [],
    };
};
type ArchiveParams = NonNullable<ReturnType<typeof readArchiveParams>>;

function createListViewMethods(deps: ListViewDeps) {

    const receipts = createNativeRequestReceipts({
        save: async () => {
            if (useTaskStore.getState().persistenceFailure) {
                try {
                    await useTaskStore.getState().retryPersistence();
                } catch (error) {
                    return fail('SAVE_FAILED', error instanceof Error ? error.message : String(error));
                }
            }
            return deps.save();
        },
    });

    const cache = new Map<string, { key: string; value: unknown }>();
    const cached = <T,>(screen: string, key: string, build: () => T): T => {
        const hit = cache.get(screen);
        if (hit?.key === key) return hit.value as T;
        const value = build();
        cache.set(screen, { key, value });
        return value;
    };

    const areaScope = () => {
        const state = useTaskStore.getState();
        const areas = sortAreasForDisplay(state.areas);
        return {
            state,
            areaById: new Map(areas.map((area) => [area.id, area])),
            projectById: new Map(state.projects.map((project) => [project.id, project])),
            selection: resolveAreaFilterSelection(state.settings.filters, areas),
        };
    };
    const projectTitles = () => new Map(useTaskStore.getState().projects.map((project) => [project.id, project.title]));


    const buildTrash = (revision: string) => cached('trash', revision, () => {
        const { state, areaById, projectById, selection } = areaScope();
        const tasks = selectTrashedTasks(state._allTasks, selection, projectById, areaById);
        const projects = selectTrashedProjects(state._allProjects, selection, areaById);
        return { tasks, projects, areaById, items: buildTrashTimeline(tasks, projects),
            scope: resolveTrashClearScope(tasks, projects, state._allTasks, state._allProjects),
            taskIds: new Set(tasks.map((task) => task.id)), projectIds: new Set(projects.map((project) => project.id)),
            projectById: new Map(projects.map((project) => [project.id, project])), titles: projectTitles() };
    });


    const write = runStoreWrite;
    const liveTask = (id: unknown): Task | undefined => {
        const task = typeof id === 'string' ? useTaskStore.getState()._tasksById.get(id) : undefined;
        return task && !task.deletedAt ? task : undefined;
    };
    const inTrash = (entity: { deletedAt?: string; purgedAt?: string } | undefined) => Boolean(entity?.deletedAt && !entity.purgedAt);
    const trashedTask = (id: unknown) => {
        const task = typeof id === 'string' ? useTaskStore.getState()._tasksById.get(id) : undefined;
        return inTrash(task) ? task : undefined;
    };
    const trashedProject = (id: unknown) => {
        const project = typeof id === 'string' ? useTaskStore.getState()._allProjects.find((entry) => entry.id === id) : undefined;
        return inTrash(project) ? project : undefined;
    };
    const liveProject = (id: unknown) => {
        const project = typeof id === 'string' ? useTaskStore.getState()._projectsById.get(id) : undefined;
        return project && !project.deletedAt ? project : undefined;
    };

    const tasksCountMessage = (count: number, t: (key: string) => string) => formatListItemCount(count, 'task', t);
    const doneToast = <Action,>(count: number, t: (key: string) => string): NativeListToast<Action> => (
        { tone: 'success', title: t('common.done'), message: tasksCountMessage(count, t), undo: null }
    );


    const performTaskAction = async (
        screen: 'contexts' | 'archive',
        action: NativeContextsAction | ResolvedArchiveAction,
    ): Promise<ListActionOutcome<NativeContextsAction | NativeArchiveAction> | null> => {
        const t = deps.t();
        const store = () => useTaskStore.getState();
        const missing = (ids: string[]) => ids.some((id) => !liveTask(id));
        switch (action.type) {
            case 'trashTask': {
                if (!isRevision(action.taskRevision)) return fail('INVALID_INPUT', 'A task and the revision the view showed are required');
                if (!liveTask(action.taskId)) return fail('TASK_NOT_FOUND', 'Task not found');

                const refused = refuseStaleTasks([action.taskId], { [action.taskId]: action.taskRevision });
                if (refused) return refused;
                const written = await write(() => store().deleteTask(action.taskId));

                return settleWrite(written, { changed: true, toast: screen === 'contexts' ? {
                    tone: 'info' as const, title: null, message: tFallback(t, 'list.taskDeleted', 'Task deleted'),
                    undo: { label: getTrashUndoLabel(t), action: { type: 'restoreTasks' as const, taskIds: [action.taskId], taskRevisions: taskRevisionsOf([action.taskId]) } },
                } : null });
            }
            case 'trashTasks': {
                if (!isIdList(action.taskIds) || !isRevisions(action.taskRevisions, action.taskIds) || missing(action.taskIds)) {
                    return fail('INVALID_INPUT', 'Every task must exist and not be in Trash, with the revision the view showed for each');
                }
                const refused = refuseStaleTasks(action.taskIds, action.taskRevisions);
                if (refused) return refused;
                const written = await write(() => store().batchDeleteTasks(action.taskIds));
                return settleWrite(written, { changed: true, toast: {
                    ...doneToast(action.taskIds.length, t),

                    undo: { label: getTrashUndoLabel(t), action: { type: 'restoreTasks' as const, taskIds: [...action.taskIds], taskRevisions: taskRevisionsOf(action.taskIds) } },
                } });
            }
            case 'restoreTasks': {
                if (!isIdList(action.taskIds) || !isRevisions(action.taskRevisions, action.taskIds) || action.taskIds.some((id) => !trashedTask(id))) {
                    return fail('INVALID_INPUT', 'Every task must be in Trash, with the revision the view showed for each');
                }

                const refused = refuseStaleTasks(action.taskIds, action.taskRevisions);
                if (refused) return refused;
                const written = await write(() => Promise.all(action.taskIds.map((id) => store().restoreTask(id))));
                return settleWrite(written, { changed: true, toast: null });
            }
            default:
                return null;
        }
    };


    const buildArchive = (params: ArchiveParams, revision: string) => cached('archive', JSON.stringify([revision, params]), () => {
        const t = deps.t();
        const { state, areaById, projectById, selection } = areaScope();
        const sortBy = resolveArchiveSortBy(params.sortBy, state.settings);
        const allArchived = filterArchivedTasksByArea(sortArchivedTasks(selectArchivedTasks(state._allTasks), sortBy), selection, projectById, areaById);
        const flags = resolveFeatureFlags(state.settings);
        const visibility = getTaskMetadataFilterVisibility(allArchived, { prioritiesEnabled: flags.priorities, timeEstimatesEnabled: flags.timeEstimates });

        const resolved = resolveListFilterState(params.filters, { visibility, retainProjects: [], t });
        const archivedTasks = allArchived.filter((task) => taskMatchesFilterSelections(task, { criteria: resolved.criteria, searchQuery: resolved.searchQuery }));
        const taskItems = buildArchiveTaskItems({
            groupBy: params.groupBy, tasks: archivedTasks, areas: state.areas, projectById, t, collapsedGroupIds: new Set(params.collapsedGroupIds),
        });
        const visibleIds = getTaskGroupItemIds(taskItems);
        const projects = selectArchivedProjects(state.projects, selection, areaById);
        const options: ListFilterOptions = {
            tokens: getArchiveTokenFilterOptions(allArchived, params.filterSheetOpen, resolved.state),
            projects: null,
            timeEstimates: visibility.timeEstimate ? TIME_ESTIMATE_FILTER_OPTIONS : TIME_ESTIMATE_OPTIONS,
            visibility,
        };
        return {
            taskItems, projects, visibleIds, areaById, resolved, options,
            menu: getArchiveMenu({ sortBy, groupBy: params.groupBy, settings: state.settings }, t),
            labels: getArchiveRowLabels(t),
            tokens: tokenOptions(options, resolved.state),
            archivedCount: allArchived.length,
            shownCount: params.segment === 'tasks' ? archivedTasks.length : projects.length,

            selectAllRevision: revisionsToken(visibleIds.map((id) => `${id}@${taskRevisionOf(state._tasksById.get(id)!)}`)),
            titles: projectTitles(),
        };
    });


    const resolveSelectAll = (selectAll: unknown): { ids: string[]; current: boolean } | NativeHostResult<never> => {
        const params = isObjectRecord(selectAll) && isObjectRecord(selectAll.params) && selectAll.params.filterEdit === undefined
            ? readArchiveParams(selectAll.params)
            : null;
        const { revision, except } = (params ? selectAll : {}) as Partial<NativeArchiveSelectAll>;
        if (!params || typeof revision !== 'string' || (except !== undefined && !isIdList(except, true))) {
            return fail('INVALID_INPUT', 'Select all needs the view\'s params, its revision and the rows deselected since');
        }
        const view = buildArchive(params, deps.revision(new Date()));
        const current = view.selectAllRevision === revision;
        const deselected = new Set(except);
        const ids = view.visibleIds.filter((id) => !deselected.has(id));
        return current && ids.length === 0 ? fail('INVALID_INPUT', 'Select all selects no task') : { ids, current };
    };

    const contextsView = (input: ContextsViewInput, filters: ListFilterState, revision: string) => {
        const t = deps.t();
        const tokens = input.tokens ?? [];
        const matchMode = resolveContextsMatchMode(tokens, input.matchMode ?? 'all');
        const selectedIds = input.selectedIds ?? [];
        return cached('contexts', JSON.stringify([revision, tokens, matchMode, input.searchQuery ?? '', selectedIds, filters, input.filterEdit, input.savedFilterId, input.preservedCriteria, input.filterSheetOpen, input.sortOverride === undefined, input.sortOverride]), () => {
            const { state, areaById, projectById, selection } = areaScope();
            const filter = buildContextsFilterModel({
                tasks: state.tasks.filter((task) => isTaskVisibleInArea(task, { areaById, projectById, resolvedAreaFilter: selection })),
                projects: state.projects, sections: state.sections, settings: state.settings,
                filters: input.filterSheetOpen && !input.savedFilterId && filters.statuses === undefined
                    ? { ...filters, statuses: [...CONTEXTS_FILTER_STATUSES] } : filters, edit: input.filterEdit, filterSheetOpen: input.filterSheetOpen,
                savedFilterId: input.savedFilterId, preservedCriteria: input.preservedCriteria, t,
            });
            const index = buildContextsTokenIndex(filter.tasks, { includeFinished: true });
            const model = buildContextsViewModel({ index, settings: state.settings, selectedTokens: tokens, matchMode, searchQuery: input.searchQuery ?? '', energyInUse: hasTaskEnergyLevel(state.tasks) });
            const taskOrder = deps.savedFilterTaskOrder ? getActiveSavedFilterTaskOrder(state.settings.savedFilters, filter.activeSavedFilter?.id) : null;
            const savedSortFilter = input.sortOverride === undefined ? null : filter.activeSavedFilter;
            const sortOverride = savedSortFilter ? input.sortOverride ?? null : null;
            const savedSort = savedSortFilter?.sortBy && savedSortFilter.sortBy !== 'default' ? savedSortFilter.sortBy : null;
            const sortBy = taskOrder ? 'manual' : sortOverride ?? savedSort ?? model.sortBy;
            const shownSort = taskOrder ? 'manual' : TASK_LIST_SORT_OPTIONS.find((option) => option === sortBy) ?? model.sortBy;
            const tasks = taskOrder ? sortTasksBySavedFilterOrder(model.tasks, taskOrder)
                : sortOverride ? sortTasksBy(model.tasks, sortOverride)
                : savedSort ? sortTasksBySavedPreference(model.tasks, savedSort, {
                    projects: state.projects, prioritizeByPriority: resolveTaskRowFeatures(state.settings).priorities, sortOrder: savedSortFilter?.sortOrder,
                }) : model.tasks;
            const next = (nextTokens: string[], nextMode: ContextOrTagMatchMode) => ({ tokens: nextTokens, matchMode: resolveContextsMatchMode(nextTokens, nextMode) });
            const labels = getContextsMatchModeLabels(t);
            const onScreen = new Set(model.tasks.map((task) => task.id));
            const selected = selectedIds.filter((id) => onScreen.has(id));
            const tasksById = Object.fromEntries(state.tasks.map((task) => [task.id, task]));
            const readOnlyProjectIds = new Set(state._allProjects.filter((project) => project.deletedAt || project.status === 'archived').map((project) => project.id));
            const readOnly = (task: Task) => Boolean(task.deletedAt || task.purgedAt || (task.projectId && readOnlyProjectIds.has(task.projectId)));
            const chipLabels = model.filterSections.flatMap((section) => getContextsChipLabels(section.tokens));
            return {
                model,
                tasks,
                sortOverride,
                taskOrder,
                filter,
                selected,
                readOnly,
                taskRevisions: taskRevisionsOf(selected),
                chips: [
                    { id: 'all', kind: 'all' as const, label: t('common.all'), accessibilityLabel: t('contexts.all'), count: model.allCount, selected: tokens.length === 0, next: next([], 'all') },
                    { id: 'none', kind: 'none' as const, label: t('contexts.none'), accessibilityLabel: t('contexts.none'), count: model.noContextCount, selected: model.noContextSelected, next: next(toggleContextsNoContext(tokens), 'all') },

                    ...model.tokenChips.map((chip, index) => ({
                        id: chip.token, kind: chip.kind, label: chipLabels[index].label, accessibilityLabel: `${chip.token} (${chip.count})`,
                        count: chip.count, selected: chip.selected, next: next(selectContextsToken(tokens, chip.token), matchMode),
                        additive: { label: chip.selected ? t('filters.remove') : t('common.add'), next: next(toggleContextsToken(tokens, chip.token), matchMode) },
                    })),
                ],
                matchMode: model.showMatchMode ? {
                    label: labels.label,
                    options: (['all', 'any'] as const).map((mode) => ({ mode, label: mode === 'all' ? labels.all : labels.any, selected: matchMode === mode })),
                } : null,
                sort: {
                    title: t('sort.label'),
                    accessibilityLabel: getTaskListHeaderText({
                        sortByLabel: getTaskSortByLabel(sortBy, t), hasActiveFilters: false, filterActiveCount: 0, t,
                    }).sortAccessibilityLabel,
                    options: withManualSortOption<SortField>(getVisibleTaskSortOptions(TASK_LIST_SORT_OPTIONS, state.settings), deps.savedFilterTaskOrder && filter.activeSavedFilter !== null)
                        .map((value) => ({ value, label: getTaskSortByLabel(value, t), selected: value === shownSort })),
                },
                empty: model.tasks.length === 0 ? getContextsEmptyState({ hasTokens: model.hasTokens, selectedTokens: tokens }, t) : null,
                bulk: selected.length === 0 ? null : {
                    countLabel: `${selected.length} ${t('bulk.selected')}`,
                    exitLabel: t('bulk.exitSelect'),
                    statuses: CONTEXTS_BULK_STATUSES.map((status) => ({ status, label: t(`status.${status}`) })),
                    organizeLabel: t('bulk.organize'),
                    organizeEnabled: selected.some((id) => !readOnly(tasksById[id])),
                    tokenActions: (['tags', 'contexts'] as const).flatMap((field) => (['add', 'remove'] as const).map((mode) => {
                        const picker = getContextsTokenPicker({ field, action: mode, activeTasks: model.activeTasks, settings: state.settings, selectedIds: selected, tasksById, t });
                        return { ...picker, field, mode, enabled: mode === 'add' || picker.tokens.length > 0 };
                    })),
                    deleteLabel: t('common.delete'),
                    deleteConfirmation: getBulkTrashConfirmation(t),
                },
                titles: projectTitles(),
            };
        });
    };

    return {
        getContextsView(input: ContextsViewInput): NativeHostResult<NativeContextsView> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const picker = isObjectRecord(input) ? input.picker : undefined;
            const filterPicker = isObjectRecord(input) ? input.filterPicker : undefined;
            const filters = readFilterState(isObjectRecord(input) ? input.filters : undefined);
            if (!isObjectRecord(input) || !isWindow(input)
                || (input.savedFiltersWindow !== undefined && !isWindow(input.savedFiltersWindow))
                || !filters || (input.filterEdit !== undefined && !isFilterEdit(input.filterEdit))
                || (input.savedFilterId !== undefined && input.savedFilterId !== null && (typeof input.savedFilterId !== 'string' || input.savedFilterId.length > 200))
                || (input.preservedCriteria !== undefined && !isPreservedFilterCriteria(input.preservedCriteria))
                || (input.filterSheetOpen !== undefined && typeof input.filterSheetOpen !== 'boolean')
                || (input.sortOverride !== undefined && input.sortOverride !== null && !TASK_LIST_SORT_OPTIONS.includes(input.sortOverride))
                || (filterPicker !== undefined && !(isObjectRecord(filterPicker)
                    && (filterPicker.name === 'projects' || filterPicker.name === 'tokens')
                    && (filterPicker.query === undefined || (typeof filterPicker.query === 'string' && filterPicker.query.length <= 500))
                    && isWindow({ offset: filterPicker.offset ?? 0, limit: filterPicker.limit ?? NATIVE_HOST_MAX_WINDOW, revision: filterPicker.revision })))
                || (input.tokens !== undefined && !isStringList(input.tokens, 500))
                || (input.matchMode !== undefined && input.matchMode !== 'all' && input.matchMode !== 'any')
                || (input.searchQuery !== undefined && (typeof input.searchQuery !== 'string' || input.searchQuery.length > 2000))
                || (input.selectedIds !== undefined && !isIdList(input.selectedIds, true))
                || (picker !== undefined && !(isObjectRecord(picker)
                    && (picker.field === 'tags' || picker.field === 'contexts') && (picker.mode === 'add' || picker.mode === 'remove')
                    && (picker.query === undefined || (typeof picker.query === 'string' && picker.query.length <= 500))
                    && isWindow({ offset: picker.offset ?? 0, limit: picker.limit ?? NATIVE_HOST_MAX_WINDOW, revision: picker.revision })))) {
                return fail('INVALID_INPUT', 'Valid tokens, match mode, search, selected ids, picker, offset, bounded limit, and revision for later pages are required');
            }
            const now = new Date();
            const revision = deps.revision(now);
            if (input.revision !== undefined && input.revision !== revision) return fail('STALE_REVISION', 'Contexts changed; restart paging from offset zero');
            if ((picker?.offset ?? 0) > 0 && picker?.revision !== revision) return fail('STALE_REVISION', 'Contexts changed; open the picker again');
            if ((filterPicker?.offset ?? 0) > 0 && filterPicker?.revision !== revision) return fail('STALE_REVISION', 'Contexts changed; open the filter picker again');
            if ((input.savedFiltersWindow?.offset ?? 0) > 0 && input.savedFiltersWindow?.revision !== revision) return fail('STALE_REVISION', 'Contexts changed; restart saved filter paging');
            const t = deps.t();
            const tokens = input.tokens ?? [];
            const matchMode = resolveContextsMatchMode(tokens, input.matchMode ?? 'all');

            const tokenPicker = (actions: NativeContextsTokenAction[]): NonNullable<NativeContextsView['bulk']>['picker'] => {
                if (!picker) return null;
                const { field, mode, query } = picker;
                const items = actions.find((action) => action.field === field && action.mode === mode)!.tokens
                    .filter((token) => query === undefined || matchesPickerQuery(token, query));
                const offset = picker.offset ?? 0;
                return { field, mode, total: items.length, items: items.slice(offset, offset + (picker.limit ?? NATIVE_HOST_MAX_WINDOW)) };
            };
            const view = contextsView(input, filters, revision);
            return { ok: true, value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision,
                selection: { tokens, matchMode },
                filters: {
                    ...nativeFilterView(view.filter.resolved, view.filter.options, [], view.filter.options.projects?.map((project) => ({
                        ...project, selected: view.filter.resolved.state.projects.includes(project.id),
                        excluded: view.filter.resolved.state.excludedProjects?.includes(project.id) ?? false,
                        edit: { type: 'cycleProject' as const, value: project.id },
                    })) ?? null, t),
                    hideLaterSteps: view.filter.offersHideLaterSteps ? {
                        label: tFallback(t, 'filters.hideLaterSteps', 'Hide later steps'),
                        selected: view.filter.criteria.hideLaterSteps === true,
                        edit: { type: 'toggleHideLaterSteps' as const },
                    } : null,
                    statuses: CONTEXTS_FILTER_STATUSES.map((value) => ({ value, label: t(`status.${value}`),
                        selected: view.filter.resolved.state.statuses?.includes(value) ?? false,
                        edit: { type: 'toggleStatus' as const, value } })),
                },
                filterChips: view.filter.resolved.chips.map((chip) => ({ ...chip, action: { filterEdit: chip.edit } })),
                criteria: getContextsSaveCriteria(view.filter.criteria, tokens, matchMode, [input.searchQuery ?? '', view.filter.resolved.searchQuery]) ?? view.filter.criteria,
                preservedCriteria: view.filter.preservedCriteria,
                savedFilterId: view.filter.activeSavedFilter?.id ?? null,
                savedFilters: { total: view.filter.savedFilters.length, items: view.filter.savedFilters
                    .slice(input.savedFiltersWindow?.offset ?? 0, (input.savedFiltersWindow?.offset ?? 0) + (input.savedFiltersWindow?.limit ?? NATIVE_HOST_MAX_WINDOW))
                    .map(filter => ({ id: filter.id, name: filter.name, selected: view.filter.activeSavedFilter?.id === filter.id })) },
                canSave: !view.filter.activeSavedFilter && (tokens.length > 0 || view.filter.resolved.hasActive)
                    && getContextsSaveCriteria(view.filter.criteria, tokens, matchMode, [input.searchQuery ?? '', view.filter.resolved.searchQuery]) !== null && !(input.searchQuery ?? '').trim()
                    && !view.filter.resolved.searchQuery.trim(),
                saveControls: (() => {
                    const criteria = getContextsSaveCriteria(view.filter.criteria, tokens, matchMode, [input.searchQuery ?? '', view.filter.resolved.searchQuery]);
                    return criteria && !(input.searchQuery ?? '').trim() && !view.filter.resolved.searchQuery.trim()
                        ? { ...DEFAULT_FOCUS_CONTROL_STATE, preservedCriteria: criteria,
                            ...(input.sortOverride === undefined ? { sortBy: view.model.sortBy } : view.sortOverride ? { sortBy: view.sortOverride } : {}) } : null;
                })(),
                filterPicker: filterPicker ? (() => {
                    const query = filterPicker.query ?? '';
                    const items = (filterPicker.name === 'projects' ? view.filter.options.projects ?? [] : [])
                        .filter((project) => matchesPickerQuery(project.title, query))
                        .map((project) => ({ ...project, selected: view.filter.resolved.state.projects.includes(project.id),
                            excluded: view.filter.resolved.state.excludedProjects?.includes(project.id) ?? false,
                            edit: { type: 'cycleProject' as const, value: project.id } }));
                    return { name: filterPicker.name, query, total: items.length,
                        items: items.slice(filterPicker.offset ?? 0, (filterPicker.offset ?? 0) + (filterPicker.limit ?? NATIVE_HOST_MAX_WINDOW)) };
                })() : null,
                searchPlaceholder: t('contexts.search'),
                chips: view.chips,
                matchMode: view.matchMode,
                sort: view.sort,
                ...(view.taskOrder ? { taskOrder: getNativeSavedFilterReorderLabels(t) } : {}),
                total: view.tasks.length,
                rows: view.tasks.slice(input.offset, input.offset + input.limit).map((task) => ({
                    ...toNativeTaskRow(task, view.titles, deps.rowMeta(task, now)),
                    ...(view.readOnly(task) ? { readOnly: true } : {}),
                })),
                empty: view.empty,
                selectedIds: view.selected,
                taskRevisions: view.taskRevisions,
                bulk: view.bulk && { ...view.bulk, picker: tokenPicker(view.bulk.tokenActions) },
            } };
        },
        getContextsTasks(params: Record<string, unknown>): NativeHostResult<NativeSavedFilterTasks> {
            const input = { ...params, selectedIds: [], offset: 0, limit: 1, revision: undefined } as ContextsViewInput;
            const read = this.getContextsView(input);
            if (!read.ok) return read;
            const view = contextsView(input, readFilterState(input.filters)!, read.value.revision);
            return { ok: true, value: { filter: view.filter.activeSavedFilter, tasks: view.tasks } };
        },
        async runContextsAction(input: { requestId: string; action: NativeContextsAction }): Promise<NativeHostResult<NativeListActionResult<NativeContextsAction>>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isObjectRecord(input.action)) return fail('INVALID_INPUT', 'A request UUID and an action are required');
            const action = input.action as NativeContextsAction;
            return receipts.run(input.requestId, JSON.stringify(['contexts', action]), async () => {
                const shared = await performTaskAction('contexts', action);
                if (shared) return shared as ListActionOutcome<NativeContextsAction>;
                const t = deps.t();
                const store = useTaskStore.getState();
                switch (action.type) {
                    case 'setTaskStatus': {
                        if (!TASK_STATUSES.includes(action.status) || !isRevision(action.taskRevision)) {
                            return fail('INVALID_INPUT', 'A task status and the revision the view showed are required');
                        }
                        const task = liveTask(action.taskId);
                        if (!task) return fail('TASK_NOT_FOUND', 'Task not found');

                        if (task.status === action.status) return { ok: true, value: { changed: false, toast: null } };

                        const refused = refuseStaleTasks([action.taskId], { [action.taskId]: action.taskRevision });
                        if (refused) return refused;
                        const written = await write(() => store.updateTask(action.taskId, { status: action.status }));
                        return settleWrite(written, { changed: true, toast: null });
                    }
                    case 'moveTasks': {
                        if (!CONTEXTS_BULK_STATUSES.some((status) => status === action.status)
                            || !isIdList(action.taskIds) || !isRevisions(action.taskRevisions, action.taskIds) || action.taskIds.some((id) => !liveTask(id))) {
                            return fail('INVALID_INPUT', 'A bulk status and tasks that exist, with the revision the view showed for each, are required');
                        }


                        const moving = action.taskIds.filter((id) => liveTask(id)?.status !== action.status);

                        if (moving.length === 0) return { ok: true, value: { changed: false, toast: doneToast(action.taskIds.length, t) } };
                        const refused = refuseStaleTasks(moving, action.taskRevisions);
                        if (refused) return refused;
                        const written = await write(() => store.batchMoveTasks(action.taskIds, action.status));
                        return settleWrite(written, { changed: true, toast: doneToast(action.taskIds.length, t) });
                    }
                    case 'editTaskTokens': {
                        if (!isIdList(action.taskIds) || !isRevisions(action.taskRevisions, action.taskIds) || action.taskIds.some((id) => !liveTask(id))
                            || (action.field !== 'tags' && action.field !== 'contexts') || (action.mode !== 'add' && action.mode !== 'remove')
                            || !isStringList(action.values, 100)) {
                            return fail('INVALID_INPUT', 'Tasks that exist with the revision the view showed for each, a tags or contexts field, add or remove, and values are required');
                        }
                        const tasksById = Object.fromEntries(store.tasks.map((task) => [task.id, task]));

                        const changing = buildBulkTaskTokenUpdates(action.taskIds, tasksById, action.field, action.values, action.mode).map(({ id }) => id);
                        const refused = refuseStaleTasks(changing, action.taskRevisions);
                        if (refused) return refused;
                        let changed = false;
                        let count = 0;
                        const written = await write(async () => {
                            const outcome = await editContextsTaskTokens(store, {
                                taskIds: action.taskIds,
                                tasksById,
                                field: action.field, mode: action.mode, values: action.values,
                            });
                            changed = outcome.changed;
                            count = outcome.changed ? outcome.count : 0;
                            return outcome.changed ? outcome.result : undefined;
                        });
                        return settleWrite(written, { changed, toast: changed ? doneToast(count, t) : null });
                    }
                    default:
                        return fail('INVALID_INPUT', 'Contexts does not offer that action');
                }
            });
        },


        getArchiveView(input: NativeArchiveParams & {
            selectedIds?: string[]; selectAll?: { except?: string[] };
            offset: number; limit: number; revision?: string;
        }): NativeHostResult<NativeArchiveView> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const params = isObjectRecord(input) ? readArchiveParams(input) : null;
            if (!params || !isWindow(input)
                || (input.selectedIds !== undefined && !isIdList(input.selectedIds, true))
                || (input.selectAll !== undefined && (!isObjectRecord(input.selectAll) || input.selectedIds !== undefined
                    || (input.selectAll.except !== undefined && !isIdList(input.selectAll.except, true))))) {
                return fail('INVALID_INPUT', 'Valid view options, filters, one selection, offset, bounded limit, and revision for later pages are required');
            }
            const now = new Date();
            const revision = deps.revision(now);
            if (input.revision !== undefined && input.revision !== revision) return fail('STALE_REVISION', 'Archive changed; restart paging from offset zero');
            const t = deps.t();
            const { segment, groupBy } = params;
            const view = buildArchive(params, revision);
            const onScreen = new Set(view.visibleIds);
            const selectAll = input.selectAll;
            const except = (selectAll?.except ?? []).filter((id) => onScreen.has(id));
            const selectedIds = (input.selectedIds ?? []).filter((id) => onScreen.has(id));
            const picked = new Set(selectAll ? except : selectedIds);
            const isSelected = (id: string) => (selectAll ? onScreen.has(id) && !picked.has(id) : picked.has(id));
            const selectedCount = selectAll ? view.visibleIds.length - except.length : selectedIds.length;
            const formatDate = deps.formatDate();
            const { resolved, labels } = view;
            const toItem = (entry: TaskGroupItem | Project): NativeArchiveItem => {
                if (!('type' in entry)) {
                    const row = getArchivedProjectRow(entry, formatDate, view.areaById, labels.notSet, settingsThemePreset());
                    return {
                        type: 'project', id: entry.id, projectRevision: revisionOf(entry), title: entry.title, cancelled: row.cancelled, struck: !row.cancelled,
                        dateLabel: `${row.cancelled ? labels.projectCancelled : labels.completed}: ${row.dateLabel}`,
                        areaName: entry.areaId ? view.areaById.get(entry.areaId)?.name ?? null : null,
                        indicatorColor: row.indicatorColor ?? null,
                        trashConfirmation: getArchiveConfirmation({ kind: 'project', project: entry }, t),
                    };
                }
                if (entry.type === 'section') {


                    const month = /^completedDate:(\d{4})-(\d{2})$/.exec(entry.id);
                    const title = month ? formatDate(new Date(Number(month[1]), Number(month[2]) - 1, 1), 'LLLL yyyy', entry.title) : entry.title;
                    return { type: 'section', id: entry.id, title, count: entry.count, muted: entry.muted === true, collapsible: entry.collapsible === true, collapsed: entry.collapsed === true };
                }
                const row = getArchivedTaskRow(entry.task, formatDate, labels.notSet);
                return {
                    type: 'task',
                    groupId: entry.groupId ?? null,
                    row: toNativeTaskRow(entry.task, view.titles, deps.rowMeta(entry.task, now, taskGroupShows(groupBy, entry.groupId))),
                    cancelled: row.cancelled,
                    struck: !row.cancelled,
                    dateLabel: `${row.cancelled ? labels.taskCancelled : labels.completed}: ${row.dateLabel}`,
                    descriptionMarkdown: entry.task.description ? getInlineMarkdownPreview(entry.task.description) : null,
                    completedAtValue: row.cancelled ? null : entry.task.completedAt || entry.task.updatedAt || null,
                    completedAtPicker: row.cancelled ? null : getArchiveCompletedAtPickerStart(entry.task, formatDate, now),
                    selected: isSelected(entry.task.id),
                };
            };
            const entries: (TaskGroupItem | Project)[] = segment === 'tasks' ? view.taskItems : view.projects;
            return { ok: true, value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision,
                segment,
                segments: ARCHIVE_SEGMENTS.map((id) => ({ id, label: getArchiveSegmentLabel(id, t), selected: id === segment })),
                menu: view.menu,
                search: showArchiveSearch(segment, view.archivedCount, resolved.hasActive)
                    ? { query: resolved.searchQuery, placeholder: tFallback(t, 'common.search', 'Search') }
                    : null,
                filters: {
                    ...nativeFilterView(resolved, view.options, view.tokens, null, t, 'completed'),
                    buttonLabel: resolved.hasActive ? `${view.menu.filtersLabel} · ${resolved.activeCount}` : null,
                    chips: resolved.chips.map(({ id, label, excluded }) => ({ id, label, excluded })),
                    tokenOptions: view.options.tokens,
                    timeEstimateOptions: TIME_ESTIMATE_OPTIONS.map((value) => ({ value, label: formatTimeEstimateLabel(value, { t }) })),
                },
                chips: resolved.chips.map((chip) => ({ id: chip.id, label: chip.label, excluded: chip.excluded, action: { filterEdit: chip.edit } })),
                summary: getArchiveSummary(segment, view.shownCount, t),
                total: entries.length,
                items: entries.slice(input.offset, input.offset + input.limit).map(toItem),
                visibleTaskCount: view.visibleIds.length,
                selectedIds: selectAll ? [] : selectedIds,
                taskRevisions: selectAll ? {} : taskRevisionsOf(selectedIds),
                selectedCount,
                selectAll: selectAll
                    ? {
                        params: { ...(params.sortBy ? { sortBy: params.sortBy } : {}), groupBy, filters: resolved.state, collapsedGroupIds: params.collapsedGroupIds },
                        revision: view.selectAllRevision,
                        except,
                    }
                    : null,
                empty: entries.length === 0
                    ? getArchiveEmptyState({ segment, hasActiveFilters: resolved.hasActive, filterChipLabels: resolved.chips.map((chip) => chip.label) }, t)
                    : null,
                labels: {
                    ...labels,
                    selectAll: `${tFallback(t, 'bulk.select', 'Select')} ${tFallback(t, 'common.all', 'all')}`,
                    restoreSelected: t('trash.restoreToInbox'),
                    done: tFallback(t, 'common.done', 'Done'),
                    selected: `${selectedCount} ${t('bulk.selected')}`,
                },
                confirmations: { trashTask: getArchiveConfirmation({ kind: 'task' }, t), trashTasks: getBulkTrashConfirmation(t) },
            } };
        },


        getArchiveTaskSelection(input: {
            params: Omit<NativeArchiveParams, 'filterEdit'>; revision: string;
        }): NativeHostResult<{ taskIds: string[]; taskRevisions: NativeRevisions }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const params = isObjectRecord(input) && isNativeJsonWithinBytes(input)
                && Object.keys(input).length === 2 && isObjectRecord(input.params)
                && Object.keys(input.params).every((key) => ['segment', 'sortBy', 'groupBy', 'filters', 'filterSheetOpen', 'collapsedGroupIds'].includes(key))
                ? readArchiveParams(input.params) : null;
            if (!params || params.segment !== 'tasks' || typeof input.revision !== 'string') {
                return fail('INVALID_INPUT', 'The displayed Archive Tasks options and revision are required');
            }
            const revision = deps.revision(new Date());
            if (input.revision !== revision) return fail('STALE_REVISION', 'Archive changed; refresh before selecting all');
            const taskIds = buildArchive(params, revision).visibleIds;
            if (!isIdList(taskIds, true) || taskIds.some((id) => id.length > 500)) {
                return fail('INVALID_INPUT', 'Archive selection exceeds the supported task limit');
            }
            const result = { taskIds: [...taskIds], taskRevisions: taskRevisionsOf(taskIds) };
            if (Object.values(result.taskRevisions).some((revision) => !revision || revision.length > 200)
                || !isNativeJsonWithinBytes(result)) {
                return fail('INVALID_INPUT', 'Too many tasks to select together; narrow the filters and try again');
            }
            return { ok: true, value: result };
        },


        getArchiveFilterTokens(input: {
            params?: Omit<NativeArchiveParams, 'filterEdit'>; query?: string; offset: number; limit: number; revision: string;
        }): NativeHostResult<{ version: typeof NATIVE_HOST_CONTRACT_VERSION; revision: string } & NativeWindow<TokenOption>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const raw: unknown = isObjectRecord(input) && input.params !== undefined ? input.params : {};
            const params = isObjectRecord(raw) && raw.filterEdit === undefined ? readArchiveParams(raw) : null;
            if (!params || typeof input.revision !== 'string' || !isWindow(input)
                || (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 500))) {
                return fail('INVALID_INPUT', 'The view\'s params, its revision, a valid window and a short search text are required');
            }
            const revision = deps.revision(new Date());
            if (input.revision !== revision) return fail('STALE_REVISION', 'Archive changed; read it again');
            const { tokens } = buildArchive(params, revision);
            const query = input.query;
            const matches = query === undefined ? tokens : tokens.filter((token) => matchesPickerQuery(token.value, query));
            return {
                ok: true,
                value: { version: NATIVE_HOST_CONTRACT_VERSION, revision, total: matches.length, items: matches.slice(input.offset, input.offset + input.limit) },
            };
        },


        async runArchiveAction(input: { requestId: string; action: NativeArchiveAction }): Promise<NativeHostResult<NativeListActionResult<NativeArchiveAction>>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isObjectRecord(input.action)) return fail('INVALID_INPUT', 'A request UUID and an action are required');
            const action = input.action as NativeArchiveAction;
            return receipts.run(input.requestId, JSON.stringify(['archive', action]), async () => {

                const unchanged: ListActionOutcome<NativeArchiveAction> = { ok: true, value: { changed: false, toast: null } };
                let resolved = action as ResolvedArchiveAction;
                if ((action.type === 'moveTasksToInbox' || action.type === 'trashTasks') && 'selectAll' in action && action.selectAll !== undefined) {
                    if ('taskIds' in action) return fail('INVALID_INPUT', 'Send taskIds or selectAll, not both');

                    const selected = resolveSelectAll(action.selectAll);
                    if ('ok' in selected) return selected;

                    if (selected.ids.length === 0) return unchanged;
                    if (!selected.current) return fail('STALE_REVISION', 'Archive changed; select all again');

                    resolved = { type: action.type, taskIds: selected.ids, taskRevisions: taskRevisionsOf(selected.ids) };
                }
                const shared = await performTaskAction('archive', resolved);
                if (shared) return shared as ListActionOutcome<NativeArchiveAction>;
                const store = useTaskStore.getState();
                const done = (written: NativeHostResult<null>): ListActionOutcome<NativeArchiveAction> => settleWrite(written, { changed: true, toast: null });

                const staleTask = (taskId: string, taskRevision: string) => refuseStaleTasks([taskId], { [taskId]: taskRevision });
                const staleProject = (projectId: string, projectRevision: string) => refuseStaleProjects([projectId], { [projectId]: projectRevision });
                switch (resolved.type) {
                    case 'moveToInbox': {
                        const { taskId, taskRevision } = resolved;
                        if (!isRevision(taskRevision)) return fail('INVALID_INPUT', 'A task and the revision the view showed are required');
                        const task = liveTask(taskId);
                        if (!task) return fail('TASK_NOT_FOUND', 'Task not found');
                        if (task.status === 'inbox') return unchanged;
                        return staleTask(taskId, taskRevision) ?? done(await write(() => moveArchivedTaskToInbox(store, taskId)));
                    }
                    case 'moveTasksToInbox': {
                        const { taskIds, taskRevisions } = resolved;
                        if (!isIdList(taskIds) || !isRevisions(taskRevisions, taskIds) || taskIds.some((id) => !liveTask(id))) {
                            return fail('INVALID_INPUT', 'Tasks that exist, with the revision the view showed for each, are required');
                        }

                        const moving = taskIds.filter((id) => liveTask(id)?.status !== 'inbox');
                        if (moving.length === 0) return unchanged;
                        return refuseStaleTasks(moving, taskRevisions) ?? done(await write(() => moveArchivedTasksToInbox(store, taskIds)));
                    }
                    case 'setCompletedAt': {
                        const { taskId, taskRevision } = resolved;
                        if (!isRevision(taskRevision)) return fail('INVALID_INPUT', 'A task and the revision the view showed are required');
                        const task = liveTask(taskId);
                        if (!task) return fail('TASK_NOT_FOUND', 'Task not found');
                        const { completedAt: iso, day, time } = resolved as { completedAt?: unknown; day?: unknown; time?: unknown };
                        const completedAt = iso === undefined
                            ? resolvePickedCompletedAt(day, time)
                            : day === undefined && time === undefined && typeof iso === 'string' && ISO_TIMESTAMP_PATTERN.test(iso) && safeParseDate(iso) ? iso : null;
                        if (!completedAt || isTaskCancelled(task)) {
                            return fail('INVALID_INPUT', 'A completion timestamp, or a local day and time, for a completed task is required');
                        }

                        if (task.completedAt === completedAt) return unchanged;
                        return staleTask(taskId, taskRevision) ?? done(await write(() => setArchivedTaskCompletedAt(store, taskId, completedAt)));
                    }
                    case 'reactivateProject': {
                        const { projectId, projectRevision } = resolved;
                        if (!isRevision(projectRevision)) return fail('INVALID_INPUT', 'A project and the revision the view showed are required');
                        const project = liveProject(projectId);
                        if (!project) return fail('INVALID_INPUT', 'Project is not available');
                        if (project.status === 'active') return unchanged;
                        return staleProject(projectId, projectRevision) ?? done(await write(() => reactivateArchivedProject(store, projectId)));
                    }
                    case 'trashProject': {
                        const { projectId, projectRevision } = resolved;
                        if (!isRevision(projectRevision)) return fail('INVALID_INPUT', 'A project and the revision the view showed are required');
                        if (!liveProject(projectId)) return fail('INVALID_INPUT', 'Project is not available');
                        return staleProject(projectId, projectRevision) ?? done(await write(() => store.deleteProject(projectId)));
                    }
                    default:
                        return fail('INVALID_INPUT', 'Archive does not offer that action');
                }
            });
        },

        getTrashView(input: {
            selected?: { taskIds: string[]; projectIds: string[] }; offset: number; limit: number; revision?: string;
        }): NativeHostResult<NativeTrashView> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isWindow(input)
                || (input.selected !== undefined && (!isObjectRecord(input.selected)
                    || !isIdList(input.selected.taskIds, true) || !isIdList(input.selected.projectIds, true)))) {
                return fail('INVALID_INPUT', 'Valid selected ids, offset, bounded limit, and revision for later pages are required');
            }
            const now = new Date();
            const revision = deps.revision(now);
            if (input.revision !== undefined && input.revision !== revision) return fail('STALE_REVISION', 'Trash changed; restart paging from offset zero');
            const t = deps.t();
            const scope = buildTrash(revision);
            const view = { ...scope, selected: {
                taskIds: (input.selected?.taskIds ?? []).filter((id) => scope.taskIds.has(id)),
                projectIds: (input.selected?.projectIds ?? []).filter((id) => scope.projectIds.has(id)),
            } };
            const formatDate = deps.formatDate();
            const labels = getTrashRowLabels(t);
            const deletedLabel = (deletedAt: string | undefined) => `${labels.deleted}: ${formatTrashDeletedDate(deletedAt, formatDate, labels.notSet)}`;
            const count = view.items.length;
            return { ok: true, value: {
                version: NATIVE_HOST_CONTRACT_VERSION,
                revision,
                summary: count > 0 ? formatTrashCounts(view.tasks.length, view.projects.length, t) : null,
                retentionHint: count > 0 ? getTrashRetentionHint(t) : null,
                taskCount: view.tasks.length,
                projectCount: view.projects.length,
                total: count,
                items: view.items.slice(input.offset, input.offset + input.limit).map((item): NativeTrashItem => (
                    item.type === 'project'
                        ? {
                            type: 'project', id: item.project.id, projectRevision: revisionOf(item.project),
                            title: item.project.title, indicatorColor: getProjectAccentColor(item.project, view.areaById, settingsThemePreset()) ?? null,
                            typeLabel: labels.projectType, deletedLabel: deletedLabel(item.project.deletedAt),
                        }
                        : {
                            type: 'task', row: toNativeTaskRow(item.task, view.titles, deps.rowMeta(item.task, now)),
                            typeLabel: labels.taskType, deletedLabel: deletedLabel(item.task.deletedAt),
                            descriptionMarkdown: item.task.description ? getInlineMarkdownPreview(item.task.description) : null,
                        }
                )),


                selected: replayTokensRequired() ? {
                    ...view.selected,
                    taskRevisions: taskRevisionsOf(view.selected.taskIds),
                    projectRevisions: Object.fromEntries(view.selected.projectIds.map((id) => [id, revisionOf(view.projectById.get(id)!)])),
                } : view.selected,
                empty: count === 0 ? getTrashEmptyState(t) : null,
                labels: {
                    ...labels,
                    done: tFallback(t, 'common.done', 'Done'),
                    clearAll: tFallback(t, 'trash.clearAll', 'Clear Trash'),
                    selectAll: `${tFallback(t, 'bulk.select', 'Select')} ${tFallback(t, 'common.all', 'all')}`,
                    restoreSelected: t('trash.restore'),
                    deleteSelected: t('trash.deletePermanently'),
                    selected: `${view.selected.taskIds.length + view.selected.projectIds.length} ${t('bulk.selected')}`,
                },
                confirmations: {
                    purgeItem: getTrashPurgeConfirmation({ kind: 'item' }, t),
                    purgeSelection: getTrashPurgeConfirmation({ kind: 'selection' }, t),
                },
                emptyTrash: count === 0 ? null : {
                    revision: deps.dataRevision(),
                    taskCount: view.scope.taskIds.length,
                    projectCount: view.scope.projectIds.length,
                    confirmation: getTrashPurgeConfirmation({
                        kind: 'clear', narrowed: view.scope.narrowed, taskCount: view.scope.taskIds.length, projectCount: view.scope.projectIds.length,
                    }, t),
                },
            } };
        },


        getTrashSelection(input: { revision: string }): NativeHostResult<{
            taskIds: string[]; projectIds: string[]; taskRevisions: NativeRevisions; projectRevisions: NativeRevisions;
        }> {
            const ready = deps.readiness(); if (!ready.ok) return ready;
            if (!isObjectRecord(input) || Object.keys(input).length !== 1 || typeof input.revision !== 'string'
                || !input.revision || !isNativeJsonWithinBytes(input)) return fail('INVALID_INPUT', 'The displayed Trash revision is required');
            const revision = deps.revision(new Date());
            if (input.revision !== revision) return fail('STALE_REVISION', 'Trash changed; refresh before selecting all');
            const view = buildTrash(revision), taskIds = [...view.taskIds], projectIds = [...view.projectIds];
            if (taskIds.length + projectIds.length > 10_000 || !isIdList(taskIds, true) || !isIdList(projectIds, true)
                || taskIds.some((id) => id.length > 500) || projectIds.some((id) => id.length > 200))
                return fail('INVALID_INPUT', 'Too many Trash items to select together; narrow the Area filter');
            const result = { taskIds, projectIds, taskRevisions: taskRevisionsOf(taskIds),
                projectRevisions: Object.fromEntries(view.projects.map((project) => [project.id, revisionOf(project)])) };
            if ([...Object.values(result.taskRevisions), ...Object.values(result.projectRevisions)].some((value) => !value || value.length > 200)
                || !isNativeJsonWithinBytes(result)) return fail('INVALID_INPUT', 'Trash selection is too large; narrow the Area filter');
            return { ok: true, value: result };
        },


        async runTrashAction(input: { requestId: string; action: NativeTrashAction }): Promise<NativeHostResult<NativeListActionResult<NativeTrashAction>>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || !isObjectRecord(input.action)) return fail('INVALID_INPUT', 'A request UUID and an action are required');
            const action = input.action as NativeTrashAction;
            return receipts.run(input.requestId, JSON.stringify(['trash', action]), async () => {
                const store = useTaskStore.getState();
                const done = (written: NativeHostResult<null>): ListActionOutcome<NativeTrashAction> => settleWrite(written, { changed: true, toast: null });
                const itemsInTrash = (taskIds: unknown, projectIds: unknown) => isIdList(taskIds, true) && isIdList(projectIds, true)
                    && taskIds.length + projectIds.length > 0
                    && taskIds.every((id) => trashedTask(id)) && projectIds.every((id) => trashedProject(id));

                const inStoreOrder = (ids: string[], entities: { id: string }[]) => {
                    const wanted = new Set(ids);
                    return entities.flatMap((entity) => (wanted.has(entity.id) ? [entity.id] : []));
                };
                switch (action.type) {
                    case 'restoreItem':
                    case 'purgeItem': {
                        if (!isRevision(action.revision)) return fail('INVALID_INPUT', 'An item and the revision the view showed are required');
                        const found = action.kind === 'task' ? trashedTask(action.id) : action.kind === 'project' ? trashedProject(action.id) : undefined;
                        if (!found) return fail('TASK_NOT_FOUND', 'Item is not in Trash');

                        const refused = action.kind === 'task'
                            ? refuseStaleTasks([action.id], { [action.id]: action.revision })
                            : refuseStaleProjects([action.id], { [action.id]: action.revision });
                        if (refused) return refused;
                        if (action.type === 'restoreItem') {
                            return done(await write(() => (action.kind === 'task' ? store.restoreTask(action.id) : store.restoreProject(action.id))));
                        }
                        return done(await write(() => (action.kind === 'task' ? store.purgeTask(action.id) : store.purgeProject(action.id))));
                    }
                    case 'restoreItems':
                    case 'purgeItems': {
                        if (!itemsInTrash(action.taskIds, action.projectIds)
                            || !isRevisions(action.taskRevisions, action.taskIds) || !isRevisions(action.projectRevisions, action.projectIds)) {
                            return fail('INVALID_INPUT', 'Every item must be in Trash, with the revision the view showed for each');
                        }
                        const refused = refuseStaleTasks(action.taskIds, action.taskRevisions) ?? refuseStaleProjects(action.projectIds, action.projectRevisions);
                        if (refused) return refused;
                        const ids = { taskIds: inStoreOrder(action.taskIds, store._allTasks), projectIds: inStoreOrder(action.projectIds, store._allProjects) };
                        return done(await write(() => (action.type === 'restoreItems' ? restoreTrashItems(store, ids) : purgeTrashItems(store, ids))));
                    }
                    case 'emptyTrash': {
                        if (typeof action.revision !== 'string') return fail('INVALID_INPUT', 'The Clear Trash revision is required');
                        if (action.revision !== deps.dataRevision()) return fail('STALE_REVISION', 'Trash changed; confirm Clear Trash again');
                        const { state, areaById, projectById, selection } = areaScope();
                        const scope = resolveTrashClearScope(
                            selectTrashedTasks(state._allTasks, selection, projectById, areaById),
                            selectTrashedProjects(state._allProjects, selection, areaById),
                            state._allTasks,
                            state._allProjects,
                        );
                        if (scope.taskIds.length + scope.projectIds.length === 0) return fail('INVALID_INPUT', 'Trash is empty');
                        return done(await write(() => purgeTrashItems(store, scope)));
                    }
                    default:
                        return fail('INVALID_INPUT', 'Trash does not offer that action');
                }
            });
        },


        getHistoryView(input: { tab?: string | null } = {}): NativeHostResult<{ tab: HistoryTab; tabs: { id: HistoryTab; label: string; selected: boolean }[] }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (!isObjectRecord(input) || (input.tab != null && typeof input.tab !== 'string')) return fail('INVALID_INPUT', 'tab must be a string');
            const tab = resolveHistoryTab(input.tab);
            return { ok: true, value: { tab, tabs: getHistoryTabs(deps.t()).map((entry) => ({ ...entry, selected: entry.id === tab })) } };
        },
    };
}
