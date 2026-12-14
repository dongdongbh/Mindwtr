import { expect, test } from '@playwright/test';
import { loadTranslations } from '../packages/core/src/i18n/i18n-loader';
import { dismissOnboarding, seedAppData } from './seed';

const startsWith = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

test('documentation links follow live app language changes and fall back to English', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {});
    await page.context().route('https://docs.mindwtr.app/**', (route) => route.fulfill({ body: 'Documentation destination' }));
    await page.goto('/?view=settings');
    const zhHant = await loadTranslations('zh-Hant');
    const uk = await loadTranslations('uk');

    const expectDocsDestination = async (url: string) => {
        const popupPromise = page.waitForEvent('popup');
        await page.locator('[data-settings-key="documentation"] button').click();
        const popup = await popupPromise;
        await expect(popup).toHaveURL(url);
        await popup.close();
    };

    await page.locator('[data-settings-key="language"] select').selectOption('zh-Hant');
    await page.getByRole('button', { name: zhHant['settings.integrations'], exact: true }).click();
    await page.getByRole('button', { name: startsWith(zhHant['settings.externalCalendars']) }).click();
    await expect(page.getByRole('link', { name: zhHant['settings.calendarIntegrationGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/zh-Hant/use/calendar-integration');
    await expect(page.getByRole('link', { name: zhHant['settings.obsidianIntegrationGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/zh-Hant/power-users/obsidian');
    await expect(page.getByRole('link', { name: zhHant['settings.emailCaptureGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/zh-Hant/power-users/email-capture');
    await page.getByRole('button', { name: zhHant['settings.sync'], exact: true }).click();
    await expect(page.getByRole('link', { name: zhHant['settings.syncSetupGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/zh-Hant/data-sync/');
    await page.getByRole('button', { name: zhHant['settings.about'], exact: true }).click();
    await expectDocsDestination('https://docs.mindwtr.app/zh-Hant/');

    await page.getByRole('button', { name: zhHant['settings.general'], exact: true }).click();
    await page.locator('[data-settings-key="language"] select').selectOption('uk');
    await page.getByRole('button', { name: uk['settings.integrations'], exact: true }).click();
    await page.getByRole('button', { name: startsWith(uk['settings.externalCalendars']) }).click();
    await expect(page.getByRole('link', { name: uk['settings.calendarIntegrationGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/use/calendar-integration');
    await expect(page.getByRole('link', { name: uk['settings.obsidianIntegrationGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/power-users/obsidian');
    await expect(page.getByRole('link', { name: uk['settings.emailCaptureGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/power-users/email-capture');
    await page.getByRole('button', { name: uk['settings.sync'], exact: true }).click();
    await expect(page.getByRole('link', { name: uk['settings.syncSetupGuideTitle'], exact: true })).toHaveAttribute('href', 'https://docs.mindwtr.app/data-sync/');
    await page.getByRole('button', { name: uk['settings.about'], exact: true }).click();
    await expectDocsDestination('https://docs.mindwtr.app/');
});
