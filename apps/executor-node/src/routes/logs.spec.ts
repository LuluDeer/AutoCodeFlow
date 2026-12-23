import request from 'supertest';
import express from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';

// Mock dependencies before importing the router
jest.mock('fs');
jest.mock('../config', () => ({
  config: {
    workDir: '/tmp/test-workdir',
    maxConcurrentTasks: 10,
    appName: 'test-executor',
    executorAddress: 'localhost:8002',
  },
}));
jest.mock('../logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../file-logger', () => ({ getPinnedLogFilePath: jest.fn() }));

import { logsRouter, getExecutorAuthToken } from './logs';
import { getPinnedLogFilePath } from '../file-logger';
// A3（kill/logs 契约化）：真实出参用生成的 schema 现校验
import { LogsResponseSchema } from '../generated/protocol.schemas';

const mockFs = fs as jest.Mocked<typeof fs>;
// 路由用 path.resolve(path.join(config.workDir, 'logs')) 生成 logsBase：Windows 上
// 会带盘符（如 D:\tmp\test-workdir\logs）。夹具必须用同样的 path.resolve 才能
// 与实现一致（POSIX 上两者等价）。
const LOGS_BASE = path.resolve('/tmp/test-workdir/logs');
const mockPinnedLogFilePath = getPinnedLogFilePath as jest.MockedFunction<
  typeof getPinnedLogFilePath
>;

// LOG-02: the router streams via fs.createReadStream — feed it a real stream
// built from the mock content instead of mocking readFileSync.
function mockLogFile(content: string) {
  (mockFs.createReadStream as jest.Mock).mockImplementation(() =>
    Readable.from([content]),
  );
}

// ---------------------------------------------------------------------------
// Helper apps
// ---------------------------------------------------------------------------
const TEST_TOKEN = 'test-secret-token';

// App without auth middleware — the /api/* Bearer gate is verifyToken
// (middleware/auth.ts), exercised in its own spec; the logs route itself is
// tested here without auth.
const appNoAuth = express();
appNoAuth.use(express.json());
appNoAuth.use('/api', logsRouter);

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.EXECUTOR_SHARED_TOKEN;
  delete process.env.EXECUTOR_SECRET;
  // R35 / N4 残余：路由先 O_NOFOLLOW 原子打开 fd 再读。automock 的 openSync 默认
  // 返回 undefined —— 给一个假 fd；fstatSync 保持 undefined → 走 fd 版 readline
  // 降级（仍然用同一个 fd，不按路径重开）。closeSync 的 automock 是 noop。
  (mockFs.openSync as jest.Mock).mockReset();
  (mockFs.openSync as jest.Mock).mockReturnValue(3);
  (mockFs.fstatSync as jest.Mock).mockReset();
  (mockFs.closeSync as jest.Mock).mockReset();
  (mockFs.existsSync as jest.Mock).mockReturnValue(false);
  // N4: 路由改为 realpathSync + path.relative 判定。这个替身默认让
  // `existsSync(p) === true` 的路径 realpath 成自身（目录下没有软链），
  // 不存在时抛 ENOENT —— 与真实 fs 语义一致；软链用例在测试内覆盖映射。
  (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: fs.PathLike) => {
    const target = String(p);
    if (!(mockFs.existsSync as jest.Mock)(target)) {
      throw Object.assign(
        new Error(`ENOENT: no such file or directory, realpath '${target}'`),
        { code: 'ENOENT' },
      );
    }
    return target;
  });
  mockPinnedLogFilePath.mockReturnValue(undefined);
});

afterEach(() => {
  delete process.env.EXECUTOR_SHARED_TOKEN;
  delete process.env.EXECUTOR_SECRET;
});

