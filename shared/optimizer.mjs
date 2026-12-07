import {
  DAY_SECONDS, dayEpoch, deliveryWindow, driverConflicts, driverIsFixed, inRange, isRecord,
  palletUnits, requirePlanning, shiftBounds, timestamp, validatePlanningState,
} from './domain.mjs';

const LOAD_UNIT = 'pallet_milli';

export const coordinates = ({ latitude, longitude }) => ({ latitude, longitude });
const windowOf = (date, start, end) => [{ startTime: timestamp(date, start), endTime: timestamp(date, end) }];
const seconds = minutes => `${minutes * 60}s`;

export function buildOptimization(state, { validateOnly = false } = {}) {
  validatePlanningState(state);
  requirePlanning(typeof validateOnly === 'boolean', 'validateOnly must be a boolean.');
  const { date, depot, setup } = state;
  const multiWarehouse = setup.routingMode === 'multi-warehouse';
  const warehouses = new Map(state.warehouses.map(item => [item.id, item]));
  const onDuty = state.drivers.filter(driver => driver.onDuty);
  const jobs = [];
  const excludedJobs = [];

  for (const job of state.jobs.filter(item => item.date === date)) {
    const warehouse = multiWarehouse ? warehouses.get(job.warehouseId) : null;
    const candidates = driverIsFixed(job) ? state.drivers.filter(driver => driver.id === job.assignedDriverId) : onDuty;
    const conflicts = candidates.map(driver => ({ driverId: driver.id, reasons: driverConflicts(job, driver, setup) }));
    const allowed = conflicts.filter(item => !item.reasons.length).map(item => item.driverId);
    const reasons = [];
    if (multiWarehouse && !warehouse) reasons.push('WAREHOUSE_REQUIRED');
    if (!allowed.length) reasons.push(...new Set(conflicts.length
      ? conflicts.flatMap(item => item.reasons) : ['NO_ON_DUTY_DRIVER']));
    if (reasons.length) {
      excludedJobs.push({ jobId: job.id, reasons, required: driverIsFixed(job) });
      continue;
    }
    jobs.push({ job, warehouse, allowed });
  }

  const eligibleDriverIds = new Set(jobs.flatMap(item => item.allowed));
  const drivers = onDuty.filter(driver => eligibleDriverIds.has(driver.id));
  const driverIndices = new Map(drivers.map((driver, index) => [driver.id, index]));
  const vehicles = drivers.map(driver => {
    const { departure, end } = shiftBounds(driver, setup);
    return {
      label: driver.id,
      travelMode: 'DRIVING',
      startLocation: coordinates(depot),
      endLocation: coordinates(depot),
      startTimeWindows: windowOf(date, departure, end - 1),
      endTimeWindows: windowOf(date, departure, end),
      loadLimits: {
        [LOAD_UNIT]: {
          maxLoad: String(palletUnits(driver.capacityPallets)),
          ...(multiWarehouse ? { startLoadInterval: { min: '0', max: '0' } } : {}),
          endLoadInterval: { min: '0', max: '0' },
        },
      },
      costPerHour: setup.costs.perHour,
      costPerKilometer: setup.costs.perKilometer,
      fixedCost: setup.costs.fixedVehicle,
    };
  });
  const shipments = jobs.map(({ job, warehouse, allowed }) => {
    const { start, end } = deliveryWindow(job);
    return {
      label: job.id,
      ...(warehouse ? { pickups: [{ arrivalLocation: coordinates(warehouse), duration: seconds(setup.pickupMinutes) }] } : {}),
      deliveries: [{
        arrivalLocation: coordinates(job), duration: seconds(setup.unloadingMinutes),
        timeWindows: windowOf(date, start, end),
      }],
      loadDemands: { [LOAD_UNIT]: { amount: String(palletUnits(job.pallets)) } },
      allowedVehicleIndices: allowed.map(id => driverIndices.get(id)),
      ...(driverIsFixed(job) ? {} : { penaltyCost: setup.costs.unassignedPenalty }),
    };
  });

  const precedenceRules = [];
  for (const driver of drivers) {
    const locked = jobs.map(({ job }, index) => ({ job, index }))
      .filter(({ job }) => job.assignedDriverId === driver.id && job.lockedSequence !== null)
      .sort((a, b) => a.job.lockedSequence - b.job.lockedSequence);
    for (let index = 1; index < locked.length; index++) {
      precedenceRules.push({
        firstIndex: locked[index - 1].index, firstIsDelivery: true,
        secondIndex: locked[index].index, secondIsDelivery: true,
        offsetDuration: seconds(setup.unloadingMinutes),
      });
    }
  }

  const canRun = jobs.length > 0 && !excludedJobs.some(job => job.required);
  const warnings = [];
  if (excludedJobs.length) warnings.push('Excluded jobs are omitted from the request.');
  if (excludedJobs.some(job => job.required)) warnings.push('Resolve excluded pins and locks before running.');
  if (!jobs.length) warnings.push('No eligible deliveries for the selected day.');

  return {
    state, jobs, drivers, excludedJobs, canRun, warnings,
    request: {
      timeout: '30s',
      solvingMode: validateOnly ? 'VALIDATE_ONLY' : 'DEFAULT_SOLVE',
      populatePolylines: true,
      maxValidationErrors: 20,
      model: {
        globalStartTime: timestamp(date, 0), globalEndTime: timestamp(date, DAY_SECONDS),
        vehicles, shipments, ...(precedenceRules.length ? { precedenceRules } : {}),
      },
    },
  };
}

