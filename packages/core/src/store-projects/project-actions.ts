import { addDays, addWeeks, addMonths, addYears, format } from 'date-fns';
import { hasRecurrenceRule, normalizeRecurrenceForLoad } from '../recurrence';
import { isProjectCalendarReference } from '../project-calendar-reference-schema';
import { retainProjectTaxonomy, retainTaxonomyEffects } from '../taxonomy-catalog';
import { getAttachmentUnrecoverablePatch } from '../mobile-attachment-availability';
import {
    applyProjectLifecycleTransition,
    applyTaskUpdates,
    createProjectOrderReserver,
    ensureDeviceId,
    getNextDataChangeAt,
    nextRevision,
    normalizeTaskUpdate,
    persist,
    replaceEntitiesInArray,
} from '../store-helpers';
import {
    isProjectCancelled,
    normalizeProjectLifecycleFields,
    normalizeProjectUpdate,
} from '../project-status';
import { normalizeCancellationTimestamp, normalizeTaskForLoad } from '../task-status';
import { mapSqliteTaskRow, rawReadTaskSnapshot } from '../sqlite-adapter';
import { rawReadProjectSnapshot, rawReadRow, rememberRawReadRow } from '../sqlite-raw-snapshot';
import { TASK_SQLITE_COLUMNS, taskToSqliteRow } from '../task-sync-schema';
import { logInfo, logWarn } from '../logger';
import { clearDerivedCache } from '../store-settings';
import { generateDeterministicUUID, generateUUID as uuidv4 } from '../uuid';
import { DEFAULT_PROJECT_COLOR, isValidProjectColorOverride } from '../color-constants';
import { findSelectableProjectByTitleAndArea, normalizeProjectTaskSortBy, planProjectFlowModeChange } from '../project-utils';
import { PROJECT_SQLITE_COLUMNS, isValidProjectRepeatInterval, normalizeProjectRepeatAfterCount, normalizeProjectRepeatAfterUnit, padProjectSqliteCells, projectFromSqliteRow, projectSqliteCellsFit, projectToSqliteRow } from '../project-sync-schema';
import { taskEditValuesEqual } from '../json-value-equality';
import { planAttachmentLinkBatch, softDeleteAttachment } from '../attachment-editor-model';
import type { Area, Attachment, ProjectFlowMode, TaskSortBy } from '../types';
import type { Project, ProjectCoreActions, ProjectActionContext, Section, Task, TaskStatus } from './shared';
import type { PreparedProjectArea, PreparedProjectAttachmentWrite, PreparedProjectFileAddWrite, PreparedProjectFileRemoveWrite, PreparedProjectCreate, PreparedProjectDate, PreparedProjectDelete, PreparedProjectDeleteUndo, PreparedProjectDuplicate, PreparedProjectLifecycle, PreparedProjectFlow, PreparedProjectTaskSort, PreparedProjectFocus, PreparedProjectNotesWrite, PreparedProjectTagsWrite, PreparedProjectRename, PreparedProjectStatus, PreparedProjectLifecycleResult, PreparedTaskEditResult, PreparedTrashProjectRestore, ProjectAttachmentIntent, ProjectFileRemoveIntent, ProjectFlowAction, TaskStore } from '../store-types';
import { projectTagsForIntent, type ProjectTagsIntent } from '../project-tags';
import { settingsWithPurgedParentAttachmentDeletes } from '../attachment-cleanup';
import {
    compactPurgedProjectForLocalStorage,
    compactPurgedProjectSectionTombstone,
} from '../tombstone-compaction';
import { actionFail, actionOk, mutateEntities, projectDeleteUndoReattachments,
    type DetachedProjectTask } from './shared';
import { sameSectionSqliteRow, sameTaskSqliteRow, sectionFlowEffect } from './section-actions';
import { compareTasksByProjectOrder, getProjectFlowMode } from '../task-utils';
import { buildTaskContainerMovePatch, reserveTaskContainerProjectOrder } from '../task-container-rules';
import type { PreparedAreaAuthority, SelectedProjectAvailabilityWrite } from '../store-types';
import { getAttachmentAvailabilityPatch } from '../mobile-attachment-availability';
import { changeTimeAfter } from '../sync-revision';

const duplicateProjectAttachmentCopy = (attachment: NonNullable<Project['attachments']>[number], now: string,
    id: string, keepFileSource: boolean) => ({
    ...attachment,
    id,
    createdAt: now,
    updatedAt: now,
    deletedAt: undefined,
    ...(keepFileSource ? {} : {
        cloudKey: undefined,
        fileHash: undefined,
        localStatus: undefined,
        contentRev: undefined,
        contentMtimeMs: undefined,
        contentSize: undefined,
        staleContentHash: undefined,
    }),
});


export const projectDuplicateEffect = (scope: PreparedProjectDuplicate['scope'], deviceId: string,
    now: string, nextId: (kind: string, sourceId: string, ownerId?: string) => string, keepFileSource = false): PreparedProjectDuplicate['effect'] => {
    const source = scope.project;
    const maxOrder = scope.sameAreaProjects
        .reduce((max, row) => Math.max(max, Number.isFinite(row.order) ? row.order : -1), -1);
    const projectAttachments = (source.attachments || [])
        .filter((attachment) => !attachment.deletedAt)
        .map((attachment) => duplicateProjectAttachmentCopy(attachment, now, nextId('attachment', attachment.id, source.id), keepFileSource));
    const project: Project = {
        ...source,
        id: nextId('project', source.id),
        title: `${source.title} (Copy)`,
        order: maxOrder + 1,
        isFocused: false,
        cancelledAt: undefined,
        archivedAt: source.status === 'archived' ? now : undefined,
        attachments: projectAttachments.length > 0 ? projectAttachments : undefined,
        createdAt: now,
        updatedAt: now,
        deletedAt: undefined,
        rev: 1,
        revBy: deviceId,
    };
    const sectionIdMap = new Map<string, string>();
    const sections = scope.sections.filter((section) => !section.deletedAt).map((section) => {
        const id = nextId('section', section.id);
        sectionIdMap.set(section.id, id);
        return { ...section, id, projectId: project.id, createdAt: now, updatedAt: now,
            deletedAt: undefined, rev: 1, revBy: deviceId };
    });
    const tasks = scope.tasks.filter((task) => !task.deletedAt).map((task) => {
        const checklist = task.checklist?.map((item) => ({
            ...item, id: nextId('checklist', item.id, task.id), isCompleted: false,
        }));
        const attachments = (task.attachments || [])
            .filter((attachment) => !attachment.deletedAt)
            .map((attachment) => duplicateProjectAttachmentCopy(attachment, now, nextId('attachment', attachment.id, task.id), keepFileSource));
        const nextSectionId = task.sectionId ? sectionIdMap.get(task.sectionId) : undefined;
        const id = nextId('task', task.id);
        const result: Task = {
            ...task,
            id,
            projectId: project.id,
            sectionId: nextSectionId,
            status: (task.status === 'reference' ? 'reference' : 'next') as TaskStatus,
            startTime: undefined,
            dueDate: undefined,
            reviewAt: undefined,
            completedAt: undefined,
            cancelledAt: undefined,
            archivedAt: undefined,
            isFocusedToday: false,
            pushCount: 0,
            timeSpentMinutes: undefined,
            waitingSince: undefined,
            recurrence: typeof task.recurrence === 'object' && task.recurrence
                ? normalizeRecurrenceForLoad({ ...task.recurrence, seriesId: id, completedOccurrences: undefined })
                : task.recurrence,
            checklist,
            attachments: attachments.length > 0 ? attachments : undefined,
            createdAt: now,
            updatedAt: now,
            deletedAt: undefined,
            purgedAt: undefined,
            rev: 1,
            revBy: deviceId,
        };
        return result;
    });
    return { project, sections, tasks };
};

type BuildNewProjectParams = {
    title: string;
    color?: string;
    initialProps?: Partial<Project>;
    existingProjects: readonly Project[];


    existingAreas: readonly Area[];
    settings: TaskStore['settings'];
    deviceId: string;
    now: string;
    id?: string;
};


export const MAX_FOCUSED_PROJECTS = 5;


export const projectFocusToggleUpdate = (project: Project, focusedProjectCount: number): { isFocused: boolean } | null => {
    if (project.status !== 'active' && !project.isFocused) return null;
    if (!project.isFocused && focusedProjectCount >= MAX_FOCUSED_PROJECTS) return null;
    return { isFocused: !project.isFocused };
};

export const countFocusedLiveProjects = (projects: readonly Project[]): number =>
    projects.filter((project) => !project.deletedAt && project.isFocused).length;

const projectJsonColumns = new Set(['tagIds', 'attachments', 'calendarReference']);

export const sameProjectSqliteRow = (left: Project, right: Project): boolean => {
    const before = projectToSqliteRow(left);
    const after = projectToSqliteRow(right);
    return before.length === after.length && before.every((value, index) => {
        const other = after[index];
        return projectJsonColumns.has(PROJECT_SQLITE_COLUMNS[index]) && typeof value === 'string'
            && typeof other === 'string' ? taskEditValuesEqual(JSON.parse(value), JSON.parse(other))
                : Object.is(value, other);
    });
};


export const projectFileAddScalarCellsMatchWriter = (project: Project): boolean => {
    const projection = projectToSqliteRow(project), raw = rawReadRow(project, projection).row;
    return isValidProjectColorOverride(project.colorOverride) && projection.every((value, index) => projectJsonColumns.has(PROJECT_SQLITE_COLUMNS[index])
        || PROJECT_SQLITE_COLUMNS[index] === 'viewSectionIds'
        || Object.is(raw[index], value));
};


export const sameProjectFileAddSqliteRow = (left: Project, right: Project): boolean => {
    if (!projectFileAddScalarCellsMatchWriter(left) || !projectFileAddScalarCellsMatchWriter(right)) return false;
    const before = rawReadProjectSnapshot(left), after = rawReadProjectSnapshot(right);
    return !!before && !!after && sameProjectSqliteRow(before, after);
};


export const projectFileAddLiveRowMatches = (live: Project, saved: Project): boolean => {
    if (sameProjectFileAddSqliteRow(live, saved)) return true;
    const values = projectToSqliteRow(rawReadProjectSnapshot(saved) ?? saved);
    const display = normalizeProjectLifecycleFields(projectFromSqliteRow(Object.fromEntries(
        PROJECT_SQLITE_COLUMNS.map((column, index) => [column, values[index]]))));
    return sameProjectSqliteRow(live, display);
};


