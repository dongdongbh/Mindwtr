import { describe, expect, it } from 'vitest';

import { buildTaskUpdatesFromSpeechResult } from './task-speech';
import type { Project, Task } from './types';

const noProjects = { projects: [] };

describe('buildTaskUpdatesFromSpeechResult', () => {
    it('maps a smart-parse result into task field updates and keeps an unknown spoken project as text', () => {
        const plan = buildTaskUpdatesFromSpeechResult(
            {
                title: 'Audio Note Apr 7',
                description: undefined,
                dueDate: undefined,
                startTime: undefined,
                tags: ['#home'],
                contexts: [],
                projectId: undefined,
            },
            {
                transcript: 'Call the electrician tomorrow at 3pm',
                title: 'Call electrician',
                description: 'Ask about the hallway light.',
                dueDate: '2026-04-08T15:00:00.000Z',
                tags: ['urgent'],
                contexts: ['@phone'],
                projectTitle: 'House',
            },
            {
                ai: {
                    speechToText: {
                        mode: 'smart_parse',
                        fieldStrategy: 'smart',
                    },
                },
            },
            noProjects,
        );

        expect(plan).toEqual({
            updates: {
                title: 'Call electrician',
                description: 'Ask about the hallway light.\n\n+House',
                dueDate: '2026-04-08T15:00:00.000Z',
                tags: ['#home', '#urgent'],
                contexts: ['@phone'],
            },
        });
    });

    it('uses transcript-only field strategy and keeps a spoken project as text when the task already has another project', () => {
        const plan = buildTaskUpdatesFromSpeechResult(
            {
                title: 'Existing title',
                description: 'Keep me',
                dueDate: undefined,
                startTime: undefined,
                tags: [],
                contexts: ['@work'],
                projectId: 'project-1',
            },
            {
                transcript: 'Draft the launch email and send it by Friday morning',
                projectTitle: 'Ignored',
                contexts: ['desk'],
            },
            {
                ai: {
                    speechToText: {
                        mode: 'transcribe_only',
                        fieldStrategy: 'description_only',
                    },
                },
            },
            noProjects,
        );

        expect(plan).toEqual({
            updates: {
                description: 'Draft the launch email and send it by Friday morning\n\n+Ignored',
                contexts: ['@work', '@desk'],
            },
        });
    });

    it('ignores bracket-only caption transcripts from local Whisper', () => {
        const plan = buildTaskUpdatesFromSpeechResult(
            {
                title: '',
                description: undefined,
                dueDate: undefined,
                startTime: undefined,
                tags: [],
                contexts: [],
                projectId: undefined,
            },
            {
                transcript: '[Unrecognized speech]',
            },
            {
                ai: {
                    speechToText: {
                        mode: 'transcribe_only',
                        fieldStrategy: 'smart',
                    },
                },
            },
            noProjects,
        );

        expect(plan).toEqual({
            updates: {},
        });
    });

    it('extracts text from structured local ASR transcript metadata', () => {
        const plan = buildTaskUpdatesFromSpeechResult(
            {
                title: 'Audio Note',
                description: undefined,
                dueDate: undefined,
                startTime: undefined,
                tags: [],
                contexts: [],
                projectId: undefined,
            },
            {
                transcript: JSON.stringify({
                    lang: '',
                    emotion: '',
                    event: '',
                    text: 'How I want to play basketball tomorrow. Money.',
                    timestamps: [0.64, 1.2],
                    durations: [0.24, 0.32],
                    tokens: ['H', 'ow'],
                    words: [],
                }),
            },
            {
                ai: {
                    speechToText: {
                        mode: 'smart_parse',
                        fieldStrategy: 'smart',
                    },
                },
            },
            noProjects,
        );

        expect(plan).toEqual({
            updates: {
                title: 'How I want to play basketball tomorrow. Money.',
            },
        });
    });

    it('keeps normal transcripts that contain bracketed text', () => {
        const plan = buildTaskUpdatesFromSpeechResult(
            {
                title: '',
                description: undefined,
                dueDate: undefined,
                startTime: undefined,
                tags: [],
                contexts: [],
                projectId: undefined,
            },
            {
                transcript: 'Buy [AAA] batteries',
            },
            {
                ai: {
                    speechToText: {
                        mode: 'transcribe_only',
                        fieldStrategy: 'smart',
                    },
                },
            },
            noProjects,
        );

        expect(plan.updates.title).toBe('Buy [AAA] batteries');
    });


    const speechPlan = (result: { dueDate?: string; startTime?: string }) => buildTaskUpdatesFromSpeechResult(
        {
            title: 'Audio Note',
            description: undefined,
            dueDate: undefined,
            startTime: undefined,
            tags: [],
            contexts: [],
            projectId: undefined,
        },
        { transcript: 'Something', title: 'Something', ...result },
        { ai: { speechToText: { mode: 'smart_parse', fieldStrategy: 'smart' } } },
        noProjects,
    );

    it('keeps a date-only due date date-only', () => {
        expect(speechPlan({ dueDate: '2026-04-08' }).updates.dueDate).toBe('2026-04-08');
    });

    it('keeps a date-only start time date-only', () => {
        expect(speechPlan({ startTime: '2026-04-08' }).updates.startTime).toBe('2026-04-08');
    });

    it('keeps an instant with a clock time as an instant', () => {
        expect(speechPlan({ dueDate: '2026-04-08T15:00:00.000Z' }).updates.dueDate)
            .toBe('2026-04-08T15:00:00.000Z');
    });

    it('ignores a due date it cannot read', () => {
        expect(speechPlan({ dueDate: 'not a date' }).updates.dueDate).toBeUndefined();
    });
});


