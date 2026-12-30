import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

for (const { textSize, withTime } of [
    { textSize: 'default', withTime: ['Call 45', 'Plan 60', 'Demo 45', 'Visit 90'] },
    { textSize: 'extra-large', withTime: ['Plan 60', 'Visit 90'] },
] as const) {
    test(`short calendar items show only whole lines with ${textSize} text`, async ({ page }) => {
        const day = localDateKey();
        const at = (time: string) => `${day.replaceAll('-', '')}T${time}00`;
        const event = (title: string, start: string, end: string) => [
            'BEGIN:VEVENT', `UID:${title.replace(' ', '-')}`, `SUMMARY:${title}`, `DTSTART:${at(start)}`, `DTEND:${at(end)}`, 'END:VEVENT',
        ];
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.clock.setFixedTime(new Date(`${day}T08:00:00`));
        await dismissOnboarding(page);
        await page.route('**/short-items.ics', (route) => route.fulfill({
            contentType: 'text/calendar',
            body: [
                'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN',
                ...event('Tea 15', '0900', '0915'), ...event('Bus 30', '1000', '1030'),
                ...event('Demo 45', '1100', '1145'), ...event('Visit 90', '1200', '1330'),
                'END:VCALENDAR', '',
            ].join('\r\n'),
        }));
        await page.addInitScript((size) => {
            localStorage.setItem('mindwtr-text-size', size);
            localStorage.setItem('mindwtr-external-calendars', JSON.stringify([
                { id: 'c1', name: 'Events', url: `${location.origin}/short-items.ics`, enabled: true },
            ]));
        }, textSize);
        await seedAppData(page, {
            tasks: [
                { title: 'Mail 15', status: 'next', startTime: `${day}T08:00:00`, timeEstimate: '15min' },
                { title: 'Order 30', status: 'next', startTime: `${day}T10:00:00`, timeEstimate: '30min' },
                { title: 'Call 45', status: 'next', startTime: `${day}T14:00:00`, timeEstimate: 'custom:45' },
                { title: 'Plan 60', status: 'next', startTime: `${day}T15:00:00`, timeEstimate: '1hr' },
            ],
            settings: { language: 'en', timeFormat: '24h', appearance: { textSize } },
        });
        await page.goto('/?view=calendar');

        for (const view of ['Day', 'Week']) {
            await page.getByRole('button', { name: view, exact: true }).click();
            const blocks = page.locator('[data-calendar-block]');
            await expect(blocks).toHaveCount(8);
            const shown = await blocks.evaluateAll((elements) => elements.map((element) => {
                const box = element.getBoundingClientRect();
                const lines = Array.from(element.children, (line) => {
                    const { top, bottom, left, right } = line.getBoundingClientRect();
                    const whole = top >= box.top && bottom <= box.bottom && left >= box.left && right <= box.right;
                    const hidden = top >= box.bottom || left > box.right - 0.1;
                    return whole ? 'whole' : hidden ? 'hidden' : 'cut';
                });
                return { title: element.firstElementChild!.textContent!, lines };
            }));
            expect(shown.filter(({ lines }) => lines.includes('cut'))).toEqual([]);
            expect(shown.every(({ lines }) => lines[0] === 'whole')).toBe(true);
            expect(shown.filter(({ lines }) => lines[1] === 'whole').map(({ title }) => title).sort()).toEqual([...withTime].sort());

            await expect(page.getByRole('button', { name: 'Order 30 10:00-10:30', exact: true })).toHaveAttribute('title', 'Order 30 10:00-10:30');
            const bus = blocks.filter({ hasText: 'Bus 30' });
            await expect(bus).toHaveAttribute('title', 'Bus 30 10:00-10:30');
            await expect(bus).toContainText('10:00-10:30');
        }
    });
}

for (const textSize of ['default', 'large', 'extra-large']) {
    test(`a short future repeat keeps the full height of its title with ${textSize} text`, async ({ page }) => {
        const day = localDateKey();
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.clock.setFixedTime(new Date(`${day}T08:00:00`));
        await dismissOnboarding(page);
        await page.addInitScript((size) => localStorage.setItem('mindwtr-text-size', size), textSize);
        await seedAppData(page, {
            tasks: (['15min', '30min'] as const).map((timeEstimate, index) => ({
                title: `Repeat ${timeEstimate}`, status: 'next', startTime: `${day}T${10 + index}:00:00`, timeEstimate,
                recurrence: 'daily', showFutureRecurrence: true,
            })),
            settings: { language: 'en', timeFormat: '24h', appearance: { textSize } },
        });
        await page.goto('/?view=calendar');
        await page.getByRole('button', { name: 'Day', exact: true }).click();
        await page.getByRole('button', { name: 'Next day', exact: true }).click();
        const blocks = page.locator('[data-calendar-block]:disabled');
        await expect(blocks).toHaveCount(2);
        const titles = await blocks.evaluateAll((elements) => elements.map((element) => {
            const title = element.firstElementChild!.getBoundingClientRect();
            const box = element.getBoundingClientRect();
            const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
            return title.height >= lineHeight && title.top >= box.top + 1 && title.bottom <= box.bottom - 1;
        }));
        expect(titles).toEqual([true, true]);
    });
}
