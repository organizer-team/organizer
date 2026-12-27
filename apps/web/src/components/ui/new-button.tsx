import { Plus } from 'lucide-react';
import { VIEWER_HINT } from '../../lib/role.ts';
import { Button } from './button.tsx';
import { Tooltip } from './tooltip.tsx';

/** "+ New …"; for a viewer disabled with a tooltip (decision 55). */
export function NewButton({
  label,
  canEdit,
  onClick,
}: {
  label: string;
  canEdit: boolean;
  onClick: () => void;
}) {
  if (canEdit)
    return (
      <Button onClick={onClick}>
        <Plus aria-hidden="true" />
        {label}
      </Button>
    );
  return (
    <Tooltip label={VIEWER_HINT}>
      <Button
        aria-disabled="true"
        className="cursor-not-allowed opacity-50"
        onClick={(e) => e.preventDefault()}
      >
        <Plus aria-hidden="true" />
        {label}
      </Button>
    </Tooltip>
  );
}
