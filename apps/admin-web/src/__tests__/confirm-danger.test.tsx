/**
 * R92-F1：统一破坏性确认入口 confirmDanger（R16 范式）+ 主按钮规范（R12）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import i18n from '../i18n';
import { Modal as confirmModal } from '../utils/modal';
import { confirmDanger } from '../utils/confirmDanger';
import { RuleManagement } from '../pages/approval-center/components/RuleManagement';
import * as approvalApi from '../pages/approval-center/api';

vi.mock('../pages/approval-center/api', () => ({
  fetchSlaRules: vi.fn(),
  createSlaRule: vi.fn(),
  updateSlaRule: vi.fn(),
  deleteSlaRule: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('../pages/approval-center/components/RuleModal', () => ({ RuleModal: () => null }));

interface CapturedConfirmProps {
  title?: unknown;
  content?: unknown;
  okText?: unknown;
  cancelText?: unknown;
  okButtonProps?: { danger?: boolean };
  onOk?: () => unknown;
  onCancel?: () => void;
}

function captureConfirm(): CapturedConfirmProps[] {
  const calls: CapturedConfirmProps[] = [];
  vi.spyOn(confirmModal, 'confirm').mockImplementation(((props: CapturedConfirmProps) => {
    calls.push(props);
    return { destroy() {}, update() {} };
  }) as never);
  return calls;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('zh');
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('confirmDanger — unified destructive confirm', () => {
  it('resolves true on OK, forwards texts and marks destructive by default', async () => {
    const calls = captureConfirm();
    const pending = confirmDanger({ title: '删除规则', content: '不可恢复', confirmText: '删除', cancelText: '取消' });
    expect(calls).toHaveLength(1);
    expect(calls[0].title).toBe('删除规则');
    expect(calls[0].content).toBe('不可恢复');
    expect(calls[0].okText).toBe('删除');
    expect(calls[0].cancelText).toBe('取消');
    expect(calls[0].okButtonProps?.danger).toBe(true);
    calls[0].onOk?.();
    await expect(pending).resolves.toBe(true);
  });

  it('resolves false on cancel', async () => {
    const calls = captureConfirm();
    const pending = confirmDanger({ title: 'x' });
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
  });

  it('danger: false omits the danger flag (non-destructive confirm)', () => {
    const calls = captureConfirm();
    void confirmDanger({ title: 'x', danger: false });
    expect(calls[0].okButtonProps?.danger).toBeUndefined();
  });

  it('settles once: OK then cancel stays true; cancel then OK stays false', async () => {
    const calls = captureConfirm();
    const a = confirmDanger({ title: 'a' });
    calls[0].onOk?.();
    calls[0].onCancel?.();
    await expect(a).resolves.toBe(true);

    const b = confirmDanger({ title: 'b' });
    calls[1].onCancel?.();
    calls[1].onOk?.();
    await expect(b).resolves.toBe(false);
  });

  it('never falls back to window.confirm (source guard)', () => {
    const src = readFileSync(path.resolve(process.cwd(), 'src/utils/confirmDanger.ts'), 'utf8');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
    expect(src).toContain('Modal.confirm');
  });
});

describe('confirmDanger — migrated RuleManagement delete', () => {
  it('only deletes after OK; cancel does not call the API', async () => {
    const calls = captureConfirm();
    const rule = { id: 'rule-1', name: '超时催办', source: 'all', minAgeMinutes: 30, remindAgainMinutes: 0, enabled: true, createdByUserId: null, createdAt: '2026-12-01T00:00:00Z' };
    vi.mocked(approvalApi.fetchSlaRules).mockResolvedValue({ items: [rule], total: 1 } as never);
    vi.mocked(approvalApi.deleteSlaRule).mockResolvedValue(undefined as never);

    render(<RuleManagement />);
    await screen.findByText('超时催办');

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].title).toBe('删除');
    expect(calls[0].okButtonProps?.danger).toBe(true);

    calls[0].onCancel?.();
    await act(async () => {});
    expect(approvalApi.deleteSlaRule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    calls[1].onOk?.();
    await waitFor(() => expect(approvalApi.deleteSlaRule).toHaveBeenCalledWith('rule-1'));
  });
});
