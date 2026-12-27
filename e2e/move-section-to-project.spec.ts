import { expect, test } from '@playwright/test';
import { dismissOnboarding } from './seed';

test('moves an existing section with notes and tasks to another project and supports Undo (#1632)', async ({ page }) => {
    await dismissOnboarding(page);
    await page.addInitScript(() => {
        if (localStorage.getItem('mindwtr-data')) return;
        const stamp = '2026-12-04T12:00:00.000Z';
        const base = { createdAt: stamp, updatedAt: stamp, rev: 1, revBy: 'e2e' };
        localStorage.setItem('mindwtr-data', JSON.stringify({
            areas: [],
            people: [],
            settings: { language: 'en', deviceId: 'e2e' },
            projects: [
                { ...base, id: 'p-src', title: 'Source Project', status: 'active', order: 0, color: '#3b82f6', tagIds: [] },
                { ...base, id: 'p-dst', title: 'Destination Project', status: 'active', order: 1, color: '#10b981', tagIds: [] },
                { ...base, id: 'p-arch', title: 'Archived Project', status: 'archived', archivedAt: stamp, order: 2, color: '#64748b', tagIds: [] },
            ],
            sections: [
                { ...base, id: 's-move', projectId: 'p-src', title: 'Phase 2', description: 'Keep these section notes', order: 0 },
                { ...base, id: 's-dst', projectId: 'p-dst', title: 'Existing Section', order: 0 },
            ],
            tasks: [
                { ...base, id: 't-1', title: 'First step', status: 'next', projectId: 'p-src', sectionId: 's-move', order: 0, orderNum: 0, tags: ['#focus'], contexts: [] },
                { ...base, id: 't-2', title: 'Second step', status: 'next', projectId: 'p-src', sectionId: 's-move', order: 1, orderNum: 1, tags: [], contexts: [] },
                { ...base, id: 't-dst', title: 'Existing task', status: 'next', projectId: 'p-dst', sectionId: 's-dst', order: 0, orderNum: 0, tags: [], contexts: [] },
            ],
        }));
    });

    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="p-src"]').click();
    await expect(page.getByText('Phase 2')).toBeVisible();
    await expect(page.getByText('First step')).toBeVisible();

    await page.getByRole('button', { name: /More options: Phase 2/i }).click();
    await page.getByRole('menuitem', { name: /Move to project/i }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const select = dialog.getByRole('combobox');
    await expect(select.locator('option', { hasText: 'Archived Project' })).toHaveCount(0);
    await expect(select.locator('option', { hasText: 'Source Project' })).toHaveCount(0);
    await select.selectOption('p-dst');
    await expect(dialog.getByText('Move "Phase 2" (2 tasks) to Destination Project.')).toBeVisible();

    const workspace = page.locator('[data-project-workspace]');
    await dialog.getByRole('button', { name: /Move to project/i }).click();
    await expect(dialog).toBeHidden();
    await expect(workspace.getByText('Phase 2', { exact: true })).toBeHidden();

    const undoBtn = page.getByRole('button', { name: 'Undo', exact: true });
    await expect(undoBtn).toBeVisible();
    await undoBtn.click();
    await expect(workspace.getByText('Phase 2', { exact: true })).toBeVisible();
    await expect(workspace.getByText('First step', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).sections.find((section: { id: string }) => section.id === 's-move').projectId)).toBe('p-src');

    await page.getByRole('button', { name: /More options: Phase 2/i }).click();
    await page.getByRole('menuitem', { name: /Move to project/i }).click();
    await page.getByRole('dialog').getByRole('combobox').selectOption('p-dst');
    await page.getByRole('dialog').getByRole('button', { name: /Move to project/i }).click();
    await expect(workspace.getByText('Phase 2', { exact: true })).toBeHidden();

    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).sections.find((section: { id: string }) => section.id === 's-move').projectId)).toBe('p-dst');
    await page.reload();
    await page.locator('[data-project-navigation-item][data-project-id="p-dst"]').click();
    await expect(page.getByText('Existing Section')).toBeVisible();
    await expect(page.getByText('Phase 2')).toBeVisible();
    await expect(page.getByText('Keep these section notes')).toBeVisible();
    await expect(page.getByText('First step')).toBeVisible();
    await expect(page.getByText('Second step')).toBeVisible();

    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!));
    const movedSection = persisted.sections.find((s: { id: string }) => s.id === 's-move');
    expect(movedSection.projectId).toBe('p-dst');
    expect(movedSection.order).toBe(1);
    const t1 = persisted.tasks.find((t: { id: string }) => t.id === 't-1');
    const t2 = persisted.tasks.find((t: { id: string }) => t.id === 't-2');
    expect(t1.projectId).toBe('p-dst');
    expect(t1.sectionId).toBe('s-move');
    expect(t2.projectId).toBe('p-dst');
    expect(t2.sectionId).toBe('s-move');
    expect(t1.orderNum).toBeLessThan(t2.orderNum);
});
