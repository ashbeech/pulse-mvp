# ADR 1: The database enforces the rules

**Status:** accepted

**Context.** Events can arrive twice, late or out of order. Several replicas write at once. A check in application code can race with another replica, or a later change can remove it by accident.

**Decision.** Postgres holds the rules that must never break:

- The primary key on machine, sequence and time stores a retried sample once. Time is included because the table is [partitioned](0008-partitions-and-rollups.md) by it.
- A foreign key on organisation and machine together stops a sample being filed under the wrong tenant.
- A partial unique index allows one open alert per machine and rule.

**Trade-offs.** Every insert pays for the key checks. The checks also slow down a bulk load, so a large migration adds them after copying the rows.

**Alternatives.** Checking in Redis is faster, but Redis can lose data here. Row-level security would add a second tenant barrier for reads and is the production next step.
