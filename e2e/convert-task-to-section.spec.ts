import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding } from './seed';

const seedTallProject = async (page: Page) => {
    await page.addInitScript(() => {
        if (localStorage.getItem('mindwtr-data')) return;
        const stamp = '2026-12-06T12:00:00.000Z';
        const base = { createdAt: stamp, updatedAt: stamp, rev: 1, revBy: 'e2e' };
        const sections = ['Kitchen', 'Bathroom', 'Garden'].map((title, order) => ({ ...base, id: `s-${order}`, projectId: 'p-home', title, order }));
        const filler = sections.flatMap((section) => Array.from({ length: 8 }, (_, index) => ({
            ...base, id: `${section.id}-t-${index}`, title: `${section.title} job ${index + 1}`, status: 'next', projectId: 'p-home',
            sectionId: section.id, order: index, orderNum: index, tags: [], contexts: [],
        })));
        localStorage.setItem('mindwtr-data', JSON.stringify({
            areas: [],
            people: [],
            settings: { language: 'en', deviceId: 'e2e' },
            projects: [{ ...base, id: 'p-home', title: 'Home', status: 'active', order: 0, color: '#10b981', tagIds: [] }],
            sections,
            tasks: [
                { ...base, id: 't-source', title: 'Plan the move', description: 'Moving day is in March', status: 'next', isFocusedToday: true,
                    projectId: 'p-home', order: 0, orderNum: 0, tags: [], contexts: [],
                    checklist: [{ id: 'c-1', title: 'Book the van', isCompleted: false }, { id: 'c-2', title: 'Pack books', isCompleted: true }] },
                ...filler,
            ],
        }));
    });
};

const expectRevealedSection = async (page: Page) => {
    const header = page.locator('[data-project-workspace] [data-section-id][data-highlighted="true"]');
    await expect(header).toContainText('Plan the move');
    await expect(header).toBeInViewport();
    await expect(page.getByText('Created section "Plan the move" in Home')).toBeVisible();
    return header;
};

const convertOpenTask = async (page: Page) => {
    await page.getByText('Plan the move', { exact: true }).first().dblclick();
    await page.getByRole('button', { name: 'Convert to Section', exact: true }).click();
};

test.describe('Convert to Section reveals the new section', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 720 });
        await dismissOnboarding(page);
        await seedTallProject(page);
    });

    test('from Focus it opens the project at the new section, and Undo brings the task back', async ({ page }, testInfo) => {
        await page.goto('/?view=agenda');
        await convertOpenTask(page);
        await expectRevealedSection(page);
        await page.screenshot({ path: testInfo.outputPath('from-focus.png') });

        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        const workspace = page.locator('[data-project-workspace]');
        await expect(workspace.locator('[data-task-id="t-source"]')).toBeVisible();
        await expect(workspace.locator('[data-section-id]')).toHaveCount(3);
        await expect.poll(() => page.evaluate(() => {
            const tasks: Array<{ id: string; title: string; deletedAt?: string; purgedAt?: string }> = JSON.parse(localStorage.getItem('mindwtr-data')!).tasks;
            return {
                sourceDeleted: Boolean(tasks.find((task) => task.id === 't-source')?.deletedAt),
                checklistTasksLeft: tasks.filter((task) => ['Book the van', 'Pack books'].includes(task.title) && !task.purgedAt).length,
            };
        })).toEqual({ sourceDeleted: false, checklistTasksLeft: 0 });
    });

    test('from the project view it scrolls to the new section at the bottom of a tall project', async ({ page }, testInfo) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto('/?view=projects');
        await page.locator('[data-project-navigation-item][data-project-id="p-home"]').click();
        await convertOpenTask(page);
        const sectionId = await (await expectRevealedSection(page)).getAttribute('data-section-id');
        await page.screenshot({ path: testInfo.outputPath('from-project.png') });
        await expect(page.locator(`[data-section-id="${sectionId}"]`)).not.toHaveAttribute('data-highlighted', 'true', { timeout: 6000 });
    });
});
