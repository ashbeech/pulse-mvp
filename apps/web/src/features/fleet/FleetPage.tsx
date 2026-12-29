// Concept: page composition. The selected health filter is the only state shared by the summary and the table,
// so it lives here, in their closest common parent.
import { useState } from 'react';
import type { Health } from '@pulse/contracts';
import { FleetChart } from './FleetChart.tsx';
import { FleetSummary } from './FleetSummary.tsx';
import { FleetTable } from './FleetTable.tsx';

export function FleetPage() {
  const [health, setHealth] = useState<Health | null>(null);
  return (
    <main className="page fleet-page">
      <h1 className="visually-hidden">Fleet overview</h1>
      <div className="fleet-top">
        <FleetSummary selected={health} onSelect={setHealth} />
        <FleetChart />
      </div>
      <FleetTable health={health} />
    </main>
  );
}
