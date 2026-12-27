import type { Project, Section, Task } from './types';
import type { TaskStore } from './store-types';
import { ensureDeviceId, createProjectOrderReserver, nextRevision } from './store-helpers';
import { compareTasksByProjectOrder } from './task-utils';
import { projectSectionOrderMax, sameSectionDeleteJson } from './store-projects/section-actions';
import { buildTaskMovePatch } from './task-container-rules';
import { changeTimeAfter } from './sync-revision';

type SectionMoveState = Pick<TaskStore, '_allProjects' | '_allSections' | '_allTasks'>;
type PreparationState = SectionMoveState & Pick<TaskStore, 'settings'>;

export type SectionMoveToProjectBlockReason =
    | 'missing-source'
    | 'source-inactive'
    | 'same-project'
    | 'missing-destination'
    | 'destination-inactive';

export type SectionMoveToProjectPreview = {
    ok: true;
    sectionTitle: string;
    sourceTitle: string;
    destinationTitle: string;
    taskCount: number;
    completedCount: number;
    archivedCount: number;
};

type Blocked = { ok: false; reason: SectionMoveToProjectBlockReason };
type RowChange<T> = { before: T; after: T };

export type PreparedSectionMoveToProject = {
    sectionId: string;
    sourceProjectId: string;
    destinationProjectId: string;
    preview: SectionMoveToProjectPreview;
    source: Project;
    destination: Project;
    sourceSections: Section[];
    destinationSections: Section[];
    sourceTasks: Task[];
    destinationTasks: Task[];
    section: RowChange<Section>;
    tasks: RowChange<Task>[];
    detachedTasks: RowChange<Task>[];
    deviceIdBefore: string | null;
    deviceIdToInitialize: string | null;
    preparedAt: string;
};

export type SectionMoveToProjectReceipt = PreparedSectionMoveToProject;
export type SectionMoveToProjectPreparation = Blocked | {
    ok: true;
    preview: SectionMoveToProjectPreview;
    command: PreparedSectionMoveToProject;
};

export const sameSectionMoveToProjectValue = sameSectionDeleteJson;

const oneById = <T extends { id: string }>(rows: readonly T[], id: string): T | undefined => {
    const matches = rows.filter((row) => row.id === id);
    return matches.length === 1 ? matches[0] : undefined;
};

const isProjectEditable = (project: Project): boolean =>
    !project.deletedAt && !project.purgedAt && project.status !== 'archived'
    && !project.archivedAt && !project.cancelledAt;

export const getSectionMoveToProjectEligibility = (
    state: SectionMoveState,
    sectionId: string,
): { ok: true; section: Section; source: Project } | Blocked => {
    const section = oneById(state._allSections, sectionId);
    if (!section || section.deletedAt) return { ok: false, reason: 'missing-source' };
    const source = oneById(state._allProjects, section.projectId);
    if (!source) return { ok: false, reason: 'missing-source' };
    if (!isProjectEditable(source)) return { ok: false, reason: 'source-inactive' };
    return { ok: true, section, source };
};

const destinationBlock = (source: Project, destination: Project | undefined): Blocked | null => {
    if (!destination) return { ok: false, reason: 'missing-destination' };
    if (destination.id === source.id) return { ok: false, reason: 'same-project' };
    if (!isProjectEditable(destination)) return { ok: false, reason: 'destination-inactive' };
    return null;
};

export const previewSectionMoveToProject = (
    state: SectionMoveState,
    sectionId: string,
    destinationProjectId: string,
): SectionMoveToProjectPreview | Blocked => {
    const eligible = getSectionMoveToProjectEligibility(state, sectionId);
    if (!eligible.ok) return eligible;
    const destination = oneById(state._allProjects, destinationProjectId);
    const blocked = destinationBlock(eligible.source, destination);
    if (blocked) return blocked;
    const tasks = state._allTasks.filter(
        (task) => task.sectionId === eligible.section.id && !task.deletedAt && !task.purgedAt,
    );
    return {
        ok: true,
        sectionTitle: eligible.section.title,
        sourceTitle: eligible.source.title,
        destinationTitle: destination!.title,
        taskCount: tasks.length,
        completedCount: tasks.filter((task) => task.status === 'done').length,
        archivedCount: tasks.filter((task) => task.status === 'archived').length,
    };
};

