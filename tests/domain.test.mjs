import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryWindow, driverConflicts, palletUnits, shiftBounds, timestamp, validDate, validatePlanningState,
} from '../shared/domain.mjs';
import { createSandboxData } from '../shared/sandbox-data.mjs';
import { createSchedule, planningBasis } from '../shared/schedule.mjs';
import { buildOptimization } from '../shared/optimizer.mjs';
import { solveSandbox } from '../shared/sandbox-solver.mjs';

test('sandbox has twelve distinct stops, five drivers and independent clones', () => {
  const a = createSandboxData();
  const b = createSandboxData();
  assert.equal(a.jobs.length, 12);
  assert.equal(a.drivers.length, 5);
  assert.equal(new Set(a.jobs.map(job => job.id)).size, 12);
  a.setup.costs.perHour = 1;
  assert.equal(b.setup.costs.perHour, 30);
  assert.equal(validatePlanningState(b), b);
});

test('date and timestamp helpers use the Singapore planning day', () => {
  assert.equal(validDate('2028-02-29'), true);
  assert.equal(validDate('2026-02-29'), false);
  assert.equal(validDate('2026-6-15'), false);
  assert.equal(timestamp('2026-06-15', 0), '2026-06-14T16:00:00.000Z');
  assert.equal(timestamp('2026-06-15', 86_400), '2026-06-15T16:00:00.000Z');
});

test('pallet arithmetic keeps three decimal places and rejects invalid quantities', () => {
  assert.equal(palletUnits(1.125), 1125);
  for (const invalid of [0, -1, true, '1', 0.0001, 1001, {}, Infinity]) {
    assert.throws(() => palletUnits(invalid), { code: 'PLANNING_ERROR' });
  }
});

test('minimum vehicle class accepts a larger class', () => {
  const { jobs, drivers, setup } = createSandboxData();
  assert.deepEqual(driverConflicts(jobs[0], drivers[2], setup), []);
  assert.ok(driverConflicts(jobs[2], drivers[0], setup).includes('VEHICLE_CLASS'));
});

test('pallet capacity allows an exact fit', () => {
  const { jobs, drivers, setup } = createSandboxData();
  const job = { ...jobs[0], pallets: 4 };
  assert.deepEqual(driverConflicts(job, drivers[0], setup), []);
  job.pallets = 4.001;
  assert.deepEqual(driverConflicts(job, drivers[0], setup), ['PALLET_CAPACITY']);
});

test('driver loading override sets earliest departure', () => {
  const { drivers, setup } = createSandboxData();
  assert.equal(shiftBounds(drivers[0], setup).departure, 30_000);
  assert.equal(shiftBounds(drivers[1], setup).departure, 30_600);
});

test('off-duty drivers are incompatible', () => {
  const { jobs, drivers, setup } = createSandboxData();
  assert.deepEqual(driverConflicts(jobs[0], { ...drivers[0], onDuty: false }, setup), ['DRIVER_OFF_DUTY']);
});

test('window entirely before loading ends is infeasible', () => {
  const { jobs, drivers, setup } = createSandboxData();
  assert.deepEqual(driverConflicts({ ...jobs[0], windowStart: '08:00', windowEnd: '08:15' }, drivers[0], setup), ['TIME_WINDOW']);
});

test('delivery cannot start too late to finish unloading before shift end', () => {
  const { jobs, drivers, setup } = createSandboxData();
  assert.deepEqual(driverConflicts({ ...jobs[0], windowStart: '16:20', windowEnd: '16:30' }, drivers[0], setup), ['TIME_WINDOW']);
});

test('warehouse pickup time is part of the earliest feasible delivery', () => {
  const { jobs, drivers, setup } = createSandboxData();
  const job = { ...jobs[0], windowStart: '08:20', windowEnd: '08:25' };
  assert.deepEqual(driverConflicts(job, drivers[0], setup), []);
  assert.deepEqual(driverConflicts(job, drivers[0], { ...setup, routingMode: 'multi-warehouse' }), ['TIME_WINDOW']);
});

test('exact lock narrows the delivery window and limits the driver', () => {
  const state = createSandboxData();
  const [job] = state.jobs;
  Object.assign(job, { assignedDriverId: 'driver-1', lockedStartSeconds: 32_400 });
  assert.deepEqual(deliveryWindow(job), { start: 32_400, end: 32_400 });
  assert.deepEqual(buildOptimization(state).jobs.find(item => item.job.id === job.id).allowed, ['driver-1']);
});

