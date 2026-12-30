// Concept: prove the constraints in Postgres itself, not in application code.
// Every write runs in a transaction that is rolled back, so the tests do not affect each other.
import { afterAll, describe, expect, inject, it } from 'vitest';
import { and, eq, gte, sql } from 'drizzle-orm';
import {
  alerts, dropExpiredPartitions, ensurePartitions, listPartitions, machineLatest, machines, partitionName, partitionStart, rollUpSamples, runMigrations,
  seed, telemetryRollups, telemetrySamples, users, type Transaction,
} from '@pulse/database';
import { DEMO_ORGANISATIONS, demoMachines, stableUuid, verifyPassword } from '@pulse/platform';
import { openTestDatabase, TEST_SEED } from './test-database.ts';

const { db, close } = await openTestDatabase('schema');
afterAll(close);

const [acme, globex] = DEMO_ORGANISATIONS;
const acmeMachine = demoMachines(acme)[0]!;

async function rolledBack(work: (tx: Transaction) => Promise<void>): Promise<void> {
  const undo = new Error('undo');
  await db.transaction(async (tx) => { await work(tx); throw undo; }).catch((error: unknown) => {
    if (error !== undo) throw error;
  });
}

/** Postgres error codes: 23505 is a unique violation, 23503 a foreign key violation. */
async function errorCode(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    const { code, cause } = error as { code?: string; cause?: { code?: string } };
    return code ?? cause?.code;
  }
}

const sampleRow = (organisationId: string, sequence: number) => ({
  machineId: acmeMachine.id, organisationId, sequence, measuredAt: new Date(), cpuPercent: 40, memoryPercent: 50,
  diskPercent: 60, networkLatencyMs: 10, packetLossPercent: 0, uptimeSeconds: 100,
});

const alertRow = (name: string, resolvedAt: Date | null = null) => ({
  id: stableUuid(name), organisationId: acme.id, machineId: acmeMachine.id, rule: 'cpu_high' as const,
  severity: 'critical' as const, value: 95, openedAt: new Date(), resolvedAt,
});

describe('migrate and seed', () => {
  it('creates 700 Acme and 300 Globex machines, each with a current reading', async () => {
    for (const organisation of DEMO_ORGANISATIONS) {
      expect(await db.$count(machines, eq(machines.organisationId, organisation.id))).toBe(organisation.machineCount);
      expect(await db.$count(machineLatest, eq(machineLatest.organisationId, organisation.id))).toBe(organisation.machineCount);
    }
  });

  it('creates its accounts, and only the Acme admin is an operator', async () => {
    const rows = await db.select().from(users).orderBy(users.email);
    expect(rows.map((user) => [user.email, user.isOperator])).toEqual([
      ['admin@acme.example', true],
      ['admin@globex.example', false],
      ['consultant@pulse.example', false],
      ['viewer@acme.example', false],
      ['viewer@globex.example', false],
    ]);
    expect(await verifyPassword(TEST_SEED.password, rows[0]!.passwordHash)).toBe(true);
  });

  it('backfills history inside the two-hour window, with every value in range', async () => {
    // The oldest age is measured from when the seed ran, so a slow machine cannot change it.
    const result = await db.execute<{ rows: number; oldest: number; newest: number; low: number; high: number }>(sql`
      select count(*)::int as rows,
        extract(epoch from ${inject('seedStartedAt')}::timestamptz - min(measured_at))::float8 as oldest,
        extract(epoch from now() - max(measured_at))::float8 as newest,
        least(min(cpu_percent), min(memory_percent), min(disk_percent))::float8 as low,
        greatest(max(cpu_percent), max(memory_percent), max(disk_percent))::float8 as high
      from telemetry_samples`);
    const stats = result.rows[0]!;
    expect(stats.rows).toBe(239_000);
    expect(stats.oldest).toBeLessThan(7_200);
    expect(stats.newest).toBeGreaterThan(0);
    expect(stats.low).toBeGreaterThanOrEqual(0);
    // Below the alert thresholds, so the seed never triggers an alert.
    expect(stats.high).toBeLessThan(80);
  });

  it('changes nothing when it runs again', async () => {
    const before = await db.$count(telemetrySamples);
    await runMigrations(db);
    expect((await seed(db, TEST_SEED)).backfilledSamples).toBe(0);
    expect(await db.$count(telemetrySamples)).toBe(before);
    expect(await db.$count(users)).toBe(5);
  });
});

