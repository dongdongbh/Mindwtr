import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const polyfills = readFileSync(new URL('./host-polyfills.js', import.meta.url), 'utf8');
const core = new URL('../../../packages/core/src/', import.meta.url).pathname;

const nativeHost = async () => {
    const bundled = await build({
        stdin: {
            contents: `export { getWebPageTitleRequestUrl } from './web-page-title';
                export { getBareHttpUrl } from './attachment-link-utils';
            export { isAllowedInsecureUrl, SYNC_LOCAL_INSECURE_URL_OPTIONS } from './http-utils';`,
            resolveDir: core, loader: 'ts',
        },
        bundle: true, write: false, format: 'iife', globalName: 'linkTitle', target: 'es2020', logLevel: 'silent',
    });
    const context: Record<string, unknown> = { URL: undefined, URLSearchParams: undefined };
    vm.createContext(context);
    vm.runInContext(polyfills, context);
    vm.runInContext(bundled.outputFiles[0].text, context);
    return context as {
        URL: new (input: string, base?: string) => { href: string; hash: string; host: string; hostname: string; port: string; pathname: string; origin: string; username: string };
        linkTitle: {
            getWebPageTitleRequestUrl(input: string): string | null; getBareHttpUrl(input: string): string | null;
            isAllowedInsecureUrl(input: string, options: object): boolean; SYNC_LOCAL_INSECURE_URL_OPTIONS: object;
        };
    };
};

describe('native host URL polyfill', () => {
    it('serializes href like the platform URL, so the page title lookup gets its request URL', async () => {
        const host = await nativeHost();
        const url = new host.URL('https://news.mindwtr.app/story?id=7#top');
        expect(url.href).toBe('https://news.mindwtr.app/story?id=7#top');
        url.hash = '';
        expect(url.href).toBe('https://news.mindwtr.app/story?id=7');
        expect(new host.URL('https://news.mindwtr.app').href).toBe('https://news.mindwtr.app/');
        expect(host.linkTitle.getBareHttpUrl('https://news.mindwtr.app/story')).toBe('https://news.mindwtr.app/story');
        expect(host.linkTitle.getWebPageTitleRequestUrl('https://news.mindwtr.app/story#part')).toBe('https://news.mindwtr.app/story');
        for (const refused of ['http://127.0.0.1/x', 'https://news.mindwtr.app:8443/x', 'https://intranet.local/x', 'https://a@news.mindwtr.app/']) {
            expect(host.linkTitle.getWebPageTitleRequestUrl(refused)).toBeNull();
        }
    });

    it('reads a bracketed IPv6 host as the platform URL does, so plain-HTTP sync to a private IPv6 server is allowed', async () => {
        const host = await nativeHost();
        const fields = (url: { href: string; host: string; hostname: string; port: string; pathname: string; origin: string; username: string }) =>
            ({ href: url.href, host: url.host, hostname: url.hostname, port: url.port, pathname: url.pathname, origin: url.origin, username: url.username });
        for (const input of ['http://[fd00::1]:8080/dav/', 'https://[2001:db8::2]/remote.php/dav?x=1#y', 'http://me@[::1]:8080/dav', 'http://[fd00::1]']) {
            expect(fields(new host.URL(input))).toEqual(fields(new URL(input)));
        }
        expect(new host.URL('files/data.json', 'http://[fd00::1]:8080/dav/').href).toBe('http://[fd00::1]:8080/dav/files/data.json');
        expect(new host.URL('/root', 'http://[fd00::1]:8080/dav/').href).toBe('http://[fd00::1]:8080/root');
        const options = host.linkTitle.SYNC_LOCAL_INSECURE_URL_OPTIONS;
        expect(host.linkTitle.isAllowedInsecureUrl('http://[fd00::1]:8080/dav/', options)).toBe(true);
        expect(host.linkTitle.isAllowedInsecureUrl('http://[::1]:8080/dav/', options)).toBe(true);
        expect(host.linkTitle.isAllowedInsecureUrl('http://[2001:db8::2]:8080/dav/', options)).toBe(false);
    });
});
