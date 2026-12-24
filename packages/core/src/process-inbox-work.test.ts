import { afterEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ tokenLists: 0, parseOptions: 0 }));
vi.mock('./task-token-usage', async (original) => {
    const actual = await original<typeof import('./task-token-usage')>();
    const collectTaskTokenUsage: typeof actual.collectTaskTokenUsage = (...input) => { work.tokenLists += 1; return actual.collectTaskTokenUsage(...input); };
    return { ...actual, collectTaskTokenUsage };
});
vi.mock('./quick-add', async (original) => {
    const actual = await original<typeof import('./quick-add')>();
    const buildQuickAddParseOptions: typeof actual.buildQuickAddParseOptions = (...input) => { work.parseOptions += 1; return actual.buildQuickAddParseOptions(...input); };
    return { ...actual, buildQuickAddParseOptions };
});

import { createProcessInboxTitleParser, getProcessInboxTokenPools } from './process-inbox-model';
import { createTaskSimilarityIndex, findSimilarTasks } from './task-similarity';
import type { Task } from './types';

const NOW = '2026-12-24T09:00:00.000Z';
const task = (id: string, title: string, patch: Partial<Task> = {}): Task => ({
    id, title, status: 'inbox', tags: ['#home'], contexts: ['@desk'], createdAt: NOW, updatedAt: NOW, ...patch,
});
const preparedTitles = (run: () => void): string[] => {
    const prepared: string[] = [];
    const normalize = String.prototype.normalize;
    const spy = vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form?: string) {
        if (form === 'NFKD') prepared.push(String(this));
        return normalize.call(this, form);
    });
    try { run(); } finally { spy.mockRestore(); }
    return prepared;
};

afterEach(() => { work.tokenLists = 0; work.parseOptions = 0; });

describe('Process Inbox work per step', () => {
    it('prepares each title once and prepares only a changed task again', () => {
        const tasks = [task('a', 'Résumé review'), task('b', 'Book dentist appointment'), task('c', 'Call Ana')];
        expect(preparedTitles(() => { createTaskSimilarityIndex(tasks); })).toEqual(['Résumé review', 'Book dentist appointment', 'Call Ana']);

        const edited = [tasks[0], { ...tasks[1], title: 'Résumé  Review' }, tasks[2], task('d', 'Call Ben')];
        let index = createTaskSimilarityIndex([]);
        expect(preparedTitles(() => { index = createTaskSimilarityIndex(edited); })).toEqual(['Résumé  Review', 'Call Ben']);
        expect(findSimilarTasks(index, 'resume review', 'd').map((match) => match.id)).toEqual(['a', 'b']);
    });

    it('leaves a task out once it is deleted, although it was prepared before', () => {
        const kept = task('a', 'Call Ana');
        createTaskSimilarityIndex([kept]);
        expect(findSimilarTasks(createTaskSimilarityIndex([{ ...kept, deletedAt: NOW }]), 'Call Ana', 'x')).toEqual([]);
    });

    it('builds the context and tag lists once for the same tasks', () => {
        const tasks = [task('a', 'Call Ana')];
        const first = getProcessInboxTokenPools(tasks);
        expect(getProcessInboxTokenPools(tasks)).toEqual(first);
        expect(work.tokenLists).toBe(2);
        expect(getProcessInboxTokenPools([...tasks, task('b', 'Call Ben', { contexts: ['@phone'] })]).contexts).toEqual(['@desk', '@phone']);
        expect(work.tokenLists).toBe(4);
    });

    it('builds the parse options at the first title, and only once', () => {
        const parse = createProcessInboxTitleParser({ settings: undefined, tasks: [task('a', 'Call Ana')], people: [], projects: [], areas: [] });
        expect(work.parseOptions).toBe(0);
        expect(parse('Call Ben @desk').title).toBe(parse('Call Ben @desk').title);
        expect(work.parseOptions).toBe(1);
    });
});
