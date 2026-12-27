// Concept: tenant isolation is tested from the outside, over HTTP, as an attacker would try it.
// Every attempt to reach another organisation must fail.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AlertPageSchema, CurrentUserSchema, FleetHistorySchema, FleetSnapshotSchema, MachineHistorySchema, MachineStateSchema,
} from '@pulse/contracts';
import { alerts } from '@pulse/database';
import { stableUuid } from '@pulse/platform';
import { startTestApp, type TestApp } from './test-app.ts';
import { acme, freshMachine, globex, globexMachine } from './helpers.ts';

let app: TestApp;
let acmeCookie: string;
let globexCookie: string;
const acmeMachine = freshMachine();

beforeAll(async () => {
  app = await startTestApp('api');
  [acmeCookie, globexCookie] = await Promise.all([app.login('viewer@acme.example'), app.login('admin@globex.example')]);
  const alert = (name: string, organisationId: string, machineId: string, minutesAgo: number, resolved: boolean) => ({
    id: stableUuid(name), organisationId, machineId, rule: 'cpu_high' as const, severity: 'critical' as const, value: 96,
    openedAt: new Date(Date.now() - minutesAgo * 60_000), resolvedAt: resolved ? new Date() : null,
  });
  await app.database.db.insert(alerts).values([
    alert('a1', acme.id, acmeMachine, 30, true), alert('a2', acme.id, acmeMachine, 20, true), alert('a3', acme.id, acmeMachine, 10, false),
    alert('g1', globex.id, globexMachine, 5, false),
  ]);
});
afterAll(() => app.stop());

const attemptLogin = (email: string, password: string) =>
  fetch(`${app.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });

describe('login', () => {
  it('sets a cookie that scripts and other sites cannot use', async () => {
    const response = await attemptLogin('admin@acme.example', 'integration-test-password');
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    const user = CurrentUserSchema.parse(await response.json());
    expect(user).toMatchObject({ role: 'admin', isOperator: true, organisation: { id: acme.id } });
    expect(CurrentUserSchema.parse(await (await app.get('/api/auth/me', cookie.split(';')[0])).json())).toEqual(user);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const [wrong, unknown] = await Promise.all([attemptLogin('viewer@globex.example', 'nope'), attemptLogin('nobody@acme.example', 'nope')]);
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it('slows down repeated guesses', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await attemptLogin('target@acme.example', 'guess')).status);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('reads', () => {
  it('returns the whole fleet of the signed-in organisation and nothing else', async () => {
    const [ours, theirs] = await Promise.all(
      [acmeCookie, globexCookie].map(async (cookie) => FleetSnapshotSchema.parse(await (await app.get('/api/fleet/snapshot', cookie)).json())),
    );
    expect([ours!.machines.length, theirs!.machines.length]).toEqual([700, 300]);
    const ids = new Set(ours!.machines.map((state) => state.machine.id));
    expect(theirs!.machines.some((state) => ids.has(state.machine.id))).toBe(false);
    expect(ours!.openAlerts.map((alert) => alert.id)).toEqual([stableUuid('a3')]);
    expect(ours!.cursor).toBe('0-0');
  });

  it('returns machine and fleet history in buckets', async () => {
    const machine = MachineHistorySchema.parse(await (await app.get(`/api/machines/${acmeMachine}/history?range=2h`, acmeCookie)).json());
    const fleet = FleetHistorySchema.parse(await (await app.get('/api/fleet/history?range=15m', acmeCookie)).json());
    expect(machine.points.length).toBeGreaterThan(110);
    expect(machine.points.every((point) => point.cpuMax >= point.cpuAvg)).toBe(true);
    expect(fleet.points.every((point) => point.samples % 700 === 0)).toBe(true);
  });

  it('pages through alerts without repeating any', async () => {
    const first = AlertPageSchema.parse(await (await app.get('/api/alerts?limit=2', acmeCookie)).json());
    const second = AlertPageSchema.parse(await (await app.get(`/api/alerts?limit=2&before=${first.nextBefore}`, acmeCookie)).json());
    expect([...first.alerts, ...second.alerts].map((alert) => alert.id)).toEqual(['a3', 'a2', 'a1'].map(stableUuid));
    expect(second.nextBefore).toBeNull();
  });
});

describe('tenant isolation', () => {
  it("answers 404 for another organisation's machine, the same as for one that does not exist", async () => {
    for (const path of ['', '/history?range=15m']) {
      const foreign = await app.get(`/api/machines/${globexMachine}${path}`, acmeCookie);
      const missing = await app.get(`/api/machines/${stableUuid('nothing')}${path}`, acmeCookie);
      expect([foreign.status, missing.status]).toEqual([404, 404]);
      expect(await foreign.json()).toEqual(await missing.json());
    }
    const own = await app.get(`/api/machines/${globexMachine}`, globexCookie);
    expect(MachineStateSchema.parse(await own.json()).machine.id).toBe(globexMachine);
  });

  it('never returns foreign alerts, even when asked for the machine directly', async () => {
    const page = AlertPageSchema.parse(await (await app.get(`/api/alerts?machineId=${globexMachine}`, acmeCookie)).json());
    expect(page.alerts).toEqual([]);
  });

  it('ignores an attempt to name an organisation in the request', async () => {
    const response = await app.get(`/api/alerts?organisationId=${globex.id}`, acmeCookie);
    expect(response.status).toBe(400);
  });

  it('requires a session on every read', async () => {
    const paths = ['/api/auth/me', '/api/fleet/snapshot', '/api/fleet/history', `/api/machines/${acmeMachine}`, `/api/machines/${acmeMachine}/history`, '/api/alerts', '/api/stream'];
    const statuses = await Promise.all(paths.map(async (path) => (await app.get(path)).status));
    expect(statuses).toEqual(paths.map(() => 401));
  });
});
