import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRouteboard } from '../server.mjs';
import { createRouter } from '../server/router.mjs';
import { timestamp } from '../shared/domain.mjs';
import { buildOptimization } from '../shared/optimizer.mjs';
import { createSandboxData } from '../shared/sandbox-data.mjs';
import { solveSandbox } from '../shared/sandbox-solver.mjs';

const googleEnv = { GOOGLE_CLOUD_PROJECT: 'example-project', GOOGLE_ACCESS_TOKEN: 'test-token' };

async function listen(t, server, host) {
  await new Promise(resolve => server.listen(0, host, resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return server.address().port;
}

async function start(t, options = {}) {
  const { server, config } = await createRouteboard({ env: {}, ...options });
  const port = await listen(t, server, config.host);
  const origin = `http://127.0.0.1:${port}`;
  return {
    port,
    origin,
    async api(path, body, method = body === undefined ? 'GET' : 'POST') {
      const response = await fetch(origin + path, {
        method,
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      return { status: response.status, data: await response.json(), headers: response.headers };
    },
  };
}

function raw(port, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', path, ...options }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function preview(api, basis) {
  return (await api('/api/optimize/run', { mode: 'sandbox-heuristic', basis })).data.proposal;
}

function googleSolution() {
  const state = createSandboxData();
  const plan = buildOptimization(state);
  const result = solveSandbox(plan);
  const at = seconds => timestamp(state.date, seconds);
  return {
    routes: result.routes.map(route => ({
      vehicleIndex: plan.drivers.findIndex(driver => driver.id === route.driverId),
      vehicleLabel: route.driverId,
      vehicleStartTime: at(route.startSeconds),
      vehicleEndTime: at(route.endSeconds),
      visits: route.visits.map(visit => ({
        shipmentIndex: plan.jobs.findIndex(({ job }) => job.id === visit.jobId),
        shipmentLabel: visit.jobId,
        startTime: at(visit.startSeconds),
      })),
      transitions: route.legs.map((leg, index) => ({
        startTime: at(index === 0 ? route.startSeconds : route.visits[index - 1].endSeconds),
        travelDuration: `${leg.travelSeconds}s`,
        travelDistanceMeters: leg.distanceMeters,
      })),
    })),
  };
}

test('server health and startup state expose mode, solvers, draft and timeline', async t => {
  const { api } = await start(t);
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.data, { ok: true, mode: 'sandbox', nodeVersion: process.versions.node,
    solvers: { 'sandbox-heuristic': true, 'google-validate': false, 'google-live': false } });
  const state = (await api('/api/state')).data;
  assert.equal(state.jobs.length, 12);
  assert.equal(state.drivers.length, 5);
  assert.deepEqual(state.routes, []);
  assert.equal(state.timeline.week.length, 7);
  assert.match(state.basis, /^[a-f0-9]{64}$/);
});

test('prepare, sandbox preview and apply form a complete local-only lifecycle', async t => {
  const { api } = await start(t, { fetcher: () => { throw new Error('Unexpected external call'); } });
  const before = (await api('/api/state')).data;
  const prepared = await api('/api/optimize/prepare', {});
  assert.equal(prepared.status, 200);
  assert.equal(prepared.data.estimate.estimatedApiCalls, 1);
  assert.equal(prepared.data.basis, before.basis);
  const proposal = await preview(api, before.basis);
  assert.equal(proposal.solverMode, 'sandbox-heuristic');
  assert.equal(proposal.routes.length, 3);
  assert.deepEqual((await api('/api/state')).data, before);
  const applied = await api('/api/optimize/apply', { proposalId: proposal.proposalId, basis: proposal.basis });
  assert.equal(applied.status, 200);
  assert.equal(applied.data.solverMode, 'sandbox-heuristic');
  assert.deepEqual(applied.data.routes, proposal.routes);
  assert.notEqual(applied.data.basis, before.basis);
  assert.deepEqual((await api('/api/state')).data, applied.data);
});

test('edit and reset reject stale preview apply attempts with 409', async t => {
  const { api } = await start(t);
  const firstBasis = (await api('/api/state')).data.basis;
  const first = await preview(api, firstBasis);
  const updated = await api('/api/setup', { drivers: [{ id: 'driver-1', onDuty: false }] }, 'PATCH');
  assert.equal(updated.status, 200);
  const second = await preview(api, updated.data.basis);
  for (const proposal of [first, second]) {
    if (proposal === second) assert.equal((await api('/api/reset', {})).status, 200);
    const response = await api('/api/optimize/apply', { basis: proposal.basis, proposalId: proposal.proposalId });
    assert.equal(response.status, 409);
    assert.equal(response.data.error.code, 'STALE_PROPOSAL');
  }
});

test('apply rejects client routes and unknown proposal IDs', async t => {
  const { api } = await start(t);
  const { basis } = (await api('/api/state')).data;
  const unknown = await api('/api/optimize/apply', { basis, proposalId: '00000000-0000-4000-8000-000000000000' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error.code, 'PROPOSAL_NOT_FOUND');
  const proposal = await preview(api, basis);
  const forged = await api('/api/optimize/apply', { basis, proposalId: proposal.proposalId, routes: [] });
  assert.equal(forged.status, 400);
  assert.deepEqual((await api('/api/state')).data.routes, []);
});

test('only one concurrent application can use a given basis', async t => {
  const { api } = await start(t);
  const basis = (await api('/api/state')).data.basis;
  const first = await preview(api, basis);
  const second = await preview(api, basis);
  const responses = await Promise.all([first, second].map(proposal =>
    api('/api/optimize/apply', { basis, proposalId: proposal.proposalId })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
});

test('setup validates durations, job fields, and solver modes', async t => {
  const { api } = await start(t);
  const invalid = await api('/api/setup', { setup: { loadingMinutes: 999 } }, 'PATCH');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.error.code, 'PLANNING_ERROR');
  const valid = await api('/api/setup', { setup: { unloadingMinutes: 10 }, jobs: [
    { id: 'stop-01', assignedDriverId: 'driver-1', driverPinned: true, lockedStartSeconds: 32_400 },
  ] }, 'PATCH');
  assert.equal(valid.status, 200);
  assert.equal(valid.data.timeline.day.entries[0].startSeconds, 32_400);
  assert.equal((await api('/api/optimize/run', { mode: { toString: false } })).status, 400);
});

test('prepare still displays exclusions when the request cannot run', async t => {
  const { api } = await start(t);
  await api('/api/setup', { drivers: createSandboxData().drivers.map(({ id }) => ({ id, onDuty: false })) }, 'PATCH');
  const response = await api('/api/optimize/prepare', { validateOnly: true });
  assert.equal(response.status, 200);
  assert.equal(response.data.canRun, false);
  assert.equal(response.data.excludedJobs.length, 12);
  assert.equal(response.data.estimate.estimatedApiCalls, 0);
  assert.equal((await api('/api/optimize/run', { mode: 'sandbox-heuristic' })).status, 400);
});

test('Google reports missing credentials before checking live authorization or basis', async t => {
  const { api } = await start(t);
  for (const input of [
    { mode: 'google-validate' },
    { mode: 'google-live' },
    { mode: 'google-live', authorized: true },
    { mode: 'google-live', authorized: true, basis: 'invalid' },
  ]) {
    const unavailable = await api('/api/optimize/run', input);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.data.error.code, 'GOOGLE_NOT_CONFIGURED');
  }
});

test('Google VALIDATE_ONLY sends one mocked API request and yields no proposal', async t => {
  let requestCount = 0;
  const { api } = await start(t, { env: googleEnv, fetcher(url, options) {
    requestCount++;
    assert.equal(url, 'https://routeoptimization.googleapis.com/v1/projects/example-project:optimizeTours');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(JSON.parse(options.body).solvingMode, 'VALIDATE_ONLY');
    return Response.json({ validationErrors: [{ code: 8, displayName: 'INVALID_FIELD', offendingValues: ['private input'] }] });
  } });
  const prepared = await api('/api/optimize/prepare', { validateOnly: true });
  assert.equal(requestCount, 0);
  const response = await api('/api/optimize/run', { mode: 'google-validate', basis: prepared.data.basis });
  assert.equal(response.status, 200);
  assert.equal(response.data.valid, false);
  assert.deepEqual(response.data.validationErrors, [{ code: 8, displayName: 'INVALID_FIELD' }]);
  assert.equal(response.data.proposal, undefined);
  assert.equal(requestCount, 1);
  assert.equal((await api('/api/optimize/run', { mode: 'sandbox-heuristic' })).status, 400);
});

test('authorized Google live solve verifies basis and parses the mocked provider result', async t => {
  let requestCount = 0;
  const { api } = await start(t, { env: googleEnv, fetcher(_url, options) {
    requestCount++;
    assert.equal(JSON.parse(options.body).solvingMode, 'DEFAULT_SOLVE');
    return Response.json(googleSolution());
  } });
  const prepared = await api('/api/optimize/prepare', {});
  const { basis } = prepared.data;
  const unconfirmed = await api('/api/optimize/run', { mode: 'google-live', basis });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.data.error.code, 'CONSENT_REQUIRED');
  const stale = await api('/api/optimize/run', { mode: 'google-live', basis: 'f'.repeat(64), authorized: true });
  assert.equal(stale.data.error.code, 'STALE_PROPOSAL');
  assert.equal(requestCount, 0);
  const response = await api('/api/optimize/run', { mode: 'google-live', basis, authorized: true });
  assert.equal(response.status, 200);
  const { proposal } = response.data;
  assert.equal(proposal.solverMode, 'google-live');
  assert.equal(proposal.routes.length, 3);
  assert.equal(requestCount, 1);
  const applied = await api('/api/optimize/apply', { basis, proposalId: proposal.proposalId });
  assert.equal(applied.data.solverMode, 'google-live');
  assert.equal(requestCount, 1);
});

test('a Google failure logs and returns its canonical status without leaking details or retrying', async t => {
  const log = t.mock.method(console, 'error', () => {});
  let requestCount = 0;
  const { api } = await start(t, { env: googleEnv, fetcher() {
    requestCount++;
    return Response.json({ error: { status: 'PERMISSION_DENIED', message: 'Bearer test-token' } }, { status: 403 });
  } });
  const result = await api('/api/optimize/run', { mode: 'google-validate' });
  assert.equal(result.status, 502);
  assert.equal(result.data.error.code, 'GOOGLE_REQUEST_FAILED');
  assert.equal(result.data.error.status, 'PERMISSION_DENIED');
  assert.doesNotMatch(JSON.stringify(result.data), /test-token/);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['Google Route Optimization request failed', 403, 'PERMISSION_DENIED']]);
  assert.equal(requestCount, 1);
});

test('Google failures discard unknown status text and cancel oversized error bodies', async t => {
  const log = t.mock.method(console, 'error', () => {});
  let chunks = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(8 * 1024));
      if (++chunks === 8) controller.close();
    },
    cancel() { cancelled = true; },
  });
  const responses = [
    Response.json({ error: { status: 'PRIVATE_ACCOUNT_ID' } }, { status: 403 }),
    new Response(body, { status: 403 }),
  ];
  const { api } = await start(t, { env: googleEnv, fetcher: () => responses.shift() });
  for (let i = 0; i < 2; i++) {
    const result = await api('/api/optimize/run', { mode: 'google-validate' });
    assert.equal(result.status, 502);
    assert.equal(result.data.error.code, 'GOOGLE_REQUEST_FAILED');
    assert.equal(result.data.error.status, undefined);
  }
  assert.equal(cancelled, true);
  assert.ok(chunks >= 3 && chunks <= 4, `Pulled ${chunks} chunks`);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ['Google Route Optimization request failed', 403, '-'],
    ['Google Route Optimization request failed', 403, '-'],
  ]);
});

