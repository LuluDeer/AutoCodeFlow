/**
 * W15-3 合规巡检风险接受前端单测（内存替身级，未接真实后端）。
 *
 * 覆盖：
 *  1. 普通用户列表渲染（标题 / 严重度 / 状态 / 申请人 / 有效期）与取消入口，
 *     无批准 / 驳回按钮；
 *  2. 管理员列表 + 批准（弹窗备注 → approveComplianceWaiver 调用并刷新）；
 *  3. 管理员驳回（rejectComplianceWaiver）；
 *  4. 失败结果行「申请风险接受」入口 → 弹窗提交 → createComplianceWaiver。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import dayjs, { type Dayjs } from 'dayjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import { formatDateTime } from '../../../utils/timeFormat';
import complianceChecksZh from '../../../locales/groups/complianceChecks.zh';
import WaiversTab from '../WaiversTab';
import RunDetailDrawer from '../RunDetailDrawer';
import {
  approveComplianceWaiver,
  cancelComplianceWaiver,
  createComplianceWaiver,
  getComplianceCheckRun,
  listComplianceWaivers,
  rejectComplianceWaiver,
} from '../../../api/complianceChecks';
import type {
  ComplianceCheckRunDetail,
  ComplianceWaiver,
  ComplianceWaiverListResponse,
} from '../types';

vi.mock('../../../api/complianceChecks', () => ({
  listComplianceWaivers: vi.fn(),
  createComplianceWaiver: vi.fn(),
  approveComplianceWaiver: vi.fn(),
  rejectComplianceWaiver: vi.fn(),
  cancelComplianceWaiver: vi.fn(),
  getComplianceCheckRun: vi.fn(),
  completeComplianceCheckRun: vi.fn(),
  patchComplianceCheckResult: vi.fn(),
  listComplianceEvidence: vi.fn(),
  snapshotComplianceEvidence: vi.fn(),
  addComplianceEvidenceNote: vi.fn(),
  verifyComplianceEvidence: vi.fn(),
  listComplianceCheckRuns: vi.fn(),
  startComplianceCheckRun: vi.fn(),
  listComplianceCheckTemplates: vi.fn(),
  createComplianceCheckTemplate: vi.fn(),
  getComplianceCheckTemplate: vi.fn(),
  updateComplianceCheckTemplate: vi.fn(),
  deleteComplianceCheckTemplate: vi.fn(),
  getComplianceCheckTemplateStats: vi.fn(),
}));

// antd DatePicker 在 jsdom 里交互脆弱：替换成受控 input，其余 antd 组件保持真实。
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const { default: mockDayjs } = await import('dayjs');
  const MockDatePicker = (props: {
    value?: Dayjs | null;
    onChange?: (value: Dayjs | null) => void;
  }) => (
    <input
      data-testid="mock-date-picker"
      value={props.value ? props.value.toISOString() : ''}
      onChange={(e) => props.onChange?.(e.target.value ? mockDayjs(e.target.value) : null)}
    />
  );
  return {
    ...actual,
    DatePicker: MockDatePicker as unknown as typeof actual.DatePicker,
  };
});

const mockedList = vi.mocked(listComplianceWaivers);
const mockedCreate = vi.mocked(createComplianceWaiver);
const mockedApprove = vi.mocked(approveComplianceWaiver);
const mockedReject = vi.mocked(rejectComplianceWaiver);
const mockedCancel = vi.mocked(cancelComplianceWaiver);
const mockedGetRun = vi.mocked(getComplianceCheckRun);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const FUTURE_ISO = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const BASE_DATE = '2026-12-24T10:00:00.000Z';

const baseWaiver: ComplianceWaiver = {
  id: 'wv-1',
  resultId: 'res-1',
  runId: 'run-1',
  templateId: 'tpl-1',
  status: 'pending',
  effectiveStatus: 'pending',
  reason: '临时豁免',
  requestedByUserId: '2',
  requestedByUsername: 'alice',
  decidedByUsername: null,
  decidedAt: null,
  decisionNote: null,
  expiresAt: FUTURE_ISO,
  resultTitle: '未开启 MFA',
  resultSeverity: 'high',
  runStatus: 'completed',
  createdAt: BASE_DATE,
  updatedAt: BASE_DATE,
};

function pageOf(items: ComplianceWaiver[]): ComplianceWaiverListResponse {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  };
}

const runDetail: ComplianceCheckRunDetail = {
  id: 'run-1',
  templateId: 'tpl-1',
  templateName: '安全基线巡检',
  status: 'completed',
  totalItems: 2,
  passedItems: 1,
  failedItems: 1,
  startedByUserId: '2',
  startedAt: BASE_DATE,
  completedAt: BASE_DATE,
  createdAt: BASE_DATE,
  updatedAt: BASE_DATE,
  results: [
    {
      id: 'res-1',
      runId: 'run-1',
      itemKey: 'mfa',
      title: '未开启 MFA',
      description: null,
      severity: 'high',
      passed: false,
      note: null,
      evidence: null,
      checkedByUserId: '2',
      checkedAt: BASE_DATE,
      createdAt: BASE_DATE,
      updatedAt: BASE_DATE,
    },
    {
      id: 'res-2',
      runId: 'run-1',
      itemKey: 'logs',
      title: '日志留存',
      description: null,
      severity: 'medium',
      passed: true,
      note: null,
      evidence: null,
      checkedByUserId: '2',
      checkedAt: BASE_DATE,
      createdAt: BASE_DATE,
      updatedAt: BASE_DATE,
    },
  ],
};

describe('W15-3 合规巡检风险接受前端', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', complianceChecksZh, true, true);
    void i18n.changeLanguage('zh');
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ user: null });
  });

  it('普通用户：列表渲染标题 / 严重度 / 状态 / 申请人 / 有效期，仅自己的待处理单有取消入口', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    mockedList.mockResolvedValue(pageOf([baseWaiver]));
    mockedCancel.mockResolvedValue({
      ...baseWaiver,
      status: 'cancelled',
      effectiveStatus: 'cancelled',
    });

    render(<WaiversTab />);

    expect(await screen.findByTestId('compliance-waivers-table')).toBeTruthy();
    expect(await screen.findByText('未开启 MFA')).toBeTruthy();
    expect(screen.getByText('高')).toBeTruthy();
    expect(screen.getByText('待处理')).toBeTruthy();
    expect(screen.getByText('alice')).toBeTruthy();
    expect(screen.getByText(formatDateTime(FUTURE_ISO))).toBeTruthy();
    expect(mockedList).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 }),
      expect.anything(),
    );

    expect(screen.queryByTestId('waiver-approve-wv-1')).toBeNull();
    expect(screen.queryByTestId('waiver-reject-wv-1')).toBeNull();

    fireEvent.click(screen.getByTestId('waiver-cancel-wv-1'));
    await waitFor(() => expect(mockedCancel).toHaveBeenCalledWith('wv-1'));
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(2));
  });

  it('管理员：对待处理单可见批准 / 驳回，填写备注批准后调用接口并刷新', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    mockedList.mockResolvedValue(pageOf([baseWaiver]));
    mockedApprove.mockResolvedValue({
      ...baseWaiver,
      status: 'approved',
      effectiveStatus: 'approved',
      decidedByUsername: 'admin',
      decidedAt: BASE_DATE,
      decisionNote: '同意，月底前整改',
    });

    render(<WaiversTab />);

    await screen.findByText('未开启 MFA');
    expect(screen.getByTestId('waiver-approve-wv-1')).toBeTruthy();
    expect(screen.getByTestId('waiver-reject-wv-1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('waiver-approve-wv-1'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByTestId('waiver-decision-note'), {
      target: { value: '  同意，月底前整改  ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /批\s*准/ }));

    await waitFor(() =>
      expect(mockedApprove).toHaveBeenCalledWith('wv-1', {
        decisionNote: '同意，月底前整改',
      }),
    );
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(2));
  });

  it('管理员：驳回待处理单（不填备注时传 null）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    mockedList.mockResolvedValue(pageOf([baseWaiver]));
    mockedReject.mockResolvedValue({
      ...baseWaiver,
      status: 'rejected',
      effectiveStatus: 'rejected',
      decidedByUsername: 'admin',
      decidedAt: BASE_DATE,
    });

    render(<WaiversTab />);

    await screen.findByText('未开启 MFA');
    fireEvent.click(screen.getByTestId('waiver-reject-wv-1'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /驳\s*回/ }));

    await waitFor(() =>
      expect(mockedReject).toHaveBeenCalledWith('wv-1', { decisionNote: null }),
    );
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(2));
  });

  it('失败结果行提供「申请风险接受」入口，弹窗提交理由与未来有效期', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    mockedGetRun.mockResolvedValue(runDetail);
    const future = dayjs().add(7, 'day');
    mockedCreate.mockResolvedValue({ ...baseWaiver });

    render(
      <RunDetailDrawer runId="run-1" onClose={vi.fn()} onChanged={vi.fn()} />,
    );

    expect(await screen.findByText('未开启 MFA')).toBeTruthy();
    expect(screen.getByTestId('waiver-request-res-1')).toBeTruthy();
    expect(screen.queryByTestId('waiver-request-res-2')).toBeNull();

    fireEvent.click(screen.getByTestId('waiver-request-res-1'));
    const reasonInput = await screen.findByTestId('waiver-reason');
    fireEvent.change(reasonInput, {
      target: { value: '  临时豁免，月底前整改  ' },
    });
    fireEvent.change(screen.getByTestId('mock-date-picker'), {
      target: { value: future.toISOString() },
    });
    fireEvent.click(screen.getByRole('button', { name: '提交申请' }));

    await waitFor(() =>
      expect(mockedCreate).toHaveBeenCalledWith({
        resultId: 'res-1',
        reason: '临时豁免，月底前整改',
        expiresAt: future.toISOString(),
      }),
    );
  });
});
