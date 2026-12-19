import {
  buildQuickAddParseOptions,
  DEFAULT_PROJECT_COLOR,
  executeCaptureTransaction,
  parseQuickAdd,
  normalizeTaskStatus,
  TASK_STATUS_SET,
  type Area as CoreArea,
  type Person as CorePerson,
  type Project as CoreProject,
  type Section as CoreSection,
  type AppSettings,
} from '@mindwtr/core';

import { closeDb, openMindwtrDb, type DbOptions } from './db.js';
import { ValidationError } from './errors.js';
import { filterUndefined } from './filter-undefined.js';
import {
  MAX_AREA_NAME_LENGTH,
  MAX_TASK_TITLE_LENGTH,
} from './input-validation.js';
import {
  getTask,
  getProject,
  getSection,
  getPerson,
  listAllTasks,
  listAreas,
  listPeople,
  listProjects,
  listSections,
  listTasks,
  type AddTaskInput,
  type Area,
  type GetSectionInput,
  type GetPersonInput,
  type GetTaskInput,
  type GetProjectInput,
  type ListPeopleInput,
  type ListSectionsInput,
  type ListTasksInput,
  type Person,
  type Project,
  type Section,
  type Task,
  type TaskRow,
  type UpdateTaskInput,
} from './queries.js';
import { applyLinkAttachmentsWithResult, buildLinkAttachments, type LinkAttachmentInput } from './link-attachments.js';
import { closeCoreAdapter, runCoreService, type AreaWriteResult } from './core-adapter.js';
import { normalizeMcpAddTaskInput, normalizeMcpUpdateTaskPatch } from './task-domain.js';
import type { ReviewSnapshot } from './review-summary.js';

import { listViewSectionsFromSettings, logViewSectionWrite, normalizeViewSectionIds, type ListViewSectionsInput, type ViewSectionEntry } from './view-sections.js';

type ServiceDeps = {
  openMindwtrDb: typeof openMindwtrDb;
  closeDb: typeof closeDb;
  listTasks: typeof listTasks;
  listProjects: typeof listProjects;
  listSections: typeof listSections;
  listAreas: typeof listAreas;
  listPeople: typeof listPeople;
  getTask: typeof getTask;
  getProject: typeof getProject;
  getSection: typeof getSection;
  getPerson: typeof getPerson;
  parseQuickAdd: typeof parseQuickAdd;
  runCoreService: typeof runCoreService;
  closeCoreAdapter: typeof closeCoreAdapter;
};

const defaultServiceDeps: ServiceDeps = {
  openMindwtrDb,
  closeDb,
  listTasks,
  listProjects,
  listSections,
  listAreas,
  listPeople,
  getTask,
  getProject,
  getSection,
  getPerson,
  parseQuickAdd,
  runCoreService,
  closeCoreAdapter,
};

const SQLITE_WRITE_RETRY_ATTEMPTS = 7;
const SQLITE_WRITE_RETRY_BASE_DELAY_MS = 100;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const isRetryableSqliteWriteError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return (
    normalized.includes('sqlite_busy')
    || normalized.includes('sqlite_locked')
    || normalized.includes('database is locked')
    || normalized.includes('database is busy')
    || normalized.includes('database schema is locked')
    || normalized.includes('resource busy')
    || normalized.includes('temporarily unavailable')
  );
};


