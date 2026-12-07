/**
 * Day swimlanes (applied entries plus a separate preview layer) and the Monday-first week grid.
 * Times are planning-day offsets formatted directly, never converted through the browser clock.
 */
import { jobsForDay } from './api.mjs';
import { h, icon, mount, textOn } from './dom.mjs';
import { formatSeconds, parseClock } from './geometry.mjs';

const HOUR = 3600;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Visible hour range: at least 07:00-19:00, widened to fit shifts, routes, and every timed entry (manual locks included). */
export function dayRange(state, preview) {
  const times = [7 * HOUR, 19 * HOUR];
  for (const driver of state.drivers) times.push(parseClock(driver.shiftStart), parseClock(driver.shiftEnd));
  for (const route of [...state.routes, ...(preview?.routes ?? [])]) times.push(route.startSeconds, route.endSeconds);
  for (const entry of state.timeline.day.entries) times.push(entry.startSeconds, entry.endSeconds);
  const known = times.filter(Number.isFinite);
  return { start: Math.floor(Math.min(...known) / HOUR) * HOUR, end: Math.ceil(Math.max(...known) / HOUR) * HOUR };
}

/** True when the delivery starts inside its window (the contract's hard window applies to unloading start). */
export const withinWindow = (job, startSeconds) => startSeconds >= parseClock(job.windowStart) && startSeconds <= parseClock(job.windowEnd);

function protections(job) {
  return [
    job.driverPinned ? icon('pin', 'Driver pinned') : null,
    job.lockedStartSeconds !== null ? icon('lock', `Start locked at ${formatSeconds(job.lockedStartSeconds)}`) : null,
    job.lockedSequence !== null ? icon('seq', `Sequence locked at ${job.lockedSequence}`) : null,
  ];
}

export function renderDay(container, ctx) {
  const { state, preview, selection, colorOf, onSelect } = ctx;
  const { start, end } = dayRange(state, preview);
  const pct = seconds => `${((seconds - start) / (end - start)) * 100}%`;
  const span = (from, to) => ({ left: pct(from), width: `${Math.max(0.4, ((to - from) / (end - start)) * 100)}%` });
  const jobs = new Map(jobsForDay(state).map(job => [job.id, job]));
  const nameOf = id => jobs.get(id)?.name ?? id;
  const entries = state.timeline.day.entries;
  const hours = [];
  for (let t = start; t <= end; t += HOUR) hours.push(t);

  const block = (job, from, to, { driverId, layer, kind = 'delivery' }) => {
    const late = kind === 'delivery' && !withinWindow(job, from);
    const label = kind === 'pickup' ? `Pickup · ${job.name}` : job.name;
    const details = [
      `${label} (${job.id})`, `${formatSeconds(from)}-${formatSeconds(to)}`,
      kind === 'delivery' ? `Window ${job.windowStart}-${job.windowEnd} · ${late ? 'outside window' : 'within window'}` : null,
      layer === 'preview' ? 'Preview proposal (not applied)' : null,
    ].filter(Boolean).join('\n');
    return h('button', {
      type: 'button', title: details, dataset: { focusKey: `tl:${layer}:${kind}:${job.id}` },
      class: ['tl-block', `is-${layer}`, `is-${kind}`, late && 'is-late', selection.jobId === job.id && 'is-selected'],
      style: { ...span(from, to), '--route': colorOf(driverId), '--route-ink': textOn(colorOf(driverId)) },
      onclick: () => onSelect({ driverId, jobId: job.id }),
    }, kind === 'pickup' ? 'P' : h('span', { class: 'tl-block-label' }, job.name), layer === 'applied' ? protections(job) : null);
  };

  const windowBand = driverId => {
    const job = jobs.get(selection.jobId);
    if (!job || selection.driverId !== driverId) return null;
    const from = parseClock(job.windowStart);
    return h('div', { class: 'tl-window', style: span(from, parseClock(job.windowEnd)), title: `Window ${job.windowStart}-${job.windowEnd}` });
  };

  const lanes = state.drivers.map(driver => {
    const color = colorOf(driver.id);
    const timed = entries.filter(entry => entry.driverId === driver.id && entry.startSeconds !== null);
    const untimed = entries.filter(entry => entry.driverId === driver.id && entry.startSeconds === null);
    const appliedRoute = state.routes.find(route => route.driverId === driver.id);
    const previewRoute = preview?.routes.find(route => route.driverId === driver.id);
    const shift = [parseClock(driver.shiftStart), parseClock(driver.shiftEnd)];
    return h('div', { class: ['tl-lane', !driver.onDuty && 'is-off', selection.driverId === driver.id && 'is-focused'], role: 'row' },
      h('button', { type: 'button', class: 'tl-label', dataset: { focusKey: `lane:${driver.id}` }, onclick: () => onSelect({ driverId: driver.id, jobId: null }) },
        h('span', { class: 'swatch', style: { background: color } }),
        h('span', { class: 'tl-name' }, driver.name),
        h('span', { class: 'tl-meta mono' }, driver.onDuty ? `${driver.shiftStart}-${driver.shiftEnd}` : 'Off duty'),
        untimed.length ? h('span', { class: 'tl-untimed' }, untimed.map(entry => h('span', { class: 'chip chip-manual', title: 'Manual assignment, no time yet' }, nameOf(entry.jobId)))) : null),
      h('div', { class: 'tl-track', role: 'cell' },
        driver.onDuty ? h('div', { class: 'tl-shift', style: span(...shift) }) : null,
        windowBand(driver.id),
        h('div', { class: 'tl-row tl-row-applied' },
          appliedRoute ? h('div', { class: 'tl-route-span', style: { ...span(appliedRoute.startSeconds, appliedRoute.endSeconds), background: color } }) : null,
          timed.map(entry => jobs.has(entry.jobId) ? block(jobs.get(entry.jobId), entry.startSeconds, entry.endSeconds, { driverId: driver.id, layer: 'applied' }) : null)),
        preview ? h('div', { class: 'tl-row tl-row-preview' },
          previewRoute ? h('div', { class: 'tl-route-span is-preview', style: { ...span(previewRoute.startSeconds, previewRoute.endSeconds), borderColor: color } }) : null,
          (previewRoute?.visits ?? []).map(visit => jobs.has(visit.jobId)
            ? block(jobs.get(visit.jobId), visit.startSeconds, visit.endSeconds, { driverId: driver.id, layer: 'preview', kind: visit.kind }) : null)) : null));
  });

  const unassigned = entries.filter(entry => entry.source === 'unassigned');
  mount(container,
    h('div', { class: 'tl-axis', 'aria-hidden': 'true' },
      h('div', { class: 'tl-axis-spacer' }, preview ? h('span', { class: 'legend-preview' }, 'Applied / Preview') : 'Applied'),
      h('div', { class: 'tl-axis-track' }, hours.map(t => h('span', { class: 'tl-hour mono', style: { left: pct(t) } }, formatSeconds(t))))),
    h('div', { class: 'tl-lanes', role: 'table', 'aria-label': 'Day timeline by driver', style: { '--hour-width': `${100 / ((end - start) / HOUR)}%` } }, lanes),
    h('div', { class: 'tl-unassigned' },
      h('span', { class: 'tl-unassigned-title' }, `Unassigned (${unassigned.length})`),
      unassigned.length
        ? unassigned.map(entry => h('button', { type: 'button', class: ['chip', selection.jobId === entry.jobId && 'is-selected'], dataset: { focusKey: `open:${entry.jobId}` }, onclick: () => onSelect({ driverId: null, jobId: entry.jobId }) }, nameOf(entry.jobId)))
        : h('span', { class: 'muted' }, 'Every stop has a driver.')));
}

