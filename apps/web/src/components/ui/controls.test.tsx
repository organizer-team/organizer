import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button, HeaderAction } from './button.tsx';
import {
  Checkbox,
  FieldButton,
  Radio,
  SearchInput,
  TextArea,
  TextInput,
  TimeInput,
  TitleArea,
} from './field.tsx';
import { readFileSync } from 'node:fs';
import { DatePicker } from './date-picker.tsx';
import { FieldRow } from './field-row.tsx';
import { Modal } from './dialog.tsx';
import { Select } from './select.tsx';

describe('form controls', () => {
  it('every field has the one spec: 40 px, 11 px padding inside a 1 px border, 14 px text', () => {
    render(
      <>
        <TextInput aria-label="text" />
        <DatePicker aria-label="date" value="" onValueChange={() => {}} />
        <TimeInput aria-label="time" />
        <FieldButton>pick</FieldButton>
      </>,
    );
    for (const el of [
      screen.getByLabelText('text'),
      screen.getByLabelText('date'),
      screen.getByLabelText('time'),
      screen.getByRole('button', { name: 'pick' }),
    ]) {
      expect(el).toHaveClass('h-10', 'px-[11px]', 'border', 'border-border-strong', 'text-sm');
      expect(el).toHaveClass('rounded-lg', 'focus-visible:outline-focus-ring');
    }
    // no native date input: the app's date picker is a text field (2026-12-30)
    expect(screen.getByLabelText('date')).toHaveAttribute('type', 'text');
    expect(document.querySelector('input[type="date"], input[type="datetime-local"]')).toBeNull();
  });

  it('compact is 36 px; an icon moves the text past it', () => {
    render(
      <>
        <TextInput aria-label="c" compact />
        <TextInput aria-label="i" icon={<Search />} />
        <SearchInput aria-label="s" />
      </>,
    );
    expect(screen.getByLabelText('c')).toHaveClass('h-9');
    expect(screen.getByLabelText('i')).toHaveClass('pl-[35px]');
    expect(screen.getByRole('searchbox', { name: 's' })).toHaveClass('pl-[35px]');
  });

  it('inline keeps the padding and a transparent border; invalid marks aria-invalid', () => {
    render(
      <>
        <TextInput aria-label="title" variant="inline" />
        <TextArea aria-label="desc" invalid />
      </>,
    );
    expect(screen.getByLabelText('title')).toHaveClass('px-[11px]', 'border-transparent');
    const desc = screen.getByLabelText('desc');
    expect(desc).toHaveAttribute('aria-invalid', 'true');
    expect(desc).toHaveAttribute('rows', '3');
    expect(desc).toHaveClass('p-[11px]');
  });

  it('Checkbox and Radio are native and labelled', async () => {
    const onChange = vi.fn();
    render(
      <>
        <label>
          <Checkbox onChange={onChange} /> All day
        </label>
        <label>
          <Radio name="r" /> One
        </label>
      </>,
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'All day' }));
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'One' })).toBeInTheDocument();
  });
});

function Pick({ onChange }: { onChange?: (v: string) => void }) {
  const [v, setV] = useState('b');
  return (
    <>
      <label htmlFor="pick">Status</label>
      <Select
        id="pick"
        value={v}
        onValueChange={(x) => {
          setV(x);
          onChange?.(x);
        }}
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
          { value: 'c', label: 'Gamma' },
        ]}
      />
    </>
  );
}

