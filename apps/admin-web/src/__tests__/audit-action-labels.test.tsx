/**
 * 审计动作标签：授权生命周期新增动作（employee-grant-lifecycle-v1 §2.2 B-4）。
 *
 * 静态映射守卫（`audit-action-labels.test.ts`）保证「映射表 ⊇ 后端动作全集」；
 * 本文件补**渲染级**证据：审计列表拿到 `employee.grant.batch_revoke` /
 * `employee.grant.expire` 两行时，操作列显示本地化标签而不是原始 action code，
 * 且 zh/en 词条成对存在（首帧不渲染裸 key）。
 *
 * 隔离方式对齐 audit-page.test.tsx：mock `api/client`，用 QueryClientProvider
 * 包裹页面，断言真实渲染结果。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AuditLogPage from '../pages/audit';
import { client } from '../api/client';
import zh from '../locales/zh';
import en from '../locales/en';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const mockedClient = vi.mocked(client, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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

const BATCH_REVOKE = 'employee.grant.batch_revoke';
const EXPIRE = 'employee.grant.expire';
const BATCH_REVOKE_KEY = 'audit.action.employee_grant_batch_revoke';
const EXPIRE_KEY = 'audit.action.employee_grant_expire';
const MEMORY_CREATE = 'employee.memory.create';
const MEMORY_DELETE = 'employee.memory.delete';
const MEMORY_CREATE_KEY = 'audit.action.employee_memory_create';
const MEMORY_DELETE_KEY = 'audit.action.employee_memory_delete';
const MEMORY_PROMOTE_REQUEST = 'employee.memory.promote_request';
const MEMORY_PROMOTE = 'employee.memory.promote';
const MEMORY_PROMOTE_REJECT = 'employee.memory.promote_reject';
const MEMORY_PROMOTE_REQUEST_KEY = 'audit.action.employee_memory_promote_request';
const MEMORY_PROMOTE_KEY = 'audit.action.employee_memory_promote';
const MEMORY_PROMOTE_REJECT_KEY = 'audit.action.employee_memory_promote_reject';
const OFFBOARD = 'user.offboard';
const OFFBOARD_KEY = 'audit.action.user_offboard';
const USER_IMPORT = 'user.import';
const USER_IMPORT_KEY = 'audit.action.user_import';
const GRANT_REQUEST_CREATE = 'employee.grant.request.create';
const GRANT_REQUEST_APPROVE = 'employee.grant.request.approve';
const GRANT_REQUEST_REJECT = 'employee.grant.request.reject';
const GRANT_REQUEST_CANCEL = 'employee.grant.request.cancel';
const GRANT_REQUEST_CREATE_KEY = 'audit.action.employee_grant_request_create';
const GRANT_REQUEST_APPROVE_KEY = 'audit.action.employee_grant_request_approve';
const GRANT_REQUEST_REJECT_KEY = 'audit.action.employee_grant_request_reject';
const GRANT_REQUEST_CANCEL_KEY = 'audit.action.employee_grant_request_cancel';
const TRIGGER_ENABLE = 'employee.trigger.enable';
const TRIGGER_DISABLE = 'employee.trigger.disable';
const TRIGGER_RUN = 'employee.trigger.run';
const TRIGGER_ENABLE_KEY = 'audit.action.employee_trigger_enable';
const TRIGGER_DISABLE_KEY = 'audit.action.employee_trigger_disable';
const TRIGGER_RUN_KEY = 'audit.action.employee_trigger_run';
const TASK_BOARD_CREATE = 'employee.task_board.create';
const TASK_BOARD_UPDATE = 'employee.task_board.update';
const TASK_BOARD_CREATE_KEY = 'audit.action.employee_task_board_create';
const TASK_BOARD_UPDATE_KEY = 'audit.action.employee_task_board_update';

const makeLog = (over: Record<string, unknown>) => ({
  id: 1,
  action: BATCH_REVOKE,
  resource: 'employee',
  resourceId: '11111111-1111-4111-8111-111111111111',
  userId: 1,
  username: 'root',
  ip: '10.0.0.1',
  result: 'success',
  detail: undefined as Record<string, unknown> | undefined,
  createdAt: '2026-12-10T10:00:00Z',
  ...over,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <AuditLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
    if (String(url).startsWith('/audit/actions')) {
      return Promise.resolve({ actions: [] });
    }
    return Promise.resolve({
      data: [
        makeLog({ id: 1, action: BATCH_REVOKE }),
        makeLog({ id: 2, action: EXPIRE }),
      ],
      total: 2,
    });
  }) as never);
});

afterEach(() => {
  cleanup();
});

describe('授权生命周期审计动作标签（employee-grant-lifecycle-v1 §2.2 B-4）', () => {
  it('审计列表把批量撤销 / 到期失效渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('批量撤销员工授权')).toBeTruthy();
    expect(screen.getByText('员工授权到期失效')).toBeTruthy();
    expect(screen.queryByText(BATCH_REVOKE)).toBeNull();
    expect(screen.queryByText(EXPIRE)).toBeNull();
  });

  it('两条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[BATCH_REVOKE_KEY]).toBe('批量撤销员工授权');
    expect(zhDict[EXPIRE_KEY]).toBe('员工授权到期失效');
    expect(enDict[BATCH_REVOKE_KEY]).toBeTruthy();
    expect(enDict[EXPIRE_KEY]).toBeTruthy();
    expect(enDict[BATCH_REVOKE_KEY]).not.toBe(BATCH_REVOKE_KEY);
    expect(enDict[EXPIRE_KEY]).not.toBe(EXPIRE_KEY);
  });
});

describe('私人记忆审计动作标签（employee-memory-center-v1 §2.2 B-4）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: MEMORY_CREATE }),
          makeLog({ id: 2, action: MEMORY_DELETE }),
        ],
        total: 2,
      });
    }) as never);
  });

  it('审计列表把私人记忆新增 / 删除渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('新增员工私人记忆')).toBeTruthy();
    expect(screen.getByText('删除员工私人记忆')).toBeTruthy();
    expect(screen.queryByText(MEMORY_CREATE)).toBeNull();
    expect(screen.queryByText(MEMORY_DELETE)).toBeNull();
  });

  it('两条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[MEMORY_CREATE_KEY]).toBe('新增员工私人记忆');
    expect(zhDict[MEMORY_DELETE_KEY]).toBe('删除员工私人记忆');
    expect(enDict[MEMORY_CREATE_KEY]).toBeTruthy();
    expect(enDict[MEMORY_DELETE_KEY]).toBeTruthy();
    expect(enDict[MEMORY_CREATE_KEY]).not.toBe(MEMORY_CREATE_KEY);
    expect(enDict[MEMORY_DELETE_KEY]).not.toBe(MEMORY_DELETE_KEY);
  });
});

describe('员工离职审计动作标签（user-offboarding-v1 §2.2 B-3）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [makeLog({ id: 1, action: OFFBOARD, resource: 'user', resourceId: '2' })],
        total: 1,
      });
    }) as never);
  });

  it('审计列表把 user.offboard 渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('员工离职处理')).toBeTruthy();
    expect(screen.queryByText(OFFBOARD)).toBeNull();
  });

  it('user.offboard 词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[OFFBOARD_KEY]).toBe('员工离职处理');
    expect(enDict[OFFBOARD_KEY]).toBeTruthy();
    expect(enDict[OFFBOARD_KEY]).not.toBe(OFFBOARD_KEY);
  });
});

describe('员工授权申请审计动作标签（employee-grant-request-v1 §2.2 B-4）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: GRANT_REQUEST_CREATE, resource: 'employee_grant_request' }),
          makeLog({ id: 2, action: GRANT_REQUEST_APPROVE, resource: 'employee_grant_request' }),
          makeLog({ id: 3, action: GRANT_REQUEST_REJECT, resource: 'employee_grant_request' }),
          makeLog({ id: 4, action: GRANT_REQUEST_CANCEL, resource: 'employee_grant_request' }),
        ],
        total: 4,
      });
    }) as never);
  });

  it('审计列表把申请 / 批准 / 拒绝 / 撤回渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('员工授权申请')).toBeTruthy();
    expect(screen.getByText('批准员工授权申请')).toBeTruthy();
    expect(screen.getByText('拒绝员工授权申请')).toBeTruthy();
    expect(screen.getByText('撤回员工授权申请')).toBeTruthy();
    expect(screen.queryByText(GRANT_REQUEST_CREATE)).toBeNull();
    expect(screen.queryByText(GRANT_REQUEST_APPROVE)).toBeNull();
    expect(screen.queryByText(GRANT_REQUEST_REJECT)).toBeNull();
    expect(screen.queryByText(GRANT_REQUEST_CANCEL)).toBeNull();
  });

  it('四条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[GRANT_REQUEST_CREATE_KEY]).toBe('员工授权申请');
    expect(zhDict[GRANT_REQUEST_APPROVE_KEY]).toBe('批准员工授权申请');
    expect(zhDict[GRANT_REQUEST_REJECT_KEY]).toBe('拒绝员工授权申请');
    expect(zhDict[GRANT_REQUEST_CANCEL_KEY]).toBe('撤回员工授权申请');
    for (const key of [
      GRANT_REQUEST_CREATE_KEY,
      GRANT_REQUEST_APPROVE_KEY,
      GRANT_REQUEST_REJECT_KEY,
      GRANT_REQUEST_CANCEL_KEY,
    ]) {
      expect(enDict[key]).toBeTruthy();
      expect(enDict[key]).not.toBe(key);
    }
  });
});

describe('员工定时运行控制审计动作标签（employee-trigger-control-v1 §2.2 B-4）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: TRIGGER_ENABLE }),
          makeLog({ id: 2, action: TRIGGER_DISABLE }),
          makeLog({ id: 3, action: TRIGGER_RUN }),
        ],
        total: 3,
      });
    }) as never);
  });

  it('审计列表把启用 / 停用 / 立即运行渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('启用员工定时计划')).toBeTruthy();
    expect(screen.getByText('停用员工定时计划')).toBeTruthy();
    expect(screen.getByText('立即运行员工定时计划')).toBeTruthy();
    expect(screen.queryByText(TRIGGER_ENABLE)).toBeNull();
    expect(screen.queryByText(TRIGGER_DISABLE)).toBeNull();
    expect(screen.queryByText(TRIGGER_RUN)).toBeNull();
  });

  it('三条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[TRIGGER_ENABLE_KEY]).toBe('启用员工定时计划');
    expect(zhDict[TRIGGER_DISABLE_KEY]).toBe('停用员工定时计划');
    expect(zhDict[TRIGGER_RUN_KEY]).toBe('立即运行员工定时计划');
    for (const key of [TRIGGER_ENABLE_KEY, TRIGGER_DISABLE_KEY, TRIGGER_RUN_KEY]) {
      expect(enDict[key]).toBeTruthy();
      expect(enDict[key]).not.toBe(key);
    }
  });
});

describe('用户批量导入审计动作标签（user-import-v1 §2.2 B-2）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [makeLog({ id: 1, action: USER_IMPORT, resource: 'user', resourceId: 'batch' })],
        total: 1,
      });
    }) as never);
  });

  it('审计列表把 user.import 渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('批量导入用户')).toBeTruthy();
    expect(screen.queryByText(USER_IMPORT)).toBeNull();
  });

  it('user.import 词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[USER_IMPORT_KEY]).toBe('批量导入用户');
    expect(enDict[USER_IMPORT_KEY]).toBeTruthy();
    expect(enDict[USER_IMPORT_KEY]).not.toBe(USER_IMPORT_KEY);
  });
});

describe('团队记忆升格审计动作标签（team-memory-promotion-v1 §2.2 B-4）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: MEMORY_PROMOTE_REQUEST }),
          makeLog({ id: 2, action: MEMORY_PROMOTE }),
          makeLog({ id: 3, action: MEMORY_PROMOTE_REJECT }),
        ],
        total: 3,
      });
    }) as never);
  });

  it('审计列表把申请 / 批准 / 拒绝渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('申请记忆升格')).toBeTruthy();
    expect(screen.getByText('批准记忆升格')).toBeTruthy();
    expect(screen.getByText('拒绝记忆升格')).toBeTruthy();
    expect(screen.queryByText(MEMORY_PROMOTE_REQUEST)).toBeNull();
    expect(screen.queryByText(MEMORY_PROMOTE)).toBeNull();
    expect(screen.queryByText(MEMORY_PROMOTE_REJECT)).toBeNull();
  });

  it('三条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[MEMORY_PROMOTE_REQUEST_KEY]).toBe('申请记忆升格');
    expect(zhDict[MEMORY_PROMOTE_KEY]).toBe('批准记忆升格');
    expect(zhDict[MEMORY_PROMOTE_REJECT_KEY]).toBe('拒绝记忆升格');
    for (const key of [MEMORY_PROMOTE_REQUEST_KEY, MEMORY_PROMOTE_KEY, MEMORY_PROMOTE_REJECT_KEY]) {
      expect(enDict[key]).toBeTruthy();
      expect(enDict[key]).not.toBe(key);
    }
  });
});

describe('工作事实看板审计动作标签（employee-task-board-v1 §2.2 B-4）', () => {
  beforeEach(() => {
    mockedClient.get.mockReset().mockImplementation(((url: unknown) => {
      if (String(url).startsWith('/audit/actions')) {
        return Promise.resolve({ actions: [] });
      }
      return Promise.resolve({
        data: [
          makeLog({ id: 1, action: TASK_BOARD_CREATE }),
          makeLog({ id: 2, action: TASK_BOARD_UPDATE }),
        ],
        total: 2,
      });
    }) as never);
  });

  it('审计列表把新建 / 更新工作事实渲染为本地化标签，不露出原始 action code', async () => {
    renderPage();

    expect(await screen.findByText('新建工作事实')).toBeTruthy();
    expect(screen.getByText('更新工作事实')).toBeTruthy();
    expect(screen.queryByText(TASK_BOARD_CREATE)).toBeNull();
    expect(screen.queryByText(TASK_BOARD_UPDATE)).toBeNull();
  });

  it('两条词条在 zh / en 成对存在，且值不是键名本身', () => {
    const zhDict = zh as unknown as Record<string, string>;
    const enDict = en as unknown as Record<string, string>;

    expect(zhDict[TASK_BOARD_CREATE_KEY]).toBe('新建工作事实');
    expect(zhDict[TASK_BOARD_UPDATE_KEY]).toBe('更新工作事实');
    for (const key of [TASK_BOARD_CREATE_KEY, TASK_BOARD_UPDATE_KEY]) {
      expect(enDict[key]).toBeTruthy();
      expect(enDict[key]).not.toBe(key);
    }
  });
});
