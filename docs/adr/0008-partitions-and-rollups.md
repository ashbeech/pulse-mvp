# ADR 8: Partitioned samples and one-minute rollups

**Status:** accepted

**Context.** 1,000 machines produce 28.8 million samples a day. Deleting old rows one batch at a time leaves dead rows to vacuum. Charts over long ranges would read millions of samples.

**Decision.** `telemetry_samples` is split into 15-minute partitions. The worker creates them two hours ahead and drops them whole after two hours. A sample with an unusual time goes to a default partition, which is cleaned by deleting rows.

Every 20 seconds, the worker summarises recent minutes into `telemetry_rollups`, with the minimum, average, maximum and count. Rollups are kept for 25 hours. The 15-minute chart reads raw samples, and longer ranges read rollups.

**Trade-offs.** Postgres requires the partition column in the unique key, so dedupe now covers machine, sequence and time. A retry repeats all three, so it is still stored once. A reading more than three minutes late is missing from the rollups. Creating a partition briefly locks the table, so it gives up after two seconds and tries again later.

**Alternatives.** TimescaleDB does all of this automatically and would be my first choice for a real product. Doing it by hand here shows what it does.