test('a pending Google solve cannot overwrite an intervening edit', async t => {
  let entered;
  let release;
  const requested = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const { api } = await start(t, { env: googleEnv, async fetcher() {
    entered();
    await wait;
    return Response.json(googleSolution());
  } });
  const basis = (await api('/api/state')).data.basis;
  const pending = api('/api/optimize/run', { mode: 'google-live', basis, authorized: true });
  await requested;
  try {
    const busy = await api('/api/optimize/run', { mode: 'google-validate' });
    assert.equal(busy.data.error.code, 'GOOGLE_BUSY');
    await api('/api/setup', { drivers: [{ id: 'driver-1', onDuty: false }] }, 'PATCH');
  } finally {
    release();
  }
  assert.equal((await pending).data.error.code, 'STALE_PROPOSAL');
});

test('ERP mode fetches a single read-only snapshot and discards unrecognized fields', async t => {
  const data = createSandboxData();
  data.jobs[0].internalNotes = 'private provider detail';
  let requests = 0;
  const { api } = await start(t, { env: { ROUTEBOARD_MODE: 'erp', ERP_SNAPSHOT_URL: 'https://erp.example.test/planning' },
    fetcher(url, options) {
      requests++;
      assert.equal(url, 'https://erp.example.test/planning');
      assert.equal(options.method, undefined);
      return Response.json(data);
    },
  });
  assert.equal((await api('/api/health')).data.mode, 'erp');
  assert.equal((await api('/api/state')).data.jobs[0].internalNotes, undefined);
  assert.equal((await api('/api/reset', {})).data.error.code, 'RESET_NOT_AVAILABLE');
  assert.equal((await api('/api/optimize/run', { mode: 'sandbox-heuristic' })).status, 400);
  await api('/api/setup', { setup: { unloadingMinutes: 12 } }, 'PATCH');
  assert.equal(requests, 1);
});

