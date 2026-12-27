import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  sanitizeForLog,
  sanitizeLogContext,
  setLogger,
  TASK_STATUS_VALUES,
  TIME_ESTIMATE_OPTIONS,
  type LogPayload,
  type TimeEstimate,
} from '@mindwtr/core';
import * as z from 'zod';

import { listViewSectionsSchema, viewSectionIdsSchema } from './view-sections.js';
import { createCloudService } from './cloud-service.js';
import { createLocalApiService, validateLocalApiUrl } from './local-api-service.js';
import { taskIdempotencyKeySchema, taskVersionSchema, type VersionedTask } from './task-write-guards.js';
import { getMindwtrToolErrorCode, ReadOnlyError, ValidationError } from './errors.js';
import { parseArgs, parseBooleanFlag, readStringFlag, type FlagEnv, type FlagMap, type FlagValue } from './flags.js';
import {
  createMindwtrHttpServer,
  resolveHttpConfig,
  startHttpServer,
  type HttpServerConfig,
} from './http-server.js';
import {
  isoDateLikeSchema,
  MAX_AREA_NAME_LENGTH,
  MAX_TASK_LIST_LIMIT,
  MAX_TASK_QUICK_ADD_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  normalizeNullableTaskRecurrence,
  normalizeNullableTaskRelativeStartOffset,
  normalizeNullableTaskRepeatReminderMinutes,
  normalizeNullableTaskDueReminderLeadMinutes,
  normalizeNullableTaskStartReminderLeadMinutes,
  normalizeNullableTaskTimeSpentMinutes,
  normalizeNullableTaskTokens,
  normalizeOptionalTaskRecurrence,
  normalizeOptionalTaskRelativeStartOffset,
  normalizeOptionalTaskRepeatReminderMinutes,
  normalizeOptionalTaskDueReminderLeadMinutes,
  normalizeOptionalTaskStartReminderLeadMinutes,
  normalizeOptionalTaskTimeSpentMinutes,
  normalizeOptionalTaskTokens,
  taskRecurrenceInputSchema,
} from './input-validation.js';
import { createService, type BackendOptionalTool, type MindwtrService } from './service.js';
import type {
  AddTaskInput,
  TaskGeneratedCreateFields,
  TaskGeneratedPatchFields,
  TaskStatus,
  UpdateTaskInput,
} from './queries.js';
import { linkAttachmentsCreateSchema, linkAttachmentsUpdateSchema } from './link-attachments.js';
import { buildReviewSummary } from './review-summary.js';
import { buildTaskCreateFieldsShape, buildTaskUpdateFieldsShape, nullableOptional } from './task-field-schemas.js';

export { parseArgs, parseBooleanFlag } from './flags.js';
export { isAuthorizedBearerToken, resolveHttpConfig, type HttpServerConfig } from './http-server.js';

const resolvePackageVersion = (): string => {
  try {
    const packageJsonPath = resolve(dirname(fileURLToPath(import.meta.url)), '../package.json');
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version;
    }
  } catch {

  }
  return '0.0.0';
};

type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type LogEntry = {
  ts: string;
  level: LogLevel;
  scope: string;
  category?: string;
  message: string;
  context?: Record<string, unknown>;
};

const writeLog = (entry: LogEntry) => {


  const sanitized: LogEntry = {
    ...entry,
    scope: sanitizeForLog(entry.scope),
    message: sanitizeForLog(entry.message),
    context: sanitizeLogContext(entry.context),
  };
  if (entry.category) sanitized.category = sanitizeForLog(entry.category);
  process.stderr.write(`${JSON.stringify(sanitized)}\n`);
};

export const logError = (message: string, error?: unknown) => {
  const context: Record<string, unknown> = {};
  if (error instanceof Error) {
    context.error = error.message;
    if (error.stack) context.stack = error.stack;
  } else if (error !== undefined) {
    context.error = String(error);
  }
  writeLog({
    ts: new Date().toISOString(),
    level: 'error',
    scope: 'mcp',
    message,
    context: Object.keys(context).length ? context : undefined,
  });
};

const writeMcpLog = (level: LogLevel, message: string, context?: Record<string, unknown>) => {
  writeLog({
    ts: new Date().toISOString(),
    level,
    scope: 'mcp',
    message,
    context,
  });
};

const logInfo = (message: string, context?: Record<string, unknown>) => writeMcpLog('info', message, context);
const logWarn = (message: string, context?: Record<string, unknown>) => writeMcpLog('warn', message, context);
const logDebug = (message: string, context?: Record<string, unknown>) => writeMcpLog('debug', message, context);

const describeErrorKind = (error: unknown): string => {
  const { code } = Object(error) as { code?: unknown };
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(code)) return code;
  const text = error instanceof Error ? error.message : String(error);
  return /\bSQLITE_[A-Z_]+/.exec(text)?.[0] ?? (error instanceof Error ? error.name : 'unknown');
};

const logErrorKind = (message: string, error: unknown) => writeMcpLog('error', message, { error: describeErrorKind(error) });

const withoutRowIds = (context: Record<string, unknown> = {}): Record<string, unknown> => (
  Object.fromEntries(Object.entries(context).filter(([name]) => name !== 'id' && !name.endsWith('Id')))
);

const elapsedMs = (startedAt: number): number => Math.round(performance.now() - startedAt);

const requestPath = (input: Parameters<typeof fetch>[0]): string => {
  const raw = input instanceof Request ? input.url : String(input);
  try {
    return new URL(raw).pathname.replace(/\/(tasks|projects|sections|areas|people)\/[^/]+(\/[a-z]+)?$/, '/$1/:id$2');
  } catch {
    return 'invalid-url';
  }
};

const createRequestLoggingFetch = (fetcher: typeof fetch = fetch): typeof fetch => {
  const loggingFetch = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const path = requestPath(input);
    const startedAt = performance.now();
    try {
      const response = await fetcher(input, init);
      logDebug('Backend request', { method, path, status: response.status, durationMs: elapsedMs(startedAt) });
      return response;
    } catch (error) {
      logDebug('Backend request', {
        method,
        path,
        failure: error instanceof Error ? error.name : 'unknown',
        durationMs: elapsedMs(startedAt),
      });
      throw error;
    }
  };
  return loggingFetch as typeof fetch;
};

type ToolCallLogger = (tool: string, outcome: string, durationMs: number) => void;

const logToolCall: ToolCallLogger = (tool, outcome, durationMs) => {
  logDebug('Tool call', { tool, outcome, durationMs });
};

