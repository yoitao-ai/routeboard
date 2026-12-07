/** Routeboard dispatch console shell: wires the controller to the command bar, panels, map, timeline, and drawer. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CommandBar } from './components/command/CommandBar';
import { Notice } from './components/command/Notice';
import { MapCard } from './components/map/MapCard';
import { OptimizeDrawer } from './components/optimize/OptimizeDrawer';
import { FleetPanel } from './components/panels/FleetPanel';
import { PinLockDialog } from './components/panels/PinLockDialog';
import { SetupPanel } from './components/panels/SetupPanel';
import { SidePanel, type Tab } from './components/panels/SidePanel';
import { StopsPanel } from './components/panels/StopsPanel';
import { TimelineCard, type TimelineView } from './components/timeline/TimelineCard';
import { useDispatchController } from './hooks/useDispatchController';
import type { Api } from './lib/api';
import { driverColors } from './lib/colors';

export function App({ api }: { api?: Api }) {
  const { ui, controller } = useDispatchController(api);
  const { state, health, busy, flow } = ui;
  const [tab, setTab] = useState<Tab>('stops');
  const [view, setView] = useState<TimelineView>('day');
  const [editing, setEditing] = useState<string | null>(null);
  const optimizeButton = useRef<HTMLButtonElement>(null);
  const colorOf = useMemo(() => driverColors(state?.drivers ?? []), [state?.drivers]);

  // When the drawer closes (Close, Escape, or a successful Apply), hand focus back to the Optimize button.
  const wasOpen = useRef(false);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (wasOpen.current && !flow.open && lost) optimizeButton.current?.focus();
    wasOpen.current = flow.open;
  }, [flow.open]);

  if (!state || !health) {
    return (
      <div className="px-4 py-8 text-center text-muted">
        {ui.loadError ? (
          <div role="alert" className="callout callout-danger inline-grid justify-items-center gap-2">
            <p><code className="font-bold">{ui.loadError.code}</code> {ui.loadError.message}</p>
            <button type="button" className="btn btn-small" onClick={() => { void controller.load(); }}>Retry loading</button>
          </div>
        ) : 'Loading planning data...'}
      </div>
    );
  }

  const isBusy = busy !== null;
  const editingJob = editing ? state.jobs.find(job => job.id === editing) : undefined;
  const save = (patch: Parameters<typeof controller.save>[0], success: string) => { void controller.save(patch, success); };
  const reset = () => {
    if (isBusy || !window.confirm('Reset the sandbox to the original fictional data? Local drafts and previews are discarded.')) return;
    void controller.reset();
  };

  return (
    <>
      <CommandBar health={health} state={state} busy={isBusy} optimizeRef={optimizeButton}
        onDate={controller.setDate} onRoutingMode={controller.setRoutingMode} onReset={reset} onOptimize={controller.openOptimize} />
      <Notice notice={ui.notice} onDismiss={controller.dismissNotice} />

      <div className="grid grid-cols-[minmax(340px,432px)_minmax(0,1fr)] items-start gap-3 px-4 pt-3 pb-6 max-xl:grid-cols-1 max-md:p-2.5">
        <SidePanel tab={tab} onTab={setTab}>
          {tab === 'stops' ? (
            <StopsPanel state={state} selection={ui.selection} colorOf={colorOf} onSelect={controller.select} onEdit={setEditing} />
          ) : tab === 'fleet' ? (
            <FleetPanel key={state.basis} state={state} busy={isBusy} colorOf={colorOf} onSave={save} />
          ) : (
            <SetupPanel key={state.basis} state={state} busy={isBusy} onSave={save} />
          )}
        </SidePanel>
        <main className="grid min-w-0 gap-3">
          <MapCard state={state} preview={ui.preview} selection={ui.selection} busy={isBusy} colorOf={colorOf}
            onSelect={controller.select} onEdit={setEditing} onReview={controller.openOptimize}
            onApply={controller.apply} onDiscard={controller.discardPreview} />
          <TimelineCard view={view} onView={setView} state={state} preview={ui.preview} selection={ui.selection} busy={isBusy}
            colorOf={colorOf} onSelect={controller.select} onPickDate={controller.setDate} />
        </main>
      </div>

      {flow.open ? <OptimizeDrawer ui={{ ...ui, state, health }} controller={controller} colorOf={colorOf} /> : null}
      {editingJob ? (
        <PinLockDialog key={editingJob.id} job={editingJob} state={state} busy={isBusy}
          serverError={ui.notice?.kind === 'error' ? `${ui.notice.code}: ${ui.notice.message}` : null}
          onSave={patch => controller.save({ jobs: [patch] }, `${editingJob.name} updated.`)}
          onClose={() => setEditing(null)} />
      ) : null}
    </>
  );
}
