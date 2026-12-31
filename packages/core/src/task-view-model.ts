import { getAttachmentDisplayTitle } from './attachment-link-utils';
import { isAttachmentKeptWithoutFile } from './unreachable-attachments';
import { getAttachmentUploadNoteKey } from './attachment-upload-refusal';
import { formatI18nTemplate, tFallback } from './i18n';
import { formatRecurrenceLabel, formatRecurrencePreview, getRecurrenceStrategy, getRecurringTaskPreviewDate, isProjectedRecurringTask, isProjectedRecurringTaskId } from './recurrence';
import { hasTimeComponent } from './date';
import { isTaskCancelled } from './task-status';
import { shouldSendTaskReminders } from './task-reminder-policy';
import type { NotificationSettings } from './types';
import type { Area, Attachment, Project, Section, Task, TaskStatus, TimeEstimate } from './types';


export type TaskViewField =
    | 'priority' | 'energyLevel' | 'assignedTo' | 'project' | 'section' | 'area' | 'startTime' | 'dueDate'
    | 'reminders' | 'reviewAt' | 'timeEstimate' | 'location' | 'recurrence';

export type TaskViewRow =
    | { type: 'title'; label: string; value: string }

    | { type: 'status'; label: string; value: string; status: TaskStatus | null; editable: boolean; completeLabel?: string }

    | { type: 'field'; field: TaskViewField; label: string; value: string; project: { id: string; accessibilityLabel: string } | null }

    | { type: 'tokens'; field: 'contexts' | 'tags'; label: string; items: Array<{ value: string; accessibilityLabel: string }> }

    | { type: 'description'; label: string; markdown: string }
    | {
        type: 'checklist';
        label: string;

        tappable: boolean;

        items: Array<{ index: number; id: string; title: string; completed: boolean; accessibilityLabel: string }>;

        add: { placeholder: string; label: string } | null;
    }
    | {
        type: 'attachments';
        label: string;

        items: Array<{ attachment: Attachment; title: string; image: boolean; note: string | null; disabled: boolean }>;
    };


export function isImageAttachment(attachment: Pick<Attachment, 'mimeType' | 'uri'>): boolean {
    const mime = attachment.mimeType?.toLowerCase();
    if (mime?.startsWith('image/')) return true;
    return /\.(png|jpg|jpeg|gif|webp|heic|heif)$/i.test(attachment.uri);
}

export type TaskViewModelInput = {

    task: Partial<Task>;
    projects: readonly Project[];

    sections: readonly Section[];
    areas: readonly Area[];

    attachments: readonly Attachment[];
    prioritiesEnabled: boolean;
    timeEstimatesEnabled: boolean;

    showStatusField: boolean;
    showChecklistField?: boolean;

    readOnly: boolean;
    settings?: Pick<NotificationSettings, 'taskReminderDefault' | 'notificationsEnabled'>;
    t: (key: string) => string;
    formatDate: (value: string) => string;
    formatDueDate: (value: string) => string;
    formatTimeEstimateLabel: (value: TimeEstimate) => string;
    isImageAttachment?: (attachment: Attachment) => boolean;
    now?: Date;
    language?: string;
};


