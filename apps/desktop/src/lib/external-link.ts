import { classifyExternalLink, externalLinkTypeForLog, isSandboxMode, tFallback } from '@mindwtr/core';
import { open } from '@tauri-apps/plugin-shell';
import { logInfo, logWarn } from './app-log';
import { isTauriRuntime } from './runtime';
import { useUiStore } from '../store/ui-store';

const canFallBackToBrowser = (href: string): boolean => /^(?:https?|mailto|tel|mid):/i.test(href);
type LinkSurface = 'markdown' | 'attachment' | 'person';

export class ExternalLinkRefusedError extends Error {
    constructor() {
        super('External link refused.');
        this.name = 'ExternalLinkRefusedError';
    }
}

export const getExternalLinkRefusedMessage = (t: (key: string) => string): string => (
    tFallback(t, 'links.refused', 'Mindwtr did not open this link because it may not be safe.')
);

export function requireDirectExternalLink(raw: string, surface: LinkSurface): string {
    const link = classifyExternalLink(raw, 'desktop');
    if (link.action === 'open') return link.href;
    void logWarn('External link refused', {
        scope: 'links', force: true,
        extra: {
            releaseCheck: 'v1.4.2/link-refused',
            linkType: link.action === 'none' ? 'none' : externalLinkTypeForLog(link.type),
            surface,
        },
    });
    throw new ExternalLinkRefusedError();
}

export const isUpNoteHref = (href: string): boolean => /^upnote:\/\//i.test(href);


export async function openExternalLink(raw: string, surface: LinkSurface): Promise<void> {
    if (isSandboxMode()) throw new Error('Unavailable in sandbox.');
    const href = requireDirectExternalLink(raw, surface);
    const upnote = isUpNoteHref(href);
    try {
        if (isTauriRuntime()) {
            try {
                await open(href);
                if (upnote) void logInfo('UpNote link handed to the OS', {
                    scope: 'links', force: true,
                    extra: { outcome: 'opened', surface, scheme: 'upnote' },
                });
                return;
            } catch (error) {

                if (!canFallBackToBrowser(href)) throw error;
            }
        }


        window.open(href, '_blank', 'noopener,noreferrer');
    } catch (error) {
        if (upnote) void logWarn('UpNote link handoff failed', {
            scope: 'links', force: true,
            extra: { outcome: 'failed', surface, scheme: 'upnote' },
        });
        throw error;
    }
}

export function showExternalLinkFailure(href: string, t: (key: string) => string): string {
    const message = tFallback(t, 'markdown.openLinkFailed', 'Could not open this link. Make sure the app that handles it is installed. You can copy the link and open it there.');
    useUiStore.getState().showToast(message, 'error', 10_000, {
        label: tFallback(t, 'markdown.copyLink', 'Copy link'),
        onClick: () => {
            void (async () => {
                try {
                    await navigator.clipboard.writeText(href);
                } catch {
                    useUiStore.getState().showToast(tFallback(t, 'markdown.copyLinkFailed', 'Could not copy this link.'), 'error');
                }
            })();
        },
    });
    return message;
}
