import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QuickAddPreviewEntry } from '@mindwtr/core';

import { QuickAddPreview } from './QuickAddPreview';

const entry = (id: string, overrides: Partial<QuickAddPreviewEntry> = {}): QuickAddPreviewEntry => ({
    id,
    kind: 'context',
    value: id,
    tone: 'default',
    ...overrides,
});

describe('QuickAddPreview', () => {
    it('stays a polite live region even with nothing to show', () => {
        render(<QuickAddPreview entries={[]} />);
        const region = screen.getByTestId('quick-add-preview');
        expect(region).toHaveAttribute('aria-live', 'polite');
        expect(region).toBeEmptyDOMElement();
    });

    it('renders a chip per entry with its label', () => {
        render(<QuickAddPreview entries={[
            entry('due', { kind: 'due', label: 'Due Date', value: 'Aug 12, 2026, 5:00 PM' }),
            entry('@errands'),
        ]} />);
        expect(screen.getByText('Due Date')).toBeInTheDocument();
        expect(screen.getByText('Aug 12, 2026, 5:00 PM')).toBeInTheDocument();
        expect(screen.getByText('@errands')).toBeInTheDocument();
    });

    it('collapses the tail into a count once the strip would grow past two rows', () => {
        const entries = Array.from({ length: 11 }, (_, index) => entry(`#tag${index}`));
        render(<QuickAddPreview entries={entries} />);
        expect(screen.getByText('#tag7')).toBeInTheDocument();
        expect(screen.queryByText('#tag8')).not.toBeInTheDocument();
        expect(screen.getByText('+3')).toBeInTheDocument();
    });

    it('marks warnings apart from ordinary chips', () => {
        render(<QuickAddPreview entries={[
            entry('warning:/due:nope', { kind: 'warning', label: 'Invalid date command', value: '/due:nope', tone: 'warning' }),
        ]} />);
        expect(screen.getByText('/due:nope').closest('.rounded-full')?.className).toContain('destructive');
    });

    it('leaves the title out of the live region so per-keystroke text does not get announced', () => {
        render(<QuickAddPreview entries={[
            entry('title', { kind: 'title', label: 'Title', value: 'Call mom' }),
            entry('due', { kind: 'due', label: 'Due Date', value: 'Aug 12, 2026' }),
            entry('@errands'),
        ]} />);
        expect(screen.getByText('Call mom')).toBeVisible();
        expect(screen.getByTestId('quick-add-preview')).toHaveTextContent(/^Due Date Aug 12, 2026, @errands$/);
    });

    describe('a date that Mindwtr detected by itself (#1727)', () => {
        const due = entry('due', {
            kind: 'due', label: 'Due Date', value: 'Jan 1, 2027',
            keepAsText: { text: 'on Friday', label: 'Keep “on Friday” as text' },
        });

        it('has a button that keeps its words as text, by mouse and by keyboard', async () => {
            const user = userEvent.setup();
            const onKeepDateText = vi.fn();
            render(<QuickAddPreview entries={[due, entry('@errands')]} onKeepDateText={onKeepDateText} />);
            const button = screen.getByRole('button', { name: 'Keep “on Friday” as text' });
            expect(screen.getAllByRole('button')).toEqual([button]);
            await user.click(button);
            button.blur();
            await user.tab();
            expect(button).toHaveFocus();
            await user.keyboard('{Enter}');
            await user.keyboard(' ');
            expect(onKeepDateText.mock.calls).toEqual([['on Friday'], ['on Friday'], ['on Friday']]);
        });

        it('keeps the button out of the live region, which reads each entry once', () => {
            render(<QuickAddPreview entries={[due]} onKeepDateText={vi.fn()} />);
            const region = screen.getByRole('status');
            expect(within(region).queryByRole('button')).toBeNull();
            expect(region).toHaveTextContent(/^Due Date Jan 1, 2027$/);
            expect(screen.getByText('Jan 1, 2027').closest('[aria-hidden]')).toHaveAttribute('aria-hidden', 'true');
            expect(screen.getByRole('button').closest('[aria-hidden]')).toBeNull();
        });

        it('has no button for a date that the user wrote as a command or picked', () => {
            render(<QuickAddPreview entries={[{ ...due, keepAsText: undefined }]} onKeepDateText={vi.fn()} />);
            expect(screen.queryByRole('button')).toBeNull();
        });
    });
});
