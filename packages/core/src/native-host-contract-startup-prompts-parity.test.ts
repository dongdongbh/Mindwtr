import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAndroidInstallerSource, type AndroidInstallerSource } from './about-settings-model';
import { MOBILE_ONBOARDING_STORAGE_KEY } from './first-run-onboarding';
import {
    buildMobileStartupPromptDescriptors,
    fetchMobileUpdateReminderInfo,
    resolveMobileDonationPromptAllowed,
    resolveMobileUpdateReminderAllowed,
    type UpdateReminderFetcher,
} from './mobile-startup-prompts';
import { createNativeHostContract, type NativeAboutHost, type NativeHostResult } from './native-host-contract';
import { runStartupPromptsOnce } from './startup-prompt-run';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from './store';
import { LOCAL_USER_PROMPT_STATE_KEY, recordLocalPromptActivity, recordPromptActivity, type UserPromptState } from './user-prompts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-12T12:00:00Z');
const VERSION = '1.3.4';
const RELEASES_API = 'http://127.0.0.1:9/latest';
const PLAY_REFERRER = 'utm_source=google-play&utm_medium=organic';

type Release = { tag_name: string; published_at: string; html_url: string };
type Scenario = {
    name: string;
    platform: 'android' | 'ios';
    foss?: boolean;
    referrer?: string | null;
    installerPackageName?: string | null;
    donationEnabled: boolean;
    state?: UserPromptState;
    release?: Release;
};

const value = <T,>(result: NativeHostResult<T>): T => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.value;
};

const activeOn = (daysAgo: number[]): UserPromptState => daysAgo.reduce<UserPromptState>((state, ago) => recordPromptActivity(state, NOW - ago * DAY_MS), {});
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, index) => from - index);
const newUser = activeOn([2, 1]);
const settledUser = activeOn([30, 10]);
const longTimeUser = activeOn(range(40, 16));
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY_MS).toISOString();
const release = (tag: string, daysAgo: number): Release => ({ tag_name: tag, published_at: iso(daysAgo), html_url: `https://github.com/dongdongbh/Mindwtr/releases/tag/${tag}` });

const SCENARIOS: Scenario[] = [
    { name: 'new Android user, donation build', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true, state: newUser },
    { name: 'no prompt state yet', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true },
    { name: 'long-time Play user, donation build', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true, state: longTimeUser },
    { name: 'long-time Play user, build without donation', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: false, state: longTimeUser },
    { name: 'long-time user, another prompt 2 days ago', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true,
        state: { ...longTimeUser, lastInterruptivePromptAt: iso(2) } },
    { name: 'donation shown 100 days ago', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true,
        state: { ...longTimeUser, donation: { askedEver: true, lastShownAt: iso(100) } } },
    { name: 'donation shown 200 days ago', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true,
        state: { ...longTimeUser, donation: { askedEver: true, lastShownAt: iso(200) } } },
    { name: 'asked before with no showing time', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: true,
        state: { ...longTimeUser, donation: { askedEver: true } } },
    { name: 'FOSS long-time user, donation build', platform: 'android', foss: true, referrer: null, donationEnabled: true, state: longTimeUser },
    { name: 'settled GitHub APK user, minor release out', platform: 'android', referrer: '', donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'settled GitHub APK user installed by a file manager', platform: 'android', referrer: '', installerPackageName: 'com.google.android.documentsui',
        donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'settled Play user, minor release out', platform: 'android', referrer: PLAY_REFERRER, donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'settled user with Play as installer and no referrer', platform: 'android', referrer: '', installerPackageName: 'com.android.vending',
        donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'settled user whose referrer read failed', platform: 'android', referrer: null, donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'settled FOSS user, minor release out', platform: 'android', foss: true, referrer: null, donationEnabled: false, state: settledUser, release: release('v1.4.0', 1) },
    { name: 'new GitHub APK user, minor release out', platform: 'android', referrer: '', donationEnabled: false, state: newUser, release: release('v1.4.0', 1) },
    { name: 'GitHub APK user who dismissed that release', platform: 'android', referrer: '', donationEnabled: false,
        state: { ...settledUser, update: { dismissedVersion: '1.4.0' } }, release: release('v1.4.0', 1) },
    { name: 'GitHub APK user, update checked an hour ago', platform: 'android', referrer: '', donationEnabled: false,
        state: { ...settledUser, update: { lastCheckedAt: new Date(NOW - 60 * 60 * 1000).toISOString() } }, release: release('v1.4.0', 1) },
    { name: 'GitHub APK user, fresh patch release', platform: 'android', referrer: '', donationEnabled: false, state: settledUser, release: release('v1.3.5', 3) },
    { name: 'GitHub APK user, patch release past its grace', platform: 'android', referrer: '', donationEnabled: false, state: settledUser, release: release('v1.3.5', 30) },
    { name: 'GitHub APK user already current', platform: 'android', referrer: '', donationEnabled: false, state: settledUser, release: release('v1.3.4', 30) },
    { name: 'GitHub APK long-time user, release and donation both due', platform: 'android', referrer: '', donationEnabled: true, state: longTimeUser, release: release('v1.4.0', 1) },
    { name: 'long-time iOS user, donation build', platform: 'ios', donationEnabled: true, state: longTimeUser },
    { name: 'long-time iOS user, build without donation', platform: 'ios', donationEnabled: false, state: longTimeUser },
    { name: 'new iOS user, donation build', platform: 'ios', donationEnabled: true, state: newUser },
    { name: 'settled iOS user, minor release out', platform: 'ios', donationEnabled: true, state: settledUser, release: release('v1.4.0', 1) },
];

