import type { Attachment, Task, Project, NotificationSettings } from './types';
import type { TaskStore } from './store-types';
import { buildNewProject, duplicateProjectAttachmentCopy } from './store-projects/project-actions';
import { buildNewTask } from './task-creation';
import { createProjectOrderReserver, ensureDeviceId, nextRevision, persist, getNextDataChangeAt } from './store-helpers';
import { taskEditValuesEqual as same } from './json-value-equality';
import { generateDeterministicUUID, generateUUID } from './uuid';
import { logInfo } from './logger';
import { shouldSendTaskReminders } from './task-reminder-policy';

type State = Pick<TaskStore, '_allTasks' | '_allProjects' | '_allSections' | '_allAreas' | 'settings'>;

const NEXT_ACTION_FIELDS = ['contexts', 'tags', 'priority', 'energyLevel', 'assignedTo', 'timeEstimate',
    'startTime', 'dueDate', 'reviewAt'] as const;
const FIRST_ACTION_CARRIED_FIELDS = ['assignedTo', 'location', 'timeEstimate', 'timeSpentMinutes', 'textDirection',
    'reminderPolicy', 'suppressMindwtrReminders', 'dueReminderLeadMinutes', 'startReminderLeadMinutes', 'repeatReminderMinutes',
    'isFocusedToday', 'focusOrder'] as const;
const PROJECT_DATE_FIELDS = ['startDate', 'dueDate', 'reviewAt'] as const;
type ProjectDateOrNotesField = 'supportNotes' | typeof PROJECT_DATE_FIELDS[number];
const hasOwn = (value: object, field: string) => Object.prototype.hasOwnProperty.call(value, field);

export type ProjectConversionNextAction = { title: string }
    & { [Field in typeof NEXT_ACTION_FIELDS[number]]?: Task[Field] | null };
export type ProjectConversionOptions = {
    nextActions: ProjectConversionNextAction[];
    areaId?: string | null;
    project?: { [Field in ProjectDateOrNotesField]?: string | null } & { attachments?: Attachment[] };
};
export type ChecklistProjectConversion = {
    source: Task; retired: Task; project: Project; tasks: Task[];
    deviceIdBefore?: string; deviceId: string; options?: ProjectConversionOptions;
};


export function checklistProjectBlockReason(task: Partial<Task>, settings: Pick<NotificationSettings, 'taskReminderDefault'> = {},
    options?: Pick<ProjectConversionOptions, 'nextActions' | 'project'>): string | null {
    const namedRows = task.checklist?.filter(item => item.title.trim()) ?? [];
    if ((!options && namedRows.length !== (task.checklist?.length ?? 0)) || (!namedRows.length && !options?.nextActions.length)
        || options?.nextActions.some(action => !action.title.trim())) return 'task.expandChecklistInvalid';
    if (task.deletedAt || task.purgedAt || task.cancelledAt || task.archivedAt
        || (task.status && !(options ? ['inbox', 'next', 'done', 'someday', 'waiting'] : ['inbox', 'next', 'done']).includes(task.status)))
        return 'task.expandChecklistInactive';
    if (task.recurrence || task.relativeStartOffset) return 'task.expandChecklistSchedule';
    const datesLeaveProject = Boolean(options?.project && PROJECT_DATE_FIELDS.every(field => hasOwn(options.project!, field)));
    if (!datesLeaveProject && (task.repeatReminderMinutes || task.dueReminderLeadMinutes || task.startReminderLeadMinutes || task.reviewAt?.includes('T')
        || (shouldSendTaskReminders(task, settings) && [task.startTime, task.dueDate].some(value => value?.includes('T')))))
        return 'task.expandChecklistSchedule';
    if (!options && (task.assignedTo || task.location || task.timeEstimate || task.timeSpentMinutes))
        return 'task.expandChecklistMetadata';
    return null;
}

const withoutNulls = <T extends object>(value: T): Partial<T> => Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== null && field !== undefined)) as Partial<T>;

const pickFields = <Field extends keyof Task>(task: Task, fields: readonly Field[]): Partial<Task> => withoutNulls(
    Object.fromEntries(fields.map(field => [field, task[field]])));

