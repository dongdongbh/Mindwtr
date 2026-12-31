import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

async function open(page: Page, word: string, settings: Record<string, unknown>) {
    await dismissOnboarding(page);
    await page.addInitScript(() => localStorage.setItem('mindwtr-sync-backend', 'webdav'));
    await seedAppData(page, { settings: { lastSyncAt: '2026-01-05T22:58:00', lastSyncStatus: 'success', ...settings } });
    await page.goto('/?view=agenda');
    await expect(page.locator('[data-sidebar-footer] button').first()).toHaveAccessibleName(word);
}

const readRow = (page: Page) => page.locator('[data-sidebar-sync-status]').evaluate((status) => {
    const row = status.parentElement!;
    const word = row.querySelector('button span.truncate')!;
    const time = status.querySelector('.tabular-nums')!.getBoundingClientRect();
    const box = status.getBoundingClientRect();
    const isTimeOnFirstLine = time.width > 0 && time.top < box.bottom;
    const isTimeInsideBox = time.left >= box.left - 1 && time.right <= box.right + 1;
    return {
        isWordCut: word.scrollWidth > word.clientWidth,
        isTimeInView: isTimeOnFirstLine && isTimeInsideBox,
        isTimeCut: isTimeOnFirstLine && !isTimeInsideBox,
        hasSign: status.querySelector('[data-sidebar-sync-dot]')!.getBoundingClientRect().width > 0,
    };
});

for (const { language, word, timeFormat, isTimeInView } of [
    { language: 'pt', word: 'Configurações', timeFormat: '12h', isTimeInView: expect.any(Boolean) },
    { language: 'pt', word: 'Configurações', timeFormat: '24h', isTimeInView: true },
    { language: 'de', word: 'Einstellungen', timeFormat: '12h', isTimeInView: false },
    { language: 'de', word: 'Einstellungen', timeFormat: '24h', isTimeInView: true },
]) {
    test(`the Settings row shows its whole word (${language}, ${timeFormat})`, async ({ page }) => {
        await open(page, word, { language, timeFormat });
        expect(await readRow(page)).toEqual({ isWordCut: false, isTimeInView, isTimeCut: false, hasSign: true });
        await expect(page.locator('[data-sidebar-sync-status]')).toHaveAccessibleName(timeFormat === '12h' ? /10:58/ : /22:58/);
    });
}

test('the time of a failed sync always stays in view', async ({ page }) => {
    await open(page, 'Einstellungen', { language: 'de', timeFormat: '12h', lastSyncStatus: 'error', lastSyncError: 'Network timeout' });
    expect(await readRow(page)).toMatchObject({ isTimeInView: true, hasSign: true });
});

for (const { density, height } of [
    { density: 'comfortable', height: 40 },
    { density: 'compact', height: 34 },
    { density: 'condensed', height: 30 },
]) {
    test(`the Settings row is as high as the rows above it (${density}) (#1734)`, async ({ page }) => {
        await open(page, 'Settings', { language: 'en', appearance: { density } });
        await page.locator(`html[data-density="${density}"]`).waitFor();
        const heights = await page.locator('[data-sidebar-footer] button').evaluateAll((buttons) => (
            buttons.map((button) => button.getBoundingClientRect().height)
        ));
        expect(heights).toEqual([height, height, height]);
        expect((await page.locator('[data-sidebar-item][data-view="inbox"]').boundingBox())!.height).toBe(height);
    });
}
