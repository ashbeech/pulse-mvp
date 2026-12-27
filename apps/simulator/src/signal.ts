// Concept: believable data. Each value takes small random steps and is pulled back towards the machine's
// normal level, so charts drift instead of jumping.
import type { TelemetrySample } from '@pulse/contracts';

export type Random = () => number;

/** A small seeded generator, so tests can repeat a run exactly. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Walk = { value: number; normal: number; step: number; min: number; max: number };
const round = (value: number) => Math.round(value * 10) / 10;

function advance(walk: Walk, random: Random): number {
  const pull = (walk.normal - walk.value) * 0.08;
  walk.value = Math.min(walk.max, Math.max(walk.min, walk.value + pull + (random() - 0.5) * 2 * walk.step));
  return round(walk.value);
}

export type SignalOverrides = { cpuPercent?: number };

export class MachineSignal {
  readonly #machineId: string;
  readonly #random: Random;
  readonly #cpu: Walk;
  readonly #memory: Walk;
  readonly #disk: Walk;
  readonly #latency: Walk;
  readonly #bootedAt: number;
  #sequence = 0;
  #cpuNow: number;

  constructor(machineId: string, random: Random, now: number) {
    this.#machineId = machineId;
    this.#random = random;
    const between = (low: number, high: number) => low + random() * (high - low);
    const walk = (normal: number, step: number, min: number, max: number): Walk => ({ value: normal, normal, step, min, max });
    // A few machines run with full memory or a slow link, so the fleet is never perfectly healthy.
    const memoryPressure = random() < 0.01;
    const slowNetwork = random() < 0.02;
    this.#cpu = walk(between(15, 55), 3, 1, 84);
    this.#memory = memoryPressure ? walk(95, 0.4, 93, 98) : walk(between(35, 72), 0.8, 10, 84);
    this.#disk = walk(between(30, 85), 0.05, 5, 95);
    this.#latency = slowNetwork ? walk(190, 8, 160, 400) : walk(between(8, 45), 2, 1, 120);
    this.#bootedAt = now - between(1, 20) * 86_400_000;
    this.#cpuNow = this.#cpu.value;
  }

  next(now: number, overrides: SignalOverrides = {}): TelemetrySample {
    const normalCpu = advance(this.#cpu, this.#random);
    const target = overrides.cpuPercent ?? normalCpu;
    // Moves quickly towards a spike and back, but never in a single jump.
    const gap = target - this.#cpuNow;
    this.#cpuNow = overrides.cpuPercent !== undefined || Math.abs(gap) > 10 ? this.#cpuNow + gap * 0.6 : target;
    // The clock keeps sequences rising across restarts. The +1 keeps them unique within one millisecond.
    this.#sequence = Math.max(this.#sequence + 1, now);
    return {
      machineId: this.#machineId,
      sequence: this.#sequence,
      measuredAt: new Date(now).toISOString(),
      cpuPercent: round(this.#cpuNow),
      memoryPercent: advance(this.#memory, this.#random),
      diskPercent: advance(this.#disk, this.#random),
      networkLatencyMs: advance(this.#latency, this.#random),
      packetLossPercent: this.#random() < 0.02 ? round(this.#random() * 2) : 0,
      uptimeSeconds: Math.floor((now - this.#bootedAt) / 1_000),
    };
  }
}
