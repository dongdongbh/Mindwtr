import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetForTests, useTaskStore, type Area, type Project } from '@mindwtr/core';

import { expectMenuArrowKeys } from '../../../test/menu-keyboard';
import { WeeklyReviewGuideModal } from './WeeklyReviewModal';

vi.mock('../../../contexts/language-context', () => ({
    useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}));

vi.mock('../../../lib/external-calendar-events', () => ({
    fetchExternalCalendarEvents: vi.fn(async () => ({ calendars: [], events: [], warnings: [] })),
    summarizeExternalCalendarWarnings: vi.fn(() => null),
}));

vi.mock('../../../lib/report-error', () => ({ reportError: vi.fn() }));

const now = '2026-02-01T00:00:00.000Z';
const storageKey = 'mindwtr:weeklyReview:currentStep';
const initialTaskState = useTaskStore.getState();

const project = (id: string, title: string, order: number): Project => ({
    id, title, order, status: 'active', color: '#3B82F6', tagIds: [], createdAt: now, updatedAt: now,
});
const areas: Area[] = [
    { id: 'home', name: 'Home', color: '#111111', order: 1, createdAt: now, updatedAt: now },
    { id: 'work', name: 'Work', color: '#222222', order: 0, createdAt: now, updatedAt: now },
];

const stored = (id: string) => useTaskStore.getState()._allProjects.find((item) => item.id === id)!;
const trigger = (title: string) => screen.getByRole('button', { name: `common.more: ${title}` });
const openMenu = (title: string) => {
    fireEvent.click(trigger(title));
    return screen.getByRole('menu');
};
const choose = (title: string, name: string) => fireEvent.click(within(openMenu(title)).getByRole('menuitem', { name }));

