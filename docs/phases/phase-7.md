# Phase 7: history, tracing and a real agent

## What was built

| Item | What it does | Start reading at |
| --- | --- | --- |
| Render pressure | Up to 40,000 synthetic updates a second, with batching on or off | `features/lab/RenderPressure.tsx` |
| k6 | A steady load test with pass or fail targets, and a spike test | `tests/load/steady.js` |
| Playwright | Three smoke tests in a real browser | `tests/e2e/smoke.spec.ts` |
| Rollups | One row per machine and minute, for the longer charts | `packages/database/src/rollups.ts` |
| Partitions | History in 15-minute pieces that are dropped whole | `packages/database/src/partitions.ts` |
| Tracing | One trace from ingest to browser, across the outbox and stream | `packages/platform/src/tracing.ts` |
| Memberships | One person in several organisations, with a role in each | `services/auth.service.ts` |
| Machine credentials | Enrol once, then use a token that works for one machine | `routes/agents.ts` |
| Real agent | Reports this computer's CPU, memory, disk and uptime | `apps/agent/src/collect.ts` |
| Cloud version | HTTPS, no Lab, no public database | `docker-compose.cloud.yml` |

## Terms to know

- **Downsampling.** Fewer rows for older data. Keep the maximum, or short spikes disappear.
- **Partition pruning.** Postgres skips partitions that cannot match the time range.
- **Context propagation.** The trace id travels inside the event, because an HTTP header cannot cross a queue.
- **Least privilege.** The enrolment token can register a machine and nothing else.

## What went wrong, and what it taught me

- The migration that split the history table failed on a real database of 934,000 rows. It ran inside a transaction, so nothing was lost. The request time limit applied to the setup job, and foreign keys were checked row by row. Now the rows are copied first and the keys are added afterwards.
- The first browser test found that signing out left the old page on screen. The unit tests could not have shown that.

## Try it

```bash
pnpm agent
```

This computer then appears in the Acme fleet. Stop it with Ctrl+C and watch it go offline after 15 seconds.

For traces, run this and open http://localhost:16686:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile tracing up -d --wait
```
