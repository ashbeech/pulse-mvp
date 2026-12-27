# Architecture

```mermaid
flowchart LR
  sim[Simulator<br/>1,000 machines] -->|batches| nginx[Nginx]
  agent[Real agent<br/>optional] -->|own credential| nginx
  browser[Browser] <-->|REST and SSE| nginx
  nginx --> api[API<br/>3 replicas]
  api -->|one transaction:<br/>sample, state, event| pg[(Postgres)]
  pg -->|committed events| relay[Relay]
  relay --> stream[(Redis Stream)]
  stream -->|group: alerts| worker[Worker]
  stream -->|group: fanout| worker
  worker -->|alerts and their events| pg
  worker -->|replay stream<br/>and Pub/Sub| redis[(Redis, per organisation)]
  redis --> api
  api -.->|cache-aside| redis
```

## Who owns what

| Part | Owns | If it stops |
| --- | --- | --- |
| Postgres | All lasting state | Reads and ingest fail. Agents retry with their newest reading |
| Redis | Streams, replay and cache | Live updates pause and the page polls. Events wait in Postgres |
| API replica | Open connections only | Its browsers move to another replica |
| Relay | Publishing committed events | Events wait in Postgres |
| Worker | Alerts, fanout, rollups and sweeps | Events wait in the stream |
| Nginx | Routing and static files | Nothing is reachable. This is a single point of failure in the demo |

## Two buffers

An event is always stored somewhere that survives a restart. Before the relay publishes it, it is in the Postgres outbox. After that, it is in the Redis Stream until each consumer group acknowledges it. The Lab shows each buffer filling and draining.

## Ordering

Order matters only within one machine, and each machine has a rising sequence. Every reader compares sequences instead of trusting arrival order: Postgres when it updates current state, the alert worker, and the browser.

## Limits that keep it stable

| Limit | Value |
| --- | --- |
| Batch size | 500 samples |
| Ingest budget | 400 samples per second per replica |
| Database connections | 10 per replica, plus 2 for history |
| Main stream | about 200,000 events |
| Replay window | 5 minutes |
| Unsent data per browser | 1 MB, then it must resync |
| Raw history | 2 hours |
| One-minute rollups | 25 hours |

The values live in [`config.ts`](../packages/platform/src/config.ts), except the connection pool, which is set by `DATABASE_POOL_MAX`.
