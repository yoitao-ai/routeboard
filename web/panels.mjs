/**
 * Left panel tabs (Stops, Fleet, Setup) and the job Edit / Pin & Lock dialog.
 * Every save goes through ctx.save(patch), which resolves true only when the server accepted it.
 */
import { clearLocksPatch, defaultDriverFor, diffDrivers, entriesByJob, jobEditorDefaults, jobFormPatch, jobsForDay } from './api.mjs';
import { h, icon, mount, textOn } from './dom.mjs';
import { formatSeconds } from './geometry.mjs';

const CLASSES = ['small', 'medium', 'large'];
const numberOrNull = value => (value.trim() === '' ? null : Number(value));
const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint ? h('span', { class: 'field-hint' }, hint) : null);
const select = (attrs, options, value) => h('select', attrs, options.map(([optionValue, text]) => h('option', { value: optionValue, selected: optionValue === value }, text)));

function entryText(entry, driverName) {
  if (!entry || entry.source === 'unassigned') return 'Unassigned';
  if (entry.startSeconds === null) return `${driverName} · manual, no time`;
  return `${driverName} · ${formatSeconds(entry.startSeconds)}-${formatSeconds(entry.endSeconds)}`;
}

export function renderStops(container, ctx) {
  const { state, selection, colorOf, onSelect, openEditor } = ctx;
  const entries = entriesByJob(state);
  const drivers = new Map(state.drivers.map(driver => [driver.id, driver.name]));
  const warehouses = new Map(state.warehouses.map(item => [item.id, item.name]));
  const multi = state.setup.routingMode === 'multi-warehouse';
  const jobs = jobsForDay(state);
  if (!jobs.length) return mount(container, h('p', { class: 'empty' }, `No jobs on ${state.date}. Pick another day in the week view.`));
  mount(container, h('ol', { class: 'stop-list' }, jobs.map((job, index) => {
    const entry = entries.get(job.id);
    const driverId = entry?.driverId ?? null;
    return h('li', { class: ['stop-card', selection.jobId === job.id && 'is-selected'] },
      h('button', { type: 'button', class: 'stop-main', dataset: { focusKey: `stop:${job.id}` }, onclick: () => onSelect({ driverId, jobId: job.id }) },
        h('span', { class: ['stop-badge', !driverId && 'is-open'], style: driverId ? { background: colorOf(driverId), color: textOn(colorOf(driverId)) } : {} }, String(index + 1)),
        h('span', { class: 'stop-body' },
          h('span', { class: 'stop-title' }, job.name, h('span', { class: 'stop-id mono' }, job.id)),
          h('span', { class: 'stop-facts mono' },
            `${job.windowStart}-${job.windowEnd}`, ' · ', `${job.pallets} plt`, ' · ', job.minVehicleClass,
            multi ? ` · ${warehouses.get(job.warehouseId) ?? 'No warehouse'}` : ''),
          h('span', { class: ['stop-assignment', !driverId && 'is-open'] }, entryText(entry, drivers.get(driverId) ?? driverId)))),
      h('span', { class: 'stop-side' },
        job.driverPinned ? icon('pin', 'Driver pinned') : null,
        job.lockedStartSeconds !== null ? icon('lock', `Start locked at ${formatSeconds(job.lockedStartSeconds)}`) : null,
        job.lockedSequence !== null ? icon('seq', `Sequence ${job.lockedSequence}`) : null,
        h('button', { type: 'button', class: 'btn btn-small', dataset: { focusKey: `edit:${job.id}` }, onclick: () => openEditor(job.id), 'aria-label': `Edit ${job.name}` }, 'Edit')));
  })));
}

