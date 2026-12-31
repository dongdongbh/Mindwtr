import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData, seedTasks } from './seed';

type Density = 'comfortable' | 'compact' | 'condensed';
type TextSize = 'small' | 'default' | 'large' | 'extra-large';

const open = async (page: Page, view: string, options: {
    width?: number;
    height?: number;
    density?: Density;
    textSize?: TextSize;
    language?: string;
    waitFor?: string;
} = {}) => {
    const { width = 1200, height = 800, density = 'comfortable', textSize = 'default', language = 'en' } = options;
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => localStorage.removeItem('mindwtr-data'));
    await dismissOnboarding(page);
    await page.addInitScript(([size, locale]) => {
        localStorage.setItem('mindwtr-text-size', size);
        localStorage.setItem('mindwtr-language', locale);
    }, [textSize, language] as const);
    await seedAppData(page, {
        tasks: [
            { id: 'starred', title: 'Call the plumber', status: 'next', isFocusedToday: true },
            ...seedTasks('Next step', 4, { status: 'next', projectId: 'workshop' }),
            ...seedTasks('Loose thought', 4, { status: 'inbox' }),
            ...seedTasks('Reply', 2, { status: 'waiting' }),
            { id: 'errand', title: 'Pick up the parcel', status: 'next', contexts: ['@errands'], description: 'At the counter' },
        ],
        projects: [
            { id: 'workshop', title: 'Spring workshop series' },
            { id: 'garden', title: 'Vegetable garden' },
        ],
        settings: { appearance: { density, textSize } },
    });
    await page.goto(`/?view=${view}`);
    await expect(page.locator(options.waitFor ?? '[data-page-title]').first()).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
};

const VIEWS = ['agenda', 'inbox', 'next', 'waiting', 'projects', 'contexts', 'board', 'review', 'calendar', 'timeline', 'done', 'archived', 'trash', 'settings'];

for (const width of [1200, 2560]) {
    test(`the page title has one place and one size in every view (${width} px)`, async ({ page }) => {
        test.slow();
        const places: Record<string, unknown> = {};
        for (const view of VIEWS) {
            await open(page, view, { width });
            places[view] = await page.locator('[data-page-title]').first().evaluate((title) => {
                const { x, y } = title.getBoundingClientRect();
                const { fontSize, fontWeight } = getComputedStyle(title);
                return { x: Math.round(x), y: Math.round(y), fontSize, fontWeight };
            });
        }
        expect(places).toEqual(Object.fromEntries(VIEWS.map((view) => [view, { ...places.agenda as object, fontSize: '24px', fontWeight: '600' }])));
    });
}

for (const language of ['en', 'de', 'ar']) {
    test(`toolbar buttons turn into named icons before they wrap (${language})`, async ({ page }) => {
        for (const view of ['agenda', 'inbox', 'next']) {
            await open(page, view, { textSize: 'extra-large', language });
            const rows = page.locator('main .toolbar-row').filter({ has: page.getByRole('combobox') });
            await expect(rows).toHaveCount(1);
            const controls = await rows.locator('button').evaluateAll((buttons) => buttons.map((button) => {
                const box = button.getBoundingClientRect();
                return {
                    middle: Math.round(box.y + box.height / 2),
                    whole: button.scrollWidth <= button.clientWidth,
                    named: Boolean(button.getAttribute('aria-label') || button.textContent?.trim()) && Boolean(button.title),
                    inside: box.x >= 0 && box.right <= window.innerWidth,
                };
            }));
            expect(new Set(controls.map((control) => control.middle)).size, view).toBe(1);
            expect(controls.every((control) => control.named && control.whole && control.inside), view).toBe(true);
        }
    });
}

const ROW_HEIGHTS: Record<Density, { plain: number; details: number }> = {
    comfortable: { plain: 60, details: 80 },
    compact: { plain: 46, details: 64 },
    condensed: { plain: 36, details: 52 },
};