export function prepareChecklistProjectConversion(state: State, source: Task, title: string,
    ids?: { project: string; tasks: string[] }, now = new Date().toISOString(), deviceId?: string,
    requestedOptions?: ProjectConversionOptions): { success: true; command: ChecklistProjectConversion } | { success: false; error: string } {
    const options: ProjectConversionOptions | undefined = requestedOptions && JSON.parse(JSON.stringify(requestedOptions));
    const blocked = checklistProjectBlockReason(source, state.settings, options);
    if (blocked) return { success: false, error: blocked };
    if (!title.trim()) return { success: false, error: 'common.validationRequired' };
    const checklist = (source.checklist ?? []).filter(item => item.title.trim());
    const explicitActions = options?.nextActions ?? [];
    const actionCount = explicitActions.length + checklist.length;
    const rowIds = ids ?? { project: generateUUID(), tasks: Array.from({ length: actionCount }, () => generateUUID()) };
    if (rowIds.tasks.length !== actionCount
        || new Set([source.id, rowIds.project, ...rowIds.tasks]).size !== actionCount + 2)
        return { success: false, error: 'task.expandChecklistConflict' };
    const sourceProject = state._allProjects.find(project => project.id === source.projectId);
    if (source.projectId && (!sourceProject || sourceProject.deletedAt || sourceProject.status !== 'active'))
        return { success: false, error: 'task.expandChecklistInactive' };
    const areaId = options && hasOwn(options, 'areaId')
        ? options.areaId ?? undefined : sourceProject?.areaId ?? source.areaId;
    if (areaId && !state._allAreas.some(area => area.id === areaId && !area.deletedAt))
        return { success: false, error: 'task.expandChecklistConflict' };
    if (state._allProjects.some(project => !project.deletedAt && project.areaId === areaId
        && project.title.trim().toLocaleLowerCase() === title.trim().toLocaleLowerCase()))
        return { success: false, error: 'task.expandChecklistNameExists' };
    const device = ensureDeviceId(deviceId ? { ...state.settings, deviceId } : state.settings);
    const projectFields = options?.project ?? {};
    const projectField = (field: ProjectDateOrNotesField, fallback: string | undefined) =>
        hasOwn(projectFields, field) ? projectFields[field] ?? undefined : fallback;
    const projectAttachments = (projectFields.attachments ?? source.attachments ?? []).filter(attachment => !attachment.deletedAt)
        .map(attachment => duplicateProjectAttachmentCopy(attachment, now,
            generateDeterministicUUID(`${rowIds.project}:attachment:${attachment.id}`), true));
    const project = buildNewProject({ title: title.trim(), id: rowIds.project, now, deviceId: device.deviceId,
        initialProps: { areaId, supportNotes: projectField('supportNotes', source.description),
            attachments: projectAttachments.length ? projectAttachments : undefined, startDate: projectField('startDate', source.startTime),
            dueDate: projectField('dueDate', source.dueDate), reviewAt: projectField('reviewAt', source.reviewAt), tagIds: source.tags },
        existingProjects: state._allProjects, existingAreas: state._allAreas, settings: state.settings });
    const shared = { tags: source.tags, contexts: source.contexts, priority: source.priority, energyLevel: source.energyLevel };
    const drafts = [
        ...explicitActions.map(action => ({ title: action.title.trim(), status: 'next' as const,
            fields: { ...shared, ...Object.fromEntries(NEXT_ACTION_FIELDS
                .filter(field => hasOwn(action, field)).map(field => [field, action[field]])) } })),
        ...checklist.map(item => ({ title: item.title, status: item.isCompleted ? 'done' as const : 'next' as const, fields: shared })),
    ];
    const detailsIndex = Math.max(0, drafts.findIndex(draft => draft.status === 'next'));
    const focusSection = source.isFocusedToday && source.viewSectionIds?.focus ? { viewSectionIds: { focus: source.viewSectionIds.focus } } : {};
    const plannedDrafts = drafts.map((draft, index) => ({ ...draft, fields: withoutNulls({
        ...(index === detailsIndex && options ? { ...pickFields(source, FIRST_ACTION_CARRIED_FIELDS), ...focusSection } : {}),
        ...draft.fields }) }));
    const tasks: Task[] = [];
    const reserve = createProjectOrderReserver([]);
    for (const [index, draft] of plannedDrafts.entries()) {
        const built = buildNewTask({ title: draft.title, id: rowIds.tasks[index], now, deviceId: device.deviceId,
            initialTaskProps: { ...draft.fields, projectId: project.id, status: draft.status },
            state: { ...state, _allProjects: [...state._allProjects, project] }, tasks: [],
            focusedCount: 0, focusTaskLimit: 1, projectOrderReserver: reserve });
        if (!built.ok) return { success: false, error: built.error };

        tasks.push(built.task);
    }
    const retired = { ...source, deletedAt: now, updatedAt: now, rev: nextRevision(source.rev), revBy: device.deviceId };
    return { success: true, command: JSON.parse(JSON.stringify({ source, retired, project, tasks,
        deviceIdBefore: state.settings.deviceId, deviceId: device.deviceId, ...(options ? { options } : {}) })) };
}

type Context = {
    set: Parameters<typeof persist>[0];
    get: () => TaskStore;
    debouncedSave: Parameters<typeof persist>[1];
    flushPendingSave: () => Promise<void>;
};

const retiredChecklistTask = (task: Task, now: string, deviceId: Task['revBy']): Task => ({
    ...task, projectId: undefined, sectionId: undefined, order: undefined, orderNum: undefined,
    deletedAt: now, updatedAt: now, rev: nextRevision(task.rev), revBy: deviceId,
});


