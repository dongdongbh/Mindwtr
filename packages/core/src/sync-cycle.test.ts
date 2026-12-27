import { describe, expect, it } from 'vitest';

import { performSyncCycle } from './sync';
import { PREPARED_UNCHANGED } from './sync-types';
import { createSyncCycleExecutor } from './sync-cycle';
import { consoleLogger, setLogger, type LogPayload } from './logger';
import { applyProjectLifecycleTransition } from './store-helpers';
import { createMockArea, createMockProject, createMockSection, createMockTask, mockAppData } from './sync-test-utils';
import type { AppData, Project, Section, Task } from './types';

describe('createSyncCycleExecutor', () => {
    it('queues operations until the current cycle releases', async () => {
        const executeSyncCycle = createSyncCycleExecutor();
        const steps: string[] = [];
        let releaseFirst!: () => void;
        const firstBlocked = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        let firstEntered!: () => void;
        const firstStarted = new Promise<void>((resolve) => {
            firstEntered = resolve;
        });

        const first = executeSyncCycle(async () => {
            steps.push('first:start');
            firstEntered();
            await firstBlocked;
            steps.push('first:end');
            return 'first';
        });
        await firstStarted;

        const second = executeSyncCycle(async () => {
            steps.push('second:start');
            return 'second';
        });
        await Promise.resolve();

        expect(steps).toEqual(['first:start']);
        releaseFirst();
        await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
        expect(steps).toEqual(['first:start', 'first:end', 'second:start']);
    });

    it('continues after a failed operation releases the cycle', async () => {
        const executeSyncCycle = createSyncCycleExecutor();
        const steps: string[] = [];

        await expect(executeSyncCycle(async () => {
            steps.push('first');
            throw new Error('failed');
        })).rejects.toThrow('failed');

        await expect(executeSyncCycle(async () => {
            steps.push('second');
            return 'ok';
        })).resolves.toBe('ok');

        expect(steps).toEqual(['first', 'second']);
    });
});

