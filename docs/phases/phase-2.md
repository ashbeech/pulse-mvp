# Phase 2: ingest and event pipeline

## What was built

| Part | What it does | Start reading at |
| --- | --- | --- |
| Simulator | 1,000 machines reporting every 3 seconds, in 300 ms slots | `signal.ts`, `sender.ts` |
| API ingest | Authenticates the agent, validates, writes one transaction | `services/ingest.service.ts` |
| Relay | Moves committed events from Postgres to a Redis Stream | `outbox/relay.ts` |
| Alerts consumer | Applies the rules, writes alerts and their events | `alerts/rules.ts`, `consumers/alerts.ts` |
| Fanout consumer | Writes the replay stream and publishes live events | `consumers/fanout.ts` |
| Sweeps | Mark silent machines offline and delete old samples | `sweeps/offline.ts` |

## Terms to know

- **Transactional outbox.** The event is saved with the data, then published separately.
- **At-least-once delivery.** An event can arrive twice, but it is not silently dropped between services.
- **Idempotent consumer.** Processing the same event twice has the same result as once.
- **Consumer group.** Each group sees every event and keeps its own position. Unacknowledged events are delivered again.
- **Dead-letter stream.** An event that keeps failing moves here so it does not block the others.
- **Hysteresis.** An alert opens above 90% and closes below 80%, each for 15 seconds, so it does not flap.
- **Full jitter.** Each retry waits a random time up to a rising limit, so agents do not all retry together.

## Problems this phase solves

- **A batch with two samples for one machine.** Postgres rejects an upsert that touches a row twice. The service keeps the newest per machine first.
- **Two overlapping batches.** Both sort by machine id, so they lock rows in the same order and cannot deadlock.
- **A worker restart during a breach.** The worker rebuilds its memory from samples received just before the oldest event it still has to process.
- **The database going down.** The consumer checks the database before blaming the event, so an outage never fills the dead-letter stream.

## How it was checked

- 50 unit tests and 31 integration tests pass.
- Live, at 330 samples per second: with Redis stopped for about 8 seconds, 3,000 events waited in the outbox. They were published within 4 seconds of Redis starting again.
- With the worker stopped for about 7 seconds, 2,400 events waited in the stream. The backlog was gone 5 seconds after it started.
- A simulated CPU spike opened exactly one alert.
