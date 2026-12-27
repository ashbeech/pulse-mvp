// Concept: one shared connection for the whole app. Components never open their own stream.
// The cleanup function closes it, clears the buffer and empties the store on sign-out.
import { useEffect } from 'react';
import { fetchSnapshot, queryClient, signOutLocally } from '../api/queries.ts';
import { EventBuffer } from './event-buffer.ts';
import { liveActions, useLiveStore } from './live-store.ts';
import { LiveClient } from './sse-client.ts';

const RELOAD_FOR_NEW_MACHINE_MS = 10_000;

/** `sessionKey` changes with the user or the organisation, which closes the old stream and empties the store. */
export function useLiveFeed(sessionKey: string): void {
  useEffect(() => {
    const buffer = new EventBuffer((events) => {
      liveActions.events(events);
      if (events.some((event) => event.type.startsWith('alert.'))) void queryClient.invalidateQueries({ queryKey: ['alerts'] });
    });
    let reloadedAt = Date.now();
    const client = new LiveClient({
      fetchSnapshot,
      openStream: (url) => new EventSource(url),
      onSnapshot: (snapshot) => {
        buffer.flush();
        liveActions.snapshot(snapshot);
      },
      onEvents: (events) => {
        buffer.push(events);
        // A machine enrolled after the snapshot. Only a new snapshot has its name and details.
        const { machines } = useLiveStore.getState();
        if (Date.now() - reloadedAt > RELOAD_FOR_NEW_MACHINE_MS && events.some((event) => !machines[event.machineId])) {
          reloadedAt = Date.now();
          client.reload();
        }
      },
      onConnection: liveActions.connection,
      onSignedOut: signOutLocally,
    });
    client.start();
    return () => {
      client.stop();
      buffer.clear();
      liveActions.reset();
    };
  }, [sessionKey]);
}
