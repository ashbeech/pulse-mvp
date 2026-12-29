# Limitations

What this demo does not do, and what production would need.

## Reliability

| In this demo | In production |
| --- | --- |
| One Postgres, one Redis, one Nginx. Each is a single point of failure | Replicated managed services and more than one load balancer |
| One worker and one relay. If one stops, work waits | Several of each, with work divided by machine so that order is kept |
| A worker down for more than about ten minutes misses trimmed events | Longer retention, or a broker such as Kafka |
| A hard Redis crash can lose about one second of events | Synchronous replication |
| The Lab stops services cleanly. It does not simulate a crash or a slow network | Tests that kill processes and add delay |

## Security

| In this demo | In production |
| --- | --- |
| A session cannot be revoked before its eight hours end | Shorter sessions and a revocation check |
| Isolation is in the queries and foreign keys | Row-level security in Postgres as a second barrier |
| Login limits are counted per replica | Shared counters, single sign-on and multi-factor login |
| Services share one internal token | Mutual TLS or a workload identity for each service |
| The simulator uses one token for each organisation | A token for every machine, as the real agent already has |
| Secrets are in a `.env` file | A secrets manager with rotation |
| No audit log | A record of sign-ins, enrolments and Lab actions |

## Data

| In this demo | In production |
| --- | --- |
| Raw samples for two hours, one-minute rollups for 25 | Longer tiers, with hourly rollups after that |
| Readings more than three minutes late are missing from rollups | A longer window, or recalculation when late data arrives |
| Two fixed alert rules | Rules per customer, with notifications and acknowledgement |
| Charts for ranges over 15 minutes can lag by about 90 seconds | Recent raw samples joined to the rollups |

## Measurement

- Every number comes from one laptop that ran the system and the load generator together.
- Nothing here has been tested with 10,000 users.
- Tracing records about one ingest batch in twenty.
- The Lab's per-replica percentiles are estimates from histogram buckets. The load results use exact times.

## Not done

- The [cloud version](05-cloud-deploy.md) runs on one server and has not been load tested.
- The Lab page in the cloud version is a simulation. Its shapes follow a recorded local run, but its numbers are not measurements. Only the local Lab breaks real services.
