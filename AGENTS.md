# Rules for working in this repo

PULSE is a real-time endpoint monitoring demo. 1,000 simulated machines send telemetry through an event pipeline to a live dashboard, and an Engineering Lab breaks parts of it on purpose. The code is also meant to be read and explained, so clear beats clever.

Read [docs/01-architecture.md](docs/01-architecture.md) before changing how data flows. The reasons behind these rules are in [docs/adr](docs/adr). If a task needs a rule broken, stop and ask, then record the decision in a new ADR.

`pnpm test` checks the rules that can be read from the source, in [tests/architecture/rules.test.ts](tests/architecture/rules.test.ts). If one fails, fix the code. Do not add an exception to the test without asking.

## Where code goes

| Path | Holds | May import from `@pulse/*` |
| --- | --- | --- |
| `packages/contracts` | Zod schemas and types shared by server and browser | nothing |
| `packages/platform` | Config, Redis, sessions, logs, metrics, tracing | nothing |
| `packages/database` | Schema, migrations, partitions, rollups, seed | contracts, platform |
| `apps/api` | HTTP, ingest, SSE gateway. Three replicas | contracts, platform, database |
| `apps/worker` | Two processes: relay, and worker (alerts, fanout, sweeps) | contracts, platform, database |
| `apps/lab`, `apps/simulator`, `apps/agent` | Fault injection, fake machines, a real machine | contracts, platform |
| `apps/web` | React dashboard | contracts only |

- Import a package by its name, never by a path inside it. Apps never import each other. Tests may import an app through its `exports`.
- In the API, routes validate and check access, services decide, repositories hold the SQL. A route may call a repository directly when there is nothing to decide, as `apps/api/src/routes/alerts.ts` does.
- Create dependencies in `apps/api/src/app.ts` or a `main` file and pass them in. No module-level connections.

## Rules that must not break

### Tenants

1. The organisation id comes from the session or the agent's credential. Never read it from a query, path or body. The one exception is `/api/auth/switch`, which checks membership first.
2. Every API query on tenant data filters by organisation id. Repository functions take it as an argument with no default. The worker handles all organisations, so there each event and row it writes carries the id of the organisation it belongs to.
3. Another tenant's resource gets the same 404 as one that does not exist.
4. Every tenant cache key and coalescing key includes the organisation id. Add cache entries in `apps/api/src/cache/keys.ts`.
5. A new table with tenant data has `organisation_id`. If it refers to a machine, use the composite foreign key on organisation and machine.

### Events

6. Write an event to `outbox_events` in the same transaction as the change it describes. The code making the change never publishes to Redis itself. Only the relay writes to the main stream, and only fanout writes to the organisation streams and channels.
7. Delivery is at least once. Every consumer must be safe to run twice with the same entries, and every browser update must be safe to apply twice.
8. Order by the machine's `sequence`, never by arrival time or clock time. Current state only moves forward.
9. Acknowledge a stream entry after its work is saved. A dependency being down is not a bad event: make everything wait, and dead-letter only an event that fails while the dependencies are up.
10. Only telemetry may be merged down to the newest reading. Alerts and offline events are always delivered.
11. Events are strict objects, and old ones are still in the outbox and streams during a deploy. A new field must be optional.

### Failure and load

12. Redis may be down at any time. Login, ingest and reads keep working without it. Treat a Redis error on a read as a cache miss.
13. History queries use the `reporting` pool. Ingest and the snapshot use the main pool. Do not mix them.
14. A new read the page can live without calls `admission.nonEssential()`. Ingest, the snapshot and the live stream are never shed by that rule.
15. Everything has a limit: batch size, queue, buffer, query rows, retries, timeouts. Clients that exist in large numbers, such as browsers and simulated machines, retry with backoff and jitter so they do not all return at once.
16. Sort rows before locking several of them, as ingest does, so overlapping batches cannot deadlock.
17. State kept in an API replica must be safe to lose and correct with three copies. Shared state belongs in Postgres.

### Security

18. `apps/lab` and `docker-proxy` are for local use only. Never add them to `docker-compose.cloud.yml`. Never mount the Docker socket anywhere else, and never widen the proxy's three calls or the Lab's three services.
19. Published ports bind to `127.0.0.1` in `docker-compose.yml`. Only Nginx serves browsers.
20. Never log or return a secret, a token or a rejected value. Store tokens as hashes.
21. Do not loosen the content security policy. `apps/web/src/zod-config.ts` stays the first import in `main.tsx` because of it.

## Code style

- The first line of every source file is a `// Concept:` comment, two lines in most files. It names the idea the file shows and why it matters. Other comments explain why, not what.
- Node runs the TypeScript directly, with no build step. Use `.ts` in import paths, `import type` for types, and no enums, namespaces or constructor parameter properties.
- No `any`, no `@ts-ignore`, no `console`. Use the pino logger.
- Validate input once, at the boundary, with a schema: `parseRequest` in the API, `request` in the web app. Trust the types after that.
- Throw `AppError` for expected failures. Its codes live in `packages/contracts`.
- Read environment variables through `loadConfig`. Operating limits go in `TUNING` in `packages/platform/src/config.ts`, and Redis names in `redisKeys`.
- British spelling, as in `organisation`.
- Prefer deleting to adding. No new dependency, service or abstraction without a need you can point to today.

### Web

- TanStack Query holds data the browser asks for. The Zustand store in `src/live` holds data the server pushes. Do not copy one into the other, except through `applySnapshot`.
- A table cell subscribes to the one value it shows. Do not subscribe a list to every machine. Live events go through `EventBuffer`.
- Colours come from the CSS variables in `styles.css`. Status is never shown by colour alone.

## Common changes

**Add an event type.** Add it to `PulseEventSchema`, write it through the outbox, then handle it in `applyEvent` in the live store. Test it delivered twice.

**Change the database.** Edit `packages/database/src/schema.ts`, run `pnpm db:generate`, and read the SQL. Never edit a migration that is committed. Partitions are written by hand, because Drizzle cannot describe them. On a big table, add keys and indexes after copying rows.

**Add a read endpoint.** Contract, repository, service, route. Call `sessions.require` first. Add a tenant isolation test in `tests/integration/api.test.ts`.

**Add a package or an app.** Add its `package.json` and source to `infrastructure/docker/node.Dockerfile`, or the image will not contain it. `tsconfig.json` lists each app by name, so add it there too.

## Commands

| Command | Needs |
| --- | --- |
| `pnpm typecheck` | nothing |
| `pnpm test` | nothing |
| `pnpm exec vitest run --project unit <file>` | nothing |
| `pnpm test:integration` | `docker compose up -d postgres redis` |
| `pnpm test:e2e` | the whole stack, Google Chrome |
| `docker compose up --build -d --wait` | `.env`. Also how a code change reaches the running stack |
| `pnpm --filter @pulse/web dev` | the whole stack. Serves the page on port 5173 |

- The app is at `http://localhost:8088`.
- Start tools with `pnpm`, which picks Node 26. The global `node` may be older and fail.
- Integration tests use their own `pulse_test*` databases and Redis prefixes. Never point a test at the `pulse` database.
- `docker compose down -v` deletes the demo's data. Ask first.

## Before you say it is done

1. `pnpm typecheck` and `pnpm test` pass.
2. `pnpm test:integration` passes if you touched the API, the worker, the database or Redis.
3. `pnpm test:e2e` passes if you touched the web app, Nginx or the live stream. Rebuild the stack first, or it tests the old code.
4. New behaviour has a test, including its failure case.
5. The docs still match. `docs/03-measured-results.md` holds measured numbers only. Never estimate one.

Commit only when asked.