const runCoreWriteWithRetries = async <T>(
  options: DbOptions,
  deps: ServiceDeps,
  fn: Parameters<typeof runCoreService<T>>[1],
): Promise<T> => {
  let lastError: unknown;
  for (let attempt = 0; attempt < SQLITE_WRITE_RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await deps.runCoreService(options, fn);
    } catch (error) {
      lastError = error;
      if (!isRetryableSqliteWriteError(error) || attempt + 1 >= SQLITE_WRITE_RETRY_ATTEMPTS) {
        throw error;
      }
      await sleep(SQLITE_WRITE_RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }
  throw lastError;
};

const createDbAccessor = (options: DbOptions, deps: ServiceDeps) => {
  let dbHandlePromise: Promise<Awaited<ReturnType<typeof openMindwtrDb>>> | null = null;
  const getDbHandle = async () => {
    if (!dbHandlePromise) {
      dbHandlePromise = deps.openMindwtrDb(options);
    }
    return await dbHandlePromise;
  };
  const withDb = async <T>(
    fn: (db: Awaited<ReturnType<typeof openMindwtrDb>>['db']) => T | Promise<T>,
  ): Promise<T> => {
    const { db } = await getDbHandle();
    return await fn(db);
  };
  const close = async (): Promise<void> => {
    if (!dbHandlePromise) return;
    const handle = await dbHandlePromise.catch(() => null);
    dbHandlePromise = null;
    if (handle) {
      deps.closeDb(handle.db);
    }
  };
  return { withDb, close };
};

const readSettings = (db: Awaited<ReturnType<typeof openMindwtrDb>>['db']): AppSettings => {
  const row = db.prepare('SELECT data FROM settings WHERE id = 1').get<{ data: string }>();
  return row?.data ? JSON.parse(row.data) : {};
};

const parseInputStatus = (value: string | undefined): Task['status'] | undefined => {
  if (value === undefined) return undefined;
  const normalized = normalizeTaskStatus(value);
  if (!TASK_STATUS_SET.has(normalized)) {
    throw new ValidationError(`Invalid task status: ${value}`);
  }
  return normalized;
};

const PROJECT_STATUS_SET = new Set<CoreProject['status']>(['active', 'someday', 'waiting', 'archived']);

const parseProjectStatus = (value: string | undefined): CoreProject['status'] | undefined => {
  if (value === undefined) return undefined;
  if (!PROJECT_STATUS_SET.has(value as CoreProject['status'])) {
    throw new ValidationError(`Invalid project status: ${value}`);
  }
  return value as CoreProject['status'];
};

export type AddProjectInput = {
  title: string;
  color?: string;
  colorOverride?: string | null;
  status?: CoreProject['status'];
  cancelledAt?: string | null;
  areaId?: string | null;
  isSequential?: boolean;
  isFocused?: boolean;
  dueDate?: string | null;
  startDate?: string | null;
  reviewAt?: string | null;
  supportNotes?: string | null;
  attachments?: LinkAttachmentInput[];
  viewSectionIds?: CoreProject['viewSectionIds'];
};

export type UpdateProjectInput = {
  id: string;
  title?: string;
  color?: string | null;
  colorOverride?: string | null;
  status?: CoreProject['status'];
  cancelledAt?: string | null;
  areaId?: string | null;
  isSequential?: boolean;
  isFocused?: boolean;
  dueDate?: string | null;
  startDate?: string | null;
  reviewAt?: string | null;
  supportNotes?: string | null;
  attachments?: LinkAttachmentInput[] | null;
  viewSectionIds?: CoreProject['viewSectionIds'] | null;
};

export type AddAreaInput = {
  name: string;
  color?: string;
  icon?: string;
};

export type UpdateAreaInput = {
  id: string;
  name?: string;
  color?: string | null;
  icon?: string | null;
};

export type AddPersonInput = {
  name: string;
  note?: string | null;
  referenceLink?: string | null;
};

export type UpdatePersonInput = {
  id: string;
  name?: string;
  note?: string | null;
  referenceLink?: string | null;
};

export type RenamePersonInput = {
  id: string;
  name: string;
  updateTasks?: boolean;
};

export type AddSectionInput = {
  projectId: string;
  title: string;
  description?: string | null;
  order?: number;
  isCollapsed?: boolean;
};

export type UpdateSectionInput = {
  id: string;
  title?: string;
  description?: string | null;
  order?: number;
  isCollapsed?: boolean;
};

const validateProjectTitle = (title: string): string => {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new ValidationError('Project title is required');
  }
  if (trimmed.length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Project title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  return trimmed;
};

const validateAreaName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new ValidationError('Area name is required');
  }
  if (trimmed.length > MAX_AREA_NAME_LENGTH) {
    throw new ValidationError(`Area name too long (max ${MAX_AREA_NAME_LENGTH} characters)`);
  }
  return trimmed;
};

const validatePersonName = (name: string): string => {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    throw new ValidationError('Person name is required');
  }
  if (trimmed.length > MAX_AREA_NAME_LENGTH) {
    throw new ValidationError(`Person name too long (max ${MAX_AREA_NAME_LENGTH} characters)`);
  }
  return trimmed;
};

const validateSectionTitle = (title: string): string => {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new ValidationError('Section title is required');
  }
  if (trimmed.length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Section title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  return trimmed;
};

export type BackendOptionalTool =
  | 'mindwtr_restore_task'
  | 'mindwtr_list_view_sections'
  | 'mindwtr_get_section'
  | 'mindwtr_add_section'
  | 'mindwtr_update_section'
  | 'mindwtr_delete_section'
  | 'mindwtr_update_area'
  | 'mindwtr_delete_area'
  | 'mindwtr_get_person'
  | 'mindwtr_add_person'
  | 'mindwtr_update_person'
  | 'mindwtr_rename_person'
  | 'mindwtr_delete_person';

