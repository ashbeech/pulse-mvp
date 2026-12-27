# ADR 4: Redis Streams for work, Pub/Sub for live delivery

**Status:** accepted

**Context.** Alert evaluation must not miss events. Live browser updates need to reach every API replica at once, and each reading is replaced three seconds later.

**Decision.** One main stream with two consumer groups, `alerts` and `fanout`. Fanout writes a five-minute stream per organisation for replay, then publishes on that organisation's Pub/Sub channel. Each published event carries its stream id, so a gateway can detect and fill a gap.

**Trade-offs.** Streams are trimmed by size and age. A worker that is down for more than about ten minutes would miss alert evaluation for the trimmed events. The samples stay in Postgres.

**Alternatives.** Kafka keeps more and scales further, but is a lot to run for 333 events per second. Gateways could read the streams directly and skip Pub/Sub, at the cost of a blocking connection each.
