/**
 * R31 · 成本报表 scope 汇总行下钻 —— `EmployeeCostReportPage` 接线测试。
 *
 * 覆盖：点 scope 汇总行（原生 button / 整行）→ 回填 `scope` 到草稿与已生效过滤 →
 * 重拉列表 + 汇总；当前 scope 行有可见选中态（aria-pressed + 行背景 + 下钻条）；
 * 键盘 Enter/Space 触发；「清除下钻」只撤销 scope 并保留其它过滤；复用「重置」清空；
 * 行里没有 scopeId 时绝不伪造该字段；未接下钻回调 / 未知 scope 不渲染可点击 affordance。
 *
 * 分级：单测 / 内存替身（`client` 全部为 vi.fn），不证明真 API 副作用。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  scopeDrilldownResetIds,
} from '../cost-report/costReportFormat';
import EmployeeCostReportPage from '../EmployeeCostReportPage';
import { CostScopeTable } from '../cost-report/CostSummarySection';
import { client } from '../../api/client';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const NOW = '2026-12-14T08:00:00.000Z';
const WORK_ITEM = '11111111-1111-4111-8111-111111111111';

const SUMMARY = {
  totalRu: 12.5001,
  count: 2,
  byScope: [
    { scope: 'run', totalRu: 0.0001, count: 1 },
    { scope: 'work_item', totalRu: 12.5, count: 1 },
  ],
  byDay: [
    { date: '2026-12-13', totalRu: 12.5, count: 1 },
    { date: '2026-12-14', totalRu: 0.0001, count: 1 },
  ],
  from: '2026-11-14T08:00:00.000Z',
  to: NOW,
};

const LIST = {
  data: [],
  total: 0,
  page: 1,
  pageSize: 20,
};

function mockGet() {
  vi.mocked(client.get).mockImplementation(((url: string) =>
    Promise.resolve(url === '/employee-cost-events/summary' ? SUMMARY : LIST)) as never);
}

function renderPage() {
  return render(
    <MemoryRouter>
      <EmployeeCostReportPage />
    </MemoryRouter>,
  );
}

function getCallParams(endpoint: string): Record<string, unknown> {
  const calls = vi.mocked(client.get).mock.calls.filter(([url]) => url === endpoint);
  const config = calls[calls.length - 1]?.[1] as { params?: Record<string, unknown> } | undefined;
  return config?.params ?? {};
}

function typeInto(testId: string, value: string): void {
  const host = screen.getByTestId(testId);
  const input = (host.querySelector('input') ?? host) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  vi.mocked(client.get).mockReset();
  mockGet();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('R31 成本报表 scope 行下钻', () => {
  it('点击 scope 汇总行：回填 scope 过滤、重拉列表+汇总并显示选中态', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const runButton = await screen.findByTestId('cost-scope-select-run');
    expect(runButton.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(runButton);

    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    expect(getCallParams('/employee-cost-events')).toEqual({
      scope: 'run',
      page: 1,
      pageSize: 20,
    });
    expect(getCallParams('/employee-cost-events/summary')).toEqual({ scope: 'run' });
    // 汇总行只有 scope / totalRu / count：不得伪造 scopeId。
    expect(getCallParams('/employee-cost-events')).not.toHaveProperty('scopeId');

    await waitFor(() =>
      expect(screen.getByTestId('cost-scope-select-run').getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    expect(screen.getByTestId('cost-scope-select-run').className).toContain('is-active');
    expect(screen.getByTestId('cost-scope-select-work_item').getAttribute('aria-pressed')).toBe(
      'false',
    );
    // 选中行有可见态：行 data-active + 背景色 + 下钻条/清除入口。
    const activeRow = screen.getByTestId('cost-scope-select-run').closest('tr') as HTMLElement;
    expect(activeRow.getAttribute('data-active')).toBe('true');
    expect(activeRow.style.backgroundColor).not.toBe('');
    expect(screen.getByTestId('cost-scope-drilldown-bar').textContent).toContain(
      '当前下钻：运行',
    );
    // 筛选项的受控草稿态同步回填了 scope（scopeId 输入不变）。
    expect(screen.getByTestId('cost-filter-scope').textContent).toContain('运行');
    const scopeIdHost = screen.getByTestId('cost-filter-scopeId');
    const scopeIdInput = (scopeIdHost.querySelector('input') ?? scopeIdHost) as HTMLInputElement;
    expect(scopeIdInput.value).toBe('');
  });

  it('整行可点：点击非按钮区域也能下钻，并回到第 1 页', async () => {
    vi.mocked(client.get).mockImplementation(((url: string) => {
      if (url === '/employee-cost-events/summary') return Promise.resolve(SUMMARY);
      return Promise.resolve({ ...LIST, total: 45, page: 2 });
    }) as never);
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    // 先翻到第 2 页，确认下钻会把页码拉回 1。
    const pageTwo = await waitFor(() => {
      const el = document.querySelector('li[title="2"] button, li[title="2"] a');
      if (!el) throw new Error('pagination item 2 not found');
      return el as HTMLElement;
    });
    fireEvent.click(pageTwo);
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({ page: 2 }),
    );

    const row = document.querySelector('tr[data-row-key="work_item"]') as HTMLElement;
    expect(row).toBeTruthy();
    fireEvent.click(within(row).getByText('12.5000'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'work_item',
        page: 1,
        pageSize: 20,
      }),
    );
    expect(getCallParams('/employee-cost-events/summary')).toEqual({ scope: 'work_item' });
  });

  it('键盘 Enter / Space 可触发下钻（原生 button 激活）', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const runButton = await screen.findByTestId('cost-scope-select-run');
    runButton.focus();
    expect(document.activeElement).toBe(runButton);
    await act(async () => {
      await user.keyboard('{Enter}');
    });
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    expect(getCallParams('/employee-cost-events')).toMatchObject({ scope: 'run' });

    // 清除后用 Space 再触发。
    fireEvent.click(screen.getByTestId('cost-scope-drilldown-clear'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(6));
    expect(getCallParams('/employee-cost-events')).not.toHaveProperty('scope');

    const workItemButton = screen.getByTestId('cost-scope-select-work_item');
    workItemButton.focus();
    await act(async () => {
      await user.keyboard(' ');
    });
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(8));
    expect(getCallParams('/employee-cost-events')).toMatchObject({ scope: 'work_item' });
    expect(screen.getByTestId('cost-scope-select-work_item').getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('清除下钻：只移除 scope，保留其它已生效过滤，选中态消失并重拉', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-scopeId', WORK_ITEM);
    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    expect(getCallParams('/employee-cost-events')).toEqual({
      scopeId: WORK_ITEM,
      page: 1,
      pageSize: 20,
    });

    fireEvent.click(await screen.findByTestId('cost-scope-select-work_item'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'work_item',
        scopeId: WORK_ITEM,
        page: 1,
        pageSize: 20,
      }),
    );
    expect(getCallParams('/employee-cost-events/summary')).toEqual({
      scope: 'work_item',
      scopeId: WORK_ITEM,
    });

    fireEvent.click(screen.getByTestId('cost-scope-drilldown-clear'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(8));
    // 只撤销 scope：scopeId 过滤原样保留。
    expect(getCallParams('/employee-cost-events')).toEqual({
      scopeId: WORK_ITEM,
      page: 1,
      pageSize: 20,
    });
    expect(getCallParams('/employee-cost-events/summary')).toEqual({ scopeId: WORK_ITEM });
    expect(screen.getByTestId('cost-scope-select-work_item').getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.queryByTestId('cost-scope-drilldown-bar')).toBeNull();
    expect(screen.queryByTestId('cost-scope-drilldown-clear')).toBeNull();
    // 筛选器草稿里的 scope 也同步清掉（回到占位文案）。
    expect(screen.getByTestId('cost-filter-scope').textContent).toContain('全部层级');
  });

  it('复用筛选条「重置」：清空下钻与全部过滤，选中态消失', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByTestId('cost-scope-select-run'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    expect(screen.getByTestId('cost-scope-select-run').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('cost-filter-reset'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(6));
    expect(getCallParams('/employee-cost-events')).toEqual({ page: 1, pageSize: 20 });
    expect(getCallParams('/employee-cost-events/summary')).toEqual({});
    expect(screen.getByTestId('cost-scope-select-run').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('cost-scope-drilldown-bar')).toBeNull();
  });

  it('再次点击已选中的 scope 行不重复发请求（状态未变即复用原过滤对象）', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const runButton = await screen.findByTestId('cost-scope-select-run');
    fireEvent.click(runButton);
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));

    fireEvent.click(screen.getByTestId('cost-scope-select-run'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.get).toHaveBeenCalledTimes(4);
    expect(getCallParams('/employee-cost-events')).toEqual({
      scope: 'run',
      page: 1,
      pageSize: 20,
    });
  });
});

describe('R31 CostScopeTable 纯展示边界', () => {
  it('未接下钻回调：不渲染下拉按钮，仅展示标签/金额/条数', () => {
    render(<CostScopeTable rows={SUMMARY.byScope as never} />);
    const table = screen.getByTestId('cost-scope-table');
    expect(table.textContent).toContain('运行');
    expect(table.textContent).toContain('12.5000');
    expect(within(table).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('cost-scope-select-run')).toBeNull();
    expect(screen.queryByTestId('cost-scope-drilldown-bar')).toBeNull();
  });

  it('未知 scope / 行缺字段：不伪造可点击 affordance，也不回调', () => {
    const onSelectScope = vi.fn();
    const rows = [
      ...SUMMARY.byScope,
      { scope: 'budget_allocation', totalRu: 1, count: 1 },
    ] as never;
    render(<CostScopeTable rows={rows} onSelectScope={onSelectScope} />);

    expect(screen.getByTestId('cost-scope-select-run')).toBeTruthy();
    expect(screen.getByTestId('cost-scope-select-work_item')).toBeTruthy();
    // 未知 scope 仍以普通文本行展示（不抛错、不生成 cost-scope-select-* 按钮）。
    expect(screen.getByTestId('cost-scope-table').textContent).toContain('budget_allocation');
    expect(screen.queryByTestId('cost-scope-select-budget_allocation')).toBeNull();
    fireEvent.click(screen.getByText(/budget_allocation/));
    expect(onSelectScope).not.toHaveBeenCalled();
  });
});

describe('R37 W1 · scope 下钻同步清理矛盾 ID 过滤（后端 buildFilterSql 独立 AND）', () => {
  const originalCreate = (URL as unknown as Record<string, unknown>).createObjectURL;
  const originalRevoke = (URL as unknown as Record<string, unknown>).revokeObjectURL;

  beforeEach(() => {
    vi.mocked(client.get).mockImplementation(((url: string) => {
      if (url === '/employee-cost-events/summary') return Promise.resolve(SUMMARY);
      if (url === '/employee-cost-events/export') {
        return Promise.resolve(new Blob(['id,scope\n'], { type: 'text/csv' }));
      }
      return Promise.resolve(LIST);
    }) as never);
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:drilldown');
    (URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    if (originalCreate === undefined) delete (URL as unknown as Record<string, unknown>).createObjectURL;
    else (URL as unknown as Record<string, unknown>).createObjectURL = originalCreate;
    if (originalRevoke === undefined) delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    else (URL as unknown as Record<string, unknown>).revokeObjectURL = originalRevoke;
  });

  it('scopeDrilldownResetIds：下钻 run 必清 scopeId/workItemId；work_item 仅清跨 scope 旧 scopeId', () => {
    expect(scopeDrilldownResetIds('work_item', 'run')).toEqual({
      clearScopeId: true, clearWorkItemId: true,
    });
    expect(scopeDrilldownResetIds(undefined, 'run')).toEqual({
      clearScopeId: true, clearWorkItemId: true,
    });
    expect(scopeDrilldownResetIds('run', 'work_item')).toEqual({
      clearScopeId: true, clearWorkItemId: false,
    });
    expect(scopeDrilldownResetIds(undefined, 'work_item')).toEqual({
      clearScopeId: false, clearWorkItemId: false,
    });
    expect(scopeDrilldownResetIds('work_item', 'work_item')).toEqual({
      clearScopeId: false, clearWorkItemId: false,
    });
  });

  it('work_item + scopeId/workItemId 已生效后下钻 run：列表/汇总/CSV 导出都不带旧 ID，草稿同步清空', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-scopeId', WORK_ITEM);
    typeInto('cost-filter-workItemId', WORK_ITEM);
    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    expect(getCallParams('/employee-cost-events')).toEqual({
      scopeId: WORK_ITEM, workItemId: WORK_ITEM, page: 1, pageSize: 20,
    });

    // 先在 work_item 层下钻（此时 scopeId 与 scope 一致，合法），再切到 run。
    fireEvent.click(await screen.findByTestId('cost-scope-select-work_item'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'work_item', scopeId: WORK_ITEM, workItemId: WORK_ITEM, page: 1, pageSize: 20,
      }),
    );

    fireEvent.click(screen.getByTestId('cost-scope-select-run'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'run', page: 1, pageSize: 20,
      }),
    );
    expect(getCallParams('/employee-cost-events/summary')).toEqual({ scope: 'run' });
    expect(getCallParams('/employee-cost-events')).not.toHaveProperty('scopeId');
    expect(getCallParams('/employee-cost-events')).not.toHaveProperty('workItemId');
    expect(getCallParams('/employee-cost-events/summary')).not.toHaveProperty('scopeId');
    expect(getCallParams('/employee-cost-events/summary')).not.toHaveProperty('workItemId');

    // 草稿态与已生效 filter 同步归一：输入框均清空，避免点「查询」又把矛盾 ID 带回来。
    const scopeIdHost = screen.getByTestId('cost-filter-scopeId');
    const workItemIdHost = screen.getByTestId('cost-filter-workItemId');
    expect(((scopeIdHost.querySelector('input') ?? scopeIdHost) as HTMLInputElement).value).toBe('');
    expect(((workItemIdHost.querySelector('input') ?? workItemIdHost) as HTMLInputElement).value).toBe('');

    // CSV 导出继承同一归一后的 filter，不再导出空文件。
    fireEvent.click(screen.getByTestId('cost-export-button'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events/export')).toEqual({ scope: 'run' }),
    );
    expect(getCallParams('/employee-cost-events/export')).not.toHaveProperty('scopeId');
    expect(getCallParams('/employee-cost-events/export')).not.toHaveProperty('workItemId');

    // 重复点击已选中的 run 不再发请求。
    const before = vi.mocked(client.get).mock.calls.length;
    fireEvent.click(screen.getByTestId('cost-scope-select-run'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(vi.mocked(client.get).mock.calls.length).toBe(before);
  });

  it('无 scope 下钻 work_item 保留一致 scopeId；随后切到 run 才清空', async () => {
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-scopeId', WORK_ITEM);
    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));

    fireEvent.click(await screen.findByTestId('cost-scope-select-work_item'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'work_item', scopeId: WORK_ITEM, page: 1, pageSize: 20,
      }),
    );
    fireEvent.click(screen.getByTestId('cost-scope-select-run'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toEqual({
        scope: 'run', page: 1, pageSize: 20,
      }),
    );
    expect(getCallParams('/employee-cost-events/summary')).toEqual({ scope: 'run' });
  });
});
