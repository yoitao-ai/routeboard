import { formatClockInput, parseClockInput } from './geometry.mjs';

/**
 * Same-origin client for the dispatch API plus the pure helpers that shape its requests and labels.
 * See docs/FRONTEND_CONTRACT.md for the request and response contracts.
 */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Turns a non-2xx status and its JSON body into an ApiError using the shared error envelope. */
export function errorFromEnvelope(status, body) {
  const error = body && typeof body === 'object' ? body.error : null;
  if (error && typeof error.code === 'string' && typeof error.message === 'string') {
    return new ApiError(status, error.code, error.message);
  }
  return new ApiError(status, 'UNEXPECTED_RESPONSE', `The server answered with HTTP ${status}.`);
}

export function createApi(fetchImpl = (...args) => globalThis.fetch(...args), base = '') {
  async function call(method, path, body) {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'The Routeboard server could not be reached.');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Handled below: a success without JSON is as unexpected as an error without an envelope.
    }
    if (!response.ok) throw errorFromEnvelope(response.status, data);
    if (data === null) throw new ApiError(response.status, 'UNEXPECTED_RESPONSE', 'The server returned an empty response.');
    return data;
  }
  return {
    health: () => call('GET', '/api/health'),
    state: () => call('GET', '/api/state'),
    reset: () => call('POST', '/api/reset', {}),
    patch: patch => call('PATCH', '/api/setup', patch),
    prepare: () => call('POST', '/api/optimize/prepare', {}),
    run: request => call('POST', '/api/optimize/run', request),
    apply: ({ proposalId, basis }) => call('POST', '/api/optimize/apply', { proposalId, basis }),
  };
}

export const SOLVER_LABELS = Object.freeze({
  'sandbox-heuristic': 'Local Sandbox Preview Solver',
  'google-validate': 'Google Validate Only',
  'google-live': 'Google Route Optimization',
});

export const solverLabel = mode => SOLVER_LABELS[mode] ?? 'No routes applied';

const EXCLUSION_LABELS = Object.freeze({
  DRIVER_OFF_DUTY: 'Driver is off duty',
  VEHICLE_CLASS: 'Vehicle class is below the job minimum',
  PALLET_CAPACITY: 'Pallets exceed vehicle capacity',
  TIME_WINDOW: 'Delivery window does not fit the driver shift',
  NO_ON_DUTY_DRIVER: 'No driver is on duty',
  WAREHOUSE_REQUIRED: 'Multi-warehouse mode needs a pickup warehouse',
});

const UNASSIGNED_LABELS = Object.freeze({
  GOOGLE_SKIPPED: 'Google skipped this shipment',
  SANDBOX_NO_FEASIBLE_INSERTION: 'No feasible insertion found by the local heuristic',
});

/** Readable text for an ExclusionReason or UnassignedJob reason; unknown codes are shown verbatim. */
export const reasonLabel = code => EXCLUSION_LABELS[code] ?? UNASSIGNED_LABELS[code] ?? code;

/** Joins prepare/proposal exclusions with job names for display. */
export function describeExclusions(excludedJobs, jobs) {
  const names = new Map(jobs.map(job => [job.id, job.name]));
  return excludedJobs.map(({ jobId, reasons, required }) => ({
    jobId, name: names.get(jobId) ?? jobId, required, reasons: reasons.map(reasonLabel),
  }));
}

/**
 * Builds the job entry of a SetupPatch from the edit form, sending only changed fields.
 * A pin or lock needs a driver: when none is chosen, the effective (optimized) driver is used,
 * as the contract describes for pinning a routed job. Returns { patch } or { error }.
 */
