/**
 * `acf task executions --show-broadcast`（correctness #3 的 CLI 呈现面）。
 *
 * 事实前提（写在这里便于复核，不是本文件的假设）：
 * - `TaskExecution.broadcastTargetIds` 存在（迁移 1790000000202），**详情**端点
 *   `GET /tasks/:id/executions/:execId` 返回它；
 * - **列表**端点 `GET /tasks/:id/executions` 按 `EXECUTION_LIST_EXCLUDED_COLUMNS`
 *   排除它（单行最多 1000 个 uuid ≈ 37 KB，一页 100 行 ≈ 3.7 MB）；
 * - `isBroadcast`（同一批写的快照列）**不在**排除表里 ⇒ 列表里有它，可用作
 *   「这一行要不要补详情」的廉价判据。
 *
 * 本文件钉住的口径：
 * 1. 默认（无开关）：**只有 1 次列表请求**，表格列集合与引入本功能前逐字相同；
 * 2. `--show-broadcast`：只对 `isBroadcast === true` 的行逐条取详情，请求数 =
 *    本页**广播行数**（不是本页行数），行内显示 `broadcast:N`；
 * 3. 广播行但 `broadcastTargetIds` 为 NULL/空 ⇒ `broadcast:0`（**有效信息**：
 *    「广播了但没人接」，不是缺失）；非广播行 ⇒ `-`，且不发详情请求；
 * 4. `--json` 契约不变：单行紧凑 `{ list, total }`，**即使带开关也不多发请求**。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('ora', () => {
  // 记录实例：失败路径的断言要看 `spinner.fail(scope)`（`emitError` 有 spinner
  // 时走它，而不是 `console.error`）——这是「错误出口统一」的既有契约。
  const instances: Array<{ fail: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const make = () => {
    const o: Record<string, unknown> = {
      succeed: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    o.start = vi.fn(() => o);
    instances.push(o as never);
    return o;
  };
  (make as unknown as { instances: typeof instances }).instances = instances;
  return { default: make };
});

/**
 * 表格替身：既保留 `options`（head / colWidths / style），也保留 rows。
 * `commands.test.ts` 的替身只吐 `table(N)` 字符串，看不到单元格内容——本文件要
 * 断言的正是单元格（`broadcast:3` / `-`）与列定义（宽度、相对位置）。
 */
vi.mock('cli-table3', () => {
  class MockTable {
    static instances: MockTable[] = [];
    rows: unknown[][] = [];
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      MockTable.instances.push(this);
    }
    push(row: unknown[]) {
      this.rows.push(row);
    }
    toString() {
      return `table(${this.rows.length})`;
    }
  }
  return { default: MockTable };
});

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

import { get } from '../client.js';
import { tasksCommand } from '../commands/tasks.js';
import { broadcastLabel } from '../ui.js';
import Table from 'cli-table3';

const mockedGet = vi.mocked(get);
/** 被 mocked 的表格类（取实例看 head / colWidths / rows）。 */
const MockTable = Table as unknown as {
  instances: Array<{ rows: unknown[][]; options: Record<string, unknown> }>;
};

async function run(args: string): Promise<void> {
  const { Command } = await import('commander');
  const program = new Command();
  program.addCommand(tasksCommand() as never);
  program.exitOverride();
  await program.parseAsync(['node', 'acf', ...args.split(' ').filter(Boolean)], {
    from: 'node',
  });
}

/** stdout 捕获（表格 `toString()` 的结果在这里）。 */
function captureLog(): { logs: string[]; restore(): void } {
  const logs: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.map((x) => String(x)).join(' '));
  }) as never);
  return { logs, restore: () => spy.mockRestore() };
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 'exec-0000001',
  taskId: 't1',
  status: 'running',
  createdAt: '2026-12-02T00:00:00.000Z',
  ...over,
});

/** 最后一页表格（每个用例只会 new 一次 Table）。 */
function lastTable() {
  const t = MockTable.instances.at(-1);
  if (!t) throw new Error('no table rendered');
  return t;
}

