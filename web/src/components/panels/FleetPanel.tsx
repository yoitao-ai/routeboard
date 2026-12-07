/**
 * Fleet editor. The form is uncontrolled and keyed by the server basis by its parent, so a rejected save keeps
 * what the dispatcher typed while a successful save (new basis) shows the server's values.
 */
import type { FormEvent } from 'react';
import { diffDrivers } from '../../lib/api';
import type { Driver, SetupPatch, StateResponse, VehicleClass } from '../../lib/types';
import { Swatch } from '../ui';

const CLASSES: VehicleClass[] = ['small', 'medium', 'large'];
const small = '!h-7 !px-1';

interface Props {
  state: StateResponse;
  busy: boolean;
  colorOf: (id: string) => string;
  onSave: (patch: SetupPatch, success: string) => void;
}

export function FleetPanel({ state, busy, colorOf, onSave }: Props) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const text = (driver: Driver, key: string) => String(data.get(`${driver.id}.${key}`) ?? '');
    const edited = state.drivers.map(driver => ({
      id: driver.id,
      onDuty: data.has(`${driver.id}.onDuty`),
      vehicleClass: text(driver, 'vehicleClass') as VehicleClass,
      capacityPallets: Number(text(driver, 'capacityPallets')),
      shiftStart: text(driver, 'shiftStart'),
      shiftEnd: text(driver, 'shiftEnd'),
      loadingMinutes: text(driver, 'loadingMinutes').trim() === '' ? null : Number(text(driver, 'loadingMinutes')),
    }));
    const drivers = diffDrivers(state.drivers, edited);
    if (drivers.length) onSave({ drivers }, 'Fleet saved. Applied routes were cleared.');
  };

  return (
    <form className="grid gap-2.5" onSubmit={submit}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs [&_td]:border-b [&_td]:border-line-soft [&_td]:px-[3px] [&_td]:py-1.5 [&_th]:border-b [&_th]:border-line-soft [&_th]:px-[3px] [&_th]:py-1.5 [&_th]:text-left">
          <thead>
            <tr>
              {['On duty / driver', 'Class', 'Pallets', 'Shift', 'Load min'].map(text => (
                <th key={text} scope="col" className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted">{text}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {state.drivers.map(driver => (
              <tr key={driver.id}>
                <th scope="row" className={`whitespace-nowrap font-semibold ${driver.onDuty ? '' : 'text-muted'}`}>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input type="checkbox" name={`${driver.id}.onDuty`} defaultChecked={driver.onDuty} aria-label={`${driver.name} on duty`} />
                    <Swatch color={colorOf(driver.id)} />{driver.name}
                  </label>
                </th>
                <td>
                  <select name={`${driver.id}.vehicleClass`} defaultValue={driver.vehicleClass} aria-label={`${driver.name} vehicle class`} className={`${small} max-w-[78px]`}>
                    {CLASSES.map(item => <option key={item} value={item}>{item}</option>)}
                  </select>
                </td>
                <td>
                  <input type="number" name={`${driver.id}.capacityPallets`} min={0.001} max={1000} step={0.001} required
                    defaultValue={driver.capacityPallets} aria-label={`${driver.name} pallet capacity`} className={`${small} w-[54px]`} />
                </td>
                <td>
                  <span className="flex flex-col gap-0.5">
                    <input type="time" name={`${driver.id}.shiftStart`} required defaultValue={driver.shiftStart} aria-label={`${driver.name} shift start`} className={`${small} w-[84px]`} />
                    <input type="time" name={`${driver.id}.shiftEnd`} required defaultValue={driver.shiftEnd} aria-label={`${driver.name} shift end`} className={`${small} w-[84px]`} />
                  </span>
                </td>
                <td>
                  <input type="number" name={`${driver.id}.loadingMinutes`} min={0} max={180} step={1} defaultValue={driver.loadingMinutes ?? ''}
                    placeholder={String(state.setup.loadingMinutes)} aria-label={`${driver.name} loading minutes (blank uses shared default)`} className={`${small} w-[54px]`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">Blank loading minutes use the shared default ({state.setup.loadingMinutes} min). Saving fleet changes clears applied routes.</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="reset" className="btn">Revert</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>Save fleet</button>
      </div>
    </form>
  );
}
