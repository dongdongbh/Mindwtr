import {
  CloudHttpError,
  cloudGetJson,
  cloudGetJsonWithMetadata,
  cloudRequestJson,
  normalizeCloudUrl,
  type AppData,
} from '@mindwtr/core';

import { NotFoundError, ValidationError } from './errors.js';
import { filterUndefined } from './filter-undefined.js';
import type {
  AddAreaInput,
  AddPersonInput,
  AddProjectInput,
  AddSectionInput,
  BackendOptionalTool,
  MindwtrService,
  RenamePersonInput,
  UpdateAreaInput,
  UpdatePersonInput,
  UpdateProjectInput,
  UpdateSectionInput,
} from './service.js';
import type {
  AddTaskInput,
  Area,
  GetPersonInput,
  GetProjectInput,
  GetSectionInput,
  GetTaskInput,
  ListPeopleInput,
  ListSectionsInput,
  Person,
  Project,
  Section,
  Task,
  TaskRow,
  UpdateTaskInput,
} from './queries.js';
import { applyLinkAttachmentsWithResult, buildLinkAttachments } from './link-attachments.js';
import {
  evaluateMcpTaskListQuery,
  normalizeMcpAddTaskInput,
  normalizeMcpProjectRow,
  normalizeMcpUpdateTaskPatch,
  sortMcpAreas,
} from './task-domain.js';
import { listViewSectionsFromSettings, logViewSectionWrite, normalizeViewSectionIds } from './view-sections.js';

export type CloudServiceOptions = {
  url: string;
  token: string;
  allowInsecureHttp?: boolean;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  logInfo?: (message: string, context?: Record<string, unknown>) => void;
  logWarn?: (message: string, context?: Record<string, unknown>) => void;
};

type CloudData = AppData & { people: NonNullable<AppData['people']> };

const emptyAppData = (): CloudData => ({
  tasks: [],
  projects: [],
  sections: [],
  areas: [],
  people: [],
  settings: {},
});

type SoftDeleted = { deletedAt?: string | null };

const CLOUD_ATTACHMENT_PATCH_ATTEMPTS = 3;
const CLOUD_ENTITY_ETAG_REQUIRED_ERROR = 'Attachment link updates require Mindwtr Cloud 1.2.8 or newer; this server did not return a strong entity ETag.';

const isLive = <T extends SoftDeleted>(item: T): boolean => !item.deletedAt;

const normalizeCloudData = (data: AppData | null): CloudData => ({
  ...emptyAppData(),
  ...(data ?? {}),
  tasks: Array.isArray(data?.tasks) ? data.tasks : [],
  projects: Array.isArray(data?.projects) ? data.projects : [],
  sections: Array.isArray(data?.sections) ? data.sections : [],
  areas: Array.isArray(data?.areas) ? data.areas : [],
  people: Array.isArray(data?.people) ? data.people : [],
  settings: data?.settings && typeof data.settings === 'object' ? data.settings : {},
});

const mapArea = (area: AppData['areas'][number]): Area => area;
const mapSection = (section: AppData['sections'][number]): Section => section;
const mapPerson = (person: CloudData['people'][number]): Person => person;
const mapTask = (task: AppData['tasks'][number]): TaskRow => task;

const mapCloudError = (error: unknown): unknown => {
  if (error instanceof CloudHttpError) {
    if (error.status === 404) return new NotFoundError(error.message);
    if (error.status === 400 || error.status === 413 || error.status === 422) {
      return new ValidationError(error.message);
    }
  }
  return error;
};

const countLive = (items: SoftDeleted[]): number => items.filter(isLive).length;

const personWritesUnsupported = (): never => {
  throw new ValidationError('The Mindwtr cloud API does not support person edits yet. Use the local database backend for person changes.');
};

const CLOUD_UNSUPPORTED_TOOLS: ReadonlySet<BackendOptionalTool> = new Set([
  'mindwtr_restore_task',
  'mindwtr_add_person',
  'mindwtr_update_person',
  'mindwtr_rename_person',
  'mindwtr_delete_person',
]);

