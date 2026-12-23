/**
 * R35 / sec-logs-toctou（N4 残余）：`/api/logs/:executionId` 的 realpath→open
 * 窗口收口的**真实文件系统**用例。
 *
 * 不用 `jest.mock('fs')` 全量 automock，而是照 `logs.read-amplification.spec.ts`
 * 的 Proxy 手法在真实 fs 上按用例包一层（记录 createReadStream/openSync、模拟
 * realpath 之后被换文件）。覆盖：
 *   · dateDir / pinned / flat 三条候选都汇入同一 safe-open，正常 200；
 *   · realpath 闸通过后、open 之前把目标换成指向外部的 symlink → 404，且
 *     createReadStream 一次都没被调用；
 *   · open 之后把路径换成另一个文件，读到的仍是原 fd 的内容（fd pin）；
 *   · 直接对 symlink 路径 safeOpenLogFile：O_NOFOLLOW 内核拒绝；
 *   · 模拟 Windows（O_NOFOLLOW undefined）：flags 退化为 O_RDONLY 且不崩；
 *   · fstat 不可用时回落**同一 fd** 的 readline（真实 fs 版）。
 */
import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

let mockWorkDir = '';
let mockCreateReadStream: typeof fs.createReadStream | null = null;
let mockRealpathSync: typeof fs.realpathSync | null = null;
let mockOpenSync: typeof fs.openSync | null = null;
let mockFstatSync: typeof fs.fstatSync | null = null;
let mockConstants: typeof fs.constants | null = null;

let createReadStreamCalls = 0;
let streamCalls: Array<{ file: unknown; options: any }> = [];
let openFlags: number[] = [];
let afterOpenHook: ((file: string, fd: number) => void) | null = null;

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof fs;
  // 以空对象作 Proxy target：`fs.constants` 在真实 module 上是 non-writable /
  // non-configurable，直接代理 actual 会被 Proxy invariant 限制，TS 的
  // __importStar 也会把 constants 拷成固定值（get trap 看不到）。空 target +
  // 可写 descriptor 让所有 fs 属性都通过动态 getter 读取（Windows 模拟用）。
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get(_target, prop) {
      if (prop === 'createReadStream' && mockCreateReadStream) return mockCreateReadStream;
      if (prop === 'realpathSync' && mockRealpathSync) return mockRealpathSync;
      if (prop === 'openSync' && mockOpenSync) return mockOpenSync;
      if (prop === 'fstatSync' && mockFstatSync) return mockFstatSync;
      if (prop === 'constants' && mockConstants) return mockConstants;
      return Reflect.get(actual, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(actual);
    },
    getOwnPropertyDescriptor(_target, prop) {
      const descriptor = Object.getOwnPropertyDescriptor(actual, prop);
      if (!descriptor) return undefined;
      return {
        enumerable: descriptor.enumerable,
        configurable: true,
        writable: true,
        value: Reflect.get(actual, prop),
      };
    },
    has(_target, prop) {
      return Reflect.has(actual, prop);
    },
  });
});

jest.mock('../config', () => ({
  config: {
    get workDir() {
      return mockWorkDir;
    },
    executorAddress: 'localhost:8002',
    appName: 'test-executor',
  },
}));