const installCoreLoggerBridge = () => {
  let forwardingProofWritten = false;
  setLogger((event: LogPayload) => {
    const context = sanitizeLogContext({
      ...withoutRowIds(event.context),
      ...(event.error !== undefined ? { error: describeErrorKind(event.error) } : {}),
    });
    writeLog({
      ts: new Date().toISOString(),
      level: event.level,
      scope: sanitizeForLog(event.scope ?? 'core'),
      ...(event.category ? { category: sanitizeForLog(event.category) } : {}),
      message: sanitizeForLog(event.message),
      ...(context ? { context } : {}),
    });
    if (!forwardingProofWritten) {
      forwardingProofWritten = true;
      writeLog({
        ts: new Date().toISOString(),
        level: 'info',
        scope: 'mcp',
        message: 'Core diagnostic forwarded to MCP stderr',
        context: { releaseCheck: 'v1.3.1/mcp-core-log-stderr', forwardedEventCount: 1 },
      });
    }
  });
};

type McpTextContent = { type: 'text'; text: string };
type McpToolResponse = { content: McpTextContent[]; isError?: boolean };

const createMcpTextResponse = (payload: Record<string, unknown>): McpToolResponse => ({
  content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
});

const createMcpErrorResponse = (error: unknown): McpToolResponse => {
  const message = error instanceof Error ? error.message : String(error);
  const code = getMindwtrToolErrorCode(error);
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message, code }, null, 2) }],
    isError: true,
  };
};

const createToolErrorHandling = (onToolCall?: ToolCallLogger) => <TInput>(
  scope: string,
  handler: (input: TInput) => Promise<McpToolResponse>,
) => async (input: TInput): Promise<McpToolResponse> => {
  const startedAt = performance.now();
  try {
    const response = await handler(input);
    onToolCall?.(scope, 'ok', elapsedMs(startedAt));
    return response;
  } catch (error) {
    const code = getMindwtrToolErrorCode(error);
    writeMcpLog('error', `Tool execution failed: ${scope}`, {
      code,
      ...(code === 'internal_error' ? { error: describeErrorKind(error) } : {}),
    });
    onToolCall?.(scope, code, elapsedMs(startedAt));
    return createMcpErrorResponse(error);
  }
};

const INBOX_WRITE_SCOPE = 'inbox';

const isInboxWriteScope = (value: FlagValue | undefined): boolean => (
  typeof value === 'string' && value.trim().toLowerCase() === INBOX_WRITE_SCOPE
);

export const resolveServerModeFlags = (flags: FlagMap, env: FlagEnv = process.env) => {
  const writeValue = flags.write !== undefined ? flags.write : env.MINDWTR_MCP_WRITE;
  const writeFlagName = flags.write !== undefined ? 'write' : 'write/MINDWTR_MCP_WRITE';
  const inboxScope = isInboxWriteScope(writeValue);
  const allowWrite = !inboxScope && (parseBooleanFlag(writeValue, writeFlagName) ?? false);
  const explicitReadonly = parseBooleanFlag(flags.readonly, 'readonly');
  const keepAlive = !(
    (parseBooleanFlag(flags.nowait, 'nowait') ?? false)
    || (parseBooleanFlag(flags.noWait, 'nowait') ?? false)
  );
  const readonly = explicitReadonly === true || !(allowWrite || inboxScope);
  return {
    allowWrite,
    readonly,
    ...(inboxScope && !readonly ? { inboxOnly: true } : {}),
    keepAlive,
  };
};

export const resolveDebugMode = (flags: FlagMap, env: FlagEnv = process.env): boolean => (
  flags.debug !== undefined
    ? parseBooleanFlag(flags.debug, 'debug')
    : parseBooleanFlag(env.MINDWTR_MCP_DEBUG, 'debug/MINDWTR_MCP_DEBUG')
) ?? false;

type LocalServerConfig = {
  backend: 'local';
  dbPath?: string;
  readonly: boolean;
  inboxOnly?: boolean;
  keepAlive: boolean;
  http?: HttpServerConfig;
};

type CloudServerConfig = {
  backend: 'cloud';
  cloudUrl: string;
  cloudToken: string;
  allowInsecureHttp: boolean;
  readonly: boolean;
  inboxOnly?: boolean;
  keepAlive: boolean;
  http?: HttpServerConfig;
};

type LocalApiServerConfig = {
  backend: 'api';
  apiUrl: string;
  apiToken: string;
  readonly: boolean;
  inboxOnly?: boolean;
  keepAlive: boolean;
  http?: HttpServerConfig;
};

export type ServerConfig = LocalServerConfig | CloudServerConfig | LocalApiServerConfig;

const backendOrigin = (config: ServerConfig): string | undefined => {
  const url = config.backend === 'cloud' ? config.cloudUrl : config.backend === 'api' ? config.apiUrl : undefined;
  if (url === undefined) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid-url';
  }
};

export const logServerStartup = (config: ServerConfig, debug: boolean) => {
  const origin = backendOrigin(config);
  logInfo('MCP server starting', {
    version: resolvePackageVersion(),
    backend: config.backend === 'local' ? 'sqlite' : config.backend === 'api' ? 'local-api' : 'cloud',
    transport: config.http ? 'http' : 'stdio',
    write: !config.readonly,
    ...(config.inboxOnly ? { writeScope: INBOX_WRITE_SCOPE, releaseCheck: 'v1.4.1/mcp-inbox-write-scope' } : {}),
    debug,
    ...(origin ? { origin } : {}),
  });
};

