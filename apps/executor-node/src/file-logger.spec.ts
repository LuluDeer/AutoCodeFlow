import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
// P2：磁盘水位（真实 statfs，走真实 config.workDir；config 是纯 getter 模块，
// 顶层无副作用，与下方 loadModule 的动态 mock 互不干扰）。
import { diskUsagePercent } from './file-logger';
// 发现 7：`.git_cache` 的分片名必须用**生产同源**的派生函数构造，否则测试自己
// 拼出来的名字可能和 git-cache.ts 的实现不一致，"保护命中"就成了自证。
import { repoDirName } from './git-cache';

type FileLoggerModule = typeof import('./file-logger');

jest.mock('./logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

function loadModule(workDir: string): FileLoggerModule {
  const mockWorkDir = workDir;
  jest.resetModules();
  jest.mock('./config', () => ({
    config: { workDir: mockWorkDir, logRetentionDays: 7 },
  }));

  return require('./file-logger') as FileLoggerModule;
}

// E10: mirror the REAL config.workDir shape — a getter resolving mutable
// state (process.env.WORK_DIR) at call time, which is exactly what
// /config/reload hot-swaps. Static-property mocks cannot express this.
function loadModuleWithWorkDirGetter(getWorkDir: () => string): FileLoggerModule {
  const mockGetWorkDir = getWorkDir;
  jest.resetModules();
  jest.mock('./config', () => ({
    config: { get workDir() { return mockGetWorkDir(); }, logRetentionDays: 7 },
  }));

  return require('./file-logger') as FileLoggerModule;
}

// C-12-D4：日志分片的日键是 **UTC** 口径（file-logger.ts::logDateKey），所以这里的
// 冻结时刻也取一个 UTC 瞬间——这样「跨零点」「期望目录名」在所有 TZ 下语义相同
// （旧代码按本机时区取日键时，这类断言只在 UTC CI 里偶然成立）。
const FIXED_NOW = new Date('2026-06-15T12:00:00.000Z');

/** 独立镜像 file-logger 的 **UTC** 日键（`getUTCFullYear/getUTCMonth/getUTCDate`）。
 *
 * 刻意不复用生产函数：测试要能发现「口径被改回本机时区」这类回归，而不是跟着
 * 生产实现一起漂移。本机时区口径的 mirror 在 UTC CI 里与 UTC mirror 恒等，故
 * 「口径回归」只有靠本文件下方「日键 UTC 口径」组的显式跨零点/跨时区用例才判得
 * 出来（那也是 C-12-D4 的原始缺陷形态）。 */
function expectedLogPath(baseDir: string, executionId: string): string {
  const d = new Date();
  const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
  return path.join(baseDir, 'logs', dateStr, `${executionId}.log`);
}

describe('logDateKey: 日键 UTC 存储口径（C-12-D4 / 发现 9）', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-daykey-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
    jest.useRealTimers();
  });

  /** 跨仓共用冻结表：`[UTC 瞬间, 期望日键]`。
   *  与 `apps/admin-api/src/modules/task/log-retention/__tests__/log-partition.util.spec.ts`
   *  的 `CROSS_MIDNIGHT_TABLE` **逐字节相同**（两个进程、两个包，不做运行时
   *  import 对账；改口径必须同时改两张表，否则必有一侧变红）。 */
  const CROSS_MIDNIGHT_TABLE: Array<[string, string]> = [
    ['2026-09-08T23:59:59.999Z', '2026-09-08'],
    ['2026-09-09T00:00:00.001Z', '2026-09-09'],
    ['2026-09-08T16:30:00.000Z', '2026-09-08'],
    ['2026-09-09T00:00:00.000Z', '2026-09-09'],
    ['2026-09-09T00:30:00.000Z', '2026-09-09'],
    ['2028-02-29T12:00:00.000Z', '2028-02-29'],
    ['2026-12-31T23:59:59.999Z', '2026-12-31'],
  ];

  /** 某瞬间在目标时区的本地日历日（纯对照，与进程 TZ 无关）。 */
  function localDayIn(timeZone: string, instant: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant);
  }

  it('跨零点（UTC 23:59:59 / 00:00:01）两侧取到相邻的两天', () => {
    expect(fl.logDateKey(new Date('2026-09-08T23:59:59.000Z'))).toBe('2026-09-08');
    expect(fl.logDateKey(new Date('2026-09-09T00:00:01.000Z'))).toBe('2026-09-09');
    // 毫秒级跨界：.999 仍是前一天，.000 才换日（不存在"提前一天"）
    expect(fl.logDateKey(new Date('2026-09-08T23:59:59.999Z'))).toBe('2026-09-08');
    expect(fl.logDateKey(new Date('2026-09-09T00:00:00.000Z'))).toBe('2026-09-09');
  });

  it('冻结表的每个瞬间都取 UTC 日历日（与 admin 分区日键同表）', () => {
    for (const [iso, expected] of CROSS_MIDNIGHT_TABLE) {
      expect(fl.logDateKey(new Date(iso))).toBe(expected);
    }
  });

  it('TZ=Asia/Shanghai 视角下的期望：本地 09-09 00:30，日键仍是 09-08', () => {
    const shanghaiMidnight30 = new Date('2026-09-08T16:30:00.000Z');
    expect(localDayIn('Asia/Shanghai', shanghaiMidnight30)).toBe('2026-09-09');
    expect(localDayIn('America/Los_Angeles', shanghaiMidnight30)).toBe('2026-09-08');
    // 旧实现（getFullYear/getMonth/getDate）在东八区会给 09-09 ⇒ 与 admin 差一天
    expect(fl.logDateKey(shanghaiMidnight30)).toBe('2026-09-08');
  });

  it('改进程 TZ 不改变日键（落盘口径与运行机器无关）', () => {
    const original = process.env.TZ;
    const instant = new Date('2026-09-08T16:30:00.000Z');
    try {
      for (const tz of ['UTC', 'Asia/Shanghai', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        expect(fl.logDateKey(instant)).toBe('2026-09-08');
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('反证：旧口径（getFullYear/getMonth/getDate）在东八区给出 D+1 ⇒ 必然违反本契约', () => {
    const instant = new Date('2026-09-08T16:30:00.000Z');
    // 旧实现等价物：按"运行机器本地时区"格式化日期。这里用 Intl 显式取东八区，
    // 使反证在任何 CI TZ 下都成立（不必依赖进程 TZ）。
    const legacyLocalKey = localDayIn('Asia/Shanghai', instant);
    expect(legacyLocalKey).toBe('2026-09-09'); // 旧实现（东八区）会给这天
    expect(fl.logDateKey(instant)).toBe('2026-09-08'); // 新口径
    expect(legacyLocalKey).not.toBe(fl.logDateKey(instant)); // ⇒ 旧实现过不了本契约
  });

  it('getLogFilePath 把 UTC 日键用进落盘目录名（并顺手建目录）', () => {
    const pinned = fl.getLogFilePath('exec-utc', new Date('2026-09-08T23:59:59.999Z'));
    expect(pinned).toBe(path.join(dir, 'logs', '2026-09-08', 'exec-utc.log'));
    expect(fs.existsSync(path.dirname(pinned))).toBe(true);
    // 不传 date 时用"当前瞬间"的 UTC 日键（下一条用例已冻结时钟）
    jest.useFakeTimers({ now: new Date('2026-09-09T00:00:01.000Z') });
    expect(fl.getLogFilePath('exec-utc-now')).toBe(
      path.join(dir, 'logs', '2026-09-09', 'exec-utc-now.log'),
    );
  });

  it('非法 Date 抛 RangeError——不产出 NaN-NaN-NaN 目录（清理侧永远匹配不到）', () => {
    const bad = new Date(Number.NaN);
    expect(() => fl.logDateKey(bad)).toThrow(RangeError);
    expect(() => fl.getLogFilePath('exec-bad', bad)).toThrow(RangeError);
    expect(fs.existsSync(path.join(dir, 'logs', 'NaN-NaN-NaN'))).toBe(false);
  });

  it('deleteOldLogs 按 UTC 零点计龄（旧实现用本机零点，东八区会提前一天删）', () => {
    // 冻结在 UTC 09-09 23:00 ⇒ 7 天保留的 cutoff = UTC 09-02 23:00。
    // 目录名 09-03 的 UTC 零点（09-03 00:00）在 cutoff 之后 ⇒ 保留；
    // 旧实现按本机零点解析（东八区 = 09-02 16:00，早于 cutoff）⇒ 会误删。
    jest.useFakeTimers({ now: new Date('2026-09-09T23:00:00.000Z') });
    for (const key of ['2026-09-02', '2026-09-03']) {
      const d = path.join(dir, 'logs', key);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'x.log'), 'data');
    }
    return fl.deleteOldLogs(7).then((deleted) => {
      expect(deleted).toBe(1);
      expect(fs.existsSync(path.join(dir, 'logs', '2026-09-02'))).toBe(false); // 7d23h 前 ⇒ 过期
      expect(fs.existsSync(path.join(dir, 'logs', '2026-09-03'))).toBe(true); // 6d23h 前 ⇒ 保留
    });
  });
});

describe('appendLog (buffered async writer)', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
    jest.useRealTimers();
  });

  it('buffers appendLog and flushes to disk via flushLogs without blocking', async () => {
    fl.appendLog('exec-1', 'line one');
    fl.appendLog('exec-1', 'line two');

    // Not yet on disk (buffered)…
    const logPath = expectedLogPath(dir, 'exec-1');
    expect(fs.existsSync(logPath)).toBe(false);

    await fl.flushLogs();
    expect(fs.readFileSync(logPath, 'utf-8')).toBe('line one\nline two\n');

    await fl.flushLogs();
    expect(fs.readFileSync(logPath, 'utf-8')).toBe('line one\nline two\n');
  });

  it('caps the buffered content for a single pathological burst', async () => {
    const big = 'z'.repeat(9 * 1024 * 1024); // > MAX_BUFFERED_BYTES (8MB)
    fl.appendLog('exec-burst', big);
    await fl.flushLogs();

    const logPath = expectedLogPath(dir, 'exec-burst');
    const content = fs.readFileSync(logPath, 'utf-8');
    // EN-02：切片时在切口处补一行 marker（丢弃字节数），所以上限要算上 marker。
    expect(content.length).toBeLessThanOrEqual(8 * 1024 * 1024 + 1 + 128);
    // The buffer keeps the newest content (trailing newline included).
    expect(content.endsWith('z\n')).toBe(true);
    // 旧实现在这里没有 marker（`startsWith('z')`）：静默切掉最旧字节。
    expect(content.startsWith(fl.LOG_BUFFER_OVERFLOW_MARKER(1024 * 1024 + 1))).toBe(true);
  });

  it('EN-02：缓冲溢出丢弃最旧字节时必须在文件里留下 marker（不得静默）', async () => {
    // 分多次 append 让 pending 超过 8MiB：先填到接近上限，再来一次大块追加，
    // 触发「切掉最旧字节」的分支（旧实现只 slice，文件里完全没有缺口标记）。
    const quarter = 'q'.repeat(3 * 1024 * 1024);
    fl.appendLog('exec-overflow', quarter);
    fl.appendLog('exec-overflow', quarter);
    fl.appendLog('exec-overflow', quarter); // pending ≈ 9MB > 8MB
    await fl.flushLogs();

    const content = fs.readFileSync(expectedLogPath(dir, 'exec-overflow'), 'utf-8');
    expect(content).toContain('[acf-executor] log buffer overflow: dropped ');
    // 标记必须落在**最先写的内容之前**（丢的是最旧字节），保留的是尾部内容。
    expect(content.startsWith('\n[acf-executor] log buffer overflow: dropped ')).toBe(true);
    expect(content.endsWith('q\n')).toBe(true);
    // 丢弃字节数写实：3 条 3MB 的内容切到 8MiB，丢掉的正好是 1MB+1 字节。
    const match = /log buffer overflow: dropped (\d+) bytes/.exec(content);
    expect(match).not.toBeNull();
    const dropped = Number(match![1]);
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThan(2 * 1024 * 1024);
    // 未截断：追踪尺寸已扣掉丢弃字节，64MiB 标记不该被提前触发。
    expect(content).not.toContain('file log truncated');
  });

  it('keeps appendLogSync as an immediate-write path', () => {
    fl.appendLogSync('exec-sync', 'immediate');
    const logPath = expectedLogPath(dir, 'exec-sync');
    expect(fs.readFileSync(logPath, 'utf-8')).toBe('immediate\n');
  });
});