export function requestEstimate(plan) {
  const validateOnly = plan.request.solvingMode === 'VALIDATE_ONLY';
  const tier = !plan.canRun || validateOnly ? null : plan.drivers.length === 1 ? 'single-vehicle-routing' : 'fleet-routing';
  return {
    estimatedApiCalls: Number(plan.canRun),
    shipmentCount: plan.jobs.length,
    vehicleCount: plan.drivers.length,
    tier,
    tierNote: validateOnly
      ? 'Google documents VALIDATE_ONLY as unbilled. It still sends the planning inputs to Google.'
      : 'Google derives the SKU from the vehicle count and measures usage in shipments. This preview reports no charges.',
  };
}

const visitLocation = (item, kind) => kind === 'pickup' ? item.warehouse : item.job;

export function routePath(plan, visits, items = new Map(plan.jobs.map(item => [item.job.id, item]))) {
  const home = coordinates(plan.state.depot);
  return [home, ...visits.map(visit => coordinates(visitLocation(items.get(visit.jobId), visit.kind))), home];
}

export function validateRoutes(plan, routes, unassignedJobs) {
  requirePlanning(Array.isArray(routes) && Array.isArray(unassignedJobs), 'Invalid proposal collections.');
  const { setup } = plan.state;
  const items = new Map(plan.jobs.map(item => [item.job.id, item]));
  const drivers = new Map(plan.drivers.map(driver => [driver.id, driver]));
  const finished = new Set();
  const routedDrivers = new Set();
  const serviceSeconds = { pickup: setup.pickupMinutes * 60, delivery: setup.unloadingMinutes * 60 };

  for (const route of routes) {
    const driver = drivers.get(route.driverId);
    requirePlanning(driver && !routedDrivers.has(route.driverId), 'Unknown or repeated route driver.');
    routedDrivers.add(route.driverId);
    const { departure, end } = shiftBounds(driver, setup);
    requirePlanning(inRange(route.startSeconds, departure, end - 1) && inRange(route.endSeconds, route.startSeconds, end),
      'Route is outside the driver shift or planning day.');
    requirePlanning(Array.isArray(route.visits) && route.visits.length > 0 && Array.isArray(route.legs)
      && route.legs.length === route.visits.length + 1, 'Route has invalid visit or leg counts.');
    const capacity = palletUnits(driver.capacityPallets);
    let load = setup.routingMode === 'single-depot'
      ? route.visits.reduce((sum, visit) => sum + (items.get(visit.jobId) ? palletUnits(items.get(visit.jobId).job.pallets) : 0), 0)
      : 0;
    requirePlanning(load <= capacity, 'Starting pallet load exceeds vehicle capacity.');

    const aboard = new Set();
    let previousEnd = route.startSeconds;
    let lastLockedSequence = 0;
    for (const [index, visit] of route.visits.entries()) {
      const item = items.get(visit.jobId);
      requirePlanning(item && item.allowed.includes(driver.id), 'Job is unknown or assigned to an incompatible driver.');
      requirePlanning(visit.kind === 'delivery' || (visit.kind === 'pickup' && item.warehouse), 'Invalid visit kind.');
      checkLeg(route.legs[index], previousEnd, visit.startSeconds);
      requirePlanning(visit.endSeconds === Math.round((visit.startSeconds + serviceSeconds[visit.kind]) * 1000) / 1000
        && visit.endSeconds <= route.endSeconds, 'Visit has invalid service time or falls outside the route.');
      const { job } = item;
      const demand = palletUnits(job.pallets);
      if (visit.kind === 'pickup') {
        requirePlanning(!aboard.has(job.id) && !finished.has(job.id), 'Repeated pickup.');
        aboard.add(job.id);
        load += demand;
      } else {
        requirePlanning(!finished.has(job.id) && (!item.warehouse || aboard.delete(job.id)), 'Repeated delivery or missing preceding pickup.');
        const window = deliveryWindow(job);
        requirePlanning(inRange(visit.startSeconds, window.start, window.end), 'Delivery is outside its time window or locked start.');
        if (job.lockedSequence !== null) {
          requirePlanning(job.lockedSequence > lastLockedSequence, 'Delivery violates the locked stop sequence.');
          lastLockedSequence = job.lockedSequence;
        }
        load -= demand;
        finished.add(job.id);
      }
      requirePlanning(inRange(load, 0, capacity), 'Pallet load exceeds vehicle capacity.');
      previousEnd = visit.endSeconds;
    }
    checkLeg(route.legs.at(-1), previousEnd, route.endSeconds);
    requirePlanning(load === 0 && aboard.size === 0, 'Route ended with undelivered pallets.');
  }

  for (const { jobId } of unassignedJobs) {
    const item = items.get(jobId);
    requirePlanning(item && !finished.has(jobId) && !driverIsFixed(item.job), 'Unknown, duplicate, or required unassigned job.');
    finished.add(jobId);
  }
  requirePlanning(finished.size === plan.jobs.length, 'Result does not account for every eligible job.');
}

