/**
 * Route-level tests for the CLI commands: run the real commander actions
 * against a mocked client and assert method / path / params / body for every
 * new P1 command, plus response parsing (field names, envelope handling).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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

vi.mock('cli-table3', () => {
  return {
    default: class MockTable {
      rows: unknown[][] = [];
      constructor(public options: unknown) {}
      push(row: unknown[]) {
        this.rows.push(row);
      }
      toString() {
        return `table(${this.rows.length})`;
      }
    },
  };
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
  // ui.emitError 依赖 client 层的错误分类映射退出码；本文件只关心未知类（→1）。
  classifyApiError: () => 'unknown',
  // NETOPT-6④：analyze/suggest 命令透传给 post 的 per-call 预算常量
  ANALYZE_TIMEOUT_MS: 120_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => '',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  // BUG-13: login 现在同时落库 refreshToken
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { get, post, put, patch, del } from '../client.js';
import { appsCommand } from '../commands/apps.js';
import { tasksCommand } from '../commands/tasks.js';
import { executorsCommand } from '../commands/executors.js';
import { deployCommand } from '../commands/deploy.js';
import { auditCommand } from '../commands/audit.js';
import { loginCommand } from '../commands/login.js';
import { sopCommand } from '../commands/sop.js';
import { agentCommand } from '../commands/agent.js';
import { mutexCommand } from '../commands/mutex.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);
const mockedPut = vi.mocked(put);
const mockedPatch = vi.mocked(patch);
const mockedDel = vi.mocked(del);

async function run(cmd: { parseAsync?: unknown }, args: string): Promise<void> {
  // Each command file exports a root Command; wire a fake top-level program
  // so global option hooks do not interfere.
  const { Command } = await import('commander');
  const program = new Command();
  program.addCommand(cmd as never);
  program.exitOverride();
  await program.parseAsync(['node', 'acf', ...args.split(' ').filter(Boolean)], { from: 'node' });
}

/** 文件级 stdout 捕获（describe 局部的 captureStdout 只在第四轮审计块内可见）。 */
function captureLog(): { logs: string[]; spy: ReturnType<typeof vi.spyOn> } {
  const logs: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    logs.push(a.join(' '));
  }) as never);
  return { logs, spy };
}

/**
 * 文件级 stdout 捕获（返回值形态）。promoted from the `--json 补面` describe：
 * mutex 块也要用同一口径，describe 局部函数跨块不可见。
 */
async function jsonOut(runFn: () => Promise<void>): Promise<string> {
  const out: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation(((...a: unknown[]) => {
    out.push(a.map((x) => String(x)).join(' '));
  }) as never);
  try {
    await runFn();
  } finally {
    spy.mockRestore();
  }
  return out.join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

// ---------------------------------------------------------------------------
// app create / update / delete
// ---------------------------------------------------------------------------
describe('acf app create', () => {
  it('POSTs the JSON payload to /applications', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'a1', name: 'demo', version: '1.0.0', status: 'active' });
    await run(appsCommand(), 'app create --json {"name":"demo","version":"1.0.0","runtime":"node"}');
    expect(mockedPost).toHaveBeenCalledWith('/applications', {
      name: 'demo',
      version: '1.0.0',
      runtime: 'node',
    });
  });

  it('does not use PUT', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'a1', name: 'x', status: 'active' });
    await run(appsCommand(), 'app create --json {"name":"x","version":"1","runtime":"node"}');
    expect(mockedPut).not.toHaveBeenCalled();
  });
});

