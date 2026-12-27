# Walkthrough

Follow one reading from a machine to a pixel, then use the table to jump to any concept.

## Follow one sample

1. [`signal.ts`](../apps/simulator/src/signal.ts) produces a reading. Values drift, and the sequence starts from the clock so a restart never goes backwards.
2. [`telemetry.ts`](../packages/contracts/src/telemetry.ts) defines a valid reading. The API, the worker and the browser share this schema.
3. [`routes/ingest.ts`](../apps/api/src/routes/ingest.ts) authenticates the agent, checks the ingest budget and validates the batch.
4. [`ingest.service.ts`](../apps/api/src/services/ingest.service.ts) runs one transaction. It also checks that every machine belongs to the agent's organisation.
5. The repositories do the writing: [`telemetry.repo.ts`](../apps/api/src/repositories/telemetry.repo.ts) drops duplicates, [`machine.repo.ts`](../apps/api/src/repositories/machine.repo.ts) updates current state only if the reading is newer, and [`outbox.repo.ts`](../apps/api/src/repositories/outbox.repo.ts) records the event.
6. [`relay.ts`](../apps/worker/src/outbox/relay.ts) publishes committed events to a Redis Stream.
7. [`alerts.ts`](../apps/worker/src/consumers/alerts.ts) and [`fanout.ts`](../apps/worker/src/consumers/fanout.ts) each read every event through their own consumer group.
8. [`gateway.ts`](../apps/api/src/realtime/gateway.ts) sends one frame every 250 ms to the browsers of that organisation.
9. [`sse-client.ts`](../apps/web/src/live/sse-client.ts) receives and validates it, and remembers the event id for reconnecting.
10. [`event-buffer.ts`](../apps/web/src/live/event-buffer.ts) collects events for 100 ms.
11. [`live-store.ts`](../apps/web/src/live/live-store.ts) holds state by machine id and ignores anything it already has.
12. [`CpuCell.tsx`](../apps/web/src/features/fleet/CpuCell.tsx) renders only when its own number changes.

## Concept to file

| Concept | File | In one line |
| --- | --- | --- |
| Transactional outbox | [`ingest.service.ts`](../apps/api/src/services/ingest.service.ts) | The event is saved with the data, so neither exists without the other |
| At-least-once delivery | [`relay.ts`](../apps/worker/src/outbox/relay.ts) | A crash after publishing sends it again, so consumers must allow repeats |
| Idempotent consumer | [`consumers/alerts.ts`](../apps/worker/src/consumers/alerts.ts) | The last sequence per machine makes a repeat do nothing |
| Consumer group, dead letters | [`consumer.ts`](../apps/worker/src/consumers/consumer.ts) | It checks the database before blaming the event |
| Hysteresis | [`rules.ts`](../apps/worker/src/alerts/rules.ts) | Two thresholds and a time limit stop an alert from flapping |
| Heartbeat timeout | [`offline.ts`](../apps/worker/src/sweeps/offline.ts) | A machine cannot report that it is gone |
| Snapshot and cursor | [`fleet.service.ts`](../apps/api/src/services/fleet.service.ts) | Read the cursor first, so the overlap is safe and a gap is impossible |
| Replay | [`replay.ts`](../apps/api/src/realtime/replay.ts) | Send what was missed, or say honestly that it is gone |
| Backpressure | [`gateway.ts`](../apps/api/src/realtime/gateway.ts) | A slow browser is disconnected before it fills the server's memory |
| Tenant isolation | [`session.ts`](../apps/api/src/middleware/session.ts), [`schema.ts`](../packages/database/src/schema.ts) | The tenant comes from the session, and a foreign key backs it up |
| Cache-aside | [`cache-aside.ts`](../apps/api/src/cache/cache-aside.ts) | A Redis error is just a miss |
| Single flight | [`coalesce.ts`](../apps/api/src/cache/coalesce.ts) | Many identical requests share one query |
| Load shedding | [`admission.ts`](../apps/api/src/middleware/admission.ts) | Refuse less important work early |
| Bulkhead | [`history.service.ts`](../apps/api/src/services/history.service.ts) | Reports cannot take the connections that ingest needs |
| Merged percentiles | [`metrics.ts`](../packages/platform/src/metrics.ts) | Add the buckets, then calculate p95 |
| Time partitions | [`partitions.ts`](../packages/database/src/partitions.ts) | Drop a whole partition instead of deleting a million rows |
| Downsampling | [`rollups.ts`](../packages/database/src/rollups.ts) | Keep the maximum, or short spikes disappear |
| Trace propagation | [`tracing.ts`](../packages/platform/src/tracing.ts) | The trace id travels inside the event |
| Per-machine credentials | [`agents.ts`](../apps/api/src/routes/agents.ts) | One stolen laptop can be cut off alone |
| Virtualisation | [`FleetTable.tsx`](../apps/web/src/features/fleet/FleetTable.tsx) | 700 machines, but only the visible rows exist |
| Least privilege | [`docker-proxy.conf`](../infrastructure/nginx/docker-proxy.conf) | Three Docker calls are allowed and everything else is refused |
