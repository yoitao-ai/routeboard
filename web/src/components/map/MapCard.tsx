/** Route map card: driver legend, preview banner (Review / Apply / Discard), the SVG map, and the selection summary. */
import { solverLabel } from '../../lib/api';
import { formatDuration, formatKm, formatSeconds, summarizeRoute } from '../../lib/geometry';
import { entriesByJob, previewVisits, withinWindow } from '../../lib/planning';
import type { Proposal, StateResponse } from '../../lib/types';
import type { Selection } from '../../hooks/useDispatchController';
import { Facts, RouteFacts, Swatch } from '../ui';
import { RouteMapSvg } from './RouteMapSvg';

interface Props {
  state: StateResponse;
  preview: Proposal | null;
  selection: Selection;
  busy: boolean;
  colorOf: (id: string | null) => string;
  onSelect: (selection: Selection) => void;
  onEdit: (jobId: string) => void;
  onReview: () => void;
  onApply: () => void;
  onDiscard: () => void;
}

const keyItem = 'inline-flex items-center gap-[5px] rounded px-1 py-0.5 text-xs text-muted';

export function MapCard(props: Props) {
  const { state, preview, selection, busy, colorOf, onSelect } = props;
  const routed = new Set([...state.routes, ...(preview?.routes ?? [])].map(route => route.driverId));
  return (
    <section aria-label="Route map" className="rounded-lg border border-line bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-3 py-2.5">
        <h2 className="card-title">Route map</h2>
        <div className="flex min-w-0 flex-1 flex-wrap gap-x-2.5 gap-y-1">
          {state.drivers.filter(driver => routed.has(driver.id) || driver.onDuty).map(driver => {
            const active = selection.driverId === driver.id;
            return (
              <button key={driver.id} type="button" aria-pressed={active}
                className={`inline-flex cursor-pointer items-center gap-[5px] rounded px-1 py-0.5 text-xs ${active ? 'bg-ink text-white' : 'text-ink-2'}`}
                onClick={() => onSelect({ driverId: active ? null : driver.id, jobId: null })}>
                <Swatch color={colorOf(driver.id)} />{driver.name}
              </button>
            );
          })}
          <span className={keyItem}><span className="w-[18px] border-t-[3px] border-ink-2" />Applied</span>
          <span className={keyItem}><span className="w-[18px] border-t-[3px] border-dashed border-ink-2" />Preview</span>
          <span className={keyItem}><span className="size-2.5 rounded-sm bg-ink" />Depot</span>
          {state.setup.routingMode === 'multi-warehouse' ? <span className={keyItem}><span className="size-[9px] rotate-45 border-2 border-ink" />Warehouse</span> : null}
        </div>
      </div>
      {preview ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-[#f3d9a8] bg-preview-bg px-3 py-[7px] text-[13px] text-preview">
          <strong>Preview proposal</strong>
          <span className="flex-1">{solverLabel(preview.solverMode)} · {preview.routes.length} routes · not applied</span>
          <button type="button" className="btn btn-small" onClick={props.onReview}>Review</button>
          <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={props.onApply}>Apply</button>
          <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={props.onDiscard}>Discard</button>
        </div>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)_270px] max-xl:grid-cols-1">
        <RouteMapSvg state={state} preview={preview} selection={selection} colorOf={colorOf} onSelect={onSelect} />
        <div className="overflow-auto border-l border-line-soft p-3 max-xl:border-t max-xl:border-l-0">
          <RouteSummary {...props} />
        </div>
      </div>
    </section>
  );
}

function RouteSummary({ state, preview, selection, colorOf, onEdit }: Props) {
  const job = state.jobs.find(item => item.id === selection.jobId);
  const driver = state.drivers.find(item => item.id === selection.driverId);
  const nameOf = (id: string) => state.drivers.find(item => item.id === id)?.name ?? id;
  const block = 'grid gap-0.5 [&+&]:mt-3.5 [&+&]:border-t [&+&]:border-line-soft [&+&]:pt-3';
  const subhead = 'mt-3 text-xs font-semibold uppercase tracking-[0.05em] text-muted';

  if (!job && !driver) {
    const totals = state.routes.map(summarizeRoute);
    return (
      <section className={block}>
        <h3 className="text-[15px] font-semibold">Route summary</h3>
        <p className="text-muted">Select a stop, route, or driver to inspect it.</p>
        <Facts rows={[
          ['Applied routes', String(state.routes.length)],
          ['Distance', formatKm(totals.reduce((sum, item) => sum + item.distanceMeters, 0))],
          ['Driving', formatDuration(totals.reduce((sum, item) => sum + item.drivingSeconds, 0))],
        ]} />
      </section>
    );
  }

  const jobBlock = job ? (() => {
    const entry = entriesByJob(state).get(job.id);
    const visit = previewVisits(preview).get(job.id);
    const timing = (start: number, end: number | null) =>
      `${formatSeconds(start)}-${formatSeconds(end)} · ${withinWindow(job, start) ? 'within window' : 'outside window'}`;
    return (
      <section className={block}>
        <h3 className="text-[15px] font-semibold">{job.name}</h3>
        <p className="font-mono text-xs text-muted">{job.id} · window {job.windowStart}-{job.windowEnd} · {job.pallets} plt</p>
        <Facts rows={[
          ['Draft', entry?.driverId ? `${nameOf(entry.driverId)} · ${entry.startSeconds === null ? 'no time' : timing(entry.startSeconds, entry.endSeconds)}` : 'Unassigned'],
          ...(preview ? [['Preview', visit ? `${nameOf(visit.driverId)} · ${timing(visit.startSeconds, visit.endSeconds)}` : 'Not routed in preview'] as [string, string]] : []),
        ]} />
        <button type="button" className="btn btn-small mt-2.5 justify-self-start" onClick={() => onEdit(job.id)}>Edit / Pin &amp; Lock</button>
      </section>
    );
  })() : null;

  const driverBlock = driver ? (() => {
    const applied = state.routes.find(route => route.driverId === driver.id);
    const proposed = preview?.routes.find(route => route.driverId === driver.id);
    return (
      <section className={block}>
        <h3 className="flex items-center gap-2 text-[15px] font-semibold"><Swatch color={colorOf(driver.id)} />{driver.name}</h3>
        <p className="font-mono text-xs text-muted">
          {driver.vehicleClass} · {driver.capacityPallets} plt · {driver.shiftStart}-{driver.shiftEnd}{driver.onDuty ? '' : ' · off duty'}
        </p>
        <h4 className={subhead}>Applied route</h4>
        {applied ? <RouteFacts route={applied} /> : <p className="text-muted">No applied route.</p>}
        {preview ? (
          <>
            <h4 className={subhead}>Preview route</h4>
            {proposed ? <RouteFacts route={proposed} /> : <p className="text-muted">Not used in preview.</p>}
          </>
        ) : null}
      </section>
    );
  })() : null;

  return <>{jobBlock}{driverBlock}</>;
}
