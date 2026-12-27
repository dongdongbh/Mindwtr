import { expect, test } from '@playwright/test';
import { dismissOnboarding } from './seed';

test('converts a section into a project in the same area and supports Undo (#1288)', async ({ page }) => {
    await dismissOnboarding(page);
    await page.addInitScript(() => {
        if (localStorage.getItem('mindwtr-data')) return;
        const stamp = '2026-12-06T12:00:00.000Z';
        const base = { createdAt: stamp, updatedAt: stamp, rev: 1, revBy: 'e2e' };
        localStorage.setItem('mindwtr-data', JSON.stringify({
            areas: [{ ...base, id: 'a-home', name: 'Home', order: 0, color: '#10b981' }],
            people: [],
            settings: { language: 'en', deviceId: 'e2e' },
            projects: [
                { ...base, id: 'p-src', title: 'Renovation', status: 'active', areaId: 'a-home', order: 0, color: '#10b981', tagIds: [] },
            ],
            sections: [
                { ...base, id: 's-conv', projectId: 'p-src', title: 'Kitchen', description: 'Measure before ordering', order: 0 },
                { ...base, id: 's-stay', projectId: 'p-src', title: 'Bathroom', order: 1 },
            ],
            tasks: [
                { ...base, id: 't-2', title: 'Order tiles', status: 'waiting', projectId: 'p-src', sectionId: 's-conv', order: 5, orderNum: 5, tags: [], contexts: [] },
                { ...base, id: 't-1', title: 'Measure walls', status: 'next', projectId: 'p-src', sectionId: 's-conv', order: 2, orderNum: 2, tags: ['#diy'], contexts: [] },
                { ...base, id: 't-stay', title: 'Fix grout', status: 'next', projectId: 'p-src', sectionId: 's-stay', order: 0, orderNum: 0, tags: [], contexts: [] },
            ],
        }));
    });

    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="p-src"]').click();
    const workspace = page.locator('[data-project-workspace]');
    await expect(workspace.getByText('Kitchen', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /More options: Kitchen/i }).click();
    await page.getByRole('menuitem', { name: /Convert to project/i }).click();
    await expect(page.getByText('Made "Kitchen" a project (2 tasks)')).toBeVisible();
    await expect(workspace.getByText('Kitchen', { exact: true })).toBeHidden();
    await expect(workspace.getByText('Fix grout', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(workspace.getByText('Kitchen', { exact: true })).toBeVisible();
    await expect(workspace.getByText('Measure walls', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).sections.find((section: { id: string }) => section.id === 's-conv').deletedAt)).toBeFalsy();

    await page.getByRole('button', { name: /More options: Kitchen/i }).click();
    await page.getByRole('menuitem', { name: /Convert to project/i }).click();
    await expect(workspace.getByText('Kitchen', { exact: true })).toBeHidden();

    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).sections.find((section: { id: string }) => section.id === 's-conv').deletedAt)).toBeTruthy();
    await page.reload();
    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!));
    const live = persisted.projects.filter((p: { title: string; deletedAt?: string }) => p.title === 'Kitchen' && !p.deletedAt);
    expect(live).toHaveLength(1);
    const created = live[0];
    expect(created).toMatchObject({ areaId: 'a-home', status: 'active', supportNotes: 'Measure before ordering' });
    expect(persisted.sections.find((s: { id: string }) => s.id === 's-conv').deletedAt).toBeTruthy();
    const t1 = persisted.tasks.find((t: { id: string }) => t.id === 't-1');
    const t2 = persisted.tasks.find((t: { id: string }) => t.id === 't-2');
    expect([t1.projectId, t1.sectionId, t2.projectId, t2.sectionId]).toEqual([created.id, undefined, created.id, undefined]);
    expect(t2.status).toBe('waiting');
    expect(t1.orderNum).toBeLessThan(t2.orderNum);

    await page.locator(`[data-project-navigation-item][data-project-id="${created.id}"]`).click();
    await expect(workspace.getByText('Measure walls', { exact: true })).toBeVisible();
});