export function createChecklistProjectConversionActions({ set, get, debouncedSave, flushPendingSave }: Context):
    Pick<TaskStore, 'convertChecklistToProject' | 'undoChecklistToProject'> {
    const footprint = (state: State, command: ChecklistProjectConversion, undone = false) => {
        const source = state._allTasks.find(row => row.id === command.source.id);
        const project = state._allProjects.find(row => row.id === command.project.id);
        if (!source || !project) return false;
        const ids = new Set(command.tasks.map(task => task.id));
        if (state._allTasks.some(task => task.projectId === project.id && !ids.has(task.id))
            || state._allSections.some(section => section.projectId === project.id)) return false;
        if (!undone) return same(source, command.retired) && same(project, command.project)
            && command.tasks.every(task => same(state._allTasks.find(row => row.id === task.id), task));
        const now = project.deletedAt;
        if (!now || source.rev !== nextRevision(command.retired.rev) || project.rev !== nextRevision(command.project.rev)) return false;
        const restored = { ...command.source, rev: source.rev, revBy: source.revBy, updatedAt: now };
        const tombstone = <T extends Task | Project>(row: T) => ({ ...row, deletedAt: now, updatedAt: now,
            rev: nextRevision(row.rev), revBy: source.revBy });
        return same(source, restored) && same(project, tombstone(command.project))
            && command.tasks.every(task => same(state._allTasks.find(row => row.id === task.id), retiredChecklistTask(task, now, source.revBy)));
    };
    const run = async (command: ChecklistProjectConversion, undo: boolean) => {
        let accepted = false;
        set(state => {
            if (footprint(state, command, undo)) { accepted = true; return state; }
            if (undo ? !footprint(state, command) : !same(state._tasksById.get(command.source.id), command.source)) return state;
            if (!undo) {
                if (state.settings.deviceId !== command.deviceIdBefore
                    || state._allProjects.some(row => row.id === command.project.id)
                    || command.tasks.some(task => state._tasksById.has(task.id))) return state;
                const planned = prepareChecklistProjectConversion(state, command.source, command.project.title,
                    { project: command.project.id, tasks: command.tasks.map(task => task.id) }, command.project.createdAt, command.deviceId,
                    command.options);
                if (!planned.success || !same(planned.command, command)) return state;
            } else {

                if (command.source.projectId && !state._allProjects.some(row => row.id === command.source.projectId
                    && !row.deletedAt && !row.purgedAt && row.status !== 'archived')) return state;
                if (command.source.sectionId && !state._allSections.some(row => row.id === command.source.sectionId && row.projectId === command.source.projectId && !row.deletedAt)) return state;
                if (command.source.areaId && !state._allAreas.some(row => row.id === command.source.areaId && !row.deletedAt)) return state;
            }
            const now = new Date().toISOString();
            const deviceId = state.settings.deviceId ?? command.deviceId;
            const tombstone = <T extends Task | Project>(row: T): T => ({ ...row, deletedAt: now, updatedAt: now,
                rev: nextRevision(row.rev), revBy: deviceId });
            const source = undo ? { ...command.source, updatedAt: now, rev: nextRevision(command.retired.rev), revBy: deviceId } : command.retired;
            const generated = new Map(command.tasks.map(task => [task.id, retiredChecklistTask(task, now, deviceId)]));
            const tasks = state._allTasks.map(task => task.id === source.id ? source : undo ? generated.get(task.id) ?? task : task);
            const projects = undo ? state._allProjects.map(project => project.id === command.project.id ? tombstone(project) : project)
                : [...state._allProjects, command.project];
            if (!undo) tasks.push(...command.tasks);
            const settings = { ...state.settings, deviceId };
            persist(set, debouncedSave, state, { tasks, projects, settings });
            accepted = true;
            return { _allTasks: tasks, _allProjects: projects, settings,
                lastDataChangeAt: getNextDataChangeAt(state.lastDataChangeAt) };
        });
        if (!accepted) return { success: false, error: 'task.expandChecklistConflict' };
        try {
            if (get().persistenceFailure) await get().retryPersistence();
            else await flushPendingSave();
        } catch { return { success: false, error: 'task.expandChecklistSaveFailed' }; }
        if (!footprint(get(), command, undo)) return { success: false, error: 'task.expandChecklistConflict' };
        logInfo('Checklist project conversion saved', { scope: 'store', category: 'storage',
            context: { releaseCheck: 'v1.3.5/checklist-project-canonical', operation: undo ? 'undo' : 'convert', count: command.tasks.length } });
        if (command.options) logInfo('Task made into a project with typed next actions', { scope: 'store', category: 'storage', force: true,
            context: { releaseCheck: 'v1.4.1/task-to-project-next-actions', operation: undo ? 'undo' : 'convert',
                typedActions: command.options.nextActions.length, checklistActions: command.tasks.length - command.options.nextActions.length,
                projectDatesSet: Boolean(command.options.project) } });
        if (!undo) logInfo('Project made from a task got its attachments', { scope: 'store', category: 'storage', force: true,
            context: { releaseCheck: 'v1.4.1/task-to-project-attachments', conversion: command.options ? 'typed' : 'checklist',
                projectAttachments: command.project.attachments?.length ?? 0 } });
        return { success: true, id: undo ? command.source.id : command.project.id };
    };
    return { convertChecklistToProject: command => run(command, false), undoChecklistToProject: command => run(command, true) };
}
