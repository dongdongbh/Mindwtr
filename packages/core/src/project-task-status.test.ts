import { afterEach, describe, expect, it } from 'vitest';
import { isSomedayProjectDefault, planCaptureTask } from './capture';
import { parseProjectNextActionInput, parseQuickAdd } from './quick-add';
import { getSequentialProjectTaskCues } from './project-utils';
import { resolveNewProjectTaskStatus } from './project-task-status';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { mergeAppData } from './sync';
import { sanitizeAppDataForRemote } from './sync-helpers';
import { mockAppData } from './sync-test-utils';
import { getSequentialFirstTaskIds, getTaskFocusEligibility, isSequentialChainStatus } from './task-utils';
import type { AppData, AppSettings, Project, Task } from './types';

const at = '2026-12-20T08:00:00.000Z';
const project: Project = { id: 'p', title: 'Paint', status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: at, updatedAt: at };
const settingsWith = (value: unknown) => ({ gtd: { defaultProjectTaskStatus: value } }) as AppSettings;

describe('status of a task added inside a project', () => {
    it.each([
        ['no settings at all', {} as AppSettings, 'next'],
        ['no value', { gtd: {} } as AppSettings, 'next'],
        ['next', settingsWith('next'), 'next'],
        ['someday', settingsWith('someday'), 'someday'],
        ['a value from a later version', settingsWith('waiting'), 'next'],
        ['a damaged value', settingsWith(3), 'next'],
    ] as const)('reads %s', (_label, settings, expected) => {
        expect(resolveNewProjectTaskStatus(settings)).toBe(expected);
    });

    const plan = (text: string, extra: Partial<Parameters<typeof planCaptureTask>[0]> = {}) => {
        const result = planCaptureTask({
            parsed: parseQuickAdd(text, [project], new Date(at), []),
            rawInput: text,
            projects: [project],
            initialProps: { projectId: 'p', status: resolveNewProjectTaskStatus(settingsWith('someday')) },
            statusIsProjectDefault: true,
            ...extra,
        });
        if (!result.success) throw new Error(result.reason);
        return result;
    };

    it('uses the setting for a plain title', () => {
        expect(plan('Buy brushes').props).toMatchObject({ projectId: 'p', status: 'someday' });
        expect(plan('Buy brushes', { initialProps: { projectId: 'p', status: resolveNewProjectTaskStatus({}) } }).props.status).toBe('next');
    });

    it.each(['next', 'waiting', 'someday', 'inbox', 'reference'] as const)('lets a typed /%s win', (status) => {
        expect(plan(`Buy brushes /${status}`).props.status).toBe(status);
    });

    it('lets a status picked in the add window win', () => {
        expect(plan('Buy brushes', { extraProps: { status: 'waiting' } }).props.status).toBe('waiting');
        expect(plan('Buy brushes', { extraProps: { status: 'someday' }, starNewTask: true }).props.status).toBe('someday');
    });

    it('makes a task starred for today a Next action', () => {
        expect(plan('Buy brushes', { starNewTask: true }).props).toMatchObject({ status: 'next', isFocusedToday: true });
        expect(plan('Buy brushes /*').props).toMatchObject({ status: 'next', isFocusedToday: true });
    });

    it('leaves a starred Someday preset that is not the project default alone', () => {
        const result = plan('Learn piano', { initialProps: { status: 'someday' }, statusIsProjectDefault: undefined, starNewTask: true });
        expect(result.props.status).toBe('someday');
    });

    it('does not apply when the task is moved out of the project in the add window', () => {
        expect(plan('Buy brushes', { destination: { kind: 'none' }, areas: [], sections: [] }).props.status).toBe('next');
    });

    it('still applies when the add window names another project', () => {
        const other = plan('Buy brushes +Garage');
        expect(other.props.status).toBe('someday');
    });

    it.each([
        ['a typed start date', 'Buy brushes /start:2027-03-01', 'startTime'],
        ['a typed due date', 'Buy brushes /due:2027-03-01', 'dueDate'],
        ['a date in the title', 'Buy brushes tomorrow', 'dueDate'],
    ] as const)('makes a task with %s a Next action', (_label, text, field) => {
        const { props } = plan(text, { parsed: parseQuickAdd(text, [project], new Date(at), [], { naturalLanguageDates: true }) });
        expect(props[field]).toEqual(expect.any(String));
        expect(props.status).toBe('next');
    });

    it('makes a task with a picked date a Next action', () => {
        for (const field of ['startTime', 'dueDate'] as const) {
            const result = planCaptureTask({ parsed: parseQuickAdd('Buy brushes', [project], new Date(at), []), rawInput: 'Buy brushes', projects: [project],
                initialProps: { projectId: 'p', status: 'someday' }, statusIsProjectDefault: true },
            { transformProps: (props) => ({ ...props, [field]: '2027-03-01' }) });
            expect(result).toMatchObject({ success: true, props: { status: 'next', [field]: '2027-03-01' } });
        }
    });

    it('keeps Someday with only a review date', () => {
        const { props } = plan('Buy brushes /review:2027-03-01');
        expect(props.reviewAt).toContain('2027-03-01');
        expect(props.status).toBe('someday');
    });

    it('keeps an explicit Someday that also has a date', () => {
        expect(plan('Buy brushes /someday /start:2027-03-01 /due:2027-03-02').props.status).toBe('someday');
        expect(plan('Buy brushes /due:2027-03-02', { extraProps: { status: 'someday' } }).props.status).toBe('someday');
    });

    it.each([
        ['a plain title', 'Buy brushes', {}, 'someday', true],
        ['a typed Someday', 'Buy brushes /someday', {}, 'someday', false],
        ['a picked Someday', 'Buy brushes', { extraProps: { status: 'someday' } }, 'someday', false],
        ['a task saved as Next because of its star', 'Buy brushes', {}, 'next', false],
        ['a window opened with its own Someday', 'Buy brushes', { statusIsProjectDefault: undefined }, 'someday', false],
    ] as const)('knows whether a saved Someday is only the default: %s', (_label, text, extra, savedStatus, expected) => {
        const input = { parsed: parseQuickAdd(text, [project], new Date(at), []), statusIsProjectDefault: true, ...extra };
        expect(isSomedayProjectDefault(input, savedStatus)).toBe(expected);
    });

    it('never changes the answer to "What is the next action?"', () => {
        expect(parseProjectNextActionInput('Buy brushes', { projectId: 'p', projects: [project] }).props.status).toBe('next');
    });
});