for (const density of ['comfortable', 'compact', 'condensed'] as const) {
    test(`task rows follow the ${density} density and share one centre line`, async ({ page }) => {
        await open(page, 'next', { density });
        const row = page.locator('main [data-task-id="next-step-1"]');
        await expect(row).toBeVisible();
        const measured = await row.evaluate((element) => {
            const middle = (selector: string) => {
                const box = element.querySelector(selector)!.getBoundingClientRect();
                return box.y + box.height / 2;
            };
            return {
                height: element.getBoundingClientRect().height,
                circle: middle('[data-task-complete]'),
                title: middle('.task-item-display__title'),
                status: middle('[role="combobox"]'),
            };
        });
        expect(measured.height).toBe(ROW_HEIGHTS[density].plain);
        expect(Math.abs(measured.circle - measured.title)).toBeLessThanOrEqual(1);
        expect(Math.abs(measured.status - measured.title)).toBeLessThanOrEqual(1);

        await open(page, 'waiting', { density, waitFor: 'main [data-task-id="reply-1"]' });
        const heights = await page.locator('main [data-task-id="reply-1"]').evaluate((element) => ({
            row: element.getBoundingClientRect().height,
            smallestTarget: Math.min(...[...element.querySelectorAll('button:not(.sr-only)')].map((button) => {
                const { width, height } = button.getBoundingClientRect();
                return Math.min(width, height);
            })),
        }));
        expect(heights.row).toBe(ROW_HEIGHTS[density].details);
        expect(heights.smallestTarget).toBeGreaterThanOrEqual(24);
    });
}

test('a status badge that repeats the list name waits for the pointer or the keyboard', async ({ page }) => {
    await open(page, 'waiting');
    const row = page.locator('main [data-task-id="reply-2"]');
    const status = row.getByRole('combobox');
    const title = row.locator('.task-item-display__title');
    await page.mouse.move(0, 0);
    await expect(status).toHaveCSS('opacity', '0');
    const resting = await title.boundingBox();
    await row.hover();
    await expect(status).toHaveCSS('opacity', '1');
    expect(await title.boundingBox()).toEqual(resting);
    await page.mouse.move(0, 0);
    await expect(status).toHaveCSS('opacity', '0');
    await row.locator('[data-task-view-toggle]').focus();
    await expect(status).toHaveCSS('opacity', '1');

    await open(page, 'contexts', { waitFor: 'main [data-task-id="errand"]' });
    await page.mouse.move(0, 0);
    await expect(page.locator('main [data-task-id="errand"]').getByRole('combobox')).toHaveCSS('opacity', '1');
});

test('Focus keeps the same columns in its card and its lists', async ({ page }) => {
    await open(page, 'agenda');
    const columns = async (id: string) => page.locator(`main [data-task-id="${id}"]`).evaluate((row) => ({
        circle: Math.round(row.querySelector('[data-task-complete]')!.getBoundingClientRect().x),
        title: Math.round(row.querySelector('.task-item-display__title')!.getBoundingClientRect().x),
        star: Math.round(row.querySelector('[data-focus-toggle]')!.getBoundingClientRect().x),
    }));
    expect(await columns('starred')).toEqual(await columns('next-step-1'));
    const first = await page.locator('main [data-task-id="starred"]').boundingBox();
    expect(first!.y).toBeLessThanOrEqual(170);
});

test('Inbox keeps its start buttons beside the title and its tasks high on the page', async ({ page }) => {
    for (const [density, highest] of [['comfortable', 270], ['compact', 250], ['condensed', 240]] as const) {
        await open(page, 'inbox', { density });
        const title = await page.locator('[data-page-title]').boundingBox();
        const process = await page.getByRole('button', { name: /Process Inbox/ }).boundingBox();
        const sweep = await page.getByRole('button', { name: 'Mind Sweep' }).boundingBox();
        expect(Math.abs(title!.y + title!.height / 2 - process!.y - process!.height / 2)).toBeLessThanOrEqual(1);
        expect(sweep!.y).toBe(process!.y);
        expect(sweep!.height).toBe(process!.height);
        const first = await page.locator('main [data-task-id^="loose-thought"]').first().boundingBox();
        expect(first!.y).toBeLessThanOrEqual(highest);
    }
});

test('the quick-add help shows with the add field and moves no task', async ({ page }) => {
    await open(page, 'inbox');
    const field = page.locator('main').getByRole('combobox', { name: 'Add Task' });
    const help = page.getByRole('button', { name: 'Quick Add syntax help' });
    const task = page.locator('main [data-task-id^="loose-thought"]').first();
    await expect(help).toBeHidden();
    const resting = await task.boundingBox();
    await field.focus();
    await expect(help).toBeVisible();
    expect(await task.boundingBox()).toEqual(resting);
    await help.click();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(help).toBeVisible();
    await field.blur();
    await expect(help).toBeHidden();
});

