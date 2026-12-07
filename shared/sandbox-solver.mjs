import { deliveryWindow, driverIsFixed, palletUnits, requirePlanning, shiftBounds } from './domain.mjs';
import { routePath, validateRoutes } from './optimizer.mjs';

export const SANDBOX_SOLVER = 'sandbox-heuristic';

function estimateLeg(from, to) {
  const radians = Math.PI / 180;
  const lat = (to.latitude - from.latitude) * radians;
  const lon = (to.longitude - from.longitude) * radians;
  const arc = Math.sin(lat / 2) ** 2 + Math.cos(from.latitude * radians)
    * Math.cos(to.latitude * radians) * Math.sin(lon / 2) ** 2;
  const distanceMeters = Math.round(12_742_000 * Math.asin(Math.sqrt(Math.min(1, arc))));
  return { distanceMeters, travelSeconds: Math.ceil(distanceMeters / 8) };
}

function simulate(state, driver, items, legsBetween) {
  const { setup, depot } = state;
  const { departure, end } = shiftBounds(driver, setup);
  const capacity = palletUnits(driver.capacityPallets);
  if (setup.routingMode === 'single-depot' && items.reduce((sum, item) => sum + palletUnits(item.job.pallets), 0) > capacity) {
    return null;
  }

  let time = departure;
  let point = depot;
  let rank = 0;
  const visits = [];
  const legs = [];

  for (const { job, warehouse } of items) {
    if (job.lockedSequence !== null) {
      if (job.lockedSequence <= rank) return null;
      rank = job.lockedSequence;
    }
    if (warehouse) {
      const leg = legsBetween(point, warehouse);
      const startSeconds = Math.round((time + leg.travelSeconds) * 1000) / 1000;
      time = Math.round((startSeconds + setup.pickupMinutes * 60) * 1000) / 1000;
      visits.push({ jobId: job.id, kind: 'pickup', startSeconds, endSeconds: time });
      legs.push(leg);
      point = warehouse;
    }

    const leg = legsBetween(point, job);
    const window = deliveryWindow(job);
    const startSeconds = Math.max(Math.round((time + leg.travelSeconds) * 1000) / 1000, window.start);
    if (startSeconds > window.end) return null;
    time = Math.round((startSeconds + setup.unloadingMinutes * 60) * 1000) / 1000;
    visits.push({ jobId: job.id, kind: 'delivery', startSeconds, endSeconds: time });
    legs.push(leg);
    point = job;
  }

  const returnLeg = legsBetween(point, depot);
  const endSeconds = Math.round((time + returnLeg.travelSeconds) * 1000) / 1000;
  if (endSeconds > end) return null;
  legs.push(returnLeg);
  const distance = legs.reduce((sum, leg) => sum + leg.distanceMeters, 0);
  const cost = (endSeconds - departure) * setup.costs.perHour / 3600
    + distance * setup.costs.perKilometer / 1000 + setup.costs.fixedVehicle;
  return { driverId: driver.id, startSeconds: departure, endSeconds, visits, legs, cost };
}

export function solveSandbox(plan) {
  requirePlanning(plan.canRun, 'Resolve planning exclusions before running a preview.');
  const routesByDriver = new Map();
  const unassignedJobs = [];
  const distances = new Map();
  function legsBetween(from, to) {
    const key = `${from.latitude},${from.longitude}/${to.latitude},${to.longitude}`;
    if (!distances.has(key)) distances.set(key, estimateLeg(from, to));
    return distances.get(key);
  }
  const ordered = [...plan.jobs].sort((a, b) =>
    Number(driverIsFixed(b.job)) - Number(driverIsFixed(a.job))
    || deliveryWindow(a.job).end - deliveryWindow(b.job).end
    || a.allowed.length - b.allowed.length
    || b.job.pallets - a.job.pallets
    || a.job.id.localeCompare(b.job.id, 'en'));

  for (const item of ordered) {
    let best = null;
    for (const driver of plan.drivers) {
      if (!item.allowed.includes(driver.id)) continue;
      const prior = routesByDriver.get(driver.id);
      const previousItems = prior?.items ?? [];
      for (let index = 0; index <= previousItems.length; index++) {
        const items = previousItems.toSpliced(index, 0, item);
        const route = simulate(plan.state, driver, items, legsBetween);
        if (!route) continue;
        const addedCost = route.cost - (prior?.route.cost ?? 0);
        if (!best || addedCost < best.addedCost) best = { items, route, addedCost };
      }
    }
    if (best) {
      routesByDriver.set(best.route.driverId, best);
    } else {
      requirePlanning(!driverIsFixed(item.job), `Local Sandbox Preview Solver could not place required job ${item.job.id}.`);
      unassignedJobs.push({ jobId: item.job.id, reason: 'SANDBOX_NO_FEASIBLE_INSERTION' });
    }
  }

  const routes = Array.from(routesByDriver.values(), ({ route }) => {
    const { cost, ...schedule } = route;
    return { ...schedule, path: routePath(plan, route.visits), encodedPolyline: null };
  });
  validateRoutes(plan, routes, unassignedJobs);
  return { solverMode: SANDBOX_SOLVER, routes, unassignedJobs };
}
