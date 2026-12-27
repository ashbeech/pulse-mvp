// Concept: selective subscription. This cell reads one number for one machine, so it renders again
// only when that number changes. Updates to the other 699 machines do not touch it.
import { memo } from 'react';
import { useLiveStore } from '../../live/live-store.ts';

export const CpuCell = memo(function CpuCell({ machineId }: { machineId: string }) {
  const cpu = useLiveStore((state) => state.machines[machineId]?.latest?.cpuPercent);
  return <PercentMeter value={cpu} />;
});

export const MemoryCell = memo(function MemoryCell({ machineId }: { machineId: string }) {
  const memory = useLiveStore((state) => state.machines[machineId]?.latest?.memoryPercent);
  return <PercentMeter value={memory} />;
});

function PercentMeter({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="muted">No data</span>;
  return (
    <span className="meter">
      <span className="numeric">{value.toFixed(1)}%</span>
      <span className="meter-track" aria-hidden="true"><span className="meter-fill" style={{ transform: `scaleX(${value / 100})` }} /></span>
    </span>
  );
}