export function buildTaskViewModel(input: TaskViewModelInput): TaskViewRow[] {
    const { task, t, readOnly } = input;
    const rows: TaskViewRow[] = [];
    const field = (name: TaskViewField, label: string, value: string | undefined, project: { id: string; accessibilityLabel: string } | null = null) => {
        if (value) rows.push({ type: 'field', field: name, label, value, project });
    };
    const openLabel = (key: string, fallback: string, name: string) => formatI18nTemplate(tFallback(t, key, fallback), { name });
    const project = input.projects.find((item) => item.id === task.projectId);
    const section = input.sections.find((item) => item.id === task.sectionId);
    const area = input.areas.find((item) => item.id === (task.areaId || project?.areaId));
    const title = String(task.title || '').trim();
    const description = String(task.description || '').trim();
    const checklist = task.checklist || [];
    const isReference = task.status === 'reference';

    const statusLabel = isTaskCancelled(task as Task)
        ? tFallback(t, 'task.cancelled', 'Cancelled')
        : task.status ? tFallback(t, `status.${task.status}`, task.status) : undefined;
    const timeEstimateLabel = task.timeEstimate
        ? (input.formatTimeEstimateLabel(task.timeEstimate) || String(task.timeEstimate))
        : undefined;
    const recurrenceLabel = formatRecurrenceLabel({ recurrence: task.recurrence, t, formatDate: input.formatDate, locale: input.language }) || undefined;
    const previewDate = (() => {
        if (!recurrenceLabel || !task.recurrence) return '';
        const nowIso = (input.now ?? new Date()).toISOString();
        const previewTask = {
            ...task,
            id: task.id ?? 'draft-recurrence-preview',
            title: String(task.title ?? ''),
            status: task.status ?? 'next',
            tags: task.tags ?? [],
            contexts: task.contexts ?? [],
            createdAt: task.createdAt ?? nowIso,
            updatedAt: task.updatedAt ?? nowIso,
            recurrence: task.recurrence,
        } as Task;
        const date = getRecurringTaskPreviewDate(previewTask, nowIso);
        return date ? input.formatDate(date) : '';
    })();
    const recurrenceValue = recurrenceLabel && previewDate
        ? `${recurrenceLabel} · ${formatRecurrencePreview(getRecurrenceStrategy(task.recurrence), previewDate, t)}`
        : recurrenceLabel;

    if (title) rows.push({ type: 'title', label: t('taskEdit.titleLabel'), value: title });
    if (!isReference && input.showStatusField && statusLabel) {
        const completionProject = project ?? input.projects.find((item) => item.id === section?.projectId);
        const canComplete = !readOnly && !task.deletedAt && !task.purgedAt
            && !isProjectedRecurringTask(task) && !isProjectedRecurringTaskId(task.id)
            && completionProject?.status !== 'archived' && !completionProject?.deletedAt && !completionProject?.purgedAt
            && (task.status === 'inbox' || task.status === 'next' || task.status === 'waiting' || task.status === 'someday');
        rows.push({ type: 'status', label: t('taskEdit.statusLabel'), value: statusLabel, status: task.status ?? null, editable: !readOnly && Boolean(task.status),
            ...(canComplete ? { completeLabel: tFallback(t, 'review.markDone', 'Mark Done') } : {}) });
    }
    if (!isReference && input.prioritiesEnabled) {
        field('priority', t('taskEdit.priorityLabel'), task.priority ? tFallback(t, `priority.${task.priority}`, task.priority) : undefined);
    }
    if (!isReference) {
        field('energyLevel', t('taskEdit.energyLevel'), task.energyLevel ? tFallback(t, `energyLevel.${task.energyLevel}`, task.energyLevel) : undefined);
    }
    field('assignedTo', t('taskEdit.assignedTo'), task.assignedTo);
    field('project', t('taskEdit.projectLabel'), project?.title, project?.id ? { id: project.id, accessibilityLabel: openLabel('task.aria.openProject', 'Open project {{name}}', project.title) } : null);
    if (project?.id) field('section', t('taskEdit.sectionLabel'), section?.title);
    if (!project?.id || isReference) field('area', t('taskEdit.areaLabel'), area?.name);
    if (!isReference) {
        field('startTime', t('taskEdit.startDateLabel'), task.startTime ? input.formatDate(task.startTime) : undefined);
        field('dueDate', t('taskEdit.dueDateLabel'), task.dueDate ? input.formatDueDate(task.dueDate) : undefined);
        if ((hasTimeComponent(task.startTime) || hasTimeComponent(task.dueDate)) && !shouldSendTaskReminders(task, input.settings)) {
            field(
                'reminders',
                tFallback(t, 'taskEdit.suppressMindwtrReminders', 'Skip reminders'),
                tFallback(t, 'taskEdit.suppressMindwtrRemindersViewValue', 'Mindwtr reminders off'),
            );
        }
        field('reviewAt', t('taskEdit.reviewDateLabel'), task.reviewAt ? input.formatDate(task.reviewAt) : undefined);
        if (input.timeEstimatesEnabled) field('timeEstimate', t('taskEdit.timeEstimateLabel'), timeEstimateLabel);
    }
    if (task.contexts?.length) {
        rows.push({ type: 'tokens', field: 'contexts', label: t('taskEdit.contextsLabel'), items: task.contexts.map((value) => ({ value, accessibilityLabel: openLabel('task.aria.openContext', 'Open context {{name}}', value) })) });
    }
    if (task.tags?.length) {
        rows.push({ type: 'tokens', field: 'tags', label: t('taskEdit.tagsLabel'), items: task.tags.map((value) => ({ value, accessibilityLabel: openLabel('task.aria.openTag', 'Open tag {{name}}', value) })) });
    }
    if (!isReference) {
        field('location', t('taskEdit.locationLabel'), task.location);
        field('recurrence', t('taskEdit.recurrenceLabel'), recurrenceValue);
    }
    if (description) rows.push({ type: 'description', label: t('taskEdit.descriptionLabel'), markdown: description });
    const offersEmptyChecklist = Boolean(input.showChecklistField) && !readOnly && !task.deletedAt
        && task.status !== 'done' && task.status !== 'archived';
    if (checklist.length || offersEmptyChecklist) {
        const tappable = !readOnly;
        rows.push({
            type: 'checklist',
            label: t(isReference ? 'taskEdit.tab.list' : 'taskEdit.checklist'),
            tappable,
            items: checklist.map((item, index) => ({
                index,
                id: item.id,
                title: item.title,
                completed: item.isCompleted,
                accessibilityLabel: tappable
                    ? item.title
                    : `${item.title}. ${item.isCompleted ? t('status.done') : t('status.active')}`,
            })),
            add: tappable ? { placeholder: `+ ${t('taskEdit.addItem')}`, label: t('taskEdit.addItem') } : null,
        });
    }
    if (input.attachments.length) {
        const isImage = input.isImageAttachment ?? isImageAttachment;
        rows.push({
            type: 'attachments',
            label: t('attachments.title'),
            items: input.attachments.map((attachment) => {
                const isMissing = attachment.kind === 'file' && (!attachment.uri || attachment.localStatus === 'missing');
                const isDownloading = attachment.localStatus === 'downloading';
                const uploadNote = getAttachmentUploadNoteKey(attachment);
                const note = isDownloading
                    ? t('common.loading')
                    : uploadNote === 'attachments.tooLargeToDownload' ? t(uploadNote)
                        : isMissing && attachment.cloudKey && !isAttachmentKeptWithoutFile(attachment)
                            ? t('attachments.download')
                            : isMissing ? t('attachments.missing')
                                : uploadNote && t(uploadNote);
                return {
                    attachment,
                    title: getAttachmentDisplayTitle(attachment),
                    image: isImage(attachment) && !isMissing,
                    note,
                    disabled: isDownloading,
                };
            }),
        });
    }
    return rows;
}
