import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { registerShutdown } from './shutdown.js';

function setup(shutdown: () => Promise<void>, timeoutMs = 20_000) {
  const proc = new EventEmitter();
  const exit = vi.fn<(code: number) => void>();
  const fn = vi.fn(shutdown);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  registerShutdown(fn, { log, timeoutMs, processLike: proc, exit });
  return { proc, exit, fn, log };
}

describe('registerShutdown (collab)', () => {
  it('shuts down once and exits 0', async () => {
    const { proc, exit, fn } = setup(async () => {});
    proc.emit('SIGTERM', 'SIGTERM');
    proc.emit('SIGINT', 'SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('exits 1 when the shutdown rejects', async () => {
    const { proc, exit, log } = setup(async () => {
      throw new Error('boom');
    });
    proc.emit('SIGINT', 'SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(log.error).toHaveBeenCalled();
  });

  it('exits 1 with an error log when the shutdown exceeds the timeout, once', async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const { proc, exit, log } = setup(() => new Promise<void>((r) => (release = r)), 1000);
      proc.emit('SIGTERM', 'SIGTERM');
      await vi.advanceTimersByTimeAsync(999);
      expect(exit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledWith(1);
      expect(log.error).toHaveBeenCalledWith(
        { timeoutMs: 1000 },
        expect.stringMatching(/timed out/),
      );
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
