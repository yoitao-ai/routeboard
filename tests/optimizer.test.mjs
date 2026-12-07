import test from 'node:test';
import assert from 'node:assert/strict';
import { timestamp } from '../shared/domain.mjs';
import { createSandboxData } from '../shared/sandbox-data.mjs';
import { buildOptimization, parseOptimization, requestEstimate, validateRoutes } from '../shared/optimizer.mjs';
import { solveSandbox } from '../shared/sandbox-solver.mjs';

function singleJobPlan(multi = false) {
  const state = createSandboxData();
  state.jobs = state.jobs.slice(0, 1);
  state.drivers = state.drivers.slice(0, 1);
  if (multi) state.setup.routingMode = 'multi-warehouse';
  return buildOptimization(state);
}

function googleFixture(plan) {
  const at = seconds => timestamp(plan.state.date, seconds);
  const multi = plan.state.setup.routingMode === 'multi-warehouse';
  return {
    routes: [{
      vehicleLabel: 'driver-1', vehicleStartTime: at(30_000), vehicleEndTime: at(34_000),
      visits: [
        ...(multi ? [{ shipmentLabel: 'stop-01', isPickup: true, startTime: at(31_000) }] : []),
        { shipmentLabel: 'stop-01', startTime: at(32_400) },
      ],
      transitions: [
        { startTime: at(30_000), travelDuration: '200s', travelDistanceMeters: 1400 },
        ...(multi ? [{ startTime: at(31_600), travelDuration: '300s', travelDistanceMeters: 2100 }] : []),
        { startTime: at(33_300), totalDuration: '700s', travelDuration: '400s', travelDistanceMeters: 2800 },
      ],
      routePolyline: { points: '??AA' },
    }],
  };
}

test('single-depot request uses precise pallet units and no pickup visits', () => {
  const plan = buildOptimization(createSandboxData());
  const { model } = plan.request;
  assert.equal(plan.request.solvingMode, 'DEFAULT_SOLVE');
  assert.equal(model.shipments.length, 12);
  assert.equal(model.vehicles.length, 5);
  assert.equal(model.shipments[6].loadDemands.pallet_milli.amount, '1500');
  assert.equal(model.vehicles[0].loadLimits.pallet_milli.maxLoad, '4000');
  assert.equal(model.vehicles[0].startTimeWindows[0].startTime, '2026-06-15T00:20:00.000Z');
  assert.equal(model.vehicles[0].costPerHour, 30);
  assert.equal(model.shipments[0].deliveries[0].duration, '900s');
  assert.ok(model.shipments.every(shipment => !Object.hasOwn(shipment, 'pickups')));
});

test('multi-warehouse uses pickup locations and an initially empty vehicle', () => {
  const plan = singleJobPlan(true);
  const [shipment] = plan.request.model.shipments;
  assert.deepEqual(shipment.pickups, [{ arrivalLocation: { latitude: 1.3231, longitude: 103.7558 }, duration: '600s' }]);
  assert.deepEqual(plan.request.model.vehicles[0].loadLimits.pallet_milli.startLoadInterval, { min: '0', max: '0' });
});

test('validation-only estimates one API call without a billing tier', () => {
  const plan = buildOptimization(createSandboxData(), { validateOnly: true });
  assert.equal(plan.request.solvingMode, 'VALIDATE_ONLY');
  assert.equal(requestEstimate(plan).tier, null);
  assert.equal(requestEstimate(plan).estimatedApiCalls, 1);
});

test('Google SKU estimate uses the number of included compatible vehicles', () => {
  assert.equal(requestEstimate(singleJobPlan()).tier, 'single-vehicle-routing');
  assert.equal(requestEstimate(buildOptimization(createSandboxData())).tier, 'fleet-routing');
});

