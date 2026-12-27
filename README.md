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
```

pnpm downloads Node 26 for this project on install. Your global Node does not change. Integration tests need the containers running, and use their own `pulse_test` database.

## Demo accounts

| Email | Organisation | Role |
| --- | --- | --- |
| `admin@acme.example` | Acme, 700 machines | Admin, can use the Engineering Lab |
| `viewer@acme.example` | Acme | Viewer |
| `admin@globex.example` | Globex, 300 machines | Admin |
| `viewer@globex.example` | Globex | Viewer |

The password for all four is `DEMO_PASSWORD` in `.env`.

## Read it

Start with the [walkthrough](docs/00-walkthrough.md).

- [Architecture](docs/01-architecture.md)
- [Phase 1: foundations](docs/phases/phase-1.md)
- [Phase 2: event pipeline](docs/phases/phase-2.md)
- [Phase 3: live dashboard](docs/phases/phase-3.md)
- [Phase 4: scale-out and degradation](docs/phases/phase-4.md)
- [Phase 5: Engineering Lab](docs/phases/phase-5.md)
- Decisions: [constraints in the database](docs/adr/0001-database-enforces-invariants.md), [stateless sessions](docs/adr/0002-stateless-encrypted-sessions.md), [transactional outbox](docs/adr/0003-transactional-outbox.md), [Streams and Pub/Sub](docs/adr/0004-streams-and-pubsub.md), [SSE with replay](docs/adr/0005-sse-with-replay.md), [caching and load shedding](docs/adr/0006-caching-and-load-shedding.md), [the Lab and Docker access](docs/adr/0007-lab-and-docker-access.md)