export function buildJobPatch(job, form, effectiveDriverId = null) {
  const protectedJob = form.driverPinned || form.lockedStartSeconds !== null || form.lockedSequence !== null;
  const assignedDriverId = form.assignedDriverId ?? (protectedJob ? effectiveDriverId : null);
  if (protectedJob && !assignedDriverId) {
    return { error: 'Choose a driver before pinning or locking this job.' };
  }
  if (form.lockedSequence !== null && !(Number.isInteger(form.lockedSequence) && form.lockedSequence >= 1 && form.lockedSequence <= 200)) {
    return { error: 'Sequence lock must be a whole number from 1 to 200.' };
  }
  const next = {
    assignedDriverId, driverPinned: form.driverPinned,
    lockedStartSeconds: form.lockedStartSeconds, lockedSequence: form.lockedSequence,
  };
  const patch = { id: job.id };
  for (const [key, value] of Object.entries(next)) if (job[key] !== value) patch[key] = value;
  return { patch: Object.keys(patch).length > 1 ? patch : null };
}

const isProtected = job => job.driverPinned || job.lockedStartSeconds !== null || job.lockedSequence !== null;

/**
 * Driver shown and sent while the dispatcher has not picked one explicitly. Adding the first pin or
 * lock to a routed job keeps the timeline's effective driver, not a stale stored manual driver
 * (docs/FRONTEND_CONTRACT.md: "get the driver from its route or the timeline").
 */
export function defaultDriverFor(job, formProtected, effectiveDriverId) {
  if (formProtected && !isProtected(job) && effectiveDriverId) return effectiveDriverId;
  return job.assignedDriverId ?? '';
}

/** Initial string values of the Edit / Pin & Lock form. Whole-second locks keep their seconds. */
export const jobEditorDefaults = job => ({
  assignedDriverId: job.assignedDriverId ?? '', driverChosen: false, driverPinned: job.driverPinned,
  lockedStart: formatClockInput(job.lockedStartSeconds), lockedSequence: job.lockedSequence === null ? '' : String(job.lockedSequence),
});

/** Turns the editor's string values into a job patch; untouched fields round-trip unchanged. */
export function jobFormPatch(job, form, effectiveDriverId = null) {
  const lockedStartSeconds = parseClockInput(form.lockedStart);
  if (Number.isNaN(lockedStartSeconds)) return { error: 'Locked start must be HH:mm or HH:mm:ss.' };
  const lockedSequence = form.lockedSequence.trim() === '' ? null : Number(form.lockedSequence);
  const values = { driverPinned: form.driverPinned, lockedStartSeconds, lockedSequence };
  const driver = form.driverChosen ? form.assignedDriverId : defaultDriverFor(job, isProtected(values), effectiveDriverId);
  return buildJobPatch(job, { ...values, assignedDriverId: driver || null }, effectiveDriverId);
}

/** True when a prepare, run, or validation response was built from the planning state on screen. */
export const matchesBasis = (result, basis) => (result?.proposal?.basis ?? result?.basis) === basis;

/** Clears every protection and the manual assignment in one atomic job update. */
export const clearLocksPatch = jobId => ({
  id: jobId, assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
});

/** Builds the drivers entry of a SetupPatch with only the fields that differ from the server copy. */
export function diffDrivers(drivers, edited) {
  const byId = new Map(drivers.map(driver => [driver.id, driver]));
  const changes = [];
  for (const draft of edited) {
    const current = byId.get(draft.id);
    if (!current) continue;
    const change = { id: draft.id };
    for (const key of ['onDuty', 'vehicleClass', 'capacityPallets', 'shiftStart', 'shiftEnd', 'loadingMinutes']) {
      if (key in draft && draft[key] !== current[key]) change[key] = draft[key];
    }
    if (Object.keys(change).length > 1) changes.push(change);
  }
  return changes;
}

/** Jobs on the selected planning date, in server order; their 1-based index is the map marker number. */
export const jobsForDay = state => state.jobs.filter(job => job.date === state.date);

/** Effective assignment per job from the day timeline (the authority for driver and time). */
export const entriesByJob = state => new Map(state.timeline.day.entries.map(entry => [entry.jobId, entry]));

/** Preview visit per delivered job, with its driver, from an unapplied proposal. */
export function previewVisits(proposal) {
  const visits = new Map();
  for (const route of proposal?.routes ?? []) {
    for (const visit of route.visits) if (visit.kind === 'delivery') visits.set(visit.jobId, { ...visit, driverId: route.driverId });
  }
  return visits;
}