describe('acf app update', () => {
  it('PUTs the patch (without name) to /applications/:id', async () => {
    mockedPut.mockResolvedValueOnce({ id: 'a1', name: 'demo', version: '2.0.0', status: 'active' });
    await run(appsCommand(), 'app update a1 --json {"version":"2.0.0","description":"d"}');
    expect(mockedPut).toHaveBeenCalledWith('/applications/a1', {
      version: '2.0.0',
      description: 'd',
    });
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('rejects a payload containing name before hitting the API (UpdateApplicationDto has no name)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // 本地 payload 语义错误 = UsageError → 用法错误退出码 2（与服务端拒绝 1 区分）
    await expect(
      run(appsCommand(), 'app update a1 --json {"name":"new-name","version":"2"}'),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPut).not.toHaveBeenCalled();
    // The failure message must explain the renaming limitation, not a raw 400.
    const output = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(output).toContain('does not support renaming');
    errSpy.mockRestore();
  });
});

describe('acf app delete', () => {
  it('DELETEs /applications/:id with --yes', async () => {
    mockedDel.mockResolvedValueOnce(undefined);
    await run(appsCommand(), 'app delete a1 --yes');
    expect(mockedDel).toHaveBeenCalledWith('/applications/a1');
  });
});

describe('acf app versions (P3 contract fix)', () => {
  it('GETs /applications/:id/versions and does not crash on the real { commit, deployedAt } field names', async () => {
    // Real backend shape: commit (not gitCommit), deployedAt (not createdAt in legacy fallback)
    mockedGet.mockResolvedValueOnce([
      { id: 'v1', version: '1.0.0', commit: 'abcdef123456', deployedAt: '2026-01-01T00:00:00Z', status: 'success' },
    ]);
    await run(appsCommand(), 'app versions a1');
    expect(mockedGet).toHaveBeenCalledWith('/applications/a1/versions');
  });

  it('accepts legacy fallback rows that only carry createdAt', async () => {
    mockedGet.mockResolvedValueOnce([
      { id: 'v2', version: '0.9.0', commit: null, createdAt: '2025-12-01T00:00:00Z' },
    ]);
    await run(appsCommand(), 'app versions a1');
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });
});

// 2026-10-07 对齐 task create 的载荷旗标改名：--body 为主，--json <body> 过渡期
// 别名（打弃用警告）。既有 --json 调用逐字节不变（本文件上方两条 create 用例）。
describe('acf app create --body（载荷旗标改名）', () => {
  it('--body 为主旗标：POST /applications 且不打弃用警告', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'a1', name: 'demo', version: '1.0.0', status: 'active' });
    const stderr: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      stderr.push(String(s));
      return true;
    }) as never);
    try {
      await run(appsCommand(), 'app create --body {"name":"demo","version":"1.0.0","runtime":"node"}');
    } finally {
      errSpy.mockRestore();
    }
    expect(mockedPost).toHaveBeenCalledWith('/applications', {
      name: 'demo',
      version: '1.0.0',
      runtime: 'node',
    });
    expect(stderr.join('')).not.toContain('deprecated');
  });

  it('--json <body> 过渡别名仍可用，但向 stderr 打弃用警告', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'a1', name: 'x', status: 'active' });
    const stderr: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      stderr.push(String(s));
      return true;
    }) as never);
    try {
      await run(appsCommand(), 'app create --json {"name":"x","version":"1","runtime":"node"}');
    } finally {
      errSpy.mockRestore();
    }
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(stderr.join('')).toContain('--json <body> is deprecated');
    expect(stderr.join('')).toContain('--body <json>');
  });

  it('--body 与 --json 同给 → 用法错误（码 2），请求不发出', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        run(appsCommand(), 'app create --body {"a":1} --json {"b":2}'),
      ).rejects.toThrow(/process\.exit\(2\)/);
    } finally {
      errSpy.mockRestore();
    }
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('两旗标皆缺且无 --file → 用法错误（码 2），请求不发出', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(run(appsCommand(), 'app create')).rejects.toThrow(/process\.exit\(2\)/);
    } finally {
      errSpy.mockRestore();
    }
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf app releases (DEP-01 modern read surface)', () => {
  it('GETs /applications/:id/releases with page/pageSize, renders the table', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [
        {
          id: 'v1', version: '1.2.0', deployedAt: '2026-01-01T00:00:00Z',
          deploymentStatus: 'running', deploymentCount: 2, executorAddress: 'node-1:8002',
          runMode: 'scheduled', triggerType: 'manual', status: 'released', createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    const { logs, spy } = captureLog();
    try {
      await run(appsCommand(), 'app releases a1');
    } finally {
      spy.mockRestore();
    }
    expect(mockedGet).toHaveBeenCalledWith('/applications/a1/releases', { page: '1', pageSize: '50' });
    // cli-table3 mock 的 toString 只回 table(N)，行内容不可见——表格形态断言即可
    expect(logs.join('\n')).toContain('table(1)');
  });

  it('--json 直出信封（单行紧凑）；-n 透传 pageSize', async () => {
    const data = { data: [], total: 0, page: 1, pageSize: 200 };
    mockedGet.mockResolvedValueOnce(data);
    const { logs, spy } = captureLog();
    try {
      await run(appsCommand(), 'app releases a1 -n 200 --json');
    } finally {
      spy.mockRestore();
    }
    expect(mockedGet).toHaveBeenCalledWith('/applications/a1/releases', { page: '1', pageSize: '200' });
    const line = logs.find((l) => l.startsWith('{'));
    expect(JSON.parse(line as string)).toEqual(data);
  });

  // 0a278da6 后端在信封里加了 truncated / retainedButTruncated 两字段，CLI
  // 表格形态此前静默忽略——表格用户看不到「被截」事实（把看到的当全量）。
  it('truncated=true 时表格后打黄色截断 warn + 列出仍有设备保留的版本号（≤10 全列，>10 折叠计数）', async () => {
    const versions = Array.from({ length: 12 }, (_, i) => `1.0.${i}`);
    mockedGet.mockResolvedValueOnce({
      data: [
        {
          id: 'v1', version: '1.2.0', deployedAt: '2026-01-01T00:00:00Z',
          deploymentStatus: 'running', deploymentCount: 2, executorAddress: 'node-1:8002',
          runMode: 'scheduled', triggerType: 'manual', status: 'released', createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 5001,
      page: 1,
      pageSize: 50,
      truncated: true,
      retainedButTruncated: versions,
    });
    const { logs, spy } = captureLog();
    try {
      await run(appsCommand(), 'app releases a1');
    } finally {
      spy.mockRestore();
    }
    const out = logs.join('\n');
    // 截断事实必须可见：warn 行 + 「仅显示前 1 条」计数（= 本页 data 行数）
    expect(out).toContain('⚠ 版本行数超上限被截断');
    expect(out).toContain('仅显示前 1 条');
    // retainedButTruncated：前 10 个版本号列出（与前端 RETAINED_BUT_TRUNCATED_MAX_TAGS 同口径），
    // 第 11/12 个折叠为「还有 2 个版本」计数
    expect(out).toContain('被截断但仍有设备保留的版本: 1.0.0, 1.0.1, 1.0.2, 1.0.3, 1.0.4, 1.0.5, 1.0.6, 1.0.7, 1.0.8, 1.0.9');
    expect(out).toContain('（还有 2 个版本）');
    expect(out).not.toContain('1.0.10');
    expect(out).not.toContain('1.0.11');
  });

  it('truncated=false（或缺省）不打截断 warn；retainedButTruncated 非空也只在 truncated 时展示', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [
        {
          id: 'v1', version: '1.2.0', deployedAt: '2026-01-01T00:00:00Z',
          deploymentStatus: 'running', deploymentCount: 1, executorAddress: 'node-1:8002',
          runMode: 'scheduled', triggerType: 'manual', status: 'released', createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
      truncated: false,
      retainedButTruncated: [],
    });
    const { logs, spy } = captureLog();
    try {
      await run(appsCommand(), 'app releases a1');
    } finally {
      spy.mockRestore();
    }
    const out = logs.join('\n');
    expect(out).not.toContain('被截断');
    expect(out).toContain('table(1)');
  });

  it('--json 透传 truncated / retainedButTruncated 原始字段（信封原样直出，零本地变换）', async () => {
    const data = {
      data: [],
      total: 5001,
      page: 1,
      pageSize: 50,
      truncated: true,
      retainedButTruncated: ['0.9.0', '0.9.1'],
    };
    mockedGet.mockResolvedValueOnce(data);
    const { logs, spy } = captureLog();
    try {
      await run(appsCommand(), 'app releases a1 --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(line, '--json 输出必须是单行 JSON 信封').toBeTruthy();
    // 逐字节透传：两字段原样在信封里，CI 可直接 jq .truncated 判断
    expect(JSON.parse(line as string)).toEqual(data);
    expect(JSON.parse(line as string).truncated).toBe(true);
    expect(JSON.parse(line as string).retainedButTruncated).toEqual(['0.9.0', '0.9.1']);
  });
});

describe('acf app deployments (P2 contract fix)', () => {
  it('reads the { data, total } shape returned by app-deployment.service.findAll', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [{ id: 'd1', applicationId: 'a1', executorId: 'e1', status: 'RUNNING', runMode: 'daemon' }],
      total: 1,
    });
    await run(appsCommand(), 'app deployments');
    expect(mockedGet).toHaveBeenCalledWith('/app-deployments', {
      page: '1',
      pageSize: '20',
    });
  });

  it('passes applicationId when an app filter is given', async () => {
    mockedGet.mockResolvedValueOnce({ data: [], total: 0 });
    await run(appsCommand(), 'app deployments a1');
    expect(mockedGet).toHaveBeenCalledWith('/app-deployments', {
      applicationId: 'a1',
      page: '1',
      pageSize: '20',
    });
  });
});

// ---------------------------------------------------------------------------
// task versions / rollback / compare
// ---------------------------------------------------------------------------
describe('acf task versions', () => {
  it('GETs /tasks/:id/versions', async () => {
    mockedGet.mockResolvedValueOnce([
      { id: 'v1', version: '3', gitCommit: 'abcd', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    await run(tasksCommand(), 'task versions t1');
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/versions');
  });
});

describe('acf task rollback', () => {
  it('POSTs to /tasks/:id/versions/:versionId/rollback', async () => {
    mockedPost.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'active' });
    await run(tasksCommand(), 'task rollback t1 --version v9');
    expect(mockedPost).toHaveBeenCalledWith('/tasks/t1/versions/v9/rollback');
  });
});

describe('acf task compare', () => {
  it('GETs /tasks/:id/versions/:v1/compare/:v2', async () => {
    mockedGet.mockResolvedValueOnce({ cronExpression: { old: '* * * * *', new: '0 0 * * *' } });
    await run(tasksCommand(), 'task compare t1 v1 v2');
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/versions/v1/compare/v2');
  });

  it('handles an empty diff (identical versions)', async () => {
    mockedGet.mockResolvedValueOnce({});
    await run(tasksCommand(), 'task compare t1 v1 v1');
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/versions/v1/compare/v1');
  });
});

describe('acf task list (P2 contract fix)', () => {
  it('sends the keyword as the `name` query param (ListTasksQueryDto has no keyword)', async () => {
    mockedGet.mockResolvedValueOnce({ list: [], total: 0, page: 1, pageSize: 20 });
    await run(tasksCommand(), 'task list -k foo');
    expect(mockedGet).toHaveBeenCalledWith('/tasks', {
      page: '1',
      pageSize: '20',
      status: undefined,
      name: 'foo',
    });
  });

  it('--search 走 q 参数（name OR description——控制台搜索框同款，2026-10 服务端新增）', async () => {
    mockedGet.mockResolvedValueOnce({ list: [], total: 0, page: 1, pageSize: 20 });
    await run(tasksCommand(), 'task list --search nightly');
    expect(mockedGet).toHaveBeenCalledWith('/tasks', {
      page: '1',
      pageSize: '20',
      status: undefined,
      name: undefined,
      q: 'nightly',
    });
  });

  it('-k 与 --search 可同给（服务端按 AND 取交集）', async () => {
    mockedGet.mockResolvedValueOnce({ list: [], total: 0, page: 1, pageSize: 20 });
    await run(tasksCommand(), 'task list -k foo --search bar');
    expect(mockedGet).toHaveBeenCalledWith('/tasks', {
      page: '1',
      pageSize: '20',
      status: undefined,
      name: 'foo',
      q: 'bar',
    });
  });
});

// ---------------------------------------------------------------------------
// NETOPT-6④：analyze/suggest 类子命令带 120s per-call 预算（服务端同步 AI
// 预算 60s×2，实例默认 30s 结构性小于它）。
// ---------------------------------------------------------------------------
describe('analyze/suggest subcommands per-call budget (NETOPT-6④)', () => {
  it('acf task analyze posts with the 120s budget', async () => {
    mockedPost.mockResolvedValueOnce({ aiAnalysis: 'root cause: x' });
    await run(tasksCommand(), 'task analyze t1 e1');
    expect(mockedPost).toHaveBeenCalledWith(
      '/tasks/t1/executions/e1/analyze',
      undefined,
      120_000,
    );
  });

  it('acf task suggest-schedule posts with the 120s budget', async () => {
    mockedPost.mockResolvedValueOnce({
      suggestedCron: '0 2 * * *',
      currentCron: null,
      reasoning: 'r',
    });
    await run(tasksCommand(), 'task suggest-schedule t1');
    expect(mockedPost).toHaveBeenCalledWith(
      '/tasks/t1/suggest-schedule',
      undefined,
      120_000,
    );
  });

  it('acf app analyze posts with the 120s budget', async () => {
    mockedPost.mockResolvedValueOnce({
      appId: 'a1',
      appName: 'demo',
      analysis: 'healthy',
      stats: { totalTasks: 0, avgSuccessRate: 100, avgDuration: 0, criticalTasks: [] },
    });
    await run(appsCommand(), 'app analyze a1');
    expect(mockedPost).toHaveBeenCalledWith(
      '/applications/a1/analyze',
      undefined,
      120_000,
    );
  });
});

// ---------------------------------------------------------------------------
// task create/update --executor (R7 N20: CLI pinning capability)
// ---------------------------------------------------------------------------
describe('acf task create --executor (N20)', () => {
  it('maps --executor to body.executorId', async () => {
    mockedPost.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'paused' });
    await run(
      tasksCommand(),
      'task create --body {"name":"demo","triggerType":"api"} --executor 550e8400-e29b-41d4-a716-446655440000',
    );
    expect(mockedPost).toHaveBeenCalledWith('/tasks', {
      name: 'demo',
      triggerType: 'api',
      executorId: '550e8400-e29b-41d4-a716-446655440000',
    });
  });

  it('leaves the body untouched when --executor is absent', async () => {
    mockedPost.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'paused' });
    await run(tasksCommand(), 'task create --body {"name":"demo","triggerType":"api"}');
    const body = mockedPost.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('executorId');
  });
});

