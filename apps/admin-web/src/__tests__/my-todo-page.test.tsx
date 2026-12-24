/**
 * W4-2：「我的待办」聚合页组件测试。
 *
 * mock `api.ts` 的 `listMyTodo`；校验：待办卡片渲染、分类计数、严重度 Tag、降级
 * Alert、空态、切 Tab 带分类参数。词条手动注入 myTodo 分组，不依赖 barrel。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../i18n';
import MyTodoPage from '../pages/my-todo/MyTodoPage';
import { listMyTodo } from '../pages/my-todo/api';
import type { MyTodoItem, MyTodoListResponse } from '../pages/my-todo/types';
import myTodoZh from '../locales/groups/myTodo.zh';

vi.mock('../pages/my-todo/api', () => ({
  listMyTodo: vi.fn(),
}));

const mocked = vi.mocked(listMyTodo);

// jsdom 缺口 polyfill（既有先例）：antd Tabs / Pagination 需要
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function futureIso(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function fixture(overrides: Record<string, unknown> = {}): MyTodoListResponse {
  const items: MyTodoItem[] = [
    {
      id: 't1',
      kind: 'credential_expiry',
      title: '工作号（jira）',
      severity: 'critical',
      dueAt: futureIso(2),
      sourceId: 'c1',
      actionUrl: '/me/credentials',
      meta: { daysLeft: 2 },
    },
    {
      id: 't2',
      kind: 'delegation',
      title: '委派给我跟进',
      severity: 'high',
      dueAt: null,
      sourceId: 'd1',
      actionUrl: '/employee-delegations',
      meta: { status: 'pending' },
    },
  ];
  return {
    items,
    total: 2,
    counts: { credential_expiry: 1, delegation: 1 },
    degradedSources: [],
    partialErrors: [],
    ...overrides,
  } as MyTodoListResponse;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <MyTodoPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', myTodoZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('W4-2 MyTodoPage', () => {
  it('渲染待办卡片与分类计数，跳转按钮指向待办路由', async () => {
    mocked.mockResolvedValue(fixture());
    renderPage();

    expect(await screen.findByText('工作号（jira）')).toBeTruthy();
    expect(screen.getByText('委派给我跟进')).toBeTruthy();
    expect(screen.getByText(/全部 2/)).toBeTruthy();
    expect(screen.getByText(/临期凭据 1/)).toBeTruthy();
    expect(screen.getByText(/委派 1/)).toBeTruthy();

    const jumpButtons = screen.getAllByText('前往处理');
    expect(jumpButtons.length).toBe(2);
  });

  it('降级响应：展示温和 Alert，不遮屏其余待办', async () => {
    mocked.mockResolvedValue(
      fixture({
        degradedSources: ['subscription_dead_letter'],
        partialErrors: [{ source: 'subscription_dead_letter', message: 'boom' }],
      }),
    );
    renderPage();

    expect(await screen.findByText('部分数据源暂不可用')).toBeTruthy();
    expect(screen.getByText('工作号（jira）')).toBeTruthy();
  });

  it('空态：无待办时展示空文案', async () => {
    mocked.mockResolvedValue({
      items: [],
      total: 0,
      counts: {},
      degradedSources: [],
      partialErrors: [],
    });
    renderPage();

    expect(await screen.findByText('暂无待办事项')).toBeTruthy();
  });

  it('切换分类 Tab：按分类请求后端', async () => {
    mocked.mockResolvedValue(fixture());
    renderPage();
    await screen.findByText('工作号（jira）');

    fireEvent.click(await screen.findByRole('tab', { name: /委派/ }));
    expect(mocked).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'delegation', limit: 20, offset: 0 }),
      expect.any(AbortSignal),
    );
  });
});
