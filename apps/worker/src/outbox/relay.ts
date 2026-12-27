// Concept: the publishing side of the transactional outbox. Rows are locked, published to the stream,
// then deleted in one transaction. A crash after publishing sends them again, so delivery is at least once.
import { inArray, sql } from 'drizzle-orm';
import { outboxEvents, type Database } from '@pulse/database';
import { TUNING, withBatchSpans, type Redis, type RedisKeys } from '@pulse/platform';

/** Publishes one batch and returns its size. If Redis fails, the transaction rolls back and the rows stay. */
export function relayOnce(db: Database, redis: Redis, keys: RedisKeys): Promise<number> {
  return db.transaction(async (tx) => {
    // SKIP LOCKED lets a second relay take different rows instead of waiting for these.
    const rows = await tx
      .select({ id: outboxEvents.id, event: outboxEvents.event })
      .from(outboxEvents)
      .orderBy(outboxEvents.id)
      .limit(TUNING.outbox.batchSize)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return 0;

    const pipeline = redis.pipeline();
    for (const { event } of rows) {
      pipeline.xadd(keys.events, 'MAXLEN', '~', TUNING.streams.eventsMaxLength, '*', 'event', JSON.stringify(event));
    }
    const replies = await withBatchSpans('publish to stream', rows.map((row) => row.event.traceparent), { 'pulse.events': rows.length }, () => pipeline.exec());
    const failure = replies?.find(([error]) => error)?.[0];
    if (!replies || failure) throw failure ?? new Error('Redis pipeline was discarded');

    await tx.delete(outboxEvents).where(inArray(outboxEvents.id, rows.map((row) => row.id)));
    return rows.length;
  });
}

export async function outboxStatus(db: Database): Promise<{ depth: number; oldestAgeMs: number }> {
  const result = await db.execute<{ depth: number; oldest: number }>(sql`
    select count(*)::int as depth, coalesce(extract(epoch from clock_timestamp() - min(created_at)) * 1000, 0)::float8 as oldest
    from outbox_events`);
  const row = result.rows[0];
  return { depth: row?.depth ?? 0, oldestAgeMs: Math.max(0, row?.oldest ?? 0) };
}
