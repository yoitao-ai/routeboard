/**
 * Dispatch console controller: owns UI state, talks to the API, and re-renders the views.
 * The server response is the only source of planning data; a preview proposal is kept separately
 * and never merged into the draft until the dispatcher applies it.
 */
import { createApi, describeExclusions, entriesByJob, jobsForDay, matchesBasis, previewVisits, reasonLabel, solverLabel } from './api.mjs';
import { driverColors, h, mount } from './dom.mjs';
import { formatDuration, formatKm, formatSeconds, summarizeRoute } from './geometry.mjs';
import { createRouteMap } from './map-svg.mjs';
import { openJobEditor, renderFleet, renderSetup, renderStops } from './panels.mjs';
import { renderDay, renderWeek, withinWindow } from './timeline.mjs';

const api = createApi();
const $ = id => document.getElementById(id);
const ui = {
  health: null, state: null, preview: null, prepared: null, validation: null,
  // busy names the one request in flight ('save', 'prepare', 'run', 'apply', 'reload') or is null.
  selection: { driverId: null, jobId: null }, tab: 'stops', view: 'day', busy: null,
  flow: { open: false, mode: null, consent: false, notice: null },
};
const map = createRouteMap($('map'));
let colorOf = () => '#6b7280';
let panelRenderedFor = null;
let noticeTimer = null;
let lastFocusKey = null;

// ---------- notices ----------

function notify(kind, message, code = null) {
  clearTimeout(noticeTimer);
  mount($('notice'), h('div', { class: ['notice', `is-${kind}`], role: kind === 'error' ? 'alert' : 'status' },
    code ? h('code', { class: 'notice-code' }, code) : null,
    h('span', null, message),
    h('button', { type: 'button', class: 'btn btn-ghost btn-icon', 'aria-label': 'Dismiss', onclick: () => mount($('notice')) }, '×')));
  if (kind !== 'error') noticeTimer = setTimeout(() => mount($('notice')), 4000);
}
const notifyError = error => notify('error', error.message, error.code ?? 'ERROR');

// ---------- state ----------

function setState(next) {
  if (ui.preview && ui.preview.basis !== next.basis) ui.preview = null;
  if (ui.prepared && ui.prepared.basis !== next.basis) ui.prepared = null;
  ui.validation = null;
  ui.state = next;
  colorOf = driverColors(next.drivers);
  const jobIds = new Set(jobsForDay(next).map(job => job.id));
  if (ui.selection.jobId && !jobIds.has(ui.selection.jobId)) ui.selection = { driverId: null, jobId: null };
  render();
}

/**
 * The single request lock: PATCH, Reset, Prepare, Run, Apply, and reloads never overlap, so a late
 * response can never overwrite newer state. A second action while one is in flight is rejected
 * (returns null) instead of queued; its controls are disabled while ui.busy is set.
 */
async function exclusive(name, action) {
  if (ui.busy) {
    notify('error', 'Another request is still running. Try again when it finishes.', 'BUSY');
    return null;
  }
  ui.busy = name;
  render();
  try {
    return await action();
  } finally {
    ui.busy = null;
    render();
  }
}

/** Resolves true when saved, false when the server rejected it, null when another request was running. */
const mutate = (action, success) => exclusive('save', async () => {
  try {
    setState(await action());
    if (success) notify('success', success);
    return true;
  } catch (error) {
    notifyError(error); // The last successful state stays on screen.
    return false;
  }
});

const save = (patch, success) => mutate(() => api.patch(patch), success);

function select(selection) {
  ui.selection = { driverId: selection.driverId ?? null, jobId: selection.jobId ?? null };
  render();
}

// ---------- command bar and KPIs ----------

