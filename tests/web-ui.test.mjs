import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRouteboard } from '../server.mjs';
import {
  ApiError, buildJobPatch, clearLocksPatch, createApi, describeExclusions, diffDrivers, errorFromEnvelope,
  previewVisits, reasonLabel, solverLabel,
} from '../web/api.mjs';
import {
  boundsOf, createProjection, decodePolyline, formatDuration, formatSeconds, parseClock, routePoints, summarizeRoute,
} from '../web/geometry.mjs';

const job = {
  id: 'stop-01', name: 'Fernhill Pantry', windowStart: '08:45', windowEnd: '10:45',
  assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
};
const unlocked = { assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null };

test('planning-day offsets format as HH:mm without the browser time zone', () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Singapore', 'Pacific/Kiritimati']) {
      process.env.TZ = tz;
      assert.equal(formatSeconds(32400), '09:00');
      assert.equal(formatSeconds(31892), '08:51');
    }
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
  assert.equal(formatSeconds(0), '00:00');
  assert.equal(formatSeconds(86399), '23:59');
  assert.equal(formatSeconds(null), '--:--');
  assert.equal(formatDuration(5400), '1h 30m');
  assert.equal(formatDuration(900), '15m');
});

test('HH:mm parser accepts valid clock times only', () => {
  assert.equal(parseClock('09:00'), 32400);
  assert.equal(parseClock('23:59'), 86340);
  assert.equal(parseClock(' 08:45 '), 31500);
  for (const bad of ['24:00', '9:00', '09:60', '', null, '09:00:00', 'ab:cd']) assert.equal(parseClock(bad), null, String(bad));
});

test('Google encoded polylines decode with the standard test vector', () => {
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [
    { latitude: 38.5, longitude: -120.2 },
    { latitude: 40.7, longitude: -120.95 },
    { latitude: 43.252, longitude: -126.453 },
  ]);
  assert.throws(() => decodePolyline('_p~iF~ps|U_'), /Truncated/);
  const path = [{ latitude: 1.3, longitude: 103.8 }, { latitude: 1.31, longitude: 103.81 }];
  assert.equal(routePoints({ path, encodedPolyline: null }), path);
  assert.equal(routePoints({ path, encodedPolyline: '_p~iF~ps|U_' }), path, 'malformed geometry falls back to path');
  assert.equal(routePoints({ path, encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }).length, 3);
});

test('bounding box projection keeps every point inside the canvas with north up', () => {
  const points = [
    { latitude: 1.3217, longitude: 103.7909 }, { latitude: 1.2809, longitude: 103.8422 },
    { latitude: 1.3785, longitude: 103.8487 }, { latitude: 1.3581, longitude: 103.9339 },
  ];
  const bounds = boundsOf(points, 0.1);
  assert.ok(bounds.minLat < 1.2809 && bounds.maxLat > 1.3785 && bounds.minLng < 103.7909 && bounds.maxLng > 103.9339);
  const { project, unproject } = createProjection(bounds, 1000, 620);
  for (const point of points) {
    const { x, y } = project(point);
    assert.ok(x > 0 && x < 1000 && y > 0 && y < 620, `${x},${y}`);
    const back = unproject({ x, y });
    assert.ok(Math.abs(back.latitude - point.latitude) < 1e-9 && Math.abs(back.longitude - point.longitude) < 1e-9);
  }
  assert.ok(project(points[2]).y < project(points[1]).y, 'higher latitude is drawn higher');
  assert.ok(project(points[3]).x > project(points[0]).x, 'higher longitude is drawn further east');
  assert.equal(boundsOf([]), null);
});

test('route summary totals legs and service time', () => {
  const route = {
    driverId: 'driver-1', startSeconds: 30000, endSeconds: 32716,
    visits: [{ jobId: 'stop-01', kind: 'delivery', startSeconds: 31500, endSeconds: 32400 }],
    legs: [{ distanceMeters: 2526, travelSeconds: 316 }, { distanceMeters: 2526, travelSeconds: 316 }],
  };
  assert.deepEqual(summarizeRoute(route), {
    deliveries: 1, pickups: 0, distanceMeters: 5052, drivingSeconds: 632, serviceSeconds: 900, startSeconds: 30000, endSeconds: 32716,
  });
  assert.equal(previewVisits({ routes: [route] }).get('stop-01').driverId, 'driver-1');
  assert.equal(previewVisits(null).size, 0);
});