function checkLeg(leg, previousEnd, nextStart) {
  requirePlanning(isRecord(leg) && Number.isFinite(nextStart) && nextStart >= previousEnd
    && inRange(leg.travelSeconds, 0, DAY_SECONDS) && leg.travelSeconds <= Math.round((nextStart - previousEnd) * 1000) / 1000
    && inRange(leg.distanceMeters, 0, 100_000_000), 'Route leg does not fit its time interval.');
}

function list(value, field) {
  requirePlanning(value === undefined || Array.isArray(value), `Invalid Google ${field}.`);
  return value ?? [];
}

function referenced(items, index, label, labelOf) {
  const item = Number.isSafeInteger(index) && index >= 0 ? items[index] : undefined;
  requirePlanning(item && (label === undefined || label === labelOf(item)), 'Inconsistent Google route reference.');
  return item;
}

function googleSeconds(date, value) {
  requirePlanning(typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value), 'Invalid Google timestamp.');
  const parsed = Date.parse(value);
  requirePlanning(new Date(parsed).toJSON()?.slice(0, 19) === value.slice(0, 19), 'Invalid Google timestamp.');
  return (parsed - dayEpoch(date)) / 1000;
}

function googleDuration(value) {
  if (value === undefined) return 0;
  requirePlanning(typeof value === 'string' && /^\d+(?:\.\d{1,9})?s$/.test(value), 'Invalid Google duration.');
  return Number(value.slice(0, -1));
}

