import type { AppData, AppSettings, SqliteAdapter } from '@mindwtr/core';

import type { Area, Person, Project, Section, Task } from './queries.js';
import { createBunSqliteClient, ensureMindwtrDbPath, loadNodeSqlite, type DbOptions } from './db.js';
import { withMcpWriteLock } from './db-write-lock.js';
import { NotFoundError, ValidationError } from './errors.js';

type CoreStore = {
  getState: () => {
    tasks: Task[];
    projects: Project[];
    areas: Area[];
    people: Person[];
    settings: AppSettings;
    _allTasks: Task[];
    _allProjects: Project[];
    _allSections: Section[];
    _allAreas: Area[];
    _allPeople: Person[];
    fetchData: (options?: { throwOnError?: boolean }) => Promise<void>;
    addTask: (title: string, initialProps?: Partial<Task>, options?: { personAtNextLoad?: boolean }) => Promise<CoreActionResult>;
    updateTask: (id: string, updates: Partial<Task>) => Promise<CoreActionResult>;
    deleteTask: (id: string) => Promise<CoreActionResult>;
    restoreTask: (id: string) => Promise<CoreActionResult>;
    addProject: (title: string, color: string, initialProps?: Partial<Project>) => Promise<Project | null>;
    updateProject: (id: string, updates: Partial<Project>) => Promise<CoreActionResult>;
    deleteProject: (id: string) => Promise<CoreActionResult>;
    addSection: (projectId: string, title: string, initialProps?: Partial<Section>) => Promise<Section | null>;
    updateSection: (id: string, updates: Partial<Section>) => Promise<CoreActionResult>;
    deleteSection: (id: string) => Promise<CoreActionResult>;
    addArea: (name: string, initialProps?: Partial<Area>) => Promise<Area | null>;
    updateArea: (id: string, updates: Partial<Area>) => Promise<CoreActionResult>;
    deleteArea: (id: string) => Promise<CoreActionResult>;
    addPerson: (name: string, initialProps?: Partial<Person>) => Promise<Person | null>;
    updatePerson: (id: string, updates: Partial<Person>) => Promise<CoreActionResult>;
    renamePerson: (id: string, name: string, options?: { updateTasks?: boolean }) => Promise<CoreActionResult>;
    deletePerson: (id: string) => Promise<CoreActionResult>;
  };
};

type CoreActionResult = {
  success: boolean;
  error?: string;
};

type CoreModule = {
  setStorageAdapter: (adapter: unknown) => void;
  setOutsideWriterLabel: (label: string | null) => void;
  markNextLoadAsDocumentReplacement: () => void;
  flushPendingSave: () => Promise<void>;
  runWithImmediateSaveTracking: <T>(operation: () => Promise<T>) => Promise<{ result: T; saveCount: number }>;
  createSerializedAsyncQueue: () => SerializedAsyncQueue;
  useTaskStore: CoreStore;
  isManageAreaNameTaken: (type: 'newArea', name: string, areas: readonly Area[]) => boolean;
  SqliteAdapter: new (
    client: unknown,
    options?: { rejectConcurrentWrites?: boolean },
  ) => SqliteAdapter;
  areSameStoredRows: (left?: readonly object[], right?: readonly object[]) => boolean;
  isSameStoredContent: (left: object, right: object) => boolean;
};

type StoreState = ReturnType<CoreStore['getState']>;

type SerializedAsyncQueue = {
  run: <T>(fn: () => Promise<T> | T) => Promise<T>;
};

type TaskWriteResult = Task & { storageWarning?: string };

export type AreaWriteResult = Area & { existing?: true };

export type CoreEntityPatch<T> = Partial<T> | ((current: T) => Partial<T>);

type CoreQuickAddSnapshot = {
  tasks: Task[];
  projects: Project[];
  areas: Area[];
  people: Person[];
  settings: AppSettings;
};

