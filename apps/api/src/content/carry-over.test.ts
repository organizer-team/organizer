import { describe, expect, it } from 'vitest';
import { carryOver, carrySource, requiredTitle, truncateText } from './carry-over.js';

const TODAY = '2026-12-28';
const plain = (blocks: unknown) =>
  (blocks as { content: { text: string }[] }[]).map((b) => b.content.map((c) => c.text).join(''));

describe('carrySource', () => {
  it('reads the text per kind and the date sources', () => {
    expect(carrySource('inbox', { title: 'T', text: 'x' }).text).toBe('x');
    expect(carrySource('document', { title: 'T', plain_text: 'p' }).text).toBe('p');
    expect(carrySource('task', { title: 'T', description: 'd', due_date: '2026-01-02' })).toEqual({
      kind: 'task',
      title: 'T',
      text: 'd',
      dueDate: '2026-01-02',
      startDate: null,
    });
    expect(
      carrySource('event', { all_day: false, start_local: '2026-03-04 10:00:00', description: '' })
        .startDate,
    ).toBe('2026-03-04');
    expect(carrySource('event', { all_day: true, start_date: '2026-03-05' }).startDate).toBe(
      '2026-03-05',
    );
  });
});

describe('carryOver (capture-classify.md 6, one test per row)', () => {
  // row "title": the title goes to every kind
  it('carries the title into every kind', () => {
    const src = carrySource('task', { title: 'Call Bob', description: '', due_date: null });
    for (const to of ['inbox', 'document', 'event'] as const) {
      const r = carryOver(src, to, TODAY);
      expect(r.values.title).toBe('Call Bob');
      expect(r.carried).toContain('title');
    }
  });

  // row "inbox.text"
  it('inbox text → document blocks (one paragraph per line), task / event description', () => {
    const src = carrySource('inbox', { title: 'Note', text: 'one\ntwo' });
    const doc = carryOver(src, 'document', TODAY);
    expect(plain(doc.values.content)).toEqual(['one', 'two']);
    expect(doc.values.plain_text).toBe('one\ntwo');
    expect(doc.carried).toEqual(['title', 'content']);
    expect(carryOver(src, 'task', TODAY).values.description).toBe('one\ntwo');
    expect(carryOver(src, 'event', TODAY).values.description).toBe('one\ntwo');
  });

  // row "documents.plain_text"
  it('document plain text → inbox text and task / event description, cut at 10 000', () => {
    const long = `${'a'.repeat(9995)}\n${'b'.repeat(20)}`;
    const src = carrySource('document', { title: 'Doc', plain_text: long });
    for (const to of ['inbox', 'task', 'event'] as const) {
      const r = carryOver(src, to, TODAY);
      const text = to === 'inbox' ? r.values.text : r.values.description;
      expect(text).toBe('a'.repeat(9995));
      expect(r.warnings).toEqual(['description_truncated']);
    }
    expect(
      carryOver(carrySource('document', { title: 'D', plain_text: 'p' }), 'task', TODAY).warnings,
    ).toEqual([]);
  });

  // row "task / event description"
  it('task / event description → inbox text, document blocks, the other kind description', () => {
    const src = carrySource('event', {
      title: 'E',
      description: 'x\ny',
      all_day: true,
      start_date: '2026-02-01',
    });
    expect(carryOver(src, 'inbox', TODAY).values.text).toBe('x\ny');
    expect(plain(carryOver(src, 'document', TODAY).values.content)).toEqual(['x', 'y']);
    expect(carryOver(src, 'task', TODAY).values.description).toBe('x\ny');
    const t = carrySource('task', { title: 'T', description: 'z', due_date: null });
    expect(carryOver(t, 'event', TODAY).values.description).toBe('z');
  });

  // row "task due_date"
  it('task due date → all-day event on that date', () => {
    const src = carrySource('task', { title: 'T', description: '', due_date: '2026-04-01' });
    const r = carryOver(src, 'event', TODAY);
    expect(r.values).toMatchObject({
      all_day: true,
      start_date: '2026-04-01',
      end_date: '2026-04-01',
      timezone: 'UTC',
    });
    expect(r.carried).toEqual(['title', 'startDate', 'endDate']);
    expect(carryOver(src, 'inbox', TODAY).values).not.toHaveProperty('due_date');
    expect(carryOver(src, 'document', TODAY).values).not.toHaveProperty('due_date');
  });

  // row "event start date"
  it('event start → task due date (all-day: start_date; timed: the local start date)', () => {
    const timed = carrySource('event', {
      title: 'E',
      description: '',
      all_day: false,
      start_local: '2026-05-06T09:00',
    });
    const r = carryOver(timed, 'task', TODAY);
    expect(r.values.due_date).toBe('2026-05-06');
    expect(r.carried).toEqual(['title', 'dueDate']);
    const allDay = carrySource('event', { title: 'E', all_day: true, start_date: '2026-05-07' });
    expect(carryOver(allDay, 'task', TODAY).values.due_date).toBe('2026-05-07');
  });

  it('does not carry times, rules, assignee, status or location', () => {
    const src = carrySource('task', {
      title: 'T',
      description: '',
      due_date: null,
      repeat_rule: 'FREQ=DAILY',
      assignee_id: 'u',
      status: 'done',
    });
    const r = carryOver(src, 'event', TODAY);
    expect(Object.keys(r.values).sort()).toEqual(
      [
        'all_day',
        'description',
        'end_date',
        'end_local',
        'start_date',
        'start_local',
        'timezone',
        'title',
      ].sort(),
    );
  });

  it('ADR-038: an event without a date source is all-day on today', () => {
    const src = carrySource('inbox', { title: 'Lunch', text: '' });
    expect(carryOver(src, 'event', TODAY).values).toMatchObject({
      start_date: TODAY,
      end_date: TODAY,
      all_day: true,
    });
    expect(carryOver(src, 'event', TODAY).carried).toEqual(['title']);
  });

  it('ADR-038: an empty title becomes the first line, else "Untitled" (task, event); a document may stay empty', () => {
    const src = carrySource('inbox', { title: '', text: '\n  Buy milk  \nand bread' });
    expect(carryOver(src, 'task', TODAY).values.title).toBe('Buy milk');
    expect(carryOver(src, 'task', TODAY).carried).toContain('title');
    expect(carryOver(src, 'document', TODAY).values.title).toBe('Buy milk');
    const empty = carrySource('inbox', { title: '', text: '' });
    expect(carryOver(empty, 'event', TODAY).values.title).toBe('Untitled');
    expect(carryOver(empty, 'event', TODAY).carried).not.toContain('title');
    expect(carryOver(empty, 'document', TODAY).values.title).toBe('');
    expect(carryOver(empty, 'document', TODAY).values.content).toEqual([]);
  });
});

describe('truncateText', () => {
  it('keeps a text within the limit', () => {
    expect(truncateText('abc', 3)).toEqual({ text: 'abc', truncated: false });
  });
  it('cuts on the last line boundary within the limit', () => {
    expect(truncateText('ab\ncd\nef', 7)).toEqual({ text: 'ab\ncd', truncated: true });
  });
  it('cuts exactly at the limit without a line break, counting code points', () => {
    expect(truncateText('😀😀😀', 2)).toEqual({ text: '😀😀', truncated: true });
  });
});

describe('requiredTitle', () => {
  it('trims, falls back to the first line (≤ 200), then "Untitled"', () => {
    expect(requiredTitle(' T ', 'x')).toEqual({ title: 'T', fromText: false });
    expect(requiredTitle('', 'y'.repeat(300)).title).toHaveLength(200);
    expect(requiredTitle('', '   ')).toEqual({ title: 'Untitled', fromText: false });
  });
});
