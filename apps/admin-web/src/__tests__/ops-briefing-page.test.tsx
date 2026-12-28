// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as opsBriefingApi from '../api/opsBriefing';
import { setLanguage } from '../i18n';
import OpsBriefingPage, {
  type OpsBriefingMarkdownResponse,
  type OpsBriefingSummary,
} from '../pages/ops-briefing/OpsBriefingPage';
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

vi.mock('../api/opsBriefing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/opsBriefing')>();
  return {
    ...actual,
    getOpsBriefingSummary: vi.fn(),
    getOpsBriefingMarkdown: vi.fn(),
  };
});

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

const api = vi.mocked(opsBriefingApi, true);
const mockedCopyText = vi.mocked(copyText);
const mockedMessage = vi.mocked(message, true);

const SAMPLE_ATTENTION_SUMMARY: OpsBriefingSummary = {
  generatedAt: '2026-12-26T18:30:00.000Z',
  windowHours: 24,
  healthScore: 74,
  healthLevel: 'attention',
  executions: {
    total: 40,
    succeeded: 34,
    failed: 5,
    running: 1,
    passRatePct: 86.5,
    topFailingTasks: [
      {
        taskId: 'task-sync-erp',
        taskName: 'ERP 每日财务对账同步',
        failCount: 3,
        lastError: 'ETIMEDOUT: upstream ERP gateway timed out after 30000ms',
      },
      {
        taskId: 'task-ci-nightly',
        taskName: '夜间构建产物归档',
        failCount: 2,
        lastError: null,
      },
    ],
  },
  approvals: {
    pendingCount: 6,
    oldestPendingMinutes: 135,
  },
  sessions: {
    totalInWindow: 18,
    runningCount: 4,
    waitingApprovalCount: 2,
    failedCount: 1,
  },
  integrations: {
    unhealthyMcpCount: 1,
    failingSubscriptionsCount: 1,
    deadLetterCount: 2,
    expiringCredentialsCount: 1,
  },
  actionItems: [
    {
      severity: 'info',
      category: 'credentials',
      titleZh: '1 项 OAuth 凭据将于 7 天内到期',
      titleEn: '1 OAuth credential expires within 7 days',
      detailZh: '建议提前完成凭据刷新，避免自动任务中断。',
      detailEn: 'Refresh credentials early to prevent automation disruptions.',
      route: '/my-credentials',
      count: 1,
    },
    {
      severity: 'critical',
      category: 'integrations',
      titleZh: 'MCP 服务不可用且存在死信堆积',
      titleEn: 'Unhealthy MCP server with dead-letter backlog',
      detailZh: '1 个 MCP 服务离线，2 条事件投递进入死信队列。',
      detailEn: '1 MCP server offline and 2 events routed to dead-letter queue.',
      route: '/mcp-servers',
      count: 3,
    },
    {
      severity: 'high',
      category: 'approvals',
      titleZh: '6 项人工审批待处置，最长已等待超 2 小时',
      titleEn: '6 approvals pending for over 2 hours',
      detailZh: '请值班负责人尽快在收件箱完成审批放行。',
      detailEn: 'Please review pending items in Inbox promptly.',
      route: '/inbox',
      count: 6,
    },
  ],
  degradedSections: ['subscriptions'],
};

const SAMPLE_HEALTHY_SUMMARY: OpsBriefingSummary = {
  generatedAt: '2026-12-26T19:00:00.000Z',
  windowHours: 24,
  healthScore: 98,
  healthLevel: 'healthy',
  executions: {
    total: 25,
    succeeded: 25,
    failed: 0,
    running: 0,
    passRatePct: 100,
    topFailingTasks: [],
  },
  approvals: {
    pendingCount: 0,
    oldestPendingMinutes: null,
  },
  sessions: {
    totalInWindow: 10,
    runningCount: 3,
    waitingApprovalCount: 0,
    failedCount: 0,
  },
  integrations: {
    unhealthyMcpCount: 0,
    failingSubscriptionsCount: 0,
    deadLetterCount: 0,
    expiringCredentialsCount: 0,
  },
  actionItems: [],
  degradedSections: [],
};

const SAMPLE_MARKDOWN_ZH: OpsBriefingMarkdownResponse = {
  markdown: [
    '# 自动化运行简报（近 24 小时）',
    '',
    '## 运行概览',
    '- **健康分**: `74 / 100`',
    '- 任务通过率: 86.5%',
    '',
    '| 维度 | 状态 |',
    '| --- | --- |',
    '| 审批积压 | 6 项 |',
  ].join('\n'),
  generatedAt: '2026-12-26T18:30:00.000Z',
  healthScore: 74,
  windowHours: 24,
  lang: 'zh',
  filename: 'ops-briefing-24h-zh.md',
};

