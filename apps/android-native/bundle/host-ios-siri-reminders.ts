import { applySiriReminderRequest, projectSiriReminders, type SiriReminderRequest } from '../../../packages/core/src/siri-reminder-actions';
import { flushPendingSave, getStorageAdapter } from '../../../packages/core/src/store';

const TASK_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_CLAIMS = 32;

type Json = Record<string, unknown>;
type Deps = {
    current: () => void;
    requireSaved: () => void;
    acknowledged: (context: { operation: string; outcome: string; reason?: string }) => void;
};

const invalid = () => new Error('INVALID_INPUT: Native iOS Siri Reminder request is invalid');
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const parse = (raw: unknown, maxLength: number): unknown => {
    if (typeof raw !== 'string' || raw.length > maxLength) throw invalid();
    try { return JSON.parse(raw); } catch { throw invalid(); }
};

export function createIOSSiriReminders(deps: Deps) {
    const available = () => {
        try { deps.current(); return true; } catch { return false; }
    };
    return {
        async snapshot(preferredId: unknown) {
            if (typeof preferredId !== 'string' || (preferredId !== '' && !TASK_ID.test(preferredId))) throw invalid();
            deps.current();
            await flushPendingSave();
            deps.requireSaved();
            const { tasks } = await getStorageAdapter().getData({ requireCanonical: true, rawTasks: true });
            deps.current();
            return { version: 1, generatedAt: new Date().toISOString(), ...projectSiriReminders(tasks, preferredId || undefined) };
        },
        async apply(requestJSON: unknown, claimedJSON: unknown) {
            const request = parse(requestJSON, MAX_REQUEST_BYTES), claimed = parse(claimedJSON, 64 * MAX_CLAIMS);
            if (!isRecord(request) || typeof request.id !== 'string' || typeof request.operation !== 'string'
                || typeof request.version !== 'number' || typeof request.replayOnly !== 'boolean'
                || typeof request.createdAt !== 'number' || typeof request.expiresAt !== 'number'
                || !isRecord(request.fields) || !Array.isArray(request.clearFields)
                || !request.clearFields.every((field) => typeof field === 'string')
                || (request.targetId !== undefined && typeof request.targetId !== 'string')
                || (request.expectedToken !== undefined && typeof request.expectedToken !== 'string')
                || !Array.isArray(claimed) || claimed.length === 0 || claimed.length > MAX_CLAIMS
                || !claimed.every((id) => typeof id === 'string' && TASK_ID.test(id))
                || !claimed.some((id) => (id as string).toLowerCase() === (request.id as string).toLowerCase())) throw invalid();
            deps.current();
            deps.requireSaved();
            const result = await applySiriReminderRequest(request as SiriReminderRequest, available, claimed as string[]);
            deps.acknowledged({ operation: request.operation, outcome: result.outcome,
                ...(result.outcome === 'rejected' ? { reason: result.reason } : {}) });
            return result.outcome === 'persisted' ? { outcome: 'persisted', task: JSON.stringify(result.task) } : result;
        },
    };
}
