/**
 * 值班告警处理 Tab：告警日志加载失败时不得只弹 toast 后留下空表，必须在表格
 * 区域渲染页内错误占位（可读错误文案 + 重试按钮）；点击重试重新请求并恢复数据。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import i18n from '../i18n';
import { AlertsTab } from '../pages/oncall/AlertsTab';
import { listAlertLogs, routeAlert, ackAlert } from '../pages/oncall/api';

vi.mock('../pages/oncall/api', () => ({
  listAlertLogs: vi.fn(),
  routeAlert: vi.fn(),
  ackAlert: vi.fn(),
}));

const mockedApi = vi.mocked({ listAlertLogs, routeAlert, ackAlert });

const log = {
  id: 'log-1',
  fingerprint: 'fp-1',
  ruleId: 'rule-1',
  ruleName: 'critical 告警规则',
  severity: 'warning' as const,
  source: 'worker-1',
  title: '磁盘满',
  oncallUserId: 7,
  delivery: {},
  status: 'routed' as const,
  dedupCount: 0,
  ackedAt: null,
  escalatedAt: null,
  createdAt: '2026-12-24T08:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('AlertsTab 加载失败错误态', () => {
  it('日志加载失败 → 渲染错误占位与重试；重试成功后恢复表格并清掉错误态', async () => {
    mockedApi.listAlertLogs
      .mockRejectedValueOnce(new Error('403 Forbidden'))
      .mockResolvedValueOnce([log]);

    render(<AlertsTab />);

    const alert = await screen.findByTestId('state-error');
    expect(alert.textContent).toContain('加载失败');
    expect(alert.textContent).toContain('403');
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy();
    expect(screen.queryByText('磁盘满')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    expect(await screen.findByText('磁盘满')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(mockedApi.listAlertLogs).toHaveBeenCalledTimes(2);
  });
});