// ---------------------------------------------------------------------------
// getExecutorAuthToken — token source resolution (live code, used by /health).
// The former legacy logs-route Bearer middleware checks are covered against the
//现役 gate verifyToken in middleware/auth.spec.ts.
// ---------------------------------------------------------------------------
describe('getExecutorAuthToken', () => {
  it('prefers EXECUTOR_SHARED_TOKEN over legacy EXECUTOR_SECRET', () => {
    process.env.EXECUTOR_SHARED_TOKEN = TEST_TOKEN;
    process.env.EXECUTOR_SECRET = 'legacy-secret-token';
    expect(getExecutorAuthToken()).toBe(TEST_TOKEN);
  });

  it('falls back to legacy EXECUTOR_SECRET when the shared token is unset', () => {
    delete process.env.EXECUTOR_SHARED_TOKEN;
    process.env.EXECUTOR_SECRET = 'legacy-secret-token';
    expect(getExecutorAuthToken()).toBe('legacy-secret-token');
  });

  it('returns empty string when no token is configured (dev mode)', () => {
    delete process.env.EXECUTOR_SHARED_TOKEN;
    delete process.env.EXECUTOR_SECRET;
    // config mock for this spec carries no `token`, so the getter bottoms out.
    expect(getExecutorAuthToken()).toBe('');
  });
});

