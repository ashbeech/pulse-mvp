# ADR 3: Events go through a transactional outbox

**Status:** accepted

**Context.** Ingest must save a sample and announce it. Writing to Postgres and Redis separately can leave one done and the other not.

**Decision.** Ingest writes the event to an `outbox_events` table in the same transaction as the sample. A separate relay process publishes rows to a Redis Stream and deletes them in one transaction.

**Trade-offs.** Delivery is at least once, so every consumer must handle repeats. Polling adds up to 100 ms. The relay holds row locks while it publishes, so Redis commands time out after one second.

**Alternatives.** Publishing straight from the API is simpler, but loses events when Redis is down. Change data capture, such as Debezium, avoids polling but adds a service to run.
