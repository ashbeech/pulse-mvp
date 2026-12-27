// Concept: derived state has one definition. Health is never stored. The dashboard calculates it
// from connection status, open alerts and latency, so it cannot disagree with them.
import type { Alert } from './events.ts';
import type { ConnectionStatus } from './api.ts';
import type { TelemetrySample } from './telemetry.ts';

export type Health = 'healthy' | 'warning' | 'critical' | 'offline';

export const WARNING_LATENCY_MS = 150;

export function deriveHealth(
  status: ConnectionStatus,
  latest: Pick<TelemetrySample, 'networkLatencyMs'> | null,
  openAlerts: Pick<Alert, 'severity'>[],
): Health {
  if (status === 'offline') return 'offline';
  if (openAlerts.some((alert) => alert.severity === 'critical')) return 'critical';
  if (openAlerts.length > 0 || (latest?.networkLatencyMs ?? 0) > WARNING_LATENCY_MS) return 'warning';
  return 'healthy';
}