export const createCloudService = (options: CloudServiceOptions): MindwtrService => {
  const url = options.url.trim();
  const token = options.token.trim();
  if (!url) throw new ValidationError('Cloud URL is required');
  if (!token) throw new ValidationError('Cloud token is required');
  const dataUrl = normalizeCloudUrl(url);

  const apiBase = dataUrl.replace(/\/data$/i, '');
  const requestOptions = {
    token,
    allowInsecureHttp: options.allowInsecureHttp,
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
  };

  let firstReadLogged = false;
  const logFirstRead = (data: CloudData) => {
    if (firstReadLogged) return;
    firstReadLogged = true;
    options.logInfo?.('Cloud data read', {
      tasks: data.tasks.length,
      liveTasks: countLive(data.tasks),
      projects: data.projects.length,
      liveProjects: countLive(data.projects),
      areas: data.areas.length,
      liveAreas: countLive(data.areas),
    });
    if (data.tasks.length === 0 && data.projects.length === 0 && data.areas.length === 0) {
      options.logWarn?.('The Cloud server returned no data for this token. Each token opens one account\'s data. Use a token for the account your apps sync with.');
    }
  };

  const readData = async (): Promise<CloudData> => {
    const data = normalizeCloudData(await cloudGetJson<AppData>(dataUrl, requestOptions));
    logFirstRead(data);
    return data;
  };

  const request = async <T>(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T> => {
    try {
      return await cloudRequestJson<T>(method, `${apiBase}${path}`, body, {
        ...requestOptions,
        ...(headers ? { headers } : {}),
      }) as T;
    } catch (error) {
      throw mapCloudError(error);
    }
  };

  const readEntityForConditionalPatch = async <T>(
    path: string,
    itemKey: 'task' | 'project',
    label: string,
  ): Promise<{ entity: T; etag: string }> => {
    try {
      const result = await cloudGetJsonWithMetadata<Record<'task' | 'project', T>>(
        `${apiBase}${path}`,
        { ...requestOptions, headers: { 'Accept-Encoding': 'identity' } },
      );
      const entity = result.data?.[itemKey];
      if (!entity) throw new NotFoundError(`${label} not found`);
      const etag = result.metadata.etag;
      if (!etag || !/^"[^"]*"$/.test(etag)) {
        throw new Error(CLOUD_ENTITY_ETAG_REQUIRED_ERROR);
      }
      return { entity, etag };
    } catch (error) {
      throw mapCloudError(error);
    }
  };

  const conditionalAttachmentPatch = async <T extends SoftDeleted>(
    path: string,
    itemKey: 'task' | 'project',
    label: string,
    staticPatch: Record<string, unknown>,
    links: Exclude<UpdateTaskInput['attachments'], undefined>,
  ): Promise<T> => {
    for (let attempt = 1; attempt <= CLOUD_ATTACHMENT_PATCH_ATTEMPTS; attempt += 1) {
      const current = await readEntityForConditionalPatch<T & { attachments?: Task['attachments'] }>(
        path,
        itemKey,
        label,
      );
      try {
        const applied = applyLinkAttachmentsWithResult(current.entity.attachments, links);
        const result = await request<Record<'task' | 'project', T>>(
          'PATCH',
          path,
          {
            ...staticPatch,
            attachments: applied.attachments,
          },
          { 'If-Match': current.etag },
        );
        const preservedExistingNetworkLink = applied.preservedNetworkLinkCount > 0;
        options.logInfo?.('MCP attachment link replacement committed', {
          ...(preservedExistingNetworkLink ? {
            count: applied.preservedNetworkLinkCount,
          } : {}),
          backend: 'cloud',
          entity: itemKey,
        });
        return result[itemKey];
      } catch (error) {
        if (!(error instanceof CloudHttpError) || error.status !== 412) throw error;
        if (attempt === CLOUD_ATTACHMENT_PATCH_ATTEMPTS) {
          throw new Error(`${label} changed during attachment link update after ${CLOUD_ATTACHMENT_PATCH_ATTEMPTS} attempts; refresh and retry.`);
        }
      }
    }
    throw new Error(`${label} attachment link update failed`);
  };

  const deleteEntity = async <T extends SoftDeleted & { id: string }>(
    path: string,
    id: string,
    pickCollection: (data: CloudData) => T[],
    label: string,
  ): Promise<T> => {
    await request('DELETE', `${path}/${encodeURIComponent(id)}`);
    const data = await readData();
    const entity = pickCollection(data).find((item) => item.id === id);
    if (!entity) throw new NotFoundError(`${label} not found: ${id}`);
    return entity;
  };

  const findTask = async (input: GetTaskInput): Promise<TaskRow> => {
    const data = await readData();
    const task = data.tasks.find((item) => item.id === input.id && (input.includeDeleted || isLive(item)));
    if (!task) throw new NotFoundError(`Task not found: ${input.id}`);
    return mapTask(task);
  };

  const findProject = async (input: GetProjectInput): Promise<Project> => {
    const data = await readData();
    const project = data.projects.find((item) => item.id === input.id && (input.includeDeleted || isLive(item)));
    if (!project) throw new NotFoundError(`Project not found: ${input.id}`);
    return normalizeMcpProjectRow(project);
  };

  const findSection = async (input: GetSectionInput): Promise<Section> => {
    const data = await readData();
    const section = data.sections.find((item) => item.id === input.id && (input.includeDeleted || isLive(item)));
    if (!section) throw new NotFoundError(`Section not found: ${input.id}`);
    return mapSection(section);
  };

  const findPerson = async (input: GetPersonInput): Promise<Person> => {
    const data = await readData();
    const person = data.people.find((item) => item.id === input.id && (input.includeDeleted || isLive(item)));
    if (!person) throw new NotFoundError(`Person not found: ${input.id}`);
    return mapPerson(person);
  };

  return {
    unsupportedTools: CLOUD_UNSUPPORTED_TOOLS,
    listTasks: async (input) => {
      const data = await readData();
      return evaluateMcpTaskListQuery({
        tasks: data.tasks,
        projects: data.projects,
        sections: data.sections,
      }, input).map(mapTask);
    },
    listProjects: async () => {
      const data = await readData();
      return data.projects.filter(isLive).map(normalizeMcpProjectRow);
    },
    listViewSections: async (input = {}) => listViewSectionsFromSettings((await readData()).settings, input),
    listSections: async (input: ListSectionsInput = {}) => {
      const data = await readData();
      return data.sections
        .filter((section) => (input.includeDeleted || isLive(section)) && (!input.projectId || section.projectId === input.projectId))
        .sort((left, right) => (
          left.projectId.localeCompare(right.projectId)
          || (left.order ?? 0) - (right.order ?? 0)
          || left.title.localeCompare(right.title)
        ))
        .map(mapSection);
    },
    listAreas: async () => sortMcpAreas((await readData()).areas).map(mapArea),
    listPeople: async (input: ListPeopleInput = {}) => {
      const data = await readData();
      return data.people
        .filter((person) => input.includeDeleted || isLive(person))
        .sort((left, right) => left.name.toLowerCase().localeCompare(right.name.toLowerCase()) || right.updatedAt.localeCompare(left.updatedAt))
        .map(mapPerson);
    },
    getTask: findTask,
    getReviewSnapshot: async () => {
      const data = await readData();
      return {
        tasks: data.tasks.filter(isLive).map(mapTask),
        projects: data.projects.filter(isLive).map(normalizeMcpProjectRow),
        sections: data.sections.filter(isLive).map(mapSection),
        settings: data.settings,
      };
    },
    getProject: findProject,
    getSection: findSection,
    getPerson: findPerson,
    addTask: async (input: AddTaskInput) => {
      const normalized = normalizeMcpAddTaskInput(input, { attachmentsMode: 'build' });
      const body = normalized.quickAdd ? { input: normalized.quickAdd, props: normalized.props } : { title: normalized.title, props: normalized.props };
      const result = await request<{ task: AppData['tasks'][number] }>('POST', '/tasks', body);
      logViewSectionWrite(options.logInfo, 'task', 'create', input.viewSectionIds);
      return mapTask(result.task);
    },
    updateTask: async (input: UpdateTaskInput) => {
      const patch = normalizeMcpUpdateTaskPatch(input, { nullMode: 'preserve-null' });
      if (input.attachments !== undefined) {
        const task = await conditionalAttachmentPatch<AppData['tasks'][number]>(
          `/tasks/${encodeURIComponent(input.id)}`,
          'task',
          'Task',
          patch,
          input.attachments,
        );
        logViewSectionWrite(options.logInfo, 'task', 'update', input.viewSectionIds);
        return mapTask(task);
      }
      const result = await request<{ task: AppData['tasks'][number] }>('PATCH', `/tasks/${encodeURIComponent(input.id)}`, patch);
      logViewSectionWrite(options.logInfo, 'task', 'update', input.viewSectionIds);
      return mapTask(result.task);
    },
    completeTask: async (id: string, controls?: { expectedVersion?: string }) => {
      if (controls?.expectedVersion !== undefined) throw new ValidationError('Conditional completion requires the desktop Local API backend.');
      const result = await request<{ task: AppData['tasks'][number] }>('POST', `/tasks/${encodeURIComponent(id)}/complete`);
      return mapTask(result.task);
    },
    deleteTask: async (id: string) => deleteEntity('/tasks', id, (data) => data.tasks, 'Task'),
    restoreTask: async (_id: string) => {
      throw new ValidationError('The Mindwtr cloud API does not support restoring deleted tasks. Restore it from a Mindwtr app or use the local database backend.');
    },
    addProject: async (input: AddProjectInput) => {
      const result = await request<{ project: AppData['projects'][number] }>('POST', '/projects', {
        title: input.title,
        props: filterUndefined({
          viewSectionIds: normalizeViewSectionIds(input.viewSectionIds),
          color: input.color,
          colorOverride: input.colorOverride,
          status: input.status,
          cancelledAt: input.cancelledAt ?? undefined,
          areaId: input.areaId ?? undefined,
          isSequential: input.isSequential,
          isFocused: input.isFocused,
          dueDate: input.dueDate ?? undefined,
          startDate: input.startDate ?? undefined,
          reviewAt: input.reviewAt ?? undefined,
          supportNotes: input.supportNotes ?? undefined,
          attachments: buildLinkAttachments(input.attachments),
        }),
      });
      logViewSectionWrite(options.logInfo, 'project', 'create', input.viewSectionIds);
      return normalizeMcpProjectRow(result.project);
    },
    updateProject: async (input: UpdateProjectInput) => {
      const patch: Record<string, unknown> = {};
      if (input.viewSectionIds !== undefined) patch.viewSectionIds = normalizeViewSectionIds(input.viewSectionIds, true);
      if (input.title !== undefined) patch.title = input.title;
      if (input.color !== undefined) patch.color = input.color;
      if (input.colorOverride !== undefined) patch.colorOverride = input.colorOverride;
      if (input.status !== undefined) patch.status = input.status;
      if (input.cancelledAt !== undefined) patch.cancelledAt = input.cancelledAt;
      if (input.areaId !== undefined) patch.areaId = input.areaId;
      if (input.isSequential !== undefined) patch.isSequential = input.isSequential;
      if (input.isFocused !== undefined) patch.isFocused = input.isFocused;
      if (input.dueDate !== undefined) patch.dueDate = input.dueDate;
      if (input.startDate !== undefined) patch.startDate = input.startDate;
      if (input.reviewAt !== undefined) patch.reviewAt = input.reviewAt;
      if (input.supportNotes !== undefined) patch.supportNotes = input.supportNotes;
      if (input.attachments !== undefined) {
        const project = await conditionalAttachmentPatch<AppData['projects'][number]>(
          `/projects/${encodeURIComponent(input.id)}`,
          'project',
          'Project',
          patch,
          input.attachments,
        );
        logViewSectionWrite(options.logInfo, 'project', 'update', input.viewSectionIds);
        return normalizeMcpProjectRow(project);
      }
      const result = await request<{ project: AppData['projects'][number] }>('PATCH', `/projects/${encodeURIComponent(input.id)}`, patch);
      logViewSectionWrite(options.logInfo, 'project', 'update', input.viewSectionIds);
      return normalizeMcpProjectRow(result.project);
    },
    deleteProject: async (id: string) => normalizeMcpProjectRow(await deleteEntity('/projects', id, (data) => data.projects, 'Project')),
    addSection: async (input: AddSectionInput) => {
      const result = await request<{ section: AppData['sections'][number] }>('POST', '/sections', {
        title: input.title,
        projectId: input.projectId,
        props: filterUndefined({
          description: input.description ?? undefined,
          order: input.order,
          isCollapsed: input.isCollapsed,
        }),
      });
      return mapSection(result.section);
    },
    updateSection: async (input: UpdateSectionInput) => {
      const patch: Record<string, unknown> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.description !== undefined) patch.description = input.description;
      if (input.order !== undefined) patch.order = input.order;
      if (input.isCollapsed !== undefined) patch.isCollapsed = input.isCollapsed;
      const result = await request<{ section: AppData['sections'][number] }>('PATCH', `/sections/${encodeURIComponent(input.id)}`, patch);
      return mapSection(result.section);
    },
    deleteSection: async (id: string) => deleteEntity('/sections', id, (data) => data.sections, 'Section'),
    addArea: async (input: AddAreaInput) => {
      const result = await request<{ area: AppData['areas'][number] }>('POST', '/areas', {
        name: input.name,
        props: filterUndefined({
          color: input.color,
          icon: input.icon,
        }),
      });
      return mapArea(result.area);
    },
    updateArea: async (input: UpdateAreaInput) => {
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.color !== undefined) patch.color = input.color;
      if (input.icon !== undefined) patch.icon = input.icon;
      const result = await request<{ area: AppData['areas'][number] }>('PATCH', `/areas/${encodeURIComponent(input.id)}`, patch);
      return mapArea(result.area);
    },
    deleteArea: async (id: string) => deleteEntity('/areas', id, (data) => data.areas, 'Area'),
    addPerson: async (_input: AddPersonInput) => personWritesUnsupported(),
    updatePerson: async (_input: UpdatePersonInput) => personWritesUnsupported(),
    renamePerson: async (_input: RenamePersonInput) => personWritesUnsupported(),
    deletePerson: async (_id: string) => personWritesUnsupported(),
    close: async () => undefined,
  };
};