export function renderFleet(container, ctx) {
  const { state, colorOf, save, busy } = ctx;
  const rows = state.drivers.map(driver => h('tr', { dataset: { id: driver.id }, class: !driver.onDuty && 'is-off' },
    h('th', { scope: 'row' }, h('label', { class: 'driver-cell' },
      h('input', { type: 'checkbox', name: 'onDuty', checked: driver.onDuty, 'aria-label': `${driver.name} on duty` }),
      h('span', { class: 'swatch', style: { background: colorOf(driver.id) } }), driver.name)),
    h('td', null, select({ name: 'vehicleClass', 'aria-label': `${driver.name} vehicle class` }, CLASSES.map(c => [c, c]), driver.vehicleClass)),
    h('td', null, h('input', { type: 'number', name: 'capacityPallets', class: 'mono', min: 0.001, max: 1000, step: 0.001, required: true, value: driver.capacityPallets, 'aria-label': `${driver.name} pallet capacity` })),
    h('td', { class: 'shift' },
      h('input', { type: 'time', name: 'shiftStart', class: 'mono', required: true, value: driver.shiftStart, 'aria-label': `${driver.name} shift start` }),
      h('input', { type: 'time', name: 'shiftEnd', class: 'mono', required: true, value: driver.shiftEnd, 'aria-label': `${driver.name} shift end` })),
    h('td', null, h('input', {
      type: 'number', name: 'loadingMinutes', class: 'mono', min: 0, max: 180, step: 1, value: driver.loadingMinutes ?? '',
      placeholder: String(state.setup.loadingMinutes), 'aria-label': `${driver.name} loading minutes (blank uses shared default)`,
    }))));
  const form = h('form', { class: 'panel-form', onsubmit: async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const edited = [...form.querySelectorAll('tbody tr')].map(row => {
      const value = name => row.querySelector(`[name="${name}"]`);
      return {
        id: row.dataset.id, onDuty: value('onDuty').checked, vehicleClass: value('vehicleClass').value,
        capacityPallets: Number(value('capacityPallets').value), shiftStart: value('shiftStart').value,
        shiftEnd: value('shiftEnd').value, loadingMinutes: numberOrNull(value('loadingMinutes').value),
      };
    });
    const drivers = diffDrivers(state.drivers, edited);
    if (drivers.length) await save({ drivers }, 'Fleet saved. Applied routes were cleared.');
  } },
  h('div', { class: 'table-scroll' }, h('table', { class: 'fleet-table' },
    h('thead', null, h('tr', null, ['On duty / driver', 'Class', 'Pallets', 'Shift', 'Load min'].map(text => h('th', { scope: 'col' }, text)))),
    h('tbody', null, rows))),
  h('p', { class: 'field-hint' }, `Blank loading minutes use the shared default (${state.setup.loadingMinutes} min). Saving fleet changes clears applied routes.`),
  h('div', { class: 'form-actions' },
    h('button', { type: 'reset', class: 'btn', onclick: () => queueMicrotask(() => renderFleet(container, ctx)) }, 'Revert'),
    h('button', { type: 'submit', class: 'btn btn-primary', disabled: busy }, 'Save fleet')));
  mount(container, form);
}

export function renderSetup(container, ctx) {
  const { state, save, busy } = ctx;
  const { setup } = state;
  const number = (name, value, min, max, step = 1) => h('input', { type: 'number', name, class: 'mono', min, max, step, required: true, value });
  const form = h('form', { class: 'panel-form', onsubmit: async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const read = name => Number(form.elements[name].value);
    const next = {
      loadingMinutes: read('loadingMinutes'), pickupMinutes: read('pickupMinutes'), unloadingMinutes: read('unloadingMinutes'),
      costs: { perHour: read('perHour'), perKilometer: read('perKilometer'), fixedVehicle: read('fixedVehicle'), unassignedPenalty: read('unassignedPenalty') },
    };
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => key !== 'costs' && value !== setup[key]));
    const costs = Object.fromEntries(Object.entries(next.costs).filter(([key, value]) => value !== setup.costs[key]));
    if (Object.keys(costs).length) changed.costs = costs;
    if (Object.keys(changed).length) await save({ setup: changed }, 'Setup saved. Applied routes were cleared.');
  } },
  h('fieldset', null, h('legend', null, 'Service durations (minutes)'),
    h('div', { class: 'field-grid' },
      field('Loading', number('loadingMinutes', setup.loadingMinutes, 0, 180), '0-180, before departure'),
      field('Pickup', number('pickupMinutes', setup.pickupMinutes, 1, 180), '1-180, per warehouse visit'),
      field('Unloading', number('unloadingMinutes', setup.unloadingMinutes, 1, 180), '1-180, per delivery'))),
  h('fieldset', null, h('legend', null, 'Soft cost weights'),
    h('div', { class: 'field-grid' },
      field('Per hour', number('perHour', setup.costs.perHour, 0, 100000, 0.01)),
      field('Per kilometer', number('perKilometer', setup.costs.perKilometer, 0, 100000, 0.01)),
      field('Fixed per vehicle', number('fixedVehicle', setup.costs.fixedVehicle, 0, 100000, 0.01)),
      field('Unassigned penalty', number('unassignedPenalty', setup.costs.unassignedPenalty, 1, 100000, 0.01)))),
  h('p', { class: 'field-hint' }, 'Costs steer the solver; they are not billing estimates. Saving clears applied routes.'),
  h('div', { class: 'form-actions' },
    h('button', { type: 'reset', class: 'btn' }, 'Revert'),
    h('button', { type: 'submit', class: 'btn btn-primary', disabled: busy }, 'Save setup')));
  mount(container, form);
}

