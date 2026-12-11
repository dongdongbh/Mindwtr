import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { getFrequentTaskTokens, getRecentTaskTokens, useTaskStore, type Task } from '@mindwtr/core';
import { mergeSuggestedTokens } from './inbox-processing-utils';
import { useInboxProcessingState } from './useInboxProcessingState';

let timestampReads = 0;

const countedTask = (id: string, updatedAt: string, fields: Partial<Task>): Task => {
    const task = { id, title: id, status: 'inbox', createdAt: '2026-01-01T00:00:00.000Z', ...fields } as Task;
    Object.defineProperty(task, 'updatedAt', {
        enumerable: true,
        get: () => {
            timestampReads += 1;
            return updatedAt;
        },
    });
    return task;
};

const buildTasks = (): Task[] => [
    countedTask('a', '2026-01-05T00:00:00.000Z', { contexts: ['@office', '@home', '@office'], tags: ['#deep'] }),
    countedTask('b', '2026-01-05T00:00:00.000Z', { contexts: ['@home'], tags: ['#admin', 'plain'] }),
    countedTask('c', 'invalid-date', { contexts: ['@phone', 'errand'], tags: ['#deep', '#later'] }),
    countedTask('d', '2026-01-07T00:00:00.000Z', { contexts: ['@ghost'], tags: ['#ghost'], deletedAt: '2026-01-08T00:00:00.000Z' }),
    countedTask('e', '2026-01-02T00:00:00.000Z', {}),
    ...Array.from({ length: 12 }, (_, index) => countedTask(
        `bulk-${index}`,
        `2026-02-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
        { contexts: [`@ctx-${index % 9}`], tags: [`#tag-${index % 10}`] },
    )),
];

const previousSuggestions = (tasks: Task[]) => ({
    contexts: mergeSuggestedTokens(
        getRecentTaskTokens(tasks, (task) => task.contexts, 6, { prefix: '@' }),
        getFrequentTaskTokens(tasks, (task) => task.contexts, 6, { prefix: '@' }),
    ).slice(0, 8),
    tags: mergeSuggestedTokens(
        getRecentTaskTokens(tasks, (task) => task.tags, 6, { prefix: '#' }),
        getFrequentTaskTokens(tasks, (task) => task.tags, 6, { prefix: '#' }),
    ).slice(0, 8),
});

const renderSuggestions = (tasks: Task[]) => renderHook(() => useInboxProcessingState({
    tasks,
    projects: [],
    areas: [],
    settings: {},
})).result.current;

afterEach(() => {
    useTaskStore.setState({ _allTasks: [] });
    timestampReads = 0;
});

describe('useInboxProcessingState token suggestions', () => {
    it('reuses the store token statistics for the store task list without rereading timestamps', () => {
        useTaskStore.setState({ _allTasks: buildTasks() });
        const storeTasks = useTaskStore.getState().tasks;
        const derived = useTaskStore.getState().getDerivedState();
        const contextOrder = derived.contextTokenUsage.map((entry) => entry.token);
        const tagOrder = derived.tagTokenUsage.map((entry) => entry.token);
        timestampReads = 0;

        const result = renderSuggestions(storeTasks);

        expect(timestampReads).toBe(0);
        expect(derived.contextTokenUsage.map((entry) => entry.token)).toEqual(contextOrder);
        expect(derived.tagTokenUsage.map((entry) => entry.token)).toEqual(tagOrder);
        const expected = previousSuggestions(storeTasks);
        expect(result.suggestedContexts).toEqual(expected.contexts);
        expect(result.suggestedTags).toEqual(expected.tags);
    });

    it('computes suggestions from a task list that is not the store list', () => {
        useTaskStore.setState({ _allTasks: buildTasks() });
        const otherTasks = buildTasks().reverse();

        const result = renderSuggestions(otherTasks);

        const expected = previousSuggestions(otherTasks);
        expect(result.suggestedContexts).toEqual(expected.contexts);
        expect(result.suggestedTags).toEqual(expected.tags);
    });
});
