import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TaskDetailUnsavedGuard from '../TaskDetailUnsavedGuard';
import type { UnsavedGuardState } from '../../../utils/unsavedGuard';
import { setLanguage } from '../../../i18n';

const DIALOG = /Unsaved Glue script changes/;

beforeEach(async () => { await setLanguage('en'); });
afterEach(() => cleanup());

interface HarnessProps {
  initialDirty?: boolean;
  guardStateRef?: { current: UnsavedGuardState };
  onSaveAndLeave?: () => Promise<boolean> | boolean;
  onStale?: (reason: string) => void;
  onDirtyResolved?: () => void;
}

function NavProbe() {
  const nav = useNavigate();
  return <button type="button" data-testid="nav-probe" onClick={() => nav('/dest')}>go</button>;
}

function Harness({
  initialDirty = true,
  guardStateRef,
  onSaveAndLeave,
  onStale,
  onDirtyResolved,
}: HarnessProps) {
  const [dirty, setDirty] = useState(initialDirty);
  const getGuardState = guardStateRef ? () => guardStateRef.current : undefined;
  return (
    <TaskDetailUnsavedGuard
      dirty={dirty}
      getGuardState={getGuardState}
      onSaveAndLeave={onSaveAndLeave ? async () => {
        const ok = await onSaveAndLeave();
        if (ok) { setDirty(false); onDirtyResolved?.(); }
        return ok;
      } : undefined}
      onStale={onStale}
    >
      <div data-testid="page">page</div>
      <NavProbe />
    </TaskDetailUnsavedGuard>
  );
}

function renderHarness(props: HarnessProps = {}) {
  const router = createMemoryRouter([
    { path: '/', element: <Harness {...props} /> },
    { path: '/dest', element: <div data-testid="destination">destination</div> },
  ], { initialEntries: ['/'] });
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={router} />
    </ConfigProvider>,
  );
  return router;
}

async function openDialog() {
  await act(async () => { fireEvent.click(screen.getByTestId('nav-probe')); });
  return screen.findByRole('dialog', { name: DIALOG });
}

const baseState = (): UnsavedGuardState => ({
  targetKey: 'glue:t-1',
  draftRevision: 1,
  baselineKey: 'base-1',
});

describe('R108-V2 three-state unsaved dialog guard', () => {
  it('shows three explicit actions when dirty and stays on Stay', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const router = renderHarness({ onSaveAndLeave: onSave, guardStateRef: { current: baseState() } });
    const dialog = await openDialog();
    expect(within(dialog).getByRole('button', { name: /Save & Leave/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /^Leave$/ })).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Stay$/ })); });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: DIALOG })).toBeNull());
    expect(router.state.location.pathname).toBe('/');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves then leaves on Save & Leave, and afterwards navigation is not intercepted', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const router = renderHarness({ onSaveAndLeave: onSave, guardStateRef: { current: baseState() } });
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/dest'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: DIALOG })).toBeNull();
  });

  it('fails closed on save failure (no proceed, no dirty cleared)', async () => {
    const onSave = vi.fn().mockResolvedValue(false);
    const router = renderHarness({ onSaveAndLeave: onSave, guardStateRef: { current: baseState() } });
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(router.state.location.pathname).toBe('/');
    expect(screen.getByRole('dialog', { name: DIALOG })).toBeTruthy();
  });

  it('discards and leaves without saving', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const router = renderHarness({ onSaveAndLeave: onSave, guardStateRef: { current: baseState() } });
    const dialog = await openDialog();
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-discard-leave')); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/dest'));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('fails closed on concurrent draft edit and refreshes snapshot for re-confirmation', async () => {
    const stateRef = { current: baseState() };
    const onSave = vi.fn().mockResolvedValue(true);
    const onStale = vi.fn();
    const router = renderHarness({ onSaveAndLeave: onSave, guardStateRef: stateRef, onStale });
    const dialog = await openDialog();
    // 确认框打开期间并发编辑：修订号变化。
    stateRef.current = { ...stateRef.current, draftRevision: 2 };
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    expect(screen.getByTestId('unsaved-stale-warning').getAttribute('role')).toBe('alert');
    expect(onStale).toHaveBeenCalledWith('draft-changed');
    expect(onSave).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe('/');
    // 快照已刷新：再次确认应成功离开。
    await act(async () => { fireEvent.click(within(dialog).getByTestId('unsaved-save-leave')); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/dest'));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('keeps beforeunload interception while dirty', async () => {
    renderHarness({ guardStateRef: { current: baseState() } });
    await openDialog();
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Stay$/ })); });
  });
});