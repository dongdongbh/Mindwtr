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
        ],
        projects: [{ id: 'workshop', title: 'Spring workshop series' }],
        settings: { appearance: { density, textSize } },
    });
    await page.goto(`/?view=${view}`);
    await expect(page.locator(options.waitFor ?? '[data-page-title]').first()).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => document.fonts.ready);
};

const VIEWS = ['agenda', 'inbox', 'next', 'waiting', 'projects', 'contexts', 'board', 'review', 'calendar', 'settings'];

for (const width of [1200, 2560]) {
    test(`the page title has one place and one size in every view (${width} px)`, async ({ page }) => {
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
                    named: Boolean(button.getAttribute('aria-label') || button.textContent?.trim()) && Boolean(button.title),
                    inside: box.x >= 0 && box.right <= window.innerWidth,
                };
            }));
            expect(new Set(controls.map((control) => control.middle)).size, view).toBe(1);
            expect(controls.every((control) => control.named && control.inside), view).toBe(true);
        }
    });
}
