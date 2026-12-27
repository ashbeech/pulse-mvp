// Concept: heartbeat timeout. A machine cannot report that it is gone, so a sweep looks for silence.
// The status change and its event commit together, like every other state change.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { EVENT_SCHEMA_VERSION, type PulseEvent } from '@pulse/contracts';
import { outboxEvents, type Database } from '@pulse/database';
import { TUNING } from '@pulse/platform';

type OfflineRow = { machine_id: string; organisation_id: string; sequence: string; received_at: Date | string };

export function sweepOffline(db: Database, afterMs: number = TUNING.offline.afterMs): Promise<number> {
  return db.transaction(async (tx) => {
    // Uses the server's receive time, because an agent's clock can be wrong.
    // SKIP LOCKED leaves out machines that an ingest transaction is updating right now. They are clearly alive.
    const { rows } = await tx.execute<OfflineRow>(sql`
      with silent as (
        select machine_id from machine_latest
        where status = 'online' and received_at < now() - make_interval(secs => ${afterMs / 1_000})
        for update skip locked
      )
      update machine_latest set status = 'offline'
      from silent where machine_latest.machine_id = silent.machine_id
      returning machine_latest.machine_id, organisation_id, sequence, received_at`);
    if (rows.length === 0) return 0;
    const occurredAt = new Date().toISOString();
    const events = rows.map(
      (row): PulseEvent => ({
        eventId: randomUUID(),
        schemaVersion: EVENT_SCHEMA_VERSION,
        type: 'machine.offline',
        organisationId: row.organisation_id,
        machineId: row.machine_id,
        // The last sequence seen. A browser that already holds a newer reading ignores this event.
        sequence: Number(row.sequence),
        occurredAt,
        payload: { lastSeenAt: new Date(row.received_at).toISOString() },
      }),
    );
    await tx.insert(outboxEvents).values(events.map((event) => ({ organisationId: event.organisationId, event })));
    return rows.length;
  });
}
