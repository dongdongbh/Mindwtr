import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData, type SeedTask } from './seed';

for (const density of ['comfortable', 'compact', 'condensed']) {
    test(`project completion circle fills on hover and keyboard focus at ${density} density`, async ({ page }, testInfo) => {
        await dismissOnboarding(page);
        await seedAppData(page, {
            projects: [{ id: 'alignment', title: 'Alignment project' }],
            tasks: [{ id: 'alignment-task', title: 'Check completion alignment', status: 'next', projectId: 'alignment' }],
            settings: { appearance: { density } },
        });
        await page.goto('/?view=projects');
        await page.locator('[data-project-navigation-item][data-project-id="alignment"]').click();
        const button = page.locator('[data-task-id="alignment-task"] [data-task-complete]');
        await expect(button).toBeVisible();
        const idleFill = await button.evaluate(element => getComputedStyle(element).backgroundColor);
        for (const state of ['hover', 'focus']) {
            if (state === 'hover') await button.hover();
            else {
                await page.mouse.move(0, 0);
                await page.keyboard.press('Tab');
                await button.focus();
            }
            await expect(button.locator('svg')).toBeHidden();
            await expect(button).not.toHaveCSS('background-color', idleFill);
            if (state === 'focus') {
                expect(await button.evaluate(element => element.matches(':focus-visible'))).toBe(true);
            }
        }
        await button.screenshot({ path: testInfo.outputPath(`completion-${density}.png`) });
    });
}

const completionCircleViews: Array<{ name: string; view: string; task: SeedTask; review?: string }> = [
    { name: 'Inbox', view: 'inbox', task: { title: 'Inbox circle', status: 'inbox' } },
    { name: 'Focus', view: 'agenda', task: { title: 'Focus circle', status: 'next', isFocusedToday: true } },
    { name: 'Next', view: 'next', task: { title: 'Next circle', status: 'next' } },
    { name: 'Waiting', view: 'waiting', task: { title: 'Waiting circle', status: 'waiting' } },
    { name: 'Contexts', view: 'contexts', task: { title: 'Context circle', status: 'next', contexts: ['@desk'] } },
    { name: 'Review', view: 'review', task: { title: 'Review circle', status: 'next' } },
    { name: 'Board', view: 'board', task: { title: 'Board circle', status: 'next' } },
    { name: 'Person', view: 'person:Alex', task: { title: 'Person circle', status: 'waiting', contexts: ['@Alex'] } },
    { name: 'Saved search', view: 'savedSearch:circle-search', task: { title: 'Saved search circle', status: 'next' } },
    { name: 'Daily Review', view: 'review', review: 'Start daily review', task: { title: 'Daily review circle', status: 'next', dueDate: localDateKey(0) } },
    { name: 'Weekly Review', view: 'review', review: 'Start weekly review', task: { title: 'Weekly review circle', status: 'inbox' } },
];

for (const { name, view, task, review } of completionCircleViews) {
    test(`${name} completion circle fills in place on hover and keyboard focus`, async ({ page }, testInfo) => {
        await dismissOnboarding(page);
        await seedAppData(page, {
            tasks: [{ ...task, id: 'circle-task' }],
            settings: { savedSearches: [{ id: 'circle-search', name: 'Circle', query: 'circle' }] },
        });
        await page.goto(`/?view=${encodeURIComponent(view)}`);
        const button = page.locator('[data-task-id="circle-task"] [data-task-complete]').first();
        if (review) {
            await page.getByRole('button', { name: review, exact: true }).click({ timeout: 20_000 });
            for (let step = 0; step < 3 && !(await button.isVisible()); step += 1) {
                await page.getByRole('dialog').getByRole('button', { name: /Next/ }).last().click();
            }
        } else if (view === 'review') {
            await page.getByRole('button', { name: 'All open tasks' }).click();
        }
        await expect(button).toBeVisible({ timeout: 20_000 });
        const circle = button.locator('svg circle');
        const row = page.locator('[data-task-id="circle-task"]').first();
        const boxInRow = async () => {
            const [buttonBox, rowBox] = [await button.boundingBox(), await row.boundingBox()];
            return { x: buttonBox!.x - rowBox!.x, y: buttonBox!.y - rowBox!.y, width: buttonBox!.width, height: buttonBox!.height };
        };
        const idleBox = await boxInRow();
        const idleButtonFill = await button.evaluate(element => getComputedStyle(element).backgroundColor);
        await expect(circle).toHaveCSS('fill', 'none');
        const idleStroke = await circle.evaluate(element => getComputedStyle(element).stroke);
        for (const state of ['hover', 'focus']) {
            if (state === 'hover') {
                await button.hover();
                await expect(circle).toHaveCSS('stroke', idleStroke);
            } else {
                await page.mouse.move(0, 0);
                await page.keyboard.press('Tab');
                await button.focus();
                expect(await button.evaluate(element => element.matches(':focus-visible'))).toBe(true);
            }
            await expect(circle).not.toHaveCSS('fill', 'none');
            await expect(button).toHaveCSS('background-color', idleButtonFill);
            expect(await boxInRow()).toEqual(idleBox);
        }
        await page.mouse.move(0, 0);
        await button.blur();
        await button.hover();
        await expect(circle).not.toHaveCSS('fill', 'none');
        await page.screenshot({ clip: (await row.boundingBox())!, path: testInfo.outputPath(`completion-${name.replace(/[^a-z]/gi, '-').toLowerCase()}.png`) });
    });
}
