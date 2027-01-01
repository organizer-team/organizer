/**
 * Pure 3-way time-log calculation helpers (Start, End, Duration) and formatting.
 *
 * All three combinations are supported:
 *  - Start + End -> Duration (seconds)
 *  - Start + Duration -> End (ISO timestamp)
 *  - End + Duration -> Start (ISO timestamp)
 */

export function calcDurationSeconds(startedAt: string, endedAt: string): number | null {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const diffSec = Math.round((endMs - startMs) / 1000);
  return diffSec > 0 ? diffSec : null;
}

export function calcEndedAt(startedAt: string, durationSeconds: number): string | null {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  return new Date(startMs + Math.round(durationSeconds) * 1000).toISOString();
}

export function calcStartedAt(endedAt: string, durationSeconds: number): string | null {
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(endMs) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  return new Date(endMs - Math.round(durationSeconds) * 1000).toISOString();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Converts an ISO timestamp to a `YYYY-MM-DDTHH:mm` string in the local timezone for `<input type="datetime-local">`. */
export function toLocalDateTimeInput(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Parses a `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DDTHH:mm:ss`) local datetime string into an ISO timestamp. */
export function fromLocalDateTimeInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/** Human-readable duration summary (e.g. `1h 25m`, `45m`, `< 1m`, `0m`). */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  if (seconds < 60) return '< 1m';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/** Live timer clock format (`HH:MM:SS`, e.g. `00:05:12`). */
export function formatTimerClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(secs)}`;
}
