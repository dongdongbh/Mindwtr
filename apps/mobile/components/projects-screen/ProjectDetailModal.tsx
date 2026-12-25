import React from 'react';
import { AREA_PRESET_COLORS, DEFAULT_PROJECT_COLOR, getProjectToSectionEligibility, isAttachmentKeptWithoutFile, isGettingStartedProject, isTaskFinished } from '@mindwtr/core';
import { GettingStartedActions, type GettingStartedAction } from '../GettingStartedActions';
import {
    Alert,
    type FlatList,
    Keyboard,
    Modal,
    KeyboardAvoidingView,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    Platform,
    ScrollView,
    Text,
    TextInput,
    TouchableOpacity,
    View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Ionicons } from '@expo/vector-icons';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
    type Attachment,
    getAttachmentDisplayTitle,
    getProjectDetailsPresentation,
    getProjectFlowMode,
    normalizeProjectRepeatAfterCount,
    planProjectFlowModeChange,
    PROJECT_REPEAT_UNITS,
    type Project,
    type ProjectFlowMode,
    type ProjectRepeatUnit,
    type ProjectSequenceTaskCue,
    type Section,
    type StoreActionResult,
    type Task,
    type TaskSortBy,
    getSequentialProjectTaskCues,
    resolveTaskSortByForFeatures,
    PROJECT_TASK_SORT_OPTIONS,
    safeFormatDate,
    safeParseDate,
    shallow,
    tFallback,
    useTaskStore,
} from '@mindwtr/core';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { workspaceSessionStorage as AsyncStorage } from '@/lib/workspace-session-storage';
import { SandboxWorkspaceCue } from '@/components/sandbox-workspace-cue';
import { useThemeColors, type ThemeColors } from '@/hooks/use-theme-colors';
import { useStatusColors } from '@/hooks/use-status-colors';
import { useFilledButtonColors } from '@/hooks/use-filled-button-colors';
import { useLanguage } from '../../contexts/language-context';
import { KeyboardAccessoryHost } from '../../components/keyboard-accessory-host';
import { ToastViewport } from '../../contexts/toast-context';
import { ExpandedMarkdownEditor } from '../../components/expanded-markdown-editor';
import { MarkdownFormatToolbar } from '../../components/markdown-format-toolbar';
import { MarkdownReferenceAutocomplete } from '../../components/markdown-reference-autocomplete';
import { MarkdownText } from '../../components/markdown-text';
import { ThemedAlertHost } from '../../components/themed-alert';
import { ProjectTaskList, getProjectDetailTaskListOptions } from './ProjectTaskList';
import { ProjectToSectionModal } from './ProjectToSectionModal';
import { ProjectCalendarReference } from './ProjectCalendarReference';
import { TaskListBulkBar, type TaskListBulkBarProps } from '../task-list/TaskListBulkBar';
import { TaskListSortModal } from '../task-list/TaskListSortModal';
import { AttachmentProgressIndicator } from '../../components/AttachmentProgressIndicator';
import { projectsScreenStyles as styles } from './projects-screen.styles';
import { buildProjectStatusPalette, formatProjectDate } from './projects-screen.utils';
import type { useProjectAttachments } from './use-project-attachments';
import type { useProjectNotesEditor } from './use-project-notes-editor';
import { getAndroidKeyboardFrame } from '../../lib/android-keyboard-frame';

const PROJECT_SHOW_COMPLETED_STORAGE_KEY = 'mindwtr:view:project-detail:show-completed:v1';

type ProjectDetailPresentationStyle = 'pageSheet' | 'fullScreen';

type ProjectDetailModalProps = {
    onGettingStartedAction?: (action: GettingStartedAction) => void;
    onDismiss?: () => void;
    areaName: string;
    attachments: ReturnType<typeof useProjectAttachments>;
    notes: ReturnType<typeof useProjectNotesEditor>;
    onClose: () => void;
    onDeleteProject: (projectId: string) => void;
    onDuplicateProject: (projectId: string) => void;
    onBeforeConvertToSection?: () => Promise<boolean>;
    onConvertedToSection?: (result: { destinationProjectId: string; receipt: import('@mindwtr/core').ProjectToSectionReceipt }) => void;
    onOpenAreaPicker: () => void;
    onOpenQuickAdd: (project: Project, sectionId?: string) => void;
    onOpenTagPicker: () => void;


    onProjectChange: (project: Project) => void;
    onTaskSortByChange: (sortBy: TaskSortBy) => void;
    project: Project | null;
    sections?: Section[];
    taskSortBy: TaskSortBy;
    tasks?: Task[];
};

function ProjectSectionManagerModal({
    addSection,
    canManage,
    deleteSection,
    onClose,
    perSectionFlow,
    projectId,
    reorderSections,
    sections,
    t,
    tc,
    updateSection,
    visible,
}: {
    addSection: (projectId: string, title: string) => Promise<Section | null> | Section | null;
    canManage: boolean;
    deleteSection: (id: string) => Promise<unknown> | unknown;
    onClose: () => void;

    perSectionFlow: boolean;
    projectId: string;
    reorderSections: (projectId: string, orderedIds: string[]) => Promise<unknown> | unknown;
    sections: Section[];
    t: (key: string) => string;
    tc: ThemeColors;
    updateSection: (id: string, updates: Partial<Section>) => Promise<unknown> | unknown;
    visible: boolean;
}) {
    const canManageRef = React.useRef(canManage);
    canManageRef.current = canManage;
    const canMutateProject = React.useCallback(() => {
        if (!canManageRef.current) return false;
        return useTaskStore.getState()._allProjects?.find((project) => project.id === projectId)?.status !== 'archived';
    }, [projectId]);
    const filledButton = useFilledButtonColors();
    const [draft, setDraft] = React.useState('');
    const [editingSectionId, setEditingSectionId] = React.useState<string | null>(null);
    const [saving, setSaving] = React.useState(false);
    const sectionTitle = tFallback(t, 'projects.sectionsLabel', 'Sections');
    const addSectionLabel = tFallback(t, 'projects.addSection', 'Add Section');
    const sectionPlaceholder = tFallback(t, 'projects.sectionPlaceholder', 'Section title');
    const saveLabel = tFallback(t, 'common.save', 'Save');
    const editLabel = tFallback(t, 'common.edit', 'Edit');
    const cancelLabel = tFallback(t, 'common.cancel', 'Cancel');
    const deleteLabel = tFallback(t, 'common.delete', 'Delete');
    const moveUpLabel = tFallback(t, 'projects.moveUp', 'Move up');
    const moveDownLabel = tFallback(t, 'projects.moveDown', 'Move down');
    const noneLabel = tFallback(t, 'common.none', 'None');
    const deleteConfirm = tFallback(
        t,
        'projects.deleteSectionConfirm',
        'Are you sure you want to delete this section?'
    );
    const sectionReorderFailed = tFallback(t, 'projects.sectionReorderFailed', 'Failed to reorder sections.');
    const flowModeLabel = tFallback(t, 'projects.sequenceMode', 'Flow Mode');
    const parallelLabel = tFallback(t, 'projects.parallel', 'Parallel');
    const sequentialLabel = tFallback(t, 'projects.sequential', 'Sequential');
    const editing = sections.find((section) => section.id === editingSectionId);
    const showEditor = canManage && editingSectionId !== null;

    React.useEffect(() => {
        if (visible) return;
        setDraft('');
        setEditingSectionId(null);
        setSaving(false);
    }, [visible]);

    const openCreate = React.useCallback(() => {
        if (!canMutateProject()) return;
        setEditingSectionId('');
        setDraft('');
    }, [canMutateProject]);

    const openEdit = React.useCallback((section: Section) => {
        if (!canMutateProject()) return;
        setEditingSectionId(section.id);
        setDraft(section.title);
    }, [canMutateProject]);

    const closeEditor = React.useCallback(() => {
        setEditingSectionId(null);
        setDraft('');
    }, []);

    const saveSection = React.useCallback(async () => {
        if (!canMutateProject() || saving) return;
        const title = draft.trim();
        if (!title) return;
        setSaving(true);
        try {
            if (editingSectionId) {
                await updateSection(editingSectionId, { title });
            } else {
                await addSection(projectId, title);
            }
            closeEditor();
        } finally {
            setSaving(false);
        }
    }, [addSection, canMutateProject, closeEditor, draft, editingSectionId, projectId, saving, updateSection]);

    const confirmDeleteSection = React.useCallback((section: Section) => {
        if (!canMutateProject()) return;
        Alert.alert(
            sectionTitle,
            deleteConfirm,
            [
                { text: cancelLabel, style: 'cancel' },
                {
                    text: deleteLabel,
                    style: 'destructive',
                    onPress: () => {
                        if (!canMutateProject()) return;
                        void Promise.resolve(deleteSection(section.id));
                        if (editingSectionId === section.id) closeEditor();
                    },
                },
            ],
        );
    }, [canMutateProject, cancelLabel, closeEditor, deleteConfirm, deleteLabel, deleteSection, editingSectionId, sectionTitle]);

    const moveSection = React.useCallback((sectionId: string, offset: -1 | 1) => {
        if (!canMutateProject()) return;
        const currentIndex = sections.findIndex((section) => section.id === sectionId);
        const nextIndex = currentIndex + offset;
        if (currentIndex < 0 || nextIndex < 0 || nextIndex >= sections.length) return;

        const nextIds = sections.map((section) => section.id);
        const [moved] = nextIds.splice(currentIndex, 1);
        if (!moved) return;
        nextIds.splice(nextIndex, 0, moved);

        void Promise.resolve(reorderSections(projectId, nextIds)).catch(() => {
            Alert.alert(sectionTitle, sectionReorderFailed);
        });
    }, [canMutateProject, projectId, reorderSections, sectionReorderFailed, sectionTitle, sections]);

    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            onRequestClose={onClose}
            accessibilityViewIsModal
        >
            <View style={styles.overlay}>
                <View style={[styles.sectionManagerCard, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                    <View style={styles.sectionManagerHeader}>
                        <Text style={[styles.sectionManagerTitle, { color: tc.text }]} accessibilityRole="header">
                            {sectionTitle}
                        </Text>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={cancelLabel}
                            onPress={onClose}
                            style={styles.sectionManagerCloseButton}
                        >
                            <Ionicons name="close" size={20} color={tc.secondaryText} />
                        </TouchableOpacity>
                    </View>

                    {canManage ? (
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={addSectionLabel}
                            onPress={openCreate}
                            style={[styles.sectionManagerAddButton, { backgroundColor: filledButton.backgroundColor, borderColor: filledButton.backgroundColor }]}
                            testID="project-section-add-button"
                        >
                            <Ionicons name="add" size={16} color={filledButton.textColor ?? tc.onTint} />
                            <Text style={[styles.sectionManagerAddButtonText, { color: filledButton.textColor ?? tc.onTint }]} numberOfLines={1}>
                                {addSectionLabel}
                            </Text>
                        </TouchableOpacity>
                    ) : null}

                    {showEditor ? (
                        <View style={[styles.sectionEditor, { backgroundColor: tc.filterBg, borderColor: tc.border }]}>
                            <Text style={[styles.sectionEditorLabel, { color: tc.secondaryText }]}>
                                {editing ? sectionTitle : addSectionLabel}
                            </Text>
                            <TextInput
                                value={draft}
                                onChangeText={setDraft}
                                placeholder={sectionPlaceholder}
                                placeholderTextColor={tc.secondaryText}
                                style={[styles.sectionEditorInput, { backgroundColor: tc.inputBg, borderColor: tc.border, color: tc.text }]}
                                autoCapitalize="sentences"
                                returnKeyType="done"
                                onSubmitEditing={saveSection}
                                testID="project-section-title-input"
                            />
                            <View style={styles.sectionEditorActions}>
                                <TouchableOpacity
                                    accessibilityRole="button"
                                    accessibilityLabel={cancelLabel}
                                    onPress={closeEditor}
                                    style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                >
                                    <Text style={[styles.smallButtonText, { color: tc.secondaryText }]}>{cancelLabel}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    accessibilityRole="button"
                                    accessibilityLabel={saveLabel}
                                    disabled={!draft.trim() || saving}
                                    onPress={saveSection}
                                    style={[
                                        styles.linkModalButton,
                                        { backgroundColor: filledButton.backgroundColor },
                                        (!draft.trim() || saving) && styles.linkModalButtonDisabled,
                                    ]}
                                    testID="project-section-save-button"
                                >
                                    <Text style={[styles.linkModalButtonText, { color: filledButton.textColor ?? tc.onTint }]}>{saveLabel}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    ) : null}

                    {sections.length === 0 ? (
                        <View style={[styles.sectionManagerEmpty, { backgroundColor: tc.filterBg, borderColor: tc.border }]}>
                            <Text style={[styles.helperText, { color: tc.secondaryText }]}>{noneLabel}</Text>
                        </View>
                    ) : (
                        <ScrollView
                            style={[styles.sectionManagerList, { borderColor: tc.border, backgroundColor: tc.inputBg }]}
                            contentContainerStyle={styles.sectionManagerListContent}
                        >
                            {sections.map((section, index) => {
                                const canMoveUp = index > 0;
                                const canMoveDown = index < sections.length - 1;
                                return (
                                    <View
                                        key={section.id}
                                        style={[styles.sectionManagerRow, { borderBottomColor: tc.border }]}
                                        testID={`project-section-row-${section.id}`}
                                    >
                                        <View style={styles.sectionManagerRowTitleWrap}>
                                            <Text style={[styles.sectionManagerRowTitle, { color: tc.text }]} numberOfLines={1}>
                                                {section.title}
                                            </Text>
                                        </View>
                                        {canManage ? (
                                            <View style={styles.sectionManagerRowActions}>
                                                <View style={styles.sectionManagerOrderButtons}>
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`${moveUpLabel}: ${section.title}`}
                                                        accessibilityState={{ disabled: !canMoveUp }}
                                                        disabled={!canMoveUp}
                                                        onPress={() => moveSection(section.id, -1)}
                                                        style={[
                                                            styles.sectionManagerIconButton,
                                                            { borderColor: tc.border, backgroundColor: tc.cardBg },
                                                            !canMoveUp && styles.sectionManagerIconButtonDisabled,
                                                        ]}
                                                        testID={`project-section-move-up-${section.id}`}
                                                    >
                                                        <Ionicons name="chevron-up" size={16} color={tc.secondaryText} />
                                                    </TouchableOpacity>
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`${moveDownLabel}: ${section.title}`}
                                                        accessibilityState={{ disabled: !canMoveDown }}
                                                        disabled={!canMoveDown}
                                                        onPress={() => moveSection(section.id, 1)}
                                                        style={[
                                                            styles.sectionManagerIconButton,
                                                            { borderColor: tc.border, backgroundColor: tc.cardBg },
                                                            !canMoveDown && styles.sectionManagerIconButtonDisabled,
                                                        ]}
                                                        testID={`project-section-move-down-${section.id}`}
                                                    >
                                                        <Ionicons name="chevron-down" size={16} color={tc.secondaryText} />
                                                    </TouchableOpacity>
                                                </View>
                                                {perSectionFlow ? (
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={`${flowModeLabel}: ${section.title}`}
                                                        accessibilityValue={{ text: section.isSequential === true ? sequentialLabel : parallelLabel }}
                                                        onPress={() => {
                                                            if (!canMutateProject()) return;
                                                            void Promise.resolve(updateSection(section.id, { isSequential: section.isSequential !== true }));
                                                        }}
                                                        style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                        testID={`project-section-flow-${section.id}`}
                                                    >
                                                        <Text style={[styles.smallButtonText, { color: tc.secondaryText }]}>
                                                            {section.isSequential === true ? sequentialLabel : parallelLabel}
                                                        </Text>
                                                    </TouchableOpacity>
                                                ) : null}
                                                <TouchableOpacity
                                                    accessibilityRole="button"
                                                    accessibilityLabel={`${editLabel}: ${section.title}`}
                                                    onPress={() => openEdit(section)}
                                                    style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                    testID={`project-section-edit-${section.id}`}
                                                >
                                                    <Text style={[styles.smallButtonText, { color: tc.tint }]}>{editLabel}</Text>
                                                </TouchableOpacity>
                                                <TouchableOpacity
                                                    accessibilityRole="button"
                                                    accessibilityLabel={`${deleteLabel}: ${section.title}`}
                                                    onPress={() => confirmDeleteSection(section)}
                                                    style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                    testID={`project-section-delete-${section.id}`}
                                                >
                                                    <Text style={[styles.smallButtonText, { color: tc.danger }]}>{deleteLabel}</Text>
                                                </TouchableOpacity>
                                            </View>
                                        ) : null}
                                    </View>
                                );
                            })}
                        </ScrollView>
                    )}
                </View>
            </View>
            {                                                                         }
            <ThemedAlertHost />
        </Modal>
    );
}