test('off-duty and unused drivers are omitted and vehicle indices are compact', () => {
  const state = createSandboxData();
  state.jobs = [state.jobs[5]];
  state.drivers[2].onDuty = false;
  const plan = buildOptimization(state);
  assert.deepEqual(plan.drivers.map(driver => driver.id), ['driver-5']);
  assert.deepEqual(plan.request.model.shipments[0].allowedVehicleIndices, [0]);
});

test('class, capacity and time-window exclusions have explicit reasons', () => {
  const state = createSandboxData();
  state.drivers = state.drivers.slice(0, 1);
  state.jobs = state.jobs.slice(0, 3);
  state.jobs[0].pallets = 5;
  state.jobs[1].windowStart = '08:00';
  state.jobs[1].windowEnd = '08:10';
  const plan = buildOptimization(state);
  assert.deepEqual(plan.excludedJobs.map(job => job.reasons), [
    ['PALLET_CAPACITY'], ['TIME_WINDOW'], ['VEHICLE_CLASS', 'PALLET_CAPACITY'],
  ]);
  assert.equal(plan.canRun, false);
  assert.equal(requestEstimate(plan).estimatedApiCalls, 0);
  assert.equal(plan.request.model.shipments.length, 0);
});

test('a warehouse job without a pickup location is visibly excluded', () => {
  const state = createSandboxData();
  state.setup.routingMode = 'multi-warehouse';
  state.jobs[0].warehouseId = null;
  assert.deepEqual(buildOptimization(state).excludedJobs[0], {
    jobId: 'stop-01', required: false, reasons: ['WAREHOUSE_REQUIRED'],
  });
});

test('no on-duty driver has its own exclusion reason', () => {
  const state = createSandboxData();
  for (const driver of state.drivers) driver.onDuty = false;
  assert.deepEqual(buildOptimization(state).excludedJobs[0].reasons, ['NO_ON_DUTY_DRIVER']);
});

test('an off-duty pinned driver blocks the run instead of dropping the pin', () => {
  const state = createSandboxData();
  state.drivers[0].onDuty = false;
  Object.assign(state.jobs[0], { driverPinned: true, assignedDriverId: 'driver-1' });
  const plan = buildOptimization(state);
  assert.equal(plan.canRun, false);
  assert.deepEqual(plan.excludedJobs[0], { jobId: 'stop-01', required: true, reasons: ['DRIVER_OFF_DUTY'] });
});

test('pins and locks make shipments mandatory and exact starts become exact windows', () => {
  const state = createSandboxData();
  Object.assign(state.jobs[0], { assignedDriverId: 'driver-1', lockedStartSeconds: 32_400 });
  Object.assign(state.jobs[1], { assignedDriverId: 'driver-1', driverPinned: true });
  const [locked, pinned, optional] = buildOptimization(state).request.model.shipments;
  assert.equal(locked.penaltyCost, undefined);
  assert.equal(pinned.penaltyCost, undefined);
  assert.equal(optional.penaltyCost, 500);
  assert.deepEqual(locked.allowedVehicleIndices, [0]);
  assert.deepEqual(locked.deliveries[0].timeWindows, [{
    startTime: '2026-06-15T01:00:00.000Z', endTime: '2026-06-15T01:00:00.000Z',
  }]);
});

test('locked sequence writes precedence between the ranked deliveries', () => {
  const state = createSandboxData();
  Object.assign(state.jobs[0], { assignedDriverId: 'driver-1', lockedSequence: 2 });
  Object.assign(state.jobs[1], { assignedDriverId: 'driver-1', lockedSequence: 1 });
  assert.deepEqual(buildOptimization(state).request.model.precedenceRules, [{
    firstIndex: 1, secondIndex: 0, firstIsDelivery: true, secondIsDelivery: true, offsetDuration: '900s',
  }]);
});

