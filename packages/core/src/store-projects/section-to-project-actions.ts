import { clearDerivedCache } from '../store-settings';
import { getNextDataChangeAt, nextRevision, persist } from '../store-helpers';
import { logInfo } from '../logger';
import {
    isSectionToProjectSourceEditable,
    planSectionToProject,
    sameSectionToProjectValue as same,
} from '../section-to-project';
import type { PreparedSectionToProject } from '../section-to-project';
import type { Project, Section, Task } from '../types';
import type { ProjectActionContext, SectionToProjectActions } from './shared';
import { changeTimeAfter } from '../sync-revision';

type Rows = { _allProjects: Project[]; _allSections: Section[]; _allTasks: Task[] };

const RELEASE_CHECK = 'v1.4.0/section-convert-project';

const fail = (reason: 'conflict' | 'save-failed' | 'invalid') => ({
    success: false as const,
    reason,
    error: reason === 'save-failed'
        ? 'Section conversion could not be saved'
        : reason === 'invalid' ? 'Invalid section conversion' : 'Section conversion conflicts with current data',
});

const one = <T extends { id: string }>(rows: readonly T[], id: string): T | undefined => {
    const matches = rows.filter((row) => row.id === id);
    return matches.length === 1 ? matches[0] : undefined;
};

const taskAssignment = (task: Task) => ({
    projectId: task.projectId,
    sectionId: task.sectionId,
    areaId: task.areaId,
    order: task.order,
    orderNum: task.orderNum,
});

const sameAssignment = (left: Task, right: Task): boolean => same(taskAssignment(left), taskAssignment(right));

const isGone = (task: Task): boolean => Boolean(task.deletedAt || task.purgedAt);

const tasksStillConverted = (state: Rows, command: PreparedSectionToProject): boolean =>
    !state._allTasks.some((task) => task.sectionId === command.sectionId && !task.purgedAt)
    && command.tasks.every(({ after }) => {
        const task = one(state._allTasks, after.id);
        return task && !isGone(task) && sameAssignment(task, after);
    })
    && command.detachedTasks.every(({ after }) => {
        const task = one(state._allTasks, after.id);
        return task && Boolean(task.deletedAt) && !task.purgedAt && task.sectionId === undefined;
    });

const hasConvertedFootprint = (state: Rows, command: PreparedSectionToProject): boolean => {
    const project = one(state._allProjects, command.projectId);
    const section = one(state._allSections, command.sectionId);
    return Boolean(project && section && same(project, command.project) && same(section, command.section.after))
        && tasksStillConverted(state, command);
};

const hasUndoneFootprint = (state: Rows, receipt: PreparedSectionToProject): boolean => {
    const project = one(state._allProjects, receipt.projectId);
    const section = one(state._allSections, receipt.sectionId);
    if (!project || !project.deletedAt || (project.rev ?? 0) < nextRevision(receipt.project.rev)
        || !section || section.deletedAt || (section.rev ?? 0) < nextRevision(receipt.section.after.rev)
        || !same(section, { ...receipt.section.before, updatedAt: section.updatedAt, rev: section.rev, revBy: section.revBy })) {
        return false;
    }
    return receipt.tasks.every(({ before, after }) => {
        const task = one(state._allTasks, before.id);
        return task && !isGone(task) && (task.rev ?? 0) >= nextRevision(after.rev) && sameAssignment(task, before);
    }) && receipt.detachedTasks.every(({ before, after }) => {
        const task = one(state._allTasks, before.id);
        return task && Boolean(task.deletedAt) && !task.purgedAt && (task.rev ?? 0) >= nextRevision(after.rev) && task.sectionId === before.sectionId;
    });
};

const canUndo = (state: Rows, receipt: PreparedSectionToProject): boolean => {
    const project = one(state._allProjects, receipt.projectId);
    const section = one(state._allSections, receipt.sectionId);
    const movedIds = new Set(receipt.tasks.map(({ after }) => after.id));
    return Boolean(project && section && same(project, receipt.project) && same(section, receipt.section.after))
        && isSectionToProjectSourceEditable(one(state._allProjects, receipt.sourceProjectId))
        && movedIds.size === receipt.tasks.length
        && !state._allTasks.some((task) => task.projectId === receipt.projectId && !isGone(task) && !movedIds.has(task.id))
        && !state._allSections.some((row) => row.projectId === receipt.projectId && !row.deletedAt)
        && tasksStillConverted(state, receipt);
};

const logConfirmed = (operation: 'convert' | 'undo', command: PreparedSectionToProject) => {
    logInfo(operation === 'convert' ? 'Section converted to project' : 'Section to project undone', {
        scope: 'store',
        category: 'storage',
        force: true,
        context: {
            releaseCheck: RELEASE_CHECK,
            operation,
            outcome: 'confirmed',
            count: command.tasks.length,
            detached: command.detachedTasks.length,
        },
    });
};

