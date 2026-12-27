const REFUSAL_REASON_KEYS = {
    'Token namespace creation is disabled': 'settings.cloudRefusalUnknownToken',
    'Token namespace limit reached': 'settings.cloudRefusalAccountLimit',
    'Capture-only token': 'settings.cloudRefusalCaptureToken',
    'Invalid data': 'settings.cloudRefusalInvalidData',
    'Stored data failed validation': 'settings.cloudRefusalStoredData',
    'Failed to read data': 'settings.cloudRefusalStoredData',
    'Cloud storage unavailable': 'settings.cloudRefusalStorage',
} as const;

type CloudRefusalReason = keyof typeof REFUSAL_REASON_KEYS;

const REFUSAL_REASONS = Object.keys(REFUSAL_REASON_KEYS) as CloudRefusalReason[];

const CLOUD_FAILURE_PATTERN = /\bCloud ((?:File )?(?:GET|PUT|HEAD|DELETE)) failed \((\d{3})\)([^]*)/;

export const readCloudRefusalReason = (responseBody: string): CloudRefusalReason | null => {
    try {
        const error = (JSON.parse(responseBody) as { error?: unknown } | null)?.error;
        return typeof error === 'string' ? REFUSAL_REASONS.find((reason) => error.startsWith(reason)) ?? null : null;
    } catch {
        return null;
    }
};

const getCloudRefusalTextKey = (message: string): string | undefined => {
    const failure = CLOUD_FAILURE_PATTERN.exec(message);
    if (!failure) return undefined;
    const [, request, status, detail] = failure;
    const reason = REFUSAL_REASONS.find((candidate) => detail.includes(` — ${candidate}`));
    if (reason) return REFUSAL_REASON_KEYS[reason];
    if (status === '401') return 'settings.syncFailureAuth';
    if (status === '429') return 'settings.syncFailureRateLimited';
    if (status === '413' && request === 'PUT') return 'settings.cloudRefusalTooLarge';
    return undefined;
};

export const getCloudRefusalText = (error: unknown, t: (key: string) => string): string | undefined => {
    const key = getCloudRefusalTextKey(String(error ?? ''));
    return key ? t(key) : undefined;
};