jest.mock('../logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const realFs = jest.requireActual('fs') as typeof fs;

import { logsRouter, safeOpenLogFile } from './logs';
import { resetLogPageIndexForTest } from '../log-page-index';
import { pinLogFilePath, unpinLogFilePath } from '../file-logger';

const app = express();
app.use('/api', logsRouter);

let dir: string;
let logsDir: string;

beforeEach(() => {
  resetLogPageIndexForTest();
  // macOS 的 os.tmpdir() 是 /var/...（到 /private/var 的软链）；canonical 化后
  // realpathSync(candidate) === candidate，open 钩子比较路径才稳定。
  dir = realFs.realpathSync(realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-logs-safe-open-')));
  mockWorkDir = dir;
  logsDir = path.join(dir, 'logs');
  createReadStreamCalls = 0;
  streamCalls = [];
  openFlags = [];
  afterOpenHook = null;
  mockRealpathSync = null;
  mockFstatSync = null;
  mockConstants = null;
  mockCreateReadStream = ((file: fs.PathLike, options?: any) => {
    createReadStreamCalls += 1;
    streamCalls.push({ file, options });
    return realFs.createReadStream(file as any, options);
  }) as typeof fs.createReadStream;
  mockOpenSync = ((...args: any[]) => {
    openFlags.push(args[1] as number);
    const fd = (realFs.openSync as (...a: any[]) => number)(...args);
    afterOpenHook?.(String(args[0]), fd);
    return fd;
  }) as typeof fs.openSync;
});

afterEach(() => {
  mockCreateReadStream = null;
  mockRealpathSync = null;
  mockOpenSync = null;
  mockFstatSync = null;
  mockConstants = null;
  afterOpenHook = null;
  realFs.rmSync(dir, { recursive: true, force: true });
});

function seedDatedLog(executionId: string, content: string, dateDir = '2026-06-15'): string {
  const execDir = path.join(logsDir, dateDir);
  realFs.mkdirSync(execDir, { recursive: true });
  const file = path.join(execDir, `${executionId}.log`);
  realFs.writeFileSync(file, content);
  return file;
}

function seedOutside(name: string, content: string): string {
  const outsideDir = path.join(dir, 'outside');
  realFs.mkdirSync(outsideDir, { recursive: true });
  const file = path.join(outsideDir, name);
  realFs.writeFileSync(file, content);
  return file;
}

/** 所有流都必须是以 fd 读（path 传 ''），不是按路径重开。 */
function expectBorrowedFdStreams(): void {
  expect(streamCalls.length).toBeGreaterThan(0);
  for (const call of streamCalls) {
    expect(call.file).toBe('');
    expect(typeof call.options?.fd).toBe('number');
    expect(call.options?.autoClose).toBe(false);
  }
}

describe('R35 safe-open：dateDir / pinned / flat 三条候选都走同一 fd 读', () => {
  it('dateDir 日志：200 且分页结果不变', async () => {
    seedDatedLog('exec-dated', 'a\nb\nc\n');

    const res = await request(app).get('/api/logs/exec-dated?fromLine=1&limit=1');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ lines: ['b'], totalLines: 3, hasMore: true });
    expectBorrowedFdStreams();
  });

  it('pinned 路径：优先于日期扫描命中，200 且走 fd 读', async () => {
    const id = 'exec-pinned';
    const pinned = pinLogFilePath(id, new Date('2020-01-01T00:00:00Z'));
    realFs.writeFileSync(pinned, 'pinned line\n');
    // 更新的日期分片里放一个同 id、不同内容的文件：没有 pin 优先就会读到它。
    seedDatedLog(id, 'dated line\n', '2026-06-15');
    try {
      const res = await request(app).get(`/api/logs/${id}`);

      expect(res.status).toBe(200);
      expect(res.body.lines).toEqual(['pinned line']);
      expectBorrowedFdStreams();
    } finally {
      unpinLogFilePath(id);
    }
  });

  it('flat 路径：200 且走 fd 读', async () => {
    realFs.mkdirSync(logsDir, { recursive: true });
    realFs.writeFileSync(path.join(logsDir, 'exec-flat.log'), 'flat line\n');

    const res = await request(app).get('/api/logs/exec-flat');

    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['flat line']);
    expectBorrowedFdStreams();
  });
});

