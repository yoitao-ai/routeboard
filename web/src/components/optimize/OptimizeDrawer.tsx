/**
 * Prepare -> Run -> Preview & Apply drawer. Run stays disabled when canRun is false, while a request is in
 * flight, and for Google Live until the dispatcher ticks the explicit consent.
 */
import { useEffect, useRef } from 'react';
import { describeExclusions, reasonLabel, solverLabel } from '../../lib/api';
import { formatSeconds } from '../../lib/geometry';
import type { ExcludedJob, SolverMode } from '../../lib/types';
import type { DispatchController, DispatchUi } from '../../hooks/useDispatchController';
import { Facts, RouteFacts, Swatch } from '../ui';

const SOLVERS: Array<{ mode: SolverMode; title: string; text: string }> = [
  { mode: 'sandbox-heuristic', title: 'Local Sandbox Preview Solver', text: 'Deterministic heuristic with straight-line travel, run on this server. Zero external calls and no charges.' },
  { mode: 'google-validate', title: 'Google Validate Only', text: 'Asks Google to check the request data. Produces no routes.' },
  { mode: 'google-live', title: 'Google Live Optimization', text: 'Solves on Google Route Optimization with road travel times in your Google Cloud project.' },
];

interface Props {
  ui: DispatchUi & { state: NonNullable<DispatchUi['state']>; health: NonNullable<DispatchUi['health']> };
  controller: DispatchController;
  colorOf: (id: string | null) => string;
}

const section = 'grid gap-2 rounded-lg border border-line p-3';
const heading = 'text-[15px] font-semibold';
const subhead = 'mt-1 text-xs font-semibold uppercase tracking-[0.05em] text-muted';

