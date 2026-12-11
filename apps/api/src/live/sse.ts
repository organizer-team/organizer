import type { StreamMessage } from '@organizer/shared';

/** Response headers of `GET /api/stream`. */
export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const;

/** One SSE message: `data: <json>` on a single line, then a blank line (no `event:` field). */
export function formatMessage(message: StreamMessage): string {
  // JSON.stringify never emits a raw newline, so the message is always one `data:` line.
  return `data: ${JSON.stringify(message)}\n\n`;
}

/** An SSE comment (ignored by EventSource), used as the heartbeat `: ping`. */
export function formatComment(text: string): string {
  return `: ${text.replace(/[\r\n]+/g, ' ')}\n\n`;
}
