import { describe, expect, it } from 'vitest';
import { buildInboxClarifyInput, buildTaskBreakdownInput, buildTaskClarifyInput, getAIAreaCandidates, getTaskAIProjectContext } from '../ai-task-actions';
import { en } from '../i18n/locales/en';
import { getWeeklyReviewBuckets } from '../review-utils';
import type { Project, Task } from '../types';
import { createAIProvider } from './ai-service';
import type { AIProvider, AIProviderId } from './types';

const LONG_AGO = '2020-01-01T00:00:00.000Z';
const DATES = { startTime: '2020-02-01', dueDate: '2020-03-01', reviewAt: '2020-04-01' };

const createTask = (id: string, overrides: Partial<Task>): Task => ({
    id,
    title: `Title of ${id}`,
    description: `Notes of ${id}`,
    status: 'next',
    contexts: [`@${id}`],
    tags: [`#${id}`],
    checklist: [{ id: `checklist-${id}`, title: `Checklist of ${id}`, isCompleted: false }],
    assignedTo: `Person of ${id}`,
    location: `Location of ${id}`,
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
    ...DATES,
    ...overrides,
});

const createProject = (id: string): Project => ({
    id,
    title: `Title of ${id}`,
    supportNotes: `Notes of ${id}`,
    status: 'active',
    color: '#000000',
    order: 0,
    tagIds: [],
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
    dueDate: DATES.dueDate,
    reviewAt: DATES.reviewAt,
});

const tasks = [
    createTask('open-task', { projectId: 'open-project' }),
    createTask('sibling-task', { projectId: 'open-project', status: 'waiting' }),
    createTask('distant-task', { projectId: 'distant-project' }),
];
const [openTask] = tasks as [Task, Task, Task];
const projects = [createProject('open-project'), createProject('distant-project')];
const areas = getAIAreaCandidates([{ id: 'area-id', name: 'Area name' }]);
const contexts = tasks.flatMap((task) => task.contexts);
const tags = tasks.flatMap((task) => task.tags);
const projectContext = getTaskAIProjectContext({ projectId: openTask.projectId, projects, tasks, taskId: openTask.id });

const NOTICE = {
    ownTask: 'the title, notes and dates of your task',
    otherItems: 'the titles, status, dates and IDs of other tasks and projects',
    contextsAndTags: 'the names of all your contexts and tags',
    areas: 'the names and IDs of areas',
};

type RequestKind = { send: (provider: AIProvider) => Promise<unknown>; dataNamedInNotice: Record<string, string> };

const SCHEDULE = {
    'schedule.startTime': NOTICE.ownTask,
    'schedule.dueDate': NOTICE.ownTask,
    'schedule.reviewAt': NOTICE.ownTask,
};
const PROJECT = { 'project.title': NOTICE.otherItems, 'project.tasks[]': NOTICE.otherItems };
const AREAS = { 'areaCandidates[].id': NOTICE.areas, 'areaCandidates[].name': NOTICE.areas };

const REQUEST_KINDS: Record<string, RequestKind> = {
    'clarifyTask for a task in a project': {
        send: (provider) => provider.clarifyTask(buildTaskClarifyInput({ title: openTask.title, tasks, task: openTask, merged: {}, projectContext, areas })),
        dataNamedInNotice: { title: NOTICE.ownTask, 'contexts[]': NOTICE.contextsAndTags, ...SCHEDULE, ...PROJECT },
    },
    'clarifyTask for a task without a project': {
        send: (provider) => provider.clarifyTask(buildTaskClarifyInput({ title: openTask.title, tasks, task: openTask, merged: {}, projectContext: null, areas })),
        dataNamedInNotice: { title: NOTICE.ownTask, 'contexts[]': NOTICE.contextsAndTags, ...SCHEDULE, ...AREAS },
    },
    'clarifyTask in Process Inbox': {
        send: (provider) => provider.clarifyTask(buildInboxClarifyInput({ title: openTask.title, task: openTask, contextPool: contexts, selectedContexts: [], areas })),
        dataNamedInNotice: { title: NOTICE.ownTask, 'contexts[]': NOTICE.contextsAndTags, ...AREAS },
    },
    breakDownTask: {
        send: (provider) => provider.breakDownTask(buildTaskBreakdownInput({ title: openTask.title, description: openTask.description ?? '', projectContext })),
        dataNamedInNotice: { title: NOTICE.ownTask, description: NOTICE.ownTask, ...PROJECT },
    },
    analyzeReview: {
        send: (provider) => provider.analyzeReview({ items: getWeeklyReviewBuckets(tasks, projects, { weekStart: 'monday' }).staleItems }),
        dataNamedInNotice: {
            '[].id': NOTICE.otherItems,
            '[].title': NOTICE.otherItems,
            '[].status': NOTICE.otherItems,
            '[].daysStale': NOTICE.otherItems,
            '[].startTime': NOTICE.otherItems,
            '[].dueDate': NOTICE.otherItems,
            '[].reviewAt': NOTICE.otherItems,
        },
    },
    predictMetadata: {
        send: (provider) => provider.predictMetadata({ title: `${openTask.title}\n${openTask.description}`, contexts, tags, areas }),
        dataNamedInNotice: { title: NOTICE.ownTask, 'contextCandidates[]': NOTICE.contextsAndTags, 'tagCandidates[]': NOTICE.contextsAndTags, ...AREAS },
    },
};

