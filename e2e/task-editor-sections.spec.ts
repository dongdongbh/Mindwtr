import { expect, test, type Locator } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

async function sectionGeometry(header: Locator) {
    return header.evaluate((button) => {
        const section = button.parentElement!;
        let top = 0;
        let bottom = window.innerHeight;
        let availableHeight = window.innerHeight;
        for (let parent = section.parentElement; parent; parent = parent.parentElement) {
            if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)) {
                const rect = parent.getBoundingClientRect();
                top = Math.max(top, rect.top + parent.clientTop);
                bottom = Math.min(bottom, rect.top + parent.clientTop + parent.clientHeight);
                availableHeight = Math.min(availableHeight, parent.clientHeight);
            }
        }
        const rect = section.getBoundingClientRect();
        const headerRect = button.getBoundingClientRect();
        return {
            fits: rect.height <= availableHeight,
            sectionVisible: rect.top >= top - 1 && rect.bottom <= bottom + 1,
            headerVisible: headerRect.top >= top - 1 && headerRect.bottom <= bottom + 1,
            headerHeight: headerRect.height,
            top, bottom, availableHeight, sectionTop: rect.top, sectionBottom: rect.bottom,
        };
    });
}

for (const presentation of ['inline', 'modal']) {
    for (const height of presentation === 'modal' ? [900, 500, 300] : [900, 500]) {
        test(`${presentation} editor sections at ${height}px`, async ({ page }, testInfo) => {
            await page.setViewportSize({ width: 1280, height: 900 });
            await dismissOnboarding(page);
            await seedAppData(page, {
                tasks: [{ id: 'editor-task', title: 'Plan the garden', status: 'inbox', startTime: localDateKey(7) }],
                settings: { gtd: { taskEditor: { presentation } } },
            });
            await page.goto('/');
            await page.locator('[data-sidebar-item][data-view="inbox"]').click();
            await page.getByText('Plan the garden', { exact: true }).dblclick();
            const editor = page.locator('form').filter({ has: page.getByRole('combobox', { name: 'Title', exact: true }) });
            const scheduling = editor.getByRole('button', { name: /^Scheduling/ });
            const details = editor.getByRole('button', { name: /^Details/ });
            const detailsDefaultExpanded = presentation === 'modal' ? 'true' : 'false';
            await expect(scheduling).toHaveAttribute('aria-expanded', 'true');
            await expect(details).toHaveAttribute('aria-expanded', detailsDefaultExpanded);


            await scheduling.click();
            await editor.getByRole('combobox', { name: 'Title', exact: true }).fill('Plan the spring garden');
            await expect(scheduling).toHaveAttribute('aria-expanded', 'false');

            await page.setViewportSize({ width: 1280, height });


            expect((await sectionGeometry(details)).headerHeight).toBeGreaterThanOrEqual(40);
            if (presentation === 'modal') {
                await details.click({ position: { x: 10, y: 3 } });
                await expect(details).toHaveAttribute('aria-expanded', 'false');
            }
            await details.click({ position: { x: 10, y: 3 } });
            await expect(details).toHaveAttribute('aria-expanded', 'true');
            await expect.poll(async () => {
                const geometry = await sectionGeometry(details);
                return geometry.fits ? geometry.sectionVisible : geometry.headerVisible;
            }).toBe(true);
            await expect(details).toBeFocused();
            await page.screenshot({ path: testInfo.outputPath(`${presentation}-${height}-details.png`) });


            await details.press('Space');
            await scheduling.focus();
            await scheduling.press('Enter');
            await expect(scheduling).toHaveAttribute('aria-expanded', 'true');
            await expect.poll(async () => {
                const geometry = await sectionGeometry(scheduling);
                return geometry.fits ? geometry.sectionVisible : geometry.headerVisible;
            }).toBe(true);
            await expect(scheduling).toBeFocused();
            await editor.getByRole('button', { name: 'Save', exact: true }).click();
            await page.setViewportSize({ width: 1280, height: 900 });
            await expect(page.getByText('Plan the spring garden', { exact: true })).toBeVisible();
            await page.getByText('Plan the spring garden', { exact: true }).dblclick();
            await expect(scheduling).toHaveAttribute('aria-expanded', 'true');
            await expect(details).toHaveAttribute('aria-expanded', detailsDefaultExpanded);
            await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
        });
    }
}