describe('Select', () => {
  it('is a labelled combobox that opens a listbox and chooses by click', async () => {
    const onChange = vi.fn();
    render(<Pick onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Status' });
    expect(box).toHaveTextContent('Beta');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(box);
    expect(box).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('option', { name: 'Beta' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('option', { name: 'Gamma' }));
    expect(onChange).toHaveBeenCalledWith('c');
    expect(box).toHaveTextContent('Gamma');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(box).toHaveFocus();
  });

  it('works from the keyboard: arrows, Home/End, Enter, Escape, a letter', async () => {
    const onChange = vi.fn();
    render(<Pick onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Status' });
    box.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    expect(box.getAttribute('aria-activedescendant')).toMatch(/-1$/);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('c');
    await userEvent.keyboard('{Enter}{Home}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('a');
    await userEvent.keyboard('{Enter}g{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(onChange).toHaveBeenCalledTimes(2);
    await userEvent.keyboard(' {End} ');
    expect(onChange).toHaveBeenLastCalledWith('c');
  });

  it('Escape does not reach the sheet around it', async () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={(e) => e.key === 'Escape' && outer()}>
        <Pick />
      </div>,
    );
    const box = screen.getByRole('combobox', { name: 'Status' });
    box.focus();
    await userEvent.keyboard('{ArrowDown}{Escape}');
    expect(outer).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(outer).toHaveBeenCalled();
  });
});

describe('Select in context', () => {
  it('Escape in an open Select inside a Modal closes only the list', async () => {
    const onOpenChange = vi.fn();
    render(
      <Modal open onOpenChange={onOpenChange} title="Link project">
        <Pick />
      </Modal>,
    );
    const box = screen.getByRole('combobox', { name: 'Status' });
    await userEvent.click(box);
    expect(box).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Link project' })).toBeInTheDocument();
    // a second Escape (list closed) closes the dialog as usual
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('inside a <label>, choosing an option closes the list', async () => {
    const onChange = vi.fn();
    render(
      <label>
        Role
        <Select
          value="a"
          onValueChange={onChange}
          options={[
            { value: 'a', label: 'Editor' },
            { value: 'b', label: 'Viewer' },
          ]}
        />
      </label>,
    );
    const box = screen.getByRole('combobox', { name: /Role/ });
    await userEvent.click(box);
    await userEvent.click(screen.getByRole('option', { name: 'Viewer' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('closed: a letter chooses the next matching option; the list is named by labelId', async () => {
    const onChange = vi.fn();
    render(
      <>
        <label id="l" htmlFor="s">
          Status
        </label>
        <Select
          id="s"
          labelId="l"
          value="a"
          onValueChange={onChange}
          options={[
            { value: 'a', label: 'Alpha' },
            { value: 'g', label: 'Gamma' },
          ]}
        />
      </>,
    );
    const box = screen.getByRole('combobox', { name: 'Status' });
    box.focus();
    await userEvent.keyboard('g');
    expect(onChange).toHaveBeenCalledWith('g');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('listbox', { hidden: true })).toHaveAttribute('aria-labelledby', 'l');
  });
});

describe('Select: Escape and the label', () => {
  it('an Escape not meant for the list reaches other handlers', async () => {
    const onKey = vi.fn();
    render(
      <div onKeyDown={(e) => e.key === 'Escape' && onKey()}>
        <Pick />
        <button type="button">Other</button>
      </div>,
    );
    const box = screen.getByRole('combobox', { name: 'Status' });
    await userEvent.click(box);
    // the list is open but the focus moved elsewhere
    screen.getByRole('button', { name: 'Other' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(onKey).toHaveBeenCalled();
  });

  it('a click on the field label while the list is open closes it', async () => {
    render(<Pick />);
    const box = screen.getByRole('combobox', { name: 'Status' });
    await userEvent.click(box);
    expect(box).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByText('Status'));
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('inside a Modal the list is portalled into the dialog', async () => {
    render(
      <Modal open title="Pick">
        <Pick />
      </Modal>,
    );
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    expect(screen.getByRole('dialog')).toContainElement(screen.getByRole('listbox'));
  });
});

describe('FieldRow, Button, HeaderAction', () => {
  it('FieldRow: a 112 px label column labelling its control', () => {
    render(
      <FieldRow label="Due" htmlFor="due">
        <DatePicker id="due" value="" onValueChange={() => {}} />
      </FieldRow>,
    );
    const row = screen.getByLabelText('Due').closest('[data-field-row]');
    expect(row).toHaveClass('grid-cols-[112px_minmax(0,1fr)]', 'min-h-10');
    // below 600 px the label goes above the field: one column
    expect(row).toHaveClass('max-[600px]:grid-cols-1', 'max-[600px]:gap-y-1');
  });

  it('Button: variants and sizes; HeaderAction is always secondary md', () => {
    render(
      <>
        <Button>Save</Button>
        <Button variant="danger" size="sm">
          Delete
        </Button>
        <HeaderAction>Select</HeaderAction>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toHaveClass('h-10', 'bg-primary');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('h-8', 'text-danger');
    const action = screen.getByRole('button', { name: 'Select' });
    expect(action).toHaveAttribute('data-header-action');
    expect(action).toHaveAttribute('data-variant', 'secondary');
    expect(action).toHaveClass('h-10', 'border-border-card');
  });
});

describe('TitleArea (item titles, 2026-12-29)', () => {
  function Title({ onSave }: { onSave: (t: string) => void }) {
    const [v, setV] = useState('Short');
    return (
      <TitleArea
        aria-label="Title"
        value={v}
        onValue={setV}
        onBlur={() => onSave(v)}
        variant="inline"
      />
    );
  }

  it('grows with its content: one row, field-sizing, no inner scroll', () => {
    render(<Title onSave={() => undefined} />);
    const box = screen.getByLabelText('Title');
    expect(box.tagName).toBe('TEXTAREA');
    expect(box).toHaveAttribute('rows', '1');
    expect(box).toHaveClass('field-sizing-content', 'overflow-hidden', 'resize-none');
  });

  it('without field-sizing support the height is scrollHeight plus the borders', () => {
    vi.stubGlobal('CSS', { supports: () => false });
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(96);
    // 2 px of borders: the outer height adds them (offsetHeight - clientHeight)
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44);
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(42);
    try {
      render(<Title onSave={() => undefined} />);
      expect(screen.getByLabelText('Title').style.height).toBe('98px');
    } finally {
      scroll.mockRestore();
      offset.mockRestore();
      client.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('Enter saves and leaves; pasted line breaks become spaces', async () => {
    const onSave = vi.fn();
    render(<Title onSave={onSave} />);
    const box = screen.getByLabelText('Title');
    await userEvent.click(box);
    await userEvent.clear(box);
    await userEvent.paste('Line one\nline two\r\nthree');
    expect(box).toHaveValue('Line one line two three');
    await userEvent.keyboard('{Enter}');
    expect(box).not.toHaveFocus();
    expect(onSave).toHaveBeenCalledWith('Line one line two three');
  });
});

describe('dialog and item panel fields (styles.css, [data-panel-fields] & [data-sheet-content])', () => {
  const styles = readFileSync('src/styles.css', 'utf8');
  const rule = (selector: string) => {
    const at = styles.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return styles.slice(at, styles.indexOf('}', at));
  };

  it('no border, fill, box-shadow, or outline at rest', () => {
    const rest = rule(
      "[data-panel-fields] [data-control='field']:not([data-popover] *),\n[data-sheet-content] [data-control='field']:not([data-popover] *)",
    );
    expect(rest).toContain('border-color: transparent');
    expect(rest).toContain('background-color: transparent');
    expect(rest).toContain('box-shadow: none');
    expect(rest).toContain('outline: none');
    const pad = rule("[data-panel-fields] [data-control='field']:not([data-popover] *)");
    expect(pad).toContain('padding-left: 0');
  });

  it('every bare-field rule leaves a popover (the repeat editor) alone', () => {
    const blocks = styles.match(/\[(data-panel-fields|data-sheet-content)\][\s\S]*?\{/g) ?? [];
    const fieldBlocks = blocks.filter((b) => !b.includes('[data-state='));
    expect(fieldBlocks.length).toBeGreaterThanOrEqual(4);
    for (const block of fieldBlocks) expect(block, block).toContain(':not([data-popover] *)');
  });

  it('stays seamless (no border, fill, box-shadow, or outline) on hover and focus', () => {
    const normalized = styles.replace(/\s+/g, ' ');
    expect(normalized).toContain(
      "[data-panel-fields] [data-control='field']:not([data-popover] *):is( :hover, :focus, :focus-visible, [aria-expanded='true'] ), [data-sheet-content] [data-control='field']:not([data-popover] *):is( :hover, :focus, :focus-visible, [aria-expanded='true'] ) { border-color: transparent; background-color: transparent; box-shadow: none; outline: none; }",
    );
  });
});
