import type { Area, Project, Section, Task } from './types';
import type { TaskStore } from './store-types';
import { ensureDeviceId, nextRevision } from './store-helpers';
import { compareTasksByProjectOrder, getProjectFlowMode } from './task-utils';
import { sameSectionDeleteJson } from './store-projects/section-actions';
import { buildNewProject } from './store-projects/project-actions';
import { buildTaskMovePatch } from './task-container-rules';
import { generateUUID } from './uuid';
import { changeTimeAfter } from './sync-revision';

type ConversionState = Pick<TaskStore, '_allProjects' | '_allSections' | '_allTasks' | '_allAreas'>;

export type SectionToProjectBlockReason = 'missing-section' | 'source-inactive' | 'invalid-project-id';

export type SectionToProjectPreview = {
    ok: true;
    sectionTitle: string;
    sourceTitle: string;
    taskCount: number;
};

type Blocked = { ok: false; reason: SectionToProjectBlockReason };
type RowChange<T> = { before: T; after: T };

export type PreparedSectionToProject = {
    sectionId: string;
    sourceProjectId: string;
    projectId: string;
    preview: SectionToProjectPreview;
    source: Project;
    areaProjects: Project[];
    area: Area | null;
    sectionTasks: Task[];
    project: Project;
    section: RowChange<Section>;
    tasks: RowChange<Task>[];
    detachedTasks: RowChange<Task>[];
    deviceIdBefore: string | null;
    deviceIdToInitialize: string | null;
    preparedAt: string;
};

export type SectionToProjectReceipt = PreparedSectionToProject;
export type SectionToProjectPreparation = Blocked | {
    ok: true;
    preview: SectionToProjectPreview;
    command: PreparedSectionToProject;
};

export const sameSectionToProjectValue = sameSectionDeleteJson;

const oneById = <T extends { id: string }>(rows: readonly T[], id: string): T | undefined => {
    const matches = rows.filter((row) => row.id === id);
    return matches.length === 1 ? matches[0] : undefined;
};

export const isSectionToProjectSourceEditable = (project: Project | undefined): project is Project =>
    Boolean(project && !project.deletedAt && !project.purgedAt && project.status !== 'archived'
        && !project.archivedAt && !project.cancelledAt);

export const previewSectionToProject = (
    state: Pick<ConversionState, '_allProjects' | '_allSections' | '_allTasks'>,
    sectionId: string,
): SectionToProjectPreview | Blocked => {
    const section = oneById(state._allSections, sectionId);
    if (!section || section.deletedAt) return { ok: false, reason: 'missing-section' };
    const source = oneById(state._allProjects, section.projectId);
    if (!isSectionToProjectSourceEditable(source)) return { ok: false, reason: 'source-inactive' };
    return {
        ok: true,
        sectionTitle: section.title,
        sourceTitle: source.title,
        taskCount: state._allTasks.filter((task) => task.sectionId === section.id && !task.deletedAt && !task.purgedAt).length,
    };
};

export const sectionToProjectFlow = (source: Project, section: Section): boolean =>
    getProjectFlowMode(source) === 'perSection' && typeof section.isSequential === 'boolean'
        ? section.isSequential
        : source.isSequential === true;

export const planSectionToProject = (
    state: ConversionState,
    sectionId: string,
    projectId: string,
    preparedAt: string,
    deviceIdBefore: string | null,
    deviceIdToInitialize: string | null,
): SectionToProjectPreparation => {
    const preview = previewSectionToProject(state, sectionId);
    if (!preview.ok) return preview;
    const deviceId = deviceIdBefore ?? deviceIdToInitialize;
    if (!deviceId || !projectId || state._allProjects.some((project) => project.id === projectId)) {
        return { ok: false, reason: 'invalid-project-id' };
    }
    const section = oneById(state._allSections, sectionId)!;
    const source = oneById(state._allProjects, section.projectId)!;
    const rawArea = source.areaId ? oneById(state._allAreas, source.areaId) ?? null : null;
    const area = rawArea && !rawArea.deletedAt ? rawArea : null;
    const areaId = area ? area.id : undefined;
    const areaProjects = state._allProjects.filter((project) => project.id === source.id || (project.areaId ?? undefined) === areaId);
    const project = buildNewProject({
        id: projectId,
        title: section.title,
        initialProps: {
            areaId,
            status: source.status,
            supportNotes: section.description,
            isSequential: sectionToProjectFlow(source, section),
        },
        existingProjects: areaProjects.filter((project) => (project.areaId ?? undefined) === areaId),
        existingAreas: area ? [area] : [],
        settings: {},
        deviceId,
        now: preparedAt,
    });
    const sectionTasks = state._allTasks.filter((task) => task.sectionId === section.id);
    const assignment = buildTaskMovePatch({ kind: 'project', id: project.id });
    const tasks: RowChange<Task>[] = sectionTasks
        .filter((task) => !task.deletedAt && !task.purgedAt)
        .sort(compareTasksByProjectOrder)
        .map((before, order) => ({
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
        }));
    const detachedTasks: RowChange<Task>[] = sectionTasks
        .filter((task) => Boolean(task.deletedAt) && !task.purgedAt)
        .map((before) => ({
            before,
            after: { ...before, sectionId: undefined, updatedAt: changeTimeAfter(preparedAt, before), rev: nextRevision(before.rev), revBy: deviceId },
        }));
    const command: PreparedSectionToProject = {
        sectionId: section.id,
        sourceProjectId: source.id,
        projectId: project.id,
        preview,
        source,
        areaProjects,
        area,
        sectionTasks,
        project,
        section: {
            before: section,
            after: { ...section, deletedAt: preparedAt, updatedAt: changeTimeAfter(preparedAt, section), rev: nextRevision(section.rev), revBy: deviceId },
        },
        tasks,
        detachedTasks,
        deviceIdBefore,
        deviceIdToInitialize,
        preparedAt,
    };
    return { ok: true, preview, command: JSON.parse(JSON.stringify(command)) as PreparedSectionToProject };
};

export const replanSectionToProject = (command: PreparedSectionToProject): SectionToProjectPreparation =>
    planSectionToProject({
        _allProjects: command.areaProjects,
        _allSections: [command.section.before],
        _allTasks: command.sectionTasks,
        _allAreas: command.area ? [command.area] : [],
    }, command.sectionId, command.projectId, command.preparedAt, command.deviceIdBefore, command.deviceIdToInitialize);

export const prepareSectionToProject = (
    state: ConversionState & Pick<TaskStore, 'settings'>,
    sectionId: string,
): SectionToProjectPreparation => {
    const device = ensureDeviceId(state.settings);
    return planSectionToProject(
        state,
        sectionId,
        generateUUID(),
        new Date().toISOString(),
        state.settings.deviceId ?? null,
        device.updated ? device.deviceId : null,
    );
};