// ---------------------------------------------------------------------------
// E10: workDir 热更新后写/读路径不得分裂——logsDir 必须每次经 config.workDir
// 惰性解析（对齐 routes/logs.ts 的读路径），而非模块加载期固化。
// ---------------------------------------------------------------------------
describe('workDir hot-reload (E10: lazy logsDir)', () => {
  let oldDir: string;
  let newDir: string;

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-old-'));
    newDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-new-'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('write and read paths follow a hot-reloaded workDir (no split)', async () => {
    const mockWorkDirRef = { current: oldDir };
    const fl = loadModuleWithWorkDirGetter(() => mockWorkDirRef.current);
    try {
      fl.appendLogSync('exec-before', 'old-dir');
      expect(fs.existsSync(expectedLogPath(oldDir, 'exec-before'))).toBe(true);

      // Simulate /config/reload: process.env.WORK_DIR now points at the new base.
      mockWorkDirRef.current = newDir;

      // Write side (file-logger) resolves the NEW directory…
      fl.appendLogSync('exec-after', 'new-dir');
      expect(fs.existsSync(expectedLogPath(newDir, 'exec-after'))).toBe(true);
      expect(fs.existsSync(expectedLogPath(oldDir, 'exec-after'))).toBe(false);

      // …and the read side agrees: getLogFilePath/readLog/getLogStats match
      // the routes/logs.ts read path (path.join(config.workDir, 'logs')).
      expect(fl.getLogFilePath('exec-after')).toBe(expectedLogPath(newDir, 'exec-after'));
      expect(fl.readLog('exec-after')).toEqual({ lines: ['new-dir'], totalLines: 1 });
      expect(fl.getLogStats().fileCount).toBe(1);

      // Buffered writes flush into the new directory as well.
      fl.appendLog('exec-buffered', 'buffered-new');
      await fl.flushLogs();
      expect(fs.readFileSync(expectedLogPath(newDir, 'exec-buffered'), 'utf-8')).toBe(
        'buffered-new\n',
      );

      // deleteOldLogs targets the new base only; the old base is left untouched.
      const staleDate = '2020-01-01';
      for (const base of [oldDir, newDir]) {
        const stale = path.join(base, 'logs', staleDate);
        fs.mkdirSync(stale, { recursive: true });
        fs.writeFileSync(path.join(stale, 'x.log'), 'data');
      }
      expect(await fl.deleteOldLogs(7)).toBe(1);
      expect(fs.existsSync(path.join(newDir, 'logs', staleDate))).toBe(false);
      expect(fs.existsSync(path.join(oldDir, 'logs', staleDate))).toBe(true);
    } finally {
      fl.stopLogCleanup();
      fl.stopWorkDirCleanup();
      fl.stopLogWriter();
    }
  });
});

