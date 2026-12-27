// Concept: tenant-scoped cache keys. The organisation id comes first in every key and has no default,
// so one customer can never receive another customer's cached response.
import type { HistoryRange } from '@pulse/contracts';

export type CacheEntry = { organisationId: string; name: string; ttlMs: number };

export const cacheEntries = {
  /** One second: long enough to absorb a burst of page loads, short enough to replay the difference. */
  snapshot: (organisationId: string): CacheEntry => ({ organisationId, name: 'snapshot', ttlMs: 1_000 }),
  fleetHistory: (organisationId: string, range: HistoryRange): CacheEntry => ({ organisationId, name: `history:fleet:${range}`, ttlMs: 10_000 }),
  machineHistory: (organisationId: string, machineId: string, range: HistoryRange): CacheEntry => ({
    organisationId, name: `history:machine:${machineId}:${range}`, ttlMs: 5_000,
  }),
};