const storedFor = (scenario: Scenario): Record<string, string> => ({
    [MOBILE_ONBOARDING_STORAGE_KEY]: 'dismissed',
    ...(scenario.state ? { [LOCAL_USER_PROMPT_STATE_KEY]: JSON.stringify(scenario.state) } : {}),
});

const githubFetcher = (scenario: Scenario, fetched: string[]): UpdateReminderFetcher => async (url) => {
    fetched.push(url);
    if (!scenario.release) throw new Error('No release queued');
    return { ok: true, status: 200, json: async () => scenario.release };
};

const freezeClock = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
};

async function rnDecision(scenario: Scenario) {
    freezeClock();
    const map = new Map(Object.entries(storedFor(scenario)));
    const storage = { getItem: async (key: string) => map.get(key) ?? null, setItem: async (key: string, next: string) => { map.set(key, next); } };
    const fetched: string[] = [];
    const androidInstallerSource: AndroidInstallerSource = scenario.platform !== 'android' ? 'play-store'
        : scenario.foss ? 'sideload'
            : scenario.referrer === null || scenario.referrer === undefined ? 'unknown'
                : resolveAndroidInstallerSource(scenario.referrer, scenario.installerPackageName ?? null);
    const promptStateSnapshot = await recordLocalPromptActivity(storage, Date.now());
    const [donationPromptAllowed, updateReminderAllowed] = await Promise.all([
        resolveMobileDonationPromptAllowed({ platform: scenario.platform, donationPromptEnabled: scenario.donationEnabled, isExpoGo: false }),
        resolveMobileUpdateReminderAllowed({ platform: scenario.platform, androidInstallerSource, isExpoGo: false, isFossBuild: scenario.foss ?? false }),
    ]);
    const descriptors = buildMobileStartupPromptDescriptors({
        storage, dataReady: true, canonicalDataReady: true, mobileOnboardingDismissed: true, visibleDataCount: 1,
        readSyncBackend: async () => 'off', onSyncBackendReadError: () => undefined,
        updateReminderAllowed, donationPromptAllowed, promptStateSnapshot,
        onUpdateCheckRecordError: () => undefined,
        fetchUpdateInfo: () => fetchMobileUpdateReminderInfo(VERSION, githubFetcher(scenario, fetched), RELEASES_API),
        onUpdateReminderInfo: () => undefined,
        getSupportPrompt: () => useTaskStore.getState().settings.supportPrompt,
    });
    const run = runStartupPromptsOnce(descriptors);
    await vi.runAllTimersAsync();
    const id = await run;
    await vi.runAllTimersAsync();
    return { id, fetched, state: map.get(LOCAL_USER_PROMPT_STATE_KEY) ?? null };
}

async function openStore() {
    await flushPendingSave();
    resetForTests();
    let data = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: {} };
    setStorageAdapter({
        getData: async () => JSON.parse(JSON.stringify(data)),
        saveData: async (next) => { data = JSON.parse(JSON.stringify(next)); },
    });
    useTaskStore.setState({ error: null, persistenceFailure: null, isLoading: false, editLockCount: 0 } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
}

async function nativeDecision(scenario: Scenario) {
    vi.useRealTimers();
    await openStore();
    const map = new Map(Object.entries(storedFor(scenario)));
    const fetched: string[] = [];
    const fetcher = githubFetcher(scenario, fetched);
    const host: NativeAboutHost = {
        app: {
            appName: 'Mindwtr', version: VERSION, releaseVersion: '', build: '154', packageName: 'tech.dongdongbh.mindwtr',
            isFossBuild: scenario.foss ?? false, isDev: false, platform: scenario.platform, platformVersion: 34, osRelease: '14',
            feedbackEndpointUrl: '', analyticsHeartbeatUrl: '', analyticsHeartbeatChannel: '', githubReleasesApi: RELEASES_API,
        },
        storage: {
            getItem: async (key) => map.get(key) ?? null,
            setItem: async (key, next) => { map.set(key, next); },
            removeItem: async (key) => { map.delete(key); },
        },
        fetcher: ((url: string) => fetcher(url, { headers: {} })) as unknown as NativeAboutHost['fetcher'],
        locale: () => 'en-US',
        generateId: () => 'made-id',
        feedbackDiagnostics: async () => null,
        logWarn: () => undefined,
        logInfo: () => undefined,
    };
    const contract = createNativeHostContract(scenario.platform === 'ios'
        ? { startupPromptHost: { ...host, fetcher: () => Promise.reject(new Error('Update checks are not available on iOS')) } }
        : { about: host });
    value(await contract.setLanguage({ storedLanguage: 'en', systemLocale: 'en-US' }));
    value(await contract.activate({ writeSafetyReady: true }));
    const installerSource = scenario.platform === 'ios' ? 'play-store'
        : value(contract.getAboutInstallerSource({ referrer: scenario.referrer ?? null, installerPackageName: scenario.installerPackageName ?? null })).source;
    freezeClock();
    const run = contract.beginStartupPrompts({ installerSource, donationEnabled: scenario.donationEnabled });
    await vi.runAllTimersAsync();
    const prompt = value(await run).prompt;
    return { id: prompt ? prompt.id : null, fetched, state: map.get(LOCAL_USER_PROMPT_STATE_KEY) ?? null };
}

describe('startup prompts: native decisions replay React Native\'s inputs', () => {
    afterEach(() => { vi.useRealTimers(); });

    it.each(SCENARIOS)('$name', async (scenario) => {
        const rn = await rnDecision(scenario);
        const native = await nativeDecision(scenario);
        expect(native).toEqual(rn);
    });

    it('covers every prompt outcome', async () => {
        const outcomes = new Set<string | null>();
        for (const scenario of SCENARIOS) outcomes.add((await rnDecision(scenario)).id);
        expect([...outcomes].sort()).toEqual(['donation', 'update-reminder', null].sort());
    });
});
