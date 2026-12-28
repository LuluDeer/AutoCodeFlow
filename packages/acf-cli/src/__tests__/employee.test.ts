/**
 * CLI 员工命令组（employee-desk + agent 审批队列）路由级单测：
 * 真实 commander action × mock client，断言 method/path/params/body 与
 * 关键呈现（sessionId、下一步提示、截断/降级可见、deny --reason 显式拒绝）。
 * mock 形态对齐 commands.test.ts。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('ora', () => ({
  default: () => {
    const o: Record<string, unknown> = {
      succeed: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    o.start = vi.fn(() => o);
    return o;
  },
}));

vi.mock('cli-table3', () => ({
  default: class MockTable {
    rows: unknown[][] = [];
    constructor(public options: unknown) {}
    push(row: unknown[]) {
      this.rows.push(row);
    }
    toString() {
      return `table(${this.rows.length}):${JSON.stringify(this.rows)}`;
    }
  },
}));

vi.mock('chalk', () => ({
  default: {
    green: (s: unknown) => String(s),
    gray: (s: unknown) => String(s),
    red: (s: unknown) => String(s),
    yellow: (s: unknown) => String(s),
    cyan: (s: unknown) => String(s),
    bold: (s: unknown) => String(s),
  },
}));

vi.mock('../client.js', () => ({
  get: vi.fn(),
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  formatApiError: (e: unknown) => String(e),
  classifyApiError: () => 'unknown',
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => '',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { get, post } from '../client.js';
import { employeeCommand } from '../commands/employee.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);

async function run(args: string[]): Promise<string> {
  const { Command } = await import('commander');
  const program = new Command();
  program.addCommand(employeeCommand());
  program.exitOverride();
  const logs: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.join(' '));
  }) as never);
  try {
    await program.parseAsync(['node', 'acf', ...args], { from: 'node' });
  } finally {
    spy.mockRestore();
  }
  return logs.join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('employee 命令注册', () => {
  it('注册 8 个叶子命令', () => {
    const names = employeeCommand().commands.map((c) => c.name());
    expect(names).toEqual(['list', 'chat', 'ask', 'sessions', 'board', 'approvals', 'approve', 'deny']);
  });
});

describe('acf employee list', () => {
  it('默认打 GET /employee-desk 并分页', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [{ employeeId: 'emp-1', name: '小销', title: '销售', currentVersion: { version: 3 }, threadCount: 2 }],
      total: 1,
    });
    const out = await run(['employee', 'list']);
    expect(mockedGet).toHaveBeenCalledWith('/employee-desk', { page: 1, pageSize: 20 });
    expect(out).toContain('emp-1');
    expect(out).toContain('acf employee chat <employeeId>');
  });

  it('--directory -q 打目录端点并透传 q', async () => {
    mockedGet.mockResolvedValueOnce({ data: [], total: 0 });
    await run(['employee', 'list', '--directory', '-q', 'sales', '-p', '2', '-n', '5']);
    expect(mockedGet).toHaveBeenCalledWith('/employee-desk/directory', {
      page: 2,
      pageSize: 5,
      q: 'sales',
    });
  });

  it('-q 不配 --directory 本地用法错误（exit 2），不发请求', async () => {
    await expect(run(['employee', 'list', '-q', 'sales'])).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('--json 单行直出信封', async () => {
    mockedGet.mockResolvedValueOnce({ data: [{ employeeId: 'emp-1' }], total: 1, page: 1, pageSize: 20 });
    const out = await run(['employee', 'list', '--json']);
    expect(JSON.parse(out)).toEqual({ data: [{ employeeId: 'emp-1' }], total: 1, page: 1, pageSize: 20 });
    expect(out).not.toContain('\n');
  });
});

describe('acf employee chat', () => {
  it('POST {prompt} 开会话，打印 sessionId 与下一步', async () => {
    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-1',
      threadId: 'thr-1',
      status: 'pending',
      kind: 'employee_chat',
      employee: { id: 'emp-1', name: '小销', version: 3 },
    });
    const out = await run(['employee', 'chat', 'emp-1', 'summarize', "today's", 'orders']);
    expect(mockedPost).toHaveBeenCalledWith('/employee-desk/emp-1/sessions', {
      prompt: "summarize today's orders",
    });
    expect(out).toContain('sessionId: sess-1');
    expect(out).toContain('acf employee sessions emp-1');
    expect(out).toContain('acf employee approvals');
  });

  it('--title 进 body；--json 直出', async () => {
    mockedPost.mockResolvedValueOnce({ sessionId: 'sess-2', status: 'pending' });
    const out = await run(['employee', 'chat', 'emp-1', 'hi', '--title', 'Weekly', '--json']);
    expect(mockedPost).toHaveBeenCalledWith('/employee-desk/emp-1/sessions', {
      prompt: 'hi',
      title: 'Weekly',
    });
    expect(JSON.parse(out).sessionId).toBe('sess-2');
  });

  it('超 4000 字本地拒绝，不发请求', async () => {
    await expect(run(['employee', 'chat', 'emp-1', 'x'.repeat(4001)])).rejects.toThrow(
      /process\.exit\(2\)/,
    );
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf employee sessions / board', () => {
  it('sessions 打 GET /employee-desk/:id/sessions 并分页', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [{ sessionId: 'sess-1', status: 'waiting_input', title: '周报' }],
      total: 1,
    });
    const out = await run(['employee', 'sessions', 'emp-1', '-n', '5']);
    expect(mockedGet).toHaveBeenCalledWith('/employee-desk/emp-1/sessions', { page: 1, pageSize: 5 });
    expect(out).toContain('sess-1');
    expect(out).toContain('waiting_input');
  });

  it('board 打 GET /employee-desk/:id/task-board，--json 直出', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [{ id: 'b1', entityType: 'customer', entityId: 'C-001', state: { stage: 'won' }, version: 2 }],
      total: 1,
    });
    const out = await run(['employee', 'board', 'emp-1', '--json']);
    expect(mockedGet).toHaveBeenCalledWith('/employee-desk/emp-1/task-board', { page: 1, pageSize: 20 });
    expect(JSON.parse(out).data[0].state).toEqual({ stage: 'won' });
  });
});

describe('acf employee approvals', () => {
  it('GET /agent/approvals/pending，--limit 透传', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          approvalKey: 'apr-1',
          sessionId: 'sess-1',
          sessionTitle: '周报',
          toolName: 'update_task',
          reason: 'write',
          createdAt: '2026-12-23T00:00:00Z',
        },
      ],
      total: 1,
      sessionTotal: 1,
      returned: 1,
      truncated: false,
      degraded: false,
    });
    const out = await run(['employee', 'approvals', '--limit', '20']);
    expect(mockedGet).toHaveBeenCalledWith('/agent/approvals/pending', { limit: 20 });
    expect(out).toContain('apr-1');
    expect(out).toContain('acf employee approve <sessionId> <approvalKey>');
  });

  it('truncated/degraded/total=null 必须可见，不渲染成「就这些/0」', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [],
      total: null,
      returned: 0,
      truncated: true,
      degraded: true,
    });
    const out = await run(['employee', 'approvals']);
    expect(mockedGet).toHaveBeenCalledWith('/agent/approvals/pending', {});
    expect(out).toContain('Total pending: unknown');
    expect(out).toContain('Truncated');
    expect(out).toContain('Degraded');
  });
});

describe('acf employee approve / deny', () => {
  it('approve --scope once 发 {scope:once} 到 grant 端点', async () => {
    mockedPost.mockResolvedValueOnce({ ok: true, approval: { status: 'granted' }, resumed: true });
    const out = await run(['employee', 'approve', 'sess-1', 'apr-1', '--scope', 'once']);
    expect(mockedPost).toHaveBeenCalledWith('/agent/sessions/sess-1/approvals/apr-1/grant', {
      scope: 'once',
    });
    expect(out).toContain('Approval granted');
    expect(out).toContain('resumed: yes');
  });

  it('approve 无 --scope 不发 body（服务端默认 session）', async () => {
    mockedPost.mockResolvedValueOnce({ ok: true, approval: { status: 'granted' }, resumed: false, resumeReason: 'other pending' });
    const out = await run(['employee', 'approve', 'sess-1', 'apr-1']);
    expect(mockedPost).toHaveBeenCalledWith(
      '/agent/sessions/sess-1/approvals/apr-1/grant',
      undefined,
    );
    expect(out).toContain('Not resumed: other pending');
  });

  it('approve 非法 --scope 本地拒绝', async () => {
    await expect(run(['employee', 'approve', 'sess-1', 'apr-1', '--scope', 'forever'])).rejects.toThrow(
      /process\.exit\(2\)/,
    );
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('deny 无 body 打 deny 端点', async () => {
    mockedPost.mockResolvedValueOnce({ ok: true, approval: { status: 'denied' }, resumed: false });
    const out = await run(['employee', 'deny', 'sess-1', 'apr-1']);
    expect(mockedPost).toHaveBeenCalledWith('/agent/sessions/sess-1/approvals/apr-1/deny');
    expect(out).toContain('Approval denied');
  });

  it('deny --reason 显式用法错误（后端 DTO 无此字段），不发请求、不静默吞', async () => {
    await expect(
      run(['employee', 'deny', 'sess-1', 'apr-1', '--reason', 'wrong params']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});
