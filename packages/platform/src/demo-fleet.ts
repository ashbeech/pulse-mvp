// Concept: deterministic fixtures. Ids are derived from names, so the seed and the simulator
// agree on 1,000 machine identities without the simulator needing database access.
import { createHash } from 'node:crypto';

export type DemoMachine = {
  id: string;
  organisationId: string;
  hostname: string;
  kind: 'workstation' | 'vdi';
  os: string;
  location: string;
  cpuCores: number;
  memoryGb: number;
};

/** A stable UUID in the RFC 9562 version 8 layout, which is reserved for custom schemes. */
export function stableUuid(name: string): string {
  const bytes = createHash('sha256').update(`pulse:${name}`).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export const DEMO_ORGANISATIONS = [
  { id: stableUuid('org:acme'), slug: 'acme', name: 'Acme Corporation', machineCount: 700 },
  { id: stableUuid('org:globex'), slug: 'globex', name: 'Globex', machineCount: 300 },
] as const;
export type DemoOrganisation = (typeof DEMO_ORGANISATIONS)[number];

const SITES = [
  { code: 'LON', location: 'London' },
  { code: 'NYC', location: 'New York' },
  { code: 'AMS', location: 'Amsterdam' },
  { code: 'SIN', location: 'Singapore' },
] as const;
const HARDWARE = [
  { cpuCores: 4, memoryGb: 8 },
  { cpuCores: 8, memoryGb: 16 },
  { cpuCores: 8, memoryGb: 32 },
] as const;

export function demoMachines(organisation: DemoOrganisation): DemoMachine[] {
  return Array.from({ length: organisation.machineCount }, (_, i) => {
    const site = SITES[i % SITES.length] ?? SITES[0];
    const hardware = HARDWARE[i % HARDWARE.length] ?? HARDWARE[0];
    const isVdi = i % 5 === 0;
    const hostname = `${site.code}-${isVdi ? 'VDI' : 'WS'}-${String(i + 1).padStart(3, '0')}`;
    return {
      id: stableUuid(`machine:${organisation.slug}:${hostname}`),
      organisationId: organisation.id,
      hostname,
      kind: isVdi ? 'vdi' : 'workstation',
      os: isVdi ? 'Windows Server 2025' : 'Windows 11',
      location: site.location,
      ...hardware,
    };
  });
}
