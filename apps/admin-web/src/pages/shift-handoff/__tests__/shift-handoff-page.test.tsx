/**
 * W6-2 班次交接页面挂载测试（单测 / 内存替身级）。
 *
 * 只证明「页面能挂载、列表与详情抽屉按契约字段渲染、新建弹窗会拉快照预览」，
 * 不证明真实后端持久化、CAS 并发与浏览器路径（那由 service spec 与 lead 的
 * 集成验收覆盖）。HTTP 边界用 vi.mock 替换。
 *
 * 词条在本文件内注册到 i18n 实例：本切片的 unit 尚未合并进 locales/zh.ts
 * barrel（lead 接线），测试不能因此依赖生成物。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import zhUnit from '../../../locales/groups/shiftHandoff.zh';
import ShiftHandoffPage from '../ShiftHandoffPage';
import { shiftHandoffsApi } from '../../../api/shiftHandoff';
import type { ShiftHandoffView } from '../types';

vi.mock('../../../api/shiftHandoff', () => ({
  shiftHandoffsApi: {
    list: vi.fn(),
    current: vi.fn(),
    get: vi.fn(),
    preview: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    publish: vi.fn(),
    ack: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const HANDOFF: ShiftHandoffView = {
  id: '11111111-1111-4111-8111-111111111111',
  teamKey: 'ops',
  shiftLabel: '2026-12-24 白班',
  fromUserId: '2',
  toUserId: null,
  status: 'published',
  summary: '夜间批次回滚待复核',
  context: {
    openTasks: {
      count: 2,
      items: [
        { id: 't1', name: '夜间批次', status: 'paused' },
        { id: 't2', name: '证书续期', status: 'active' },
      ],
    },
    pendingApprovals: { count: 1 },
    activeSessions: { count: 3 },
    oncall: [],
    collectedAt: '2026-12-24T08:00:00.000Z',
    degraded: ['oncall'],
  },
  handoffAt: '2026-12-24T08:00:00.000Z',
  publishedAt: '2026-12-24T08:05:00.000Z',
  acknowledgedAt: null,
  createdAt: '2026-12-24T08:00:00.000Z',
  updatedAt: '2026-12-24T08:05:00.000Z',
};

const listMock = vi.mocked(shiftHandoffsApi.list);
const getMock = vi.mocked(shiftHandoffsApi.get);
const previewMock = vi.mocked(shiftHandoffsApi.preview);

const renderPage = () =>
  render(
    <MemoryRouter>
      <ShiftHandoffPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  i18n.addResourceBundle('zh', 'translation', zhUnit, true, true);
  useAuthStore.setState({
    user: { id: 2, username: 'alice', role: 'user' },
  });
  listMock.mockResolvedValue({
    list: [HANDOFF],
    items: [HANDOFF],
    total: 1,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  });
  getMock.mockResolvedValue(HANDOFF);
  previewMock.mockResolvedValue(HANDOFF.context);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ShiftHandoffPage', () => {
  it('挂载后按契约渲染列表行（班次 / 状态 / 未指定接班人 / 快照计数）', async () => {
    renderPage();

    expect(await screen.findByText('2026-12-24 白班')).toBeTruthy();
    expect(screen.getByText('已发布')).toBeTruthy();
    expect(screen.getByText('未指定')).toBeTruthy();
    expect(screen.getByText('未结 2')).toBeTruthy();
    expect(screen.getByText('待审批 1')).toBeTruthy();
    expect(screen.getByText('会话 3')).toBeTruthy();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it('打开详情抽屉：分区展示快照，采集失败的分区显式告警', async () => {
    renderPage();
    await screen.findByText('2026-12-24 白班');

    // antd 会给两个汉字的按钮自动插空格（渲染成「详 情」），按正则匹配
    fireEvent.click(screen.getByRole('button', { name: /详\s*情/ }));

    await waitFor(() => expect(getMock).toHaveBeenCalledWith(HANDOFF.id));
    expect(await screen.findByText('自动采集快照')).toBeTruthy();
    expect(screen.getByText('夜间批次')).toBeTruthy();
    expect(screen.getByText(/采集失败，已降级为 0/)).toBeTruthy();
  });

  it('新建弹窗打开即拉快照预览，并展示预览计数', async () => {
    renderPage();
    await screen.findByText('2026-12-24 白班');

    fireEvent.click(screen.getByRole('button', { name: /新建交接单/ }));

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('未结任务（2）')).toBeTruthy();
  });
});
