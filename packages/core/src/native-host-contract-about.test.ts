import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getTranslator, resolveI18nText } from './i18n';
import { loadTranslations } from './i18n/i18n-loader';
import { createNativeHostContract, type NativeAboutHost, type NativeHostResult } from './native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import type { AppSettings } from './types';


const fixture = JSON.parse(readFileSync(new URL('./about-settings-parity.fixtures.json', import.meta.url), 'utf8'));
const NOW = Date.parse(fixture.now);

const value = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};

type Event = unknown[];
type GithubAnswer = { status: number; body?: unknown };


function device(options: { storage?: Record<string, string>; github?: GithubAnswer[]; feedbackStatus?: number; foss?: boolean; feedbackEndpointUrl?: string;
    releaseVersion?: string; heartbeatUrl?: string; channel?: string; isDev?: boolean; version?: string; releaseCandidateUpdates?: boolean } = {}) {
    const storage = new Map(Object.entries(options.storage ?? {}));
    const events: Event[] = [];
    const github = [...(options.github ?? [])];
    const host: NativeAboutHost = {
        app: {
            appName: 'Mindwtr', version: options.version ?? '1.3.4', releaseVersion: options.releaseVersion ?? '', build: '154', packageName: 'tech.dongdongbh.mindwtr',
            isFossBuild: options.foss ?? false, isDev: options.isDev ?? false, platform: 'android', platformVersion: 34, osRelease: '14',
            feedbackEndpointUrl: options.feedbackEndpointUrl ?? '', analyticsHeartbeatUrl: options.heartbeatUrl ?? '', analyticsHeartbeatChannel: options.channel ?? '',
            ...(options.releaseCandidateUpdates === undefined ? {} : { releaseCandidateUpdates: options.releaseCandidateUpdates }),
        },
        storage: {
            getItem: async (key) => storage.get(key) ?? null,
            setItem: async (key, next) => { events.push(['storage.set', key, next]); storage.set(key, next); },
            removeItem: async (key) => { events.push(['storage.remove', key]); storage.delete(key); },
        },
        fetcher: async (input, init) => {
            const url = String(input);
            const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
            if (body && typeof body.submittedAt === 'string') body.submittedAt = '<now>';
            events.push(['fetch', { url, method: init?.method ?? 'GET', headers: init?.headers ?? null, body: body ?? null }]);
            if (url.startsWith('https://api.github.com/')) {
                const next = github.shift();
                if (!next) throw new Error('No GitHub answer queued');
                return { ok: next.status >= 200 && next.status < 300, status: next.status, json: async () => next.body } as Response;
            }
            const status = options.feedbackStatus ?? 200;
            return { ok: status < 300, status, json: async () => ({}) } as Response;
        },
        locale: () => 'en-US',
        generateId: () => 'made-id',
        feedbackDiagnostics: async () => '{"ts":"2026-10-07T09:59:00.000Z","level":"warn","scope":"sync","message":"x"}',
        logWarn: () => undefined,
        logInfo: () => undefined,
    };
    return { host, storage, events };
}

let current: ReturnType<typeof device> | null = null;
async function openContract(bound: ReturnType<typeof device> | null, language = 'en', settings: AppSettings = {}, slot: 'about' | 'analyticsAbout' = 'about') {
    await flushPendingSave();
    resetForTests();
    let data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings };
    setStorageAdapter({
        getData: async () => JSON.parse(JSON.stringify(data)),
        saveData: async (next) => { data = JSON.parse(JSON.stringify(next)); },
    });
    useTaskStore.setState({ error: null, persistenceFailure: null, isLoading: false, editLockCount: 0 } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
    current = bound;
    const contract = createNativeHostContract(bound ? { [slot]: bound.host } : {});
    value(await contract.setLanguage({ storedLanguage: language, systemLocale: 'en-US' }));
    value(await contract.activate({ writeSafetyReady: true }));
    return contract;
}