describe('task create/update 载荷旗标 --body 更名（2026-10-07 deprecation）', () => {
  // 警告/错误走 process.stderr.write（ui.ts 口径），直接 spy stderr。
  // afterEach 恢复，防止 spy 泄漏污染同文件后续测试的 stderr 断言。
  function captureStderrWrite(): string[] {
    const logs: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      logs.push(String(chunk));
      return true;
    }) as never);
    return logs;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('--body 正常发载荷且无 deprecation 警告', async () => {
    const err = captureStderrWrite();
    mockedPost.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'paused' });
    await run(tasksCommand(), 'task create --body {"name":"demo","triggerType":"api"}');
    expect(mockedPost).toHaveBeenCalledWith('/tasks', { name: 'demo', triggerType: 'api' });
    expect(err.join('')).not.toContain('deprecated');
  });

  it('--json 旧名仍可用（过渡期），stderr 打 deprecation 警告并指向 --body', async () => {
    const err = captureStderrWrite();
    mockedPost.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'paused' });
    await run(tasksCommand(), 'task create --json {"name":"demo","triggerType":"api"}');
    expect(mockedPost).toHaveBeenCalledWith('/tasks', { name: 'demo', triggerType: 'api' });
    expect(err.join('')).toContain('--body');
    expect(err.join('')).toContain('deprecated');
  });

  it('--body 与 --json 同时给出 → 用法错误（码 2），请求不发出', async () => {
    // emitUsageError 走 console.error（ui.ts 口径）；deprecation 警告走 stderr.write
    const err = captureStderrWrite();
    const conErr: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(((...a: unknown[]) => {
      conErr.push(a.map((x) => String(x)).join(' '));
    }) as never);
    await expect(
      run(tasksCommand(), 'task create --body {"name":"a"} --json {"name":"b"}'),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(conErr.join('\n')).toContain('mutually exclusive');
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf task update --executor (N20)', () => {
  it('maps --executor to the PATCH body.executorId', async () => {
    mockedPatch.mockResolvedValueOnce({ id: 't1', name: 'demo', status: 'active' });
    await run(
      tasksCommand(),
      'task update t1 --body {"description":"d"} --executor 550e8400-e29b-41d4-a716-446655440000',
    );
    expect(mockedPatch).toHaveBeenCalledWith('/tasks/t1', {
      description: 'd',
      executorId: '550e8400-e29b-41d4-a716-446655440000',
    });
  });
});

// ---------------------------------------------------------------------------
// task executions / trigger --wait (N10)
// ---------------------------------------------------------------------------
describe('acf task executions (N10)', () => {
  it('只发送 PaginationDto 白名单参数（pageSize/page），不再发送后端不识别的 limit', async () => {
    mockedGet.mockResolvedValueOnce({ list: [], total: 0 });
    await run(tasksCommand(), 'task executions t1');
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1/executions', {
      pageSize: 10,
      page: 1,
    });
    const params = mockedGet.mock.calls.at(-1)![1] as Record<string, unknown>;
    expect(params).not.toHaveProperty('limit');
  });
});

describe('acf task trigger --params（本轮补齐：TriggerTaskDto 收 params，此前 CLI 永远发空 body）', () => {
  it('--params <json> → body={params}（按 run 覆盖任务默认参数）', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x1', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    const { spy } = captureLog();
    try {
      await run(tasksCommand(), 'task trigger t1 --params {"REPLACE_EXISTING":true,"retries":3}');
    } finally {
      spy.mockRestore();
    }
    expect(mockedPost).toHaveBeenCalledWith('/tasks/t1/trigger', {
      params: { REPLACE_EXISTING: true, retries: 3 },
    });
  });

  it('缺省不发 body（回归：既有语义逐字节保持——服务端用任务默认 params）', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x2', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    const { spy } = captureLog();
    try {
      await run(tasksCommand(), 'task trigger t1');
    } finally {
      spy.mockRestore();
    }
    expect(mockedPost).toHaveBeenCalledWith('/tasks/t1/trigger');
  });

  it('坏 --params JSON → 用法错误（码 2），请求不发出', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        run(tasksCommand(), 'task trigger t1 --params {not-json'),
      ).rejects.toThrow(/process\.exit\(2\)/);
    } finally {
      errSpy.mockRestore();
    }
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('非 --wait 模式提示 --wait（可发现性：CI 拿退出码的正确姿势）', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x3', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    const { spy } = captureLog();
    const stderr: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((s: unknown) => {
      stderr.push(String(s));
      return true;
    }) as never);
    try {
      await run(tasksCommand(), 'task trigger t1');
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
    expect(stderr.join('')).toContain('--wait');
  });
});