/** Opens the Edit / Pin & Lock dialog for one job. */
export function openJobEditor(dialog, ctx, jobId) {
  const { state, save } = ctx;
  const job = state.jobs.find(item => item.id === jobId);
  if (!job) return;
  const entry = entriesByJob(state).get(job.id);
  const effectiveDriverId = entry?.driverId ?? null;
  const effectiveName = state.drivers.find(driver => driver.id === effectiveDriverId)?.name;
  const initial = jobEditorDefaults(job);
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const driver = select({ name: 'assignedDriverId' }, [['', 'No manual driver'], ...state.drivers.map(d => [d.id, `${d.name}${d.onDuty ? '' : ' (off duty)'}`])], initial.assignedDriverId);
  const pinned = h('input', { type: 'checkbox', name: 'driverPinned', checked: initial.driverPinned });
  // step=1 shows and keeps seconds, so a 09:00:30 lock is not truncated to 09:00 on save.
  const start = h('input', { type: 'time', name: 'lockedStart', class: 'mono', step: 1, min: job.windowStart, max: job.windowEnd, value: initial.lockedStart });
  const sequence = h('input', { type: 'number', name: 'lockedSequence', class: 'mono', min: 1, max: 200, step: 1, value: initial.lockedSequence });
  // Until the dispatcher picks a driver, the first pin or lock on a routed job shows (and sends) its effective driver.
  let driverChosen = false;
  const values = () => ({ assignedDriverId: driver.value, driverChosen, driverPinned: pinned.checked, lockedStart: start.value, lockedSequence: sequence.value });
  driver.addEventListener('change', () => { driverChosen = true; });
  const syncDriver = () => {
    if (driverChosen) return;
    const { driverPinned, lockedStart, lockedSequence } = values();
    driver.value = defaultDriverFor(job, driverPinned || lockedStart !== '' || lockedSequence !== '', effectiveDriverId);
  };
  for (const control of [pinned, start, sequence]) control.addEventListener('change', syncDriver);

  const showError = message => { error.textContent = message; error.hidden = false; };
  const submit = async patch => {
    if (!patch) return dialog.close();
    const saved = await save({ jobs: [patch] }, `${job.name} updated.`);
    if (saved) dialog.close();
    else if (saved === false) showError('The server rejected this change. See the message above; the last saved values are unchanged.');
  };
  const form = h('form', { method: 'dialog', class: 'dialog-form', onsubmit: async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const result = jobFormPatch(job, values(), effectiveDriverId);
    if (result.error) return showError(result.error);
    await submit(result.patch);
  } },
  h('header', { class: 'dialog-head' },
    h('div', null, h('h2', null, job.name), h('p', { class: 'mono muted' }, `${job.id} · window ${job.windowStart}-${job.windowEnd} · ${job.pallets} pallets · min ${job.minVehicleClass}`)),
    h('button', { type: 'button', class: 'btn btn-ghost btn-icon', 'aria-label': 'Close', onclick: () => dialog.close() }, '×')),
  h('p', { class: 'callout' }, effectiveDriverId
    ? `Effective driver: ${effectiveName ?? effectiveDriverId}${entry.startSeconds === null ? '' : ` at ${formatSeconds(entry.startSeconds)}`} (${entry.source}).`
    : 'Not assigned in the current draft.'),
  field('Manual driver', driver, 'Without a pin, the optimizer may move this job to another driver.'),
  h('label', { class: 'check' }, pinned, h('span', null, 'Pin driver (keep this driver when optimizing)')),
  h('div', { class: 'field-grid' },
    field('Locked start (HH:mm:ss)', start, `Inside ${job.windowStart}-${job.windowEnd}`),
    field('Locked sequence', sequence, '1-200, unique per driver and day')),
  error,
  h('div', { class: 'form-actions' },
    h('button', { type: 'button', class: 'btn btn-danger-ghost', dataset: { mutates: '' }, disabled: ctx.busy, onclick: () => {
      const clear = clearLocksPatch(job.id);
      submit(Object.keys(clear).some(key => job[key] !== clear[key]) ? clear : null);
    } }, 'Clear all locks & unassign'),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, 'Cancel'),
    h('button', { type: 'submit', class: 'btn btn-primary', dataset: { mutates: '' }, disabled: ctx.busy }, 'Save job')));
  mount(dialog, form);
  dialog.showModal();
}