describe('a spoken date on a task that is Someday only by the project default', () => {
    const updatesFor = (result: { dueDate?: string; startTime?: string }, status: Task['status'] = 'someday', somedayIsProjectDefault?: boolean) => (
        buildTaskUpdatesFromSpeechResult({ title: 'Audio Note', tags: [], contexts: [], status }, { transcript: 'Call', title: 'Call', ...result },
            {}, { projects: [], somedayIsProjectDefault }).updates
    );

    it.each(['dueDate', 'startTime'] as const)('makes the task a Next action for a spoken %s', (field) => {
        expect(updatesFor({ [field]: '2027-03-01' }, 'someday', true)).toMatchObject({ status: 'next', [field]: '2027-03-01' });
    });

    it('leaves the status alone when the result adds no date', () => {
        expect(updatesFor({}, 'someday', true)).not.toHaveProperty('status');
        expect(updatesFor({ dueDate: 'not a date' }, 'someday', true)).not.toHaveProperty('status');
    });

    it('leaves a status alone that the user changed while the transcription ran', () => {
        expect(updatesFor({ dueDate: '2027-03-01' }, 'waiting', true)).not.toHaveProperty('status');
    });

    it('leaves an existing Someday task alone that gets a recording in the editor', () => {
        expect(updatesFor({ dueDate: '2027-03-01' })).not.toHaveProperty('status');
    });
});


describe('a spoken project name', () => {
    const project = (fields: Partial<Project> & Pick<Project, 'id' | 'title'>): Project => ({
        color: '#123456', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...fields,
    } as Project);
    const house = project({ id: 'p-house', title: 'House' });
    const task = (fields: { description?: string; projectId?: string; areaId?: string } = {}) => ({
        title: 'Audio note', dueDate: undefined, startTime: undefined, tags: [], contexts: [], description: undefined, projectId: undefined, ...fields,
    });
    const smart = { ai: { speechToText: { mode: 'smart_parse' as const, fieldStrategy: 'smart' as const } } };
    const spoken = (projectTitle: string, extra: { description?: string } = {}) => ({ transcript: 'Paint the fence', title: 'Paint the fence', projectTitle, ...extra });

    it('joins an existing active project with that name, ignoring case and spaces', () => {
        expect(buildTaskUpdatesFromSpeechResult(task(), spoken('  house '), smart, { projects: [house] }).updates)
            .toEqual({ title: 'Paint the fence', projectId: 'p-house' });
    });

    it('creates no project for a name that matches nothing and keeps the words in the description', () => {
        const { updates } = buildTaskUpdatesFromSpeechResult(task({ description: 'Use the blue paint.' }), spoken('Garden'), smart, { projects: [house] });
        expect(updates.projectId).toBeUndefined();
        expect(updates.description).toBe('Use the blue paint.\n\n+Garden');
    });

    it('adds the words after a parsed description', () => {
        expect(buildTaskUpdatesFromSpeechResult(task(), spoken('Garden', { description: 'Two coats' }), smart, { projects: [] }).updates.description)
            .toBe('Two coats\n\n+Garden');
    });

    it('does not join an archived, completed or deleted project, or one in another area', () => {
        const projects = [
            project({ id: 'p-archived', title: 'Garden', status: 'archived' }),
            project({ id: 'p-done', title: 'Garden', status: 'completed' }),
            project({ id: 'p-deleted', title: 'Garden', deletedAt: '2026-02-01T00:00:00.000Z' }),
            project({ id: 'p-other-area', title: 'Garden', areaId: 'area-work' }),
        ];
        const { updates } = buildTaskUpdatesFromSpeechResult(task(), spoken('Garden'), smart, { projects });
        expect(updates.projectId).toBeUndefined();
        expect(updates.description).toBe('+Garden');
    });

    it('keeps the words as text when the capture kept its chosen destination', () => {
        const { updates } = buildTaskUpdatesFromSpeechResult(task({ areaId: 'area-home' }), spoken('House'), smart,
            { projects: [house], keepDestination: true });
        expect(updates.projectId).toBeUndefined();
        expect(updates.description).toBe('+House');
    });

    it('adds nothing when the task is already in the spoken project', () => {
        expect(buildTaskUpdatesFromSpeechResult(task({ projectId: 'p-house' }), spoken('House'), smart, { projects: [house] }).updates)
            .toEqual({ title: 'Paint the fence' });
    });

    it('adds the words only once when the same result is applied again', () => {
        const { updates } = buildTaskUpdatesFromSpeechResult(task({ description: 'Notes\n\n+Garden' }), spoken('Garden'), smart, { projects: [] });
        expect(updates.description).toBeUndefined();
    });

    it('still applies the other spoken fields', () => {
        const { updates } = buildTaskUpdatesFromSpeechResult(task(), { ...spoken('Garden'), dueDate: '2026-04-08', tags: ['outside'], contexts: ['home'] },
            smart, { projects: [] });
        expect(updates).toEqual({ title: 'Paint the fence', description: '+Garden', dueDate: '2026-04-08', tags: ['#outside'], contexts: ['@home'] });
    });
});
