import { getBareHttpUrl } from './attachment-link-utils';
import { capturedLinkTitleChange, isStillEligible, linkTitlePatch, type LinkTitleChange } from './link-title-enrichment';
import type { NativeHostResult } from './native-host-contract';
import { fail, isObjectRecord, isText } from './native-host-contract-menu-views';
import { createNativeRequestReceipts, runStoreWrite, settleWrite } from './native-request-receipts';
import { isSandboxMode, isWorkspaceTransitionActive } from './sandbox';
import { useTaskStore } from './store';
import type { Task } from './types';
import { extractWebPageTitle, getWebPageTitleRequestUrl } from './web-page-title';

export const NATIVE_LINK_TITLE_HTML_LIMIT = 128 * 1024;

export type NativeLinkTitleTarget = { target: { url: string; change: LinkTitleChange } | null };
export type NativeLinkTitleResult = { applied: boolean };

const id = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= 500;
const hasKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
    Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));

function readChange(value: unknown): LinkTitleChange | null {
    if (!isObjectRecord(value) || value.kind !== 'capture' || !hasKeys(value, ['kind', 'id', 'uri', 'attachment'])
        || !id(value.id) || !isText(value.uri, 10_000) || !getBareHttpUrl(value.uri)) return null;
    const attachment = value.attachment;
    if (!isObjectRecord(attachment) || !id(attachment.id) || !isText(attachment.title, 10_000)
        || attachment.uri !== value.uri || !isText(attachment.updatedAt, 100)) return null;
    return { kind: 'capture', id: value.id, uri: value.uri,
        attachment: { id: attachment.id, title: attachment.title, uri: attachment.uri, updatedAt: attachment.updatedAt } };
}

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
        getLinkTitleTarget(input: { kind: 'capture'; taskId: string; text: string }): NativeHostResult<NativeLinkTitleTarget> {
            const ready = deps.readiness();
            if (!ready.ok) return ready;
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
            return { ok: true, value: { target: { url, change: { ...change,
                attachment: { id: attachment.id, title: attachment.title, uri: attachment.uri, updatedAt: attachment.updatedAt } } } } };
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