function renderTop() {
  const { state, health } = ui;
  const busy = !!ui.busy;
  $('mode-badge').textContent = health.mode === 'erp' ? 'ERP' : 'Sandbox';
  $('mode-badge').className = `badge ${health.mode === 'erp' ? 'badge-erp' : 'badge-sandbox'}`;
  $('date').value = state.date;
  $('routing-mode').value = state.setup.routingMode;
  $('reset').hidden = health.mode !== 'sandbox';
  for (const id of ['date', 'routing-mode', 'reset', 'optimize']) $(id).disabled = busy;

  const entries = state.timeline.day.entries;
  const onDuty = state.drivers.filter(driver => driver.onDuty).length;
  const pallets = jobsForDay(state).reduce((sum, job) => sum + job.pallets, 0);
  const kpi = (label, value, note) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('span', { class: 'kpi-value mono' }, value), note ? h('span', { class: 'kpi-note' }, note) : null);
  mount($('kpis'),
    kpi('On-duty drivers', `${onDuty} / ${state.drivers.length}`),
    kpi('Scheduled / Unassigned', `${entries.filter(e => e.startSeconds !== null).length} / ${entries.filter(e => e.source === 'unassigned').length}`,
      `${entries.filter(e => e.source === 'manual' && e.startSeconds === null).length} manual without time`),
    kpi('Total pallets', String(Math.round(pallets * 1000) / 1000), `${entries.length} stops on ${state.date}`),
    h('div', { class: 'kpi kpi-wide' }, h('span', { class: 'kpi-label' }, 'Active draft solver'),
      h('span', { class: ['kpi-solver', state.solverMode && `solver-${state.solverMode}`] }, solverLabel(state.solverMode)),
      h('span', { class: 'kpi-note' }, state.solverMode ? `${state.routes.length} applied routes` : 'Prepare and apply a preview to build routes')));
}

// ---------- left panel ----------

function renderPanel() {
  for (const button of document.querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === ui.tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    if (active) $('panel').setAttribute('aria-labelledby', button.id);
  }
  const ctx = { state: ui.state, selection: ui.selection, colorOf, onSelect: select, save, busy: !!ui.busy, openEditor };
  if (ui.tab === 'stops') {
    panelRenderedFor = null;
    return renderStops($('panel'), ctx);
  }
  // Forms are rebuilt only when server state changes, so a selection change or a rejected save
  // never wipes what the dispatcher typed.
  const key = `${ui.tab}:${ui.state.basis}`;
  if (panelRenderedFor !== key) {
    panelRenderedFor = key;
    (ui.tab === 'fleet' ? renderFleet : renderSetup)($('panel'), ctx);
  }
  const submit = $('panel').querySelector('[type="submit"]');
  if (submit) submit.disabled = !!ui.busy;
}

function openEditor(jobId) {
  openJobEditor($('job-dialog'), { state: ui.state, save, busy: !!ui.busy }, jobId);
}

function selectTab(tab, focus = false) {
  ui.tab = tab;
  render();
  if (focus) document.querySelector(`[data-tab="${tab}"]`).focus();
}

/** Tablist keyboard pattern: arrows move and activate, Home/End jump to the ends. */
function onTabKey(event) {
  const tabs = [...document.querySelectorAll('[data-tab]')].map(button => button.dataset.tab);
  const index = tabs.indexOf(ui.tab);
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  selectTab(tabs[(next + tabs.length) % tabs.length], true);
}

// ---------- map, legend, summary ----------

function renderLegend() {
  const routed = new Set([...ui.state.routes, ...(ui.preview?.routes ?? [])].map(route => route.driverId));
  mount($('legend'),
    ui.state.drivers.filter(driver => routed.has(driver.id) || driver.onDuty).map(driver => h('button', {
      type: 'button', dataset: { focusKey: `legend:${driver.id}` }, class: ['legend-item', ui.selection.driverId === driver.id && 'is-active'],
      onclick: () => select({ driverId: ui.selection.driverId === driver.id ? null : driver.id }),
    }, h('span', { class: 'swatch', style: { background: colorOf(driver.id) } }), driver.name)),
    h('span', { class: 'legend-item legend-key' }, h('span', { class: 'key-solid' }), 'Applied'),
    h('span', { class: 'legend-item legend-key' }, h('span', { class: 'key-dashed' }), 'Preview'),
    h('span', { class: 'legend-item legend-key' }, h('span', { class: 'key-depot' }), 'Depot'),
    ui.state.setup.routingMode === 'multi-warehouse' ? h('span', { class: 'legend-item legend-key' }, h('span', { class: 'key-warehouse' }), 'Warehouse') : null);

  const banner = $('preview-banner');
  banner.hidden = !ui.preview;
  if (ui.preview) {
    mount(banner, h('strong', null, 'Preview proposal'),
      h('span', null, `${solverLabel(ui.preview.solverMode)} · ${ui.preview.routes.length} routes · not applied`),
      h('button', { type: 'button', class: 'btn btn-small', dataset: { focusKey: 'banner:review' }, onclick: () => openOptimize() }, 'Review'),
      h('button', { type: 'button', class: 'btn btn-small btn-primary', dataset: { focusKey: 'banner:apply' }, disabled: !!ui.busy, onclick: applyPreview }, 'Apply'),
      h('button', { type: 'button', class: 'btn btn-small btn-ghost', dataset: { focusKey: 'banner:discard' }, disabled: !!ui.busy, onclick: discardPreview }, 'Discard'));
  }
}

