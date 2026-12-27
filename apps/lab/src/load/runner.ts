// Concept: honest load testing. Real HTTP requests go through Nginx, and every response time is kept,
// so the percentiles are exact. The generator shares this laptop with the system it measures.
import autocannon from 'autocannon';
import type { LoadResult } from '@pulse/contracts';
import type { LoadProfile } from './profiles.ts';

export type LoadMeasurement = Omit<LoadResult, 'protection' | 'historyQueries'>;

/** Exact, from sorted values. Null when nothing was measured. */
export function exactPercentile(values: number[], quantile: number): number | null {
  if (values.length === 0) return null;
  const sorted = Float64Array.from(values).sort();
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)]! * 10) / 10;
}

type Tally = { times: number[]; succeeded: number; refused: number; failed: number };

function fire(url: string, cookie: string, path: string, connections: number, seconds: number): Promise<Tally> {
  const tally: Tally = { times: [], succeeded: 0, refused: 0, failed: 0 };
  const options = {
    url, connections, duration: seconds, timeout: 10, headers: { cookie },
    requests: [{ method: 'GET' as const, path }],
  };
  return new Promise((resolve, reject) => {
    const instance = autocannon(options, (error, result) => {
      if (error) return reject(error);
      tally.failed += result.errors;
      resolve(tally);
    });
    instance.on('response', (_client, status, _bytes, ms) => {
      if (status === 200) {
        tally.succeeded += 1;
        // A refusal is quick, so counting it would make an overloaded system look fast.
        tally.times.push(ms);
      } else if (status === 503 || status === 429) tally.refused += 1;
      else tally.failed += 1;
    });
  });
}

export async function runLoad(url: string, cookie: string, profile: LoadProfile): Promise<LoadMeasurement> {
  const { connections, seconds } = profile;
  const startedAt = performance.now();
  const [main, essential] = await Promise.all([
    fire(url, cookie, profile.path, connections, seconds),
    profile.essentialPath ? fire(url, cookie, profile.essentialPath, 5, seconds) : null,
  ]);
  const elapsed = (performance.now() - startedAt) / 1_000;
  const requests = main.succeeded + main.refused + main.failed;
  return {
    connections,
    seconds: Math.round(elapsed * 10) / 10,
    requests,
    requestsPerSecond: Math.round(requests / elapsed),
    p50: exactPercentile(main.times, 0.5),
    p95: exactPercentile(main.times, 0.95),
    p99: exactPercentile(main.times, 0.99),
    succeeded: main.succeeded,
    refused: main.refused,
    failed: main.failed,
    essential: essential && {
      succeeded: essential.succeeded, failed: essential.failed + essential.refused, p95: exactPercentile(essential.times, 0.95),
    },
  };
}
