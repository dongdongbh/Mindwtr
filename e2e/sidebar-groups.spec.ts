import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('sidebar groups the daily loop, GTD lists and organizing views under the area filter (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, { areas: [{ id: 'area-home', name: 'Home' }] });
    await page.goto('/?view=inbox');

    const viewsIn = (key: string) => page
        .locator(`#sidebar-section-${key} [data-sidebar-item]`)
        .evaluateAll((items) => items.map((item) => item.getAttribute('data-view')));
    await expect.poll(() => viewsIn('focus')).toEqual(['agenda', 'inbox', 'review']);
    expect(await viewsIn('lists')).toEqual(['projects', 'waiting', 'someday']);
    expect(await viewsIn('organize')).toEqual(['calendar', 'contexts', 'reference']);

    const areaFilter = page.getByRole('button', { name: /^Area filter:/ });
    const filterBox = (await areaFilter.boundingBox())!;
    const focusHeaderBox = (await page.locator('[aria-controls="sidebar-section-focus"]').boundingBox())!;
    expect(filterBox.y + filterBox.height).toBeLessThanOrEqual(focusHeaderBox.y);
    await expect(page.locator('[data-sidebar-footer]').getByRole('button', { name: /^Area filter:/ })).toHaveCount(0);

    await areaFilter.click();
    const options = page.getByRole('group', { name: 'Area filter', exact: true });
    await options.getByText('Home', { exact: true }).click();
    await expect(areaFilter).toHaveAttribute('title', 'Area filter: Home');
});
