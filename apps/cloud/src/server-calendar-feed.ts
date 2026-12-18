


import { readFileSync, readdirSync, statSync } from 'fs';
import { createHash, randomBytes } from 'crypto';
import { join } from 'path';
import { buildCalendarFeed, resolveFeatureFlags } from '@mindwtr/core';

import { corsOrigin } from './server-config';
import { loadAppDataOrError } from './server-data-cache';
import { durablyRemoveFile, writeData, type DurableRemovalFileSystem } from './server-storage';

const FEED_FILE_SUFFIX = '.ics.json';
const FEED_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export const CALENDAR_FEED_PATH_PREFIX = '/v1/calendar/';

export type CalendarFeedRecord = {
    createdAt: string;
    token: string;
};

const feedFilePath = (dataDir: string, key: string): string => join(dataDir, `${key}${FEED_FILE_SUFFIX}`);

const readFeedFile = (filePath: string): CalendarFeedRecord | null => {
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<CalendarFeedRecord>;
        if (typeof parsed?.token !== 'string' || !FEED_TOKEN_PATTERN.test(parsed.token)) return null;
        return {
            token: parsed.token,
            createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
        };
    } catch {
        return null;
    }
};

export const readCalendarFeed = (dataDir: string, key: string): CalendarFeedRecord | null => (
    readFeedFile(feedFilePath(dataDir, key))
);


export const rotateCalendarFeed = (
    dataDir: string,
    key: string,
    assertStorageRoot?: () => void,
): CalendarFeedRecord => {
    const record: CalendarFeedRecord = {
        token: randomBytes(32).toString('hex'),
        createdAt: new Date().toISOString(),
    };
    try {
        writeData(feedFilePath(dataDir, key), record, { assertStorageRoot });
    } finally {
        feedTokenIndexes.delete(dataDir);
    }
    return record;
};

export const revokeCalendarFeed = (
    dataDir: string,
    key: string,
    removalFileSystem?: DurableRemovalFileSystem,
): boolean => {
    try {
        return durablyRemoveFile(feedFilePath(dataDir, key), removalFileSystem);
    } finally {
        feedTokenIndexes.delete(dataDir);
    }
};

const tokenDigest = (value: string): string => createHash('sha256').update(value).digest('hex');

type FeedTokenIndex = { directoryStamp: string; namespaceByTokenDigest: Map<string, string> };

const feedTokenIndexes = new Map<string, FeedTokenIndex>();

const readDirectoryStamp = (dataDir: string): string | null => {
    try {
        const stats = statSync(dataDir, { bigint: true });
        return `${stats.ino}:${stats.mtimeNs}:${stats.ctimeNs}`;
    } catch {
        return null;
    }
};

const loadFeedTokenIndex = (dataDir: string): Map<string, string> | null => {
    const directoryStamp = readDirectoryStamp(dataDir);
    if (!directoryStamp) return null;
    const cached = feedTokenIndexes.get(dataDir);
    if (cached?.directoryStamp === directoryStamp) return cached.namespaceByTokenDigest;
    let entries: string[];
    try {
        entries = readdirSync(dataDir);
    } catch {
        return null;
    }
    const namespaceByTokenDigest = new Map<string, string>();
    for (const entry of entries) {
        if (!entry.endsWith(FEED_FILE_SUFFIX)) continue;
        const record = readFeedFile(join(dataDir, entry));
        if (record) namespaceByTokenDigest.set(tokenDigest(record.token), entry.slice(0, -FEED_FILE_SUFFIX.length));
    }
    feedTokenIndexes.set(dataDir, { directoryStamp, namespaceByTokenDigest });
    return namespaceByTokenDigest;
};

export const findCalendarFeedNamespace = (dataDir: string, token: string): string | null => {
    if (!FEED_TOKEN_PATTERN.test(token)) return null;
    return loadFeedTokenIndex(dataDir)?.get(tokenDigest(token)) ?? null;
};


export type PruneOrphanedCalendarFeedsResult = { pruned: number; failed: number };

export const pruneOrphanedCalendarFeeds = (
    dataDir: string,
    allowedKeys: ReadonlySet<string>,
    removalFileSystem?: DurableRemovalFileSystem,
): PruneOrphanedCalendarFeedsResult => {
    let entries: string[];
    try {
        entries = readdirSync(dataDir);
    } catch {
        return { pruned: 0, failed: 0 };
    }
    let pruned = 0;
    let failed = 0;
    for (const entry of entries) {
        if (!entry.endsWith(FEED_FILE_SUFFIX)) continue;
        const key = entry.slice(0, -FEED_FILE_SUFFIX.length);
        if (allowedKeys.has(key)) continue;


        try {
            if (durablyRemoveFile(join(dataDir, entry), removalFileSystem)) {
                pruned += 1;
            }
        } catch {
            failed += 1;
        }
    }
    return { pruned, failed };
};


export const parseCalendarFeedPathToken = (pathname: string): string | null => {
    if (!pathname.startsWith(CALENDAR_FEED_PATH_PREFIX) || !pathname.endsWith('.ics')) return null;
    const token = pathname.slice(CALENDAR_FEED_PATH_PREFIX.length, -'.ics'.length);
    return FEED_TOKEN_PATTERN.test(token) ? token : null;
};

export const calendarFeedResponse = (dataDir: string, key: string): Response => {
    const dataResult = loadAppDataOrError(join(dataDir, `${key}.json`));
    if ('error' in dataResult) return dataResult.error;


    const body = buildCalendarFeed(dataResult, {
        timeEstimatesEnabled: resolveFeatureFlags(dataResult.settings).timeEstimates,
    });
    return new Response(body, {
        status: 200,
        headers: {
            'Access-Control-Allow-Origin': corsOrigin,


            'Cache-Control': 'private, no-store',
            'Content-Disposition': 'inline; filename="mindwtr.ics"',
            'Content-Type': 'text/calendar; charset=utf-8',
        },
    });
};
