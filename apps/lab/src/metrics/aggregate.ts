// Concept: turn raw counters into rates across replicas. Counters are compared per replica, so a restarted one,
// whose counters went back to zero, adds its new count and never a negative number.
import type { LabPoint } from '@pulse/contracts';
import { mergeHistograms, percentile, type HistogramSnapshot, type MetricsSnapshot } from '@pulse/platform';

export type RelayMetrics = { outbox: { depth: number; oldestAgeMs: number }; consumerLag: Record<string, number> | null };
/** One round of scraping. A replica that did not answer is missing. */
export type Scrape = { at: number; replicas: Record<string, MetricsSnapshot>; relay: RelayMetrics | null };

/** Percentiles use the last five seconds. One second holds too few requests in normal running. */
const LATENCY_WINDOW_MS = 5_000;

const since = (now: number, before: number | undefined) => (before === undefined || now < before ? now : now - before);

export function counterIncrease(current: Scrape, previous: Scrape, name: string): number {
  let total = 0;
  for (const [replica, metrics] of Object.entries(current.replicas)) {
    const before = previous.replicas[replica];
    // A replica seen for the first time has no earlier value to compare with.
    if (before) total += since(metrics.counters[name] ?? 0, before.counters[name] ?? 0);
  }
  return total;
}

export function histogramIncrease(current: Scrape, previous: Scrape, name: string): HistogramSnapshot {
  const parts: HistogramSnapshot[] = [];
  for (const [replica, metrics] of Object.entries(current.replicas)) {
    const now = metrics.histograms[name];
    const before = previous.replicas[replica]?.histograms[name];
    if (!now || !previous.replicas[replica]) continue;
    parts.push(
      !before || now.count < before.count ? now
      : { limits: now.limits, counts: now.counts.map((count, i) => count - (before.counts[i] ?? 0)), count: now.count - before.count, sum: now.sum - before.sum },
    );
  }
  return mergeHistograms(parts);
}

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** `history` is oldest first and ends with the scrape to describe. */
export function toPoint(history: Scrape[]): LabPoint | null {
  const current = history.at(-1);
  const previous = history.at(-2);
  if (!current || !previous) return null;
  const seconds = Math.max(0.001, (current.at - previous.at) / 1_000);
  const rate = (name: string) => Math.round((counterIncrease(current, previous, name) / seconds) * 10) / 10;
  const gauges = (name: string) =>
    Object.fromEntries(Object.entries(current.replicas).map(([replica, metrics]) => [replica, round(metrics.gauges[name] ?? 0)!]));

  const windowStart = history.find((scrape) => scrape.at >= current.at - LATENCY_WINDOW_MS - 100) ?? previous;
  const latency = histogramIncrease(current, windowStart === current ? previous : windowStart, 'http.read');
  const hits = rate('cache.hits');
  const misses = rate('cache.misses');
  return {
    at: current.at,
    readsPerSecond: rate('http.read.requests'),
    ingestPerSecond: rate('ingest.accepted'),
    p50: round(percentile(latency, 0.5)),
    p95: round(percentile(latency, 0.95)),
    p99: round(percentile(latency, 0.99)),
    queriesPerSecond: rate('db.queries'),
    cacheHitPercent: hits + misses > 0 ? round((hits / (hits + misses)) * 100) : null,
    eventLoopLagMs: gauges('eventLoop.lagMs'),
    connections: gauges('sse.connections'),
    outboxDepth: current.relay?.outbox.depth ?? null,
    outboxOldestMs: round(current.relay?.outbox.oldestAgeMs ?? null),
    alertsLag: current.relay?.consumerLag?.['alerts'] ?? null,
    fanoutLag: current.relay?.consumerLag?.['fanout'] ?? null,
    refusedIngestPerSecond: rate('shed.ingest'),
    refusedReadsPerSecond: rate('shed.reads'),
    duplicatesPerSecond: rate('ingest.duplicates'),
    stalePerSecond: rate('ingest.stale'),
  };
}
