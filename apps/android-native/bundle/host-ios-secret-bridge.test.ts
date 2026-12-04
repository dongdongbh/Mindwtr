import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const IOS_SECRET_SLOTS = 2;

const load = (platform: 'ios' | 'android') => {
    const sent: { op: string; key: string }[] = [];
    const outstanding: string[] = [];
    const answers: string[] = [];
    let next = 0;
    const state: Record<string, unknown> = {
        __hostLog: () => {},
        __mindwtrHostPlatform: platform,
        __mindwtrNative: {
            secretCall: (json: string) => {
                if (platform === 'ios' && outstanding.length >= IOS_SECRET_SLOTS) {
                    return '!MindwtrNativeError:Secure storage bridge is unavailable or at capacity';
                }
                const request = JSON.parse(json) as { op: string; key: string };
                sent.push({ op: request.op, key: request.key });
                const id = `sec-${++next}`;
                outstanding.push(id);
                return id;
            },
            nowMs: () => Date.now(),
            ioNext: () => {
                const answer = answers.shift();
                if (!answer) return '';
                outstanding.splice(outstanding.indexOf(JSON.parse(answer).id), 1);
                return answer;
            },
            ioBody: () => '',
        },
    };
    vm.runInNewContext(readFileSync(import.meta.dir + '/host-polyfills.js', 'utf8'), state);
    const secrets = state.__mindwtrSyncSecrets as { getSecret(key: string): Promise<string | null> };
    const guarded = state.__mindwtrSecrets as { getSecret(key: string): Promise<string | null> };
    const answerFirst = (value: string) => {
        answers.push(JSON.stringify({ id: outstanding[0], value }));
        (state.__pumpTimers as () => void)();
    };
    const cancel = () => (state.__cancelHostCalls as (message: string) => void)('The host operation timed out');
    return { sent, outstanding, secrets, guarded, answerFirst, cancel };
};

describe('iOS secure storage bridge slots', () => {
    it('queues a third concurrent read until a slot frees, so Settings › Sync reads every saved secret', async () => {
        const host = load('ios');
        const reads = ['mindwtr_webdav_password', 'mindwtr_cloud_token', 'mindwtr_dropbox_tokens'].map((key) => host.secrets.getSecret(key));
        expect(host.sent.map((call) => call.key)).toEqual(['mindwtr_webdav_password', 'mindwtr_cloud_token']);
        host.answerFirst('first');
        expect(host.sent.map((call) => call.key)).toEqual(['mindwtr_webdav_password', 'mindwtr_cloud_token', 'mindwtr_dropbox_tokens']);
        host.answerFirst('second');
        host.answerFirst('third');
        expect(await Promise.all(reads)).toEqual(['first', 'second', 'third']);
        expect(host.outstanding).toEqual([]);
    });

    it('refuses a queued guarded read once the host cancels, and keeps the slots for later calls', async () => {
        const host = load('ios');
        const first = host.guarded.getSecret('a'), second = host.guarded.getSecret('b'), queued = host.guarded.getSecret('c');
        host.cancel();
        host.answerFirst('one');
        await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
        host.answerFirst('two');
        expect(await Promise.all([first, second])).toEqual(['one', 'two']);
        const later = host.secrets.getSecret('d');
        expect(host.sent.map((call) => call.key)).toEqual(['a', 'b', 'd']);
        host.answerFirst('four');
        expect(await later).toBe('four');
    });

    it('sends every Android call at once, as before', () => {
        const host = load('android');
        for (const key of ['a', 'b', 'c']) void host.secrets.getSecret(key);
        expect(host.sent.map((call) => call.key)).toEqual(['a', 'b', 'c']);
    });
});