type CoreService = {
  getQuickAddSnapshot: () => Promise<CoreQuickAddSnapshot>;
  addTask: (input: { title: string; props?: Partial<Task> }) => Promise<TaskWriteResult>;
  updateTask: (input: { id: string; updates: CoreEntityPatch<Task> }) => Promise<TaskWriteResult>;
  completeTask: (id: string) => Promise<TaskWriteResult>;
  deleteTask: (id: string) => Promise<TaskWriteResult>;
  restoreTask: (id: string) => Promise<TaskWriteResult>;
  addProject: (input: { title: string; color: string; props?: Partial<Project> }) => Promise<Project>;
  updateProject: (input: { id: string; updates: CoreEntityPatch<Project> }) => Promise<Project>;
  deleteProject: (id: string) => Promise<Project>;
  addSection: (input: { projectId: string; title: string; props?: Partial<Section> }) => Promise<Section>;
  updateSection: (input: { id: string; updates: Partial<Section> }) => Promise<Section>;
  deleteSection: (id: string) => Promise<Section>;
  addArea: (input: { name: string; props?: Partial<Area> }) => Promise<AreaWriteResult>;
  updateArea: (input: { id: string; updates: Partial<Area> }) => Promise<Area>;
  deleteArea: (id: string) => Promise<Area>;
  addPerson: (input: { name: string; props?: Partial<Person> }) => Promise<Person>;
  updatePerson: (input: { id: string; updates: Partial<Person> }) => Promise<Person>;
  renamePerson: (input: { id: string; name: string; updateTasks?: boolean }) => Promise<Person>;
  deletePerson: (id: string) => Promise<Person>;
};

let coreService: CoreService | null = null;
let coreDbPath: string | undefined;
let coreReadonly = false;
let coreReady: Promise<void> | null = null;


let coreLoadedDbPath: string | undefined;
let coreQueue: SerializedAsyncQueue | null = null;


let coreClientClose: (() => void) | null = null;

const CORE_SQLITE_BUSY_TIMEOUT_MS = 5000;
const MCP_WRITER_LABEL = 'mcp';

