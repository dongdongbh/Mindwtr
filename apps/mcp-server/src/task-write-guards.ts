import * as z from 'zod';

import type { Task } from './queries.js';

export const taskIdempotencyKeySchema = z.string().regex(/^[\x21-\x7e]{1,128}$/);
export const taskVersionSchema = z.string().regex(/^sha256-[0-9a-f]{64}$/);
export type VersionedTask = Task & { version?: string };

export const TASK_VERSION_CONFLICT_MESSAGE = 'The task changed. Read it again and review your update before retrying.';
export const TASK_KEY_REUSED_MESSAGE = 'This idempotency key was already used with different task input. Reuse the original input or start a new operation.';
