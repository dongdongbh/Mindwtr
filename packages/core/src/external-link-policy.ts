import { isSafeMarkdownExternalHref } from './markdown-links';

export type ExternalLinkPlatform = 'desktop' | 'phone';

export type ExternalLinkDecision =
    | { action: 'open' | 'own' | 'ask' | 'refuse'; type: string; href: string }
    | { action: 'none' };

export const MAX_ASKED_LINK_LENGTH = 2048;
export const MAX_ASKED_LINK_TYPE_LENGTH = 40;

const LINK_TYPE = /^([a-z][a-z0-9+.-]+):/i;
const OWN_LINK_TYPE = /^mindwtr(?:-(?:native-dev|native-bench|upgradetest))?$/;
const HOST_WITH_PORT = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d/i;
const WEB_LINK_WITHOUT_SITE = /^https?:\/\/[/\\]*(?:$|[?#])/i;
const HIDDEN_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const NOT_ALLOWED_IN_URI = /[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/gu;

export const NEVER_OPENED_LINK_TYPES: ReadonlySet<string> = new Set([
    'javascript', 'vbscript', 'jscript', 'data', 'blob', 'filesystem', 'about', 'view-source', 'jar',
    'file', 'content', 'intent', 'android-app', 'android.resource', 'package',
    'prefs', 'app-prefs', 'x-apple.systempreferences', 'itms-services',
]);

export const NEVER_OPENED_ON_DESKTOP_LINK_TYPES: ReadonlySet<string> = new Set([
    'search', 'search-ms', 'shell', 'ldap', 'ldaps', 'microsoft-edge', 'windowsdefender', 'hcp', 'its', 'mk', 'res', 'help',
    'smb', 'cifs', 'afp', 'nfs', 'dav', 'davs', 'webdav', 'webdavs', 'sftp',
    'ssh', 'telnet', 'rlogin', 'tn3270', 'x-man-page', 'applescript',
    'apt', 'snap', 'appstream', 'jnlp', 'jnlps',
]);

function isNeverOpened(type: string, platform: ExternalLinkPlatform): boolean {
    return NEVER_OPENED_LINK_TYPES.has(type)
        || (platform === 'desktop' && (type.startsWith('ms-') || NEVER_OPENED_ON_DESKTOP_LINK_TYPES.has(type)));
}

function encodeForQuestion(link: string): string | null {
    if (HIDDEN_CHARACTER.test(link)) return null;
    try {
        const encoded = link.replace(NOT_ALLOWED_IN_URI, encodeURIComponent);
        return encoded.length > MAX_ASKED_LINK_LENGTH ? null : encoded;
    } catch {
        return null;
    }
}

function readLinkType(href: string): string | null {
    return HOST_WITH_PORT.test(href) ? null : LINK_TYPE.exec(href)?.[1].toLowerCase() ?? null;
}

function lacksTarget(href: string, type: string): boolean {
    if (href.length === type.length + 1) return true;
    const opensWithoutQuestion = isSafeMarkdownExternalHref(`${type}://`);
    return opensWithoutQuestion && (!isSafeMarkdownExternalHref(href) || WEB_LINK_WITHOUT_SITE.test(href));
}

export function isIncompleteExternalLink(raw: string): boolean {
    const href = raw.trim();
    const type = readLinkType(href);
    return type !== null && lacksTarget(href, type);
}

export function classifyExternalLink(raw: string, platform: ExternalLinkPlatform): ExternalLinkDecision {
    const href = raw.trim();
    const type = readLinkType(href);
    if (type === null) return { action: 'none' };
    const incomplete = lacksTarget(href, type);
    if (!incomplete && isSafeMarkdownExternalHref(href)) return { action: 'open', type, href: href.replace(/[ "]/g, encodeURIComponent) };
    if (OWN_LINK_TYPE.test(type)) return { action: 'own', type, href };
    if (isNeverOpened(type, platform) || type.length > MAX_ASKED_LINK_TYPE_LENGTH) return { action: 'refuse', type, href };
    const shown = encodeForQuestion(href);
    if (shown === null) return { action: 'refuse', type, href };
    return incomplete ? { action: 'none' } : { action: 'ask', type, href: shown };
}

export function externalLinkTypeForLog(type: string): string {
    if (type.startsWith('ms-')) return 'ms-*';
    return NEVER_OPENED_LINK_TYPES.has(type) || NEVER_OPENED_ON_DESKTOP_LINK_TYPES.has(type) ? type : 'other';
}