export type MindwtrService = {
  unsupportedTools?: ReadonlySet<BackendOptionalTool>;
  listTasks: (input: ListTasksInput) => Promise<TaskRow[]>;
  listProjects: () => Promise<Project[]>;
  listViewSections: (input?: ListViewSectionsInput) => Promise<ViewSectionEntry[]>;
  listSections: (input?: ListSectionsInput) => Promise<Section[]>;
  listAreas: () => Promise<Area[]>;
  listPeople: (input?: ListPeopleInput) => Promise<Person[]>;
  getTask: (input: GetTaskInput) => Promise<TaskRow>;
  getProject: (input: GetProjectInput) => Promise<Project>;
  getSection: (input: GetSectionInput) => Promise<Section>;
  getPerson: (input: GetPersonInput) => Promise<Person>;
  getReviewSnapshot: () => Promise<ReviewSnapshot>;
  addTask: (input: AddTaskInput) => Promise<Task>;
  updateTask: (input: UpdateTaskInput) => Promise<Task>;
  completeTask: (id: string, controls?: { expectedVersion?: string }) => Promise<Task>;
  reopenTask?: (input: { id: string; status?: 'inbox' | 'next' | 'waiting' | 'someday'; expectedVersion?: string }) => Promise<Task>;
  deleteTask: (id: string) => Promise<Task>;
  restoreTask: (id: string) => Promise<Task>;
  addProject: (input: AddProjectInput) => Promise<Project>;
  updateProject: (input: UpdateProjectInput) => Promise<Project>;
  deleteProject: (id: string) => Promise<Project>;
  addSection: (input: AddSectionInput) => Promise<Section>;
  updateSection: (input: UpdateSectionInput) => Promise<Section>;
  deleteSection: (id: string) => Promise<Section>;
  addArea: (input: AddAreaInput) => Promise<AreaWriteResult>;
  updateArea: (input: UpdateAreaInput) => Promise<Area>;
  deleteArea: (id: string) => Promise<Area>;
  addPerson: (input: AddPersonInput) => Promise<Person>;
  updatePerson: (input: UpdatePersonInput) => Promise<Person>;
  renamePerson: (input: RenamePersonInput) => Promise<Person>;
  deletePerson: (id: string) => Promise<Person>;
  close: () => Promise<void>;
};

type McpOperationalLogger = (message: string, context?: Record<string, unknown>) => void;

const logLocalAttachmentLinkReplacement = (
  logInfo: McpOperationalLogger | undefined,
  entity: 'task' | 'project',
  preservedNetworkLinkCount: number,
): void => {
  const preservedExistingNetworkLink = preservedNetworkLinkCount > 0;
  logInfo?.('MCP attachment link replacement committed', {
    ...(preservedExistingNetworkLink ? {
      count: preservedNetworkLinkCount,
    } : {}),
    backend: 'local',
    entity,
  });
};