const selectedProjectAvailabilityPlan = (before: Project, rawBefore: unknown[], attachmentId: string,
    targetURI: string, deviceIdBefore: string | null, deviceIdToInitialize: string | null,
    updateAt: string, ordinary: boolean): SelectedProjectAvailabilityWrite | null => {
    if (before.deletedAt || before.purgedAt || !projectSqliteCellsFit(rawBefore, before)
        || !Number.isFinite(Date.parse(updateAt)) || new Date(updateAt).toISOString() !== updateAt
        || (deviceIdBefore === null ? !deviceIdToInitialize : deviceIdToInitialize !== null)) return null;
    const matches = before.attachments?.filter((item) => item.id === attachmentId) ?? [];
    const selected = matches.length === 1 ? matches[0] : undefined;
    if (!selected || selected.kind !== 'file' || selected.deletedAt || !targetURI
        || selected.uri === targetURI && (!ordinary || selected.localStatus === 'available')) return null;
    const rev = nextRevision(before.rev);
    if (!Number.isSafeInteger(rev) || rev <= (before.rev ?? 0)) return null;
    const patch = getAttachmentAvailabilityPatch(selected, { ...selected, uri: targetURI, localStatus: 'available' });
    const after: Project = { ...before, attachments: before.attachments!.map((item) => item.id === attachmentId
        ? { ...item, ...patch } : item), rev, revBy: deviceIdBefore ?? deviceIdToInitialize!, updatedAt: changeTimeAfter(updateAt, before) };
    const rawAfter = [...rawBefore];
    for (const field of ['attachments', 'rev', 'revBy', 'updatedAt'] as const)
        rawAfter[PROJECT_SQLITE_COLUMNS.indexOf(field)] = field === 'attachments' ? JSON.stringify(after.attachments) : after[field];
    return { projectId: before.id, attachmentId, targetURI, before, after, rawBefore, rawAfter,
        deviceIdBefore, deviceIdToInitialize, updateAt };
};


export const projectAvailabilityWritePlan = (before: Project, rawBefore: unknown[], attachmentId: string,
    targetURI: string, deviceIdBefore: string | null, deviceIdToInitialize: string | null, updateAt: string) =>
    selectedProjectAvailabilityPlan(before, rawBefore, attachmentId, targetURI,
        deviceIdBefore, deviceIdToInitialize, updateAt, false);


export const projectFileAvailabilityWritePlan = (before: Project, rawBefore: unknown[], attachmentId: string,
    targetURI: string, deviceIdBefore: string | null, deviceIdToInitialize: string | null, updateAt: string) =>
    selectedProjectAvailabilityPlan(before, rawBefore, attachmentId, targetURI,
        deviceIdBefore, deviceIdToInitialize, updateAt, true);


export const projectWebDavAvailabilityWritePlan = (before: Project, rawBefore: unknown[], attachmentId: string,
    targetURI: string, deviceIdBefore: string | null, deviceIdToInitialize: string | null, updateAt: string,
    outcome: 'available' | 'unrecoverable'): SelectedProjectAvailabilityWrite | null => {
    const matches = before.attachments?.filter(item => item.id === attachmentId) ?? [];
    const selected = matches.length === 1 ? matches[0] : undefined;
    if (!selected || selected.kind !== 'file' || selected.deletedAt || before.deletedAt || before.purgedAt
        || !projectSqliteCellsFit(rawBefore, before) || !targetURI) return null;
    if (outcome === 'available') {
        if (selected.uri !== targetURI || selected.localStatus !== 'available') return projectFileAvailabilityWritePlan(
            before, rawBefore, attachmentId, targetURI, deviceIdBefore, deviceIdToInitialize, updateAt);
        if (deviceIdToInitialize !== null || updateAt !== before.updatedAt) return null;
        return { projectId: before.id, attachmentId, targetURI, outcome: 'noop', before, after: before,
            rawBefore, rawAfter: [...rawBefore], deviceIdBefore, deviceIdToInitialize: null, updateAt };
    }
    if (!Number.isFinite(Date.parse(updateAt)) || new Date(updateAt).toISOString() !== updateAt
        || (deviceIdBefore === null ? !deviceIdToInitialize : deviceIdToInitialize !== null)) return null;
    const rev = nextRevision(before.rev);
    if (!Number.isSafeInteger(rev) || rev <= (before.rev ?? 0)) return null;
    const patch = getAttachmentUnrecoverablePatch({ ...selected, cloudKey: undefined, fileHash: undefined,
        localStatus: 'missing', deletedAt: updateAt, updatedAt: updateAt });
    const after: Project = { ...before, attachments: before.attachments!.map(item => {
        if (item.id !== attachmentId) return item;
        const resolved = { ...item, ...patch };

        delete resolved.cloudKey; delete resolved.fileHash;
        return resolved;
    }), rev, revBy: deviceIdBefore ?? deviceIdToInitialize!, updatedAt: changeTimeAfter(updateAt, before) };
    const rawAfter = [...rawBefore];
    for (const field of ['attachments', 'rev', 'revBy', 'updatedAt'] as const)
        rawAfter[PROJECT_SQLITE_COLUMNS.indexOf(field)] = field === 'attachments' ? JSON.stringify(after.attachments) : after[field];
    return { projectId: before.id, attachmentId, targetURI, outcome: 'unrecoverable', before, after,
        rawBefore, rawAfter, deviceIdBefore, deviceIdToInitialize, updateAt };
};

export const sameProjectAvailabilityRawRow = (project: Project, cells: unknown[]): boolean =>
    projectFileAddScalarCellsMatchWriter(project)
    && taskEditValuesEqual(rawReadRow(project, projectToSqliteRow(project)).row,
        padProjectSqliteCells(cells) ?? cells);


export const projectRestoreEffect = (scope: PreparedTrashProjectRestore['scope'], deviceId: string,
    now: string, version: 1 | 2 = 2): PreparedTrashProjectRestore['effect'] => {
    const target = scope.project;
    const restoredArea = scope.area && scope.area.id === target.areaId && !scope.area.deletedAt
        ? scope.area : undefined;
    const restoredProject: Project = { ...target, deletedAt: undefined,
        ...(version === 2 && target.areaId && !restoredArea
            ? { color: target.colorOverride ?? DEFAULT_PROJECT_COLOR } : {}),
        areaId: restoredArea ? target.areaId : undefined,
        areaTitle: restoredArea
            ? (typeof target.areaTitle === 'string' && target.areaTitle.trim().length > 0
                ? target.areaTitle : restoredArea.name) : undefined,
        updatedAt: changeTimeAfter(now, target), rev: nextRevision(target.rev), revBy: deviceId };
    const sections = scope.sections.filter((row) => row.deletedAt === target.deletedAt).map((before) => ({
        before, after: { ...before, deletedAt: undefined, updatedAt: changeTimeAfter(now, before),
            rev: nextRevision(before.rev), revBy: deviceId } as Section,
    }));
    const restoredSectionIds = new Set(scope.sections
        .filter((row) => !row.deletedAt || row.deletedAt === target.deletedAt).map((row) => row.id));
    const tasks = scope.tasks.filter((row) => row.deletedAt === target.deletedAt && !row.purgedAt)
        .map((before) => ({ before, after: { ...before, deletedAt: undefined,
            sectionId: before.sectionId && restoredSectionIds.has(before.sectionId)
                ? before.sectionId : undefined,
            updatedAt: changeTimeAfter(now, before), rev: nextRevision(before.rev), revBy: deviceId } as Task }));
    return { project: { before: target, after: restoredProject }, tasks, sections };
};


export const projectDeleteEffect = (scope: PreparedProjectDelete['scope'], deviceId: string,
    now: string): PreparedProjectDelete['effect'] => {
    const project = scope.project;
    return {
        project: { before: project, after: { ...project, deletedAt: now, updatedAt: changeTimeAfter(now, project),
            rev: nextRevision(project.rev), revBy: deviceId } },
        sections: scope.sections.filter((row) => !row.deletedAt).map((before) => ({ before,
            after: { ...before, deletedAt: now, updatedAt: changeTimeAfter(now, before),
                rev: nextRevision(before.rev), revBy: deviceId } })),
        tasks: scope.tasks.filter((row) => !row.deletedAt).map((before) => ({ before,
            after: { ...before, projectId: undefined, sectionId: undefined, updatedAt: changeTimeAfter(now, before),
                rev: nextRevision(before.rev), revBy: deviceId } })),
    };
};


export const projectDeleteUndoEffect = (scope: PreparedProjectDeleteUndo['scope'],
    links: readonly DetachedProjectTask[], deviceId: string, now: string, version: 1 | 2 = 2): PreparedProjectDeleteUndo['effect'] => {


    const restored = projectRestoreEffect({ ...scope,
        tasks: scope.tasks.filter((row) => row.projectId === scope.project.id) }, deviceId, now, version);
    const restoredSections = replaceEntitiesInArray(scope.sections, restored.sections.map((row) => row.after));
    const restoredTasks = replaceEntitiesInArray(scope.tasks, restored.tasks.map((row) => row.after));
    const candidates = scope.linkedTasks.flatMap(({ row }) => row ? [row] : []);
    const projectedCandidates = candidates.map((row) =>
        restored.tasks.find((pair) => pair.before.id === row.id)?.after ?? row);
    const reattachments = projectDeleteUndoReattachments(scope.project.id, links,
        restoredSections, projectedCandidates);
    const reserveOrder = createProjectOrderReserver(restoredTasks);
    return { project: restored.project, sections: restored.sections,
        tasks: [...restored.tasks, ...reattachments.map(({ id, updates }) => {
            const before = candidates.find((row) => row.id === id)!;
            const container = buildTaskContainerMovePatch({ task: before, updates,
                allProjects: [restored.project.after], allSections: restoredSections,
                allAreas: scope.area ? [scope.area] : [], reserveProjectOrder: false });
            if (!container.ok) throw new Error(container.error);
            const normalized = normalizeTaskUpdate(before, { ...updates, ...container.updates });
            const adjusted = reserveTaskContainerProjectOrder({ task: before,
                updates: { ...normalized, ...container.updates }, projectOrderReserver: reserveOrder });
            const { updatedTask } = applyTaskUpdates(before, { ...adjusted,
                rev: nextRevision(before.rev), revBy: deviceId }, now);
            return { before, after: updatedTask };
        })] };
};

const sameOwnedRows = <T extends { id: string }>(current: T[], frozen: T[], same: (a: T, b: T) => boolean) => {
    if (current.length !== frozen.length || new Set(frozen.map((row) => row.id)).size !== frozen.length) return false;
    const byId = new Map(current.map((row) => [row.id, row]));
    return byId.size === current.length && frozen.every((row) => {
        const saved = byId.get(row.id);
        return saved !== undefined && same(saved, row);
    });
};

const projectDeleteScopeRows = (state: TaskStore, projectId: string) => {
    const sections = state._allSections.filter((section) => section.projectId === projectId);
    const sectionIds = new Set(sections.map((section) => section.id));
    const tasks = state._allTasks.filter((task) => task.projectId === projectId
        || (task.sectionId !== undefined && sectionIds.has(task.sectionId)));
    return { sections, tasks };
};

const projectLifecycleScopeRows = (state: TaskStore, projectId: string) => {
    const sections = state._allSections.filter((section) => section.projectId === projectId);
    const sectionIds = new Set(sections.map((section) => section.id));
    const tasks = state._allTasks.filter((task) => task.projectId === projectId
        || (!task.projectId && task.sectionId !== undefined && sectionIds.has(task.sectionId)));
    return { sections, tasks };
};

const projectRepeatDate = { day: addDays, week: addWeeks, month: addMonths, year: addYears };

const isValidProjectRepeatPatch = (patch: Partial<Project>) => {
    const hasCount = Object.prototype.hasOwnProperty.call(patch, 'repeatAfterCount');
    const hasUnit = Object.prototype.hasOwnProperty.call(patch, 'repeatAfterUnit');
    return hasCount === hasUnit && isValidProjectRepeatInterval(patch);
};