export function parseOptimization(response, plan) {
  requirePlanning(isRecord(response) && !list(response.validationErrors, 'validation errors').length, 'Google returned an invalid solution.');
  requirePlanning(plan.request.solvingMode === 'DEFAULT_SOLVE', 'Validation-only output does not contain a route proposal.');
  const { date, setup } = plan.state;
  const routes = [];
  const seenDrivers = new Set();

  for (const raw of list(response.routes, 'routes')) {
    requirePlanning(isRecord(raw) && (raw.hasTrafficInfeasibilities === undefined || raw.hasTrafficInfeasibilities === false),
      'Google route is invalid or has traffic infeasibilities.');
    const driver = referenced(plan.drivers, raw.vehicleIndex === undefined ? 0 : raw.vehicleIndex, raw.vehicleLabel, item => item.id);
    requirePlanning(!seenDrivers.has(driver.id), 'Google returned a repeated route driver.');
    seenDrivers.add(driver.id);
    const rawVisits = list(raw.visits, 'visits');
    if (!rawVisits.length) continue;

    const startSeconds = googleSeconds(date, raw.vehicleStartTime);
    const endSeconds = googleSeconds(date, raw.vehicleEndTime);
    const visits = rawVisits.map(visit => {
      requirePlanning(isRecord(visit) && [undefined, 0].includes(visit.visitRequestIndex)
        && [undefined, true, false].includes(visit.isPickup)
        && [undefined, 'VISIT_TYPE_UNSPECIFIED', 'PICKUP_SHIPMENT', 'DELIVER_SHIPMENT'].includes(visit.visitType), 'Unsupported Google visit.');
      const item = referenced(plan.jobs, visit.shipmentIndex === undefined ? 0 : visit.shipmentIndex, visit.shipmentLabel, ref => ref.job.id);
      const pickup = visit.visitType === 'PICKUP_SHIPMENT'
        || (!['PICKUP_SHIPMENT', 'DELIVER_SHIPMENT'].includes(visit.visitType) && visit.isPickup === true);
      requirePlanning(!pickup || item.warehouse, 'Unexpected pickup for a preloaded shipment.');
      const start = googleSeconds(date, visit.startTime);
      const duration = (pickup ? setup.pickupMinutes : setup.unloadingMinutes) * 60;
      return {
        jobId: item.job.id, kind: pickup ? 'pickup' : 'delivery', startSeconds: start,
        endSeconds: Math.round((start + duration) * 1000) / 1000,
      };
    });
    const legs = list(raw.transitions, 'transitions').map((transition, index) => {
      requirePlanning(isRecord(transition), 'Invalid Google transition.');
      const starts = index === 0 ? startSeconds : visits[index - 1]?.endSeconds;
      const ends = visits[index]?.startSeconds ?? endSeconds;
      const travelSeconds = googleDuration(transition.travelDuration);
      requirePlanning(googleSeconds(date, transition.startTime) === starts, 'Google transition does not follow the preceding event.');
      if (transition.totalDuration !== undefined) {
        requirePlanning(Math.abs(googleDuration(transition.totalDuration) - (ends - starts)) < 0.001,
          'Google transition duration does not match the timeline.');
      }
      return { travelSeconds, distanceMeters: transition.travelDistanceMeters === undefined ? 0 : transition.travelDistanceMeters };
    });
    const encodedPolyline = raw.routePolyline === undefined ? null : raw.routePolyline?.points;
    requirePlanning(encodedPolyline === null || (typeof encodedPolyline === 'string' && /^[?-~]{1,200000}$/.test(encodedPolyline)),
      'Invalid Google route polyline.');
    routes.push({
      driverId: driver.id, startSeconds, endSeconds, visits, legs,
      path: routePath(plan, visits), encodedPolyline,
    });
  }

  const unassignedJobs = list(response.skippedShipments, 'skipped shipments').map(skip => {
    requirePlanning(isRecord(skip), 'Invalid Google skipped shipment.');
    const item = referenced(plan.jobs, skip.index === undefined ? 0 : skip.index, skip.label, ref => ref.job.id);
    return { jobId: item.job.id, reason: 'GOOGLE_SKIPPED' };
  });
  validateRoutes(plan, routes, unassignedJobs);
  return { routes, unassignedJobs };
}