const PROJECT_ROWS: Record<Density, { height: number; firstTask: number }> = {
    comfortable: { height: 44, firstTask: 300 },
    compact: { height: 36, firstTask: 285 },
    condensed: { height: 30, firstTask: 280 },
};

for (const density of ['comfortable', 'compact', 'condensed'] as const) {
    test(`the project list and the project page follow the ${density} density`, async ({ page }) => {
        await open(page, 'projects', { density });
        const rows = page.locator('[data-project-navigation-item]');
        await expect(rows).toHaveCount(2);
        const boxes = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().y));
        expect(boxes[1] - boxes[0]).toBe(PROJECT_ROWS[density].height);
        const name = page.getByTitle('Spring workshop series');
        expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

        await rows.first().click();
        const task = page.locator('[data-project-workspace] [data-task-id^="next-step"]').first();
        await expect(task).toBeVisible();
        expect((await task.boundingBox())!.y).toBeLessThanOrEqual(PROJECT_ROWS[density].firstTask);
        const heights = await page.locator('[data-project-task-toolbar-row]').locator('input, button').evaluateAll((controls) => (
            controls.map((control) => control.getBoundingClientRect().height)
        ));
        expect(new Set(heights)).toEqual(new Set([32]));
    });
}

test('the project list grows with the text size', async ({ page }) => {
    await open(page, 'projects', { width: 1920, textSize: 'extra-large' });
    await expect(page.locator('[data-project-navigation-root]')).toHaveJSProperty('offsetWidth', 400);
});

test('a narrow list gives the whole row to the task title', async ({ page }) => {
    await open(page, 'next', { width: 560, waitFor: 'main [data-task-id="next-step-1"]' });
    await page.mouse.move(0, 0);
    const widths = await page.locator('main [data-task-id="next-step-1"]').evaluate((row) => ({
        row: row.querySelector('.task-item-display__main')!.getBoundingClientRect().right,
        title: row.querySelector('.task-item-display__title')!.getBoundingClientRect().right,
    }));
    expect(widths.row - widths.title).toBeLessThanOrEqual(4);
});

const BOARD_CARDS: Record<Density, { gap: number; tallest: number }> = {
    comfortable: { gap: 8, tallest: 56 },
    compact: { gap: 6, tallest: 48 },
    condensed: { gap: 4, tallest: 40 },
};

for (const density of ['comfortable', 'compact', 'condensed'] as const) {
    test(`board cards have an edge and an even gap in the ${density} density`, async ({ page }) => {
        await open(page, 'board', { density });
        const column = page.getByRole('list', { name: 'Inbox tasks list' });
        const cards = await column.getByRole('listitem').evaluateAll((items) => items.map((item) => {
            const { top, bottom, height } = item.getBoundingClientRect();
            return { top, bottom, height, border: getComputedStyle(item).borderTopWidth };
        }));
        expect(cards).toHaveLength(4);
        expect(cards[1].top - cards[0].bottom).toBe(BOARD_CARDS[density].gap);
        for (const card of cards) {
            expect(card.border).toBe('1px');
            expect(card.height).toBeLessThanOrEqual(BOARD_CARDS[density].tallest);
        }
    });
}

const SIDEBAR_ROWS: Record<Density, number> = { comfortable: 40, compact: 34, condensed: 30 };

for (const density of ['comfortable', 'compact', 'condensed'] as const) {
    test(`sidebar rows follow the ${density} density`, async ({ page }) => {
        await open(page, 'inbox', { density });
        const top = async (view: string) => (await page.locator(`[data-sidebar-item][data-view="${view}"]`).boundingBox())!;
        const [focus, inbox] = [await top('agenda'), await top('inbox')];
        expect(inbox.y - focus.y).toBe(SIDEBAR_ROWS[density]);
        expect(inbox.height).toBeGreaterThanOrEqual(28);
    });
}

