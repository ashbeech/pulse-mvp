// Concept: a load test. It applies expected traffic and fails if the targets are missed.
// Ten people open the dashboard every second for 40 seconds.
import { login, openDashboard } from './lib.js';

export const options = {
  scenarios: { steady: { executor: 'constant-arrival-rate', rate: 10, timeUnit: '1s', duration: '40s', preAllocatedVUs: 30 } },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<300'], checks: ['rate>0.99'], dropped_iterations: ['count==0'] },
};
export const setup = login;
export default openDashboard;
