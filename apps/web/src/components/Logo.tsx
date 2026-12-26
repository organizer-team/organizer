/**
 * The filing-cabinet logo: four ivory drawers (2×2) with cobalt handles on a rose rounded square.
 * The only hand-drawn SVG in the app; colours come from the brand CSS variables.
 */
export function Logo({ size = 28 }: { size?: number }) {
  const drawers = [
    [6, 6],
    [17, 6],
    [6, 17],
    [17, 17],
  ] as const;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--brand-rose)" />
      {drawers.map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <rect x={x} y={y} width="9" height="9" rx="1.5" fill="var(--brand-ivory)" />
          <rect
            x={x + 2.5}
            y={y + 3.75}
            width="4"
            height="1.5"
            rx="0.75"
            fill="var(--brand-cobalt)"
          />
        </g>
      ))}
    </svg>
  );
}

/** Logo and the lowercase wordmark "organizer" (Brygada 1918). */
export function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <Logo />
      <span className="font-heading text-[21px] font-semibold text-sidebar-ink">organizer</span>
    </span>
  );
}
