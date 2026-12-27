# ADR 1: The database enforces the rules

**Status:** accepted

**Context.** Events can arrive twice, late or out of order. Several replicas write at once. A check in application code can race with another replica, or a later change can remove it by accident.

**Decision.** Postgres holds the rules that must never break:

- The primary key on machine and sequence stores each sample once.
- A foreign key on organisation and machine together stops a sample being filed under the wrong tenant.
- A partial unique index allows one open alert per machine and rule.

**Trade-offs.** Every insert pays for the key checks. Moving to partitioned tables later needs care, because a unique key must include the partition column.

**Alternatives.** Checking in Redis is faster, but Redis can lose data here. Row-level security would add a second tenant barrier for reads and is the production next step.
