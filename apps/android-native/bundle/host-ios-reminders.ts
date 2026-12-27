import { logInfo } from '@mindwtr/core';
import type { NativeReminderAlarm, NativeReminderAlarmPlan } from '../../../packages/core/src/native-host-contract-reminders';
import type { NativeHostResult } from '../../../packages/core/src/native-host-contract';

const unavailable = () => new Error('NOT_READY: Reminder reconciliation is unavailable');
const ordinaryLimit = 2 ** 30;
const names = ['mindwtr:local:alarms:v1', 'mindwtr:native:reminders:v1'];
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
    required.every((name) => Object.hasOwn(value, name)) && Object.keys(value).every((name) => required.includes(name) || optional.includes(name));
const id = (value: unknown, snooze = false): value is number => Number.isInteger(value)
    && Number(value) >= (snooze ? ordinaryLimit : 1) && Number(value) < (snooze ? 2 ** 31 : ordinaryLimit);
const ordinary = (value: string) => /^(task|project):.+$/.test(value)
    || ['digest:morning', 'digest:evening', 'digest:weekly-review'].includes(value);
const snooze = (value: string) => /^snooze:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const textMap = (value: unknown): value is Record<string, string> => record(value) && Object.values(value).every((entry) => typeof entry === 'string');
const instant = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 8_640_000_000_000_000;
const signedTime = (value: string, repeat: unknown) => {
    if (repeat === 'daily' || repeat === 'weekly') {
        return (repeat === 'daily' ? /^daily:([01][0-9]|2[0-3]):[0-5][0-9]$/ : /^weekly:[0-6]:([01][0-9]|2[0-3]):[0-5][0-9]$/).test(value);
    }
    const milliseconds = Date.parse(value);
    return repeat === 'once' && Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
};
const signature = (value: unknown, marked: boolean) => {
    if (typeof value !== 'string' || (marked && !value.startsWith('native:'))) return false;
    try {
        const raw: unknown = JSON.parse(marked ? value.slice(7) : value);
        return record(raw) && exact(raw, ['title', 'message', 'fireAt', 'repeatInterval', 'hasSnoozeAction', 'data'], ['hasCompleteAction', 'timeZone'])
            && typeof raw.title === 'string' && typeof raw.message === 'string' && typeof raw.fireAt === 'string'
            && ['once', 'daily', 'weekly'].includes(String(raw.repeatInterval)) && typeof raw.hasSnoozeAction === 'boolean'
            && signedTime(raw.fireAt, raw.repeatInterval)
            && (!Object.hasOwn(raw, 'hasCompleteAction') || raw.hasCompleteAction === true) && textMap(raw.data)

            && (!Object.hasOwn(raw, 'timeZone') || raw.repeatInterval !== 'once' && typeof raw.timeZone === 'string' && raw.timeZone !== '');
    } catch { return false; }
};
const parsed = (raw: string | null) => {
    if (raw === null) return {};
    if (typeof raw !== 'string' || raw.length > 1024 * 1024 || new TextEncoder().encode(raw).byteLength > 1024 * 1024) throw unavailable();
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw unavailable(); }
    if (!record(value)) throw unavailable();
    return value;
};
const rnEntry = (entry: unknown) => record(entry) && exact(entry, ['id'], ['signature', 'pending', 'fireAtMs'])
    && typeof entry.id === 'number' && Number.isFinite(entry.id)
    && (!Object.hasOwn(entry, 'signature') || typeof entry.signature === 'string' && !entry.signature.startsWith('native:'))
    && (!Object.hasOwn(entry, 'pending') || entry.pending === true)
    && (!Object.hasOwn(entry, 'fireAtMs') || typeof entry.fireAtMs === 'number' && Number.isFinite(entry.fireAtMs));
const rnEntryCount = (map: Record<string, unknown>) => {
    const entries = Object.values(map);
    return entries.length > 0 && entries.every(rnEntry) ? entries.length : 0;
};

