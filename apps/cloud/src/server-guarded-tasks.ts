import { createHash } from 'crypto';
import type { Task } from '@mindwtr/core';

export const GUARDED_TASKS_ROUTE_PATH = '/v1/guarded/tasks';
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,128}$/;
export const TASK_ETAG_PATTERN = /^"mindwtr-entity-sha256-[0-9a-f]{64}"$/;

const KEY_PART_LENGTH = 23;
const MAX_REQUEST_NESTING = 32;
const FIELDS_NEW_ON_EVERY_ATTEMPT = new Set(['id', 'createdAt', 'updatedAt']);

type KeepField = (field: string, value: unknown) => boolean;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const canonicalize = (value: unknown, keepField: KeepField): unknown => {
    if (Array.isArray(value)) return value.map((item) => canonicalize(item, keepField));
    if (!value || typeof value !== 'object') return value;
    return Object.entries(value)
        .map(([field, fieldValue]) => [field, canonicalize(fieldValue, keepField)] as const)
        .filter(([field, fieldValue]) => keepField(field, fieldValue))
        .sort(([left], [right]) => (left < right ? -1 : 1));
};

export const isNestedTooDeeply = (value: unknown, allowedLevels = MAX_REQUEST_NESTING): boolean => {
    if (!value || typeof value !== 'object') return false;
    return allowedLevels === 0 || Object.values(value).some((item) => isNestedTooDeeply(item, allowedLevels - 1));
};

const isStoredDefault = (value: unknown): boolean => (
    value === undefined
    || value === null
    || value === ''
    || value === false
    || value === 0
    || (Array.isArray(value) && value.length === 0)
);

export const buildEntityVersion = (entity: object): string => (
    `sha256-${sha256(JSON.stringify(canonicalize(entity, (_field, value) => !isStoredDefault(value))))}`
);

export const buildGuardedTaskId = (
    accountKey: string,
    idempotencyKey: string,
    requestBody: Record<string, unknown>,
): string => {
    const keyDigest = sha256(`${accountKey}\n${idempotencyKey}`);
    const request = canonicalize(requestBody, (field) => !FIELDS_NEW_ON_EVERY_ATTEMPT.has(field));
    const requestDigest = sha256(JSON.stringify([accountKey, idempotencyKey, request]));
    const variant = (8 + Number.parseInt(keyDigest[15], 16) % 4).toString(16);
    return [
        keyDigest.slice(0, 8),
        keyDigest.slice(8, 12),
        `8${keyDigest.slice(12, 15)}`,
        `${variant}${keyDigest.slice(16, 19)}`,
        requestDigest.slice(0, 12),
    ].join('-');
};

export const findTaskMadeWithSameKey = (tasks: Task[], guardedTaskId: string): Task | undefined => {
    const keyPart = guardedTaskId.slice(0, KEY_PART_LENGTH);
    return tasks.find((task) => task.id.slice(0, KEY_PART_LENGTH) === keyPart);
};
