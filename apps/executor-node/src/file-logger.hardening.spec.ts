/**
 * 第十一轮④⑤：file-logger 加固单测。
 *
 * ④ flushLogs 轮次/时间预算 + 停机超时；
 * ⑤ 日志目录（logs/ 与按日期子目录）创建时 0700，且升级前 0755 旧目录被收紧。
 *
 * 独立文件原因：file-logger.spec.ts 已 616 条非注释行，继续堆加固用例会逼近
 * 600 行 warn / 900 行 error 的体量阈值；本文件只覆盖本轮新增行为。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type FileLoggerModule = typeof import('./file-logger');

jest.mock('./logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

function loadModule(workDir: string): FileLoggerModule {
  jest.resetModules();
  jest.mock('./config', () => ({
    config: {
      workDir,
      logRetentionDays: 7,
      logFlushMaxRounds: 8,
      logFlushTimeBudgetMs: 2_000,
      logFlushShutdownTimeoutMs: 5_000,
    },
  }));
  return require('./file-logger') as FileLoggerModule;
}

const FIXED_NOW = new Date('2026-06-15T12:00:00.000Z');

describe('flushLogs 轮次/时间预算（第十一轮④）', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-budget-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('maxRounds 上限：单次 flush 只处理 N 轮，剩余内容留给下一次且不丢', async () => {
    const writes: string[] = [];
    let injected = false;
    const appendSpy = jest.spyOn(fs.promises, 'appendFile');
    appendSpy.mockImplementation((async (_file: unknown, data: unknown) => {
      writes.push(String(data));
      // 模拟「生产者持续 append」：第一轮写盘期间又追加一行到 pendingWrites。
      if (!injected) {
        injected = true;
        fl.appendLog('exec-flood', 'late');
      }
    }) as any);

    fl.appendLog('exec-flood', 'early');
    // 旧实现 while(pendingWrites.size>0) 会继续处理 'late' 并再触发生产者……
    // 这里用 maxRounds=1 证明「到轮次上限即返回」。
    await fl.flushLogs({ maxRounds: 1 });
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(writes).toEqual(['early\n']);

    // 剩余内容仍留在内存缓冲，下一次 flush 完整落盘（不丢数据）。
    await fl.flushLogs();
    expect(writes).toEqual(['early\n', 'late\n']);
  });

  it('timeBudget 上限：慢写盘超过预算后停止本轮，剩余内容下次继续', async () => {
    const writes: string[] = [];
    let clock = 0;
    const appendSpy = jest.spyOn(fs.promises, 'appendFile');
    appendSpy.mockImplementation((async (_file: unknown, data: unknown) => {
      writes.push(String(data));
      clock += 150; // 模拟一次慢写（NFS/磁盘抖动）
      if (writes.length === 1) fl.appendLog('exec-slow', 'second');
    }) as any);

    fl.appendLog('exec-slow', 'first');
    await fl.flushLogs({
      maxRounds: 100,
      timeBudgetMs: 100,
      now: () => clock,
    });
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(writes).toEqual(['first\n']);

    await fl.flushLogs({ maxRounds: 100, timeBudgetMs: 10_000, now: () => clock });
    expect(writes).toEqual(['first\n', 'second\n']);
  });

  it('flushLogsWithTimeout：病态写盘（永不 settle）超时返回 false 并 warn，不永久拖住停机', async () => {
    jest.spyOn(fs.promises, 'appendFile').mockImplementation(
      () => new Promise<void>(() => { /* never settles — 模拟 NFS 挂起 */ }),
    );
    const { logger } = require('./logger');

    fl.appendLog('exec-stuck', 'stuck');
    const promise = fl.flushLogsWithTimeout(50);
    await jest.advanceTimersByTimeAsync(50);
    await expect(promise).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('flushLogs timed out after 50ms during shutdown'),
    );
  });

  it('flushLogsWithTimeout：正常路径返回 true 且内容落盘', async () => {
    fl.appendLog('exec-ok', 'ok');
    await expect(fl.flushLogsWithTimeout(1_000)).resolves.toBe(true);
    expect(fs.readFileSync(path.join(dir, 'logs', fl.logDateKey(), 'exec-ok.log'), 'utf-8')).toBe(
      'ok\n',
    );
  });
});

describe('日志目录 0700 权限（第十一轮⑤）', () => {
  const posixIt = process.platform === 'win32' ? it.skip : it;
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-perm-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function modeOf(target: string): number {
    return fs.statSync(target).mode & 0o777;
  }

  posixIt('新建 logs/ 与日期子目录均为 0700', () => {
    fl.appendLogSync('exec-perm', 'x');
    const logsDir = path.join(dir, 'logs');
    const dateDir = path.join(logsDir, fl.logDateKey());
    expect(modeOf(logsDir)).toBe(0o700);
    expect(modeOf(dateDir)).toBe(0o700);
  });

  posixIt('升级前已存在的 0755 logs/ 与日期子目录会被收紧为 0700', () => {
    const logsDir = path.join(dir, 'logs');
    const dateDir = path.join(logsDir, fl.logDateKey());
    fs.mkdirSync(dateDir, { recursive: true });
    fs.chmodSync(logsDir, 0o755);
    fs.chmodSync(dateDir, 0o755);

    // 任一写/读路径解析都会加固目录（这里走 getLogFilePath）。
    fl.appendLogSync('exec-legacy', 'x');

    expect(modeOf(logsDir)).toBe(0o700);
    expect(modeOf(dateDir)).toBe(0o700);
    // 加固不破坏读写。
    expect(
      fs.readFileSync(path.join(dateDir, 'exec-legacy.log'), 'utf-8'),
    ).toBe('x\n');
  });
});
