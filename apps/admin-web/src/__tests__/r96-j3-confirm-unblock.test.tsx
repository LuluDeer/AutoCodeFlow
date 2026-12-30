/**
 * R96-J3: unblock the 5 confirmDanger migrations whose legacy tests encoded
 * an impossible single-modal onCancel-then-onOk sequence.
 * Level 2 (jsdom): real antd Modal.confirm DOM on RetryReleaseButton +
 * source guards pinning all 4 unblocked source files and single-settle invariant.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { Modal } from 'antd';
import RetryReleaseButton from '../components/audit/RetryReleaseButton';
import { auditApi } from '../api/audit';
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

function clickConfirmLayerButton(indexFromEnd: number) {
  const layers = Array.from(document.body.querySelectorAll('.ant-modal-confirm')) as HTMLElement[];
  const layer = layers[layers.length - 1];
  if (!layer) throw new Error('confirmDanger modal not mounted');
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  fireEvent.click(btns[btns.length - 1 - indexFromEnd]);
}

async function openRetryConfirm() {
  render(<RetryReleaseButton approvalKey='apr-j3' reason='dependency_unavailable' />);
  fireEvent.click(screen.getByTestId('retry-release-button'));
  await waitFor(() => expect(document.body.querySelector('.ant-modal-confirm')).toBeTruthy());
}

beforeEach(() => {
  mockedAudit.retryRelease.mockReset().mockResolvedValue({ retried: true, published: true } as never);
  mockedMessage.success.mockReset();
  mockedMessage.warning.mockReset();
  mockedMessage.error.mockReset();
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('R96-J3 confirmDanger unblock', () => {
  it('real antd DOM: cancel on the single-settle modal does not retry', async () => {
    await openRetryConfirm();
    clickConfirmLayerButton(1); // cancel
    expect(mockedAudit.retryRelease).not.toHaveBeenCalled();
  });

  it('real antd DOM: confirm retries with exact args', async () => {
    await openRetryConfirm();
    clickConfirmLayerButton(0); // confirm
    await waitFor(() => expect(mockedAudit.retryRelease).toHaveBeenCalledTimes(1));
    expect(mockedAudit.retryRelease).toHaveBeenCalledWith('apr-j3', 'dependency_unavailable');
  });

  it('source guard: all 5 unblocked sites use confirmDanger and single-settle invariant holds', () => {
    const sites = [
      'src/pages/NodeManagementPage.tsx',
      'src/components/audit/ReinitApprovalButton.tsx',
      'src/components/audit/RetryReleaseButton.tsx',
      'src/pages/EmployeeDetailPage.tsx',
    ];
    for (const rel of sites) {
      const src = readFileSync(rel, 'utf8');
      expect(src, rel).toContain('confirmDanger(');
      expect(src, rel).not.toMatch(/(Modal|confirmModal)\.confirm\(/);
    }
    const helper = readFileSync('src/utils/confirmDanger.ts', 'utf8');
    expect(helper).toContain('if (settled) return;');
  });
});