test('ERP configuration rejects plaintext URLs and fails closed on malformed snapshots', async () => {
  await assert.rejects(createRouteboard({ env: { ROUTEBOARD_MODE: 'erp', ERP_SNAPSHOT_URL: 'http://erp.example.test/planning' } }),
    /Invalid ERP_SNAPSHOT_URL/);
  await assert.rejects(createRouteboard({
    env: { ROUTEBOARD_MODE: 'erp', ERP_SNAPSHOT_URL: 'https://erp.example.test/planning' },
    fetcher: () => Response.json({ jobs: [] }),
  }), /Could not load a valid ERP planning snapshot/);
});

test('root serves HTML, HEAD omits the body and missing assets are 404', async t => {
  const { port } = await start(t);
  const root = await raw(port, '/');
  assert.equal(root.status, 200);
  assert.equal(root.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(root.body, /<title>Routeboard<\/title>/);
  assert.equal((await raw(port, '/', { method: 'HEAD' })).body, '');
  assert.equal((await raw(port, '/missing.js')).status, 404);
});

test('an unbuilt console gives build instructions while the API remains available', async t => {
  const scratch = await mkdtemp(fileURLToPath(new URL('./.static-', import.meta.url)));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const { port, api } = await start(t, { staticRoot: join(scratch, 'web', 'dist') });
  const root = await raw(port, '/');
  assert.equal(root.status, 200);
  assert.match(root.body, /cd web &amp;&amp; npm install &amp;&amp; npm run build/);
  assert.equal((await raw(port, '/', { method: 'HEAD' })).headers['content-length'], root.headers['content-length']);
  assert.equal((await raw(port, '/package.json')).status, 404);
  assert.equal((await api('/api/health')).status, 200);
});

test('static paths reject traversal, encoded traversal and hidden files', async t => {
  const { port } = await start(t);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/nested%2f..%2fpackage.json',
    '/..%5cpackage.json', '/%252e%252e/package.json', '/.env', '/%00index.html', '/%ZZ']) {
    const result = await raw(port, path);
    assert.equal(result.status, 400, path);
    assert.doesNotMatch(result.body, /dependencies/);
  }
  assert.equal((await raw(port, '/package.json')).status, 404);
});