for (const colorScheme of ['light', 'dark'] as const) {
    test(`the sidebar shows that more views follow, until the last one is in view (${colorScheme})`, async ({ page }) => {
        await page.addInitScript((theme) => localStorage.setItem('mindwtr-theme', theme), colorScheme);
        await open(page, 'inbox', { textSize: 'extra-large' });
        const scroller = page.locator('[data-sidebar-scroll]');
        const column = Math.round((await scroller.boundingBox())!.width * 0.7);
        const edgeContrast = async (edge: 'top' | 'bottom') => {
            const box = (await scroller.boundingBox())!;
            const y = edge === 'top' ? box.y : box.y + box.height - 12;
            const png = await page.screenshot({ clip: { x: box.x + column, y, width: 1, height: 12 } });
            return page.evaluate(async (data) => {
                const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
                const context = new OffscreenCanvas(1, 12).getContext('2d')!;
                context.drawImage(image, 0, 0);
                const reds = Array.from({ length: 12 }, (_, row) => context.getImageData(0, row, 1, 1).data[0]);
                return Math.max(...reds) - Math.min(...reds);
            }, png.toString('base64'));
        };
        expect(await edgeContrast('bottom')).toBeGreaterThanOrEqual(8);
        expect(await edgeContrast('top')).toBeLessThanOrEqual(2);
        await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
        await expect.poll(() => edgeContrast('bottom')).toBeLessThanOrEqual(2);
        expect(await edgeContrast('top')).toBeGreaterThanOrEqual(8);
    });
}

