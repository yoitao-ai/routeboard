/** Top command bar (brand, mode, date, routing mode, Reset, Optimize) and the KPI strip. */
import type { Ref } from 'react';
import { solverLabel } from '../../lib/api';
import { jobsForDay } from '../../lib/planning';
import type { HealthResponse, RoutingMode, StateResponse } from '../../lib/types';

interface Props {
  health: HealthResponse;
  state: StateResponse;
  busy: boolean;
  optimizeRef: Ref<HTMLButtonElement>;
  onDate: (date: string) => void;
  onRoutingMode: (mode: RoutingMode) => void;
  onReset: () => void;
  onOptimize: () => void;
}

const dark = 'border-[#34475e] bg-[#1f2f42] text-white [color-scheme:dark]';

export function CommandBar({ health, state, busy, optimizeRef, onDate, onRoutingMode, onReset, onOptimize }: Props) {
  const erp = health.mode === 'erp';
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3 bg-ink px-4 py-2.5 text-white">
        <div className="flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" width={28} height={28} className="rounded-[7px] ring-1 ring-white/20" />
          <span className="text-[17px] font-bold tracking-tight">Routeboard</span>
          <span className={`chip ${erp ? 'border-[#b4d0e6] bg-[#e8f1f8] text-[#075985]' : 'border-[#b7dcc8] bg-[#e9f5ef] text-ok'}`}>
            {erp ? 'ERP' : 'Sandbox'}
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-2.5 max-md:w-full">
          <label className="flex flex-col gap-0.5">
            <span className="text-[10px] uppercase tracking-[0.08em] text-[#a9b6c6]">Planning date</span>
            <input type="date" className={dark} min="2000-01-01" max="2099-12-31" value={state.date} disabled={busy}
              onChange={event => { if (event.target.value && event.target.value !== state.date) onDate(event.target.value); }} />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[10px] uppercase tracking-[0.08em] text-[#a9b6c6]">Routing mode</span>
            <select className={dark} value={state.setup.routingMode} disabled={busy}
              onChange={event => onRoutingMode(event.target.value as RoutingMode)}>
              <option value="single-depot">Single depot</option>
              <option value="multi-warehouse">Multi-warehouse</option>
            </select>
          </label>
          {health.mode === 'sandbox' ? (
            <button type="button" className={`btn ${dark} hover:!bg-[#2a3d54]`} disabled={busy} onClick={onReset}>Reset Sandbox</button>
          ) : null}
          <button ref={optimizeRef} type="button" className="btn border-white bg-white text-ink hover:!bg-[#e9eef4]" disabled={busy} onClick={onOptimize}>
            Optimize Routes
          </button>
        </div>
      </header>
      <KpiStrip state={state} />
    </>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col border-r border-line-soft px-4 py-2.5">
      <span className="eyebrow">{label}</span>
      <span className="font-mono text-[22px] font-semibold tracking-tight">{value}</span>
      {note ? <span className="text-xs text-muted">{note}</span> : null}
    </div>
  );
}

function KpiStrip({ state }: { state: StateResponse }) {
  const entries = state.timeline.day.entries;
  const count = (test: (entry: (typeof entries)[number]) => boolean) => entries.filter(test).length;
  const pallets = jobsForDay(state).reduce((sum, job) => sum + job.pallets, 0);
  const solverTone = state.solverMode === 'sandbox-heuristic' ? 'border-[#b7dcc8] bg-[#e9f5ef] text-ok'
    : state.solverMode === 'google-live' ? 'border-[#b4d0e6] bg-[#e8f1f8] text-[#075985]' : 'border-line bg-slate-50';
  return (
    <section aria-label="Planning summary" className="grid grid-cols-[repeat(3,minmax(150px,1fr))_minmax(260px,1.6fr)] border-b border-line bg-white max-md:grid-cols-2">
      <Kpi label="On-duty drivers" value={`${state.drivers.filter(driver => driver.onDuty).length} / ${state.drivers.length}`} />
      <Kpi label="Scheduled / Unassigned"
        value={`${count(e => e.startSeconds !== null)} / ${count(e => e.source === 'unassigned')}`}
        note={`${count(e => e.source === 'manual' && e.startSeconds === null)} manual without time`} />
      <Kpi label="Total pallets" value={String(Math.round(pallets * 1000) / 1000)} note={`${entries.length} stops on ${state.date}`} />
      <div className="flex flex-col px-4 py-2.5 max-md:col-span-2 max-md:border-t max-md:border-line-soft">
        <span className="eyebrow">Active draft solver</span>
        <span className={`mt-1 mb-0.5 self-start rounded-full border px-2.5 py-0.5 text-[13px] font-semibold ${solverTone}`}>
          {solverLabel(state.solverMode)}
        </span>
        <span className="text-xs text-muted">
          {state.solverMode === 'sandbox-heuristic'
            ? `${state.routes.length} applied routes · straight-line heuristic, not road-accurate`
            : state.solverMode ? `${state.routes.length} applied routes` : 'Prepare and apply a preview to build routes'}
        </span>
      </div>
    </section>
  );
}
