// Concept: downsampling on read. A chart is a few hundred pixels wide, so each range has a bucket size
// that returns 60 to 144 points however many samples lie behind them. Results are cached for a few seconds.
import type { FleetHistory, HistoryRange, MachineHistory } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import type { JsonCache } from '../cache/cache-aside.ts';
import { cacheEntries } from '../cache/keys.ts';
import type { Admission } from '../middleware/admission.ts';
import { readHistory, type HistoryQuery } from '../repositories/fleet.repo.ts';
import type { FleetService } from './fleet.service.ts';

const RANGES: Record<HistoryRange, Pick<HistoryQuery, 'rangeSeconds' | 'bucketSeconds' | 'source'>> = {
  '15m': { rangeSeconds: 900, bucketSeconds: 15, source: 'samples' },
  '1h': { rangeSeconds: 3_600, bucketSeconds: 60, source: 'rollups' },
  '2h': { rangeSeconds: 7_200, bucketSeconds: 60, source: 'rollups' },
  '24h': { rangeSeconds: 86_400, bucketSeconds: 600, source: 'rollups' },
};

/**
 * `reporting` is a separate, small connection pool. Slow reports queue behind each other there
 * and can never take the connections that ingest needs. This is the bulkhead pattern.
 */
export function createHistoryService(reporting: Database, fleet: FleetService, cache: JsonCache, admission: Admission) {
  const query = (input: HistoryQuery) => {
    admission.historyQuery();
    return readHistory(reporting, input);
  };
  const service = {
    machineJson: (organisationId: string, machineId: string, range: HistoryRange) =>
      cache.json(cacheEntries.machineHistory(organisationId, machineId, range), () => service.forMachine(organisationId, machineId, range)),
    fleetJson: (organisationId: string, range: HistoryRange) =>
      cache.json(cacheEntries.fleetHistory(organisationId, range), () => service.forFleet(organisationId, range)),

    async forMachine(organisationId: string, machineId: string, range: HistoryRange): Promise<MachineHistory> {
      await fleet.machine(organisationId, machineId);
      const points = await query({ organisationId, machineId, ...RANGES[range] });
      return { machineId, range, bucketSeconds: RANGES[range].bucketSeconds, points };
    },
    async forFleet(organisationId: string, range: HistoryRange): Promise<FleetHistory> {
      const points = await query({ organisationId, ...RANGES[range] });
      return { range, bucketSeconds: RANGES[range].bucketSeconds, points };
    },
  };
  return service;
}
export type HistoryService = ReturnType<typeof createHistoryService>;