for (const presentation of ['inline', 'modal']) {
    test(`${presentation} populated attachments stay within the editor scroll area`, async ({ page }) => {
        await page.setViewportSize({ width: 800, height: 700 });
        await dismissOnboarding(page);
        await seedAppData(page, {
            tasks: [{
                id: 'attachment-task', title: 'Read the garden plan', status: 'inbox',
                attachments: [
                    { id: 'plan-link', kind: 'link', title: 'Garden plan', uri: 'https://example.invalid/garden', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
                    { id: 'plan-file', kind: 'file', title: 'Garden notes.txt', uri: '/synthetic/garden-notes.txt', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
                ],
            }],
            settings: { gtd: { taskEditor: { presentation } } },
        });
        await page.goto('/');
        await page.locator('[data-sidebar-item][data-view="inbox"]').click();
        await page.getByText('Read the garden plan', { exact: true }).dblclick();
        const editor = page.locator('form').filter({ has: page.getByRole('combobox', { name: 'Title', exact: true }) });
        const details = editor.getByRole('button', { name: /^Details/ });
        await expect(details).toHaveAttribute('aria-expanded', 'true');
        await expect(editor.getByRole('button', { name: 'Garden plan', exact: true })).toBeVisible();
        await expect(editor.getByRole('button', { name: 'Garden notes.txt', exact: true })).toBeVisible();

        const horizontalOverflow = () => editor.evaluate((form) => (
            [...form.querySelectorAll<HTMLElement>('*')]
                .filter((element) => /(auto|scroll)/.test(getComputedStyle(element).overflowX))
                .map((element) => element.scrollWidth - element.clientWidth)
                .filter((overflow) => overflow > 0)
        ));
        for (const width of [800, 1280, 400]) {
            await page.setViewportSize({ width, height: 700 });
            await expect.poll(horizontalOverflow).toEqual([]);
            await expect(editor.getByRole('button', { name: 'Add file', exact: true })).toBeVisible();
            await expect(editor.getByRole('button', { name: 'Add link', exact: true })).toBeVisible();
        }
        await details.click();
        await expect(details).toHaveAttribute('aria-expanded', 'false');
        await details.click();
        await expect.poll(horizontalOverflow).toEqual([]);
        await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    });
}

for (const presentation of ['inline', 'modal']) {
    test(`a saved Mindwtr attachment opens a task outside the selected Area from the ${presentation} editor`, async ({ page }) => {
        await dismissOnboarding(page);
        await seedAppData(page, {
            areas: [{ id: 'work', name: 'Work' }, { id: 'home', name: 'Home' }],
            tasks: [
                { id: 'source', title: 'Plan a visit', status: 'next', areaId: 'work' },
                { id: 'target /?', title: 'Buy train tickets', status: 'next', areaId: 'home' },
            ],
            settings: { filters: { areaIds: ['work'] }, gtd: { taskEditor: { presentation } } },
        });
        await page.goto('/?view=next');
        const source = page.getByText('Plan a visit', { exact: true });
        await expect(page.getByText('Buy train tickets', { exact: true })).toHaveCount(0);
        await source.dblclick();
        const editor = page.locator('form').filter({ has: page.getByRole('combobox', { name: 'Title', exact: true }) });
        if (presentation === 'inline') {
            await editor.getByRole('button', { name: /^Details/ }).click();
        }
        await editor.getByRole('button', { name: 'Add link', exact: true }).click();
        const prompt = page.getByRole('dialog', { name: 'Add link' });
        await prompt.getByRole('textbox').fill('mindwtr://open?task=target%20%2F%3F');
        await prompt.getByRole('button', { name: 'Save', exact: true }).click();
        await editor.getByRole('button', { name: 'Save', exact: true }).click();
        await page.reload();
        await source.dblclick();
        await editor.getByTitle('mindwtr://open?task=target%20%2F%3F', { exact: true }).click();
        await expect(page.getByRole('dialog').getByText('Buy train tickets', { exact: true })).toBeVisible();
    });
}
