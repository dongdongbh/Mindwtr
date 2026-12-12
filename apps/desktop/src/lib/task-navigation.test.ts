import { describe, expect, it } from 'vitest';
import type { Task } from '@mindwtr/core';

import { resolveTaskNavigationView } from './task-navigation';

const makeTask = (overrides: Partial<Task>): Task => ({
    id: 'task-1',
    title: 'Task',
    status: 'inbox',
    tags: [],
    contexts: [],
    createdAt: '2026-04-16T10:00:00.000Z',
    updatedAt: '2026-04-16T10:00:00.000Z',
    ...overrides,
});

describe('resolveTaskNavigationView', () => {
    const now = new Date('2026-04-16T10:00:00.000Z');

    it('keeps future-start inbox tasks in the inbox', () => {
        expect(resolveTaskNavigationView(makeTask({
            status: 'inbox',
            startTime: '2026-04-20',
        }), now)).toBe('inbox');
    });

    it('routes future-start next actions to review because next hides deferred actions', () => {
        expect(resolveTaskNavigationView(makeTask({
            status: 'next',
            startTime: '2026-04-20',
        }), now)).toBe('review');
    });

    describe('available next actions (#1668)', () => {
        const nextTask = makeTask({ status: 'next' });
        const defaultSidebar = { hiddenSidebarViews: [], shownOptInSidebarViews: [] };

        it('opens Focus while the Next Actions sidebar row is not shown', () => {
            expect(resolveTaskNavigationView(nextTask, now, defaultSidebar)).toBe('agenda');
        });

        it('reads the sidebar rows from the ui store by default', () => {
            expect(resolveTaskNavigationView(nextTask, now)).toBe('agenda');
        });

        it('opens the Next Actions list when the user shows its sidebar row', () => {
            expect(resolveTaskNavigationView(nextTask, now, {
                hiddenSidebarViews: [],
                shownOptInSidebarViews: ['next'],
            })).toBe('next');
        });

        it('keeps the Next Actions list when the user hid Focus', () => {
            expect(resolveTaskNavigationView(nextTask, now, {
                hiddenSidebarViews: ['agenda'],
                shownOptInSidebarViews: [],
            })).toBe('next');
        });

        it('still routes deferred next actions to review', () => {
            expect(resolveTaskNavigationView(makeTask({
                status: 'next',
                startTime: '2026-04-20',
            }), now, defaultSidebar)).toBe('review');
        });
    });
});
