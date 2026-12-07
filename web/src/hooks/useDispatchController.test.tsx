import { describe, expect, it } from 'vitest';
import { apiError, deferred, fakeApi, health, makeState, prepared } from '../testing/fixtures';
import { createDispatchController, type DispatchUi } from './useDispatchController';

async function loaded(api = fakeApi()) {
  const published: DispatchUi[] = [];
  const controller = createDispatchController(api, ui => published.push(ui));
  await controller.load();
  return { controller, api, published };
}

describe('dispatch controller', () => {
  it('holds one exclusive lock: a second week click in the same tick is rejected, not reordered', async () => {
    const tuesday = deferred<ReturnType<typeof makeState>>();
    const api = fakeApi();
    api.patch.mockReturnValueOnce(tuesday.promise);
    const { controller } = await loaded(api);
    const first = controller.setDate('2026-06-16');
    const second = controller.setDate('2026-06-17');
    expect(await second).toBeNull();
    expect(controller.get().notice).toMatchObject({ code: 'BUSY' });
    expect(api.patch).toHaveBeenCalledTimes(1);
    tuesday.resolve(makeState({ date: '2026-06-16', basis: 'c'.repeat(64) }));
    expect(await first).toBe(true);
    expect(controller.get().state?.date).toBe('2026-06-16');
    expect(controller.get().busy).toBeNull();
  });

  it('keeps the last good state when a PATCH is rejected', async () => {
    const api = fakeApi();
    api.patch.mockRejectedValueOnce(apiError(400, 'PLANNING_ERROR', 'Invalid shift.'));
    const { controller } = await loaded(api);
    const before = controller.get().state;
    expect(await controller.save({ drivers: [{ id: 'driver-1', shiftEnd: '07:00' }] })).toBe(false);
    expect(controller.get().state).toBe(before);
    expect(controller.get().notice).toMatchObject({ kind: 'error', code: 'PLANNING_ERROR' });
  });

  it('discards a prepare result built for another basis', async () => {
    const api = fakeApi();
    api.prepare.mockResolvedValueOnce(prepared('f'.repeat(64)));
    const { controller } = await loaded(api);
    await controller.prepare();
    expect(controller.get().prepared).toBeNull();
    expect(controller.get().flow.notice?.code).toBe('STALE_RESPONSE');
  });

  it('never sends Google Live without consent, and sends authorized: true with it', async () => {
    const { controller, api } = await loaded();
    await controller.prepare();
    controller.setSolverMode('google-live');
    await controller.run();
    expect(api.run).not.toHaveBeenCalled();
    controller.setConsent(true);
    await controller.run();
    expect(api.run).toHaveBeenCalledWith({ mode: 'google-live', basis: makeState().basis, authorized: true });
  });

  it('reports a reload only after GET /api/state succeeds on STALE_PROPOSAL', async () => {
    const api = fakeApi();
    api.apply.mockRejectedValueOnce(apiError(409, 'STALE_PROPOSAL', 'Planning changed since this preview.'));
    const { controller } = await loaded(api);
    await controller.prepare();
    controller.setSolverMode('sandbox-heuristic');
    await controller.run();
    api.state.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR', 'Unreachable.'));
    await controller.apply();
    expect(controller.get().preview).toBeNull();
    expect(controller.get().flow).toMatchObject({ open: true, needsReload: true, notice: { code: 'NETWORK_ERROR' } });
    expect(controller.get().flow.notice?.message).not.toMatch(/was reloaded/);
    await controller.retryReload();
    expect(controller.get().flow.notice).toMatchObject({ code: 'RELOADED', ok: true });
  });

  it('drops an expired preview on PROPOSAL_NOT_FOUND', async () => {
    const api = fakeApi();
    api.apply.mockRejectedValueOnce(apiError(404, 'PROPOSAL_NOT_FOUND', 'Preview expired.'));
    const { controller } = await loaded(api);
    await controller.prepare();
    controller.setSolverMode('sandbox-heuristic');
    await controller.run();
    await controller.apply();
    expect(controller.get().preview).toBeNull();
    expect(controller.get().flow.notice?.message).toMatch(/run a fresh preview/);
  });
  it('keeps Prepare blocked after STALE_PROPOSAL until a failed reload is retried successfully', async () => {
    const api = fakeApi();
    api.apply.mockRejectedValueOnce(apiError(409, 'STALE_PROPOSAL', 'Planning changed since this preview.'));
    const { controller } = await loaded(api);
    await controller.prepare();
    controller.setSolverMode('sandbox-heuristic');
    await controller.run();
    api.state.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR', 'Unreachable.'));
    await controller.apply();
    expect(controller.get().flow.needsReload).toBe(true);
    await controller.prepare();
    expect(api.prepare).toHaveBeenCalledTimes(1); // Blocked: never compared against the stale basis again.
    expect(controller.get().flow.needsReload).toBe(true);
    api.state.mockResolvedValueOnce(makeState({ basis: 'f'.repeat(64) }));
    api.prepare.mockResolvedValueOnce(prepared('f'.repeat(64)));
    await controller.retryReload();
    expect(controller.get().flow).toMatchObject({ needsReload: false, notice: { code: 'RELOADED', ok: true } });
    await controller.prepare();
    expect(controller.get().prepared?.basis).toBe('f'.repeat(64));
  });

  it('reloads state when Prepare sees another basis, and blocks Prepare until the reload succeeds', async () => {
    const api = fakeApi();
    const { controller } = await loaded(api);
    const newer = 'f'.repeat(64); // Another client changed the plan.
    api.prepare.mockResolvedValueOnce(prepared(newer));
    api.state.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR', 'Unreachable.'));
    await controller.prepare();
    expect(controller.get().prepared).toBeNull();
    expect(controller.get().flow).toMatchObject({ needsReload: true, notice: { code: 'NETWORK_ERROR' } });
    controller.openOptimize(); // Auto-prepare is blocked too.
    expect(api.prepare).toHaveBeenCalledTimes(1);
    api.state.mockResolvedValueOnce(makeState({ basis: newer }));
    api.prepare.mockResolvedValueOnce(prepared(newer));
    await controller.retryReload();
    expect(controller.get().state?.basis).toBe(newer);
    await controller.prepare();
    expect(controller.get().prepared?.basis).toBe(newer);
  });

  it('consumes the Google Live consent on send and on close, so a failed attempt needs a fresh tick', async () => {
    const api = fakeApi();
    api.health.mockResolvedValue(health({ 'google-live': true }));
    api.run.mockRejectedValueOnce(apiError(504, 'GOOGLE_TIMEOUT', 'Google timed out.'));
    const { controller } = await loaded(api);
    await controller.prepare();
    controller.setSolverMode('google-live');
    controller.setConsent(true);
    const pending = controller.run();
    expect(controller.get().flow.consent).toBe(false); // Consumed as the request leaves.
    await pending;
    await controller.run();
    expect(api.run).toHaveBeenCalledTimes(1);
    controller.setConsent(true);
    controller.closeOptimize();
    expect(controller.get().flow.consent).toBe(false);
  });

  it('retries a failed initial load and ignores a late response after unmount', async () => {
    const api = fakeApi();
    api.state.mockRejectedValueOnce(apiError(0, 'NETWORK_ERROR', 'Unreachable.'));
    const { controller } = await loaded(api);
    expect(controller.get().loadError).toMatchObject({ code: 'NETWORK_ERROR' });
    await controller.load();
    expect(controller.get()).toMatchObject({ loadError: null, state: makeState() });

    const late = deferred<ReturnType<typeof makeState>>();
    const other = fakeApi();
    other.state.mockReturnValueOnce(late.promise);
    const published: DispatchUi[] = [];
    const unmounted = createDispatchController(other, ui => published.push(ui));
    const cleanup = unmounted.mount();
    cleanup();
    late.resolve(makeState());
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(unmounted.get().state).toBeNull();
    expect(published.some(ui => ui.state)).toBe(false);
  });
});