function routeFacts(route) {
  const sum = summarizeRoute(route);
  return h('dl', { class: 'facts' },
    ...[['Stops', `${sum.deliveries}${sum.pickups ? ` + ${sum.pickups} pickups` : ''}`], ['Distance', formatKm(sum.distanceMeters)],
      ['Driving', formatDuration(sum.drivingSeconds)], ['Service', formatDuration(sum.serviceSeconds)],
      ['Depart -> return', `${formatSeconds(sum.startSeconds)} -> ${formatSeconds(sum.endSeconds)}`]]
      .map(([term, value]) => h('div', null, h('dt', null, term), h('dd', { class: 'mono' }, value))));
}

function renderSummary() {
  const { state, preview, selection } = ui;
  const container = $('summary');
  const job = state.jobs.find(item => item.id === selection.jobId);
  const driver = state.drivers.find(item => item.id === selection.driverId);
  const sections = [];
  if (job) {
    const entry = entriesByJob(state).get(job.id);
    const visit = previewVisits(preview).get(job.id);
    const nameOf = id => state.drivers.find(item => item.id === id)?.name ?? id;
    const timing = (start, end) => `${formatSeconds(start)}-${formatSeconds(end)} · ${withinWindow(job, start) ? 'within window' : 'outside window'}`;
    sections.push(h('section', { class: 'summary-block' },
      h('h3', null, job.name), h('p', { class: 'mono muted' }, `${job.id} · window ${job.windowStart}-${job.windowEnd} · ${job.pallets} plt`),
      h('dl', { class: 'facts' },
        h('div', null, h('dt', null, 'Draft'), h('dd', null, entry?.driverId ? `${nameOf(entry.driverId)} · ${entry.startSeconds === null ? 'no time' : timing(entry.startSeconds, entry.endSeconds)}` : 'Unassigned')),
        preview ? h('div', null, h('dt', null, 'Preview'), h('dd', null, visit ? `${nameOf(visit.driverId)} · ${timing(visit.startSeconds, visit.endSeconds)}` : 'Not routed in preview')) : null),
      h('button', { type: 'button', class: 'btn btn-small', dataset: { focusKey: `summary-edit:${job.id}` }, onclick: () => openEditor(job.id) }, 'Edit / Pin & Lock')));
  }
  if (driver) {
    const applied = state.routes.find(route => route.driverId === driver.id);
    const proposed = preview?.routes.find(route => route.driverId === driver.id);
    sections.push(h('section', { class: 'summary-block' },
      h('h3', null, h('span', { class: 'swatch', style: { background: colorOf(driver.id) } }), driver.name),
      h('p', { class: 'mono muted' }, `${driver.vehicleClass} · ${driver.capacityPallets} plt · ${driver.shiftStart}-${driver.shiftEnd}${driver.onDuty ? '' : ' · off duty'}`),
      h('h4', null, 'Applied route'), applied ? routeFacts(applied) : h('p', { class: 'muted' }, 'No applied route.'),
      preview ? [h('h4', null, 'Preview route'), proposed ? routeFacts(proposed) : h('p', { class: 'muted' }, 'Not used in preview.')] : null));
  }
  if (!sections.length) {
    const totals = state.routes.map(summarizeRoute);
    sections.push(h('section', { class: 'summary-block' },
      h('h3', null, 'Route summary'),
      h('p', { class: 'muted' }, 'Select a stop, route, or driver to inspect it.'),
      h('dl', { class: 'facts' },
        h('div', null, h('dt', null, 'Applied routes'), h('dd', { class: 'mono' }, String(state.routes.length))),
        h('div', null, h('dt', null, 'Distance'), h('dd', { class: 'mono' }, formatKm(totals.reduce((sum, item) => sum + item.distanceMeters, 0)))),
        h('div', null, h('dt', null, 'Driving'), h('dd', { class: 'mono' }, formatDuration(totals.reduce((sum, item) => sum + item.drivingSeconds, 0)))))));
  }
  mount(container, sections);
}

