import type { Theme } from '@blocknote/mantine';

/**
 * BlockNote's colours from the design tokens (CSS variables), so the editor follows Theme × Style
 * like every other screen (the tokens' contrast checks cover these pairs).
 */
export const editorTheme: Theme = {
  colors: {
    editor: { text: 'var(--color-ink)', background: 'var(--color-surface)' },
    menu: { text: 'var(--color-ink)', background: 'var(--color-surface-raised)' },
    tooltip: { text: 'var(--color-ink)', background: 'var(--color-surface-raised)' },
    hovered: { text: 'var(--color-ink)', background: 'var(--color-surface)' },
    selected: { text: 'var(--color-on-primary)', background: 'var(--color-primary)' },
    disabled: { text: 'var(--color-muted)', background: 'var(--color-surface)' },
    shadow: 'var(--color-border)',
    border: 'var(--color-border)',
    sideMenu: 'var(--color-muted)',
  },
  borderRadius: 6,
  fontFamily: 'var(--font-sans)',
};
