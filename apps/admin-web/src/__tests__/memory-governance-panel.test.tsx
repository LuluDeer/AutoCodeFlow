/**
 * W4-8 · 记忆治理面板组件测试。
 *
 * mock `pages/memory-hub/governance/api.ts`：统计 + 冲突列表渲染、合并调用 payload 对齐、
 * 归档 / 恢复按钮触发对应接口。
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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import MemoryGovernancePanel from '../pages/memory-hub/governance/MemoryGovernancePanel';
import { memoryGovApi } from '../pages/memory-hub/governance/api';
import memoryGovZh from '../locales/groups/memoryGov.zh';
import type { GovernanceMemory } from '../pages/memory-hub/governance/types';

vi.mock('../pages/memory-hub/governance/api', () => ({
  memoryGovApi: {
    stats: vi.fn(),
    autoScore: vi.fn(),
    conflicts: vi.fn(),
    merge: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
    pending: vi.fn(),
    submitReview: vi.fn(),
    approveReview: vi.fn(),
    rejectReview: vi.fn(),
    memories: vi.fn(),
  },
}));

const mocked = vi.mocked(memoryGovApi);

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

const A_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const B_ID = 'bbbbbbbb-2222-4222-8222-222222222222';

function memoryRow(over: Partial<GovernanceMemory> = {}): GovernanceMemory {
  return {
    id: A_ID,
    employeeId: 'emp-1111',
    scope: 'private',
    content: '周报需要在每周五下午三点前提交',
    sensitivity: 'internal',
    importance: 0.5,
    status: 'active',
    supersededById: null,
    createdAt: '2026-12-24T01:00:00Z',
    ...over,
  };
}

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <MemoryGovernancePanel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', memoryGovZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('W4-8 MemoryGovernancePanel', () => {
  it('统计卡片与冲突对列表正常渲染', async () => {
    mocked.stats.mockResolvedValue({
      active: 10,
      superseded: 1,
      archived: 2,
      lowImportance: 3,
      avgImportance: 0.6,
      candidateGroups: 2,
    });
    mocked.conflicts.mockResolvedValue({
      items: [
        {
          memoryA: memoryRow({ id: A_ID, content: '周报需要在每周五下午三点前提交' }),
          memoryB: memoryRow({ id: B_ID, content: '周报需要在每周五下午三点前提交材料' }),
          similarity: 0.86,
          reason: '同一员工同一范围内内容相似度 86.0%，可能是重复或冲突记忆',
        },
      ],
    });
    mocked.memories.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });

    renderPanel();

    expect(await screen.findByText('周报需要在每周五下午三点前提交')).toBeTruthy();
    expect(await screen.findByText('周报需要在每周五下午三点前提交材料')).toBeTruthy();
    expect(mocked.stats).toHaveBeenCalledTimes(1);
    expect(mocked.conflicts).toHaveBeenCalledTimes(1);
  });

  it('点击「保留前者」并确认后，按 A 保留 / B 被合并调用合并接口', async () => {
    mocked.stats.mockResolvedValue({
      active: 10,
      superseded: 1,
      archived: 2,
      lowImportance: 3,
      avgImportance: 0.6,
      candidateGroups: 2,
    });
    mocked.conflicts.mockResolvedValue({
      items: [
        {
          memoryA: memoryRow({ id: A_ID, content: '周报需要在每周五下午三点前提交' }),
          memoryB: memoryRow({ id: B_ID, content: '周报需要在每周五下午三点前提交材料' }),
          similarity: 0.86,
          reason: '相似',
        },
      ],
    });
    mocked.memories.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    mocked.merge.mockResolvedValue({
      winner: memoryRow({ id: A_ID }),
      loser: memoryRow({ id: B_ID, status: 'superseded', supersededById: A_ID }),
    });

    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: '保留前者' }));

    const confirm = await screen.findByRole('button', { name: /确\s*认/ });
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(mocked.merge).toHaveBeenCalledWith({
        sourceId: B_ID,
        targetId: A_ID,
        strategy: 'keep_target',
      });
    });
  });

  it('治理列表：active 行点归档、archived 行点恢复，分别触发对应接口', async () => {
    mocked.stats.mockResolvedValue({
      active: 10,
      superseded: 1,
      archived: 2,
      lowImportance: 3,
      avgImportance: 0.6,
      candidateGroups: 2,
    });
    mocked.conflicts.mockResolvedValue({ items: [] });
    mocked.memories.mockResolvedValue({
      items: [
        memoryRow({ id: A_ID, status: 'active' }),
        memoryRow({ id: B_ID, status: 'archived' }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    mocked.archive.mockResolvedValue(memoryRow({ id: A_ID, status: 'archived' }));
    mocked.restore.mockResolvedValue(memoryRow({ id: B_ID, status: 'active' }));

    renderPanel();

    fireEvent.click(await screen.findByRole('tab', { name: '治理列表' }));

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /归\s*档/ })).toHaveLength(1);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /归\s*档/ })[0]);
    await waitFor(() => {
      expect(mocked.archive).toHaveBeenCalledWith(A_ID);
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /恢\s*复/ })).toHaveLength(1);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /恢\s*复/ })[0]);
    await waitFor(() => {
      expect(mocked.restore).toHaveBeenCalledWith(B_ID);
    });
  });

  it('待审页签：pending_review 行展示通过/驳回，分别触发对应接口', async () => {
    mocked.stats.mockResolvedValue({
      active: 10,
      superseded: 1,
      archived: 2,
      lowImportance: 3,
      avgImportance: 0.6,
      candidateGroups: 2,
    });
    mocked.conflicts.mockResolvedValue({ items: [] });
    mocked.memories.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    mocked.pending.mockResolvedValue({
      items: [
        memoryRow({ id: A_ID, status: 'pending_review' }),
        memoryRow({ id: B_ID, status: 'pending_review' }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    mocked.approveReview.mockResolvedValue(memoryRow({ id: A_ID, status: 'active' }));
    mocked.rejectReview.mockResolvedValue(memoryRow({ id: B_ID, status: 'archived' }));

    renderPanel();

    fireEvent.click(await screen.findByRole('tab', { name: '待审' }));

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /通\s*过/ })).toHaveLength(2);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /通\s*过/ })[0]);
    await waitFor(() => {
      expect(mocked.approveReview).toHaveBeenCalledWith(A_ID);
    });

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /驳\s*回/ })).toHaveLength(2);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /驳\s*回/ })[1]);
    await waitFor(() => {
      expect(mocked.rejectReview).toHaveBeenCalledWith(B_ID);
    });
  });
});
