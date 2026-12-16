import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mergeTaskDraftOntoLatest, taskDraftToChangedUpdatePatch, type Attachment, type Task } from '@mindwtr/core';

import { useTaskItemEditState } from './useTaskItemEditState';

const baseTask: Task = {
    id: 'task-1',
    title: 'Task',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-05-16T00:00:00.000Z',
    updatedAt: '2026-05-16T00:00:00.000Z',
};

const renderEditState = (task: Task, resetAttachmentState = vi.fn()) => {
    return renderHook(
        ({ currentTask }: { currentTask: Task }) => useTaskItemEditState({
            task: currentTask,
            resetAttachmentState,
        }),
        { initialProps: { currentTask: task } },
    );
};

describe('useTaskItemEditState', () => {
    it('opens saved descriptions in preview mode by default', () => {
        const { result } = renderEditState({
            ...baseTask,
            description: '## Notes',
        });

        expect(result.current.showDescriptionPreview).toBe(true);
    });

    it('keeps empty descriptions in edit mode by default', () => {
        const { result } = renderEditState({
            ...baseTask,
            description: '   ',
        });

        expect(result.current.showDescriptionPreview).toBe(false);
    });

    it('resets the preview mode from the latest saved description', () => {
        const { result, rerender } = renderEditState({
            ...baseTask,
            description: '',
        });

        rerender({
            currentTask: {
                ...baseTask,
                description: '- Updated notes',
            },
        });

        expect(result.current.baselineTask.description).toBe('');

        act(() => {
            result.current.resetEditState();
        });

        expect(result.current.baselineTask.description).toBe('- Updated notes');
        expect(result.current.draft.description).toBe('- Updated notes');
        expect(result.current.showDescriptionPreview).toBe(true);
    });

    it('setField writes through the core reducer, cascades included', () => {
        const { result } = renderEditState({
            ...baseTask,
            isFocusedToday: true,
        });

        act(() => {
            result.current.setField('title', 'Renamed');
            result.current.setField('status', 'inbox');
        });

        expect(result.current.draft.title).toBe('Renamed');
        expect(result.current.draft.status).toBe('inbox');

        expect(result.current.draft.focusedToday).toBe(false);
    });

    it('keeps a running file import and the outside attachment when an outside attachment arrives', () => {
        const link = (id: string): Attachment => ({
            id, kind: 'link', title: id, uri: `https://example.com/${id}`, createdAt: baseTask.createdAt, updatedAt: baseTask.createdAt,
        });
        const resetAttachmentState = vi.fn();
        const { result } = renderEditState(baseTask, resetAttachmentState);
        const latest = { ...baseTask, attachments: [link('theirs')], updatedAt: '2026-05-17T00:00:00.000Z' };

        act(() => {
            result.current.rebaseOnto(latest, { editAttachments: [], importingFiles: true });
        });

        expect(resetAttachmentState).not.toHaveBeenCalled();
        const imported = [link('imported')];
        const patch = taskDraftToChangedUpdatePatch(result.current.draft, result.current.baselineTask, { attachments: imported }) ?? {};
        const saved = mergeTaskDraftOntoLatest(result.current.baselineTask, patch, latest);
        expect(saved.attachments?.map((attachment) => attachment.id).sort()).toEqual(['imported', 'theirs']);
    });

    it('keeps a file import started during Save running, and the next save keeps the outside attachment', () => {
        const link = (id: string): Attachment => ({
            id, kind: 'link', title: id, uri: `https://example.com/${id}`, createdAt: baseTask.createdAt, updatedAt: baseTask.createdAt,
        });
        const resetAttachmentState = vi.fn();
        const { result } = renderEditState(baseTask, resetAttachmentState);
        const submitted = [link('mine')];
        const saved = { ...baseTask, attachments: [link('mine'), link('theirs')], updatedAt: '2026-05-17T00:00:00.000Z' };

        act(() => {
            result.current.adoptSavedTask(saved, submitted, true);
        });

        expect(resetAttachmentState).not.toHaveBeenCalled();
        const afterImport = [...submitted, link('imported')];
        const patch = taskDraftToChangedUpdatePatch(result.current.draft, result.current.baselineTask, { attachments: afterImport }) ?? {};
        const merged = mergeTaskDraftOntoLatest(result.current.baselineTask, patch, saved);
        expect(merged.attachments?.map((attachment) => attachment.id).sort()).toEqual(['imported', 'mine', 'theirs']);
    });
});
