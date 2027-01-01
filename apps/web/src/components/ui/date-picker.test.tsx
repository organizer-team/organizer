import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WeekStart } from '../../lib/time.ts';
import { BottomSheet } from './bottom-sheet.tsx';
import {
  DatePicker,
  formatDateField,
  parseDateField,
  placePopover,
  quickDueDates,
  type DatePickerProps,
} from './date-picker.tsx';

function Harness({
  initial = '2030-01-16',
  onChange = () => {},
  ...props
}: Partial<DatePickerProps> & { initial?: string; onChange?: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <DatePicker
      aria-label="Due"
      value={value}
      onValueChange={(v) => {
        setValue(v);
        onChange(v);
      }}
      {...props}
    />
  );
}

const field = () => screen.getByRole('textbox', { name: 'Due' });
const openCalendar = () => userEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
const focusedDay = () => (document.activeElement as HTMLElement).getAttribute('data-day');

afterEach(() => vi.restoreAllMocks());

describe('date parsing', () => {
  it('reads the configured date format order, ISO and two-digit years; refuses impossible dates', () => {
    expect(parseDateField(formatDateField('2030-01-16'))).toBe('2030-01-16');
    expect(parseDateField('2030-1-16')).toBe('2030-01-16');
    expect(parseDateField('2030-02-30')).toBeNull();
    expect(parseDateField('0020-01-05')).toBeNull();
    expect(parseDateField('hello')).toBeNull();
    // default dateFormat is dmy: day, month, year
    expect(parseDateField('16.1.30', 'dmy')).toBe('2030-01-16');
    expect(parseDateField('1/16/30', 'mdy')).toBe('2030-01-16');
    expect(parseDateField('2030-01-16', 'iso')).toBe('2030-01-16');
  });
});

