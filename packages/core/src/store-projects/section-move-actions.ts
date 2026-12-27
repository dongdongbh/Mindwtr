import { clearDerivedCache } from '../store-settings';
import { getNextDataChangeAt, nextRevision, persist } from '../store-helpers';
import { logInfo } from '../logger';
import { planSectionMoveToProject, sameSectionMoveToProjectValue } from '../section-move-to-project';
import type { PreparedSectionMoveToProject } from '../section-move-to-project';
import type { Project, Section, Task } from '../types';
import type { ProjectActionContext, SectionMoveActions } from './shared';
import { changeTimeAfter } from '../sync-revision';

const fail = (reason: 'conflict' | 'save-failed' | 'invalid') => ({
    success: false as const,
    reason,
    error: reason === 'save-failed'
        ? 'Section move could not be saved'
        : reason === 'invalid'
            ? 'Invalid section move'
            : 'Section move conflicts with current data',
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

const sameAssignment = (left: Task, right: Task): boolean =>
    sameSectionMoveToProjectValue(taskAssignment(left), taskAssignment(right));

const isEditableProject = (project: Project | undefined): project is Project =>
    Boolean(project && !project.deletedAt && !project.purgedAt && project.status !== 'archived'
        && !project.archivedAt && !project.cancelledAt);

const hasMovedFootprint = (
    state: { _allProjects: Project[]; _allSections: Section[]; _allTasks: Task[] },
    command: PreparedSectionMoveToProject,
): boolean => {
    const section = one(state._allSections, command.sectionId);
    const movedIds = new Set(command.tasks.map(({ before }) => before.id));
    if (!section || !sameSectionMoveToProjectValue(section, command.section.after)
        || !one(state._allProjects, command.destinationProjectId)
        || state._allTasks.some((task) => task.sectionId === command.sectionId && !task.purgedAt && !movedIds.has(task.id))) {
        return false;
    }
    const liveMatch = command.tasks.every(({ after }) => {
        const task = one(state._allTasks, after.id);
        return task && !task.deletedAt && !task.purgedAt && sameAssignment(task, after);
    });
    if (!liveMatch) return false;
    return command.detachedTasks.every(({ after }) => {
        const task = one(state._allTasks, after.id);
        return task && Boolean(task.deletedAt) && !task.purgedAt && task.sectionId === undefined;
    });
};

const hasUndoneFootprint = (
    state: { _allProjects: Project[]; _allSections: Section[]; _allTasks: Task[] },
    receipt: PreparedSectionMoveToProject,
): boolean => {
    const section = one(state._allSections, receipt.sectionId);
    if (!section || section.deletedAt
        || section.projectId !== receipt.sourceProjectId
        || section.order !== receipt.section.before.order
        || (section.rev ?? 0) < nextRevision(receipt.section.after.rev)) {
        return false;
    }
    const restoredSection = {
        ...receipt.section.after,
        projectId: receipt.sourceProjectId,
        order: receipt.section.before.order,
        updatedAt: section.updatedAt,
        rev: section.rev,
        revBy: section.revBy,
    };
    if (!sameSectionMoveToProjectValue(section, restoredSection)) return false;
    const expectedIds = new Set([
        ...receipt.tasks.map(({ before }) => before.id),
        ...receipt.detachedTasks.map(({ before }) => before.id),
    ]);
    if (state._allTasks.some((task) => task.sectionId === receipt.sectionId && !task.purgedAt && !expectedIds.has(task.id))) {
        return false;
    }
    const liveMatch = receipt.tasks.every(({ before, after }) => {
        const task = one(state._allTasks, before.id);
        return task && !task.deletedAt && !task.purgedAt
            && (task.rev ?? 0) >= nextRevision(after.rev)
            && sameAssignment(task, before);
    });
    if (!liveMatch) return false;
    return receipt.detachedTasks.every(({ before, after }) => {
        const task = one(state._allTasks, before.id);
        return task && Boolean(task.deletedAt) && !task.purgedAt
            && (task.rev ?? 0) >= nextRevision(after.rev)
            && task.sectionId === before.sectionId;
    });
};

export const createSectionMoveActions = ({
    set,
    get,
    debouncedSave,
    flushPendingSave,
}: ProjectActionContext): SectionMoveActions => ({
    moveSectionToProject: async (command) => {
        if (!command || !command.sectionId || !command.sourceProjectId || !command.destinationProjectId) {
            return fail('invalid');
        }
        let outcome: 'applied' | 'replayed' | 'conflict' = 'conflict';
        set((state) => {
            if (hasMovedFootprint(state, command)) {
                outcome = 'replayed';
                return state;
            }
            if ((state.settings.deviceId ?? null) !== command.deviceIdBefore
                || (command.deviceIdBefore === null ? !command.deviceIdToInitialize : command.deviceIdToInitialize !== null)) {
                return state;
            }
            const planned = planSectionMoveToProject(
                state,
                command.sectionId,
                command.destinationProjectId,
                command.preparedAt,
                command.deviceIdBefore,
                command.deviceIdToInitialize,
            );
            if (!planned.ok || !sameSectionMoveToProjectValue(planned.command, command)) return state;
            const changed = new Map<string, Task>();
            for (const { after } of command.tasks) changed.set(after.id, after);
            for (const { after } of command.detachedTasks) changed.set(after.id, after);
            if (changed.size !== command.tasks.length + command.detachedTasks.length) return state;
            const tasks = state._allTasks.map((task) => changed.get(task.id) ?? task);
            const sections = state._allSections.map((row) => (row.id === command.sectionId ? command.section.after : row));
            const settings = command.deviceIdToInitialize
                ? { ...state.settings, deviceId: command.deviceIdToInitialize }
                : state.settings;
            clearDerivedCache();
            persist(set, debouncedSave, state, {
                tasks,
                sections,
                ...(settings !== state.settings ? { settings } : {}),
            });
            outcome = 'applied';
            return {
                _allTasks: tasks,
                _allSections: sections,
                settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt),
            };
        });
        if (outcome === 'conflict') return fail('conflict');
        try {
            if (outcome === 'replayed' && get().persistenceFailure) await get().retryPersistence();
            else await flushPendingSave();
        } catch {
            return fail('save-failed');
        }
        if (!hasMovedFootprint(get(), command)) return fail('conflict');
        logInfo('Section moved to project', {
            scope: 'store',
            category: 'storage',
            force: true,
            context: {
                releaseCheck: 'v1.4.0/section-move-to-project',
                operation: 'move',
                outcome: 'confirmed',
                count: command.tasks.length,
            },
        });
        return {
            success: true,
            receipt: command,
            sectionId: command.sectionId,
            sourceProjectId: command.sourceProjectId,
            destinationProjectId: command.destinationProjectId,
        };
    },

    undoMoveSectionToProject: async (receipt) => {
        if (!receipt || !receipt.sectionId || !receipt.sourceProjectId || !receipt.destinationProjectId) {
            return fail('invalid');
        }
        let outcome: 'applied' | 'replayed' | 'conflict' = 'conflict';
        set((state) => {
            if (hasUndoneFootprint(state, receipt)) {
                outcome = 'replayed';
                return state;
            }
            const source = one(state._allProjects, receipt.sourceProjectId);
            const destination = one(state._allProjects, receipt.destinationProjectId);
            const section = one(state._allSections, receipt.sectionId);
            const movedIds = new Set(receipt.tasks.map(({ after }) => after.id));
            if (!isEditableProject(source) || !isEditableProject(destination) || !section
                || movedIds.size !== receipt.tasks.length
                || !sameSectionMoveToProjectValue(section, receipt.section.after)
                || state._allTasks.some((task) => task.sectionId === receipt.sectionId && !task.purgedAt && !movedIds.has(task.id))
                || receipt.tasks.some(({ after }) => {
                    const current = one(state._allTasks, after.id);
                    return !current || current.deletedAt || current.purgedAt || !sameAssignment(current, after);
                })
                || receipt.detachedTasks.some(({ after }) => {
                    const current = one(state._allTasks, after.id);
                    return !current || !current.deletedAt || Boolean(current.purgedAt) || current.sectionId !== undefined;
                })) {
                return state;
            }
            const deviceId = state.settings.deviceId;
            if (!deviceId) return state;
            const now = new Date().toISOString();
            const sectionAfter: Section = {
                ...section,
                projectId: receipt.sourceProjectId,
                order: receipt.section.before.order,
                updatedAt: changeTimeAfter(now, section),
                rev: nextRevision(section.rev),
                revBy: deviceId,
            };
            const liveRestoreById = new Map(receipt.tasks.map(({ before }) => [before.id, before]));
            const detachedRestoreById = new Map(receipt.detachedTasks.map(({ before }) => [before.id, before]));
            const tasks = state._allTasks.map((task) => {
                const liveBefore = liveRestoreById.get(task.id);
                if (liveBefore) {
                    return {
                        ...task,
                        ...taskAssignment(liveBefore),
                        updatedAt: changeTimeAfter(now, task),
                        rev: nextRevision(task.rev),
                        revBy: deviceId,
                    };
                }
                const detachedBefore = detachedRestoreById.get(task.id);
                if (detachedBefore) {
                    return {
                        ...task,
                        sectionId: detachedBefore.sectionId,
                        updatedAt: changeTimeAfter(now, task),
                        rev: nextRevision(task.rev),
                        revBy: deviceId,
                    };
                }
                return task;
            });
            const sections = state._allSections.map((row) => (row.id === section.id ? sectionAfter : row));
            clearDerivedCache();
            persist(set, debouncedSave, state, { tasks, sections });
            outcome = 'applied';
            return {
                _allTasks: tasks,
                _allSections: sections,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt),
            };
        });
        if (outcome === 'conflict') return fail('conflict');
        try {
            if (outcome === 'replayed' && get().persistenceFailure) await get().retryPersistence();
            else await flushPendingSave();
        } catch {
            return fail('save-failed');
        }
        if (!hasUndoneFootprint(get(), receipt)) return fail('conflict');
        logInfo('Section move to project undone', {
            scope: 'store',
            category: 'storage',
            force: true,
            context: {
                releaseCheck: 'v1.4.0/section-move-to-project',
                operation: 'undo',
                outcome: 'confirmed',
                count: receipt.tasks.length,
            },
        });
        return {
            success: true,
            sectionId: receipt.sectionId,
            sourceProjectId: receipt.sourceProjectId,
        };
    },
});