describe('project menu in the Projects step of Weekly Review (#1459)', () => {
    let updateProject: ReturnType<typeof vi.fn<typeof initialTaskState.updateProject>>;
    const onClose = vi.fn();

    beforeEach(() => {
        resetForTests();
        window.localStorage.clear();
        onClose.mockClear();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 6, 15, 10));
        updateProject = vi.fn(initialTaskState.updateProject);
        useTaskStore.setState(initialTaskState, true);
        useTaskStore.setState({
            _allTasks: [], _allSections: [], _allPeople: [], settings: {},
            _allProjects: [project('alpha', 'Alpha', 0), project('beta', 'Beta', 1)],
            _allAreas: areas,
            updateProject,
        });
        window.localStorage.setItem(storageKey, JSON.stringify({ step: 'projects', startedAt: new Date().toISOString() }));
        render(<WeeklyReviewGuideModal onClose={onClose} />);
    });

    afterEach(() => vi.useRealTimers());

    const expectProjectsStep = () => {
        expect(screen.getByRole('heading', { level: 1, name: 'review.projectsStep' })).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
    };

    it('moves through the menu with the arrow keys, and Escape closes only the menu', () => {
        const menu = openMenu('Alpha');
        expectMenuArrowKeys(menu);
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger('Alpha')).toHaveFocus();
        expectProjectsStep();
    });

    it('closes the menu on Tab and stays in the review', () => {
        openMenu('Alpha');
        fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger('Alpha')).toHaveFocus();
        expectProjectsStep();
    });

    it('renames the project in place and keeps the focus on its row', async () => {
        choose('Alpha', 'common.rename');
        const input = screen.getByRole('combobox', { name: 'common.rename' });
        expect(input).toHaveValue('Alpha');
        fireEvent.change(input, { target: { value: '   ' } });
        expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();
        fireEvent.change(input, { target: { value: '  Gamma ' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(trigger('Gamma')).toHaveFocus());
        expect(updateProject).toHaveBeenCalledExactlyOnceWith('alpha', { title: 'Gamma' });
        expect(screen.queryByRole('combobox', { name: 'common.rename' })).not.toBeInTheDocument();
        expectProjectsStep();
    });

    it('writes nothing when the name did not change', async () => {
        choose('Alpha', 'common.rename');
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(screen.queryByRole('combobox', { name: 'common.rename' })).not.toBeInTheDocument());
        expect(updateProject).not.toHaveBeenCalled();
    });

    it('keeps the typed name when the save fails, and a second try works', async () => {
        updateProject.mockRejectedValueOnce(new Error('disk'));
        choose('Alpha', 'common.rename');
        fireEvent.change(screen.getByRole('combobox', { name: 'common.rename' }), { target: { value: 'Gamma' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('persistence.failureMessage');
        expect(screen.getByRole('combobox', { name: 'common.rename' })).toHaveValue('Gamma');
        expect(stored('alpha').title).toBe('Alpha');

        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(stored('alpha').title).toBe('Gamma'));
    });

    it('says that the project is gone when sync removes it while the name is typed', async () => {
        choose('Alpha', 'common.rename');
        fireEvent.change(screen.getByRole('combobox', { name: 'common.rename' }), { target: { value: 'Gamma' } });
        act(() => useTaskStore.setState((state) => ({
            _allProjects: state._allProjects.map((item) => item.id === 'alpha' ? { ...item, deletedAt: now } : item),
        })));
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('projects.convertBlocked.missing-source');
        expect(updateProject).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'review.nextStepBtn' })).toHaveFocus());
    });

    it('moves a project to Someday with one choice, and the focus goes to the next row', async () => {
        choose('Alpha', 'review.aiAction.someday');
        await waitFor(() => expect(trigger('Beta')).toHaveFocus());
        expect(updateProject).toHaveBeenCalledExactlyOnceWith('alpha', { status: 'someday' });
        expect(screen.queryByRole('heading', { name: 'Alpha' })).not.toBeInTheDocument();
        expectProjectsStep();
    });

    it('stays in the Projects step when the last project moves to Someday, and offers Reactivate in the next step', async () => {
        choose('Beta', 'review.aiAction.someday');
        await waitFor(() => expect(trigger('Alpha')).toHaveFocus());
        choose('Alpha', 'review.aiAction.someday');
        await waitFor(() => expect(screen.getByRole('button', { name: 'review.nextStepBtn' })).toHaveFocus());
        expectProjectsStep();
        fireEvent.click(screen.getByRole('button', { name: 'review.nextStepBtn' }));
        expect(screen.getByRole('heading', { level: 1, name: 'review.somedayStep' })).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /projects.reactivate/ })).toHaveLength(2);
    });

    it('keeps the row and its focus when the move to Someday fails', async () => {
        updateProject.mockResolvedValueOnce({ success: false, error: 'disk' });
        choose('Alpha', 'review.aiAction.someday');
        const { reportError } = await import('../../../lib/report-error');
        await waitFor(() => expect(reportError).toHaveBeenCalledWith(
            'Failed to edit project during weekly review', expect.any(Error), { userMessage: 'persistence.failureMessage' },
        ));
        expect(trigger('Alpha')).toHaveFocus();
        expect(stored('alpha').status).toBe('active');
    });

    it('lists the areas in their order, marks the current one, and changes or clears it', async () => {
        const menu = openMenu('Alpha');
        const group = within(menu).getByRole('group', { name: 'projects.areaLabel' });
        const names = within(group).getAllByRole('menuitemradio').map((item) => item.textContent);
        expect(names).toEqual(['projects.noArea', 'Work', 'Home']);
        expect(within(group).getByRole('menuitemradio', { name: 'projects.noArea' })).toBeChecked();

        fireEvent.click(within(group).getByRole('menuitemradio', { name: 'Home' }));
        await waitFor(() => expect(stored('alpha').areaId).toBe('home'));
        expect(trigger('Alpha')).toHaveFocus();
        expect(within(openMenu('Alpha')).getByRole('menuitemradio', { name: 'Home' })).toBeChecked();

        fireEvent.click(screen.getByRole('menuitemradio', { name: 'projects.noArea' }));
        await waitFor(() => expect(stored('alpha').areaId).toBeUndefined());
        expect(updateProject).toHaveBeenCalledTimes(2);
        expectProjectsStep();
    });

    it('writes nothing when the current area is chosen again', () => {
        fireEvent.click(within(openMenu('Alpha')).getByRole('menuitemradio', { name: 'projects.noArea' }));
        expect(updateProject).not.toHaveBeenCalled();
    });
});
