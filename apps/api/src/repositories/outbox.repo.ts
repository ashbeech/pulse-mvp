// Concept: the write side of the transactional outbox. The event is saved in the same transaction
// as the data it describes, so either both exist or neither does.
import type { PulseEvent } from '@pulse/contracts';
import { outboxEvents, type Transaction } from '@pulse/database';

export async function insertOutboxEvents(tx: Transaction, events: PulseEvent[]): Promise<void> {
  if (events.length === 0) return;
  await tx.insert(outboxEvents).values(events.map((event) => ({ organisationId: event.organisationId, event })));
}
