import { useCallback, useEffect, useState } from 'react';
import { formatDuration, formatTimerClock } from './time-log-calc.ts';

export { formatDuration, formatTimerClock };

const STORAGE_PREFIX = 'organizer:task-timer:';

function storageKey(taskId: string): string {
  return `${STORAGE_PREFIX}${taskId}`;
}

function readStartedAt(taskId: string): string | null {
  if (!taskId) return null;
  try {
    const raw = window.localStorage.getItem(storageKey(taskId));
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? raw : null;
  } catch {
    return null;
  }
}

function writeStartedAt(taskId: string, startedAt: string | null): void {
  if (!taskId) return;
  try {
    if (startedAt === null) window.localStorage.removeItem(storageKey(taskId));
    else window.localStorage.setItem(storageKey(taskId), startedAt);
  } catch {
    // ignore storage errors (private mode / quota)
  }
}

export interface StoppedTimerResult {
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
}

export function useTaskTimer(taskId: string) {
  const [state, setState] = useState<{ taskId: string; startedAt: string | null }>(() => ({
    taskId,
    startedAt: readStartedAt(taskId),
  }));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  if (state.taskId !== taskId) {
    setState({ taskId, startedAt: readStartedAt(taskId) });
  }

  const startedAt = state.taskId === taskId ? state.startedAt : readStartedAt(taskId);

  useEffect(() => {
    if (!startedAt) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  const elapsedSeconds = (() => {
    if (!startedAt) return 0;
    const startMs = Date.parse(startedAt);
    if (!Number.isFinite(startMs)) return 0;
    return Math.max(0, Math.floor((nowMs - startMs) / 1000));
  })();

  const start = useCallback(() => {
    if (!taskId) return;
    const now = Date.now();
    const iso = new Date(now).toISOString();
    writeStartedAt(taskId, iso);
    setState({ taskId, startedAt: iso });
    setNowMs(now);
  }, [taskId]);

  const clear = useCallback(() => {
    if (!taskId) return;
    writeStartedAt(taskId, null);
    setState({ taskId, startedAt: null });
  }, [taskId]);

  const snapshot = useCallback((): StoppedTimerResult | null => {
    const current = startedAt ?? readStartedAt(taskId);
    if (!current) return null;
    const startMs = Date.parse(current);
    const endMs = Math.max(Date.now(), startMs + 1000);
    const durationSeconds = Math.max(1, Math.round((endMs - startMs) / 1000));
    return {
      startedAt: new Date(startMs).toISOString(),
      endedAt: new Date(endMs).toISOString(),
      durationSeconds,
    };
  }, [startedAt, taskId]);

  const stop = useCallback((): StoppedTimerResult | null => {
    const result = snapshot();
    if (!result) return null;
    writeStartedAt(taskId, null);
    setState({ taskId, startedAt: null });
    return result;
  }, [snapshot, taskId]);

  return {
    running: startedAt !== null,
    startedAt,
    elapsedSeconds,
    start,
    stop,
    snapshot,
    clear,
  };
}