describe('performSyncCycle', () => {
    it('keeps an expired cancelled-project section across local, remote, and merged cleanup', async () => {
        const archivedAt = '2026-01-01T12:00:00.000Z';
        const retentionAt = '2026-04-10T12:00:00.000Z';
        const project: Project = {
            id: 'project-record', title: 'Private project title', status: 'active', color: '#94a3b8',
            order: 0, tagIds: [], createdAt: archivedAt, updatedAt: archivedAt,
            rev: 1, revBy: 'device-a',
        };
        const section: Section = {
            id: 'section-record', projectId: project.id, title: 'Private section title',
            description: 'Private preparation notes', order: 4, createdAt: archivedAt,
            updatedAt: archivedAt, rev: 1, revBy: 'device-a',
        };
        const task: Task = {
            id: 'task-record', title: 'Private task title', status: 'next',
            projectId: project.id, sectionId: section.id, tags: [], contexts: [],
            createdAt: archivedAt, updatedAt: archivedAt, rev: 1, revBy: 'device-a',
        };
        const archived = applyProjectLifecycleTransition(
            project, { status: 'archived', cancelledAt: archivedAt },
            [task], [section], archivedAt, 'device-a',
        );
        const archiveData: AppData = {
            projects: [{ ...project, ...archived.projectUpdates, updatedAt: archivedAt, rev: 2 }],
            tasks: archived.tasks, sections: archived.sections, areas: [], people: [],
            settings: { deviceId: 'device-a' },
        };
        let local = structuredClone(archiveData);
        let remote = structuredClone(archiveData);
        const logs: LogPayload[] = [];
        setLogger((payload) => logs.push(payload));
        try {
            const cycle = async () => {
                const result = await performSyncCycle({
                    readLocal: async () => structuredClone(local),
                    readRemote: async () => structuredClone(remote),
                    writeLocal: async (data) => { local = structuredClone(data); },
                    writeRemote: async (data) => { remote = structuredClone(data); },
                    now: () => retentionAt,
                });
                expect(result.status).toBe('success');
                return result.data;
            };
            const first = await cycle();
            const second = await cycle();
            const proofLogs = logs.filter((entry) =>
                entry.context?.releaseCheck === 'v1.3.1/archive-section-retention',
            );

            expect(first.sections).toEqual(archived.sections);
            expect(first.tasks[0].sectionId).toBe(section.id);
            expect(remote.sections).toEqual(archived.sections);
            expect(second.sections).toEqual(first.sections);
            expect(second.tasks).toEqual(first.tasks);
            expect(second.projects).toEqual(first.projects);
            expect(proofLogs.length).toBeGreaterThan(0);
            expect(proofLogs.every((entry) => entry.context?.retainedSectionCount === 1)).toBe(true);
            expect(JSON.stringify(proofLogs)).not.toMatch(/Private|section-record|task-record|project-record/);
        } finally {
            setLogger(consoleLogger);
        }
    });


    const stableDocument = (data: AppData) => JSON.stringify({
        tasks: data.tasks, projects: data.projects, sections: data.sections,
        areas: data.areas, people: data.people,
    });

    describe('expired archived-project section a 1.3.0 peer already purged', () => {
        const archivedAt = '2026-01-01T12:00:00.000Z';
        const peerAt = '2026-02-01T12:00:00.000Z';
        const nowIso = '2026-04-20T12:00:00.000Z';
        const buildArchive = () => {
            const project: Project = {
                id: 'project-record', title: 'Archived project', status: 'active', color: '#94a3b8',
                order: 0, tagIds: [], createdAt: archivedAt, updatedAt: archivedAt, rev: 1, revBy: 'device-a',
            };
            const section: Section = {
                id: 'section-record', projectId: project.id, title: 'Archived section',
                order: 4, createdAt: archivedAt, updatedAt: archivedAt, rev: 1, revBy: 'device-a',
            };
            const task: Task = {
                id: 'task-record', title: 'Archived task', status: 'next',
                projectId: project.id, sectionId: section.id, tags: [], contexts: [],
                createdAt: archivedAt, updatedAt: archivedAt, rev: 1, revBy: 'device-a',
            };
            const archived = applyProjectLifecycleTransition(
                project, { status: 'archived' }, [task], [section], archivedAt, 'device-a',
            );
            const data: AppData = {
                projects: [{ ...project, ...archived.projectUpdates, updatedAt: archivedAt, rev: 2 }],
                tasks: archived.tasks, sections: archived.sections, areas: [], people: [],
                settings: { deviceId: 'device-a' },
            };
            return { data, section: archived.sections[0] };
        };


        const peerPurgedRemote = (data: AppData): AppData => ({
            ...structuredClone(data),
            sections: [],
            tasks: data.tasks.map((task) => ({
                ...structuredClone(task),
                sectionId: undefined,
                updatedAt: peerAt,
                rev: (task.rev ?? 0) + 1,
                revBy: 'device-b',
            })),
        });

        const runCycles = async (buildRemote: (data: AppData) => AppData | Record<string, never>) => {
            const archive = buildArchive();
            let local = structuredClone(archive.data);
            let remote = structuredClone(buildRemote(archive.data)) as AppData;
            const cycle = async () => {
                const result = await performSyncCycle({
                    readLocal: async () => structuredClone(local),
                    readRemote: async () => structuredClone(remote),
                    writeLocal: async (data) => { local = structuredClone(data); },
                    writeRemote: async (data) => { remote = structuredClone(data); },
                    now: () => nowIso,
                });
                expect(result.status).toBe('success');
                return result.data;
            };
            const first = await cycle();
            const remoteAfterFirst = stableDocument(remote);
            const second = await cycle();


            expect(stableDocument(remote)).toEqual(remoteAfterFirst);
            return { archive, first, second, remote };
        };

        it('drops the section and converges when the remote still holds its project', async () => {
            const { first, second, remote } = await runCycles(peerPurgedRemote);
            expect(first.sections).toEqual([]);
            expect(remote.sections).toEqual([]);
            expect(second.sections).toEqual([]);
            expect(first.tasks[0].sectionId).toBeUndefined();
        });

        it('keeps the section when the remote is empty or still holds it', async () => {
            const empty = await runCycles(() => ({}));
            expect(empty.first.sections).toEqual([empty.archive.section]);
            expect(empty.remote.sections).toEqual([empty.archive.section]);
            expect(empty.second.sections).toEqual([empty.archive.section]);

            const shared = await runCycles((data) => structuredClone(data));
            expect(shared.first.sections).toEqual([shared.archive.section]);
            expect(shared.remote.sections).toEqual([shared.archive.section]);
            expect(shared.second.sections).toEqual([shared.archive.section]);
        });

        it('keeps a peer-purged section a merged task still points at', async () => {
            const kept = await runCycles((data) => ({ ...structuredClone(data), sections: [] }));
            expect(kept.first.sections).toEqual([kept.archive.section]);
            expect(kept.first.tasks[0].sectionId).toBe(kept.archive.section.id);
        });
    });

    it.each([false, true])('reports full merge timing only when computation ran (skip=%s)', async (skip) => {
        const logs: LogPayload[] = [];
        const local = mockAppData([createMockTask('private-id', '2026-06-01')]);
        setLogger((payload) => logs.push(payload));
        try {
            await performSyncCycle({
                readLocal: async () => local,
                readRemote: async () => skip ? {} : structuredClone(local),
                writeLocal: async () => undefined,
                writeRemote: async () => undefined,
                skipEmptyRemoteMerge: () => skip,
            });
            const entries = logs.filter(entry => entry.message === 'Full sync merge completed');
            expect(entries).toHaveLength(skip ? 0 : 1);
            if (!skip) {
                expect(entries[0].context).toEqual({
                    releaseCheck: 'v1.3.0/sync-signature-pruning',
                    elapsedMs: expect.any(Number),
                    count: 1,
                });
                expect(entries[0].context!.elapsedMs).toBeGreaterThanOrEqual(0);
                expect(JSON.stringify(entries)).not.toContain('private-id');
            }
        } finally {
            setLogger(consoleLogger);
        }
    });

    it('still merges a non-empty remote when the empty-remote skip flag is set', async () => {


        const local = mockAppData([createMockTask('local-1', '2023-01-02')]);
        const incoming = mockAppData([createMockTask('remote-1', '2023-01-03')]);
        let written: AppData | null = null;

        const result = await performSyncCycle({
            readLocal: async () => local,
            readRemote: async () => incoming,
            writeLocal: async (data) => { written = data; },
            writeRemote: async () => {},
            skipEmptyRemoteMerge: () => true,
        });

        const ids = (written as AppData | null)?.tasks.map((task) => task.id).sort();
        expect(ids).toEqual(['local-1', 'remote-1']);
        expect(result.data.tasks.map((task) => task.id).sort()).toEqual(['local-1', 'remote-1']);
    });

    it('still merges a remote with no entities but a settings key when the empty-remote skip flag is set', async () => {


        const local = mockAppData([createMockTask('local-1', '2023-01-02')]);
        const incoming: AppData = { ...mockAppData(), settings: { theme: 'dark' } };
        let written: AppData | null = null;

        const result = await performSyncCycle({
            readLocal: async () => local,
            readRemote: async () => incoming,
            writeLocal: async (data) => { written = data; },
            writeRemote: async () => {},
            skipEmptyRemoteMerge: () => true,
        });

        expect((written as AppData | null)?.settings?.theme).toBe('dark');
        expect(result.data.settings?.theme).toBe('dark');
    });

    it('returns conflict status when merge finds conflicts', async () => {
        const local = mockAppData([{
            ...createMockTask('1', '2023-01-02'),
            title: 'Local title',
        }]);
        const incoming = mockAppData([{
            ...createMockTask('1', '2023-01-01'),
            title: 'Incoming title',
        }]);

        const result = await performSyncCycle({
            readLocal: async () => local,
            readRemote: async () => incoming,
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('conflict');
        expect(result.stats.tasks.conflicts).toBe(1);
    });

    it('serializes concurrent sync cycles across the read-write window', async () => {
        const steps: string[] = [];
        let releaseFirstWriteLocal!: () => void;
        let unblockFirstWriteLocal!: () => void;
        const firstWriteLocalBlock = new Promise<void>((resolve) => {
            unblockFirstWriteLocal = resolve;
        });
        let firstWriteLocalResolved = false;
        const firstWriteLocalEntered = new Promise<void>((resolve) => {
            releaseFirstWriteLocal = resolve;
        });

        const makeIo = (label: 'first' | 'second') => ({
            readLocal: async () => {
                steps.push(`${label}:readLocal`);
                return mockAppData();
            },
            readRemote: async () => {
                steps.push(`${label}:readRemote`);
                return mockAppData();
            },
            writeLocal: async () => {
                steps.push(`${label}:writeLocal`);
                if (label === 'first' && !firstWriteLocalResolved) {
                    firstWriteLocalResolved = true;
                    releaseFirstWriteLocal();
                    await firstWriteLocalBlock;
                }
            },
            writeRemote: async () => {
                steps.push(`${label}:writeRemote`);
            },
        });

        const first = performSyncCycle(makeIo('first'));
        await firstWriteLocalEntered;

        const second = performSyncCycle(makeIo('second'));
        await Promise.resolve();

        expect(steps).not.toContain('second:readLocal');

        unblockFirstWriteLocal();
        await Promise.all([first, second]);

        expect(steps.indexOf('second:readLocal')).toBeGreaterThan(steps.lastIndexOf('first:writeLocal'));
    });

    it('returns success when only order-field shape differs', async () => {
        const now = '2026-03-01T00:00:00.000Z';
        const localTask = {
            ...createMockTask('task-1', now),
            order: 13,
            orderNum: 13,
        } satisfies Task;
        const incomingTask = {
            ...createMockTask('task-1', now),
        } satisfies Task;

        const localProject = {
            ...createMockProject('project-1', now),
            order: 0,
        } satisfies Project;
        const incomingProject = {
            ...createMockProject('project-1', now),
        } as unknown as Project;
        delete (incomingProject as Record<string, unknown>).order;

        const localSection = {
            ...createMockSection('section-1', 'project-1', now),
            order: 0,
        } satisfies Section;
        const incomingSection = {
            ...createMockSection('section-1', 'project-1', now),
        } as unknown as Section;
        delete (incomingSection as Record<string, unknown>).order;

        const result = await performSyncCycle({
            readLocal: async () => mockAppData([localTask], [localProject], [localSection]),
            readRemote: async () => mockAppData([incomingTask], [incomingProject], [incomingSection]),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('success');
        expect(result.stats.tasks.conflicts).toBe(0);
        expect(result.stats.projects.conflicts).toBe(0);
        expect(result.stats.sections.conflicts).toBe(0);
    });

    it('returns success when only revision number differs', async () => {
        const now = '2026-03-28T00:00:00.000Z';
        const result = await performSyncCycle({
            readLocal: async () => mockAppData([{
                ...createMockTask('task-1', now),
                rev: 9,
                revBy: 'device-local',
            }]),
            readRemote: async () => mockAppData([{
                ...createMockTask('task-1', now),
                rev: 4,
                revBy: 'device-remote',
            }]),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('success');
        expect(result.data.tasks).toHaveLength(1);
        expect(result.data.tasks[0].rev).toBe(9);
        expect(result.data.tasks[0].revBy).toBe('device-local');
        expect(result.stats.tasks.conflicts).toBe(0);
    });

    it('publishes and returns the canonical snapshot accepted by local persistence', async () => {
        const concurrentTask = createMockTask('task-concurrent', '2026-03-28T00:00:01.000Z');
        let localWriteCount = 0;
        let wroteRemote: AppData | null = null;

        const result = await performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('task-local', '2026-03-28T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWriteCount += 1;
                return localWriteCount === 1
                    ? { ...data, tasks: [...data.tasks, concurrentTask] }
                    : data;
            },
            writeRemote: async (data) => {
                wroteRemote = data;
            },
        });

        expect(wroteRemote?.tasks.map((task) => task.id).sort()).toEqual(['task-concurrent', 'task-local']);
        expect(result.data.tasks.map((task) => task.id).sort()).toEqual(['task-concurrent', 'task-local']);
    });

    it('preserves the live task during an ambiguous delete-vs-live sync cycle', async () => {
        const deletedTask = {
            ...createMockTask('task-1', '2026-04-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'),
            rev: 7,
            revBy: 'device-local',
        } satisfies Task;
        const liveTask = {
            ...createMockTask('task-1', '2026-04-01T00:00:00.000Z'),
            rev: 7,
            revBy: 'device-local',
        } satisfies Task;
        let wroteLocal: AppData | null = null;
        let wroteRemote: AppData | null = null;

        const result = await performSyncCycle({
            readLocal: async () => mockAppData([deletedTask]),
            readRemote: async () => mockAppData([liveTask]),
            now: () => '2026-04-01T00:00:00.000Z',
            writeLocal: async (data) => {
                wroteLocal = data;
            },
            writeRemote: async (data) => {
                wroteRemote = data;
            },
        });

        expect(result.status).toBe('conflict');
        expect(result.data.tasks).toHaveLength(1);
        expect(result.data.tasks[0].deletedAt).toBeUndefined();
        expect(wroteLocal?.tasks[0]?.deletedAt).toBeUndefined();
        expect(wroteRemote?.tasks[0]?.deletedAt).toBeUndefined();
        expect(result.data.settings.lastSyncHistory?.[0]?.details).toBe(
            'Delete-vs-live conflict on 1 item; live edits can be preserved when delete and edit times are ambiguous.'
        );
    });

    it('does not surface a clock skew warning for normal timestamp drift', async () => {
        const result = await performSyncCycle({
            readLocal: async () => mockAppData([
                createMockTask('task-1', '2026-03-01T00:10:00.000Z'),
            ]),
            readRemote: async () => mockAppData([
                createMockTask('task-1', '2026-03-01T00:00:00.000Z'),
            ]),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('success');
        expect(result.clockSkewWarning).toBeUndefined();
        expect(result.stats.tasks.maxClockSkewMs).toBe(0);
    });

    it('surfaces a clock skew warning when conflicted merge drift exceeds the threshold', async () => {
        const result = await performSyncCycle({
            readLocal: async () => mockAppData([{
                ...createMockTask('task-1', '2026-03-01T00:10:00.000Z'),
                title: 'Local title',
            }]),
            readRemote: async () => mockAppData([{
                ...createMockTask('task-1', '2026-03-01T00:00:00.000Z'),
                title: 'Remote title',
            }]),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('conflict');
        expect(result.clockSkewWarning).toEqual({
            skewMs: 10 * 60 * 1000,
            direction: 'local-ahead',
        });
    });

    it('returns success when local defaults differ from omitted legacy fields', async () => {
        const now = '2026-03-07T00:00:00.000Z';
        const localTask = {
            ...createMockTask('task-legacy', now),
            isFocusedToday: false,
            pushCount: 0,
        } satisfies Task;
        const incomingTask = {
            ...createMockTask('task-legacy', now),
        } as unknown as Task;
        delete (incomingTask as Record<string, unknown>).status;
        delete (incomingTask as Record<string, unknown>).tags;
        delete (incomingTask as Record<string, unknown>).contexts;

        const localProject = {
            ...createMockProject('project-legacy', now),
            color: '#6B7280',
            isSequential: false,
            isFocused: false,
        } satisfies Project;
        const incomingProject = {
            ...createMockProject('project-legacy', now),
        } as unknown as Project;
        delete (incomingProject as Record<string, unknown>).status;
        delete (incomingProject as Record<string, unknown>).color;
        delete (incomingProject as Record<string, unknown>).tagIds;
        delete (incomingProject as Record<string, unknown>).isSequential;
        delete (incomingProject as Record<string, unknown>).isFocused;

        const localSection = {
            ...createMockSection('section-legacy', 'project-legacy', now),
            isCollapsed: false,
        } satisfies Section;
        const incomingSection = {
            ...createMockSection('section-legacy', 'project-legacy', now),
        } as unknown as Section;
        delete (incomingSection as Record<string, unknown>).isCollapsed;

        const result = await performSyncCycle({
            readLocal: async () => mockAppData([localTask], [localProject], [localSection]),
            readRemote: async () => mockAppData([incomingTask], [incomingProject], [incomingSection]),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
        });

        expect(result.status).toBe('success');
        expect(result.stats.tasks.conflicts).toBe(0);
        expect(result.stats.projects.conflicts).toBe(0);
        expect(result.stats.sections.conflicts).toBe(0);
    });

    it('fails before writes when a remote entity envelope is invalid', async () => {
        let wroteLocal = false;
        let wroteRemote = false;
        const invalidIncoming: AppData = {
            tasks: [],
            projects: [
                {

                    title: 'Broken',
                    status: 'active',
                    color: '#000000',
                    order: 0,
                    tagIds: [],
                    createdAt: '2024-01-01T00:00:00.000Z',
                    updatedAt: '2024-01-01T00:00:00.000Z',
                } as unknown as Project,
            ],
            sections: [],
            areas: [],
            settings: {},
        };

        await expect(performSyncCycle({
            readLocal: async () => mockAppData(),
            readRemote: async () => invalidIncoming,
            writeLocal: async () => {
                wroteLocal = true;
            },
            writeRemote: async () => {
                wroteRemote = true;
            },
        })).rejects.toThrow('Invalid remote sync payload');
        expect(wroteLocal).toBe(false);
        expect(wroteRemote).toBe(false);
    });

    it('fails before merge when remote payload shape is invalid', async () => {
        let wroteLocal = false;
        let wroteRemote = false;

        await expect(performSyncCycle({
            readLocal: async () => mockAppData(),
            readRemote: async () => ({
                tasks: 'not-an-array',
                projects: [],
                sections: [],
                areas: [],
                settings: {},
            } as unknown as AppData),
            writeLocal: async () => {
                wroteLocal = true;
            },
            writeRemote: async () => {
                wroteRemote = true;
            },
        })).rejects.toThrow('Invalid remote sync payload');
        expect(wroteLocal).toBe(false);
        expect(wroteRemote).toBe(false);
    });

    it('drops empty task revBy values from incoming payloads', async () => {
        let saved: AppData | null = null;
        const incoming = mockAppData([
            {
                ...createMockTask('legacy-task', '2024-01-01T00:00:00.000Z'),
                rev: 2,
                revBy: '',
            },
        ]);

        await performSyncCycle({
            readLocal: async () => mockAppData(),
            readRemote: async () => incoming,
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
        });

        expect(saved).not.toBeNull();
        expect(saved!.tasks).toHaveLength(1);
        expect(saved!.tasks[0].rev).toBe(2);
        expect(saved!.tasks[0].revBy).toBeUndefined();
    });

    it('drops invalid revBy values from projects, sections, and areas', async () => {
        let saved: AppData | null = null;
        const localData: AppData = {
            tasks: [],
            projects: [
                {
                    ...createMockProject('project-local', '2024-01-01T00:00:00.000Z'),
                    revBy: '',
                },
            ],
            sections: [
                {
                    ...createMockSection('section-local', 'project-local', '2024-01-01T00:00:00.000Z'),
                    revBy: '   ',
                },
            ],
            areas: [
                {
                    ...createMockArea('area-local', '2024-01-01T00:00:00.000Z'),
                    revBy: '',
                },
            ],
            settings: {},
        };
        const incomingData: AppData = {
            tasks: [],
            projects: [
                {
                    ...createMockProject('project-incoming', '2024-01-01T00:00:00.000Z'),
                    revBy: '   ',
                },
            ],
            sections: [
                {
                    ...createMockSection('section-incoming', 'project-incoming', '2024-01-01T00:00:00.000Z'),
                    revBy: '',
                },
            ],
            areas: [
                {
                    ...createMockArea('area-incoming', '2024-01-01T00:00:00.000Z'),
                    revBy: '',
                },
            ],
            settings: {},
        };

        await performSyncCycle({
            readLocal: async () => localData,
            readRemote: async () => incomingData,
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
        });

        expect(saved).not.toBeNull();
        expect(saved!.projects.every((project) => project.revBy === undefined)).toBe(true);
        expect(saved!.sections.every((section) => section.revBy === undefined)).toBe(true);
        expect(saved!.areas.every((area) => area.revBy === undefined)).toBe(true);
    });

    it('purges expired tombstones while retaining pending remote attachment deletes', async () => {
        let saved: AppData | null = null;
        const oldPurgedTask = {
            ...createMockTask('old-purged', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z'),
            purgedAt: '2025-06-01T00:00:00.000Z',
        } as Task;
        const oldDeletedTask = createMockTask('old-deleted', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z');
        const oldDeletedProject = createMockProject('old-project', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
        const oldDeletedSection = createMockSection(
            'old-section',
            'old-project',
            '2025-01-01T00:00:00.000Z',
            '2025-01-01T00:00:00.000Z'
        );
        const oldDeletedArea = createMockArea('old-area', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
        const taskWithDeletedAttachment = {
            ...createMockTask('with-deleted-attachment', '2025-12-20T00:00:00.000Z'),
            attachments: [{
                id: 'att-old-deleted',
                kind: 'file',
                title: 'old.txt',
                uri: '/tmp/old.txt',
                createdAt: '2025-01-01T00:00:00.000Z',
                updatedAt: '2025-01-01T00:00:00.000Z',
                deletedAt: '2025-01-01T00:00:00.000Z',
            }],
        } as Task;

        const base = mockAppData(
            [oldPurgedTask, oldDeletedTask, taskWithDeletedAttachment],
            [oldDeletedProject],
            [oldDeletedSection]
        );
        base.areas = [oldDeletedArea];
        base.settings = {
            attachments: {
                pendingRemoteDeletes: [
                    {
                        cloudKey: 'attachments/stale.bin',
                        attempts: 5,
                        lastErrorAt: '2025-01-01T00:00:00.000Z',
                    },
                    {
                        cloudKey: 'attachments/recent.bin',
                        attempts: 1,
                        lastErrorAt: '2025-12-20T00:00:00.000Z',
                    },
                ],
            },
        };

        await performSyncCycle({
            readLocal: async () => base,
            readRemote: async () => null,
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
            now: () => '2026-01-01T00:00:00.000Z',
        });

        expect(saved).not.toBeNull();
        expect(saved!.tasks.some((task) => task.id === 'old-purged')).toBe(false);
        expect(saved!.tasks.some((task) => task.id === 'old-deleted')).toBe(false);
        expect(saved!.projects.some((project) => project.id === 'old-project')).toBe(false);
        expect(saved!.sections.some((section) => section.id === 'old-section')).toBe(false);
        expect(saved!.areas.some((area) => area.id === 'old-area')).toBe(false);
        const keptTask = saved!.tasks.find((task) => task.id === 'with-deleted-attachment');
        expect(keptTask).toBeTruthy();
        expect(keptTask!.attachments).toBeUndefined();
        expect(saved!.settings.attachments?.pendingRemoteDeletes?.map((entry) => entry.cloudKey)).toEqual([
            'attachments/recent.bin',
        ]);
    });

    it('drops expired remote tombstones before merge so live tasks are preserved', async () => {
        let saved: AppData | null = null;
        const localLiveTask = createMockTask('task-1', '2025-10-01T00:00:00.000Z');
        const remoteExpiredTombstone = {
            ...createMockTask('task-1', '2025-11-01T00:00:00.000Z', '2025-11-01T00:00:00.000Z'),
            purgedAt: '2025-11-01T00:00:00.000Z',
        } as Task;

        await performSyncCycle({
            readLocal: async () => mockAppData([localLiveTask]),
            readRemote: async () => mockAppData([remoteExpiredTombstone]),
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
            now: () => '2026-03-15T00:00:00.000Z',
        });

        expect(saved).not.toBeNull();
        expect(saved!.tasks).toHaveLength(1);
        expect(saved!.tasks[0].id).toBe('task-1');
        expect(saved!.tasks[0].deletedAt).toBeUndefined();
    });

    it('respects custom tombstone retention window', async () => {
        let saved: AppData | null = null;
        const oldPurgedTask = {
            ...createMockTask('old-purged', '2025-06-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z'),
            purgedAt: '2025-06-01T00:00:00.000Z',
        } as Task;

        await performSyncCycle({
            readLocal: async () => mockAppData([oldPurgedTask]),
            readRemote: async () => null,
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
            now: () => '2026-01-01T00:00:00.000Z',
            tombstoneRetentionDays: 220,
        });

        expect(saved).not.toBeNull();
        expect(saved!.tasks.some((task) => task.id === 'old-purged')).toBe(true);
    });

    it('keeps freshly purged tombstones so deletion can sync', async () => {
        let saved: AppData | null = null;
        const freshPurgedTask = {
            ...createMockTask('fresh-purged', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
            purgedAt: '2026-01-01T00:00:00.000Z',
        } as Task;

        await performSyncCycle({
            readLocal: async () => mockAppData([freshPurgedTask]),
            readRemote: async () => null,
            writeLocal: async (data) => {
                saved = data;
            },
            writeRemote: async () => undefined,
            now: () => '2026-01-02T00:00:00.000Z',
        });

        expect(saved).not.toBeNull();
        expect(saved!.tasks.some((task) => task.id === 'fresh-purged')).toBe(true);
    });

    it('writes local before remote and surfaces remote failures', async () => {
        let wroteLocal = false;
        let wroteRemote = false;

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async () => {
                wroteLocal = true;
            },
            writeRemote: async () => {
                wroteRemote = true;
                throw new Error('remote write failed');
            },
        })).rejects.toThrow('remote write failed');

        expect(wroteRemote).toBe(true);
        expect(wroteLocal).toBe(true);
    });

    it('does not write remote when local write fails', async () => {
        let wroteRemote = false;
        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async () => {
                throw new Error('local write failed');
            },
            writeRemote: async () => {
                wroteRemote = true;
            },
        })).rejects.toThrow('local write failed');
        expect(wroteRemote).toBe(false);
    });

    it('persists pending remote write state until remote write succeeds', async () => {
        const localWrites: AppData[] = [];
        let remoteWriteData: AppData | null = null;

        const result = await performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async (data) => {
                remoteWriteData = data;
            },
            now: () => '2026-01-01T00:00:00.000Z',
        });

        expect(localWrites).toHaveLength(2);
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(remoteWriteData?.settings.pendingRemoteWriteAt).toBeUndefined();
        expect(localWrites[1].settings.pendingRemoteWriteAt).toBeUndefined();
        expect(result.data.settings.pendingRemoteWriteAt).toBeUndefined();
    });

    it('keeps the pending remote write marker when the final local write aborts after remote success', async () => {
        const localWrites: AppData[] = [];
        let remoteWriteData: AppData | null = null;
        const abort = new Error('Local changes detected during sync');
        abort.name = 'LocalSyncAbort';

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
                if (!data.settings.pendingRemoteWriteAt) {
                    throw abort;
                }
            },
            writeRemote: async (data) => {
                remoteWriteData = data;
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('Local changes detected during sync');


        expect(localWrites).toHaveLength(2);
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteAt).toBeUndefined();
        expect(remoteWriteData?.settings.pendingRemoteWriteAt).toBeUndefined();
    });

    it('records retry backoff when remote write fails after the local pending flag is saved', async () => {
        const localWrites: AppData[] = [];

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async () => {
                throw new Error('remote write failed');
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('remote write failed');

        expect(localWrites).toHaveLength(2);
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(localWrites[0].settings.pendingRemoteWriteRetryAt).toBeUndefined();
        expect(localWrites[0].settings.pendingRemoteWriteAttempts).toBeUndefined();
        expect(localWrites[1].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(localWrites[1].settings.lastSyncStatus).toBe('error');
        expect(localWrites[1].settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:00:05.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteAttempts).toBe(1);
    });

    it('waits at least the CloudKit retry interval before the next upload attempt, doubling it on repeat (#1667)', async () => {
        const localWrites: AppData[] = [];
        const throttled = () => new Error('CloudKit error: Request Rate Limited [retryAfter=79]');

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async () => {
                throw throttled();
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('retryAfter=79');

        expect(localWrites[1].settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:01:19.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteAttempts).toBe(1);

        const afterFirstFailure = localWrites[1];
        const secondWrites: AppData[] = [];
        await expect(performSyncCycle({
            readLocal: async () => afterFirstFailure,
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                secondWrites.push(data);
            },
            writeRemote: async () => {
                throw throttled();
            },
            now: () => '2026-01-01T00:01:20.000Z',
        })).rejects.toThrow('retryAfter=79');

        expect(secondWrites.at(-1)?.settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:03:58.000Z');
        expect(secondWrites.at(-1)?.settings.pendingRemoteWriteAttempts).toBe(2);
    });

    it('keeps the pending remote write marker without retry backoff when a local abort requeues sync', async () => {
        const localWrites: AppData[] = [];
        const abort = new Error('Local changes detected during sync');
        abort.name = 'LocalSyncAbort';

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async () => {
                throw abort;
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('Local changes detected during sync');


        expect(localWrites).toHaveLength(1);
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(localWrites[0].settings.pendingRemoteWriteRetryAt).toBeUndefined();
    });

    it('preserves remote-write preparation mutations across the pending-write lifecycle', async () => {
        const localWrites: AppData[] = [];
        let remoteWriteData: AppData | null = null;

        await expect(performSyncCycle({
            readLocal: async () => mockAppData([{
                ...createMockTask('task-1', '2024-01-01T00:00:00.000Z'),
                attachments: [{
                    id: 'att-1',
                    kind: 'file',
                    title: 'doc.txt',
                    uri: '/local/doc.txt',
                    createdAt: '2024-01-01T00:00:00.000Z',
                    updatedAt: '2024-01-01T00:00:00.000Z',
                }],
            }]),
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(structuredClone(data));
            },
            prepareRemoteWrite: async (data) => ({
                ...data,
                tasks: data.tasks.map((task) => ({
                    ...task,
                    attachments: task.attachments?.map((attachment) => (
                        attachment.id === 'att-1'
                            ? {
                                ...attachment,
                                cloudKey: 'attachments/att-1.txt',
                                localStatus: 'available',
                            }
                            : attachment
                    )),
                })),
            }),
            writeRemote: async (data) => {
                remoteWriteData = structuredClone(data);
                throw new Error('remote write failed');
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('remote write failed');

        expect(localWrites).toHaveLength(2);
        expect(localWrites[0].tasks[0].attachments?.[0].cloudKey).toBe('attachments/att-1.txt');
        expect(localWrites[0].tasks[0].attachments?.[0].localStatus).toBe('available');
        expect(localWrites[1].tasks[0].attachments?.[0].cloudKey).toBe('attachments/att-1.txt');
        expect(localWrites[1].tasks[0].attachments?.[0].localStatus).toBe('available');
        expect(remoteWriteData?.tasks[0].attachments?.[0].cloudKey).toBe('attachments/att-1.txt');
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2026-01-01T00:00:00.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:00:05.000Z');
    });

    it('validates again after a preparation that changed the document in place and answered nothing', async () => {
        let remoteWrites = 0;
        await expect(performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('task-1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async () => undefined,

            prepareRemoteWrite: async (data) => {
                data.tasks[0] = { ...data.tasks[0], projectId: 'missing-project' };
            },
            writeRemote: async () => { remoteWrites += 1; },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow(/Sync validation failed/);
        expect(remoteWrites).toBe(0);
    });

    it('skips the second validation only when preparation says it changed nothing', async () => {
        const result = await performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('task-1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async () => undefined,
            prepareRemoteWrite: async () => PREPARED_UNCHANGED,
            writeRemote: async () => undefined,
            now: () => '2026-01-01T00:00:00.000Z',
        });
        expect(result.status).toBe('success');
    });

    it('pauses pending remote write recovery until the retry window expires', async () => {
        const localWithPending = mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]);
        localWithPending.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
        localWithPending.settings.pendingRemoteWriteRetryAt = '2026-01-01T00:00:10.000Z';
        localWithPending.settings.pendingRemoteWriteAttempts = 2;
        let readRemoteCalled = false;
        let writeRemoteCalled = false;

        const result = await performSyncCycle({
            readLocal: async () => localWithPending,
            readRemote: async () => {
                readRemoteCalled = true;
                return mockAppData();
            },
            writeLocal: async () => undefined,
            writeRemote: async () => {
                writeRemoteCalled = true;
            },
            now: () => '2026-01-01T00:00:05.000Z',
        });

        expect(result).toMatchObject({
            status: 'skipped',
            skipped: 'pendingRemoteWriteBackoff',
            retryInMs: 5000,
            message: 'Sync paused briefly after remote write failure. Retry in about 5s.',
        });
        expect(readRemoteCalled).toBe(false);
        expect(writeRemoteCalled).toBe(false);
    });

    describe('a stored retry time that is further away than any wait the app sets', () => {
        const NOW = '2026-01-01T00:00:00.000Z';
        const cycleWithRetryIn = async (waitMs: number, settings: Partial<AppData['settings']> = {}) => {
            const local = mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]);
            local.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
            local.settings.pendingRemoteWriteRetryAt = new Date(Date.parse(NOW) + waitMs).toISOString();
            local.settings.pendingRemoteWriteAttempts = 2;
            Object.assign(local.settings, settings);
            const logs: LogPayload[] = [];
            const remoteWrites: AppData[] = [];
            const localWrites: AppData[] = [];
            let remoteReads = 0;
            setLogger((payload) => logs.push(payload));
            try {
                const result = await performSyncCycle({
                    readLocal: async () => local,
                    readRemote: async () => { remoteReads += 1; return mockAppData(); },
                    writeLocal: async (data) => { localWrites.push(data); },
                    writeRemote: async (data) => { remoteWrites.push(data); },
                    now: () => NOW,
                });
                return { result, remoteReads, remoteWrites, localWrites,
                    limitLines: logs.filter((entry) => entry.context?.releaseCheck === 'v1.4.2/sync-wait-limit') };
            } finally {
                setLogger(consoleLogger);
            }
        };

        it.each([
            ['365 days', 365 * 24 * 60 * 60_000],
            ['2 hours', 2 * 60 * 60_000],
        ])('does not block sync for %s after a wrong clock was corrected', async (_label, waitMs) => {
            const cycle = await cycleWithRetryIn(waitMs);
            expect(cycle.result.status).toBe('success');
            expect(cycle.remoteReads).toBe(1);
            expect(cycle.remoteWrites).toHaveLength(1);
            expect(cycle.localWrites.at(-1)?.settings.pendingRemoteWriteRetryAt).toBeUndefined();
            expect(cycle.localWrites.at(-1)?.settings.pendingRemoteWriteAt).toBeUndefined();
            expect(cycle.limitLines).toHaveLength(1);
            expect(cycle.limitLines[0].context).toMatchObject({ aheadMinutes: Math.round(waitMs / 60_000) });
        });

        it('does not block sync when the retry time has no pending write beside it', async () => {
            const cycle = await cycleWithRetryIn(365 * 24 * 60 * 60_000, { pendingRemoteWriteAt: undefined });
            expect(cycle.result.status).toBe('success');
            expect(cycle.remoteReads).toBe(1);
        });

        it.each([
            ['the full hour that CloudKit can ask for', 60 * 60_000],
            ['that hour after the clock moved back two seconds', 60 * 60_000 + 2_000],
        ])('still waits %s', async (_label, waitMs) => {
            const cycle = await cycleWithRetryIn(waitMs);
            expect(cycle.result).toMatchObject({ status: 'skipped', skipped: 'pendingRemoteWriteBackoff', retryInMs: waitMs });
            expect(cycle.remoteReads).toBe(0);
            expect(cycle.limitLines).toEqual([]);
        });
    });

    it('increases pending remote write backoff when a recovery write fails again', async () => {
        const localWrites: AppData[] = [];
        const localWithPending = mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]);
        localWithPending.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
        localWithPending.settings.pendingRemoteWriteRetryAt = '2025-12-31T23:59:59.000Z';
        localWithPending.settings.pendingRemoteWriteAttempts = 1;

        await expect(performSyncCycle({
            readLocal: async () => localWithPending,
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async () => {
                throw new Error('recovery write failed');
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('recovery write failed');

        expect(localWrites).toHaveLength(2);
        expect(localWrites[0].settings.pendingRemoteWriteAt).toBe('2025-12-31T23:59:59.000Z');
        expect(localWrites[0].settings.pendingRemoteWriteRetryAt).toBeUndefined();
        expect(localWrites[0].settings.pendingRemoteWriteAttempts).toBe(1);
        expect(localWrites[1].settings.pendingRemoteWriteAt).toBe('2025-12-31T23:59:59.000Z');
        expect(localWrites[1].settings.lastSyncStatus).toBe('error');
        expect(localWrites[1].settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:00:10.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteAttempts).toBe(2);
    });

    it('caps pending remote write attempts and records a visible error', async () => {
        const localWrites: AppData[] = [];
        const localWithPending = mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]);
        localWithPending.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
        localWithPending.settings.pendingRemoteWriteRetryAt = '2025-12-31T23:59:59.000Z';
        localWithPending.settings.pendingRemoteWriteAttempts = 12;

        await expect(performSyncCycle({
            readLocal: async () => localWithPending,
            readRemote: async () => mockAppData(),
            writeLocal: async (data) => {
                localWrites.push(data);
            },
            writeRemote: async () => {
                throw new Error('backend unavailable');
            },
            now: () => '2026-01-01T00:00:00.000Z',
        })).rejects.toThrow('backend unavailable');

        expect(localWrites).toHaveLength(2);
        expect(localWrites[1].settings.lastSyncStatus).toBe('error');
        expect(localWrites[1].settings.lastSyncError).toBe('Remote write failed after 12 attempts. Check your sync backend, then sync again.');
        expect(localWrites[1].settings.pendingRemoteWriteRetryAt).toBe('2026-01-01T00:05:00.000Z');
        expect(localWrites[1].settings.pendingRemoteWriteAttempts).toBe(12);
    });

    it('re-reads local data before retrying a pending remote write', async () => {
        const sequence: string[] = [];
        const stalePendingLocal = mockAppData([{
            ...createMockTask('1', '2024-01-01T00:00:00.000Z'),
            title: 'stale local title',
        }]);
        stalePendingLocal.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
        const refreshedPendingLocal = mockAppData([{
            ...createMockTask('1', '2024-01-03T00:00:00.000Z'),
            title: 'fresh local title',
        }]);
        refreshedPendingLocal.settings.pendingRemoteWriteAt = '2025-12-31T23:59:59.000Z';
        let localData = stalePendingLocal;
        let localReads = 0;
        let remoteWriteData: AppData | null = null;

        await performSyncCycle({
            readLocal: async () => {
                sequence.push('read-local');
                localReads += 1;
                return localData;
            },
            readRemote: async () => {
                sequence.push('read-remote');
                return mockAppData();
            },
            writeLocal: async (data) => {
                sequence.push(`write-local:${data.settings.pendingRemoteWriteAt ? 'pending' : 'clear'}`);
            },
            writeRemote: async (data) => {
                remoteWriteData = data;
                sequence.push(`write-remote:${data.settings.pendingRemoteWriteAt ? 'pending' : 'clear'}`);
            },
            flushPendingLocalBeforeRetryRead: async () => {
                sequence.push('flush-before-retry-read');
                localData = refreshedPendingLocal;
            },
            now: () => '2026-01-01T00:00:00.000Z',
        });

        const refreshReadIndex = sequence.lastIndexOf('read-local');
        const readRemoteIndex = sequence.indexOf('read-remote');
        const flushIndex = sequence.indexOf('flush-before-retry-read');
        const retryWriteIndex = sequence.indexOf('write-remote:clear');
        expect(localReads).toBe(2);
        expect(flushIndex).toBeGreaterThan(sequence.indexOf('read-local'));
        expect(flushIndex).toBeLessThan(refreshReadIndex);
        expect(refreshReadIndex).toBeGreaterThan(sequence.indexOf('read-local'));
        expect(readRemoteIndex).toBeGreaterThan(refreshReadIndex);
        expect(retryWriteIndex).toBeGreaterThan(readRemoteIndex);
        expect(remoteWriteData?.tasks[0].title).toBe('fresh local title');
    });

    it('reports orchestration steps in order', async () => {
        const steps: string[] = [];
        await performSyncCycle({
            readLocal: async () => mockAppData([createMockTask('1', '2024-01-01T00:00:00.000Z')]),
            readRemote: async () => mockAppData(),
            writeLocal: async () => undefined,
            writeRemote: async () => undefined,
            onStep: (step) => {
                steps.push(step);
            },
        });
        expect(steps).toEqual([
            'read-local',
            'read-remote',
            'merge',
            'write-local',
            'write-remote',
            'write-local',
        ]);
    });
});