test('built HTML and assets are served from web/dist while source files and symlinks are rejected', async t => {
  const scratch = await mkdtemp(fileURLToPath(new URL('./.static-', import.meta.url)));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const web = join(scratch, 'web');
  const dist = join(web, 'dist');
  const assets = join(dist, 'assets');
  const nodeModules = join(web, 'node_modules');
  await mkdir(assets, { recursive: true });
  await mkdir(nodeModules);
  const index = '<!doctype html><title>Routeboard</title><div id="root"></div><script type="module" src="/assets/index-build.js"></script>';
  const script = 'document.querySelector("#root").textContent = "Dispatch console";';
  await writeFile(join(dist, 'index.html'), index);
  await writeFile(join(assets, 'index-build.js'), script);
  await writeFile(join(web, 'package.json'), '{"name":"routeboard-web"}');
  await writeFile(join(nodeModules, 'private.js'), 'export const privateDependency = true;');
  await symlink(join(web, 'package.json'), join(dist, 'escape.json'));
  await symlink(nodeModules, join(dist, 'escape'));
  await symlink(join(assets, 'index-build.js'), join(dist, 'alias.js'));
  const { port } = await start(t, { staticRoot: dist });
  const root = await raw(port, '/');
  assert.equal(root.status, 200);
  assert.equal(root.body, index);
  const asset = await raw(port, '/assets/index-build.js');
  assert.equal(asset.status, 200);
  assert.equal(asset.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(asset.body, script);
  for (const path of ['/package.json', '/node_modules/private.js', '/escape.json', '/escape/private.js', '/alias.js']) {
    assert.equal((await raw(port, path)).status, 404, path);
  }
  const linkedRoot = join(web, 'linked-dist');
  await symlink(dist, linkedRoot);
  const linked = await start(t, { staticRoot: linkedRoot });
  assert.equal((await raw(linked.port, '/')).status, 404);
});

test('JSON rejects wrong media type, malformed input and both oversized body formats', async t => {
  const { origin } = await start(t);
  const send = (body, headers) => fetch(origin + '/api/setup', { method: 'PATCH', body, headers });
  assert.equal((await send('{}', { 'Content-Type': 'text/plain' })).status, 415);
  const malformed = await send('{', { 'Content-Type': 'application/json' });
  assert.equal((await malformed.json()).error.code, 'INVALID_JSON');
  assert.equal((await send(JSON.stringify({ text: 'x'.repeat(70_000) }), { 'Content-Type': 'application/json' })).status, 413);
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(35_000).fill(32));
    controller.enqueue(new Uint8Array(35_000).fill(32));
    controller.close();
  } });
  assert.equal((await fetch(origin + '/api/setup', { method: 'PATCH', body: stream, duplex: 'half',
    headers: { 'Content-Type': 'application/json' } })).status, 413);
});

