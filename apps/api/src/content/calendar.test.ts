import { describe, expect, it } from 'vitest';
import { expandRows } from './calendar.js';
import type { RowOf } from './store.js';

const row = (id: string, timezone: string) =>
  ({
    id,
    title: id,
    all_day: false,
    start_local: '2027-03-01 09:00:00',
    end_local: '2027-03-01 10:00:00',
    start_date: null,
    end_date: null,
    timezone,
    rrule: null,
  }) as unknown as RowOf['event'];

describe('expandRows', () => {
  it('skips a stored row that cannot be expanded and warns, keeps the others', () => {
    const warnings: unknown[] = [];
    const range = {
      from: new Date('2027-03-01T00:00:00Z'),
      to: new Date('2027-03-02T00:00:00Z'),
      fromDate: '2027-03-01',
      toDate: '2027-03-02',
    };
    const out = expandRows([row('bad', 'Mars/Base'), row('good', 'UTC')], range, (obj) =>
      warnings.push(obj),
    );
    expect(out.map((x) => [x.row.id, x.occurrences.length])).toEqual([['good', 1]]);
    expect(warnings).toEqual([expect.objectContaining({ eventId: 'bad' })]);
  });
});
