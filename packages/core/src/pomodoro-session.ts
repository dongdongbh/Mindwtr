import {
  advancePomodoroState,
  createPomodoroState,
  recordPomodoroFocusSessions,
  sanitizePomodoroDurations,
  sanitizePomodoroSessionHistory,
  type PomodoroAutoStartOptions,
  type PomodoroDurations,
  type PomodoroEvent,
  type PomodoroPhase,
  type PomodoroSessionHistory,
  type PomodoroState,
} from './pomodoro';
import { accumulatePomodoroWork } from './pomodoro-work';
import { isTaskActionable } from './task-status';
import type { TaskStatus } from './types';

export interface PomodoroLinkedTaskState {
  exists: boolean;
  status?: TaskStatus;
  deletedAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
}

export type PomodoroDetachPolicy = 'non-actionable' | 'finished-or-deleted';

export interface ReconcilePomodoroSessionWithTaskInput {
  session: StoredPomodoroSession | null | undefined;
  nowMs: number;
  autoStartOptions?: PomodoroAutoStartOptions;
  historyDayKey?: string;
  linkedTask?: PomodoroLinkedTaskState | null;
  checkpointStartedAtMs?: number;
  detachPolicy?: PomodoroDetachPolicy;
}

export interface ReconciledPomodoroSession extends ResolvedPomodoroSession {
  detachedLinkedTask: boolean;
}

export interface StoredPomodoroSession {
  durations?: Partial<PomodoroDurations>;
  timerState?: Partial<PomodoroState>;
  selectedTaskId?: string;
  phaseEndsAt?: string;
  sessionHistory?: Partial<PomodoroSessionHistory>;
  workSecondsByTaskId?: Record<string, number>;

  updatedAtMs?: number;
}

export interface ResolvedPomodoroSession {
  durations: PomodoroDurations;
  timerState: PomodoroState;
  selectedTaskId?: string;
  phaseEndsAt?: string;
  lastEvent: PomodoroEvent | null;
  sessionHistory: PomodoroSessionHistory;
  workSecondsByTaskId?: Record<string, number>;
}

const isPomodoroPhase = (value: unknown): value is PomodoroPhase => value === 'focus' || value === 'break';

const sanitizePomodoroState = (
  value: Partial<PomodoroState> | undefined,
  durations: PomodoroDurations,
): PomodoroState => {
  const phase = isPomodoroPhase(value?.phase) ? value.phase : 'focus';
  const baseState = createPomodoroState(durations, phase, value?.completedFocusSessions);
  const phaseSeconds = createPomodoroState(durations, phase, baseState.completedFocusSessions).remainingSeconds;
  const remainingSeconds = typeof value?.remainingSeconds === 'number' && Number.isFinite(value.remainingSeconds)
    ? Math.max(0, Math.min(phaseSeconds, Math.floor(value.remainingSeconds)))
    : baseState.remainingSeconds;

  return {
    phase,
    remainingSeconds,
    isRunning: value?.isRunning === true,
    completedFocusSessions: baseState.completedFocusSessions,
  };
};

const getRemainingSecondsFromPhaseEnd = (phaseEndsAt: string, nowMs: number): number | null => {
  const endMs = new Date(phaseEndsAt).getTime();
  if (!Number.isFinite(endMs)) return null;
  if (endMs <= nowMs) return 0;
  return Math.max(1, Math.ceil((endMs - nowMs) / 1000));
};

