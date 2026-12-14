import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { LanguageProvider } from '../../../contexts/language-context';
import { SectionNotesBlock } from './SectionNotesBlock';

const t = (key: string) => ({
    'common.more': 'More',
    'common.less': 'Less',
}[key] ?? key);

describe('SectionNotesBlock', () => {
    it('renders full multi-line markdown lists without a More button when content fits', () => {
        const { container, queryByRole } = render(
            <SectionNotesBlock
                markdown={'* Topic 1\n* Topic 2\n* Topic 3\n* Topic 4'}
                readOnly={false}
                onEdit={vi.fn()}
                t={t}
            />
        );

        const items = Array.from(container.querySelectorAll('li')).map((li) => li.textContent);
        expect(items).toEqual(['Topic 1', 'Topic 2', 'Topic 3', 'Topic 4']);
        expect(queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    });

    it('shows More and Less toggle when rendered markdown overflows the height cap', () => {
        const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
        const clientHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, value: 320 });
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 136 });

        try {
            const { container, getByRole } = render(
                <SectionNotesBlock
                    markdown={Array.from({ length: 12 }, (_, idx) => `* Topic ${idx + 1}`).join('\n')}
                    readOnly={false}
                    onEdit={vi.fn()}
                    t={t}
                />
            );

            const content = container.querySelector('[data-section-notes-content]');
            expect(content?.className).toContain('max-h-[8.5rem]');

            const moreButton = getByRole('button', { name: 'More' });
            expect(moreButton).toHaveAttribute('aria-expanded', 'false');

            fireEvent.click(moreButton);
            expect(content?.className).not.toContain('max-h-[8.5rem]');
            const lessButton = getByRole('button', { name: 'Less' });
            expect(lessButton).toHaveAttribute('aria-expanded', 'true');

            fireEvent.click(lessButton);
            expect(content?.className).toContain('max-h-[8.5rem]');
            expect(getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'false');
        } finally {
            if (scrollHeightDescriptor) {
                Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDescriptor);
            } else {
                delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
            }
            if (clientHeightDescriptor) {
                Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeightDescriptor);
            } else {
                delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
            }
        }
    });

    it('opens editing on double-click when active, and ignores read-only sections', () => {
        const onEditActive = vi.fn();
        const active = render(
            <SectionNotesBlock
                markdown="* Topic 1"
                readOnly={false}
                onEdit={onEditActive}
                t={t}
            />
        );
        fireEvent.doubleClick(active.container.querySelector('[data-section-notes-body]')!);
        expect(onEditActive).toHaveBeenCalledTimes(1);
        active.unmount();

        const onEditReadOnly = vi.fn();
        const readOnlyView = render(
            <SectionNotesBlock
                markdown="* Topic 1"
                readOnly
                onEdit={onEditReadOnly}
                t={t}
            />
        );
        fireEvent.doubleClick(readOnlyView.container.querySelector('[data-section-notes-body]')!);
        expect(onEditReadOnly).not.toHaveBeenCalled();
    });

    it('shows pictures pasted into section notes from the project attachments (#1684)', () => {
        const image = { id: 'section-image', kind: 'file' as const, title: 'plan.png', uri: '/managed/section-image.png', mimeType: 'image/png', createdAt: '2026-12-14', updatedAt: '2026-12-14' };
        const { container } = render(
            <LanguageProvider>
                <SectionNotesBlock
                    markdown={'**Plan**\n\n![plan](mindwtr://attachment/section-image)'}
                    attachments={[image]}
                    readOnly={false}
                    onEdit={vi.fn()}
                    t={t}
                />
            </LanguageProvider>
        );
        expect(container.querySelector('img')).toHaveAttribute('src', '/managed/section-image.png');
        expect(container.querySelector('strong')).toHaveTextContent('Plan');
    });
});
