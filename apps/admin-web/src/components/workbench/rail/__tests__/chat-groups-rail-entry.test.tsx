// @vitest-environment jsdom
/**
 * Wave 62 · 工作台会话栏「群聊」入口定向单测。
 * 覆盖：纯函数目标路径/汇总、入口渲染（群数/未读徽标）、无未读不显示 0 徽标、
 * 点击导航（有未读直达 ?groupId=）、失败/空列表静默隐藏、Router 内 navigate、
 * 与 WorkbenchSessionRail 的挂载集成。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../../i18n';
import {
  ChatGroupsRailEntry,
  chatGroupsRailTargetPath,
  summarizeChatGroups,
} from '../ChatGroupsRailEntry';
import { listChatGroups } from '../../../../api/chatGroups';
import WorkbenchSessionRail from '../../WorkbenchSessionRail';

vi.mock('../../../../api/chatGroups', () => ({ listChatGroups: vi.fn() }));

const mockedListChatGroups = vi.mocked(listChatGroups);

type Group = {
  id: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  memberCount: number;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
};

function group(overrides: Partial<Group> = {}): Group {
  return {
    id: 'g-1',
    name: '值班群',
    description: null,
    status: 'active',
    memberCount: 2,
    unreadCount: 0,
    lastMessageAt: null,
    lastMessagePreview: null,
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

beforeEach(async () => {
  await setLanguage('zh');
  mockedListChatGroups.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('群聊入口纯函数', () => {
  it('有未读时直达首个有未读的活跃群，否则进群列表', () => {
    expect(chatGroupsRailTargetPath([group()])).toBe('/chat-groups');
    expect(
      chatGroupsRailTargetPath([
        group({ id: 'g-1', unreadCount: 0 }),
        group({ id: 'g-2', unreadCount: 3 }),
        group({ id: 'g-3', unreadCount: 1 }),
      ]),
    ).toBe('/chat-groups?groupId=g-2');
  });

  it('归档群不计入未读与目标路径', () => {
    expect(
      chatGroupsRailTargetPath([group({ id: 'g-arch', status: 'archived', unreadCount: 9 })]),
    ).toBe('/chat-groups');
    const summary = summarizeChatGroups([
      group({ id: 'a', status: 'archived', unreadCount: 5 }),
      group({ id: 'b', unreadCount: 2 }),
      group({ id: 'c', unreadCount: 1 }),
    ]);
    expect(summary?.groupCount).toBe(2);
    expect(summary?.unreadTotal).toBe(3);
  });

  it('无活跃群返回 null（入口隐藏）', () => {
    expect(summarizeChatGroups([])).toBeNull();
    expect(summarizeChatGroups([group({ status: 'archived' })])).toBeNull();
  });
});

describe('ChatGroupsRailEntry 渲染与交互', () => {
  it('显示群数量与未读合计，点击有未读时跳首个有未读的群', async () => {
    const onNavigate = vi.fn();
    const loadGroups = vi.fn().mockResolvedValue([
      group({ id: 'g-1', unreadCount: 0 }),
      group({ id: 'g-2', unreadCount: 3 }),
      group({ id: 'g-3', unreadCount: 1 }),
    ]);
    render(<ChatGroupsRailEntry loadGroups={loadGroups} onNavigate={onNavigate} />);
    const entry = await screen.findByTestId('workbench-rail-chat-groups');
    expect(screen.getByTestId('workbench-rail-chat-groups-count').textContent).toBe('3');
    expect(screen.getByTestId('workbench-rail-chat-groups-unread').textContent).toBe('4');
    expect(entry.getAttribute('aria-label')).toBeTruthy();
    fireEvent.click(entry);
    expect(onNavigate).toHaveBeenCalledWith('/chat-groups?groupId=g-2');
  });

  it('无未读时不渲染未读徽标（不显示假 0），点击进群列表', async () => {
    const onNavigate = vi.fn();
    const loadGroups = vi.fn().mockResolvedValue([group({ id: 'g-1', unreadCount: 0 })]);
    render(<ChatGroupsRailEntry loadGroups={loadGroups} onNavigate={onNavigate} />);
    const entry = await screen.findByTestId('workbench-rail-chat-groups');
    expect(screen.queryByTestId('workbench-rail-chat-groups-unread')).toBeNull();
    fireEvent.click(entry);
    expect(onNavigate).toHaveBeenCalledWith('/chat-groups');
  });

  it('加载失败时静默隐藏（不抛错、不显示入口）', async () => {
    const loadGroups = vi.fn().mockRejectedValue(new Error('network down'));
    const { container } = render(<ChatGroupsRailEntry loadGroups={loadGroups} />);
    await waitFor(() => expect(loadGroups).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector('[data-testid="workbench-rail-chat-groups"]')).toBeNull();
  });

  it('空列表时隐藏入口', async () => {
    const loadGroups = vi.fn().mockResolvedValue([]);
    const { container } = render(<ChatGroupsRailEntry loadGroups={loadGroups} />);
    await waitFor(() => expect(loadGroups).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.querySelector('[data-testid="workbench-rail-chat-groups"]')).toBeNull();
  });

  it('Router 上下文内用 navigate 跳转（不依赖注入回调）', async () => {
    mockedListChatGroups.mockResolvedValue({ items: [group({ id: 'g-9', unreadCount: 2 })] });
    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <Routes>
          <Route path="/workbench" element={<ChatGroupsRailEntry />} />
          <Route path="/chat-groups" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    const entry = await screen.findByTestId('workbench-rail-chat-groups');
    fireEvent.click(entry);
    expect(await screen.findByTestId('location-probe')).toBeTruthy();
    expect(screen.getByTestId('location-probe').textContent).toBe('/chat-groups?groupId=g-9');
  });
});

describe('WorkbenchSessionRail 挂载', () => {
  it('会话栏内渲染群聊入口，点击跳转群聊页', async () => {
    mockedListChatGroups.mockResolvedValue({ items: [group({ id: 'g-1', unreadCount: 2 })] });
    render(
      <MemoryRouter initialEntries={['/workbench']}>
        <Routes>
          <Route
            path="/workbench"
            element={(
              <WorkbenchSessionRail
                sessions={[
                  { sessionId: 's-1', title: 'Alpha', kind: 'chat', status: 'running' },
                ]}
                state="ready"
                error={null}
                activeId={null}
                onNew={vi.fn()}
                onStarter={vi.fn()}
                onRestore={vi.fn()}
                onReload={vi.fn()}
              />
            )}
          />
          <Route path="/chat-groups" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    const entry = await screen.findByTestId('workbench-rail-chat-groups');
    expect(screen.getByTestId('workbench-rail-chat-groups-unread').textContent).toBe('2');
    fireEvent.click(entry);
    expect((await screen.findByTestId('location-probe')).textContent).toBe(
      '/chat-groups?groupId=g-1',
    );
  });
});
