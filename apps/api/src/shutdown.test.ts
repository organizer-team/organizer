import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { registerShutdown } from './shutdown.js';

function setup(close: () => Promise<void>) {
  const proc = new EventEmitter();
  const exit = vi.fn<(code: number) => void>();
  const closeMock = vi.fn(close);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const app = { close: closeMock, log } as unknown as Parameters<typeof registerShutdown>[0];
  registerShutdown(app, { processLike: proc, exit });
  return { proc, exit, closeMock, log };
}

describe('registerShutdown', () => {
  it('closes once and exits 0 on SIGTERM', async () => {
    const { proc, exit, closeMock, log } = setup(async () => {});
    proc.emit('SIGTERM', 'SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalled();
    expect(proc.listenerCount('SIGTERM')).toBe(0);
    expect(proc.listenerCount('SIGINT')).toBe(0);
  });

  it('exits 1 when close rejects', async () => {
    const { proc, exit, log } = setup(async () => {
      throw new Error('boom');
    });
    proc.emit('SIGINT', 'SIGINT');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalled();
  });

  it('ignores a second signal while closing', async () => {
    let release!: () => void;
    const { proc, exit, closeMock } = setup(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    proc.emit('SIGINT', 'SIGINT');
    proc.emit('SIGTERM', 'SIGTERM');
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
