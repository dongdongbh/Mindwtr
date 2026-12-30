import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

const LINK = {
    id: 'shop', kind: 'link' as const, title: 'Paint shop website', uri: 'https://example.com/paint',
    createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z',
};

test('titles, notes and links stay selectable, and labels of buttons do not', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{
            id: 'paint', title: 'Order the green paint', status: 'next', dueDate: localDateKey(), projectId: 'shed',
            description: 'Two buckets for the [north wall](mindwtr://open?project=shed)', attachments: [LINK],
        }],
        projects: [{ id: 'shed', title: 'Garden shed' }],
        settings: { language: 'en' },
    });
    await page.goto('/?view=agenda');
    const main = page.getByRole('main');
    await main.locator('[data-task-id="paint"]').getByText('Order the green paint').click();
    await expect(main.getByText('Paint shop website')).toBeVisible();

    const selected = await main.evaluate((element) => {
        const selection = window.getSelection()!;
        selection.selectAllChildren(element);
        return selection.toString();
    });
    for (const text of ['Order the green paint', 'Two buckets for the', 'north wall', 'Paint shop website']) {
        expect(selected).toContain(text);
    }
    expect(selected).not.toContain('Hide details');
    expect(selected).not.toContain('Filters');
});

test('counts and dates use digits of equal width', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'paint', title: 'Order the green paint', status: 'next', dueDate: localDateKey() },
            { id: 'photos', title: 'Sort the garage photos', status: 'inbox' },
        ],
        settings: { language: 'en' },
    });
    await page.goto('/?view=next');
    await page.getByRole('main').getByRole('button', { name: 'Show details' }).click();
    const digits = (selector: string) => page.locator(selector).first()
        .evaluate((element) => getComputedStyle(element).fontVariantNumeric);
    await expect(page.locator('main [data-task-id="paint"] .metadata-badge')).toBeVisible();
    expect(await digits('main [data-task-id="paint"] .metadata-badge')).toBe('tabular-nums');
    expect(await digits('main header [aria-live="polite"]')).toBe('tabular-nums');
    expect(await digits('[data-sidebar-item][data-view="inbox"] > span:last-child')).toBe('tabular-nums');
    expect(await digits('main [data-task-id="paint"] [data-task-view-toggle]')).toBe('normal');
});