describe('locales with other digits or calendars (ar-EG, fa-IR)', () => {
  it.each(['ar-EG', 'fa-IR'])(
    '%s: the field shows Gregorian dates in Latin digits and reads them back',
    (locale) => {
      const Orig = Intl.DateTimeFormat;
      vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
        loc?: string | string[],
        opts?: Intl.DateTimeFormatOptions,
      ) {
        return new Orig(loc ?? locale, opts);
      } as unknown as typeof Intl.DateTimeFormat);
      // without numberingSystem the locale gives its own digits
      expect(new Orig(locale).format(new Date(2030, 0, 16))).not.toMatch(/[0-9]/);
      const shown = formatDateField('2030-01-16');
      expect(shown).toMatch(/^[0-9/.\-\s\u200e\u200f\u061c]+$/);
      expect(parseDateField(shown)).toBe('2030-01-16');
    },
  );

  it('a blur without an edit commits nothing', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.focus(field());
    fireEvent.blur(field());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('DatePicker', () => {
  it('a new value from outside does not overwrite text being typed', async () => {
    function Outside() {
      const [value, setValue] = useState('2030-01-16');
      return (
        <>
          <DatePicker aria-label="Due" value={value} onValueChange={setValue} />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setValue('2030-02-01')}
          >
            live
          </button>
        </>
      );
    }
    render(<Outside />);
    await userEvent.clear(field());
    await userEvent.type(field(), '3/3/2030');
    // a live update arrives while the field has the focus (the button does not take it)
    fireEvent.click(screen.getByRole('button', { name: 'live' }));
    expect(field()).toHaveValue('3/3/2030');
    expect(field()).toHaveFocus();
    fireEvent.blur(field());
    expect(field()).toHaveAttribute('data-value', '2030-03-03');
  });

  it('an outside value replaces text that was not edited', () => {
    const { rerender } = render(
      <DatePicker aria-label="Due" value="2030-01-16" onValueChange={() => {}} />,
    );
    fireEvent.focus(field());
    rerender(<DatePicker aria-label="Due" value="2030-02-01" onValueChange={() => {}} />);
    expect(field()).toHaveValue(formatDateField('2030-02-01'));
  });

  it('the popover is a labelled dialog; Tab out of it closes it and focus returns to the field', async () => {
    render(<Harness />);
    await openCalendar();
    const pop = screen.getByRole('dialog', { name: 'Choose Due' });
    expect(pop).toHaveAttribute('data-date-popover');
    // focus starts on the selected day (the last stop): Shift+Tab goes back inside
    expect(focusedDay()).toBe('2030-01-16');
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Previous month' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveFocus();
    await userEvent.tab();
    expect(focusedDay()).toBe('2030-01-16');
    expect(screen.getByRole('dialog', { name: 'Choose Due' })).toBeInTheDocument();
    // past the last stop: closed, focus back on the field
    await userEvent.tab();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field()).toHaveFocus();
    // before the first stop too
    await openCalendar();
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(field()).toHaveFocus();
  });

  it('the week start follows a change of the preference', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const qc = new QueryClient();
    qc.setQueryData(['me'], { preferences: { weekStart: 'monday' } });
    render(
      <QueryClientProvider client={qc}>
        <Harness mode="inline" />
      </QueryClientProvider>,
    );
    await openCalendar();
    const firstDay = () =>
      within(screen.getByRole('grid')).getAllByRole('row')[1]!.querySelector('[data-day]');
    expect(firstDay()).toHaveAttribute('data-weekday', '1');
    act(() => qc.setQueryData(['me'], { preferences: { weekStart: 'saturday' } }));
    expect(firstDay()).toHaveAttribute('data-weekday', '6');
  });

  it('shows the date in the locale format and is a text field, never a native date input', () => {
    render(<Harness />);
    expect(field()).toHaveValue(formatDateField('2030-01-16'));
    expect(field()).toHaveAttribute('type', 'text');
    expect(document.querySelector('input[type="date"]')).toBeNull();
  });

  it('typing commits on blur and on Enter, not on every key', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.clear(field());
    await userEvent.type(field(), '2/3/2030');
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(field());
    expect(onChange).toHaveBeenLastCalledWith('2030-03-02');
    await userEvent.clear(field());
    await userEvent.type(field(), '2030-04-05{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('2030-04-05');
    expect(field()).toHaveValue(formatDateField('2030-04-05'));
  });

  it('invalid input keeps the old value and shows an inline error', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} min="2030-01-01" />);
    await userEvent.clear(field());
    await userEvent.type(field(), '31/31/2030{Enter}');
    expect(onChange).not.toHaveBeenCalled();
    expect(field()).toHaveAttribute('data-value', '2030-01-16');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Not a date/);
    expect(field().getAttribute('aria-describedby')).toContain(alert.id);
    // out of range too
    await userEvent.clear(field());
    await userEvent.type(field(), '2020-01-01{Enter}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/or later/);
  });

  it('an empty text clears the date, unless it is required', async () => {
    const onChange = vi.fn();
    const { unmount } = render(<Harness onChange={onChange} />);
    await userEvent.clear(field());
    fireEvent.blur(field());
    expect(onChange).toHaveBeenLastCalledWith('');
    unmount();
    onChange.mockClear();
    render(<Harness onChange={onChange} clearable={false} />);
    await userEvent.clear(field());
    fireEvent.blur(field());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a date');
  });

  it('keyboard: arrows, PageUp/PageDown, Home/End, Enter picks, Esc closes', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} weekStart="monday" mode="inline" />);
    await openCalendar();
    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(focusedDay()).toBe('2030-01-16');
    await userEvent.keyboard('{ArrowRight}');
    expect(focusedDay()).toBe('2030-01-17');
    await userEvent.keyboard('{ArrowDown}');
    expect(focusedDay()).toBe('2030-01-24');
    await userEvent.keyboard('{ArrowUp}{ArrowLeft}');
    expect(focusedDay()).toBe('2030-01-16');
    await userEvent.keyboard('{PageDown}');
    expect(focusedDay()).toBe('2030-02-16');
    expect(screen.getByText('February 2030')).toBeInTheDocument();
    await userEvent.keyboard('{PageUp}{PageUp}');
    expect(focusedDay()).toBe('2029-12-16');
    await userEvent.keyboard('{PageDown}');
    // 16 Jan 2030 is a Wednesday: Home the Monday, End the Sunday
    await userEvent.keyboard('{Home}');
    expect(focusedDay()).toBe('2030-01-14');
    await userEvent.keyboard('{End}');
    expect(focusedDay()).toBe('2030-01-20');
    await userEvent.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('2030-01-20');
    expect(screen.queryByRole('grid')).toBeNull();
    expect(field()).toHaveFocus();
    await openCalendar();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('grid')).toBeNull();
    expect(field()).toHaveFocus();
  });

  it('labels the days for screen readers and marks today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2030, 0, 10, 12));
    render(<Harness mode="inline" />);
    await openCalendar();
    const today = screen.getByRole('button', { name: /Thursday, January 10, 2030, today/ });
    expect(today).toHaveAttribute('aria-current', 'date');
    const selected = screen.getByRole('button', { name: 'Wednesday, January 16, 2030' });
    expect(selected.closest('[role="gridcell"]')).toHaveAttribute('aria-selected', 'true');
    vi.useRealTimers();
  });

  it.each<[WeekStart, number]>([
    ['monday', 1],
    ['sunday', 0],
    ['saturday', 6],
  ])('the week starts on %s', async (weekStart, index) => {
    render(<Harness weekStart={weekStart} mode="inline" />);
    await openCalendar();
    const first = within(screen.getByRole('grid')).getAllByRole('row')[1]!;
    expect(first.querySelector('[data-day]')).toHaveAttribute('data-weekday', String(index));
  });

  it('the week start comes from the user preference when not given', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const qc = new QueryClient();
    qc.setQueryData(['me'], { preferences: { weekStart: 'sunday' } });
    render(
      <QueryClientProvider client={qc}>
        <Harness mode="inline" />
      </QueryClientProvider>,
    );
    await openCalendar();
    const first = within(screen.getByRole('grid')).getAllByRole('row')[1]!;
    expect(first.querySelector('[data-day]')).toHaveAttribute('data-weekday', '0');
  });

  it('inside a sheet the calendar opens as a floating popover (never inline); Esc and outside click close it, not the sheet', async () => {
    render(
      <BottomSheet open onOpenChange={() => {}} title="Sheet">
        <Harness />
      </BottomSheet>,
    );
    await openCalendar();
    const sheet = screen.getByRole('dialog', { name: 'Sheet' });
    expect(sheet.querySelector('[data-date-inline]')).toBeNull();
    const pop = document.querySelector('[data-date-popover]');
    expect(pop).not.toBeNull();
    expect(pop).toContainElement(screen.getByRole('grid'));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('grid')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Sheet' })).toBeInTheDocument();

    // Outside click also closes the floating popover
    await openCalendar();
    expect(document.querySelector('[data-date-popover]')).not.toBeNull();
    fireEvent.pointerDown(sheet);
    expect(document.querySelector('[data-date-popover]')).toBeNull();
  });

  it('a click on a day picks it', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} mode="inline" />);
    await openCalendar();
    await userEvent.click(screen.getByRole('button', { name: 'Friday, January 25, 2030' }));
    expect(onChange).toHaveBeenLastCalledWith('2030-01-25');
  });

  it('outside a sheet a popover: near the bottom of the window it flips above the field', async () => {
    const vh = window.innerHeight;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute('data-date-popover'))
        return { top: 0, left: 0, bottom: 320, right: 300, width: 300, height: 320 } as DOMRect;
      // the field's box, 40 px from the bottom
      return {
        top: vh - 80,
        bottom: vh - 40,
        left: 20,
        right: 220,
        width: 200,
        height: 40,
      } as DOMRect;
    });
    render(<Harness />);
    await openCalendar();
    const pop = document.querySelector<HTMLElement>('[data-date-popover]')!;
    expect(pop).not.toBeNull();
    expect(pop).toHaveAttribute('data-side', 'top');
    expect(parseFloat(pop.style.top)).toBe(vh - 80 - 4 - 320);
  });
});

