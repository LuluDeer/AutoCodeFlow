/**
 * 记忆整合修订历史抽屉与分组 Diff / 原子回滚单测：
 *  1) 打开抽屉拉取修订列表（#seq、cron/manual、影响条数、回滚状态徽章）；
 *  2) 点击「查看 Diff」拉取并渲染 merged / decayed / archived / gc 分组变更前/后快照；
 *  3) 点击「原子回滚」确认后触发 rollback 接口并刷新主面板回调。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../../i18n';
import memoryGovZh from '../../../../locales/groups/memoryGov.zh';
import MemoryConsolidationRevisionsDrawer from '../MemoryConsolidationRevisionsDrawer';
import { memoryGovApi } from '../api';
import type {
  MemoryConsolidationRevisionDiff,
  MemoryConsolidationRevisionListItem,
} from '../types';

vi.mock('../api', () => ({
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
    consolidateStatus: vi.fn(),
    runConsolidate: vi.fn(),
    listConsolidateRevisions: vi.fn(),
    getConsolidateRevisionDiff: vi.fn(),
    rollbackConsolidateRevision: vi.fn(),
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

const REV_ID = '11111111-2222-4333-8444-555555555555';
const MEM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const baseSummary = {
  counts: {
    scanned: 42,
    decayed: 3,
    archivedLowVitality: 1,
    merged: 1,
    archivedGc: 0,
    archived: 1,
    activeBefore: 42,
    activeAfter: 40,
  },
  config: {
    idleMinutes: 30,
    similarityMerge: 0.85,
    decayFactor: 0.92,
    archiveVitality: 0.15,
    maxActiveAtoms: 200,
    gcMinConfidence: 0.3,
    gcIdleDays: 60,
  },
  startedAt: '2026-12-26T01:00:00Z',
  finishedAt: '2026-12-26T01:00:02Z',
  operationCount: 5,
};

const sampleRevision: MemoryConsolidationRevisionListItem = {
  id: REV_ID,
  revisionSeq: 7,
  triggerMode: 'manual',
  actorUserId: 1,
  summary: baseSummary,
  affectedCount: 4,
  rolledBackAt: null,
  rolledBackByUserId: null,
  createdAt: '2026-12-26T01:00:02Z',
};

const sampleDiff: MemoryConsolidationRevisionDiff = {
  id: REV_ID,
  revisionSeq: 7,
  triggerMode: 'manual',
  actorUserId: 1,
  affectedCount: 4,
  operationCount: 2,
  rolledBackAt: null,
  rolledBackByUserId: null,
  createdAt: '2026-12-26T01:00:02Z',
  summary: baseSummary,
  groupCounts: { merged: 1, decayed: 1, archived: 0, gc: 0 },
  groups: {
    merged: [
      {
        memoryId: MEM_ID,
        action: 'merged',
        before: {
          status: 'active',
          vitality: 0.8,
          supersededById: null,
          contentPreview: '周五下午提交项目周报',
        },
        after: {
          status: 'superseded',
          vitality: 0.8,
          supersededById: '99999999-1111-4111-8111-111111111111',
          contentPreview: '周五下午提交项目周报',
        },
        meta: {
          similarity: 0.91,
          keepId: '99999999-1111-4111-8111-111111111111',
          keepContentPreview: '每周五下午三点提交项目周报',
        },
      },
    ],
    decayed: [
      {
        memoryId: 'bbbbbbbb-2222-4222-8222-222222222222',
        action: 'decayed',
        before: {
          status: 'active',
          vitality: 0.9,
          supersededById: null,
          contentPreview: '旧环境部署备忘',
        },
        after: {
          status: 'active',
          vitality: 0.828,
          supersededById: null,
          contentPreview: '旧环境部署备忘',
        },
      },
    ],
    archived: [],
    gc: [],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', memoryGovZh, true, true);
  act(() => {
    void i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('MemoryConsolidationRevisionsDrawer', () => {
  it('展示修订列表、分组 Before/After Diff 并执行一键原子回滚', async () => {
    const onMutated = vi.fn();
    mocked.listConsolidateRevisions.mockResolvedValue({
      items: [sampleRevision],
      total: 1,
      page: 1,
      pageSize: 10,
    });
    mocked.getConsolidateRevisionDiff.mockResolvedValue(sampleDiff);
    mocked.rollbackConsolidateRevision.mockResolvedValue({
      id: REV_ID,
      revisionSeq: 7,
      affectedCount: 4,
      restoredCount: 4,
      skippedCount: 0,
      missingMemoryIds: [],
      rolledBackAt: '2026-12-26T02:00:00Z',
      rolledBackByUserId: 1,
    });

    render(
      <MemoryRouter>
        <MemoryConsolidationRevisionsDrawer open onClose={vi.fn()} onMutated={onMutated} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('#7')).toBeTruthy();
    expect(screen.getByText('手动运行 (manual)')).toBeTruthy();

    fireEvent.click(screen.getByTestId(`mcrev-view-diff-${REV_ID}`));

    expect(await screen.findByTestId('mcrev-diff-viewer')).toBeTruthy();
    expect(screen.getByText('周五下午提交项目周报')).toBeTruthy();
    expect(screen.getByText(/相似度 91%/)).toBeTruthy();

    fireEvent.click(screen.getByTestId(`mcrev-rollback-${REV_ID}`));
    const confirmBtn = await screen.findByRole('button', { name: '确认回滚' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mocked.rollbackConsolidateRevision).toHaveBeenCalledWith(REV_ID);
      expect(onMutated).toHaveBeenCalledTimes(1);
    });
  });
});
