import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudGetFile, cloudGetJson, cloudHeadJson, cloudPutJson } from './cloud';
import { webdavFileExists, webdavGetFile, webdavGetJson, webdavHeadFile } from './webdav';

const servers: Server[] = [];

const listen = async (handler: RequestListener): Promise<string> => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
    })));
});

const REFUSAL = /^Cloud sync refused a redirect/;

describe('cloud requests that the server redirects', () => {
    it.each([
        ['JSON read', (url: string) => cloudGetJson(url)],
        ['metadata read', (url: string) => cloudHeadJson(url)],
        ['file read', (url: string) => cloudGetFile(url)],
        ['JSON write', (url: string) => cloudPutJson(url, {})],
    ])('refuses a %s without contacting the other address', async (_label, request) => {
        let contacted = 0;
        const other = await listen((_req, res) => {
            contacted += 1;
            res.end('{}');
        });
        const configured = await listen((_req, res) => {
            res.writeHead(302, { location: `${other}/v1/data` });
            res.end();
        });

        await expect(request(`${configured}/v1/data`)).rejects.toThrow(REFUSAL);
        expect(contacted).toBe(0);
    });

    it('explains the refusal when the platform follows the redirect by itself', async () => {
        const fetcher = vi.fn(async () => {
            const response = new Response('{}');
            Object.defineProperty(response, 'url', { value: 'https://other.example.com/v1/data' });
            return response;
        });
        await expect(cloudGetJson('https://sync.example.com/v1/data', { fetcher })).rejects.toThrow(REFUSAL);
    });

    it('keeps other connection failures as they are', async () => {
        const fetcher = vi.fn(async () => { throw new TypeError('fetch failed'); });
        await expect(cloudGetJson('https://sync.example.com/v1/data', { fetcher })).rejects.toThrow(/^fetch failed$/);
    });
});

describe('WebDAV reads that the server redirects', () => {
    const answeredFrom = (url: string) => vi.fn(async () => {
        const response = new Response('{"tasks":[]}');
        Object.defineProperty(response, 'url', { value: url });
        return response;
    });
    const configured = 'https://dav.example.com/data.json';

    it.each([
        ['JSON read', webdavGetJson],
        ['file read', webdavGetFile],
        ['metadata read', webdavHeadFile],
        ['existence check', webdavFileExists],
    ])('does not use a %s that ended at an address the connection rule refuses', async (_label, read) => {
        await expect(read(configured, { fetcher: answeredFrom('http://storage.example.net/data.json') }))
            .rejects.toThrow('WebDAV refused a redirect');
        await expect(read(configured, {
            allowInsecureHttp: true,
            fetcher: answeredFrom('http://storage.example.net/data.json'),
        })).resolves.toBeDefined();
    });

    it('still reads from an HTTPS storage address', async () => {
        await expect(webdavGetJson(configured, { fetcher: answeredFrom('https://storage.example.net/signed?x=1') }))
            .resolves.toEqual({ tasks: [] });
    });
});