describe('constraints', () => {
  it('stores a retried sample once', () =>
    rolledBack(async (tx) => {
      const sample = sampleRow(acme.id, 1);
      await tx.insert(telemetrySamples).values(sample);
      const repeat = await tx.insert(telemetrySamples).values(sample).onConflictDoNothing();
      expect(repeat.rowCount).toBe(0);
      expect(await errorCode(tx.insert(telemetrySamples).values(sample))).toBe('23505');
    }));

  it("refuses a sample that puts one tenant's machine under another tenant", () =>
    rolledBack(async (tx) => {
      expect(await errorCode(tx.insert(telemetrySamples).values(sampleRow(globex.id, 2)))).toBe('23503');
    }));

  it('allows one open alert per machine and rule, and a new one after it resolves', () =>
    rolledBack(async (tx) => {
      await tx.insert(alerts).values([alertRow('resolved-1', new Date()), alertRow('resolved-2', new Date()), alertRow('open-1')]);
      expect(await errorCode(tx.insert(alerts).values(alertRow('open-2')))).toBe('23505');
    }));
});

describe('indexes', () => {
  it('serves machine history from the composite index, already in order', async () => {
    const plan = await db.execute<{ 'QUERY PLAN': string }>(sql`
      explain select measured_at, cpu_percent from telemetry_samples
      where organisation_id = ${acme.id} and machine_id = ${acmeMachine.id} and measured_at > now() - interval '15 minutes'
      order by measured_at desc`);
    const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toMatch(/Index Scan using telemetry_samples_p\d+/);
    // Partitions older than 15 minutes are never opened, and nothing needs sorting or a full read.
    expect(text).toContain('Subplans Removed');
    expect(text).not.toMatch(/Sort\s+\(cost|Seq Scan/);
  });
});

describe('partitions', () => {
  it('puts current samples in time partitions, and nothing in the default one', async () => {
    const { rows } = await db.execute<{ count: number }>(sql`select count(*)::int as count from telemetry_samples_default`);
    expect(rows[0]!.count).toBe(0);
    expect((await listPartitions(db)).length).toBeGreaterThanOrEqual(16);
  });

  it('names a partition after its start time, and reads the name back', () => {
    const start = new Date('2026-12-27T09:15:00Z');
    expect(partitionName(start)).toBe('telemetry_samples_p20261227_0915');
    expect(partitionStart(partitionName(start))).toEqual(start);
    expect(partitionStart('telemetry_samples_default')).toBeNull();
  });

  it('creates and drops whole partitions, and creating twice does nothing', async () => {
    const [from, to] = [new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T01:00:00Z')];
    expect(await ensurePartitions(db, from, to)).toBe(4);
    expect(await ensurePartitions(db, from, to)).toBe(0);
    await db.insert(telemetrySamples).values({ ...sampleRow(acme.id, 5), measuredAt: new Date('2020-01-01T00:20:00Z') });
    const before = await db.$count(telemetrySamples);
    expect(await dropExpiredPartitions(db, new Date('2020-01-01T00:45:00Z'))).toEqual(
      ['0000', '0015', '0030'].map((time) => `telemetry_samples_p20200101_${time}`),
    );
    expect(await db.$count(telemetrySamples)).toBe(before - 1);
    await dropExpiredPartitions(db, to);
  });

  it('carries on when early samples already sit in the default partition', async () => {
    const at = new Date('2021-01-01T00:05:00Z');
    await db.insert(telemetrySamples).values({ ...sampleRow(acme.id, 6), measuredAt: at });
    expect(await ensurePartitions(db, at, new Date('2021-01-01T00:20:00Z'))).toBe(1);
    await db.delete(telemetrySamples).where(eq(telemetrySamples.measuredAt, at));
    await dropExpiredPartitions(db, new Date('2021-01-01T01:00:00Z'));
  });
});

describe('rollups', () => {
  it('keeps the average and the extremes, and gives the same result when it runs again', async () => {
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 120_000);
    const machineId = demoMachines(acme)[5]!.id;
    const where = and(eq(telemetryRollups.machineId, machineId), eq(telemetryRollups.bucketAt, minute));
    await db.delete(telemetrySamples).where(and(eq(telemetrySamples.machineId, machineId), gte(telemetrySamples.measuredAt, minute)));
    await db.delete(telemetryRollups).where(where);
    const spike = [20, 98, 32].map((cpuPercent, i) => ({
      ...sampleRow(acme.id, 100 + i), machineId, cpuPercent, measuredAt: new Date(minute.getTime() + 1_000 * (i + 1)),
    }));
    await db.insert(telemetrySamples).values(spike);
    await rollUpSamples(db);
    await rollUpSamples(db);
    expect(await db.select().from(telemetryRollups).where(where)).toMatchObject([{ samples: 3, cpuMin: 20, cpuAvg: 50, cpuMax: 98 }]);

    // Raw samples expire before rollups do. A partly expired minute must not overwrite the complete one.
    await db.delete(telemetrySamples).where(and(eq(telemetrySamples.machineId, machineId), eq(telemetrySamples.sequence, 101)));
    await rollUpSamples(db);
    expect(await db.select().from(telemetryRollups).where(where)).toMatchObject([{ samples: 3, cpuMax: 98 }]);
  });
});
