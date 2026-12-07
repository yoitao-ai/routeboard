/**
 * Pure time and geometry helpers shared by the map, the timeline, and the tests.
 * Nothing here touches the DOM or the browser clock.
 */
import type { Point, Route, StateResponse, Proposal } from './types';

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * Formats an offset from midnight on the Singapore planning date as HH:mm (32400 -> 09:00).
 * The offset is printed as-is, so the browser time zone never shifts it.
 */
export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--:--';
  const minutes = Math.floor(seconds / 60);
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Like formatSeconds, but keeps whole seconds when present (32430 -> 09:00:30) so a lock is shown exactly. */
export function formatClockPrecise(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--:--';
  const rest = Math.floor(seconds) % 60;
  return rest ? `${formatSeconds(seconds)}:${pad(rest)}` : formatSeconds(seconds);
}

/** Parses HH:mm (00:00-23:59) into seconds from midnight, or null when invalid. */
export function parseClock(text: string | null | undefined): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? '').trim());
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 : null;
}

/** Formats a whole-second offset as HH:mm:ss for a time input with step=1, so 09:00:30 round-trips exactly. */
export function formatClockInput(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const whole = Math.floor(seconds);
  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
}

/** Parses HH:mm or HH:mm:ss from a time input into whole seconds; '' is null, anything else is NaN. */
export function parseClockInput(text: string | null | undefined): number | null {
  const value = String(text ?? '').trim();
  if (value === '') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0) : Number.NaN;
}

/** Formats a duration in seconds as "2h 05m" or "45m". */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${pad(minutes % 60)}m` : `${minutes}m`;
}

/** Formats meters as kilometers with one decimal place. */
export const formatKm = (meters: number) => `${(meters / 1000).toFixed(1)} km`;

/** Decodes a Google Encoded Polyline (precision 5) into latitude/longitude points. Throws when truncated. */
export function decodePolyline(encoded: string): Point[] {
  const points: Point[] = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new Error('Truncated encoded polyline.');
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    latitude += next();
    longitude += next();
    points.push({ latitude: latitude / 1e5, longitude: longitude / 1e5 });
  }
  return points;
}

/** Drawable points of a route: decoded road geometry when present and valid, else the straight-line path. */
export function routePoints(route: Pick<Route, 'encodedPolyline' | 'path'>): Point[] {
  if (route.encodedPolyline) {
    try {
      const decoded = decodePolyline(route.encodedPolyline);
      if (decoded.length > 1) return decoded;
    } catch {
      // Malformed geometry falls back to the path below.
    }
  }
  return route.path ?? [];
}

export interface Bounds { minLat: number; maxLat: number; minLng: number; maxLng: number }

/** Bounding box of points, padded by a ratio of its span (with a minimum span for single points). */
export function boundsOf(points: Point[], padRatio = 0.08): Bounds | null {
  if (!points.length) return null;
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const { latitude, longitude } of points) {
    minLat = Math.min(minLat, latitude); maxLat = Math.max(maxLat, latitude);
    minLng = Math.min(minLng, longitude); maxLng = Math.max(maxLng, longitude);
  }
  const latPad = Math.max(maxLat - minLat, 0.01) * padRatio;
  const lngPad = Math.max(maxLng - minLng, 0.01) * padRatio;
  return { minLat: minLat - latPad, maxLat: maxLat + latPad, minLng: minLng - lngPad, maxLng: maxLng + lngPad };
}

type MapInput = Pick<StateResponse, 'date' | 'depot' | 'warehouses' | 'jobs' | 'routes'> & { setup: Pick<StateResponse['setup'], 'routingMode'> };

/**
 * Bounds of everything the map draws: depot, visible warehouses, the day's stops, and the applied and
 * preview route geometry (decoded road polylines can detour outside the stops). Fit uses these bounds.
 */
export function mapBounds(state: MapInput, preview: Pick<Proposal, 'routes'> | null): Bounds {
  const warehouses = state.setup.routingMode === 'multi-warehouse' ? state.warehouses : [];
  const stops = state.jobs.filter(job => job.date === state.date);
  const routes = [...state.routes, ...(preview?.routes ?? [])].flatMap(routePoints);
  return boundsOf([state.depot, ...warehouses, ...stops, ...routes], 0.12)!;
}

export interface Projection {
  project: (point: Point) => { x: number; y: number };
  unproject: (point: { x: number; y: number }) => Point;
}

/**
 * Equirectangular projection that fits bounds into a width x height box, keeping the aspect ratio.
 * Longitude is scaled by cos(mid-latitude), which is accurate at city scale.
 */
export function createProjection(bounds: Bounds, width: number, height: number): Projection {
  const kx = Math.cos(((bounds.minLat + bounds.maxLat) / 2) * Math.PI / 180);
  const spanX = (bounds.maxLng - bounds.minLng) * kx;
  const spanY = bounds.maxLat - bounds.minLat;
  const scale = Math.min(width / spanX, height / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  return {
    project: ({ latitude, longitude }) => ({
      x: offsetX + (longitude - bounds.minLng) * kx * scale,
      y: offsetY + (bounds.maxLat - latitude) * scale,
    }),
    unproject: ({ x, y }) => ({
      latitude: bounds.maxLat - (y - offsetY) / scale,
      longitude: bounds.minLng + (x - offsetX) / (kx * scale),
    }),
  };
}

/** Aggregates the numbers dispatchers read in a route summary. */
export function summarizeRoute(route: Pick<Route, 'visits' | 'legs' | 'startSeconds' | 'endSeconds'>) {
  const deliveries = route.visits.filter(visit => visit.kind === 'delivery').length;
  return {
    deliveries,
    pickups: route.visits.length - deliveries,
    distanceMeters: route.legs.reduce((sum, leg) => sum + leg.distanceMeters, 0),
    drivingSeconds: route.legs.reduce((sum, leg) => sum + leg.travelSeconds, 0),
    serviceSeconds: route.visits.reduce((sum, visit) => sum + visit.endSeconds - visit.startSeconds, 0),
    startSeconds: route.startSeconds,
    endSeconds: route.endSeconds,
  };
}
