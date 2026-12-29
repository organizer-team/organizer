/** An open Radix menu, dialog or sheet is modal: axe reports the page behind it. */
export const modalA11y = {
  a11y: {
    config: {
      rules: [
        { id: 'region', enabled: false },
        { id: 'aria-hidden-focus', enabled: false },
      ],
    },
  },
};
