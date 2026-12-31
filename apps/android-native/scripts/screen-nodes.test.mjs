import { expect, it } from 'bun:test';
import { screenNodes } from './screen-nodes.mjs';

it('reads a text that holds double quotes, which Android writes between single quotes', () => {
    const [node] = screenNodes(`<hierarchy><node index="0" text='No results found "it&apos;s"' content-desc="" class="android.widget.TextView" /></hierarchy>`);
    expect(node).toEqual({ index: '0', text: `No results found "it's"`, 'content-desc': '', class: 'android.widget.TextView' });
});

it('keeps an apostrophe and an escaped mark in a text between double quotes', () => {
    expect(screenNodes(`<node text="Don't &lt;wait&gt; &amp; go&#10;on" />`)[0].text).toBe("Don't <wait> & go\non");
});
