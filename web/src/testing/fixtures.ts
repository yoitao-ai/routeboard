/** Small contract-shaped fixtures and a controllable fake API for component and controller tests. */
import { vi } from 'vitest';
import { ApiError, type Api } from '../lib/api';
import type { HealthResponse, Job, PrepareResponse, Proposal, StateResponse, TimelineEntry } from '../lib/types';

export const BASIS = 'a'.repeat(64);
const WEEK = ['2026-06-15', '2026-06-16', '2026-06-17', '2026-06-18', '2026-06-19', '2026-06-20', '2026-06-21'];

const job = (id: string, name: string, latitude: number, longitude: number, extra: Partial<Job> = {}): Job => ({
  id, name, date: '2026-06-15', latitude, longitude, pallets: 1, minVehicleClass: 'small', warehouseId: 'west',
  windowStart: '08:00', windowEnd: '21:00', assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
  ...extra,
});

export function makeState(overrides: Partial<StateResponse> = {}, entries?: TimelineEntry[]): StateResponse {
  const jobs = [job('stop-01', 'Fernhill Pantry', 1.3185, 103.8134), job('stop-02', 'Cobalt Deli', 1.3001, 103.85)];
  const dayEntries = entries ?? jobs.map(item => ({ jobId: item.id, driverId: null, startSeconds: null, endSeconds: null, source: 'unassigned' as const }));
  const date = overrides.date ?? '2026-06-15';
  return {
    date,
    depot: { id: 'harborline', name: 'Harborline Provisions', latitude: 1.3217, longitude: 103.7909 },
    warehouses: [{ id: 'west', name: 'Harborline West Warehouse', latitude: 1.3231, longitude: 103.7558 }],
    drivers: [
      { id: 'driver-1', name: 'Mira Vale', onDuty: true, vehicleClass: 'small', capacityPallets: 4, shiftStart: '08:00', shiftEnd: '16:30', loadingMinutes: null },
      { id: 'driver-2', name: 'Theo Marsh', onDuty: true, vehicleClass: 'medium', capacityPallets: 8, shiftStart: '08:00', shiftEnd: '17:00', loadingMinutes: null },
    ],
    jobs,
    setup: { routingMode: 'single-depot', loadingMinutes: 20, pickupMinutes: 10, unloadingMinutes: 15, costs: { perHour: 30, perKilometer: 1.2, fixedVehicle: 5, unassignedPenalty: 500 } },
    basis: BASIS,
    routes: [],
    solverMode: null,
    timeline: { day: { date, entries: dayEntries }, week: WEEK.map(day => ({ date: day, entries: day === date ? dayEntries : [] })) },
    ...overrides,
  };
}

export const health = (solvers: Partial<HealthResponse['solvers']> = {}): HealthResponse => ({
  ok: true, mode: 'sandbox', nodeVersion: '22.19.0',
  solvers: { 'sandbox-heuristic': true, 'google-validate': false, 'google-live': false, ...solvers },
});

export const prepared = (basis = BASIS): PrepareResponse => ({
  date: '2026-06-15', routingMode: 'single-depot', solvingMode: 'DEFAULT_SOLVE', basis, canRun: true, excludedJobs: [], warnings: [],
  estimate: { estimatedApiCalls: 1, shipmentCount: 2, vehicleCount: 2, tier: 'fleet-routing', tierNote: 'Preview reports no charges.' },
});

export const proposal = (basis = BASIS): Proposal => ({
  proposalId: '00000000-0000-4000-8000-000000000000', basis, date: '2026-06-15', solverMode: 'sandbox-heuristic',
  routes: [{
    driverId: 'driver-1', startSeconds: 30000, endSeconds: 34000,
    visits: [{ jobId: 'stop-01', kind: 'delivery', startSeconds: 31500, endSeconds: 32400 }],
    legs: [{ distanceMeters: 2526, travelSeconds: 316 }, { distanceMeters: 2526, travelSeconds: 316 }],
    path: [{ latitude: 1.3217, longitude: 103.7909 }, { latitude: 1.3185, longitude: 103.8134 }, { latitude: 1.3217, longitude: 103.7909 }],
    encodedPolyline: null,
  }],
  unassignedJobs: [], excludedJobs: [],
});

/** A promise you resolve or reject from the test, to hold a request in flight. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

export const apiError = (status: number, code: string, message: string) => new ApiError(status, code, message);

/** A fake API whose methods are typed vi.fn spies with sensible defaults. */
export function fakeApi(state = makeState()) {
  return {
    health: vi.fn<Api['health']>(async () => health()),
    state: vi.fn<Api['state']>(async () => state),
    reset: vi.fn<Api['reset']>(async () => state),
    patch: vi.fn<Api['patch']>(async () => state),
    prepare: vi.fn<Api['prepare']>(async () => prepared(state.basis)),
    run: vi.fn<Api['run']>(async () => ({ proposal: proposal(state.basis) })),
    apply: vi.fn<Api['apply']>(async () => ({ ...state, basis: 'b'.repeat(64) })),
  } satisfies Api;
}