describe('placePopover', () => {
  const size = { width: 300, height: 320 };
  it('under the field when it fits', () => {
    expect(placePopover({ top: 100, bottom: 140, left: 20 }, size, 1440, 900)).toEqual({
      top: 144,
      left: 20,
      side: 'bottom',
    });
  });
  it('above it near the bottom', () => {
    expect(placePopover({ top: 800, bottom: 840, left: 20 }, size, 1440, 900).side).toBe('top');
  });
  it('shifted left at the right edge, clamped when neither side fits', () => {
    const p = placePopover({ top: 200, bottom: 240, left: 300 }, size, 390, 400);
    expect(p.left).toBe(390 - 8 - 300);
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + 320).toBeLessThanOrEqual(400 - 8);
  });
});

describe('the placeholder under an overlay (2026-12-30)', () => {
  it('an empty field with an overlay shows only the overlay ("No date"), not the pattern', async () => {
    render(<Harness initial="" overlay={<span data-testid="over">No date</span>} />);
    expect(field()).not.toHaveAttribute('placeholder');
    expect(screen.getByTestId('over')).toHaveTextContent('No date');
    // focused, the overlay hides (peer-focus) and the pattern helps typing
    await userEvent.click(field());
    expect(field().getAttribute('placeholder')).toBeTruthy();
  });

  it('without an overlay the pattern stays the placeholder', () => {
    render(<Harness initial="" />);
    expect(field().getAttribute('placeholder')).toBeTruthy();
  });
});

describe('quickDueDates (2026-12-30)', () => {
  it('Today, Tomorrow and Next week: the next week-start day strictly after today', () => {
    // Wednesday 30 Dec 2026
    expect(quickDueDates('2026-12-30', 'monday')).toEqual([
      { label: 'Today', date: '2026-12-30' },
      { label: 'Tomorrow', date: '2026-12-31' },
      { label: 'Next week', date: '2027-01-04' },
    ]);
    expect(quickDueDates('2026-12-30', 'sunday')[2]!.date).toBe('2027-01-03');
    expect(quickDueDates('2026-12-30', 'saturday')[2]!.date).toBe('2027-01-02');
    // on the week-start day itself: a week later
    expect(quickDueDates('2027-01-04', 'monday')[2]!.date).toBe('2027-01-11');
  });
});
