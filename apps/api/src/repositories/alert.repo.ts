// Concept: keyset pagination. The next page starts after the last row seen, so new alerts arriving
// between requests cannot shift rows or repeat them.
import { and, desc, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import type { Alert, AlertListItem } from '@pulse/contracts';
import { alerts, machines, type Database } from '@pulse/database';

type AlertRow = typeof alerts.$inferSelect;
const toAlert = (row: AlertRow): Alert => ({
  id: row.id,
  machineId: row.machineId,
  rule: row.rule,
  severity: row.severity,
  value: row.value,
  openedAt: row.openedAt.toISOString(),
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
});

export async function listOpenAlerts(db: Database, organisationId: string): Promise<Alert[]> {
  const rows = await db.select().from(alerts).where(and(eq(alerts.organisationId, organisationId), isNull(alerts.resolvedAt)));
  return rows.map(toAlert);
}

export type AlertFilter = { status: 'open' | 'resolved' | 'all'; machineId?: string | undefined; before?: string | undefined; limit: number };

export async function listAlerts(db: Database, organisationId: string, filter: AlertFilter): Promise<AlertListItem[]> {
  const rows = await db
    .select({ alert: alerts, hostname: machines.hostname })
    .from(alerts)
    .innerJoin(machines, eq(alerts.machineId, machines.id))
    .where(
      and(
        eq(alerts.organisationId, organisationId),
        filter.status === 'open' ? isNull(alerts.resolvedAt) : filter.status === 'resolved' ? isNotNull(alerts.resolvedAt) : undefined,
        filter.machineId ? eq(alerts.machineId, filter.machineId) : undefined,
        filter.before ? lt(alerts.openedAt, new Date(filter.before)) : undefined,
      ),
    )
    .orderBy(desc(alerts.openedAt))
    .limit(filter.limit);
  return rows.map(({ alert, hostname }) => ({ ...toAlert(alert), hostname }));
}
