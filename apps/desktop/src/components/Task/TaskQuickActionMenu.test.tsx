import type { ReactElement } from 'react';
import { act, fireEvent, render as renderWithoutLanguage, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ComponentProps } from 'react';
import { flushSync } from 'react-dom';
import type { Task } from '@mindwtr/core';
import { useUiStore } from '../../store/ui-store';
import { reportError } from '../../lib/report-error';
import { logInfo } from '../../lib/app-log';
import { TaskQuickActionMenu } from './TaskQuickActionMenu';
import { LanguageProvider } from '../../contexts/language-context';

const render = (element: ReactElement) => renderWithoutLanguage(element, { wrapper: LanguageProvider });

vi.mock('../../lib/report-error', () => ({
    reportError: vi.fn(),
}));
vi.mock('../../lib/app-log', () => ({
    logInfo: vi.fn().mockResolvedValue(undefined),
    logWarn: vi.fn().mockResolvedValue(undefined),
}));

const now = '2026-02-01T00:00:00.000Z';

const task: Task = {
    id: 'task-1',
    title: 'Task',
    status: 'next',
    contexts: [],
    tags: [],
    createdAt: now,
    updatedAt: now,
};

const t = (key: string) => ({
    'areas.new': 'New area',
    'areas.manage': 'Areas',
    'areas.create': 'Create area',
    'areas.search': 'Search areas',
    'calendar.nextMonth': 'Next month',
    'calendar.prevMonth': 'Previous month',
    'common.cancel': 'Cancel',
    'common.clear': 'Clear',
    'common.delete': 'Delete',
    'common.noMatches': 'No matches',
    'common.none': 'None',
    'common.search': 'Search',
    'common.save': 'Save',
    'nav.calendar': 'Calendar',
    'projects.duplicate': 'Duplicate',
    'projects.new': 'New project',
    'projects.title': 'Projects',
    'projects.create': 'Create project',
    'projects.search': 'Search projects',
    'review.markReviewed': 'Mark reviewed',
    'task.convertToReference': 'Convert to Reference',
    'task.convertToSection': 'Convert to Section',
    'task.createProjectFromTask': 'Create project from task',
    'task.aria.dueTime': 'Due time',
    'task.aria.reviewTime': 'Review time',
    'task.aria.startTime': 'Start time',
    'task.copyMenu': 'Copy…',
    'task.destination': 'Destination',
    'task.moveTo': 'Move to…',
    'taskEdit.areaLabel': 'Area',
    'priority.low': 'Low',
    'priority.medium': 'Medium',
    'priority.high': 'High',
    'priority.urgent': 'Urgent',
    'taskEdit.contextsLabel': 'Contexts',
    'taskEdit.dueDateLabel': 'Due Date',
    'taskEdit.priorityLabel': 'Priority',
    'taskEdit.moreOptions': 'More options',
    'taskEdit.noAreaOption': 'No Area',
    'taskEdit.noProjectOption': 'No Project',
    'taskEdit.projectLabel': 'Project',
    'taskEdit.reviewDateLabel': 'Review Date',
    'taskEdit.startDateLabel': 'Start Date',
    'taskEdit.sectionLabel': 'Section',
    'taskEdit.noSectionOption': 'No Section',
    'sections.search': 'Search sections',
    'waiting.moveToNext': 'Move to Next',
}[key] ?? key);

const createMenuProps = (overrides: Partial<ComponentProps<typeof TaskQuickActionMenu>> = {}): ComponentProps<typeof TaskQuickActionMenu> => ({
    task,
    x: 16,
    y: 16,
    t,
    dateFormatSetting: 'system',
    nativeDateInputLocale: 'en-US',
    contextOptions: [],
    areas: [],
    projects: [],
    readOnly: false,
    prioritiesEnabled: true,
    onClose: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onStatusChange: vi.fn(),
    onCreateArea: vi.fn(async () => null),
    onCreateProject: vi.fn(async () => null),
    onUpdateTask: vi.fn(async () => ({ success: true })),
    ...overrides,
});

const renderMenu = (overrides: Partial<ComponentProps<typeof TaskQuickActionMenu>> = {}) => {
    const props = createMenuProps(overrides);
    render(<TaskQuickActionMenu {...props} />);
    return props;
};

const renderClosableMenu = (overrides: Partial<ComponentProps<typeof TaskQuickActionMenu>> = {}) => {
    const props = createMenuProps(overrides);
    function Harness() {
        const [open, setOpen] = useState(true);
        return open ? (
            <TaskQuickActionMenu
                {...props}
                onClose={(options) => {
                    props.onClose(options);
                    setOpen(false);
                }}
            />
        ) : null;
    }
    render(<Harness />);
    return props;
};

const openDatePanel = (name: 'Start Date…' | 'Due Date…' | 'Review Date…') => {
    fireEvent.click(screen.getByRole('menuitem', { name }));
};

const openCopyMenu = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy…' }));
    return screen.getByRole('menu', { name: 'Copy…' });
};

const openDestinationPanel = () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    return screen.getByRole('dialog', { name: 'Destination' });
};

