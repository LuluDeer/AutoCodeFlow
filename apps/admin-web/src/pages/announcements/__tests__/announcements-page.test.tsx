/**
 * W7-1：公司公告与已读回执页面组件测试。
 *
 * mock `api/announcements`：
 *  - 普通用户列表渲染（置顶 / 未读标记 / 未读计数），不显示管理按钮；
 *  - 打开详情抽屉并显示正文与已读按钮；
 *  - 管理员可见新建 / 编辑 / 发布 / 归档 / 删除入口。
 * 本文件是切片 W7-1 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';
import AnnouncementsPage from '../AnnouncementsPage';
import {
  getAnnouncement,
  listAnnouncements,
  unreadCount,
} from '../../../api/announcements';
import { useAuthStore } from '../../../store/auth';
import announcementsZh from '../../../locales/groups/announcements.zh';
import type { Announcement } from '../types';

vi.mock('../../../api/announcements', () => ({
  listAnnouncements: vi.fn(),
  getAnnouncement: vi.fn(),
  unreadCount: vi.fn(),
  createAnnouncement: vi.fn(),
  updateAnnouncement: vi.fn(),
  publishAnnouncement: vi.fn(),
  archiveAnnouncement: vi.fn(),
  deleteAnnouncement: vi.fn(),
  markAnnouncementRead: vi.fn(),
}));

const mockedList = vi.mocked(listAnnouncements);
const mockedGet = vi.mocked(getAnnouncement);
const mockedUnread = vi.mocked(unreadCount);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const baseDate = '2026-12-24T10:00:00Z';

const unreadAnnouncement: Announcement = {
  id: '11111111-1111-4111-8111-111111111111',
  title: '置顶公告',
  content: '公告正文内容',
  category: '行政',
  priority: 'important',
  audienceType: 'all',
  audienceRoles: [],
  audienceProjectIds: [],
  status: 'published',
  pinned: true,
  publishedAt: baseDate,
  expiresAt: null,
  createdByUserId: '1',
  createdAt: baseDate,
  updatedAt: baseDate,
  read: false,
};

const readAnnouncement: Announcement = {
  ...unreadAnnouncement,
  id: '22222222-2222-4222-8222-222222222222',
  title: '已读公告',
  pinned: false,
  priority: 'normal',
  category: null,
  read: true,
};

const draftAnnouncement: Announcement = {
  ...unreadAnnouncement,
  id: '33333333-3333-4333-8333-333333333333',
  title: '草稿公告',
  status: 'draft',
  publishedAt: null,
  pinned: false,
  read: false,
};

function page() {
  return render(
    <MemoryRouter>
      <AnnouncementsPage />
    </MemoryRouter>,
  );
}

describe('W7-1 AnnouncementsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', announcementsZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    mockedList.mockResolvedValue({
      items: [unreadAnnouncement, readAnnouncement],
      total: 2,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
    mockedUnread.mockResolvedValue({ count: 1 });
    mockedGet.mockResolvedValue(unreadAnnouncement);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ user: null });
  });

  it('普通用户列表渲染置顶 / 未读标记 / 未读计数，不显示新建按钮', async () => {
    page();

    await waitFor(() => {
      expect(screen.getByText('置顶公告')).toBeTruthy();
    });
    expect(screen.getByText('已读公告')).toBeTruthy();
    expect(screen.getAllByText('置顶').length).toBeGreaterThan(0);
    expect(screen.getAllByText('未读').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已读').length).toBeGreaterThan(0);
    expect(screen.getByText('1 条未读')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /新建公告/ })).toBeNull();
    expect(mockedList).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 }),
      expect.anything(),
    );
  });

  it('点击标题打开详情抽屉并显示正文与已读按钮', async () => {
    page();

    await waitFor(() => {
      expect(screen.getByText('置顶公告')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('置顶公告'));
    });

    await waitFor(() => {
      expect(screen.getAllByText('公告详情').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('公告正文内容')).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: '标记已读' }).length,
    ).toBeGreaterThan(0);
  });

  it('管理员可见新建 / 编辑 / 发布 / 归档 / 删除入口', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
    mockedList.mockResolvedValue({
      items: [draftAnnouncement],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });

    page();

    await waitFor(() => {
      expect(screen.getByText('草稿公告')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /新建公告/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /编\s*辑/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /发\s*布/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /归\s*档/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /删\s*除/ })).toBeTruthy();
  });
});
