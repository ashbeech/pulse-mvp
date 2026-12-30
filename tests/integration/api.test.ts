// Concept: tenant isolation is tested from the outside, over HTTP, as an attacker would try it.
// Every attempt to reach another organisation must fail.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AlertPageSchema, CurrentUserSchema, EnrolResponseSchema, FleetHistorySchema, FleetSnapshotSchema, MachineHistorySchema, MachineStateSchema,
} from '@pulse/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { alerts, telemetrySamples } from '@pulse/database';
import { demoMachines, stableUuid } from '@pulse/platform';
import { startTestApp, type TestApp } from './test-app.ts';
import { TEST_SEED } from './test-database.ts';
import { acme, freshMachine, globex, globexMachine, sampleFor } from './helpers.ts';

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

describe('organisations', () => {
  const post = (path: string, cookie: string, body: object) =>
    fetch(`${app.url}${path}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('lets a member of both switch, and changes what every read returns', async () => {
    const cookie = await app.login('consultant@pulse.example');
    const before = CurrentUserSchema.parse(await (await app.get('/api/auth/me', cookie)).json());
    expect(before.organisations.map((item) => item.id)).toEqual([acme.id, globex.id]);
    const switched = await post('/api/auth/switch', cookie, { organisationId: globex.id });
    const next = switched.headers.get('set-cookie')!.split(';')[0]!;
    expect(CurrentUserSchema.parse(await switched.json()).organisation.id).toBe(globex.id);
    expect((await app.get(`/api/machines/${globexMachine}`, next)).status).toBe(200);
    expect((await app.get(`/api/machines/${acmeMachine}`, next)).status).toBe(404);
  });

  it('refuses an organisation the user does not belong to, and gives no new cookie', async () => {
    const response = await post('/api/auth/switch', acmeCookie, { organisationId: globex.id });
    expect([response.status, response.headers.get('set-cookie')]).toEqual([404, null]);
  });
});

describe('agent enrolment', () => {
  const call = (path: string, token: string, body: object) =>
    fetch(`${app.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const details = { hostname: 'TEST-LAPTOP', kind: 'workstation', os: 'macOS', location: 'Desk', cpuCores: 8, memoryGb: 16 };
  const report = (token: string, machineId: string) => call('/api/ingest/telemetry', token, { samples: [sampleFor(machineId)] });

  it('gives a machine its own token, which works for that machine only', async () => {
    const enrolled = EnrolResponseSchema.parse(await (await call('/api/agents/enrol', TEST_SEED.agentTokens.enrolment, details)).json());
    expect((await report(enrolled.token, enrolled.machineId)).status).toBe(200);
    expect((await report(enrolled.token, acmeMachine)).status).toBe(403);
    expect((await app.get(`/api/machines/${enrolled.machineId}`, acmeCookie)).status).toBe(200);

    const again = EnrolResponseSchema.parse(await (await call('/api/agents/enrol', TEST_SEED.agentTokens.enrolment, details)).json());
    expect(again.machineId).toBe(enrolled.machineId);
    expect((await report(again.token, again.machineId)).status).toBe(200);
  });

  it('keeps the powers of each kind of token apart', async () => {
    expect((await report(TEST_SEED.agentTokens.enrolment, acmeMachine)).status).toBe(403);
    expect((await call('/api/agents/enrol', TEST_SEED.agentTokens.acme, details)).status).toBe(403);
    expect((await call('/api/agents/enrol', TEST_SEED.agentTokens.enrolment, { ...details, hostname: '<script>' })).status).toBe(400);
  });
});

describe('reads', () => {
  it('returns the whole fleet of the signed-in organisation and nothing else', async () => {
    const [ours, theirs] = await Promise.all(
      [acmeCookie, globexCookie].map(async (cookie) => FleetSnapshotSchema.parse(await (await app.get('/api/fleet/snapshot', cookie)).json())),
    );
    // One more than the seed: the machine enrolled above.
    expect([ours!.machines.length, theirs!.machines.length]).toEqual([701, 300]);
    const ids = new Set(ours!.machines.map((state) => state.machine.id));
    expect(theirs!.machines.some((state) => ids.has(state.machine.id))).toBe(false);
    expect(ours!.openAlerts.map((alert) => alert.id)).toEqual([stableUuid('a3')]);
    expect(ours!.cursor).toBe('0-0');
  });

  it('answers a whole day from rollups', async () => {
    const day = MachineHistorySchema.parse(await (await app.get(`/api/machines/${acmeMachine}/history?range=24h`, acmeCookie)).json());
    expect(day.points.length).toBeGreaterThan(135);
    expect(Date.parse(day.points[0]!.at)).toBeLessThan(Date.now() - 22 * 3_600_000);
  });

  it('returns machine and fleet history in buckets', async () => {
    const machine = MachineHistorySchema.parse(await (await app.get(`/api/machines/${acmeMachine}/history?range=2h`, acmeCookie)).json());
    // Seeded samples leave the 15-minute window as the run goes on. Counting them on both sides of the request gives the
    // exact answer at any speed.
    const seededInWindow = () => app.database.db.$count(telemetrySamples, and(
      eq(telemetrySamples.machineId, demoMachines(acme)[0]!.id), sql`${telemetrySamples.measuredAt} > now() - interval '15 minutes'`));
    const before = await seededInWindow();
    const fleet = FleetHistorySchema.parse(await (await app.get('/api/fleet/history?range=15m', acmeCookie)).json());
    const after = await seededInWindow();
    expect(machine.points.length).toBeGreaterThan(110);
    expect(machine.points.every((point) => point.cpuMax >= point.cpuAvg)).toBe(true);
    // Some buckets hold only the machine enrolled above, because the seeded samples are 30 seconds apart.
    const full = fleet.points.filter((point) => point.samples >= 700).length;
    expect(after).toBeGreaterThan(0);
    expect(full).toBeGreaterThanOrEqual(after);
    expect(full).toBeLessThanOrEqual(before);
    // Acme has about 700 machines and both organisations have 1,000, so a full bucket this size would include Globex.
    expect(Math.max(...fleet.points.map((point) => point.samples))).toBeLessThan(1_000);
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
