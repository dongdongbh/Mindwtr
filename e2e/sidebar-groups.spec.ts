import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('sidebar groups the daily loop, GTD lists and organizing views, with Areas between Lists and Organize (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, { areas: [{ id: 'area-home', name: 'Home' }] });
    await page.goto('/?view=inbox');

    const viewsIn = (key: string) => page
        .locator(`#sidebar-section-${key} [data-sidebar-item]`)
        .evaluateAll((items) => items.map((item) => item.getAttribute('data-view')));
    await expect.poll(() => viewsIn('focus')).toEqual(['agenda', 'inbox', 'review']);
    expect(await viewsIn('lists')).toEqual(['projects', 'waiting', 'someday']);
    expect(await viewsIn('organize')).toEqual(['calendar', 'contexts', 'reference']);

    const headings = await page.locator('[data-sidebar-section-toggle]').allInnerTexts();
    expect(headings).toEqual(['Focus', 'Lists', 'Areas', 'Organize', 'More']);
    await page.getByRole('group', { name: 'Area filter', exact: true }).getByText('Home', { exact: true }).click();
    await expect(page.locator('[data-sidebar-section-toggle]', { hasText: 'Areas' })).toHaveAttribute('title', 'Area filter: Home');
    expect(new URL(page.url()).searchParams.get('view')).toBe('inbox');
});