export const createSectionToProjectActions = ({
    set,
    get,
    debouncedSave,
    flushPendingSave,
}: ProjectActionContext): SectionToProjectActions => {
    const settle = async (outcome: 'applied' | 'replayed' | 'conflict'): Promise<'ok' | 'conflict' | 'save-failed'> => {
        if (outcome === 'conflict') return 'conflict';
        try {
            if (outcome === 'replayed' && get().persistenceFailure) await get().retryPersistence();
            else await flushPendingSave();
            return 'ok';
        } catch {
            return 'save-failed';
        }
    };

    return {
        convertSectionToProject: async (command) => {
            if (!command || !command.sectionId || !command.sourceProjectId || !command.projectId) return fail('invalid');
            let outcome: 'applied' | 'replayed' | 'conflict' = 'conflict';
            set((state) => {
                if (hasConvertedFootprint(state, command)) {
                    outcome = 'replayed';
                    return state;
                }
                if ((state.settings.deviceId ?? null) !== command.deviceIdBefore
                    || (command.deviceIdBefore === null ? !command.deviceIdToInitialize : command.deviceIdToInitialize !== null)) {
                    return state;
                }
                const planned = planSectionToProject(state, command.sectionId, command.projectId, command.preparedAt,
                    command.deviceIdBefore, command.deviceIdToInitialize);
                if (!planned.ok || !same(planned.command, command)) return state;
                const changed = new Map<string, Task>();
                for (const { after } of [...command.tasks, ...command.detachedTasks]) changed.set(after.id, after);
                if (changed.size !== command.tasks.length + command.detachedTasks.length) return state;
                const tasks = state._allTasks.map((task) => changed.get(task.id) ?? task);
                const projects = [...state._allProjects, command.project];
                const sections = state._allSections.map((row) => (row.id === command.sectionId ? command.section.after : row));
                const settings = command.deviceIdToInitialize
                    ? { ...state.settings, deviceId: command.deviceIdToInitialize }
                    : state.settings;
                clearDerivedCache();
                persist(set, debouncedSave, state, {
                    tasks,
                    projects,
                    sections,
                    ...(settings !== state.settings ? { settings } : {}),
                });
                outcome = 'applied';
                return {
                    _allTasks: tasks,
                    _allProjects: projects,
                    _allSections: sections,
                    settings,
                    lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt),
                };
            });
            const settled = await settle(outcome);
            if (settled !== 'ok') return fail(settled);
            if (!hasConvertedFootprint(get(), command)) return fail('conflict');
            logConfirmed('convert', command);
            return {
                success: true,
                receipt: command,
                sectionId: command.sectionId,
                sourceProjectId: command.sourceProjectId,
                projectId: command.projectId,
            };
        },

        undoSectionToProject: async (receipt) => {
            if (!receipt || !receipt.sectionId || !receipt.sourceProjectId || !receipt.projectId) return fail('invalid');
            let outcome: 'applied' | 'replayed' | 'conflict' = 'conflict';
            set((state) => {
                if (hasUndoneFootprint(state, receipt)) {
                    outcome = 'replayed';
                    return state;
                }
                const deviceId = state.settings.deviceId;
                if (!deviceId || !canUndo(state, receipt)) return state;
                const now = new Date().toISOString();
                const stamp = (row: Task | Project | Section) => ({ updatedAt: changeTimeAfter(now, row), revBy: deviceId, rev: nextRevision(row.rev) });
                const liveBefore = new Map(receipt.tasks.map(({ before }) => [before.id, before]));
                const detachedBefore = new Map(receipt.detachedTasks.map(({ before }) => [before.id, before]));
                const tasks = state._allTasks.map((task) => {
                    const live = liveBefore.get(task.id);
                    if (live) return { ...task, ...taskAssignment(live), ...stamp(task) };
                    const detached = detachedBefore.get(task.id);
                    if (detached) return { ...task, sectionId: detached.sectionId, ...stamp(task) };
                    return task;
                });
                const projects = state._allProjects.map((project) => (project.id === receipt.projectId
                    ? { ...project, deletedAt: now, ...stamp(project) }
                    : project));
                const sections = state._allSections.map((row) => (row.id === receipt.sectionId
                    ? { ...row, deletedAt: undefined, ...stamp(row) }
                    : row));
                clearDerivedCache();
                persist(set, debouncedSave, state, { tasks, projects, sections });
                outcome = 'applied';
                return {
                    _allTasks: tasks,
                    _allProjects: projects,
                    _allSections: sections,
                    lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt),
                };
            });
            const settled = await settle(outcome);
            if (settled !== 'ok') return fail(settled);
            if (!hasUndoneFootprint(get(), receipt)) return fail('conflict');
            logConfirmed('undo', receipt);
            return { success: true, sectionId: receipt.sectionId, sourceProjectId: receipt.sourceProjectId };
        },
    };
};
