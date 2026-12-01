import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

export const expectedRateLimits = new Counter('expected_http_429');
export const unexpectedErrors = new Counter('unexpected_http_errors');
export const timeouts = new Counter('request_timeouts');
export const requestLatency = new Trend('request_latency_ms', true);

export const target = __ENV.TARGET_URL || 'http://localhost:5000';
if (!/^http:\/\/(localhost|127\.0\.0\.1):5000$/.test(target)) {
  throw new Error('Safety stop: TARGET_URL must be exactly http://localhost:5000 or http://127.0.0.1:5000.');
}

export function makeOptions(vus, durationOrStages) {
  if (vus > 100) throw new Error('Safety stop: k6 ceiling is 100 virtual users.');
  const options = {
    thresholds: {
      http_req_duration: ['p(95)<250', 'p(99)<1000'],
      unexpected_http_errors: ['count<1'],
      request_timeouts: ['count<1'],
    },
    noConnectionReuse: false,
  };
  if (typeof durationOrStages === 'string') {
    return { ...options, vus, duration: durationOrStages };
  }
  return { ...options, stages: durationOrStages };
}

export function readWorkload() {
  const responses = [
    http.get(`${target}/health/live`, { tags: { route: 'health_live' } }),
    http.get(`${target}/api/auth/me`, { tags: { route: 'auth_me' } }),
  ];
  for (const response of responses) {
    requestLatency.add(response.timings.duration);
    if (response.status === 429) expectedRateLimits.add(1);
    else if (response.status >= 500 || response.status === 0) {
      unexpectedErrors.add(1);
      if (response.status === 0) timeouts.add(1);
    }
    check(response, { 'response is not an unexpected server error': (res) => res.status < 500 || res.status === 429 });
  }
  sleep(Math.random() * 1.5 + 0.5);
}
