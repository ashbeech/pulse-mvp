// Concept: controlled fault injection at the source. Each scenario has an end time,
// so the fleet always returns to normal even if nobody presses stop.
import { z } from 'zod';

const seconds = z.number().int().min(1).max(600);

export const ScenarioCommandSchema = z.discriminatedUnion('scenario', [
  z.strictObject({ scenario: z.literal('spike'), machineId: z.uuid(), seconds }),
  z.strictObject({ scenario: z.literal('disconnect'), machineIds: z.array(z.uuid()).min(1).max(500), seconds }),
  z.strictObject({ scenario: z.literal('duplicates'), organisationId: z.uuid(), seconds }),
  z.strictObject({ scenario: z.literal('flood'), multiplier: z.number().int().min(2).max(20), seconds }),
  z.strictObject({ scenario: z.literal('reset') }),
]);
export type ScenarioCommand = z.infer<typeof ScenarioCommandSchema>;

export class Scenarios {
  readonly #spikes = new Map<string, number>();
  readonly #disconnected = new Map<string, number>();
  readonly #duplicating = new Map<string, number>();
  #flood = { multiplier: 1, until: 0 };

  apply(command: ScenarioCommand, now = Date.now()): void {
    const until = 'seconds' in command ? now + command.seconds * 1_000 : 0;
    switch (command.scenario) {
      case 'spike':
        this.#spikes.set(command.machineId, until);
        break;
      case 'disconnect':
        for (const id of command.machineIds) this.#disconnected.set(id, until);
        break;
      case 'duplicates':
        this.#duplicating.set(command.organisationId, until);
        break;
      case 'flood':
        this.#flood = { multiplier: command.multiplier, until };
        break;
      case 'reset':
        this.#spikes.clear();
        this.#disconnected.clear();
        this.#duplicating.clear();
        this.#flood = { multiplier: 1, until: 0 };
    }
  }

  cpuOverride(machineId: string, now: number): { cpuPercent?: number } {
    return (this.#spikes.get(machineId) ?? 0) > now ? { cpuPercent: 97 } : {};
  }
  isDisconnected(machineId: string, now: number): boolean {
    return (this.#disconnected.get(machineId) ?? 0) > now;
  }
  isDuplicating(organisationId: string, now: number): boolean {
    return (this.#duplicating.get(organisationId) ?? 0) > now;
  }
  multiplier(now: number): number {
    return this.#flood.until > now ? this.#flood.multiplier : 1;
  }
}
