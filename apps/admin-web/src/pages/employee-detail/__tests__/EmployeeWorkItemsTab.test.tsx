/**
 * P3-UI · 员工详情「工作项」只读面板测试（内存替身）。
 *
 * 覆盖：加载 / 正常渲染 / 八状态 Tag 映射 / 空态 / 错误态 + 重试 /
 * 分页请求参数（page/pageSize=20）；只读视图不渲染任何写操作入口。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmployeeWorkItemsTab from '../EmployeeWorkItemsTab';
import {
  listEmployeeWorkItems,
  type WorkItem,
  type WorkItemList,
  type WorkItemState,
} from '../../../api/employee-work-items';

vi.mock('../../../api/employee-work-items', () => ({
  listEmployeeWorkItems: vi.fn(),
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockedList = vi.mocked(listEmployeeWorkItems);

/** 期望的状态 → antd Tag 预设色（与组件映射逐项一致）。 */
const EXPECTED_STATE_TONES: Record<WorkItemState, string> = {
  created: 'default',
  assigned: 'cyan',
  running: 'blue',
  blocked: 'orange',
  escalated: 'volcano',
  done: 'green',
  failed: 'red',
  cancelled: 'default',
};

function workItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    employeeId: 'emp-1',
    businessObjectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    businessObjectName: null,
    employeeName: null,
    cloneOwnerName: null,
    state: 'created',
    priority: 0,
    dedupeKey: null,
    slaAt: null,
    slaExpired: false,
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    source: 'human',
    acceptanceCriteria: {},
    ...overrides,
  };
}

function pageOf(
  data: WorkItem[],
  total = data.length,
  page = 1,
  pageSize = 20,
): WorkItemList {
  return { data, total, page, pageSize };
}

