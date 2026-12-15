import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setLogger, type LogPayload } from '../../../packages/core/src/logger';
import { createHostSyncCrypto } from './host-sync';

const polyfills = readFileSync(new URL('./host-polyfills.js', import.meta.url), 'utf8');

const FULL_BYTE_RANGE = Uint8Array.from({ length: 256 }, (_unused, index) => index);
const FULL_BYTE_RANGE_B64 =
    'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn+AgYKDhIWGh4iJiouMjY6PkJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq+wsbKztLW2t7i5uru8vb6/wMHCw8TFxsfIycrLzM3Oz9DR0tPU1dbX2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7v8PHy8/T19vf4+fr7/P3+/w==';

const CASES: ReadonlyArray<{ name: string; bytes: Uint8Array; base64: string }> = [
    { name: 'empty', bytes: new Uint8Array(0), base64: '' },
    { name: 'len-1', bytes: new Uint8Array([0xab]), base64: 'qw==' },
    { name: 'len-2', bytes: new Uint8Array([0xab, 0xcd]), base64: 'q80=' },
    { name: 'len-3', bytes: new Uint8Array([0xab, 0xcd, 0xef]), base64: 'q83v' },
    { name: 'full-0x00-0xff', bytes: FULL_BYTE_RANGE, base64: FULL_BYTE_RANGE_B64 },
    { name: 'subarray', bytes: FULL_BYTE_RANGE.subarray(3, 10), base64: Buffer.from(FULL_BYTE_RANGE.subarray(3, 10)).toString('base64') },
];

function createPolyfillHost(options: { stripEngineBase64?: boolean; withBridgeBase64?: boolean }) {
    const answers: { json: string; body?: string }[] = [];
    let body = '';
    let seq = 0;
    const seenRequests: Record<string, unknown>[] = [];
    const bridgeCalls = { encode: 0, decode: 0 };

    const native: Record<string, unknown> = {
        nowMs: () => Date.now(),
        log: () => null,
        ioNext: () => {
            const next = answers.shift();
            if (!next) return '';
            body = next.body ?? '';
            return next.json;
        },
        ioBody: () => {
            const out = body;
            body = '';
            return out;
        },
        cryptoCall: (raw: string) => {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            seenRequests.push(parsed);
            const id = String(++seq);
            const replyBase64 = typeof parsed.replyBase64 === 'string'
                ? parsed.replyBase64
                : String(parsed.data ?? '');
            answers.push({ json: JSON.stringify({ id, body: true }), body: replyBase64 });
            return id;
        },
    };

    if (options.withBridgeBase64) {
        native.base64Encode = (buffer: ArrayBuffer) => {
            bridgeCalls.encode += 1;
            return Buffer.from(new Uint8Array(buffer)).toString('base64');
        };
        native.base64Decode = (text: string) => {
            bridgeCalls.decode += 1;
            const decoded = Buffer.from(text, 'base64');
            return decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength);
        };
    }

    const context = vm.createContext({ __mindwtrNative: native }) as Record<string, unknown>;
    if (options.stripEngineBase64) {
        vm.runInContext(
            'delete Uint8Array.prototype.toBase64; delete Uint8Array.fromBase64;',
            context,
        );
    }
    vm.runInContext(polyfills, context);
    const cryptoCall = context.__mindwtrCryptoCall as (req: Record<string, unknown>) => Promise<Uint8Array>;
    const pump = context.__pumpOne as () => number;
    const runCrypto = async (req: Record<string, unknown>): Promise<Uint8Array> => {
        const promise = cryptoCall(req);
        while (answers.length > 0) pump();
        return await promise;
    };
    return { context, runCrypto, seenRequests, bridgeCalls };
}

describe('host-polyfills native base64 for encryption path', () => {
    it.each([
        ['engine', { stripEngineBase64: false, withBridgeBase64: false }],
        ['bridge', { stripEngineBase64: true, withBridgeBase64: true }],
        ['js', { stripEngineBase64: true, withBridgeBase64: false }],
    ] as const)('produces byte-identical output on %s path for empty, padding 1/2/3, subarray, and 0x00..0xFF', async (expectedMode, opts) => {
        const host = createPolyfillHost(opts);
        for (const item of CASES) {
            const bytes = vm.runInContext(
                `new Uint8Array(${JSON.stringify([...item.bytes])})`,
                host.context,
            ) as Uint8Array;
            const roundtrip = await host.runCrypto({ op: 'aesGcmSeal', data: bytes });
            const sent = host.seenRequests.at(-1)?.data;
            expect(sent).toBe(item.base64);
            expect(Array.from(roundtrip)).toEqual(Array.from(item.bytes));
            expect(host.context.__mindwtrBase64Backend).toBe(expectedMode);
        }
        if (expectedMode === 'bridge') {
            expect(host.bridgeCalls.encode).toBe(CASES.length);
            expect(host.bridgeCalls.decode).toBe(CASES.length - 1);
        }
    });

    it.each([
        ['engine', { stripEngineBase64: false, withBridgeBase64: false }],
        ['bridge', { stripEngineBase64: true, withBridgeBase64: true }],
        ['js', { stripEngineBase64: true, withBridgeBase64: false }],
    ] as const)('rejects malformed base64 inputs identically on %s path', async (_mode, opts) => {
        const host = createPolyfillHost(opts);
        const badInputs = ['abc', 'ey*0', 'e=J0', '====', 'eyJ0\n', 'eyJ0\n   ', 'AA==    ', 'eyJ0ZX\u00e90'];
        for (const bad of badInputs) {
            await expect(host.runCrypto({ op: 'aesGcmOpen', replyBase64: bad }))
                .rejects.toThrow('Network request failed: the host sent an unreadable body');
        }
    });

    it('logs v1.4.1/native-base64 once when createHostSyncCrypto runs aesGcmSeal/aesGcmOpen', async () => {
        const host = createPolyfillHost({ stripEngineBase64: false, withBridgeBase64: false });
        const logs: LogPayload[] = [];
        const previousBackend = (globalThis as { __mindwtrBase64Backend?: unknown }).__mindwtrBase64Backend;
        setLogger((payload) => logs.push(payload));
        try {
            const crypto = createHostSyncCrypto(async (req) => {
                const res = await host.runCrypto(req);
                (globalThis as { __mindwtrBase64Backend?: unknown }).__mindwtrBase64Backend = host.context.__mindwtrBase64Backend;
                return res;
            });
            const key = new Uint8Array(32).fill(1);
            const nonce = new Uint8Array(12).fill(2);
            const aad = new Uint8Array([3, 4]);
            await crypto.aesGcmSeal(key, nonce, FULL_BYTE_RANGE, aad);
            await crypto.aesGcmOpen(key, nonce, FULL_BYTE_RANGE, aad);
            const receipts = logs.filter((entry) => entry.context?.releaseCheck === 'v1.4.1/native-base64');
            expect(receipts).toHaveLength(1);
            expect(receipts[0]).toMatchObject({
                level: 'info',
                message: 'Native base64 crypto bridge ran',
                scope: 'sync',
                force: true,
                context: { releaseCheck: 'v1.4.1/native-base64', mode: 'engine' },
            });
        } finally {
            (globalThis as { __mindwtrBase64Backend?: unknown }).__mindwtrBase64Backend = previousBackend;
            setLogger(null);
        }
    });
});