export const createService = (
  options: DbOptions,
  deps: ServiceDeps = defaultServiceDeps,
  logInfo?: McpOperationalLogger,
): MindwtrService => {
  const { withDb, close } = createDbAccessor(options, deps);
  return {
    listTasks: async (input) => withDb((db) => deps.listTasks(db, input)),
    listProjects: async () => withDb((db) => deps.listProjects(db)),
    listViewSections: async (input = {}) => withDb((db) => listViewSectionsFromSettings(readSettings(db), input)),
    listSections: async (input = {}) => withDb((db) => deps.listSections(db, input)),
    listAreas: async () => withDb((db) => deps.listAreas(db)),
    listPeople: async (input = {}) => withDb((db) => deps.listPeople(db, input)),
    getTask: async (input) => withDb((db) => deps.getTask(db, input)),
    getProject: async (input) => withDb((db) => deps.getProject(db, input)),
    getSection: async (input) => withDb((db) => deps.getSection(db, input)),
    getPerson: async (input) => withDb((db) => deps.getPerson(db, input)),
    getReviewSnapshot: async () => withDb((db) => ({
      tasks: listAllTasks(db),
      projects: deps.listProjects(db),
      sections: deps.listSections(db),
      settings: readSettings(db),
    })),
    addTask: async (input) => {
      const normalized = normalizeMcpAddTaskInput(input, {
        attachmentsMode: 'build',
        parseStatus: parseInputStatus,
      });
      const created = await runCoreWriteWithRetries(options, deps, async (core) => {
        if (normalized.quickAdd) {
          const snapshot = await core.getQuickAddSnapshot();
          const { projects, areas, tasks, people, settings } = snapshot;
          const quick = deps.parseQuickAdd(
            normalized.quickAdd,
            projects as CoreProject[],
            undefined,
            areas as CoreArea[],
            buildQuickAddParseOptions(settings, { tasks, people }),
          );
          let createdTask: Task | undefined;
          const capture = await executeCaptureTransaction({
            parsed: {
              ...quick,
              title: normalized.title ?? quick.title,
            },
            rawInput: normalized.quickAdd,
            projects,
            extraProps: normalized.props as Partial<Task>,
          }, {
            addProject: (title, color, initialProps) => core.addProject({
              title,
              color,
              props: initialProps,
            }),
            addTask: async (title, initialProps) => {
              createdTask = await core.addTask({ title, props: initialProps });
              return { success: true, id: createdTask.id };
            },
          });
          if (!capture.success) {
            if (capture.reason === 'invalid-date-command') {
              throw new ValidationError(`Invalid date command: ${capture.invalidDateCommands.join(', ')}`);
            }
            throw new Error('error' in capture ? capture.error : `Capture failed: ${capture.reason}`);
          }
          if (!createdTask) throw new Error('Capture completed without creating a task');
          return createdTask;
        }
        return core.addTask({
          title: normalized.title ?? '',
          props: normalized.props as Partial<Task>,
        });
      });
      logViewSectionWrite(logInfo, 'task', 'create', input.viewSectionIds);
      return created;
    },
    updateTask: async (input) => {
      const updates = normalizeMcpUpdateTaskPatch(input, {
        nullMode: 'undefined',
        parseStatus: parseInputStatus,
      }) as Partial<Task>;
      let preservedNetworkLinkCount = 0;
      const updated = await runCoreWriteWithRetries(options, deps, async (core) => {
        if (input.attachments !== undefined) {
          return core.updateTask({
            id: input.id,
            updates: (current) => {
              const applied = applyLinkAttachmentsWithResult(current.attachments, input.attachments!);
              preservedNetworkLinkCount = applied.preservedNetworkLinkCount;
              return {
                ...updates,
                attachments: applied.attachments,
              };
            },
          });
        }
        return core.updateTask({ id: input.id, updates });
      });
      if (input.attachments !== undefined) {
        logLocalAttachmentLinkReplacement(logInfo, 'task', preservedNetworkLinkCount);
      }
      logViewSectionWrite(logInfo, 'task', 'update', input.viewSectionIds);
      return updated;
    },
    completeTask: async (id, controls) => {
      if (controls?.expectedVersion !== undefined) throw new ValidationError('Conditional completion requires the desktop Local API backend.');
      return runCoreWriteWithRetries(options, deps, (core) => core.completeTask(id));
    },
    deleteTask: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.deleteTask(id)),
    restoreTask: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.restoreTask(id)),
    addProject: async (input) => {
      const viewSectionIds = normalizeViewSectionIds(input.viewSectionIds);
      const created = await runCoreWriteWithRetries(options, deps, async (core) => {
        const title = validateProjectTitle(input.title);
        return core.addProject({
          title,
          color: input.color ?? DEFAULT_PROJECT_COLOR,
          props: filterUndefined({
            viewSectionIds,
            colorOverride: input.colorOverride,
            status: parseProjectStatus(input.status),
            cancelledAt: input.cancelledAt ?? undefined,
            areaId: input.areaId ?? undefined,
            isSequential: input.isSequential,
            isFocused: input.isFocused,
            dueDate: input.dueDate ?? undefined,
            startDate: input.startDate ?? undefined,
            reviewAt: input.reviewAt ?? undefined,
            supportNotes: input.supportNotes ?? undefined,
            attachments: buildLinkAttachments(input.attachments),
          }) as Partial<CoreProject>,
        });
      });
      logViewSectionWrite(logInfo, 'project', 'create', input.viewSectionIds);
      return created;
    },
    updateProject: async (input) => {
      const viewSectionIds = normalizeViewSectionIds(input.viewSectionIds, true);
      let preservedNetworkLinkCount = 0;
      const updated = await runCoreWriteWithRetries(options, deps, async (core) => {
        const updates: Partial<CoreProject> = {};
        if (viewSectionIds !== undefined) updates.viewSectionIds = viewSectionIds;
        if (input.title !== undefined) updates.title = validateProjectTitle(input.title);
        if (input.color !== undefined) updates.color = input.color ?? undefined;
        if (input.colorOverride !== undefined) updates.colorOverride = input.colorOverride;
        if (input.status !== undefined) updates.status = parseProjectStatus(input.status);
        if (input.cancelledAt !== undefined) updates.cancelledAt = input.cancelledAt ?? undefined;
        if (input.areaId !== undefined) updates.areaId = input.areaId ?? undefined;
        if (input.isSequential !== undefined) updates.isSequential = input.isSequential;
        if (input.isFocused !== undefined) updates.isFocused = input.isFocused;
        if (input.dueDate !== undefined) updates.dueDate = input.dueDate ?? undefined;
        if (input.startDate !== undefined) updates.startDate = input.startDate ?? undefined;
        if (input.reviewAt !== undefined) updates.reviewAt = input.reviewAt ?? undefined;
        if (input.supportNotes !== undefined) updates.supportNotes = input.supportNotes ?? undefined;
        if (input.attachments !== undefined) {
          return core.updateProject({
            id: input.id,
            updates: (current) => {
              const applied = applyLinkAttachmentsWithResult(current.attachments, input.attachments!);
              preservedNetworkLinkCount = applied.preservedNetworkLinkCount;
              return {
                ...updates,
                attachments: applied.attachments,
              };
            },
          });
        }
        return core.updateProject({ id: input.id, updates });
      });
      if (input.attachments !== undefined) {
        logLocalAttachmentLinkReplacement(logInfo, 'project', preservedNetworkLinkCount);
      }
      logViewSectionWrite(logInfo, 'project', 'update', input.viewSectionIds);
      return updated;
    },
    deleteProject: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.deleteProject(id)),
    addSection: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const projectId = input.projectId.trim();
        if (!projectId) throw new ValidationError('Section projectId is required');
        const title = validateSectionTitle(input.title);
        const props: Partial<CoreSection> = {};
        if (input.description !== undefined) props.description = input.description ?? undefined;
        if (input.order !== undefined) props.order = input.order;
        if (input.isCollapsed !== undefined) props.isCollapsed = input.isCollapsed;
        return core.addSection({ projectId, title, props });
      }),
    updateSection: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const updates: Partial<CoreSection> = {};
        if (input.title !== undefined) updates.title = validateSectionTitle(input.title);
        if (input.description !== undefined) updates.description = input.description ?? undefined;
        if (input.order !== undefined) updates.order = input.order;
        if (input.isCollapsed !== undefined) updates.isCollapsed = input.isCollapsed;
        return core.updateSection({ id: input.id, updates });
      }),
    deleteSection: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.deleteSection(id)),
    addArea: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const name = validateAreaName(input.name);
        return core.addArea({
          name,
          props: filterUndefined({
            color: input.color,
            icon: input.icon,
          }) as Partial<CoreArea>,
        });
      }),
    updateArea: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const updates: Partial<CoreArea> = {};
        if (input.name !== undefined) updates.name = validateAreaName(input.name);
        if (input.color !== undefined) updates.color = input.color ?? undefined;
        if (input.icon !== undefined) updates.icon = input.icon ?? undefined;
        return core.updateArea({ id: input.id, updates });
      }),
    deleteArea: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.deleteArea(id)),
    addPerson: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const name = validatePersonName(input.name);
        const props: Partial<CorePerson> = {};
        if (input.note !== undefined) props.note = input.note ?? undefined;
        if (input.referenceLink !== undefined) props.referenceLink = input.referenceLink ?? undefined;
        return core.addPerson({
          name,
          props,
        });
      }),
    updatePerson: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        const updates: Partial<CorePerson> = {};
        if (input.name !== undefined) updates.name = validatePersonName(input.name);
        if (input.note !== undefined) updates.note = input.note ?? undefined;
        if (input.referenceLink !== undefined) updates.referenceLink = input.referenceLink ?? undefined;
        return core.updatePerson({ id: input.id, updates });
      }),
    renamePerson: async (input) =>
      runCoreWriteWithRetries(options, deps, async (core) => {
        return core.renamePerson({
          id: input.id,
          name: validatePersonName(input.name),
          updateTasks: input.updateTasks,
        });
      }),
    deletePerson: async (id) => runCoreWriteWithRetries(options, deps, (core) => core.deletePerson(id)),


    close: async () => {
      await close();
      await deps.closeCoreAdapter();
    },
  };
};
