// Concept: the database enforces the rules the code relies on. Dedupe, tenant ownership and
// "one open alert per rule" are constraints here, so a bug in a service cannot break them.
import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp,
  unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';
import type { PulseEvent } from '@pulse/contracts';

export const userRole = pgEnum('user_role', ['admin', 'viewer']);
export const machineKind = pgEnum('machine_kind', ['workstation', 'vdi']);
export const connectionStatus = pgEnum('connection_status', ['online', 'offline']);
export const alertRule = pgEnum('alert_rule', ['cpu_high', 'memory_high']);
export const agentTokenKind = pgEnum('agent_token_kind', ['fleet', 'machine', 'enrolment']);
export const alertSeverity = pgEnum('alert_severity', ['warning', 'critical']);

const time = (name: string) => timestamp(name, { withTimezone: true });

export const organisations = pgTable('organisations', {
  id: uuid().primaryKey(),
  slug: text().notNull().unique(),
  name: text().notNull(),
});

export const users = pgTable('users', {
  id: uuid().primaryKey(),
  email: text().notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  isOperator: boolean('is_operator').notNull().default(false),
});

/** One person can belong to several organisations, with a different role in each. */
export const memberships = pgTable(
  'memberships',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    organisationId: uuid('organisation_id').notNull().references(() => organisations.id),
    role: userRole().notNull(),
  },
  (table) => [primaryKey({ name: 'memberships_pkey', columns: [table.userId, table.organisationId] })],
);

export const machines = pgTable(
  'machines',
  {
    id: uuid().primaryKey(),
    organisationId: uuid('organisation_id').notNull().references(() => organisations.id),
    hostname: text().notNull(),
    kind: machineKind().notNull(),
    os: text().notNull(),
    location: text().notNull(),
    cpuCores: integer('cpu_cores').notNull(),
    memoryGb: integer('memory_gb').notNull(),
  },
  (table) => [
    // The target of the composite foreign keys below.
    unique('machines_organisation_id_id_key').on(table.organisationId, table.id),
    unique('machines_organisation_id_hostname_key').on(table.organisationId, table.hostname),
  ],
);

/**
 * A `fleet` token reports for any machine in its organisation, like a site gateway. A `machine` token reports for
 * one machine only. An `enrolment` token cannot report at all. It can only register a machine and get its token.
 */
export const agentTokens = pgTable(
  'agent_tokens',
  {
    id: uuid().primaryKey(),
    organisationId: uuid('organisation_id').notNull().references(() => organisations.id),
    kind: agentTokenKind().notNull().default('fleet'),
    machineId: uuid('machine_id'),
    label: text().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    revokedAt: time('revoked_at'),
  },
  (table) => [
    foreignKey({
      name: 'agent_tokens_machine_fk',
      columns: [table.organisationId, table.machineId],
      foreignColumns: [machines.organisationId, machines.id],
    }),
    check('agent_tokens_machine_matches_kind', sql`(${table.kind} = 'machine') = (${table.machineId} is not null)`),
  ],
);

const readings = {
  sequence: bigint({ mode: 'number' }).notNull(),
  measuredAt: time('measured_at').notNull(),
  receivedAt: time('received_at').notNull().defaultNow(),
  cpuPercent: real('cpu_percent').notNull(),
  memoryPercent: real('memory_percent').notNull(),
  diskPercent: real('disk_percent').notNull(),
  networkLatencyMs: real('network_latency_ms').notNull(),
  packetLossPercent: real('packet_loss_percent').notNull(),
  uptimeSeconds: integer('uptime_seconds').notNull(),
};

/** Read model: one row per machine, so the fleet page never searches history. */
export const machineLatest = pgTable(
  'machine_latest',
  {
    machineId: uuid('machine_id').primaryKey(),
    organisationId: uuid('organisation_id').notNull(),
    status: connectionStatus().notNull().default('online'),
    ...readings,
  },
  (table) => [
    index('machine_latest_organisation_idx').on(table.organisationId),
    foreignKey({
      name: 'machine_latest_machine_fk',
      columns: [table.organisationId, table.machineId],
      foreignColumns: [machines.organisationId, machines.id],
    }),
  ],
);