// ---------------------------------------------------------------------------
// GET /api/logs/:executionId
// ---------------------------------------------------------------------------
describe('GET /api/logs/:executionId', () => {
  it('returns 400 for path-traversal executionId (../etc)', async () => {
    const res = await request(appNoAuth).get('/api/logs/..%2Fetc');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 executionId/);
  });

  it('returns 400 for executionId containing path separators', async () => {
    // Use a double-encoded slash that resolves to a sub-path after basename
    const res = await request(appNoAuth).get('/api/logs/sub%2Ftraversal');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/无效的 executionId/);
  });

  it('returns 400 for empty executionId (dot segment)', async () => {
    // Express will normalize '/api/logs/.' to '/api/logs' — send a crafted header instead
    // Testing the basename guard with a single dot value via a path that reaches the handler
    const res = await request(appNoAuth).get('/api/logs/%2E');
    // Express may 400 itself or our guard returns 400
    expect([400, 404]).toContain(res.status);
  });

  it('returns 404 when log file does not exist', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(false);

    const res = await request(appNoAuth).get('/api/logs/exec-missing');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
  });

  it('returns 200 with lines, totalLines and hasMore on success', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('line1\nline2\nline3\n');

    const res = await request(appNoAuth).get('/api/logs/exec-ok');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['line1', 'line2', 'line3']);
    expect(res.body.totalLines).toBe(3);
    expect(res.body.hasMore).toBe(false);
  });

  it('returns only lines from fromLine onwards', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('a\nb\nc\nd\n');

    const res = await request(appNoAuth).get('/api/logs/exec-from?fromLine=2');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['c', 'd']);
    expect(res.body.totalLines).toBe(4);
  });

  it('honors the limit parameter and reports hasMore for further pages', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('a\nb\nc\nd\n');

    const res = await request(appNoAuth).get('/api/logs/exec-limit?limit=2');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['a', 'b']);
    expect(res.body.totalLines).toBe(4);
    expect(res.body.hasMore).toBe(true);

    // Last page has no more lines
    const last = await request(appNoAuth).get('/api/logs/exec-limit?fromLine=2&limit=2');
    expect(last.body.lines).toEqual(['c', 'd']);
    expect(last.body.hasMore).toBe(false);
  });

  it('falls back to the default limit for invalid limit input', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('a\nb\nc\n');

    const res = await request(appNoAuth).get('/api/logs/exec-badlimit?limit=abc');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['a', 'b', 'c']);
    expect(res.body.hasMore).toBe(false);
  });

  it('clamps huge limit values to the admin backfill page size', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile(
      Array.from({ length: 2100 }, (_, i) => `line${i}`).join('\n') + '\n',
    );

    const res = await request(appNoAuth).get('/api/logs/exec-huge?limit=99999');
    expect(res.status).toBe(200);
    expect(res.body.lines).toHaveLength(2000);
    expect(res.body.totalLines).toBe(2100);
    expect(res.body.hasMore).toBe(true);
  });

  it('returns 200 with empty lines array when fromLine exceeds total', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('only-one\n');

    const res = await request(appNoAuth).get('/api/logs/exec-overflow?fromLine=99');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([]);
    expect(res.body.totalLines).toBe(1);
  });

  it('reassembles lines split across stream chunks (streaming path)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.createReadStream as jest.Mock).mockImplementation(() =>
      Readable.from(['line1\nli', 'ne2\nline3\n']),
    );

    const res = await request(appNoAuth).get('/api/logs/exec-chunks?fromLine=1&limit=1');
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['line2']);
    expect(res.body.totalLines).toBe(3);
    expect(res.body.hasMore).toBe(true);
  });

  it('returns 500 when the log stream fails (open race / read error)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.createReadStream as jest.Mock).mockImplementation(() => {
      const failing = new Readable({ read() {} });
      failing.destroy(new Error('stream boom'));
      return failing;
    });

    const res = await request(appNoAuth).get('/api/logs/exec-error');
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/读取日志文件失败/);
    // 已打开的 fd 在 finally 里关闭（流读失败不是 open 失败）。
    expect(mockFs.closeSync).toHaveBeenCalledWith(3);
  });

  // -------------------------------------------------------------------------
  // R35 / N4 残余：realpath 闸之后用 O_NOFOLLOW 原子打开 fd，之后只从该 fd 读。
  // -------------------------------------------------------------------------
  it('opens with O_NOFOLLOW and falls back to fd-based readline when fstat is unavailable', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('line1\n');

    const res = await request(appNoAuth).get('/api/logs/exec-fd-fallback');

    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['line1']);
    const expectedFlags =
      fs.constants.O_RDONLY |
      (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
    expect(mockFs.openSync).toHaveBeenCalledWith(
      path.resolve(LOGS_BASE, 'exec-fd-fallback.log'),
      expectedFlags,
    );
    // fstatSync automock 默认 undefined → 必须回落**同一 fd** 的 readline（不是按路径重开）。
    const streamCall = (mockFs.createReadStream as jest.Mock).mock.calls[0];
    expect(streamCall[0]).toBe('');
    expect(streamCall[1]).toEqual(
      expect.objectContaining({ fd: 3, autoClose: false, encoding: 'utf-8' }),
    );
    expect(mockFs.closeSync).toHaveBeenCalledWith(3);
  });

  it('returns 404 when open fails with ELOOP (final component swapped to a symlink)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.openSync as jest.Mock).mockImplementation(() => {
      throw Object.assign(new Error('ELOOP: too many symbolic links encountered'), { code: 'ELOOP' });
    });

    const res = await request(appNoAuth).get('/api/logs/exec-eloop');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
    expect(mockFs.closeSync).not.toHaveBeenCalled();
  });

  it.each(['ENOENT', 'ENOTDIR'])('returns 404 when open fails with %s', async (code) => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.openSync as jest.Mock).mockImplementation(() => {
      throw Object.assign(new Error(`${code}: open failed`), { code });
    });

    const res = await request(appNoAuth).get(`/api/logs/exec-open-${code.toLowerCase()}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  it('returns 500 when open fails with a non-missing errno (EACCES)', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.openSync as jest.Mock).mockImplementation(() => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });

    const res = await request(appNoAuth).get('/api/logs/exec-open-eacces');

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/读取日志文件失败/);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  it('returns 404 and closes the fd when fstat says it is not a regular file', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    (mockFs.fstatSync as jest.Mock).mockReturnValue({ isFile: () => false });

    const res = await request(appNoAuth).get('/api/logs/exec-not-regular');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(mockFs.closeSync).toHaveBeenCalledWith(3);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // N4: 物理路径包含性。logs/<dateDir> 或 pinned / flat 路径可以是**已存在的
  // 软链**；纯字符串 `startsWith(logsBase + sep)` 对它们恒真，realpath 后才
  // 能看出真实目标已逃出 logsBase。以下三条旧实现分别返回 200 / 200 / 200。
  // -------------------------------------------------------------------------
  it('rejects a dated-directory symlink that resolves outside logsBase', async () => {
    const base = LOGS_BASE;
    const candidate = path.join(base, '2026-01-01', 'exec-symlink.log');
    const outside = path.resolve('/tmp/outside/exec-symlink.log');
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) =>
      [base, candidate].includes(String(p)),
    );
    (mockFs.readdirSync as jest.Mock).mockReturnValue(['2026-01-01']);
    (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: fs.PathLike) => {
      const target = String(p);
      if (target === base) return base;
      if (target === candidate) return outside;
      throw Object.assign(new Error(`ENOENT: realpath '${target}'`), {
        code: 'ENOENT',
      });
    });
    mockLogFile('TOP SECRET OUTSIDE\n');

    const res = await request(appNoAuth).get('/api/logs/exec-symlink');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    // 关键：拒绝发生在读取之前——绝不能让越界文件被 pageLogLines 打开。
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  it('rejects a pinned log path that resolves outside logsBase', async () => {
    const base = LOGS_BASE;
    const pinned = path.resolve('/tmp/outside/pinned.log');
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) =>
      [base, pinned].includes(String(p)),
    );
    (mockFs.readdirSync as jest.Mock).mockReturnValue([]);
    (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: fs.PathLike) => {
      const target = String(p);
      if (target === base || target === pinned) return target;
      throw Object.assign(new Error(`ENOENT: realpath '${target}'`), {
        code: 'ENOENT',
      });
    });
    mockPinnedLogFilePath.mockReturnValue(pinned);
    mockLogFile('TOP SECRET OUTSIDE\n');

    const res = await request(appNoAuth).get('/api/logs/exec-pinned-escape');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  it('rejects a flat log path that resolves outside logsBase', async () => {
    const base = LOGS_BASE;
    const direct = path.join(base, 'exec-flat.log');
    const outside = path.resolve('/tmp/outside/exec-flat.log');
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) =>
      [base, direct].includes(String(p)),
    );
    (mockFs.readdirSync as jest.Mock).mockReturnValue([]);
    (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: fs.PathLike) => {
      const target = String(p);
      if (target === base) return base;
      if (target === direct) return outside;
      throw Object.assign(new Error(`ENOENT: realpath '${target}'`), {
        code: 'ENOENT',
      });
    });
    mockLogFile('TOP SECRET OUTSIDE\n');

    const res = await request(appNoAuth).get('/api/logs/exec-flat');

    expect(res.status).toBe(404);
    expect(mockFs.createReadStream).not.toHaveBeenCalled();
  });

  it('still serves a pinned path that resolves inside logsBase (no over-blocking)', async () => {
    const base = LOGS_BASE;
    const pinned = path.join(base, '2026-01-01', 'exec-pinned-ok.log');
    (mockFs.existsSync as jest.Mock).mockImplementation((p: fs.PathLike) =>
      [base, pinned].includes(String(p)),
    );
    (mockFs.readdirSync as jest.Mock).mockReturnValue([]);
    (mockFs.realpathSync as unknown as jest.Mock).mockImplementation((p: fs.PathLike) => {
      const target = String(p);
      if (target === base || target === pinned) return target;
      throw Object.assign(new Error(`ENOENT: realpath '${target}'`), {
        code: 'ENOENT',
      });
    });
    mockPinnedLogFilePath.mockReturnValue(pinned);
    mockLogFile('pinned line\n');

    const res = await request(appNoAuth).get('/api/logs/exec-pinned-ok');

    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['pinned line']);
  });

  // A3 反证有牙：真实出参必须被**生成的** LogsResponse 接受（字段改名/缺字段
  // /类型漂移立即红）；strict 模式还必须拒绝未声明的额外键。
  it('every success page conforms to the generated LogsResponse schema', async () => {
    (mockFs.existsSync as jest.Mock).mockReturnValue(true);
    mockLogFile('a\nb\nc\nd\n');

    const res = await request(appNoAuth).get('/api/logs/exec-contract?fromLine=1&limit=2');
    expect(res.status).toBe(200);
    expect(LogsResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it('generated LogsResponse is strict (rejects an undeclared extra key)', () => {
    expect(
      LogsResponseSchema.safeParse({ lines: [], totalLines: 0, hasMore: false, stray: 1 }).success,
    ).toBe(false);
  });
});
