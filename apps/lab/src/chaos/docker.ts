// Concept: real fault injection with a very small Docker client. It reaches Docker through the restricted proxy,
// and looks up container ids itself, so no id ever comes from a browser.
import { z } from 'zod';
import type { ControllableService } from '@pulse/contracts';
import { controllableService, PROJECT_LABEL, SERVICE_LABEL } from './allowlist.ts';

const ContainersSchema = z.array(
  z.object({
    Id: z.string().regex(/^[a-f0-9]{64}$/),
    Names: z.array(z.string()),
    State: z.string(),
    Labels: z.record(z.string(), z.string()),
    NetworkSettings: z.object({ Networks: z.record(z.string(), z.object({ IPAddress: z.string() })) }),
  }),
);

export type ProjectContainer = { id: string; name: string; service: string; running: boolean; address: string | null };

export class DockerControl {
  readonly #url: string;
  readonly #project: string;

  constructor(url: string, project: string) {
    this.#url = url;
    this.#project = project;
  }

  async list(): Promise<ProjectContainer[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [`${PROJECT_LABEL}=${this.#project}`] }));
    const response = await fetch(`${this.#url}/containers/json?all=true&filters=${filters}`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) throw new Error(`Docker answered ${response.status}`);
    return ContainersSchema.parse(await response.json())
      .filter((item) => item.Labels[PROJECT_LABEL] === this.#project)
      .map((item) => ({
        id: item.Id,
        name: (item.Names[0] ?? '').replace(`/${this.#project}-`, ''),
        service: item.Labels[SERVICE_LABEL] ?? '',
        running: item.State === 'running',
        address: Object.values(item.NetworkSettings.Networks).find((network) => network.IPAddress)?.IPAddress ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async stop(service: ControllableService, name?: string): Promise<string[]> {
    return this.#act(service, 'stop', true, name);
  }

  async start(service: ControllableService): Promise<string[]> {
    return this.#act(service, 'start', false);
  }

  async #act(service: ControllableService, action: 'start' | 'stop', running: boolean, name?: string): Promise<string[]> {
    const targets = (await this.list()).filter(
      (item) =>
        item.running === running && (!name || item.name === name) &&
        controllableService({ [PROJECT_LABEL]: this.#project, [SERVICE_LABEL]: item.service }, this.#project) === service,
    );
    await Promise.all(
      targets.map(async (target) => {
        const response = await fetch(`${this.#url}/containers/${target.id}/${action}`, { method: 'POST', signal: AbortSignal.timeout(20_000) });
        await response.arrayBuffer();
        // 304 means it was already in that state.
        if (!response.ok && response.status !== 304) throw new Error(`Docker answered ${response.status} to ${action} ${target.name}`);
      }),
    );
    return targets.map((target) => target.name);
  }
}
