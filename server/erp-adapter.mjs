import { DEFAULT_SETUP, isRecord, requirePlanning, validatePlanningState } from '../shared/domain.mjs';
import { createSandboxData } from '../shared/sandbox-data.mjs';
import { readUpstreamJson } from './http-json.mjs';

const select = (record, fields) => Object.fromEntries(fields.map(field => [field, record[field]]));
const locationFields = ['id', 'name', 'latitude', 'longitude'];
const driverFields = ['id', 'name', 'onDuty', 'vehicleClass', 'capacityPallets', 'shiftStart', 'shiftEnd'];
const jobFields = [...locationFields, 'date', 'pallets', 'minVehicleClass', 'windowStart', 'windowEnd'];

export function normalizeErpSnapshot(input) {
  requirePlanning(isRecord(input) && isRecord(input.depot), 'ERP snapshot is missing its depot.');
  for (const collection of ['warehouses', 'drivers', 'jobs']) {
    requirePlanning(Array.isArray(input[collection]) && input[collection].every(isRecord), `Invalid ERP ${collection}.`);
  }
  const setup = input.setup ?? {};
  requirePlanning(isRecord(setup) && (setup.costs === undefined || isRecord(setup.costs)), 'Invalid ERP planning setup.');
  return validatePlanningState({
    date: input.date,
    depot: select(input.depot, locationFields),
    warehouses: input.warehouses.map(warehouse => select(warehouse, locationFields)),
    drivers: input.drivers.map(driver => ({
      ...select(driver, driverFields), loadingMinutes: driver.loadingMinutes ?? null,
    })),
    jobs: input.jobs.map(job => ({
      ...select(job, jobFields),
      warehouseId: job.warehouseId ?? null, assignedDriverId: job.assignedDriverId ?? null,
      driverPinned: job.driverPinned ?? false, lockedStartSeconds: job.lockedStartSeconds ?? null,
      lockedSequence: job.lockedSequence ?? null,
    })),
    setup: Object.fromEntries(Object.entries(DEFAULT_SETUP).map(([key, value]) =>
      [key, key === 'costs'
        ? Object.fromEntries(Object.entries(value).map(([cost, amount]) => [cost, setup.costs?.[cost] ?? amount]))
        : setup[key] ?? value])),
  });
}

export async function loadPlanningData(config, fetcher = fetch) {
  if (config.mode === 'sandbox') return createSandboxData();
  try {
    const response = await fetcher(config.erpUrl, {
      headers: { Accept: 'application/json', ...(config.erpAccessToken ? { Authorization: `Bearer ${config.erpAccessToken}` } : {}) },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('ERP request failed.');
    }
    return normalizeErpSnapshot(await readUpstreamJson(response, 2 * 1024 * 1024));
  } catch {
    throw new Error('Could not load a valid ERP planning snapshot.');
  }
}