export const resolveServerConfig = (
  flags: FlagMap,
  env: FlagEnv = process.env,
): ServerConfig => {
  const { readonly, inboxOnly, keepAlive } = resolveServerModeFlags(flags, env);
  const writeScope = inboxOnly ? { inboxOnly } : {};
  const cloudUrl = readStringFlag(flags, 'cloud-url', 'cloudUrl') ?? env.MINDWTR_MCP_CLOUD_URL;
  const cloudToken = readStringFlag(flags, 'cloud-token', 'cloudToken') ?? env.MINDWTR_MCP_CLOUD_TOKEN;
  const http = resolveHttpConfig(flags, env);

  const apiUrl = readStringFlag(flags, 'api-url') ?? env.MINDWTR_MCP_API_URL;
  const apiToken = env.MINDWTR_MCP_API_TOKEN?.trim();
  const hasApiConfig = flags['api-url'] !== undefined || apiUrl !== undefined || apiToken !== undefined;
  if (hasApiConfig) {
    if (cloudUrl || cloudToken || flags.db !== undefined) {
      throw new ValidationError('Choose only one MCP backend: --api-url, --cloud-url, or --db.');
    }
    if (!apiUrl?.trim()) throw new ValidationError('Local API URL is required (--api-url or MINDWTR_MCP_API_URL).');
    if (!apiToken) throw new ValidationError('Local API token is required (MINDWTR_MCP_API_TOKEN).');
    return {
      backend: 'api',
      apiUrl: validateLocalApiUrl(apiUrl),
      apiToken,
      readonly,
      ...writeScope,
      keepAlive,
      ...(http ? { http } : {}),
    };
  }

  if (cloudUrl || cloudToken) {
    if (!cloudUrl) throw new ValidationError('Cloud URL is required for Cloud MCP mode');
    if (!cloudToken) throw new ValidationError('Cloud token is required for Cloud MCP mode');
    return {
      backend: 'cloud',
      cloudUrl,
      cloudToken,
      allowInsecureHttp: parseBooleanFlag(
        flags['cloud-allow-insecure-http']
        ?? flags.cloudAllowInsecureHttp
        ?? env.MINDWTR_MCP_CLOUD_ALLOW_INSECURE_HTTP,
        'cloud-allow-insecure-http'
      ) ?? false,
      readonly,
      ...writeScope,
      keepAlive,
      ...(http ? { http } : {}),
    };
  }

  return {
    backend: 'local',
    dbPath: readStringFlag(flags, 'db'),
    readonly,
    ...writeScope,
    keepAlive,
    ...(http ? { http } : {}),
  };
};


