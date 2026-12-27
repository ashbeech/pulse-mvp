// Concept: replay after a disconnect. The browser sends the last stream id it saw, and the gateway reads what came
// after it. If that point has been trimmed, the only honest answer is to start again from a snapshot.
import type { PulseEvent } from '@pulse/contracts';
import type { Redis } from '@pulse/platform';

export type LiveEntry = { id: string; event: PulseEvent };
export type Replay = { status: 'ok'; entries: LiveEntry[]; lastId: string } | { status: 'expired' };

const PAGE = 5_000;
export const EMPTY_CURSOR = '0-0';

export function compareIds(a: string, b: string): number {
  const [aTime = 0, aSequence = 0] = a.split('-').map(Number);
  const [bTime = 0, bSequence = 0] = b.split('-').map(Number);
  return aTime - bTime || aSequence - bSequence;
}

/** Keeps the newest reading per machine and every other event, in stream order. */
export function coalesce(entries: LiveEntry[]): LiveEntry[] {
  const newest = new Map<string, LiveEntry>();
  for (const entry of entries) {
    if (entry.event.type !== 'telemetry.received') continue;
    const held = newest.get(entry.event.machineId);
    if (!held || entry.event.sequence > held.event.sequence) newest.set(entry.event.machineId, entry);
  }
  return entries.filter((entry) => entry.event.type !== 'telemetry.received' || newest.get(entry.event.machineId) === entry);
}

export async function latestCursor(redis: Redis, stream: string): Promise<string> {
  const [last] = await redis.xrevrange(stream, '+', '-', 'COUNT', 1);
  return last?.[0] ?? EMPTY_CURSOR;
}

export async function readReplay(redis: Redis, stream: string, cursor: string): Promise<Replay> {
  const [[first], newest] = await Promise.all([redis.xrange(stream, '-', '+', 'COUNT', 1), latestCursor(redis, stream)]);
  if (!first) return cursor === EMPTY_CURSOR ? { status: 'ok', entries: [], lastId: cursor } : { status: 'expired' };
  // Older than the oldest entry: events may have been trimmed. Newer than the newest: Redis lost data.
  if (compareIds(cursor, first[0]) < 0 || compareIds(cursor, newest) > 0) return { status: 'expired' };

  let entries: LiveEntry[] = [];
  let lastId = cursor;
  for (;;) {
    const page = await redis.xrange(stream, `(${lastId}`, '+', 'COUNT', PAGE);
    for (const [id, fields] of page) entries.push({ id, event: JSON.parse(fields[1] ?? 'null') as PulseEvent });
    // Coalescing page by page keeps memory bounded by the number of machines.
    entries = coalesce(entries);
    lastId = page.at(-1)?.[0] ?? lastId;
    if (page.length < PAGE) return { status: 'ok', entries, lastId };
  }
}
