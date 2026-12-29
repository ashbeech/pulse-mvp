// Concept: status is never colour alone. Each state has its own shape and its own word,
// so it still reads in greyscale and for colour-blind viewers. Hatched orange is a warning, solid orange is critical.
import type { Health } from '@pulse/contracts';

export const HEALTH_LABELS: Record<Health, string> = { healthy: 'Healthy', warning: 'Warning', critical: 'Critical', offline: 'Offline' };

const SHAPES: Record<Health, React.ReactNode> = {
  healthy: <circle cx="6" cy="6" r="4.5" />,
  warning: <path d="M6 1.4 11 10.4H1ZM3.6 10.2 7.2 4.6M6.4 10.2 8.6 6.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />,
  critical: <path d="M3.6.8h4.8l2.8 2.8v4.8l-2.8 2.8H3.6L.8 8.4V3.6Z" />,
  offline: <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.8" />,
};

export function HealthIcon({ health }: { health: Health }) {
  return (
    <svg className={`health-icon health-${health}`} viewBox="0 0 12 12" width="14" height="14" aria-hidden="true" fill="currentColor">
      {SHAPES[health]}
    </svg>
  );
}

export function HealthBadge({ health }: { health: Health }) {
  return (
    <span className="health-badge">
      <HealthIcon health={health} />
      {HEALTH_LABELS[health]}
    </span>
  );
}
