import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createService } from './service.js';
import { parseQuickAdd } from '@mindwtr/core';
import { closeCoreAdapter, runCoreService } from './core-adapter.js';
import * as mcpDb from './db.js';
import * as mcpQueries from './queries.js';

const tempDirs: string[] = [];


const REAL_SQLITE_TEST_TIMEOUT_MS = 20_000;

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mindwtr-mcp-service-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('mcp service', () => {
  test('conditional completion is refused before opening the direct SQLite backend', async () => {
    const service = createService({ readonly: false, dbPath: join(createTempDir(), 'mindwtr.db') });
    await expect(service.completeTask('task', { expectedVersion: `sha256-${'a'.repeat(64)}` })).rejects.toThrow('requires the desktop Local API or Mindwtr Cloud');
  });

  test('delegates read operations through query deps', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [{ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }],
      listProjects: () => [{ id: 'p1', title: 'Project' }],
      listAreas: () => [{ id: 'a1', name: 'Area' }],
      listPeople: () => [{ id: 'person1', name: 'Alex' }],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      getPerson: () => ({ id: 'person1', name: 'Alex' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project', deletedAt: '2026-01-02' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area', deletedAt: '2026-01-02' }),
          addPerson: async () => ({ id: 'person1', name: 'Alex' }),
          updatePerson: async () => ({ id: 'person1', name: 'Alex' }),
          renamePerson: async () => ({ id: 'person1', name: 'Alexandra' }),
          deletePerson: async () => ({ id: 'person1', name: 'Alex', deletedAt: '2026-01-02' }),
        }),
    };
    const service = createService({ readonly: true }, deps as any);

    const tasks = await service.listTasks({});
    const projects = await service.listProjects();
    const areas = await service.listAreas();
    const people = await service.listPeople();
    const task = await service.getTask({ id: 't1' });
    const project = await service.getProject({ id: 'p1' });
    const person = await service.getPerson({ id: 'person1' });

    expect(tasks).toHaveLength(1);
    expect(projects).toHaveLength(1);
    expect(areas).toHaveLength(1);
    expect(people).toHaveLength(1);
    expect(task.id).toBe('t1');
    expect(project.id).toBe('p1');
    expect(person.id).toBe('person1');
  });

  test('uses quick-add parser and forwards merged props to core addTask', async () => {
    let receivedAddTaskInput: any = null;
    let quickAddCalls = 0;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [{ id: 'p1', title: 'Home' }],
      listAreas: () => [],
      getTask: () => {
        throw new Error('not used');
      },
      getProject: () => {
        throw new Error('not used');
      },
      parseQuickAdd: () => {
        quickAddCalls += 1;
        return {
          title: 'Buy milk',
          props: { projectId: 'p1', contexts: ['@errands'] },
        };
      },
      runCoreService: async (_options: any, fn: any) =>
        fn({
          getQuickAddSnapshot: async () => ({
            tasks: [],
            projects: [{ id: 'p1', title: 'Home' }],
            areas: [],
            people: [],
            settings: {},
          }),
          addTask: async (input: any) => {
            receivedAddTaskInput = input;
            return {
              id: 'created',
              title: input.title,
              status: input.props?.status ?? 'inbox',
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            };
          },
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.addTask({
      quickAdd: 'Buy milk +Home',
      status: 'next',
      sectionId: 's1',
      tags: [' #weekly '],
      contexts: [' @errands '],
      energyLevel: 'high',
      assignedTo: 'Dana',
    });

    expect(quickAddCalls).toBe(1);
    expect(receivedAddTaskInput.title).toBe('Buy milk');
    expect(receivedAddTaskInput.props.status).toBe('next');
    expect(receivedAddTaskInput.props.projectId).toBe('p1');
    expect(receivedAddTaskInput.props.sectionId).toBe('s1');
    expect(receivedAddTaskInput.props.contexts).toEqual(['@errands']);
    expect(receivedAddTaskInput.props.tags).toEqual(['#weekly']);
    expect(receivedAddTaskInput.props.energyLevel).toBe('high');
    expect(receivedAddTaskInput.props.assignedTo).toBe('Dana');
  });

  test('creates an unknown quick-add project before adding the task', async () => {
    let receivedAddProjectInput: any = null;
    let receivedAddTaskInput: any = null;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listProjects: () => [],
      parseQuickAdd: () => ({
        title: 'Buy milk',
        props: {},
        projectTitle: 'Errands',
      }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          getQuickAddSnapshot: async () => ({
            tasks: [],
            projects: [],
            areas: [],
            people: [],
            settings: {},
          }),
          addProject: async (input: any) => {
            receivedAddProjectInput = input;
            return {
              id: 'p-new',
              title: input.title,
              status: 'active',
              color: input.color,
              order: 0,
              tagIds: [],
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            };
          },
          addTask: async (input: any) => {
            receivedAddTaskInput = input;
            return {
              id: 't-new',
              title: input.title,
              status: input.props?.status ?? 'inbox',
              projectId: input.props?.projectId,
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            };
          },
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    const task = await service.addTask({ quickAdd: 'Buy milk +Errands' });

    expect(receivedAddProjectInput.title).toBe('Errands');
    expect(receivedAddTaskInput.props.projectId).toBe('p-new');
    expect(task.projectId).toBe('p-new');
  });

  test('retries transient sqlite write conflicts by rerunning the write operation', async () => {
    let runCoreCalls = 0;
    let addTaskCalls = 0;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => {
        throw new Error('not used');
      },
      getProject: () => {
        throw new Error('not used');
      },
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) => {
        runCoreCalls += 1;
        if (runCoreCalls === 1) {
          throw new Error('SQLITE_BUSY: database is locked');
        }
        return fn({
          addTask: async (input: any) => {
            addTaskCalls += 1;
            return {
              id: 'created',
              title: input.title,
              status: input.props?.status ?? 'inbox',
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            };
          },
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        });
      },
    };
    const service = createService({ readonly: false }, deps as any);

    const task = await service.addTask({ title: 'Retry me' });

    expect(task.title).toBe('Retry me');
    expect(runCoreCalls).toBe(2);
    expect(addTaskCalls).toBe(1);
  });

  test('forwards plain-title addTask metadata fields to core addTask', async () => {
    let receivedAddTaskInput: any = null;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      getSection: () => ({ id: 's1', projectId: 'p1', title: 'Section', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async (input: any) => {
            receivedAddTaskInput = input;
            return {
              id: 'created',
              title: input.title,
              status: input.props?.status ?? 'inbox',
              createdAt: '2026-01-01',
              updatedAt: '2026-01-01',
            };
          },
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.addTask({
      title: 'Plain task',
      projectId: 'p1',
      sectionId: 's1',
      recurrence: 'FREQ=MONTHLY;BYMONTHDAY=10',
      energyLevel: 'medium',
      assignedTo: 'Taylor',
    });

    expect(receivedAddTaskInput.title).toBe('Plain task');
    expect(receivedAddTaskInput.props.projectId).toBe('p1');
    expect(receivedAddTaskInput.props.sectionId).toBe('s1');
    expect(receivedAddTaskInput.props.recurrence).toEqual({
      rule: 'monthly',
      byMonthDay: [10],
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=10',
    });
    expect(receivedAddTaskInput.props.energyLevel).toBe('medium');
    expect(receivedAddTaskInput.props.assignedTo).toBe('Taylor');
  });

  test('maps updateTask inputs and closes shared db handle', async () => {
    let closedDbCount = 0;
    let closedCoreAdapterCount = 0;
    let receivedUpdateInput: any = null;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => {
        closedDbCount += 1;
      },
      closeCoreAdapter: async () => {
        closedCoreAdapterCount += 1;
      },
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async (input: any) => {
            receivedUpdateInput = input;
            return {
              id: input.id,
              title: 'Updated',
              status: 'next',
              createdAt: '2026-01-01',
              updatedAt: '2026-01-02',
            };
          },
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.listTasks({});
    await service.updateTask({
      id: 't1',
      status: 'next',
      contexts: [' @desk '],
      tags: [' #weekly '],
      projectId: null,
      dueDate: null,
      startTime: null,
      recurrence: null,
      energyLevel: 'low',
      assignedTo: null,
    } as any);
    await service.close();

    expect(receivedUpdateInput).toBeTruthy();
    expect(receivedUpdateInput.id).toBe('t1');
    expect(receivedUpdateInput.updates.status).toBe('next');
    expect(receivedUpdateInput.updates.contexts).toEqual(['@desk']);
    expect(receivedUpdateInput.updates.tags).toEqual(['#weekly']);
    expect(receivedUpdateInput.updates.projectId).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(receivedUpdateInput.updates, 'recurrence')).toBe(true);
    expect(receivedUpdateInput.updates.recurrence).toBeUndefined();
    expect(receivedUpdateInput.updates.energyLevel).toBe('low');
    expect(receivedUpdateInput.updates.assignedTo).toBeUndefined();
    expect(closedDbCount).toBe(1);
    expect(closedCoreAdapterCount).toBe(1);
  });


  test('updateTask rewrites links from the entity reloaded inside the core write lock', async () => {
    let receivedUpdateInput: any = null;
    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const fakeDb = {} as any;
    const storedTask = {
      id: 't1',
      title: 'Task',
      status: 'inbox',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      attachments: [
        { id: 'file-1', kind: 'file', title: 'Contract v2.pdf', uri: 'attachments/file-1.pdf', createdAt: '2026-01-01', updatedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'file-2', kind: 'file', title: 'Appendix.pdf', uri: 'attachments/file-2.pdf', createdAt: '2026-01-01T12:00:00.000Z', updatedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'file-3', kind: 'file', title: 'Removed.pdf', uri: 'attachments/file-3.pdf', createdAt: '2026-01-01', updatedAt: '2026-01-01T12:00:00.000Z', deletedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'link-1', kind: 'link', title: 'Old note', uri: 'https://example.com/old', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ],
    };
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      getTask: () => { throw new Error('attachment replacement must not read before the core lock'); },
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          updateTask: async (input: any) => {
            receivedUpdateInput = {
              ...input,
              updates: typeof input.updates === 'function' ? input.updates(storedTask) : input.updates,
            };
            return { id: input.id, title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-02' };
          },
        }),
    };
    const service = createService(
      { readonly: false },
      deps as any,
      (message, context) => logs.push({ message, context }),
    );

    await service.updateTask({ id: 't1', attachments: [{ uri: 'obsidian://open?vault=v&file=n' }] } as any);

    const written = receivedUpdateInput.updates.attachments;
    expect(written).toHaveLength(5);
    expect(written[0]).toEqual(storedTask.attachments[0]);
    expect(written[1]).toEqual(storedTask.attachments[1]);
    expect(written[2]).toEqual(storedTask.attachments[2]);
    expect(written[3]).toMatchObject({ id: 'link-1', uri: 'https://example.com/old' });
    expect(typeof written[3].deletedAt).toBe('string');
    expect(written[4]).toMatchObject({ kind: 'link', uri: 'obsidian://open?vault=v&file=n' });
    expect(written[4].deletedAt).toBeUndefined();
    expect(logs).toEqual([{
      message: 'MCP attachment link replacement committed',
      context: {
        backend: 'local',
        entity: 'task',
      },
    }]);
  });

  test('updateProject rewrites links from the entity reloaded inside the core write lock', async () => {
    let receivedUpdateInput: any = null;
    const fakeDb = {} as any;
    const storedProject = {
      id: 'p1',
      title: 'Project',
      attachments: [
        { id: 'file-1', kind: 'file', title: 'Plan v2.pdf', uri: 'attachments/file-1.pdf', createdAt: '2026-01-01', updatedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'file-2', kind: 'file', title: 'New.pdf', uri: 'attachments/file-2.pdf', createdAt: '2026-01-01T12:00:00.000Z', updatedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'file-3', kind: 'file', title: 'Deleted.pdf', uri: 'attachments/file-3.pdf', createdAt: '2026-01-01', updatedAt: '2026-01-01T12:00:00.000Z', deletedAt: '2026-01-01T12:00:00.000Z' },
        { id: 'link-1', kind: 'link', title: 'Old note', uri: 'https://example.com/old', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ],
    };
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      getTask: () => ({ id: 't1' }),
      getProject: () => { throw new Error('attachment replacement must not read before the core lock'); },
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          updateProject: async (input: any) => {
            receivedUpdateInput = {
              ...input,
              updates: typeof input.updates === 'function' ? input.updates(storedProject) : input.updates,
            };
            return { id: input.id, title: 'Project' };
          },
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.updateProject({ id: 'p1', attachments: [{ uri: 'obsidian://open?vault=v&file=n' }] } as any);

    const written = receivedUpdateInput.updates.attachments;
    expect(written).toHaveLength(5);
    expect(written[0]).toEqual(storedProject.attachments[0]);
    expect(written[1]).toEqual(storedProject.attachments[1]);
    expect(written[2]).toEqual(storedProject.attachments[2]);
    expect(typeof written[3].deletedAt).toBe('string');
    expect(written[4]).toMatchObject({ kind: 'link', uri: 'obsidian://open?vault=v&file=n' });
  });

  test('updateTask recomputes its link patch from each retry attempt current entity', async () => {
    let receivedUpdateInput: any = null;
    let updateTaskAttempts = 0;
    const fakeDb = {} as any;
    const storedTaskBeforeRace = {
      id: 't1',
      title: 'Task',
      status: 'inbox',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
      attachments: [
        { id: 'link-1', kind: 'link', title: 'Old note', uri: 'https://example.com/old', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ],
    };


    const storedTaskAfterRace = {
      ...storedTaskBeforeRace,
      attachments: [
        { ...storedTaskBeforeRace.attachments[0], deletedAt: '2026-01-01T12:00:00.000Z', updatedAt: '2026-01-01T12:00:00.000Z' },
      ],
    };
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      getTask: () => { throw new Error('attachment replacement must not read before the core lock'); },
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          updateTask: async (input: any) => {
            updateTaskAttempts += 1;
            const current = updateTaskAttempts === 1 ? storedTaskBeforeRace : storedTaskAfterRace;
            const updates = typeof input.updates === 'function' ? input.updates(current) : input.updates;
            if (updateTaskAttempts === 1) throw new Error('SQLITE_BUSY: database is locked');
            receivedUpdateInput = { ...input, updates };
            return { id: input.id, title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-02' };
          },
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.updateTask({ id: 't1', attachments: [{ uri: 'obsidian://open?vault=v&file=n' }] } as any);

    expect(updateTaskAttempts).toBe(2);
    const written = receivedUpdateInput.updates.attachments;


    const oldLink = written.find((item: any) => item.id === 'link-1');
    expect(oldLink.deletedAt).toBe('2026-01-01T12:00:00.000Z');
    const newLink = written.find((item: any) => item.uri === 'obsidian://open?vault=v&file=n');
    expect(newLink.deletedAt).toBeUndefined();
  });

  test('updateProject recomputes its link patch from each retry attempt current entity', async () => {
    let receivedUpdateInput: any = null;
    let updateProjectAttempts = 0;
    const fakeDb = {} as any;
    const storedProjectBeforeRace = {
      id: 'p1',
      title: 'Project',
      attachments: [
        { id: 'link-1', kind: 'link', title: 'Old note', uri: 'https://example.com/old', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ],
    };
    const storedProjectAfterRace = {
      ...storedProjectBeforeRace,
      attachments: [
        { ...storedProjectBeforeRace.attachments[0], deletedAt: '2026-01-01T12:00:00.000Z', updatedAt: '2026-01-01T12:00:00.000Z' },
      ],
    };
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      getTask: () => ({ id: 't1' }),
      getProject: () => { throw new Error('attachment replacement must not read before the core lock'); },
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          updateProject: async (input: any) => {
            updateProjectAttempts += 1;
            const current = updateProjectAttempts === 1 ? storedProjectBeforeRace : storedProjectAfterRace;
            const updates = typeof input.updates === 'function' ? input.updates(current) : input.updates;
            if (updateProjectAttempts === 1) throw new Error('SQLITE_BUSY: database is locked');
            receivedUpdateInput = { ...input, updates };
            return { id: input.id, title: 'Project' };
          },
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.updateProject({ id: 'p1', attachments: [{ uri: 'obsidian://open?vault=v&file=n' }] } as any);

    expect(updateProjectAttempts).toBe(2);
    const written = receivedUpdateInput.updates.attachments;
    const oldLink = written.find((item: any) => item.id === 'link-1');
    expect(oldLink.deletedAt).toBe('2026-01-01T12:00:00.000Z');
    const newLink = written.find((item: any) => item.uri === 'obsidian://open?vault=v&file=n');
    expect(newLink.deletedAt).toBeUndefined();
  });

  test('rejects addTask when token values are blank', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await expect(service.addTask({ title: 'Task', contexts: ['   '] } as any)).rejects.toThrow(
      'Context values must be non-empty strings'
    );
  });

  test('rejects updateTask when token values exceed max length', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);
    const longTag = `#${'x'.repeat(500)}`;

    await expect(service.updateTask({ id: 't1', tags: [longTag] } as any)).rejects.toThrow(
      'Tag values must be at most 500 characters'
    );
  });

  test('rejects addTask input when both title and quickAdd are provided', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await expect(service.addTask({ title: 'Task', quickAdd: 'Task /next' } as any)).rejects.toThrow(
      'Provide either title or quickAdd, not both'
    );
  });

  test('rejects addTask title when length exceeds max bound', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);
    const longTitle = 'x'.repeat(501);

    await expect(service.addTask({ title: longTitle } as any)).rejects.toThrow(
      'Task title too long (max 500 characters)'
    );
  });

  test('rejects addTask quickAdd when length exceeds max bound', async () => {
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async () => ({ id: 'p1', title: 'Project' }),
          updateProject: async () => ({ id: 'p1', title: 'Project' }),
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async () => ({ id: 'a1', name: 'Area' }),
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);
    const longQuickAdd = `Task ${'x'.repeat(1997)}`;

    await expect(service.addTask({ quickAdd: longQuickAdd } as any)).rejects.toThrow(
      'Quick-add input too long (max 2000 characters)'
    );
  });

  test('delegates project and area writes through core deps', async () => {
    let receivedProjectCreate: any = null;
    let receivedProjectUpdate: any = null;
    let receivedAreaUpdate: any = null;
    const fakeDb = {} as any;
    const deps = {
      openMindwtrDb: async () => ({ db: fakeDb }),
      closeDb: () => undefined,
      listTasks: () => [],
      listProjects: () => [],
      listAreas: () => [],
      getTask: () => ({ id: 't1', title: 'Task', status: 'inbox', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
      getProject: () => ({ id: 'p1', title: 'Project' }),
      parseQuickAdd: () => ({ title: '', props: {} }),
      runCoreService: async (_options: any, fn: any) =>
        fn({
          addTask: async () => ({ id: 't1' }),
          updateTask: async () => ({ id: 't1' }),
          completeTask: async () => ({ id: 't1' }),
          deleteTask: async () => ({ id: 't1' }),
          restoreTask: async () => ({ id: 't1' }),
          addProject: async (input: any) => {
            receivedProjectCreate = input;
            return { id: 'p1', title: input.title, color: input.color };
          },
          updateProject: async (input: any) => {
            receivedProjectUpdate = input;
            return { id: input.id, title: 'Project', ...input.updates };
          },
          deleteProject: async () => ({ id: 'p1', title: 'Project' }),
          addArea: async () => ({ id: 'a1', name: 'Area' }),
          updateArea: async (input: any) => {
            receivedAreaUpdate = input;
            return { id: input.id, name: 'Updated Area' };
          },
          deleteArea: async () => ({ id: 'a1', name: 'Area' }),
        }),
    };
    const service = createService({ readonly: false }, deps as any);

    await service.addProject({ title: 'Project', areaId: null });
    await service.updateProject({
      id: 'p1',
      color: null,
      areaId: null,
      dueDate: null,
      reviewAt: null,
      supportNotes: null,
    });
    await service.updateArea({ id: 'a1', color: null, icon: 'briefcase' });

    expect(receivedProjectCreate.color).toBeTruthy();
    expect(receivedProjectCreate.props.areaId).toBeUndefined();
    expect(receivedProjectUpdate.updates).toEqual({
      color: undefined,
      areaId: undefined,
      dueDate: undefined,
      reviewAt: undefined,
      supportNotes: undefined,
    });
    expect(receivedAreaUpdate.updates.icon).toBe('briefcase');
    expect(Object.prototype.hasOwnProperty.call(receivedAreaUpdate.updates, 'color')).toBe(true);
    expect(receivedAreaUpdate.updates.color).toBeUndefined();
  });

  test('durably edits existing task and project network-share link titles', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    writeFileSync(
      join(dir, 'data.json'),
      JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }),
    );

    const seedService = createService({ dbPath, readonly: false });
    let taskId = '';
    let projectId = '';
    let taskLinkId = '';
    let projectLinkId = '';
    try {
      const task = await seedService.addTask({
        title: 'Existing network task',
        attachments: [{ title: 'Task notes', uri: 'https://example.com/task-notes' }],
      });
      const project = await seedService.addProject({
        title: 'Existing network project',
        attachments: [{ title: 'Project notes', uri: 'https://example.com/project-notes' }],
      });
      taskId = task.id;
      projectId = project.id;
      taskLinkId = task.attachments?.[0]?.id ?? '';
      projectLinkId = project.attachments?.[0]?.id ?? '';
    } finally {
      await seedService.close();
    }

    const networkTaskUri = '\\\\host\\share\\task-notes.txt';
    const networkProjectUri = 'file://host/share/project-notes.txt';
    const { db } = await mcpDb.openMindwtrDb({ dbPath, readonly: false });
    try {
      const [taskAttachment] = mcpQueries.getTask(db, { id: taskId }).attachments ?? [];
      const [projectAttachment] = mcpQueries.getProject(db, { id: projectId }).attachments ?? [];
      if (!taskAttachment || !projectAttachment) throw new Error('Expected seeded link attachments');
      const taskAttachments = [{ ...taskAttachment, uri: networkTaskUri }];
      const projectAttachments = [{ ...projectAttachment, uri: networkProjectUri }];
      db.prepare('UPDATE tasks SET attachments = ? WHERE id = ?')
        .run(JSON.stringify(taskAttachments), taskId);
      db.prepare('UPDATE projects SET attachments = ? WHERE id = ?')
        .run(JSON.stringify(projectAttachments), projectId);
    } finally {
      mcpDb.closeDb(db);
    }

    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const service = createService(
      { dbPath, readonly: false },
      undefined,
      (message, context) => logs.push({ message, context }),
    );
    try {
      await service.updateTask({
        id: taskId,
        attachments: [{ id: taskLinkId, title: 'Renamed task notes', uri: networkTaskUri }],
      });
      await service.updateProject({
        id: projectId,
        attachments: [{ title: 'Renamed project notes', uri: networkProjectUri }],
      });

      const persistedTask = await service.getTask({ id: taskId });
      const persistedProject = (await service.listProjects()).find((item) => item.id === projectId);
      expect(persistedTask.attachments?.[0]).toMatchObject({
        id: taskLinkId,
        title: 'Renamed task notes',
        uri: networkTaskUri,
      });
      expect(persistedProject?.attachments?.[0]).toMatchObject({
        id: projectLinkId,
        title: 'Renamed project notes',
        uri: networkProjectUri,
      });
      expect(logs).toEqual([
        {
          message: 'MCP attachment link replacement committed',
          context: {
            backend: 'local',
            entity: 'task',
            count: 1,
          },
        },
        {
          message: 'MCP attachment link replacement committed',
          context: {
            backend: 'local',
            entity: 'project',
            count: 1,
          },
        },
      ]);
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);


  test('refuses a quickAdd link to a network share and saves nothing', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'data.json'),
      JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }),
    );
    const service = createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false });
    try {
      for (const link of ['file://host/share/doc.txt', '\\\\host\\share\\doc.txt', 'Doc | file://host/share/doc.txt']) {
        await expect(service.addTask({ quickAdd: `Review doc +Launch /link:${link}` }))
          .rejects.toThrow('Link attachment uri must not point at a network share');
      }
      expect(await service.listTasks({})).toEqual([]);
      expect(await service.listProjects()).toEqual([]);

      const task = await service.addTask({ quickAdd: 'Review doc /link:https://example.com/doc' });
      expect(task.attachments?.[0]?.uri).toBe('https://example.com/doc');
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('a retried quickAdd capture leaves one project and one task', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'data.json'),
      JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} })
    );

    let addTaskAttempts = 0;
    const deps = {
      ...mcpDb,
      ...mcpQueries,
      closeCoreAdapter,

      parseQuickAdd,
      runCoreService: (options: any, fn: any) => runCoreService(options, (core: any) => fn(
        new Proxy(core, {
          get: (target, prop, receiver) => (prop === 'addTask'
            ? async (input: any) => {
              addTaskAttempts += 1;
              if (addTaskAttempts === 1) throw new Error('SQLITE_BUSY: database is locked');
              return (target as any).addTask(input);
            }
            : Reflect.get(target, prop, receiver)),
        }),
      )),
    };

    const service = createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false }, deps as any);
    try {
      await service.addTask({ quickAdd: 'Ship it +Launch' });

      const projects = await service.listProjects();
      const tasks = await service.listTasks({});
      expect(addTaskAttempts).toBe(2);
      const launchProjects = projects.filter((project) => project.title === 'Launch');
      const shipTasks = tasks.filter((task) => task.title === 'Ship it');
      expect(launchProjects).toHaveLength(1);
      expect(shipTasks).toHaveLength(1);


      expect(shipTasks[0]?.projectId).toBe(launchProjects[0]?.id);
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('a core write on a second database reloads the store instead of refusing it as a partial snapshot', async () => {
    const at = '2026-10-01T09:00:00.000Z';
    const seed = (dir: string, prefix: string) => writeFileSync(join(dir, 'data.json'), JSON.stringify({
      tasks: [{ id: `${prefix}-task`, title: `${prefix} task`, status: 'next', tags: [], contexts: [], createdAt: at, updatedAt: at }],
      projects: [{ id: `${prefix}-project`, title: prefix, status: 'active', color: '#6B7280', order: 0, tagIds: [], createdAt: at, updatedAt: at }],
      sections: [{ id: `${prefix}-section`, projectId: `${prefix}-project`, title: 'Plan', order: 0, createdAt: at, updatedAt: at }],
      areas: [], people: [], settings: {},
    }));
    const first = createTempDir();
    seed(first, 'first');
    const firstService = createService({ dbPath: join(first, 'mindwtr.db'), readonly: false });
    try {
      await firstService.updateSection({ id: 'first-section', title: 'Plan A' });
    } finally {
      await firstService.close();
    }
    const second = createTempDir();
    seed(second, 'second');
    const secondService = createService({ dbPath: join(second, 'mindwtr.db'), readonly: false });
    try {
      expect((await secondService.updateSection({ id: 'second-section', title: 'Plan B' })).title).toBe('Plan B');
      expect((await secondService.listTasks({ status: 'all' })).map((task) => task.id)).toEqual(['second-task']);
    } finally {
      await secondService.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('reads Per section Flow mode, keeps it through MCP edits, and blocks only Sequential sections (#1429)', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    const at = '2026-10-01T09:00:00.000Z';
    const task = (id: string, sectionId: string, order: number) => ({
      id, title: id, status: 'next', projectId: 'trip', sectionId, order, tags: [], contexts: [], createdAt: at, updatedAt: at,
    });
    writeFileSync(join(dir, 'data.json'), JSON.stringify({
      tasks: [task('find-site', 'book', 1), task('reserve-site', 'book', 2), task('find-tent', 'prep', 1)],
      projects: [{ id: 'trip', title: 'Camping Trip', status: 'active', color: '#6B7280', order: 0, tagIds: [],
        isSequential: false, perSectionFlow: true, createdAt: at, updatedAt: at }],
      sections: [
        { id: 'book', projectId: 'trip', title: 'Book campsite', order: 0, isSequential: true, createdAt: at, updatedAt: at },
        { id: 'prep', projectId: 'trip', title: 'Prep', order: 1, isSequential: false, createdAt: at, updatedAt: at },
      ],
      areas: [], people: [], settings: {},
    }));
    const service = createService({ dbPath, readonly: false });
    try {
      expect((await service.getProject({ id: 'trip' })).perSectionFlow).toBe(true);
      await service.updateSection({ id: 'book', title: 'Book the campsite' });
      await service.updateProject({ id: 'trip', title: 'Camping' });
      const sections = await service.listSections({ projectId: 'trip' });
      expect(sections.map((row) => [row.id, row.title, row.isSequential])).toEqual([
        ['book', 'Book the campsite', true], ['prep', 'Prep', false],
      ]);
      expect((await service.getProject({ id: 'trip' })).perSectionFlow).toBe(true);
      const ids = async (view: 'available' | 'blocked') => (await service.listTasks({ status: 'all', view })).map((row) => row.id).sort();
      expect(await ids('available')).toEqual(['find-site', 'find-tent']);
      expect(await ids('blocked')).toEqual(['reserve-site']);
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('quickAdd follows the current Priorities setting while explicit priority stays available', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    writeFileSync(
      join(dir, 'data.json'),
      JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }),
    );
    const service = createService({ dbPath, readonly: false });
    const setPrioritySetting = async (enabled: boolean | undefined) => {
      const { db } = await mcpDb.openMindwtrDb({ dbPath, readonly: false });
      try {
        const row = db.prepare('SELECT data FROM settings WHERE id = 1').get<{ data: string }>();
        const settings = JSON.parse(row?.data ?? '{}') as Record<string, unknown> & {
          features?: Record<string, boolean | undefined>;
        };
        const features = { ...(settings.features ?? {}) };
        if (enabled === undefined) {
          delete features.priorities;
        } else {
          features.priorities = enabled;
        }
        settings.features = features;
        db.prepare('UPDATE settings SET data = ? WHERE id = 1').run(JSON.stringify(settings));
      } finally {
        mcpDb.closeDb(db);
      }
    };
    const capture = async (input: { quickAdd: string; priority?: 'urgent' }) => {
      const created = await service.addTask(input);
      const persisted = await service.getTask({ id: created.id });
      return { title: persisted.title, priority: persisted.priority };
    };

    try {
      await runCoreService({ dbPath, readonly: false }, (core: any) => core.getQuickAddSnapshot());

      await setPrioritySetting(undefined);
      const defaults = await capture({ quickAdd: 'Default /priority:high' });

      await setPrioritySetting(false);
      const disabled = await capture({ quickAdd: 'Disabled /priority:high' });
      const explicit = await capture({ quickAdd: 'Explicit /priority:high', priority: 'urgent' });

      await setPrioritySetting(true);
      const enabled = await capture({ quickAdd: 'Enabled /priority:high' });

      expect([disabled, explicit, defaults, enabled]).toEqual([
        { title: 'Disabled /priority:high', priority: undefined },
        { title: 'Explicit /priority:high', priority: 'urgent' },
        { title: 'Default', priority: 'high' },
        { title: 'Enabled', priority: 'high' },
      ]);
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('MCP writes sign with the MCP writer id and leave the desktop device id in settings', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    const at = '2026-12-13T09:00:00.000Z';
    writeFileSync(join(dir, 'data.json'), JSON.stringify({
      tasks: [{ id: 'desk-task', title: 'Desk', status: 'inbox', tags: [], contexts: [], rev: 3, revBy: 'desktop-device', createdAt: at, updatedAt: at }],
      projects: [], sections: [], areas: [], people: [], settings: { deviceId: 'desktop-device' },
    }));
    const service = createService({ dbPath, readonly: false });
    const readRows = async () => {
      const { db } = await mcpDb.openMindwtrDb({ dbPath, readonly: true });
      try {
        return {
          settings: db.prepare('SELECT data FROM settings WHERE id = 1').get<{ data: string }>()?.data,
          revBy: db.prepare('SELECT id, revBy FROM tasks ORDER BY id').all<{ id: string; revBy: string }>(),
          containers: ['projects', 'sections', 'areas', 'people'].map((table) =>
            db.prepare(`SELECT id, revBy FROM ${table}`).all<{ id: string; revBy: string }>()),
        };
      } finally {
        mcpDb.closeDb(db);
      }
    };
    try {
      await runCoreService({ dbPath, readonly: false }, (core: any) => core.getQuickAddSnapshot());
      const before = await readRows();
      await service.updateTask({ id: 'desk-task', title: 'Desk by MCP' });
      const created = await service.addTask({ title: 'New by MCP' });
      const project = await service.addProject({ title: 'Project by MCP' });
      const section = await service.addSection({ projectId: project.id, title: 'Section by MCP' });
      const area = await service.addArea({ name: 'Area by MCP' });
      const person = await service.addPerson({ name: 'Person by MCP' });
      const after = await readRows();

      expect(JSON.parse(before.settings ?? '{}').deviceId).toBe('desktop-device');
      expect(after.settings).toBe(before.settings);
      expect(after.revBy).toEqual([
        { id: 'desk-task', revBy: 'mcp:desktop-device' },
        { id: created.id, revBy: 'mcp:desktop-device' },
      ].sort((left, right) => left.id.localeCompare(right.id)));
      expect(after.containers).toEqual([project.id, section.id, area.id, person.id]
        .map((id) => [{ id, revBy: 'mcp:desktop-device' }]));
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('an MCP write on a library without a device id never stores the MCP writer id as the device id', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} }));
    const service = createService({ dbPath, readonly: false });
    try {
      const created = await service.addTask({ title: 'First by MCP' });
      const { db } = await mcpDb.openMindwtrDb({ dbPath, readonly: true });
      try {
        const deviceId = JSON.parse(db.prepare('SELECT data FROM settings WHERE id = 1').get<{ data: string }>()?.data ?? '{}').deviceId;
        const revBy = db.prepare('SELECT revBy FROM tasks WHERE id = ?').get<{ revBy: string }>(created.id)?.revBy;
        expect(/^[0-9a-f-]{36}$/.test(deviceId)).toBe(true);
        expect(revBy).toBe(`mcp:${deviceId}`);
      } finally {
        mcpDb.closeDb(db);
      }
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('persists write operations to a real sqlite database', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'mindwtr.db');
    const dataPath = join(dir, 'data.json');

    writeFileSync(
      dataPath,
      JSON.stringify(
        {
          tasks: [],
          projects: [],
          sections: [],
          areas: [],
          people: [],
          settings: {},
        },
        null,
        2
      )
    );

    const service = createService({ dbPath, readonly: false });
    try {
      const project = await service.addProject({
        title: 'Home',
        status: 'active',
      });

      const task = await service.addTask({
        quickAdd: 'Buy milk +Home @errands #weekly /due:2026-04-20 /next',
        recurrence: 'FREQ=WEEKLY;BYDAY=MO',
      });
      const updatedTask = await service.updateTask({
        id: task.id,
        status: 'waiting',
        contexts: ['@desk'],
        recurrence: {
          rule: 'monthly',
          byMonthDay: [10],
        },
      });
      const person = await service.addPerson({
        name: 'Alex',
        note: 'Design lead',
      });
      const waitingTask = await service.addTask({
        title: 'Waiting on draft',
        status: 'waiting',
        assignedTo: 'Alex',
      });
      const renamedPerson = await service.renamePerson({
        id: person.id,
        name: 'Alexandra',
        updateTasks: true,
      });
      const updatedPerson = await service.updatePerson({
        id: person.id,
        note: null,
        referenceLink: 'https://example.com/alexandra',
      });

      const updatedProject = await service.updateProject({
        id: project.id,
        title: 'Household',
        status: 'waiting',
        supportNotes: 'Track home-related work here.',
      });
      const section = await service.addSection({
        projectId: project.id,
        title: 'Errands',
      });
      const updatedSection = await service.updateSection({
        id: section.id,
        title: 'Home Errands',
        order: 2,
      });
      const deletedSection = await service.deleteSection(section.id);

      const tasks = await service.listTasks({ status: 'all' });
      const projects = await service.listProjects();
      const sections = await service.listSections({ projectId: project.id });
      const people = await service.listPeople();
      const persistedUpdatedTask = await service.getTask({ id: task.id });
      const persistedWaitingTask = await service.getTask({ id: waitingTask.id });
      const persistedPerson = await service.getPerson({ id: person.id });
      const persistedTask = tasks.find((item) => item.id === task.id);
      const persistedProject = projects.find((item) => item.id === project.id);

      expect(updatedTask.status).toBe('waiting');
      expect(updatedTask.contexts).toEqual(['@desk']);
      expect(updatedTask.recurrence).toMatchObject({
        rule: 'monthly',
        seriesId: task.id,
        byMonthDay: [10],
      });
      expect(updatedProject.title).toBe('Household');
      expect(updatedProject.status).toBe('waiting');
      expect(updatedProject.supportNotes).toBe('Track home-related work here.');
      expect(updatedSection.title).toBe('Home Errands');
      expect(updatedSection.order).toBe(2);
      expect(deletedSection.deletedAt).toBeTruthy();
      expect(renamedPerson.name).toBe('Alexandra');
      expect(updatedPerson.note).toBeUndefined();
      expect(updatedPerson.referenceLink).toBe('https://example.com/alexandra');

      expect(persistedTask).toBeTruthy();
      expect(persistedTask?.title).toBe('Buy milk');
      expect(persistedTask?.status).toBe('waiting');
      expect(persistedTask?.projectId).toBe(project.id);
      expect(persistedTask?.dueDate).toContain('2026-04-20');
      expect(persistedTask?.contexts).toEqual(['@desk']);
      expect(persistedTask?.tags).toEqual(['#weekly']);
      expect(persistedUpdatedTask.status).toBe('waiting');
      expect(persistedUpdatedTask.contexts).toEqual(['@desk']);
      expect(persistedUpdatedTask.recurrence).toMatchObject({
        rule: 'monthly',
        seriesId: task.id,
        byMonthDay: [10],
      });
      expect(
        typeof persistedUpdatedTask.recurrence === 'object'
          ? persistedUpdatedTask.recurrence.rrule
          : undefined
      ).toContain(`X-MINDWTR-SERIES-ID=${task.id}`);
      await service.updateTask({ id: task.id, recurrence: null });
      expect((await service.getTask({ id: task.id })).recurrence).toBeUndefined();
      expect(persistedWaitingTask.assignedTo).toBe('Alexandra');

      expect(persistedProject).toBeTruthy();
      expect(persistedProject?.title).toBe('Household');
      expect(persistedProject?.status).toBe('waiting');
      expect(persistedProject?.supportNotes).toBe('Track home-related work here.');
      expect(sections.find((item) => item.id === section.id)).toBeUndefined();
      expect(people).toHaveLength(1);
      expect(persistedPerson.name).toBe('Alexandra');
      expect(persistedPerson.note).toBeUndefined();
      expect(persistedPerson.referenceLink).toBe('https://example.com/alexandra');
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});


describe('mcp service error taxonomy (local core adapter)', () => {
  const seedRealService = (extraTasks: Record<string, unknown>[] = []) => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'data.json'),
      JSON.stringify({
        tasks: extraTasks,
        projects: [],
        sections: [],
        areas: [],
        people: [],
        settings: {},
      }),
    );
    return createService({ dbPath: join(dir, 'mindwtr.db'), readonly: false });
  };

  test('addTask with a bogus areaId is a validation error, not not_found', async () => {
    const service = seedRealService();
    try {
      await expect(service.addTask({ title: 'Task', areaId: 'does-not-exist' }))
        .rejects.toMatchObject({ code: 'validation_error', message: 'Area not found' });
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('updateTask hitting the focus-task cap is a validation error, not not_found', async () => {


    const service = seedRealService();
    try {
      let capError: { code?: string; message?: string } | null = null;
      for (let i = 0; i < 6 && capError === null; i += 1) {
        const task = await service.addTask({ title: `t-${i}`, status: 'next' });
        try {
          await service.updateTask({ id: task.id, isFocusedToday: true });
        } catch (error) {
          capError = error as { code?: string; message?: string };
        }
      }
      expect(capError).toMatchObject({ code: 'validation_error', message: 'Focus limit of 3 reached' });
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);

  test('updateTask on a missing id is still not_found (regression pin)', async () => {
    const service = seedRealService();
    try {
      await expect(service.updateTask({ id: 'does-not-exist', title: 'x' }))
        .rejects.toMatchObject({ code: 'not_found', message: 'Task not found' });
    } finally {
      await service.close();
    }
  }, REAL_SQLITE_TEST_TIMEOUT_MS);
});
