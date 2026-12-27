// Concept: the alert rule is a pure function, so its edge cases can be tested without a database or a clock.
// Each reading is three seconds after the one before.
import { describe, expect, it } from 'vitest';
import { evaluate, initialRuleState, RULES, track, type RuleState } from './rules.ts';

const cpu = RULES[0]!;
const STEP = 3_000;

function run(values: number[], state: RuleState = initialRuleState(), startAt = 0, step = STEP) {
  const transitions: string[] = [];
  values.forEach((value, i) => {
    const result = evaluate(state, value, startAt + i * step, cpu);
    state = result.state;
    if (result.transition) transitions.push(`${result.transition}@${i}`);
  });
  return { state, transitions };
}
const repeat = (value: number, times: number) => new Array<number>(times).fill(value);

describe('CPU alert rule', () => {
  it('opens after 15 seconds above the limit, and only once', () => {
    expect(run(repeat(95, 5)).transitions).toEqual([]);
    expect(run(repeat(95, 20)).transitions).toEqual(['opened@5']);
  });

  it('ignores a short spike', () => {
    expect(run([...repeat(95, 5), 50, ...repeat(95, 5)]).transitions).toEqual([]);
  });

  it('does not flap when the value sits between the two thresholds', () => {
    expect(run([...repeat(95, 6), ...repeat(85, 20), ...repeat(91, 10)]).transitions).toEqual(['opened@5']);
  });

  it('closes only after sustained recovery', () => {
    const open = initialRuleState(true);
    expect(run([...repeat(50, 5), 85, ...repeat(50, 5)], open).transitions).toEqual([]);
    expect(run(repeat(50, 6), open).transitions).toEqual(['resolved@5']);
  });

  it('does not count silence as part of a breach', () => {
    const before = run([95]).state;
    expect(run([95], before, 60_000).transitions).toEqual([]);
  });

  it('treats a value exactly on a threshold as not past it', () => {
    expect(run(repeat(90, 10)).transitions).toEqual([]);
    expect(run(repeat(80, 10), initialRuleState(true)).transitions).toEqual([]);
  });

  it('rebuilds memory without changing state, then opens on the next reading', () => {
    let state = initialRuleState();
    for (let i = 0; i < 10; i += 1) state = track(state, 95, i * STEP, cpu);
    expect(state.open).toBe(false);
    expect(run([95], state, 10 * STEP).transitions).toEqual(['opened@0']);
  });
});
