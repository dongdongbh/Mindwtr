const LEADING_SPACE = /^[\s\u0085]+/u;
const FILE_SCHEME = 'file://';

export function isLocalCalendarSourceUrl(url: string): boolean {
    const address = url.replace(LEADING_SPACE, '').toLowerCase();
    return address.startsWith(FILE_SCHEME) || address.startsWith('content://');
}

export function isNetworkCalendarFileUrl(url: string): boolean {
    const address = url.replace(LEADING_SPACE, '');
    if (!address.toLowerCase().startsWith(FILE_SCHEME)) return false;
    try {
        return decodeURIComponent(address.slice(FILE_SCHEME.length)).replace(/\\/g, '/').startsWith('//');
    } catch {
        return false;
    }
}
