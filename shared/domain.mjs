export const VEHICLE_CLASSES = ['small', 'medium', 'large'];
export const ROUTING_MODES = ['single-depot', 'multi-warehouse'];
export const DAY_SECONDS = 86_400;
export const LIMITS = Object.freeze({ jobs: 1000, dailyJobs: 200, drivers: 20, warehouses: 50 });
export const DEFAULT_SETUP = Object.freeze({
  routingMode: 'single-depot',
  loadingMinutes: 20,
  pickupMinutes: 10,
  unloadingMinutes: 15,
  costs: Object.freeze({ perHour: 30, perKilometer: 1.2, fixedVehicle: 5, unassignedPenalty: 500 }),
});

export class PlanningError extends Error {
  constructor(message, { code = 'PLANNING_ERROR', status = 400 } = {}) {
    super(message);
    this.name = 'PlanningError';
    this.code = code;
    this.status = status;
  }
}

export function requirePlanning(condition, message) {
  if (!condition) throw new PlanningError(message);
}

export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
export const integerIn = (value, min, max) => Number.isInteger(value) && inRange(value, min, max);
export const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
export const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && value >= '2000-01-01' && value <= '2099-12-31'
  && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
export const validPoint = point => isRecord(point) && inRange(point.latitude, -90, 90)
  && inRange(point.longitude, -180, 180);
const validName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 120;

export function palletUnits(value) {
  requirePlanning(inRange(value, 0.001, 1000) && Math.round(value * 1000) / 1000 === value,
    'Pallets must be between 0.001 and 1000 with at most three decimal places.');
  return Math.round(value * 1000);
}

export function timeSeconds(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  const [hours, minutes] = value.split(':').map(Number);
  return (hours * 60 + minutes) * 60;
}

export function dayEpoch(date) {
  return Date.parse(`${date}T00:00:00+08:00`);
}

export function timestamp(date, seconds) {
  return new Date(dayEpoch(date) + seconds * 1000).toISOString();
}

export function shiftBounds(driver, setup) {
  return {
    departure: timeSeconds(driver.shiftStart) + (driver.loadingMinutes ?? setup.loadingMinutes) * 60,
    end: timeSeconds(driver.shiftEnd),
  };
}

export function deliveryWindow(job) {
  return {
    start: job.lockedStartSeconds ?? timeSeconds(job.windowStart),
    end: job.lockedStartSeconds ?? timeSeconds(job.windowEnd),
  };
}

export function driverIsFixed(job) {
  return job.driverPinned || job.lockedStartSeconds !== null || job.lockedSequence !== null;
}

export function driverConflicts(job, driver, setup) {
  const reasons = [];
  if (!driver.onDuty) reasons.push('DRIVER_OFF_DUTY');
  if (driverIsFixed(job) && job.assignedDriverId !== driver.id) reasons.push('DRIVER_PIN');
  if (VEHICLE_CLASSES.indexOf(driver.vehicleClass) < VEHICLE_CLASSES.indexOf(job.minVehicleClass)) {
    reasons.push('VEHICLE_CLASS');
  }
  if (driver.capacityPallets < job.pallets) reasons.push('PALLET_CAPACITY');
  const { departure, end } = shiftBounds(driver, setup);
  const window = deliveryWindow(job);
  const pickupSeconds = setup.routingMode === 'multi-warehouse' ? setup.pickupMinutes * 60 : 0;
  if (Math.max(departure + pickupSeconds, window.start) > Math.min(window.end, end - setup.unloadingMinutes * 60)) {
    reasons.push('TIME_WINDOW');
  }
  return reasons;
}

