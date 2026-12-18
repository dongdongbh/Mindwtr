import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProjectCalendarReferenceCandidates, resolveProjectCalendarReference } from './project-calendar-reference';
import { hasCalendarPushTaskMarker } from './calendar-scheduling';
import {
    createExternalCalendarFeeds,
    normalizeSystemCalendarSettings,
    EXTERNAL_CALENDARS_KEY,
    SYSTEM_CALENDAR_SETTINGS_KEY,
    type DeviceCalendar,
    type DeviceCalendarEvent,
    type ExternalCalendarFeedsHost,
} from './external-calendar-feeds';


const ics = (events: [string, string, string][]) => [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    ...events.flatMap(([uid, start, summary]) => ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${start}`, `DURATION:PT1H`, `SUMMARY:${summary}`, 'END:VEVENT']),
    'END:VCALENDAR',
].join('\r\n');

function device(options: {
    storage?: Record<string, string>;
    platform?: string;
    feeds?: Record<string, string | 'hang' | { status: number } | Response>;
    files?: Record<string, string>;
    calendars?: DeviceCalendar[];
    events?: DeviceCalendarEvent[];
    permission?: string;
    pushed?: { calendarId: string; calendarEventId: string }[];
    synced?: ReturnType<typeof feed>[];
} = {}) {
    const storage = new Map(Object.entries(options.storage ?? {}));
    const calls: unknown[][] = [];
    const logs: unknown[][] = [];
    const host: ExternalCalendarFeedsHost = {
        platform: () => options.platform ?? 'android',
        storage: {
            getItem: async (key) => storage.get(key) ?? null,
            setItem: async (key, value) => { storage.set(key, value); },
        },
        fetch: (async (url: string, init?: { signal?: AbortSignal }) => {
            calls.push(['fetch', url]);
            const feed = options.feeds?.[url];
            if (feed === 'hang') {
                return await new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason ?? new Error('aborted')));
                });
            }
            if (feed instanceof Response) return feed;
            if (feed === undefined || typeof feed !== 'string') return { ok: false, status: typeof feed === 'object' ? feed.status : 404, text: async () => '' };
            return { ok: true, status: 200, text: async () => feed };
        }) as unknown as typeof fetch,
        readLocalFile: async (url) => {
            calls.push(['readLocalFile', url]);
            const text = options.files?.[url];
            if (text === undefined) throw new Error('unreadable');
            return text;
        },
        calendars: {
            getPermissions: async () => ({ status: options.permission ?? 'granted' }),
            requestPermissions: async () => {
                calls.push(['requestPermissions']);
                return { status: 'granted' };
            },
            getCalendars: async () => {
                calls.push(['getCalendars']);
                return options.calendars ?? [];
            },
            getEvents: async (ids, start, end) => {
                calls.push(['getEvents', ids, start.toISOString(), end.toISOString()]);
                return (options.events ?? []).filter((event) => ids.includes(event.calendarId ?? ''));
            },
        },
        getAllCalendarSyncEntries: async () => options.pushed ?? [],
        logInfo: (message, context) => { logs.push([message, context]); },
        syncedSubscriptions: () => options.synced,
    };
    return { host, storage, calls, logs, feeds: createExternalCalendarFeeds(host) };
}

const SEPT = [new Date('2026-09-01T00:00:00.000Z'), new Date('2026-10-01T00:00:00.000Z')] as const;
const feed = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ id, name: id, url, enabled: true, ...extra });

describe('external calendar feeds behind the host ports', () => {
    beforeEach(() => { process.env.TZ = 'UTC'; });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('links an Apple occurrence across devices while retaining the saved snapshot on missing or ambiguous matches', async () => {
        const calendar = { id: 'calendar-A', title: 'Holidays', source: { type: 'caldav', name: 'iCloud' } };
        const occurrence = { calendarId: calendar.id, id: 'local-A', externalIdentifier: 'holiday-series',
            isRecurring: true, allDay: true, originalStartDate: '2027-01-06T00:00:00Z',
            startDate: '2027-01-06T00:00:00Z', endDate: '2027-01-07T00:00:00Z', title: 'Holiday' };
        const now = new Date('2026-12-01T12:00:00Z');
        const load = async (calendars: DeviceCalendar[], events: DeviceCalendarEvent[], permission = 'granted') =>
            device({ platform: 'ios', calendars, events, permission,
                storage: { [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true, selectAll: true }) },
            }).feeds.fetchExternalCalendarEvents(now, new Date('2027-02-01T00:00:00Z'));
        const first = await load([calendar], [occurrence]);
        const [saved] = JSON.parse(JSON.stringify(getProjectCalendarReferenceCandidates(first.events, first.calendars, now)));
        expect(saved).toMatchObject({ uid: 'holiday-series', recurrenceId: '2027-01-06', title: 'Holiday' });
        const second = { ...calendar, id: 'calendar-B' };
        const moved = { ...occurrence, calendarId: second.id, id: 'local-B', startDate: '2027-01-07T00:00:00Z', endDate: '2027-01-08T00:00:00Z' };
        const next = { ...moved, originalStartDate: '2027-01-13T00:00:00Z', startDate: '2027-01-13T00:00:00Z', endDate: '2027-01-14T00:00:00Z' };
        const peer = await load([second], [moved, next]);
        expect(resolveProjectCalendarReference(saved, peer.events, true, now).event?.start).toBe('2027-01-07T00:00:00.000Z');
        for (const result of [
            await load([second], [next]), await load([second], [moved], 'denied'),
            await load([second], [moved, { ...moved, id: 'duplicate' }]),
            await load([calendar, second], [moved]),
            await load([second], [{ ...moved, originalStartDate: undefined }]),
            await load([second], [{ ...moved, externalIdentifier: undefined }]),
        ]) {
            expect(resolveProjectCalendarReference(saved, result.events, true, now)).toEqual({ status: 'unavailable' });
        }
        const single = await load([second], [{ ...moved, isRecurring: false, originalStartDate: undefined }]);
        const [singleReference] = getProjectCalendarReferenceCandidates(single.events, single.calendars, now);
        expect(singleReference?.uid).toBe('holiday-series');
        expect(singleReference.recurrenceId).toBeUndefined();
    });

    it('reads each enabled feed through fetch, a local file through readLocalFile, and skips a failing or disabled one', async () => {
        const { feeds, calls } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([
                feed('team', 'https://example.com/team.ics'),
                feed('local', 'content://downloads/42'),
                feed('broken', 'https://example.com/broken.ics'),
                feed('off', 'https://example.com/off.ics', { enabled: false }),
            ]) },
            feeds: { 'https://example.com/team.ics': ics([['t1', '20260910T090000Z', 'Planning']]), 'https://example.com/broken.ics': { status: 500 } },
            files: { 'content://downloads/42': ics([['l1', '20260911T090000Z', 'Local']]) },
        });
        const result = await feeds.fetchExternalCalendarEvents(...SEPT);
        expect(result.events.map((event) => [event.sourceId, event.title])).toEqual([['team', 'Planning'], ['local', 'Local']]);
        expect(calls.filter(([name]) => name === 'fetch' || name === 'readLocalFile')).toEqual([
            ['fetch', 'https://example.com/team.ics'],
            ['readLocalFile', 'content://downloads/42'],
            ['fetch', 'https://example.com/broken.ics'],
        ]);

        expect(result.calendars.map((calendar) => calendar.id)).toEqual(['team', 'local', 'broken', 'off']);
    });

    it('reads the synced subscriptions, not a stale device copy: one added or removed on another device counts at once', async () => {
        const { feeds, calls } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('removed', 'https://example.com/removed.ics')]) },
            synced: [feed('added', 'https://example.com/added.ics')],
            feeds: { 'https://example.com/added.ics': ics([['a1', '20260910T090000Z', 'Added']]), 'https://example.com/removed.ics': ics([['r1', '20260910T090000Z', 'Removed']]) },
        });
        const result = await feeds.fetchExternalCalendarEvents(...SEPT);
        expect(result.events.map((event) => event.title)).toEqual(['Added']);
        expect(calls.filter(([name]) => name === 'fetch')).toEqual([['fetch', 'https://example.com/added.ics']]);
        expect(result.calendars.map((calendar) => calendar.id)).toEqual(['added']);
    });

    it('names each enabled feed that failed to load, for the Test button', async () => {
        const { feeds } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([
                feed('team', 'https://example.com/team.ics'),
                feed('broken', 'https://example.com/broken.ics'),
                feed('missing-file', 'file:///gone.ics'),
                feed('off', 'https://example.com/off.ics', { enabled: false }),
            ]) },
            feeds: { 'https://example.com/team.ics': ics([['t1', '20260910T090000Z', 'Planning']]) },
        });
        const failed: string[] = [];
        const result = await feeds.fetchExternalCalendarEvents(...SEPT, { onFeedError: (calendarId) => { failed.push(calendarId); } });
        expect(result.events).toHaveLength(1);
        expect(failed).toEqual(['broken', 'missing-file']);
    });

    it('keeps local ICS events and reports that the device calendar read failed when requested', async () => {
        const url = 'content://downloads/42';
        const { feeds, host, logs, storage } = device({
            storage: {
                [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('local', url)]),
                [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true, selectedCalendarIds: ['work'] }),
            },
            files: { [url]: ics([['l1', '20260911T090000Z', 'Local event']]) },
        });
        const providerError = new Error('Calendars could not be found');
        host.calendars.getCalendars = vi.fn().mockRejectedValue(providerError);
        const originalSettings = storage.get(SYSTEM_CALENDAR_SETTINGS_KEY);
        const onError = vi.fn();

        const result = await feeds.fetchExternalCalendarEvents(...SEPT, { deviceCalendars: { onError } });

        expect(result.events.map((event) => event.title)).toEqual(['Local event']);
        expect(onError).toHaveBeenCalledExactlyOnceWith(providerError);
        expect(logs).toContainEqual(['Calendar subscription events loaded after device calendar read failed', {
            scope: 'calendar',
            extra: { releaseCheck: 'v1.3.10/calendar-subscriptions-after-device-error', platform: 'android', eventCount: '1' },
        }]);
        await expect(feeds.fetchExternalCalendarEvents(...SEPT)).rejects.toThrow(providerError);
        await expect(feeds.getSystemCalendars()).rejects.toThrow('Calendar provider unavailable');
        expect(storage.get(SYSTEM_CALENDAR_SETTINGS_KEY)).toBe(originalSettings);
    });

    it('refuses a feed or local file over 20 MiB and still loads the others', async () => {
        const oversized = ics([['big', '20260910T090000Z', 'Big']]) + ' '.repeat(20 * 1024 * 1024);
        const { feeds } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([
                feed('huge', 'https://example.com/huge.ics'),
                feed('huge-file', 'file:///huge.ics'),
                feed('team', 'https://example.com/team.ics'),
            ]) },
            feeds: {
                'https://example.com/huge.ics': new Response(oversized),
                'https://example.com/team.ics': ics([['t1', '20260910T090000Z', 'Planning']]),
            },
            files: { 'file:///huge.ics': oversized },
        });
        const failed: string[] = [];
        const result = await feeds.fetchExternalCalendarEvents(...SEPT, { onFeedError: (calendarId) => { failed.push(calendarId); } });
        expect(failed).toEqual(['huge', 'huge-file']);
        expect(result.events.map((event) => event.title)).toEqual(['Planning']);
    });

    it('loads a feed that is not valid UTF-8, as the phone engines decode strictly by default', async () => {
        const Platform = globalThis.TextDecoder;
        class StrictByDefault extends Platform {
            constructor(label?: string, options?: TextDecoderOptions) { super(label, { ...options, fatal: options?.fatal !== false }); }
        }
        vi.stubGlobal('TextDecoder', StrictByDefault);
        try {
            const latin1 = Uint8Array.from(ics([['cafe', '20260910T090000Z', 'Caf\u00e9']]), (char) => char.charCodeAt(0));
            const { feeds } = device({
                storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('latin', 'https://example.com/latin.ics')]) },
                feeds: { 'https://example.com/latin.ics': new Response(latin1) },
            });
            const failed: string[] = [];
            const result = await feeds.fetchExternalCalendarEvents(...SEPT, { onFeedError: (calendarId) => { failed.push(calendarId); } });
            expect(failed).toEqual([]);
            expect(result.events.map((event) => event.title)).toEqual(['Caf\uFFFD']);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('gives up on a feed after 15 s without failing the others', async () => {
        vi.useFakeTimers();
        const { feeds } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('slow', 'https://slow.example/cal.ics'), feed('fast', 'https://fast.example/cal.ics')]) },
            feeds: { 'https://slow.example/cal.ics': 'hang', 'https://fast.example/cal.ics': ics([['f1', '20260910T090000Z', 'Fast']]) },
        });
        const pending = feeds.fetchExternalCalendarEvents(...SEPT);
        await vi.advanceTimersByTimeAsync(14_999);
        let settled = false;
        void pending.then(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect((await pending).events.map((event) => event.title)).toEqual(['Fast']);
    });

    it('stops every read when the caller aborts, and bounds the whole fetch with timeoutMs', async () => {
        const stored = { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('slow', 'https://slow.example/cal.ics')]) };
        const hanging = device({ storage: { ...stored, [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true }) }, feeds: { 'https://slow.example/cal.ics': 'hang' } });
        hanging.host.calendars.getCalendars = () => new Promise(() => undefined);
        const controller = new AbortController();
        const aborted = hanging.feeds.fetchExternalCalendarEvents(...SEPT, { signal: controller.signal });
        controller.abort(new Error('Screen left'));
        await expect(aborted).rejects.toThrow('Screen left');

        vi.useFakeTimers();
        const bounded = hanging.feeds.fetchExternalCalendarEvents(...SEPT, { timeoutMs: 2_000 });
        const outcome = expect(bounded).rejects.toThrow('External calendar request timed out');
        await vi.advanceTimersByTimeAsync(2_000);
        await outcome;
    });

    it('Task471 does not start enumeration when held passive permission returns after cancellation', async () => {
        const handset = device({ calendars: [{ id: 'work', title: 'Work' }] });
        let enter!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        let release!: (permission: { status: string }) => void;
        handset.host.calendars.getPermissions = () => {
            enter();
            return new Promise((resolve) => { release = resolve; });
        };
        const controller = new AbortController();
        const pending = handset.feeds.fetchExternalCalendarEvents(...SEPT, { signal: controller.signal, sources: {
            subscriptions: [], systemSettings: normalizeSystemCalendarSettings({ enabled: true }),
        } });
        const outcome = expect(pending).rejects.toThrow('Screen closed');
        await entered;
        controller.abort(new Error('Screen closed'));
        release({ status: 'granted' });
        await outcome;
        expect(handset.calls).toEqual([]);
        expect(handset.logs).toEqual([]);
    });

    it('Task471 observes a late permission rejection after cancellation without enumeration, mapping reads or logs', async () => {
        const handset = device({ calendars: [{ id: 'work', title: 'Work' }] });
        let enter!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        let rejectPermission!: (error: Error) => void;
        handset.host.calendars.getPermissions = () => { enter(); return new Promise((_resolve, reject) => { rejectPermission = reject; }); };
        const mapping = vi.spyOn(handset.host, 'getAllCalendarSyncEntries'), controller = new AbortController();
        const pending = handset.feeds.fetchExternalCalendarEvents(...SEPT, { signal: controller.signal, sources: {
            subscriptions: [], systemSettings: normalizeSystemCalendarSettings({ enabled: true }),
        } });
        const outcome = expect(pending).rejects.toThrow('Screen closed');
        await entered; controller.abort(new Error('Screen closed'));
        rejectPermission(new Error('PRIVATE provider rejected after cancellation'));
        await outcome;
        expect(handset.calls).toEqual([]); expect(mapping).not.toHaveBeenCalled(); expect(handset.logs).toEqual([]);
    });

    it('Task471 checks cancellation after saved settings before starting passive permission', async () => {
        const handset = device(), controller = new AbortController();
        const permission = vi.spyOn(handset.host.calendars, 'getPermissions');
        handset.host.storage.getItem = async (name) => {
            if (name === SYSTEM_CALENDAR_SETTINGS_KEY) { controller.abort(new Error('Retired settings read')); return JSON.stringify({ enabled: true }); }
            return null;
        };
        await expect(handset.feeds.fetchExternalCalendarEvents(...SEPT, { signal: controller.signal })).rejects.toThrow('Retired settings read');
        expect(permission).not.toHaveBeenCalled(); expect(handset.calls).toEqual([]); expect(handset.logs).toEqual([]);
    });

    it('keeps one copy of an event a feed lists twice', async () => {
        const text = ics([['dup', '20260910T090000Z', 'Twice'], ['dup', '20260910T090000Z', 'Twice']]);
        const { feeds } = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('team', 'https://example.com/team.ics')]) },
            feeds: { 'https://example.com/team.ics': text },
        });
        expect((await feeds.fetchExternalCalendarEvents(...SEPT)).events).toHaveLength(1);
    });

    it('reads the chosen device calendars without the Mindwtr calendar or pushed events, on local dates', async () => {
        const { feeds, calls, logs } = device({
            storage: { [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true, selectAll: true, areaIdsByCalendar: { work: ['a-work'] } }) },
            calendars: [
                { id: 'work', title: 'Work', color: '#039BE5' },
                { id: 'mindwtr', title: 'Mindwtr', name: 'mindwtr' },
            ],
            events: [
                { id: 'e1', calendarId: 'work', title: 'Secret meeting', startDate: '2026-09-10T09:00:00.000Z', endDate: '2026-09-10T10:00:00.000Z' },

                { id: 'e2', calendarId: 'work', title: 'Holiday', startDate: '2026-09-14T00:00:00.000Z', endDate: '2026-09-15T00:00:00.000Z', allDay: true },
                { id: 'e3', calendarId: 'work', title: 'Pushed by marker', notes: '[Mindwtr Calendar Mirror]\nMindwtr-Task-ID: t1\n[/Mindwtr Calendar Mirror]', startDate: '2026-09-11T09:00:00.000Z', endDate: '2026-09-11T10:00:00.000Z' },
                { id: 'e4', calendarId: 'work', title: 'Pushed by map', startDate: '2026-09-12T09:00:00.000Z', endDate: '2026-09-12T10:00:00.000Z' },
                { id: 'e5', calendarId: 'work', title: 'Outside', startDate: '2026-10-02T09:00:00.000Z', endDate: '2026-10-02T10:00:00.000Z' },
                { id: 'e6', calendarId: 'mindwtr', title: 'Copy in Mindwtr', startDate: '2026-09-10T09:00:00.000Z', endDate: '2026-09-10T10:00:00.000Z' },
            ],
            pushed: [{ calendarId: 'work', calendarEventId: 'e4' }],
        });
        expect(hasCalendarPushTaskMarker('[Mindwtr Calendar Mirror]\nMindwtr-Task-ID: t1\n[/Mindwtr Calendar Mirror]')).toBe(true);
        const result = await feeds.fetchExternalCalendarEvents(...SEPT);
        expect(result.calendars).toEqual([{ id: 'system:work', name: 'Work', url: 'system://work', enabled: true, areaIds: ['a-work'], feedColor: '#039BE5' }]);
        expect(result.events.map((event) => [event.title, event.start, event.end, event.allDay])).toEqual([
            ['Secret meeting', '2026-09-10T09:00:00.000Z', '2026-09-10T10:00:00.000Z', false],
            ['Holiday', new Date(2026, 8, 14).toISOString(), new Date(2026, 8, 15).toISOString(), true],
        ]);

        expect(calls.find(([name]) => name === 'getEvents')).toEqual(['getEvents', ['work'], '2026-06-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);

        expect(JSON.stringify(logs)).not.toMatch(/Secret meeting|Holiday|Pushed by|Copy in Mindwtr/);
        expect(logs.map(([message]) => message)).toContain('Mirrored device calendar events excluded');
    });

    it('reads no device calendar while they are off or access is not granted', async () => {
        const off = device({ calendars: [{ id: 'work', title: 'Work' }] });
        await off.feeds.fetchExternalCalendarEvents(...SEPT);
        expect(off.calls).toEqual([]);
        const denied = device({ storage: { [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true }) }, permission: 'denied', calendars: [{ id: 'work', title: 'Work' }] });
        await denied.feeds.fetchExternalCalendarEvents(...SEPT);
        expect(denied.calls).toEqual([]);
    });

    it('lists device calendars by name without Mindwtr ones, and keeps choices device-only', async () => {
        const { feeds, storage } = device({
            calendars: [{ id: 'b', title: 'Personal' }, { id: 'a', title: '' , name: 'Account' }, { id: 'm', title: 'Mindwtr' }, { id: ' ', title: 'Blank' }],
        });
        expect(await feeds.getSystemCalendars()).toEqual([{ id: 'a', name: 'Account', color: undefined }, { id: 'b', name: 'Personal', color: undefined }]);
        await feeds.saveSystemCalendarSettings({ enabled: true, selectAll: false, selectedCalendarIds: [' a ', 'a', 'b', 'é', 'e\u0301', ' a ', '', '  '], areaIdsByCalendar: { a: ['x', 'x', ''] } });
        expect(JSON.parse(storage.get(SYSTEM_CALENDAR_SETTINGS_KEY)!)).toEqual({ enabled: true, selectAll: false, selectedCalendarIds: [' a ', 'a', 'b', 'é', 'e\u0301'], areaIdsByCalendar: { a: ['x'] } });
    });

    it('rejects unavailable enumeration with a fixed safe error and never requests permission', async () => {
        const { feeds, host, calls } = device();
        host.calendars.getCalendars = async () => { throw new Error('PRIVATE PROVIDER https://private.example/calendar'); };
        await expect(feeds.getSystemCalendars()).rejects.toThrow(/^Calendar provider unavailable$/);
        expect(calls).not.toContainEqual(['requestPermissions']);
    });

    it.each(['denied', 'undetermined'])('rejects enumeration when passive permission is %s without requesting it', async (permission) => {
        const { feeds, calls } = device({ permission, calendars: [{ id: 'saved', title: 'Saved' }] });
        await expect(feeds.getSystemCalendars()).rejects.toThrow(/^Calendar provider unavailable$/);
        expect(calls).toEqual([]);
    });

    it('returns an empty enumeration only after a successful provider read', async () => {
        const { feeds, calls } = device();
        expect(await feeds.getSystemCalendars()).toEqual([]);
        expect(calls).toEqual([['getCalendars']]);
    });

    it('touches no port in the sandbox', async () => {
        vi.resetModules();
        const sandbox = await import('./sandbox');
        const module = await import('./external-calendar-feeds');
        sandbox.initializeSandboxRuntime(true);
        const { host, calls, storage } = device({ storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('team', 'https://example.com/team.ics')]) } });
        const feeds = module.createExternalCalendarFeeds(host);
        expect(await feeds.fetchExternalCalendarEvents(...SEPT)).toEqual({ calendars: [], events: [] });
        expect(await feeds.fetchExternalCalendarEvents(...SEPT, { sources: {
            subscriptions: [feed('captured', 'https://example.com/captured.ics')], systemSettings: normalizeSystemCalendarSettings({ enabled: true }),
        } })).toEqual({ calendars: [], events: [] });
        await feeds.saveExternalCalendars([feed('new', 'https://example.com/new.ics')]);
        expect(await feeds.getSystemCalendars()).toEqual([]);
        expect(calls).toEqual([]);
        expect(JSON.parse(storage.get(EXTERNAL_CALENDARS_KEY)!)).toHaveLength(1);
        vi.resetModules();
    });

    it('uses captured subscription and device choices without rereading stale device cells; omitted sources retain RN behavior', async () => {
        const canonicalUrl = 'https://example.com/canonical.ics', legacyUrl = 'https://example.com/legacy.ics';
        const handset = device({
            storage: { [EXTERNAL_CALENDARS_KEY]: JSON.stringify([feed('legacy', legacyUrl)]),
                [SYSTEM_CALENDAR_SETTINGS_KEY]: JSON.stringify({ enabled: true }) },
            feeds: { [canonicalUrl]: ics([['canonical', '20260910T090000Z', 'Canonical']]), [legacyUrl]: ics([['legacy', '20260910T090000Z', 'Legacy']]) },
            calendars: [{ id: 'device', title: 'Device' }], events: [{ id: 'event', calendarId: 'device', title: 'Device',
                startDate: '2026-09-10T11:00:00.000Z', endDate: '2026-09-10T12:00:00.000Z' }],
        });
        const reads = vi.spyOn(handset.host.storage, 'getItem');
        const captured = await handset.feeds.fetchExternalCalendarEvents(...SEPT, { sources: {
            subscriptions: [feed('canonical', canonicalUrl, { areaIds: ['é', 'e\u0301'] })],
            systemSettings: normalizeSystemCalendarSettings({ enabled: false }),
        } });
        expect(captured.events.map((event) => event.title)).toEqual(['Canonical']);
        expect(captured.calendars[0].areaIds).toEqual(['é', 'e\u0301']);
        expect(reads).not.toHaveBeenCalled(); expect(handset.calls).toEqual([['fetch', canonicalUrl]]);
        handset.calls.length = 0;
        expect((await handset.feeds.fetchExternalCalendarEvents(...SEPT)).events.map((event) => event.title)).toEqual(['Legacy', 'Device']);
        expect(reads.mock.calls.map(([name]) => name).sort()).toEqual([EXTERNAL_CALENDARS_KEY, SYSTEM_CALENDAR_SETTINGS_KEY].sort());
    });
});
