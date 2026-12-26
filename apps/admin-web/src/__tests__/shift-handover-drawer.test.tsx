// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../api/client';
import {
  SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS,
  SHIFT_HANDOVER_NOTE_MAX_LENGTH,
  SHIFT_HANDOVER_WINDOW_PRESETS,
  generateShiftHandover,
  type ShiftHandoverPacket,
} from '../api/shiftHandover';
import ShiftHandoverDrawer, {
  type ShiftHandoverDrawerProps,
} from '../components/handover/ShiftHandoverDrawer';
import { setLanguage } from '../i18n';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedClientPost = vi.mocked(client.post);
const mockedCopyText = vi.mocked(copyText);
const mockedMessage = vi.mocked(message);

const SAMPLE_SHA256 =
  'a3f9c12e7b40519d8c220fa94e61bc77d0e15f44a890123456789abc89b04d1f';

const SAMPLE_ACTIVE_PACKET: ShiftHandoverPacket = {
  generatedAt: '2026-12-26T19:30:00.000Z',
  windowHours: 12,
  generatedBy: 'alice-oncall',
  integritySha256: SAMPLE_SHA256,
  killSwitchActive: true,
  killSwitchSummary: '全局紧急停机：核心支付网关升级冻结中，预计 22:00 解除。',
  activeSessions: [
    {
      sessionId: 'sess-101',
      title: '排查订单履约超时根因',
      employeeName: 'SRE 值守助手',
      status: 'waiting_input',
      updatedAt: '2026-12-26T19:20:00.000Z',
    },
    {
      sessionId: 'sess-102',
      title: '巡检数据库慢查询',
      employeeName: 'DBA 巡检员',
      status: 'running',
      updatedAt: '2026-12-26T19:25:00.000Z',
    },
  ],
  pendingApprovals: [
    {
      approvalId: 'appr-201',
      toolName: 'kubectl_restart_deployment',
      sessionId: 'sess-101',
      waitingMinutes: 42,
      riskHint: '高风险生产集群重启命令，需要清理死锁连接池',
    },
  ],
  unresolvedFailures: [
    {
      taskId: 'task-301',
      taskName: '每日对账同步任务',
      executionId: 'exec-301',
      exitCode: 137,
      failedAt: '2026-12-26T19:10:00.000Z',
      errorPreview: 'ECONNRESET: upstream ledger timeout after 30000ms',
    },
  ],
  recentTriggers: [
    {
      triggerId: 'trig-401',
      name: '告警 Webhook · P1 支付超时',
      recentCount: 5,
      failedCount: 1,
    },
  ],
  checklist: [
    {
      id: 'kill-switch-active',
      severity: 'critical',
      textZh: '复核紧急熔断原因并确认解冻窗口',
      textEn: 'Review active Kill-Switch reason and confirm resume window',
      route: '/oncall',
    },
    {
      id: 'pending-approvals',
      severity: 'high',
      textZh: '处置 1 项高风险待审批工具调用',
      textEn: 'Handle 1 high-risk pending tool approval',
      route: '/inbox',
    },
    {
      id: 'active-sessions',
      severity: 'medium',
      textZh: '接管 2 个未结数字员工会话',
      textEn: 'Take over 2 active digital employee sessions',
      route: '/workbench',
    },
    {
      id: 'unresolved-failures',
      severity: 'high',
      textZh: '跟进未恢复失败任务：每日对账同步任务',
      textEn: 'Investigate unresolved failure: Daily Reconciliation Sync',
      route: '/executions/exec-301',
    },
    {
      id: 'recent-triggers',
      severity: 'info',
      textZh: '抽查近 12 小时入站触发失败记录',
      textEn: 'Spot-check failed inbound triggers in last 12h',
      route: '/inbound-triggers',
    },
  ],
  outgoingNote: '21:30 有支付网关变更评审，注意观察对账重试结果。',
  markdown: [
    '# 企业值班交接单（近 12 小时）',
    '',
    `- **SHA-256**: \`${SAMPLE_SHA256}\``,
    '- **Kill-Switch**: 激活',
    '',
    '## 交班人备注',
    '21:30 有支付网关变更评审，注意观察对账重试结果。',
  ].join('\n'),
  degradedSections: ['recentTriggers'],
};

