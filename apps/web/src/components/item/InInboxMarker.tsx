import { Inbox } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { inboxPanelPath } from '../../lib/item-paths.ts';
import { cn } from '../../lib/utils.ts';

// "In Inbox" (decision 1, P13Markers, capture-classify.md 3): a configured, unsent item (home inbox,
// kind task, event or document) listed outside the Inbox (Tasks, Agenda, Calendar, project and area
// pages) carries this one small pill; it opens the item's panel in the Inbox.

/** Configured and unsent: listed with its kind but still in the Inbox. */
export const isUnsent = (i: { home?: string | null; type?: string }) =>
  i.home === 'inbox' && i.type !== 'inbox';

export function InInboxMarker({
  spaceId,
  id,
  title,
  compact = false,
  className,
}: {
  /** Default: the route's space. */
  spaceId?: string;
  /** The smaller pill of a Calendar chip (no icon), laid over the chip's corner. */
  compact?: boolean;
  className?: string;
  id: string;
  /** The item's shown title (the link's accessible name: "Open … in the Inbox"). */
  title: string;
}) {
  const params = useParams();
  return (
    <Link
      to={inboxPanelPath(spaceId ?? params.spaceId ?? '', id)}
      state={{ panel: true }}
      data-in-inbox={id}
      aria-label={`In Inbox: open ${title} in the Inbox`}
      title="Not filed yet: opens it in the Inbox"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full bg-attention font-medium whitespace-nowrap text-attention-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring',
        compact ? 'h-4 px-1.5 text-[10px]' : 'h-5 px-2 text-[11px]',
        className,
      )}
    >
      {!compact && <Inbox aria-hidden="true" className="size-3" />}
      In Inbox
    </Link>
  );
}
