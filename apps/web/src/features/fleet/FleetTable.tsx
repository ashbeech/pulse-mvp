// Concept: virtualisation. The table has 700 rows, but only the visible ones exist in the page.
// Rows are reordered every two seconds, not on every update, so a live sort stays readable.
import { memo, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Health } from '@pulse/contracts';
import { useLiveStore, type MachineView } from '../../live/live-store.ts';
import { formatDuration, useNow } from '../../ui/format.ts';
import { HealthBadge } from '../../ui/HealthBadge.tsx';
import { linkTo } from '../../ui/router.ts';
import { CpuCell, MemoryCell } from './CpuCell.tsx';

const ROW_HEIGHT = 40;
const HEALTH_RANK: Record<Health, number> = { critical: 0, warning: 1, offline: 2, healthy: 3 };
type SortKey = 'hostname' | 'health' | 'cpu' | 'memory' | 'latency';
type Sort = { key: SortKey; descending: boolean };

const COLUMNS: { key: SortKey | null; label: string; number?: boolean }[] = [
  { key: 'hostname', label: 'Machine' },
  { key: 'health', label: 'Health' },
  { key: 'cpu', label: 'CPU' },
  { key: 'memory', label: 'Memory' },
  { key: 'latency', label: 'Latency', number: true },
  { key: null, label: 'Location' },
  { key: null, label: 'Updated', number: true },
];

const compare: Record<SortKey, (a: MachineView, b: MachineView) => number> = {
  hostname: (a, b) => a.machine.hostname.localeCompare(b.machine.hostname),
  health: (a, b) => HEALTH_RANK[a.health] - HEALTH_RANK[b.health],
  cpu: (a, b) => (a.latest?.cpuPercent ?? -1) - (b.latest?.cpuPercent ?? -1),
  memory: (a, b) => (a.latest?.memoryPercent ?? -1) - (b.latest?.memoryPercent ?? -1),
  latency: (a, b) => (a.latest?.networkLatencyMs ?? -1) - (b.latest?.networkLatencyMs ?? -1),
};

function useVisibleIds(health: Health | null, search: string, location: string, sort: Sort): string[] {
  const ids = useLiveStore((state) => state.machineIds);
  const tick = useNow(2_000);
  return useMemo(() => {
    const { machines } = useLiveStore.getState();
    const text = search.trim().toLowerCase();
    return ids
      .map((id) => machines[id]!)
      .filter((view) => (!health || view.health === health) && (!location || view.machine.location === location) && view.machine.hostname.toLowerCase().includes(text))
      .sort((a, b) => (sort.descending ? -1 : 1) * compare[sort.key](a, b) || compare.hostname(a, b))
      .map((view) => view.machine.id);
    // `tick` is here to refresh the order. The live values are read inside, not subscribed to.
  }, [ids, health, search, location, sort, tick]);
}

export function FleetTable({ health }: { health: Health | null }) {
  const [search, setSearch] = useState('');
  const [location, setLocation] = useState('');
  const [sort, setSort] = useState<Sort>({ key: 'health', descending: false });
  const ids = useVisibleIds(health, search, location, sort);
  const machineIds = useLiveStore((state) => state.machineIds);
  const locations = useMemo(() => [...new Set(machineIds.map((id) => useLiveStore.getState().machines[id]!.machine.location))].sort(), [machineIds]);

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: ids.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, overscan: 8 });
  const sortBy = (key: SortKey) => setSort((held) => (held.key === key ? { key, descending: !held.descending } : { key, descending: !['hostname', 'health'].includes(key) }));

  return (
    <section className="card fleet-table-card" aria-label="Machines">
      <header className="card-header">
        <input type="search" placeholder="Search machines" aria-label="Search machines" value={search} onChange={(event) => setSearch(event.target.value)} />
        <select aria-label="Location" value={location} onChange={(event) => setLocation(event.target.value)}>
          <option value="">All locations</option>
          {locations.map((name) => <option key={name}>{name}</option>)}
        </select>
        <span className="muted push-right numeric">{ids.length.toLocaleString()} shown</span>
      </header>
      <div className="fleet-table" role="table" aria-rowcount={ids.length + 1} ref={scroller}>
        <div className="fleet-row fleet-head" role="row">
          {COLUMNS.map((column) => (
            <span key={column.label} role="columnheader" className={column.number ? 'number' : ''}
              aria-sort={column.key === sort.key ? (sort.descending ? 'descending' : 'ascending') : undefined}>
              {column.key ? (
                <button type="button" onClick={() => sortBy(column.key!)}>
                  {column.label}{column.key === sort.key && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}
                </button>
              ) : column.label}
            </span>
          ))}
        </div>
        {ids.length === 0 && <p className="empty">{machineIds.length === 0 ? 'Loading machines…' : 'No machines match these filters.'}</p>}
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((item) => (
            <div key={ids[item.index]} className="fleet-row-position" style={{ transform: `translateY(${item.start}px)`, height: ROW_HEIGHT }}>
              <FleetRow machineId={ids[item.index]!} index={item.index} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const FleetRow = memo(function FleetRow({ machineId, index }: { machineId: string; index: number }) {
  const machine = useLiveStore((state) => state.machines[machineId]?.machine);
  if (!machine) return null;
  return (
    <div className="fleet-row" role="row" aria-rowindex={index + 2}>
      <span role="cell"><a className="hostname" {...linkTo(`/machines/${machineId}`)}>{machine.hostname}</a></span>
      <span role="cell"><HealthCell machineId={machineId} /></span>
      <span role="cell"><CpuCell machineId={machineId} /></span>
      <span role="cell"><MemoryCell machineId={machineId} /></span>
      <span role="cell" className="number numeric"><LatencyCell machineId={machineId} /></span>
      <span role="cell">{machine.location}</span>
      <span role="cell" className="number numeric"><AgeCell machineId={machineId} /></span>
    </div>
  );
});

function HealthCell({ machineId }: { machineId: string }) {
  const health = useLiveStore((state) => state.machines[machineId]?.health);
  return health ? <HealthBadge health={health} /> : null;
}

function LatencyCell({ machineId }: { machineId: string }) {
  const latency = useLiveStore((state) => state.machines[machineId]?.latest?.networkLatencyMs);
  return latency === undefined ? null : `${Math.round(latency)} ms`;
}

function AgeCell({ machineId }: { machineId: string }) {
  const measuredAt = useLiveStore((state) => state.machines[machineId]?.latest?.measuredAt);
  const now = useNow();
  return measuredAt ? `${formatDuration(now - Date.parse(measuredAt))} ago` : 'Never';
}