test('Google parser accepts protobuf defaults, real visits and matching legs', () => {
  const plan = singleJobPlan();
  const { routes, unassignedJobs } = parseOptimization(googleFixture(plan), plan);
  assert.deepEqual(unassignedJobs, []);
  assert.equal(routes[0].driverId, 'driver-1');
  assert.equal(routes[0].encodedPolyline, '??AA');
  assert.equal(routes[0].path.length, 3);
  assert.deepEqual(routes[0].visits[0], { kind: 'delivery', jobId: 'stop-01', startSeconds: 32_400, endSeconds: 33_300 });
});

test('Google parser accepts explicit pickup/delivery type overrides', () => {
  const plan = singleJobPlan(true);
  const response = googleFixture(plan);
  response.routes[0].visits[0].visitType = 'PICKUP_SHIPMENT';
  response.routes[0].visits[0].isPickup = false;
  assert.deepEqual(parseOptimization(response, plan).routes[0].visits.map(visit => visit.kind), ['pickup', 'delivery']);
});

test('Google parser rejects inconsistent labels and out-of-range indices', () => {
  const plan = singleJobPlan();
  const wrongLabel = googleFixture(plan);
  wrongLabel.routes[0].visits[0].shipmentLabel = 'stop-02';
  assert.throws(() => parseOptimization(wrongLabel, plan), /Inconsistent Google route reference/);
  const wrongIndex = googleFixture(plan);
  wrongIndex.routes[0].vehicleIndex = 4;
  assert.throws(() => parseOptimization(wrongIndex, plan), /Inconsistent Google route reference/);
});

test('Google parser rejects malformed timestamps or a route on another day', () => {
  const plan = singleJobPlan();
  const response = googleFixture(plan);
  response.routes[0].vehicleStartTime = '2026-06-15T24:00:00Z';
  assert.throws(() => parseOptimization(response, plan), /Invalid Google timestamp/);
  const result = parseOptimization(googleFixture(plan), plan);
  result.routes[0].endSeconds = 88_000;
  assert.throws(() => validateRoutes(plan, result.routes, []), /outside the driver shift or planning day/);
});

test('Google parser rejects infeasible traffic and missing legs', () => {
  const plan = singleJobPlan();
  const response = googleFixture(plan);
  response.routes[0].hasTrafficInfeasibilities = true;
  assert.throws(() => parseOptimization(response, plan), /traffic infeasibilities/);
  response.routes[0].hasTrafficInfeasibilities = false;
  response.routes[0].transitions.pop();
  assert.throws(() => parseOptimization(response, plan), /invalid visit or leg counts/);
});

test('Google parser rejects an incorrect transition start and excessive travel time', () => {
  const plan = singleJobPlan();
  const response = googleFixture(plan);
  response.routes[0].transitions[0].startTime = timestamp(plan.state.date, 30_001);
  assert.throws(() => parseOptimization(response, plan), /does not follow/);
  response.routes[0].transitions[0].startTime = timestamp(plan.state.date, 30_000);
  response.routes[0].transitions[0].travelDuration = '2500s';
  assert.throws(() => parseOptimization(response, plan), /does not fit/);
});

test('Google parser accepts skipped jobs and rejects missing or duplicate accounting', () => {
  const plan = singleJobPlan();
  assert.deepEqual(parseOptimization({ skippedShipments: [{}] }, plan).unassignedJobs,
    [{ jobId: 'stop-01', reason: 'GOOGLE_SKIPPED' }]);
  assert.throws(() => parseOptimization({}, plan), /does not account/);
  assert.throws(() => parseOptimization({ skippedShipments: [{}, {}] }, plan), /duplicate/);
});

test('Google parser cannot discard a pinned job', () => {
  const { state } = singleJobPlan();
  Object.assign(state.jobs[0], { assignedDriverId: 'driver-1', driverPinned: true });
  assert.throws(() => parseOptimization({ skippedShipments: [{}] }, buildOptimization(state)), /required unassigned/);
});

