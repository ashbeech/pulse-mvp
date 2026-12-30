# PULSE

A small real-time endpoint monitoring platform. It shows how telemetry from 1,000 simulated machines moves through an event-driven backend to a live dashboard, and what happens when parts of that system fail.

It includes an Engineering Lab that stops real containers and applies real load, so you can watch the system degrade and recover. This is an independent demonstration.

## Run it

You need Docker with Compose, and pnpm 10.

```bash
cp .env.example .env
docker compose up --build -d --wait
open http://localhost:8088
```

The first build takes a few minutes. Setup then loads two organisations, 1,000 machines and two hours of history.

Postgres is on `127.0.0.1:55432` and Redis on `127.0.0.1:56379`. Neither accepts connections from the network.

## Test it

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm test:load steady
```

pnpm downloads Node 26 for this project on install. Your global Node does not change. Integration tests need Postgres and Redis running, and use their own `pulse_test` databases. The browser tests need the whole stack and Google Chrome. The load tests run k6 in Docker. Use `spike` instead of `steady` for the spike test.

GitHub Actions runs everything except the load tests on every pull request and every push to `main`. See [`ci.yml`](.github/workflows/ci.yml).

## Demo accounts

| Email | Organisation | Role |
| --- | --- | --- |
| `admin@acme.example` | Acme, 700 machines | Admin, can use the Engineering Lab |
| `viewer@acme.example` | Acme | Viewer |
| `admin@globex.example` | Globex, 300 machines | Admin |
| `viewer@globex.example` | Globex | Viewer |
| `consultant@pulse.example` | Both, with a switcher in the header | Viewer |

The password for all of them is `DEMO_PASSWORD` in `.env`.

## Read it

Start with the [walkthrough](docs/00-walkthrough.md).

- [Architecture](docs/01-architecture.md)
- [Rules for changing the code](AGENTS.md), for people and coding agents
- [Phase 1: foundations](docs/phases/phase-1.md)
- [Phase 2: event pipeline](docs/phases/phase-2.md)
- [Phase 3: live dashboard](docs/phases/phase-3.md)
- [Phase 4: scale-out and degradation](docs/phases/phase-4.md)
- [Phase 5: Engineering Lab](docs/phases/phase-5.md)
- [Phase 7: history, tracing and a real agent](docs/phases/phase-7.md)
- [Measured results](docs/03-measured-results.md), [limitations](docs/04-limitations.md) and [cloud deployment](docs/05-cloud-deploy.md)
- Decisions: [constraints in the database](docs/adr/0001-database-enforces-invariants.md), [stateless sessions](docs/adr/0002-stateless-encrypted-sessions.md), [transactional outbox](docs/adr/0003-transactional-outbox.md), [Streams and Pub/Sub](docs/adr/0004-streams-and-pubsub.md), [SSE with replay](docs/adr/0005-sse-with-replay.md), [caching and load shedding](docs/adr/0006-caching-and-load-shedding.md), [the Lab and Docker access](docs/adr/0007-lab-and-docker-access.md), [partitions and rollups](docs/adr/0008-partitions-and-rollups.md)
