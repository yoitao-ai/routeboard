/**
 * Pure time and geometry helpers shared by the map, the timeline, and the tests.
 * Nothing here touches the DOM or the browser clock.
 */

const pad = value => String(value).padStart(2, '0');

/**
 * Formats an offset from midnight on the Singapore planning date as HH:mm.
 * The offset is printed as-is, so the browser time zone never shifts it.
 */
export function formatSeconds(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--:--';
  const minutes = Math.floor(seconds / 60);
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Parses HH:mm (00:00-23:59) into seconds from midnight, or null when invalid. */
export function parseClock(text) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? '').trim());
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 : null;
}

/** Formats a whole-second offset as HH:mm:ss for a time input with step=1, so 09:00:30 round-trips exactly. */
export function formatClockInput(seconds) {
  if (!Number.isFinite(seconds)) return '';
  return `${formatSeconds(seconds)}:${pad(Math.floor(seconds) % 60)}`;
}

/** Parses HH:mm or HH:mm:ss from a time input into whole seconds; '' is null, anything else is NaN. */
export function parseClockInput(text) {
  const value = String(text ?? '').trim();
  if (value === '') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0) : NaN;
}

/** Formats a duration in seconds as "2h 05m" or "45m". */
export function formatDuration(seconds) {
  const minutes = Math.round(Math.max(0, seconds) / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${pad(minutes % 60)}m` : `${minutes}m`;
}

/** Formats meters as kilometers with one decimal place. */
export const formatKm = meters => `${(meters / 1000).toFixed(1)} km`;

/** Decodes a Google Encoded Polyline (precision 5) into latitude/longitude points. */
export function decodePolyline(encoded) {
  const points = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte;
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

/** Returns the drawable points of a route: decoded road geometry when present, else the path. */
export function routePoints(route) {
  if (route.encodedPolyline) {
    try {
      const decoded = decodePolyline(route.encodedPolyline);
      if (decoded.length > 1) return decoded;
    } catch {
      // Fall back to the straight-line path when the geometry is malformed.
    }
  }
  return route.path ?? [];
}

/** Bounding box of points, padded by a ratio of its span (with a minimum span for single points). */
export function boundsOf(points, padRatio = 0.08) {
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

/**
 * Equirectangular projection that fits bounds into a width x height box, keeping the aspect ratio.
 * Longitude is scaled by cos(mid-latitude), which is accurate at city scale.
 */
export function createProjection(bounds, width, height) {
  const kx = Math.cos(((bounds.minLat + bounds.maxLat) / 2) * Math.PI / 180);
  const spanX = (bounds.maxLng - bounds.minLng) * kx;
  const spanY = bounds.maxLat - bounds.minLat;
  const scale = Math.min(width / spanX, height / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  return {
    scale,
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
export function summarizeRoute(route) {
  const deliveries = route.visits.filter(visit => visit.kind === 'delivery').length;
  const distanceMeters = route.legs.reduce((sum, leg) => sum + leg.distanceMeters, 0);
  const drivingSeconds = route.legs.reduce((sum, leg) => sum + leg.travelSeconds, 0);
  const serviceSeconds = route.visits.reduce((sum, visit) => sum + visit.endSeconds - visit.startSeconds, 0);
  return {
    deliveries, pickups: route.visits.length - deliveries, distanceMeters, drivingSeconds, serviceSeconds,
    startSeconds: route.startSeconds, endSeconds: route.endSeconds,
  };
}
