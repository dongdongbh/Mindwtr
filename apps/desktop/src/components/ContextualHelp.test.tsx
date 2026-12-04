import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ContextualHelp } from './ContextualHelp';
import { dismissDesktopOnboardingHint } from '../lib/desktop-onboarding-events';
import { LanguageProvider, useLanguage } from '../contexts/language-context';

function SwitchLanguage() {
    const { setLanguage } = useLanguage();
    return <button onClick={() => setLanguage('fr')}>French docs</button>;
}

const t = (key: string) => key;
describe('ContextualHelp', () => {
    beforeEach(() => localStorage.clear());
    it('leaves once dismissed and stays hidden across remounts', () => {
        const { unmount } = render(<ContextualHelp topic="focus" t={t} autoReveal />);
        expect(screen.getByText('onboarding.focusHint')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.dismiss' }));
        expect(screen.queryByText('onboarding.focusHint')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'onboarding.help: agenda.title' })).not.toBeInTheDocument();
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
        unmount();
        const { container } = render(<ContextualHelp topic="focus" t={t} autoReveal />);
        expect(container.firstChild).toBeNull();
    });
    it('keeps the previous Inbox dismissal and does not transfer it to other topics', () => {
        dismissDesktopOnboardingHint('inbox-project');
        const { rerender } = render(<ContextualHelp topic="inbox-project" t={t} autoReveal />);
        expect(screen.queryByText('inbox.projectHint')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'onboarding.help: inbox.title' })).not.toBeInTheDocument();
        rerender(<ContextualHelp topic="scheduling" t={t} autoReveal />);
        expect(screen.getByText('onboarding.schedulingHint')).toBeInTheDocument();
    });
    it('updates the open guide when language and help topic change', () => {
        const { rerender } = render(
            <LanguageProvider persistLanguage={false}>
                <SwitchLanguage />
                <ContextualHelp topic="inbox-project" t={t} autoReveal />
            </LanguageProvider>,
        );
        expect(screen.getByRole('link')).toHaveAttribute('href', 'https://docs.mindwtr.app/use/desktop#%F0%9F%93%A5-inbox');
        fireEvent.click(screen.getByRole('button', { name: 'French docs' }));
        expect(screen.getByRole('link')).toHaveAttribute('href', 'https://docs.mindwtr.app/fr/use/desktop#%F0%9F%93%A5-boite-de-reception');
        rerender(
            <LanguageProvider persistLanguage={false}>
                <SwitchLanguage />
                <ContextualHelp topic="scheduling" t={t} autoReveal />
            </LanguageProvider>,
        );
        expect(screen.getByRole('link')).toHaveAttribute('href', 'https://docs.mindwtr.app/fr/use/desktop#proprietes-des-taches');
    });
    it('defaults to an icon-only editor control, never reopens on remount, and leaves once closed', () => {
        const { unmount } = render(<ContextualHelp topic="details" t={t} />);
        expect(screen.queryByText('onboarding.detailsHint')).not.toBeInTheDocument();
        const help = screen.getByRole('button', { name: 'onboarding.help: taskEdit.details' });
        expect(help).toHaveAttribute('aria-expanded', 'false');
        expect(help.textContent).toBe('');
        fireEvent.click(help);
        expect(screen.getByText('onboarding.detailsHint')).toBeInTheDocument();
        unmount();
        const remounted = render(<ContextualHelp topic="details" t={t} />);
        expect(screen.queryByText('onboarding.detailsHint')).not.toBeInTheDocument();
        const remountedHelp = screen.getByRole('button', { name: 'onboarding.help: taskEdit.details' });
        fireEvent.click(remountedHelp);
        expect(screen.getByText('onboarding.detailsHint')).toBeInTheDocument();
        fireEvent.click(remountedHelp);
        expect(screen.queryByRole('button', { name: 'onboarding.help: taskEdit.details' })).not.toBeInTheDocument();
        remounted.unmount();
        const afterClose = render(<ContextualHelp topic="details" t={t} />);
        expect(afterClose.container.firstChild).toBeNull();
    });
});