export const createSectionMoveToProjectPreviewer = (
    state: SectionMoveState,
    sectionId: string,
): ((destinationProjectId: string) => SectionMoveToProjectPreview | Blocked) => {
    const eligible = getSectionMoveToProjectEligibility(state, sectionId);
    if (!eligible.ok) return () => ({ ok: false, reason: eligible.reason });
    const projects = new Map<string, Project | null>();
    for (const project of state._allProjects) projects.set(project.id, projects.has(project.id) ? null : project);
    let taskCount = 0;
    let completedCount = 0;
    let archivedCount = 0;
    for (const task of state._allTasks) {
        if (task.sectionId !== eligible.section.id || task.deletedAt || task.purgedAt) continue;
        taskCount += 1;
        if (task.status === 'done') completedCount += 1;
        else if (task.status === 'archived') archivedCount += 1;
    }
    return (destinationProjectId) => {
        const destination = projects.get(destinationProjectId) ?? undefined;
        const blocked = destinationBlock(eligible.source, destination);
        if (blocked) return blocked;
        return {
            ok: true,
            sectionTitle: eligible.section.title,
            sourceTitle: eligible.source.title,
            destinationTitle: destination!.title,
            taskCount,
            completedCount,
            archivedCount,
        };
    };
};

export const planSectionMoveToProject = (
    state: PreparationState,
    sectionId: string,
    destinationProjectId: string,
    preparedAt: string,
    deviceIdBefore: string | null,
    deviceIdToInitialize: string | null,
): SectionMoveToProjectPreparation => {
    const preview = previewSectionMoveToProject(state, sectionId, destinationProjectId);
    if (!preview.ok) return preview;
    const section = oneById(state._allSections, sectionId)!;
    const source = oneById(state._allProjects, section.projectId)!;
    const destination = oneById(state._allProjects, destinationProjectId)!;
    const deviceId = deviceIdBefore ?? deviceIdToInitialize;
    if (!deviceId) return { ok: false, reason: 'missing-source' };
    const sourceSections = state._allSections.filter((row) => row.projectId === source.id);
    const destinationSections = state._allSections.filter((row) => row.projectId === destination.id);
    const sourceTasks = state._allTasks.filter((task) => task.projectId === source.id || task.sectionId === section.id);
    const destinationTasks = state._allTasks.filter((task) => task.projectId === destination.id);
    const sectionTasks = state._allTasks.filter((task) => task.sectionId === section.id);
    const liveTasks = sectionTasks.filter((task) => !task.deletedAt && !task.purgedAt)
        .sort(compareTasksByProjectOrder);
    const deletedSectionTasks = sectionTasks.filter((task) => Boolean(task.deletedAt) && !task.purgedAt);
    const reserveOrder = createProjectOrderReserver(state._allTasks);
    const nextSectionOrder = projectSectionOrderMax(state._allSections, destination.id) + 1;
    const movedSection: Section = {
        ...section,
        projectId: destination.id,
        order: nextSectionOrder,
        updatedAt: changeTimeAfter(preparedAt, section),
        rev: nextRevision(section.rev),
        revBy: deviceId,
    };
    const assignment = buildTaskMovePatch(
        { kind: 'project', id: destination.id },
        { projectId: destination.id, sectionId: section.id },
    );
    const tasks: RowChange<Task>[] = liveTasks.map((before) => {
        const order = reserveOrder(destination.id);
        return {
            before,
            after: {
                ...before,
                ...assignment,
                order,
                orderNum: order,
                updatedAt: changeTimeAfter(preparedAt, before),
                rev: nextRevision(before.rev),
                revBy: deviceId,
            },
        };
    });
    const detachedTasks: RowChange<Task>[] = deletedSectionTasks.map((before) => ({
        before,
        after: {
            ...before,
            sectionId: undefined,
            updatedAt: changeTimeAfter(preparedAt, before),
            rev: nextRevision(before.rev),
            revBy: deviceId,
        },
    }));
    const command: PreparedSectionMoveToProject = {
        sectionId: section.id,
        sourceProjectId: source.id,
        destinationProjectId: destination.id,
        preview,
        source,
        destination,
        sourceSections,
        destinationSections,
        sourceTasks,
        destinationTasks,
        section: { before: section, after: movedSection },
        tasks,
        detachedTasks,
        deviceIdBefore,
        deviceIdToInitialize,
        preparedAt,
    };
    return {
        ok: true,
        preview,
        command: JSON.parse(JSON.stringify(command)) as PreparedSectionMoveToProject,
    };
};

export const prepareSectionMoveToProject = (
    state: PreparationState,
    sectionId: string,
    destinationProjectId: string,
): SectionMoveToProjectPreparation => {
    const device = ensureDeviceId(state.settings);
    return planSectionMoveToProject(
        state,
        sectionId,
        destinationProjectId,
        new Date().toISOString(),
        state.settings.deviceId ?? null,
        device.updated ? device.deviceId : null,
    );
};