test('Google parser rejects a delivery without its preceding pickup', () => {
  const plan = singleJobPlan(true);
  const response = googleFixture(singleJobPlan());
  assert.throws(() => parseOptimization(response, plan), /missing preceding pickup/);
});

test('single depot capacity is cumulative across all preloaded jobs', () => {
  const plan = buildOptimization(createSandboxData());
  const result = solveSandbox(plan);
  const route = result.routes[0];
  route.driverId = 'driver-1';
  assert.throws(() => validateRoutes(plan, result.routes, result.unassignedJobs), /Starting pallet load/);
});

test('multi-warehouse capacity is checked after every pickup', () => {
  const { state } = singleJobPlan(true);
  state.jobs.push({ ...state.jobs[0], id: 'second', pallets: 4 });
  const plan = buildOptimization(state);
  const route = {
    driverId: 'driver-1', startSeconds: 30_000, endSeconds: 36_000,
    visits: [
      { kind: 'pickup', jobId: 'stop-01', startSeconds: 30_100, endSeconds: 30_700 },
      { kind: 'pickup', jobId: 'second', startSeconds: 30_800, endSeconds: 31_400 },
      { kind: 'delivery', jobId: 'stop-01', startSeconds: 32_000, endSeconds: 32_900 },
      { kind: 'delivery', jobId: 'second', startSeconds: 33_000, endSeconds: 33_900 },
    ],
    legs: Array.from({ length: 5 }, () => ({ travelSeconds: 100, distanceMeters: 500 })),
  };
  assert.throws(() => validateRoutes(plan, [route], []), /Pallet load exceeds/);
});

test('route validation independently checks the locked stop order', () => {
  const { state } = singleJobPlan();
  Object.assign(state.jobs[0], { pallets: 1, assignedDriverId: 'driver-1', lockedSequence: 2 });
  state.jobs.push({ ...state.jobs[0], id: 'second', lockedSequence: 1 });
  const plan = buildOptimization(state);
  const result = solveSandbox(plan);
  [result.routes[0].visits[0].jobId, result.routes[0].visits[1].jobId] =
    [result.routes[0].visits[1].jobId, result.routes[0].visits[0].jobId];
  assert.throws(() => validateRoutes(plan, result.routes, []), /locked stop sequence/);
});

test('local solver is deterministic and schedules every default sandbox delivery', () => {
  const plan = buildOptimization(createSandboxData());
  const result = solveSandbox(plan);
  assert.deepEqual(result, solveSandbox(plan));
  assert.equal(result.solverMode, 'sandbox-heuristic');
  assert.deepEqual(result.unassignedJobs, []);
  assert.equal(result.routes.reduce((total, route) => total + route.visits.length, 0), 12);
  assert.ok(result.routes.every(route => route.encodedPolyline === null));
});

test('local solver reports when its insertion heuristic cannot fit an eligible job', () => {
  const { state } = singleJobPlan();
  state.jobs[0].windowStart = state.jobs[0].windowEnd = '08:20';
  const result = solveSandbox(buildOptimization(state));
  assert.deepEqual(result.routes, []);
  assert.deepEqual(result.unassignedJobs, [{ jobId: 'stop-01', reason: 'SANDBOX_NO_FEASIBLE_INSERTION' }]);
});

test('local warehouse solver emits pickups followed by deliveries and depot return', () => {
  const state = createSandboxData();
  state.setup.routingMode = 'multi-warehouse';
  const result = solveSandbox(buildOptimization(state));
  assert.equal(result.routes.reduce((total, route) => total + route.visits.length, 0), 24);
  for (const route of result.routes) {
    assert.deepEqual(route.path[0], route.path.at(-1));
    for (let i = 0; i < route.visits.length; i += 2) {
      assert.equal(route.visits[i].kind, 'pickup');
      assert.equal(route.visits[i + 1].kind, 'delivery');
      assert.equal(route.visits[i].jobId, route.visits[i + 1].jobId);
    }
  }
});
