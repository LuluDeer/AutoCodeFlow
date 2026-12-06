/**
 * R5 页面级回归：SopsPage
 *  ① 15s 静默轮询数据未变 ⇒ 0 次 React 提交（setItems 前浅比较生效，整表不重渲染）；
 *  ② 行内容变化（status）⇒ 正常提交并更新表格 dataSource；
 *  ③ 列数组 useMemo：无关 state（新建草稿弹窗）变化时 columns 引用稳定。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import type { Sop, SopAssignment, SopClarification } from '../api/sops';

const captured = vi.hoisted(() => ({
  tables: [] as Array<{ columns: unknown; dataSource: unknown[] }>,
}));

// 捕获传给 antd Table 的 columns/dataSource 引用（其余 antd 组件保持真实实现）。
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  const React = await import('react');
  const Table = React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    captured.tables.push({
      columns: props.columns,
      dataSource: Array.isArray(props.dataSource) ? (props.dataSource as unknown[]) : [],
    });
    return React.createElement(actual.Table as never, { ...props, ref } as never);
  });
  (Table as unknown as { displayName: string }).displayName = 'Table';
  return { ...actual, Table };
});

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    cancelAssignments: vi.fn(),
    assign: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignment: vi.fn(),
    replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(),
    assignmentMedia: vi.fn(),
    viewMedia: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const realSetInterval = globalThis.setInterval;

function capturePollers(): Array<() => void> {
  const pollers: Array<() => void> = [];
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, delay?: number) => {
    if (delay === 15_000) {
      pollers.push(fn);
      return 0 as never;
    }
    return realSetInterval(fn as never, delay as never) as never;
  }) as never);
  return pollers;
}

const sop: Sop = {
  id: 'sop-1',
  slug: 'demo',
  title: 'Demo SOP',
  status: 'published',
  currentVersion: '1.0.0',
  applicationId: null,
  frontMatterJson: {},
  bodyMarkdown: 'body',
  createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const assignment: SopAssignment = {
  id: 'asg-1',
  sopId: 'sop-1',
  sopVersion: '1.0.0',
  targetExecutorId: 'exec-1',
  targetAgentSessionId: null,
  status: 'in_progress',
  clarificationRound: 1,
  maxRounds: 5,
  resultJson: null,
  parentSessionId: null,
  pulledAt: '2026-01-01T01:00:00Z',
  lastProgressAt: null,
  progressJson: null,
  attempt: 1,
  lastReplyDeliveredAt: null,
  capabilitySnapshotJson: null,
  permissionProfileAtPull: null,
  assignedBy: 'tester',
  verificationStatus: null,
  verificationSessionId: null,
  verificationCheckedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T02:00:00Z',
};

const clarification: SopClarification = {
  id: 'clr-1',
  clientClarificationId: null,
  assignmentId: 'asg-1',
  round: 1,
  question: 'q',
  questionContextJson: null,
  answer: null,
  resolution: null,
  newSopVersion: null,
  mediaRefsJson: null,
  reviewSessionId: null,
  createdAt: '2026-01-01T01:30:00Z',
  updatedAt: '2026-01-01T01:30:00Z',
};

beforeEach(() => {
  captured.tables.length = 0;
  vi.mocked(sopsApi.list).mockReset().mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.versions).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockReset().mockResolvedValue([assignment]);
  vi.mocked(sopsApi.assignment).mockReset().mockResolvedValue({ assignment, clarifications: [clarification] });
  vi.mocked(sopsApi.assignmentMedia).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.replyClarification).mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  Modal.destroyAll();
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('R5 SopsPage 轮询浅比较', () => {
  it('数据未变 ⇒ 本拍仍发 1 次列表请求，但 Table 0 次重渲染（不 setItems）', async () => {
    const pollers = capturePollers();
    render(
      <MemoryRouter>
        <SopsPage />
      </MemoryRouter>,
    );
    await screen.findByText('Demo SOP');
    await waitFor(() => expect(sopsApi.list).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    const callsBefore = vi.mocked(sopsApi.list).mock.calls.length;
    const tableRendersBefore = captured.tables.length;
    const dataSourceBefore = captured.tables[captured.tables.length - 1].dataSource;

    const tick = pollers[pollers.length - 1];
    expect(tick).toBeTruthy();
    await act(async () => { tick(); });
    for (let i = 0; i < 2; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    expect(sopsApi.list).toHaveBeenCalledTimes(callsBefore + 1);
    expect(captured.tables.length).toBe(tableRendersBefore);
    expect(captured.tables[captured.tables.length - 1].dataSource).toBe(dataSourceBefore);
  });

  it('行内容变化（status）⇒ 正常提交并更新 dataSource', async () => {
    const pollers = capturePollers();
    render(
      <MemoryRouter>
        <SopsPage />
      </MemoryRouter>,
    );
    await screen.findByText('Demo SOP');
    await waitFor(() => expect(sopsApi.list).toHaveBeenCalledTimes(1));

    vi.mocked(sopsApi.list).mockResolvedValue({
      items: [{ ...sop, status: 'deprecated', updatedAt: '2026-12-02T00:00:00Z' }],
      total: 1,
    });
    await act(async () => { pollers[pollers.length - 1](); });
    await waitFor(() => {
      const last = captured.tables[captured.tables.length - 1];
      expect((last.dataSource[0] as Sop).status).toBe('deprecated');
    });
  });
});

describe('R5 SopsPage 列数组 useMemo', () => {
  it('无关 state（新建草稿弹窗）变化时 sopColumns 引用稳定', async () => {
    render(
      <MemoryRouter>
        <SopsPage />
      </MemoryRouter>,
    );
    await screen.findByText('Demo SOP');
    await waitFor(() => expect(sopsApi.list).toHaveBeenCalledTimes(1));

    const before = captured.tables[captured.tables.length - 1].columns;

    await act(async () => {
      fireEvent.click(screen.getByText('新建草稿'));
    });

    const after = captured.tables[captured.tables.length - 1].columns;
    expect(after).toBe(before);
  });

  it('操作列 fixed=right、width=200：横向滚动时仍贴右', async () => {
    render(
      <MemoryRouter>
        <SopsPage />
      </MemoryRouter>,
    );
    await screen.findByText('Demo SOP');
    await waitFor(() => expect(captured.tables.length).toBeGreaterThan(0));

    const columns = captured.tables[captured.tables.length - 1].columns as Array<{
      title?: string;
      fixed?: string;
      width?: number;
    }>;
    const actions = columns.find((c) => c.title === '操作');
    expect(actions).toBeTruthy();
    expect(actions!.fixed).toBe('right');
    expect(actions!.width).toBe(200);

    // 渲染侧：antd v6 右固定列的类名（旧版 -right 已更名为 -end）。
    const actionTh = (Array.from(document.querySelectorAll('.ant-table-thead th')) as HTMLElement[])
      .find((th) => (th.textContent ?? '').trim() === '操作');
    expect(actionTh).toBeTruthy();
    expect(actionTh!.className).toContain('ant-table-cell-fix-end');
  });
});
