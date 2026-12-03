import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../contexts/language-context';
import { SettingsEmailCaptureSection } from './SettingsEmailCaptureSection';

const labels = new Proxy({}, { get: (_target, key) => String(key) }) as Parameters<typeof SettingsEmailCaptureSection>[0]['t'];

describe('SettingsEmailCaptureSection', () => {
    it('keeps spelling helpers out of the IMAP host, user name and password fields', () => {
        render(
            <LanguageProvider>
                <SettingsEmailCaptureSection t={labels} isTauri={false} showSaved={vi.fn()} />
            </LanguageProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: /emailCaptureDesc/ }));

        for (const [name, autocomplete] of [
            ['emailCaptureHost', 'off'],
            ['emailCaptureUsername', 'off'],
            ['emailCapturePassword', 'new-password'],
        ]) {
            const field = screen.getByLabelText(name, { selector: 'input' });
            expect(field).toHaveAttribute('spellcheck', 'false');
            expect(field).toHaveAttribute('autocorrect', 'off');
            expect(field).toHaveAttribute('autocapitalize', 'off');
            expect(field).toHaveAttribute('autocomplete', autocomplete);
        }
    });
});
