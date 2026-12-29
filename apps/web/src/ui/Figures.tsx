// Concept: a share drawn as counted ticks, so it reads at a glance and never overstates.
// Each figure is one or two elements, so hundreds of table cells stay cheap to update.
import type { ReactNode } from 'react';

/** Rounds to whole ticks, but only 0% is empty and only 100% is full, so one failed machine always shows. */
export function litTicks(percent: number, ticks: number): number {
  if (!(percent > 0)) return 0;
  if (percent >= 100) return ticks;
  return Math.min(ticks - 1, Math.max(1, Math.round((percent / 100) * ticks)));
}

const BAR_TICKS = 20;
/** Decorative. The number it shows is always written beside it. */
export function TickBar({ percent }: { percent: number }) {
  return <span className="ticks" aria-hidden="true" style={{ backgroundSize: `${(litTicks(percent, BAR_TICKS) / BAR_TICKS) * 100}% 100%` }} />;
}

const DIAL_TICKS = 60;
/** A point on the dial, counted in ticks clockwise from the top. */
const at = (tick: number, radius: number) => {
  const angle = (tick / DIAL_TICKS) * 2 * Math.PI;
  return [100 + radius * Math.sin(angle), 100 - radius * Math.cos(angle)] as const;
};
/** All the ticks in one path, so a dial is a few elements and not sixty. */
const ticksPath = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `M${at(from + index, 78).join(' ')}L${at(from + index, 94).join(' ')}`).join('');

/** A ring of ticks around a value, with a dot where the lit part ends. */
export function Dial({ percent, children }: { percent: number; children: ReactNode }) {
  const lit = litTicks(percent, DIAL_TICKS);
  const [x, y] = at(lit, 86);
  return (
    <span className="dial">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <path className="dial-track" d={ticksPath(lit, DIAL_TICKS)} />
        <path className="dial-lit" d={ticksPath(0, lit)} />
        {lit > 0 && <circle cx={x} cy={y} r="12" />}
      </svg>
      <span className="dial-value">{children}</span>
    </span>
  );
}
