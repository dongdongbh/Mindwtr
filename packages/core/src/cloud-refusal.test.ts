import { describe, expect, it } from 'vitest';
import cases from './__fixtures__/cloud-refusal-reasons.json';
import { cloudGetFile, cloudGetJson, cloudPutFile, cloudPutJson, isBlockedAttachmentContentRefusal } from './cloud';
import { getCloudRefusalText, readCloudRefusalReason } from './cloud-refusal';
import { loadTranslations } from './i18n/i18n-loader';
import { LOCALES } from './i18n/i18n-locales';
import type { Language } from './i18n/i18n-types';
import { buildSyncHistoryLines, getSyncFailureMessage, getSyncLastErrorText } from './sync-settings-model';
import { formatSyncErrorMessage } from './sync-service-utils';

const url = 'https://cloud.private.example/v1/data';
const token = 's3cr3t-token-value-1234567890';
const refuse = (status: number, error: string, statusText = '') => ({
    token,
    fetcher: (async () => new Response(JSON.stringify({ error }), { status, statusText })) as unknown as typeof fetch,
});
const failureOf = (request: Promise<unknown>): Promise<Error> => request.then(
    () => { throw new Error('The request succeeded'); },
    (error: Error) => error,
);
const refusals: [number, string, string][] = [
    [403, 'Token namespace creation is disabled', 'settings.cloudRefusalUnknownToken'],
    [403, 'Token namespace limit reached', 'settings.cloudRefusalAccountLimit'],
    [403, 'Capture-only token', 'settings.cloudRefusalCaptureToken'],
    [400, 'Invalid data: live task 6f1c references missing or deleted project 9a2b', 'settings.cloudRefusalInvalidData'],
    [500, 'Stored data failed validation: tasks[0].title must be non-empty', 'settings.cloudRefusalStoredData'],
    [500, 'Failed to read data', 'settings.cloudRefusalStoredData'],
    [503, 'Cloud storage unavailable', 'settings.cloudRefusalStorage'],
    [413, 'Payload too large: the limit is 2000000 bytes', 'settings.cloudRefusalTooLarge'],
    [401, 'Unauthorized', 'settings.syncFailureAuth'],
    [429, 'Rate limit exceeded', 'settings.syncFailureRateLimited'],
];

describe('reasons of a self-hosted Cloud refusal', () => {
    it.each(cases)('reads only known reasons from the response: $body', ({ body, reason }) => {
        expect(readCloudRefusalReason(body)).toBe(reason);
    });

    it.each(refusals)('shows a text for %i %s wherever a failed sync is shown', async (status, reason, key) => {
        const t = (name: string) => `<${name}>`;
        const stored = formatSyncErrorMessage(await failureOf(cloudPutJson(url, {}, refuse(status, reason))), 'cloud');
        const withLogPath = `${stored} (log: /private/sync.log)`;
        expect(getSyncFailureMessage(new Error(stored), t)).toBe(`<${key}>`);
        expect(getSyncLastErrorText(withLogPath, t)).toBe(`<${key}>`);
        expect(buildSyncHistoryLines([{ at: '2026-12-24T09:00:00.000Z', status: 'error', backend: 'cloud', type: 'merge', conflicts: 0,
            conflictIds: [], maxClockSkewMs: 0, timestampAdjustments: 0, error: withLogPath }], t, (at) => at)[0]).toContain(` • <${key}>`);
    });

    it('names the reason on a read too', async () => {
        const error = await failureOf(cloudGetJson(url, refuse(403, 'Capture-only token', 'Forbidden')));
        expect(error.message).toBe('Cloud GET failed (403): Forbidden — Capture-only token');
    });

    it('never repeats an unknown answer, which can hold an address or a token', async () => {
        const answer = `Upstream ${url} refused Bearer ${token}`;
        const messages = await Promise.all([
            cloudGetJson(url, refuse(502, answer, 'Bad Gateway')),
            cloudPutJson(url, {}, refuse(502, answer, 'Bad Gateway')),
            cloudGetFile(url, refuse(502, answer, 'Bad Gateway')),
        ].map(async (request) => (await failureOf(request)).message));
        expect(messages).toEqual(['GET', 'PUT', 'File GET'].map((request) => `Cloud ${request} failed (502): Bad Gateway`));
        expect(getSyncLastErrorText(messages[0], (key) => key)).toBe(messages[0]);
    });

    it('still recognizes a blocked attachment, whose answer is read once', async () => {
        const error = await failureOf(cloudPutFile(url, new Uint8Array([1]), 'text/html', refuse(400, 'Blocked attachment content type: text/html')));
        expect(isBlockedAttachmentContentRefusal(error)).toBe(true);
    });

    it('leaves other services alone', () => {
        expect(getCloudRefusalText('WebDAV unauthorized (401). Check folder URL, username, and app password.', (key) => key)).toBeUndefined();
        expect(getCloudRefusalText('Cloud File PUT failed (413): Payload Too Large', (key) => key)).toBeUndefined();
        expect(getCloudRefusalText(undefined, (key) => key)).toBeUndefined();
    });

    it('has the text in every language', async () => {
        const keys = [...new Set(refusals.map(([, , key]) => key))].filter((key) => key.startsWith('settings.cloudRefusal'));
        const english = await loadTranslations('en');
        for (const language of (Object.keys(LOCALES) as Language[]).filter((code) => code !== 'en')) {
            const texts = await loadTranslations(language);
            for (const key of keys) expect(texts[key], `${language} ${key}`).not.toBe(english[key]);
        }
    });
});
