// Concept: normalised live state. Machines are stored by id, and each table cell subscribes to one value,
// so a new reading re-renders only the cells whose value changed.
import { create } from 'zustand';
import { deriveHealth, type Alert, type FleetSnapshot, type Health, type MachineState, type PulseEvent } from '@pulse/contracts';

export type MachineView = MachineState & { openAlerts: Alert[]; health: Health };
export type Connection = 'connecting' | 'live' | 'reconnecting' | 'polling';

export type LiveState = {
  machines: Record<string, MachineView>;
  machineIds: string[];
  connection: Connection;
  /** When the browser last applied an event or a snapshot. */
  updatedAt: number | null;
  /** Average age of the readings in the last batch. */
  freshnessMs: number | null;
  received: number;
  /** Events ignored because the browser already held something newer. */
  staleIgnored: number;
};

export const emptyLiveState: LiveState = {
  machines: {}, machineIds: [], connection: 'connecting', updatedAt: null, freshnessMs: null, received: 0, staleIgnored: 0,
};

const withHealth = (view: Omit<MachineView, 'health'>): MachineView => ({
  ...view, health: deriveHealth(view.status, view.latest, view.openAlerts),
});

/** Replaces alerts, but keeps a reading that is newer than the one in the snapshot. */
export function applySnapshot(state: LiveState, snapshot: FleetSnapshot): LiveState {
  const alerts = Map.groupBy(snapshot.openAlerts, (alert) => alert.machineId);
  const machines: LiveState['machines'] = {};
  for (const incoming of snapshot.machines) {
    const held = state.machines[incoming.machine.id];
    const newer = held?.latest && held.latest.sequence > (incoming.latest?.sequence ?? -1) ? held : incoming;
    machines[incoming.machine.id] = withHealth({
      machine: incoming.machine, status: newer.status, latest: newer.latest, openAlerts: alerts.get(incoming.machine.id) ?? [],
    });
  }
  return { ...state, machines, machineIds: snapshot.machines.map((item) => item.machine.id), updatedAt: Date.now() };
}

/** Every rule here must be safe to apply twice, because replay can repeat an event. */
export function applyEvent(view: MachineView, event: PulseEvent): MachineView | null {
  const heldSequence = view.latest?.sequence ?? -1;
  switch (event.type) {
    case 'telemetry.received':
      if (event.sequence <= heldSequence) return null;
      return withHealth({ ...view, status: 'online', latest: event.payload });
    case 'machine.offline':
      // Carries the last sequence the server saw. A newer reading here means the machine is already back.
      if (event.sequence < heldSequence || view.status === 'offline') return null;
      return withHealth({ ...view, status: 'offline' });
    case 'alert.opened':
      if (view.openAlerts.some((alert) => alert.id === event.payload.id)) return null;
      return withHealth({ ...view, openAlerts: [...view.openAlerts, event.payload] });
    case 'alert.resolved':
      if (!view.openAlerts.some((alert) => alert.id === event.payload.id)) return null;
      return withHealth({ ...view, openAlerts: view.openAlerts.filter((alert) => alert.id !== event.payload.id) });
  }
}

export function applyEvents(state: LiveState, events: PulseEvent[], now = Date.now()): LiveState {
  const machines = { ...state.machines };
  let ignored = 0;
  const ages: number[] = [];
  for (const event of events) {
    const view = machines[event.machineId];
    if (!view) continue;
    const next = applyEvent(view, event);
    if (!next) {
      ignored += 1;
      continue;
    }
    machines[event.machineId] = next;
    if (event.type === 'telemetry.received') ages.push(now - Date.parse(event.payload.measuredAt));
  }
  return {
    ...state,
    machines,
    updatedAt: now,
    received: state.received + events.length,
    staleIgnored: state.staleIgnored + ignored,
    freshnessMs: ages.length > 0 ? Math.max(0, ages.reduce((a, b) => a + b, 0) / ages.length) : state.freshnessMs,
  };
}

export const useLiveStore = create<LiveState>()(() => emptyLiveState);

export const liveActions = {
  snapshot: (snapshot: FleetSnapshot) => useLiveStore.setState((state) => applySnapshot(state, snapshot)),
  events: (events: PulseEvent[]) => useLiveStore.setState((state) => applyEvents(state, events)),
  connection: (connection: Connection) => useLiveStore.setState({ connection }),
  reset: () => useLiveStore.setState(emptyLiveState, true),
};
