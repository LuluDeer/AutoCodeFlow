/**
 * R286-B / R290-D: 员工详情「求值审计」面板组件测试（内存替身）。
 *
 * 覆盖：加载与列渲染 / decision 三色 Tag / 分页（page/pageSize=50）/ 错误
 * StateError + 重试 / 空态明确 / 移动端（≤768px）卡片降级及其空态、错误态、
 * 分页保留；桌面仍走 Table。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import EmployeeAuditPanel from '../pages/employee-detail/EmployeeAuditPanel';
import { listAuditActions, type AuditActionListItem } from '../api/audit-actions';
import { formatDateTime } from '../utils/timeFormat';

vi.mock('../api/audit-actions', () => ({
  listAuditActions: vi.fn(),
  AUDIT_ACTION_PAGE_SIZE: 50,
}));

// jsdom 无 ResizeObserver：antd Table/Select 挂载即用（同 R284 组件测试口径）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockedList = vi.mocked(listAuditActions);

/** useIsMobile 只认 '(max-width: 768px)'；true 模拟 390px，false 模拟桌面。 */
const originalMatchMedia = window.matchMedia;
function setMobile(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile && query === '(max-width: 768px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function rowFixture(
  overrides: Partial<AuditActionListItem> & Pick<AuditActionListItem, 'id'>,
): AuditActionListItem {
  return {
    employeeId: 'emp-1',
    principalId: 'user:1',
    capabilityId: 'notify.send',
    nodeId: null,
    threadId: null,
    argsHash: 'a'.repeat(64),
    decision: 'allow',
    reasonCode: null,
    resultStatus: null,
    createdAt: '2026-12-09T06:00:00.000Z',
    ...overrides,
  };
}

function pageOf(data: AuditActionListItem[], total = data.length, page = 1) {
  return { data, total, page, pageSize: 50 };
}

beforeEach(() => {
  setMobile(false); // 桌面为默认前提，移动用例自行 setMobile(true)
  mockedList.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});

