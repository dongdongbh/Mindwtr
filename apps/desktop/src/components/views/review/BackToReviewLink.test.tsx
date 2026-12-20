import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BackToReviewLink } from './BackToReviewLink';
import { useUiStore } from '../../../store/ui-store';
import { registerTaskEditExitRequest } from '../../Task/task-edit-session';

describe('BackToReviewLink', () => {
    afterEach(() => {
        useUiStore.getState().setWeeklyReviewReturn({ projectId: null, reopenRequested: false });
    });

    it('keeps the way back when the user stays to finish an unsaved task edit (#1459)', () => {
        useUiStore.getState().setWeeklyReviewReturn({ projectId: 'project-1', reopenRequested: false });
        const navigated: string[] = [];
        const onNavigate = (event: Event) => navigated.push((event as CustomEvent<{ view: string }>).detail.view);
        window.addEventListener('mindwtr:navigate', onNavigate);
        const unregister = registerTaskEditExitRequest(() => undefined);
        render(<BackToReviewLink projectId="project-1" label="Back to weekly review" />);

        fireEvent.click(screen.getByRole('button', { name: 'Back to weekly review' }));
        unregister();
        window.removeEventListener('mindwtr:navigate', onNavigate);

        expect(navigated).toEqual([]);
        expect(useUiStore.getState().weeklyReviewReturn).toEqual({ projectId: 'project-1', reopenRequested: false });
        expect(screen.getByRole('button', { name: 'Back to weekly review' })).toBeInTheDocument();
    });
});