function renderTimeline() {
  for (const button of document.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === ui.view));
  const ctx = { state: ui.state, preview: ui.preview, selection: ui.selection, colorOf, onSelect: select, busy: !!ui.busy, onPickDate: date => save({ date }, `Planning date set to ${date}.`) };
  (ui.view === 'day' ? renderDay : renderWeek)($('timeline'), ctx);
}

// ---------- optimize drawer: prepare -> run -> preview -> apply ----------

const SOLVERS = [
  { mode: 'sandbox-heuristic', title: 'Local Sandbox Preview Solver', text: 'Deterministic heuristic with straight-line travel, run on this server. Zero external calls and no charges.' },
  { mode: 'google-validate', title: 'Google Validate Only', text: 'Asks Google to check the request data. Produces no routes.' },
  { mode: 'google-live', title: 'Google Live Optimization', text: 'Solves on Google Route Optimization with road travel times in your Google Cloud project.' },
];

function solverDisabledReason(mode) {
  if (ui.health.solvers[mode]) return null;
  if (mode === 'sandbox-heuristic') return 'The local preview solver is available in sandbox mode only.';
  return 'Not configured: Google solvers require server-side credentials (see docs/GOOGLE-SETUP.md).';
}

function openOptimize() {
  ui.flow.open = true;
  ui.flow.mode ??= SOLVERS.find(item => ui.health.solvers[item.mode])?.mode ?? null;
  render();
  $('optimize-drawer').focus();
  if (!ui.preview && !ui.prepared && !ui.busy) prepare();
}

function closeOptimize() {
  ui.flow.open = false;
  render();
  $('optimize').focus();
}

const flowStep = (name, action) => exclusive(name, async () => {
  ui.flow.notice = null;
  render();
  try {
    await action();
  } catch (error) {
    await recover(error);
  }
});

/** Drops a prepare, run, or validation response built for a planning state that is no longer on screen. */
function discardStale() {
  ui.prepared = null;
  ui.validation = null;
  ui.flow.notice = { code: 'STALE_RESPONSE', message: 'Planning changed while this request was running, so its result was discarded. Prepare again.' };
}

/** Reloads the planning state; on failure leaves a retry notice in the drawer. Resolves true on success. */
async function reloadState(cause) {
  try {
    setState(await api.state());
    return true;
  } catch (error) {
    ui.flow.notice = { code: error.code ?? 'ERROR', retry: true,
      message: `${cause ? `${cause} ` : ''}Reloading the latest planning state failed: ${error.message} Retry the reload before preparing again.` };
    return false;
  }
}

const retryReload = () => flowStep('reload', async () => {
  if (await reloadState()) ui.flow.notice = { code: 'RELOADED', ok: true, message: 'The latest planning state was reloaded; prepare again to build a new preview.' };
});

async function recover(error) {
  ui.flow.notice = { code: error.code ?? 'ERROR', message: error.message };
  if (error.code === 'STALE_PROPOSAL') {
    ui.preview = null;
    ui.prepared = null;
    // Claim the reload only after GET /api/state actually succeeded.
    if (await reloadState(error.message)) {
      ui.flow.notice = { code: error.code, message: `${error.message} The latest planning state was reloaded; prepare again to build a new preview.` };
    }
  } else if (error.code === 'PROPOSAL_NOT_FOUND') {
    ui.preview = null;
    ui.flow.notice = { code: error.code, message: `${error.message} The preview expired or was removed; run a fresh preview.` };
  }
}

const prepare = () => flowStep('prepare', async () => {
  ui.preview = null;
  ui.validation = null;
  const prepared = await api.prepare();
  if (!matchesBasis(prepared, ui.state.basis)) return discardStale();
  ui.prepared = prepared;
  ui.flow.consent = false;
});

