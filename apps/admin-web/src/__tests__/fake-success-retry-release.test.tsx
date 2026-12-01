/**
 * 假成功回归：后端 published:false 是「没发布」的事实，不能弹成功 toast。
 * 组件级（内存替身）：HTTP 边界 mock 在 api/audit。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RetryReleaseButton from '../components/audit/RetryReleaseButton';
import { auditApi } from '../api/audit';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/audit')>()),
  auditApi: { retryRelease: vi.fn() },
  retryRelease: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const mockedAudit = vi.mocked(auditApi, true);
const mockedMessage = vi.mocked(message, true);
const KEY = 'apr-fixture-0001';
const REASON = 'content_changed';

function renderButton(): void {
  render(<RetryReleaseButton approvalKey={KEY} reason={REASON} />);
}

async function clickConfirmed() {
  const spy = vi.spyOn(confirmModal, 'confirm');
  fireEvent.click(screen.getByTestId('retry-release-button'));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  await act(async () => {
    await spy.mock.calls[0][0].onOk?.();
  });
}

beforeEach(() => {
  mockedAudit.retryRelease.mockReset();
  mockedMessage.success.mockReset();
  mockedMessage.warning.mockReset();
  mockedMessage.error.mockReset();
});

afterEach(() => cleanup());

describe('重试发布诚实化', () => {
  it('published:false ⇒ 不弹成功，提示未发布并请检查审批/配置', async () => {
    mockedAudit.retryRelease.mockResolvedValue({
      retried: true, published: false, reason: REASON,
    } as never);
    renderButton();
    await clickConfirmed();

    await waitFor(() => expect(mockedMessage.success).not.toHaveBeenCalled());
    await waitFor(() => expect(mockedMessage.warning).toHaveBeenCalledTimes(1));
    const first = mockedMessage.warning.mock.calls[0][0];
    expect(String(first)).toContain('未发布，请检查审批/配置');
  });

  it('published:true ⇒ 才弹成功 toast，且不弹未发布提示', async () => {
    mockedAudit.retryRelease.mockResolvedValue({ retried: true, published: true } as never);
    renderButton();
    await clickConfirmed();

    await waitFor(() => expect(mockedMessage.success).toHaveBeenCalledTimes(1));
    expect(mockedMessage.warning).not.toHaveBeenCalled();
  });
});