export const resolvePomodoroSession = (
  session?: StoredPomodoroSession | null,
  nowMs: number = Date.now(),
  autoStartOptions: PomodoroAutoStartOptions = {},
  historyDayKey?: string,
): ResolvedPomodoroSession => {
  const durations = sanitizePomodoroDurations(session?.durations);
  const sanitizedTimerState = sanitizePomodoroState(session?.timerState, durations);
  const sessionHistory = sanitizePomodoroSessionHistory(
    session?.sessionHistory,
    sanitizedTimerState.completedFocusSessions,
    historyDayKey
  );
  const timerState: PomodoroState = {
    ...sanitizedTimerState,
    completedFocusSessions: Math.max(
      sanitizedTimerState.completedFocusSessions,
      sessionHistory.totalCompletedFocusSessions
    ),
  };
  const selectedTaskId = typeof session?.selectedTaskId === 'string' && session.selectedTaskId.trim().length > 0
    ? session.selectedTaskId
    : undefined;
  const workFor = (nextTimerState: PomodoroState) => accumulatePomodoroWork({
    timerState,
    durations,
    selectedTaskId,
    workSecondsByTaskId: session?.workSecondsByTaskId,
  }, nextTimerState);

  if (!timerState.isRunning) {
    return {
      durations,
      timerState: { ...timerState, isRunning: false },
      selectedTaskId,
      phaseEndsAt: undefined,
      lastEvent: null,
      sessionHistory,
      workSecondsByTaskId: workFor(timerState),
    };
  }

  const phaseEndsAt = typeof session?.phaseEndsAt === 'string' ? session.phaseEndsAt : undefined;
  if (!phaseEndsAt) {
    return {
      durations,
      timerState: { ...timerState, isRunning: false },
      selectedTaskId,
      phaseEndsAt: undefined,
      lastEvent: null,
      sessionHistory,
      workSecondsByTaskId: workFor(timerState),
    };
  }

  const remainingSeconds = getRemainingSecondsFromPhaseEnd(phaseEndsAt, nowMs);
  if (remainingSeconds === null) {
    return {
      durations,
      timerState: { ...timerState, isRunning: false },
      selectedTaskId,
      phaseEndsAt: undefined,
      lastEvent: null,
      sessionHistory,
      workSecondsByTaskId: workFor(timerState),
    };
  }

  if (remainingSeconds > 0) {
    return {
      durations,
      timerState: {
        ...timerState,
        isRunning: true,
        remainingSeconds,
      },
      selectedTaskId,
      phaseEndsAt,
      lastEvent: null,
      sessionHistory,
      workSecondsByTaskId: workFor({ ...timerState, remainingSeconds }),
    };
  }

  const endMs = new Date(phaseEndsAt).getTime();
  const elapsedSinceEndSeconds = Math.max(0, Math.floor((nowMs - endMs) / 1000));
  const finished = advancePomodoroState({
    ...timerState,
    isRunning: true,
    remainingSeconds: 1,
  }, durations, elapsedSinceEndSeconds + 1, autoStartOptions);
  const completedSessionDelta = finished.state.completedFocusSessions - timerState.completedFocusSessions;
  const nextSessionHistory = completedSessionDelta > 0
    ? recordPomodoroFocusSessions(sessionHistory, selectedTaskId, completedSessionDelta, historyDayKey)
    : sessionHistory;
  const nextTimerState = {
    ...finished.state,
    completedFocusSessions: Math.max(
      finished.state.completedFocusSessions,
      nextSessionHistory.totalCompletedFocusSessions
    ),
  };

  return {
    durations,
    timerState: nextTimerState,
    selectedTaskId,
    phaseEndsAt: nextTimerState.isRunning
      ? new Date(nowMs + nextTimerState.remainingSeconds * 1000).toISOString()
      : undefined,
    lastEvent: finished.lastEvent,
    sessionHistory: nextSessionHistory,
    workSecondsByTaskId: workFor(nextTimerState),
  };
};

export const startPomodoroSession = (
  session: ResolvedPomodoroSession,
  nowMs: number = Date.now(),
  autoStartOptions: PomodoroAutoStartOptions = {},
  historyDayKey?: string,
): ResolvedPomodoroSession => {
  const resolved = resolvePomodoroSession(session, nowMs, autoStartOptions, historyDayKey);
  const remainingSeconds = Math.max(1, resolved.timerState.remainingSeconds);
  return {
    ...resolved,
    timerState: {
      ...resolved.timerState,
      isRunning: true,
      remainingSeconds,
    },
    phaseEndsAt: new Date(nowMs + remainingSeconds * 1000).toISOString(),
    lastEvent: null,
  };
};

