// Concept: 1,000 agents in one process. Machines are split into slots across the reporting interval,
// so the API sees a steady flow instead of a burst every three seconds.
import { DEMO_ORGANISATIONS, demoMachines, type DemoMachine, type DemoOrganisation } from '@pulse/platform';
import { MachineSignal, seededRandom } from './signal.ts';

export const SLOTS = 10;

export type SimulatedMachine = DemoMachine & { signal: MachineSignal };
export type SimulatedOrganisation = { organisation: DemoOrganisation; machines: SimulatedMachine[]; slots: SimulatedMachine[][] };

export function createFleet(now = Date.now()): SimulatedOrganisation[] {
  return DEMO_ORGANISATIONS.map((organisation) => {
    const machines = demoMachines(organisation).map((machine) => ({
      ...machine,
      signal: new MachineSignal(machine.id, seededRandom(Number.parseInt(machine.id.slice(0, 8), 16)), now),
    }));
    const slots = Array.from({ length: SLOTS }, (_, slot) => machines.filter((_machine, i) => i % SLOTS === slot));
    return { organisation, machines, slots };
  });
}
