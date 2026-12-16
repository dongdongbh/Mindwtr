import { readFileSync } from 'fs';
import { createHash, timingSafeEqual, type BinaryLike } from 'crypto';
import { BEARER_TOKEN_PATTERN, logWarn } from './server-config';

export function getToken(req: Request): string | null {
    const auth = req.headers.get('authorization') || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const token = match[1].trim();
    if (!BEARER_TOKEN_PATTERN.test(token)) return null;
    return token;
}

export function tokenToKey(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

export type AllowedAuthTokens = {
    readonly digests: readonly Buffer[];
    readonly accountKeys: readonly string[];
    readonly groupedEntries: readonly { readonly position: number; readonly accountKey: string }[];
    readonly keys: ReadonlySet<string>;
    readonly size: number;
};

export class AuthTokenConfigError extends Error {}

type AllowlistEntry = { token: string; accountKey: string; grouped: boolean };

const ACCOUNT_KEY_PATTERN = /^[a-f0-9]{64}$/;

export type AllowedAuthTokenInput = AllowedAuthTokens | Iterable<string> | null;

function tokenToDigest(token: BinaryLike): Buffer {
    return createHash('sha256').update(token).digest();
}

function isAllowedAuthTokens(value: AllowedAuthTokenInput): value is AllowedAuthTokens {
    return Boolean(value && typeof value === 'object' && 'digests' in value);
}


function parseAllowlistEntry(entry: string, position: number): AllowlistEntry {
    const separator = entry.indexOf('@');
    if (separator < 0) return { token: entry, accountKey: tokenToKey(entry), grouped: false };
    const token = entry.slice(0, separator);
    const accountKey = entry.slice(separator + 1);
    if (!token || !accountKey) {
        throw new AuthTokenConfigError(`Configured auth token #${position} is invalid: write TOKEN@ACCOUNTKEY with both parts.`);
    }
    if (!ACCOUNT_KEY_PATTERN.test(accountKey)) {
        throw new AuthTokenConfigError(
            `Configured auth token #${position} has an invalid account key: use the 64 lowercase hex characters of sha256 of the account's original token.`
        );
    }
    return { token, accountKey, grouped: true };
}

function buildAllowedAuthTokens(entries: readonly AllowlistEntry[]): AllowedAuthTokens {
    const accountByToken = new Map<string, string>();
    entries.forEach(({ token, accountKey }, index) => {
        const listedAccount = accountByToken.get(token);
        if (listedAccount !== undefined && listedAccount !== accountKey) {
            throw new AuthTokenConfigError(`Configured auth token #${index + 1} is listed more than once with different accounts.`);
        }
        accountByToken.set(token, accountKey);
    });
    const accountKeys = Array.from(accountByToken.values());
    const plainAccountKeys = new Set(entries.filter((entry) => !entry.grouped).map((entry) => entry.accountKey));
    return {
        digests: Array.from(accountByToken.keys(), (token) => tokenToDigest(token)),
        accountKeys,
        groupedEntries: entries.flatMap(({ accountKey, grouped }, index) => (
            grouped && !plainAccountKeys.has(accountKey) ? [{ position: index + 1, accountKey }] : []
        )),
        keys: new Set(accountKeys),
        size: accountByToken.size,
    };
}

export function createAllowedAuthTokens(entries: Iterable<string>): AllowedAuthTokens {
    return buildAllowedAuthTokens(Array.from(entries, (entry, index) => parseAllowlistEntry(entry, index + 1)));
}

export function normalizeAllowedAuthTokens(allowedTokens: AllowedAuthTokenInput): AllowedAuthTokens | null {
    if (!allowedTokens) return null;
    if (isAllowedAuthTokens(allowedTokens)) return allowedTokens;
    return createAllowedAuthTokens(allowedTokens);
}

function normalizeProxyIp(value: string | null | undefined): string | null {
    const trimmed = String(value || '').trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') return null;
    return trimmed.startsWith('::ffff:') ? trimmed.slice('::ffff:'.length) : trimmed;
}

export function parseTrustedProxyIps(rawValue?: string): Set<string> {
    return new Set(
        String(rawValue || '')
            .split(',')
            .map((item) => normalizeProxyIp(item))
            .filter((item): item is string => Boolean(item))
    );
}

type ClientIpOptions = boolean | {
    trustProxyHeaders?: boolean;
    requestIpAddress?: string | null;
    trustedProxyIps?: Set<string> | null;
};

const normalizeClientIpOptions = (options: ClientIpOptions) => (
    typeof options === 'boolean'
        ? { trustProxyHeaders: options, requestIpAddress: null, trustedProxyIps: null }
        : {
            trustProxyHeaders: options.trustProxyHeaders ?? false,
            requestIpAddress: options.requestIpAddress ?? null,
            trustedProxyIps: options.trustedProxyIps ?? null,
        }
);

export function getClientIp(req: Request, options: ClientIpOptions = false): string {
    const normalizedOptions = normalizeClientIpOptions(options);
    const trustProxyHeaders = normalizedOptions.trustProxyHeaders;
    if (!trustProxyHeaders) return 'unknown';
    const trustedProxyIps = normalizedOptions.trustedProxyIps;
    const requestIpAddress = normalizeProxyIp(normalizedOptions.requestIpAddress);
    if (!trustedProxyIps || trustedProxyIps.size === 0 || !requestIpAddress || !trustedProxyIps.has(requestIpAddress)) {
        return 'unknown';
    }
    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) {
        const hops = forwarded.split(',')
            .map((item) => normalizeProxyIp(item))
            .filter((item): item is string => Boolean(item));
        const client = [...hops].reverse().find((hop) => !trustedProxyIps.has(hop)) ?? hops[0];
        if (client) return client;
    }
    const cfIp = normalizeProxyIp(req.headers.get('cf-connecting-ip'));
    if (cfIp) return cfIp;
    const realIp = normalizeProxyIp(req.headers.get('x-real-ip'));
    if (realIp) return realIp;
    return 'unknown';
}