describe('cleanupWorkDir (disk reclamation)', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-clean-'));
    fl = loadModule(dir);
    // 发现 7：默认注册「已知全部为空」的快照（三个集合都给出）——生产里 execute.ts
    // 的 provider 永远给出全部字段；`.git_cache` 的保护集**缺席**才有 fail-safe
    // 不删语义，故"本次没有任何活跃分片"必须显式表达成空 Set，而不是省略字段。
    // 个别用例会覆盖本注册。
    fl.registerActiveWorkdirProvider(() => ({
      executionIds: new Set<string>(),
      taskIds: new Set<string>(),
      gitCacheDirNames: new Set<string>(),
    }));
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
  });

  it('removes expired task workdirs but protects infrastructure directories', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const oldExec = path.join(dir, 'exec-old-1');
    const freshExec = path.join(dir, 'exec-new-1');
    fs.mkdirSync(oldExec, { recursive: true });
    fs.writeFileSync(path.join(oldExec, 'f.txt'), 'x');
    fs.utimesSync(oldExec, oldDate, oldDate);
    fs.mkdirSync(freshExec, { recursive: true });

    // Infrastructure dirs must never be treated as task workdirs.
    for (const name of ['logs', 'meta', 'callbacks', '.git_cache', '.node_modules', '.pkg-updates', 'apps', '.pkg-cache']) {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      fs.utimesSync(path.join(dir, name), oldDate, oldDate);
    }
    // R5b：.pkg-cache 的**条目**也不受 TTL 清扫——它的回收由 pkg-cache 自身
    // 的字节预算负责（PKG_CACHE_MAX_BYTES，超限按 mtime 淘汰），TTL 按龄删除
    // 会让"未再派发的包缓存"与"任务工作目录"同寿，缓存命中率无意义。
    const cachedEntry = path.join(dir, '.pkg-cache', 'deadbeef.zip');
    fs.writeFileSync(cachedEntry, 'zip-bytes');
    fs.utimesSync(cachedEntry, oldDate, oldDate);

    const result = await fl.cleanupWorkDir(7);
    expect(result.workDirs).toBe(1);
    expect(fs.existsSync(oldExec)).toBe(false);
    expect(fs.existsSync(freshExec)).toBe(true);
    for (const name of ['logs', 'meta', 'callbacks', '.git_cache', '.node_modules', '.pkg-updates', 'apps', '.pkg-cache']) {
      expect(fs.existsSync(path.join(dir, name))).toBe(true);
    }
    expect(fs.existsSync(cachedEntry)).toBe(true);
  });

  it('removes stale .git_cache and .node_modules entries past the TTL', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const cacheOld = path.join(dir, '.git_cache', 'repo-old');
    const cacheNew = path.join(dir, '.git_cache', 'repo-new');
    const nmOld = path.join(dir, '.node_modules', 'task-old');
    fs.mkdirSync(cacheOld, { recursive: true });
    fs.mkdirSync(cacheNew, { recursive: true });
    fs.mkdirSync(nmOld, { recursive: true });
    fs.utimesSync(cacheOld, oldDate, oldDate);
    fs.utimesSync(nmOld, oldDate, oldDate);

    const result = await fl.cleanupWorkDir(7);
    expect(result.caches).toBe(2);
    expect(fs.existsSync(cacheOld)).toBe(false);
    expect(fs.existsSync(cacheNew)).toBe(true);
    expect(fs.existsSync(nmOld)).toBe(false);
  });

  it('keeps only the newest .pkg-updates package files among expired ones', async () => {
    // cleanupWorkDir reads process.cwd() at call time — redirect it into the
    // per-test temp dir so the suite never touches (or races with leftovers
    // from previous runs in) the repository's real .pkg-updates directory.
    const spyCwd = jest.spyOn(process, 'cwd').mockReturnValue(dir);
    const base = path.join(dir, '.pkg-updates');
    try {
      fs.mkdirSync(base, { recursive: true });
      const files = ['pkg-a.zip', 'pkg-b.zip', 'pkg-c.zip', 'pkg-d.zip'];
      const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      files.forEach((name, i) => {
        const p = path.join(base, name);
        fs.writeFileSync(p, 'data');
        // a oldest (10 days + minutes), d newest (10 days) — all past TTL
        const t = new Date(oldDate.getTime() - (files.length - i) * 60_000);
        fs.utimesSync(p, t, t);
      });

      const result = await fl.cleanupWorkDir(7);
      expect(result.packages).toBe(1); // beyond keepNewest=3 → oldest removed
      expect(fs.existsSync(path.join(base, 'pkg-d.zip'))).toBe(true);
      expect(fs.existsSync(path.join(base, 'pkg-c.zip'))).toBe(true);
      expect(fs.existsSync(path.join(base, 'pkg-a.zip'))).toBe(false);
    } finally {
      spyCwd.mockRestore();
    }
  });

  it('caps dead-letter callbacks at the retention count', async () => {
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.mkdirSync(deadDir, { recursive: true });
    for (let i = 0; i < 51; i++) {
      const p = path.join(deadDir, `callback-${i}.json`);
      fs.writeFileSync(p, '[]');
      // stagger mtimes so "oldest" is unambiguous
      const t = new Date(oldDate.getTime() - i * 1000);
      fs.utimesSync(p, t, t);
    }

    const result = await fl.cleanupWorkDir(7);
    expect(result.deadLetters).toBe(1); // MAX_DEAD_LETTER_FILES=50 → oldest dropped
    expect(fs.existsSync(path.join(deadDir, 'callback-50.json'))).toBe(false); // oldest
    expect(fs.existsSync(path.join(deadDir, 'callback-0.json'))).toBe(true);   // newest kept
  });

  it('dead-letter sweep removes only files and leaves subdirectories untouched (E12)', async () => {
    // filesOnly 语义（与 getDeadLetterCount 只数文件对称）：杂散子目录既不
    // 占用 keepNewest 名额，也不被递归删除。
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.mkdirSync(deadDir, { recursive: true });
    for (let i = 0; i < 51; i++) {
      const p = path.join(deadDir, `callback-${i}.json`);
      fs.writeFileSync(p, '[]');
      const t = new Date(oldDate.getTime() - i * 1000); // i=50 oldest
      fs.utimesSync(p, t, t);
    }
    const strayDir = path.join(deadDir, 'stray-subdir');
    fs.mkdirSync(strayDir);
    fs.writeFileSync(path.join(strayDir, 'nested.json'), '[]');
    fs.utimesSync(strayDir, oldDate, oldDate);

    const result = await fl.cleanupWorkDir(7);
    expect(result.deadLetters).toBe(1); // only the oldest FILE dropped
    expect(fs.existsSync(path.join(deadDir, 'callback-50.json'))).toBe(false);
    expect(fs.existsSync(path.join(deadDir, 'callback-0.json'))).toBe(true);
    expect(fs.existsSync(strayDir)).toBe(true);                       // dir survives
    expect(fs.existsSync(path.join(strayDir, 'nested.json'))).toBe(true); // not recursed
  });

  it('reclaims orphan .meta files stranded by a failed dead-lettering unlink (E13)', async () => {
    const callbackDir = path.join(dir, 'callbacks');
    fs.mkdirSync(callbackDir, { recursive: true });
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000); // > 24h
    const recentDate = new Date(Date.now() - 60 * 60 * 1000);        // < 24h

    // Orphans: companion json already moved/deleted, .meta unlink failed.
    const orphanOld = path.join(callbackDir, 'callback-111-0.json.meta');
    const orphanFresh = path.join(callbackDir, 'callback-222-0.json.meta');
    fs.writeFileSync(orphanOld, '{"retries":5}');
    fs.writeFileSync(orphanFresh, '{"retries":1}');
    fs.utimesSync(orphanOld, oldDate, oldDate);
    fs.utimesSync(orphanFresh, recentDate, recentDate);

    // Paired meta: companion json still lives in callbacks/ — must be kept
    // even when older than the orphan window (owned by the retry loop).
    const liveJson = path.join(callbackDir, 'callback-333-0.json');
    const liveMeta = `${liveJson}.meta`;
    fs.writeFileSync(liveJson, '[]');
    fs.writeFileSync(liveMeta, '{"retries":2}');
    fs.utimesSync(liveMeta, oldDate, oldDate);

    const result = await fl.cleanupWorkDir(7);
    expect(result.orphanMetaFiles).toBe(1);
    expect(fs.existsSync(orphanOld)).toBe(false);
    expect(fs.existsSync(orphanFresh)).toBe(true);  // inside the 24h grace window
    expect(fs.existsSync(liveMeta)).toBe(true);     // still owned by its json
    expect(fs.existsSync(liveJson)).toBe(true);
  });

  it('reclaims stale *.tmp files in callbacks/ and dead-letter/ past the orphan TTL (NETOPT-4)', async () => {
    const callbackDir = path.join(dir, 'callbacks');
    const deadDir = path.join(callbackDir, 'dead-letter');
    fs.mkdirSync(deadDir, { recursive: true });
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000); // > 24h
    const recentDate = new Date(Date.now() - 60 * 60 * 1000);        // < 24h

    // callbacks/ 顶层：过龄 payload tmp（写盘中途崩溃残留）→ 回收；
    // 新鲜 meta tmp（活跃写入的中间态）→ 保留
    const stalePayloadTmp = path.join(callbackDir, 'callback-111-0.json.tmp');
    const freshMetaTmp = path.join(callbackDir, 'callback-222-0.json.meta.tmp');
    fs.writeFileSync(stalePayloadTmp, '{"partial":');
    fs.writeFileSync(freshMetaTmp, '{"retries":0');
    fs.utimesSync(stalePayloadTmp, oldDate, oldDate);
    fs.utimesSync(freshMetaTmp, recentDate, recentDate);

    // dead-letter/ 里：过龄侧车 tmp → 回收；正常死信 payload → 保留
    const staleSidecarTmp = path.join(deadDir, 'callback-333-0.json.deadletter.json.tmp');
    const deadPayload = path.join(deadDir, 'callback-333-0.json');
    fs.writeFileSync(staleSidecarTmp, '{"reason":"x"');
    fs.writeFileSync(deadPayload, '[]');
    fs.utimesSync(staleSidecarTmp, oldDate, oldDate);

    const result = await fl.cleanupWorkDir(7);
    // 两个过龄 tmp 都被回收：顶层 payload tmp 走孤儿清扫（orphanMetaFiles），
    // 死信侧车 tmp 被 exclude 出 keepNewest 后由第 4 步 TTL 扫描回收（deadLetters）
    expect(result.orphanMetaFiles).toBe(1);
    expect(result.deadLetters).toBe(1);
    expect(fs.existsSync(stalePayloadTmp)).toBe(false);
    expect(fs.existsSync(staleSidecarTmp)).toBe(false);
    expect(fs.existsSync(freshMetaTmp)).toBe(true);  // 24h grace window
    expect(fs.existsSync(deadPayload)).toBe(true);
  });

  it('NETOPT-9-3: reclaims expired meta/*.json but never the meta dir or protected names', async () => {
    const metaDir = path.join(dir, 'meta');
    fs.mkdirSync(metaDir, { recursive: true });
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000); // > 7d TTL
    const recentDate = new Date(Date.now() - 60 * 60 * 1000);        // fresh

    const staleMeta = path.join(metaDir, 'stale.json');
    const freshMeta = path.join(metaDir, 'fresh.json');
    fs.writeFileSync(staleMeta, '{"exitCode":1}');
    fs.writeFileSync(freshMeta, '{"exitCode":0}');
    fs.utimesSync(staleMeta, oldDate, oldDate);
    fs.utimesSync(freshMeta, recentDate, recentDate);

    const result = await fl.cleanupWorkDir(7);
    expect(result.metaFiles).toBe(1);
    expect(fs.existsSync(staleMeta)).toBe(false);
    expect(fs.existsSync(freshMeta)).toBe(true);
    // 保护名目录本身永不清扫（与 workdir 保护同一语义）
    expect(fs.existsSync(metaDir)).toBe(true);
  });

  it('NETOPT-C P3: 活跃执行的 meta 文件不受 TTL 清扫（长跑任务 mtime 停在 running）', async () => {
    const metaDir = path.join(dir, 'meta');
    fs.mkdirSync(metaDir, { recursive: true });
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const liveMeta = path.join(metaDir, 'exec-live-meta.json');
    const staleMeta = path.join(metaDir, 'stale-meta.json');
    fs.writeFileSync(liveMeta, '{"status":"running"}');
    fs.writeFileSync(staleMeta, '{"status":"failed"}');
    fs.utimesSync(liveMeta, oldDate, oldDate);
    fs.utimesSync(staleMeta, oldDate, oldDate);

    fl.registerActiveWorkdirProvider(() => ({
      executionIds: new Set(['exec-live-meta']),
      taskIds: new Set(),
    }));

    const result = await fl.cleanupWorkDir(7);
    expect(result.metaFiles).toBe(1);
    expect(fs.existsSync(staleMeta)).toBe(false);
    expect(fs.existsSync(liveMeta)).toBe(true); // 活跃保护
  });

  it('NETOPT-C P3: 仍被 pin 的日志分片不被 deleteOldLogs 物理删除', async () => {
    const staleDate = '2020-01-01';
    const pinnedDir = path.join(dir, 'logs', staleDate);
    fs.mkdirSync(pinnedDir, { recursive: true });
    fs.writeFileSync(path.join(pinnedDir, 'exec-pinned.log'), 'data');
    fs.writeFileSync(path.join(pinnedDir, 'exec-other.log'), 'data');

    fl.pinLogFilePath('exec-pinned', new Date('2020-01-01T00:00:00Z'));

    expect(await fl.deleteOldLogs(7)).toBe(0); // 目录被 pin 保护
    expect(fs.existsSync(pinnedDir)).toBe(true);

    fl.unpinLogFilePath('exec-pinned');
    expect(await fl.deleteOldLogs(7)).toBe(1); // 解钉后正常回收
    expect(fs.existsSync(pinnedDir)).toBe(false);
  });

  it('getDeadLetterCount excludes *.tmp crash artifacts from the backlog metric (NETOPT-4)', () => {
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'callback-1-0.json'), '[]');
    fs.writeFileSync(path.join(deadDir, 'callback-1-0.json.deadletter.json'), '{}');
    fs.writeFileSync(path.join(deadDir, 'callback-2-0.json.tmp'), '{"partial":');

    expect(fl.getDeadLetterCount()).toBe(1); // payload 计 1，侧车与 tmp 均不计
  });

  it('startWorkDirCleanup performs an initial sweep', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const oldExec = path.join(dir, 'exec-sweep');
    fs.mkdirSync(oldExec, { recursive: true });
    fs.utimesSync(oldExec, oldDate, oldDate);

    fl.startWorkDirCleanup(7);
    // A6: sweep 异步化——初始清扫不再同步完成，让事件循环跑完清扫链再断言。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fs.existsSync(oldExec)).toBe(false);
    // stopping twice is safe
    fl.stopWorkDirCleanup();
    fl.stopWorkDirCleanup();
  });

  it('A6: 清理执行不走同步 rmSync，且执行中事件循环保持响应（心跳不被阻塞）', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const oldExec = path.join(dir, 'exec-async-a6');
    // 60 个过期目录拉长异步清理链：单目录在快盘上 <1ms 就清完，1ms 心跳
    // 可能一拍都没获得调度就 clearInterval——「太快」与「事件循环被独占」
    // 在 heartbeats=0 上不可区分，CI（run 37343428723）因此偶发假失败。
    // 多目录让清理跨越多个 loop 迭代，心跳断言才有判别力。
    const bulkDirs = Array.from({ length: 60 }, (_, i) =>
      path.join(dir, `exec-async-a6-bulk-${i}`),
    );
    for (const d of [oldExec, ...bulkDirs]) {
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'f.txt'), 'x');
      // utimes 必须在写入之后：写文件会把目录 mtime 刷成 now。
      fs.utimesSync(d, oldDate, oldDate);
    }

    // 监视 fs.promises.rm：该目录的删除必须出现在异步删除路径上
    // （fs 命名空间属性不可 redefine，无法直接 spy 同步 rmSync——但只要
    // promises.rm 被调用了，就证明删除不再走同步 rmSync）。
    const promiseRmSpy = jest.spyOn(fs.promises, 'rm');
    let heartbeats = 0;
    const heartbeat = setInterval(() => {
      heartbeats++;
    }, 1); // 模拟 1ms 心跳——清扫独占事件循环时它一拍都跑不上
    try {
      const result = await fl.cleanupWorkDir(7);
      clearInterval(heartbeat);

      expect(result.workDirs).toBe(1 + bulkDirs.length); // 清扫本身语义不变：过期目录已回收
      expect(fs.existsSync(oldExec)).toBe(false);
      // 关键断言：删除走了 fs.promises.rm（异步）——同步 rmSync 路径不再被
      // 清扫使用（该目录的删除由 promises.rm 完成）。
      expect(
        promiseRmSpy.mock.calls.some(
          ([target]) => String(target).includes('exec-async-a6'),
        ),
      ).toBe(true);
      // 行为断言：清理执行期间心跳定时器仍持续获得调度（事件循环让路）
      expect(heartbeats).toBeGreaterThan(0);
    } finally {
      clearInterval(heartbeat);
      promiseRmSpy.mockRestore();
    }
  });

  it('E-08: 活跃 execution 工作目录在 TTL 超期后仍被保留', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const liveExec = path.join(dir, 'exec-live');
    const deadExec = path.join(dir, 'exec-old');
    fs.mkdirSync(liveExec, { recursive: true });
    fs.mkdirSync(deadExec, { recursive: true });
    fs.utimesSync(liveExec, oldDate, oldDate);
    fs.utimesSync(deadExec, oldDate, oldDate);

    // 模拟 routes/execute 注册的活跃快照：exec-live 正在运行
    fl.registerActiveWorkdirProvider(() => ({
      executionIds: new Set(['exec-live']),
      taskIds: new Set(),
    }));

    const result = await fl.cleanupWorkDir(7);
    expect(result.workDirs).toBe(1); // 只删除 exec-old
    expect(fs.existsSync(liveExec)).toBe(true); // 活跃目录保护
    expect(fs.existsSync(deadExec)).toBe(false);
  });

  it('E-08: liveness 未知（provider 抛错）时 fail-safe 不删任何东西', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const oldExec = path.join(dir, 'exec-old');
    fs.mkdirSync(oldExec, { recursive: true });
    fs.utimesSync(oldExec, oldDate, oldDate);
    for (const name of ['.git_cache', '.node_modules']) {
      const sub = path.join(dir, name, 'repo-old');
      fs.mkdirSync(sub, { recursive: true });
      fs.utimesSync(sub, oldDate, oldDate);
    }

    // provider 抛错 -> liveness 未知 -> 删 Nothing（对照 python fail-safe）
    fl.registerActiveWorkdirProvider(() => { throw new Error('liveness probe down'); });

    const result = await fl.cleanupWorkDir(7);
    expect(result.workDirs).toBe(0);
    expect(result.caches).toBe(0);
    expect(fs.existsSync(oldExec)).toBe(true);
    expect(fs.existsSync(path.join(dir, '.git_cache', 'repo-old'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.node_modules', 'repo-old'))).toBe(true);
  });

  it('E-08: 活跃 task 的 .node_modules 分片不被删除（按 taskId）', async () => {
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const liveNm = path.join(dir, '.node_modules', 'task-live');
    const deadNm = path.join(dir, '.node_modules', 'task-old');
    for (const p of [liveNm, deadNm]) {
      fs.mkdirSync(p, { recursive: true });
      fs.utimesSync(p, oldDate, oldDate);
    }

    fl.registerActiveWorkdirProvider(() => ({
      executionIds: new Set(),
      taskIds: new Set(['task-live']),
    }));

    const result = await fl.cleanupWorkDir(7);
    expect(result.caches).toBe(1); // 只删 task-old
    expect(fs.existsSync(liveNm)).toBe(true); // 活跃分片保护
    expect(fs.existsSync(deadNm)).toBe(false);
  });

  // ── 发现 7（P2）：`.git_cache` 的活跃分片保护必须按 **repoDirName** 比对 ──────
  // 目录名 `<repoBase>-<sha12>` 与 taskId 结构上不可能相等；旧实现两组缓存共用
  // taskIds，于是这里的保护对 `.git_cache` 恒不命中（TTL 清扫删掉正在 checkout
  // 的 bare 缓存）。以下四例分别钉：命中保留 / 未命中照删 / 反证（旧口径即红）/
  // 两个目录不混用集合。
  describe('发现 7: .git_cache 活跃分片保护（按 repoDirName）', () => {
    const REPO_URL = 'https://git.example.com/team/src1.git';
    const shardName = repoDirName(REPO_URL);
    const oldDate = () => new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    /** 造一个 mtime 已超 TTL 的分片目录（模拟"超期但正在被 checkout 使用"）。 */
    function makeExpiredShard(dirName: string, name: string): string {
      const target = path.join(dir, dirName, name);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'HEAD'), 'ref: refs/heads/main');
      const t = oldDate();
      fs.utimesSync(target, t, t);
      return target;
    }

    it('活跃执行的 gitRepo 命中 ⇒ 该分片不被删（mtime 超期也不删）', async () => {
      const shard = makeExpiredShard('.git_cache', shardName);
      // 前提：目录名与 taskId 不同源（这正是旧实现漏保护的结构原因）
      expect(shardName).not.toBe('task-1');
      expect(shardName).toMatch(/^src1-[0-9a-f]{12}$/);

      fl.registerActiveWorkdirProvider(() => ({
        executionIds: new Set(['exec-live']),
        taskIds: new Set(['task-1']),
        gitCacheDirNames: new Set([shardName]),
      }));

      const result = await fl.cleanupWorkDir(7);
      expect(fs.existsSync(shard)).toBe(true);
      expect(result.caches).toBe(0); // 跳过不计入"已回收"
      expect(result.cachesProtected).toBe(1); // 单独记账，不与删除混为一谈
    });

    it('未命中（别的仓库在跑）⇒ 仍按 TTL 删除', async () => {
      const shard = makeExpiredShard('.git_cache', shardName);
      const otherShard = repoDirName('https://git.example.com/team/src2.git');
      expect(otherShard).not.toBe(shardName);

      fl.registerActiveWorkdirProvider(() => ({
        executionIds: new Set(['exec-live']),
        taskIds: new Set(['task-1']),
        gitCacheDirNames: new Set([otherShard]),
      }));

      const result = await fl.cleanupWorkDir(7);
      expect(fs.existsSync(shard)).toBe(false);
      expect(result.caches).toBe(1);
      expect(result.cachesProtected).toBe(0);
    });

    it('反证：把保护集换成 taskIds（旧口径）⇒ 分片被删，上一条用例即红', async () => {
      const shard = makeExpiredShard('.git_cache', shardName);

      // 旧实现的注入方式：gitCacheDirNames 里放的是 taskId
      fl.registerActiveWorkdirProvider(() => ({
        executionIds: new Set(['exec-live']),
        taskIds: new Set(['task-1']),
        gitCacheDirNames: new Set(['task-1']),
      }));

      const result = await fl.cleanupWorkDir(7);
      expect(fs.existsSync(shard)).toBe(false); // 保护恒不命中 ⇒ 被 TTL 删掉
      expect(result.caches).toBe(1);
      expect(result.cachesProtected).toBe(0);
    });

    it('fail-safe：gitCacheDirNames 缺席（旧注册方）⇒ .git_cache 一个都不删', async () => {
      const shard = makeExpiredShard('.git_cache', shardName);
      const nmExpired = makeExpiredShard('.node_modules', 'task-1');

      fl.registerActiveWorkdirProvider(() => ({
        executionIds: new Set(),
        taskIds: new Set(['task-1']),
        // gitCacheDirNames 刻意缺席
      }));

      const result = await fl.cleanupWorkDir(7);
      expect(fs.existsSync(shard)).toBe(true); // liveness 未知 → 不敢删
      expect(result.caches).toBe(0); // 两个目录都没有"按 TTL 删除"发生
      expect(fs.existsSync(nmExpired)).toBe(true); // .node_modules 那条按 taskId 命中保护
      expect(result.cachesProtected).toBe(1); // 只记 .node_modules 的那一条
    });

    it('两个目录不混用集合：.node_modules 仍按 taskId（repoDirName 形态的目录照删）', async () => {
      const nmWithRepoName = makeExpiredShard('.node_modules', shardName);

      fl.registerActiveWorkdirProvider(() => ({
        executionIds: new Set(),
        taskIds: new Set(['task-1']),
        gitCacheDirNames: new Set([shardName]), // 只保护 .git_cache
      }));

      const result = await fl.cleanupWorkDir(7);
      expect(fs.existsSync(nmWithRepoName)).toBe(false);
      expect(result.caches).toBe(1);
      expect(result.cachesProtected).toBe(0);
    });
  });
});

