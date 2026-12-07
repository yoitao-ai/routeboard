import { describe, expect, it } from 'vitest';
import {
  boundsOf, createProjection, decodePolyline, formatClockInput, formatClockPrecise, formatDuration, formatSeconds, mapBounds,
  parseClock, parseClockInput, routePoints, summarizeRoute,
} from './geometry';
import type { Route } from './types';

const VECTOR = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

describe('planning-day time formatting', () => {
  it('formats Singapore midnight offsets without the browser time zone', () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Singapore', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        expect(formatSeconds(32400)).toBe('09:00');
        expect(formatClockPrecise(32430)).toBe('09:00:30');
        expect(formatClockInput(32430)).toBe('09:00:30');
      }
    } finally {
      if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    }
    expect(formatSeconds(0)).toBe('00:00');
    expect(formatSeconds(86399)).toBe('23:59');
    expect(formatSeconds(null)).toBe('--:--');
    expect(formatClockPrecise(32400)).toBe('09:00');
    expect(formatDuration(5400)).toBe('1h 30m');
    expect(formatDuration(900)).toBe('15m');
  });

  it('parses HH:mm and HH:mm[:ss] strictly, keeping whole seconds', () => {
    expect(parseClock('09:00')).toBe(32400);
    expect(parseClock(' 08:45 ')).toBe(31500);
    for (const bad of ['24:00', '9:00', '09:60', '', null, '09:00:00', 'ab:cd']) expect(parseClock(bad)).toBeNull();
    expect(parseClockInput('09:00:30')).toBe(32430);
    expect(parseClockInput('09:15')).toBe(33300);
    expect(parseClockInput('')).toBeNull();
    expect(parseClockInput(formatClockInput(86399))).toBe(86399);
    expect(parseClockInput('24:00:00')).toBeNaN();
    expect(formatClockInput(null)).toBe('');
  });
});

describe('route geometry', () => {
  it('decodes the standard Google polyline vector and falls back to path when truncated', () => {
    expect(decodePolyline(VECTOR)).toEqual([
      { latitude: 38.5, longitude: -120.2 },
      { latitude: 40.7, longitude: -120.95 },
      { latitude: 43.252, longitude: -126.453 },
    ]);
    expect(() => decodePolyline('_p~iF~ps|U_')).toThrow(/Truncated/);
    const path = [{ latitude: 1.3, longitude: 103.8 }, { latitude: 1.31, longitude: 103.81 }];
    expect(routePoints({ path, encodedPolyline: null })).toBe(path);
    expect(routePoints({ path, encodedPolyline: '_p~iF~ps|U_' })).toBe(path);
    expect(routePoints({ path, encodedPolyline: VECTOR })).toHaveLength(3);
  });

  it('projects bounds north-up inside the canvas and round-trips', () => {
    const points = [
      { latitude: 1.3217, longitude: 103.7909 }, { latitude: 1.2809, longitude: 103.8422 },
      { latitude: 1.3785, longitude: 103.8487 }, { latitude: 1.3581, longitude: 103.9339 },
    ];
    const bounds = boundsOf(points, 0.1)!;
    const { project, unproject } = createProjection(bounds, 1000, 620);
    for (const point of points) {
      const { x, y } = project(point);
      expect(x > 0 && x < 1000 && y > 0 && y < 620).toBe(true);
      const back = unproject({ x, y });
      expect(back.latitude).toBeCloseTo(point.latitude, 9);
      expect(back.longitude).toBeCloseTo(point.longitude, 9);
    }
    expect(project(points[2]!).y).toBeLessThan(project(points[1]!).y);
    expect(boundsOf([])).toBeNull();
  });

  it('map bounds (and Fit) include applied and preview polylines that detour past the stops', () => {
    const state = {
      date: '2026-06-15', depot: { id: 'd', name: 'Depot', latitude: 38.5, longitude: -120.2 }, warehouses: [],
      setup: { routingMode: 'single-depot' as const }, routes: [],
      jobs: [{ id: 'stop-01', date: '2026-06-15', latitude: 40.7, longitude: -120.95 }] as never,
    };
    expect(mapBounds(state, null).minLng).toBeGreaterThan(-126.453);
    const road: Route = { driverId: 'driver-1', encodedPolyline: VECTOR, path: [], startSeconds: 0, endSeconds: 0, visits: [], legs: [] };
    const cases: Array<[Route[], { routes: Route[] } | null]> = [[[road], null], [[], { routes: [road] }]];
    for (const [routes, preview] of cases) {
      const bounds = mapBounds({ ...state, routes }, preview);
      expect(bounds.minLng).toBeLessThan(-126.453);
      expect(bounds.maxLat).toBeGreaterThan(43.252);
    }
  });

  it('summarizes legs and service time', () => {
    expect(summarizeRoute({
      startSeconds: 30000, endSeconds: 32716,
      visits: [{ jobId: 'stop-01', kind: 'delivery', startSeconds: 31500, endSeconds: 32400 }],
      legs: [{ distanceMeters: 2526, travelSeconds: 316 }, { distanceMeters: 2526, travelSeconds: 316 }],
    })).toEqual({ deliveries: 1, pickups: 0, distanceMeters: 5052, drivingSeconds: 632, serviceSeconds: 900, startSeconds: 30000, endSeconds: 32716 });
  });
});
