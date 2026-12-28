import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useTaskStore } from '@mindwtr/core';

import { LanguageProvider } from '../contexts/language-context';
import { QuickAddModal } from './QuickAddModal';

const coreSpies = vi.hoisted(() => ({
    parseQuickAdd: vi.fn(),
}));


vi.mock('@mindwtr/core', async () => {
    const actual = await vi.importActual<typeof import('@mindwtr/core')>('@mindwtr/core');
    coreSpies.parseQuickAdd.mockImplementation(actual.parseQuickAdd);
    return { ...actual, parseQuickAdd: coreSpies.parseQuickAdd };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => false) }));
vi.mock('@tauri-apps/api/event', () => ({ emitTo: vi.fn(async () => undefined), listen: vi.fn(async () => () => undefined) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ hide: vi.fn(async () => undefined) }) }));
vi.mock('@tauri-apps/plugin-fs', () => ({
    BaseDirectory: { Data: 'Data' },
    mkdir: vi.fn(async () => undefined),
    readFile: vi.fn(async () => new Uint8Array()),
    remove: vi.fn(async () => undefined),
    writeFile: vi.fn(async () => undefined),
}));
vi.mock('@tauri-apps/api/path', () => ({
    dataDir: vi.fn(async () => '/data'),
    join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

const DRAFT = 'call mom @errands #family /due:tomorrow';

const initialTaskState = useTaskStore.getState();
const addTask = vi.fn(async () => ({ success: true, id: 'task-id' }));

const openModalWithDraft = async () => {
    render(
        <LanguageProvider>
            <QuickAddModal />
        </LanguageProvider>
    );
    await act(async () => {
        window.dispatchEvent(new CustomEvent('mindwtr:quick-add', { detail: {} }));
        await Promise.resolve();
    });
    const input = screen.getByPlaceholderText('Add Task');
    await act(async () => {
        fireEvent.change(input, { target: { value: DRAFT } });
        await Promise.resolve();
    });
};

beforeEach(() => {
    coreSpies.parseQuickAdd.mockClear();
    addTask.mockClear();
    act(() => {
        useTaskStore.setState(initialTaskState, true);
        useTaskStore.setState((state) => ({
            ...state,
            _allProjects: [],
            _allAreas: [],
            addTask,
            tasks: [
                { id: 'seed', title: 'seed', status: 'inbox', contexts: ['@errands'], tags: ['#family'] },
            ] as never,
        }));
    });
});

describe('QuickAddModal live preview', () => {
    it.each(
        ['"John Smith"', '“John Smith”', '”John Smith”', '„John Smith"'].flatMap((quotedName) => (
            [false, true].flatMap((knownPerson) => [false, true].map((trailingSpace) => ({
                quotedName, knownPerson, trailingSpace,
            })))
        )),
    )(
        'keeps the previewed person on section capture: $quotedName, known=$knownPerson, trailingSpace=$trailingSpace (#849)',
        async ({ quotedName, knownPerson, trailingSpace }) => {
            const user = userEvent.setup();
            useTaskStore.setState({
                _allProjects: [{ id: 'project-849', title: 'Existing project', status: 'active', color: '#123456', order: 0, tagIds: [], createdAt: '', updatedAt: '' }],
                _allSections: [{ id: 'section-849', projectId: 'project-849', title: 'Existing section', order: 0, createdAt: '', updatedAt: '' }],
            });
            if (knownPerson) {
                useTaskStore.setState({ _allPeople: [{
                    id: 'person-849', name: 'John Smith',
                    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
                }] });
            }
            render(<LanguageProvider><QuickAddModal /></LanguageProvider>);
            await act(async () => {
                window.dispatchEvent(new CustomEvent('mindwtr:quick-add', {
                    detail: { initialProps: { projectId: 'project-849', sectionId: 'section-849', status: 'next' } },
                }));
            });
            await user.type(screen.getByPlaceholderText('Add Task'), `Taskname %${quotedName} /waiting${trailingSpace ? ' ' : ''}`);
            const previewCall = coreSpies.parseQuickAdd.mock.calls[coreSpies.parseQuickAdd.mock.calls.length - 1];
            expect(previewCall[4].knownPeople).toEqual(knownPerson ? ['John Smith'] : []);
            expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('John Smith');

            if (!trailingSpace) {
                await user.keyboard('{Enter}');
                expect(addTask).not.toHaveBeenCalled();
                expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('John Smith');
            }
            await user.keyboard('{Enter}');
            await waitFor(() => expect(addTask).toHaveBeenCalledWith('Taskname', expect.objectContaining({
                assignedTo: 'John Smith',
                status: 'waiting',
                projectId: 'project-849',
                sectionId: 'section-849',
            })));
            expect(addTask).toHaveBeenCalledTimes(1);
        },
    );

    it('previews and saves the exact typed custom estimate (#1358)', async () => {
        await openModalWithDraft();
        fireEvent.change(screen.getByPlaceholderText('Add Task'), { target: { value: 'Write report /estimate:1h30m' } });
        expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('Time Estimate');
        expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('1h 30m');
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(addTask).toHaveBeenCalledWith('Write report', expect.objectContaining({ timeEstimate: 'custom:90' })));
    });

    it('shows what the parser found in the draft', async () => {
        await openModalWithDraft();

        const preview = screen.getByTestId('quick-add-preview');
        expect(preview).toHaveTextContent('@errands');
        expect(preview).toHaveTextContent('#family');

        expect(preview).toHaveTextContent('Due Date');
        expect(preview).not.toHaveTextContent('/due:tomorrow');
    });

    it('parses the preview with the same input and options the save uses', async () => {
        await openModalWithDraft();

        const previewCalls = coreSpies.parseQuickAdd.mock.calls.length;
        expect(previewCalls).toBeGreaterThan(0);
        const previewCall = coreSpies.parseQuickAdd.mock.calls[previewCalls - 1];

        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(addTask).toHaveBeenCalled());

        const submitCall = coreSpies.parseQuickAdd.mock.calls[previewCalls];
        expect(submitCall).toBeDefined();


        expect(submitCall[0]).toBe(previewCall[0]);
        expect(submitCall[1]).toBe(previewCall[1]);
        expect(submitCall[3]).toBe(previewCall[3]);
        expect(submitCall[4]).toBe(previewCall[4]);
    });

    it('warns about an invalid date command instead of failing silently on save', async () => {
        render(
            <LanguageProvider>
                <QuickAddModal />
            </LanguageProvider>
        );
        await act(async () => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add', { detail: {} }));
            await Promise.resolve();
        });
        await act(async () => {
            fireEvent.change(screen.getByPlaceholderText('Add Task'), { target: { value: 'call mom /due:notaday' } });
            await Promise.resolve();
        });

        expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('/due:notaday');
    });

    describe('a date that Mindwtr detected by itself (#1727)', () => {
        const title = () => screen.getByPlaceholderText('Add Task');
        const keepButton = () => screen.queryByRole('button', { name: 'Keep “on Friday” as text' });
        const openWith = async (quickAddAutoClean = false) => {
            useTaskStore.setState({ settings: { quickAddAutoClean } });
            render(<LanguageProvider><QuickAddModal /></LanguageProvider>);
            await act(async () => { window.dispatchEvent(new CustomEvent('mindwtr:quick-add', { detail: {} })); });
        };

        it.each([true, false])('saves the words in the title without a due date, with title cleaning %s', async (autoClean) => {
            const user = userEvent.setup();
            await openWith(autoClean);
            await user.type(title(), 'Call Sam #family on Friday');
            await user.click(keepButton()!);
            expect(title()).toHaveFocus();
            expect(title()).toHaveValue('Call Sam #family on Friday');
            expect(keepButton()).toBeNull();
            expect(screen.getByRole('status')).not.toHaveTextContent('Due Date');
            fireEvent.click(screen.getByRole('button', { name: 'Save' }));
            await waitFor(() => expect(addTask).toHaveBeenCalledTimes(1));
            const [savedTitle, props] = addTask.mock.calls[0] as unknown as [string, Record<string, unknown>];
            expect(savedTitle).toBe('Call Sam on Friday');
            expect(props.tags).toEqual(['#family']);
            expect(props.dueDate).toBeUndefined();
        });

        it('works with Tab and Enter, and Enter does not save the task', async () => {
            const user = userEvent.setup();
            await openWith();
            await user.type(title(), 'Call Sam on Friday');
            for (let presses = 0; presses < 5 && document.activeElement !== keepButton(); presses += 1) await user.tab();
            expect(keepButton()).toHaveFocus();
            await user.keyboard('{Enter}');
            expect(keepButton()).toBeNull();
            expect(title()).toHaveFocus();
            expect(addTask).not.toHaveBeenCalled();
        });

        it('detects a date again when the words change, and when the same words come back', async () => {
            const user = userEvent.setup();
            await openWith();
            await user.type(title(), 'Call Sam on Friday');
            await user.click(keepButton()!);
            fireEvent.change(title(), { target: { value: 'Call Sam and Kim on Friday' } });
            expect(keepButton()).toBeNull();
            fireEvent.change(title(), { target: { value: 'Call Sam on Monday' } });
            expect(screen.getByRole('button', { name: 'Keep “on Monday” as text' })).toBeInTheDocument();
            fireEvent.change(title(), { target: { value: 'Call Sam on Friday' } });
            expect(keepButton()).toBeInTheDocument();
        });

        it('starts again with the next task after Shift+Enter', async () => {
            const user = userEvent.setup();
            await openWith();
            await user.type(title(), 'Call Sam on Friday');
            await user.click(keepButton()!);
            await user.keyboard('{Shift>}{Enter}{/Shift}');
            await waitFor(() => expect(title()).toHaveValue(''));
            await user.type(title(), 'Call Kim on Friday');
            expect(keepButton()).toBeInTheDocument();
        });

        it('has no button for a typed date command', async () => {
            const user = userEvent.setup();
            await openWith();
            await user.type(title(), 'Call Sam /due:friday ');
            expect(screen.getByRole('status')).toHaveTextContent('Due Date');
            expect(screen.queryByRole('button', { name: /^Keep/ })).toBeNull();
        });
    });
});
