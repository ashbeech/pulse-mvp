// Concept: small multiples on one time axis. Each chart answers one question, and every scenario draws a line at
// its start, numbered as in the results list, so before, during and after can be compared by looking straight down the page.
import { useEffect, useMemo, useState } from 'react';
import type { LabPoint, LabRun } from '@pulse/contracts';
import { useLiveStore } from '../../live/live-store.ts';
import { TimeChart, type ChartMarker, type ChartSeries } from '../../ui/TimeChart.tsx';

const COLORS = ['--series-1', '--series-2', '--series-3'];
const WINDOW_MS = 180_000;
const SHORTEST_WINDOW_MS = 60_000;

type Line = { name: string; read: (point: LabPoint) => number | null | undefined };
const line = (points: LabPoint[], { name, read }: Line, index: number): ChartSeries => ({
  name,
  color: COLORS[index]!,
  // A missing value is left out, so an outage shows as a gap and never as zero.
  points: points.flatMap((point): [number, number][] => { const value = read(point); return value === null || value === undefined ? [] : [[point.at, value]]; }),
});
const show = (value: number | null | undefined, unit = '', digits = 0) =>
  value === null || value === undefined ? 'No data' : `${value.toLocaleString(undefined, { maximumFractionDigits: digits })}${unit}`;
const total = (values: Record<string, number> | undefined) => Object.values(values ?? {}).reduce((sum, value) => sum + value, 0);

/** Measured here, in the browser, because this is the delay a person sees. */
function useFreshness(): [number, number][] {
  const [points, setPoints] = useState<[number, number][]>([]);
  useEffect(() => {
    const timer = setInterval(() => {
      const { freshnessMs, updatedAt } = useLiveStore.getState();
      if (freshnessMs === null || updatedAt === null) return;
      const now = Date.now();
      setPoints((held) => [...held.slice(-WINDOW_MS / 1_000), [now, (freshnessMs + now - updatedAt) / 1_000]]);
    }, 1_000);
    return () => clearInterval(timer);
  }, []);
  return points;
}

/** `simulatedDelay` replaces the measured delay in the public demo, because the live data there never slows down. */
export function LabCharts({ points, runs, simulatedDelay }: { points: LabPoint[]; runs: LabRun[]; simulatedDelay: [number, number][] | undefined }) {
  const measured = useFreshness();
  const freshness = simulatedDelay ?? measured;
  const latest = points.at(-1);
  const to = latest?.at ?? Date.now();
  // Grows from one minute to three, so a newly started Lab does not show mostly empty charts.
  const from = Math.min(to - SHORTEST_WINDOW_MS, Math.max(to - WINDOW_MS, points[0]?.at ?? 0));
  const markers = useMemo<ChartMarker[]>(
    () => runs.filter((run) => run.startedAt > from).map((run) => ({ at: run.startedAt, label: String(run.id) })),
    [runs, from],
  );
  const charts = useMemo(() => {
    const recent = points.filter((point) => point.at >= from);
    // The names seen in the window, in a fixed order, so a replica keeps its colour after it stops.
    const replicas = [...new Set(recent.flatMap((point) => Object.keys(point.connections)))].sort().slice(0, COLORS.length);
    const build = (...lines: Line[]) => lines.map((item, index) => line(recent, item, index));
    return {
      requests: build({ name: 'Reads', read: (p) => p.readsPerSecond }, { name: 'Samples ingested', read: (p) => p.ingestPerSecond }),
      latency: build({ name: 'p50', read: (p) => p.p50 }, { name: 'p95', read: (p) => p.p95 }, { name: 'p99', read: (p) => p.p99 }),
      queries: build({ name: 'Queries', read: (p) => p.queriesPerSecond }),
      cache: build({ name: 'Cache hits', read: (p) => p.cacheHitPercent }),
      lag: build(...replicas.map((name) => ({ name, read: (p: LabPoint) => p.eventLoopLagMs[name] }))),
      connections: build(...replicas.map((name) => ({ name, read: (p: LabPoint) => p.connections[name] }))),
      waiting: build(
        { name: 'Outbox, in Postgres', read: (p) => p.outboxDepth }, { name: 'Alerts, in stream', read: (p) => p.alertsLag }, { name: 'Fanout, in stream', read: (p) => p.fanoutLag },
      ),
      refused: build({ name: 'Ingest, 429', read: (p) => p.refusedIngestPerSecond }, { name: 'Reads, 503', read: (p) => p.refusedReadsPerSecond }),
      dropped: build({ name: 'Duplicates dropped', read: (p) => p.duplicatesPerSecond }, { name: 'Stale updates ignored', read: (p) => p.stalePerSecond }),
    };
  }, [points, from]);
  const freshnessSeries = useMemo<ChartSeries[]>(
    () => [{ name: 'Delay', color: '--series-1', points: freshness.filter(([at]) => at >= from) }],
    [freshness, from],
  );
  const shared = { height: 112, markers, from, to, digits: 0 };
  const oldest = latest?.outboxOldestMs ?? 0;
  return (
    <div className="lab-charts">
      <TimeChart {...shared} title="Waiting events" value={`${show(latest?.outboxDepth)} in outbox${oldest > 1_000 ? `, oldest ${show(oldest / 1_000, 's')}` : ''}`} unit="" series={charts.waiting} />
      <TimeChart {...shared} title={simulatedDelay ? 'Data delay' : 'Data delay in this browser'} value={show(freshness.at(-1)?.[1], 's', 1)} unit="s" digits={1} series={freshnessSeries} />
      <TimeChart {...shared} title="Live connections" value={show(latest && total(latest.connections))} unit="" series={charts.connections} />
      <TimeChart {...shared} title="Requests per second" value={show(latest?.readsPerSecond, ' reads')} unit="" series={charts.requests} />
      <TimeChart {...shared} title="Read latency" value={`p95 ${show(latest?.p95, ' ms')}`} unit=" ms" series={charts.latency} />
      <TimeChart {...shared} title="Database queries per second" value={show(latest?.queriesPerSecond)} unit="" series={charts.queries} />
      <TimeChart {...shared} title="Cache hits" value={show(latest?.cacheHitPercent, '%')} unit="%" max={100} series={charts.cache} />
      <TimeChart {...shared} title="Refused requests per second" value={show(latest && latest.refusedIngestPerSecond + latest.refusedReadsPerSecond)} unit="" series={charts.refused} />
      <TimeChart {...shared} title="Event loop lag" value={show(latest && Math.max(0, ...Object.values(latest.eventLoopLagMs)), ' ms', 1)} unit=" ms" digits={1} series={charts.lag} />
      <TimeChart {...shared} title="Bad readings handled per second" value={show(latest && latest.duplicatesPerSecond + latest.stalePerSecond)} unit="" series={charts.dropped} />
    </div>
  );
}
