# Phase 5: Engineering Lab

## What was built

| Part | What it does | Start reading at |
| --- | --- | --- |
| Scenarios | Ten experiments, one at a time, each with a way back | `scenarios.ts` |
| Docker control | Stops and starts three named services | `chaos/docker.ts`, `chaos/allowlist.ts` |
| Socket proxy | Allows three Docker calls and nothing else | `infrastructure/nginx/docker-proxy.conf` |
| Scraper | Asks every replica for its counters each second | `metrics/scraper.ts` |
| Aggregation | Turns counters into rates and merged percentiles | `metrics/aggregate.ts` |
| Load runner | Real HTTP through Nginx, exact percentiles | `load/runner.ts` |
| Lab page | Buttons, results and ten live charts | `features/lab/LabPage.tsx` |

## Terms to know

- **Fault injection.** Break something on purpose to check that recovery works.
- **Bulkhead.** Separate resources, so one slow part cannot use up what another part needs.
- **Counter reset.** A restarted process counts from zero. A rate must allow for that.
- **Baseline comparison.** The same load runs twice and only the setting being tested changes.

## What the Lab found

The first stampede run was worse than expected. Slow history queries took every database connection, ingest had to wait, and 330 healthy machines appeared offline.

Four changes fixed it:

1. History queries got their own pool of two connections per replica. That is the bulkhead.
2. A history query now uses one CPU core at most.
3. Load shedding now runs after the cache lookup, so a cached answer is never refused because the database is busy.
4. The live pipeline gets a larger share of CPU than the API and the load generator.

After that, the same scenario ran with no machine offline. The numbers are in [measured results](../03-measured-results.md).
