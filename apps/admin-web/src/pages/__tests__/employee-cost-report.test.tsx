/**
 * P3-C · D-39 成本可见 —— `EmployeeCostReportPage` 组件测试。
 *
 * 覆盖：加载态 → 列表渲染（列/金额 4 位小数/层级标签）、汇总卡片与按天趋势渲染、
 * 空态、错误态（列表失败 / 汇总失败各自独立降级）、筛选触发请求（草稿态不在输入
 * 时发请求，点「查询」才发）、分页翻页与分页大小、重置清空过滤、route-registry
 * 的 ADMIN-only 登记。
 *
 * 分级：单测 / 内存替身（`client` 全部为 vi.fn），不证明真 API 副作用。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import dayjs from 'dayjs';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EmployeeCostReportPage from '../EmployeeCostReportPage';
import { client } from '../../api/client';
import { ROUTE_BY_PATH, ADMIN_SHELL_GROUPS, shellMenuRoutes } from '../../routes/route-registry';
import {
  EMPTY_FILTER_DRAFT,
  formatAmountRu,
  toQueryBound,
  validateDraftWindow,
} from '../cost-report/costReportFormat';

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
const RUN_ID = '22222222-2222-4222-8222-222222222222';

const EVENT = {
  id: 'evt-1',
  scope: 'work_item',
  scopeId: WORK_ITEM,
  workItemId: WORK_ITEM,
  amountRu: 12.5,
  createdAt: NOW,
};

const RUN_EVENT = {
  id: 'evt-2',
  scope: 'run',
  scopeId: RUN_ID,
  workItemId: null,
  amountRu: 0.0001,
  createdAt: NOW,
};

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

function listPage(empty = false) {
  return {
    data: empty ? [] : [EVENT, RUN_EVENT],
    total: empty ? 0 : 2,
    page: 1,
    pageSize: 20,
  } as never;
}

function emptySummary() {
  return {
    totalRu: 0,
    count: 0,
    byScope: [],
    byDay: [],
    from: '2026-11-14T08:00:00.000Z',
    to: NOW,
  } as never;
}

/**
 * 按 URL 分派 GET 替身：列表与汇总两个端点各自独立，
 * 便于断言「一个失败不拖垮另一个」。
 */
