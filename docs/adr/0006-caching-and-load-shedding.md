# ADR 6: Cache-aside, single flight and load shedding

**Status:** accepted

**Context.** Many people open the dashboard at the same time. The fleet history query reads hundreds of thousands of rows. Ingest can also exceed what the system can store.

**Decision.** Expensive reads use cache-aside in Redis with a short expiry. Each replica also shares one load between identical requests that arrive together. Every key starts with the organisation id.

Each replica accepts 400 samples per second, then answers 429 with `Retry-After`. When its event loop or database pool falls behind, it answers 503 for history and alert lists. The snapshot, the live stream and ingest are not affected by that rule.

**Trade-offs.** History can be ten seconds old. Coalescing works per replica, so three replicas can run the same query three times. Limits per replica are simple and need no Redis, but the total changes when replicas are added.

**Alternatives.** A lock in Redis would give one load across all replicas, but adds a dependency to a path that must work without Redis. A shared rate limiter has the same problem.
