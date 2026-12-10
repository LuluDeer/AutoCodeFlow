/**
 * R358 工作事实看板 v1 · 切片 B 组件单测（单测 / 内存替身级）。
 *
 * 覆盖契约 `docs/plan/employee-task-board-v1.md` §2.2：
 *  · 列表：pageSize 20、行显示 entityType/entityId/version/updatedAt、total；
 *  · 创建：PUT payload 只有 `state`（**不带** expectedVersion）→ 成功提示 + 刷新；
 *  · 编辑：行点击预填 state/expectedVersion，保存时 `expectedVersion` 是**数字**；
 *  · 冲突：409 `TASK_BOARD_VERSION_CONFLICT` 后展示 currentVersion/currentState、
 *    TextArea 刷新为服务端内容、弹窗不关闭、列表重拉（不覆盖服务端）；
 *  · 非法 JSON：创建/编辑两侧就地提示且提交按钮禁用；
 *  · 空态 / 错误态 + 重试 / 无 grant 空态；私人/团队记忆行为不受影响（Tab 仍在）。
 *
 * HTTP 边界全部 mock；不证明真实后端持久化与浏览器路径（分别由 C/D 切片覆盖）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeMemoryDrawer from '../components/workbench/EmployeeMemoryDrawer';
import {
  listTaskBoard,
  upsertTaskBoard,
  type EmployeeTaskBoardItemDto,
  type EmployeeDeskItem,
} from '../api/employee-desk';
import {
  createMemory,
  deleteMemory,
  listMemories,
  listTeamMemories,
  requestMemoryPromotion,
} from '../api/memories';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';

vi.mock('../api/employee-desk', () => ({
  fetchEmployeeDesk: vi.fn(),
  startEmployeeSession: vi.fn(),
  fetchEmployeeSessions: vi.fn(),
  listTaskBoard: vi.fn(),
  getTaskBoardEntity: vi.fn(),
  upsertTaskBoard: vi.fn(),
}));

vi.mock('../api/memories', () => ({
  listMemories: vi.fn(),
  createMemory: vi.fn(),
  deleteMemory: vi.fn(),
  listTeamMemories: vi.fn(),
  requestMemoryPromotion: vi.fn(),
}));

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
    removeEventListener: () => {},
    addEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EMPLOYEE = {
  employeeId: 'emp-1',
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [],
  threadCount: 0,
  lastActiveAt: null,
} as unknown as EmployeeDeskItem;

const ROW_V1: EmployeeTaskBoardItemDto = {
  id: 'tb-1',
  employeeId: 'emp-1',
  entityType: 'customer',
  entityId: 'C-001',
  state: { name: '远舟', tier: 'A' },
  version: 1,
  updatedByUserId: 42,
  updatedByThread: null,
  createdAt: '2026-12-10T08:00:00.000Z',
  updatedAt: '2026-12-10T08:00:00.000Z',
};

function pageOf(data: EmployeeTaskBoardItemDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 };
}

function renderDrawer() {
  return render(<EmployeeMemoryDrawer employee={EMPLOYEE} open onClose={vi.fn()} />);
}

async function openTaskBoardTab() {
  renderDrawer();
  fireEvent.click(await screen.findByTestId('employee-memory-tab-task-board'));
  return screen.findByTestId('employee-task-board-panel');
}

function editTextarea(): HTMLTextAreaElement {
  return screen.getByTestId('employee-task-board-edit-state') as HTMLTextAreaElement;
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(listTaskBoard).mockReset();
  vi.mocked(upsertTaskBoard).mockReset();
  vi.mocked(listMemories).mockReset();
  vi.mocked(createMemory).mockReset();
  vi.mocked(deleteMemory).mockReset();
  vi.mocked(listTeamMemories).mockReset();
  vi.mocked(requestMemoryPromotion).mockReset();
  vi.mocked(listMemories).mockResolvedValue(pageOf([]) as never);
  vi.mocked(listTaskBoard).mockResolvedValue(pageOf([]) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('工作事实 · 列表', () => {
  it('切到「工作事实」Tab 时按 page=1/pageSize=20 拉取，显示实体键/版本/更新时间/total', async () => {
    vi.mocked(listTaskBoard).mockResolvedValue(pageOf([ROW_V1], 1) as never);

    await openTaskBoardTab();

    const rows = await screen.findAllByTestId('employee-task-board-row');
    expect(rows).toHaveLength(1);
    expect(listTaskBoard).toHaveBeenCalledWith('emp-1', { page: 1, pageSize: 20 });
    expect(screen.getByTestId('employee-task-board-row-entity-type').textContent).toBe('customer');
    expect(screen.getByTestId('employee-task-board-row-entity-id').textContent).toBe('C-001');
    expect(screen.getByTestId('employee-task-board-row-version').textContent).toBe('v1');
    expect(screen.getByTestId('employee-task-board-row-updated-at').textContent).toContain('更新时间');
    expect(screen.getByTestId('employee-task-board-total').textContent).toBe('共 1 条');
  });

  it('空态显示「还没有工作事实」', async () => {
    vi.mocked(listTaskBoard).mockResolvedValue(pageOf([], 0) as never);

    await openTaskBoardTab();

    expect(await screen.findByTestId('employee-task-board-empty')).toBeTruthy();
    expect(screen.getByTestId('employee-task-board-total').textContent).toBe('共 0 条');
  });

  it('无 grant（403 EMPLOYEE_GRANT_MISSING）显示可解释空态而不是通用错误', async () => {
    vi.mocked(listTaskBoard).mockRejectedValue({
      errorCode: 'EMPLOYEE_GRANT_MISSING',
      message: '没有该员工的授权',
    });

    await openTaskBoardTab();

    expect(await screen.findByTestId('employee-task-board-no-grant')).toBeTruthy();
    expect(screen.queryByTestId('employee-task-board-error')).toBeNull();
  });

  it('错误态显示重试按钮，点击后用当前页重拉', async () => {
    vi.mocked(listTaskBoard)
      .mockRejectedValueOnce({ errorCode: 'INTERNAL_ERROR', message: 'boom' })
      .mockResolvedValueOnce(pageOf([ROW_V1], 1) as never);

    await openTaskBoardTab();

    expect(await screen.findByTestId('employee-task-board-error')).toBeTruthy();
    fireEvent.click(screen.getByTestId('employee-task-board-retry'));

    const rows = await screen.findAllByTestId('employee-task-board-row');
    expect(rows).toHaveLength(1);
    expect(listTaskBoard).toHaveBeenCalledTimes(2);
  });
});

describe('工作事实 · 新建', () => {
  it('新建 payload 只有 state（不带 expectedVersion），成功后提示并刷新列表', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(upsertTaskBoard).mockResolvedValue(ROW_V1 as never);
    vi.mocked(listTaskBoard)
      .mockResolvedValueOnce(pageOf([], 0) as never)
      .mockResolvedValueOnce(pageOf([ROW_V1], 1) as never);

    await openTaskBoardTab();
    await screen.findByTestId('employee-task-board-empty');

    fireEvent.click(screen.getByTestId('employee-task-board-create'));
    fireEvent.change(screen.getByTestId('employee-task-board-create-entity-type'), {
      target: { value: 'customer' },
    });
    fireEvent.change(screen.getByTestId('employee-task-board-create-entity-id'), {
      target: { value: 'C-001' },
    });
    fireEvent.change(screen.getByTestId('employee-task-board-create-state'), {
      target: { value: '{"name":"远舟","tier":"A"}' },
    });
    fireEvent.click(screen.getByTestId('employee-task-board-create-submit'));

    await waitFor(() => {
      expect(upsertTaskBoard).toHaveBeenCalledWith('emp-1', 'customer', 'C-001', {
        state: { name: '远舟', tier: 'A' },
      });
    });
    const body = vi.mocked(upsertTaskBoard).mock.calls[0][3];
    expect('expectedVersion' in body).toBe(false);
    await waitFor(() => expect(successSpy).toHaveBeenCalledWith('已创建工作事实'));
    expect(await screen.findByTestId('employee-task-board-row')).toBeTruthy();
  });

  it('非法 JSON：就地提示且禁用提交，不调用 API', async () => {
    await openTaskBoardTab();
    fireEvent.click(screen.getByTestId('employee-task-board-create'));
    fireEvent.change(screen.getByTestId('employee-task-board-create-entity-type'), {
      target: { value: 'customer' },
    });
    fireEvent.change(screen.getByTestId('employee-task-board-create-entity-id'), {
      target: { value: 'C-001' },
    });
    fireEvent.change(screen.getByTestId('employee-task-board-create-state'), {
      target: { value: '{broken json' },
    });

    expect(await screen.findByTestId('employee-task-board-create-invalid-json')).toBeTruthy();
    expect(
      (screen.getByTestId('employee-task-board-create-submit') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(upsertTaskBoard).not.toHaveBeenCalled();
  });
});

describe('工作事实 · 编辑', () => {
  it('点行预填 state/version，保存带数字 expectedVersion=1，成功后关闭弹窗并刷新', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(listTaskBoard)
      .mockResolvedValueOnce(pageOf([ROW_V1], 1) as never)
      .mockResolvedValueOnce(pageOf([{ ...ROW_V1, version: 2 }], 1) as never);
    vi.mocked(upsertTaskBoard).mockResolvedValue({ ...ROW_V1, version: 2 } as never);

    await openTaskBoardTab();
    fireEvent.click(await screen.findByTestId('employee-task-board-row'));

    expect(await screen.findByTestId('employee-task-board-edit-dialog')).toBeTruthy();
    expect(screen.getByTestId('employee-task-board-edit-entity-type').textContent).toBe('customer');
    expect(screen.getByTestId('employee-task-board-edit-entity-id').textContent).toBe('C-001');
    expect(screen.getByTestId('employee-task-board-edit-version').textContent).toContain('v1');
    expect(JSON.parse(editTextarea().value)).toEqual({ name: '远舟', tier: 'A' });

    fireEvent.change(editTextarea(), {
      target: { value: '{"name":"远舟","tier":"A+"}' },
    });
    fireEvent.click(screen.getByTestId('employee-task-board-edit-save'));

    await waitFor(() => {
      expect(upsertTaskBoard).toHaveBeenCalledWith('emp-1', 'customer', 'C-001', {
        state: { name: '远舟', tier: 'A+' },
        expectedVersion: 1,
      });
    });
    expect(typeof vi.mocked(upsertTaskBoard).mock.calls[0][3].expectedVersion).toBe('number');
    await waitFor(() => expect(successSpy).toHaveBeenCalledWith('已保存'));
    await waitFor(() => {
      expect(screen.queryByTestId('employee-task-board-edit-dialog')).toBeNull();
    });
    expect(screen.getByTestId('employee-task-board-row-version').textContent).toBe('v2');
  });

  it('非法 JSON：编辑弹窗提示且禁用保存', async () => {
    vi.mocked(listTaskBoard).mockResolvedValue(pageOf([ROW_V1], 1) as never);

    await openTaskBoardTab();
    fireEvent.click(await screen.findByTestId('employee-task-board-row'));
    fireEvent.change(await screen.findByTestId('employee-task-board-edit-state'), {
      target: { value: 'not json' },
    });

    expect(await screen.findByTestId('employee-task-board-edit-invalid-json')).toBeTruthy();
    expect(
      (screen.getByTestId('employee-task-board-edit-save') as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByTestId('employee-task-board-edit-save'));
    expect(upsertTaskBoard).not.toHaveBeenCalled();
  });
});

describe('工作事实 · 乐观锁冲突', () => {
  it('409 后展示 currentVersion/currentState、刷新 TextArea、不关弹窗、不覆盖服务端', async () => {
    vi.mocked(listTaskBoard).mockResolvedValue(pageOf([{ ...ROW_V1, version: 2 }], 1) as never);
    vi.mocked(upsertTaskBoard).mockRejectedValue({
      code: 409,
      errorCode: 'TASK_BOARD_VERSION_CONFLICT',
      message: '工作事实 customer/C-001 版本冲突：当前版本 3',
      params: {
        employeeId: 'emp-1',
        entityType: 'customer',
        entityId: 'C-001',
        currentVersion: 3,
        currentState: { name: '远舟', tier: 'A+', note: '外部客户端并发更新' },
      },
    });

    await openTaskBoardTab();
    fireEvent.click(await screen.findByTestId('employee-task-board-row'));
    await screen.findByTestId('employee-task-board-edit-dialog');
    expect(screen.getByTestId('employee-task-board-edit-version').textContent).toContain('v2');

    fireEvent.change(editTextarea(), {
      target: { value: '{"name":"远舟","tier":"A+","note":"UI 旧版本保存"}' },
    });
    fireEvent.click(screen.getByTestId('employee-task-board-edit-save'));

    // 冲突 Alert：标题 + 精确 currentVersion + currentState。
    expect(await screen.findByTestId('employee-task-board-conflict')).toBeTruthy();
    expect(screen.getByText('保存冲突')).toBeTruthy();
    expect(screen.getByTestId('employee-task-board-conflict').textContent).toContain('当前 v3');
    expect(screen.getByTestId('employee-task-board-conflict-version').textContent).toBe('v3');
    expect(screen.getByTestId('employee-task-board-conflict-state').textContent).toContain(
      '外部客户端并发更新',
    );
    // 弹窗不关闭，版本与 TextArea 均刷新为服务端最新值。
    expect(screen.getByTestId('employee-task-board-edit-dialog')).toBeTruthy();
    expect(screen.getByTestId('employee-task-board-edit-version').textContent).toContain('v3');
    expect(JSON.parse(editTextarea().value)).toEqual({
      name: '远舟',
      tier: 'A+',
      note: '外部客户端并发更新',
    });
    // 只发了一次 PUT（409 后不自动重发/不覆盖），但列表已重拉。
    expect(upsertTaskBoard).toHaveBeenCalledTimes(1);
    expect(vi.mocked(upsertTaskBoard).mock.calls[0][3].expectedVersion).toBe(2);
    await waitFor(() => expect(listTaskBoard).toHaveBeenCalledTimes(2));
  });
});

describe('工作事实 · 不改变私人/团队记忆行为', () => {
  it('抽屉仍保留私人记忆 / 团队记忆两个 Tab，默认仍是私人记忆', async () => {
    renderDrawer();

    expect(await screen.findByTestId('employee-memory-tab-private')).toBeTruthy();
    expect(screen.getByTestId('employee-memory-tab-team')).toBeTruthy();
    expect(screen.getByTestId('employee-memory-tab-task-board')).toBeTruthy();
    // 默认 Tab 仍是私人记忆：其列表请求已发出，工作事实列表尚未请求。
    expect(listMemories).toHaveBeenCalledWith('emp-1', { page: 1, pageSize: 20 });
    expect(listTaskBoard).not.toHaveBeenCalled();
  });
});
