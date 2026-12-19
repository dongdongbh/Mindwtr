import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { findCalendarFeedNamespace, rotateCalendarFeed } from './server-calendar-feed';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('calendar feed token index', () => {
    const dirs: string[] = [];
    afterEach(() => {
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    test('a feed file that could not be read is found again once it is readable, without a directory change', async () => {
        const dataDir = mkdtempSync(join(tmpdir(), 'mindwtr-cloud-feed-index-'));
        dirs.push(dataDir);
        const feed = rotateCalendarFeed(dataDir, 'account-a');
        const feedFile = join(dataDir, 'account-a.ics.json');

        chmodSync(feedFile, 0o000);
        try {
            writeFileSync(join(dataDir, 'other-account.json'), '{}');
            expect(findCalendarFeedNamespace(dataDir, feed.token)).toBeNull();
            const realReaddirSync = fs.readdirSync as (...args: unknown[]) => unknown;
            let directoryScans = 0;
            const readdirSpy = spyOn(fs, 'readdirSync').mockImplementation((...args) => {
                directoryScans += 1;
                return realReaddirSync(...args);
            });
            try {
                for (let index = 0; index < 20; index += 1) {
                    expect(findCalendarFeedNamespace(dataDir, index.toString(16).padStart(64, 'd'))).toBeNull();
                }
            } finally {
                readdirSpy.mockRestore();
            }
            expect(directoryScans).toBe(0);
        } finally {
            chmodSync(feedFile, 0o600);
        }

        await delay(1_100);
        expect(findCalendarFeedNamespace(dataDir, feed.token)).toBe('account-a');
    });
});
