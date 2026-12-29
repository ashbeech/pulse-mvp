// Concept: history plus a live tail. The server returns completed buckets, and the browser adds
// the current fleet average every three seconds.
import { useEffect, useMemo, useState } from 'react';
import { useFleetHistory } from '../../api/queries.ts';
import { useLiveStore } from '../../live/live-store.ts';
import { TimeChart, type ChartSeries } from '../../ui/TimeChart.tsx';

type TailPoint = { at: number; cpu: number; memory: number };

function useLiveAverage(): TailPoint[] {
  const [tail, setTail] = useState<TailPoint[]>([]);
  useEffect(() => {
    const timer = setInterval(() => {
      const { machines, connection } = useLiveStore.getState();
      const online = Object.values(machines).filter((view) => view.status === 'online' && view.latest);
      if (online.length === 0 || connection === 'connecting') return;
      const mean = (read: (view: (typeof online)[number]) => number) => online.reduce((sum, view) => sum + read(view), 0) / online.length;
      const point = { at: Date.now(), cpu: mean((view) => view.latest!.cpuPercent), memory: mean((view) => view.latest!.memoryPercent) };
      setTail((points) => [...points.slice(-40), point]);
    }, 3_000);
    return () => clearInterval(timer);
  }, []);
  return tail;
}

export function FleetChart() {
  const history = useFleetHistory('15m');
  const tail = useLiveAverage();
  const series = useMemo<ChartSeries[]>(() => {
    // The newest bucket is still filling, so the live tail replaces it.
    const complete = history.data?.points.slice(0, -1) ?? [];
    const end = complete.length > 0 ? Date.parse(complete.at(-1)!.at) + (history.data?.bucketSeconds ?? 0) * 1_000 : 0;
    const recent = tail.filter((point) => point.at > end);
    return [
      { name: 'CPU', color: '--series-1', filled: true, points: [...complete.map((p): [number, number] => [Date.parse(p.at), p.cpuAvg]), ...recent.map((p): [number, number] => [p.at, p.cpu])] },
      { name: 'Memory', color: '--series-2', points: [...complete.map((p): [number, number] => [Date.parse(p.at), p.memoryAvg]), ...recent.map((p): [number, number] => [p.at, p.memory])] },
    ];
  }, [history.data, tail]);
  const cpu = series[0]?.points.at(-1)?.[1];
  return <TimeChart ink title="Fleet average, last 15 minutes" value={cpu === undefined ? undefined : `CPU ${cpu.toFixed(0)}%`} unit="%" max={100} height={184} series={series} loading={history.isPending} />;
}
