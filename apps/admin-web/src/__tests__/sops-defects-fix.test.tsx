/**
 * SOP 域已确证缺陷定向回归（不跑全量，避免 OOM）：
 *  #1 归档 409 二段确认：client 实际 reject 形态（顶层 errorCode/__status）必须触发；
 *     同时保留原始 Axios Error（response.data.errorCode + response.status）兼容。
 *  #2 移动端首屏加载中：骨架屏替代「暂无 SOP」。
 *  #3 深链 /sops?sop=<id> 单取失败：页内 StateError + 重试重开抽屉。
 *  #7 指派媒体读取失败：局部错误提示（不再静默写 [] 伪装「没有媒体」）。
 *  #9 归档 SOP 的「重派」入口与「指派」同门控（禁用，提交不会发出）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import { message } from '../utils/toast';
import type { Sop, SopAssignment } from '../api/sops';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(), get: vi.fn(), draft: vi.fn(), updateDraft: vi.fn(), publish: vi.fn(),
    deprecate: vi.fn(), restore: vi.fn(), cancelAssignments: vi.fn(), assign: vi.fn(),
    versions: vi.fn(), assignments: vi.fn(), assignment: vi.fn(), replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(), assignmentMedia: vi.fn(), viewMedia: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const sop: Sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published', currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: { goal: 'x' }, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const archived: Sop = { ...sop, id: 'sop-archived', slug: 'archived-demo', status: 'deprecated' };
const assignment: SopAssignment = {
  id: 'asg-1', sopId: 'sop-archived', sopVersion: '1.0.0', targetExecutorId: 'exec-1',
  targetAgentSessionId: null, status: 'failed', clarificationRound: 1, maxRounds: 5,
  resultJson: null, parentSessionId: null, pulledAt: '2026-01-01T01:00:00Z',
  lastProgressAt: null, progressJson: null, attempt: 1, lastReplyDeliveredAt: null,
  capabilitySnapshotJson: null, permissionProfileAtPull: null, assignedBy: 'tester',
  verificationStatus: null, verificationSessionId: null, verificationCheckedAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T02:00:00Z',
};

function renderPage(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SopsPage />
    </MemoryRouter>,
  );
}

/** client 拦截器的真实 reject：响应体本身 + 顶层 __status（无 .response）。 */
const clientReject = () => Object.assign(
  new Error('conflict'),
  { errorCode: 'SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS', __status: 409 },
);
/** 原始 Axios Error 形态（兼容路径）。 */
const axiosReject = () => Object.assign(new Error('Request failed with status code 409'), {
  response: { status: 409, data: { errorCode: 'SOP_ARCHIVE_HAS_ACTIVE_ASSIGNMENTS' } },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sopsApi.list).mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.get).mockResolvedValue(sop);
  vi.mocked(sopsApi.versions).mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockResolvedValue([]);
  vi.mocked(sopsApi.assignment).mockResolvedValue({ assignment, clarifications: [] });
  vi.mocked(sopsApi.assignmentMedia).mockResolvedValue([]);
  vi.mocked(sopsApi.deprecate).mockResolvedValue(sop);
  vi.mocked(sopsApi.cancelAssignments).mockResolvedValue({ cancelled: 2 } as never);
  vi.mocked(sopsApi.listAssignableExecutors).mockResolvedValue([]);
});

afterEach(() => {
  Modal.destroyAll();
  cleanup();
  vi.restoreAllMocks();
});

describe('#1 归档 409 二段确认（两种 reject 形态）', () => {
  const cases: Array<[string, () => unknown]> = [
    ['client 顶层 errorCode + __status', clientReject],
    ['原始 Axios Error response.data.errorCode + response.status', axiosReject],
  ];
  for (const [label, makeError] of cases) {
    it(`${label}：出现二段确认；确认后 cancelAssignments 调用且归档重试一次`, async () => {
      vi.mocked(sopsApi.deprecate).mockRejectedValueOnce(makeError() as never);
      renderPage();

      fireEvent.click(await screen.findByTestId('sop-archive-demo'));
      // 第一段 Popconfirm 确认（限定在 popover 内，页面上的归档按钮同名）
      const popover = await waitFor(() => {
        const el = document.querySelector('.ant-popover') as HTMLElement | null;
        expect(el).toBeTruthy();
        return el!;
      });
      fireEvent.click(within(popover).getByRole('button', { name: '归 档' }));

      // 第二段确认出现（此前恒不出现）；限定在命令式 Modal 内（Popconfirm 有同文案）
      const modal = await waitFor(() => {
        const el = document.querySelector('.ant-modal') as HTMLElement | null;
        expect(el).toBeTruthy();
        return el!;
      });
      expect(within(modal).getAllByText('SOP「demo」还有未结束的指派').length).toBeGreaterThan(0);
      fireEvent.click(within(modal).getByRole('button', { name: /取消指派并归档/ }));

      await waitFor(() => expect(sopsApi.cancelAssignments).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(sopsApi.deprecate).toHaveBeenCalledTimes(2));
      expect(sopsApi.deprecate).toHaveBeenNthCalledWith(1, 'sop-1');
      expect(sopsApi.deprecate).toHaveBeenNthCalledWith(2, 'sop-1');
    });
  }
});