const taskStatusSchema = z.enum(TASK_STATUS_VALUES as [TaskStatus, ...TaskStatus[]]);
const taskStatusOrAllSchema = z.enum(
  [...TASK_STATUS_VALUES, 'all'] as unknown as [TaskStatus | 'all', ...(TaskStatus | 'all')[]]
);
const projectStatusSchema = z.enum(['active', 'someday', 'waiting', 'archived']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high', 'urgent']);
const timeEstimateSchema = z.union([

  z.enum(TIME_ESTIMATE_OPTIONS as [TimeEstimate, ...TimeEstimate[]]),
  z.string().refine((value) => {
    const minutes = value.startsWith('custom:') ? value.slice('custom:'.length) : '';
    const parsed = Number(minutes);
    return /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(minutes)
      && Number.isFinite(parsed)
      && parsed >= 1;
  }, 'Custom time estimates must use custom:<positive minutes>'),
]);
const taskTokenSchema = z.string().trim().min(1).max(MAX_TASK_TITLE_LENGTH);

const listTasksSchema = z.object({
  status: taskStatusOrAllSchema.optional(),
  projectId: z.string().optional(),
  includeDeleted: z.boolean().optional(),
  limit: z.number().int().min(1).max(MAX_TASK_LIST_LIMIT).optional(),
  offset: z.number().int().min(0).max(100000).optional(),
  search: z.string().max(512).optional(),
  dueDateFrom: isoDateLikeSchema.optional(),
  dueDateTo: isoDateLikeSchema.optional(),
  isFocusedToday: z.boolean().optional(),
  view: z.enum(['available', 'deferred', 'blocked']).optional().describe(
    "GTD availability: 'available' = actionable right now (a next action, or a task whose review date has come due, in an active project, past any start date, and not waiting behind an earlier step of a sequential project); 'deferred' = start date still in the future; 'blocked' = an earlier step in a sequential project holds the slot.",
  ),
  sortBy: z.enum(['updatedAt', 'createdAt', 'dueDate', 'title', 'priority']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});


export const addTaskSchema = z.object({
  title: z.string().max(MAX_TASK_TITLE_LENGTH).optional().describe('Task title'),
  quickAdd: z.string().optional().describe('Quick-add string with natural language parsing (e.g. "Buy milk @errands #shopping /due:tomorrow +ProjectName")'),
  status: taskStatusSchema.optional().describe('Task status: inbox, next, waiting, someday, reference, done, archived'),
  projectId: z.string().optional().describe('Project ID to assign the task to'),
  sectionId: z.string().optional().describe('Project section ID to assign the task to'),
  dueDate: isoDateLikeSchema.optional().describe('Due date in ISO format'),
  startTime: isoDateLikeSchema.optional().describe('Start time in ISO format'),
  recurrence: taskRecurrenceInputSchema.optional().describe('Recurrence object or RFC 5545 RRULE string'),
  contexts: z.array(taskTokenSchema).optional().describe('Context tags (e.g. ["@home", "@work"])'),
  tags: z.array(taskTokenSchema).optional().describe('Tags (e.g. ["#urgent", "#personal"])'),
  description: z.string().optional().describe('Task description/notes'),
  priority: taskPrioritySchema.optional().describe('Priority level: low, medium, high, urgent'),
  energyLevel: z.enum(['low', 'medium', 'high']).optional().describe('Energy level: low, medium, high'),


  assignedTo: z.string().optional().describe('Person this task involves: someone it is delegated to, or someone to talk to about it. Setting it does not change status; set status "waiting" for delegated work'),
  timeEstimate: timeEstimateSchema.optional().describe('Time estimate preset or custom:<positive minutes>'),
  attachments: linkAttachmentsCreateSchema.optional(),


  ...buildTaskCreateFieldsShape(),
});
const normalizeAddTaskInput = (data: z.infer<typeof addTaskSchema>) => {
  const hasTitle = typeof data.title === 'string' && data.title.trim().length > 0;
  const hasQuickAdd = typeof data.quickAdd === 'string' && data.quickAdd.trim().length > 0;
  if (!hasTitle && !hasQuickAdd) {
    throw new ValidationError('Either title or quickAdd is required');
  }
  if (hasTitle && hasQuickAdd) {
    throw new ValidationError('Provide either title or quickAdd, not both');
  }
  if (hasTitle && data.title!.trim().length > MAX_TASK_TITLE_LENGTH) {
    throw new ValidationError(`Task title too long (max ${MAX_TASK_TITLE_LENGTH} characters)`);
  }
  if (hasQuickAdd && data.quickAdd!.trim().length > MAX_TASK_QUICK_ADD_LENGTH) {
    throw new ValidationError(`Quick-add input too long (max ${MAX_TASK_QUICK_ADD_LENGTH} characters)`);
  }


  const generated = data as unknown as Partial<TaskGeneratedCreateFields>;
  return {
    ...data,
    recurrence: normalizeOptionalTaskRecurrence(data.recurrence),
    contexts: normalizeOptionalTaskTokens('contexts', data.contexts),
    tags: normalizeOptionalTaskTokens('tags', data.tags),
    relativeStartOffset: normalizeOptionalTaskRelativeStartOffset(generated.relativeStartOffset),
    timeSpentMinutes: normalizeOptionalTaskTimeSpentMinutes(generated.timeSpentMinutes),
    repeatReminderMinutes: normalizeOptionalTaskRepeatReminderMinutes(generated.repeatReminderMinutes),
    dueReminderLeadMinutes: normalizeOptionalTaskDueReminderLeadMinutes(generated.dueReminderLeadMinutes),
    startReminderLeadMinutes: normalizeOptionalTaskStartReminderLeadMinutes(generated.startReminderLeadMinutes),
  };
};

const INBOX_ADD_TASK_FIELDS = {
  title: true,
  dueDate: true,
  startTime: true,
  recurrence: true,
  contexts: true,
  tags: true,
  description: true,
  priority: true,
  energyLevel: true,
  assignedTo: true,
  timeEstimate: true,
  attachments: true,
  taskMode: true,
  relativeStartOffset: true,
  checklist: true,
  textDirection: true,
  location: true,
  reviewAt: true,
  suppressMindwtrReminders: true,
  reminderPolicy: true,
  repeatReminderMinutes: true,
  dueReminderLeadMinutes: true,
  startReminderLeadMinutes: true,
} as const;

const IDEMPOTENCY_KEY_HELP = 'Set idempotencyKey to repeat the same creation safely: the same key with the same input makes only one task. Use a new key for each new task. Agents that share one account must not share keys.';
const EXPECTED_VERSION_HELP = 'Set expectedVersion to the version from mindwtr_get_task to save only when the task has not changed since that read. A change in a field that you do not see also counts.';

const inboxAddTaskSchema = addTaskSchema
  .pick(INBOX_ADD_TASK_FIELDS as { [Field in keyof typeof addTaskSchema.shape]?: true })
  .extend({ title: z.string().trim().min(1).max(MAX_TASK_TITLE_LENGTH).describe('Task title') });

const toInboxAddTaskInput = (input: Record<string, unknown>) => {
  const outOfScope = Object.keys(input).filter((field) => !Object.hasOwn(INBOX_ADD_TASK_FIELDS, field) && field !== 'idempotencyKey');
  if (outOfScope.length > 0) {
    throw new ValidationError(`This server only adds tasks to the Inbox; remove: ${outOfScope.join(', ')}`);
  }
  return { ...input, status: 'inbox' as const };
};

const completeTaskSchema = z.object({
  id: z.string(),
});
export const updateTaskSchema = z.object({
  id: z.string(),
  title: z.string().trim().min(1, 'Task title is required').max(MAX_TASK_TITLE_LENGTH).optional(),
  status: taskStatusSchema.optional(),
  projectId: z.string().nullable().optional(),
  sectionId: z.string().nullable().optional(),
  dueDate: isoDateLikeSchema.nullable().optional(),
  startTime: isoDateLikeSchema.nullable().optional(),
  recurrence: taskRecurrenceInputSchema.nullable().optional().describe('Recurrence object or RFC 5545 RRULE string; null clears it'),
  contexts: z.array(taskTokenSchema).nullable().optional(),
  tags: z.array(taskTokenSchema).nullable().optional(),
  description: z.string().nullable().optional(),
  priority: taskPrioritySchema.nullable().optional(),
  energyLevel: z.enum(['low', 'medium', 'high']).nullable().optional(),
  assignedTo: z.string().nullable().optional(),
  timeEstimate: timeEstimateSchema.nullable().optional(),
  attachments: linkAttachmentsUpdateSchema.optional(),


  ...buildTaskUpdateFieldsShape(),
});

const normalizeUpdateTaskInput = (data: z.infer<typeof updateTaskSchema>) => {

  const generated = data as unknown as Partial<{ [K in keyof TaskGeneratedPatchFields]: TaskGeneratedPatchFields[K] | null }>;
  return {
    ...data,
    recurrence: normalizeNullableTaskRecurrence(data.recurrence),
    contexts: normalizeNullableTaskTokens('contexts', data.contexts),
    tags: normalizeNullableTaskTokens('tags', data.tags),
    relativeStartOffset: normalizeNullableTaskRelativeStartOffset(generated.relativeStartOffset),
    timeSpentMinutes: normalizeNullableTaskTimeSpentMinutes(generated.timeSpentMinutes),
    repeatReminderMinutes: normalizeNullableTaskRepeatReminderMinutes(generated.repeatReminderMinutes),
    dueReminderLeadMinutes: normalizeNullableTaskDueReminderLeadMinutes(generated.dueReminderLeadMinutes),
    startReminderLeadMinutes: normalizeNullableTaskStartReminderLeadMinutes(generated.startReminderLeadMinutes),
  };
};

const deleteTaskSchema = z.object({
  id: z.string(),
});

const getTaskSchema = z.object({
  id: z.string(),
  includeDeleted: z.boolean().optional(),
});

const restoreTaskSchema = z.object({
  id: z.string(),
});

const reviewSummarySchema = z.object({
  limit: z.number().int().min(1).max(MAX_TASK_LIST_LIMIT).optional().describe('Most items returned in each list; each count still reports every match'),
});

const listProjectsSchema = z.object({});
const listAreasSchema = z.object({});
const listPeopleSchema = z.object({
  includeDeleted: z.boolean().optional(),
});
const getProjectSchema = z.object({
  id: z.string(),
  includeDeleted: z.boolean().optional(),
});
const getPersonSchema = z.object({
  id: z.string(),
  includeDeleted: z.boolean().optional(),
});

const listSectionsSchema = z.object({
  projectId: z.string().optional(),
  includeDeleted: z.boolean().optional(),
});

const getSectionSchema = z.object({
  id: z.string(),
  includeDeleted: z.boolean().optional(),
});

const addProjectSchema = z.object({
  viewSectionIds: viewSectionIdsSchema.optional(),
  title: z.string().min(1).max(MAX_TASK_TITLE_LENGTH),
  colorOverride: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
  color: z.string().optional(),
  status: projectStatusSchema.optional(),
  cancelledAt: z.string().datetime({ offset: true }).nullable().optional().describe('Cancellation time; closes the project and its unfinished tasks while preserving completed work'),
  areaId: z.string().nullable().optional(),
  isSequential: z.boolean().optional(),
  isFocused: z.boolean().optional(),
  dueDate: isoDateLikeSchema.nullable().optional(),
  startDate: isoDateLikeSchema.nullable().optional(),
  reviewAt: isoDateLikeSchema.nullable().optional(),
  supportNotes: z.string().nullable().optional(),
  attachments: linkAttachmentsCreateSchema.optional(),
});
const updateProjectSchema = z.object({
  viewSectionIds: nullableOptional(viewSectionIdsSchema),
  id: z.string(),
  title: z.string().min(1).max(MAX_TASK_TITLE_LENGTH).optional(),
  colorOverride: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
  color: z.string().nullable().optional(),
  status: projectStatusSchema.optional(),
  cancelledAt: z.string().datetime({ offset: true }).nullable().optional().describe('Cancellation time; closes the project and its unfinished tasks while preserving completed work'),
  areaId: z.string().nullable().optional(),
  isSequential: z.boolean().optional(),
  isFocused: z.boolean().optional(),
  dueDate: isoDateLikeSchema.nullable().optional(),
  startDate: isoDateLikeSchema.nullable().optional(),
  reviewAt: isoDateLikeSchema.nullable().optional(),
  supportNotes: z.string().nullable().optional(),
  attachments: linkAttachmentsUpdateSchema.optional(),
});
const deleteProjectSchema = z.object({
  id: z.string(),
});

const addSectionSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().min(1).max(MAX_TASK_TITLE_LENGTH),
  description: z.string().nullable().optional(),
  order: z.number().int().optional(),
  isCollapsed: z.boolean().optional(),
});

const updateSectionSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(MAX_TASK_TITLE_LENGTH).optional(),
  description: z.string().nullable().optional(),
  order: z.number().int().optional(),
  isCollapsed: z.boolean().optional(),
});

const deleteSectionSchema = z.object({
  id: z.string(),
});
const addAreaSchema = z.object({
  name: z.string().min(1).max(MAX_AREA_NAME_LENGTH),
  color: z.string().optional(),
  icon: z.string().optional(),
});
const updateAreaSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(MAX_AREA_NAME_LENGTH).optional(),
  color: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
});
const deleteAreaSchema = z.object({
  id: z.string(),
});
const addPersonSchema = z.object({
  name: z.string().min(1).max(MAX_AREA_NAME_LENGTH),
  note: z.string().nullable().optional(),
  referenceLink: z.string().nullable().optional(),
});
const updatePersonSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(MAX_AREA_NAME_LENGTH).optional(),
  note: z.string().nullable().optional(),
  referenceLink: z.string().nullable().optional(),
});
const renamePersonSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(MAX_AREA_NAME_LENGTH),
  updateTasks: z.boolean().optional(),
});
const deletePersonSchema = z.object({
  id: z.string(),
});

const readOnlyHints = {
  readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
};
const createHints = {
  readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false,
};
const idempotentWriteHints = {
  readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
};
const overwriteOrDeleteHints = {
  readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false,
};

