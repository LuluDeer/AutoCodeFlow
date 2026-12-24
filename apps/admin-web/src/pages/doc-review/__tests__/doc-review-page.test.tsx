/**
 * W6-8 知识库文档复审页面挂载测试（单测 / 内存替身级）。
 *
 * 只证明「页面能挂载、列表按契约字段渲染、管理员多出统计卡与补建入口、
 * 非管理员不请求统计」；不证明真实后端持久化与浏览器路径。
 * 词条在本文件内注册到 i18n 实例：本切片 unit 尚未合并进 locales 仓库 barrel
 * （lead 接线），测试不依赖生成物。
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import zhUnit from '../../../locales/groups/docReview.zh';
import DocReviewPage from '../DocReviewPage';
import {
  ensureDocReviews,
  getDocReviewStats,
  listDocReviews,
} from '../../../api/docReview';
import type { DocReviewView } from '../types';

vi.mock('../../../api/docReview', () => ({
  listDocReviews: vi.fn(),
  getDocReviewStats: vi.fn(),
  ensureDocReviews: vi.fn(),
  updateDocReview: vi.fn(),
  reviewDocReview: vi.fn(),
  snoozeDocReview: vi.fn(),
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

const REVIEW: DocReviewView = {
  id: '11111111-1111-4111-8111-111111111111',
  docId: '22222222-2222-4222-8222-222222222222',
  docTitle: '考勤制度',
  ownerUserId: '2',
  dueAt: '2026-11-01T00:00:00.000Z',
  status: 'pending',
  lastReviewedAt: null,
  lastNotifiedAt: null,
  notes: '季度核对',
  createdByUserId: '1',
  createdAt: '2026-08-01T00:00:00.000Z',
  updatedAt: '2026-08-01T00:00:00.000Z',
};

const listMock = vi.mocked(listDocReviews);
const statsMock = vi.mocked(getDocReviewStats);
const ensureMock = vi.mocked(ensureDocReviews);

const renderPage = () =>
  render(
    <MemoryRouter>
      <DocReviewPage />
    </MemoryRouter>,
  );

beforeEach(() => {
  i18n.addResourceBundle('zh', 'translation', zhUnit, true, true);
  listMock.mockResolvedValue({
    items: [REVIEW],
    total: 1,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  });
  statsMock.mockResolvedValue({ total: 3, due: 2, overdue: 1, reviewed: 1 });
  ensureMock.mockResolvedValue({ created: 1, skipped: 0 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DocReviewPage', () => {
  it('普通用户：渲染自己负责的记录，不请求统计、无补建入口', async () => {
    useAuthStore.setState({
      user: { id: 2, username: 'alice', role: 'user' },
    });

    renderPage();

    expect(await screen.findByText('考勤制度')).toBeTruthy();
    expect(screen.getByText('文档复审')).toBeTruthy();
    expect(screen.getByText('#2')).toBeTruthy();
    expect(screen.getByText('季度核对')).toBeTruthy();
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(statsMock).not.toHaveBeenCalled();
    expect(screen.queryByText('补建缺失记录')).toBeNull();
    expect(screen.queryByText('只看我的')).toBeNull();
  });

  it('管理员：渲染统计卡与补建入口，并请求统计端点', async () => {
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' },
    });

    renderPage();

    expect(await screen.findByText('考勤制度')).toBeTruthy();
    expect(statsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('补建缺失记录')).toBeTruthy();
    expect(screen.getByText('只看我的')).toBeTruthy();
    expect(screen.getByText('复审记录')).toBeTruthy();
  });
});
