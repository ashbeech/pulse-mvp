// Concept: two channels with different promises. The per-organisation stream keeps five minutes for replay.
// Pub/Sub is instant but keeps nothing. Each published event carries its stream id, so gateways can spot a gap.
import { TUNING, type Redis, type RedisKeys } from '@pulse/platform';
import type { StreamEntry } from './consumer.ts';

export function createFanout(redis: Redis, keys: RedisKeys) {
  return async (entries: StreamEntry[]): Promise<void> => {
    if (entries.length === 0) return;
    const oldest = Date.now() - TUNING.streams.replayWindowMs;
    const append = redis.pipeline();
    for (const { event } of entries) {
      append.xadd(keys.organisationStream(event.organisationId), 'MINID', '~', oldest, '*', 'event', JSON.stringify(event));
    }
    const ids = await results(append);

    const byOrganisation = new Map<string, { id: string; event: unknown }[]>();
    entries.forEach(({ event }, i) => {
      const list = byOrganisation.get(event.organisationId) ?? [];
      list.push({ id: String(ids[i]), event });
      byOrganisation.set(event.organisationId, list);
    });
    const publish = redis.pipeline();
    for (const [organisationId, events] of byOrganisation) {
      publish.publish(keys.organisationChannel(organisationId), JSON.stringify(events));
    }
    await results(publish);
  };
}

async function results(pipeline: ReturnType<Redis['pipeline']>): Promise<unknown[]> {
  const replies = await pipeline.exec();
  if (!replies) throw new Error('Redis pipeline was discarded');
  return replies.map(([error, value]) => {
    if (error) throw error;
    return value;
  });
}
