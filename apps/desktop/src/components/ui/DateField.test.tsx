


import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JALALI_LOCALE_TAG, configureDateFormatting, getDateFormattingConfig, useTaskStore } from '@mindwtr/core';

import { LanguageProvider } from '../../contexts/language-context';
import { useNativeDateInputLocale } from '../../hooks/use-native-date-input-locale';

import { Dialog, DialogBody } from './Dialog';
import { DateField } from './DateField';
import { EditorPopoverContext } from './editor-popover-context';

const translations: Record<string, string> = {
    'calendar.date': 'Date',
    'calendar.invalidDate': 'This date is not valid. Use the format {{format}}.',
    'calendar.nextMonth': 'Next month',
    'calendar.prevMonth': 'Previous month',
    'common.clear': 'Clear',
    'nav.calendar': 'Calendar',
    'taskEdit.dateOnly': 'Date only',
};

const t = (key: string) => translations[key] ?? key;

async function pressButtonLikeMac(button: HTMLElement, input: HTMLInputElement) {
    input.focus();
    fireEvent.pointerDown(button);
    if (fireEvent.mouseDown(button)) input.blur();
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
}

afterEach(() => {
    cleanup();
});

describe('DateField', () => {
    it('shows the calendar and quick dates in place inside an editor popover (#1302)', () => {
        const onDateChange = vi.fn();
        render(
            <EditorPopoverContext.Provider value>
                <DateField t={t} dateAriaLabel="Due" dateValue="2026-04-19" selectedDate={new Date(2026, 3, 19)}
                    nativeDateInputLocale="en-US" dateInputClassName="border" onDateChange={onDateChange} onClear={vi.fn()} hasValue />
            </EditorPopoverContext.Provider>,
        );
        const calendar = screen.getByRole('group', { name: 'Due Calendar' });
        expect(calendar).toHaveTextContent('April 2026');
        expect(screen.queryByRole('button', { name: 'Due Calendar' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
        expect(onDateChange).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('group', { name: 'Due Calendar' })).toBeInTheDocument();
    });

    it('opens and edits dates when WebKit reports navigator.language as C', () => {
        const previousSettings = useTaskStore.getState().settings;
        const language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('C');
        const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['C']);
        const onDateChange = vi.fn();
        function SystemDateField() {
            const locale = useNativeDateInputLocale();
            return <DateField
                t={t}
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                {...locale}
                dateInputClassName="border"
                onDateChange={onDateChange}
            />;
        }
        try {
            useTaskStore.setState({ settings: { dateFormat: 'system', timeFormat: 'system' } });
            render(<LanguageProvider><SystemDateField /></LanguageProvider>);
            fireEvent.click(screen.getByRole('button', { name: 'Due Calendar' }));
            expect(screen.getByRole('dialog', { name: 'Due Calendar' })).toHaveTextContent('April 2026');
            fireEvent.change(screen.getByRole('textbox', { name: 'Due' }), { target: { value: '04/20/2026' } });
            expect(onDateChange).toHaveBeenCalledWith('2026-04-20');
        } finally {
            cleanup();
            useTaskStore.setState({ settings: previousSettings });
            language.mockRestore();
            languages.mockRestore();
        }
    });

    it('opens its calendar popover from inside a Dialog', () => {


        render(
            <Dialog onClose={vi.fn()} label="Host dialog">
                <DialogBody>
                    <DateField
                        t={t}
                        label="Due"
                        dateAriaLabel="Due"
                        dateValue="2026-04-19"
                        selectedDate={new Date(2026, 3, 19)}
                        nativeDateInputLocale="en-US"
                        dateInputClassName="border"
                        hasValue
                        onDateChange={vi.fn()}
                        onClear={vi.fn()}
                    />
                </DialogBody>
            </Dialog>
        );

        expect(screen.queryByRole('dialog', { name: 'Due Calendar' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Due Calendar' }));

        const popover = screen.getByRole('dialog', { name: 'Due Calendar' });
        expect(popover).toBeTruthy();
        expect(screen.getByRole('dialog', { name: 'Host dialog' }).contains(popover)).toBe(true);
    });


    it('closes only the innermost layer on Escape: the calendar first, then the host dialog', () => {
        const onClose = vi.fn();
        render(
            <Dialog onClose={onClose} label="Host dialog">
                <DialogBody>
                    <DateField
                        t={t}
                        label="Due"
                        dateAriaLabel="Due"
                        dateValue="2026-04-19"
                        selectedDate={new Date(2026, 3, 19)}
                        nativeDateInputLocale="en-US"
                        dateInputClassName="border"
                        onDateChange={vi.fn()}
                    />
                </DialogBody>
            </Dialog>
        );

        fireEvent.click(screen.getByRole('button', { name: 'Due Calendar' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Next month' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Due Calendar' })).toBeNull();
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(screen.getByRole('textbox', { name: 'Due' }), { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a short date', '1/2'],
        ['a date that does not exist', '13/45/27'],
        ['an unfinished date', '1'],
    ])('Escape brings back the date from before %s was typed, and the next Escape closes the dialog', async (_name, typed) => {
        const onClose = vi.fn();
        const onDateChange = vi.fn();
        render(
            <Dialog onClose={onClose} label="Host dialog">
                <DialogBody>
                    <DateField t={t} dateAriaLabel="Due" dateValue="2026-04-19" selectedDate={new Date(2026, 3, 19)} dateFormatSetting="mdy"
                        nativeDateInputLocale="en-US" dateInputClassName="border" onDateChange={onDateChange} />
                </DialogBody>
            </Dialog>
        );
        const input = screen.getByRole('textbox', { name: 'Due' });
        act(() => input.focus());
        fireEvent.click(input);
        fireEvent.change(input, { target: { value: typed } });
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(input).toHaveValue('04/19/2026');
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
        act(() => input.blur());
        await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
        expect(onDateChange).not.toHaveBeenCalled();
    });

    it('keeps the calendar open and pages it when a month arrow is pressed', () => {
        render(
            <DateField
                t={t}
                label="Due"
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                hasValue
                onDateChange={vi.fn()}
                onClear={vi.fn()}
            />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Due Calendar' }));
        const popover = screen.getByRole('dialog', { name: 'Due Calendar' });

        for (const name of ['Calendar: Next month', 'Calendar: Previous month']) {

            expect(fireEvent.mouseDown(screen.getByRole('button', { name }))).toBe(false);
        }
        for (const button of Array.from(popover.querySelectorAll('button'))) {
            expect(fireEvent.mouseDown(button)).toBe(false);
        }

        expect(popover.textContent).toContain('April 2026');
        fireEvent.click(screen.getByRole('button', { name: 'Calendar: Next month' }));
        expect(screen.getByRole('dialog', { name: 'Due Calendar' }).textContent).toContain('May 2026');
    });

    it('keeps the calendar open on the first macOS-style button press (#1265)', async () => {
        render(
            <DateField
                t={t}
                label="Due"
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                hasValue
                onDateChange={vi.fn()}
                onClear={vi.fn()}
            />
        );

        await pressButtonLikeMac(
            screen.getByRole('button', { name: 'Due Calendar' }),
            screen.getByRole('textbox', { name: 'Due' }) as HTMLInputElement,
        );

        expect(screen.getByRole('dialog', { name: 'Due Calendar' })).toBeTruthy();
    });

    it('keeps a cleared value empty after a macOS-style button press (#1266)', async () => {
        const onClear = vi.fn();
        render(
            <DateField
                t={t}
                label="Due"
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                hasValue
                onDateChange={vi.fn()}
                onClear={onClear}
            />
        );
        const input = screen.getByRole('textbox', { name: 'Due' }) as HTMLInputElement;

        await pressButtonLikeMac(screen.getByRole('button', { name: 'Clear Due' }), input);

        expect(onClear).toHaveBeenCalledOnce();
        expect(input.value).toBe('');
    });

    it('preserves the date draft through a macOS-style Date only press', async () => {
        const onDateOnly = vi.fn();
        render(
            <DateField
                t={t}
                label="Due"
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                hasValue
                onDateChange={vi.fn()}
                onClear={vi.fn()}
                onDateOnly={onDateOnly}
            />
        );
        const input = screen.getByRole('textbox', { name: 'Due' }) as HTMLInputElement;
        fireEvent.change(input, { target: { value: '04/' } });

        await pressButtonLikeMac(screen.getByRole('button', { name: 'Date only: Due' }), input);

        expect(onDateOnly).toHaveBeenCalledOnce();
        expect(input.value).toBe('04/');
    });

    it('drops the label and the clear control when the host owns them', () => {
        const { container } = render(
            <DateField
                t={t}
                dateAriaLabel="Ends on"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                onDateChange={vi.fn()}
            />
        );

        expect(container.querySelector('label')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Clear Ends on' })).toBeNull();
        expect(screen.getByLabelText('Ends on')).toBeTruthy();
    });

    it('marks unparseable typed text invalid without committing it (#1050)', () => {
        const onDateChange = vi.fn();
        render(
            <DateField
                t={t}
                label="Due"
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                hasValue
                onDateChange={onDateChange}
                onClear={vi.fn()}
            />
        );

        const input = screen.getByRole('textbox', { name: 'Due' });
        fireEvent.change(input, { target: { value: 'saasdjfasdj' } });


        expect(input.className).toContain('border-warning');
        expect(input).not.toHaveAttribute('aria-invalid');
        expect(onDateChange).not.toHaveBeenCalled();

        act(() => { (input as HTMLInputElement).checkValidity(); });
        expect(input).toHaveAttribute('aria-invalid', 'true');

        fireEvent.change(input, { target: { value: '04/20/2026' } });
        expect(input).not.toHaveAttribute('aria-invalid');
        expect(input.className).not.toContain('border-warning');
        expect(onDateChange).toHaveBeenCalledWith('2026-04-20');
    });

    it('typing the field empty reverts on blur when the host passes no onClear', async () => {
        const onDateChange = vi.fn();
        render(
            <DateField
                t={t}
                dateAriaLabel="Ends on"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale="en-US"
                dateInputClassName="border"
                onDateChange={onDateChange}
            />
        );

        const input = screen.getByLabelText('Ends on') as HTMLInputElement;
        expect(input.value).toBe('04/19/2026');

        fireEvent.change(input, { target: { value: '' } });
        expect(onDateChange).not.toHaveBeenCalled();


        fireEvent.blur(input);
        await waitFor(() => expect(input.value).toBe('04/19/2026'));
    });

    it('completes year-less and 2-digit-year entry only when leaving the field (#1050)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 7, 22));
        try {
            const onDateChange = vi.fn();
            render(
                <DateField
                    t={t}
                    dateAriaLabel="Due"
                    dateValue="2026-04-19"
                    selectedDate={new Date(2026, 3, 19)}
                    dateFormatSetting="mdy"
                    nativeDateInputLocale="en-US"
                    dateInputClassName="border"
                    onDateChange={onDateChange}
                />
            );

            const input = screen.getByLabelText('Due') as HTMLInputElement;


            fireEvent.change(input, { target: { value: '1/1' } });
            expect(onDateChange).not.toHaveBeenCalled();
            expect(input.className).not.toContain('border-warning');
            fireEvent.blur(input);
            await waitFor(() => expect(onDateChange).toHaveBeenLastCalledWith('2027-01-01'));


            onDateChange.mockClear();
            fireEvent.change(input, { target: { value: '12/25' } });
            fireEvent.blur(input);
            await waitFor(() => expect(onDateChange).toHaveBeenLastCalledWith('2026-12-25'));

            onDateChange.mockClear();
            fireEvent.change(input, { target: { value: '1/1/27' } });
            expect(onDateChange).not.toHaveBeenCalled();
            fireEvent.blur(input);
            await waitFor(() => expect(onDateChange).toHaveBeenLastCalledWith('2027-01-01'));


            onDateChange.mockClear();
            fireEvent.change(input, { target: { value: '04/20/2026' } });
            expect(onDateChange).toHaveBeenLastCalledWith('2026-04-20');
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ['a new field', true],
        ['the same field', false],
    ])('writes a short date only into the item where it was typed when the next item gets %s', async (_case, isNewField) => {
        const user = userEvent.setup();
        const written: string[] = [];
        function Items() {
            const [dates, setDates] = useState({ first: '', second: '2026-05-01' });
            const [item, setItem] = useState<'first' | 'second'>('first');
            return (
                <>
                    <DateField
                        key={isNewField ? item : undefined}
                        t={t}
                        dateAriaLabel="Due"
                        dateValue={dates[item]}
                        selectedDate={null}
                        dateFormatSetting="mdy"
                        nativeDateInputLocale="en-US"
                        dateInputClassName="border"
                        onDateChange={(value) => {
                            written.push(`${item} ${value}`);
                            setDates((current) => ({ ...current, [item]: value }));
                        }}
                    />
                    <button type="button" onClick={() => setItem('second')}>Next item</button>
                </>
            );
        }
        render(<Items />);
        act(() => screen.getByLabelText('Due').focus());
        await user.keyboard('12/25/27');
        await user.click(screen.getByRole('button', { name: 'Next item' }));
        await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
        expect(written).toEqual(['first 2027-12-25']);
        expect(screen.getByLabelText('Due')).toHaveValue('05/01/2026');
    });

    it('keeps a half-typed date when a finger starts to scroll, and takes it at a tap', () => {
        const onDateChange = vi.fn();
        render(
            <DateField t={t} dateAriaLabel="Due" dateValue="" selectedDate={null} dateFormatSetting="mdy"
                nativeDateInputLocale="en-US" dateInputClassName="border" onDateChange={onDateChange} />,
        );
        const input = screen.getByLabelText('Due');
        act(() => input.focus());
        fireEvent.change(input, { target: { value: '12/25/27' } });
        fireEvent.pointerDown(document.body, { pointerType: 'touch' });
        fireEvent.pointerCancel(document.body, { pointerType: 'touch' });
        expect(onDateChange).not.toHaveBeenCalled();

        fireEvent.pointerDown(document.body, { pointerType: 'touch' });
        fireEvent.pointerUp(document.body, { pointerType: 'touch' });
        fireEvent.mouseDown(document.body);
        expect(onDateChange).toHaveBeenCalledWith('2027-12-25');
    });

    it('shows the message about a wrong date only after the mouse button is released', async () => {
        render(
            <EditorPopoverContext.Provider value>
                <DateField t={t} dateAriaLabel="Due" dateValue="" selectedDate={null} dateFormatSetting="mdy"
                    nativeDateInputLocale="en-US" dateInputClassName="border" onDateChange={vi.fn()} />
            </EditorPopoverContext.Provider>,
        );
        const input = screen.getByLabelText('Due');
        act(() => input.focus());
        fireEvent.change(input, { target: { value: '13/45/27' } });
        fireEvent.pointerDown(document.body);
        act(() => input.blur());
        await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        fireEvent.pointerUp(document.body);
        expect(await screen.findByRole('alert')).toHaveTextContent('Due: This date is not valid. Use the format MM/DD/YYYY.');
    });

    it('leaves a repeat end that has a time as it is when nothing was typed', async () => {
        const onDateChange = vi.fn();
        render(<DateField t={t} dateAriaLabel="Ends on" dateValue="2026-04-19T10:30:00Z" selectedDate={null}
            dateFormatSetting="mdy" nativeDateInputLocale="en-US" dateInputClassName="border" onDateChange={onDateChange} />);
        const input = screen.getByLabelText('Ends on');
        act(() => input.focus());
        act(() => input.blur());
        await act(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
        fireEvent.pointerDown(document.body);
        expect(onDateChange).not.toHaveBeenCalled();
    });

    it('reads year-less entry day-first under a d/m/y format, and still rejects 31/2', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 7, 22));
        try {
            const onDateChange = vi.fn();
            render(
                <DateField
                    t={t}
                    dateAriaLabel="Due"
                    dateValue="2026-04-19"
                    selectedDate={new Date(2026, 3, 19)}
                    dateFormatSetting="dmy"
                    nativeDateInputLocale="en-GB"
                    dateInputClassName="border"
                    onDateChange={onDateChange}
                />
            );

            const input = screen.getByLabelText('Due') as HTMLInputElement;
            fireEvent.change(input, { target: { value: '20/4' } });
            expect(onDateChange).not.toHaveBeenCalled();
            fireEvent.blur(input);
            await waitFor(() => expect(onDateChange).toHaveBeenLastCalledWith('2027-04-20'));

            onDateChange.mockClear();
            fireEvent.change(input, { target: { value: '31/2' } });
            expect(onDateChange).not.toHaveBeenCalled();
            expect(input.className).toContain('border-warning');

            fireEvent.blur(input);
            await waitFor(() => expect(input.value).toBe('19/04/2026'));
            expect(onDateChange).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows and parses Jalali dates when the resolved locale is the Persian calendar', () => {
        const onDateChange = vi.fn();
        render(
            <DateField
                t={t}
                dateAriaLabel="Due"
                dateValue="2026-04-19"
                selectedDate={new Date(2026, 3, 19)}
                nativeDateInputLocale={JALALI_LOCALE_TAG}
                dateInputClassName="border"
                onDateChange={onDateChange}
            />
        );

        const input = screen.getByLabelText('Due') as HTMLInputElement;
        expect(input.value).toBe('1405-01-30');

        fireEvent.change(input, { target: { value: '1405-02-01' } });
        expect(onDateChange).toHaveBeenCalledWith('2026-04-21');
    });

    it('follows the active system short-date pattern order when dateFormatSetting is system', () => {
        const previousFormatting = getDateFormattingConfig();
        const onDateChange = vi.fn();
        configureDateFormatting({
            language: 'en',
            dateFormat: 'system',
            systemLocale: 'en-US',
            systemDateFormat: 'dd-MM-yyyy',
        });
        try {
            render(
                <DateField
                    t={t}
                    dateAriaLabel="Due"
                    dateValue="2026-11-23"
                    selectedDate={new Date(2026, 10, 23)}
                    dateFormatSetting="system"
                    nativeDateInputLocale="en-US"
                    dateInputClassName="border"
                    onDateChange={onDateChange}
                />
            );

            const input = screen.getByLabelText('Due') as HTMLInputElement;
            expect(input.value).toBe('23/11/2026');

            fireEvent.change(input, { target: { value: '24/11/2026' } });
            expect(onDateChange).toHaveBeenCalledWith('2026-11-24');
        } finally {
            configureDateFormatting(previousFormatting);
        }
    });
});
