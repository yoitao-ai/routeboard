import { randomUUID } from 'node:crypto';
import { PlanningError, isRecord, requirePlanning } from '../shared/domain.mjs';
import { buildOptimization, parseOptimization, requestEstimate } from '../shared/optimizer.mjs';
import { SANDBOX_SOLVER, solveSandbox } from '../shared/sandbox-solver.mjs';
import { checkFields, requireCurrentBasis } from '../shared/schedule.mjs';
import { readUpstreamJson } from './http-json.mjs';

const VALIDATE = 'google-validate';
const LIVE = 'google-live';
const GOOGLE_MODES = [VALIDATE, LIVE];
const GOOGLE_ERROR_STATUSES = new Set([
  'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS',
  'PERMISSION_DENIED', 'UNAUTHENTICATED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED',
  'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS',
]);

function providerError(message, code) {
  return new PlanningError(message, { status: 502, code });
}

export function createOptimizerService({ schedule, auth, mode, fetcher = fetch }) {
  const proposals = new Map();
  let googleBusy = false;
  const solvers = Object.freeze({
    [SANDBOX_SOLVER]: mode === 'sandbox' && !auth.configured,
    [VALIDATE]: auth.configured,
    [LIVE]: auth.configured,
  });

  async function callGoogle(plan) {
    if (googleBusy) throw new PlanningError('A Google request is already running.', { status: 409, code: 'GOOGLE_BUSY' });
    googleBusy = true;
    try {
      const token = await auth.token();
      const location = `https://routeoptimization.googleapis.com/v1/projects/${auth.project}:optimizeTours`;
      let response;
      try {
        response = await fetcher(location, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(45_000),
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Goog-User-Project': auth.project,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(plan.request),
        });
      } catch {
        throw providerError('Google did not return a complete response. The upstream outcome may be unknown.', 'GOOGLE_OUTCOME_UNKNOWN');
      }
      if (!response.ok) {
        const data = await readUpstreamJson(response, 16 * 1024).catch(() => null);
        const status = data?.error?.status;
        const providerStatus = GOOGLE_ERROR_STATUSES.has(status) ? status : undefined;
        console.error('Google Route Optimization request failed', response.status, providerStatus ?? '-');
        const error = providerError(`Google Route Optimization returned HTTP ${response.status}.`, 'GOOGLE_REQUEST_FAILED');
        error.providerStatus = providerStatus;
        throw error;
      }
      try {
        return await readUpstreamJson(response, 4 * 1024 * 1024);
      } catch {
        throw providerError('Google returned an unreadable response.', 'GOOGLE_INVALID_RESPONSE');
      }
    } finally {
      googleBusy = false;
    }
  }

  return {
    solvers,

    prepare(options) {
      checkFields(options, ['validateOnly'], 'prepare');
      const { state, basis } = schedule.snapshot();
      const plan = buildOptimization(state, options);
      return {
        date: state.date, routingMode: state.setup.routingMode, solvingMode: plan.request.solvingMode,
        basis, canRun: plan.canRun, excludedJobs: plan.excludedJobs, warnings: plan.warnings, estimate: requestEstimate(plan),
      };
    },

    async run(input) {
      checkFields(input, ['mode', 'authorized', 'basis'], 'run');
      const solverMode = input.mode;
      requirePlanning(typeof solverMode === 'string' && Object.hasOwn(solvers, solverMode), 'Choose a supported solver mode.');
      if (GOOGLE_MODES.includes(solverMode) && !auth.configured) {
        throw new PlanningError('Configure a Google project and OAuth credentials first.', { status: 503, code: 'GOOGLE_NOT_CONFIGURED' });
      }
      requirePlanning(!Object.hasOwn(input, 'authorized') || typeof input.authorized === 'boolean', 'authorized must be a boolean.');
      if (solverMode === LIVE && input.authorized !== true) {
        throw new PlanningError('Confirm this Google solve with authorized: true.', { code: 'CONSENT_REQUIRED' });
      }
      const { state, basis } = schedule.snapshot();
      if (solverMode === LIVE || Object.hasOwn(input, 'basis')) requireCurrentBasis(input.basis, basis);
      requirePlanning(solvers[solverMode], 'Local Sandbox Preview Solver requires sandbox mode without Google credentials.');
      const plan = buildOptimization(state, { validateOnly: solverMode === VALIDATE });
      requirePlanning(plan.canRun, 'Resolve planning exclusions before running a preview.');

      let result;
      if (solverMode === SANDBOX_SOLVER) {
        result = solveSandbox(plan);
      } else {
        const data = await callGoogle(plan);
        try {
          if (solverMode === VALIDATE) {
            requirePlanning(isRecord(data) && (data.validationErrors === undefined || Array.isArray(data.validationErrors)),
              'Malformed Google validation output.');
            const validationErrors = (data.validationErrors ?? []).map(entry => {
              requirePlanning(isRecord(entry) && Number.isSafeInteger(entry.code ?? 0)
                && (entry.displayName === undefined || typeof entry.displayName === 'string'), 'Malformed Google validation error.');
              return { code: entry.code ?? 0, displayName: (entry.displayName ?? 'UNSPECIFIED').slice(0, 120) };
            });
            return { date: state.date, basis, solverMode, valid: validationErrors.length === 0, validationErrors };
          }
          result = parseOptimization(data, plan);
        } catch {
          throw providerError('Google returned data that failed route or validation checks.', 'GOOGLE_INVALID_RESPONSE');
        }
      }

      requireCurrentBasis(basis, schedule.snapshot().basis);
      const proposalId = randomUUID();
      const proposal = {
        proposalId, basis, date: state.date, solverMode, routes: result.routes,
        unassignedJobs: result.unassignedJobs, excludedJobs: plan.excludedJobs,
      };
      if (proposals.size >= 12) proposals.delete(proposals.keys().next().value);
      proposals.set(proposalId, { proposal, expires: Date.now() + 15 * 60_000 });
      return { proposal };
    },

    apply(input) {
      checkFields(input, ['proposalId', 'basis'], 'apply');
      requireCurrentBasis(input.basis, schedule.snapshot().basis);
      requirePlanning(typeof input.proposalId === 'string' && /^[0-9a-f-]{36}$/.test(input.proposalId), 'A valid proposalId is required.');
      const cached = proposals.get(input.proposalId);
      if (!cached || cached.expires < Date.now()) {
        throw new PlanningError('This preview is unavailable. Run a new preview.', { status: 404, code: 'PROPOSAL_NOT_FOUND' });
      }
      const state = schedule.apply(cached.proposal);
      proposals.clear();
      return state;
    },
  };
}
