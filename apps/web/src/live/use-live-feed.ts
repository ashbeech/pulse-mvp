// Concept: one shared connection for the whole app. Components never open their own stream.
// The cleanup function closes it, clears the buffer and empties the store on sign-out.
import { useEffect } from 'react';
import { fetchSnapshot, queryClient, signOutLocally } from '../api/queries.ts';
import { EventBuffer } from './event-buffer.ts';
import { liveActions } from './live-store.ts';
import { LiveClient } from './sse-client.ts';

export function useLiveFeed(userId: string): void {
  useEffect(() => {
    const buffer = new EventBuffer((events) => {
      liveActions.events(events);
      if (events.some((event) => event.type.startsWith('alert.'))) void queryClient.invalidateQueries({ queryKey: ['alerts'] });
    });
    const client = new LiveClient({
      fetchSnapshot,
      openStream: (url) => new EventSource(url),
      onSnapshot: (snapshot) => {
        buffer.flush();
        liveActions.snapshot(snapshot);
      },
      onEvents: (events) => buffer.push(events),
      onConnection: liveActions.connection,
      onSignedOut: signOutLocally,
    });
    client.start();
    return () => {
      client.stop();
      buffer.clear();
      liveActions.reset();
    };
  }, [userId]);
}
