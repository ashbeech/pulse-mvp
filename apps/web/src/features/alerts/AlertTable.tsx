// Concept: server-paged history that stays current. An alert event on the live stream marks this query
// as out of date, and TanStack Query loads it again.
import { useAlertPages } from '../../api/queries.ts';
import { formatDateTime, formatDuration, useNow } from '../../ui/format.ts';
import { HealthIcon } from '../../ui/HealthBadge.tsx';
import { linkTo } from '../../ui/router.ts';

const RULES = { cpu_high: 'High CPU', memory_high: 'High memory' } as const;

export function AlertTable({ status, machineId }: { status: 'open' | 'resolved' | 'all'; machineId?: string }) {
  const query = useAlertPages(status, machineId);
  const now = useNow();
  if (query.isPending) return <p className="empty">Loading…</p>;
  if (query.isError) return <p className="empty">Alerts could not be loaded. {query.error.message}.</p>;
  const alerts = query.data.pages.flatMap((page) => page.alerts);
  if (alerts.length === 0) return <p className="empty card">{status === 'open' ? 'No open alerts.' : 'No alerts yet.'}</p>;
  return (
    <div className="card table-scroll">
      <table className="plain-table">
        <thead><tr><th>Severity</th><th>Alert</th>{!machineId && <th>Machine</th>}<th className="number">Reading</th><th>Opened</th><th>State</th></tr></thead>
        <tbody>
          {alerts.map((alert) => (
            <tr key={alert.id}>
              <td><span className="health-badge"><HealthIcon health={alert.severity} />{alert.severity === 'critical' ? 'Critical' : 'Warning'}</span></td>
              <td>{RULES[alert.rule]}</td>
              {!machineId && <td><a className="hostname" {...linkTo(`/machines/${alert.machineId}`)}>{alert.hostname}</a></td>}
              <td className="number numeric">{alert.value.toFixed(1)}%</td>
              <td className="numeric">{formatDateTime(alert.openedAt)}</td>
              <td className="numeric">
                {alert.resolvedAt
                  ? `Resolved after ${formatDuration(Date.parse(alert.resolvedAt) - Date.parse(alert.openedAt))}`
                  : `Open for ${formatDuration(now - Date.parse(alert.openedAt))}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {query.hasNextPage && (
        <button type="button" className="text-button load-more" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading…' : 'Load older alerts'}
        </button>
      )}
    </div>
  );
}
