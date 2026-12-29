import { describe, expect, it } from 'vitest';
import {
  gestureStep,
  IDLE,
  type GestureInput,
  type GestureOutput,
  type GestureState,
} from './gesture.ts';
import { edgeSpeed } from './useCalendarGesture.ts';

function run(inputs: GestureInput[]): { state: GestureState; outputs: GestureOutput[] } {
  let state = IDLE;
  const outputs: GestureOutput[] = [];
  for (const i of inputs) {
    const [next, out] = gestureStep(state, i);
    state = next;
    if (out) outputs.push(out);
  }
  return { state, outputs };
}

const touch = (x = 10, y = 10): GestureInput => ({ type: 'down', pointerType: 'touch', x, y });

describe('calendar gesture', () => {
  it('tap: a touch released before the timer', () => {
    const r = run([touch(), { type: 'move', x: 12, y: 13 }, { type: 'up' }]);
    expect(r.outputs).toEqual([{ type: 'tap' }]);
    expect(r.state.phase).toBe('idle');
  });

  it('long-press: the timer fires while the touch rests', () => {
    const r = run([touch(10, 20), { type: 'timer' }]);
    expect(r.outputs).toEqual([{ type: 'longPress', x: 10, y: 20 }]);
    expect(r.state.phase).toBe('active');
  });

  it('moving before the long-press is a scroll: no long-press, no tap', () => {
    const r = run([touch(), { type: 'move', x: 10, y: 30 }, { type: 'timer' }, { type: 'up' }]);
    expect(r.outputs).toEqual([{ type: 'scroll' }]);
    expect(r.state.phase).toBe('idle');
  });

  it('long-press then drag, release commits', () => {
    const r = run([touch(), { type: 'timer' }, { type: 'move', x: 10, y: 60 }, { type: 'up' }]);
    expect(r.outputs).toEqual([
      { type: 'longPress', x: 10, y: 10 },
      { type: 'dragMove', x: 10, y: 60 },
      { type: 'commit' },
    ]);
  });

  it('pointercancel after the lift cancels without a commit', () => {
    const r = run([touch(), { type: 'timer' }, { type: 'move', x: 10, y: 60 }, { type: 'cancel' }]);
    expect(r.outputs.at(-1)).toEqual({ type: 'cancel' });
    expect(r.outputs).not.toContainEqual({ type: 'commit' });
    expect(r.state.phase).toBe('idle');
  });

  it('a mouse pointer starts the drag at once, as before', () => {
    const r = run([
      { type: 'down', pointerType: 'mouse', x: 5, y: 5 },
      { type: 'move', x: 5, y: 7 },
      { type: 'up' },
    ]);
    expect(r.outputs).toEqual([
      { type: 'start', x: 5, y: 5 },
      { type: 'dragMove', x: 5, y: 7 },
      { type: 'commit' },
    ]);
  });

  it('pointercancel while pressing ends it: no tap, no long-press', () => {
    const r = run([touch(), { type: 'cancel' }, { type: 'timer' }, { type: 'up' }]);
    expect(r.outputs).toEqual([{ type: 'cancel' }]);
    expect(r.state.phase).toBe('idle');
  });

  it('a pen starts the drag at once, like a mouse', () => {
    const r = run([{ type: 'down', pointerType: 'pen', x: 1, y: 1 }, { type: 'up' }]);
    expect(r.outputs).toEqual([{ type: 'start', x: 1, y: 1 }, { type: 'commit' }]);
  });
});

describe('edgeSpeed', () => {
  it('is zero outside the edge zones', () => {
    expect(edgeSpeed(300, 0, 600)).toBe(0);
  });
  it('grows with the depth into a zone', () => {
    expect(edgeSpeed(20, 0, 600)).toBe(-8);
    expect(edgeSpeed(580, 0, 600)).toBe(8);
  });
  it('is the maximum at the edge and past it', () => {
    expect(edgeSpeed(0, 0, 600)).toBe(-16);
    expect(edgeSpeed(600, 0, 600)).toBe(16);
    expect(edgeSpeed(-50, 0, 600)).toBe(-16);
    expect(edgeSpeed(700, 0, 600)).toBe(16);
  });
  it('is zero in a container smaller than two zones', () => {
    expect(edgeSpeed(10, 0, 80)).toBe(0);
  });
});
