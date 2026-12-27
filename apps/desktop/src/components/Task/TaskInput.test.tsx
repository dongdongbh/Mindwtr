import { useState } from 'react';
import { act, createEvent, fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useTaskStore, type Project } from '@mindwtr/core';

import { TaskInput } from './TaskInput';

const buildProject = (title: string, status: Project['status'] = 'active'): Project => ({
    id: title.toLowerCase().replace(/\s+/g, '-'),
    title,
    status,
    color: '#3b82f6',
    order: 0,
    tagIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
});

function TaskInputHarness({
    initialValue = '',
    contexts = [],
    onAcceptSuggestion,
}: {
    initialValue?: string;
    contexts?: string[];
    onAcceptSuggestion?: Parameters<typeof TaskInput>[0]['onAcceptSuggestion'];
}) {
    const [value, setValue] = useState(initialValue);

    return (
        <TaskInput
            value={value}
            onChange={setValue}
            projects={[]}
            contexts={contexts}
            onAcceptSuggestion={onAcceptSuggestion}
        />
    );
}

describe('TaskInput autocomplete', () => {
    it.each([
        { text: 'Before @persn after', caret: 12, label: '@personal', expected: 'Before @personal after' },
        { text: 'Before #famly after', caret: 11, label: '#family', expected: 'Before #family after' },
        { text: 'Before +Launh after', caret: 11, label: 'Launch', expected: 'Before +Launch after' },
        { text: 'Before @"personal space" after', caret: 13, label: '@personal space', expected: 'Before @"personal space" after' },
    ])('replaces the full token around a middle caret: $text (#1560)', async ({ text, caret, label, expected }) => {
        const onChange = vi.fn();
        const view = render(<TaskInput value={text} onChange={onChange} projects={[buildProject('Launch')]}
            contexts={['@personal', '@personal space', '#family']} />);
        const input = view.getByRole('combobox') as HTMLInputElement;
        input.setSelectionRange(caret, caret);
        fireEvent.click(input);
        fireEvent.click(view.getByRole('option', { name: label }));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(expected));
    });

    it.each([
        { key: 'Enter', isComposing: true },
        { key: 'Enter', keyCode: 229 },
        { key: 'Process' },
    ])('keeps IME keys out of consumer submit handlers: %j', (keyEvent) => {
        const onKeyDown = vi.fn();
        const onChange = vi.fn();
        const { getByRole } = render(
            <TaskInput value="中文" projects={[]} contexts={[]} onChange={onChange} onKeyDown={onKeyDown} />
        );
        const input = getByRole('combobox');

        fireEvent.keyDown(input, keyEvent);
        expect(onKeyDown).not.toHaveBeenCalled();
        expect(onChange).not.toHaveBeenCalled();

        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onKeyDown).toHaveBeenCalledOnce();
    });

    it('cancels its pending blur close when it unmounts', () => {
        vi.useFakeTimers();
        try {
            const { getByRole, unmount } = render(<TaskInputHarness initialValue="@wo" contexts={['@work']} />);
            fireEvent.blur(getByRole('combobox'));
            unmount();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps text selections out of the suggestion list, because WebKitGTK crashes on them (#1721)', () => {
        const { getByRole } = render(<TaskInputHarness contexts={['@home']} />);
        const input = getByRole('combobox');
        fireEvent.change(input, { target: { value: '@ho', selectionStart: 3 } });
        fireEvent.click(input);

        expect(getByRole('listbox')).toHaveClass('select-none');
    });

    it('suggests custom contexts for @ trigger', () => {
        const onChange = vi.fn();
        const { getByRole } = render(
            <TaskInput
                value="@per"
                onChange={onChange}
                projects={[]}
                contexts={['@home', '@work', '@personal']}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getByRole('option', { name: '@personal' })).toBeInTheDocument();
    });

    it('hides archived projects from project suggestions', () => {
        const onChange = vi.fn();
        const { getByRole, queryByRole } = render(
            <TaskInput
                value="+Arc"
                onChange={onChange}
                projects={[buildProject('Active Roadmap'), buildProject('Arc', 'archived')]}
                contexts={[]}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(queryByRole('option', { name: 'Arc' })).not.toBeInTheDocument();
        expect(getByRole('option', { name: /Create Project "Arc"/ })).toBeInTheDocument();
    });

    it('prioritizes prefix matches before substring matches', () => {
        const onChange = vi.fn();
        const { getAllByRole, getByRole } = render(
            <TaskInput
                value="@ho"
                onChange={onChange}
                projects={[]}
                contexts={['@school', '@home', '@chores']}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual([
            '@home',
            '@chores',
            '@school',
        ]);
    });

    it('suggests tags for # trigger and inserts selected tag', () => {
        const onChange = vi.fn();
        const { getByRole } = render(
            <TaskInput
                value="#urg"
                onChange={onChange}
                projects={[]}
                contexts={['#urgent', '#ops', '@work']}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        fireEvent.click(getByRole('option', { name: '#urgent' }));

        expect(onChange).toHaveBeenCalledWith('#urgent ');
    });

    it('accepts a hotkey suggestion with Enter and advances the caret for continued typing', async () => {
        const { getByRole } = render(<TaskInputHarness initialValue="@wo" contexts={['@work']} />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe('@work ');
            expect(input.selectionStart).toBe('@work '.length);
            expect(input.selectionEnd).toBe('@work '.length);
        });
    });

    it('removes an explicitly accepted token when the parent applies metadata', async () => {
        const onAcceptSuggestion = vi.fn(() => true);
        const { getByRole } = render(
            <TaskInputHarness
                initialValue="Email @wo today"
                contexts={['@work']}
                onAcceptSuggestion={onAcceptSuggestion}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange('Email @wo'.length, 'Email @wo'.length);
        fireEvent.click(input);

        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(onAcceptSuggestion).toHaveBeenCalledWith({
                kind: 'context',
                label: '@work',
                value: '@work',
            });
            expect(input.value).toBe('Email today');
            expect(input.selectionStart).toBe('Email '.length);
            expect(input.selectionEnd).toBe('Email '.length);
        });
    });

    it('offers slash command suggestions and removes accepted slash commands when metadata is applied', async () => {
        const onAcceptSuggestion = vi.fn(() => true);
        const { getByRole } = render(
            <TaskInputHarness
                initialValue="Email /due:2026-05-01 today"
                onAcceptSuggestion={onAcceptSuggestion}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange('Email /due:2026-05-01'.length, 'Email /due:2026-05-01'.length);
        fireEvent.click(input);

        expect(getByRole('option', { name: '/due:2026-05-01' })).toBeInTheDocument();
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(onAcceptSuggestion).toHaveBeenCalledWith({
                kind: 'command',
                command: 'due',
                label: '/due:2026-05-01',
                value: '2026-05-01',
            });
            expect(input.value).toBe('Email today');
            expect(input.selectionStart).toBe('Email '.length);
            expect(input.selectionEnd).toBe('Email '.length);
        });
    });

    it.each([['/du', '/due:'], ['/est', '/estimate:'], ['/dur', '/duration:']])('completes %s without inserting a placeholder', async (prefix, completed) => {
        const { getByRole } = render(<TaskInputHarness initialValue={prefix} />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe(completed);
            expect(input.selectionStart).toBe(completed.length);
            expect(input.selectionEnd).toBe(completed.length);
        });
    });

    it.each([['/in', '/inbox'], ['/ne', '/next'], ['/wa', '/waiting'], ['/so', '/someday'], ['/ref', '/reference'], ['/do', '/done'], ['/arc', '/archived']])(
        'completes %s to the %s status command with Enter',
        async (prefix, completed) => {
            const { getAllByRole, getByRole } = render(<TaskInputHarness initialValue={`Call Bob ${prefix}`} />);
            const input = getByRole('combobox') as HTMLInputElement;
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
            fireEvent.click(input);

            expect(getAllByRole('option')[0]).toHaveTextContent(completed);
            fireEvent.keyDown(input, { key: 'Enter' });

            await waitFor(() => expect(input.value).toBe(`Call Bob ${completed} `));
        },
    );

    it('hides estimate commands while Time estimates is disabled', () => {
        const settings = useTaskStore.getState().settings;
        useTaskStore.setState({ settings: { ...settings, features: { ...settings.features, timeEstimates: false } } });
        try {
            const { getByRole, queryByRole } = render(<TaskInputHarness initialValue="/" />);
            const input = getByRole('combobox') as HTMLInputElement;
            input.setSelectionRange(input.value.length, input.value.length);
            fireEvent.click(input);
            expect(queryByRole('option', { name: '/estimate:<duration>' })).toBeNull();
            expect(queryByRole('option', { name: '/duration:<duration>' })).toBeNull();
            expect(getByRole('option', { name: '/due:<when>' })).toBeInTheDocument();
        } finally {
            act(() => useTaskStore.setState({ settings }));
        }
    });

    it('lists every parser-supported slash command in the popup', () => {
        const { getByRole } = render(<TaskInputHarness initialValue="/" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        for (const name of ['/link:<url>', '/energy:<level>', '/priority:<level>', '/area:<name>', '/reference', '/archived', '/*']) {
            expect(getByRole('option', { name })).toBeInTheDocument();
        }

        expect(document.querySelectorAll('[data-priority-flag]')).toHaveLength(0);
    });

    it('opens the popup for a second slash command after one that already has a value (#1259)', async () => {
        const { getByRole, getAllByRole } = render(<TaskInputHarness initialValue="Sample task /start:now /no" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual(['/note:<text>']);

        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe('Sample task /start:now /note:');
        });
    });

    it('suggests projects and contexts typed after a slash command value (#1259)', () => {
        const { getByRole, getAllByRole, rerender } = render(
            <TaskInput value="Sample task /start:next friday +La" onChange={vi.fn()} projects={[buildProject('Launch')]} contexts={['@phone']} />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        const open = () => {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
            fireEvent.click(input);
            return getAllByRole('option').map((option) => option.textContent);
        };
        expect(open()).toEqual(['Launch', 'Create Project "La"']);

        rerender(<TaskInput value="Sample task /due:tomorrow @ph" onChange={vi.fn()} projects={[]} contexts={['@phone']} />);
        expect(open()).toContain('@phone');
    });

    it('keeps a value with spaces and slashes inside one slash command', () => {
        const { getByRole, getAllByRole } = render(<TaskInputHarness initialValue="/start:next fri" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual(['/start:next fri']);
    });

    it('suggests the valid energy levels after /energy: and inserts the canonical token', async () => {
        const { getByRole, getAllByRole } = render(<TaskInputHarness initialValue="/energy:" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual([
            '/energy:low',
            '/energy:medium',
            '/energy:high',
        ]);

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe('/energy:medium ');
        });
    });

    it('suggests the valid priority levels after /priority: and inserts the canonical token', async () => {
        const { getByRole, getAllByRole } = render(<TaskInputHarness initialValue="/priority:" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual([
            '/priority:low',
            '/priority:medium',
            '/priority:high',
            '/priority:urgent',
        ]);


        const priorityFlagColors = {
            low: '#3b82f6',
            medium: '#ca8a04',
            high: '#f97316',
            urgent: '#dc2626',
        } as const;
        for (const [level, color] of Object.entries(priorityFlagColors)) {
            expect(getByRole('option', { name: `/priority:${level}` }).querySelector(`[data-priority-flag="${level}"]`))
                .toHaveAttribute('stroke', color);
        }

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe('/priority:medium ');
        });
    });

    it('completes the /* focus command from the popup', async () => {
        const { getByRole } = render(<TaskInputHarness initialValue="/*" />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getByRole('option', { name: '/*' })).toBeInTheDocument();
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(input.value).toBe('/* ');
        });
    });

    it('keeps the metadata-applied caret when the parent value update is delayed', async () => {
        const onAcceptSuggestion = vi.fn(() => true);
        const rafCallbacks: FrameRequestCallback[] = [];
        const requestAnimationFrameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        });
        let commitChange: (() => void) | null = null;

        function DelayedTaskInputHarness() {
            const [value, setValue] = useState('Email @wo today');

            return (
                <TaskInput
                    value={value}
                    onChange={(nextValue) => {
                        commitChange = () => setValue(nextValue);
                    }}
                    projects={[]}
                    contexts={['@work']}
                    onAcceptSuggestion={onAcceptSuggestion}
                />
            );
        }

        try {
            const { getByRole } = render(<DelayedTaskInputHarness />);
            const input = getByRole('combobox') as HTMLInputElement;
            input.focus();
            input.setSelectionRange('Email @wo'.length, 'Email @wo'.length);
            fireEvent.click(input);

            fireEvent.keyDown(input, { key: 'Enter' });

            await waitFor(() => {
                expect(onAcceptSuggestion).toHaveBeenCalled();
                expect(commitChange).not.toBeNull();
            });
            expect(input.value).toBe('Email @wo today');

            act(() => {
                rafCallbacks.shift()?.(0);
            });

            await act(async () => {
                commitChange?.();
            });

            await waitFor(() => {
                expect(input.value).toBe('Email today');
                expect(input.selectionStart).toBe('Email '.length);
                expect(input.selectionEnd).toBe('Email '.length);
            });
        } finally {
            requestAnimationFrameSpy.mockRestore();
        }
    });

    it('accepts a hotkey suggestion with Tab', async () => {
        const { getByRole } = render(<TaskInputHarness initialValue="@wo" contexts={['@work']} />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        fireEvent.keyDown(input, { key: 'Tab' });

        await waitFor(() => {
            expect(input.value).toBe('@work ');
            expect(input.selectionStart).toBe('@work '.length);
            expect(input.selectionEnd).toBe('@work '.length);
        });
    });

    it('uses Tab to choose an existing project before creating one', async () => {
        const onChange = vi.fn();
        const onCreateProject = vi.fn();
        const { getAllByRole, getByRole } = render(
            <TaskInput
                value="+La"
                onChange={onChange}
                projects={[buildProject('Launch'), buildProject('Archive')]}
                contexts={[]}
                onCreateProject={onCreateProject}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        expect(getAllByRole('option').map((option) => option.textContent)).toEqual([
            'Launch',
            'Create Project "La"',
        ]);
        fireEvent.keyDown(input, { key: 'Tab' });

        await waitFor(() => {
            expect(onChange).toHaveBeenLastCalledWith('+Launch ');
        });
        expect(onCreateProject).not.toHaveBeenCalled();
    });

    it('accepts a hotkey suggestion against the live input value during rapid typing', async () => {
        const onChange = vi.fn();
        const { getByRole } = render(
            <TaskInput
                value="@wo"
                onChange={onChange}
                projects={[]}
                contexts={['@work']}
            />
        );
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        input.value = '@wo today';
        input.setSelectionRange('@wo'.length, '@wo'.length);
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => {
            expect(onChange).toHaveBeenLastCalledWith('@work today');
        });
    });

    it('does not accept a hotkey suggestion while an IME composition is active', () => {
        const { getByRole } = render(<TaskInputHarness initialValue="@wo" contexts={['@work']} />);
        const input = getByRole('combobox') as HTMLInputElement;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.click(input);

        const enter = createEvent.keyDown(input, { key: 'Enter' });
        Object.defineProperty(enter, 'isComposing', { value: true });
        fireEvent(input, enter);

        expect(input.value).toBe('@wo');
    });

    it('keeps the highlighted suggestion scrolled into view while navigating with arrows', async () => {
        const scrollIntoView = vi.fn();
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
            configurable: true,
            writable: true,
            value: scrollIntoView,
        });

        try {
            const { getByRole } = render(
                <TaskInputHarness initialValue="@t" contexts={['@t1', '@t2', '@t3', '@t4', '@t5']} />
            );
            const input = getByRole('combobox') as HTMLInputElement;
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
            fireEvent.click(input);

            fireEvent.keyDown(input, { key: 'ArrowDown' });
            fireEvent.keyDown(input, { key: 'ArrowDown' });

            await waitFor(() => {
                expect(getByRole('option', { name: '@t3' }).getAttribute('aria-selected')).toBe('true');
                expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
            });
        } finally {
            delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
        }
    });

    it('undoes task title edits with Ctrl+Z', async () => {
        const { getByRole } = render(<TaskInputHarness initialValue="Draft task" />);
        const input = getByRole('combobox') as HTMLInputElement;

        input.setSelectionRange(input.value.length, input.value.length);
        fireEvent.change(input, { target: { value: 'Draft task updated' } });

        expect(input.value).toBe('Draft task updated');

        fireEvent.keyDown(input, { key: 'z', ctrlKey: true });

        await waitFor(() => {
            expect(input.value).toBe('Draft task');
        });
    });
});

