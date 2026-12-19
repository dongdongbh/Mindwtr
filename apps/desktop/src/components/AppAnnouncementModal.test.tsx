import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AppAnnouncement } from '@mindwtr/core';

vi.mock('../contexts/language-context', () => ({
    useLanguage: () => ({ language: 'de', setLanguage: () => undefined, t: (key: string) => `de:${key}` }),
}));

import { AppAnnouncementModal } from './AppAnnouncementModal';

const announcement: AppAnnouncement = {
    id: 'announcement-1',
    title: 'New release',
    body: 'Read what changed.',
};

describe('AppAnnouncementModal', () => {
    it('names the dismiss button in the app language', () => {
        render(
            <AppAnnouncementModal
                announcement={announcement}
                isOpen
                onAction={() => undefined}
                onDismiss={() => undefined}
            />,
        );

        expect(screen.getByRole('button', { name: 'de:announcement.dismiss' })).toBeInTheDocument();
    });
});
