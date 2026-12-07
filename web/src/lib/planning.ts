/** Read-only views over StateResponse used by the panels, map, and timelines. */
import { parseClock } from './geometry';
import type { Job, Proposal, StateResponse, TimelineEntry, Visit } from './types';

const HOUR = 3600;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** Jobs on the selected planning date, in server order; their 1-based index is the map marker number. */
export const jobsForDay = (state: Pick<StateResponse, 'jobs' | 'date'>) => state.jobs.filter(job => job.date === state.date);

/** Effective assignment per job from the day timeline (the authority for driver and time). */
export const entriesByJob = (state: Pick<StateResponse, 'timeline'>) =>
  new Map<string, TimelineEntry>(state.timeline.day.entries.map(entry => [entry.jobId, entry]));

export type PreviewVisit = Visit & { driverId: string };

/** Preview delivery per job, with its driver, from an unapplied proposal. */
export function previewVisits(proposal: Pick<Proposal, 'routes'> | null): Map<string, PreviewVisit> {
  const visits = new Map<string, PreviewVisit>();
  for (const route of proposal?.routes ?? []) {
    for (const visit of route.visits) if (visit.kind === 'delivery') visits.set(visit.jobId, { ...visit, driverId: route.driverId });
  }
  return visits;
}

type RangeInput = {
  drivers: Array<{ shiftStart: string; shiftEnd: string }>;
  routes: Array<{ startSeconds: number; endSeconds: number }>;
  timeline: { day: { entries: Array<Pick<TimelineEntry, 'startSeconds' | 'endSeconds'>> } };
};

/**
 * Visible hour range of the day timeline: at least 07:00-19:00, widened to fit shifts, applied and preview
 * routes, and every finite timed entry in timeline.day.entries (a manual 20:00 lock included).
 */
export function dayRange(state: RangeInput, preview: { routes: Array<{ startSeconds: number; endSeconds: number }> } | null) {
  const times: Array<number | null> = [7 * HOUR, 19 * HOUR];
  for (const driver of state.drivers) times.push(parseClock(driver.shiftStart), parseClock(driver.shiftEnd));
  for (const route of [...state.routes, ...(preview?.routes ?? [])]) times.push(route.startSeconds, route.endSeconds);
  for (const entry of state.timeline.day.entries) times.push(entry.startSeconds, entry.endSeconds);
  const known = times.filter((time): time is number => Number.isFinite(time));
  return { start: Math.floor(Math.min(...known) / HOUR) * HOUR, end: Math.ceil(Math.max(...known) / HOUR) * HOUR };
}

/** True when the delivery starts inside its window (the hard window applies to unloading start). */
export function withinWindow(job: Pick<Job, 'windowStart' | 'windowEnd'>, startSeconds: number) {
  const from = parseClock(job.windowStart);
  const to = parseClock(job.windowEnd);
  return from !== null && to !== null && startSeconds >= from && startSeconds <= to;
}

/** Weekday name of a YYYY-MM-DD key, computed in UTC so the browser time zone cannot shift it. */
export const weekdayOf = (date: string) => WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]!;