function normalizeRateLimitIdentity(value: string | null | undefined): string | null {
    const normalized = String(value || '').trim();
    if (!normalized || normalized.toLowerCase() === 'unknown') return null;
    return normalized;
}

export function getAuthFailureRateKey(
    req: Request,
    options: {
        trustProxyHeaders?: boolean;
        trustedProxyIps?: Set<string> | null;
        requestIpAddress?: string | null;
    } = {},
): string {
    const trustedProxyIp = normalizeRateLimitIdentity(getClientIp(req, {
        trustProxyHeaders: options.trustProxyHeaders,
        requestIpAddress: options.requestIpAddress,
        trustedProxyIps: options.trustedProxyIps,
    }));
    if (trustedProxyIp) {
        return `auth-failure:ip:${trustedProxyIp}`;
    }

    const requestIpAddress = normalizeRateLimitIdentity(options.requestIpAddress);
    if (requestIpAddress) {
        return `auth-failure:ip:${requestIpAddress}`;
    }

    return 'auth-failure:ip:unknown';
}

export function getAuthFailureTokenRateKey(options: {
    token?: string | null;
    authHeader?: string | null;
} = {}): string | null {
    const token = normalizeRateLimitIdentity(options.token);
    if (token) {
        return `auth-failure:token:${tokenToKey(token)}`;
    }

    const authHeader = normalizeRateLimitIdentity(options.authHeader);
    if (authHeader) {
        return `auth-failure:header:${tokenToKey(authHeader)}`;
    }

    return null;
}

