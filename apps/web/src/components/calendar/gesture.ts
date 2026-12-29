// The Calendar's pointer gesture (touch model, 2026-12-29): a pure state machine, no DOM and no clock.
// Mouse and pen start a drag at once (as before). Touch: a press waits for the long-press timer;
// moving more than SLOP_PX before it fires hands the gesture to the browser (native scroll); the timer
// lifts (an event) or starts a draft (empty time); then moves drag and the release commits. A release
// before the timer is a tap (the click opens an event; empty time does nothing).

/** How long a touch must rest before it lifts an event or starts a draft (ms). */
export const LONG_PRESS_MS = 400;
/** How far a touch may move before the long-press is given up for scrolling (px). */
export const SLOP_PX = 8;

export type GesturePhase = 'idle' | 'pressing' | 'active';

export interface GestureState {
  phase: GesturePhase;
  pointerType: string;
  x: number;
  y: number;
}

export type GestureInput =
  | { type: 'down'; pointerType: string; x: number; y: number }
  | { type: 'move'; x: number; y: number }
  | { type: 'up' }
  | { type: 'cancel' }
  | { type: 'timer' };

export type GestureOutput =
  | { type: 'start'; x: number; y: number }
  | { type: 'longPress'; x: number; y: number }
  | { type: 'dragMove'; x: number; y: number }
  | { type: 'commit' }
  | { type: 'tap' }
  | { type: 'scroll' }
  | { type: 'cancel' }
  | null;

export const IDLE: GestureState = { phase: 'idle', pointerType: '', x: 0, y: 0 };

export function gestureStep(s: GestureState, input: GestureInput): [GestureState, GestureOutput] {
  switch (input.type) {
    case 'down': {
      const at = { pointerType: input.pointerType, x: input.x, y: input.y };
      if (input.pointerType === 'touch') return [{ phase: 'pressing', ...at }, null];
      return [
        { phase: 'active', ...at },
        { type: 'start', x: input.x, y: input.y },
      ];
    }
    case 'move':
      if (s.phase === 'pressing') {
        if (Math.hypot(input.x - s.x, input.y - s.y) > SLOP_PX) return [IDLE, { type: 'scroll' }];
        return [s, null];
      }
      if (s.phase === 'active') return [s, { type: 'dragMove', x: input.x, y: input.y }];
      return [s, null];
    case 'timer':
      if (s.phase !== 'pressing') return [s, null];
      return [
        { ...s, phase: 'active' },
        { type: 'longPress', x: s.x, y: s.y },
      ];
    case 'up':
      if (s.phase === 'pressing') return [IDLE, { type: 'tap' }];
      if (s.phase === 'active') return [IDLE, { type: 'commit' }];
      return [s, null];
    case 'cancel':
      if (s.phase === 'idle') return [s, null];
      return [IDLE, { type: 'cancel' }];
  }
}
