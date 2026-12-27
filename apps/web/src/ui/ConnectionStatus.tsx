// Concept: honest degradation. The page always says how fresh its data is. When live delivery fails it keeps
// showing the last values, says so, and explains what it is doing instead.
import { useLiveStore, type Connection } from '../live/live-store.ts';
import { formatDuration, useNow } from './format.ts';

const LABELS: Record<Connection, string> = { connecting: 'Connecting', live: 'Live', reconnecting: 'Reconnecting', polling: 'Polling' };
const STALE_AFTER_MS = 8_000;

export function ConnectionPill() {
  const connection = useLiveStore((state) => state.connection);
  const freshness = useLiveStore((state) => state.freshnessMs);
  const updatedAt = useLiveStore((state) => state.updatedAt);
  const now = useNow();
  // Updates arrive several times a second. Once they stop, the delay is the age of the last one.
  const silence = updatedAt ? now - updatedAt : 0;
  const behind = freshness === null ? null : silence > 1_500 ? freshness + silence : freshness;
  return (
    <span className={`connection connection-${connection}`} role="status">
      <span className="connection-dot" aria-hidden="true" />
      {LABELS[connection]}
      {connection === 'live' && behind !== null && <span className="muted numeric">{(behind / 1_000).toFixed(1)}s behind</span>}
    </span>
  );
}

export function DegradedBanner() {
  const connection = useLiveStore((state) => state.connection);
  const updatedAt = useLiveStore((state) => state.updatedAt);
  const now = useNow();
  const age = updatedAt ? now - updatedAt : 0;
  const text =
    connection === 'polling' ? 'Live stream degraded. Refreshing every 5 seconds instead.'
    : connection === 'reconnecting' ? 'Reconnecting. Missed updates will be replayed.'
    : connection === 'live' && age > STALE_AFTER_MS ? `No updates for ${formatDuration(age)}. Values may be out of date.`
    : null;
  if (!text) return null;
  return <div className="banner" role="status"><span className="banner-mark" aria-hidden="true">!</span>{text}</div>;
}
