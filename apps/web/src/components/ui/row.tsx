// Whole-row tap (2026-12-29): a click anywhere on a list row opens its item, except on the row's
// controls. One real link (or button) stays the row's accessible target; its ::after is stretched
// over the row (the row is the positioned box), and every control sits above it. No element
// between the row and its target may be positioned (it would become the stretched box).

/** The row: the stretched target's box, with hover and focus styles for the whole row. */
export const rowTap =
  'relative transition-colors hover:bg-surface has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-focus-ring';

/** The row's one target (a link or a button): its ::after covers the whole row. */
export const rowTarget =
  "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none";

/**
 * A control inside a tappable row (checkbox, buttons, chips that are links, a drag handle). A
 * disabled control still catches the tap (Button has `disabled:pointer-events-none`, which would let
 * it through to the stretched link) and shows its `title`.
 */
export const rowControl = 'relative z-10 disabled:pointer-events-auto';