test('duplicate driver IDs, invalid coordinates and impossible shifts fail validation', () => {
  const state = createSandboxData();
  state.drivers.push(structuredClone(state.drivers[0]));
  assert.throws(() => validatePlanningState(state), /duplicate driver/);
  state.drivers.pop();
  state.jobs[0].latitude = 95;
  assert.throws(() => validatePlanningState(state), /coordinates/);
  state.jobs[0].latitude = 1.31;
  state.drivers[0].shiftEnd = '08:15';
  assert.throws(() => validatePlanningState(state), /shift/);
});

test('pin or sequence without a driver fails validation', () => {
  const state = createSandboxData();
  state.jobs[0].driverPinned = true;
  assert.throws(() => validatePlanningState(state), /needs a driver/);
});

test('duplicate locked sequence fails for the same driver and day', () => {
  const state = createSandboxData();
  for (const job of state.jobs.slice(0, 2)) Object.assign(job, { assignedDriverId: 'driver-1', lockedSequence: 1 });
  assert.throws(() => validatePlanningState(state), /duplicate locked sequence/);
  state.jobs[1].date = '2026-06-16';
  assert.doesNotThrow(() => validatePlanningState(state));
});

test('locked time must be in the job window at whole-second precision', () => {
  const state = createSandboxData();
  state.jobs[0].assignedDriverId = 'driver-1';
  for (const seconds of [28_000, 33_000.0001]) {
    state.jobs[0].lockedStartSeconds = seconds;
    assert.throws(() => validatePlanningState(state), /Locked start/);
  }
});

test('basis hashes canonical keys and changes with route-relevant inputs', () => {
  const state = createSandboxData();
  const reordered = Object.fromEntries(Object.entries(state).reverse());
  assert.equal(planningBasis(state), planningBasis(reordered));
  reordered.drivers = structuredClone(state.drivers);
  reordered.drivers[0].onDuty = false;
  assert.notEqual(planningBasis(state), planningBasis(reordered));
});

test('manual reassignment appears in the timeline and checks compatibility', () => {
  const schedule = createSchedule(createSandboxData());
  let state = schedule.patch({ jobs: [{ id: 'stop-01', assignedDriverId: 'driver-1' }] });
  assert.deepEqual(state.timeline.day.entries[0], {
    jobId: 'stop-01', driverId: 'driver-1', startSeconds: null, endSeconds: null, source: 'manual',
  });
  assert.throws(() => schedule.patch({ jobs: [{ id: 'stop-06', assignedDriverId: 'driver-1' }] }), /cannot take/);
  assert.equal(schedule.read().basis, state.basis);
});

test('existing pins and locks must be cleared before reassigning or moving a job', () => {
  const schedule = createSchedule(createSandboxData());
  schedule.patch({ jobs: [{ id: 'stop-01', assignedDriverId: 'driver-1', driverPinned: true }] });
  assert.throws(() => schedule.patch({ jobs: [{ id: 'stop-01', date: '2026-06-16' }] }), /Unlock and unpin/);
  const state = schedule.patch({ jobs: [{ id: 'stop-01', date: '2026-06-16', assignedDriverId: 'driver-2', driverPinned: false }] });
  assert.equal(state.timeline.day.entries.length, 11);
  assert.equal(state.timeline.week[1].entries[0].driverId, 'driver-2');
});

test('a no-op patch leaves the basis intact and an invalid patch is atomic', () => {
  const schedule = createSchedule(createSandboxData());
  const before = schedule.read();
  assert.equal(schedule.patch({ drivers: [{ id: 'driver-1', onDuty: true }] }).basis, before.basis);
  assert.throws(() => schedule.patch({ drivers: [{ id: 'driver-1', onDuty: false }, { id: 'missing' }] }));
  assert.deepEqual(schedule.read(), before);
});

test('apply stores routes by day and relevant edits invalidate the affected day', () => {
  const schedule = createSchedule(createSandboxData());
  const { state, basis } = schedule.snapshot();
  schedule.apply({ ...solveSandbox(buildOptimization(state)), date: state.date, basis });
  assert.equal(schedule.read().timeline.day.entries.filter(entry => entry.source === 'route').length, 12);
  assert.equal(schedule.patch({ date: '2026-06-16' }).routes.length, 0);
  assert.equal(schedule.patch({ date: state.date }).routes.length, 3);
  assert.equal(schedule.patch({ jobs: [{ id: 'stop-01', pallets: 3 }] }).routes.length, 0);
});

test('reset invalidates the prior basis even when inputs equal the original inputs', () => {
  const schedule = createSchedule(createSandboxData());
  const { state, basis } = schedule.snapshot();
  const proposal = { ...solveSandbox(buildOptimization(state)), date: state.date, basis };
  assert.notEqual(schedule.reset().basis, basis);
  assert.throws(() => schedule.apply(proposal), { code: 'STALE_PROPOSAL', status: 409 });
});
