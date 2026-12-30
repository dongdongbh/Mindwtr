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
            const editorWidth = presentation === 'inline' ? 1000 : 1280;
            await page.setViewportSize({ width: editorWidth, height: 900 });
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

            await page.setViewportSize({ width: editorWidth, height });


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
            await page.setViewportSize({ width: editorWidth, height: 900 });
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
        await expect.poll(() => page.evaluate(() => localStorage.getItem('mindwtr-data'))).toContain('mindwtr://open?task=target%20%2F%3F');
        await page.reload();
        await source.dblclick();
        await editor.getByTitle('mindwtr://open?task=target%20%2F%3F', { exact: true }).click();
        await expect(page.getByRole('dialog').getByText('Buy train tickets', { exact: true })).toBeVisible();
    });
}

test('the inline editor scrolls with a virtualized list and keeps Save and Cancel pinned (#1302)', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 900 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'a-long-editor', title: 'A long garden plan', status: 'next' },
            ...Array.from({ length: 40 }, (_, index) => ({ id: `filler-${index}`, title: `Filler ${index + 1}`, status: 'next' as const })),
        ],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
    await page.goto('/?view=next');
    await page.getByText('A long garden plan', { exact: true }).dblclick();
    const editor = page.locator('form').filter({ has: page.getByRole('combobox', { name: 'Title', exact: true }) });
    for (const name of [/^Organization/, /^Details/]) {
        const section = editor.getByRole('button', { name });
        if ((await section.getAttribute('aria-expanded')) === 'false') await section.click();
    }
    const layout = await editor.evaluate((form) => {
        const scrollable = (element: Element) => /(auto|scroll)/.test(getComputedStyle(element).overflowY)
            && element.scrollHeight > element.clientHeight + 1;
        const ancestors: Element[] = [];
        for (let node = form.parentElement; node; node = node.parentElement) if (scrollable(node)) ancestors.push(node);
        form.scrollIntoView({ block: 'start' });
        const row = form.closest<HTMLElement>('[data-index]')!;
        const next = document.querySelector(`[data-index="${Number(row.dataset.index) + 1}"]`)!;
        const bar = form.querySelector('[data-editor-actions]')!;
        return {
            scrollers: ancestors.length,
            innerScrollers: [...form.querySelectorAll('*')].filter(scrollable).length,
            formBottom: form.getBoundingClientRect().bottom,
            barBottom: bar.getBoundingClientRect().bottom,
            scrollerBottom: ancestors[0].getBoundingClientRect().bottom,
            rowBottom: row.getBoundingClientRect().bottom,
            nextTop: next.getBoundingClientRect().top,
        };
    });
    expect(layout.scrollers).toBe(1);
    expect(layout.innerScrollers).toBe(0);
    expect(layout.formBottom).toBeGreaterThan(layout.scrollerBottom);
    expect(Math.abs(layout.barBottom - layout.scrollerBottom)).toBeLessThan(2);
    expect(layout.nextTop).toBeGreaterThanOrEqual(layout.rowBottom - 1);
    await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('a short typed due date commits when its row popover closes from an outside click (#1302)', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 720 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'short-date', title: 'Book the plumber', status: 'next' }],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
    await page.goto('/?view=next');
    await page.getByText('Book the plumber', { exact: true }).dblclick();
    await page.getByRole('button', { name: /^Due Date/ }).click();
    await page.getByRole('dialog', { name: 'Due Date' }).getByLabel('Due date', { exact: true }).fill('12/25/27');
    await page.getByText(/^Captured/).click({ position: { x: 20, y: 8 } });
    await expect(page.getByRole('dialog', { name: 'Due Date' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Due Date/ })).toContainText('12/25/2027');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
        ?.find((task: { id: string }) => task.id === 'short-date')?.dueDate)).toContain('2027-12-25');
});

for (const finish of ['nothing', 'Tab', 'Enter']) {
    test(`a click on the page keeps a short due date typed in the list editor and followed by ${finish}`, async ({ page }) => {
        await page.setViewportSize({ width: 1000, height: 720 });
        await dismissOnboarding(page);
        await seedAppData(page, {
            tasks: [{ id: 'short-date', title: 'Book the plumber', status: 'next' }],
            settings: { gtd: { taskEditor: { presentation: 'inline' } } },
        });
        await page.goto('/?view=next');
        await page.getByText('Book the plumber', { exact: true }).dblclick();
        await page.getByRole('button', { name: /^Due Date/ }).click();
        const date = page.getByRole('dialog', { name: 'Due Date' }).getByLabel('Due date', { exact: true });
        await date.fill('12/25/27');
        if (finish !== 'nothing') await date.press(finish);
        await page.getByRole('heading', { name: 'Next Actions' }).click({ position: { x: 3, y: 10 } });
        await expect(page.getByRole('button', { name: /^Due Date/ })).toContainText('12/25/2027');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
            ?.find((task: { id: string }) => task.id === 'short-date')?.dueDate)).toContain('2027-12-25');
    });
}

for (const presentation of ['inline', 'modal']) {
    test(`Save right after a short typed due date stores it in the ${presentation} editor`, async ({ page }) => {
        await page.setViewportSize({ width: presentation === 'inline' ? 1000 : 1400, height: 1500 });
        await dismissOnboarding(page);
        await seedAppData(page, {
            tasks: [{ id: 'save-date', title: 'Book the plumber', status: 'next' }],
            settings: { gtd: { taskEditor: { presentation } } },
        });
        await page.goto('/?view=next');
        await page.getByText('Book the plumber', { exact: true }).dblclick();
        await page.getByRole('button', { name: /^Organization/i }).click();
        await page.getByRole('button', { name: /^Due Date/ }).click();
        await page.getByRole('dialog', { name: 'Due Date' }).getByLabel('Due date', { exact: true }).fill('12/25/27');
        const save = page.getByRole('button', { name: 'Save', exact: true });
        await save.click();
        await expect(save).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
            ?.find((task: { id: string }) => task.id === 'save-date')?.dueDate)).toContain('2027-12-25');
    });
}

