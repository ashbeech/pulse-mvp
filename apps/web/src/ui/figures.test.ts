// Concept: rounding must not hide a problem. A bar that looks full or empty has to mean exactly that.
import { describe, expect, it } from 'vitest';
import { litTicks } from './Figures.tsx';

describe('litTicks', () => {
  it('rounds to the nearest tick', () => {
    expect(litTicks(78, 20)).toBe(16);
    expect(litTicks(50, 60)).toBe(30);
  });

  it('shows one tick for a tiny share, and leaves one out just below the whole', () => {
    expect(litTicks(0.1, 20)).toBe(1);
    expect(litTicks(99.9, 20)).toBe(19);
  });

  it('is empty at 0% and full at 100%, and stays in range for bad input', () => {
    expect(litTicks(0, 20)).toBe(0);
    expect(litTicks(100, 20)).toBe(20);
    expect(litTicks(140, 20)).toBe(20);
    expect(litTicks(-5, 20)).toBe(0);
    expect(litTicks(Number.NaN, 20)).toBe(0);
  });
});
