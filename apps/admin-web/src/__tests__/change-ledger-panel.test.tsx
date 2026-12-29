/**
 * W4-9：变更账本面板组件测试。
 *
 * mock `pages/change-ledger/api`：
 *  - 时间线渲染：动作 Tag、资产标识、字段级 diff 表展开；
 *  - 回滚弹窗：提交参数正确（原因 / 条目 id）；
 *  - 409 状态漂移：先拦截提示，二次确认携带 `allowDiverged: true` 重试。
 * 本文件是切片 W4-9 独占测试，不改既有测试。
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
import ChangeLedgerPanel from '../pages/change-ledger/ChangeLedgerPanel';
import { changeLedgerApi, type LedgerEntry } from '../pages/change-ledger/api';
import changeLedgerZh from '../locales/groups/changeLedger.zh';
import { useAuthStore } from '../store/auth';

vi.mock('../pages/change-ledger/api', () => ({
  changeLedgerApi: {
    list: vi.fn(),
    timeline: vi.fn(),
    get: vi.fn(),
    rollback: vi.fn(),
  },
}));

const mockedApi = vi.mocked(changeLedgerApi);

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

const updateEntry: LedgerEntry = {
  id: 'e1111111-1111-4111-8111-111111111111',
  assetType: 'kb_article',
  assetId: 'doc-1',
  assetVersion: 1,
  action: 'update',
  beforeSnapshot: { title: '旧标题' },
  afterSnapshot: { title: '新标题' },
  diffFields: [
    { field: 'title', before: '旧标题', after: '新标题', changeType: 'changed' },
  ],
  actorId: 1,
  reason: '内容更新',
  rollbackOfId: null,
  rolledBackAt: null,
  rolledBackById: null,
  createdAt: '2026-12-24T01:00:00Z',
};

const rollbackEntry: LedgerEntry = {
  ...updateEntry,
  id: 'e2222222-2222-4111-8111-222222222222',
  action: 'rollback',
  rollbackOfId: updateEntry.id,
  reason: '误操作回滚',
};

function panel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ChangeLedgerPanel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function modalButtons() {
  const holders = Array.from(
    document.body.querySelectorAll('.ant-modal'),
  ) as HTMLElement[];
  const layer = holders[holders.length - 1] ?? document.body;
  const btns = Array.from(layer.querySelectorAll('button')) as HTMLButtonElement[];
  return btns;
}

describe('W4-9 ChangeLedgerPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', changeLedgerZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
    useAuthStore.setState({ user: { id: 102, username: 'bob', role: 'user' } });
    mockedApi.list.mockResolvedValue({
      items: [updateEntry, rollbackEntry],
      total: 2,
      page: 1,
      pageSize: 100,
    });
  });

  afterEach(() => cleanup());

  it('普通用户渲染时间线可展开字段级 diff，但不显示回滚按钮', async () => {
    panel();
    await waitFor(() => expect(screen.getAllByText('doc-1')).toHaveLength(2));
    expect(screen.getByText('原因：内容更新')).toBeTruthy();

    // 回滚是管理员操作（后端 @Roles(ADMIN)），普通用户不显示回滚入口。
    expect(screen.queryByText('回滚此变更')).toBeNull();

    // 展开 diff 表。
    fireEvent.click(screen.getAllByText('字段级变更')[0]);
    await waitFor(() => expect(screen.getByText('title')).toBeTruthy());
    expect(screen.getByText('旧标题')).toBeTruthy();
    expect(screen.getByText('新标题')).toBeTruthy();
  });

  it('管理员能看到回滚按钮', async () => {
    useAuthStore.setState({ user: { id: 101, username: 'alice', role: 'admin' } });
    panel();
    await waitFor(() => expect(screen.getAllByText('doc-1')).toHaveLength(2));
    expect(screen.getAllByText('回滚此变更')).toHaveLength(1);
  });

  it('正常回滚：弹窗提交携带原因，成功后刷新时间线', async () => {
    useAuthStore.setState({ user: { id: 101, username: 'alice', role: 'admin' } });
    mockedApi.rollback.mockResolvedValue(rollbackEntry);
    panel();
    await waitFor(() => expect(screen.getAllByText('doc-1')).toHaveLength(2));

    fireEvent.click(screen.getAllByText('回滚此变更')[0]);
    await waitFor(() => expect(screen.getByText('回滚变更')).toBeTruthy());

    const reasonArea = document.body.querySelector(
      '.ant-modal textarea',
    ) as HTMLTextAreaElement;
    fireEvent.change(reasonArea, { target: { value: '撤销本次改动' } });

    const [okBtn] = (await modalButtons()).slice(-1);
    fireEvent.click(okBtn);

    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(1));
    expect(mockedApi.rollback).toHaveBeenCalledWith(updateEntry.id, {
      reason: '撤销本次改动',
      allowDiverged: false,
    });
    // 回滚成功后刷新列表。
    await waitFor(() => expect(mockedApi.list).toHaveBeenCalledTimes(2));
  });

  it('409 状态漂移：先提示后续修改，二次确认携带 allowDiverged 重试', async () => {
    useAuthStore.setState({ user: { id: 101, username: 'alice', role: 'admin' } });
    const divergedError = {
      response: { data: { errorCode: 'CHANGE_LEDGER_STATE_DIVERGED' } },
    };
    mockedApi.rollback
      .mockRejectedValueOnce(divergedError)
      .mockResolvedValue(rollbackEntry);

    panel();
    await waitFor(() => expect(screen.getAllByText('doc-1')).toHaveLength(2));

    fireEvent.click(screen.getAllByText('回滚此变更')[0]);
    await waitFor(() => expect(screen.getByText('回滚变更')).toBeTruthy());

    const [firstOk] = (await modalButtons()).slice(-1);
    fireEvent.click(firstOk);

    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(1));
    expect(mockedApi.rollback).toHaveBeenCalledWith(updateEntry.id, {
      reason: undefined,
      allowDiverged: false,
    });

    // 漂移提示出现，按钮文案变为覆盖确认。
    await waitFor(() =>
      expect(screen.getByText('资产已有后续修改，回滚将覆盖这些后续改动；确认请再次提交。')).toBeTruthy(),
    );
    const [secondOk] = (await modalButtons()).slice(-1);
    expect(secondOk.textContent).toBe('确认覆盖并回滚');
    fireEvent.click(secondOk);

    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(2));
    expect(mockedApi.rollback).toHaveBeenLastCalledWith(updateEntry.id, {
      reason: undefined,
      allowDiverged: true,
    });
  });
});