test('Ctrl+Enter stores a short due date while the cursor is still in the date field', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 900 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'ctrl-enter-date', title: 'Book the plumber', status: 'next' }],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
    await page.goto('/?view=next');
    await page.getByText('Book the plumber', { exact: true }).dblclick();
    await page.getByRole('button', { name: /^Due Date/ }).click();
    const date = page.getByRole('dialog', { name: 'Due Date' }).getByLabel('Due date', { exact: true });
    await date.fill('12/25/27');
    await date.press('Control+Enter');
    await expect(date).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
        ?.find((task: { id: string }) => task.id === 'ctrl-enter-date')?.dueDate)).toContain('2027-12-25');
});

test('a short due date typed for a project does not reach the project clicked next', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        projects: [{ id: 'garden', title: 'Garden' }, { id: 'kitchen', title: 'Kitchen' }],
        tasks: [{ id: 'seeds', title: 'Order seeds', status: 'next', projectId: 'garden' }, { id: 'tiles', title: 'Order tiles', status: 'next', projectId: 'kitchen' }],
    });
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
    await page.locator('[data-project-workspace]').getByRole('button', { name: 'Details', exact: true }).click();
    await page.getByRole('textbox', { name: 'Due Date', exact: true }).focus();
    await page.keyboard.type('12/25/27');
    await page.locator('[data-project-navigation-item][data-project-id="kitchen"]').click();
    const dueDates = () => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').projects
        .map((project: { title: string; dueDate?: string }) => [project.title, project.dueDate ?? null]));
    await expect.poll(dueDates).toEqual([['Garden', '2027-12-25'], ['Kitchen', null]]);
    await page.waitForTimeout(500);
    expect(await dueDates()).toEqual([['Garden', '2027-12-25'], ['Kitchen', null]]);
});

test('leaving the pop-up editor with a due date that does not exist asks, and Save goes back to the field', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'wrong-date', title: 'Book the plumber', status: 'next' }],
        settings: { gtd: { taskEditor: { presentation: 'modal' } } },
    });
    await page.goto('/?view=next');
    await page.getByText('Book the plumber', { exact: true }).dblclick();
    await page.getByRole('button', { name: /^Due Date/ }).click();
    const date = page.getByRole('dialog', { name: 'Due Date' }).getByLabel('Due date', { exact: true });
    await date.fill('13/45/27');
    await page.mouse.click(4, 880);
    const question = page.getByRole('dialog', { name: 'Unsaved changes' });
    await question.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(date).toBeFocused();
    await expect(date).toHaveValue('13/45/27');
    await page.mouse.click(4, 880);
    await question.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
});

test('a row click right after focusing the empty notes field opens its popover (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'notes-then-row', title: 'Water the beds', status: 'next' }],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
    await page.goto('/?view=next');
    await page.getByText('Water the beds', { exact: true }).dblclick();
    await page.getByRole('textbox', { name: 'Task description', exact: true }).click();
    await page.getByRole('button', { name: /^Due Date/ }).click();
    await expect(page.getByRole('dialog', { name: 'Due Date' })).toBeVisible();
});

test('Status shows labeled buttons when the row has room and icon buttons when it is narrower (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'status-buttons', title: 'Water the beds', status: 'waiting' }],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/?view=waiting');
    await page.getByText('Water the beds', { exact: true }).dblclick();
    const statusButtons = page.getByRole('group', { name: 'Task status' });
    await statusButtons.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(statusButtons.getByRole('button', { name: 'Next', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /^Status/ })).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(statusButtons.getByRole('button', { name: 'Waiting', exact: true })).toBeFocused();

    await page.setViewportSize({ width: 640, height: 900 });
    await expect(statusButtons.getByRole('button', { name: 'Waiting', exact: true })).toHaveText('');
    await expect(statusButtons.getByRole('button', { name: 'Next', exact: true })).toHaveText('Next');
});

test('the Pop-up right column shows Status as icon buttons, and labeled buttons once the divider widens it (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'status-icons', title: 'Water the beds', status: 'waiting' }],
        settings: { gtd: { taskEditor: { presentation: 'modal' } } },
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/?view=waiting');
    await page.getByText('Water the beds', { exact: true }).dblclick();
    const statusButtons = page.getByRole('group', { name: 'Task status' });
    await expect(statusButtons.getByRole('button', { name: 'Waiting', exact: true })).toHaveText('Waiting');
    const next = statusButtons.getByRole('button', { name: 'Next', exact: true });
    await expect(next).toHaveText('');
    await expect(next).toHaveAttribute('title', 'Next');
    await next.click();
    await expect(next).toHaveAttribute('aria-pressed', 'true');
    await expect(next).toHaveText('Next');
    await expect(statusButtons.getByRole('button', { name: 'Waiting', exact: true })).toHaveText('');

    const divider = page.getByTestId('task-editor-column-divider');
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 400, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('[data-fit-row="status"]')).toHaveAttribute('data-fit-mode', 'labeled-stacked');
    await expect(statusButtons.getByRole('button', { name: 'Waiting', exact: true })).toHaveText('Waiting');
    await expect(next).toHaveAttribute('aria-pressed', 'true');
});