describe('acf task trigger --wait (N10)', () => {
  // 轮询用真实定时器：pollExecution 内部 sleep(2000) 真实等待，命中终态即返回。
  // 不引入 vi.useFakeTimers()——fake-timer + 动态 import('commander') 的微任务链
  // 在 CI runner 上会让 advanceTimersByTimeAsync 循环确定性挂死（success 终态
  // 用例曾稳定吃满 120s 超时），真实 2s 轮询反而稳定（单测 2–4s，远低于 30s）。
  it('killed 是终态：轮询立即返回，不再空转到 MAX_WAIT', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x1', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    mockedGet.mockResolvedValue({ id: 'x1', status: 'killed', createdAt: '2026-01-01T00:00:00Z' });
    await run(tasksCommand(), 'task trigger t1 --wait');
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith('/tasks/executions/x1');
  }, 30_000);

  it('success 终态同样立即返回（回归护栏）', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x2', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    mockedGet.mockResolvedValue({ id: 'x2', status: 'success', duration: 123, createdAt: '2026-01-01T00:00:00Z' });
    await run(tasksCommand(), 'task trigger t1 --wait');
    expect(mockedGet).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('running→killed：非终态时继续轮询，命中 killed 后退出', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'x3', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
    mockedGet
      .mockResolvedValueOnce({ id: 'x3', status: 'running', createdAt: '2026-01-01T00:00:00Z' })
      .mockResolvedValueOnce({ id: 'x3', status: 'killed', createdAt: '2026-01-01T00:00:00Z' });
    await run(tasksCommand(), 'task trigger t1 --wait');
    expect(mockedGet).toHaveBeenCalledTimes(2);
  }, 30_000);

  // U11: 失败终态必须透出执行器回调记录的 exitCode / failureReason /
  // errorMessage，不再只依赖 aiAnalysis。
  it('失败终态输出 exitCode/failureReason/errorMessage', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      mockedPost.mockResolvedValueOnce({ id: 'x4', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      mockedGet.mockResolvedValue({
        id: 'x4', status: 'failed', createdAt: '2026-01-01T00:00:00Z',
        exitCode: 3, failureReason: 'script_error', errorMessage: 'boom',
      });
      await run(tasksCommand(), 'task trigger t1 --wait');
      const out = log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(out).toMatch(/Exit code\s*:\s*3/);
      expect(out).toMatch(/Failure reason\s*:\s*script_error/);
      expect(out).toMatch(/Error\s*:\s*boom/);
    } finally {
      log.mockRestore();
    }
  }, 30_000);

  it('exitCode/failureReason 缺失时不打印对应行（旧数据不显示 undefined）', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      mockedPost.mockResolvedValueOnce({ id: 'x5', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      mockedGet.mockResolvedValue({ id: 'x5', status: 'timeout', createdAt: '2026-01-01T00:00:00Z' });
      await run(tasksCommand(), 'task trigger t1 --wait');
      const out = log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(out).not.toMatch(/Exit code/);
      expect(out).not.toMatch(/Failure reason/);
    } finally {
      log.mockRestore();
    }
  }, 30_000);

  // P1（2026-10 开发人员实测）：runtimeVersion 声明无可用解释器 → 秒失败、
  // 执行日志 0 行，failureReason=interpreter_unavailable 只有 --json 可见。
  // 失败终态出口必须直接给"下一步怎么做"（移除 runtimeVersion）。
  it('interpreter_unavailable → 追加可操作建议（remove runtimeVersion）', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      mockedPost.mockResolvedValueOnce({ id: 'x6', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      mockedGet.mockResolvedValue({
        id: 'x6', status: 'failed', createdAt: '2026-01-01T00:00:00Z',
        failureReason: 'interpreter_unavailable',
      });
      await run(tasksCommand(), 'task trigger t1 --wait');
      const out = log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(out).toMatch(/Failure reason\s*:\s*interpreter_unavailable/);
      expect(out).toMatch(/Suggestion\s*:/);
      expect(out).toContain('remove runtimeVersion');
    } finally {
      log.mockRestore();
    }
  }, 30_000);

  // CLI-EXIT-01（本轮审计）：--wait 的语义是「等它跑完并给出结果」，但此前
  // pollExecution 命中失败终态（failed/timeout/killed/cancelled）时只调
  // spinner.fail() 打印原因，函数即 return——退出码仍是 0。CI 里
  // `acf task trigger <id> --wait && echo ok` 于是在**任务失败**时照旧打印
  // ok：整个 --wait 通道对自动化完全不可信（而 `acf exec tail` 同场景已有
  // `process.exitCode = status === 'success' ? 0 : 1` 的正确语义——两侧不一致）。
  describe('失败终态必须置非零退出码（CLI-EXIT-01）', () => {
    // 注：这些用例不使用 beforeEach 里的 process.exit 抛错桩的返回值——
    // 修复后走的是 process.exitCode 赋值（不抛），故直接断言 exitCode。
    async function waitFor(status: string, exitOverride = true) {
      const { Command } = await import('commander');
      const program = new Command();
      program.addCommand(tasksCommand() as never);
      if (exitOverride) program.exitOverride();
      try {
        await program.parseAsync(['node', 'acf', 'task', 'trigger', 't1', '--wait'], { from: 'node' });
      } catch {
        /* beforeEach 的 process.exit 桩会抛；此处只关心 exitCode */
      }
      return process.exitCode;
    }

    beforeEach(() => {
      process.exitCode = undefined;
      vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    it.each([
      ['failed', 1],
      ['timeout', 1],
      ['killed', 1],
      ['cancelled', 1],
    ])('%s 终态 → 退出码 %i', async (status, expected) => {
      mockedPost.mockResolvedValueOnce({ id: 'w1', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      mockedGet.mockResolvedValue({ id: 'w1', status, createdAt: '2026-01-01T00:00:00Z' });
      expect(await waitFor(status)).toBe(expected);
    }, 30_000);

    it('success 终态仍为 0（回归护栏：不得把成功也判失败）', async () => {
      mockedPost.mockResolvedValueOnce({ id: 'w2', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      mockedGet.mockResolvedValue({ id: 'w2', status: 'success', duration: 50, createdAt: '2026-01-01T00:00:00Z' });
      const code = await waitFor('success');
      expect(code === undefined || code === 0).toBe(true);
    }, 30_000);
  });

  // NETOPT-2①（本轮审计）：轮询窗口耗尽（超时）分支此前只 spinner.fail 就
  // return，退出码仍是 0——执行明明还在跑，CI 里 `acf task trigger <id>
  // --wait && …` 对超过等待上限的真实长任务假绿。修复后超时必须置
  // exitCode=1，且提供 --wait-timeout 让长任务可调（默认 600 保持现行为）。
  describe('等待超时必须置非零退出码（NETOPT-2①）', () => {
    beforeEach(() => {
      process.exitCode = undefined;
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      process.exitCode = undefined;
    });

    function triggerWith(args: string): Promise<void> {
      return (async () => {
        const { Command } = await import('commander');
        const program = new Command();
        program.addCommand(tasksCommand() as never);
        program.exitOverride();
        await program.parseAsync(
          ['node', 'acf', 'task', 'trigger', 't1', '--wait', ...args.split(' ').filter(Boolean)],
          { from: 'node' },
        );
      })();
    }

    it('窗口耗尽 → exitCode=1，且只轮询到窗口关闭为止', async () => {
      mockedPost.mockResolvedValueOnce({ id: 'w3', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      // 始终 running：只能靠超时退出循环
      mockedGet.mockResolvedValue({ id: 'w3', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
      await triggerWith('--wait-timeout 1');
      expect(process.exitCode).toBe(1);
      // 1s 窗口：首轮 sleep(2000) 后就超过窗口，最多轮询 1 次
      expect(mockedGet.mock.calls.length).toBeLessThanOrEqual(2);
      expect(mockedGet).toHaveBeenCalledWith('/tasks/executions/w3');
    }, 30_000);

    it('超时提示必须说明执行仍在运行（不能只报 Timed out）', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockedPost.mockResolvedValueOnce({ id: 'w4', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
        mockedGet.mockResolvedValue({ id: 'w4', status: 'running', createdAt: '2026-01-01T00:00:00Z' });
        await triggerWith('--wait-timeout 1');
        const out = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(out).toContain('still running');
        expect(out).toContain('acf exec tail w4');
      } finally {
        errSpy.mockRestore();
      }
    }, 30_000);

    it('--wait-timeout 缺省为 600（保持既有行为）', () => {
      const cmd = tasksCommand();
      const trigger = cmd.commands.find((c) => c.name() === 'trigger');
      expect(trigger).toBeTruthy();
      const opt = trigger!.options.find((o) => o.long === '--wait-timeout');
      expect(opt?.defaultValue).toBe(600);
    });

    it.each(['0', '-5', 'abc'])('非正值/非法 --wait-timeout（%s）直接报参数错误', async (bad) => {
      const { Command } = await import('commander');
      const program = new Command();
      program.addCommand(tasksCommand() as never);
      // InvalidArgumentError → commander error() 先把错误文案写到 stderr，
      // 再 process.exit(1)（文件级 beforeEach 的桩会让 parseAsync 拒绝）。
      // 因此断言「stderr 有可读的校验错误 + 命令以非零路径终止 + 绝不触发」，
      // 与真实 CLI 的可观察行为一致。
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        await expect(
          program.parseAsync(['node', 'acf', 'task', 'trigger', 't1', '--wait', '--wait-timeout', bad], {
            from: 'node',
          }),
        ).rejects.toThrow();
        const out = errSpy.mock.calls.map((c) => String(c[0])).join('');
        expect(out).toContain('wait-timeout');
        expect(out).toContain('positive integer');
      } finally {
        errSpy.mockRestore();
      }
      // 参数校验失败时绝不能真的触发任务
      expect(mockedPost).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// executor get
// ---------------------------------------------------------------------------
describe('acf executor get', () => {
  it('GETs /executors/:id', async () => {
    mockedGet.mockResolvedValueOnce({
      id: 'e1',
      appName: 'executor-node',
      address: '10.0.0.5:3002',
      status: 'online',
      cpuUsage: 12.5,
      runningTaskCount: 2,
    });
    await run(executorsCommand(), 'executor get e1');
    expect(mockedGet).toHaveBeenCalledWith('/executors/e1');
  });

  it('handles entity field names without crashing (appName/address/cpuUsage)', async () => {
    mockedGet.mockResolvedValueOnce({
      id: 'e1',
      appName: 'exec',
      address: 'x:1',
      status: 'offline',
      groupName: null,
      tags: null,
      cpuUsage: null,
      memUsage: null,
      maxConcurrentTasks: null,
    });
    await run(executorsCommand(), 'executor get e1');
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  // U11 (CONSISTENCY-02 parity with admin-web): runningExecutionIds tri-state
  // — null = 旧版执行器未上报, [] = 空闲, 非空 = 运行中列表。
  it.each([
    { value: ['aaaa-bbbb', 'cccc-dddd'], pattern: /Running Executions:\s*2 running: aaaa-bbbb, cccc-dddd/ },
    { value: [], pattern: /Running Executions:\s*idle \(none running\)/ },
    { value: null, pattern: /Running Executions:\s*not reported \(older executor\)/ },
  ])('Running Executions 三态输出（$value）', async ({ value, pattern }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      mockedGet.mockResolvedValueOnce({
        id: 'e1', appName: 'exec', address: 'x:1', status: 'online',
        runningExecutionIds: value,
      });
      await run(executorsCommand(), 'executor get e1');
      const out = log.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(out).toMatch(pattern);
    } finally {
      log.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// deploy upgrade / stop
// ---------------------------------------------------------------------------
describe('acf deploy upgrade', () => {
  it('POSTs to /app-deployments/:id/upgrade', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'd1', status: 'UPGRADING', executorId: 'e1' });
    await run(deployCommand(), 'deploy upgrade d1');
    expect(mockedPost).toHaveBeenCalledWith('/app-deployments/d1/upgrade');
  });
});

describe('acf deploy stop', () => {
  it('POSTs to /app-deployments/:id/stop', async () => {
    mockedPost.mockResolvedValueOnce({ id: 'd1', status: 'STOPPED' });
    await run(deployCommand(), 'deploy stop d1 --yes');
    expect(mockedPost).toHaveBeenCalledWith('/app-deployments/d1/stop');
  });
});

// ---------------------------------------------------------------------------
// audit list
// ---------------------------------------------------------------------------
describe('acf audit list', () => {
  it('GETs /audit with AuditQueryDto whitelist params only', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [
        {
          id: 7,
          userId: 1,
          username: 'admin',
          action: 'task.trigger',
          resource: 'task',
          resourceId: 't1',
          result: 'success',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 1,
    });
    await run(
      auditCommand(),
      'audit list --action task --username admin --start-time 2026-01-01T00:00:00Z --end-time 2026-02-01T00:00:00Z --user-id 1 --resource task',
    );
    expect(mockedGet).toHaveBeenCalledWith('/audit', {
      page: '1',
      pageSize: '20',
      action: 'task',
      resource: 'task',
      userId: '1',
      username: 'admin',
      startTime: '2026-01-01T00:00:00Z',
      endTime: '2026-02-01T00:00:00Z',
    });
  });

  it('omits filters that were not provided (never sends undefined keys)', async () => {
    mockedGet.mockResolvedValueOnce({ data: [], total: 0 });
    await run(auditCommand(), 'audit list');
    expect(mockedGet).toHaveBeenCalledWith('/audit', {
      page: '1',
      pageSize: '20',
      action: undefined,
      resource: undefined,
      userId: undefined,
      username: undefined,
      startTime: undefined,
      endTime: undefined,
    });
  });

  it('parses the { data, total } response shape', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [{ id: 1, action: 'user.login', createdAt: '2026-01-01T00:00:00Z' }],
      total: 42,
    });
    await run(auditCommand(), 'audit list');
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it('--json 直出**单行紧凑**信封（对齐 task list / agent sessions / sop list 的列表口径，不用 pretty）', async () => {
    const data = {
      data: [{ id: 1, action: 'user.login', createdAt: '2026-01-01T00:00:00Z' }],
      total: 1,
    };
    mockedGet.mockResolvedValueOnce(data);
    const { logs, spy } = captureLog();
    try {
      await run(auditCommand(), 'audit list --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(line).toBeTruthy();
    expect(JSON.parse(line as string)).toEqual(data);
    // 单行紧凑：整个 JSON 在同一行，不含换行/缩进
    expect(line).not.toContain('\n');
  });
});

// ---------------------------------------------------------------------------
// login (P0 contract regression guard)
// ---------------------------------------------------------------------------
describe('acf login', () => {
  it('reads accessToken/refreshToken (camelCase) from the login response', async () => {
    const { setToken, setRefreshToken } = await import('../config.js');
    const accessSpy = vi.mocked(setToken);
    const refreshSpy = vi.mocked(setRefreshToken);
    mockedPost.mockResolvedValueOnce({ accessToken: 'jwt-abc', refreshToken: 'r1' });
    await run(loginCommand(), 'login --url http://localhost:9999 --user admin --password secret');
    expect(mockedPost).toHaveBeenCalledWith('/auth/login', {
      username: 'admin',
      password: 'secret',
    });
    expect(accessSpy).toHaveBeenCalledWith('jwt-abc');
    expect(refreshSpy).toHaveBeenCalledWith('r1');
  });

  // PK-27（DEEP_REVIEW 0ef3bbe）：--password 明文会进 ps/shell history，新增
  // ACF_PASSWORD env 通道（不进 argv）+ 使用 --password 时向 stderr 告警。
  it('reads the password from ACF_PASSWORD env when --password is absent', async () => {
    const prev = process.env.ACF_PASSWORD;
    process.env.ACF_PASSWORD = 'env-secret';
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      mockedPost.mockResolvedValueOnce({ accessToken: 'jwt-env', refreshToken: 'r2' });
      await run(loginCommand(), 'login --url http://localhost:9999 --user admin');
      expect(mockedPost).toHaveBeenCalledWith('/auth/login', {
        username: 'admin',
        password: 'env-secret',
      });
      // env 通道不该打「明文泄漏」告警
      expect(stderrSpy).not.toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
      if (prev === undefined) delete process.env.ACF_PASSWORD;
      else process.env.ACF_PASSWORD = prev;
    }
  });

  it('prefers --password over ACF_PASSWORD and warns about the leak surface', async () => {
    const prev = process.env.ACF_PASSWORD;
    process.env.ACF_PASSWORD = 'env-secret';
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      mockedPost.mockResolvedValueOnce({ accessToken: 'jwt-flag', refreshToken: 'r3' });
      await run(
        loginCommand(),
        'login --url http://localhost:9999 --user admin --password flag-secret',
      );
      expect(mockedPost).toHaveBeenCalledWith('/auth/login', {
        username: 'admin',
        password: 'flag-secret',
      });
      // 必须显式告警（提示改用 ACF_PASSWORD）
      const warned = stderrSpy.mock.calls.map((c) => String(c[0])).join('');
      expect(warned).toContain('--password');
      expect(warned).toContain('ACF_PASSWORD');
    } finally {
      stderrSpy.mockRestore();
      if (prev === undefined) delete process.env.ACF_PASSWORD;
      else process.env.ACF_PASSWORD = prev;
    }
  });
});

// ECO-02: --json 输出面（CI 消费）——payload 不经表格直出
describe('acf --json outputs (ECO-02)', () => {
  it('task list --json prints the unwrapped payload as JSON', async () => {
    const payload = { list: [{ id: 't-1', name: 'n1', runtime: 'python', status: 'active', cronExpression: null }], total: 1, page: 1, pageSize: 20 };
    mockedGet.mockResolvedValueOnce(payload);
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      await run(tasksCommand(), 'task list --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(line).toBeDefined();
    expect(JSON.parse(line as string)).toEqual(payload);
  });

  it('executor list --json prints a bare array', async () => {
    mockedGet.mockResolvedValueOnce([{ id: 'e-1', appName: 'exec', address: 'h:1', status: 'online' }]);
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      await run(executorsCommand(), 'executor list --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('['));
    expect(JSON.parse(line as string)).toEqual([{ id: 'e-1', appName: 'exec', address: 'h:1', status: 'online' }]);
  });

  it('app list --json prints a bare array', async () => {
    mockedGet.mockResolvedValueOnce({ list: [{ id: 'a-1', name: 'app', status: 'running' }], total: 1 });
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      await run(appsCommand(), 'app list --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('['));
    expect(JSON.parse(line as string)).toEqual([{ id: 'a-1', name: 'app', status: 'running' }]);
  });
});

// ---------------------------------------------------------------------------
// 第四轮审计（--json 补面）：task get / task logs / task trigger / audit list
// 补齐 ECO-02 的 CI 消费面（数据源已是结构化对象，pretty JSON 直出）。
// ---------------------------------------------------------------------------
describe('acf --json 补面（第四轮审计）', () => {
  function captureStdout(): { logs: string[]; spy: ReturnType<typeof vi.spyOn> } {
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    return { logs, spy };
  }

  it('task get --json prints the task payload as JSON', async () => {
    const task = { id: 't1', name: 'demo', runtime: 'python', status: 'active', cronExpression: '0 2 * * *' };
    mockedGet.mockResolvedValueOnce(task);
    const { logs, spy } = captureStdout();
    try {
      await run(tasksCommand(), 'task get t1 --json');
    } finally {
      spy.mockRestore();
    }
    expect(mockedGet).toHaveBeenCalledWith('/tasks/t1');
    const line = logs.find((l) => l.startsWith('{'));
    expect(line).toBeDefined();
    expect(JSON.parse(line as string)).toEqual(task);
  });

  it('task logs --json prints the log page object (lines/totalLines/hasMore)', async () => {
    const page = { lines: ['line-1', 'line-2'], totalLines: 2, hasMore: false };
    mockedGet.mockResolvedValueOnce(page);
    const { logs, spy } = captureStdout();
    try {
      await run(tasksCommand(), 'task logs x1 --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(JSON.parse(line as string)).toEqual(page);
  });

  it('task logs --tail N --json attaches the computed fromLine', async () => {
    mockedGet
      .mockResolvedValueOnce({ totalLines: 10 })
      .mockResolvedValueOnce({ lines: ['6', '7', '8', '9', '10'], totalLines: 10 });
    const { logs, spy } = captureStdout();
    try {
      await run(tasksCommand(), 'task logs x1 --tail 5 --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(JSON.parse(line as string)).toEqual({
      lines: ['6', '7', '8', '9', '10'],
      totalLines: 10,
      fromLine: 5,
    });
  });

  it('task trigger --json prints the created execution (stdout clean for CI)', async () => {
    const exec = { id: 'x9', taskId: 't1', status: 'running', createdAt: '2026-01-01T00:00:00Z' };
    mockedPost.mockResolvedValueOnce(exec);
    const { logs, spy } = captureStdout();
    try {
      await run(tasksCommand(), 'task trigger t1 --json');
    } finally {
      spy.mockRestore();
    }
    expect(mockedPost).toHaveBeenCalledWith('/tasks/t1/trigger');
    const line = logs.find((l) => l.startsWith('{'));
    expect(JSON.parse(line as string)).toEqual(exec);
  });

  it('audit list --json prints the raw { data, total } envelope', async () => {
    const envelope = {
      data: [{ id: 7, username: 'admin', action: 'task.trigger', resource: 'task', result: 'success', createdAt: '2026-01-01T00:00:00Z' }],
      total: 1,
    };
    mockedGet.mockResolvedValueOnce(envelope);
    const { logs, spy } = captureStdout();
    try {
      await run(auditCommand(), 'audit list --json');
    } finally {
      spy.mockRestore();
    }
    const line = logs.find((l) => l.startsWith('{'));
    expect(JSON.parse(line as string)).toEqual(envelope);
  });

  it('--json 选项确实注册在四条命令上（帮助文案对齐 task list）', () => {
    const tasks = tasksCommand();
    const audit = auditCommand();
    const expected = 'Emit raw JSON (CI-consumable, no table)';
    for (const name of ['get', 'logs', 'trigger']) {
      const sub = tasks.commands.find((c) => c.name() === name);
      expect(sub, `task ${name} 缺 --json`).toBeTruthy();
      const opt = sub!.options.find((o) => o.long === '--json');
      expect(opt?.description).toBe(expected);
    }
    const auditOpt = audit.commands.find((c) => c.name() === 'list')!.options.find((o) => o.long === '--json');
    expect(auditOpt?.description).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// SOP / agent sessions (P5/P6 admin-side minimal loop)
// ---------------------------------------------------------------------------
describe('acf sop list', () => {
  it('GETs /sop with page/pageSize and optional status', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          id: 's1',
          slug: 'release-check',
          title: 'Release checklist',
          status: 'published',
          currentVersion: '1.0.0',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 1,
    });
    await run(sopCommand(), 'sop list --status published --page 2 --page-size 10');
    expect(mockedGet).toHaveBeenCalledWith('/sop', {
      page: '2',
      pageSize: '10',
      status: 'published',
    });
  });

  it('omits the status filter when not provided', async () => {
    mockedGet.mockResolvedValueOnce({ items: [], total: 0 });
    await run(sopCommand(), 'sop list');
    expect(mockedGet).toHaveBeenCalledWith('/sop', {
      page: '1',
      pageSize: '20',
      status: undefined,
    });
  });
});

describe('acf sop show', () => {
  it('GETs /sop/:id', async () => {
    mockedGet.mockResolvedValueOnce({
      id: 's1',
      slug: 'release-check',
      title: 'Release checklist',
      status: 'published',
      currentVersion: '1.0.0',
      updatedAt: '2026-01-01T00:00:00Z',
      bodyMarkdown: '# Steps',
    });
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.join(' ')); });
    try {
      await run(sopCommand(), 'sop show s1');
    } finally {
      spy.mockRestore();
    }
    expect(mockedGet).toHaveBeenCalledWith('/sop/s1');
    expect(logs.some((l) => l.includes('Release checklist'))).toBe(true);
    expect(logs.some((l) => l.includes('# Steps'))).toBe(true);
  });
});

describe('acf agent sessions', () => {
  it('GETs /agent/sessions with kind/status filters', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          id: 'as1',
          kind: 'incident',
          status: 'waiting_input',
          title: 'executor-03 离线排查',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      total: 1,
    });
    await run(agentCommand(), 'agent sessions --kind incident --status waiting_input');
    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions', {
      page: '1',
      pageSize: '20',
      kind: 'incident',
      status: 'waiting_input',
    });
  });

  it('omits filters that were not provided', async () => {
    mockedGet.mockResolvedValueOnce({ items: [], total: 0 });
    await run(agentCommand(), 'agent sessions');
    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions', {
      page: '1',
      pageSize: '20',
      kind: undefined,
      status: undefined,
    });
  });
});

// ---------------------------------------------------------------------------
// --json 补面（本轮 UX 统一）：把 ECO-02 的 CI 消费面对齐到其余只读命令。
// 口径：列表/信封形态 → 单行紧凑 JSON.stringify(data)；单对象/数组详情形态 →
// pretty(2)。与既有 --json 命令的两种形态保持同构，不产生第三种不一致。
// ---------------------------------------------------------------------------
describe('acf --json 补面（本轮 UX 统一）', () => {
  it('task executions --json prints the { list, total } envelope as a single line', async () => {
    const payload = { list: [{ id: 'e1', taskId: 't1', status: 'failed', createdAt: '2026-01-01T00:00:00Z' }], total: 1 };
    mockedGet.mockResolvedValueOnce(payload);
    const line = await jsonOut(() => run(tasksCommand(), 'task executions t1 --json'));
    expect(line).toBe(JSON.stringify(payload));
  });

  it('task versions --json prints the version array pretty-printed', async () => {
    const payload = [{ id: 'v1', version: '1.0.0', createdAt: '2026-01-01T00:00:00Z' }];
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(tasksCommand(), 'task versions t1 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('task stats --json prints the stats object pretty-printed', async () => {
    const payload = { successRate: 92.5, avgDuration: 1200, totalRuns: 40, recentExecutions: [] };
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(tasksCommand(), 'task stats t1 --json'));
    expect(JSON.parse(out)).toMatchObject({ successRate: 92.5, totalRuns: 40 });
  });

  it('task compare --json prints the raw diff record pretty-printed', async () => {
    const payload = { cron: { old: '0 2 * * *', new: '0 3 * * *' } };
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(tasksCommand(), 'task compare t1 v1 v2 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('app get --json prints the application object pretty-printed', async () => {
    const payload = { id: 'a1', name: 'demo', status: 'active' };
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(appsCommand(), 'app get a1 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('app deployments --json prints the { data, total } envelope as a single line', async () => {
    const payload = { data: [{ id: 'd1', applicationId: 'a1', status: 'running' }], total: 1 };
    mockedGet.mockResolvedValueOnce(payload);
    const line = await jsonOut(() => run(appsCommand(), 'app deployments --json'));
    expect(line).toBe(JSON.stringify(payload));
  });

  it('app versions --json prints the version array pretty-printed', async () => {
    const payload = [{ id: 'v1', version: '2.0.0' }];
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(appsCommand(), 'app versions a1 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('executor get --json prints the executor object pretty-printed', async () => {
    const payload = { id: 'e1', appName: 'executor-node', status: 'online' };
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(executorsCommand(), 'executor get e1 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('sop list --json prints the { items, total } envelope as a single line', async () => {
    const payload = { items: [{ id: 's1', slug: 'release-check', title: 'Release checklist', status: 'published' }], total: 1 };
    mockedGet.mockResolvedValueOnce(payload);
    const line = await jsonOut(() => run(sopCommand(), 'sop list --json'));
    expect(line).toBe(JSON.stringify(payload));
  });

  it('sop show --json prints the SOP (including bodyMarkdown) pretty-printed', async () => {
    const payload = { id: 's1', slug: 'release-check', title: 'Release checklist', status: 'published', bodyMarkdown: '# Steps' };
    mockedGet.mockResolvedValueOnce(payload);
    const out = await jsonOut(() => run(sopCommand(), 'sop show s1 --json'));
    expect(JSON.parse(out)).toEqual(payload);
  });

  it('agent sessions --json prints the raw envelope as a single line', async () => {
    const payload = { items: [{ id: 'as1', kind: 'incident', status: 'waiting_input' }], total: 1 };
    mockedGet.mockResolvedValueOnce(payload);
    const line = await jsonOut(() => run(agentCommand(), 'agent sessions --json'));
    expect(line).toBe(JSON.stringify(payload));
  });

  it('--json 选项确实注册在所有补面命令上（防手滑漏注册）', async () => {
    type CmdFactory = () => import('commander').Command;
    const cases: Array<[CmdFactory, string]> = [
      [tasksCommand, 'executions'],
      [tasksCommand, 'stats'],
      [tasksCommand, 'versions'],
      [tasksCommand, 'compare'],
      [appsCommand, 'get'],
      [appsCommand, 'deployments'],
      [appsCommand, 'versions'],
      [executorsCommand, 'get'],
      [sopCommand, 'list'],
      [sopCommand, 'show'],
      [agentCommand, 'sessions'],
      [mutexCommand, 'list'],
      [mutexCommand, 'create'],
      [mutexCommand, 'update'],
    ];
    for (const [factory, name] of cases) {
      const sub = factory().commands.find((c) => c.name() === name);
      expect(sub, `${factory} ${name} 缺 --json`).toBeTruthy();
      expect(sub!.options.find((o) => o.long === '--json'), `${factory} ${name} 缺 --json`).toBeTruthy();
    }
  });
});

// ---------------------------------------------------------------------------
// MUTEX-01 / MUTEX-CLI：互斥组命令组
// ---------------------------------------------------------------------------
// 背景：后端 4 端点（GET/POST/PUT/DELETE /mutex-groups）自 MUTEX-01 起就存在，
// 中台在用，而 CLI 此前零接入。这组用例钉死新命令的 method/path/body 契约，
// 以及三处**容易退化**的行为：空 patch 拒绝、--force 的查询串、破坏性确认门。
describe('acf mutex（互斥组命令组）', () => {
  const GROUP = {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    name: 'ziniao-browser',
    maxConcurrentPerDevice: 1,
    scope: 'device' as const,
    description: null,
    applicationCount: 2,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };

  it('list：GET /mutex-groups，--json 原样透出（含 id 与挂载应用数）', async () => {
    mockedGet.mockResolvedValueOnce([GROUP]);
    const out = await jsonOut(() => run(mutexCommand(), 'mutex list --json'));
    expect(mockedGet).toHaveBeenCalledWith('/mutex-groups');
    expect(JSON.parse(out)).toEqual([GROUP]);
  });

  it('list：表格模式提示「无组」时给出创建命令（不留白）', async () => {
    mockedGet.mockResolvedValueOnce([]);
    const { logs, spy } = captureLog();
    try {
      await run(mutexCommand(), 'mutex list');
      const text = logs.join('\n');
      expect(text).toContain('No mutex groups yet');
      expect(text).toContain('acf mutex create');
    } finally {
      spy.mockRestore();
    }
  });

  it('create：POST /mutex-groups，只发显式给出的字段（forbidNonWhitelisted 下不发 undefined）', async () => {
    mockedPost.mockResolvedValueOnce(GROUP);
    await run(mutexCommand(), 'mutex create --name ziniao-browser --json');
    expect(mockedPost).toHaveBeenCalledWith('/mutex-groups', { name: 'ziniao-browser' });
  });

  it('create：--max-concurrent 与 --scope 映射为后端字段名', async () => {
    mockedPost.mockResolvedValueOnce(GROUP);
    // 注意：run() 按空格切分参数，故 --description 的取值不能带空格/引号
    //（引号会被原样带进 payload）。带空格的取值由真实 CLI 的 shell 负责分词。
    await run(
      mutexCommand(),
      'mutex create --name sso --max-concurrent 2 --scope global --description slots --json',
    );
    expect(mockedPost).toHaveBeenCalledWith('/mutex-groups', {
      name: 'sso',
      maxConcurrentPerDevice: 2,
      scope: 'global',
      description: 'slots',
    });
  });

  // 解析层错误（非法取值）不走命令 action，而是 commander 在 parseAsync 里抛出；
  // 退出码映射由 index.ts 的 parseErrorExitCode 负责。这里刻意用**真实命令树**
  // （index.ts 已对全树 exitOverride——测试里自建的根不会给子命令补设，见
  // ux-uniform.test.ts 的同类说明），否则拿到的是裸 process.exit(1) 而非映射结果。
  it('create：--scope 非法值在解析层被拒（映射为用法错误 2，不发请求）', async () => {
    const { program, parseErrorExitCode } = await import('../index.js');
    const { CommanderError } = await import('commander');
    const err = await program
      .parseAsync(['node', 'acf', 'mutex', 'create', '--name', 'x', '--scope', 'bogus'], {
        from: 'node',
      })
      .then(() => null)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CommanderError);
    expect(parseErrorExitCode(err)).toBe(2);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it.each(['101', '2.5', '2abc'])('create：--max-concurrent 非法值 %s 被拒（与后端 @Min/@Max 同界）', async (bad) => {
    const { program, parseErrorExitCode } = await import('../index.js');
    const err = await program
      .parseAsync(['node', 'acf', 'mutex', 'create', '--name', 'x', '--max-concurrent', bad], {
        from: 'node',
      })
      .then(() => null)
      .catch((e: unknown) => e);
    expect(parseErrorExitCode(err)).toBe(2);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('update：PUT /mutex-groups/:id 携带补丁', async () => {
    mockedPut.mockResolvedValueOnce({ ...GROUP, maxConcurrentPerDevice: 3 });
    await run(mutexCommand(), `mutex update ${GROUP.id} --max-concurrent 3 --json`);
    expect(mockedPut).toHaveBeenCalledWith(`/mutex-groups/${GROUP.id}`, {
      maxConcurrentPerDevice: 3,
    });
  });

  it('update：空补丁（一个字段都没给）本地拒绝——服务端会「成功但什么都没改」', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(run(mutexCommand(), `mutex update ${GROUP.id}`)).rejects.toThrow(
        /process\.exit\(2\)/,
      );
      expect(mockedPut).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('delete：DELETE /mutex-groups/:id（不带 force 时不传查询参数）', async () => {
    mockedDel.mockResolvedValueOnce({ ok: true });
    await run(mutexCommand(), `mutex delete ${GROUP.id} -y`);
    expect(mockedDel).toHaveBeenCalledWith(`/mutex-groups/${GROUP.id}`, undefined);
  });

  it('delete --force：params 传 force=true（服务端据此放行仍挂应用的组）', async () => {
    mockedDel.mockResolvedValueOnce({ ok: true });
    await run(mutexCommand(), `mutex delete ${GROUP.id} --force -y`);
    // 查询串走 del() 的 params 而非路径字面量拼接——否则 consumer-routes 守卫
    // 无法静态解析该路由（见 client.ts 的 del() 注释）。
    expect(mockedDel).toHaveBeenCalledWith(`/mutex-groups/${GROUP.id}`, { force: 'true' });
  });

  it('delete：非交互且无 -y 时以用法错误拒绝（不静默假绿）', async () => {
    // 破坏性动作的确认门：stdin 非 TTY（CI/agent）时必须拒绝并给 --yes 指引，
    // 否则 agent 会把「什么都没删」读成「删除成功」。
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const origIsTTY = process.stdin.isTTY;
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
      await expect(run(mutexCommand(), `mutex delete ${GROUP.id}`)).rejects.toThrow(
        /process\.exit\(2\)/,
      );
      expect(mockedDel).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: origIsTTY,
        configurable: true,
      });
      errSpy.mockRestore();
    }
  });

  it('变异检测：命令组必须挂在 index.ts 的真实命令树上（防「写了没接」）', async () => {
    const { program } = await import('../index.js');
    const mutex = program.commands.find((c) => c.name() === 'mutex');
    expect(mutex, 'mutex 命令组未挂到 program').toBeTruthy();
    const names = mutex!.commands.map((c) => c.name()).sort();
    expect(names).toEqual(['create', 'delete', 'list', 'update']);
  });
});

// ---------------------------------------------------------------------------
// R1（2026-10-24 部署模型评审 §4.2）：应用回滚拆分出的两个显式动作。
// set-current-version 只恢复应用字段（安全半边）；deploy-version 恢复后下发
// （危险半边，带确认门，skipped 明细分级置退出码）。
// ---------------------------------------------------------------------------
describe('acf app set-current-version（R1 §4.2）', () => {
  it('POSTs /applications/:id/set-current-version with { versionId }', async () => {
    mockedPost.mockResolvedValueOnce({
      ok: true, dispatched: false, version: '1.1.0', versionId: 'ver-2',
    });
    await run(appsCommand(), 'app set-current-version a1 ver-2');
    expect(mockedPost).toHaveBeenCalledWith('/applications/a1/set-current-version', { versionId: 'ver-2' });
  });

  it('--json 直出响应对象', async () => {
    const result = { ok: true, dispatched: false, version: '1.1.0', versionId: 'ver-2' };
    mockedPost.mockResolvedValueOnce(result);
    const out = await jsonOut(() => run(appsCommand(), 'app set-current-version a1 ver-2 --json'));
    expect(JSON.parse(out)).toEqual(result);
  });
});

describe('acf app deploy-version（R1 §4.2）', () => {
  beforeEach(() => {
    process.exitCode = undefined;
    // mockReset（非 clearAllMocks）：一旦某用例在 action 前被 commander 拒绝，
    // 其 mockResolvedValueOnce 残留会污染后续用例的响应队列。
    mockedPost.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('缺省 --executors：POST 体只带 versionId（= 全部 RUNNING 行，旧 rollback 语义）', async () => {
    mockedPost.mockResolvedValueOnce({
      ok: true, dispatched: true, version: '1.1.0', versionId: 'ver-2',
      upgraded: [{ deploymentId: 'dep-1', executorId: 'exec-1', executorAddress: 'n1:8002' }],
      skipped: [],
    });
    await run(appsCommand(), 'app deploy-version a1 ver-2 --yes');
    expect(mockedPost).toHaveBeenCalledWith('/applications/a1/deploy-version', { versionId: 'ver-2' });
  });

  it('--executors <id1,id2>：POST 体带 executorIds 数组（空白段剔除）', async () => {
    mockedPost.mockResolvedValueOnce({
      ok: true, dispatched: true, version: '1.1.0', versionId: 'ver-2',
      upgraded: [{ deploymentId: 'dep-1', executorId: 'exec-1', executorAddress: 'n1:8002' }],
      skipped: [],
    });
    // run() 助手按空白切分参数——值里不能带空格；空段（,,）验证 filter(Boolean)
    await run(appsCommand(), 'app deploy-version a1 ver-2 --executors exec-1,,exec-2 --yes');
    expect(mockedPost).toHaveBeenCalledWith('/applications/a1/deploy-version', {
      versionId: 'ver-2',
      executorIds: ['exec-1', 'exec-2'],
    });
  });

  it('全部跳过（upgraded=0）→ 退出码 1（CI 看得见「没下发任何设备」）', async () => {
    mockedPost.mockResolvedValueOnce({
      ok: true, dispatched: true, version: '1.1.0', versionId: 'ver-2',
      upgraded: [],
      skipped: [{ executorId: 'exec-9', deploymentId: null, reason: 'no_deployment' }],
    });
    await run(appsCommand(), 'app deploy-version a1 ver-2 --executors exec-9 --yes');
    expect(process.exitCode).toBe(1);
  });

  it('upgrade_rejected 跳过项 → 退出码 1；纯 no_deployment/not_running 跳过不打红', async () => {
    mockedPost.mockResolvedValueOnce({
      ok: true, dispatched: true, version: '1.1.0', versionId: 'ver-2',
      upgraded: [{ deploymentId: 'dep-1', executorId: 'exec-1', executorAddress: 'n1:8002' }],
      skipped: [
        { executorId: 'exec-2', deploymentId: 'dep-2', reason: 'not_running', detail: 'status=stopped' },
        { executorId: 'exec-3', deploymentId: 'dep-3', reason: 'upgrade_rejected', detail: 'conflict' },
      ],
    });
    await run(appsCommand(), 'app deploy-version a1 ver-2 --executors exec-1,exec-2,exec-3 --yes');
    expect(process.exitCode).toBe(1);
  });

  it('非交互且无 -y 时以用法错误拒绝（不静默假绿）', async () => {
    const origIsTTY = process.stdin.isTTY;
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
      await expect(run(appsCommand(), 'app deploy-version a1 ver-2')).rejects.toThrow(
        /process\.exit\(2\)/,
      );
      expect(mockedPost).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', {
        value: origIsTTY,
        configurable: true,
      });
    }
  });

  it('变异检测：两个子命令必须挂在 app 命令树上（防「写了没接」）', async () => {
    const names = appsCommand().commands.map((c) => c.name());
    expect(names).toContain('set-current-version');
    expect(names).toContain('deploy-version');
  });
});
