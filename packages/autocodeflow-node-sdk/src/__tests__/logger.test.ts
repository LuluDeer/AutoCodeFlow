import { AxiosError } from 'axios';
import { TaskLogger } from '../logger';
import { LogLevel } from '../types';

describe('TaskLogger', () => {
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  describe('constructor', () => {
    it('creates a logger with an empty log buffer', () => {
      const logger = new TaskLogger();
      expect(logger.getLogs()).toHaveLength(0);
    });
  });

  describe('info()', () => {
    it('adds an INFO log entry to the buffer', () => {
      const logger = new TaskLogger();
      logger.info('hello world');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('info' as LogLevel);
      expect(logs[0].message).toBe('hello world');
    });

    it('writes to console.info', () => {
      const logger = new TaskLogger();
      logger.info('test msg');
      expect(consoleSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('warn()', () => {
    it('adds a WARN log entry to the buffer', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.warn('be careful');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('warn' as LogLevel);
      expect(logs[0].message).toBe('be careful');
      warnSpy.mockRestore();
    });
  });

  describe('error()', () => {
    it('adds an ERROR log entry to the buffer', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.error('something failed');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('error' as LogLevel);
      expect(logs[0].message).toBe('something failed');
      errorSpy.mockRestore();
    });
  });

  describe('debug()', () => {
    it('adds a DEBUG log entry to the buffer', () => {
      const logger = new TaskLogger();
      logger.debug('debug details');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('debug' as LogLevel);
    });
  });

  describe('getLogs()', () => {
    it('returns all logs in insertion order', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const logger = new TaskLogger();
      logger.info('first');
      logger.warn('second');
      logger.error('third');
      const logs = logger.getLogs();
      expect(logs).toHaveLength(3);
      expect(logs[0].message).toBe('first');
      expect(logs[1].message).toBe('second');
      expect(logs[2].message).toBe('third');
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it('each entry has a timestamp string', () => {
      const logger = new TaskLogger();
      logger.info('ts test');
      const entry = logger.getLogs()[0];
      expect(typeof entry.timestamp).toBe('string');
      expect(entry.timestamp.length).toBeGreaterThan(0);
    });

    it('logs with meta are stored correctly', () => {
      const logger = new TaskLogger();
      logger.info('with meta', { userId: 42 });
      const entry = logger.getLogs()[0];
      expect(entry.meta).toEqual({ userId: 42 });
    });
  });

  /**
   * SDK-LOG-01（本轮审计）：JSON.stringify 对循环引用与 BigInt 会抛 TypeError。
   * logger 此前无保护地调用它，于是 `ctx.logger.info('x', circular)` 会把
   * TypeError 抛回**用户任务代码**的调用点——一条日志变成一次崩溃，而记录
   * 该崩溃的 entry 已入 ring 却永远打不出来。
   */
  describe('non-serializable meta (SDK-LOG-01)', () => {
    it('does not throw on circular meta and still records + prints the entry', () => {
      const logger = new TaskLogger();
      const circular: Record<string, unknown> = { name: 'loop' };
      circular.self = circular;
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});

      try {
        expect(() => logger.info('circular', circular)).not.toThrow();
        // entry 必须照常入 ring（含原始 meta 对象，而非被替换）
        const entry = logger.getLogs()[0];
        expect(entry.message).toBe('circular');
        expect(entry.meta).toBe(circular);
        // 且必须真的打印出来——否则崩溃现场无日志可查
        expect(infoSpy).toHaveBeenCalledTimes(1);
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('does not throw on BigInt meta', () => {
      const logger = new TaskLogger();
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
      try {
        expect(() => logger.info('big', { n: 1n })).not.toThrow();
        expect(logger.getLogs()[0].message).toBe('big');
        expect(infoSpy).toHaveBeenCalledTimes(1);
      } finally {
        infoSpy.mockRestore();
      }
    });

    it('still serializes ordinary meta into the console line', () => {
      const logger = new TaskLogger();
      const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
      try {
        logger.info('plain', { userId: 42 });
        expect(String(infoSpy.mock.calls[0][0])).toContain('{"userId":42}');
      } finally {
        infoSpy.mockRestore();
      }
    });
  });
});

describe('TaskLogger ring buffer (PK-24)', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  it('retains at most MAX_ENTRIES (1000) entries and drops the oldest', () => {
    const logger = new TaskLogger();
    for (let i = 0; i < TaskLogger.MAX_ENTRIES + 250; i++) {
      logger.info(`line-${i}`);
    }
    const logs = logger.getLogs();
    expect(logs).toHaveLength(TaskLogger.MAX_ENTRIES);
    // 保留的是最新的尾部，最老的 250 条被挤出
    expect(logs[0].message).toBe(`line-${250}`);
    expect(logs[logs.length - 1].message).toBe(`line-${1000 + 249}`);
  });

  it('counts every evicted entry in droppedCount', () => {
    const logger = new TaskLogger();
    expect(logger.droppedCount).toBe(0);
    for (let i = 0; i < 1200; i++) {
      logger.info(`m-${i}`);
    }
    expect(logger.droppedCount).toBe(200);
    logger.clear();
    // 显式 clear 是主动丢弃，不计入环形溢出
    expect(logger.droppedCount).toBe(200);
    expect(logger.getLogs()).toHaveLength(0);
  });

  it('getLogs is unchanged (copy semantics) below the cap', () => {
    const logger = new TaskLogger();
    logger.info('only one');
    expect(logger.droppedCount).toBe(0);
    const logs = logger.getLogs();
    logs.push({ timestamp: 'x', level: 'info', message: 'mutated' });
    expect(logger.getLogs()).toHaveLength(1);
  });

  // SDK-DX-04：`TaskResult.logsDropped` 没有消费方——环溢出必须**就地可见**
  // （executor 读的是子进程 stdout/stderr，不读脚本返回值）。
  it('warns on stderr when the ring overflows (visible in execution logs)', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const logger = new TaskLogger();
      for (let i = 0; i < TaskLogger.MAX_ENTRIES + 5; i++) {
        logger.info(`m-${i}`);
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('dropped 1 earliest');
      // 再丢 5 条不重复告警（每 1000 条一次）
      for (let i = 0; i < 5; i++) logger.info(`n-${i}`);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// P3（安全）：console 输出前递归脱敏 meta；entry.meta 保留原对象
// ---------------------------------------------------------------------------
// 反证：把 log() 里的 redactMeta(meta) 换回 meta，下面所有「不含明文」断言
// 立即转红。
describe('TaskLogger meta 脱敏（P3）', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  const printed = (): string => String(infoSpy.mock.calls[0][0]);

  it('递归脱敏敏感键并保留普通键，entry.meta 仍是原对象', () => {
    const logger = new TaskLogger();
    const meta = {
      Authorization: 'Bearer SECRET',
      nested: { GITHUB_TOKEN: 'ghp_x' },
      ok: 1,
    };
    logger.info('x', meta);
    const line = printed();
    expect(line).not.toContain('SECRET');
    expect(line).not.toContain('ghp_x');
    expect(line).toContain('"ok":1');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(2);
    const entry = logger.getLogs()[0];
    expect(entry.meta).toBe(meta);
    expect(entry.meta!.Authorization).toBe('Bearer SECRET');
    expect((entry.meta!.nested as Record<string, unknown>).GITHUB_TOKEN).toBe('ghp_x');
  });

  it('大小写不敏感的子串匹配覆盖 X-Api-Key / DB_PASSWORD / cookie', () => {
    const logger = new TaskLogger();
    logger.info('x', {
      'X-Api-Key': 'KEY_SECRET_1',
      DB_PASSWORD: 'PW_SECRET_2',
      sessionCookie: 'COOKIE_SECRET_3',
      ok: 1,
    });
    const line = printed();
    expect(line).not.toContain('KEY_SECRET_1');
    expect(line).not.toContain('PW_SECRET_2');
    expect(line).not.toContain('COOKIE_SECRET_3');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(3);
  });

  it('循环引用不崩溃，输出 [Circular] 且 entry.meta 保持原对象', () => {
    const logger = new TaskLogger();
    const meta: Record<string, unknown> = { ok: 1 };
    meta.self = meta;
    expect(() => logger.info('circular', meta)).not.toThrow();
    expect(printed()).toContain('[Circular]');
    expect(logger.getLogs()[0].meta).toBe(meta);
  });

  it('兄弟节点与对象数组共享引用不被误标 [Circular]（WeakSet 返回时 delete）', () => {
    const logger = new TaskLogger();
    const shared = { Authorization: 'Bearer SHARED_SECRET', ok: 2 };
    logger.info('shared', { a: shared, b: shared, list: [shared, shared] });
    const line = printed();
    expect(line).not.toContain('SHARED_SECRET');
    expect(line).not.toContain('[Circular]');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(4);
    expect(line.match(/"ok":2/g)).toHaveLength(4);
  });

  it('AxiosError 形态的 toJSON 被展开，config.headers.Authorization 被脱敏', () => {
    const logger = new TaskLogger();
    const axiosErr = new AxiosError('boom', 'ERR_BAD_REQUEST', {
      headers: { Authorization: 'Bearer AX_SECRET', 'X-Api-Key': 'KEY123' },
    } as never);
    logger.info('x', { error: axiosErr });
    const line = printed();
    expect(line).not.toContain('AX_SECRET');
    expect(line).not.toContain('KEY123');
    expect(line).toContain('"message":"boom"');
    expect(line.match(/\[REDACTED\]/g)).toHaveLength(2);
    expect(logger.getLogs()[0].meta!.error).toBe(axiosErr);
  });

  it('Date.toJSON 返回字符串后被原样保留，不抛错', () => {
    const logger = new TaskLogger();
    const at = new Date('2026-01-02T03:04:05.000Z');
    logger.info('date', { at, ok: 1 });
    expect(printed()).toContain('2026-01-02T03:04:05.000Z');
    expect(logger.getLogs()[0].meta!.at).toBe(at);
  });

  it('超过 8 层以 [MaxDepth] 截断，深处敏感值不外泄', () => {
    const logger = new TaskLogger();
    let deep: Record<string, unknown> = {
      Authorization: 'Bearer DEEP_SECRET',
      leaf: 1,
    };
    for (let i = 0; i < 9; i++) deep = { child: deep };
    logger.info('deep', deep);
    const line = printed();
    expect(line).not.toContain('DEEP_SECRET');
    expect(line).toContain('[MaxDepth]');
  });
});
