import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRouteboard } from '../server.mjs';
import {
  ApiError, buildJobPatch, clearLocksPatch, createApi, defaultDriverFor, describeExclusions, diffDrivers, errorFromEnvelope,
  jobEditorDefaults, jobFormPatch, matchesBasis, previewVisits, reasonLabel, solverLabel,
} from '../web/api.mjs';
import { ROUTE_COLORS, contrastRatio, textOn } from '../web/dom.mjs';
import {
  boundsOf, createProjection, decodePolyline, formatClockInput, formatDuration, formatSeconds, parseClock, parseClockInput,
  routePoints, summarizeRoute,
} from '../web/geometry.mjs';
import { mapBounds } from '../web/map-svg.mjs';
import { dayRange } from '../web/timeline.mjs';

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

test('saving the job editor keeps a whole-second start lock and edits whole seconds', () => {
  const locked = { ...job, assignedDriverId: 'driver-1', lockedStartSeconds: 32430 };
  const form = jobEditorDefaults(locked);
  assert.equal(form.lockedStart, '09:00:30');
  assert.deepEqual(jobFormPatch(locked, form, 'driver-1'), { patch: null }, 'an unchanged save sends nothing');
  assert.deepEqual(jobFormPatch(locked, { ...form, lockedSequence: '2' }, 'driver-1'),
    { patch: { id: 'stop-01', lockedSequence: 2 } }, 'editing another field leaves 32430 untouched');
  assert.deepEqual(jobFormPatch(locked, { ...form, lockedStart: '09:15:45' }, 'driver-1').patch, { id: 'stop-01', lockedStartSeconds: 33345 });
  assert.deepEqual(jobFormPatch(locked, { ...form, lockedStart: '09:15' }, 'driver-1').patch, { id: 'stop-01', lockedStartSeconds: 33300 });
  assert.match(jobFormPatch(locked, { ...form, lockedStart: '9:15' }).error, /HH:mm/);
  assert.equal(formatClockInput(null), '');
  assert.equal(parseClockInput(''), null);
  assert.equal(parseClockInput(formatClockInput(86399)), 86399);
  assert.ok(Number.isNaN(parseClockInput('24:00:00')));
});

test('pinning an optimized job keeps the effective timeline driver, not a stale manual driver', () => {
  const stale = { ...job, assignedDriverId: 'driver-1' }; // Manually set before an optimization moved it to driver-4.
  const form = jobEditorDefaults(stale);
  assert.equal(form.assignedDriverId, 'driver-1');
  assert.deepEqual(jobFormPatch(stale, { ...form, driverPinned: true }, 'driver-4'),
    { patch: { id: 'stop-01', assignedDriverId: 'driver-4', driverPinned: true } });
  assert.deepEqual(jobFormPatch(stale, { ...form, lockedStart: '09:00:00' }, 'driver-4').patch,
    { id: 'stop-01', assignedDriverId: 'driver-4', lockedStartSeconds: 32400 }, 'a first lock keeps the effective driver too');
  assert.deepEqual(jobFormPatch(stale, { ...form, driverPinned: true, driverChosen: true }, 'driver-4'),
    { patch: { id: 'stop-01', driverPinned: true } }, 'an explicit driver choice wins');
  assert.deepEqual(jobFormPatch(stale, { ...form, driverPinned: true, driverChosen: true, assignedDriverId: 'driver-2' }, 'driver-4').patch,
    { id: 'stop-01', assignedDriverId: 'driver-2', driverPinned: true });
  assert.deepEqual(jobFormPatch(stale, form, 'driver-4'), { patch: null }, 'an unchanged save does not reassign');
  assert.equal(defaultDriverFor(stale, true, 'driver-4'), 'driver-4');
  assert.equal(defaultDriverFor(stale, false, 'driver-4'), 'driver-1');
  assert.equal(defaultDriverFor({ ...stale, driverPinned: true }, true, 'driver-4'), 'driver-1', 'an existing protection keeps its driver');
});

test('the day range fits a manually locked entry outside every shift and route', () => {
  const state = {
    drivers: [{ shiftStart: '08:00', shiftEnd: '17:00' }], routes: [],
    timeline: { day: { entries: [
      { jobId: 'stop-01', driverId: 'driver-1', source: 'manual', startSeconds: 72000, endSeconds: 72900 },
      { jobId: 'stop-02', driverId: 'driver-1', source: 'manual', startSeconds: null, endSeconds: null },
    ] } },
  };
  const { start, end } = dayRange(state, null);
  assert.equal(start, 7 * 3600);
  assert.ok(end >= 72900, `range ends at ${end}`);
  assert.equal(end, 21 * 3600);
});

test('map bounds include applied and preview road geometry that detours past the stops', () => {
  const state = {
    date: '2026-06-15', depot: { latitude: 38.5, longitude: -120.2 }, warehouses: [], setup: { routingMode: 'single-depot' },
    jobs: [{ id: 'stop-01', date: '2026-06-15', latitude: 40.7, longitude: -120.95 }], routes: [],
  };
  const stopsOnly = mapBounds(state, null);
  assert.ok(stopsOnly.minLng > -126.453);
  const road = { encodedPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', path: [] }; // Third point: 43.252, -126.453.
  for (const [applied, preview] of [[[road], null], [[], { routes: [road] }]]) {
    const bounds = mapBounds({ ...state, routes: applied }, preview);
    assert.ok(bounds.minLng < -126.453 && bounds.maxLat > 43.252, JSON.stringify(bounds));
  }
});

test('only responses built for the planning state on screen are shown', () => {
  assert.equal(matchesBasis({ basis: 'b-2' }, 'b-2'), true);
  assert.equal(matchesBasis({ basis: 'b-1' }, 'b-2'), false, 'a late prepare or validation for an older date');
  assert.equal(matchesBasis({ proposal: { basis: 'b-1' } }, 'b-2'), false, 'a late proposal');
  assert.equal(matchesBasis({ proposal: { basis: 'b-2' } }, 'b-2'), true);
});

test('route colors carry readable text and map grid labels meet WCAG AA', () => {
  for (const color of ROUTE_COLORS) assert.ok(contrastRatio(color, textOn(color)) >= 4.5, `${color} with ${textOn(color)}`);
  assert.equal(textOn('#E69F00'), '#0F172A');
  assert.equal(textOn('#0072B2'), '#FFFFFF');
  const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  const label = /\.grid-label \{ fill: (#[0-9a-f]{6})/i.exec(css)[1];
  const background = /\.map \{[^}]*background: (#[0-9a-f]{6})/i.exec(css)[1];
  assert.ok(contrastRatio(label, background) >= 4.5, `${label} on ${background}`);
  assert.match(css, /\.tl-block \{[^}]*color: var\(--route-ink/);
});

test('the tabs and map expose keyboard-reachable semantics', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<svg id="map"[^>]*role="region"[^>]*aria-label="[^"]+"/);
  assert.doesNotMatch(html, /<svg id="map"[^>]*role="img"/, 'role=img would hide the interactive stop markers');
  for (const tab of ['stops', 'fleet', 'setup']) assert.match(html, new RegExp(`role="tab" id="tab-${tab}" data-tab="${tab}" aria-controls="panel"`));
  assert.match(html, /id="panel" class="panel" role="tabpanel" aria-labelledby="tab-stops"/);
});