const SAMPLE_HEALTHY_PACKET: ShiftHandoverPacket = {
  generatedAt: '2026-12-26T20:00:00.000Z',
  windowHours: 24,
  generatedBy: 'bob-oncall',
  integritySha256: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
  killSwitchActive: false,
  killSwitchSummary: null,
  activeSessions: [],
  pendingApprovals: [],
  unresolvedFailures: [],
  recentTriggers: [],
  checklist: [],
  outgoingNote: '夜间班次运行平稳，无遗留告警。',
  markdown: '# Shift Handover (24h)\n\nAll systems normal.',
  degradedSections: [],
};

function LocationProbe() {
  const loc = useLocation();
  return (
    <div data-testid="current-route">
      {loc.pathname}
      {loc.search}
    </div>
  );
}

function renderDrawer(
  props: Partial<ShiftHandoverDrawerProps> = {},
  options: { dark?: boolean } = {},
) {
  const onClose = props.onClose ?? vi.fn();
  const utils = render(
    <ConfigProvider
      theme={options.dark ? { algorithm: theme.darkAlgorithm } : undefined}
    >
      <MemoryRouter initialEntries={['/dashboard']}>
        <LocationProbe />
        <Routes>
          <Route
            path="*"
            element={
              <ShiftHandoverDrawer
                open={props.open ?? true}
                onClose={onClose}
                defaultWindowHours={props.defaultWindowHours}
                defaultOutgoingNote={props.defaultOutgoingNote}
                autoGenerateOnOpen={props.autoGenerateOnOpen}
                onGenerated={props.onGenerated}
              />
            }
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
  return { ...utils, onClose };
}

describe('ShiftHandoverDrawer & shiftHandover API', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await act(async () => {
      await setLanguage('zh');
    });
    mockedClientPost.mockResolvedValue(SAMPLE_ACTIVE_PACKET);
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(async () => {
    cleanup();
    await act(async () => {
      await setLanguage('zh');
    });
  });

  it('API 客户端按契约 POST /shift-handover/generate 并裁剪空白备注', async () => {
    const controller = new AbortController();
    await generateShiftHandover(
      { windowHours: 24, outgoingNote: '   ', lang: 'en' },
      controller.signal,
    );

    expect(SHIFT_HANDOVER_WINDOW_PRESETS).toEqual([8, 12, 24]);
    expect(SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS).toBe(12);
    expect(SHIFT_HANDOVER_NOTE_MAX_LENGTH).toBe(2000);
    expect(mockedClientPost).toHaveBeenCalledWith(
      '/shift-handover/generate',
      { windowHours: 24, lang: 'en' },
      { signal: controller.signal },
    );

    await generateShiftHandover({ windowHours: 8, outgoingNote: '  交接给夜班  ', lang: 'zh' });
    expect(mockedClientPost).toHaveBeenLastCalledWith(
      '/shift-handover/generate',
      { windowHours: 8, outgoingNote: '交接给夜班', lang: 'zh' },
      undefined,
    );
  });

  it('打开抽屉自动生成交接单，展示 Kill-Switch 警示、SHA-256 微标、降级提示与分区折叠卡', async () => {
    renderDrawer();

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-kill-switch-alert')).toBeTruthy();
    });

    expect(mockedClientPost).toHaveBeenCalledWith(
      '/shift-handover/generate',
      { windowHours: 12, lang: 'zh' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    // 醒目 Kill-Switch 警示条
    const ksAlert = screen.getByTestId('shift-handover-kill-switch-alert');
    expect(ksAlert.textContent).toContain('紧急熔断（Kill-Switch）处于激活状态');
    expect(ksAlert.textContent).toContain('核心支付网关升级冻结中');

    // SHA-256 防篡改摘要微标与点击复制
    const shaBadge = screen.getByTestId('shift-handover-integrity-badge');
    expect(shaBadge.textContent).toContain('SHA-256');
    expect(shaBadge.textContent).toContain('a3f9c12e7b40…89b04d1f');

    fireEvent.click(shaBadge);
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(SAMPLE_SHA256);
    });
    expect(mockedMessage.success).toHaveBeenCalled();

    // 降级分区提示
    expect(screen.getByTestId('shift-handover-degraded-alert').textContent).toContain(
      '近期入站触发',
    );

    // 已留存备注回显
    expect(screen.getByTestId('shift-handover-outgoing-note-box').textContent).toContain(
      '21:30 有支付网关变更评审',
    );

    // 三个核心分区折叠卡内容（未结会话、待审批、未恢复失败）与近期入站触发
    expect(screen.getByTestId('shift-handover-section-sessions').textContent).toContain(
      '排查订单履约超时根因',
    );
    expect(screen.getByTestId('shift-handover-section-approvals').textContent).toContain(
      'kubectl_restart_deployment',
    );
    expect(screen.getByTestId('shift-handover-section-approvals').textContent).toContain(
      '已等 42 分钟',
    );
    expect(screen.getByTestId('shift-handover-section-approvals').textContent).toContain(
      '高风险生产集群重启命令',
    );
    expect(screen.getByTestId('shift-handover-section-failures').textContent).toContain(
      '每日对账同步任务',
    );
    expect(screen.getByTestId('shift-handover-section-failures').textContent).toContain(
      'exit 137',
    );
    expect(screen.getByTestId('shift-handover-section-failures').textContent).toContain(
      'ECONNRESET',
    );
    expect(screen.getByTestId('shift-handover-section-triggers').textContent).toContain(
      '告警 Webhook · P1 支付超时',
    );
    expect(screen.getByTestId('shift-handover-section-triggers').textContent).toContain(
      '投递 5 次',
    );
    expect(screen.getByTestId('shift-handover-section-triggers').textContent).toContain(
      '失败 1 次',
    );
  });

  it('切换班次窗口（8h/12h/24h）、填写交班备注并点击生成交接单可提交新参数', async () => {
    renderDrawer();

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-meta-bar')).toBeTruthy();
    });

    mockedClientPost.mockResolvedValueOnce(SAMPLE_HEALTHY_PACKET);

    // 切换窗口为 24h
    const segmented = screen.getByTestId('shift-handover-window-segmented');
    fireEvent.click(within(segmented).getByText('24h'));

    // 输入交班备注
    const noteInput = screen.getByTestId('shift-handover-note-input');
    fireEvent.change(noteInput, { target: { value: '夜间班次运行平稳，无遗留告警。' } });

    // 点击「生成交接单」
    fireEvent.click(screen.getByTestId('shift-handover-generate-btn'));

    await waitFor(() => {
      expect(mockedClientPost).toHaveBeenLastCalledWith(
        '/shift-handover/generate',
        {
          windowHours: 24,
          outgoingNote: '夜间班次运行平稳，无遗留告警。',
          lang: 'zh',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    // 切换到无熔断、全清空态
    await waitFor(() => {
      expect(screen.queryByTestId('shift-handover-kill-switch-alert')).toBeNull();
    });
    expect(screen.getByTestId('shift-handover-meta-bar').textContent).toContain('bob-oncall');
    expect(screen.getByTestId('shift-handover-meta-bar').textContent).toContain('熔断未触发');
    expect(screen.getByTestId('shift-handover-checklist-empty')).toBeTruthy();
    expect(screen.getByTestId('shift-handover-sessions-empty')).toBeTruthy();
    expect(screen.getByTestId('shift-handover-approvals-empty')).toBeTruthy();
    expect(screen.getByTestId('shift-handover-failures-empty')).toBeTruthy();
  });

  it('接班人逐项核对清单支持勾选进度 3 / 5 已确认、全选/重置与点击直达治理页', async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-checklist-progress-text').textContent).toBe(
        '0 / 5 已确认',
      );
    });

    // 逐项勾选 3 项 → 显示 3 / 5 已确认
    fireEvent.click(screen.getByTestId('shift-handover-checklist-checkbox-kill-switch-active'));
    fireEvent.click(screen.getByTestId('shift-handover-checklist-checkbox-pending-approvals'));
    fireEvent.click(screen.getByTestId('shift-handover-checklist-checkbox-active-sessions'));

    expect(screen.getByTestId('shift-handover-checklist-progress-text').textContent).toBe(
      '3 / 5 已确认',
    );

    // 全部确认 / 重置勾选
    fireEvent.click(screen.getByTestId('shift-handover-checklist-toggle-all'));
    expect(screen.getByTestId('shift-handover-checklist-progress-text').textContent).toBe(
      '5 / 5 已确认',
    );
    fireEvent.click(screen.getByTestId('shift-handover-checklist-toggle-all'));
    expect(screen.getByTestId('shift-handover-checklist-progress-text').textContent).toBe(
      '0 / 5 已确认',
    );

    // 点击清单条目直达对应治理页并关闭抽屉
    fireEvent.click(screen.getByTestId('shift-handover-checklist-nav-unresolved-failures'));
    expect(screen.getByTestId('current-route').textContent).toBe('/executions/exec-301');
    expect(onClose).toHaveBeenCalledTimes(1);

    // 点击未结会话行直达工作台会话深链
    fireEvent.click(screen.getByTestId('shift-handover-session-nav-0'));
    expect(screen.getByTestId('current-route').textContent).toBe('/workbench?sessionId=sess-101');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('底部固定操作栏支持一键复制 Markdown 与下载 .md 档案，并处理复制失败反馈', async () => {
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:shift-handover-test');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const appendSpy = vi.spyOn(document.body, 'appendChild');

    try {
      renderDrawer();

      await waitFor(() => {
        expect(screen.getByTestId('shift-handover-meta-bar')).toBeTruthy();
        expect(
          (screen.getByTestId('shift-handover-copy-markdown') as HTMLButtonElement).disabled,
        ).toBe(false);
      });

      // 一键复制成功
      fireEvent.click(screen.getByTestId('shift-handover-copy-markdown'));
      await waitFor(() => {
        expect(mockedCopyText).toHaveBeenCalledWith(SAMPLE_ACTIVE_PACKET.markdown);
      });
      expect(mockedMessage.success).toHaveBeenCalledWith(
        '已复制 Markdown 值班交接单到剪贴板',
      );
      expect(screen.getByTestId('shift-handover-copy-markdown').textContent).toContain(
        '已复制 Markdown',
      );

      // 一键复制失败提示
      mockedCopyText.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByTestId('shift-handover-copy-markdown'));
      await waitFor(() => {
        expect(mockedMessage.error).toHaveBeenCalled();
      });

      // 下载 .md 档案
      fireEvent.click(screen.getByTestId('shift-handover-download-markdown'));
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      const blobArg = createObjectUrlSpy.mock.calls[0][0] as Blob;
      expect(blobArg).toBeInstanceOf(Blob);
      expect(blobArg.type).toContain('text/markdown');
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:shift-handover-test');

      const appendedAnchor = appendSpy.mock.calls
        .map((call) => call[0])
        .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
      expect(appendedAnchor?.download).toBe('shift-handover-12h-zh-2026-12-26-a3f9c12e.md');
    } finally {
      createObjectUrlSpy.mockRestore();
      revokeObjectUrlSpy.mockRestore();
      anchorClickSpy.mockRestore();
      appendSpy.mockRestore();
    }
  });

  it('支持英文模式与暗色主题正常渲染，并按语言渲染核对项 textEn', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    renderDrawer({}, { dark: true });

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-kill-switch-alert')).toBeTruthy();
    });

    expect(mockedClientPost).toHaveBeenCalledWith(
      '/shift-handover/generate',
      { windowHours: 12, lang: 'en' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId('shift-handover-generate-btn').textContent).toContain(
      'Generate Handover',
    );
    expect(screen.getByTestId('shift-handover-kill-switch-alert').textContent).toContain(
      'Emergency Kill-Switch is ACTIVE',
    );
    expect(screen.getByTestId('shift-handover-checklist-card').textContent).toContain(
      'Review active Kill-Switch reason and confirm resume window',
    );
    expect(screen.getByTestId('shift-handover-checklist-progress-text').textContent).toBe(
      '0 / 5 confirmed',
    );
    expect(screen.getByTestId('shift-handover-copy-markdown').textContent).toContain(
      'Copy Markdown Handover',
    );
    expect(screen.getByTestId('shift-handover-download-markdown').textContent).toContain(
      'Download .md Archive',
    );
  });

  it('首载失败显示 StateError 并支持重试，刷新失败保留已有交接快照', async () => {
    mockedClientPost.mockRejectedValueOnce(new Error('Backend unavailable'));
    renderDrawer();

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-error')).toBeTruthy();
    });

    // 通过 StateError 重试按钮恢复成功
    mockedClientPost.mockResolvedValueOnce(SAMPLE_ACTIVE_PACKET);
    const errorBox = screen.getByTestId('shift-handover-error');
    fireEvent.click(within(errorBox).getByRole('button', { name: /重试|Retry/i }));

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-meta-bar')).toBeTruthy();
      expect(
        screen.getByTestId('shift-handover-generate-btn').className,
      ).not.toContain('ant-btn-loading');
    });

    // 刷新失败时保留上次快照 + 展示内联告警
    mockedClientPost.mockRejectedValueOnce(new Error('Transient timeout'));
    fireEvent.click(screen.getByTestId('shift-handover-generate-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('shift-handover-refresh-error')).toBeTruthy();
    });
    expect(screen.getByTestId('shift-handover-meta-bar')).toBeTruthy();
  });
});
