# Measured results

Measured on 2026-12-27 on a MacBook with an M1 Pro and 16 GB of memory. Everything ran inside Colima with 4 CPUs and 6 GiB, including the load generator, which was limited to 1 CPU. 1,000 machines were reporting the whole time.

These numbers describe this laptop. They do not show how many users the design could serve in production, and nothing here supports a claim of 10,000 users.

## Dashboard stampede

200 connections request the same 15-minute fleet history for 10 seconds. The runs alternate between the two settings, and each waits until the database is idle. "Protection" means the cache, coalescing and admission control.

| Protection | Run | Answered | Per second | History queries | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Off | 1 | 780 | 77 | 980 | 2,423 ms | 2,739 ms | 2,981 ms |
| Off | 2 | 857 | 85 | 1,057 | 2,249 ms | 2,565 ms | 2,615 ms |
| Off | 3 | 521 | 52 | 721 | 3,584 ms | 4,126 ms | 4,229 ms |
| On | 1 | 150,183 | 14,809 | 3 | 11 ms | 30 ms | 47 ms |
| On | 2 | 173,593 | 17,280 | 3 | 10 ms | 25 ms | 39 ms |
| On | 3 | 182,258 | 18,087 | 3 | 9 ms | 23 ms | 37 ms |

No request failed or was refused in any run. With protection on, there were 3 history queries, which is one per replica. With it off, there are more queries than answers, because 200 requests were still running when the test ended.

## Overload

The same 200 connections with the cache and coalescing off and admission control on, for 15 seconds. This stands for a load that caching cannot absorb.

| Measure | Result |
| --- | --- |
| History requests refused with 503 | 78,506 |
| History requests answered | 302 |
| Snapshot requests at the same time | 733 answered, 0 failed, p95 219 ms |

## Failure and recovery

40 live streams were open through Nginx.

| Event | Result |
| --- | --- |
| One API replica stopped | 13 streams reconnected. The slowest took 1.01 seconds. None needed a new snapshot |
| Redis stopped for about 7 seconds | All 40 streams were told. 2,300 events waited in Postgres and all were published within 4 seconds of the restart |
| Worker stopped for about 5 seconds | 1,700 events waited in the stream. The backlog was gone within 3 seconds of the restart |

After each test, every client had current readings for all 700 machines.

## Run it yourself

```bash
docker compose up -d --wait
node scripts/measure.mjs 3
node scripts/measure-reconnect.mjs 20
```

The first script takes about two minutes. While the second one runs, stop a replica in another terminal with `docker stop pulse-mvp-api-2`. Start it again afterwards with `docker start pulse-mvp-api-2`.
