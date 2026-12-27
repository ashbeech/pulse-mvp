// Concept: snapshot, stream, recover. Load a snapshot, stream from its cursor, and after a disconnect continue from
// the last event seen. If live delivery is down, poll the snapshot until it returns.
import { StreamMessageSchema, type FleetSnapshot, type PulseEvent } from '@pulse/contracts';
import { isUnauthenticated } from '../api/client.ts';
import type { Connection } from './live-store.ts';

export const POLL_MS = 5_000;
/** The server sends a heartbeat every 15 seconds. Two missed ones mean the connection is dead. */
export const SILENCE_MS = 40_000;
const MAX_BACKOFF_MS = 10_000;

export type EventSourceLike = Pick<EventSource, 'addEventListener' | 'close'>;
export type LiveClientOptions = {
  fetchSnapshot: () => Promise<FleetSnapshot>;
  openStream: (url: string) => EventSourceLike;
  onSnapshot: (snapshot: FleetSnapshot) => void;
  onEvents: (events: PulseEvent[]) => void;
  onConnection: (connection: Connection) => void;
  onSignedOut: () => void;
  random?: () => number;
};

/** Full jitter, so browsers cut off by the same replica do not all return at the same moment. */
export const reconnectDelay = (attempt: number, random: () => number) => random() * Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt);

export class LiveClient {
  readonly #options: LiveClientOptions;
  #stream: EventSourceLike | null = null;
  #cursor: string | null = null;
  #attempt = 0;
  #degraded = false;
  #stopped = false;
  /** Changes whenever a snapshot still on its way would be out of date by the time it arrives. */
  #generation = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #pollTimer: ReturnType<typeof setTimeout> | undefined;
  #silenceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LiveClientOptions) {
    this.#options = options;
  }

  start(): void {
    this.#options.onConnection('connecting');
    void this.#resync();
  }

  /** Starts again from a fresh snapshot, for example when a new machine appears. */
  reload(): void {
    void this.#resync();
  }

  stop(): void {
    this.#stopped = true;
    this.#closeStream();
    clearTimeout(this.#reconnectTimer);
    clearTimeout(this.#pollTimer);
  }

  /** Closes the stream before loading the snapshot, so an older snapshot cannot overwrite newer events. */
  async #resync(): Promise<void> {
    this.#closeStream();
    this.#degraded = false;
    clearTimeout(this.#pollTimer);
    if (await this.#loadSnapshot()) this.#connect();
    else this.#reconnectLater(true);
  }

  async #loadSnapshot(): Promise<boolean> {
    this.#generation += 1;
    const generation = this.#generation;
    try {
      const snapshot = await this.#options.fetchSnapshot();
      if (this.#stopped || generation !== this.#generation) return false;
      this.#options.onSnapshot(snapshot);
      this.#cursor = snapshot.cursor;
      return true;
    } catch (error) {
      if (isUnauthenticated(error) && !this.#stopped) {
        this.stop();
        this.#options.onSignedOut();
      }
      return false;
    }
  }

  #connect(): void {
    if (this.#stopped) return;
    const url = this.#cursor ? `/api/stream?cursor=${encodeURIComponent(this.#cursor)}` : '/api/stream';
    const stream = this.#options.openStream(url);
    this.#stream = stream;
    this.#watchForSilence();
    stream.addEventListener('ping', () => this.#watchForSilence());
    stream.addEventListener('message', (message) => {
      if (this.#stream === stream) this.#receive(message as MessageEvent<string>);
    });
    // The browser's own retry cannot add jitter and gives up after an error status, so we reconnect ourselves.
    stream.addEventListener('error', () => {
      if (this.#stream === stream) this.#reconnectLater(false);
    });
  }

  #receive({ data, lastEventId }: MessageEvent<string>): void {
    this.#watchForSilence();
    const parsed = StreamMessageSchema.safeParse(JSON.parse(data));
    if (!parsed.success) return void this.#resync();
    const message = parsed.data;
    if (message.kind === 'events') {
      this.#options.onEvents(message.events);
      if (lastEventId) this.#cursor = lastEventId;
    } else if (message.kind === 'resync') {
      void this.#resync();
    } else if (message.status === 'degraded') {
      this.#degraded = true;
      this.#options.onConnection('polling');
      this.#poll();
    } else if (this.#degraded) {
      void this.#resync();
    } else {
      this.#attempt = 0;
      this.#generation += 1;
      clearTimeout(this.#pollTimer);
      this.#options.onConnection('live');
    }
  }

  #poll(): void {
    clearTimeout(this.#pollTimer);
    this.#pollTimer = setTimeout(async () => {
      // Keeps the stream's own cursor. A snapshot taken now may have none.
      const cursor = this.#cursor;
      if (await this.#loadSnapshot()) this.#cursor = cursor;
      if (!this.#stopped && (this.#degraded || !this.#stream)) this.#poll();
    }, POLL_MS);
  }

  #reconnectLater(needsSnapshot: boolean): void {
    if (this.#stopped) return;
    this.#closeStream();
    this.#attempt += 1;
    // One quick retry is normal when a replica stops. After that, poll so the page is not frozen.
    this.#options.onConnection(this.#attempt > 3 ? 'polling' : 'reconnecting');
    if (this.#attempt === 3) this.#poll();
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = setTimeout(
      () => (needsSnapshot ? void this.#resync() : this.#connect()),
      reconnectDelay(this.#attempt, this.#options.random ?? Math.random),
    );
  }

  #watchForSilence(): void {
    clearTimeout(this.#silenceTimer);
    this.#silenceTimer = setTimeout(() => this.#reconnectLater(false), SILENCE_MS);
  }

  #closeStream(): void {
    clearTimeout(this.#silenceTimer);
    this.#stream?.close();
    this.#stream = null;
  }
}