describe('NETOPT-9-4: pinned log file path (cross-midnight executions)', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    // 钉在 UTC 06-15 23:59:30（= 存储日键的日界前 30s），随后跨过 UTC 午夜。
    // 用 UTC 瞬间而不是 `new Date(2026,5,15,23,59,30)`（本机时刻）：后者在
    // TZ≠UTC 时并不对应"日键日界"，会让分片目录名随机器时区漂移。
    jest.useFakeTimers({ now: new Date('2026-06-15T23:59:30.000Z') });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-fl-pin-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
    jest.useRealTimers();
  });

  it('keeps writing to the START shard when the wall clock crosses midnight', async () => {
    fl.pinLogFilePath('exec-midnight');
    fl.appendLog('exec-midnight', 'before midnight');
    await fl.flushLogs();

    jest.setSystemTime(new Date('2026-06-16T00:00:10.000Z')); // cross the UTC day boundary
    fl.appendLog('exec-midnight', 'after midnight');
    await fl.flushLogs();

    const startShard = path.join(dir, 'logs', '2026-06-15', 'exec-midnight.log');
    expect(fs.readFileSync(startShard, 'utf-8')).toBe('before midnight\nafter midnight\n');
    // 未钉住的执行路径写“当前”分片 —— 钉住后不再分裂出第二天分片
    expect(fs.existsSync(path.join(dir, 'logs', '2026-06-16', 'exec-midnight.log'))).toBe(false);
  });

  it('unpins on unpinLogFilePath so subsequent writes go to the current shard', async () => {
    fl.pinLogFilePath('exec-unpin');
    fl.unpinLogFilePath('exec-unpin');
    jest.setSystemTime(new Date('2026-06-16T00:05:00.000Z'));
    fl.appendLog('exec-unpin', 'after unpin');
    await fl.flushLogs();

    expect(fs.existsSync(path.join(dir, 'logs', '2026-06-16', 'exec-unpin.log'))).toBe(true);
  });
});

