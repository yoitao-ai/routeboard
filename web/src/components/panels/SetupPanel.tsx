/** Shared service durations and soft cost weights. Uncontrolled and keyed by basis, like the fleet form. */
import type { FormEvent } from 'react';
import type { SetupPatch, StateResponse } from '../../lib/types';
import { Field } from '../ui';

interface Props {
  state: StateResponse;
  busy: boolean;
  onSave: (patch: SetupPatch, success: string) => void;
}

const DURATIONS = [
  ['loadingMinutes', 'Loading', 0, '0-180, before departure'],
  ['pickupMinutes', 'Pickup', 1, '1-180, per warehouse visit'],
  ['unloadingMinutes', 'Unloading', 1, '1-180, per delivery'],
] as const;
const COSTS = [
  ['perHour', 'Per hour', 0], ['perKilometer', 'Per kilometer', 0],
  ['fixedVehicle', 'Fixed per vehicle', 0], ['unassignedPenalty', 'Unassigned penalty', 1],
] as const;

export function SetupPanel({ state, busy, onSave }: Props) {
  const { setup } = state;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const read = (name: string) => Number(data.get(name));
    const changed: NonNullable<SetupPatch['setup']> = {};
    for (const [name] of DURATIONS) if (read(name) !== setup[name]) changed[name] = read(name);
    const costs: NonNullable<NonNullable<SetupPatch['setup']>['costs']> = {};
    for (const [name] of COSTS) if (read(name) !== setup.costs[name]) costs[name] = read(name);
    if (Object.keys(costs).length) changed.costs = costs;
    if (Object.keys(changed).length) onSave({ setup: changed }, 'Setup saved. Applied routes were cleared.');
  };
  const fieldset = 'm-0 rounded-md border border-line-soft px-2.5 pt-2 pb-2.5';
  const legend = 'px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted';
  const grid = 'grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2.5';
  return (
    <form className="grid gap-2.5" onSubmit={submit}>
      <fieldset className={fieldset}>
        <legend className={legend}>Service durations (minutes)</legend>
        <div className={grid}>
          {DURATIONS.map(([name, label, min, hint]) => (
            <Field key={name} label={label} hint={hint}>
              <input type="number" name={name} min={min} max={180} step={1} required defaultValue={setup[name]} />
            </Field>
          ))}
        </div>
      </fieldset>
      <fieldset className={fieldset}>
        <legend className={legend}>Soft cost weights</legend>
        <div className={grid}>
          {COSTS.map(([name, label, min]) => (
            <Field key={name} label={label}>
              <input type="number" name={name} min={min} max={100000} step={0.01} required defaultValue={setup.costs[name]} />
            </Field>
          ))}
        </div>
      </fieldset>
      <p className="hint">Costs steer the solver; they are not billing estimates. Saving clears applied routes.</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="reset" className="btn">Revert</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>Save setup</button>
      </div>
    </form>
  );
}
