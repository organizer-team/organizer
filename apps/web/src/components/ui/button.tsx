import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils.ts';

/** shadcn/ui Button, themed through the token utilities. */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary font-semibold text-on-primary hover:opacity-90',
        destructive: 'bg-danger-bg text-danger hover:opacity-90',
        outline: 'border border-border-card bg-surface-raised text-ink hover:bg-surface',
        secondary:
          'border border-border-card bg-surface-raised text-ink hover:border-border-strong',
        ghost: 'text-ink hover:bg-plum-soft',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-10 px-4',
        sm: 'h-9 rounded-lg px-3 text-[13px]',
        lg: 'h-11 px-6',
        icon: 'size-9 rounded-lg',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export type ButtonProps = ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

/** A segmented switch (the View toggles of the mockups): the group and an option's classes. */
export const segmentedGroup = 'flex gap-0.5 rounded-[10px] bg-plum-soft p-[3px]';
export function segmentedItem(active: boolean): string {
  return cn(
    buttonVariants({ variant: 'ghost', size: 'sm' }),
    'h-8 hover:bg-surface-raised',
    active && 'bg-surface-raised shadow-sm',
  );
}

/** A filter pill (quick filters): outlined, rounded; pressed: primary tint. */
export function pillClass(pressed: boolean): string {
  return cn(
    'inline-flex h-[34px] items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
    pressed
      ? 'border-primary bg-primary-soft text-on-primary-soft'
      : 'border-border-card bg-surface-raised text-ink hover:border-border-strong',
  );
}