describe('TaskQuickActionMenu', () => {
    describe('mouse hover panels', () => {
        afterEach(() => vi.useRealTimers());

        it.each([
            ['Start Date…', 'Start Date'],
            ['Due Date…', 'Due Date'],
            ['Review Date…', 'Review Date'],
            ['Move to…', 'Destination'],
            ['Contexts…', 'Contexts'],
            ['Priority…', 'Priority'],
            ['Copy…', 'Copy…'],
        ])('opens %s after a delay without moving focus or saving', (label, panelLabel) => {
            vi.useFakeTimers();
            const props = renderMenu();
            const menu = screen.getByRole('menu', { name: 'More options' });
            const trigger = screen.getByRole('menuitem', { name: label });
            fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(249));
            expect(screen.queryByRole('dialog', { name: panelLabel })).not.toBeInTheDocument();
            act(() => vi.advanceTimersByTime(1));
            expect(screen.getByRole('dialog', { name: panelLabel })).toBeVisible();
            expect(document.activeElement).toBe(menu);
            fireEvent.pointerLeave(trigger, { pointerType: 'mouse' });
            fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.getByRole('dialog', { name: panelLabel })).toBeVisible();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it('cancels pending hover on leave, keyboard input, and unmount', () => {
            vi.useFakeTimers();
            const props = createMenuProps();
            const { unmount } = render(<TaskQuickActionMenu {...props} />);
            const startDate = screen.getByRole('menuitem', { name: 'Start Date…' });
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            fireEvent.pointerLeave(startDate, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            fireEvent.keyDown(window, { key: 'ArrowDown' });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            unmount();
            expect(vi.getTimerCount()).toBe(0);
            act(() => vi.advanceTimersByTime(250));
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it('keeps a panel open across the gap and cancels neighboring hover on entry', () => {
            vi.useFakeTimers();
            renderMenu();
            const copy = screen.getByRole('menuitem', { name: 'Copy…' });
            fireEvent.pointerEnter(copy, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            fireEvent.pointerLeave(copy, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(300));
            const panel = screen.getByRole('dialog', { name: 'Copy…' });
            fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Move to…' }), { pointerType: 'mouse' });
            fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(panel).toBeVisible();
            expect(screen.queryByRole('dialog', { name: 'Destination' })).not.toBeInTheDocument();
        });

        it('cancels stale hover when the task changes and opens the latest destination on retry', () => {
            vi.useFakeTimers();
            const props = createMenuProps({
                task: { ...task, areaId: 'work' },
                areas: ['work', 'home'].map((id, order) => ({ id, name: id, color: '#000000', order, createdAt: now, updatedAt: now })),
            });
            const { rerender } = render(<TaskQuickActionMenu {...props} />);
            const move = screen.getByRole('menuitem', { name: 'Move to…' });
            fireEvent.pointerEnter(move, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(100));
            rerender(<TaskQuickActionMenu {...props} task={{ ...props.task, areaId: 'home' }} />);
            act(() => vi.advanceTimersByTime(250));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            fireEvent.pointerLeave(move, { pointerType: 'mouse' });
            fireEvent.pointerEnter(move, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            const panel = screen.getByRole('dialog', { name: 'Destination' });
            expect(within(panel).getByRole('button', { name: 'Destination' })).toHaveTextContent('home');
            expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it.each([{ readOnly: true }, { prioritiesEnabled: false }])('cancels hover when its trigger becomes unavailable: %j', (changes) => {
            vi.useFakeTimers();
            const props = createMenuProps();
            const { rerender } = render(<TaskQuickActionMenu {...props} />);
            fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Priority…' }), { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(100));
            rerender(<TaskQuickActionMenu {...props} {...changes} />);
            act(() => vi.advanceTimersByTime(250));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it.each(['touch', 'pen'])('ignores %s hover while retaining deliberate activation', (pointerType) => {
            vi.useFakeTimers();
            renderMenu();
            const copy = screen.getByRole('menuitem', { name: 'Copy…' });
            fireEvent.pointerEnter(copy, { pointerType });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            fireEvent.click(copy);
            expect(screen.getByRole('dialog', { name: 'Copy…' })).toBeVisible();
        });

        it.each(['Start Date', 'Due Date', 'Review Date'])('opens the %s inline calendar beside the menu on hover', (label) => {
            vi.useFakeTimers();
            const props = renderMenu();
            const menu = screen.getByRole('menu', { name: 'More options' });
            const row = screen.getByRole('menuitem', { name: `${label}…` });
            fireEvent.pointerEnter(row, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(row).toHaveAttribute('aria-expanded', 'true');
            const dialog = screen.getByRole('dialog', { name: label });
            expect(dialog).toBeVisible();
            expect(within(dialog).getByRole('group', { name: `${label} Calendar` })).toBeVisible();
            expect(screen.queryByRole('dialog', { name: `${label} Calendar` })).not.toBeInTheDocument();
            expect(document.activeElement).toBe(menu);
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it('switches date editors on hover until a date draft changes', () => {
            vi.useFakeTimers();
            renderMenu();
            const hover = (name: string) => {
                fireEvent.pointerEnter(screen.getByRole('menuitem', { name }), { pointerType: 'mouse' });
                act(() => vi.advanceTimersByTime(250));
            };
            hover('Start Date…');
            hover('Due Date…');
            expect(screen.queryByRole('dialog', { name: 'Start Date' })).not.toBeInTheDocument();
            const dialog = screen.getByRole('dialog', { name: 'Due Date' });
            const calendar = within(dialog).getByRole('group', { name: 'Due Date Calendar' });
            fireEvent.click(within(calendar).getByRole('button', { name: 'Tomorrow' }));
            hover('Review Date…');
            expect(screen.getByRole('dialog', { name: 'Due Date' })).toBeVisible();
            expect(screen.queryByRole('dialog', { name: 'Review Date' })).not.toBeInTheDocument();
        });

        it.each([
            ['Copy…', 'Copy…', 'Copy title'],
            ['Contexts…', 'Contexts', 'task.aria.contexts'],
        ])('keeps a hovered %s panel open when its row is then clicked', (label, panelLabel, focusTarget) => {
            vi.useFakeTimers();
            renderMenu();
            const row = screen.getByRole('menuitem', { name: label });
            fireEvent.pointerEnter(row, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            fireEvent.click(row);
            const panel = screen.getByRole('dialog', { name: panelLabel });
            expect(panel).toBeVisible();
            expect(document.activeElement).toBe(within(panel).getByRole(
                label === 'Copy…' ? 'menuitem' : 'textbox',
                { name: focusTarget },
            ));
            fireEvent.click(row);
            expect(screen.queryByRole('dialog', { name: panelLabel })).not.toBeInTheDocument();
        });

        it('keeps a hovered date editor open and focuses its input when the row is clicked', () => {
            vi.useFakeTimers();
            renderMenu();
            const row = screen.getByRole('menuitem', { name: 'Due Date…' });
            fireEvent.pointerEnter(row, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            fireEvent.click(row);
            const dialog = screen.getByRole('dialog', { name: 'Due Date' });
            expect(within(dialog).getByRole('group', { name: 'Due Date Calendar' })).toBeVisible();
            expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'Due Date' }));
        });

        it('lets ArrowRight enter a hovered Copy submenu', () => {
            vi.useFakeTimers();
            renderMenu();
            const copy = screen.getByRole('menuitem', { name: 'Copy…' });
            copy.focus();
            fireEvent.pointerEnter(copy, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(document.activeElement).toBe(copy);
            fireEvent.keyDown(copy, { key: 'ArrowRight' });
            expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Copy title' }));
        });

        it('preserves dirty date and context drafts when hovering other panels', () => {
            vi.useFakeTimers();
            const props = renderMenu();
            openDatePanel('Due Date…');
            const dateInput = screen.getByRole('textbox', { name: 'Due Date' });
            fireEvent.change(dateInput, { target: { value: '04/19/2026' } });
            const move = screen.getByRole('menuitem', { name: 'Move to…' });
            move.focus();
            fireEvent.pointerEnter(move, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(dateInput).toHaveValue('04/19/2026');
            fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
            const contexts = screen.getByRole('textbox', { name: 'task.aria.contexts' });
            fireEvent.change(contexts, { target: { value: '@garden' } });
            move.focus();
            fireEvent.pointerEnter(move, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(contexts).toHaveValue('@garden');
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it('keeps a focused editor open even before its draft changes', () => {
            vi.useFakeTimers();
            renderMenu();
            fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
            const input = screen.getByRole('textbox', { name: 'task.aria.contexts' });
            expect(document.activeElement).toBe(input);
            fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Priority…' }), { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(input).toBeVisible();
            expect(document.activeElement).toBe(input);
        });

        it('preserves destination search focus and an unsaved destination', () => {
            vi.useFakeTimers();
            const props = renderMenu({ areas: [{ id: 'work', name: 'Work', color: '#000000', order: 0, createdAt: now, updatedAt: now }] });
            const panel = openDestinationPanel();
            fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
            const search = screen.getByPlaceholderText('Search');
            expect(document.activeElement).toBe(search);
            const startDate = screen.getByRole('menuitem', { name: 'Start Date…' });
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(panel).toBeVisible();
            expect(document.activeElement).toBe(search);
            fireEvent.click(screen.getByRole('option', { name: 'Work' }));
            act(() => startDate.focus());
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(within(panel).getByRole('button', { name: 'Destination' })).toHaveTextContent('Work');
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        });

        it('does not switch panels during a pending save', async () => {
            vi.useFakeTimers();
            let finishSave!: (value: { success: true }) => void;
            const props = renderMenu({ onUpdateTask: vi.fn(() => new Promise<{ success: true }>((resolve) => { finishSave = resolve; })) });
            fireEvent.click(screen.getByRole('menuitem', { name: 'Priority…' }));
            fireEvent.click(screen.getByRole('button', { name: 'High' }));
            const startDate = screen.getByRole('menuitem', { name: 'Start Date…' });
            act(() => startDate.focus());
            fireEvent.pointerEnter(startDate, { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.getByRole('dialog', { name: 'Priority' })).toBeVisible();
            expect(props.onUpdateTask).toHaveBeenCalledTimes(1);
            expect(props.onClose).not.toHaveBeenCalled();
            await act(async () => finishSave({ success: true }));
        });
    });

    it.each(['Start Date', 'Due Date', 'Review Date'])('opens the %s inline calendar on deliberate entry without saving', (label) => {
        const props = renderMenu();
        openDatePanel(`${label}…` as 'Start Date…' | 'Due Date…' | 'Review Date…');
        const dialog = screen.getByRole('dialog', { name: label });
        expect(within(dialog).getByRole('group', { name: `${label} Calendar` })).toBeVisible();
        expect(screen.queryByRole('dialog', { name: `${label} Calendar` })).not.toBeInTheDocument();
        expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: label }));
        expect(props.onUpdateTask).not.toHaveBeenCalled();
    });

    it.each([
        ['Copy task details', 1, 'pointer'],
        ['Copy task details', 0, 'keyboard-or-assistive'],
        ['Copy title', 1, 'pointer'],
        ['Copy title', 0, 'keyboard-or-assistive'],
        ['Copy Mindwtr link', 1, 'pointer'],
        ['Copy Mindwtr link', 0, 'keyboard-or-assistive'],
        ['Copy task ID', 1, 'pointer'],
        ['Copy task ID', 0, 'keyboard-or-assistive'],
    ])('records the native click metadata for %s (detail=%s)', async (label, detail, inputKind) => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        vi.mocked(logInfo).mockClear();
        try {
            const props = renderMenu();
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: label }), { detail });
            expect(writeText).toHaveBeenCalledOnce();
            expect(props.onClose).toHaveBeenCalledOnce();
            await waitFor(() => expect(logInfo).toHaveBeenCalledExactlyOnceWith('Task clipboard write completed', {
                scope: 'clipboard', extra: expect.objectContaining({
                    releaseCheck: 'v1.3.7/task-copy-input', source: 'menu', inputKind,

                    inputTrusted: false,
                }),
            }));
        } finally { vi.unstubAllGlobals(); }
    });

    it('surfaces clipboard failure from Copy title without a success toast', async () => {
        const writeText = vi.fn().mockRejectedValue(new Error('Clipboard unavailable'));
        const showToast = vi.fn();
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const previousToast = useUiStore.getState().showToast;
        useUiStore.setState({ showToast });
        try {
            renderMenu();
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: 'Copy title' }));
            await waitFor(() => expect(showToast).toHaveBeenCalledExactlyOnceWith('Could not copy task', 'error'));
        } finally {
            vi.unstubAllGlobals();
            useUiStore.setState({ showToast: previousToast });
        }
    });

    it('copies the original description including Markdown and whitespace from a read-only task', () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        try {
            const description = '  # Notes\n\n- **Follow up**  \n';
            const props = renderMenu({ readOnly: true, task: { ...task, description } });
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: 'Copy description' }));
            expect(writeText).toHaveBeenCalledExactlyOnceWith(description);
            expect(props.onClose).toHaveBeenCalledOnce();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
    });

    it.each([undefined, '', '  \n'])('omits Copy description for a blank body (%j)', (description) => {
        renderMenu({ task: { ...task, description } });
        const copyMenu = openCopyMenu();
        expect(within(copyMenu).queryByRole('menuitem', { name: 'Copy description' })).toBeNull();
    });

    it.each([false, true])('copies only the title from the menu, including read-only=%s', async (readOnly) => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        const showToast = vi.fn();
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const previousToast = useUiStore.getState().showToast;
        useUiStore.setState({ showToast });
        try {
            const props = renderMenu({ readOnly, task: { ...task, description: 'Do not copy this' } });
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: 'Copy title' }));
            expect(writeText).toHaveBeenCalledExactlyOnceWith('Task');
            expect(props.onClose).toHaveBeenCalledOnce();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
            await waitFor(() => expect(showToast).toHaveBeenCalledExactlyOnceWith('Title copied', 'success'));
        } finally {
            vi.unstubAllGlobals();
            useUiStore.setState({ showToast: previousToast });
        }
    });

    it.each([
        ['Copy Mindwtr link', 'mindwtr://open?task=task%20%2F%3F%26%23'],
        ['Copy task ID', 'task /?&#'],
    ])('copies %s without changing the task or closing an editor', async (label, expected) => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        try {
            const linkedTask = { ...task, id: 'task /?&#', description: 'Private description' };
            const before = JSON.stringify(linkedTask);
            const props = renderMenu({ task: linkedTask, readOnly: true });
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: label }));
            expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
            expect(props.onClose).toHaveBeenCalledOnce();
            expect(props.onUpdateTask).not.toHaveBeenCalled();
            expect(props.onStatusChange).not.toHaveBeenCalled();
            expect(props.onDuplicate).not.toHaveBeenCalled();
            expect(JSON.stringify(linkedTask)).toBe(before);
        } finally { vi.unstubAllGlobals(); }
    });

    it.each(['Copy Mindwtr link', 'Copy task ID'])('shows clipboard failure for %s', async (label) => {
        const writeText = vi.fn().mockRejectedValue(new Error('Clipboard unavailable'));
        const showToast = vi.fn();
        const previousToast = useUiStore.getState().showToast;
        useUiStore.setState({ showToast });
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        try {
            const props = renderMenu();
            const copyMenu = openCopyMenu();
            fireEvent.click(within(copyMenu).getByRole('menuitem', { name: label }));
            await waitFor(() => expect(showToast).toHaveBeenCalledExactlyOnceWith('Could not copy task', 'error'));
            expect(props.onUpdateTask).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            useUiStore.setState({ showToast: previousToast });
        }
    });

    it.each([
        ['garden', ['@garden']],
        ['garden, @garden, @@garden, #garden', ['@garden']],
        [' @, #, , home office, @工作/電話 ', ['@home office', '@工作/電話']],
    ])('saves canonical contexts for typed input %s (#1189)', async (input, expected) => {
        const props = renderMenu();
        fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'task.aria.contexts' }), { target: { value: input } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(props.onUpdateTask).toHaveBeenCalledExactlyOnceWith({ contexts: expected }, props.task));
    });

    it.each(['pointer', 'keyboard'] as const)(
        'keeps the quick menu open when selecting a suggested context with the %s (#1267)',
        async (selectionMethod) => {
            const props = renderClosableMenu({ contextSuggestions: ['@garden'] });
            fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
            const input = screen.getByRole('textbox', { name: 'task.aria.contexts' });
            fireEvent.focus(input);
            fireEvent.change(input, { target: { value: 'gard' } });

            if (selectionMethod === 'pointer') {


                document.addEventListener('mousedown', () => flushSync(() => undefined), { once: true });
                fireEvent.mouseDown(screen.getByRole('option', { name: '@garden' }));
                fireEvent.mouseUp(window);
                fireEvent.click(window);
            } else {
                fireEvent.keyDown(input, { key: 'Enter' });
            }

            expect(screen.getByRole('menu')).toBeInTheDocument();
            expect(input).toHaveValue('@garden');
            fireEvent.click(screen.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(props.onUpdateTask).toHaveBeenCalledExactlyOnceWith({ contexts: ['@garden'] }, props.task));
        },
    );

    it('allows explicitly saving a legacy bare context without changing other task fields (#1189)', async () => {
        const props = renderMenu({ task: { ...task, contexts: ['garden', '@garden'], tags: ['#keep'] } });
        fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
        const save = screen.getByRole('button', { name: 'Save' });
        expect(save).toBeEnabled();
        fireEvent.click(save);
        await waitFor(() => expect(props.onUpdateTask).toHaveBeenCalledExactlyOnceWith({ contexts: ['@garden'] }, props.task));
    });

    it('does not write canonical contexts merely by opening or cancelling the menu (#1189)', () => {
        const props = renderMenu({ task: { ...task, contexts: ['garden'] } });
        fireEvent.click(screen.getByRole('menuitem', { name: 'Contexts…' }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(props.onUpdateTask).not.toHaveBeenCalled();
    });

    it('reopens a completed task from its read-only menu using the keyboard', async () => {
        const user = userEvent.setup();
        const props = renderClosableMenu({ task: { ...task, status: 'done' }, readOnly: true });

        expect(screen.getAllByRole('menuitem').map((item) => item.textContent))
            .toEqual(['Copy…', 'Duplicate', 'Move to Next', 'Delete']);
        await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');

        expect(props.onStatusChange).toHaveBeenCalledExactlyOnceWith('next');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it.each(['next', 'archived'] as const)('does not offer completed-task reopening for %s tasks', (status) => {
        renderMenu({ task: { ...task, status }, readOnly: status === 'archived' });
        expect(screen.queryByRole('menuitem', { name: 'Move to Next' })).not.toBeInTheDocument();
    });

    it('Add to checklist lists open tasks, ones with a checklist first, searches by title, and picks one (#1467)', () => {
        const onSelect = vi.fn();
        const make = (id: string, patch: Partial<Task> = {}): Task => ({ ...task, id, title: id, ...patch });
        const props = renderMenu({
            task: make('capture', { status: 'inbox', title: 'Eggs' }),
            checklistMove: { onSelect, tasks: [
                make('capture', { status: 'inbox', title: 'Eggs' }),
                make('plain', { title: 'Plain task' }),
                make('closed', { title: 'Closed list', status: 'done', checklist: [{ id: 'c0', title: 'x', isCompleted: false }] }),
                make('groceries', { title: 'Groceries', checklist: [{ id: 'c1', title: 'Milk', isCompleted: true }, { id: 'c2', title: 'Bread', isCompleted: false }] }),
            ] },
        });
        fireEvent.click(screen.getByRole('menuitem', { name: 'Add to checklist…' }));
        const panel = screen.getByRole('dialog', { name: 'Add to checklist…' });
        expect(within(panel).getAllByRole('option').map((option) => option.textContent)).toEqual(['Groceries1/2', 'Plain task']);
        fireEvent.change(within(panel).getByRole('textbox', { name: 'Search' }), { target: { value: 'plain' } });
        expect(within(panel).getAllByRole('option').map((option) => option.textContent)).toEqual(['Plain task']);
        fireEvent.keyDown(within(panel).getByRole('textbox', { name: 'Search' }), { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledWith('plain');
        expect(props.onClose).toHaveBeenCalled();
    });

    it('leaves checklist search focus and Escape to the IME', () => {
        const props = renderMenu({
            checklistMove: { onSelect: vi.fn(), tasks: [task, { ...task, id: 'other', title: 'Other' }] },
        });
        fireEvent.click(screen.getByRole('menuitem', { name: 'Add to checklist…' }));
        const panel = screen.getByRole('dialog', { name: 'Add to checklist…' });
        const input = within(panel).getByRole('textbox', { name: 'Search' });
        input.focus();

        fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true });
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 });
        expect(panel).toBeInTheDocument();
        expect(props.onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(input, { key: 'Escape' });
        expect(panel).not.toBeInTheDocument();
    });

    it('has no Add to checklist entry without a checklist move (#1467)', () => {
        renderMenu();
        expect(screen.queryByRole('menuitem', { name: 'Add to checklist…' })).toBeNull();
    });

    it('opens one panel at a time and exposes dialog state without pressed state', () => {
        renderMenu();

        expect(screen.getByRole('menu', { name: /more options/i })).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Dates…' })).not.toBeInTheDocument();
        const startButton = screen.getByRole('menuitem', { name: 'Start Date…' });
        expect(startButton).toHaveAttribute('aria-haspopup', 'dialog');
        expect(startButton).toHaveAttribute('aria-expanded', 'false');
        expect(startButton).not.toHaveAttribute('aria-pressed');
        expect(startButton).toHaveClass('focus-visible:ring-2');

        openDatePanel('Start Date…');

        expect(startButton).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('dialog', { name: /^start date$/i })).toBeInTheDocument();

        openDatePanel('Due Date…');
        expect(screen.queryByRole('dialog', { name: /^start date$/i })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: /^due date$/i })).toBeInTheDocument();

        openDatePanel('Review Date…');
        expect(screen.queryByRole('dialog', { name: /^due date$/i })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: /^review date$/i })).toBeInTheDocument();
    });

    it('closes a date editor on a second click of its menu item', () => {
        renderMenu();
        const startButton = screen.getByRole('menuitem', { name: 'Start Date…' });
        fireEvent.click(startButton);
        expect(screen.getByRole('dialog', { name: 'Start Date' })).toBeVisible();
        fireEvent.click(startButton);
        expect(screen.queryByRole('dialog', { name: 'Start Date' })).not.toBeInTheDocument();
    });

    it('positions submenus beside the parent menu without overlapping it on either side (#1661)', () => {
        const originalInnerWidth = window.innerWidth;
        const originalInnerHeight = window.innerHeight;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 });
        const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.getAttribute('role') === 'menu' && this.getAttribute('aria-label') === 'More options') {
                const left = Number.parseFloat(this.style.left) || 0;
                const top = Number.parseFloat(this.style.top) || 0;
                return { left, top, right: left + 224, bottom: top + 360, width: 224, height: 360, x: left, y: top, toJSON: () => ({}) } as DOMRect;
            }
            if (this.getAttribute('role') === 'menuitem') {
                const menu = this.closest<HTMLElement>('[role="menu"]');
                const left = (Number.parseFloat(menu?.style.left ?? '0') || 0) + 4;
                const top = (Number.parseFloat(menu?.style.top ?? '0') || 0) + 80;
                return { left, top, right: left + 216, bottom: top + 36, width: 216, height: 36, x: left, y: top, toJSON: () => ({}) } as DOMRect;
            }
            if (this.getAttribute('role') === 'dialog') {
                return { left: 0, top: 0, right: 444, bottom: 400, width: 444, height: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
            }
            return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
        });
        try {
            const { unmount } = render(<TaskQuickActionMenu {...createMenuProps({ x: 16, y: 16 })} />);
            openDatePanel('Due Date…');
            const rightDialog = screen.getByRole('dialog', { name: 'Due Date' });
            expect(Number.parseFloat(rightDialog.style.left)).toBe(248);
            unmount();

            render(<TaskQuickActionMenu {...createMenuProps({ x: 460, y: 16 })} />);
            openDatePanel('Due Date…');
            const leftDialog = screen.getByRole('dialog', { name: 'Due Date' });
            expect(Number.parseFloat(leftDialog.style.left)).toBe(8);
            expect(Number.parseFloat(leftDialog.style.left) + 444).toBeLessThanOrEqual(460);
        } finally {
            rectSpy.mockRestore();
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
            Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
        }
    });

    it('uses Escape to close the active panel before closing the menu', () => {
        const props = renderMenu();
        openDatePanel('Due Date…');

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(props.onClose).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog', { name: /^due date$/i })).not.toBeInTheDocument();

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('closes when clicking outside an open date panel', () => {
        const props = renderMenu();
        openDatePanel('Due Date…');

        fireEvent.mouseDown(document.body);

        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('closes on an outside click but does not also activate the control underneath it', () => {
        const outsideClick = vi.fn();
        const outsideButton = document.createElement('button');
        outsideButton.textContent = 'Add task to calendar';
        outsideButton.addEventListener('click', outsideClick);
        document.body.appendChild(outsideButton);

        try {
            const props = renderMenu();


            fireEvent.mouseDown(outsideButton);
            fireEvent.click(outsideButton);

            expect(props.onClose).toHaveBeenCalledTimes(1);
            expect(outsideClick).not.toHaveBeenCalled();
        } finally {
            document.body.removeChild(outsideButton);
        }
    });


    it('marks pointer dismissals as no-focus-restore', () => {
        const props = renderMenu();
        fireEvent.mouseDown(document.body);
        expect(props.onClose).toHaveBeenCalledWith({ restoreFocus: false });


        fireEvent.mouseUp(document.body);
        fireEvent.click(document.body);
    });

    it('keeps the a11y focus-return on keyboard closes', () => {
        const props = renderMenu();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(props.onClose).toHaveBeenCalledTimes(1);
        expect(props.onClose).not.toHaveBeenCalledWith({ restoreFocus: false });
    });

    it('ignores the initial layout scroll after opening but closes on later scrolls', () => {
        vi.useFakeTimers();
        try {
            const props = renderMenu();

            fireEvent.scroll(window);
            expect(props.onClose).not.toHaveBeenCalled();

            vi.advanceTimersByTime(160);
            fireEvent.scroll(window);

            expect(props.onClose).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });


    it('stays open when the scroll comes from inside the menu surface', () => {
        vi.useFakeTimers();
        try {
            const props = renderMenu();
            vi.advanceTimersByTime(160);

            fireEvent.scroll(screen.getByRole('menu'));
            expect(props.onClose).not.toHaveBeenCalled();

            fireEvent.scroll(window);
            expect(props.onClose).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the inline calendar inside the date dialog when selecting a quick date until Cancel or Save', async () => {
        const user = userEvent.setup();
        const props = renderMenu({ task: { ...task, dueDate: '2026-04-12' } });
        openDatePanel('Due Date…');

        const panel = screen.getByRole('dialog', { name: 'Due Date' });
        const calendar = within(panel).getByRole('group', { name: 'Due Date Calendar' });
        expect(screen.queryByRole('dialog', { name: 'Due Date Calendar' })).not.toBeInTheDocument();
        await user.click(within(calendar).getByRole('button', { name: 'Tomorrow' }));

        expect(within(panel).getByRole('group', { name: 'Due Date Calendar' })).toBeInTheDocument();
        expect(props.onClose).not.toHaveBeenCalled();

        await user.click(within(panel).getByRole('button', { name: 'Cancel' }));

        expect(screen.queryByRole('dialog', { name: 'Due Date' })).not.toBeInTheDocument();
        expect(props.onClose).not.toHaveBeenCalled();
    });

    it('saves a popover-selected quick date with one click', async () => {
        const user = userEvent.setup();
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({ onUpdateTask });
        openDatePanel('Due Date…');

        const panel = screen.getByRole('dialog', { name: 'Due Date' });
        const calendar = within(panel).getByRole('group', { name: 'Due Date Calendar' });
        await user.click(within(calendar).getByRole('button', { name: 'Tomorrow' }));

        await user.click(within(panel).getByRole('button', { name: 'Save' }));

        const tomorrow = new Date();
        tomorrow.setHours(0, 0, 0, 0);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const pad = (value: number) => String(value).padStart(2, '0');
        const expected = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;

        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledTimes(1));
        expect(onUpdateTask).toHaveBeenCalledWith({ dueDate: expected });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('saves a start date from the quick action panel', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({ onUpdateTask });

        openDatePanel('Start Date…');

        const dialog = screen.getByRole('dialog', { name: /^start date$/i });
        fireEvent.change(within(dialog).getByLabelText('Start Date'), {
            target: { value: '2026-02-04' },
        });
        fireEvent.change(within(dialog).getByLabelText('Start time'), {
            target: { value: '09:30' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({ startTime: '2026-02-04T09:30' });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('saves the panel draft when Enter is pressed in a field', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({ onUpdateTask });

        openDatePanel('Start Date…');
        const dialog = screen.getByRole('dialog', { name: /^start date$/i });
        const input = within(dialog).getByLabelText('Start Date');
        fireEvent.change(input, { target: { value: '2026-02-04' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({ startTime: '2026-02-04' });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    describe.each(['Start Date', 'Due Date', 'Review Date'] as const)('a short date typed in %s', (label) => {
        const field = { 'Start Date': 'startTime', 'Due Date': 'dueDate', 'Review Date': 'reviewAt' }[label];
        const typeDate = async (stored: string | undefined, typed: string) => {
            const user = userEvent.setup();
            const onUpdateTask = vi.fn(async () => ({ success: true as const }));
            renderMenu({ task: { ...task, [field]: stored }, onUpdateTask });
            openDatePanel(`${label}…`);
            const panel = screen.getByRole('dialog', { name: label });
            const date = within(panel).getByLabelText(label);
            await user.clear(date);
            await user.type(date, typed);
            return { user, onUpdateTask, save: within(panel).getByRole('button', { name: 'Save' }) };
        };

        it('is saved by one Enter', async () => {
            const { user, onUpdateTask } = await typeDate(undefined, '12/25/27');
            await user.keyboard('{Enter}');
            await waitFor(() => expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith({ [field]: '2027-12-25' }));
        });

        it('makes Save available, and Save stores it', async () => {
            const { user, onUpdateTask, save } = await typeDate(undefined, '12/25/27');
            expect(save).toBeEnabled();
            await user.click(save);
            await waitFor(() => expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith({ [field]: '2027-12-25' }));
        });

        it('replaces a full date typed before it', async () => {
            const { user, onUpdateTask, save } = await typeDate('2026-02-04', '12/25/2027');
            const date = screen.getByRole('textbox', { name: label });
            await user.clear(date);
            await user.type(date, '12/26/27');
            await user.click(save);
            await waitFor(() => expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith({ [field]: '2027-12-26' }));
        });
    });

    it('saves a cleared time as date-only when Enter submits the panel', async () => {
        const user = userEvent.setup();
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        renderMenu({ task: { ...task, startTime: '2026-02-04T09:30' }, onUpdateTask });
        openDatePanel('Start Date…');
        const panel = screen.getByRole('dialog', { name: /^start date$/i });
        await user.clear(within(panel).getByLabelText('Start time'));
        await user.keyboard('{Enter}');
        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledWith({ startTime: '2026-02-04' }));
    });

    it('keeps Save grey while a wrong time is in the field, also after the date changed', async () => {
        const user = userEvent.setup();
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({ task: { ...task, startTime: '2026-02-04' }, onUpdateTask });
        openDatePanel('Start Date…');
        const panel = screen.getByRole('dialog', { name: /^start date$/i });
        const date = within(panel).getByLabelText('Start Date');
        const time = within(panel).getByLabelText('Start time');
        const save = within(panel).getByRole('button', { name: 'Save' });
        await user.type(time, '25:00');
        fireEvent.change(date, { target: { value: '2026-02-05' } });
        expect(save).toBeDisabled();
        await user.click(date);
        expect(save).toBeDisabled();
        await user.keyboard('{Enter}');
        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(time).toHaveFocus();
        await user.clear(time);
        await user.type(time, '15:00');
        await user.click(save);
        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledWith({ startTime: '2026-02-05T15:00' }));
    });

    it('does not save an unfinished time as no time', async () => {
        const user = userEvent.setup();
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        renderMenu({ task: { ...task, startTime: '2026-02-04' }, onUpdateTask });
        openDatePanel('Start Date…');
        const panel = screen.getByRole('dialog', { name: /^start date$/i });
        fireEvent.change(within(panel).getByLabelText('Start Date'), { target: { value: '2026-02-05' } });
        const time = within(panel).getByLabelText('Start time');
        await user.type(time, '13:');
        await user.click(within(panel).getByRole('button', { name: 'Save' }));
        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(time).toHaveFocus();
        expect(within(panel).getByRole('alert')).toBeInTheDocument();
        expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('can save again after Clear removed the date together with the wrong time', async () => {
        const user = userEvent.setup();
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        renderMenu({ task: { ...task, startTime: '2026-02-04' }, onUpdateTask });
        openDatePanel('Start Date…');
        const panel = screen.getByRole('dialog', { name: /^start date$/i });
        await user.type(within(panel).getByLabelText('Start time'), '25:00');
        await user.click(within(panel).getByRole('button', { name: 'Clear Start Date' }));
        expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
        await user.click(within(panel).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledWith({ startTime: undefined }));
    });

    it('closes without saving when Enter is pressed on an unchanged draft', () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({ task: { ...task, dueDate: '2026-04-12' }, onUpdateTask });

        openDatePanel('Due Date…');
        const panel = screen.getByRole('dialog', { name: 'Due Date' });
        fireEvent.keyDown(within(panel).getByLabelText('Due Date'), { key: 'Enter' });

        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('moves the task into a project from the Destination panel and clears its area and section', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, sectionId: 'section-old' },
            projects: [{
                id: 'project-alpha',
                title: 'Alpha',
                status: 'active',
                color: '#2563eb',
                order: 0,
                tagIds: [],
                createdAt: now,
                updatedAt: now,
            }],
            onUpdateTask,
        });

        const panel = openDestinationPanel();
        expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        fireEvent.click(screen.getByRole('option', { name: 'Alpha' }));
        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledWith({
            projectId: 'project-alpha',
            areaId: undefined,
            sectionId: undefined,
        }));
        await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    });

    it('creates a project as a draft and waits for Save before assigning the task', async () => {
        let finishCreate!: (id: string | null) => void;
        const onCreateProject = vi.fn(() => new Promise<string | null>((resolve) => {
            finishCreate = resolve;
        }));
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, sectionId: 'section-old' },
            onCreateProject,
            onUpdateTask,
        });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), {
            target: { value: 'Garden redesign' },
        });
        const createOption = screen.getByRole('option', { name: 'New project: “Garden redesign”' });
        fireEvent.click(createOption);
        fireEvent.click(createOption);

        expect(onCreateProject).toHaveBeenCalledExactlyOnceWith('Garden redesign');
        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();

        await act(async () => {
            finishCreate('project-garden');
        });

        expect(onUpdateTask).not.toHaveBeenCalled();
        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledExactlyOnceWith({
            projectId: 'project-garden',
            areaId: undefined,
            sectionId: undefined,
        }));
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps a successfully created project unassigned when the project draft is cancelled', async () => {
        const onCreateProject = vi.fn(async () => 'project-garden');
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        renderMenu({
            task: { ...task, projectId: 'project-original' },
            projects: [{
                id: 'project-original',
                title: 'Original',
                status: 'active',
                color: '#2563eb',
                order: 0,
                tagIds: [],
                createdAt: now,
                updatedAt: now,
            }],
            onCreateProject,
            onUpdateTask,
        });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), {
            target: { value: 'Garden redesign' },
        });
        fireEvent.click(screen.getByRole('option', { name: 'New project: “Garden redesign”' }));
        await waitFor(() => expect(within(panel).getByRole('button', { name: 'Save' })).toBeEnabled());
        fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));

        expect(onCreateProject).toHaveBeenCalledOnce();
        expect(onUpdateTask).not.toHaveBeenCalled();
    });

    it('retains the project search after a failed creation so it can be retried', async () => {
        const onCreateProject = vi.fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce('project-garden');
        renderMenu({ onCreateProject });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        const search = screen.getByRole('textbox', { name: 'Search' });
        fireEvent.change(search, { target: { value: 'Garden redesign' } });
        fireEvent.click(screen.getByRole('option', { name: 'New project: “Garden redesign”' }));

        await waitFor(() => expect(search).toHaveValue('Garden redesign'));
        const retryOption = screen.getByRole('option', { name: 'New project: “Garden redesign”' });
        expect(retryOption).toBeEnabled();
        fireEvent.click(retryOption);

        await waitFor(() => expect(onCreateProject).toHaveBeenCalledTimes(2));
    });

    it('does not expose project creation in a read-only task menu', () => {
        const onCreateProject = vi.fn(async () => 'project-new');
        renderMenu({ task: { ...task, status: 'done' }, readOnly: true, onCreateProject });

        expect(screen.queryByRole('menuitem', { name: 'Move to…' })).not.toBeInTheDocument();
        expect(onCreateProject).not.toHaveBeenCalled();
    });

    it('leaves Enter to the area selector dropdown instead of saving the panel', () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            areas: [{
                id: 'area-work',
                name: 'Work',
                color: '#2563eb',
                order: 0,
                createdAt: now,
                updatedAt: now,
            }],
            onUpdateTask,
        });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        const search = screen.getByRole('textbox', { name: 'Search' });
        fireEvent.change(search, { target: { value: 'Wo' } });
        fireEvent.keyDown(search, { key: 'Enter' });


        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(within(panel).getByRole('button', { name: 'Destination' })).toHaveTextContent('Work');
    });

    it('keeps a mini-calendar date in the draft until Save', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, dueDate: '2026-04-12' },
            onUpdateTask,
        });

        openDatePanel('Due Date…');
        const panel = screen.getByRole('dialog', { name: 'Due Date' });
        const calendar = within(panel).getByRole('group', { name: 'Due Date Calendar' });

        const calendarDay = within(calendar).getByRole('button', { name: /April 19, 2026/i });
        fireEvent.pointerDown(calendarDay);
        fireEvent.click(calendarDay);

        expect(onUpdateTask).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(within(panel).getByLabelText('Due Date')).toHaveValue('04/19/2026');

        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(onUpdateTask).toHaveBeenCalledTimes(1));
        expect(onUpdateTask).toHaveBeenCalledWith({ dueDate: '2026-04-19' });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('uses the configured date format when saving quick action date text', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, dueDate: '2026-04-12' },
            dateFormatSetting: 'dmy',
            nativeDateInputLocale: 'en-GB-u-fw-mon',
            onUpdateTask,
        });

        openDatePanel('Due Date…');
        const panel = screen.getByRole('dialog', { name: 'Due Date' });
        const input = within(panel).getByLabelText('Due Date') as HTMLInputElement;

        expect(input.value).toBe('12/04/2026');
        fireEvent.change(input, { target: { value: '19/04/2026' } });
        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({ dueDate: '2026-04-19' });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('marks a review-due task reviewed from the quick action menu', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, reviewAt: '2000-01-01T00:00:00.000Z' },
            onUpdateTask,
        });

        fireEvent.click(screen.getByRole('menuitem', { name: 'Mark reviewed' }));

        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({ reviewAt: undefined });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('advances a review-due task one week from the quick action menu', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderMenu({
            task: { ...task, reviewAt: '2000-01-01' },
            onUpdateTask,
        });

        fireEvent.click(screen.getByRole('menuitem', { name: 'Review in 1 week' }));

        const expected = new Date();
        expected.setDate(expected.getDate() + 7);
        const expectedDate = `${expected.getFullYear()}-${String(expected.getMonth() + 1).padStart(2, '0')}-${String(expected.getDate()).padStart(2, '0')}`;
        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({ reviewAt: expectedDate });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('does not show mark reviewed for future review dates', () => {
        renderMenu({
            task: { ...task, reviewAt: '2999-01-01T00:00:00.000Z' },
        });

        expect(screen.queryByRole('menuitem', { name: 'Mark reviewed' })).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Review in 1 week' })).not.toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: /review date/i })).toBeInTheDocument();
    });

    it('keeps the menu open while selecting an area from the selector dropdown', async () => {
        const onUpdateTask = vi.fn(async () => ({ success: true as const }));
        const props = renderClosableMenu({
            areas: [{
                id: 'area-work',
                name: 'Work',
                color: '#2563eb',
                order: 0,
                createdAt: now,
                updatedAt: now,
            }],
            onUpdateTask,
        });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));

        const option = screen.getByRole('option', { name: 'Work' });
        fireEvent.mouseDown(option);
        expect(props.onClose).not.toHaveBeenCalled();

        fireEvent.click(option);
        expect(within(panel).getByRole('button', { name: 'Destination' })).toHaveTextContent('Work');

        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

        await waitFor(() => {
            expect(onUpdateTask).toHaveBeenCalledWith({
                projectId: undefined,
                areaId: 'area-work',
                sectionId: undefined,
            });
        });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('focuses the menu container on open, with no item pre-highlighted', () => {
        renderMenu();

        expect(document.activeElement).toBe(screen.getByRole('menu', { name: /more options/i }));
    });

    it('moves between menu items with arrow keys, wrapping at the ends', () => {
        renderMenu();

        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start Date…' }));

        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Due Date…' }));

        fireEvent.keyDown(window, { key: 'ArrowUp' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start Date…' }));

        fireEvent.keyDown(window, { key: 'ArrowUp' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));

        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start Date…' }));
    });

    it('highlights the focused item with a plain focus style, not focus-visible only', () => {
        renderMenu();

        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(document.activeElement).toHaveClass('focus:bg-muted');
    });

    it('jumps to the first and last item with Home and End', () => {
        renderMenu();

        fireEvent.keyDown(window, { key: 'End' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Delete' }));

        fireEvent.keyDown(window, { key: 'Home' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start Date…' }));
    });

    it('opens the focused submenu panel with ArrowRight and closes it with ArrowLeft', () => {
        renderMenu();

        const copyButton = screen.getByRole('menuitem', { name: 'Copy…' });
        copyButton.focus();
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });

        expect(screen.getByRole('dialog', { name: 'Copy…' })).toBeInTheDocument();

        fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });

        expect(screen.queryByRole('dialog', { name: 'Copy…' })).not.toBeInTheDocument();
        expect(document.activeElement).toBe(copyButton);
    });

    it('walks the copy submenu with arrow keys, Home and End', () => {
        renderMenu();

        const copyButton = screen.getByRole('menuitem', { name: 'Copy…' });
        copyButton.focus();
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });

        const submenu = screen.getByRole('menu', { name: 'Copy…' });
        const copyTitle = within(submenu).getByRole('menuitem', { name: 'Copy title' });
        const copyDetails = within(submenu).getByRole('menuitem', { name: 'Copy task details' });
        const copyId = within(submenu).getByRole('menuitem', { name: 'Copy task ID' });
        expect(document.activeElement).toBe(copyTitle);

        fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(copyDetails);

        fireEvent.keyDown(document.activeElement!, { key: 'End' });
        expect(document.activeElement).toBe(copyId);

        fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(copyTitle);

        fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
        expect(document.activeElement).toBe(copyId);

        fireEvent.keyDown(document.activeElement!, { key: 'Home' });
        expect(document.activeElement).toBe(copyTitle);

        fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
        expect(screen.queryByRole('menu', { name: 'Copy…' })).not.toBeInTheDocument();
        expect(document.activeElement).toBe(copyButton);
    });

    it('returns focus to the anchoring item when Escape closes a panel', () => {
        renderMenu();

        const dueButton = screen.getByRole('menuitem', { name: 'Due Date…' });
        fireEvent.click(dueButton);
        expect(screen.getByRole('dialog', { name: 'Due Date' })).toBeInTheDocument();

        fireEvent.keyDown(window, { key: 'Escape' });

        expect(screen.queryByRole('dialog', { name: 'Due Date' })).not.toBeInTheDocument();
        expect(document.activeElement).toBe(dueButton);
    });

    it('skips disabled items when moving focus', () => {
        renderMenu({
            focusAction: {
                isFocused: false,
                canToggle: false,
                label: "Add to today's focus",
                title: 'Clarify first',
                onToggle: vi.fn(),
            },
        });

        fireEvent.keyDown(window, { key: 'Home' });
        expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start Date…' }));
    });

    it('lets Escape close the area selector dropdown before the panel and menu', () => {
        const props = renderMenu({
            areas: [{
                id: 'area-work',
                name: 'Work',
                color: '#2563eb',
                order: 0,
                createdAt: now,
                updatedAt: now,
            }],
        });

        const panel = openDestinationPanel();
        fireEvent.click(within(panel).getByRole('button', { name: 'Destination' }));
        const search = screen.getByRole('textbox', { name: 'Search' });

        fireEvent.keyDown(search, { key: 'Escape' });
        expect(screen.queryByRole('option', { name: 'Work' })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Destination' })).toBeInTheDocument();
        expect(props.onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Destination' })).not.toBeInTheDocument();
        expect(props.onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it('offers Create project from task but keeps the other conversions out of the quick menu (#1683)', () => {
        renderMenu({
            onConvertToSection: vi.fn(),
            onPromoteToProject: vi.fn(),
            task: { ...task, projectId: 'project-1' },
        });

        expect(screen.queryByRole('menuitem', { name: 'Convert to Reference' })).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', { name: 'Convert to Section' })).not.toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Create project from task' })).toBeInTheDocument();
    });

    it('runs the focus action from the quick menu and closes it', () => {
        const onToggle = vi.fn();
        const props = renderMenu({
            focusAction: {
                isFocused: false,
                canToggle: true,
                label: "Add to today's focus",
                title: "Add to today's focus",
                onToggle,
            },
        });

        fireEvent.click(screen.getByRole('menuitem', { name: /add to today's focus/i }));

        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });


    const withControlUnderneath = async (
        run: (outside: HTMLButtonElement) => Promise<void>,
    ): Promise<ReturnType<typeof vi.fn>> => {
        const underneath = vi.fn();
        const outside = document.createElement('button');
        outside.addEventListener('click', underneath);
        document.body.appendChild(outside);
        try {
            await run(outside);
        } finally {
            outside.remove();
        }
        return underneath;
    };

    it('swallows the click that dismisses it so the control underneath is not activated', async () => {
        const underneath = await withControlUnderneath(async (outside) => {
            const props = renderClosableMenu();

            fireEvent.mouseDown(outside);
            expect(props.onClose).toHaveBeenCalled();

            await new Promise((resolve) => { setTimeout(resolve, 0); });
            fireEvent.click(outside);
        });

        expect(underneath).not.toHaveBeenCalled();
    });

    it('stops swallowing once the press turns into a drag, so a later click still lands', async () => {
        const underneath = await withControlUnderneath(async (outside) => {
            renderClosableMenu();

            fireEvent.mouseDown(outside);

            fireEvent.dragStart(outside);

            await new Promise((resolve) => { setTimeout(resolve, 0); });
            fireEvent.click(outside);
        });

        expect(underneath).toHaveBeenCalledTimes(1);
    });

    it('shows disabled focus actions with a reason', () => {
        const onToggle = vi.fn();
        const reason = 'Clarify this task before adding it to Focus.';
        const props = renderMenu({
            focusAction: {
                isFocused: false,
                canToggle: false,
                label: "Add to today's focus",
                title: reason,
                onToggle,
            },
        });

        const focusAction = screen.getByRole('menuitem', { name: /add to today's focus/i });
        expect(focusAction).toBeDisabled();
        expect(focusAction).toHaveAttribute('title', reason);

        fireEvent.click(focusAction);

        expect(onToggle).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
    });

    describe('priority panel', () => {
        it('persists a chosen priority with its dot and closes the menu once', async () => {
            const user = userEvent.setup();
            const props = renderClosableMenu({ task: { ...task, priority: 'medium' } });
            await user.click(screen.getByRole('menuitem', { name: 'Priority…' }));

            const dialog = screen.getByRole('dialog', { name: 'Priority' });

            expect(document.querySelectorAll('[data-priority-flag]')).toHaveLength(4);
            const lowFlag = dialog.querySelector('[data-priority-flag="low"]');
            expect(lowFlag).toHaveAttribute('stroke', '#3b82f6');
            expect(within(dialog).getByRole('button', { name: 'Medium' })).toHaveAttribute('aria-pressed', 'true');

            await user.click(within(dialog).getByRole('button', { name: 'High' }));

            await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
            expect(props.onUpdateTask).toHaveBeenCalledTimes(1);
            expect(props.onUpdateTask).toHaveBeenCalledWith({ priority: 'high' });
        });

        it('clears the priority through undefined', async () => {
            const user = userEvent.setup();
            const props = renderClosableMenu({ task: { ...task, priority: 'urgent' } });
            await user.click(screen.getByRole('menuitem', { name: 'Priority…' }));

            const dialog = screen.getByRole('dialog', { name: 'Priority' });
            await user.click(within(dialog).getByRole('button', { name: 'Clear' }));

            await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
            expect(props.onUpdateTask).toHaveBeenCalledTimes(1);
            expect(props.onUpdateTask).toHaveBeenCalledWith({ priority: undefined });
        });

        it('hides the priority action when priorities are disabled', () => {
            renderMenu({ prioritiesEnabled: false });

            expect(screen.queryByRole('menuitem', { name: 'Priority…' })).not.toBeInTheDocument();
        });

        it('hides the priority action for read-only tasks', () => {
            renderMenu({ readOnly: true });

            expect(screen.queryByRole('menuitem', { name: 'Priority…' })).not.toBeInTheDocument();
        });

        it('keeps the panel open for retry after a failed update', async () => {
            const user = userEvent.setup();
            const onUpdateTask = vi.fn()
                .mockResolvedValueOnce({ success: false, error: 'sync offline' })
                .mockResolvedValueOnce({ success: true });
            const props = renderClosableMenu({ task: { ...task, priority: 'medium' }, onUpdateTask });
            await user.click(screen.getByRole('menuitem', { name: 'Priority…' }));

            const dialog = screen.getByRole('dialog', { name: 'Priority' });
            await user.click(within(dialog).getByRole('button', { name: 'High' }));

            expect(onUpdateTask).toHaveBeenCalledWith({ priority: 'high' });
            expect(props.onClose).not.toHaveBeenCalled();
            expect(reportError).toHaveBeenCalledTimes(1);


            await user.click(within(dialog).getByRole('button', { name: 'High' }));

            await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
            expect(onUpdateTask).toHaveBeenCalledTimes(2);
            expect(reportError).toHaveBeenCalledTimes(1);
        });
    });

    describe('date panel focus (#1660)', () => {
        afterEach(() => vi.useRealTimers());

        const dateInput = (label: string) => within(screen.getByRole('dialog', { name: label })).getByRole('textbox', { name: label });

        it.each([
            ['s', 'Start Date'],
            ['d', 'Due Date'],
            ['v', 'Review Date'],
        ])('focuses the date field within the %s hotkey press, before any later event', (key, label) => {
            renderMenu({ openedByKeyboard: true });
            fireEvent.keyDown(window, { key });
            expect(document.activeElement).toBe(dateInput(label));
            expect(logInfo).toHaveBeenCalledWith('Task menu date panel opened', expect.objectContaining({
                extra: expect.objectContaining({ releaseCheck: 'v1.4.1/menu-date-focus', focusLanded: true }),
            }));
        });

        it('focuses the date field when Enter or ArrowRight opens the panel from a focused item', () => {
            renderMenu();
            fireEvent.keyDown(window, { key: 'ArrowDown' });
            fireEvent.keyDown(window, { key: 'ArrowDown' });
            const due = screen.getByRole('menuitem', { name: 'Due Date…' });
            expect(document.activeElement).toBe(due);
            fireEvent.keyDown(window, { key: 'ArrowRight' });
            expect(document.activeElement).toBe(dateInput('Due Date'));
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(document.activeElement).toBe(due);
            fireEvent.click(due);
            expect(document.activeElement).toBe(dateInput('Due Date'));
        });

        it('focuses the hotkey panel while a hover-opened panel is showing under a resting pointer', () => {
            vi.useFakeTimers();
            renderMenu();
            fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Copy…' }), { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(screen.getByRole('dialog', { name: 'Copy…' })).toBeVisible();
            fireEvent.keyDown(window, { key: 'd' });
            expect(document.activeElement).toBe(dateInput('Due Date'));
            fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'Start Date…' }), { pointerType: 'mouse' });
            act(() => vi.advanceTimersByTime(250));
            expect(document.activeElement).toBe(dateInput('Due Date'));
            expect(screen.queryByRole('dialog', { name: 'Start Date' })).not.toBeInTheDocument();
        });
    });

    describe('context menu hotkeys', () => {
        it('hides hotkey underlines on mouse open, reveals them on keyboard navigation, and activates matching items', async () => {
            const user = userEvent.setup();
            const props = renderClosableMenu({
                task: { ...task, description: 'Notes' },
            });

            const menu = screen.getByRole('menu', { name: 'More options' });
            expect(menu.querySelectorAll('span.underline')).toHaveLength(0);

            await user.keyboard('{ArrowDown}');
            expect(menu.querySelectorAll('span.underline').length).toBeGreaterThan(0);

            await user.keyboard('e');
            expect(props.onDelete).toHaveBeenCalledTimes(1);
            expect(props.onClose).toHaveBeenCalledTimes(1);
        });

        it('gives every top-level item an icon, including skip and cancel', () => {
            renderMenu({
                extraActions: [
                    { id: 'skip-recurring-occurrence', label: 'Skip this occurrence', onSelect: vi.fn() },
                    { id: 'cancel-task', label: 'Cancel task', onSelect: vi.fn() },
                ],
            });
            const menu = screen.getByRole('menu', { name: 'More options' });
            for (const name of ['Duplicate', 'Skip this occurrence', 'Cancel task', 'Delete']) {
                expect(within(menu).getByRole('menuitem', { name }).querySelector('svg')).not.toBeNull();
            }
        });

        it('shows unique underlined mnemonics on keyboard open while preserving accessible names', async () => {
            const user = userEvent.setup();
            const writeText = vi.fn().mockResolvedValue(undefined);
            vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
            try {
                renderClosableMenu({
                    openedByKeyboard: true,
                    task: { ...task, status: 'done', description: 'Notes', reviewAt: '2026-01-01' },
                    onRename: vi.fn(),
                    focusAction: {
                        isFocused: false,
                        canToggle: true,
                        label: 'Add to Focus',
                        title: 'Add to Focus',
                        onToggle: vi.fn(),
                    },
                    checklistMove: {
                        tasks: [{ ...task, id: 'target-1', title: 'Checklist host' }],
                        onSelect: vi.fn(),
                    },
                    extraActions: [{ id: 'custom-section', label: 'Move to section…', onSelect: vi.fn() }],
                });

                const menu = screen.getByRole('menu', { name: 'More options' });
                const items = within(menu).getAllByRole('menuitem');
                const keys = items.map((item) => item.getAttribute('data-hotkey')).filter(Boolean);
                expect(keys.length).toBe(items.length);
                expect(new Set(keys).size).toBe(keys.length);
                expect(menu.querySelectorAll('span.underline')).toHaveLength(items.length);
                expect(screen.getByRole('menuitem', { name: 'Due Date…' })).toHaveAttribute('data-hotkey', 'd');
                expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveAttribute('data-hotkey', 'e');

                await user.keyboard('c');
                const copyMenu = screen.getByRole('menu', { name: 'Copy…' });
                expect(within(copyMenu).getByRole('menuitem', { name: 'Copy title' })).toHaveAttribute('data-hotkey', 't');
                expect(copyMenu.querySelectorAll('span.underline')).toHaveLength(5);

                await user.keyboard('t');
                await waitFor(() => expect(writeText).toHaveBeenCalledWith('Task'));
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it('opens Due Date on hotkey press and does not hijack typing inside the panel input', async () => {
            const user = userEvent.setup();
            const props = renderClosableMenu({ openedByKeyboard: true });

            await user.keyboard('d');
            const dialog = await screen.findByRole('dialog', { name: 'Due Date' });
            const input = within(dialog).getByLabelText('Due Date');
            await waitFor(() => expect(input).toHaveFocus());

            await user.type(input, 'e');
            expect(props.onDelete).not.toHaveBeenCalled();
            expect(screen.getByRole('dialog', { name: 'Due Date' })).toBeInTheDocument();
        });

        it('gives the date submenu one Tab stop per control and wraps Tab inside the card (#1660)', async () => {
            const user = userEvent.setup();
            renderClosableMenu({ openedByKeyboard: true, task: { ...task, dueDate: '2026-09-15T09:30' } });

            await user.keyboard('d');
            const dialog = await screen.findByRole('dialog', { name: 'Due Date' });
            const dateInput = within(dialog).getByRole('textbox', { name: 'Due Date' });
            await waitFor(() => expect(dateInput).toHaveFocus());
            const calendar = within(dialog).getByRole('group', { name: 'Due Date Calendar' });
            const tabbableDays = within(calendar).getAllByRole('button')
                .filter((button) => /\d{4}$/.test(button.getAttribute('aria-label') ?? '') && button.tabIndex >= 0);
            expect(tabbableDays.map((button) => button.getAttribute('aria-label'))).toEqual(['Tuesday, September 15, 2026']);

            const visited: string[] = [];
            for (let step = 0; step < 15; step += 1) {
                if (step > 0) fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
                visited.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
            }
            expect(visited.slice(0, 6)).toEqual([
                'Due Date',
                'Due time',
                'Clear Due Date',
                'Calendar: Previous month',
                'Calendar: Next month',
                'Tuesday, September 15, 2026',
            ]);
            expect(visited.slice(6, 13)).toEqual(['Today', 'Tomorrow', '+2 days', '+3 days', 'Next week', 'Next month', 'No date']);
            expect(visited[13]).toBe('Cancel');
            expect(visited[14]).toBe('Due Date');

            fireEvent.keyDown(dateInput, { key: 'Tab', shiftKey: true });
            expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

            fireEvent.keyDown(window, { key: 'Escape' });
            expect(screen.queryByRole('dialog', { name: 'Due Date' })).not.toBeInTheDocument();
            expect(screen.getByRole('menuitem', { name: 'Due Date…' })).toHaveFocus();
        });

        it('moves between calendar days with arrow keys and crosses into the next month (#1660)', async () => {
            const user = userEvent.setup();
            renderClosableMenu({ openedByKeyboard: true, task: { ...task, dueDate: '2026-09-29' } });

            await user.keyboard('d');
            const dialog = await screen.findByRole('dialog', { name: 'Due Date' });
            const calendar = within(dialog).getByRole('group', { name: 'Due Date Calendar' });
            const selectedDay = within(calendar).getByRole('button', { name: 'Tuesday, September 29, 2026' });
            act(() => selectedDay.focus());

            fireEvent.keyDown(selectedDay, { key: 'ArrowRight' });
            expect(within(calendar).getByRole('button', { name: 'Wednesday, September 30, 2026' })).toHaveFocus();
            fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
            expect(selectedDay).toHaveFocus();
            fireEvent.keyDown(selectedDay, { key: 'ArrowDown' });
            const nextWeek = within(calendar).getByRole('button', { name: 'Tuesday, October 6, 2026' });
            expect(nextWeek).toHaveFocus();
            expect(within(calendar).getByText('October 2026')).toBeInTheDocument();
            expect(nextWeek.tabIndex).toBe(0);
            fireEvent.keyDown(nextWeek, { key: 'ArrowUp' });
            expect(within(calendar).getByRole('button', { name: 'Tuesday, September 29, 2026' })).toHaveFocus();
            expect(screen.getByRole('dialog', { name: 'Due Date' })).toBeInTheDocument();

            fireEvent.click(document.activeElement!);
            expect(within(dialog).getByRole('textbox', { name: 'Due Date' })).toHaveValue('09/29/2026');
        });

        it('omits hotkey underlines cleanly for non-Latin menu labels', () => {
            renderMenu({
                openedByKeyboard: true,
                t: (key: string) => ({
                    'taskEdit.startDateLabel': '开始日期',
                    'taskEdit.dueDateLabel': '截止日期',
                    'taskEdit.reviewDateLabel': '回顾日期',
                    'task.moveTo': '移动到…',
                    'taskEdit.contextsLabel': '情境',
                    'taskEdit.priorityLabel': '优先级',
                    'task.copyMenu': '复制…',
                    'projects.duplicate': '复制任务',
                    'common.delete': '删除',
                    'taskEdit.moreOptions': '更多选项',
                }[key] ?? key),
            });

            const menu = screen.getByRole('menu', { name: '更多选项' });
            expect(menu.querySelectorAll('span.underline')).toHaveLength(0);
        });
    });
});
