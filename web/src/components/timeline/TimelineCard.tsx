/** Timeline card with the Day / Week switch. */
import type { Proposal, StateResponse } from '../../lib/types';
import type { Selection } from '../../hooks/useDispatchController';
import { DayTimeline } from './DayTimeline';
import { WeekTimeline } from './WeekTimeline';

export type TimelineView = 'day' | 'week';

interface Props {
  view: TimelineView;
  onView: (view: TimelineView) => void;
  state: StateResponse;
  preview: Proposal | null;
  selection: Selection;
  busy: boolean;
  colorOf: (id: string | null) => string;
  onSelect: (selection: Selection) => void;
  onPickDate: (date: string) => void;
}

export function TimelineCard({ view, onView, ...props }: Props) {
  return (
    <section aria-label="Timeline" className="rounded-lg border border-line bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-3 py-2.5">
        <h2 className="card-title">Timeline</h2>
        <div role="group" aria-label="Timeline view" className="ml-auto inline-flex overflow-hidden rounded-md border border-line">
          {([['day', 'Day'], ['week', 'Week']] as const).map(([item, label]) => (
            <button key={item} type="button" aria-pressed={view === item} onClick={() => onView(item)}
              className="cursor-pointer bg-white px-3.5 py-[5px] text-xs font-semibold text-muted aria-pressed:bg-ink aria-pressed:text-white">
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto pt-2 pr-7 pb-3 pl-3">
        {view === 'day' ? <DayTimeline {...props} /> : <WeekTimeline state={props.state} busy={props.busy} onPickDate={props.onPickDate} />}
      </div>
    </section>
  );
}