test('the width that an earlier version saved for the project list still shows whole names', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('mindwtr:projects:sidebarWidth', '304'));
    await open(page, 'projects');
    await expect(page.locator('[data-project-navigation-root]')).toHaveJSProperty('offsetWidth', 304);
    expect(await page.getByTitle('Spring workshop series').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

for (const language of ['en', 'de']) {
    test(`a project keeps its title beside its buttons, and its tools in one row, with large text (${language})`, async ({ page }) => {
        await open(page, 'projects', { textSize: 'extra-large', language });
        expect(await page.getByTitle('Spring workshop series').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await page.locator('[data-project-navigation-item]').first().click();
        const task = page.locator('[data-project-workspace] [data-task-id^="next-step"]').first();
        await expect(task).toBeVisible();
        for (const row of ['.project-details-header .toolbar-row', '[data-project-task-toolbar-row]']) {
            const tops = await page.locator(row).locator('textarea, input, button').evaluateAll((controls) => (
                controls.map((control) => control.getBoundingClientRect().y)
            ));
            expect(tops.length).toBeGreaterThanOrEqual(4);
            expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
        }
        await expect(page.locator('[data-project-workspace] [data-add-task-trigger]').first()).toHaveAccessibleName(/./);
    });
}

test('a longer sort value first drops the words Sort and Group, and an icon still says a value that is not the default', async ({ page }) => {
    await open(page, 'agenda', { width: 1150 });
    const row = page.locator('main header .toolbar-row');
    const sort = row.getByRole('combobox', { name: /^Sort/ });
    await sort.click();
    await page.locator('[role="option"][data-value="due"]').click();
    await expect(row).toHaveAttribute('data-tight', 'names');
    await expect(sort.getByText('Due date', { exact: true })).toBeInViewport();
    await expect(sort.getByText('Sort', { exact: true })).toBeHidden();
    await expect(sort).toHaveAccessibleName('Sort: Due date');
    await expect(sort).toHaveAttribute('title', 'Sort: Due date');

    await page.setViewportSize({ width: 1070, height: 800 });
    await expect(row).toHaveAttribute('data-tight', 'icons');
    await expect(sort).toHaveAccessibleName('Sort: Due date');
    await expect(sort).toHaveClass(/(?:^|\s)border-primary(?:\s|$)/);
    await expect(row.getByRole('combobox', { name: 'Group', exact: true })).not.toHaveClass(/(?:^|\s)border-primary(?:\s|$)/);
});

test('an active list filter shows on its button and in its name', async ({ page }) => {
    await open(page, 'next', { textSize: 'extra-large' });
    const filters = page.locator('main header').getByRole('button', { name: /^Filters/ });
    await filters.click();
    const panel = page.locator('#list-filters-panel');
    await panel.getByRole('button', { name: 'Contexts & tags', exact: true }).click();
    await panel.getByRole('button', { name: /@errands/ }).click();
    await filters.click();
    await expect(filters).toHaveAccessibleName('Filters: @errands');
    await expect(filters).toHaveAttribute('title', 'Filters: @errands');
    await expect(filters).toHaveClass(/(?:^|\s)border-primary(?:\s|$)/);
});

const opacity = (element: Element) => Number(getComputedStyle(element).opacity);

test('the quiet status, star and help are named and reachable with the keyboard', async ({ page }) => {
    await open(page, 'next', { waitFor: 'main [data-task-id="next-step-1"]' });
    const row = page.locator('main [data-task-id="next-step-1"]');
    const status = row.getByRole('combobox');
    await expect(status).toHaveAccessibleName(/./);
    await status.focus();
    await expect.poll(() => status.evaluate(opacity)).toBe(1);

    await open(page, 'projects');
    const project = page.locator('[data-project-navigation-item]').first();
    const star = project.getByRole('button', { name: 'Add to Focus' });
    await expect(star).toHaveCount(1);
    await project.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(star).toBeFocused();
    await expect.poll(() => star.evaluate(opacity)).toBe(1);

    await open(page, 'inbox');
    const field = page.locator('main').getByRole('combobox', { name: 'Add Task' });
    await field.focus();
    await expect(field).toHaveAccessibleDescription(/\/due:/);
    const help = page.getByRole('button', { name: 'Quick Add syntax help' });
    for (let step = 0; step < 4 && !(await help.evaluate((element) => element === document.activeElement)); step += 1) {
        await page.keyboard.press('Tab');
    }
    await expect(help).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(help).toHaveAttribute('aria-expanded', 'true');
});

test.describe('on a touch screen', () => {
    test.use({ hasTouch: true, isMobile: true });

    test('the quiet status and star show without a pointer, and a tap in the add field shows the help', async ({ page }) => {
        await open(page, 'next', { waitFor: 'main [data-task-id="next-step-1"]' });
        expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
        expect(await page.locator('main [data-task-id="next-step-1"]').getByRole('combobox').evaluate(opacity)).toBe(1);

        await open(page, 'projects');
        expect(await page.getByRole('button', { name: 'Add to Focus' }).first().evaluate((element) => [getComputedStyle(element).opacity, getComputedStyle(element).position])).toEqual(['1', 'static']);

        await open(page, 'inbox');
        await page.locator('main').getByRole('combobox', { name: 'Add Task' }).tap();
        await expect(page.getByRole('button', { name: 'Quick Add syntax help' })).toBeVisible();
    });
});

const smallTargets = (page: Page) => page.evaluate(() => {
    const target = (element: Element) => {
        const { width, height } = (element.closest('label') ?? element).getBoundingClientRect();
        const hitArea = getComputedStyle(element, '::before');
        const extended = hitArea.content !== 'none' && hitArea.position === 'absolute';
        return {
            width: Math.max(width, extended ? parseFloat(hitArea.width) || 0 : 0),
            height: Math.max(height, extended ? parseFloat(hitArea.height) || 0 : 0),
        };
    };
    return [...document.querySelectorAll('button, [role=button], a[href], input, select')]
        .filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest('.sr-only, p'))
        .filter((element) => element.getBoundingClientRect().width > 1)
        .map((element) => ({ name: element.getAttribute('aria-label') ?? element.textContent, ...target(element) }))
        .filter(({ width, height }) => Math.round(width) < 24 || Math.round(height) < 24);
});

for (const [density, textSize] of [['comfortable', 'default'], ['condensed', 'default'], ['condensed', 'small']] as const) {
    test(`every control is at least 24 px in each direction (${density}, ${textSize} text)`, async ({ page }) => {
        test.slow();
        const small: Record<string, unknown> = {};
        for (const view of VIEWS) {
            await open(page, view, { density, textSize });
            small[view] = await smallTargets(page);
        }
        for (const name of ['GTD', 'Manage', 'Notifications', 'Sync', 'Data', 'Integrations', 'AI assistant', 'Advanced', 'About']) {
            await page.getByRole('button', { name, exact: true }).click();
            await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
            small[name] = await smallTargets(page);
        }
        await open(page, 'next', { density, textSize });
        await page.getByText('Pick up the parcel', { exact: true }).dblclick();
        await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
        small.editor = await smallTargets(page);
        expect(Object.entries(small).filter(([, controls]) => (controls as unknown[]).length > 0)).toEqual([]);
    });
}

test('Settings › Sync says each name once', async ({ page }) => {
    await open(page, 'settings');
    await page.getByRole('button', { name: 'Sync', exact: true }).click();
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { name: 'Sync', exact: true })).toHaveCount(1);
    await expect(main.getByText('Settings sync options', { exact: true })).toHaveCount(1);
});

