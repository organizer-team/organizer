import { styles, themes } from '@organizer/tokens';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Repeat, User } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { HeaderAction, Button } from '../components/ui/button.tsx';
import {
  Checkbox,
  FieldButton,
  Radio,
  SearchInput,
  TextArea,
  TextInput,
  TimeInput,
} from '../components/ui/field.tsx';
import { DatePicker } from '../components/ui/date-picker.tsx';
import { FieldRow } from '../components/ui/field-row.tsx';
import { Select } from '../components/ui/select.tsx';

const meta: Meta = { title: 'UI/Form controls', parameters: { layout: 'padded' } };
export default meta;

/** A date picker holding its own value (stories only). */
function DemoDate(props: { id?: string; 'aria-label'?: string; showIcon?: boolean }) {
  const [value, setValue] = useState('2030-01-02');
  return <DatePicker {...props} value={value} onValueChange={setValue} />;
}

/** The focus look, drawn without the focus (so every panel shows it at once). */
const focusLook = 'outline-2 outline-offset-2 outline-focus-ring';

/** Each of the four Theme × Style combinations in its own panel. */
function Combos({ children }: { children: (key: string) => ReactNode }) {
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      {styles.flatMap((style) =>
        themes.map((theme) => (
          <section
            key={`${style}-${theme}`}
            data-theme={theme}
            data-style={style}
            aria-label={`${style} ${theme}`}
            className="rounded-lg border border-border bg-surface p-4 text-ink"
          >
            <h2 className="mb-3 font-heading text-xl font-semibold text-heading capitalize">
              {style} · {theme}
            </h2>
            {children(`${style}-${theme}`)}
          </section>
        )),
      )}
    </div>
  );
}

const statuses = [
  { value: 'todo', label: 'To do' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'done', label: 'Done' },
] as const;

function Controls() {
  const id = useId();
  const [status, setStatus] = useState<string>('todo');
  const states: [string, ReactNode][] = [
    ['Empty', <TextInput key="e" aria-label="Empty" placeholder="Placeholder" />],
    ['Filled', <TextInput key="f" aria-label="Filled" defaultValue="Buy milk" />],
    [
      'Focus',
      <TextInput key="fo" aria-label="Focus" defaultValue="Focused" className={focusLook} />,
    ],
    [
      'Error',
      <TextInput
        key="er"
        aria-label="Error"
        defaultValue="Too long"
        invalid
        aria-describedby={`${id}-err`}
      />,
    ],
    ['Disabled', <TextInput key="d" aria-label="Disabled" defaultValue="Disabled" disabled />],
    ['Read only', <TextInput key="r" aria-label="Read only" defaultValue="Read only" readOnly />],
    ['With icon', <SearchInput key="s" aria-label="With icon" placeholder="Search" />],
    ['Compact', <TextInput key="c" aria-label="Compact" compact placeholder="Toolbar field" />],
    [
      'Inline title',
      <TextInput
        key="i"
        aria-label="Inline title"
        variant="inline"
        defaultValue="Inline title"
        className="text-xl font-semibold"
      />,
    ],
    ['Text area', <TextArea key="t" aria-label="Text area" placeholder="Add a description" />],
    [
      'Text area, filled',
      <TextArea
        key="tf"
        aria-label="Text area, filled"
        defaultValue={'Line one\nLine two\nLine three'}
      />,
    ],
    ['Date', <DemoDate key="da" aria-label="Date" />],
    ['Date, icon', <DemoDate key="di" aria-label="Date, icon" showIcon />],
    ['Time', <TimeInput key="ti" aria-label="Time" defaultValue="09:30" />],
    [
      'Select',
      <Select
        key="se"
        aria-label="Select"
        value={status}
        onValueChange={setStatus}
        options={statuses}
      />,
    ],
    [
      'Select, disabled',
      <Select
        key="sd"
        aria-label="Select, disabled"
        value="done"
        disabled
        onValueChange={() => {}}
        options={statuses}
      />,
    ],
    [
      'Field button',
      <FieldButton key="fb" icon={<Repeat />}>
        Every week
      </FieldButton>,
    ],
    [
      'Field button, empty',
      <FieldButton key="fe" placeholder>
        Does not repeat
      </FieldButton>,
    ],
  ];
  return (
    <div className="flex flex-col gap-3">
      {states.map(([label, control]) => (
        <div key={label} className="grid grid-cols-[140px_minmax(0,320px)] items-center gap-3">
          <span className="text-xs font-medium text-muted">{label}</span>
          {control}
        </div>
      ))}
      <p id={`${id}-err`} className="text-xs text-danger">
        Error text under a field.
      </p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox defaultChecked /> Checked
        </label>
        <label className="flex items-center gap-2">
          <Checkbox /> Unchecked
        </label>
        <label className="flex items-center gap-2">
          <Radio name={`${id}-r`} defaultChecked /> One
        </label>
        <label className="flex items-center gap-2">
          <Radio name={`${id}-r`} /> Two
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button>Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="danger">Danger</Button>
        <Button size="sm" variant="secondary">
          Small
        </Button>
        <HeaderAction>Header action</HeaderAction>
      </div>
    </div>
  );
}

/** Every control in every state, in all four Theme × Style combinations. */
export const FormControls: StoryObj = { render: () => <Combos>{() => <Controls />}</Combos> };

function Rows() {
  const id = useId();
  const [status, setStatus] = useState<string>('in_progress');
  return (
    <div className="flex max-w-[480px] flex-col gap-3">
      <TextArea
        variant="inline"
        rows={1}
        aria-label="Title"
        defaultValue="Renew the passport"
        className="text-2xl leading-tight font-semibold"
      />
      <FieldRow label="Status" htmlFor={`${id}-s`}>
        <Select id={`${id}-s`} value={status} onValueChange={setStatus} options={statuses} />
      </FieldRow>
      <FieldRow label="Due" htmlFor={`${id}-d`}>
        <DemoDate id={`${id}-d`} />
      </FieldRow>
      <FieldRow label="Assignee">
        <FieldButton icon={<User />}>Sam Lee</FieldButton>
      </FieldRow>
      <FieldRow label="Repeat">
        <FieldButton icon={<Repeat />}>Every week on Monday</FieldButton>
      </FieldRow>
      <FieldRow label="Location" htmlFor={`${id}-l`}>
        <TextInput id={`${id}-l`} placeholder="Add a location" />
      </FieldRow>
      <FieldRow label="Linked to">
        <Button variant="chip" size="chip" type="button">
          + Link
        </Button>
      </FieldRow>
      <label htmlFor={`${id}-desc`} className="text-xs font-medium text-muted">
        Description
      </label>
      <TextArea id={`${id}-desc`} placeholder="Add a description" />
    </div>
  );
}

/** The field rows of a sheet: one label column, every control at the same left edge. */
export const FieldRows: StoryObj = { render: () => <Combos>{() => <Rows />}</Combos> };
