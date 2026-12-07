/** Small presentational building blocks shared across the console. */
import type { ReactNode } from 'react';
import { formatDuration, formatKm, formatSeconds, summarizeRoute } from '../lib/geometry';
import type { Route } from '../lib/types';

const ICONS = {
  pin: 'M8 1.5l4.5 4.5-1.6.4-2.6 2.6.3 3.2-1.4 1.4-2.5-2.5-3.2 3.2-.7-.7 3.2-3.2L1.6 7.9 3 6.5l3.2.3 2.6-2.6z',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2h1v7.5h-9V7zm1.6 0h3.8V5a1.9 1.9 0 0 0-3.8 0z',
  seq: 'M2 3h12v2H2zm0 4h8v2H2zm0 4h10v2H2z',
} as const;

/** A 13px glyph for pin / lock / sequence markers, with an accessible name. */
export const Icon = ({ name, title, className = 'size-[13px]' }: { name: keyof typeof ICONS; title: string; className?: string }) => (
  <svg className={`flex-none fill-current ${className}`} viewBox="0 0 16 16" role="img" aria-label={title}>
    <title>{title}</title>
    <path d={ICONS[name]} fillRule="evenodd" />
  </svg>
);

export const Swatch = ({ color }: { color: string }) => (
  <span className="inline-block size-2.5 flex-none rounded-[3px]" style={{ background: color }} />
);

export function Facts({ rows, className = '' }: { rows: Array<[string, ReactNode]>; className?: string }) {
  return (
    <dl className={`mt-1.5 grid gap-1 ${className}`}>
      {rows.map(([term, value]) => (
        <div key={term} className="flex justify-between gap-2.5 border-b border-dotted border-line-soft pb-[3px] text-xs">
          <dt className="text-muted">{term}</dt>
          <dd className="m-0 text-right font-mono">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RouteFacts({ route }: { route: Route }) {
  const sum = summarizeRoute(route);
  return (
    <Facts rows={[
      ['Stops', `${sum.deliveries}${sum.pickups ? ` + ${sum.pickups} pickups` : ''}`],
      ['Distance', formatKm(sum.distanceMeters)],
      ['Driving', formatDuration(sum.drivingSeconds)],
      ['Service', formatDuration(sum.serviceSeconds)],
      ['Depart -> return', `${formatSeconds(sum.startSeconds)} -> ${formatSeconds(sum.endSeconds)}`],
    ]} />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-[3px]">
      <span className="text-xs font-semibold">{label}</span>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}
