import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApprovalCenterPage } from '../ApprovalCenterPage';
import * as api from '../api';
import type { ApprovalItem } from '../types';
import { useAuthStore } from '../../../store/auth';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useListTableCompact } from '../../task-list/useListTableCompact';

vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));
vi.mock('../../task-list/useListTableCompact', () => ({ useListTableCompact: vi.fn() }));

vi.mock('../api', () => ({
  fetchApprovalItems: vi.fn(),
  batchDecide: vi.fn(),
  fetchSlaRules: vi.fn(),
  createSlaRule: vi.fn(),
  updateSlaRule: vi.fn(),
  deleteSlaRule: vi.fn(),
  listApprovalPolicySnapshots: vi.fn(),
  recordApprovalPolicySnapshot: vi.fn(),
  verifyApprovalPolicySnapshot: vi.fn(),
}));

const CRITICAL_ITEM: ApprovalItem = {
  source: 'agent_approval',
  id: 'apr-critical-1',
  entityId: 'sess-prod-9',
  title: 'delete_prod_cluster',
  summary: 'rm -rf /var/prod/data && kubectl delete deploy api',
  requesterId: 'alice',
  employeeId: 'worker-prod',
  createdAt: '2026-12-26T10:00:00Z',
  expiresAt: null,
  escalationCount: 1,
  ageSeconds: 900,
  decisionBasis: 'admin',
};

beforeEach(() => {
  vi.resetAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mountPage() {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} virtual={false}>
      <MemoryRouter>
        <ApprovalCenterPage />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('ApprovalCenterPage — ApprovalRiskHighlightCard live wiring', () => {
  it.each([false, true])('keeps risk details reachable in compact layout (mobile: %s)', async (mobile) => {
    vi.mocked(useIsMobile).mockReturnValue(mobile);
    vi.mocked(useListTableCompact).mockReturnValue(true);
    vi.mocked(api.fetchApprovalItems).mockResolvedValue({
      items: [{ ...CRITICAL_ITEM, decisionBasis: 'delegation', onBehalfOfUsername: 'delegate' }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    mountPage();
    const row = await screen.findByRole('row', { name: /delete_prod_cluster/ });
    const cells = within(row);
    expect(cells.getByTestId('approval-delegation-badge').textContent).toContain('delegate');
    expect(cells.getByText(CRITICAL_ITEM.summary!)).toBeTruthy();
    expect(cells.getByText(/alice/)).toBeTruthy();
    expect(cells.getByRole('checkbox', { name: CRITICAL_ITEM.title })).toBeTruthy();
    expect(cells.getAllByRole('cell')).toHaveLength(mobile ? 3 : 7);
    fireEvent.click(cells.getByRole('button', { name: CRITICAL_ITEM.title }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByTestId('approval-risk-approve-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(api.batchDecide).not.toHaveBeenCalled();
  });

  it('mounts high-risk highlight card on selection and enforces anti-misclick gate in detail drawer', async () => {
    vi.mocked(api.fetchApprovalItems).mockResolvedValue({
      items: [CRITICAL_ITEM],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    vi.mocked(api.batchDecide).mockResolvedValue({
      total: 1,
      succeeded: 1,
      failed: 0,
      results: [{ source: 'agent_approval', id: 'apr-critical-1', ok: true }],
    });

    mountPage();

    const row = await screen.findByRole('row', { name: /delete_prod_cluster/ });

    // Selecting the high-risk row surfaces the risk preview card on ApprovalCenterPage.
    fireEvent.click(within(row).getByRole('checkbox'));
    const topCard = await screen.findByTestId('approval-risk-highlight-card');
    expect(topCard.getAttribute('data-risk-level')).toBe('critical');
    expect(topCard.getAttribute('data-guard-required')).toBe('true');

    // Opening the detail drawer renders the interactive risk card with anti-misclick gate.
    fireEvent.click(within(row).getByText('delete_prod_cluster'));
    const dialog = await screen.findByRole('dialog');
    const drawerCard = within(dialog).getByTestId('approval-risk-highlight-card');
    expect(drawerCard.getAttribute('data-risk-level')).toBe('critical');

    const approveBtn = within(drawerCard).getByTestId('approval-risk-approve-btn');
    expect((approveBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(approveBtn);
    expect(api.batchDecide).not.toHaveBeenCalled();

    const guardCheckbox = within(drawerCard).getByTestId('approval-risk-guard-checkbox');
    fireEvent.click(guardCheckbox);
    expect((approveBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(approveBtn);
    await waitFor(() =>
      expect(api.batchDecide).toHaveBeenCalledWith({
        items: [{ source: 'agent_approval', id: 'apr-critical-1' }],
        decision: 'approve',
      }),
    );
  });

  it('renders inline ApprovalRiskHighlightCard on expanded row and routes reject through deny modal', async () => {
    vi.mocked(api.fetchApprovalItems).mockResolvedValue({
      items: [CRITICAL_ITEM],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    vi.mocked(api.batchDecide).mockResolvedValue({
      total: 1,
      succeeded: 1,
      failed: 0,
      results: [{ source: 'agent_approval', id: 'apr-critical-1', ok: true }],
    });

    mountPage();
    const row = await screen.findByRole('row', { name: /delete_prod_cluster/ });
    const expandBtn = within(row).getByRole('button', { name: /expand/i });
    fireEvent.click(expandBtn);

    const inlineCard = await screen.findByTestId('approval-risk-highlight-card');
    expect(inlineCard.getAttribute('data-risk-level')).toBe('critical');
    fireEvent.click(within(inlineCard).getByTestId('approval-risk-reject-btn'));

    const denyModal = await screen.findByRole('dialog');
    fireEvent.change(within(denyModal).getByRole('textbox'), {
      target: { value: 'Unsafe production wipe' },
    });
    fireEvent.click(within(denyModal).getByRole('button', { name: /拒绝|deny/i }));

    await waitFor(() =>
      expect(api.batchDecide).toHaveBeenCalledWith({
        items: [{ source: 'agent_approval', id: 'apr-critical-1' }],
        decision: 'deny',
        reason: 'Unsafe production wipe',
      }),
    );
  });

  it('gracefully renders missing/unknown source and missing ageSeconds without raw i18n key or NaN', async () => {
    const partialItem = {
      ...CRITICAL_ITEM,
      id: 'apr-partial-1',
      source: undefined,
      title: 'Missing source approval',
      ageSeconds: undefined,
      createdAt: '',
      escalationCount: undefined,
    } as unknown as ApprovalItem;
    const unknownSourceItem = {
      ...CRITICAL_ITEM,
      id: 'apr-unknown-src-2',
      source: 'custom_external_hook',
      title: 'Custom webhook approval',
      ageSeconds: Number.NaN,
      createdAt: '',
    } as unknown as ApprovalItem;

    vi.mocked(api.fetchApprovalItems).mockResolvedValue({
      items: [partialItem, unknownSourceItem],
      total: 2,
      page: 1,
      pageSize: 20,
    });

    mountPage();

    await screen.findByText('Missing source approval');
    expect(screen.getByText('Custom webhook approval')).toBeTruthy();
    expect(document.body.textContent).not.toContain('approvalCenter.source.');
    expect(document.body.textContent).not.toContain('NaN');
    const customTag = screen.getByText('custom_external_hook');
    expect(customTag.className).toContain('acf-ac-source-tag');
  });
});
