import { Link } from 'react-router';
import { useResolveItem } from '../../api/task.ts';
import { Button } from '../ui/button.tsx';
import { OpenInTrash } from './OpenInTrash.tsx';

export type UnavailableNoun = 'project' | 'area' | 'folder';

/** The texts of a project, area or folder that cannot be shown (ON-05). */
export function unavailableTextOf(
  noun: UnavailableNoun,
  status: 'no_access' | 'trashed' | 'archived' | 'gone',
): string {
  if (status === 'archived') return `This ${noun} is archived`;
  if (status === 'no_access') return `You don’t have access to this ${noun}`;
  if (status === 'trashed') return `This ${noun} is in the trash`;
  return `This ${noun} no longer exists`;
}

/**
 * A project, area or folder answered 404: not found, no access or in the trash (from
 * `POST /api/items/resolve`), with "Open in trash" (editors and owners) and a way back; no Retry.
 */
export function ContainerUnavailable({
  id,
  noun,
  back,
  archiveTo,
}: {
  id: string;
  noun: UnavailableNoun;
  back: { to: string; label: string };
  /** The space's Archive (a folder's list answers 404 while it is archived). */
  archiveTo?: string;
}) {
  const resolve = useResolveItem(id, id !== '');
  if (resolve.isPending && id !== '')
    return (
      <p aria-busy="true" className="py-8 text-center text-muted">
        Loading…
      </p>
    );
  if (resolve.isError)
    return (
      <div className="flex flex-col items-center gap-4 py-12 text-center">
        <p className="text-lg text-ink">Couldn’t check this {noun}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="secondary" onClick={() => void resolve.refetch()}>
            Retry
          </Button>
          <Button asChild>
            <Link to={back.to}>{back.label}</Link>
          </Button>
        </div>
      </div>
    );
  const d = resolve.data;
  const s = d === 'no_access' || d === 'trashed' || (d === 'archived' && archiveTo) ? d : 'gone';
  return (
    <div className="flex flex-col items-center gap-4 py-12 text-center">
      <p className="text-lg text-ink">{unavailableTextOf(noun, s)}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {s === 'trashed' && <OpenInTrash id={id} />}
        {s === 'archived' && archiveTo && (
          <Button asChild variant="secondary">
            <Link to={archiveTo}>Open Archive</Link>
          </Button>
        )}
        <Button asChild>
          <Link to={back.to}>{back.label}</Link>
        </Button>
      </div>
    </div>
  );
}