/** Weekday name of a YYYY-MM-DD key, computed in UTC so the browser time zone cannot shift it. */
export const weekdayOf = date => WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];

export function renderWeek(container, { state, onPickDate, busy }) {
  const jobs = new Map(state.jobs.map(job => [job.id, job]));
  mount(container, h('div', { class: 'week-grid' }, state.timeline.week.map(day => {
    const count = source => day.entries.filter(entry => entry.source === source).length;
    const active = day.date === state.date;
    return h('button', {
      type: 'button', class: ['week-day', active && 'is-active'], 'aria-pressed': String(active),
      dataset: { focusKey: `week:${day.date}` }, disabled: busy && !active,
      onclick: () => { if (!active && !busy) onPickDate(day.date); },
    },
    h('span', { class: 'week-head' }, h('strong', null, weekdayOf(day.date)), h('span', { class: 'mono' }, day.date.slice(5))),
    h('span', { class: 'week-counts mono' }, `${day.entries.length} stops`),
    day.entries.length ? h('span', { class: 'week-mix' },
      h('span', { class: 'chip chip-route' }, `${count('route')} routed`),
      h('span', { class: 'chip chip-manual' }, `${count('manual')} manual`),
      h('span', { class: 'chip' }, `${count('unassigned')} open`)) : h('span', { class: 'muted' }, 'No jobs'),
    h('span', { class: 'week-list' }, day.entries.slice(0, 5).map(entry => h('span', { class: 'week-item' },
      h('span', { class: 'mono' }, entry.startSeconds === null ? (entry.source === 'manual' ? 'Manual' : 'Open ') : formatSeconds(entry.startSeconds)), ' ', jobs.get(entry.jobId)?.name ?? entry.jobId)),
    day.entries.length > 5 ? h('span', { class: 'muted' }, `+${day.entries.length - 5} more`) : null));
  })));
}
