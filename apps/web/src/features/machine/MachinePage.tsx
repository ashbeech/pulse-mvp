// Concept: drilldown joins two kinds of state. History comes from REST through TanStack Query,
// and the newest readings come from the live store that is already open.
import { useEffect, useMemo, useState } from 'react';
import type { HistoryPoint, HistoryRange, TelemetrySample } from '@pulse/contracts';
import { useMachineHistory } from '../../api/queries.ts';
import { useLiveStore } from '../../live/live-store.ts';
import { formatDuration } from '../../ui/format.ts';
import { HealthBadge } from '../../ui/HealthBadge.tsx';
import { linkTo } from '../../ui/router.ts';
import { RANGE_OPTIONS, Segmented } from '../../ui/Segmented.tsx';
import { TimeChart } from '../../ui/TimeChart.tsx';
import { AlertTable } from '../alerts/AlertTable.tsx';

function useLiveTail(machineId: string): TelemetrySample[] {
  const latest = useLiveStore((state) => state.machines[machineId]?.latest);
  const [tail, setTail] = useState<TelemetrySample[]>([]);
  useEffect(() => setTail([]), [machineId]);
  useEffect(() => {
    if (latest) setTail((samples) => [...samples.slice(-60), latest]);
  }, [latest]);
  return tail;
}

export function MachinePage({ machineId }: { machineId: string }) {
  const view = useLiveStore((state) => state.machines[machineId]);
  const loaded = useLiveStore((state) => state.machineIds.length > 0);
  const [range, setRange] = useState<HistoryRange>('15m');
  const history = useMachineHistory(machineId, range);
  const tail = useLiveTail(machineId);

  const charts = useMemo(() => {
    const complete = history.data?.points.slice(0, -1) ?? [];
    const end = complete.length > 0 ? Date.parse(complete.at(-1)!.at) + (history.data?.bucketSeconds ?? 0) * 1_000 : 0;
    const recent = tail.filter((sample) => Date.parse(sample.measuredAt) > end);
    return (past: (point: HistoryPoint) => number, live: (sample: TelemetrySample) => number): [number, number][] => [
      ...complete.map((point): [number, number] => [Date.parse(point.at), past(point)]),
      ...recent.map((sample): [number, number] => [Date.parse(sample.measuredAt), live(sample)]),
    ];
  }, [history.data, tail]);
  const series = useMemo(
    () => ({
      cpu: [
        { name: 'Average', color: '--series-1', filled: true, points: charts((p) => p.cpuAvg, (s) => s.cpuPercent) },
        { name: 'Peak', color: '--series-2', points: charts((p) => p.cpuMax, (s) => s.cpuPercent) },
      ],
      memory: [{ name: 'Memory', color: '--series-1', points: charts((p) => p.memoryAvg, (s) => s.memoryPercent) }],
      latency: [{ name: 'Latency', color: '--series-1', points: charts((p) => p.latencyAvg, (s) => s.networkLatencyMs) }],
    }),
    [charts],
  );

  if (!view) return <main className="page"><p className="empty">{loaded ? 'This machine does not exist in your organisation.' : 'Loading…'}</p></main>;
  const { machine, latest } = view;
  const facts = [
    ['System', machine.os], ['Location', machine.location], ['Hardware', `${machine.cpuCores} cores, ${machine.memoryGb} GB`],
    ['Uptime', latest ? formatDuration(latest.uptimeSeconds * 1_000) : 'Unknown'],
    ['Disk', latest ? `${latest.diskPercent.toFixed(0)}% used` : 'Unknown'], ['Packet loss', latest ? `${latest.packetLossPercent.toFixed(1)}%` : 'Unknown'],
  ];
  // An offline machine has no current reading, so its charts show history only.
  const current = view.status === 'online' ? latest : null;
  return (
    <main className="page">
      <a className="back-link" {...linkTo('/')}>← Fleet</a>
      <div className="page-title">
        <h1 className="hostname">{machine.hostname}</h1>
        <HealthBadge health={view.health} />
        <span className="push-right"><Segmented label="Time range" value={range} options={RANGE_OPTIONS} onChange={setRange} /></span>
      </div>
      <dl className="facts fact-tiles">{facts.map(([label, value]) => <div key={label} className="card"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <TimeChart ink title="CPU" value={current ? `${current.cpuPercent.toFixed(0)}%` : undefined} unit="%" max={100} series={series.cpu} loading={history.isPending} />
      <div className="two-columns">
        <TimeChart title="Memory" value={current ? `${current.memoryPercent.toFixed(0)}%` : undefined} unit="%" max={100} series={series.memory} loading={history.isPending} />
        <TimeChart title="Network latency" value={current ? `${current.networkLatencyMs.toFixed(0)} ms` : undefined} unit=" ms" digits={0} series={series.latency} loading={history.isPending} />
      </div>
      <h2>Alerts</h2>
      <AlertTable status="all" machineId={machineId} />
    </main>
  );
}
