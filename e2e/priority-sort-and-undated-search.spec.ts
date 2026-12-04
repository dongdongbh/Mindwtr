import { expect, test } from '@playwright/test';
import { dismissOnboarding } from './seed';

test('sorts project and history tasks by priority and filters undated inbox tasks via date:none', async ({ page }) => {
    await dismissOnboarding(page);
    await page.addInitScript(() => {
        const stamp = '2026-12-01T12:00:00.000Z';
        const base = { createdAt: stamp, updatedAt: stamp, tags: [], contexts: [] };
        localStorage.setItem('mindwtr-data', JSON.stringify({
            tasks: [
                { ...base, id: 'proj-low', title: 'Project Low', status: 'next', projectId: 'p1', priority: 'low' },
                { ...base, id: 'proj-urgent', title: 'Project Urgent', status: 'next', projectId: 'p1', priority: 'urgent' },
                { ...base, id: 'done-low', title: 'Done Low', status: 'done', priority: 'low', completedAt: '2026-12-01T10:00:00.000Z' },
                { ...base, id: 'done-urgent', title: 'Done Urgent', status: 'done', priority: 'urgent', completedAt: '2026-12-01T09:00:00.000Z' },
                { ...base, id: 'arch-low', title: 'Archived Low', status: 'archived', priority: 'low', completedAt: '2026-12-01T10:00:00.000Z' },
                { ...base, id: 'arch-urgent', title: 'Archived Urgent', status: 'archived', priority: 'urgent', completedAt: '2026-12-01T09:00:00.000Z' },
                { ...base, id: 'inbox-undated', title: 'Undated Inbox Item', status: 'inbox' },
                { ...base, id: 'inbox-dated', title: 'Dated Inbox Item', status: 'inbox', dueDate: '2026-12-10' },
            ],
            projects: [
                { ...base, id: 'p1', title: 'Alpha Project', status: 'active', color: '#3b82f6', order: 0, tagIds: [] },
            ],
            sections: [],
            areas: [],
            people: [],
            settings: {
                gtd: { autoArchiveDays: 0 },
                features: { priorities: true },
                savedSearches: [
                    { id: 'undated-inbox', name: 'Undated Inbox', query: 'status:inbox date:none' },
                ],
            },
        }));
    });

    const selectSortPriority = async () => {
        await page.getByRole('combobox', { name: 'Sort' }).click();
        await page.getByRole('option', { name: 'Priority', exact: true }).click();
    };

    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="p1"]').click();
    await expect(page.locator('[data-task-id="proj-low"]')).toBeVisible();
    await selectSortPriority();
    await expect.poll(async () => {
        const ids = await page.locator('[data-task-id]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-task-id')));
        return ids.slice(0, 2);
    }).toEqual(['proj-urgent', 'proj-low']);

    await page.goto('/?view=done');
    await expect(page.locator('[data-task-id="done-low"]')).toBeVisible();
    await selectSortPriority();
    await expect.poll(async () => {
        const ids = await page.locator('[data-task-id]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-task-id')));
        return ids.slice(0, 2);
    }).toEqual(['done-urgent', 'done-low']);

    await page.goto('/?view=archived');
    await expect(page.locator('[data-task-id="arch-low"]')).toBeVisible();
    await selectSortPriority();
    await expect.poll(async () => {
        const ids = await page.locator('[data-task-id]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-task-id')));
        return ids.slice(0, 2);
    }).toEqual(['arch-urgent', 'arch-low']);

    await page.getByRole('button', { name: 'Undated Inbox', exact: true }).click();
    await expect(page.locator('[data-task-id="inbox-undated"]')).toBeVisible();
    await expect(page.locator('[data-task-id="inbox-dated"]')).toHaveCount(0);
});