export function readOwnedIosReminderMaps(alarms: string | null, state: string | null) {
    const stored = parsed(alarms), native = parsed(state), taken = new Map<number, string>();
    const map = rnEntryCount(stored) > 0 ? {} : stored;
    for (const [name, entry] of Object.entries(map)) {
        if (!ordinary(name) || !record(entry) || !exact(entry, ['id', 'signature'], ['pending']) || !id(entry.id)
            || !signature(entry.signature, true) || Object.hasOwn(entry, 'pending') && entry.pending !== true
            || taken.has(entry.id)) throw unavailable();
        taken.set(entry.id, name);
    }
    for (const [name, entry] of Object.entries(native)) {
        if (!record(entry) || taken.has(Number(entry.id)) && taken.get(Number(entry.id)) !== name) throw unavailable();
        if (entry.kind === 'delivered') {
            if (!ordinary(name) || !exact(entry, ['kind', 'id', 'firedAtMs'], ['signature']) || !id(entry.id)
                || !instant(entry.firedAtMs) || Object.hasOwn(entry, 'signature') && !signature(entry.signature, false)) throw unavailable();
        } else if (entry.kind === 'snooze') {
            if (!snooze(name) || !exact(entry, ['kind', 'id', 'fireAtMs', 'details', 'armed']) || !id(entry.id, true)
                || !instant(entry.fireAtMs) || typeof entry.armed !== 'boolean' || !record(entry.details)
                || typeof entry.details.title !== 'string' || typeof entry.details.message !== 'string'
                || typeof entry.details.tag !== 'string' || typeof entry.details.play_sound !== 'boolean'
                || !textMap(entry.details.data) || !ordinary(entry.details.data.alarmKey ?? '')) throw unavailable();
        } else { throw unavailable(); }
        taken.set(Number(entry.id), name);
    }
    return { map, state: native };
}

const sameJson = (left: unknown, right: unknown): boolean => {
    const pending: [unknown, unknown][] = [[left, right]];
    while (pending.length) {
        const [a, b] = pending.pop()!;
        if (a === b) continue;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
        const keys = Object.keys(a);
        if (keys.length !== Object.keys(b).length) return false;
        for (const key of keys) {
            if (!Object.hasOwn(b, key)) return false;
            pending.push([(a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]]);
        }
    }
    return true;
};
type SnoozeDependencies = {
    preview: (input: unknown) => NativeHostResult<NativeReminderAlarm>;
    plan: (input: { storedState: string | null; alarm: NativeReminderAlarm; permissionGranted: boolean }) => NativeHostResult<{
        stateAhead: string | null; state: string | null; schedule: NativeReminderAlarm[];
    }>;
};


export function createIosReminderSnoozeMethods(deps: SnoozeDependencies) {
    const alarmFor = (raw: string): NativeReminderAlarm => {
        if (typeof raw !== 'string' || raw.length > 65_536 || new TextEncoder().encode(raw).byteLength > 65_536) {
            throw new Error('INVALID_INPUT: A bounded reminder Snooze request is required');
        }
        let input: unknown;
        try { input = JSON.parse(raw); } catch { throw new Error('INVALID_INPUT: A bounded reminder Snooze request is required'); }
        const result = deps.preview(input);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.value;
    };
    const matches = (entry: unknown, alarm: NativeReminderAlarm) => record(entry) && entry.kind === 'snooze'
        && entry.id === alarm.id && entry.fireAtMs === alarm.fireAtMs && sameJson(entry.details, alarm.details);
    const validate = (raw: string, storedAlarms: string | null, storedState: string | null, stateAhead: string) => {
        const alarm = alarmFor(raw), before = readOwnedIosReminderMaps(storedAlarms, storedState);
        if (typeof stateAhead !== 'string') throw unavailable();
        const after = readOwnedIosReminderMaps(storedAlarms, stateAhead), target = after.state[alarm.key];
        if (!matches(target, alarm)) throw unavailable();
        const held = before.state[alarm.key];
        if (held) {

            if (!matches(held, alarm) || !sameJson(before.state, after.state)) throw unavailable();
        } else {
            if ((target as Record<string, unknown>).armed !== false
                || Object.keys(after.state).length !== Object.keys(before.state).length + 1) throw unavailable();
            for (const [name, entry] of Object.entries(before.state)) {
                if (!Object.hasOwn(after.state, name) || !sameJson(entry, after.state[name])) throw unavailable();
            }
        }
        return alarm;
    };
    return {
        validate,
        prepare(raw: string, storedAlarms: string | null, storedState: string | null, granted: boolean) {
            const alarm = alarmFor(raw), before = readOwnedIosReminderMaps(storedAlarms, storedState);
            if (typeof granted !== 'boolean' || !granted || Object.hasOwn(before.state, alarm.key)
                || Object.values(before.state).some((entry) => record(entry) && entry.id === alarm.id)
                || alarm.fireAtMs < Date.now() - 24 * 60 * 60_000) throw unavailable();
            const result = deps.plan({ storedState, alarm, permissionGranted: granted });
            if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
            if (result.value.stateAhead === null) throw unavailable();
            validate(raw, storedAlarms, storedState, result.value.stateAhead);
            return { stateAhead: result.value.stateAhead };
        },
    };
}

