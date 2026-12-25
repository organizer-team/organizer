/** Brand palette "Dusk sail". */
export const brand = {
  rose: '#C4567A',
  ivory: '#FFF5E6',
  cobalt: '#3550C0',
  lavender: '#ECE1F1',
  plumInk: '#2E1F3F',
} as const;

export const themes = ['light', 'dark'] as const;
export const styles = ['calm', 'vivid'] as const;
export type Theme = (typeof themes)[number];
export type Style = (typeof styles)[number];

export const colorTokenNames = [
  'surface',
  'surface-raised',
  'sidebar',
  'sidebar-ink',
  'sidebar-muted',
  'sidebar-active-bg',
  'sidebar-active-ink',
  'sidebar-focus-ring',
  'sidebar-success',
  'ink',
  'muted',
  'heading',
  'border',
  'border-strong',
  'primary',
  'on-primary',
  'accent',
  'danger',
  'danger-bg',
  'success',
  'focus-ring',
] as const;
export type ColorToken = (typeof colorTokenNames)[number];
export type ColorSet = Record<ColorToken, string>;

/**
 * Semantic colours per Style × Theme. `surface-raised` is the card colour; `heading` the page title
 * colour (the "heading accent" of Vivid); `border` is decorative (dividers), `border-strong` the
 * border of controls (3:1); `sidebar-focus-ring` the focus ring inside the sidebar.
 */
export const colors: Record<Style, Record<Theme, ColorSet>> = {
  calm: {
    light: {
      surface: '#FDFBF8',
      'surface-raised': '#FFFFFF',
      sidebar: '#F3ECF6',
      'sidebar-ink': '#2E1F3F',
      'sidebar-muted': '#635471',
      'sidebar-active-bg': '#FFFFFF',
      'sidebar-active-ink': '#3550C0',
      'sidebar-focus-ring': '#3550C0',
      'sidebar-success': '#2F7A4F',
      ink: '#2E1F3F',
      muted: '#6B5C7A',
      heading: '#2E1F3F',
      border: '#EEE6F0',
      'border-strong': '#8C7C9C',
      primary: '#3550C0',
      'on-primary': '#FFFFFF',
      accent: '#C4567A',
      danger: '#8E3459',
      'danger-bg': '#FBEAF0',
      success: '#2F7A4F',
      'focus-ring': '#3550C0',
    },
    dark: {
      surface: '#1C1526',
      'surface-raised': '#241B30',
      sidebar: '#211929',
      'sidebar-ink': '#E4D9EC',
      'sidebar-muted': '#B8A9C6',
      'sidebar-active-bg': '#2F2540',
      'sidebar-active-ink': '#A9B6F5',
      'sidebar-focus-ring': '#A9B6F5',
      'sidebar-success': '#7FD1A0',
      ink: '#F1E9F5',
      muted: '#B8A9C6',
      heading: '#F1E9F5',
      border: '#3A2E48',
      'border-strong': '#7A6A8C',
      primary: '#8EA0F0',
      'on-primary': '#14102A',
      accent: '#E98FAE',
      danger: '#F2A3BE',
      'danger-bg': '#3D2232',
      success: '#7FD1A0',
      'focus-ring': '#A9B6F5',
    },
  },
  vivid: {
    light: {
      surface: '#FFF5E6',
      'surface-raised': '#FFFFFF',
      sidebar: '#2E1F3F',
      'sidebar-ink': '#F1E9F5',
      'sidebar-muted': '#C9B8D6',
      'sidebar-active-bg': '#B85277',
      'sidebar-active-ink': '#FFFFFF',
      'sidebar-focus-ring': '#FFF5E6',
      'sidebar-success': '#6FCF97',
      ink: '#2E1F3F',
      muted: '#6B5C7A',
      heading: '#A8436A',
      border: '#EBDCCB',
      'border-strong': '#8C7C9C',
      primary: '#B04A6F',
      'on-primary': '#FFFFFF',
      accent: '#A8436A',
      danger: '#8E3459',
      'danger-bg': '#FBE1EA',
      success: '#2F7A4F',
      'focus-ring': '#3550C0',
    },
    dark: {
      surface: '#22131E',
      'surface-raised': '#2C1A27',
      sidebar: '#3A1E33',
      'sidebar-ink': '#FBEFF4',
      'sidebar-muted': '#D2B7C5',
      'sidebar-active-bg': '#B85277',
      'sidebar-active-ink': '#FFFFFF',
      'sidebar-focus-ring': '#FBEFF4',
      'sidebar-success': '#8FD9AE',
      ink: '#FBEFF4',
      muted: '#D2B7C5',
      heading: '#F0A0BC',
      border: '#45293A',
      'border-strong': '#8A6A7C',
      primary: '#E07FA0',
      'on-primary': '#2A0F1E',
      accent: '#F0A0BC',
      danger: '#FFB3C9',
      'danger-bg': '#4A2335',
      success: '#8FD9AE',
      'focus-ring': '#F0A0BC',
    },
  },
};

/**
 * Colours of co-editors' carets, selections and name labels in documents (`#RRGGBB`: the editor
 * needs hex), per Theme; a member gets one by a hash of the user id. Each passes 3:1 against
 * `surface` and `surface-raised` of both Styles, and 4.5:1 with white or black label text.
 */
export const collaboratorColors: Record<Theme, readonly string[]> = {
  light: ['#B42318', '#1D5FB8', '#2E7D32', '#9A5B00', '#7A3E9D', '#00796B'],
  dark: ['#FF8A80', '#8AB4F8', '#7DD3A0', '#F6B860', '#D3A6F2', '#5FD3C4'],
};
