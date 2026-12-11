import { baseTextCollator } from './task-utils';
import { safeParseDate } from './date';
import { getSavedTaxonomyTokens, normalizeTaxonomyToken } from './taxonomy-catalog';
import type { AppSettings, Task } from './types';

type TaskTokenSelector = (task: Task) => readonly (string | null | undefined)[] | null | undefined;

export type TaskTokenUsage = {
    token: string;
    count: number;
    lastUsedAt: number;
};

type TaskTokenOptions = {
    prefix?: string;
    includeAncestors?: boolean;
};

const normalizeToken = (value: string | null | undefined): string => String(value || '').trim();

const matchesPrefix = (token: string, prefix?: string): boolean =>
    prefix ? token.startsWith(prefix) : true;

export const getTaskTokenUsageTimestamp = (task: Task): number =>
    safeParseDate(task.updatedAt)?.getTime()
    ?? safeParseDate(task.createdAt)?.getTime()
    ?? 0;


export const createTaskTokenUsageAccumulator = (options?: TaskTokenOptions) => {
    const prefix = options?.prefix;
    const usage = new Map<string, TaskTokenUsage>();

    return {
        add: (task: Task, selector: TaskTokenSelector, suppliedTimestamp?: number): void => {
            if (task.deletedAt) return;
            const tokens = selector(task) ?? [];
            if (tokens.length === 0) return;

            const taskTimestamp = suppliedTimestamp ?? getTaskTokenUsageTimestamp(task);
            const seenInTask = new Set<string>();

            tokens.forEach((rawToken) => {
                const token = normalizeToken(rawToken);
                if (!token || !matchesPrefix(token, prefix) || seenInTask.has(token)) return;
                seenInTask.add(token);

                const existing = usage.get(token);
                if (existing) {
                    existing.count += 1;
                    if (taskTimestamp > existing.lastUsedAt) {
                        existing.lastUsedAt = taskTimestamp;
                    }
                    return;
                }

                usage.set(token, { token, count: 1, lastUsedAt: taskTimestamp });
            });
        },
        toUsage: (): TaskTokenUsage[] => Array.from(usage.values()),
    };
};

export const collectTaskTokenUsage = (
    tasks: Task[],
    selector: TaskTokenSelector,
    options?: TaskTokenOptions
): TaskTokenUsage[] => {
    const accumulator = createTaskTokenUsageAccumulator(options);
    tasks.forEach((task) => accumulator.add(task, selector));
    return accumulator.toUsage();
};

export const getUsedTaskTokens = (
    tasks: Task[],
    selector: TaskTokenSelector,
    options?: TaskTokenOptions
): string[] => {


    const tokens = new Set<string>();
    tasks.forEach((task) => {
        if (task.deletedAt) return;
        (selector(task) ?? []).forEach((rawToken) => {
            const token = normalizeToken(rawToken);
            if (token && matchesPrefix(token, options?.prefix)) {
                tokens.add(token);
                if (options?.includeAncestors) {
                    for (let index = token.indexOf('/'); index !== -1; index = token.indexOf('/', index + 1)) {
                        tokens.add(token.slice(0, index));
                    }
                }
            }
        });
    });
    return Array.from(tokens).sort((a, b) => baseTextCollator.compare(a, b));
};

export const getUsedTaskTokensFromUsage = (usage: readonly TaskTokenUsage[]): string[] =>
    usage
        .map((entry) => entry.token)
        .sort((a, b) => baseTextCollator.compare(a, b));


export const getRetainedTaskContexts = (tasks: Task[]): string[] => Array.from(new Set(
    getUsedTaskTokens(tasks, (task) => task.contexts)
        .map((token) => token.replace(/^[@#＠]+/, '').trim())
        .filter(Boolean)
        .map((label) => `@${label}`),
)).sort((a, b) => baseTextCollator.compare(a, b));

export function getTaskTokenCatalog(tasks: Task[], taxonomy: AppSettings['taxonomy']) {
    const usedTags = getUsedTaskTokens(tasks, (task) => task.tags).map((token) => normalizeTaxonomyToken('tag', token)).filter(Boolean);
    return {
        contexts: [...getRetainedTaskContexts(tasks), ...getSavedTaxonomyTokens({ taxonomy }, 'context')],
        tags: [...usedTags, ...getSavedTaxonomyTokens({ taxonomy }, 'tag')],
    };
}

export function getTaskTokenPickerOptions(known: readonly string[], selected: Iterable<string>) {
    const options = new Map<string, { token: string; selected: boolean }>();
    const keyFor = (token: string) => token.trim().replace(/^[@#]/, '');
    for (const token of known) {
        const key = keyFor(token);
        if (key && !options.has(key)) options.set(key, { token, selected: false });
    }
    for (const token of selected) {
        const key = keyFor(token);
        if (key) options.set(key, { token, selected: true });
    }
    return [...options.values()].sort((a, b) => baseTextCollator.compare(keyFor(a.token), keyFor(b.token)));
}


export const getTaskContextMatches = (tokens: readonly string[], query: string, limit: number): string[] => {
    const needle = query.trim().replace(/^@/, '').toLowerCase();
    if (!needle || limit <= 0) return [];
    const quality = (token: string): number => {
        const label = token.slice(1).toLowerCase();
        return label === needle ? 0 : label.startsWith(needle) ? 1 : 2;
    };
    return Array.from(new Set(tokens))
        .filter((token) => token.startsWith('@') && token.slice(1).toLowerCase().includes(needle))
        .sort((a, b) => quality(a) - quality(b) || baseTextCollator.compare(a, b))
        .slice(0, limit);
};

export const getFrequentTaskTokens = (
    tasks: Task[],
    selector: TaskTokenSelector,
    limit: number,
    options?: TaskTokenOptions
): string[] =>
    getFrequentTaskTokensFromUsage(collectTaskTokenUsage(tasks, selector, options), limit);

export const getFrequentTaskTokensFromUsage = (
    usage: readonly TaskTokenUsage[],
    limit: number
): string[] =>
    [...usage]
        .sort((a, b) =>
            b.count - a.count
            || b.lastUsedAt - a.lastUsedAt
            || baseTextCollator.compare(a.token, b.token)
        )
        .slice(0, Math.max(0, limit))
        .map((entry) => entry.token);

export const getRecentTaskTokens = (
    tasks: Task[],
    selector: TaskTokenSelector,
    limit: number,
    options?: TaskTokenOptions
): string[] =>
    getRecentTaskTokensFromUsage(collectTaskTokenUsage(tasks, selector, options), limit);

export const getRecentTaskTokensFromUsage = (
    usage: readonly TaskTokenUsage[],
    limit: number
): string[] =>
    [...usage]
        .sort((a, b) =>
            b.lastUsedAt - a.lastUsedAt
            || b.count - a.count
            || baseTextCollator.compare(a.token, b.token)
        )
        .slice(0, Math.max(0, limit))
        .map((entry) => entry.token);
