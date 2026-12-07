import { createHash, randomUUID } from 'node:crypto';
import {
  DEFAULT_SETUP, PlanningError, driverConflicts, driverIsFixed, isRecord, requirePlanning, validatePlanningState,
} from './domain.mjs';
import { buildOptimization, validateRoutes } from './optimizer.mjs';

const setupFields = ['routingMode', 'loadingMinutes', 'pickupMinutes', 'unloadingMinutes', 'costs'];
const driverFields = ['onDuty', 'capacityPallets', 'vehicleClass', 'shiftStart', 'shiftEnd', 'loadingMinutes'];
const jobFields = ['date', 'pallets', 'minVehicleClass', 'windowStart', 'windowEnd', 'warehouseId',
  'assignedDriverId', 'driverPinned', 'lockedStartSeconds', 'lockedSequence'];

export function checkFields(value, fields, label) {
  requirePlanning(isRecord(value) && Object.keys(value).every(key => fields.includes(key)), `Invalid ${label} fields.`);
}

function patchRecords(records, patches, fields, label) {
  requirePlanning(Array.isArray(patches) && patches.length <= records.length, `Invalid ${label} updates.`);
  const byId = new Map(records.map(item => [item.id, item]));
  const updated = new Set();
  for (const patch of patches) {
    checkFields(patch, ['id', ...fields], label);
    requirePlanning(byId.has(patch.id) && !updated.has(patch.id), `Unknown or repeated ${label} ID.`);
    updated.add(patch.id);
    const record = byId.get(patch.id);
    const { id, ...changes } = patch;
    Object.assign(record, changes);
  }
  return updated;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

export function planningBasis(state, revision = 0, instance = '') {
  return createHash('sha256').update(JSON.stringify([instance, revision, canonical(state)])).digest('hex');
}

export function requireCurrentBasis(value, current) {
  requirePlanning(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), 'A valid planning basis is required.');
  if (value !== current) {
    throw new PlanningError('Planning changed since this preview. Prepare a new preview.', { status: 409, code: 'STALE_PROPOSAL' });
  }
}

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

function timelineForDay(state, draft, date) {
  const scheduled = new Map(draft?.routes.flatMap(route => route.visits.filter(visit => visit.kind === 'delivery')
    .map(visit => [visit.jobId, { ...visit, driverId: route.driverId }])) ?? []);
  return state.jobs.filter(job => job.date === date).map(job => {
    const visit = scheduled.get(job.id);
    return {
      jobId: job.id,
      driverId: visit?.driverId ?? job.assignedDriverId,
      startSeconds: visit?.startSeconds ?? job.lockedStartSeconds,
      endSeconds: visit?.endSeconds ?? (job.lockedStartSeconds === null ? null : job.lockedStartSeconds + state.setup.unloadingMinutes * 60),
      source: visit ? 'route' : job.assignedDriverId ? 'manual' : 'unassigned',
    };
  }).sort((a, b) => (a.startSeconds ?? Infinity) - (b.startSeconds ?? Infinity) || a.jobId.localeCompare(b.jobId, 'en'));
}

export function projectTimeline(state, drafts) {
  const monday = new Date(`${state.date}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const week = Array.from({ length: 7 }, () => {
    const date = isoDay(monday);
    monday.setUTCDate(monday.getUTCDate() + 1);
    return { date, entries: timelineForDay(state, drafts.get(date), date) };
  });
  return { day: week.find(day => day.date === state.date), week };
}

export function createSchedule(initialData) {
  const original = validatePlanningState(structuredClone(initialData));
  const instance = randomUUID();
  let state = structuredClone(original);
  let revision = 0;
  let basis = planningBasis(state, revision, instance);
  const drafts = new Map();

  function bumpRevision() {
    basis = planningBasis(state, ++revision, instance);
  }

  function read() {
    return structuredClone({
      ...state,
      basis,
      routes: drafts.get(state.date)?.routes ?? [],
      solverMode: drafts.get(state.date)?.solverMode ?? null,
      timeline: projectTimeline(state, drafts),
    });
  }

  return {
    read,
    snapshot: () => ({ state: structuredClone(state), basis }),

    reset() {
      state = structuredClone(original);
      drafts.clear();
      bumpRevision();
      return read();
    },

    patch(changes) {
      checkFields(changes, ['date', 'setup', 'drivers', 'jobs'], 'setup patch');
      const next = structuredClone(state);
      if (Object.hasOwn(changes, 'date')) next.date = changes.date;
      if (Object.hasOwn(changes, 'setup')) {
        checkFields(changes.setup, setupFields, 'planning setup');
        const { costs, ...fields } = changes.setup;
        Object.assign(next.setup, fields);
        if (Object.hasOwn(changes.setup, 'costs')) {
          checkFields(costs, Object.keys(DEFAULT_SETUP.costs), 'cost');
          Object.assign(next.setup.costs, costs);
        }
      }
      const drivers = Object.hasOwn(changes, 'drivers') ? patchRecords(next.drivers, changes.drivers, driverFields, 'driver') : new Set();
      const jobs = Object.hasOwn(changes, 'jobs') ? patchRecords(next.jobs, changes.jobs, jobFields, 'job') : new Set();
      validatePlanningState(next);

      const oldJobs = new Map(state.jobs.map(job => [job.id, job]));
      const changedDates = new Set();
      for (const job of next.jobs.filter(item => jobs.has(item.id))) {
        const old = oldJobs.get(job.id);
        if (JSON.stringify(job) === JSON.stringify(old)) continue;
        if (job.date !== old.date || job.assignedDriverId !== old.assignedDriverId) {
          requirePlanning(!driverIsFixed(old) || !driverIsFixed(job),
            `Unlock and unpin ${job.id} before changing its driver or date.`);
        }
        if (job.assignedDriverId && job.assignedDriverId !== old.assignedDriverId) {
          const driver = next.drivers.find(item => item.id === job.assignedDriverId);
          const conflicts = driverConflicts(job, driver, next.setup);
          requirePlanning(!conflicts.length, `Driver cannot take ${job.id}: ${conflicts.join(', ')}.`);
        }
        changedDates.add(old.date);
        changedDates.add(job.date);
      }

      if (planningBasis(next) !== planningBasis(state)) {
        if ((drivers.size && JSON.stringify(next.drivers) !== JSON.stringify(state.drivers))
          || JSON.stringify(next.setup) !== JSON.stringify(state.setup)) {
          drafts.clear();
        } else {
          for (const date of changedDates) drafts.delete(date);
        }
        state = next;
        bumpRevision();
      }
      return read();
    },

    apply(proposal) {
      requireCurrentBasis(proposal.basis, basis);
      requirePlanning(proposal.date === state.date, 'Proposal date does not match the selected day.');
      const plan = buildOptimization(state);
      requirePlanning(plan.canRun, 'Resolve planning exclusions before applying a proposal.');
      validateRoutes(plan, proposal.routes, proposal.unassignedJobs);
      drafts.set(state.date, structuredClone({ routes: proposal.routes, solverMode: proposal.solverMode }));
      bumpRevision();
      return read();
    },
  };
}
