import { createCompactLinkTitle, getBareHttpUrl } from './attachment-link-utils';
import { capturedLinkTitleChange, isStillEligible, linkTitlePatch, type LinkTitleChange } from './link-title-enrichment';
import type { NativeHostResult } from './native-host-contract';
import { fail, isObjectRecord, isText } from './native-host-contract-menu-views';
import { createNativeRequestReceipts, runStoreWrite, settleWrite } from './native-request-receipts';
import { isSandboxMode, isWorkspaceTransitionActive } from './sandbox';
import { useTaskStore } from './store';
import type { Attachment, Task } from './types';
import { extractWebPageTitle, getWebPageTitleRequestUrl } from './web-page-title';

export const NATIVE_LINK_TITLE_HTML_LIMIT = 128 * 1024;

export type NativeLinkTitleTarget = { target: { url: string; change: LinkTitleChange } | null };
export type NativeLinkTitleTargetInput =
    | { kind: 'capture'; taskId: string; text: string }
    | { kind: 'attachment'; taskId: string; attachmentId: string };
export type NativeLinkTitleResult = { applied: boolean };

const id = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= 500;
const hasKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
    Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));

const witness = (attachment: Pick<Attachment, 'id' | 'title' | 'uri' | 'updatedAt'>) =>
    ({ id: attachment.id, title: attachment.title, uri: attachment.uri, updatedAt: attachment.updatedAt });

function readWitness(value: unknown): ReturnType<typeof witness> | null {
    if (!isObjectRecord(value) || !id(value.id) || !isText(value.title, 10_000) || !isText(value.uri, 10_000)
        || !getBareHttpUrl(value.uri) || !isText(value.updatedAt, 100)) return null;
    return witness(value as Pick<Attachment, 'id' | 'title' | 'uri' | 'updatedAt'>);
}

function readChange(value: unknown): LinkTitleChange | null {
    if (!isObjectRecord(value) || !id(value.id)) return null;
    const attachment = readWitness(value.attachment);
    if (!attachment) return null;
    if (value.kind === 'attachment' && hasKeys(value, ['kind', 'id', 'attachment'])) return { kind: 'attachment', id: value.id, attachment };
    if (value.kind !== 'capture' || !hasKeys(value, ['kind', 'id', 'uri', 'attachment']) || attachment.uri !== value.uri) return null;
    return { kind: 'capture', id: value.id, uri: attachment.uri, attachment };
}

const isBareLinkAddition = (attachment: Attachment): boolean => attachment.kind === 'link' && !attachment.deletedAt
    && getBareHttpUrl(attachment.uri) !== null && attachment.title === createCompactLinkTitle(attachment.uri);

const fetchAllowed = (): boolean => {
    const state = useTaskStore.getState();
    return state.settings.fetchLinkTitles !== false && !state.persistenceFailure && !isSandboxMode() && !isWorkspaceTransitionActive();
};

export function createLinkTitleMethods(deps: {
    readiness: () => NativeHostResult<null>;
    save: () => Promise<NativeHostResult<null>>;
    requestIdPattern: RegExp;
}) {
    const receipts = createNativeRequestReceipts({ save: () => deps.save() });
    const liveTask = (taskId: string): Task | undefined => {
        const task = useTaskStore.getState()._tasksById.get(taskId);
        return task && !task.deletedAt ? task : undefined;
    };

    return {
        getLinkTitleTarget(input: NativeLinkTitleTargetInput): NativeHostResult<NativeLinkTitleTarget> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            if (isObjectRecord(input) && input.kind === 'attachment') {
                if (!hasKeys(input, ['kind', 'taskId', 'attachmentId']) || !id(input.taskId) || !id(input.attachmentId)) {
                    return fail('INVALID_INPUT', 'A task ID and its link attachment ID are required');
                }
                const task = liveTask(input.taskId);
                const attachment = task?.attachments?.find((row) => row.id === input.attachmentId);
                const url = attachment && isBareLinkAddition(attachment) ? getWebPageTitleRequestUrl(attachment.uri) : null;
                if (!task || !attachment || !url || !fetchAllowed()) return { ok: true, value: { target: null } };
                return { ok: true, value: { target: { url, change: { kind: 'attachment', id: task.id, attachment: witness(attachment) } } } };
            }
            if (!isObjectRecord(input) || !hasKeys(input, ['kind', 'taskId', 'text']) || input.kind !== 'capture'
                || !id(input.taskId) || !isText(input.text, 10_000)) {
                return fail('INVALID_INPUT', 'A captured task ID and its text are required');
            }
            const uri = getBareHttpUrl(input.text);
            const task = liveTask(input.taskId);
            const change = uri && task ? capturedLinkTitleChange(task, uri) : null;
            const url = change && change.kind === 'capture' ? getWebPageTitleRequestUrl(change.uri) : null;
            if (!change || !url || !fetchAllowed() || !isStillEligible(task, change)) return { ok: true, value: { target: null } };
            const { attachment } = change;
            return { ok: true, value: { target: { url, change: { ...change, attachment: witness(attachment) } } } };
        },

        async applyLinkTitle(input: { requestId: string; change: LinkTitleChange; html: string }): Promise<NativeHostResult<NativeLinkTitleResult>> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
            const change = isObjectRecord(input) ? readChange(input.change) : null;
            if (!change || !hasKeys(input, ['requestId', 'change', 'html']) || typeof input.requestId !== 'string'
                || !deps.requestIdPattern.test(input.requestId) || !isText(input.html, NATIVE_LINK_TITLE_HTML_LIMIT)) {
                return fail('INVALID_INPUT', 'A request UUID, a captured link and its bounded page text are required');
            }
            const title = extractWebPageTitle(input.html);
            return receipts.run<NativeLinkTitleResult>(input.requestId, JSON.stringify(['linkTitle', change, title]), async () => {
                const task = liveTask(change.id);
                if (!title || !fetchAllowed() || !isStillEligible(task, change)) return { ok: true, value: { applied: false } };
                const patch = linkTitlePatch(task, change, title, new Date().toISOString());
                if (!patch) return { ok: true, value: { applied: false } };
                const written = await runStoreWrite(() => useTaskStore.getState().updateTask(task.id, patch));
                return settleWrite(written, { applied: true });
            });
        },
    };
}
