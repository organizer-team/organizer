import { createContext, useContext } from 'react';

/**
 * The element floating parts (a Select's list) are portalled into: the content element of the
 * dialog or sheet they are in, so they stay inside its modal layer (its focus and outside-click
 * handling) and float over its scroll area; null outside any (then `document.body`).
 */
export const LayerContext = createContext<HTMLElement | null>(null);

export function useLayer(): HTMLElement | null {
  return useContext(LayerContext);
}
