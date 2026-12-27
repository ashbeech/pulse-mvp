// Concept: shared setup for the k6 scripts. One login is shared by every virtual user,
// so the test measures the dashboard and not the deliberately slow password check.
import http from 'k6/http';
import { check } from 'k6';

export const BASE = __ENV.BASE_URL || 'http://nginx';

export function login() {
  const body = JSON.stringify({ email: 'viewer@acme.example', password: __ENV.DEMO_PASSWORD });
  const response = http.post(`${BASE}/api/auth/login`, body, { headers: { 'content-type': 'application/json' } });
  if (!check(response, { 'signed in': (r) => r.status === 200 })) throw new Error(`login answered ${response.status}`);
  return { cookie: `pulse_session=${response.cookies.pulse_session[0].value}` };
}

/** What a browser requests when someone opens the fleet page. */
export function openDashboard({ cookie }) {
  const responses = http.batch(
    ['/', '/api/auth/me', '/api/fleet/snapshot', '/api/fleet/history?range=15m'].map((path) => ['GET', `${BASE}${path}`, null, { headers: { cookie }, tags: { name: path } }]),
  );
  for (const response of responses) check(response, { 'answered 200': (r) => r.status === 200 });
}
