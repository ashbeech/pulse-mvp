// Concept: snapshot plus deltas. The stream cursor is read before the machine rows. Events between the two reads
// are then sent again, which is harmless, because the browser drops anything it already has.
import type { FleetSnapshot, MachineState } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import type { Redis, RedisKeys } from '@pulse/platform';
import { AppError } from '../errors.ts';
import { listOpenAlerts } from '../repositories/alert.repo.ts';
import { listMachineStates } from '../repositories/fleet.repo.ts';
import { latestCursor } from '../realtime/replay.ts';

export function createFleetService(db: Database, redis: Redis, keys: RedisKeys) {
  return {
    async snapshot(organisationId: string): Promise<FleetSnapshot> {
      // Null while Redis is down. The browser then polls instead of streaming.
      const cursor = await latestCursor(redis, keys.organisationStream(organisationId)).catch(() => null);
      const [machines, openAlerts] = await Promise.all([
        listMachineStates(db, organisationId),
        listOpenAlerts(db, organisationId),
      ]);
      return { cursor, generatedAt: new Date().toISOString(), machines, openAlerts };
    },
    async machine(organisationId: string, machineId: string): Promise<MachineState> {
      const [state] = await listMachineStates(db, organisationId, machineId);
      // The same answer for "does not exist" and "belongs to someone else".
      if (!state) throw new AppError('not_found', 'Machine not found');
      return state;
    },
  };
}
export type FleetService = ReturnType<typeof createFleetService>;
