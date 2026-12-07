/** Monday-first week grid from timeline.week. Picking a day PATCHes the date; disabled while a request is in flight. */
import { formatSeconds } from '../../lib/geometry';
import { weekdayOf } from '../../lib/planning';
import type { StateResponse } from '../../lib/types';

interface Props {
  state: StateResponse;
  busy: boolean;
  onPickDate: (date: string) => void;
}

export function WeekTimeline({ state, busy, onPickDate }: Props) {
  const names = new Map(state.jobs.map(job => [job.id, job.name]));
  return (
    <div className="grid grid-cols-[repeat(7,minmax(120px,1fr))] gap-1.5">
      {state.timeline.week.map(day => {
        const count = (source: string) => day.entries.filter(entry => entry.source === source).length;
        const active = day.date === state.date;
        return (
          <button key={day.date} type="button" aria-pressed={active} disabled={busy && !active}
            aria-label={`${weekdayOf(day.date)} ${day.date}, ${day.entries.length} stops`}
            onClick={() => { if (!active && !busy) onPickDate(day.date); }}
            className={`flex min-h-[150px] cursor-pointer flex-col items-start gap-1.5 rounded-md border bg-white p-2.5 text-left hover:border-[#b7c0cc] disabled:cursor-progress disabled:opacity-60
              ${active ? 'cursor-default border-ink shadow-[inset_0_3px_0_var(--color-ink)]' : 'border-line'}`}>
            <span className="flex w-full justify-between"><strong>{weekdayOf(day.date)}</strong><span className="font-mono">{day.date.slice(5)}</span></span>
            <span className="font-mono text-lg font-semibold">{day.entries.length} stops</span>
            {day.entries.length ? (
              <span className="flex flex-wrap gap-[3px]">
                <span className="chip border-[#c6deee] bg-[#eef6fb]">{count('route')} routed</span>
                <span className="chip border-[#dccbef] bg-[#f5f0fb]">{count('manual')} manual</span>
                <span className="chip">{count('unassigned')} open</span>
              </span>
            ) : <span className="text-muted">No jobs</span>}
            <span className="flex w-full flex-col gap-0.5 text-xs">
              {day.entries.slice(0, 5).map(entry => (
                <span key={entry.jobId} className="truncate">
                  <span className="font-mono">{entry.startSeconds === null ? (entry.source === 'manual' ? 'Manual' : 'Open ') : formatSeconds(entry.startSeconds)}</span>{' '}
                  {names.get(entry.jobId) ?? entry.jobId}
                </span>
              ))}
            </span>
            {day.entries.length > 5 ? <span className="text-muted">+{day.entries.length - 5} more</span> : null}
          </button>
        );
      })}
    </div>
  );
}
