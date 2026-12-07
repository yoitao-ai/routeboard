/**
 * Interactive SVG route map: depot, warehouses, numbered stops, applied routes (solid) and an unapplied
 * preview proposal (dashed). Drag to pan, wheel or +/- to zoom, Fit to show every stop and route polyline.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { DIMMED_MARKER, GRID_LABEL, MAP_BG, textOn } from '../../lib/colors';
import { createProjection, mapBounds, routePoints } from '../../lib/geometry';
import { entriesByJob, jobsForDay, previewVisits } from '../../lib/planning';
import type { Point, Proposal, StateResponse } from '../../lib/types';
import type { Selection } from '../../hooks/useDispatchController';

const WIDTH = 1000;
const HEIGHT = 620;
const GRID_STEPS = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1];
const IDENTITY = { k: 1, x: 0, y: 0 };
const INK = '#14202E';

interface Props {
  state: StateResponse;
  preview: Proposal | null;
  selection: Selection;
  colorOf: (id: string | null) => string;
  onSelect: (selection: Selection) => void;
}

const polyline = (points: Array<{ x: number; y: number }>) => points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

export function RouteMapSvg({ state, preview, selection, colorOf, onSelect }: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState(IDENTITY);
  const drag = useRef<{ start: { x: number; y: number }; origin: typeof IDENTITY; pointerId: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const base = useMemo(() => createProjection(mapBounds(state, preview), WIDTH, HEIGHT), [state, preview]);

  const toSvg = (clientX: number, clientY: number) => {
    const matrix = svg.current?.getScreenCTM?.();
    if (!matrix) return { x: clientX, y: clientY };
    const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return { x: point.x, y: point.y };
  };

  const zoomAt = (factor: number, cx = WIDTH / 2, cy = HEIGHT / 2) => setView(current => {
    const k = Math.min(16, Math.max(0.6, current.k * factor));
    const ratio = k / current.k;
    return { k, x: cx - (cx - current.x) * ratio, y: cy - (cy - current.y) * ratio };
  });

  // React wheel listeners are passive; zooming must stop the page from scrolling.
  useEffect(() => {
    const node = svg.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { x, y } = toSvg(event.clientX, event.clientY);
      zoomAt(Math.exp(-event.deltaY * 0.0015), x, y);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    dragged.current = false;
    drag.current = { start: toSvg(event.clientX, event.clientY), origin: view, pointerId: event.pointerId, moved: false };
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const current = drag.current;
    if (!current) return;
    const point = toSvg(event.clientX, event.clientY);
    const dx = point.x - current.start.x;
    const dy = point.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    if (!current.moved) svg.current?.setPointerCapture?.(current.pointerId); // Capture late so plain clicks reach markers.
    current.moved = true;
    dragged.current = true;
    setView({ ...current.origin, x: current.origin.x + dx, y: current.origin.y + dy });
  };
  const endDrag = () => { drag.current = null; };

  const screen = (point: Point) => {
    const { x, y } = base.project(point);
    return { x: x * view.k + view.x, y: y * view.k + view.y };
  };
  const select = (next: Selection) => () => { if (!dragged.current) onSelect(next); };
  const focus = selection.driverId;
  const dimmed = (driverId: string | null) => !!focus && driverId !== focus;
  // Only route lines fade; interactive stop markers switch to a neutral badge that keeps >= 4.5:1 text contrast.
  const opacity = (driverId: string | null) => (dimmed(driverId) ? 0.14 : 1);
  const driverName = (id: string) => state.drivers.find(driver => driver.id === id)?.name ?? id;

  const grid = () => {
    const nw = base.unproject({ x: -view.x / view.k, y: -view.y / view.k });
    const se = base.unproject({ x: (WIDTH - view.x) / view.k, y: (HEIGHT - view.y) / view.k });
    const step = GRID_STEPS.find(value => (se.longitude - nw.longitude) / value <= 10) ?? 1;
    const digits = Math.max(0, Math.ceil(-Math.log10(step)));
    const lines = [];
    for (let lng = Math.ceil(nw.longitude / step) * step; lng <= se.longitude; lng += step) {
      const { x } = screen({ latitude: nw.latitude, longitude: lng });
      lines.push(<g key={`x${lng.toFixed(digits)}`}>
        <line x1={x} x2={x} y1={0} y2={HEIGHT} stroke="#E4E8EE" />
        <text x={x + 5} y={HEIGHT - 10} fill={GRID_LABEL} fontSize={13} fontFamily="var(--font-mono)">{lng.toFixed(digits)}°E</text>
      </g>);
    }
    for (let lat = Math.ceil(se.latitude / step) * step; lat <= nw.latitude; lat += step) {
      const { y } = screen({ latitude: lat, longitude: nw.longitude });
      if (y < 18) continue; // Keep the label inside the canvas.
      lines.push(<g key={`y${lat.toFixed(digits)}`}>
        <line x1={0} x2={WIDTH} y1={y} y2={y} stroke="#E4E8EE" />
        <text x={8} y={y - 6} fill={GRID_LABEL} fontSize={13} fontFamily="var(--font-mono)">{lat.toFixed(digits)}°N</text>
      </g>);
    }
    return lines;
  };

  const entries = entriesByJob(state);
  const proposed = previewVisits(preview);
  const warehouses = state.setup.routingMode === 'multi-warehouse' ? state.warehouses : [];
  const depot = screen(state.depot);
  const line = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

  return (
    <div className="relative">
      <svg ref={svg} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="region"
        aria-label="Route map with depot, warehouses, routes, and selectable stop markers"
        className="block aspect-[1000/620] h-auto w-full cursor-grab touch-none select-none active:cursor-grabbing"
        style={{ background: MAP_BG }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
        <rect width={WIDTH} height={HEIGHT} fill="transparent" onClick={select({ driverId: null, jobId: null })} />
        <g>{grid()}</g>
        <g>
          {state.routes.map(route => (
            <polyline key={route.driverId} {...line} points={polyline(routePoints(route).map(screen))} stroke={colorOf(route.driverId)}
              strokeWidth={focus === route.driverId ? 8 : 5} opacity={opacity(route.driverId)} className="cursor-pointer"
              onClick={select({ driverId: route.driverId, jobId: null })}>
              <title>Applied route · {driverName(route.driverId)}</title>
            </polyline>
          ))}
        </g>
        <g>
          {(preview?.routes ?? []).map(route => {
            const points = polyline(routePoints(route).map(screen));
            return (
              <g key={route.driverId} opacity={opacity(route.driverId)}>
                <polyline {...line} points={points} stroke="#FFFFFF" strokeWidth={11} opacity={0.85} />
                <polyline {...line} points={points} stroke={colorOf(route.driverId)} strokeWidth={4.5} strokeDasharray="12 8"
                  className="cursor-pointer" data-layer="preview" onClick={select({ driverId: route.driverId, jobId: null })}>
                  <title>Preview proposal · {driverName(route.driverId)}</title>
                </polyline>
              </g>
            );
          })}
        </g>
        <g>
          <g transform={`translate(${depot.x} ${depot.y})`}>
            <rect x={-14} y={-14} width={28} height={28} rx={4} fill={INK} stroke="#FFFFFF" strokeWidth={2} />
            <text y={5} fill="#FFFFFF" textAnchor="middle" fontSize={15} fontWeight={700} fontFamily="var(--font-mono)">D</text>
            <title>Depot · {state.depot.name}</title>
          </g>
          {warehouses.map(warehouse => {
            const { x, y } = screen(warehouse);
            return (
              <g key={warehouse.id} transform={`translate(${x} ${y})`}>
                <rect x={-12} y={-12} width={24} height={24} transform="rotate(45)" fill="#FFFFFF" stroke={INK} strokeWidth={2} />
                <text y={4} fill={INK} textAnchor="middle" fontSize={12} fontWeight={700} fontFamily="var(--font-mono)">W</text>
                <title>Warehouse · {warehouse.name}</title>
              </g>
            );
          })}
        </g>
        <g>
          {jobsForDay(state).map((job, index) => {
            const { x, y } = screen(job);
            const driverId = entries.get(job.id)?.driverId ?? null;
            const visit = proposed.get(job.id);
            const owner = visit?.driverId ?? driverId;
            const selected = selection.jobId === job.id;
            const muted = dimmed(owner);
            const fill = muted ? DIMMED_MARKER.fill : driverId ? colorOf(driverId) : '#FFFFFF';
            const ring = muted ? DIMMED_MARKER.stroke : selected || !driverId ? INK : '#FFFFFF';
            const activate = (event: KeyboardEvent) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onSelect({ driverId: owner, jobId: job.id });
            };
            return (
              <g key={job.id} transform={`translate(${x} ${y})`} tabIndex={0} role="button" aria-label={`Stop ${index + 1}, ${job.name}`}
                aria-pressed={selected} data-dimmed={muted || undefined} className="group cursor-pointer outline-none"
                onClick={select({ driverId: owner, jobId: job.id })} onKeyDown={activate}>
                {visit ? <circle r={21} fill="#FFFFFF" fillOpacity={0.6} stroke={muted ? DIMMED_MARKER.stroke : colorOf(visit.driverId)} strokeWidth={2.5} strokeDasharray="4 3" /> : null}
                <circle r={14} fill={fill} stroke={ring} strokeWidth={selected ? 3.5 : 2}
                  className="group-focus-visible:stroke-focus group-focus-visible:[stroke-width:4]" />
                <text y={5} textAnchor="middle" fontSize={14} fontWeight={700} fontFamily="var(--font-mono)" fill={textOn(fill)} pointerEvents="none">
                  {index + 1}
                </text>
                {selected ? (
                  <text x={26} y={5} fontSize={16} fontWeight={650} fill={INK} stroke="#FFFFFF" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke" pointerEvents="none">
                    {job.name}
                  </text>
                ) : null}
                <title>{`${index + 1}. ${job.name} (${job.id})`}</title>
              </g>
            );
          })}
        </g>
      </svg>
      <div role="group" aria-label="Map zoom" className="absolute top-2 right-2 flex gap-1">
        <button type="button" className="btn btn-small" aria-label="Zoom in" onClick={() => zoomAt(1.4)}>+</button>
        <button type="button" className="btn btn-small" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.4)}>-</button>
        <button type="button" className="btn btn-small" onClick={() => setView(IDENTITY)}>Fit</button>
      </div>
    </div>
  );
}