beforeEach(() => {
  mockedList.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EmployeeWorkItemsTab（P3-UI · 工作项只读）', () => {
  it('加载态：请求在途渲染骨架，不渲染表格', () => {
    mockedList.mockReturnValue(new Promise<WorkItemList>(() => undefined));

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    expect(screen.getByTestId('page-skeleton')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('正常渲染：按 employeeId + page/pageSize=20 拉取，列与短 id 可见', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        workItem({
          state: 'running',
          priority: 7,
          dedupeKey: 'dedupe-abc',
          slaAt: '2026-12-20T08:00:00.000Z',
        }),
      ]),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    await screen.findByText('dedupe-abc');
    expect(mockedList).toHaveBeenCalledWith('emp-1', { page: 1, pageSize: 20 });

    const itemId = screen.getByTestId('work-item-id');
    expect(itemId.textContent).toBe('aaaaaaaa…aaaa');
    const businessObjectId = screen.getByTestId('work-item-business-object');
    expect(businessObjectId.textContent).toBe('bbbbbbbb…bbbb');
    expect(screen.getByText('运行中')).toBeTruthy();
    expect(screen.getAllByText('7').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/2026/).length).toBeGreaterThanOrEqual(1);
  });

  it('读模型：有名称时业务对象 / 员工 / 分身显示真实名称，title 给全名', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        workItem({
          businessObjectName: '季度招聘方案',
          employeeName: '小语',
          cloneOwnerName: 'alice',
        }),
      ]),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    const object = await screen.findByTestId('work-item-business-object');
    expect(object.textContent).toBe('季度招聘方案');
    expect(object.getAttribute('title')).toBe('季度招聘方案');

    expect(screen.getByTestId('work-item-owner').textContent).toContain('小语');
    expect(screen.getByTestId('work-item-owner').textContent).toContain('alice');
  });

  it('读模型：无名称时业务对象回退短 id + 全 id title，员工 / 分身显示 —', async () => {
    mockedList.mockResolvedValue(pageOf([workItem()]));

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    const object = await screen.findByTestId('work-item-business-object');
    expect(object.textContent).toBe('bbbbbbbb…bbbb');
    expect(object.getAttribute('title')).toBe(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    );

    const owner = screen.getByTestId('work-item-owner').textContent ?? '';
    expect(owner).toContain('员工: —');
    expect(owner).toContain('分身: —');
    expect(owner).not.toMatch(/aaaaaaaa-|bbbbbbbb-/);
  });

  it('摘要：acceptanceCriteria 首个字符串 ≤80 字，超出省略且 title 保留全文', async () => {
    const longText = '验收标准'.repeat(40);
    mockedList.mockResolvedValue(
      pageOf([
        workItem({
          acceptanceCriteria: {
            ignoredNumber: 1,
            payload: { note: longText, fallback: '不应显示的第二串' },
          },
        }),
      ]),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    const summary = await screen.findByTestId('work-item-summary');
    expect(summary.textContent).toBe(`${longText.slice(0, 79)}…`);
    expect(summary.textContent?.length).toBe(80);
    expect(summary.getAttribute('title')).toBe(longText);
    expect(screen.queryByText('不应显示的第二串')).toBeNull();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it('摘要：无可显示字符串时回退既有短 id，不渲染 JSON 对象', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        workItem({
          acceptanceCriteria: { count: 3, nested: { done: true }, blank: '   ' },
        }),
      ]),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    expect(await screen.findByTestId('work-item-id')).toBeTruthy();
    expect(screen.getByTestId('work-item-id').textContent).toBe(
      'aaaaaaaa…aaaa',
    );
    expect(screen.queryByTestId('work-item-summary')).toBeNull();
    expect(screen.queryByText(/\[object Object\]/)).toBeNull();
  });

  it('状态 Tag 映射：八状态颜色与文案逐项对应', async () => {
    const states: WorkItemState[] = [
      'created',
      'assigned',
      'running',
      'blocked',
      'escalated',
      'done',
      'failed',
      'cancelled',
    ];
    const labels = [
      '已创建',
      '已分配',
      '运行中',
      '阻塞',
      '待升级',
      '已完成',
      '失败',
      '已取消',
    ];
    mockedList.mockResolvedValue(
      pageOf(
        states.map((state, index) =>
          workItem({
            id: `0000000${index}-0000-4000-8000-00000000000${index}`,
            state,
            dedupeKey: `dedupe-${state}`,
          }),
        ),
      ),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    await screen.findByText('dedupe-created');
    const tags = screen.getAllByTestId('work-item-state');
    expect(tags).toHaveLength(states.length);
    states.forEach((state, index) => {
      expect(tags[index].getAttribute('data-state')).toBe(state);
      expect(tags[index].className).toContain(
        `ant-tag-${EXPECTED_STATE_TONES[state]}`,
      );
      expect(tags[index].textContent).toBe(labels[index]);
    });
  });

  it('SLA：slaExpired=true 显示红标「已超时」', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        workItem({
          state: 'blocked',
          slaAt: '2026-12-01T08:00:00.000Z',
          slaExpired: true,
        }),
      ]),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    expect(await screen.findByTestId('work-item-sla-expired')).toBeTruthy();
    expect(screen.getByText('已超时')).toBeTruthy();
  });

  it('空态：total=0 显示说明与刷新出口，不渲染表格', async () => {
    mockedList.mockResolvedValue(pageOf([]));

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    expect(
      await screen.findByText('该员工暂无工作项；工作项由员工运行自动产生。'),
    ).toBeTruthy();
    expect(screen.getByTestId('work-items-empty')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('错误态：StateError + 重试后恢复列表', async () => {
    mockedList
      .mockRejectedValueOnce(new Error('work items down'))
      .mockResolvedValueOnce(pageOf([workItem({ dedupeKey: 'retry-ok' })]));

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);

    const errorBlock = await screen.findByTestId('state-error');
    fireEvent.click(
      Array.from(errorBlock.querySelectorAll('button')).find((button) =>
        /重\s*试|Retry/.test(button.textContent ?? ''),
      )!,
    );

    await screen.findByText('retry-ok');
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it('分页：点击第 2 页以 page=2 重新请求并渲染新页', async () => {
    mockedList.mockImplementation(async (_employeeId, params) =>
      params?.page === 2
        ? pageOf([workItem({ dedupeKey: 'page-2' })], 45, 2)
        : pageOf([workItem({ dedupeKey: 'page-1' })], 45, 1),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findByText('page-1');

    const page2 = document.querySelector(
      '.ant-pagination-item-2',
    ) as HTMLElement | null;
    expect(page2).toBeTruthy();
    fireEvent.click(page2!.querySelector('a') ?? page2!);

    await screen.findByText('page-2');
    expect(mockedList).toHaveBeenLastCalledWith('emp-1', {
      page: 2,
      pageSize: 20,
    });
  });

  it('分页：切换 pageSize=50 时以 page=1 / pageSize=50 重新请求', async () => {
    mockedList.mockResolvedValue(
      pageOf([workItem({ dedupeKey: 'size-default' })], 120, 1, 20),
    );

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findByText('size-default');

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await screen.findByText('50 / page', {
      selector: '.ant-select-item-option-content',
    });
    const option = Array.from(
      document.querySelectorAll<HTMLElement>('.ant-select-item-option'),
    ).find((item) => item.textContent?.trim().startsWith('50'));
    expect(option).toBeTruthy();
    fireEvent.click(option!);

    await waitFor(() =>
      expect(mockedList).toHaveBeenLastCalledWith('emp-1', {
        page: 1,
        pageSize: 50,
      }),
    );
  });

  it('只读：不渲染创建 / 状态迁移按钮', async () => {
    mockedList.mockResolvedValue(pageOf([workItem()]));

    render(<EmployeeWorkItemsTab employeeId="emp-1" />);
    await screen.findByTestId('work-item-id');

    expect(screen.queryByRole('button', { name: /新建|创建|迁移|transition/i })).toBeNull();
  });
});
