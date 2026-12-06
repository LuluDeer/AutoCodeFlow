/**
 * R-AUDIT-CLI 报告项 A：`--page` / `--page-size` 在 **9 个命令**上的本地校验。
 *
 * 缺陷：这些旗标此前把原始字符串直传服务端，`--page abc` / `--page-size 0`
 * 要等一次 HTTP 往返才被服务端 400 拒绝（退出码 1）——与同类数值旗标
 *（`--limit` / `--expires` / `--max-concurrent`）上一轮已经建立的
 * 「解析层用法错误（退出码 2）、请求不发出」纪律不一致。
 *
 * 本文件逐命令钉三条：
 *   ① `--page abc` → exit 2，请求不发出；
 *   ② `--page-size 0` → exit 2，请求不发出；
 *   ③ 正常 `--page 2` → 请求参数仍是数字 `page: 2`（成功路径形状不变）。
 *
 * 9 个命令 = task list / sop list / audit list / agent sessions / deploy list /
 * approval list / app deployments / app releases / artifact list。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { oraInstances } = vi.hoisted(() => ({
  oraInstances: [] as Array<{ start: ReturnType<typeof vi.fn> }>,
}));

vi.mock('ora', () => ({
  default: () => {
    const o = {
      start: vi.fn(),
      succeed: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    o.start.mockImplementation(() => o);
    oraInstances.push(o);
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
      return `table(${this.rows.length})`;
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
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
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

import { get } from '../client.js';
import type { Command } from 'commander';
import { tasksCommand } from '../commands/tasks.js';
import { sopCommand } from '../commands/sop.js';
import { auditCommand } from '../commands/audit.js';
import { agentCommand } from '../commands/agent.js';
import { deployCommand } from '../commands/deploy.js';
import { approvalCommand } from '../commands/approval.js';
import { appsCommand } from '../commands/apps.js';
import { artifactCommand } from '../commands/artifact.js';

const mockedGet = vi.mocked(get);

interface PageCase {
  label: string;
  factory: () => Command;
  /** 子命令与位置参数（不含旗标）。 */
  args: string[];
  /** 期望命中的 GET 路径（成功路径断言用）。 */
  path: string;
}

const CASES: PageCase[] = [
  { label: 'task list', factory: tasksCommand, args: ['task', 'list'], path: '/tasks' },
  { label: 'sop list', factory: sopCommand, args: ['sop', 'list'], path: '/sop' },
  { label: 'audit list', factory: auditCommand, args: ['audit', 'list'], path: '/audit' },
  { label: 'agent sessions', factory: agentCommand, args: ['agent', 'sessions'], path: '/agent/sessions' },
  { label: 'deploy list', factory: deployCommand, args: ['deploy', 'list'], path: '/app-deployments' },
  {
    label: 'approval list',
    factory: approvalCommand,
    args: ['approval', 'list'],
    path: '/app-deployments/approvals/pending',
  },
  {
    label: 'app deployments',
    factory: appsCommand,
    args: ['app', 'deployments'],
    path: '/app-deployments',
  },
  {
    label: 'app releases',
    factory: appsCommand,
    args: ['app', 'releases', 'app-1'],
    path: '/applications/app-1/releases',
  },
  { label: 'artifact list', factory: artifactCommand, args: ['artifact', 'list'], path: '/artifacts' },
];

function applyExitOverride(command: Command): void {
  command.exitOverride();
  for (const sub of command.commands) applyExitOverride(sub);
}

/**
 * 与 dist/index.js 同一条解析期路径：整棵树 exitOverride，CommanderError 经
 * `parseErrorExitCode` 映射为进程退出码。否则测到的只是 commander 自己的
 * 默认 exit(1)，而不是发布物的 exit 2。
 */
async function run(factory: () => Command, args: string[]): Promise<void> {
  const { Command, CommanderError } = await import('commander');
  const { parseErrorExitCode } = await import('../index.js');
  const program = new Command();
  program.addCommand(factory() as never);
  applyExitOverride(program);
  try {
    await program.parseAsync(['node', 'acf', ...args], { from: 'node' });
  } catch (e) {
    if (e instanceof CommanderError) {
      throw new Error(`process.exit(${parseErrorExitCode(e)})`);
    }
    throw e;
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  oraInstances.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe.each(CASES)('$label 的 --page/--page-size 本地校验', ({ factory, args, path }) => {
  it('--page abc → exit 2，请求不发出', async () => {
    await expect(run(factory, [...args, '--page', 'abc'])).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('--page-size 0 → exit 2，请求不发出', async () => {
    await expect(run(factory, [...args, '--page-size', '0'])).rejects.toThrow(
      /process\.exit\(2\)/,
    );
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('--page 2 → 请求照发，且 page 是数字 2（不是字符串）', async () => {
    mockedGet.mockResolvedValueOnce({});
    await run(factory, [...args, '--page', '2']);
    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith(path, expect.objectContaining({ page: 2 }));
  });
});

describe('边界值矩阵（以 task list 为入口，解析器是共享实现）', () => {
  it.each(['0', '-1', '1.5', '2abc', 'abc', '1e3', '9007199254740992'])(
    '--page %s 非法 → exit 2，请求不发出',
    async (bad) => {
      await expect(run(tasksCommand, ['task', 'list', '--page', bad])).rejects.toThrow(
        /process\.exit\(2\)/,
      );
      expect(mockedGet).not.toHaveBeenCalled();
    },
  );

  it('--page " 2 "（前后空白）按 2 处理（trim 后仍是纯数字）', async () => {
    mockedGet.mockResolvedValueOnce({});
    await run(tasksCommand, ['task', 'list', '--page', ' 2 ']);
    expect(mockedGet).toHaveBeenCalledWith(
      '/tasks',
      expect.objectContaining({ page: 2 }),
    );
  });

  it('--page 9007199254740991（Number.MAX_SAFE_INTEGER）仍是合法安全整数', async () => {
    mockedGet.mockResolvedValueOnce({});
    await run(tasksCommand, ['task', 'list', '--page', '9007199254740991']);
    expect(mockedGet).toHaveBeenCalledWith(
      '/tasks',
      expect.objectContaining({ page: Number.MAX_SAFE_INTEGER }),
    );
  });

  // 决策「不本地猜 page-size 上限」的反证：artifact 此前在本地硬封顶 100，
  // 而服务端上限因端点而异（100/50/200）。101 必须照发，由服务端裁决；
  // 否则服务端允许 200 的端点会被 CLI 误拒。
  it('artifact list --page-size 101 → 不在本地拒绝，照发由服务端裁决', async () => {
    mockedGet.mockResolvedValueOnce({});
    await run(artifactCommand, ['artifact', 'list', '--page-size', '101']);
    expect(mockedGet).toHaveBeenCalledWith(
      '/artifacts',
      expect.objectContaining({ pageSize: 101 }),
    );
  });
});
