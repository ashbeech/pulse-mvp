// Concept: observe from outside. The Lab asks each replica directly instead of going through Redis or Nginx,
// so measurements continue while either of them is the thing that is broken.
import type { FeatureFlags, LabPoint } from '@pulse/contracts';
import { INTERNAL_TOKEN_HEADER, type Logger, type MetricsSnapshot } from '@pulse/platform';
import type { DockerControl, ProjectContainer } from '../chaos/docker.ts';
import { toPoint, type RelayMetrics, type Scrape } from './aggregate.ts';

const INTERVAL_MS = 1_000;
const KEEP_POINTS = 600;

export class Scraper {
  readonly #docker: DockerControl;
  readonly #token: string;
  readonly #logger: Logger;
  #timer: NodeJS.Timeout | undefined;
  #scrapes: Scrape[] = [];
  containers: ProjectContainer[] = [];
  points: LabPoint[] = [];

  constructor(docker: DockerControl, token: string, logger: Logger) {
    this.#docker = docker;
    this.#token = token;
    this.#logger = logger;
  }

  start(): void {
    let busy = false;
    this.#timer = setInterval(() => {
      if (busy) return;
      busy = true;
      this.scrape()
        .catch((error: Error) => this.#logger.warn({ err: error.message }, 'scrape failed'))
        .finally(() => (busy = false));
    }, INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  async scrape(): Promise<Scrape> {
    this.containers = await this.#docker.list();
    const running = (service: string) => this.containers.filter((item) => item.service === service && item.running && item.address);
    const [replicas, relay] = await Promise.all([
      Promise.all(running('api').map(async (item) => [item.name, await this.#get<MetricsSnapshot>(`http://${item.address}:3000`)] as const)),
      Promise.all(running('relay').map((item) => this.#get<RelayMetrics>(`http://${item.address}:9000`))),
    ]);
    const scrape: Scrape = {
      at: Date.now(),
      replicas: Object.fromEntries(replicas.filter((entry): entry is [string, MetricsSnapshot] => entry[1] !== null)),
      relay: relay[0] ?? null,
    };
    this.#scrapes = [...this.#scrapes.slice(-9), scrape];
    const point = toPoint(this.#scrapes);
    if (point) this.points = [...this.points.slice(1 - KEEP_POINTS), point];
    return scrape;
  }

  /** Changes every running replica, so a comparison never mixes settings. */
  async setFlags(flags: FeatureFlags): Promise<void> {
    const replicas = this.containers.filter((item) => item.service === 'api' && item.running && item.address);
    const results = await Promise.all(
      replicas.map((item) =>
        fetch(`http://${item.address}:3000/internal/flags`, {
          method: 'PUT', headers: { [INTERNAL_TOKEN_HEADER]: this.#token, 'content-type': 'application/json' },
          body: JSON.stringify(flags), signal: AbortSignal.timeout(3_000),
        }),
      ),
    );
    if (results.some((response) => !response.ok)) throw new Error('A replica did not accept the new flags');
  }

  async #get<T>(base: string): Promise<T | null> {
    try {
      const response = await fetch(`${base}/internal/metrics`, { headers: { [INTERNAL_TOKEN_HEADER]: this.#token }, signal: AbortSignal.timeout(800) });
      return response.ok ? ((await response.json()) as T) : null;
    } catch {
      return null;
    }
  }
}
