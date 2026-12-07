/**
 * Edit / Pin & Lock dialog for one job: manual driver, driver pin, whole-second start lock, sequence lock,
 * and a one-click clear. Until the dispatcher picks a driver, the first pin or lock on a routed job shows
 * and sends the effective timeline driver (see formDriver in lib/api).
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { clearLocksPatch, formDriver, jobEditorDefaults, jobFormPatch, type JobForm } from '../../lib/api';
import { formatSeconds } from '../../lib/geometry';
import { entriesByJob } from '../../lib/planning';
import type { Job, SetupPatch, StateResponse } from '../../lib/types';
import { Field } from '../ui';

type JobPatch = NonNullable<SetupPatch['jobs']>[number];

interface Props {
  job: Job;
  state: StateResponse;
  busy: boolean;
  /** The latest server error ("CODE: message"), shown inline because the toast sits under the modal backdrop. */
  serverError: string | null;
  /** Resolves true when saved, false when rejected, null when another request was running. */
  onSave: (patch: JobPatch) => Promise<boolean | null>;
  onClose: () => void;
}

export function PinLockDialog({ job, state, busy, serverError, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState<JobForm>(() => jobEditorDefaults(job));
  const [error, setError] = useState<string | null>(null);
  const [rejected, setRejected] = useState(false);
  const entry = entriesByJob(state).get(job.id);
  const effectiveDriverId = entry?.driverId ?? null;
  const effectiveName = state.drivers.find(driver => driver.id === effectiveDriverId)?.name ?? effectiveDriverId;

  // No close() in a cleanup: StrictMode re-runs effects, and close() would fire onClose and unmount the dialog.
  // Unmounting already removes the element from the top layer.
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  const change = (next: Partial<JobForm>) => setForm(current => ({ ...current, ...next }));
  const close = () => dialog.current?.close();

  async function submit(patch: JobPatch | null) {
    if (!patch) return close();
    setError(null);
    setRejected(false);
    const saved = await onSave(patch);
    if (saved) close();
    else if (saved === false) setRejected(true);
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const result = jobFormPatch(job, form, effectiveDriverId);
    if (result.error !== undefined) {
      setRejected(false);
      return setError(result.error);
    }
    void submit(result.patch);
  };

  const clearAll = () => {
    const clear = clearLocksPatch(job.id);
    const differs = (Object.keys(clear) as Array<keyof typeof clear>).some(key => key !== 'id' && job[key as keyof Job] !== clear[key]);
    void submit(differs ? clear : null);
  };

  return (
    <dialog ref={dialog} aria-labelledby="job-dialog-title" onClose={onClose}
      className="m-auto w-[min(520px,calc(100vw-32px))] rounded-[10px] border border-line p-0 text-ink shadow-2xl backdrop:bg-ink/35">
      <form className="grid gap-3 p-4" onSubmit={onSubmit}>
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 id="job-dialog-title" className="text-lg font-semibold">{job.name}</h2>
            <p className="font-mono text-xs text-muted">{job.id} · window {job.windowStart}-{job.windowEnd} · {job.pallets} pallets · min {job.minVehicleClass}</p>
          </div>
          <button type="button" className="btn btn-ghost px-2 text-lg" aria-label="Close" onClick={close}>×</button>
        </header>
        <p className="callout">
          {entry && effectiveDriverId
            ? `Effective driver: ${effectiveName}${entry.startSeconds === null ? '' : ` at ${formatSeconds(entry.startSeconds)}`} (${entry.source}).`
            : 'Not assigned in the current draft.'}
        </p>
        <Field label="Manual driver" hint="Without a pin, the optimizer may move this job to another driver.">
          <select name="assignedDriverId" value={formDriver(job, form, effectiveDriverId)}
            onChange={event => change({ assignedDriverId: event.target.value, driverChosen: true })}>
            <option value="">No manual driver</option>
            {state.drivers.map(driver => (
              <option key={driver.id} value={driver.id}>{driver.name}{driver.onDuty ? '' : ' (off duty)'}</option>
            ))}
          </select>
        </Field>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" name="driverPinned" className="mt-0.5" checked={form.driverPinned} onChange={event => change({ driverPinned: event.target.checked })} />
          <span>Pin driver (keep this driver when optimizing)</span>
        </label>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2.5">
          <Field label="Locked start (HH:mm:ss)" hint={`Inside ${job.windowStart}-${job.windowEnd}`}>
            {/* step=1 shows and keeps seconds, so a 09:00:30 lock is not truncated to 09:00 on save. */}
            <input type="time" name="lockedStart" step={1} min={job.windowStart} max={job.windowEnd} value={form.lockedStart}
              onChange={event => change({ lockedStart: event.target.value })} />
          </Field>
          <Field label="Locked sequence" hint="1-200, unique per driver and day">
            <input type="number" name="lockedSequence" min={1} max={200} step={1} value={form.lockedSequence}
              onChange={event => change({ lockedSequence: event.target.value })} />
          </Field>
        </div>
        {error || rejected ? (
          <p role="alert" className="text-[13px] text-danger">
            {error ?? `The server rejected this change${serverError ? ` (${serverError})` : ''}. The last saved values are unchanged.`}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="btn border-[#f1c4bf] text-danger" disabled={busy} onClick={clearAll}>Clear all locks &amp; unassign</button>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>Save job</button>
        </div>
      </form>
    </dialog>
  );
}