describe('TaskInput people (#849)', () => {
    const typePerson = async (text: string, { creatable = true, accept = true }: { creatable?: boolean; accept?: boolean } = {}) => {
        const onChange = vi.fn();
        const onAcceptSuggestion = vi.fn(async () => accept);
        const onKeyDown = vi.fn();
        function Title() {
            const [value, setValue] = useState('');
            onChange.mockImplementation(setValue);
            return <TaskInput value={value} onChange={onChange} projects={[]} contexts={[]} people={['Ann Lee']}
                createPersonLabel={creatable ? 'New Person' : undefined} onAcceptSuggestion={onAcceptSuggestion} onKeyDown={onKeyDown} />;
        }
        const view = render(<Title />);
        const input = view.getByRole('combobox') as HTMLInputElement;
        fireEvent.change(input, { target: { value: text, selectionStart: text.length } });
        const options = () => view.queryAllByRole('option').map((option) => option.textContent);
        return { input, options, onChange, onAcceptSuggestion, onKeyDown };
    };

    it.each([
        ['Call %John', 'John'],
        ['Call %"John Smith', 'John Smith'],
        ['Call %"John Smith"', 'John Smith'],
        ['Call %“John Smith“', 'John Smith'],
        ['Call %Ann', 'Ann'],
    ])('offers to create the person in %s, after the people who match', async (text, name) => {
        const { options } = await typePerson(text);
        expect(options().slice(-1)[0]).toBe(`New Person "${name}"`);
        expect(options().length).toBe(name === 'Ann' ? 2 : 1);
    });

    it('lists the people who match an open quote before the new person', async () => {
        expect((await typePerson('Call %"Ann')).options()).toEqual(['Ann Lee', 'New Person "Ann"']);
    });

    it.each(['Call %"ann lee', 'Call %"Ann Lee"'])('offers only the person who exists in %s', async (text) => {
        expect((await typePerson(text)).options()).toEqual(['Ann Lee']);
    });

    it.each(['Call %John tomorrow', 'Call %', 'Raise by 5%', 'Raise by %5', 'Raise by %"5 more', 'Call %"John Smith" today'])('offers nobody new in %s', async (text) => {
        expect((await typePerson(text)).options().filter((label) => label?.startsWith('New Person'))).toEqual([]);
    });

    it('hands over the new person and takes the text out of the title', async () => {
        const { input, onChange, onAcceptSuggestion } = await typePerson('Call %"John Smith"');
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(onAcceptSuggestion).toHaveBeenCalledExactlyOnceWith({ kind: 'createPerson', label: 'New Person "John Smith"', value: 'John Smith' });
        expect(onChange).toHaveBeenLastCalledWith('Call');
    });

    it('leaves the text when the person cannot be created, and when nothing is chosen', async () => {
        const refused = await typePerson('Call %John', { accept: false });
        await act(async () => { fireEvent.keyDown(refused.input, { key: 'Enter' }); });
        expect(refused.onChange).toHaveBeenLastCalledWith('Call %John');
        const { input, options, onAcceptSuggestion } = refused;
        onAcceptSuggestion.mockClear();
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(options()).toEqual([]);
        expect(onAcceptSuggestion).not.toHaveBeenCalled();
    });

    it('offers no new person, and saves on Enter after a closed name, where the title is parsed on save', async () => {
        const closed = await typePerson('Call %"Ann Lee"', { creatable: false });
        expect(closed.options()).toEqual([]);
        fireEvent.keyDown(closed.input, { key: 'Enter' });
        expect(closed.onKeyDown).toHaveBeenCalledOnce();
        fireEvent.change(closed.input, { target: { value: 'Call %John', selectionStart: 10 } });
        expect(closed.options()).toEqual([]);
    });
});
