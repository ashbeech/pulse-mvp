# Phase 1: foundations

## What was built

| Part | What it does | Start reading at |
| --- | --- | --- |
| `packages/contracts` | Schemas for telemetry, events, API responses and Lab commands | `telemetry.ts`, then `events.ts` |
| `packages/database` | Tables, migration, seed and connection pool | `schema.ts` |
| `packages/platform` | Config, logging, metrics, sessions and credentials | `metrics.ts`, `session.ts` |
| `docker-compose.yml` | Postgres, Redis and a one-shot setup job | `migrate` service |

## Terms to know

- **Runtime validation.** TypeScript types disappear when the code runs. Zod checks real data at the boundary, and the type is inferred from the same schema.
- **Discriminated union.** An event's `type` field decides the shape of its payload.
- **Event envelope.** Every event carries an id for dedupe, a version, a tenant and a sequence for ordering.
- **Read model.** `machine_latest` holds one row per machine, so the fleet page never searches history.
- **Composite foreign key.** Organisation and machine are checked together, so Postgres itself rejects a cross-tenant row.
- **Partial unique index.** It covers only unresolved alerts. Resolved ones can repeat.
- **Mergeable histogram.** You cannot average p95 across replicas. You add the buckets, then calculate p95.

## Trade-offs

- Node 26 runs the TypeScript files directly, so there is no build step. Enums and other syntax that needs compiling are not allowed.
- Sequences start from the clock in milliseconds, so a restarted agent never goes backwards. A machine whose clock moves back would have its samples treated as stale until the clock catches up.
- Raw history is kept for two hours. Production would keep one-minute rollups for longer.
- The seeded history is generated. Live data starts in Phase 2.

## How it was checked

- 31 unit tests cover valid and invalid payloads, cookie tampering and expiry, log redaction and percentile merging.
- 8 integration tests run against real Postgres. They cover the seed counts, a repeated seed, duplicates, a cross-tenant insert, one open alert per rule, and the history index.
- The setup job ran twice in Docker. The first run added 239,000 samples. The second added none.