test('API errors are parsed from the shared envelope', async () => {
  const stale = errorFromEnvelope(409, { error: { code: 'STALE_PROPOSAL', message: 'Planning changed since this preview. Prepare a new preview.' } });
  assert.ok(stale instanceof ApiError);
  assert.deepEqual([stale.status, stale.code, stale.message], [409, 'STALE_PROPOSAL', 'Planning changed since this preview. Prepare a new preview.']);
  assert.equal(errorFromEnvelope(400, { error: { code: 'PLANNING_ERROR', message: 'Invalid cost perHour.' } }).code, 'PLANNING_ERROR');
  assert.equal(errorFromEnvelope(502, '<html>').code, 'UNEXPECTED_RESPONSE');

  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(createApi(reply(400, { error: { code: 'PLANNING_ERROR', message: 'Bad lock.' } })).patch({}),
    { name: 'ApiError', status: 400, code: 'PLANNING_ERROR', message: 'Bad lock.' });
  await assert.rejects(createApi(async () => { throw new TypeError('fetch failed'); }).state(), { code: 'NETWORK_ERROR' });
  const sent = [];
  const api = createApi(async (url, init) => { sent.push([url, init.method, init.body]); return reply(200, { ok: true })(); });
  await api.apply({ proposalId: 'p-1', basis: 'b-1', routes: [] });
  assert.deepEqual(sent, [['/api/optimize/apply', 'POST', '{"proposalId":"p-1","basis":"b-1"}']]);
});

test('lock and pin patches send only changed fields and auto-fill the effective driver', () => {
  assert.deepEqual(buildJobPatch(job, { ...unlocked, driverPinned: true }, 'driver-4'),
    { patch: { id: 'stop-01', assignedDriverId: 'driver-4', driverPinned: true } });
  assert.deepEqual(buildJobPatch(job, { ...unlocked, assignedDriverId: 'driver-2', lockedStartSeconds: 32400, lockedSequence: 2 }),
    { patch: { id: 'stop-01', assignedDriverId: 'driver-2', lockedStartSeconds: 32400, lockedSequence: 2 } });
  assert.deepEqual(buildJobPatch(job, { ...unlocked, lockedSequence: 3 }), { error: 'Choose a driver before pinning or locking this job.' });
  assert.match(buildJobPatch(job, { ...unlocked, assignedDriverId: 'driver-1', lockedSequence: 201 }).error, /1 to 200/);
  assert.deepEqual(buildJobPatch(job, unlocked, 'driver-4'), { patch: null }, 'manual assignment is not invented without a pin or lock');
  const locked = { ...job, assignedDriverId: 'driver-1', driverPinned: true, lockedStartSeconds: 32400, lockedSequence: 1 };
  assert.deepEqual(clearLocksPatch('stop-01'), { id: 'stop-01', ...unlocked });
  assert.deepEqual(buildJobPatch(locked, unlocked).patch, clearLocksPatch('stop-01'));
  assert.deepEqual(diffDrivers([{ id: 'driver-1', onDuty: true, capacityPallets: 4, loadingMinutes: null }],
    [{ id: 'driver-1', onDuty: false, capacityPallets: 4, loadingMinutes: null }, { id: 'ghost', onDuty: false }]),
  [{ id: 'driver-1', onDuty: false }]);
});

test('exclusion and solver labels are readable and joined to job names', () => {
  assert.equal(reasonLabel('NO_ON_DUTY_DRIVER'), 'No driver is on duty');
  assert.equal(reasonLabel('SANDBOX_NO_FEASIBLE_INSERTION'), 'No feasible insertion found by the local heuristic');
  assert.equal(reasonLabel('FUTURE_CODE'), 'FUTURE_CODE');
  assert.deepEqual(describeExclusions([{ jobId: 'stop-01', reasons: ['DRIVER_OFF_DUTY', 'PALLET_CAPACITY'], required: true }, { jobId: 'gone', reasons: [], required: false }], [job]), [
    { jobId: 'stop-01', name: 'Fernhill Pantry', required: true, reasons: ['Driver is off duty', 'Pallets exceed vehicle capacity'] },
    { jobId: 'gone', name: 'gone', required: false, reasons: [] },
  ]);
  assert.equal(solverLabel('sandbox-heuristic'), 'Local Sandbox Preview Solver');
  assert.equal(solverLabel('google-live'), 'Google Route Optimization');
  assert.equal(solverLabel(null), 'No routes applied');
});

test('the server delivers the dispatch UI as zero-build static modules', async t => {
  const { server } = await createRouteboard({ env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const expected = {
    '/': 'text/html', '/styles.css': 'text/css', '/app.mjs': 'text/javascript', '/api.mjs': 'text/javascript',
    '/dom.mjs': 'text/javascript', '/panels.mjs': 'text/javascript', '/map-svg.mjs': 'text/javascript',
    '/timeline.mjs': 'text/javascript', '/geometry.mjs': 'text/javascript', '/favicon.svg': 'image/svg+xml',
  };
  for (const [path, type] of Object.entries(expected)) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get('content-type').startsWith(type), `${path}: ${response.headers.get('content-type')}`);
    const body = await response.text();
    assert.doesNotMatch(body, /node_modules|https?:\/\/(?!www\.w3\.org)/, `${path} must not load external or packaged code`);
  }
  const html = await (await fetch(origin)).text();
  assert.match(html, /<script type="module" src="\/app\.mjs"><\/script>/);
  assert.doesNotMatch(html, /<style|style=|<script>/, 'the strict CSP forbids inline styles and scripts');
  assert.equal(existsSync(new URL('../node_modules', import.meta.url)), false);
});
