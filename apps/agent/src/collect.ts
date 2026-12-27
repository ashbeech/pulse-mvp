// Concept: a real monitoring agent. It reads only totals from the operating system: CPU, memory, disk and uptime.
// It never reads process names, files, windows or anything a person typed.
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import type { EnrolRequest, TelemetrySample } from '@pulse/contracts';

type CpuTimes = { idle: number; total: number };

function readCpu(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { idle, total };
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 1_000) / 10)) : 0);

/** CPU use is the change between two readings, so the first call covers the time since this object was created. */
export class Collector {
  #cpu = readCpu();
  #sequence = 0;
  readonly #requests: { ok: boolean; ms: number }[] = [];

  /** Latency and loss are measured on the agent's own reports, because that is the path that matters here. */
  recordRequest(ok: boolean, ms: number): void {
    this.#requests.push({ ok, ms });
    if (this.#requests.length > 20) this.#requests.shift();
  }

  async sample(machineId: string, now = Date.now()): Promise<TelemetrySample> {
    const cpu = readCpu();
    const total = cpu.total - this.#cpu.total;
    const idle = cpu.idle - this.#cpu.idle;
    this.#cpu = cpu;
    const disk = await statfs(os.homedir());
    const answered = this.#requests.filter((request) => request.ok);
    this.#sequence = Math.max(this.#sequence + 1, now);
    return {
      machineId,
      sequence: this.#sequence,
      measuredAt: new Date(now).toISOString(),
      cpuPercent: percent(total - idle, total),
      memoryPercent: percent(os.totalmem() - process.availableMemory(), os.totalmem()),
      diskPercent: percent(Number(disk.blocks) - Number(disk.bavail), Number(disk.blocks)),
      networkLatencyMs: Math.round((answered.at(-1)?.ms ?? 0) * 10) / 10,
      packetLossPercent: percent(this.#requests.length - answered.length, this.#requests.length),
      uptimeSeconds: Math.floor(os.uptime()),
    };
  }
}

const SYSTEMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export function describeMachine(location: string): EnrolRequest {
  return {
    // Keeps only characters the server accepts, and drops a suffix such as ".local".
    hostname: (os.hostname().split('.')[0] ?? '').replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 63) || 'agent',
    kind: 'workstation',
    os: `${SYSTEMS[os.platform()] ?? os.platform()} ${os.release()}`,
    location,
    cpuCores: Math.max(1, os.cpus().length),
    memoryGb: Math.max(1, Math.round(os.totalmem() / 1024 ** 3)),
  };
}
