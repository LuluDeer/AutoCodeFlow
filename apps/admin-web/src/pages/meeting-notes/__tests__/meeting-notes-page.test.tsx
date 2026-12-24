/**
 * W6-10：会议纪要与行动项页面组件测试。
 *
 * mock `api/meetingNotes`：
 *  - 列表渲染（时间 / 标题 / 状态 / 行动项进度）；
 *  - 「新建纪要」打开编辑器。
 * 本文件是切片 W6-10 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';
import MeetingNotesPage from '../MeetingNotesPage';
import { listMeetingNotes } from '../../../api/meetingNotes';
import meetingNotesZh from '../../../locales/groups/meetingNotes.zh';
import type { MeetingNote } from '../types';

vi.mock('../../../api/meetingNotes', () => ({
  listMeetingNotes: vi.fn(),
  createMeetingNote: vi.fn(),
  updateMeetingNote: vi.fn(),
  deleteMeetingNote: vi.fn(),
  finalizeMeetingNote: vi.fn(),
  createTaskForActionItem: vi.fn(),
  exportMeetingNote: vi.fn(),
}));

const mockedList = vi.mocked(listMeetingNotes);

// jsdom 缺口 polyfill（既有先例）：antd Table / Select / DatePicker 需要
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

const draftNote: MeetingNote = {
  id: '11111111-1111-4111-8111-111111111111',
  title: '周会',
  meetingAt: baseDate,
  organizerUserId: '2',
  attendeeUserIds: ['3'],
  agenda: '议程',
  content: '内容',
  decisions: [{ text: '照常推进', ownerUserId: null }],
  actionItems: [
    { title: '补文档', ownerUserId: null, dueAt: null, taskId: null },
    {
      title: '补测试',
      ownerUserId: null,
      dueAt: null,
      taskId: '22222222-2222-4222-8222-222222222222',
    },
  ],
  status: 'draft',
  createdByUserId: '2',
  createdAt: baseDate,
  updatedAt: baseDate,
};

const finalNote: MeetingNote = {
  ...draftNote,
  id: '33333333-3333-4333-8333-333333333333',
  title: '评审会',
  status: 'final',
  actionItems: [
    {
      title: '复盘',
      ownerUserId: null,
      dueAt: null,
      taskId: '44444444-4444-4444-8444-444444444444',
    },
  ],
};

function page() {
  return render(
    <MemoryRouter>
      <MeetingNotesPage />
    </MemoryRouter>,
  );
}

describe('W6-10 MeetingNotesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', meetingNotesZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
    mockedList.mockResolvedValue({
      items: [draftNote, finalNote],
      total: 2,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('渲染纪要列表：标题、状态与行动项进度', async () => {
    page();

    await waitFor(() => {
      expect(screen.getByText('周会')).toBeTruthy();
    });
    expect(screen.getByText('评审会')).toBeTruthy();
    expect(screen.getByText('草稿')).toBeTruthy();
    expect(screen.getByText('已完成')).toBeTruthy();
    // 草稿：2 项行动项里 1 项已生成任务；已完成纪要：1 项全部已生成
    expect(screen.getByText('1 / 2 已生成任务')).toBeTruthy();
    expect(screen.getByText('1 / 1 已生成任务')).toBeTruthy();
    expect(mockedList).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 }),
      expect.anything(),
    );
  });

  it('「新建纪要」打开编辑器弹窗', async () => {
    page();

    await waitFor(() => {
      expect(screen.getByText('周会')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '新建纪要' }));
    });

    await waitFor(() => {
      expect(screen.getByText('新建会议纪要')).toBeTruthy();
    });
  });
});