type PlanInput = { storedAlarms: string | null; storedState: string | null; permissionGranted: boolean;
    remake: string[]; fired: number[]; shown: number[] };
type Dependencies = {
    capture: () => () => void;
    read: () => Promise<[string, string | null][]>;
    plan: (input: PlanInput) => Promise<{ ok: true; value: NativeReminderAlarmPlan } | { ok: false }>;
    acknowledged: (mode: string, scheduled: number, cancelled: number, collapsed: number, rearmed: number, zoned: number) => Promise<void>;
    observation?: { subscribe: (changed: () => void) => () => void; ready: () => boolean; rescheduleDelayMs: number };
};


export function createIosReminderMethods(deps: Dependencies) {
    let owner: { token: string; current: () => void } | null = null;

    let zoned = 0;
    let advanceScheduled = false;
    let startAdvanceScheduled = 0;
    let dateOnlyScheduled = 0;
    let localTimeScheduled = 0;
    let rnRetired = 0;
    let revision = 0, unsubscribe: (() => void) | null = null, resolvedLanguage: string | null = null;
    const changed = () => { revision += 1; };
    const current = (token: string) => {
        if (!owner || owner.token !== token) throw unavailable();
        owner.current();
    };
    const observations = (raw: string) => {
        let values: unknown;
        try { values = JSON.parse(raw); } catch { throw unavailable(); }
        if (!Array.isArray(values) || values.length > 4096 || !values.every((value) => id(value) || id(value, true))
            || new Set(values).size !== values.length) throw unavailable();
        return values as number[];
    };
    return {
        observe() {
            if (!deps.observation) throw unavailable();
            if (!unsubscribe) { changed(); unsubscribe = deps.observation.subscribe(changed); }
            return this.observation();
        },
        observation() {
            if (!unsubscribe || !deps.observation || !Number.isSafeInteger(revision) || revision < 1) throw unavailable();
            let ready = false;
            try { ready = deps.observation.ready() === true; } catch {                                            }
            return { revision, ready, rescheduleDelayMs: deps.observation.rescheduleDelayMs };
        },
        disposeObservation() { const dispose = unsubscribe; unsubscribe = null; dispose?.(); return null; },
        published() { if (unsubscribe) changed(); return null; },
        languageResolved(language: string) {
            if (resolvedLanguage !== language) { resolvedLanguage = language; if (unsubscribe) changed(); }
        },
        begin(token: string) {
            if (owner || typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token)) throw unavailable();
            advanceScheduled = false;
            startAdvanceScheduled = 0;
            dateOnlyScheduled = 0;
            localTimeScheduled = 0;
            rnRetired = 0;
            const check = deps.capture(); check(); owner = { token, current: check }; return null;
        },
        current(token: string) { current(token); return null; },
        end(token: string) { if (owner?.token === token) owner = null; return null; },
        async prepare(token: string, granted: boolean, pendingJSON: string, deliveredJSON: string) {
            current(token);
            if (typeof granted !== 'boolean') throw unavailable();
            const pending = new Set(observations(pendingJSON)), delivered = observations(deliveredJSON), shown = new Set(delivered);
            const values = await deps.read().catch(() => { throw unavailable(); }); current(token);
            if (!Array.isArray(values) || values.length !== 2 || values.some((entry, index) => !Array.isArray(entry)
                || entry.length !== 2 || entry[0] !== names[index] || entry[1] !== null && typeof entry[1] !== 'string')) throw unavailable();
            const storedAlarms = values[0][1], storedState = values[1][1];
            const owned = readOwnedIosReminderMaps(storedAlarms, storedState);
            const retired = rnEntryCount(parsed(storedAlarms));
            zoned = Object.values(owned.map).filter((entry) => record(entry)
                && Object.hasOwn(JSON.parse(String(entry.signature).slice(7)) as object, 'timeZone')).length;

            const remake = Object.entries(owned.map).filter(([, entry]) => record(entry)
                && !pending.has(Number(entry.id))).map(([name]) => name);

            const nowMs = Date.now();
            if (granted) remake.push(...Object.entries(owned.state).filter(([, entry]) => record(entry)
                && entry.kind === 'snooze' && entry.armed === true && Number(entry.fireAtMs) > nowMs
                && !pending.has(Number(entry.id)) && !shown.has(Number(entry.id))).map(([name]) => name));
            const result = await deps.plan({ storedAlarms: retired > 0 ? null : storedAlarms, storedState, permissionGranted: granted,
                remake, fired: delivered, shown: delivered })
                .catch(() => { throw unavailable(); });
            current(token);
            if (!result.ok) throw unavailable();
            readOwnedIosReminderMaps(result.value.alarms, result.value.state);
            if (result.value.writeAhead !== null) readOwnedIosReminderMaps(result.value.writeAhead, storedState);
            advanceScheduled = result.value.schedule.some((alarm) => record(alarm.details.data) && alarm.details.data.kind === 'task-due-advance');

            startAdvanceScheduled = result.value.schedule.some((alarm) => record(alarm.details.data) && alarm.details.data.kind === 'task-start-advance')
                ? result.value.schedule.length : 0;
            dateOnlyScheduled = result.value.schedule.some((alarm) => record(alarm.details.data) && alarm.details.data.dateOnly === 'true')
                ? result.value.schedule.length : 0;
            localTimeScheduled = result.value.schedule.filter((alarm) => alarm.repeat === 'once' && alarm.calendar).length;
            rnRetired = retired;
            return { storedAlarms, storedState, plan: result.value };
        },
        async acknowledge(token: string, mode: string, scheduled: number, cancelled: number, collapsed = 0, rearmed = 0, retiredDelivered = 0) {
            current(token);
            if (!['active', 'inactive', 'revoked'].includes(mode) || !Number.isInteger(scheduled) || scheduled < 0 || scheduled > 64
                || !Number.isInteger(cancelled) || cancelled < 0 || cancelled > 4096
                || !Number.isInteger(collapsed) || collapsed < 0 || collapsed > 4096
                || !Number.isInteger(rearmed) || rearmed < 0 || rearmed > scheduled || rearmed > 64
                || !Number.isInteger(retiredDelivered) || retiredDelivered < 0 || retiredDelivered > 4096) throw unavailable();
            const admitted = zoned; zoned = 0;
            try { await deps.acknowledged(mode, scheduled, cancelled, collapsed, rearmed, admitted); } catch {                                                       }
            const advanceConfirmed = advanceScheduled && scheduled > 0; advanceScheduled = false;
            const startAdvanceConfirmed = startAdvanceScheduled > 0 && scheduled >= startAdvanceScheduled; startAdvanceScheduled = 0;
            const dateOnlyConfirmed = dateOnlyScheduled > 0 && scheduled >= dateOnlyScheduled; dateOnlyScheduled = 0;
            const localTimeConfirmed = scheduled >= localTimeScheduled ? localTimeScheduled : 0; localTimeScheduled = 0;
            const retiredConfirmed = rnRetired; rnRetired = 0;
            try {
                if (retiredConfirmed > 0) logInfo('Native iOS reminders from the previous app retired', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.4.0/ios-rn-reminder-cleanup', outcome: 'retired', count: retiredConfirmed, scheduled } });
                if (retiredDelivered > 0) logInfo('Native iOS delivered reminders from the previous app retired', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.4.1/ios-rn-delivered-reminder-cleanup', outcome: 'retired', count: retiredDelivered } });
                if (dateOnlyConfirmed) logInfo('Date-only reminder scheduled', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.3.9/date-only-reminders', outcome: 'scheduled' } });
                if (localTimeConfirmed > 0) logInfo('Native iOS reminders that follow local time scheduled', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.4.1/ios-local-time-reminders', outcome: 'scheduled', count: localTimeConfirmed } });
                if (advanceConfirmed) logInfo('Advance reminder scheduled', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.3.8/due-advance-reminder', outcome: 'scheduled' } });
                if (startAdvanceConfirmed) logInfo('Start advance reminder scheduled', { scope: 'notifications', force: true,
                    context: { releaseCheck: 'v1.3.8/start-advance-reminder', outcome: 'scheduled' } });
            } catch {                                                      }
            return null;
        },
    };
}
