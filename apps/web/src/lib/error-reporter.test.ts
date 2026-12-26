import type { ClientErrorReport } from '@organizer/shared';
import { ClientErrorReport as ReportSchema } from '@organizer/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createErrorReporter,
  installGlobalErrorHandlers,
  reportClientError,
  setErrorReporter,
} from './error-reporter.ts';

function setup(max?: number, send?: (r: ClientErrorReport) => Promise<unknown>) {
  const sent: ClientErrorReport[] = [];
  const reporter = createErrorReporter({
    version: 'abc123',
    route: () => '/s/1/tasks',
    userAgent: () => 'TestAgent/1.0',
    send:
      send ??
      (async (r) => {
        sent.push(r);
      }),
    ...(max === undefined ? {} : { max }),
  });
  return { reporter, sent };
}

afterEach(() => setErrorReporter(null));

describe('error reporter', () => {
  it('sends only route, message, stack, version and user agent (a valid ClientErrorReport)', () => {
    const { reporter, sent } = setup();
    const err = new TypeError('x is undefined');
    reporter.report(err);
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]!).sort()).toEqual(
      ['message', 'route', 'stack', 'userAgent', 'version'].sort(),
    );
    expect(sent[0]).toMatchObject({
      route: '/s/1/tasks',
      message: 'TypeError: x is undefined',
      version: 'abc123',
      userAgent: 'TestAgent/1.0',
    });
    expect(ReportSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('deduplicates by message and stack', () => {
    const { reporter, sent } = setup();
    const err = new Error('same');
    reporter.report(err);
    reporter.report(err);
    reporter.report('plain text');
    reporter.report('plain text');
    expect(sent.map((r) => r.message)).toEqual(['Error: same', 'plain text']);
  });

  it('sends at most 10 per page session', () => {
    const { reporter, sent } = setup();
    for (let i = 0; i < 25; i++) reporter.report(`error ${i}`);
    expect(sent).toHaveLength(10);
  });

  it('truncates fields to the server limits', () => {
    const { reporter, sent } = setup();
    const err = new Error('m'.repeat(5000));
    err.stack = 's'.repeat(20_000);
    reporter.report(err);
    expect(sent[0]!.message.length).toBe(2000);
    expect(sent[0]!.stack!.length).toBe(8192);
    expect(ReportSchema.safeParse(sent[0]).success).toBe(true);
  });

  it('never throws when sending fails (fire-and-forget)', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('offline')));
    const { reporter } = setup(undefined, failing);
    expect(() => reporter.report(new Error('a'))).not.toThrow();
    const throwing = setup(undefined, () => {
      throw new Error('sync');
    }).reporter;
    expect(() => throwing.report(new Error('b'))).not.toThrow();
    await Promise.resolve();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('window error and unhandledrejection events are reported; uninstall removes the listeners', () => {
    const { reporter, sent } = setup();
    const target = new EventTarget() as unknown as Window;
    const uninstall = installGlobalErrorHandlers(reporter, target);
    const errorEvent = Object.assign(new Event('error'), {
      error: new Error('thrown'),
      message: 'thrown',
    });
    target.dispatchEvent(errorEvent);
    const rejection = Object.assign(new Event('unhandledrejection'), {
      reason: new Error('rejected'),
    });
    target.dispatchEvent(rejection);
    expect(sent.map((r) => r.message)).toEqual(['Error: thrown', 'Error: rejected']);
    uninstall();
    target.dispatchEvent(Object.assign(new Event('error'), { error: new Error('later') }));
    expect(sent).toHaveLength(2);
  });

  it('reportClientError uses the reporter that is set, nothing otherwise', () => {
    reportClientError(new Error('nobody listens'));
    const { reporter, sent } = setup();
    setErrorReporter(reporter);
    reportClientError(new Error('boundary'));
    expect(sent.map((r) => r.message)).toEqual(['Error: boundary']);
  });

  it('redacts invite tokens in route, message and stack', () => {
    const sent: ClientErrorReport[] = [];
    const reporter = createErrorReporter({
      version: 'v',
      route: () => '/invite/SECRETTOKEN',
      userAgent: () => 'UA',
      send: async (r) => {
        sent.push(r);
      },
    });
    const err = new Error('GET /api/invites/SECRETTOKEN 410');
    err.stack = 'Error at https://h/invite/SECRETTOKEN?x';
    reporter.report(err);
    expect(JSON.stringify(sent)).not.toContain('SECRETTOKEN');
    expect(sent[0]).toMatchObject({
      route: '/invite/[redacted]',
      message: 'Error: GET /api/invites/[redacted] 410',
      stack: 'Error at https://h/invite/[redacted]?x',
    });
  });
});