test('the weekly review offers Mind Sweep once and lines up with its title', async ({ page }) => {
    await open(page, 'review');
    await page.getByRole('button', { name: 'Start weekly review', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Mind Sweep', exact: true })).toHaveCount(1);
    const { left: bodyLeft, right: bodyRight } = await dialog.getByRole('heading', { name: 'Inbox Zero Goal' }).evaluate((heading) => heading.parentElement!.getBoundingClientRect().toJSON());
    const { left: ruleLeft, right: ruleRight } = await dialog.getByRole('heading', { level: 1 }).evaluate((heading) => heading.parentElement!.getBoundingClientRect().toJSON());
    expect([bodyLeft, bodyRight]).toEqual([ruleLeft, ruleRight]);
});

test('selecting tasks moves no title', async ({ page }) => {
    await open(page, 'next');
    const title = page.getByText('Pick up the parcel', { exact: true });
    const before = await title.boundingBox();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Select task' }).first()).toBeVisible();
    expect(Math.round((await title.boundingBox())!.x)).toBe(Math.round(before!.x));
});

for (const [width, timeShown] of [[1200, true], [420, false]] as const) {
    test(`a narrow month column shows the task name instead of its time (${width} px)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await dismissOnboarding(page);
        const today = new Date();
        today.setHours(10, 0, 0, 0);
        await seedAppData(page, { tasks: [{ id: 'timed', title: 'Draft the plan', status: 'next', startTime: today.toISOString() }] });
        await page.goto('/?view=calendar');
        const chip = page.locator('#main-content [data-task-id="timed"]').first();
        await expect(chip.getByText('Draft the plan', { exact: true })).toBeVisible();
        await expect(chip).toHaveAttribute('title', /10:00.*Draft the plan/);
        await expect(chip.getByText(/10:00/)).toBeVisible({ visible: timeShown });
        const day = await chip.evaluate((element) => element.closest('[data-calendar-drop-date]')!.querySelector('button')!.getBoundingClientRect().toJSON());
        expect(day.width).toBe(day.height);
    });
}

for (const [textSize, width] of [['default', 224], ['extra-large', 280]] as const) {
    test(`the names in the Timeline grow with the text (${textSize})`, async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await dismissOnboarding(page);
        await page.addInitScript((size) => localStorage.setItem('mindwtr-text-size', size), textSize);
        await seedAppData(page, {
            tasks: [{ id: 'timed', title: 'Draft the plan', status: 'next', dueDate: new Date().toISOString().slice(0, 10) }],
            settings: { features: { timeline: true }, appearance: { textSize } },
        });
        await page.goto('/?view=timeline');
        const names = page.getByTestId('timeline-row-label').first().locator('xpath=..');
        await expect.poll(() => names.evaluate((element) => element.getBoundingClientRect().width)).toBe(width);
    });
}

const SETTINGS_HEIGHTS: Record<Density, { row: number; page: number }> = {
    comfortable: { row: 73, page: 40 },
    compact: { row: 59, page: 34 },
    condensed: { row: 57, page: 30 },
};

for (const density of ['comfortable', 'compact', 'condensed'] as const) {
    test(`Settings rows and pages follow the ${density} density`, async ({ page }) => {
        await open(page, 'settings', { density });
        const row = page.locator('[data-settings-key="density"]');
        await expect(row).toBeVisible();
        const settingsPage = page.locator('main aside nav button').first();
        const mainSidebarHeight = await page.locator('[data-sidebar-item][data-view="inbox"]').evaluate((item) => item.getBoundingClientRect().height);
        expect({
            row: await row.evaluate((element) => element.getBoundingClientRect().height),
            page: await settingsPage.evaluate((element) => element.getBoundingClientRect().height),
        }).toEqual(SETTINGS_HEIGHTS[density]);
        expect(mainSidebarHeight).toBe(SETTINGS_HEIGHTS[density].page);
    });
}

test('Settings rows keep 8 px above and below in the condensed density with extra large German text', async ({ page }) => {
    await open(page, 'settings', { density: 'condensed', textSize: 'extra-large', language: 'de' });
    await expect(page.locator('[data-settings-key="density"]')).toBeVisible();
    const gaps = await page.locator('[data-settings-key="density"], [data-settings-key="textSize"], [data-settings-key="language"]').evaluateAll((rows) => rows.map((row) => {
        const box = row.getBoundingClientRect();
        const parts = [...row.children].map((part) => part.getBoundingClientRect());
        return Math.min(...parts.flatMap((part) => [part.top - box.top, box.bottom - part.bottom]));
    }));
    expect(gaps).toHaveLength(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
});
