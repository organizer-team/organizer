import { cn } from '../../lib/utils.ts';

export interface AvatarStackPerson {
  id: string;
  name: string;
  url?: string | null;
}

export interface AvatarStackProps {
  people: AvatarStackPerson[];
  max?: number;
  size?: 'sm' | 'md';
  label?: string;
  className?: string;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export function AvatarStack({ people, max = 3, size = 'sm', label, className }: AvatarStackProps) {
  if (people.length === 0) return null;
  const visible = people.slice(0, max);
  const overflow = people.length - visible.length;
  const sizeClass = size === 'sm' ? 'size-6 text-[10px]' : 'size-8 text-xs';

  return (
    <div
      role="group"
      aria-label={label ?? `${people.length} assignees`}
      className={cn('inline-flex items-center -space-x-1.5', className)}
    >
      {visible.map((person) => (
        <span
          key={person.id}
          title={person.name}
          className={cn(
            'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-surface-raised bg-primary-soft font-semibold text-on-primary-soft',
            sizeClass,
          )}
        >
          {person.url ? (
            <img src={person.url} alt={person.name} className="size-full object-cover" />
          ) : (
            <span aria-hidden="true">{initialsOf(person.name)}</span>
          )}
        </span>
      ))}
      {overflow > 0 && (
        <span
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded-full border-2 border-surface-raised bg-plum-soft font-medium text-on-plum-soft',
            sizeClass,
          )}
        >
          +{overflow}
        </span>
      )}
    </div>
  );
}
