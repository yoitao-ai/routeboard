/**
 * Dispatch console controller. The server response is the only source of planning data; a preview proposal
 * is kept separately and never merged into the draft until the dispatcher applies it.
 *
 * Every request (PATCH, Reset, Prepare, Run, Apply, Reload) goes through one exclusive lock held in a
 * synchronous store, so a second click in the same tick is rejected and a late response can never
 * overwrite newer state. Prepare, Run, and validation results are accepted only when their basis matches
 * the state on screen.
 */
import { useEffect, useState } from 'react';
import { ApiError, createApi, matchesBasis, type Api } from '../lib/api';
import { jobsForDay } from '../lib/planning';
import type {
  HealthResponse, PrepareResponse, Proposal, RunRequest, SetupPatch, SolverMode, StateResponse, ValidationResponse,
} from '../lib/types';

export type Busy = 'save' | 'prepare' | 'run' | 'apply' | 'reload';
export interface Selection { driverId: string | null; jobId: string | null }
export interface Notice { id: number; kind: 'success' | 'error'; message: string; code: string | null }
export interface FlowNotice { code: string; message: string; retry?: boolean; ok?: boolean }

export interface DispatchUi {
  health: HealthResponse | null;
  state: StateResponse | null;
  loadError: { code: string; message: string } | null;
  preview: Proposal | null;
  prepared: PrepareResponse | null;
  validation: ValidationResponse | null;
  selection: Selection;
  /** The one request in flight, or null. */
  busy: Busy | null;
  notice: Notice | null;
  flow: { open: boolean; mode: SolverMode | null; consent: boolean; notice: FlowNotice | null };
}

const NO_SELECTION: Selection = { driverId: null, jobId: null };
export const SOLVER_ORDER: SolverMode[] = ['sandbox-heuristic', 'google-validate', 'google-live'];