const nextProjectRun = (state: TaskStore, source: Project, now: string, deviceId: string) => {
    const count = normalizeProjectRepeatAfterCount(source.repeatAfterCount);
    const unit = normalizeProjectRepeatAfterUnit(source.repeatAfterUnit);
    if (!count || !unit) return null;
    const nextId = (kind: string, sourceId: string, ownerId?: string) =>
        generateDeterministicUUID(JSON.stringify(['repeat-project', source.id, kind, sourceId, ownerId]));
    if (state._allProjects.some(project => project.id === nextId('project', source.id))) return null;

    const { tasks, sections } = projectLifecycleScopeRows(state, source.id);
    const steps = tasks.filter(task => !task.deletedAt && !task.cancelledAt
        && !(task.status === 'done' && hasRecurrenceRule(task.recurrence))).sort(compareTasksByProjectOrder);
    const copy = projectDuplicateEffect({ project: source, area: null, tasks: steps, sections,
        sameAreaProjects: state._allProjects.filter(row => !row.deletedAt && row.areaId === source.areaId),
    }, deviceId, now, nextId, true);
    const startDate = format(projectRepeatDate[unit](new Date(now), count), 'yyyy-MM-dd');
    const project: Project = { ...copy.project, title: source.title, status: 'active', startDate,
        dueDate: undefined, reviewAt: undefined, calendarReference: undefined };
    return { project, sections: copy.sections, tasks: copy.tasks.map((task, order) => ({
        ...task, order, orderNum: order, startTime: task.status === 'reference' ? undefined : startDate,
        recurrence: undefined, relativeStartOffset: undefined, showFutureRecurrence: undefined,
        timeSpentMinutes: undefined, projectArchivedAt: undefined, statusBeforeProjectArchive: undefined,
        completedAtBeforeProjectArchive: undefined, isFocusedTodayBeforeProjectArchive: undefined,
    })) };
};

export const logNativeProjectRunCreated = () => {
    logInfo('Next project run saved', { scope: 'store', category: 'storage', force: true,
        context: { releaseCheck: 'v1.3.10/native-project-repeat', outcome: 'created' } });
};

const afterRows = <T extends { id: string }>(scope: T[], effect: { before: T; after: T }[]) =>
    scope.map((row) => effect.find((pair) => pair.before.id === row.id)?.after ?? row);

const sameLinkedTasks = (state: TaskStore, linked: PreparedProjectDeleteUndo['scope']['linkedTasks']) =>
    linked.every(({ id, row }) => {
        const current = state._tasksById.get(id) ?? null;
        return current === null || row === null ? current === row : sameTaskSqliteRow(current, row);
    });

export const projectFocusEffect = (project: Project, focusedProjectCount: number, focused: boolean,
    deviceId: string, now: string): PreparedProjectFocus['effect'] | null => {
    const update = projectFocusToggleUpdate(project, focusedProjectCount);
    return update?.isFocused === focused ? { project: { before: project, after: {
        ...project, ...update, updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    } } } : null;
};

export const normalizeProjectRenameTitle = (title: string): string => title.trim();


export const projectRenameEffect = (project: Project, title: string, deviceId: string,
    now: string): PreparedProjectRename['effect'] => {
    const normalizedTitle = normalizeProjectRenameTitle(title);
    const transition = applyProjectLifecycleTransition(project, { title: normalizedTitle }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};

export const projectFlowEffect = (project: Project, action: Extract<ProjectFlowAction, { kind: 'toggleType' | 'setScope' }>, deviceId: string,
    now: string): Extract<PreparedProjectFlow, { version: 1 }>['effect'] | null => {
    if (action.kind === 'setScope' && (!project.isSequential || project.sequentialScope === action.scope)) return null;


    const patch: Partial<Project> = action.kind === 'toggleType'
        ? { isSequential: !project.isSequential, ...(project.perSectionFlow === true ? { perSectionFlow: false } : {}) }
        : { sequentialScope: action.scope };
    const transition = applyProjectLifecycleTransition(project, patch, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};

export const projectFlowSections = (projectId: string, sections: readonly Section[]): Section[] =>
    sections.filter((section) => section.projectId === projectId)
        .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

const sameProjectFlowSections = (left: readonly Section[], right: readonly Section[]): boolean =>
    left.length === right.length && left.every((section, index) =>
        section.id === right[index].id && sameSectionSqliteRow(section, right[index]));

export const projectFlowModeEffect = (project: Project, sections: readonly Section[], mode: ProjectFlowMode,
    deviceId: string, now: string): Extract<PreparedProjectFlow, { version: 2 }>['effect'] | null => {
    const plan = planProjectFlowModeChange(project, sections, mode);
    if (!plan) return null;
    const transition = applyProjectLifecycleTransition(project, plan.project, [], [], now, deviceId);
    const choiceById = new Map(plan.sections.map((entry) => [entry.id, entry.isSequential]));
    return {
        project: { before: project, after: normalizeProjectLifecycleFields({
            ...project, ...transition.projectUpdates,
            updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
        }) },
        sections: sections.filter((section) => choiceById.has(section.id)).map((before) => ({
            before, after: { ...before, isSequential: choiceById.get(before.id),
                updatedAt: changeTimeAfter(now, before), rev: nextRevision(before.rev), revBy: deviceId },
        })),
    };
};

export const projectTaskSortEffect = (project: Project, sortBy: TaskSortBy, deviceId: string,
    now: string): PreparedProjectTaskSort['effect'] | null => {
    const desired = normalizeProjectTaskSortBy(sortBy);
    if (normalizeProjectTaskSortBy(project.taskSortBy) === desired) return null;
    const transition = applyProjectLifecycleTransition(project, { taskSortBy: desired }, [], [], now, deviceId);
    const after = normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    });
    if (!desired) delete after.taskSortBy;
    return { project: { before: project, after } };
};


export const isProjectNotesWriteNoop = (project: Project, text: string): boolean =>
    project.supportNotes === text || (text === '' && !project.supportNotes);


