/**
 * Same-origin client for the dispatch API plus the pure helpers that shape its requests and labels.
 * See docs/FRONTEND_CONTRACT.md for the request and response contracts.
 */
import { formatClockInput, parseClockInput } from './geometry';
import type {
  Driver, ExcludedJob, HealthResponse, Job, PrepareResponse, Proposal, RunRequest, RunResponse, SetupPatch,
  SolverMode, StateResponse,
} from './types';

/** Server error codes plus the two the client raises itself. */
export type ClientErrorCode = 'NETWORK_ERROR' | 'UNEXPECTED_RESPONSE';

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Turns a non-2xx status and its JSON body into an ApiError using the shared error envelope. */
export function errorFromEnvelope(status: number, body: unknown): ApiError {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  if (error && typeof error === 'object') {
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (typeof code === 'string' && typeof message === 'string') return new ApiError(status, code, message);
  }
  return new ApiError(status, 'UNEXPECTED_RESPONSE', `The server answered with HTTP ${status}.`);
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function createApi(fetchImpl: Fetch = (input, init) => globalThis.fetch(input, init), base = '') {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'The Routeboard server could not be reached.');
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Handled below: a success without JSON is as unexpected as an error without an envelope.
    }
    if (!response.ok) throw errorFromEnvelope(response.status, data);
    if (data === null) throw new ApiError(response.status, 'UNEXPECTED_RESPONSE', 'The server returned an empty response.');
    return data as T;
  }
  return {
    health: () => call<HealthResponse>('GET', '/api/health'),
    state: () => call<StateResponse>('GET', '/api/state'),
    reset: () => call<StateResponse>('POST', '/api/reset', {}),
    patch: (patch: SetupPatch) => call<StateResponse>('PATCH', '/api/setup', patch),
    prepare: () => call<PrepareResponse>('POST', '/api/optimize/prepare', {}),
    run: (request: RunRequest) => call<RunResponse>('POST', '/api/optimize/run', request),
    apply: ({ proposalId, basis }: Pick<Proposal, 'proposalId' | 'basis'>) =>
      call<StateResponse>('POST', '/api/optimize/apply', { proposalId, basis }),
  };
}

export type Api = ReturnType<typeof createApi>;

const SOLVER_LABELS: Record<SolverMode, string> = {
  'sandbox-heuristic': 'Local Sandbox Preview Solver',
  'google-validate': 'Google Validate Only',
  'google-live': 'Google Route Optimization',
};

export const solverLabel = (mode: SolverMode | null) => (mode ? SOLVER_LABELS[mode] : 'No routes applied');

const REASON_LABELS: Record<string, string> = {
  DRIVER_OFF_DUTY: 'Driver is off duty',
  VEHICLE_CLASS: 'Vehicle class is below the job minimum',
  PALLET_CAPACITY: 'Pallets exceed vehicle capacity',
  TIME_WINDOW: 'Delivery window does not fit the driver shift',
  NO_ON_DUTY_DRIVER: 'No driver is on duty',
  WAREHOUSE_REQUIRED: 'Multi-warehouse mode needs a pickup warehouse',
  GOOGLE_SKIPPED: 'Google skipped this shipment',
  SANDBOX_NO_FEASIBLE_INSERTION: 'No feasible insertion found by the local heuristic',
};

/** Readable text for an ExclusionReason or UnassignedJob reason; unknown codes are shown verbatim. */
export const reasonLabel = (code: string) => REASON_LABELS[code] ?? code;

/** Joins prepare/proposal exclusions with job names for display. */
export function describeExclusions(excludedJobs: ExcludedJob[], jobs: Pick<Job, 'id' | 'name'>[]) {
  const names = new Map(jobs.map(job => [job.id, job.name]));
  return excludedJobs.map(({ jobId, reasons, required }) => ({
    jobId, name: names.get(jobId) ?? jobId, required, reasons: reasons.map(reasonLabel),
  }));
}

/** True when a prepare, run, or validation response was built from the planning state on screen. */
export const matchesBasis = (result: { basis: string } | { proposal: { basis: string } }, basis: string) =>
  ('proposal' in result ? result.proposal.basis : result.basis) === basis;

// ---------- pin & lock ----------

type Protection = Pick<Job, 'assignedDriverId' | 'driverPinned' | 'lockedStartSeconds' | 'lockedSequence'>;
type JobPatch = NonNullable<SetupPatch['jobs']>[number];
export type PatchResult = { patch: JobPatch | null; error?: undefined } | { error: string; patch?: undefined };

const isProtected = (job: Omit<Protection, 'assignedDriverId'>) =>
  job.driverPinned || job.lockedStartSeconds !== null || job.lockedSequence !== null;

/**
 * Builds the job entry of a SetupPatch, sending only changed fields. A pin or lock needs a driver: when
 * none is chosen, the effective (optimized) driver is used, as the contract describes for pinning a routed job.
 */
