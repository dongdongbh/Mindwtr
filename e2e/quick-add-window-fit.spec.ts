import path from 'path';
import { test, expect } from '@playwright/test';

const measureNaturalHeight = async (page: import('@playwright/test').Page): Promise<number> => page.evaluate(() => {
    const header = document.querySelector('[data-testid="quick-add-header"]') as HTMLElement | null;
    const bodyContent = document.querySelector('[data-testid="quick-add-body-content"]') as HTMLElement | null;
    const footer = document.querySelector('[data-testid="quick-add-footer"]') as HTMLElement | null;
    if (!header || !bodyContent || !footer) {
        throw new Error('Quick Add sections missing');
    }
    const bodyHeight = Math.max(bodyContent.getBoundingClientRect().height, bodyContent.scrollHeight);
    return Math.ceil(header.getBoundingClientRect().height + bodyHeight + footer.getBoundingClientRect().height);
});

const assertFooterButtonsVisible = async (page: import('@playwright/test').Page, viewportHeight: number) => {
    for (const name of [/import \.txt/i, /cancel/i, /^save$/i]) {
        const button = page.getByRole('button', { name });
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewportHeight + 1);
    }
};

test('standalone quick add window fits collapsed and expanded syntax help without clipping or bottom gap', async ({ page }) => {
    await page.addInitScript(() => {
        window.localStorage.setItem('mindwtr:desktop:first-run-onboarding:v1', 'dismissed');
    });
    await page.setViewportSize({ width: 620, height: 420 });
    await page.goto('/?quickAddWindow=1');
    const footer = page.getByTestId('quick-add-footer');
    await expect(async () => {
        await page.evaluate(() => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add'));
        });
        await expect(footer).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });

    const collapsedHeight = await measureNaturalHeight(page);
    expect(collapsedHeight).toBeLessThan(420);
    expect(collapsedHeight).toBeGreaterThanOrEqual(200);

    await page.setViewportSize({ width: 620, height: collapsedHeight });
    await page.waitForTimeout(50);

    const collapsedFooterBox = await footer.boundingBox();
    expect(collapsedFooterBox).not.toBeNull();
    expect(Math.abs((collapsedFooterBox!.y + collapsedFooterBox!.height) - collapsedHeight)).toBeLessThanOrEqual(2);
    await assertFooterButtonsVisible(page, collapsedHeight);

    const screenshotDir = process.env.QUICK_ADD_SCREENSHOT_DIR;
    if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, 'pw-quick-add-collapsed.png') });
    }

    const summary = page.locator('details > summary');
    await summary.click();
    await expect(page.locator('details')).toHaveAttribute('open', '');

    await assertFooterButtonsVisible(page, collapsedHeight);
    if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, 'pw-quick-add-fixed-height-expanded.png') });
    }

    const expandedHeight = await measureNaturalHeight(page);
    expect(expandedHeight).toBeGreaterThan(collapsedHeight + 40);

    await page.setViewportSize({ width: 620, height: expandedHeight });
    await page.waitForTimeout(50);

    const expandedFooterBox = await footer.boundingBox();
    expect(expandedFooterBox).not.toBeNull();
    expect(Math.abs((expandedFooterBox!.y + expandedFooterBox!.height) - expandedHeight)).toBeLessThanOrEqual(2);
    await assertFooterButtonsVisible(page, expandedHeight);

    if (screenshotDir) {
        await page.screenshot({ path: path.join(screenshotDir, 'pw-quick-add-expanded.png') });
    }

    await summary.click();
    await expect(page.locator('details')).not.toHaveAttribute('open', '');

    const recollapsedHeight = await measureNaturalHeight(page);
    expect(Math.abs(recollapsedHeight - collapsedHeight)).toBeLessThanOrEqual(2);
});