function mockGet(options: {
  list?: unknown;
  summary?: unknown;
  listError?: unknown;
  summaryError?: unknown;
} = {}) {
  vi.mocked(client.get).mockImplementation(((url: string) => {
    if (url === '/employee-cost-events/summary') {
      return options.summaryError
        ? Promise.reject(options.summaryError)
        : Promise.resolve(options.summary ?? SUMMARY);
    }
    return options.listError
      ? Promise.reject(options.listError)
      : Promise.resolve(options.list ?? listPage());
  }) as never);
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeCostReportPage 渲染', () => {
  it('渲染列表列、层级标签与 4 位小数金额，首次请求带默认分页', async () => {
    mockGet();
    const { container } = renderPage();

    expect(await screen.findByText('成本可见')).toBeTruthy();
    const row = container.querySelector('tr[data-row-key="evt-1"]') as HTMLElement;
    expect(within(row).getByText('工作项')).toBeTruthy();
    // scopeId 与 workItemId 两列都是同一个 uuid（work_item 事件的常态），故用 getAllByText。
    expect(within(row).getAllByText(WORK_ITEM)).toHaveLength(2);
    // 12.5 → "12.5000"：固定 4 位小数，不截成 12.50。
    expect(within(row).getByText('12.5000')).toBeTruthy();

    const runRow = container.querySelector('tr[data-row-key="evt-2"]') as HTMLElement;
    // 0.0001 不能被四舍五入成 0.00 —— 那正是「成本可见」要看的东西。
    expect(within(runRow).getByText('0.0001')).toBeTruthy();
    // workItemId 为 null 时显示破折号，不伪造 UUID。
    expect(within(runRow).getAllByText('—').length).toBeGreaterThanOrEqual(1);

    expect(getCallParams('/employee-cost-events')).toMatchObject({ page: 1, pageSize: 20 });
  });

  it('共享 PageHeader：唯一 h1 是页面标题，不再用 h4 充当主标题', async () => {
    mockGet();
    const { container } = renderPage();
    await screen.findByTestId('cost-event-table');

    const h1s = container.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe('成本可见');
    expect(container.querySelectorAll('h4')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="page-header"]')).toHaveLength(1);
    expect(container.querySelector('.acf-page-desc')?.textContent).toContain('成本事件');
  });

  it('汇总卡片、按层级表与按天趋势按后端返回值渲染', async () => {
    mockGet();
    renderPage();

    const summary = await screen.findByTestId('cost-summary-cards');
    expect(within(summary).getByText('总 RU')).toBeTruthy();
    expect(within(summary).getByTestId('cost-summary-total')).toBeTruthy();
    // 总额 12.5001 必须原样显示（4 位小数），不能被截断。
    expect(summary.textContent).toContain('12.5001');

    const scopeTable = await screen.findByTestId('cost-scope-table');
    expect(scopeTable.textContent).toContain('运行');
    expect(scopeTable.textContent).toContain('0.0001');
    expect(scopeTable.textContent).toContain('12.5000');
    // R31：scope 汇总行可下钻（交互细节见 cost-report-drilldown-r31.test.tsx）。
    expect(within(scopeTable).getByTestId('cost-scope-select-run')).toBeTruthy();

    const dayTable = await screen.findByTestId('cost-day-trend-table');
    expect(dayTable.textContent).toContain('2026-12-13');
    expect(dayTable.textContent).toContain('2026-12-14');
    expect(dayTable.textContent).toContain('12.5000');
  });

  it('空态：列表空 + 汇总为 0 时给出可读空文案，不伪造数据行', async () => {
    mockGet({ list: listPage(true), summary: emptySummary() });
    renderPage();

    expect(await screen.findByTestId('cost-empty')).toBeTruthy();
    expect(screen.getByText('暂无成本事件')).toBeTruthy();
    expect(screen.getByText('共 0 条')).toBeTruthy();
    // 汇总为 0 时按天趋势走空态分支（而不是渲染一张 0 行表）。
    expect(await screen.findByTestId('cost-day-trend-empty')).toBeTruthy();
  });

  it('列表错误态：显示重试入口且不渲染数据行', async () => {
    mockGet({ listError: new Error('boom') });
    renderPage();

    expect(await screen.findByText('成本事件加载失败')).toBeTruthy();
    expect(screen.queryByTestId('cost-event-table')).toBeNull();
  });

  it('汇总错误独立降级：列表照常渲染，只有汇总块显示错误', async () => {
    mockGet({ summaryError: new Error('summary boom') });
    renderPage();

    expect(await screen.findByText('成本汇总加载失败')).toBeTruthy();
    // 列表不受影响（两个请求各自降级）。
    expect(await screen.findByTestId('cost-event-table')).toBeTruthy();
    expect(screen.getByText('12.5000')).toBeTruthy();
  });
});

