// Concept: hysteresis as a pure function. An alert opens above one threshold and closes below a lower one,
// and each must hold for 15 seconds. A value that hovers around a single limit cannot make the alert flap.
import type { AlertRule, AlertSeverity, TelemetrySample } from '@pulse/contracts';
import { TUNING } from '@pulse/platform';

export type RuleDefinition = {
  rule: AlertRule;
  severity: AlertSeverity;
  read: (sample: TelemetrySample) => number;
  openAbove: number;
  closeBelow: number;
};

export const RULES: readonly RuleDefinition[] = [
  { rule: 'cpu_high', severity: 'critical', read: (sample) => sample.cpuPercent, ...TUNING.alerts.cpu },
  { rule: 'memory_high', severity: 'warning', read: (sample) => sample.memoryPercent, ...TUNING.alerts.memory },
];

export type RuleState = {
  open: boolean;
  /** When the value first crossed the threshold that would change `open`. Null when it is not past it. */
  since: number | null;
  lastAt: number | null;
};
export type Transition = 'opened' | 'resolved' | null;

export const initialRuleState = (open = false): RuleState => ({ open, since: null, lastAt: null });

/** Records a reading without changing `open`. Used alone when a restarted worker rebuilds its memory. */
export function track(state: RuleState, value: number, at: number, definition: RuleDefinition): RuleState {
  const past = state.open ? value < definition.closeBelow : value > definition.openAbove;
  if (!past) return { open: state.open, since: null, lastAt: at };
  // Silence is not evidence. A gap in the readings starts the clock again.
  const continuous = state.lastAt !== null && at - state.lastAt <= TUNING.offline.afterMs;
  return { open: state.open, since: continuous && state.since !== null ? state.since : at, lastAt: at };
}

/** Time comes from the sample, not the clock, so a backlog gives the same answer as live data. */
export function evaluate(
  state: RuleState,
  value: number,
  at: number,
  definition: RuleDefinition,
): { state: RuleState; transition: Transition } {
  const next = track(state, value, at, definition);
  if (next.since === null || at - next.since < TUNING.alerts.sustainMs) return { state: next, transition: null };
  return { state: { open: !state.open, since: null, lastAt: at }, transition: state.open ? 'resolved' : 'opened' };
}