describe('getDeadLetterCount (heartbeat backlog gauge)', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-dl-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogCleanup();
    fl.stopWorkDirCleanup();
    fl.stopLogWriter();
  });

  it('returns 0 when the dead-letter directory does not exist', () => {
    expect(fl.getDeadLetterCount()).toBe(0);
  });

  it('counts only regular files, ignoring subdirectories', () => {
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'a.json'), '[]');
    fs.writeFileSync(path.join(deadDir, 'b.json'), '[]');
    fs.mkdirSync(path.join(deadDir, 'stray-subdir'));

    expect(fl.getDeadLetterCount()).toBe(2);
  });

  it('returns 0 for an empty directory', () => {
    fs.mkdirSync(path.join(dir, 'callbacks', 'dead-letter'), {
      recursive: true,
    });
    expect(fl.getDeadLetterCount()).toBe(0);
  });

  // A6: 侧车与 payload 一一对应。若侧车也占 keepNewest 名额，MAX_DEAD_LETTER_FILES
  // 的实际保留量会腰斩（50 个名额里一半是侧车）。
  it('A6: 保留扫描里侧车不占 keepNewest 名额', async () => {
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    fs.mkdirSync(deadDir, { recursive: true });
    // 52 份死信，每份一个 payload + 一个侧车，全部超期。
    for (let i = 0; i < 52; i++) {
      for (const name of [`callback-${i}.json`, `callback-${i}.json.deadletter.json`]) {
        const p = path.join(deadDir, name);
        fs.writeFileSync(p, '[]');
        const t = new Date(oldDate.getTime() - i * 1000); // i 越大越旧
        fs.utimesSync(p, t, t);
      }
    }

    const result = await fl.cleanupWorkDir(7);
    // 删除 = 超出 keepNewest 的 2 份 payload + 全部 52 个侧车。
    expect(result.deadLetters).toBe(54);
    // 关键判据：保留下来的 payload 仍是 MAX_DEAD_LETTER_FILES(50) 份，不是 25 份。
    const remainingPayloads = fs
      .readdirSync(deadDir)
      .filter((f) => !f.endsWith('.deadletter.json'));
    expect(remainingPayloads).toHaveLength(50);
  });

  // A6: 每份死信 payload 旁都有一个 .deadletter.json 侧车。指标含义是「积压了
  // 多少条没送出去的回调」，侧车不是回调——不排除就会凭空翻倍，而翻倍会掩盖
  // 对账的真实效果（对账删 payload 时连带删侧车，指标本该降一半）。
  it('A6: 排除 .deadletter.json 侧车——一份死信只算一条积压', async () => {
    const deadDir = path.join(dir, 'callbacks', 'dead-letter');
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'a.json'), '[]');
    fs.writeFileSync(path.join(deadDir, 'a.json.deadletter.json'), '{}');
    fs.writeFileSync(path.join(deadDir, 'b.json'), '[]');
    fs.writeFileSync(path.join(deadDir, 'b.json.deadletter.json'), '{}');

    expect(fl.getDeadLetterCount()).toBe(2);
  });
});