export const registerMindwtrTools = (
  server: McpServer,
  service: MindwtrService,
  readonly: boolean,
  options: { readonlyMessage?: string; localApi?: boolean; cloud?: boolean; inboxOnly?: boolean; logToolCall?: ToolCallLogger } = {},
) => {
  const withMcpErrorHandling = createToolErrorHandling(options.logToolCall);
  const guardsTaskWrites = options.localApi || options.cloud;
  const editToolServer = options.inboxOnly ? undefined : server;
  const supports = (tool: BackendOptionalTool): boolean => !service.unsupportedTools?.has(tool);
  const withReadonlyMcpErrorHandling = <TInput>(
    scope: string,
    handler: (input: TInput) => Promise<McpToolResponse>,
  ) => withMcpErrorHandling(scope, async (input: TInput) => {
    if (readonly) throw new ReadOnlyError(options.readonlyMessage);
    return await handler(input);
  });
  const taskResponse = (task: VersionedTask): McpToolResponse => {
    if (!guardsTaskWrites || task.version === undefined) return createMcpTextResponse({ task });
    const { version, ...value } = task;
    return createMcpTextResponse({ task: value, version });
  };

  server.registerTool(
    'mindwtr_list_tasks',
    {
      annotations: { title: 'List Tasks', ...readOnlyHints },
      description: options.localApi ? 'List tasks through the desktop Local API. Supports rich search operators, status, project, date range, focus, sorting and pagination. GTD availability view is unavailable.' : "List tasks from the configured Mindwtr backend. Filter by status, project, date range, today's focus (isFocusedToday), and GTD availability (view). `search` accepts the documented operator language (status:, context:, tag:, project:, due:<=7d, \"quoted phrases\", -negation) as well as plain text; note that a search always excludes deleted tasks, so includeDeleted has no effect when search is set. Supports sorting by various fields.",
      inputSchema: options.localApi ? listTasksSchema.omit({ view: true }).strict() : listTasksSchema,
    },
    withMcpErrorHandling('mindwtr_list_tasks', async (input) => {
      const tasks = await service.listTasks({
        ...input,
      });
      if (options.localApi) {
        const localTasks: VersionedTask[] = tasks;
        const versions = Object.fromEntries(localTasks.flatMap((task) => task.version === undefined ? [] : [[task.id, task.version]]));
        return createMcpTextResponse({ tasks: localTasks.map(({ version: _version, ...task }) => task), ...(Object.keys(versions).length > 0 ? { versions } : {}) });
      }
      return createMcpTextResponse({ tasks });
    }),
  );

  server.registerTool(
    'mindwtr_list_projects',
    {
      annotations: { title: 'List Projects', ...readOnlyHints },
      description: 'List projects from the configured Mindwtr backend.',
      inputSchema: listProjectsSchema,
    },
    withMcpErrorHandling('mindwtr_list_projects', async () => {
      const projects = await service.listProjects();
      return createMcpTextResponse({ projects });
    }),
  );

  server.registerTool(
    'mindwtr_get_project',
    {
      annotations: { title: 'Get Project', ...readOnlyHints },
      description: 'Get a single project by ID from the configured Mindwtr backend.',
      inputSchema: getProjectSchema,
    },
    withMcpErrorHandling('mindwtr_get_project', async (input) => {
      const project = await service.getProject({ id: input.id, includeDeleted: input.includeDeleted });
      return createMcpTextResponse({ project });
    }),
  );

  if (supports('mindwtr_list_view_sections')) {
    server.registerTool(
      'mindwtr_list_view_sections',
      {
        annotations: { title: 'List View Sections', ...readOnlyHints },
        description: 'List view section IDs, titles and order for Someday, Waiting or Focus. These are separate from project sections. Read-only; create or rename view sections in the app.',
        inputSchema: listViewSectionsSchema,
      },
      withMcpErrorHandling('mindwtr_list_view_sections', async (input) => createMcpTextResponse({ viewSections: await service.listViewSections(input) })),
    );
  }
  server.registerTool(
    'mindwtr_list_sections',
    {
      annotations: { title: 'List Sections', ...readOnlyHints },
      description: 'List project sections from the configured Mindwtr backend. Optionally filter by projectId.',
      inputSchema: options.localApi ? listSectionsSchema.strict() : listSectionsSchema,
    },
    withMcpErrorHandling('mindwtr_list_sections', async (input) => {
      const sections = await service.listSections(input);
      return createMcpTextResponse({ sections });
    }),
  );

  if (supports('mindwtr_get_section')) {
    server.registerTool(
      'mindwtr_get_section',
      {
        annotations: { title: 'Get Section', ...readOnlyHints },
        description: 'Get a single project section by ID from the configured Mindwtr backend.',
        inputSchema: getSectionSchema,
      },
      withMcpErrorHandling('mindwtr_get_section', async (input) => {
        const section = await service.getSection({ id: input.id, includeDeleted: input.includeDeleted });
        return createMcpTextResponse({ section });
      }),
    );
  }

  server.registerTool(
    'mindwtr_list_areas',
    {
      annotations: { title: 'List Areas', ...readOnlyHints },
      description: 'List areas from the configured Mindwtr backend.',
      inputSchema: listAreasSchema,
    },
    withMcpErrorHandling('mindwtr_list_areas', async () => {
      const areas = await service.listAreas();
      return createMcpTextResponse({ areas });
    }),
  );

  server.registerTool(
    'mindwtr_list_people',
    {
      annotations: { title: 'List People', ...readOnlyHints },
      description: 'List managed people from the configured Mindwtr backend.',
      inputSchema: options.localApi ? listPeopleSchema.strict() : listPeopleSchema,
    },
    withMcpErrorHandling('mindwtr_list_people', async (input) => {
      const people = await service.listPeople(input);
      return createMcpTextResponse({ people });
    }),
  );

  if (supports('mindwtr_get_person')) {
    server.registerTool(
      'mindwtr_get_person',
      {
        annotations: { title: 'Get Person', ...readOnlyHints },
        description: 'Get a single managed person by ID from the configured Mindwtr backend.',
        inputSchema: getPersonSchema,
      },
      withMcpErrorHandling('mindwtr_get_person', async (input) => {
        const person = await service.getPerson({ id: input.id, includeDeleted: input.includeDeleted });
        return createMcpTextResponse({ person });
      }),
    );
  }

  server.registerTool(
    'mindwtr_add_task',
    {
      annotations: { title: 'Add Task', ...createHints },
      description: options.inboxOnly
        ? `Add a task to the Inbox. This server only captures: it cannot set a status, file the task into a project, section or area, or change existing items.${guardsTaskWrites ? ` ${IDEMPOTENCY_KEY_HELP}` : ''}`
        : options.localApi ? `Add a task through the desktop Local API. Provide a title and explicit fields; quickAdd is unavailable. ${IDEMPOTENCY_KEY_HELP}`
          : options.cloud ? `Add a task to the self-hosted Mindwtr Cloud account. ${IDEMPOTENCY_KEY_HELP}` : 'Add a task to the configured Mindwtr backend.',
      inputSchema: options.inboxOnly
        ? (guardsTaskWrites ? inboxAddTaskSchema.extend({ idempotencyKey: taskIdempotencyKeySchema.optional() }) : inboxAddTaskSchema).strict()
        : options.localApi ? addTaskSchema.omit({ quickAdd: true }).extend({ title: z.string().trim().min(1).max(MAX_TASK_TITLE_LENGTH), idempotencyKey: taskIdempotencyKeySchema.optional() }).strict()
          : options.cloud ? addTaskSchema.extend({ idempotencyKey: taskIdempotencyKeySchema.optional() }).strict() : addTaskSchema.strict(),
    },
    withReadonlyMcpErrorHandling('mindwtr_add_task', async (input) => {
      const normalizedInput = normalizeAddTaskInput(options.inboxOnly ? toInboxAddTaskInput(input) : input);


      const task = await service.addTask({
        ...normalizedInput,
      } as AddTaskInput);
      return taskResponse(task);
    }),
  );

  editToolServer?.registerTool(
    'mindwtr_update_task',
    {
      annotations: { title: 'Update Task', ...overwriteOrDeleteHints },
      description: options.localApi ? `Update a task through the desktop Local API. ${EXPECTED_VERSION_HELP} Attachment replacement is unavailable; use the complete tool for completion. Unsupported lifecycle changes are rejected.`
        : options.cloud ? `Update a task in the self-hosted Mindwtr Cloud account. ${EXPECTED_VERSION_HELP}` : 'Update a task in the configured Mindwtr backend.',
      inputSchema: options.localApi ? updateTaskSchema.omit({ attachments: true }).extend({ expectedVersion: taskVersionSchema.optional() }).strict()
        : options.cloud ? updateTaskSchema.extend({ expectedVersion: taskVersionSchema.optional() }).strict() : updateTaskSchema.strict(),
    },
    withReadonlyMcpErrorHandling('mindwtr_update_task', async (input) => {

      const task = await service.updateTask({
        ...normalizeUpdateTaskInput(input),
      } as UpdateTaskInput);
      return taskResponse(task);
    }),
  );

  editToolServer?.registerTool(
    'mindwtr_complete_task',
    {
      annotations: { title: 'Complete Task', ...idempotentWriteHints },
      description: options.localApi ? `Mark a task done through the desktop Local API. ${EXPECTED_VERSION_HELP}`
        : options.cloud ? `Mark a task done in the self-hosted Mindwtr Cloud account. ${EXPECTED_VERSION_HELP}` : 'Mark a task as done in the configured Mindwtr backend.',
      inputSchema: guardsTaskWrites ? completeTaskSchema.extend({ expectedVersion: taskVersionSchema.optional() }).strict() : completeTaskSchema.strict(),
    },
    withReadonlyMcpErrorHandling('mindwtr_complete_task', async (input) => {
      const expectedVersion = guardsTaskWrites && 'expectedVersion' in input ? taskVersionSchema.optional().parse(input.expectedVersion) : undefined;
      const task = await service.completeTask(input.id, expectedVersion === undefined ? undefined : { expectedVersion });
      return taskResponse(task);
    }),
  );

  if (options.localApi) {
    editToolServer?.registerTool('mindwtr_reopen_task', {
      annotations: { title: 'Reopen Task', ...idempotentWriteHints },
      description: 'Reopen an ordinary done or archived task through the desktop Local API. Recurring history requires the app. Set expectedVersion to reject concurrent edits.',
      inputSchema: z.object({ id: z.string().min(1), status: z.enum(['inbox', 'next', 'waiting', 'someday']).optional(), expectedVersion: taskVersionSchema.optional() }).strict(),
    }, withReadonlyMcpErrorHandling('mindwtr_reopen_task', async (input) => {
      if (!service.reopenTask) throw new ValidationError('This backend does not support reopening tasks.');
      return taskResponse(await service.reopenTask(input));
    }));
  }

  editToolServer?.registerTool(
    'mindwtr_delete_task',
    {
      annotations: { title: 'Delete Task', ...overwriteOrDeleteHints },
      description: 'Soft-delete a task in the configured Mindwtr backend.',
      inputSchema: deleteTaskSchema,
    },
    withReadonlyMcpErrorHandling('mindwtr_delete_task', async (input) => {
      const task = await service.deleteTask(input.id);
      return taskResponse(task);
    }),
  );

  server.registerTool(
    'mindwtr_get_task',
    {
      annotations: { title: 'Get Task', ...readOnlyHints },
      description: 'Get a single task by ID from the configured Mindwtr backend.',
      inputSchema: getTaskSchema,
    },
    withMcpErrorHandling('mindwtr_get_task', async (input) => {
      const task = await service.getTask({ id: input.id, includeDeleted: input.includeDeleted });
      return taskResponse(task);
    }),
  );

  server.registerTool(
    'mindwtr_get_review_summary',
    {
      annotations: { title: 'Get Review Summary', ...readOnlyHints },
      description: "Weekly review digest using the app's Weekly and Daily Review rules: tasks completed since the start of this week (the Week starts on setting), overdue open tasks, Waiting For tasks unchanged for more than 14 days, active projects with no next or waiting step, and due or start dates from today through the next 6 days. Read-only; dates use the server's local time zone.",
      inputSchema: options.localApi ? reviewSummarySchema.strict() : reviewSummarySchema,
    },
    withMcpErrorHandling('mindwtr_get_review_summary', async (input) => (
      createMcpTextResponse(buildReviewSummary(await service.getReviewSnapshot(), { limit: input.limit }))
    )),
  );

  if (supports('mindwtr_restore_task')) {
    editToolServer?.registerTool(
      'mindwtr_restore_task',
      {
        annotations: { title: 'Restore Task', ...idempotentWriteHints },
        description: 'Restore a soft-deleted task in the configured Mindwtr backend.',
        inputSchema: restoreTaskSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_restore_task', async (input) => {
        const task = await service.restoreTask(input.id);
        return taskResponse(task);
      }),
    );
  }

  editToolServer?.registerTool(
    'mindwtr_add_project',
    {
      annotations: { title: 'Add Project', ...createHints },
      description: options.localApi ? 'Add a project through the desktop Local API with title, color, status, areaId and isSequential.' : 'Add a project to the configured Mindwtr backend.',
      inputSchema: options.localApi ? addProjectSchema.pick({ title: true, color: true, colorOverride: true, status: true, areaId: true, isSequential: true }).strict() : addProjectSchema,
    },
    withReadonlyMcpErrorHandling('mindwtr_add_project', async (input) => {
      const project = await service.addProject(input);
      return createMcpTextResponse({ project });
    }),
  );

  editToolServer?.registerTool(
    'mindwtr_update_project',
    {
      annotations: { title: 'Update Project', ...overwriteOrDeleteHints },
      description: options.localApi
        ? 'Update a project through the desktop Local API. Attachment replacement is unavailable. Setting isSequential true makes a Per section project Sequential; perSectionFlow and section flow choices are managed by the apps and are read-only here.'
        : 'Update a project in the configured Mindwtr backend. Setting isSequential true makes a Per section project Sequential; perSectionFlow and section flow choices are managed by the apps and are read-only here.',
      inputSchema: options.localApi ? updateProjectSchema.pick({ id: true, title: true, color: true, colorOverride: true, status: true, areaId: true, isSequential: true }).extend({ color: z.string().trim().min(1).optional() }).strict() : updateProjectSchema,
    },
    withReadonlyMcpErrorHandling('mindwtr_update_project', async (input) => {
      const project = await service.updateProject(input);
      return createMcpTextResponse({ project });
    }),
  );

  editToolServer?.registerTool(
    'mindwtr_delete_project',
    {
      annotations: { title: 'Delete Project', ...overwriteOrDeleteHints },
      description: 'Soft-delete a project in the configured Mindwtr backend.',
      inputSchema: deleteProjectSchema,
    },
    withReadonlyMcpErrorHandling('mindwtr_delete_project', async (input) => {
      const project = await service.deleteProject(input.id);
      return createMcpTextResponse({ project });
    }),
  );

  if (supports('mindwtr_add_section')) {
    editToolServer?.registerTool(
      'mindwtr_add_section',
      {
        annotations: { title: 'Add Section', ...createHints },
        description: 'Add a project-scoped section to the configured Mindwtr backend.',
        inputSchema: addSectionSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_add_section', async (input) => {
        const section = await service.addSection(input);
        return createMcpTextResponse({ section });
      }),
    );
  }

  if (supports('mindwtr_update_section')) {
    editToolServer?.registerTool(
      'mindwtr_update_section',
      {
        annotations: { title: 'Update Section', ...overwriteOrDeleteHints },
        description: 'Update a project section in the configured Mindwtr backend.',
        inputSchema: updateSectionSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_update_section', async (input) => {
        const section = await service.updateSection(input);
        return createMcpTextResponse({ section });
      }),
    );
  }

  if (supports('mindwtr_delete_section')) {
    editToolServer?.registerTool(
      'mindwtr_delete_section',
      {
        annotations: { title: 'Delete Section', ...overwriteOrDeleteHints },
        description: 'Soft-delete a project section in the configured Mindwtr backend. Tasks in the section are kept and moved to no section by core.',
        inputSchema: deleteSectionSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_delete_section', async (input) => {
        const section = await service.deleteSection(input.id);
        return createMcpTextResponse({ section });
      }),
    );
  }

  editToolServer?.registerTool(
    'mindwtr_add_area',
    {
      annotations: { title: 'Add Area', ...idempotentWriteHints },
      description: 'Add an area to the configured Mindwtr backend. On the local backend, a name a live area already has (any case) creates nothing: the result is that area, unchanged, with existing: true.',
      inputSchema: options.localApi ? addAreaSchema.extend({ name: z.string().trim().min(1).max(MAX_AREA_NAME_LENGTH) }).strict() : addAreaSchema,
    },
    withReadonlyMcpErrorHandling('mindwtr_add_area', async (input) => {
      const area = await service.addArea(input);
      return createMcpTextResponse({ area });
    }),
  );

  if (supports('mindwtr_update_area')) {
    editToolServer?.registerTool(
      'mindwtr_update_area',
      {
        annotations: { title: 'Update Area', ...overwriteOrDeleteHints },
        description: 'Update an area in the configured Mindwtr backend.',
        inputSchema: updateAreaSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_update_area', async (input) => {
        const area = await service.updateArea(input);
        return createMcpTextResponse({ area });
      }),
    );
  }

  if (supports('mindwtr_delete_area')) {
    editToolServer?.registerTool(
      'mindwtr_delete_area',
      {
        annotations: { title: 'Delete Area', ...overwriteOrDeleteHints },
        description: 'Soft-delete an area in the configured Mindwtr backend.',
        inputSchema: deleteAreaSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_delete_area', async (input) => {
        const area = await service.deleteArea(input.id);
        return createMcpTextResponse({ area });
      }),
    );
  }

  if (supports('mindwtr_add_person')) {
    editToolServer?.registerTool(
      'mindwtr_add_person',
      {
        annotations: { title: 'Add Person', ...idempotentWriteHints },
        description: 'Add a managed person to the configured Mindwtr backend.',
        inputSchema: addPersonSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_add_person', async (input) => {
        const person = await service.addPerson(input);
        return createMcpTextResponse({ person });
      }),
    );
  }

  if (supports('mindwtr_update_person')) {
    editToolServer?.registerTool(
      'mindwtr_update_person',
      {
        annotations: { title: 'Update Person', ...overwriteOrDeleteHints },
        description: 'Update managed person metadata in the configured Mindwtr backend.',
        inputSchema: updatePersonSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_update_person', async (input) => {
        const person = await service.updatePerson(input);
        return createMcpTextResponse({ person });
      }),
    );
  }

  if (supports('mindwtr_rename_person')) {
    editToolServer?.registerTool(
      'mindwtr_rename_person',
      {
        annotations: { title: 'Rename Person', ...overwriteOrDeleteHints },
        description: 'Rename a managed person. By default, matching task assignees are updated too.',
        inputSchema: renamePersonSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_rename_person', async (input) => {
        const person = await service.renamePerson(input);
        return createMcpTextResponse({ person });
      }),
    );
  }

  if (supports('mindwtr_delete_person')) {
    editToolServer?.registerTool(
      'mindwtr_delete_person',
      {
        annotations: { title: 'Delete Person', ...overwriteOrDeleteHints },
        description: 'Soft-delete a managed person in the configured Mindwtr backend.',
        inputSchema: deletePersonSchema,
      },
      withReadonlyMcpErrorHandling('mindwtr_delete_person', async (input) => {
        const person = await service.deletePerson(input.id);
        return createMcpTextResponse({ person });
      }),
    );
  }
};


