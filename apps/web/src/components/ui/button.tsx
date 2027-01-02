import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils.ts';

/**
 * The one Button (shadcn/ui, themed through the token utilities). Variants: `primary` (filled),
 * `secondary` (outline: the header actions, toolbars), `ghost`, `danger`, and `link` (inline text).
 * Sizes: `md` 40 px (default, header actions and dialogs), `sm` 32 px (rows, toolbars), `icon`
 * a 32 px square, `icon-md` a 40 px square, `chip` 28 px (with the `chip` variant), `inline` text
 * inside a line. One radius (10 px), 14 px text (13 px at `sm`), the
 * `focus-ring` outline.
 */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary font-semibold text-on-primary hover:opacity-90',
        secondary:
          'border border-border-card bg-surface-raised text-ink hover:border-border-strong',
        ghost: 'text-ink hover:bg-plum-soft',
        danger: 'bg-danger-bg text-danger hover:opacity-90',
        link: 'text-primary underline underline-offset-4',
        /** A dashed "+ Link" chip at the left edge of a field column. */
        chip: 'rounded-full border border-dashed border-border-strong font-normal text-primary hover:bg-surface',
      },
      size: {
        md: 'h-10 px-4',
        sm: 'h-8 px-3 text-[13px]',
        icon: 'size-8',
        'icon-md': 'size-10',
        /** A 28 px chip (the dashed "+ Link"). */
        chip: 'h-7 px-2.5 text-xs',
        /** No box of its own: text buttons inside a line (a toast action, a heading link). */
        inline: 'h-auto px-0',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      data-variant={variant === null ? 'none' : (variant ?? 'primary')}
      data-size={size === null ? 'none' : (size ?? 'md')}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export type IconButtonProps = Omit<ButtonProps, 'size'> & {
  'aria-label': string;
  size?: 'icon' | 'icon-md';
};

export function IconButton({
  variant = 'ghost',
  size = 'icon',
  type = 'button',
  ...props
}: IconButtonProps) {
  return <Button variant={variant} size={size} type={type} {...props} />;
}

/**
 * A page-header action (Open Calendar, Select, New project, …): always the secondary (outline)
 * Button at md (40 px), an icon on the left where the mockup has one; marked `data-header-action`.
 * The header puts them at the right end of the title row; secondary actions first, creation last.
 */
export function HeaderAction({
  className,
  icon = false,
  ...props
}: Omit<ButtonProps, 'variant' | 'size'> & {
  /** An icon-only action (the "…" menu): a 40 px square. */
  icon?: boolean;
}) {
  return (
    <Button
      variant="secondary"
      size={icon ? 'icon-md' : 'md'}
      data-header-action=""
      className={className}
      {...props}
    />
  );
}
/** A segmented switch (the View toggles of the mockups): the group and an option's classes. */
export const segmentedGroup = 'flex gap-0.5 rounded-[10px] bg-plum-soft p-[3px]';
export function segmentedItem(active: boolean): string {
  return cn(
    buttonVariants({ variant: 'ghost', size: 'sm' }),
    'hover:bg-surface-raised',
    active && 'bg-surface-raised shadow-sm',
  );
}

/** A filter pill (quick filters): outlined, rounded; pressed: primary tint. */
export function pillClass(pressed: boolean): string {
  return cn(
    'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
    pressed
      ? 'border-primary bg-primary-soft text-on-primary-soft'
      : 'border-border-card bg-surface-raised text-ink hover:border-border-strong',
  );
}
