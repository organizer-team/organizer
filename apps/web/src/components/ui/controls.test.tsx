import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button, HeaderAction } from './button.tsx';
import {
  Checkbox,
  DateInput,
  DateTimeInput,
  FieldButton,
  Radio,
  SearchInput,
  TextArea,
  TextInput,
  TimeInput,
} from './field.tsx';
import { FieldRow } from './field-row.tsx';
import { Modal } from './dialog.tsx';
import { Select } from './select.tsx';

describe('form controls', () => {
  it('every field has the one spec: 40 px, 11 px padding inside a 1 px border, 14 px text', () => {
    render(
      <>
        <TextInput aria-label="text" />
        <DateInput aria-label="date" />
        <TimeInput aria-label="time" />
        <DateTimeInput aria-label="datetime" />
        <FieldButton>pick</FieldButton>
      </>,
    );
    for (const el of [
      screen.getByLabelText('text'),
      screen.getByLabelText('date'),
      screen.getByLabelText('time'),
      screen.getByLabelText('datetime'),
      screen.getByRole('button', { name: 'pick' }),
    ]) {
      expect(el).toHaveClass('h-10', 'px-[11px]', 'border', 'border-border-strong', 'text-sm');
      expect(el).toHaveClass('rounded-lg', 'focus-visible:outline-focus-ring');
    }
    expect(screen.getByLabelText('date')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('datetime')).toHaveAttribute('type', 'datetime-local');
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
        <DateInput id="due" />
      </FieldRow>,
    );
    const row = screen.getByLabelText('Due').closest('[data-field-row]');
    expect(row).toHaveClass('grid-cols-[112px_minmax(0,1fr)]', 'min-h-10');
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
