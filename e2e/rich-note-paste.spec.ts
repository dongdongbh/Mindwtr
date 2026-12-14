import { expect, test, type Locator } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOQq7hDEmIY1TCqYfhqAAD2K3IQoc2C5QAAAABJRU5ErkJggg==';
const EMAIL_HTML = `<meta charset="utf-8"><div dir="ltr"><div>Hi team,</div><div><br></div><div>Notes are in <a href="https://example.com/plan">the plan</a>. Please <b>reply by Friday</b>.</div><ul><li>Budget</li><li>Timeline</li></ul><div><img src="${PNG}" alt="Chart" width="16" height="16"></div><img src="https://tracker.example.com/open.gif" width="1" height="1"></div>`;

async function pasteHtml(target: Locator, html: string, text: string) {
    await target.evaluate((element, payload) => {
        const data = new DataTransfer();
        data.setData('text/html', payload.html);
        data.setData('text/plain', payload.text);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, { html, text });
}

test('pasting email HTML into task notes keeps links, formatting and the inline image (#1684)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'mail-task', title: 'Answer the vendor mail', status: 'next' }],
        settings: { keybindingStyle: 'standard' },
    });
    await page.goto('/?view=next');
    await page.getByText('Answer the vendor mail', { exact: true }).dblclick();
    const description = page.getByRole('textbox', { name: 'Task description' });
    await description.click();
    await pasteHtml(description, EMAIL_HTML, 'Hi team,\n\nNotes are in the plan. Please reply by Friday.');

    await expect(description).toHaveValue(/^Hi team,\n\nNotes are in \[the plan\]\(https:\/\/example\.com\/plan\)\. Please \*\*reply by Friday\*\*\.\n\n- Budget\n- Timeline\n\n!\[Chart\]\(mindwtr:\/\/attachment\/[\w-]+\)$/);
    await expect(description).not.toHaveValue(/tracker/);

    await page.getByRole('button', { name: 'Preview', exact: true }).first().click();
    const link = page.getByRole('link', { name: 'the plan' });
    await expect(link).toHaveAttribute('title', 'https://example.com/plan');
    await expect(page.getByText('reply by Friday', { exact: true })).toHaveJSProperty('tagName', 'STRONG');
    const image = page.getByRole('img', { name: 'Chart' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(16);
    await page.screenshot({ path: test.info().outputPath('rich-note-paste.png') });
});

test('Ctrl+V pastes the clipboard HTML as Markdown and Ctrl+Shift+V pastes plain text (#1684)', async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium only');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'clip-task', title: 'Clipboard task', status: 'next' }],
        settings: { keybindingStyle: 'standard' },
    });
    await page.goto('/?view=next');
    await page.getByText('Clipboard task', { exact: true }).dblclick();
    const description = page.getByRole('textbox', { name: 'Task description' });
    await description.click();
    await page.evaluate(async () => {
        await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob(['<p>Read <a href="https://example.com/doc">the doc</a> <b>now</b></p>'], { type: 'text/html' }),
            'text/plain': new Blob(['Read the doc now'], { type: 'text/plain' }),
        })]);
    });

    await page.keyboard.press('Control+V');
    await expect(description).toHaveValue('Read [the doc](https://example.com/doc) **now**');

    await description.fill('');
    await page.keyboard.press('Control+Shift+V');
    await expect(description).toHaveValue('Read the doc now');
});

test('copying a rendered message with Ctrl+C and pasting it keeps its structure (#1684)', async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium only');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const message = await context.newPage();
    await message.setContent(`<body style="font-family: Arial; color: #222">
        <div id="mail"><h2>Weekly update</h2><p>Hello, see <a href="https://example.com/report">the report</a> and <strong>approve</strong> it.</p>
        <ul><li>First point</li><li><em>Second</em> point</li></ul>
        <table role="presentation"><tr><td>Sent from</td><td>the office</td></tr></table></div></body>`);
    await message.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById('mail')!);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
    });
    await message.keyboard.press('Control+C');
    await message.close();

    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'copy-task', title: 'Copied message', status: 'next' }],
        settings: { keybindingStyle: 'standard' },
    });
    await page.goto('/?view=next');
    await page.getByText('Copied message', { exact: true }).dblclick();
    const description = page.getByRole('textbox', { name: 'Task description' });
    await description.click();
    await page.keyboard.press('Control+V');
    await expect(description).toHaveValue([
        '## Weekly update',
        '',
        'Hello, see [the report](https://example.com/report) and **approve** it.',
        '',
        '- First point',
        '- *Second* point',
        '',
        'Sent from the office',
    ].join('\n'));
});