/**
 * Split into 15-minute partitions by `measured_at`. Old history is removed by dropping a partition, which is instant
 * and leaves nothing to vacuum. The migration creates the partitions, because Drizzle cannot describe them.
 */
export const telemetrySamples = pgTable(
  'telemetry_samples',
  {
    machineId: uuid('machine_id').notNull(),
    organisationId: uuid('organisation_id').notNull(),
    ...readings,
  },
  (table) => [
    // The dedupe constraint. Postgres requires the partition column in it. A retry repeats all three values.
    primaryKey({ name: 'telemetry_samples_pkey', columns: [table.machineId, table.sequence, table.measuredAt] }),
    // nullsFirst matches a plain ORDER BY ... DESC, so Postgres can read rows in order without sorting.
    index('telemetry_samples_history_idx').on(table.organisationId, table.machineId, table.measuredAt.desc().nullsFirst()),
    index('telemetry_samples_received_idx').on(table.receivedAt),
    foreignKey({
      name: 'telemetry_samples_machine_fk',
      columns: [table.organisationId, table.machineId],
      foreignColumns: [machines.organisationId, machines.id],
    }),
  ],
);

/** One row per machine and minute. Long ranges read these instead of raw samples, and they outlive them. */
export const telemetryRollups = pgTable(
  'telemetry_rollups',
  {
    machineId: uuid('machine_id').notNull(),
    organisationId: uuid('organisation_id').notNull(),
    bucketAt: time('bucket_at').notNull(),
    samples: integer().notNull(),
    cpuMin: real('cpu_min').notNull(),
    cpuAvg: real('cpu_avg').notNull(),
    cpuMax: real('cpu_max').notNull(),
    memoryMin: real('memory_min').notNull(),
    memoryAvg: real('memory_avg').notNull(),
    memoryMax: real('memory_max').notNull(),
    latencyAvg: real('latency_avg').notNull(),
    latencyMax: real('latency_max').notNull(),
  },
  (table) => [
    primaryKey({ name: 'telemetry_rollups_pkey', columns: [table.machineId, table.bucketAt] }),
    index('telemetry_rollups_organisation_idx').on(table.organisationId, table.bucketAt),
    index('telemetry_rollups_bucket_idx').on(table.bucketAt),
    foreignKey({
      name: 'telemetry_rollups_machine_fk',
      columns: [table.organisationId, table.machineId],
      foreignColumns: [machines.organisationId, machines.id],
    }),
  ],
);

export const alerts = pgTable(
  'alerts',
  {
    id: uuid().primaryKey(),
    organisationId: uuid('organisation_id').notNull(),
    machineId: uuid('machine_id').notNull(),
    rule: alertRule().notNull(),
    severity: alertSeverity().notNull(),
    value: real().notNull(),
    openedAt: time('opened_at').notNull(),
    resolvedAt: time('resolved_at'),
  },
  (table) => [
    uniqueIndex('alerts_one_open_per_rule').on(table.machineId, table.rule).where(sql`${table.resolvedAt} is null`),
    index('alerts_organisation_opened_idx').on(table.organisationId, table.openedAt.desc().nullsFirst()),
    foreignKey({
      name: 'alerts_machine_fk',
      columns: [table.organisationId, table.machineId],
      foreignColumns: [machines.organisationId, machines.id],
    }),
  ],
);

/** The relay deletes a row in the transaction that publishes it, so the row count is the outbox depth. */
export const outboxEvents = pgTable('outbox_events', {
  id: bigserial({ mode: 'number' }).primaryKey(),
  organisationId: uuid('organisation_id').notNull().references(() => organisations.id),
  event: jsonb().$type<PulseEvent>().notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});