export const createMindwtrMcpServer = (service: MindwtrService, config: ServerConfig, debug = false): McpServer => {
  const server = new McpServer({
    name: 'mindwtr-mcp',
    version: resolvePackageVersion(),
  });

  registerMindwtrTools(server, service, config.readonly, {
    localApi: config.backend === 'api',
    cloud: config.backend === 'cloud',
    inboxOnly: config.inboxOnly,
    ...(debug ? { logToolCall } : {}),
    readonlyMessage: config.backend === 'cloud'
      ? 'Cloud MCP mode is read-only by default. Start the server with --write to enable edits.'
      : config.backend === 'api'
        ? 'Local API MCP mode is read-only by default. Start the server with --write to enable edits.'
        : undefined,
  });

  return server;
};

const attachLifecycleHandlers = (service: MindwtrService, onShutdown?: () => void) => {
  const closeService = async () => {
    onShutdown?.();
    try {
      await service.close();
    } catch (error) {
      logErrorKind('Failed to close database connection', error);
    }
  };

  process.on('exit', () => {


    void closeService();
  });
  process.on('SIGINT', () => {
    void closeService().finally(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void closeService().finally(() => process.exit(0));
  });
};

export async function startMcpServer(argv: string[] = process.argv.slice(2)) {
  const flags = parseArgs(argv);

  const config = resolveServerConfig(flags);
  const debug = resolveDebugMode(flags);


  installCoreLoggerBridge();
  logServerStartup(config, debug);

  const fetcher = debug ? createRequestLoggingFetch() : undefined;
  const service = config.backend === 'cloud'
    ? createCloudService({
      url: config.cloudUrl,
      token: config.cloudToken,
      allowInsecureHttp: config.allowInsecureHttp,
      fetcher,
      logInfo,
      logWarn,
    })
    : config.backend === 'api'
      ? createLocalApiService({ url: config.apiUrl, token: config.apiToken, fetcher, logInfo })
      : createService({ dbPath: config.dbPath, readonly: config.readonly }, undefined, logInfo);

  const httpConfig = config.http;
  if (httpConfig) {
    const httpServer = createMindwtrHttpServer({
      createServer: () => createMindwtrMcpServer(service, config, debug),
      token: httpConfig.token,
      host: httpConfig.host,
      logError: logErrorKind,
    });
    attachLifecycleHandlers(service, () => {
      httpServer.close();
    });
    await startHttpServer(httpServer, httpConfig);
    if (httpConfig.weakTokenWarning) {
      logInfo(`Warning: ${httpConfig.weakTokenWarning}`);
    }
    logInfo('HTTP MCP transport listening', {
      host: httpConfig.host,
      port: httpConfig.port,
      backend: config.backend,
      readonly: config.readonly,
    });
    return;
  }

  attachLifecycleHandlers(service);

  const server = createMindwtrMcpServer(service, config, debug);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (config.keepAlive) {
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
    setInterval(() => {}, 1 << 30);
  }
}