export function parseAllowedAuthTokens(rawValue?: string): AllowedAuthTokens | null {
    const entries = String(rawValue || '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
        .map((item, index) => {
            const entry = parseAllowlistEntry(item, index + 1);
            if (!BEARER_TOKEN_PATTERN.test(entry.token)) {
                throw new AuthTokenConfigError(
                    `Configured auth token #${index + 1} is invalid: tokens must be 20-512 characters of letters, numbers, or . _ ~ + / = - (got ${entry.token.length} characters).`
                );
            }
            return entry;
        });
    return entries.length > 0 ? buildAllowedAuthTokens(entries) : null;
}

export function parseBoolEnv(value: string | undefined): boolean {
    const normalized = String(value || '').trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function readOptionalEnvFile(env: Record<string, string | undefined>, fileVarName: string): string | null {
    const filePath = String(env[fileVarName] || '').trim();
    if (!filePath) return null;
    try {
        const raw = readFileSync(filePath, 'utf8').trim();
        return raw.length > 0 ? raw : null;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to read ${fileVarName}: ${message}`);
    }
}

export function resolveAllowedAuthTokensFromEnv(env: Record<string, string | undefined>): AllowedAuthTokens | null {
    const values = [
        env.MINDWTR_CLOUD_AUTH_TOKENS,
        readOptionalEnvFile(env, 'MINDWTR_CLOUD_AUTH_TOKENS_FILE'),
        env.MINDWTR_CLOUD_TOKEN,
        readOptionalEnvFile(env, 'MINDWTR_CLOUD_TOKEN_FILE'),
    ]
        .map((value) => String(value || '').trim())
        .filter((value) => value.length > 0);
    if (values.length === 0) {
        if (parseBoolEnv(env.MINDWTR_CLOUD_ALLOW_ANY_TOKEN)) {
            logWarn('MINDWTR_CLOUD_ALLOW_ANY_TOKEN is enabled. Prefer MINDWTR_CLOUD_AUTH_TOKENS for stronger access control.');
            return null;
        }
        throw new AuthTokenConfigError(
            'Cloud auth is not configured. Set MINDWTR_CLOUD_AUTH_TOKENS (or legacy MINDWTR_CLOUD_TOKEN), or explicitly set MINDWTR_CLOUD_ALLOW_ANY_TOKEN=true to enable token namespace mode.'
        );
    }
    return parseAllowedAuthTokens(values.join(','));
}

export function resolveAccountKey(token: string, allowedTokens: AllowedAuthTokens | null): string | null {
    if (!allowedTokens) return tokenToKey(token);
    const tokenDigest = tokenToDigest(token);
    let accountKey: string | null = null;
    for (const [index, allowedDigest] of allowedTokens.digests.entries()) {
        if (timingSafeEqual(tokenDigest, allowedDigest)) accountKey = allowedTokens.accountKeys[index];
    }
    return accountKey;
}

export function isAuthorizedToken(token: string, allowedTokens: AllowedAuthTokens | null): boolean {
    return resolveAccountKey(token, allowedTokens) !== null;
}

export function toRateLimitRoute(pathname: string): string {
    if (/^\/v1\/attachments\/.+/.test(pathname)) {
        return '/v1/attachments/:path';
    }
    if (/^\/v1\/tasks\/[^/]+\/(complete|archive)$/.test(pathname)) {
        return '/v1/tasks/:id/:action';
    }
    if (/^\/v1\/tasks\/[^/]+$/.test(pathname)) {
        return '/v1/tasks/:id';
    }
    if (/^\/v1\/projects\/[^/]+$/.test(pathname)) {
        return '/v1/projects/:id';
    }
    if (/^\/v1\/sections\/[^/]+$/.test(pathname)) {
        return '/v1/sections/:id';
    }
    if (/^\/v1\/areas\/[^/]+$/.test(pathname)) {
        return '/v1/areas/:id';
    }
    if (/^\/v1\/capture-tokens\/[^/]+$/.test(pathname)) {
        return '/v1/capture-tokens/:id';
    }
    return pathname;
}