const INITIAL: DispatchUi = {
  health: null, state: null, loadError: null, preview: null, prepared: null, validation: null,
  selection: NO_SELECTION, busy: null, notice: null,
  flow: { open: false, mode: null, consent: false, notice: null },
};

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'ERROR');
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createDispatchController(api: Api, publish: (ui: DispatchUi) => void) {
  let current = INITIAL;
  let noticeSeq = 0;
  let loaded = false;
  const get = () => current;
  const set = (change: Partial<DispatchUi>) => {
    current = { ...current, ...change };
    publish(current);
  };
  const setFlow = (change: Partial<DispatchUi['flow']>) => set({ flow: { ...current.flow, ...change } });
  const basis = () => current.state?.basis;

  const notify = (kind: Notice['kind'], message: string, code: string | null = null) =>
    set({ notice: { id: ++noticeSeq, kind, message, code } });
  const notifyError = (error: unknown) => notify('error', messageOf(error), codeOf(error));

  /** Replaces server state; a preview or prepare built for another basis is dropped. */
  function acceptState(next: StateResponse) {
    const { preview, prepared, selection } = current;
    const dayJobs = new Set(jobsForDay(next).map(job => job.id));
    set({
      state: next,
      preview: preview && preview.basis !== next.basis ? null : preview,
      prepared: prepared && prepared.basis !== next.basis ? null : prepared,
      validation: null,
      selection: selection.jobId && !dayJobs.has(selection.jobId) ? NO_SELECTION : selection,
    });
  }

  /** The single request lock. Resolves null (and says so) when another request is still running. */
  async function exclusive<T>(name: Busy, action: () => Promise<T>): Promise<T | null> {
    if (current.busy) {
      notify('error', 'Another request is still running. Try again when it finishes.', 'BUSY');
      return null;
    }
    set({ busy: name });
    try {
      return await action();
    } finally {
      set({ busy: null });
    }
  }

  /** Resolves true when saved, false when the server rejected it (last good state stays), null when locked out. */
  const mutate = (action: () => Promise<StateResponse>, success?: string) => exclusive('save', async () => {
    try {
      acceptState(await action());
      if (success) notify('success', success);
      return true;
    } catch (error) {
      notifyError(error);
      return false;
    }
  });

  const save = (patch: SetupPatch, success?: string) => mutate(() => api.patch(patch), success);

  // ---------- optimize flow: prepare -> run -> preview -> apply ----------

  const flowStep = (name: Busy, action: () => Promise<void>) => exclusive(name, async () => {
    setFlow({ notice: null });
    try {
      await action();
    } catch (error) {
      await recover(error);
    }
  });

  function discardStale() {
    set({ prepared: null, validation: null });
    setFlow({ notice: { code: 'STALE_RESPONSE', message: 'Planning changed while this request was running, so its result was discarded. Prepare again.' } });
  }

  /** Reloads planning state; on failure leaves a retry notice in the drawer. Resolves true on success. */
  async function reloadState(cause?: string) {
    try {
      acceptState(await api.state());
      return true;
    } catch (error) {
      setFlow({ notice: { code: codeOf(error), retry: true,
        message: `${cause ? `${cause} ` : ''}Reloading the latest planning state failed: ${messageOf(error)} Retry the reload before preparing again.` } });
      return false;
    }
  }

  async function recover(error: unknown) {
    const code = codeOf(error);
    const message = messageOf(error);
    setFlow({ notice: { code, message } });
    if (code === 'STALE_PROPOSAL') {
      set({ preview: null, prepared: null });
      // Claim the reload only after GET /api/state actually succeeded.
      if (await reloadState(message)) {
        setFlow({ notice: { code, message: `${message} The latest planning state was reloaded; prepare again to build a new preview.` } });
      }
    } else if (code === 'PROPOSAL_NOT_FOUND') {
      set({ preview: null });
      setFlow({ notice: { code, message: `${message} The preview expired or was removed; run a fresh preview.` } });
    }
  }

  const prepare = () => flowStep('prepare', async () => {
    set({ preview: null, validation: null });
    const prepared = await api.prepare();
    if (!matchesBasis(prepared, basis() ?? '')) return discardStale();
    set({ prepared });
    setFlow({ consent: false });
  });

  const run = () => flowStep('run', async () => {
    const { prepared, flow } = current;
    if (!prepared || !flow.mode) return;
    if (flow.mode === 'google-live' && !flow.consent) return; // Never send authorized: true without the tick.
    const request: RunRequest = flow.mode === 'google-live'
      ? { mode: 'google-live', basis: prepared.basis, authorized: true }
      : { mode: flow.mode, basis: prepared.basis };
    const result = await api.run(request);
    if (!matchesBasis(result, basis() ?? '')) return discardStale();
    if ('proposal' in result) set({ preview: result.proposal, validation: null, selection: NO_SELECTION });
    else set({ validation: result });
    setFlow({ consent: false });
  });

  async function apply() {
    const { preview } = current;
    if (!preview || current.busy) return;
    await flowStep('apply', async () => {
      const next = await api.apply(preview);
      set({ preview: null, prepared: null });
      acceptState(next);
      setFlow({ open: false });
      notify('success', `Preview applied to the local draft for ${next.date}. Nothing was sent to Google or the ERP.`);
    });
    if (current.flow.notice) setFlow({ open: true });
  }

  const retryReload = () => flowStep('reload', async () => {
    if (await reloadState()) setFlow({ notice: { code: 'RELOADED', ok: true, message: 'The latest planning state was reloaded; prepare again to build a new preview.' } });
  });

  return {
    get,
    async load() {
      if (loaded) return;
      loaded = true;
      try {
        const [health, state] = await Promise.all([api.health(), api.state()]);
        set({ health });
        acceptState(state);
      } catch (error) {
        set({ loadError: { code: codeOf(error), message: messageOf(error) } });
      }
    },
    select: (selection: Partial<Selection>) => set({ selection: { driverId: selection.driverId ?? null, jobId: selection.jobId ?? null } }),
    save,
    setDate: (date: string) => save({ date }, `Planning date set to ${date}.`),
    setRoutingMode: (routingMode: StateResponse['setup']['routingMode']) =>
      save({ setup: { routingMode } }, 'Routing mode updated. Applied routes were cleared.'),
    reset: () => mutate(async () => {
      const next = await api.reset();
      set({ preview: null, prepared: null, validation: null });
      setFlow({ open: false, notice: null });
      return next;
    }, 'Sandbox reset to the original data.'),
    openOptimize() {
      const { health, preview, prepared, busy, flow } = current;
      setFlow({ open: true, mode: flow.mode ?? SOLVER_ORDER.find(mode => health?.solvers[mode]) ?? null });
      if (!preview && !prepared && !busy) void prepare();
    },
    closeOptimize: () => setFlow({ open: false }),
    setSolverMode: (mode: SolverMode) => setFlow({ mode, consent: false }),
    setConsent: (consent: boolean) => setFlow({ consent }),
    prepare,
    run,
    apply,
    discardPreview() {
      if (current.busy) return;
      set({ preview: null, validation: null });
    },
    retryReload,
    dismissNotice: () => set({ notice: null }),
  };
}

export type DispatchController = ReturnType<typeof createDispatchController>;

export function useDispatchController(api?: Api) {
  const [ui, setUi] = useState<DispatchUi>(INITIAL);
  const [controller] = useState(() => createDispatchController(api ?? createApi(), setUi));
  useEffect(() => { void controller.load(); }, [controller]);
  return { ui, controller };
}
