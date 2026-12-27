// Concept: a spike test. Traffic jumps to twenty times normal and falls back, like 9 a.m. on a working day.
// The question is whether the system recovers, so the targets are looser than in the steady test.
import { login, openDashboard } from './lib.js';

export const options = {
  scenarios: {
    morning: {
      executor: 'ramping-arrival-rate', startRate: 10, timeUnit: '1s', preAllocatedVUs: 200, maxVUs: 400,
      stages: [{ target: 10, duration: '8s' }, { target: 200, duration: '4s' }, { target: 200, duration: '15s' }, { target: 10, duration: '4s' }, { target: 10, duration: '9s' }],
    },
  },
  thresholds: { http_req_failed: ['rate<0.05'], http_req_duration: ['p(95)<1500'] },
};
export const setup = login;
export default openDashboard;
