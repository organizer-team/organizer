import { Link } from 'react-router';
import { useResolvedSpace } from '../../api/task.ts';
import { useCanEdit } from '../../lib/role.ts';
import { Button } from '../ui/button.tsx';

/**
 * ON-05 c3: "Open in trash" under "This item is in the trash" for editors and owners of the item's
 * space (the space comes from `POST /api/items/resolve`); nothing for viewers.
 */
export function OpenInTrash({ id }: { id: string }) {
  const space = useResolvedSpace(id, true);
  const spaceId = space.data ?? '';
  const canEdit = useCanEdit(spaceId);
  if (!spaceId || !canEdit) return null;
  return (
    <Button asChild variant="secondary">
      <Link to={`/s/${spaceId}/trash`}>Open in trash</Link>
    </Button>
  );
}
