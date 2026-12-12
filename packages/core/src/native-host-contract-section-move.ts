import type { NativeHostResult } from './native-host-contract';
import { formatI18nTemplate } from './i18n';
import { taskEditValuesEqual as same } from './json-value-equality';
import { detach, exact, record } from './native-host-contract-project-shared';
import { revisionOf } from './native-request-receipts';
import {
    createSectionMoveToProjectPreviewer,
    getSectionMoveToProjectEligibility,
    planSectionMoveToProject,
    type PreparedSectionMoveToProject,
} from './section-move-to-project';
import { ensureDeviceId } from './store-helpers';
import { useTaskStore } from './store';
import { getProjectAccentColor } from './task-accent-color';

export type NativeSectionMoveToProjectRequest = {
    requestId: string;
    projectId: string;
    projectRevision: string;
    sectionId: string;
    sectionRevision: string;
    destinationProjectId: string;
    destinationRevision: string;
};
export type NativeSectionMoveToProjectResult = {
    sectionId: string;
    sourceProjectId: string;
    destinationProjectId: string;
    message: string;
    undoLabel: string;
};
export type NativePreparedSectionMoveToProject = {
    version: 1;
    kind: 'sectionMoveToProject';
    request: NativeSectionMoveToProjectRequest;
    command: PreparedSectionMoveToProject;
    result: NativeSectionMoveToProjectResult;
};
export type NativeSectionMoveToProjectEnvelope = {
    request: NativeSectionMoveToProjectRequest;
    prepared: NativePreparedSectionMoveToProject;
};
export type NativeSectionMoveToProjectUndoRequest = {
    requestId: string;
    moveRequestId: string;
};
export type NativePreparedSectionMoveToProjectUndo = {
    version: 1;
    kind: 'sectionMoveToProjectUndo';
    request: NativeSectionMoveToProjectUndoRequest;
    move: NativeSectionMoveToProjectEnvelope;
    result: { id: string; sectionId: string };
};
export type NativeSectionMoveToProjectUndoEnvelope = {
    request: NativeSectionMoveToProjectUndoRequest;
    prepared: NativePreparedSectionMoveToProjectUndo;
};
export type NativeSectionMoveToProjectDestination = {
    id: string;
    title: string;
    revision: string;
    summary: string;
    color: string | null;
};
export type NativeSectionMoveToProjectOptions = {
    projectId: string;
    projectRevision: string;
    sectionId: string;
    sectionRevision: string;
    sectionTitle: string;
    canMove: boolean;
    destinations: NativeSectionMoveToProjectDestination[];
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const text = (value: unknown, limit = 500): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit;
const fail = (code: 'INVALID_INPUT' | 'STALE_REVISION' | 'SAVE_FAILED', message: string): NativeHostResult<never> =>
    ({ ok: false, error: { code, message } });

const readRequest = (value: unknown): NativeSectionMoveToProjectRequest | null => {
    const input = detach<Record<string, unknown>>(value);
    return input
        && exact(input, ['requestId', 'projectId', 'projectRevision', 'sectionId', 'sectionRevision', 'destinationProjectId', 'destinationRevision'])
        && typeof input.requestId === 'string' && UUID.test(input.requestId)
        && text(input.projectId) && text(input.projectRevision)
        && text(input.sectionId) && text(input.sectionRevision)
        && text(input.destinationProjectId) && text(input.destinationRevision)
        && input.projectId !== input.destinationProjectId
        ? input as NativeSectionMoveToProjectRequest
        : null;
};

const readEnvelope = (value: unknown): NativeSectionMoveToProjectEnvelope | null => {
    const input = detach<Record<string, unknown>>(value);
    if (!input || !exact(input, ['request', 'prepared']) || !record(input.prepared)) return null;
    const request = readRequest(input.request);
    const raw = input.prepared;
    if (!request || !exact(raw, ['version', 'kind', 'request', 'command', 'result']) || raw.version !== 1
        || raw.kind !== 'sectionMoveToProject' || !same(raw.request, request) || !record(raw.command)
        || !record(raw.result) || !exact(raw.result, ['sectionId', 'sourceProjectId', 'destinationProjectId', 'message', 'undoLabel'])
        || raw.result.sectionId !== request.sectionId
        || raw.result.sourceProjectId !== request.projectId
        || raw.result.destinationProjectId !== request.destinationProjectId
        || !text(raw.result.message, 512) || !text(raw.result.undoLabel, 512)) return null;
    try {
        const command = raw.command as unknown as PreparedSectionMoveToProject;
        if (command.sectionId !== request.sectionId
            || command.sourceProjectId !== request.projectId
            || command.destinationProjectId !== request.destinationProjectId
            || revisionOf(command.source) !== request.projectRevision
            || revisionOf(command.section.before) !== request.sectionRevision
            || revisionOf(command.destination) !== request.destinationRevision
            || !Array.isArray(command.sourceSections) || !Array.isArray(command.destinationSections)
            || !Array.isArray(command.sourceTasks) || !Array.isArray(command.destinationTasks)) return null;
        const planned = planSectionMoveToProject({
            _allProjects: [command.source, command.destination],
            _allSections: [...command.sourceSections, ...command.destinationSections],
            _allTasks: [...command.sourceTasks, ...command.destinationTasks],
            settings: {},
        }, request.sectionId, request.destinationProjectId, command.preparedAt, command.deviceIdBefore, command.deviceIdToInitialize);
        return planned.ok && same(planned.command, command) ? input as unknown as NativeSectionMoveToProjectEnvelope : null;
    } catch { return null; }
};

const readUndoRequest = (value: unknown): NativeSectionMoveToProjectUndoRequest | null => {
    const input = detach<Record<string, unknown>>(value);
    return input && exact(input, ['requestId', 'moveRequestId'])
        && typeof input.requestId === 'string' && UUID.test(input.requestId)
        && typeof input.moveRequestId === 'string' && UUID.test(input.moveRequestId)
        && input.requestId !== input.moveRequestId
        ? input as NativeSectionMoveToProjectUndoRequest
        : null;
};

const readUndoEnvelope = (value: unknown): NativeSectionMoveToProjectUndoEnvelope | null => {
    const input = detach<Record<string, unknown>>(value);
    if (!input || !exact(input, ['request', 'prepared']) || !record(input.prepared)) return null;
    const request = readUndoRequest(input.request);
    const raw = input.prepared;
    if (!request || !exact(raw, ['version', 'kind', 'request', 'move', 'result']) || raw.version !== 1
        || raw.kind !== 'sectionMoveToProjectUndo' || !same(raw.request, request)) return null;
    const move = readEnvelope(raw.move);
    return move && move.request.requestId === request.moveRequestId
        && record(raw.result) && exact(raw.result, ['id', 'sectionId'])
        && raw.result.id === move.request.projectId && raw.result.sectionId === move.request.sectionId
        ? input as unknown as NativeSectionMoveToProjectUndoEnvelope
        : null;
};

export function createSectionMoveToProjectMethods(deps: {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    t: () => (key: string) => string;
}) {
    const failure = (reason: 'conflict' | 'save-failed' | 'invalid', undo: boolean) =>
        fail(reason === 'save-failed' ? 'SAVE_FAILED' : reason === 'invalid' ? 'INVALID_INPUT' : 'STALE_REVISION',
            deps.t()(undo ? 'projects.moveSectionUndoFailed' : 'projects.moveSectionFailed'));

    return {
        getSectionMoveToProjectConversionOptions(input: {
            projectId: string;
            projectRevision: string;
            sectionId: string;
        }): NativeHostResult<NativeSectionMoveToProjectOptions> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const query = detach<Record<string, unknown>>(input);
            if (!query || !exact(query, ['projectId', 'projectRevision', 'sectionId'])
                || !text(query.projectId) || !text(query.projectRevision) || !text(query.sectionId)) {
                return fail('INVALID_INPUT', 'A bounded project, revision, and section are required');
            }
            const state = useTaskStore.getState();
            const source = state._projectsById.get(query.projectId);
            if (!source || source.deletedAt || source.purgedAt || revisionOf(source) !== query.projectRevision) {
                return fail('STALE_REVISION', 'Project changed since the detail was read');
            }
            const eligible = getSectionMoveToProjectEligibility(state, query.sectionId);
            if (!eligible.ok || eligible.source.id !== source.id) {
                return fail('STALE_REVISION', deps.t()('projects.moveSectionFailed'));
            }
            const t = deps.t();
            const preview = createSectionMoveToProjectPreviewer(state, eligible.section.id);
            const areas = new Map(state._allAreas.map((area) => [area.id, area]));
            const destinations = state._allProjects.flatMap((project) => {
                const shown = preview(project.id);
                if (!shown.ok) return [];
                return [{
                    id: project.id,
                    title: project.title,
                    revision: revisionOf(project),
                    summary: formatI18nTemplate(shown.taskCount === 1 ? t('projects.moveSectionSummarySingular') : t('projects.moveSectionSummary'), {
                        section: shown.sectionTitle,
                        count: shown.taskCount,
                        destination: shown.destinationTitle,
                    }),
                    color: getProjectAccentColor(project, areas) ?? null,
                }];
            });
            const options = detach<NativeSectionMoveToProjectOptions>({
                projectId: source.id,
                projectRevision: query.projectRevision,
                sectionId: eligible.section.id,
                sectionRevision: revisionOf(eligible.section),
                sectionTitle: eligible.section.title,
                canMove: true,
                destinations,
            });
            return options ? { ok: true, value: options } : fail('INVALID_INPUT', 'Section move options exceed the native bound');
        },

        prepareSectionMoveToProjectConversion(input: NativeSectionMoveToProjectRequest): NativeHostResult<{
            kind: 'prepared';
            prepared: NativePreparedSectionMoveToProject;
        }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const request = readRequest(input);
            if (!request) return fail('INVALID_INPUT', 'A bounded section move request is required');
            const state = useTaskStore.getState();
            const source = state._projectsById.get(request.projectId);
            const destination = state._projectsById.get(request.destinationProjectId);
            const section = state._allSections.find((row) => row.id === request.sectionId && !row.deletedAt);
            if (!source || revisionOf(source) !== request.projectRevision
                || !destination || revisionOf(destination) !== request.destinationRevision
                || !section || section.projectId !== source.id || revisionOf(section) !== request.sectionRevision) {
                return fail('STALE_REVISION', deps.t()('projects.moveSectionFailed'));
            }
            const device = ensureDeviceId(state.settings);
            const planned = planSectionMoveToProject(
                state,
                request.sectionId,
                request.destinationProjectId,
                new Date().toISOString(),
                state.settings.deviceId ?? null,
                device.updated ? device.deviceId : null,
            );
            if (!planned.ok) return fail('INVALID_INPUT', deps.t()('projects.moveSectionFailed'));
            const t = deps.t();
            const prepared = detach<NativePreparedSectionMoveToProject>({
                version: 1,
                kind: 'sectionMoveToProject',
                request,
                command: planned.command,
                result: {
                    sectionId: request.sectionId,
                    sourceProjectId: request.projectId,
                    destinationProjectId: request.destinationProjectId,
                    message: formatI18nTemplate(t('projects.moveSectionSuccess'), {
                        section: planned.preview.sectionTitle,
                        destination: planned.preview.destinationTitle,
                    }),
                    undoLabel: t('common.undo'),
                },
            });
            return prepared && readEnvelope({ request, prepared })
                ? { ok: true, value: { kind: 'prepared', prepared } }
                : fail('INVALID_INPUT', 'Section move exceeds the bounded native journal');
        },

        validatePreparedSectionMoveToProject(input: NativeSectionMoveToProjectEnvelope): NativeHostResult<NativeSectionMoveToProjectResult> {
            const envelope = readEnvelope(input);
            return envelope ? { ok: true, value: envelope.prepared.result } : fail('INVALID_INPUT', 'Prepared section move does not match');
        },

        async commitPreparedSectionMoveToProject(input: NativeSectionMoveToProjectEnvelope): Promise<NativeHostResult<NativeSectionMoveToProjectResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const envelope = readEnvelope(input);
            if (!envelope) return fail('INVALID_INPUT', 'Prepared section move does not match');
            const applied = await useTaskStore.getState().moveSectionToProject(envelope.prepared.command);
            if (!applied.success) return failure(applied.reason, false);
            const saved = await deps.save();
            return saved.ok ? { ok: true, value: envelope.prepared.result } : saved;
        },

        prepareSectionMoveToProjectUndo(input: {
            request: NativeSectionMoveToProjectUndoRequest;
            move: NativeSectionMoveToProjectEnvelope;
        }): NativeHostResult<{ kind: 'prepared'; prepared: NativePreparedSectionMoveToProjectUndo }> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const raw = detach<Record<string, unknown>>(input);
            if (!raw || !exact(raw, ['request', 'move'])) return fail('INVALID_INPUT', 'Section move Undo requires its request and confirmed move');
            const request = readUndoRequest(raw.request);
            const move = readEnvelope(raw.move);
            if (!request || !move || move.request.requestId !== request.moveRequestId) {
                return fail('INVALID_INPUT', deps.t()('projects.moveSectionUndoFailed'));
            }
            const prepared = detach<NativePreparedSectionMoveToProjectUndo>({
                version: 1,
                kind: 'sectionMoveToProjectUndo',
                request,
                move,
                result: { id: move.request.projectId, sectionId: move.request.sectionId },
            });
            return prepared && readUndoEnvelope({ request, prepared })
                ? { ok: true, value: { kind: 'prepared', prepared } }
                : fail('INVALID_INPUT', 'Section move Undo exceeds the bounded native journal');
        },

        validatePreparedSectionMoveToProjectUndo(input: NativeSectionMoveToProjectUndoEnvelope): NativeHostResult<{ id: string; sectionId: string }> {
            const envelope = readUndoEnvelope(input);
            return envelope ? { ok: true, value: envelope.prepared.result } : fail('INVALID_INPUT', 'Prepared section move Undo does not match');
        },

        async commitPreparedSectionMoveToProjectUndo(input: NativeSectionMoveToProjectUndoEnvelope): Promise<NativeHostResult<{ id: string; sectionId: string }>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const envelope = readUndoEnvelope(input);
            if (!envelope) return fail('INVALID_INPUT', 'Prepared section move Undo does not match');
            const applied = await useTaskStore.getState().undoMoveSectionToProject(envelope.prepared.move.prepared.command);
            if (!applied.success) return failure(applied.reason, true);
            const saved = await deps.save();
            return saved.ok ? { ok: true, value: envelope.prepared.result } : saved;
        },
    };
}