describe('EmployeeCostReportPage 筛选与分页', () => {
  it('输入不触发请求，点「查询」才带上过滤参数重拉（列表 + 汇总各一次）', async () => {
    mockGet();
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-workItemId', ` ${WORK_ITEM} `);
    // 草稿态：只输入不查询，请求数不变。
    expect(client.get).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('cost-filter-apply'));

    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));
    // 前后空格被裁掉，空值不下发。
    expect(getCallParams('/employee-cost-events')).toMatchObject({
      workItemId: WORK_ITEM,
      page: 1,
      pageSize: 20,
    });
    expect(getCallParams('/employee-cost-events/summary')).toEqual({
      workItemId: WORK_ITEM,
    });
  });

  it('scope 下拉改变后也不自动发请求，查询时进入参数', async () => {
    mockGet();
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const selectRoot = screen.getByTestId('cost-filter-scope');
    const selector = (
      selectRoot.querySelector('.ant-select-selector, .ant-select-content') ?? selectRoot
    ) as HTMLElement;
    fireEvent.mouseDown(selector);
    fireEvent.click(
      await screen.findByText('运行', { selector: '.ant-select-item-option-content' }),
    );
    expect(client.get).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({ scope: 'run' }),
    );
  });

  it('重置清空过滤与草稿态并回到第 1 页', async () => {
    mockGet();
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-scopeId', WORK_ITEM);
    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({ scopeId: WORK_ITEM }),
    );

    fireEvent.click(screen.getByTestId('cost-filter-reset'));
    await waitFor(() => expect(getCallParams('/employee-cost-events')).toEqual({
      page: 1,
      pageSize: 20,
    }));
    const scopeIdHost = screen.getByTestId('cost-filter-scopeId');
    const scopeIdInput = (scopeIdHost.querySelector('input') ?? scopeIdHost) as HTMLInputElement;
    expect(scopeIdInput.value).toBe('');
  });

  it('翻页触发新请求并带上目标页码；翻页大小同样生效', async () => {
    mockGet({ list: { data: [EVENT], total: 45, page: 1, pageSize: 20 } });
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const pageTwo = await waitFor(() => {
      const el = document.querySelector('li[title="2"] button, li[title="2"] a');
      if (!el) throw new Error('pagination item 2 not found');
      return el as HTMLElement;
    });
    fireEvent.click(pageTwo);
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({ page: 2, pageSize: 20 }),
    );

    // 分页大小切换（antd Select）→ pageSize 生效，页码回到 1（antd 行为）。
    const sizeChanger = document.querySelector(
      '.ant-pagination-options .ant-pagination-options-size-changer',
    );
    expect(sizeChanger).toBeTruthy();
    fireEvent.mouseDown(sizeChanger as HTMLElement);
    // antd 6 的 size changer 选项文案是「50 / 页」，且同一文案可能在多处出现。
    const sizeOption = await waitFor(() => {
      const el = Array.from(document.querySelectorAll('.ant-select-item-option-content')).find(
        (node) => (node.textContent ?? '').replace(/\s/g, '').startsWith('50'),
      );
      if (!el) throw new Error('size option 50 not found');
      return el as HTMLElement;
    });
    fireEvent.click(sizeOption);
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({ pageSize: 50 }),
    );
  });

  it('日期选择写入字符串草稿后不回灌崩溃，且查询带上 YYYY-MM-DD', async () => {
    mockGet();
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const fromHost = screen.getByTestId('cost-filter-from');
    const fromInput = (fromHost.querySelector('input') ?? fromHost) as HTMLInputElement;
    fireEvent.mouseDown(fromInput);
    fireEvent.click(fromInput);
    // antd DatePicker 只接受 Dayjs 值；旧实现把字符串草稿直接当 value 回灌，
    // 点开日历/选日时对它调 .year() ⇒ TypeError，整页被错误边界接住（L4 r16-13 截图）。
    const today = dayjs().format('YYYY-MM-DD');
    const todayCell = await waitFor(() => {
      const el = document.querySelector('td[title="' + today + '"]');
      if (!el) throw new Error('today cell not found');
      return el as HTMLElement;
    });
    fireEvent.click(todayCell);

    await waitFor(() => expect(fromInput.value).toBe(today));
    // 关键回归：草稿态是字符串，再开一次面板不得抛错、页面保持可用。
    fireEvent.mouseDown(fromInput);
    await waitFor(() => expect(document.querySelector('.ant-picker-dropdown')).toBeTruthy());
    expect(screen.getByText('成本可见')).toBeTruthy();

    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    // 下发给后端的是本地当天 00:00 的 ISO 时刻（toQueryBound 口径），不是裸日期串。
    await waitFor(() =>
      expect(getCallParams('/employee-cost-events')).toMatchObject({
        from: new Date(today).toISOString(),
      }),
    );
  });
});