const PROVIDERS: AIProviderId[] = ['openai', 'openai-compatible', 'anthropic', 'gemini'];

const captureRequestBody = async (provider: AIProviderId, send: RequestKind['send']): Promise<unknown> => {
    const bodies: string[] = [];
    const fetcher = (async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response('{"error":{"message":"captured"}}', { status: 400 });
    }) as typeof fetch;
    await send(createAIProvider({ provider, apiKey: 'test', model: 'test-model', endpoint: 'https://ai.example.com/v1', fetcher })).catch(() => undefined);
    return JSON.parse(bodies[0] ?? 'null');
};

const collectStrings = (value: unknown): string[] => {
    if (typeof value === 'string') return [value];
    return value && typeof value === 'object' ? Object.values(value).flatMap(collectStrings) : [];
};

const isTaskData = (line: string): boolean => {
    try {
        JSON.parse(line);
        return line.includes('Title of');
    } catch {
        return false;
    }
};

const collectKeys = (value: unknown, path = ''): string[] => {
    if (Array.isArray(value)) return value.flatMap((item) => collectKeys(item, `${path}[]`));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([name, item]) => collectKeys(item, path ? `${path}.${name}` : name));
    return [path];
};

describe('the AI consent notice', () => {
    it('knows every request kind of the provider', () => {
        const provider = createAIProvider({ provider: 'openai', apiKey: 'test', model: 'test-model' });
        expect(Object.keys(provider).sort()).toEqual(['analyzeReview', 'breakDownTask', 'clarifyTask', 'predictMetadata']);
    });

    describe.each(PROVIDERS)('%s', (provider) => {
        it.each(Object.entries(REQUEST_KINDS))('covers all data that %s sends', async (_name, { send, dataNamedInNotice }) => {
            const lines = collectStrings(await captureRequestBody(provider, send)).flatMap((text) => text.split('\n'));
            const [payload, ...otherPayloads] = lines.filter(isTaskData);
            const promptWithoutPayload = lines.filter((line) => !isTaskData(line)).join('\n');

            expect(otherPayloads).toEqual([]);
            expect([...new Set(collectKeys(JSON.parse(payload ?? 'null')))].sort()).toEqual(Object.keys(dataNamedInNotice).sort());
            expect(promptWithoutPayload).not.toMatch(/(Title|Notes|Checklist|Person|Location) of|open-task|sibling-task|distant-task|area-id|Area name/);
        });
    });

    it.each([
        'settings.aiConsentDescription',
        'settings.aiMobile.aiAssistantPrivacyPromptForProvider',
        'settings.aiMobile.toUseAiAssistantYourTaskTextAndOptionalNotes',
    ] as const)('%s names all data that the requests send', (textId) => {
        const namedData = new Set(Object.values(REQUEST_KINDS).flatMap(({ dataNamedInNotice }) => Object.values(dataNamedInNotice)));
        expect([...namedData].sort()).toEqual(Object.values(NOTICE).sort());
        for (const data of namedData) expect(en[textId]).toContain(data);
    });
});
