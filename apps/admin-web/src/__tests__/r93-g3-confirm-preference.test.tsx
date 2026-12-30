/**
 * R93-G3: 「不再询问」偏好 (R16 interface-confirm-preference paradigm).
 * Unknown preference -> still ask. Only a complete snapshot offers the checkbox.
 * A failed write must surface a toast (never silent).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_PREFERENCE_KEY,
  CONFIRM_PREFERENCE_VERSION,
  canOfferDontAskAgain,
  isCompleteConfirmSnapshot,
  readConfirmPreference,
  rememberDontAskAgain,
  shouldAskConfirm,
} from '../utils/confirmPreference';
import { confirmDanger } from '../utils/confirmDanger';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

function makeStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => { data[k] = v; },
  };
}

interface CapturedProps {
  title?: unknown;
  content?: unknown;
  okText?: unknown;
  cancelText?: unknown;
  okButtonProps?: { danger?: boolean };
  onOk?: () => unknown;
  onCancel?: () => void;
}

function captureConfirm(): CapturedProps[] {
  const calls: CapturedProps[] = [];
  vi.spyOn(confirmModal, 'confirm').mockImplementation(((props: CapturedProps) => {
    calls.push(props);
    return { destroy() {}, update() {} };
  }) as never);
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('isCompleteConfirmSnapshot', () => {
  it('accepts only a full snapshot (version + boolean entries)', () => {
    expect(isCompleteConfirmSnapshot({ version: CONFIRM_PREFERENCE_VERSION, entries: { k: true } })).toBe(true);
    expect(isCompleteConfirmSnapshot({ version: CONFIRM_PREFERENCE_VERSION, entries: {} })).toBe(true);
    expect(isCompleteConfirmSnapshot({ entries: {} })).toBe(false);
    expect(isCompleteConfirmSnapshot({ version: CONFIRM_PREFERENCE_VERSION })).toBe(false);
    expect(isCompleteConfirmSnapshot({ version: CONFIRM_PREFERENCE_VERSION, entries: { k: 'yes' } })).toBe(false);
    expect(isCompleteConfirmSnapshot({ version: 99, entries: {} })).toBe(false);
    expect(isCompleteConfirmSnapshot(null)).toBe(false);
    expect(isCompleteConfirmSnapshot([])).toBe(false);
  });
});

describe('shouldAskConfirm', () => {
  it('asks when preference is unknown / incomplete / key missing', () => {
    expect(shouldAskConfirm(null, 'k')).toBe(true);
    expect(shouldAskConfirm({ version: 1 } as never, 'k')).toBe(true);
    expect(shouldAskConfirm({ version: CONFIRM_PREFERENCE_VERSION, entries: {} }, 'k')).toBe(true);
    expect(shouldAskConfirm({ version: CONFIRM_PREFERENCE_VERSION, entries: { k: false } }, 'k')).toBe(true);
    expect(shouldAskConfirm({ version: CONFIRM_PREFERENCE_VERSION, entries: { k: true } }, '')).toBe(true);
  });
  it('skips asking only when the key was explicitly remembered', () => {
    expect(shouldAskConfirm({ version: CONFIRM_PREFERENCE_VERSION, entries: { k: true } }, 'k')).toBe(false);
  });
});

describe('canOfferDontAskAgain', () => {
  it('is true only for a complete snapshot', () => {
    expect(canOfferDontAskAgain({ version: CONFIRM_PREFERENCE_VERSION, entries: {} })).toBe(true);
    expect(canOfferDontAskAgain(null)).toBe(false);
    expect(canOfferDontAskAgain({ version: CONFIRM_PREFERENCE_VERSION } as never)).toBe(false);
  });
});

describe('readConfirmPreference', () => {
  it('returns a complete empty snapshot when storage is empty', () => {
    const storage = makeStorage();
    expect(readConfirmPreference(storage)).toEqual({ version: CONFIRM_PREFERENCE_VERSION, entries: {} });
  });
  it('returns null for corrupt or incomplete stored data', () => {
    expect(readConfirmPreference(makeStorage({ [CONFIRM_PREFERENCE_KEY]: '{bad json' }))).toBeNull();
    expect(readConfirmPreference(makeStorage({ [CONFIRM_PREFERENCE_KEY]: '{"version":1}' }))).toBeNull();
  });
  it('returns null when storage is missing or throws', () => {
    expect(readConfirmPreference(null)).toBeNull();
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => {} };
    expect(readConfirmPreference(throwing)).toBeNull();
  });
});

describe('rememberDontAskAgain', () => {
  it('writes the key into a complete snapshot', () => {
    const storage = makeStorage();
    const res = rememberDontAskAgain(storage, 'delete-rule');
    expect(res.ok).toBe(true);
    expect(JSON.parse(storage.data[CONFIRM_PREFERENCE_KEY])).toEqual({
      version: CONFIRM_PREFERENCE_VERSION,
      entries: { 'delete-rule': true },
    });
  });
  it('reports failure when writing throws (never silent)', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    expect(rememberDontAskAgain(storage, 'k').ok).toBe(false);
  });
});

describe('confirmDanger with preference', () => {
  it('skips the dialog when the key was remembered (unknown asks, known skips)', async () => {
    const calls = captureConfirm();
    const storage = makeStorage({
      [CONFIRM_PREFERENCE_KEY]: JSON.stringify({ version: CONFIRM_PREFERENCE_VERSION, entries: { 'k1': true } }),
    });
    const result = await confirmDanger({ title: 'x', preferenceKey: 'k1', preferenceStorage: storage });
    expect(result).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('asks when the preference is unknown', async () => {
    const calls = captureConfirm();
    const storage = makeStorage();
    const pending = confirmDanger({ title: 'x', preferenceKey: 'k2', preferenceStorage: storage });
    expect(calls).toHaveLength(1);
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
  });

  it('offers the checkbox for a complete snapshot and remembers on OK', async () => {
    const calls = captureConfirm();
    const storage = makeStorage();
    const pending = confirmDanger({
      title: 'x',
      preferenceKey: 'k3',
      dontAskAgainLabel: 'Do not ask again',
      preferenceStorage: storage,
    });
    expect(calls).toHaveLength(1);
    render(calls[0].content as ReactElement);
    const box = screen.getByTestId('confirm-dont-ask-again') as HTMLInputElement;
    fireEvent.click(box);
    calls[0].onOk?.();
    await expect(pending).resolves.toBe(true);
    expect(JSON.parse(storage.data[CONFIRM_PREFERENCE_KEY]).entries.k3).toBe(true);
  });

  it('does not offer the checkbox when the snapshot is incomplete', async () => {
    const calls = captureConfirm();
    const storage = makeStorage({ [CONFIRM_PREFERENCE_KEY]: '{"version":1}' });
    const pending = confirmDanger({
      title: 'x',
      preferenceKey: 'k4',
      dontAskAgainLabel: 'Do not ask again',
      preferenceStorage: storage,
    });
    render(calls[0].content as ReactElement);
    expect(screen.queryByTestId('confirm-dont-ask-again')).toBeNull();
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
  });

  it('shows a toast when writing the preference fails', async () => {
    const calls = captureConfirm();
    const storage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
    const pending = confirmDanger({
      title: 'x',
      preferenceKey: 'k5',
      dontAskAgainLabel: 'Do not ask again',
      preferenceWriteFailedLabel: 'Could not save preference',
      preferenceStorage: storage,
    });
    render(calls[0].content as ReactElement);
    fireEvent.click(screen.getByTestId('confirm-dont-ask-again'));
    calls[0].onOk?.();
    await expect(pending).resolves.toBe(true);
    expect(vi.mocked(message.error)).toHaveBeenCalledWith('Could not save preference');
  });
});