const SAMPLE_MARKDOWN_EN: OpsBriefingMarkdownResponse = {
  markdown: [
    '# Automation Ops Briefing (Last 24h)',
    '',
    '## Overview',
    '- **Health Score**: `74 / 100`',
  ].join('\n'),
  generatedAt: '2026-12-26T18:30:00.000Z',
  healthScore: 74,
  windowHours: 24,
  lang: 'en',
  filename: 'ops-briefing-24h-en.md',
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-route">{loc.pathname}</div>;
}

function renderPage() {
  return render(
    <ConfigProvider>
      <MemoryRouter initialEntries={['/ops-briefing']}>
        <LocationProbe />
        <Routes>
          <Route path="/ops-briefing" element={<OpsBriefingPage />} />
          <Route path="*" element={<div data-testid="target-page">navigated</div>} />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('OpsBriefingPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await act(async () => {
      await setLanguage('zh');
    });
    api.getOpsBriefingSummary.mockResolvedValue(SAMPLE_ATTENTION_SUMMARY);
    api.getOpsBriefingMarkdown.mockImplementation(async (params) =>
      params?.lang === 'en' ? SAMPLE_MARKDOWN_EN : SAMPLE_MARKDOWN_ZH,
    );
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(async () => {
    cleanup();
    await act(async () => {
      await setLanguage('zh');
    });
  });

  it('渲染健康分仪表、降级提示、4 张核心 KPI、按严重度排序的待办清单与高频失败任务榜', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('74');
    });

    expect(api.getOpsBriefingSummary).toHaveBeenCalledWith(
      { windowHours: 24 },
      expect.any(AbortSignal),
    );
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-level-tag').textContent).toContain('需关注');
    });

    // 降级分区温和提示
    const degradedAlert = screen.getByTestId('ops-briefing-degraded-alert');
    expect(degradedAlert.textContent).toContain('事件订阅');

    // 4 张 KPI 卡片
    const execTile = screen.getByTestId('ops-briefing-kpi-executions').textContent ?? '';
    expect(execTile).toContain('86.5%');
    expect(execTile).toContain('失败 5 次');

    const approvalTile = screen.getByTestId('ops-briefing-kpi-approvals').textContent ?? '';
    expect(approvalTile).toContain('6');
    expect(approvalTile).toContain('2 小时 15 分');

    const sessionTile = screen.getByTestId('ops-briefing-kpi-sessions').textContent ?? '';
    expect(sessionTile).toContain('18');
    expect(sessionTile).toContain('异常 1');

    const integrationTile = screen.getByTestId('ops-briefing-kpi-integrations').textContent ?? '';
    expect(integrationTile).toContain('5');
    expect(integrationTile).toContain('异常 MCP 1');
    expect(integrationTile).toContain('死信 2');
    expect(integrationTile).toContain('临期凭据 1');

    // 待办清单按 severity 排序：critical -> high -> info
    const items = screen.getAllByTestId('ops-briefing-action-item');
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute('data-severity')).toBe('critical');
    expect(items[1].getAttribute('data-severity')).toBe('high');
    expect(items[2].getAttribute('data-severity')).toBe('info');

    // 高频失败任务榜
    const failingRows = screen.getAllByTestId('ops-briefing-failing-task-row');
    expect(failingRows).toHaveLength(2);
    expect(failingRows[0].textContent).toContain('ERP 每日财务对账同步');
    expect(failingRows[0].textContent).toContain('3 次失败');
    expect(failingRows[0].textContent).toContain('ETIMEDOUT');
    expect(failingRows[1].textContent).toContain('无最近错误摘要');
  });

  it('点击优先待办条目可一键直达 item.route，点击失败任务直达任务详情', async () => {
    renderPage();

    await waitFor(() => {
      expect(screen.getAllByTestId('ops-briefing-action-item')).toHaveLength(3);
    });

    fireEvent.click(screen.getAllByTestId('ops-briefing-action-item')[0]);
    expect(screen.getByTestId('current-route').textContent).toBe('/mcp-servers');

    cleanup();
    renderPage();
    await waitFor(() => {
      expect(screen.getAllByTestId('ops-briefing-failing-task-row')).toHaveLength(2);
    });

    const firstTaskBtn = within(screen.getAllByTestId('ops-briefing-failing-task-row')[0]).getByRole(
      'button',
      { name: 'ERP 每日财务对账同步' },
    );
    fireEvent.click(firstTaskBtn);
    expect(screen.getByTestId('current-route').textContent).toBe('/tasks/task-sync-erp');
  });

  it('切换时间窗口（24h / 72h / 7 天）与一键刷新正确触发对应 windowHours 查询', async () => {
    renderPage();

    await waitFor(() => {
      expect(api.getOpsBriefingSummary).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByText('72 小时'));
    await waitFor(() => {
      expect(api.getOpsBriefingSummary).toHaveBeenLastCalledWith(
        { windowHours: 72 },
        expect.any(AbortSignal),
      );
    });

    fireEvent.click(screen.getByText('7 天'));
    await waitFor(() => {
      expect(api.getOpsBriefingSummary).toHaveBeenLastCalledWith(
        { windowHours: 168 },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('ops-briefing-refresh-btn').className).not.toContain(
        'ant-btn-loading',
      );
    });

    fireEvent.click(screen.getByTestId('ops-briefing-refresh-btn'));
    await waitFor(() => {
      expect(api.getOpsBriefingSummary).toHaveBeenCalledTimes(4);
    });
  });

  it('支持复制 Markdown 简报（含剪贴板失败诚实提示）与下载 .md 文件', async () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:ops-briefing-test');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      renderPage();
      await waitFor(() => {
        expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('74');
      });

      // 复制成功
      fireEvent.click(screen.getByTestId('ops-briefing-copy-md-btn'));
      await waitFor(() => {
        expect(mockedCopyText).toHaveBeenCalledWith(SAMPLE_MARKDOWN_ZH.markdown);
        expect(mockedMessage.success).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('ops-briefing-copy-md-btn').className).not.toContain(
          'ant-btn-loading',
        );
      });

      // 剪贴板失败必须诚实报错，不能误报成功
      mockedCopyText.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByTestId('ops-briefing-copy-md-btn'));
      await waitFor(() => {
        expect(mockedMessage.error).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('ops-briefing-copy-md-btn').className).not.toContain(
          'ant-btn-loading',
        );
      });
      expect(mockedMessage.success).toHaveBeenCalledTimes(1);

      // 下载 .md
      fireEvent.click(screen.getByTestId('ops-briefing-download-md-btn'));
      await waitFor(() => {
        expect(createObjectURL).toHaveBeenCalledTimes(1);
      });
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:ops-briefing-test');
    } finally {
      anchorClickSpy.mockRestore();
    }
  });

  it('打开 Markdown 简报预览抽屉支持中英双语切换与排版/源码视图切换', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('74');
    });

    fireEvent.click(screen.getByTestId('ops-briefing-preview-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-markdown-rendered').textContent).toContain(
        '自动化运行简报（近 24 小时）',
      );
    });

    // 切换英文简报
    fireEvent.click(screen.getByText('English'));
    await waitFor(() => {
      expect(api.getOpsBriefingMarkdown).toHaveBeenCalledWith(
        { windowHours: 24, lang: 'en' },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('ops-briefing-markdown-rendered').textContent).toContain(
        'Automation Ops Briefing (Last 24h)',
      );
    });

    // 切换源码视图
    fireEvent.click(screen.getByText('Markdown 源码'));
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-markdown-raw').textContent).toContain(
        '# Automation Ops Briefing (Last 24h)',
      );
    });
  });

  it('英文界面下自动呈现英文文案与英文待办条目，并拉取 lang=en 简报', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Automation Ops Briefing')).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-level-tag').textContent).toContain(
        'Needs Attention',
      );
    });
    expect(screen.getByText('Unhealthy MCP server with dead-letter backlog')).toBeTruthy();

    fireEvent.click(screen.getByTestId('ops-briefing-copy-md-btn'));
    await waitFor(() => {
      expect(api.getOpsBriefingMarkdown).toHaveBeenCalledWith(
        { windowHours: 24, lang: 'en' },
        undefined,
      );
      expect(mockedCopyText).toHaveBeenCalledWith(SAMPLE_MARKDOWN_EN.markdown);
    });
  });

  it('接口错误时展示 StateError 并支持重试恢复，健康无隐患时渲染空态', async () => {
    api.getOpsBriefingSummary
      .mockRejectedValueOnce(new Error('Briefing backend unavailable'))
      .mockResolvedValueOnce(SAMPLE_HEALTHY_SUMMARY);

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('state-error').textContent).toContain(
        'Briefing backend unavailable',
      );
    });

    const retryBtn = within(screen.getByTestId('state-error')).getByRole('button', {
      name: /重试|Retry/,
    });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('ops-briefing-health-score').textContent).toBe('98');
    });
    expect(screen.getByTestId('ops-briefing-health-level-tag').textContent).toContain('健康');
    expect(screen.queryByTestId('ops-briefing-degraded-alert')).toBeNull();
    expect(screen.getByTestId('ops-briefing-action-items-empty')).toBeTruthy();
    expect(screen.getByTestId('ops-briefing-top-failing-empty')).toBeTruthy();
  });

  it('尊重 prefers-reduced-motion 并禁用 SVG 圆环过渡（且绝不使用 transition: all）', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      renderPage();
      await waitFor(() => {
        expect(screen.getByTestId('ops-briefing-health-ring-progress')).toBeTruthy();
      });
      const circle = screen.getByTestId('ops-briefing-health-ring-progress');
      expect(circle.style.transition).toBe('none');
      expect(circle.style.transition).not.toContain('all');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });
});
