// Concept: derived totals. They are counted from the live store instead of asking the server again,
// so the numbers always match the rows below them. Each total is also a filter.
import { useShallow } from 'zustand/react/shallow';
import type { Health } from '@pulse/contracts';
import { useLiveStore } from '../../live/live-store.ts';
import { Dial, TickBar } from '../../ui/Figures.tsx';
import { HEALTH_LABELS, HealthIcon } from '../../ui/HealthBadge.tsx';

const ORDER: Health[] = ['healthy', 'warning', 'critical', 'offline'];

export function FleetSummary({ selected, onSelect }: { selected: Health | null; onSelect: (health: Health | null) => void }) {
  const counts = useLiveStore(
    useShallow((state) => {
      const totals: Record<Health, number> = { healthy: 0, warning: 0, critical: 0, offline: 0 };
      for (const id of state.machineIds) totals[state.machines[id]!.health] += 1;
      return totals;
    }),
  );
  const total = ORDER.reduce((sum, health) => sum + counts[health], 0);
  const share = (count: number) => (total === 0 ? 0 : (count / total) * 100);
  const online = share(total - counts.offline);
  return (
    <div className="summary" role="group" aria-label="Filter by health">
      <button type="button" className="card summary-item" aria-pressed={selected === null} onClick={() => onSelect(null)}>
        <span className="summary-label">All machines</span>
        <Dial percent={online}><span className="summary-value">{total.toLocaleString()}</span></Dial>
        {/* Rounded down, so it says 100% only when every machine is online. */}
        <span className="summary-note">{total === 0 ? 'No data yet' : `${Math.floor(online)}% online`}</span>
      </button>
      {ORDER.map((health) => (
        <button key={health} type="button" className="card summary-item" aria-pressed={selected === health} onClick={() => onSelect(selected === health ? null : health)}>
          <span className="summary-label"><HealthIcon health={health} />{HEALTH_LABELS[health]}</span>
          <span className="summary-value">{counts[health].toLocaleString()}</span>
          <TickBar percent={share(counts[health])} />
        </button>
      ))}
    </div>
  );
}
