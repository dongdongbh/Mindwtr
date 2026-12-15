import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const polyfills = readFileSync(new URL('./host-polyfills.js', import.meta.url), 'utf8');
const core = new URL('../../../packages/core/src/', import.meta.url).pathname;

const nativeHost = async () => {
    const bundled = await build({
        stdin: { contents: `export { getSystemWeekStart } from './date';`, resolveDir: core, loader: 'ts' },
        bundle: true, write: false, format: 'iife', globalName: 'dates', target: 'es2020', logLevel: 'silent',
    });
    const context: Record<string, unknown> = { Intl: undefined };
    vm.createContext(context);
    vm.runInContext(polyfills, context);
    vm.runInContext(bundled.outputFiles[0].text, context);
    return context as {
        Intl: { Locale: new (tag: string) => { region?: string; baseName: string; language: string } };
        dates: { getSystemWeekStart(locale: string): string };
    };
};

describe('native host Intl.Locale polyfill', () => {
    it('reads the region before any extension, so a phone tag with its hour cycle keeps its week start', async () => {
        const host = await nativeHost();
        expect(new host.Intl.Locale('en-US-u-fw-mon-hc-h23').region).toBe('US');
        expect(new host.Intl.Locale('en-US-u-hc-h12').baseName).toBe('en-US');
        expect(new host.Intl.Locale('zh-Hans-CN').region).toBe('CN');
        expect(new host.Intl.Locale('zh-Hans').region).toBeUndefined();
        expect(new host.Intl.Locale('es-419').region).toBe('419');
        expect(host.dates.getSystemWeekStart('en-US-u-hc-h12')).toBe('sunday');
        expect(host.dates.getSystemWeekStart('de-DE-u-hc-h23')).toBe('monday');
    });
});
