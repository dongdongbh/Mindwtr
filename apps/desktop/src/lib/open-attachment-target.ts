import { open as openShell } from '@tauri-apps/plugin-shell';
import { isLocalAttachmentPath, resolveAttachmentOpenTarget, toAttachmentBrowserUrl } from './attachment-paths';
import { isTauriRuntime } from './runtime';
import { invokeNative } from './tauri-invoke';
import { isSandboxMode, parseEntityOpenUrl } from '@mindwtr/core';
import { isUpNoteHref, openExternalLink, requireDirectExternalLink } from './external-link';
import { OpenAttachmentTaskEvent } from './navigation-events';
import { logInfo } from './app-log';

export async function openAttachmentTarget(uri: string, attachmentId?: string): Promise<void> {
    if (isSandboxMode()) throw new Error('Unavailable in sandbox.');
    const trimmed = uri.trim();
    if (!trimmed) return;
    const target = parseEntityOpenUrl(trimmed);
    if (target?.kind === 'task') {
        window.dispatchEvent(new OpenAttachmentTaskEvent(target.id));
        return;
    }
    const externalLink = isLocalAttachmentPath(trimmed) ? null : requireDirectExternalLink(trimmed, 'attachment');
    if (isUpNoteHref(uri)) {
        await openExternalLink(uri, 'attachment');
        return;
    }

    if (isTauriRuntime()) {
        if (externalLink) {
            await openShell(externalLink);
            if (/^joplin:\/\//i.test(trimmed)) void logInfo('Joplin link handed to the OS', {
                scope: 'links', force: true,
                extra: { },
            });
            return;
        }

        await invokeNative('open_path', {
            path: resolveAttachmentOpenTarget(trimmed),
            attachmentId,
        });
        return;
    }

    window.open(toAttachmentBrowserUrl(trimmed), '_blank', 'noopener,noreferrer');
}