export function buildJobPatch(job: Pick<Job, 'id'> & Protection, form: Protection, effectiveDriverId: string | null = null): PatchResult {
  const protectedJob = isProtected(form);
  const assignedDriverId = form.assignedDriverId ?? (protectedJob ? effectiveDriverId : null);
  if (protectedJob && !assignedDriverId) return { error: 'Choose a driver before pinning or locking this job.' };
  const { lockedSequence } = form;
  if (lockedSequence !== null && !(Number.isInteger(lockedSequence) && lockedSequence >= 1 && lockedSequence <= 200)) {
    return { error: 'Sequence lock must be a whole number from 1 to 200.' };
  }
  const next: Protection = {
    assignedDriverId, driverPinned: form.driverPinned, lockedStartSeconds: form.lockedStartSeconds, lockedSequence,
  };
  const patch: JobPatch = { id: job.id };
  let changed = false;
  for (const key of Object.keys(next) as (keyof Protection)[]) {
    if (job[key] !== next[key]) {
      Object.assign(patch, { [key]: next[key] });
      changed = true;
    }
  }
  return { patch: changed ? patch : null };
}

/**
 * Driver shown and sent while the dispatcher has not picked one explicitly. Adding the first pin or lock to
 * a routed job keeps the timeline's effective driver, not a stale stored manual driver
 * (docs/FRONTEND_CONTRACT.md: "get the driver from its route or the timeline").
 */
export function defaultDriverFor(job: Protection, formProtected: boolean, effectiveDriverId: string | null): string {
  if (formProtected && !isProtected(job) && effectiveDriverId) return effectiveDriverId;
  return job.assignedDriverId ?? '';
}

export interface JobForm {
  assignedDriverId: string;
  driverChosen: boolean;
  driverPinned: boolean;
  lockedStart: string;
  lockedSequence: string;
}

/** Initial string values of the Pin & Lock form. Whole-second locks keep their seconds. */
export const jobEditorDefaults = (job: Protection): JobForm => ({
  assignedDriverId: job.assignedDriverId ?? '', driverChosen: false, driverPinned: job.driverPinned,
  lockedStart: formatClockInput(job.lockedStartSeconds),
  lockedSequence: job.lockedSequence === null ? '' : String(job.lockedSequence),
});

/** True when the form (as typed) pins or locks the job. */
export const formProtects = (form: JobForm) => form.driverPinned || form.lockedStart.trim() !== '' || form.lockedSequence.trim() !== '';

/** Driver the form shows and sends: the explicit choice, else the default for the current pin/lock state. */
export const formDriver = (job: Protection, form: JobForm, effectiveDriverId: string | null) =>
  form.driverChosen ? form.assignedDriverId : defaultDriverFor(job, formProtects(form), effectiveDriverId);

/** Turns the editor's string values into a job patch; untouched fields (such as a 32430 lock) round-trip unchanged. */
export function jobFormPatch(job: Pick<Job, 'id'> & Protection, form: JobForm, effectiveDriverId: string | null = null): PatchResult {
  const lockedStartSeconds = parseClockInput(form.lockedStart);
  if (Number.isNaN(lockedStartSeconds)) return { error: 'Locked start must be HH:mm or HH:mm:ss.' };
  const lockedSequence = form.lockedSequence.trim() === '' ? null : Number(form.lockedSequence);
  const driver = formDriver(job, form, effectiveDriverId);
  return buildJobPatch(job, { assignedDriverId: driver || null, driverPinned: form.driverPinned, lockedStartSeconds, lockedSequence }, effectiveDriverId);
}

/** Clears every protection and the manual assignment in one atomic job update. */
export const clearLocksPatch = (jobId: string): JobPatch => ({
  id: jobId, assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
});

const DRIVER_FIELDS = ['onDuty', 'vehicleClass', 'capacityPallets', 'shiftStart', 'shiftEnd', 'loadingMinutes'] as const;
type DriverPatch = NonNullable<SetupPatch['drivers']>[number];

/** Builds the drivers entry of a SetupPatch with only the fields that differ from the server copy. */
export function diffDrivers(drivers: Driver[], edited: Array<Pick<Driver, 'id'> & Partial<Driver>>): DriverPatch[] {
  const byId = new Map(drivers.map(driver => [driver.id, driver]));
  const changes: DriverPatch[] = [];
  for (const draft of edited) {
    const current = byId.get(draft.id);
    if (!current) continue;
    const change: DriverPatch = { id: draft.id };
    let changed = false;
    for (const key of DRIVER_FIELDS) {
      if (key in draft && draft[key] !== current[key]) {
        Object.assign(change, { [key]: draft[key] });
        changed = true;
      }
    }
    if (changed) changes.push(change);
  }
  return changes;
}