type Scenario = { name: string; language?: string; foss?: boolean; releaseVersion?: string; feedbackEndpointUrl?: string;
    referrer?: { value?: string; error?: string }; storage?: Record<string, string>; play?: ({ value: { updateAvailable: boolean; availableVersionCode: number | null } } | { error: string })[];
    github?: GithubAnswer[]; feedbackStatus?: number; steps?: Record<string, unknown>[] };
type Observed = { name: string; screens: string[][]; events: Event[]; storage: Record<string, string> };

const scenarios = fixture.scenarios as Scenario[];
const observed = (name: string) => (fixture.observations.about as Observed[]).find((entry) => entry.name === name)!;
const installer = (scenario: Scenario) => (scenario.foss ? 'sideload' : scenario.referrer?.error ? 'unknown' : (scenario.referrer?.value ?? '').trim() ? 'play-store' : 'sideload');
const label = (language: string, key: string) => resolveI18nText(getTranslator(language), key, {});

describe('native host contract: Settings › About against RN\'s frozen fixture', () => {
    beforeAll(async () => {
        await loadTranslations('zh');
    });
    afterEach(() => {
        vi.useRealTimers();
        current = null;
    });

    it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))('%s: the screen RN draws', async (_name, scenario) => {
        const contract = await openContract(device({ foss: scenario.foss, releaseVersion: scenario.releaseVersion, feedbackEndpointUrl: scenario.feedbackEndpointUrl }), scenario.language ?? 'en');
        const about = value(contract.getAboutSettings({ installerSource: installer(scenario) }));

        const texts = [about.title, about.appName, about.versionText, ...about.rows.flatMap((row) => [row.label, row.value])];
        expect(observed(scenario.name).screens[0].slice(0, texts.length)).toEqual(texts);
    });


    const manual = scenarios.filter((scenario) => scenario.steps?.some((step) => step.tap === 'settings.checkForUpdates'));
    it.each(manual.map((scenario) => [scenario.name, scenario] as const))('%s: Check for updates as RN runs it', async (_name, scenario) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const rn = observed(scenario.name);
        const tap = rn.events.findIndex((event) => event[0] === 'tap' && event[1] === 'settings.checkForUpdates');
        const before = { ...(scenario.storage ?? {}) };
        for (const event of rn.events.slice(0, tap)) {
            if (event[0] === 'storage.set') before[event[1] as string] = event[2] as string;
            if (event[0] === 'storage.remove') delete before[event[1] as string];
        }
        const bound = device({ storage: before, github: scenario.github?.slice(-1), foss: scenario.foss, releaseVersion: scenario.releaseVersion });
        const contract = await openContract(bound, scenario.language ?? 'en');
        const play = scenario.play?.at(-1) ?? null;
        const answer = value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: installer(scenario), play, marketAvailable: true }));

        const after = rn.events.slice(tap + 1);
        const press = after.findIndex((event) => event[0] === 'openURL');
        const expected = after.slice(0, press === -1 ? after.length : press)
            .filter((event) => event[0] === 'storage.set' || event[0] === 'storage.remove' || event[0] === 'fetch');
        expect(bound.events).toEqual(expected);
        const notices = after.filter((event) => event[0] === 'alert' || event[0] === 'toast').map((event) => event[1] as Record<string, unknown>);
        expect(answer.notices.map((notice) => {
            if (notice.kind === 'toast') {
                const { kind: _kind, ...toast } = notice;
                return toast;
            }
            return { title: notice.title, message: notice.message, buttons: notice.buttons.map((button) => ({ text: button.text, ...(button.style ? { style: button.style } : {}) })) };
        })).toEqual(notices);
        const badges = after.filter((event) => event[0] === 'badge');
        expect(answer.badge).toBe(badges.length ? badges.at(-1)![1] : null);

        const opened = after[press];
        if (opened) {
            const pressed = scenario.steps!.find((step) => 'pressAlert' in step)!.pressAlert as string;
            const notice = answer.notices[0];
            expect(notice.kind).toBe('alert');
            if (notice.kind === 'alert') expect(notice.buttons.find((button) => button.text === label(scenario.language ?? 'en', pressed))?.url).toBe(opened[1]);
        }
        expect(Object.fromEntries([...bound.storage.entries()].sort())).toEqual(rn.storage);
    });

    it('the silent check asks once a day and answers the stored dot within it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const within = device({ storage: { 'mindwtr-update-last-check': String(NOW - 60_000), 'mindwtr-update-available': 'true' } });
        let contract = await openContract(within);
        expect(value(await contract.runAboutUpdateCheck({ mode: 'silent', installerSource: 'play-store', play: null, marketAvailable: true }))).toEqual({ badge: true, notices: [] });
        expect(within.events).toEqual([]);

        const stale = device({ storage: { 'mindwtr-update-last-check': String(NOW - 25 * 60 * 60 * 1000) } });
        contract = await openContract(stale);
        const answer = value(await contract.runAboutUpdateCheck({ mode: 'silent', installerSource: 'play-store',
            play: { value: { updateAvailable: true, availableVersionCode: 160 } }, marketAvailable: true }));
        expect(answer).toEqual({ badge: true, notices: [] });
        expect(stale.events).toEqual(observed('play: screen opens, silent check finds a Play update').events.filter((event) => event[0] !== 'badge'));

        const foss = device({ foss: true });
        contract = await openContract(foss);
        expect(value(await contract.runAboutUpdateCheck({ mode: 'silent', installerSource: 'sideload', play: null, marketAvailable: false }))).toEqual({ badge: null, notices: [] });
        expect(foss.events).toEqual([]);
    });

    it('says whether a check is due before the host asks Google Play, so Play is asked only when core checks', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const within = device({ storage: { 'mindwtr-update-last-check': String(NOW - 60_000) } });
        let contract = await openContract(within);
        expect(value(await contract.isAboutUpdateCheckDue({ mode: 'silent' }))).toEqual({ due: false });
        expect(value(await contract.isAboutUpdateCheckDue({ mode: 'manual' }))).toEqual({ due: true });
        expect(within.events).toEqual([]);
        contract = await openContract(device({ storage: { 'mindwtr-update-last-check': String(NOW - 25 * 60 * 60 * 1000) } }));
        expect(value(await contract.isAboutUpdateCheckDue({ mode: 'silent' }))).toEqual({ due: true });
        contract = await openContract(device({ foss: true }));
        expect(value(await contract.isAboutUpdateCheckDue({ mode: 'manual' }))).toEqual({ due: false });
        expect(await contract.isAboutUpdateCheckDue({ mode: 'later' as never })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('a check Play was not asked for (its preflight failed) neither falls back to GitHub nor writes the dot', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const bound = device({ storage: { 'mindwtr-update-last-check': String(NOW - 25 * 60 * 60 * 1000) }, github: [{ status: 200, body: { tag_name: 'v9.9.9' } }] });
        const getItem = bound.host.storage.getItem;
        let failNext = true;
        bound.host.storage.getItem = async (key) => {
            if (failNext) { failNext = false; throw new Error('storage busy'); }
            return getItem(key);
        };
        const contract = await openContract(bound);

        expect(await contract.isAboutUpdateCheckDue({ mode: 'silent' })).toMatchObject({ ok: false });
        for (const mode of ['silent', 'manual'] as const) {
            expect(value(await contract.runAboutUpdateCheck({ mode, installerSource: 'play-store', play: null, marketAvailable: true }))).toEqual({ badge: null, notices: [] });
        }
        expect(bound.events).toEqual([]);

        bound.storage.set('mindwtr-update-last-check', String(NOW - 60_000));
        bound.storage.set('mindwtr-update-available', 'true');
        expect(value(await contract.runAboutUpdateCheck({ mode: 'silent', installerSource: 'unknown', play: null, marketAvailable: true }))).toEqual({ badge: true, notices: [] });
        expect(bound.events).toEqual([]);
    });

    it('reads the install from Play\'s installer and the referrer, as RN does', async () => {
        let contract = await openContract(device());
        const source = (referrer: string | null, installerPackageName: string | null) => value(contract.getAboutInstallerSource({ referrer, installerPackageName })).source;
        expect(source('', 'com.android.vending')).toBe('play-store');
        expect(source(null, 'com.android.vending')).toBe('play-store');
        expect(source('utm_source=google-play', null)).toBe('play-store');
        expect(source('', null)).toBe('sideload');

        expect(source(null, null)).toBe('unknown');
        contract = await openContract(device({ foss: true }));
        expect(source('utm_source=google-play', 'com.android.vending')).toBe('sideload');
        expect(contract.getAboutInstallerSource({ referrer: 1 as never, installerPackageName: null })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });

    it('a native release candidate is offered only newer release candidates, never a React Native stable', async () => {
        const release = (tag: string, prerelease: boolean, draft = false) => ({ tag_name: tag, prerelease, draft, html_url: `https://github.com/dongdongbh/Mindwtr/releases/tag/${tag}` });
        const rc = { version: '1.4.0', releaseVersion: 'v1.4.0-rc.1', releaseCandidateUpdates: true };
        const newer = device({ ...rc, github: [{ status: 200, body: [release('v1.4.1', false), release('v1.4.0-rc.9', true, true), release('v1.4.0-rc.2', true), release('v1.3.9-rc.3', true)] }] });
        let contract = await openContract(newer);
        const offered = value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: 'sideload', play: null, marketAvailable: false }));
        expect(offered.badge).toBe(true);
        expect(offered.notices).toHaveLength(1);
        expect(offered.notices[0]).toMatchObject({ kind: 'alert' });
        expect((offered.notices[0] as { message: string }).message).toContain('v1.4.0-rc.1 → v1.4.0-rc.2');
        expect((offered.notices[0] as { buttons: { url?: string }[] }).buttons[1].url).toBe('https://github.com/dongdongbh/Mindwtr/releases/tag/v1.4.0-rc.2');
        expect(newer.events.find((event) => event[0] === 'fetch')![1]).toMatchObject({ url: 'https://api.github.com/repos/dongdongbh/Mindwtr/releases?per_page=30' });

        contract = await openContract(device({ ...rc, github: [{ status: 200, body: [release('v1.4.5', false), release('v1.4.0-rc.1', true)] }] }));
        const stableOnly = value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: 'sideload', play: null, marketAvailable: false }));
        expect(stableOnly.badge).toBe(false);
        expect(stableOnly.notices[0]).toMatchObject({ kind: 'toast', tone: 'success' });

        contract = await openContract(device({ ...rc, github: [{ status: 200, body: [release('v1.4.5', false)] }] }));
        expect(value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: 'play-store', play: { error: 'Play unavailable' }, marketAvailable: true })).badge).toBe(false);

        contract = await openContract(device({ version: '1.4.0', releaseVersion: 'v1.4.0-rc.1', github: [{ status: 200, body: release('v1.4.5', false) }] }));
        expect(value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: 'sideload', play: null, marketAvailable: false })).badge).toBe(true);
    });

    it('a FOSS build\'s Check for updates is RN\'s info toast', async () => {
        const contract = await openContract(device({ foss: true }));
        const t = getTranslator('en');
        expect(value(await contract.runAboutUpdateCheck({ mode: 'manual', installerSource: 'sideload', play: null, marketAvailable: false })).notices).toEqual([{
            kind: 'toast', title: resolveI18nText(t, 'settings.aboutMobile.updatesAreManagedByYourDistributionSource', {}),
            message: resolveI18nText(t, 'settings.aboutMobile.inAppUpdateChecksAreDisabledInThisFossBuild', {}), tone: 'info', durationMs: 4800,
        }]);
    });

    it('rate and links open RN\'s urls', async () => {
        const contract = await openContract(device());
        const about = value(contract.getAboutSettings({ installerSource: 'play-store' }));
        const opened = observed('links: rate, website, tutorials, privacy, terms, sponsor').events.filter((event) => event[0] === 'openURL').map((event) => event[1]);
        expect([about.rate.urls[0], ...['website', 'tutorials', 'privacy', 'terms', 'sponsor'].map((id) => about.rows.find((row) => row.id === id)!.url)]).toEqual(opened);
        expect(about.rate.urls[1]).toBe('https://play.google.com/store/apps/details?id=tech.dongdongbh.mindwtr');
    });


    const feedback = scenarios.filter((scenario) => scenario.steps?.some((step) => step.tap === 'settings.feedback'));
    it.each(feedback.map((scenario) => [scenario.name, scenario] as const))('%s: feedback as RN sends it', async (_name, scenario) => {
        const rn = observed(scenario.name);
        const draft = { category: 'bug', message: '', email: '', location: '', includeDiagnostics: false };
        const locations: Record<string, string> = { 'settings.feedbackWhereSync': 'sync', 'settings.feedbackWhereInbox': 'inbox' };
        for (const step of scenario.steps ?? []) {
            if (step.tap === 'settings.feedbackCategoryFeature') { draft.category = 'feature'; draft.includeDiagnostics = false; draft.location = ''; }
            if (step.tap === 'settings.feedbackCategoryOther') { draft.category = 'other'; draft.includeDiagnostics = false; draft.location = ''; }
            if (typeof step.tap === 'string' && locations[step.tap]) draft.location = draft.location === locations[step.tap] ? '' : locations[step.tap];
            if (step.type) draft[(step.type as { field: 'message' | 'email' }).field] = (step.type as { text: string }).text;
            if (typeof step.diagnostics === 'boolean') draft.includeDiagnostics = step.diagnostics;
        }
        const bound = device({ foss: scenario.foss, feedbackEndpointUrl: scenario.feedbackEndpointUrl, feedbackStatus: scenario.feedbackStatus });
        const contract = await openContract(bound);
        const installerSource = installer(scenario);
        const check = value(contract.checkAboutFeedback({ message: draft.message, email: draft.email, sending: false, error: null, category: draft.category, location: draft.location }));
        expect(check.messageMaxLength).toBe(draft.location ? 4000 - `Where: ${draft.location === 'sync' ? 'Sync' : 'Inbox'}\n\n`.length : 4000);
        const submitTap = rn.events.find((event) => event[0] === 'tap' && event[1] === 'settings.feedbackSubmit')!;
        expect(check.canSubmit).toBe(submitTap[2] === 'enabled');
        const lastScreen = rn.screens.at(-1)!;
        if (!check.canSubmit) {
            if (check.visibleError) expect(lastScreen).toContain(check.visibleError);
            return;
        }
        const answer = value(await contract.submitAboutFeedback({ draft, installerSource }));
        expect(bound.events).toEqual(rn.events.filter((event) => event[0] === 'fetch'));
        if (answer.sent) expect(lastScreen).toContain(label('en', 'settings.feedbackSent'));
        else expect(lastScreen).toContain(answer.failed);

        const github = rn.events.find((event) => event[0] === 'openURL');
        if (github) expect(value(contract.getAboutSettings({ installerSource })).feedback.text.gitHub[draft.category as 'bug'].url).toBe(github[1]);
    });

    it('refuses a blank message and an invalid email with RN\'s lines, sending nothing', async () => {
        const bound = device({ feedbackEndpointUrl: 'https://feedback.example.test/submit' });
        const contract = await openContract(bound);
        const draft = { category: 'bug', message: ' ', email: '', location: '', includeDiagnostics: false };
        expect(value(await contract.submitAboutFeedback({ draft, installerSource: 'sideload' })).refused).toBe(label('en', 'settings.feedbackRequired'));
        expect(value(await contract.submitAboutFeedback({ draft: { ...draft, message: 'x', email: 'a@b' }, installerSource: 'sideload' })).refused)
            .toBe(label('en', 'settings.feedbackInvalidEmail'));
        expect(bound.events).toEqual([]);
        expect(contract.submitAboutFeedback({ draft: { ...draft, location: 'kitchen' }, installerSource: 'sideload' })).resolves.toMatchObject({ ok: false });
    });

    it('sends the heartbeat RN sends, from the synced settings', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const rn = (fixture.observations.heartbeats as { name: string; sent: boolean; events: Event[] }[]);
        const config = { heartbeatUrl: 'https://analytics.example.test/', releaseVersion: '1.3.4-rc.2' };
        const first = device(config);
        let contract = await openContract(first);
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: true });

        const profileId = useTaskStore.getState().settings.analyticsProfileId;
        const sentBody = (first.events[1][1] as { body: Record<string, string> }).body;
        expect(sentBody.profile_id).toBe(profileId);
        delete sentBody.profile_id;
        expect(JSON.parse(JSON.stringify(first.events).split('made-id').join('<uuid>'))).toEqual(rn.find((entry) => entry.name === 'first heartbeat makes the distinct id')!.events);
        const profile = device({ ...config, storage: { 'mindwtr-analytics-distinct-id': ' stored-id ' } });
        contract = await openContract(profile, 'en', { analyticsProfileId: 'profile-1' });
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: true });
        expect(profile.events).toEqual(rn.find((entry) => entry.name === 'stored id and profile id')!.events);
        const off = device(config);
        contract = await openContract(off, 'en', { analytics: { heartbeatEnabled: false } });
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: false });
        expect(off.events).toEqual([]);
        const dev = device({ ...config, isDev: true });
        contract = await openContract(dev);
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: false });
        expect(dev.events).toEqual([]);
        const unset = device();
        contract = await openContract(unset);
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: false });
        expect(unset.events).toEqual([]);
    });

    it('sends the iOS heartbeat like RN iOS from a heartbeat-only host, iPad counted as a tablet', async () => {
        const bound = device({ heartbeatUrl: 'https://analytics.example.test/', version: '1.4.0', releaseVersion: 'v1.4.0-rc.1' });
        bound.host.app = { ...bound.host.app, platform: 'ios', platformVersion: '17.5.1', osRelease: '17.5.1', isPad: true };
        const contract = await openContract(bound, 'en', {}, 'analyticsAbout');
        expect(value(contract.getDataSettings()).diagnostics.analytics?.edit).toEqual({ type: 'analyticsOptOut', value: true });
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: true });
        const fetches = bound.events.filter((event) => event[0] === 'fetch');
        expect(fetches).toHaveLength(1);
        const sent = fetches[0][1] as { url: string; method: string; body: Record<string, string> };
        expect(sent.url).toBe('https://analytics.example.test/');
        expect(sent.method).toBe('POST');
        expect(sent.body).toEqual({ distinct_id: 'made-id', profile_id: useTaskStore.getState().settings.analyticsProfileId, platform: 'ios',
            channel: 'app-store', app_version: '1.4.0-rc.1', version: '1.4.0-rc.1', device_class: 'tablet', os_major: 'ios-17', locale: 'en-US' });
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: false });
        expect(bound.events.filter((event) => event[0] === 'fetch')).toHaveLength(1);
    });

    it('sends the device model with the heartbeat and drops characters outside the model alphabet', async () => {
        const bound = device({ heartbeatUrl: 'https://analytics.example.test/', version: '1.4.0', releaseVersion: 'v1.4.0' });
        bound.host.app = { ...bound.host.app, platform: 'android', platformVersion: 36, osRelease: '16', deviceModel: ' samsung SM-F966U\u0000<x> ' };
        const contract = await openContract(bound, 'en', {}, 'analyticsAbout');
        expect(value(await contract.sendAboutHeartbeat())).toEqual({ sent: true });
        const sent = bound.events.filter((event) => event[0] === 'fetch')[0][1] as { body: Record<string, string> };
        expect(sent.body.device_model).toBe('samsung SM-F966Ux');
        expect(sent.body.device_class).toBe('phone');
    });

    it('sends RN\'s opt-out event once after the opt-out is saved, and re-arms it after opting back in', async () => {
        const bound = device({ heartbeatUrl: 'https://analytics.example.test/', storage: { 'mindwtr-analytics-distinct-id': 'rn-id' } });
        bound.host.app = { ...bound.host.app, platform: 'ios', platformVersion: '17.5.1', osRelease: '17.5.1' };
        const contract = await openContract(bound, 'en', {}, 'analyticsAbout');
        const optOuts = () => bound.events.filter((event) => event[0] === 'fetch')
            .map((event) => (event[1] as { body: Record<string, string> }).body)
            .filter((body) => body.event === 'opt_out');
        expect(value(await contract.setDataSetting({ requestId: '00000000-0000-4000-8000-000000000011', edit: { type: 'analyticsOptOut', value: true } })).changed).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(optOuts()).toHaveLength(0);
        expect(bound.storage.has('mindwtr-analytics-opt-out-sent')).toBe(false);
        expect(value(await contract.syncAboutAnalyticsOptOut())).toEqual({ sent: true });
        expect(optOuts()).toHaveLength(1);
        expect(optOuts()[0]).toMatchObject({ distinct_id: 'rn-id', analytics_enabled: 'false' });
        expect(value(await contract.syncAboutAnalyticsOptOut())).toEqual({ sent: false });
        expect(optOuts()).toHaveLength(1);
        await useTaskStore.getState().updateSettings({ analytics: { heartbeatEnabled: true } });
        expect(value(await contract.syncAboutAnalyticsOptOut())).toEqual({ sent: false });
        await useTaskStore.getState().updateSettings({ analytics: { heartbeatEnabled: false } });
        expect(value(await contract.syncAboutAnalyticsOptOut())).toEqual({ sent: true });
        expect(optOuts()).toHaveLength(2);
    });

    it('asks for the store review when RN would, recording the attempt first, on Android and iOS', async () => {
        const rn = fixture.observations.storeReviews as { name: string; requested: boolean; storage: Record<string, string> }[];
        const day = 24 * 60 * 60 * 1000;
        const days = (count: number) => Array.from({ length: count }, (_, index) => new Date(NOW - index * day).toISOString().slice(0, 10));
        const state = (extra: Record<string, unknown> = {}) => JSON.stringify({ firstSeenAt: new Date(NOW - 20 * day).toISOString(), activeDayKeys: days(8), ...extra });
        const cases: { name: string; stored?: string; foss?: boolean; hasAction?: boolean }[] = [
            { name: 'eligible', stored: state() },
            { name: 'no state yet' },
            { name: 'unreadable state', stored: '{' },
            { name: 'too new', stored: state({ firstSeenAt: new Date(NOW - 3 * day).toISOString() }) },
            { name: 'too few active days', stored: state({ activeDayKeys: days(3) }) },
            { name: 'recent attempt', stored: state({ storeReview: { lastAttemptAt: new Date(NOW - 30 * day).toISOString(), attemptCount: 1 } }) },
            { name: 'old attempt', stored: state({ storeReview: { lastAttemptAt: new Date(NOW - 100 * day).toISOString(), attemptCount: 1 } }) },
            { name: 'recent other prompt', stored: state({ lastInterruptivePromptAt: new Date(NOW - 2 * day).toISOString() }) },
            { name: 'no review action', stored: state(), hasAction: false },
            { name: 'foss build', stored: state(), foss: true },
        ];
        expect(cases.map((entry) => entry.name)).toEqual(rn.map((item) => item.name));
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        for (const platform of ['android', 'ios'] as const) {
            for (const entry of cases) {
                const bound = device({ foss: entry.foss, storage: entry.stored === undefined ? {} : { 'mindwtr:local-user-prompts:v1': entry.stored } });
                bound.host.app = { ...bound.host.app, platform };
                const contract = await openContract(bound);
                const answer = value(await contract.attemptAboutStoreReview({ storeReviewAvailable: entry.hasAction ?? true }));
                const expected = rn.find((item) => item.name === entry.name)!;
                expect(answer.request, `${platform} ${entry.name}`).toBe(expected.requested);
                expect(Object.fromEntries(bound.storage.entries()), `${platform} ${entry.name}`).toEqual(expected.storage);
            }
        }
    });

    it('draws Data\'s analytics switch in a build with the heartbeat, and opts out as RN does', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        const t = getTranslator('en');
        const none = await openContract(device());
        expect(value(none.getDataSettings()).diagnostics.analytics).toBeNull();
        expect(none.setDataSetting({ requestId: '00000000-0000-4000-8000-000000000001', edit: { type: 'analyticsOptOut', value: true } }))
            .resolves.toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        const bound = device({ heartbeatUrl: 'https://analytics.example.test/', storage: { 'mindwtr-analytics-distinct-id': 'id-6' } });
        const contract = await openContract(bound);
        const analytics = value(contract.getDataSettings()).diagnostics.analytics!;
        expect(analytics).toEqual({
            label: t('settings.analyticsHeartbeat'), description: t('settings.analyticsHeartbeatDesc'), value: false,
            edit: { type: 'analyticsOptOut', value: true },
            confirm: { title: t('settings.analyticsHeartbeatDisableTitle'), message: t('settings.analyticsHeartbeatDisableDesc'),
                keepLabel: t('settings.analyticsHeartbeatKeepEnabled'), disableLabel: t('settings.analyticsHeartbeatDisableConfirm') },
        });
        expect(value(await contract.setDataSetting({ requestId: '00000000-0000-4000-8000-000000000002', edit: analytics.edit })).changed).toBe(true);
        await vi.waitFor(() => expect(bound.storage.get('mindwtr-analytics-opt-out-sent')).toBe(new Date(NOW).toISOString()));
        expect(useTaskStore.getState().settings.analytics?.heartbeatEnabled).toBe(false);
        const optOut = bound.events.find((event) => event[0] === 'fetch')![1] as { body: Record<string, string> };
        expect(optOut.body).toMatchObject({ event: 'opt_out', analytics_enabled: 'false', distinct_id: 'id-6' });

        const sends = bound.events.length;
        expect(value(await contract.setDataSetting({ requestId: '00000000-0000-4000-8000-000000000002', edit: analytics.edit })).changed).toBe(true);
        expect(bound.events.length).toBe(sends);
        const back = value(contract.getDataSettings()).diagnostics.analytics!;
        expect(back).toMatchObject({ value: true, edit: { type: 'analyticsOptOut', value: false } });
        expect(value(await contract.setDataSetting({ requestId: '00000000-0000-4000-8000-000000000003', edit: back.edit })).changed).toBe(true);
        await vi.waitFor(() => expect(bound.storage.has('mindwtr-analytics-opt-out-sent')).toBe(false));
        expect(useTaskStore.getState().settings.analytics?.heartbeatEnabled).toBe(true);
    });

    it('answers ACTION_FAILED without an About host', async () => {
        const contract = await openContract(null);
        expect(contract.getAboutSettings({ installerSource: 'sideload' })).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
        expect(current).toBeNull();
    });
});