export function validateSetup(setup) {
  requirePlanning(isRecord(setup) && ROUTING_MODES.includes(setup.routingMode), 'Invalid routing mode.');
  for (const key of ['loadingMinutes', 'pickupMinutes', 'unloadingMinutes']) {
    requirePlanning(integerIn(setup[key], key === 'loadingMinutes' ? 0 : 1, 180), `Invalid ${key}.`);
  }
  for (const key of Object.keys(DEFAULT_SETUP.costs)) {
    requirePlanning(inRange(setup.costs?.[key], key === 'unassignedPenalty' ? 1 : 0, 100_000), `Invalid cost ${key}.`);
  }
  requirePlanning(setup.costs.perHour + setup.costs.perKilometer + setup.costs.fixedVehicle > 0,
    'Set at least one positive vehicle cost.');
}

function validateIdentities(items, limit, collection) {
  requirePlanning(Array.isArray(items) && items.length <= limit, `Invalid ${collection} collection.`);
  const ids = new Set();
  for (const item of items) {
    requirePlanning(isRecord(item) && validId(item.id) && validName(item.name) && !ids.has(item.id),
      `Invalid or duplicate ${collection} identity.`);
    ids.add(item.id);
  }
  return ids;
}

export function validatePlanningState(state) {
  requirePlanning(isRecord(state) && validDate(state.date), 'Choose a valid planning date.');
  validateSetup(state.setup);
  requirePlanning(validPoint(state.depot) && validId(state.depot.id) && validName(state.depot.name), 'Invalid depot.');
  const warehouses = validateIdentities(state.warehouses, LIMITS.warehouses, 'warehouse');
  const drivers = validateIdentities(state.drivers, LIMITS.drivers, 'driver');
  validateIdentities(state.jobs, LIMITS.jobs, 'job');
  requirePlanning(state.warehouses.every(validPoint), 'Invalid warehouse coordinates.');

  for (const driver of state.drivers) {
    requirePlanning(typeof driver.onDuty === 'boolean' && VEHICLE_CLASSES.includes(driver.vehicleClass), 'Invalid driver settings.');
    palletUnits(driver.capacityPallets);
    requirePlanning(driver.loadingMinutes === null || integerIn(driver.loadingMinutes, 0, 180), 'Invalid driver loading duration.');
    const shift = shiftBounds(driver, state.setup);
    requirePlanning(shift.departure < shift.end, `Invalid shift or loading duration for ${driver.id}.`);
  }

  const ranks = new Set();
  const jobsPerDay = new Map();
  for (const job of state.jobs) {
    requirePlanning(validDate(job.date) && validPoint(job) && VEHICLE_CLASSES.includes(job.minVehicleClass),
      `Invalid date, coordinates, or vehicle class for ${job.id}.`);
    palletUnits(job.pallets);
    const count = (jobsPerDay.get(job.date) ?? 0) + 1;
    requirePlanning(count <= LIMITS.dailyJobs, 'The planning day exceeds the job limit.');
    jobsPerDay.set(job.date, count);
    requirePlanning(job.warehouseId === null || warehouses.has(job.warehouseId), `Unknown warehouse for ${job.id}.`);
    const start = timeSeconds(job.windowStart);
    const end = timeSeconds(job.windowEnd);
    requirePlanning(start <= end, `Invalid delivery window for ${job.id}.`);
    requirePlanning(job.assignedDriverId === null || drivers.has(job.assignedDriverId), `Unknown driver for ${job.id}.`);
    requirePlanning(typeof job.driverPinned === 'boolean', `Invalid pin for ${job.id}.`);
    requirePlanning(job.lockedStartSeconds === null || (inRange(job.lockedStartSeconds, start, end)
      && Math.round(job.lockedStartSeconds * 1000) / 1000 === job.lockedStartSeconds),
      `Locked start must be within the delivery window for ${job.id}.`);
    if (job.lockedSequence !== null) {
      const key = JSON.stringify([job.date, job.assignedDriverId, job.lockedSequence]);
      requirePlanning(integerIn(job.lockedSequence, 1, LIMITS.dailyJobs) && !ranks.has(key),
        `Invalid or duplicate locked sequence for ${job.id}.`);
      ranks.add(key);
    }
    requirePlanning(!driverIsFixed(job) || job.assignedDriverId !== null, `A pinned or locked job needs a driver: ${job.id}.`);
  }
  return state;
}