describe('Someday task in a sequential project', () => {
    const sequential: Project = { ...project, isSequential: true };
    const task = (id: string, status: Task['status'], order: number): Task => ({ id, title: id, status, projectId: 'p', order, orderNum: order,
        taskMode: 'task', tags: [], contexts: [], pushCount: 0, isFocusedToday: false, createdAt: at, updatedAt: at });

    it('does not block the Next step after it', () => {
        const tasks = [task('later', 'someday', 0), task('step', 'next', 1), task('after', 'next', 2)];
        expect(isSequentialChainStatus('someday')).toBe(false);
        const chain = tasks.filter((entry) => isSequentialChainStatus(entry.status));
        expect([...getSequentialFirstTaskIds(chain, new Set(['p']))]).toEqual(['step']);
        expect([...getSequentialProjectTaskCues(sequential, tasks, [])]).toEqual([['step', 'available'], ['after', 'later']]);
        const eligibility = (id: string) => getTaskFocusEligibility(tasks.find((entry) => entry.id === id)!, { tasks, projects: [sequential], sections: [], now: new Date(at) });
        expect(eligibility('step').eligible).toBe(true);
        expect(eligibility('after')).toEqual({ eligible: false, reason: 'sequential' });
    });
});

const OLD = '2026-12-20T10:00:00.000Z';
const NEW = '2026-12-20T11:00:00.000Z';
const device = (value: unknown, stamp: string, gtd: Record<string, unknown> = { focusTaskLimit: 3 }): AppData => ({
    ...mockAppData(),
    settings: {
        gtd: { ...gtd, ...(value === undefined ? {} : { defaultProjectTaskStatus: value }) } as AppSettings['gtd'],
        syncPreferences: { gtd: true },
        syncPreferencesUpdatedAt: { gtd: stamp },
    },
});
const statusOf = (data: AppData) => data.settings.gtd?.defaultProjectTaskStatus;
const V140_MERGE_OUTPUT = (stamp: string): AppData => ({ ...mockAppData(), settings: {
    gtd: { focusTaskLimit: 3 }, syncPreferences: { gtd: true }, syncPreferencesUpdatedAt: { gtd: stamp }, savedFilters: [],
} });

