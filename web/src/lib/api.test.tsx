import { describe, expect, it } from 'vitest';
import {
  ApiError, buildJobPatch, clearLocksPatch, createApi, defaultDriverFor, describeExclusions, diffDrivers, errorFromEnvelope,
  jobEditorDefaults, jobFormPatch, matchesBasis, reasonLabel, solverLabel,
} from './api';
import { GRID_LABEL, MAP_BG, ROUTE_COLORS, contrastRatio, textOn } from './colors';
import { dayRange, weekdayOf } from './planning';

const job = {
  id: 'stop-01', name: 'Fernhill Pantry', assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
};
const unlocked = { assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null };
const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API client', () => {
  it('parses the shared error envelope', async () => {
    const stale = errorFromEnvelope(409, { error: { code: 'STALE_PROPOSAL', message: 'Planning changed.' } });
    expect(stale).toBeInstanceOf(ApiError);
    expect([stale.status, stale.code, stale.message]).toEqual([409, 'STALE_PROPOSAL', 'Planning changed.']);
    expect(errorFromEnvelope(502, '<html>').code).toBe('UNEXPECTED_RESPONSE');
    await expect(createApi(reply(400, { error: { code: 'PLANNING_ERROR', message: 'Bad lock.' } })).patch({}))
      .rejects.toMatchObject({ name: 'ApiError', status: 400, code: 'PLANNING_ERROR', message: 'Bad lock.' });
    await expect(createApi(async () => { throw new TypeError('fetch failed'); }).state()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('sends only the proposal identifiers on apply', async () => {
    const sent: unknown[] = [];
    const api = createApi(async (url, init) => { sent.push([url, init.method, init.body]); return reply(200, { ok: true })(); });
    await api.apply({ proposalId: 'p-1', basis: 'b-1', routes: [] } as never);
    expect(sent).toEqual([['/api/optimize/apply', 'POST', '{"proposalId":"p-1","basis":"b-1"}']]);
  });

  it('accepts only responses built for the basis on screen', () => {
    expect(matchesBasis({ basis: 'b-2' }, 'b-2')).toBe(true);
    expect(matchesBasis({ basis: 'b-1' }, 'b-2')).toBe(false);
    expect(matchesBasis({ proposal: { basis: 'b-1' } }, 'b-2')).toBe(false);
  });

  it('labels exclusion reasons and solvers', () => {
    expect(reasonLabel('NO_ON_DUTY_DRIVER')).toBe('No driver is on duty');
    expect(reasonLabel('FUTURE_CODE')).toBe('FUTURE_CODE');
    expect(describeExclusions([{ jobId: 'stop-01', reasons: ['DRIVER_OFF_DUTY', 'PALLET_CAPACITY'], required: true }], [job]))
      .toEqual([{ jobId: 'stop-01', name: 'Fernhill Pantry', required: true, reasons: ['Driver is off duty', 'Pallets exceed vehicle capacity'] }]);
    expect(solverLabel('sandbox-heuristic')).toBe('Local Sandbox Preview Solver');
    expect(solverLabel(null)).toBe('No routes applied');
  });
});

describe('pin and lock patches', () => {
  it('sends only changed fields and requires a driver for a protection', () => {
    expect(buildJobPatch(job, { ...unlocked, driverPinned: true }, 'driver-4'))
      .toEqual({ patch: { id: 'stop-01', assignedDriverId: 'driver-4', driverPinned: true } });
    expect(buildJobPatch(job, { ...unlocked, lockedSequence: 3 })).toEqual({ error: 'Choose a driver before pinning or locking this job.' });
    expect(buildJobPatch(job, { ...unlocked, assignedDriverId: 'driver-1', lockedSequence: 201 }).error).toMatch(/1 to 200/);
    expect(buildJobPatch(job, unlocked, 'driver-4')).toEqual({ patch: null });
    const locked = { ...job, assignedDriverId: 'driver-1', driverPinned: true, lockedStartSeconds: 32400, lockedSequence: 1 };
    expect(buildJobPatch(locked, unlocked).patch).toEqual(clearLocksPatch('stop-01'));
    expect(diffDrivers([{ id: 'driver-1', onDuty: true, capacityPallets: 4, loadingMinutes: null } as never],
      [{ id: 'driver-1', onDuty: false, capacityPallets: 4, loadingMinutes: null }, { id: 'ghost', onDuty: false }]))
      .toEqual([{ id: 'driver-1', onDuty: false }]);
  });

  it('pins an optimized job to the effective timeline driver, not its stale stored driver', () => {
    const stale = { ...job, assignedDriverId: 'driver-1' }; // Set manually before an optimization moved it to driver-4.
    const form = jobEditorDefaults(stale);
    expect(jobFormPatch(stale, { ...form, driverPinned: true }, 'driver-4'))
      .toEqual({ patch: { id: 'stop-01', assignedDriverId: 'driver-4', driverPinned: true } });
    expect(jobFormPatch(stale, { ...form, lockedStart: '09:00:00' }, 'driver-4').patch)
      .toEqual({ id: 'stop-01', assignedDriverId: 'driver-4', lockedStartSeconds: 32400 });
    expect(jobFormPatch(stale, { ...form, driverPinned: true, driverChosen: true }, 'driver-4'))
      .toEqual({ patch: { id: 'stop-01', driverPinned: true } });
    expect(jobFormPatch(stale, form, 'driver-4')).toEqual({ patch: null });
    expect(defaultDriverFor({ ...stale, driverPinned: true }, true, 'driver-4')).toBe('driver-1');
  });

  it('keeps an untouched whole-second 32430 lock on save', () => {
    const locked = { ...job, assignedDriverId: 'driver-1', lockedStartSeconds: 32430 };
    const form = jobEditorDefaults(locked);
    expect(form.lockedStart).toBe('09:00:30');
    expect(jobFormPatch(locked, form, 'driver-1')).toEqual({ patch: null });
    expect(jobFormPatch(locked, { ...form, lockedSequence: '2' }, 'driver-1')).toEqual({ patch: { id: 'stop-01', lockedSequence: 2 } });
    expect(jobFormPatch(locked, { ...form, lockedStart: '09:15:45' }, 'driver-1').patch).toEqual({ id: 'stop-01', lockedStartSeconds: 33345 });
    expect(jobFormPatch(locked, { ...form, lockedStart: '9:15' }).error).toMatch(/HH:mm/);
  });
});

describe('planning views and colors', () => {
  it('widens the day range to a manually locked 20:00-20:15 entry', () => {
    const { start, end } = dayRange({
      drivers: [{ shiftStart: '08:00', shiftEnd: '17:00' }], routes: [],
      timeline: { day: { entries: [{ startSeconds: 72000, endSeconds: 72900 }, { startSeconds: null, endSeconds: null }] } },
    }, null);
    expect([start, end]).toEqual([7 * 3600, 21 * 3600]);
    expect(weekdayOf('2026-06-15')).toBe('Mon');
    expect(weekdayOf('2026-06-21')).toBe('Sun');
  });

  it('gives every route badge >= 4.5:1 text contrast and AA grid labels', () => {
    for (const color of ROUTE_COLORS) expect(contrastRatio(color, textOn(color))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(GRID_LABEL, MAP_BG)).toBeGreaterThanOrEqual(4.5);
  });
});