const runSolver = () => flowStep('run', async () => {
  const { mode } = ui.flow;
  const request = { mode, basis: ui.prepared.basis, ...(mode === 'google-live' ? { authorized: true } : {}) };
  const result = await api.run(request);
  if (!matchesBasis(result, ui.state.basis)) return discardStale();
  if (result.proposal) {
    ui.preview = result.proposal;
    ui.validation = null;
    ui.selection = { driverId: null, jobId: null };
    lastFocusKey = 'flow:apply'; // The Run button is replaced by the preview; keep the keyboard on the next step.
  } else {
    ui.validation = result;
  }
  ui.flow.consent = false;
});

async function applyPreview() {
  if (!ui.preview || ui.busy) return;
  const { proposalId, basis } = ui.preview;
  await flowStep('apply', async () => {
    const next = await api.apply({ proposalId, basis });
    ui.preview = null;
    ui.prepared = null;
    ui.flow.open = false;
    setState(next);
    notify('success', `Preview applied to the local draft for ${next.date}. Nothing was sent to Google or the ERP.`);
  });
  if (ui.flow.notice) ui.flow.open = true;
  render();
  if (!ui.flow.open && isFocusLost()) $('optimize').focus();
}

function discardPreview() {
  if (ui.busy) return;
  ui.preview = null;
  ui.validation = null;
  render();
}

