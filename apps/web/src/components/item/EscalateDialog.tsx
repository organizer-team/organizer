import { firstLineOf } from '@organizer/shared';
import { useId, useState } from 'react';
import type { EscalateInput } from '../../api/items.ts';
import { itemsOf, useAreasList } from '../../api/para.ts';
import { titleOf, type ItemRef } from '../../api/storage.ts';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';
import { DateInput, TextArea, TextInput } from '../ui/field.tsx';
import { MultiPicker } from '../ui/multi-picker.tsx';

// Create project / area from this (P13Escalate, P13EscalateOverflow, CC-08, decision 5): Title (the
// item's title), Description, and for a project Deadline and Areas (the multi-select picker). The
// dialog never exceeds the window: the title and the buttons stay, the body scrolls.

export function EscalateDialog({
  open,
  spaceId,
  to,
  item,
  pending,
  onClose,
  onSubmit,
}: {
  open: boolean;
  spaceId: string;
  to: 'project' | 'area';
  /** An untitled inbox entry's form starts with its first line (`text` or a list's `firstLine`). */
  item: Pick<ItemRef, 'type' | 'title'> & { text?: string; firstLine?: string };
  pending?: boolean;
  onClose: () => void;
  onSubmit: (v: Omit<EscalateInput, 'to'>) => void;
}) {
  const ids = { title: useId(), description: useId(), deadline: useId() };
  const shown = titleOf(item.title, item.type);
  const [title, setTitle] = useState(
    (item.title.trim() === '' ? firstLineOf(item.text ?? item.firstLine ?? '') : item.title).slice(
      0,
      200,
    ),
  );
  const [description, setDescription] = useState('');
  const [deadline, setDeadline] = useState('');
  const [areaIds, setAreaIds] = useState<string[]>([]);
  const project = to === 'project';
  const areas = useAreasList(spaceId, { sort: 'title', order: 'asc' }, open && project);
  const options = itemsOf(areas.data).map((a) => ({ id: a.id, title: a.title }));
  const valid = title.trim().length > 0;
  const submit = () => {
    if (!valid || pending) return;
    onSubmit({
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(project && deadline ? { deadline } : {}),
      ...(project && areaIds.length > 0 ? { areaIds } : {}),
    });
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={project ? 'Create project from this' : 'Create area from this'}
      description={
        item.type === 'inbox'
          ? `“${shown}” becomes a document and is linked to the new ${to}.`
          : `“${shown}” stays where it is and is linked to the new ${to}.`
      }
      className="max-h-[calc(100dvh-2rem)] max-w-lg"
    >
      <form
        className="flex min-h-0 flex-1 flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div
          data-dialog-body
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1"
        >
          <label htmlFor={ids.title} className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Title</span>
            <TextInput
              id={ids.title}
              value={title}
              maxLength={200}
              required
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label htmlFor={ids.description} className="flex flex-col gap-1 text-sm">
            <span className="font-medium">
              Description <span className="font-normal text-muted">· optional</span>
            </span>
            <TextArea
              id={ids.description}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          {project && (
            <>
              <label htmlFor={ids.deadline} className="flex flex-col gap-1 text-sm">
                <span className="font-medium">
                  Deadline <span className="font-normal text-muted">· optional</span>
                </span>
                <DateInput
                  id={ids.deadline}
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                />
              </label>
              <div className="flex flex-col gap-1 text-sm">
                <span className="font-medium" aria-hidden="true">
                  Areas{' '}
                  <span className="font-normal text-muted">
                    · optional, several
                    {areaIds.length > 0 && ` · ${areaIds.length} selected`}
                  </span>
                </span>
                <MultiPicker
                  label="Areas"
                  placeholder="Search areas"
                  options={options}
                  selected={areaIds}
                  loading={areas.isPending}
                  empty="No areas"
                  onToggle={(id, on) =>
                    setAreaIds((old) => (on ? [...old, id] : old.filter((x) => x !== id)))
                  }
                />
              </div>
            </>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid || pending}>
            {project ? 'Create project' : 'Create area'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