describe('R35 safe-open：TOCTOU 与 fd pin（真实 FS）', () => {
  it('realpath 闸通过后、open 前被换成外部 symlink：404、不读、不泄漏外部内容', async () => {
    const id = 'exec-race';
    const candidate = seedDatedLog(id, 'ORIGINAL INSIDE\n');
    const outside = seedOutside('race-secret.log', 'EXTERNAL_SECRET_RACE\n');
    let swapped = false;
    mockRealpathSync = ((p: fs.PathLike, ...args: any[]) => {
      const resolved = (realFs.realpathSync as (...a: any[]) => string)(p, ...args);
      if (String(p) === candidate && !swapped) {
        swapped = true;
        // realpath 闸已经看到「在 logsBase 内」；在路由 open 之前把路径换掉。
        realFs.unlinkSync(candidate);
        realFs.symlinkSync(outside, candidate);
      }
      return resolved;
    }) as typeof fs.realpathSync;

    const res = await request(app).get(`/api/logs/${id}`);

    expect(swapped).toBe(true);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(JSON.stringify(res.body)).not.toContain('EXTERNAL_SECRET_RACE');
    expect(createReadStreamCalls).toBe(0);
    expect(streamCalls).toHaveLength(0);
  });

  // POSIX 专属：renameSync 覆盖已打开文件在 Windows 上会因文件被占用而抛
  // EPERM/EACCES（导致路由 500）。这里测的是 POSIX 的 fd 语义，不是产品缺陷；
  // Windows 上跳过本例，断言原样保留（不删断言、不降级）。
  (process.platform === 'win32' ? it.skip : it)(
    'fd pin：open 之后路径被换成另一个文件，读到的仍是原 fd 的内容',
    async () => {
      const id = 'exec-fdpin';
      const candidate = seedDatedLog(id, 'ORIGINAL VIA FD\n');
      const replacement = path.join(dir, 'replacement.log');
      realFs.writeFileSync(replacement, 'REPLACEMENT PATH CONTENT\n');
      let swapped = false;
      let openedFd = -1;
      afterOpenHook = (file, fd) => {
        if (file === candidate && !swapped) {
          swapped = true;
          openedFd = fd;
          // open 已经拿到原 inode 的 fd；此时用另一个文件原子替换路径。
          realFs.renameSync(replacement, candidate);
        }
      };

      const res = await request(app).get(`/api/logs/${id}`);

      expect(swapped).toBe(true);
      expect(res.status).toBe(200);
      expect(res.body.lines).toEqual(['ORIGINAL VIA FD']);
      expect(res.body.totalLines).toBe(1);
      // 路径现在确实指向另一份内容（证明不是路径碰巧没换）。
      expect(realFs.readFileSync(candidate, 'utf-8')).toBe('REPLACEMENT PATH CONTENT\n');
      // 所有 chunk 读取用的都是 open 得到的那个 fd。
      expect(streamCalls.length).toBeGreaterThan(0);
      for (const call of streamCalls) {
        expect(call.options?.fd).toBe(openedFd);
      }
      expectBorrowedFdStreams();
    },
  );

  it('直接对 symlink 路径 safeOpenLogFile：O_NOFOLLOW 内核拒绝（ELOOP→not-found）', () => {
    const target = path.join(dir, 'target.log');
    realFs.writeFileSync(target, 'target\n');
    const link = path.join(dir, 'link.log');
    realFs.symlinkSync(target, link);

    const opened = safeOpenLogFile(link, dir);

    expect(opened.ok).toBe(false);
    if (!opened.ok) expect(opened.reason).toBe('not-found');
    if (typeof realFs.constants.O_NOFOLLOW === 'number') {
      // POSIX：这是 open(2) 的 ELOOP（不是靠 lstat 预检），flags 带 O_NOFOLLOW。
      expect(openFlags).toHaveLength(1);
      expect(openFlags[0]).toBe(realFs.constants.O_RDONLY | realFs.constants.O_NOFOLLOW);
    }
  });

  it('O_NOFOLLOW undefined（Windows 路径）：flags 只有 O_RDONLY，post-open 校验后仍 200', async () => {
    const id = 'exec-win';
    seedDatedLog(id, 'win line\n');
    mockConstants = {
      ...realFs.constants,
      O_NOFOLLOW: undefined,
    } as unknown as typeof fs.constants;

    const res = await request(app).get(`/api/logs/${id}`);

    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['win line']);
    expect(openFlags.length).toBeGreaterThan(0);
    expect(openFlags.every((flags) => flags === realFs.constants.O_RDONLY)).toBe(true);
    expectBorrowedFdStreams();
  });

  it('fstat 不可用时：回落到同一 fd 的 readline（真实 fs，仍 200）', async () => {
    const id = 'exec-fstat-fallback';
    seedDatedLog(id, 'fallback a\nfallback b\n');
    mockFstatSync = (() => undefined) as unknown as typeof fs.fstatSync;

    const res = await request(app).get(`/api/logs/${id}`);

    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['fallback a', 'fallback b']);
    expectBorrowedFdStreams();
    // readline 降级也只传 fd/encoding（path 为 ''），没有按路径重开。
    expect(streamCalls.some((c) => c.options?.encoding === 'utf-8')).toBe(true);
  });

  it('目录（非普通文件）经 fstat 校验后 404 且不读', async () => {
    const id = 'exec-dir';
    realFs.mkdirSync(path.join(logsDir, '2026-06-15', `${id}.log`), { recursive: true });

    const res = await request(app).get(`/api/logs/${id}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/日志文件不存在/);
    expect(createReadStreamCalls).toBe(0);
  });
});