function renderDrawer() {
  const drawer = $('optimize-drawer');
  drawer.hidden = !ui.flow.open;
  if (!ui.flow.open) return;
  const { prepared, preview, validation, flow, state } = ui;
  const step = preview ? 3 : prepared ? 2 : 1;
  const running = ui.busy;
  const exclusionList = excluded => h('ul', { class: 'issue-list' }, describeExclusions(excluded, state.jobs).map(item => h('li', { class: item.required && 'is-blocking' },
    h('strong', null, item.name), h('span', { class: 'mono muted' }, ` ${item.jobId}`),
    item.required ? h('span', { class: 'tag tag-danger' }, 'Blocks run: pinned or locked') : null,
    h('span', { class: 'issue-reasons' }, item.reasons.join('; ')))));

  const stepper = h('ol', { class: 'stepper' }, ['Prepare', 'Run', 'Preview & Apply'].map((label, index) => h('li', { class: [index + 1 === step && 'is-current', index + 1 < step && 'is-done'] }, h('span', { class: 'mono' }, String(index + 1)), label)));

  const prepareSection = h('section', { class: 'flow-section' },
    h('h3', null, '1. Prepare'),
    h('p', { class: 'muted' }, `Builds the optimization model for ${state.date} locally. Zero external calls.`),
    prepared ? [
      h('dl', { class: 'facts facts-grid' },
        ...[['Shipments', prepared.estimate.shipmentCount], ['Vehicles', prepared.estimate.vehicleCount], ['Tier', prepared.estimate.tier ?? 'n/a'], ['Routing', prepared.routingMode]]
          .map(([term, value]) => h('div', null, h('dt', null, term), h('dd', { class: 'mono' }, String(value))))),
      h('p', { class: 'field-hint' }, `${prepared.estimate.tierNote} Google run would make ${prepared.estimate.estimatedApiCalls} API call(s).`),
      prepared.warnings.length ? h('ul', { class: 'warn-list' }, prepared.warnings.map(text => h('li', null, text))) : null,
      prepared.excludedJobs.length ? [h('h4', null, `Excluded jobs (${prepared.excludedJobs.length})`), exclusionList(prepared.excludedJobs)] : null,
      prepared.canRun ? null : h('p', { class: 'callout callout-danger' }, 'Run is disabled: no eligible deliveries, or a pinned or locked job is excluded. Fix the fleet or locks, then prepare again.'),
    ] : null,
    h('button', { type: 'button', class: 'btn', dataset: { focusKey: 'flow:prepare' }, disabled: !!running, onclick: prepare }, running === 'prepare' ? 'Preparing...' : prepared ? 'Prepare again' : 'Prepare'));

  const runSection = prepared && !preview ? h('section', { class: 'flow-section' },
    h('h3', null, '2. Run'),
    h('div', { class: 'solver-options', role: 'radiogroup', 'aria-label': 'Solver' }, SOLVERS.map(item => {
      const reason = solverDisabledReason(item.mode);
      return h('label', { class: ['solver-option', reason && 'is-disabled', flow.mode === item.mode && 'is-checked'] },
        h('input', { type: 'radio', name: 'solver', value: item.mode, dataset: { focusKey: `solver:${item.mode}` }, checked: flow.mode === item.mode, disabled: !!reason || !!running,
          onchange: () => { flow.mode = item.mode; flow.consent = false; render(); } }),
        h('span', null, h('strong', null, item.title), h('span', { class: 'muted' }, item.text), reason ? h('span', { class: 'solver-reason' }, reason) : null));
    })),
    flow.mode === 'google-live' ? h('label', { class: 'check consent' },
      h('input', { type: 'checkbox', dataset: { focusKey: 'flow:consent' }, checked: flow.consent, disabled: !!running, onchange: event => { flow.consent = event.target.checked; render(); } }),
      h('span', null, `I confirm that stop locations, delivery windows, pallet loads, and vehicle constraints for ${prepared.estimate.shipmentCount} shipments and ${prepared.estimate.vehicleCount} vehicles will be sent to Google Route Optimization, and that this request may be billed to the configured Google Cloud project.`)) : null,
    validation ? h('div', { class: ['callout', validation.valid ? 'callout-ok' : 'callout-danger'] },
      h('strong', null, validation.valid ? 'Google accepted the request data.' : 'Google reported validation errors.'),
      validation.validationErrors.length ? h('ul', null, validation.validationErrors.map(item => h('li', null, `${item.displayName} (code ${item.code})`))) : null,
      h('p', { class: 'field-hint' }, 'Validation produces no routes. Run a solve to preview routes.')) : null,
    h('button', {
      type: 'button', class: 'btn btn-primary', dataset: { focusKey: 'flow:run' },
      disabled: !!running || !prepared.canRun || !flow.mode || !!solverDisabledReason(flow.mode) || (flow.mode === 'google-live' && !flow.consent),
      onclick: runSolver,
    }, running === 'run' ? 'Running...' : flow.mode === 'google-validate' ? 'Validate with Google' : flow.mode === 'google-live' ? 'Run Google Live Optimization' : 'Run Local Preview')) : null;

  const previewSection = preview ? h('section', { class: 'flow-section' },
    h('h3', null, '3. Preview & Apply'),
    h('p', null, h('span', { class: `tag solver-${preview.solverMode}` }, solverLabel(preview.solverMode)), ` ${preview.routes.length} routes for ${preview.date}. Shown dashed on the map and in the Preview timeline layer.`),
    h('div', { class: 'route-cards' }, preview.routes.map(route => {
      const name = state.drivers.find(driver => driver.id === route.driverId)?.name ?? route.driverId;
      const jobs = new Map(state.jobs.map(job => [job.id, job.name]));
      let sequence = 0;
      return h('article', { class: 'route-card', style: { '--route': colorOf(route.driverId) } },
        h('h4', null, h('span', { class: 'swatch', style: { background: colorOf(route.driverId) } }), name),
        routeFacts(route),
        h('ol', { class: 'visit-list' }, route.visits.map(visit => h('li', { class: `is-${visit.kind}` },
          h('span', { class: 'mono' }, visit.kind === 'delivery' ? String(++sequence) : 'P'),
          h('span', { class: 'mono' }, formatSeconds(visit.startSeconds)),
          h('span', null, `${visit.kind === 'pickup' ? 'Pickup for ' : ''}${jobs.get(visit.jobId) ?? visit.jobId}`)))));
    })),
    preview.unassignedJobs.length ? [h('h4', null, `Unassigned (${preview.unassignedJobs.length})`),
      h('ul', { class: 'issue-list' }, preview.unassignedJobs.map(item => h('li', null,
        h('strong', null, state.jobs.find(job => job.id === item.jobId)?.name ?? item.jobId), h('span', { class: 'issue-reasons' }, reasonLabel(item.reason)))))] : null,
    preview.excludedJobs.length ? [h('h4', null, `Excluded (${preview.excludedJobs.length})`), exclusionList(preview.excludedJobs)] : null,
    h('p', { class: 'field-hint' }, `Applying replaces the local draft routes for ${preview.date}. Nothing is sent to Google or the ERP.`),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn', dataset: { focusKey: 'flow:discard' }, disabled: !!running, onclick: discardPreview }, 'Discard Preview'),
      h('button', { type: 'button', class: 'btn btn-primary', dataset: { focusKey: 'flow:apply' }, disabled: !!running, onclick: applyPreview }, running === 'apply' ? 'Applying...' : 'Apply to Local Draft'))) : null;

  const notice = flow.notice ? h('div', { class: ['callout', flow.notice.ok ? 'callout-ok' : 'callout-danger'], role: flow.notice.ok ? 'status' : 'alert' },
    h('code', { class: 'notice-code' }, flow.notice.code), ' ', flow.notice.message,
    flow.notice.retry ? h('div', { class: 'form-actions' }, h('button', {
      type: 'button', class: 'btn btn-small', dataset: { focusKey: 'flow:retry-reload' }, disabled: !!running, onclick: retryReload,
    }, running === 'reload' ? 'Reloading...' : 'Retry reload')) : null) : null;

  mount($('optimize-body'), stepper, notice, prepareSection, runSection, previewSection);
}

