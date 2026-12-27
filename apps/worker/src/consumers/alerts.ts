// Concept: an idempotent consumer. Each machine remembers the last sequence it processed, so a redelivered
// event does nothing. The database constraint is a second barrier if that memory is wrong.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, isNull, lte } from 'drizzle-orm';
import { EVENT_SCHEMA_VERSION, type Alert, type PulseEvent, type TelemetrySample } from '@pulse/contracts';
import { alerts, outboxEvents, telemetrySamples, type Database, type Transaction } from '@pulse/database';
import { TUNING, type MetricsRegistry } from '@pulse/platform';
import { evaluate, initialRuleState, RULES, track, type RuleDefinition, type RuleState } from '../alerts/rules.ts';
import type { StreamEntry } from './consumer.ts';

type MachineMemory = { lastSequence: number; rules: Partial<Record<RuleDefinition['rule'], RuleState>> };
type Change = { definition: RuleDefinition; transition: 'opened' | 'resolved'; event: PulseEvent; sample: TelemetrySample };

export function createAlertConsumer(db: Database, metrics: MetricsRegistry) {
  let memory = new Map<string, MachineMemory>();

  return {
    /** Rebuilds memory from Postgres as it was just before the first entry still to be processed. */
    async prepare(resumeFrom: Date): Promise<void> {
      const rebuilt = new Map<string, MachineMemory>();
      const remember = (machineId: string) => {
        const existing = rebuilt.get(machineId) ?? { lastSequence: -1, rules: {} };
        rebuilt.set(machineId, existing);
        return existing;
      };
      const openAlerts = await db.select().from(alerts).where(isNull(alerts.resolvedAt));
      for (const alert of openAlerts) remember(alert.machineId).rules[alert.rule] = initialRuleState(true);

      const samples = await db
        .select()
        .from(telemetrySamples)
        .where(
          and(
            gt(telemetrySamples.receivedAt, new Date(resumeFrom.getTime() - 4 * TUNING.alerts.sustainMs)),
            lte(telemetrySamples.receivedAt, resumeFrom),
          ),
        )
        .orderBy(asc(telemetrySamples.sequence));
      for (const row of samples) {
        const machine = remember(row.machineId);
        machine.lastSequence = row.sequence;
        const sample = { ...row, measuredAt: row.measuredAt.toISOString() };
        for (const definition of RULES) {
          const state = machine.rules[definition.rule] ?? initialRuleState();
          machine.rules[definition.rule] = track(state, definition.read(sample), row.measuredAt.getTime(), definition);
        }
      }
      memory = rebuilt;
    },

    async handle(entries: StreamEntry[]): Promise<void> {
      // Work on a copy. If the write fails, memory is unchanged and the retry evaluates the same events again.
      const updated = new Map<string, MachineMemory>();
      const changes: Change[] = [];
      for (const { event } of entries) {
        if (event.type !== 'telemetry.received') continue;
        const machine = updated.get(event.machineId) ?? structuredClone(memory.get(event.machineId)) ?? { lastSequence: -1, rules: {} };
        if (event.sequence <= machine.lastSequence) continue;
        machine.lastSequence = event.sequence;
        const at = Date.parse(event.payload.measuredAt);
        for (const definition of RULES) {
          const { state, transition } = evaluate(
            machine.rules[definition.rule] ?? initialRuleState(), definition.read(event.payload), at, definition,
          );
          machine.rules[definition.rule] = state;
          if (transition) changes.push({ definition, transition, event, sample: event.payload });
        }
        updated.set(event.machineId, machine);
      }
      if (changes.length > 0) {
        await db.transaction(async (tx) => {
          for (const change of changes) {
            const written = change.transition === 'opened' ? await openAlert(tx, change) : await resolveAlert(tx, change);
            if (written) metrics.increment(`alerts.${change.transition}`);
          }
        });
      }
      for (const [machineId, machine] of updated) memory.set(machineId, machine);
    },
  };
}

async function openAlert(tx: Transaction, { definition, event, sample }: Change): Promise<boolean> {
  const [row] = await tx
    .insert(alerts)
    .values({
      id: randomUUID(),
      organisationId: event.organisationId,
      machineId: event.machineId,
      rule: definition.rule,
      severity: definition.severity,
      value: definition.read(sample),
      openedAt: new Date(sample.measuredAt),
    })
    .onConflictDoNothing()
    .returning();
  if (row) await tx.insert(outboxEvents).values(alertEvent('alert.opened', event, row));
  return Boolean(row);
}

async function resolveAlert(tx: Transaction, { definition, event, sample }: Change): Promise<boolean> {
  const [row] = await tx
    .update(alerts)
    .set({ resolvedAt: new Date(sample.measuredAt) })
    .where(and(eq(alerts.machineId, event.machineId), eq(alerts.rule, definition.rule), isNull(alerts.resolvedAt)))
    .returning();
  if (row) await tx.insert(outboxEvents).values(alertEvent('alert.resolved', event, row));
  return Boolean(row);
}

function alertEvent(type: 'alert.opened' | 'alert.resolved', cause: PulseEvent, row: typeof alerts.$inferSelect) {
  const payload: Alert = {
    id: row.id,
    machineId: row.machineId,
    rule: row.rule,
    severity: row.severity,
    value: row.value,
    openedAt: row.openedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
  const event: PulseEvent = {
    eventId: randomUUID(),
    schemaVersion: EVENT_SCHEMA_VERSION,
    type,
    organisationId: row.organisationId,
    machineId: row.machineId,
    sequence: cause.sequence,
    occurredAt: cause.occurredAt,
    payload,
  };
  return { organisationId: row.organisationId, event };
}
