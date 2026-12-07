/** The day's jobs with their effective (timeline) driver and time, protections, and an Edit / Pin & Lock entry. */
import { textOn } from '../../lib/colors';
import { formatClockPrecise, formatSeconds } from '../../lib/geometry';
import { entriesByJob, jobsForDay } from '../../lib/planning';
import type { StateResponse, TimelineEntry } from '../../lib/types';
import type { Selection } from '../../hooks/useDispatchController';
import { Icon } from '../ui';

interface Props {
  state: StateResponse;
  selection: Selection;
  colorOf: (id: string | null) => string;
  onSelect: (selection: Selection) => void;
  onEdit: (jobId: string) => void;
}

function entryText(entry: TimelineEntry | undefined, driverName: string) {
  if (!entry || entry.source === 'unassigned') return 'Unassigned';
  if (entry.startSeconds === null) return `${driverName} · manual, no time`;
  return `${driverName} · ${formatSeconds(entry.startSeconds)}-${formatSeconds(entry.endSeconds)}`;
}

export function StopsPanel({ state, selection, colorOf, onSelect, onEdit }: Props) {
  const entries = entriesByJob(state);
  const drivers = new Map(state.drivers.map(driver => [driver.id, driver.name]));
  const warehouses = new Map(state.warehouses.map(item => [item.id, item.name]));
  const multi = state.setup.routingMode === 'multi-warehouse';
  const jobs = jobsForDay(state);
  if (!jobs.length) return <p className="px-1 py-6 text-muted">No jobs on {state.date}. Pick another day in the week view.</p>;
  return (
    <ol className="m-0 grid list-none gap-1.5 p-0">
      {jobs.map((job, index) => {
        const entry = entries.get(job.id);
        const driverId = entry?.driverId ?? null;
        const color = colorOf(driverId);
        const selected = selection.jobId === job.id;
        return (
          <li key={job.id} className={`flex items-center gap-1.5 rounded-md border pr-2 ${selected ? 'border-ink shadow-[inset_3px_0_0_var(--color-ink)]' : 'border-line-soft'}`}>
            <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 py-2 pr-1 pl-2.5 text-left"
              aria-pressed={selected} onClick={() => onSelect({ driverId, jobId: job.id })}>
              <span className={`grid size-6 flex-none place-items-center rounded-full font-mono text-[11px] font-bold ${driverId ? '' : 'border-2 border-ink bg-white text-ink'}`}
                style={driverId ? { background: color, color: textOn(color) } : undefined}>
                {index + 1}
              </span>
              <span className="flex min-w-0 flex-col gap-px">
                <span className="flex items-baseline gap-2 font-semibold">
                  {job.name}<span className="font-mono text-[11px] font-normal text-muted">{job.id}</span>
                </span>
                <span className="font-mono text-xs text-ink-2">
                  {job.windowStart}-{job.windowEnd} · {job.pallets} plt · {job.minVehicleClass}
                  {multi ? ` · ${(job.warehouseId && warehouses.get(job.warehouseId)) || 'No warehouse'}` : ''}
                </span>
                <span className={`text-xs ${driverId ? 'text-ink-2' : 'text-danger'}`}>
                  {entryText(entry, (driverId && drivers.get(driverId)) || driverId || '')}
                </span>
              </span>
            </button>
            <span className="flex items-center gap-1 text-ink-2">
              {job.driverPinned ? <Icon name="pin" title="Driver pinned" /> : null}
              {job.lockedStartSeconds !== null ? <Icon name="lock" title={`Start locked at ${formatClockPrecise(job.lockedStartSeconds)}`} /> : null}
              {job.lockedSequence !== null ? <Icon name="seq" title={`Sequence ${job.lockedSequence}`} /> : null}
              <button type="button" className="btn btn-small" aria-label={`Edit ${job.name}`} onClick={() => onEdit(job.id)}>Edit</button>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