describe('diskUsagePercent (P2 disk watermark)', () => {
  it('returns a value in [0, 100] for the real workdir filesystem', () => {
    // 真实 statfs 路径：任何平台都必须给出合法百分比（计量失败返回 0）。
    const usage = diskUsagePercent();
    expect(usage).toBeGreaterThanOrEqual(0);
    expect(usage).toBeLessThanOrEqual(100);
  });
});

// ---------------------------------------------------------------------------
// A-4: 每文件磁盘日志上限 + 一次性截断标记（python MAX_LOG_FILE_BYTES 对齐）
// ---------------------------------------------------------------------------

describe('A-4 — per-file disk log cap (python MAX_LOG_FILE_BYTES parity)', () => {
  let dir: string;
  let fl: FileLoggerModule;

  beforeEach(() => {
    jest.useFakeTimers({ now: FIXED_NOW });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-a4-logcap-'));
    fl = loadModule(dir);
  });

  afterEach(() => {
    fl.stopLogWriter();
    jest.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stops writing past 64MiB and appends the python-identical marker exactly once', async () => {
    // 1MiB/条：第 65 条越过 64MiB 上限，第 66 条触发一次性标记；期间定期
    // flush 让缓冲（8MiB）不截尾，磁盘文件按真实尺寸增长。
    const chunk = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 70; i++) {
      fl.appendLog('exec-a4-cap', chunk);
      if (i % 4 === 3) await fl.flushLogs();
    }
    await fl.flushLogs();

    const filePath = expectedLogPath(dir, 'exec-a4-cap');
    const size1 = fs.statSync(filePath).size;
    // 上限语义：越界前完整写入（允许最后一条越过 + 标记本身的字节）
    expect(size1).toBeGreaterThan(fl.MAX_LOG_FILE_BYTES);
    expect(size1).toBeLessThanOrEqual(fl.MAX_LOG_FILE_BYTES + 2 * 1024 * 1024);

    const content = fs.readFileSync(filePath, 'utf-8');
    // 标记与 python `f'\n...[file log truncated at {MAX_LOG_FILE_BYTES} bytes]...\n'`
    // 逐字节同形
    expect(content).toContain(`\n...[file log truncated at ${fl.MAX_LOG_FILE_BYTES} bytes]...\n`);
    expect(content.match(/\.\.\.\[file log truncated at/g)).toHaveLength(1);

    // 封顶后继续 append 不再增长文件
    fl.appendLog('exec-a4-cap', 'after-cap-1');
    fl.appendLog('exec-a4-cap', 'after-cap-2');
    await fl.flushLogs();
    expect(fs.statSync(filePath).size).toBe(size1);
  });

  it('keeps tracking honest across appendLogSync and clearLog', async () => {
    // 同步写路径绕过缓冲——追加后缓存必须作废，否则按旧尺寸提前截断
    fl.appendLogSync('exec-a4-sync', 'sync-line');
    fl.appendLog('exec-a4-sync', 'buffered-line');
    await fl.flushLogs();
    const filePath = expectedLogPath(dir, 'exec-a4-sync');
    const content = fs.readFileSync(filePath, 'utf-8');
    expect(content).toContain('sync-line');
    expect(content).toContain('buffered-line');
    expect(content).not.toContain('file log truncated');

    // clearLog 后新一轮日志不受上一轮计数影响
    fl.clearLog('exec-a4-sync');
    fl.appendLog('exec-a4-sync', 'fresh-line');
    await fl.flushLogs();
    expect(fs.readFileSync(expectedLogPath(dir, 'exec-a4-sync'), 'utf-8')).toBe('fresh-line\n');
  });
});
