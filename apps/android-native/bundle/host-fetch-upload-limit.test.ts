import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';


const load = (netFetch: (json: string) => string) => {
    const context = vm.createContext({
        __mindwtrNative: {
            netFetch,
            netAbort: () => {},
            randomBytes: (count: number) => JSON.stringify(Array.from({ length: count }, () => 7)),
            nowMs: () => Date.now(),
            log: () => {},
            ioNext: () => '',
            ioBody: () => '',
        },
    });
    vm.runInContext(readFileSync(import.meta.dir + '/host-polyfills.js', 'utf8'), context);
    return (code: string) => vm.runInContext(code, context) as Promise<unknown>;
};

const failureOf = async (run: (code: string) => Promise<unknown>) => {
    try {
        await run(`fetch('https://dav.example.invalid/data.json', { method: 'PUT', body: 'x' })`);
    } catch (error) {
        const fields = error as { name?: string; message?: string; code?: unknown; limitBytes?: unknown };
        return { name: fields.name, message: fields.message, code: fields.code, limitBytes: fields.limitBytes };
    }
    throw new Error('fetch resolved');
};

describe('upload size limit over the polyfilled fetch', () => {
    it('marks the iOS host refusal of an oversized body as request-too-large with its limit', async () => {
        const run = load(() => '!MindwtrNativeError:Request exceeds the 8388608 byte upload limit');
        expect(await failureOf(run)).toEqual({
            name: 'TypeError',
            message: 'Request exceeds the 8388608 byte upload limit',
            code: 'request-too-large',
            limitBytes: 8388608,
        });
    });

    it('leaves any other host refusal without a code', async () => {
        const run = load(() => '!MindwtrNativeError:HTTP request is invalid');
        expect(await failureOf(run)).toEqual({
            name: 'TypeError', message: 'HTTP request is invalid', code: undefined, limitBytes: undefined,
        });
    });
});