// ---------- wiring ----------

// Re-renders replace nodes, so focus follows a stable data-focus-key instead of the node itself.
const isFocusLost = () => !document.activeElement || document.activeElement === document.body;

function restoreFocus() {
  if (!lastFocusKey || !isFocusLost()) return;
  const target = [...document.querySelectorAll('[data-focus-key]')].find(el => el.dataset.focusKey === lastFocusKey);
  if (target) {
    if (!target.disabled) target.focus(); // A disabled target gets focus back when its request ends.
  } else if (ui.flow.open) $('optimize-drawer').focus();
}

function render() {
  if (!ui.state) return;
  renderTop();
  renderPanel();
  renderLegend();
  map.render({ state: ui.state, preview: ui.preview, selection: ui.selection, colorOf, onSelect: select });
  renderSummary();
  renderTimeline();
  renderDrawer();
  for (const button of $('job-dialog').querySelectorAll('[data-mutates]')) button.disabled = !!ui.busy;
  restoreFocus();
}

function bind() {
  $('date').addEventListener('change', event => {
    if (event.target.value && event.target.value !== ui.state.date) save({ date: event.target.value }, `Planning date set to ${event.target.value}.`);
  });
  $('routing-mode').addEventListener('change', event => save({ setup: { routingMode: event.target.value } }, 'Routing mode updated. Applied routes were cleared.'));
  $('optimize').addEventListener('click', openOptimize);
  $('optimize-close').addEventListener('click', closeOptimize);
  $('reset').addEventListener('click', () => {
    if (ui.busy || !window.confirm('Reset the sandbox to the original fictional data? Local drafts and previews are discarded.')) return;
    ui.preview = null;
    ui.prepared = null;
    ui.flow.open = false;
    mutate(() => api.reset(), 'Sandbox reset to the original data.');
  });
  for (const button of document.querySelectorAll('[data-tab]')) button.addEventListener('click', () => selectTab(button.dataset.tab));
  document.querySelector('[role="tablist"]').addEventListener('keydown', onTabKey);
  // The editor dialog is ignored so that closing it can return focus to its (re-rendered) opener.
  const tracked = target => target instanceof Element && !target.closest('#job-dialog');
  document.addEventListener('focusin', event => {
    if (tracked(event.target)) lastFocusKey = event.target.closest('[data-focus-key]')?.dataset.focusKey ?? null;
  });
  // A press on something without a key (the map background, plain text) means focus should not be pulled back.
  document.addEventListener('pointerdown', event => {
    if (tracked(event.target) && !event.target.closest('[data-focus-key]')) lastFocusKey = null;
  }, true);
  // Closing the editor returns focus to its opener, or to the opener's re-rendered replacement.
  $('job-dialog').addEventListener('close', () => queueMicrotask(restoreFocus));
  for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => { ui.view = button.dataset.view; render(); });
  $('zoom-in').addEventListener('click', map.zoomIn);
  $('zoom-out').addEventListener('click', map.zoomOut);
  $('zoom-fit').addEventListener('click', map.fit);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && ui.flow.open && !$('job-dialog').open) closeOptimize();
  });
}

async function start() {
  bind();
  try {
    const [health, state] = await Promise.all([api.health(), api.state()]);
    ui.health = health;
    document.body.classList.remove('is-loading');
    setState(state);
  } catch (error) {
    mount($('loading'), h('p', { class: 'callout callout-danger' }, h('code', { class: 'notice-code' }, error.code ?? 'ERROR'), ' ', error.message));
  }
}

start();