function ProjectDetailScrollFrame({
    backgroundColor,
    children,
}: {
    backgroundColor: string;
    children: React.ReactNode;
}) {


    return (
        <KeyboardAvoidingView
            behavior={Platform.OS === 'android' ? 'height' : undefined}
            keyboardVerticalOffset={0}
            style={[{ flex: 1 }, { backgroundColor }]}
        >
            <View style={[{ flex: 1 }, { backgroundColor }]}>
                {children}
            </View>
        </KeyboardAvoidingView>
    );
}

function ProjectOptionsModal({
    children,
    closeLabel,
    onDismiss,
    onClose,
    title,
    visible,
    tc,
}: {
    children: React.ReactNode;
    closeLabel: string;
    onDismiss?: () => void;
    onClose: () => void;
    title: string;
    visible: boolean;
    tc: ThemeColors;
}) {
    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            onDismiss={onDismiss}
            onRequestClose={onClose}
            accessibilityViewIsModal
        >
            <View style={styles.overlay}>
                <View style={[styles.projectOptionsCard, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                    <View style={styles.projectOptionsHeader}>
                        <Text style={[styles.projectOptionsTitle, { color: tc.text }]} accessibilityRole="header">
                            {title}
                        </Text>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={closeLabel}
                            onPress={onClose}
                            style={styles.sectionManagerCloseButton}
                        >
                            <Ionicons name="close" size={20} color={tc.secondaryText} />
                        </TouchableOpacity>
                    </View>
                    <View style={[styles.projectOptionsList, { borderColor: tc.border }]}>
                        {children}
                    </View>
                </View>
            </View>
        </Modal>
    );
}

function ProjectOptionRow({
    accessibilityHint,
    description,
    disabled = false,
    icon,
    label,
    onPress,
    selected = false,
    testID,
    tone,
    value,
    tc,
}: {
    accessibilityHint?: string;
    description?: string;
    disabled?: boolean;
    icon: React.ComponentProps<typeof Ionicons>['name'];
    label: string;
    onPress: () => void;
    selected?: boolean;
    testID: string;
    tone?: 'danger';
    value?: string;
    tc: ThemeColors;
}) {
    const iconColor = tone === 'danger' ? tc.danger : selected ? tc.tint : tc.secondaryText;
    const labelColor = tone === 'danger' ? tc.danger : tc.text;
    return (
        <TouchableOpacity
            accessibilityHint={accessibilityHint ?? description}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={onPress}
            style={[styles.projectOptionsRow, { borderBottomColor: tc.border }, disabled ? styles.projectOptionsRowDisabled : null]}
            testID={testID}
        >
            <View style={[styles.projectOptionsIcon, { backgroundColor: selected ? `${tc.tint}20` : tc.filterBg }]}>
                <Ionicons name={icon} size={19} color={iconColor} />
            </View>
            <View style={styles.projectOptionsCopy}>
                <Text style={[styles.projectOptionsRowLabel, { color: labelColor }]}>{label}</Text>
                {description ? (
                    <Text style={[styles.projectOptionsDescription, { color: tc.secondaryText }]}>
                        {description}
                    </Text>
                ) : null}
            </View>
            {value ? (
                <Text style={[styles.projectOptionsValue, { color: tc.secondaryText }]} numberOfLines={1}>
                    {value}
                </Text>
            ) : null}
            {selected ? <Ionicons name="checkmark" size={18} color={tc.tint} /> : null}
        </TouchableOpacity>
    );
}

export function ProjectDetailModal({
    onGettingStartedAction,
    onDismiss,
    areaName,
    attachments,
    notes,
    onClose,
    onDeleteProject,
    onDuplicateProject,
    onBeforeConvertToSection,
    onConvertedToSection,
    onOpenAreaPicker,
    onOpenQuickAdd,
    onOpenTagPicker,
    onProjectChange,
    onTaskSortByChange,
    project: selectedProject,
    sections: selectedProjectSections = [],
    taskSortBy: storedProjectTaskSortBy,
    tasks: selectedProjectTasks,
}: ProjectDetailModalProps) {
    const { t } = useLanguage();
    const tc = useThemeColors();
    const insets = useSafeAreaInsets();
    const filledButton = useFilledButtonColors();
    const selectedProjectId = selectedProject?.id;
    React.useEffect(() => {
        if (!selectedProjectId) return;
        useTaskStore.getState().lockEditing();
        return () => useTaskStore.getState().unlockEditing();
    }, [selectedProjectId]);
    const {
        addSection,
        deleteSection,
        reorderSections,
        updateProject,
        cancelProject,
        updateSection,
        setProjectFlowMode,
        settings,
        allProjects,
    } = useTaskStore((state) => ({
        addSection: state.addSection,
        deleteSection: state.deleteSection,
        reorderSections: state.reorderSections,
        updateProject: state.updateProject,
        cancelProject: state.cancelProject,
        updateSection: state.updateSection,
        setProjectFlowMode: state.setProjectFlowMode,
        settings: state.settings,
        allProjects: state._allProjects,
    }), shallow);
    const selectedProjectRef = React.useRef(selectedProject);
    selectedProjectRef.current = selectedProject;
    const liveSelectedProject = allProjects?.find((project) => project.id === selectedProject?.id);
    const [colorSaving, setColorSaving] = React.useState(false);
    const [colorError, setColorError] = React.useState(false);
    const [colorIntent, setColorIntent] = React.useState<string | null>(null);
    const [repeatSaving, setRepeatSaving] = React.useState(false);
    const [repeatError, setRepeatError] = React.useState<string | null>(null);
    const [repeatDraft, setRepeatDraft] = React.useState<{ count: string; unit: ProjectRepeatUnit } | null>(null);
    const [repeatUnitMenuOpen, setRepeatUnitMenuOpen] = React.useState(false);
    const projectGeneration = React.useRef(0);
    React.useEffect(() => {
        projectGeneration.current += 1;
        setColorSaving(false); setColorError(false); setColorIntent(null);
        setRepeatSaving(false);
        setRepeatError(null);
        setRepeatDraft(null);
        setRepeatUnitMenuOpen(false);
    }, [selectedProject?.id]);
    const liveSelectedProjectStatus = liveSelectedProject?.status;
    const isArchivedProject = selectedProject?.status === 'archived' || liveSelectedProjectStatus === 'archived';
    const isArchivedProjectRef = React.useRef(isArchivedProject);
    isArchivedProjectRef.current = isArchivedProject;
    const getMutableSelectedProject = React.useCallback(() => {
        const current = selectedProjectRef.current;
        if (!current || current.status === 'archived' || isArchivedProjectRef.current) return null;
        const stored = useTaskStore.getState()._allProjects?.find((project) => project.id === current.id);
        return stored?.status === 'archived' ? null : current;
    }, []);
    const updateMutableSelectedProject = React.useCallback((updates: Partial<Project>) => {
        const current = getMutableSelectedProject();
        if (!current) return null;
        updateProject(current.id, updates);
        const next = { ...current, ...updates };
        onProjectChange(next);
        return next;
    }, [getMutableSelectedProject, onProjectChange, updateProject]);
    const saveProjectColor = async (colorOverride: string | null) => {
        const current = getMutableSelectedProject();
        if (!current || colorSaving) return;
        const generation = projectGeneration.current;
        setColorSaving(true);
        setColorIntent(colorOverride);
        setColorError(false);
        try {
            const state = useTaskStore.getState();
            if (state.persistenceFailure) await state.retryPersistence();
            const result = await updateProject(current.id, { colorOverride });
            if (!result.success) throw new Error('Save refused');
            const live = useTaskStore.getState()._projectsById.get(current.id);
            if (projectGeneration.current === generation && selectedProjectRef.current?.id === current.id) onProjectChange({ ...selectedProjectRef.current, colorOverride, color: live?.color ?? current.color });
        } catch { if (projectGeneration.current === generation) setColorError(true); }
        finally { if (projectGeneration.current === generation) setColorSaving(false); }
    };
    const repeatProject = liveSelectedProject ?? selectedProject;
    const savedRepeatCount = repeatProject?.repeatAfterCount?.toString() ?? '';
    const savedRepeatUnit = repeatProject?.repeatAfterUnit ?? 'month';
    const repeatCount = repeatDraft?.count ?? savedRepeatCount;
    const repeatUnit = repeatDraft?.unit ?? savedRepeatUnit;
    const repeatUnitLabel = t(`recurrence.${repeatUnit}Unit`);
    const repeatDirty = repeatSaving || repeatError !== null || repeatCount.trim() !== savedRepeatCount
        || (repeatCount.trim() !== '' && repeatUnit !== savedRepeatUnit);
    const repeatDisabled = isArchivedProject || repeatSaving;
    const saveProjectRepeat = async () => {
        const current = getMutableSelectedProject();
        if (!current || repeatSaving || !repeatDirty) return;
        const text = repeatCount.trim();
        const repeatAfterCount = /^\d+$/.test(text) ? normalizeProjectRepeatAfterCount(Number(text)) : undefined;
        if (text && repeatAfterCount === undefined) {
            setRepeatError('projects.repeatInvalidInterval');
            return;
        }
        const repeatAfterUnit = repeatAfterCount === undefined ? undefined : repeatUnit;
        const updates = { repeatAfterCount, repeatAfterUnit };
        setRepeatError(null);
        setRepeatUnitMenuOpen(false);
        const generation = projectGeneration.current;
        setRepeatSaving(true);
        try {
            const { persistenceFailure, retryPersistence } = useTaskStore.getState();
            if (persistenceFailure) {
                await retryPersistence();
                if (getMutableSelectedProject()?.id !== current.id) return;
            }
            const latest = useTaskStore.getState();
            const saved = latest._projectsById.get(current.id);
            const alreadySaved = persistenceFailure && !latest.persistenceFailure && saved
                && saved.repeatAfterCount === repeatAfterCount && saved.repeatAfterUnit === repeatAfterUnit;
            const result: StoreActionResult = alreadySaved ? { success: true } : await updateProject(current.id, updates);
            if (projectGeneration.current !== generation) return;
            if (!result.success) {
                setRepeatError(result.error === 'PROJECT_REPEAT_TASK_RECURRENCE' ? 'projects.repeatTaskConflict' : 'projects.repeatSaveFailed');
            } else if (selectedProjectRef.current?.id === current.id) {
                const persisted = useTaskStore.getState()._projectsById.get(current.id);
                onProjectChange({
                    ...selectedProjectRef.current,
                    ...(persisted ? { repeatAfterCount: persisted.repeatAfterCount, repeatAfterUnit: persisted.repeatAfterUnit } : updates),
                });
                setRepeatDraft(null);
            }
        } catch {
            if (projectGeneration.current === generation) setRepeatError('projects.repeatSaveFailed');
        } finally {
            if (projectGeneration.current === generation) setRepeatSaving(false);
        }
    };


    const projectTaskSortBy = resolveTaskSortByForFeatures(storedProjectTaskSortBy, settings);
    const {
        commitSelectedProjectNotes,
        handleSelectedProjectNotesApplyAction,
        handleSelectedProjectNotesApplyAutocomplete,
        handleSelectedProjectNotesChange,
        handleSelectedProjectNotesSelectionChange,
        handleSelectedProjectNotesUndo,
        isSelectedProjectNotesFocused,
        notesExpanded,
        notesFullscreen,
        selectedProjectNotes,
        selectedProjectNotesDirection,
        selectedProjectNotesInputRef,
        selectedProjectNotesSelection,
        selectedProjectNotesTextDirectionStyle,
        selectedProjectNotesUndoDepth,
        setIsSelectedProjectNotesFocused,
        setNotesExpanded,
        setNotesFullscreen,
        setShowNotesPreview,
        showNotesPreview,
    } = notes;
    const {
        addProjectFileAttachment,
        downloadAttachment,
        openAttachment,
        removeProjectAttachment,
        setLinkInput,
        setLinkModalVisible,
    } = attachments;
    const overlayVisible = selectedProject !== null;
    const presentationStyle: ProjectDetailPresentationStyle = Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen';
    const statusColors = useStatusColors();
    const statusPalette = buildProjectStatusPalette(tc, statusColors);
    const modalHeaderStyle = [styles.modalHeader, {
        borderBottomColor: tc.border,
        backgroundColor: tc.cardBg,
        paddingTop: Platform.OS === 'ios' ? Math.max(insets.top, 10) : 10,
        paddingBottom: 8,
    }];
    const [showProjectMeta, setShowProjectMeta] = React.useState(false);
    const [showStatusMenu, setShowStatusMenu] = React.useState(false);
    const [convertVisible, setConvertVisible] = React.useState(false);
    const convertAfterActionsDismissRef = React.useRef(false);
    const openConversion = async () => {
        if (await onBeforeConvertToSection?.()) setConvertVisible(true);
    };
    const [showStartDatePicker, setShowStartDatePicker] = React.useState(false);
    const [showDueDatePicker, setShowDueDatePicker] = React.useState(false);
    const [showReviewPicker, setShowReviewPicker] = React.useState(false);


    const [showCompletedTasks, setShowCompletedTasksState] = React.useState(false);
    const showCompletedTouchedRef = React.useRef(false);
    React.useEffect(() => {
        let active = true;
        void AsyncStorage.getItem(PROJECT_SHOW_COMPLETED_STORAGE_KEY).then((raw) => {
            if (active && !showCompletedTouchedRef.current && raw === 'true') {
                setShowCompletedTasksState(true);
            }
        }).catch(() => undefined);
        return () => {
            active = false;
        };
    }, []);
    const setShowCompletedTasks = React.useCallback((value: React.SetStateAction<boolean>) => {
        showCompletedTouchedRef.current = true;
        setShowCompletedTasksState((current) => {
            const next = typeof value === 'function' ? value(current) : value;
            void AsyncStorage.setItem(PROJECT_SHOW_COMPLETED_STORAGE_KEY, String(next)).catch(() => undefined);
            return next;
        });
    }, []);
    const [projectTaskReorderMode, setProjectTaskReorderMode] = React.useState(false);
    const [projectTaskFilterOpenSignal, setProjectTaskFilterOpenSignal] = React.useState(0);
    const [projectTaskFilterActiveCount, setProjectTaskFilterActiveCount] = React.useState(0);
    const [projectSortModalVisible, setProjectSortModalVisible] = React.useState(false);
    const [projectViewOptionsVisible, setProjectViewOptionsVisible] = React.useState(false);
    const [projectFilterOpenPending, setProjectFilterOpenPending] = React.useState(false);
    const [projectActionsVisible, setProjectActionsVisible] = React.useState(false);
    const [projectTaskBulkBarProps, setProjectTaskBulkBarProps] = React.useState<TaskListBulkBarProps | null>(null);
    const [sectionManagerVisible, setSectionManagerVisible] = React.useState(false);
    const projectDetailListRef = React.useRef<FlatList | null>(null);
    const projectDetailScrollOffsetRef = React.useRef(0);
    const pendingProjectDetailScrollRestoreRef = React.useRef<number | null>(null);
    const projectTaskBulkBarPropsRef = React.useRef<TaskListBulkBarProps | null>(null);
    const [projectDetailKeyboardBottomInset, setProjectDetailKeyboardBottomInset] = React.useState(0);
    const safeAreaEdges = getProjectDetailModalSafeAreaEdges(presentationStyle);
    const taskListProject = selectedProject && isArchivedProject && selectedProject.status !== 'archived'
        ? { ...selectedProject, status: 'archived' as const }
        : selectedProject;
    const taskListOptions = getProjectDetailTaskListOptions(taskListProject, showCompletedTasks);
    const canManageProjectSections = !isArchivedProject;


    const projectReorderOwnsScroll = projectTaskReorderMode;
    const showCompletedLabel = showCompletedTasks
        ? tFallback(t, 'common.hideCompleted', 'Hide completed')
        : tFallback(t, 'common.showCompleted', 'Show completed');
    const sequentialScopeLabel = tFallback(t, 'projects.sequentialScope', 'Sequential Scope');
    const sequentialAcrossSectionsLabel = tFallback(t, 'projects.sequentialAcrossSections', 'Across sections');
    const sequentialWithinSectionsLabel = tFallback(t, 'projects.sequentialWithinSections', 'Within sections');
    const sequentialScopeHelpLabel = tFallback(t, 'projects.sequentialScopeHelpLabel', 'Sequential scope help');
    const sequentialScopeHelpText = tFallback(
        t,
        'projects.sequentialScopeHelpText',
        'Across sections surfaces one available action for the whole project. Within sections surfaces one available action per section.'
    );
    const projectTypeHelpLabel = tFallback(t, 'projects.projectTypeHelpLabel', 'Project type help');
    const projectTypeHelpText = tFallback(
        t,
        'projects.projectTypeHelpText',
        'Sequential projects surface one available action at a time. Parallel projects can surface multiple independent Next tasks.'
    ) + `\n\n${tFallback(t, 'projects.perSectionTooltip', 'Per section: each section is Parallel or Sequential, chosen from its menu.')}`;
    const sequenceCueLabels = React.useMemo<Record<ProjectSequenceTaskCue, string>>(
        () => ({
            available: tFallback(t, 'projects.availableNextAction', 'Available next action'),
            later: tFallback(t, 'projects.laterInSequence', 'Later in sequence'),
        }),
        [t]
    );
    const resolvedSequentialScope = selectedProject?.sequentialScope === 'section' ? 'section' : 'project';
    const projectTaskSequenceCues = React.useMemo<Map<string, ProjectSequenceTaskCue>>(() => {
        if (!selectedProject || projectTaskSortBy !== 'default') return new Map();
        return getSequentialProjectTaskCues(selectedProject, selectedProjectTasks ?? [], selectedProjectSections);
    }, [projectTaskSortBy, selectedProject, selectedProjectSections, selectedProjectTasks]);
    const getTaskSequenceCue = React.useCallback(
        (task: Task) => projectTaskSequenceCues.get(task.id),
        [projectTaskSequenceCues]
    );
    const showProjectTypeHelp = React.useCallback(() => {
        Alert.alert(projectTypeHelpLabel, projectTypeHelpText);
    }, [projectTypeHelpLabel, projectTypeHelpText]);
    const showSequentialScopeHelp = React.useCallback(() => {
        Alert.alert(sequentialScopeHelpLabel, sequentialScopeHelpText);
    }, [sequentialScopeHelpLabel, sequentialScopeHelpText]);
    const sortLabel = tFallback(t, 'sort.label', 'Sort');
    const projectSectionsLabel = tFallback(t, 'projects.sectionsLabel', 'Sections');
    const addProjectTaskLabel = tFallback(t, 'nav.addTask', 'Add task');
    const projectOrderLabel = tFallback(t, 'projects.reorderTasks', 'Order');
    const moreOptionsLabel = tFallback(t, 'taskEdit.moreOptions', 'More options');
    const closeLabel = tFallback(t, 'common.close', 'Close');
    const hasProjectTaskOrderTargets = Boolean(
        selectedProjectSections.length > 1
        || (selectedProjectTasks ?? []).some((task) => (
            !task.deletedAt && (taskListOptions.includeDone || !isTaskFinished(task))
        ))
    );
    const openProjectQuickAdd = React.useCallback((sectionId?: string) => {
        const current = getMutableSelectedProject();
        if (!current || !taskListOptions.allowAdd) return;
        if (sectionId === undefined) onOpenQuickAdd(current);
        else onOpenQuickAdd(current, sectionId);
    }, [getMutableSelectedProject, onOpenQuickAdd, taskListOptions.allowAdd]);
    const openProjectTaskFilters = React.useCallback(() => {
        setProjectTaskFilterOpenSignal((value) => value + 1);
    }, []);
    const finishPendingProjectTaskFilterOpen = React.useCallback(() => {
        if (!projectFilterOpenPending) return;
        setProjectFilterOpenPending(false);
        openProjectTaskFilters();
    }, [openProjectTaskFilters, projectFilterOpenPending]);
    React.useEffect(() => {
        if (Platform.OS !== 'ios' && projectFilterOpenPending && !projectViewOptionsVisible) {
            finishPendingProjectTaskFilterOpen();
        }
    }, [finishPendingProjectTaskFilterOpen, projectFilterOpenPending, projectViewOptionsVisible]);
    const openProjectTaskFiltersFromOptions = React.useCallback(() => {
        setProjectFilterOpenPending(true);
        setProjectViewOptionsVisible(false);
    }, []);
    const handleProjectFilterStateChange = React.useCallback(
        ({ activeCount }: { activeCount: number; hasActive: boolean }) => {
            setProjectTaskFilterActiveCount(activeCount);
        },
        []
    );
    const handleProjectBulkBarPropsChange = React.useCallback((props: TaskListBulkBarProps | null) => {
        if (isArchivedProjectRef.current && props) {
            projectTaskBulkBarPropsRef.current = null;
            setProjectTaskBulkBarProps(null);
            return;
        }
        const hadBulkBar = projectTaskBulkBarPropsRef.current !== null;
        const hasBulkBar = props !== null;
        if (hadBulkBar !== hasBulkBar && projectDetailScrollOffsetRef.current > 0) {
            pendingProjectDetailScrollRestoreRef.current = projectDetailScrollOffsetRef.current;
        }
        projectTaskBulkBarPropsRef.current = props;
        setProjectTaskBulkBarProps(props);
    }, []);

    const handleRequestClose = React.useCallback(() => {
        const bulkBar = projectTaskBulkBarPropsRef.current;
        if (bulkBar) {
            bulkBar.onExitSelectionMode();
            return;
        }
        onClose();
    }, [onClose]);
    const handleProjectListScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        projectDetailScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    }, []);
    const openProjectTaskSort = React.useCallback(() => {
        if (!getMutableSelectedProject()) return;
        setProjectSortModalVisible(true);
    }, [getMutableSelectedProject]);
    const handleProjectTaskSortSelect = React.useCallback((option: TaskSortBy) => {
        setProjectSortModalVisible(false);
        if (!getMutableSelectedProject()) return;
        onTaskSortByChange(option);
    }, [getMutableSelectedProject, onTaskSortByChange]);
    const toggleProjectTaskReorderMode = React.useCallback(() => {
        if (!getMutableSelectedProject()) return;
        setProjectTaskReorderMode((value) => !value);
    }, [getMutableSelectedProject]);
    const handleProjectTaskReorderModeChange = React.useCallback((value: boolean) => {
        if (value && !getMutableSelectedProject()) return;
        setProjectTaskReorderMode(value);
    }, [getMutableSelectedProject]);
    const filterButtonLabel = tFallback(t, 'filters.label', 'Filters');
    const doneButtonLabel = tFallback(t, 'common.done', 'Done');
    const projectTypeLabel = tFallback(t, 'projects.projectTypeLabel', 'Type');
    const projectActionsLabel = tFallback(t, 'projects.actionsLabel', 'Actions');
    const projectActionsHelpText = tFallback(
        t,
        'projects.archiveHelp',
        'Completing a project also completes its open tasks and moves it to Completed. You can reactivate it later.'
    );
    const projectDisplayStatus = isArchivedProject ? 'archived' : selectedProject?.status;
    const projectDetails = selectedProject ? getProjectDetailsPresentation(selectedProject, {
        isArchivedProject, areaName, sections: selectedProjectSections, t,
    }) : null;
    const projectStatusLabel = projectDetails?.statusLabel ?? '';
    const projectDetailsSummary = projectDetails?.summary ?? '';
    const sortIsActive = projectTaskSortBy !== 'default';
    const projectViewOptionsActive = sortIsActive || showCompletedTasks || projectTaskReorderMode;
    const projectTaskPinnedToolbar = selectedProject ? (
        <View style={[styles.projectTaskPinnedToolbar, { backgroundColor: tc.cardBg, borderBottomColor: tc.border }]}>
            {projectTaskFilterActiveCount > 0 ? (
                <TouchableOpacity
                    accessibilityLabel={`${filterButtonLabel} · ${projectTaskFilterActiveCount}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: true }}
                    onPress={openProjectTaskFilters}
                    hitSlop={8}
                    style={[
                        styles.projectTaskPinnedControl,
                        styles.projectTaskPinnedFilterControl,
                        { backgroundColor: `${tc.tint}20`, borderColor: tc.tint },
                    ]}
                    testID="project-task-filter-button"
                >
                    <Ionicons name="filter-outline" size={18} color={tc.tint} />
                    <Text style={[styles.projectTaskPinnedFilterText, { color: tc.tint }]}>
                        {filterButtonLabel} · {projectTaskFilterActiveCount}
                    </Text>
                </TouchableOpacity>
            ) : null}
            <TouchableOpacity
                accessibilityLabel={moreOptionsLabel}
                accessibilityRole="button"
                accessibilityState={{ expanded: projectViewOptionsVisible, selected: projectViewOptionsActive }}
                onPress={() => setProjectViewOptionsVisible(true)}
                hitSlop={8}
                style={[
                    styles.projectTaskPinnedControl,
                    {
                        backgroundColor: projectViewOptionsActive ? `${tc.tint}20` : tc.filterBg,
                        borderColor: projectViewOptionsActive ? tc.tint : tc.border,
                    },
                ]}
                testID="project-task-view-options-button"
            >
                <View style={styles.projectTaskPinnedControlIcon}>
                    <Ionicons
                        name="ellipsis-horizontal"
                        size={20}
                        color={projectViewOptionsActive ? tc.tint : tc.secondaryText}
                    />
                </View>
            </TouchableOpacity>
            <View style={styles.projectTaskPinnedSpacer} />
            {taskListOptions.allowAdd ? (
                <TouchableOpacity
                    accessibilityLabel={addProjectTaskLabel}
                    accessibilityRole="button"
                    onPress={() => openProjectQuickAdd()}
                    hitSlop={8}
                    style={[
                        styles.projectTaskPinnedAddButton,
                        { backgroundColor: filledButton.backgroundColor, borderColor: filledButton.backgroundColor },
                    ]}
                    testID="project-add-task-button"
                >
                    <Ionicons name="add" size={24} color={filledButton.textColor ?? tc.onTint} />
                </TouchableOpacity>
            ) : null}
        </View>
    ) : null;
    const projectTaskSelectionBulkBar = !isArchivedProject && projectTaskBulkBarProps ? (
        <View testID="project-task-selection-bulk-bar">
            <TaskListBulkBar {...projectTaskBulkBarProps} />
        </View>
    ) : null;
    const setSelectedProjectSequentialScope = (sequentialScope: Project['sequentialScope']) => {
        updateMutableSelectedProject({ sequentialScope });
    };
    const setSelectedProjectFlowMode = (mode: ProjectFlowMode) => {
        const current = getMutableSelectedProject();
        if (!current) return;
        const plan = planProjectFlowModeChange(current, useTaskStore.getState()._allSections ?? [], mode);
        if (!plan) return;
        void setProjectFlowMode(current.id, mode);
        onProjectChange({ ...current, ...plan.project });
    };
    const selectedProjectFlowMode = selectedProject ? getProjectFlowMode(selectedProject) : 'parallel';
    const handleSetProjectStatus = (status: Project['status']) => {
        const current = liveSelectedProjectStatus === 'archived'
            ? liveSelectedProject
            : selectedProjectRef.current;
        if (!current) return;
        if (current.status === 'archived' || isArchivedProjectRef.current) {
            if (status !== 'active') return;
            updateProject(current.id, { status: 'active' });
            onProjectChange({ ...current, status: 'active', cancelledAt: undefined });
        } else {
            updateMutableSelectedProject({ status });
        }
        setShowStatusMenu(false);
    };


    const handleArchiveSelectedProject = async () => {
        const current = getMutableSelectedProject();
        if (!current) return;
        try {
            const result = await updateProject(current.id, { status: 'archived' }, 'complete');
            if (!result.success) throw new Error(result.error);
            if (selectedProjectRef.current?.id === current.id) {
                const saved = useTaskStore.getState()._allProjects?.find((project) => project.id === current.id);
                onProjectChange(saved?.status === 'archived' ? saved : { ...selectedProjectRef.current, status: 'archived' });
            }
        } catch {
            Alert.alert(t('common.error'), t('projects.archiveFailed'));
        }
    };
    const handleCancelSelectedProject = () => {
        const current = getMutableSelectedProject();
        if (!current) return;
        const projectId = current.id;
        Alert.alert(
            tFallback(t, 'projects.cancelConfirmTitle', 'Cancel project?'),
            tFallback(
                t,
                'projects.cancelConfirmBody',
                'Cancel this project and its unfinished tasks? Completed work and project history will be kept.',
            ),
            [
                { text: tFallback(t, 'common.cancel', 'Cancel'), style: 'cancel' },
                {
                    text: tFallback(t, 'projects.cancel', 'Cancel project'),
                    style: 'destructive',
                    onPress: () => {
                        void cancelProject(projectId)
                            .then((result) => {
                                if (result.success) {
                                    const stored = useTaskStore.getState()._allProjects?.find((project) => project.id === projectId);
                                    if (stored) onProjectChange(stored);
                                    return;
                                }
                                Alert.alert(
                                    tFallback(t, 'common.error', 'Error'),
                                    result.error || tFallback(t, 'projects.cancelFailed', 'Failed to cancel project'),
                                );
                            })
                            .catch(() => {
                                Alert.alert(
                                    tFallback(t, 'common.error', 'Error'),
                                    tFallback(t, 'projects.cancelFailed', 'Failed to cancel project'),
                                );
                            });
                    },
                },
            ],
        );
    };
    const openAreaPicker = () => {
        if (!getMutableSelectedProject()) return;
        setShowStatusMenu(false);
        onOpenAreaPicker();
    };
    const openTagPicker = () => {
        if (!getMutableSelectedProject()) return;
        setShowStatusMenu(false);
        onOpenTagPicker();
    };

    const restoreProjectDetailScrollOffset = React.useCallback((offsetY: number) => {
        if (!Number.isFinite(offsetY) || offsetY <= 0) return;
        const scrollToOffset = () => {
            projectDetailListRef.current?.scrollToOffset({ offset: offsetY, animated: false });
        };
        scrollToOffset();
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(scrollToOffset);
        }


        let attempts = 0;
        const retry = () => {
            if (projectDetailScrollOffsetRef.current >= offsetY - 1) return;
            scrollToOffset();
            attempts += 1;
            if (attempts < 5) setTimeout(retry, 250);
        };
        setTimeout(retry, 250);
    }, []);


    const prevProjectReorderOwnsScrollRef = React.useRef(projectReorderOwnsScroll);
    React.useLayoutEffect(() => {
        const wasReordering = prevProjectReorderOwnsScrollRef.current;
        prevProjectReorderOwnsScrollRef.current = projectReorderOwnsScroll;
        if (wasReordering && !projectReorderOwnsScroll) {
            projectDetailScrollOffsetRef.current = 0;
        }
    }, [projectReorderOwnsScroll]);

    React.useLayoutEffect(() => {
        const offsetY = pendingProjectDetailScrollRestoreRef.current;
        if (offsetY === null) return;
        pendingProjectDetailScrollRestoreRef.current = null;
        if (projectReorderOwnsScroll) return;
        restoreProjectDetailScrollOffset(offsetY);
    }, [projectReorderOwnsScroll, projectTaskBulkBarProps, restoreProjectDetailScrollOffset]);

    const resetProjectDetailScroll = React.useCallback(() => {
        projectDetailScrollOffsetRef.current = 0;
        pendingProjectDetailScrollRestoreRef.current = null;
        projectDetailListRef.current?.scrollToOffset({ offset: 0, animated: false });
    }, []);

    React.useEffect(() => {
        resetProjectDetailScroll();
    }, [resetProjectDetailScroll, selectedProject?.id]);


    React.useEffect(() => {
        setProjectTaskReorderMode(false);
        setSectionManagerVisible(false);
        setProjectViewOptionsVisible(false);
        setProjectActionsVisible(false);
        setShowProjectMeta(false);
        setShowStatusMenu(false);
        setShowDueDatePicker(false);
        setShowReviewPicker(false);
    }, [overlayVisible, selectedProject?.id]);

    React.useEffect(() => {
        if (!isArchivedProject) return;
        setProjectTaskReorderMode(false);
        setProjectSortModalVisible(false);
        setProjectViewOptionsVisible(false);
        setShowStatusMenu(false);
        setShowDueDatePicker(false);
        setShowReviewPicker(false);
        setNotesFullscreen(false);
        setShowNotesPreview(true);
        setLinkModalVisible(false);
        setLinkInput('');
    }, [isArchivedProject, setLinkInput, setLinkModalVisible, setNotesFullscreen, setShowNotesPreview]);

    React.useEffect(() => {
        if (!isArchivedProject || !liveSelectedProject) return;
        if (selectedProjectRef.current?.status === 'archived') return;
        onProjectChange(liveSelectedProject);
    }, [isArchivedProject, liveSelectedProject, onProjectChange]);

    React.useEffect(() => {
        if (Platform.OS !== 'android') return;
        if (typeof Keyboard?.addListener !== 'function') return;
        const updateKeyboardInset = (event: { endCoordinates?: { screenY?: number; height?: number } }) => {
            setProjectDetailKeyboardBottomInset(getAndroidKeyboardFrame(event).inset);
        };
        const resetKeyboardInset = () => {
            setProjectDetailKeyboardBottomInset(0);
        };
        const showListener = Keyboard.addListener('keyboardDidShow', updateKeyboardInset);
        const changeListener = Keyboard.addListener('keyboardDidChangeFrame', updateKeyboardInset);
        const hideListener = Keyboard.addListener('keyboardDidHide', resetKeyboardInset);
        return () => {
            showListener.remove();
            changeListener.remove();
            hideListener.remove();
        };
    }, []);


    const projectDetailListHeader = selectedProject ? (
        <>
            {onGettingStartedAction && isGettingStartedProject(selectedProject, selectedProjectTasks ?? []) && (
                <GettingStartedActions onAction={onGettingStartedAction} />
            )}
                                <TouchableOpacity
                                    style={[styles.detailsToggle, { backgroundColor: tc.cardBg, borderColor: tc.border }]}
                                    onPress={() => setShowProjectMeta((prev) => !prev)}
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: showProjectMeta }}
                                    testID="project-details-toggle"
                                >
                                    <View style={styles.detailsToggleHeading}>
                                        <Ionicons
                                            name={showProjectMeta ? 'chevron-down' : 'chevron-forward'}
                                            size={16}
                                            color={tc.secondaryText}
                                        />
                                        <Text style={[styles.detailsToggleText, { color: tc.text }]}>
                                            {t('taskEdit.details')}
                                        </Text>
                                    </View>
                                    {!showProjectMeta ? (
                                        <Text
                                            style={[styles.detailsSummaryText, { color: tc.secondaryText }]}
                                            numberOfLines={1}
                                            testID="project-details-summary"
                                        >
                                            {projectDetailsSummary}
                                        </Text>
                                    ) : null}
                                </TouchableOpacity>

                                {showProjectMeta && (
                                    <>
                                        <ProjectCalendarReference key={selectedProject.id} project={selectedProject} readOnly={isArchivedProject} t={t} />
                                        <View style={[styles.reviewContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.reviewLabelRow}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{t('projects.statusLabel')}</Text>
                                                <TouchableOpacity
                                                    onPress={() => setShowStatusMenu((prev) => !prev)}
                                                    disabled={isArchivedProject}
                                                    accessibilityRole="button"
                                                    accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                    accessibilityState={{ disabled: isArchivedProject, expanded: showStatusMenu }}
                                                    style={[
                                                        styles.statusPicker,
                                                        {
                                                            backgroundColor: statusPalette[projectDisplayStatus ?? 'archived']?.bg ?? tc.filterBg,
                                                            borderColor: statusPalette[projectDisplayStatus ?? 'archived']?.border ?? tc.border,
                                                        },
                                                    ]}
                                                    testID="project-status-picker"
                                                >
                                                    <Text style={[styles.statusPickerText, { color: statusPalette[projectDisplayStatus ?? 'archived']?.text ?? tc.text }]}>
                                                        {projectStatusLabel}
                                                    </Text>
                                                    <Text style={[styles.statusPickerText, { color: statusPalette[projectDisplayStatus ?? 'archived']?.text ?? tc.text }]}>▾</Text>
                                                </TouchableOpacity>
                                            </View>
                                            {showStatusMenu && (
                                                <View style={[styles.statusMenu, { backgroundColor: tc.inputBg, borderColor: tc.border, marginHorizontal: 0, marginTop: 8, marginBottom: 0 }]}>
                                                    {(['active', 'waiting', 'someday'] as const).map((status) => {
                                                        const isActive = selectedProject.status === status;
                                                        const palette = statusPalette[status];
                                                        return (
                                                            <TouchableOpacity
                                                                key={status}
                                                                onPress={() => handleSetProjectStatus(status)}
                                                                style={[styles.statusMenuItem, isActive && { backgroundColor: tc.filterBg }]}
                                                                testID={`project-status-menu-item-${status}`}
                                                            >
                                                                <View style={[styles.statusDot, { backgroundColor: palette?.border ?? tc.border }]} />
                                                                <Text style={[styles.statusMenuText, { color: palette?.text ?? tc.text }]}>
                                                                    {status === 'active'
                                                                        ? t('status.active')
                                                                        : status === 'waiting'
                                                                            ? t('status.waiting')
                                                                            : t('status.someday')}
                                                                </Text>
                                                            </TouchableOpacity>
                                                        );
                                                    })}
                                                </View>
                                            )}

                                            <View style={[styles.reviewLabelRow, styles.projectSettingsRowSpacing]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{projectTypeLabel}</Text>
                                                <TouchableOpacity
                                                    accessibilityLabel={projectTypeHelpLabel}
                                                    accessibilityRole="button"
                                                    onPress={showProjectTypeHelp}
                                                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                                    style={[
                                                        styles.projectTypeHelpButton,
                                                        { backgroundColor: tc.filterBg, borderColor: tc.border },
                                                    ]}
                                                >
                                                    <Ionicons name="help-circle-outline" size={17} color={tc.secondaryText} />
                                                </TouchableOpacity>
                                            </View>
                                            <View style={styles.sequentialScopeOptions} testID="project-flow-mode-options">
                                                {(['parallel', 'sequential', 'perSection'] as const).map((mode) => {
                                                    const selected = selectedProjectFlowMode === mode;
                                                    return (
                                                        <TouchableOpacity
                                                            key={mode}
                                                            accessibilityRole="button"
                                                            onPress={() => setSelectedProjectFlowMode(mode)}
                                                            disabled={isArchivedProject}
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ selected, disabled: isArchivedProject }}
                                                            style={[
                                                                styles.sequentialScopeButton,
                                                                {
                                                                    backgroundColor: selected ? tc.tint : tc.inputBg,
                                                                    borderColor: selected ? tc.tint : tc.border,
                                                                },
                                                            ]}
                                                            testID={`project-flow-mode-${mode}`}
                                                        >
                                                            <Text style={[styles.sequentialScopeText, { color: selected ? tc.onTint : tc.text }]}>
                                                                {mode === 'sequential'
                                                                    ? tFallback(t, 'projects.sequential', 'Sequential')
                                                                    : mode === 'perSection'
                                                                        ? tFallback(t, 'projects.perSection', 'Per section')
                                                                        : tFallback(t, 'projects.parallel', 'Parallel')}
                                                            </Text>
                                                        </TouchableOpacity>
                                                    );
                                                })}
                                            </View>
                                        </View>

                                        {selectedProject.isSequential && (
                                            <View style={[styles.reviewContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                                <View style={styles.reviewLabelRow}>
                                                    <Text style={[styles.reviewLabel, { color: tc.text }]}>{sequentialScopeLabel}</Text>
                                                    <TouchableOpacity
                                                        accessibilityLabel={sequentialScopeHelpLabel}
                                                        accessibilityRole="button"
                                                        onPress={showSequentialScopeHelp}
                                                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                                        style={[
                                                            styles.projectTypeHelpButton,
                                                            { backgroundColor: tc.filterBg, borderColor: tc.border },
                                                        ]}
                                                    >
                                                        <Ionicons name="help-circle-outline" size={17} color={tc.secondaryText} />
                                                    </TouchableOpacity>
                                                </View>
                                                <View style={styles.sequentialScopeOptions}>
                                                    {(['project', 'section'] as const).map((scope) => {
                                                        const selected = resolvedSequentialScope === scope;
                                                        return (
                                                            <TouchableOpacity
                                                                key={scope}
                                                                accessibilityRole="button"
                                                                onPress={() => setSelectedProjectSequentialScope(scope)}
                                                                disabled={isArchivedProject}
                                                                accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                                accessibilityState={{ selected, disabled: isArchivedProject }}
                                                                style={[
                                                                    styles.sequentialScopeButton,
                                                                    {
                                                                        backgroundColor: selected ? tc.tint : tc.inputBg,
                                                                        borderColor: selected ? tc.tint : tc.border,
                                                                    },
                                                                ]}
                                                            >
                                                                <Text
                                                                    style={[
                                                                        styles.sequentialScopeText,
                                                                        { color: selected ? tc.onTint : tc.text },
                                                                    ]}
                                                                >
                                                                    {scope === 'section'
                                                                        ? sequentialWithinSectionsLabel
                                                                        : sequentialAcrossSectionsLabel}
                                                                </Text>
                                                            </TouchableOpacity>
                                                        );
                                                    })}
                                                </View>
                                            </View>
                                        )}

                                        <View style={[styles.reviewContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.reviewLabelRow}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{projectSectionsLabel}</Text>
                                                {(canManageProjectSections || selectedProjectSections.length > 0) ? (
                                                    <TouchableOpacity
                                                        accessibilityRole="button"
                                                        accessibilityLabel={selectedProjectSections.length > 0
                                                            ? tFallback(t, 'settings.manage', 'Manage')
                                                            : tFallback(t, 'projects.addSection', 'Add Section')}
                                                        onPress={() => setSectionManagerVisible(true)}
                                                        style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                        testID="project-sections-button"
                                                    >
                                                        <Text style={[styles.smallButtonText, { color: tc.tint }]}>
                                                            {selectedProjectSections.length > 0
                                                                ? tFallback(t, 'settings.manage', 'Manage')
                                                                : tFallback(t, 'projects.addSection', 'Add Section')}
                                                        </Text>
                                                    </TouchableOpacity>
                                                ) : null}
                                            </View>
                                            {selectedProjectSections.length > 0 ? (
                                                <View style={styles.projectSectionPillRow}>
                                                    {selectedProjectSections.map((section) => (
                                                        <View
                                                            key={section.id}
                                                            style={[styles.projectSectionPill, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                        >
                                                            <Text style={[styles.projectSectionPillText, { color: tc.text }]} numberOfLines={1}>
                                                                {section.title}
                                                            </Text>
                                                        </View>
                                                    ))}
                                                </View>
                                            ) : null}
                                        </View>

                                        <View style={[styles.reviewContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.projectMetadataRow}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{tFallback(t, 'projects.color', 'Project color')}</Text>
                                                <View style={{ flex: 1, alignItems: 'flex-end', gap: 8 }}>
                                                    <TouchableOpacity disabled={isArchivedProject || colorSaving} accessibilityRole="button"
                                                        accessibilityLabel={tFallback(t, 'projects.useAreaColor', 'Use Area color')}
                                                        accessibilityState={{ selected: !liveSelectedProject?.colorOverride, disabled: isArchivedProject || colorSaving }}
                                                        onPress={() => { void saveProjectColor(null); }} style={{ minHeight: 44, justifyContent: 'center' }}>
                                                        <Text style={{ color: tc.tint }}>{!liveSelectedProject?.colorOverride ? '✓ ' : ''}{tFallback(t, 'projects.useAreaColor', 'Use Area color')}</Text>
                                                    </TouchableOpacity>
                                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 4 }}>
                                                        {[DEFAULT_PROJECT_COLOR, ...AREA_PRESET_COLORS].map((color) => <TouchableOpacity key={color}
                                                            disabled={isArchivedProject || colorSaving} accessibilityRole="button"
                                                            accessibilityLabel={`${tFallback(t, 'projects.color', 'Project color')}: ${color}`}
                                                            accessibilityState={{ selected: liveSelectedProject?.colorOverride === color, disabled: isArchivedProject || colorSaving }}
                                                            onPress={() => { void saveProjectColor(color); }} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
                                                            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: color, borderWidth: liveSelectedProject?.colorOverride === color ? 3 : 1, borderColor: liveSelectedProject?.colorOverride === color ? tc.text : tc.border }} />
                                                            {liveSelectedProject?.colorOverride === color && <Text style={{ color: tc.text }}>✓</Text>}
                                                        </TouchableOpacity>)}
                                                    </View>
                                                    {colorError && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('common.retry')} onPress={() => { void saveProjectColor(colorIntent); }} disabled={colorSaving}>
                                                        <Text accessibilityRole="alert" style={{ color: tc.danger }}>{tFallback(t, 'projects.colorSaveFailed', 'Color could not be saved.')} {t('common.retry')}</Text>
                                                    </TouchableOpacity>}
                                                </View>
                                            </View>
                                            <View style={[styles.projectMetadataRow, styles.projectMetadataRowDivider, { borderTopColor: tc.border }]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{t('projects.areaLabel')}</Text>
                                                <TouchableOpacity
                                                    style={[styles.projectMetadataValueButton, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                    onPress={openAreaPicker}
                                                    disabled={isArchivedProject}
                                                    accessibilityRole="button"
                                                    accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                    accessibilityState={{ disabled: isArchivedProject }}
                                                    testID="project-area-picker"
                                                >
                                                    <Text style={[styles.projectMetadataValueText, { color: tc.text }]} numberOfLines={1}>
                                                        {areaName}
                                                    </Text>
                                                </TouchableOpacity>
                                            </View>
                                            <View style={[styles.projectMetadataRow, styles.projectMetadataRowDivider, { borderTopColor: tc.border }]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{t('taskEdit.tagsLabel')}</Text>
                                                <TouchableOpacity
                                                    style={[styles.projectMetadataValueButton, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                    onPress={openTagPicker}
                                                    disabled={isArchivedProject}
                                                    accessibilityRole="button"
                                                    accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                    accessibilityState={{ disabled: isArchivedProject }}
                                                    testID="project-tag-picker"
                                                >
                                                    <Text style={[styles.projectMetadataValueText, { color: tc.text }]} numberOfLines={1}>
                                                        {selectedProject.tagIds?.length ? selectedProject.tagIds.join(', ') : t('common.none')}
                                                    </Text>
                                                </TouchableOpacity>
                                            </View>
                                        </View>

                                        <View style={[styles.notesContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.notesHeaderRow}>
                                                <TouchableOpacity
                                                    style={[styles.notesHeader, { flex: 1 }]}
                                                    onPress={() => {
                                                        setNotesExpanded(!notesExpanded);
                                                        if (notesExpanded) setShowNotesPreview(false);
                                                    }}
                                                >
                                                    <Text style={[styles.notesTitle, { color: tc.text }]}>
                                                        {notesExpanded ? '▾' : '▸'} {t('project.notes')}
                                                    </Text>
                                                </TouchableOpacity>
                                                {notesExpanded && (
                                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                                        <TouchableOpacity
                                                            onPress={() => setShowNotesPreview((value) => !value)}
                                                            disabled={isArchivedProject}
                                                            accessibilityRole="button"
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ disabled: isArchivedProject }}
                                                            style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                        >
                                                            <Text style={[styles.smallButtonText, { color: tc.tint }]}>
                                                                {showNotesPreview ? t('markdown.edit') : t('markdown.preview')}
                                                            </Text>
                                                        </TouchableOpacity>
                                                        <TouchableOpacity
                                                            onPress={() => setNotesFullscreen(true)}
                                                            accessibilityRole="button"
                                                            accessibilityLabel={t('markdown.expand')}
                                                            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                                            disabled={isArchivedProject}
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ disabled: isArchivedProject }}
                                                        >
                                                            <Ionicons name="expand-outline" size={20} color={tc.tint} />
                                                        </TouchableOpacity>
                                                    </View>
                                                )}
                                            </View>
                                            {notesExpanded && (
                                                (showNotesPreview || isArchivedProject) ? (
                                                    <View style={[styles.markdownPreview, { borderColor: tc.border, backgroundColor: tc.filterBg }]}>
                                                        <MarkdownText markdown={selectedProjectNotes} tc={tc} direction={selectedProjectNotesDirection} />
                                                    </View>
                                                ) : (
                                                    <>
                                                        <MarkdownFormatToolbar
                                                            selection={selectedProjectNotesSelection}
                                                            onSelectionChange={handleSelectedProjectNotesSelectionChange}
                                                            inputRef={selectedProjectNotesInputRef}
                                                            t={t}
                                                            tc={tc}
                                                            visible={isSelectedProjectNotesFocused}
                                                            canUndo={selectedProjectNotesUndoDepth > 0}
                                                            onUndo={handleSelectedProjectNotesUndo}
                                                            onApplyAction={handleSelectedProjectNotesApplyAction}
                                                        />
                                                        <MarkdownReferenceAutocomplete
                                                            value={selectedProjectNotes}
                                                            selection={selectedProjectNotesSelection}
                                                            inputRef={selectedProjectNotesInputRef}
                                                            visible={isSelectedProjectNotesFocused}
                                                            onApplyResult={handleSelectedProjectNotesApplyAutocomplete}
                                                            t={t}
                                                            tc={tc}
                                                        />
                                                        <TextInput
                                                            ref={selectedProjectNotesInputRef}
                                                            style={[
                                                                styles.notesInput,
                                                                selectedProjectNotesTextDirectionStyle,
                                                                { color: tc.text, backgroundColor: tc.inputBg, borderColor: tc.border },
                                                            ]}
                                                            multiline
                                                            placeholder={t('projects.notesPlaceholder')}
                                                            placeholderTextColor={tc.secondaryText}
                                                            value={selectedProjectNotes}
                                                            onFocus={() => setIsSelectedProjectNotesFocused(true)}
                                                            onBlur={() => {
                                                                setIsSelectedProjectNotesFocused(false);
                                                                commitSelectedProjectNotes();
                                                            }}
                                                            onChangeText={handleSelectedProjectNotesChange}
                                                            onSelectionChange={(event) => {
                                                                handleSelectedProjectNotesSelectionChange(event.nativeEvent.selection);
                                                            }}
                                                            selection={selectedProjectNotesSelection}
                                                            onEndEditing={commitSelectedProjectNotes}
                                                        />
                                                    </>
                                                )
                                            )}
                                        </View>

                                        <View style={[styles.attachmentsContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.attachmentsHeader}>
                                                <Text style={[styles.attachmentsTitle, { color: tc.text }]}>{t('attachments.title')}</Text>
                                                <View style={styles.attachmentsActions}>
                                                    <TouchableOpacity
                                                        onPress={addProjectFileAttachment}
                                                        disabled={isArchivedProject}
                                                        accessibilityRole="button"
                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                        style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                    >
                                                        <Text style={[styles.smallButtonText, { color: tc.tint }]}>{t('attachments.addFile')}</Text>
                                                    </TouchableOpacity>
                                                    <TouchableOpacity
                                                        onPress={() => {
                                                            if (isArchivedProject) return;
                                                            setLinkModalVisible(true);
                                                            setLinkInput('');
                                                        }}
                                                        disabled={isArchivedProject}
                                                        accessibilityRole="button"
                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                        style={[styles.smallButton, { borderColor: tc.border, backgroundColor: tc.cardBg }]}
                                                    >
                                                        <Text style={[styles.smallButtonText, { color: tc.tint }]}>{t('attachments.addLink')}</Text>
                                                    </TouchableOpacity>
                                                </View>
                                            </View>
                                            {((selectedProject.attachments || []) as Attachment[]).filter((attachment) => !attachment.deletedAt).length > 0 ? (
                                                <View style={[styles.attachmentsList, { borderColor: tc.border, backgroundColor: tc.cardBg }]}>
                                                    {((selectedProject.attachments || []) as Attachment[])
                                                        .filter((attachment) => !attachment.deletedAt)
                                                        .map((attachment) => {
                                                            const isMissing = attachment.kind === 'file'
                                                                && (!attachment.uri || attachment.localStatus === 'missing');
                                                            const canDownload = isMissing && Boolean(attachment.cloudKey) && !isAttachmentKeptWithoutFile(attachment);
                                                            const isDownloading = attachment.localStatus === 'downloading';
                                                            return (
                                                                <View key={attachment.id} style={[styles.attachmentRow, { borderBottomColor: tc.border }]}>
                                                                    <TouchableOpacity
                                                                        style={styles.attachmentTitleWrap}
                                                                        onPress={() => openAttachment(attachment)}
                                                                        disabled={isDownloading}
                                                                    >
                                                                        <Text style={[styles.attachmentTitle, { color: tc.tint }]} numberOfLines={1}>
                                                                            {getAttachmentDisplayTitle(attachment)}
                                                                        </Text>
                                                                        <AttachmentProgressIndicator attachmentId={attachment.id} />
                                                                    </TouchableOpacity>
                                                                    {isDownloading ? (
                                                                        <Text style={[styles.attachmentStatus, { color: tc.secondaryText }]}>
                                                                            {t('common.loading')}
                                                                        </Text>
                                                                    ) : canDownload ? (
                                                                        <TouchableOpacity onPress={() => downloadAttachment(attachment)}>
                                                                            <Text style={[styles.attachmentDownload, { color: tc.tint }]}>
                                                                                {t('attachments.download')}
                                                                            </Text>
                                                                        </TouchableOpacity>
                                                                    ) : isMissing ? (
                                                                        <Text style={[styles.attachmentStatus, { color: tc.secondaryText }]}>
                                                                            {t('attachments.missing')}
                                                                        </Text>
                                                                    ) : null}
                                                                    <TouchableOpacity
                                                                        onPress={() => {
                                                                            if (!isArchivedProject) removeProjectAttachment(attachment.id);
                                                                        }}
                                                                        disabled={isArchivedProject}
                                                                        accessibilityRole="button"
                                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                                    >
                                                                        <Text style={[styles.attachmentRemove, { color: tc.secondaryText }]}>
                                                                            {t('attachments.remove')}
                                                                        </Text>
                                                                    </TouchableOpacity>
                                                                </View>
                                                            );
                                                        })}
                                                </View>
                                            ) : null}
                                        </View>

                                        <View style={[styles.reviewContainer, { backgroundColor: tc.cardBg, borderColor: tc.border }]}>
                                            <View style={styles.projectMetadataRow}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{tFallback(t, 'taskEdit.startDateLabel', 'Start Date')}</Text>
                                                <View style={styles.projectMetadataControls}>
                                                    <TouchableOpacity
                                                        style={[styles.projectMetadataValueButton, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                        onPress={() => setShowStartDatePicker(true)}
                                                        disabled={isArchivedProject}
                                                        accessibilityRole="button"
                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                        testID="project-start-date-picker"
                                                    >
                                                        <Text style={[styles.projectMetadataValueText, { color: tc.text }]} numberOfLines={1}>
                                                            {formatProjectDate(selectedProject.startDate, t('common.notSet'))}
                                                        </Text>
                                                    </TouchableOpacity>
                                                    {!!selectedProject.startDate ? (
                                                        <TouchableOpacity
                                                            accessibilityRole="button"
                                                            accessibilityLabel={`${t('common.clear')} ${tFallback(t, 'taskEdit.startDateLabel', 'Start Date')}`}
                                                            style={styles.projectMetadataClearButton}
                                                            onPress={() => {
                                                                updateMutableSelectedProject({ startDate: undefined });
                                                            }}
                                                            disabled={isArchivedProject}
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ disabled: isArchivedProject }}
                                                        >
                                                            <Ionicons name="close-circle-outline" size={19} color={tc.secondaryText} />
                                                        </TouchableOpacity>
                                                    ) : null}
                                                </View>
                                            </View>
                                            {showStartDatePicker ? (
                                                <DateTimePicker
                                                    value={safeParseDate(selectedProject.startDate) ?? new Date()}
                                                    mode="date"
                                                    display="default"
                                                    onChange={(_, date) => {
                                                        setShowStartDatePicker(false);
                                                        if (date) {
                                                            updateMutableSelectedProject({ startDate: safeFormatDate(date, 'yyyy-MM-dd') });
                                                        }
                                                    }}
                                                />
                                            ) : null}
                                            <View style={[styles.projectMetadataRow, styles.projectMetadataRowDivider, { borderTopColor: tc.border }]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{tFallback(t, 'taskEdit.dueDateLabel', 'Due Date')}</Text>
                                                <View style={styles.projectMetadataControls}>
                                                    <TouchableOpacity
                                                        style={[styles.projectMetadataValueButton, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                        onPress={() => setShowDueDatePicker(true)}
                                                        disabled={isArchivedProject}
                                                        accessibilityRole="button"
                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                        testID="project-due-date-picker"
                                                    >
                                                        <Text style={[styles.projectMetadataValueText, { color: tc.text }]} numberOfLines={1}>
                                                            {formatProjectDate(selectedProject.dueDate, t('common.notSet'))}
                                                        </Text>
                                                    </TouchableOpacity>
                                                    {!!selectedProject.dueDate ? (
                                                        <TouchableOpacity
                                                            accessibilityRole="button"
                                                            accessibilityLabel={`${t('common.clear')} ${tFallback(t, 'taskEdit.dueDateLabel', 'Due Date')}`}
                                                            style={styles.projectMetadataClearButton}
                                                            onPress={() => {
                                                                updateMutableSelectedProject({ dueDate: undefined });
                                                            }}
                                                            disabled={isArchivedProject}
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ disabled: isArchivedProject }}
                                                        >
                                                            <Ionicons name="close-circle-outline" size={19} color={tc.secondaryText} />
                                                        </TouchableOpacity>
                                                    ) : null}
                                                </View>
                                            </View>
                                            {showDueDatePicker ? (
                                                <DateTimePicker
                                                    value={safeParseDate(selectedProject.dueDate) ?? new Date()}
                                                    mode="date"
                                                    display="default"
                                                    onChange={(_, date) => {
                                                        setShowDueDatePicker(false);
                                                        if (date) {
                                                            updateMutableSelectedProject({ dueDate: safeFormatDate(date, 'yyyy-MM-dd') });
                                                        }
                                                    }}
                                                />
                                            ) : null}
                                            <View style={[styles.projectMetadataRow, styles.projectMetadataRowDivider, { borderTopColor: tc.border }]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text, flexShrink: 1 }]}>
                                                    {t('recurrence.afterCompletion')}
                                                </Text>
                                                <View style={styles.projectMetadataControls}>
                                                    <TextInput
                                                        testID="project-repeat-after-count"
                                                        style={[styles.projectMetadataValueButton, styles.projectMetadataValueText,
                                                            { minWidth: 64, backgroundColor: tc.inputBg, borderColor: tc.border, color: tc.text }]}
                                                        placeholderTextColor={tc.secondaryText}
                                                        placeholder={t('settings.off')}
                                                        value={repeatCount}
                                                        keyboardType="number-pad"
                                                        returnKeyType="done"
                                                        editable={!repeatDisabled}
                                                        accessibilityLabel={t('recurrence.afterCompletion')}
                                                        accessibilityState={{ disabled: repeatDisabled }}
                                                        onChangeText={(count) => {
                                                            setRepeatError(null);
                                                            setRepeatDraft({ count, unit: repeatUnit });
                                                        }}
                                                    />
                                                    <TouchableOpacity
                                                        testID="project-repeat-after-unit"
                                                        accessibilityRole="button"
                                                        accessibilityLabel={t('recurrence.repeatEvery')}
                                                        accessibilityValue={{ text: repeatUnitLabel }}
                                                        accessibilityState={{ disabled: repeatDisabled, expanded: repeatUnitMenuOpen }}
                                                        disabled={repeatDisabled}
                                                        style={[styles.statusPicker, { flexShrink: 1, minHeight: 44, backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                        onPress={() => setRepeatUnitMenuOpen((open) => !open)}
                                                    >
                                                        <Text style={[styles.statusPickerText, { color: tc.text, flexShrink: 1 }]} numberOfLines={1}>{repeatUnitLabel}</Text>
                                                        <Ionicons name="chevron-down" size={14} color={tc.secondaryText} />
                                                    </TouchableOpacity>
                                                </View>
                                            </View>
                                            {repeatUnitMenuOpen && !repeatDisabled && (
                                                <View style={[styles.statusMenu, { backgroundColor: tc.inputBg, borderColor: tc.border, marginHorizontal: 0, marginTop: 8, marginBottom: 0 }]}>
                                                    {PROJECT_REPEAT_UNITS.map((unit) => (
                                                        <TouchableOpacity
                                                            key={unit}
                                                            testID={`project-repeat-after-unit-${unit}`}
                                                            accessibilityRole="radio"
                                                            accessibilityState={{ checked: repeatUnit === unit }}
                                                            style={[styles.statusMenuItem, { minHeight: 44 }, repeatUnit === unit && { backgroundColor: tc.filterBg }]}
                                                            onPress={() => {
                                                                setRepeatError(null);
                                                                setRepeatDraft({ count: repeatCount, unit });
                                                                setRepeatUnitMenuOpen(false);
                                                            }}
                                                        >
                                                            <Text style={[styles.statusMenuText, { color: tc.text }]}>{t(`recurrence.${unit}Unit`)}</Text>
                                                        </TouchableOpacity>
                                                    ))}
                                                </View>
                                            )}
                                            {!isArchivedProject && repeatDirty && (
                                                <TouchableOpacity
                                                    testID="project-repeat-after-save"
                                                    accessibilityRole="button"
                                                    accessibilityState={{ disabled: repeatSaving }}
                                                    disabled={repeatSaving}
                                                    style={[styles.projectMetadataValueButton, {
                                                        alignSelf: 'flex-end', minHeight: 44, marginTop: 4,
                                                        backgroundColor: tc.tint, borderColor: tc.tint, opacity: repeatSaving ? 0.5 : 1,
                                                    }]}
                                                    onPress={() => { void saveProjectRepeat(); }}
                                                >
                                                    <Text style={[styles.projectMetadataValueText, { color: tc.onTint }]}>{t('common.save')}</Text>
                                                </TouchableOpacity>
                                            )}
                                            {repeatError && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: tc.danger }}>{t(repeatError)}</Text>}
                                            <View style={[styles.projectMetadataRow, styles.projectMetadataRowDivider, { borderTopColor: tc.border }]}>
                                                <Text style={[styles.reviewLabel, { color: tc.text }]}>{tFallback(t, 'projects.reviewAt', 'Review Date')}</Text>
                                                <View style={styles.projectMetadataControls}>
                                                    <TouchableOpacity
                                                        style={[styles.projectMetadataValueButton, { backgroundColor: tc.inputBg, borderColor: tc.border }]}
                                                        onPress={() => setShowReviewPicker(true)}
                                                        disabled={isArchivedProject}
                                                        accessibilityRole="button"
                                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                        accessibilityState={{ disabled: isArchivedProject }}
                                                        testID="project-review-date-picker"
                                                    >
                                                        <Text style={[styles.projectMetadataValueText, { color: tc.text }]} numberOfLines={1}>
                                                            {formatProjectDate(selectedProject.reviewAt, t('common.notSet'))}
                                                        </Text>
                                                    </TouchableOpacity>
                                                    {!!selectedProject.reviewAt ? (
                                                        <TouchableOpacity
                                                            accessibilityRole="button"
                                                            accessibilityLabel={`${t('common.clear')} ${tFallback(t, 'projects.reviewAt', 'Review Date')}`}
                                                            style={styles.projectMetadataClearButton}
                                                            onPress={() => {
                                                                updateMutableSelectedProject({ reviewAt: undefined });
                                                            }}
                                                            disabled={isArchivedProject}
                                                            accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                                            accessibilityState={{ disabled: isArchivedProject }}
                                                        >
                                                            <Ionicons name="close-circle-outline" size={19} color={tc.secondaryText} />
                                                        </TouchableOpacity>
                                                    ) : null}
                                                </View>
                                            </View>
                                            {showReviewPicker ? (
                                                <DateTimePicker
                                                    value={safeParseDate(selectedProject.reviewAt) ?? new Date()}
                                                    mode="date"
                                                    display="default"
                                                    onChange={(_, date) => {
                                                        setShowReviewPicker(false);
                                                        if (date) {
                                                            const iso = date.toISOString();
                                                            updateMutableSelectedProject({ reviewAt: iso });
                                                        }
                                                    }}
                                                />
                                            ) : null}
                                        </View>
                                    </>
                                )}
        </>
    ) : null;

    return (
        <Modal
            visible={overlayVisible}
            animationType="slide"
            presentationStyle={presentationStyle}
            transparent={false}
            allowSwipeDismissal
            onRequestClose={handleRequestClose}
            onDismiss={onDismiss}
        >
            {
                                                                                                                  }
            <GestureHandlerRootView style={{ flex: 1 }}>
                <KeyboardAccessoryHost backgroundColor={tc.bg}>
                    <SafeAreaView style={[styles.projectDetailRoot, { backgroundColor: tc.bg }]} edges={safeAreaEdges}>
                        <SandboxWorkspaceCue />
                        {selectedProject ? (
                            <>
                                <View style={modalHeaderStyle}>
                                    <TouchableOpacity
                                        onPress={onClose}
                                        style={styles.backButton}
                                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                        accessibilityRole="button"
                                        accessibilityLabel={tFallback(t, 'common.back', 'Back')}
                                    >
                                        <Ionicons name="chevron-back" size={24} color={tc.tint} />
                                    </TouchableOpacity>
                                    <TextInput
                                        style={[styles.modalTitle, { color: tc.text, marginLeft: 8, flex: 1 }]}
                                        value={selectedProject.title}
                                        editable={!isArchivedProject}
                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                        accessibilityState={{ disabled: isArchivedProject }}
                                        onChangeText={(text) => {
                                            const current = getMutableSelectedProject();
                                            if (current) onProjectChange({ ...current, title: text });
                                        }}
                                        onSubmitEditing={() => {
                                            const current = getMutableSelectedProject();
                                            if (!current) return;
                                            const title = current.title.trim();
                                            if (!title) return;
                                            updateProject(current.id, { title });
                                            onProjectChange({ ...current, title });
                                        }}
                                        onEndEditing={() => {
                                            const current = getMutableSelectedProject();
                                            if (!current) return;
                                            const title = current.title.trim();
                                            if (!title) return;
                                            updateProject(current.id, { title });
                                            onProjectChange({ ...current, title });
                                        }}
                                        returnKeyType="done"
                                    />
                                    <TouchableOpacity
                                        accessibilityRole="button"
                                        accessibilityLabel={projectActionsLabel}
                                        accessibilityState={{ expanded: projectActionsVisible }}
                                        onPress={() => setProjectActionsVisible(true)}
                                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                        style={[styles.projectHeaderActionButton, { backgroundColor: tc.filterBg, borderColor: tc.border }]}
                                        testID="project-actions-menu-button"
                                    >
                                        <Ionicons name="ellipsis-horizontal" size={20} color={tc.secondaryText} />
                                    </TouchableOpacity>
                                </View>
                                {projectTaskPinnedToolbar}
                                {projectTaskSelectionBulkBar}
                                <ProjectDetailScrollFrame backgroundColor={tc.bg}>
                                {                                                                                          }
                                {projectTaskReorderMode ? (
                                    <View style={styles.projectReorderHeader} testID="project-reorder-header">{projectDetailListHeader}</View>
                                ) : null}

                                <View style={styles.projectReorderListFill}>
                                    <ProjectTaskList
                                        project={taskListProject ?? selectedProject}
                                        tasks={selectedProjectTasks}
                                        showCompletedTasks={showCompletedTasks}
                                        sortBy={projectTaskSortBy}
                                        getTaskSequenceCue={getTaskSequenceCue}
                                        sequenceCueLabels={sequenceCueLabels}
                                        reorderMode={projectTaskReorderMode}
                                        onReorderModeChange={handleProjectTaskReorderModeChange}
                                        onAddTaskToSection={openProjectQuickAdd}
                                        listHeaderComponent={projectTaskReorderMode ? null : projectDetailListHeader}
                                        listRef={projectDetailListRef}
                                        onListScroll={handleProjectListScroll}
                                        contentPaddingBottom={projectDetailKeyboardBottomInset > 0 ? projectDetailKeyboardBottomInset + 12 : 12}
                                        onBulkBarPropsChange={handleProjectBulkBarPropsChange}
                                        filterOpenSignal={projectTaskFilterOpenSignal}
                                        onFilterStateChange={handleProjectFilterStateChange}
                                    />
                                </View>
                                </ProjectDetailScrollFrame>
                                <TaskListSortModal
                                    onClose={() => setProjectSortModalVisible(false)}
                                    onSelect={handleProjectTaskSortSelect}
                                    sortBy={projectTaskSortBy}
                                    sortOptions={PROJECT_TASK_SORT_OPTIONS}
                                    t={t}
                                    themeColors={tc}
                                    visible={projectSortModalVisible}
                                />
                                <ProjectOptionsModal
                                    closeLabel={closeLabel}
                                    onDismiss={finishPendingProjectTaskFilterOpen}
                                    onClose={() => setProjectViewOptionsVisible(false)}
                                    title={moreOptionsLabel}
                                    visible={projectViewOptionsVisible}
                                    tc={tc}
                                >
                                    <ProjectOptionRow
                                        icon="filter-outline"
                                        label={filterButtonLabel}
                                        onPress={openProjectTaskFiltersFromOptions}
                                        selected={projectTaskFilterActiveCount > 0}
                                        testID="project-view-filter-option"
                                        value={projectTaskFilterActiveCount > 0 ? String(projectTaskFilterActiveCount) : undefined}
                                        tc={tc}
                                    />
                                    <ProjectOptionRow
                                        accessibilityHint={isArchivedProject ? t('projects.reactivate') : undefined}
                                        description={isArchivedProject ? t('projects.reactivate') : undefined}
                                        disabled={isArchivedProject}
                                        icon="swap-vertical-outline"
                                        label={sortLabel}
                                        onPress={() => {
                                            setProjectViewOptionsVisible(false);
                                            openProjectTaskSort();
                                        }}
                                        selected={sortIsActive}
                                        testID="project-view-sort-option"
                                        value={t(`sort.${projectTaskSortBy}`)}
                                        tc={tc}
                                    />
                                    {!isArchivedProject ? (
                                        <ProjectOptionRow
                                            icon={showCompletedTasks ? 'eye-outline' : 'eye-off-outline'}
                                            label={showCompletedLabel}
                                            onPress={() => {
                                                setProjectViewOptionsVisible(false);
                                                setShowCompletedTasks((value) => !value);
                                            }}
                                            selected={showCompletedTasks}
                                            testID="project-view-completed-option"
                                            tc={tc}
                                        />
                                    ) : null}
                                    {taskListOptions.enableProjectReorder && hasProjectTaskOrderTargets ? (


                                        <ProjectOptionRow
                                            description={sortIsActive && !projectTaskReorderMode
                                                ? tFallback(t, 'projects.reorderNeedsDefaultSort', 'Available when Sort is Default')
                                                : undefined}
                                            disabled={sortIsActive && !projectTaskReorderMode}
                                            icon={projectTaskReorderMode ? 'checkmark-circle-outline' : 'list-outline'}
                                            label={projectTaskReorderMode ? doneButtonLabel : projectOrderLabel}
                                            onPress={() => {
                                                setProjectViewOptionsVisible(false);
                                                toggleProjectTaskReorderMode();
                                            }}
                                            selected={projectTaskReorderMode}
                                            testID="project-view-reorder-option"
                                            tc={tc}
                                        />
                                    ) : null}
                                </ProjectOptionsModal>
                                <ProjectOptionsModal
                                    closeLabel={closeLabel}
                                    onDismiss={() => {
                                        if (!convertAfterActionsDismissRef.current) return;
                                        convertAfterActionsDismissRef.current = false;
                                        void openConversion();
                                    }}
                                    onClose={() => setProjectActionsVisible(false)}
                                    title={projectActionsLabel}
                                    visible={projectActionsVisible}
                                    tc={tc}
                                >
                                    <ProjectOptionRow
                                        icon="copy-outline"
                                        label={t('projects.duplicate')}
                                        onPress={() => {
                                            setProjectActionsVisible(false);
                                            onDuplicateProject(selectedProject.id);
                                        }}
                                        testID="project-duplicate-button"
                                        tc={tc}
                                    />
                                    {onBeforeConvertToSection && onConvertedToSection && <ProjectOptionRow
                                        icon="folder-open-outline"
                                        label={tFallback(t, 'projects.convertToSection', 'Convert to section…')}
                                        description={selectedProject ? (() => {
                                            const eligibility = getProjectToSectionEligibility(useTaskStore.getState(), selectedProject.id);
                                            return eligibility.ok ? undefined : tFallback(t, `projects.convertBlocked.${eligibility.reason}`, eligibility.reason);
                                        })() : undefined}
                                        disabled={!selectedProject || !getProjectToSectionEligibility(useTaskStore.getState(), selectedProject.id).ok}
                                        onPress={() => {
                                            convertAfterActionsDismissRef.current = true;
                                            setProjectActionsVisible(false);
                                            if (Platform.OS !== 'ios') {
                                                convertAfterActionsDismissRef.current = false;
                                                void openConversion();
                                            }
                                        }}
                                        testID="project-convert-to-section-button"
                                        tc={tc}
                                    />}
                                    <ProjectOptionRow
                                        description={isArchivedProject ? undefined : projectActionsHelpText}
                                        icon={isArchivedProject ? 'refresh-outline' : 'archive-outline'}
                                        label={isArchivedProject ? t('projects.reactivate') : t('projects.complete')}
                                        onPress={() => {
                                            setProjectActionsVisible(false);
                                            if (isArchivedProject) {
                                                handleSetProjectStatus('active');
                                            } else {
                                                void handleArchiveSelectedProject();
                                            }
                                        }}
                                        testID={isArchivedProject
                                            ? 'project-reactivate-button'
                                            : 'project-archive-button'}
                                        tc={tc}
                                    />
                                    {!isArchivedProject ? (
                                        <ProjectOptionRow
                                            icon="close-circle-outline"
                                            label={tFallback(t, 'projects.cancel', 'Cancel project')}
                                            onPress={() => {
                                                setProjectActionsVisible(false);
                                                handleCancelSelectedProject();
                                            }}
                                            testID="project-cancel-button"
                                            tone="danger"
                                            tc={tc}
                                        />
                                    ) : null}
                                    <ProjectOptionRow
                                        icon="trash-outline"
                                        label={t('common.delete')}
                                        onPress={() => {


                                            setProjectActionsVisible(false);
                                            const projectId = selectedProject.id;
                                            Alert.alert(
                                                t('projects.title'),
                                                t('projects.deleteConfirm'),
                                                [
                                                    { text: t('common.cancel'), style: 'cancel' },
                                                    {
                                                        text: t('common.delete'),
                                                        style: 'destructive',
                                                        onPress: () => onDeleteProject(projectId),
                                                    },
                                                ],
                                            );
                                        }}
                                        testID="project-delete-button"
                                        tone="danger"
                                        tc={tc}
                                    />
                                </ProjectOptionsModal>
                                {onConvertedToSection && <ProjectToSectionModal
                                    visible={convertVisible}
                                    source={selectedProject}
                                    projects={allProjects ?? []}
                                    onClose={() => setConvertVisible(false)}
                                    onSuccess={(result) => {
                                        setConvertVisible(false);
                                        onConvertedToSection(result);
                                    }}
                                />}
                                <ProjectSectionManagerModal
                                    addSection={addSection}
                                    canManage={canManageProjectSections}
                                    deleteSection={deleteSection}
                                    onClose={() => setSectionManagerVisible(false)}
                                    perSectionFlow={getProjectFlowMode(selectedProject) === 'perSection'}
                                    projectId={selectedProject.id}
                                    reorderSections={reorderSections}
                                    sections={selectedProjectSections}
                                    t={t}
                                    tc={tc}
                                    updateSection={updateSection}
                                    visible={sectionManagerVisible}
                                />
                                <ExpandedMarkdownEditor
                                    isOpen={!isArchivedProject && notesFullscreen}
                                    onClose={() => setNotesFullscreen(false)}
                                    value={selectedProjectNotes}
                                    onChange={handleSelectedProjectNotesChange}
                                    onCommit={commitSelectedProjectNotes}
                                    title={t('project.notes')}
                                    headerTitle={selectedProject.title || t('project.notes')}
                                    placeholder={t('projects.notesPlaceholder')}
                                    t={t}
                                    initialMode="edit"
                                    direction={selectedProjectNotesDirection}
                                    selection={selectedProjectNotesSelection}
                                    onSelectionChange={handleSelectedProjectNotesSelectionChange}
                                    canUndo={selectedProjectNotesUndoDepth > 0}
                                    onUndo={handleSelectedProjectNotesUndo}
                                    onApplyAction={handleSelectedProjectNotesApplyAction}
                                />
                            </>
                        ) : null}
                    </SafeAreaView>
                </KeyboardAccessoryHost>
                <ToastViewport />
                {                                                                      }
                <ThemedAlertHost />
            </GestureHandlerRootView>
        </Modal>
    );
}

export function getProjectDetailModalSafeAreaEdges(presentationStyle: ProjectDetailPresentationStyle) {
    return presentationStyle === 'fullScreen'
        ? ['top', 'left', 'right', 'bottom'] as const
        : ['left', 'right', 'bottom'] as const;
}