test('CORS permits the configured origin and rejects arbitrary browser origins and hosts', async t => {
  const allowed = 'https://dispatch.example.test';
  const { port } = await start(t, { env: { ROUTEBOARD_ALLOWED_ORIGIN: allowed } });
  const preflight = await raw(port, '/api/setup', { method: 'OPTIONS', headers: { Origin: allowed } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], allowed);
  assert.equal(preflight.headers['access-control-allow-methods'], 'PATCH');
  const denied = await raw(port, '/api/state', { headers: { Origin: 'https://untrusted.example.test' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
  assert.equal((await raw(port, '/api/state', { headers: { Host: 'untrusted.example.test' } })).status, 403);
  const ok = await raw(port, '/api/state');
  assert.equal(ok.headers['x-content-type-options'], 'nosniff');
  assert.match(ok.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('wildcard binds accept loopback hosts and require a configured origin for other hosts', async t => {
  for (const host of ['0.0.0.0', '::']) {
    const { port } = await start(t, { env: { ROUTEBOARD_HOST: host } });
    for (const authority of [`127.0.0.1:${port}`, `localhost:${port}`, '::1', `[::1]:${port}`]) {
      assert.equal((await raw(port, '/', { headers: { Host: authority } })).status, 200, authority);
    }
    for (const authority of ['unknown.example.test', `0.0.0.0:${port}`, `[::]:${port}`]) {
      const denied = await raw(port, '/', { headers: { Host: authority } });
      assert.equal(denied.status, 403, authority);
      assert.equal(JSON.parse(denied.body).error.code, 'FORBIDDEN_HOST');
    }
  }
  const allowed = 'https://dispatch.example.test:8443';
  const { port } = await start(t, { env: { ROUTEBOARD_HOST: '0.0.0.0', ROUTEBOARD_ALLOWED_ORIGIN: allowed } });
  const publicHost = await raw(port, '/', { headers: { Host: 'dispatch.example.test:8443', Origin: allowed } });
  assert.equal(publicHost.status, 200);
  assert.equal(publicHost.headers['access-control-allow-origin'], allowed);
  const wrongPort = await raw(port, '/', { headers: { Host: 'dispatch.example.test', Origin: allowed } });
  assert.equal(wrongPort.status, 403);
});

test('unexpected request errors are logged and return a generic JSON 500', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const error = new Error('private implementation detail');
  const host = '127.0.0.1';
  const router = createRouter({ config: { host }, schedule: { read() { throw error; } }, optimizer: {} });
  const port = await listen(t, createServer(router), host);
  const response = await raw(port, '/api/state?private=query');
  assert.equal(response.status, 500);
  assert.match(response.headers['content-type'], /^application\/json/);
  assert.deepEqual(JSON.parse(response.body), {
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' },
  });
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['Unhandled request error', 'GET', '/api/state', error]]);
});

test('routing errors use structured JSON and return correct allowed methods', async t => {
  const { port, api } = await start(t);
  assert.equal((await api('/api/missing')).data.error.code, 'NOT_FOUND');
  const wrong = await raw(port, '/api/health', { method: 'PATCH' });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.allow, 'GET, OPTIONS');
  assert.equal(JSON.parse(wrong.body).error.code, 'METHOD_NOT_ALLOWED');
});
