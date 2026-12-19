import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const polyfills = readFileSync(new URL('./host-polyfills.js', import.meta.url), 'utf8');
const core = new URL('../../../packages/core/src/', import.meta.url).pathname;

describe('native host text decoding of a calendar feed', () => {
    it('replaces bytes that are not UTF-8 in a feed, and keeps the strict default for every other response', async () => {
        const bundled = await build({
            stdin: { contents: `export { readResponseText } from './http-utils';`, resolveDir: core, loader: 'ts' },
            bundle: true, write: false, format: 'iife', globalName: 'http', target: 'es2020', logLevel: 'silent',
        });
        const context: Record<string, unknown> = { TextDecoder: undefined, TextEncoder: undefined, Response: undefined, Headers: undefined, URL: undefined, URLSearchParams: undefined };
        vm.createContext(context);
        vm.runInContext(polyfills, context);
        vm.runInContext(bundled.outputFiles[0].text, context);
        const host = context as {
            Response: new (body: Uint8Array) => Response;
            http: { readResponseText(res: Response, limit: number, signal?: AbortSignal, replaceInvalidBytes?: boolean): Promise<string> };
        };
        const latin1 = () => new host.Response(new Uint8Array([0x43, 0x61, 0x66, 0xe9]));

        expect(await host.http.readResponseText(latin1(), 1024, undefined, true)).toBe('Caf\uFFFD');
        await expect(host.http.readResponseText(latin1(), 1024)).rejects.toThrow();
    });
});
