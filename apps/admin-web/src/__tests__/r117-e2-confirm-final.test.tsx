/**
 * R117-E2：剩余 Modal.confirm 约束收敛（opt-in 透传 + 单次 settle 不变量）。
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Modal as confirmModal } from '../utils/modal';
import { confirmDanger } from '../utils/confirmDanger';

interface Captured {
  width?: number;
  afterClose?: () => void;
  okButtonProps?: { danger?: boolean; id?: string };
  onOk?: () => unknown;
  onCancel?: () => void;
}

function capture(): Captured[] {
  const calls: Captured[] = [];
  vi.spyOn(confirmModal, 'confirm').mockImplementation(((props: Captured) => {
    calls.push(props);
    return { destroy() {}, update() {} };
  }) as never);
  return calls;
}

describe('confirmDanger — opt-in passthrough without double settle', () => {
  it('forwards width, okButtonProps.id and afterClose while keeping danger default', () => {
    const calls = capture();
    const afterClose = vi.fn();
    void confirmDanger({
      title: 'rotate',
      width: 560,
      afterClose,
      okButtonProps: { id: 'rotate-ok' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].width).toBe(560);
    expect(calls[0].afterClose).toBe(afterClose);
    expect(calls[0].okButtonProps).toEqual({ danger: true, id: 'rotate-ok' });
    vi.restoreAllMocks();
  });

  it('merges explicit danger:false with okButtonProps.id', () => {
    const calls = capture();
    void confirmDanger({ title: 'enable', danger: false, okButtonProps: { id: 'enable-ok' } });
    expect(calls[0].okButtonProps).toEqual({ id: 'enable-ok' });
    vi.restoreAllMocks();
  });

  it('calls onCancel cleanup before settling false', async () => {
    const calls = capture();
    const order: string[] = [];
    const cleanup = vi.fn(() => order.push('cleanup'));
    const pending = confirmDanger({ title: 'x', onCancel: cleanup }).then((v) => {
      order.push(`settle:${v}`);
      return v;
    });
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
    expect(order).toEqual(['cleanup', 'settle:false']);
    vi.restoreAllMocks();
  });

  it('runs onOk inside confirm and settles true once', async () => {
    const calls = capture();
    const onOk = vi.fn();
    const pending = confirmDanger({ title: 'x', onOk });
    await calls[0].onOk?.();
    await expect(pending).resolves.toBe(true);
    expect(onOk).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('keepOpenOnRejection keeps modal open on error and still settles once on later cancel', async () => {
    const calls = capture();
    let settled = false;
    const pending = confirmDanger({
      title: 'x',
      keepOpenOnRejection: true,
      onOk: () => Promise.reject(new Error('network')),
    }).then((v) => {
      settled = true;
      return v;
    });
    await expect(calls[0].onOk?.()).rejects.toThrow('network');
    expect(settled).toBe(false);
    // 用户取消后 settle(false) 一次；随后再调 onOk 不再改变结果。
    calls[0].onCancel?.();
    await expect(pending).resolves.toBe(false);
    await expect(calls[0].onOk?.()).rejects.toThrow('network');
    expect(settled).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('R117-E2 migrated sites — source guards', () => {
  const read = (rel: string) => readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf8');
  const migrated: [string, string][] = [
    ['components/executor/batchActions.tsx', 'void confirmDanger({'],
    ['pages/SopsPage.tsx', "void confirmDanger({\n            title: t('sops.archive.cancelAssignmentsTitle'"],
    ['pages/employee-detail/EmployeeGrantsPanel.tsx', "void confirmDanger({\n      title: t('empDetail.grants.revokeConfirmTitle'"],
    ['pages/agent-grants/useGrantBatchRevoke.tsx', "void confirmDanger({\n      title: retry"],
    ['pages/agent-grants/GrantRevokeButton.tsx', "void confirmDanger({\n      title: t('agents.grantInventory.revokeTitle'"],
    ['pages/employee-detail/EmployeeTriggerPanel.tsx', "keepOpenOnRejection: true,\n      onOk: () => runAction('disable', trigger)"],
  ];

  it.each(migrated)('%s uses confirmDanger instead of bare Modal.confirm', (rel, needle) => {
    expect(read(rel)).toContain(needle);
  });

  it('EmployeeTriggerPanel migrated all three confirm sites', () => {
    const src = read('pages/employee-detail/EmployeeTriggerPanel.tsx');
    expect(src.match(/void confirmDanger\(\{/g)?.length).toBe(3);
    expect(src).not.toMatch(/Modal\.confirm\(\{/);
  });
});
