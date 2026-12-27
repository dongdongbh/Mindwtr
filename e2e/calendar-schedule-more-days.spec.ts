import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

test('Schedule shows later days after Show more days and starts over on Today', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'near', title: 'Near schedule task', status: 'next', startTime: `${localDateKey(3)}T09:00:00` },
            { id: 'far', title: 'Far schedule task', status: 'next', startTime: `${localDateKey(75)}T09:00:00` },
        ],
        settings: { language: 'en', timeFormat: '24h' },
    });
    await page.goto('/?view=calendar');
    await page.getByRole('button', { name: 'Schedule', exact: true }).first().click();
    await expect(page.getByText('Near schedule task')).toBeVisible();
    await expect(page.getByText('Far schedule task')).toHaveCount(0);

    const more = page.getByRole('button', { name: 'Show more days', exact: true });
    await more.click();
    const far = page.getByText('Far schedule task');
    await expect(far).toBeVisible();
    await far.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('schedule-after-show-more.png'), fullPage: true });

    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.getByText('Far schedule task')).toHaveCount(0);
    await expect(more).toBeVisible();
});
