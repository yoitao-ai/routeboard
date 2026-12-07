/**
 * Interactive SVG route map: depot, warehouses, numbered stops, applied routes (solid) and an
 * unapplied preview proposal (dashed). Pan with drag, zoom with the wheel or the +/- controls.
 */
import { entriesByJob, jobsForDay, previewVisits } from './api.mjs';
import { mount, s, textOn } from './dom.mjs';
import { boundsOf, createProjection, routePoints } from './geometry.mjs';

const WIDTH = 1000;
const HEIGHT = 620;
const GRID_STEPS = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1];

/**
 * Geographic bounds of everything the map draws: depot, visible warehouses, the day's stops, and the
 * applied and preview route geometry (decoded road polylines can detour outside the stops).
 */
export function mapBounds(state, preview) {
  const warehouses = state.setup.routingMode === 'multi-warehouse' ? state.warehouses : [];
  const routes = [...state.routes, ...(preview?.routes ?? [])].flatMap(routePoints);
  return boundsOf([state.depot, ...warehouses, ...jobsForDay(state), ...routes], 0.12);
}

const polyline = points => points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

export function createRouteMap(svg) {
  let ctx = null;
  let view = { k: 1, x: 0, y: 0 };
  let dragged = false;
  svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);

  const toSvg = event => {
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    return point.matrixTransform(svg.getScreenCTM().inverse());
  };

  function zoomAt(factor, cx = WIDTH / 2, cy = HEIGHT / 2) {
    const k = Math.min(16, Math.max(0.6, view.k * factor));
    const applied = k / view.k;
    view = { k, x: cx - (cx - view.x) * applied, y: cy - (cy - view.y) * applied };
    draw();
  }

  svg.addEventListener('wheel', event => {
    event.preventDefault();
    const { x, y } = toSvg(event);
    zoomAt(Math.exp(-event.deltaY * 0.0015), x, y);
  }, { passive: false });

  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const start = toSvg(event);
    const origin = { ...view };
    dragged = false;
    const move = moveEvent => {
      const point = toSvg(moveEvent);
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      if (!dragged) svg.setPointerCapture(event.pointerId); // Capture late so plain clicks still reach markers.
      dragged = true;
      view = { ...origin, x: origin.x + dx, y: origin.y + dy };
      draw();
    };
    const up = () => {
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.removeEventListener('pointercancel', up);
      svg.classList.remove('is-panning');
    };
    svg.classList.add('is-panning');
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
  });

  const select = selection => () => {
    if (!dragged) ctx.onSelect(selection);
  };

  function gridLines(base, screen) {
    const corners = [base.unproject({ x: -view.x / view.k, y: -view.y / view.k }),
      base.unproject({ x: (WIDTH - view.x) / view.k, y: (HEIGHT - view.y) / view.k })];
    const [north, south] = [corners[0].latitude, corners[1].latitude];
    const [west, east] = [corners[0].longitude, corners[1].longitude];
    const step = GRID_STEPS.find(value => (east - west) / value <= 10) ?? 1;
    const digits = Math.max(0, Math.ceil(-Math.log10(step)));
    const lines = [];
    for (let lng = Math.ceil(west / step) * step; lng <= east; lng += step) {
      const { x } = screen({ latitude: north, longitude: lng });
      lines.push(s('line', { class: 'grid-line', x1: x, x2: x, y1: 0, y2: HEIGHT }),
        s('text', { class: 'grid-label', x: x + 5, y: HEIGHT - 10 }, `${lng.toFixed(digits)}°E`));
    }
    for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
      const { y } = screen({ latitude: lat, longitude: west });
      if (y < 18) continue; // Keep the label inside the canvas.
      lines.push(s('line', { class: 'grid-line', x1: 0, x2: WIDTH, y1: y, y2: y }),
        s('text', { class: 'grid-label', x: 8, y: y - 6 }, `${lat.toFixed(digits)}°N`));
    }
    return lines;
  }

  function draw() {
    if (!ctx) return;
    const { state, preview, selection, colorOf } = ctx;
    const jobs = jobsForDay(state);
    const warehouses = state.setup.routingMode === 'multi-warehouse' ? state.warehouses : [];
    const base = createProjection(mapBounds(state, preview), WIDTH, HEIGHT);
    const screen = point => {
      const { x, y } = base.project(point);
      return { x: x * view.k + view.x, y: y * view.k + view.y };
    };
    const entries = entriesByJob(state);
    const proposed = previewVisits(preview);
    const focus = selection.driverId;
    const dim = driverId => (focus && driverId !== focus ? 'is-dimmed' : null);

    const applied = state.routes.map(route => s('polyline', {
      class: ['route', dim(route.driverId), focus === route.driverId && 'is-focused'],
      points: polyline(routePoints(route).map(screen)), stroke: colorOf(route.driverId),
      onclick: select({ driverId: route.driverId, jobId: null }),
    }, s('title', null, `Applied route · ${state.drivers.find(d => d.id === route.driverId)?.name ?? route.driverId}`)));

    const previewLayer = (preview?.routes ?? []).flatMap(route => {
      const points = polyline(routePoints(route).map(screen));
      return [
        s('polyline', { class: ['preview-halo', dim(route.driverId)], points }),
        s('polyline', {
          class: ['preview-route', dim(route.driverId)], points, stroke: colorOf(route.driverId),
          onclick: select({ driverId: route.driverId, jobId: null, source: 'preview' }),
        }, s('title', null, `Preview proposal · ${state.drivers.find(d => d.id === route.driverId)?.name ?? route.driverId}`)),
      ];
    });

    const depot = screen(state.depot);
    const sites = [
      s('g', { class: 'site site-depot', transform: `translate(${depot.x} ${depot.y})` },
        s('rect', { x: -14, y: -14, width: 28, height: 28, rx: 4 }),
        s('text', { y: 5 }, 'D'),
        s('title', null, `Depot · ${state.depot.name}`)),
      ...warehouses.map(warehouse => {
        const { x, y } = screen(warehouse);
        return s('g', { class: 'site site-warehouse', transform: `translate(${x} ${y})` },
          s('rect', { x: -12, y: -12, width: 24, height: 24, transform: 'rotate(45)' }),
          s('text', { y: 4 }, 'W'),
          s('title', null, `Warehouse · ${warehouse.name}`));
      }),
    ];

    const stops = jobs.map((job, index) => {
      const { x, y } = screen(job);
      const entry = entries.get(job.id);
      const visit = proposed.get(job.id);
      const driverId = entry?.driverId ?? null;
      const selected = selection.jobId === job.id;
      const owner = visit?.driverId ?? driverId;
      return s('g', {
        class: ['stop', driverId ? 'is-assigned' : 'is-unassigned', selected && 'is-selected', dim(owner)],
        transform: `translate(${x} ${y})`, tabindex: 0, role: 'button', dataset: { focusKey: `map-stop:${job.id}` },
        'aria-label': `Stop ${index + 1}, ${job.name}`,
        onclick: select({ driverId: owner, jobId: job.id }),
        onkeydown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); ctx.onSelect({ driverId: owner, jobId: job.id }); } },
      },
      visit ? s('circle', { class: 'stop-preview-ring', r: 21, stroke: colorOf(visit.driverId) }) : null,
      s('circle', { class: 'stop-dot', r: 14, style: driverId ? { fill: colorOf(driverId) } : {} }),
      s('text', { class: 'stop-number', y: 5, style: driverId ? { fill: textOn(colorOf(driverId)) } : {} }, String(index + 1)),
      selected ? s('text', { class: 'stop-name', x: 26, y: 5 }, job.name) : null,
      s('title', null, `${index + 1}. ${job.name} (${job.id})`));
    });

    mount(svg,
      s('rect', { class: 'map-bg', width: WIDTH, height: HEIGHT, onclick: select({ driverId: null, jobId: null }) }),
      s('g', { class: 'grid' }, gridLines(base, screen)),
      s('g', { class: 'layer-applied' }, applied),
      s('g', { class: 'layer-preview' }, previewLayer),
      s('g', { class: 'layer-sites' }, sites),
      s('g', { class: 'layer-stops' }, stops));
  }

  return {
    render(next) { ctx = next; draw(); },
    fit() { view = { k: 1, x: 0, y: 0 }; draw(); },
    zoomIn: () => zoomAt(1.4),
    zoomOut: () => zoomAt(1 / 1.4),
  };
}