export const projectNotesWriteEffect = (project: Project, text: string, deviceId: string,
    now: string): PreparedProjectNotesWrite['effect'] => {
    const transition = applyProjectLifecycleTransition(project, { supportNotes: text }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectTagsWriteEffect = (project: Project, intent: ProjectTagsIntent, deviceId: string,
    now: string): PreparedProjectTagsWrite['effect'] | null => {
    const tagIds = projectTagsForIntent(project.tagIds ?? [], intent);
    if (taskEditValuesEqual(project.tagIds ?? [], tagIds)) return null;
    const transition = applyProjectLifecycleTransition(project, { tagIds }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectAttachmentWriteEffect = (project: Project, intent: ProjectAttachmentIntent, ids: string[],
    deviceId: string, now: string): PreparedProjectAttachmentWrite['effect'] | null => {
    let attachments: NonNullable<Project['attachments']>;
    if (intent.kind === 'add') {
        let index = 0;
        const batch = planAttachmentLinkBatch(intent.text, { newId: () => ids[index++] ?? '', now, t: (key) => key });
        if (batch.kind !== 'add' || index !== ids.length || ids.some((id) => (project.attachments ?? []).some((row) => row.id === id))) return null;
        attachments = [...(project.attachments ?? []), ...batch.added];
    } else {
        const target = project.attachments?.find((row) => row.id === intent.attachmentId);
        if (ids.length !== 1 || ids[0] !== intent.attachmentId || target?.kind !== 'link' || target.deletedAt) return null;
        attachments = softDeleteAttachment(project.attachments ?? [], intent.attachmentId, now);
    }
    const transition = applyProjectLifecycleTransition(project, { attachments }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectFileRemoveWriteEffect = (project: Project, intent: ProjectFileRemoveIntent, ids: string[],
    deviceId: string, now: string): PreparedProjectFileRemoveWrite['effect'] | null => {
    const target = project.attachments?.find((row) => row.id === intent.attachmentId);
    if (intent.kind !== 'remove' || ids.length !== 1 || ids[0] !== intent.attachmentId
        || target?.kind !== 'file' || target.deletedAt) return null;
    const attachments = softDeleteAttachment(project.attachments ?? [], intent.attachmentId, now);
    const transition = applyProjectLifecycleTransition(project, { attachments }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectFileAddWriteEffect = (project: Project, attachment: Attachment, deviceId: string,
    now: string): PreparedProjectFileAddWrite['effect'] | null => {
    if (attachment.kind !== 'file' || (project.attachments?.length ?? 0) >= 1_000
        || project.attachments?.some((row) => row.id === attachment.id)) return null;
    const attachments = [...(project.attachments ?? []), attachment];
    const transition = applyProjectLifecycleTransition(project, { attachments }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectStatusEffect = (project: Project, status: 'active' | 'waiting' | 'someday',
    deviceId: string, now: string): PreparedProjectStatus['effect'] => {
    const transition = applyProjectLifecycleTransition(project, { status }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const projectLifecycleEffect = (scope: PreparedProjectLifecycle['scope'],
    action: PreparedProjectLifecycle['request']['action'], deviceId: string,
    now: string): PreparedProjectLifecycle['effect'] => {
    let updates: Partial<Project>;
    switch (action) {
        case 'complete': updates = { status: 'archived' }; break;
        case 'cancel': updates = { status: 'archived', cancelledAt: now }; break;
        case 'reactivate': updates = { status: 'active' }; break;
        default: throw new Error('Unknown Project lifecycle action');
    }
    const transition = applyProjectLifecycleTransition(scope.project, updates,
        scope.tasks, scope.sections, now, deviceId);
    const incomingStatus = transition.projectUpdates.status ?? scope.project.status;
    const statusChanged = incomingStatus !== scope.project.status;
    const projectAfter = normalizeProjectLifecycleFields({
        ...scope.project,
        ...transition.projectUpdates,
        ...(statusChanged && incomingStatus !== 'active' ? { isFocused: false } : {}),
        updatedAt: changeTimeAfter(now, scope.project),
        rev: nextRevision(scope.project.rev),
        revBy: deviceId,
    });
    return {
        project: { before: scope.project, after: projectAfter },
        tasks: scope.tasks.flatMap((before, index) => {
            const after = transition.tasks[index];
            return taskEditValuesEqual(before, after) ? [] : [{ before, after }];
        }),
        sections: scope.sections.flatMap((before, index) => {
            const after = transition.sections[index];
            return taskEditValuesEqual(before, after) ? [] : [{ before, after }];
        }),
    };
};


export const projectCalendarReferenceEffect = (project: Project, value: Project['calendarReference'],
    deviceId: string, now: string): PreparedProjectDate['effect'] => ({
    project: { before: project, after: { ...project, calendarReference: value,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId } },
});

export const projectDateEffect = (project: Project, field: 'startDate' | 'dueDate' | 'reviewAt', value: string | null,
    deviceId: string, now: string): PreparedProjectDate['effect'] => {
    const transition = applyProjectLifecycleTransition(project, { [field]: value ?? undefined }, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};


export const isProjectDateNoop = (project: Project, field: 'startDate' | 'dueDate' | 'reviewAt', value: string | null): boolean =>
    value === null ? !project[field] : project[field] === value;


export const projectAreaOrderMax = (projects: readonly Project[], areaId: string | null): number => projects
    .filter((project) => (project.areaId ?? null) === areaId)
    .reduce((max, project) => Math.max(max, Number.isFinite(project.order) ? project.order : -1), -1);


export const projectAreaSelection = (project: Project, updates: Partial<Project>,
    projects: readonly Project[], areas: readonly Area[]) => {
    const selected = Object.prototype.hasOwnProperty.call(updates, 'areaId');
    const areaId = selected ? updates.areaId ?? undefined : project.areaId;
    const changed = selected && (areaId ?? undefined) !== (project.areaId ?? undefined);
    const areaTitle = selected
        ? (areaId ? areas.find((area) => area.id === areaId && !area.deletedAt)?.name?.trim() || undefined : undefined)
        : project.areaTitle;
    const metadataChanged = selected && (changed || areaTitle !== project.areaTitle);
    const order = changed && !Number.isFinite(updates.order)
        ? projectAreaOrderMax(projects, areaId ?? null) + 1 : updates.order;
    const overrideSelected = Object.prototype.hasOwnProperty.call(updates, 'colorOverride');
    const colorOverride = overrideSelected ? updates.colorOverride : project.colorOverride;
    const color = colorOverride ?? (areaId ? areas.find((area) => area.id === areaId && !area.deletedAt)?.color : undefined) ?? DEFAULT_PROJECT_COLOR;
    return { selected, metadataChanged, fields: {
        ...(selected ? { areaId, areaTitle } : {}),
        ...(selected || overrideSelected ? { color } : {}),
    }, order };
};


export const projectAreaEffect = (project: Project, areaId: string | null,
    projects: readonly Project[], areas: readonly Area[], deviceId: string,
    now: string, colorUpdate?: Pick<Project, 'colorOverride'>, version: 1 | 2 = 2): PreparedProjectArea['effect'] => {
    const area = projectAreaSelection(project, { areaId: areaId ?? undefined, ...colorUpdate }, projects, areas);
    const patch: Partial<Project> = { ...area.fields, ...colorUpdate, ...(Number.isFinite(area.order) ? { order: area.order } : {}) };

    if (version === 1) delete patch.color;
    const transition = applyProjectLifecycleTransition(project, patch, [], [], now, deviceId);
    return { project: { before: project, after: normalizeProjectLifecycleFields({
        ...project, ...transition.projectUpdates,
        updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
    }) } };
};

export const buildNewProject = ({
    title,
    color,
    initialProps,
    existingProjects,
    existingAreas,
    settings,
    deviceId,
    now,
    id,
}: BuildNewProjectParams): Project => {
    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    const targetAreaId = initialProps?.areaId;
    const maxOrder = existingProjects
        .filter((project) => (project.areaId ?? undefined) === (targetAreaId ?? undefined))
        .reduce((max, project) => Math.max(max, Number.isFinite(project.order) ? project.order : -1), -1);
    const baseOrder = Number.isFinite(initialProps?.order) ? (initialProps?.order as number) : maxOrder + 1;
    const hasExplicitFlowMode = Boolean(
        initialProps && Object.prototype.hasOwnProperty.call(initialProps, 'isSequential')
    );
    const useSequentialDefault = !hasExplicitFlowMode
        && settings.gtd?.defaultProjectFlowMode === 'sequential';

    const baseProject: Project = {
        id: id ?? uuidv4(),
        title: trimmedTitle,
        color: initialProps?.colorOverride ?? (targetAreaId
            ? existingAreas.find((area) => area.id === targetAreaId && !area.deletedAt)?.color : undefined) ?? initialProps?.color ?? color ?? DEFAULT_PROJECT_COLOR,
        order: baseOrder,
        status: 'active',
        rev: 1,
        revBy: deviceId,
        createdAt: now,
        updatedAt: now,


        isSequential: false,
        isFocused: false,
        ...(useSequentialDefault ? { isSequential: true } : {}),
        tagIds: [],
    };
    const project: Project = {
        ...baseProject,
        ...initialProps,
        color: baseProject.color,
        tagIds: initialProps?.tagIds ?? [],
    };


    const lifecycleProject = normalizeProjectLifecycleFields({
        ...project,
        ...normalizeProjectUpdate(baseProject, initialProps ?? {}),
        archivedAt: project.status === 'archived' ? now : undefined,
    });

    const areaTitle = lifecycleProject.areaId
        ? existingAreas.find((area) => area.id === lifecycleProject.areaId && !area.deletedAt)?.name?.trim() || undefined
        : undefined;
    return areaTitle === lifecycleProject.areaTitle ? lifecycleProject : { ...lifecycleProject, areaTitle };
};

const commitProjectAvailabilityWrite = async (input: SelectedProjectAvailabilityWrite, authority: PreparedAreaAuthority,
    { set, debouncedSave, getSaveGeneration }: Pick<ProjectActionContext, 'set' | 'debouncedSave' | 'getSaveGeneration'>,
    ordinary: boolean): Promise<PreparedTaskEditResult> => {
    let result: PreparedTaskEditResult = { success: false, reason: 'conflict' };
    const planned = ordinary && input.outcome !== undefined
        ? projectWebDavAvailabilityWritePlan(input.before, input.rawBefore, input.attachmentId, input.targetURI,
            input.deviceIdBefore, input.deviceIdToInitialize, input.updateAt, input.outcome === 'noop' ? 'available' : 'unrecoverable')
        : (ordinary ? projectFileAvailabilityWritePlan : projectAvailabilityWritePlan)(input.before, input.rawBefore, input.attachmentId, input.targetURI,
            input.deviceIdBefore, input.deviceIdToInitialize, input.updateAt);
    if (!planned || !taskEditValuesEqual(planned, input)) return result;
    set((state) => {
        const bound = authority.state, durable = authority.snapshot;
        if (state._allTasks !== bound._allTasks || state._allProjects !== bound._allProjects
            || state._allSections !== bound._allSections || state._allAreas !== bound._allAreas
            || state._allPeople !== bound._allPeople || state.settings !== bound.settings
            || state.lastDataChangeAt !== bound.lastDataChangeAt || state.persistenceFailure) return state;
        const matches = durable.projects.filter((row) => row.id === input.projectId);
        const current = matches.length === 1 ? matches[0] : undefined;
        const live = state._projectsById.get(input.projectId);
        if (!current || !live || !projectFileAddLiveRowMatches(live, current)) return state;
        if (ordinary && sameProjectAvailabilityRawRow(current, input.rawAfter)
            && (durable.settings.deviceId ?? null) === (input.deviceIdBefore ?? input.deviceIdToInitialize)
            && (state.settings.deviceId ?? null) === (input.deviceIdBefore ?? input.deviceIdToInitialize)) {
            result = { success: true, id: current.id, outcome: 'replayed' }; return state;
        }
        if (!sameProjectAvailabilityRawRow(current, input.rawBefore)
            || !taskEditValuesEqual(rawReadProjectSnapshot(current), input.before)
            || (durable.settings.deviceId ?? null) !== input.deviceIdBefore
            || (state.settings.deviceId ?? null) !== input.deviceIdBefore) return state;
        const after = { ...planned.after };
        rememberRawReadRow(after, Object.fromEntries(PROJECT_SQLITE_COLUMNS.map((column, index) =>
            [column, index < planned.rawAfter.length ? planned.rawAfter[index] : null])), PROJECT_SQLITE_COLUMNS, projectToSqliteRow(after));
        const projects = replaceEntitiesInArray(durable.projects, [after]);
        const settings = input.deviceIdToInitialize
            ? { ...durable.settings, deviceId: input.deviceIdToInitialize } : durable.settings;
        persist(set, debouncedSave, { ...state, _allTasks: durable.tasks, _allProjects: durable.projects,
            _allSections: durable.sections ?? [], _allAreas: durable.areas ?? [], _allPeople: durable.people ?? [], settings: durable.settings },
        { ...durable, projects, settings });
        const lastDataChangeAt = getNextDataChangeAt(state.lastDataChangeAt);
        authority.saveBoundary = { taskReference: state._allTasks, lastDataChangeAt,
            generation: getSaveGeneration(), failure: state.persistenceFailure };
        result = { success: true, id: current.id, outcome: 'applied' };
        return { _allProjects: replaceEntitiesInArray(state._allProjects, [after]), lastDataChangeAt,
            ...(input.deviceIdToInitialize ? { settings: { ...state.settings, deviceId: input.deviceIdToInitialize } } : {}) };
    });
    return result;
};


export const projectPurgeEffect = (project: Project, tasks: readonly Task[], sections: readonly Section[],
    deviceId: string, now: string) => {
    const purgedSections = sections.filter((row) => row.projectId === project.id);
    const sectionIds = new Set(purgedSections.map((row) => row.id));
    const purgedAt = changeTimeAfter(now, project, purgedSections);
    return {
        project: { before: project, after: compactPurgedProjectForLocalStorage({ ...project,
            deletedAt: project.deletedAt ?? now, purgedAt, updatedAt: purgedAt,
            rev: nextRevision(project.rev), revBy: deviceId }) },
        sections: purgedSections.map((before) => ({ before,
            after: compactPurgedProjectSectionTombstone({ ...before,
                rev: nextRevision(before.rev), revBy: deviceId }, purgedAt) })),
        tasks: tasks.filter((row) => !row.deletedAt && (row.projectId === project.id
            || Boolean(row.sectionId && sectionIds.has(row.sectionId)))).map((before) => ({ before,
            after: { ...before, projectId: undefined, sectionId: undefined, updatedAt: changeTimeAfter(now, before),
                rev: nextRevision(before.rev), revBy: deviceId } })),
    };
};

export const logProjectFlowModeSaved = (mode: string, sectionDefaults: number,
    releaseCheck: 'v1.3.7/section-flow-mode' | 'v1.3.9/ios-project-flow-mode' = 'v1.3.7/section-flow-mode'): void => {
    logInfo('Project flow mode saved', { scope: 'store', category: 'storage',
        context: { releaseCheck: releaseCheck === 'v1.3.9/ios-project-flow-mode'
            ? 'v1.3.9/ios-project-flow-mode' : 'v1.3.7/section-flow-mode', mode, sectionDefaults } });
};

const logProjectArchiveTaxonomy = (operation: 'update' | 'native-lifecycle') => logInfo('Project archive taxonomy retained', {
    scope: 'store', category: 'storage', context: { releaseCheck: 'v1.3.8/project-archive-taxonomy', operation },
});

export const createProjectCoreActions = ({
    set,
    get,
    debouncedSave,
    flushPendingSave,
    getSaveGeneration,
}: ProjectActionContext): ProjectCoreActions => ({
    addProject: async (title: string, color: string, initialProps?: Partial<Project>) => {
        if (initialProps && !isValidProjectRepeatPatch(initialProps)) {
            set({ error: 'Choose a repeat unit and a whole number from 1 to 1200' });
            return null;
        }
        if (initialProps?.calendarReference != null && !isProjectCalendarReference(initialProps.calendarReference)) {
            set({ error: 'Invalid project calendar reference' });
            return null;
        }
        if (!isValidProjectColorOverride(initialProps?.colorOverride)) {
            set({ error: 'Project color must be a six-digit hex color' });
            return null;
        }
        const changeAt = Date.now();
        const trimmedTitle = typeof title === 'string' ? title.trim() : '';
        if (!trimmedTitle) {
            set({ error: 'Project title is required' });
            return null;
        }
        if (
            initialProps
            && Object.prototype.hasOwnProperty.call(initialProps, 'cancelledAt')
            && initialProps.cancelledAt != null
            && normalizeCancellationTimestamp(initialProps.cancelledAt) === undefined
        ) {
            set({ error: 'Cancellation timestamp must be an ISO datetime with timezone' });
            return null;
        }
        const targetAreaId = typeof initialProps?.areaId === 'string' ? initialProps.areaId : undefined;
        let createdProject: Project | null = null;
        let existingProject: Project | null = null;
        set((state) => {
            const duplicate = findSelectableProjectByTitleAndArea(state._allProjects, trimmedTitle, targetAreaId);
            if (duplicate) {
                existingProject = duplicate;
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);
            const now = new Date().toISOString();
            const newProject = buildNewProject({
                title: trimmedTitle,
                color,
                initialProps,
                existingProjects: state._allProjects,
                existingAreas: state._allAreas,
                settings: state.settings,
                deviceId: deviceState.deviceId,
                now,
            });
            createdProject = newProject;
            const newAllProjects = [...state._allProjects, newProject];
            const settings = retainProjectTaxonomy(deviceState.settings, undefined, newProject);
            persist(set, debouncedSave, state, {
                projects: newAllProjects,
                settings,
            });
            return {
                _allProjects: newAllProjects,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                settings,
            };
        });
        if (existingProject) {
            return existingProject;
        }
        return createdProject;
    },


    commitPreparedProjectCreate: async (input: PreparedProjectCreate): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict', error: 'Prepared project creation conflicts with current data' };
        set((state) => {
            const existing = state._projectsById.get(input.project.id);
            const sameRow = existing && JSON.stringify(projectToSqliteRow(existing)) === JSON.stringify(projectToSqliteRow(input.project));

            if (sameRow) {
                result = { success: true, id: input.project.id, outcome: 'replayed' };
                return state;
            }
            if (existing || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || (state.settings.gtd?.defaultProjectFlowMode ?? null) !== input.defaultProjectFlowMode) return state;
            const area = input.selectedArea;
            if (area) {
                const current = state._areasById.get(area.id);
                if (!current || current.deletedAt || current.name !== area.name
                    || (current.color ?? null) !== area.color) return state;
            }
            const max = projectAreaOrderMax(state._allProjects, area?.id ?? null);
            if (max !== input.orderMax
                || findSelectableProjectByTitleAndArea(state._allProjects, input.project.title, area?.id)) return state;
            const projects = [...state._allProjects, input.project];
            const settings = retainProjectTaxonomy(input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings, undefined, input.project);
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: input.project.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectFocus: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Focus conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectFocusEffect(current, countFocusedLiveProjects(state._allProjects), input.request.focused,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectRename: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project rename conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const normalized = normalizeProjectRenameTitle(input.request.title);
            if (!normalized || normalized === current.title) return state;
            const planned = projectRenameEffect(current, normalized,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectFlow: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project flow conflicts with current data' };
        set((state) => {
            if (input.version === 3) {
                const section = state._allSections.find((row) => row.id === input.request.action.sectionId);
                if (section && !section.deletedAt && !('purgedAt' in section)
                    && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                    && sameSectionSqliteRow(section, input.effect.section.after)) {
                    result = { success: true, id: input.request.projectId, outcome: 'replayed' };
                    return state;
                }
                const parent = state._projectsById.get(input.request.projectId);
                if (!parent || parent.deletedAt || parent.purgedAt || parent.status === 'archived'
                    || getProjectFlowMode(parent) !== 'perSection' || !sameProjectSqliteRow(parent, input.scope.project)
                    || !section || section.deletedAt || 'purgedAt' in section || section.projectId !== parent.id
                    || !sameSectionSqliteRow(section, input.scope.section)
                    || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                    || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)) return state;
                const planned = sectionFlowEffect(section, input.request.action.sequential,
                    input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
                if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
                const sections = replaceEntitiesInArray(state._allSections, [planned.section.after]);
                const settings = input.deviceIdToInitialize
                    ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
                persist(set, debouncedSave, state, { sections,
                    ...(settings !== state.settings ? { settings } : {}) });
                result = { success: true, id: parent.id, outcome: 'applied' };
                return { _allSections: sections, settings,
                    lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
            }
            const current = state._projectsById.get(input.request.projectId);
            const sections = input.version === 2 ? projectFlowSections(input.request.projectId, state._allSections) : [];
            const sectionAfterById = input.version === 2
                ? new Map(input.effect.sections.map((pair) => [pair.after.id, pair.after])) : new Map<string, Section>();
            const receiptSections = input.version === 2
                ? input.scope.sections.map((section) => sectionAfterById.get(section.id) ?? section) : [];
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)
                && (input.version === 1 || sameProjectFlowSections(sections, receiptSections))) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || input.version === 2 && !sameProjectFlowSections(sections, input.scope.sections)) return state;
            const planned = input.version === 2
                ? projectFlowModeEffect(current, sections, input.request.action.mode,
                    input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt)
                : projectFlowEffect(current, input.request.action,
                    input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const nextSections = input.version === 2 && input.effect.sections.length > 0
                ? replaceEntitiesInArray(state._allSections, input.effect.sections.map((pair) => pair.after)) : state._allSections;
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(input.version === 2 ? { sections: nextSections } : {}),
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                ...(input.version === 2 ? { _allSections: nextSections } : {}),
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectTaskSort: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project task sort conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectTaskSortEffect(current, input.request.sortBy,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectNotesWrite: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Notes edit conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || isProjectNotesWriteNoop(current, input.request.text)) return state;
            const planned = projectNotesWriteEffect(current, input.request.text,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectTagsWrite: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Tags edit conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectTagsWriteEffect(current, input.request.intent,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = retainProjectTaxonomy(input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings, current, planned.project.after);
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectAttachmentWrite: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project attachment edit conflicts with current data' };
        const intent = input.request.intent;
        if ('version' in input && input.version !== 1
            || intent.kind === 'remove' && input.scope.project.attachments
                ?.find((row) => row.id === intent.attachmentId)?.kind !== 'link') return result;
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectAttachmentWriteEffect(current, input.request.intent, input.result.attachmentIds,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectFileRemoveWrite: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project file removal conflicts with current data' };
        if (input.version !== 2 || input.request.intent.kind !== 'remove'
            || input.scope.project.attachments?.find((row) => row.id === input.request.intent.attachmentId)?.kind !== 'file') return result;
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectFileRemoveWriteEffect(current, input.request.intent, input.result.attachmentIds,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!planned || !taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectFileAddWrite: async (input, authority): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project file Add conflicts with current data' };
        if ((input.version !== 3 && input.version !== 4) || input.kind !== 'project-file-add'
            || input.version === 3 && ('version' in input.request || 'sourceSha256' in input.request)
            || input.version === 4 && (input.request.version !== 2
                || typeof input.request.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(input.request.sourceSha256)
                || input.attachment.fileHash !== input.request.sourceSha256)
            || input.attachment.id !== input.request.requestId || input.result.id !== input.request.projectId
            || !taskEditValuesEqual(input.result.attachmentIds, [input.request.requestId])) return result;
        const planned = projectFileAddWriteEffect(input.scope.project, input.attachment,
            input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
        if (!planned || !taskEditValuesEqual(planned, input.effect)) return result;
        set((state) => {
            const bound = authority.state, durable = authority.snapshot;
            if (state._allTasks !== bound._allTasks || state._allProjects !== bound._allProjects
                || state._allSections !== bound._allSections || state._allAreas !== bound._allAreas
                || state._allPeople !== bound._allPeople || state.settings !== bound.settings
                || state.lastDataChangeAt !== bound.lastDataChangeAt) return state;
            const matches = durable.projects.filter((row) => row.id === input.request.projectId);
            const current = matches.length === 1 ? matches[0] : undefined;
            const live = state._projectsById.get(input.request.projectId);
            if (!current || !live || !(projectFileAddLiveRowMatches(live, current)
                || state.persistenceFailure && projectFileAddLiveRowMatches(live, input.effect.project.after))) return state;
            if ((!input.deviceIdToInitialize || durable.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectFileAddSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (current.deletedAt || current.purgedAt || current.status === 'archived'
                || (durable.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectFileAddSqliteRow(current, input.scope.project)) return state;
            const projects = replaceEntitiesInArray(durable.projects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...durable.settings, deviceId: input.deviceIdToInitialize } : durable.settings;
            const liveSettings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, { ...state, _allTasks: durable.tasks, _allProjects: durable.projects,
                _allSections: durable.sections ?? [], _allAreas: durable.areas ?? [], _allPeople: durable.people ?? [], settings: durable.settings },
            { ...durable, projects, settings });
            const lastDataChangeAt = getNextDataChangeAt(state.lastDataChangeAt);
            authority.saveBoundary = { taskReference: state._allTasks, lastDataChangeAt,
                generation: getSaveGeneration(), failure: state.persistenceFailure };
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: replaceEntitiesInArray(state._allProjects, [planned.project.after]),
                settings: liveSettings, lastDataChangeAt };
        });
        return result;
    },

    commitSelectedProjectAvailability: (input, authority) =>
        commitProjectAvailabilityWrite(input, authority, { set, debouncedSave, getSaveGeneration }, false),
    commitPreparedProjectFileAvailability: (input, authority) =>
        commitProjectAvailabilityWrite(input, authority, { set, debouncedSave, getSaveGeneration }, true),

    commitPreparedProjectStatus: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project status conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || current.status === input.request.status
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectStatusEffect(current, input.request.status,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectDate: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project date conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || isProjectDateNoop(current, input.request.field, input.request.value)
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectDateEffect(current, input.request.field, input.request.value,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectCalendarReference: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project calendar reference conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const planned = projectCalendarReferenceEffect(current, input.request.value,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectArea: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Area conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);

            if (current && (!input.deviceIdToInitialize || state.settings.deviceId === input.deviceIdToInitialize)
                && sameProjectSqliteRow(current, input.effect.project.after)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current || current.deletedAt || current.purgedAt || current.status === 'archived'
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)) return state;
            const selected = input.scope.selectedArea;
            const area = selected ? state._areasById.get(selected.id) : null;
            if (selected && (!area || area.deletedAt || area.name !== selected.name
                || input.version === 2 && (area.color ?? null) !== selected.color)) return state;
            if (projectAreaOrderMax(state._allProjects, input.request.areaId) !== input.scope.orderMax) return state;
            if ((current.areaId ?? null) === input.request.areaId
                && (current.areaTitle ?? null) === (selected?.name.trim() || null)
                && (!Object.prototype.hasOwnProperty.call(input.request, 'colorOverride') || (current.colorOverride ?? null) === input.request.colorOverride
                    && (input.request.colorOverride !== null || Boolean(current.areaId) || current.color === DEFAULT_PROJECT_COLOR || current.color === '#6B7280'))) return state;
            const planned = projectAreaEffect(current, input.request.areaId, state._allProjects,
                state._allAreas, input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt,
                Object.prototype.hasOwnProperty.call(input.request, 'colorOverride') ? { colorOverride: input.request.colorOverride } : undefined, input.version ?? 1);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            persist(set, debouncedSave, state, { projects,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    setProjectFlowMode: async (id: string, mode: ProjectFlowMode) => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let outcome: 'missing' | 'unchanged' | 'saved' = 'missing';
        let sectionDefaults = 0;
        set((state) => {
            const project = state._projectsById.get(id);
            if (!project || project.deletedAt) return state;
            const plan = planProjectFlowModeChange(project, state._allSections, mode);
            if (!plan) {
                outcome = 'unchanged';
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);
            const deviceId = deviceState.deviceId;
            const transition = applyProjectLifecycleTransition(project, plan.project, [], [], now, deviceId);
            const nextProject = normalizeProjectLifecycleFields({
                ...project, ...transition.projectUpdates,
                updatedAt: changeTimeAfter(now, project), rev: nextRevision(project.rev), revBy: deviceId,
            });
            const choiceById = new Map(plan.sections.map((entry) => [entry.id, entry.isSequential]));
            const changedSections = state._allSections
                .filter((section) => choiceById.has(section.id))
                .map((section) => ({ ...section, isSequential: choiceById.get(section.id),
                    updatedAt: changeTimeAfter(now, section), rev: nextRevision(section.rev), revBy: deviceId }));
            sectionDefaults = changedSections.length;
            const newAllProjects = replaceEntitiesInArray(state._allProjects, [nextProject]);
            const newAllSections = changedSections.length > 0
                ? replaceEntitiesInArray(state._allSections, changedSections)
                : state._allSections;
            persist(set, debouncedSave, state, {
                projects: newAllProjects,
                sections: newAllSections,
                ...(deviceState.updated ? { settings: deviceState.settings } : {}),
            });
            outcome = 'saved';
            return {
                _allProjects: newAllProjects,
                _allSections: newAllSections,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                ...(deviceState.updated ? { settings: deviceState.settings } : {}),
            };
        });
        if (outcome === 'missing') {
            const message = 'Project not found';
            set({ error: message });
            return actionFail(message);
        }
        if (outcome === 'saved') {
            await flushPendingSave();
            logProjectFlowModeSaved(mode, sectionDefaults);
        }
        return actionOk();
    },

    cancelProject: async (id: string) => {
        const project = get()._projectsById.get(id);
        if (!project || project.deletedAt || project.purgedAt) {
            const message = 'Project not found';
            set({ error: message });
            return actionFail(message);
        }
        const alreadyCancelled = isProjectCancelled(project);
        const retryingFailedCancellation = alreadyCancelled && Boolean(get().persistenceFailure);
        if (!alreadyCancelled) {
            const result = await get().updateProject(id, {
                status: 'archived',
                cancelledAt: new Date().toISOString(),
            });
            if (!result.success) return result;
        } else if (retryingFailedCancellation) {


            await get().persistSnapshot();
        }
        try {
            await flushPendingSave();
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            const message = `Failed to save project cancellation: ${detail}`;
            set({ error: message });
            return actionFail(message);
        }
        if (!alreadyCancelled || retryingFailedCancellation) {
            logInfo('Commitment cancellation saved', {
                scope: 'store',
                category: 'storage',
                context: {
                    releaseCheck: 'v1.3.0/commitment-cancelled',
                    kind: 'project',
                    outcome: 'cancelled',
                    count: 1,
                },
            });
        }
        return actionOk({ id });
    },

    commitPreparedProjectLifecycle: async (input, raw): Promise<PreparedProjectLifecycleResult> => {
        let result: PreparedProjectLifecycleResult = { success: false, reason: 'conflict',
            error: 'Prepared Project lifecycle conflicts with current data' };
        let retainedTaxonomy = false;
        let repeated = false;
        set((memory) => {
            let state = memory;
            const durable = raw?.authority.snapshot;
            if (raw && durable) {
                const before = raw.authority.state;
                if (raw.requireBefore !== true || input.request.action !== 'complete'
                    || memory._allTasks !== before._allTasks || memory._allProjects !== before._allProjects
                    || memory._allSections !== before._allSections || memory._allAreas !== before._allAreas
                    || memory._allPeople !== before._allPeople || memory.settings !== before.settings
                    || memory.lastDataChangeAt !== before.lastDataChangeAt) return memory;
                const bound = <T extends { id: string }>(rows: T[], effects: { before: T; after: T }[], captures: { id: string; before: T | null }[]) =>
                    captures.length === effects.length && new Set(captures.map((row) => row.id)).size === captures.length
                    && effects.every((effect) => { const capture = captures.find((row) => row.id === effect.after.id);
                        const current = rows.filter((row) => row.id === effect.after.id);
                        return current.length === 1 && capture?.before !== null && taskEditValuesEqual(current[0], capture?.before); });
                const rawTasks = durable.tasks.map(rawReadTaskSnapshot);
                const rawProjects = durable.projects.map(rawReadProjectSnapshot);
                if (rawProjects.some((row) => !row) || rawTasks.some((row) => !row) || !bound(rawTasks.filter((row): row is Task => row !== null), input.effect.tasks, raw.rawBefore.tasks)
                    || !bound(rawProjects.filter((row): row is Project => row !== null), [input.effect.project], raw.rawBefore.projects)
                    || !bound(durable.sections ?? [], input.effect.sections, raw.rawBefore.sections)) return memory;
                const tasks = durable.tasks.map((task) => { const values = taskToSqliteRow(task);
                    return normalizeTaskForLoad(mapSqliteTaskRow(Object.fromEntries(TASK_SQLITE_COLUMNS.map((column, i) => [column, values[i]]))), input.updateAt); });
                const projects = durable.projects.map(normalizeProjectLifecycleFields); const sections = durable.sections ?? [];
                state = { ...memory, _allTasks: tasks, _allProjects: projects, _allSections: sections,
                    _tasksById: new Map(tasks.map((row) => [row.id, row])), _projectsById: new Map(projects.map((row) => [row.id, row])),
                    _sectionsById: new Map(sections.map((row) => [row.id, row])), settings: durable.settings };
            }
            const current = state._projectsById.get(input.request.projectId);
            if (!current || current.deletedAt || current.purgedAt) return memory;
            const { tasks, sections } = projectLifecycleScopeRows(state, current.id);
            const planned = projectLifecycleEffect(input.scope, input.request.action,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return memory;
            const sourceStatusMatches = input.request.action !== 'reactivate'
                ? current.status !== 'archived' : current.status === 'archived';
            if (!sourceStatusMatches || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || !sameOwnedRows(tasks, input.scope.tasks, sameTaskSqliteRow)
                || !sameOwnedRows(sections, input.scope.sections, sameSectionSqliteRow)) return memory;
            const run = input.request.action === 'complete'
                ? nextProjectRun(state, current, input.updateAt, input.deviceIdBefore ?? input.deviceIdToInitialize!) : null;
            repeated = run !== null;
            const withRun = <T,>(rows: T[], added: T[] | undefined) => added?.length ? [...rows, ...added] : rows;
            const projects = withRun(replaceEntitiesInArray(state._allProjects, [planned.project.after]), run ? [run.project] : undefined);
            const nextTasks = withRun(replaceEntitiesInArray(state._allTasks, planned.tasks.map((row) => row.after)), run?.tasks);
            const nextSections = withRun(replaceEntitiesInArray(state._allSections, planned.sections.map((row) => row.after)), run?.sections);
            const deviceSettings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            const settings = retainTaxonomyEffects(deviceSettings, planned.tasks, [planned.project]);
            retainedTaxonomy = settings !== deviceSettings;
            clearDerivedCache();
            if (raw && durable) {
                const tasks = withRun(replaceEntitiesInArray(durable.tasks, planned.tasks.map((row) => row.after)), run?.tasks);
                const projects = withRun(replaceEntitiesInArray(durable.projects, [planned.project.after]), run ? [run.project] : undefined);
                const sections = withRun(replaceEntitiesInArray(durable.sections ?? [], planned.sections.map((row) => row.after)), run?.sections);
                const freshTasks = tasks.map((row) => normalizeTaskForLoad(row));
                const freshProjects = projects.map(normalizeProjectLifecycleFields);
                persist(set, debouncedSave, { ...memory, _allTasks: durable.tasks, _allProjects: durable.projects,
                    _allSections: durable.sections ?? [], _allAreas: durable.areas ?? [], _allPeople: durable.people ?? [], settings: durable.settings },
                    { ...durable, tasks, projects, sections, settings });
                const lastDataChangeAt = getNextDataChangeAt(memory.lastDataChangeAt);
                raw.authority.saveBoundary = { taskReference: freshTasks, lastDataChangeAt,
                    generation: getSaveGeneration(), failure: memory.persistenceFailure };
                result = { success: true, id: current.id, outcome: 'applied', ...(repeated ? { nextRun: 'created' as const } : {}) };
                return { _allTasks: freshTasks, _allProjects: freshProjects, _allSections: sections,
                    _allAreas: durable.areas ?? [], _allPeople: durable.people ?? [], settings, lastDataChangeAt };
            }
            persist(set, debouncedSave, state, { projects, tasks: nextTasks, sections: nextSections,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied', ...(repeated ? { nextRun: 'created' as const } : {}) };
            return { _allProjects: projects, _allTasks: nextTasks, _allSections: nextSections, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        if (retainedTaxonomy && result.success) logProjectArchiveTaxonomy('native-lifecycle');
        return result;
    },

    updateProject: async (id: string, updates: Partial<Project>, intent?: 'complete') => {
        if (!isValidProjectRepeatPatch(updates)) {
            return actionFail('Choose a repeat unit and a whole number from 1 to 1200');
        }
        let repeated = false;
        let conflictingRecurrence = false;
        if (updates.calendarReference != null && !isProjectCalendarReference(updates.calendarReference)) {
            const message = 'Invalid project calendar reference';
            set({ error: message });
            return actionFail(message);
        }
        if (!isValidProjectColorOverride(updates.colorOverride)) {
            const message = 'Project color must be a six-digit hex color';
            set({ error: message });
            return actionFail(message);
        }
        const existing = get()._projectsById.get(id);
        if (intent === 'complete' && existing?.repeatAfterCount && existing.status === 'archived'
            && !existing.cancelledAt && !existing.deletedAt) {
            try {
                if (get().persistenceFailure) await get().retryPersistence();
                else await flushPendingSave();
                return get().persistenceFailure ? actionFail('Could not save project repetition') : actionOk();
            } catch (error) {
                return actionFail(error instanceof Error ? error.message : 'Could not save project repetition');
            }
        }
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let missingProject = false;
        let selectedAreaMetadataChanged = false;
        let retainedTaxonomy = false;
        if (
            Object.prototype.hasOwnProperty.call(updates, 'cancelledAt')
            && updates.cancelledAt != null
            && normalizeCancellationTimestamp(updates.cancelledAt) === undefined
        ) {
            const message = 'Cancellation timestamp must be an ISO datetime with timezone';
            set({ error: message });
            return actionFail(message);
        }
        set((state) => {
            const allProjects = state._allProjects;
            const oldProject = allProjects.find(p => p.id === id);
            if (!oldProject) {
                missingProject = true;
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);

            if (updates.repeatAfterCount != null && projectLifecycleScopeRows(state, id).tasks.some(task => !task.deletedAt
                && !['done', 'archived'].includes(task.status) && hasRecurrenceRule(task.recurrence))) {
                conflictingRecurrence = true;
                return state;
            }
            const lifecycle = applyProjectLifecycleTransition(
                oldProject,
                updates,
                state._allTasks,
                state._allSections,
                now,
                deviceState.deviceId,
            );
            let newAllTasks = lifecycle.tasks;
            let newAllSections = lifecycle.sections;
            const incomingStatus = lifecycle.projectUpdates.status ?? oldProject.status;
            const statusChanged = incomingStatus !== oldProject.status;

            let adjustedOrder = updates.order;


            const area = projectAreaSelection(oldProject, updates, allProjects, state._allAreas);
            selectedAreaMetadataChanged = area.metadataChanged;
            if (Number.isFinite(area.order)) adjustedOrder = area.order;

            const finalProjectUpdates: Partial<Project> = {
                ...lifecycle.projectUpdates,
                ...area.fields,
                ...(Number.isFinite(adjustedOrder) ? { order: adjustedOrder } : {}),
                ...(statusChanged && incomingStatus !== 'active'
                    ? { isFocused: false }
                    : {}),
            };


            let settings = retainTaxonomyEffects(deviceState.settings, state._allTasks.flatMap((before, index) =>
                newAllTasks[index] !== before ? [{ before, after: newAllTasks[index] }] : []));
            retainedTaxonomy = settings !== deviceState.settings;
            const retainUpdatedProject = (after: Project) => {
                settings = retainProjectTaxonomy(settings, oldProject, after);
                return after;
            };
            const newAllProjects = allProjects.map(project =>
                project.id === id
                    ? retainUpdatedProject({
                        ...normalizeProjectLifecycleFields({
                            ...project,
                            ...finalProjectUpdates,
                            updatedAt: changeTimeAfter(now, project),
                            rev: nextRevision(project.rev),
                            revBy: deviceState.deviceId,
                        }),
                    })
                    : project
            );

            if (intent === 'complete' && updates.status === 'archived' && !updates.cancelledAt
                && !oldProject.deletedAt && oldProject.status !== 'archived') {
                const next = nextProjectRun(state, oldProject, now, deviceState.deviceId);
                if (next) {
                    newAllProjects.push(next.project);
                    newAllTasks = [...newAllTasks, ...next.tasks];
                    newAllSections = [...newAllSections, ...next.sections];
                    repeated = true;
                }
            }
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                settings,
            });
            return {
                _allProjects: newAllProjects,
                _allTasks: newAllTasks,
                _allSections: newAllSections,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                settings,
            };
        });

        if (conflictingRecurrence) return actionFail('PROJECT_REPEAT_TASK_RECURRENCE');
        if (repeated || Object.prototype.hasOwnProperty.call(updates, 'repeatAfterCount')) {
            try {
                await flushPendingSave();
            } catch (error) {
                return actionFail(error instanceof Error ? error.message : 'Could not save project repetition');
            }
            if (get().persistenceFailure) return actionFail('Could not save project repetition');
        }
        if (repeated) {
            logInfo('Next project run saved', { scope: 'store', category: 'storage',
                context: { releaseCheck: 'v1.3.10/repeat-project' } });
        }
        if (missingProject) {
            const message = 'Project not found';
            logWarn('updateProject skipped: project not found', {
                scope: 'store',
                category: 'validation',
                context: { id },
            });
            set({ error: message });
            return actionFail(message);
        }
        if (retainedTaxonomy) logProjectArchiveTaxonomy('update');
        if (selectedAreaMetadataChanged) {
            logInfo('Project Area selection synchronized metadata', {
                scope: 'store', category: 'storage',
                context: { releaseCheck: 'v1.3.3/rn-project-area-selection-metadata' },
            });
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'colorOverride')) {
            await flushPendingSave();
            logInfo('Project color saved', { scope: 'store', category: 'storage',
                context: { releaseCheck: 'v1.3.7/project-color', mode: updates.colorOverride ? 'override' : 'area' } });
        }

        return actionOk();
    },

    deleteProject: async (id: string) => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let missingProject = false;
        set((state) => {
            const target = state._allProjects.find((project) => project.id === id && !project.deletedAt);
            if (!target) {
                missingProject = true;
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);
            const sections = state._allSections.filter((section) => section.projectId === id);
            const sectionIdsForProject = new Set(sections.map((section) => section.id));
            const scope = { project: target, sections,
                tasks: state._allTasks.filter((task) => task.projectId === id
                    || (task.sectionId !== undefined && sectionIdsForProject.has(task.sectionId))) };
            const effect = projectDeleteEffect(scope, deviceState.deviceId, now);
            const newAllProjects = replaceEntitiesInArray(state._allProjects, [effect.project.after]);
            const newAllSections = replaceEntitiesInArray(state._allSections, effect.sections.map((row) => row.after));
            const newAllTasks = replaceEntitiesInArray(state._allTasks, effect.tasks.map((row) => row.after));
            clearDerivedCache();
            const settings = retainTaxonomyEffects(deviceState.settings, effect.tasks, [effect.project]);
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                settings,
            });
            return {
                _allProjects: newAllProjects,
                _allTasks: newAllTasks,
                _allSections: newAllSections,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                settings,
            };
        });
        if (missingProject) {
            const message = 'Project not found';
            logWarn('deleteProject skipped: project not found', {
                scope: 'store',
                category: 'validation',
                context: { id },
            });
            set({ error: message });
            return actionFail(message);
        }
        return actionOk();
    },

    commitPreparedProjectDelete: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Delete conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (!current || current.purgedAt) return state;
            const { tasks, sections } = projectDeleteScopeRows(state, current.id);
            const planned = projectDeleteEffect(input.scope,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const expectedTasks = afterRows(input.scope.tasks, planned.tasks);
            const expectedSections = afterRows(input.scope.sections, planned.sections);
            const relevantAfterSections = new Set(expectedSections.map((row) => row.id));
            const relevantAfterTasks = expectedTasks.filter((row) => row.projectId === current.id
                || (row.sectionId !== undefined && relevantAfterSections.has(row.sectionId)));
            if (input.request.source !== 'archive' && sameProjectSqliteRow(current, planned.project.after)
                && (state.settings.deviceId ?? null) === (input.deviceIdToInitialize ?? input.deviceIdBefore)
                && sameOwnedRows(sections, expectedSections, sameSectionSqliteRow)
                && expectedTasks.every((row) => {
                    const saved = state._tasksById.get(row.id);
                    return saved && sameTaskSqliteRow(saved, row);
                }) && sameOwnedRows(tasks, relevantAfterTasks, sameTaskSqliteRow)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (current.deletedAt || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || !sameOwnedRows(tasks, input.scope.tasks, sameTaskSqliteRow)
                || !sameOwnedRows(sections, input.scope.sections, sameSectionSqliteRow)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const nextTasks = replaceEntitiesInArray(state._allTasks, planned.tasks.map((row) => row.after));
            const nextSections = replaceEntitiesInArray(state._allSections, planned.sections.map((row) => row.after));
            const settings = retainTaxonomyEffects(input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings,
                planned.tasks, [planned.project]);
            clearDerivedCache();
            persist(set, debouncedSave, state, { projects, tasks: nextTasks, sections: nextSections,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, _allTasks: nextTasks, _allSections: nextSections, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    commitPreparedProjectDeleteUndo: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Delete Undo conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.delete.request.projectId);
            if (!current || current.purgedAt) return state;
            const links = input.delete.prepared.effect.tasks.map((pair) => ({ id: pair.before.id,
                ...(pair.before.sectionId ? { sectionId: pair.before.sectionId } : {}) }));
            const { tasks, sections } = projectDeleteScopeRows(state, current.id);
            const area = state._allAreas.find((row) => row.id === input.scope.project.areaId) ?? null;
            const planned = projectDeleteUndoEffect(input.scope, links,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt, input.version ?? 1);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const expectedTasks = afterRows(input.scope.tasks, planned.tasks);
            for (const row of planned.tasks) {
                if (!expectedTasks.some((entry) => entry.id === row.after.id)) expectedTasks.push(row.after);
            }
            const expectedSections = afterRows(input.scope.sections, planned.sections);
            const expectedSectionIds = new Set(expectedSections.map((row) => row.id));
            const expectedRelevantTasks = expectedTasks.filter((row) => row.projectId === current.id
                || (row.sectionId !== undefined && expectedSectionIds.has(row.sectionId)));
            const untouchedLinked = input.scope.linkedTasks.filter(({ id }) =>
                !planned.tasks.some((pair) => pair.before.id === id));
            if (sameProjectSqliteRow(current, planned.project.after)
                && (state.settings.deviceId ?? null) === (input.deviceIdToInitialize ?? input.deviceIdBefore)
                && taskEditValuesEqual(area, input.scope.area)
                && sameOwnedRows(tasks, expectedRelevantTasks, sameTaskSqliteRow)
                && sameOwnedRows(sections, expectedSections, sameSectionSqliteRow)
                && sameLinkedTasks(state, untouchedLinked)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current.deletedAt || !sameProjectSqliteRow(current, input.delete.prepared.effect.project.after)
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || !sameOwnedRows(tasks, input.scope.tasks, sameTaskSqliteRow)
                || !sameOwnedRows(sections, input.scope.sections, sameSectionSqliteRow)
                || !taskEditValuesEqual(area, input.scope.area)
                || !sameLinkedTasks(state, input.scope.linkedTasks)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const nextTasks = replaceEntitiesInArray(state._allTasks, planned.tasks.map((row) => row.after));
            const nextSections = replaceEntitiesInArray(state._allSections, planned.sections.map((row) => row.after));
            const settings = retainTaxonomyEffects(input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings,
                planned.tasks, [planned.project]);
            clearDerivedCache();
            persist(set, debouncedSave, state, { projects, tasks: nextTasks, sections: nextSections,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, _allTasks: nextTasks, _allSections: nextSections, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    restoreProject: async (id: string) => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let missingProject = false;
        set((state) => {
            const target = state._allProjects.find((project) => project.id === id);


            if (!target || target.purgedAt) {
                missingProject = true;
                return state;
            }
            if (!target.deletedAt) {
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);
            const scope = { project: target,
                tasks: state._allTasks.filter((task) => task.projectId === id),
                sections: state._allSections.filter((section) => section.projectId === id),
                area: state._allAreas.find((area) => area.id === target.areaId) ?? null };
            const effect = projectRestoreEffect(scope, deviceState.deviceId, now);
            const newAllProjects = replaceEntitiesInArray(state._allProjects, [effect.project.after]);
            const newAllSections = replaceEntitiesInArray(state._allSections, effect.sections.map((row) => row.after));
            const newAllTasks = replaceEntitiesInArray(state._allTasks, effect.tasks.map((row) => row.after));
            clearDerivedCache();
            const settings = retainTaxonomyEffects(deviceState.settings, effect.tasks, [effect.project]);
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                settings,
            });
            return {
                _allProjects: newAllProjects,
                _allSections: newAllSections,
                _allTasks: newAllTasks,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                settings,
            };
        });
        return missingProject ? actionFail('Project not found') : actionOk();
    },

    commitPreparedTrashProjectRestore: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Restore conflicts with current data' };
        set((state) => {
            const current = state._projectsById.get(input.request.projectId);
            if (!current || current.purgedAt) return state;
            const tasks = state._allTasks.filter((row) => row.projectId === current.id);
            const sections = state._allSections.filter((row) => row.projectId === current.id);
            const area = state._allAreas.find((row) => row.id === input.scope.project.areaId) ?? null;
            const planned = projectRestoreEffect(input.scope,
                input.deviceIdBefore ?? input.deviceIdToInitialize!, input.updateAt, input.version ?? 1);
            if (!taskEditValuesEqual(planned, input.effect)) return state;
            const expectedAfterTasks = input.scope.tasks.map((row) =>
                planned.tasks.find((pair) => pair.before.id === row.id)?.after ?? row);
            const expectedAfterSections = input.scope.sections.map((row) =>
                planned.sections.find((pair) => pair.before.id === row.id)?.after ?? row);


            if (sameProjectSqliteRow(current, planned.project.after)
                && (state.settings.deviceId ?? null) === (input.deviceIdToInitialize ?? input.deviceIdBefore)
                && taskEditValuesEqual(area, input.scope.area)
                && sameOwnedRows(tasks, expectedAfterTasks, sameTaskSqliteRow)
                && sameOwnedRows(sections, expectedAfterSections, sameSectionSqliteRow)) {
                result = { success: true, id: current.id, outcome: 'replayed' };
                return state;
            }
            if (!current.deletedAt
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameProjectSqliteRow(current, input.scope.project)
                || !sameOwnedRows(tasks, input.scope.tasks, sameTaskSqliteRow)
                || !sameOwnedRows(sections, input.scope.sections, sameSectionSqliteRow)
                || !taskEditValuesEqual(area, input.scope.area)) return state;
            const projects = replaceEntitiesInArray(state._allProjects, [planned.project.after]);
            const nextSections = replaceEntitiesInArray(state._allSections, planned.sections.map((row) => row.after));
            const nextTasks = replaceEntitiesInArray(state._allTasks, planned.tasks.map((row) => row.after));
            const settings = input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings;
            clearDerivedCache();
            persist(set, debouncedSave, state, { projects, sections: nextSections, tasks: nextTasks,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: current.id, outcome: 'applied' };
            return { _allProjects: projects, _allSections: nextSections, _allTasks: nextTasks, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    purgeProject: async (id: string) => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let missingProject = false;
        set((state) => {


            const target = state._allProjects.find((project) => (
                project.id === id && project.deletedAt && !project.purgedAt
            ));
            if (!target) {
                missingProject = true;
                return state;
            }
            const deviceState = ensureDeviceId(state.settings);
            const nextSettings = settingsWithPurgedParentAttachmentDeletes(deviceState.settings,
                state._allTasks, state._allProjects, new Set(), new Set([id]));
            const settingsChanged = deviceState.updated || nextSettings !== deviceState.settings;
            const effect = projectPurgeEffect(target, state._allTasks, state._allSections, deviceState.deviceId, now);
            const taskAfter = new Map(effect.tasks.map((pair) => [pair.before.id, pair.after]));
            const sectionAfter = new Map(effect.sections.map((pair) => [pair.before.id, pair.after]));
            const newAllProjects = state._allProjects.map((row) => row.id === id ? effect.project.after : row);
            const newAllSections = state._allSections.map((row) => sectionAfter.get(row.id) ?? row);
            const newAllTasks = state._allTasks.map((row) => taskAfter.get(row.id) ?? row);
            clearDerivedCache();
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                ...(settingsChanged ? { settings: nextSettings } : {}),
            });
            return {
                _allProjects: newAllProjects,
                _allSections: newAllSections,
                _allTasks: newAllTasks,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                ...(settingsChanged ? { settings: nextSettings } : {}),
            };
        });
        if (missingProject) {
            const message = 'Project not found';
            logWarn('purgeProject skipped: project not found', {
                scope: 'store',
                category: 'validation',
                context: { id },
            });
            set({ error: message });
            return actionFail(message);
        }
        return actionOk();
    },

    purgeDeletedProjects: async () => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        set((state) => {
            const selectedProjects = state._allProjects.filter((project) => project.deletedAt && !project.purgedAt);
            if (selectedProjects.length === 0) return state;
            const selectedIds = new Set(selectedProjects.map((project) => project.id));
            const deviceState = ensureDeviceId(state.settings);
            const sectionIdsForProjects = new Set(
                state._allSections
                    .filter((section) => selectedIds.has(section.projectId))
                    .map((section) => section.id)
            );
            const nextSettings = settingsWithPurgedParentAttachmentDeletes(deviceState.settings,
                state._allTasks, state._allProjects, new Set(), selectedIds);
            const settingsChanged = deviceState.updated || nextSettings !== deviceState.settings;

            const purgedAt = changeTimeAfter(now, selectedProjects,
                state._allSections.filter((section) => sectionIdsForProjects.has(section.id)));
            const newAllProjects = state._allProjects.map((project) =>
                selectedIds.has(project.id)
                    ? compactPurgedProjectForLocalStorage({
                        ...project,
                        deletedAt: project.deletedAt ?? now,
                        purgedAt,
                        updatedAt: purgedAt,
                        rev: nextRevision(project.rev),
                        revBy: deviceState.deviceId,
                    })
                    : project
            );
            const newAllSections = state._allSections.map((section) =>
                sectionIdsForProjects.has(section.id)
                    ? compactPurgedProjectSectionTombstone({
                        ...section,
                        rev: nextRevision(section.rev),
                        revBy: deviceState.deviceId,
                    }, purgedAt)
                    : section
            );
            const newAllTasks = state._allTasks.map(task =>
                !task.deletedAt && (task.projectId && selectedIds.has(task.projectId)
                    || task.sectionId && sectionIdsForProjects.has(task.sectionId))
                    ? {
                        ...task,
                        projectId: undefined,
                        sectionId: undefined,
                        updatedAt: changeTimeAfter(now, task),
                        rev: nextRevision(task.rev),
                        revBy: deviceState.deviceId,
                    }
                    : task
            );
            clearDerivedCache();
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                ...(settingsChanged ? { settings: nextSettings } : {}),
            });
            return {
                _allProjects: newAllProjects,
                _allSections: newAllSections,
                _allTasks: newAllTasks,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                ...(settingsChanged ? { settings: nextSettings } : {}),
            };
        });
        return actionOk();
    },

    commitPreparedProjectDuplicate: async (input): Promise<PreparedTaskEditResult> => {
        let result: PreparedTaskEditResult = { success: false, reason: 'conflict',
            error: 'Prepared Project Duplicate conflicts with current data' };
        set((state) => {
            const source = state._projectsById.get(input.request.projectId);
            if (!source || source.deletedAt || source.purgedAt) return state;
            const areaId = input.scope.project.areaId;
            const area = state._allAreas.find((row) => row.id === areaId) ?? null;
            const sections = state._allSections.filter((row) => row.projectId === source.id);
            const tasks = state._allTasks.filter((row) => row.projectId === source.id);
            const sameAreaProjects = state._allProjects.filter((row) => !row.deletedAt
                && (row.areaId ?? undefined) === (areaId ?? undefined));
            const created = input.effect;
            const copy = state._projectsById.get(created.project.id);
            const copySections = state._allSections.filter((row) => row.projectId === created.project.id);
            const copyTasks = state._allTasks.filter((row) => row.projectId === created.project.id);
            const sameSource = sameProjectSqliteRow(source, input.scope.project)
                && sameOwnedRows(sections, input.scope.sections, sameSectionSqliteRow)
                && sameOwnedRows(tasks, input.scope.tasks, sameTaskSqliteRow)
                && taskEditValuesEqual(area, input.scope.area);
            if (copy && sameSource
                && (state.settings.deviceId ?? null) === (input.deviceIdToInitialize ?? input.deviceIdBefore)
                && sameProjectSqliteRow(copy, created.project)
                && sameOwnedRows(copySections, created.sections, sameSectionSqliteRow)
                && sameOwnedRows(copyTasks, created.tasks, sameTaskSqliteRow)
                && sameOwnedRows(sameAreaProjects, [...input.scope.sameAreaProjects, created.project], sameProjectSqliteRow)) {
                result = { success: true, id: created.project.id, outcome: 'replayed' };
                return state;
            }
            if (copy || copySections.length || copyTasks.length || !sameSource
                || (state.settings.deviceId ?? null) !== input.deviceIdBefore
                || (input.deviceIdBefore === null ? !input.deviceIdToInitialize : input.deviceIdToInitialize !== null)
                || !sameOwnedRows(sameAreaProjects, input.scope.sameAreaProjects, sameProjectSqliteRow)) return state;
            const allIds = new Set<string>();
            for (const row of state._allProjects) {
                allIds.add(row.id);
                for (const attachment of row.attachments ?? []) allIds.add(attachment.id);
            }
            for (const row of state._allSections) allIds.add(row.id);
            for (const row of state._allTasks) {
                allIds.add(row.id);
                for (const item of row.checklist ?? []) allIds.add(item.id);
                for (const attachment of row.attachments ?? []) allIds.add(attachment.id);
            }
            if (input.ids.some((id) => allIds.has(id))) return state;
            const projects = [...state._allProjects, created.project];
            const nextSections = [...state._allSections, ...created.sections];
            const nextTasks = [...state._allTasks, ...created.tasks];
            const settings = retainTaxonomyEffects(input.deviceIdToInitialize
                ? { ...state.settings, deviceId: input.deviceIdToInitialize } : state.settings, created.tasks.map((after) => ({ after })), [{ after: created.project }]);
            clearDerivedCache();
            persist(set, debouncedSave, state, { projects, sections: nextSections, tasks: nextTasks,
                ...(settings !== state.settings ? { settings } : {}) });
            result = { success: true, id: created.project.id, outcome: 'applied' };
            return { _allProjects: projects, _allSections: nextSections, _allTasks: nextTasks, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        return result;
    },

    duplicateProject: async (id: string) => {
        const changeAt = Date.now();
        const now = new Date().toISOString();
        let createdProject: Project | null = null;
        set((state) => {
            const sourceProject = state._allProjects.find((project) => project.id === id && !project.deletedAt);
            if (!sourceProject) return state;
            const deviceState = ensureDeviceId(state.settings);
            const effect = projectDuplicateEffect({ project: sourceProject,
                sections: state._allSections.filter((section) => section.projectId === id),
                tasks: state._allTasks.filter((task) => task.projectId === id),
                sameAreaProjects: state._allProjects.filter((project) => !project.deletedAt
                    && (project.areaId ?? undefined) === (sourceProject.areaId ?? undefined)),
                area: state._allAreas.find((area) => area.id === sourceProject.areaId) ?? null,
            }, deviceState.deviceId, now, uuidv4);
            createdProject = effect.project;

            const newAllProjects = [...state._allProjects, effect.project];
            const newAllSections = [...state._allSections, ...effect.sections];
            const newAllTasks = [...state._allTasks, ...effect.tasks];
            const settings = retainTaxonomyEffects(deviceState.settings, effect.tasks.map((after) => ({ after })), [{ after: effect.project }]);
            persist(set, debouncedSave, state, {
                tasks: newAllTasks,
                projects: newAllProjects,
                sections: newAllSections,
                settings,
            });
            return {
                _allProjects: newAllProjects,
                _allSections: newAllSections,
                _allTasks: newAllTasks,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt, changeAt),
                settings,
            };
        });
        return createdProject;
    },

    toggleProjectFocus: async (id: string) => {
        await mutateEntities({ set, debouncedSave }, {
            collection: 'projects',
            select: (state) => state._allProjects.filter((project) => project.id === id),
            buildUpdates: (project) => projectFocusToggleUpdate(project,
                get().getDerivedState().focusedProjectCount),
        });
    },
});
