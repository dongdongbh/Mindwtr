import { describe, expect, it } from 'vitest';
import {
    createTaskDraft,
    planAppDataTaskUpdate,
    saveTaskDraftOntoLatest,
    setTaskDraftField,
    taskDraftToChangedUpdatePatch,
    type Attachment,
    type Task,
} from '@mindwtr/core';

import { rebaseTaskDraft, resolveTaskDraftConflict } from './task-draft-rebase';

const opened: Task = {
    id: 'task-1',
    title: 'Plan trip',
    status: 'next',
    description: 'Book flights',
    tags: ['#travel'],
    contexts: ['@home'],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
};

const outside = (changes: Partial<Task>): Task => ({ ...opened, ...changes, updatedAt: '2026-12-02T00:00:00.000Z' });

const saveOnto = async (base: Task, draft: ReturnType<typeof createTaskDraft>, latest: Task, attachments?: Attachment[]) => {
    const patch = taskDraftToChangedUpdatePatch(draft, base, attachments ? { attachments } : {}) ?? {};
    let stored = latest;
    await saveTaskDraftOntoLatest(latest.id, base, patch, {
        read: () => latest,
        write: (_id, updates) => {
            const planned = planAppDataTaskUpdate({
                data: { tasks: [latest], projects: [], sections: [], areas: [], settings: {} },
                taskId: latest.id,
                updates,
                nowIso: '2026-12-03T00:00:00.000Z',
                deviceId: 'device-1',
            });
            if (!planned.ok) return { success: false, error: planned.error };
            stored = planned.updatedTask;
            return { success: true };
        },
    });
    return stored;
};

describe('rebaseTaskDraft', () => {
    it('shows an outside change to a field the user did not touch, and leaves nothing to save', () => {
        const latest = outside({ dueDate: '2026-12-20' });
        const result = rebaseTaskDraft({ base: opened, draft: createTaskDraft(opened), latest });

        expect(result.draft.dueDate).toBe('2026-12-20');
        expect(result.conflicts).toEqual([]);
        expect(taskDraftToChangedUpdatePatch(result.draft, result.base)).toEqual({});
    });

    it('keeps the user edit and adopts an outside change to another field, so Save writes both', async () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Book flights and hotel');
        const latest = outside({ dueDate: '2026-12-20' });
        const result = rebaseTaskDraft({ base: opened, draft, latest });

        expect(result.conflicts).toEqual([]);
        expect(result.draft.description).toBe('Book flights and hotel');
        expect(result.draft.dueDate).toBe('2026-12-20');
        const saved = await saveOnto(result.base, result.draft, latest);
        expect(saved.description).toBe('Book flights and hotel');
        expect(saved.dueDate).toBe('2026-12-20');
    });

    it('marks a conflict when the same field changed to a different value outside', () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Mine');
        const latest = outside({ description: 'Theirs' });
        const result = rebaseTaskDraft({ base: opened, draft, latest });

        expect(result.conflicts).toEqual([{ field: 'description', theirs: 'Theirs' }]);
        expect(result.draft.description).toBe('Mine');
    });

    it('does not mark a conflict when the outside change matches the user edit', () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Same');
        const latest = outside({ description: 'Same' });
        const result = rebaseTaskDraft({ base: opened, draft, latest });

        expect(result.conflicts).toEqual([]);
        expect(taskDraftToChangedUpdatePatch(result.draft, result.base)).toEqual({});
    });

    it('treats the echo of the user own save as theirs, even after more typing', () => {
        const typedMore = setTaskDraftField(createTaskDraft(opened), 'description', 'Saved text and more');
        const latest = outside({ description: 'Saved text' });
        const result = rebaseTaskDraft({
            base: opened,
            draft: typedMore,
            latest,
            submitted: { description: 'Saved text' },
        });

        expect(result.conflicts).toEqual([]);
        expect(result.draft.description).toBe('Saved text and more');
        expect(taskDraftToChangedUpdatePatch(result.draft, result.base)).toEqual({ description: 'Saved text and more' });
    });

    it('merges tags changed on both sides at save instead of marking a conflict', async () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'tags', '#travel, #work');
        const latest = outside({ tags: ['#travel', '#family'] });
        const result = rebaseTaskDraft({ base: opened, draft, latest });

        expect(result.conflicts).toEqual([]);
        const saved = await saveOnto(result.base, result.draft, latest);
        expect(saved.tags).toEqual(['#travel', '#family', '#work']);
    });

    it('keeps an outside attachment when the user also changed attachments', async () => {
        const own: Attachment = { id: 'a-own', kind: 'link', title: 'Mine', uri: 'https://example.com/a', createdAt: opened.createdAt, updatedAt: opened.createdAt };
        const theirs: Attachment = { id: 'a-theirs', kind: 'link', title: 'Theirs', uri: 'https://example.com/b', createdAt: opened.createdAt, updatedAt: opened.createdAt };
        const latest = outside({ attachments: [theirs] });
        const result = rebaseTaskDraft({ base: opened, draft: createTaskDraft(opened), latest, attachments: [own] });

        expect(result.conflicts).toEqual([]);
        const saved = await saveOnto(result.base, result.draft, latest, [own]);
        expect(saved.attachments?.map((attachment) => attachment.id).sort()).toEqual(['a-own', 'a-theirs']);
    });

    it('take theirs puts the outside value in the field and leaves nothing to save for it', () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Mine');
        const latest = outside({ description: 'Theirs' });
        const rebased = rebaseTaskDraft({ base: opened, draft, latest });
        const resolved = resolveTaskDraftConflict(rebased, 'description', 'theirs');

        expect(resolved.conflicts).toEqual([]);
        expect(resolved.draft.description).toBe('Theirs');
        expect(taskDraftToChangedUpdatePatch(resolved.draft, resolved.base)).toEqual({});
    });

    it('keep mine leaves the user value and Save writes it over the outside value', async () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Mine');
        const latest = outside({ description: 'Theirs' });
        const resolved = resolveTaskDraftConflict(rebaseTaskDraft({ base: opened, draft, latest }), 'description', 'mine');

        expect(resolved.conflicts).toEqual([]);
        expect(resolved.draft.description).toBe('Mine');
        const saved = await saveOnto(resolved.base, resolved.draft, latest);
        expect(saved.description).toBe('Mine');
    });

    it('does not raise a kept conflict again when an unrelated field changes later', () => {
        const draft = setTaskDraftField(createTaskDraft(opened), 'description', 'Mine');
        const first = outside({ description: 'Theirs' });
        const kept = resolveTaskDraftConflict(rebaseTaskDraft({ base: opened, draft, latest: first }), 'description', 'mine');
        const second = { ...first, priority: 'high' as const };
        const result = rebaseTaskDraft({ base: kept.base, draft: kept.draft, latest: second });

        expect(result.conflicts).toEqual([]);
        expect(result.draft.description).toBe('Mine');
        expect(result.draft.priority).toBe('high');
    });

    it('re-stamps the date input baseline when an outside due date arrives', () => {
        const latest = outside({ dueDate: '2026-12-20T09:30:00.000Z' });
        const result = rebaseTaskDraft({ base: opened, draft: createTaskDraft(opened), latest });

        expect(result.draft.dateInputBaseline?.dueDate.raw).toBe('2026-12-20T09:30:00.000Z');
        expect(taskDraftToChangedUpdatePatch(result.draft, result.base)).toEqual({});
    });
});
