// Concept: a repeatable seed. It can run on every startup, because each insert tolerates existing rows.
// It also backfills two hours of samples and a day of rollups, so charts and the cache comparison have real data at once.
import { sql } from 'drizzle-orm';
import { DEMO_ORGANISATIONS, demoMachines, hashAgentToken, hashPassword, stableUuid, TUNING } from '@pulse/platform';
import type { Database } from './client.ts';
import { ensurePartitions } from './partitions.ts';
import { rollUpSamples } from './rollups.ts';
import { agentTokens, machines, memberships, organisations, users } from './schema.ts';

const BACKFILL_STEP_SECONDS = 30;

export type SeedOptions = { password: string; agentTokens: { acme: string; globex: string; enrolment: string } };
const accounts = [
  ...DEMO_ORGANISATIONS.flatMap((organisation) =>
    (['admin', 'viewer'] as const).map((role) => ({
      id: stableUuid(`user:${organisation.slug}:${role}`),
      email: `${role}@${organisation.slug}.example`,
      isOperator: organisation.slug === 'acme' && role === 'admin',
      organisationIds: [organisation.id],
      role,
    })),
  ),
  // Works for both customers, to show switching between organisations.
  {
    id: stableUuid('user:consultant'),
    email: 'consultant@pulse.example',
    isOperator: false,
    organisationIds: DEMO_ORGANISATIONS.map((organisation) => organisation.id),
    role: 'viewer' as const,
  },
];

export type SeedResult = { machines: number; backfilledSamples: number };

export async function seed(db: Database, options: SeedOptions): Promise<SeedResult> {
  const fleet = DEMO_ORGANISATIONS.flatMap(demoMachines);
  const passwordHash = await hashPassword(options.password);

  const now = Date.now();
  await ensurePartitions(db, new Date(now - TUNING.retention.rawMs), new Date(now + TUNING.partitions.aheadMs));

  return db.transaction(async (tx) => {
    await tx
      .insert(organisations)
      .values(DEMO_ORGANISATIONS.map(({ id, slug, name }) => ({ id, slug, name })))
      .onConflictDoNothing();

    await tx
      .insert(users)
      .values(accounts.map(({ id, email, isOperator }) => ({ id, email, isOperator, passwordHash })))
      // Update rather than skip, so changing the value in .env takes effect on the next start.
      .onConflictDoUpdate({ target: users.id, set: { passwordHash: sql`excluded.password_hash` } });

    await tx
      .insert(memberships)
      .values(accounts.flatMap(({ id, organisationIds, role }) => organisationIds.map((organisationId) => ({ userId: id, organisationId, role }))))
      .onConflictDoNothing();

    await tx
      .insert(agentTokens)
      .values([
        ...DEMO_ORGANISATIONS.map((organisation) => ({
          id: stableUuid(`agent-token:${organisation.slug}`),
          organisationId: organisation.id,
          kind: 'fleet' as const,
          label: 'Demo simulator',
          tokenHash: hashAgentToken(options.agentTokens[organisation.slug]),
        })),
        {
          id: stableUuid('agent-token:enrolment'),
          organisationId: DEMO_ORGANISATIONS[0].id,
          kind: 'enrolment' as const,
          label: 'Agent enrolment',
          tokenHash: hashAgentToken(options.agentTokens.enrolment),
        },
      ])
      .onConflictDoUpdate({ target: agentTokens.id, set: { tokenHash: sql`excluded.token_hash` } });

    await tx.insert(machines).values(fleet).onConflictDoNothing();
    return { machines: fleet.length, backfilledSamples: await backfill(tx) };
  });
}

/**
 * Generates history inside Postgres, which is far quicker than sending 240,000 rows from Node.
 * Skipped when recent samples exist. Sequences are the sample time in ms, so live samples always sort after them.
 */
async function backfill(tx: Pick<Database, 'execute'>): Promise<number> {
  const windowSeconds = TUNING.retention.rawMs / 1_000;
  const recent = await tx.execute(
    sql`select 1 from telemetry_samples where received_at > now() - make_interval(secs => ${windowSeconds}) limit 1`,
  );
  if (recent.rows.length > 0) return 0;

  const inserted = await tx.execute(sql`
    insert into telemetry_samples (
      machine_id, organisation_id, sequence, measured_at, received_at, cpu_percent, memory_percent,
      disk_percent, network_latency_ms, packet_loss_percent, uptime_seconds
    )
    select
      m.id, m.organisation_id, floor(extract(epoch from t.at) * 1000)::bigint, t.at, t.at,
      -- Two waves with a different phase per machine. Smooth, like the live simulator.
      round((35 + 18 * sin(t.n / 23.0 + p.phase) + 7 * sin(t.n / 5.0 + p.phase * 3))::numeric, 1),
      round((55 + 14 * sin(t.n / 71.0 + p.phase * 2))::numeric, 1),
      round((40 + 6 * p.phase)::numeric, 1),
      round((20 + 9 * sin(t.n / 17.0 + p.phase))::numeric, 1),
      0,
      86400 + t.n * ${BACKFILL_STEP_SECONDS}::integer
    from machines m
    cross join lateral (select (abs(hashtext(m.id::text)::bigint) % 628) / 100.0 as phase) p
    cross join lateral (
      select n, now() - make_interval(secs => ${windowSeconds}::integer - n * ${BACKFILL_STEP_SECONDS}::integer) as at
      from generate_series(1, ${windowSeconds / BACKFILL_STEP_SECONDS}::integer - 1) as n
    ) t
    on conflict do nothing
  `);

  // The fleet page needs a current row per machine. The offline sweep corrects any that never report.
  await tx.execute(sql`
    insert into machine_latest (
      machine_id, organisation_id, sequence, measured_at, received_at, cpu_percent, memory_percent,
      disk_percent, network_latency_ms, packet_loss_percent, uptime_seconds
    )
    select distinct on (machine_id)
      machine_id, organisation_id, sequence, measured_at, received_at, cpu_percent, memory_percent,
      disk_percent, network_latency_ms, packet_loss_percent, uptime_seconds
    from telemetry_samples
    order by machine_id, sequence desc
    on conflict (machine_id) do nothing
  `);
  // Older history exists only as rollups, one per ten minutes. The two hours of samples are rolled up normally.
  await tx.execute(sql`
    insert into telemetry_rollups
      (machine_id, organisation_id, bucket_at, samples, cpu_min, cpu_avg, cpu_max, memory_min, memory_avg, memory_max, latency_avg, latency_max)
    select m.id, m.organisation_id, t.at, 20, v.cpu - 6, v.cpu, v.cpu + 6, v.memory - 1, v.memory, v.memory + 1, v.latency, v.latency + 5
    from machines m
    cross join lateral (select (abs(hashtext(m.id::text)::bigint) % 628) / 100.0 as phase) p
    cross join lateral (
      select n, date_trunc('minute', now()) - make_interval(mins => n * 10) as at from generate_series(13, 143) as n
    ) t
    cross join lateral (
      select 35 + 18 * sin(t.n / 9.0 + p.phase) as cpu, 55 + 14 * sin(t.n / 31.0 + p.phase * 2) as memory, 20 + 9 * sin(t.n / 7.0 + p.phase) as latency
    ) v
    on conflict do nothing
  `);
  await rollUpSamples(tx);
  return inserted.rowCount ?? 0;
}