describe('syncing the status of new project tasks', () => {
    it('uploads the value and takes the newer choice on both sides', () => {
        expect(sanitizeAppDataForRemote(device('someday', NEW)).settings.gtd).toEqual({ focusTaskLimit: 3, defaultProjectTaskStatus: 'someday' });
        for (const [older, newer] of [['next', 'someday'], ['someday', 'next']] as const) {
            expect(statusOf(mergeAppData(device(older, OLD), device(newer, NEW)))).toBe(newer);
            expect(statusOf(mergeAppData(device(newer, NEW), device(older, OLD)))).toBe(newer);
        }
    });

    it('adds no field when neither device has a value', () => {
        const merged = mergeAppData(device(undefined, OLD), device(undefined, NEW));
        expect('defaultProjectTaskStatus' in (merged.settings.gtd ?? {})).toBe(false);
    });

    it.each(['waiting', '', 3, null, { status: 'someday' }])('keeps the local value when the newer device sends %j', (unknown) => {
        expect(statusOf(mergeAppData(device('someday', OLD), device(unknown, NEW)))).toBe('someday');
        const merged = mergeAppData(device(undefined, OLD), device(unknown, NEW));
        expect('defaultProjectTaskStatus' in (merged.settings.gtd ?? {})).toBe(false);
    });

    it.each(['next', 'someday'] as const)('keeps %s through repeated merges with a 1.4.0 device that drops the field', (value) => {
        for (const stamp of [OLD, NEW]) {
            let current = device(value, OLD);
            for (let round = 0; round < 3; round += 1) {
                current = mergeAppData(current, V140_MERGE_OUTPUT(stamp));
                expect(statusOf(current)).toBe(value);
                expect(statusOf(mergeAppData(V140_MERGE_OUTPUT(stamp), current))).toBe(value);
            }
        }
    });

    it.each([['next', 'someday'], ['someday', 'next']] as const)('ends equal on two devices when a 1.4.0 device passed on the change from %s to %s without the field', (before, after) => {
        const changed = device(after, NEW);
        const behind = mergeAppData(device(before, OLD), V140_MERGE_OUTPUT(NEW));
        const first = mergeAppData(changed, behind);
        const second = mergeAppData(behind, first);
        expect(statusOf(second)).toBe(statusOf(first));
        expect(statusOf(mergeAppData(first, second))).toBe(statusOf(first));
    });
});

describe('existing tasks', () => {
    afterEach(async () => { await flushPendingSave(); resetForTests(); });

    it('do not change when the setting changes', async () => {
        const task: Task = { id: 't', title: 'Old task', status: 'next', projectId: 'p', taskMode: 'task', tags: [], contexts: [],
            pushCount: 0, isFocusedToday: false, createdAt: at, updatedAt: at, rev: 1 };
        let data: AppData = { ...mockAppData(), tasks: [task], projects: [project] };
        setStorageAdapter({ getData: async () => data, saveData: async (next) => { data = next; } });
        await useTaskStore.getState().fetchData({ throwOnError: true });
        const before = JSON.stringify(useTaskStore.getState()._allTasks);
        await useTaskStore.getState().updateSettings({ gtd: { defaultProjectTaskStatus: 'someday' } });
        expect(JSON.stringify(useTaskStore.getState()._allTasks)).toBe(before);
        expect(resolveNewProjectTaskStatus(useTaskStore.getState().settings)).toBe('someday');
    });
});
