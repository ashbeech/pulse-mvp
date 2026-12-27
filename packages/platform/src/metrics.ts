// Concept: metrics that can be added across replicas. Percentiles cannot be averaged, but
// histogram buckets can be summed, so the Lab merges buckets first and calculates p95 last.
const BUCKET_LIMITS_MS = [1, 2, 5, 10, 20, 35, 50, 75, 100, 150, 250, 400, 600, 1_000, 2_000, 5_000, 10_000];

export type HistogramSnapshot = { limits: number[]; counts: number[]; count: number; sum: number };
export type MetricsSnapshot = {
  counters: Record<string, number>;
  gauges: Record<string, number>;
  histograms: Record<string, HistogramSnapshot>;
};

const emptyHistogram = (): HistogramSnapshot => ({
  limits: [...BUCKET_LIMITS_MS],
  // One extra bucket for values above the last limit.
  counts: new Array<number>(BUCKET_LIMITS_MS.length + 1).fill(0),
  count: 0,
  sum: 0,
});

export class MetricsRegistry {
  readonly #counters = new Map<string, number>();
  readonly #gauges = new Map<string, () => number>();
  readonly #histograms = new Map<string, HistogramSnapshot>();

  increment(name: string, by = 1): void {
    this.#counters.set(name, (this.#counters.get(name) ?? 0) + by);
  }

  /** The function runs at scrape time, so the value is always current. */
  gauge(name: string, read: () => number): void {
    this.#gauges.set(name, read);
  }

  observe(name: string, valueMs: number): void {
    let histogram = this.#histograms.get(name);
    if (!histogram) {
      histogram = emptyHistogram();
      this.#histograms.set(name, histogram);
    }
    const found = histogram.limits.findIndex((limit) => valueMs <= limit);
    const bucket = found === -1 ? histogram.limits.length : found;
    histogram.counts[bucket] = (histogram.counts[bucket] ?? 0) + 1;
    histogram.count += 1;
    histogram.sum += valueMs;
  }

  snapshot(): MetricsSnapshot {
    return {
      counters: Object.fromEntries(this.#counters),
      gauges: Object.fromEntries([...this.#gauges].map(([name, read]) => [name, read()])),
      histograms: Object.fromEntries([...this.#histograms].map(([name, value]) => [name, structuredClone(value)])),
    };
  }
}

export function mergeHistograms(parts: HistogramSnapshot[]): HistogramSnapshot {
  const merged = emptyHistogram();
  for (const part of parts) {
    if (part.limits.join() !== merged.limits.join()) throw new Error('Cannot merge histograms with different buckets');
    part.counts.forEach((count, i) => (merged.counts[i] = (merged.counts[i] ?? 0) + count));
    merged.count += part.count;
    merged.sum += part.sum;
  }
  return merged;
}

/** An estimate, interpolated inside the bucket that holds the requested rank. Null when nothing was recorded. */
export function percentile(histogram: HistogramSnapshot, quantile: number): number | null {
  if (histogram.count === 0) return null;
  const rank = quantile * histogram.count;
  let seen = 0;
  for (const [i, count] of histogram.counts.entries()) {
    if (count > 0 && seen + count >= rank) {
      const lower = histogram.limits[i - 1] ?? 0;
      const upper = histogram.limits[i] ?? lower;
      return lower + (upper - lower) * ((rank - seen) / count);
    }
    seen += count;
  }
  return histogram.limits.at(-1) ?? null;
}
