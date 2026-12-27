// Concept: local UI state. The chosen tab matters only to this page, so it stays in useState
// and out of the shared stores.
import { useState } from 'react';
import { Segmented } from '../../ui/Segmented.tsx';
import { AlertTable } from './AlertTable.tsx';

const OPTIONS = [{ value: 'open', label: 'Open' }, { value: 'resolved', label: 'Resolved' }, { value: 'all', label: 'All' }] as const;

export function AlertsPage() {
  const [status, setStatus] = useState<'open' | 'resolved' | 'all'>('open');
  return (
    <main className="page">
      <div className="page-title">
        <h1>Alerts</h1>
        <span className="push-right"><Segmented label="Alert state" value={status} options={OPTIONS} onChange={setStatus} /></span>
      </div>
      <AlertTable status={status} />
    </main>
  );
}
