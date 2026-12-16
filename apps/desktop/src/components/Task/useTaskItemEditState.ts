import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
    areDraftAttachmentsDirty,
    createTaskDraft,
    setTaskDraftField,
    taskEditValuesEqual,
    type Attachment,
    type Task,
    type TaskDraft,
    type TaskDraftSetter,
} from '@mindwtr/core';
import {
    rebaseTaskDraft,
    resolveTaskDraftConflict,
    type RebasedTaskDraft,
    type TaskDraftConflict,
} from './task-draft-rebase';

type UseTaskItemEditStateOptions = {
    task: Task;
    resetAttachmentState: (attachments: Attachment[] | undefined) => void;
};

export type TaskDraftRebaseOutcome = { adoptedFields: number; conflicts: number };

type RebaseOptions = { editAttachments?: Attachment[]; submitted?: Partial<Task> | null; importingFiles?: boolean };

export type TaskItemEditState = {
    baselineTask: Task;
    draft: TaskDraft;
    conflicts: TaskDraftConflict[];
    setField: TaskDraftSetter;
    showDescriptionPreview: boolean;
    setShowDescriptionPreview: Dispatch<SetStateAction<boolean>>;
    resetEditState: () => void;
    adoptSavedTask: (saved: Task, editAttachments: Attachment[] | undefined, importingFiles?: boolean) => void;
    rebaseOnto: (latest: Task, options: RebaseOptions) => TaskDraftRebaseOutcome | null;
    resolveConflict: (field: keyof Task, keep: 'mine' | 'theirs') => void;
};

const hasPreviewableDescription = (task: Task) => Boolean(task.description?.trim());

const openSession = (task: Task): RebasedTaskDraft => ({
    base: task,
    draft: createTaskDraft(task),
    conflicts: [],
    latest: task,
});

const countChangedDraftFields = (before: TaskDraft, after: TaskDraft): number => (
    (Object.keys(after) as (keyof TaskDraft)[])
        .filter((key) => key !== 'dateInputBaseline' && !taskEditValuesEqual(before[key], after[key]))
        .length
);

const rebaseSession = (state: RebasedTaskDraft, latest: Task, attachments: Attachment[] | undefined, options: RebaseOptions) => (
    rebaseTaskDraft({
        base: state.base,
        draft: state.draft,
        latest,
        attachments,
        submitted: options.submitted,
        holdAttachments: options.importingFiles,
    })
);

export function useTaskItemEditState({
    task,
    resetAttachmentState,
}: UseTaskItemEditStateOptions): TaskItemEditState {
    const [session, setSession] = useState<RebasedTaskDraft>(() => openSession(task));
    const sessionRef = useRef(session);
    sessionRef.current = session;
    const [showDescriptionPreview, setShowDescriptionPreview] = useState(() => hasPreviewableDescription(task));

    const setField = useCallback<TaskDraftSetter>((field, value) => {
        setSession((current) => {
            const draft = setTaskDraftField(current.draft, field, value);
            return draft === current.draft ? current : { ...current, draft };
        });
    }, []);

    const resetEditState = useCallback(() => {
        setSession(openSession(task));
        resetAttachmentState(task.attachments);
        setShowDescriptionPreview(hasPreviewableDescription(task));
    }, [resetAttachmentState, task]);

    const adoptSavedTask = useCallback<TaskItemEditState['adoptSavedTask']>((saved, editAttachments, importingFiles = false) => {
        if (importingFiles) {
            setSession({ ...openSession(saved), base: { ...saved, attachments: editAttachments } });
            return;
        }
        setSession(openSession(saved));
        if (!taskEditValuesEqual(saved.attachments ?? [], editAttachments ?? [])) resetAttachmentState(saved.attachments);
    }, [resetAttachmentState]);

    const rebaseOnto = useCallback<TaskItemEditState['rebaseOnto']>((latest, options) => {
        const { editAttachments, importingFiles } = options;
        const current = sessionRef.current;
        if (current.latest === latest) return null;
        const attachmentsEdited = editAttachments !== undefined && areDraftAttachmentsDirty(editAttachments, current.base);
        const attachments = attachmentsEdited ? editAttachments : undefined;
        const preview = rebaseSession(current, latest, attachments, options);
        setSession((state) => (state.latest === latest ? state : rebaseSession(state, latest, attachments, options)));
        if (!importingFiles && !attachmentsEdited && !taskEditValuesEqual(latest.attachments ?? [], current.base.attachments ?? [])) {
            resetAttachmentState(latest.attachments);
        }
        return {
            adoptedFields: countChangedDraftFields(current.draft, preview.draft),
            conflicts: preview.conflicts.length,
        };
    }, [resetAttachmentState]);

    const resolveConflict = useCallback((field: keyof Task, keep: 'mine' | 'theirs') => {
        setSession((state) => resolveTaskDraftConflict(state, field, keep));
    }, []);

    return useMemo(() => ({
        baselineTask: session.base,
        draft: session.draft,
        conflicts: session.conflicts,
        setField,
        showDescriptionPreview,
        setShowDescriptionPreview,
        resetEditState,
        adoptSavedTask,
        rebaseOnto,
        resolveConflict,
    }), [session, resetEditState, adoptSavedTask, setField, showDescriptionPreview, rebaseOnto, resolveConflict]);
}
