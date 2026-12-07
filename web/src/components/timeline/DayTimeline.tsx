/**
 * Day swimlanes per driver: applied entries from timeline.day plus a separate preview layer.
 * Times are planning-day offsets formatted directly, never converted through the browser clock.
 */
import { textOn } from '../../lib/colors';
import { formatClockPrecise, formatSeconds, parseClock } from '../../lib/geometry';
import { dayRange, jobsForDay, withinWindow } from '../../lib/planning';
import type { Job, Proposal, StateResponse } from '../../lib/types';
import type { Selection } from '../../hooks/useDispatchController';
import { Icon, Swatch } from '../ui';

const HOUR = 3600;

interface Props {
  state: StateResponse;
  preview: Proposal | null;
  selection: Selection;
  colorOf: (id: string | null) => string;
  onSelect: (selection: Selection) => void;
}

export function DayTimeline({ state, preview, selection, colorOf, onSelect }: Props) {
  const { start, end } = dayRange(state, preview);
  const pct = (seconds: number) => `${((seconds - start) / (end - start)) * 100}%`;
  const span = (from: number, to: number) => ({ left: pct(from), width: `${Math.max(0.4, ((to - from) / (end - start)) * 100)}%` });
  const jobs = new Map(jobsForDay(state).map(job => [job.id, job]));
  const nameOf = (id: string) => jobs.get(id)?.name ?? id;
  const entries = state.timeline.day.entries;
  const hours: number[] = [];
  for (let t = start; t <= end; t += HOUR) hours.push(t);
  const columns = 'grid grid-cols-[210px_minmax(560px,1fr)]';

  const block = (job: Job, from: number, to: number, driverId: string, layer: 'applied' | 'preview', kind: 'delivery' | 'pickup' = 'delivery') => {
    const late = kind === 'delivery' && !withinWindow(job, from);
    const color = colorOf(driverId);
    const label = kind === 'pickup' ? `Pickup · ${job.name}` : job.name;
    const details = [
      `${label} (${job.id})`, `${formatSeconds(from)}-${formatSeconds(to)}`,
      kind === 'delivery' ? `Window ${job.windowStart}-${job.windowEnd} · ${late ? 'outside window' : 'within window'}` : null,
      layer === 'preview' ? 'Preview proposal (not applied)' : null,
    ].filter(Boolean).join('\n');
    const look = layer === 'applied'
      ? { background: color, color: textOn(color) }
      : { background: kind === 'pickup' ? 'repeating-linear-gradient(135deg,#fff 0 3px,#fff6e5 3px 6px)' : '#FFF6E5', color: '#14202E', border: `1.5px dashed ${color}` };
    return (
      <button key={`${layer}:${kind}:${job.id}`} type="button" title={details} aria-label={details.replaceAll('\n', ', ')}
        data-layer={layer} aria-pressed={selection.jobId === job.id}
        className={`absolute top-0 flex h-full min-w-1.5 cursor-pointer items-center gap-[3px] overflow-hidden whitespace-nowrap rounded-[3px] px-1 text-left text-[11px] font-semibold
          ${kind === 'pickup' ? 'justify-center px-0 font-mono' : ''} ${late ? 'ring-2 ring-danger' : ''} ${selection.jobId === job.id ? 'z-[2] shadow-[0_0_0_2px_#14202e,0_0_0_4px_#fff]' : ''}`}
        style={{ ...span(from, to), ...look }}
        onClick={() => onSelect({ driverId, jobId: job.id })}>
        {kind === 'pickup' ? 'P' : <span className="truncate">{job.name}</span>}
        {layer === 'applied' && job.driverPinned ? <Icon name="pin" title="Driver pinned" className="size-[11px]" /> : null}
        {layer === 'applied' && job.lockedStartSeconds !== null ? <Icon name="lock" title={`Start locked at ${formatClockPrecise(job.lockedStartSeconds)}`} className="size-[11px]" /> : null}
        {layer === 'applied' && job.lockedSequence !== null ? <Icon name="seq" title={`Sequence locked at ${job.lockedSequence}`} className="size-[11px]" /> : null}
      </button>
    );
  };

  const selectedJob = selection.jobId ? jobs.get(selection.jobId) : undefined;
  const unassigned = entries.filter(entry => entry.source === 'unassigned');

  return (
    <div>
      <div className={columns} aria-hidden="true">
        <div className="self-end pb-0.5 text-[11px] text-muted">{preview ? <span className="text-preview">Applied / Preview</span> : 'Applied'}</div>
        <div className="relative h-5">
          {hours.map(t => <span key={t} className="absolute top-0.5 -translate-x-1/2 font-mono text-[11px] text-muted" style={{ left: pct(t) }}>{formatSeconds(t)}</span>)}
        </div>
      </div>
      <div role="table" aria-label="Day timeline by driver" className="border-t border-line">
        {state.drivers.map(driver => {
          const color = colorOf(driver.id);
          const timed = entries.filter(entry => entry.driverId === driver.id && entry.startSeconds !== null);
          const untimed = entries.filter(entry => entry.driverId === driver.id && entry.startSeconds === null);
          const appliedRoute = state.routes.find(route => route.driverId === driver.id);
          const previewRoute = preview?.routes.find(route => route.driverId === driver.id);
          const shiftStart = parseClock(driver.shiftStart);
          const shiftEnd = parseClock(driver.shiftEnd);
          const windowStart = selectedJob ? parseClock(selectedJob.windowStart) : null;
          const windowEnd = selectedJob ? parseClock(selectedJob.windowEnd) : null;
          return (
            <div key={driver.id} role="row"
              className={`${columns} min-h-11 border-b border-line-soft ${selection.driverId === driver.id ? 'bg-[#f5f8fb]' : ''} ${driver.onDuty ? '' : 'bg-[repeating-linear-gradient(135deg,transparent_0_6px,#f6f7f9_6px_12px)]'}`}>
              <div role="rowheader" className="flex">
              <button type="button" className="flex flex-1 cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 pr-2 text-left"
                onClick={() => onSelect({ driverId: driver.id, jobId: null })}>
                <Swatch color={color} />
                <span className="font-semibold">{driver.name}</span>
                <span className="font-mono text-[11px] text-muted">{driver.onDuty ? `${driver.shiftStart}-${driver.shiftEnd}` : 'Off duty'}</span>
                {untimed.length ? (
                  <span className="flex w-full flex-wrap gap-[3px]">
                    {untimed.map(entry => <span key={entry.jobId} className="chip border-[#dccbef] bg-[#f5f0fb]" title="Manual assignment, no time yet">{nameOf(entry.jobId)}</span>)}
                  </span>
                ) : null}
              </button>
              </div>
              <div role="cell" className="relative border-l border-line py-[5px]"
                style={{ backgroundImage: 'linear-gradient(to right, #e8ecf1 1px, transparent 1px)', backgroundSize: `${100 / ((end - start) / HOUR)}% 100%` }}>
                {driver.onDuty && shiftStart !== null && shiftEnd !== null ? (
                  <div className="absolute inset-y-0 border-x border-dashed border-[#c3cbd6] bg-ink/[0.035]" style={span(shiftStart, shiftEnd)} />
                ) : null}
                {selection.driverId === driver.id && windowStart !== null && windowEnd !== null ? (
                  <div className="absolute inset-y-0 border-x-2 border-focus/60 bg-focus/10" style={span(windowStart, windowEnd)} title={`Window ${selectedJob?.windowStart}-${selectedJob?.windowEnd}`} />
                ) : null}
                <div className="relative my-0.5 h-[22px]">
                  {appliedRoute ? <div className="absolute top-1/2 h-0.5 opacity-35" style={{ ...span(appliedRoute.startSeconds, appliedRoute.endSeconds), background: color }} /> : null}
                  {timed.map(entry => {
                    const job = jobs.get(entry.jobId);
                    return job && entry.startSeconds !== null ? block(job, entry.startSeconds, entry.endSeconds ?? entry.startSeconds, driver.id, 'applied') : null;
                  })}
                </div>
                {preview ? (
                  <div className="relative my-0.5 h-5">
                    {previewRoute ? <div className="absolute top-1/2 h-0 border-t-2 border-dashed opacity-80" style={{ ...span(previewRoute.startSeconds, previewRoute.endSeconds), borderColor: color }} /> : null}
                    {(previewRoute?.visits ?? []).map(visit => {
                      const job = jobs.get(visit.jobId);
                      return job ? block(job, visit.startSeconds, visit.endSeconds, driver.id, 'preview', visit.kind) : null;
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pt-2.5">
        <span className="mr-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-danger">Unassigned ({unassigned.length})</span>
        {unassigned.length ? unassigned.map(entry => (
          <button key={entry.jobId} type="button" aria-pressed={selection.jobId === entry.jobId}
            className={`chip cursor-pointer ${selection.jobId === entry.jobId ? 'border-ink bg-ink text-white' : ''}`}
            onClick={() => onSelect({ driverId: null, jobId: entry.jobId })}>
            {nameOf(entry.jobId)}
          </button>
        )) : <span className="text-muted">Every stop has a driver.</span>}
      </div>
    </div>
  );
}