export function OptimizeDrawer({ ui, controller, colorOf }: Props) {
  const { state, health, prepared, preview, validation, flow, busy } = ui;
  const drawer = useRef<HTMLElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const focusLost = () => !document.activeElement || document.activeElement === document.body;

  useEffect(() => { drawer.current?.focus(); }, []);
  // The Run button is replaced by the preview; keep the keyboard on the next step.
  useEffect(() => { if (preview && focusLost()) applyButton.current?.focus(); }, [preview]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) controller.closeOptimize();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [controller]);

  const disabledReason = (mode: SolverMode) => {
    if (health.solvers[mode]) return null;
    if (mode === 'sandbox-heuristic') return 'The local preview solver is available in sandbox mode only.';
    return 'Not configured: Google solvers require server-side credentials (see docs/GOOGLE-SETUP.md).';
  };
  const step = preview ? 3 : prepared ? 2 : 1;
  const jobName = (id: string) => state.jobs.find(job => job.id === id)?.name ?? id;

  const exclusionList = (excluded: ExcludedJob[]) => (
    <ul className="m-0 grid list-none gap-1 p-0 text-[13px]">
      {describeExclusions(excluded, state.jobs).map(item => (
        <li key={item.jobId} className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 ${item.required ? 'border-[#f1c4bf] bg-danger-bg' : 'border-line-soft bg-slate-50'}`}>
          <strong>{item.name}</strong><span className="font-mono text-muted">{item.jobId}</span>
          {item.required ? <span className="chip border-[#f1c4bf] bg-danger-bg text-danger">Blocks run: pinned or locked</span> : null}
          <span className="w-full text-xs text-ink-2">{item.reasons.join('; ')}</span>
        </li>
      ))}
    </ul>
  );

  const runDisabled = !!busy || !prepared?.canRun || !flow.mode || !!disabledReason(flow.mode) || (flow.mode === 'google-live' && !flow.consent);

  return (
    <aside ref={drawer} role="dialog" aria-modal="false" aria-labelledby="optimize-title" tabIndex={-1}
      className="fixed inset-y-0 right-0 z-30 flex w-[min(560px,100vw)] flex-col border-l border-line bg-white shadow-[-16px_0_40px_rgba(20,32,46,0.16)] outline-none">
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-3">
        <h2 id="optimize-title" className="card-title">Optimize routes</h2>
        <button type="button" className="btn btn-ghost px-2 text-lg" aria-label="Close" onClick={controller.closeOptimize}>×</button>
      </div>
      <div className="grid content-start gap-3 overflow-auto px-4 pt-3 pb-6">
        <ol className="m-0 flex list-none gap-1.5 p-0">
          {['Prepare', 'Run', 'Preview & Apply'].map((label, index) => (
            <li key={label} aria-current={index + 1 === step ? 'step' : undefined}
              className={`flex flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold ${index + 1 === step ? 'bg-ink text-white' : 'bg-canvas text-muted'}`}>
              <span className={`grid size-[18px] place-items-center rounded-full border font-mono text-[11px] ${index + 1 < step ? 'border-ok bg-ok text-white' : 'border-line bg-white text-ink'}`}>{index + 1}</span>
              {label}
            </li>
          ))}
        </ol>

        {flow.notice ? (
          <div role={flow.notice.ok ? 'status' : 'alert'} className={`callout ${flow.notice.ok ? 'callout-ok' : 'callout-danger'}`}>
            <code className="rounded bg-black/5 px-1.5 py-px text-[11px] font-bold">{flow.notice.code}</code> {flow.notice.message}
            {flow.needsReload ? (
              <div className="mt-2 flex justify-end">
                <button type="button" className="btn btn-small" disabled={!!busy} onClick={controller.retryReload}>
                  {busy === 'reload' ? 'Reloading...' : 'Retry reload'}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <section className={section}>
          <h3 className={heading}>1. Prepare</h3>
          <p className="text-muted">Builds the optimization model for {state.date} locally. Zero external calls.</p>
          {prepared ? (
            <>
              <Facts className="grid-cols-2 gap-x-4 max-md:grid-cols-1" rows={[
                ['Shipments', String(prepared.estimate.shipmentCount)], ['Vehicles', String(prepared.estimate.vehicleCount)],
                ['Tier', prepared.estimate.tier ?? 'n/a'], ['Routing', prepared.routingMode],
              ]} />
              <p className="hint">{prepared.estimate.tierNote} Google run would make {prepared.estimate.estimatedApiCalls} API call(s).</p>
              {prepared.warnings.length ? <ul className="m-0 pl-[18px] text-[13px] text-preview">{prepared.warnings.map(text => <li key={text}>{text}</li>)}</ul> : null}
              {prepared.excludedJobs.length ? <><h4 className={subhead}>Excluded jobs ({prepared.excludedJobs.length})</h4>{exclusionList(prepared.excludedJobs)}</> : null}
              {prepared.canRun ? null : (
                <p className="callout callout-danger">Run is disabled: no eligible deliveries, or a pinned or locked job is excluded. Fix the fleet or locks, then prepare again.</p>
              )}
            </>
          ) : null}
          {flow.needsReload ? <p className="hint">Prepare is available again once the latest planning state is reloaded.</p> : null}
          <button type="button" className="btn justify-self-start" disabled={!!busy || flow.needsReload} onClick={controller.prepare}>
            {busy === 'prepare' ? 'Preparing...' : prepared ? 'Prepare again' : 'Prepare'}
          </button>
        </section>

        {prepared && !preview ? (
          <section className={section}>
            <h3 className={heading}>2. Run</h3>
            <div role="radiogroup" aria-label="Solver" className="grid gap-1.5">
              {SOLVERS.map(item => {
                const reason = disabledReason(item.mode);
                const checked = flow.mode === item.mode;
                return (
                  <label key={item.mode} className={`flex items-start gap-2.5 rounded-md border p-2.5 ${checked ? 'border-ink shadow-[inset_3px_0_0_var(--color-ink)]' : 'border-line'} ${reason ? 'cursor-not-allowed bg-slate-50' : 'cursor-pointer'}`}>
                    <input type="radio" name="solver" value={item.mode} className="mt-0.5" checked={checked} disabled={!!reason || !!busy}
                      onChange={() => controller.setSolverMode(item.mode)} />
                    <span className="flex flex-col gap-0.5 text-[13px]">
                      <strong className={reason ? 'text-muted' : ''}>{item.title}</strong>
                      <span className="text-muted">{item.text}</span>
                      {reason ? <span className="text-xs text-preview">{reason}</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>
            {flow.mode === 'google-live' ? (
              <label className="flex items-start gap-2 rounded-md border border-[#f3d9a8] bg-preview-bg p-2.5 text-[13px] text-preview">
                <input type="checkbox" className="mt-0.5" checked={flow.consent} disabled={!!busy} onChange={event => controller.setConsent(event.target.checked)} />
                <span>
                  I confirm that stop locations, delivery windows, pallet loads, and vehicle constraints for {prepared.estimate.shipmentCount} shipments
                  and {prepared.estimate.vehicleCount} vehicles will be sent to Google Route Optimization, and that this request may be billed to the configured Google Cloud project.
                </span>
              </label>
            ) : null}
            {validation ? (
              <div className={`callout ${validation.valid ? 'callout-ok' : 'callout-danger'}`}>
                <strong>{validation.valid ? 'Google accepted the request data.' : 'Google reported validation errors.'}</strong>
                {validation.validationErrors.length ? (
                  <ul className="my-1 pl-[18px]">{validation.validationErrors.map(item => <li key={`${item.code}:${item.displayName}`}>{item.displayName} (code {item.code})</li>)}</ul>
                ) : null}
                <p className="hint">Validation produces no routes. Run a solve to preview routes.</p>
              </div>
            ) : null}
            <button type="button" className="btn btn-primary justify-self-start" disabled={runDisabled} onClick={controller.run}>
              {busy === 'run' ? 'Running...' : flow.mode === 'google-validate' ? 'Validate with Google' : flow.mode === 'google-live' ? 'Run Google Live Optimization' : 'Run Local Preview'}
            </button>
          </section>
        ) : null}

        {preview ? (
          <section className={section}>
            <h3 className={heading}>3. Preview &amp; Apply</h3>
            <p>
              <span className={`chip ${preview.solverMode === 'sandbox-heuristic' ? 'border-[#b7dcc8] bg-[#e9f5ef] text-ok' : 'border-[#b4d0e6] bg-[#e8f1f8] text-[#075985]'}`}>
                {solverLabel(preview.solverMode)}
              </span>{' '}
              {preview.routes.length} routes for {preview.date}. Shown dashed on the map and in the Preview timeline layer.
            </p>
            <div className="grid gap-2">
              {preview.routes.map(route => {
                let sequence = 0;
                return (
                  <article key={route.driverId} className="rounded-md border border-l-4 border-line px-2.5 py-2" style={{ borderLeftColor: colorOf(route.driverId) }}>
                    <h4 className="flex items-center gap-1.5 text-[13px] font-semibold">
                      <Swatch color={colorOf(route.driverId)} />{state.drivers.find(driver => driver.id === route.driverId)?.name ?? route.driverId}
                    </h4>
                    <RouteFacts route={route} />
                    <ol className="mt-2 grid list-none gap-0.5 p-0 text-xs">
                      {route.visits.map(visit => (
                        <li key={`${visit.kind}:${visit.jobId}`} className={`grid grid-cols-[22px_46px_1fr] gap-1.5 ${visit.kind === 'pickup' ? 'text-muted' : ''}`}>
                          <span className="font-mono">{visit.kind === 'delivery' ? String(++sequence) : 'P'}</span>
                          <span className="font-mono">{formatSeconds(visit.startSeconds)}</span>
                          <span>{visit.kind === 'pickup' ? 'Pickup for ' : ''}{jobName(visit.jobId)}</span>
                        </li>
                      ))}
                    </ol>
                  </article>
                );
              })}
            </div>
            {preview.unassignedJobs.length ? (
              <>
                <h4 className={subhead}>Unassigned ({preview.unassignedJobs.length})</h4>
                <ul className="m-0 grid list-none gap-1 p-0 text-[13px]">
                  {preview.unassignedJobs.map(item => (
                    <li key={item.jobId} className="flex flex-wrap gap-2 rounded-md border border-line-soft bg-slate-50 px-2 py-1.5">
                      <strong>{jobName(item.jobId)}</strong><span className="w-full text-xs text-ink-2">{reasonLabel(item.reason)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {preview.excludedJobs.length ? <><h4 className={subhead}>Excluded ({preview.excludedJobs.length})</h4>{exclusionList(preview.excludedJobs)}</> : null}
            <p className="hint">Applying replaces the local draft routes for {preview.date}. Nothing is sent to Google or the ERP.</p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" className="btn" disabled={!!busy} onClick={controller.discardPreview}>Discard Preview</button>
              <button ref={applyButton} type="button" className="btn btn-primary" disabled={!!busy} onClick={controller.apply}>
                {busy === 'apply' ? 'Applying...' : 'Apply to Local Draft'}
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </aside>
  );
}
