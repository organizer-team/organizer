import { describe, expect, it } from 'vitest';
import { carryOver, carrySource, requiredTitle, truncateText } from './carry-over.js';

const TODAY = '2026-12-28';
const plain = (blocks: unknown) =>
  (blocks as { content: { text: string }[] }[]).map((b) => b.content.map((c) => c.text).join(''));

describe('carrySource', () => {
  it('reads the text per kind and the date sources', () => {
    expect(carrySource('inbox', { title: 'T', description: 'x' })).toEqual({
      kind: 'inbox',
      title: 'T',
      text: 'x',
      dueDate: null,
      startDate: null,
    });
    expect(carrySource('document', { title: 'T', plain_text: 'p', description: 'd' }).text).toBe(
      'p',
    );
    expect(carrySource('document', { title: 'T', plain_text: '', description: 'd' }).text).toBe(
      'd',
    );
    expect(carrySource('task', { title: 'T', description: 'd', due_date: '2026-01-02' })).toEqual({
      kind: 'task',
      title: 'T',
      text: 'd',
      dueDate: '2026-01-02',
      startDate: null,
    });
    expect(
      carrySource('event', {
        all_day: false,
        start_local: '2026-03-04 10:00:00',
        description: 'e',
      }),
    ).toEqual({
      kind: 'event',
      title: '',
      text: 'e',
      dueDate: null,
      startDate: '2026-03-04',
    });
    expect(carrySource('event', { all_day: true, start_date: '2026-03-05' }).startDate).toBe(
      '2026-03-05',
    );
  });
});

describe('carryOver (ADR-040: title and description shared on entities)', () => {
  it('to inbox: carries nothing into inbox_entries', () => {
    const src = carrySource('task', {
      title: 'Call Bob',
      description: 'notes',
      due_date: '2026-04-01',
    });
    expect(carryOver(src, 'inbox', TODAY)).toEqual({
      values: {},
      carried: [],
      warnings: [],
    });
  });

  it('to document: seeds content and plain_text from text without setting title or description', () => {
    const src = carrySource('inbox', { title: 'Note', description: 'one\ntwo' });
    const doc = carryOver(src, 'document', TODAY);
    expect(plain(doc.values.content)).toEqual(['one', 'two']);
    expect(doc.values.plain_text).toBe('one\ntwo');
    expect(doc.values).not.toHaveProperty('title');
    expect(doc.values).not.toHaveProperty('description');
    expect(doc.carried).toEqual(['content']);
    expect(doc.warnings).toEqual([]);

    const empty = carrySource('inbox', { title: '', description: '' });
    const emptyDoc = carryOver(empty, 'document', TODAY);
    expect(emptyDoc.values).toEqual({ content: [], plain_text: '' });
    expect(emptyDoc.carried).toEqual([]);
  });

  it('to task: carries event start date into due_date and does not set description or non-empty title', () => {
    const timed = carrySource('event', {
      title: 'E',
      description: 'details',
      all_day: false,
      start_local: '2026-05-06T09:00',
    });
    const r = carryOver(timed, 'task', TODAY);
    expect(r.values).toEqual({ due_date: '2026-05-06' });
    expect(r.carried).toEqual(['dueDate']);
    expect(r.warnings).toEqual([]);

    const allDay = carrySource('event', { title: 'E', all_day: true, start_date: '2026-05-07' });
    expect(carryOver(allDay, 'task', TODAY).values).toEqual({ due_date: '2026-05-07' });

    const fromInbox = carrySource('inbox', { title: 'Buy milk', description: '2%' });
    expect(carryOver(fromInbox, 'task', TODAY)).toEqual({
      values: {},
      carried: [],
      warnings: [],
    });
  });

  it('to event: carries task due_date into all-day event and does not set description or non-empty title', () => {
    const src = carrySource('task', { title: 'T', description: 'notes', due_date: '2026-04-01' });
    const r = carryOver(src, 'event', TODAY);
    expect(r.values).toEqual({
      all_day: true,
      start_date: '2026-04-01',
      end_date: '2026-04-01',
      start_local: null,
      end_local: null,
      timezone: 'UTC',
    });
    expect(r.carried).toEqual(['startDate', 'endDate']);
    expect(r.warnings).toEqual([]);
    expect(carryOver(src, 'inbox', TODAY).values).not.toHaveProperty('due_date');
    expect(carryOver(src, 'document', TODAY).values).not.toHaveProperty('due_date');
  });

  it('does not carry times, rules, assignee, status or location', () => {
    const src = carrySource('task', {
      title: 'T',
      description: 'desc',
      due_date: null,
      repeat_rule: 'FREQ=DAILY',
      assignee_id: 'u',
      status: 'done',
      location: 'Room 1',
    });
    const r = carryOver(src, 'event', TODAY);
    expect(Object.keys(r.values).sort()).toEqual(
      ['all_day', 'end_date', 'end_local', 'start_date', 'start_local', 'timezone'].sort(),
    );
  });

  it('ADR-038: an event without a date source is all-day on today', () => {
    const src = carrySource('inbox', { title: 'Lunch', description: '' });
    const r = carryOver(src, 'event', TODAY);
    expect(r.values).toEqual({
      all_day: true,
      start_date: TODAY,
      end_date: TODAY,
      start_local: null,
      end_local: null,
      timezone: 'UTC',
    });
    expect(r.carried).toEqual([]);
  });

  it('ADR-038: an empty title becomes the first line, else "Untitled" (task, event); a document does not set title', () => {
    const src = carrySource('inbox', { title: '', description: '\n  Buy milk  \nand bread' });
    const task = carryOver(src, 'task', TODAY);
    expect(task.values.title).toBe('Buy milk');
    expect(task.carried).toEqual(['title']);

    const ev = carryOver(src, 'event', TODAY);
    expect(ev.values.title).toBe('Buy milk');
    expect(ev.carried).toEqual(['title']);

    const doc = carryOver(src, 'document', TODAY);
    expect(doc.values).not.toHaveProperty('title');

    const empty = carrySource('inbox', { title: '   ', description: '' });
    const emptyTask = carryOver(empty, 'task', TODAY);
    expect(emptyTask.values.title).toBe('Untitled');
    expect(emptyTask.carried).toEqual([]);

    const emptyEv = carryOver(empty, 'event', TODAY);
    expect(emptyEv.values.title).toBe('Untitled');
    expect(emptyEv.carried).toEqual([]);

    const emptyDoc = carryOver(empty, 'document', TODAY);
    expect(emptyDoc.values).not.toHaveProperty('title');
    expect(emptyDoc.values.content).toEqual([]);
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