export const pausePomodoroSession = (
  session: ResolvedPomodoroSession,
  nowMs: number = Date.now(),
  autoStartOptions: PomodoroAutoStartOptions = {},
  historyDayKey?: string,
): ResolvedPomodoroSession => {
  const resolved = resolvePomodoroSession(session, nowMs, autoStartOptions, historyDayKey);
  return {
    ...resolved,
    timerState: {
      ...resolved.timerState,
      isRunning: false,
    },
    phaseEndsAt: undefined,
    lastEvent: null,
  };
};

export const serializePomodoroSession = (session: ResolvedPomodoroSession): StoredPomodoroSession => ({
  durations: session.durations,
  timerState: session.timerState,
  selectedTaskId: session.selectedTaskId,
  phaseEndsAt: session.phaseEndsAt,
  sessionHistory: session.sessionHistory,
  workSecondsByTaskId: session.workSecondsByTaskId,
});

const parseStopTimestampMs = (value: string | null | undefined): number => (
  typeof value === 'string' && value.includes('T') ? Date.parse(value) : NaN
);

export const getPomodoroLinkedTaskDetachment = (
  linkedTask: PomodoroLinkedTaskState | null | undefined,
  policy: PomodoroDetachPolicy = 'non-actionable',
): { detached: boolean; stoppedAtMs: number } => {
  if (!linkedTask) return { detached: false, stoppedAtMs: NaN };
  const detached = policy === 'finished-or-deleted'
    ? linkedTask.exists && (
      Boolean(linkedTask.deletedAt)
      || linkedTask.status === 'done'
      || linkedTask.status === 'archived'
    )
    : !linkedTask.exists || Boolean(linkedTask.deletedAt) || !linkedTask.status || !isTaskActionable(linkedTask.status);
  if (!detached || !linkedTask.exists) return { detached, stoppedAtMs: NaN };
  return {
    detached: true,
    stoppedAtMs: parseStopTimestampMs(linkedTask.completedAt ?? linkedTask.cancelledAt ?? linkedTask.deletedAt),
  };
};

export const reconcilePomodoroSessionWithTask = (
  input: ReconcilePomodoroSessionWithTaskInput,
): ReconciledPomodoroSession => {
  const { session, nowMs, autoStartOptions = {}, historyDayKey, linkedTask, detachPolicy = 'non-actionable' } = input;
  const selectedTaskId = typeof session?.selectedTaskId === 'string' && session.selectedTaskId.trim().length > 0
    ? session.selectedTaskId
    : undefined;
  const detachment = selectedTaskId
    ? getPomodoroLinkedTaskDetachment(linkedTask, detachPolicy)
    : { detached: false, stoppedAtMs: NaN };
  const detachedLinkedTask = detachment.detached;
  const stoppedAtMs = detachment.stoppedAtMs;
  const deadlineMs = typeof session?.phaseEndsAt === 'string' ? Date.parse(session.phaseEndsAt) : NaN;
  const checkpointMs = typeof input.checkpointStartedAtMs === 'number' && Number.isFinite(input.checkpointStartedAtMs)
    ? input.checkpointStartedAtMs
    : Number.isFinite(deadlineMs)
      ? deadlineMs - (session?.timerState?.remainingSeconds ?? 0) * 1000
      : nowMs;
  const isBreakPhase = session?.timerState?.phase === 'break';
  const observedAtMs = detachedLinkedTask && !isBreakPhase && Number.isFinite(stoppedAtMs)
    ? Math.max(checkpointMs, Math.min(nowMs, stoppedAtMs))
    : nowMs;
  const resolved = resolvePomodoroSession(session, observedAtMs, autoStartOptions, historyDayKey);
  if (!detachedLinkedTask) {
    return { ...resolved, detachedLinkedTask: false };
  }
  const pauseFocus = resolved.timerState.phase === 'focus';
  return {
    ...resolved,
    selectedTaskId: undefined,
    timerState: pauseFocus ? { ...resolved.timerState, isRunning: false } : resolved.timerState,
    phaseEndsAt: pauseFocus ? undefined : resolved.phaseEndsAt,
    lastEvent: pauseFocus ? null : resolved.lastEvent,
    detachedLinkedTask: true,
  };
};