describe('#2 移动端首屏骨架', () => {
  it('loading 且无数据时渲染 PageSkeleton，不渲染「暂无 SOP」', async () => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes('max-width: 768px'), media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    vi.mocked(sopsApi.list).mockReturnValue(new Promise(() => {}) as never);
    renderPage();
    expect(await screen.findByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByText('暂无 SOP')).toBeNull();
  });
});

describe('#3 深链加载失败页内错误态 + 重试', () => {
  it('get 失败出现 StateError，重试成功后抽屉打开', async () => {
    vi.mocked(sopsApi.list).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(sopsApi.get).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(sop);
    renderPage('/sops?sop=sop-remote');

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(sopsApi.get).toHaveBeenCalledWith('sop-remote');
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(sopsApi.get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('demo 1.0.0')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
  });
});

describe('#7 指派媒体读取失败局部提示', () => {
  it('assignmentMedia reject 后出现警告提示与重试，不静默伪装成「没有媒体」', async () => {
    vi.mocked(sopsApi.assignments).mockResolvedValue([{
      ...assignment, sopId: 'sop-1', id: 'asg-live', status: 'blocked',
    }]);
    vi.mocked(sopsApi.assignmentMedia).mockRejectedValue(new Error('media 500'));
    renderPage();
    await screen.findByText('Demo SOP');
    fireEvent.click(screen.getByText('详 情'));
    fireEvent.click(await screen.findByText('指派与澄清'));

    expect(await screen.findByTestId('sop-media-error')).toBeTruthy();
  });
});

describe('#7 静默轮询失败标记「数据可能过期」', () => {
  it('后台轮询 reject 后保留旧数据但出现陈旧标记（非阻断）', async () => {
    const pollTicks: Array<() => void> = [];
    const timerSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation((((cb: () => void) => {
      pollTicks.push(cb);
      return 1 as never;
    }) as unknown) as typeof globalThis.setInterval);
    try {
      vi.mocked(sopsApi.list).mockResolvedValueOnce({ items: [sop], total: 1 })
        .mockRejectedValue(new Error('poll 500'));
      renderPage();
      await screen.findByText('Demo SOP');
      const before = vi.mocked(sopsApi.list).mock.calls.length;
      // 逐个触发被拦截的 interval 回调（页面 15s 轮询必在其内），直到发起新请求
      for (const tick of pollTicks) {
        await act(async () => { tick(); });
        if (vi.mocked(sopsApi.list).mock.calls.length > before) break;
      }
      await waitFor(() => expect(vi.mocked(sopsApi.list).mock.calls.length).toBeGreaterThan(before));
      expect(await screen.findByTestId('sop-list-stale')).toBeTruthy();
      // 旧数据仍在（不把「读不到」说成「没有」）
      expect(screen.getByText('Demo SOP')).toBeTruthy();
    } finally {
      timerSpy.mockRestore();
    }
  });
});

describe('#7 新建草稿失败透出后端原因', () => {
  it('draft reject 带 message 时 toast 显示原因，不吞成通用失败', async () => {
    vi.mocked(sopsApi.draft).mockRejectedValueOnce({
      errorCode: 'SOP_SLUG_CONFLICT', message: 'slug demo 已存在',
    });
    renderPage();
    await screen.findByText('Demo SOP');
    await screen.findByText('新建草稿');
    fireEvent.click(screen.getByText('新建草稿'));
    await screen.findByText('保存草稿');
    const modals = document.querySelectorAll('.ant-modal');
    const modal = modals[modals.length - 1] as HTMLElement;
    const slugInput = modal.querySelector('input') as HTMLInputElement;
    const titleInput = modal.querySelectorAll('input')[1] as HTMLInputElement;
    expect(titleInput).toBeTruthy();
    fireEvent.change(slugInput, { target: { value: 'new-sop' } });
    fireEvent.change(titleInput, { target: { value: 'New SOP' } });
    fireEvent.click(screen.getByText('保存草稿'));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('slug demo 已存在'));
  });
});

describe('#9 归档 SOP 的重派门控', () => {
  it('deprecated SOP 详情里重派按钮禁用，点击不打开指派弹窗', async () => {
    vi.mocked(sopsApi.list).mockResolvedValue({ items: [archived], total: 1 });
    vi.mocked(sopsApi.assignments).mockResolvedValue([assignment]);
    renderPage();
    await screen.findByText('archived-demo');
    fireEvent.click(screen.getByText('详 情'));
    fireEvent.click(await screen.findByText('指派与澄清'));

    const reassign = await screen.findByTestId('sop-assignment-reassign-asg-1');
    expect((reassign as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(reassign);
    expect(sopsApi.listAssignableExecutors).not.toHaveBeenCalled();
  });
});
