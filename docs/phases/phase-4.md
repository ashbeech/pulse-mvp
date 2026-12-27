# Phase 4: scale-out and degradation

## What was built

| Part | What it does | Start reading at |
| --- | --- | --- |
| Nginx | Serves the app and balances requests over 3 replicas | `infrastructure/nginx/nginx.conf` |
| Cache | Cache-aside with tenant-scoped keys | `cache/cache-aside.ts` |
| Coalescing | One database load for many identical requests | `cache/coalesce.ts` |
| Admission | Ingest budget, and shedding under pressure | `middleware/admission.ts` |
| Flags | Turns each protection on or off per replica | `routes/internal.ts` |
| Shutdown | Ends live streams first, then closes the server | `app.ts` |

## Terms to know

- **Horizontal scaling.** Replicas are identical and hold no lasting state, so any of them can serve any user.
- **Cache-aside.** Check the cache, load from the database on a miss, then store the result.
- **Single flight.** Identical requests that arrive together share one load.
- **Token bucket.** It refills at a steady rate, so it allows a short burst and stops a sustained flood.
- **Load shedding.** Refuse less important work early, so important work still finishes.
- **Graceful degradation.** The page loses features one at a time and says so.

## How failures behave

| Stopped | What keeps working | What the user sees |
| --- | --- | --- |
| One API replica | Everything, on the other two | "Reconnecting" for up to about a second |
| Redis | Login, reads and ingest, from Postgres | "Live stream degraded", refreshed every 5 seconds |
| Worker | Login, reads and ingest | Ages grow, then a "No updates" banner |

## How it was checked

- 72 unit tests and 57 integration tests pass.
- In a test, 60 identical history requests at once needed 1 database query with protection on, and 60 with it off.
- Live, with 40 clients: stopping a replica took 0.4 seconds. 13 clients reconnected within 1.02 seconds, and none needed a new snapshot.
- With Redis stopped for about 7 seconds, all 40 clients were told. 2,300 events waited in the outbox and were all published within 4 seconds of the restart.
