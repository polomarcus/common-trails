/** D+ / D−: what counts as a climb. */
import { describe, it, expect } from 'vitest';
import { computeDPlus } from '@/lib/elevation';

describe('computeDPlus', () => {
  it('counts a steady climb whose every step is below the threshold', () => {
    // 4 % read every 25 m: 1 m a step. The former version answered 0.
    const climb = Array.from({ length: 101 }, (_, i) => 100 + i);
    expect(computeDPlus(climb)).toEqual([100, 0]);
    expect(computeDPlus([...climb].reverse())).toEqual([0, 100]);
  });

  it('ignores ripples below the threshold, on the flat and on a climb', () => {
    const ripple = Array.from({ length: 200 }, (_, i) => 50 + (i % 2) * 2);
    expect(computeDPlus(ripple)).toEqual([0, 0]);
    const rough = Array.from({ length: 101 }, (_, i) => i + (i % 2) * 2);
    expect(computeDPlus(rough)[0]).toBeCloseTo(100, -1);
    expect(computeDPlus(rough)[1]).toBe(0);
  });

  it('adds up several climbs and descents, whichever comes first', () => {
    expect(computeDPlus([0, 50, 20, 70, 0])).toEqual([100, 100]);
    expect(computeDPlus([70, 0, 50])).toEqual([50, 70]);
  });

  it('follows the threshold given', () => {
    expect(computeDPlus([0, 4, 0], 3)).toEqual([4, 4]);
    expect(computeDPlus([0, 4, 0], 5)).toEqual([0, 0]);
  });

  it('has nothing to say about an empty or single-point line', () => {
    expect(computeDPlus([])).toEqual([0, 0]);
    expect(computeDPlus([12])).toEqual([0, 0]);
  });
});
