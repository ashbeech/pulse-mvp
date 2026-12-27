# Measured results

Measured on 2026-12-27 on a MacBook with an M1 Pro and 16 GB of memory. Everything ran inside Colima with 4 CPUs and 6 GiB, including the load generator, which was limited to 1 CPU. 1,000 machines were reporting the whole time.

The laptop was also running other apps, with a load average between 12 and 18, so results vary between runs. Every run is listed, including the poor ones. Close other apps before measuring.

These numbers describe this laptop. They do not show how many users the design could serve in production, and nothing here supports a claim of 10,000 users.

## Dashboard stampede

200 connections request the same 15-minute fleet history for 10 seconds. The runs alternate between the two settings, and each waits until the database is idle. "Protection" means the cache, coalescing and admission control.

| Protection | Run | Answered | Refused | Failed | Per second | History queries | p50 | p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Off | 1 | 577 | 0 | 0 | 57 | 777 | 3,139 ms | 4,066 ms |
| Off | 2 | 838 | 0 | 0 | 83 | 1,038 | 2,281 ms | 2,659 ms |
| Off | 3 | 268 | 0 | 112 | 36 | 580 | 3,609 ms | 5,530 ms |
| On | 1 | 88,901 | 0 | 0 | 8,602 | 3 | 17 ms | 57 ms |
| On | 2 | 13,077 | 1,789 | 0 | 1,394 | 3 | 95 ms | 422 ms |
| On | 3 | 105,182 | 0 | 0 | 10,407 | 3 | 15 ms | 44 ms |

What holds in every run:

- With protection on, 3 history queries reached Postgres, one for each replica. With it off, there were between 580 and 1,038.
- The slowest run with protection on answered 15 times as many requests as the fastest run with it off.

"Per second" counts every response, including refusals and failures. With protection off, there are more queries than answers, because 200 requests were still running when the test ended.

In run 2 with protection on, the laptop was short of CPU. The event loop fell behind, and the replicas refused some requests to protect the rest.

An earlier set, taken when the laptop was quieter and before history was partitioned, reached 150,183 to 182,258 answers per run with protection on, and 521 to 857 with it off.

## Overload

The same 200 connections with the cache and coalescing off and admission control on, for 15 seconds. This stands for a load that caching cannot absorb.

| Measure | Result |
| --- | --- |
| History requests refused with 503 | 58,857 |
| History requests answered | 406 |
| Snapshot requests at the same time | 594 answered, 0 failed, p95 272 ms |

## k6

Each virtual user opens the dashboard, which is four requests. Tracing was on during these runs.

| Test | Requests | Not answered with 200 | p95 | Targets |
| --- | --- | --- | --- | --- |
| Steady: 10 dashboards per second for 40 seconds | 1,605 | 2 | 22 ms | Passed |
| Spike: from 10 to 200 dashboards per second and back | 16,037 | 159 | 389 ms | Passed |

## Render pressure

40,000 synthetic updates per second on a grid of 300 cells, in Chrome.

| Batching | Frames per second | Updates applied per second | Cell renders per second |
| --- | --- | --- | --- |
| Every 100 ms | 60 | 39,351 | 2,951 |
| Off | 17 | 18,184 | 18,184 |

At 5,000 updates per second, both settings held 60 frames. Batching matters when the load is high.

## Cold start

`docker compose up --build -d --wait` took 39 seconds with no data and the images already built.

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
tests/load/run.sh steady
tests/load/run.sh spike
```

The first script takes about two minutes. While the second one runs, stop a replica in another terminal with `docker stop pulse-mvp-api-2`. Start it again afterwards with `docker start pulse-mvp-api-2`.