describe('EmployeeAuditPanel', () => {
  it('按 employeeId + page/pageSize=50 拉取，渲染全部列与 decision 三色 Tag', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        rowFixture({ id: '1', decision: 'allow', capabilityId: 'cap.allow', reasonCode: null }),
        rowFixture({
          id: '2',
          decision: 'ask',
          capabilityId: 'cap.ask',
          reasonCode: 'ASK_PENDING_APPROVAL',
          principalId: 'system:schedule',
        }),
        rowFixture({
          id: '3',
          decision: 'deny',
          capabilityId: 'cap.deny',
          reasonCode: 'NO_GRANT',
          threadId: '11111111-1111-4111-8111-111111111111',
        }),
      ]),
    );

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    await screen.findByText('cap.allow');
    expect(mockedList).toHaveBeenCalledWith({
      employeeId: 'emp-1',
      page: 1,
      pageSize: 50,
    });

    const allowTag = screen.getByText('允许').closest('.ant-tag');
    const askTag = screen.getByText('待审批').closest('.ant-tag');
    const denyTag = screen.getByText('拒绝').closest('.ant-tag');
    expect(allowTag?.className).toContain('ant-tag-green');
    expect(askTag?.className).toContain('ant-tag-orange');
    expect(denyTag?.className).toContain('ant-tag-red');

    // 原因码、主体、线程 ID、argsHash 摘要均可见。
    expect(screen.getByText('ASK_PENDING_APPROVAL')).toBeTruthy();
    expect(screen.getByText('system:schedule')).toBeTruthy();
    expect(screen.getByText('11111111-1111-4111-8111-111111111111')).toBeTruthy();
    expect(screen.getAllByText('a'.repeat(64)).length).toBeGreaterThanOrEqual(1);
  });

  it('分页：点击第 2 页以 page=2 重新请求并渲染新页', async () => {
    mockedList.mockImplementation(async (params) =>
      params?.page === 2
        ? pageOf([rowFixture({ id: '2', capabilityId: 'cap.page-2' })], 120, 2)
        : pageOf([rowFixture({ id: '1', capabilityId: 'cap.page-1' })], 120, 1),
    );

    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findByText('cap.page-1');

    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    expect(page2).toBeTruthy();
    fireEvent.click(page2!.querySelector('a') ?? page2!);

    await screen.findByText('cap.page-2');
    expect(mockedList).toHaveBeenCalledWith({
      employeeId: 'emp-1',
      page: 2,
      pageSize: 50,
    });
  });

  it('加载失败展示 StateError，点击重试后恢复列表', async () => {
    mockedList
      .mockRejectedValueOnce(new Error('audit down'))
      .mockResolvedValueOnce(pageOf([rowFixture({ id: '1', capabilityId: 'cap.retry' })]));

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    const errorBlock = await screen.findByTestId('state-error');
    fireEvent.click(
      Array.from(errorBlock.querySelectorAll('button')).find((b) =>
        /重\s*试/.test(b.textContent ?? ''),
      )!,
    );

    await screen.findByText('cap.retry');
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it('空态明确显示「暂无求值审计记录」', async () => {
    mockedList.mockResolvedValue(pageOf([]));

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    await screen.findByText('暂无求值审计记录');
    expect(document.querySelector('.ant-table-tbody')?.textContent).toContain('暂无求值审计记录');
  });

  it('桌面（>768px）仍走 Table，不产生移动卡片', async () => {
    setMobile(false);
    mockedList.mockResolvedValue(pageOf([rowFixture({ id: '1', capabilityId: 'cap.desktop' })]));

    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findByText('cap.desktop');

    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryAllByTestId('audit-mobile-card')).toHaveLength(0);
  });

  it('移动端（≤768px）降级为卡片：首屏可见决策三色 Tag、原因码、能力、时间，且无横向 Table', async () => {
    setMobile(true);
    mockedList.mockResolvedValue(
      pageOf([
        rowFixture({ id: '1', decision: 'allow', capabilityId: 'cap.m-allow', reasonCode: null }),
        rowFixture({
          id: '2',
          decision: 'ask',
          capabilityId: 'cap.m-ask',
          reasonCode: 'ASK_PENDING_APPROVAL',
          principalId: 'system:schedule',
        }),
        rowFixture({
          id: '3',
          decision: 'deny',
          capabilityId: 'cap.m-deny',
          reasonCode: 'NO_GRANT',
          threadId: '11111111-1111-4111-8111-111111111111',
        }),
      ]),
    );

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    const cards = await screen.findAllByTestId('audit-mobile-card');
    expect(cards).toHaveLength(3);
    expect(document.querySelector('.ant-table')).toBeNull();

    expect(within(cards[0]!).getByText('允许').closest('.ant-tag')?.className).toContain(
      'ant-tag-green',
    );
    expect(within(cards[1]!).getByText('待审批').closest('.ant-tag')?.className).toContain(
      'ant-tag-orange',
    );
    expect(within(cards[2]!).getByText('拒绝').closest('.ant-tag')?.className).toContain(
      'ant-tag-red',
    );

    // 四个首屏字段直接落在卡片内
    expect(within(cards[0]!).getByText('cap.m-allow')).toBeTruthy();
    expect(within(cards[0]!).getByText(formatDateTime('2026-12-09T06:00:00.000Z'))).toBeTruthy();
    expect(within(cards[1]!).getByText('ASK_PENDING_APPROVAL')).toBeTruthy();
    expect(within(cards[2]!).getByText('NO_GRANT')).toBeTruthy();
    // 次要信息仍可见（argsHash 摘要 + threadId）
    expect(screen.getAllByText('a'.repeat(64)).length).toBeGreaterThanOrEqual(3);
    expect(within(cards[2]!).getByText('11111111-1111-4111-8111-111111111111')).toBeTruthy();
  });

  it('移动端空态：无卡片且明确「暂无求值审计记录」，不渲染 Table', async () => {
    setMobile(true);
    mockedList.mockResolvedValue(pageOf([]));

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    await screen.findByText('暂无求值审计记录');
    expect(screen.queryAllByTestId('audit-mobile-card')).toHaveLength(0);
    expect(document.querySelector('.ant-table')).toBeNull();
  });

  it('移动端加载失败：StateError 可见且重试后恢复卡片', async () => {
    setMobile(true);
    mockedList
      .mockRejectedValueOnce(new Error('audit down'))
      .mockResolvedValueOnce(pageOf([rowFixture({ id: '1', capabilityId: 'cap.m-retry' })]));

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    const errorBlock = await screen.findByTestId('state-error');
    expect(screen.queryAllByTestId('audit-mobile-card')).toHaveLength(0);
    fireEvent.click(
      Array.from(errorBlock.querySelectorAll('button')).find((b) =>
        /重\s*试/.test(b.textContent ?? ''),
      )!,
    );

    await screen.findByText('cap.m-retry');
    expect(screen.getAllByTestId('audit-mobile-card')).toHaveLength(1);
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it('移动端分页保留：点击第 2 页以 page=2 重新请求并换卡片', async () => {
    setMobile(true);
    mockedList.mockImplementation(async (params) =>
      params?.page === 2
        ? pageOf([rowFixture({ id: '2', capabilityId: 'cap.m-page-2' })], 120, 2)
        : pageOf([rowFixture({ id: '1', capabilityId: 'cap.m-page-1' })], 120, 1),
    );

    render(<EmployeeAuditPanel employeeId="emp-1" />);
    await screen.findByText('cap.m-page-1');

    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement | null;
    expect(page2).toBeTruthy();
    fireEvent.click(page2!.querySelector('a') ?? page2!);

    await screen.findByText('cap.m-page-2');
    expect(mockedList).toHaveBeenCalledWith({
      employeeId: 'emp-1',
      page: 2,
      pageSize: 50,
    });
    expect(screen.getAllByTestId('audit-mobile-card')).toHaveLength(1);
  });
});

/** R10-08：加载中只显示骨架，不得同时露出「暂无求值审计记录」。 */
describe('R10-08 审计加载态', () => {
  it('桌面首屏加载显示骨架且不渲染空态，数据返回后再显示空态', async () => {
    let resolvePage: (value: ReturnType<typeof pageOf>) => void = () => undefined;
    mockedList.mockReturnValue(
      new Promise((resolve) => {
        resolvePage = resolve;
      }),
    );

    render(<EmployeeAuditPanel employeeId="emp-1" />);

    expect(await screen.findByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByText('暂无求值审计记录')).toBeNull();
    expect(document.querySelector('.ant-empty')).toBeNull();

    await act(async () => {
      resolvePage(pageOf([]));
    });

    expect(await screen.findByText('暂无求值审计记录')).toBeTruthy();
    expect(document.querySelector('.ant-empty')).toBeTruthy();
  });
});
