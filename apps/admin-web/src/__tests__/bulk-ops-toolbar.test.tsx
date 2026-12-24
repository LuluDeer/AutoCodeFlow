/**
 * W4-10 批量工具条单测（mock api，内存替身级）。
 *
 * 覆盖：选中条数展示、预览 → 确认执行调用序列、成功后回调 onCompleted/onClear；
 * 失败项在结果弹窗列出尾号与原因，有失败时不清空勾选。不证明真后端持久化。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { zh, en } from '../locales/groups/bundle/bulkOps';
import BulkOpsToolbar from '../pages/bulk-ops/BulkOpsToolbar';
import { runBulkWorkItems } from '../pages/bulk-ops/api';

vi.mock('../pages/bulk-ops/api', () => ({
  runBulkWorkItems: vi.fn(),
  runBulkNotifications: vi.fn(),
  runBulkDelegations: vi.fn(),
  WORK_ITEM_STATUS_OPTIONS: ['created', 'assigned', 'running', 'blocked', 'escalated', 'done', 'failed', 'cancelled'],
}));

vi.mock('../../api/employees', () => ({
  employeesApi: { list: vi.fn(async () => ({ items: [], total: 0 })) },
}));

i18n.addResourceBundle('zh', 'translation', zh, true, true);
i18n.addResourceBundle('en', 'translation', en, true, true);

const PREVIEW_OK = {
  total: 2,
  succeeded: 2,
  failed: 0,
  dryRun: true,
  results: [
    { id: 'wi-1', ok: true },
    { id: 'wi-2', ok: true },
  ],
};

const RUN_OK = {
  total: 2,
  succeeded: 2,
  failed: 0,
  dryRun: false,
  results: [
    { id: 'wi-1', ok: true },
    { id: 'wi-2', ok: true },
  ],
};

const PREVIEW_FAIL = {
  total: 2,
  succeeded: 1,
  failed: 1,
  dryRun: true,
  results: [
    { id: 'wi-1', ok: true },
    { id: 'wi-2', ok: false, errorCode: 'BULK_OPS_ITEM_FORBIDDEN', message: '无权操作该工作项' },
  ],
};

const RUN_FAIL = {
  total: 2,
  succeeded: 1,
  failed: 1,
  dryRun: false,
  results: [
    { id: 'wi-1', ok: true },
    { id: 'wi-2', ok: false, errorCode: 'BULK_OPS_ITEM_FORBIDDEN', message: '无权操作该工作项' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('BulkOpsToolbar', () => {
  it('预览 → 确认执行：成功后回调 onCompleted 并清空勾选', async () => {
    vi.mocked(runBulkWorkItems)
      .mockResolvedValueOnce(PREVIEW_OK)
      .mockResolvedValueOnce(RUN_OK);

    const onCompleted = vi.fn();
    const onClear = vi.fn();
    render(
      <BulkOpsToolbar
        selectedIds={['wi-1', 'wi-2']}
        resource="work-items"
        onCompleted={onCompleted}
        onClear={onClear}
      />,
    );

    expect(screen.getByText('已选 2 项')).toBeTruthy();

    fireEvent.click(screen.getByText('批量关闭'));
    fireEvent.click(await screen.findByRole('button', { name: /预\s*览/ }));

    await waitFor(() =>
      expect(runBulkWorkItems).toHaveBeenCalledWith(
        expect.objectContaining({ dryRun: true, action: 'close', ids: ['wi-1', 'wi-2'] }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText('预计成功 2 项，失败 0 项')).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*执\s*行/ }));
    await waitFor(() => expect(onCompleted).toHaveBeenCalledWith(RUN_OK));
    expect(onClear).toHaveBeenCalled();
  });

  it('存在失败项时结果弹窗列出尾号与原因，且不清空勾选', async () => {
    vi.mocked(runBulkWorkItems)
      .mockResolvedValueOnce(PREVIEW_FAIL)
      .mockResolvedValueOnce(RUN_FAIL);

    const onCompleted = vi.fn();
    const onClear = vi.fn();
    render(
      <BulkOpsToolbar
        selectedIds={['wi-1', 'wi-2']}
        resource="work-items"
        onCompleted={onCompleted}
        onClear={onClear}
      />,
    );

    fireEvent.click(screen.getByText('批量关闭'));
    fireEvent.click(await screen.findByRole('button', { name: /预\s*览/ }));

    await waitFor(() =>
      expect(screen.getByText('预计成功 1 项，失败 1 项')).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*执\s*行/ }));
    await waitFor(() => expect(onCompleted).toHaveBeenCalledWith(RUN_FAIL));
    // 有失败项 → 不清空勾选
    expect(onClear).not.toHaveBeenCalled();
    expect(screen.getByText('无权操作该工作项')).toBeTruthy();
  });
});
