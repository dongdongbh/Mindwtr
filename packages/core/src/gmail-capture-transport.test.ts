import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it, vi } from 'vitest';
import { toGmailCaptureError } from './gmail-capture';
import { createGmailCaptureTransport as createTransport, parseGmailMessage as parseMessage, type GmailAuthorization } from './gmail-capture-transport';
import type { GmailReceiptConfig, GmailReceiptStore } from './gmail-receipt-store';
import sharedMessages from './__fixtures__/gmail-capture/messages.json';

const createGmailCaptureTransport = (native: GmailAuthorization | null, getStore: () => GmailReceiptStore, newId = () => 'batch') => (
    createTransport(native, getStore, newId, DOMParser));
const parseGmailMessage = (value: unknown) => parseMessage(value, DOMParser);
const message = (id = 'm1', text = 'Body') => ({ id, labelIds: ['label'], payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'Subject' }], body: { data: Buffer.from(text).toString('base64url'), size: Buffer.byteLength(text) } } });
function setup() {
    let config: GmailReceiptConfig = { account: 'account', label: 'label', enabled: true, blocked: false };
    const receipts = new Set<string>();
    const store: GmailReceiptStore = {
        config: () => config, configure: (value) => { config = value; },
        seen: (account, id) => receipts.has(`${account}:${id}`),
        acknowledge: vi.fn((account: string, ids: string[]) => { ids.forEach((id) => receipts.add(`${account}:${id}`)); }),
    };
    const state = { available: true, connected: true, account: 'test@example.invalid', accountId: 'account' };
    const native: GmailAuthorization = {
        status: vi.fn(async () => state), connect: vi.fn(async () => state), cancel: vi.fn(async () => {}),
        disconnect: vi.fn(async () => ({ revoked: true })),
        get: vi.fn(async (path) => path.startsWith('messages?') ? { messages: [{ id: 'm1' }] }
            : path.startsWith('messages/') ? message() : { id: 'label' }),
    };
    let sequence = 0;
    const transport = createGmailCaptureTransport(native, () => store, () => String(++sequence));
    return { transport, native, store, state, receipts };
}
describe('RN Gmail transport', () => {
    it('replays the exact unacknowledged batch, then skips durable receipts', async () => {
        const { transport, receipts } = setup();
        const batch = await transport.poll();
        expect(await transport.poll()).toEqual(batch);
        expect(receipts.size).toBe(0);
        await transport.commit(batch.batchId);
        expect((await transport.poll()).messages).toEqual([]);
    });
    it('does not acknowledge a wrong batch or a changed account', async () => {
        const { transport, store, state } = setup();
        const batch = await transport.poll();
        await expect(transport.commit('wrong')).rejects.toMatchObject({ kind: 'cancelled' });
        state.accountId = 'other';
        await expect(transport.commit(batch.batchId)).rejects.toMatchObject({ kind: 'cancelled' });
        expect(store.acknowledge).not.toHaveBeenCalled();
    });
    it('pauses durably before changing configuration, even when label lookup fails', async () => {
        const { transport, store, native } = setup();
        native.get = vi.fn(async () => { expect(store.config().blocked).toBe(true); throw { code: 'E_GMAIL_NETWORK' }; });
        await expect(transport.configure('other', true)).rejects.toMatchObject({ kind: 'network' });
        expect((await transport.status()).enabled).toBe(false);
    });
    it('rejects a late network result after disconnect and keeps receipts', async () => {
        const { transport, native, receipts, store } = setup();
        store.acknowledge('account', ['old']);
        let finish!: (value: unknown) => void;
        native.get = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
        const pending = transport.poll();
        await vi.waitFor(() => expect(native.get).toHaveBeenCalled());
        await transport.disconnect();
        finish({ messages: [] });
        await expect(pending).rejects.toMatchObject({ kind: 'cancelled' });
        expect(receipts.has('account:old')).toBe(true);
    });
    it('leaves failed acknowledgements replayable and does not advance pagination', async () => {
        const { transport, store } = setup();
        const batch = await transport.poll();
        store.acknowledge = vi.fn(() => { throw { kind: 'storage' }; });
        await expect(transport.commit(batch.batchId)).rejects.toMatchObject({ kind: 'storage' });
        expect(await transport.poll()).toEqual(batch);
    });
    it('skips messages no longer bearing the selected label', async () => {
        const { transport, native } = setup();
        native.get = vi.fn(async (path) => path.startsWith('messages?') ? { messages: [{ id: 'm1' }] } : { ...message(), labelIds: [] });
        expect((await transport.poll()).messages).toEqual([]);
    });
    it('advances past attachment-only mail without acknowledging it', async () => {
        const { transport, native } = setup();
        let provideText = false;
        native.get = vi.fn(async (path) => {
            if (path.includes('pageToken=last')) return { messages: [{ id: 'later' }] };
            if (path.includes('pageToken=middle')) return { messages: [{ id: 'image' }], nextPageToken: 'last' };
            if (path.startsWith('messages?')) return { messages: [{ id: 'attachment' }, { id: 'm1' }], nextPageToken: 'middle' };
            const id = path.slice('messages/'.length, path.indexOf('?'));
            if (id === 'attachment' && !provideText) return { id, labelIds: ['label'], payload: {
                mimeType: 'multipart/mixed', parts: [{ mimeType: 'application/pdf', filename: 'test.pdf', body: { size: 20, attachmentId: 'file' } }],
            } };
            if (id === 'image') return { id, labelIds: ['label'], payload: { mimeType: 'image/png', body: { size: 20, attachmentId: 'file' } } };
            return message(id);
        });
        const first = await transport.poll();
        expect(first.messages.map(({ id }) => id)).toEqual(['m1']);
        expect(first.skippedUnsupported).toBe(1);
        expect(await transport.poll()).toEqual(first);
        await transport.commit(first.batchId);

        const middle = await transport.poll();
        expect(middle.messages).toEqual([]);
        expect(middle.hasMore).toBe(true);
        expect(middle.skippedUnsupported).toBe(1);
        await transport.commit(middle.batchId);

        const last = await transport.poll();
        expect(last.messages.map(({ id }) => id)).toEqual(['later']);
        await transport.commit(last.batchId);

        provideText = true;
        expect((await transport.poll()).messages.map(({ id }) => id)).toEqual(['attachment']);
    });
    it('does not let a stale auth failure disable a reconnected account', async () => {
        const { transport, native, store } = setup();
        let reject!: (error: unknown) => void;
        native.get = vi.fn((path) => path === 'labels'
            ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve({ id: 'label' }));
        const old = transport.labels();
        await transport.connect();
        await transport.configure('label', true);
        reject({ code: 'E_GMAIL_AUTH' });
        await expect(old).rejects.toMatchObject({ kind: 'auth' });
        expect(store.config()).toMatchObject({ enabled: true, blocked: false });
        expect((await transport.status()).enabled).toBe(true);
    });
    it('blocks imports durably when access is revoked', async () => {
        const { transport, native, store } = setup();
        native.get = vi.fn(async () => { throw { code: 'E_GMAIL_AUTH' }; });
        await expect(transport.poll()).rejects.toMatchObject({ kind: 'auth' });
        expect(store.config()).toMatchObject({ blocked: true, enabled: false });
    });
    it('still cancels and disconnects native authorization when receipt storage fails', async () => {
        const { transport, native, store } = setup();
        store.configure = () => { throw { kind: 'storage' }; };
        await expect(transport.cancel()).rejects.toMatchObject({ kind: 'storage' });
        expect(native.cancel).toHaveBeenCalled();
        await expect(transport.disconnect()).rejects.toMatchObject({ kind: 'storage' });
        expect(native.disconnect).toHaveBeenCalled();
        expect((await transport.status()).enabled).toBe(false);
    });
    it('keeps the optional module unavailable without touching storage', async () => {
        const storage = vi.fn();
        expect((await createGmailCaptureTransport(null, storage).status()).available).toBe(false);
        expect(storage).not.toHaveBeenCalled();
    });
});
describe('bounded Gmail MIME parsing', () => {
    it('decodes UTF-8, ignores file attachments and prefers plain alternatives', () => {
        const plain = message('m1', 'Hello 🌊').payload;
        expect(parseGmailMessage({ ...message(), payload: { mimeType: 'multipart/mixed', parts: [
            { mimeType: 'multipart/alternative', parts: [{ ...plain, mimeType: 'text/html' }, plain] },
            { filename: 'private.txt', mimeType: 'text/plain', body: { attachmentId: 'x' } },
            { filename: '', headers: [{ name: 'Content-Disposition', value: 'attachment' }], mimeType: 'text/plain', body: { attachmentId: 'y' } },
        ] } })?.bodyText).toBe('Hello 🌊');
    });
    it('extracts HTML text without script/style content', () => {
        const value = message('m1', '<p>Hello &amp; world</p><script>private()</script><p>Next</p>');
        value.payload.mimeType = 'text/html';
        expect(parseGmailMessage(value)?.bodyText).toBe('Hello & world\nNext');
    });
    it.each(sharedMessages)('reads the shared message: $name', ({ message: value, outcome, subject, from, bodyText }) => {
        const parsed = parseGmailMessage(value);
        if (outcome === 'unsupported') { expect(parsed).toBeNull(); return; }
        expect(parsed).toMatchObject({ id: 'message', subject, from });
        expect(parsed?.unreadable === true).toBe(outcome === 'unreadable');
        expect(parsed?.bodyText).toBe(outcome === 'unreadable' ? '' : bodyText);
    });
    const htmlMessage = (text: string) => {
        const value = message('m1', text);
        value.payload.mimeType = 'text/html';
        return value;
    };
    it.each([
        ['nested too deeply', `${'<div>'.repeat(65)}Hello${'</div>'.repeat(65)}`],
        ['with too many nodes', '<br>'.repeat(20_001)],
        ['with too many markup declarations', '<![CDATA['.repeat(1_001)],
        ['with too many faults', '< '.repeat(1_001)],
        ['with a script tag that the parser gives back as text', '<p>Hello</p><script a="1" a="2">hidden()</script>'],
        ['with a style tag that the parser gives back as text', '<p>Hello</p><style a="1" a="2">hidden {}</style>'],
        ['with a script tag that closes itself', '<script src="x"/>hidden()</script><p>Hello</p>'],
        ['that ends inside a tag', '<p>Hello</p><a href="https://example.invalid'],
    ])('marks HTML %s as unreadable', (_name, text) => {
        expect(parseGmailMessage(htmlMessage(text))).toMatchObject({ id: 'm1', subject: 'Subject', bodyText: '', unreadable: true });
    });
    it('keeps the words of HTML with a few faults', () => {
        expect(parseGmailMessage(htmlMessage(`${'< '.repeat(1_000)}<p>Hello</p>`))?.bodyText).toContain('Hello');
    });
    it.each([
        ['deep', '<div>'.repeat(250_000)],
        ['long', '<b>x</b>'.repeat(180_000)],
        ['declarations', '<![CDATA['.repeat(150_000)],
        ['open comments', '<!--'.repeat(350_000)],
        ['one long tag', `<p ${'a="1" '.repeat(230_000)}>`],
        ['open quotes', `${'<p "'.repeat(45_000)}${"'".repeat(1_000_000)}`],
        ['tags left as text', '<p a a>Hello'.repeat(900)],
        ['entities', '&lt;'.repeat(350_000)],
        ['one long tag name without an end', `<${'a'.repeat(120_000)}`],
        ['processing instructions', '<?'.repeat(45_000)],
    ])('finishes quickly with hostile HTML: %s', (_name, text) => {
        const started = performance.now();
        parseGmailMessage(htmlMessage(text));
        expect(performance.now() - started).toBeLessThan(5_000);
    });
    it('still refuses a message without a usable id', () => {
        expect(() => parseGmailMessage({ ...message(), id: '' })).toThrow();
    });
});

