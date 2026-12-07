import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { apiError, deferred, fakeApi, health, makeState } from './testing/fixtures';
import type { StateResponse } from './lib/types';

async function renderApp(api = fakeApi()) {
  const user = userEvent.setup();
  render(<StrictMode><App api={api} /></StrictMode>); // Same as main.tsx: effects run twice.
  await screen.findByRole('region', { name: /selectable stop markers/ });
  return { api, user };
}

describe('dispatch console', () => {
  it('exposes the map as a region and switches tabs with the keyboard', async () => {
    const { user } = await renderApp();
    expect(screen.getByRole('region', { name: 'Route map with depot, warehouses, routes, and selectable stop markers' })).toBeInTheDocument();
    const stops = screen.getByRole('tab', { name: 'Stops' });
    expect(stops).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'tab-stops');
    stops.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Fleet' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Fleet' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: 'Save fleet' })).toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Setup' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Stops' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true');
  });

  it('disables the other week days while a date change is in flight', async () => {
    const pending = deferred<StateResponse>();
    const api = fakeApi();
    api.patch.mockReturnValueOnce(pending.promise);
    const { user } = await renderApp(api);
    await user.click(screen.getByRole('button', { name: 'Week' }));
    await user.click(screen.getByRole('button', { name: /^Tue 2026-06-16/ }));
    const wednesday = screen.getByRole('button', { name: /^Wed 2026-06-17/ });
    expect(wednesday).toBeDisabled();
    await user.click(wednesday);
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith({ date: '2026-06-16' });
    pending.resolve(makeState({ date: '2026-06-16', basis: 'c'.repeat(64) }));
    expect(await screen.findByRole('button', { name: /^Tue 2026-06-16/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Wed 2026-06-17/ })).toBeEnabled();
  });

  it('shows Retry when the reload after STALE_PROPOSAL fails, and claims the reload only after it succeeds', async () => {
    const api = fakeApi();
    api.apply.mockRejectedValueOnce(apiError(409, 'STALE_PROPOSAL', 'Planning changed since this preview.'));
    const { user } = await renderApp(api);
    await user.click(screen.getByRole('button', { name: 'Optimize Routes' }));
    await user.click(await screen.findByRole('button', { name: 'Run Local Preview' }));
    api.state.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR', 'The Routeboard server could not be reached.'));
    await user.click(await screen.findByRole('button', { name: 'Apply to Local Draft' }));
    const drawer = screen.getByRole('dialog', { name: 'Optimize routes' });
    const alert = await within(drawer).findByRole('alert');
    expect(alert).toHaveTextContent('Reloading the latest planning state failed');
    expect(alert).not.toHaveTextContent('was reloaded');
    await user.click(within(alert).getByRole('button', { name: 'Retry reload' }));
    expect(await within(drawer).findByRole('status')).toHaveTextContent('The latest planning state was reloaded');
  });

  it('gates Google Live behind the explicit consent checkbox', async () => {
    const api = fakeApi();
    api.health.mockResolvedValue(health({ 'google-live': true }));
    const { user } = await renderApp(api);
    await user.click(screen.getByRole('button', { name: 'Optimize Routes' }));
    await user.click(await screen.findByRole('radio', { name: /Google Live Optimization/ }));
    const run = screen.getByRole('button', { name: 'Run Google Live Optimization' });
    expect(run).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /will be sent to Google Route Optimization/ }));
    expect(run).toBeEnabled();
    await user.click(run);
    expect(api.run).toHaveBeenCalledWith({ mode: 'google-live', basis: makeState().basis, authorized: true });
  });

  it('plots a manually locked 20:00-20:15 job inside the day timeline', async () => {
    const state = makeState({}, [
      { jobId: 'stop-01', driverId: 'driver-1', startSeconds: 72000, endSeconds: 72900, source: 'manual' },
      { jobId: 'stop-02', driverId: null, startSeconds: null, endSeconds: null, source: 'unassigned' },
    ]);
    state.jobs[0] = { ...state.jobs[0]!, assignedDriverId: 'driver-1', lockedStartSeconds: 72000 };
    await renderApp(fakeApi(state));
    const table = screen.getByRole('table', { name: 'Day timeline by driver' });
    const block = within(table).getByRole('button', { name: /Fernhill Pantry \(stop-01\), 20:00-20:15/ });
    expect(block).toHaveAttribute('data-layer', 'applied');
    expect(screen.getByText('21:00')).toBeInTheDocument();
    expect(within(block).getByRole('img', { name: 'Start locked at 20:00' })).toBeInTheDocument();
  });

  it('pins a routed job to its effective timeline driver from the Pin & Lock dialog', async () => {
    const state = makeState({}, [
      { jobId: 'stop-01', driverId: 'driver-2', startSeconds: 32400, endSeconds: 33300, source: 'route' },
      { jobId: 'stop-02', driverId: null, startSeconds: null, endSeconds: null, source: 'unassigned' },
    ]);
    state.jobs[0] = { ...state.jobs[0]!, assignedDriverId: 'driver-1' };
    const { api, user } = await renderApp(fakeApi(state));
    await user.click(screen.getByRole('button', { name: 'Edit Fernhill Pantry' }));
    const dialog = await screen.findByRole('dialog', { name: 'Fernhill Pantry' });
    const driver = within(dialog).getByRole('combobox', { name: /Manual driver/ });
    expect(driver).toHaveValue('driver-1');
    await user.click(within(dialog).getByRole('checkbox', { name: /Pin driver/ }));
    expect(driver).toHaveValue('driver-2');
    await user.click(within(dialog).getByRole('button', { name: 'Save job' }));
    expect(api.patch).toHaveBeenCalledWith({ jobs: [{ id: 'stop-01', assignedDriverId: 'driver-2', driverPinned: true }] });
  });
});
