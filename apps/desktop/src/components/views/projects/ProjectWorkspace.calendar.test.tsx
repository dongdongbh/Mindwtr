import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStorageAdapter, resetForTests, setStorageAdapter, useTaskStore, type AppData, type Project } from '@mindwtr/core';

import { KeybindingProvider } from '../../../contexts/keybinding-context';
import { LanguageProvider } from '../../../contexts/language-context';
import { fetchExternalCalendarEvents } from '../../../lib/external-calendar-events';
import { getSystemCalendarPermissionStatus } from '../../../lib/system-calendar';
import { useUiStore } from '../../../store/ui-store';
import { ProjectsView } from '../ProjectsView';

vi.mock('../../../lib/external-calendar-events', () => ({ fetchExternalCalendarEvents: vi.fn() }));
vi.mock('../../../lib/system-calendar', async () => ({
    ...await vi.importActual<typeof import('../../../lib/system-calendar')>('../../../lib/system-calendar'),
    getSystemCalendarPermissionStatus: vi.fn(),
}));

const at = '2026-12-01T10:00:00.000Z';
let opened = 0;
const initialStorage = getStorageAdapter();
const feed = { id: 'feed', name: 'Work', url: 'https://example.invalid/a.ics', enabled: true };
const reference = { sourceId: 'feed', uid: 'uid', sourceName: 'Work', title: 'Kick-off', start: '2036-01-01', end: '2036-01-02', allDay: true };

async function open(change: Partial<Project> = {}, calendars = [feed]) {
    opened += 1;
    const updatedAt = new Date(Date.parse(at) + opened * 60_000).toISOString();
    const data: AppData = {
        tasks: [], sections: [], areas: [], people: [], settings: { externalCalendars: calendars },
        projects: [{ id: 'project-1', title: 'Launch', status: 'active', color: '#94a3b8', order: 0, tagIds: [], createdAt: at, updatedAt, rev: opened, ...change }],
    };
    setStorageAdapter({ getData: async () => data, saveData: async () => undefined });
    await useTaskStore.getState().fetchData({ throwOnError: true });
    useUiStore.getState().setProjectView({ selectedProjectId: 'project-1' });
    render(<LanguageProvider><KeybindingProvider currentView="projects" onNavigate={() => undefined}><ProjectsView /></KeybindingProvider></LanguageProvider>);
    await act(async () => undefined);
}

const openMenu = () => {
    fireEvent.click(screen.getByRole('button', { name: 'More options: Launch' }));
    return within(screen.getByRole('menu'));
};

describe('Link calendar event in the project menu (#1550)', () => {
    beforeEach(() => {
        vi.mocked(getSystemCalendarPermissionStatus).mockResolvedValue('unsupported');
        vi.mocked(fetchExternalCalendarEvents).mockResolvedValue({ calendars: [], events: [], warnings: [] });
    });

    afterEach(() => {
        useUiStore.getState().setProjectView({ selectedProjectId: null });
        setStorageAdapter(initialStorage);
        resetForTests();
    });

    it('opens Details with the event list open and the focus in its search field', async () => {
        await open();
        fireEvent.click(openMenu().getByRole('menuitem', { name: 'Link calendar event' }));
        const section = await screen.findByTestId('project-calendar-reference');
        await waitFor(() => expect(within(section).getByRole('searchbox')).toHaveFocus());
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('keeps a list that is open already, and does not open it again with the next visit to Details', async () => {
        await open();
        fireEvent.click(openMenu().getByRole('menuitem', { name: 'Link calendar event' }));
        const section = await screen.findByTestId('project-calendar-reference');
        fireEvent.click(openMenu().getByRole('menuitem', { name: 'Link calendar event' }));
        await waitFor(() => expect(within(section).getByRole('searchbox')).toHaveFocus());
        const details = screen.getByRole('button', { name: /Details/ });
        fireEvent.click(details);
        expect(screen.queryByTestId('project-calendar-reference')).toBeNull();
        fireEvent.click(details);
        expect(within(screen.getByTestId('project-calendar-reference')).queryByRole('searchbox')).toBeNull();
    });

    it('says Replace when an event is linked', async () => {
        await open({ calendarReference: reference });
        expect(openMenu().getByRole('menuitem', { name: 'Replace linked event' })).toBeInTheDocument();
    });

    it('is there with only the calendars of this computer', async () => {
        vi.mocked(getSystemCalendarPermissionStatus).mockResolvedValue('granted');
        await open({}, []);
        expect(openMenu().getByRole('menuitem', { name: 'Link calendar event' })).toBeInTheDocument();
    });

    it.each([
        ['no calendar is set up', {}, []],
        ['every subscription is off', {}, [{ ...feed, enabled: false }]],
        ['the project is archived', { status: 'archived' as const }, [feed]],
    ])('is not there when %s', async (_name, change, calendars) => {
        await open(change, calendars);
        expect(openMenu().queryByRole('menuitem', { name: /calendar event|linked event/ })).toBeNull();
    });
});