const logDiagnostic = (message: string, context: Record<string, string>): void => {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), level: 'info', scope: 'mcp', message, context })}\n`);
};

const logOutsideWriterDiagnostic = (): void => logDiagnostic(
  'MCP writes are signed with the MCP writer id',
  { releaseCheck: 'v1.4.1/outside-writer-id', writer: MCP_WRITER_LABEL },
);

const isBun = () => typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

const createSqliteClient = async (dbPath: string, readonly: boolean) => {
  if (isBun()) {
    const mod = await import('bun:sqlite');
    const db = readonly ? new mod.Database(dbPath, { readonly: true }) : new mod.Database(dbPath);
    db.exec(`PRAGMA busy_timeout = ${CORE_SQLITE_BUSY_TIMEOUT_MS};`);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    return { client: createBunSqliteClient(db), close: () => db.close() };
  }

  const mod = await loadNodeSqlite();
  const Database = mod.default;
  const db = new Database(dbPath, {
    readonly,
    fileMustExist: true,
  });
  const run = async (sql: string, params: unknown[] = []) => {
    db.prepare(sql).run(params);
  };
  const all = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(params) as T[];
  const get = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).get(params) as T | undefined;
  const exec = async (sql: string) => {
    db.exec(sql);
  };
  await exec(`PRAGMA busy_timeout = ${CORE_SQLITE_BUSY_TIMEOUT_MS};`);
  await exec('PRAGMA journal_mode = WAL;');
  await exec('PRAGMA foreign_keys = ON;');
  return { client: { run, all, get, exec }, close: () => db.close() };
};

const loadCoreModules = async (): Promise<CoreModule> => {
  const core = await import('@mindwtr/core');
  return core as CoreModule;
};

const getErrorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));


const LOOKUP_MISS_MESSAGES = new Set([
  'Task not found', 'Project not found', 'Section not found', 'Area not found', 'Person not found',
]);


const ensureActionSucceeded = (action: string, result: CoreActionResult, isLookupContext = true) => {
  if (result.success) return;
  const message = result.error || `Failed to ${action}.`;
  if (isLookupContext && LOOKUP_MISS_MESSAGES.has(message)) {
    throw new NotFoundError(message);
  }
  throw new ValidationError(message);
};


function throwCreateFailed(message: string): never {
  throw new ValidationError(message);
}

export const isRetryableSqliteWriteError = (error: unknown): boolean => {
  const normalized = getErrorMessage(error).toLowerCase();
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

const isSqliteCorruptError = (error: unknown): boolean => {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code).toUpperCase()
    : '';
  const message = getErrorMessage(error).toLowerCase();
  return code === 'SQLITE_CORRUPT' || message.includes('database disk image is malformed');
};

const toStorageError = (error: unknown): Error => {
  if (isSqliteCorruptError(error)) {
    return new Error(
      `The database file appears damaged (${getErrorMessage(error)}). Run PRAGMA integrity_check to assess it.`,
      { cause: error },
    );
  }
  return error instanceof Error ? error : new Error(getErrorMessage(error));
};

const getTaskStorageWarning = (error: unknown): string => {
  const failure = isSqliteCorruptError(error)
    ? `the database file appears damaged (${getErrorMessage(error)})`
    : getErrorMessage(error);
  const guidance = isSqliteCorruptError(error) ? ' Run PRAGMA integrity_check to assess it.' : '';
  return `The task change was saved, but a full-database save failed: ${failure}. `
    + `Other pending changes, such as settings, may not have persisted.${guidance}`;
};

const flushCoreSave = async (core: Pick<CoreModule, 'flushPendingSave'>): Promise<void> => {
  try {
    await core.flushPendingSave();
  } catch (error) {
    throw toStorageError(error);
  }
};

const reloadStore = async (core: Pick<CoreModule, 'useTaskStore'>): Promise<StoreState> => {
  try {
    await core.useTaskStore.getState().fetchData({ throwOnError: true });
  } catch (error) {
    logDiagnostic('MCP write stopped because the library could not be read again', { releaseCheck: 'v1.4.1/mcp-strict-reload' });
    throw toStorageError(error);
  }
  return core.useTaskStore.getState();
};

export type StoreWriteSession = {
  open: () => Promise<StoreState>;
  save: () => Promise<void>;
};

const createPlainWriteSession = (core: CoreModule): StoreWriteSession => ({
  open: () => reloadStore(core),
  save: () => flushCoreSave(core),
});

const createEmptyWriteSkippingSession = (core: CoreModule) => {
  let opened: StoreState | null = null;
  let skippedSave = false;

  const isUnchangedLibrary = (data: AppData): boolean => opened !== null
    && core.areSameStoredRows(opened._allTasks, data.tasks)
    && core.areSameStoredRows(opened._allProjects, data.projects)
    && core.areSameStoredRows(opened._allSections, data.sections)
    && core.areSameStoredRows(opened._allAreas, data.areas)
    && core.areSameStoredRows(opened._allPeople, data.people)
    && core.isSameStoredContent(opened.settings, data.settings);

  class EmptyWriteSkippingAdapter extends core.SqliteAdapter {
    override async saveData(...args: Parameters<SqliteAdapter['saveData']>): Promise<void> {
      if (isUnchangedLibrary(args[0])) {
        skippedSave = true;
        return;
      }
      await super.saveData(...args);
    }

    override async saveTask(...args: Parameters<SqliteAdapter['saveTask']>): Promise<void> {
      const stored = opened?._allTasks.find((task) => task.id === args[0].id);
      if (stored && core.isSameStoredContent(stored, args[0])) {
        skippedSave = true;
        return;
      }
      await super.saveTask(...args);
    }
  }

  const session: StoreWriteSession = {
    open: async () => {
      opened = null;
      skippedSave = false;
      await reloadStore(core);
      await flushCoreSave(core);
      opened = core.useTaskStore.getState();
      return opened;
    },
    save: async () => {
      await flushCoreSave(core);
      if (!skippedSave) return;
      skippedSave = false;
      await reloadStore(core);
      logDiagnostic('MCP skipped an empty write', { releaseCheck: 'v1.4.1/mcp-empty-write-skipped' });
    },
  };
  const closeSession = (): void => { opened = null; };
  return { Adapter: EmptyWriteSkippingAdapter, session, closeSession };
};

type PersistenceContractService = Pick<
  CoreService,
  'addTask' | 'updateTask' | 'completeTask' | 'deleteTask' | 'restoreTask' | 'updateProject'
>;

export type WriteTransactionRunner = <T>(operation: () => Promise<T>) => Promise<T>;

const runDirectly: WriteTransactionRunner = (operation) => operation();

export const createCorePersistenceService = (
  core: CoreModule,
  runWriteTransaction: WriteTransactionRunner = runDirectly,
  session: StoreWriteSession = createPlainWriteSession(core),
): PersistenceContractService => {
  const writeTask = async (
    action: string,
    mutate: (state: ReturnType<CoreStore['getState']>) => Promise<CoreActionResult>,
    findTask: () => Task | undefined,
    notFoundMessage: string,
  ): Promise<TaskWriteResult> => {
    return runWriteTransaction(async () => {
      const state = await session.open();

      let applied: CoreActionResult | undefined;
      let directSaveCount = 0;
      try {
        const tracked = await core.runWithImmediateSaveTracking(async () => {
          applied = await mutate(state);
        });
        directSaveCount = tracked.saveCount;
      } catch (error) {
        if (!applied || !isRetryableSqliteWriteError(error)) throw toStorageError(error);
        await flushCoreSave(core);
      }
      if (!applied) throw new Error(`Failed to ${action}.`);
      ensureActionSucceeded(action, applied, action !== 'create task');

      const task = findTask();
      if (!task) throw new NotFoundError(notFoundMessage);
      try {
        await session.save();
        return findTask() ?? task;
      } catch (error) {
        if (directSaveCount === 0) throw error;
        return { ...task, storageWarning: getTaskStorageWarning(error) };
      }
    });
  };

  return {
    addTask: async ({ title, props }) => {
      let before = new Set<string>();
      return writeTask(
        'create task',
        async (state) => {
          before = new Set(state._allTasks.map((task) => task.id));
          return state.addTask(title, props, { personAtNextLoad: true });
        },
        () => core.useTaskStore.getState()._allTasks.find((task) => !before.has(task.id)),
        'Failed to locate newly created task.',
      );
    },
    updateTask: async ({ id, updates }) => writeTask(
      'update task',
      async (state) => {
        const current = requireLive(state._allTasks, id, 'Task');
        return state.updateTask(id, typeof updates === 'function' ? updates(current) : updates);
      },
      () => core.useTaskStore.getState()._allTasks.find((task) => task.id === id),
      `Task not found after update: ${id}`,
    ),
    completeTask: async (id) => writeTask(
      'complete task',
      async (state) => {
        requireLive(state._allTasks, id, 'Task');
        return state.updateTask(id, { status: 'done' });
      },
      () => core.useTaskStore.getState()._allTasks.find((task) => task.id === id),
      `Task not found after complete: ${id}`,
    ),
    deleteTask: async (id) => writeTask(
      'delete task',
      async (state) => {
        requireLive(state._allTasks, id, 'Task');
        return state.deleteTask(id);
      },
      () => core.useTaskStore.getState()._allTasks.find((task) => task.id === id),
      `Task not found after delete: ${id}`,
    ),
    restoreTask: async (id) => writeTask(
      'restore task',
      (state) => state.restoreTask(id),
      () => core.useTaskStore.getState()._allTasks.find((task) => task.id === id),
      `Task not found after restore: ${id}`,
    ),
    updateProject: async ({ id, updates }) => runWriteTransaction(async () => {
      const state = await session.open();
      const current = requireLive(state._allProjects, id, 'Project');
      ensureActionSucceeded(
        'update project',
        await state.updateProject(id, typeof updates === 'function' ? updates(current) : updates),
      );
      await session.save();
      const updated = core.useTaskStore.getState()._allProjects.find((project) => project.id === id);
      if (!updated) throw new NotFoundError(`Project not found after update: ${id}`);
      return updated as Project;
    }),
  };
};

const requireLive = <T extends { id: string; deletedAt?: string }>(rows: readonly T[], id: string, label: string): T => {
  const row = rows.find((candidate) => candidate.id === id && !candidate.deletedAt);
  if (!row) throw new NotFoundError(`${label} not found`);
  return row;
};

const isDuplicateColumnError = (error: unknown): boolean => {
  const message = getErrorMessage(error).toLowerCase();
  return message.includes('duplicate column name');
};

const ensureCoreReady = async (options: DbOptions) => {
  const resolvedPath = await ensureMindwtrDbPath(options);
  if (coreReady && coreDbPath === resolvedPath && coreReadonly === Boolean(options.readonly)) {
    return coreReady;
  }

  coreDbPath = resolvedPath;
  coreReadonly = Boolean(options.readonly);
  coreReady = (async () => {
    const core = await loadCoreModules();
    coreQueue ??= core.createSerializedAsyncQueue();
    let closeClient: (() => void) | null = null;
    try {
      const { client, close } = await createSqliteClient(coreDbPath!, coreReadonly);
      closeClient = close;
      coreClientClose = close;
      const ensureOrderNumColumn = async (tableName: 'tasks' | 'projects') => {
        let columns: Array<{ name?: string }> = [];
        try {
          columns = await client.all<{ name?: string }>(`PRAGMA table_info(${tableName})`);
        } catch (error) {
          throw new Error(`Failed to inspect ${tableName} schema during MCP preflight: ${getErrorMessage(error)}`);
        }
        const hasOrderNum = columns.some((col) => col.name === 'orderNum');
        if (hasOrderNum || coreReadonly) return;
        try {
          await client.run(`ALTER TABLE ${tableName} ADD COLUMN orderNum INTEGER`);
        } catch (error) {
          if (isDuplicateColumnError(error)) return;
          throw new Error(`Failed to add ${tableName}.orderNum during MCP preflight: ${getErrorMessage(error)}`);
        }
      };

      await ensureOrderNumColumn('tasks');
      await ensureOrderNumColumn('projects');
      const { Adapter, session, closeSession } = createEmptyWriteSkippingSession(core);
      const sqliteAdapter = new Adapter(client, { rejectConcurrentWrites: !coreReadonly });
      await sqliteAdapter.ensureSchema();
      core.setStorageAdapter(sqliteAdapter);
      core.setOutsideWriterLabel(MCP_WRITER_LABEL);
      if (!coreReadonly) logOutsideWriterDiagnostic();


      if (coreLoadedDbPath !== undefined && coreLoadedDbPath !== resolvedPath) core.markNextLoadAsDocumentReplacement();
      await reloadStore(core);
      coreLoadedDbPath = resolvedPath;
      const runWriteTransaction: WriteTransactionRunner = coreReadonly
        ? runDirectly
        : (operation) => withMcpWriteLock(resolvedPath, () => operation().finally(closeSession));

      coreService = {
        ...createCorePersistenceService(core, runWriteTransaction, session),
        getQuickAddSnapshot: async () => runWriteTransaction(async () => {
          const current = await reloadStore(core);
          return {
            tasks: current.tasks,
            projects: current.projects,
            areas: current.areas,
            people: current.people,
            settings: current.settings,
          };
        }),
        addProject: async ({ title, color, props }) => runWriteTransaction(async () => {
          const state = await session.open();
          const created = await state.addProject(title, color, props);
          if (!created) throwCreateFailed('Failed to create project.');
          await session.save();
          const saved = core.useTaskStore.getState()._allProjects.find((project) => project.id === created.id);
          if (!saved) throw new NotFoundError(`Project not found after create: ${created.id}`);
          return saved as Project;
        }),
        deleteProject: async (id) => runWriteTransaction(async () => {
          const state = await session.open();
          ensureActionSucceeded('delete project', await state.deleteProject(id));
          await session.save();
          const updated = core.useTaskStore.getState()._allProjects.find((project) => project.id === id);
          if (!updated) throw new NotFoundError(`Project not found after delete: ${id}`);
          return updated as Project;
        }),
        addSection: async ({ projectId, title, props }) => runWriteTransaction(async () => {
          const state = await session.open();
          const created = await state.addSection(projectId, title, props);
          if (!created) throwCreateFailed('Failed to create section.');
          await session.save();
          const saved = core.useTaskStore.getState()._allSections.find((section) => section.id === created.id);
          if (!saved) throw new NotFoundError(`Section not found after create: ${created.id}`);
          return saved as Section;
        }),
        updateSection: async ({ id, updates }) => runWriteTransaction(async () => {
          const state = await session.open();
          requireLive(state._allSections, id, 'Section');
          ensureActionSucceeded('update section', await state.updateSection(id, updates));
          await session.save();
          const updated = core.useTaskStore.getState()._allSections.find((section) => section.id === id);
          if (!updated) throw new NotFoundError(`Section not found after update: ${id}`);
          return updated as Section;
        }),
        deleteSection: async (id) => runWriteTransaction(async () => {
          const state = await session.open();
          ensureActionSucceeded('delete section', await state.deleteSection(id));
          await session.save();
          const updated = core.useTaskStore.getState()._allSections.find((section) => section.id === id);
          if (!updated) throw new NotFoundError(`Section not found after delete: ${id}`);
          return updated as Section;
        }),
        addArea: async ({ name, props }) => runWriteTransaction(async () => {
          const state = await session.open();
          const existing = core.isManageAreaNameTaken('newArea', name, state.areas);
          const created = await state.addArea(name, props);
          if (!created) throwCreateFailed('Failed to create area.');
          await session.save();
          const saved = core.useTaskStore.getState()._allAreas.find((area) => area.id === created.id);
          if (!saved) throw new NotFoundError(`Area not found after create: ${created.id}`);
          return existing ? { ...saved, existing: true } : saved;
        }),
        updateArea: async ({ id, updates }) => runWriteTransaction(async () => {
          const state = await session.open();
          requireLive(state._allAreas, id, 'Area');
          const otherLiveAreas = state._allAreas.filter((area) => area.id !== id && !area.deletedAt);
          if (updates.name !== undefined && core.isManageAreaNameTaken('newArea', updates.name, otherLiveAreas)) {
            throw new ValidationError('Area name already exists');
          }
          ensureActionSucceeded('update area', await state.updateArea(id, updates));
          await session.save();
          const updated = core.useTaskStore.getState()._allAreas.find((area) => area.id === id);
          if (!updated) throw new NotFoundError(`Area not found after update: ${id}`);
          return updated as Area;
        }),
        deleteArea: async (id) => runWriteTransaction(async () => {
          const state = await session.open();
          ensureActionSucceeded('delete area', await state.deleteArea(id));
          await session.save();
          const updated = core.useTaskStore.getState()._allAreas.find((area) => area.id === id);
          if (!updated) throw new NotFoundError(`Area not found after delete: ${id}`);
          return updated as Area;
        }),
        addPerson: async ({ name, props }) => runWriteTransaction(async () => {
          const state = await session.open();
          const created = await state.addPerson(name, props);
          if (!created) throwCreateFailed('Failed to create person.');
          await session.save();
          const saved = core.useTaskStore.getState()._allPeople.find((person) => person.id === created.id);
          if (!saved) throw new NotFoundError(`Person not found after create: ${created.id}`);
          return saved as Person;
        }),
        updatePerson: async ({ id, updates }) => runWriteTransaction(async () => {
          const state = await session.open();
          requireLive(state._allPeople, id, 'Person');
          ensureActionSucceeded('update person', await state.updatePerson(id, updates));
          await session.save();
          const updated = core.useTaskStore.getState()._allPeople.find((person) => person.id === id);
          if (!updated) throw new NotFoundError(`Person not found after update: ${id}`);
          return updated as Person;
        }),
        renamePerson: async ({ id, name, updateTasks }) => runWriteTransaction(async () => {
          const state = await session.open();
          requireLive(state._allPeople, id, 'Person');
          ensureActionSucceeded('rename person', await state.renamePerson(id, name, { updateTasks }));
          await session.save();
          const updated = core.useTaskStore.getState()._allPeople.find((person) => person.id === id);
          if (!updated) throw new NotFoundError(`Person not found after rename: ${id}`);
          return updated as Person;
        }),
        deletePerson: async (id) => runWriteTransaction(async () => {
          const state = await session.open();
          ensureActionSucceeded('delete person', await state.deletePerson(id));
          await session.save();
          const updated = core.useTaskStore.getState()._allPeople.find((person) => person.id === id);
          if (!updated) throw new NotFoundError(`Person not found after delete: ${id}`);
          return updated as Person;
        }),
      };
      closeClient = null;
    } finally {
      closeClient?.();
    }
  })().catch((error) => {
    if (coreDbPath === resolvedPath && coreReadonly === Boolean(options.readonly)) {
      coreReady = null;
      coreService = null;
      coreClientClose = null;
    }
    throw error;
  });

  return coreReady;
};

export const getCoreService = async (options: DbOptions): Promise<CoreService> => {
  await ensureCoreReady(options);
  if (!coreService) {
    throw new Error('Core service failed to initialize.');
  }
  return coreService;
};

export const runCoreService = async <T>(options: DbOptions, fn: (service: CoreService) => Promise<T>): Promise<T> => {
  const service = await getCoreService(options);
  if (!coreQueue) {
    throw new Error('Core service queue failed to initialize.');
  }
  return coreQueue.run(() => fn(service));
};


export const closeCoreAdapter = async (): Promise<void> => {
  if (coreReady) {
    await coreReady.catch(() => undefined);
  }
  if (coreQueue) {
    await coreQueue.run(() => undefined).catch(() => undefined);
  }
  const close = coreClientClose;
  coreClientClose = null;
  coreReady = null;
  coreService = null;
  coreDbPath = undefined;
  coreQueue = null;
  close?.();
};