describe('路由登记', () => {
  it('/employee-cost-report 是 ADMIN-only 侧栏入口，且归入资源组', () => {
    const route = ROUTE_BY_PATH.get('/employee-cost-report');
    expect(route).toBeTruthy();
    expect(route?.adminOnly).toBe(true);
    expect(route?.labelKey).toBe('nav.employeeCostReport');
    expect(route?.descriptionKey).toBe('palette.pageNav.employeeCostReportDesc');

    const resources = ADMIN_SHELL_GROUPS.find((group) => group.key === 'g-adm-res');
    expect(resources?.paths).toContain('/employee-cost-report');

    // ADMIN 侧栏可见；USER 既不在侧栏也不在命令面板（adminOnly 过滤）。
    const adminPaths = shellMenuRoutes(true).map((r) => r.path);
    expect(adminPaths).toContain('/employee-cost-report');
    expect(shellMenuRoutes(false).map((r) => r.path)).not.toContain('/employee-cost-report');
  });
});

describe('costReportFormat 纯函数', () => {
  it('validateDraftWindow：反窗与超 366 天各自命名，合法/单侧缺省放行', () => {
    const draft = (from: string, to: string) => ({
      ...EMPTY_FILTER_DRAFT,
      from,
      to,
    });

    expect(validateDraftWindow(draft('2026-12-31', '2026-12-01'))).toBe('fromAfterTo');
    // 2025-01-01 → 2026-12-31 明显超 366 天。
    expect(validateDraftWindow(draft('2025-01-01', '2026-12-31'))).toBe('spanTooLong');
    expect(validateDraftWindow(draft('2026-12-01', '2026-12-31'))).toBeNull();
    // 边界：恰好 366 天仍合法（与后端 USAGE_MAX_SPAN_DAYS 的 `>` 判据同口径）。
    expect(validateDraftWindow(draft('2025-12-31', '2026-12-31'))).toBeNull();
    // 单侧缺省交给后端补齐默认窗，前端不复制那套默认值。
    expect(validateDraftWindow(draft('2026-12-01', ''))).toBeNull();
    expect(validateDraftWindow(draft('', ''))).toBeNull();
  });

  it('toQueryBound：from 取当天零点、to 取当天末刻（否则「结束=今天」漏掉今天的记录）', () => {
    expect(toQueryBound('2026-12-13')).toBe('2026-12-13T00:00:00.000Z');
    // L4 实测缺陷回归：to 侧取当天 00:00 会把 12-13 06:00Z 那条事件排除在窗口外。
    expect(toQueryBound('2026-12-13', 'to')).toBe('2026-12-13T23:59:59.999Z');
    // 带时刻的 to 原样解析，不被扩到当天末尾。
    expect(toQueryBound('2026-12-13T06:00:00.000Z', 'to')).toBe('2026-12-13T06:00:00.000Z');
    expect(toQueryBound('', 'to')).toBeUndefined();
    expect(toQueryBound('not-a-date', 'to')).toBeUndefined();
  });

  it('formatAmountRu 固定 4 位小数，缺失/非法回落破折号而不是伪造 0', () => {
    expect(formatAmountRu(12.5)).toBe('12.5000');
    // 0.0001 不能被四舍五入成 0.00 —— 那正是「成本可见」要看的东西。
    expect(formatAmountRu(0.0001)).toBe('0.0001');
    expect(formatAmountRu(0)).toBe('0.0000');
    expect(formatAmountRu(null)).toBe('—');
    expect(formatAmountRu(undefined)).toBe('—');
    expect(formatAmountRu(Number.NaN)).toBe('—');
  });
});
