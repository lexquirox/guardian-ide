// Prueba multiusuario realista contra staging con k6 (https://k6.io):
//   k6 run -e API=https://api-staging.tudominio.com -e TOKEN=... -e ORIGIN=https://ide.tudominio.com deploy/load/k6-multiusuario.js
// Simula usuarios que entran, revisan propuestas, la política y el historial, con pausas humanas.
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  scenarios: {
    usuarios: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 25 },   // calentamiento
        { duration: '3m', target: 100 },  // carga normal
        { duration: '2m', target: 250 },  // pico
        { duration: '1m', target: 0 },    // bajada
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300', 'p(99)<800'],
    checks: ['rate>0.99'],
  },
};

const API = __ENV.API;
const headers = { authorization: `Bearer ${__ENV.TOKEN}`, origin: __ENV.ORIGIN };

export default function () {
  check(http.get(`${API}/api/health`), { 'health 200': (r) => r.status === 200 });
  check(http.get(`${API}/api/guardian/pending`, { headers }), { 'pendientes 200': (r) => r.status === 200 });
  sleep(1 + Math.random() * 2);
  check(http.get(`${API}/api/guardian/policy`, { headers }), { 'política 200': (r) => r.status === 200 });
  sleep(1 + Math.random() * 3);
  check(http.get(`${API}/api/guardian/history`, { headers }), { 'historial 200': (r) => r.status === 200 });
  sleep(2 + Math.random() * 4);
}