describe('a message that cannot be read', () => {
    const unreadable = sharedMessages.filter(({ outcome }) => outcome === 'unreadable');
    const page = (faulty: (id: string) => unknown) => {
        const context = setup();
        context.native.get = vi.fn(async (path) => {
            if (path.startsWith('messages?')) return { messages: [{ id: 'before' }, { id: 'faulty' }, { id: 'after' }] };
            const id = path.slice('messages/'.length, path.indexOf('?'));
            return id === 'faulty' ? faulty(id) : message(id);
        });
        return context;
    };

    it.each(unreadable)('does not block its page: $name', async ({ message: value }) => {
        const { transport, receipts } = page((id) => ({ ...value, id }));
        const batch = await transport.poll();
        expect(batch.messages.map(({ id, unreadable: flag }) => [id, flag === true])).toEqual([['before', false], ['faulty', true], ['after', false]]);
        expect(receipts.size).toBe(0);
        await transport.commit(batch.batchId);
        expect([...receipts]).toEqual(['account:before', 'account:faulty', 'account:after']);
    });
    it('does not block its page when its response is over a limit', async () => {
        const { transport, native } = page(() => { throw { code: 'E_GMAIL_LIMIT' }; });
        const batch = await transport.poll();
        expect(batch.messages[1]).toEqual({ id: 'faulty', subject: '', from: '', bodyText: '', unreadable: true });
        expect(batch.messages).toHaveLength(3);
        expect(vi.mocked(native.get).mock.calls.filter(([path]) => path.startsWith('messages/faulty'))).toHaveLength(1);
    });
    it.each(['AUTH', 'NETWORK', 'CONFIG', 'CANCELLED', 'STORAGE', 'OTHER'])('still stops the page for a %s failure', async (code) => {
        const { transport, store } = page(() => { throw { code: `E_GMAIL_${code}` }; });
        await expect(transport.poll()).rejects.toMatchObject({ kind: code.toLowerCase() });
        expect(store.acknowledge).not.toHaveBeenCalled();
    });
    it.each([
        ['another id', { ...message(), id: 'other' }],
        ['no id', { ...message(), id: undefined }],
        ['a broken label list', { ...message('faulty'), labelIds: 'label' }],
        ['no object', null],
    ])('still stops the page for a response with %s', async (_name, value) => {
        const { transport, store } = page(() => value);
        await expect(transport.poll()).rejects.toMatchObject({ kind: 'other' });
        expect(store.acknowledge).not.toHaveBeenCalled();
    });
    it('skips a message that lost all its labels, which Gmail sends without a label list', async () => {
        const { transport } = page((id) => ({ ...message(id), labelIds: undefined }));
        expect((await transport.poll()).messages.map(({ id }) => id)).toEqual(['before', 'after']);
    });
    it.each([
        ['over a limit', () => { throw { code: 'E_GMAIL_LIMIT' }; }],
        ['with a broken message list', () => ({ messages: 'none' })],
        ['with a message without an id', () => ({ messages: [{}] })],
    ])('still stops for a list response %s', async (_name, list) => {
        const { transport, native } = setup();
        native.get = vi.fn(async () => list());
        const failure = await transport.poll().catch((error) => error);
        expect(toGmailCaptureError(failure).kind).toBe('other');
    });
});


describe('core Gmail transport imports', () => {
    it('imports no XML parser; each host passes its own', async () => {
        const { readdirSync, readFileSync } = await import('node:fs');
        const sources = readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
            .filter((name) => /\.tsx?$/.test(name) && !name.includes('.test.'));
        expect(sources.filter((name) => name.includes('/')).length).toBeGreaterThan(10);

        expect(sources.filter((name) => /['"`]@xmldom\//.test(readFileSync(`${__dirname}/${name}`, 'utf8')))).toEqual([]);
    });
});
