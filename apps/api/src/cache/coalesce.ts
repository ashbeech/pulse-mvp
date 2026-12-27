// Concept: single flight. When many requests want the same missing value at once, the first one does the work
// and the rest wait for its result. This stops a cache miss from becoming a stampede.
export class SingleFlight {
  readonly #running = new Map<string, Promise<unknown>>();

  /** Reports whether this call shared another caller's work. */
  async run<T>(key: string, work: () => Promise<T>): Promise<{ value: T; shared: boolean }> {
    const running = this.#running.get(key) as Promise<T> | undefined;
    if (running) return { value: await running, shared: true };
    const started = work().finally(() => this.#running.delete(key));
    this.#running.set(key, started);
    return { value: await started, shared: false };
  }
}
