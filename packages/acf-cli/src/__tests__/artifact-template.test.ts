/** Route-level tests for `acf artifact` and `acf template` commands. */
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

// ESM 命名空间不可 spyOn（Cannot redefine property）⇒ 用 vi.mock 替换
// fs/promises 的 writeFile。写盘载荷仍需断言：捕获进可变状态。
const writeFileState = vi.hoisted(() => ({
  calls: [] as Array<{ dest: string; data: Buffer }>,
  failNext: null as Error | null,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    writeFile: async (dest: string, data: Uint8Array | string) => {
      if (writeFileState.failNext) {
        const err = writeFileState.failNext;
        writeFileState.failNext = null;
        throw err;
      }
      writeFileState.calls.push({
        dest: String(dest),
        data: Buffer.from(typeof data === 'string' ? data : data),
      });
      return undefined;
    },
  };
});

vi.mock('../client.js', () => ({
  get: vi.fn(),
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  formatApiError: (e: unknown) => String(e),
  classifyApiError: () => 'unknown',
}));

import { get, getRaw, post } from '../client.js';
import { artifactCommand } from '../commands/artifact.js';
import { templateCommand } from '../commands/template.js';

const mockedGet = vi.mocked(get);
const mockedGetRaw = vi.mocked(getRaw);
const mockedPost = vi.mocked(post);

async function run(rootName: string, factory: () => unknown, parts: string[]) {
  const { Command } = await import('commander');
  const program = new Command();
  program.addCommand(factory() as never);
  program.exitOverride();
  await program.parseAsync(['node', 'acf', rootName, ...parts], { from: 'node' });
}

beforeEach(() => {
  mockedGet.mockReset();
  mockedGetRaw.mockReset();
  mockedPost.mockReset();
  writeFileState.calls.length = 0;
  writeFileState.failNext = null;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

describe('acf artifact', () => {
  it('list --execution reads the per-execution manifest', async () => {
    mockedGet.mockResolvedValue([{ name: 'report.csv', size: 12 }]);
    await run('artifact', artifactCommand, ['list', '--execution', 'exec-1', '--json']);
    expect(mockedGet).toHaveBeenCalledWith('/tasks/executions/exec-1/artifacts');
  });

  it('list with filters reads the cross-execution index', async () => {
    mockedGet.mockResolvedValue({ items: [], total: 0 });
    await run('artifact', artifactCommand, [
      'list',
      '--task',
      'task-1',
      '--ext',
      'csv',
      '--mine',
      '--json',
    ]);
    expect(mockedGet).toHaveBeenCalledWith('/artifacts', {
      page: 1,
      pageSize: 20,
      taskId: 'task-1',
      applicationId: undefined,
      q: undefined,
      ext: 'csv',
      from: undefined,
      to: undefined,
      mine: 'true',
    });
  });

  it('preview uses the bounded JSON preview endpoint', async () => {
    mockedGet.mockResolvedValue({
      name: 'run.log',
      mimeType: 'text/plain',
      size: 3,
      truncated: false,
      kind: 'text',
      content: 'abc',
    });
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await run('artifact', artifactCommand, [
        'preview',
        'exec-1',
        'run.log',
        '--max-bytes',
        '1024',
      ]);
      expect(mockedGet).toHaveBeenCalledWith(
        '/tasks/executions/exec-1/artifacts/run.log/preview',
        { maxBytes: 1024 },
      );
      expect(write).toHaveBeenCalledWith('abc');
    } finally {
      write.mockRestore();
    }
  });

  it('download writes raw bytes and surfaces the sha256 header', async () => {
    mockedGetRaw.mockResolvedValue({
      data: new Uint8Array([1, 2, 3]),
      headers: { 'x-sha256': 'deadbeef' },
    });
    try {
      await run('artifact', artifactCommand, [
        'download',
        'exec-1',
        'report.csv',
        '-o',
        '/tmp/report.csv',
      ]);
      expect(mockedGetRaw).toHaveBeenCalledWith(
        '/tasks/executions/exec-1/artifacts/report.csv',
      );
      expect(writeFileState.calls).toEqual([
        { dest: '/tmp/report.csv', data: Buffer.from([1, 2, 3]) },
      ]);
    } finally {
      writeFileState.calls.length = 0;
    }
  });

  // R-AUDIT-CLI 报告项 C：本地写盘失败此前走 emitError 的 generic 分支
  //（exit 1），与同类 `task export -o` 的 UsageError（exit 2）不一致。
  // 本地文件层错误不是「服务端拒绝」，退出码必须能区分。
  it('download 本地写失败 → 用法错误码 2（与 task export -o 对齐），不是 1', async () => {
    mockedGetRaw.mockResolvedValue({ data: new Uint8Array([1]), headers: {} });
    writeFileState.failNext = new Error('EACCES: permission denied');
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(((...args: unknown[]) => {
      stderr.push(args.map((x) => String(x)).join(' '));
    }) as never);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    try {
      await expect(
        run('artifact', artifactCommand, [
          'download',
          'exec-1',
          'report.csv',
          '-o',
          '/tmp/report.csv',
        ]),
      ).rejects.toThrow(/process\.exit\(2\)/);
      expect(stderr.join('')).toContain('Cannot write artifact file');
      // 下载请求本身已经发出（服务端成功、本地落盘失败），不是「请求没发」。
      expect(mockedGetRaw).toHaveBeenCalledWith(
        '/tasks/executions/exec-1/artifacts/report.csv',
      );
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});

describe('acf template', () => {
  it('list reads /task-templates', async () => {
    mockedGet.mockResolvedValue([{ id: 't1', key: 'backup', name: 'Backup' }]);
    await run('template', templateCommand, ['list', '--json']);
    expect(mockedGet).toHaveBeenCalledWith('/task-templates');
  });

  it('use instantiates with name taking precedence over --body', async () => {
    mockedPost.mockResolvedValue({ id: 'task-1', name: 'nightly', status: 'paused' });
    await run('template', templateCommand, [
      'use',
      'tpl-1',
      '--name',
      'nightly',
      '--body',
      '{"name":"ignored","params":{"KEY":"v"}}',
      '--json',
    ]);
    expect(mockedPost).toHaveBeenCalledWith('/task-templates/tpl-1/instantiate', {
      params: { KEY: 'v' },
      name: 'nightly',
    });
  });

  // R-AUDIT-CLI：parseJsonObject 抛的是 UsageError（本地用法错误，码 2），
  // 但它此前在 action 的 try/catch 之外，逃到 index.ts 的兜底 catch 后
  // 被当作 generic Error 以码 1 退出。本用例是修复的反证：必须码 2、不发请求。
  it('use --body 坏 JSON → 用法错误码 2（不是 1），请求不发出', async () => {
    const stderr: string[] = [];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(((...args: unknown[]) => {
      stderr.push(args.map((x) => String(x)).join(' '));
    }) as never);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    try {
      await expect(
        run('template', templateCommand, ['use', 'tpl-1', '--name', 'nightly', '--body', '{bad}']),
      ).rejects.toThrow(/process\.exit\(2\)/);
      expect(stderr.join('')).toContain('Invalid --body JSON');
      expect(mockedPost).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});