beforeEach(() => {
  vi.clearAllMocks();
  MockTable.instances.length = 0;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

describe('acf task executions — 默认路径（零额外请求、表格逐字符不变）', () => {
  it('只发 1 次列表请求，且不渲染 Broadcast 列', async () => {
    mockedGet.mockResolvedValueOnce({
      list: [row({ id: 'e1', isBroadcast: true }), row({ id: 'e2' })],
      total: 2,
    });
    const { restore } = captureLog();
    try {
      await run('task executions t1');
    } finally {
      restore();
    }

    // ① 请求数：列表 1 次，没有任何详情请求（默认零成本是本次选型的核心理由）。
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/executions', { pageSize: 10, page: 1 });

    // ② 列集合与宽度：与引入本功能前逐字相同（6 列）。
    const table = lastTable();
    expect(table.options['head']).toEqual([
      'Exec ID',
      'Status',
      'Duration',
      'Exit',
      'Reason',
      'Started',
    ]);
    expect(table.options['colWidths']).toEqual([14, 12, 12, 6, 30, 25]);
    for (const r of table.rows) expect(r).toHaveLength(6);
  });

  it('即使列表里带 isBroadcast=true 也不取详情（成本只在显式开关下发生）', async () => {
    mockedGet.mockResolvedValueOnce({ list: [row({ id: 'e1', isBroadcast: true })], total: 1 });
    const { restore } = captureLog();
    try {
      await run('task executions t1');
    } finally {
      restore();
    }
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });
});

// R-AUDIT-CLI：--limit 此前是裸字符串（`abc`/`1.5` 会一路发到服务端才 400），
// 与同文件 task logs 的 intOption 纪律不一致。修复后解析层即报用法错误 2。
describe('acf task executions --limit 边界（R-AUDIT-CLI）', () => {
  it.each(['0', 'abc', '1.5'])('--limit %s → 用法错误码 2，请求不发出', async (bad) => {
    const { program, parseErrorExitCode } = await import('../index.js');
    const err = await program
      .parseAsync(['node', 'acf', 'task', 'executions', 't1', '--limit', bad], { from: 'node' })
      .then(() => null)
      .catch((e: unknown) => e);
    expect(parseErrorExitCode(err)).toBe(2);
    expect(mockedGet).not.toHaveBeenCalled();
  });
});

describe('acf task executions --show-broadcast（按广播行数补详情）', () => {
  it('只为 isBroadcast=true 的行取详情，请求数 = 广播行数，显示 broadcast:N', async () => {
    mockedGet
      .mockResolvedValueOnce({
        list: [
          // 列表投影里没有 broadcastTargetIds，只有 isBroadcast（廉价判据）。
          row({ id: 'e-bc-1', status: 'running', isBroadcast: true }),
          row({ id: 'e-single', status: 'success', isBroadcast: false }),
          row({ id: 'e-legacy', status: 'running' }), // 存量行：isBroadcast 为 NULL
          row({ id: 'e-bc-2', status: 'failed', isBroadcast: true }),
        ],
        total: 4,
      })
      // 仅两条广播行的详情
      .mockResolvedValueOnce({ id: 'e-bc-1', isBroadcast: true, broadcastTargetIds: ['x', 'y', 'z'] })
      .mockResolvedValueOnce({ id: 'e-bc-2', isBroadcast: true, broadcastTargetIds: ['x'] });

    const { restore } = captureLog();
    try {
      await run('task executions t1 --show-broadcast');
    } finally {
      restore();
    }

    // ① 1 次列表 + 2 次详情（4 行里只有 2 行是广播）——N+1 收窄的证据。
    expect(mockedGet).toHaveBeenCalledTimes(3);
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/executions', { pageSize: 10, page: 1 });
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/executions/e-bc-1');
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/executions/e-bc-2');
    // 非广播行 / 存量 NULL 行既不发详情，也不出现在详情调用里。
    expect(mockedGet).not.toHaveBeenCalledWith('/tasks/t1/executions/e-single');
    expect(mockedGet).not.toHaveBeenCalledWith('/tasks/t1/executions/e-legacy');

    // ② 显示：广播行 broadcast:N；非广播行 '-'。
    const table = lastTable();
    expect(table.options['head']).toEqual([
      'Exec ID',
      'Status',
      'Duration',
      'Exit',
      'Reason',
      'Broadcast',
      'Started',
    ]);
    // 列宽与表头一一对应（7 列），Broadcast 插在 Started 之前。
    expect(table.options['colWidths']).toEqual([14, 12, 12, 6, 30, 16, 25]);
    expect(table.rows.map((r) => r[5])).toEqual(['broadcast:3', '-', '-', 'broadcast:1']);
    // 末列仍是 Started（时间不被广播列挤走）。
    for (const r of table.rows) expect(typeof r[6]).toBe('string');
  });

  it('广播行但 broadcastTargetIds 为 NULL/空 ⇒ broadcast:0（不是缺失、也不静默）', async () => {
    mockedGet
      .mockResolvedValueOnce({
        list: [
          row({ id: 'e-null', isBroadcast: true }),
          row({ id: 'e-empty', isBroadcast: true }),
        ],
        total: 2,
      })
      .mockResolvedValueOnce({ id: 'e-null', isBroadcast: true, broadcastTargetIds: null })
      .mockResolvedValueOnce({ id: 'e-empty', isBroadcast: true, broadcastTargetIds: [] });

    const { restore } = captureLog();
    try {
      await run('task executions t1 --show-broadcast');
    } finally {
      restore();
    }

    expect(mockedGet).toHaveBeenCalledTimes(3);
    expect(lastTable().rows.map((r) => r[5])).toEqual(['broadcast:0', 'broadcast:0']);
  });

  it('Broadcast 列宽容纳最长标签 broadcast:1000（含 cli-table3 左右 padding 各 1）', async () => {
    // 宽度漂移的回归护栏：cli-table3 的 colWidths **含** padding（左右各 1），
    // 所以内容可用宽 = colWidths - 2。取 15 时实测渲染成 `broadcast:10…`（真库
    // 验证，不是揣测），本用例把「最坏长度必须放得下」变成断言。
    const thousand = Array.from({ length: 1000 }, (_, i) => `id-${i}`);
    mockedGet
      .mockResolvedValueOnce({ list: [row({ id: 'e-max', isBroadcast: true })], total: 1 })
      .mockResolvedValueOnce({ id: 'e-max', isBroadcast: true, broadcastTargetIds: thousand });

    const { restore } = captureLog();
    try {
      await run('task executions t1 --show-broadcast');
    } finally {
      restore();
    }

    const table = lastTable();
    const label = String(table.rows[0]![5]);
    expect(label).toBe('broadcast:1000');
    const colWidth = (table.options['colWidths'] as number[])[5]!;
    expect(label.length + 2).toBeLessThanOrEqual(colWidth);
  });

  it('详情请求失败走统一错误出口（不打印半张表）', async () => {
    mockedGet
      .mockResolvedValueOnce({ list: [row({ id: 'e-bc', isBroadcast: true })], total: 1 })
      .mockRejectedValueOnce(new Error('boom'));
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
      logs.push(a.map((x) => String(x)).join(' '));
    }) as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(run('task executions t1 --show-broadcast')).rejects.toThrow(
        /process\.exit\(1\)/,
      );
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
    // 表格没有落地：失败不会先打一张「广播列全是 -」的假表。
    expect(logs.join('\n')).not.toContain('table(');
    // 失败走 spinner.fail(scope)（emitError 的既有出口），不是裸 console.error。
    const oraMod = (await import('ora')).default as unknown as {
      instances: Array<{ fail: ReturnType<typeof vi.fn> }>;
    };
    expect(oraMod.instances.at(-1)!.fail).toHaveBeenCalledWith('Failed');
    expect(errSpy).not.toHaveBeenCalled();
  });
});

