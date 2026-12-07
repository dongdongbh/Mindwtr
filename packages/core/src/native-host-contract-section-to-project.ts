import type { NativeHostResult } from './native-host-contract';
import { formatI18nTemplate } from './i18n';
import { taskEditValuesEqual as same } from './json-value-equality';
import { detach, exact, record } from './native-host-contract-project-shared';
import { revisionOf } from './native-request-receipts';
import { planSectionToProject, replanSectionToProject, type PreparedSectionToProject } from './section-to-project';
import { ensureDeviceId } from './store-helpers';
import { useTaskStore } from './store';

export type NativeSectionToProjectRequest = {
    requestId: string;
    projectId: string;
    projectRevision: string;
    sectionId: string;
};
export type NativeSectionToProjectResult = {
    projectId: string;
    sectionId: string;
    sourceProjectId: string;
    message: string;
    undoLabel: string;
};
export type NativeSectionToProjectEnvelope = {
    request: NativeSectionToProjectRequest;
    prepared: {
        version: 1;
        kind: 'sectionToProject';
        request: NativeSectionToProjectRequest;
        command: PreparedSectionToProject;
        result: NativeSectionToProjectResult;
    };
};
export type NativeSectionToProjectUndoRequest = { requestId: string; convertRequestId: string };
export type NativeSectionToProjectUndoResult = { id: string; sectionId: string };
export type NativeSectionToProjectUndoEnvelope = {
    request: NativeSectionToProjectUndoRequest;
    prepared: {
        version: 1;
        kind: 'sectionToProjectUndo';
        request: NativeSectionToProjectUndoRequest;
        convert: NativeSectionToProjectEnvelope;
        result: NativeSectionToProjectUndoResult;
    };
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const text = (value: unknown, limit = 500): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit;
const fail = (code: 'INVALID_INPUT' | 'STALE_REVISION' | 'SAVE_FAILED', message: string): NativeHostResult<never> =>
    ({ ok: false, error: { code, message } });

const readRequest = (value: unknown): NativeSectionToProjectRequest | null => {
    const input = detach<Record<string, unknown>>(value);
    return input && exact(input, ['requestId', 'projectId', 'projectRevision', 'sectionId'])
        && typeof input.requestId === 'string' && UUID.test(input.requestId)
        && text(input.projectId) && text(input.projectRevision) && text(input.sectionId)
        ? input as NativeSectionToProjectRequest
        : null;
};

const readEnvelope = (value: unknown): NativeSectionToProjectEnvelope | null => {
    const input = detach<Record<string, unknown>>(value);
    if (!input || !exact(input, ['request', 'prepared']) || !record(input.prepared)) return null;
    const request = readRequest(input.request);
    const raw = input.prepared;
    if (!request || !exact(raw, ['version', 'kind', 'request', 'command', 'result']) || raw.version !== 1
        || raw.kind !== 'sectionToProject' || !same(raw.request, request) || !record(raw.command)
        || !record(raw.result) || !exact(raw.result, ['projectId', 'sectionId', 'sourceProjectId', 'message', 'undoLabel'])
        || raw.result.projectId !== request.requestId || raw.result.sectionId !== request.sectionId
        || raw.result.sourceProjectId !== request.projectId
        || !text(raw.result.message, 512) || !text(raw.result.undoLabel, 512)) return null;
    try {
        const command = raw.command as unknown as PreparedSectionToProject;
        if (command.projectId !== request.requestId || command.sectionId !== request.sectionId
            || command.sourceProjectId !== request.projectId || revisionOf(command.source) !== request.projectRevision
            || !Array.isArray(command.areaProjects) || !Array.isArray(command.sectionTasks)) return null;
        const planned = replanSectionToProject(command);
        return planned.ok && same(planned.command, command) ? input as unknown as NativeSectionToProjectEnvelope : null;
    } catch { return null; }
};

const readUndoRequest = (value: unknown): NativeSectionToProjectUndoRequest | null => {
    const input = detach<Record<string, unknown>>(value);
    return input && exact(input, ['requestId', 'convertRequestId'])
        && typeof input.requestId === 'string' && UUID.test(input.requestId)
        && typeof input.convertRequestId === 'string' && UUID.test(input.convertRequestId)
        && input.requestId !== input.convertRequestId
        ? input as NativeSectionToProjectUndoRequest
        : null;
};

const readUndoEnvelope = (value: unknown): NativeSectionToProjectUndoEnvelope | null => {
    const input = detach<Record<string, unknown>>(value);
    if (!input || !exact(input, ['request', 'prepared']) || !record(input.prepared)) return null;
    const request = readUndoRequest(input.request);
    const raw = input.prepared;
    if (!request || !exact(raw, ['version', 'kind', 'request', 'convert', 'result']) || raw.version !== 1
        || raw.kind !== 'sectionToProjectUndo' || !same(raw.request, request)) return null;
    const convert = readEnvelope(raw.convert);
    return convert && convert.request.requestId === request.convertRequestId
        && record(raw.result) && exact(raw.result, ['id', 'sectionId'])
        && raw.result.id === convert.request.projectId && raw.result.sectionId === convert.request.sectionId
        ? input as unknown as NativeSectionToProjectUndoEnvelope
        : null;
};

export function createSectionToProjectMethods(deps: {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    t: () => (key: string) => string;
}) {
    const failure = (reason: 'conflict' | 'save-failed' | 'invalid', undo: boolean) =>
        fail(reason === 'save-failed' ? 'SAVE_FAILED' : reason === 'invalid' ? 'INVALID_INPUT' : 'STALE_REVISION',
            deps.t()(undo ? 'projects.convertSectionUndoFailed' : 'projects.convertSectionFailed'));

    return {
        prepareSectionToProject(input: NativeSectionToProjectRequest): NativeHostResult<{
            kind: 'prepared';
            prepared: NativeSectionToProjectEnvelope['prepared'];
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const request = readRequest(input);
            if (!request) return fail('INVALID_INPUT', 'A bounded section conversion request is required');
            const state = useTaskStore.getState();
            const source = state._projectsById.get(request.projectId);
            const section = state._allSections.find((row) => row.id === request.sectionId && !row.deletedAt);
            if (!source || revisionOf(source) !== request.projectRevision || !section || section.projectId !== source.id) {
                return fail('STALE_REVISION', deps.t()('projects.convertSectionFailed'));
            }
            const device = ensureDeviceId(state.settings);
            const planned = planSectionToProject(state, request.sectionId, request.requestId, new Date().toISOString(),
                state.settings.deviceId ?? null, device.updated ? device.deviceId : null);
            if (!planned.ok) return fail('INVALID_INPUT', deps.t()('projects.convertSectionFailed'));
            const t = deps.t();
            const prepared = detach<NativeSectionToProjectEnvelope['prepared']>({
                version: 1,
                kind: 'sectionToProject',
                request,
                command: planned.command,
                result: {
                    projectId: request.requestId,
                    sectionId: request.sectionId,
                    sourceProjectId: request.projectId,
                    message: formatI18nTemplate(t('projects.convertSectionSuccess'), {
                        section: planned.preview.sectionTitle,
                        count: planned.command.tasks.length,
                    }),
                    undoLabel: t('common.undo'),
                },
            });
            return prepared && readEnvelope({ request, prepared })
                ? { ok: true, value: { kind: 'prepared', prepared } }
                : fail('INVALID_INPUT', 'Section conversion exceeds the bounded native journal');
        },

        validatePreparedSectionToProject(input: NativeSectionToProjectEnvelope): NativeHostResult<NativeSectionToProjectResult> {
            const envelope = readEnvelope(input);
            return envelope ? { ok: true, value: envelope.prepared.result } : fail('INVALID_INPUT', 'Prepared section conversion does not match');
        },

        async commitPreparedSectionToProject(input: NativeSectionToProjectEnvelope): Promise<NativeHostResult<NativeSectionToProjectResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const envelope = readEnvelope(input);
            if (!envelope) return fail('INVALID_INPUT', 'Prepared section conversion does not match');
            const applied = await useTaskStore.getState().convertSectionToProject(envelope.prepared.command);
            if (!applied.success) return failure(applied.reason, false);
            const saved = await deps.save();
            return saved.ok ? { ok: true, value: envelope.prepared.result } : saved;
        },

        prepareSectionToProjectUndo(input: {
            request: NativeSectionToProjectUndoRequest;
            convert: NativeSectionToProjectEnvelope;
        }): NativeHostResult<{ kind: 'prepared'; prepared: NativeSectionToProjectUndoEnvelope['prepared'] }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const raw = detach<Record<string, unknown>>(input);
            if (!raw || !exact(raw, ['request', 'convert'])) return fail('INVALID_INPUT', 'Section conversion Undo requires its request and confirmed conversion');
            const request = readUndoRequest(raw.request);
            const convert = readEnvelope(raw.convert);
            if (!request || !convert || convert.request.requestId !== request.convertRequestId) {
                return fail('INVALID_INPUT', deps.t()('projects.convertSectionUndoFailed'));
            }
            const prepared = detach<NativeSectionToProjectUndoEnvelope['prepared']>({
                version: 1,
                kind: 'sectionToProjectUndo',
                request,
                convert,
                result: { id: convert.request.projectId, sectionId: convert.request.sectionId },
            });
            return prepared && readUndoEnvelope({ request, prepared })
                ? { ok: true, value: { kind: 'prepared', prepared } }
                : fail('INVALID_INPUT', 'Section conversion Undo exceeds the bounded native journal');
        },

        validatePreparedSectionToProjectUndo(input: NativeSectionToProjectUndoEnvelope): NativeHostResult<NativeSectionToProjectUndoResult> {
            const envelope = readUndoEnvelope(input);
            return envelope ? { ok: true, value: envelope.prepared.result } : fail('INVALID_INPUT', 'Prepared section conversion Undo does not match');
        },

        async commitPreparedSectionToProjectUndo(input: NativeSectionToProjectUndoEnvelope): Promise<NativeHostResult<NativeSectionToProjectUndoResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const envelope = readUndoEnvelope(input);
            if (!envelope) return fail('INVALID_INPUT', 'Prepared section conversion Undo does not match');
            const applied = await useTaskStore.getState().undoSectionToProject(envelope.prepared.convert.prepared.command);
            if (!applied.success) return failure(applied.reason, true);
            const saved = await deps.save();
            return saved.ok ? { ok: true, value: envelope.prepared.result } : saved;
        },
    };
}
