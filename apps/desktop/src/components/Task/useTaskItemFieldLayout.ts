import { useCallback, useMemo } from 'react';
import type { AppData, Task, TaskDraft, TaskEditorFieldId } from '@mindwtr/core';
import {
    DEFAULT_TASK_EDITOR_HIDDEN,
    REFERENCE_HIDDEN_TASK_FIELDS,
    getTaskEditorSectionAssignments,
    getTaskEditorSectionOpenDefaults,
    isPersistedDefaultTaskEditorHidden,
    isTaskEditorPriorityFieldVisible,
    isTaskEditorSectionFieldVisible,
    normalizeTaskEditorOrder,
} from '@mindwtr/core';

type UseTaskItemFieldLayoutParams = {
    settings: AppData['settings'] | undefined;
    task: Task;
    draft: TaskDraft;
    prioritiesEnabled: boolean;
    timeEstimatesEnabled: boolean;
    hasProjectSections: boolean;
    visibleEditAttachmentsLength: number;
    revealedField?: TaskEditorFieldId | null;
};

export function useTaskItemFieldLayout({
    settings,
    task,
    draft,
    prioritiesEnabled,
    timeEstimatesEnabled,
    hasProjectSections,
    visibleEditAttachmentsLength,
    revealedField = null,
}: UseTaskItemFieldLayoutParams) {
    const {
        status: editStatus,
        projectId: editProjectId,
        sectionId: editSectionId,
        areaId: editAreaId,
        priority: editPriority,
        energyLevel: editEnergyLevel,
        assignedTo: editAssignedTo,
        contexts: editContexts,
        description: editDescription,
        dueDate: editDueDate,
        recurrence: editRecurrence,
        reviewAt: editReviewAt,
        startTime: editStartTime,
        tags: editTags,
        location: editLocation,
        timeEstimate: editTimeEstimate,
    } = draft;
    const savedOrder = settings?.gtd?.taskEditor?.order ?? [];
    const explicitHidden = settings?.gtd?.taskEditor?.hidden;
    const hasPersistedDefaults = isPersistedDefaultTaskEditorHidden(settings?.gtd?.taskEditor);
    const savedHidden = hasPersistedDefaults ? DEFAULT_TASK_EDITOR_HIDDEN : (explicitHidden ?? DEFAULT_TASK_EDITOR_HIDDEN);

    const isAssignedToExplicitlyHidden = !hasPersistedDefaults && (explicitHidden?.includes('assignedTo') ?? false);
    const sectionAssignments = useMemo(
        () => getTaskEditorSectionAssignments(settings?.gtd?.taskEditor),
        [settings?.gtd?.taskEditor]
    );
    const sectionOpenDefaults = useMemo(
        () => getTaskEditorSectionOpenDefaults(settings?.gtd?.taskEditor),
        [settings?.gtd?.taskEditor]
    );
    const disabledFields = useMemo(() => {
        const disabled = new Set<TaskEditorFieldId>();
        if (!prioritiesEnabled) disabled.add('priority');
        if (!timeEstimatesEnabled) disabled.add('timeEstimate');
        return disabled;
    }, [prioritiesEnabled, timeEstimatesEnabled]);

    const taskEditorOrder = useMemo(
        () => normalizeTaskEditorOrder(savedOrder, disabledFields),
        [savedOrder, disabledFields]
    );
    const hiddenSet = useMemo(() => {
        const known = new Set(taskEditorOrder);
        const next = new Set(savedHidden.filter((id) => known.has(id)));
        if (!prioritiesEnabled) next.add('priority');
        if (!timeEstimatesEnabled) next.add('timeEstimate');
        return next;
    }, [savedHidden, prioritiesEnabled, timeEstimatesEnabled, taskEditorOrder]);
    const isReference = editStatus === 'reference';
    const referenceHiddenFields = useMemo(
        () => new Set<TaskEditorFieldId>(REFERENCE_HIDDEN_TASK_FIELDS),
        [],
    );

    const hasValue = useCallback((fieldId: TaskEditorFieldId) => {
        switch (fieldId) {
            case 'status':
                return false;
            case 'project':
                return Boolean(editProjectId || task.projectId);
            case 'section':
                return Boolean(editSectionId || task.sectionId);
            case 'area':
                return Boolean(editAreaId || task.areaId);
            case 'priority':
                if (!prioritiesEnabled) return false;
                return Boolean(editPriority || task.priority);
            case 'energyLevel':
                return Boolean(editEnergyLevel || task.energyLevel);
            case 'assignedTo':
                return Boolean(editAssignedTo.trim() || task.assignedTo?.trim());
            case 'contexts':
                return Boolean(editContexts.trim() || task.contexts?.length);
            case 'description':
                return Boolean(editDescription.trim() || task.description?.trim());
            case 'location':
                return Boolean(editLocation.trim() || task.location?.trim());
            case 'tags':
                return Boolean(editTags.trim() || task.tags?.length);
            case 'timeEstimate':
                if (!timeEstimatesEnabled) return false;
                return Boolean(editTimeEstimate || task.timeEstimate);
            case 'recurrence':
                return Boolean(editRecurrence || task.recurrence);
            case 'startTime':
                return Boolean(editStartTime || task.startTime);
            case 'dueDate':
                return Boolean(editDueDate || task.dueDate);
            case 'reviewAt':
                return Boolean(editReviewAt || task.reviewAt);
            case 'attachments':
                return visibleEditAttachmentsLength > 0 || Boolean(task.attachments?.some((attachment) => !attachment.deletedAt));
            case 'checklist':
                return (task.checklist || []).length > 0;
            default:
                return false;
        }
    }, [
        editAreaId,
        editAssignedTo,
        editContexts,
        editDescription,
        editDueDate,
        editEnergyLevel,
        editLocation,
        editPriority,
        editProjectId,
        editRecurrence,
        editReviewAt,
        editSectionId,
        editStatus,
        editStartTime,
        editTags,
        editTimeEstimate,
        prioritiesEnabled,
        task.areaId,
        task.assignedTo,
        task.attachments,
        task.checklist,
        task.contexts,
        task.description,
        task.dueDate,
        task.energyLevel,
        task.location,
        task.priority,
        task.projectId,
        task.recurrence,
        task.reviewAt,
        task.sectionId,
        task.startTime,
        task.tags,
        task.timeEstimate,
        timeEstimatesEnabled,
        visibleEditAttachmentsLength,
    ]);

    const isFieldVisible = useCallback(
        (fieldId: TaskEditorFieldId) => {
            if (isReference && referenceHiddenFields.has(fieldId)) return false;
            if (fieldId === 'priority') {
                return isTaskEditorPriorityFieldVisible(settings?.gtd?.taskEditor, {
                    prioritiesEnabled,
                    hasValue: hasValue('priority'),
                });
            }
            if (fieldId === 'assignedTo' && editStatus === 'waiting' && !isAssignedToExplicitlyHidden) return true;
            if (fieldId === revealedField && !disabledFields.has(fieldId)) return true;
            return !hiddenSet.has(fieldId) || hasValue(fieldId);
        },
        [disabledFields, editStatus, hasValue, hiddenSet, isAssignedToExplicitlyHidden, isReference, prioritiesEnabled, referenceHiddenFields, revealedField, settings?.gtd?.taskEditor]
    );
    const showProjectField = isFieldVisible('project');
    const showAreaField = isFieldVisible('area') && !editProjectId;
    const showSectionField = isTaskEditorSectionFieldVisible(settings?.gtd?.taskEditor, {
        projectId: editProjectId || undefined,
        sectionId: editSectionId || (editProjectId && editProjectId === task.projectId ? task.sectionId : undefined),
        hasProjectSections,
    });
    const orderFields = useCallback(
        (fields: TaskEditorFieldId[]) => {
            const ordered = taskEditorOrder.filter((id) => fields.includes(id));
            const missing = fields.filter((id) => !ordered.includes(id));
            return [...ordered, ...missing];
        },
        [taskEditorOrder]
    );
    const isSectionFieldVisible = useCallback(
        (fieldId: TaskEditorFieldId) => {
            if (fieldId === 'project') return showProjectField;
            if (fieldId === 'area') return showAreaField;
            if (fieldId === 'section') return showSectionField;
            return isFieldVisible(fieldId);
        },
        [isFieldVisible, showAreaField, showProjectField, showSectionField],
    );
    const basicSectionFields = useMemo(
        () => orderFields(
            taskEditorOrder.filter((fieldId) => sectionAssignments[fieldId] === 'basic')
        ).filter(isSectionFieldVisible),
        [isSectionFieldVisible, orderFields, sectionAssignments, taskEditorOrder]
    );
    const organizerFields = useMemo(
        () => basicSectionFields.filter((fieldId) => fieldId === 'area' || fieldId === 'project' || fieldId === 'section'),
        [basicSectionFields]
    );
    const basicFields = useMemo(
        () => basicSectionFields.filter((fieldId) => fieldId !== 'area' && fieldId !== 'project' && fieldId !== 'section'),
        [basicSectionFields]
    );


    const { basicFieldsBeforeOrganizers, basicFieldsAfterOrganizers } = useMemo(() => {
        if (organizerFields.length === 0) {
            return { basicFieldsBeforeOrganizers: basicFields, basicFieldsAfterOrganizers: [] as TaskEditorFieldId[] };
        }
        const organizerAnchor = Math.min(
            ...organizerFields.map((fieldId) => taskEditorOrder.indexOf(fieldId))
        );
        return {
            basicFieldsBeforeOrganizers: basicFields.filter((fieldId) => taskEditorOrder.indexOf(fieldId) < organizerAnchor),
            basicFieldsAfterOrganizers: basicFields.filter((fieldId) => taskEditorOrder.indexOf(fieldId) >= organizerAnchor),
        };
    }, [basicFields, organizerFields, taskEditorOrder]);
    const schedulingFields = useMemo(
        () => orderFields(taskEditorOrder.filter((fieldId) => sectionAssignments[fieldId] === 'scheduling')).filter(isSectionFieldVisible),
        [isSectionFieldVisible, orderFields, sectionAssignments, taskEditorOrder]
    );
    const organizationFields = useMemo(
        () => orderFields(taskEditorOrder.filter((fieldId) => sectionAssignments[fieldId] === 'organization')).filter(isSectionFieldVisible),
        [isSectionFieldVisible, orderFields, sectionAssignments, taskEditorOrder]
    );
    const detailsFields = useMemo(
        () => orderFields(taskEditorOrder.filter((fieldId) => sectionAssignments[fieldId] === 'details')).filter(isSectionFieldVisible),
        [isSectionFieldVisible, orderFields, sectionAssignments, taskEditorOrder]
    );
    const sectionCounts = useMemo(
        () => ({
            scheduling: schedulingFields.filter((fieldId) => hasValue(fieldId)).length,
            organization: organizationFields.filter((fieldId) => hasValue(fieldId)).length,
            details: detailsFields.filter((fieldId) => hasValue(fieldId)).length,
        }),
        [detailsFields, hasValue, organizationFields, schedulingFields]
    );

    return {
        showProjectField,
        showAreaField,
        showSectionField,
        organizerFields,
        basicFields,
        basicFieldsBeforeOrganizers,
        basicFieldsAfterOrganizers,
        schedulingFields,
        organizationFields,
        detailsFields,
        sectionCounts,
        sectionOpenDefaults,
    };
}