describe('acf task executions --json（契约不变）', () => {
  it('--json 原样透出 { list, total }，即使带 --show-broadcast 也不多发请求', async () => {
    const payload = {
      list: [row({ id: 'e-bc', isBroadcast: true })],
      total: 1,
    };
    mockedGet.mockResolvedValueOnce(payload);
    const out: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
      out.push(a.map((x) => String(x)).join(' '));
    }) as never);
    try {
      await run('task executions t1 --json --show-broadcast');
    } finally {
      spy.mockRestore();
    }

    // 一次请求、单行 JSON、无表格 —— 机读面不被「人读开关」污染。
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(JSON.stringify(payload));
    expect(MockTable.instances).toHaveLength(0);
  });
});

describe('ui.broadcastLabel（纯函数，呈现口径的唯一事实源）', () => {
  it('0 是有效信息：广播了但没有目标集合', () => {
    expect(broadcastLabel(0)).toBe('broadcast:0');
  });

  it('正整数 ⇒ broadcast:N（含服务端封顶 1000 的宽度极端值）', () => {
    expect(broadcastLabel(3)).toBe('broadcast:3');
    expect(broadcastLabel(1000)).toBe('broadcast:1000');
  });

  it('null/undefined/非法数 ⇒ "-"（「不知道」不冒充 broadcast:0）', () => {
    expect(broadcastLabel(null)).toBe('-');
    expect(broadcastLabel(undefined)).toBe('-');
    expect(broadcastLabel(Number.NaN)).toBe('-');
    expect(broadcastLabel(-1)).toBe('-');
    expect(broadcastLabel(Number.POSITIVE_INFINITY)).toBe('-');
  });
});
