// Concept: decouple the rate events arrive from the rate the screen updates. Events collect for 100 ms and are
// applied together. The buffer holds one reading per machine, so it cannot grow without limit.
import type { PulseEvent } from '@pulse/contracts';

export const FLUSH_MS = 100;

export class EventBuffer {
  readonly #apply: (events: PulseEvent[]) => void;
  #readings = new Map<string, PulseEvent>();
  #others: PulseEvent[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(apply: (events: PulseEvent[]) => void) {
    this.#apply = apply;
  }

  push(events: PulseEvent[]): void {
    for (const event of events) {
      if (event.type !== 'telemetry.received') this.#others.push(event);
      else if ((this.#readings.get(event.machineId)?.sequence ?? -1) < event.sequence) this.#readings.set(event.machineId, event);
    }
    this.#timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#readings.size === 0 && this.#others.length === 0) return;
    // An offline event for a machine is ignored if its newer reading is applied first, so this order is safe.
    const events = [...this.#readings.values(), ...this.#others];
    this.#readings = new Map();
    this.#others = [];
    this.#apply(events);
  }

  clear(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#readings.clear();
    this.#others = [];
  }
}
