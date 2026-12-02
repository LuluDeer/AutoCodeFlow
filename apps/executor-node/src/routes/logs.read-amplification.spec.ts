/**
 * Round 4 task-21：**路由层**读放大护栏。
 *
 * `log-page-index.spec.ts` 直接测索引模块；本文件走真实 express 路由 + 真实
 * 文件系统，钉住「`routes/logs.ts` 的 `pageLogLines` 必须走索引路径」。若路由
 * 回退成整文件 readline 扫描（修复前的实现），本文件立刻红——这正是反证用的
 * 那一条。
 *
 * 度量方式：包一层 `fs.createReadStream` 累计真实读到的字节数。
 */
import express from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';

let mockWorkDir = '';

let mockCreateReadStream: typeof fs.createReadStream | null = null;

jest.mock('fs', () => {
  const actual = jest.requireActual('fs') as typeof fs;
  return new Proxy(actual, {
    get(target, prop) {
      if (prop === 'createReadStream' && mockCreateReadStream) return mockCreateReadStream;
      return Reflect.get(target, prop);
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

import { logsRouter } from './logs';
import { resetLogPageIndexForTest } from '../log-page-index';

const app = express();
app.use('/api', logsRouter);

let dir: string;
let bytesRead = 0;
let readStarts: number[] = [];

beforeEach(() => {
  resetLogPageIndexForTest();
  dir = realFs.mkdtempSync(path.join(os.tmpdir(), 'acf-logs-route-'));
  mockWorkDir = dir;
  bytesRead = 0;
  readStarts = [];
  mockCreateReadStream = ((file: fs.PathLike, opts?: any) => {
    readStarts.push(typeof opts?.start === 'number' ? opts.start : 0);
    const stream = realFs.createReadStream(file as any, opts as any);
    stream.on('data', (chunk: Buffer | string) => {
      bytesRead += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    });
    return stream;
  }) as typeof fs.createReadStream;
});

afterEach(() => {
  mockCreateReadStream = null;
  realFs.rmSync(dir, { recursive: true, force: true });
});

/** node 侧日志布局：`<workDir>/logs/<YYYY-MM-DD>/<executionId>.log`。 */
function seedLog(executionId: string, lineCount: number): { file: string; size: number } {
  const execDir = path.join(dir, 'logs', '2026-06-15');
  realFs.mkdirSync(execDir, { recursive: true });
  const line = 'x'.repeat(56) + ' padding line content\n';
  const content = line.repeat(lineCount);
  const file = path.join(execDir, `${executionId}.log`);
  realFs.writeFileSync(file, content);
  return { file, size: Buffer.byteLength(content) };
}

describe('GET /api/logs/:executionId 的读放大', () => {
  it('翻页不再整文件扫描：后续每页读取量与文件大小无关', async () => {
    const executionId = 'exec-route-big';
    const { size } = seedLog(executionId, 120_000); // ~9MB
    expect(size).toBeGreaterThan(8 * 1024 * 1024);

    const first = await request(app).get(`/api/logs/${executionId}?limit=2000`);
    expect(first.status).toBe(200);
    expect(first.body.totalLines).toBe(120_000);
    // 首建索引：一次顺序扫描（≈文件大小）。
    expect(bytesRead).toBeLessThan(size * 1.2);

    bytesRead = 0;
    readStarts = [];
    const mid = await request(app).get(`/api/logs/${executionId}?fromLine=60000&limit=2000`);
    const tail = await request(app).get(`/api/logs/${executionId}?fromLine=118000&limit=2000`);
    expect(mid.status).toBe(200);
    expect(tail.status).toBe(200);
    expect(mid.body.lines).toHaveLength(2000);
    expect(tail.body.totalLines).toBe(120_000);

    // 两页合计远小于文件；单页上界 = 检查点窗口 + 页内行 + 一个读块。
    expect(bytesRead / 2).toBeLessThan(size / 20);
    // 关键判据（反证点）：读取起点必须不是 0 —— 说明没有从头重扫。
    expect(readStarts.some((s) => s > 0)).toBe(true);
  });

  it('小文件与分页边界语义不受索引影响（与契约向量同判）', async () => {
    const executionId = 'exec-route-small';
    const execDir = path.join(dir, 'logs', '2026-06-15');
    realFs.mkdirSync(execDir, { recursive: true });
    realFs.writeFileSync(path.join(execDir, `${executionId}.log`), 'a\r\nb\r\n\r\nc');

    const res = await request(app).get(`/api/logs/${executionId}`);
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual(['a', 'b', '', 'c']);
    expect(res.body.totalLines).toBe(4);
    expect(res.body.hasMore).toBe(false);
  });
});
