import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createRateLimiter } from './server-rate-limit';
import { startCloudServer } from './server';

const makeClock = (start = 1_000_000) => {
    let current = start;
    return {
        now: () => current,
        advance: (ms: number) => { current += ms; },
    };
};

describe('createRateLimiter', () => {
    test('allows up to maxAllowed hits per window, then returns 429 with Retry-After', async () => {
        const clock = makeClock();
        const limiter = createRateLimiter({ windowMs: 60_000, maxKeys: 10, now: clock.now });

        expect(limiter.check('k', 2)).toBeNull();
        expect(limiter.check('k', 2)).toBeNull();

        const limited = limiter.check('k', 2);
        expect(limited?.status).toBe(429);
        expect(Number(limited?.headers.get('Retry-After'))).toBe(60);
        const body = await limited!.json() as { error: string; retryAfterSeconds: number };
        expect(body.error).toBe('Rate limit exceeded');
        expect(body.retryAfterSeconds).toBe(60);
    });

    test('keys are limited independently', () => {
        const clock = makeClock();
        const limiter = createRateLimiter({ windowMs: 60_000, maxKeys: 10, now: clock.now });

        expect(limiter.check('a', 1)).toBeNull();
        expect(limiter.check('a', 1)?.status).toBe(429);
        expect(limiter.check('b', 1)).toBeNull();
    });

    test('an expired window resets the count', () => {
        const clock = makeClock();
        const limiter = createRateLimiter({ windowMs: 60_000, maxKeys: 10, now: clock.now });

        expect(limiter.check('k', 1)).toBeNull();
        expect(limiter.check('k', 1)?.status).toBe(429);

        clock.advance(60_001);
        expect(limiter.check('k', 1)).toBeNull();
    });

    test('prune drops expired windows', () => {
        const clock = makeClock();
        const limiter = createRateLimiter({ windowMs: 60_000, maxKeys: 10, now: clock.now });
        limiter.check('k', 5);

        limiter.prune(clock.now() + 60_001);
        clock.advance(60_001);


        expect(limiter.check('k', 1)).toBeNull();
    });

    test('evicts the least recently used key at capacity instead of growing', () => {
        const clock = makeClock();
        const limiter = createRateLimiter({ windowMs: 60_000, maxKeys: 2, now: clock.now });

        limiter.check('old', 5);
        clock.advance(10);
        limiter.check('newer', 5);
        clock.advance(10);

        limiter.check('old', 5);
        clock.advance(10);


        limiter.check('third', 5);

        expect(limiter.check('old', 2)?.status).toBe(429);

        expect(limiter.check('newer', 1)).toBeNull();
    });
});

describe('cloud request rate limit keys', () => {
    test('distinct unknown sub-paths share one counter and reach 429', async () => {
        const dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-unmatched-rate-'));
        const token = 'unmatched-rate-token-1234567890';
        const maxPerWindow = 3;
        const server = await startCloudServer({
            port: 0,
            host: '127.0.0.1',
            dataDir,
            allowedAuthTokens: new Set([token]),
            maxPerWindow,
            windowMs: 60_000,
        });
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const statuses: number[] = [];
            for (let index = 0; index <= maxPerWindow; index += 1) {
                const response = await fetch(`http://127.0.0.1:${server.port}/v1/tasks/a/b/${index}`, { headers });
                statuses.push(response.status);
            }
            expect(statuses.slice(0, maxPerWindow).every((status) => status !== 429)).toBe(true);
            expect(statuses.at(-1)).toBe(429);
        } finally {
            server.stop();
            rmSync(dataDir, { recursive: true, force: true });
        }
    });
});
